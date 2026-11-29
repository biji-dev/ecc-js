/**
 * Tests for the harness runtime install core (skills/harness-bootstrap/runtime/install): the runtime
 * copy and its hash, the `current` link, the bin/harness shim and its PATH link, host.json and the
 * schema 2 registry. Everything runs on temp dirs; nothing touches the real home directory.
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
const INSTALL = path.join(SKILL, 'runtime', 'install');

let copy;
let shim;
let hostfile;
let registry;
const cleanup = [];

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

/** Run a command in its own process group (stdin `input`, else /dev/null); the group is killed on timeout and when it ends. */
function run(cmd, args, { cwd, env, input, timeoutMs = 20000 } = {}) {
  return new Promise(resolve => {
    const child = spawn(cmd, args, { cwd, env, detached: true, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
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
    if (input !== undefined) {
      child.stdin.on('error', () => { /* the child may exit before reading */ });
      child.stdin.end(input);
    }
  });
}

function which(name, PATH) {
  const dirs = String(PATH || '').split(path.delimiter).concat(['/opt/homebrew/bin', '/usr/local/bin']);
  for (const d of dirs) {
    if (!d) continue;
    const p = path.join(d, name);
    try { fs.accessSync(p, fs.constants.X_OK); return p; } catch { /* next */ }
  }
  return null;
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
 * No layout is assumed (node beside git in one bin dir, in /usr/bin, or in a toolcache).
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
      if (!links) links = tmp('install-core-nonode-bin-');
      fs.symlinkSync(path.join(all[0], t), path.join(links, t));
    }
  }
  return [...keep, ...(links ? [links] : [])].join(path.delimiter);
}

/** A small skill dir: SKILL.md at version 14, a few files, one executable, one test file. */
function makeSkill() {
  const d = tmp('install-core-skill-');
  write(path.join(d, 'SKILL.md'), '---\nname: harness-bootstrap\nmetadata:\n  origin: ecc-js\nversion: 14\n---\n\n# Skill\n');
  write(path.join(d, 'runtime', 'harness.mjs'), 'console.log("harness");\n');
  write(path.join(d, 'runtime', 'lib', 'core.mjs'), 'export const x = 1;\n');
  write(path.join(d, 'templates', 'run.sh'), '#!/bin/sh\necho run\n', 0o755);
  write(path.join(d, 'runtime', 'lib', 'x.test.mjs'), 'throw new Error("never copied");\n');
  write(path.join(d, '.DS_Store'), 'junk');
  const agents = tmp('install-core-agents-');
  write(path.join(agents, 'claim-auditor.md'), '# claim auditor\n');
  write(path.join(agents, 'implementer.md'), '# implementer\n');
  write(path.join(agents, 'planner.md'), '# not ours\n');
  return { skillDir: d, agentsDir: agents };
}

const T1 = '2026-11-20T10:00:00.000Z';
const T2 = '2026-11-21T10:00:00.000Z';

function install(skill, harnessHome, now = T1) {
  return copy.copyRuntime({
    ...skill, harnessHome, pluginVersion: '2.2.3-js.18', sha: 'abc123', from: skill.skillDir, node: '/usr/bin/node', now,
  });
}

before(async () => {
  const load = name => import(pathToFileURL(path.join(INSTALL, name)).href);
  [copy, shim, hostfile, registry] = await Promise.all(['copy.mjs', 'shim.mjs', 'hostfile.mjs', 'registry.mjs'].map(load));
});

after(() => {
  for (const d of cleanup) fs.rmSync(d, { recursive: true, force: true });
});

test('listRuntimeFiles on the real skill dir: SKILL.md in, no test files, no tests/ dir', () => {
  const files = copy.listRuntimeFiles(SKILL);
  assert.ok(files.includes('SKILL.md'), 'SKILL.md missing');
  assert.ok(files.includes('templates/harness-models.json'));
  for (const f of files) {
    const segs = f.split('/');
    assert.ok(!segs.some(s => s.includes('.test.')), `a test file is listed: ${f}`);
    assert.ok(!segs.slice(0, -1).includes('tests'), `a tests/ dir is listed: ${f}`);
    assert.ok(!segs.includes('node_modules') && !segs.includes('.DS_Store'), f);
  }
  const sorted = [...files].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  assert.deepStrictEqual(files, sorted, 'not in byte order');
  assert.strictEqual(copy.skillVersion(SKILL) > 0, true);
});

test('listRuntimeFiles refuses a directory named tests', () => {
  const { skillDir } = makeSkill();
  write(path.join(skillDir, 'runtime', 'tests', 'a.mjs'), 'x\n');
  assert.throws(() => copy.listRuntimeFiles(skillDir), /named tests/);
});

test('contentHash and versionName', () => {
  const e = [{ rel: 'a', bytes: Buffer.from('1') }, { rel: 'b', bytes: Buffer.from('2') }];
  const h = copy.contentHash(e);
  assert.match(h, /^[0-9a-f]{64}$/);
  assert.notStrictEqual(copy.contentHash([e[1], e[0]]), h, 'order must matter');
  assert.strictEqual(copy.versionName(14, h), `14-${h.slice(0, 8)}`);
});

test('copyRuntime: name, reuse, new name on a byte change, same name on a second home, INSTALLED.json, verify', () => {
  const skill = makeSkill();
  const home1 = tmp('install-core-home1-');
  const r1 = install(skill, home1);
  assert.match(r1.v, /^14-[0-9a-f]{8}$/);
  assert.strictEqual(r1.reused, false);
  assert.strictEqual(r1.dir, path.join(home1, 'runtime', r1.v));
  assert.deepStrictEqual(r1.missingAgents, ['blast-radius-auditor', 'plan-conformance-auditor', 'crosscheck-auditor']);
  assert.ok(fs.existsSync(path.join(r1.dir, 'agents', 'claim-auditor.md')));
  assert.ok(fs.existsSync(path.join(r1.dir, 'agents', 'implementer.md')));
  assert.ok(!fs.existsSync(path.join(r1.dir, 'agents', 'planner.md')));
  assert.ok(!fs.existsSync(path.join(r1.dir, 'runtime', 'lib', 'x.test.mjs')), 'the test file was copied');
  assert.ok(!fs.existsSync(path.join(r1.dir, '.DS_Store')));
  assert.ok(fs.existsSync(path.join(r1.dir, 'SKILL.md')));
  assert.ok((fs.statSync(path.join(r1.dir, 'templates', 'run.sh')).mode & 0o111) !== 0, 'the executable lost its x bit');
  assert.strictEqual(fs.statSync(path.join(r1.dir, 'runtime', 'harness.mjs')).mode & 0o111, 0);

  const inst = JSON.parse(fs.readFileSync(path.join(r1.dir, 'INSTALLED.json'), 'utf8'));
  assert.deepStrictEqual(Object.keys(inst).sort(), ['at', 'from', 'node', 'pluginVersion', 'sha', 'skillVersion']);
  assert.strictEqual(inst.skillVersion, 14);
  assert.strictEqual(inst.pluginVersion, '2.2.3-js.18');
  assert.strictEqual(inst.sha, 'abc123');
  assert.strictEqual(inst.from, skill.skillDir);
  assert.strictEqual(inst.node, '/usr/bin/node');
  assert.strictEqual(inst.at, T1);

  const r2 = install(skill, home1, T2);
  assert.strictEqual(r2.v, r1.v);
  assert.strictEqual(r2.reused, true);
  assert.strictEqual(JSON.parse(fs.readFileSync(path.join(r1.dir, 'INSTALLED.json'), 'utf8')).at, T1, 'reuse wrote INSTALLED.json');

  const home2 = tmp('install-core-home2-');
  const r3 = install(skill, home2);
  assert.strictEqual(r3.v, r1.v, 'the same content got another name on a second home');
  assert.strictEqual(r3.reused, false);

  assert.deepStrictEqual(copy.verifyRuntime(r1.dir), { ok: true, v: r1.v, problems: [] });
  fs.appendFileSync(path.join(r1.dir, 'runtime', 'lib', 'core.mjs'), '//\n');
  const bad = copy.verifyRuntime(r1.dir);
  assert.strictEqual(bad.ok, false);
  assert.ok(bad.problems.some(p => p.includes('content hash')), bad.problems.join('; '));

  // A stale <v> with a wrong hash is moved aside and copied again.
  const r4 = install(skill, home1, T2);
  assert.strictEqual(r4.v, r1.v);
  assert.strictEqual(r4.reused, false);
  assert.strictEqual(copy.verifyRuntime(r4.dir).ok, true);
  const aside = fs.readdirSync(path.join(home1, 'runtime')).filter(n => n.startsWith(`${r1.v}.bad-`));
  assert.strictEqual(aside.length, 1, 'the stale copy was not moved aside');

  fs.appendFileSync(path.join(skill.skillDir, 'runtime', 'harness.mjs'), ' ');
  const r5 = install(skill, home1, T2);
  assert.notStrictEqual(r5.v, r1.v, 'one byte changed but the name did not');
  assert.match(r5.v, /^14-[0-9a-f]{8}$/);
  assert.ok(!fs.readdirSync(path.join(home1, 'runtime')).some(n => n.includes('.tmp-')), 'a temp dir was left');
});

