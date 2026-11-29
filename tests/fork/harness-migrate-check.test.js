/**
 * Tests for harness migrate --check (skills/harness-bootstrap/runtime/migrate/check.mjs) and the AGENTS.md
 * items of the judgment-half checklist (checklist.mjs). A passing v14 repository is built in a temp dir
 * under os.tmpdir(); each case breaks exactly one thing and reads the FAIL line and `MIGRATE BLOCKED`.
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
const RUNTIME = path.join(SKILL, 'runtime');
const load = rel => import(pathToFileURL(path.join(RUNTIME, rel)).href);

// git reads no user or system config, and finds no repository above a temp dir.
const TMP = fs.realpathSync(os.tmpdir());
process.env.GIT_CONFIG_GLOBAL = '/dev/null';
process.env.GIT_CONFIG_NOSYSTEM = '1';
process.env.GIT_CEILING_DIRECTORIES = TMP;
for (const k of Object.keys(process.env)) {
  if (/^GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|PREFIX|OBJECT_DIRECTORY)$/.test(k)) delete process.env[k];
}
// HOME and HARNESS_HOME are temp: a hook a fixture runs never reaches the real shim, and `~` reads this HOME
process.env.HOME = fs.realpathSync(fs.mkdtempSync(path.join(TMP, 'harness-migrate-check-guard-')));
delete process.env.HARNESS_HOME;

const made = [process.env.HOME];
process.on('exit', () => {
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});

function tmpDir(tag) {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(TMP, `harness-migrate-check-${tag}-`)));
  made.push(d);
  return d;
}

function put(top, rel, text, mode) {
  const file = path.join(top, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof text === 'string' ? text : `${JSON.stringify(text, null, 2)}\n`);
  if (mode) fs.chmodSync(file, mode);
}

const lines = (...ls) => `${ls.join('\n')}\n`;
const read = (top, rel) => fs.readFileSync(path.join(top, rel), 'utf8');

function git(cwd, args) {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout: 30000 });
  assert.strictEqual(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}

const PAGE = '.agents/skills/task-runner/SKILL.md';
const RUNNER = '$HARNESS_HOME/runtime/current/reference/runner.md';
const POINTER_ITEM = `MIGRATE checklist AGENTS.md: add the pointer block <!-- harness:begin pointer --> naming ${PAGE} and ${RUNNER}`;
const OURS = 'node "$CLAUDE_PROJECT_DIR/.claude/hooks/command-guard.mjs"';
const OWNER = 'npx prettier --write .';
const HJ = { schema: 1, project: 'shop', home: 'mac', mainline: 'main', idPattern: 'SHOP-[0-9]+' };

const pageText = (...extra) => lines(
  '---',
  'name: task-runner',
  'description: the shop task runner page',
  '---',
  '',
  '# Task runner: shop',
  '',
  '## Plan',
  'The plan file is docs/plans/shop-plan.md.',
  '',
  '## Ids',
  'Units are SHOP-<n>; the registry is .claude/registry.md.',
  '',
  '## Product rules',
  '- Prices are integers in cents.',
  '',
  `The runner: ${RUNNER}`,
  ...extra,
);

const AGENTS_BLOCKS = {
  rules: ['<!-- harness:begin rules -->', 'Read the rules before a change.', '<!-- harness:end rules -->'],
  pointer: ['<!-- harness:begin pointer -->', `The project page: ${PAGE}. The runner: ${RUNNER}.`, '<!-- harness:end pointer -->'],
};
const agentsText = (...blocks) => lines('# Agents', '', ...blocks.flatMap(b => [...b, '']));

/** A passing v14 repository, committed, then core.hooksPath set. -> top */
async function v14Repo(tag) {
  const { writeStubs } = await load('stubs/index.mjs');
  const top = tmpDir(tag);
  git(top, ['init', '-q', '-b', 'main']);
  put(top, '.agents/harness.json', HJ);
  await writeStubs({ top });
  put(top, PAGE, pageText());
  put(top, 'AGENTS.md', agentsText(AGENTS_BLOCKS.rules, AGENTS_BLOCKS.pointer));
  put(top, '.gitignore', lines('node_modules/', '.agents/harness/daily/'));
  put(top, 'docs/harness/upstream-notes.md', lines('# Upstream notes'));
  put(top, '.claude/settings.json', {
    hooks: { PostToolUse: [{ matcher: 'Edit|Write', hooks: [{ type: 'command', command: OWNER, timeout: 30 }] }] },
  });
  put(top, 'package.json', { name: 'shop', private: true });
  git(top, ['add', '-A']);
  git(top, ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-q', '-m', 'v14']);
  // set after the commit: no stub ever runs here
  git(top, ['config', 'core.hooksPath', path.join(fs.realpathSync(top), '.githooks')]);
  return top;
}

async function check(top, harnessHome = tmpDir('home')) {
  const { checkMigration } = await load('migrate/check.mjs');
  return checkMigration({ top, harnessHome, runtimeDir: SKILL });
}

/** Replace `from` with `to`, refusing unless `from` occurs exactly once. */
function once(text, from, to) {
  assert.strictEqual(text.split(from).length - 1, 1, `one occurrence of ${from}`);
  return text.replace(from, () => to);
}

const GUARD_TEMPLATE = path.join(SKILL, 'templates', 'command-guard.mjs');
const FUNCTION_RULES = [
  'export const EXTRA_RULES = [',
  '  {',
  "    name: 'a-rule',",
  "    test: ({ argv }) => argv[0] === 'make',",
  "    reason: 'no make here',",
  '  },',
  '  {',
  '    name: "b-rule",',
  "    test: ({ argv }) => argv[0] === 'rake',",
  "    reason: 'no rake here',",
  '  },',
  '];',
].join('\n');

/**
 * An old command-guard copy in the snapshot <home>/migrate/<project>/<stamp>/old: the template with its EXTRA_RULES
 * binding line replaced by `rules` (an old copy wrote the list in place).
 */
function oldGuard(home, project, stamp, rules, top) {
  const text = once(fs.readFileSync(GUARD_TEMPLATE, 'utf8'), "export const EXTRA_RULES = b('command-guard', 'EXTRA_RULES', []);", rules);
  put(path.join(home, 'migrate', project, stamp, 'old'), '.claude/hooks/command-guard.mjs', text);
  put(path.join(home, 'migrate', project, stamp), 'index.json', { schema: 1, top: fs.realpathSync(top), files: [], created: [] });
}

/** The result blocks on `what`, its first FAIL. */
function blockedOn(r, what) {
  assert.strictEqual(r.code, 1, r.lines.join('\n'));
  assert.ok(r.lines.includes(`MIGRATE check FAIL ${what}`), r.lines.join('\n'));
  assert.strictEqual(r.lines[r.lines.length - 1], `MIGRATE BLOCKED ${what}`, r.lines.join('\n'));
}

function ready(r) {
  assert.strictEqual(r.code, 0, r.lines.join('\n'));
  assert.strictEqual(r.lines[r.lines.length - 1], 'MIGRATE READY');
  assert.ok(!r.lines.some(l => l.startsWith('MIGRATE check FAIL')), r.lines.join('\n'));
}

test('check: a passing v14 repository is READY, every line in the check form', async () => {
  const r = await check(await v14Repo('pass'));
  ready(r);
  for (const l of r.lines.slice(0, -1)) assert.match(l, /^MIGRATE check (OK|DIFF|FAIL|SKIP) \S/);
  assert.deepStrictEqual(r.lines, [
    'MIGRATE check OK bindings .agents/harness.json',
    'MIGRATE check SKIP refused-bindings (no migrate record on this host)',
    'MIGRATE check OK manifest .agents/harness-manifest.json gone',
    'MIGRATE check OK stubs 4 current',
    'MIGRATE check OK core.hooksPath .githooks',
    'MIGRATE check OK no harness copy left',
    'MIGRATE check OK no harness hook entry left',
    'MIGRATE check OK no own hook runs a harness file that is gone',
    'MIGRATE check OK no gate runs a harness file that is gone or a test that is not in the tree',
    `MIGRATE check OK page ${PAGE} 17 lines`,
    'MIGRATE check OK AGENTS.md pointer block, blocks kept: rules, pointer',
    'MIGRATE check OK gitignore .agents/harness/daily/',
    'MIGRATE check OK upstream notes docs/harness/upstream-notes.md',
    'MIGRATE READY',
  ]);
});

test('check: harness.json invalid or not parsing blocks on bindings', async () => {
  const top = await v14Repo('bindings');
  put(top, '.agents/harness.json', { ...HJ, color: 'blue' });
  blockedOn(await check(top), 'bindings unknown key color');
  put(top, '.agents/harness.json', '{ "schema": 1,\n');
  const r = await check(top);
  assert.strictEqual(r.code, 1);
  assert.match(r.lines[r.lines.length - 1], /^MIGRATE BLOCKED bindings \.agents\/harness\.json does not parse: /);
  fs.rmSync(path.join(top, '.agents/harness.json'));
  blockedOn(await check(top), 'bindings .agents/harness.json missing');
});

test('check: the manifest still present blocks', async () => {
  const top = await v14Repo('manifest');
  put(top, '.agents/harness-manifest.json', { schema: 1, entries: [] });
  const r = await check(top);
  blockedOn(r, 'manifest still present: run harness migrate --apply');
  assert.ok(r.lines.includes('MIGRATE check FAIL copy left .agents/harness-manifest.json'));
});

test('check: a stale stub (the mainline changed in harness.json) blocks', async () => {
  const top = await v14Repo('stale');
  put(top, '.agents/harness.json', { ...HJ, mainline: 'trunk' });
  const r = await check(top);
  blockedOn(r, 'stub .githooks/pre-commit stale; harness migrate --apply rewrites it');
  for (const n of ['pre-merge-commit', 'reference-transaction', 'pre-push']) {
    assert.ok(r.lines.includes(`MIGRATE check FAIL stub .githooks/${n} stale; harness migrate --apply rewrites it`), n);
  }
  fs.rmSync(path.join(top, '.githooks/pre-push'));
  put(top, '.agents/harness.json', HJ);
  blockedOn(await check(top), 'stub .githooks/pre-push missing');
});

test('check: core.hooksPath unset, relative or elsewhere blocks; absolute passes, with or without a trailing slash', async () => {
  const top = await v14Repo('hookspath');
  const absHooks = path.join(fs.realpathSync(top), '.githooks');
  git(top, ['config', '--unset', 'core.hooksPath']);
  blockedOn(await check(top), 'core.hooksPath is unset, not .githooks');
  git(top, ['config', 'core.hooksPath', '.husky']);
  blockedOn(await check(top), `core.hooksPath is .husky, not .githooks or husky's .husky/_: move its hooks to .githooks, set core.hooksPath to ${absHooks}, then run harness migrate again`);
  // a relative own .githooks: git run inside .git reads it from there and runs no hook
  for (const v of ['.githooks', '.githooks/', './.githooks']) {
    git(top, ['config', 'core.hooksPath', v]);
    blockedOn(await check(top), `core.hooksPath is ${v}, a relative path: git reads it from the directory a command runs in, so a git command run inside .git runs no hook: git config core.hooksPath ${absHooks}`);
  }
  // DEC-39: the own .githooks written absolute passes; a hooks dir outside the repository blocks
  for (const v of [absHooks, `${absHooks}/`]) {
    git(top, ['config', 'core.hooksPath', v]);
    const r = await check(top);
    ready(r);
    assert.ok(r.lines.includes('MIGRATE check OK core.hooksPath .githooks'), r.lines.join('\n'));
  }
  const out = tmpDir('hooks-outside');
  git(top, ['config', 'core.hooksPath', out]);
  blockedOn(await check(top), `core.hooksPath is outside the repository: ${out}: copy the hooks this repository needs into ${absHooks} and set core.hooksPath to ${absHooks}, then run harness migrate again`);
  // DEC-81: a directory that is gone runs no hook at all, and there is nothing to copy
  const gone = path.join(out, 'gone');
  git(top, ['config', 'core.hooksPath', gone]);
  blockedOn(await check(top), `core.hooksPath is outside the repository and names no directory: ${gone}: git runs no hook at all, so nothing is guarded: set core.hooksPath to ${absHooks}, then run harness migrate again`);
});

test("check: a linked worktree of a checked repository reads its main checkout's absolute .githooks as OK", async () => {
  const top = await v14Repo('wt-main');
  const wt = path.join(tmpDir('wt-side'), 'side');
  git(top, ['worktree', 'add', '-q', '-b', 'side', wt]);
  assert.strictEqual(git(wt, ['config', '--get', 'core.hooksPath']).trim(), path.join(fs.realpathSync(top), '.githooks'));
  const r = await check(wt);
  assert.ok(r.lines.includes('MIGRATE check OK core.hooksPath .githooks'), r.lines.join('\n'));
  assert.ok(!r.lines.some((l) => l.startsWith('MIGRATE check FAIL core.hooksPath')), r.lines.join('\n'));
});

test("check (C2): a linked worktree checks the stubs git runs, its main checkout's .githooks: a stub at 0644 there FAILs as stale", async () => {
  const { guardChecks } = await load('migrate/check.mjs');
  const top = await v14Repo('c2-main');
  const wt = path.join(tmpDir('c2-side'), 'side');
  git(top, ['worktree', 'add', '-q', '-b', 'side', wt]);
  const stub = path.join(top, '.githooks', 'reference-transaction');
  const what = 'stub .githooks/reference-transaction stale; harness migrate --apply rewrites it';
  fs.chmodSync(stub, 0o644);
  assert.notStrictEqual(fs.statSync(path.join(wt, '.githooks', 'reference-transaction')).mode & 0o100, 0, "the linked checkout's own copy is executable");
  const g = guardChecks({ top: wt, runtimeDir: SKILL });
  assert.strictEqual(g.code, 1, JSON.stringify(g.items));
  assert.ok(g.items.some((x) => x.status === 'FAIL' && x.what === what), JSON.stringify(g.items));
  const r = await check(wt);
  assert.strictEqual(r.code, 1, r.lines.join('\n'));
  assert.ok(r.lines.includes(`MIGRATE check FAIL ${what}`), r.lines.join('\n'));
  // the same with a current stub there: OK
  fs.chmodSync(stub, 0o755);
  const okG = guardChecks({ top: wt, runtimeDir: SKILL });
  assert.ok(okG.items.some((x) => x.status === 'OK' && x.what === 'stubs 4 current'), JSON.stringify(okG.items));
  assert.ok(!okG.items.some((x) => x.status === 'FAIL'), JSON.stringify(okG.items));
  const ok = await check(wt);
  assert.ok(ok.lines.includes('MIGRATE check OK stubs 4 current'), ok.lines.join('\n'));
  assert.ok(!ok.lines.some((l) => l.startsWith('MIGRATE check FAIL stub ')), ok.lines.join('\n'));
});

test("check (DEC-43): the newest snapshot's old command-guard with function rules blocks until harness.json binds EXTRA_RULES", async () => {
  const top = await v14Repo('rules');
  const home = tmpDir('rules-home');
  oldGuard(home, 'shop', '20261125-090000', 'export const EXTRA_RULES = [];', top);
  oldGuard(home, 'shop', '20261126-101500', FUNCTION_RULES, top);
  const why = "command-guard.EXTRA_RULES: the old install's function rules (a-rule, b-rule) are not rewritten: set bindings.command-guard.EXTRA_RULES in .agents/harness.json (an empty list retires them)";
  const r = await check(top, home);
  blockedOn(r, why);
  assert.strictEqual(r.lines[1], `MIGRATE check FAIL ${why}`, 'right after the bindings line');
  // an empty list retires them
  put(top, '.agents/harness.json', { ...HJ, bindings: { 'command-guard': { EXTRA_RULES: [] } } });
  const ok = await check(top, home);
  ready(ok);
  assert.strictEqual(ok.lines[1], "MIGRATE check OK project rules: the old install's function rules are rewritten as data");
});

test('check (DEC-43): no snapshot, or a newest old copy with no function rules, prints no project-rules line; -2 beats the bare stamp', async () => {
  const top = await v14Repo('rules-none');
  const noRules = (r) => assert.ok(!r.lines.some((l) => /project rules|command-guard\.EXTRA_RULES/.test(l)), r.lines.join('\n'));
  const empty = tmpDir('rules-empty');
  const a = await check(top, empty);
  ready(a);
  noRules(a);
  // the newest copy has EXTRA_RULES = []: an older one with function rules does not count
  const home = tmpDir('rules-newest');
  oldGuard(home, 'shop', '20261126-101500', FUNCTION_RULES, top);
  oldGuard(home, 'shop', '20261127-080000', 'export const EXTRA_RULES = [];', top);
  const b = await check(top, home);
  ready(b);
  noRules(b);
  // a -2 stamp is newer than the same stamp with no suffix, and -10 newer than -2
  const suffix = tmpDir('rules-suffix');
  oldGuard(suffix, 'shop', '20261126-101500', 'export const EXTRA_RULES = [];', top);
  oldGuard(suffix, 'shop', '20261126-101500-2', FUNCTION_RULES, top);
  blockedOn(await check(top, suffix), "command-guard.EXTRA_RULES: the old install's function rules (a-rule, b-rule) are not rewritten: set bindings.command-guard.EXTRA_RULES in .agents/harness.json (an empty list retires them)");
  oldGuard(suffix, 'shop', '20261126-101500-10', 'export const EXTRA_RULES = [];', top);
  const c = await check(top, suffix);
  ready(c);
  noRules(c);
});

test('check (DEC-43, B-1): a deleted project or a missing harness.json never drops the function-rules hold: the snapshot is found by its repository', async () => {
  const top = await v14Repo('rules-noproject');
  const home = tmpDir('rules-noproject-home');
  oldGuard(home, 'shop', '20261126-101500', FUNCTION_RULES, top);
  const fail = "MIGRATE check FAIL command-guard.EXTRA_RULES: the old install's function rules (a-rule, b-rule) are not rewritten: set bindings.command-guard.EXTRA_RULES in .agents/harness.json (an empty list retires them)";
  const { project: _project, ...noProject } = HJ;
  put(top, '.agents/harness.json', noProject);
  const a = await check(top, home);
  assert.ok(a.lines.includes(fail), a.lines.join('\n'));
  assert.strictEqual(a.code, 1, a.lines.join('\n'));
  assert.notStrictEqual(a.lines[a.lines.length - 1], 'MIGRATE READY');
  // no harness.json at all: nothing binds EXTRA_RULES
  fs.rmSync(path.join(top, '.agents/harness.json'));
  const b = await check(top, home);
  assert.ok(b.lines.includes(fail), b.lines.join('\n'));
  assert.strictEqual(b.code, 1, b.lines.join('\n'));
  assert.notStrictEqual(b.lines[b.lines.length - 1], 'MIGRATE READY');
});

test('check (DEC-44): a guard binding entry that does not compile blocks on bindings, every problem on the line', async () => {
  const top = await v14Repo('guard-entry');
  put(top, '.agents/harness.json', { ...HJ, bindings: { 'edit-guard': { PROTECTED: [{ re: '(' }] } } });
  const r = await check(top);
  assert.strictEqual(r.code, 1, r.lines.join('\n'));
  const line = r.lines.find((l) => l.startsWith('MIGRATE check FAIL bindings '));
  assert.match(line, /^MIGRATE check FAIL bindings bindings\.edit-guard\.PROTECTED\[0\]: does not compile: .*; the guard drops it$/);
  assert.strictEqual(r.lines[r.lines.length - 1], `MIGRATE BLOCKED ${line.slice('MIGRATE check FAIL '.length)}`);
  put(top, '.agents/harness.json', { ...HJ, bindings: { 'edit-guard': { PROTECTED: [{ re: '(' }, '^x/'] } } });
  const two = await check(top);
  assert.strictEqual(two.code, 1, two.lines.join('\n'));
  const both = two.lines.find((l) => l.startsWith('MIGRATE check FAIL bindings '));
  assert.match(both, /^MIGRATE check FAIL bindings bindings\.edit-guard\.PROTECTED\[0\]: does not compile: .*; the guard drops it; bindings\.edit-guard\.PROTECTED\[1\]: not a pattern: want \{"re": "<regex>", "flags": "<letters>"\}; the guard drops it$/);
  assert.strictEqual(two.lines[two.lines.length - 1], `MIGRATE BLOCKED ${both.slice('MIGRATE check FAIL '.length)}`);
});

test('check (DEC-39, DEC-41): under husky each hook husky wraps runs its stub first; a stub hook husky does not wrap is a DIFF', async () => {
  const top = await v14Repo('husky');
  put(top, '.husky/_/h', lines('#!/usr/bin/env sh', 'sh -e "$s" "$@"'), 0o755);
  put(top, '.husky/_/.gitignore', lines('*'));
  for (const n of ['pre-commit', 'pre-push', 'post-merge']) put(top, `.husky/_/${n}`, lines('#!/usr/bin/env sh', '. "$(dirname "$0")/h"'), 0o755);
  put(top, '.husky/pre-commit', lines('.githooks/pre-commit "$@" || exit 1', 'npx lint-staged'));
  put(top, '.husky/pre-push', lines('# harness migrate 2026-11-26: husky runs the harness stub', '.githooks/pre-push "$@" || exit 1'));
  git(top, ['config', 'core.hooksPath', path.join(top, '.husky/_')]);
  const r = await check(top);
  ready(r);
  for (const l of [
    'MIGRATE check OK core.hooksPath husky .husky/_',
    'MIGRATE check DIFF husky pre-merge-commit not run by husky (pre-existing)',
    'MIGRATE check DIFF husky reference-transaction not run by husky (pre-existing)',
  ]) assert.ok(r.lines.includes(l), `${l}\n${r.lines.join('\n')}`);
  // a wrapped stub hook that does not call its stub, or is missing, blocks
  put(top, '.husky/pre-push', lines('npm run lint'));
  blockedOn(await check(top), 'husky .husky/pre-push does not run .githooks/pre-push');
  fs.rmSync(path.join(top, '.husky/pre-push'));
  blockedOn(await check(top), 'husky .husky/pre-push does not run .githooks/pre-push');
  // DEC-41: the stub call is the first command, and it stops the hook when the stub fails
  for (const bad of [lines('./.githooks/pre-push "$@"'), lines('npm run lint', '.githooks/pre-push "$@" || exit 1'), lines('.githooks/pre-push || exit 1')]) {
    put(top, '.husky/pre-push', bad);
    blockedOn(await check(top), 'husky .husky/pre-push does not run .githooks/pre-push');
  }
  for (const good of [lines('exec ./.githooks/pre-push "$@"'), lines('# first', 'sh .githooks/pre-push "$@" || exit 1', 'npm run lint')]) {
    put(top, '.husky/pre-push', good);
    ready(await check(top));
  }
  // a husky hook that still runs a harness file that is gone blocks, as in .githooks
  put(top, '.husky/post-merge', lines('sh .githooks/harness-guard.sh || true'));
  blockedOn(await check(top), 'hook .husky/post-merge:1 runs sh .githooks/harness-guard.sh, a harness file that is gone');
});

test('check: a script with the harness-bootstrap header is a copy left, tracked or untracked', async () => {
  const top = await v14Repo('copy');
  put(top, 'scripts/unit-step.mjs', lines('#!/usr/bin/env node', '// harness-bootstrap unit-step (generated 2026-11-08).', 'process.exit(0);'));
  put(top, 'scripts/lib/run-gates.sh', lines('#!/bin/sh', '# harness-bootstrap run-gates (generated 2026-11-08).', 'exit 0'));
  git(top, ['add', 'scripts/lib/run-gates.sh']);
  const r = await check(top);
  blockedOn(r, 'copy left scripts/lib/run-gates.sh');
  assert.ok(r.lines.includes('MIGRATE check FAIL copy left scripts/unit-step.mjs'));
  // the header past line 3 is not a copy
  put(top, 'scripts/unit-step.mjs', lines('#!/usr/bin/env node', '// the shop step', '// more', '// harness-bootstrap was here'));
  fs.rmSync(path.join(top, 'scripts/lib/run-gates.sh'));
  ready(await check(top));
  // js.19: a product file that names the skill with no generated stamp is no copy
  put(top, 'scripts/shop-gate.mjs', lines('#!/usr/bin/env node', '// the shop gate: not a harness-bootstrap template', 'process.exit(0);'));
  put(top, 'scripts/lib/rg.sh', lines('#!/bin/sh', '# a product copy of a harness-bootstrap core, kept by the project', 'exit 0'));
  ready(await check(top));
});

test('check: a header-less named copy (.agents/harness-models.json) is a copy left', async () => {
  const top = await v14Repo('models');
  put(top, '.agents/harness-models.json', { hosts: {} });
  blockedOn(await check(top), 'copy left .agents/harness-models.json');
});

test('check: a .md file, a docs/ file, a .local hook and an ignored file with the header are not copies', async () => {
  const top = await v14Repo('exempt');
  const header = lines('#!/bin/sh', '# harness-bootstrap own words (generated 2026-11-08).', 'exit 0');
  put(top, 'scripts/notes.md', header);
  put(top, 'docs/old/run-gates.sh', header);
  put(top, '.githooks/pre-commit.local', header, 0o755);
  put(top, '.husky/pre-push.local', header, 0o755);
  put(top, 'build/out.mjs', header);
  put(top, '.gitignore', lines('node_modules/', '.agents/harness/daily/', 'build/'));
  ready(await check(top));
  // the same text in a hook dir without .local is a copy
  put(top, '.husky/pre-push', header, 0o755);
  blockedOn(await check(top), 'copy left .husky/pre-push');
});

test('check: a settings entry running the project command-guard blocks; invalid JSON blocks', async () => {
  const top = await v14Repo('settings');
  put(top, '.claude/settings.json', {
    hooks: {
      PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: OURS, timeout: 10 }] }],
      PostToolUse: [{ matcher: 'Edit|Write', hooks: [{ type: 'command', command: OWNER, timeout: 30 }] }],
    },
  });
  const r = await check(top);
  blockedOn(r, `hook entry left .claude/settings.json: ${OURS}`);
  assert.ok(!r.lines.some(l => l.includes(OWNER)), 'the owner entry is not named');
  put(top, '.claude/settings.json', '{ "hooks": ');
  blockedOn(await check(top), 'invalid JSON .claude/settings.json');
});

