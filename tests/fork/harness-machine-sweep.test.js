/**
 * Tests for the harness-bootstrap machine sweep (skills/harness-bootstrap/scripts/machine-sweep.mjs):
 * runs the shipped node:test suite hermetically, then proves it can fail by mutating the script.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const SKILL = path.join(ROOT, 'skills', 'harness-bootstrap');
const TEST_REL = path.join('scripts', 'lib', 'machine-sweep-core.test.mjs');
const CORE_REL = path.join('scripts', 'lib', 'machine-sweep-core.mjs');
const CLI_REL = path.join('scripts', 'machine-sweep.mjs');

// The number of tests in the shipped suite. Adding or removing a test changes this on purpose.
const EXPECTED_TESTS = 35;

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

/** Env with a fresh HOME and no GIT_* variable. */
function hermeticEnv(cleanup) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key];
  env.HOME = tmp('machine-sweep-suite-home-');
  cleanup.push(env.HOME);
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
    { encoding: 'utf8', env: hermeticEnv(cleanup), timeout: 300_000 },
  );
}

const cleanup = [];

/** Copy the skill's scripts, apply a one-line mutation, and assert the suite fails. */
function mutantFails(name, needle, replacement, fileRel = CORE_REL) {
  test(`mutant: ${name} makes the suite fail`, () => {
    const copy = tmp('machine-sweep-mutant-');
    cleanup.push(copy);
    fs.cpSync(path.join(SKILL, 'scripts'), path.join(copy, 'scripts'), { recursive: true });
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

console.log('\nharness-bootstrap machine-sweep script');

test('the shipped machine-sweep suite passes with the pinned test count', () => {
  const res = runSuite(SKILL, cleanup);
  const out = res.stdout + res.stderr;
  assert.strictEqual(res.status, 0, out.slice(-1500));
  assert.strictEqual(tapCount(out, 'fail'), 0, out.slice(-1500));
  assert.strictEqual(tapCount(out, 'pass'), EXPECTED_TESTS);
  assert.strictEqual(tapCount(out, 'tests'), EXPECTED_TESTS);
});

mutantFails('an MCP server under a live agent taken for an orphan', 'chain.every((c) => MCP.test(c.command))', 'true');
mutantFails('stopping a launchd job', '!services.has(top.pid) && chain.every', 'chain.every');
mutantFails('dropping a browser revision override', '[b.revision, ...Object.values(b.revisionOverrides ?? {})]', '[b.revision]');
mutantFails('removing a release in use', '.filter((n) => !inUse.has(n));', ';');
mutantFails('a store version removed before its idle time', ' && now - v.written >= idleDays * DAY)', ')');
mutantFails('a reused PID taken for the recorded process', 'l && l.lstart === r.lstart && l.command', 'l && l.command');
mutantFails('stopping a process recorded just now', ' && now - Date.parse(r.t) >= idleHours * HOUR', '');
mutantFails('a worktree with no commits of its own removed', "  if (!w.own) return 'keep: no commits of its own';\n", '');
mutantFails('deleting under a root outside the home', "if (h === path.parse(h).root || !inside(r, h)) return false;", 'if (h === path.parse(h).root) return false;');
mutantFails('applying categories nobody approved', 'const ids = approved.filter((id) => !args.only || args.only.includes(id));', 'const ids = (args.only ?? IDS).filter((id) => !args.only || args.only.includes(id));', CLI_REL);
mutantFails('an installed copy with a changed core read as current', 'COPIED.some((f) =>', 'COPIED.slice(0, 1).some((f) =>', CLI_REL);
mutantFails('a linked category directory followed out of its root', 'return allowed(...physical);', 'return true;');
mutantFails("a linked worktree's record reading its own registry", "read(path.join(main, '.claude', 'registry.md'))", "read(path.join(repo, '.claude', 'registry.md'))", CLI_REL);
mutantFails('a failed ps or lsof read as no process', 'if (!rows || !cwds) return null;', 'rows ??= []; cwds ??= [];');
mutantFails("a live sweep's lock taken by its age", '  if (Number.isInteger(pid)) return !alive || (Number.isFinite(started) && Number.isFinite(written) && started > written + LOCK_START_SLACK_MS);\n', '');
mutantFails("a reused pid's entry holding the lock, staleLock ignoring when the process started", ' || (Number.isFinite(started) && Number.isFinite(written) && started > written + LOCK_START_SLACK_MS)', '');
mutantFails("a reused pid's entry holding the lock, lock() passing no start time", 'lockDecision({ mine, entries, alive, started, now: Date.now() })', 'lockDecision({ mine, entries, alive, now: Date.now() })', CLI_REL);
mutantFails('a failed ps before the signal read as the planned process', 'if (!now.ok || now.out.trim() !== p.command.trim()) return 0;', 'if (now.out.trim() !== p.command.trim()) return 0;', CLI_REL);
mutantFails("a run's end removing the entry another sweep wrote", 'return { release: () => fs.rmSync(own, { force: true }) };', 'return { release: () => fs.rmSync(locks, { recursive: true, force: true }) };', CLI_REL);
mutantFails('a run going on beside a live one', "    else if (holder === null) holder = pid ?? 'unknown';\n", '');
mutantFails("an earlier boot's entry with this run's pid held as a live run's", 'if (pid === own || staleLock(', 'if (staleLock(');
mutantFails('a removal checked where its path reads as text, not where a `..` after a link climbs', 'real(path.dirname(target))), path.basename(target))', 'real(path.dirname(t))), path.basename(t))');
mutantFails('a dry run that frees', "        if (args.dryRun) {\n          lines.push(`would  ${id}: ${describe(p)}`);\n          continue;\n        }\n", '', CLI_REL);

// No CLI path yields a `..` (measure() joins its paths), so this pins the wiring the core test needs.
test('the CLI checks a removal with the native realpath, which climbs a `..` after a link as the removal does', () => {
  const src = fs.readFileSync(path.join(SKILL, CLI_REL), 'utf8');
  assert.match(src, /deletable\(p\.rm, p\.root, m\.home, \(x\) => fs\.realpathSync\.native\(x\)\)/);
});

test('CLI smoke: the report on an empty home says each category is absent and writes nothing', () => {
  const home = tmp('machine-sweep-cli-');
  cleanup.push(home);
  const res = spawnSync(process.execPath, [path.join(SKILL, CLI_REL), '--home', home, '--only', 'bun,updaters,worktrees,recorded-pids'], { encoding: 'utf8', env: hermeticEnv(cleanup) });
  assert.strictEqual(res.status, 0, res.stderr);
  assert.match(res.stdout, /^bun +- +absent: no bun install cache$/m);
  assert.match(res.stdout, /^updaters +- +absent: no updater caches$/m);
  assert.match(res.stdout, /^worktrees +- +absent: no registered repository/m);
  assert.match(res.stdout, /^recorded-pids +0 proc +none recorded$/m);
  assert.deepStrictEqual(fs.readdirSync(home), []);
});

test('CLI --status lists a recorded process while it runs and counts it once it is gone', () => {
  const home = tmp('machine-sweep-status-');
  cleanup.push(home);
  const env = hermeticEnv(cleanup);
  const sweep = (...args) => spawnSync(process.execPath, [path.join(SKILL, CLI_REL), '--home', home, ...args], { cwd: home, encoding: 'utf8', env });
  const child = spawn(process.execPath, ['-e', 'setTimeout(()=>{},20000)'], { stdio: 'ignore' });
  try {
    const recorded = sweep('--record', String(child.pid));
    assert.strictEqual(recorded.status, 0, recorded.stderr);
    const text = sweep('--status');
    assert.strictEqual(text.status, 0, text.stderr);
    assert.match(text.stdout, new RegExp(`^${child.pid}  started .+  recorded \\S+  cpu \\S+  .+  ${process.execPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} -e setTimeout`, 'm'));
    assert.match(text.stdout, /^machine-sweep: 1 of 1 recorded still running$/m);
    const json = JSON.parse(sweep('--status', '--json').stdout);
    assert.strictEqual(json.recorded, 1);
    assert.strictEqual(json.running.length, 1);
    assert.strictEqual(json.running[0].pid, child.pid);
    child.kill();
    const deadline = Date.now() + 5000;
    while (child.exitCode === null && child.signalCode === null && Date.now() < deadline) spawnSync(process.execPath, ['-e', 'setTimeout(()=>{},50)']);
    const gone = sweep('--status');
    assert.strictEqual(gone.status, 0, gone.stderr);
    assert.strictEqual(gone.stdout, 'machine-sweep: 0 of 1 recorded still running\n');
    assert.strictEqual(sweep('--status', '--only', 'npm').status, 2);
  } finally {
    child.kill();
  }
});

// ---- v14: the harness home and repos.json schema 2 (report runs only: nothing is freed)

/** A repository whose linked worktree .worktrees/done is residue: merged, with a commit of its own, idle 48 h. */
function residueRepo(env) {
  const repo = tmp('machine-sweep-v14-repo-');
  cleanup.push(repo);
  const date = new Date(Date.now() - 48 * 3_600_000);
  const git = (args, cwd = repo) => {
    const r = spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd, env: { ...env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_DATE: date.toISOString(), GIT_COMMITTER_DATE: date.toISOString() }, encoding: 'utf8', timeout: 30_000 });
    assert.strictEqual(r.status, 0, r.stderr);
  };
  git(['init', '-q', '-b', 'main']);
  fs.writeFileSync(path.join(repo, '.gitignore'), '.worktrees/\n');
  git(['add', '.']);
  git(['commit', '-q', '-m', 'init']);
  const dir = path.join(repo, '.worktrees', 'done');
  git(['worktree', 'add', '-q', '-b', 'task/done', dir, 'main']);
  fs.writeFileSync(path.join(dir, 'done.txt'), 'done');
  git(['add', '.'], dir);
  git(['commit', '-q', '-m', 'done'], dir);
  git(['merge', '-q', '--no-ff', '-m', 'Merge task/done', 'task/done']);
  for (const p of [path.join(dir, '.git'), path.join(repo, '.git', 'worktrees', 'done', 'logs', 'HEAD')]) fs.utimesSync(p, date, date);
  return { repo, worktree: dir };
}

/** A temp HOME (this run's own home, so not foreign), a temp HARNESS_HOME outside it, and a quiet lsof. */
function v14Env() {
  const env = hermeticEnv(cleanup);
  const harness = tmp('machine-sweep-harness-home-');
  const bin = tmp('machine-sweep-quiet-');
  cleanup.push(harness, bin);
  fs.writeFileSync(path.join(bin, 'lsof'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
  return { env: { ...env, HARNESS_HOME: harness, PATH: `${bin}${path.delimiter}${env.PATH}` }, harness };
}

function worktreesReport(env, extra = []) {
  const res = spawnSync(process.execPath, [path.join(SKILL, CLI_REL), '--json', '--only', 'worktrees', ...extra], { cwd: env.HOME, encoding: 'utf8', env, timeout: 120_000 });
  assert.strictEqual(res.status, 0, res.stderr);
  return JSON.parse(res.stdout).categories.find((c) => c.id === 'worktrees');
}

test('v14: repos.json schema 2 in $HARNESS_HOME plans only the worktrees of this host (host.json) and writes nothing', () => {
  const { env, harness } = v14Env();
  const here = residueRepo(env);
  const there = residueRepo(env);
  fs.writeFileSync(path.join(harness, 'host.json'), JSON.stringify({ schema: 1, host: 'host-a', models: {} }));
  fs.writeFileSync(path.join(harness, 'repos.json'), JSON.stringify({ schema: 2, repos: [{ path: here.repo, project: 'shop', home: 'host-a' }, { path: there.repo, project: 'ledger', home: 'host-b' }] }));
  const before = fs.readdirSync(harness).sort();
  const wt = worktreesReport(env);
  assert.deepStrictEqual(wt.plan, [`git -C ${here.repo} worktree remove ${here.worktree}`], JSON.stringify(wt));
  assert.match(wt.detail, /^remove \.worktrees\/done; 1 on another host$/);
  assert.deepStrictEqual(fs.readdirSync(harness).sort(), before, 'a report writes nothing');
  assert.deepStrictEqual(fs.readdirSync(env.HOME), [], 'nothing under HOME either');
  assert.ok(fs.existsSync(here.worktree) && fs.existsSync(there.worktree));
  // no host.json: this host is unknown, so every entry with a home is skipped
  fs.rmSync(path.join(harness, 'host.json'));
  const unknownHost = worktreesReport(env);
  assert.strictEqual((unknownHost.plan ?? []).length, 0, JSON.stringify(unknownHost));
  assert.match(unknownHost.absent ?? unknownHost.detail, /2 skipped: no host\.json names this host/);
  // HARNESS_HOME is this machine's: another --home reads its own .agents/harness, here none
  const other = tmp('machine-sweep-other-home-');
  cleanup.push(other);
  assert.match(worktreesReport(env, ['--home', other]).absent, /^no registered repository \(~\/\.agents\/harness\/repos\.json\)$/);
  // and without the variable, <HOME>/.agents/harness, here none
  const plain = { ...env };
  delete plain.HARNESS_HOME;
  assert.match(worktreesReport(plain).absent, /^no registered repository/);
});

test('v14: a repos.json schema 1 still plans every entry; an unknown schema plans nothing and names it', () => {
  const { env, harness } = v14Env();
  const here = residueRepo(env);
  fs.writeFileSync(path.join(harness, 'host.json'), JSON.stringify({ schema: 1, host: 'host-a', models: {} }));
  fs.writeFileSync(path.join(harness, 'repos.json'), JSON.stringify({ schema: 1, repos: [{ path: here.repo, project: 'shop', home: 'host-b' }] }));
  assert.strictEqual(worktreesReport(env).plan.length, 1, 'schema 1 names no host');
  fs.writeFileSync(path.join(harness, 'repos.json'), JSON.stringify({ schema: 3, repos: [{ path: here.repo, project: 'shop' }] }));
  const wt = worktreesReport(env);
  assert.deepStrictEqual(wt.plan, []);
  assert.match(wt.absent, /^repos\.json has unknown schema 3 \(.+repos\.json\): no worktree planned$/);
  const text = spawnSync(process.execPath, [path.join(SKILL, CLI_REL), '--only', 'worktrees'], { cwd: env.HOME, encoding: 'utf8', env, timeout: 120_000 });
  assert.strictEqual(text.status, 0, text.stderr);
  assert.match(text.stdout, /^worktrees +- +absent: repos\.json has unknown schema 3 /m);
  assert.ok(fs.existsSync(here.worktree));
});

for (const dir of cleanup) fs.rmSync(dir, { recursive: true, force: true });

console.log(`\nPassed: ${passed}`);
console.log(`Failed: ${failed}`);
process.exit(failed > 0 ? 1 : 0);
