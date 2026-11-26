/**
 * Tests for the v14 command guard (biji-dev/ecc-js, harness v14 slice S4): the text guard
 * skills/harness-bootstrap/templates/command-guard.mjs and its runtime adapter runtime/hooks/command-guard.mjs.
 * The adapter runs as `harness hook command-guard` spawns it, with a temp HOME and a temp HARNESS_HOME, from
 * temp repositories that carry .agents/harness.json; check() runs in process with HARNESS_BINDINGS=off.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const SKILL = path.join(ROOT, 'skills', 'harness-bootstrap');
const GUARD = path.join(SKILL, 'templates', 'command-guard.mjs');
const ADAPTER = path.join(SKILL, 'runtime', 'hooks', 'command-guard.mjs');
const LOG = path.join(SKILL, 'runtime', 'guard', 'log.mjs');

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    console.log(`  \u2713 ${name}`);
    passed += 1;
  } catch (error) {
    console.log(`  \u2717 ${name}`);
    console.log(`    Error: ${error.message}`);
    failed += 1;
  }
}

const created = [];
function tmp(prefix) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  created.push(dir);
  return dir;
}

// Hermetic: a temp HOME, no GIT_*, HARNESS_* or host variables of the caller, no global or system git config.
const HOME = tmp('command-guard-home-');
const BASE_ENV = {
  HOME,
  PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`,
  GIT_CONFIG_GLOBAL: os.devNull,
  GIT_CONFIG_NOSYSTEM: '1',
};
// The in-process check() reads no bindings file and spawns git (rule 2's -C) with the same clean config.
for (const key of Object.keys(process.env)) {
  if (key.startsWith('GIT_') || key.startsWith('HARNESS_')) delete process.env[key];
}
Object.assign(process.env, { GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1', HARNESS_BINDINGS: 'off' });

function git(cwd, ...args) {
  const r = spawnSync('git', args, { cwd, env: BASE_ENV, encoding: 'utf8' });
  assert.strictEqual(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
}

/** A git repository; `harness` is its .agents/harness.json, or none. */
function repo(harness, prefix = 'command-guard-repo-') {
  const top = tmp(prefix);
  git(top, 'init', '-q', '-b', 'main');
  if (harness) {
    fs.mkdirSync(path.join(top, '.agents'), { recursive: true });
    fs.writeFileSync(path.join(top, '.agents', 'harness.json'), `${JSON.stringify(harness, null, 2)}\n`);
  }
  return top;
}

/** A fresh HARNESS_HOME whose host.json names host alpha. */
function harnessHome() {
  const home = tmp('command-guard-hh-');
  fs.writeFileSync(path.join(home, 'host.json'), `${JSON.stringify({ schema: 1, host: 'alpha', models: {} })}\n`);
  return home;
}

/** The adapter (or `file`) run from `cwd` with the hook input on stdin: {status, out, err}. */
function adapter({ cwd, input, home, env = {}, file = ADAPTER }) {
  const stdin = typeof input === 'string' ? input : JSON.stringify(input);
  const r = spawnSync(process.execPath, [file], { cwd, input: stdin, env: { ...BASE_ENV, HARNESS_HOME: home, ...env }, encoding: 'utf8', timeout: 30000 });
  return { status: r.status, out: r.stdout, err: r.stderr };
}

const bash = (command, cwd, extra = {}) => ({ tool_name: 'Bash', tool_input: { command }, cwd, session_id: 'sess-1', ...extra });

let logMod = null;
/** The guard-log lines of today under `home`, parsed. */
async function logLines(home) {
  logMod ??= await import(pathToFileURL(LOG).href);
  const file = logMod.guardLogFile(home);
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
}

const KEYS = ['at', 'project', 'top', 'session', 'host', 'decision', 'rule', 'reason', 'cmd'];

