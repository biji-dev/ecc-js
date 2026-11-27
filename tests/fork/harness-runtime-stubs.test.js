/**
 * Tests for the harness v14 git stubs (skills/harness-bootstrap/runtime/stubs/index.mjs, contract C4 and
 * Ruling 2): the stub text (line limit, sh -n, shellcheck, the baked mainline), writeStubs and stubsState,
 * each stub's behaviour with and without a fake shim, and the stubs under real git. Every repository and
 * HOME/HARNESS_HOME is a temp dir; every spawn runs in its own process group, killed when it ends.
 */

const { test } = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, '..', '..');
const STUBS_MJS = path.join(ROOT, 'skills', 'harness-bootstrap', 'runtime', 'stubs', 'index.mjs');
const load = () => import(pathToFileURL(STUBS_MJS).href);
const SHIM_MJS = path.join(ROOT, 'skills', 'harness-bootstrap', 'runtime', 'install', 'shim.mjs');

const TMP = fs.realpathSync(os.tmpdir());
const NAMES = ['pre-commit', 'pre-merge-commit', 'reference-transaction', 'pre-push'];
const MESSAGE = 'harness: install the harness runtime: harness install';
const ZERO = '0'.repeat(40);
const SHA = 'a'.repeat(40);

const made = [];
process.on('exit', () => {
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});

function tmpDir(tag) {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(TMP, `harness-runtime-stubs-${tag}-`)));
  made.push(d);
  return d;
}

function put(file, text, mode) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  if (mode !== undefined) fs.chmodSync(file, mode);
}

// The SHELL of every spawn: a fake login shell that prints nothing, so a shim's node lookup (DEC-75) never
// reaches the caller's login shell.
const QUIET_SHELL = (() => {
  const p = path.join(tmpDir('quiet-shell'), 'login-shell');
  put(p, '#!/bin/sh\nexit 1\n', 0o755);
  return p;
})();

/**
 * The base env of every spawn: temp HOME and HARNESS_HOME, no NODE_*, git sees no user config or outer repo,
 * SHELL a fake login shell.
 */
function baseEnv(home, harnessHome, extra = {}) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (k.startsWith('NODE_') || k.startsWith('GIT_') || k.startsWith('HARNESS_') || k === 'FAKE_RC') continue;
    env[k] = v;
  }
  Object.assign(env, {
    HOME: home,
    HARNESS_HOME: harnessHome,
    SHELL: QUIET_SHELL,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CEILING_DIRECTORIES: TMP,
  });
  for (const [k, v] of Object.entries(extra)) {
    if (v === undefined) delete env[k];
    else env[k] = v;
  }
  return env;
}

/** Run a command in its own process group; the group is killed on timeout and when it ends. */
function run(cmd, args, { cwd, env, input = '', timeoutMs = 20000 } = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, env, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const killGroup = () => {
      try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ }
    };
    const timer = setTimeout(killGroup, timeoutMs);
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr += c; });
    child.stdin.on('error', () => { /* the stub may exit before reading */ });
    child.on('error', (err) => { clearTimeout(timer); killGroup(); resolve({ status: -1, stdout, stderr: String(err) }); });
    child.on('close', (status, signal) => { clearTimeout(timer); killGroup(); resolve({ status, signal, stdout, stderr }); });
    child.stdin.end(input);
  });
}

