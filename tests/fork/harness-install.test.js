/**
 * Tests for the harness runtime install flows (skills/harness-bootstrap/runtime/install/index.mjs): install,
 * a second install that writes nothing, a new version and rollback, a dry run, a missing schedule module,
 * uninstall, and the first install without a host. Every case runs on temp dirs under os.tmpdir(), with
 * home and harnessHome passed explicitly; nothing reads or writes the real home directory.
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

// A guard: anything that falls back to the process home lands in a temp dir, never the real one.
process.env.HOME = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-install-guard-')));

let flow;
let copy;
let hostfile;
let wire;
const cleanup = [process.env.HOME];

function tmp(prefix) {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  cleanup.push(d);
  return d;
}

function write(p, text) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text);
}

function writeJson(p, value) {
  write(p, `${JSON.stringify(value, null, 2)}\n`);
}

const readJson = p => JSON.parse(fs.readFileSync(p, 'utf8'));

/** Run a command in its own process group; the group is killed on timeout and when it ends. */
function run(cmd, args, { cwd, env, timeoutMs = 20000 } = {}) {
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

const OWN = ['claim-auditor', 'blast-radius-auditor', 'plan-conformance-auditor', 'implementer', 'crosscheck-auditor'];

/** A small skill dir (version 14) with a fake runtime entry, a recording schedule module and the own agents. */
function makeSkill({ schedule = true, agents = OWN } = {}) {
  const base = tmp('harness-install-skill-');
  const skillDir = path.join(base, 'skill');
  write(path.join(skillDir, 'SKILL.md'), '---\nname: harness-bootstrap\nversion: 14\n---\n\n# Skill\n');
  write(path.join(skillDir, 'templates', 'harness-models.json'),
    fs.readFileSync(path.join(SKILL, 'templates', 'harness-models.json')));
  write(path.join(skillDir, 'runtime', 'harness.mjs'), [
    "console.log('RUNTIME ' + process.argv.slice(2).join(' '));",
    "console.log('HARNESS_RUNTIME ' + process.env.HARNESS_RUNTIME);",
    '',
  ].join('\n'));
  const log = path.join(base, 'schedule-calls.jsonl');
  if (schedule) {
    write(path.join(skillDir, 'runtime', 'review', 'schedule.mjs'), [
      "import fs from 'node:fs';",
      `const LOG = ${JSON.stringify(log)};`,
      'function record(fn, a) {',
      "  fs.appendFileSync(LOG, JSON.stringify({ fn, home: a.home, harnessHome: a.harnessHome, host: a.host, shim: a.shim, dryRun: a.dryRun }) + '\\n');",
      "  return { lines: ['SCHEDULE ' + fn + (a.dryRun ? ' would write' : ' ok')] };",
      '}',
      "export function installSchedule(a) { return record('install', a); }",
      "export function removeSchedule(a) { return record('remove', a); }",
      '',
    ].join('\n'));
  }
  const agentsDir = path.join(base, 'agents');
  for (const name of agents) {
    write(path.join(agentsDir, `${name}.md`),
      `---\nname: ${name}\ndescription: The ${name} for shop work\ntools: Read, Grep\nmodel: sonnet\n---\n\nYou are the ${name}.\n`);
  }
  return { base, skillDir, agentsDir, log };
}

const calls = log => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : []);

const OWNER_PRE = { matcher: 'Bash', hooks: [{ type: 'command', command: '/usr/bin/python3 "$HOME/.claude/hooks/shop-guard.py"', timeout: 10 }] };
const OWNER_POST = { matcher: 'Bash', hooks: [{ type: 'command', command: '/usr/bin/python3 "$HOME/.claude/hooks/shop-redact.py"', timeout: 10 }] };

