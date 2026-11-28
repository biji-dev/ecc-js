// harness-bootstrap commit-guard tests (generated YYYY-MM-DD). Run: node --test scripts/lib/harness-guard.test.mjs
// [M] mechanism (ships as-is): every test. They test the INSTALLED guard, never a copy: each case
// is a throwaway repo whose pre-commit, pre-merge-commit and reference-transaction exec it, the way git runs it, with
// this project's REGISTRY, ID_PATTERN, SCOPE and MAINLINE read from the guard itself. No other hook
// of the project runs there, and no GIT_* variable or global config reaches it. What lands on the
// mainline is the flow's (sync the mainline in, a green full run, then merge): the cases show a merge
// and a fast-forward pass with no review, and a rewind or a deletion of the mainline is refused.
// [B] binding: GUARD, MERGE_GUARD and REF_GUARD (the guard scripts the three hooks run, relative to the
// repo root), HOOK_FILES (the hook files git runs for them), MAINLINE (the guard's expected MAINLINE: a binding
// that is itself a control has its expected literal here) and IDS (the plan's ids; empty in change
// mode, where branches carry none).
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';

// [B] .githooks/pre-commit, .githooks/pre-merge-commit and .githooks/reference-transaction with no hook
// manager; with husky or lefthook, the one script every hook calls (.githooks/harness-guard.sh) for all three.
const GUARD = '.githooks/pre-commit';
const MERGE_GUARD = '.githooks/pre-merge-commit';
const REF_GUARD = '.githooks/reference-transaction';
// [B] The files git runs for pre-commit, pre-merge-commit and reference-transaction, each the guard
// itself or running GUARD as its first command (reference-transaction passing "$@" and its stdin on):
// GUARD, MERGE_GUARD and REF_GUARD with no hook manager; with husky,
// ['.husky/pre-commit', '.husky/pre-merge-commit', '.husky/reference-transaction'].
const HOOK_FILES = ['.githooks/pre-commit', '.githooks/pre-merge-commit', '.githooks/reference-transaction'];
// [B] The branch lands merge into, as the guard's MAINLINE must read; the throwaway repos use it too.
const MAINLINE = 'main';
// [B] The guard's lock scope, as its SCOPE must read: checkout, one lock per checkout (worktree).
const EXPECTED_SCOPE = 'checkout';
// [B] Every id shape the plan uses: ID_PATTERN must take each one whole (commit-guard.md).
const IDS = [];

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SOURCE = fs.readFileSync(path.join(ROOT, GUARD), 'utf8');
const binding = (name) => new RegExp(`^${name}=(["']?)(.*?)\\1(?:\\s|$)`, 'm').exec(SOURCE)?.[2];
const REGISTRY = binding('REGISTRY');
const ID_PATTERN = binding('ID_PATTERN') ?? '';
const SCOPE = binding('SCOPE');

const ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
Object.assign(ENV, { GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' });

const dirs = [];
after(() => {
  for (const d of dirs) fs.rmSync(d, { recursive: true, force: true });
});
const tmp = (prefix) => {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  dirs.push(d);
  return d;
};
const git = (cwd, ...args) => spawnSync('git', args, { cwd, encoding: 'utf8', env: ENV });
const head = (d) => git(d, 'rev-parse', 'HEAD').stdout.trim();
// git with the hooks off, for a fixture step that is not the action a test checks (every ref update
// runs the reference-transaction hook), and the owner's own way past a refusal, in their own terminal.
const setup = (cwd, args, env = {}) => spawnSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd, encoding: 'utf8', env: { ...ENV, ...env } });

/** The hooks directory every throwaway repo runs (absolute), each hook exec'ing the installed guard. Written once: a new executable's first run can cost a scan. */
let HOOKS = '';
function hooksDir() {
  if (HOOKS) return HOOKS;
  HOOKS = tmp('harness-guard-hooks-');
  for (const [name, target] of [['pre-commit', GUARD], ['pre-merge-commit', MERGE_GUARD], ['reference-transaction', REF_GUARD]]) {
    fs.writeFileSync(path.join(HOOKS, name), `#!/bin/sh\nexec "${path.join(ROOT, target)}" "$@"\n`, { mode: 0o755 });
  }
  return HOOKS;
}

/** A repo with one commit on main, then hooks that exec the installed guard (`gitDir`: its git directory kept there, apart from the checkout). */
function repo({ gitDir } = {}) {
  const d = tmp('harness-guard-repo-');
  const hooks = hooksDir();
  git(d, 'init', '-q', '-b', MAINLINE, ...(gitDir ? [`--separate-git-dir=${gitDir}`] : []));
  git(d, 'config', 'commit.gpgsign', 'false');
  fs.writeFileSync(path.join(d, 'a.txt'), '0\n');
  git(d, 'add', 'a.txt');
  assert.equal(git(d, 'commit', '-q', '-m', 'init').status, 0, 'the first commit, before the hooks are on');
  git(d, 'config', 'core.hooksPath', hooks);
  return d;
}