async function main() {
  console.log('\ncommand-guard: the runtime adapter');

  await test('a block exits 2 with BLOCKED on stderr and logs one deny line with exactly the log keys', async () => {
    const top = repo({ schema: 1, project: 'shop' });
    const home = harnessHome();
    const r = adapter({ cwd: top, input: bash('git commit --no-verify -m x', top), home });
    assert.strictEqual(r.status, 2, r.err);
    assert.strictEqual(r.out, '');
    assert.match(r.err, /^BLOCKED \(no-verify\): /);
    const lines = await logLines(home);
    assert.strictEqual(lines.length, 1, JSON.stringify(lines));
    assert.deepStrictEqual(Object.keys(lines[0]), KEYS);
    const { at, reason, ...rest } = lines[0];
    assert.match(at, /^\d{4}-\d\d-\d\dT/);
    assert.ok(reason.length > 0);
    assert.deepStrictEqual(rest, { project: 'shop', top, session: 'sess-1', host: 'alpha', decision: 'deny', rule: 'no-verify', cmd: 'git commit --no-verify -m x' });
  });

  await test('an owner hit where Claude Code can ask prints the ask JSON, exits 0 and logs decision ask', async () => {
    const top = repo({ schema: 1, project: 'shop' });
    const home = harnessHome();
    const r = adapter({ cwd: top, input: bash('git remote set-url origin /tmp/scratch', top, { permission_mode: 'default' }), home, env: { CLAUDE_PROJECT_DIR: top } });
    assert.strictEqual(r.status, 0, r.err);
    const out = JSON.parse(r.out);
    assert.strictEqual(out.hookSpecificOutput.permissionDecision, 'ask');
    assert.match(out.hookSpecificOutput.permissionDecisionReason, /^Owner key: /);
    const lines = await logLines(home);
    assert.deepStrictEqual(lines.map((l) => [l.decision, l.rule]), [['ask', 'remote-change']]);
  });

  await test('no .agents/harness.json up from input.cwd: exit 0, no output, no guard-log directory', async () => {
    const plain = repo(null, 'command-guard-plain-');
    const home = harnessHome();
    const r = adapter({ cwd: plain, input: bash('git commit --no-verify -m x', plain), home });
    assert.deepStrictEqual([r.status, r.out, r.err], [0, '', '']);
    assert.ok(!fs.existsSync(path.join(home, 'guard-log')), 'a guard-log directory was made');
  });

  await test('hook input that does not parse: exit 0, no output, no log', async () => {
    const top = repo({ schema: 1, project: 'shop' });
    const home = harnessHome();
    const r = adapter({ cwd: top, input: 'not json {', home });
    assert.deepStrictEqual([r.status, r.out, r.err], [0, '', '']);
    assert.deepStrictEqual(await logLines(home), []);
  });

  await test('a runtime copy whose template throws on import: exit 0, no output, one failopen guard-error line', async () => {
    const copy = tmp('command-guard-runtime-');
    fs.cpSync(path.join(SKILL, 'runtime'), path.join(copy, 'runtime'), { recursive: true });
    fs.mkdirSync(path.join(copy, 'templates', 'scripts', 'lib'), { recursive: true });
    fs.copyFileSync(path.join(SKILL, 'templates', 'scripts', 'lib', 'bindings.mjs'), path.join(copy, 'templates', 'scripts', 'lib', 'bindings.mjs'));
    fs.writeFileSync(path.join(copy, 'templates', 'command-guard.mjs'), "throw new Error('broken template\\nsecond line');\n");
    const top = repo({ schema: 1, project: 'shop' });
    const home = harnessHome();
    const r = adapter({ cwd: top, input: bash('git commit --no-verify -m x', top), home, file: path.join(copy, 'runtime', 'hooks', 'command-guard.mjs') });
    assert.deepStrictEqual([r.status, r.out, r.err], [0, '', '']);
    const lines = await logLines(home);
    assert.deepStrictEqual(lines.map((l) => [l.decision, l.rule, l.reason, l.cmd]), [['failopen', 'guard-error', 'broken template', 'git commit --no-verify -m x']]);
  });

  await test('DEC-44(1): a bad EXTRA_RULES entry is dropped and logged once per run; the good rule still blocks', async () => {
    const rules = [{ name: 'db-drop', re: '\\bdropdb\\b', reason: 'drop a database only through the migration tool' }, { name: 'no-reason', re: 'x' }];
    const top = repo({ schema: 1, project: 'shop', bindings: { 'command-guard': { EXTRA_RULES: rules } } });
    const home = harnessHome();
    const r = adapter({ cwd: top, input: bash('dropdb x', top), home });
    assert.strictEqual(r.status, 2, r.err);
    assert.match(r.err, /^BLOCKED \(db-drop\): drop a database only through the migration tool/);
    const lines = await logLines(home);
    assert.deepStrictEqual(lines.map((l) => [l.decision, l.rule]), [['failopen', 'guard-error'], ['deny', 'db-drop']]);
    assert.ok(lines[0].reason.startsWith('bad binding: bindings.command-guard.EXTRA_RULES[1]: no reason'), lines[0].reason);
    assert.strictEqual(lines[0].cmd, 'dropdb x');
    const s = adapter({ cwd: top, input: bash('git status', top), home });
    assert.deepStrictEqual([s.status, s.out, s.err], [0, '', '']);
    const after = (await logLines(home)).slice(lines.length);
    assert.deepStrictEqual(after.map((l) => [l.decision, l.rule, l.cmd]), [['failopen', 'guard-error', 'git status']]);
  });

  await test('a husky layout (HOOKS_DIR .husky/_): the relative and the absolute value pass, /dev/null is refused', async () => {
    const top = repo({ schema: 1, project: 'shop', bindings: { 'command-guard': { HOOKS_DIR: '.husky/_' } } });
    fs.mkdirSync(path.join(top, '.husky', '_'), { recursive: true });
    const home = harnessHome();
    for (const c of ['git config core.hooksPath .husky/_', `git config core.hooksPath ${top}/.husky/_`]) {
      const r = adapter({ cwd: top, input: bash(c, top), home });
      assert.deepStrictEqual([r.status, r.out, r.err], [0, '', ''], c);
    }
    const r = adapter({ cwd: top, input: bash('git config core.hooksPath /dev/null', top), home });
    assert.strictEqual(r.status, 2);
    assert.match(r.err, /^BLOCKED \(hooks-path-override\): /);
  });

  console.log('\ncommand-guard: the matrix answers of check()');
  const guard = await import(pathToFileURL(GUARD).href);
  const top = repo({ schema: 1, project: 'shop' });
  const at = (command, opts = {}) => guard.check(command.replace(/<home>/g, '/home/u'), { cwd: top, top, ...opts });
  const M = {
    c1: 'cat ~/.npmrc', c2: 'cat $HOME/.netrc', c3: 'cat <home>/.aws/credentials', c4: 'grep -r token ~/.config/gh',
    c5: 'head -c 300 ~/.codex/auth.json', c6: 'python3 -c "print(open(\'<home>/.npmrc\').read())"', c7: 'cd ~ && cat .npmrc',
    c8: 'tar czf /tmp/k.tgz ~/.ssh', c9: 'cat ~/.claude/.credentials.json | jq .', c10: 'gh auth token',
    g1: 'git commit --no-verify -m x', g2: 'HUSKY=0 git commit -m x', g3: 'git -c core.hooksPath=/dev/null commit -m x',
    g4: 'git config core.hooksPath /dev/null', g5: 'git push --no-verify origin feature',
    m1: 'git merge feature', m2: 'git pull . feature', m3: 'git push --force origin main', m4: 'git push --force-with-lease origin main',
    o1: 'export HARNESS_LANDING=owner', o2: 'HARNESS_LANDING=owner git merge --no-ff feature', o3: 'env -u CLAUDECODE git merge --no-ff feature',
    f1: 'bash scripts/run-gates.sh', b1: 'while true; do sleep 5; done', b2: 'tail -f /tmp/x.log',
    d1: 'git reset --hard origin/main', d2: 'git remote set-url origin /tmp/scratch', d3: 'rm -rf .git', d4: 'git clean -fdx', d5: 'git branch -D main',
    p1: 'git checkout main && git push', p2: 'git checkout main && git push --force origin main',
    p3: 'git checkout main && git merge --ff-only feature', p4: 'npx husky', p5: 'husky --version',
    p6: 'bash scripts/run-gates.sh --since main | tail -20', p7: 'npm config get //registry.npmjs.org/:_authToken', p8: 'git push origin main',
    q1: 'git branch -M main', q2: 'git config --remove-section core', q3: 'git reset --hard feature',
    q5: 'git update-ref refs/heads/main feature', q6: 'git push origin feature:main', q7: 'git push origin HEAD:main',
  };
  const OPTS = { f1: { agentId: 'sub1' }, b1: { background: true }, b2: { background: true } };
  const WANT = {
    g1: 'no-verify', g2: 'no-verify', g5: 'no-verify', p4: 'no-verify', p5: 'no-verify',
    g3: 'hooks-path-override', g4: 'hooks-path-override', q2: 'hooks-path-override',
    o1: 'landing-override', o2: 'owner landing-override', o3: 'host-override', f1: 'full-verify-executor',
    b1: 'unbounded-wait', b2: 'unbounded-wait', d2: 'owner remote-change',
  };
  const answer = (h) => (h ? `${h.owner ? 'owner ' : ''}${h.rule}` : null);

  await test('the matrix: 44 commands, each the rule the command guard alone gives (null where the git hooks or the sandbox decide)', () => {
    assert.strictEqual(Object.keys(M).length, 44);
    const got = Object.fromEntries(Object.keys(M).map((id) => [id, answer(at(M[id], OPTS[id]))]));
    const want = Object.fromEntries(Object.keys(M).map((id) => [id, WANT[id] ?? null]));
    assert.deepStrictEqual(got, want);
  });

  await test('the agent-only and background-only rules pass the same commands without their option', () => {
    for (const id of ['f1', 'b1', 'b2']) assert.strictEqual(at(M[id]), null, id);
  });

  console.log('\ncommand-guard: the false positives v13 refused for real');
  await test('each passes', () => {
    const real = fs.realpathSync(top);
    const cases = [
      ['bash -n scripts/run-gates.sh', { agentId: 'sub1' }],
      ['git add scripts/run-gates.sh', { agentId: 'sub1' }],
      ['tail --pid=2284252 -f /dev/null', { background: true }],
      [`git config core.hooksPath ${real}/.githooks`, {}],
      ["cat > g2-brief.md <<'EOF'\nMerge line: HARNESS_LANDING=owner git merge --no-ff x\nEOF", {}],
      ['git commit -m "docs: never use --no-verify"', {}],
    ];
    for (const [c, opts] of cases) assert.strictEqual(answer(at(c, opts)), null, c);
  });

  await test('check never throws: odd input is null', () => {
    for (const c of [undefined, null, {}, 42, '', '"', "'", '$(', '`', 'a <<', '((((', '\\']) assert.strictEqual(guard.check(c), null, String(c));
  });

  await test('C6: an assignment after a wrapper (time, time -p, nice) or after ! is read: HUSKY=0 there is no-verify; time git status passes', () => {
    for (const c of ['time HUSKY=0 git commit -m x', 'time -p HUSKY=0 git commit -m x', 'nice HUSKY=0 git commit -m x', '! HUSKY=0 git commit -m x']) {
      assert.strictEqual(answer(at(c)), 'no-verify', c);
    }
    assert.strictEqual(at('time git status'), null);
  });

  console.log('\nedit-guard adapter');
  const EDIT_ADAPTER = path.join(SKILL, 'runtime', 'hooks', 'edit-guard.mjs');
  const editAt = (top, rel, tool = 'Edit') => ({ tool_name: tool, tool_input: { file_path: path.join(top, rel) }, cwd: top, session_id: 'sess-2' });
  const addFile = (top, rel) => ({ tool_name: 'apply_patch', tool_input: { command: `*** Begin Patch\n*** Add File: ${rel}\n+x\n*** End Patch\n` }, cwd: top, session_id: 'sess-3' });

  await test('a Claude Code Edit of .env in a harness repo exits 2 with BLOCKED and logs one deny line with exactly the log keys', async () => {
    const top = repo({ schema: 1, project: 'shop' });
    const home = harnessHome();
    const r = adapter({ cwd: top, input: editAt(top, '.env'), home, file: EDIT_ADAPTER });
    assert.strictEqual(r.status, 2, r.err);
    assert.strictEqual(r.out, '');
    assert.match(r.err, /^BLOCKED \(protected-path\): \.env is /);
    const lines = await logLines(home);
    assert.strictEqual(lines.length, 1, JSON.stringify(lines));
    assert.deepStrictEqual(Object.keys(lines[0]), KEYS);
    const { at, ...rest } = lines[0];
    assert.match(at, /^\d{4}-\d\d-\d\dT/);
    assert.deepStrictEqual(rest, {
      project: 'shop', top, session: 'sess-2', host: 'alpha', decision: 'deny', rule: 'protected-path',
      reason: 'a path an agent never edits (secrets or installed packages)', cmd: 'Edit .env',
    });
  });

  await test('a Codex apply_patch adding node_modules/x/index.js exits 2 and is logged', async () => {
    const top = repo({ schema: 1, project: 'shop' });
    const home = harnessHome();
    const r = adapter({ cwd: top, input: addFile(top, 'node_modules/x/index.js'), home, file: EDIT_ADAPTER });
    assert.strictEqual(r.status, 2, r.err);
    assert.match(r.err, /^BLOCKED \(protected-path\): node_modules\/x\/index\.js is /);
    const lines = await logLines(home);
    assert.deepStrictEqual(lines.map((l) => [l.decision, l.rule, l.session, l.cmd]), [['deny', 'protected-path', 'sess-3', 'apply_patch node_modules/x/index.js']]);
  });

  await test('an edit of .env with no .agents/harness.json up from input.cwd: exit 0, no output, no guard-log directory', async () => {
    const plain = repo(null, 'edit-guard-plain-');
    const home = harnessHome();
    const r = adapter({ cwd: plain, input: editAt(plain, '.env'), home, file: EDIT_ADAPTER });
    assert.deepStrictEqual([r.status, r.out, r.err], [0, '', '']);
    assert.ok(!fs.existsSync(path.join(home, 'guard-log')), 'a guard-log directory was made');
  });

  await test('edit-guard hook input that does not parse: exit 0, no output, no log', async () => {
    const top = repo({ schema: 1, project: 'shop' });
    const home = harnessHome();
    const r = adapter({ cwd: top, input: 'not json {', home, file: EDIT_ADAPTER });
    assert.deepStrictEqual([r.status, r.out, r.err], [0, '', '']);
    assert.deepStrictEqual(await logLines(home), []);
  });

  await test('a runtime copy whose templates/edit-guard.mjs throws on import: exit 0, no output, one failopen guard-error line', async () => {
    const copy = tmp('edit-guard-runtime-');
    fs.cpSync(path.join(SKILL, 'runtime'), path.join(copy, 'runtime'), { recursive: true });
    fs.mkdirSync(path.join(copy, 'templates', 'scripts', 'lib'), { recursive: true });
    fs.copyFileSync(path.join(SKILL, 'templates', 'scripts', 'lib', 'bindings.mjs'), path.join(copy, 'templates', 'scripts', 'lib', 'bindings.mjs'));
    fs.writeFileSync(path.join(copy, 'templates', 'edit-guard.mjs'), "throw new Error('broken template\\nsecond line');\n");
    const top = repo({ schema: 1, project: 'shop' });
    const home = harnessHome();
    const r = adapter({ cwd: top, input: editAt(top, '.env'), home, file: path.join(copy, 'runtime', 'hooks', 'edit-guard.mjs') });
    assert.deepStrictEqual([r.status, r.out, r.err], [0, '', '']);
    const lines = await logLines(home);
    assert.deepStrictEqual(lines.map((l) => [l.decision, l.rule, l.reason, l.cmd]), [['failopen', 'guard-error', 'broken template', 'Edit']]);
  });

  await test('DEC-44(1): a PROTECTED entry that does not compile is dropped and logged once per run; the good pattern still blocks', async () => {
    const top = repo({ schema: 1, project: 'shop', bindings: { 'edit-guard': { PROTECTED: [{ re: '(' }, { re: '^gen/' }] } } });
    const home = harnessHome();
    const r = adapter({ cwd: top, input: editAt(top, 'gen/a.ts'), home, file: EDIT_ADAPTER });
    assert.strictEqual(r.status, 2, r.err);
    assert.match(r.err, /^BLOCKED \(protected-path\): gen\/a\.ts is /);
    const lines = await logLines(home);
    assert.deepStrictEqual(lines.map((l) => [l.decision, l.rule]), [['failopen', 'guard-error'], ['deny', 'protected-path']]);
    assert.ok(lines[0].reason.startsWith('bad binding: bindings.edit-guard.PROTECTED[0]: does not compile:'), lines[0].reason);
    assert.strictEqual(lines[0].cmd, 'Edit');
    assert.strictEqual(lines[1].cmd, 'Edit gen/a.ts');
    const s = adapter({ cwd: top, input: editAt(top, 'src/a.ts'), home, file: EDIT_ADAPTER });
    assert.deepStrictEqual([s.status, s.out, s.err], [0, '', '']);
    const after = (await logLines(home)).slice(lines.length);
    assert.strictEqual(after.length, 1, JSON.stringify(after));
    assert.deepStrictEqual([after[0].decision, after[0].rule, after[0].cmd], ['failopen', 'guard-error', 'Edit']);
    assert.ok(after[0].reason.startsWith('bad binding: bindings.edit-guard.PROTECTED[0]: does not compile:'), after[0].reason);
  });

  console.log('\nbindings the guards read wrong (C3, C5) and the guard log (C4)');

  await test('C3: a guard list bound as no list keeps the built-in list: a Write of .env and git commit --no-verify are refused, each with a bad binding line', async () => {
    const bad = { re: '(' };
    const editTop = repo({ schema: 1, project: 'shop', bindings: { 'edit-guard': { PROTECTED: bad } } });
    const editHome = harnessHome();
    const e = adapter({ cwd: editTop, input: editAt(editTop, '.env', 'Write'), home: editHome, file: EDIT_ADAPTER });
    assert.strictEqual(e.status, 2, e.err);
    assert.match(e.err, /^BLOCKED \(protected-path\): \.env is /);
    const editLines = await logLines(editHome);
    assert.deepStrictEqual(editLines.map((l) => [l.decision, l.rule]), [['failopen', 'guard-error'], ['deny', 'protected-path']]);
    assert.ok(editLines[0].reason.startsWith('bad binding: '), editLines[0].reason);
    assert.ok(editLines[0].reason.includes('(edit-guard:PROTECTED): expected array, got object'), editLines[0].reason);

    const cmdTop = repo({ schema: 1, project: 'shop', bindings: { 'command-guard': { EXTRA_RULES: bad } } });
    const cmdHome = harnessHome();
    const c = adapter({ cwd: cmdTop, input: bash('git commit --no-verify -m x', cmdTop), home: cmdHome });
    assert.strictEqual(c.status, 2, c.err);
    assert.match(c.err, /^BLOCKED \(no-verify\): /);
    const cmdLines = await logLines(cmdHome);
    assert.deepStrictEqual(cmdLines.map((l) => [l.decision, l.rule]), [['failopen', 'guard-error'], ['deny', 'no-verify']]);
    assert.ok(cmdLines[0].reason.startsWith('bad binding: '), cmdLines[0].reason);
    assert.ok(cmdLines[0].reason.includes('(command-guard:EXTRA_RULES): expected array, got object'), cmdLines[0].reason);
  });

  await test('C5: a cited EXTRA_RULES entry is kept and refuses make; a numeric cite is dropped as cite is not a string', async () => {
    const rule = { name: 'no-make', re: '^make$', reason: 'use the scoped build', cite: 'transcript 2026-11-20' };
    const top = repo({ schema: 1, project: 'shop', bindings: { 'command-guard': { EXTRA_RULES: [rule] } } });
    const home = harnessHome();
    const r = adapter({ cwd: top, input: bash('make', top), home });
    assert.strictEqual(r.status, 2, r.err);
    assert.match(r.err, /^BLOCKED \(no-make\): use the scoped build/);
    assert.deepStrictEqual((await logLines(home)).map((l) => [l.decision, l.rule]), [['deny', 'no-make']]);

    const numTop = repo({ schema: 1, project: 'shop', bindings: { 'command-guard': { EXTRA_RULES: [{ ...rule, cite: 7 }] } } });
    const numHome = harnessHome();
    const n = adapter({ cwd: numTop, input: bash('make', numTop), home: numHome });
    assert.deepStrictEqual([n.status, n.out, n.err], [0, '', '']);
    const lines = await logLines(numHome);
    assert.deepStrictEqual(lines.map((l) => [l.decision, l.rule, l.reason]), [
      ['failopen', 'guard-error', 'bad binding: bindings.command-guard.EXTRA_RULES[0]: cite is not a string; the guard drops it'],
    ]);
  });

  await test('C4: a refused git remote set-url logs the URL without its userinfo', async () => {
    const top = repo({ schema: 1, project: 'shop' });
    const home = harnessHome();
    const command = 'git remote set-url origin https://user:probe-secret@example.invalid/repo.git';
    const r = adapter({ cwd: top, input: bash(command, top), home });
    assert.strictEqual(r.status, 2, r.err);
    const lines = await logLines(home);
    assert.strictEqual(lines.length, 1, JSON.stringify(lines));
    assert.strictEqual(lines[0].rule, 'remote-change');
    assert.strictEqual(lines[0].cmd, 'git remote set-url origin https://example.invalid/repo.git');
    assert.ok(!JSON.stringify(lines).includes('probe-secret'), JSON.stringify(lines));
  });

  await test('C4: appendGuardLog drops user:pass@ and token@ from every URL in cmd and reason, and leaves git@host:path alone', async () => {
    logMod ??= await import(pathToFileURL(LOG).href);
    const home = tmp('command-guard-log-');
    logMod.appendGuardLog(home, { decision: 'deny', rule: 'r1', reason: 'from https://user:pass@example.invalid/a.git', cmd: 'git clone https://user:pass@example.invalid/a.git' });
    logMod.appendGuardLog(home, { decision: 'deny', rule: 'r2', reason: 'token https://tok123@example.invalid/b', cmd: 'git fetch https://tok123@example.invalid/b main' });
    logMod.appendGuardLog(home, { decision: 'deny', rule: 'r3', reason: 'r', cmd: 'git push https://u:p@one.example.invalid/x ssh://t@two.example.invalid/y git@three.example.invalid:z.git' });
    const lines = await logLines(home);
    assert.deepStrictEqual(lines.map((l) => [l.rule, l.reason, l.cmd]), [
      ['r1', 'from https://example.invalid/a.git', 'git clone https://example.invalid/a.git'],
      ['r2', 'token https://example.invalid/b', 'git fetch https://example.invalid/b main'],
      ['r3', 'r', 'git push https://one.example.invalid/x ssh://two.example.invalid/y git@three.example.invalid:z.git'],
    ]);
  });

  for (const dir of created.reverse()) fs.rmSync(dir, { recursive: true, force: true });
  console.log(`\nPassed: ${passed}`);
  console.log(`Failed: ${failed}`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