/** A temp HOME: Claude settings with two owner hooks, a .codex dir, a ZCode config, a schema 1 registry. */
function makeHome() {
  const home = tmp('harness-install-home-');
  const harnessHome = path.join(home, '.agents', 'harness');
  const settings = {
    model: 'opus',
    permissions: { allow: ['Bash(node ledger.mjs:*)'] },
    hooks: { PreToolUse: [OWNER_PRE], PostToolUse: [OWNER_POST] },
  };
  writeJson(path.join(home, '.claude', 'settings.json'), settings);
  fs.mkdirSync(path.join(home, '.codex'));
  const zcode = { plugins: { enabledPlugins: { 'shop@market': true } } };
  writeJson(path.join(home, '.zcode', 'cli', 'config.json'), zcode);
  const repo = path.join(home, 'work', 'shop');
  writeJson(path.join(repo, '.agents', 'harness.json'), { home: 'mac' });
  writeJson(path.join(harnessHome, 'repos.json'), { schema: 1, repos: [{ path: repo, project: 'shop', mode: 'plan' }] });
  return {
    home,
    harnessHome,
    settings,
    zcode,
    shim: path.join(harnessHome, 'bin', 'harness'),
    link: path.join(home, '.local', 'bin', 'harness'),
    files: {
      settings: path.join(home, '.claude', 'settings.json'),
      hooks: path.join(home, '.codex', 'hooks.json'),
      config: path.join(home, '.zcode', 'cli', 'config.json'),
      wired: path.join(harnessHome, 'wired.json'),
      repos: path.join(harnessHome, 'repos.json'),
      shim: path.join(harnessHome, 'bin', 'harness'),
      host: path.join(harnessHome, 'host.json'),
    },
  };
}

/** Inode and mtime: an atomic rewrite changes the inode even within one mtime tick. */
function stampOf(p) {
  try {
    const st = fs.lstatSync(p);
    return `${st.ino}:${st.mtimeMs}:${st.size}`;
  } catch {
    return 'absent';
  }
}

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

const backupsUnder = dir => walk(dir).map(l => l.split(' ')[0]).filter(r => r.includes('.harness-bak-') || r.includes('repos.json.bak-'));

function oursRows(hooks) {
  const out = [];
  for (const groups of Object.values(hooks ?? {})) {
    for (const g of groups) for (const h of g.hooks) if (wire.isOurs(h.command)) out.push(h.command);
  }
  return out;
}

const T1 = '2026-11-20T10:00:00.000Z';
const T2 = '2026-11-21T10:00:00.000Z';

// A minimal PATH that still holds the running node: the shim finds node on PATH or from a login shell (DEC-75),
// and a host whose node comes from a version manager under the real home (nvm) has none on /usr/bin:/bin.
const MIN_PATH = `${path.dirname(process.execPath)}:/usr/bin:/bin`;

function args(H, S, extra = {}) {
  return {
    home: H.home, harnessHome: H.harnessHome, skillDir: S.skillDir, agentsDir: S.agentsDir, hostFlag: 'mac',
    node: process.execPath, pluginVersion: '2.2.3-js.18', sha: 'abc123', from: S.skillDir, now: T1, ...extra,
  };
}

const hasLine = (lines, prefix) => lines.some(l => l === prefix || l.startsWith(`${prefix} `));

before(async () => {
  const load = rel => import(pathToFileURL(path.join(RUNTIME, ...rel.split('/'))).href);
  [flow, copy, hostfile, wire] = await Promise.all(['install/index.mjs', 'install/copy.mjs', 'install/hostfile.mjs', 'wire/index.mjs'].map(load));
});

after(() => {
  for (const d of cleanup) fs.rmSync(d, { recursive: true, force: true });
});

// One HOME carries cases 1, 2, 3 and 6 in order.
const S = makeSkill();
const H = makeHome();
let v1;
let v2;

