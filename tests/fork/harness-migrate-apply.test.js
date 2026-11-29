/**
 * Tests for harness migrate --apply (skills/harness-bootstrap/runtime/migrate/{apply,snapshot,checklist}.mjs):
 * the snapshot outside the repository (N9), the apply steps in order, the restore on a failed check or a
 * throw, the prechecks that write nothing, and the dry run after apply. Every repository is built in a
 * temp dir under os.tmpdir(); its plan comes from the real planBindings and planFiles.
 */

const { test } = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, '..', '..');
const SKILL = path.join(ROOT, 'skills', 'harness-bootstrap');
const MIGRATE = path.join(SKILL, 'runtime', 'migrate');
const load = name => import(pathToFileURL(path.join(MIGRATE, name)).href);

// git reads no user or system config, and finds no repository above a temp dir.
const TMP = fs.realpathSync(os.tmpdir());
process.env.GIT_CONFIG_GLOBAL = '/dev/null';
process.env.GIT_CONFIG_NOSYSTEM = '1';
process.env.GIT_CEILING_DIRECTORIES = TMP;
for (const k of Object.keys(process.env)) {
  if (/^GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|PREFIX|OBJECT_DIRECTORY)$/.test(k)) delete process.env[k];
}
// A guard: anything that falls back to the process home lands in a temp dir, never the real one.
process.env.HOME = fs.realpathSync(fs.mkdtempSync(path.join(TMP, 'harness-migrate-apply-guard-')));
delete process.env.HARNESS_HOME;

const made = [process.env.HOME];
process.on('exit', () => {
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});

function tmpDir(tag) {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(TMP, `harness-migrate-apply-${tag}-`)));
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
const exists = (top, rel) => fs.existsSync(path.join(top, rel));
const MIDDOT = String.fromCharCode(0xb7);
const NOW = new Date(2026, 10, 26, 9, 30, 5); // local time: stamp 20261126-093005, date 2026-11-26
const STUBS = ['pre-commit', 'pre-merge-commit', 'reference-transaction', 'pre-push'];
const OURS = 'node "$CLAUDE_PROJECT_DIR/.claude/hooks/command-guard.mjs"';
const OWNER = 'npx prettier --write .';

/** Every file under dir with its mode and content hash; `.git` left out unless asked for. */
function walk(dir, { git = false } = {}) {
  const out = {};
  const visit = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const abs = path.join(d, e.name);
      const rel = path.relative(dir, abs);
      if (!git && rel === '.git') continue;
      const st = fs.lstatSync(abs);
      if (e.isDirectory()) visit(abs);
      else {
        const hash = e.isFile() ? crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex') : fs.readlinkSync(abs);
        out[rel] = `${(st.mode & 0o7777).toString(8)} ${hash}`;
      }
    }
  };
  visit(dir);
  return out;
}

function git(cwd, args) {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8' });
  assert.strictEqual(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}

const ALIAS = {
  MAIN: 'mainline', MAINLINE: 'mainline', REGISTRY: 'registry', ID_PATTERN: 'idPattern',
  STATE_DIR: 'dirs.state', STEPS_DIR: 'dirs.steps', PLANS_DIR: 'dirs.plans',
};
const aliasOf = (m, n) => ALIAS[n] || null;

/** The fake stubs writer: one line in each of the four stub paths. */
function fakeStubs({ top }) {
  const created = [];
  for (const n of STUBS) {
    put(top, `.githooks/${n}`, `exec harness git-hook ${n} "$@"\n`, 0o755);
    created.push(`.githooks/${n}`);
  }
  return { lines: [`MIGRATE stubs OK ${created.length}`], created };
}

/**
 * A small committed install: 3 provided files (scripts/lib/ empties, scripts/ keeps a file), an own
 * pre-commit with a `bun test` line, a settings file with one of ours and one owner hook, a .gitignore
 * and an AGENTS.md merge block holding a v12 standing grant. The plan is built with the real
 * planBindings, planFiles and formatPlan. With guardCopy, .githooks/pre-merge-commit is a provided guard
 * copy (as in a v12 or v13 install). With hooksPath, core.hooksPath is set after the commit, before the
 * plan. With husky (DEC-39), husky's .husky/_ runs the hooks: .husky/pre-commit calls the provided
 * .githooks/harness-guard.sh and runs the full suite, husky wraps pre-commit, pre-push and post-merge,
 * and .githooks holds no own hook. With huskyCopy (DEC-41, F-33), husky also wraps reference-transaction
 * and .husky/reference-transaction is a provided guard copy. A1 (DEC-53): ownHook false leaves out the own
 * .githooks/pre-commit; guardCopies names more .githooks provided guard copies; extra ({rel: [text, mode]}) is
 * written last before the commit; gitHooks ({name: [text, mode]}) goes into .git/hooks after the commit, where
 * git runs it with core.hooksPath unset; ready false skips the READY assert. fx4a2: entries are more manifest
 * entries, existing is planBindings' existing. -> { top, home, plan, v12Line }
 */
async function buildRepo(tag, {
  guardCopy = false, hooksPath = null, husky = false, huskyCopy = false, ownHook = true, guardCopies = [], extra = {}, gitHooks = {}, ready = true,
  entries = [], existing = null,
} = {}) {
  const { loadHistory, grantsPresentIn } = await load('history.mjs');
  const { readManifest } = await load('manifest.mjs');
  const { planBindings } = await load('bindings-plan.mjs');
  const { planFiles } = await load('files-plan.mjs');
  const { formatPlan } = await load('report.mjs');
  const history = loadHistory();
  const standing = grantsPresentIn(history, 10, 13);
  assert.strictEqual(standing.length, 1, 'one v10-v13 standing default in history.json');
  const v12Line = standing[0].replace(/ \. /g, ` ${MIDDOT} `);

  const top = tmpDir(`${tag}-repo`);
  const home = tmpDir(`${tag}-home`);
  git(top, ['init', '-q', '-b', 'main']);
  put(top, '.agents/harness-manifest.json', {
    schema: 1,
    skillVersion: 12,
    entries: [
      { path: 'AGENTS.md', block: 'merge', kind: 'reviewed' },
      { path: '.agents/harness-models.json', kind: 'generated', template: 'templates/harness-models.json' },
      { path: 'scripts/run-counted.mjs', kind: 'generated', template: 'templates/scripts/run-counted.mjs' },
      { path: 'scripts/lib/run-counted-core.mjs', kind: 'generated', template: 'templates/scripts/lib/run-counted-core.mjs' },
      ...(guardCopy ? [{ path: '.githooks/pre-merge-commit', kind: 'generated', template: 'templates/harness-guard.sh' }] : []),
      ...(husky ? [{ path: '.githooks/harness-guard.sh', kind: 'generated', template: 'templates/harness-guard.sh' }] : []),
      ...(huskyCopy ? [{ path: '.husky/reference-transaction', kind: 'generated', template: 'templates/harness-guard.sh' }] : []),
      ...guardCopies.map(n => ({ path: `.githooks/${n}`, kind: 'generated', template: 'templates/harness-guard.sh' })),
      ...entries,
    ],
  });
  for (const n of guardCopies) put(top, `.githooks/${n}`, lines('#!/bin/sh', '# harness-bootstrap commit guard (generated).', 'exit 0'), 0o755);
  if (guardCopy) put(top, '.githooks/pre-merge-commit', lines('#!/bin/sh', '# harness-bootstrap commit guard (generated).', 'exit 0'), 0o755);
  put(top, '.agents/harness-models.json', { hosts: {} });
  put(top, 'scripts/run-counted.mjs', lines('// the copied counted runner', 'process.exit(0);'), 0o755);
  put(top, 'scripts/lib/run-counted-core.mjs', lines('// the copied counted runner core', 'export const x = 1;'));
  put(top, 'scripts/build.sh', lines('#!/bin/sh', 'echo build'), 0o755);
  if (husky) {
    put(top, '.githooks/harness-guard.sh', lines('#!/bin/sh', '# harness-bootstrap commit guard (generated).', 'exit 0'), 0o755);
    put(top, '.husky/_/h', lines('#!/usr/bin/env sh', 'sh -e "$s" "$@"'), 0o755);
    put(top, '.husky/_/.gitignore', lines('*'));
    for (const n of ['pre-commit', 'pre-push', 'post-merge']) put(top, `.husky/_/${n}`, lines('#!/usr/bin/env sh', '. "$(dirname "$0")/h"'), 0o755);
    put(top, '.husky/pre-commit', lines('sh .githooks/harness-guard.sh "$@" || exit 1', 'bun test'));
    if (huskyCopy) {
      put(top, '.husky/_/reference-transaction', lines('#!/usr/bin/env sh', '. "$(dirname "$0")/h"'), 0o755);
      put(top, '.husky/reference-transaction', lines('#!/bin/sh', '# harness-bootstrap commit guard (generated).', 'exec sh .githooks/harness-guard.sh "$@"'), 0o644);
    }
  } else if (ownHook) {
    put(top, '.githooks/pre-commit', lines(
      '#!/bin/sh',
      '# the project pre-commit',
      'bun run lint || exit 1',
      'bun test || exit 1',
      'echo "pre-commit: ok"',
    ), 0o755);
  }
  put(top, '.claude/settings.json', {
    permissions: { allow: ['Bash(bun test *)'] },
    hooks: {
      PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: OURS, timeout: 10 }] }],
      PostToolUse: [{ matcher: 'Edit|Write', hooks: [{ type: 'command', command: OWNER, timeout: 30 }] }],
    },
  });
  put(top, '.gitignore', lines('node_modules/'));
  put(top, 'AGENTS.md', lines(
    '# Agents',
    '',
    '<!-- harness:begin merge -->',
    v12Line,
    'Push deploys: no',
    '<!-- harness:end merge -->',
  ));
  put(top, '.agents/skills/task-runner/SKILL.md', lines('---', 'name: task-runner', '---', '', '# Task runner'));
  put(top, 'package.json', { name: 'fixture', private: true, scripts: { test: 'bun test' } });
  for (const [rel, [text, mode]] of Object.entries(extra)) put(top, rel, text, mode);
  git(top, ['add', '-A']);
  git(top, ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-q', '-m', 'install']);
  for (const [n, [text, mode]] of Object.entries(gitHooks)) put(top, `.git/hooks/${n}`, text, mode);
  if (husky) git(top, ['config', 'core.hooksPath', path.join(top, '.husky/_')]);
  else if (hooksPath !== null) git(top, ['config', 'core.hooksPath', hooksPath === 'abs' ? path.join(top, '.githooks') : hooksPath]);

  const m = readManifest(top);
  const bindings = planBindings({ top, manifest: m.manifest, history, runtimeDir: SKILL, aliasOf, host: 'mac', project: 'fixture', existing });
  const files = planFiles({ top, manifest: m.manifest, history, gates: bindings.harnessJson.gates || [] });
  const report = formatPlan({ manifest: m, bindings, files });
  if (ready) assert.strictEqual(report.ready, true, report.lines.join('\n'));
  return { top, home, v12Line, dry: report.lines, plan: { manifest: m.manifest, bindings, files, ready: report.ready } };
}

