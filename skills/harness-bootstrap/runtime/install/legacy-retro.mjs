// harness runtime: DEC-29, `harness install` removes the old retro-weekly schedule once the review
// schedule is in place. [M] mechanism (ships as-is).
/**
 *   removeLegacyRetro({home, harnessHome, platform, uid, dryRun, now, run}) -> {lines}
 *
 * darwin: the launchd job `local.harness.retro-weekly` (bootout, then its plist moves to
 * <harnessHome>/backup/, outside LaunchAgents so launchd never reloads it). linux: the crontab lines
 * that run <copy>/retro-weekly/scripts/retro-weekly.mjs --run (the old text is backed up to
 * <harnessHome>/backup/ first); a line that only names retro-weekly.mjs stays. Other
 * platforms: SKIP. rollback and uninstall never restore it.
 *
 * `run(cmd, args, {input})` -> {status, stdout, stderr}. Without an injected `run`, the default runner
 * (spawnSync, 10 s timeout) is used only when `home` is the account's passwd home
 * (os.userInfo().homedir, which $HOME does not change); any other home is
 * `INSTALL legacy-retro SKIP <home> is not the account home` and nothing is touched, because launchd
 * domains and crontabs belong to the account, not to $HOME.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// The same string as scripts/lib/retro-weekly-core.mjs LABEL (that module pulls in the estimate tables).
export const LABEL = 'local.harness.retro-weekly';
const P = 'INSTALL legacy-retro';
const CRON_TIME = /^\s*(?:@\w+|\S+\s+\S+\s+\S+\s+\S+\s+\S+)\s+/;
const SCRIPT_TAIL = '/retro-weekly/scripts/retro-weekly.mjs';

/**
 * The simple commands of a cron command as word lists, quotes removed (`'\''` included): split on unquoted
 * `&&`, `||`, `;`, `|` and `&` (not the `&` of `>&`, `&>` or `<&`), cut at an unquoted `#` that starts a word.
 */
function commandWords(text) {
  const cmds = [[]];
  let w = null;
  const add = (s) => {
    w = (w ?? '') + s;
  };
  const end = () => {
    if (w !== null) cmds[cmds.length - 1].push(w);
    w = null;
  };
  for (let i = 0; i < text.length;) {
    const c = text[i];
    if (c === "'") {
      const j = text.indexOf("'", i + 1);
      const e = j < 0 ? text.length : j;
      add(text.slice(i + 1, e));
      i = e + 1;
    } else if (c === '"') {
      let s = '';
      for (i += 1; i < text.length && text[i] !== '"'; i += 1) {
        if (text[i] === '\\' && i + 1 < text.length) i += 1;
        s += text[i];
      }
      add(s);
      i += 1;
    } else if (c === '\\' && i + 1 < text.length) {
      add(text[i + 1]);
      i += 2;
    } else if (c === '#' && w === null) {
      break;
    } else if (c === ';' || c === '|' || (c === '&' && text[i - 1] !== '>' && text[i - 1] !== '<' && text[i + 1] !== '>')) {
      end();
      cmds.push([]);
      i += text[i + 1] === c && c !== ';' ? 2 : 1;
    } else if (/\s/.test(c)) {
      end();
      i += 1;
    } else {
      add(c);
      i += 1;
    }
  }
  end();
  return cmds.filter((ws) => ws.length);
}

/**
 * Whether a crontab line is the old job (retro-weekly-core.mjs scheduleLines): after the five time fields or
 * an `@` slot, one of its simple commands is, plain assignments skipped, node (bare or a path), the copy's
 * .../retro-weekly/scripts/retro-weekly.mjs and --run, each read with its quotes removed. F-7: the same text
 * inside quotes or as another command's argument is not the job; F-18: a home with `'` in it (`'\''`) is.
 */
function isLegacyJob(line) {
  if (line.trimStart().startsWith('#')) return false;
  const m = CRON_TIME.exec(line);
  if (!m) return false;
  return commandWords(line.slice(m[0].length)).some((ws) => {
    let i = 0;
    while (i < ws.length && /^[A-Za-z_]\w*=/.test(ws[i])) i += 1;
    const [cmd = '', script = '', flag] = ws.slice(i, i + 3);
    return (cmd === 'node' || cmd.endsWith('/node')) && script.endsWith(SCRIPT_TAIL) && flag === '--run';
  });
}

