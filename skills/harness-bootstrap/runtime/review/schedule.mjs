// harness-bootstrap iteration review: the schedule (contract C8). Installs and removes the review's two
// runs on a host - the daily run at 06:00 and the week run on Monday and Wednesday at 09:00.
/**
 * WHY. The review runs unattended, so the host's own scheduler starts it: launchd agents on macOS, one
 * marked crontab block on Linux, and a printed schtasks line on Windows (written by hand there). Every
 * change goes through an injected `exec`, so a test never touches the real scheduler. launchd and cron
 * belong to the account, not to HOME: with no injected `exec`, a home that is not the account home (a test's
 * temp HOME, a scratch install) is one SKIP line and nothing is written or run. Both entry points
 * are idempotent: a plist whose content already matches, or a crontab whose marked block already
 * matches, is left alone. A dry run writes nothing and runs nothing but a read of `crontab -l`. Nothing
 * outside the review's own two labels and its own marked block is ever touched.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

export const MARKER = '<!-- managed by harness install: iteration review schedule -->';
export const CRON_BEGIN = '# >>> harness review (managed by harness install) >>>';
export const CRON_END = '# <<< harness review <<<';
export const LABELS = { daily: 'local.harness.review-daily', week: 'local.harness.review-week' };
const BASE_PATH = ['/usr/local/bin', '/opt/homebrew/bin', '/usr/bin', '/bin'];
const EXEC_TIMEOUT_MS = 30_000;

/** spawnSync with a 30 s timeout and no GIT_* or NODE_* variable in the child's environment. */
export function defaultExec(cmd, args, { input } = {}) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!k.startsWith('GIT_') && !k.startsWith('NODE_')) env[k] = v;
  const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: EXEC_TIMEOUT_MS, env, ...(input === undefined ? {} : { input }) });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr || (r.error ? r.error.message : '') };
}

const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const shq = (s) => (/^[A-Za-z0-9_./:=@%+,-]+$/.test(s) ? s : `'${String(s).replace(/'/g, "'\\''")}'`);
const shellLine = (args) => args.map(shq).join(' ');
// cron reads an unescaped % as a newline, quoted or not
const cronEscape = (s) => s.replace(/%/g, '\\%');
const firstLine = (s) => String(s ?? '').split('\n').map((l) => l.trim()).find(Boolean) ?? '';

/** The directory of the first executable regular file `name` on a PATH string, or null. */
function dirOnPath(name, pathString) {
  for (const dir of String(pathString ?? '').split(path.delimiter)) {
    if (!dir) continue;
    const file = path.join(dir, name);
    try {
      if (!fs.statSync(file).isFile()) continue;
      fs.accessSync(file, fs.constants.X_OK);
      return dir;
    } catch {
      // not here, or not executable: the next entry
    }
  }
  return null;
}

/** Everything both entry points derive from their arguments. */
function plan(args) {
  const { home, harnessHome, host, shim, dryRun = false } = args;
  for (const [k, v] of Object.entries({ home, harnessHome, shim })) {
    if (typeof v !== 'string' || v === '') throw new TypeError(`schedule: ${k} must be a non-empty string`);
  }
  const platform = args.platform ?? process.platform;
  const env = args.env ?? process.env;
  const logs = path.join(harnessHome, 'logs');
  // launchd and cron start with a bare PATH: the runs that call claude and codex need their directories
  const tools = ['claude', 'codex'].map((n) => dirOnPath(n, env.PATH)).filter(Boolean);
  const pathEnv = [...new Set([...tools, ...BASE_PATH, path.dirname(shim)])].join(':');
  const vars = [['PATH', pathEnv], ['HARNESS_HOME', harnessHome]];
  // DEC-76: the shim's login-shell lookup of node reads the user's profile, never cron's /bin/sh; inline env only
  let loginShell;
  if (args.loginShell !== undefined) loginShell = args.loginShell;
  else {
    try { loginShell = os.userInfo().shell; } catch { loginShell = null; }
  }
  if (typeof loginShell === 'string' && loginShell !== '' && path.isAbsolute(loginShell)) vars.push(['SHELL', loginShell]);
  if (env.CLAUDE_CONFIG_DIR) vars.push(['CLAUDE_CONFIG_DIR', path.resolve(env.CLAUDE_CONFIG_DIR)]);
  if (env.CODEX_HOME) vars.push(['CODEX_HOME', path.resolve(env.CODEX_HOME)]);
  const agents = path.join(home, 'Library', 'LaunchAgents');
  return {
    home, harnessHome, host, shim, dryRun: Boolean(dryRun), platform, logs, vars, agents,
    exec: args.exec ?? defaultExec,
    uid: args.uid !== undefined ? args.uid : (process.getuid?.() ?? 0),
    week: args.week ?? platform === 'darwin',
    runs: {
      daily: { label: LABELS.daily, plist: path.join(agents, `${LABELS.daily}.plist`), log: path.join(logs, 'review-daily.log') },
      week: { label: LABELS.week, plist: path.join(agents, `${LABELS.week}.plist`), log: path.join(logs, 'review-week.log') },
    },
  };
}

