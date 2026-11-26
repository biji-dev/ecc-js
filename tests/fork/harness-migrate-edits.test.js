/**
 * Tests for harness migrate's text edits (skills/harness-bootstrap/runtime/migrate/edits.mjs): the
 * settings hook entries (N7), a project's own git hook (N8, T2), the Grant: lines (DEC-16) and the
 * .gitignore daily line. Every input is inline text; editOwnHook's sh -n check writes only under os.tmpdir().
 */

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, '..', '..');
const MIGRATE = path.join(ROOT, 'skills', 'harness-bootstrap', 'runtime', 'migrate');
const load = name => import(pathToFileURL(path.join(MIGRATE, name)).href);

const lines = (...ls) => `${ls.join('\n')}\n`;
const DATE = '2026-11-26';
const DOT = '\u00b7';

/** The hook temp dirs editOwnHook leaves under os.tmpdir(): it must remove its own. */
const hookTemps = () => fs.readdirSync(os.tmpdir()).filter(n => n.startsWith('harness-migrate-hook-')).sort();

const handler = command => ({ type: 'command', command, timeout: 10 });

// ---- editSettings --------------------------------------------------------------------------------

test('editSettings claude: ours removed (two prefixes), the owner hook and a shared group kept, key order kept', async () => {
  const { editSettings } = await load('edits.mjs');
  const owner = '/usr/bin/python3 "$CLAUDE_PROJECT_DIR/scripts/lint_hook.py"';
  const settings = {
    model: 'opus',
    hooks: {
      PreToolUse: [
        { matcher: 'Bash', hooks: [handler('node "$CLAUDE_PROJECT_DIR/.claude/hooks/command-guard.mjs"')] },
        {
          matcher: 'Edit|Write',
          hooks: [handler('node .claude/hooks/edit-guard.mjs'), handler(owner)],
        },
      ],
      Stop: [{ hooks: [handler('node "$CLAUDE_PROJECT_DIR/.claude/hooks/leftover-processes.mjs"')] }],
      PostToolUse: [{ matcher: 'Edit', hooks: [handler('npx prettier --write .')] }],
    },
    permissions: { allow: ['Bash(bun test *)'] },
  };
  const text = `${JSON.stringify(settings, null, 2)}\n`;
  const r = editSettings(text, { kind: 'claude', top: '/repo/top' });
  assert.strictEqual(r.changed, true);
  assert.deepStrictEqual(r.removed, [
    { event: 'PreToolUse', command: 'node "$CLAUDE_PROJECT_DIR/.claude/hooks/command-guard.mjs"' },
    { event: 'PreToolUse', command: 'node .claude/hooks/edit-guard.mjs' },
    { event: 'Stop', command: 'node "$CLAUDE_PROJECT_DIR/.claude/hooks/leftover-processes.mjs"' },
  ]);
  const expected = {
    model: 'opus',
    hooks: {
      PreToolUse: [{ matcher: 'Edit|Write', hooks: [handler(owner)] }],
      PostToolUse: [{ matcher: 'Edit', hooks: [handler('npx prettier --write .')] }],
    },
    permissions: { allow: ['Bash(bun test *)'] },
  };
  assert.strictEqual(r.text, `${JSON.stringify(expected, null, 2)}\n`);
  assert.deepStrictEqual(Object.keys(JSON.parse(r.text)), ['model', 'hooks', 'permissions']);
});

test('editSettings claude: every entry ours leaves hooks as {}; no final newline stays none', async () => {
  const { editSettings } = await load('edits.mjs');
  const text = JSON.stringify({ hooks: { SessionStart: [{ hooks: [handler('node ./.claude/hooks/session-resume.mjs')] }] }, env: {} }, null, 2);
  const r = editSettings(text, { kind: 'claude', top: null });
  assert.strictEqual(r.text, JSON.stringify({ hooks: {}, env: {} }, null, 2));
});

