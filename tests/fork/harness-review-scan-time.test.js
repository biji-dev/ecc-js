/**
 * Tests for the iteration review's guard, owner and wall-time scanners (biji-dev/ecc-js,
 * skills/harness-bootstrap/runtime/review/scan/{guard,owner,time}.mjs): refusal classes over
 * transcript refusals and the guard log, owner touches, the wall-time buckets of a synthetic session,
 * clipping, subagent and exec sessions, and the labelling speed of a day of sessions.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, '..', '..');
const SCAN = path.join(ROOT, 'skills', 'harness-bootstrap', 'runtime', 'review', 'scan');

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

const M = 60000;
const T0 = Date.parse('2026-11-20T00:00:00Z');
const at = (min) => T0 + min * M;

/** A Session record (contract K1) with defaults; `over` replaces fields. */
function session(over = {}) {
  return {
    tool: 'claude', kind: 'main', id: 'main-1', parentId: null, cwd: '/tmp/shop', file: null, host: null,
    startMs: at(0), endMs: at(600),
    usage: { usd: 0, byFamily: {}, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } },
    meters: {}, prompts: [], tools: [], turns: [], system: [], peers: { in: 0, out: 0 }, unread: [],
    ...over,
  };
}

let toolN = 0;
/** A tool call (contract K1) with defaults. */
function tool(over = {}) {
  toolN += 1;
  return { id: `tool-${toolN}`, t: at(1), endMs: at(1), name: 'Bash', cmd: null, bg: false, ok: null, marks: [], refusal: null, waitKind: null, ...over };
}

/** A refused Bash call at minute `min`. */
const refused = (min, rule, cmd, reason = 'refused') => tool({ t: at(min), endMs: at(min), cmd, ok: false, refusal: { rule, reason, hook: 'command-guard' } });

/** Minutes per bucket of labelled spans. */
function minutes(spans) {
  const out = {};
  for (const x of spans) out[x.bucket] = (out[x.bucket] ?? 0) + (x.end - x.start) / M;
  return out;
}

/** Spans are disjoint and in time order. */
function assertOrdered(spans) {
  for (let i = 0; i < spans.length; i++) {
    assert.ok(spans[i].end > spans[i].start, `span ${i} is empty`);
    if (i) assert.ok(spans[i].start >= spans[i - 1].end, `span ${i} overlaps the one before`);
  }
}

const pad = (n) => String(n).padStart(2, '0');
const localDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