function defaultRun(cmd, args, { input } = {}) {
  const r = spawnSync(cmd, args, { input: input ?? '', encoding: 'utf8', timeout: 10000 });
  return {
    status: r.status === null ? 1 : r.status,
    stdout: String(r.stdout ?? ''),
    stderr: String(r.stderr ?? '') || (r.error ? r.error.message : ''),
  };
}

/** YYYYMMDD-HHMMSS (UTC) of now: a Date, an ISO string or a number; default the clock. */
function stamp(now) {
  const d = now instanceof Date ? now : new Date(now === undefined || now === null ? Date.now() : now);
  if (Number.isNaN(d.getTime())) throw new Error(`invalid time: ${now}`);
  const iso = d.toISOString();
  return `${iso.slice(0, 10).replace(/-/g, '')}-${iso.slice(11, 19).replace(/:/g, '')}`;
}

function freePath(base) {
  let p = base;
  for (let i = 1; fs.existsSync(p); i += 1) p = `${base}-${i}`;
  return p;
}

function exists(p) {
  try { fs.lstatSync(p); return true; } catch (err) { if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return false; throw err; }
}

function moveFile(src, dst) {
  try {
    fs.renameSync(src, dst);
  } catch (err) {
    if (err.code !== 'EXDEV') throw err;
    fs.copyFileSync(src, dst, fs.constants.COPYFILE_EXCL);
    fs.unlinkSync(src);
  }
}

function firstLine(text) {
  return String(text ?? '').split('\n').map((l) => l.trim()).find(Boolean) ?? '';
}

function darwin({ home, backupDir, uid, dryRun, now, run }) {
  const plist = path.join(home, 'Library', 'LaunchAgents', `${LABEL}.plist`);
  if (!exists(plist)) return [`${P} OK none`];
  const dst = freePath(path.join(backupDir, `${LABEL}.plist.${stamp(now)}`));
  if (dryRun) return [`${P} OK would remove launchd job ${LABEL}, plist would move to ${dst}`];
  // A non-zero status is fine: the job may not be loaded.
  run('launchctl', ['bootout', `gui/${uid}/${LABEL}`], {});
  fs.mkdirSync(backupDir, { recursive: true });
  moveFile(plist, dst);
  return [`${P} OK removed launchd job ${LABEL}, plist moved to ${dst}`];
}

function linux({ backupDir, dryRun, now, run }) {
  const listed = run('crontab', ['-l'], {});
  if (!listed || listed.status !== 0) return [`${P} OK none`];
  const text = String(listed.stdout ?? '');
  const lines = text.split('\n');
  const drop = isLegacyJob;
  const n = lines.filter(drop).length;
  if (n === 0) return [`${P} OK none`];
  const dst = freePath(path.join(backupDir, `crontab.${stamp(now)}`));
  if (dryRun) return [`${P} OK would remove ${n} crontab line(s), backup ${dst}`];
  const rest = lines.filter((l) => !drop(l)).join('\n').replace(/\n+$/, '');
  fs.mkdirSync(backupDir, { recursive: true });
  fs.writeFileSync(dst, text, { flag: 'wx', mode: 0o600 });
  const wrote = run('crontab', ['-'], { input: rest ? `${rest}\n` : '' });
  if (!wrote || wrote.status !== 0) return [`${P} FAIL crontab: ${firstLine(wrote && wrote.stderr) || `exit ${wrote ? wrote.status : 'unknown'}`}`];
  return [`${P} OK removed ${n} crontab line(s), backup ${dst}`];
}

export function removeLegacyRetro({ home, harnessHome, platform = process.platform, uid, dryRun = false, now, run } = {}) {
  if (!home) throw new Error('removeLegacyRetro needs home');
  const hh = harnessHome ?? path.join(home, '.agents', 'harness');
  let runner = run;
  if (typeof runner !== 'function') {
    if (path.resolve(home) !== path.resolve(os.userInfo().homedir)) return { lines: [`${P} SKIP ${home} is not the account home`] };
    runner = defaultRun;
  }
  const backupDir = path.join(hh, 'backup');
  const u = uid ?? (typeof process.getuid === 'function' ? process.getuid() : 0);
  if (platform === 'darwin') return { lines: darwin({ home, backupDir, uid: u, dryRun, now, run: runner }) };
  if (platform === 'linux') return { lines: linux({ backupDir, dryRun, now, run: runner }) };
  return { lines: [`${P} SKIP ${platform}`] };
}
