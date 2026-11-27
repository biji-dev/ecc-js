/**
 * Tests for the harness-bootstrap project tests (skills/harness-bootstrap/templates/scripts/lib):
 * the command-guard, edit-guard, commit-guard, context-budget, session-resume and run-gates suites a project runs
 * against its installed copies. Lays the templates out as an install does, binds the [B] lines a
 * fresh install binds, runs each suite hermetically with its count pinned, then proves each can
 * fail by mutating the installed copy it tests.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const TEMPLATES = path.join(ROOT, 'skills', 'harness-bootstrap', 'templates');

// The number of tests in each shipped suite. Adding or removing a test changes this on purpose.
const SUITES = {
  'command-guard': 25,
  'edit-guard': 14,
  'harness-guard': 65,
  'context-budget': 8,
  'session-resume': 20,
  'run-gates': 49,
};

// Where each template lands in a project (SKILL.md, Phase C).
const LAYOUT = [
  ['command-guard.mjs', '.claude/hooks/command-guard.mjs'],
  ['edit-guard.mjs', '.claude/hooks/edit-guard.mjs'],
  ['context-budget.mjs', '.claude/hooks/context-budget.mjs'],
  ['session-resume.mjs', '.claude/hooks/session-resume.mjs'],
  ['scripts/lib/bindings.mjs', '.claude/hooks/scripts/lib/bindings.mjs'],
  ['harness-guard.sh', '.githooks/pre-commit'],
  ['harness-guard.sh', '.githooks/pre-merge-commit'],
  ['harness-guard.sh', '.githooks/reference-transaction'],
  ['run-gates.sh', 'scripts/run-gates.sh'],
  ['scripts/run-counted.mjs', 'scripts/run-counted.mjs'],
  ['scripts/lib/run-counted-core.mjs', 'scripts/lib/run-counted-core.mjs'],
  // what the guard's landing check runs (scripts/review-gate.mjs --landing) and every file it imports
  ...['review-gate.mjs', 'lib/review-gate-core.mjs', 'lib/bindings.mjs', 'lib/harness-host-core.mjs', 'lib/run-sources.mjs', 'lib/unit-cost-core.mjs', 'lib/unit-step-core.mjs'].map(f => [`scripts/${f}`, `scripts/${f}`]),
  ...Object.keys(SUITES).map(name => [`scripts/lib/${name}.test.mjs`, `scripts/lib/${name}.test.mjs`]),
];

const IDS_LINE = 'const IDS = [];';
const GATE_BLOCK = [
  '# >>> harness:gates [B]',
  "gate lint always 'true'",
  "gate_counted harness full '^COUNTED node [1-9][0-9]* passed' 'node scripts/run-counted.mjs --kind node --min 1 -- node --test --test-reporter=tap scripts/lib/*.test.mjs'",
  '# <<< harness:gates',
].join('\n');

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

const cleanup = [];
// A run that fails or throws removes its copies on exit. A signal skips 'exit', and this file is
// synchronous, so a signal handler would only run at the end: each dir carries its run's pid instead,
// and a run removes the dirs of runs no longer alive (186 were once left in the temp dir).
process.on('exit', () => { for (const dir of cleanup) fs.rmSync(dir, { recursive: true, force: true }); });
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; } };
for (const name of fs.readdirSync(os.tmpdir())) {
  const m = /^harness-project-(?:home-)?(\d+)-[A-Za-z0-9]{6}$/.exec(name);
  if (m && Number(m[1]) !== process.pid && !alive(Number(m[1]))) fs.rmSync(path.join(os.tmpdir(), name), { recursive: true, force: true });
}

function tmp(prefix) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `${prefix}${process.pid}-`)));
  cleanup.push(dir);
  return dir;
}

/** Replace one occurrence in an installed file; `to` is literal text. */
function edit(dir, rel, from, to) {
  const file = path.join(dir, rel);
  const before = fs.readFileSync(file, 'utf8');
  const after = before.replace(from, () => to);
  assert.notStrictEqual(after, before, `${rel}: ${from} is not in the file`);
  fs.writeFileSync(file, after);
}

