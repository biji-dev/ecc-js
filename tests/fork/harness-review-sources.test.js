/**
 * Tests for the harness-bootstrap iteration review's Claude Code and Codex readers (biji-dev/ecc-js):
 * runtime/review/sources/claude.mjs and codex.mjs turn synthetic transcripts and rollouts into the
 * Session records of contract K1 -- usage counted once per message, prompts by initiator, tools with
 * marks, refusals, background ends and owner waits, turns, system events, subagents, the window and
 * the roots, both Codex record styles, `.jsonl.zst` with and without zstd, and bad lines.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, '..', '..');
const REVIEW = path.join(ROOT, 'skills', 'harness-bootstrap', 'runtime', 'review');

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    console.log(`  ✓ ${name}`);
    passed += 1;
  } catch (error) {
    console.log(`  ✗ ${name}`);
    console.log(`    Error: ${error.message}`);
    failed += 1;
  }
}

const cleanup = [];
function tmp(prefix) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  cleanup.push(dir);
  return dir;
}

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const T0 = Date.parse('2026-11-20T10:00:00Z');
const usage = (input, output, cacheRead = 0) => ({ input_tokens: input, output_tokens: output, cache_read_input_tokens: cacheRead, cache_creation_input_tokens: 0 });

(async () => {
  console.log('\nharness-bootstrap review sources (Claude Code, Codex)');
  const claude = await import(pathToFileURL(path.join(REVIEW, 'sources', 'claude.mjs')).href);
  const codex = await import(pathToFileURL(path.join(REVIEW, 'sources', 'codex.mjs')).href);
  const fx = await import(pathToFileURL(path.join(REVIEW, 'fixture-transcripts.test.mjs')).href);

  const home = tmp('review-src-');
  const projects = path.join(home, 'claude', 'projects');
  const shop = path.join(home, 'Projects', 'shop');
  const MAIN_ID = 'aaaa1111-0000-4000-8000-000000000001';

  /** The main session of case 1: every kind of line the reader turns into a field. */
  function mainLines() {
    const at = (m) => T0 + m * MIN;
    return [
      fx.claudePrompt(at(0), 'build the cart page', { cwd: shop, origin: { kind: 'human' } }),
      fx.claudeAssistant(at(1), { model: 'claude-opus-5-5', id: 'msg-1', requestId: 'req-1', usage: usage(100, 10, 1000), cwd: shop, tools: [{ id: 'tu-test', name: 'Bash', input: { command: 'npm test' } }] }),
      fx.claudeAssistant(at(1), { model: 'claude-opus-5-5', id: 'msg-1', requestId: 'req-1', usage: usage(100, 50, 1000), cwd: shop, text: 'running the tests' }),
      fx.claudeToolResult(at(2), 'tu-test', 'REUSED abc 2026-11-20\nsome output\nSUMMARY 3 pass\n'),
      fx.claudeAssistant(at(3), { model: 'claude-sonnet-5-5', id: 'msg-2', requestId: 'req-2', usage: usage(200, 20), tools: [{ id: 'tu-wait', name: 'Bash', input: { command: 'until test -f done; do sleep 5; done' } }] }),
      fx.claudeToolResult(at(3), 'tu-wait', 'PreToolUse:Bash hook error: [node "x"]: BLOCKED (unbounded-wait): a background wait without a bound', { isError: true }),
      fx.claudeAssistant(at(4), { model: 'claude-sonnet-5-5', id: 'msg-3', requestId: 'req-3', usage: usage(10, 5), tools: [{ id: 'tu-bg', name: 'Bash', input: { command: 'npm run e2e', run_in_background: true } }] }),
      fx.claudeToolResult(at(4), 'tu-bg', 'Command running in background with ID: bk1. Output is being written to: /tmp/bk1.output', { toolUseResult: { backgroundTaskId: 'bk1', interrupted: false, stdout: '', stderr: '' } }),
      fx.claudeAssistant(at(5), { model: 'claude-opus-5-5', id: 'msg-4', requestId: 'req-4', usage: usage(10, 5), tools: [{ id: 'tu-ask', name: 'AskUserQuestion', input: { questions: [] } }] }),
      fx.claudeToolResult(at(9), 'tu-ask', 'User has answered your questions: "Ship?"="yes".'),
      fx.claudePrompt(at(10), '<cross-session-message from="ledger">rebased</cross-session-message>', { origin: { kind: 'peer' } }),
      fx.claudeAssistant(at(11), { model: 'claude-opus-5-5', id: 'msg-5', requestId: 'req-5', usage: usage(10, 5), tools: [{ id: 'tu-send', name: 'SendMessage', input: { to: 'ledger', message: 'ok' } }] }),
      fx.claudeToolResult(at(11), 'tu-send', 'sent'),
      fx.taskNotification(at(20), 'bk1', 'completed', { toolUseId: 'tu-bg' }),
      fx.claudeSystem(at(21), 'turn_duration', { durationMs: 30_000 }),
      fx.claudeSystem(at(22), 'compact_boundary', { compactMetadata: { trigger: 'auto', preTokens: 1000, durationMs: 5000 } }),
      fx.claudeSystem(at(23), 'stop_hook_summary', { hookInfos: [{ command: 'a', durationMs: 100 }, { command: 'b', durationMs: 200 }, { command: 'c' }] }),
      fx.claudeSystem(at(24), 'away_summary', { content: 'away' }),
      fx.claudeAssistant(at(25), { model: '<synthetic>', text: "You've hit your usage limit · resets 3pm", isApiErrorMessage: true }),
      fx.claudeAssistant(at(26), { model: '<synthetic>', text: 'API Error: 500 internal server error', isApiErrorMessage: true }),
      // a sidechain line in a main file (an older Claude Code wrote subagents there): never counted
      fx.claudeAssistant(at(27), { model: 'claude-opus-5-5', id: 'msg-side', requestId: 'req-side', usage: usage(9999, 9999), isSidechain: true, tools: [{ id: 'tu-side', name: 'Bash', input: { command: 'ls' } }] }),
      fx.claudeSystem(at(28), 'turn_duration', { durationMs: 60_000 }),
    ];
  }

  await test('a main Claude session: usage once per message, prompts by initiator, marks, refusal, background end, owner wait, turns, system events, peers', () => {
    const s = claude.parseClaudeTranscript(mainLines().map((l) => JSON.stringify(l)).join('\n'), { id: MAIN_ID, file: '/x.jsonl', host: 'mac' });
    assert.strictEqual(s.tool, 'claude');
    assert.strictEqual(s.kind, 'main');
    assert.strictEqual(s.id, MAIN_ID);
    assert.strictEqual(s.parentId, null);
    assert.strictEqual(s.host, 'mac');
    assert.strictEqual(s.cwd, shop);
    assert.strictEqual(s.startMs, T0);
    assert.strictEqual(s.endMs, T0 + 28 * MIN);
    assert.deepStrictEqual(s.usage.tokens, { input: 100 + 200 + 10 + 10 + 10, output: 50 + 20 + 5 + 5 + 5, cacheRead: 1000, cacheWrite: 0 }, 'msg-1 counted once with its larger output');
    assert.ok(s.usage.byFamily.opus > 0 && s.usage.byFamily.sonnet > 0, JSON.stringify(s.usage.byFamily));
    assert.ok(Math.abs(s.usage.usd - (s.usage.byFamily.opus + s.usage.byFamily.sonnet)) < 1e-12);
    assert.deepStrictEqual(s.prompts.map((p) => p.initiator), ['human', 'peer', 'task']);
    assert.strictEqual(s.prompts[0].text, 'build the cart page');
    assert.deepStrictEqual(s.peers, { in: 1, out: 1 });
    const tool = (id) => s.tools.find((x) => x.id === id);
    assert.deepStrictEqual(s.tools.map((x) => x.id), ['tu-test', 'tu-wait', 'tu-bg', 'tu-ask', 'tu-send'], 'the sidechain tool is skipped');
    assert.deepStrictEqual(tool('tu-test'), { id: 'tu-test', t: T0 + MIN, endMs: T0 + 2 * MIN, name: 'Bash', cmd: 'npm test', bg: false, ok: true, marks: ['REUSED abc 2026-11-20', 'SUMMARY 3 pass'], refusal: null, waitKind: null });
    assert.strictEqual(tool('tu-wait').ok, false);
    assert.deepStrictEqual(tool('tu-wait').refusal, { rule: 'unbounded-wait', reason: 'a background wait without a bound', hook: 'node "x"' });
    assert.strictEqual(tool('tu-bg').bg, true);
    assert.strictEqual(tool('tu-bg').endMs, T0 + 20 * MIN, 'the background tool ends at its completion notice');
    assert.strictEqual(tool('tu-ask').waitKind, 'ask');
    assert.strictEqual(tool('tu-ask').endMs, T0 + 9 * MIN);
    assert.strictEqual(tool('tu-send').cmd, null);
    assert.deepStrictEqual(s.turns, [{ start: T0 + 21 * MIN - 30_000, end: T0 + 21 * MIN }, { start: T0 + 28 * MIN - 60_000, end: T0 + 28 * MIN }]);
    assert.deepStrictEqual(s.system, [
      { t: T0 + 22 * MIN, subtype: 'compact', ms: 5000 },
      { t: T0 + 23 * MIN, subtype: 'stop_hook', ms: 300 },
      { t: T0 + 24 * MIN, subtype: 'away', ms: null },
      { t: T0 + 25 * MIN, subtype: 'quota', ms: null },
      { t: T0 + 26 * MIN, subtype: 'api_error', ms: null },
    ]);
    assert.deepStrictEqual(s.meters, {});
    assert.deepStrictEqual(s.unread, []);
    assert.doesNotThrow(() => JSON.parse(JSON.stringify(s)));
  });

  await test('more tool outcomes: an interrupted Bash, a denied permission, an Agent in the background, a notice that reports a failure; no turn_duration gives prompt-to-last-reply turns', () => {
    const at = (m) => T0 + m * MIN;
    const lines = [
      fx.claudePrompt(at(0), 'go', { cwd: shop, origin: { kind: 'human' } }),
      fx.claudeAssistant(at(1), { id: 'm1', requestId: 'r1', usage: usage(1, 1), tools: [{ id: 'b-int', name: 'Bash', input: { command: 'npm run dev' } }] }),
      fx.claudeToolResult(at(2), 'b-int', 'interrupted', { toolUseResult: { interrupted: true, stdout: '', stderr: '' } }),
      fx.claudeAssistant(at(3), { id: 'm2', requestId: 'r2', usage: usage(1, 1), tools: [{ id: 'e-deny', name: 'Edit', input: { file_path: '/x' } }] }),
      fx.claudeToolResult(at(4), 'e-deny', "The user doesn't want to proceed with this tool use. The tool use was rejected.", { isError: true }),
      fx.claudeAssistant(at(5), { id: 'm3', requestId: 'r3', usage: usage(1, 1), tools: [{ id: 'ag-1', name: 'Agent', input: { prompt: 'p', run_in_background: true } }] }),
      fx.claudeToolResult(at(5), 'ag-1', 'Async agent launched successfully.\nagentId: a77 (use SendMessage to continue)', { toolUseResult: { agentId: 'a77', isAsync: true, status: 'async_launched' } }),
      fx.claudeAssistant(at(6), { id: 'm4', requestId: 'r4', usage: usage(1, 1), text: 'waiting' }),
      fx.taskNotification(at(30), 'a77', 'failed'),
      fx.claudeAssistant(at(31), { id: 'm5', requestId: 'r5', usage: usage(1, 1), text: 'it failed' }),
      fx.claudeAssistant(at(32), { id: 'm6', requestId: 'r6', usage: usage(1, 1), text: 'done' }),
    ];
    const s = claude.parseClaudeTranscript(lines.map((l) => JSON.stringify(l)).join('\n'), { id: 'x' });
    const tool = (id) => s.tools.find((x) => x.id === id);
    assert.strictEqual(tool('b-int').ok, false, 'interrupted');
    assert.strictEqual(tool('e-deny').waitKind, 'permission');
    assert.strictEqual(tool('e-deny').refusal, null, 'a denial is no hook refusal');
    assert.strictEqual(tool('ag-1').bg, true);
    assert.strictEqual(tool('ag-1').endMs, at(30));
    assert.strictEqual(tool('ag-1').ok, false, 'its notice says failed');
    assert.deepStrictEqual(s.turns, [{ start: at(0), end: at(6) }, { start: at(30), end: at(32) }]);
  });

  // The projects tree shared by the claudeSessions cases.
  const subLines = [
    fx.claudePrompt(T0 + 2 * MIN, 'review the diff', { cwd: shop, isSidechain: true }),
    fx.claudeAssistant(T0 + 3 * MIN, { model: 'claude-haiku-5-5', id: 'sub-1', requestId: 'sreq-1', usage: usage(30, 7), isSidechain: true, cwd: shop }),
  ];
  fx.writeClaudeSession(projects, shop, MAIN_ID, mainLines(), { subagents: { a1b2c3: subLines } });
  const OLD_ID = 'aaaa1111-0000-4000-8000-000000000002';
  fx.writeClaudeSession(projects, shop, OLD_ID, [
    fx.claudePrompt(T0 - 3 * DAY, 'old work', { cwd: shop, origin: { kind: 'human' } }),
    fx.claudeAssistant(T0 - 3 * DAY + HOUR, { id: 'o1', requestId: 'o1', usage: usage(1, 1), cwd: shop }),
  ]);
  const LONG_ID = 'aaaa1111-0000-4000-8000-000000000003';
  fx.writeClaudeSession(projects, path.join(shop, 'web'), LONG_ID, [
    fx.claudePrompt(T0 - 2 * HOUR, 'long work', { cwd: path.join(shop, 'web'), origin: { kind: 'human' } }),
    fx.claudeAssistant(T0 - HOUR, { id: 'l1', requestId: 'l1', usage: usage(1, 1), cwd: path.join(shop, 'web') }),
    fx.claudePrompt(T0 + HOUR, 'more', { origin: { kind: 'human' } }),
    fx.claudeAssistant(T0 + 2 * HOUR, { id: 'l2', requestId: 'l2', usage: usage(1, 1) }),
  ]);
  const shopTwo = path.join(home, 'Projects', 'shop-two');
  fx.writeClaudeSession(projects, shopTwo, 'aaaa1111-0000-4000-8000-000000000004', [
    fx.claudePrompt(T0, 'other repo', { cwd: shopTwo, origin: { kind: 'human' } }),
    fx.claudeAssistant(T0 + MIN, { id: 't1', requestId: 't1', usage: usage(1, 1), cwd: shopTwo }),
  ]);
  const worktree = path.join(home, 'wt', 'shop-feature');
  const WT_ID = 'aaaa1111-0000-4000-8000-000000000005';
  fx.writeClaudeSession(projects, worktree, WT_ID, [
    fx.claudePrompt(T0, 'in a worktree', { cwd: worktree, origin: { kind: 'human' } }),
    fx.claudeAssistant(T0 + MIN, { id: 'w1', requestId: 'w1', usage: usage(1, 1), cwd: worktree }),
  ]);
  const window = { projectsDir: projects, sinceMs: T0 - DAY, untilMs: T0 + DAY, host: 'mac' };
  const ids = (r) => r.sessions.map((s) => s.id).sort();

  await test('a subagent file under the main session: kind subagent, parentId the main id, its own usage', () => {
    const r = claude.claudeSessions({ ...window, roots: [shop] });
    const sub = r.sessions.find((s) => s.kind === 'subagent');
    assert.ok(sub, 'no subagent session');
    assert.strictEqual(sub.id, 'a1b2c3');
    assert.strictEqual(sub.parentId, MAIN_ID);
    assert.strictEqual(sub.host, 'mac');
    assert.ok(sub.file.endsWith(path.join(MAIN_ID, 'subagents', 'agent-a1b2c3.jsonl')));
    assert.deepStrictEqual(Object.keys(sub.usage.byFamily), ['haiku']);
    assert.deepStrictEqual(sub.usage.tokens, { input: 30, output: 7, cacheRead: 0, cacheWrite: 0 });
    assert.deepStrictEqual(sub.prompts.map((p) => p.initiator), ['other']);
    const main = r.sessions.find((s) => s.id === MAIN_ID);
    assert.ok(!('haiku' in main.usage.byFamily), 'the subagent\'s usage is not the main session\'s');
    assert.deepStrictEqual(r.unread, []);
  });

  await test('window: a session that ended before sinceMs is left out; one that overlaps it comes back whole', () => {
    const r = claude.claudeSessions({ ...window, roots: [shop] });
    assert.deepStrictEqual(ids(r), [MAIN_ID, LONG_ID, 'a1b2c3'].sort());
    const long = claude.claudeSessions({ ...window, sinceMs: T0, roots: [shop] }).sessions.find((s) => s.id === LONG_ID);
    assert.ok(long, 'the overlapping session is missing');
    assert.strictEqual(long.startMs, T0 - 2 * HOUR, 'not clipped to the window');
    assert.strictEqual(long.prompts.length, 2);
    assert.strictEqual(long.cwd, path.join(shop, 'web'));
    assert.deepStrictEqual(ids(claude.claudeSessions({ ...window, untilMs: T0 - 2 * HOUR, roots: [shop] })), [], 'untilMs is exclusive');
  });

  await test('roots: a prefix-sharing sibling is not the repository; a worktree counts only when it is in roots', () => {
    assert.ok(!ids(claude.claudeSessions({ ...window, roots: [shop] })).includes('aaaa1111-0000-4000-8000-000000000004'), 'shop-two taken for shop');
    assert.ok(!ids(claude.claudeSessions({ ...window, roots: [shop] })).includes(WT_ID));
    assert.ok(ids(claude.claudeSessions({ ...window, roots: [shop, worktree] })).includes(WT_ID));
    const missing = claude.claudeSessions({ ...window, projectsDir: path.join(home, 'nowhere'), roots: [shop] });
    assert.deepStrictEqual(missing, { sessions: [], unread: [] });
  });

  await test('a forked transcript: lines it copied from an earlier one (same uuids) count once, in the earlier file', () => {
    const forked = path.join(home, 'Projects', 'forked');
    const at = (m) => T0 + m * MIN;
    const withUuid = (line, uuid) => ({ ...line, uuid });
    const aLines = [
      withUuid(fx.claudePrompt(at(0), 'first ask', { cwd: forked, origin: { kind: 'human' } }), 'u-a1'),
      withUuid(fx.claudeAssistant(at(1), { id: 'fa-1', requestId: 'fr-1', usage: usage(1000, 100), cwd: forked, tools: [{ id: 'fa-tool', name: 'Bash', input: { command: 'ls' } }] }), 'u-a2'),
      withUuid(fx.claudeToolResult(at(2), 'fa-tool', 'listed'), 'u-a3'),
      withUuid(fx.claudeAssistant(at(3), { id: 'fa-2', requestId: 'fr-2', usage: usage(50, 5), cwd: forked }), 'u-a4'),
    ];
    const bOwn = [
      withUuid(fx.claudePrompt(at(30), 'second ask', { cwd: forked, origin: { kind: 'human' } }), 'u-b1'),
      withUuid(fx.claudeAssistant(at(31), { id: 'fb-1', requestId: 'fb-1', usage: usage(200, 20), cwd: forked }), 'u-b2'),
      fx.claudeAssistant(at(32), { id: 'fb-2', requestId: 'fb-2', usage: usage(7, 3), cwd: forked }), // no uuid: always read
    ];
    const A_ID = 'cccc1111-0000-4000-8000-000000000001';
    const B_ID = 'cccc1111-0000-4000-8000-000000000002';
    fx.writeClaudeSession(projects, forked, A_ID, aLines);
    fx.writeClaudeSession(projects, forked, B_ID, [...aLines.slice(0, 3), ...bOwn]);
    const text = (lines) => lines.map((l) => JSON.stringify(l)).join('\n');
    const aAlone = claude.parseClaudeTranscript(text(aLines), { id: A_ID });
    const bOwnAlone = claude.parseClaudeTranscript(text(bOwn), { id: B_ID });

    const r = claude.claudeSessions({ ...window, roots: [forked] });
    assert.deepStrictEqual(ids(r), [A_ID, B_ID]);
    const a = r.sessions.find((s) => s.id === A_ID);
    const b = r.sessions.find((s) => s.id === B_ID);
    const total = r.sessions.reduce((n, s) => n + s.usage.usd, 0);
    assert.ok(Math.abs(total - (aAlone.usage.usd + bOwnAlone.usage.usd)) < 1e-12, `total ${total}`);
    assert.deepStrictEqual(a.usage.tokens, aAlone.usage.tokens, 'A keeps its own lines');
    assert.deepStrictEqual(b.usage.tokens, bOwnAlone.usage.tokens, 'B counts only its own lines');
    assert.strictEqual(b.startMs, at(30), 'the copy does not stretch B back');
    assert.deepStrictEqual(b.prompts.map((p) => p.text), ['second ask']);
    assert.deepStrictEqual(b.tools, [], 'the copied tool and its result stay in A');
    assert.deepStrictEqual(a.tools.map((x) => [x.id, x.endMs]), [['fa-tool', at(2)]]);

    // Without `seen`, parseClaudeTranscript reads every line of the file, as before.
    const bFull = claude.parseClaudeTranscript(text([...aLines.slice(0, 3), ...bOwn]), { id: B_ID });
    assert.strictEqual(bFull.startMs, at(0));
    assert.deepStrictEqual(bFull.prompts.map((p) => p.text), ['first ask', 'second ask']);
    assert.deepStrictEqual(bFull.tools.map((x) => x.id), ['fa-tool']);
    // A shared `seen` never skips a file's own lines, even when the same file is read twice.
    const seen = new Map();
    claude.parseClaudeTranscript(text(aLines), { id: A_ID, file: '/a.jsonl', seen });
    assert.deepStrictEqual(claude.parseClaudeTranscript(text(aLines), { id: A_ID, file: '/a.jsonl', seen }), { ...aAlone, file: '/a.jsonl' });
  });

  await test('a garbage line leaves the Session readable, with unread [\'line\'] once', () => {
    const lines = [JSON.stringify(fx.claudePrompt(T0, 'hi', { cwd: shop, origin: { kind: 'human' } })), '{"type":"assistant", torn', 'not json', JSON.stringify(fx.claudeAssistant(T0 + MIN, { id: 'g1', requestId: 'g1', usage: usage(5, 5) }))];
    const s = claude.parseClaudeTranscript(lines.join('\n'), { id: 'g' });
    assert.deepStrictEqual(s.unread, ['line']);
    assert.strictEqual(s.prompts.length, 1);
    assert.strictEqual(s.usage.tokens.output, 5);
    const r = codex.parseCodexRollout([JSON.stringify(fx.codexSessionMeta(T0, { id: 'c', cwd: shop })), 'garbage', '42']);
    assert.deepStrictEqual(r.unread, ['line']);
    assert.strictEqual(r.cwd, shop);
  });

  // ---- Codex
  const codexHome = path.join(home, 'codex');
  const sessionsDir = path.join(codexHome, 'sessions');
  const DAY_ISO = '2026-11-20T10:00:00';
  function rolloutRecords(id, { originator = 'codex_desktop', source = 'vscode', parentId = null, cwd = shop } = {}) {
    const at = (m) => T0 + m * MIN;
    return [
      fx.codexSessionMeta(at(0), { id, cwd, originator, source, parentId }),
      fx.codexTask(at(0), 'started', 'turn-1'),
      fx.codexUserMessage(at(0), 'fix the ledger totals'),
      ...fx.codexShellCall(at(1), 'call-1', 'npm test', { exitCode: 0, output: 'PASS totals\nSUMMARY 2 pass', endT: at(2) }),
      ...fx.codexCommandItem(at(3), 'call-2', 'npm run lint', { exitCode: 1, output: 'FAIL lint\nBLOCKED (scope-guard): outside the write set', endT: at(4), cwd }),
      ...fx.codexShellCall(at(5), 'call-3', 'git status', { exitCode: 2, output: 'SKIP none', endT: at(6), withEnd: false }),
      fx.codexTokenCount(at(6), { input: 1000, cached: 600, output: 50, primary: 10, secondary: 30 }),
      fx.codexTokenCount(at(7), { input: 2000, cached: 1500, output: 90, primary: 12, secondary: 40 }),
      fx.codexTask(at(8), 'complete', 'turn-1'),
    ];
  }
  const plain = fx.writeCodexRollout(sessionsDir, DAY_ISO, 'th-plain', rolloutRecords('th-same'));
  const packed = fx.writeCodexRollout(sessionsDir, DAY_ISO, 'th-packed', rolloutRecords('th-same'), { zst: true });
  fx.writeCodexRollout(sessionsDir, DAY_ISO, 'th-exec', rolloutRecords('th-exec', { originator: 'codex_exec', source: 'exec' }));
  fx.writeCodexRollout(sessionsDir, DAY_ISO, 'th-sub', rolloutRecords('th-sub', { originator: 'codex_exec', source: { subagent: { thread_spawn: { parent_thread_id: 'th-exec' } } }, parentId: 'th-exec' }));
  fx.writeCodexRollout(sessionsDir, DAY_ISO, 'th-two', rolloutRecords('th-two', { cwd: shopTwo }));
  const codexWindow = { codexDir: sessionsDir, roots: [shop], sinceMs: T0 - DAY, untilMs: T0 + DAY, host: 'mac' };

  await test('Codex: a .jsonl and a .jsonl.zst of the same rollout give equal Sessions; both record styles give tools with cmd, ok and marks; meters and tokens from the last token_count', () => {
    const a = codex.parseCodexRollout(codex.readRollout(plain).lines, { file: plain, host: 'mac' });
    const b = codex.parseCodexRollout(codex.readRollout(packed).lines, { file: packed, host: 'mac' });
    assert.deepStrictEqual({ ...b, file: null }, { ...a, file: null });
    assert.strictEqual(a.tool, 'codex');
    assert.strictEqual(a.kind, 'main');
    assert.strictEqual(a.id, 'th-same');
    assert.strictEqual(a.cwd, shop);
    assert.deepStrictEqual(a.tools.map((x) => [x.id, x.name, x.cmd, x.ok]), [
      ['call-1', 'exec', 'npm test', true],
      ['call-2', 'exec', 'npm run lint', false],
      ['call-3', 'exec', 'git status', false],
    ]);
    const [one, two, three] = a.tools;
    assert.deepStrictEqual([one.t, one.endMs], [T0 + MIN, T0 + 2 * MIN]);
    assert.deepStrictEqual(one.marks, ['PASS totals', 'SUMMARY 2 pass']);
    assert.deepStrictEqual([two.t, two.endMs], [T0 + 3 * MIN, T0 + 4 * MIN]);
    assert.deepStrictEqual(two.marks, ['FAIL lint']);
    assert.deepStrictEqual(two.refusal, { rule: 'scope-guard', reason: 'outside the write set', hook: '' });
    assert.deepStrictEqual(three.marks, ['SKIP none'], 'marks from the call output when no end event');
    assert.deepStrictEqual(a.meters, { codex5h: 12, codexWeek: 40 });
    assert.deepStrictEqual(a.usage, { usd: 0, byFamily: { gpt: 0 }, tokens: { input: 500, output: 90, cacheRead: 1500, cacheWrite: 0 } });
    assert.deepStrictEqual(a.prompts, [{ t: T0, text: 'fix the ledger totals', initiator: 'human' }]);
    assert.deepStrictEqual(a.turns, [{ start: T0, end: T0 + 8 * MIN }]);
    assert.deepStrictEqual([a.startMs, a.endMs], [T0, T0 + 8 * MIN]);
    assert.deepStrictEqual(a.unread, []);
  });

  await test('Codex: a lone weekly window reported as primary is codexWeek; a code-mode `exec` script is no shell call (its commands are items); request_user_input is an owner wait', () => {
    const at = (m) => T0 + m * MIN;
    const s = codex.parseCodexRollout(
      [
        fx.codexSessionMeta(at(0), { id: 'th-w', cwd: shop }),
        { timestamp: new Date(at(1)).toISOString(), type: 'response_item', payload: { type: 'custom_tool_call', name: 'exec', call_id: 'cm-1', input: 'await tools.exec_command({ cmd: "ls" })' } },
        ...fx.codexCommandItem(at(1), 'it-1', 'ls', { endT: at(2), cwd: shop }),
        { timestamp: new Date(at(2)).toISOString(), type: 'response_item', payload: { type: 'custom_tool_call_output', call_id: 'cm-1', output: [{ type: 'input_text', text: 'ok' }] } },
        { timestamp: new Date(at(3)).toISOString(), type: 'response_item', payload: { type: 'function_call', name: 'request_user_input', call_id: 'ask-1', arguments: '{}' } },
        { timestamp: new Date(at(7)).toISOString(), type: 'response_item', payload: { type: 'function_call_output', call_id: 'ask-1', output: 'yes' } },
        fx.codexTokenCount(at(8), { primary: 55, primaryMinutes: 10080 }),
      ].map((l) => JSON.stringify(l)),
    );
    assert.deepStrictEqual(s.meters, { codexWeek: 55 });
    assert.deepStrictEqual(s.tools.map((x) => [x.id, x.name, x.cmd, x.ok, x.waitKind, x.endMs]), [
      ['it-1', 'exec', 'ls', true, null, at(2)],
      ['ask-1', 'request_user_input', null, null, 'ask', at(7)],
    ]);
  });

  await test('codexSessions: the repository\'s rollouts in the window, an exec run and a subagent by their meta, a sibling repository left out', () => {
    const r = codex.codexSessions(codexWindow);
    assert.deepStrictEqual(r.unread, []);
    assert.deepStrictEqual(r.sessions.map((s) => [path.basename(s.file).replace(/^rollout-[\dT-]+-/, ''), s.kind, s.parentId]).sort(), [
      ['th-exec.jsonl', 'exec', null],
      ['th-packed.jsonl.zst', 'main', null],
      ['th-plain.jsonl', 'main', null],
      ['th-sub.jsonl', 'subagent', 'th-exec'],
    ]);
    const exec = r.sessions.find((s) => s.id === 'th-exec');
    assert.strictEqual(exec.prompts[0].initiator, 'other');
    assert.ok(r.sessions.every((s) => s.host === 'mac'));
    assert.deepStrictEqual(codex.codexSessions({ ...codexWindow, sinceMs: T0 + 9 * MIN }).sessions, [], 'all ended before sinceMs');
  });

  await test('codexSessions with zstd null returns the .jsonl sessions and names the zst files; a corrupt .zst is io; nothing throws', () => {
    const r = codex.codexSessions({ ...codexWindow, zstd: null });
    assert.deepStrictEqual(r.unread, ['zst 1 files']);
    assert.ok(r.sessions.length === 3 && r.sessions.every((s) => s.file.endsWith('.jsonl')));
    assert.deepStrictEqual(codex.readRollout(packed, { zstd: null }), { unread: 'zst' });
    assert.deepStrictEqual(codex.readRollout(packed, { zstd: 'no' }), { unread: 'zst' });
    assert.deepStrictEqual(codex.readRollout(path.join(home, 'missing.jsonl')), { unread: 'io' });
    const corruptDir = path.join(tmp('review-codex-'), 'sessions');
    const bad = fx.writeCodexRollout(corruptDir, DAY_ISO, 'th-bad', [], { zst: true });
    fs.writeFileSync(bad, 'not zstd at all');
    fx.writeCodexRollout(corruptDir, DAY_ISO, 'th-ok', rolloutRecords('th-ok'));
    const c = codex.codexSessions({ ...codexWindow, codexDir: corruptDir });
    assert.deepStrictEqual(c.unread, ['io 1 files']);
    assert.deepStrictEqual(c.sessions.map((s) => s.id), ['th-ok']);
    assert.deepStrictEqual(codex.readRollout(bad), { unread: 'io' });
  });

  await test('a rollout last changed before the window is never opened; the same unreadable entries changed inside it are', () => {
    const dir = path.join(tmp('review-days-'), 'sessions');
    fx.writeCodexRollout(dir, DAY_ISO, 'th-in', rolloutRecords('th-in'));
    // an unreadable "rollout" (a directory) and a corrupt .zst, ten days before the window and last
    // changed that day (a rollout's mtime is its last activity)
    const far = path.join(dir, '2026', '11', '08');
    fs.mkdirSync(path.join(far, 'rollout-2026-11-08T10-00-00-th-trap.jsonl'), { recursive: true });
    fs.writeFileSync(path.join(far, 'rollout-2026-11-08T10-00-00-th-trap2.jsonl.zst'), 'garbage');
    const farDay = new Date('2026-11-08T12:00:00Z');
    for (const n of fs.readdirSync(far)) fs.utimesSync(path.join(far, n), farDay, farDay);
    let calls = 0;
    const counting = (buf) => {
      calls += 1;
      return zlib.zstdDecompressSync(buf);
    };
    const r = codex.codexSessions({ ...codexWindow, codexDir: dir, zstd: counting });
    assert.deepStrictEqual(r.unread, [], 'an out-of-range file was opened');
    assert.strictEqual(calls, 0);
    assert.deepStrictEqual(r.sessions.map((s) => s.id), ['th-in']);
    // control: the same entries on a day inside the window are opened and counted
    const near = path.join(dir, '2026', '11', '19');
    fs.mkdirSync(path.join(near, 'rollout-2026-11-19T10-00-00-th-trap.jsonl'), { recursive: true });
    fs.writeFileSync(path.join(near, 'rollout-2026-11-19T10-00-00-th-trap2.jsonl.zst'), 'garbage');
    const c = codex.codexSessions({ ...codexWindow, codexDir: dir, zstd: counting });
    assert.deepStrictEqual(c.unread, ['io 2 files']);
    assert.strictEqual(calls, 1);
  });

  await test('archived rollouts are read when their name time or mtime falls in the range', () => {
    const base = tmp('review-arch-');
    const dir = path.join(base, 'sessions');
    fs.mkdirSync(dir);
    const archive = path.join(base, 'archived_sessions');
    fs.mkdirSync(archive);
    const named = path.join(archive, 'rollout-2026-11-20T10-00-00-th-arch.jsonl');
    fs.writeFileSync(named, `${rolloutRecords('th-arch').map((l) => JSON.stringify(l)).join('\n')}\n`);
    const old = path.join(archive, 'rollout-2026-10-01T10-00-00-th-old.jsonl');
    fs.writeFileSync(old, `${rolloutRecords('th-old').map((l) => JSON.stringify(l)).join('\n')}\n`);
    fs.utimesSync(old, new Date('2026-10-01T12:00:00Z'), new Date('2026-10-01T12:00:00Z'));
    const r = codex.codexSessions({ ...codexWindow, codexDir: dir });
    assert.deepStrictEqual(r.sessions.map((s) => s.id), ['th-arch']);
  });

  const countingZstd = () => {
    const c = { calls: 0 };
    c.fn = (buf) => {
      c.calls += 1;
      return zlib.zstdDecompressSync(buf);
    };
    return c;
  };

  await test('a rollout kept both as .jsonl and as .jsonl.zst is read once, from the .jsonl; a .zst alone is read', () => {
    const base = tmp('review-dup-');
    const dir = path.join(base, 'sessions');
    const plainF = fx.writeCodexRollout(dir, DAY_ISO, 'th-dup', rolloutRecords('th-dup'));
    const zstF = fx.writeCodexRollout(dir, DAY_ISO, 'th-dup', rolloutRecords('th-dup'), { zst: true });
    const z = countingZstd();
    const r = codex.codexSessions({ ...codexWindow, codexDir: dir, zstd: z.fn });
    assert.deepStrictEqual(r.sessions.map((s) => s.file), [plainF]);
    assert.strictEqual(r.sessions[0].usage.tokens.input, 500, 'usage counted once');
    assert.strictEqual(r.sessions[0].tools.length, 3, 'tool runs counted once');
    assert.strictEqual(z.calls, 0, 'the .zst copy is not opened');
    assert.deepStrictEqual(codex.codexSessions({ ...codexWindow, codexDir: dir, zstd: null }).unread, [], 'the skipped copy is no unread file');
    // the compressed copy in the archive beside it is the same rollout
    const archive = path.join(base, 'archived_sessions');
    fs.mkdirSync(archive);
    fs.renameSync(zstF, path.join(archive, path.basename(zstF)));
    assert.deepStrictEqual(codex.codexSessions({ ...codexWindow, codexDir: dir }).sessions.map((s) => s.file), [plainF]);
    // control: without the plain copy the compressed one is read
    fs.rmSync(plainF);
    assert.deepStrictEqual(codex.codexSessions({ ...codexWindow, codexDir: dir }).sessions.map((s) => s.id), ['th-dup']);
  });

  await test('a rollout started days before the window and still working inside it is read; one last changed before sinceMs, or in a day after the window, is never opened', () => {
    const dir = path.join(tmp('review-long-'), 'sessions');
    const at = (m) => T0 + m * MIN;
    const longF = fx.writeCodexRollout(dir, '2026-11-15T10:00:00', 'th-long', [
      fx.codexSessionMeta(T0 - 5 * DAY, { id: 'th-long', cwd: shop }),
      fx.codexTask(at(0), 'started', 'today'),
      ...fx.codexShellCall(at(1), 'long-1', 'npm test', { endT: at(2) }),
      fx.codexTask(at(3), 'complete', 'today'),
    ]);
    fs.utimesSync(longF, new Date(at(3)), new Date(at(3)));
    const stale = path.join(dir, '2026', '11', '14');
    fs.mkdirSync(stale, { recursive: true });
    const staleF = path.join(stale, 'rollout-2026-11-14T10-00-00-th-stale.jsonl.zst');
    fs.writeFileSync(staleF, 'garbage');
    fs.utimesSync(staleF, new Date('2026-11-14T12:00:00Z'), new Date('2026-11-14T12:00:00Z'));
    const later = path.join(dir, '2026', '11', '25');
    fs.mkdirSync(later, { recursive: true });
    fs.writeFileSync(path.join(later, 'rollout-2026-11-25T10-00-00-th-later.jsonl.zst'), 'garbage');
    const z = countingZstd();
    const r = codex.codexSessions({ ...codexWindow, codexDir: dir, zstd: z.fn });
    assert.deepStrictEqual(r.sessions.map((s) => s.id), ['th-long']);
    assert.strictEqual(r.sessions[0].startMs, T0 - 5 * DAY, 'whole, not clipped');
    assert.deepStrictEqual(r.sessions[0].turns, [{ start: at(0), end: at(3) }]);
    assert.deepStrictEqual(r.unread, [], 'a stale or later file was opened');
    assert.strictEqual(z.calls, 0);
  });

  await test('a session whose cwd reaches a root through a symlink belongs to it; a sibling that only shares the prefix does not', () => {
    const base = tmp('review-link-');
    const real = path.join(base, 'shop');
    const alias = path.join(base, 'alias');
    const sib = path.join(base, 'shop2');
    const sibAlias = path.join(base, 'alias2');
    fs.mkdirSync(path.join(real, 'web'), { recursive: true });
    fs.mkdirSync(sib);
    fs.symlinkSync(real, alias);
    fs.symlinkSync(sib, sibAlias);
    const cdir = path.join(base, 'codex', 'sessions');
    fx.writeCodexRollout(cdir, DAY_ISO, 'th-link', rolloutRecords('th-link', { cwd: path.join(alias, 'web') }));
    fx.writeCodexRollout(cdir, DAY_ISO, 'th-real', rolloutRecords('th-real', { cwd: real }));
    fx.writeCodexRollout(cdir, DAY_ISO, 'th-sib', rolloutRecords('th-sib', { cwd: sibAlias }));
    fx.writeCodexRollout(cdir, DAY_ISO, 'th-gone', rolloutRecords('th-gone', { cwd: path.join(base, 'gone') }));
    const cids = (roots) => codex.codexSessions({ ...codexWindow, codexDir: cdir, roots }).sessions.map((s) => s.id).sort();
    assert.deepStrictEqual(cids([real]), ['th-link', 'th-real']);
    assert.deepStrictEqual(cids([alias]), ['th-link', 'th-real'], 'a root given through the link');
    assert.deepStrictEqual(cids([sib]), ['th-sib']);

    const projectsDir = path.join(base, 'projects');
    const LINK_ID = 'dddd1111-0000-4000-8000-000000000001';
    const SIB_ID = 'dddd1111-0000-4000-8000-000000000002';
    fx.writeClaudeSession(projectsDir, alias, LINK_ID, [fx.claudePrompt(T0, 'work', { cwd: alias, origin: { kind: 'human' } }), fx.claudeAssistant(T0 + MIN, { id: 'k1', requestId: 'k1', usage: usage(50, 5), cwd: alias })]);
    fx.writeClaudeSession(projectsDir, sibAlias, SIB_ID, [fx.claudePrompt(T0, 'other', { cwd: sibAlias, origin: { kind: 'human' } }), fx.claudeAssistant(T0 + MIN, { id: 'k2', requestId: 'k2', usage: usage(5, 5), cwd: sibAlias })]);
    const r = claude.claudeSessions({ ...window, projectsDir, roots: [real] });
    assert.deepStrictEqual(ids(r), [LINK_ID]);
    assert.strictEqual(r.sessions[0].usage.tokens.input, 50);
    assert.deepStrictEqual(r.unread, []);

    // a project directory that cannot be listed may hold the linked session: the source is unreadable, never empty
    const linkDir = path.join(projectsDir, fs.readdirSync(projectsDir).find((n) => n.endsWith('-alias')));
    fs.chmodSync(linkDir, 0o000);
    try {
      assert.deepStrictEqual(claude.claudeSessions({ ...window, projectsDir, roots: [real] }), { sessions: [], unread: ['claude io'] });
    } finally {
      fs.chmodSync(linkDir, 0o700);
    }
  });

  await test('a timestamp that is not a string is a bad line, never a throw; a line without one is no bad line', () => {
    const at = (m) => T0 + m * MIN;
    let s;
    assert.doesNotThrow(() => {
      s = claude.parseClaudeTranscript(
        [
          fx.claudePrompt(at(0), 'hi', { cwd: shop, origin: { kind: 'human' } }),
          { type: 'user', timestamp: { toString: 0 }, message: { role: 'user', content: 'object time' } },
          { type: 'user', timestamp: 42, message: { role: 'user', content: 'number time' } },
          fx.claudeAssistant(at(1), { id: 'ts1', requestId: 'ts1', usage: usage(5, 5) }),
        ]
          .map((l) => JSON.stringify(l))
          .join('\n'),
        { id: 'ts' },
      );
    });
    assert.deepStrictEqual(s.unread, ['line']);
    assert.deepStrictEqual(s.prompts.map((p) => p.text), ['hi']);
    const clean = claude.parseClaudeTranscript([JSON.stringify(fx.claudePrompt(at(0), 'hi', { cwd: shop })), JSON.stringify({ type: 'summary', summary: 'x' })].join('\n'), { id: 'ok' });
    assert.deepStrictEqual(clean.unread, []);

    let c;
    assert.doesNotThrow(() => {
      c = codex.parseCodexRollout([
        JSON.stringify(fx.codexSessionMeta(at(0), { id: 'th-ts', cwd: shop })),
        JSON.stringify({ type: 'event_msg', timestamp: { toString: 0 }, payload: { type: 'user_message', message: 'object time' } }),
        JSON.stringify(fx.codexUserMessage(at(1), 'fine')),
      ]);
    });
    assert.deepStrictEqual(c.unread, ['line']);
    assert.deepStrictEqual(c.prompts.map((p) => p.text), ['fine']);
    assert.doesNotThrow(() => {
      c = codex.parseCodexRollout([JSON.stringify({ timestamp: new Date(at(0)).toISOString(), type: 'session_meta', payload: { id: 'th-meta', cwd: shop, timestamp: { toString: 0 } } })]);
    });
    assert.deepStrictEqual(c.unread, ['line']);
  });

  await test('an absent source is no unread entry; one that exists but cannot be read is `<tool> io`', () => {
    const base = tmp('review-absent-');
    const aFile = path.join(base, 'a-file');
    fs.writeFileSync(aFile, 'not a directory');
    assert.deepStrictEqual(claude.claudeSessions({ ...window, projectsDir: path.join(base, 'none'), roots: [shop] }), { sessions: [], unread: [] });
    assert.deepStrictEqual(claude.claudeSessions({ ...window, projectsDir: aFile, roots: [shop] }), { sessions: [], unread: ['claude io'] });
    assert.deepStrictEqual(codex.codexSessions({ ...codexWindow, codexDir: path.join(base, 'none', 'sessions') }), { sessions: [], unread: [] });
    assert.deepStrictEqual(codex.codexSessions({ ...codexWindow, codexDir: aFile }), { sessions: [], unread: ['codex io'] });
  });

  await test('readSessions: an empty home reads nothing and reports nothing; no zstd is `zst`, a projects path that is a file is `claude io`, a database without sqlite is `zcode no sqlite`', async () => {
    const src = await import(pathToFileURL(path.join(REVIEW, 'sources', 'index.mjs')).href);
    const home2 = tmp('review-home-');
    const read = (extra = {}) => src.readSessions({ roots: [shop], sinceMs: T0 - DAY, untilMs: T0 + DAY, env: {}, home: home2, ...extra });
    assert.deepStrictEqual(await read({ sqlite: null, zstd: null }), { sessions: [], unread: [] });
    assert.deepStrictEqual(await read(), { sessions: [], unread: [] });
    fx.writeCodexRollout(path.join(home2, '.codex', 'sessions'), DAY_ISO, 'th-home', rolloutRecords('th-home'), { zst: true });
    assert.deepStrictEqual((await read({ zstd: null })).unread, ['zst']);
    assert.deepStrictEqual((await read()).sessions.map((s) => s.id), ['th-home']);
    fs.mkdirSync(path.join(home2, '.claude'));
    fs.writeFileSync(path.join(home2, '.claude', 'projects'), 'a file');
    fs.mkdirSync(path.join(home2, '.zcode', 'cli', 'db'), { recursive: true });
    fs.writeFileSync(path.join(home2, '.zcode', 'cli', 'db', 'db.sqlite'), '');
    assert.deepStrictEqual((await read({ sqlite: null })).unread.sort(), ['claude io', 'zcode no sqlite']);
  });

  for (const dir of cleanup.reverse()) fs.rmSync(dir, { recursive: true, force: true });
  console.log(`\nPassed: ${passed}`);
  console.log(`Failed: ${failed}`);
  process.exit(failed > 0 ? 1 : 0);
})();
