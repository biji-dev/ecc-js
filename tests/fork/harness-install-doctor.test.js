/**
 * Tests for `harness doctor` (skills/harness-bootstrap/runtime/doctor.mjs): a healthy host built with the
 * install and wire modules passes every check and ends with `DOCTOR OK`; one break at a time gives its own
 * FAIL (or WARN) line; doctor writes nothing. Every case runs on temp dirs under os.tmpdir(); none reads or
 * writes the real home directory.
 */

const { test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, '..', '..');
const RUNTIME = path.join(ROOT, 'skills', 'harness-bootstrap', 'runtime');
const load = rel => import(pathToFileURL(path.join(RUNTIME, rel)).href);

const REAL_HOME = os.userInfo().homedir;
// A guard: anything that falls back to the process home lands in a temp dir, never the real one.
const GUARD_HOME = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-doctor-guard-')));
process.env.HOME = GUARD_HOME;
// And the login shell doctor's node lookup may ask (DEC-75) is a fake that prints nothing, never the caller's.
const QUIET_SHELL = path.join(GUARD_HOME, 'quiet-login-shell');
fs.writeFileSync(QUIET_SHELL, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
process.env.SHELL = QUIET_SHELL;

let copy;
let shimMod;
let hostfile;
let wire;
let doctorMod;
const cleanup = [GUARD_HOME];

before(async () => {
  [copy, shimMod, hostfile, wire, doctorMod] = await Promise.all([
    load('install/copy.mjs'), load('install/shim.mjs'), load('install/hostfile.mjs'), load('wire/index.mjs'), load('doctor.mjs'),
  ]);
});

after(() => {
  for (const d of cleanup) fs.rmSync(d, { recursive: true, force: true });
});

function tmp(prefix) {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  cleanup.push(d);
  return d;
}

function write(p, text, mode) {
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, text);
  if (mode !== undefined) fs.chmodSync(p, mode);
}

const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const writeJson = (file, value) => write(file, `${JSON.stringify(value, null, 2)}\n`);

const MODELS = {
  claude: { main: { model: 'opus' }, bounded: { model: 'sonnet' }, second: 'codex' },
  codex: { main: { model: 'codex-main' }, bounded: { model: 'codex-bounded' }, second: 'claude' },
  zcode: { main: { model: 'z-main' }, bounded: { model: 'z-bounded' }, second: 'codex' },
};

/** A small skill dir and an agents dir holding the five own agents. */
function makeSkill() {
  const skillDir = tmp('doctor-skill-');
  write(path.join(skillDir, 'SKILL.md'), '---\nname: harness-bootstrap\nversion: 14\n---\n\n# Skill\n');
  write(path.join(skillDir, 'runtime', 'harness.mjs'), 'console.log("harness");\n');
  write(path.join(skillDir, 'runtime', 'lib', 'core.mjs'), 'export const x = 1;\n');
  write(path.join(skillDir, 'templates', 'run.sh'), '#!/bin/sh\necho run\n', 0o755);
  const agentsDir = tmp('doctor-agents-');
  for (const name of copy.OWN_AGENTS) {
    write(path.join(agentsDir, `${name}.md`), `---\nname: ${name}\ndescription: the ${name}\ntools: Read\nmodel: sonnet\n---\n\nBrief for ${name}.\n`);
  }
  return { skillDir, agentsDir };
}

/** A healthy host: runtime, current, shim, PATH link, host.json, a schema 2 registry, all three hosts wired. */
function makeHost() {
  const home = tmp('doctor-home-');
  const harnessHome = path.join(home, '.agents', 'harness');
  for (const d of ['.claude', '.codex', path.join('.zcode', 'cli')]) fs.mkdirSync(path.join(home, d), { recursive: true });
  const skill = makeSkill();
  const r = copy.copyRuntime({ ...skill, harnessHome, pluginVersion: 'test', sha: 'abc', from: skill.skillDir, node: process.execPath, now: '2026-11-26T10:00:00.000Z' });
  assert.deepStrictEqual(r.missingAgents, []);
  copy.setCurrent(harnessHome, r.v);
  const { path: shim } = shimMod.writeShim({ harnessHome, node: process.execPath });
  assert.strictEqual(shimMod.linkOnPath({ home, shim }).status, 'created');
  hostfile.writeHost(harnessHome, { host: 'mac', models: MODELS });
  writeJson(path.join(harnessHome, 'repos.json'), {
    schema: 2,
    repos: [{ path: path.join(home, 'src', 'shop'), project: 'shop', home: 'mac' }, { path: path.join(home, 'src', 'ledger'), project: 'ledger', home: 'mac' }],
  });
  wire.wireAll({ home, harnessHome, shim, runtimeDir: path.join(harnessHome, 'runtime', 'current'), models: MODELS, hosts: { claude: true, codex: true, zcode: true } });
  return { home, harnessHome, shim, v: r.v };
}

