/**
 * Tests for the harness-bootstrap codex-run template (skills/harness-bootstrap/templates/scripts):
 * runs the shipped node:test suite hermetically, then proves it can fail by mutating the clamp and the wrapper.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const SCRIPTS = path.join(ROOT, 'skills', 'harness-bootstrap', 'templates', 'scripts');
const TEST_REL = path.join('lib', 'codex-run-core.test.mjs');
const CORE_REL = path.join('lib', 'codex-run-core.mjs');
const WRAPPER_REL = 'codex-run.mjs';
const SNAPSHOT_TEST_REL = path.join('lib', 'snapshot-tree.test.mjs');
const SNAPSHOT_REL = path.join('lib', 'snapshot-tree.mjs');

// The number of tests in the shipped suite. Adding or removing a test changes this on purpose.
const EXPECTED_TESTS = 77;
// The number of tests in the shipped snapshot-tree suite (the ledger rows' tree and branch).
const EXPECTED_SNAPSHOT_TESTS = 18;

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
 * Env with a fresh HOME, CODEX_HOME and HARNESS_HOME and no CODEX_RUN* or GIT_* variable: the real
 * quota, the real harness home and an inherited hook environment never matter. `extra` is applied
 * last (the decoy test sets GIT_*).
 */
function hermeticEnv(cleanup, extra = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('CODEX_RUN') || key.startsWith('GIT_')) delete env[key];
  }
  delete env.CODEX_BIN;
  delete env.HARNESS_HOME;
  env.HOME = tmp('codex-run-suite-home-');
  env.CODEX_HOME = tmp('codex-run-suite-codex-');
  env.HARNESS_HOME = tmp('codex-run-suite-harness-home-');
  cleanup.push(env.HOME, env.CODEX_HOME, env.HARNESS_HOME);
  return { ...env, ...extra };
}

function tapCount(output, key) {
  const match = output.match(new RegExp(`^# ${key} (\\d+)$`, 'm'));
  assert.ok(match, `no "# ${key} <n>" line in the TAP output:\n${output.slice(-600)}`);
  return Number(match[1]);
}

function runSuite(scriptsDir, cleanup, extraEnv = {}, testRel = TEST_REL) {
  return spawnSync(
    process.execPath,
    ['--test', '--test-reporter=tap', path.join(scriptsDir, testRel)],
    { encoding: 'utf8', env: hermeticEnv(cleanup, extraEnv), timeout: 120_000 },
  );
}

/** Run git in `cwd` with only hermetic GIT_* variables; returns trimmed stdout. */
function git(cwd, ...args) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key];
  env.GIT_CONFIG_GLOBAL = os.devNull;
  env.GIT_CONFIG_NOSYSTEM = '1';
  const r = spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    env,
    encoding: 'utf8',
  });
  assert.strictEqual(r.status, 0, r.stderr);
  return r.stdout.trim();
}

const cleanup = [];

console.log('\nharness-bootstrap codex-run template');

test('the shipped codex-run suite passes with the pinned test count', () => {
  const res = runSuite(SCRIPTS, cleanup);
  const out = res.stdout + res.stderr;
  assert.strictEqual(res.status, 0, out.slice(-1500));
  assert.strictEqual(tapCount(out, 'fail'), 0, out.slice(-1500));
  assert.strictEqual(tapCount(out, 'pass'), EXPECTED_TESTS);
});

test('mutant: removing the clamp in resolveRoute makes the suite fail', () => {
  const copy = tmp('codex-run-mutant-');
  cleanup.push(copy);
  fs.cpSync(SCRIPTS, copy, { recursive: true });
  const corePath = path.join(copy, CORE_REL);
  const before = fs.readFileSync(corePath, 'utf8');
  // The clamp: an `ultra` effort without --allow-ultra is lowered to xhigh. Never lower it.
  const needle = "if (effort === 'ultra' && !opts.allowUltra) {";
  const mutated = before.replace(needle, "if (effort === 'ultra' && false) {");
  assert.notStrictEqual(mutated, before, 'the mutation did not apply');
  fs.writeFileSync(corePath, mutated);
  const res = runSuite(copy, cleanup);
  const out = res.stdout + res.stderr;
  assert.notStrictEqual(res.status, 0, 'the mutant suite still passed');
  assert.ok(tapCount(out, 'fail') > 0, out.slice(-800));
});

