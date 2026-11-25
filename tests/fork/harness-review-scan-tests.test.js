/**
 * Tests for the iteration review's test-time and landing scanners (harness-bootstrap
 * runtime/review/scan/tests.mjs and landed.mjs): the command kinds, test runs and their summary over a
 * synthetic day, same-tree reruns, red runs with no defect, hook waits, and first-parent landings of
 * a temp git repository classed product, harness, docs-records or mixed.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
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

// ---- Session records (contract K1), built inline
const MIN = 60_000;
const HOUR = 60 * MIN;
const S = Date.UTC(2026, 10, 20, 0, 0, 0);
const U = S + 24 * HOUR;
let toolSeq = 0;

function tool(t, { cmd = null, name = cmd === null ? 'Edit' : 'Bash', ms = 1000, endMs, bg = false, ok = true, marks = [] } = {}) {
  toolSeq += 1;
  return { id: `tu${toolSeq}`, t, endMs: endMs === undefined ? t + ms : endMs, name, cmd, bg, ok, marks, refusal: null, waitKind: null };
}

function session(id, tools, { parentId = null, kind = parentId ? 'subagent' : 'main', host = 'claude' } = {}) {
  const ts = tools.map((x) => x.t);
  return {
    tool: host, kind, id, parentId, cwd: '/tmp/shop', file: null, host: null,
    startMs: Math.min(...ts), endMs: Math.max(...ts),
    usage: { usd: 0, byFamily: {}, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } },
    meters: {}, prompts: [], tools, turns: [], system: [], peers: { in: 0, out: 0 }, unread: [],
  };
}

const GATES = 'bash scripts/run-gates.sh';
const PASS = ['SUMMARY 12 passed, 0 failed, 0 skipped (full)'];
const FAILED = ['FAIL unit (exit 1)', 'SUMMARY 11 passed, 1 failed, 0 skipped (full)'];

// ---- a temp git repository, run with no inherited GIT_* variable
function gitEnv() {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith('GIT_')) delete env[k];
  return env;
}
function git(dir, args) {
  const r = spawnSync('git', args, { cwd: dir, env: gitEnv(), encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}
const lines = (n, tag) => Array.from({ length: n }, (_, i) => `${tag} ${i + 1}`).join('\n') + '\n';
function write(dir, rel, text, append = false) {
  const file = path.join(dir, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (append) fs.appendFileSync(file, text);
  else fs.writeFileSync(file, text);
}
function commit(dir, msg) {
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', msg]);
}
function mergeBranch(dir, branch, files, msg) {
  git(dir, ['checkout', '-q', '-b', branch]);
  for (const [rel, text, append] of files) write(dir, rel, text, append);
  commit(dir, `${branch} work`);
  git(dir, ['checkout', '-q', 'main']);
  git(dir, ['merge', '-q', '--no-ff', '-m', msg, branch]);
}
function waitUntil(ms) {
  const cell = new Int32Array(new SharedArrayBuffer(4));
  while (Date.now() < ms) Atomics.wait(cell, 0, 0, ms - Date.now());
}

(async () => {
  console.log('\nharness-bootstrap review scanners: test time and landings');
  const scan = await import(pathToFileURL(path.join(SCAN, 'tests.mjs')).href);
  const landed = await import(pathToFileURL(path.join(SCAN, 'landed.mjs')).href);

  await test('commandKind: gates by scope, test runners by scope, commits, and text that only names them', () => {
    const table = [
      ['bash scripts/run-gates.sh', 'gates', 'full'],
      ['bash scripts/run-gates.sh --since main', 'gates', 'scoped'],
      ['bash scripts/run-gates.sh --snapshot', 'gates', 'snapshot'],
      ['bash scripts/run-gates.sh --list', 'other', null],
      ['grep run-gates.sh x', 'other', null],
      ['timeout 1800 bash scripts/run-gates.sh', 'gates', 'full'],
      ['cd /tmp/shop && env -u NODE_OPTIONS nice ./scripts/run-gates.sh 2>&1 | tail -5', 'gates', 'full'],
      ['harness gates --since abc', 'gates', 'scoped'],
      ['npx vitest run src/a.test.ts', 'test', 'scoped'],
      ['npm test', 'test', 'full'],
      ['bun test --grep cart', 'test', 'scoped'],
      ['node tests/run-all.js', 'test', 'full'],
      ['npm run typecheck', 'typecheck', null],
      ['npx eslint .', 'lint', null],
      ['pnpm build', 'build', null],
      ['git -C /tmp/x commit -m y', 'commit', null],
      ['HARNESS_LANDING=owner git merge --no-ff feat', 'merge', null],
      ['git merge-base main feat', 'other', null],
      ['echo "git commit"', 'other', null],
      ["cat <<'EOF' > notes.md\nthen run npm test\nEOF", 'other', null],
      ['git commit -m "$(cat <<\'EOF\'\nfix: npm test passes\nEOF\n)"', 'commit', null],
      ['bash scripts/run-gates.sh --list && npm test', 'test', 'full'],
      ['npm test && bash scripts/run-gates.sh --since main', 'gates', 'scoped'],
    ];
    for (const [cmd, kind, scope] of table) assert.deepStrictEqual(scan.commandKind(cmd), { kind, scope }, cmd);
    assert.deepStrictEqual(scan.segments('a && b || c; d | e\nf'), ['a', 'b', 'c', 'd', 'e', 'f']);
  });

  // a synthetic day: session a1 (main) and its subagent b1
  const edit0 = tool(S + 30 * MIN);
  const g0 = tool(S - 5 * MIN, { cmd: GATES, endMs: S + 5 * MIN, marks: PASS });
  const g1 = tool(S + HOUR, { cmd: `timeout 1800 ${GATES}`, ms: 20 * MIN, marks: PASS });
  const g2 = tool(S + 3 * HOUR, { cmd: `${GATES} --since main`, ms: 2 * MIN, marks: ['SUMMARY 3 passed, 0 failed, 0 skipped (scoped)'] });
  const g3 = tool(S + 4 * HOUR, { cmd: GATES, ms: 30_000, marks: ['REUSED 0123abcd 2026-11-20T01:20:00Z', ...PASS] });
  const edit1 = tool(S + 4 * HOUR + 30 * MIN);
  const g4 = tool(S + 5 * HOUR, { cmd: GATES, bg: true, endMs: S + 5 * HOUR + 10 * MIN, ok: null, marks: PASS });
  const fgCommit = tool(S + 6 * HOUR, { cmd: 'git add -A && git commit -m done', ms: 90_000 });
  const late = tool(U + HOUR, { cmd: GATES, ms: 30 * MIN });
  const d1 = tool(S + 2 * HOUR, { cmd: 'npm test', ms: 6 * MIN, ok: true });
  const day = () => [
    session('a1', [g0, edit0, g1, g2, g3, edit1, g4, fgCommit, late]),
    session('b1', [d1], { parentId: 'a1' }),
  ];

  await test('testRuns and testSummary over a synthetic day: clipped, reused, background and subagent runs, budgets', () => {
    const runs = scan.testRuns(day(), { sinceMs: S, untilMs: U });
    assert.deepStrictEqual(runs.map((r) => [r.sessionId, r.kind, r.scope, r.ms / MIN, r.reused, r.bg, r.ok]), [
      ['a1', 'gates-full', 'full', 5, false, false, true],
      ['a1', 'gates-full', 'full', 20, false, false, true],
      ['b1', 'direct', 'full', 6, false, false, true],
      ['a1', 'gates-scoped', 'scoped', 2, false, false, true],
      ['a1', 'gates-full', 'full', 0.5, true, false, true],
      ['a1', 'gates-full', 'full', 10, false, true, null],
    ]);
    assert.strictEqual(runs[0].t, S - 5 * MIN, 'a run crossing sinceMs keeps its start');
    assert.strictEqual(runs[5].endMs, S + 5 * HOUR + 10 * MIN, 'a background run ends at its completion');
    assert.strictEqual(runs[2].tool, 'claude');
    assert.strictEqual(runs[1].cmd, `timeout 1800 ${GATES}`);
    const sum = scan.testSummary(day(), { sinceMs: S, untilMs: U });
    assert.deepStrictEqual(sum, {
      fullRuns: 4, fullMin: 41, scopedMin: 2, directMin: 6, hookMin: 1.5,
      redNoDefect: 0, rerunSameTree: 0,
      budgetBreach: ['full 20 min > 15 (a1 2026-11-20T01:00:00.000Z)'],
    });
    assert.deepStrictEqual(scan.testSummary(day(), { sinceMs: S, untilMs: U, budgets: { fullMin: 5, scopedMin: 1 } }).budgetBreach, [
      'full 20 min > 5 (a1 2026-11-20T01:00:00.000Z)',
      'full 6 min > 5 (b1 2026-11-20T02:00:00.000Z)',
      'scoped 2 min > 1 (a1 2026-11-20T03:00:00.000Z)',
      'full 10 min > 5 (a1 2026-11-20T05:00:00.000Z)',
    ]);
    const noEnd = scan.testRuns([session('c1', [tool(S + HOUR, { cmd: GATES, endMs: null, ok: null })])], { sinceMs: S, untilMs: U });
    assert.deepStrictEqual(noEnd.map((r) => [r.ms, r.endMs]), [[0, null]], 'no end: ms 0');
    const red = scan.testRuns([session('c2', [tool(S + HOUR, { cmd: 'npx vitest run', ok: null, marks: [' FAIL  src/a.test.ts > adds'] })])], { sinceMs: S, untilMs: U });
    assert.strictEqual(red[0].ok, false, 'a FAIL mark makes a run red');
  });

  await test('rerunsSameTree: two FULL runs with no change between count; an edit, a subagent\'s edit or a checkout between does not', () => {
    const count = (tools, extra = []) => {
      const sessions = [session('m', tools), ...extra];
      return scan.rerunsSameTree(sessions, scan.testRuns(sessions, { sinceMs: S, untilMs: U }));
    };
    assert.strictEqual(count([tool(S + HOUR, { cmd: GATES }), tool(S + 2 * HOUR, { cmd: GATES })]), 1);
    assert.strictEqual(count([tool(S + HOUR, { cmd: GATES }), tool(S + 90 * MIN), tool(S + 2 * HOUR, { cmd: GATES })]), 0);
    assert.strictEqual(count([tool(S + HOUR, { cmd: GATES }), tool(S + 2 * HOUR, { cmd: GATES })], [session('sub', [tool(S + 90 * MIN, { name: 'Write' })], { parentId: 'm' })]), 0);
    assert.strictEqual(count([tool(S + HOUR, { cmd: GATES }), tool(S + 2 * HOUR, { cmd: GATES })], [session('other', [tool(S + 90 * MIN)])]), 1, 'an edit in an unrelated session');
    assert.strictEqual(count([tool(S + HOUR, { cmd: GATES }), tool(S + 90 * MIN, { cmd: 'git checkout feat' }), tool(S + 2 * HOUR, { cmd: GATES })]), 0);
    assert.strictEqual(count([tool(S + HOUR, { cmd: GATES }), tool(S + 90 * MIN, { name: 'TodoWrite' }), tool(S + 2 * HOUR, { cmd: GATES })]), 1, 'a Claude TodoWrite is no edit');
    assert.strictEqual(count([tool(S + HOUR, { cmd: 'npm test' }), tool(S + 2 * HOUR, { cmd: 'npm test' })]), 1, 'direct FULL runs');
    assert.strictEqual(count([tool(S + HOUR, { cmd: GATES }), tool(S + 2 * HOUR, { cmd: `${GATES} --since main` })]), 0, 'a scoped run is not FULL');
    assert.strictEqual(count([tool(S + HOUR, { cmd: GATES }), tool(S + 2 * HOUR, { cmd: GATES, marks: ['REUSED abc 2026-11-20T01:00:00Z'] })]), 0, 'a reused run');
  });

  await test('redNoDefect: a red FULL run then a green one with no change counts; an edit between does not', () => {
    const count = (tools) => {
      const sessions = [session('m', tools)];
      return scan.redNoDefect(sessions, scan.testRuns(sessions, { sinceMs: S, untilMs: U }));
    };
    assert.strictEqual(count([tool(S + HOUR, { cmd: GATES, ok: false, marks: FAILED }), tool(S + 2 * HOUR, { cmd: GATES, marks: PASS })]), 1);
    assert.strictEqual(count([tool(S + HOUR, { cmd: GATES, ok: false, marks: FAILED }), tool(S + 90 * MIN), tool(S + 2 * HOUR, { cmd: GATES, marks: PASS })]), 0);
    assert.strictEqual(count([tool(S + HOUR, { cmd: GATES, ok: null, marks: FAILED }), tool(S + 2 * HOUR, { cmd: GATES, ok: null, marks: PASS })]), 0, 'green needs tool.ok true');
    assert.strictEqual(count([tool(S + HOUR, { cmd: GATES, ok: null, marks: FAILED }), tool(S + 2 * HOUR, { cmd: GATES, marks: PASS })]), 1, 'a SUMMARY with failures is red');
  });

  await test('hookWaits: a foreground commit of 90 s counts; a background commit and a 5 h commit do not', () => {
    const sessions = [session('m', [
      tool(S + HOUR, { cmd: 'git commit -m x', ms: 90_000 }),
      tool(S + 2 * HOUR, { cmd: 'git commit -m y', ms: 60_000, bg: true }),
      tool(S + 3 * HOUR, { cmd: 'git commit -m z', ms: 5 * HOUR }),
      tool(S + 4 * HOUR, { cmd: 'HARNESS_LANDING=owner git merge --no-ff feat', ms: 30_000 }),
      tool(S + 5 * HOUR, { cmd: 'npm test && git commit -m w', ms: 60_000 }),
      tool(S + 6 * HOUR, { cmd: 'git status', ms: 60_000 }),
    ])];
    assert.deepStrictEqual(scan.hookWaits(sessions, { sinceMs: S, untilMs: U }), [
      { sessionId: 'm', t: S + HOUR, ms: 90_000, kind: 'commit' },
      { sessionId: 'm', t: S + 4 * HOUR, ms: 30_000, kind: 'merge' },
    ]);
    assert.strictEqual(scan.testSummary(sessions, { sinceMs: S, untilMs: U }).hookMin, 2);
  });

  await test('hookWaits: a commit that starts before the window carries the clipped span, so t + ms is the clipped end', () => {
    const sessions = [session('m', [tool(S - 10 * MIN, { cmd: 'git commit -m x', ms: 20 * MIN })])];
    assert.deepStrictEqual(scan.hookWaits(sessions, { sinceMs: S, untilMs: U }), [{ sessionId: 'm', t: S, ms: 10 * MIN, kind: 'commit' }]);
    const late = [session('m', [tool(U - 10 * MIN, { cmd: 'git commit -m x', ms: 20 * MIN })])];
    assert.deepStrictEqual(scan.hookWaits(late, { sinceMs: S, untilMs: U }), [{ sessionId: 'm', t: U - 10 * MIN, ms: 10 * MIN, kind: 'commit' }]);
  });

  await test('landings: a temp repository\'s first-parent history classed product, harness, docs-records and mixed', () => {
    const dir = path.join(tmp('review-landed-'), 'shop');
    fs.mkdirSync(dir);
    git(dir, ['-c', 'init.defaultBranch=main', 'init', '-q']);
    const hooks = tmp('review-hooks-');
    for (const [k, v] of [['user.name', 'dev'], ['user.email', 'dev@example.com'], ['commit.gpgsign', 'false'], ['core.hooksPath', hooks]]) git(dir, ['config', k, v]);
    write(dir, 'src/app.js', lines(5, 'app'));
    write(dir, 'README.md', lines(2, 'readme'));
    commit(dir, 'initial');
    const sinceMs = (Number(git(dir, ['log', '-1', '--format=%ct']).trim()) + 1) * 1000;
    waitUntil(sinceMs); // the next commits fall in a later second than the initial one
    write(dir, 'src/app.js', lines(3, 'more'), true);
    commit(dir, 'feat: direct product change');
    mergeBranch(dir, 'cart', [['src/cart.js', lines(4, 'cart')], ['tests/cart.test.js', lines(2, 'case')]], 'Merge branch cart');
    mergeBranch(dir, 'agents', [['.agents/notes.md', lines(3, 'note')], ['AGENTS.md', lines(2, 'rule')]], 'Merge branch agents');
    write(dir, 'docs/guide.md', lines(2, 'guide'));
    commit(dir, 'docs: guide');
    mergeBranch(dir, 'mixed', [['src/app.js', lines(1, 'one'), true], ['.agents/state.md', lines(10, 'state')]], 'Merge branch mixed');
    const untilMs = Date.now() + HOUR;
    const zero = { product: 0, test: 0, harness: 0, docs: 0, lock: 0 };
    const got = landed.landings(dir, { sinceMs, untilMs });
    assert.deepStrictEqual(got.map((l) => [l.subject, l.merge, l.parents.length, l.class, l.lines]), [
      ['feat: direct product change', false, 1, 'product', { ...zero, product: 3 }],
      ['Merge branch cart', true, 2, 'product', { ...zero, product: 4, test: 2 }],
      ['Merge branch agents', true, 2, 'harness', { ...zero, harness: 5 }],
      ['docs: guide', false, 1, 'docs-records', { ...zero, docs: 2 }],
      ['Merge branch mixed', true, 2, 'mixed', { ...zero, product: 1, harness: 10 }],
    ]);
    assert.ok(got.every((l) => /^[0-9a-f]{40}$/.test(l.sha) && l.t >= sinceMs && l.t < untilMs));
    assert.strictEqual(landed.landings(dir, { sinceMs: 0, untilMs }).length, 6, 'the initial commit is in a wider window');
    assert.strictEqual(landed.landings(dir, { sinceMs: 0, untilMs })[0].lines.product, 5, 'a root commit is classed by its tree');
    const records = landed.landings(dir, { sinceMs, untilMs, paths: { records: '^docs/' } });
    assert.deepStrictEqual([records[3].class, records[3].lines], ['harness', { ...zero, harness: 2 }]);
    assert.deepStrictEqual(landed.landings(dir, { sinceMs, untilMs, git: () => '' }), [], 'git failing gives none');

    assert.strictEqual(landed.pathClass('docs/guide.md', { records: { re: '^DOCS/', flags: 'i' } }), 'harness');
    assert.strictEqual(landed.pathClass('lib/x.js'), 'product');
    assert.strictEqual(landed.pathClass('lib/x.js', { product: '^src/' }), 'docs');
    assert.strictEqual(landed.pathClass('src/x.js', { product: '^src/' }), 'product');
    assert.strictEqual(landed.pathClass('src/x.test.js', { product: '^src/' }), 'test');
    assert.strictEqual(landed.pathClass('lib/x.js', { product: '(' }), 'product', 'an invalid pattern is ignored');
    assert.strictEqual(landed.pathClass('apps/web/pnpm-lock.yaml'), 'lock');
    assert.strictEqual(landed.pathClass('scripts/run-gates.sh'), 'harness');
    assert.deepStrictEqual(landed.classifyLanding('-\t-\tsrc/logo.png\n2\t1\tsrc/a.js\n'), { class: 'product', lines: { ...zero, product: 3 } });
    const parsed = landed.parseFirstParentLog(`${'a'.repeat(40)}\t${'b'.repeat(40)} ${'c'.repeat(40)}\t2026-11-20T08:00:00+07:00\tMerge\tx\nnot a line\n`);
    assert.deepStrictEqual(parsed, [{ sha: 'a'.repeat(40), parents: ['b'.repeat(40), 'c'.repeat(40)], merge: true, t: Date.UTC(2026, 10, 20, 1), subject: 'Merge\tx', class: null, lines: null }]);
  });

  await test('landings: a backdated commit does not hide the in-window first-parent commit behind it', () => {
    const dir = path.join(tmp('review-backdated-'), 'ledger');
    fs.mkdirSync(dir);
    const hooks = tmp('review-hooks-');
    const run = (args, date) => {
      const env = { ...gitEnv(), ...(date ? { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : {}) };
      const cfg = ['-c', 'user.name=dev', '-c', 'user.email=dev@example.com', '-c', 'commit.gpgsign=false', '-c', `core.hooksPath=${hooks}`];
      const r = spawnSync('git', [...cfg, ...args], { cwd: dir, env, encoding: 'utf8' });
      if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
    };
    run(['-c', 'init.defaultBranch=main', 'init', '-q']);
    write(dir, 'src/app.js', lines(2, 'parent'));
    run(['add', '-A']);
    run(['commit', '-q', '-m', 'in-window parent'], '2026-11-20T10:00:00Z');
    write(dir, 'src/app.js', lines(1, 'child'), true);
    run(['add', '-A']);
    run(['commit', '-q', '-m', 'backdated child'], '2026-10-01T10:00:00Z');
    const got = landed.landings(dir, { sinceMs: Date.parse('2026-11-20T00:00:00Z'), untilMs: Date.parse('2026-11-21T00:00:00Z') });
    assert.deepStrictEqual(got.map((l) => l.subject), ['in-window parent']);
  });

  await test('supportsSinceFilter: git 2.38 and later', async () => {
    const { supportsSinceFilter } = await import(pathToFileURL(path.join(SCAN, '..', 'git-since.mjs')).href);
    const table = [['git version 2.37.1', false], ['git version 2.38.0', true], ['git version 2.54.0 (Apple Git-157)', true], ['git version 3.0.0', true], ['', false]];
    for (const [text, want] of table) assert.strictEqual(supportsSinceFilter(text), want, text);
  });

  await test('determinism: the same input twice gives deep-equal output, and the input is not changed', () => {
    const input = day();
    const before = JSON.stringify(input);
    const a = [scan.testRuns(input, { sinceMs: S, untilMs: U }), scan.testSummary(input, { sinceMs: S, untilMs: U }), scan.hookWaits(input, { sinceMs: S, untilMs: U })];
    const b = [scan.testRuns(day(), { sinceMs: S, untilMs: U }), scan.testSummary(day(), { sinceMs: S, untilMs: U }), scan.hookWaits(day(), { sinceMs: S, untilMs: U })];
    assert.deepStrictEqual(a, b);
    assert.strictEqual(JSON.stringify(input), before);
    const numstat = '3\t0\tsrc/a.js\n10\t2\t.agents/x.md\n1\t1\tdocs/y.md\n';
    assert.deepStrictEqual(landed.classifyLanding(numstat, { records: '^docs/' }), landed.classifyLanding(numstat, { records: '^docs/' }));
  });

  for (const dir of cleanup.reverse()) fs.rmSync(dir, { recursive: true, force: true });
  console.log(`\nPassed: ${passed}`);
  console.log(`Failed: ${failed}`);
  process.exit(failed > 0 ? 1 : 0);
})();
