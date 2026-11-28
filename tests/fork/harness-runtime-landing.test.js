/**
 * The landing path through the host runtime against the REAL review gate (harness v14): the runtime
 * installed from this worktree into a temp HARNESS_HOME (templates/scripts/review-gate.mjs as shipped),
 * a temp repository with the four stubs under core.hooksPath, and `git merge --no-ff` of a task branch
 * onto main through the pre-merge-commit and reference-transaction stubs. The gate runs
 * `--landing <tree> --base <main before>` and judges with the base's .agents/harness.json: a
 * HARNESS_BINDINGS or HARNESS_BINDINGS_REF on the git line never reaches it. The review rows are
 * ledger lines as codex-run writes them. HOME, HARNESS_HOME and every repository are temp dirs; git
 * reads no user or system config; every spawn runs in its own process group, killed when it returns.
 */

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, '..', '..');
const SKILL = path.join(ROOT, 'skills', 'harness-bootstrap');
const rtUrl = (rel) => pathToFileURL(path.join(SKILL, 'runtime', rel)).href;
const TMP = fs.realpathSync(os.tmpdir());

const made = [];
process.on('exit', () => {
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});
function tmpDir(tag) {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(TMP, `harness-runtime-landing-${tag}-`)));
  made.push(d);
  return d;
}

const HOME = tmpDir('home');
const HH = tmpDir('hh');
// a login shell that prints nothing, so the shim's node lookup never reaches the caller's
const QUIET_SHELL = path.join(tmpDir('shell'), 'login-shell');
fs.writeFileSync(QUIET_SHELL, '#!/bin/sh\nexit 1\n', { mode: 0o755 });

/** No GIT_*, HARNESS_*, NODE_* or host variable of the caller; the host is claude by HARNESS_HOST alone. */
function env(extra = {}) {
  const out = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(GIT_|HARNESS_|NODE_|ZCODE_|CODEX_)/.test(k) || k === 'CLAUDECODE') continue;
    out[k] = v;
  }
  return {
    ...out,
    HOME,
    HARNESS_HOME: HH,
    HARNESS_HOST: 'claude',
    SHELL: QUIET_SHELL,
    GIT_CONFIG_GLOBAL: os.devNull,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CEILING_DIRECTORIES: TMP,
    ...extra,
  };
}

function run(cmd, args, { cwd = HOME, extra = {} } = {}) {
  const r = spawnSync(cmd, args, { cwd, env: env(extra), encoding: 'utf8', timeout: 120000, killSignal: 'SIGKILL', detached: true });
  if (r.pid) {
    try { process.kill(-r.pid, 'SIGKILL'); } catch { /* the group is gone */ }
  }
  return r;
}
const git = (cwd, args, extra) => run('git', args, { cwd, extra });
function ok(cwd, args, extra) {
  const r = git(cwd, args, extra);
  assert.strictEqual(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}
function node(script) {
  const r = run(process.execPath, ['--input-type=module', '-e', script]);
  assert.strictEqual(r.status, 0, `node: ${r.stderr}`);
  return r.stdout;
}

// the runtime, once, as `harness install` lays it out: the copy, `current`, host.json and the shim
const RUNTIME = node(`
  import { copyRuntime, setCurrent } from ${JSON.stringify(rtUrl('install/copy.mjs'))};
  import { writeHost, defaultModels } from ${JSON.stringify(rtUrl('install/hostfile.mjs'))};
  import { writeShim } from ${JSON.stringify(rtUrl('install/shim.mjs'))};
  const skillDir = ${JSON.stringify(SKILL)};
  const rt = copyRuntime({ skillDir, agentsDir: ${JSON.stringify(path.join(ROOT, 'agents'))}, harnessHome: ${JSON.stringify(HH)} });
  setCurrent(${JSON.stringify(HH)}, rt.v);
  writeHost(${JSON.stringify(HH)}, { host: 'alpha', models: defaultModels(skillDir) });
  writeShim({ harnessHome: ${JSON.stringify(HH)}, node: process.execPath });
  process.stdout.write(rt.dir);
`);

const OWNER = { HARNESS_LANDING: 'owner' };
const ENGINE = 'src/core/engine.js';
const BASE_JSON = { schema: 1, paths: { critical: ['^src/core/'] } };
// what a branch would like the gate to judge with: nothing is critical
const LOOSE_JSON = { schema: 1, paths: { critical: ['^nothing/'] } };
const LOOSE_FILE = path.join(tmpDir('loose'), 'harness.json');
fs.writeFileSync(LOOSE_FILE, `${JSON.stringify(LOOSE_JSON)}\n`);
const REFUSED = 'harness guard: REFUSE - the landing check refused this merge: Landing: ';

function write(dir, rel, text) {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), text);
}