test('setCurrent, currentVersion, listVersions, previousVersion across two installs; the link is relative', () => {
  const skill = makeSkill();
  const home = tmp('install-core-current-');
  assert.strictEqual(copy.currentVersion(home), null);
  assert.deepStrictEqual(copy.listVersions(home), []);
  const a = install(skill, home, T1);
  fs.appendFileSync(path.join(skill.skillDir, 'SKILL.md'), 'more\n');
  const b = install(skill, home, T2);
  assert.notStrictEqual(a.v, b.v);
  assert.deepStrictEqual(copy.listVersions(home), [a.v, b.v]);
  copy.setCurrent(home, b.v);
  const link = path.join(home, 'runtime', 'current');
  assert.strictEqual(fs.readlinkSync(link), b.v, 'the link is not relative');
  assert.strictEqual(copy.currentVersion(home), b.v);
  assert.strictEqual(copy.previousVersion(home), a.v);
  assert.ok(fs.existsSync(path.join(link, 'SKILL.md')));
  copy.setCurrent(home, a.v);
  assert.strictEqual(copy.currentVersion(home), a.v);
  assert.strictEqual(copy.previousVersion(home), null);
  assert.throws(() => copy.setCurrent(home, '14-deadbeef'), /no runtime/);
  // A moved HARNESS_HOME still resolves the link.
  const moved = `${home}-moved`;
  fs.renameSync(home, moved);
  cleanup.push(moved);
  assert.strictEqual(copy.currentVersion(moved), a.v);
  assert.ok(fs.existsSync(path.join(moved, 'runtime', 'current', 'SKILL.md')));
});

test('shim text (DEC-75): no baked node or major, NODE_LOOKUP verbatim after the fast path, at most 30 lines, sh -n, shellcheck, NODE_* saved as HARNESS_CALLER_NODE_* then unset', async () => {
  const text = shim.shimText({ harnessHome: "/tmp/it's home" });
  const lines = text.split('\n');
  assert.ok(lines.filter(Boolean).length <= 30, 'more than 30 lines');
  assert.ok(text.includes(String.raw`for v in $(env | sed -n 's/^\(NODE_[A-Za-z0-9_]*\)=.*/\1/p'); do eval "HARNESS_CALLER_$v=\"\${$v}\""; export "HARNESS_CALLER_$v"; unset "$v"; done`));
  assert.ok(text.includes(String.raw`HARNESS_HOME='/tmp/it'\''s home'`));
  assert.deepStrictEqual(lines.filter(l => l.startsWith('n=')), [], 'a baked n= line');
  assert.ok(!text.includes('HARNESS_NODE_MAJOR'), 'a HARNESS_NODE_MAJOR line');
  assert.ok(!text.includes('is gone'), 'the gone-node line');
  // the lookup, verbatim, after the hook fast path, then the 127 line and exec
  const at = lines.indexOf(shim.NODE_LOOKUP[0]);
  assert.ok(at > lines.indexOf('fi'), 'the lookup comes before the end of the fast path');
  assert.deepStrictEqual(lines.slice(at, at + shim.NODE_LOOKUP.length), [...shim.NODE_LOOKUP]);
  assert.deepStrictEqual(lines.slice(at + shim.NODE_LOOKUP.length), [
    `[ -n "$n" ] || { printf 'harness: no node on PATH or from the login shell %s; install node 18 or later\\n' "\${SHELL:-/bin/sh}" >&2; exit 127; }`,
    'exec "$n" "$HARNESS_RUNTIME/runtime/harness.mjs" "$@"',
    '',
  ]);
  assert.ok(text.includes(`"\${SHELL:-/bin/sh}" -lc 'command -v node' </dev/null 2>/dev/null`), 'the login shell call');
  const plain = shim.shimText({ harnessHome: '/home/u/.agents/harness' });
  assert.ok(!plain.includes('shellcheck disable'), 'a plain path needs no shellcheck directive');
  const dir = tmp('install-core-shimtext-');
  const sc = which('shellcheck', process.env.PATH);
  if (!sc) console.log('# shellcheck not on PATH: the shellcheck step is skipped');
  for (const [name, body] of [['quoted', text], ['plain', plain]]) {
    const p = path.join(dir, name);
    fs.writeFileSync(p, body);
    const n = await run('/bin/sh', ['-n', p]);
    assert.strictEqual(n.status, 0, `sh -n failed on the ${name} shim: ${n.stderr}`);
    const dash = which('dash', process.env.PATH);
    if (dash) {
      const dn = await run(dash, ['-n', p]);
      assert.strictEqual(dn.status, 0, `dash -n failed on the ${name} shim: ${dn.stderr}`);
    }
    if (sc) {
      const r = await run(sc, ['-s', 'sh', p]);
      assert.strictEqual(r.status, 0, `shellcheck failed on the ${name} shim:\n${r.stdout}${r.stderr}`);
    }
  }
  // an older caller's node key is ignored, not refused; harnessHome must still be absolute
  assert.strictEqual(shim.shimText({ node: 'node', harnessHome: '/x' }), shim.shimText({ harnessHome: '/x' }));
  assert.throws(() => shim.shimText({ harnessHome: 'x/hh' }), /absolute/);
});