/** The registry: row 0, then the held rows ([unit, branch, worktree], Worktree `main` by default), inside the active markers. */
function registry(d, rows, markers = true) {
  const held = rows.map(([unit, branch, wt = 'main'], i) => `| ${i + 1} | ${unit} | 2 implement | ${branch} | ${wt} | | 2026-10-26T00:00:00Z |`);
  const table = ['| # | Unit | Step | Branch | Worktree | Resources | Claimed (UTC) |', '|---|---|---|---|---|---|---|', '| 0 | mainline, never claimed | | | main | | |', ...held].join('\n');
  const file = path.join(d, REGISTRY);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, markers ? `<!-- harness:active -->\n${table}\n<!-- /harness:active -->\n` : `${table}\n`);
}

/** Stages one more line of `file` and commits it; `moved` says whether HEAD moved. */
function commit(d, msg, file = 'a.txt') {
  fs.appendFileSync(path.join(d, file), `${msg}\n`);
  git(d, 'add', file);
  const before = head(d);
  const r = git(d, 'commit', '-q', '-m', msg);
  return { ...r, moved: head(d) !== before };
}

/** The same commit as a fixture step, with the hooks off. */
function seed(d, msg, file = 'a.txt') {
  fs.appendFileSync(path.join(d, file), `${msg}\n`);
  git(d, 'add', file);
  const before = head(d);
  const r = setup(d, ['commit', '-q', '-m', msg]);
  return { ...r, moved: head(d) !== before };
}

const OWNER = 'harness/guard-probe';
const REFUSAL = /: REFUSE - /;
const taskBranch = (id) => `task/${id.toLowerCase()}`;

/** A linked worktree of `d` at .worktrees/probe, on a new `branch`. */
function worktree(d, branch) {
  const wt = path.join(d, '.worktrees', 'probe');
  const r = setup(d, ['worktree', 'add', '-q', wt, '-b', branch]);
  assert.equal(r.status, 0, `git worktree add: ${r.stderr}`);
  return wt;
}

test('the guard is installed as git runs it: executable, and the merge and ref hooks are the same script', () => {
  for (const f of new Set([GUARD, MERGE_GUARD, REF_GUARD])) fs.accessSync(path.join(ROOT, f), fs.constants.X_OK);
  for (const f of [MERGE_GUARD, REF_GUARD]) {
    if (f !== GUARD) assert.equal(fs.readFileSync(path.join(ROOT, f), 'utf8'), SOURCE, `${f} differs from ${GUARD}`);
  }
});

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
// GUARD run so that its refusal fails the hook, nothing else on the line: `exec [sh] GUARD ["$@"]`, or
// `[sh] GUARD ["$@"] || exit` with no argument, `$?` or a non-zero literal.
const call = (n) => `(?:(?:/bin/)?sh\\s+)?(["']?)(?:\\./)?${escape(GUARD)}\\${n}(?:\\s+"\\$@")?`;
const CALLS_GUARD = new RegExp(`^(?:exec\\s+${call(1)}|${call(2)}\\s*\\|\\|\\s*exit(?:\\s+(?:\\$\\?|[1-9][0-9]*))?)$`);

// The reference-transaction hook gets its state as "$1" and its ref lines on stdin: a stub that refuses
// only when both reach it proves the hook file passes them on.
const REF_LINE = '0 1 refs/heads/probe';
const REF_STUB = `#!/bin/sh\nIFS= read -r l\n[ "$1" = prepared ] && [ "$l" = '${REF_LINE}' ] && exit 1\nexit 0\n`;

test('each hook file git runs exists and is the guard, or runs it first and passes its refusal on', () => {
  assert.equal(HOOK_FILES.length, 3, 'HOOK_FILES lists the pre-commit, the pre-merge-commit and the reference-transaction hook file');
  for (const [k, f] of HOOK_FILES.entries()) {
    const ref = k === 2;
    const file = path.join(ROOT, f);
    assert.ok(fs.existsSync(file), `${f} does not exist`);
    // husky v9 runs .husky/<hook> with sh from its .husky/_ stubs; git runs any other hook file itself
    if (!f.startsWith('.husky/')) assert.ok((fs.statSync(file).mode & 0o111) !== 0, `${f} is not executable`);
    const text = fs.readFileSync(file, 'utf8');
    if (text === SOURCE) continue;
    // by behaviour: GUARD stubbed to refuse, the hook run by plain sh (no -e) must fail
    const box = tmp('harness-guard-hookfile-');
    for (const [rel, body, mode] of [[f, text, 0o644], [GUARD, ref ? REF_STUB : '#!/bin/sh\nexit 1\n', 0o755]]) {
      fs.mkdirSync(path.dirname(path.join(box, rel)), { recursive: true });
      fs.writeFileSync(path.join(box, rel), body, { mode });
    }
    const run = spawnSync('sh', ref ? [f, 'prepared'] : [f], { cwd: box, encoding: 'utf8', env: ENV, input: ref ? `${REF_LINE}\n` : '' });
    assert.notEqual(run.status, 0, ref
      ? `${f} exits 0 when ${GUARD} refuses a prepared transaction: it does not pass "$@" and its stdin to the guard, or not the refusal`
      : `${f} exits 0 when ${GUARD} refuses: it does not pass the refusal on`);
    const first = text.split('\n').map((l) => l.trim()).find((l) => l !== '' && !l.startsWith('#'));
    assert.match(first ?? '', CALLS_GUARD, `${f} does not run ${GUARD} as its first command (it runs: ${first ?? 'nothing'})`);
  }
});