test('1. install: every step, the shim runs the runtime, the PATH link, host.json, registry, wiring, schedule', async () => {
  const r = await flow.install(args(H, S));
  assert.strictEqual(r.code, 0, r.lines.join('\n'));
  v1 = r.v;
  assert.match(v1, /^14-[0-9a-f]{8}$/);
  assert.strictEqual(r.lines[r.lines.length - 1], `INSTALLED ${v1} current`);
  const want = [
    'INSTALL host mac',
    `INSTALL runtime ${v1} new`,
    `INSTALL current ${v1} (was none)`,
    `INSTALL shim ${H.shim} written`,
    `INSTALL path created ${H.link}`,
    `INSTALL path NOTE add ${path.join(H.home, '.local', 'bin')} to PATH`,
    `INSTALL hostfile ${H.files.host} written`,
    'REGISTRY KEEP shop home mac',
    'WIRE claude added 9 removed 0 unchanged 0',
    'WIRE codex added 7 removed 0 unchanged 0',
    'WIRE zcode added 5 removed 0 unchanged 0',
    'WIRE agents written 5 kept-foreign 0',
    'SCHEDULE install ok',
  ];
  for (const line of want) assert.ok(r.lines.includes(line), `missing line: ${line}\n${r.lines.join('\n')}`);
  assert.ok(!r.lines.some(l => l.startsWith('INSTALL agents missing')), 'all five agents were given');
  assert.ok(!r.lines.some(l => l.startsWith('INSTALL FAIL')));

  // The shim runs the fake runtime through `current`.
  const out = await run(H.shim, ['version'], { cwd: H.home, env: { PATH: MIN_PATH, HOME: H.home } });
  assert.strictEqual(out.status, 0, out.stderr);
  assert.ok(out.stdout.split('\n').includes('RUNTIME version'), out.stdout);
  assert.ok(out.stdout.includes(`HARNESS_RUNTIME ${path.join(H.harnessHome, 'runtime', 'current')}`), out.stdout);
  assert.strictEqual(copy.currentVersion(H.harnessHome), v1);

  assert.strictEqual(fs.readlinkSync(H.link), H.shim, 'the PATH link points at the shim');

  const host = hostfile.readHost(H.harnessHome);
  assert.deepStrictEqual(hostfile.validateHost(host), []);
  assert.strictEqual(host.host, 'mac');
  assert.deepStrictEqual(host.models, hostfile.defaultModels(SKILL));
  const reg = readJson(H.files.repos);
  assert.strictEqual(reg.schema, 2);
  assert.strictEqual(reg.repos.length, 1);
  assert.strictEqual(reg.repos[0].home, 'mac');
  assert.strictEqual(reg.repos[0].mode, 'plan');

  const settings = readJson(H.files.settings);
  assert.deepStrictEqual(settings.hooks.PreToolUse[0], OWNER_PRE, 'the owner PreToolUse hook is first and equal');
  assert.deepStrictEqual(settings.hooks.PostToolUse[0], OWNER_POST, 'the owner PostToolUse hook is first and equal');
  assert.strictEqual(JSON.stringify(settings.hooks.PreToolUse[0]), JSON.stringify(OWNER_PRE), 'byte-equal owner hook');
  assert.strictEqual(JSON.stringify(settings.hooks.PostToolUse[0]), JSON.stringify(OWNER_POST), 'byte-equal owner hook');
  const ours = oursRows(settings.hooks);
  assert.strictEqual(ours.length, 9);
  for (const c of ours) assert.ok(c.startsWith(`"${H.shim}" hook `), c);
  assert.deepStrictEqual(settings.permissions.allow, ['Bash(node ledger.mjs:*)', 'EnterWorktree']);
  assert.strictEqual(settings.model, 'opus');

  const agents = fs.readdirSync(path.join(H.home, '.codex', 'agents')).sort();
  assert.deepStrictEqual(agents, OWN.map(n => `${n}.toml`).sort());
  assert.ok(!fs.existsSync(path.join(H.home, '.codex', '.hook-trust')), 'install never writes Codex trust state');
  assert.ok(fs.existsSync(H.files.hooks));
  assert.ok(fs.existsSync(H.files.wired));

  const c = calls(S.log);
  assert.strictEqual(c.length, 1, 'the schedule was called once');
  assert.deepStrictEqual(c[0], { fn: 'install', home: H.home, harnessHome: H.harnessHome, host: 'mac', shim: H.shim, dryRun: false });
});

test('2. install again: code 0 and nothing written; the schedule is called again', async () => {
  const names = Object.keys(H.files);
  const stamps = Object.fromEntries(names.map(n => [n, stampOf(H.files[n])]));
  const linkStamp = stampOf(H.link);
  const backups = backupsUnder(H.home);
  assert.ok(backups.some(b => b.includes('settings.json.harness-bak-')), 'the first install backed up settings.json');

  const r = await flow.install(args(H, S));
  assert.strictEqual(r.code, 0, r.lines.join('\n'));
  assert.strictEqual(r.v, v1);
  assert.strictEqual(r.lines[r.lines.length - 1], `INSTALLED ${v1} current`);
  for (const line of [
    `INSTALL runtime ${v1} reused`,
    `INSTALL current ${v1} (was ${v1})`,
    `INSTALL shim ${H.shim} unchanged`,
    `INSTALL path ok ${H.link}`,
    `INSTALL hostfile ${H.files.host} unchanged`,
    'REGISTRY KEEP shop home mac',
    'WIRE claude added 0 removed 0 unchanged 9',
    'WIRE codex added 0 removed 0 unchanged 7',
    'WIRE zcode added 0 removed 0 unchanged 5',
    'WIRE agents written 0 kept-foreign 0',
  ]) assert.ok(r.lines.includes(line), `missing line: ${line}\n${r.lines.join('\n')}`);
  for (const n of names) assert.strictEqual(stampOf(H.files[n]), stamps[n], `${n} was written again`);
  assert.strictEqual(stampOf(H.link), linkStamp);
  assert.deepStrictEqual(backupsUnder(H.home), backups, 'a new backup was written');
  assert.strictEqual(calls(S.log).length, 2, 'the schedule was called again');
});

