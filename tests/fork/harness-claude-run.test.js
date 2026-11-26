/**
 * Tests for the harness-bootstrap claude-run template (skills/harness-bootstrap/templates/scripts):
 * runs the shipped node:test suite hermetically, proves it can fail by mutating the core and the
 * wrapper, and runs the D7 demo: a dry run prints the read-only command.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const TEMPLATES = path.join(ROOT, 'skills', 'harness-bootstrap', 'templates');
const SCRIPTS = path.join(TEMPLATES, 'scripts');
const TEST_REL = path.join('lib', 'claude-run-core.test.mjs');
const CORE_REL = path.join('lib', 'claude-run-core.mjs');
const CLI_REL = 'claude-run.mjs';

// The number of tests in the shipped suite. Adding or removing a test changes this on purpose.
const EXPECTED_TESTS = 20;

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

/** Env with a fresh HOME and HARNESS_HOME (the inherited one dropped), no GIT_* variable and no global git config. */
function hermeticEnv(cleanup, extra = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key];
  delete env.HARNESS_HOME;
  env.HOME = tmp('claude-run-suite-home-');
  env.HARNESS_HOME = tmp('claude-run-suite-harness-home-');
  env.GIT_CONFIG_GLOBAL = os.devNull;
  env.GIT_CONFIG_NOSYSTEM = '1';
  cleanup.push(env.HOME, env.HARNESS_HOME);
  return { ...env, ...extra };
}

/** A temp HARNESS_HOME for an env built from nothing, removed with the other temp dirs. */
function harnessHome() {
  const dir = tmp('claude-run-harness-home-');
  cleanup.push(dir);
  return dir;
}

function tapCount(output, key) {
  const match = output.match(new RegExp(`^# ${key} (\\d+)$`, 'm'));
  assert.ok(match, `no "# ${key} <n>" line in the TAP output:\n${output.slice(-600)}`);
  return Number(match[1]);
}

function runSuite(scriptsDir, cleanup, extraEnv = {}) {
  return spawnSync(
    process.execPath,
    ['--test', '--test-reporter=tap', path.join(scriptsDir, TEST_REL)],
    { encoding: 'utf8', env: hermeticEnv(cleanup, extraEnv), timeout: 120_000 },
  );
}