async function git(cwd, args, env) {
  const r = await run('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { cwd, env });
  return r;
}

async function gitOk(cwd, args, env) {
  const r = await git(cwd, args, env);
  assert.strictEqual(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}

function shellcheckPath() {
  const dirs = String(process.env.PATH || '').split(path.delimiter).concat(['/opt/homebrew/bin', '/usr/local/bin']);
  for (const d of dirs) {
    if (!d) continue;
    const p = path.join(d, 'shellcheck');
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
  const dirs = String(process.env.PATH || '').split(path.delimiter).filter((d) => d && path.isAbsolute(d));
  const keep = [];
  let links = null;
  for (const t of tools) {
    const all = dirs.filter((d) => isExecFile(path.join(d, t)));
    assert.ok(all.length > 0, `${t} is not on PATH`);
    const clean = all.filter((d) => !isExecFile(path.join(d, 'node')));
    for (const d of clean) if (!keep.includes(d)) keep.push(d);
    if (clean.length === 0) {
      if (!links) links = tmpDir('nonode-bin');
      fs.symlinkSync(path.join(all[0], t), path.join(links, t));
    }
  }
  return [...keep, ...(links ? [links] : [])].join(path.delimiter);
}

/**
 * A fake shim at <harnessHome>/bin/harness: records argv, stdin and the NODE_ env, then exits $FAKE_RC.
 * The runtime file the real shim execs is there too: a stub counts the harness present only with both.
 */
function fakeShim(harnessHome) {
  const record = path.join(harnessHome, 'record');
  put(path.join(harnessHome, 'runtime', 'current', 'runtime', 'harness.mjs'), '// the fake shim never runs it\n');
  put(path.join(harnessHome, 'bin', 'harness'), [
    '#!/bin/sh',
    `rec='${record}'`,
    `{ printf 'ARGV %s\\n' "$*"; echo STDIN; cat; echo ENV; env | sed -n '/^NODE_/p'; echo END; } >>"$rec"`,
    'exit "${FAKE_RC:-0}"',
    '',
  ].join('\n'), 0o755);
  return record;
}

const readRecord = (record) => (fs.existsSync(record) ? fs.readFileSync(record, 'utf8') : null);

/** A temp repository whose HEAD names `branch` (unborn is enough for symbolic-ref) and its .githooks stubs. */
async function stubRepo(tag, { branch = 'feature', mainline = 'trunk', harnessJson } = {}) {
  const top = tmpDir(`${tag}-repo`);
  const home = tmpDir(`${tag}-home`);
  const harnessHome = path.join(home, 'hh');
  const env = baseEnv(home, harnessHome);
  await gitOk(top, ['init', '-q', '-b', branch], env);
  if (harnessJson !== undefined) put(path.join(top, '.agents', 'harness.json'), harnessJson);
  const { writeStubs } = await load();
  await writeStubs({ top, mainline });
  return { top, home, harnessHome, env };
}

const stub = (ctx, name, args, { input = '', extra = {} } = {}) =>
  run(path.join(ctx.top, '.githooks', name), args, { cwd: ctx.top, env: { ...ctx.env, ...extra }, input });

/** Mode and hash of every entry under dir. */
function snapshotDir(dir) {
  const out = {};
  for (const n of fs.readdirSync(dir).sort()) {
    const p = path.join(dir, n);
    const st = fs.lstatSync(p);
    out[n] = `${(st.mode & 0o7777).toString(8)} ${crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex')}`;
  }
  return out;
}

// ---- text ------------------------------------------------------------------------------------------

test('text: each stub is at most 16 lines, starts with the header, and passes sh -n and shellcheck', async () => {
  const { stubText, STUB_NAMES } = await load();
  assert.deepStrictEqual(STUB_NAMES, NAMES);
  const sc = shellcheckPath();
  assert.ok(sc, 'shellcheck is required (PATH or /opt/homebrew/bin)');
  const dir = tmpDir('text');
  for (const n of NAMES) {
    const text = stubText(n, { mainline: 'main' });
    assert.ok(text.endsWith('\n'), `${n} ends in a newline`);
    const lines = text.slice(0, -1).split('\n');
    assert.ok(lines.length <= 16, `${n} has ${lines.length} lines`);
    assert.strictEqual(lines[0], '#!/bin/sh');
    assert.strictEqual(lines[1], `# harness v14 git stub: ${n}. harness migrate writes it; put your own hook in .githooks/${n}.local`);
    assert.strictEqual(lines[2], "MAINLINE='main'");
    assert.ok(/^[\x20-\x7e\n]*$/.test(text), `${n} is ASCII`);
    const file = path.join(dir, n);
    put(file, text, 0o755);
    const syn = await run('sh', ['-n', file]);
    assert.strictEqual(syn.status, 0, `sh -n ${n}: ${syn.stderr}`);
    const r = await run(sc, ['-s', 'sh', file]);
    assert.strictEqual(r.stdout + r.stderr, '', `shellcheck ${n}:\n${r.stdout}${r.stderr}`);
    assert.strictEqual(r.status, 0);
  }
});

test('text: line 3 carries the mainline from the argument, harness.json (string, array) or main', async () => {
  const { stubText, writeStubs, stubsState } = await load();
  assert.strictEqual(stubText('pre-push', { mainline: 'release/v2.x' }).split('\n')[2], "MAINLINE='release/v2.x'");
  const line3 = (top, n = 'pre-commit') => fs.readFileSync(path.join(top, '.githooks', n), 'utf8').split('\n')[2];

  const none = tmpDir('ml-none');
  await writeStubs({ top: none });
  assert.strictEqual(line3(none), "MAINLINE='main'");

  const str = tmpDir('ml-string');
  put(path.join(str, '.agents', 'harness.json'), `${JSON.stringify({ schema: 1, mainline: 'trunk' }, null, 2)}\n`);
  await writeStubs({ top: str });
  for (const n of NAMES) assert.strictEqual(line3(str, n), "MAINLINE='trunk'");

  const arr = tmpDir('ml-array');
  put(path.join(arr, '.agents', 'harness.json'), `${JSON.stringify({ schema: 1, mainline: ['develop', 'main'] }, null, 2)}\n`);
  await writeStubs({ top: arr });
  assert.strictEqual(line3(arr), "MAINLINE='develop'");

  const nofield = tmpDir('ml-nofield');
  put(path.join(nofield, '.agents', 'harness.json'), '{"schema": 1}\n');
  await writeStubs({ top: nofield });
  assert.strictEqual(line3(nofield), "MAINLINE='main'");

  const arg = tmpDir('ml-arg');
  put(path.join(arg, '.agents', 'harness.json'), '{"mainline": "trunk"}\n');
  await writeStubs({ top: arg, mainline: 'other' });
  assert.strictEqual(line3(arg), "MAINLINE='other'");
  assert.strictEqual(stubsState({ top: arg, mainline: 'other' })['pre-commit'], 'ok');
  assert.strictEqual(stubsState({ top: arg })['pre-commit'], 'stale');
});

test('text: a bad mainline throws', async () => {
  const { stubText, writeStubs, stubsState } = await load();
  for (const bad of ["it's", 'a b', 'x;y', '$(id)', '', undefined, 3]) {
    assert.throws(() => stubText('pre-commit', { mainline: bad }), /mainline/, `mainline ${JSON.stringify(bad)}`);
  }
  assert.throws(() => stubText('post-commit', { mainline: 'main' }), /unknown stub/);
  const top = tmpDir('bad');
  put(path.join(top, '.agents', 'harness.json'), '{"mainline": "x y"}\n');
  await assert.rejects(writeStubs({ top }), /mainline/);
  assert.throws(() => stubsState({ top }), /mainline/);
  assert.ok(!fs.existsSync(path.join(top, '.githooks')), 'nothing written');
  put(path.join(top, '.agents', 'harness.json'), '{"mainline": ["a\'b"]}\n');
  await assert.rejects(writeStubs({ top }), /mainline/);
});

// ---- writeStubs ------------------------------------------------------------------------------------

test('writeStubs: written, then unchanged, then updated after the mainline changes', async () => {
  const { writeStubs, stubsState, stubText } = await load();
  const top = tmpDir('write');
  const paths = NAMES.map((n) => `.githooks/${n}`);
  assert.deepStrictEqual(stubsState({ top }), Object.fromEntries(NAMES.map((n) => [n, 'missing'])));

  const first = await writeStubs({ top });
  assert.deepStrictEqual(first.lines, NAMES.map((n) => `MIGRATE stubs OK ${n} written`));
  assert.deepStrictEqual(first.created, paths);
  assert.deepStrictEqual(first.written, paths);
  for (const n of NAMES) {
    const file = path.join(top, '.githooks', n);
    assert.strictEqual(fs.statSync(file).mode & 0o777, 0o755, `${n} mode`);
    assert.strictEqual(fs.readFileSync(file, 'utf8'), stubText(n, { mainline: 'main' }));
  }
  assert.deepStrictEqual(fs.readdirSync(path.join(top, '.githooks')).sort(), [...NAMES].sort(), 'no temp file left');
  assert.deepStrictEqual(stubsState({ top }), Object.fromEntries(NAMES.map((n) => [n, 'ok'])));

  const second = await writeStubs({ top });
  assert.deepStrictEqual(second.lines, NAMES.map((n) => `MIGRATE stubs OK ${n} unchanged`));
  assert.deepStrictEqual(second.created, []);
  assert.deepStrictEqual(second.written, []);

  put(path.join(top, '.agents', 'harness.json'), '{"mainline": "trunk"}\n');
  assert.deepStrictEqual(stubsState({ top }), Object.fromEntries(NAMES.map((n) => [n, 'stale'])));
  const third = await writeStubs({ top });
  assert.deepStrictEqual(third.lines, NAMES.map((n) => `MIGRATE stubs OK ${n} updated`));
  assert.deepStrictEqual(third.created, []);
  assert.deepStrictEqual(third.written, paths);
  assert.deepStrictEqual(stubsState({ top }), Object.fromEntries(NAMES.map((n) => [n, 'ok'])));
  for (const n of NAMES) assert.strictEqual(fs.statSync(path.join(top, '.githooks', n)).mode & 0o777, 0o755);
});

test('writeStubs: a current stub without the exec bit reads stale and is rewritten at 0755', async () => {
  const { writeStubs, stubsState } = await load();
  const top = tmpDir('noexec');
  await writeStubs({ top });
  fs.chmodSync(path.join(top, '.githooks', 'pre-commit'), 0o644);
  assert.deepStrictEqual(stubsState({ top }), { 'pre-commit': 'stale', 'pre-merge-commit': 'ok', 'reference-transaction': 'ok', 'pre-push': 'ok' });
  const again = await writeStubs({ top });
  assert.deepStrictEqual(again.lines, NAMES.map((n) => `MIGRATE stubs OK ${n} ${n === 'pre-commit' ? 'updated' : 'unchanged'}`));
  assert.deepStrictEqual(again.written, ['.githooks/pre-commit']);
  assert.strictEqual(fs.statSync(path.join(top, '.githooks', 'pre-commit')).mode & 0o777, 0o755);
  assert.deepStrictEqual(stubsState({ top }), Object.fromEntries(NAMES.map((n) => [n, 'ok'])));
});

test('writeStubs: a foreign file at one path throws and no file is written or changed', async () => {
  const { writeStubs, stubsState } = await load();
  const top = tmpDir('foreign');
  await writeStubs({ top });
  put(path.join(top, '.agents', 'harness.json'), '{"mainline": "trunk"}\n'); // the other three are stale now
  put(path.join(top, '.githooks', 'pre-push'), '#!/bin/sh\necho mine\n', 0o755);
  fs.unlinkSync(path.join(top, '.githooks', 'pre-merge-commit')); // and one is missing
  const st = stubsState({ top });
  assert.deepStrictEqual(st, { 'pre-commit': 'stale', 'pre-merge-commit': 'missing', 'reference-transaction': 'stale', 'pre-push': 'foreign' });
  const before = snapshotDir(path.join(top, '.githooks'));
  await assert.rejects(writeStubs({ top }), /^Error: writeStubs: \.githooks\/pre-push is not a harness stub$/);
  assert.deepStrictEqual(snapshotDir(path.join(top, '.githooks')), before);

  const dirTop = tmpDir('foreign-dir');
  fs.mkdirSync(path.join(dirTop, '.githooks', 'pre-commit'), { recursive: true });
  await assert.rejects(writeStubs({ top: dirTop }), /pre-commit is not a harness stub/);
  assert.deepStrictEqual(fs.readdirSync(path.join(dirTop, '.githooks')), ['pre-commit']);
});

test('writeStubs: .local files and other files survive', async () => {
  const { writeStubs } = await load();
  const top = tmpDir('local');
  put(path.join(top, '.githooks', 'pre-commit.local'), '#!/bin/sh\nnpm run lint\n', 0o755);
  put(path.join(top, '.githooks', 'post-checkout'), '#!/bin/sh\nexit 0\n', 0o700);
  const keep = () => ({
    local: snapshotDir(path.join(top, '.githooks'))['pre-commit.local'],
    other: snapshotDir(path.join(top, '.githooks'))['post-checkout'],
  });
  const before = keep();
  await writeStubs({ top });
  assert.deepStrictEqual(keep(), before);
  put(path.join(top, '.agents', 'harness.json'), '{"mainline": "trunk"}\n');
  await writeStubs({ top });
  assert.deepStrictEqual(keep(), before);
});

// ---- behaviour -------------------------------------------------------------------------------------

test('pre-commit with the shim: runs `git-hook pre-commit`, returns its code, no NODE_ variable reaches it', async () => {
  for (const name of ['pre-commit', 'pre-merge-commit']) {
    const ctx = await stubRepo(`shim-${name}`, { harnessJson: '{"mainline":"trunk"}' });
    const record = fakeShim(ctx.harnessHome);
    const r = await stub(ctx, name, ['x'], { extra: { FAKE_RC: '7', NODE_OPTIONS: '--max-old-space-size=64', NODE_EXTRA: '1' } });
    assert.strictEqual(r.status, 7, r.stderr);
    const rec = readRecord(record);
    assert.ok(rec.startsWith(`ARGV git-hook ${name} x\n`), rec);
    assert.ok(/\nENV\nEND\n$/.test(rec), `no NODE_ variable recorded:\n${rec}`);
  }
});

test('pre-commit with HARNESS_HOME unset: the shim at $HOME/.agents/harness/bin/harness', async () => {
  const ctx = await stubRepo('home-shim', { harnessJson: '{"mainline":"trunk"}' });
  const record = fakeShim(path.join(ctx.home, '.agents', 'harness'));
  const r = await stub(ctx, 'pre-commit', [], { extra: { HARNESS_HOME: undefined, FAKE_RC: '3' } });
  assert.strictEqual(r.status, 3, r.stderr);
  assert.ok(readRecord(record).startsWith('ARGV git-hook pre-commit\n'));
});

test('pre-commit without the shim: 0 on a feature branch, 1 on the mainline, 0 there for the owner', async () => {
  const feat = await stubRepo('noshim-feat', { branch: 'feature', harnessJson: '{"mainline":"trunk"}' });
  let r = await stub(feat, 'pre-commit', []);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(r.stderr, '');

  const main = await stubRepo('noshim-main', { branch: 'trunk', harnessJson: '{"mainline":"trunk"}' });
  r = await stub(main, 'pre-commit', []);
  assert.strictEqual(r.status, 1);
  assert.strictEqual(r.stderr, `${MESSAGE}\n`);
  r = await stub(main, 'pre-merge-commit', []);
  assert.strictEqual(r.status, 1);
  r = await stub(main, 'pre-commit', [], { extra: { HARNESS_LANDING: 'owner' } });
  assert.strictEqual(r.status, 0, r.stderr);
});

test('pre-commit with the shim but no runtime: 0 on a feature branch, 1 on the mainline, 0 there for the owner', async () => {
  const { writeShim } = await import(pathToFileURL(SHIM_MJS).href);
  const feat = await stubRepo('noruntime-feat', { branch: 'feature', harnessJson: '{"mainline":"trunk"}' });
  writeShim({ harnessHome: feat.harnessHome, node: process.execPath });
  assert.ok(!fs.existsSync(path.join(feat.harnessHome, 'runtime')), 'no runtime installed');
  let r = await stub(feat, 'pre-commit', []);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(r.stderr, '');

  const main = await stubRepo('noruntime-main', { branch: 'trunk', harnessJson: '{"mainline":"trunk"}' });
  writeShim({ harnessHome: main.harnessHome, node: process.execPath });
  r = await stub(main, 'pre-commit', []);
  assert.strictEqual(r.status, 1);
  assert.strictEqual(r.stderr, `${MESSAGE}\n`);
  r = await stub(main, 'pre-commit', [], { extra: { HARNESS_LANDING: 'owner' } });
  assert.strictEqual(r.status, 0, r.stderr);
});

test('reference-transaction with the shim but no runtime: moving the mainline gives 1 and the install line', async () => {
  const { writeShim } = await import(pathToFileURL(SHIM_MJS).href);
  const ctx = await stubRepo('rt-noruntime');
  writeShim({ harnessHome: ctx.harnessHome, node: process.execPath });
  const r = await stub(ctx, 'reference-transaction', ['prepared'], { input: `${ZERO} ${SHA} refs/heads/trunk\n` });
  assert.strictEqual(r.status, 1);
  assert.strictEqual(r.stderr, `${MESSAGE}\n`);
});

test('pre-push without the shim: only a push to refs/heads/<mainline> gives 1', async () => {
  const ctx = await stubRepo('push', { harnessJson: '{"mainline":"trunk"}' });
  const line = (ref) => `refs/heads/x ${SHA} ${ref} ${ZERO}\n`;
  let r = await stub(ctx, 'pre-push', ['origin', 'u'], { input: line('refs/heads/trunk') });
  assert.strictEqual(r.status, 1);
  assert.strictEqual(r.stderr, `${MESSAGE}\n`);
  r = await stub(ctx, 'pre-push', ['origin', 'u'], { input: line('refs/heads/feature') + line('refs/heads/trunk') });
  assert.strictEqual(r.status, 1);
  r = await stub(ctx, 'pre-push', ['origin', 'u'], { input: line('refs/heads/feature') });
  assert.strictEqual(r.status, 0, r.stderr);
  r = await stub(ctx, 'pre-push', ['origin', 'u'], { input: line('refs/heads/trunk-x') });
  assert.strictEqual(r.status, 0, r.stderr);
  r = await stub(ctx, 'pre-push', ['origin', 'u'], { input: line('refs/heads/trunk'), extra: { HARNESS_LANDING: 'owner' } });
  assert.strictEqual(r.status, 0, r.stderr);
});

test('pre-push with the shim: stdin passes through to it', async () => {
  const ctx = await stubRepo('push-shim', { harnessJson: '{"mainline":"trunk"}' });
  const record = fakeShim(ctx.harnessHome);
  const input = `refs/heads/x ${SHA} refs/heads/feature ${ZERO}\n`;
  const r = await stub(ctx, 'pre-push', ['origin', 'u'], { input });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(readRecord(record), `ARGV git-hook pre-push origin u\nSTDIN\n${input}ENV\nEND\n`);
});

test('reference-transaction: other states and non-mainline transactions run nothing; the mainline goes to the shim', async () => {
  const ctx = await stubRepo('rt');
  const record = fakeShim(ctx.harnessHome);
  const mainLine = `${ZERO} ${SHA} refs/heads/trunk\n`;
  for (const state of ['preparing', 'committed', 'aborted']) {
    const r = await stub(ctx, 'reference-transaction', [state], { input: mainLine });
    assert.strictEqual(r.status, 0, `${state}: ${r.stderr}`);
    assert.strictEqual(readRecord(record), null, state);
  }
  let r = await stub(ctx, 'reference-transaction', ['prepared'], { input: `${ZERO} ${SHA} refs/heads/feature\n` });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(readRecord(record), null);
  r = await stub(ctx, 'reference-transaction', ['prepared'], { input: `${ZERO} ${SHA} refs/heads/trunk-x\n` });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(readRecord(record), null);

  const input = `${ZERO} ${SHA} refs/heads/feature\n${mainLine}`;
  r = await stub(ctx, 'reference-transaction', ['prepared'], { input, extra: { FAKE_RC: '5', NODE_OPTIONS: '--max-old-space-size=64' } });
  assert.strictEqual(r.status, 5, r.stderr);
  assert.strictEqual(readRecord(record), `ARGV git-hook reference-transaction prepared\nSTDIN\n${input}ENV\nEND\n`);

  fs.rmSync(record);
  r = await stub(ctx, 'reference-transaction', ['prepared'], { input: mainLine, extra: { HARNESS_LANDING: 'owner' } });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(readRecord(record), null, 'the owner form runs no shim');
});

test('reference-transaction without the shim: the mainline gives 1, the owner form 0', async () => {
  const ctx = await stubRepo('rt-noshim');
  const mainLine = `${ZERO} ${SHA} refs/heads/trunk\n`;
  let r = await stub(ctx, 'reference-transaction', ['prepared'], { input: mainLine });
  assert.strictEqual(r.status, 1);
  assert.strictEqual(r.stderr, `${MESSAGE}\n`);
  r = await stub(ctx, 'reference-transaction', ['prepared'], { input: mainLine, extra: { HARNESS_LANDING: 'owner' } });
  assert.strictEqual(r.status, 0, r.stderr);
  r = await stub(ctx, 'reference-transaction', ['prepared'], { input: `${ZERO} ${SHA} refs/heads/feature\n` });
  assert.strictEqual(r.status, 0, r.stderr);
});

// ---- Ruling 2: a stale stub never fails open on the mainline ----------------------------------------

test('Ruling 2: a stub baked with main, harness.json now trunk, no shim: both names are the mainline', async () => {
  for (const [form, json] of [
    ['string', `${JSON.stringify({ schema: 1, mainline: 'trunk' }, null, 2)}\n`],
    ['array', `${JSON.stringify({ schema: 1, mainline: ['trunk'] }, null, 2)}\n`],
  ]) {
    if (form === 'array') assert.ok(json.includes('"mainline": [\n    "trunk"\n  ]'), json);
    const ctx = await stubRepo(`r2-${form}`, { branch: 'trunk', mainline: 'main' });
    assert.strictEqual(fs.readFileSync(path.join(ctx.top, '.githooks', 'pre-commit'), 'utf8').split('\n')[2], "MAINLINE='main'");
    put(path.join(ctx.top, '.agents', 'harness.json'), json);
    const on = async (branch) => {
      await gitOk(ctx.top, ['symbolic-ref', 'HEAD', `refs/heads/${branch}`], ctx.env);
      return (await stub(ctx, 'pre-commit', [])).status;
    };
    assert.strictEqual(await on('trunk'), 1, `${form}: trunk`);
    assert.strictEqual(await on('main'), 1, `${form}: main`);
    assert.strictEqual(await on('feature'), 0, `${form}: feature`);

    const line = (ref) => `refs/heads/x ${SHA} ${ref} ${ZERO}\n`;
    assert.strictEqual((await stub(ctx, 'pre-push', ['o', 'u'], { input: line('refs/heads/trunk') })).status, 1, `${form}: push trunk`);
    assert.strictEqual((await stub(ctx, 'pre-push', ['o', 'u'], { input: line('refs/heads/main') })).status, 1, `${form}: push main`);
    assert.strictEqual((await stub(ctx, 'pre-push', ['o', 'u'], { input: line('refs/heads/feature') })).status, 0, `${form}: push feature`);

    const rt = (ref, extra) => stub(ctx, 'reference-transaction', ['prepared'], { input: `${ZERO} ${SHA} ${ref}\n`, extra });
    assert.strictEqual((await rt('refs/heads/trunk')).status, 1, `${form}: rt trunk, no shim`);
    assert.strictEqual((await rt('refs/heads/feature')).status, 0, `${form}: rt feature, no shim`);

    const record = fakeShim(ctx.harnessHome);
    const r = await rt('refs/heads/trunk');
    assert.strictEqual(r.status, 0, r.stderr);
    assert.ok(readRecord(record).startsWith(`ARGV git-hook reference-transaction prepared\nSTDIN\n${ZERO} ${SHA} refs/heads/trunk\n`), `${form}: the shim ran`);
    fs.rmSync(record);
    assert.strictEqual((await rt('refs/heads/feature')).status, 0);
    assert.strictEqual(readRecord(record), null, `${form}: feature runs no shim`);
  }
});

// ---- real git --------------------------------------------------------------------------------------

test('real git: the stubs under core.hooksPath hand commits to the shim and leave feature refs alone', async () => {
  const { writeStubs } = await load();
  const top = tmpDir('git-repo');
  const home = tmpDir('git-home');
  const harnessHome = path.join(home, 'hh');
  const env = baseEnv(home, harnessHome);
  await gitOk(top, ['init', '-q', '-b', 'main'], env);
  put(path.join(top, 'a.txt'), 'a\n');
  await gitOk(top, ['add', 'a.txt'], env);
  await gitOk(top, ['commit', '-q', '-m', 'init'], env); // before the hooks
  await gitOk(top, ['checkout', '-q', '-b', 'feature'], env);
  put(path.join(top, '.agents', 'harness.json'), '{"mainline":"main"}\n'); // a v14 repository
  await writeStubs({ top });
  await gitOk(top, ['config', 'core.hooksPath', '.githooks'], env);
  const record = fakeShim(harnessHome);

  put(path.join(top, 'b.txt'), 'b\n');
  await gitOk(top, ['add', 'b.txt'], env);
  const c = await git(top, ['commit', '-q', '-m', 'feature work'], { ...env, FAKE_RC: '0' });
  assert.strictEqual(c.status, 0, c.stderr);
  const rec = readRecord(record);
  assert.ok(rec && rec.includes('ARGV git-hook pre-commit\n'), rec);
  assert.ok(!rec.includes('reference-transaction'), rec);

  fs.rmSync(record);
  await gitOk(top, ['update-ref', 'refs/heads/feature', 'HEAD~1'], env);
  await gitOk(top, ['update-ref', 'refs/heads/feature2', 'HEAD'], env);
  assert.strictEqual(readRecord(record), null, 'no reference-transaction record for feature refs');

  await gitOk(top, ['checkout', '-q', 'main'], env);
  put(path.join(top, 'c.txt'), 'c\n');
  await gitOk(top, ['add', 'c.txt'], env);
  const head = (await gitOk(top, ['rev-parse', 'HEAD'], env)).trim();
  const m = await git(top, ['commit', '-q', '-m', 'on main'], { ...env, FAKE_RC: '1' });
  assert.notStrictEqual(m.status, 0, 'a commit on the mainline fails when the shim refuses');
  assert.strictEqual((await gitOk(top, ['rev-parse', 'HEAD'], env)).trim(), head);
  assert.ok(readRecord(record).includes('ARGV git-hook pre-commit\n'));
});

test('real git (A3): no node on PATH and none from the login shell: a feature commit and push pass with the shim line; a mainline commit, push and move refuse', async () => {
  const { writeStubs } = await load();
  const { writeShim } = await import(pathToFileURL(SHIM_MJS).href);
  const top = tmpDir('gone-repo');
  const home = tmpDir('gone-home');
  const harnessHome = path.join(home, 'hh');
  // no node on PATH, and a login shell that prints none: the shim's lookup (DEC-75) finds none, the 127 path
  const shell = path.join(tmpDir('gone-shell'), 'login-shell');
  put(shell, '#!/bin/sh\nexit 0\n', 0o755);
  const env = baseEnv(home, harnessHome, { PATH: noNodePath(['sh', 'git', 'env', 'sed', 'tr', 'cat', 'mktemp', 'rm']), SHELL: shell });
  const none = await run('/bin/sh', ['-c', 'command -v node'], { env });
  assert.notStrictEqual(none.status, 0, `node is on the test PATH: ${none.stdout}`);
  writeShim({ harnessHome });
  put(path.join(harnessHome, 'runtime', 'current', 'runtime', 'harness.mjs'), '// no node runs it\n');
  const origin = path.join(tmpDir('gone-origin'), 'origin.git');
  await gitOk(path.dirname(origin), ['init', '-q', '--bare', '-b', 'main', origin], env);
  await gitOk(top, ['init', '-q', '-b', 'main'], env);
  put(path.join(top, '.agents', 'harness.json'), `${JSON.stringify({ schema: 1, mainline: 'main' }, null, 2)}\n`);
  put(path.join(top, 'a.txt'), 'a\n');
  await gitOk(top, ['add', '-A'], env);
  await gitOk(top, ['commit', '-q', '-m', 'init'], env); // before the hooks
  await gitOk(top, ['remote', 'add', 'origin', origin], env);
  await gitOk(top, ['push', '-q', 'origin', 'main'], env);
  await writeStubs({ top });
  await gitOk(top, ['config', 'core.hooksPath', '.githooks'], env);
  const gone = `harness: no node on PATH or from the login shell ${shell}; install node 18 or later\n`;

  await gitOk(top, ['checkout', '-q', '-b', 'feature'], env);
  put(path.join(top, 'b.txt'), 'b\n');
  await gitOk(top, ['add', 'b.txt'], env);
  const c = await git(top, ['commit', '-q', '-m', 'feature work'], env);
  assert.strictEqual(c.status, 0, c.stderr);
  assert.ok(c.stderr.includes(gone), c.stderr);
  const p = await git(top, ['push', '-q', 'origin', 'feature'], env);
  assert.strictEqual(p.status, 0, p.stderr);
  assert.ok(p.stderr.includes(gone), p.stderr);

  const main = (await gitOk(top, ['rev-parse', 'main'], env)).trim();
  const pm = await git(top, ['push', '-q', 'origin', 'feature:main'], env);
  assert.strictEqual(pm.status, 1, pm.stderr);
  assert.ok(pm.stderr.includes(`${MESSAGE}\n`), pm.stderr);
  assert.strictEqual((await gitOk(origin, ['rev-parse', 'main'], env)).trim(), main, "origin's main did not move");

  const u = await git(top, ['update-ref', 'refs/heads/main', 'feature'], env);
  assert.notStrictEqual(u.status, 0, 'the mainline moved with the node gone');
  assert.ok(u.stderr.includes(`${MESSAGE}\n`), u.stderr);
  assert.strictEqual((await gitOk(top, ['rev-parse', 'main'], env)).trim(), main, 'main did not move');

  await gitOk(top, ['checkout', '-q', 'main'], env);
  put(path.join(top, 'c.txt'), 'c\n');
  await gitOk(top, ['add', 'c.txt'], env);
  const m = await git(top, ['commit', '-q', '-m', 'on main'], env);
  assert.strictEqual(m.status, 1, m.stderr);
  assert.ok(m.stderr.includes(`${gone}${MESSAGE}\n`), m.stderr);
  assert.strictEqual((await gitOk(top, ['rev-parse', 'HEAD'], env)).trim(), main, 'main did not move');
});

test('real git (A5): with no .agents/harness.json the commit and push stubs exit 0 and never run the shim', async () => {
  const { writeStubs } = await load();
  const top = tmpDir('nohj-repo');
  const home = tmpDir('nohj-home');
  const harnessHome = path.join(home, 'hh');
  const env = baseEnv(home, harnessHome);
  await gitOk(top, ['init', '-q', '-b', 'main'], env);
  put(path.join(top, 'a.txt'), 'a\n');
  await gitOk(top, ['add', 'a.txt'], env);
  await gitOk(top, ['commit', '-q', '-m', 'init'], env); // before the hooks
  await writeStubs({ top });
  await gitOk(top, ['config', 'core.hooksPath', '.githooks'], env);
  const record = fakeShim(harnessHome);

  put(path.join(top, 'b.txt'), 'b\n');
  await gitOk(top, ['add', 'b.txt'], env);
  const c = await git(top, ['commit', '-q', '-m', 'on main'], env);
  assert.strictEqual(c.status, 0, c.stderr);
  const rec = readRecord(record) || '';
  assert.ok(!rec.includes('ARGV git-hook pre-commit'), `the pre-commit stub ran the shim:\n${rec}`);

  fs.rmSync(record, { force: true });
  const ctx = { top, env };
  let r = await stub(ctx, 'pre-merge-commit', [], { extra: { FAKE_RC: '1' } });
  assert.strictEqual(r.status, 0, r.stderr);
  r = await stub(ctx, 'pre-push', ['origin', 'u'], { input: `refs/heads/main ${SHA} refs/heads/main ${ZERO}\n`, extra: { FAKE_RC: '1' } });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(readRecord(record), null, 'pre-merge-commit or pre-push ran the shim');
});

test('r1b: harness.json in HEAD but not in the working tree: pre-commit and pre-merge-commit run the shim; in neither they pass with no shim run', async () => {
  const ctx = await stubRepo('r1b', { branch: 'trunk', harnessJson: '{"mainline":"trunk"}\n' });
  await gitOk(ctx.top, ['add', '.agents/harness.json'], ctx.env);
  await gitOk(ctx.top, ['commit', '-q', '-m', 'init'], ctx.env);
  fs.rmSync(path.join(ctx.top, '.agents', 'harness.json'));
  const record = fakeShim(ctx.harnessHome);
  for (const name of ['pre-commit', 'pre-merge-commit']) {
    const r = await stub(ctx, name, [], { extra: { FAKE_RC: '6' } });
    assert.strictEqual(r.status, 6, `${name}: ${r.stderr}`);
    assert.ok((readRecord(record) || '').startsWith(`ARGV git-hook ${name}\n`), `${name} did not run the shim: ${readRecord(record)}`);
    fs.rmSync(record);
  }
  // in neither the working tree nor HEAD
  await gitOk(ctx.top, ['rm', '-q', '--cached', '.agents/harness.json'], ctx.env);
  await gitOk(ctx.top, ['commit', '-q', '-m', 'drop harness.json'], ctx.env);
  for (const name of ['pre-commit', 'pre-merge-commit']) {
    const r = await stub(ctx, name, [], { extra: { FAKE_RC: '6' } });
    assert.strictEqual(r.status, 0, `${name}: ${r.stderr}`);
    assert.strictEqual(readRecord(record), null, `${name} ran the shim`);
  }
});

test('r1c (DEC-58): harness.json only in refs/heads/<baked mainline>: the stubs run the shim, which sees HARNESS_STUB_MAINLINE as the baked name even when the caller exported another', async () => {
  const ctx = await stubRepo('r1c', { branch: 'trunk', harnessJson: '{"mainline":"trunk"}\n' });
  await gitOk(ctx.top, ['add', '.agents/harness.json'], ctx.env);
  await gitOk(ctx.top, ['commit', '-q', '-m', 'init'], ctx.env);
  // a feature whose HEAD and working tree both lack the file; refs/heads/trunk still has it
  await gitOk(ctx.top, ['switch', '-q', '-c', 'feature'], ctx.env);
  await gitOk(ctx.top, ['rm', '-q', '.agents/harness.json'], ctx.env);
  await gitOk(ctx.top, ['commit', '-q', '-m', 'drop harness.json'], ctx.env);
  assert.ok(!fs.existsSync(path.join(ctx.top, '.agents', 'harness.json')), 'not in the working tree');
  // a shim that records the HARNESS_STUB_MAINLINE it sees
  const record = path.join(ctx.harnessHome, 'record');
  put(path.join(ctx.harnessHome, 'runtime', 'current', 'runtime', 'harness.mjs'), '// never run\n');
  put(path.join(ctx.harnessHome, 'bin', 'harness'), [
    '#!/bin/sh',
    `printf '%s %s\\n' "$2" "\${HARNESS_STUB_MAINLINE-unset}" >>'${record}'`,
    'cat >/dev/null',
    'exit 0',
    '',
  ].join('\n'), 0o755);
  const extra = { HARNESS_STUB_MAINLINE: 'other' };
  for (const name of ['pre-commit', 'pre-merge-commit']) {
    const r = await stub(ctx, name, [], { extra });
    assert.strictEqual(r.status, 0, `${name}: ${r.stderr}`);
  }
  let r = await stub(ctx, 'pre-push', ['origin', 'u'], { input: `refs/heads/feature ${SHA} refs/heads/feature ${ZERO}\n`, extra });
  assert.strictEqual(r.status, 0, r.stderr);
  r = await stub(ctx, 'reference-transaction', ['prepared'], { input: `${ZERO} ${SHA} refs/heads/trunk\n`, extra });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(readRecord(record), 'pre-commit trunk\npre-merge-commit trunk\npre-push trunk\nreference-transaction trunk\n');
});

// ---- L1 and DEC-62: a carried owner hook runs whenever git runs its stub ------------------------------

const MISSING = (name) => `harness runtime missing: ran .githooks/${name}.local only; run harness install\n`;
const count = (hay, needle) => hay.split(needle).length - 1;

/** An owner hook as migrate carries it: .githooks/<name>.local, 0755, records argv and stdin, exits $LOCAL_RC. */
function localHook(top, name, rec) {
  put(path.join(top, '.githooks', `${name}.local`), [
    '#!/bin/sh',
    `{ printf 'ARGV %s\\n' "$*"; echo STDIN; cat; echo END; } >>'${rec}'`,
    'exit "${LOCAL_RC:-0}"',
    '',
  ].join('\n'), 0o755);
}

/** A repository on main with harness.json committed and pushed to a local bare origin, and the stubs written. */
async function guardedRepo(tag) {
  const { writeStubs } = await load();
  const top = tmpDir(`${tag}-repo`);
  const home = tmpDir(`${tag}-home`);
  const harnessHome = path.join(home, 'hh');
  const env = baseEnv(home, harnessHome);
  const origin = path.join(tmpDir(`${tag}-origin`), 'origin.git');
  await gitOk(path.dirname(origin), ['init', '-q', '--bare', '-b', 'main', origin], env);
  await gitOk(top, ['init', '-q', '-b', 'main'], env);
  put(path.join(top, '.agents', 'harness.json'), `${JSON.stringify({ schema: 1, mainline: 'main' }, null, 2)}\n`);
  put(path.join(top, 'a.txt'), 'a\n');
  await gitOk(top, ['add', 'a.txt', '.agents/harness.json'], env);
  await gitOk(top, ['commit', '-q', '-m', 'init'], env); // before the hooks
  await gitOk(top, ['remote', 'add', 'origin', origin], env);
  await gitOk(top, ['push', '-q', 'origin', 'main'], env);
  await writeStubs({ top });
  return { top, home, harnessHome, env, origin };
}

const pushLine = (ref, sha) => `refs/heads/${ref} ${sha} refs/heads/${ref} ${ZERO}\n`;

test('L1: no harness.json in the working tree, HEAD or main: a push still runs the carried pre-push.local with the remote args and the refs', async () => {
  const ctx = await guardedRepo('l1');
  const { top, env, origin } = ctx;
  await gitOk(top, ['rm', '-q', '.agents/harness.json'], env);
  await gitOk(top, ['commit', '-q', '-m', 'drop harness.json'], env); // a committed deletion on main
  await gitOk(top, ['config', 'core.hooksPath', '.githooks'], env);
  const shimRecord = fakeShim(ctx.harnessHome);
  const rec = path.join(ctx.home, 'local-record');
  localHook(top, 'pre-push', rec);
  await gitOk(top, ['checkout', '-q', '-b', 'feature'], env);
  put(path.join(top, 'b.txt'), 'b\n');
  await gitOk(top, ['add', 'b.txt'], env);
  await gitOk(top, ['commit', '-q', '-m', 'feature work'], env);
  await gitOk(top, ['branch', 'side'], env);
  const sha = (await gitOk(top, ['rev-parse', 'feature'], env)).trim();

  const p = await git(top, ['push', '-q', 'origin', 'feature', 'side'], env);
  assert.strictEqual(p.status, 0, p.stderr);
  assert.strictEqual(readRecord(rec), `ARGV origin ${origin}\nSTDIN\n${pushLine('feature', sha)}${pushLine('side', sha)}END\n`);
  assert.ok(!p.stderr.includes('harness runtime missing'), `the L1 path prints no line: ${p.stderr}`);
  assert.strictEqual(readRecord(shimRecord), null, 'no shim run with no harness.json');

  fs.rmSync(rec);
  await gitOk(top, ['branch', 'other'], env);
  const f = await git(top, ['push', '-q', 'origin', 'other'], { ...env, LOCAL_RC: '3' });
  assert.notStrictEqual(f.status, 0, 'the push passed with the owner hook exiting 3');
  assert.ok((readRecord(rec) || '').startsWith(`ARGV origin ${origin}\n`), readRecord(rec));
  const r = await git(origin, ['rev-parse', '-q', '--verify', 'refs/heads/other'], env);
  assert.notStrictEqual(r.status, 0, 'origin got the refused branch');
});

/** DEC-62 under real git with the runtime missing: state 'absent' (no shim) or '127' (a shim exiting 127, the runtime file present). */
async function runtimeMissing(state) {
  const ctx = await guardedRepo(`dec62-${state}`);
  const { top, origin } = ctx;
  const env = { ...ctx.env };
  if (state === '127') {
    fakeShim(ctx.harnessHome);
    env.FAKE_RC = '127';
  }
  const owner = { ...env, HARNESS_LANDING: 'owner' };
  await gitOk(top, ['config', 'core.hooksPath', '.githooks'], env);
  const rec = Object.fromEntries(['pre-commit', 'pre-merge-commit', 'pre-push'].map((n) => [n, path.join(ctx.home, `${n}.record`)]));
  for (const [n, file] of Object.entries(rec)) localHook(top, n, file);
  const clear = () => { for (const f of Object.values(rec)) fs.rmSync(f, { force: true }); };
  const head = async (ref = 'HEAD') => (await gitOk(top, ['rev-parse', ref], env)).trim();
  const commit = async (file, e = env) => {
    put(path.join(top, file), `${file}\n`);
    await gitOk(top, ['add', file], env);
    return git(top, ['commit', '-q', '-m', file], e);
  };

  // pre-commit, feature: the .local runs once, after the line; its 3 fails the commit
  await gitOk(top, ['checkout', '-q', '-b', 'feature'], env);
  let r = await commit('b.txt');
  assert.strictEqual(r.status, 0, `${state}: ${r.stderr}`);
  assert.strictEqual(readRecord(rec['pre-commit']), 'ARGV \nSTDIN\nEND\n', state);
  assert.strictEqual(count(r.stderr, MISSING('pre-commit')), 1, `${state}: ${r.stderr}`);
  let before = await head();
  r = await commit('c.txt', { ...env, LOCAL_RC: '3' });
  assert.notStrictEqual(r.status, 0, `${state}: the commit passed with the .local exiting 3`);
  assert.strictEqual(await head(), before, state);
  await gitOk(top, ['commit', '-q', '-m', 'c.txt'], env);

  // pre-merge-commit, feature: a --no-ff merge of side
  await gitOk(top, ['checkout', '-q', '-b', 'side'], env);
  await commit('d.txt');
  await gitOk(top, ['checkout', '-q', 'feature'], env);
  clear();
  before = await head();
  r = await git(top, ['merge', '--no-ff', '-q', '-m', 'merge side', 'side'], { ...env, LOCAL_RC: '3' });
  assert.notStrictEqual(r.status, 0, `${state}: the merge passed with the .local exiting 3`);
  assert.strictEqual(await head(), before, state);
  await gitOk(top, ['merge', '--abort'], env);
  clear();
  r = await git(top, ['merge', '--no-ff', '-q', '-m', 'merge side', 'side'], env);
  assert.strictEqual(r.status, 0, `${state}: ${r.stderr}`);
  assert.strictEqual(readRecord(rec['pre-merge-commit']), 'ARGV \nSTDIN\nEND\n', state);
  assert.strictEqual(readRecord(rec['pre-commit']), null, `${state}: a merge runs no pre-commit`);
  assert.strictEqual(count(r.stderr, MISSING('pre-merge-commit')), 1, `${state}: ${r.stderr}`);

  // pre-push, feature: the remote name and URL, and the ref lines byte-exact
  const fsha = await head('feature');
  const ssha = await head('side');
  r = await git(top, ['push', '-q', 'origin', 'feature', 'side'], { ...env, LOCAL_RC: '3' });
  assert.notStrictEqual(r.status, 0, `${state}: the push passed with the .local exiting 3`);
  assert.notStrictEqual((await git(origin, ['rev-parse', '-q', '--verify', 'refs/heads/feature'], env)).status, 0, state);
  clear();
  r = await git(top, ['push', '-q', 'origin', 'feature', 'side'], env);
  assert.strictEqual(r.status, 0, `${state}: ${r.stderr}`);
  assert.strictEqual(readRecord(rec['pre-push']), `ARGV origin ${origin}\nSTDIN\n${pushLine('feature', fsha)}${pushLine('side', ssha)}END\n`, state);
  assert.strictEqual(count(r.stderr, MISSING('pre-push')), 1, `${state}: ${r.stderr}`);

  // the mainline: refused with the install line, and no .local runs
  await gitOk(top, ['checkout', '-q', 'main'], env);
  clear();
  const mainSha = await head('main');
  r = await commit('e.txt');
  assert.strictEqual(r.status, 1, `${state}: ${r.stderr}`);
  assert.ok(r.stderr.includes(`${MESSAGE}\n`), r.stderr);
  await gitOk(top, ['reset', '-q', '--hard'], owner);
  r = await git(top, ['merge', '--no-ff', '-q', '-m', 'merge feature', 'feature'], env);
  assert.notStrictEqual(r.status, 0, `${state}: a mainline merge passed`);
  assert.ok(r.stderr.includes(`${MESSAGE}\n`), r.stderr);
  await gitOk(top, ['merge', '--abort'], owner);
  r = await git(top, ['push', '-q', 'origin', 'feature:main'], env);
  assert.strictEqual(r.status, 1, `${state}: ${r.stderr}`);
  assert.ok(r.stderr.includes(`${MESSAGE}\n`), r.stderr);
  for (const [n, f] of Object.entries(rec)) assert.strictEqual(readRecord(f), null, `${state}: the mainline ran ${n}.local`);
  assert.strictEqual(await head('main'), mainSha, state);
  assert.strictEqual((await gitOk(origin, ['rev-parse', 'main'], env)).trim(), mainSha, state);

  // HARNESS_LANDING=owner on the mainline: the refusal is skipped and the .local runs
  r = await commit('e.txt', owner);
  assert.strictEqual(r.status, 0, `${state}: ${r.stderr}`);
  assert.strictEqual(readRecord(rec['pre-commit']), 'ARGV \nSTDIN\nEND\n', state);
  assert.strictEqual(count(r.stderr, MISSING('pre-commit')), 1, `${state}: ${r.stderr}`);
  r = await git(top, ['merge', '--no-ff', '-q', '-m', 'merge feature', 'feature'], owner);
  assert.strictEqual(r.status, 0, `${state}: ${r.stderr}`);
  assert.strictEqual(readRecord(rec['pre-merge-commit']), 'ARGV \nSTDIN\nEND\n', state);
  const msha = await head('main');
  r = await git(top, ['push', '-q', 'origin', 'main'], owner);
  assert.strictEqual(r.status, 0, `${state}: ${r.stderr}`);
  assert.strictEqual(readRecord(rec['pre-push']), `ARGV origin ${origin}\nSTDIN\nrefs/heads/main ${msha} refs/heads/main ${mainSha}\nEND\n`, state);

  // no .local: the pass is as before, exit 0 and no line
  for (const n of Object.keys(rec)) fs.rmSync(path.join(top, '.githooks', `${n}.local`));
  clear();
  await gitOk(top, ['checkout', '-q', 'feature'], env);
  const c = await commit('f.txt');
  assert.strictEqual(c.status, 0, `${state}: ${c.stderr}`);
  await gitOk(top, ['checkout', '-q', 'side'], env);
  await commit('g.txt');
  await gitOk(top, ['checkout', '-q', 'feature'], env);
  const m = await git(top, ['merge', '--no-ff', '-q', '-m', 'merge side again', 'side'], env);
  assert.strictEqual(m.status, 0, `${state}: ${m.stderr}`);
  const p = await git(top, ['push', '-q', 'origin', 'feature'], env);
  assert.strictEqual(p.status, 0, `${state}: ${p.stderr}`);
  for (const x of [c, m, p]) assert.ok(!x.stderr.includes('harness runtime missing'), `${state}: ${x.stderr}`);
  for (const f of Object.values(rec)) assert.strictEqual(readRecord(f), null, state);
}

test('DEC-62 real git, no shim: a feature commit, merge and push run the .local after one line; the mainline refuses; the owner runs it; no .local passes silently', async () => {
  await runtimeMissing('absent');
});

test('DEC-62 real git, a shim exiting 127 with the runtime file present: the same as no shim', async () => {
  await runtimeMissing('127');
});

test('DEC-62: a working shim exiting 0 or 5 is the stub code, and the stub never runs the .local', async () => {
  const ctx = await stubRepo('dec62-shim', { harnessJson: '{"mainline":"trunk"}' });
  const record = fakeShim(ctx.harnessHome);
  const input = pushLine('feature', SHA);
  for (const name of ['pre-commit', 'pre-merge-commit', 'pre-push']) {
    const rec = path.join(ctx.home, `${name}.record`);
    localHook(ctx.top, name, rec);
    const push = name === 'pre-push';
    for (const rc of ['0', '5']) {
      const r = await stub(ctx, name, push ? ['origin', 'u'] : [], { input: push ? input : '', extra: { FAKE_RC: rc } });
      assert.strictEqual(String(r.status), rc, `${name} ${rc}: ${r.stderr}`);
      assert.strictEqual(r.stderr, '', `${name} ${rc}`);
      assert.strictEqual(readRecord(rec), null, `${name} ${rc}: the stub ran the .local`);
    }
    const one = `ARGV git-hook ${name}${push ? ' origin u' : ''}\nSTDIN\n${push ? input : ''}ENV\nEND\n`;
    assert.strictEqual(readRecord(record), one + one, name);
    fs.rmSync(record);
  }
});