test('check: an own hook that runs a harness file that is gone blocks; an own script or a kept file does not', async () => {
  const top = await v14Repo('dead-call');
  put(top, '.githooks/commit-msg', lines('#!/bin/sh', 'sh .githooks/harness-guard.sh "$1" || exit 1', 'exit 0'), 0o755);
  blockedOn(await check(top), 'hook .githooks/commit-msg:2 runs sh .githooks/harness-guard.sh "$1", a harness file that is gone');
  // a .local hook (T2 left a line) and a call through the repository root, a template only this runtime has
  put(top, '.githooks/commit-msg', lines('#!/bin/sh', 'exit 0'), 0o755);
  put(top, '.githooks/pre-commit.local', lines('#!/bin/sh', 'ROOT=$(git rev-parse --show-toplevel)', 'bash "$ROOT/scripts/run-gates.sh" --since main || exit 1', 'node scripts/lib/estimate-core.mjs'), 0o755);
  const r = await check(top);
  blockedOn(r, 'hook .githooks/pre-commit.local:3 runs bash "$ROOT/scripts/run-gates.sh" --since main, a harness file that is gone');
  assert.ok(r.lines.includes('MIGRATE check FAIL hook .githooks/pre-commit.local:4 runs node scripts/lib/estimate-core.mjs, a harness file that is gone'), r.lines.join('\n'));
  // the owner's own script, a comment, and a harness name whose file the owner kept are not calls of a gone file
  put(top, 'scripts/lint.sh', lines('#!/bin/sh', 'exit 0'), 0o755);
  put(top, 'scripts/run-gates.sh', lines('#!/bin/sh', '# the owner\'s own gates', 'exit 0'), 0o755);
  put(top, '.githooks/pre-commit.local', lines('#!/bin/sh', '# was: bash scripts/unit-step.mjs', 'sh scripts/lint.sh || exit 1', 'bash scripts/run-gates.sh'), 0o755);
  ready(await check(top));
});

