/**
 * Tests for the install-side `harness` commands (skills/harness-bootstrap/runtime/commands/{install,uninstall,
 * rollback,version,host,doctor}.mjs, runtime/install/args.mjs) and DEC-29 (runtime/install/legacy-retro.mjs):
 * the CLI on a temp HOME, the flag parser's usage and help, and the removal of the old retro-weekly schedule
 * with an injected runner. Every spawn has HOME and HARNESS_HOME under os.tmpdir(); nothing reaches the real
 * home directory, launchd or a crontab.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { pathToFileURL } = require('url');
const { test, before, after } = require('node:test');

const ROOT = path.join(__dirname, '..', '..');
const SKILL = path.join(ROOT, 'skills', 'harness-bootstrap');
const RUNTIME = path.join(SKILL, 'runtime');
const HARNESS = path.join(RUNTIME, 'harness.mjs');
const LABEL = 'local.harness.retro-weekly';

// A guard: anything that falls back to the process home lands in a temp dir, never the real one.
process.env.HOME = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-install-cli-guard-')));

const cleanup = [process.env.HOME];
let legacy;
let flow;
let core;

function tmp(prefix) {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  cleanup.push(d);
  return d;
}

function write(p, text) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text);
}

/** The env of every spawn: temp HOME and HARNESS_HOME, no ~/.local/bin on PATH, no host or bindings overrides. */
function cliEnv(home) {
  const env = { ...process.env, HOME: home, HARNESS_HOME: path.join(home, '.agents', 'harness') };
  for (const k of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'HARNESS_BINDINGS', 'HARNESS_BINDINGS_REF', 'HARNESS_LEASE_DIR']) delete env[k];
  for (const k of Object.keys(env)) if (k.startsWith('GIT_')) delete env[k];
  env.PATH = String(process.env.PATH || '').split(path.delimiter).filter(p => p && !/[/\\]\.local[/\\]bin[/\\]?$/.test(p)).join(path.delimiter);
  return env;
}

