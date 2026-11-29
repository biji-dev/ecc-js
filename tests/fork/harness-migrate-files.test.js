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
// HOME and HARNESS_HOME are temp: a hook a fixture runs never reaches the real shim, and `~` reads this HOME
process.env.HOME = fs.realpathSync(fs.mkdtempSync(path.join(TMP, 'harness-migrate-files-guard-')));
delete process.env.HARNESS_HOME;

const made = [process.env.HOME];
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
const IMPORT_FIX = ': copy it to scripts/lib/<name>.mjs, a path the manifest does not list, and point the import there, or delete the import, then run harness migrate again (T7)';
const MENTION_FIX = 'rewrite it on the runtime (harness gates / harness run <x>; a CI job needs the runtime installed, or runs the product commands itself) or delete it';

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
    mentions: [],
    husky: null,
    blocked: [],
  });
});

test('planFiles (DEC-38, DEC-41): a kept file that imports a copy migrate deletes: a listed test goes with it when the import is certain, any other blocks', async () => {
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
  // listed tests of a deleted copy: by import and through another such test; an extensionless require is not
  // certain (DEC-41): it blocks
  put(top, 'scripts/lib/run-counted-project.test.mjs', lines("import { x } from './run-counted-core.mjs';"));
  put(top, 'scripts/lib/retro-project.test.mjs', lines("const { y } = require('./retro-core');"));
  put(top, 'scripts/lib/helper.test.mjs', lines("import './run-counted-project.test.mjs';"));
  // a listed test of nothing deleted stays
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
    { path: 'scripts/lib/run-counted-project.test.mjs', copy: 'scripts/lib/run-counted-core.mjs' },
  ]);
  assert.deepStrictEqual(plan.blocked, [
    `kept scripts/codex-run.mjs imports scripts/lib/retro-core.mjs, a harness file migrate deletes${IMPORT_FIX}`,
    `kept scripts/lib/cli-args.test.mjs imports scripts/lib/run-counted-core.mjs, a harness file migrate deletes${IMPORT_FIX}`,
    `kept scripts/lib/retro-project.test.mjs imports './retro-core', which may resolve to scripts/lib/retro-core.mjs, a harness file migrate deletes${IMPORT_FIX}`,
    `kept src/app.ts imports '../scripts/lib/run-counted-core', which may resolve to scripts/lib/run-counted-core.mjs, a harness file migrate deletes${IMPORT_FIX}`,
  ]);
  for (const d of plan.deletedTests) assert.ok(!plan.kept.includes(d.path), d.path);
  assert.ok(plan.kept.includes('scripts/lib/gate-floors.test.mjs'));
  assert.ok(plan.kept.includes('dist/bundle.js'));
  // O (DEC-84): no listed test here has a template; the two deleted with their copy are harness self-tests (T7)
  assert.deepStrictEqual(plan.selfTests, ['scripts/lib/helper.test.mjs', 'scripts/lib/run-counted-project.test.mjs']);
  const r = formatPlan({ manifest, bindings: {}, files: plan });
  assert.ok(r.lines.includes(`MIGRATE files OK delete 4 keep ${plan.kept.length}`), r.lines.join('\n'));
  const dels = r.lines.filter((l) => l.startsWith('MIGRATE files DELETE '));
  assert.deepStrictEqual(dels, [
    'MIGRATE files DELETE scripts/lib/helper.test.mjs (tests a deleted copy scripts/lib/run-counted-project.test.mjs)',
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
  assert.deepStrictEqual(plan.blocked, [`core.hooksPath is hooks, not .githooks or husky's .husky/_: move its hooks to .githooks, set core.hooksPath to ${path.join(top, '.githooks')}, then run harness migrate again`]);
});

test('planFiles (DEC-81): a package.json script that sets core.hooksPath from --show-toplevel without the main-worktree test blocks, naming the common-dir form', async () => {
  const { planFiles, COMMON_FORM, MAIN_GUARD } = await load('files-plan.mjs');
  const top = tmpDir('pkg-hp');
  git(top, ['init', '-q', '-b', 'main']);
  const guard = '[ "$(git rev-parse --path-format=absolute --git-dir 2>/dev/null)" = "$(git rev-parse --path-format=absolute --git-common-dir 2>/dev/null)" ] || exit 0';
  put(top, 'package.json', `${JSON.stringify({ scripts: {
    prepare: 'git config core.hooksPath "$(git rev-parse --show-toplevel)/.githooks" || true',
    postinstall: 'husky && git config core.hooksPath "$(git rev-parse --show-toplevel)/.husky/_" && echo done',
    guarded: `${guard}; husky && git config core.hooksPath "$(git rev-parse --show-toplevel)/.husky/_"`,
    common: `git config core.hooksPath "${'$(cd "$(git rev-parse --git-common-dir)/.." && pwd -P)'}/.githooks" || true`,
    dirname: 'git config core.hooksPath "$(dirname "$(git rev-parse --path-format=absolute --git-common-dir)")/.githooks"',
    other: 'git rev-parse --show-toplevel',
  } }, null, 2)}\n`);
  const why = (name, dir) => `package.json script ${name} sets core.hooksPath from git rev-parse --show-toplevel, so run in a linked worktree it points every checkout's hooks at that worktree, and once the worktree is gone git runs no hook at all: write git config core.hooksPath "${COMMON_FORM}/${dir}", or begin the script with ${MAIN_GUARD}, then run harness migrate again`;
  const manifest = { schema: 1, entries: [] };
  assert.deepStrictEqual(planFiles({ top, manifest, history: null }).blocked, [why('postinstall', '.husky/_'), why('prepare', '.githooks')]);
  assert.strictEqual(COMMON_FORM, '$(cd "$(git rev-parse --git-common-dir)/.." && pwd -P)');
  // no scripts, or a package.json that does not parse (another check names that): no block of this kind
  put(top, 'package.json', '{ "name": "x" }\n');
  assert.deepStrictEqual(planFiles({ top, manifest, history: null }).blocked, []);
  put(top, 'package.json', '{ not json');
  assert.ok(!planFiles({ top, manifest, history: null }).blocked.some((b) => b.startsWith('package.json script')));
  // B-2: with the git dir kept outside the checkout the common-dir form names that dir's parent, so only the guard is offered
  const sep = tmpDir('pkg-hp-sep');
  git(sep, ['init', '-q', '-b', 'main', '--separate-git-dir', path.join(tmpDir('pkg-hp-sep-git'), 'repo.git')]);
  put(sep, 'package.json', `${JSON.stringify({ scripts: { prepare: 'git config core.hooksPath "$(git rev-parse --show-toplevel)/.githooks"' } }, null, 2)}\n`);
  assert.deepStrictEqual(planFiles({ top: sep, manifest, history: null }).blocked, [
    `package.json script prepare sets core.hooksPath from git rev-parse --show-toplevel, so run in a linked worktree it points every checkout's hooks at that worktree, and once the worktree is gone git runs no hook at all: begin the script with ${MAIN_GUARD}, then run harness migrate again`,
  ]);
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
  const hooks = path.join(top, '.githooks');
  const out = path.join(tmpDir('hp-out'), 'hooks');
  git(top, ['config', 'core.hooksPath', out]);
  assert.deepStrictEqual(planFiles({ top, manifest, history: null }).blocked, [
    `core.hooksPath is outside the repository and names no directory: ${out}: git runs no hook at all, so nothing is guarded: set core.hooksPath to ${hooks}, then run harness migrate again`,
  ]);
  fs.mkdirSync(out);
  assert.deepStrictEqual(planFiles({ top, manifest, history: null }).blocked, [
    `core.hooksPath is outside the repository: ${out}: copy the hooks this repository needs into ${hooks} and set core.hooksPath to ${hooks}, then run harness migrate again`,
  ]);
});