test('the bindings: REGISTRY is set, SCOPE and MAINLINE are the expected ones, and ID_PATTERN takes every id whole', () => {
  assert.ok(REGISTRY, `no REGISTRY= line in ${GUARD}`);
  assert.equal(SCOPE, EXPECTED_SCOPE, `${GUARD} binds SCOPE to ${SCOPE}, not ${EXPECTED_SCOPE}`);
  assert.equal(binding('MAINLINE'), MAINLINE, `${GUARD} binds MAINLINE to ${binding('MAINLINE')}, not ${MAINLINE}`);
  if (ID_PATTERN === '') assert.deepEqual(IDS, [], 'IDS lists ids but ID_PATTERN is empty');
  else assert.ok(IDS.length > 0, 'ID_PATTERN is set but IDS lists no id to hold it to');
  // the guard's own extraction: uppercase the branch, first grep -oE match
  const extract = (branch) => spawnSync('sh', ['-c', 'printf "%s\\n" "$B" | tr "[:lower:]" "[:upper:]" | grep -oE "$P" | head -n 1'], { encoding: 'utf8', env: { ...ENV, B: branch, P: ID_PATTERN } }).stdout.trim();
  for (const id of IDS) {
    const got = extract(taskBranch(id));
    assert.equal(got, id.toUpperCase(), `ID_PATTERN takes '${got}' from ${taskBranch(id)}, not ${id}`);
  }
});

test('no registry, or row 0 alone: every branch commits; with no registry a rewind or a deletion of the mainline is still refused', () => {
  const d = repo();
  assert.equal(commit(d, 'free').moved, true, 'no registry');
  // only the lock needs the registry: mainline-rewind and delete-mainline run without one
  const before = head(d);
  const back = git(d, 'reset', '-q', '--hard', 'HEAD~1');
  assert.notEqual(back.status, 0, `a rewind of ${MAINLINE} with no registry went through: ${back.stderr}`);
  assert.match(back.stderr, /: REFUSE - mainline-rewind: /);
  assert.equal(head(d), before, `${MAINLINE} moved`);
  setup(d, ['reset', '-q', '--hard']);
  setup(d, ['switch', '-q', '-c', 'other']);
  const del = git(d, 'branch', '-D', MAINLINE);
  assert.notEqual(del.status, 0, `${MAINLINE} was deleted with no registry: ${del.stderr}`);
  assert.match(del.stderr, /: REFUSE - delete-mainline: /);
  assert.equal(git(d, 'rev-parse', '-q', '--verify', `refs/heads/${MAINLINE}`).stdout.trim(), before, `${MAINLINE} changed`);
  setup(d, ['switch', '-q', MAINLINE]);
  registry(d, []);
  for (const branch of [MAINLINE, OWNER]) {
    git(d, 'switch', '-q', '-C', branch);
    const r = commit(d, branch);
    assert.equal(r.moved, true, `${branch} with row 0 alone: ${r.stderr}`);
  }
});

test('a registry without its active markers is refused', () => {
  const d = repo();
  registry(d, [['probe', OWNER]], false);
  const r = commit(d, 'x');
  assert.equal(r.moved, false);
  assert.match(r.stderr, /harness:active/);
});

test('the run that holds a row commits on its branch; the mainline and any other branch are refused meanwhile', () => {
  const d = repo();
  registry(d, [['probe', OWNER]]);
  assert.equal(setup(d, ['switch', '-q', '-c', OWNER]).status, 0);
  const own = commit(d, 'owner');
  assert.equal(own.moved, true, own.stderr);
  for (const branch of [MAINLINE, 'other/branch']) {
    setup(d, ['switch', '-q', '-C', branch]);
    const r = commit(d, branch);
    assert.equal(r.moved, false, `${branch} committed while ${OWNER} holds the row`);
    assert.match(r.stderr, REFUSAL);
  }
});