test('shim run: NODE_* unset (kept as HARNESS_CALLER_NODE_*), args passed, HARNESS_RUNTIME exported, the hook fast path', async () => {
  const base = tmp('install-core-shimrun-');
  const harnessHome = path.join(base, "it's home");
  const fakeNode = path.join(base, 'fake node', 'node');
  write(fakeNode, [
    '#!/bin/sh',
    'for a in "$@"; do printf \'ARG:%s\\n\' "$a"; done',
    'printf \'RUNTIME:%s\\n\' "$HARNESS_RUNTIME"',
    'printf \'HHOME:%s\\n\' "$HARNESS_HOME"',
    String.raw`env | sed -n 's/^\(NODE_[A-Za-z0-9_]*\)=.*/ENV:\1/p'`,
    String.raw`env | sed -n 's/^\(HARNESS_CALLER_NODE_[A-Za-z0-9_]*=.*\)/CALLER:\1/p'`,
    '',
  ].join('\n'), 0o755);
  const w1 = shim.writeShim({ harnessHome, node: fakeNode });
  assert.strictEqual(w1.path, path.join(harnessHome, 'bin', 'harness'));
  assert.strictEqual(w1.changed, true);
  assert.strictEqual(fs.statSync(w1.path).mode & 0o777, 0o755);
  assert.strictEqual(shim.writeShim({ harnessHome, node: fakeNode }).changed, false);

  // DEC-75: the shim runs the node on PATH, so the fake node's dir comes first
  const env = {
    PATH: `${path.dirname(fakeNode)}${path.delimiter}${process.env.PATH}`,
    HOME: tmp('install-core-fakehome-'),
    SHELL: quietShell(),
    NODE_OPTIONS: '--import=data:text/javascript,process.exit(0)',
    NODE_PATH: '/nowhere',
  };
  const r = await run(w1.path, ['status', 'a b', "c'd"], { cwd: base, env });
  assert.strictEqual(r.status, 0, r.stderr);
  const lines = r.stdout.trim().split('\n');
  const runtime = path.join(harnessHome, 'runtime', 'current');
  assert.deepStrictEqual(lines.filter(l => l.startsWith('ARG:')),
    [`ARG:${runtime}/runtime/harness.mjs`, 'ARG:status', 'ARG:a b', "ARG:c'd"]);
  assert.ok(lines.includes(`RUNTIME:${runtime}`), r.stdout);
  assert.ok(lines.includes(`HHOME:${harnessHome}`), r.stdout);
  assert.deepStrictEqual(lines.filter(l => l.startsWith('ENV:')), [], `NODE_* reached node: ${r.stdout}`);
  assert.deepStrictEqual(lines.filter(l => l.startsWith('CALLER:')).sort(), [
    `CALLER:HARNESS_CALLER_NODE_OPTIONS=${env.NODE_OPTIONS}`,
    'CALLER:HARNESS_CALLER_NODE_PATH=/nowhere',
  ], r.stdout);

  // DEC-34: the caller's NODE_OPTIONS reaches the exec'd process only as HARNESS_CALLER_NODE_OPTIONS, under
  // /bin/sh (the shebang) and under dash; a nested call (no NODE_* left) keeps the outer value; a NODE_* set
  // inline for the nested call wins.
  const callerEnv = { PATH: env.PATH, HOME: env.HOME, SHELL: env.SHELL, NODE_OPTIONS: '--max-old-space-size=4096' };
  const dash = which('dash', process.env.PATH);
  const callerLines = text => text.trim().split('\n').filter(l => l.startsWith('ENV:') || l.startsWith('CALLER:'));
  const outer = await run(w1.path, ['status'], { cwd: base, env: callerEnv });
  assert.strictEqual(outer.status, 0, outer.stderr);
  assert.deepStrictEqual(callerLines(outer.stdout), ['CALLER:HARNESS_CALLER_NODE_OPTIONS=--max-old-space-size=4096'], outer.stdout);
  if (dash) {
    const viaDash = await run(dash, [w1.path, 'status'], { cwd: base, env: callerEnv });
    assert.strictEqual(viaDash.status, 0, viaDash.stderr);
    assert.deepStrictEqual(callerLines(viaDash.stdout), ['CALLER:HARNESS_CALLER_NODE_OPTIONS=--max-old-space-size=4096'], viaDash.stdout);
  }
  const innerEnv = { PATH: callerEnv.PATH, HOME: callerEnv.HOME, SHELL: env.SHELL, HARNESS_CALLER_NODE_OPTIONS: '--max-old-space-size=4096' };
  const inner = await run(w1.path, ['run', 'run-counted'], { cwd: base, env: innerEnv });
  assert.strictEqual(inner.status, 0, inner.stderr);
  assert.deepStrictEqual(callerLines(inner.stdout), ['CALLER:HARNESS_CALLER_NODE_OPTIONS=--max-old-space-size=4096'], inner.stdout);
  const inline = await run(w1.path, ['run', 'run-counted'], { cwd: base, env: { ...innerEnv, NODE_OPTIONS: '--no-warnings' } });
  assert.strictEqual(inline.status, 0, inline.stderr);
  assert.deepStrictEqual(callerLines(inline.stdout), ['CALLER:HARNESS_CALLER_NODE_OPTIONS=--no-warnings'], inline.stdout);

  // hook with no .agents/harness.json from the cwd up to /: exit 0, node not run.
  const bare = path.join(base, 'bare', 'deep');
  fs.mkdirSync(bare, { recursive: true });
  for (let d = bare; ; d = path.dirname(d)) {
    assert.ok(!fs.existsSync(path.join(d, '.agents', 'harness.json')), `precondition: ${d} has a harness.json`);
    if (d === path.dirname(d)) break;
  }
  const h0 = await run(w1.path, ['hook', 'x'], { cwd: bare, env });
  assert.strictEqual(h0.status, 0, h0.stderr);
  assert.strictEqual(h0.stdout, '', 'the fast path ran node');

  // hook with one up the tree: node runs.
  const repo = path.join(base, 'repo');
  write(path.join(repo, '.agents', 'harness.json'), '{}\n');
  const sub = path.join(repo, 'src', 'deep');
  fs.mkdirSync(sub, { recursive: true });
  const h1 = await run(w1.path, ['hook', 'x'], { cwd: sub, env });
  assert.strictEqual(h1.status, 0, h1.stderr);
  assert.deepStrictEqual(h1.stdout.trim().split('\n').filter(l => l.startsWith('ARG:')),
    [`ARG:${runtime}/runtime/harness.mjs`, 'ARG:hook', 'ARG:x']);
  assert.ok(h1.stdout.includes(`RUNTIME:${runtime}`));
});

/**
 * A fake login shell in dir (DEC-75 tests): it records each argument, whether stdin is a terminal and its
 * first stdin line (STDIN-EOF when there is none), prints `lines`, and exits rc. It never runs a real login
 * shell or reads a profile.
 */
function fakeShell(dir, { lines = [], rc = 0 } = {}) {
  const p = path.join(dir, 'fake-login-shell');
  const record = path.join(dir, 'fake-login-shell.rec');
  write(p, [
    '#!/bin/sh',
    `rec=${shim.shQuote(record)}`,
    '{ for a in "$@"; do printf \'ARG %s\\n\' "$a"; done',
    '  if [ -t 0 ]; then echo TTY; else echo NOTTY; fi',
    '  if IFS= read -r l; then printf \'STDIN %s\\n\' "$l"; else echo STDIN-EOF; fi; } >>"$rec"',
    ...lines.map(l => `printf '%s\\n' ${shim.shQuote(l)}`),
    `exit ${rc}`,
    '',
  ].join('\n'), 0o755);
  return { path: p, record };
}