test('editSettings zcode: hooks.events edited, enabled and the other events kept', async () => {
  const { editSettings } = await load('edits.mjs');
  const text = lines(
    '{',
    '  "$comment": "ZCode project hooks.",',
    '  "hooks": {',
    '    "enabled": true,',
    '    "events": {',
    '      "SessionStart": [',
    '        { "matcher": "startup", "hooks": [ { "type": "command", "command": "node \\"${ZCODE_PROJECT_DIR}/.claude/hooks/session-resume.mjs\\"", "timeout": 10 } ] }',
    '      ],',
    '      "PreToolUse": [',
    '        { "matcher": "Bash", "hooks": [ { "type": "command", "command": "node \\"${ZCODE_PROJECT_DIR}/.claude/hooks/command-guard.mjs\\"" } ] },',
    '        { "matcher": "Bash", "hooks": [ { "type": "command", "command": "bash ~/.zcode/own.sh" } ] }',
    '      ]',
    '    }',
    '  }',
    '}',
  );
  const r = editSettings(text, { kind: 'zcode', top: '/repo/top' });
  assert.deepStrictEqual(r.removed, [
    { event: 'SessionStart', command: 'node "${ZCODE_PROJECT_DIR}/.claude/hooks/session-resume.mjs"' },
    { event: 'PreToolUse', command: 'node "${ZCODE_PROJECT_DIR}/.claude/hooks/command-guard.mjs"' },
  ]);
  assert.deepStrictEqual(JSON.parse(r.text), {
    $comment: 'ZCode project hooks.',
    hooks: {
      enabled: true,
      events: { PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'bash ~/.zcode/own.sh' }] }] },
    },
  });
  assert.ok(r.text.endsWith('}\n'));
  // the same text read as Claude settings has no event arrays directly under hooks: nothing to remove
  assert.strictEqual(editSettings(text, { kind: 'claude' }).changed, false);
});

test('editSettings codex: hooks.<Event>[].hooks[] like Claude Code', async () => {
  const { editSettings } = await load('edits.mjs');
  const text = `${JSON.stringify({
    hooks: {
      PreToolUse: [{ matcher: 'shell', hooks: [handler('node "$CODEX_PROJECT_DIR/.claude/hooks/command-guard.mjs"')] }],
      UserPromptSubmit: [{ hooks: [handler('node /repo/top/.claude/hooks/context-budget.mjs'), handler('node "$HOME/.claude/hooks/context-budget.mjs"')] }],
    },
  }, null, 2)}\n`;
  const r = editSettings(text, { kind: 'codex', top: '/repo/top' });
  assert.deepStrictEqual(r.removed, [
    { event: 'PreToolUse', command: 'node "$CODEX_PROJECT_DIR/.claude/hooks/command-guard.mjs"' },
    { event: 'UserPromptSubmit', command: 'node /repo/top/.claude/hooks/context-budget.mjs' },
  ]);
  assert.strictEqual(r.text, `${JSON.stringify({
    hooks: { UserPromptSubmit: [{ hooks: [handler('node "$HOME/.claude/hooks/context-budget.mjs"')] }] },
  }, null, 2)}\n`);
});