test('check: an own hook that runs a gone harness file through the repository absolute path blocks (F-14)', async () => {
  const top = await v14Repo('abs-call');
  const cmd = `node "${top}/scripts/unit-step.mjs"`;
  put(top, '.githooks/pre-commit.local', lines('#!/bin/sh', cmd), 0o755);
  blockedOn(await check(top), `hook .githooks/pre-commit.local:2 runs ${cmd}, a harness file that is gone`);
});

test('check: a harness.json gate that runs a harness file that is gone blocks; the harness run form passes (F-2)', async () => {
  const top = await v14Repo('gate');
  const gate = { name: 'test', mode: 'full', cmd: 'node scripts/run-counted.mjs --kind bun -- bun test', counted: '^COUNTED bun [1-9][0-9]* passed' };
  put(top, '.agents/harness.json', { ...HJ, gates: [gate] });
  blockedOn(await check(top), 'gate test runs scripts/run-counted.mjs, a harness file that is gone');
  put(top, '.agents/harness.json', { ...HJ, gates: [{ ...gate, cmd: 'harness run run-counted --kind bun -- bun test' }] });
  const r = await check(top);
  ready(r);
  assert.ok(r.lines.includes('MIGRATE check OK no gate runs a harness file that is gone or a test that is not in the tree'), r.lines.join('\n'));
});

