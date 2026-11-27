/**
 * Tests for the harness-bootstrap run-counted template (skills/harness-bootstrap/templates/scripts):
 * runs the shipped node:test suite hermetically, then proves it can fail by mutating the core or
 * the wrapper, and that a project's own kind and flag do not fail it.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const SCRIPTS = path.join(ROOT, 'skills', 'harness-bootstrap', 'templates', 'scripts');
const TEST_REL = path.join('lib', 'run-counted-core.test.mjs');
const CORE_REL = path.join('lib', 'run-counted-core.mjs');
const CLI_REL = 'run-counted.mjs';

// The number of tests in the shipped suite. Adding or removing a test changes this on purpose.
const EXPECTED_TESTS = 57;

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    console.log(`  ✓ ${name}`);
    passed += 1;
  } catch (error) {
    console.log(`  ✗ ${name}`);
    console.log(`    Error: ${error.message}`);
    failed += 1;
  }
}

function tmp(prefix) {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

/**
 * Env with a fresh HOME and no GIT_* variable. NODE_OPTIONS and NODE_TEST_CONTEXT are dropped
 * too: the suite runs node's own test runner, which either would redirect or filter.
 */
function hermeticEnv(cleanup) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key];
  delete env.NODE_OPTIONS;
  delete env.NODE_TEST_CONTEXT;
  env.HOME = tmp('run-counted-suite-home-');
  cleanup.push(env.HOME);
  // a harness CLI never reads the host's home or a repository's bindings here
  env.HARNESS_HOME = path.join(env.HOME, 'harness-home');
  env.HARNESS_BINDINGS = 'off';
  return env;
}

function tapCount(output, key) {
  const match = output.match(new RegExp(`^# ${key} (\\d+)$`, 'm'));
  assert.ok(match, `no "# ${key} <n>" line in the TAP output:\n${output.slice(-600)}`);
  return Number(match[1]);
}

function runSuite(scriptsDir, cleanup) {
  return spawnSync(
    process.execPath,
    ['--test', '--test-reporter=tap', path.join(scriptsDir, TEST_REL)],
    { encoding: 'utf8', env: hermeticEnv(cleanup), timeout: 120_000 },
  );
}

const cleanup = [];

/** Copy the shipped scripts and replace each needle (it must occur exactly once) in the file at `rel`. */
function mutatedCopy(edits) {
  const copy = tmp('run-counted-mutant-');
  cleanup.push(copy);
  fs.cpSync(SCRIPTS, copy, { recursive: true });
  for (const [rel, needle, replacement] of edits) {
    const file = path.join(copy, rel);
    const before = fs.readFileSync(file, 'utf8');
    assert.strictEqual(before.split(needle).length, 2, `the needle must occur exactly once in ${rel}: ${needle}`);
    fs.writeFileSync(file, before.replace(needle, () => replacement));
  }
  return copy;
}

/** Copy the shipped scripts, apply a one-line mutation to the core (or the file at `rel`), and assert the suite fails. */
function mutantFails(name, needle, replacement, rel = CORE_REL) {
  test(`mutant: ${name} makes the suite fail`, () => {
    const copy = mutatedCopy([[rel, needle, replacement]]);
    const res = runSuite(copy, cleanup);
    const out = res.stdout + res.stderr;
    assert.notStrictEqual(res.status, 0, 'the mutant suite still passed');
    assert.ok(tapCount(out, 'fail') > 0, out.slice(-800));
  });
}

console.log('\nharness-bootstrap run-counted template');

test('the shipped run-counted suite passes with the pinned test count', () => {
  const res = runSuite(SCRIPTS, cleanup);
  const out = res.stdout + res.stderr;
  assert.strictEqual(res.status, 0, out.slice(-1500));
  assert.strictEqual(tapCount(out, 'fail'), 0, out.slice(-1500));
  assert.strictEqual(tapCount(out, 'pass'), EXPECTED_TESTS);
  assert.strictEqual(tapCount(out, 'tests'), EXPECTED_TESTS);
});