test('planFiles (DEC-39): a ~/ core.hooksPath at the own .githooks is no block and stays as written', async () => {
  const { planFiles } = await load('files-plan.mjs');
  const top = path.join(process.env.HOME, 'shop');
  fs.mkdirSync(top);
  git(top, ['init', '-q', '-b', 'main']);
  put(top, '.githooks/pre-commit', lines('#!/bin/sh', 'echo own'), 0o755);
  const manifest = { schema: 1, entries: [] };
  for (const v of ['~/shop/.githooks', '~/shop/.githooks/']) {
    git(top, ['config', 'core.hooksPath', v]);
    const plan = planFiles({ top, manifest, history: null });
    assert.deepStrictEqual([plan.hooksPath, plan.blocked], [v, []], v);
  }
  git(top, ['config', 'core.hooksPath', '~/hooks']);
  assert.deepStrictEqual(planFiles({ top, manifest, history: null }).blocked.length, 1, 'a ~/ path outside the repository blocks');
});

test('tildePath (DEC-41, F-38): ~ and ~/ are HOME, ~<user> is that user\'s home as git reads it, an unknown user is null', async () => {
  const { tildePath, hooksPathKind } = await load('files-plan.mjs');
  const me = os.userInfo();
  assert.strictEqual(tildePath('~'), process.env.HOME);
  assert.strictEqual(tildePath('~/x/.githooks'), path.join(process.env.HOME, 'x/.githooks'));
  assert.strictEqual(tildePath(`~${me.username}`), me.homedir);
  assert.strictEqual(tildePath(`~${me.username}/x`), path.join(me.homedir, 'x'));
  for (const v of ['~no-such-user-zz9/x', '~a b/x', '~$(id)/x', '~;x']) assert.strictEqual(tildePath(v), null, v);
  assert.strictEqual(tildePath('/abs/x'), '/abs/x');
  assert.strictEqual(tildePath('rel/x'), 'rel/x');
  // resolved before the outside test: a ~<user> path outside the repository names the value as written
  const top = tmpDir('tilde-user');
  const v = `~${me.username}`, hooks = path.join(top, '.githooks');
  assert.deepStrictEqual(hooksPathKind(top, v).why, `core.hooksPath is outside the repository: ${v}: copy the hooks this repository needs into ${hooks} and set core.hooksPath to ${hooks}, then run harness migrate again`);
  assert.strictEqual(hooksPathKind(top, '~no-such-user-zz9/hooks').kind, 'outside');
});

test('tildePath (12j): a ~<name> that is not a plain user name (bash reads ~0 and ~-0 as the cwd) is null, and no form runs a command', async () => {
  const { tildePath } = await load('files-plan.mjs');
  const dir = tmpDir('tilde-name');
  const was = process.cwd();
  process.chdir(dir);
  try {
    for (const v of ['~0/x', '~-0/x', '~1/x', '~-/x', '~-x/x', '~.x/x']) assert.strictEqual(tildePath(v), null, v);
    for (const v of ['~x$(touch pwned)/hooks', '~x`touch pwned`/hooks', '~x;touch pwned', '~x|touch pwned']) assert.strictEqual(tildePath(v), null, v);
  } finally {
    process.chdir(was);
  }
  assert.deepStrictEqual(fs.readdirSync(dir), [], 'a tilde path ran a command');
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
  // DEC-81: a fix text names the main checkout's .githooks, never the worktree's: the config is shared
  const { hooksPathKind, mainHooksPath } = await load('files-plan.mjs');
  assert.deepStrictEqual([mainHooksPath(wt), mainHooksPath(top)], [path.join(top, '.githooks'), path.join(top, '.githooks')]);
  assert.ok(hooksPathKind(wt, 'hooks').why.endsWith(`set core.hooksPath to ${path.join(top, '.githooks')}, then run harness migrate again`), hooksPathKind(wt, 'hooks').why);
  // the main checkout itself: its absolute own .githooks is no block
  assert.deepStrictEqual(planFiles({ top, manifest: { schema: 1, entries: [] }, history: null }).blocked, []);
});

/** A husky checkout: .husky/_ with its runner and a wrapper per name in `wrapped`, the hook files, and core.hooksPath at .husky/_. */
function huskyTop(tag, wrapped, files) {
  const top = tmpDir(tag);
  git(top, ['init', '-q', '-b', 'main']);
  git(top, ['config', 'core.hooksPath', path.join(top, '.husky/_')]);
  put(top, '.husky/_/h', lines('#!/usr/bin/env sh', 'sh -e "$s" "$@"'), 0o755);
  put(top, '.husky/_/.gitignore', lines('*'));
  for (const n of wrapped) put(top, `.husky/_/${n}`, lines('#!/usr/bin/env sh', '. "$(dirname "$0")/h"'), 0o755);
  put(top, '.githooks/harness-guard.sh', lines('#!/bin/sh', 'exit 0'), 0o755);
  for (const [rel, text] of Object.entries(files)) put(top, rel, text);
  return top;
}
const GUARD_ENTRY = { path: '.githooks/harness-guard.sh', kind: 'generated', template: 'templates/harness-guard.sh' };
const huskyHook = (name, stubPath, guardCalls, stubCall, create, replacesCopy = false) => ({
  name, path: `.husky/${name}`, stubPath, movesTo: null, fullSuite: [], guardCalls, husky: true, stubCall, create, replacesCopy,
});
const ONE_LINE = (p, n, cmd) => `${p} calls the harness outside the one line migrate rewrites (line ${n}: ${cmd}): make \`sh .githooks/harness-guard.sh "$@" || exit 1\` its first command and its only harness call, then run harness migrate again`;

