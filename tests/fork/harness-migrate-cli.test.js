/**
 * Tests for `harness migrate --dry-run|--apply|--check [--json]` (skills/harness-bootstrap/runtime/commands/
 * migrate.mjs and runtime/migrate/run.mjs, contract C6): the usage, the BLOCKED lines before any plan, the dry
 * run that writes nothing, its JSON form, an apply with the real stubs and the runtime's own checks, the
 * nothing-to-do apply that refreshes stale stubs, --accept, and --check delegating to check.mjs. Every case runs
 * `node runtime/harness.mjs migrate` as a child in its own process group, on a temp HOME and HARNESS_HOME, in a
 * synthetic repository under os.tmpdir().
 */

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, '..', '..');
const SKILL = path.join(ROOT, 'skills', 'harness-bootstrap');
const RUNTIME = path.join(SKILL, 'runtime');
const HARNESS = path.join(RUNTIME, 'harness.mjs');
const load = (rel) => import(pathToFileURL(path.join(SKILL, rel)).href);
// each apply check and the runtime command it runs; a command file still NOT BUILT here gives the not-built SKIP
const CHECK_COMMANDS = [['replay', 'replay'], ['matrix', 'guard'], ['tests', 'tests']];
const notBuilt = (command) => fs.readFileSync(path.join(RUNTIME, 'commands', `${command}.mjs`), 'utf8').includes('NOT BUILT');

// git reads no user or system config, and finds no repository above a temp dir.
const TMP = fs.realpathSync(os.tmpdir());
process.env.GIT_CONFIG_GLOBAL = '/dev/null';
process.env.GIT_CONFIG_NOSYSTEM = '1';
process.env.GIT_CEILING_DIRECTORIES = TMP;
for (const k of Object.keys(process.env)) {
  if (/^GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|PREFIX|OBJECT_DIRECTORY)$/.test(k)) delete process.env[k];
}
// A guard: anything that falls back to the process home lands in a temp dir, never the real one.
process.env.HOME = fs.realpathSync(fs.mkdtempSync(path.join(TMP, 'harness-migrate-cli-guard-')));

const made = [process.env.HOME];
process.on('exit', () => {
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});

function tmpDir(tag) {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(TMP, `harness-migrate-cli-${tag}-`)));
  made.push(d);
  return d;
}

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    console.log(`  ✓ ${name}`);
    passed += 1;
  } catch (error) {
    console.log(`  ✗ ${name}`);
    console.log(`    Error: ${error.message}`);
    failed += 1;
  }
}

function put(top, rel, text, mode) {
  const file = path.join(top, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof text === 'string' ? text : `${JSON.stringify(text, null, 2)}\n`);
  if (mode) fs.chmodSync(file, mode);
}

const lines = (...ls) => `${ls.join('\n')}\n`;
const read = (top, rel) => fs.readFileSync(path.join(top, rel), 'utf8');
const exists = (top, rel) => fs.existsSync(path.join(top, rel));
const linesOf = (text) => String(text).split('\n').filter(Boolean);
const last = (text) => { const l = linesOf(text); return l[l.length - 1]; };

function git(cwd, args, env = process.env) {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout: 30000, env });
  assert.strictEqual(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}
const commit = (top, msg, env = process.env) => {
  git(top, ['add', '-A'], env);
  git(top, ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-q', '-m', msg], env);
};

/** Every file under dir with its mode and content hash; `.git` left out. */
function walk(dir) {
  const out = {};
  if (!fs.existsSync(dir)) return out;
  const visit = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const abs = path.join(d, e.name);
      const rel = path.relative(dir, abs);
      if (rel === '.git') continue;
      const st = fs.lstatSync(abs);
      if (e.isDirectory()) visit(abs);
      else {
        const hash = e.isFile() ? crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex') : fs.readlinkSync(abs);
        out[rel] = `${(st.mode & 0o7777).toString(8)} ${hash}`;
      }
    }
  };
  visit(dir);
  return out;
}

/** The env of every spawn: temp HOME and HARNESS_HOME, no NODE_* or other GIT_*, git hermetic, hooks allowlist off. */
function cliEnv(home, harnessHome) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (k.startsWith('NODE_') || k.startsWith('GIT_') || k.startsWith('HARNESS_')) continue;
    if (['CLAUDE_CONFIG_DIR', 'CODEX_HOME'].includes(k)) continue;
    env[k] = v;
  }
  Object.assign(env, {
    HOME: home,
    HARNESS_HOME: harnessHome,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CEILING_DIRECTORIES: TMP,
    ECC_HOOK_ALLOWLIST: 'off',
  });
  return env;
}

/** Run a command in its own process group; the group is killed on timeout and when it ends. */
function run(cmd, args, { cwd, env, timeoutMs = 120000 } = {}) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const killGroup = () => {
      try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ }
    };
    const timer = setTimeout(killGroup, timeoutMs);
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr += c; });
    child.on('error', (err) => { clearTimeout(timer); killGroup(); resolve({ status: -1, stdout, stderr: String(err) }); });
    child.on('close', (status, signal) => { clearTimeout(timer); killGroup(); resolve({ status, signal, stdout, stderr }); });
  });
}

/** A temp HOME with HARNESS_HOME under it; host.json written when `host` is set. */
async function makeHome(tag, { host = true } = {}) {
  const home = tmpDir(`${tag}-home`);
  const hh = path.join(home, '.agents', 'harness');
  if (host) {
    // writeHost validates models, so a first write needs them: the skill's own defaults
    const { writeHost, defaultModels } = await load('runtime/install/hostfile.mjs');
    writeHost(hh, { host: 'mac', models: defaultModels(SKILL) });
  }
  return { home, hh };
}