mutantFails(
  'hiding a second summary',
  'problems: hits.length > 1 ? [`${hits.length} ${kind} summary lines in the output (one expected)`] : [] };',
  'problems: [] };',
);
mutantFails('reading only the last of two node summaries', 'if (plans > 1 || ls.slice(0, plan).some(isRun)) problems.push(', 'if (false) problems.push(');
mutantFails('reading a second node summary by its # tests line alone', 'if (plans > 1 || ls.slice(0, plan).some(isRun))', 'if (ls.slice(0, plan).some(isRun))');
mutantFails('reading a console # tests line as a node summary', " && NODE_COUNTER.exec(ls[i + 1] ?? '')?.[1] === 'suites'", '');
mutantFails('counting a file that registered no tests as a pass', 'for (const f of nodeEmptyFiles(ls)) problems.push(', 'for (const f of []) problems.push(');
mutantFails('not forwarding a stop signal to the command', 'for (const sig of FORWARDED) process.on(sig, forward);', '', CLI_REL);
mutantFails("signalling the command alone, not its process group", 'process.kill(-child.pid, sig);', 'child.kill(sig);', CLI_REL);
mutantFails('waiting for close forever after a forwarded signal', 'if (!interrupted || !exited || grace) return;', 'return;', CLI_REL);
mutantFails('forwarding a second stop signal instead of SIGKILL', "if (interrupted) return signalCommand('SIGKILL');", 'if (interrupted) return signalCommand(sig);', CLI_REL);
mutantFails('letting a skip through', "  'skipped',\n  'todo',", "  'todo',");
mutantFails('letting a flaky test through', "  'flaky',\n", '');
mutantFails('letting a skipped file on the Test Files line through', 'if ((summary.filesSkipped ?? 0) > 0 && maxSkipped === 0) reasons.push(', 'if (false) reasons.push(');
mutantFails('reading the first Test Files line, not the one nearest the summary', 'const line = above.findLast((l) => VITEST_FILES_LINE.test(l));', 'const line = above.find((l) => VITEST_FILES_LINE.test(l));');
mutantFails('naming the ids whole beside a skipped file', '    ((summary.filesSkipped ?? 0) === 0 || maxSkipped > 0) &&\n', '');
mutantFails('ignoring the node skip and todo markers', 'for (const m of summary.markers ?? [])', 'for (const m of [])');
mutantFails('reading the escapes instead of the text', 'const lines = (text) => stripAnsi(text).split(/\\r?\\n/);', 'const lines = (text) => String(text).split(/\\r?\\n/);');
mutantFails('trusting bun counters that do not add up to its Ran count', 'if (ran !== Number(hit[1])) counts.problems.push(', 'if (false) counts.problems.push(');
mutantFails('ignoring the floor', 'if (summary.passed < min) reasons.push(', 'if (false) reasons.push(');
mutantFails('ignoring the exit code', 'else if (exitCode !== 0) reasons.push(', 'else if (false) reasons.push(');
mutantFails("reading bun's summary from stdout", "bun: 'stderr'", "bun: 'stdout'");
mutantFails('reading an inherited key as a counter word', 'Object.hasOwn(words, m[2]) && words[m[2]]', 'words[m[2]]');
mutantFails('ignoring a --test flag in NODE_OPTIONS', "if (!/--test/.test(v)) return null;", 'return null;');

// The failing-test ids run-counted prints after its verdict (the known-red baseline reads them).
mutantFails('naming a node suite as a failing test', "    if (type === 'suite') {\n", '    if (false) {\n');
mutantFails("leaving vitest's Failed Suites out of the ids", "if (section === 'Suites') out.push(", 'if (false) out.push(');
mutantFails('naming the ids whole when they are fewer than the failed count', '    summary.failed === ids.length &&\n', '');
mutantFails('naming the ids whole after the command died of a signal', '    !signal &&\n', '');
mutantFails("reading bun's failing tests past its summary list", 'if (BUN_FAILED_LIST.test(l)) break;', '');
mutantFails('naming ids relative to the cwd, not the gate tree', 'const top = realTop(process.env.RUN_GATES_TOP);', 'const top = null;', CLI_REL);
mutantFails('ignoring the files git lists under the gate tree', 'files: () => topFiles(top)', 'files: null', CLI_REL);
mutantFails("ignoring vitest's RUN root", "root: m[1] ? null : root }", 'root: null }');
mutantFails("reading a |project| path against the RUN root", "root: m[1] ? null : root }", 'root }');
mutantFails("keeping a hook's GIT_INDEX_FILE for the file list", "  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_PREFIX', 'GIT_COMMON_DIR']) delete env[k];\n", '', CLI_REL);
mutantFails('guessing between two package files with one tail', '    if (hit !== null) return null;\n', '');
mutantFails('matching a tail inside a directory name', "tailMatch(files, `/${path.posix.normalize(local.split(path.sep).join('/'))}`)", "tailMatch(files, path.posix.normalize(local.split(path.sep).join('/')))");
mutantFails('searching a tree with a nested repository', "    if (f.endsWith('/')) return null; // a nested repository\n", '', CLI_REL);
mutantFails('searching a tree with a submodule', "    if (rec.startsWith('160000 ')) return null; // a submodule\n", '', CLI_REL);
mutantFails('taking the gate tree through a symlink as given', 'return fs.realpathSync(top);', 'return top;', CLI_REL);
mutantFails("ending a pytest id at a space inside a parameter's brackets", "if (rest[i] === '[') depth++;", 'if (false) depth++;');
mutantFails('skipping a node suite whose own hook failed', "if (failure !== 'subtestsFailed') out.push({ file: '?', title });", '');