test('planFiles (DEC-39, DEC-41): husky keeps core.hooksPath; the documented guard line becomes the stub call; a stub hook it does not wrap is reported', async () => {
  const { planFiles } = await load('files-plan.mjs');
  const { formatPlan } = await load('report.mjs');
  const top = huskyTop('husky', ['pre-commit', 'pre-merge-commit', 'pre-push', 'post-merge'], {
    '.husky/pre-commit': lines('# the guard first', 'sh .githooks/harness-guard.sh "$@" || exit 1', 'npx lint-staged'),
    '.husky/pre-merge-commit': lines('sh .githooks/harness-guard.sh || exit 1'),
    '.husky/reference-transaction': lines('exec sh .githooks/harness-guard.sh "$@"'),
    '.husky/post-merge': lines('echo merged'),
  });
  const manifest = { schema: 1, entries: [GUARD_ENTRY] };
  const before = snapshot(top);
  const plan = planFiles({ top, manifest, history: null });
  assert.deepStrictEqual(snapshot(top), before, 'planFiles wrote nothing');
  assert.deepStrictEqual(plan.blocked, []);
  assert.deepStrictEqual(plan.husky, { dir: '.husky', notRun: ['reference-transaction'] });
  assert.deepStrictEqual(plan.ownHooks, [
    huskyHook('post-merge', false, [], null, false),
    huskyHook('pre-commit', true, [{ line: 2, cmd: 'sh .githooks/harness-guard.sh "$@"' }], '.githooks/pre-commit "$@"', false),
    huskyHook('pre-merge-commit', true, [{ line: 1, cmd: 'sh .githooks/harness-guard.sh' }], '.githooks/pre-merge-commit "$@"', false),
    huskyHook('pre-push', true, [], '.githooks/pre-push "$@"', true),
    // husky does not run it, but its guard line goes: the stub call is ready for the day a wrapper runs it
    huskyHook('reference-transaction', true, [{ line: 1, cmd: 'sh .githooks/harness-guard.sh "$@"' }], '.githooks/reference-transaction "$@"', false),
  ]);
  const r = formatPlan({ manifest, bindings: {}, files: plan });
  assert.strictEqual(r.ready, true, r.lines.join('\n'));
  for (const l of [
    'MIGRATE hooks OK post-merge stays at .husky/post-merge',
    'MIGRATE hooks OK pre-commit stays at .husky/pre-commit, runs .githooks/pre-commit',
    'MIGRATE hooks OK pre-merge-commit stays at .husky/pre-merge-commit, runs .githooks/pre-merge-commit',
    'MIGRATE hooks OK pre-push creates .husky/pre-push, runs .githooks/pre-push',
    'MIGRATE hooks OK reference-transaction stays at .husky/reference-transaction, runs .githooks/reference-transaction',
    'MIGRATE husky DIFF reference-transaction not run by husky (pre-existing)',
  ]) assert.ok(r.lines.includes(l), `${l}\n${r.lines.join('\n')}`);
  // a hook whose first command calls its stub already needs nothing (F-31: also through sh, and when the stub path is a harness copy now)
  for (const ready of ['.githooks/pre-push "$@" || exit 1', 'exec ./.githooks/pre-push "$@"', 'sh .githooks/pre-push "$@" || exit 1']) {
    put(top, '.husky/pre-push', lines('# ready', ready, 'echo pushed'));
    assert.deepStrictEqual(planFiles({ top, manifest, history: null }).ownHooks.find((x) => x.name === 'pre-push'), huskyHook('pre-push', true, [], null, false), ready);
  }
  put(top, '.githooks/pre-push', lines('#!/bin/sh', 'exit 0'), 0o755);
  const copy = planFiles({ top, manifest: { schema: 1, entries: [GUARD_ENTRY, { ...GUARD_ENTRY, path: '.githooks/pre-push' }] }, history: null });
  assert.deepStrictEqual([copy.blocked, copy.ownHooks.find((x) => x.name === 'pre-push')], [[], huskyHook('pre-push', true, [], null, false)]);
  // husky's .husky/_ without its runner is no husky: another hooks dir, blocked
  fs.rmSync(path.join(top, '.husky/_/h'));
  assert.deepStrictEqual(planFiles({ top, manifest, history: null }).blocked, [
    `core.hooksPath is ${path.join(top, '.husky/_')}, not .githooks or husky's .husky/_: move its hooks to .githooks, set core.hooksPath to ${path.join(top, '.githooks')}, then run harness migrate again`,
  ]);
});