test('a clean merge onto the mainline while a row is held is refused by the merge hook; released, it goes through', () => {
  const d = repo();
  setup(d, ['switch', '-q', '-c', OWNER]);
  seed(d, 'owner work', 'b.txt');
  setup(d, ['switch', '-q', MAINLINE]);
  seed(d, 'mainline moved');
  registry(d, [['probe', OWNER]]);
  const before = head(d);
  const m = git(d, 'merge', '--no-ff', '-q', '-m', 'merge', OWNER);
  assert.notEqual(m.status, 0, 'a --no-ff merge onto main while a row is held');
  assert.match(m.stderr, REFUSAL);
  assert.equal(head(d), before);
  setup(d, ['merge', '--abort']);
  fs.rmSync(path.join(d, REGISTRY));
  const r = git(d, 'merge', '--no-ff', '-q', '-m', 'merge', OWNER);
  assert.equal(r.status, 0, r.stderr);
});

test('a row that locks a linked worktree: under checkout the main checkout commits and the worktree refuses another branch; under repo the mainline is refused', () => {
  const d = repo();
  const wt = worktree(d, OWNER);
  registry(d, [['probe', OWNER, '.worktrees/probe']]);
  const own = commit(wt, 'owner');
  assert.equal(own.moved, true, `the owner in its worktree: ${own.stderr}`);
  const main = commit(d, 'mainline');
  if (SCOPE === 'checkout') {
    assert.equal(main.moved, true, `SCOPE=checkout: the main checkout was refused for a row that locks .worktrees/probe: ${main.stderr}`);
    setup(wt, ['switch', '-q', '-c', 'other/branch']);
    const other = commit(wt, 'other');
    assert.equal(other.moved, false, 'SCOPE=checkout: another branch committed in the worktree the row locks');
    assert.match(other.stderr, REFUSAL);
  } else {
    assert.equal(main.moved, false, 'SCOPE=repo: the mainline committed while a row is held');
    assert.match(main.stderr, REFUSAL);
  }
});

test('merging a branch that still holds a row is refused, naming it; once its row is released it merges', () => {
  const d = repo();
  const wt = worktree(d, OWNER);
  seed(wt, 'owner work', 'b.txt');
  seed(d, 'mainline moved');
  registry(d, [['probe', OWNER, '.worktrees/probe']]);
  const before = head(d);
  const m = git(d, 'merge', '--no-ff', '-q', '-m', 'merge', OWNER);
  assert.notEqual(m.status, 0, `SCOPE=${SCOPE}: a --no-ff merge of ${OWNER} went through while its row is held`);
  assert.ok(m.stderr.includes(`'${OWNER}', which still holds a row`), `the refusal does not name ${OWNER} as still holding a row: ${m.stderr}`);
  assert.equal(head(d), before);
  setup(d, ['merge', '--abort']);
  registry(d, []);
  const r = git(d, 'merge', '--no-ff', '-q', '-m', 'merge', OWNER);
  assert.equal(r.status, 0, `released, the merge is refused: ${r.stderr}`);
});

test("each plan id: its task branch is refused until the id's row is held, then commits", () => {
  const d = repo();
  for (const id of IDS) {
    setup(d, ['switch', '-q', '-C', taskBranch(id)]);
    registry(d, [['probe', OWNER]]);
    const r = commit(d, `${id} without its row`);
    assert.equal(r.moved, false, `${taskBranch(id)} committed with no row for ${id}`);
    assert.match(r.stderr, REFUSAL);
    registry(d, [[id, '']]);
    const own = commit(d, `${id} with its row`);
    assert.equal(own.moved, true, `${id}: ${own.stderr}`);
  }
});

test('the run that holds a row pulls its own branch back, diverged: its own row does not refuse the merge', () => {
  const d = repo();
  const origin = tmp('harness-guard-origin-');
  git(origin, 'init', '-q', '--bare');
  git(d, 'remote', 'add', 'origin', origin);
  registry(d, [['probe', OWNER]]);
  setup(d, ['switch', '-q', '-c', OWNER]);
  assert.equal(seed(d, 'owner work', 'b.txt').moved, true);
  assert.equal(setup(d, ['push', '-q', 'origin', OWNER]).status, 0, 'push');
  // the pushed branch moves on elsewhere: a copy, committed past the hooks, pushed over it
  setup(d, ['switch', '-q', '-c', 'probe/elsewhere']);
  fs.writeFileSync(path.join(d, 'c.txt'), 'elsewhere\n');
  git(d, 'add', 'c.txt');
  assert.equal(setup(d, ['commit', '-q', '--no-verify', '-m', 'elsewhere']).status, 0);
  assert.equal(setup(d, ['push', '-q', 'origin', `probe/elsewhere:${OWNER}`]).status, 0, 'push over it');
  setup(d, ['switch', '-q', OWNER]);
  assert.equal(seed(d, 'owner again', 'b.txt').moved, true);
  const pull = git(d, 'pull', '-q', '--no-rebase', '--no-edit', 'origin', OWNER);
  assert.equal(pull.status, 0, `the owning run's pull of its own branch was refused: ${pull.stderr}`);
  assert.ok(fs.existsSync(path.join(d, 'c.txt')), 'the pull merged');
});

