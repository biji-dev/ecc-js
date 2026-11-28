/**
 * Tests for `harness hook <name>` (biji-dev/ecc-js, harness v14 slice S2): runtime/commands/hook.mjs and the
 * session-resume, context-budget and leftover-processes adapters under runtime/hooks/. Each run spawns the
 * runtime's CLI with a temp HOME, a temp HARNESS_HOME, a temp TMPDIR and no HARNESS_BINDINGS, from a temp
 * git repository: the repository's .agents/harness.json binds the template's [B] values, the adapter
 * follows the hook input's cwd, and outside a harness repository each hook is a silent exit 0.
 * leftover-processes runs only under the guard environment of its own suite: nothing is reaped or notified.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, '..', '..');
const SKILL = path.join(ROOT, 'skills', 'harness-bootstrap');
const HARNESS = path.join(SKILL, 'runtime', 'harness.mjs');
const HOOK_CMD = path.join(SKILL, 'runtime', 'commands', 'hook.mjs');
const NAMES = ['session-resume', 'context-budget', 'leftover-processes'];

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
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

// Hermetic: nothing from a host, a hook, git or the developer's settings reaches a run. No /usr/sbin on
// PATH (lsof): leftover-processes cannot read listeners, so it could reap nothing even unguarded.
const HOME = tmp('runtime-hooks-home-');
const TMP = tmp('runtime-hooks-tmp-');
const ENV = {
  HOME,
  HARNESS_HOME: path.join(HOME, 'harness-home'),
  TMPDIR: TMP,
  PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`,
  GIT_CONFIG_GLOBAL: os.devNull,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@example.com',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@example.com',
  CONTEXT_BUDGET_STATE_DIR: TMP,
  // the guard environment of harness-leftover-processes.test.js's runHook
  LEFTOVER_REAP_MINUTES: '100000000',
  LEFTOVER_RUNAWAY: '0',
  LEFTOVER_KILL: '0',
  LEFTOVER_NOTIFY: '0',
  LEFTOVER_HOME: tmp('runtime-hooks-lh-'),
  LEFTOVER_FREE_GB: '100',
};

/** `harness hook ...args` from `cwd` with `input` on stdin: {status, out, err}. */
function hook(args, { cwd, input = '' } = {}) {
  const env = { ...ENV, GIT_CEILING_DIRECTORIES: path.dirname(cwd) };
  for (const k of ['HARNESS_BINDINGS', 'HARNESS_BINDINGS_REF', 'CLAUDE_PROJECT_DIR']) assert.ok(!(k in env), `${k} is set`);
  const r = spawnSync(process.execPath, [HARNESS, 'hook', ...args], { cwd, env, input, encoding: 'utf8', timeout: 30000 });
  return { status: r.status, out: r.stdout, err: r.stderr };
}

function git(cwd, ...args) {
  const r = spawnSync('git', args, { cwd, env: ENV, encoding: 'utf8' });
  assert.strictEqual(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
}

function put(dir, rel, text) {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), typeof text === 'string' ? text : `${JSON.stringify(text, null, 2)}\n`);
}

/** A git repository with one commit and a src/ below it; `harness` is its .agents/harness.json, or none. */
function repo(harness) {
  const top = path.join(tmp('runtime-hooks-repo-'), 'repo');
  fs.mkdirSync(path.join(top, 'src'), { recursive: true });
  git(top, 'init', '-q', '-b', 'main');
  git(top, 'commit', '-q', '--allow-empty', '--no-verify', '-m', 'init');
  if (harness) put(top, '.agents/harness.json', harness);
  return top;
}

const REGISTRY = [
  '# Registry', '',
  '<!-- harness:active -->',
  '| # | Unit | Step | Branch | Worktree | Resources | Claimed (UTC) |',
  '|---|---|---|---|---|---|---|',
  '| 0 | mainline, never claimed | | | main | | |',
  '| 1 | CR-021 | 5 implement | change/cr-021 | main | | 2026-11-06T02:00Z |',
  '<!-- /harness:active -->', '',
  '<!-- harness:parked -->',
  '| Unit | Gate | Parked (UTC) | Branch | Worktree | Cards |',
  '|---|---|---|---|---|---|',
  '<!-- /harness:parked -->', '',
].join('\n');

let session = 0;
const start = (cwd) => JSON.stringify({ hook_event_name: 'SessionStart', source: 'startup', session_id: `rh-${(session += 1)}`, cwd });
/** The additionalContext of a hook's output, or '' when it printed nothing. */
const said = (r) => (r.out ? JSON.parse(r.out).hookSpecificOutput.additionalContext : '');

console.log('\nharness hook: session-resume');

test('a registry binding moves the registry: the held row of docs/locks.md is read; with no binding it is not', () => {
  const bound = repo({ schema: 1, registry: 'docs/locks.md' });
  put(bound, 'docs/locks.md', REGISTRY);
  const r = hook(['session-resume'], { cwd: bound, input: start(bound) });
  assert.strictEqual(r.status, 0, r.err);
  assert.strictEqual(r.err, '');
  assert.match(said(r), /^HELD CR-021 /m);
  assert.strictEqual(JSON.parse(r.out).hookSpecificOutput.hookEventName, 'SessionStart');

  const unbound = repo({ schema: 1 });
  put(unbound, 'docs/locks.md', REGISTRY);
  const u = hook(['session-resume'], { cwd: unbound, input: start(unbound) });
  assert.strictEqual(u.status, 0, u.err);
  assert.doesNotMatch(u.out, /CR-021/);
});