test('check: a harness.json gate that runs a gone harness file through the repository absolute path blocks (F-2)', async () => {
  const top = await v14Repo('gate-abs');
  const gate = { name: 'test', mode: 'full', cmd: `node "${top}/scripts/run-counted.mjs" --kind bun -- bun test`, counted: '^COUNTED bun [1-9][0-9]* passed' };
  put(top, '.agents/harness.json', { ...HJ, gates: [gate] });
  blockedOn(await check(top), 'gate test runs scripts/run-counted.mjs, a harness file that is gone');
  // a redirection attached to the path (F-2 round 3)
  put(top, '.agents/harness.json', { ...HJ, gates: [{ ...gate, cmd: 'node scripts/run-counted.mjs>gate.log' }] });
  blockedOn(await check(top), 'gate test runs scripts/run-counted.mjs, a harness file that is gone');
});

test('check: the page over 80 lines blocks', async () => {
  const top = await v14Repo('page81');
  const fill = Array.from({ length: 64 }, (_, i) => `- rule ${i + 1}`);
  put(top, PAGE, pageText(...fill));
  assert.strictEqual(read(top, PAGE).split('\n').length - 1, 81);
  blockedOn(await check(top), 'page 81 lines, at most 80');
  put(top, PAGE, pageText(...fill.slice(1)));
  ready(await check(top));
});