const GUARD_COPIES = ['.githooks/pre-commit', '.githooks/pre-merge-commit', '.githooks/reference-transaction'];
const TEST_COPY = 'scripts/lib/harness-guard.test.mjs';
// A husky install (commit-guard.md): the guard kept at .githooks/harness-guard.sh and called first from
// .husky/pre-commit, .husky/pre-merge-commit and .husky/reference-transaction, which husky v9 runs with
// sh from .husky/_ (no exec bit needed). core.hooksPath stays unset: the suite runs GUARD itself in its
// throwaway repos and reads the three .husky files it is bound to, so nothing here commits through them.
const HUSKY_CALL = 'sh .githooks/harness-guard.sh || exit 1\n';
// reference-transaction gets its state as "$1" and its ref lines on stdin: the call passes both on.
const HUSKY_REF_CALL = 'sh .githooks/harness-guard.sh "$@" || exit 1\n';
// The hook's next command succeeds anywhere, so a refusal the hook does not pass on ends it with 0.
const HUSKY_REST = 'echo "pre-commit checks passed"\n';
const GUARD_LINES = "const GUARD = '.githooks/pre-commit';\nconst MERGE_GUARD = '.githooks/pre-merge-commit';\nconst REF_GUARD = '.githooks/reference-transaction';";
const HOOK_FILES_LINE = "const HOOK_FILES = ['.githooks/pre-commit', '.githooks/pre-merge-commit', '.githooks/reference-transaction'];";

/**
 * A fresh install in a temp git repo: every template where it lands, the [B] lines bound unless `bind`
 * is false. `variant` 'husky' installs the guard for husky; 'repo' binds SCOPE="repo" in it ('checkout' is the default).
 */
function install({ bind = true, variant = 'default' } = {}) {
  const dir = tmp('harness-project-');
  for (const [from, to] of LAYOUT) {
    fs.mkdirSync(path.dirname(path.join(dir, to)), { recursive: true });
    fs.copyFileSync(path.join(TEMPLATES, from), path.join(dir, to));
  }
  for (const hook of GUARD_COPIES) fs.chmodSync(path.join(dir, hook), 0o755);
  edit(dir, 'scripts/run-gates.sh', /# >>> harness:gates[\s\S]*?# <<< harness:gates/, GATE_BLOCK);
  if (bind) edit(dir, TEST_COPY, IDS_LINE, "const IDS = ['P2-20', 'EP-27', 'CR-025b'];");
  if (variant === 'husky') {
    fs.renameSync(path.join(dir, GUARD_COPIES[0]), path.join(dir, '.githooks/harness-guard.sh'));
    for (const copy of GUARD_COPIES.slice(1)) fs.rmSync(path.join(dir, copy));
    fs.mkdirSync(path.join(dir, '.husky'));
    for (const hook of ['pre-commit', 'pre-merge-commit']) fs.writeFileSync(path.join(dir, '.husky', hook), `${HUSKY_CALL}${HUSKY_REST}`, { mode: 0o644 });
    fs.writeFileSync(path.join(dir, '.husky', 'reference-transaction'), `${HUSKY_REF_CALL}${HUSKY_REST}`, { mode: 0o644 });
    edit(dir, TEST_COPY, GUARD_LINES, "const GUARD = '.githooks/harness-guard.sh';\nconst MERGE_GUARD = '.githooks/harness-guard.sh';\nconst REF_GUARD = '.githooks/harness-guard.sh';");
    edit(dir, TEST_COPY, HOOK_FILES_LINE, "const HOOK_FILES = ['.husky/pre-commit', '.husky/pre-merge-commit', '.husky/reference-transaction'];");
  }
  if (variant === 'repo') {
    for (const hook of GUARD_COPIES) edit(dir, hook, 'SCOPE="checkout"', 'SCOPE="repo"');
    edit(dir, TEST_COPY, "const EXPECTED_SCOPE = 'checkout';", "const EXPECTED_SCOPE = 'repo';");
  }
  const init = spawnSync('git', ['init', '-q', '-b', 'main'], { cwd: dir, encoding: 'utf8' });
  assert.strictEqual(init.status, 0, init.stderr);
  return dir;
}

/** Env with a fresh HOME and no GIT_*, NODE_OPTIONS or NODE_TEST_CONTEXT (node's runner would obey them). */
function hermeticEnv() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key];
  delete env.NODE_OPTIONS;
  delete env.NODE_TEST_CONTEXT;
  env.HOME = tmp('harness-project-home-');
  return env;
}