/** Run doctor with <home>/.local/bin on PATH (the process env only). */
async function runDoctor(h, extra = {}) {
  const old = process.env.PATH;
  process.env.PATH = `${path.join(h.home, '.local', 'bin')}${path.delimiter}${old}`;
  try {
    return await doctorMod.doctor({ home: h.home, harnessHome: h.harnessHome, probeHook: false, ...extra });
  } finally {
    process.env.PATH = old;
  }
}

/** Run doctor with PATH and SHELL as given (the process env only, restored after). */
async function runDoctorEnv(h, { PATH, SHELL }, extra = {}) {
  const old = { PATH: process.env.PATH, SHELL: process.env.SHELL };
  process.env.PATH = PATH;
  process.env.SHELL = SHELL;
  try {
    return await doctorMod.doctor({ home: h.home, harnessHome: h.harnessHome, probeHook: false, ...extra });
  } finally {
    process.env.PATH = old.PATH;
    process.env.SHELL = old.SHELL;
  }
}

function isExecFile(p) {
  try {
    if (!fs.statSync(p).isFile()) return false;
    fs.accessSync(p, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * A PATH that holds the named tools and no executable node: every real PATH dir holding one of the tools,
 * minus every dir that holds a node; a tool whose dirs all hold a node gets a link in a temp dir.
 */
function noNodePath(tools) {
  const dirs = String(process.env.PATH || '').split(path.delimiter).filter(d => d && path.isAbsolute(d));
  const keep = [];
  let links = null;
  for (const t of tools) {
    const all = dirs.filter(d => isExecFile(path.join(d, t)));
    assert.ok(all.length > 0, `${t} is not on PATH`);
    const clean = all.filter(d => !isExecFile(path.join(d, 'node')));
    for (const d of clean) if (!keep.includes(d)) keep.push(d);
    if (clean.length === 0) {
      if (!links) links = tmp('doctor-nonode-bin-');
      fs.symlinkSync(path.join(all[0], t), path.join(links, t));
    }
  }
  return [...keep, ...(links ? [links] : [])].join(path.delimiter);
}

const shq = s => `'${String(s).replace(/'/g, "'\\''")}'`;

/** A fake login shell: it records its arguments and whether stdin is a terminal, prints `lines`, exits rc. */
function fakeShell({ lines = [], rc = 0 } = {}) {
  const dir = tmp('doctor-shell-');
  const p = path.join(dir, 'fake-login-shell');
  const record = path.join(dir, 'fake-login-shell.rec');
  write(p, [
    '#!/bin/sh',
    `rec=${shq(record)}`,
    '{ for a in "$@"; do printf \'ARG %s\\n\' "$a"; done',
    '  if [ -t 0 ]; then echo TTY; else echo NOTTY; fi; } >>"$rec"',
    ...lines.map(l => `printf '%s\\n' ${shq(l)}`),
    `exit ${rc}`,
    '',
  ].join('\n'), 0o755);
  return { path: p, record };
}

/** A bin dir whose node is a link to the running node. */
function nodeLink() {
  const bin = tmp('doctor-node-bin-');
  fs.symlinkSync(process.execPath, path.join(bin, 'node'));
  return { bin, node: path.join(bin, 'node') };
}

/** The node line doctor gives for the running node at `node`, by the running node's own capabilities. */
function runningNodeLine(node, from) {
  const zlib = require('zlib');
  let sqlite = true;
  try { require('node:sqlite'); } catch { sqlite = false; }
  const missing = [...(typeof zlib.zstdDecompressSync === 'function' ? [] : ['zlib.zstdDecompressSync']), ...(sqlite ? [] : ['node:sqlite'])];
  const v = process.versions.node;
  return missing.length
    ? `DOCTOR WARN node ${node} v${v} (${from}) has no ${missing.join(' or ')}: the review reads fewer sources`
    : `DOCTOR OK node ${node} v${v} (${from})`;
}

const fails = lines => lines.filter(l => l.startsWith('DOCTOR FAIL '));
const warns = lines => lines.filter(l => l.startsWith('DOCTOR WARN '));
const TRUST_LINE = /^DOCTOR (OK|FAIL|WARN) codex-hook-trust /;

function assertOnlyFail(res, check) {
  const f = fails(res.lines);
  assert.strictEqual(res.ok, false, res.lines.join('\n'));
  assert.strictEqual(f.length, 1, res.lines.join('\n'));
  assert.ok(f[0].startsWith(`DOCTOR FAIL ${check} `), f[0]);
  assert.strictEqual(res.lines[res.lines.length - 1].startsWith('DOCTOR FAIL '), true, 'the FAIL lines stand as the end');
  assert.ok(!res.lines.includes('DOCTOR OK'));
  return f[0];
}

/** Every path under the roots with its size and mtime. */
function snapshot(roots) {
  const out = {};
  const visit = p => {
    const st = fs.lstatSync(p);
    out[p] = `${st.isDirectory() ? 'd' : st.isSymbolicLink() ? 'l' : 'f'} ${st.size} ${st.mtimeMs}`;
    if (st.isDirectory()) for (const name of fs.readdirSync(p)) visit(path.join(p, name));
  };
  for (const r of roots) visit(r);
  return out;
}

test('a healthy host: every check OK, the hook probe passes, the last line is DOCTOR OK', async () => {
  const h = makeHost();
  // DEC-75: a temp link to the running node first on PATH, so the node line does not depend on the host's PATH
  const { bin, node } = nodeLink();
  const PATH = `${path.join(h.home, '.local', 'bin')}${path.delimiter}${bin}${path.delimiter}${process.env.PATH}`;
  const res = await runDoctorEnv(h, { PATH, SHELL: process.env.SHELL }, { probeHook: true });
  const text = res.lines.join('\n');
  assert.strictEqual(res.ok, true, text);
  assert.strictEqual(res.lines[res.lines.length - 1], 'DOCTOR OK');
  assert.deepStrictEqual(fails(res.lines), [], text);
  for (const check of ['runtime-current', 'shim', 'path-link', 'path', 'host', 'registry', 'wire-claude', 'allow-enterworktree', 'wire-codex', 'wire-zcode', 'codex-agents']) {
    assert.ok(res.lines.includes(`DOCTOR OK ${check}`), `${check}:\n${text}`);
  }
  // The node line is exactly the one the running node's own capabilities give (OK, or the WARN naming what it lacks).
  const nodeLine = runningNodeLine(node, 'PATH');
  assert.deepStrictEqual(res.lines.filter(l => /^DOCTOR (OK|WARN|FAIL) node( |$)/.test(l)), [nodeLine], text);
  // Only a slow probe on a loaded machine and that node line may WARN; the Codex trust line is an OK with its note (js.19).
  for (const w of warns(res.lines)) if (w !== nodeLine) assert.match(w, /^DOCTOR WARN hook-noop /, text);
  assert.ok(res.lines.some(l => l.startsWith('DOCTOR OK codex-hook-trust not checked: ')), text);
  const probe = res.lines.find(l => / hook-noop /.test(l) || l.startsWith('DOCTOR OK hook-noop'));
  assert.match(probe, /^DOCTOR (OK|WARN) hook-noop .*median \d+\.\d ms/, text);
});

test('doctor writes nothing: paths, sizes and mtimes are the same after a run', async () => {
  const h = makeHost();
  const roots = [h.home, h.harnessHome];
  const beforeSnap = snapshot(roots);
  const res = await runDoctor(h, { probeHook: true });
  assert.ok(res.lines.length > 0);
  assert.deepStrictEqual(snapshot(roots), beforeSnap);
});

test('an edited runtime file fails runtime-current', async () => {
  const h = makeHost();
  fs.appendFileSync(path.join(h.harnessHome, 'runtime', h.v, 'runtime', 'harness.mjs'), '// edited\n');
  assert.match(assertOnlyFail(await runDoctor(h), 'runtime-current'), /content hash/);
});

test('a missing current link fails runtime-current', async () => {
  const h = makeHost();
  fs.unlinkSync(path.join(h.harnessHome, 'runtime', 'current'));
  assertOnlyFail(await runDoctor(h), 'runtime-current');
});

test('a dangling current link fails runtime-current even when runtime/<v> exists', async () => {
  const h = makeHost();
  const current = path.join(h.harnessHome, 'runtime', 'current');
  fs.unlinkSync(current);
  fs.symlinkSync(`../gone/${h.v}`, current);
  assert.ok(fs.existsSync(path.join(h.harnessHome, 'runtime', h.v)), 'precondition: runtime/<v> is there');
  const line = assertOnlyFail(await runDoctor(h), 'runtime-current');
  assert.strictEqual(line, `DOCTOR FAIL runtime-current current points at ../gone/${h.v}, not runtime/${h.v}`);
});

test('a changed shim text fails shim', async () => {
  const h = makeHost();
  fs.appendFileSync(h.shim, '# local edit\n');
  assert.match(assertOnlyFail(await runDoctor(h), 'shim'), /differs from the generated shim/);
});

test('a shim with the wrong mode fails shim', async () => {
  const h = makeHost();
  fs.chmodSync(h.shim, 0o700);
  assert.match(assertOnlyFail(await runDoctor(h), 'shim'), /mode 700/);
});

test('a removed PATH link is a WARN, and the run still ends DOCTOR OK', async () => {
  const h = makeHost();
  fs.unlinkSync(path.join(h.home, '.local', 'bin', 'harness'));
  const res = await runDoctor(h);
  assert.strictEqual(res.ok, true, res.lines.join('\n'));
  assert.ok(res.lines.some(l => l.startsWith('DOCTOR WARN path-link ')), res.lines.join('\n'));
  assert.strictEqual(res.lines[res.lines.length - 1], 'DOCTOR OK');
});

test('a foreign PATH link and a missing PATH entry are WARNs', async () => {
  const h = makeHost();
  const link = path.join(h.home, '.local', 'bin', 'harness');
  fs.unlinkSync(link);
  write(link, '#!/bin/sh\necho mine\n', 0o755);
  const res = await doctorMod.doctor({ home: h.home, harnessHome: h.harnessHome, probeHook: false });
  assert.strictEqual(res.ok, true, res.lines.join('\n'));
  assert.ok(res.lines.some(l => /^DOCTOR WARN path-link .*foreign/.test(l)), res.lines.join('\n'));
  assert.ok(res.lines.some(l => l.startsWith('DOCTOR WARN path ')), res.lines.join('\n'));
});

test('an invalid host.json fails host', async () => {
  const h = makeHost();
  writeJson(path.join(h.harnessHome, 'host.json'), { schema: 1, host: 'Mac', models: MODELS });
  assertOnlyFail(await runDoctor(h), 'host');
  write(path.join(h.harnessHome, 'host.json'), '{ not json');
  assert.match(assertOnlyFail(await runDoctor(h), 'host'), /invalid JSON/);
});

test('a registry entry homed on another host fails registry-home; an unknown home is a WARN', async () => {
  const h = makeHost();
  const file = path.join(h.harnessHome, 'repos.json');
  const reg = readJson(file);
  reg.repos[1].home = 'server';
  writeJson(file, reg);
  assert.strictEqual(assertOnlyFail(await runDoctor(h), 'registry-home'), 'DOCTOR FAIL registry-home ledger home server, not this host mac');
  reg.repos[1].home = null;
  writeJson(file, reg);
  const res = await runDoctor(h);
  assert.strictEqual(res.ok, true, res.lines.join('\n'));
  assert.ok(res.lines.includes('DOCTOR WARN registry-home ledger home unknown'), res.lines.join('\n'));
});

test('hooks-off (DEC-81): a harness repository homed here whose core.hooksPath names no directory fails with the fix; present, unset or not a harness repository: DOCTOR OK hooks-off', async () => {
  const h = makeHost();
  const [shop, ledger] = readJson(path.join(h.harnessHome, 'repos.json')).repos.map(r => r.path);
  const env = { ...process.env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1' };
  const git = (cwd, ...args) => assert.strictEqual(spawnSync('git', args, { cwd, env, encoding: 'utf8' }).status, 0, `git ${args.join(' ')}`);
  for (const top of [shop, ledger]) {
    fs.mkdirSync(top, { recursive: true });
    git(top, 'init', '-q');
  }
  writeJson(path.join(shop, '.agents', 'harness.json'), { schema: 1, project: 'shop', home: 'mac' });
  git(shop, 'config', 'core.hooksPath', path.join(shop, '.githooks'));
  git(ledger, 'config', 'core.hooksPath', path.join(ledger, 'gone')); // no .agents/harness.json: not checked
  const only = l => l.includes(' hooks-off');
  assert.strictEqual(assertOnlyFail(await runDoctor(h), 'hooks-off'),
    `DOCTOR FAIL hooks-off shop: core.hooksPath ${path.join(shop, '.githooks')} names no directory, so git runs no hook at all: git -C ${shop} config core.hooksPath "${path.join(shop, '.githooks')}"`);
  fs.mkdirSync(path.join(shop, '.githooks'));
  writeJson(path.join(ledger, '.agents', 'harness.json'), { schema: 1, project: 'ledger', home: 'mac' });
  git(ledger, 'config', 'core.hooksPath', '.husky/_');
  assert.strictEqual(assertOnlyFail(await runDoctor(h), 'hooks-off'),
    `DOCTOR FAIL hooks-off ledger: core.hooksPath .husky/_ names no directory, so git runs no hook at all: run husky in ${ledger} (its prepare script) to recreate it`);
  git(ledger, 'config', '--unset', 'core.hooksPath');
  const res = await runDoctor(h);
  assert.strictEqual(res.ok, true, res.lines.join('\n'));
  assert.deepStrictEqual(res.lines.filter(only), ['DOCTOR OK hooks-off']);
});

test('a schema 1 registry fails registry', async () => {
  const h = makeHost();
  writeJson(path.join(h.harnessHome, 'repos.json'), { schema: 1, repos: [{ path: '/x/shop', project: 'shop' }] });
  assertOnlyFail(await runDoctor(h), 'registry');
});

test('one hook row removed from the Claude settings fails wire-claude with the counts', async () => {
  const h = makeHost();
  const file = path.join(h.home, '.claude', 'settings.json');
  const s = readJson(file);
  delete s.hooks.Stop;
  writeJson(file, s);
  assert.match(assertOnlyFail(await runDoctor(h), 'wire-claude'), /added 1 removed 0/);
});

test('a stale row of ours fails wire-codex; a disabled ZCode block fails wire-zcode', async () => {
  const h = makeHost();
  const file = path.join(h.home, '.codex', 'hooks.json');
  const s = readJson(file);
  s.hooks.Stop.push({ hooks: [{ type: 'command', command: '"/old/bin/harness" hook leftover-processes', timeout: 30 }] });
  writeJson(file, s);
  assert.match(assertOnlyFail(await runDoctor(h), 'wire-codex'), /added 0 removed 1/);

  const h2 = makeHost();
  const zfile = path.join(h2.home, '.zcode', 'cli', 'config.json');
  const z = readJson(zfile);
  z.hooks.enabled = false;
  writeJson(zfile, z);
  assert.match(assertOnlyFail(await runDoctor(h2), 'wire-zcode'), /enabled is not true/);
});

test('EnterWorktree removed from permissions.allow fails allow-enterworktree', async () => {
  const h = makeHost();
  const file = path.join(h.home, '.claude', 'settings.json');
  const s = readJson(file);
  s.permissions.allow = s.permissions.allow.filter(x => x !== 'EnterWorktree');
  writeJson(file, s);
  assertOnlyFail(await runDoctor(h), 'allow-enterworktree');
});

test('one Codex agent toml removed fails codex-agents with its name', async () => {
  const h = makeHost();
  fs.unlinkSync(path.join(h.home, '.codex', 'agents', 'claim-auditor.toml'));
  assert.match(assertOnlyFail(await runDoctor(h), 'codex-agents'), /missing claim-auditor /);
});

test('codex-hook-trust: a line in either form with the approval step, never the real ~/.codex', async () => {
  const h = makeHost();
  // the node line names the node it finds: a temp link first on PATH, so no line can name a node under the real home
  const { bin } = nodeLink();
  const res = await runDoctorEnv(h, { PATH: `${path.join(h.home, '.local', 'bin')}${path.delimiter}${bin}${path.delimiter}${process.env.PATH}`, SHELL: process.env.SHELL });
  const line = res.lines.find(l => TRUST_LINE.test(l));
  assert.ok(line, res.lines.join('\n'));
  assert.match(line, /codex.*Trust all and continue/);
  assert.ok(line.includes(path.join(h.home, '.codex', 'hooks.json')), line);
  for (const l of res.lines) assert.ok(!l.includes(`${REAL_HOME}${path.sep}`), `a line names the real home: ${l}`);
});

test('noopVerdict (js.19): over the fail budget is a WARN naming the load on a busy host, else a FAIL; the warn band and OK as before', async () => {
  const D = await load('doctor.mjs');
  assert.strictEqual(D.noopVerdict({ median: 119.6, load: 9.2, cpus: 8 }), 'DOCTOR WARN hook-noop median 119.6 ms, over 50 ms on a busy host (load 9.2 on 8 cpus)');
  assert.strictEqual(D.noopVerdict({ median: 119.6, load: 2, cpus: 8 }), 'DOCTOR FAIL hook-noop median 119.6 ms, over 50 ms');
  assert.strictEqual(D.noopVerdict({ median: 30, load: 0, cpus: 8 }), 'DOCTOR WARN hook-noop median 30.0 ms, over 20 ms');
  assert.strictEqual(D.noopVerdict({ median: 12.34, load: 0, cpus: 8 }), 'DOCTOR OK hook-noop median 12.3 ms');
});

test('a host without Codex gets no Codex checks', async () => {
  const h = makeHost();
  const res = await runDoctor(h, { hosts: { claude: true, codex: false, zcode: true } });
  assert.strictEqual(res.ok, true, res.lines.join('\n'));
  assert.ok(!res.lines.some(l => /codex/.test(l)), res.lines.join('\n'));
});

test('the hook probe fails on a non-zero exit and reports the median', async () => {
  const h = makeHost();
  // A shim that is not the fast path: it exits 3 for every call.
  fs.writeFileSync(h.shim, '#!/bin/sh\nexit 3\n');
  const res = await runDoctor(h, { probeHook: true });
  const line = res.lines.find(l => l.startsWith('DOCTOR FAIL hook-noop '));
  assert.match(line, /^DOCTOR FAIL hook-noop exit 3; median \d+\.\d ms$/, res.lines.join('\n'));
});

test('repo-unregistered (DEC-36): a harness repository repos.json lacks is one WARN and doctor stays OK; registered (by realpath), homed elsewhere or outside: no line', async () => {
  const h = makeHost();
  const top = path.join(tmp('doctor-repo-'), 'notes');
  fs.mkdirSync(path.join(top, '.git'), { recursive: true });
  fs.mkdirSync(path.join(top, 'src'));
  writeJson(path.join(top, '.agents', 'harness.json'), { schema: 1, project: 'notes', home: 'mac' });
  const hosts = { claude: true, codex: false, zcode: true };
  const lineOf = res => res.lines.filter(l => /repo-(un)?registered/.test(l));

  const res = await runDoctor(h, { hosts, cwd: path.join(top, 'src') });
  assert.deepStrictEqual(lineOf(res), [`DOCTOR WARN repo-unregistered ${top}: harness migrate --apply`]);
  assert.strictEqual(res.ok, true, res.lines.join('\n'));
  assert.strictEqual(res.lines[res.lines.length - 1], 'DOCTOR OK');

  // registered through a path that resolves to the same directory: no line
  const link = path.join(tmp('doctor-repo-link-'), 'notes');
  fs.symlinkSync(top, link);
  const file = path.join(h.harnessHome, 'repos.json');
  const reg = readJson(file);
  writeJson(file, { ...reg, repos: [...reg.repos, { path: link, project: 'notes', home: 'mac' }] });
  assert.deepStrictEqual(lineOf(await runDoctor(h, { hosts, cwd: top })), []);
  writeJson(file, reg);

  // homed on another host: it is registered there, not here
  writeJson(path.join(top, '.agents', 'harness.json'), { schema: 1, project: 'notes', home: 'host-b' });
  assert.deepStrictEqual(lineOf(await runDoctor(h, { hosts, cwd: top })), []);

  // outside any harness repository, and the nearest .git stops the search
  const plain = tmp('doctor-plain-');
  fs.mkdirSync(path.join(top, 'vendor', 'inner', '.git'), { recursive: true });
  writeJson(path.join(top, '.agents', 'harness.json'), { schema: 1, project: 'notes', home: 'mac' });
  assert.deepStrictEqual(lineOf(await runDoctor(h, { hosts, cwd: plain })), []);
  assert.deepStrictEqual(lineOf(await runDoctor(h, { hosts, cwd: path.join(top, 'vendor', 'inner') })), []);
});

test('node (DEC-75): a node on PATH is DOCTOR OK node <node> v<x> (PATH), or the WARN line, after shim; the login shell is not asked', async () => {
  const h = makeHost();
  const { bin, node } = nodeLink();
  const sh = fakeShell({ lines: [node] });
  const res = await runDoctorEnv(h, { PATH: `${path.join(h.home, '.local', 'bin')}${path.delimiter}${bin}${path.delimiter}${noNodePath(['sh'])}`, SHELL: sh.path });
  assert.strictEqual(res.ok, true, res.lines.join('\n'));
  const want = runningNodeLine(node, 'PATH');
  const at = res.lines.indexOf(want);
  assert.ok(at > 0, `${want}\n${res.lines.join('\n')}`);
  assert.strictEqual(res.lines[at - 1], 'DOCTOR OK shim', res.lines.join('\n'));
  assert.ok(!fs.existsSync(sh.record), 'the login shell was asked with node on PATH');
});

test('node (DEC-75): what the found node reports: below v18 fails; no zstd, no sqlite or neither is a WARN naming them; junk fails with it', async () => {
  const h = makeHost();
  const sh = fakeShell();
  const bare = noNodePath(['sh']);
  const fake = (out) => {
    const bin = tmp('doctor-fake-node-');
    write(path.join(bin, 'node'), `#!/bin/sh\n${out.map(l => `printf '%s\\n' ${shq(l)}`).join('\n')}\n`, 0o755);
    return { bin, node: path.join(bin, 'node') };
  };
  const probe = (v, zstd, sqlite) => JSON.stringify({ v, zstd, sqlite });
  const at = async (out) => {
    const f = fake(out);
    return { ...f, res: await runDoctorEnv(h, { PATH: `${f.bin}${path.delimiter}${bare}`, SHELL: sh.path }) };
  };

  let r = await at([probe('16.20.2', false, false)]);
  assert.strictEqual(assertOnlyFail(r.res, 'node'), `DOCTOR FAIL node ${r.node} (PATH) is v16.20.2, below v18`);

  const warned = (res) => res.lines.filter(l => l.startsWith('DOCTOR WARN node '));
  r = await at([probe('20.18.0', false, true)]);
  assert.strictEqual(r.res.ok, true, r.res.lines.join('\n'));
  assert.deepStrictEqual(warned(r.res), [`DOCTOR WARN node ${r.node} v20.18.0 (PATH) has no zlib.zstdDecompressSync: the review reads fewer sources`]);

  r = await at(['(node:1) ExperimentalWarning: noise on a line before the JSON', probe('22.4.1', true, false)]);
  assert.strictEqual(r.res.ok, true, r.res.lines.join('\n'));
  assert.deepStrictEqual(warned(r.res), [`DOCTOR WARN node ${r.node} v22.4.1 (PATH) has no node:sqlite: the review reads fewer sources`]);

  r = await at([probe('20.0.0', false, false)]);
  assert.deepStrictEqual(warned(r.res), [`DOCTOR WARN node ${r.node} v20.0.0 (PATH) has no zlib.zstdDecompressSync or node:sqlite: the review reads fewer sources`]);

  r = await at(['junk']);
  assert.strictEqual(assertOnlyFail(r.res, 'node'), `DOCTOR FAIL node ${r.node} (PATH) gave "junk"`);
  assert.ok(!fs.existsSync(sh.record), 'the login shell was asked with node on PATH');
});

test('node (DEC-75): none on PATH and none from the login shell fails naming the shell; the login shell finding one is (the login shell <shell>)', async () => {
  const h = makeHost();
  const bare = noNodePath(['sh', 'mktemp', 'rm']);
  const none = spawnSync('/bin/sh', ['-c', 'command -v node'], { env: { PATH: bare }, encoding: 'utf8' });
  assert.notStrictEqual(none.status, 0, `node is on the bare PATH: ${none.stdout}`);
  const empty = fakeShell();
  assert.strictEqual(assertOnlyFail(await runDoctorEnv(h, { PATH: bare, SHELL: empty.path }), 'node'),
    `DOCTOR FAIL node no node on PATH or from the login shell ${empty.path}; install node 18 or later`);
  assert.strictEqual(fs.readFileSync(empty.record, 'utf8'), 'ARG -lc\nARG command -v node\nNOTTY\n');

  const { node } = nodeLink();
  const login = fakeShell({ lines: ['profile: hello', node] });
  const res = await runDoctorEnv(h, { PATH: bare, SHELL: login.path });
  assert.strictEqual(res.ok, true, res.lines.join('\n'));
  const want = runningNodeLine(node, `the login shell ${login.path}`);
  assert.ok(res.lines.includes(want), `${want}\n${res.lines.join('\n')}`);
  assert.strictEqual(fs.readFileSync(login.record, 'utf8'), 'ARG -lc\nARG command -v node\nNOTTY\n');
});

test('node (DEC-75, fx5 r2 B-1): a login profile that leaves a background child on its stdout does not hold the lookup: the OK node line, well under 10 s', async () => {
  const h = makeHost();
  const bare = noNodePath(['sh', 'mktemp', 'rm']);
  const { node } = nodeLink();
  const dir = tmp('doctor-bgchild-shell-');
  const pidFile = path.join(dir, 'sleep.pid');
  const shell = path.join(dir, 'fake-login-shell');
  write(shell, ['#!/bin/sh', '/bin/sleep 30 &', `echo $! >${shq(pidFile)}`, `printf '%s\\n' ${shq(node)}`, ''].join('\n'), 0o755);
  const tmpdir = tmp('doctor-bgchild-tmpdir-');
  const oldTmp = process.env.TMPDIR;
  try {
    process.env.TMPDIR = tmpdir;
    const t0 = Date.now();
    const res = await runDoctorEnv(h, { PATH: bare, SHELL: shell });
    const ms = Date.now() - t0;
    const want = runningNodeLine(node, `the login shell ${shell}`);
    assert.ok(res.lines.includes(want), `${want}\n${res.lines.join('\n')}`);
    assert.ok(ms < 5000, `doctor took ${ms} ms`);
    assert.deepStrictEqual(fs.readdirSync(tmpdir), [], "the lookup's temp file was left in TMPDIR");
  } finally {
    if (oldTmp === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = oldTmp;
    let pid = NaN;
    try { pid = Number(fs.readFileSync(pidFile, 'utf8').trim()); } catch { /* the shell never ran */ }
    if (pid > 0) { try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ } }
  }
});

// The shim 0d81c658's generator wrote: shimText({ node: '/NODE/bin/node', harnessHome: '/HH/harness', nodeMajor: 99 }).
const OLDER_SHIM = [
  '#!/bin/sh',
  '# Generated by harness install; do not edit: the next install rewrites it.',
  String.raw`for v in $(env | sed -n 's/^\(NODE_[A-Za-z0-9_]*\)=.*/\1/p'); do eval "HARNESS_CALLER_$v=\"\${$v}\""; export "HARNESS_CALLER_$v"; unset "$v"; done`,
  "HARNESS_HOME='/HH/harness'",
  'HARNESS_RUNTIME="$HARNESS_HOME/runtime/current"',
  'export HARNESS_HOME HARNESS_RUNTIME',
  "export HARNESS_NODE_MAJOR='99'",
  '# hook fast path: no .agents/harness.json from here up to / means no harness here',
  'if [ "${1-}" = hook ]; then',
  '  d=$PWD',
  '  until [ -f "$d/.agents/harness.json" ]; do',
  '    case $d in */*) d=${d%/*} ;; *) exit 0 ;; esac',
  '  done',
  'fi',
  "n='/NODE/bin/node'",
  String.raw`[ -x "$n" ] || { f=$(command -v node) && [ -x "$f" ] || { printf 'harness: the node this shim runs, %s, is gone: run harness install\n' "$n" >&2; exit 127; }; printf 'harness: node %s is gone, using %s; run harness install\n' "$n" "$f" >&2; n=$f; }`,
  'exec "$n" "$HARNESS_RUNTIME/runtime/harness.mjs" "$@"',
  '',
];

test('shim (DEC-75): an older shim with a baked n= line and a HARNESS_NODE_MAJOR line fails shim: run harness install', async () => {
  const h = makeHost();
  const major = Number(process.versions.node.split('.')[0]);
  const older = OLDER_SHIM.map(l => l
    .split("'/HH/harness'").join(shq(h.harnessHome))
    .split("'/NODE/bin/node'").join(shq(process.execPath))
    .split("HARNESS_NODE_MAJOR='99'").join(`HARNESS_NODE_MAJOR=${shq(major)}`)).join('\n');
  fs.writeFileSync(h.shim, older);
  assert.strictEqual(fs.statSync(h.shim).mode & 0o777, 0o755);
  assert.strictEqual(assertOnlyFail(await runDoctor(h), 'shim'), 'DOCTOR FAIL shim the text differs from the generated shim; run harness install');
});