for (const [label, needle, replacement] of [
  ['every change counts as moved, a records-only edit included', '  return changed.some((p) => !records.test(p));', '  return changed.length > 0;'],
  ['no change counts as moved, so a code edit mid-run keeps the row', '  return changed.some((p) => !records.test(p));', '  return false;'],
  ['an unreadable tree diff counts as unmoved', '  if (!Array.isArray(changed)) return true;', '  if (!Array.isArray(changed)) return false;'],
]) {
  test(`mutant (v13 treeMoved minus RECORDS): ${label} makes the suite fail`, () => {
    const copy = tmp('codex-run-mutant-');
    cleanup.push(copy);
    fs.cpSync(SCRIPTS, copy, { recursive: true });
    const corePath = path.join(copy, CORE_REL);
    const before = fs.readFileSync(corePath, 'utf8');
    assert.strictEqual(before.split(needle).length - 1, 1, `${needle} is not in the core exactly once`);
    fs.writeFileSync(corePath, before.replace(needle, () => replacement));
    const res = runSuite(copy, cleanup);
    assert.ok(tapCount(res.stdout + res.stderr, 'fail') > 0, 'the mutant suite still passed');
  });
}

test('mutant: dropping the frontier model gate makes the suite fail', () => {
  const copy = tmp('codex-run-mutant-');
  cleanup.push(copy);
  fs.cpSync(SCRIPTS, copy, { recursive: true });
  const corePath = path.join(copy, CORE_REL);
  const before = fs.readFileSync(corePath, 'utf8');
  const needle = "kind !== 'adversarial-frontier' && !opts.allowFrontier";
  const mutated = before.replace(needle, 'false');
  assert.notStrictEqual(mutated, before, 'the mutation did not apply');
  fs.writeFileSync(corePath, mutated);
  const res = runSuite(copy, cleanup);
  assert.ok(tapCount(res.stdout + res.stderr, 'fail') > 0, 'the mutant suite still passed');
});

test('mutant: dropping the max clamp makes the suite fail', () => {
  const copy = tmp('codex-run-mutant-');
  cleanup.push(copy);
  fs.cpSync(SCRIPTS, copy, { recursive: true });
  const corePath = path.join(copy, CORE_REL);
  const before = fs.readFileSync(corePath, 'utf8');
  // The clamp: a `max` effort without --allow-max (or --allow-ultra) is lowered to xhigh.
  const needle = "if (effort === 'max' && !opts.allowMax && !opts.allowUltra) {";
  const mutated = before.replace(needle, "if (effort === 'max' && false) {");
  assert.notStrictEqual(mutated, before, 'the mutation did not apply');
  fs.writeFileSync(corePath, mutated);
  const res = runSuite(copy, cleanup);
  assert.ok(tapCount(res.stdout + res.stderr, 'fail') > 0, 'the mutant suite still passed');
});

test('mutant: the wrapper ignoring the installed CLI (always `codex` on PATH) makes the suite fail', () => {
  const copy = tmp('codex-run-mutant-');
  cleanup.push(copy);
  fs.cpSync(SCRIPTS, copy, { recursive: true });
  const wrapperPath = path.join(copy, WRAPPER_REL);
  const before = fs.readFileSync(wrapperPath, 'utf8');
  const needle = 'codexBinary(process.env, os.homedir(), isExecutable)';
  const mutated = before.replace(needle, "'codex'");
  assert.notStrictEqual(mutated, before, 'the mutation did not apply');
  fs.writeFileSync(wrapperPath, mutated);
  const res = runSuite(copy, cleanup);
  assert.ok(tapCount(res.stdout + res.stderr, 'fail') > 0, 'the mutant suite still passed');
});

test('mutant: the rule resolver run on the PATH node instead of the wrapper\'s own makes the suite fail', () => {
  const copy = tmp('codex-run-mutant-');
  cleanup.push(copy);
  fs.cpSync(SCRIPTS, copy, { recursive: true });
  const wrapperPath = path.join(copy, WRAPPER_REL);
  const before = fs.readFileSync(wrapperPath, 'utf8');
  const needle = 'execFileSync(process.execPath, [rulesResolver(cwd)';
  const mutated = before.split(needle).join("execFileSync('node', [rulesResolver(cwd)");
  assert.notStrictEqual(mutated, before, 'the mutation did not apply');
  fs.writeFileSync(wrapperPath, mutated);
  const res = runSuite(copy, cleanup);
  assert.ok(tapCount(res.stdout + res.stderr, 'fail') > 0, 'the mutant suite still passed');
});