const slot = ({ weekday, hour, minute }) =>
  `<dict>${weekday === undefined ? '' : `<key>Weekday</key><integer>${weekday}</integer>`}<key>Hour</key><integer>${hour}</integer><key>Minute</key><integer>${minute}</integer></dict>`;

/** The LaunchAgent plist of one run: the shim and its arguments, the calendar, the environment, the log. */
function reviewPlist(p, kind) {
  const run = p.runs[kind];
  const calendar = kind === 'daily'
    ? [`  <key>StartCalendarInterval</key>`, `  ${slot({ hour: 6, minute: 0 })}`]
    : [`  <key>StartCalendarInterval</key>`, '  <array>', `    ${slot({ weekday: 1, hour: 9, minute: 0 })}`, `    ${slot({ weekday: 3, hour: 9, minute: 0 })}`, '  </array>'];
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    MARKER,
    '<plist version="1.0">',
    '<dict>',
    `  <key>Label</key><string>${xml(run.label)}</string>`,
    '  <key>ProgramArguments</key>',
    '  <array>',
    ...[p.shim, 'review', kind].map((x) => `    <string>${xml(x)}</string>`),
    '  </array>',
    ...calendar,
    `  <key>EnvironmentVariables</key><dict>${p.vars.map(([k, v]) => `<key>${k}</key><string>${xml(v)}</string>`).join('')}</dict>`,
    `  <key>StandardOutPath</key><string>${xml(run.log)}</string>`,
    `  <key>StandardErrorPath</key><string>${xml(run.log)}</string>`,
    ...(kind === 'daily' ? ['  <key>Nice</key><integer>19</integer>', '  <key>LowPriorityIO</key><true/>'] : []),
    '</dict>',
    '</plist>',
    '',
  ].join('\n');
}

/** The marked crontab block: the begin marker, the daily line, the week line when asked, the end marker. */
function cronBlock(p) {
  const envs = p.vars.map(([k, v]) => `${k}=${shq(v)}`).join(' ');
  const logs = shq(p.logs);
  const lines = [
    CRON_BEGIN,
    cronEscape(`0 6 * * * mkdir -p ${logs} && ${envs} nice -n 19 ${shellLine([p.shim, 'review', 'daily'])} >> ${shq(p.runs.daily.log)} 2>&1`),
  ];
  if (p.week) lines.push(cronEscape(`0 9 * * 1,3 ${envs} ${shellLine([p.shim, 'review', 'week'])} >> ${shq(p.runs.week.log)} 2>&1`));
  lines.push(CRON_END);
  return lines;
}

/** The schtasks lines for Windows, written by hand there. */
function schtasks(p) {
  const tr = (kind) => [p.shim, 'review', kind].map((x) => (/\s/.test(x) ? `\\"${x}\\"` : x)).join(' ');
  const lines = [`schtasks /Create /F /SC DAILY /ST 06:00 /TN harness-review-daily /TR "${tr('daily')}"`];
  if (p.week) lines.push(`schtasks /Create /F /SC WEEKLY /D MON,WED /ST 09:00 /TN harness-review-week /TR "${tr('week')}"`);
  return lines;
}

function run(p, cmd, args, opts) {
  try {
    return p.exec(cmd, args, opts) ?? { status: null, stdout: '', stderr: '' };
  } catch (e) {
    return { status: null, stdout: '', stderr: e.message };
  }
}

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

function writeAtomic(file, text) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

function bootout(p, r) {
  return ['launchctl', ['bootout', `gui/${p.uid}/${r.label}`]];
}

/** Remove one run's plist: bootout, then unlink. */
function dropPlist(p, kind, lines) {
  const r = p.runs[kind];
  const [cmd, args] = bootout(p, r);
  if (p.dryRun) {
    lines.push(`would run ${cmd} ${args.join(' ')}`, `would remove ${r.plist}`);
    return;
  }
  run(p, cmd, args);
  fs.rmSync(r.plist, { force: true });
  lines.push(`removed ${r.plist}`);
}

function installDarwin(p, lines) {
  for (const kind of ['daily', 'week']) {
    const r = p.runs[kind];
    if (kind === 'week' && !p.week) {
      if (fs.existsSync(r.plist)) dropPlist(p, kind, lines);
      continue;
    }
    const text = reviewPlist(p, kind);
    if (readText(r.plist) === text) {
      lines.push(`unchanged ${r.plist}`);
      continue;
    }
    const [cmd, outArgs] = bootout(p, r);
    const inArgs = ['bootstrap', `gui/${p.uid}`, r.plist];
    if (p.dryRun) {
      lines.push(`would write ${r.plist}`, `would run ${cmd} ${outArgs.join(' ')}`, `would run ${cmd} ${inArgs.join(' ')}`);
      continue;
    }
    fs.mkdirSync(p.agents, { recursive: true });
    fs.mkdirSync(p.logs, { recursive: true });
    writeAtomic(r.plist, text);
    lines.push(`wrote ${r.plist}`);
    run(p, cmd, outArgs);
    const res = run(p, cmd, inArgs);
    if (res.status !== 0) lines.push(`FAIL launchctl bootstrap ${r.label}: ${firstLine(res.stderr) || `status ${res.status}`}`);
    else lines.push(`loaded ${r.label}`);
  }
}