test('3. a changed skill gives a new version, current moves, the shim stays; rollback both ways', async () => {
  const shimStamp = stampOf(H.shim);
  fs.appendFileSync(path.join(S.skillDir, 'SKILL.md'), '\nOne more line.\n');
  const r = await flow.install(args(H, S, { now: T2 }));
  assert.strictEqual(r.code, 0, r.lines.join('\n'));
  v2 = r.v;
  assert.notStrictEqual(v2, v1);
  assert.ok(r.lines.includes(`INSTALL runtime ${v2} new`));
  assert.ok(r.lines.includes(`INSTALL current ${v2} (was ${v1})`));
  assert.ok(r.lines.includes(`INSTALL shim ${H.shim} unchanged`));
  assert.strictEqual(copy.currentVersion(H.harnessHome), v2);
  assert.strictEqual(stampOf(H.shim), shimStamp, 'the shim changed');

  const dry = flow.rollback({ harnessHome: H.harnessHome, dryRun: true });
  assert.deepStrictEqual(dry, { code: 0, lines: [`ROLLBACK ${v2} -> ${v1} (dry run)`] });
  assert.strictEqual(copy.currentVersion(H.harnessHome), v2, 'a dry rollback moved current');

  assert.deepStrictEqual(flow.rollback({ harnessHome: H.harnessHome }), { code: 0, lines: [`ROLLBACK ${v2} -> ${v1}`] });
  assert.strictEqual(copy.currentVersion(H.harnessHome), v1);
  assert.deepStrictEqual(flow.rollback({ harnessHome: H.harnessHome }), { code: 1, lines: ['ROLLBACK NONE'] });
  assert.strictEqual(copy.currentVersion(H.harnessHome), v1);

  const bogus = flow.rollback({ harnessHome: H.harnessHome, to: '14-deadbeef' });
  assert.strictEqual(bogus.code, 1);
  assert.match(bogus.lines[0], /^ROLLBACK FAIL 14-deadbeef /);
  assert.strictEqual(copy.currentVersion(H.harnessHome), v1);

  assert.deepStrictEqual(flow.rollback({ harnessHome: H.harnessHome, to: v2 }), { code: 0, lines: [`ROLLBACK ${v1} -> ${v2}`] });
  assert.strictEqual(copy.currentVersion(H.harnessHome), v2);
  const out = await run(H.shim, ['version'], { cwd: H.home, env: { PATH: MIN_PATH, HOME: H.home } });
  assert.ok(out.stdout.split('\n').includes('RUNTIME version'), out.stdout + out.stderr);
});