const ASKED = 'ARG -lc\nARG command -v node\nNOTTY\nSTDIN-EOF\n';
let quiet = null;

/** The default SHELL of shimEnv: a fake login shell that prints nothing, so no run reaches the caller's. */
function quietShell() {
  if (!quiet) quiet = fakeShell(tmp('install-core-quiet-shell-'), { rc: 1 }).path;
  return quiet;
}

/**
 * The env of a shim or harness run: temp HOME and HARNESS_HOME, no NODE_*, GIT_* or HARNESS_* of ours, and
 * SHELL a fake login shell (never the caller's).
 */
function shimEnv(home, harnessHome, extra = {}) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (k.startsWith('NODE_') || k.startsWith('GIT_') || k.startsWith('HARNESS_')) continue;
    if (['CLAUDE_CONFIG_DIR', 'CODEX_HOME'].includes(k)) continue;
    env[k] = v;
  }
  return { ...env, HOME: home, HARNESS_HOME: harnessHome, SHELL: quietShell(), ...extra };
}

/** A harness home whose harness.mjs only prints MARK and its arguments, its shim, and a bin dir with a node link. */
function markerHome(prefix) {
  const base = tmp(prefix);
  const harnessHome = path.join(base, 'hh');
  write(path.join(harnessHome, 'runtime', 'current', 'runtime', 'harness.mjs'), 'console.log("MARK " + process.argv.slice(2).join(" "));\n');
  const { path: p } = shim.writeShim({ harnessHome });
  const bin = path.join(base, 'bin');
  fs.mkdirSync(bin);
  const link = path.join(bin, 'node');
  fs.symlinkSync(process.execPath, link);
  return { base, harnessHome, shimPath: p, bin, link, home: tmp(`${prefix}home-`) };
}

test('shim (DEC-75): a node on PATH runs with no stderr, and the login shell is never asked', async () => {
  const m = markerHome('install-core-pathnode-');
  const sh = fakeShell(m.base, { lines: [m.link] });
  const env = shimEnv(m.home, m.harnessHome, { PATH: `${m.bin}${path.delimiter}${noNodePath(['sh', 'env', 'sed'])}`, SHELL: sh.path });
  const r = await run(m.shimPath, ['version', 'x'], { cwd: m.base, env });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(r.stdout, 'MARK version x\n');
  assert.strictEqual(r.stderr, '');
  assert.ok(!fs.existsSync(sh.record), 'the login shell was asked with node on PATH');
});

test('shim (DEC-75): no node on PATH, the login shell asked once on /dev/null finds one after two noise lines: it runs with no stderr', async () => {
  const m = markerHome('install-core-loginnode-');
  const bare = noNodePath(['sh', 'env', 'sed', 'mktemp', 'rm']);
  const none = await run('/bin/sh', ['-c', 'command -v node'], { env: shimEnv(m.home, m.harnessHome, { PATH: bare }) });
  assert.notStrictEqual(none.status, 0, `node is on the bare PATH: ${none.stdout}`);
  const sh = fakeShell(m.base, { lines: ['profile: hello', 'nvm: default', m.link] });
  const env = shimEnv(m.home, m.harnessHome, { PATH: bare, SHELL: sh.path, TMPDIR: tmp('install-core-loginnode-tmpdir-') });
  const r = await run(m.shimPath, ['version', 'x'], { cwd: m.base, env, input: 'DATA\n' });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(r.stdout, 'MARK version x\n');
  assert.strictEqual(r.stderr, '');
  // -lc and the one command, stdin not a terminal and not the shim's own (the DATA line never reaches it)
  assert.strictEqual(fs.readFileSync(sh.record, 'utf8'), ASKED);
});

test('shim (DEC-75): no node on PATH and none the login shell gives counts: 127 with one line, and nothing runs', async () => {
  const m = markerHome('install-core-nonode-');
  const bare = noNodePath(['sh', 'env', 'sed', 'mktemp', 'rm']);
  const plain = path.join(m.base, 'plain', 'node');
  write(plain, '#!/bin/sh\necho ran\n', 0o644);
  const dir = path.join(m.base, 'dir', 'node');
  fs.mkdirSync(dir, { recursive: true });
  // an executable node in the cwd the shim runs in: a relative answer must be refused, not found there
  write(path.join(m.base, 'node'), '#!/bin/sh\necho ran\n', 0o755);
  const cases = [
    ['nothing', {}],
    ['a relative node', { lines: ['node'] }],
    ['a relative ./node', { lines: ['./node'] }],
    ['a file that is not executable', { lines: [plain] }],
    ['a directory', { lines: [dir] }],
    ['exit 1, the path on a line that is not the last', { lines: [m.link, 'profile: bye'], rc: 1 }],
  ];
  for (const [name, spec] of cases) {
    const sh = fakeShell(tmp('install-core-nonode-shell-'), spec);
    const tmpdir = tmp('install-core-nonode-tmpdir-');
    const env = shimEnv(m.home, m.harnessHome, { PATH: bare, SHELL: sh.path, TMPDIR: tmpdir });
    const r = await run(m.shimPath, ['git-hook', 'pre-commit'], { cwd: m.base, env });
    assert.strictEqual(r.status, 127, `${name}: ${r.stderr}`);
    assert.strictEqual(r.stderr, `harness: no node on PATH or from the login shell ${sh.path}; install node 18 or later\n`, name);
    assert.strictEqual(r.stdout, '', `${name}: harness.mjs or the cwd's node ran`);
    assert.strictEqual(fs.readFileSync(sh.record, 'utf8'), ASKED, name);
    assert.deepStrictEqual(fs.readdirSync(tmpdir), [], `${name}: the lookup's temp file was left in TMPDIR`);
  }
});

test('shim (DEC-75, fx5 r2 B-2): PATH holding . and an executable ./node in the cwd: 127, or the node ran with an absolute $0, never a relative one (sh, and dash where present)', async () => {
  const m = markerHome('install-core-dotpath-');
  write(path.join(m.base, 'node'), '#!/bin/sh\nprintf \'RAN %s\\n\' "$0"\n', 0o755);
  const PATH = ['.', noNodePath(['sh', 'env', 'sed', 'mktemp', 'rm'])].join(path.delimiter);
  const shells = [['/bin/sh', '/bin/sh']];
  const dash = which('dash', process.env.PATH);
  if (dash) shells.push(['dash', dash]);
  for (const [name, program] of shells) {
    const sh = fakeShell(tmp('install-core-dotpath-shell-'));
    const env = shimEnv(m.home, m.harnessHome, { PATH, SHELL: sh.path, TMPDIR: tmp('install-core-dotpath-tmpdir-') });
    const r = await run(program, [m.shimPath, 'version'], { cwd: m.base, env });
    if (r.status === 127) {
      assert.strictEqual(r.stdout, '', `${name}: ${r.stdout}`);
      assert.strictEqual(r.stderr, `harness: no node on PATH or from the login shell ${sh.path}; install node 18 or later\n`, name);
      continue;
    }
    assert.strictEqual(r.status, 0, `${name}: ${r.stderr}`);
    const ran = r.stdout.match(/^RAN (.*)\n$/);
    assert.ok(ran, `${name}: ${r.stdout}`);
    assert.ok(path.isAbsolute(ran[1]), `${name}: the cwd's node ran with a relative $0: ${r.stdout}`);
  }
});