test('check: the page missing, or without the runner pointer, or without the ids heading blocks', async () => {
  const top = await v14Repo('page');
  put(top, PAGE, pageText().replace(`The runner: ${RUNNER}\n`, ''));
  blockedOn(await check(top), 'page names no runner pointer');
  put(top, PAGE, pageText().replace('## Ids\n', '## Identifiers\n'));
  blockedOn(await check(top), 'page has no ids heading');
  put(top, PAGE, pageText().replace('## Plan\n', 'Plan\n').replace('## Product rules\n', '#### product rules here\n'));
  blockedOn(await check(top), 'page has no plan heading');
  fs.rmSync(path.join(top, PAGE));
  blockedOn(await check(top), `page ${PAGE} missing`);
});

test('check: process.md left blocks', async () => {
  const top = await v14Repo('process');
  put(top, '.agents/skills/task-runner/process.md', lines('# Process'));
  blockedOn(await check(top), 'process.md left: fold it into the page');
});

test('check: AGENTS.md with a harness:begin run block blocks; an earned block passes', async () => {
  const top = await v14Repo('run');
  const run = ['<!-- harness:begin run -->', 'Run the units one by one.', '<!-- harness:end run -->'];
  const earned = ['<!-- harness:begin earned -->', 'Median unit: 1.4 h.', '<!-- harness:end earned -->'];
  put(top, 'AGENTS.md', agentsText(AGENTS_BLOCKS.rules, AGENTS_BLOCKS.pointer, earned));
  const ok = await check(top);
  ready(ok);
  assert.ok(ok.lines.includes('MIGRATE check OK AGENTS.md pointer block, blocks kept: rules, pointer, earned'), ok.lines.join('\n'));
  put(top, 'AGENTS.md', agentsText(AGENTS_BLOCKS.rules, AGENTS_BLOCKS.pointer, earned, run));
  // lines: 1 title, 2 blank, 3-5 rules, 6, 7-9 pointer, 10, 11-13 earned, 14, 15 run
  blockedOn(await check(top), 'AGENTS.md:15 harness:begin run left');
  fs.rmSync(path.join(top, 'AGENTS.md'));
  blockedOn(await check(top), 'AGENTS.md missing');
});