/** A v14 repository: the base bindings, the stubs, core.hooksPath at the main checkout's .githooks, the owner's first commit. */
function repo() {
  const dir = tmpDir('repo');
  ok(dir, ['init', '-q', '-b', 'main']);
  ok(dir, ['config', 'user.email', 'test@example.com']);
  ok(dir, ['config', 'user.name', 'test']);
  ok(dir, ['config', 'commit.gpgsign', 'false']);
  write(dir, '.agents/harness.json', `${JSON.stringify(BASE_JSON, null, 2)}\n`);
  // the registry and the ledgers are the run's, never part of a commit
  write(dir, '.gitignore', '.claude/registry.md\n.codex-runs/\n.claude-runs/\n');
  write(dir, '.claude/registry.md', [
    '# Registry', '<!-- harness:active -->', '| # | Task | Step | Branch | Claimed (UTC) |', '|---|---|---|---|---|',
    '| 0 | mainline | | | |', '<!-- /harness:active -->', '',
  ].join('\n'));
  write(dir, ENGINE, 'a\nb\nc\n');
  write(dir, 'README.md', 'x\n');
  node(`import { writeStubs } from ${JSON.stringify(rtUrl('stubs/index.mjs'))}; await writeStubs({ top: ${JSON.stringify(dir)} });`);
  ok(dir, ['config', 'core.hooksPath', path.join(dir, '.githooks')]);
  ok(dir, ['add', '-A']);
  ok(dir, ['commit', '-qm', 'base'], OWNER);
  return dir;
}

/** One commit on `branch` (created from main on first use) writing `files`, through the hooks; back on main. -> its sha. */
function commitOn(dir, branch, files) {
  const exists = git(dir, ['rev-parse', '-q', '--verify', `refs/heads/${branch}`]).status === 0;
  ok(dir, ['switch', '-q', ...(exists ? [] : ['-c']), branch]);
  for (const [rel, text] of Object.entries(files)) write(dir, rel, text);
  ok(dir, ['add', '-A']);
  ok(dir, ['commit', '-qm', `work on ${branch}`]);
  const sha = ok(dir, ['rev-parse', 'HEAD']);
  ok(dir, ['switch', '-q', 'main']);
  return sha;
}

const tree = (dir, rev) => ok(dir, ['rev-parse', `${rev}^{tree}`]);

/** A Codex review row (the second family on Claude Code) that read `from` -> `to`, in the main checkout's ledger. */
function reviewed(dir, from, to) {
  const row = { at: '2026-11-27T10:00:00.000Z', kind: 'review', outcome: 'ok', branch: 'task', baseTree: tree(dir, from), tree: tree(dir, to), treeAfter: tree(dir, to) };
  fs.mkdirSync(path.join(dir, '.codex-runs'), { recursive: true });
  fs.appendFileSync(path.join(dir, '.codex-runs', 'ledger.jsonl'), `${JSON.stringify(row)}\n`);
}

/** The guard-log deny lines of HH for the repository at top. */
function denies(top) {
  const dir = path.join(HH, 'guard-log');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')).sort()
    .flatMap((f) => fs.readFileSync(path.join(dir, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)))
    .filter((e) => e.top === top && e.decision === 'deny');
}

/** A refused merge: the guard's line, main unchanged, the merge aborted. -> the landing line. */
function refusedMerge(dir, branch, extra) {
  const before = ok(dir, ['rev-parse', 'main']);
  const r = git(dir, ['merge', '--no-ff', '-m', `land ${branch}`, branch], extra);
  assert.notStrictEqual(r.status, 0, `the merge of ${branch} landed: ${r.stdout}${r.stderr}`);
  const line = r.stderr.split('\n').find((l) => l.startsWith(REFUSED));
  assert.ok(line, `the landing refusal: ${r.stderr}`);
  assert.strictEqual(ok(dir, ['rev-parse', 'main']), before, 'main did not move');
  ok(dir, ['merge', '--abort']);
  return line.slice('harness guard: REFUSE - the landing check refused this merge: '.length);
}

test('the installed runtime carries the shipped review gate, byte for byte', () => {
  const rel = path.join('templates', 'scripts', 'review-gate.mjs');
  assert.ok(fs.readFileSync(path.join(RUNTIME, rel)).equals(fs.readFileSync(path.join(SKILL, rel))), rel);
});

test('PASS: a critical edit the other family reviewed lands through pre-merge-commit and reference-transaction', () => {
  const dir = repo();
  const before = ok(dir, ['rev-parse', 'main']);
  const tip = commitOn(dir, 'task/a', { [ENGINE]: 'A\nb\nc\n' });
  reviewed(dir, 'main', 'task/a');
  const r = git(dir, ['merge', '--no-ff', '-m', 'land task/a', 'task/a']);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(ok(dir, ['rev-parse', 'main^1']), before, 'main before is the first parent');
  assert.strictEqual(ok(dir, ['rev-parse', 'main^2']), tip, 'the task tip is the second parent');
  assert.deepStrictEqual(denies(dir), []);
});