test('planFiles (DEC-41): under husky any other shape blocks, naming the fix (F-32, F-34)', async () => {
  const { planFiles } = await load('files-plan.mjs');
  const top = huskyTop('husky-shapes', ['pre-commit', 'pre-merge-commit', 'pre-push', 'reference-transaction', 'post-merge'], {});
  put(top, '.husky/pre-commit', lines('if [ -f .githooks/harness-guard.sh ]; then sh .githooks/harness-guard.sh "$@"; fi'));
  put(top, '.husky/pre-merge-commit', lines('cd packages/app', `sh ${top}/.githooks/harness-guard.sh "$@" || exit 1`));
  put(top, '.husky/reference-transaction', lines('echo start', 'sh .githooks/harness-guard.sh "$@" || exit 1'));
  put(top, '.husky/pre-push', lines('npm test'));
  put(top, '.husky/post-merge', lines('sh .githooks/harness-guard.sh || true'));
  const plan = planFiles({ top, manifest: { schema: 1, entries: [GUARD_ENTRY] }, history: null });
  assert.deepStrictEqual(plan.blocked, [
    '.husky/post-merge runs the harness at line 1 (sh .githooks/harness-guard.sh), but post-merge has no harness stub: remove that call, then run harness migrate again',
    ONE_LINE('.husky/pre-commit', 1, 'sh .githooks/harness-guard.sh "$@"'),
    ONE_LINE('.husky/pre-merge-commit', 2, `sh ${top}/.githooks/harness-guard.sh "$@"`),
    ONE_LINE('.husky/reference-transaction', 2, 'sh .githooks/harness-guard.sh "$@"'),
    'husky runs .husky/pre-push, which does not call the harness: add `.githooks/pre-push "$@" || exit 1` as its first command, then run harness migrate again',
  ].sort());
  // the documented line followed by a second harness call, and a bare stub call without || exit 1, block too
  put(top, '.husky/pre-commit', lines('sh .githooks/harness-guard.sh || exit 1', 'sh .githooks/harness-guard.sh check'));
  put(top, '.husky/pre-push', lines('.githooks/pre-push "$@"'));
  const two = planFiles({ top, manifest: { schema: 1, entries: [GUARD_ENTRY] }, history: null });
  assert.ok(two.blocked.includes(ONE_LINE('.husky/pre-commit', 2, 'sh .githooks/harness-guard.sh check')), two.blocked.join('\n'));
  assert.ok(two.blocked.includes(ONE_LINE('.husky/pre-push', 1, '.githooks/pre-push "$@"')), two.blocked.join('\n'));
});

test('planFiles (DEC-41): a harness copy at a husky stub path is replaced by the stub call, never edited; another husky copy is deleted (F-33)', async () => {
  const { planFiles } = await load('files-plan.mjs');
  const { formatPlan } = await load('report.mjs');
  const copyText = lines('#!/bin/sh', '# harness-bootstrap commit guard (generated).', 'exec sh .githooks/harness-guard.sh "$@"');
  const top = huskyTop('husky-copy', ['pre-commit', 'reference-transaction', 'post-merge'], {
    '.husky/pre-commit': lines('sh .githooks/harness-guard.sh "$@" || exit 1'),
    '.husky/reference-transaction': copyText,
    '.husky/post-merge': copyText,
  });
  const manifest = { schema: 1, entries: [GUARD_ENTRY, { ...GUARD_ENTRY, path: '.husky/reference-transaction' }, { ...GUARD_ENTRY, path: '.husky/post-merge' }] };
  const plan = planFiles({ top, manifest, history: null });
  assert.deepStrictEqual(plan.blocked, []);
  assert.deepStrictEqual(plan.provided, ['.githooks/harness-guard.sh', '.husky/post-merge', '.husky/reference-transaction']);
  assert.deepStrictEqual(plan.ownHooks, [
    huskyHook('pre-commit', true, [{ line: 1, cmd: 'sh .githooks/harness-guard.sh "$@"' }], '.githooks/pre-commit "$@"', false),
    huskyHook('reference-transaction', true, [], '.githooks/reference-transaction "$@"', true, true),
  ]);
  const r = formatPlan({ manifest, bindings: {}, files: plan });
  assert.strictEqual(r.ready, true, r.lines.join('\n'));
  for (const l of [
    `MIGRATE files OK delete 2 keep ${plan.kept.length}`,
    'MIGRATE hooks OK reference-transaction replaces .husky/reference-transaction (a harness copy), runs .githooks/reference-transaction',
  ]) assert.ok(r.lines.includes(l), `${l}\n${r.lines.join('\n')}`);
});

test('planFiles (DEC-38 round 1, DEC-41): an import resolved with certainty, else every file it may reach; a module over the read limit blocks (F-25..F-29)', async () => {
  const { planFiles } = await load('files-plan.mjs');
  const { formatPlan } = await load('report.mjs');
  const top = tmpDir('resolve');
  git(top, ['init', '-q', '-b', 'main']);
  const gen = (p) => ({ path: p, kind: 'generated', template: `templates/${p}` });
  const manifest = {
    schema: 1,
    entries: [
      gen('lib/core.mjs'), { path: 'lib/owner.test.cjs', kind: 'reviewed' }, gen('scripts/lib/link-core.mjs'),
      gen('lib/view.tsx'), gen('lib/idx/index.ts'), gen('lib/q.mjs'), gen('lib/big-target.mjs'), gen('lib/pkg.mjs'),
    ],
  };
  // F-25: require('./core') may reach the kept core.js or the deleted core.mjs: not certain, so it blocks
  put(top, 'lib/core.mjs', lines('export const x = 1;'));
  put(top, 'lib/core.js', lines('exports.x = 2;'));
  put(top, 'lib/owner.test.cjs', lines("module.exports = require('./core');"));
  // a directory with a package.json main beside a deleted copy of the same name
  put(top, 'lib/pkg.mjs', lines('export const p = 1;'));
  put(top, 'lib/pkg/package.json', { main: 'impl.js' });
  put(top, 'lib/pkg/impl.js', lines('exports.p = 2;'));
  put(top, 'pkg-user.cjs', lines("module.exports = require('./lib/pkg');"));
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
  // an import that can reach only kept files is no block
  put(top, 'lib/kept-only.js', lines('exports.k = 1;'));
  put(top, 'ok.mjs', lines("import './lib/kept-only';"));
  // F-29: a module over 2 MiB is read
  put(top, 'lib/big-target.mjs', lines('export const b = 1;'));
  put(top, 'big.mjs', `/*${' '.repeat(2 * 1024 * 1024)}*/\nimport './lib/big-target.mjs';\n`);
  const before = snapshot(top);
  const plan = planFiles({ top, manifest, history: null });
  assert.deepStrictEqual(snapshot(top), before, 'planFiles wrote nothing');
  assert.deepStrictEqual(plan.deletedTests, []);
  assert.ok(plan.kept.includes('lib/owner.test.cjs'));
  const may = (f, spec, p) => `kept ${f} imports '${spec}', which may resolve to ${p}, a harness file migrate deletes${IMPORT_FIX}`;
  assert.deepStrictEqual(plan.blocked, [
    `kept big.mjs imports lib/big-target.mjs, a harness file migrate deletes${IMPORT_FIX}`,
    may('lib/owner.test.cjs', './core', 'lib/core.mjs'),
    may('pkg-user.cjs', './lib/pkg', 'lib/pkg.mjs'),
    may('q-user.mjs', './lib/q.mjs?mode=test', 'lib/q.mjs'),
    'kept src/alias.mjs links to scripts/lib/link-core.mjs, a harness file migrate deletes: delete it or point it at a file the repository keeps, then run harness migrate again (T7)',
    may('src/app.mjs', './alias.mjs', 'scripts/lib/link-core.mjs'),
    may('ui/idx.ts', '../lib/idx', 'lib/idx/index.ts'),
    may('ui/page.tsx', '../lib/view', 'lib/view.tsx'),
  ]);
  assert.deepStrictEqual(plan.unread, []);
  // a module over the read limit blocks: what it imports is unknown
  const small = planFiles({ top, manifest, history: null, moduleLimit: 1024 * 1024 });
  assert.deepStrictEqual(small.unread, ['big.mjs']);
  const over = 'kept big.mjs is over 1048576 bytes, more than migrate reads for imports: move it out of the repository or stop tracking it, then run harness migrate again (T7)';
  assert.ok(small.blocked.includes(over), small.blocked.join('\n'));
  assert.ok(!small.blocked.some((b) => b.startsWith('kept big.mjs imports')), small.blocked.join('\n'));
  const r = formatPlan({ manifest, bindings: {}, files: small });
  assert.strictEqual(r.ready, false);
  assert.ok(!r.lines.some((l) => l.includes('not read for imports')), r.lines.join('\n'));
  // with nothing migrate deletes, it could reach no deleted copy: no block
  const none = planFiles({ top, manifest: { schema: 1, entries: [] }, history: null, moduleLimit: 1024 * 1024 });
  assert.ok(!none.blocked.includes(over), none.blocked.join('\n'));
});