test('check: AGENTS.md without the pointer block, or a pointer block missing a path, blocks', async () => {
  const top = await v14Repo('pointer');
  put(top, 'AGENTS.md', agentsText(AGENTS_BLOCKS.rules));
  blockedOn(await check(top), 'AGENTS.md has no pointer block');
  put(top, 'AGENTS.md', agentsText(AGENTS_BLOCKS.rules, ['<!-- harness:begin pointer -->', `The page: ${PAGE}.`, '<!-- harness:end pointer -->']));
  blockedOn(await check(top), 'pointer block names no reference/runner.md');
  // the paths outside the block do not count
  put(top, 'AGENTS.md', agentsText([`See ${PAGE}`], ['<!-- harness:begin pointer -->', `The runner: ${RUNNER}.`, '<!-- harness:end pointer -->']));
  blockedOn(await check(top), `pointer block names no ${PAGE}`);
});

test('check: unbalanced harness markers block', async () => {
  const top = await v14Repo('unbalanced');
  put(top, 'AGENTS.md', agentsText(['<!-- harness:begin rules -->', 'no end'], AGENTS_BLOCKS.pointer));
  blockedOn(await check(top), 'AGENTS.md:3 unbalanced harness:begin rules');
  put(top, 'AGENTS.md', agentsText(AGENTS_BLOCKS.rules, ['<!-- harness:end policy -->'], AGENTS_BLOCKS.pointer));
  blockedOn(await check(top), 'AGENTS.md:7 unbalanced harness:end policy');
});

test('check: no .gitignore daily line blocks; the leading-slash form passes', async () => {
  const top = await v14Repo('gitignore');
  put(top, '.gitignore', lines('node_modules/'));
  blockedOn(await check(top), 'gitignore has no .agents/harness/daily/ line');
  put(top, '.gitignore', lines('node_modules/', '/.agents/harness/daily'));
  ready(await check(top));
});

test('check: no upstream notes blocks', async () => {
  const top = await v14Repo('notes');
  fs.rmSync(path.join(top, 'docs/harness/upstream-notes.md'));
  blockedOn(await check(top), 'upstream notes docs/harness/upstream-notes.md missing');
  fs.mkdirSync(path.join(top, 'docs/harness/upstream-notes.md'));
  blockedOn(await check(top), 'upstream notes docs/harness/upstream-notes.md is not a regular file');
});

test('check: an own-agent copy is a DIFF and still READY', async () => {
  const top = await v14Repo('agent');
  put(top, '.claude/agents/claim-auditor.md', lines('---', 'name: claim-auditor', '---', 'shop facts'));
  const r = await check(top);
  ready(r);
  assert.ok(r.lines.includes('MIGRATE check DIFF own agent copy .claude/agents/claim-auditor.md: delete it once its facts are in the page; ZCode keeps it'), r.lines.join('\n'));
});

test('check: it writes nothing', async () => {
  const top = await v14Repo('readonly');
  put(top, '.agents/harness.json', { ...HJ, mainline: 'trunk' });
  const before = git(top, ['status', '--porcelain', '--untracked-files=all']);
  const stub = read(top, '.githooks/pre-commit');
  await check(top);
  assert.strictEqual(git(top, ['status', '--porcelain', '--untracked-files=all']), before);
  assert.strictEqual(read(top, '.githooks/pre-commit'), stub);
});

// ---- fx4a2 (DEC-66, DEC-67, DEC-70) ------------------------------------------------------------------