test('mutant: spawning the model without its own process group makes the suite fail', () => {
  const copy = tmp('codex-run-mutant-');
  cleanup.push(copy);
  fs.cpSync(SCRIPTS, copy, { recursive: true });
  const wrapperPath = path.join(copy, WRAPPER_REL);
  const before = fs.readFileSync(wrapperPath, 'utf8');
  const mutated = before.replace('detached: GROUP,', 'detached: false,');
  assert.notStrictEqual(mutated, before, 'the mutation did not apply');
  fs.writeFileSync(wrapperPath, mutated);
  const res = runSuite(copy, cleanup);
  assert.ok(tapCount(res.stdout + res.stderr, 'fail') > 0, 'the mutant suite still passed');
});

test('mutant: dropping HARNESS_ROLE=executor from the model env makes the suite fail', () => {
  const copy = tmp('codex-run-mutant-');
  cleanup.push(copy);
  fs.cpSync(SCRIPTS, copy, { recursive: true });
  const wrapperPath = path.join(copy, WRAPPER_REL);
  const before = fs.readFileSync(wrapperPath, 'utf8');
  const mutated = before.replace("HARNESS_ROLE: 'executor'", "HARNESS_ROLE: 'session'");
  assert.notStrictEqual(mutated, before, 'the mutation did not apply');
  fs.writeFileSync(wrapperPath, mutated);
  const res = runSuite(copy, cleanup);
  assert.ok(tapCount(res.stdout + res.stderr, 'fail') > 0, 'the mutant suite still passed');
});

/** Copy the shipped scripts, replace `needle` (it must occur exactly once) in the file at `rel`, and assert the suite fails. */
function codexMutant(name, rel, needle, replacement) {
  test(`mutant: ${name} makes the suite fail`, () => {
    const copy = tmp('codex-run-mutant-');
    cleanup.push(copy);
    fs.cpSync(SCRIPTS, copy, { recursive: true });
    const file = path.join(copy, rel);
    const before = fs.readFileSync(file, 'utf8');
    assert.strictEqual(before.split(needle).length, 2, `the needle must occur exactly once in ${rel}: ${needle}`);
    fs.writeFileSync(file, before.replace(needle, () => replacement));
    const res = runSuite(copy, cleanup);
    assert.ok(tapCount(res.stdout + res.stderr, 'fail') > 0, 'the mutant suite still passed');
  });
}

// A provider safety refusal is its own outcome (exit 5, rerun that pass on Opus), never a plain failure.
codexMutant('classifying a safety refusal as a failure', CORE_REL, 'const REFUSED = /flagged for possible cyber ?security risk|cyber[- ]permissive safeguards/i;', 'const REFUSED = /(?!)/;');
codexMutant(
  'not checking an interrupted review for a refusal',
  CORE_REL,
  "    if (refusal !== undefined) return { outcome: 'refused', exit: EXIT.refused, reason: firstLine(refusal) };\n",
  '',
);
codexMutant(
  'not checking a failed or completed turn for a refusal',
  CORE_REL,
  "\n  if (refusal !== undefined) return { outcome: 'refused', exit: EXIT.refused, reason: firstLine(refusal) };\n",
  '\n',
);
codexMutant(
  'reading a refusal from the error events only, not an item error',
  CORE_REL,
  'const refusal = [errorText, ...events.warnings].flatMap(',
  'const refusal = [errorText].flatMap(',
);
// The landing check counts an adversarial pass with a base as a read of its whole range: the prompt lists it.
codexMutant('sending an adversarial pass with a base no range', WRAPPER_REL, "const stdin = fullPrompt + (ranged ? rangeText(a.cwd, snapshot.baseTree, snapshot.tree) : '');", 'const stdin = fullPrompt;');
codexMutant('a range block that names no file', SNAPSHOT_REL, "const shown = list.slice(0, max).map((f) => `- ${f}`);", 'const shown = [];');
// An ok run's verdict is copied next to the ledger, where the retro's yield by step reads it.
codexMutant('keeping no verdict copy for an ok run', WRAPPER_REL, "const kept = result.outcome === 'ok' ? keepVerdict(", 'const kept = false ? keepVerdict(');
codexMutant('keeping a verdict copy for a run that did not end ok', WRAPPER_REL, "const kept = result.outcome === 'ok' ? keepVerdict(", 'const kept = true ? keepVerdict(');
codexMutant('copying a verdict through a symlinked verdicts dir', WRAPPER_REL, '    if (fs.lstatSync(dir).isSymbolicLink() || fs.realpathSync(dir)', '    if (false && fs.realpathSync(dir)');
codexMutant('letting the cleanup of a failed verdict copy throw', WRAPPER_REL, '    try {\n      fs.rmSync(tmp, { force: true });\n    } catch {\n', '    fs.rmSync(tmp, { force: true });\n    if (0) {\n');
// Past SWITCH_PERCENT the essential kinds switch family too (F-13): none of them keeps burning Codex.
codexMutant('keeping the essential kinds on Codex past SWITCH_PERCENT', CORE_REL, '  if (limits.usedPercent > SWITCH_PERCENT)', '  if (!route.essential && limits.usedPercent > SWITCH_PERCENT)');