/** Run one installed suite; `only` keeps the tests whose name matches it (`--test-name-pattern`). */
function runSuite(dir, name, only = null) {
  const pick = only ? [`--test-name-pattern=${only}`] : [];
  return spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...pick, path.join('scripts', 'lib', `${name}.test.mjs`)], {
    cwd: dir,
    encoding: 'utf8',
    env: hermeticEnv(),
    timeout: 300_000,
  });
}

function tapCount(output, key) {
  const match = output.match(new RegExp(`^# ${key} (\\d+)$`, 'm'));
  assert.ok(match, `no "# ${key} <n>" line in the TAP output:\n${output.slice(-600)}`);
  return Number(match[1]);
}

console.log('\nharness project tests: each suite against the installed templates');

function assertAllPass(res, expected) {
  const out = `${res.stdout}${res.stderr}`;
  assert.strictEqual(res.status, 0, out.slice(-1500));
  assert.strictEqual(tapCount(out, 'pass'), expected, 'the suite size changed: update SUITES on purpose');
  for (const key of ['fail', 'cancelled', 'skipped', 'todo']) assert.strictEqual(tapCount(out, key), 0, key);
}

for (const [name, expected] of Object.entries(SUITES)) {
  test(`${name}: all ${expected} pass, none skipped`, () => {
    assertAllPass(runSuite(install(), name), expected);
  });
}

for (const variant of ['husky', 'repo']) {
  test(`harness-guard, ${variant} install: all ${SUITES['harness-guard']} pass, none skipped`, () => {
    assertAllPass(runSuite(install({ variant }), 'harness-guard'), SUITES['harness-guard']);
  });
}

test('harness-guard: a plan-mode guard with no ids bound fails, naming the binding', () => {
  const res = runSuite(install({ bind: false }), 'harness-guard');
  assert.notStrictEqual(res.status, 0);
  assert.match(res.stdout, /ID_PATTERN is set but IDS lists no id to hold it to/);
});

console.log('\nharness project tests: each suite fails on a broken install');

/**
 * Install (the `variant` install when given), break one line of the copy a suite tests (each copy when
 * `rel` lists several, as the two hook copies of the guard), and assert the suite fails (its tests
 * named like `only` when given, so a mutant that one test covers costs one test's time).
 */