const SKIP_LINE = 'MIGRATE check SKIP refused-bindings (no migrate record on this host)';
const isRefused = l => /^MIGRATE check \S+ refused-bindings/.test(l);
/** A refused-bindings record in <home>/migrate/<project>/<stamp>/, as text or as JSON. -> its path */
function putRecord(home, project, stamp, record, top = null) {
  const dir = path.join(home, 'migrate', project, stamp);
  if (top !== null) put(dir, 'index.json', { schema: 1, top: fs.realpathSync(top), files: [], created: [] });
  put(dir, 'bindings-refused.json', record);
  return path.join(dir, 'bindings-refused.json');
}

test('check (fx4a2): no record on this host is one SKIP line that changes nothing else; a record that lists nothing gives the same code', async () => {
  const top = await v14Repo('rec-skip');
  const none = await check(top, tmpDir('rec-skip-none'));
  ready(none);
  assert.deepStrictEqual(none.lines.filter(isRefused), [SKIP_LINE], none.lines.join('\n'));
  // no harness home at all, and a snapshot dir without a record, are the same SKIP
  const { checkMigration } = await load('migrate/check.mjs');
  const noHome = await checkMigration({ top, harnessHome: null, runtimeDir: SKILL });
  assert.deepStrictEqual(noHome.lines, none.lines);
  const bare = tmpDir('rec-skip-bare');
  fs.mkdirSync(path.join(bare, 'migrate', 'shop', '20261126-101500', 'old'), { recursive: true });
  assert.deepStrictEqual((await check(top, bare)).lines, none.lines);
  // an empty record: the OK line with zeros in its place, every other line and the code the same
  const home = tmpDir('rec-skip-empty');
  putRecord(home, 'shop', '20261126-101500', { schema: 1, handBound: [], unread: [], lines: [] }, top);
  const empty = await check(top, home);
  assert.strictEqual(empty.code, none.code);
  assert.deepStrictEqual(empty.lines.filter(isRefused), ['MIGRATE check OK refused-bindings: 0 hand-bound, 0 unread and 0 lines acknowledged']);
  assert.deepStrictEqual(empty.lines.filter(l => !isRefused(l)), none.lines.filter(l => !isRefused(l)));
  // a failing repository: the SKIP line changes neither its code nor its first FAIL
  put(top, '.gitignore', lines('node_modules/'));
  const bad = await check(top, tmpDir('rec-skip-bad'));
  blockedOn(bad, 'gitignore has no .agents/harness/daily/ line');
  assert.deepStrictEqual(bad.lines.filter(isRefused), [SKIP_LINE]);
  const badEmpty = await check(top, home);
  assert.strictEqual(badEmpty.code, bad.code);
  assert.deepStrictEqual(badEmpty.lines.filter(l => !isRefused(l)), bad.lines.filter(l => !isRefused(l)));
  // harness.json with no project: this repository's record is still read (B-1)
  put(top, '.agents/harness.json', { schema: 1, home: 'mac' });
  assert.deepStrictEqual((await check(top, home)).lines.filter(isRefused), ['MIGRATE check OK refused-bindings: 0 hand-bound, 0 unread and 0 lines acknowledged']);
});

test('check (fx4a2): a record that does not parse, or is not the shape apply writes, FAILs naming its path', async () => {
  const top = await v14Repo('rec-bad');
  const home = tmpDir('rec-bad-home');
  const good = { schema: 1, handBound: [], unread: [], lines: [] };
  putRecord(home, 'shop', '20261125-090000', good, top);
  const file = putRecord(home, 'shop', '20261126-101500', '{ "schema": 1,\n', top);
  const what = `refused-bindings record ${file} does not parse`;
  const r = await check(top, home);
  blockedOn(r, what);
  assert.deepStrictEqual(r.lines.filter(isRefused), [`MIGRATE check FAIL ${what}`], r.lines.join('\n'));
  for (const shape of [
    { ...good, schema: 2 },
    { schema: 1, handBound: [], unread: [] },
    { ...good, handBound: [{ module: 'session-resume', name: 'REGISTRY', path: 'x.mjs', line: 3 }] },
    { ...good, unread: [{ module: 'session-resume', name: 'OLD', path: 'x.mjs', line: '3' }] },
    { ...good, lines: [{ line: 3 }] },
    [],
  ]) {
    put(path.dirname(file), 'bindings-refused.json', shape);
    blockedOn(await check(top, home), what);
  }
  // a directory at the record's path cannot be vouched for either
  fs.rmSync(file);
  fs.mkdirSync(file);
  blockedOn(await check(top, home), what);
});

test('check (DEC-70): with no mainline in the working-tree harness.json, the stubs are checked against the name they bake', async () => {
  const { writeStubs } = await load('stubs/index.mjs');
  const top = await v14Repo('baked');
  await writeStubs({ top, mainline: 'trunk' });
  assert.ok(read(top, '.githooks/pre-commit').split('\n').includes("MAINLINE='trunk'"));
  put(top, '.agents/harness.json', { schema: 1, bindings: { 'session-resume': { MAX_BYTES: 5000 } } });
  const r = await check(top);
  assert.ok(r.lines.includes('MIGRATE check OK stubs 4 current'), r.lines.join('\n'));
  assert.ok(!r.lines.some(l => l.startsWith('MIGRATE check FAIL stub ')), r.lines.join('\n'));
  // a file that names a mainline still sets it: release against trunk stubs is four stale stubs
  put(top, '.agents/harness.json', { schema: 1, mainline: 'release', bindings: { 'session-resume': { MAX_BYTES: 5000 } } });
  const stale = await check(top);
  assert.deepStrictEqual(stale.lines.filter(l => l.startsWith('MIGRATE check FAIL stub ')), ['pre-commit', 'pre-merge-commit', 'reference-transaction', 'pre-push']
    .map(n => `MIGRATE check FAIL stub .githooks/${n} stale; harness migrate --apply rewrites it`), stale.lines.join('\n'));
  assert.ok(!stale.lines.includes('MIGRATE check OK stubs 4 current'), stale.lines.join('\n'));
});