// `harness codex-run` (runtime/commands/codex-run.mjs) runs the template script with the env as it is.
// Its env is built from nothing (no inherited HARNESS_HOME): a temp HOME and a temp HARNESS_HOME.
const SKILL = path.join(ROOT, 'skills', 'harness-bootstrap');
function wrapperEnv(extra = {}) {
  const home = tmp('codex-run-wrapper-home-');
  const harnessHome = tmp('codex-run-wrapper-harness-home-');
  cleanup.push(home, harnessHome);
  return { PATH: process.env.PATH, HOME: home, HARNESS_HOME: harnessHome, ...extra };
}

test('harness codex-run --help runs the template script: its usage line and exit code come through', () => {
  const cwd = tmp('codex-run-wrapper-cwd-');
  cleanup.push(cwd);
  const res = spawnSync(process.execPath, [path.join(SKILL, 'runtime', 'harness.mjs'), 'codex-run', '--help'], { cwd, encoding: 'utf8', env: wrapperEnv(), timeout: 30_000 });
  assert.strictEqual(res.status, 0, res.stderr);
  assert.match(res.stdout, /^usage: node scripts\/codex-run\.mjs <kind> --prompt <file> --out <file>/);
  const bad = spawnSync(process.execPath, [path.join(SKILL, 'runtime', 'harness.mjs'), 'codex-run', 'no-such-kind'], { cwd, encoding: 'utf8', env: wrapperEnv(), timeout: 30_000 });
  assert.strictEqual(bad.status, 2, bad.stdout + bad.stderr);
});

test("harness codex-run never hands the script the caller's saved NODE_OPTIONS (DEC-34: no callerNodeEnv)", () => {
  const root = tmp('codex-run-wrapper-copy-');
  cleanup.push(root);
  fs.cpSync(path.join(SKILL, 'runtime'), path.join(root, 'runtime'), { recursive: true });
  fs.mkdirSync(path.join(root, 'templates', 'scripts', 'lib'), { recursive: true });
  fs.copyFileSync(path.join(SCRIPTS, 'lib', 'bindings.mjs'), path.join(root, 'templates', 'scripts', 'lib', 'bindings.mjs'));
  fs.writeFileSync(
    path.join(root, 'templates', 'scripts', 'codex-run.mjs'),
    "process.stdout.write(JSON.stringify({ NODE_OPTIONS: process.env.NODE_OPTIONS ?? null, saved: process.env.HARNESS_CALLER_NODE_OPTIONS ?? null, argv: process.argv.slice(2) }));\n",
  );
  const cwd = tmp('codex-run-wrapper-cwd-');
  cleanup.push(cwd);
  const res = spawnSync(process.execPath, [path.join(root, 'runtime', 'harness.mjs'), 'codex-run', 'review', '--base', 'HEAD'], {
    cwd,
    encoding: 'utf8',
    env: wrapperEnv({ HARNESS_CALLER_NODE_OPTIONS: '--bogus' }),
    timeout: 30_000,
  });
  assert.strictEqual(res.status, 0, res.stderr);
  assert.deepStrictEqual(JSON.parse(res.stdout), { NODE_OPTIONS: null, saved: '--bogus', argv: ['review', '--base', 'HEAD'] });
});

test('the shipped snapshot-tree suite passes with the pinned test count', () => {
  const res = runSuite(SCRIPTS, cleanup, {}, SNAPSHOT_TEST_REL);
  const out = res.stdout + res.stderr;
  assert.strictEqual(res.status, 0, out.slice(-1500));
  assert.strictEqual(tapCount(out, 'fail'), 0, out.slice(-1500));
  assert.strictEqual(tapCount(out, 'pass'), EXPECTED_SNAPSHOT_TESTS);
});

