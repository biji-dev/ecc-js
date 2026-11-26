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
 * and .husky/reference-transaction is a provided guard copy. -> { top, home, plan, v12Line }
 */
async function buildRepo(tag, { guardCopy = false, hooksPath = null, husky = false, huskyCopy = false } = {}) {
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
    ],
  });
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
  } else {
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
  git(top, ['add', '-A']);
  git(top, ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-q', '-m', 'install']);
  if (husky) git(top, ['config', 'core.hooksPath', path.join(top, '.husky/_')]);
  else if (hooksPath !== null) git(top, ['config', 'core.hooksPath', hooksPath === 'abs' ? path.join(top, '.githooks') : hooksPath]);

  const m = readManifest(top);
  const bindings = planBindings({ top, manifest: m.manifest, history, runtimeDir: SKILL, aliasOf, host: 'mac', project: 'fixture' });
  const files = planFiles({ top, manifest: m.manifest, history, gates: bindings.harnessJson.gates || [] });
  const report = formatPlan({ manifest: m, bindings, files });
  assert.strictEqual(report.ready, true, report.lines.join('\n'));
  return { top, home, v12Line, plan: { manifest: m.manifest, bindings, files, ready: report.ready } };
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
  assert.deepStrictEqual([r.code, r.lines], [1, ["MIGRATE BLOCKED core.hooksPath is .husky, not .githooks or husky's .husky/_: move its hooks to .githooks, set core.hooksPath to .githooks, then run harness migrate again"]]);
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
  const gate = { name: 'test', mode: 'full', cmd: 'node scripts/run-counted.mjs --kind bun -- bun test', counted: '^COUNTED bun [1-9][0-9]* passed' };
  const withGate = { ...plan, bindings: { ...plan.bindings, harnessJson: { ...plan.bindings.harnessJson, gates: [gate] } } };
  const r = await applyMigration({ top, harnessHome: home, project: 'fixture', plan: withGate, now: NOW, writeStubs: fakeStubs, runtimeDir: SKILL });
  assert.strictEqual(r.code, 0, r.lines.join('\n'));
  assert.deepStrictEqual(JSON.parse(read(top, '.agents/harness.json')).gates, [{ ...gate, cmd: 'harness run run-counted --kind bun -- bun test' }]);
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