// RUN_COUNTED_ONLY (SK7) and the JUnit flags of `harness tests time` (SK8).
mutantFails('narrowing to a file outside the top', "if (path.isAbsolute(f) || /^[A-Za-z]:/.test(f) || norm === '..' || norm.startsWith('../')) return", 'if (false) return');
mutantFails('keeping the gate floor on a narrowed run', 'a = { ...a, cmd: n.argv[0], args: n.argv.slice(1), min: n.files };', 'a = { ...a, cmd: n.argv[0], args: n.argv.slice(1) };', CLI_REL);
mutantFails('keeping the reporter flags a timed argv had', 'if (!t.drop.some((d) => w.startsWith(d))) {', 'if (true) {');

// --max-skipped, a ceiling on the skipped counter alone, and the turbo-vitest kind.
mutantFails('ignoring --max-skipped', "const limit = c === 'skipped' ? maxSkipped : 0;", 'const limit = 0;');
mutantFails('letting --max-skipped lift every counter', "const limit = c === 'skipped' ? maxSkipped : 0;", 'const limit = maxSkipped;');
mutantFails('taking --max-skipped above 0 for the node kind', 'if (Number(a.maxSkipped) > 0) throw USAGE_ERROR(', 'if (false) throw USAGE_ERROR(');
mutantFails('not passing --max-skipped to the verdict', '    maxSkipped: a.maxSkipped,\n', '', CLI_REL);
mutantFails('counting allowed skips as more than the named failing tests', 'maxSkipped: a.maxSkipped, summary, ids', 'summary, ids', CLI_REL);
mutantFails('passing a turbo workspace that ran nothing', 'counts.problems.push(`${g.pkg}: no vitest summary line for ${task}: nothing ran in this workspace`);', '');
mutantFails('passing a turbo workspace that only skipped', 'if (s.passed === 0) counts.problems.push(', 'if (false) counts.problems.push(');
mutantFails("trusting turbo's cache", 'else if (Number(cached[1]) > 0) counts.problems.push(', 'else if (false) counts.problems.push(');
mutantFails('narrowing a turbo-vitest retry by its argv', "if (kind === 'turbo-vitest') return { why: TURBO_WHY };", '');