test('the adapter follows input.cwd: from a subdirectory, and from another harness repository', () => {
  const bound = repo({ schema: 1, registry: 'docs/locks.md' });
  put(bound, 'docs/locks.md', REGISTRY);
  const top = hook(['session-resume'], { cwd: bound, input: start(bound) });
  const sub = hook(['session-resume'], { cwd: path.join(bound, 'src'), input: start(bound) });
  assert.strictEqual(sub.status, 0, sub.err);
  assert.match(said(sub), /^HELD CR-021 /m);
  assert.strictEqual(said(sub), said(top));
  // started in a repository that binds no registry, the session's own repository's bindings still apply
  const other = repo({ schema: 1 });
  const away = hook(['session-resume'], { cwd: other, input: start(bound) });
  assert.strictEqual(away.status, 0, away.err);
  assert.strictEqual(said(away), said(top));
});

test('DEC-81: a core.hooksPath that names no directory is one line at session start with the fix, before the resume text; a present one or unset is none', () => {
  const top = repo({ schema: 1, registry: 'docs/locks.md' });
  put(top, 'docs/locks.md', REGISTRY);
  const lineOf = (r) => said(r).split('\n').filter((l) => l.includes('hooks off'));
  // a linked worktree pointed the shared config at itself, then went away
  const wt = path.join(path.dirname(top), 'wt');
  git(top, 'worktree', 'add', '-q', '-b', 'side', wt);
  git(top, 'config', 'core.hooksPath', path.join(wt, '.githooks'));
  git(top, 'worktree', 'remove', '--force', wt);
  const fix = `git config core.hooksPath "${path.join(top, '.githooks')}"`;
  const r = hook(['session-resume'], { cwd: top, input: start(top) });
  assert.strictEqual(r.status, 0, r.err);
  assert.deepStrictEqual(lineOf(r), [`[session-resume] hooks off: core.hooksPath ${path.join(wt, '.githooks')} names no directory, so git runs no hook and nothing guards a commit or a merge: ${fix}`]);
  assert.match(said(r), /^\[session-resume\] hooks off: [^\n]*\n\[session-resume\] startup: [\s\S]*^HELD CR-021 /m);
  // with no registry the line stands alone; husky's directory names husky as the fix
  const bare = repo({ schema: 1 });
  git(bare, 'config', 'core.hooksPath', '.husky/_');
  assert.deepStrictEqual(said(hook(['session-resume'], { cwd: bare, input: start(bare) })).split('\n'), [
    '[session-resume] hooks off: core.hooksPath .husky/_ names no directory, so git runs no hook and nothing guards a commit or a merge: run husky (the prepare script) to recreate it',
  ]);
  fs.mkdirSync(path.join(bare, '.husky', '_'), { recursive: true });
  assert.strictEqual(hook(['session-resume'], { cwd: bare, input: start(bare) }).out, '');
  git(top, 'config', '--unset', 'core.hooksPath');
  assert.deepStrictEqual(lineOf(hook(['session-resume'], { cwd: top, input: start(top) })), []);
});

console.log('\nharness hook: context-budget');

/** A transcript whose last main-thread usage adds up to `tokens` (as harness-context-budget.test.js builds it). */
function transcript(tokens) {
  const file = path.join(tmp('runtime-hooks-t-'), 't.jsonl');
  const records = [
    { type: 'user', message: { content: 'hi' } },
    { type: 'assistant', message: { model: 'claude-opus', usage: { input_tokens: 10, cache_read_input_tokens: tokens - 10, cache_creation_input_tokens: 0 } } },
  ];
  fs.writeFileSync(file, `${records.map((l) => JSON.stringify(l)).join('\n')}\n`);
  return file;
}

test('a WARN binding of 1000 warns at 50K on PostToolUse; without it there is no output', () => {
  const post = (cwd) => JSON.stringify({ hook_event_name: 'PostToolUse', transcript_path: transcript(50_000), session_id: `rh-${(session += 1)}`, cwd });
  const bound = repo({ schema: 1, bindings: { 'context-budget': { WARN: 1000 } } });
  const r = hook(['context-budget'], { cwd: bound, input: post(bound) });
  assert.strictEqual(r.status, 0, r.err);
  assert.strictEqual(JSON.parse(r.out).hookSpecificOutput.hookEventName, 'PostToolUse');
  assert.match(said(r), /^\[context-budget\] Main-thread context is ~50K tokens, past the 1K mark/);
  const unbound = repo({ schema: 1 });
  const u = hook(['context-budget'], { cwd: unbound, input: post(unbound) });
  assert.strictEqual(u.status, 0, u.err);
  assert.strictEqual(u.out, '');
});