test("each plan id: a branch carrying the id merges into the id's task branch while its row is held", () => {
  const d = repo();
  for (const id of IDS) {
    setup(d, ['switch', '-q', '-C', taskBranch(id), MAINLINE]);
    registry(d, [[id, '']]);
    assert.equal(seed(d, `${id} work`, 'b.txt').moved, true, `${id}: the owning run's commit`);
    const sub = `${taskBranch(id)}-review`;
    setup(d, ['switch', '-q', '-c', sub]);
    const r = commit(d, `${id} review`, 'c.txt');
    assert.equal(r.moved, true, `${sub} carries ${id}, whose row is held: ${r.stderr}`);
    setup(d, ['switch', '-q', taskBranch(id)]);
    const m = git(d, 'merge', '--no-ff', '-q', '-m', `merge ${sub}`, sub);
    assert.equal(m.status, 0, `the owning run's merge of ${sub} was refused: ${m.stderr}`);
  }
});

// ---- the mainline: what lands is the flow's, so a merge and a fast-forward pass with no review; the
// reference-transaction hook refuses only a rewind or a deletion of the mainline ref, from any directory

const FEATURE = 'feature';
const MAIN_REF = `refs/heads/${MAINLINE}`;
const tip = (d, ref = MAIN_REF) => git(d, 'rev-parse', '-q', '--verify', ref).stdout.trim();
const run = (d, args, env = {}) => spawnSync('git', args, { cwd: d, encoding: 'utf8', env: { ...ENV, ...env } });
const REWIND = /: REFUSE - mainline-rewind: /;
const DELETE = /: REFUSE - delete-mainline: /;
const OWNER_LINE = `Only the owner rewinds or deletes ${MAINLINE}: ask the owner.`;

/** Writes `rel` with `text` and commits it on the current branch, a fixture step with the hooks off. */
function commitFile(d, rel, text) {
  fs.mkdirSync(path.dirname(path.join(d, rel)), { recursive: true });
  fs.writeFileSync(path.join(d, rel), text);
  git(d, 'add', rel);
  const r = setup(d, ['commit', '-q', '-m', `edit ${rel}`]);
  assert.equal(r.status, 0, `commit ${rel}: ${r.stderr}`);
}

/**
 * A repo whose mainline has two commits and whose FEATURE branch is one commit ahead of it, the registry
 * holding row 0 alone, back on the mainline (`gitDir`: the git directory kept apart from the checkout).
 */
function ahead({ gitDir } = {}) {
  const d = repo({ gitDir });
  registry(d, []);
  commitFile(d, 'b.txt', 'mainline\n');
  setup(d, ['switch', '-q', '-c', FEATURE]);
  commitFile(d, 'src/feature.js', 'export const x = 1;\n');
  setup(d, ['switch', '-q', MAINLINE]);
  return d;
}

// A refused rewind or deletion: git aborts the transaction, the ref keeps `before` ('' for one that was
// absent), and the refusal ends with the owner line and names no way past it.
function assertRefused(d, r, rule, before) {
  assert.notEqual(r.status, 0, `${MAINLINE} was rewound or deleted: ${r.stderr}`);
  assert.match(r.stderr, rule);
  const line = r.stderr.split('\n').find((l) => REFUSAL.test(l)) ?? '';
  assert.ok(line.endsWith(OWNER_LINE), `the refusal does not end "${OWNER_LINE}": ${line}`);
  for (const way of ['HARNESS_LANDING', 'hooksPath', '--no-verify']) assert.ok(!r.stderr.includes(way), `the refusal names ${way}: ${r.stderr}`);
  assert.equal(tip(d), before, `${MAINLINE} changed`);
}

test('merge: a --no-ff merge onto the mainline with no review recorded goes through; a committed review gate that refuses everything never runs', () => {
  const d = ahead();
  const ran = path.join(tmp('harness-guard-gate-'), 'ran');
  commitFile(d, 'scripts/review-gate.mjs', `import fs from 'node:fs';\nfs.writeFileSync(${JSON.stringify(ran)}, 'ran');\nprocess.stdout.write('Landing: x REFUSE\\n');\nprocess.exit(1);\n`);
  const before = tip(d);
  const m = run(d, ['merge', '--no-ff', '-q', '-m', `merge ${FEATURE}`, FEATURE]);
  assert.equal(m.status, 0, `the merge was refused: ${m.stderr}`);
  assert.equal(tip(d, `${MAIN_REF}^1`), before, 'the mainline before is the first parent');
  assert.equal(tip(d, `${MAIN_REF}^2`), tip(d, `refs/heads/${FEATURE}`), 'the branch is the second parent');
  assert.ok(!fs.existsSync(ran), 'a review gate ran');
});