test('planFiles (DEC-41 round 3): a percent or backslash escape, a comment, a template literal, require.resolve and import.meta.resolve are read (F-42, F-43)', async () => {
  const { planFiles } = await load('files-plan.mjs');
  const top = tmpDir('resolve-r3');
  git(top, ['init', '-q', '-b', 'main']);
  const gen = (p) => ({ path: p, kind: 'generated', template: `templates/${p}` });
  const manifest = { schema: 1, entries: ['scripts/lib/unit step-core.mjs', 'scripts/lib/core.mjs', 'scripts/lib/core.cjs', 'scripts/lib/dyn-a.mjs'].map(gen) };
  for (const e of manifest.entries) put(top, e.path, lines('export const x = 1;'));
  put(top, 'percent.mjs', lines("import { x } from './scripts/lib/unit%20step-core.mjs';"));
  put(top, 'escape.mjs', lines("export { x } from './scripts/lib/\\u0063ore.mjs';"));
  put(top, 'template.mjs', lines('export const x = (await import(`./scripts/lib/core.mjs`)).x;'));
  put(top, 'comment.mjs', lines("export const x = (await import(/* webpackChunkName: 'h' */ './scripts/lib/core.mjs')).x;"));
  put(top, 'line-comment.mjs', lines('export const x = (await import(', '  // the harness core', "  './scripts/lib/core.mjs')).x;"));
  put(top, 'resolve.cjs', lines("module.exports = require(require.resolve('./scripts/lib/core.cjs'));"));
  put(top, 'meta.mjs', lines("export const u = import.meta.resolve('./scripts/lib/core.mjs');"));
  put(top, 'dynamic.mjs', lines('export const load = (n) => import(`./scripts/lib/dyn-${n}.mjs`);'));
  // a path next to the module that a test spawns or reads
  put(top, 'spawn.test.mjs', lines("const script = fileURLToPath(new URL('./scripts/lib/core.mjs', import.meta.url));"));
  // a template whose static part reaches no deleted file is no block, nor a computed path in new URL
  put(top, 'src/kept-a.mjs', lines('export const k = 1;'));
  put(top, 'src/dyn-ok.mjs', lines('export const load = (n) => import(`./kept-${n}.mjs`);'));
  put(top, 'read-all.test.mjs', lines('export const read = (file) => readFileSync(fileURLToPath(new URL(`./${file}`, import.meta.url)));'));
  // F-44: a new URL on another base is a computed path too, never an import hit next to the module; K, a text
  // check, still blocks on its quoted path (fails closed)
  put(top, 'other-base.test.mjs', lines("const helper = new URL('./scripts/lib/core.mjs', new URL('../src/', import.meta.url));"));
  const plan = planFiles({ top, manifest, history: null });
  const certain = (f, p) => `kept ${f} imports ${p}, a harness file migrate deletes${IMPORT_FIX}`;
  const may = (f, spec, p) => `kept ${f} imports '${spec}', which may resolve to ${p}, a harness file migrate deletes${IMPORT_FIX}`;
  assert.deepStrictEqual(plan.blocked, [
    certain('comment.mjs', 'scripts/lib/core.mjs'),
    may('dynamic.mjs', './scripts/lib/dyn-${n}.mjs', 'scripts/lib/dyn-a.mjs'),
    may('escape.mjs', './scripts/lib/\\u0063ore.mjs', 'scripts/lib/core.mjs'),
    certain('line-comment.mjs', 'scripts/lib/core.mjs'),
    certain('meta.mjs', 'scripts/lib/core.mjs'),
    `kept other-base.test.mjs:1 runs or reads scripts/lib/core.mjs, a harness file migrate deletes: ${MENTION_FIX}`,
    may('percent.mjs', './scripts/lib/unit%20step-core.mjs', 'scripts/lib/unit step-core.mjs'),
    certain('resolve.cjs', 'scripts/lib/core.cjs'),
    certain('spawn.test.mjs', 'scripts/lib/core.mjs'),
    certain('template.mjs', 'scripts/lib/core.mjs'),
  ]);
  assert.deepStrictEqual(plan.deletedTests, []);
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

// ---- K (DEC-84): a kept file that names a deleted copy by its path; O (DEC-84): which listed tests are self-tests


test('planFiles K (DEC-84): a kept file that runs or reads a deleted copy by path blocks; a doc, a lint config or a bare base name is a checklist item', async () => {
  const { planFiles } = await load('files-plan.mjs');
  const { checklist } = await load('checklist.mjs');
  const SKILL = path.join(ROOT, 'skills', 'harness-bootstrap');
  const top = tmpDir('mentions');
  git(top, ['init', '-q', '-b', 'main']);
  const manifest = {
    schema: 1,
    skillVersion: 13,
    entries: [
      { path: 'scripts/run-counted.mjs', kind: 'generated', template: 'templates/scripts/run-counted.mjs' },
      { path: 'scripts/lib/run-counted-core.mjs', kind: 'generated', template: 'templates/scripts/lib/run-counted-core.mjs' },
      { path: 'scripts/run-gates.sh', kind: 'generated', template: 'templates/run-gates.sh' },
    ],
  };
  put(top, '.agents/harness-manifest.json', manifest);
  put(top, 'scripts/run-counted.mjs', lines('export {};'));
  put(top, 'scripts/lib/run-counted-core.mjs', lines('export const x = 1;'));
  put(top, 'scripts/run-gates.sh', lines('#!/bin/sh', 'exit 0'), 0o755);
  // blocks: a CI job, a package script, a Makefile, a string path, a spawn argument array, path.join segments
  put(top, '.github/workflows/ci.yml', lines(
    'jobs:',
    '  test:',
    '    steps:',
    '      # scripts/run-gates.sh runs on the developer machine',
    '      - run: node scripts/run-counted.mjs --kind node --min 3 -- node --test',
    '      - run: bash "$GITHUB_WORKSPACE"/scripts/run-gates.sh',
  ));
  put(top, 'package.json', { name: 'qzx', scripts: { gates: 'bash ./scripts/run-gates.sh' } });
  put(top, 'Makefile', lines('gates:', '\tbash scripts/run-gates.sh'));
  put(top, 'tests/paths.test.ts', lines("const core = 'scripts/lib/run-counted-core.mjs';", '// scripts/run-counted.mjs is the old runner'));
  put(top, 'tests/spawn.test.js', lines("spawnSync('node', ['scripts/run-counted.mjs', '--kind', 'node']);"));
  put(top, 'tests/join.test.js', lines(
    "const a = path.join(ROOT, 'scripts', 'lib', 'run-counted-core.mjs');",
    "fs.accessSync(path.join(ROOT, 'scripts', 'run-counted.mjs'));",
    "const name = 'run-counted.mjs'; // a bare base name, where the path already blocks: no mention",
  ));
  put(top, 'tests/name.test.js', lines("const name = 'run-counted.mjs';"));
  // checklist items: a doc, a lint config
  put(top, 'README.md', lines('# qzx', '', 'Run scripts/run-gates.sh before a push.'));
  put(top, 'eslint.config.js', lines("export default [{ ignores: ['scripts/run-counted.mjs'] }];"));
  // nothing: another file with the same name, a longer name, a comment line
  put(top, 'tools/backup.sh', lines('cp scripts/run-gates.sh.bak /tmp/qzx', 'ls my-scripts/run-gates.sh', '# scripts/run-counted.mjs'));
  git(top, ['add', '-A']);
  const plan = planFiles({ top, manifest, history: null, runtimeDir: SKILL });
  const k = plan.blocked.filter((b) => b.includes(' runs or reads '));
  assert.deepStrictEqual(k, [
    `kept .github/workflows/ci.yml:5 runs or reads scripts/run-counted.mjs, a harness file migrate deletes: ${MENTION_FIX}`,
    `kept .github/workflows/ci.yml:6 runs or reads scripts/run-gates.sh, a harness file migrate deletes: ${MENTION_FIX}`,
    `kept Makefile:2 runs or reads scripts/run-gates.sh, a harness file migrate deletes: ${MENTION_FIX}`,
    `kept package.json:4 runs or reads scripts/run-gates.sh, a harness file migrate deletes: ${MENTION_FIX}`,
    `kept tests/join.test.js:1 runs or reads scripts/lib/run-counted-core.mjs, a harness file migrate deletes: ${MENTION_FIX}`,
    `kept tests/join.test.js:2 runs or reads scripts/run-counted.mjs, a harness file migrate deletes: ${MENTION_FIX}`,
    `kept tests/paths.test.ts:1 runs or reads scripts/lib/run-counted-core.mjs, a harness file migrate deletes: ${MENTION_FIX}`,
    `kept tests/spawn.test.js:1 runs or reads scripts/run-counted.mjs, a harness file migrate deletes: ${MENTION_FIX}`,
  ]);
  assert.deepStrictEqual(plan.mentions, [
    { file: 'README.md', lines: [3], paths: ['scripts/run-gates.sh'] },
    { file: 'eslint.config.js', lines: [1], paths: ['scripts/run-counted.mjs'] },
    { file: 'tests/name.test.js', lines: [1], paths: ['scripts/run-counted.mjs'] },
  ]);
  const ls = checklist({ plan: { bindings: {}, files: plan }, top, snapshotDir: '/snap', runtimeDir: SKILL });
  assert.ok(ls.includes('MIGRATE checklist README.md:3 names scripts/run-gates.sh, a harness file migrate deleted: point it at the runtime (harness gates, harness run <x>) or drop it'), ls.join('\n'));
  // the same files with nothing deleted: nothing blocks, nothing is named
  const none = planFiles({ top, manifest: { schema: 1, entries: [] }, history: null, runtimeDir: SKILL });
  assert.deepStrictEqual([none.blocked, none.mentions], [[], []]);
});

test('planFiles K (js.19): a kept file naming a stub path (.githooks/pre-commit) is no block, since the apply writes the v14 stub there', async () => {
  const { planFiles } = await load('files-plan.mjs');
  const SKILL = path.join(ROOT, 'skills', 'harness-bootstrap');
  const top = tmpDir('stub-mention');
  git(top, ['init', '-q', '-b', 'main']);
  const manifest = {
    schema: 1,
    skillVersion: 13,
    entries: [
      { path: '.githooks/pre-commit', kind: 'generated', template: 'templates/harness-guard.sh' },
      { path: 'scripts/run-gates.sh', kind: 'generated', template: 'templates/run-gates.sh' },
    ],
  };
  put(top, '.agents/harness-manifest.json', manifest);
  put(top, '.githooks/pre-commit', lines('#!/bin/sh', '# harness-bootstrap commit guard (generated 2026-11-08).', 'exit 0'), 0o755);
  put(top, 'scripts/run-gates.sh', lines('#!/bin/sh', 'exit 0'), 0o755);
  put(top, 'Makefile', lines('hooks:', '\tsh .githooks/pre-commit', 'gates:', '\tbash scripts/run-gates.sh'));
  git(top, ['add', '-A']);
  const plan = planFiles({ top, manifest, history: null, runtimeDir: SKILL });
  assert.deepStrictEqual(plan.blocked.filter((b) => b.includes(' runs or reads ')), [
    `kept Makefile:4 runs or reads scripts/run-gates.sh, a harness file migrate deletes: ${MENTION_FIX}`,
  ]);
});

test('planFiles O (DEC-84): a self-test is a listed test with a template the runtime holds; a reviewed test stays a product gate', async () => {
  const { planFiles, planGates } = await load('files-plan.mjs');
  const SKILL = path.join(ROOT, 'skills', 'harness-bootstrap');
  const top = tmpDir('self-tests');
  git(top, ['init', '-q', '-b', 'main']);
  const manifest = {
    schema: 1,
    skillVersion: 13,
    entries: [
      { path: 'scripts/lib/admission-core.test.mjs', kind: 'generated', template: 'templates/scripts/lib/admission-core.test.mjs' },
      { path: 'scripts/lib/retired.test.mjs', kind: 'generated', template: 'templates/scripts/lib/qzx-retired.test.mjs' },
      { path: 'scripts/lib/project.test.mjs', kind: 'reviewed' },
    ],
  };
  put(top, '.agents/harness-manifest.json', manifest);
  for (const p of ['scripts/lib/admission-core.test.mjs', 'scripts/lib/retired.test.mjs', 'scripts/lib/project.test.mjs']) put(top, p, lines("import { test } from 'node:test';"));
  git(top, ['add', '-A']);
  const plan = planFiles({ top, manifest, history: null, runtimeDir: SKILL });
  assert.deepStrictEqual(plan.selfTests, ['scripts/lib/admission-core.test.mjs']);
  assert.ok(plan.kept.includes('scripts/lib/project.test.mjs'));
  const gates = [
    { name: 'self', mode: 'full', cmd: 'node --test scripts/lib/admission-core.test.mjs' },
    { name: 'product', mode: 'full', cmd: 'node --test scripts/lib/project.test.mjs' },
  ];
  const g = planGates(gates, plan.provided, SKILL, top, plan.selfTests, plan.deletedTests.map((d) => d.path));
  assert.deepStrictEqual(g.drops, [{ gate: 'self', part: null, files: 1, tests: null }]);
  assert.deepStrictEqual([g.gates, g.blocked, g.fails], [[gates[1]], [], []]);
  // a glob over both blocks with the move-the-product-files text
  const glob = planGates([{ name: 'glob', mode: 'full', cmd: 'node --test scripts/lib/*.test.mjs' }], plan.provided, SKILL, top, plan.selfTests, []);
  assert.strictEqual(glob.blocked.length, 1, glob.blocked.join('\n'));
  assert.match(glob.blocked[0], /^gate glob runs harness self-tests and test files the manifest does not list through one glob scripts\/lib\/\*\.test\.mjs \(.*scripts\/lib\/project\.test\.mjs.*\): move those to a product gate/);
});

test('O on an installed runtime: the install copies no test file, and template-tests.json names each one held', async () => {
  const { planFiles, planGates } = await load('files-plan.mjs');
  const { planBindings } = await load('bindings-plan.mjs');
  const { holder, templateTests } = await load('held.mjs');
  const copy = await import(pathToFileURL(path.join(ROOT, 'skills', 'harness-bootstrap', 'runtime', 'install', 'copy.mjs')).href);
  const SKILL = path.join(ROOT, 'skills', 'harness-bootstrap');
  // the list is the skill's templates/ test files in byte order, and the install copies none of them
  const want = [];
  const walk = (abs, rel) => {
    for (const d of fs.readdirSync(abs, { withFileTypes: true })) {
      const r = `${rel}/${d.name}`;
      if (d.isDirectory()) walk(path.join(abs, d.name), r);
      else if (d.name.includes('.test.')) want.push(r);
    }
  };
  walk(path.join(SKILL, 'templates'), 'templates');
  want.sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  assert.ok(want.includes('templates/scripts/lib/admission-core.test.mjs'));
  assert.deepStrictEqual([...templateTests(SKILL)], want, 'runtime/migrate/template-tests.json must list the skill\'s templates/ test files');
  const listed = new Set(copy.listRuntimeFiles(SKILL));
  assert.ok(listed.has('runtime/migrate/template-tests.json'));
  for (const t of want) assert.ok(!listed.has(t), `the install copies ${t}`);

  const home = tmpDir('held-home');
  const { dir } = copy.copyRuntime({ skillDir: SKILL, agentsDir: path.join(ROOT, 'agents'), harnessHome: home, now: new Date('2026-11-28T00:00:00Z') });
  assert.strictEqual(fs.existsSync(path.join(dir, 'templates', 'scripts', 'lib', 'admission-core.test.mjs')), false);
  const holds = holder(dir);
  assert.deepStrictEqual(
    ['templates/scripts/lib/admission-core.test.mjs', 'templates/scripts/lib/admission-core.mjs', 'templates/scripts/lib/qzx-retired.test.mjs', 'templates/scripts/lib/qzx-retired.mjs'].map(holds),
    [true, true, false, false],
  );

  const top = tmpDir('held-top');
  git(top, ['init', '-q', '-b', 'main']);
  const manifest = {
    schema: 1,
    skillVersion: 13,
    entries: [
      { path: 'scripts/lib/admission-core.test.mjs', kind: 'generated', template: 'templates/scripts/lib/admission-core.test.mjs' },
      { path: 'scripts/lib/retired.test.mjs', kind: 'generated', template: 'templates/scripts/lib/qzx-retired.test.mjs' },
    ],
  };
  put(top, '.agents/harness-manifest.json', manifest);
  for (const p of ['scripts/lib/admission-core.test.mjs', 'scripts/lib/retired.test.mjs']) put(top, p, lines("import { test } from 'node:test';"));
  git(top, ['add', '-A']);
  const plan = planFiles({ top, manifest, history: null, runtimeDir: dir });
  assert.deepStrictEqual(plan.selfTests, ['scripts/lib/admission-core.test.mjs']);
  const g = planGates([{ name: 'self', mode: 'full', cmd: 'node --test scripts/lib/admission-core.test.mjs' }], plan.provided, dir, top, plan.selfTests, plan.deletedTests.map((d) => d.path));
  assert.deepStrictEqual([g.drops, g.blocked, g.fails], [[{ gate: 'self', part: null, files: 1, tests: null }], [], []]);
  // the bindings plan calls the held test file kept by the runtime, the other one retired
  const b = planBindings({ top, manifest, history: null, runtimeDir: dir, host: 'mac', project: 'shop' });
  assert.deepStrictEqual(b.retired.map((r) => r.path), ['scripts/lib/retired.test.mjs']);
});

test('planFiles K, S (DEC-85): a relative path is read against its file; a reviewed kept file is read; an import names the fix for a CLI or a library', async () => {
  const { planFiles } = await load('files-plan.mjs');
  const SKILL = path.join(ROOT, 'skills', 'harness-bootstrap');
  const top = tmpDir('mentions-85');
  git(top, ['init', '-q', '-b', 'main']);
  const manifest = {
    schema: 1,
    skillVersion: 13,
    entries: [
      { path: 'scripts/run-counted.mjs', kind: 'generated', template: 'templates/scripts/run-counted.mjs' },
      { path: 'scripts/lib/admission-core.mjs', kind: 'generated', template: 'templates/scripts/lib/admission-core.mjs' },
      { path: 'scripts/lib/admission.mjs', kind: 'generated', template: 'templates/scripts/lib/admission.mjs' },
      { path: 'scripts/run-gates.sh', kind: 'generated', template: 'templates/run-gates.sh' },
      { path: 'scripts/lib/run-gates.test.mjs', kind: 'reviewed' },
      { path: 'tools/rules.sh', block: 'rules', kind: 'reviewed' },
    ],
  };
  put(top, '.agents/harness-manifest.json', manifest);
  put(top, 'scripts/run-counted.mjs', lines('export {};'));
  put(top, 'scripts/lib/admission-core.mjs', lines('export const x = 1;'));
  put(top, 'scripts/lib/admission.mjs', lines('export {};'));
  put(top, 'scripts/run-gates.sh', lines('#!/bin/sh', 'exit 0'), 0o755);
  // a spawn from another directory; a read through its own directory (only the file's directory reaches it)
  put(top, 'app/scripts/x.mjs', lines("spawnSync(process.execPath, ['../scripts/run-counted.mjs', '--kind', 'node']);"));
  put(top, 'scripts/tools/y.mjs', lines("const text = fs.readFileSync(path.join(HERE, '../lib/admission-core.mjs'), 'utf8');"));
  // a test the manifest lists as reviewed reads a copy by path and copies the runner
  put(top, 'scripts/lib/run-gates.test.mjs', lines(
    "import { test } from 'node:test';",
    "fs.accessSync(path.join(ROOT, 'scripts', 'run-counted.mjs'));",
    "fs.copyFileSync('scripts/run-gates.sh', path.join(tmp, 'run-gates.sh'));",
  ));
  // a file migrate rewrites a block of is not read
  put(top, 'tools/rules.sh', lines('bash scripts/run-gates.sh'));
  // S: a CLI copy is run (a library CLI by its harness run name); a library copy is copied under a name the manifest does not list
  put(top, 'src/adm.mjs', lines("import '../scripts/lib/admission.mjs';"));
  put(top, 'src/cli.mjs', lines("import '../scripts/run-counted.mjs';"));
  put(top, 'src/lib.mjs', lines("import { x } from '../scripts/lib/admission-core.mjs';"));
  git(top, ['add', '-A']);
  const plan = planFiles({ top, manifest, history: null, runtimeDir: SKILL });
  assert.deepStrictEqual(plan.blocked, [
    `kept app/scripts/x.mjs:1 runs or reads scripts/run-counted.mjs, a harness file migrate deletes: ${MENTION_FIX}`,
    `kept scripts/lib/run-gates.test.mjs:2 runs or reads scripts/run-counted.mjs, a harness file migrate deletes: ${MENTION_FIX}`,
    `kept scripts/lib/run-gates.test.mjs:3 runs or reads scripts/run-gates.sh, a harness file migrate deletes: ${MENTION_FIX}`,
    `kept scripts/tools/y.mjs:1 runs or reads scripts/lib/admission-core.mjs, a harness file migrate deletes: ${MENTION_FIX}`,
    'kept src/adm.mjs imports scripts/lib/admission.mjs, a harness file migrate deletes: run it as harness run admission in place of the import, or delete the import, then run harness migrate again (T7)',
    'kept src/cli.mjs imports scripts/run-counted.mjs, a harness file migrate deletes: run it as harness run run-counted in place of the import, or delete the import, then run harness migrate again (T7)',
    `kept src/lib.mjs imports scripts/lib/admission-core.mjs, a harness file migrate deletes${IMPORT_FIX}`,
  ]);
  assert.deepStrictEqual(plan.mentions, []);
});

test('planFiles K, S (DEC-85 review B-3, B-4): code after a closed block comment is read; an import of a CLI copy the runtime no longer ships gets the library fix', async () => {
  const { planFiles } = await load('files-plan.mjs');
  const SKILL = path.join(ROOT, 'skills', 'harness-bootstrap');
  const top = tmpDir('mentions-85-review');
  git(top, ['init', '-q', '-b', 'main']);
  const manifest = {
    schema: 1,
    skillVersion: 13,
    entries: [
      { path: 'scripts/run-counted.mjs', kind: 'generated', template: 'templates/scripts/run-counted.mjs' },
      { path: 'scripts/qzx-retired.mjs', kind: 'generated', template: 'templates/scripts/qzx-retired.mjs' },
    ],
  };
  put(top, '.agents/harness-manifest.json', manifest);
  put(top, 'scripts/run-counted.mjs', lines('export {};'));
  put(top, 'scripts/qzx-retired.mjs', lines('export {};'));
  put(top, 'src/run.mjs', lines(
    "/* the counted runner */ spawnSync(process.execPath, ['scripts/run-counted.mjs']);",
    '/* see scripts/run-counted.mjs for the old form */',
    ' * and scripts/run-counted.mjs in a doc comment',
  ));
  put(top, 'src/old.mjs', lines("import '../scripts/qzx-retired.mjs';"));
  git(top, ['add', '-A']);
  const plan = planFiles({ top, manifest, history: null, runtimeDir: SKILL });
  assert.deepStrictEqual(plan.blocked, [
    `kept src/old.mjs imports scripts/qzx-retired.mjs, a harness file migrate deletes${IMPORT_FIX}`,
    `kept src/run.mjs:1 runs or reads scripts/run-counted.mjs, a harness file migrate deletes: ${MENTION_FIX}`,
  ]);
});