// ---- fx4a2 r2 (B-1, B-3): a record belongs to its repository through its snapshot's index.json top ---------

/** A snapshot <home>/migrate/<project>/<stamp>/ with an index.json naming `top` (or `index` as written, null: none) and a record. -> the record's path */
function putSnapshot(home, project, stamp, { top = null, index = undefined, record }) {
  const dir = path.join(home, 'migrate', project, stamp);
  if (index !== null) put(dir, 'index.json', index !== undefined ? index : { schema: 1, top: fs.realpathSync(top), at: '2026-11-27T00:00:00.000Z', files: [], created: [] });
  return putRecord(home, project, stamp, record);
}

test('check (fx4a2 r2): records are read by the repository their snapshot names, under any project name; one under the named project that names none FAILs', async () => {
  const top = await v14Repo('rec-repo');
  const other = await v14Repo('rec-repo-other');
  const hand = { module: 'session-resume', name: 'REGISTRY', field: 'registry', default: '.claude/registry.md', path: '.claude/hooks/session-resume.mjs', line: 3 };
  const gone = "MIGRATE check FAIL session-resume.REGISTRY: bound by hand at migrate (the old install's code at .claude/hooks/session-resume.mjs:3), now gone from .agents/harness.json: bind it again";
  const record = { schema: 1, handBound: [hand], unread: [], lines: [] };
  // another repository's record, under the named project and under another name: never read
  const home = tmpDir('rec-repo-home');
  putSnapshot(home, 'shop', '20261126-101500', { top: other, record });
  putSnapshot(home, 'renamed', '20261126-101600', { top: other, record });
  // a record with no index under another name: ignored
  putSnapshot(home, 'renamed', '20261126-101700', { index: null, record });
  assert.deepStrictEqual((await check(top, home)).lines.filter(isRefused), [SKIP_LINE]);
  // this repository's record under another project name is read (an owner rename): the hold stands
  putSnapshot(home, 'renamed', '20261126-101800', { top, record });
  const read1 = await check(top, home);
  assert.ok(read1.lines.includes(gone), read1.lines.join('\n'));
  assert.ok(!read1.lines.includes(SKIP_LINE), read1.lines.join('\n'));
  // the other repository reads only its own two records
  const o = await check(other, home);
  assert.ok(o.lines.includes(gone), o.lines.join('\n'));
  // a record under the named project whose index names no repository cannot be traced: it FAILs, closed
  const lost = tmpDir('rec-repo-lost');
  for (const [i, index] of [null, '{ not json', { schema: 1 }, { schema: 1, top: 7 }].entries()) {
    const file = putSnapshot(lost, 'shop', `20261126-10150${i}`, { index, record: { schema: 1, handBound: [], unread: [], lines: [] } });
    const what = `refused-bindings record ${file}: its snapshot's index.json does not name a repository`;
    const r = await check(top, lost);
    assert.ok(r.lines.includes(`MIGRATE check FAIL ${what}`), r.lines.join('\n'));
    assert.strictEqual(r.code, 1);
  }
  // an index.json that is a directory is not a regular file
  const dirIndex = tmpDir('rec-repo-dirindex');
  const file = putSnapshot(dirIndex, 'shop', '20261126-101500', { index: null, record: { schema: 1, handBound: [], unread: [], lines: [] } });
  fs.mkdirSync(path.join(path.dirname(file), 'index.json'));
  blockedOn(await check(top, dirIndex), `refused-bindings record ${file}: its snapshot's index.json does not name a repository`);
});

test('checklist: the AGENTS.md items name only the blocks that go, and the pointer item when none is there', async () => {
  const { checklist, AGENTS_KEEP } = await load('migrate/checklist.mjs');
  assert.deepStrictEqual(AGENTS_KEEP, ['rules', 'policy', 'risk-map', 'merge', 'pointer', 'earned']);
  const top = tmpDir('checklist');
  const block = id => [`<!-- harness:begin ${id} -->`, `${id} text`, `<!-- harness:end ${id} -->`];
  put(top, 'AGENTS.md', agentsText(...['rules', 'policy', 'risk-map', 'merge', 'run', 'commands', 'earned'].map(block)));
  put(top, PAGE, pageText());
  const items = checklist({ plan: {}, top, snapshotDir: tmpDir('snap'), runtimeDir: SKILL });
  const agents = items.filter(l => l.startsWith('MIGRATE checklist AGENTS.md'));
  // lines: 1 title, 2 blank, then each block 3 lines and a blank: run at 19, commands at 23
  assert.deepStrictEqual(agents, [
    'MIGRATE checklist AGENTS.md:19 harness:begin run: replace the harness blocks with the one pointer block',
    'MIGRATE checklist AGENTS.md:23 harness:begin commands: replace the harness blocks with the one pointer block',
    POINTER_ITEM,
  ]);
  assert.strictEqual(items[items.length - 1], 'MIGRATE checklist run harness migrate --check');

  // an own hook outside a stub path keeps its harness calls: each is an item; a stub-path hook's are not (T2 edits them)
  const ownHooks = [
    { name: 'commit-msg', path: '.githooks/commit-msg', stubPath: false, guardCalls: [{ line: 2, cmd: 'sh .githooks/harness-guard.sh "$1"' }] },
    { name: 'pre-commit', path: '.githooks/pre-commit', stubPath: true, guardCalls: [{ line: 3, cmd: 'sh .githooks/harness-guard.sh' }] },
  ];
  const hooks = checklist({ plan: { files: { ownHooks } }, top, snapshotDir: tmpDir('snap'), runtimeDir: SKILL })
    .filter(l => l.startsWith('MIGRATE checklist .githooks/'));
  assert.deepStrictEqual(hooks, [
    'MIGRATE checklist .githooks/commit-msg:2 runs sh .githooks/harness-guard.sh "$1", a harness file migrate deleted: drop the line; the stubs run the guard now',
  ]);

  put(top, 'AGENTS.md', agentsText(...['rules', 'pointer', 'earned'].map(block)));
  const kept = checklist({ plan: {}, top, snapshotDir: tmpDir('snap'), runtimeDir: SKILL });
  assert.deepStrictEqual(kept.filter(l => l.startsWith('MIGRATE checklist AGENTS.md')), []);
});