test('merge: a squash merge and a conflicted merge, each concluded by git commit on the mainline, go through with no review', () => {
  const d = ahead();
  assert.equal(setup(d, ['merge', '--squash', '-q', FEATURE]).status, 0, 'git merge --squash');
  const s = git(d, 'commit', '-q', '-m', 'squash');
  assert.equal(s.status, 0, `the squash commit was refused: ${s.stderr}`);
  const c = ahead();
  setup(c, ['switch', '-q', FEATURE]);
  commitFile(c, 'a.txt', 'branch\n');
  setup(c, ['switch', '-q', MAINLINE]);
  commitFile(c, 'a.txt', 'mainline\n');
  assert.notEqual(setup(c, ['merge', '--no-ff', '-q', '-m', `merge ${FEATURE}`, FEATURE]).status, 0, 'the merge was meant to conflict on a.txt');
  fs.writeFileSync(path.join(c, 'a.txt'), 'resolved\n');
  git(c, 'add', 'a.txt');
  const r = git(c, 'commit', '-q', '--no-edit');
  assert.equal(r.status, 0, `the commit that concludes the merge was refused: ${r.stderr}`);
  assert.equal(tip(c, `${MAIN_REF}^2`), tip(c, `refs/heads/${FEATURE}`), 'a merge commit');
});

test('move: a fast-forward of the mainline passes: merge --ff-only, pull --ff-only, update-ref, reset --hard, branch -f and a fetch into it', () => {
  for (const [label, args, from] of [
    ['merge --ff-only', () => ['merge', '--ff-only', '-q', FEATURE]],
    ['pull --ff-only from the repository itself', (d) => ['pull', '-q', '--ff-only', d, FEATURE]],
    ['update-ref', () => ['update-ref', MAIN_REF, FEATURE]],
    ['reset --hard', () => ['reset', '-q', '--hard', FEATURE]],
    ['branch -f from the branch checked out', () => ['branch', '-f', MAINLINE, FEATURE], FEATURE],
    ['fetch from a path into the mainline', (d) => ['fetch', '-q', d, `${FEATURE}:${MAINLINE}`], FEATURE],
  ]) {
    const d = ahead();
    if (from) setup(d, ['switch', '-q', from]);
    const r = run(d, args(d));
    assert.equal(r.status, 0, `${label} was refused: ${r.stderr}`);
    assert.equal(tip(d), tip(d, `refs/heads/${FEATURE}`), `${label}: ${MAINLINE} did not move`);
  }
});

test('move: a rewind of the mainline (reset --hard HEAD~1) is refused, naming no way past it; with the hooks off, as the owner runs it, it rewinds', () => {
  const d = ahead();
  const before = tip(d);
  const back = tip(d, `${MAINLINE}~1`);
  assertRefused(d, run(d, ['reset', '-q', '--hard', 'HEAD~1']), REWIND, before);
  const own = setup(d, ['reset', '-q', '--hard', 'HEAD~1']);
  assert.equal(own.status, 0, `the rewind with the hooks off: ${own.stderr}`);
  assert.equal(tip(d), back);
});

test('move: an amend of the mainline tip is refused (mainline-rewind)', () => {
  const d = ahead();
  const c = commit(d, 'cold');
  assert.equal(c.moved, true, `a commit on ${MAINLINE}: ${c.stderr}`);
  assertRefused(d, run(d, ['commit', '-q', '--amend', '-m', 'x']), REWIND, tip(d));
});

test('move: reset --hard of the mainline to a commit on another line of history is refused (mainline-rewind)', () => {
  const d = ahead();
  setup(d, ['switch', '-q', '-c', 'side', `${MAINLINE}~1`]);
  commitFile(d, 'side.txt', 'side\n');
  setup(d, ['switch', '-q', MAINLINE]);
  assertRefused(d, run(d, ['reset', '-q', '--hard', 'side']), REWIND, tip(d));
});

test('move: git branch -m of the mainline to another name is refused (delete-mainline)', () => {
  const d = ahead();
  assertRefused(d, run(d, ['branch', '-m', 'other']), DELETE, tip(d));
});

test('move: git pack-refs --all and git gc pass and keep the mainline', () => {
  const d = ahead();
  const before = tip(d);
  const lands = tip(d, `refs/heads/${FEATURE}`);
  const p = run(d, ['pack-refs', '--all']);
  assert.equal(p.status, 0, `git pack-refs --all: ${p.stderr}`);
  const g = run(d, ['gc', '-q']);
  assert.equal(g.status, 0, `git gc: ${g.stderr}`);
  assert.equal(tip(d), before);
  assert.equal(tip(d, `refs/heads/${FEATURE}`), lands);
});

test('move: update-ref -d of the mainline after pack-refs --all --no-prune (loose and packed at the tip) is refused (delete-mainline)', () => {
  const d = ahead();
  setup(d, ['switch', '-q', FEATURE]);
  assert.equal(setup(d, ['pack-refs', '--all', '--no-prune']).status, 0, 'git pack-refs --all --no-prune');
  assert.ok(fs.existsSync(path.join(d, '.git', 'refs', 'heads', MAINLINE)), `the loose ${MAINLINE} was pruned`);
  assertRefused(d, run(d, ['update-ref', '-d', MAIN_REF]), DELETE, tip(d));
});

