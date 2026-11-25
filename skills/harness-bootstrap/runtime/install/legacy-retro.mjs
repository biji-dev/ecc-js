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
// The old job's line (retro-weekly-core.mjs scheduleLines): a command that starts (after the five time fields
// or an `@` slot, or after `&&`, `||`, `;` or `|`, then plain or quoted assignments) with node and the copy's
// script path, either maybe shell-quoted, then --run. F-7: the same text as data or as another command's
// argument is not the job.
const QUOTED = (tail) => `(?:'[^']*${tail}'|"[^"]*${tail}"|[^\\s'";&|()]*${tail})`;
const CRON_JOB = new RegExp(
  `(?:^\\s*(?:@\\w+|\\S+\\s+\\S+\\s+\\S+\\s+\\S+\\s+\\S+)\\s+|(?:&&|\\|\\||[;|])\\s*)`
  + `(?:[A-Za-z_]\\w*=(?:'[^']*'|"[^"]*"|[^\\s'"]*)\\s+)*`
  + `(?:node|${QUOTED('/node')})\\s+${QUOTED('/retro-weekly/scripts/retro-weekly\\.mjs')}\\s+--run(?:\\s|$)`,
);
const P = 'INSTALL legacy-retro';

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
  const drop = (l) => !l.trimStart().startsWith('#') && CRON_JOB.test(l);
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