(async () => {
  const guard = await import(pathToFileURL(path.join(SCAN, 'guard.mjs')).href);
  const owner = await import(pathToFileURL(path.join(SCAN, 'owner.mjs')).href);
  const time = await import(pathToFileURL(path.join(SCAN, 'time.mjs')).href);
  const scanTests = await import(pathToFileURL(path.join(SCAN, 'tests.mjs')).href);

  console.log('\n=== Testing review scan: guard, owner, time ===\n');

  await test('guard: one refusal per row of the measured week, each in its class; byRule; the window', () => {
    const cases = [
      ['push-mainline-held', 'git push origin main', 'real'],
      ['hooks-path-override', 'git -c core.hooksPath=/dev/null worktree add x', 'real'],
      ['unbounded-wait', 'until grep -q DONE f; do sleep 5; done', 'habit'],
      ['credential-read', "sed -i 's/.npmrc/x/' a.md", 'falseAlarm'],
      ['credential-read', 'grep -r --include=*.mjs token .', 'falseAlarm'],
      ['credential-read', 'cat ~/.ssh/id_ed25519', 'real'],
      ['hooks-path-override', 'git -c init.defaultBranch=main init', 'falseAlarm'],
      ['landing-override', 'HARNESS_LANDING=owner git merge --no-ff x', 'ownerKey'],
      ['landing-override', `python3 -c "s='HARNESS_LANDING=owner'"`, 'falseAlarm'],
      ['guard-error', 'git status', 'selfFail'],
      ['no-frobnicate', 'frob --all', 'other'],
    ];
    for (const [rule, cmd, cls] of cases) assert.strictEqual(guard.classifyRefusal({ rule, cmd }), cls, `${rule}: ${cmd}`);
    const main = session({ tools: [...cases.map(([rule, cmd], i) => refused(10 + i, rule, cmd)), refused(-5, 'push-mainline-held', 'git push origin main')] });
    const unit = session({ id: 'guard-unit', tools: [refused(30, 'credential-read', 'cat ~/.netrc'), refused(31, 'guard-error', 'x')] });
    const r = guard.refusalCounts([main, unit], { sinceMs: at(0), untilMs: at(600), isTestSession: (s) => s.id === 'guard-unit' });
    assert.deepStrictEqual(
      { real: r.real, habit: r.habit, falseAlarm: r.falseAlarm, selfFail: r.selfFail, ownerKey: r.ownerKey, test: r.test, other: r.other },
      { real: 3, habit: 1, falseAlarm: 4, selfFail: 1, ownerKey: 1, test: 2, other: 1 },
    );
    assert.deepStrictEqual(r.byRule, {
      'push-mainline-held': 1, 'hooks-path-override': 2, 'unbounded-wait': 1, 'credential-read': 4,
      'landing-override': 2, 'guard-error': 2, 'no-frobnicate': 1,
    });
    assert.strictEqual(r.items.length, 13, 'the refusal before the window is not counted');
    assert.ok(r.items.every((x) => x.source === 'transcript' && x.decision === 'deny'));
    assert.deepStrictEqual(r.items.filter((x) => x.class === 'test').map((x) => x.sessionId), ['guard-unit', 'guard-unit']);
    assert.strictEqual(guard.CLASSES.length, 7);
  });

  await test('guard: the edges of each class (owner form chained or with -C, quoted host, ~/.ssh/config, a public key)', () => {
    const c = (rule, cmd) => guard.classifyRefusal({ rule, cmd });
    assert.strictEqual(c('landing-override', 'cd x && HARNESS_LANDING=owner git -C ../y merge --no-ff b | grep -v x'), 'ownerKey');
    assert.strictEqual(c('landing-override', 'HARNESS_LANDING=1 git commit -m x'), 'real');
    assert.strictEqual(c('landing-override', "cat > notes.md <<'EOF'\nrun HARNESS_LANDING=owner git merge\nEOF"), 'falseAlarm');
    assert.strictEqual(c('host-override', 'echo "HARNESS_HOST=codex"'), 'falseAlarm');
    assert.strictEqual(c('host-override', 'HARNESS_HOST=codex git merge x'), 'real');
    assert.strictEqual(c('credential-read', 'grep HostName ~/.ssh/config'), 'real');
    assert.strictEqual(c('credential-read', 'cat ~/.ssh/id_ed25519.pub ~/.ssh/known_hosts .env.example'), 'falseAlarm');
    assert.strictEqual(c('credential-read', 'head -n 5 .env.local'), 'real');
    assert.strictEqual(c('credential-read', 'grep -e token -- server.key'), 'real');
    assert.strictEqual(c('credential-read', 'wc -l < ~/.npmrc'), 'real');
    assert.strictEqual(c('credential-read', `node -e "require('fs').writeFileSync('a', '.npmrc')"`), 'falseAlarm');
    assert.strictEqual(c('credential-read', "grep -rn '\\.pem$' src"), 'falseAlarm');
    assert.strictEqual(c('protected-path', 'rm AGENTS.md'), 'real');
    assert.strictEqual(c('full-verify-executor', 'node scripts/run-gates.mjs'), 'habit');
    assert.strictEqual(c('unreadable-shell-input', 'x'), 'selfFail');
  });

  await test('guard: every rule the v14 guards log is a known rule (git hooks, command guard, edit guard)', async () => {
    const RUNTIME = path.join(ROOT, 'skills', 'harness-bootstrap', 'runtime');
    const NAME = /(?:deny|refuse)\('([a-z-]+)'|return \['([a-z-]+)'|rule = '([a-z-]+)'|rule: '([a-z-]+)'|log\('(?:deny|ask|failopen)', '([a-z-]+)'/g;
    const logged = new Set();
    for (const dir of ['git-hooks', 'hooks']) {
      for (const f of fs.readdirSync(path.join(RUNTIME, dir)).filter((n) => n.endsWith('.mjs'))) {
        for (const m of fs.readFileSync(path.join(RUNTIME, dir, f), 'utf8').matchAll(NAME)) logged.add(m.slice(1).find(Boolean));
      }
    }
    for (const n of ['home-host', 'precommit', 'scope', 'landing-check', 'outside-worktree', 'mainline-rewind', 'delete-mainline', 'push-mainline', 'force-push-mainline', 'protected-path', 'guard-error']) {
      assert.ok(logged.has(n), `the source scan finds ${n}`);
    }
    const commandGuard = await import(pathToFileURL(path.join(ROOT, 'skills', 'harness-bootstrap', 'templates', 'command-guard.mjs')).href);
    assert.ok(commandGuard.RULES.includes('remote-change'));
    for (const rule of [...logged, ...commandGuard.RULES]) {
      assert.notStrictEqual(guard.classifyRefusal({ rule, cmd: 'git push origin main' }), 'other', `${rule} is known`);
    }
    assert.strictEqual(guard.classifyRefusal({ rule: 'guard-error', cmd: 'x' }), 'selfFail');
    // a red staged check is a test result, never a guard catch
    assert.strictEqual(guard.classifyRefusal({ rule: 'precommit', reason: 'runPrecommit exited 1', cmd: 'git commit -m x' }), 'test');
    assert.strictEqual(guard.classifyRefusal({ rule: 'remote-change', cmd: 'git remote set-url origin x' }), 'real');
  });

  await test('guard log: a twin deny counts once, a git-host deny counts from the log, asks, falseAsk, a fail-open', () => {
    const main = session({ tools: [refused(10, 'push-mainline-held', 'git push origin main')] });
    const log = [
      // (a) the transcript refusal's twin, 3 s later
      { at: new Date(at(10) + 3000).toISOString(), session: 'main-1', host: 'claude', decision: 'deny', rule: 'push-mainline-held', reason: 'held', cmd: 'git push origin main' },
      // (b) a git hook's deny: no session, no transcript twin
      { at: new Date(at(20)).toISOString(), session: null, host: 'git', decision: 'deny', rule: 'no-verify', reason: 'skips the guard', cmd: 'git commit --no-verify -m x' },
      // (c) three asks, one on a grep pattern
      { at: new Date(at(30)).toISOString(), session: 'main-1', host: 'claude', decision: 'ask', rule: 'credential-read', reason: 'r', cmd: "grep -rn '.npmrc' docs" },
      { at: new Date(at(31)).toISOString(), session: 'main-1', host: 'claude', decision: 'ask', rule: 'landing-override', reason: 'r', cmd: 'HARNESS_LANDING=owner git merge --no-ff b' },
      { at: new Date(at(32)).toISOString(), session: 'main-1', host: 'claude', decision: 'ask', rule: 'push-deploys', reason: 'r', cmd: 'git push origin main' },
      // (d) a fail-open
      { at: new Date(at(40)).toISOString(), session: 'main-1', host: 'claude', decision: 'failopen', rule: 'guard-slow', reason: 'r', cmd: 'git status' },
      // outside the window
      { at: new Date(at(700)).toISOString(), session: null, host: 'git', decision: 'deny', rule: 'no-verify', reason: 'r', cmd: 'x' },
    ];
    const r = guard.refusalCounts([main], { sinceMs: at(0), untilMs: at(600), guardLog: log });
    assert.strictEqual(r.real, 2, 'the twin counted once, the git deny once');
    assert.deepStrictEqual(r.byRule, { 'push-mainline-held': 1, 'no-verify': 1 });
    const denies = r.items.filter((x) => x.decision === 'deny');
    assert.deepStrictEqual(denies.map((x) => [x.rule, x.source]), [['push-mainline-held', 'transcript'], ['no-verify', 'log']]);
    assert.strictEqual(denies[1].sessionId, null);
    assert.strictEqual(r.asks, 3);
    assert.strictEqual(r.falseAsk, 1);
    assert.strictEqual(r.ownerKey, 0, 'asks are not in the deny counts');
    assert.strictEqual(r.failOpen, 1);
    assert.strictEqual(r.selfFail, 1);
    assert.deepStrictEqual(r.items.map((x) => x.decision), ['deny', 'deny', 'ask', 'ask', 'ask', 'failopen']);

    // a deny of another session, or 11 s away, is not the twin; a log deny of a guard unit counts as test
    const unit = session({ id: 'guard-unit' });
    const r2 = guard.refusalCounts([main, unit], {
      sinceMs: at(0), untilMs: at(600), isTestSession: (s) => s.id === 'guard-unit',
      guardLog: [
        { t: at(10) + 11000, session: 'main-1', decision: 'deny', rule: 'push-mainline-held', reason: '', cmd: 'git push origin main' },
        { t: at(10), session: 'other', decision: 'deny', rule: 'push-mainline-held', reason: '', cmd: 'git push origin main' },
        { t: at(50), session: 'guard-unit', decision: 'deny', rule: 'credential-read', reason: '', cmd: 'cat ~/.netrc' },
      ],
    });
    assert.strictEqual(r2.real, 3);
    assert.strictEqual(r2.test, 1);
  });

  await test('guard log: readGuardLog over two local dates, a bad line, another top; a missing home', () => {
    const home = tmp('scan-guard-');
    const dir = path.join(home, 'guard-log');
    fs.mkdirSync(dir);
    const top = path.join(home, 'shop');
    const other = path.join(home, 'ledger');
    const d1 = new Date(2026, 10, 20, 23, 30);
    const d2 = new Date(2026, 10, 21, 0, 30);
    const line = (d, t, extra = {}) => JSON.stringify({ at: d.toISOString(), project: null, top: t, session: 's1', host: 'claude', decision: 'deny', rule: 'no-verify', reason: 'r', cmd: 'git commit -n', ...extra });
    fs.writeFileSync(path.join(dir, `${localDate(d1)}.jsonl`), [line(d1, top), '{not json', line(new Date(2026, 10, 20, 8, 0), top), ''].join('\n'));
    fs.writeFileSync(path.join(dir, `${localDate(d2)}.jsonl`), [line(d2, top), line(d2, other), line(d2, null, { project: 'shop' })].join('\n'));
    const win = { sinceMs: new Date(2026, 10, 20, 12, 0).getTime(), untilMs: new Date(2026, 10, 21, 12, 0).getTime() };
    const r = guard.readGuardLog(home, { ...win, top });
    assert.deepStrictEqual(r.lines.map((x) => [x.t, x.top]), [[d1.getTime(), top], [d2.getTime(), top]]);
    assert.deepStrictEqual(r.unread, ['guard-log line']);
    assert.strictEqual(r.lines[0].decision, 'deny');
    assert.strictEqual(guard.readGuardLog(home, { ...win, top, project: 'shop' }).lines.length, 3, 'either matching keeps a line');
    assert.strictEqual(guard.readGuardLog(home, win).lines.length, 4, 'no filter keeps every repository');
    assert.deepStrictEqual(guard.readGuardLog(path.join(home, 'missing'), { ...win, top }), { lines: [], unread: [] });
  });

  await test('classifyPrompt: go-aheads, a recommendation, a slash command, an instruction, an interrupt', () => {
    assert.strictEqual(owner.classifyPrompt('go ahead'), 'approval');
    assert.strictEqual(owner.classifyPrompt('yes, do what you recommend'), 'approval');
    assert.strictEqual(owner.classifyPrompt('ok, lgtm. ship it!'), 'approval');
    assert.strictEqual(owner.classifyPrompt('/review'), 'command');
    assert.strictEqual(owner.classifyPrompt('<command-name>/plan</command-name><command-args>x</command-args>'), 'command');
    const long = `Rewrite the invoice export so that ${'each line item carries its tax code and the rounding happens once per invoice, '.repeat(4)}`.slice(0, 300);
    assert.strictEqual(long.length, 300);
    assert.strictEqual(owner.classifyPrompt(long), 'substantive');
    assert.strictEqual(owner.classifyPrompt('[Request interrupted by user]'), 'interrupt');
  });

  await test('ownerTouches: human prompts and go-aheads, a peer prompt not counted, a card, frozen minutes', () => {
    const s = session({
      turns: [{ start: at(0), end: at(10) }, { start: at(15), end: at(80) }, { start: at(90), end: at(100) }],
      prompts: [
        { t: at(0), text: 'go ahead', initiator: 'human' },
        { t: at(15), text: '<cross-session-message from-name="x">go ahead</cross-session-message>', initiator: 'peer' },
        { t: at(90), text: 'Now split the report page into a summary and a detail tab, and keep the filters in the URL.', initiator: 'human' },
        { t: at(700), text: 'ok', initiator: 'human' },
      ],
      tools: [tool({ name: 'AskUserQuestion', t: at(20), endMs: at(60), waitKind: 'ask' })],
    });
    const sub = session({ id: 'sub-1', kind: 'subagent', parentId: 'main-1', prompts: [{ t: at(1), text: 'ok', initiator: 'human' }] });
    const r = owner.ownerTouches([s, sub], { sinceMs: at(0), untilMs: at(600) });
    assert.deepStrictEqual(r, { prompts: 2, goAheads: 1, cards: 1, frozenMin: 40 });
    // the 10 min owner gap before the second prompt alone is not frozen
    const short = session({ ...s, tools: [] });
    assert.strictEqual(owner.ownerTouches([short], { sinceMs: at(0), untilMs: at(600) }).frozenMin, 0);
  });

  await test('labelSession: every bucket of one synthetic session; spans disjoint and ordered; a stall', () => {
    const iso = (min) => new Date(at(min)).toISOString();
    const s = session({
      turns: [
        { start: at(0), end: at(20) }, { start: at(50), end: at(60) }, { start: at(85), end: at(95) },
        { start: at(117), end: at(160) }, { start: at(220), end: at(230) },
      ],
      prompts: [
        { t: at(0), text: 'build it', initiator: 'human' },
        { t: at(50), text: 'go on', initiator: 'human' },
        { t: at(85), text: '<task-notification>done</task-notification>', initiator: 'task' },
        { t: at(117), text: 'compacted', initiator: 'other' },
      ],
      tools: [
        tool({ t: at(52), endMs: at(57), waitKind: 'permission' }),
        tool({ t: at(125), endMs: at(145), marks: [`MACHINE WAIT ${iso(130)} → ${iso(140)} lock run 4242`] }),
      ],
      system: [{ t: at(95), subtype: 'stop_hook', ms: 2 * M }, { t: at(160), subtype: 'quota', ms: null }],
    });
    const runs = [{ sessionId: 'main-1', tool: 'claude', t: at(5), endMs: at(10), ms: 5 * M, kind: 'gates-scoped', scope: 'x', cmd: 'x', bg: false, ok: true, reused: false }];
    const spans = time.labelSession(s, { runs, sinceMs: at(0), untilMs: at(600) });
    assertOrdered(spans);
    assert.deepStrictEqual(minutes(spans), { tests: 5, work: 71, owner: 30, permission: 5, parked: 25, hooks: 2, silent: 22, host: 10, quota: 60 });
    assert.ok(spans[spans.length - 1].end === at(230), 'the span after the last turn is not labelled');
    assert.deepStrictEqual(time.idleGaps(s, {}).map((g) => g.endedBy), ['human', 'task', 'other', null]);
    assert.deepStrictEqual(time.timeBuckets([s], { runs, sinceMs: at(0), untilMs: at(600) }),
      { work: 1.2, owner: 0.5, host: 0.2, tests: 0.1, hooks: 0, quota: 1, permission: 0.1, silent: 0.4, parked: 0.4 });
    assert.deepStrictEqual(time.stalls([s], { sinceMs: at(0), untilMs: at(600) }), [{ sessionId: 'main-1', t: at(95), ms: 22 * M }]);
    assert.deepStrictEqual(time.stalls([s], { sinceMs: at(0), untilMs: at(600), minMs: 23 * M }), []);
    assert.deepStrictEqual(time.BUCKETS, ['work', 'owner', 'host', 'tests', 'hooks', 'quota', 'permission', 'silent', 'parked']);
    // a git hook wait of this session is hooks time; another session's is not
    const waits = [{ sessionId: 'main-1', t: at(0), ms: 3 * M, kind: 'commit' }, { sessionId: 'x', t: at(12), ms: 3 * M, kind: 'merge' }];
    assert.strictEqual(minutes(time.labelSession(s, { runs, waits, sinceMs: at(0), untilMs: at(600) })).hooks, 5);
  });

  await test('clipping: a session crossing both ends of the window counts only inside it', () => {
    const s = session({
      startMs: at(-60), endMs: at(180),
      turns: [{ start: at(-60), end: at(-10) }, { start: at(20), end: at(180) }],
      prompts: [{ t: at(20), text: 'next', initiator: 'human' }],
    });
    const spans = time.labelSession(s, { sinceMs: at(0), untilMs: at(60) });
    assert.deepStrictEqual(spans.map((x) => [x.start, x.end, x.bucket]), [[at(0), at(20), 'owner'], [at(20), at(60), 'work']]);
    assert.deepStrictEqual(time.idleGaps(s, { sinceMs: at(0), untilMs: at(60) }), [{ start: at(0), end: at(20), endedBy: 'human' }]);
    const h = time.timeBuckets([s], { sinceMs: at(0), untilMs: at(60) });
    assert.strictEqual(h.work, 0.7);
    assert.strictEqual(h.owner, 0.3);
  });

  await test('a git hook wait that starts before the window is hooks time from the window start, not work', () => {
    const s = session({
      startMs: at(-10), endMs: at(10),
      turns: [{ start: at(-10), end: at(10) }],
      tools: [tool({ t: at(-10), endMs: at(10), cmd: 'git commit -m x' })],
    });
    const win = { sinceMs: at(0), untilMs: at(60) };
    const waits = scanTests.hookWaits([s], win);
    assert.deepStrictEqual(waits.map((w) => [w.t, w.ms]), [[at(0), 10 * M]]);
    const spans = time.labelSession(s, { waits, ...win });
    assert.deepStrictEqual(minutes(spans), { hooks: 10 });
    assert.strictEqual(time.timeBuckets([s], { waits, ...win }).hooks, 0.2);
    assert.strictEqual(time.timeBuckets([s], { waits, ...win }).work, 0);
  });

  await test('subagent and exec sessions are not labelled; a subagent\'s run counts as tests in its parent', () => {
    const main = session({ turns: [{ start: at(0), end: at(60) }] });
    const sub = session({ id: 'sub-1', kind: 'subagent', parentId: 'main-1', turns: [{ start: at(10), end: at(50) }] });
    const nested = session({ id: 'sub-2', kind: 'subagent', parentId: 'sub-1', turns: [{ start: at(12), end: at(20) }] });
    const exec = session({ tool: 'codex', id: 'exec-1', kind: 'exec', parentId: 'main-1', turns: [{ start: at(40), end: at(55) }] });
    const runs = [
      { sessionId: 'sub-1', tool: 'claude', t: at(10), endMs: at(30), ms: 20 * M, kind: 'gates-full', scope: '', cmd: 'x', bg: false, ok: true, reused: false },
      { sessionId: 'sub-2', tool: 'claude', t: at(35), endMs: null, ms: 5 * M, kind: 'direct', scope: '', cmd: 'x', bg: false, ok: true, reused: false },
    ];
    assert.deepStrictEqual(time.labelSession(sub, { runs, sinceMs: at(0), untilMs: at(600) }), []);
    assert.deepStrictEqual(time.labelSession(exec, { runs, sinceMs: at(0), untilMs: at(600) }), []);
    const h = time.timeBuckets([main, sub, nested, exec], { runs, sinceMs: at(0), untilMs: at(600) });
    assert.strictEqual(h.tests, 0.4);
    assert.strictEqual(h.work, 0.6);
  });

  await test('performance: 200 sessions x 500 turns label in under 2000 ms', () => {
    const sessions = [];
    for (let n = 0; n < 200; n++) {
      const turns = [];
      const prompts = [];
      const tools = [];
      for (let k = 0; k < 500; k++) {
        const start = at(k * 3);
        turns.push({ start, end: start + 2 * M });
        prompts.push({ t: start, text: 'go', initiator: ['human', 'peer', 'task', 'other'][k % 4] });
        if (k % 10 === 0) tools.push(tool({ t: start + 10000, endMs: start + 50000, waitKind: 'ask' }));
      }
      sessions.push(session({ id: `s${n}`, startMs: at(0), endMs: at(1500), turns, prompts, tools }));
    }
    const started = Date.now();
    const h = time.timeBuckets(sessions, { sinceMs: at(0), untilMs: at(1500) });
    const ms = Date.now() - started;
    assert.ok(ms < 2000, `took ${ms} ms`);
    assert.ok(h.work > 0 && h.owner > 0 && h.parked > 0 && h.silent > 0);
  });

  for (const c of cleanup.reverse()) fs.rmSync(c, { recursive: true, force: true });
  console.log(`\nPassed: ${passed}`);
  console.log(`Failed: ${failed}`);
  process.exit(failed > 0 ? 1 : 0);
})();
