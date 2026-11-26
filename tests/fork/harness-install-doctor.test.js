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
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, '..', '..');
const RUNTIME = path.join(ROOT, 'skills', 'harness-bootstrap', 'runtime');
const load = rel => import(pathToFileURL(path.join(RUNTIME, rel)).href);

const REAL_HOME = os.userInfo().homedir;
// A guard: anything that falls back to the process home lands in a temp dir, never the real one.
const GUARD_HOME = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-doctor-guard-')));
process.env.HOME = GUARD_HOME;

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

const fails = lines => lines.filter(l => l.startsWith('DOCTOR FAIL '));
const warns = lines => lines.filter(l => l.startsWith('DOCTOR WARN '));
const TRUST_LINE = /^DOCTOR (FAIL|WARN) codex-hook-trust /;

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
  const res = await runDoctor(h, { probeHook: true });
  const text = res.lines.join('\n');
  assert.strictEqual(res.ok, true, text);
  assert.strictEqual(res.lines[res.lines.length - 1], 'DOCTOR OK');
  assert.deepStrictEqual(fails(res.lines), [], text);
  for (const check of ['runtime-current', 'shim', 'path-link', 'path', 'host', 'registry', 'wire-claude', 'allow-enterworktree', 'wire-codex', 'wire-zcode', 'codex-agents']) {
    assert.ok(res.lines.includes(`DOCTOR OK ${check}`), `${check}:\n${text}`);
  }
  // Only the Codex trust line (undecidable from files) and a slow probe on a loaded machine may WARN.
  for (const w of warns(res.lines)) assert.match(w, /^DOCTOR WARN (codex-hook-trust|hook-noop) /, text);
  assert.ok(res.lines.some(l => TRUST_LINE.test(l)), text);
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

test('a shim whose baked node path is missing fails node', async () => {
  const h = makeHost();
  shimMod.writeShim({ harnessHome: h.harnessHome, node: path.join(h.home, 'no-such', 'node') });
  assert.match(assertOnlyFail(await runDoctor(h), 'node'), /does not exist/);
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
  const res = await runDoctor(h);
  const line = res.lines.find(l => TRUST_LINE.test(l));
  assert.ok(line, res.lines.join('\n'));
  assert.match(line, /codex.*Trust all and continue/);
  assert.ok(line.includes(path.join(h.home, '.codex', 'hooks.json')), line);
  for (const l of res.lines) assert.ok(!l.includes(`${REAL_HOME}${path.sep}`), `a line names the real home: ${l}`);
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

const MAJOR = Number(process.versions.node.split('.')[0]);

test('node (DEC-63): a shim baked with the running major is DOCTOR OK node, after shim', async () => {
  const h = makeHost();
  shimMod.writeShim({ harnessHome: h.harnessHome, node: process.execPath, nodeMajor: MAJOR });
  const res = await runDoctor(h);
  assert.strictEqual(res.ok, true, res.lines.join('\n'));
  const at = res.lines.indexOf('DOCTOR OK node');
  assert.ok(at > 0, res.lines.join('\n'));
  assert.strictEqual(res.lines[at - 1], 'DOCTOR OK shim', res.lines.join('\n'));
});

test('node (DEC-63): a missing baked node fails node, and shim stays OK', async () => {
  const h = makeHost();
  const gone = path.join(h.home, 'no-such', 'node');
  shimMod.writeShim({ harnessHome: h.harnessHome, node: gone, nodeMajor: MAJOR });
  const line = assertOnlyFail(await runDoctor(h), 'node');
  assert.ok(line.includes(gone), line);
});

test('node (DEC-63): a baked major above the baked node\'s fails node and names both majors', async () => {
  const h = makeHost();
  shimMod.writeShim({ harnessHome: h.harnessHome, node: process.execPath, nodeMajor: MAJOR + 1 });
  const line = assertOnlyFail(await runDoctor(h), 'node');
  assert.ok(line.includes(`v${MAJOR}.`), line);
  assert.ok(line.includes(`v${MAJOR + 1}`), line);
  assert.match(line, /run harness install/);
});

test('bakedNodeMajor reads the export line: a positive integer, or null when empty or absent', () => {
  const text = shimMod.shimText({ node: '/opt/n/bin/node', harnessHome: '/tmp/hh', nodeMajor: 22 });
  assert.strictEqual(doctorMod.bakedNodeMajor(text), 22);
  assert.strictEqual(doctorMod.bakedNodeMajor(shimMod.shimText({ node: '/opt/n/bin/node', harnessHome: '/tmp/hh' })), null);
  assert.strictEqual(doctorMod.bakedNodeMajor('#!/bin/sh\nexit 0\n'), null);
});

test('bakedNode reads the quoted node path back', () => {
  const node = "/opt/it's/bin/node";
  const text = shimMod.shimText({ node, harnessHome: '/tmp/hh' });
  assert.strictEqual(doctorMod.bakedNode(text), node);
  assert.strictEqual(doctorMod.bakedNode('#!/bin/sh\nexit 0\n'), null);
});