const migrate = (H, cwd, args) => run(process.execPath, [HARNESS, 'migrate', ...args], { cwd, env: cliEnv(H.home, H.hh) });

/**
 * A small committed install in <tmp>/shop: a copied unit-step-core whose [B] block binds STEPS_DIR away from the
 * default (or `steps` as the raw JS expression), a copied run-counted with no [B], an AGENTS.md merge block, a
 * .gitignore and a package.json. Synthetic texts, so the templates read as unknown versions (a DIFF line only).
 */
function buildInstall(tag, { steps = "'ledger/steps'" } = {}) {
  const top = path.join(tmpDir(`${tag}-repo`), 'shop');
  fs.mkdirSync(top);
  git(top, ['init', '-q', '-b', 'main']);
  put(top, '.agents/harness-manifest.json', {
    schema: 1,
    skillVersion: 12,
    entries: [
      { path: 'AGENTS.md', block: 'merge', kind: 'reviewed' },
      { path: 'scripts/run-counted.mjs', kind: 'generated', template: 'templates/scripts/run-counted.mjs' },
      { path: 'scripts/lib/unit-step-core.mjs', kind: 'generated', template: 'templates/scripts/lib/unit-step-core.mjs' },
    ],
  });
  put(top, 'scripts/run-counted.mjs', lines('// the copied counted runner', 'process.exit(0);'), 0o755);
  put(top, 'scripts/lib/unit-step-core.mjs', lines(
    '// the copied unit step core',
    '// ---- [B] project bindings',
    `export const STEPS_DIR = ${steps};`,
    '// ---- end [B]',
    'export const x = 1;',
  ));
  put(top, 'scripts/build.sh', lines('#!/bin/sh', 'echo build'), 0o755);
  put(top, '.gitignore', lines('node_modules/'));
  put(top, 'AGENTS.md', lines('# shop', '', '<!-- harness:begin merge -->', 'Push deploys: no', '<!-- harness:end merge -->'));
  put(top, 'package.json', { name: 'shop', private: true });
  commit(top, 'install');
  return top;
}