test('mutant: building the tree in the real index (no GIT_INDEX_FILE override) makes the snapshot suite fail', () => {
  const copy = tmp('codex-run-mutant-');
  cleanup.push(copy);
  fs.cpSync(SCRIPTS, copy, { recursive: true });
  const modulePath = path.join(copy, SNAPSHOT_REL);
  const before = fs.readFileSync(modulePath, 'utf8');
  const needle = 'const env = { GIT_INDEX_FILE: temp };';
  const mutated = before.replace(needle, 'const env = {};');
  assert.notStrictEqual(mutated, before, 'the mutation did not apply');
  fs.writeFileSync(modulePath, mutated);
  const res = runSuite(copy, cleanup, {}, SNAPSHOT_TEST_REL);
  const out = res.stdout + res.stderr;
  assert.notStrictEqual(res.status, 0, 'the mutant suite still passed');
  assert.ok(tapCount(out, 'fail') > 0, out.slice(-800));
});

test('mutant: a temp index with a fresh mtime (no utimesSync) makes the snapshot suite fail', () => {
  const copy = tmp('codex-run-mutant-');
  cleanup.push(copy);
  fs.cpSync(SCRIPTS, copy, { recursive: true });
  const modulePath = path.join(copy, SNAPSHOT_REL);
  const before = fs.readFileSync(modulePath, 'utf8');
  const needle = 'fs.utimesSync(temp, st.atime, st.mtime);';
  const mutated = before.replace(needle, '');
  assert.notStrictEqual(mutated, before, 'the mutation did not apply');
  fs.writeFileSync(modulePath, mutated);
  const res = runSuite(copy, cleanup, {}, SNAPSHOT_TEST_REL);
  const out = res.stdout + res.stderr;
  assert.notStrictEqual(res.status, 0, 'the mutant suite still passed');
  assert.ok(tapCount(out, 'fail') > 0, out.slice(-800));
});

test('a suite run with GIT_DIR and GIT_INDEX_FILE set (as inside a git hook) leaves that repo untouched', () => {
  const decoy = tmp('codex-run-decoy-');
  cleanup.push(decoy);
  git(decoy, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(decoy, 'f.txt'), 'x\n');
  git(decoy, 'add', '.');
  git(decoy, 'commit', '-q', '-m', 'base');
  const snapshot = () => ({
    log: git(decoy, 'log', '--all', '--format=%H'),
    branches: git(decoy, 'branch', '--format=%(refname)'),
    worktrees: git(decoy, 'worktree', 'list', '--porcelain'),
    status: git(decoy, 'status', '--porcelain'),
  });
  const before = snapshot();
  const res = runSuite(SCRIPTS, cleanup, {
    GIT_DIR: path.join(decoy, '.git'),
    GIT_WORK_TREE: decoy,
    GIT_INDEX_FILE: path.join(decoy, '.git', 'index'),
  });
  const out = res.stdout + res.stderr;
  assert.strictEqual(tapCount(out, 'pass'), EXPECTED_TESTS, out.match(/^not ok .*$/gm)?.join('\n') || out.slice(-1500));
  assert.deepStrictEqual(snapshot(), before, 'the suite wrote into the repository named by GIT_DIR');
});

test('mutant: a test that leaks a call to the PATH codex before the reach test fails the suite', () => {
  const copy = tmp('codex-run-mutant-');
  cleanup.push(copy);
  fs.cpSync(SCRIPTS, copy, { recursive: true });
  const testPath = path.join(copy, TEST_REL);
  const before = fs.readFileSync(testPath, 'utf8');
  const needle = "test('a run with no CODEX_BIN reaches the PATH stub";
  const leak = "test('leaky earlier test', () => { fs.appendFileSync(GUARD_MARKER, 'leak\\n'); });\n\n";
  const mutated = before.replace(needle, leak + needle);
  assert.notStrictEqual(mutated, before, 'the mutation did not apply');
  fs.writeFileSync(testPath, mutated);
  const res = runSuite(copy, cleanup);
  const out = res.stdout + res.stderr;
  assert.notStrictEqual(res.status, 0, 'the leaky suite still passed');
  assert.ok(tapCount(out, 'fail') > 0, out.slice(-800));
  assert.match(out, /an earlier test called the PATH codex/);
});

for (const dir of cleanup) fs.rmSync(dir, { recursive: true, force: true });

console.log(`\nPassed: ${passed}`);
console.log(`Failed: ${failed}`);
process.exit(failed > 0 ? 1 : 0);
