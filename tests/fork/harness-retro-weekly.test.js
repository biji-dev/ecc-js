/**
 * Tests for the harness-bootstrap retro export, by hand since v14 (skills/harness-bootstrap/scripts/retro-weekly.mjs):
 * runs the shipped node:test suite hermetically, then proves it can fail by mutating the script.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const SKILL = path.join(ROOT, 'skills', 'harness-bootstrap');
const TEST_REL = path.join('scripts', 'lib', 'retro-weekly-core.test.mjs');
const CORE_REL = path.join('scripts', 'lib', 'retro-weekly-core.mjs');
const CLI_REL = path.join('scripts', 'retro-weekly.mjs');

// The number of tests in the shipped suite. Adding or removing a test changes this on purpose.
const EXPECTED_TESTS = 22;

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

/** Env with a fresh HOME and HARNESS_HOME and no GIT_* variable. */
function hermeticEnv(cleanup) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key];
  env.HOME = tmp('retro-weekly-suite-home-');
  env.HARNESS_HOME = tmp('retro-weekly-suite-hh-');
  cleanup.push(env.HOME, env.HARNESS_HOME);
  return env;
}

function tapCount(output, key) {
  const match = output.match(new RegExp(`^# ${key} (\\d+)$`, 'm'));
  assert.ok(match, `no "# ${key} <n>" line in the TAP output:\n${output.slice(-600)}`);
  return Number(match[1]);
}

function runSuite(skillDir, cleanup) {
  return spawnSync(
    process.execPath,
    ['--test', '--test-reporter=tap', path.join(skillDir, TEST_REL)],
    { encoding: 'utf8', env: hermeticEnv(cleanup), timeout: 120_000 },
  );
}

const cleanup = [];

/** Copy the skill's scripts and templates, apply a one-line mutation, and assert the suite fails. */
function mutantFails(name, needle, replacement, fileRel = CORE_REL) {
  test(`mutant: ${name} makes the suite fail`, () => {
    const copy = tmp('retro-weekly-mutant-');
    cleanup.push(copy);
    for (const dir of ['scripts', 'templates']) fs.cpSync(path.join(SKILL, dir), path.join(copy, dir), { recursive: true });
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

console.log('\nharness-bootstrap retro-weekly script');

test('the shipped retro-weekly suite passes with the pinned test count', () => {
  const res = runSuite(SKILL, cleanup);
  const out = res.stdout + res.stderr;
  assert.strictEqual(res.status, 0, out.slice(-1500));
  assert.strictEqual(tapCount(out, 'fail'), 0, out.slice(-1500));
  assert.strictEqual(tapCount(out, 'pass'), EXPECTED_TESTS);
  assert.strictEqual(tapCount(out, 'tests'), EXPECTED_TESTS);
});

mutantFails('taking a manifest role outside the repository', "typeof roleValue === 'string' && safe(roleValue)", "typeof roleValue === 'string'");
mutantFails('a dry run that exports', '  if (opts.dryRun) return dryRun({ repos, note, retroDir, week });\n', '', CLI_REL);
mutantFails('--codex-home read and dropped', '  if (opts.codexHome) process.env.CODEX_HOME = path.resolve(opts.codexHome);\n', '', CLI_REL);
mutantFails('--config-dir read and dropped', '  if (opts.configDir) process.env.CLAUDE_CONFIG_DIR = path.resolve(opts.configDir);\n', '', CLI_REL);
mutantFails('reading the transcripts from ~/.claude whatever CLAUDE_CONFIG_DIR says', "path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects')", "path.join(os.homedir(), '.claude', 'projects')", CLI_REL);
mutantFails('a retired flag accepted', '    if (RETIRED.has(t)) throw new Error(retiredMessage(t));\n', '');
mutantFails('a schema 2 entry of another host exported', 'reg.repos.filter((x) => x.home === host)', 'reg.repos');
mutantFails('a schema 2 registry written by --register', '  if (reg.schema === 2) throw new Error(SCHEMA2_WRITE);\n', '');
mutantFails('the home ignoring HARNESS_HOME', 'env?.HARNESS_HOME || ', '');

test('learning.md\'s Schedule paragraph says the schedule carries CODEX_HOME and --codex-home beside the config directory', () => {
  const text = fs.readFileSync(path.join(SKILL, 'reference', 'learning.md'), 'utf8');
  const start = text.indexOf('**Schedule.**');
  assert.ok(start >= 0, 'no Schedule paragraph');
  const para = text.slice(start, text.indexOf('\n\n', start));
  for (const word of ['`CLAUDE_CONFIG_DIR`', '`CODEX_HOME`', '`--config-dir`', '`--codex-home`']) assert.ok(para.includes(word), `the Schedule paragraph does not name ${word}`);
});

test('CLI smoke: --print-schedule is retired, --list says when nothing is registered, --uninstall --dry-run writes nothing, and HARNESS_HOME is the home', () => {
  const home = tmp('retro-weekly-cli-');
  cleanup.push(home);
  const cli = path.join(SKILL, CLI_REL);
  const run = (args, env = hermeticEnv(cleanup)) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', env });
  const sched = run(['--print-schedule', '--home', home]);
  assert.strictEqual(sched.status, 2, sched.stdout + sched.stderr);
  assert.strictEqual(sched.stderr.split('\n')[0], 'retro-weekly: --print-schedule is retired in v14: harness install schedules the iteration review (learning.md > Schedule)');
  const list = run(['--list', '--home', home]);
  assert.strictEqual(list.status, 0, list.stderr);
  assert.strictEqual(list.stdout.trim(), 'no repositories registered');
  const dry = run(['--uninstall', '--dry-run', '--home', home]);
  assert.strictEqual(dry.status, 0, dry.stderr);
  assert.ok(dry.stdout.includes(path.join(home, 'retro-weekly')), dry.stdout);
  assert.deepStrictEqual(fs.readdirSync(home), []);
  // no --home: HARNESS_HOME is read
  fs.writeFileSync(path.join(home, 'repos.json'), `${JSON.stringify({ schema: 1, repos: [{ path: path.join(home, 'shop'), project: 'shop' }] })}\n`);
  const env = hermeticEnv(cleanup);
  env.HARNESS_HOME = home;
  const fromEnv = run(['--list'], env);
  assert.strictEqual(fromEnv.status, 0, fromEnv.stderr);
  assert.ok(fromEnv.stdout.startsWith(`shop  ${path.join(home, 'shop')}\n`), fromEnv.stdout);
});

for (const dir of cleanup) fs.rmSync(dir, { recursive: true, force: true });

console.log(`\nPassed: ${passed}`);
console.log(`Failed: ${failed}`);
process.exit(failed > 0 ? 1 : 0);