test('6. uninstall restores the settings files and keeps data and runtimes; twice is safe; purge removes runtimes', async () => {
  const r = await flow.uninstall({ home: H.home, harnessHome: H.harnessHome });
  assert.strictEqual(r.code, 0, r.lines.join('\n'));
  assert.strictEqual(r.lines[r.lines.length - 1], 'UNINSTALLED');
  for (const line of [
    'WIRE claude added 0 removed 9 unchanged 0',
    'SCHEDULE remove ok',
    `UNINSTALL path removed ${H.link}`,
    `UNINSTALL shim removed ${H.shim}`,
    `UNINSTALL current removed (was ${v2})`,
  ]) assert.ok(r.lines.includes(line), `missing line: ${line}\n${r.lines.join('\n')}`);

  assert.deepStrictEqual(readJson(H.files.settings), H.settings);
  assert.deepStrictEqual(readJson(H.files.settings).hooks.PreToolUse, [OWNER_PRE]);
  assert.deepStrictEqual(readJson(H.files.settings).hooks.PostToolUse, [OWNER_POST]);
  assert.deepStrictEqual(readJson(H.files.config), H.zcode);
  assert.ok(!fs.existsSync(H.files.hooks), 'the Codex hooks.json the install created is gone');
  assert.ok(!fs.existsSync(path.join(H.home, '.codex', 'agents')));
  assert.ok(fs.existsSync(path.join(H.home, '.codex')), 'the owner .codex dir stays');
  assert.strictEqual(stampOf(H.link), 'absent');
  assert.strictEqual(stampOf(H.shim), 'absent');
  assert.strictEqual(stampOf(path.join(H.harnessHome, 'runtime', 'current')), 'absent');
  assert.ok(fs.statSync(path.join(H.harnessHome, 'runtime', v1)).isDirectory());
  assert.ok(fs.statSync(path.join(H.harnessHome, 'runtime', v2)).isDirectory());
  assert.strictEqual(readJson(H.files.repos).schema, 2);
  assert.strictEqual(hostfile.readHost(H.harnessHome).host, 'mac');
  assert.ok(!fs.existsSync(H.files.wired), 'unwireAll removes wired.json');
  const c = calls(S.log);
  assert.deepStrictEqual(c[c.length - 1], { fn: 'remove', home: H.home, harnessHome: H.harnessHome, host: 'mac', shim: H.shim, dryRun: false });

  const tree = walk(H.home);
  const again = await flow.uninstall({ home: H.home, harnessHome: H.harnessHome });
  assert.strictEqual(again.code, 0, again.lines.join('\n'));
  assert.strictEqual(again.lines[again.lines.length - 1], 'UNINSTALLED');
  for (const line of [
    'UNINSTALL schedule SKIP not built',
    `UNINSTALL path none ${H.link}`,
    `UNINSTALL shim none ${H.shim}`,
    `UNINSTALL current none ${path.join(H.harnessHome, 'runtime', 'current')}`,
    `UNINSTALL runtime kept ${[v1, v2].sort().join(' ')}`,
  ]) assert.ok(again.lines.includes(line), `missing line: ${line}\n${again.lines.join('\n')}`);
  assert.deepStrictEqual(walk(H.home), tree, 'a second uninstall changed files');

  const purge = await flow.uninstall({ home: H.home, harnessHome: H.harnessHome, purgeRuntime: true });
  assert.strictEqual(purge.code, 0, purge.lines.join('\n'));
  assert.ok(!fs.existsSync(path.join(H.harnessHome, 'runtime', v1)));
  assert.ok(!fs.existsSync(path.join(H.harnessHome, 'runtime', v2)));
  assert.ok(fs.existsSync(H.files.repos) && fs.existsSync(H.files.host), 'purge keeps data');
  assert.ok(backupsUnder(H.home).some(b => b.startsWith('.agents/harness/repos.json.bak-')), 'purge keeps the registry backup');
});

test('4. a dry-run install on a fresh HOME writes nothing at all', async () => {
  const D = makeSkill();
  const F = makeHome();
  const beforeTree = walk(F.home);
  const r = await flow.install(args(F, D, { dryRun: true }));
  assert.strictEqual(r.code, 0, r.lines.join('\n'));
  assert.match(r.v, /^14-[0-9a-f]{8}$/);
  assert.strictEqual(r.lines[r.lines.length - 1], `INSTALLED ${r.v} current (dry run)`);
  for (const line of [
    'INSTALL host mac',
    `INSTALL runtime ${r.v} would copy`,
    `INSTALL current ${r.v} would set (was none)`,
    `INSTALL shim ${F.shim} would write`,
    `INSTALL path would create ${F.link}`,
    `INSTALL hostfile ${F.files.host} would write`,
    'WIRE claude added 9 removed 0 unchanged 0 (dry run)',
    'SCHEDULE install would write',
  ]) assert.ok(r.lines.includes(line), `missing line: ${line}\n${r.lines.join('\n')}`);
  assert.ok(r.lines.some(l => l.startsWith('INSTALL registry would bring ')), r.lines.join('\n'));
  assert.deepStrictEqual(walk(F.home), beforeTree, 'the dry run wrote under HOME');
  assert.strictEqual(calls(D.log)[0].dryRun, true);

  // The dry run names the version a real install gives.
  const G = makeHome();
  const real = await flow.install(args(G, D));
  assert.strictEqual(real.code, 0, real.lines.join('\n'));
  assert.strictEqual(real.v, r.v);
});

test('5. no schedule module: INSTALL schedule SKIP not built, code 0; missing agents are one line', async () => {
  const N = makeSkill({ schedule: false, agents: OWN.filter(n => n !== 'blast-radius-auditor' && n !== 'crosscheck-auditor') });
  const F = makeHome();
  const r = await flow.install(args(F, N));
  assert.strictEqual(r.code, 0, r.lines.join('\n'));
  assert.ok(r.lines.includes('INSTALL schedule SKIP not built'), r.lines.join('\n'));
  assert.ok(r.lines.includes('INSTALL agents missing blast-radius-auditor crosscheck-auditor'), r.lines.join('\n'));
  assert.strictEqual(r.lines[r.lines.length - 1], `INSTALLED ${r.v} current`);
  assert.ok(hasLine(r.lines, 'WIRE agents written 3'));
});