test('editSettings: a 4-space file keeps 4 spaces', async () => {
  const { editSettings } = await load('edits.mjs');
  const text = `${JSON.stringify({
    hooks: { Stop: [{ hooks: [handler('node .claude/hooks/leftover-processes.mjs'), handler('say done')] }] },
  }, null, 4)}\n`;
  const r = editSettings(text, { kind: 'claude' });
  assert.strictEqual(r.text, `${JSON.stringify({ hooks: { Stop: [{ hooks: [handler('say done')] }] } }, null, 4)}\n`);
  assert.match(r.text, /^\{\n {4}"hooks"/);
});

test('editSettings: no entry of ours gives the same text object back', async () => {
  const { editSettings } = await load('edits.mjs');
  // a String object: the identity check fails if the function builds any new string
  const text = new String(lines('{', '  "hooks": { "Stop": [ { "hooks": [ { "type": "command", "command": "say done" } ] } ] }', '}')); // eslint-disable-line no-new-wrappers
  const r = editSettings(text, { kind: 'claude' });
  assert.strictEqual(r.text, text);
  assert.strictEqual(r.changed, false);
  assert.deepStrictEqual(r.removed, []);
  const plain = '{"permissions":{}}';
  assert.strictEqual(editSettings(plain, { kind: 'codex' }).text, plain);
});

test('editSettings: a command that names a harness hook as an argument is the owner\'s and stays (F-5)', async () => {
  const { editSettings } = await load('edits.mjs');
  const audit = 'node scripts/owner-audit.mjs --exclude .claude/hooks/command-guard.mjs';
  const text = `${JSON.stringify({
    hooks: { PostToolUse: [{ hooks: [handler(audit), handler('node "$CLAUDE_PROJECT_DIR/.claude/hooks/edit-guard.mjs"')] }] },
  }, null, 2)}\n`;
  const r = editSettings(text, { kind: 'claude', top: '/repo/top' });
  assert.deepStrictEqual(r.removed, [{ event: 'PostToolUse', command: 'node "$CLAUDE_PROJECT_DIR/.claude/hooks/edit-guard.mjs"' }]);
  assert.strictEqual(r.text, `${JSON.stringify({ hooks: { PostToolUse: [{ hooks: [handler(audit)] }] } }, null, 2)}\n`);
});

test('editSettings: invalid JSON throws with a clear message', async () => {
  const { editSettings } = await load('edits.mjs');
  assert.throws(() => editSettings('{ "hooks": ', { kind: 'claude' }), /invalid JSON in the claude settings file/);
  assert.throws(() => editSettings('{}', { kind: 'cursor' }), /unknown kind/);
});

// ---- editOwnHook ---------------------------------------------------------------------------------

test('editOwnHook: a full-suite command becomes true, the header follows the shebang, sh -n passes', async () => {
  const { editOwnHook } = await load('edits.mjs');
  const before = hookTemps();
  const text = lines('#!/bin/sh', 'set -e', 'bun test --bail 2>&1 || exit 1', 'bun run lint');
  const r = editOwnHook(text, { fullSuite: [{ line: 3, cmd: 'bun test --bail' }], guardCalls: [], date: DATE });
  assert.deepStrictEqual(r, {
    text: lines(
      '#!/bin/sh',
      `# harness migrate (T2) ${DATE}: line 3 was: bun test --bail`,
      'set -e',
      'true 2>&1 || exit 1',
      'bun run lint',
    ),
    changed: true,
    replaced: [{ line: 3, was: 'bun test --bail' }],
    ok: true,
    why: null,
  });
  assert.deepStrictEqual(hookTemps(), before, 'the temp file is removed');
});

test('editOwnHook: a guard call and a full-suite line; only the command, never an echo of it', async () => {
  const { editOwnHook } = await load('edits.mjs');
  const text = lines(
    '# no shebang',
    '.githooks/harness-guard.sh "$@" || exit 1',
    'echo bun test; bun test',
    'pnpm test && npm test',
  );
  const r = editOwnHook(text, {
    fullSuite: [{ line: 3, cmd: 'bun test' }, { line: 4, cmd: 'npm test' }],
    guardCalls: [{ line: 2, cmd: '.githooks/harness-guard.sh "$@"' }],
    date: DATE,
  });
  assert.strictEqual(r.ok, true, r.why);
  assert.strictEqual(r.text, lines(
    `# harness migrate ${DATE}: the stub runs the guard; line 2 was: .githooks/harness-guard.sh "$@"`,
    `# harness migrate (T2) ${DATE}: line 3 was: bun test`,
    `# harness migrate (T2) ${DATE}: line 4 was: npm test`,
    '# no shebang',
    'true || exit 1',
    'echo bun test; true',
    'pnpm test && true',
  ));
  assert.deepStrictEqual(r.replaced, [
    { line: 2, was: '.githooks/harness-guard.sh "$@"' },
    { line: 3, was: 'bun test' },
    { line: 4, was: 'npm test' },
  ]);
});

test('editOwnHook: a bash shebang is checked with bash -n', async () => {
  const { editOwnHook } = await load('edits.mjs');
  const text = lines('#!/usr/bin/env bash', 'arr=(a b)', 'if [[ -n ${arr[0]} ]]; then', '  bun test --bail 2>&1 | tail -20', 'fi');
  const r = editOwnHook(text, { fullSuite: [{ line: 4, cmd: 'bun test --bail 2>&1' }], date: DATE });
  assert.strictEqual(r.ok, true, r.why);
  assert.strictEqual(r.text, lines(
    '#!/usr/bin/env bash',
    `# harness migrate (T2) ${DATE}: line 4 was: bun test --bail 2>&1`,
    'arr=(a b)',
    'if [[ -n ${arr[0]} ]]; then',
    '  true | tail -20',
    'fi',
  ));
  // a bash hook that fails the check names bash
  const bad = editOwnHook(lines('#!/bin/bash', "bun test 'open", "'", 'echo ok'), { fullSuite: [{ line: 2, cmd: "bun test 'open" }], date: DATE });
  assert.strictEqual(bad.ok, false);
  assert.match(bad.why, /^bash -n failed: /);
});

test('editOwnHook: a line that drifted since the plan changes nothing', async () => {
  const { editOwnHook } = await load('edits.mjs');
  const text = lines('#!/bin/sh', 'npm run check', '.githooks/harness-guard.sh || exit 1');
  const r = editOwnHook(text, {
    fullSuite: [{ line: 2, cmd: 'bun test --bail' }],
    guardCalls: [{ line: 3, cmd: '.githooks/harness-guard.sh' }],
    date: DATE,
  });
  assert.deepStrictEqual(r, { text, changed: false, replaced: [], ok: false, why: 'line 2 changed since the plan' });
  const gone = editOwnHook(text, { fullSuite: [{ line: 9, cmd: 'bun test' }], date: DATE });
  assert.strictEqual(gone.why, 'line 9 changed since the plan');
});

test('editOwnHook: a result that fails sh -n leaves the text unchanged', async () => {
  const { editOwnHook } = await load('edits.mjs');
  const before = hookTemps();
  // the closing quote of `'open` is on the next line; with the command gone that quote opens a string never closed
  const text = lines('#!/bin/sh', "bun test 'open", "'", 'echo ok');
  const r = editOwnHook(text, { fullSuite: [{ line: 2, cmd: "bun test 'open" }], date: DATE });
  assert.strictEqual(r.ok, false);
  assert.strictEqual(r.changed, false);
  assert.strictEqual(r.text, text);
  assert.deepStrictEqual(r.replaced, []);
  assert.match(r.why, /^sh -n failed: \S/);
  assert.deepStrictEqual(hookTemps(), before, 'the temp file is removed');
});

test('editOwnHook (DEC-39, DEC-41): under husky the documented guard line becomes the stub call; any other shape fails; empty text is a new hook', async () => {
  const { editOwnHook } = await load('edits.mjs');
  const stubCall = '.githooks/pre-commit "$@"';
  const text = lines('#!/usr/bin/env sh', '# lint first', 'sh .githooks/harness-guard.sh "$@" || exit 1', 'bun test', 'npx lint-staged');
  const r = editOwnHook(text, {
    fullSuite: [{ line: 4, cmd: 'bun test' }],
    guardCalls: [{ line: 3, cmd: 'sh .githooks/harness-guard.sh "$@"' }],
    stubCall,
    date: DATE,
  });
  assert.strictEqual(r.ok, true, r.why);
  assert.strictEqual(r.text, lines(
    '#!/usr/bin/env sh',
    `# harness migrate ${DATE}: husky runs the stub; line 3 was: sh .githooks/harness-guard.sh "$@"`,
    `# harness migrate (T2) ${DATE}: line 4 was: bun test`,
    '# lint first',
    '.githooks/pre-commit "$@" || exit 1',
    'true',
    'npx lint-staged',
  ));
  assert.deepStrictEqual(r.replaced, [{ line: 3, was: 'sh .githooks/harness-guard.sh "$@"' }, { line: 4, was: 'bun test' }]);
  // the exec form stays exec; the form without "$@" passes the hook's arguments on too
  const ex = editOwnHook(lines('exec sh .githooks/harness-guard.sh "$@"'), {
    guardCalls: [{ line: 1, cmd: 'sh .githooks/harness-guard.sh "$@"' }], stubCall: '.githooks/reference-transaction "$@"', date: DATE,
  });
  assert.strictEqual(ex.text, lines(`# harness migrate ${DATE}: husky runs the stub; line 1 was: sh .githooks/harness-guard.sh "$@"`, 'exec .githooks/reference-transaction "$@"'));
  const bare = editOwnHook(lines('sh .githooks/harness-guard.sh || exit 1'), {
    guardCalls: [{ line: 1, cmd: 'sh .githooks/harness-guard.sh' }], stubCall: '.githooks/pre-merge-commit "$@"', date: DATE,
  });
  assert.strictEqual(bare.text, lines(`# harness migrate ${DATE}: husky runs the stub; line 1 was: sh .githooks/harness-guard.sh`, '.githooks/pre-merge-commit "$@" || exit 1'));
  // any other shape is never edited: a second harness call, a guard call inside a compound command, no guard line
  const guard = { line: 1, cmd: 'sh .githooks/harness-guard.sh "$@"' };
  for (const [t, calls] of [
    [lines('sh .githooks/harness-guard.sh "$@" || exit 1', 'exec sh .githooks/harness-guard.sh check'), [guard, { line: 2, cmd: 'sh .githooks/harness-guard.sh check' }]],
    [lines('if true; then sh .githooks/harness-guard.sh "$@"; fi'), [guard]],
    [lines('#!/usr/bin/env sh', 'bun test', 'echo done'), []],
  ]) {
    const x = editOwnHook(t, { guardCalls: calls, stubCall, date: DATE });
    assert.deepStrictEqual([x.ok, x.changed, x.text, x.replaced], [false, false, t, []], t);
    assert.match(x.why, /^not the one documented guard line/, t);
  }
  // a new hook
  const fresh = editOwnHook('', { stubCall: '.githooks/pre-push "$@"', date: DATE });
  assert.deepStrictEqual([fresh.ok, fresh.changed, fresh.text], [true, true, lines(`# harness migrate ${DATE}: husky runs the harness stub`, '.githooks/pre-push "$@" || exit 1')]);
});

test('editOwnHook: no items is no change', async () => {
  const { editOwnHook } = await load('edits.mjs');
  const text = lines('#!/bin/sh', 'exit 0');
  assert.deepStrictEqual(editOwnHook(text, { fullSuite: [], guardCalls: [], date: DATE }), {
    text, changed: false, replaced: [], ok: true, why: null,
  });
});

// ---- rewriteGrants -------------------------------------------------------------------------------

async function grants() {
  const { loadHistory, grantsPresentIn, normalizeGrant } = await load('history.mjs');
  const { V14_GRANT } = await load('files-plan.mjs');
  const standing = grantsPresentIn(loadHistory(), 10, 13);
  assert.strictEqual(standing.length, 1, 'one v10-v13 standing default in history.json');
  return { v12: standing[0].replace(/ \. /g, ` ${DOT} `), V14_GRANT, normalizeGrant };
}

test('rewriteGrants: the v12 default bare, in backticks with a period and after a list marker', async () => {
  const { rewriteGrants } = await load('edits.mjs');
  const { v12, V14_GRANT, normalizeGrant } = await grants();
  const text = lines('# Merge', v12, `\`${v12}\`.`, `- ${v12}`, `  - \`${v12}\``, 'Push deploys: no');
  const planned = [2, 3, 4, 5].map(line => ({ line, text: text.split('\n')[line - 1] }));
  const r = rewriteGrants(text, { lines: planned });
  assert.deepStrictEqual(r.skipped, []);
  assert.deepStrictEqual(r.rewritten, [2, 3, 4, 5]);
  assert.strictEqual(r.changed, true);
  assert.strictEqual(r.text, lines('# Merge', V14_GRANT, `\`${V14_GRANT}\`.`, `- ${V14_GRANT}`, `  - \`${V14_GRANT}\``, 'Push deploys: no'));
  const out = r.text.split('\n');
  for (const n of [2, 3]) assert.strictEqual(normalizeGrant(out[n - 1]), normalizeGrant(V14_GRANT));
  assert.strictEqual(normalizeGrant(V14_GRANT), `Grant: merge when green . push after merge . recommendation on reversible cards . Gate 1 on its recommendation`);
});

test('rewriteGrants: a line that drifted is skipped; nothing to rewrite gives the same text', async () => {
  const { rewriteGrants } = await load('edits.mjs');
  const { v12, V14_GRANT } = await grants();
  const text = lines(v12, `Grant: merge when green ${DOT} push after merge`, v12);
  const r = rewriteGrants(text, {
    lines: [
      { line: 1, text: v12 },
      { line: 2, text: v12 },
      { line: 7, text: v12 },
    ],
  });
  assert.deepStrictEqual(r.rewritten, [1]);
  assert.deepStrictEqual(r.skipped, [
    { line: 2, why: 'changed since the plan' },
    { line: 7, why: 'changed since the plan' },
  ]);
  assert.strictEqual(r.text, lines(V14_GRANT, `Grant: merge when green ${DOT} push after merge`, v12));

  const none = rewriteGrants(text, { lines: [{ line: 2, text: v12 }] });
  assert.strictEqual(none.text, text);
  assert.strictEqual(none.changed, false);
  // a line whose result does not normalize to the v14 grant (a quote marker before it): skipped, never written
  const quoted = lines(`> ${v12}`);
  const odd = rewriteGrants(quoted, { lines: [{ line: 1, text: `> ${v12}` }] });
  assert.strictEqual(odd.text, quoted);
  assert.deepStrictEqual(odd.rewritten, []);
  assert.deepStrictEqual(odd.skipped, [{ line: 1, why: 'the rewritten line does not normalize to the v14 grant' }]);
});

// ---- addGitignore --------------------------------------------------------------------------------

test('addGitignore: present, present as /..., absent with and without a final newline', async () => {
  const { addGitignore } = await load('edits.mjs');
  const present = lines('node_modules/', '.agents/harness/daily/');
  assert.deepStrictEqual(addGitignore(present), { text: present, changed: false });
  const rooted = lines('/.agents/harness/daily', 'dist/');
  assert.deepStrictEqual(addGitignore(rooted), { text: rooted, changed: false });
  assert.deepStrictEqual(addGitignore(lines('node_modules/')), { text: lines('node_modules/', '.agents/harness/daily/'), changed: true });
  assert.deepStrictEqual(addGitignore('node_modules/'), { text: lines('node_modules/', '.agents/harness/daily/'), changed: true });
  assert.deepStrictEqual(addGitignore(''), { text: lines('.agents/harness/daily/'), changed: true });
  assert.deepStrictEqual(addGitignore(lines('# .agents/harness/daily/ is ignored below?')), {
    text: lines('# .agents/harness/daily/ is ignored below?', '.agents/harness/daily/'), changed: true,
  });
});
