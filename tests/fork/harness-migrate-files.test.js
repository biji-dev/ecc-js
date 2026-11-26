/**
 * Tests for harness migrate's files plan (skills/harness-bootstrap/runtime/migrate/files-plan.mjs): which
 * copies the runtime provides, which files stay, the project's own git hooks (N8, T2), the hook entries in
 * project settings (N7), the Grant: lines (DEC-16), the registry rows in flight and the .gitignore daily
 * line. Every fixture is written from scratch text in a temp dir under os.tmpdir(); planFiles must write nothing.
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
const MIGRATE = path.join(ROOT, 'skills', 'harness-bootstrap', 'runtime', 'migrate');
const load = name => import(pathToFileURL(path.join(MIGRATE, name)).href);

// git reads no user or system config, and finds no repository above a temp dir.
const TMP = fs.realpathSync(os.tmpdir());
process.env.GIT_CONFIG_GLOBAL = '/dev/null';
process.env.GIT_CONFIG_NOSYSTEM = '1';
process.env.GIT_CEILING_DIRECTORIES = TMP;
for (const k of Object.keys(process.env)) {
  if (/^GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|PREFIX|OBJECT_DIRECTORY)$/.test(k)) delete process.env[k];
}

const made = [];
process.on('exit', () => {
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});

function tmpDir(tag) {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(TMP, `harness-migrate-files-${tag}-`)));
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

/** Every path under dir with its mode, size, mtime and content hash: the state planFiles must not change. */
function snapshot(dir) {
  const out = {};
  const visit = d => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const abs = path.join(d, e.name);
      const st = fs.lstatSync(abs);
      const rel = path.relative(dir, abs);
      if (e.isDirectory()) {
        out[`${rel}/`] = `${st.mode}`;
        visit(abs);
      } else {
        const hash = e.isFile() ? crypto.createHash('sha256').update(fs.readFileSync(abs)).digest('hex') : fs.readlinkSync(abs);
        out[rel] = `${st.mode} ${st.size} ${st.mtimeMs} ${hash}`;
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

// DEC-39: every block names the fix the install's own session applies
const IMPORT_FIX = ': rewrite it on the runtime (harness run <script> or a harness command) or delete it, then run harness migrate again (T7)';

const GATES = [
  { name: 'lint', mode: 'always', cmd: 'bun run lint' },
  { name: 'test', mode: 'full', cmd: 'node scripts/run-counted.mjs --kind bun -- bun test', counted: '^COUNTED' },
];

/** The main fixture. Returns { top, v12Line, v14Line }. */
async function buildMain() {
  const { loadHistory, grantsPresentIn } = await load('history.mjs');
  const { V14_GRANT } = await load('files-plan.mjs');
  const standing = grantsPresentIn(loadHistory(), 10, 13);
  assert.strictEqual(standing.length, 1, 'one v10-v13 standing default in history.json');
  const v12Line = standing[0].replace(/ \. /g, ' \u00b7 ');
  const top = tmpDir('main');

  put(top, '.agents/harness-manifest.json', {
    schema: 1,
    skillVersion: 12,
    entries: [
      { path: 'AGENTS.md', block: 'rules', kind: 'generated', template: 'templates/agents-rules.md' },
      { path: 'AGENTS.md', block: 'merge', kind: 'reviewed' },
      { path: '.claude/hooks/command-guard.mjs', kind: 'generated', template: 'templates/command-guard.mjs' },
      { path: '.githooks/harness-guard.sh', kind: 'generated', template: 'templates/harness-guard.sh' },
      { path: 'scripts/estimate.mjs', kind: 'generated', template: 'templates/scripts/estimate.mjs' },
      { path: 'scripts/run-gates.sh', kind: 'generated', template: 'templates/run-gates.sh' },
      { path: '.claude/registry.md', kind: 'scaffold' },
    ],
  });
  put(top, '.claude/hooks/command-guard.mjs', lines('// the copied command guard', 'process.exit(0);'));
  put(top, '.githooks/harness-guard.sh', lines('#!/bin/sh', '# the copied commit guard', 'exit 0'), 0o755);
  put(top, 'scripts/run-gates.sh', lines('#!/bin/sh', 'exit 0'), 0o755);
  // scripts/estimate.mjs is in the manifest but gone: missing

  put(top, '.githooks/pre-commit', lines(
    '#!/usr/bin/env bash',
    '# the project pre-commit: bun test runs below',
    '.githooks/harness-guard.sh "$@" || exit 1',
    'bun run lint',
    'if ! bun test --bail 2>&1 | tail -20; then',
    '  exit 1',
    'fi',
    'bun test src/a',
    'node scripts/run-counted.mjs --kind bun -- bun test',
    'echo "pre-commit: ok; bun test passed"',
  ), 0o755);
  put(top, '.githooks/commit-msg', lines('#!/bin/sh', 'grep -q . "$1" || exit 1'), 0o755);
  put(top, '.githooks/pre-push.sample', lines('#!/bin/sh', 'npm test'), 0o755);

  put(top, '.claude/settings.json', {
    permissions: { allow: ['Bash(bun test *)'] },
    hooks: {
      PreToolUse: [
        { matcher: 'Bash', hooks: [{ type: 'command', command: 'node "$CLAUDE_PROJECT_DIR/.claude/hooks/command-guard.mjs"', timeout: 10 }] },
        { matcher: 'Edit|Write', hooks: [{ type: 'command', command: 'node .claude/hooks/edit-guard.mjs', timeout: 10 }] },
      ],
      PostToolUse: [{ matcher: 'Edit|Write', hooks: [{ type: 'command', command: 'npx prettier --write .', timeout: 30 }] }],
    },
  });
  put(top, '.zcode/config.json', {
    hooks: {
      enabled: true,
      events: { SessionStart: [{ hooks: [{ type: 'command', command: 'node "${ZCODE_PROJECT_DIR}/.claude/hooks/session-resume.mjs"', timeout: 10 }] }] },
    },
  });

  put(top, '.claude/registry.md', lines(
    '<!-- harness:active -->',
    '| # | Unit | Step | Branch | Worktree | Resources | Claimed (UTC) |',
    '|---|---|---|---|---|---|---|',
    '| 0 | mainline - never claimed | | | main | | |',
    '| 1 | UNIT-3 | 5 | task/unit-3 | main | | 2026-11-20 09:00 |',
    '| 2 | UNIT-2 | done | task/unit-2 | main | | 2026-11-19 09:00 |',
    '<!-- /harness:active -->',
  ));
  put(top, 'docs/plans/UNIT-3.state.md', lines('Unit: UNIT-3', 'Mode: plan', 'Branch: task/unit-3', v12Line, 'Stop: none', '', '## Next', 'Step 6.'));
  put(top, 'docs/plans/UNIT-2.state.md', lines('Unit: UNIT-2', 'Branch: task/unit-2', 'Grant: none', '', '## Next', 'Landed.'));

  put(top, 'AGENTS.md', lines(
    '# Agents',
    '',
    '<!-- harness:begin merge -->',
    v12Line,
    'Grant: merge when green \u00b7 push after merge',
    V14_GRANT,
    'The owner reads each `Grant:` line before a merge.',
    'Push deploys: no',
    '<!-- harness:end merge -->',
  ));
  put(top, 'docs/notes.md', lines('# Notes', v12Line));
  put(top, '.gitignore', lines('node_modules/', '.claude/registry.md'));
  put(top, 'package.json', { name: 'fixture', private: true, scripts: { test: 'bun test' } });
  put(top, 'src/a/sum.test.js', lines("test('sum', () => {});"));
  put(top, 'node_modules/left-pad/index.js', lines('module.exports = 1;'));
  return { top, v12Line, v14Line: V14_GRANT };
}

test('planFiles: the exact plan of a fixture install, and nothing written', async () => {
  const { planFiles } = await load('files-plan.mjs');
  const { loadHistory } = await load('history.mjs');
  const { top, v12Line, v14Line } = await buildMain();
  const manifest = JSON.parse(fs.readFileSync(path.join(top, '.agents/harness-manifest.json'), 'utf8'));
  const before = snapshot(top);
  const plan = planFiles({ top, manifest, history: loadHistory(), gates: GATES });
  assert.deepStrictEqual(snapshot(top), before, 'planFiles wrote nothing');

  assert.deepStrictEqual(plan, {
    hooksPath: null,
    provided: ['.claude/hooks/command-guard.mjs', '.githooks/harness-guard.sh', 'scripts/run-gates.sh'],
    missing: ['scripts/estimate.mjs'],
    kept: [
      '.claude/registry.md',
      '.claude/settings.json',
      '.githooks/commit-msg',
      '.githooks/pre-commit',
      '.githooks/pre-push.sample',
      '.gitignore',
      'AGENTS.md',
      'docs/notes.md',
      'docs/plans/UNIT-2.state.md',
      'docs/plans/UNIT-3.state.md',
      'package.json',
      'src/a/sum.test.js',
    ],
    ownHooks: [
      { name: 'commit-msg', path: '.githooks/commit-msg', stubPath: false, movesTo: null, fullSuite: [], guardCalls: [] },
      {
        name: 'pre-commit',
        path: '.githooks/pre-commit',
        stubPath: true,
        movesTo: '.githooks/pre-commit.local',
        fullSuite: [
          { line: 5, cmd: 'bun test --bail 2>&1' },
          { line: 9, cmd: 'node scripts/run-counted.mjs --kind bun -- bun test' },
        ],
        guardCalls: [{ line: 3, cmd: '.githooks/harness-guard.sh "$@"' }],
      },
    ],
    settings: {
      remove: [
        { file: '.claude/settings.json', event: 'PreToolUse', command: 'node "$CLAUDE_PROJECT_DIR/.claude/hooks/command-guard.mjs"' },
        { file: '.claude/settings.json', event: 'PreToolUse', command: 'node .claude/hooks/edit-guard.mjs' },
        { file: '.zcode/config.json', event: 'SessionStart', command: 'node "${ZCODE_PROJECT_DIR}/.claude/hooks/session-resume.mjs"' },
      ],
      keep: [{ file: '.claude/settings.json', event: 'PostToolUse', command: 'npx prettier --write .' }],
    },
    grants: [
      { file: 'AGENTS.md', line: 4, text: v12Line, action: 'REWRITE' },
      { file: 'AGENTS.md', line: 5, text: 'Grant: merge when green \u00b7 push after merge', action: 'KEEP' },
      { file: 'AGENTS.md', line: 6, text: v14Line, action: 'KEEP' },
      { file: 'docs/notes.md', line: 2, text: v12Line, action: 'KEEP' },
      { file: 'docs/plans/UNIT-2.state.md', line: 3, text: 'Grant: none', action: 'KEEP' },
      { file: 'docs/plans/UNIT-3.state.md', line: 4, text: v12Line, action: 'REWRITE' },
    ],
    heldRows: [
      { unit: 'UNIT-3', branch: 'task/unit-3', stateFile: 'docs/plans/UNIT-3.state.md', grant: v12Line.slice('Grant:'.length).trim() },
    ],
    gitignore: { file: '.gitignore', hasDaily: false },
    upstreamNotes: { file: 'docs/harness/upstream-notes.md', exists: false },
    deletedTests: [],
    selfTests: [],
    unread: [],
    readLimit: 64 * 1024 * 1024,
    husky: null,
    blocked: [],
  });
});

test('planFiles (DEC-38): a kept file that imports a copy migrate deletes: a listed test goes with it, any other blocks', async () => {
  const { planFiles } = await load('files-plan.mjs');
  const { formatPlan } = await load('report.mjs');
  const top = tmpDir('imports');
  git(top, ['init', '-q', '-b', 'main']);
  const manifest = {
    schema: 1,
    skillVersion: 13,
    entries: [
      { path: 'scripts/lib/run-counted-core.mjs', kind: 'generated', template: 'templates/scripts/lib/run-counted-core.mjs' },
      { path: 'scripts/lib/retro-core.mjs', kind: 'generated', template: 'templates/scripts/lib/retro-core.mjs' },
      { path: 'scripts/lib/run-counted-project.test.mjs', kind: 'reviewed' },
      { path: 'scripts/lib/retro-project.test.mjs', kind: 'reviewed' },
      { path: 'scripts/lib/helper.test.mjs', kind: 'generated' },
      { path: 'scripts/lib/gate-floors.test.mjs', kind: 'reviewed' },
      { path: 'scripts/codex-run.mjs', kind: 'reviewed' },
    ],
  };
  put(top, '.agents/harness-manifest.json', manifest);
  put(top, 'scripts/lib/run-counted-core.mjs', lines('export const x = 1;'));
  put(top, 'scripts/lib/retro-core.mjs', lines('export const y = 1;'));
  // listed tests of a deleted copy: by import, by an extensionless require, and through another such test
  put(top, 'scripts/lib/run-counted-project.test.mjs', lines("import { x } from './run-counted-core.mjs';"));
  put(top, 'scripts/lib/retro-project.test.mjs', lines("const { y } = require('./retro-core');"));
  put(top, 'scripts/lib/helper.test.mjs', lines("import './run-counted-project.test.mjs';"));
  // a listed test of nothing deleted stays (a self-test for the gates all the same)
  put(top, 'scripts/lib/gate-floors.test.mjs', lines("import { test } from 'node:test';", "import { f } from './gate-floors.mjs';"));
  put(top, 'scripts/lib/gate-floors.mjs', lines('export const f = 1;'));
  // anything else that imports a deleted copy blocks: a listed script, an unlisted test, product code
  put(top, 'scripts/codex-run.mjs', lines("const m = await import('./lib/retro-core.mjs');"));
  put(top, 'scripts/lib/cli-args.test.mjs', lines('import { x } from "../lib/run-counted-core.mjs";'));
  put(top, 'src/app.ts', lines("import { x } from '../scripts/lib/run-counted-core';"));
  put(top, 'src/ok.ts', lines("import { z } from './z';", "import { w } from '../../outside.mjs';"));
  // ignored build output is never read
  put(top, '.gitignore', lines('dist/'));
  put(top, 'dist/bundle.js', lines("import '../scripts/lib/run-counted-core.mjs';"));
  const before = snapshot(top);
  const plan = planFiles({ top, manifest, history: null });
  assert.deepStrictEqual(snapshot(top), before, 'planFiles wrote nothing');
  assert.deepStrictEqual(plan.deletedTests, [
    { path: 'scripts/lib/helper.test.mjs', copy: 'scripts/lib/run-counted-project.test.mjs' },
    { path: 'scripts/lib/retro-project.test.mjs', copy: 'scripts/lib/retro-core.mjs' },
    { path: 'scripts/lib/run-counted-project.test.mjs', copy: 'scripts/lib/run-counted-core.mjs' },
  ]);
  assert.deepStrictEqual(plan.blocked, [
    `kept scripts/codex-run.mjs imports scripts/lib/retro-core.mjs, a harness file migrate deletes${IMPORT_FIX}`,
    `kept scripts/lib/cli-args.test.mjs imports scripts/lib/run-counted-core.mjs, a harness file migrate deletes${IMPORT_FIX}`,
    `kept src/app.ts imports scripts/lib/run-counted-core.mjs, a harness file migrate deletes${IMPORT_FIX}`,
  ]);
  for (const d of plan.deletedTests) assert.ok(!plan.kept.includes(d.path), d.path);
  assert.ok(plan.kept.includes('scripts/lib/gate-floors.test.mjs'));
  assert.ok(plan.kept.includes('dist/bundle.js'));
  assert.deepStrictEqual(plan.selfTests, [
    'scripts/lib/gate-floors.test.mjs', 'scripts/lib/helper.test.mjs', 'scripts/lib/retro-project.test.mjs', 'scripts/lib/run-counted-project.test.mjs',
  ]);
  const r = formatPlan({ manifest, bindings: {}, files: plan });
  assert.ok(r.lines.includes(`MIGRATE files OK delete 5 keep ${plan.kept.length}`), r.lines.join('\n'));
  const dels = r.lines.filter((l) => l.startsWith('MIGRATE files DELETE '));
  assert.deepStrictEqual(dels, [
    'MIGRATE files DELETE scripts/lib/helper.test.mjs (tests a deleted copy scripts/lib/run-counted-project.test.mjs)',
    'MIGRATE files DELETE scripts/lib/retro-project.test.mjs (tests a deleted copy scripts/lib/retro-core.mjs)',
    'MIGRATE files DELETE scripts/lib/run-counted-project.test.mjs (tests a deleted copy scripts/lib/run-counted-core.mjs)',
  ]);
  assert.strictEqual(r.lines[r.lines.length - 1], `MIGRATE BLOCKED kept scripts/codex-run.mjs imports scripts/lib/retro-core.mjs, a harness file migrate deletes${IMPORT_FIX}`);

  // outside a git repository (no file list from git): every kept file is read
  const bare = tmpDir('imports-bare');
  put(bare, 'scripts/lib/run-counted-core.mjs', lines('export const x = 1;'));
  put(bare, 'scripts/lib/run-counted-project.test.mjs', lines("import { x } from './run-counted-core.mjs';"));
  const b = planFiles({ top: bare, manifest: { schema: 1, entries: manifest.entries.slice(0, 3) }, history: null });
  assert.deepStrictEqual(b.deletedTests, [{ path: 'scripts/lib/run-counted-project.test.mjs', copy: 'scripts/lib/run-counted-core.mjs' }]);
  assert.deepStrictEqual(b.blocked, []);
});

test('planFiles: core.hooksPath names the hooks dir; a guard run through $(dirname "$0"); the daily line', async () => {
  const { planFiles } = await load('files-plan.mjs');
  const top = tmpDir('hookspath');
  git(top, ['init', '-q']);
  git(top, ['config', 'core.hooksPath', 'hooks']);
  put(top, '.agents/harness-manifest.json', { schema: 1, entries: [{ path: 'hooks/pre-commit', kind: 'generated', template: 'templates/harness-guard.sh' }] });
  put(top, 'hooks/pre-commit', lines('#!/bin/sh', 'exit 0'), 0o755);
  put(top, 'hooks/pre-push', lines('#!/bin/sh', '  npm run test', 'exec "$(dirname "$0")/pre-commit"', 'pnpm test ./src'), 0o755);
  put(top, '.githooks/pre-commit', lines('#!/bin/sh', 'yarn test'), 0o755);
  put(top, '.gitignore', lines('node_modules/', '/.agents/harness/daily'));
  const before = snapshot(top);
  const plan = planFiles({ top, manifest: JSON.parse(fs.readFileSync(path.join(top, '.agents/harness-manifest.json'), 'utf8')), history: null });
  assert.deepStrictEqual(snapshot(top), before, 'planFiles wrote nothing');
  assert.strictEqual(plan.hooksPath, 'hooks');
  assert.deepStrictEqual(plan.provided, ['hooks/pre-commit']);
  assert.deepStrictEqual(plan.kept, ['.githooks/pre-commit', '.gitignore', 'hooks/pre-push']);
  assert.deepStrictEqual(plan.ownHooks, [{
    name: 'pre-push',
    path: 'hooks/pre-push',
    stubPath: true,
    movesTo: '.githooks/pre-push.local',
    fullSuite: [{ line: 2, cmd: 'npm run test' }],
    guardCalls: [{ line: 3, cmd: '"$(dirname "$0")/pre-commit"' }],
  }]);
  assert.deepStrictEqual(plan.heldRows, [], 'no registry, no rows');
  assert.deepStrictEqual(plan.gitignore, { file: '.gitignore', hasDaily: true });
  // DEC-39: apply takes only .githooks or husky's .husky/_, so the plan blocks another hooks dir, naming the fix
  assert.deepStrictEqual(plan.blocked, ["core.hooksPath is hooks, not .githooks or husky's .husky/_: move its hooks to .githooks, set core.hooksPath to .githooks, then run harness migrate again"]);
});

test('planFiles (DEC-39): core.hooksPath at the own .githooks, absolute or relative, is no block; outside the repository blocks naming the fix', async () => {
  const { planFiles } = await load('files-plan.mjs');
  const top = tmpDir('hp-kinds');
  git(top, ['init', '-q', '-b', 'main']);
  put(top, '.githooks/pre-commit', lines('#!/bin/sh', 'echo own'), 0o755);
  const manifest = { schema: 1, entries: [] };
  for (const v of [path.join(top, '.githooks'), `${path.join(top, '.githooks')}/`, '.githooks', './.githooks']) {
    git(top, ['config', 'core.hooksPath', v]);
    const plan = planFiles({ top, manifest, history: null });
    assert.deepStrictEqual([plan.hooksPath, plan.blocked, plan.ownHooks.map((h) => [h.path, h.movesTo])], [v, [], [['.githooks/pre-commit', '.githooks/pre-commit.local']]], v);
  }
  const out = path.join(tmpDir('hp-out'), 'hooks');
  git(top, ['config', 'core.hooksPath', out]);
  assert.deepStrictEqual(planFiles({ top, manifest, history: null }).blocked, [
    `core.hooksPath is outside the repository: ${out}: copy the hooks this repository needs into .githooks and set core.hooksPath to .githooks, then run harness migrate again`,
  ]);
});

test('planFiles (DEC-39): a linked worktree blocks first, naming its main checkout', async () => {
  const { planFiles } = await load('files-plan.mjs');
  const top = tmpDir('wt-main');
  git(top, ['init', '-q', '-b', 'main']);
  put(top, 'README.md', lines('# shop'));
  git(top, ['add', '-A']);
  git(top, ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-q', '-m', 'init']);
  git(top, ['config', 'core.hooksPath', path.join(top, '.githooks')]);
  const wt = path.join(tmpDir('wt-side'), 'side');
  git(top, ['worktree', 'add', '-q', '-b', 'side', wt]);
  const manifest = { schema: 1, entries: [{ path: 'scripts/run-counted.mjs', kind: 'generated', template: 'templates/scripts/run-counted.mjs' }] };
  put(wt, 'scripts/run-counted.mjs', lines('// copy'));
  const before = snapshot(wt);
  const plan = planFiles({ top: wt, manifest, history: null, mainline: 'trunk' });
  assert.deepStrictEqual(snapshot(wt), before, 'planFiles wrote nothing');
  assert.deepStrictEqual(plan.blocked, [`a linked worktree of ${top}: run harness migrate in that checkout; this worktree takes the migration when it merges trunk`]);
  assert.deepStrictEqual([plan.provided, plan.kept, plan.ownHooks], [[], [], []]);
  // the main checkout itself: its absolute own .githooks is no block
  assert.deepStrictEqual(planFiles({ top, manifest: { schema: 1, entries: [] }, history: null }).blocked, []);
});

test('planFiles (DEC-39): husky keeps core.hooksPath; a hook it wraps calls the stub; a stub hook it does not wrap is reported', async () => {
  const { planFiles } = await load('files-plan.mjs');
  const { formatPlan } = await load('report.mjs');
  const top = tmpDir('husky');
  git(top, ['init', '-q', '-b', 'main']);
  git(top, ['config', 'core.hooksPath', path.join(top, '.husky/_')]);
  put(top, '.husky/_/h', lines('#!/usr/bin/env sh', 'sh -e "$s" "$@"'), 0o755);
  put(top, '.husky/_/.gitignore', lines('*'));
  for (const n of ['pre-commit', 'pre-merge-commit', 'pre-push', 'post-merge']) put(top, `.husky/_/${n}`, lines('#!/usr/bin/env sh', '. "$(dirname "$0")/h"'), 0o755);
  put(top, '.husky/pre-commit', lines('sh .githooks/harness-guard.sh "$@" || exit 1', 'npx lint-staged'));
  put(top, '.husky/reference-transaction', lines('exec sh .githooks/harness-guard.sh "$@"'));
  put(top, '.husky/post-merge', lines('sh .githooks/harness-guard.sh || true', 'echo merged'));
  put(top, '.githooks/harness-guard.sh', lines('#!/bin/sh', 'exit 0'), 0o755);
  const manifest = { schema: 1, entries: [{ path: '.githooks/harness-guard.sh', kind: 'generated', template: 'templates/harness-guard.sh' }] };
  const before = snapshot(top);
  const plan = planFiles({ top, manifest, history: null });
  assert.deepStrictEqual(snapshot(top), before, 'planFiles wrote nothing');
  assert.deepStrictEqual(plan.blocked, []);
  assert.deepStrictEqual(plan.husky, { dir: '.husky', notRun: ['reference-transaction'] });
  const guard = (cmd) => [{ line: 1, cmd }];
  const h = (name, stubPath, guardCalls, stubCall, create) => ({
    name, path: `.husky/${name}`, stubPath, movesTo: null, fullSuite: [], guardCalls, husky: true, stubCall, create,
  });
  assert.deepStrictEqual(plan.ownHooks, [
    h('post-merge', false, guard('sh .githooks/harness-guard.sh'), null, false),
    h('pre-commit', true, guard('sh .githooks/harness-guard.sh "$@"'), '.githooks/pre-commit "$@"', false),
    h('pre-merge-commit', true, [], '.githooks/pre-merge-commit "$@"', true),
    h('pre-push', true, [], '.githooks/pre-push "$@"', true),
    // husky does not run it, but its guard call goes: the stub call is ready for the day a wrapper runs it
    h('reference-transaction', true, guard('sh .githooks/harness-guard.sh "$@"'), '.githooks/reference-transaction "$@"', false),
  ]);
  const r = formatPlan({ manifest, bindings: {}, files: plan });
  assert.strictEqual(r.ready, true, r.lines.join('\n'));
  for (const l of [
    'MIGRATE hooks OK post-merge stays at .husky/post-merge',
    'MIGRATE hooks OK pre-commit stays at .husky/pre-commit, runs .githooks/pre-commit',
    'MIGRATE hooks OK pre-merge-commit creates .husky/pre-merge-commit, runs .githooks/pre-merge-commit',
    'MIGRATE hooks OK pre-push creates .husky/pre-push, runs .githooks/pre-push',
    'MIGRATE hooks OK reference-transaction stays at .husky/reference-transaction, runs .githooks/reference-transaction',
    'MIGRATE husky DIFF reference-transaction not run by husky (pre-existing)',
  ]) assert.ok(r.lines.includes(l), `${l}\n${r.lines.join('\n')}`);
  // a hook that calls its stub already needs nothing
  put(top, '.husky/pre-push', lines('.githooks/pre-push "$@"'));
  assert.deepStrictEqual(planFiles({ top, manifest, history: null }).ownHooks.find((x) => x.name === 'pre-push'), h('pre-push', true, [], null, false));
  // husky's .husky/_ without its runner is no husky: another hooks dir, blocked
  fs.rmSync(path.join(top, '.husky/_/h'));
  assert.deepStrictEqual(planFiles({ top, manifest, history: null }).blocked, [
    `core.hooksPath is ${path.join(top, '.husky/_')}, not .githooks or husky's .husky/_: move its hooks to .githooks, set core.hooksPath to .githooks, then run harness migrate again`,
  ]);
});

test('planFiles (DEC-38 round 1): imports resolve in Node order, through symlinks, to .tsx and index.ts, past a ?query; a large module is read (F-25..F-29)', async () => {
  const { planFiles } = await load('files-plan.mjs');
  const { formatPlan } = await load('report.mjs');
  const top = tmpDir('resolve');
  git(top, ['init', '-q', '-b', 'main']);
  const gen = (p) => ({ path: p, kind: 'generated', template: `templates/${p}` });
  const manifest = {
    schema: 1,
    entries: [
      gen('lib/core.mjs'), { path: 'lib/owner.test.cjs', kind: 'reviewed' }, gen('scripts/lib/link-core.mjs'),
      gen('lib/view.tsx'), gen('lib/idx/index.ts'), gen('lib/q.mjs'), gen('lib/big-target.mjs'),
    ],
  };
  // F-25: require('./core') resolves to the kept core.js before core.mjs: the listed test stays
  put(top, 'lib/core.mjs', lines('export const x = 1;'));
  put(top, 'lib/core.js', lines('exports.x = 2;'));
  put(top, 'lib/owner.test.cjs', lines("module.exports = require('./core');"));
  // F-26: a kept symlink to a deleted copy, and a module that imports through it
  put(top, 'scripts/lib/link-core.mjs', lines('export const x = 1;'));
  put(top, 'src/app.mjs', lines("export { x } from './alias.mjs';"));
  fs.symlinkSync('../scripts/lib/link-core.mjs', path.join(top, 'src/alias.mjs'));
  // F-27: an extensionless import of a .tsx file and of a directory with index.ts
  put(top, 'lib/view.tsx', lines('export const View = 1;'));
  put(top, 'lib/idx/index.ts', lines('export const y = 1;'));
  put(top, 'ui/page.tsx', lines("import { View } from '../lib/view';"));
  put(top, 'ui/idx.ts', lines("export * from '../lib/idx';"));
  // F-28: a query on the specifier
  put(top, 'lib/q.mjs', lines('export const q = 1;'));
  put(top, 'q-user.mjs', lines("export { q } from './lib/q.mjs?mode=test';"));
  // F-29: a module over 2 MiB is read
  put(top, 'lib/big-target.mjs', lines('export const b = 1;'));
  put(top, 'big.mjs', `/*${' '.repeat(2 * 1024 * 1024)}*/\nimport './lib/big-target.mjs';\n`);
  const before = snapshot(top);
  const plan = planFiles({ top, manifest, history: null });
  assert.deepStrictEqual(snapshot(top), before, 'planFiles wrote nothing');
  assert.deepStrictEqual(plan.deletedTests, []);
  assert.ok(plan.kept.includes('lib/owner.test.cjs'));
  assert.deepStrictEqual(plan.blocked, [
    `kept big.mjs imports lib/big-target.mjs, a harness file migrate deletes${IMPORT_FIX}`,
    `kept q-user.mjs imports lib/q.mjs, a harness file migrate deletes${IMPORT_FIX}`,
    'kept src/alias.mjs links to scripts/lib/link-core.mjs, a harness file migrate deletes: delete it or point it at a file the repository keeps, then run harness migrate again (T7)',
    `kept src/app.mjs imports scripts/lib/link-core.mjs, a harness file migrate deletes${IMPORT_FIX}`,
    `kept ui/idx.ts imports lib/idx/index.ts, a harness file migrate deletes${IMPORT_FIX}`,
    `kept ui/page.tsx imports lib/view.tsx, a harness file migrate deletes${IMPORT_FIX}`,
  ]);
  assert.deepStrictEqual(plan.unread, []);
  // a module over the read limit is never skipped silently: the report names it
  const small = planFiles({ top, manifest, history: null, moduleLimit: 1024 * 1024 });
  assert.deepStrictEqual(small.unread, ['big.mjs']);
  assert.ok(!small.blocked.some((b) => b.startsWith('kept big.mjs ')), small.blocked.join('\n'));
  const r = formatPlan({ manifest, bindings: {}, files: small });
  assert.ok(r.lines.includes('MIGRATE files DIFF big.mjs not read for imports (over 1048576 bytes): check it imports no harness file migrate deletes'), r.lines.join('\n'));
});

test('planFiles: invalid settings JSON is blocked; a manifest path outside the repository is blocked', async () => {
  const { planFiles } = await load('files-plan.mjs');
  const top = tmpDir('blocked');
  put(top, '.codex/hooks.json', '{ "hooks": ');
  put(top, 'README.md', lines('# Readme', 'Grant: merge when green'));
  const plan = planFiles({ top, manifest: { entries: [{ path: '../outside.sh', template: 'templates/x.sh' }] }, history: null });
  assert.deepStrictEqual(plan.blocked, ['invalid JSON .codex/hooks.json', 'manifest path outside the repository: ../outside.sh']);
  assert.deepStrictEqual(plan.provided, []);
  assert.deepStrictEqual(plan.ownHooks, []);
  assert.deepStrictEqual(plan.grants, [{ file: 'README.md', line: 2, text: 'Grant: merge when green', action: 'KEEP' }]);
  assert.deepStrictEqual(plan.gitignore, { file: '.gitignore', hasDaily: false });
});

test('planFiles: the upstream notes file is created when missing, kept when present, and a directory there blocks', async () => {
  const { planFiles, UPSTREAM_NOTES } = await load('files-plan.mjs');
  const { formatPlan } = await load('report.mjs');
  assert.strictEqual(UPSTREAM_NOTES, 'docs/harness/upstream-notes.md');
  const manifest = { schema: 1, skillVersion: 12, entries: [] };

  const none = tmpDir('notes-none');
  put(none, 'README.md', lines('# Readme'));
  const a = planFiles({ top: none, manifest, history: null });
  assert.deepStrictEqual(a.upstreamNotes, { file: UPSTREAM_NOTES, exists: false });
  assert.deepStrictEqual(a.blocked, []);
  assert.ok(formatPlan({ manifest, bindings: {}, files: a }).lines.includes('MIGRATE files OK create docs/harness/upstream-notes.md'));

  // present, and listed by the manifest as a copied file: kept, never deleted
  const there = tmpDir('notes-there');
  put(there, UPSTREAM_NOTES, lines('# Our notes', '- 2026-11-01 | none | x | evidence: y | cost: none | where: template'));
  const listed = { schema: 1, entries: [{ path: UPSTREAM_NOTES, kind: 'generated', template: 'templates/upstream-notes.md' }] };
  const b = planFiles({ top: there, manifest: listed, history: null });
  assert.deepStrictEqual(b.upstreamNotes, { file: UPSTREAM_NOTES, exists: true });
  assert.deepStrictEqual([b.provided, b.missing, b.kept, b.blocked], [[], [], [UPSTREAM_NOTES], []]);
  assert.ok(formatPlan({ manifest: listed, bindings: {}, files: b }).lines.includes('MIGRATE files OK upstream notes present'));

  const dir = tmpDir('notes-dir');
  fs.mkdirSync(path.join(dir, UPSTREAM_NOTES), { recursive: true });
  const c = planFiles({ top: dir, manifest, history: null });
  assert.deepStrictEqual(c.upstreamNotes, { file: UPSTREAM_NOTES, exists: true });
  assert.deepStrictEqual(c.blocked, ['docs/harness/upstream-notes.md is not a regular file']);
  const r = formatPlan({ manifest, bindings: {}, files: c });
  assert.strictEqual(r.ready, false);
  assert.strictEqual(r.lines[r.lines.length - 1], 'MIGRATE BLOCKED docs/harness/upstream-notes.md is not a regular file');
});

test('isHarnessHookCommand: the five hooks under the project .claude/hooks/ only', async () => {
  const { isHarnessHookCommand } = await load('files-plan.mjs');
  const ours = [
    'node "$CLAUDE_PROJECT_DIR/.claude/hooks/command-guard.mjs"',
    'node "$CLAUDE_PROJECT_DIR"/.claude/hooks/edit-guard.mjs',
    'node "${ZCODE_PROJECT_DIR}/.claude/hooks/session-resume.mjs"',
    "node './.claude/hooks/context-budget.mjs' --stop",
    'cd "$CLAUDE_PROJECT_DIR" && node .claude/hooks/leftover-processes.mjs',
    'node /repo/top/.claude/hooks/command-guard.mjs',
  ];
  for (const c of ours) assert.strictEqual(isHarnessHookCommand(c, '/repo/top'), true, c);
  const theirs = [
    'node "$CLAUDE_PROJECT_DIR/.claude/hooks/browser-guard.mjs"',
    '/usr/bin/python3 "$HOME/.claude/hooks/command-guard.mjs"',
    'node ~/.claude/hooks/edit-guard.mjs',
    'node vendor/.claude/hooks/command-guard.mjs',
    'node /elsewhere/.claude/hooks/command-guard.mjs',
    'node .claude/hooks/command-guard.mjs.bak',
    'npx prettier --write .',
  ];
  for (const c of theirs) assert.strictEqual(isHarnessHookCommand(c, '/repo/top'), false, c);
});

test('isHarnessHookCommand: the Codex wiring behind the repository top substitution is ours', async () => {
  // .codex/hooks.json of v12/v13 installs runs `node "$(git rev-parse --show-toplevel)/.claude/hooks/<h>.mjs"`:
  // left in place, it would run a deleted file on every Codex tool call after the migration.
  const { isHarnessHookCommand } = await load('files-plan.mjs');
  const ours = [
    'node "$(git rev-parse --show-toplevel)/.claude/hooks/command-guard.mjs"',
    'node "$(git rev-parse --show-toplevel)/.claude/hooks/edit-guard.mjs"',
    'node $(git rev-parse --show-toplevel)/.claude/hooks/session-resume.mjs',
    'node "$( git rev-parse --show-toplevel )/.claude/hooks/context-budget.mjs"',
    'node "`git rev-parse --show-toplevel`/.claude/hooks/leftover-processes.mjs"',
  ];
  for (const c of ours) assert.strictEqual(isHarnessHookCommand(c, '/repo/top'), true, c);
  const theirs = [
    'node "$(git rev-parse --show-toplevel)/.claude/hooks/edit-hooks.mjs" guard',
    'node "$(git -C "$HOME" rev-parse --show-toplevel)/.claude/hooks/command-guard.mjs"',
    'node "$(dirname "$HOME")/.claude/hooks/command-guard.mjs"',
    'node "$(echo /elsewhere)/.claude/hooks/command-guard.mjs"',
    'node "$(git rev-parse --show-toplevel)/vendor/.claude/hooks/command-guard.mjs"',
  ];
  for (const c of theirs) assert.strictEqual(isHarnessHookCommand(c, '/repo/top'), false, c);
});

test('isHarnessHookCommand: ours only when a simple command runs the hook, never when it names one as an argument (F-5)', async () => {
  const { isHarnessHookCommand } = await load('files-plan.mjs');
  assert.strictEqual(isHarnessHookCommand('node scripts/owner-audit.mjs --exclude .claude/hooks/command-guard.mjs', '/repo/top'), false);
  assert.strictEqual(isHarnessHookCommand('node scripts/owner-audit.mjs .claude/hooks/command-guard.mjs', '/repo/top'), false);
  for (const c of [
    'node "$CLAUDE_PROJECT_DIR/.claude/hooks/command-guard.mjs"',
    '"$CLAUDE_PROJECT_DIR"/.claude/hooks/session-resume.mjs',
    'node .claude/hooks/edit-guard.mjs',
  ]) assert.strictEqual(isHarnessHookCommand(c, '/repo/top'), true, c);
  assert.strictEqual(isHarnessHookCommand('node ~/.claude/hooks/command-guard.mjs', '/repo/top'), false);
});

test('isHarnessHookCommand, guardCallLines: an interpreter option value is never the file run; -e and -c carry code (F-4, F-5, F-17)', async () => {
  const { isHarnessHookCommand, guardCallLines } = await load('files-plan.mjs');
  const ours = [
    'node --require ./scripts/owner-loader.cjs .claude/hooks/session-resume.mjs',
    'node -r dotenv/config .claude/hooks/command-guard.mjs',
    'node --import ./scripts/owner-loader.mjs --title guard .claude/hooks/edit-guard.mjs',
    'node --require=./scripts/owner-loader.cjs .claude/hooks/context-budget.mjs',
    'bun run .claude/hooks/command-guard.mjs',
    'bun --preload ./scripts/owner-loader.mjs .claude/hooks/command-guard.mjs',
    'bash -c "node .claude/hooks/command-guard.mjs"',
    "sh -lc 'cd \"$CLAUDE_PROJECT_DIR\" && node .claude/hooks/leftover-processes.mjs'",
  ];
  for (const c of ours) assert.strictEqual(isHarnessHookCommand(c, '/repo/top'), true, c);
  const theirs = [
    'node --title .claude/hooks/command-guard.mjs scripts/owner-audit.mjs',
    'node -r ./.claude/hooks/command-guard.mjs scripts/owner-audit.mjs',
    'node -e ".claude/hooks/command-guard.mjs"',
    'node --eval "1" .claude/hooks/command-guard.mjs',
    'bash -c "node scripts/owner-audit.mjs" .claude/hooks/command-guard.mjs',
    'python3 -m owner_audit .claude/hooks/command-guard.mjs',
  ];
  for (const c of theirs) assert.strictEqual(isHarnessHookCommand(c, '/repo/top'), false, c);

  const calls = (text) => guardCallLines(text, ['scripts/run-counted.mjs'], '.githooks');
  assert.deepStrictEqual(calls(lines('#!/bin/sh', 'node --title scripts/run-counted.mjs scripts/owner-audit.mjs')), []);
  assert.deepStrictEqual(calls(lines('#!/bin/sh', 'node --require ./scripts/owner-loader.cjs scripts/run-counted.mjs')),
    [{ line: 2, cmd: 'node --require ./scripts/owner-loader.cjs scripts/run-counted.mjs' }]);
  assert.deepStrictEqual(calls(lines('#!/bin/sh', 'bash -c "node scripts/run-counted.mjs --kind bun -- bun test"')),
    [{ line: 2, cmd: 'bash -c "node scripts/run-counted.mjs --kind bun -- bun test"' }]);
});

test('isHarnessHookCommand, guardCallLines: an attached --eval= is code; a redirection attached to the file still runs it (F-2, F-4, F-5)', async () => {
  const { isHarnessHookCommand, guardCallLines } = await load('files-plan.mjs');
  for (const c of [
    "node --eval='console.log(\"audit\", process.argv[1])' .claude/hooks/command-guard.mjs",
    'node --print=1 .claude/hooks/command-guard.mjs',
  ]) assert.strictEqual(isHarnessHookCommand(c, '/repo/top'), false, c);
  for (const c of [
    'node .claude/hooks/command-guard.mjs>>/tmp/guard.log',
    'node .claude/hooks/command-guard.mjs 2>/dev/null',
    'node .claude/hooks/edit-guard.mjs<"$CLAUDE_PROJECT_DIR/in.json"',
  ]) assert.strictEqual(isHarnessHookCommand(c, '/repo/top'), true, c);
  const calls = (text) => guardCallLines(text, ['scripts/run-counted.mjs'], '.githooks');
  assert.deepStrictEqual(calls(lines('#!/bin/sh', "node --eval='console.log(process.argv[1])' scripts/run-counted.mjs")), []);
  assert.deepStrictEqual(calls(lines('#!/bin/sh', 'node scripts/run-counted.mjs>owner-gate.log')), [{ line: 2, cmd: 'node scripts/run-counted.mjs>owner-gate.log' }]);
  assert.deepStrictEqual(calls(lines('#!/bin/sh', 'node scripts/run-counted.mjs 2>&1>owner-gate.log')), [{ line: 2, cmd: 'node scripts/run-counted.mjs 2>&1>owner-gate.log' }]);
});

test('guardCallLines: a line counts only when the provided file is the one its simple command runs (F-4)', async () => {
  const { guardCallLines } = await load('files-plan.mjs');
  const provided = ['.githooks/harness-guard.sh', 'scripts/run-counted.mjs', 'scripts/run-gates.sh', 'scripts/x.mjs'];
  const calls = (text) => guardCallLines(text, provided, '.githooks');
  assert.deepStrictEqual(calls(lines('#!/bin/sh', 'node scripts/owner-audit.mjs --exclude scripts/run-counted.mjs')), []);
  assert.deepStrictEqual(calls(lines('#!/bin/sh', 'node scripts/x.mjs --exclude y')), [{ line: 2, cmd: 'node scripts/x.mjs --exclude y' }]);
  assert.deepStrictEqual(calls(lines(
    '#!/bin/sh',
    'sh .githooks/harness-guard.sh "$1" || exit 1',
    'bash "$ROOT/scripts/run-gates.sh"',
    '"$(dirname "$0")/harness-guard.sh" "$@"',
    'exec node ./scripts/x.mjs',
    'FOO=1 node scripts/x.mjs',
  )), [
    { line: 2, cmd: 'sh .githooks/harness-guard.sh "$1"' },
    { line: 3, cmd: 'bash "$ROOT/scripts/run-gates.sh"' },
    { line: 4, cmd: '"$(dirname "$0")/harness-guard.sh" "$@"' },
    { line: 5, cmd: 'node ./scripts/x.mjs' },
    { line: 6, cmd: 'FOO=1 node scripts/x.mjs' },
  ]);
});

test('guardCallLines: a call through the repository absolute path, as given or its realpath, counts (F-14)', async () => {
  const { guardCallLines } = await load('files-plan.mjs');
  const real = tmpDir('abs-top');
  const link = path.join(tmpDir('abs-link'), 'top');
  fs.symlinkSync(real, link);
  for (const at of [real, link]) {
    const text = lines('#!/bin/sh', `node "${at}/scripts/unit-step.mjs"`);
    assert.deepStrictEqual(guardCallLines(text, ['scripts/unit-step.mjs'], '.githooks', link), [{ line: 2, cmd: `node "${at}/scripts/unit-step.mjs"` }], at);
  }
  assert.deepStrictEqual(guardCallLines(lines(`node "/elsewhere/scripts/unit-step.mjs"`), ['scripts/unit-step.mjs'], '.githooks', link), []);
});

test('planFiles: an own hook at a stub path whose .local exists blocks (F-1)', async () => {
  const { planFiles } = await load('files-plan.mjs');
  const { formatPlan } = await load('report.mjs');
  const top = tmpDir('local-exists');
  put(top, '.githooks/pre-commit', lines('#!/bin/sh', 'echo primary-owner-lint'), 0o755);
  put(top, '.githooks/pre-commit.local', lines('#!/bin/sh', 'echo existing-owner-security-check'), 0o755);
  const manifest = { schema: 1, skillVersion: 12, entries: [] };
  const before = snapshot(top);
  const plan = planFiles({ top, manifest, history: null });
  assert.deepStrictEqual(snapshot(top), before, 'planFiles wrote nothing');
  const why = 'own hook .githooks/pre-commit and .githooks/pre-commit.local both exist: fold one into the other (the stub runs only .githooks/pre-commit.local), then run harness migrate again';
  assert.deepStrictEqual(plan.blocked, [why]);
  const r = formatPlan({ manifest, bindings: {}, files: plan });
  assert.strictEqual(r.ready, false);
  assert.strictEqual(r.lines[r.lines.length - 1], `MIGRATE BLOCKED ${why}`);
  // without the .local the same hook moves
  fs.rmSync(path.join(top, '.githooks/pre-commit.local'));
  assert.deepStrictEqual(planFiles({ top, manifest, history: null }).blocked, []);
});