test('7. a first install with no host flag and no host.json fails and writes nothing', async () => {
  const F = makeHome();
  const beforeTree = walk(F.home);
  const r = await flow.install(args(F, S, { hostFlag: undefined }));
  assert.strictEqual(r.code, 1);
  assert.deepStrictEqual(r.lines, ['INSTALL FAIL host first install needs --host <name>']);
  assert.deepStrictEqual(walk(F.home), beforeTree);
});

test('9. --peers (js.19): host.json gains the peers, a later install adds to them and keeps the rest; a bad target fails and writes nothing', async () => {
  const F = makeHome();
  const first = await flow.install(args(F, S, { peers: { 'server-a': 'agent@server-a' } }));
  assert.strictEqual(first.code, 0, first.lines.join('\n'));
  const read = () => JSON.parse(fs.readFileSync(path.join(F.harnessHome, 'host.json'), 'utf8'));
  assert.deepStrictEqual(read().peers, { 'server-a': 'agent@server-a' });
  const again = await flow.install(args(F, S));
  assert.strictEqual(again.code, 0, again.lines.join('\n'));
  assert.deepStrictEqual(read().peers, { 'server-a': 'agent@server-a' }, 'an install without --peers keeps them');
  const more = await flow.install(args(F, S, { peers: { 'server-b': 'root@server-b', 'server-a': 'server-a' } }));
  assert.strictEqual(more.code, 0, more.lines.join('\n'));
  assert.deepStrictEqual(read().peers, { 'server-a': 'server-a', 'server-b': 'root@server-b' });
  const before = fs.readFileSync(path.join(F.harnessHome, 'host.json'), 'utf8');
  const bad = await flow.install(args(F, S, { peers: { 'server-c': '-oProxyCommand=x' } }));
  assert.strictEqual(bad.code, 1);
  assert.ok(bad.lines.some((l) => l.startsWith('INSTALL FAIL hostfile host.json not valid: peers.server-c must be an ssh target')), bad.lines.join('\n'));
  assert.strictEqual(fs.readFileSync(path.join(F.harnessHome, 'host.json'), 'utf8'), before);
});

test('8. an install from an installed runtime counts the agents it carries: no missing line, the same version', async () => {
  const A = makeSkill();
  const F = makeHome();
  const first = await flow.install(args(F, A));
  assert.strictEqual(first.code, 0, first.lines.join('\n'));
  const installed = path.join(F.harnessHome, 'runtime', first.v);
  for (const name of OWN) assert.ok(fs.statSync(path.join(installed, 'agents', `${name}.md`)).isFile(), name);

  // the installed runtime as the source, as `harness install --from <runtime/<v>>` gives it: no agents dir beside it
  const dry = await flow.install(args(F, A, { skillDir: installed, agentsDir: null, from: installed, dryRun: true }));
  assert.strictEqual(dry.code, 0, dry.lines.join('\n'));
  assert.strictEqual(dry.v, first.v);
  assert.ok(dry.lines.includes(`INSTALL runtime ${first.v} would reuse`), dry.lines.join('\n'));
  assert.ok(!dry.lines.some(l => l.startsWith('INSTALL agents missing')), dry.lines.join('\n'));

  const again = await flow.install(args(F, A, { skillDir: installed, agentsDir: null, from: installed, now: T2 }));
  assert.strictEqual(again.code, 0, again.lines.join('\n'));
  assert.strictEqual(again.v, first.v);
  assert.ok(again.lines.includes(`INSTALL runtime ${first.v} reused`), again.lines.join('\n'));
  assert.ok(!again.lines.some(l => l.startsWith('INSTALL agents missing')), again.lines.join('\n'));

  // an agents dir that differs from the carried copies: the carried ones win, no duplicate entry, same version
  const other = makeSkill();
  for (const name of OWN) fs.appendFileSync(path.join(other.agentsDir, `${name}.md`), '\nA later line.\n');
  const mixed = await flow.install(args(F, A, { skillDir: installed, agentsDir: other.agentsDir, from: installed, now: T2 }));
  assert.strictEqual(mixed.code, 0, mixed.lines.join('\n'));
  assert.strictEqual(mixed.v, first.v);
  assert.ok(!mixed.lines.some(l => l.startsWith('INSTALL agents missing')), mixed.lines.join('\n'));
});