/** Run git in `cwd` with only hermetic GIT_* variables; returns trimmed stdout. */
function git(cwd, ...args) {
  const r = spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    encoding: 'utf8',
    env: hermeticEnv(cleanup),
  });
  assert.strictEqual(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

const cleanup = [];

/** Copy the shipped scripts, apply a one-line mutation to the core (or `fileRel`), and assert the suite fails. */
function mutantFails(name, needle, replacement, fileRel = CORE_REL) {
  test(`mutant: ${name} makes the suite fail`, () => {
    const copy = tmp('claude-run-mutant-');
    cleanup.push(copy);
    fs.cpSync(SCRIPTS, copy, { recursive: true });
    const filePath = path.join(copy, fileRel);
    const before = fs.readFileSync(filePath, 'utf8');
    const mutated = before.replace(needle, replacement);
    assert.notStrictEqual(mutated, before, 'the mutation did not apply');
    fs.writeFileSync(filePath, mutated);
    const res = runSuite(copy, cleanup);
    const out = res.stdout + res.stderr;
    assert.notStrictEqual(res.status, 0, 'the mutant suite still passed');
    assert.ok(tapCount(out, 'fail') > 0, out.slice(-800));
  });
}

console.log('\nharness-bootstrap claude-run template');

test('the shipped claude-run suite passes with the pinned test count', () => {
  const res = runSuite(SCRIPTS, cleanup);
  const out = res.stdout + res.stderr;
  assert.strictEqual(res.status, 0, out.slice(-1500));
  assert.strictEqual(tapCount(out, 'fail'), 0, out.slice(-1500));
  assert.strictEqual(tapCount(out, 'pass'), EXPECTED_TESTS);
  assert.strictEqual(tapCount(out, 'tests'), EXPECTED_TESTS);
});

test('a suite run with GIT_DIR and GIT_INDEX_FILE set (as inside a git hook) passes and leaves that repo untouched', () => {
  const decoy = tmp('claude-run-decoy-');
  cleanup.push(decoy);
  git(decoy, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(decoy, 'f.txt'), 'x\n');
  git(decoy, 'add', '.');
  git(decoy, 'commit', '-q', '-m', 'base');
  const objects = () => git(decoy, 'count-objects', '-v');
  const snapshot = () => ({
    log: git(decoy, 'log', '--all', '--format=%H'),
    branches: git(decoy, 'branch', '--format=%(refname)'),
    status: git(decoy, 'status', '--porcelain'),
    objects: objects(),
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

mutantFails('a command tool among the tools', "export const TOOLS = ['Read', 'Grep', 'Glob'];", "export const TOOLS = ['Read', 'Grep', 'Glob', 'Bash'];");
mutantFails('dropping --restricted', "    '--restricted',\n", '');
mutantFails('running under a Claude Code host', "if (host === 'claude')", 'if (false)');
mutantFails('starting claude in a sandbox with no network', "if (env.CODEX_SANDBOX_NETWORK_DISABLED === '1')", 'if (false)');
mutantFails('reading an error result as a verdict', '  if (r.is_error) {', '  if (false) {');
mutantFails('reporting the budget cap as a bare subtype', "if (r.subtype === 'error_max_budget_usd') return", "if (false) return");
mutantFails('calling an error result failed without reading its errors', 'errors.some((e) => UNAVAILABLE.test(e))', 'false');
mutantFails('reserving the review under CLAUDE_RUN=essential', "if (m === 'essential' && !ROUTES[kind].essential)", "if (m === 'essential')");
mutantFails('taking max effort from a flag', "if (a.effort === 'max') throw", 'if (false) throw');
mutantFails('a dry run that goes on to run', '    console.log(JSON.stringify(shown, null, 2));\n    return EXIT.ok;', '    console.log(JSON.stringify(shown, null, 2));', CLI_REL);
mutantFails('a review with no diff file', '    const problem = writeDiff(a, run.diffFile);', '    const problem = null;', CLI_REL);
mutantFails('spawning the model without its own process group', 'detached: GROUP,', 'detached: false,', CLI_REL);
mutantFails('dropping HARNESS_ROLE=executor from the model env', "HARNESS_ROLE: 'executor'", "HARNESS_ROLE: 'session'", CLI_REL);
mutantFails('a records-only move that drops the review row', '  return changed.some((p) => !records.test(p));', '  return changed.length > 0;');
mutantFails('a code edit mid-run that keeps the review row', '  return changed.some((p) => !records.test(p));', '  return false;');
mutantFails('a tree diff git could not list that keeps the review row', '  if (!Array.isArray(changed)) return true;', '  if (!Array.isArray(changed)) return false;');
mutantFails('a wrapper that never sets treeMoved', '  return movedBeyondRecords(changed) ? { treeAfter, treeMoved: true } : { treeAfter };', '  return { treeAfter };', CLI_REL);
mutantFails('sending an adversarial pass with a base no range', "const stdin = run.brief + (ranged ? rangeText(a.cwd, snapshot.baseTree, snapshot.tree) : '');", 'const stdin = run.brief;', CLI_REL);

test('demo: a dry run from a Codex host prints the read-only command and writes nothing', () => {
  const repo = tmp('claude-run-demo-');
  cleanup.push(repo);
  const res = spawnSync(process.execPath, [path.join(SCRIPTS, CLI_REL), '--kind', 'review', '--base', 'main', '--dry-run', '--cwd', repo], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: repo, HARNESS_HOME: harnessHome(), CODEX_THREAD_ID: 'x' },
  });
  assert.strictEqual(res.status, 0, res.stdout + res.stderr);
  const shown = JSON.parse(res.stdout);
  const argv = shown.argv;
  const value = (flag) => argv[argv.indexOf(flag) + 1];
  assert.deepStrictEqual([argv[0], argv[1], argv[2]], ['claude', '-p', '--restricted']);
  assert.strictEqual(value('--tools'), 'Read,Grep,Glob');
  assert.strictEqual(value('--allowedTools'), 'Read,Grep,Glob');
  assert.strictEqual(value('--permission-mode'), 'dontAsk');
  assert.strictEqual(value('--max-budget-usd'), '5');
  assert.ok(argv.includes('--strict-mcp-config') && argv.includes('--no-session-persistence'));
  assert.ok(!argv.some((x) => /Bash|Edit|Write|WebFetch/.test(x)), argv.join(' '));
  assert.strictEqual(shown.diff, `git diff --merge-base main > ${path.join(repo, '.review-work', 'claude-review', 'diff.patch')}`);
  assert.deepStrictEqual(fs.readdirSync(repo), []);
});

test('demo: under Claude Code it refuses, pointing at codex-run', () => {
  const res = spawnSync(process.execPath, [path.join(SCRIPTS, CLI_REL), 'review', '--base', 'main', '--dry-run'], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: harnessHome(), HARNESS_HOME: harnessHome(), CLAUDECODE: '1' },
  });
  assert.strictEqual(res.status, 2);
  assert.match(res.stderr, /the host is Claude Code \(CLAUDECODE\): its second family is Codex, through scripts\/codex-run\.mjs/);
});

// `harness claude-run` (runtime/commands/claude-run.mjs) runs the template script with the env as it is.
// Its env is built from nothing (no inherited HARNESS_HOME): a temp HOME and a temp HARNESS_HOME.
const SKILL = path.join(ROOT, 'skills', 'harness-bootstrap');
function wrapperEnv(extra = {}) {
  const home = tmp('claude-run-wrapper-home-');
  cleanup.push(home);
  return { PATH: process.env.PATH, HOME: home, HARNESS_HOME: harnessHome(), ...extra };
}

test('harness claude-run --help runs the template script: its usage line and exit code come through', () => {
  const cwd = tmp('claude-run-wrapper-cwd-');
  cleanup.push(cwd);
  const res = spawnSync(process.execPath, [path.join(SKILL, 'runtime', 'harness.mjs'), 'claude-run', '--help'], { cwd, encoding: 'utf8', env: wrapperEnv(), timeout: 30_000 });
  assert.strictEqual(res.status, 0, res.stderr);
  assert.match(res.stdout, /^usage: node scripts\/claude-run\.mjs <kind>/);
  const refused = spawnSync(process.execPath, [path.join(SKILL, 'runtime', 'harness.mjs'), 'claude-run', 'review', '--base', 'main', '--dry-run'], {
    cwd,
    encoding: 'utf8',
    env: wrapperEnv({ CLAUDECODE: '1' }),
    timeout: 30_000,
  });
  assert.strictEqual(refused.status, 2, refused.stdout + refused.stderr);
  assert.match(refused.stderr, /the host is Claude Code/);
});

test("harness claude-run never hands the script the caller's saved NODE_OPTIONS (DEC-34: no callerNodeEnv)", () => {
  const root = tmp('claude-run-wrapper-copy-');
  cleanup.push(root);
  fs.cpSync(path.join(SKILL, 'runtime'), path.join(root, 'runtime'), { recursive: true });
  fs.mkdirSync(path.join(root, 'templates', 'scripts', 'lib'), { recursive: true });
  fs.copyFileSync(path.join(SCRIPTS, 'lib', 'bindings.mjs'), path.join(root, 'templates', 'scripts', 'lib', 'bindings.mjs'));
  fs.writeFileSync(
    path.join(root, 'templates', 'scripts', 'claude-run.mjs'),
    "process.stdout.write(JSON.stringify({ NODE_OPTIONS: process.env.NODE_OPTIONS ?? null, saved: process.env.HARNESS_CALLER_NODE_OPTIONS ?? null, argv: process.argv.slice(2) }));\n",
  );
  const cwd = tmp('claude-run-wrapper-cwd-');
  cleanup.push(cwd);
  const res = spawnSync(process.execPath, [path.join(root, 'runtime', 'harness.mjs'), 'claude-run', 'review', '--base', 'main'], {
    cwd,
    encoding: 'utf8',
    env: wrapperEnv({ HARNESS_CALLER_NODE_OPTIONS: '--bogus' }),
    timeout: 30_000,
  });
  assert.strictEqual(res.status, 0, res.stderr);
  assert.deepStrictEqual(JSON.parse(res.stdout), { NODE_OPTIONS: null, saved: '--bogus', argv: ['review', '--base', 'main'] });
});

for (const dir of cleanup) fs.rmSync(dir, { recursive: true, force: true });

console.log(`\nPassed: ${passed}`);
console.log(`Failed: ${failed}`);
process.exit(failed > 0 ? 1 : 0);