test('shim (DEC-75, fx5 r2 B-1): a login profile that leaves a background child on its stdout does not hold the lookup; the temp file is removed', async () => {
  const m = markerHome('install-core-bgchild-');
  const bare = noNodePath(['sh', 'env', 'sed', 'mktemp', 'rm']);
  const dir = tmp('install-core-bgchild-shell-');
  const pidFile = path.join(dir, 'sleep.pid');
  const shell = path.join(dir, 'fake-login-shell');
  write(shell, [
    '#!/bin/sh',
    '/bin/sleep 30 &',
    `echo $! >${shim.shQuote(pidFile)}`,
    `printf '%s\\n' ${shim.shQuote(m.link)}`,
    '',
  ].join('\n'), 0o755);
  const tmpdir = tmp('install-core-bgchild-tmpdir-');
  const env = shimEnv(m.home, m.harnessHome, { PATH: bare, SHELL: shell, TMPDIR: tmpdir });
  try {
    const t0 = Date.now();
    const r = await run(m.shimPath, ['version', 'x'], { cwd: m.base, env, timeoutMs: 10000 });
    const ms = Date.now() - t0;
    assert.strictEqual(r.status, 0, `exit ${r.status} ${r.signal || ''} after ${ms} ms: ${r.stderr}`);
    assert.strictEqual(r.stdout, 'MARK version x\n');
    assert.strictEqual(r.stderr, '');
    assert.ok(ms < 5000, `the shim took ${ms} ms`);
    assert.deepStrictEqual(fs.readdirSync(tmpdir), [], "the lookup's temp file was left in TMPDIR");
  } finally {
    let pid = NaN;
    try { pid = Number(fs.readFileSync(pidFile, 'utf8').trim()); } catch { /* the shell never ran */ }
    if (pid > 0) { try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ } }
  }
});