test('snapshot: stamps, refused paths, created paths and a restore', async () => {
  const { takeSnapshot, recordCreated, restoreSnapshot } = await load('snapshot.mjs');
  const top = tmpDir('snap-repo');
  const home = tmpDir('snap-home');
  put(top, 'a/b.txt', 'b\n', 0o640);
  put(top, 'run.sh', '#!/bin/sh\n', 0o755);
  assert.throws(() => takeSnapshot({ top, harnessHome: home, project: 'p', paths: ['../x'], now: NOW }), /leaves the repository/);
  assert.throws(() => takeSnapshot({ top, harnessHome: home, project: 'p', paths: ['/etc/hosts'], now: NOW }), /absolute/);
  assert.throws(() => takeSnapshot({ top, harnessHome: path.join(top, 'home'), project: 'p', paths: [], now: NOW }), /inside the repository/);
  const one = takeSnapshot({ top, harnessHome: home, project: 'p', paths: ['run.sh', 'a/b.txt', 'gone.txt'], now: NOW });
  assert.strictEqual(one.dir, path.join(home, 'migrate', 'p', '20261126-093005'));
  assert.deepStrictEqual(one.index.files.map(f => [f.path, f.mode.toString(8)]), [['a/b.txt', '640'], ['run.sh', '755']]);
  assert.strictEqual(one.index.top, top);
  const two = takeSnapshot({ top, harnessHome: home, project: 'p', paths: ['run.sh'], now: NOW });
  const three = takeSnapshot({ top, harnessHome: home, project: 'p', paths: ['run.sh'], now: NOW });
  assert.deepStrictEqual([path.basename(two.dir), path.basename(three.dir)], ['20261126-093005-2', '20261126-093005-3']);

  const before = walk(top);
  recordCreated(one.dir, ['new/deep/c.txt', 'a/b.txt']);
  put(top, 'new/deep/c.txt', 'c\n');
  put(top, 'a/b.txt', 'changed\n', 0o600);
  fs.rmSync(path.join(top, 'run.sh'));
  assert.deepStrictEqual(restoreSnapshot({ dir: one.dir, top }), { ok: true, lines: ['MIGRATE restore OK 2 files'] });
  assert.deepStrictEqual(walk(top), before);
  assert.strictEqual(exists(top, 'new'), false, 'the emptied directories are gone');

  const other = tmpDir('snap-other');
  const refused = restoreSnapshot({ dir: one.dir, top: other });
  assert.strictEqual(refused.ok, false);
  assert.match(refused.lines[0], /^MIGRATE restore FAIL .* is not the snapshot's repository /);
});

test('apply: READY, every step done, the snapshot outside the repository; restore puts the tree back', async () => {
  const { applyMigration } = await load('apply.mjs');
  const { restoreSnapshot } = await load('snapshot.mjs');
  const { V14_GRANT } = await load('files-plan.mjs');
  const { top, home, plan, v12Line } = await buildRepo('ready');
  const before = walk(top);
  const r = await applyMigration({ top, harnessHome: home, project: 'fixture', plan, now: NOW, writeStubs: fakeStubs });
  assert.strictEqual(r.code, 0, r.lines.join('\n'));
  assert.strictEqual(r.lines[r.lines.length - 1], 'MIGRATE READY');
  assert.strictEqual(r.lines[r.lines.length - 2], 'MIGRATE checklist run harness migrate --check');

  // harness.json
  assert.deepStrictEqual(JSON.parse(read(top, '.agents/harness.json')), plan.bindings.harnessJson);
  assert.strictEqual(read(top, '.agents/harness.json'), `${JSON.stringify(plan.bindings.harnessJson, null, 2)}\n`);
  // the provided files gone, and the emptied dir with them
  for (const p of plan.files.provided) assert.strictEqual(exists(top, p), false, p);
  assert.strictEqual(exists(top, 'scripts/lib'), false, 'scripts/lib emptied and removed');
  assert.strictEqual(exists(top, 'scripts/build.sh'), true, 'scripts/ keeps its own file');
  // the own pre-commit moved to .local, its T2 line neutralized
  const local = read(top, '.githooks/pre-commit.local');
  assert.match(local, /^#!\/bin\/sh\n# harness migrate \(T2\) 2026-11-26: line 4 was: bun test\n/);
  assert.ok(local.split('\n').includes('true || exit 1'), local);
  assert.strictEqual((fs.statSync(path.join(top, '.githooks/pre-commit.local')).mode & 0o777).toString(8), '755');
  // the stubs, and core.hooksPath
  for (const n of STUBS) assert.strictEqual(read(top, `.githooks/${n}`), `exec harness git-hook ${n} "$@"\n`);
  const absHooks = path.join(fs.realpathSync(top), '.githooks');
  assert.strictEqual(git(top, ['config', '--get', 'core.hooksPath']).trim(), absHooks);
  assert.ok(r.lines.includes(`MIGRATE hooks OK core.hooksPath ${absHooks}`), r.lines.join('\n'));
  // settings: ours gone, the owner's kept
  const settings = JSON.parse(read(top, '.claude/settings.json'));
  assert.deepStrictEqual(settings.hooks, { PostToolUse: [{ matcher: 'Edit|Write', hooks: [{ type: 'command', command: OWNER, timeout: 30 }] }] });
  assert.deepStrictEqual(settings.permissions, { allow: ['Bash(bun test *)'] });
  // the grant, .gitignore, the manifest
  assert.ok(read(top, 'AGENTS.md').split('\n').includes(V14_GRANT));
  assert.ok(!read(top, 'AGENTS.md').split('\n').includes(v12Line));
  assert.ok(r.lines.includes('MIGRATE grants REWRITE AGENTS.md:4'));
  assert.strictEqual(read(top, '.gitignore'), lines('node_modules/', '.agents/harness/daily/'));
  assert.strictEqual(exists(top, '.agents/harness-manifest.json'), false);
  // the snapshot is under harnessHome, not in the repository
  assert.strictEqual(r.snapshotDir, path.join(home, 'migrate', 'fixture', '20261126-093005'));
  assert.ok(r.lines.includes(`MIGRATE snapshot OK ${r.snapshotDir} 8 files`), r.lines.join('\n'));
  const old = walk(path.join(r.snapshotDir, 'old'));
  for (const p of ['.agents/harness-manifest.json', '.githooks/pre-commit', 'scripts/lib/run-counted-core.mjs', 'AGENTS.md']) {
    assert.strictEqual(old[p], before[p], `snapshot copy of ${p}`);
  }
  assert.ok(!Object.keys(walk(top)).some(p => p.includes('migrate/fixture')), 'no snapshot inside the repository');
  assert.ok(r.lines.some(l => l.startsWith('MIGRATE checklist page .agents/skills/task-runner/SKILL.md 5 lines')));
  assert.ok(!r.lines.some(l => l.startsWith('MIGRATE checklist AGENTS.md:3 ')), 'the merge block stays, the checklist names it not');
  assert.ok(r.lines.includes('MIGRATE checklist AGENTS.md: add the pointer block <!-- harness:begin pointer --> naming .agents/skills/task-runner/SKILL.md and $HARNESS_HOME/runtime/current/reference/runner.md'));

  // restore: the tree byte-equal to before, .git untouched by the restore
  const gitBefore = walk(path.join(top, '.git'), { git: true });
  const res = restoreSnapshot({ dir: r.snapshotDir, top });
  assert.deepStrictEqual(res, { ok: true, lines: ['MIGRATE restore OK 8 files'] });
  assert.deepStrictEqual(walk(top), before);
  assert.deepStrictEqual(walk(path.join(top, '.git'), { git: true }), gitBefore, 'restore left .git alone');
});

test('apply: a check that returns DIFF restores the tree and blocks', async () => {
  const { applyMigration } = await load('apply.mjs');
  const { top, home, plan } = await buildRepo('diff');
  const before = walk(top);
  let seen = null;
  const checks = [
    { name: 'replay', run: async (ctx) => { seen = ctx; return { status: 'SKIP', lines: ['no sessions'] }; } },
    { name: 'matrix', run: async () => ({ status: 'DIFF', lines: ['MIGRATE matrix DIFF guard: 1 answer changed'] }) },
  ];
  const r = await applyMigration({ top, harnessHome: home, project: 'fixture', plan, now: NOW, writeStubs: fakeStubs, checks });
  assert.strictEqual(r.code, 1);
  assert.strictEqual(r.lines[r.lines.length - 1], 'MIGRATE BLOCKED matrix');
  assert.ok(r.lines.includes('MIGRATE replay SKIP no sessions'));
  assert.ok(r.lines.includes('MIGRATE matrix DIFF guard: 1 answer changed'));
  assert.ok(r.lines.includes('MIGRATE restore OK 8 files'));
  assert.deepStrictEqual(seen, { top, oldDir: path.join(r.snapshotDir, 'old') });
  assert.deepStrictEqual(walk(top), before);
  assert.strictEqual(spawnSync('git', ['-C', top, 'config', '--get', 'core.hooksPath']).status, 1, 'core.hooksPath still unset');
});

test('apply DEC-90: the snapshot holds the old review-gate core and every module it imports, an own helper too, so the replay loads it', async () => {
  const { applyMigration } = await load('apply.mjs');
  const { top, home, plan } = await buildRepo('closure', {
    extra: {
      'scripts/lib/review-gate-core.mjs': [lines("import { a } from './own-args.mjs';", 'export const decide = () => a;'), 0o644],
      'scripts/lib/own-args.mjs': [lines("export { b as a } from './own-deep.mjs';"), 0o644],
      'scripts/lib/own-deep.mjs': [lines('export const b = 1;'), 0o644],
      'scripts/lib/not-imported.mjs': [lines('export const c = 1;'), 0o644],
    },
  });
  const before = walk(top);
  let held = null;
  const checks = [{
    name: 'replay',
    run: async (ctx) => {
      held = Object.keys(walk(ctx.oldDir)).filter(p => p.startsWith('scripts/lib/')).sort();
      return { status: 'DIFF', lines: ['MIGRATE replay DIFF cells'] };
    },
  }];
  const r = await applyMigration({ top, harnessHome: home, project: 'fixture', plan, now: NOW, writeStubs: fakeStubs, checks });
  assert.strictEqual(r.lines[r.lines.length - 1], 'MIGRATE BLOCKED replay', r.lines.join('\n'));
  assert.deepStrictEqual(held, ['scripts/lib/own-args.mjs', 'scripts/lib/own-deep.mjs', 'scripts/lib/review-gate-core.mjs', 'scripts/lib/run-counted-core.mjs']);
  assert.ok(r.lines.includes('MIGRATE restore OK 11 files'), r.lines.join('\n'));
  assert.deepStrictEqual(walk(top), before);
});

test('apply: a dirty tracked file blocks with nothing written, not even a snapshot', async () => {
  const { applyMigration } = await load('apply.mjs');
  const { top, home, plan } = await buildRepo('dirty');
  fs.appendFileSync(path.join(top, 'package.json'), '\n');
  const before = walk(top);
  const r = await applyMigration({ top, harnessHome: home, project: 'fixture', plan, now: NOW, writeStubs: fakeStubs });
  assert.strictEqual(r.code, 1);
  assert.deepStrictEqual(r.lines, ['MIGRATE BLOCKED uncommitted changes to tracked files: M package.json']);
  assert.strictEqual(r.snapshotDir, null);
  assert.deepStrictEqual(walk(top), before);
  assert.deepStrictEqual(fs.readdirSync(home), [], 'no snapshot dir');
});

test('apply: core.hooksPath .husky blocks; a plan not ready blocks', async () => {
  const { applyMigration } = await load('apply.mjs');
  const { top, home, plan } = await buildRepo('husky');
  git(top, ['config', 'core.hooksPath', '.husky']);
  const before = walk(top);
  const r = await applyMigration({ top, harnessHome: home, project: 'fixture', plan, now: NOW, writeStubs: fakeStubs });
  // DEC-39: a hooks dir that is neither .githooks nor husky's .husky/_ blocks, naming the fix
  assert.deepStrictEqual([r.code, r.lines], [1, [`MIGRATE BLOCKED core.hooksPath is .husky, not .githooks or husky's .husky/_: move its hooks to .githooks, set core.hooksPath to ${path.join(top, '.githooks')}, then run harness migrate again`]]);
  const n = await applyMigration({ top, harnessHome: home, project: 'fixture', plan: { ...plan, ready: false }, now: NOW, writeStubs: fakeStubs });
  assert.strictEqual(n.code, 1);
  assert.match(n.lines[0], /^MIGRATE BLOCKED the plan is not ready/);
  assert.deepStrictEqual(walk(top), before);
  assert.deepStrictEqual(fs.readdirSync(home), []);
});

test('apply (DEC-39): core.hooksPath at the own .githooks, absolute, is left as written', async () => {
  const { applyMigration } = await load('apply.mjs');
  const { top, home, plan } = await buildRepo('abs-githooks', { hooksPath: 'abs' });
  const r = await applyMigration({ top, harnessHome: home, project: 'fixture', plan, now: NOW, writeStubs: fakeStubs });
  assert.strictEqual(r.code, 0, r.lines.join('\n'));
  assert.strictEqual(git(top, ['config', '--get', 'core.hooksPath']).trim(), path.join(top, '.githooks'));
  assert.ok(!r.lines.some((l) => l.startsWith('MIGRATE hooks OK core.hooksPath')), r.lines.join('\n'));
  assert.strictEqual(exists(top, '.githooks/pre-commit.local'), true);
  for (const n of STUBS) assert.strictEqual(read(top, `.githooks/${n}`), `exec harness git-hook ${n} "$@"\n`);
});

test('apply: a relative core.hooksPath at the own .githooks is rewritten absolute; git run inside .git then finds the hooks', async () => {
  const { applyMigration } = await load('apply.mjs');
  for (const v of ['.githooks', './.githooks']) {
    const { top, home, plan } = await buildRepo(`rel-githooks-${v.length}`, { hooksPath: v });
    const absHooks = path.join(fs.realpathSync(top), '.githooks');
    const inGitDir = () => git(path.join(top, '.git'), ['rev-parse', '--git-path', 'hooks']).trim();
    // the hole: from inside .git, the relative value names .git/.githooks, where no hook is
    if (v === '.githooks') assert.strictEqual(inGitDir(), '.githooks');
    const r = await applyMigration({ top, harnessHome: home, project: 'fixture', plan, now: NOW, writeStubs: fakeStubs });
    assert.strictEqual(r.code, 0, r.lines.join('\n'));
    assert.strictEqual(git(top, ['config', '--get', 'core.hooksPath']).trim(), absHooks, v);
    assert.ok(r.lines.includes(`MIGRATE hooks REWRITE core.hooksPath -> ${absHooks}`), `${v}\n${r.lines.join('\n')}`);
    assert.ok(!r.lines.some((l) => l.startsWith('MIGRATE hooks OK core.hooksPath')), r.lines.join('\n'));
    if (v === '.githooks') assert.strictEqual(inGitDir(), absHooks, 'git run inside .git finds the stubs');
  }
});

test('apply: a relative core.hooksPath is put back as written when the apply fails; a failing check never changes it', async () => {
  const { applyMigration } = await load('apply.mjs');
  const { top, home, plan } = await buildRepo('rel-undo', { hooksPath: '.githooks' });
  const before = walk(top);
  const checks = [{ name: 'matrix', run: async () => ({ status: 'DIFF', lines: ['MIGRATE matrix DIFF guard: 1 answer changed'] }) }];
  const d = await applyMigration({ top, harnessHome: home, project: 'fixture', plan, now: NOW, writeStubs: fakeStubs, checks });
  assert.strictEqual(d.lines[d.lines.length - 1], 'MIGRATE BLOCKED matrix', d.lines.join('\n'));
  assert.deepStrictEqual(walk(top), before);
  assert.strictEqual(git(top, ['config', '--get', 'core.hooksPath']).trim(), '.githooks');
  // a failure after the stubs step (a grant file that is gone throws in step 11) runs the undo
  const files = { ...plan.files, grants: [...plan.files.grants, { file: 'docs/gone.md', line: 1, text: 'Grant: x', action: 'REWRITE' }] };
  const r = await applyMigration({ top, harnessHome: home, project: 'fixture', plan: { ...plan, files }, now: NOW, writeStubs: fakeStubs });
  assert.strictEqual(r.code, 1);
  assert.ok(r.lines.includes(`MIGRATE hooks REWRITE core.hooksPath -> ${path.join(fs.realpathSync(top), '.githooks')}`), r.lines.join('\n'));
  assert.ok(r.lines.includes('MIGRATE hooks OK core.hooksPath .githooks again'), r.lines.join('\n'));
  assert.strictEqual(r.lines[r.lines.length - 1], `MIGRATE BLOCKED apply failed: grant file docs/gone.md is gone; restored ${r.snapshotDir}`);
  assert.deepStrictEqual(walk(top), before);
  assert.strictEqual(git(top, ['config', '--get', 'core.hooksPath']).trim(), '.githooks');
});

test('apply (DEC-39): under husky each hook husky wraps calls its stub, core.hooksPath stays, and a restore puts the tree back', async () => {
  const { applyMigration } = await load('apply.mjs');
  const { restoreSnapshot } = await load('snapshot.mjs');
  const { top, home, plan } = await buildRepo('husky-apply', { husky: true });
  const before = walk(top);
  const r = await applyMigration({ top, harnessHome: home, project: 'fixture', plan, now: NOW, writeStubs: fakeStubs });
  assert.strictEqual(r.code, 0, r.lines.join('\n'));
  // the guard call becomes the stub call, the full suite goes (T2), the rest stays
  assert.strictEqual(read(top, '.husky/pre-commit'), lines(
    '# harness migrate 2026-11-26: husky runs the stub; line 1 was: sh .githooks/harness-guard.sh "$@"',
    '# harness migrate (T2) 2026-11-26: line 2 was: bun test',
    '.githooks/pre-commit "$@" || exit 1',
    'true',
  ));
  // husky wraps pre-push and the project had none: migrate writes it; pre-merge-commit has no wrapper, no file
  assert.strictEqual(read(top, '.husky/pre-push'), lines('# harness migrate 2026-11-26: husky runs the harness stub', '.githooks/pre-push "$@" || exit 1'));
  assert.strictEqual(exists(top, '.husky/pre-merge-commit'), false);
  assert.strictEqual(exists(top, '.husky/post-merge'), false);
  for (const l of [
    'MIGRATE hooks OK pre-commit edited .husky/pre-commit, runs .githooks/pre-commit',
    'MIGRATE hooks OK pre-push created .husky/pre-push, runs .githooks/pre-push',
  ]) assert.ok(r.lines.includes(l), `${l}\n${r.lines.join('\n')}`);
  // husky's core.hooksPath stays; the stubs are written, the guard copy is gone
  assert.strictEqual(git(top, ['config', '--get', 'core.hooksPath']).trim(), path.join(top, '.husky/_'));
  assert.ok(!r.lines.some((l) => l.startsWith('MIGRATE hooks OK core.hooksPath')), r.lines.join('\n'));
  for (const n of STUBS) assert.strictEqual(read(top, `.githooks/${n}`), `exec harness git-hook ${n} "$@"\n`);
  assert.strictEqual(exists(top, '.githooks/harness-guard.sh'), false);
  // a restore removes the hook it created and puts the edited one back
  const res = restoreSnapshot({ dir: r.snapshotDir, top });
  assert.strictEqual(res.ok, true, res.lines.join('\n'));
  assert.deepStrictEqual(walk(top), before);
});

test('apply (DEC-41): a harness copy at a husky stub path is replaced by the stub call, never deleted; a restore puts it back (F-33)', async () => {
  const { applyMigration } = await load('apply.mjs');
  const { restoreSnapshot } = await load('snapshot.mjs');
  const { top, home, plan } = await buildRepo('husky-copy', { husky: true, huskyCopy: true });
  assert.ok(plan.files.provided.includes('.husky/reference-transaction'), plan.files.provided.join(', '));
  const before = walk(top);
  const r = await applyMigration({ top, harnessHome: home, project: 'fixture', plan, now: NOW, writeStubs: fakeStubs });
  assert.strictEqual(r.code, 0, r.lines.join('\n'));
  assert.strictEqual(read(top, '.husky/reference-transaction'), lines('# harness migrate 2026-11-26: husky runs the harness stub', '.githooks/reference-transaction "$@" || exit 1'));
  assert.strictEqual(fs.statSync(path.join(top, '.husky/reference-transaction')).mode & 0o777, 0o755);
  const n = plan.files.provided.length - 1;
  for (const l of [
    'MIGRATE hooks OK reference-transaction replaced .husky/reference-transaction (a harness copy), runs .githooks/reference-transaction',
    `MIGRATE files OK deleted ${n}`,
  ]) assert.ok(r.lines.includes(l), `${l}\n${r.lines.join('\n')}`);
  const res = restoreSnapshot({ dir: r.snapshotDir, top });
  assert.strictEqual(res.ok, true, res.lines.join('\n'));
  assert.deepStrictEqual(walk(top), before);
});

test('apply (DEC-39): core.hooksPath changed between the plan and the apply blocks with nothing written', async () => {
  const { applyMigration } = await load('apply.mjs');
  const { top, home, plan } = await buildRepo('husky-moved', { husky: true });
  git(top, ['config', '--unset', 'core.hooksPath']);
  const before = walk(top);
  const r = await applyMigration({ top, harnessHome: home, project: 'fixture', plan, now: NOW, writeStubs: fakeStubs });
  assert.deepStrictEqual([r.code, r.lines], [1, ['MIGRATE BLOCKED core.hooksPath changed since the plan: run harness migrate --dry-run']]);
  assert.deepStrictEqual(walk(top), before);
  assert.deepStrictEqual(fs.readdirSync(home), []);
});

test('apply: a provided guard copy at a stub path gives way to the real stub', async () => {
  const { applyMigration } = await load('apply.mjs');
  const { writeStubs, stubText } = await import(pathToFileURL(path.join(SKILL, 'runtime', 'stubs', 'index.mjs')).href);
  const { top, home, plan } = await buildRepo('guard-copy', { guardCopy: true });
  assert.ok(plan.files.provided.includes('.githooks/pre-merge-commit'), plan.files.provided.join(', '));
  const r = await applyMigration({ top, harnessHome: home, project: 'fixture', plan, now: NOW, writeStubs: ({ top: t }) => writeStubs({ top: t, mainline: 'main' }) });
  assert.strictEqual(r.code, 0, r.lines.join('\n'));
  assert.strictEqual(r.lines[r.lines.length - 1], 'MIGRATE READY');
  for (const n of STUBS) assert.strictEqual(read(top, `.githooks/${n}`), stubText(n, { mainline: 'main' }), n);
  assert.strictEqual(exists(top, '.githooks/pre-merge-commit.local'), false, 'a provided copy is not an own hook');
  assert.match(read(top, '.githooks/pre-commit.local'), /bun run lint/);
});

test('apply: a throw from writeStubs restores the tree and blocks', async () => {
  const { applyMigration } = await load('apply.mjs');
  const { top, home, plan } = await buildRepo('throw');
  const before = walk(top);
  const writeStubs = ({ top: t }) => {
    put(t, '.githooks/pre-push', 'half written\n', 0o755);
    throw new Error('disk full');
  };
  const r = await applyMigration({ top, harnessHome: home, project: 'fixture', plan, now: NOW, writeStubs });
  assert.strictEqual(r.code, 1);
  assert.strictEqual(r.lines[r.lines.length - 1], `MIGRATE BLOCKED apply failed: disk full; restored ${r.snapshotDir}`);
  assert.ok(r.lines.includes('MIGRATE restore OK 8 files'));
  assert.deepStrictEqual(walk(top), before);
  assert.strictEqual(spawnSync('git', ['-C', top, 'config', '--get', 'core.hooksPath']).status, 1, 'core.hooksPath still unset');
});

test('apply: the upstream notes file is created with exactly its text; an existing one is kept byte for byte', async () => {
  const { applyMigration } = await load('apply.mjs');
  const { UPSTREAM_NOTES, UPSTREAM_NOTES_TEXT } = await load('files-plan.mjs');
  const text = lines(
    '# Upstream notes',
    '',
    '<!-- one line per harness problem: - YYYY-MM-DD | <unit id or none> | <what happened> | evidence: <...> | cost: <n>h or $<n> or none | where: template or bindings -->',
  );
  assert.strictEqual(UPSTREAM_NOTES_TEXT, text);

  const { top, home, plan } = await buildRepo('notes-new');
  assert.deepStrictEqual(plan.files.upstreamNotes, { file: UPSTREAM_NOTES, exists: false });
  const r = await applyMigration({ top, harnessHome: home, project: 'fixture', plan, now: NOW, writeStubs: fakeStubs });
  assert.strictEqual(r.code, 0, r.lines.join('\n'));
  assert.strictEqual(read(top, UPSTREAM_NOTES), text);
  assert.strictEqual((fs.statSync(path.join(top, UPSTREAM_NOTES)).mode & 0o777).toString(8), '644');
  const at = r.lines.indexOf('MIGRATE files OK created docs/harness/upstream-notes.md');
  assert.ok(at > r.lines.indexOf('MIGRATE gitignore OK added .agents/harness/daily/') && at < r.lines.indexOf('MIGRATE grants REWRITE AGENTS.md:4'), r.lines.join('\n'));

  const kept = await buildRepo('notes-kept');
  const own = Buffer.from('# Our own notes\r\n- 2026-11-01 | none | a stall | evidence: log | cost: 1h | where: template\r\nno newline at the end');
  fs.mkdirSync(path.join(kept.top, 'docs', 'harness'), { recursive: true });
  fs.writeFileSync(path.join(kept.top, UPSTREAM_NOTES), own);
  fs.chmodSync(path.join(kept.top, UPSTREAM_NOTES), 0o600);
  const k = await applyMigration({ top: kept.top, harnessHome: kept.home, project: 'fixture', plan: kept.plan, now: NOW, writeStubs: fakeStubs });
  assert.strictEqual(k.code, 0, k.lines.join('\n'));
  assert.ok(k.lines.includes('MIGRATE files OK upstream notes present'), k.lines.join('\n'));
  assert.ok(!k.lines.some(l => l.includes('created docs/harness')));
  assert.ok(fs.readFileSync(path.join(kept.top, UPSTREAM_NOTES)).equals(own), 'the same bytes');
  assert.strictEqual((fs.statSync(path.join(kept.top, UPSTREAM_NOTES)).mode & 0o777).toString(8), '600');
});

test('apply: a failure after the upstream notes step removes the file and the emptied docs/harness/, a docs/ there before stays', async () => {
  const { applyMigration } = await load('apply.mjs');
  const { top, home, plan } = await buildRepo('notes-fail');
  put(top, 'docs/guide.md', lines('# Guide'));
  git(top, ['add', 'docs/guide.md']);
  git(top, ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-q', '-m', 'docs']);
  const before = walk(top);
  // the grants step (11) comes after this one: a REWRITE line in a file that is gone throws there
  const files = { ...plan.files, grants: [...plan.files.grants, { file: 'docs/gone.md', line: 1, text: 'Grant: x', action: 'REWRITE' }] };
  const r = await applyMigration({ top, harnessHome: home, project: 'fixture', plan: { ...plan, files }, now: NOW, writeStubs: fakeStubs });
  assert.strictEqual(r.code, 1);
  assert.ok(r.lines.includes('MIGRATE files OK created docs/harness/upstream-notes.md'), r.lines.join('\n'));
  assert.strictEqual(r.lines[r.lines.length - 1], `MIGRATE BLOCKED apply failed: grant file docs/gone.md is gone; restored ${r.snapshotDir}`);
  assert.strictEqual(exists(top, 'docs/harness/upstream-notes.md'), false);
  assert.strictEqual(exists(top, 'docs/harness'), false, 'the emptied docs/harness/ is gone');
  assert.strictEqual(read(top, 'docs/guide.md'), lines('# Guide'), 'docs/ stays');
  assert.deepStrictEqual(walk(top), before);
});

test('apply: an own hook at a stub path whose .local exists blocks the plan; both files stay byte for byte (F-1)', async () => {
  const { runMigrate } = await load('run.mjs');
  const { writeHost, defaultModels } = await import(pathToFileURL(path.join(SKILL, 'runtime', 'install', 'hostfile.mjs')).href);
  const { top, home } = await buildRepo('local-exists');
  put(top, '.githooks/pre-commit.local', lines('#!/bin/sh', 'echo existing-owner-security-check'), 0o755);
  git(top, ['add', '-A']);
  git(top, ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-q', '-m', 'own local hook']);
  const hh = path.join(home, 'hh');
  writeHost(hh, { host: 'mac', models: defaultModels(SKILL) });
  const before = walk(top);
  const r = await runMigrate({ mode: 'apply', cwd: top, ctx: { home: hh, runtimeDir: SKILL } });
  assert.notStrictEqual(r.code, 0, r.lines.join('\n'));
  assert.strictEqual(r.lines[r.lines.length - 1], 'MIGRATE BLOCKED own hook .githooks/pre-commit and .githooks/pre-commit.local both exist: fold one into the other (the stub runs only .githooks/pre-commit.local), then run harness migrate again', r.lines.join('\n'));
  assert.deepStrictEqual(walk(top), before, 'nothing changed');
  assert.strictEqual(exists(top, '.agents/harness.json'), false);
  assert.ok(!fs.existsSync(path.join(hh, 'migrate')), 'no snapshot');
});

test('apply: a .local that appeared after the plan is never overwritten; the apply restores and blocks (F-1)', async () => {
  const { applyMigration } = await load('apply.mjs');
  const { top, home, plan } = await buildRepo('local-late');
  put(top, '.githooks/pre-commit.local', lines('#!/bin/sh', 'echo existing-owner-security-check'), 0o755);
  const before = walk(top);
  const r = await applyMigration({ top, harnessHome: home, project: 'fixture', plan, now: NOW, writeStubs: fakeStubs });
  assert.strictEqual(r.code, 1, r.lines.join('\n'));
  assert.match(r.lines[r.lines.length - 1], /^MIGRATE BLOCKED apply failed: .*\.githooks\/pre-commit\.local.*; restored /);
  assert.deepStrictEqual(walk(top), before);
  assert.strictEqual(spawnSync('git', ['-C', top, 'config', '--get', 'core.hooksPath']).status, 1, 'core.hooksPath still unset');
});

test('apply: a carried gate that runs a provided runtime script is written as harness run (F-2)', async () => {
  const { applyMigration } = await load('apply.mjs');
  const { top, home, plan } = await buildRepo('gate-rewrite');
  assert.ok(plan.files.provided.includes('scripts/run-counted.mjs'));
  const gate = { name: 'test', mode: 'full', cmd: 'node scripts/run-counted.mjs --kind bun --min 1 -- bun test', counted: '^COUNTED bun [1-9][0-9]* passed' };
  const withGate = { ...plan, bindings: { ...plan.bindings, harnessJson: { ...plan.bindings.harnessJson, gates: [gate] } } };
  const r = await applyMigration({ top, harnessHome: home, project: 'fixture', plan: withGate, now: NOW, writeStubs: fakeStubs, runtimeDir: SKILL });
  assert.strictEqual(r.code, 0, r.lines.join('\n'));
  assert.deepStrictEqual(JSON.parse(read(top, '.agents/harness.json')).gates, [{ ...gate, cmd: 'harness run run-counted --kind bun --min 1 -- bun test' }]);
  assert.ok(r.lines.includes('MIGRATE gates REWRITE test node scripts/run-counted.mjs -> harness run run-counted'), r.lines.join('\n'));
  assert.strictEqual(exists(top, 'scripts/run-counted.mjs'), false);
});

test('apply: the dry run after apply has nothing to do; an after-check DIFF never restores', async () => {
  const { applyMigration } = await load('apply.mjs');
  const { readManifest } = await load('manifest.mjs');
  const { formatPlan } = await load('report.mjs');
  const { top, home, plan } = await buildRepo('after');
  const afterChecks = [{ name: 'testtime', run: async () => ({ status: 'FAIL', lines: ['3 tests slower'] }) }];
  const r = await applyMigration({ top, harnessHome: home, project: 'fixture', plan, now: NOW, writeStubs: fakeStubs, afterChecks });
  assert.strictEqual(r.code, 0, r.lines.join('\n'));
  assert.ok(r.lines.includes('MIGRATE testtime DIFF FAIL 3 tests slower'), r.lines.join('\n'));
  assert.strictEqual(exists(top, '.agents/harness.json'), true);
  const again = formatPlan({ manifest: readManifest(top), bindings: null, files: null, harnessJson: exists(top, '.agents/harness.json') });
  assert.deepStrictEqual(again.lines, ['MIGRATE READY nothing to do']);
});

// ---- fx4b (DEC-60, DEC-65): the --accept file replay held in force is copied into the repository --------

const ACCEPT_COPY = '.agents/harness/migrate-accept.json';
const ACCEPTED_DIFF = 'REPLAY DIFF m1 gates old=a new=b';
const IN_FORCE = { given: true, inForce: true, why: 'replay named no reason', accepted: [ACCEPTED_DIFF] };
const NOT_IN_FORCE = { given: true, inForce: false, why: 'core differs from the accepted one', accepted: [] };
/** A fake replay check that returns OK with the given accept verdict (as replaySummary does with --accept). */
const replayWith = accept => ({
  name: 'replay',
  run: async () => ({ status: 'OK', lines: ['MIGRATE replay OK SAME 3 INTENDED 0 ACCEPTED 1', `${ACCEPTED_DIFF} ACCEPTED`], accept }),
});
/** An --accept file outside the repository: CRLF, no final newline, mode 0600, so a copy that is not byte for byte shows. */
function acceptFileOf(tag) {
  const file = path.join(tmpDir(`${tag}-accept`), 'accept.json');
  const bytes = Buffer.from(`{"schema":1,\r\n"release":"v12","core":"${'a'.repeat(64)}","diffs":["${ACCEPTED_DIFF}"],"why":"reviewed"}`);
  fs.writeFileSync(file, bytes);
  fs.chmodSync(file, 0o600);
  return { file, bytes };
}
const ACCEPTED_ITEM = `MIGRATE checklist accepted ${ACCEPTED_DIFF}: re-create it as a binding or project rule, or let v14 stand; say which on the project page`;

test('apply --accept in force: the file is copied byte for byte at 0644, the OK line and one checklist item; a restore removes the copy', async () => {
  const { applyMigration } = await load('apply.mjs');
  const { restoreSnapshot } = await load('snapshot.mjs');
  const { top, home, plan } = await buildRepo('accept-in');
  const { file, bytes } = acceptFileOf('accept-in');
  const before = walk(top);
  const r = await applyMigration({ top, harnessHome: home, project: 'fixture', plan, now: NOW, writeStubs: fakeStubs, checks: [replayWith(IN_FORCE)], acceptFile: file });
  assert.strictEqual(r.code, 0, r.lines.join('\n'));
  assert.ok(fs.readFileSync(path.join(top, ACCEPT_COPY)).equals(bytes), 'the same bytes');
  assert.strictEqual((fs.statSync(path.join(top, ACCEPT_COPY)).mode & 0o777).toString(8), '644');
  const ok = `MIGRATE accept OK copied ${file} to ${ACCEPT_COPY} (1 accepted)`;
  assert.strictEqual(r.lines[r.lines.indexOf(`MIGRATE replay OK ${ACCEPTED_DIFF} ACCEPTED`) + 1], ok, r.lines.join('\n'));
  // one item per accepted line, before the last item
  assert.deepStrictEqual(r.lines.filter(l => l.startsWith('MIGRATE checklist accepted ')), [ACCEPTED_ITEM], r.lines.join('\n'));
  assert.ok(r.lines.indexOf(ACCEPTED_ITEM) < r.lines.indexOf('MIGRATE checklist run harness migrate --check'), r.lines.join('\n'));
  assert.ok(r.lines.includes(`MIGRATE snapshot OK ${r.snapshotDir} 8 files`), r.lines.join('\n'));
  // the copy is a created path: a restore takes it away with the rest
  const res = restoreSnapshot({ dir: r.snapshotDir, top });
  assert.strictEqual(res.ok, true, res.lines.join('\n'));
  assert.deepStrictEqual(walk(top), before);
});

test('apply --accept not in force: the SKIP line names why, nothing is copied, no checklist item', async () => {
  const { applyMigration } = await load('apply.mjs');
  const { top, home, plan } = await buildRepo('accept-out');
  const { file } = acceptFileOf('accept-out');
  const r = await applyMigration({ top, harnessHome: home, project: 'fixture', plan, now: NOW, writeStubs: fakeStubs, checks: [replayWith(NOT_IN_FORCE)], acceptFile: file });
  assert.strictEqual(r.code, 0, r.lines.join('\n'));
  assert.ok(r.lines.includes('MIGRATE accept SKIP not in force (core differs from the accepted one)'), r.lines.join('\n'));
  assert.ok(!r.lines.some(l => l.startsWith('MIGRATE accept OK ')), r.lines.join('\n'));
  assert.strictEqual(exists(top, ACCEPT_COPY), false);
  assert.ok(!r.lines.some(l => l.startsWith('MIGRATE checklist accepted ')), r.lines.join('\n'));
});

test('apply --accept: a failure after the copy restores the repository: no copy left, or the earlier one back byte for byte', async () => {
  const { applyMigration } = await load('apply.mjs');
  for (const earlier of [false, true]) {
    const tag = earlier ? 'accept-undo-earlier' : 'accept-undo';
    const { top, home, plan } = await buildRepo(tag, earlier ? { extra: { [ACCEPT_COPY]: [lines('{"earlier":true}'), 0o644] } } : {});
    const { file } = acceptFileOf(tag);
    const before = walk(top);
    // a grant file that is gone throws in step 11, after the copy
    const files = { ...plan.files, grants: [...plan.files.grants, { file: 'docs/gone.md', line: 1, text: 'Grant: x', action: 'REWRITE' }] };
    const r = await applyMigration({
      top, harnessHome: home, project: 'fixture', plan: { ...plan, files }, now: NOW, writeStubs: fakeStubs, checks: [replayWith(IN_FORCE)], acceptFile: file,
    });
    assert.strictEqual(r.code, 1, r.lines.join('\n'));
    assert.ok(r.lines.includes(`MIGRATE accept OK copied ${file} to ${ACCEPT_COPY} (1 accepted)`), r.lines.join('\n'));
    assert.strictEqual(r.lines[r.lines.length - 1], `MIGRATE BLOCKED apply failed: grant file docs/gone.md is gone; restored ${r.snapshotDir}`);
    if (earlier) assert.strictEqual(read(top, ACCEPT_COPY), lines('{"earlier":true}'));
    else assert.strictEqual(exists(top, ACCEPT_COPY), false);
    assert.deepStrictEqual(walk(top), before, tag);
  }
});

test('checklist: one accepted item per line, after the bindings items', async () => {
  const { checklist } = await load('checklist.mjs');
  const top = tmpDir('accept-checklist');
  const plan = { bindings: { retired: [{ path: 'scripts/x.mjs', template: 'templates/x.mjs', values: {} }] }, files: {} };
  const ls = checklist({ plan, top, snapshotDir: '/snap', runtimeDir: '/rt', accepted: [ACCEPTED_DIFF, 'REPLAY DIFF m2 cells old=c new=d'] });
  const items = ls.filter(l => l.startsWith('MIGRATE checklist accepted '));
  assert.deepStrictEqual(items, [ACCEPTED_ITEM, ACCEPTED_ITEM.replace(ACCEPTED_DIFF, 'REPLAY DIFF m2 cells old=c new=d')]);
  assert.strictEqual(ls.indexOf(items[0]), ls.findIndex(l => l.startsWith('MIGRATE checklist retired ')) + 1, ls.join('\n'));
  assert.deepStrictEqual(checklist({ plan, top, snapshotDir: '/snap', runtimeDir: '/rt' }).filter(l => l.includes(' accepted ')), []);
});

// ---- fx4b r2: apply never writes through a linked directory ---------------------------------------------

test('apply --accept in force: a linked .agents/harness blocks and restores; nothing lands in the link target', async () => {
  const { applyMigration } = await load('apply.mjs');
  const { top, home, plan } = await buildRepo('link-accept');
  const { file } = acceptFileOf('link-accept');
  const outside = tmpDir('link-accept-out');
  fs.symlinkSync(outside, path.join(top, '.agents', 'harness'));
  const before = walk(top);
  const r = await applyMigration({ top, harnessHome: home, project: 'fixture', plan, now: NOW, writeStubs: fakeStubs, checks: [replayWith(IN_FORCE)], acceptFile: file });
  assert.strictEqual(r.code, 1, r.lines.join('\n'));
  assert.strictEqual(r.lines[r.lines.length - 1], `MIGRATE BLOCKED apply failed: .agents/harness is not a directory; restored ${r.snapshotDir}`);
  assert.ok(!r.lines.some(l => l.startsWith('MIGRATE accept OK ')), r.lines.join('\n'));
  assert.deepStrictEqual(fs.readdirSync(outside), [], 'no migrate-accept.json in the link target');
  assert.strictEqual(fs.readlinkSync(path.join(top, '.agents', 'harness')), outside, 'still the same symlink');
  assert.deepStrictEqual(walk(top), before);
});

test('apply: a linked .agents blocks before harness.json is written; the link target stays byte for byte', async () => {
  const { applyMigration } = await load('apply.mjs');
  const { top, home, plan } = await buildRepo('link-agents');
  const outside = tmpDir('link-agents-out');
  fs.cpSync(path.join(top, '.agents'), outside, { recursive: true });
  git(top, ['rm', '-r', '-q', '--cached', '.agents']);
  fs.rmSync(path.join(top, '.agents'), { recursive: true });
  fs.symlinkSync(outside, path.join(top, '.agents'));
  git(top, ['add', '.agents']);
  git(top, ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-q', '-m', 'linked .agents']);
  const before = walk(top);
  const outsideBefore = walk(outside);
  assert.ok(Object.keys(outsideBefore).includes('harness-manifest.json'), Object.keys(outsideBefore).join(', '));
  const r = await applyMigration({ top, harnessHome: home, project: 'fixture', plan, now: NOW, writeStubs: fakeStubs });
  assert.strictEqual(r.code, 1, r.lines.join('\n'));
  assert.strictEqual(r.lines[r.lines.length - 1], 'MIGRATE BLOCKED .agents is not a directory: migrate writes below it and never through a link');
  assert.strictEqual(r.snapshotDir, null, 'blocked in the prechecks: no snapshot');
  assert.deepStrictEqual(fs.readdirSync(home), [], 'no snapshot dir');
  assert.ok(!r.lines.some(l => l.startsWith('MIGRATE bindings OK ')), r.lines.join('\n'));
  assert.deepStrictEqual(walk(outside), outsideBefore, 'the link target is byte-identical');
  assert.strictEqual(fs.readlinkSync(path.join(top, '.agents')), outside);
  assert.deepStrictEqual(walk(top), before);
});

test('apply --accept not in force: a linked .agents/harness changes nothing, the SKIP line, nothing written there', async () => {
  const { applyMigration } = await load('apply.mjs');
  const { top, home, plan } = await buildRepo('link-out');
  const { file } = acceptFileOf('link-out');
  const outside = tmpDir('link-out-out');
  fs.symlinkSync(outside, path.join(top, '.agents', 'harness'));
  const r = await applyMigration({ top, harnessHome: home, project: 'fixture', plan, now: NOW, writeStubs: fakeStubs, checks: [replayWith(NOT_IN_FORCE)], acceptFile: file });
  assert.strictEqual(r.code, 0, r.lines.join('\n'));
  assert.ok(r.lines.includes('MIGRATE accept SKIP not in force (core differs from the accepted one)'), r.lines.join('\n'));
  assert.deepStrictEqual(fs.readdirSync(outside), [], 'nothing written in the link target');
  assert.strictEqual(fs.readlinkSync(path.join(top, '.agents', 'harness')), outside);
});

// ---- A1 (DEC-53, DEC-56): migrate never silently turns off a hook git runs ----------------------------

const STUBS_URL = pathToFileURL(path.join(SKILL, 'runtime', 'stubs', 'index.mjs')).href;
const realStubs = async () => {
  const { writeStubs } = await import(STUBS_URL);
  return ({ top: t }) => writeStubs({ top: t, mainline: 'main' });
};
const ZERO = '0'.repeat(40);

/** The HARNESS_HOME half of an install (the runtime copy, `current`, host.json, the shim), so the stubs run it. -> harnessHome */
async function installRuntime(tag, host = 'mac') {
  const hh = tmpDir(`${tag}-hh`);
  const inst = rel => import(pathToFileURL(path.join(SKILL, 'runtime', 'install', rel)).href);
  const { copyRuntime, setCurrent } = await inst('copy.mjs');
  const { writeHost, defaultModels } = await inst('hostfile.mjs');
  const { writeShim } = await inst('shim.mjs');
  const rt = copyRuntime({ skillDir: SKILL, agentsDir: path.join(ROOT, 'agents'), harnessHome: hh });
  setCurrent(hh, rt.v);
  writeHost(hh, { host, models: defaultModels(SKILL) });
  writeShim({ harnessHome: hh, node: process.execPath });
  return hh;
}

/** git with the hooks' environment (HARNESS_HOME at the installed runtime); never asserts. */
function gitRun(cwd, args, hh) {
  return spawnSync('git', ['-C', cwd, ...args], { env: { ...process.env, HARNESS_HOME: hh }, encoding: 'utf8', timeout: 120000 });
}

/** A hook that appends its name, its args (each in brackets) and, with stdin, its stdin to marker; exit 1 when failFlag exists. */
function recorder(name, marker, { stdin = false, failFlag = null } = {}) {
  return lines(
    '#!/bin/sh',
    `printf '%s' '${name}' >> '${marker}'`,
    `for a in "$@"; do printf ' [%s]' "$a" >> '${marker}'; done`,
    `printf '\\n' >> '${marker}'`,
    ...(stdin ? [`cat >> '${marker}'`] : []),
    ...(failFlag ? [`[ ! -f '${failFlag}' ] || exit 1`] : []),
    'exit 0',
  );
}

const readOr = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '');
const carries = ls => ls.filter(l => /^MIGRATE hooks CARRY /.test(l));

/** The LFS shape: core.hooksPath unset, an executable pre-push and post-checkout in .git/hooks, no .githooks. */
async function lfsRepo(tag) {
  const mark = tmpDir(`${tag}-mark`);
  const marker = path.join(mark, 'ran.log');
  const failFlag = path.join(mark, 'fail');
  const built = await buildRepo(tag, {
    ownHook: false,
    gitHooks: {
      'pre-push': [recorder('pre-push', marker, { stdin: true, failFlag }), 0o755],
      'post-checkout': [recorder('post-checkout', marker), 0o755],
    },
  });
  return { ...built, marker, failFlag };
}

const LFS_CARRIES = [
  'MIGRATE hooks CARRY post-checkout .git/hooks/post-checkout -> .githooks/post-checkout',
  'MIGRATE hooks CARRY pre-push .git/hooks/pre-push -> .githooks/pre-push.local',
];

test('apply (A1): with core.hooksPath unset, the hooks git ran from .git/hooks are carried as forwarders and still run', async () => {
  const { applyMigration } = await load('apply.mjs');
  const { forwarderText } = await load('files-plan.mjs');
  const { top, home, plan, dry, marker, failFlag } = await lfsRepo('a1');
  assert.deepStrictEqual(carries(dry), LFS_CARRIES, dry.join('\n'));
  const oldHooks = walk(path.join(top, '.git', 'hooks'), { git: true });
  const hh = await installRuntime('a1');
  const r = await applyMigration({ top, harnessHome: home, project: 'fixture', plan, now: NOW, writeStubs: await realStubs() });
  assert.strictEqual(r.code, 0, r.lines.join('\n'));
  assert.deepStrictEqual(carries(r.lines), LFS_CARRIES, r.lines.join('\n'));
  // two forwarders at 0755, POSIX sh, never a copy and never read as a harness copy; the old hooks stay
  for (const [rel, name] of [['.githooks/post-checkout', 'post-checkout'], ['.githooks/pre-push.local', 'pre-push']]) {
    assert.strictEqual(read(top, rel), forwarderText(name), rel);
    assert.ok(!read(top, rel).includes('harness-bootstrap'), rel);
    assert.strictEqual((fs.statSync(path.join(top, rel)).mode & 0o777).toString(8), '755', rel);
    assert.strictEqual(spawnSync('sh', ['-n', path.join(top, rel)]).status, 0, `sh -n ${rel}`);
  }
  assert.deepStrictEqual(walk(path.join(top, '.git', 'hooks'), { git: true }), oldHooks, '.git/hooks untouched');
  assert.strictEqual(git(top, ['config', '--get', 'core.hooksPath']).trim(), path.join(top, '.githooks'));

  // a feature push runs the old pre-push with the remote args and the ref lines on stdin
  const bare = path.join(tmpDir('a1-remote'), 'remote.git');
  git(path.dirname(bare), ['init', '-q', '--bare', bare]);
  git(top, ['branch', 'feature']);
  const sha = git(top, ['rev-parse', 'feature']).trim();
  fs.rmSync(marker, { force: true });
  const push = gitRun(top, ['push', '-q', bare, 'feature'], hh);
  assert.strictEqual(push.status, 0, `${push.stdout}${push.stderr}`);
  assert.strictEqual(readOr(marker), lines(`pre-push [${bare}] [${bare}]`, `refs/heads/feature ${sha} refs/heads/feature ${ZERO}`));
  // a checkout runs the old post-checkout
  fs.rmSync(marker, { force: true });
  const co = gitRun(top, ['checkout', '-q', 'feature'], hh);
  assert.strictEqual(co.status, 0, `${co.stdout}${co.stderr}`);
  assert.strictEqual(readOr(marker), lines(`post-checkout [${sha}] [${sha}] [1]`));
  // a pre-push that exits 1 still fails the push
  fs.writeFileSync(failFlag, '');
  git(top, ['branch', 'feature2']);
  const bad = gitRun(top, ['push', '-q', bare, 'feature2'], hh);
  assert.notStrictEqual(bad.status, 0, `${bad.stdout}${bad.stderr}`);
  assert.strictEqual(spawnSync('git', ['-C', bare, 'rev-parse', '--verify', '-q', 'refs/heads/feature2']).status, 1, 'feature2 never reached the remote');
});

test('apply (A1): a failure after the carries removes both forwarders and unsets core.hooksPath again', async () => {
  const { applyMigration } = await load('apply.mjs');
  const { top, home, plan } = await lfsRepo('a1-undo');
  const before = walk(top);
  const oldHooks = walk(path.join(top, '.git', 'hooks'), { git: true });
  // a grant file that is gone throws in step 11, after the carries and core.hooksPath
  const files = { ...plan.files, grants: [...plan.files.grants, { file: 'docs/gone.md', line: 1, text: 'Grant: x', action: 'REWRITE' }] };
  const r = await applyMigration({ top, harnessHome: home, project: 'fixture', plan: { ...plan, files }, now: NOW, writeStubs: fakeStubs });
  assert.strictEqual(r.code, 1, r.lines.join('\n'));
  assert.deepStrictEqual(carries(r.lines), LFS_CARRIES, r.lines.join('\n'));
  assert.ok(r.lines.includes('MIGRATE hooks OK core.hooksPath unset again'), r.lines.join('\n'));
  assert.strictEqual(r.lines[r.lines.length - 1], `MIGRATE BLOCKED apply failed: grant file docs/gone.md is gone; restored ${r.snapshotDir}`);
  assert.deepStrictEqual(walk(top), before);
  assert.strictEqual(exists(top, '.githooks'), false, 'both forwarders and the emptied .githooks are gone');
  assert.strictEqual(spawnSync('git', ['-C', top, 'config', '--get', 'core.hooksPath']).status, 1, 'core.hooksPath unset again');
  assert.deepStrictEqual(walk(path.join(top, '.git', 'hooks'), { git: true }), oldHooks, '.git/hooks untouched');
});

test('apply (A1): a forwarder target that appeared after the plan is never overwritten; the apply restores and blocks', async () => {
  const { applyMigration } = await load('apply.mjs');
  const { top, home, plan } = await lfsRepo('a1-late');
  put(top, '.githooks/post-checkout', lines('#!/bin/sh', 'echo owner'), 0o755);
  const before = walk(top);
  const r = await applyMigration({ top, harnessHome: home, project: 'fixture', plan, now: NOW, writeStubs: fakeStubs });
  assert.strictEqual(r.code, 1, r.lines.join('\n'));
  assert.match(r.lines[r.lines.length - 1], /^MIGRATE BLOCKED apply failed: own hook \.git\/hooks\/post-checkout: \.githooks\/post-checkout exists, never overwritten; restored /);
  assert.deepStrictEqual(walk(top), before);
  assert.strictEqual(spawnSync('git', ['-C', top, 'config', '--get', 'core.hooksPath']).status, 1, 'core.hooksPath still unset');
});

test('apply (A1): a hook in .git/hooks migrate cannot carry blocks by name, with nothing written', async () => {
  const { runMigrate } = await load('run.mjs');
  const { writeHost, defaultModels } = await import(pathToFileURL(path.join(SKILL, 'runtime', 'install', 'hostfile.mjs')).href);
  const own = lines('#!/bin/sh', 'exit 0');
  const cases = [
    {
      tag: 'a1-b-local',
      opts: { extra: { '.githooks/pre-push.local': [own, 0o755] }, gitHooks: { 'pre-push': [own, 0o755] } },
      why: 'own hook .git/hooks/pre-push and .githooks/pre-push.local both exist: fold one into the other (the stub runs only .githooks/pre-push.local), then run harness migrate again',
    },
    {
      tag: 'a1-b-moved',
      opts: { ownHook: true, gitHooks: { 'pre-commit': [own, 0o755] } },
      why: 'own hook .git/hooks/pre-commit and .githooks/pre-commit both move to .githooks/pre-commit.local: fold one into the other, then run harness migrate again',
    },
    {
      tag: 'a1-b-reftx',
      opts: { gitHooks: { 'reference-transaction': [own, 0o755] } },
      why: 'own hook .git/hooks/reference-transaction: the reference-transaction stub runs .githooks/reference-transaction.local only for a mainline change, so migrate cannot carry it: fold it into another hook or remove it, then run harness migrate again',
    },
    {
      tag: 'a1-b-copy',
      opts: { gitHooks: { 'pre-commit': [lines('#!/bin/sh', '# harness-bootstrap commit guard (generated).', 'exit 0'), 0o755] } },
      why: '.git/hooks/pre-commit is a harness guard copy that git runs now: delete it (the stubs replace it), then run harness migrate again',
    },
  ];
  for (const c of cases) {
    const { top, home, dry } = await buildRepo(c.tag, { ownHook: false, ready: false, ...c.opts });
    assert.ok(dry.includes(`MIGRATE files FAIL ${c.why}`), `${c.tag}\n${dry.join('\n')}`);
    assert.strictEqual(carries(dry).filter(l => l.includes('.git/hooks/')).length, 0, `${c.tag}: no carry from .git/hooks`);
    const hh = path.join(home, 'hh');
    writeHost(hh, { host: 'mac', models: defaultModels(SKILL) });
    const before = walk(top);
    const oldHooks = walk(path.join(top, '.git', 'hooks'), { git: true });
    const r = await runMigrate({ mode: 'apply', cwd: top, ctx: { home: hh, runtimeDir: SKILL } });
    assert.notStrictEqual(r.code, 0, r.lines.join('\n'));
    assert.strictEqual(r.lines[r.lines.length - 1], `MIGRATE BLOCKED ${c.why}`, `${c.tag}\n${r.lines.join('\n')}`);
    assert.deepStrictEqual(walk(top), before, `${c.tag}: nothing changed`);
    assert.deepStrictEqual(walk(path.join(top, '.git', 'hooks'), { git: true }), oldHooks, `${c.tag}: .git/hooks untouched`);
    assert.strictEqual(spawnSync('git', ['-C', top, 'config', '--get', 'core.hooksPath']).status, 1, `${c.tag}: core.hooksPath still unset`);
    assert.ok(!fs.existsSync(path.join(hh, 'migrate')), `${c.tag}: no snapshot`);
  }
});

test('apply (A1): the .githooks shape, guard copies plus an own pre-push: one CARRY, and a feature push and a mainline push (DEC-105) each run it', async () => {
  const { applyMigration } = await load('apply.mjs');
  const mark = tmpDir('gh-mark');
  const marker = path.join(mark, 'ran.log');
  const { top, home, plan, dry } = await buildRepo('gh', {
    ownHook: false,
    hooksPath: 'abs',
    guardCopies: ['pre-commit', 'pre-merge-commit', 'reference-transaction'],
    extra: { '.githooks/pre-push': [recorder('own-pre-push', marker, { stdin: true }), 0o755] },
  });
  const one = ['MIGRATE hooks CARRY pre-push .githooks/pre-push -> .githooks/pre-push.local'];
  assert.deepStrictEqual(carries(dry), one, dry.join('\n'));
  const hh = await installRuntime('gh');
  const r = await applyMigration({ top, harnessHome: home, project: 'fixture', plan, now: NOW, writeStubs: await realStubs() });
  assert.strictEqual(r.code, 0, r.lines.join('\n'));
  assert.deepStrictEqual(carries(r.lines), one, r.lines.join('\n'));

  const bare = path.join(tmpDir('gh-remote'), 'remote.git');
  git(path.dirname(bare), ['init', '-q', '--bare', bare]);
  git(top, ['branch', 'feature']);
  const sha = git(top, ['rev-parse', 'feature']).trim();
  const push = gitRun(top, ['push', '-q', bare, 'feature'], hh);
  assert.strictEqual(push.status, 0, `${push.stdout}${push.stderr}`);
  assert.strictEqual(readOr(marker), lines(`own-pre-push [${bare}] [${bare}]`, `refs/heads/feature ${sha} refs/heads/feature ${ZERO}`));
  // the mainline (DEC-105): the harness lets a push of main go, and the own hook runs for it as for any push
  fs.rmSync(marker, { force: true });
  const mainSha = git(top, ['rev-parse', 'main']).trim();
  const main = gitRun(top, ['push', '-q', bare, 'main'], hh);
  assert.strictEqual(main.status, 0, `${main.stdout}${main.stderr}`);
  assert.strictEqual(readOr(marker), lines(`own-pre-push [${bare}] [${bare}]`, `refs/heads/main ${mainSha} refs/heads/main ${ZERO}`));
  assert.strictEqual(spawnSync('git', ['-C', bare, 'rev-parse', '--verify', '-q', 'refs/heads/main'], { encoding: 'utf8' }).stdout.trim(), mainSha, 'main reached the remote');
});

test('apply (A1, DEC-39 c): the husky shape keeps .husky/_, carries nothing, and a mainline commit runs the stub, then lint-staged, on a host that is not harness.json home (DEC-105)', async () => {
  const { applyMigration } = await load('apply.mjs');
  const mark = tmpDir('hk-mark');
  const marker = path.join(mark, 'ran.log');
  // husky v9: .husky/_/h runs .husky/<name> with sh -e; one wrapper per hook name
  const h = lines(
    '#!/usr/bin/env sh',
    'n=$(basename "$0")',
    's=$(dirname "$(dirname "$0")")/$n',
    '[ ! -f "$s" ] && exit 0',
    'sh -e "$s" "$@"',
    'c=$?',
    '[ $c != 0 ] && echo "husky - $n script failed (code $c)"',
    'exit $c',
  );
  const wrapper = lines('#!/usr/bin/env sh', '. "$(dirname "$0")/h"');
  const names = ['commit-msg', 'post-checkout', 'post-commit', 'post-merge', 'pre-commit', 'pre-merge-commit', 'pre-push', 'pre-rebase', 'prepare-commit-msg'];
  const extra = {
    '.husky/_/h': [h, 0o755],
    ...Object.fromEntries(names.map(n => [`.husky/_/${n}`, [wrapper, 0o755]])),
    '.husky/pre-commit': [lines('sh .githooks/harness-guard.sh || exit 1', `echo 'lint-staged ran' >> '${marker}'`), 0o644],
    '.husky/pre-merge-commit': [lines('sh .githooks/harness-guard.sh || exit 1'), 0o644],
    '.husky/reference-transaction': [lines('exec sh .githooks/harness-guard.sh "$@"'), 0o644],
    '.husky/post-merge': [lines('echo post-merge'), 0o644],
  };
  const { top, home, plan, dry } = await buildRepo('hk', { husky: true, extra });
  assert.deepStrictEqual(carries(dry), [], dry.join('\n'));
  const huskyDir = path.join(top, '.husky', '_');
  // the hooks run on a host that is not harness.json's home, which no hook checks any more (DEC-105)
  assert.strictEqual(plan.bindings.harnessJson.home, 'mac');
  const hh = await installRuntime('hk', 'bench');
  const r = await applyMigration({ top, harnessHome: home, project: 'fixture', plan, now: NOW, writeStubs: await realStubs() });
  assert.strictEqual(r.code, 0, r.lines.join('\n'));
  assert.deepStrictEqual(carries(r.lines), [], r.lines.join('\n'));
  assert.strictEqual(git(top, ['config', '--get', 'core.hooksPath']).trim(), huskyDir);
  assert.strictEqual(read(top, '.husky/_/h'), h, '.husky/_ untouched');

  const COMMIT_ID = ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-q', '-m'];
  // a feature commit runs the stub, then the lint-staged line
  assert.strictEqual(gitRun(top, ['checkout', '-q', '-b', 'feature'], hh).status, 0);
  put(top, 'src/a.txt', 'a\n');
  git(top, ['add', 'src/a.txt']);
  const feat = gitRun(top, [...COMMIT_ID, 'feature work'], hh);
  assert.strictEqual(feat.status, 0, `${feat.stdout}${feat.stderr}`);
  assert.strictEqual(readOr(marker), lines('lint-staged ran'));
  // a mainline commit runs the stub, then the lint-staged line, as a feature commit does
  fs.rmSync(marker, { force: true });
  assert.strictEqual(gitRun(top, ['checkout', '-q', 'main'], hh).status, 0);
  put(top, 'src/b.txt', 'b\n');
  git(top, ['add', 'src/b.txt']);
  const head = git(top, ['rev-parse', 'main']).trim();
  const onMain = gitRun(top, [...COMMIT_ID, 'on main'], hh);
  assert.strictEqual(onMain.status, 0, `${onMain.stdout}${onMain.stderr}`);
  assert.ok(!/home-host|commits only on/.test(onMain.stderr), onMain.stderr);
  assert.strictEqual(readOr(marker), lines('lint-staged ran'));
  assert.notStrictEqual(git(top, ['rev-parse', 'main']).trim(), head, 'main took the commit');
});

test('check (A1 backstop): a carried hook whose forwarder is gone or not executable no longer runs, and --check FAILs', async () => {
  const { applyMigration } = await load('apply.mjs');
  const { checkMigration } = await load('check.mjs');
  const { top, home, plan } = await lfsRepo('a1-back');
  const r = await applyMigration({ top, harnessHome: home, project: 'fixture', plan, now: NOW, writeStubs: await realStubs() });
  assert.strictEqual(r.code, 0, r.lines.join('\n'));
  const ok = await checkMigration({ top, harnessHome: home, runtimeDir: SKILL });
  assert.ok(ok.lines.includes('MIGRATE check OK own hooks 2 carried from .git/hooks'), ok.lines.join('\n'));
  assert.ok(!ok.lines.some(l => l.includes('no longer runs')), ok.lines.join('\n'));
  fs.rmSync(path.join(top, '.githooks', 'post-checkout'));
  fs.chmodSync(path.join(top, '.githooks', 'pre-push.local'), 0o644);
  const bad = await checkMigration({ top, harnessHome: home, runtimeDir: SKILL });
  assert.strictEqual(bad.code, 1, bad.lines.join('\n'));
  const fails = bad.lines.filter(l => l.startsWith('MIGRATE check FAIL ') && l.includes('no longer runs'));
  assert.deepStrictEqual(fails, [
    'MIGRATE check FAIL own hook .git/hooks/post-checkout no longer runs: core.hooksPath is .githooks and nothing there runs it',
    'MIGRATE check FAIL own hook .git/hooks/pre-push no longer runs: core.hooksPath is .githooks and nothing there runs it',
  ], bad.lines.join('\n'));
  assert.ok(!bad.lines.some(l => l.startsWith('MIGRATE check OK own hooks ')), bad.lines.join('\n'));
});

// ---- fx4b r3: migrate never writes through a linked directory, forward or on restore ------------------

const NOT_RESTORED = `MIGRATE restore FAIL ${ACCEPT_COPY} .agents/harness is not a directory: not restored through a link`;
const COMMIT = ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-q', '-m'];

/** Replaces the committed directory rel with a committed symlink to a temp copy of it outside the repository. -> outside */
function linkCommitted(top, rel, tag) {
  const outside = tmpDir(tag);
  fs.cpSync(path.join(top, rel), outside, { recursive: true });
  git(top, ['rm', '-r', '-q', '--cached', rel]);
  fs.rmSync(path.join(top, rel), { recursive: true });
  fs.symlinkSync(outside, path.join(top, rel));
  git(top, ['add', rel]);
  git(top, [...COMMIT, `linked ${rel}`]);
  return outside;
}

const snapHas = (dir, rel) => JSON.parse(fs.readFileSync(path.join(dir, 'index.json'), 'utf8')).files.some(f => f.path === rel);

test('apply (fx4b r3): a committed .githooks link to a shared hooks dir blocks in the prechecks; the shared dir and the repository unchanged, no snapshot', async () => {
  const { applyMigration } = await load('apply.mjs');
  const { readManifest } = await load('manifest.mjs');
  const { planFiles } = await load('files-plan.mjs');
  const { formatPlan } = await load('report.mjs');
  const { loadHistory } = await load('history.mjs');
  const { top, home, plan } = await buildRepo('r3-shared-hooks', { ownHook: false, guardCopy: true });
  const outside = linkCommitted(top, '.githooks', 'r3-shared-hooks-out');
  assert.strictEqual(spawnSync('git', ['-C', top, 'config', '--get', 'core.hooksPath']).status, 1, 'core.hooksPath unset');
  // the plan made with the link in place is ready and lists the provided guard copy in the shared dir
  const m = readManifest(top);
  const files = planFiles({ top, manifest: m.manifest, history: loadHistory(), gates: plan.bindings.harnessJson.gates || [] });
  const report = formatPlan({ manifest: m, bindings: plan.bindings, files });
  assert.strictEqual(report.ready, true, report.lines.join('\n'));
  assert.ok(files.provided.includes('.githooks/pre-merge-commit'), files.provided.join(', '));
  const before = walk(top);
  const outsideBefore = walk(outside);
  const r = await applyMigration({ top, harnessHome: home, project: 'fixture', plan: { ...plan, files, ready: report.ready }, now: NOW, writeStubs: await realStubs() });
  assert.strictEqual(r.code, 1, r.lines.join('\n'));
  assert.strictEqual(r.lines[r.lines.length - 1], 'MIGRATE BLOCKED .githooks is not a directory: migrate writes below it and never through a link');
  assert.strictEqual(r.snapshotDir, null);
  assert.deepStrictEqual(fs.readdirSync(home), [], 'no snapshot dir');
  assert.deepStrictEqual(walk(outside), outsideBefore, 'the shared dir is byte-identical');
  assert.deepStrictEqual(walk(top), before);
  assert.strictEqual(spawnSync('git', ['-C', top, 'config', '--get', 'core.hooksPath']).status, 1, 'core.hooksPath still unset');
});

test('apply (fx4b r3): a committed .agents link with an existing harness.json blocks in the prechecks; the outside harness.json keeps its inode and bytes', async () => {
  const { applyMigration } = await load('apply.mjs');
  const { top, home, plan } = await buildRepo('r3-agents-existing', { extra: { '.agents/harness.json': ['{"owner":true}\n', 0o644] } });
  const outside = linkCommitted(top, '.agents', 'r3-agents-existing-out');
  const target = path.join(outside, 'harness.json');
  const inode = fs.statSync(target).ino;
  const before = walk(top);
  const outsideBefore = walk(outside);
  const r = await applyMigration({ top, harnessHome: home, project: 'fixture', plan, now: NOW, writeStubs: fakeStubs });
  assert.strictEqual(r.code, 1, r.lines.join('\n'));
  assert.strictEqual(r.lines[r.lines.length - 1], 'MIGRATE BLOCKED .agents is not a directory: migrate writes below it and never through a link');
  assert.strictEqual(fs.statSync(target).ino, inode, 'the same inode');
  assert.strictEqual(fs.readFileSync(target, 'utf8'), '{"owner":true}\n');
  assert.strictEqual(r.snapshotDir, null);
  assert.deepStrictEqual(fs.readdirSync(home), [], 'no snapshot dir');
  assert.deepStrictEqual(walk(outside), outsideBefore);
  assert.deepStrictEqual(walk(top), before);
});

test('apply --accept (fx4b r3): a linked .agents/harness holding an accept copy blocks; the restore never writes through the link', async () => {
  const { applyMigration } = await load('apply.mjs');
  const { top, home, plan } = await buildRepo('r3-existing-external');
  const { file } = acceptFileOf('r3-existing-external');
  const outside = tmpDir('r3-existing-external-out');
  put(outside, 'migrate-accept.json', 'external prior acceptance\n');
  const target = path.join(outside, 'migrate-accept.json');
  const inode = fs.statSync(target).ino;
  fs.symlinkSync(outside, path.join(top, '.agents', 'harness'));
  const before = walk(top);
  const r = await applyMigration({ top, harnessHome: home, project: 'fixture', plan, now: NOW, writeStubs: fakeStubs, checks: [replayWith(IN_FORCE)], acceptFile: file });
  assert.strictEqual(r.code, 1, r.lines.join('\n'));
  assert.strictEqual(fs.statSync(target).ino, inode, 'the same inode');
  assert.strictEqual(fs.readFileSync(target, 'utf8'), 'external prior acceptance\n');
  // the snapshot read the copy through the link; the restore names it as not restored
  assert.ok(snapHas(r.snapshotDir, ACCEPT_COPY), 'the snapshot holds the accept copy');
  assert.ok(r.lines.includes(NOT_RESTORED), r.lines.join('\n'));
  assert.strictEqual(r.lines[r.lines.length - 1], `MIGRATE BLOCKED apply failed: .agents/harness is not a directory; restore failed, the snapshot is at ${r.snapshotDir}`);
  assert.strictEqual(fs.readlinkSync(path.join(top, '.agents', 'harness')), outside, 'still the same symlink');
  assert.deepStrictEqual(walk(top), before);
});

test('apply --accept (fx4b r3): a link a check makes at .agents/harness is never restored through; the outside file keeps its bytes', async () => {
  const { applyMigration } = await load('apply.mjs');
  const { top, home, plan } = await buildRepo('r3-late-link', { extra: { [ACCEPT_COPY]: ['repository prior acceptance\n', 0o644] } });
  const { file } = acceptFileOf('r3-late-link');
  const outside = tmpDir('r3-late-link-out');
  put(outside, 'migrate-accept.json', 'outside owner data\n');
  const target = path.join(outside, 'migrate-accept.json');
  const inode = fs.statSync(target).ino;
  const check = {
    name: 'replay',
    run: async () => {
      fs.renameSync(path.join(top, '.agents', 'harness'), path.join(top, '.agents', 'harness.before'));
      fs.symlinkSync(outside, path.join(top, '.agents', 'harness'));
      return { status: 'OK', lines: [], accept: IN_FORCE };
    },
  };
  const r = await applyMigration({ top, harnessHome: home, project: 'fixture', plan, now: NOW, writeStubs: fakeStubs, checks: [check], acceptFile: file });
  assert.strictEqual(r.code, 1, r.lines.join('\n'));
  assert.strictEqual(fs.readFileSync(target, 'utf8'), 'outside owner data\n');
  assert.strictEqual(fs.statSync(target).ino, inode, 'the same inode');
  assert.ok(snapHas(r.snapshotDir, ACCEPT_COPY), 'the snapshot holds the earlier acceptance');
  assert.ok(r.lines.includes(NOT_RESTORED), r.lines.join('\n'));
  assert.strictEqual(r.lines[r.lines.length - 1], `MIGRATE BLOCKED apply failed: .agents/harness is not a directory; restore failed, the snapshot is at ${r.snapshotDir}`);
  assert.strictEqual(read(top, '.agents/harness.before/migrate-accept.json'), 'repository prior acceptance\n');
});

test('apply --accept (fx4b r3): a link made after the copy, then a later failure: the restore never unlinks the outside owner file', async () => {
  const { applyMigration } = await load('apply.mjs');
  const { top, home, plan } = await buildRepo('r3-later-undo');
  const { file } = acceptFileOf('r3-later-undo');
  const outside = tmpDir('r3-later-undo-out');
  put(outside, 'migrate-accept.json', 'outside owner acceptance\n');
  const target = path.join(outside, 'migrate-accept.json');
  const writeStubs = () => {
    fs.renameSync(path.join(top, '.agents', 'harness'), path.join(top, '.agents', 'harness.before'));
    fs.symlinkSync(outside, path.join(top, '.agents', 'harness'));
    throw new Error('later failure');
  };
  const r = await applyMigration({ top, harnessHome: home, project: 'fixture', plan, now: NOW, writeStubs, checks: [replayWith(IN_FORCE)], acceptFile: file });
  assert.strictEqual(r.code, 1, r.lines.join('\n'));
  assert.ok(r.lines.includes(`MIGRATE accept OK copied ${file} to ${ACCEPT_COPY} (1 accepted)`), r.lines.join('\n'));
  assert.strictEqual(fs.existsSync(target), true, 'the outside owner file still exists');
  assert.strictEqual(fs.readFileSync(target, 'utf8'), 'outside owner acceptance\n');
  assert.ok(r.lines.includes(NOT_RESTORED), r.lines.join('\n'));
  assert.strictEqual(r.lines[r.lines.length - 1], `MIGRATE BLOCKED apply failed: later failure; restore failed, the snapshot is at ${r.snapshotDir}`);
});

// ---- fx4a2 (DEC-66, DEC-67): apply records the refused bindings; --check holds them ------------------

const SR = '.claude/hooks/session-resume.mjs';
const SR_TEMPLATE = 'templates/session-resume.mjs';
const RECORD = 'bindings-refused.json';
const TASK_PAGE = '.agents/skills/task-runner/SKILL.md';
const REG_EXISTING = { schema: 1, registry: 'x/registry.md' };
const HAND_FAIL = (line) => `MIGRATE check FAIL session-resume.REGISTRY: bound by hand at migrate (the old install's code at ${SR}:${line}), now gone from .agents/harness.json: bind it again`;

/**
 * The runtime's session-resume with its REGISTRY line replaced by a [B] block holding a helper function (a
 * nameless line), REGISTRY = process.cwd() (refused, v14 reads it) and OLD_HELPER = process.cwd() (refused, unread).
 */
function refusedSessionResume() {
  const text = fs.readFileSync(path.join(SKILL, SR_TEMPLATE), 'utf8');
  const was = text.split('\n').find(l => l.startsWith('export const REGISTRY = '));
  assert.ok(was, 'the template binds REGISTRY');
  const block = ['// ---- [B] project bindings', 'function helper() {', '  return 1;', '}', 'export const REGISTRY = process.cwd();', 'export const OLD_HELPER = process.cwd();', '// ---- end [B]'];
  return text.replace(was, () => block.join('\n'));
}

/** An install with one hand-bound, one unread and one nameless [B] entry, READY with existing binding REGISTRY. -> buildRepo's result plus their lines */
async function refusedRepo(tag) {
  const text = refusedSessionResume();
  const lineOf = start => text.split('\n').findIndex(l => l.startsWith(start)) + 1;
  const built = await buildRepo(tag, {
    entries: [{ path: SR, kind: 'generated', template: SR_TEMPLATE }],
    extra: { [SR]: [text, 0o644], '.agents/harness.json': [`${JSON.stringify(REG_EXISTING, null, 2)}\n`, 0o644] },
    existing: REG_EXISTING,
  });
  return { ...built, regLine: lineOf('export const REGISTRY = '), oldLine: lineOf('export const OLD_HELPER = '), fnLine: lineOf('function helper() {') };
}

const recordOf = dir => JSON.parse(fs.readFileSync(path.join(dir, RECORD), 'utf8'));
const refusedLines = ls => ls.filter(l => /^MIGRATE check \S+ (refused-bindings|session-resume\.|\.claude\/hooks\/session-resume\.mjs:)/.test(l));

test('apply (fx4a2): a READY apply writes bindings-refused.json beside the snapshot with the three lists; with nothing refused, three empty lists', async () => {
  const { applyMigration } = await load('apply.mjs');
  const { top, home, plan, regLine, oldLine, fnLine } = await refusedRepo('rec');
  assert.deepStrictEqual(plan.bindings.blocked, []);
  const r = await applyMigration({ top, harnessHome: home, project: 'fixture', plan, now: NOW, writeStubs: fakeStubs });
  assert.strictEqual(r.code, 0, r.lines.join('\n'));
  assert.deepStrictEqual(recordOf(r.snapshotDir), {
    schema: 1,
    handBound: [{ module: 'session-resume', name: 'REGISTRY', field: 'registry', default: '.claude/registry.md', path: SR, line: regLine }],
    unread: [{ module: 'session-resume', name: 'OLD_HELPER', path: SR, line: oldLine }],
    lines: [{ path: SR, line: fnLine }],
  });
  const file = path.join(r.snapshotDir, RECORD);
  assert.strictEqual((fs.statSync(file).mode & 0o777).toString(8), '644');
  assert.strictEqual(fs.readFileSync(file, 'utf8'), `${JSON.stringify(recordOf(r.snapshotDir), null, 2)}\n`);
  // outside the repository, never a created path and never a snapshot file
  const index = JSON.parse(fs.readFileSync(path.join(r.snapshotDir, 'index.json'), 'utf8'));
  assert.ok(!index.created.some(p => p.includes(RECORD)) && !index.files.some(f => f.path.includes(RECORD)), JSON.stringify(index));
  assert.ok(!r.lines.some(l => l.includes('refused-bindings record')), r.lines.join('\n'));

  const plain = await buildRepo('rec-none');
  const n = await applyMigration({ top: plain.top, harnessHome: plain.home, project: 'fixture', plan: plain.plan, now: NOW, writeStubs: fakeStubs });
  assert.strictEqual(n.code, 0, n.lines.join('\n'));
  assert.deepStrictEqual(recordOf(n.snapshotDir), { schema: 1, handBound: [], unread: [], lines: [] });
});

test('apply (fx4a2): a record that cannot be written is a DIFF line, never an undo; --check then SKIPs', async () => {
  const { applyMigration } = await load('apply.mjs');
  const { checkMigration } = await load('check.mjs');
  const { top, home, plan } = await refusedRepo('rec-fail');
  let snap = null;
  const afterChecks = [{ name: 'tests', run: async ({ oldDir }) => { snap = path.dirname(oldDir); fs.chmodSync(snap, 0o555); return { status: 'OK', lines: [] }; } }];
  let r;
  try {
    r = await applyMigration({ top, harnessHome: home, project: 'fixture', plan, now: NOW, writeStubs: fakeStubs, afterChecks });
  } finally {
    if (snap) fs.chmodSync(snap, 0o755);
  }
  assert.strictEqual(r.code, 0, r.lines.join('\n'));
  assert.strictEqual(r.lines[r.lines.length - 1], 'MIGRATE READY');
  assert.ok(r.lines.some(l => /^MIGRATE apply DIFF refused-bindings record not written: \S/.test(l)), r.lines.join('\n'));
  assert.deepStrictEqual(fs.readdirSync(r.snapshotDir).sort(), ['index.json', 'old']);
  assert.strictEqual(exists(top, '.agents/harness-manifest.json'), false, 'the apply stands');
  const c = await checkMigration({ top, harnessHome: home, runtimeDir: SKILL });
  assert.deepStrictEqual(refusedLines(c.lines), ['MIGRATE check SKIP refused-bindings (no migrate record on this host)'], c.lines.join('\n'));
});

test('check (fx4a2): after the apply a hand-bound NAME is OK while harness.json binds it; gone from harness.json it FAILs', async () => {
  const { applyMigration } = await load('apply.mjs');
  const { checkMigration } = await load('check.mjs');
  const { top, home, plan, regLine } = await refusedRepo('hold');
  const r = await applyMigration({ top, harnessHome: home, project: 'fixture', plan, now: NOW, writeStubs: fakeStubs });
  assert.strictEqual(r.code, 0, r.lines.join('\n'));
  const hj = JSON.parse(read(top, '.agents/harness.json'));
  assert.strictEqual(hj.registry, 'x/registry.md');
  const ok = await checkMigration({ top, harnessHome: home, runtimeDir: SKILL });
  assert.ok(ok.lines.some(l => l.startsWith('MIGRATE check FAIL session-resume.OLD_HELPER')), `the check ran\n${ok.lines.join('\n')}`);
  assert.ok(!ok.lines.some(l => l.startsWith('MIGRATE check FAIL session-resume.REGISTRY')), ok.lines.join('\n'));
  // the binding moved to bindings.<module>.<NAME> still holds it
  const { registry, ...rest } = hj;
  put(top, '.agents/harness.json', { ...rest, bindings: { 'session-resume': { REGISTRY: registry } } });
  const moved = await checkMigration({ top, harnessHome: home, runtimeDir: SKILL });
  assert.ok(!moved.lines.some(l => l.startsWith('MIGRATE check FAIL session-resume.REGISTRY')), moved.lines.join('\n'));
  put(top, '.agents/harness.json', rest);
  const gone = await checkMigration({ top, harnessHome: home, runtimeDir: SKILL });
  assert.strictEqual(gone.code, 1, gone.lines.join('\n'));
  assert.ok(gone.lines.includes(HAND_FAIL(regLine)), gone.lines.join('\n'));
  assert.ok(!gone.lines.some(l => l.startsWith('MIGRATE check OK refused-bindings')), gone.lines.join('\n'));
});

test('check (fx4a2): a second apply on the migrated repo never erases the backstop; nor does a newer empty record', async () => {
  const { applyMigration } = await load('apply.mjs');
  const { runMigrate } = await load('run.mjs');
  const { checkMigration } = await load('check.mjs');
  const { writeHost, defaultModels } = await import(pathToFileURL(path.join(SKILL, 'runtime', 'install', 'hostfile.mjs')).href);
  const { top, home, plan, regLine } = await refusedRepo('again');
  writeHost(home, { host: 'mac', models: defaultModels(SKILL) });
  const r = await applyMigration({ top, harnessHome: home, project: 'fixture', plan, now: NOW, writeStubs: await realStubs() });
  assert.strictEqual(r.code, 0, r.lines.join('\n'));
  // the second apply: no manifest any more, so the nothing-to-do path, which takes no snapshot
  const again = await runMigrate({ mode: 'apply', cwd: top, ctx: { home, runtimeDir: SKILL } });
  assert.strictEqual(again.code, 0, again.lines.join('\n'));
  assert.strictEqual(again.lines[again.lines.length - 1], 'MIGRATE READY nothing to do', again.lines.join('\n'));
  assert.strictEqual(again.snapshotDir, null);
  const snaps = path.join(home, 'migrate', 'fixture');
  assert.deepStrictEqual(fs.readdirSync(snaps), [path.basename(r.snapshotDir)]);
  const { registry, ...rest } = JSON.parse(read(top, '.agents/harness.json'));
  assert.strictEqual(registry, 'x/registry.md');
  put(top, '.agents/harness.json', rest);
  const gone = await checkMigration({ top, harnessHome: home, runtimeDir: SKILL });
  assert.strictEqual(gone.code, 1, gone.lines.join('\n'));
  assert.ok(gone.lines.includes(HAND_FAIL(regLine)), gone.lines.join('\n'));
  // a newer record that lists nothing: the union still holds the older one
  put(path.join(snaps, '20261127-080000'), RECORD, { schema: 1, handBound: [], unread: [], lines: [] });
  const union = await checkMigration({ top, harnessHome: home, runtimeDir: SKILL });
  assert.strictEqual(union.code, 1, union.lines.join('\n'));
  assert.ok(union.lines.includes(HAND_FAIL(regLine)), union.lines.join('\n'));
});

test('check (fx4a2): an unread NAME and a nameless line FAIL until the page names module.NAME and path:line, then the OK line', async () => {
  const { applyMigration } = await load('apply.mjs');
  const { checkMigration } = await load('check.mjs');
  const { top, home, plan, oldLine, fnLine } = await refusedRepo('page');
  const r = await applyMigration({ top, harnessHome: home, project: 'fixture', plan, now: NOW, writeStubs: fakeStubs });
  assert.strictEqual(r.code, 0, r.lines.join('\n'));
  const unreadFail = `MIGRATE check FAIL session-resume.OLD_HELPER: v14 does not read it (the old install's code at ${SR}:${oldLine}); name it on the project page: re-created as a project rule, or v14 stands`;
  const lineFail = `MIGRATE check FAIL ${SR}:${fnLine}: the old install's code there was not a binding; name ${SR}:${fnLine} on the project page`;
  const ok1 = 'MIGRATE check OK refused-bindings: 1 hand-bound, 1 unread and 1 lines acknowledged';
  const before = await checkMigration({ top, harnessHome: home, runtimeDir: SKILL });
  assert.strictEqual(before.code, 1, before.lines.join('\n'));
  assert.deepStrictEqual(refusedLines(before.lines), [unreadFail, lineFail], before.lines.join('\n'));
  // the page names the unread one only: the nameless line still FAILs
  const page = read(top, TASK_PAGE);
  put(top, TASK_PAGE, `${page}\nsession-resume.OLD_HELPER: v14 stands.\n`);
  assert.deepStrictEqual(refusedLines((await checkMigration({ top, harnessHome: home, runtimeDir: SKILL })).lines), [lineFail]);
  put(top, TASK_PAGE, `${page}\nsession-resume.OLD_HELPER: v14 stands.\n${SR}:${fnLine}: the helper is gone.\n`);
  const ok = await checkMigration({ top, harnessHome: home, runtimeDir: SKILL });
  assert.deepStrictEqual(refusedLines(ok.lines), [ok1], ok.lines.join('\n'));
  assert.strictEqual(ok.lines[1], ok1, 'right after the bindings line (no project-rules line here)');
});

// ---- fx4a2 r2 (B-1..B-4, P3): a record belongs to its repository; a hand binding counts when it takes effect --

const SKIP_REFUSED = 'MIGRATE check SKIP refused-bindings (no migrate record on this host)';
const NOT_TAKEN = (line, where) => `MIGRATE check FAIL session-resume.REGISTRY: bound by hand at migrate (the old install's code at ${SR}:${line}), but ${where} in .agents/harness.json does not take effect: bind it again`;

/** refusedRepo applied READY into its own home (or `home`). -> refusedRepo's result plus the apply's r and the harness.json it wrote */
async function appliedRefused(tag, { home = null, now = NOW } = {}) {
  const { applyMigration } = await load('apply.mjs');
  const built = await refusedRepo(tag);
  const harnessHome = home || built.home;
  const r = await applyMigration({ top: built.top, harnessHome, project: 'fixture', plan: built.plan, now, writeStubs: fakeStubs });
  assert.strictEqual(r.code, 0, r.lines.join('\n'));
  return { ...built, home: harnessHome, r, hj: JSON.parse(read(built.top, '.agents/harness.json')) };
}

const checkAt = async (top, home) => (await load('check.mjs')).checkMigration({ top, harnessHome: home, runtimeDir: SKILL });

test('check (fx4a2 r2, B-1): a renamed or deleted project in harness.json never retires the hold: the record is found by its repository', async () => {
  const { top, home, regLine, hj } = await appliedRefused('b1');
  assert.strictEqual(hj.project, 'fixture');
  const { registry, project: _project, ...rest } = hj;
  assert.strictEqual(registry, 'x/registry.md');
  for (const [what, data] of [['renamed', { ...rest, project: 'renamed' }], ['deleted', rest]]) {
    put(top, '.agents/harness.json', data);
    const c = await checkAt(top, home);
    assert.strictEqual(c.code, 1, `${what}\n${c.lines.join('\n')}`);
    assert.ok(c.lines.includes(HAND_FAIL(regLine)), `${what}\n${c.lines.join('\n')}`);
    assert.ok(!c.lines.includes(SKIP_REFUSED), `${what}\n${c.lines.join('\n')}`);
    assert.notStrictEqual(c.lines[c.lines.length - 1], 'MIGRATE READY', what);
  }
  // no harness.json at all: no binding is in effect
  fs.rmSync(path.join(top, '.agents/harness.json'));
  assert.ok((await checkAt(top, home)).lines.includes(HAND_FAIL(regLine)));
});

test('check (fx4a2 r2, B-3): another repository applied under the same project name never lends its records or its snapshot', async () => {
  const { applyMigration } = await load('apply.mjs');
  const plain = await buildRepo('b3-plain');
  const home = plain.home;
  const n = await applyMigration({ top: plain.top, harnessHome: home, project: 'fixture', plan: plain.plan, now: NOW, writeStubs: fakeStubs });
  assert.strictEqual(n.code, 0, n.lines.join('\n'));
  // the refused repository, applied later into the same home under the same name: its snapshot is the newest
  const first = await appliedRefused('b3-refused', { home, now: new Date(NOW.getTime() + 1000) });
  assert.deepStrictEqual(fs.readdirSync(path.join(home, 'migrate')), ['fixture']);
  assert.deepStrictEqual(fs.readdirSync(path.join(home, 'migrate', 'fixture')).sort(), [path.basename(n.snapshotDir), path.basename(first.r.snapshotDir)].sort());
  assert.ok(path.basename(first.r.snapshotDir) > path.basename(n.snapshotDir));
  // each snapshot's old command-guard: function rules in the refused repository's, none in the plain one's
  const guard = fs.readFileSync(path.join(SKILL, 'templates', 'command-guard.mjs'), 'utf8');
  const decl = "export const EXTRA_RULES = b('command-guard', 'EXTRA_RULES', []);";
  assert.strictEqual(guard.split(decl).length - 1, 1);
  const fnRules = "export const EXTRA_RULES = [{ name: 'a-rule', test: ({ argv }) => argv[0] === 'make', reason: 'no make here' }];";
  put(path.join(first.r.snapshotDir, 'old'), '.claude/hooks/command-guard.mjs', guard.replace(decl, () => fnRules));
  put(path.join(n.snapshotDir, 'old'), '.claude/hooks/command-guard.mjs', guard.replace(decl, () => 'export const EXTRA_RULES = [];'));
  const c = await checkAt(plain.top, home);
  assert.ok(!c.lines.some(l => /^MIGRATE check FAIL (refused-bindings|session-resume\.)/.test(l)), c.lines.join('\n'));
  assert.deepStrictEqual(c.lines.filter(l => /refused-bindings/.test(l)), ['MIGRATE check OK refused-bindings: 0 hand-bound, 0 unread and 0 lines acknowledged'], c.lines.join('\n'));
  assert.ok(!c.lines.some(l => /project rules|command-guard\.EXTRA_RULES/.test(l)), `its own snapshot has no function rule\n${c.lines.join('\n')}`);
  // the refused repository still reads its own record and its own snapshot
  const own = await checkAt(first.top, home);
  assert.ok(own.lines.some(l => l.startsWith('MIGRATE check FAIL session-resume.OLD_HELPER')), own.lines.join('\n'));
  assert.ok(own.lines.some(l => l.startsWith("MIGRATE check FAIL command-guard.EXTRA_RULES: the old install's function rules (a-rule)")), own.lines.join('\n'));
});

test('check (fx4a2 r2, B-2): a hand binding that no longer takes effect FAILs; a string is OK; gone is the now-gone text', async () => {
  const { top, home, regLine, hj } = await appliedRefused('b2');
  const { registry, ...rest } = hj;
  assert.strictEqual(registry, 'x/registry.md');
  const own = v => ({ ...rest, bindings: { ...(rest.bindings || {}), 'session-resume': { REGISTRY: v } } });
  for (const bad of [null, 7]) {
    put(top, '.agents/harness.json', own(bad));
    const c = await checkAt(top, home);
    assert.strictEqual(c.code, 1, c.lines.join('\n'));
    assert.ok(c.lines.includes(NOT_TAKEN(regLine, 'bindings.session-resume.REGISTRY')), `${bad}\n${c.lines.join('\n')}`);
    assert.ok(!c.lines.some(l => l.startsWith('MIGRATE check FAIL bindings ')), 'the bindings check passes the file');
  }
  put(top, '.agents/harness.json', own('docs/other.md'));
  const ok = await checkAt(top, home);
  assert.ok(!ok.lines.some(l => l.startsWith('MIGRATE check FAIL session-resume.REGISTRY')), ok.lines.join('\n'));
  put(top, '.agents/harness.json', rest);
  const gone = await checkAt(top, home);
  assert.ok(gone.lines.includes(HAND_FAIL(regLine)), gone.lines.join('\n'));
  assert.ok(!gone.lines.some(l => l.includes('does not take effect')), gone.lines.join('\n'));
});

test('check (fx4a2 r2, B-4): a record path holding CR, U+2028, U+2029 or U+0085 prints as its escape on one line; LF is the control', async () => {
  const { top, home, r, hj } = await appliedRefused('b4');
  const { registry, ...rest } = hj;
  assert.strictEqual(registry, 'x/registry.md');
  put(top, '.agents/harness.json', rest);
  const BS = String.fromCharCode(92);
  const raw = new RegExp(`[${[0x0d, 0x0a, 0x2028, 0x2029, 0x85].map(c => String.fromCharCode(c)).join('')}]`);
  for (const [code, text] of [[0x0d, 'r'], [0x2028, 'u2028'], [0x2029, 'u2029'], [0x85, 'u0085'], [0x0a, 'n']]) {
    const p = `scripts/a${String.fromCharCode(code)}b.mjs`;
    put(r.snapshotDir, RECORD, { schema: 1, handBound: [{ module: 'session-resume', name: 'REGISTRY', field: 'registry', default: '.claude/registry.md', path: p, line: 3 }], unread: [], lines: [] });
    const c = await checkAt(top, home);
    const want = `session-resume.REGISTRY: bound by hand at migrate (the old install's code at scripts/a${BS}${text}b.mjs:3), now gone from .agents/harness.json: bind it again`;
    assert.ok(c.lines.includes(`MIGRATE check FAIL ${want}`), `${text}\n${c.lines.join('\n')}`);
    assert.strictEqual(c.lines[c.lines.length - 1], `MIGRATE BLOCKED ${want}`, text);
    assert.ok(!c.lines.some(l => raw.test(l)), text);
  }
});

test('check (fx4a2 r2, P3): the page acknowledges a key only as a whole token', async () => {
  const { top, home, r } = await appliedRefused('p3');
  const p3Lines = ls => ls.filter(l => /^MIGRATE check \S+ (refused-bindings|session-resume\.|scripts\/a\.mjs:)/.test(l));
  put(r.snapshotDir, RECORD, { schema: 1, handBound: [], unread: [{ module: 'session-resume', name: 'REGISTRY', path: SR, line: 5 }], lines: [{ path: 'scripts/a.mjs', line: 1 }] });
  const unreadFail = `MIGRATE check FAIL session-resume.REGISTRY: v14 does not read it (the old install's code at ${SR}:5); name it on the project page: re-created as a project rule, or v14 stands`;
  const lineFail = "MIGRATE check FAIL scripts/a.mjs:1: the old install's code there was not a binding; name scripts/a.mjs:1 on the project page";
  const page = read(top, TASK_PAGE);
  put(top, TASK_PAGE, `${page}\nscripts/a.mjs:12 is gone.\nsession-resume.REGISTRY_X stands.\n`);
  const c = await checkAt(top, home);
  assert.deepStrictEqual(p3Lines(c.lines), [unreadFail, lineFail], c.lines.join('\n'));
  // any one occurrence that ends the token acknowledges it
  put(top, TASK_PAGE, `${page}\nscripts/a.mjs:12 is gone; so is scripts/a.mjs:1.\nsession-resume.REGISTRY_X and session-resume.REGISTRY stand.\n`);
  const ok = await checkAt(top, home);
  assert.deepStrictEqual(p3Lines(ok.lines), ['MIGRATE check OK refused-bindings: 0 hand-bound, 1 unread and 1 lines acknowledged'], ok.lines.join('\n'));
});

// ---- fx4b r4: every write, delete and prune checks its parents; a linked parent blocks up front ---------

const TASK_ENTRY = { path: TASK_PAGE, kind: 'generated', template: 'templates/task-runner/SKILL.md' };

/** A check that copies the real directory rel outside, moves it aside and puts a link to the copy there, then returns OK. -> {check, outside, copied()} */
function lateLink(top, rel, tag) {
  const outside = tmpDir(tag);
  let copied = null;
  const check = {
    name: 'setup',
    run: async () => {
      fs.cpSync(path.join(top, rel), outside, { recursive: true });
      fs.renameSync(path.join(top, rel), path.join(top, `${rel}.before`));
      fs.symlinkSync(outside, path.join(top, rel));
      copied = walk(outside);
      return { status: 'OK', lines: [] };
    },
  };
  return { check, outside, copied: () => copied };
}

test('apply (fx4b r4): a check that swaps .githooks for a link blocks before the guard copy goes; no stub is written outside', async () => {
  const { applyMigration } = await load('apply.mjs');
  const { top, home, plan } = await buildRepo('r4-late-githooks', { ownHook: false, guardCopy: true });
  assert.ok(plan.files.provided.includes('.githooks/pre-merge-commit'), plan.files.provided.join(', '));
  const { check, outside, copied } = lateLink(top, '.githooks', 'r4-late-githooks-out');
  const r = await applyMigration({ top, harnessHome: home, project: 'fixture', plan, now: NOW, writeStubs: await realStubs(), checks: [check] });
  assert.strictEqual(r.code, 1, r.lines.join('\n'));
  assert.ok(r.lines[r.lines.length - 1].startsWith('MIGRATE BLOCKED apply failed: .githooks is not a directory'), r.lines.join('\n'));
  assert.ok(copied() && Object.keys(copied()).includes('pre-merge-commit'), JSON.stringify(copied()));
  assert.deepStrictEqual(walk(outside), copied(), 'the outside dir is byte-identical to the copy the check made');
  for (const n of STUBS.filter(s => s !== 'pre-merge-commit')) assert.strictEqual(exists(outside, n), false, `no ${n} stub outside`);
  assert.match(read(outside, 'pre-merge-commit'), /harness-bootstrap commit guard/, 'the guard copy kept');
});

test('apply (fx4b r4): a check that swaps .agents for a link blocks; the outside harness-models.json and manifest keep the copied bytes', async () => {
  const { applyMigration } = await load('apply.mjs');
  const { top, home, plan } = await buildRepo('r4-late-agents', { ownHook: false, guardCopy: true });
  const { check, outside, copied } = lateLink(top, '.agents', 'r4-late-agents-out');
  const r = await applyMigration({ top, harnessHome: home, project: 'fixture', plan, now: NOW, writeStubs: await realStubs(), checks: [check] });
  assert.strictEqual(r.code, 1, r.lines.join('\n'));
  assert.ok(r.lines[r.lines.length - 1].startsWith('MIGRATE BLOCKED apply failed: .agents is not a directory'), r.lines.join('\n'));
  for (const n of ['harness-models.json', 'harness-manifest.json']) {
    assert.strictEqual(exists(outside, n), true, `${n} still outside`);
    assert.strictEqual(walk(outside)[n], copied()[n], `${n} keeps the bytes the check copied`);
  }
  assert.deepStrictEqual(walk(outside), copied(), 'the outside dir is byte-identical to the copy the check made');
});

test('apply (fx4b r4): a committed .agents/skills link with a provided copy below it blocks in the prechecks; nothing outside or in the repository changes', async () => {
  const { applyMigration } = await load('apply.mjs');
  const { readManifest } = await load('manifest.mjs');
  const { planFiles } = await load('files-plan.mjs');
  const { formatPlan } = await load('report.mjs');
  const { loadHistory } = await load('history.mjs');
  const { top, home, plan } = await buildRepo('r4-skills-link', { entries: [TASK_ENTRY] });
  const outside = linkCommitted(top, '.agents/skills', 'r4-skills-link-out');
  // the plan made with the link in place is ready and lists the copy below the link as provided
  const manifest = readManifest(top);
  const files = planFiles({ top, manifest: manifest.manifest, history: loadHistory(), gates: plan.bindings.harnessJson.gates || [] });
  const report = formatPlan({ manifest, bindings: plan.bindings, files });
  assert.strictEqual(report.ready, true, report.lines.join('\n'));
  assert.ok(files.provided.includes(TASK_PAGE), files.provided.join(', '));
  const before = walk(top);
  const outsideBefore = walk(outside);
  assert.ok(Object.keys(outsideBefore).includes(path.join('task-runner', 'SKILL.md')), Object.keys(outsideBefore).join(', '));
  const r = await applyMigration({ top, harnessHome: home, project: 'fixture', plan: { ...plan, manifest: manifest.manifest, files, ready: report.ready }, now: NOW, writeStubs: fakeStubs });
  assert.strictEqual(r.code, 1, r.lines.join('\n'));
  assert.strictEqual(r.lines[r.lines.length - 1], 'MIGRATE BLOCKED .agents/skills is not a directory: migrate writes below it and never through a link');
  assert.strictEqual(r.snapshotDir, null);
  assert.deepStrictEqual(fs.readdirSync(home), [], 'no snapshot dir');
  assert.deepStrictEqual(walk(outside), outsideBefore, 'the outside SKILL.md and task-runner dir unchanged');
  assert.deepStrictEqual(walk(top), before);
});

test('apply (fx4b r4): a check that swaps .agents/skills for a link blocks; nothing is unlinked or pruned outside', async () => {
  const { applyMigration } = await load('apply.mjs');
  const { top, home, plan } = await buildRepo('r4-late-skills', { entries: [TASK_ENTRY] });
  assert.ok(plan.files.provided.includes(TASK_PAGE), plan.files.provided.join(', '));
  const { check, outside, copied } = lateLink(top, '.agents/skills', 'r4-late-skills-out');
  const r = await applyMigration({ top, harnessHome: home, project: 'fixture', plan, now: NOW, writeStubs: fakeStubs, checks: [check] });
  assert.strictEqual(r.code, 1, r.lines.join('\n'));
  assert.ok(r.lines[r.lines.length - 1].startsWith('MIGRATE BLOCKED apply failed: .agents/skills is not a directory'), r.lines.join('\n'));
  assert.deepStrictEqual(walk(outside), copied(), 'the outside dir is byte-identical to the copy the check made');
  assert.strictEqual(exists(outside, 'task-runner/SKILL.md'), true, 'not unlinked');
  assert.strictEqual(fs.lstatSync(path.join(outside, 'task-runner')).isDirectory(), true, 'not pruned');
});

// ---- fx4b B-5: the notes path is prechecked only when apply creates the notes -------------------------

/** Commits a `docs` link to a new outside dir, with harness/upstream-notes.md in it when notes is given; the plan made with it in place. -> {top, home, plan, outside} */
async function linkedDocs(tag, notes) {
  const { readManifest } = await load('manifest.mjs');
  const { planFiles } = await load('files-plan.mjs');
  const { formatPlan } = await load('report.mjs');
  const { loadHistory } = await load('history.mjs');
  const { top, home, plan } = await buildRepo(tag);
  const outside = tmpDir(`${tag}-out`);
  if (notes !== undefined) put(outside, 'harness/upstream-notes.md', notes);
  fs.symlinkSync(outside, path.join(top, 'docs'));
  git(top, ['add', 'docs']);
  git(top, [...COMMIT, 'linked docs']);
  const manifest = readManifest(top);
  const files = planFiles({ top, manifest: manifest.manifest, history: loadHistory(), gates: plan.bindings.harnessJson.gates || [] });
  const report = formatPlan({ manifest, bindings: plan.bindings, files });
  assert.strictEqual(report.ready, true, report.lines.join('\n'));
  return { top, home, outside, plan: { ...plan, manifest: manifest.manifest, files, ready: report.ready } };
}

test('apply (fx4b B-5): existing upstream notes behind a committed docs link are not written; READY, the outside dir unchanged', async () => {
  const { applyMigration } = await load('apply.mjs');
  const { top, home, outside, plan } = await linkedDocs('b5-notes-present', lines('# Existing project notes'));
  assert.strictEqual(plan.files.upstreamNotes.exists, true);
  const before = walk(outside);
  const r = await applyMigration({ top, harnessHome: home, project: 'fixture', plan, now: NOW, writeStubs: fakeStubs });
  assert.strictEqual(r.code, 0, r.lines.join('\n'));
  assert.strictEqual(r.lines[r.lines.length - 1], 'MIGRATE READY');
  assert.ok(r.lines.includes('MIGRATE files OK upstream notes present'), r.lines.join('\n'));
  assert.deepStrictEqual(walk(outside), before, 'the outside dir is byte-identical');
  assert.strictEqual(fs.readlinkSync(path.join(top, 'docs')), outside, 'still the same symlink');
});

test('apply (fx4b B-5): a committed docs link with no notes behind it blocks in the prechecks; no snapshot, the outside dir unchanged', async () => {
  const { applyMigration } = await load('apply.mjs');
  const { top, home, outside, plan } = await linkedDocs('b5-notes-missing');
  assert.strictEqual(plan.files.upstreamNotes.exists, false);
  const before = walk(top);
  const outsideBefore = walk(outside);
  const r = await applyMigration({ top, harnessHome: home, project: 'fixture', plan, now: NOW, writeStubs: fakeStubs });
  assert.strictEqual(r.code, 1, r.lines.join('\n'));
  assert.strictEqual(r.lines[r.lines.length - 1], 'MIGRATE BLOCKED docs is not a directory: migrate writes below it and never through a link');
  assert.strictEqual(r.snapshotDir, null);
  assert.deepStrictEqual(fs.readdirSync(home), [], 'no snapshot dir');
  assert.deepStrictEqual(walk(outside), outsideBefore, 'the outside dir is byte-identical');
  assert.deepStrictEqual(walk(top), before);
});

// ---- fx4a2 r3 (B-4): every line apply returns, and the whole restore FAIL line, is one physical line -----

const ESC = String.fromCharCode(92);
// each separator with the escape oneLine gives it; LF last
const SEPARATORS = [[0x0d, 'r'], [0x2028, 'u2028'], [0x2029, 'u2029'], [0x85, 'u0085'], [0x0a, 'n']];
const RAW_BREAK = new RegExp(`[${SEPARATORS.map(([c]) => String.fromCharCode(c)).join('')}]`);

test('apply (fx4a2 r3, B-4): the undo prints a generated copy whose path holds a separator as its escape; the last line still BLOCKED', async () => {
  const { applyMigration } = await load('apply.mjs');
  for (const [code, text] of SEPARATORS) {
    const c = String.fromCharCode(code);
    const rel = `scripts/owner${c}.mjs`;
    const { top, home, plan } = await buildRepo(`r3-undo-${text}`, {
      entries: [{ path: rel, kind: 'generated', template: 'templates/scripts/run-counted.mjs' }],
      extra: { [rel]: [lines('// copied runner', 'process.exit(0);'), 0o755] },
    });
    const outside = tmpDir(`r3-undo-${text}-out`);
    const swap = {
      name: 'swap-parent',
      run: () => {
        fs.renameSync(path.join(top, 'scripts'), path.join(top, 'scripts-owner'));
        fs.symlinkSync(outside, path.join(top, 'scripts'));
        return { status: 'DIFF', lines: [] };
      },
    };
    const r = await applyMigration({ top, harnessHome: home, project: 'fixture', plan, now: NOW, writeStubs: fakeStubs, checks: [swap] });
    assert.strictEqual(r.code, 1, `${text}\n${r.lines.join('\n')}`);
    assert.ok(!r.lines.some(l => l.includes(c)), `${text}: a raw separator`);
    assert.ok(!r.lines.some(l => RAW_BREAK.test(l)), `${text}: a raw break`);
    const want = `MIGRATE restore FAIL scripts/owner${ESC}${text}.mjs scripts is not a directory: not restored through a link`;
    assert.ok(r.lines.includes(want), `${text}\n${r.lines.join('\n')}`);
    assert.ok(r.lines[r.lines.length - 1].startsWith('MIGRATE BLOCKED '), `${text}: ${r.lines[r.lines.length - 1]}`);
  }
});

test('snapshot (fx4a2 r3, B-4): restoreSnapshot prints a path holding a separator, and the saved path in its ENOENT text, on one line', async () => {
  const { takeSnapshot, restoreSnapshot } = await load('snapshot.mjs');
  for (const [code, text] of SEPARATORS) {
    const c = String.fromCharCode(code);
    const top = tmpDir(`r3-restore-${text}`);
    const home = tmpDir(`r3-restore-${text}-home`);
    const rel = `owner${c}.txt`;
    put(top, rel, 'owner bytes');
    const snap = takeSnapshot({ top, harnessHome: home, project: 'fixture', paths: [rel], now: NOW });
    fs.unlinkSync(path.join(snap.dir, 'old', rel));
    const r = restoreSnapshot({ dir: snap.dir, top });
    assert.strictEqual(r.ok, false, text);
    assert.strictEqual(r.lines.length, 1, `${text}\n${r.lines.join('\n')}`);
    assert.ok(!r.lines.some(l => l.includes(c)), `${text}: a raw separator`);
    assert.ok(!r.lines.some(l => RAW_BREAK.test(l)), `${text}: a raw break`);
    assert.ok(r.lines[0].startsWith(`MIGRATE restore FAIL owner${ESC}${text}.txt ENOENT`), `${text}: ${r.lines[0]}`);
  }
});

test('apply (fx4a2 r3, B-4): a READY apply prints a grant file whose path holds a separator as its escape', async () => {
  const { applyMigration } = await load('apply.mjs');
  const { loadHistory, grantsPresentIn } = await load('history.mjs');
  const grant = grantsPresentIn(loadHistory(), 10, 13)[0].replace(/ \. /g, ` ${MIDDOT} `);
  for (const [code, text] of SEPARATORS) {
    const c = String.fromCharCode(code);
    const rel = `docs/owner${c}.md`;
    const { top, home, plan } = await buildRepo(`r3-grant-${text}`, {
      entries: [{ path: rel, block: 'merge', kind: 'reviewed' }],
      extra: { [rel]: [lines('# notes', '', '<!-- harness:begin merge -->', grant, '<!-- harness:end merge -->'), 0o644] },
    });
    const r = await applyMigration({ top, harnessHome: home, project: 'fixture', plan, now: NOW, writeStubs: fakeStubs });
    assert.strictEqual(r.code, 0, `${text}\n${r.lines.join('\n')}`);
    assert.strictEqual(r.lines[r.lines.length - 1], 'MIGRATE READY', text);
    assert.ok(!r.lines.some(l => l.includes(c)), `${text}: a raw separator`);
    assert.ok(!r.lines.some(l => RAW_BREAK.test(l)), `${text}: a raw break`);
    assert.ok(r.lines.includes(`MIGRATE grants REWRITE docs/owner${ESC}${text}.md:4`), `${text}\n${r.lines.join('\n')}`);
  }
});