console.log('\nharness hook: leftover-processes');

test('leftover-processes runs through the hook under the guard environment and exits 0', () => {
  const top = repo({ schema: 1 });
  for (const event of ['SessionStart', 'UserPromptSubmit']) {
    const r = hook(['leftover-processes'], { cwd: top, input: JSON.stringify({ hook_event_name: event, session_id: `rh-${(session += 1)}`, cwd: top }) });
    assert.strictEqual(r.status, 0, `${event}: ${r.err}`);
  }
});

console.log('\nharness hook: the command');

test('no .agents/harness.json up the tree: exit 0 with nothing on stdout or stderr, for each name', () => {
  const plain = repo(null);
  for (const name of NAMES) {
    const r = hook([name], { cwd: plain, input: start(plain) });
    assert.deepStrictEqual([r.status, r.out, r.err], [0, '', ''], name);
  }
});

test('started in a harness repository, input.cwd a repository with no .agents/harness.json: exit 0 with nothing on stdout, for each name', () => {
  const bound = repo({ schema: 1, registry: 'docs/locks.md' });
  put(bound, 'docs/locks.md', REGISTRY);
  // a git repository with no .agents/harness.json; its default registry holds a row session-resume would read
  const plain = repo(null);
  put(plain, '.claude/registry.md', REGISTRY);
  const inputs = {
    'session-resume': start(plain),
    // a transcript past the default mark: from a harness repository it would warn
    'context-budget': JSON.stringify({ hook_event_name: 'UserPromptSubmit', transcript_path: transcript(250_000), session_id: `rh-${(session += 1)}`, cwd: plain }),
    'leftover-processes': JSON.stringify({ hook_event_name: 'SessionStart', session_id: `rh-${(session += 1)}`, cwd: plain }),
  };
  const got = NAMES.map((name) => {
    const r = hook([name], { cwd: bound, input: inputs[name] });
    return [name, r.status, r.out];
  });
  assert.deepStrictEqual(got, NAMES.map((name) => [name, 0, '']), JSON.stringify(got));
});

test('input.cwd a git repository nested inside a harness repository, with no .agents/harness.json of its own: exit 0 with nothing on stdout, for each name (F-15)', () => {
  const bound = repo({ schema: 1 });
  // the nested repository's own top stops the search, as bindings.mjs findTop does
  const nested = path.join(bound, 'vendor', 'inner');
  fs.mkdirSync(path.join(nested, 'src'), { recursive: true });
  git(nested, 'init', '-q', '-b', 'main');
  put(nested, '.claude/registry.md', REGISTRY);
  const inputs = {
    'session-resume': start(path.join(nested, 'src')),
    'context-budget': JSON.stringify({ hook_event_name: 'UserPromptSubmit', transcript_path: transcript(250_000), session_id: `rh-${(session += 1)}`, cwd: nested }),
    'leftover-processes': JSON.stringify({ hook_event_name: 'SessionStart', session_id: `rh-${(session += 1)}`, cwd: nested }),
  };
  const got = NAMES.map((name) => {
    const r = hook([name], { cwd: bound, input: inputs[name] });
    return [name, r.status, r.out];
  });
  assert.deepStrictEqual(got, NAMES.map((name) => [name, 0, '']), JSON.stringify(got));
});

test('an unknown name and no name are exit 1 with one stderr line, never 2; --help lists the names', () => {
  const top = repo({ schema: 1 });
  for (const args of [['no-such-hook'], []]) {
    const r = hook(args, { cwd: top });
    assert.strictEqual(r.status, 1, `${JSON.stringify(args)}: exit ${r.status}`);
    assert.strictEqual(r.out, '');
    assert.strictEqual(r.err.split('\n').filter(Boolean).length, 1, r.err);
  }
  const h = hook(['--help'], { cwd: top });
  assert.strictEqual(h.status, 0);
  for (const name of [...NAMES, 'command-guard', 'edit-guard']) assert.ok(h.out.includes(`  ${name}\n`), `${name} not in --help`);
});

test('an adapter this runtime does not ship: run() returns 0 with one stderr line', () => {
  const runtimeDir = tmp('runtime-hooks-empty-');
  const top = repo({ schema: 1 });
  const body = `import { run } from ${JSON.stringify(pathToFileURL(HOOK_CMD).href)};
    const ctx = { top: ${JSON.stringify(top)}, bindings: { top: null, data: null, source: 'none', errors: [] }, home: ${JSON.stringify(ENV.HARNESS_HOME)}, runtimeDir: ${JSON.stringify(runtimeDir)}, host: null };
    process.stdout.write(JSON.stringify({ code: await run(['command-guard'], ctx) }));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', body], { cwd: top, env: ENV, encoding: 'utf8', timeout: 30000 });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(JSON.parse(r.stdout), { code: 0 });
  assert.strictEqual(r.stderr, 'harness hook: command-guard not built in this runtime\n');
});

for (const dir of created.reverse()) fs.rmSync(dir, { recursive: true, force: true });
console.log(`\nPassed: ${passed}`);
console.log(`Failed: ${failed}`);
process.exit(failed > 0 ? 1 : 0);