test('replace and graft: a replacement or a graft that makes a rewind read as a fast-forward is still refused (mainline-rewind)', () => {
  const d = ahead();
  setup(d, ['switch', '-q', '-c', 'side', `${MAINLINE}~1`]);
  commitFile(d, 'side.txt', 'side\n');
  setup(d, ['switch', '-q', MAINLINE]);
  const before = tip(d);
  const side = tip(d, 'refs/heads/side');
  // a replacement of side whose parent is the mainline tip: git reads the mainline as side's ancestor
  assert.equal(setup(d, ['replace', '--graft', side, before]).status, 0, 'git replace --graft');
  assert.equal(run(d, ['merge-base', '--is-ancestor', before, side]).status, 0, 'the replacement hides the rewind from git');
  assertRefused(d, run(d, ['update-ref', MAIN_REF, side]), REWIND, before);
  assert.equal(setup(d, ['replace', '-d', side]).status, 0, 'git replace -d');
  // the same through a grafts file
  fs.mkdirSync(path.join(d, '.git', 'info'), { recursive: true });
  fs.writeFileSync(path.join(d, '.git', 'info', 'grafts'), `${side} ${before}\n`);
  assert.equal(run(d, ['merge-base', '--is-ancestor', before, side]).status, 0, 'the graft hides the rewind from git');
  assertRefused(d, run(d, ['update-ref', MAIN_REF, side]), REWIND, before);
});

/** A bin directory that holds the tools git and the guard run, and no node; `git` runs a command with it as PATH. */
function noNode() {
  const bin = tmp('harness-guard-bin-');
  for (const tool of ['git', 'sh', 'awk', 'grep', 'sed', 'tr', 'head', 'tail', 'cut', 'basename', 'cat']) {
    const at = spawnSync('sh', ['-c', `command -v ${tool}`], { encoding: 'utf8', env: ENV }).stdout.trim();
    if (at.startsWith('/')) fs.symlinkSync(at, path.join(bin, tool));
  }
  const env = { ...ENV, PATH: bin };
  assert.notEqual(spawnSync('sh', ['-c', 'command -v node'], { encoding: 'utf8', env }).status, 0, 'node is still on the test PATH');
  return (d, args) => spawnSync(path.join(bin, 'git'), args, { cwd: d, encoding: 'utf8', env });
}

test('move: with no node on PATH a branch commit and a fast-forward of the mainline pass, and a rewind is refused: the guard runs no node', () => {
  const d = ahead();
  const nn = noNode();
  setup(d, ['switch', '-q', FEATURE]);
  fs.writeFileSync(path.join(d, 'c.txt'), 'branch\n');
  git(d, 'add', 'c.txt');
  const c = nn(d, ['commit', '-q', '-m', 'branch work']);
  assert.equal(c.status, 0, `a commit on ${FEATURE} with no node: ${c.stderr}`);
  setup(d, ['switch', '-q', MAINLINE]);
  const m = nn(d, ['merge', '--ff-only', '-q', FEATURE]);
  assert.equal(m.status, 0, `the fast-forward with no node: ${m.stderr}`);
  assert.equal(tip(d), tip(d, `refs/heads/${FEATURE}`));
  assertRefused(d, nn(d, ['reset', '-q', '--hard', 'HEAD~1']), REWIND, tip(d));
});

test('move: deleting the mainline is refused; with the hooks off the owner deletes it; creating it again passes', () => {
  const d = ahead();
  setup(d, ['switch', '-q', FEATURE]);
  assertRefused(d, run(d, ['update-ref', '-d', MAIN_REF]), DELETE, tip(d));
  assert.equal(setup(d, ['update-ref', '-d', MAIN_REF]).status, 0, 'the deletion with the hooks off');
  assert.equal(tip(d), '');
  const r = run(d, ['update-ref', MAIN_REF, FEATURE]);
  assert.equal(r.status, 0, `creating ${MAINLINE} again was refused: ${r.stderr}`);
  assert.equal(tip(d), tip(d, `refs/heads/${FEATURE}`));
});

// git's files backend renames in steps: the old name goes first, then the mainline, so the refusal comes
// after the old name is gone. The refusal names the command that brings it back.
test('move: git branch -M of another branch onto the mainline is refused (delete-mainline) and names the restore command', () => {
  const d = ahead();
  setup(d, ['switch', '-q', FEATURE]);
  const old = tip(d, `refs/heads/${FEATURE}`);
  const before = tip(d);
  const r = run(d, ['branch', '-M', MAINLINE]);
  assertRefused(d, r, DELETE, before);
  const m = new RegExp(`: REFUSE - delete-mainline: .* git already removed ${FEATURE}; git branch ${FEATURE} ([0-9a-f]{40}) restores it\\.`).exec(r.stderr);
  assert.ok(m, `the refusal does not name the restore command: ${r.stderr}`);
  assert.equal(m[1], old, `the restore command names another commit than the old tip of ${FEATURE}`);
  const back = run(d, ['branch', FEATURE, m[1]]);
  assert.equal(back.status, 0, `git branch ${FEATURE} ${m[1]}: ${back.stderr}`);
  assert.equal(tip(d, `refs/heads/${FEATURE}`), old);
});