test('a suite run with GIT_DIR and GIT_INDEX_FILE set (as inside a git hook) leaves that repo untouched', () => {
  const decoy = tmp('run-counted-decoy-');
  cleanup.push(decoy);
  const git = (...args) => {
    const env = { ...process.env };
    for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key];
    env.GIT_CONFIG_GLOBAL = os.devNull;
    env.GIT_CONFIG_NOSYSTEM = '1';
    const r = spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', '-C', decoy, ...args], { env, encoding: 'utf8' });
    assert.strictEqual(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  git('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(decoy, 'f.txt'), 'x\n');
  git('add', '.');
  git('commit', '-q', '-m', 'base');
  const snapshot = () => [git('log', '--all', '--format=%H'), git('status', '--porcelain'), git('ls-files', '-s'), fs.readdirSync(path.join(decoy, '.git')).sort().join(','), fs.readFileSync(path.join(decoy, '.git', 'config'), 'utf8')].join('\n');
  const before = snapshot();
  const env = { ...hermeticEnv(cleanup), GIT_DIR: path.join(decoy, '.git'), GIT_WORK_TREE: decoy, GIT_INDEX_FILE: path.join(decoy, '.git', 'index') };
  const res = spawnSync(process.execPath, ['--test', '--test-reporter=tap', path.join(SCRIPTS, TEST_REL)], { encoding: 'utf8', env, timeout: 120_000 });
  const out = res.stdout + res.stderr;
  assert.strictEqual(tapCount(out, 'pass'), EXPECTED_TESTS, out.slice(-1500));
  assert.strictEqual(snapshot(), before, 'the suite wrote into the repository named by GIT_DIR');
});

test("a project's own kind and flag in its core do not fail the shipped suite", () => {
  const copy = mutatedCopy([
    [CORE_REL, "export const KINDS = ['vitest', 'node', 'pytest', 'bun', 'playwright', 'turbo-vitest'];", "export const KINDS = ['vitest', 'node', 'pytest', 'bun', 'playwright', 'turbo-vitest', 'extra'];"],
    [CORE_REL, "'turbo-vitest': 'stdout' };", "'turbo-vitest': 'stdout', extra: 'stdout' };"],
    [CORE_REL, "  if (kind === 'playwright') return parsePlaywright(text);\n", "  if (kind === 'playwright') return parsePlaywright(text);\n  if (kind === 'extra') return null;\n"],
    [CORE_REL, "const FLAGS = { '--kind': 'kind', '--min': 'min', '--max-skipped': 'maxSkipped' };", "const FLAGS = { '--kind': 'kind', '--min': 'min', '--max-skipped': 'maxSkipped', '--root': 'root' };"],
  ]);
  const res = runSuite(copy, cleanup);
  const out = res.stdout + res.stderr;
  assert.strictEqual(res.status, 0, out.slice(-1500));
  assert.strictEqual(tapCount(out, 'fail'), 0, out.slice(-1500));
  assert.strictEqual(tapCount(out, 'pass'), EXPECTED_TESTS);
});

test('the header says what a SIGKILL to the wrapper leaves running', () => {
  const header = fs.readFileSync(path.join(SCRIPTS, CLI_REL), 'utf8').split('*/')[0];
  assert.match(header, /A SIGKILL to this process cannot be forwarded/);
  assert.match(header, /the command runs on until a write to its closed pipes ends it/);
});

async function testAsync(name, fn) {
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

/** The shipped wrapper in a process group of its own, killed with its group on a timeout and when done. */
async function wrapInGroup(args, { cwd, env }) {
  const child = spawn(process.execPath, [path.join(SCRIPTS, CLI_REL), ...args], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  let out = '';
  child.stdout.on('data', (b) => (out += b));
  child.stderr.on('data', (b) => (out += b));
  const killGroup = () => {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      // the group is gone
    }
  };
  const timer = setTimeout(killGroup, 60_000);
  try {
    const status = await new Promise((resolve) => child.on('close', (code) => resolve(code)));
    return { status, out };
  } finally {
    clearTimeout(timer);
    killGroup();
  }
}

/** A project with three node test files under test/, one failing; each writes ran-<name> at the top when it loads. */
function project() {
  const top = tmp('run-counted-shop-');
  cleanup.push(top);
  fs.mkdirSync(path.join(top, 'test'));
  const file = (name, body) =>
    fs.writeFileSync(
      path.join(top, 'test', `${name}.test.mjs`),
      `import assert from 'node:assert/strict';\nimport fs from 'node:fs';\nimport { test } from 'node:test';\nfs.writeFileSync('ran-${name}', '');\n${body}\n`,
    );
  file('cart', "test('adds', () => {});\ntest('removes', () => {});");
  file('price', "test('rounds', () => { assert.equal(1, 2); });");
  file('stock', "test('counts', () => {});");
  return top;
}

async function narrowedRun(only) {
  const top = project();
  fs.writeFileSync(path.join(top, 'only'), `${only}\n`);
  const env = { ...hermeticEnv(cleanup), RUN_GATES_TOP: top, RUN_COUNTED_ONLY: path.join(top, 'only') };
  const args = ['--kind', 'node', '--min', '4', '--', process.execPath, '--test', '--test-reporter=tap', 'test/cart.test.mjs', 'test/price.test.mjs', 'test/stock.test.mjs'];
  const r = await wrapInGroup(args, { cwd: top, env });
  const ran = fs.readdirSync(top).filter((f) => f.startsWith('ran-')).sort();
  return { ...r, ran };
}

(async () => {
  await testAsync('RUN_COUNTED_ONLY naming the failing file: the narrowed line first, only that file ran, and the verdict holds its failure', async () => {
    const r = await narrowedRun('test/price.test.mjs');
    assert.strictEqual(r.out.split('\n')[0], 'run-counted: narrowed to 1 file(s)', r.out);
    assert.deepStrictEqual(r.ran, ['ran-price']);
    assert.strictEqual(r.status, 1, r.out);
    assert.match(r.out, /^run-counted: FAIL 1 failed \(must be 0\)$/m);
    assert.strictEqual(r.out.trim().split('\n').at(-1), 'run-counted: FAILED test/price.test.mjs :: rounds');
    assert.doesNotMatch(r.out, /^COUNTED/m);
  });

  await testAsync('RUN_COUNTED_ONLY naming a passing file: COUNTED with min 1, the other files never ran', async () => {
    const r = await narrowedRun('test/stock.test.mjs');
    assert.strictEqual(r.out.split('\n')[0], 'run-counted: narrowed to 1 file(s)', r.out);
    assert.deepStrictEqual(r.ran, ['ran-stock']);
    assert.strictEqual(r.status, 0, r.out);
    assert.strictEqual(r.out.trim().split('\n').at(-1), 'COUNTED node 1 passed (min 1)');
  });

  for (const dir of cleanup) fs.rmSync(dir, { recursive: true, force: true });

  console.log(`\nPassed: ${passed}`);
  console.log(`Failed: ${failed}`);
  process.exit(failed > 0 ? 1 : 0);
})();