function removeDarwin(p, lines) {
  let any = false;
  for (const kind of ['daily', 'week']) {
    if (!fs.existsSync(p.runs[kind].plist)) continue;
    any = true;
    dropPlist(p, kind, lines);
  }
  if (!any) lines.push('nothing to remove');
}

/** The current crontab as text, '' when there is none, or null (and a FAIL line) when it cannot be read. */
function readCrontab(p, lines) {
  const res = run(p, 'crontab', ['-l']);
  if (res.status === 0) return res.stdout ?? '';
  if (/no crontab/i.test(res.stderr ?? '')) return '';
  lines.push(`FAIL crontab -l: ${firstLine(res.stderr) || `status ${res.status}`}`);
  return null;
}

/**
 * Split a crontab around its marked blocks: the text with every block taken out, and the line index
 * where the first one stood (-1 when there is none). Every other line stays byte for byte. An opened
 * block that never closes is an error (null), never a guess about where it ends.
 */
function splitBlock(text) {
  const rows = text.split('\n');
  const kept = [];
  let at = -1;
  for (let i = 0; i < rows.length; i += 1) {
    if (rows[i] !== CRON_BEGIN) {
      kept.push(rows[i]);
      continue;
    }
    const end = rows.indexOf(CRON_END, i + 1);
    if (end < 0) return null;
    if (at < 0) at = kept.length;
    i = end;
  }
  return { kept, at };
}

function writeCrontab(p, next, what, lines) {
  if (p.dryRun) {
    lines.push(`would ${what}`);
    return;
  }
  const res = run(p, 'crontab', ['-'], { input: next });
  if (res.status !== 0) lines.push(`FAIL crontab -: ${firstLine(res.stderr) || `status ${res.status}`}`);
  else lines.push(what.replace(/^write/, 'wrote').replace(/^remove/, 'removed'));
}

function installCron(p, lines) {
  const text = readCrontab(p, lines);
  if (text === null) return;
  const split = splitBlock(text);
  if (!split) {
    lines.push(`FAIL crontab: "${CRON_BEGIN}" without "${CRON_END}"; fix the table by hand`);
    return;
  }
  const block = cronBlock(p);
  let next;
  if (split.at >= 0) {
    next = [...split.kept.slice(0, split.at), ...block, ...split.kept.slice(split.at)].join('\n');
  } else {
    const prefix = text === '' ? '' : text.endsWith('\n') ? text : `${text}\n`;
    next = `${prefix}${block.join('\n')}\n`;
  }
  if (next === text) {
    lines.push('unchanged crontab');
    return;
  }
  if (!p.dryRun) fs.mkdirSync(p.logs, { recursive: true });
  writeCrontab(p, next, `write crontab block (${block.length} lines)`, lines);
}

function removeCron(p, lines) {
  const text = readCrontab(p, lines);
  if (text === null) return;
  const split = splitBlock(text);
  if (!split) {
    lines.push(`FAIL crontab: "${CRON_BEGIN}" without "${CRON_END}"; fix the table by hand`);
    return;
  }
  if (split.at < 0) {
    lines.push('nothing to remove');
    return;
  }
  writeCrontab(p, split.kept.join('\n'), 'remove crontab block', lines);
}

/** True when the real scheduler would run for a home that is not this account's: the scheduler is per account. */
function notAccountHome(args, p) {
  if (args.exec) return false;
  let account;
  try { account = os.userInfo().homedir; } catch { return true; }
  const real = (d) => { try { return fs.realpathSync(d); } catch { return path.resolve(d); } };
  return real(p.home) !== real(account);
}

/** Install the review's schedule on this host. Never throws on a scheduler failure: a FAIL line instead. */
export function installSchedule(args) {
  const p = plan(args);
  const lines = [`schedule ${p.host}: ${p.platform}`];
  if (notAccountHome(args, p)) return { lines: [...lines, `SKIP ${p.home} is not the account home`] };
  if (p.platform === 'darwin') installDarwin(p, lines);
  else if (p.platform === 'win32') for (const l of schtasks(p)) lines.push(`schedule by hand: ${l}`);
  else installCron(p, lines);
  return { lines };
}

/** Remove the review's schedule from this host: its two plists, or its marked crontab block. */
export function removeSchedule(args) {
  const p = plan(args);
  const lines = [`schedule ${p.host}: ${p.platform}`];
  if (notAccountHome(args, p)) return { lines: [...lines, `SKIP ${p.home} is not the account home`] };
  if (p.platform === 'darwin') removeDarwin(p, lines);
  else if (p.platform === 'win32') {
    lines.push('remove by hand: schtasks /Delete /F /TN harness-review-daily');
    if (p.week) lines.push('remove by hand: schtasks /Delete /F /TN harness-review-week');
  } else removeCron(p, lines);
  return { lines };
}