/** Run a command in its own process group; the group is killed on timeout and when it ends. */
function run(cmd, args, { cwd, env, timeoutMs = 90000 } = {}) {
  return new Promise(resolve => {
    const child = spawn(cmd, args, { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const killGroup = () => {
      try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ }
    };
    const timer = setTimeout(killGroup, timeoutMs);
    child.stdout.on('data', c => { stdout += c; });
    child.stderr.on('data', c => { stderr += c; });
    child.on('error', err => { clearTimeout(timer); killGroup(); resolve({ status: -1, stdout, stderr: String(err) }); });
    child.on('close', (status, signal) => { clearTimeout(timer); killGroup(); resolve({ status, signal, stdout, stderr }); });
  });
}

const CWD = tmp('harness-install-cli-cwd-');
const harness = (home, args, bin = HARNESS) => run(process.execPath, [bin, ...args], { cwd: CWD, env: cliEnv(home) });
const linesOf = text => text.split('\n').filter(Boolean);
const last = text => { const l = linesOf(text); return l[l.length - 1]; };

/** Every entry under dir (lstat: type, size, mode, mtime, inode), sorted. */
function walk(dir) {
  const out = [];
  const visit = (abs, rel) => {
    for (const name of fs.readdirSync(abs).sort()) {
      const a = path.join(abs, name);
      const r = rel ? `${rel}/${name}` : name;
      const st = fs.lstatSync(a);
      const kind = st.isSymbolicLink() ? `link:${fs.readlinkSync(a)}` : st.isDirectory() ? 'dir' : 'file';
      out.push(`${r} ${kind} ${st.size} ${st.mode} ${st.mtimeMs} ${st.ino}`);
      if (st.isDirectory() && !st.isSymbolicLink()) visit(a, r);
    }
  };
  visit(dir, '');
  return out;
}

/** A runner that records each call and answers from `answers` (cmd -> result or function). */
function recorder(answers = {}) {
  const calls = [];
  const fn = (cmd, args, opts = {}) => {
    calls.push({ cmd, args, input: opts.input });
    const a = answers[`${cmd} ${args.join(' ')}`] ?? answers[cmd];
    const res = typeof a === 'function' ? a(cmd, args, opts) : a;
    return res ?? { status: 0, stdout: '', stderr: '' };
  };
  return { fn, calls };
}

const PLIST_TEXT = '<?xml version="1.0"?>\n<plist><dict><key>Label</key><string>local.harness.retro-weekly</string></dict></plist>\n';
const T = '2026-11-26T10:20:30.000Z';
const STAMP = '20261126-102030';

before(async () => {
  const load = file => import(pathToFileURL(file).href);
  [legacy, flow, core] = await Promise.all([
    load(path.join(RUNTIME, 'install', 'legacy-retro.mjs')),
    load(path.join(RUNTIME, 'install', 'index.mjs')),
    load(path.join(SKILL, 'scripts', 'lib', 'retro-weekly-core.mjs')),
  ]);
});

after(() => {
  for (const d of cleanup) fs.rmSync(d, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------------------------------------
// The CLI on one temp HOME, in order: host before install, a dry run, two installs, version, host, doctor,
// rollback, uninstall twice. A fake retro-weekly plist sits in HOME the whole time and is never touched.

const HOME = tmp('harness-install-cli-home-');
const HH = path.join(HOME, '.agents', 'harness');
const PLIST = path.join(HOME, 'Library', 'LaunchAgents', `${LABEL}.plist`);
write(PLIST, PLIST_TEXT);
let V;

test('host before any install: HOST none on stderr, code 1', async () => {
  const r = await harness(HOME, ['host']);
  assert.strictEqual(r.status, 1, r.stdout + r.stderr);
  assert.strictEqual(r.stdout, '');
  assert.strictEqual(r.stderr, 'HOST none: run harness install --host <name>\n');
});

test('install --dry-run: ends INSTALLED <v> current (dry run) and writes nothing under HOME', async () => {
  const tree = walk(HOME);
  const r = await harness(HOME, ['install', '--host', 'mac', '--hosts', 'claude', '--dry-run']);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.match(last(r.stdout), /^INSTALLED 14-[0-9a-f]{8} current \(dry run\)$/, r.stdout);
  assert.ok(linesOf(r.stdout).includes('INSTALL host mac'), r.stdout);
  assert.deepStrictEqual(walk(HOME), tree, 'the dry run wrote under HOME');
  assert.ok(!fs.existsSync(path.join(HOME, '.claude')), 'the dry run created ~/.claude');
});

test('install twice: the same <v>, current set, the old plist kept (legacy-retro SKIP on a temp HOME)', async () => {
  const r1 = await harness(HOME, ['install', '--host', 'mac', '--hosts', 'claude']);
  assert.strictEqual(r1.status, 0, r1.stdout + r1.stderr);
  const m = last(r1.stdout).match(/^INSTALLED (14-[0-9a-f]{8}) current$/);
  assert.ok(m, r1.stdout);
  V = m[1];
  const r2 = await harness(HOME, ['install', '--host', 'mac', '--hosts', 'claude']);
  assert.strictEqual(r2.status, 0, r2.stdout + r2.stderr);
  assert.strictEqual(last(r2.stdout), `INSTALLED ${V} current`, 'a second install gave another version (a template edited in between?)');
  assert.ok(linesOf(r2.stdout).includes(`INSTALL runtime ${V} reused`), r2.stdout);
  for (const out of [r1.stdout, r2.stdout]) {
    assert.ok(linesOf(out).some(l => l.startsWith('INSTALL legacy-retro SKIP ')), out);
    assert.ok(linesOf(out).some(l => l.startsWith('WIRE claude added ')), out);
    assert.ok(linesOf(out).includes('WIRE codex SKIP not selected or not detected'), out);
  }
  assert.strictEqual(fs.readFileSync(PLIST, 'utf8'), PLIST_TEXT, 'the plist in the temp HOME was touched');
  assert.ok(fs.existsSync(path.join(HOME, '.claude', 'settings.json')));
  assert.ok(!fs.existsSync(path.join(HOME, '.codex')), 'install touched Codex');
  assert.ok(!fs.existsSync(path.join(HOME, '.zcode')), 'install touched ZCode');
  assert.strictEqual(fs.readlinkSync(path.join(HH, 'runtime', 'current')), V);
});

test('install again with the installed copy\'s CLI: the same <v> reused, one version dir, INSTALLED <v> current', async () => {
  const home = tmp('harness-install-cli-repeat-');
  const hh = path.join(home, '.agents', 'harness');
  const flags = ['install', '--host', 'mac', '--hosts', 'claude'];
  const r1 = await harness(home, flags);
  assert.strictEqual(r1.status, 0, r1.stdout + r1.stderr);
  const m = last(r1.stdout).match(/^INSTALLED (14-[0-9a-f]{8}) current$/);
  assert.ok(m, r1.stdout);
  const v = m[1];
  const installed = path.join(hh, 'runtime', 'current', 'runtime', 'harness.mjs');
  const r2 = await harness(home, flags, installed);
  assert.strictEqual(r2.status, 0, r2.stdout + r2.stderr);
  assert.ok(linesOf(r2.stdout).includes(`INSTALL runtime ${v} reused`), r2.stdout);
  assert.ok(!linesOf(r2.stdout).some(l => l.startsWith('INSTALL FAIL')), r2.stdout);
  for (const out of [r1.stdout, r2.stdout]) {
    // the real schedule runs, and refuses a temp HOME: launchd and cron belong to the account
    assert.ok(linesOf(out).some(l => l.startsWith('SKIP ') && l.endsWith(' is not the account home')), out);
    assert.ok(!linesOf(out).some(l => /^(wrote|loaded) /.test(l)), out);
    assert.ok(linesOf(out).some(l => l.startsWith('INSTALL legacy-retro SKIP ')), out);
  }
  assert.strictEqual(last(r2.stdout), `INSTALLED ${v} current`);
  assert.deepStrictEqual(fs.readdirSync(path.join(hh, 'runtime')).sort(), [v, 'current'].sort());
  assert.strictEqual(fs.readlinkSync(path.join(hh, 'runtime', 'current')), v);
});

test('version: the source copy and CURRENT <v>; through the shim, the installed copy', async () => {
  const r = await harness(HOME, ['version']);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(linesOf(r.stdout), [`HARNESS source skill 14 dir ${SKILL}`, `CURRENT ${V}`]);
  const j = await harness(HOME, ['version', '--json']);
  assert.strictEqual(j.status, 0, j.stderr);
  assert.deepStrictEqual(JSON.parse(j.stdout), { harness: 'source', skill: 14, plugin: null, sha: null, node: null, dir: SKILL, current: V });

  const viaShim = await run(path.join(HH, 'bin', 'harness'), ['version'], { cwd: CWD, env: cliEnv(HOME) });
  assert.strictEqual(viaShim.status, 0, viaShim.stdout + viaShim.stderr);
  const [head, cur] = linesOf(viaShim.stdout);
  assert.match(head, new RegExp(`^HARNESS ${V} skill 14 plugin \\S+ sha ([0-9a-f]{8}|-) node \\S+ dir `), head);
  assert.ok(head.endsWith(` dir ${path.join(HH, 'runtime', V)}`), head);
  assert.strictEqual(cur, `CURRENT ${V}`);
});

test('host: HOST mac and one MODELS line per agent host; --json is host.json', async () => {
  const r = await harness(HOME, ['host']);
  assert.strictEqual(r.status, 0, r.stderr);
  const lines = linesOf(r.stdout);
  assert.strictEqual(lines[0], 'HOST mac');
  const models = JSON.parse(fs.readFileSync(path.join(SKILL, 'templates', 'harness-models.json'), 'utf8')).hosts;
  assert.deepStrictEqual(lines.slice(1), Object.entries(models).map(([n, m]) => `MODELS ${n} main=${m.main.model} bounded=${m.bounded.model}`));
  const j = await harness(HOME, ['host', '--json']);
  assert.strictEqual(j.status, 0, j.stderr);
  assert.deepStrictEqual(JSON.parse(j.stdout), JSON.parse(fs.readFileSync(path.join(HH, 'host.json'), 'utf8')));
});

test('doctor --hosts claude --no-probe: 0 or 1, ends DOCTOR OK or a DOCTOR FAIL line, every line in a C6 form', async () => {
  const r = await harness(HOME, ['doctor', '--hosts', 'claude', '--no-probe']);
  assert.ok(r.status === 0 || r.status === 1, `exit ${r.status}\n${r.stdout}${r.stderr}`);
  const lines = linesOf(r.stdout);
  for (const l of lines) assert.match(l, /^DOCTOR (OK|WARN \S+ .+|FAIL \S+ .+|OK \S+.*)$/, l);
  const end = lines[lines.length - 1];
  assert.ok(end === 'DOCTOR OK' || /^DOCTOR FAIL \S+/.test(end), end);
  assert.strictEqual(r.status === 0, end === 'DOCTOR OK', r.stdout);
  assert.ok(!lines.some(l => / (wire-codex|wire-zcode|codex-agents|hook-noop)( |$)/.test(l)), r.stdout);
  const j = await harness(HOME, ['doctor', '--hosts', 'claude', '--no-probe', '--json']);
  const obj = JSON.parse(j.stdout);
  assert.strictEqual(obj.ok, r.status === 0);
  assert.deepStrictEqual(obj.lines, lines);
});

test('rollback with one version: ROLLBACK NONE, code 1; --to an unknown version: ROLLBACK FAIL, code 1', async () => {
  const r = await harness(HOME, ['rollback']);
  assert.strictEqual(r.status, 1, r.stdout + r.stderr);
  assert.deepStrictEqual(linesOf(r.stdout), ['ROLLBACK NONE']);
  const bad = await harness(HOME, ['rollback', '--to', '14-deadbeef']);
  assert.strictEqual(bad.status, 1);
  assert.match(bad.stdout, /^ROLLBACK FAIL 14-deadbeef /);
  assert.strictEqual(fs.readlinkSync(path.join(HH, 'runtime', 'current')), V, 'rollback moved current');
});

test('uninstall: code 0, ends UNINSTALLED; a second run finds nothing and changes nothing; the plist stays', async () => {
  const r = await harness(HOME, ['uninstall', '--hosts', 'claude']);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.strictEqual(last(r.stdout), 'UNINSTALLED');
  const tree = walk(HOME);
  const again = await harness(HOME, ['uninstall', '--hosts', 'claude']);
  assert.strictEqual(again.status, 0, again.stdout + again.stderr);
  for (const line of [
    `UNINSTALL path none ${path.join(HOME, '.local', 'bin', 'harness')}`,
    `UNINSTALL shim none ${path.join(HH, 'bin', 'harness')}`,
    `UNINSTALL current none ${path.join(HH, 'runtime', 'current')}`,
    `UNINSTALL runtime kept ${V}`,
    'UNINSTALLED',
  ]) assert.ok(linesOf(again.stdout).includes(line), `missing ${line}\n${again.stdout}`);
  assert.deepStrictEqual(walk(HOME), tree, 'a second uninstall changed files');
  assert.strictEqual(fs.readFileSync(PLIST, 'utf8'), PLIST_TEXT);
});

test('usage: an unknown flag is code 2 with the usage on stderr; --help and -h are code 0 with it on stdout', async () => {
  const empty = tmp('harness-install-cli-usage-');
  for (const cmd of ['install', 'uninstall', 'rollback', 'version', 'host', 'doctor']) {
    const bad = await harness(empty, [cmd, '--bogus']);
    assert.strictEqual(bad.status, 2, `${cmd}: exit ${bad.status}\n${bad.stderr}`);
    assert.strictEqual(bad.stdout, '');
    assert.ok(bad.stderr.startsWith(`harness ${cmd}: `), bad.stderr);
    assert.ok(bad.stderr.includes(`\nusage: harness ${cmd}`), bad.stderr);
    for (const flag of ['--help', '-h']) {
      const help = await harness(empty, [cmd, flag]);
      assert.strictEqual(help.status, 0, `${cmd} ${flag}: exit ${help.status}\n${help.stderr}`);
      assert.ok(help.stdout.startsWith(`usage: harness ${cmd}`), help.stdout);
      assert.strictEqual(help.stderr, '');
    }
  }
  for (const args of [['install', '--hosts', 'claude,nope'], ['doctor', '--hosts', ''], ['rollback', 'extra'], ['install', '--host']]) {
    const r = await harness(empty, args);
    assert.strictEqual(r.status, 2, `${args.join(' ')}: exit ${r.status}\n${r.stdout}${r.stderr}`);
    assert.ok(r.stderr.startsWith(`harness ${args[0]}: `), r.stderr);
  }
  assert.deepStrictEqual(fs.readdirSync(empty), [], 'a usage error wrote under HOME');
});

// ---------------------------------------------------------------------------------------------------------
// DEC-29: removeLegacyRetro with an injected runner.

test('legacy-retro: LABEL is the retro-weekly label', () => {
  assert.strictEqual(legacy.LABEL, core.LABEL);
  assert.strictEqual(legacy.LABEL, LABEL);
});

test('legacy-retro darwin with a plist: one bootout with the label, the plist moved under harnessHome/backup', () => {
  const home = tmp('legacy-retro-darwin-');
  const hh = path.join(home, '.agents', 'harness');
  const plist = path.join(home, 'Library', 'LaunchAgents', `${LABEL}.plist`);
  write(plist, PLIST_TEXT);
  const rec = recorder({ launchctl: { status: 3, stdout: '', stderr: 'Boot-out failed: 3: No such process' } });
  const res = legacy.removeLegacyRetro({ home, harnessHome: hh, platform: 'darwin', uid: 501, now: T, run: rec.fn });
  const dst = path.join(hh, 'backup', `${LABEL}.plist.${STAMP}`);
  assert.deepStrictEqual(rec.calls, [{ cmd: 'launchctl', args: ['bootout', `gui/501/${LABEL}`], input: undefined }]);
  assert.deepStrictEqual(res.lines, [`INSTALL legacy-retro OK removed launchd job ${LABEL}, plist moved to ${dst}`]);
  assert.ok(!fs.existsSync(plist), 'the plist is still in LaunchAgents');
  assert.strictEqual(fs.readFileSync(dst, 'utf8'), PLIST_TEXT);
});

test('legacy-retro darwin dry run: the same read, no call, no move, a would line', () => {
  const home = tmp('legacy-retro-dry-');
  const hh = path.join(home, '.agents', 'harness');
  const plist = path.join(home, 'Library', 'LaunchAgents', `${LABEL}.plist`);
  write(plist, PLIST_TEXT);
  const rec = recorder();
  const res = legacy.removeLegacyRetro({ home, harnessHome: hh, platform: 'darwin', uid: 501, now: T, run: rec.fn, dryRun: true });
  assert.deepStrictEqual(rec.calls, []);
  assert.deepStrictEqual(res.lines, [`INSTALL legacy-retro OK would remove launchd job ${LABEL}, plist would move to ${path.join(hh, 'backup', `${LABEL}.plist.${STAMP}`)}`]);
  assert.strictEqual(fs.readFileSync(plist, 'utf8'), PLIST_TEXT);
  assert.ok(!fs.existsSync(hh), 'the dry run wrote the backup dir');
});

test('legacy-retro darwin with no plist: none and no call', () => {
  const home = tmp('legacy-retro-none-');
  const rec = recorder();
  const res = legacy.removeLegacyRetro({ home, platform: 'darwin', uid: 501, now: T, run: rec.fn });
  assert.deepStrictEqual(res.lines, ['INSTALL legacy-retro OK none']);
  assert.deepStrictEqual(rec.calls, []);
});

const CRON = [
  'MAILTO=""',
  `0 9 * * 1 /usr/local/bin/node ${path.join('/', 'opt', 'retro-weekly', 'scripts', 'retro-weekly.mjs')} --run --home /var/harness`,
  '# 0 9 * * 1 node retro-weekly.mjs --run (the old line, kept as a note)',
  '*/15 * * * * /usr/bin/backup-notes.sh',
  '',
].join('\n');

test('legacy-retro linux: only the retro-weekly line goes, the comment stays, the backup is the old text', () => {
  const home = tmp('legacy-retro-linux-');
  const hh = path.join(home, '.agents', 'harness');
  const rec = recorder({ 'crontab -l': { status: 0, stdout: CRON, stderr: '' }, 'crontab -': { status: 0, stdout: '', stderr: '' } });
  const res = legacy.removeLegacyRetro({ home, harnessHome: hh, platform: 'linux', now: T, run: rec.fn });
  const backup = path.join(hh, 'backup', `crontab.${STAMP}`);
  assert.deepStrictEqual(res.lines, [`INSTALL legacy-retro OK removed 1 crontab line(s), backup ${backup}`]);
  assert.strictEqual(rec.calls.length, 2);
  assert.deepStrictEqual(rec.calls[0], { cmd: 'crontab', args: ['-l'], input: undefined });
  assert.deepStrictEqual(rec.calls[1], {
    cmd: 'crontab',
    args: ['-'],
    input: 'MAILTO=""\n# 0 9 * * 1 node retro-weekly.mjs --run (the old line, kept as a note)\n*/15 * * * * /usr/bin/backup-notes.sh\n',
  });
  assert.strictEqual(fs.readFileSync(backup, 'utf8'), CRON);
});

test('legacy-retro linux: a failed write is one FAIL line', () => {
  const home = tmp('legacy-retro-linux-fail-');
  const rec = recorder({ 'crontab -l': { status: 0, stdout: CRON, stderr: '' }, 'crontab -': { status: 1, stdout: '', stderr: 'crontab: permission denied\nmore\n' } });
  const res = legacy.removeLegacyRetro({ home, platform: 'linux', now: T, run: rec.fn });
  assert.deepStrictEqual(res.lines, ['INSTALL legacy-retro FAIL crontab: crontab: permission denied']);
  assert.strictEqual(rec.calls.length, 2);
});

test('legacy-retro linux with no crontab, or none of its lines: none, nothing written', () => {
  const home = tmp('legacy-retro-linux-none-');
  const hh = path.join(home, '.agents', 'harness');
  const noTab = recorder({ 'crontab -l': { status: 1, stdout: '', stderr: 'no crontab for user' } });
  assert.deepStrictEqual(legacy.removeLegacyRetro({ home, harnessHome: hh, platform: 'linux', now: T, run: noTab.fn }).lines, ['INSTALL legacy-retro OK none']);
  assert.strictEqual(noTab.calls.length, 1);
  const other = recorder({ 'crontab -l': { status: 0, stdout: '*/15 * * * * /usr/bin/backup-notes.sh\n# retro-weekly.mjs once\n', stderr: '' } });
  assert.deepStrictEqual(legacy.removeLegacyRetro({ home, harnessHome: hh, platform: 'linux', now: T, run: other.fn }).lines, ['INSTALL legacy-retro OK none']);
  assert.strictEqual(other.calls.length, 1);
  assert.ok(!fs.existsSync(hh));
});

const FIND_LINE = '0 0 * * * /usr/bin/find /data -name retro-weekly.mjs -print > /tmp/r';

/**
 * The crontab line v13's retro-weekly --install wrote (retro-weekly-core scheduleLines, removed in v14 with the
 * weekly --run job), pinned here because the hosts still carry it: legacy-retro must recognise exactly this line.
 */
function v13CronLine(oldHome) {
  const q = (s) => `'${s.replace(/'/g, "'\\''")}'`;
  const dir = `${oldHome}/retro-weekly`;
  return `0 9 * * 1 mkdir -p ${q(`${dir}/logs`)} && /usr/local/bin/node ${q(`${dir}/scripts/retro-weekly.mjs`)} --run --home ${q(oldHome)} >> ${q(`${dir}/logs/retro-weekly.log`)} 2>&1`;
}

test('legacy-retro linux: the real scheduleLines cron line goes, a line that only names retro-weekly.mjs stays', () => {
  const home = tmp('legacy-retro-linux-real-');
  const hh = path.join(home, '.agents', 'harness');
  const oldHome = '/var/lib/old harness';
  const cron = v13CronLine(oldHome);
  assert.ok(cron.includes("retro-weekly/scripts/retro-weekly.mjs' --run "), cron);
  const text = `${cron}\n${FIND_LINE}\n`;
  const rec = recorder({ 'crontab -l': { status: 0, stdout: text, stderr: '' }, 'crontab -': { status: 0, stdout: '', stderr: '' } });
  const res = legacy.removeLegacyRetro({ home, harnessHome: hh, platform: 'linux', now: T, run: rec.fn });
  const backup = path.join(hh, 'backup', `crontab.${STAMP}`);
  assert.deepStrictEqual(res.lines, [`INSTALL legacy-retro OK removed 1 crontab line(s), backup ${backup}`]);
  assert.deepStrictEqual(rec.calls[1], { cmd: 'crontab', args: ['-'], input: `${FIND_LINE}\n` });
  assert.strictEqual(fs.readFileSync(backup, 'utf8'), text);
});

test('legacy-retro linux: a job that has the old command only as data, or not as its command, stays (F-7)', () => {
  const home = tmp('legacy-retro-linux-data-');
  const hh = path.join(home, '.agents', 'harness');
  const text = [
    '0 0 * * * /usr/bin/grep -F "retro-weekly/scripts/retro-weekly.mjs --run " /owner/jobs.log > /owner/report',
    "5 0 * * * printf '%s\\n' 'node /opt/retro-weekly/scripts/retro-weekly.mjs --run' >> /owner/notes",
    '10 0 * * * /usr/bin/owner-audit /usr/local/bin/node /opt/retro-weekly/scripts/retro-weekly.mjs --run',
    "15 0 * * * echo 'owner; node /opt/retro-weekly/scripts/retro-weekly.mjs --run ' >> /owner/notes",
    '',
  ].join('\n');
  const rec = recorder({ 'crontab -l': { status: 0, stdout: text, stderr: '' } });
  const res = legacy.removeLegacyRetro({ home, harnessHome: hh, platform: 'linux', now: T, run: rec.fn });
  assert.deepStrictEqual(res.lines, ['INSTALL legacy-retro OK none']);
  assert.deepStrictEqual(rec.calls, [{ cmd: 'crontab', args: ['-l'], input: undefined }]);
  assert.ok(!fs.existsSync(hh));
});

test('legacy-retro linux: the real scheduleLines line for a home with an apostrophe goes (F-18)', () => {
  const home = tmp('legacy-retro-linux-quote-');
  const hh = path.join(home, '.agents', 'harness');
  const oldHome = "/var/lib/owner's harness";
  const cron = v13CronLine(oldHome);
  assert.ok(cron.includes("'/var/lib/owner'\\''s harness/retro-weekly/scripts/retro-weekly.mjs' --run "), cron);
  const rec = recorder({ 'crontab -l': { status: 0, stdout: `${cron}\n${FIND_LINE}\n`, stderr: '' }, 'crontab -': { status: 0, stdout: '', stderr: '' } });
  const res = legacy.removeLegacyRetro({ home, harnessHome: hh, platform: 'linux', now: T, run: rec.fn });
  assert.deepStrictEqual(res.lines, [`INSTALL legacy-retro OK removed 1 crontab line(s), backup ${path.join(hh, 'backup', `crontab.${STAMP}`)}`]);
  assert.deepStrictEqual(rec.calls[1], { cmd: 'crontab', args: ['-'], input: `${FIND_LINE}\n` });
});

test('legacy-retro linux: a crontab with only a line that names retro-weekly.mjs is none, no crontab - call', () => {
  const home = tmp('legacy-retro-linux-find-');
  const hh = path.join(home, '.agents', 'harness');
  const rec = recorder({ 'crontab -l': { status: 0, stdout: `${FIND_LINE}\n`, stderr: '' } });
  const res = legacy.removeLegacyRetro({ home, harnessHome: hh, platform: 'linux', now: T, run: rec.fn });
  assert.deepStrictEqual(res.lines, ['INSTALL legacy-retro OK none']);
  assert.deepStrictEqual(rec.calls, [{ cmd: 'crontab', args: ['-l'], input: undefined }]);
  assert.ok(!fs.existsSync(hh));
});

test('legacy-retro other platforms: SKIP <platform>', () => {
  const rec = recorder();
  const res = legacy.removeLegacyRetro({ home: tmp('legacy-retro-win-'), platform: 'win32', run: rec.fn });
  assert.deepStrictEqual(res.lines, ['INSTALL legacy-retro SKIP win32']);
  assert.deepStrictEqual(rec.calls, []);
});

test('legacy-retro with no run on a temp home: SKIP, and the plist is still there', () => {
  const home = tmp('legacy-retro-norun-');
  const plist = path.join(home, 'Library', 'LaunchAgents', `${LABEL}.plist`);
  write(plist, PLIST_TEXT);
  for (const platform of ['darwin', 'linux']) {
    const res = legacy.removeLegacyRetro({ home, platform, now: T });
    assert.deepStrictEqual(res.lines, [`INSTALL legacy-retro SKIP ${home} is not the account home`]);
  }
  assert.strictEqual(fs.readFileSync(plist, 'utf8'), PLIST_TEXT);
  assert.ok(!fs.existsSync(path.join(home, '.agents')));
});

// ---------------------------------------------------------------------------------------------------------
// install() runs legacy-retro as the step after the schedule, and only when the schedule ran.

/** A small skill dir (version 14), with or without a schedule module that logs its calls. */
function makeSkill({ schedule, scheduleLine = null }) {
  const base = tmp('harness-install-cli-skill-');
  const skillDir = path.join(base, 'skill');
  write(path.join(skillDir, 'SKILL.md'), '---\nname: harness-bootstrap\nversion: 14\n---\n\n# Skill\n');
  write(path.join(skillDir, 'templates', 'harness-models.json'), fs.readFileSync(path.join(SKILL, 'templates', 'harness-models.json')));
  write(path.join(skillDir, 'runtime', 'harness.mjs'), "console.log('RUNTIME');\n");
  const log = path.join(base, 'schedule-calls.jsonl');
  if (schedule) {
    write(path.join(skillDir, 'runtime', 'review', 'schedule.mjs'), [
      "import fs from 'node:fs';",
      `const LOG = ${JSON.stringify(log)};`,
      scheduleLine
        ? `export function installSchedule() { fs.appendFileSync(LOG, 'install\\n'); return { lines: ['schedule mac: darwin', ${JSON.stringify(scheduleLine)}] }; }`
        : "export function installSchedule(a) { fs.appendFileSync(LOG, 'install\\n'); return { lines: ['SCHEDULE install' + (a.dryRun ? ' would write' : ' ok')] }; }",
      "export function removeSchedule() { fs.appendFileSync(LOG, 'remove\\n'); return { lines: ['SCHEDULE remove ok'] }; }",
      '',
    ].join('\n'));
  }
  return { skillDir, log };
}

function installArgs(home, S, extra = {}) {
  return {
    home, harnessHome: path.join(home, '.agents', 'harness'), skillDir: S.skillDir, agentsDir: null, hostFlag: 'mac',
    node: process.execPath, hosts: { claude: false, codex: false, zcode: false }, now: T, platform: 'darwin', uid: 501, ...extra,
  };
}

test('install() with a schedule module: legacy-retro runs after it and moves the plist', async () => {
  const S = makeSkill({ schedule: true });
  const home = tmp('harness-install-cli-flow-');
  const plist = path.join(home, 'Library', 'LaunchAgents', `${LABEL}.plist`);
  write(plist, PLIST_TEXT);
  const rec = recorder({ launchctl: () => ({ status: fs.existsSync(S.log) ? 0 : 99, stdout: '', stderr: '' }) });
  const r = await flow.install(installArgs(home, S, { run: rec.fn }));
  assert.strictEqual(r.code, 0, r.lines.join('\n'));
  const dst = path.join(home, '.agents', 'harness', 'backup', `${LABEL}.plist.${STAMP}`);
  const legacyLine = `INSTALL legacy-retro OK removed launchd job ${LABEL}, plist moved to ${dst}`;
  const iSchedule = r.lines.indexOf('SCHEDULE install ok');
  const iLegacy = r.lines.indexOf(legacyLine);
  assert.ok(iSchedule >= 0 && iLegacy > iSchedule, r.lines.join('\n'));
  assert.strictEqual(r.lines[r.lines.length - 1], `INSTALLED ${r.v} current`);
  assert.deepStrictEqual(rec.calls.map(c => [c.cmd, ...c.args]), [['launchctl', 'bootout', `gui/501/${LABEL}`]]);
  assert.strictEqual(fs.readFileSync(S.log, 'utf8'), 'install\n', 'the schedule ran before the bootout');
  assert.ok(!fs.existsSync(plist));
  assert.strictEqual(fs.readFileSync(dst, 'utf8'), PLIST_TEXT);

  // uninstall and rollback never call it, and never bring the plist back.
  const u = await flow.uninstall({ home, harnessHome: path.join(home, '.agents', 'harness'), hosts: { claude: false, codex: false, zcode: false } });
  assert.strictEqual(u.code, 0, u.lines.join('\n'));
  assert.ok(!u.lines.some(l => l.includes('legacy-retro')), u.lines.join('\n'));
  assert.strictEqual(rec.calls.length, 1);
  assert.ok(!fs.existsSync(plist));
});

test('install() when the schedule fails or skips: the old job stays (DEC-29), legacy-retro SKIP, no call', async () => {
  for (const line of ['FAIL launchctl bootstrap local.harness.review-daily: Bootstrap failed: 5', 'SKIP /elsewhere is not the account home']) {
    const S = makeSkill({ schedule: true, scheduleLine: line });
    const home = tmp('harness-install-cli-flow-schedfail-');
    const plist = path.join(home, 'Library', 'LaunchAgents', `${LABEL}.plist`);
    write(plist, PLIST_TEXT);
    const rec = recorder();
    const r = await flow.install(installArgs(home, S, { run: rec.fn }));
    assert.strictEqual(r.code, 0, r.lines.join('\n'));
    assert.ok(r.lines.includes(line), r.lines.join('\n'));
    assert.ok(r.lines.includes('INSTALL legacy-retro SKIP the review schedule is not installed'), r.lines.join('\n'));
    assert.deepStrictEqual(rec.calls, []);
    assert.strictEqual(fs.readFileSync(plist, 'utf8'), PLIST_TEXT);
  }
});

test('install() dry run with a schedule module: legacy-retro would remove, nothing moved', async () => {
  const S = makeSkill({ schedule: true });
  const home = tmp('harness-install-cli-flow-dry-');
  const plist = path.join(home, 'Library', 'LaunchAgents', `${LABEL}.plist`);
  write(plist, PLIST_TEXT);
  const rec = recorder();
  const r = await flow.install(installArgs(home, S, { run: rec.fn, dryRun: true }));
  assert.strictEqual(r.code, 0, r.lines.join('\n'));
  assert.ok(r.lines.some(l => l.startsWith('INSTALL legacy-retro OK would remove launchd job ')), r.lines.join('\n'));
  assert.deepStrictEqual(rec.calls, []);
  assert.strictEqual(fs.readFileSync(plist, 'utf8'), PLIST_TEXT);
});

test('install() without a schedule module: the SKIP line, no call, the plist stays', async () => {
  const S = makeSkill({ schedule: false });
  const home = tmp('harness-install-cli-flow-none-');
  const plist = path.join(home, 'Library', 'LaunchAgents', `${LABEL}.plist`);
  write(plist, PLIST_TEXT);
  const rec = recorder();
  const r = await flow.install(installArgs(home, S, { run: rec.fn }));
  assert.strictEqual(r.code, 0, r.lines.join('\n'));
  assert.ok(r.lines.includes('INSTALL schedule SKIP not built'), r.lines.join('\n'));
  assert.ok(r.lines.includes('INSTALL legacy-retro SKIP the review schedule is not installed'), r.lines.join('\n'));
  assert.deepStrictEqual(rec.calls, []);
  assert.strictEqual(fs.readFileSync(plist, 'utf8'), PLIST_TEXT);
});

test('install() when legacy-retro throws: INSTALL FAIL legacy-retro <why>, code 1', async () => {
  const S = makeSkill({ schedule: true });
  const home = tmp('harness-install-cli-flow-throw-');
  write(path.join(home, 'Library', 'LaunchAgents', `${LABEL}.plist`), PLIST_TEXT);
  const r = await flow.install(installArgs(home, S, { run: () => { throw new Error('launchctl exploded\nsecond line'); } }));
  assert.strictEqual(r.code, 1);
  assert.strictEqual(r.lines[r.lines.length - 1], 'INSTALL FAIL legacy-retro launchctl exploded second line');
});