function mutantFails(name, rel, from, to, { variant, only = null } = {}) {
  test(`mutant: ${name}`, () => {
    const dir = install({ variant });
    const rels = [].concat(rel);
    for (const r of rels) edit(dir, r, from, to);
    const suite = Object.keys(SUITES).find(s => rels[0].includes(s)) ?? (/^\.(?:githooks|husky)\//.test(rels[0]) ? 'harness-guard' : null);
    const res = runSuite(dir, suite, only);
    assert.notStrictEqual(res.status, 0, `the ${suite} suite passed the mutant`);
    assert.ok(tapCount(`${res.stdout}${res.stderr}`, 'fail') >= 1);
  });
}

mutantFails(
  'a command guard that lets `git merge --no-verify` through',
  '.claude/hooks/command-guard.mjs',
  "if (t === '--no-verify') return true;\n  }\n  return false;",
  "if (t === '--no-verify') return false;\n  }\n  return false;",
);
mutantFails(
  'a commit guard that lets the mainline be deleted, the local half of the push rule MAINLINE names (DEC-43)',
  GUARD_COPIES,
  '        refuse "delete-mainline: this deletes $MAINLINE',
  '        exit 0; refuse "delete-mainline: this deletes $MAINLINE',
  { only: 'a deletion of the mainline' },
);
mutantFails(
  'a command guard whose HOOKS_DIR was rebound, which its own suite would allow',
  '.claude/hooks/command-guard.mjs',
  "export const HOOKS_DIR = '.githooks';",
  "export const HOOKS_DIR = '/dev/null';",
);
mutantFails(
  'an edit guard that ignores a Codex move',
  '.claude/hooks/edit-guard.mjs',
  '(?:Add File|Update File|Delete File|Move to)',
  '(?:Add File|Update File|Delete File)',
);
mutantFails(
  'an edit guard that checks only the lexical path, so a link to a protected path gets through',
  '.claude/hooks/edit-guard.mjs',
  'PATTERNS.some((re) => re.test(rel) || re.test(real))',
  'PATTERNS.some((re) => re.test(rel))',
);
mutantFails(
  'an edit guard that checks only the physical path, so a .env link to an allowed file gets through',
  '.claude/hooks/edit-guard.mjs',
  'PATTERNS.some((re) => re.test(rel) || re.test(real))',
  'PATTERNS.some((re) => re.test(real))',
);
mutantFails(
  'an edit guard that drops `..` from a link target as text, so alias -> jump/../x gets through',
  '.claude/hooks/edit-guard.mjs',
  'head = isAbsolute(target) ? target : `${dirname(head)}${sep}${target}`;',
  'head = resolve(dirname(head), target);',
);
mutantFails(
  'an edit guard that normalises a patch path before its links, so jump/../x gets through',
  '.claude/hooks/edit-guard.mjs',
  'physicalPath(isAbsolute(p) ? p : `${resolve(base)}${sep}${p}`)',
  'physicalPath(resolve(base, p))',
);
mutantFails(
  'an edit guard whose .env pattern is case-sensitive, so .ENV gets through',
  '.claude/hooks/edit-guard.mjs',
  '\\.env)$/i,',
  '\\.env)$/,',
);
mutantFails(
  'an edit guard that reads a Codex patch header only at column 0, so an indented one gets through',
  '.claude/hooks/edit-guard.mjs',
  '/^\\s*\\*\\*\\* (?:',
  '/^\\*\\*\\* (?:',
);
mutantFails(
  'an edit guard with the old .env pattern, which allows .envrc and prod.env and refuses .env.production.example',
  '.claude/hooks/edit-guard.mjs',
  '/(^|\\/)(?:\\.env(?:rc)?(?:[.~_-](?!(?:[^/]*\\.)?(?:example|sample|template)$)[^/]*)?|[^/]+\\.env)$/i',
  '/(^|\\/)\\.env(\\.(?!example$|sample$|template$)[^/]*)?$/i',
);
mutantFails(
  'a commit guard that never refuses the mainline while a row is held',
  '.githooks/pre-commit',
  'if [ "$lock_here" = 1 ]; then',
  'if false; then',
);
mutantFails(
  'a husky install whose pre-merge-commit no longer calls the guard',
  '.husky/pre-merge-commit',
  HUSKY_CALL,
  '',
  { variant: 'husky' },
);
mutantFails(
  'a husky install whose reference-transaction no longer calls the guard',
  '.husky/reference-transaction',
  HUSKY_REF_CALL,
  '',
  { variant: 'husky' },
);
mutantFails(
  'a husky reference-transaction whose guard call drops "$@", so the state never reaches the guard',
  '.husky/reference-transaction',
  HUSKY_REF_CALL,
  HUSKY_CALL,
  { variant: 'husky' },
);
mutantFails(
  'a husky hook whose guard call is followed by another command, which ends the hook with 0 after a refusal',
  '.husky/pre-merge-commit',
  HUSKY_CALL,
  'sh .githooks/harness-guard.sh\n',
  { variant: 'husky' },
);
mutantFails(
  'a husky hook whose guard call ends `|| exit 0`, which turns a refusal into a pass',
  '.husky/pre-merge-commit',
  HUSKY_CALL,
  'sh .githooks/harness-guard.sh || exit 0\n',
  { variant: 'husky' },
);
mutantFails(
  'a checkout-scope guard that resolves no Worktree cell, so every row locks the main checkout',
  GUARD_COPIES,
  '    if [ "$SCOPE" = "checkout" ]; then\n      resolve "$wt" ||',
  '    if false; then\n      resolve "$wt" ||',
);
mutantFails(
  'a checkout-scope guard without the merge refusal, so the main checkout merges a branch whose row is held',
  GUARD_COPIES,
  'if [ "$merging" = 1 ] && [ -n "$held" ]; then',
  'if false; then',
);
mutantFails(
  'a commit guard whose MAINLINE was rebound, which its own suite would read back',
  GUARD_COPIES,
  'MAINLINE="main"',
  'MAINLINE="trunk"',
);
mutantFails(
  'a context budget that reads past a compaction',
  '.claude/hooks/context-budget.mjs',
  'if (isCompaction(line)) return null;',
  '',
);
mutantFails(
  'a context budget whose GATE_TEXT was rebound, which its own suite would read back',
  '.claude/hooks/context-budget.mjs',
  "export const GATE_TEXT = b('context-budget', 'GATE_TEXT', 150_000);",
  "export const GATE_TEXT = b('context-budget', 'GATE_TEXT', 1_000_000);",
);
mutantFails(
  'a context budget whose WARN default was rebound, which its own suite would read back',
  '.claude/hooks/context-budget.mjs',
  "const WARN = Number(process.env.CONTEXT_BUDGET_WARN ?? b('context-budget', 'WARN', 220_000));",
  "const WARN = Number(process.env.CONTEXT_BUDGET_WARN ?? b('context-budget', 'WARN', 900_000));",
);
mutantFails(
  'a session resume that counts row 0, the mainline, as held',
  '.claude/hooks/session-resume.mjs',
  'if (!/^[1-9][0-9]*$/.test(',
  'if (!/^[0-9]+$/.test(',
);
mutantFails(
  'a session resume that also reads rows outside the marked sections',
  '.claude/hooks/session-resume.mjs',
  'const body = lines.slice(begin + 1, end).filter(',
  'const body = lines.filter(',
);
mutantFails(
  'a session resume whose STATE_DIR was rebound, which its own suite would read back',
  '.claude/hooks/session-resume.mjs',
  "export const STATE_DIR = b('session-resume', 'STATE_DIR', 'docs/plans');",
  "export const STATE_DIR = b('session-resume', 'STATE_DIR', 'docs/state');",
);
mutantFails(
  'a runner that matches the count regex on the coloured log',
  'scripts/run-gates.sh',
  '! strip_csi <"$logfile" | grep -Eq -- "$rx"',
  '! grep -Eq -- "$rx" "$logfile"',
);
mutantFails(
  'a counted gate bound to a regex that takes `COUNTED node 0 passed`',
  'scripts/run-gates.sh',
  "'^COUNTED node [1-9][0-9]* passed'",
  "'^COUNTED node [0-9]+ passed'",
);
mutantFails(
  'a runner whose try_reuse always misses, so nothing is ever reused',
  'scripts/run-gates.sh',
  '  local rec t diff bad\n',
  '  local rec t diff bad\n  return 1\n',
);
mutantFails(
  'a runner that ignores the docs-only pattern',
  'scripts/run-gates.sh',
  'DOCS_RX="${RUN_GATES_DOCS_ONLY-$DOCS_ONLY}"',
  'DOCS_RX=""',
);
mutantFails(
  'a runner whose cache variant leaves NODE_OPTIONS out',
  'scripts/run-gates.sh',
  '|$(hash_str "${NODE_OPTIONS:-}")',
  '',
);
mutantFails(
  'a runner that does not look at the cache again after a lock wait',
  'scripts/run-gates.sh',
  '      if [ "$CACHE_ON" -eq 1 ] && [ "$NO_CACHE" -eq 0 ] && try_reuse; then exit 0; fi',
  '      :',
);
mutantFails(
  'a --since run that no longer skips a full gate',
  'scripts/run-gates.sh',
  'if [ "$MODE" = scoped ] && [ "$gmode" = full ]; then',
  'if false; then',
);

// The known-red baseline: each check the runner makes before it prints KNOWN for a failing gate.
const KNOWN_REDS = { only: 'known reds' };
mutantFails(
  'a runner that prints KNOWN when the branch changed the failing test file',
  'scripts/run-gates.sh',
  String.raw`if printf '%s\n' "$KNOWN_CHANGED" | grep -Fxq -- "$f"; then return 1; fi`,
  ':',
  KNOWN_REDS,
);
mutantFails(
  'a runner that prints KNOWN for a failing test the mainline record lacks',
  'scripts/run-gates.sh',
  String.raw`printf '%s\n' "$rec_ids" | grep -Fxq -- "$id" || return 1`,
  ':',
  KNOWN_REDS,
);
mutantFails(
  'a runner that caches a run with a KNOWN gate',
  'scripts/run-gates.sh',
  '[ "$failed" -eq 0 ] && [ "$known" -eq 0 ] &&',
  '[ "$failed" -eq 0 ] &&',
  KNOWN_REDS,
);
mutantFails(
  'a runner that keeps the mainline record after the gate passes there',
  'scripts/run-gates.sh',
  '    rm -f "$base"\n',
  '    :\n',
  KNOWN_REDS,
);
mutantFails(
  'a runner that reads a FAILED block with other output after it',
  'scripts/run-gates.sh',
  'next} {b = ""} END',
  'next} {} END',
  KNOWN_REDS,
);
mutantFails(
  'a runner that prints KNOWN for a test file the merge base lacks (an ignored one is in no diff)',
  'scripts/run-gates.sh',
  'git cat-file -e "$KNOWN_MB:$f" 2>/dev/null || return 1',
  ':',
  KNOWN_REDS,
);
mutantFails(
  'a runner that reads a record made before the merge base',
  'scripts/run-gates.sh',
  '[ -n "$rec_head" ] && git merge-base --is-ancestor "$KNOWN_MB" "$rec_head" 2>/dev/null || return 1',
  ':',
  KNOWN_REDS,
);
mutantFails(
  "a runner that checks the checkout, not the snapshot, for a tree that moved during a --snapshot run",
  'scripts/run-gates.sh',
  'st=$(git -C "$GATE_DIR" status',
  'st=$(git status',
  KNOWN_REDS,
);

mutantFails(
  'a runner that prints KNOWN for a gate of more than one command',
  'scripts/run-gates.sh',
  '[ "${2#exit }" != "$2" ] && single_counted "$4" || return 1',
  '[ "${2#exit }" != "$2" ] || return 1',
  KNOWN_REDS,
);
mutantFails(
  'a runner that prints KNOWN for a title its file does not spell',
  'scripts/run-gates.sh',
  '[ -n "$needle" ] && grep -Fq -- "$needle" "$GATE_DIR/$f" || return 1',
  ':',
  KNOWN_REDS,
);
mutantFails(
  'a runner that records the reds of a mainline run whose tree moved',
  'scripts/run-gates.sh',
  'if [ "$(git rev-parse -q --verify HEAD 2>/dev/null)" = "$BASE_HEAD" ] && tree_clean; then ok=1; fi',
  'ok=1',
  KNOWN_REDS,
);
mutantFails(
  'a runner that records only with the mainline checked out, never detached at its tip',
  'scripts/run-gates.sh',
  'BASE_HEAD=$(git rev-parse -q --verify HEAD 2>/dev/null) &&',
  '[ "$(git symbolic-ref -q HEAD 2>/dev/null)" = "refs/heads/$MAINLINE_B" ] && BASE_HEAD=$(git rev-parse -q --verify HEAD 2>/dev/null) &&',
  KNOWN_REDS,
);
mutantFails(
  'a runner that records an id with a second " :: "',
  'scripts/run-gates.sh',
  String.raw`  if printf '%s\n' "$ids" | grep -q ' :: .* :: '; then return 1; fi` + '\n',
  '',
  KNOWN_REDS,
);

for (const dir of cleanup) fs.rmSync(dir, { recursive: true, force: true });

console.log(`\nPassed: ${passed}`);
console.log(`Failed: ${failed}`);
process.exit(failed > 0 ? 1 : 0);