async function main() {
  const { validateBindings } = await load('templates/scripts/lib/bindings.mjs');
  const { stubsState } = await load('runtime/stubs/index.mjs');
  const allOk = (state) => Object.values(state).every((s) => s === 'ok') && Object.keys(state).length === 4;

  console.log('\nharness migrate: the CLI');

  await test('usage: no mode, two modes, an unknown flag, --accept with no value or given twice -> exit 2, usage on stderr', async () => {
    const H = await makeHome('usage', { host: false });
    const cwd = tmpDir('usage-cwd');
    for (const args of [
      [], ['--json'], ['--dry-run', '--apply'], ['--check', '--dry-run', '--apply'], ['--dry-run', '--bogus'], ['--dry-run', '--accept'], ['--dry-run', 'extra'],
      ['--dry-run', '--accept', 'a.json', '--accept', 'b.json'], ['--dry-run', '--accept=a.json', '--accept', 'a.json'],
    ]) {
      const r = await migrate(H, cwd, args);
      assert.strictEqual(r.status, 2, `${args.join(' ')}: exit ${r.status}\n${r.stdout}${r.stderr}`);
      assert.strictEqual(r.stdout, '', args.join(' '));
      assert.ok(r.stderr.startsWith('harness migrate: '), r.stderr);
      assert.ok(r.stderr.includes('\nusage: harness migrate --dry-run|--apply|--check'), r.stderr);
    }
    const help = await migrate(H, cwd, ['--help']);
    assert.strictEqual(help.status, 0, help.stderr);
    assert.ok(help.stdout.startsWith('usage: harness migrate'), help.stdout);
    assert.deepStrictEqual(fs.readdirSync(cwd), []);
    assert.ok(!fs.existsSync(H.hh), 'a usage error wrote under HARNESS_HOME');
  });

  await test('--accept that is not a regular file (the old key form, a directory, a missing path) -> exit 2 in every mode, before anything runs', async () => {
    const H = await makeHome('accept-nofile', { host: false });
    const cwd = tmpDir('accept-nofile-cwd');
    fs.mkdirSync(path.join(cwd, 'adir'));
    for (const mode of ['--dry-run', '--apply', '--check']) {
      for (const [args, value] of [
        [['--accept', 'session-resume.REGISTRY'], 'session-resume.REGISTRY'],
        [['--accept=adir'], 'adir'],
        [['--accept', 'gone/accept.json'], 'gone/accept.json'],
      ]) {
        const r = await migrate(H, cwd, [mode, ...args]);
        assert.strictEqual(r.status, 2, `${mode} ${args.join(' ')}: exit ${r.status}\n${r.stdout}${r.stderr}`);
        assert.strictEqual(r.stdout, '', `${mode} ${args.join(' ')}`);
        assert.strictEqual(r.stderr, `harness migrate: --accept ${value}: not a file\n`, `${mode} ${args.join(' ')}`);
      }
    }
    assert.deepStrictEqual(fs.readdirSync(cwd), ['adir']);
    assert.ok(!fs.existsSync(H.hh), 'an --accept error wrote under HARNESS_HOME');
  });

  await test('P3: an argv value with a line break reaches stderr as its escape: not a file, ambiguous, unknown flag -> exit 2 in every mode', async () => {
    const H = await makeHome('argv-breaks', { host: false });
    const cwd = tmpDir('argv-breaks-cwd');
    const BS = String.fromCharCode(92);
    const ch = (code) => String.fromCharCode(code);
    const raw = [0x0d, 0x2028, 0x2029, 0x85].map(ch);
    const usageLine = '\nusage: harness migrate --dry-run|--apply|--check [--json] [--accept <file>]\n';
    for (const mode of ['--dry-run', '--apply', '--check']) {
      const nofile = await migrate(H, cwd, [mode, '--accept', `absent${ch(0x0d)}file.json`]);
      const ambiguous = await migrate(H, cwd, [mode, '--accept', `-absent${ch(0x2028)}file.json`]);
      const unknown = await migrate(H, cwd, [mode, `--absent${ch(0x85)}flag`]);
      for (const [what, r] of [['not a file', nofile], ['ambiguous', ambiguous], ['unknown', unknown]]) {
        assert.strictEqual(r.status, 2, `${mode} ${what}: exit ${r.status}\n${r.stdout}${r.stderr}`);
        assert.strictEqual(r.stdout, '', `${mode} ${what}`);
        for (const l of r.stderr.split('\n')) assert.ok(!raw.some((c) => l.includes(c)), `${mode} ${what}: a raw break in ${JSON.stringify(l)}`);
      }
      assert.strictEqual(nofile.stderr, `harness migrate: --accept absent${BS}rfile.json: not a file\n`, mode);
      assert.ok(ambiguous.stderr.split('\n')[0].includes(`-absent${BS}u2028file.json`), `${mode}: ${JSON.stringify(ambiguous.stderr)}`);
      assert.ok(unknown.stderr.split('\n')[0].includes(`--absent${BS}u0085flag`), `${mode}: ${JSON.stringify(unknown.stderr)}`);
      assert.ok(unknown.stderr.endsWith(usageLine), `${mode}: ${JSON.stringify(unknown.stderr)}`);
    }
    assert.deepStrictEqual(fs.readdirSync(cwd), []);
    assert.ok(!fs.existsSync(H.hh), 'an argv error wrote under HARNESS_HOME');
  });

  await test('--accept <file> at --dry-run and --check: one more line before the last, MIGRATE accept SKIP replay runs only at --apply, the same exit', async () => {
    const H6 = await makeHome('accept-dry');
    const t = buildInstall('accept-dry');
    const file = path.join(tmpDir('accept-dry-file'), 'accept.json');
    put(path.dirname(file), 'accept.json', { schema: 1, release: 'v12', core: 'a'.repeat(64), diffs: [], why: 'reviewed' });
    const skip = 'MIGRATE accept SKIP replay runs only at --apply';
    for (const mode of ['--dry-run', '--check']) {
      const plain = await migrate(H6, t, [mode]);
      const withFile = await migrate(H6, t, [mode, '--accept', file]);
      const want = linesOf(plain.stdout);
      assert.strictEqual(withFile.status, plain.status, `${mode}: ${withFile.stdout}${withFile.stderr}`);
      assert.deepStrictEqual(linesOf(withFile.stdout), [...want.slice(0, -1), skip, ...want.slice(-1)], mode);
    }
    // a blocked dry run too: the line goes before the BLOCKED line
    const H7 = await makeHome('accept-dry-blocked');
    const b = buildInstall('accept-dry-blocked', { steps: 'process.cwd()' });
    const plain = await migrate(H7, b, ['--dry-run']);
    const withFile = await migrate(H7, b, ['--dry-run', `--accept=${file}`]);
    assert.deepStrictEqual([plain.status, withFile.status], [1, 1], withFile.stdout);
    const want = linesOf(plain.stdout);
    assert.deepStrictEqual(linesOf(withFile.stdout), [...want.slice(0, -1), skip, ...want.slice(-1)]);
  });

  await test('--accept=<file> relative to a subdirectory reaches the apply as an absolute path: replay reads it (not in force here), nothing copied', async () => {
    const H8 = await makeHome('accept-abs');
    const t = buildInstall('accept-abs');
    put(t, 'sub/accept.json', { schema: 1, release: 'v12', core: 'a'.repeat(64), diffs: [], why: 'reviewed' });
    const r = await run(process.execPath, [HARNESS, 'migrate', '--apply', '--accept=accept.json'], { cwd: path.join(t, 'sub'), env: cliEnv(H8.home, H8.hh) });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    const out = linesOf(r.stdout);
    assert.strictEqual(out[out.length - 1], 'MIGRATE READY', r.stdout);
    // a relative path would reach replay (run at the repository top) as <top>/accept.json: unreadable
    if (!notBuilt('replay')) assert.ok(out.includes('MIGRATE accept SKIP not in force (core differs from the accepted one)'), r.stdout);
    assert.strictEqual(exists(t, '.agents/harness/migrate-accept.json'), false);
  });

  await test('outside a git repository: MIGRATE BLOCKED not inside a git repository, exit 1', async () => {
    const H = await makeHome('nogit');
    const cwd = tmpDir('nogit-cwd');
    for (const mode of ['--dry-run', '--apply', '--check']) {
      const r = await migrate(H, cwd, [mode]);
      assert.strictEqual(r.status, 1, `${mode}: ${r.stdout}${r.stderr}`);
      assert.deepStrictEqual(linesOf(r.stdout), ['MIGRATE BLOCKED not inside a git repository'], mode);
    }
  });

  await test('no host.json: the host BLOCKED line in every mode, exit 1, nothing written', async () => {
    const H = await makeHome('nohost', { host: false });
    const top = buildInstall('nohost');
    const tree = walk(top);
    for (const mode of ['--dry-run', '--apply', '--check']) {
      const r = await migrate(H, top, [mode]);
      assert.strictEqual(r.status, 1, `${mode}: ${r.stdout}${r.stderr}`);
      assert.deepStrictEqual(linesOf(r.stdout), [`MIGRATE BLOCKED no host.json under ${H.hh}: run harness install first`], mode);
    }
    assert.deepStrictEqual(walk(top), tree);
    assert.strictEqual(git(top, ['status', '--porcelain']), '');
    assert.ok(!fs.existsSync(H.hh), 'HARNESS_HOME was created');
  });

  await test('no manifest and no harness.json: MIGRATE BLOCKED no harness install found', async () => {
    const H = await makeHome('none');
    const top = path.join(tmpDir('none-repo'), 'ledger');
    fs.mkdirSync(top);
    git(top, ['init', '-q', '-b', 'main']);
    put(top, 'README.md', lines('# ledger'));
    commit(top, 'init');
    for (const mode of ['--dry-run', '--apply']) {
      const r = await migrate(H, top, [mode]);
      assert.strictEqual(r.status, 1, `${mode}: ${r.stdout}${r.stderr}`);
      assert.deepStrictEqual(linesOf(r.stdout), ['MIGRATE BLOCKED no harness install found'], mode);
    }
    assert.ok(!exists(top, '.githooks'));
  });

  // One install for the dry run, its JSON form, the apply, the second apply, the stub repair and --check.
  const H = await makeHome('main');
  const top = buildInstall('main');
  let dryLines = null;
  // DEC-36: two entries of other repositories, one homed on another host; registering shop never changes them
  const OTHERS = [
    { path: '/srv/ledger', project: 'ledger', home: 'host-b', mode: 'plan' },
    { path: path.join(H.home, 'src', 'notes'), project: 'notes', home: 'mac' },
  ];
  put(H.hh, 'repos.json', { schema: 2, repos: OTHERS });
  const reposOf = (HH) => JSON.parse(fs.readFileSync(path.join(HH.hh, 'repos.json'), 'utf8'));

  await test('--dry-run: ends MIGRATE READY, exit 0, carries the bound STEPS_DIR, says register ADD, writes nothing', async () => {
    const tree = walk(top);
    const homeTree = walk(H.hh);
    const r = await migrate(H, top, ['--dry-run']);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.strictEqual(r.stderr, '');
    dryLines = linesOf(r.stdout);
    assert.strictEqual(dryLines[dryLines.length - 1], 'MIGRATE READY');
    assert.strictEqual(dryLines[dryLines.length - 2], 'MIGRATE register ADD shop', r.stdout);
    assert.ok(dryLines.includes('MIGRATE bindings OK carry unit-step-core.STEPS_DIR -> dirs.steps'), r.stdout);
    assert.ok(dryLines.includes('MIGRATE manifest OK 3 entries skill 12'), r.stdout);
    for (const l of dryLines) assert.match(l, /^MIGRATE \S+ (OK|DIFF|FAIL|SKIP|REWRITE|KEEP|ADD)( |$)|^MIGRATE READY$/, l);
    assert.deepStrictEqual(walk(top), tree);
    assert.strictEqual(git(top, ['status', '--porcelain']), '');
    assert.deepStrictEqual(walk(H.hh), homeTree, 'the dry run wrote under HARNESS_HOME');
  });

  await test('--dry-run --json: one object, mode dry-run, ready true, the text run\'s lines', async () => {
    const r = await migrate(H, top, ['--dry-run', '--json']);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.ok(r.stdout.endsWith('}\n') && linesOf(r.stdout).length === 1, r.stdout);
    const obj = JSON.parse(r.stdout);
    assert.deepStrictEqual(Object.keys(obj), ['mode', 'code', 'ready', 'lines', 'snapshotDir', 'checks']);
    assert.deepStrictEqual(obj.checks, []);
    assert.deepStrictEqual([obj.mode, obj.code, obj.ready, obj.snapshotDir], ['dry-run', 0, true, null]);
    assert.deepStrictEqual(obj.lines, dryLines);
  });

  await test('--apply: exit 0, harness.json valid, manifest gone, real stubs, three checks OK or SKIP, checklist, registered, READY', async () => {
    const r = await migrate(H, top, ['--apply']);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    const out = linesOf(r.stdout);
    assert.strictEqual(out[out.length - 1], 'MIGRATE READY');
    assert.strictEqual(out[out.length - 2], 'MIGRATE register ADD shop', r.stdout);
    assert.deepStrictEqual(out.slice(0, dryLines.length - 2), dryLines.slice(0, -2), 'the plan comes first');
    assert.deepStrictEqual(reposOf(H), { schema: 2, repos: [...OTHERS, { path: top, project: 'shop', home: 'mac' }] });
    const hjText = read(top, '.agents/harness.json');
    const hj = JSON.parse(hjText);
    assert.deepStrictEqual(validateBindings(hj, hjText), []);
    assert.deepStrictEqual(hj, { schema: 1, project: 'shop', home: 'mac', runtime: 'current', dirs: { steps: 'ledger/steps' } });
    assert.strictEqual(exists(top, '.agents/harness-manifest.json'), false);
    assert.strictEqual(exists(top, 'scripts/run-counted.mjs'), false);
    assert.strictEqual(exists(top, 'scripts/lib'), false);
    assert.strictEqual(exists(top, 'scripts/build.sh'), true);
    for (const n of ['pre-commit', 'pre-merge-commit', 'reference-transaction', 'pre-push']) assert.ok(exists(top, `.githooks/${n}`), n);
    assert.ok(allOk(stubsState({ top })), JSON.stringify(stubsState({ top })));
    assert.strictEqual(git(top, ['config', '--get', 'core.hooksPath']).trim(), path.join(fs.realpathSync(top), '.githooks'));
    for (const [name, command] of CHECK_COMMANDS) {
      const line = out.find((l) => l.startsWith(`MIGRATE ${name} `));
      if (notBuilt(command)) assert.strictEqual(line, `MIGRATE ${name} SKIP not built in this runtime`, r.stdout);
      else assert.match(line || '', new RegExp(`^MIGRATE ${name} (OK|SKIP) \\S`), r.stdout);
    }
    assert.ok(out.some((l) => l.startsWith('MIGRATE checklist ')), r.stdout);
    const snap = out.find((l) => l.startsWith('MIGRATE snapshot OK '));
    assert.ok(snap && snap.startsWith(`MIGRATE snapshot OK ${path.join(H.hh, 'migrate', 'shop')}${path.sep}`), snap);
  });

  await test('--apply again: register OK, MIGRATE READY nothing to do, exit 0, tree and repos.json unchanged', async () => {
    const tree = walk(top);
    const status = git(top, ['status', '--porcelain']);
    const repos = read(H.hh, 'repos.json');
    const r = await migrate(H, top, ['--apply']);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.deepStrictEqual(linesOf(r.stdout), ['MIGRATE register OK', 'MIGRATE READY nothing to do']);
    assert.deepStrictEqual(walk(top), tree);
    assert.strictEqual(git(top, ['status', '--porcelain']), status);
    const j = await migrate(H, top, ['--apply', '--json']);
    assert.deepStrictEqual(JSON.parse(j.stdout), { mode: 'apply', code: 0, ready: true, lines: ['MIGRATE register OK', 'MIGRATE READY nothing to do'], snapshotDir: null, checks: [] });
    assert.strictEqual(read(H.hh, 'repos.json'), repos);
  });

  await test('--apply --json: the checks carry each check child\'s whole output, in run order', async () => {
    const HJ = await makeHome('json');
    const topJ = buildInstall('json');
    const r = await migrate(HJ, topJ, ['--apply', '--json']);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.ok(r.stdout.endsWith('}\n') && linesOf(r.stdout).length === 1, r.stdout);
    const obj = JSON.parse(r.stdout);
    assert.deepStrictEqual(Object.keys(obj), ['mode', 'code', 'ready', 'lines', 'snapshotDir', 'checks']);
    assert.strictEqual(obj.code, 0);
    assert.deepStrictEqual(obj.checks.map((c) => c.name), ['replay', 'matrix', 'tests'], r.stdout);
    const commandOf = Object.fromEntries(CHECK_COMMANDS);
    for (const c of obj.checks) {
      assert.deepStrictEqual(Object.keys(c), ['name', 'status', 'code', 'signal', 'stopped', 'stdout', 'stderr']);
      const line = obj.lines.find((l) => l.startsWith(`MIGRATE ${c.name} `));
      assert.ok(line, `no MIGRATE ${c.name} line: ${r.stdout}`);
      assert.strictEqual(c.status, line.split(' ')[2], line);
      if (notBuilt(commandOf[c.name])) {
        assert.strictEqual(c.code, 3, JSON.stringify(c));
        assert.strictEqual(c.stdout, '', JSON.stringify(c));
        assert.ok(c.stderr.includes('NOT BUILT'), JSON.stringify(c));
      }
    }
  });

  await test('DEC-36: a fresh install (harness.json, no old harness): --dry-run says ADD and writes nothing, --apply writes the stubs and registers; homed elsewhere SKIP; a schema 1 registry blocks', async () => {
    const fresh = (tag, hj) => {
      const t = path.join(tmpDir(`${tag}-repo`), 'ledger');
      fs.mkdirSync(t);
      git(t, ['init', '-q', '-b', 'main']);
      put(t, '.agents/harness.json', hj);
      commit(t, 'install');
      return t;
    };
    const H4 = await makeHome('fresh');
    const t = fresh('fresh', { schema: 1, project: 'ledger', home: 'mac' });
    const homeTree = walk(H4.hh);
    const dry = await migrate(H4, t, ['--dry-run']);
    assert.strictEqual(dry.status, 0, dry.stdout + dry.stderr);
    assert.deepStrictEqual(linesOf(dry.stdout), ['MIGRATE register ADD ledger', 'MIGRATE READY nothing to do']);
    assert.deepStrictEqual(walk(H4.hh), homeTree, 'the dry run wrote under HARNESS_HOME');
    const r = await migrate(H4, t, ['--apply']);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.deepStrictEqual(linesOf(r.stdout).slice(-2), ['MIGRATE register ADD ledger', 'MIGRATE READY nothing to do']);
    assert.ok(allOk(stubsState({ top: t })), JSON.stringify(stubsState({ top: t })));
    assert.deepStrictEqual(reposOf(H4), { schema: 2, repos: [{ path: t, project: 'ledger', home: 'mac' }] });

    // homed on another host: the stubs as before, never registered on this one
    const t2 = fresh('fresh-b', { schema: 1, project: 'notes', home: 'host-b' });
    const repos = read(H4.hh, 'repos.json');
    for (const mode of ['--dry-run', '--apply']) {
      const s = await migrate(H4, t2, [mode]);
      assert.strictEqual(s.status, 0, s.stdout + s.stderr);
      assert.deepStrictEqual(linesOf(s.stdout).slice(-2), ['MIGRATE register SKIP home host-b is not this host mac', 'MIGRATE READY nothing to do'], mode);
    }
    assert.strictEqual(read(H4.hh, 'repos.json'), repos);

    // a registry harness install has not upgraded: BLOCKED before anything is written
    const H5 = await makeHome('fresh-schema1');
    put(H5.hh, 'repos.json', { schema: 1, repos: [] });
    const t3 = fresh('fresh-s1', { schema: 1, project: 'ledger', home: 'mac' });
    for (const mode of ['--dry-run', '--apply']) {
      const s = await migrate(H5, t3, [mode]);
      assert.strictEqual(s.status, 1, s.stdout + s.stderr);
      assert.deepStrictEqual(linesOf(s.stdout), ['MIGRATE register FAIL repos.json is schema 1, not 2; run harness install', 'MIGRATE BLOCKED register'], mode);
    }
    assert.ok(!exists(t3, '.githooks'), 'a blocked apply wrote the stubs');
    assert.deepStrictEqual(reposOf(H5), { schema: 1, repos: [] });
  });

  await test('stale stubs: mainline trunk committed, --apply rewrites the stubs and ends READY nothing to do', async () => {
    const hj = JSON.parse(read(top, '.agents/harness.json'));
    put(top, '.agents/harness.json', { ...hj, mainline: 'trunk' });
    // the stubs are live now: with no shim under the temp HARNESS_HOME a commit on the mainline needs the owner's landing
    commit(top, 'mainline trunk', { ...cliEnv(H.home, H.hh), HARNESS_LANDING: 'owner' });
    assert.ok(!allOk(stubsState({ top })), 'the stubs read as stale before');
    const r = await migrate(H, top, ['--apply']);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    const out = linesOf(r.stdout);
    assert.strictEqual(out[out.length - 1], 'MIGRATE READY nothing to do');
    assert.ok(out.some((l) => /^MIGRATE stubs OK \S+ updated$/.test(l)), r.stdout);
    assert.ok(allOk(stubsState({ top, mainline: 'trunk' })), JSON.stringify(stubsState({ top, mainline: 'trunk' })));
    assert.ok(read(top, '.githooks/pre-commit').includes("MAINLINE='trunk'"));
  });

  await test('an unparsed value blocks; its binding in .agents/harness.json (DEC-65) lets the dry run end READY', async () => {
    const H2 = await makeHome('accept');
    const t = buildInstall('accept', { steps: 'process.cwd()' });
    const r = await migrate(H2, t, ['--dry-run']);
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    const out = linesOf(r.stdout);
    assert.match(out[out.length - 1], /^MIGRATE BLOCKED bind unit-step-core\.STEPS_DIR by hand in \.agents\/harness\.json: the install's code was /);
    const fail = out.find((l) => l.startsWith('MIGRATE bindings FAIL bind unit-step-core.STEPS_DIR by hand in '));
    assert.ok(fail, r.stdout);
    const key = fail.split(' ')[4];
    assert.strictEqual(key, 'unit-step-core.STEPS_DIR');
    // the key form is gone: --accept names a file now
    const old = await migrate(H2, t, ['--dry-run', '--accept', key]);
    assert.deepStrictEqual([old.status, old.stderr], [2, `harness migrate: --accept ${key}: not a file\n`], old.stdout);
    put(t, '.agents/harness.json', { schema: 1, project: 'shop', home: 'mac', runtime: 'current', dirs: { steps: 'ledger/steps' } });
    commit(t, 'bind STEPS_DIR');
    const ok = await migrate(H2, t, ['--dry-run']);
    assert.strictEqual(ok.status, 0, ok.stdout + ok.stderr);
    assert.strictEqual(last(ok.stdout), 'MIGRATE READY');
    assert.ok(linesOf(ok.stdout).some((l) => l.startsWith(`MIGRATE bindings DIFF ${key} unparsed at `) && l.endsWith('resolved by existing')), ok.stdout);
  });

  await test('--apply with an uncommitted tracked change: BLOCKED, nothing written', async () => {
    const H3 = await makeHome('dirty');
    const t = buildInstall('dirty');
    fs.appendFileSync(path.join(t, 'package.json'), '\n');
    const tree = walk(t);
    const homeTree = walk(H3.hh);
    const r = await migrate(H3, t, ['--apply']);
    assert.strictEqual(r.status, 1, r.stdout + r.stderr);
    assert.strictEqual(last(r.stdout), 'MIGRATE BLOCKED uncommitted changes to tracked files: M package.json');
    assert.ok(!linesOf(r.stdout).includes('MIGRATE READY'));
    assert.deepStrictEqual(walk(t), tree);
    assert.deepStrictEqual(walk(H3.hh), homeTree);
    assert.strictEqual(spawnSync('git', ['-C', t, 'config', '--get', 'core.hooksPath']).status, 1);
  });

  await test('DEC-37, DEC-38, DEC-41: a self-test gate in the plain form is dropped, a && gate over a self-test blocks, a listed test of a deleted copy is deleted; dry run and apply say so', async () => {
    const H5 = await makeHome('t7');
    const t = buildInstall('t7');
    const m = JSON.parse(read(t, '.agents/harness-manifest.json'));
    m.entries.push(
      { path: 'scripts/lib/run-counted-core.test.mjs', kind: 'generated', template: 'templates/scripts/lib/run-counted-core.test.mjs' },
      { path: 'scripts/run-gates.sh', kind: 'generated', template: 'templates/run-gates.sh' },
      { path: 'scripts/lib/unit-step-project.test.mjs', kind: 'reviewed' },
    );
    put(t, '.agents/harness-manifest.json', m);
    put(t, 'scripts/lib/run-counted-core.test.mjs', lines('// the copied self-test'));
    put(t, 'scripts/lib/unit-step-project.test.mjs', lines("import { x } from './unit-step-core.mjs';"));
    put(t, 'scripts/run-gates.sh', lines(
      '#!/usr/bin/env bash',
      "# >>> harness:gates [B] - one line per gate: gate <name> <always|full|paths> '<command>'",
      "gate_counted harness paths '^COUNTED node [1-9][0-9]* passed' 'node scripts/run-counted.mjs --kind node --min 3 -- node --test --test-reporter=tap scripts/lib/*.test.mjs'",
      "gate core always 'node --test scripts/lib/run-counted-core.test.mjs'",
      "gate test always 'npm test'",
      '# <<< harness:gates',
    ), 0o755);
    commit(t, 'gates');
    const homeTree = walk(H5.hh);
    // DEC-41: a self-test in an && list is outside the one form migrate drops: blocked, naming the fix
    const gatesFile = read(t, 'scripts/run-gates.sh');
    put(t, 'scripts/run-gates.sh', gatesFile.replace("gate test always 'npm test'", "gate test always 'npm test && node --test scripts/lib/run-counted-core.test.mjs'"));
    const mixed = await migrate(H5, t, ['--dry-run']);
    assert.strictEqual(mixed.status, 1, mixed.stdout + mixed.stderr);
    assert.ok(linesOf(mixed.stdout).some((l) => l.startsWith('MIGRATE BLOCKED gate test names harness self-tests (scripts/lib/run-counted-core.test.mjs) outside the one form migrate drops')), mixed.stdout);
    // N (DEC-84): when every gate the install registered drops as a self-test, none is left: blocked
    put(t, 'scripts/run-gates.sh', gatesFile.replace("gate test always 'npm test'\n", ''), 0o755);
    const none = await migrate(H5, t, ['--dry-run']);
    assert.strictEqual(none.status, 1, none.stdout + none.stderr);
    assert.ok(last(none.stdout).startsWith('MIGRATE BLOCKED none left: every gate the install registered (2) is dropped as a harness self-test (T7)'), none.stdout);
    put(t, 'scripts/run-gates.sh', gatesFile, 0o755);
    const dry = await migrate(H5, t, ['--dry-run']);
    assert.strictEqual(dry.status, 0, dry.stdout + dry.stderr);
    const drops = [
      'MIGRATE gates DROP harness (harness self-test, T7): 2 test files, 3 tests',
      'MIGRATE gates DROP core (harness self-test, T7): 1 test file, tests not counted',
    ];
    const del = 'MIGRATE files DELETE scripts/lib/unit-step-project.test.mjs (tests a deleted copy scripts/lib/unit-step-core.mjs)';
    assert.deepStrictEqual(linesOf(dry.stdout).filter((l) => l.startsWith('MIGRATE gates ')), drops, dry.stdout);
    assert.ok(linesOf(dry.stdout).includes(del), dry.stdout);
    assert.strictEqual(last(dry.stdout), 'MIGRATE READY');
    for (const l of linesOf(dry.stdout)) assert.match(l, /^MIGRATE \S+ (OK|DIFF|FAIL|SKIP|REWRITE|KEEP|ADD|DROP|DELETE)( |$)|^MIGRATE READY$/, l);
    assert.deepStrictEqual(walk(H5.hh), homeTree);
    const r = await migrate(H5, t, ['--apply']);
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.strictEqual(last(r.stdout), 'MIGRATE READY');
    assert.deepStrictEqual(linesOf(r.stdout).filter((l) => l.startsWith('MIGRATE gates ')), drops, r.stdout);
    assert.ok(linesOf(r.stdout).includes(del), r.stdout);
    assert.ok(linesOf(r.stdout).includes('MIGRATE files OK deleted 5'), r.stdout);
    const hjText = read(t, '.agents/harness.json');
    assert.deepStrictEqual(validateBindings(JSON.parse(hjText), hjText), []);
    assert.deepStrictEqual(JSON.parse(hjText).gates, [{ name: 'test', mode: 'always', cmd: 'npm test' }]);
    assert.strictEqual(exists(t, 'scripts/lib/run-counted-core.test.mjs'), false);
    assert.strictEqual(exists(t, 'scripts/lib/unit-step-project.test.mjs'), false);
    assert.strictEqual(exists(t, 'scripts/run-gates.sh'), false);
  });

  await test('DEC-39: in a linked worktree --dry-run and --apply block first, one line, nothing written, nothing registered', async () => {
    const H2 = await makeHome('worktree');
    const main = buildInstall('worktree');
    const wt = path.join(tmpDir('worktree-side'), 'side');
    git(main, ['worktree', 'add', '-q', '-b', 'side', wt]);
    const why = `MIGRATE BLOCKED a linked worktree of ${fs.realpathSync(main)}: run harness migrate in that checkout; this worktree takes the migration when it merges main`;
    const tree = walk(wt);
    const homeTree = walk(H2.home);
    for (const mode of ['--dry-run', '--apply']) {
      const r = await migrate(H2, wt, [mode]);
      assert.strictEqual(r.status, 1, r.stdout + r.stderr);
      assert.deepStrictEqual(linesOf(r.stdout), [why], mode);
    }
    // F-39: a harness.json that does not parse never hides the worktree block
    put(wt, '.agents/harness.json', '{ "schema": ');
    const bad = await migrate(H2, wt, ['--dry-run']);
    assert.deepStrictEqual([bad.status, linesOf(bad.stdout)], [1, [why]], bad.stdout + bad.stderr);
    // the same with no manifest and a harness.json (the worktree of an already migrated repository)
    put(wt, '.agents/harness.json', { schema: 1, project: 'shop', home: 'mac', mainline: 'trunk' });
    fs.rmSync(path.join(wt, '.agents/harness-manifest.json'));
    const r = await migrate(H2, wt, ['--apply']);
    assert.deepStrictEqual([r.status, linesOf(r.stdout)], [1, [why.replace(/ main$/, ' trunk')]], r.stdout + r.stderr);
    fs.rmSync(path.join(wt, '.agents/harness.json'));
    put(wt, '.agents/harness-manifest.json', JSON.parse(fs.readFileSync(path.join(main, '.agents/harness-manifest.json'), 'utf8')));
    assert.deepStrictEqual(walk(wt), tree);
    assert.deepStrictEqual(walk(H2.home), homeTree, 'no repos.json, no snapshot');
    assert.strictEqual(spawnSync('git', ['-C', main, 'config', '--get', 'core.hooksPath']).status, 1, 'core.hooksPath untouched');
  });

  await test('--check delegates: the last line is READY or BLOCKED, exit 0 or 1', async () => {
    const r = await migrate(H, top, ['--check']);
    assert.ok(r.status === 0 || r.status === 1, `exit ${r.status}\n${r.stdout}${r.stderr}`);
    const end = last(r.stdout);
    assert.ok(/^MIGRATE (READY|BLOCKED)/.test(end), r.stdout + r.stderr);
    assert.strictEqual(r.status === 0, end.startsWith('MIGRATE READY'), r.stdout);
    const j = await migrate(H, top, ['--check', '--json']);
    const obj = JSON.parse(j.stdout);
    assert.deepStrictEqual([obj.mode, obj.code, obj.snapshotDir], ['check', j.status, null]);
  });

  await test('fx4a2 r3 (B-4) pin: paths holding CR and U+2028 print as escapes in every mode, plain and --json; no line holds a raw break', async () => {
    const { loadHistory, grantsPresentIn } = await load('runtime/migrate/history.mjs');
    const grant = grantsPresentIn(loadHistory(), 10, 13)[0].replace(/ \. /g, ` ${String.fromCharCode(0xb7)} `);
    const ESC = String.fromCharCode(92);
    const BREAKS = [0x0d, 0x2028, 0x2029, 0x85].map((c) => String.fromCharCode(c));
    const escapes = [`${ESC}r`, `${ESC}u2028`];
    // a merge block with a v12 standing grant (dry run and apply print its path), and a copy left out of the
    // manifest (--check prints its path), each at a path holding CR and at one holding U+2028
    const install = (tag) => {
      const t = buildInstall(tag);
      const m = JSON.parse(read(t, '.agents/harness-manifest.json'));
      for (const c of [0x0d, 0x2028].map((x) => String.fromCharCode(x))) {
        m.entries.push({ path: `docs/owner${c}.md`, block: 'merge', kind: 'reviewed' });
        put(t, `docs/owner${c}.md`, lines('# notes', '', '<!-- harness:begin merge -->', grant, '<!-- harness:end merge -->'));
        put(t, `scripts/left${c}.mjs`, lines('// harness-bootstrap copy (generated), not in the manifest', 'export const y = 1;'));
      }
      put(t, '.agents/harness-manifest.json', m);
      commit(t, 'owner paths');
      return t;
    };
    for (const json of [false, true]) {
      const HP = await makeHome(json ? 'pin-json' : 'pin-plain');
      const t = install(json ? 'pin-json' : 'pin-plain');
      for (const mode of ['--dry-run', '--apply', '--check']) {
        const r = await migrate(HP, t, json ? [mode, '--json'] : [mode]);
        const what = `${mode}${json ? ' --json' : ''}`;
        if (mode !== '--check') assert.strictEqual(r.status, 0, `${what}: ${r.stdout}${r.stderr}`);
        const ls = json ? JSON.parse(r.stdout).lines : r.stdout.split('\n');
        const raw = json ? [...BREAKS, String.fromCharCode(0x0a)] : BREAKS;
        for (const l of ls) assert.ok(!raw.some((c) => l.includes(c)), `${what}: a raw break in ${JSON.stringify(l)}`);
        assert.ok(ls.some((l) => escapes.some((e) => l.includes(e))), `${what}: no escaped path\n${ls.join('\n')}`);
      }
    }
  });

  console.log(`\nPassed: ${passed}`);
  console.log(`Failed: ${failed}`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((error) => {
  console.log(`  ✗ harness migrate cli: ${error && error.stack}`);
  console.log(`\nPassed: ${passed}`);
  console.log(`Failed: ${failed + 1}`);
  process.exit(1);
});