test('refused: a critical edit after the last review is RE-REVIEW from the reviewed tree, even with a bindings file on the git line; it lands once read', () => {
  const dir = repo();
  const base = ok(dir, ['rev-parse', 'main']);
  commitOn(dir, 'task/b', { [ENGINE]: 'A\nb\nc\n' });
  reviewed(dir, 'main', 'task/b');
  commitOn(dir, 'task/b', { [ENGINE]: 'A\nB\nc\n' });
  const reviewedTree = tree(dir, 'task/b~1');
  const result = tree(dir, 'task/b');
  const line = refusedMerge(dir, 'task/b', { HARNESS_BINDINGS: LOOSE_FILE, HARNESS_BINDINGS_REF: 'task/b' });
  assert.strictEqual(line, `Landing: ${result.slice(0, 12)} RE-REVIEW — critical paths changed beyond the reviewed content: ${ENGINE} → second-family-adversarial --base ${reviewedTree} over git diff ${reviewedTree} ${result} -- ${ENGINE}, on the branch with the mainline merged in. Re-review the delta it names on the branch, or ask the owner to merge it.`);
  assert.deepStrictEqual(denies(dir).map((e) => e.rule), ['landing-check']);
  // the delta read, the same merge lands
  reviewed(dir, 'task/b~1', 'task/b');
  const r = git(dir, ['merge', '--no-ff', '-m', 'land task/b', 'task/b']);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(ok(dir, ['rev-parse', 'main^1']), base);
});

test("refused: a branch that loosens its own CRITICAL in .agents/harness.json is judged by the base's bindings, its edit to the critical file named as unread", () => {
  const dir = repo();
  const base = ok(dir, ['rev-parse', 'main']);
  // the loosening alone, reviewed; then the critical edit, which the branch's own bindings call non-critical
  commitOn(dir, 'task/c', { '.agents/harness.json': `${JSON.stringify(LOOSE_JSON, null, 2)}\n` });
  reviewed(dir, 'main', 'task/c');
  commitOn(dir, 'task/c', { [ENGINE]: 'A\nb\nc\n' });
  const result = tree(dir, 'task/c');
  const line = refusedMerge(dir, 'task/c', { HARNESS_BINDINGS: LOOSE_FILE, HARNESS_BINDINGS_REF: 'task/c' });
  assert.strictEqual(line, `Landing: ${result.slice(0, 12)} NONE — a guard, a gate or a reviewed block changed (.agents/harness.json): the owner merges, after a second-family-adversarial --base ${base} over the critical paths no review read: ${ENGINE}. Re-review the delta it names on the branch, or ask the owner to merge it.`);
  assert.deepStrictEqual(denies(dir).map((e) => e.rule), ['landing-check']);
  // the owner's merge is the way in
  const r = git(dir, ['merge', '--no-ff', '-m', 'land task/c', 'task/c'], OWNER);
  assert.strictEqual(r.status, 0, r.stderr);
});

// ---- G: a guard that fails with no REFUSE line is guard-error; the find_registry exit is marked ----
test('ruleOf: no REFUSE line is guard-error with the first stderr line (a shell error, exit 127); a REFUSE line keeps its rule', () => {
  const out = node(`
    import { ruleOf, runGuard } from ${JSON.stringify(rtUrl('git-hooks/common.mjs'))};
    const cases = ['sh: 1: x: not found\\n', '\\nwarning: x\\n', '', 'harness guard: REFUSE - mainline-rewind: x\\n', 'note\\nharness guard: REFUSE - task T-1 is held in another checkout\\n'];
    const missing = await runGuard({ name: 'pre-commit', script: 'qzx_no_such_command_g\\n', cwd: ${JSON.stringify(TMP)} });
    process.stdout.write(JSON.stringify({ rules: cases.map((s) => ruleOf(s)), code: missing.code, missing: ruleOf(missing.stderr) }));
  `);
  const { rules, code, missing } = JSON.parse(out);
  assert.deepStrictEqual(rules, [
    { rule: 'guard-error', reason: 'sh: 1: x: not found' },
    { rule: 'guard-error', reason: 'warning: x' },
    { rule: 'guard-error', reason: '' },
    { rule: 'mainline-rewind', reason: 'mainline-rewind: x' },
    { rule: 'scope', reason: 'task T-1 is held in another checkout' },
  ]);
  assert.strictEqual(code, 127);
  assert.strictEqual(missing.rule, 'guard-error');
  assert.match(missing.reason, /qzx_no_such_command_g/);
});

test('the guard run outside the working tree refuses with a mark, which ruleOf names outside-worktree', () => {
  const dir = tmpDir('outside');
  ok(dir, ['init', '-q']);
  const r = run('/bin/sh', [path.join(SKILL, 'templates', 'harness-guard.sh')], { cwd: path.join(dir, '.git') });
  assert.strictEqual(r.status, 1, r.stderr);
  const line = 'harness guard: REFUSE - git ran outside the working tree (inside .git, or with --git-dir or GIT_DIR from another directory), where the guard cannot find the registry. Run git from the working tree.';
  assert.strictEqual(r.stderr, `${line}\n`);
  const rule = node(`
    import { ruleOf } from ${JSON.stringify(rtUrl('git-hooks/common.mjs'))};
    process.stdout.write(ruleOf(${JSON.stringify(r.stderr)}).rule);
  `);
  assert.strictEqual(rule, 'outside-worktree');
});