test('shim and harness.mjs (DEC-75): HARNESS_NODE_MAJOR is not read; harness.mjs refuses only below v18, the MIN_NODE_MAJOR of doctor', async () => {
  const base = tmp('install-core-minnode-');
  const harnessHome = path.join(base, 'hh');
  fs.mkdirSync(path.join(harnessHome, 'runtime'), { recursive: true });
  fs.symlinkSync(SKILL, path.join(harnessHome, 'runtime', 'current'));
  const { path: p } = shim.writeShim({ harnessHome });
  const env = shimEnv(tmp('install-core-minnode-home-'), harnessHome, { HARNESS_NODE_MAJOR: '99' });
  const v = await run(p, ['version'], { cwd: base, env });
  assert.strictEqual(v.status, 0, v.stdout + v.stderr);
  assert.strictEqual(v.stderr, '');
  const harness = path.join(SKILL, 'runtime', 'harness.mjs');
  const direct = await run(process.execPath, [harness, 'version'], { cwd: base, env });
  assert.strictEqual(direct.status, 0, direct.stderr);
  // the pin: harness.mjs's literal is doctor's MIN_NODE_MAJOR, and the refusal line names it
  const text = fs.readFileSync(harness, 'utf8');
  const m = text.match(/^if \(Number\(process\.versions\.node\.split\('\.'\)\[0\]\) < (\d+) && !\['install', 'doctor'\]\.includes\(process\.argv\[2\]\)\) \{$/m);
  assert.ok(m, 'no major check in harness.mjs');
  const d = fs.readFileSync(path.join(SKILL, 'runtime', 'doctor.mjs'), 'utf8').match(/^export const MIN_NODE_MAJOR = (\d+);$/m);
  assert.ok(d, 'no MIN_NODE_MAJOR in doctor.mjs');
  assert.strictEqual(m[1], d[1]);
  assert.ok(text.includes(`is v\${process.versions.node}, below v${d[1]}; install node ${d[1]} or later\\n`), 'the refusal line');
  assert.ok(!text.includes('process.env.HARNESS_NODE_MAJOR'), 'harness.mjs reads HARNESS_NODE_MAJOR');
});

test('harness.mjs: no static import outside node: (an older node fails in a linked module before the major check)', () => {
  const text = fs.readFileSync(path.join(SKILL, 'runtime', 'harness.mjs'), 'utf8');
  const statics = text.split('\n').filter(l => /^\s*import\s*[^(\s]/.test(l) || /^\s*import\s*['"]/.test(l));
  assert.ok(statics.length > 0, 'no import lines found');
  for (const l of statics) assert.match(l, /from 'node:[a-z/_]+';$|^import 'node:/, l);
  assert.ok(!/^\s*export\s.*\sfrom\s/m.test(text), 'a re-export links a module statically');
});

test('commands/install end to end (DEC-75): the written shim bakes no node and no major; INSTALLED.json still records the node, and version prints it', async () => {
  const base = tmp('install-core-e2e-');
  const home = path.join(base, 'home');
  fs.mkdirSync(home);
  const harnessHome = path.join(home, '.agents', 'harness');
  const bin = path.join(base, 'bin');
  fs.mkdirSync(bin);
  const link = path.join(bin, 'node');
  fs.symlinkSync(process.execPath, link);
  const PATH = [bin, ...String(process.env.PATH || '').split(path.delimiter).filter(d => d && !/[/\\]\.local[/\\]bin[/\\]?$/.test(d))].join(path.delimiter);
  const sh = fakeShell(base, { lines: [link] });
  const env = shimEnv(home, harnessHome, { PATH, SHELL: sh.path });
  const r = await run(link, [path.join(SKILL, 'runtime', 'harness.mjs'), 'install', '--host', 'mac', '--hosts', 'claude'], { cwd: base, env, timeoutMs: 90000 });
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout.trim().split('\n').pop(), /^INSTALLED \S+ current$/, r.stdout);
  const text = fs.readFileSync(path.join(harnessHome, 'bin', 'harness'), 'utf8');
  assert.strictEqual(text, shim.shimText({ harnessHome }));
  assert.deepStrictEqual(text.split('\n').filter(l => l.startsWith('n=')), [], text);
  assert.ok(!text.includes('HARNESS_NODE_MAJOR'), text);
  const installed = JSON.parse(fs.readFileSync(path.join(harnessHome, 'runtime', 'current', 'INSTALLED.json'), 'utf8'));
  assert.ok(typeof installed.node === 'string' && path.isAbsolute(installed.node), JSON.stringify(installed));
  assert.strictEqual(fs.realpathSync(installed.node), fs.realpathSync(process.execPath));
  const v = await run(path.join(harnessHome, 'bin', 'harness'), ['version'], { cwd: base, env });
  assert.strictEqual(v.status, 0, v.stdout + v.stderr);
  assert.strictEqual(v.stderr, '');
  assert.ok(v.stdout.includes(` node ${installed.node} `), v.stdout);
  assert.ok(!fs.existsSync(sh.record), 'the login shell was asked with node on PATH');
});

test('linkOnPath: created, ok on repeat, an old shim link replaced, kept-foreign for a regular file; onPath', () => {
  const home = tmp('install-core-link-');
  const hh = path.join(home, '.agents', 'harness');
  const s = shim.writeShim({ harnessHome: hh, node: '/usr/bin/node' }).path;
  const l1 = shim.linkOnPath({ home, shim: s });
  assert.deepStrictEqual(l1, { path: path.join(home, '.local', 'bin', 'harness'), status: 'created' });
  assert.strictEqual(fs.readlinkSync(l1.path), s);
  assert.strictEqual(shim.linkOnPath({ home, shim: s }).status, 'ok');

  const hh2 = path.join(home, 'moved', 'harness');
  const s2 = shim.writeShim({ harnessHome: hh2, node: '/usr/bin/node' }).path;
  assert.strictEqual(shim.linkOnPath({ home, shim: s2 }).status, 'created');
  assert.strictEqual(fs.readlinkSync(l1.path), s2);

  const foreignTarget = path.join(home, 'other', 'bin', 'harness');
  write(foreignTarget, '#!/bin/sh\necho someone else\n', 0o755);
  fs.rmSync(l1.path);
  fs.symlinkSync(foreignTarget, l1.path);
  assert.strictEqual(shim.linkOnPath({ home, shim: s }).status, 'kept-foreign');
  assert.strictEqual(fs.readlinkSync(l1.path), foreignTarget);

  const home2 = tmp('install-core-link2-');
  const reg = path.join(home2, '.local', 'bin', 'harness');
  write(reg, 'a regular file\n');
  assert.strictEqual(shim.linkOnPath({ home: home2, shim: s }).status, 'kept-foreign');
  assert.strictEqual(fs.readFileSync(reg, 'utf8'), 'a regular file\n');

  assert.strictEqual(shim.onPath(home, `/usr/bin:${home}/.local/bin/:/bin`), true);
  assert.strictEqual(shim.onPath(home, '/usr/bin:/bin'), false);
  assert.strictEqual(shim.onPath(home, ''), false);
});

test('hostfile (js.19): parsePeers and the peers check; writeHost replaces peers only when given', () => {
  assert.deepStrictEqual(hostfile.parsePeers('server-a=agent@server-a, server-b=server-b'), { peers: { 'server-a': 'agent@server-a', 'server-b': 'server-b' } });
  assert.deepStrictEqual(hostfile.parsePeers(undefined), { peers: {} });
  for (const bad of ['server-a', '=x', 'Server=x', 'server-a=-oProxyCommand=x', 'server-a=a b', 'server-a=a@b@c']) {
    assert.ok(hostfile.parsePeers(bad).error, bad);
  }
  const base = { schema: 1, host: 'mac', models: {} };
  assert.deepStrictEqual(hostfile.validateHost({ ...base, peers: { 'server-a': 'agent@server-a' } }), []);
  assert.deepStrictEqual(hostfile.validateHost({ ...base, peers: [] }), ['peers must be an object']);
  assert.strictEqual(hostfile.validateHost({ ...base, peers: { 'server-a': '-x' } }).length, 1);
  const hh = tmp('install-core-peers-');
  hostfile.writeHost(hh, { host: 'mac', models: {}, peers: { 'server-a': 'agent@server-a' } });
  hostfile.writeHost(hh, { host: 'mac', models: {} });
  assert.deepStrictEqual(hostfile.readHost(hh).peers, { 'server-a': 'agent@server-a' });
  hostfile.writeHost(hh, { host: 'mac', models: {}, peers: {} });
  assert.deepStrictEqual(hostfile.readHost(hh).peers, {});
});

test('hostfile: names, resolveHost, writeHost keeps unknown keys, defaultModels, invalid JSON', () => {
  for (const ok of ['mac', 'server', 'a', 'build-2', 'a'.repeat(32)]) assert.ok(hostfile.HOST_NAME.test(ok), ok);
  for (const bad of ['Mac', '1host', 'a'.repeat(33), '', 'my_host', '-x']) {
    assert.ok(!hostfile.HOST_NAME.test(bad), bad);
    assert.throws(() => hostfile.resolveHost({ flag: bad || 'X' }), /invalid host name/);
  }
  assert.strictEqual(hostfile.resolveHost({ flag: 'server', existing: { host: 'mac' } }), 'server');
  assert.strictEqual(hostfile.resolveHost({ existing: { schema: 1, host: 'mac' } }), 'mac');
  assert.throws(() => hostfile.resolveHost({}), /first install needs --host <name>/);
  assert.throws(() => hostfile.resolveHost({ existing: null }), /first install needs --host <name>/);

  const models = hostfile.defaultModels(SKILL);
  assert.ok(models.claude && models.codex && models.zcode, 'hosts missing');
  assert.strictEqual(typeof models.claude.main.model, 'string');

  const hh = tmp('install-core-host-');
  assert.strictEqual(hostfile.readHost(hh), null);
  hostfile.writeHost(hh, { host: 'mac', models });
  const one = hostfile.readHost(hh);
  assert.deepStrictEqual(one, { schema: 1, host: 'mac', models });
  assert.deepStrictEqual(hostfile.validateHost(one), []);
  fs.writeFileSync(path.join(hh, 'host.json'), JSON.stringify({ ...one, note: 'keep me', extra: { a: 1 } }));
  hostfile.writeHost(hh, { host: 'server', models });
  const two = hostfile.readHost(hh);
  assert.strictEqual(two.host, 'server');
  assert.strictEqual(two.schema, 1);
  assert.strictEqual(two.note, 'keep me');
  assert.deepStrictEqual(two.extra, { a: 1 });
  assert.ok(!fs.readdirSync(hh).some(n => n.includes('.tmp-')));

  assert.throws(() => hostfile.writeHost(hh, { host: 'Mac', models }), /host must match/);
  assert.ok(hostfile.validateHost({ schema: 2, host: '1host', models: [] }).length >= 3);
  fs.writeFileSync(path.join(hh, 'host.json'), '{not json');
  assert.throws(() => hostfile.readHost(hh), err => err.message.includes(path.join(hh, 'host.json')));
});

test('upgradeRegistry: KEEP, DROP, UNKNOWN on host mac; backup once; second run changes nothing; schema 2', () => {
  const hh = tmp('install-core-reg-');
  const repos = tmp('install-core-repos-');
  assert.deepStrictEqual(registry.upgradeRegistry({ harnessHome: hh, host: 'mac' }), { lines: ['REGISTRY NONE'], changed: false });
  assert.ok(!fs.existsSync(path.join(hh, 'repos.json')));

  const shop = path.join(repos, 'shop');
  const ledger = path.join(repos, 'ledger');
  const bare = path.join(repos, 'shop-docs');
  write(path.join(shop, '.agents', 'harness.json'), JSON.stringify({ home: 'mac' }));
  write(path.join(ledger, '.agents', 'harness.json'), JSON.stringify({ home: 'server' }));
  fs.mkdirSync(bare, { recursive: true });
  const original = {
    schema: 1,
    repos: [
      { path: shop, project: 'shop', mode: 'plan' },
      { path: ledger, project: 'ledger', mode: 'change' },
      { path: bare, project: 'shop-docs' },
    ],
  };
  fs.writeFileSync(path.join(hh, 'repos.json'), `${JSON.stringify(original, null, 2)}\n`);
  assert.strictEqual(registry.readRegistry(hh).schema, 1);

  const r1 = registry.upgradeRegistry({ harnessHome: hh, host: 'mac', now: T1 });
  assert.deepStrictEqual(r1, {
    lines: ['REGISTRY KEEP shop home mac', 'REGISTRY DROP ledger home server', 'REGISTRY UNKNOWN shop-docs'],
    changed: true,
  });
  const doc = registry.readRegistry(hh);
  assert.strictEqual(doc.schema, 2);
  assert.deepStrictEqual(doc.repos, [
    { path: shop, project: 'shop', mode: 'plan', home: 'mac' },
    { path: bare, project: 'shop-docs', home: null },
  ]);
  const baks = () => fs.readdirSync(hh).filter(n => n.startsWith('repos.json.bak-'));
  assert.strictEqual(baks().length, 1);
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(hh, baks()[0]), 'utf8')), original);

  const before2 = fs.readFileSync(path.join(hh, 'repos.json'), 'utf8');
  const r2 = registry.upgradeRegistry({ harnessHome: hh, host: 'mac', now: T2 });
  assert.deepStrictEqual(r2, { lines: ['REGISTRY KEEP shop home mac', 'REGISTRY UNKNOWN shop-docs'], changed: false });
  assert.strictEqual(fs.readFileSync(path.join(hh, 'repos.json'), 'utf8'), before2);
  assert.strictEqual(baks().length, 1, 'a second backup was written');

  const seen = [];
  const r3 = registry.upgradeRegistry({ harnessHome: hh, host: 'mac', readHome: p => { seen.push(p); return 'mac'; }, now: T2 });
  assert.deepStrictEqual(seen, [shop, bare]);
  assert.strictEqual(r3.changed, true);
  assert.strictEqual(registry.readRegistry(hh).repos[1].home, 'mac');

  fs.writeFileSync(path.join(hh, 'repos.json'), JSON.stringify({ schema: 3, repos: [] }));
  assert.throws(() => registry.readRegistry(hh), /unknown schema/);
});

test('upgradeRegistry: an unreadable repo keeps its recorded home (DROP when foreign); no home stays UNKNOWN', () => {
  const missing = path.join(tmp('install-core-reg-missing-'), 'not-mounted', 'shop');
  const hh = tmp('install-core-reg-foreign-');
  fs.writeFileSync(path.join(hh, 'repos.json'), `${JSON.stringify({ schema: 2, repos: [{ path: missing, project: 'shop', home: 'host-b' }] }, null, 2)}\n`);
  const r1 = registry.upgradeRegistry({ harnessHome: hh, host: 'host-a', now: T1 });
  assert.deepStrictEqual(r1, { lines: ['REGISTRY DROP shop home host-b'], changed: true });
  assert.deepStrictEqual(registry.readRegistry(hh).repos, [], 'the foreign entry is still in repos.json');
  const r2 = registry.upgradeRegistry({ harnessHome: hh, host: 'host-a', now: T2 });
  assert.deepStrictEqual(r2, { lines: [], changed: false });

  const hh2 = tmp('install-core-reg-nohome-');
  fs.writeFileSync(path.join(hh2, 'repos.json'), `${JSON.stringify({ schema: 2, repos: [{ path: missing, project: 'shop' }] }, null, 2)}\n`);
  const r3 = registry.upgradeRegistry({ harnessHome: hh2, host: 'host-a', now: T1 });
  assert.deepStrictEqual(r3.lines, ['REGISTRY UNKNOWN shop']);
  assert.deepStrictEqual(registry.readRegistry(hh2).repos, [{ path: missing, project: 'shop', home: null }]);
});

test('registerRepo (DEC-36): ADD writes only with write; then OK by realpath; other entries kept; home defaults to the host; another home SKIP; schema 1 or bad JSON FAIL', () => {
  const hh = path.join(tmp('install-core-register-'), 'harness');
  const top = path.join(tmp('install-core-register-repo-'), 'shop');
  fs.mkdirSync(top);
  const link = path.join(tmp('install-core-register-link-'), 'shop-link');
  fs.symlinkSync(top, link);
  const reg = { harnessHome: hh, top, project: 'shop', home: 'host-a', host: 'host-a' };

  // no repos.json: ADD, and nothing written until write
  assert.deepStrictEqual(registry.registerRepo(reg), { status: 'ADD', entry: { path: top, project: 'shop', home: 'host-a' } });
  assert.ok(!fs.existsSync(hh), 'a plan wrote under HARNESS_HOME');
  assert.deepStrictEqual(registry.registerRepo({ ...reg, write: true }), { status: 'ADD', entry: { path: top, project: 'shop', home: 'host-a' } });
  assert.deepStrictEqual(registry.readRegistry(hh), { schema: 2, repos: [{ path: top, project: 'shop', home: 'host-a' }] });
  assert.ok(!fs.readdirSync(hh).some(n => n.includes('.tmp-')));
  // present, also through a path that resolves to the same directory: OK, nothing written
  const file = path.join(hh, 'repos.json');
  const before = fs.readFileSync(file, 'utf8');
  assert.deepStrictEqual(registry.registerRepo({ ...reg, write: true }), { status: 'OK' });
  assert.deepStrictEqual(registry.registerRepo({ ...reg, top: link, write: true }), { status: 'OK' });
  assert.strictEqual(fs.readFileSync(file, 'utf8'), before);

  // other entries, one homed on another host, stay as they are; a missing home is this host
  const others = [
    { path: '/srv/ledger', project: 'ledger', home: 'host-b', mode: 'plan' },
    { path: path.join(hh, 'gone', 'notes'), project: 'notes', home: null },
  ];
  fs.writeFileSync(file, `${JSON.stringify({ schema: 2, note: 'kept', repos: others }, null, 2)}\n`);
  assert.deepStrictEqual(registry.registerRepo({ ...reg, home: undefined, write: true }), { status: 'ADD', entry: { path: top, project: 'shop', home: 'host-a' } });
  assert.deepStrictEqual(registry.readRegistry(hh), { schema: 2, note: 'kept', repos: [...others, { path: top, project: 'shop', home: 'host-a' }] });

  // homed on another host: never registered here
  const after2 = fs.readFileSync(file, 'utf8');
  const other = { ...reg, top: path.join(tmp('install-core-register-b-'), 'ledger'), project: 'ledger', home: 'host-b', write: true };
  assert.deepStrictEqual(registry.registerRepo(other), { status: 'SKIP', why: 'home host-b is not this host host-a' });
  assert.strictEqual(fs.readFileSync(file, 'utf8'), after2);

  // a registry install has not upgraded, or one that does not read: FAIL, nothing written
  fs.writeFileSync(file, JSON.stringify({ schema: 1, repos: [] }));
  assert.deepStrictEqual(registry.registerRepo({ ...reg, write: true }), { status: 'FAIL', why: 'repos.json is schema 1, not 2; run harness install' });
  assert.strictEqual(fs.readFileSync(file, 'utf8'), JSON.stringify({ schema: 1, repos: [] }));
  fs.writeFileSync(file, '{not json');
  const bad = registry.registerRepo({ ...reg, write: true });
  assert.strictEqual(bad.status, 'FAIL');
  assert.ok(bad.why.startsWith(`${file}: invalid JSON`), bad.why);
});

test('registerRepo (js.19): an entry an upgrade left with no home gets this one (SET), written only with write; others kept', () => {
  const hh = path.join(tmp('install-core-register-set-'), 'harness');
  const top = path.join(tmp('install-core-register-set-repo-'), 'shop');
  fs.mkdirSync(top);
  fs.mkdirSync(hh, { recursive: true });
  const file = path.join(hh, 'repos.json');
  const other = { path: '/srv/ledger', project: 'ledger', home: null };
  fs.writeFileSync(file, `${JSON.stringify({ schema: 2, repos: [{ path: top, project: 'shop', home: null, mode: 'plan' }, other] }, null, 2)}\n`);
  const reg = { harnessHome: hh, top, project: 'shop', home: 'host-a', host: 'host-a' };
  const before = fs.readFileSync(file, 'utf8');
  const want = { status: 'SET', entry: { path: top, project: 'shop', home: 'host-a', mode: 'plan' } };
  assert.deepStrictEqual(registry.registerRepo(reg), want);
  assert.strictEqual(fs.readFileSync(file, 'utf8'), before, 'a plan wrote repos.json');
  assert.deepStrictEqual(registry.registerRepo({ ...reg, write: true }), want);
  assert.deepStrictEqual(registry.readRegistry(hh).repos, [want.entry, other]);
  assert.deepStrictEqual(registry.registerRepo({ ...reg, write: true }), { status: 'OK' });
});

// A writer that registers one repository; with `hold` it stops inside its repos.json write until <dir>/release exists.
const RACE_WRITER = `import fs from 'node:fs';
const [url, hh, top, project, dir, hold] = process.argv.slice(2);
if (hold === 'hold') {
  const original = fs.writeFileSync;
  fs.writeFileSync = function (file, ...rest) {
    if (String(file).includes('repos.json.tmp-')) {
      original(dir + '/held', '');
      while (!fs.existsSync(dir + '/release')) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 10);
    }
    return original.call(this, file, ...rest);
  };
}
const { registerRepo } = await import(url);
process.stdout.write(JSON.stringify(registerRepo({ harnessHome: hh, top, project, host: 'host-a', write: true })));
`;

test('registerRepo (F-20): two writers at once both land; the second waits for the first and reads its entry', async () => {
  const hh = tmp('install-core-race-');
  const dir = tmp('install-core-race-ctl-');
  const [ta, tb] = ['a', 'b'].map(n => { const t = path.join(tmp(`install-core-race-${n}-`), n); fs.mkdirSync(t); return t; });
  const other = { path: '/srv/ledger', project: 'ledger', home: 'host-b' };
  fs.writeFileSync(path.join(hh, 'repos.json'), `${JSON.stringify({ schema: 2, repos: [other] }, null, 2)}\n`);
  const script = path.join(dir, 'writer.mjs');
  fs.writeFileSync(script, RACE_WRITER);
  const url = pathToFileURL(path.join(INSTALL, 'registry.mjs')).href;
  const pause = ms => new Promise(r => setTimeout(r, ms));
  const env = { ...process.env, HOME: dir, HARNESS_HOME: hh };

  const a = run(process.execPath, [script, url, hh, ta, 'shop', dir, 'hold'], { env });
  for (let i = 0; i < 500 && !fs.existsSync(path.join(dir, 'held')); i += 1) await pause(20);
  assert.ok(fs.existsSync(path.join(dir, 'held')), 'the first writer never reached its write');
  const b = run(process.execPath, [script, url, hh, tb, 'notes', dir, 'free'], { env });
  await Promise.race([b, pause(1000)]); // without a lock the second writer is done by now
  fs.writeFileSync(path.join(dir, 'release'), '');
  const [ra, rb] = await Promise.all([a, b]);
  for (const r of [ra, rb]) assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(JSON.parse(ra.stdout).status, 'ADD');
  assert.strictEqual(JSON.parse(rb.stdout).status, 'ADD');
  assert.deepStrictEqual(registry.readRegistry(hh).repos, [
    other,
    { path: ta, project: 'shop', home: 'host-a' },
    { path: tb, project: 'notes', home: 'host-a' },
  ]);
  assert.ok(!fs.existsSync(path.join(hh, 'repos.json.lock')), 'the lock was left behind');
});

test('registerRepo, upgradeRegistry (F-20): a lock held past the wait is a FAIL that writes nothing; a plan never waits; a stale lock is taken over', () => {
  const hh = tmp('install-core-lock-');
  const top = path.join(tmp('install-core-lock-repo-'), 'shop');
  fs.mkdirSync(top);
  const lock = path.join(hh, 'repos.json.lock');
  const reg = { harnessHome: hh, top, project: 'shop', host: 'host-a', lockWaitMs: 50 };
  fs.mkdirSync(lock);

  const held = registry.registerRepo({ ...reg, write: true });
  assert.strictEqual(held.status, 'FAIL');
  assert.ok(held.why.startsWith(`${lock}: held by another run`), held.why);
  assert.ok(!fs.existsSync(path.join(hh, 'repos.json')));
  assert.strictEqual(registry.registerRepo({ ...reg, write: false }).status, 'ADD');
  fs.writeFileSync(path.join(hh, 'repos.json'), `${JSON.stringify({ schema: 1, repos: [{ path: top, project: 'shop' }] })}\n`);
  assert.throws(() => registry.upgradeRegistry({ harnessHome: hh, host: 'host-a', now: T1, lockWaitMs: 50 }), /held by another run/);
  assert.strictEqual(registry.readRegistry(hh).schema, 1);

  // a lock with no owner pid, left long ago by a run that died before it wrote one
  const old = new Date(Date.now() - 10 * 60 * 1000);
  fs.utimesSync(lock, old, old);
  assert.deepStrictEqual(registry.upgradeRegistry({ harnessHome: hh, host: 'host-a', now: T1, lockWaitMs: 50 }).changed, true);
  // the upgrade found no harness.json, so no home: registering fills it (js.19), then OK
  assert.strictEqual(registry.registerRepo({ ...reg, write: true }).status, 'SET');
  assert.strictEqual(registry.registerRepo({ ...reg, write: true }).status, 'OK');
  assert.ok(!fs.existsSync(lock), 'the lock was left behind');
});

test('registerRepo (F-21): an old lock whose owner still runs (a stopped run) is never taken over; a dead owner\'s lock is, at once', () => {
  const hh = tmp('install-core-owner-');
  const top = path.join(tmp('install-core-owner-repo-'), 'shop');
  fs.mkdirSync(top);
  const lock = path.join(hh, 'repos.json.lock');
  const reg = { harnessHome: hh, top, project: 'shop', host: 'host-a', lockWaitMs: 50, write: true };
  const old = new Date(Date.now() - 10 * 60 * 1000);

  // the owner is alive (this test process stands in for a run stopped with Ctrl-Z): wait, then FAIL
  fs.mkdirSync(lock);
  fs.writeFileSync(path.join(lock, 'pid'), `${process.pid}\n`);
  fs.utimesSync(lock, old, old);
  const held = registry.registerRepo(reg);
  assert.strictEqual(held.status, 'FAIL', JSON.stringify(held));
  assert.ok(held.why.startsWith(`${lock}: held by another run`), held.why);
  assert.ok(fs.existsSync(path.join(lock, 'pid')), 'a live run\'s lock was removed');
  assert.ok(!fs.existsSync(path.join(hh, 'repos.json')));

  // the owner is gone: taken over at once, even when the lock is fresh
  const dead = require('child_process').spawnSync(process.execPath, ['-e', '']);
  assert.strictEqual(dead.status, 0);
  fs.writeFileSync(path.join(lock, 'pid'), `${dead.pid}\n`);
  fs.utimesSync(lock, new Date(), new Date());
  assert.strictEqual(registry.registerRepo(reg).status, 'ADD');
  assert.ok(!fs.existsSync(lock), 'the lock was left behind');
  assert.deepStrictEqual(registry.readRegistry(hh).repos, [{ path: top, project: 'shop', home: 'host-a' }]);
});