// ---- a move made from outside the working tree: the hook reads only refs, so it decides the same from
// inside .git, with --git-dir or GIT_DIR, and in a bare repository (the hooks path is absolute, so git runs it)

test('outside: from inside .git, under .git, with GIT_DIR or --git-dir from another directory, or -c core.bare=true, a rewind is refused and a fast-forward passes', () => {
  for (const [label, at, pre, env] of [
    ['inside .git', (d) => path.join(d, '.git'), [], () => ({})],
    ['under .git', (d) => path.join(d, '.git', 'refs'), [], () => ({})],
    ['GIT_DIR from another directory', () => tmp('harness-guard-elsewhere-'), [], (d) => ({ GIT_DIR: path.join(d, '.git') })],
    ['GIT_DIR and GIT_WORK_TREE from another directory', () => tmp('harness-guard-elsewhere-'), [], (d) => ({ GIT_DIR: path.join(d, '.git'), GIT_WORK_TREE: d })],
    ['--git-dir from another directory', () => tmp('harness-guard-elsewhere-'), (d) => [`--git-dir=${path.join(d, '.git')}`], () => ({})],
    ['-c core.bare=true inside .git', (d) => path.join(d, '.git'), () => ['-c', 'core.bare=true'], () => ({})],
  ]) {
    const d = ahead();
    const before = tip(d);
    const words = typeof pre === 'function' ? pre(d) : pre;
    const cwd = at(d);
    const back = run(cwd, [...words, 'update-ref', MAIN_REF, tip(d, `${MAINLINE}~1`)], env(d));
    assert.notEqual(back.status, 0, `${label}: the rewind went through`);
    assertRefused(d, back, REWIND, before);
    const ff = run(cwd, [...words, 'update-ref', MAIN_REF, tip(d, `refs/heads/${FEATURE}`)], env(d));
    assert.equal(ff.status, 0, `${label}: the fast-forward was refused: ${ff.stderr}`);
    assert.equal(tip(d), tip(d, `refs/heads/${FEATURE}`), `${label}: ${MAINLINE} did not move`);
  }
});

test('outside: in a bare clone and from a separate git directory, a rewind is refused and a fast-forward passes', () => {
  const d = ahead();
  const bare = path.join(tmp('harness-guard-bare-'), 'b.git');
  assert.equal(setup(path.dirname(bare), ['clone', '-q', '--bare', d, bare]).status, 0, 'clone --bare');
  assert.equal(git(bare, 'config', 'core.hooksPath', hooksDir()).status, 0);
  const front = tip(d, `refs/heads/${FEATURE}`);
  const before = tip(bare);
  assertRefused(bare, run(bare, ['update-ref', MAIN_REF, tip(bare, `${MAINLINE}~1`)]), REWIND, before);
  const ff = run(bare, ['update-ref', MAIN_REF, front]);
  assert.equal(ff.status, 0, `the bare repository's fast-forward was refused: ${ff.stderr}`);
  assert.equal(tip(bare), front);
  const gd = path.join(tmp('harness-guard-gitdir-'), 'g');
  const s = ahead({ gitDir: gd });
  for (const cwd of [s, gd]) assertRefused(s, run(cwd, ['update-ref', MAIN_REF, tip(s, `${MAINLINE}~1`)]), REWIND, tip(s));
  const sf = run(gd, ['update-ref', MAIN_REF, tip(s, `refs/heads/${FEATURE}`)]);
  assert.equal(sf.status, 0, `the fast-forward from the separate git directory was refused: ${sf.stderr}`);
});

test('outside: a fetch of the remote mainline into the mainline from a linked worktree passes', () => {
  const d = ahead();
  const origin = path.join(tmp('harness-guard-origin-'), 'o.git');
  assert.equal(git(path.dirname(origin), 'clone', '-q', '--bare', d, origin).status, 0, 'clone --bare');
  assert.equal(git(origin, 'update-ref', MAIN_REF, `refs/heads/${FEATURE}`).status, 0, 'the origin mainline ahead');
  git(d, 'remote', 'add', 'origin', origin);
  setup(d, ['switch', '-q', FEATURE]);
  const wt = worktree(d, 'probe/third');
  const r = run(wt, ['fetch', '-q', 'origin', `${MAINLINE}:${MAINLINE}`]);
  assert.equal(r.status, 0, `git fetch origin ${MAINLINE}:${MAINLINE} from a linked worktree was refused: ${r.stderr}`);
  assert.equal(tip(d), tip(d, `refs/heads/${FEATURE}`));
});
