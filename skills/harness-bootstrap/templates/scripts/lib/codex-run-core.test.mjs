// harness-bootstrap codex-run tests (generated YYYY-MM-DD). Run: node --test scripts/lib/codex-run-core.test.mjs
// [M] mechanism (ships as-is): every test. [B] binding: none -- the tests read CATALOG, never a model literal.
// Hermetic: every spawned wrapper gets a temp HOME, CODEX_HOME and HARNESS_HOME and no CODEX_RUN* variable, so
// the developer's real ~/.codex quota can never change an outcome. No test needs a real codex binary.
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const RUNNER = fileURLToPath(new URL('../codex-run.mjs', import.meta.url));
import {
  CATALOG,
  CODEX_CANDIDATES,
  EXIT,
  MODELS,
  RECORDS,
  ROUTES,
  ROUTER_SCHEMA,
  RUN_MODES,
  SWITCH_PERCENT,
  EFFORTS,
  budgetDecision,
  buildRouterPrompt,
  claudeArgs,
  classify,
  codexArgv,
  codexBinary,
  formatTokens,
  freshestLimits,
  lastRateLimits,
  movedBeyondRecords,
  parseArgs,
  parseEvents,
  planRun,
  resolveRoute,
  runUsage,
  validateRouterAnswer,
  parsePorcelainZ,
  worktreeLeftovers,
} from './codex-run-core.mjs';
import { knownLimits, runCodex } from '../codex-run.mjs';
import { EFFORTS as CLAUDE_EFFORTS, parseArgs as claudeParseArgs } from './claude-run-core.mjs';

const tempDirs = [];
function tmpDir(prefix) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}
process.on('exit', () => {
  for (const d of tempDirs) fs.rmSync(d, { recursive: true, force: true });
});

// A stub `codex` first on PATH for every spawned run: a regression that drops CODEX_BIN (or lets a
// run through without one) reaches this script, which only records the call and exits 1, never the
// developer's real binary and its quota. The last test asserts the marker was never written.
const GUARD_DIR = tmpDir('codex-run-guard-');
const GUARD_MARKER = path.join(GUARD_DIR, 'codex-was-called');
fs.writeFileSync(
  path.join(GUARD_DIR, 'codex'),
  `#!/bin/sh\necho "$@" >> "${GUARD_MARKER}"\nexit 1\n`,
  { mode: 0o755 },
);

/**
 * Env for a spawned wrapper: fresh HOME, CODEX_HOME and HARNESS_HOME, no CODEX_RUN* or GIT_* variable, stub codex first on PATH.
 * The fresh HOME also keeps the CLI's own install path (CODEX_CANDIDATES under HOME) empty, so every test
 * that sets no CODEX_BIN still reaches the PATH stub, never a codex installed on this machine.
 */
function cleanEnv(extra = {}) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith('CODEX_RUN') || k.startsWith('GIT_')) delete env[k];
  delete env.CODEX_BIN;
  // an inherited HARNESS_HOME (the developer's harness home) never reaches a spawned wrapper
  delete env.HARNESS_HOME;
  env.HARNESS_HOME = tmpDir('codex-run-harness-home-');
  // Git sets GIT_DIR, GIT_WORK_TREE and an absolute GIT_INDEX_FILE inside hooks; a suite run from a
  // hook would otherwise write its fixture repos into the caller's repository. Only hermetic ones stay.
  env.GIT_CONFIG_GLOBAL = os.devNull;
  env.GIT_CONFIG_NOSYSTEM = '1';
  env.HOME = tmpDir('codex-run-home-');
  env.CODEX_HOME = tmpDir('codex-run-codexhome-');
  env.PATH = [GUARD_DIR, env.PATH].filter(Boolean).join(path.delimiter);
  // the timeout cases run in seconds; the floor has its own case
  env.CODEX_RUN_TIMEOUT_FLOOR = '0';
  return { ...env, ...extra };
}

/** An executable fake codex in its own temp dir (outside any repo under test). */
function fakeCodex(script) {
  const file = path.join(tmpDir('codex-run-fake-'), 'fake-codex.sh');
  fs.writeFileSync(file, script, { mode: 0o755 });
  return file;
}

test('table rows route by task, never the global default', () => {
  assert.deepEqual(
    (({ model, effort, sandbox, mode }) => ({ model, effort, sandbox, mode }))(
      resolveRoute('review'),
    ),
    { model: CATALOG.default, effort: 'high', sandbox: 'read-only', mode: 'review' },
  );
  assert.equal(resolveRoute('plan-blind').effort, 'xhigh');
  // A kind that writes never runs below high — not from the table, the router or an override.
  for (const kind of ['implement-cold', 'fix-cold', 'docs']) {
    assert.equal(resolveRoute(kind).effort, 'high', kind);
    const routed = resolveRoute(kind, { routed: { model: CATALOG.router, effort: 'low' } });
    assert.equal(routed.effort, 'high', kind);
    assert.match(routed.notes.join(' '), /below the write floor/);
    assert.equal(resolveRoute(kind, { override: { effort: 'medium' } }).effort, 'high', kind);
    assert.equal(resolveRoute(kind, { override: { effort: 'xhigh' } }).effort, 'xhigh', kind);
  }
  // Read-only kinds keep their low rows (the router, lane-a).
  assert.equal(resolveRoute('lane-a').effort, 'medium');
  assert.equal(resolveRoute('route').effort, 'low');
  assert.equal(resolveRoute('adversarial').effort, 'high');
  assert.equal(resolveRoute('adversarial', { critical: true }).effort, 'xhigh');
  assert.equal(resolveRoute('adversarial-frontier').model, CATALOG.frontier);
  assert.equal(resolveRoute('implement-cold').sandbox, 'workspace-write');
  assert.throws(() => resolveRoute('challenge'), /unknown kind "challenge"/);
});

test('the clamp bounds a router answer: ultra, frontier and a writable sandbox are not for sale', () => {
  const r = resolveRoute('investigate', {
    routed: { model: CATALOG.frontier, effort: 'ultra', sandbox: 'workspace-write' },
  });
  assert.equal(r.model, CATALOG.default);
  assert.equal(r.effort, 'xhigh');
  assert.equal(r.sandbox, 'read-only');
  assert.equal(r.notes.length, 3);

  const lifted = resolveRoute('investigate', {
    routed: { model: CATALOG.frontier, effort: 'ultra' },
    allowFrontier: true,
    allowUltra: true,
  });
  assert.equal(lifted.model, CATALOG.frontier);
  assert.equal(lifted.effort, 'ultra');

  assert.equal(
    resolveRoute('auto', { routed: { model: 'gpt-9', effort: 'huge' } }).model,
    CATALOG.default,
  );
  assert.equal(resolveRoute('auto', { routed: { model: 'gpt-9', effort: 'huge' } }).effort, 'high');
  assert.equal(
    resolveRoute('docs', { override: { model: CATALOG.router, effort: 'ultra' }, allowUltra: true })
      .effort,
    'max',
  );
});

test('max needs --allow-max: an override or a routed max drops to xhigh with a note', () => {
  const dropped = resolveRoute('investigate', { override: { effort: 'max' } });
  assert.equal(dropped.effort, 'xhigh');
  assert.match(dropped.notes.join(' '), /max needs --allow-max -> xhigh/);
  const routed = resolveRoute('investigate', { routed: { model: CATALOG.default, effort: 'max' } });
  assert.equal(routed.effort, 'xhigh');
  assert.match(routed.notes.join(' '), /max needs --allow-max -> xhigh/);
  // Lifted by --allow-max, or by --allow-ultra, which implies it.
  for (const lift of [{ allowMax: true }, { allowUltra: true }]) {
    const r = resolveRoute('investigate', { override: { effort: 'max' }, ...lift });
    assert.equal(r.effort, 'max', JSON.stringify(lift));
    assert.deepEqual(r.notes, []);
  }
  // Nothing below max is touched.
  assert.equal(resolveRoute('investigate', { override: { effort: 'xhigh' } }).effort, 'xhigh');
});

test('parseArgs takes --allow-max as a flag', () => {
  assert.equal(parseArgs(['investigate', '--allow-max']).flags.has('allow-max'), true);
});

test('parseArgs --status: no kind, only --out, --cwd and --sample-ms (default 5000), and the env is not read', () => {
  assert.deepEqual(parseArgs(['--status']), { status: true, out: null, cwd: null, sampleMs: 5000 });
  assert.deepEqual(
    parseArgs(['--status', '--out', 'v.md', '--cwd', '/w', '--sample-ms', '0'], { CODEX_RUN: 'of' }),
    { status: true, out: 'v.md', cwd: '/w', sampleMs: 0 },
  );
  assert.equal(parseArgs(['--out', 'v.md', '--status']).out, 'v.md');
  assert.throws(() => parseArgs(['investigate', '--status']), /--status takes no kind \(got "investigate"\)/);
  assert.throws(() => parseArgs(['--status', '--dry-run']), /--status takes only --out, --cwd and --sample-ms, not --dry-run/);
  assert.throws(() => parseArgs(['--status', '--out']), /--out needs a value/);
  for (const value of ['abc', '-1', 'Infinity', '9999999999'])
    assert.throws(() => parseArgs(['--status', '--sample-ms', value]), /--sample-ms must be/);
  assert.throws(() => parseArgs(['investigate', '--sample-ms', '10']), /unknown option --sample-ms/);
  assert.equal(parseArgs(['investigate']).status, undefined);
});

test('an explicit override beats the router answer', () => {
  const r = resolveRoute('auto', {
    routed: { model: CATALOG.router, effort: 'low' },
    override: { effort: 'high' },
  });
  assert.equal(r.model, CATALOG.router);
  assert.equal(r.effort, 'high');
});

const ok = [
  '{"type":"thread.started","thread_id":"t-1"}',
  '{"type":"turn.started"}',
  '{"type":"item.completed","item":{"id":"item_0","type":"agent_message","text":"done"}}',
  '{"type":"turn.completed","usage":{"input_tokens":28629,"cached_input_tokens":20000,"output_tokens":40,"reasoning_output_tokens":7}}',
].join('\n');

// Shape captured from codex-cli 0.162.0 with `-m gpt-nope` (exit 1).
const refused = [
  '{"type":"thread.started","thread_id":"t-2"}',
  '{"type":"item.completed","item":{"id":"item_0","type":"error","message":"Model metadata for `gpt-nope` not found. Defaulting to fallback metadata"}}',
  '{"type":"turn.started"}',
  '{"type":"error","message":"{\\"status\\":400,\\"error\\":{\\"message\\":\\"The \'gpt-nope\' model is not supported when using Codex with a ChatGPT account.\\"}}"}',
  '{"type":"turn.failed","error":{"message":"The \'gpt-nope\' model is not supported when using Codex with a ChatGPT account."}}',
].join('\n');

test('parseEvents sums usage and separates errors from warnings', () => {
  const e = parseEvents(ok);
  assert.equal(e.threadId, 't-1');
  assert.deepEqual(e.usage, {
    input: 28629,
    cached: 20000,
    output: 40,
    reasoning: 7,
    total: 28669,
  });
  assert.equal(e.failed, false);

  const f = parseEvents(refused);
  assert.equal(f.failed, true);
  assert.equal(f.warnings.length, 1);
  assert.match(f.errors[0], /gpt-nope' model is not supported/);
});

test('classify: a verdict counts only when non-empty and error-free, whatever the exit code', () => {
  assert.equal(classify({ exitCode: 0, events: parseEvents(ok), verdict: 'P1: …' }).exit, EXIT.ok);
  assert.equal(
    classify({ exitCode: 0, events: parseEvents(ok), verdict: '  \n' }).exit,
    EXIT.failed,
  );
  assert.equal(
    classify({ exitCode: 1, events: parseEvents(refused), verdict: '' }).exit,
    EXIT.failed,
  );
  // The old failure: usage limit printed, exit 0.
  const limit = parseEvents(
    '{"type":"error","message":"You\'ve hit your usage limit. Try again at Oct 7th, 2026 8:15 AM."}',
  );
  const c = classify({ exitCode: 0, events: limit, verdict: '' });
  assert.equal(c.exit, EXIT.unavailable);
  assert.match(c.reason, /usage limit/);
  assert.equal(
    classify({
      exitCode: 0,
      events: parseEvents(''),
      verdict: '',
      stderr: 'ERROR: refresh token was revoked',
    }).exit,
    EXIT.unavailable,
  );
  // A verdict that quotes the words "usage limit" (Codex reading our skill files) is not a failure.
  assert.equal(
    classify({
      exitCode: 0,
      events: parseEvents(ok),
      verdict: 'the skill says: usage limit → fallback',
    }).exit,
    EXIT.ok,
  );
});

test('lastRateLimits reads the newest weekly reading from a rollout', () => {
  const line = (pct) =>
    JSON.stringify({
      type: 'event_msg',
      payload: {
        type: 'token_count',
        rate_limits: {
          primary: { used_percent: pct, window_minutes: 10080, resets_at: 1792649583 },
          secondary: null,
          plan_type: 'prolite',
        },
      },
    });
  const l = lastRateLimits(
    [line(25), '{"type":"event_msg","payload":{"type":"agent_message"}}', line(27)].join('\n'),
  );
  assert.deepEqual(l, {
    usedPercent: 27,
    windowMinutes: 10080,
    resetsAt: 1792649583,
    planType: 'prolite',
  });
  assert.equal(lastRateLimits('{"type":"session_meta"}'), null);
});

test('budget guard reserves non-essential kinds past the threshold, never the decorrelated checks', () => {
  const now = 1_000;
  const high = { usedPercent: 90, resetsAt: 2_000 };
  assert.equal(budgetDecision(resolveRoute('implement-cold'), high, { now }).run, false);
  assert.match(budgetDecision(resolveRoute('plan-blind'), high, { now }).reason, /90% ≥ 85%/);
  assert.equal(budgetDecision(resolveRoute('adversarial'), high, { now }).run, true);
  assert.equal(budgetDecision(resolveRoute('review'), high, { now }).run, true);
  assert.equal(
    budgetDecision(resolveRoute('implement-cold'), { usedPercent: 84, resetsAt: 2_000 }, { now })
      .run,
    true,
  );
  // A reading from a window that has already reset does not count.
  assert.equal(
    budgetDecision(resolveRoute('implement-cold'), { usedPercent: 99, resetsAt: 500 }, { now }).run,
    true,
  );
  assert.equal(budgetDecision(resolveRoute('implement-cold'), null, { now }).run, true);
});

test('a CLI argument error (stderr only, no events) is quoted in the failure reason', () => {
  const c = classify({
    exitCode: 2,
    events: parseEvents(''),
    verdict: '',
    stderr: "error: the argument '--base <BRANCH>' cannot be used with '[PROMPT]'\n\nUsage: …",
  });
  assert.equal(c.exit, EXIT.failed);
  assert.match(
    c.reason,
    /codex exit 2\): error: the argument '--base <BRANCH>' cannot be used with '\[PROMPT\]'/,
  );
});

test('F1: an interrupted review is a failed verdict even after turn.completed', () => {
  for (const verdict of [
    'Review was interrupted',
    '  review WAS interrupted. Please run it again.\n',
    'Review was interrupted: reviewer failed',
  ]) {
    const c = classify({ exitCode: 0, events: parseEvents(ok), verdict, mode: 'review' });
    assert.equal(c.exit, EXIT.failed);
    assert.match(c.reason, /interrupted review: ".*interrupted/i);
  }
  assert.equal(
    classify({
      exitCode: 0,
      events: parseEvents(ok),
      verdict: 'The code handles "Review was interrupted".',
      mode: 'review',
    }).exit,
    EXIT.ok,
  );
});

test('F2: completed turns recover retry errors and retain them as warnings', () => {
  for (const message of ['Reconnecting… 1/5', 'rate limit while reconnecting']) {
    const events = parseEvents(`${JSON.stringify({ type: 'error', message })}\n${ok}`);
    const c = classify({ exitCode: 0, events, verdict: 'No findings.' });
    assert.equal(c.exit, EXIT.ok);
    assert.ok(c.reason.includes(`warnings: ${message}`));
    const failed = parseEvents(
      `${JSON.stringify({ type: 'error', message })}\n${ok}\n${JSON.stringify({ type: 'turn.failed', error: { message: 'failed after completion' } })}`,
    );
    assert.notEqual(
      classify({ exitCode: 1, events: failed, verdict: 'stale verdict' }).exit,
      EXIT.ok,
    );
    assert.notEqual(
      classify({
        exitCode: 1,
        events: parseEvents(JSON.stringify({ type: 'error', message })),
        verdict: 'partial verdict',
      }).exit,
      EXIT.ok,
    );
  }
});

test('F3: budget readings use the later rollout mtime or ledger at', () => {
  const old = { limits: { usedPercent: 2 }, observedAt: Date.parse('2026-10-16T00:00:00Z') };
  const recent = { limits: { usedPercent: 98 }, observedAt: Date.parse('2026-10-17T00:00:00Z') };
  assert.deepEqual(freshestLimits(recent, old), recent.limits);
  assert.deepEqual(freshestLimits(old, recent), recent.limits);
  assert.deepEqual(freshestLimits(null, recent), recent.limits);
  assert.deepEqual(freshestLimits(recent, null), recent.limits);
  assert.equal(freshestLimits(null, null), null);
});

test('F3: a resumed rollout in an old date directory beats a stale ledger', (t) => {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-limits-test-'));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const sessions = path.join(scratch, 'sessions');
  const oldDir = path.join(sessions, '2020', '01', '01');
  fs.mkdirSync(oldDir, { recursive: true });
  const file = path.join(oldDir, 'rollout.jsonl');
  fs.writeFileSync(
    file,
    JSON.stringify({
      payload: { rate_limits: { secondary: { used_percent: 98, window_minutes: 10080 } } },
    }),
  );
  fs.utimesSync(file, new Date('2026-10-17T00:00:00Z'), new Date('2026-10-17T00:00:00Z'));
  const ledger = path.join(scratch, 'ledger.jsonl');
  fs.writeFileSync(
    ledger,
    JSON.stringify({ at: '2026-10-16T00:00:00Z', limitsAfter: { usedPercent: 2 } }),
  );
  assert.equal(knownLimits(ledger, sessions).usedPercent, 98);
  fs.writeFileSync(
    ledger,
    JSON.stringify({ at: '2026-10-18T00:00:00Z', limitsAfter: { usedPercent: 99 } }),
  );
  assert.equal(knownLimits(ledger, sessions).usedPercent, 99);
  fs.rmSync(file);
  assert.equal(knownLimits(ledger, sessions).usedPercent, 99);
});

test('F4: weekly usage follows window duration rather than primary position', () => {
  const short = { used_percent: 2, window_minutes: 300, resets_at: 2000 };
  const weekly = { used_percent: 98, window_minutes: 10080, resets_at: 3000 };
  const reading = (primary, secondary) =>
    lastRateLimits(JSON.stringify({ payload: { rate_limits: { primary, secondary } } }));
  assert.deepEqual(reading(short, weekly), {
    usedPercent: 98,
    windowMinutes: 10080,
    resetsAt: 3000,
    planType: null,
  });
  assert.equal(reading(weekly, short).usedPercent, 98);
  assert.equal(reading(short, { ...weekly, window_minutes: 600 }).windowMinutes, 600);
  assert.equal(reading(null, weekly).usedPercent, 98);
});

test('F5: router answers require a successful exit and catalog model and effort', () => {
  const answer = { model: CATALOG.router, effort: 'low', reason: 'mechanical task' };
  assert.deepEqual(validateRouterAnswer(0, answer), answer);
  assert.equal(validateRouterAnswer(1, answer), null);
  assert.equal(validateRouterAnswer(0, { ...answer, model: 'gpt-nope' }), null);
  assert.equal(validateRouterAnswer(0, { ...answer, effort: 'huge' }), null);
  assert.equal(validateRouterAnswer(0, null), null);
});

// Fake children and virtual time exercise lifecycle failures without ever invoking Codex.
function fakeRun(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-run-test-'));
  t.after(() => fs.rmSync(scratch, { recursive: true, force: true }));
  const child = new EventEmitter();
  child.stdin = new EventEmitter();
  child.stdin.end = () => {};
  const signals = [];
  child.kill = (signal) => signals.push(signal);
  const result = runCodex([], {
    cwd: process.cwd(),
    stdin: '',
    logFile: path.join(scratch, 'out.log'),
    errFile: path.join(scratch, 'err.log'),
    timeoutMin: 1,
    spawnProcess: () => child,
  });
  return { child, signals, result };
}

test('F6: timeout escalates after 20 seconds and settles without close', async (t) => {
  const { child, signals, result } = fakeRun(t);
  t.mock.timers.tick(60_000);
  assert.deepEqual(signals, ['SIGTERM']);
  t.mock.timers.tick(19_999);
  assert.deepEqual(signals, ['SIGTERM']);
  t.mock.timers.tick(1);
  assert.deepEqual(signals, ['SIGTERM', 'SIGKILL']);
  t.mock.timers.tick(1_000);
  assert.equal((await result).timedOut, true);
  child.emit('close', null, 'SIGKILL');
});

test('F6: timeout state comes from the timer rather than the exit signal', async (t) => {
  const { child, signals, result } = fakeRun(t);
  t.mock.timers.tick(60_000);
  child.emit('close', 0, null);
  assert.equal((await result).timedOut, true);
  t.mock.timers.tick(30_000);
  assert.deepEqual(signals, ['SIGTERM']);
});

test('F6: an external SIGTERM is not a wrapper timeout', async (t) => {
  const { child, signals, result } = fakeRun(t);
  child.emit('close', null, 'SIGTERM');
  assert.equal((await result).timedOut, false);
  t.mock.timers.tick(90_000);
  assert.deepEqual(signals, []);
});

test('F7: review argv pins read-only sandbox and the clamped review model', () => {
  const route = resolveRoute('review', { override: { model: CATALOG.frontier, effort: 'ultra' } });
  const argv = codexArgv(route, { base: 'HEAD', flags: new Set(['network']) }, 'review.md');
  assert.deepEqual(argv, [
    'exec',
    'review',
    '--base',
    'HEAD',
    '-c',
    'sandbox_mode="read-only"',
    '-c',
    `review_model="${CATALOG.default}"`,
    '-m',
    CATALOG.default,
    '-c',
    'model_reasoning_effort="xhigh"',
    '--json',
    '-o',
    'review.md',
  ]);
});

test('F8: zero parent review usage is null and prints tokens=?', () => {
  const zero = parseEvents(
    '{"type":"turn.completed","usage":{"input_tokens":0,"output_tokens":0}}',
  ).usage;
  assert.equal(runUsage('review', zero), null);
  assert.equal(formatTokens(runUsage('review', zero)?.total ?? null), '?');
  assert.equal(runUsage('exec', zero), zero);
  assert.equal(runUsage('review', parseEvents(ok).usage).total, 28669);
});

test('F9: invalid threshold and timeout flags are usage errors', () => {
  for (const value of ['abc', 'NaN', 'Infinity', '0', '-1', '101', '']) {
    assert.throws(() => parseArgs(['docs', '--threshold', value]), /--threshold/);
  }
  for (const value of ['abc', 'NaN', 'Infinity', '0', '-1', '', '999999999']) {
    assert.throws(() => parseArgs(['docs', '--timeout-min', value]), /--timeout-min/);
  }
  for (const flag of ['--threshold', '--timeout-min']) {
    const res = spawnSync(process.execPath, [RUNNER, 'docs', flag, 'abc', '--dry-run'], {
      encoding: 'utf8',
      cwd: os.tmpdir(),
      env: cleanEnv(),
    });
    assert.equal(res.status, EXIT.usage);
    assert.ok(res.stderr.includes(flag));
  }
  assert.equal(parseArgs(['docs', '--threshold', '100', '--timeout-min', '0.5'], { CODEX_RUN_TIMEOUT_FLOOR: '0' }).timeoutMin, 0.5);
  assert.equal(parseArgs(['docs', '--threshold', '1']).threshold, 1);
});

test('a --timeout-min under 20 is raised to 20 and named on stderr; 20 and over, and the default 45, stay', () => {
  const a = parseArgs(['docs', '--timeout-min', '9']);
  assert.equal(a.timeoutMin, 20);
  assert.equal(a.timeoutRaisedFrom, 9);
  assert.equal(parseArgs(['docs', '--timeout-min', '20']).timeoutRaisedFrom, undefined);
  assert.equal(parseArgs(['docs', '--timeout-min', '30']).timeoutMin, 30);
  assert.equal(parseArgs(['docs']).timeoutMin, 45);
  assert.equal(parseArgs(['docs', '--timeout-min', '9'], { CODEX_RUN_TIMEOUT_FLOOR: '' }).timeoutMin, 20, 'empty is unset');
  assert.equal(parseArgs(['docs', '--timeout-min', '9'], { CODEX_RUN_TIMEOUT_FLOOR: 'x' }).timeoutMin, 20, 'a bad value is unset');
  assert.equal(parseArgs(['docs', '--timeout-min', '9'], { CODEX_RUN_TIMEOUT_FLOOR: '1e9' }).timeoutMin, 20, 'a floor past a Node timer is unset');
  const dir = tmpDir('codex-run-floor-');
  fs.writeFileSync(path.join(dir, 'p.md'), 'task');
  const res = runWrapper(dir, ['adversarial', '--prompt', 'p.md', '--out', 'v.md', '--timeout-min', '9', '--dry-run'], { CODEX_RUN_TIMEOUT_FLOOR: '' });
  assert.equal(res.status, EXIT.ok, res.stderr);
  assert.match(res.stderr, /^codex-run: --timeout-min 9 raised to 20: .*run_in_background/m);
  assert.equal(runWrapper(dir, ['adversarial', '--prompt', 'p.md', '--out', 'v.md', '--dry-run'], { CODEX_RUN_TIMEOUT_FLOOR: '' }).stderr.includes('raised'), false);
});

test('F10: reserved auto and routed kinds never call the router', async () => {
  const limits = { usedPercent: 98, resetsAt: Date.now() / 1000 + 3600 };
  for (const argv of [['auto'], ['investigate', '--route']]) {
    const plan = await planRun(parseArgs(argv), limits, () =>
      assert.fail('reserved task spent a router call'),
    );
    assert.equal(plan.budget.run, false);
    assert.equal(plan.route.model, CATALOG.default);
  }
  const answer = { model: CATALOG.router, effort: 'low', reason: 'small' };
  assert.equal(
    (await planRun(parseArgs(['auto']), null, async () => answer)).route.model,
    answer.model,
  );
  assert.equal(
    (
      await planRun(parseArgs(['auto', '--dry-run']), null, () =>
        assert.fail('dry run called router'),
      )
    ).budget.run,
    true,
  );
});

test('F11: missing codex binary is unavailable with its exact path', async (t) => {
  const { child, result } = fakeRun(t);
  child.emit('error', Object.assign(new Error('not found'), { code: 'ENOENT' }));
  const res = await result;
  assert.equal(res.code, 127);
  assert.equal(res.spawnError, 'ENOENT');
  assert.deepEqual(
    classify({
      exitCode: res.code,
      spawnError: res.spawnError,
      binary: '/missing/codex',
      events: parseEvents(''),
      verdict: '',
    }),
    {
      outcome: 'unavailable',
      exit: EXIT.unavailable,
      reason: 'codex binary not found: /missing/codex',
    },
  );
  assert.equal(
    classify({
      exitCode: 127,
      spawnError: 'EACCES',
      binary: '/denied/codex',
      events: parseEvents(''),
      verdict: '',
    }).exit,
    EXIT.failed,
  );
});

test('run through a symlinked path the wrapper still runs (it used to exit 0 silently)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-run-link-'));
  const link = path.join(dir, 'scripts');
  fs.symlinkSync(path.dirname(RUNNER), link);
  try {
    const res = spawnSync(
      process.execPath,
      [path.join(link, 'codex-run.mjs'), 'docs', '--threshold', 'abc', '--dry-run'],
      { encoding: 'utf8', env: cleanEnv() },
    );
    assert.equal(res.status, EXIT.usage);
    assert.ok(res.stderr.includes('--threshold'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('an interrupted review caused by quota is unavailable, not "fix the call"', () => {
  const events = parseEvents(
    '{"type":"error","message":"You\'ve hit your usage limit."}\n{"type":"turn.completed","usage":{}}',
  );
  assert.equal(
    classify({
      exitCode: 0,
      events,
      verdict: 'Review was interrupted. Please re-run.',
      mode: 'review',
    }).exit,
    EXIT.unavailable,
  );
  assert.equal(
    classify({
      exitCode: 0,
      events: parseEvents('{"type":"turn.completed","usage":{}}'),
      verdict: 'Review was interrupted.',
      mode: 'review',
    }).exit,
    EXIT.failed,
  );
});

test('CODEX_RUN: essential keeps only the decorrelated checks, off reserves everything', () => {
  const fresh = { usedPercent: 5, resetsAt: Date.now() / 1000 + 3600 };
  const run = (kind, mode) => budgetDecision(resolveRoute(kind), fresh, { mode }).run;
  for (const kind of ['review', 'adversarial', 'adversarial-frontier']) {
    assert.equal(run(kind, 'essential'), true, kind);
    assert.equal(run(kind, 'off'), false, kind);
  }
  for (const kind of ['implement-cold', 'docs', 'plan-blind', 'ui-review', 'auto']) {
    assert.equal(run(kind, 'essential'), false, kind);
    assert.equal(run(kind, 'on'), true, kind);
  }
  assert.match(
    budgetDecision(resolveRoute('review'), null, { mode: 'off' }).reason,
    /CODEX_RUN=off/,
  );
});

test('CODEX_RUN and CODEX_RUN_THRESHOLD come from env; a typo is a usage error, never "on"', async () => {
  assert.equal(parseArgs(['docs']).mode, 'on');
  assert.equal(parseArgs(['docs'], { CODEX_RUN: 'essential' }).mode, 'essential');
  assert.throws(() => parseArgs(['docs'], { CODEX_RUN: 'of' }), /CODEX_RUN must be one of/);
  assert.equal(parseArgs(['docs'], { CODEX_RUN_THRESHOLD: '70' }).threshold, 70);
  assert.equal(
    parseArgs(['docs', '--threshold', '90'], { CODEX_RUN_THRESHOLD: '70' }).threshold,
    90,
  );
  assert.throws(() => parseArgs(['docs'], { CODEX_RUN_THRESHOLD: 'x' }), /CODEX_RUN_THRESHOLD/);
  const plan = await planRun(parseArgs(['auto'], { CODEX_RUN: 'off' }), null, () =>
    assert.fail('switched-off run spent a router call'),
  );
  assert.equal(plan.budget.run, false);
});

test('CODEX_RUN=off: the wrapper exits 4 and writes a reserved ledger row', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-run-off-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'p.md'), 'x');
  const res = spawnSync(
    process.execPath,
    [RUNNER, 'review', '--base', 'HEAD', '--out', path.join(dir, 'v.md'), '--cwd', dir],
    {
      encoding: 'utf8',
      cwd: dir,
      env: cleanEnv({ CODEX_RUN: 'off', CODEX_BIN: '/nonexistent' }),
    },
  );
  assert.equal(res.status, EXIT.reserved);
  assert.match(res.stdout, /reserved kind=review — CODEX_RUN=off/);
  const row = JSON.parse(fs.readFileSync(path.join(dir, '.codex-runs/ledger.jsonl'), 'utf8'));
  assert.equal(row.outcome, 'reserved');
});

test('ui-review: screenshots attach one --image= each, before -m, and never swallow the stdin dash', () => {
  const route = resolveRoute('ui-review');
  assert.deepEqual(
    [route.model, route.effort, route.sandbox],
    [CATALOG.default, 'high', 'read-only'],
  );
  const a = parseArgs(['ui-review', '--image', '/s/390.png', '/s/1280.png', '--out', 'v.md']);
  assert.deepEqual(a.images, ['/s/390.png', '/s/1280.png']);
  const argv = codexArgv(route, { ...a, cwd: '/w' }, 'v.md');
  assert.equal(argv.at(-1), '-');
  const m = argv.indexOf('-m');
  assert.deepEqual(argv.slice(m - 2, m), ['--image=/s/390.png', '--image=/s/1280.png']);
  const res = spawnSync(
    process.execPath,
    [RUNNER, 'review', '--base', 'HEAD', '--image', RUNNER, '--out', 'v.md', '--dry-run'],
    { encoding: 'utf8', cwd: os.tmpdir(), env: cleanEnv() },
  );
  assert.equal(res.status, EXIT.usage);
  assert.match(res.stderr, /review takes no --image/);
});

test('parsePorcelainZ keeps a leading-space first entry and skips a rename source', () => {
  assert.deepEqual(parsePorcelainZ(' M apps/a.tsx\0R  new name.ts\0old.ts\0?? b.ts\0'), {
    'apps/a.tsx': ' M',
    'new name.ts': 'R ',
    'b.ts': '??',
  });
  assert.deepEqual(parsePorcelainZ(''), {});
});

test('worktreeLeftovers: status or content change counts, untouched earlier dirt does not', () => {
  const left = worktreeLeftovers({
    before: { 'y.ts': { status: ' M', hash: 'y1' }, 'z.ts': { status: ' M', hash: 'z1' } },
    after: {
      'y.ts': { status: ' M', hash: 'y1' },
      'z.ts': { status: ' M', hash: 'z2' },
      'a.ts': { status: ' M', hash: 'a1' },
    },
    headBefore: 'aaaaaaaaaaaa',
    headAfter: 'bbbbbbbbbbbb',
  });
  assert.deepEqual(left, {
    files: ['z.ts', 'a.ts'],
    dirtyBefore: ['z.ts'],
    commits: 'aaaaaaaaa..bbbbbbbbb',
  });
  assert.deepEqual(worktreeLeftovers({ before: {}, after: {}, headBefore: 'a', headAfter: 'a' }), {
    files: [],
    dirtyBefore: [],
    commits: null,
  });
});

test('a write run that dies mid-slice reports its leftovers, earlier dirt flagged, own files excluded', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-run-left-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = cleanEnv({ CODEX_RUN: 'on' });
  const sh = (...args) => spawnSync('git', args, { cwd: dir, encoding: 'utf8', env });
  const commit = (m) =>
    sh(
      '-c',
      'user.email=t@t',
      '-c',
      'user.name=t',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-q',
      '-m',
      m,
    );
  sh('init', '-q', '-b', 'main');
  for (const f of ['a.ts', 'y.ts', 'z.ts']) fs.writeFileSync(path.join(dir, f), 'base\n');
  const fake = path.join(dir, 'fake-codex.sh');
  // a.ts sorts first: its porcelain line starts with a space (the trimmed-first-line bug)
  fs.writeFileSync(
    fake,
    '#!/bin/sh\necho half >> a.ts\necho more >> z.ts\necho new > n.ts\necho quota >&2\nexit 1\n',
  );
  fs.chmodSync(fake, 0o755);
  fs.writeFileSync(path.join(dir, 'p.md'), 'slice');
  sh('add', '.');
  commit('base');
  fs.writeFileSync(path.join(dir, 'y.ts'), 'owner wip, untouched\n');
  fs.writeFileSync(path.join(dir, 'z.ts'), 'owner wip\n');
  const res = spawnSync(
    process.execPath,
    [RUNNER, 'implement-cold', '--prompt', 'p.md', '--out', path.join(dir, 'out/v.md')],
    { encoding: 'utf8', cwd: dir, env: { ...env, CODEX_BIN: fake } },
  );
  assert.notEqual(res.status, EXIT.ok);
  assert.match(res.stdout, /uncommitted=3 dirty-before=1/);
  const ledger = path.join(dir, '.codex-runs/ledger.jsonl');
  const row = JSON.parse(fs.readFileSync(ledger, 'utf8').trim().split('\n').at(-1));
  assert.deepEqual(row.leftovers.files.sort(), ['a.ts', 'n.ts', 'z.ts']);
  assert.deepEqual(row.leftovers.dirtyBefore, ['z.ts']);
});

test('usage: empty CODEX_RUN_THRESHOLD is unset; ui-review needs existing screenshots', () => {
  assert.equal(parseArgs(['docs'], { CODEX_RUN_THRESHOLD: '' }).threshold, 85);
  const run = (...args) =>
    spawnSync(
      process.execPath,
      [RUNNER, 'ui-review', '--prompt', RUNNER, '--out', 'v.md', ...args],
      {
        encoding: 'utf8',
        cwd: os.tmpdir(),
        env: cleanEnv(),
      },
    );
  let res = run();
  assert.equal(res.status, EXIT.usage);
  assert.match(res.stderr, /ui-review needs --image/);
  res = run('--image', '/nonexistent/390.png');
  assert.equal(res.status, EXIT.usage);
  assert.match(res.stderr, /does not exist/);
});

test('CATALOG is the only source of model names: every route and the router schema stay inside it', () => {
  assert.deepEqual(Object.keys(CATALOG).sort(), ['default', 'frontier', 'previous', 'router']);
  assert.deepEqual(MODELS, Object.values(CATALOG));
  assert.equal(new Set(MODELS).size, MODELS.length);
  for (const [kind, row] of Object.entries(ROUTES)) assert.ok(MODELS.includes(row.model), kind);
  assert.deepEqual(ROUTER_SCHEMA.properties.model.enum, MODELS);
  assert.deepEqual(RUN_MODES, ['on', 'essential', 'off']);
  // Only the frontier kind may use the frontier model out of the box.
  assert.deepEqual(
    Object.entries(ROUTES)
      .filter(([, row]) => row.model === CATALOG.frontier)
      .map(([kind]) => kind),
    ['adversarial-frontier'],
  );
});

test('the frontier model needs its own kind or --allow-frontier; the retired names are gone', () => {
  const clamped = resolveRoute('adversarial', { override: { model: CATALOG.frontier } });
  assert.equal(clamped.model, CATALOG.default);
  assert.match(clamped.notes.join(' '), /--allow-frontier/);
  assert.equal(
    resolveRoute('adversarial', { override: { model: CATALOG.frontier }, allowFrontier: true })
      .model,
    CATALOG.frontier,
  );
  assert.equal(parseArgs(['adversarial', '--allow-frontier']).flags.has('allow-frontier'), true);
  // Built from parts so this file never spells the retired names.
  const retired = 'astra';
  assert.throws(
    () => parseArgs(['adversarial', `--allow-${retired}`]),
    new RegExp(`unknown option --allow-${retired}`),
  );
  assert.throws(() => resolveRoute(`adversarial-${retired}`), /unknown kind/);
  assert.match(buildRouterPrompt('auto', 'x'), new RegExp(CATALOG.frontier));
  assert.match(buildRouterPrompt('auto', 'x'), /adversarial-frontier/);
});

/** Run the wrapper in a scratch dir; --dry-run unless the case needs a real run. */
function runWrapper(dir, args, env = {}) {
  return spawnSync(process.execPath, [RUNNER, ...args], {
    encoding: 'utf8',
    cwd: dir,
    env: cleanEnv(env),
  });
}

test('--dry-run spends nothing: default binary is `codex` on PATH, no ledger row, no verdict', () => {
  const dir = tmpDir('codex-run-dry-');
  fs.writeFileSync(path.join(dir, 'p.md'), 'task');
  const res = runWrapper(dir, ['adversarial', '--prompt', 'p.md', '--out', 'v.md', '--dry-run']);
  assert.equal(res.status, EXIT.ok, res.stderr);
  const plan = JSON.parse(res.stdout);
  assert.equal(plan.argv[0], 'codex');
  assert.equal(plan.route.model, CATALOG.default);
  assert.equal(plan.promptBytes, 4);
  assert.equal(fs.existsSync(path.join(dir, '.codex-runs')), false);
  assert.equal(fs.existsSync(path.join(dir, 'v.md')), false);
  const bin = runWrapper(
    dir,
    ['adversarial', '--prompt', 'p.md', '--out', 'v.md', '--dry-run'],
    { CODEX_BIN: '/elsewhere/codex' },
  );
  assert.equal(JSON.parse(bin.stdout).argv[0], '/elsewhere/codex');
});

test('codexBinary: CODEX_BIN, then the CLI install paths under HOME, then codex on PATH', () => {
  assert.ok(CODEX_CANDIDATES.length > 0 && CODEX_CANDIDATES.every((c) => !c.startsWith('/')));
  const first = `/h/u/${CODEX_CANDIDATES[0]}`;
  const present = (...files) => (p) => files.includes(p);
  // CODEX_BIN wins over a present candidate.
  assert.equal(codexBinary({ CODEX_BIN: '/x/codex' }, '/h/u', present(first)), '/x/codex');
  // A present candidate beats PATH.
  assert.equal(codexBinary({}, '/h/u', present(first)), first);
  // No candidate present: PATH.
  assert.equal(codexBinary({}, '/h/u', present()), 'codex');
  // An empty CODEX_BIN reads as unset, both ways.
  assert.equal(codexBinary({ CODEX_BIN: '' }, '/h/u', present(first)), first);
  assert.equal(codexBinary({ CODEX_BIN: '' }, '/h/u', present()), 'codex');
  // Candidates are tried in order, under the home directory given.
  const seen = [];
  codexBinary({}, '/h/u', (p) => (seen.push(p), false));
  assert.deepEqual(seen, CODEX_CANDIDATES.map((c) => `/h/u/${c}`));
});

test('--dry-run runs the CLI installed under HOME before a codex shim on PATH; CODEX_BIN beats both', () => {
  const dir = tmpDir('codex-run-installed-');
  fs.writeFileSync(path.join(dir, 'p.md'), 'task');
  const home = tmpDir('codex-run-installed-home-');
  const installed = path.join(home, CODEX_CANDIDATES[0]);
  fs.mkdirSync(path.dirname(installed), { recursive: true });
  // Only records a call; the run is a dry run, so it is never called.
  fs.writeFileSync(installed, `#!/bin/sh\necho "$@" >> "${GUARD_MARKER}"\nexit 1\n`, { mode: 0o755 });
  const args = ['adversarial', '--prompt', 'p.md', '--out', 'v.md', '--dry-run'];
  const res = runWrapper(dir, args, { HOME: home });
  assert.equal(res.status, EXIT.ok, res.stderr);
  assert.equal(JSON.parse(res.stdout).argv[0], installed);
  const bin = runWrapper(dir, args, { HOME: home, CODEX_BIN: '/elsewhere/codex' });
  assert.equal(JSON.parse(bin.stdout).argv[0], '/elsewhere/codex');
  // A candidate that is not executable is passed over.
  fs.chmodSync(installed, 0o644);
  assert.equal(JSON.parse(runWrapper(dir, args, { HOME: home }).stdout).argv[0], 'codex');
});

test('--dry-run --effort max prints xhigh; with --allow-max it prints max', () => {
  const dir = tmpDir('codex-run-allowmax-');
  fs.writeFileSync(path.join(dir, 'p.md'), 'task');
  const args = ['investigate', '--prompt', 'p.md', '--out', 'v.md', '--dry-run', '--effort', 'max'];
  const clamped = runWrapper(dir, args);
  assert.equal(clamped.status, EXIT.ok, clamped.stderr);
  assert.equal(JSON.parse(clamped.stdout).route.effort, 'xhigh');
  const lifted = runWrapper(dir, [...args, '--allow-max']);
  assert.equal(lifted.status, EXIT.ok, lifted.stderr);
  assert.equal(JSON.parse(lifted.stdout).route.effort, 'max');
});

test('a missing codex binary exits 3 (unavailable) and writes an unavailable ledger row', () => {
  const dir = tmpDir('codex-run-missing-');
  fs.writeFileSync(path.join(dir, 'p.md'), 'task');
  const missing = path.join(dir, 'no-such-codex');
  const res = runWrapper(
    dir,
    ['investigate', '--prompt', 'p.md', '--out', path.join(dir, 'v.md'), '--cwd', dir],
    { CODEX_BIN: missing },
  );
  assert.equal(res.status, EXIT.unavailable, res.stdout + res.stderr);
  assert.match(res.stdout, /codex-run: unavailable kind=investigate/);
  assert.ok(res.stdout.includes(`codex binary not found: ${missing}`));
  const row = JSON.parse(fs.readFileSync(path.join(dir, '.codex-runs/ledger.jsonl'), 'utf8'));
  assert.equal(row.outcome, 'unavailable');
});

/** A CODEX_HOME whose one rollout reads `percent` of a weekly window that resets in an hour. */
function rolloutHome(percent) {
  const codexHome = tmpDir('codex-run-budget-home-');
  const day = path.join(codexHome, 'sessions', '2030', '01', '01');
  fs.mkdirSync(day, { recursive: true });
  fs.writeFileSync(
    path.join(day, 'rollout.jsonl'),
    JSON.stringify({
      payload: {
        rate_limits: {
          primary: {
            used_percent: percent,
            window_minutes: 10080,
            resets_at: Math.floor(Date.now() / 1000) + 3600,
          },
        },
      },
    }),
  );
  return codexHome;
}

test('the budget guard reads CODEX_HOME rollouts: past the threshold non-essential kinds exit 4, essential ones run', () => {
  const dir = tmpDir('codex-run-budget-');
  // between the threshold (85) and SWITCH_PERCENT (90): past 90 every kind switches family instead
  const codexHome = rolloutHome(88);
  fs.writeFileSync(path.join(dir, 'p.md'), 'task');
  const args = (kind) => [kind, '--prompt', 'p.md', '--out', path.join(dir, 'v.md'), '--cwd', dir];
  const reserved = runWrapper(dir, args('docs'), { CODEX_HOME: codexHome });
  assert.equal(reserved.status, EXIT.reserved, reserved.stdout + reserved.stderr);
  assert.match(reserved.stdout, /reserved kind=docs — weekly 88% ≥ 85%/);
  // Essential kinds are never reserved by the guard.
  for (const kind of ['adversarial', 'adversarial-frontier']) {
    const plan = runWrapper(dir, [...args(kind), '--dry-run'], { CODEX_HOME: codexHome });
    assert.equal(plan.status, EXIT.ok, plan.stderr);
    assert.equal(JSON.parse(plan.stdout).budget.run, true, kind);
  }
  // A higher threshold lets the same reading through.
  const raised = runWrapper(dir, [...args('docs'), '--threshold', '100', '--dry-run'], {
    CODEX_HOME: codexHome,
  });
  assert.equal(JSON.parse(raised.stdout).budget.run, true);
});

test('past SWITCH_PERCENT every kind switches family, the essential ones included; 90% exactly does not; a reset window runs; CODEX_RUN still wins', () => {
  const now = 1_000;
  const at = (usedPercent, resetsAt = 2_000) => ({ usedPercent, resetsAt });
  assert.equal(SWITCH_PERCENT, 90);
  for (const kind of ['review', 'adversarial', 'adversarial-frontier', 'docs', 'investigate']) {
    assert.deepEqual(budgetDecision(resolveRoute(kind), at(91), { now }), { run: false, switch: true, reason: 'weekly 91% > 90%' }, kind);
  }
  // a threshold above 90 never keeps Codex past it
  assert.equal(budgetDecision(resolveRoute('docs'), at(95), { now, threshold: 100 }).switch, true);
  // 90% exactly: the essential kinds run, the others are reserved at the 85 threshold, nothing switches
  for (const kind of ['review', 'adversarial', 'adversarial-frontier']) {
    assert.deepEqual(budgetDecision(resolveRoute(kind), at(90), { now }), { run: true }, kind);
  }
  const reserved = budgetDecision(resolveRoute('docs'), at(90), { now });
  assert.deepEqual([reserved.run, reserved.switch], [false, undefined]);
  assert.match(reserved.reason, /90% ≥ 85%/);
  // a window that has reset since the reading runs
  assert.deepEqual(budgetDecision(resolveRoute('review'), at(134, 500), { now }), { run: true });
  // the owner's switch comes first
  const off = budgetDecision(resolveRoute('review'), at(134), { now, mode: 'off' });
  assert.deepEqual([off.run, off.switch], [false, undefined]);
  assert.match(off.reason, /CODEX_RUN=off/);
  const essential = budgetDecision(resolveRoute('docs'), at(134), { now, mode: 'essential' });
  assert.deepEqual([essential.run, essential.switch], [false, undefined]);
  assert.match(essential.reason, /CODEX_RUN=essential/);
});

test('claudeArgs: each codex-run flag maps to its claude-run form, or names the first that has none', () => {
  const mapped = (...argv) => {
    const a = parseArgs(argv);
    a.cwd = '/r';
    return claudeArgs(a);
  };
  const review = mapped('review', '--base', 'main', '--out', 'v.md');
  assert.deepEqual(review, ['review', '--out', 'v.md', '--cwd', '/r', '--base', 'main', '--timeout-min', '45']);
  // the flags that steer only Codex (its guard, router and clamp) carry nothing
  const adversarial = mapped('adversarial', '--prompt', 'p.md', '--out', 'v.md', '--critical', '--effort', 'xhigh', '--allow-frontier', '--allow-max', '--allow-ultra', '--route', '--threshold', '70', '--timeout-min', '30', '--dry-run');
  assert.deepEqual(adversarial, ['adversarial', '--prompt', 'p.md', '--out', 'v.md', '--cwd', '/r', '--effort', 'xhigh', '--critical', '--dry-run', '--timeout-min', '30']);
  // what it maps, claude-run's own parser takes
  for (const argv of [review, adversarial]) assert.doesNotThrow(() => claudeParseArgs(argv, {}), argv.join(' '));
  // claude-run's efforts carry; every other Codex effort has no claude-run form
  for (const effort of EFFORTS) {
    const out = mapped('investigate', '--prompt', 'p.md', '--out', 'v.md', '--effort', effort);
    if (CLAUDE_EFFORTS.includes(effort)) assert.ok(Array.isArray(out) && out.includes(effort), effort);
    else assert.deepEqual(out, { missing: 'effort' }, effort);
  }
  const base = ['investigate', '--prompt', 'p.md', '--out', 'v.md'];
  assert.deepEqual(mapped(...base, '--model', CATALOG.default), { missing: 'model' });
  assert.deepEqual(mapped(...base, '--rules-for', 'a.ts'), { missing: 'rules-for' });
  assert.deepEqual(mapped(...base, '--image', 'shot.png'), { missing: 'image' });
  assert.deepEqual(mapped('implement-cold', '--prompt', 'p.md', '--out', 'v.md', '--network'), { missing: 'network' });
});

/** A wrapper fixture whose claude-run.mjs records its argv, cwd and an env value to `record`, then exits 7. */
function switchFixture() {
  const repo = wrapperFixture();
  fs.writeFileSync(
    path.join(repo, 'scripts/claude-run.mjs'),
    "import fs from 'node:fs';\nfs.writeFileSync(process.env.SWITCH_RECORD, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd() }));\nprocess.exit(7);\n",
  );
  return repo;
}

/** cleanEnv with no host marker but `host`'s: claude-run-core's hostCheck reads the host from these. */
function hostEnv(host, extra) {
  const env = cleanEnv(extra);
  for (const k of Object.keys(env)) if (['CLAUDECODE', 'HARNESS_HOST', 'CODEX_THREAD_ID', 'CODEX_SANDBOX'].includes(k) || k.startsWith('ZCODE_')) delete env[k];
  return { ...env, ...host };
}

function switchRun(repo, dir, kindArgs, host) {
  const record = path.join(dir, 'claude-run.json');
  const res = spawnSync(process.execPath, [path.join(repo, 'scripts/codex-run.mjs'), ...kindArgs, '--out', path.join(dir, 'v.md'), '--cwd', dir], {
    encoding: 'utf8',
    cwd: dir,
    env: hostEnv(host, { CODEX_HOME: rolloutHome(134), CODEX_BIN: '/nonexistent/codex', SWITCH_RECORD: record }),
  });
  const rows = fs.existsSync(path.join(dir, '.codex-runs/ledger.jsonl'))
    ? fs.readFileSync(path.join(dir, '.codex-runs/ledger.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    : [];
  return { res, rows, called: fs.existsSync(record) ? JSON.parse(fs.readFileSync(record, 'utf8')) : null };
}

test('at 134% on a host that is not Claude Code, review and adversarial switch to claude-run: its exit code, one switched row, never Codex', () => {
  const repo = switchFixture();
  const dir = tmpDir('codex-run-switch-');
  fs.writeFileSync(path.join(dir, 'p.md'), 'task');
  const review = switchRun(repo, dir, ['review', '--base', 'HEAD'], { CODEX_THREAD_ID: 't-1' });
  assert.equal(review.res.status, 7, review.res.stdout + review.res.stderr);
  assert.equal(review.res.stdout, 'codex-run: switched kind=review to claude-run — weekly 134% > 90%\n');
  assert.deepEqual(review.called, { argv: ['review', '--out', path.join(dir, 'v.md'), '--cwd', dir, '--base', 'HEAD', '--timeout-min', '45'], cwd: dir });
  assert.deepEqual(review.rows.map((r) => [r.kind, r.outcome, r.reason]), [['review', 'switched', 'weekly 134% > 90%']]);
  fs.rmSync(path.join(dir, 'claude-run.json'));
  const adversarial = switchRun(repo, dir, ['adversarial', '--prompt', 'p.md', '--critical'], { CODEX_THREAD_ID: 't-1' });
  assert.equal(adversarial.res.status, 7, adversarial.res.stdout + adversarial.res.stderr);
  assert.match(adversarial.res.stdout, /^codex-run: switched kind=adversarial to claude-run — weekly 134% > 90%$/m);
  assert.deepEqual(adversarial.called.argv.slice(0, 3), ['adversarial', '--prompt', 'p.md']);
  assert.ok(adversarial.called.argv.includes('--critical'));
  assert.deepEqual(adversarial.rows.at(-1).outcome, 'switched');
});

test('at 134% under Claude Code, for a kind claude-run has no route for, or a flag it has no form for: the degraded line, exit 4, one switched row, nothing spawned', () => {
  const repo = switchFixture();
  const dir = tmpDir('codex-run-degraded-');
  fs.writeFileSync(path.join(dir, 'p.md'), 'task');
  const cases = [
    [['review', '--base', 'HEAD'], { CLAUDECODE: '1' }, 'review', 'Claude Code host'],
    [['docs', '--prompt', 'p.md'], { CODEX_THREAD_ID: 't-1' }, 'docs', 'no claude-run route'],
    [['investigate', '--prompt', 'p.md', '--model', CATALOG.default], { CODEX_THREAD_ID: 't-1' }, 'investigate', '--model has no claude-run form'],
  ];
  for (const [args, host, kind, why] of cases) {
    const { res, rows, called } = switchRun(repo, dir, args, host);
    assert.equal(res.status, EXIT.reserved, res.stdout + res.stderr);
    assert.equal(res.stdout, `codex-run: switched kind=${kind} to Claude (degraded) — weekly 134% > 90% (${why})\n`);
    assert.equal(called, null, `claude-run ran for ${kind}`);
    assert.deepEqual([rows.at(-1).kind, rows.at(-1).outcome, rows.at(-1).reason], [kind, 'switched', 'weekly 134% > 90%']);
  }
  assert.equal(fs.readFileSync(path.join(dir, '.codex-runs/ledger.jsonl'), 'utf8').trim().split('\n').length, cases.length);
});

/**
 * A repo-shaped fixture: the shipped wrapper and the lib modules it loads (the core, the snapshot
 * module, the bindings loader, and claude-run's core with the host core it reads past SWITCH_PERCENT)
 * copied to <repo>/scripts, nothing else: no claude-run.mjs unless a test writes one.
 */
function wrapperFixture({ resolver } = {}) {
  const repo = tmpDir('codex-run-rules-');
  fs.mkdirSync(path.join(repo, 'scripts/lib'), { recursive: true });
  fs.copyFileSync(RUNNER, path.join(repo, 'scripts/codex-run.mjs'));
  for (const lib of ['codex-run-core.mjs', 'snapshot-tree.mjs', 'bindings.mjs', 'claude-run-core.mjs', 'harness-host-core.mjs'])
    fs.copyFileSync(fileURLToPath(new URL(`./${lib}`, import.meta.url)), path.join(repo, 'scripts/lib', lib));
  fs.writeFileSync(path.join(repo, 'task.md'), 'the task');
  if (resolver !== undefined)
    fs.writeFileSync(path.join(repo, 'scripts/check-agent-docs.mjs'), resolver);
  return repo;
}

function dryRunInFixture(repo, extra, env = {}) {
  return spawnSync(
    process.execPath,
    [
      path.join(repo, 'scripts/codex-run.mjs'),
      'adversarial',
      '--prompt',
      'task.md',
      '--out',
      'v.md',
      '--dry-run',
      ...extra,
    ],
    { encoding: 'utf8', cwd: repo, env: cleanEnv(env) },
  );
}

test('--rules-for appends the resolver-selected rule files to the prompt', () => {
  const rule = '# Rule\nAlways validate input at the boundary.\n';
  // The stub proves the call shape: it fails unless argv[2] is the configured flag.
  const repo = wrapperFixture({
    resolver:
      "if (process.argv[2] !== '--rules-for') process.exit(9);\nconsole.log('rules/area.md');\n",
  });
  fs.mkdirSync(path.join(repo, 'rules'));
  fs.writeFileSync(path.join(repo, 'rules/area.md'), rule);
  const without = JSON.parse(dryRunInFixture(repo, []).stdout);
  const withRules = dryRunInFixture(repo, ['--rules-for', 'src/a.ts', 'src/b.ts']);
  assert.equal(withRules.status, EXIT.ok, withRules.stderr);
  const added = JSON.parse(withRules.stdout).promptBytes - without.promptBytes;
  // The section carries the rule file's whole text plus its heading.
  assert.ok(added >= Buffer.byteLength(rule) + 'rules/area.md'.length, `added ${added} bytes`);
  assert.ok(added < Buffer.byteLength(rule) + 400, `added ${added} bytes`);
});

// Under harness v14 the wrapper lives in the runtime (<runtime>/templates/scripts) and runs for a
// repository elsewhere: the resolver and the rule files are the repository's, and it runs there.
function dryRunFrom(runtime, repo, extra) {
  return spawnSync(
    process.execPath,
    [path.join(runtime, 'scripts/codex-run.mjs'), 'adversarial', '--prompt', 'task.md', '--out', 'v.md', '--dry-run', ...extra],
    { encoding: 'utf8', cwd: repo, env: cleanEnv() },
  );
}

function runtimeRepo({ resolver } = {}) {
  const repo = tmpDir('codex-run-rules-repo-');
  fs.writeFileSync(path.join(repo, 'task.md'), 'the task');
  fs.writeFileSync(path.join(repo, 'repo-marker'), '');
  fs.mkdirSync(path.join(repo, 'rules'));
  fs.writeFileSync(path.join(repo, 'rules/area.md'), '# Rule\nAlways validate input at the boundary.\n');
  if (resolver !== undefined) {
    fs.mkdirSync(path.join(repo, 'scripts'));
    fs.writeFileSync(path.join(repo, 'scripts/check-agent-docs.mjs'), resolver);
  }
  return repo;
}

// Prints rules/area.md only when run in the repository (the marker is there, never in the runtime).
const IN_REPO = "import fs from 'node:fs';\nif (!fs.existsSync('repo-marker')) process.exit(9);\nconsole.log('rules/area.md');\n";

test('--rules-for from a runtime copy: the repository\'s own resolver runs, in the repository', () => {
  const runtime = wrapperFixture({ resolver: 'process.exit(7);\n' });
  const repo = runtimeRepo({ resolver: IN_REPO });
  const without = JSON.parse(dryRunFrom(runtime, repo, []).stdout);
  const withRules = dryRunFrom(runtime, repo, ['--rules-for', 'src/a.ts']);
  assert.equal(withRules.status, EXIT.ok, withRules.stderr);
  assert.ok(JSON.parse(withRules.stdout).promptBytes - without.promptBytes >= Buffer.byteLength('# Rule\nAlways validate input at the boundary.\n'));
});

test('--rules-for from a runtime copy with no resolver in the repository: the runtime\'s runs, in the repository', () => {
  const runtime = wrapperFixture({ resolver: IN_REPO });
  const repo = runtimeRepo();
  const without = JSON.parse(dryRunFrom(runtime, repo, []).stdout);
  const withRules = dryRunFrom(runtime, repo, ['--rules-for', 'src/a.ts']);
  assert.equal(withRules.status, EXIT.ok, withRules.stderr);
  assert.ok(JSON.parse(withRules.stdout).promptBytes - without.promptBytes >= Buffer.byteLength('# Rule\nAlways validate input at the boundary.\n'));
  const none = dryRunFrom(wrapperFixture(), repo, ['--rules-for', 'src/a.ts']);
  assert.equal(none.status, EXIT.usage);
  assert.match(none.stderr, /--rules-for needs the rule resolver scripts\/check-agent-docs\.mjs \(not found in /);
});

test('--rules-for with a resolver that selects nothing leaves the prompt unchanged', () => {
  const repo = wrapperFixture({ resolver: '' });
  const without = JSON.parse(dryRunInFixture(repo, []).stdout);
  const withRules = JSON.parse(dryRunInFixture(repo, ['--rules-for', 'src/a.ts']).stdout);
  assert.equal(withRules.promptBytes, without.promptBytes);
});

test('--rules-for without the resolver is a usage error, never a silent skip', () => {
  const repo = wrapperFixture();
  const res = dryRunInFixture(repo, ['--rules-for', 'src/a.ts']);
  assert.equal(res.status, EXIT.usage);
  assert.match(res.stderr, /--rules-for needs the rule resolver scripts\/check-agent-docs\.mjs/);
  // Without --rules-for the same fixture runs fine: the resolver is only needed on request.
  assert.equal(dryRunInFixture(repo, []).status, EXIT.ok);
});

test('--rules-for puts the rule file text in the prompt: the prompt grows by exactly the rule bytes', () => {
  // The first test above cannot tell the text from the section header; this one differences two
  // runs that share every header byte and differ only in the rule body.
  const body = 'RULE-SENTINEL ' + 'x'.repeat(200);
  const promptBytes = (ruleText) => {
    const repo = wrapperFixture({ resolver: "console.log('rules/area.md');\n" });
    fs.mkdirSync(path.join(repo, 'rules'));
    fs.writeFileSync(path.join(repo, 'rules/area.md'), ruleText);
    const res = dryRunInFixture(repo, ['--rules-for', 'src/a.ts']);
    assert.equal(res.status, EXIT.ok, res.stderr);
    return JSON.parse(res.stdout).promptBytes;
  };
  assert.equal(promptBytes(body) - promptBytes(''), Buffer.byteLength(body));
});

test('the rule resolver runs on the wrapper\'s own node, never the `node` on PATH', () => {
  // A machine whose PATH `node` is another version (a version manager, a shim) must not run it.
  const shimDir = tmpDir('codex-run-nodeshim-');
  const marker = path.join(shimDir, 'node-was-called');
  fs.writeFileSync(path.join(shimDir, 'node'), `#!/bin/sh\necho "$@" >> "${marker}"\nexit 1\n`, {
    mode: 0o755,
  });
  const rule = '# Rule\nAlways validate input at the boundary.\n';
  const repo = wrapperFixture({ resolver: "console.log('rules/area.md');\n" });
  fs.mkdirSync(path.join(repo, 'rules'));
  fs.writeFileSync(path.join(repo, 'rules/area.md'), rule);
  const without = JSON.parse(dryRunInFixture(repo, []).stdout);
  // cleanEnv's extra replaces PATH whole, so the codex stub (GUARD_DIR) stays first.
  const PATH = [GUARD_DIR, shimDir, process.env.PATH].filter(Boolean).join(path.delimiter);
  const res = dryRunInFixture(repo, ['--rules-for', 'src/a.ts'], { PATH });
  assert.equal(res.status, EXIT.ok, res.stderr);
  assert.ok(JSON.parse(res.stdout).promptBytes - without.promptBytes >= Buffer.byteLength(rule));
  assert.equal(fs.existsSync(marker), false, 'the resolver ran on the PATH node');
});

test('the prompt reaches codex on stdin, byte for byte', () => {
  const dir = tmpDir('codex-run-stdin-');
  const prompt = 'line one of the task\nline two\n';
  fs.writeFileSync(path.join(dir, 'p.md'), prompt);
  // Copies stdin into the -o verdict file; a wrapper that sends nothing leaves an empty verdict.
  const fake = fakeCodex(
    '#!/bin/sh\nwhile [ $# -gt 0 ]; do [ "$1" = "-o" ] && out="$2"; shift; done\ncat > "$out"\nexit 0\n',
  );
  const verdict = path.join(dir, 'v.md');
  const res = runWrapper(
    dir,
    ['investigate', '--prompt', 'p.md', '--out', verdict, '--cwd', dir],
    { CODEX_BIN: fake },
  );
  assert.equal(res.status, EXIT.ok, res.stdout + res.stderr);
  assert.equal(fs.readFileSync(verdict, 'utf8'), prompt);
});

test('a run that outlives --timeout-min is failed, with a ledger row that says it timed out', () => {
  const dir = tmpDir('codex-run-timeout-');
  fs.writeFileSync(path.join(dir, 'p.md'), 'task');
  const fake = fakeCodex('#!/bin/sh\nexec sleep 30\n');
  const startedAt = Date.now();
  const res = runWrapper(
    dir,
    ['investigate', '--prompt', 'p.md', '--out', path.join(dir, 'v.md'), '--cwd', dir, '--timeout-min', '0.01'],
    { CODEX_BIN: fake },
  );
  assert.ok(Date.now() - startedAt < 15_000, 'the wrapper did not stop the sleeping codex');
  assert.equal(res.status, EXIT.failed, res.stdout + res.stderr);
  assert.match(res.stdout, /timed out after 0\.01 min/);
  const row = JSON.parse(fs.readFileSync(path.join(dir, '.codex-runs/ledger.jsonl'), 'utf8'));
  assert.equal(row.outcome, 'failed');
  assert.match(row.reason, /timed out after 0\.01 min/);
});

// A fake model that starts a grandchild (`sleep 62`) and never exits by itself. Its pid goes to $PIDFILE.
const GRANDCHILD = '#!/bin/sh\nsleep 62 &\necho $! > "$PIDFILE"\nwait\n';

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms = 8_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleepMs(50)) if (fn()) return true;
  return fn();
}
const readPid = (file) => (fs.existsSync(file) ? Number(fs.readFileSync(file, 'utf8')) || 0 : 0);

// On a loaded machine the timeout can fire before the fake model has started its grandchild, which
// proves nothing; each such run is retried with a longer timeout, and one with a grandchild must kill it.
const GROUP_TIMEOUTS_MIN = ['0.02', '0.05', '0.2'];

test('a timed-out run takes the model\'s whole process group with it: no grandchild survives', async () => {
  for (const timeoutMin of GROUP_TIMEOUTS_MIN) {
    const dir = tmpDir('codex-run-group-');
    fs.writeFileSync(path.join(dir, 'p.md'), 'task');
    const pidFile = path.join(dir, 'grandchild.pid');
    const fake = fakeCodex(GRANDCHILD);
    try {
      const res = runWrapper(
        dir,
        ['investigate', '--prompt', 'p.md', '--out', path.join(dir, 'v.md'), '--cwd', dir, '--timeout-min', timeoutMin],
        { CODEX_BIN: fake, PIDFILE: pidFile },
      );
      assert.equal(res.status, EXIT.failed, res.stdout + res.stderr);
      assert.ok(res.stdout.includes(`timed out after ${timeoutMin} min`), res.stdout);
      const pid = readPid(pidFile);
      if (!pid) continue;
      assert.equal(await until(() => !alive(pid)), true, `grandchild ${pid} survived the timeout`);
      return;
    } finally {
      const pid = readPid(pidFile);
      if (pid) {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          /* already gone */
        }
      }
    }
  }
  assert.fail(`the fake model never started its grandchild within ${GROUP_TIMEOUTS_MIN.at(-1)} min`);
});

test('SIGTERM to the wrapper itself reaches the model\'s process group first', async () => {
  const dir = tmpDir('codex-run-group-term-');
  fs.writeFileSync(path.join(dir, 'p.md'), 'task');
  const pidFile = path.join(dir, 'grandchild.pid');
  const fake = fakeCodex(GRANDCHILD);
  const wrapper = spawn(
    process.execPath,
    [RUNNER, 'investigate', '--prompt', 'p.md', '--out', path.join(dir, 'v.md'), '--cwd', dir, '--timeout-min', '5'],
    { cwd: dir, env: cleanEnv({ CODEX_BIN: fake, PIDFILE: pidFile }), stdio: 'ignore', detached: true },
  );
  const exited = new Promise((resolve) => wrapper.on('exit', resolve));
  try {
    assert.equal(await until(() => readPid(pidFile) > 0), true, 'the fake model never started its grandchild');
    const pid = readPid(pidFile);
    process.kill(wrapper.pid, 'SIGTERM');
    await Promise.race([exited, sleepMs(10_000)]);
    assert.equal(await until(() => !alive(pid)), true, `grandchild ${pid} survived the wrapper's SIGTERM`);
  } finally {
    try {
      process.kill(-wrapper.pid, 'SIGKILL');
    } catch {
      /* already gone */
    }
    const pid = readPid(pidFile);
    if (pid) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        /* already gone */
      }
    }
  }
});

test('every run carries HARNESS_ROLE=executor in the model\'s env, whatever the caller had', () => {
  const dir = tmpDir('codex-run-role-');
  fs.writeFileSync(path.join(dir, 'p.md'), 'task');
  const fake = fakeCodex(
    '#!/bin/sh\nwhile [ $# -gt 0 ]; do [ "$1" = "-o" ] && out="$2"; shift; done\ncat > /dev/null\necho "role=$HARNESS_ROLE" > "$out"\nexit 0\n',
  );
  const verdict = path.join(dir, 'v.md');
  const res = runWrapper(
    dir,
    ['investigate', '--prompt', 'p.md', '--out', verdict, '--cwd', dir],
    { CODEX_BIN: fake, HARNESS_ROLE: 'session' },
  );
  assert.equal(res.status, EXIT.ok, res.stdout + res.stderr);
  assert.equal(fs.readFileSync(verdict, 'utf8'), 'role=executor\n');
});

test('the ledger of a linked worktree run lands in the main checkout, not the worktree', () => {
  const root = tmpDir('codex-run-wt-');
  const main = path.join(root, 'main');
  const linked = path.join(root, 'linked');
  fs.mkdirSync(main);
  const env = cleanEnv();
  const git = (cwd, ...args) => {
    const r = spawnSync(
      'git',
      ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args],
      { cwd, env, encoding: 'utf8' },
    );
    assert.equal(r.status, 0, r.stderr);
  };
  git(main, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(main, 'p.md'), 'task');
  git(main, 'add', '.');
  git(main, 'commit', '-q', '-m', 'base');
  git(main, 'worktree', 'add', '-q', '-b', 'side', linked);
  const fake = fakeCodex('#!/bin/sh\necho nope >&2\nexit 1\n');
  const res = spawnSync(
    process.execPath,
    [RUNNER, 'investigate', '--prompt', path.join(main, 'p.md'), '--out', path.join(root, 'v.md'), '--cwd', linked],
    { encoding: 'utf8', cwd: root, env: { ...env, CODEX_BIN: fake } },
  );
  assert.notEqual(res.status, EXIT.ok, res.stdout + res.stderr);
  assert.equal(fs.existsSync(path.join(main, '.codex-runs/ledger.jsonl')), true);
  assert.equal(fs.existsSync(path.join(linked, '.codex-runs')), false);
  const row = JSON.parse(fs.readFileSync(path.join(main, '.codex-runs/ledger.jsonl'), 'utf8'));
  assert.equal(row.cwd, linked);
});

test('a read-only run\'s ledger row records the tree it read and the branch; a write run\'s row does not', () => {
  const root = tmpDir('codex-run-snap-');
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo);
  const env = cleanEnv({ CODEX_RUN: 'on' });
  const git = (...args) => {
    const r = spawnSync(
      'git',
      ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args],
      { cwd: repo, env, encoding: 'utf8' },
    );
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  git('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, '.gitignore'), '.codex-runs/\n');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'base\n');
  fs.writeFileSync(path.join(repo, 'p.md'), 'task');
  git('add', '.');
  git('commit', '-q', '-m', 'base');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'edited after the commit\n');
  fs.writeFileSync(path.join(repo, 'new.txt'), 'untracked\n');
  const fake = fakeCodex('#!/bin/sh\necho nope >&2\nexit 1\n');
  const run = (kind) =>
    spawnSync(
      process.execPath,
      [RUNNER, kind, '--prompt', path.join(repo, 'p.md'), '--out', path.join(root, `${kind}.md`), '--cwd', repo],
      { encoding: 'utf8', cwd: root, env: { ...env, CODEX_BIN: fake } },
    );
  run('investigate');
  run('fix-cold');
  const rows = fs
    .readFileSync(path.join(repo, '.codex-runs/ledger.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l));
  assert.deepEqual(rows.map((r) => r.kind), ['investigate', 'fix-cold']);
  assert.match(rows[0].tree, /^[0-9a-f]{40}$/);
  assert.equal(rows[0].branch, 'main');
  assert.equal(git('cat-file', '-p', `${rows[0].tree}:a.txt`), 'edited after the commit');
  // Tracked files only: no reviewer's diff shows an untracked file, so the tree leaves it out.
  assert.equal(spawnSync('git', ['cat-file', '-e', `${rows[0].tree}:new.txt`], { cwd: repo, env }).status === 0, false);
  assert.equal('tree' in rows[1] || 'branch' in rows[1], false);
});

/**
 * A repository on branch `feature`, forked from `main` at `fork`, with `main` one commit further on
 * and a.txt edited in the working tree. `run(args, fake)` runs the wrapper there and returns the
 * ledger's last row.
 */
function landingRepo() {
  const root = tmpDir('codex-run-landing-');
  const repo = path.join(root, 'repo');
  fs.mkdirSync(repo);
  const env = cleanEnv({ CODEX_RUN: 'on' });
  const git = (...args) => {
    const r = spawnSync(
      'git',
      ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args],
      { cwd: repo, env, encoding: 'utf8' },
    );
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  git('init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(repo, '.gitignore'), '.codex-runs/\n');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'base\n');
  fs.writeFileSync(path.join(root, 'p.md'), 'task');
  git('add', '.');
  git('commit', '-q', '-m', 'base');
  const fork = git('rev-parse', 'HEAD');
  git('checkout', '-q', '-b', 'feature');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'feature\n');
  git('commit', '-q', '-am', 'feature');
  git('checkout', '-q', 'main');
  fs.writeFileSync(path.join(repo, 'b.txt'), 'main moved on\n');
  git('add', '.');
  git('commit', '-q', '-m', 'main');
  git('checkout', '-q', 'feature');
  fs.writeFileSync(path.join(repo, 'a.txt'), 'feature, uncommitted\n');
  const run = (args, fake) => {
    const res = spawnSync(
      process.execPath,
      [RUNNER, ...args, '--out', path.join(root, `${args[0]}.md`), '--cwd', repo],
      { encoding: 'utf8', cwd: root, env: { ...env, CODEX_BIN: fake } },
    );
    const rows = fs.readFileSync(path.join(repo, '.codex-runs/ledger.jsonl'), 'utf8').trim().split('\n');
    return { res, row: JSON.parse(rows.at(-1)) };
  };
  return { root, repo, git, fork, run };
}

test('a review row records baseTree, the tree of the merge base it diffed from, and treeAfter; other kinds do not', () => {
  const { root, git, fork, run } = landingRepo();
  const fake = fakeCodex('#!/bin/sh\ncat > /dev/null\necho nope >&2\nexit 1\n');
  const { row } = run(['review', '--base', 'main'], fake);
  assert.equal(row.kind, 'review');
  assert.equal(row.outcome, 'failed');
  assert.equal(row.baseTree, git('rev-parse', `${fork}^{tree}`));
  assert.notEqual(row.baseTree, git('rev-parse', 'main^{tree}'));
  assert.match(row.tree, /^[0-9a-f]{40}$/);
  // Taken again after the model exits, on a failed run too; the tree did not move.
  assert.equal(row.treeAfter, row.tree);
  assert.equal('treeMoved' in row, false);
  const { row: other } = run(['investigate', '--prompt', path.join(root, 'p.md')], fake);
  assert.equal(other.kind, 'investigate');
  assert.match(other.tree, /^[0-9a-f]{40}$/);
  assert.equal('baseTree' in other || 'treeAfter' in other || 'treeMoved' in other, false);
});

test('an adversarial run records its optional --base as baseTree, never on the codex command line', () => {
  const { root, git, run } = landingRepo();
  const argvFile = path.join(root, 'argv.txt');
  const fake = fakeCodex(`#!/bin/sh\nprintf '%s\\n' "$@" > "${argvFile}"\ncat > /dev/null\nexit 1\n`);
  const prompt = path.join(root, 'p.md');
  const mainTree = git('rev-parse', 'main^{tree}');
  for (const kind of ['adversarial', 'adversarial-frontier']) {
    const { row } = run([kind, '--prompt', prompt, '--base', 'main'], fake);
    assert.equal(row.kind, kind);
    assert.equal(row.baseTree, mainTree, kind);
    const argv = fs.readFileSync(argvFile, 'utf8').split('\n');
    assert.equal(argv.includes('--base') || argv.includes('main'), false, argv.join(' '));
  }
  // A tree id is a base too.
  assert.equal(run(['adversarial', '--prompt', prompt, '--base', mainTree], fake).row.baseTree, mainTree);
  const { row: without } = run(['adversarial', '--prompt', prompt], fake);
  assert.equal(without.baseTree, null);
  assert.equal(without.treeAfter, without.tree);
});

test('an adversarial run with --base appends its range for the model to read; without --base, or a review, appends none', () => {
  const { root, run } = landingRepo();
  // Copies stdin (the prompt as sent) into the -o verdict file.
  const fake = fakeCodex(
    '#!/bin/sh\nwhile [ $# -gt 0 ]; do [ "$1" = "-o" ] && out="$2"; shift; done\ncat > "$out"\necho \'{"type":"turn.completed","usage":{}}\'\nexit 0\n',
  );
  const prompt = path.join(root, 'p.md');
  const sent = (kind) => fs.readFileSync(path.join(root, `${kind}.md`), 'utf8');
  const { res, row } = run(['adversarial', '--prompt', prompt, '--base', 'main'], fake);
  assert.equal(res.status, EXIT.ok, res.stdout + res.stderr);
  const text = sent('adversarial');
  assert.ok(text.startsWith('task'), text);
  assert.ok(text.includes(`## The range this pass is recorded as reading`), text);
  assert.ok(text.includes(`from tree ${row.baseTree} to the working tree`), text);
  // main added b.txt, the feature edited a.txt: the range is both, whatever the brief named
  assert.ok(text.includes('\n- a.txt\n') && text.includes('\n- b.txt\n'), text);
  run(['adversarial', '--prompt', prompt], fake);
  assert.equal(sent('adversarial').includes('## The range'), false);
  run(['review', '--base', 'main'], fake);
  assert.equal(sent('review').includes('## The range'), false);
});

test('a tracked file edited while the model runs gives treeMoved: true, and treeAfter holds the edit', () => {
  const { root, git, repo, run } = landingRepo();
  // Edits a tracked file mid-run, then answers with a verdict: an ok row whose tree moved.
  const fake = fakeCodex(
    '#!/bin/sh\nwhile [ $# -gt 0 ]; do [ "$1" = "-o" ] && out="$2"; shift; done\ncat > /dev/null\necho during >> a.txt\necho "No findings." > "$out"\necho \'{"type":"turn.completed","usage":{}}\'\nexit 0\n',
  );
  const { res, row } = run(['adversarial', '--prompt', path.join(root, 'p.md'), '--base', 'main'], fake);
  assert.equal(res.status, EXIT.ok, res.stdout + res.stderr);
  assert.equal(row.outcome, 'ok');
  assert.equal(row.treeMoved, true);
  assert.notEqual(row.treeAfter, row.tree);
  assert.equal(git('cat-file', '-p', `${row.tree}:a.txt`), 'feature, uncommitted');
  assert.equal(git('cat-file', '-p', `${row.treeAfter}:a.txt`), 'feature, uncommitted\nduring');
  assert.equal(fs.readFileSync(path.join(repo, 'a.txt'), 'utf8'), 'feature, uncommitted\nduring\n');
});

test('RECORDS is the state file and the step ledger, the default run-gates.sh names too', () => {
  assert.equal(RECORDS.source, String.raw`(^|\/)[^/]+\.(state\.md|steps\.jsonl)$`);
  for (const p of ['u1.state.md', 'docs/harness/units/u1.state.md', '.review-work/u1.steps.jsonl', 'a/b/x.steps.jsonl'])
    assert.ok(RECORDS.test(p), p);
  for (const p of ['state.md.bak', 'src/state.mdx', 'u1.state.md/x.ts', 'steps.jsonl.tmp', '.state.md', 'src/core/engine.ts', 'u1.steps.json'])
    assert.ok(!RECORDS.test(p), p);
});

test('movedBeyondRecords: only a path outside RECORDS moves a tree; a list git could not give moves it too', () => {
  assert.equal(movedBeyondRecords([]), false);
  assert.equal(movedBeyondRecords(['docs/harness/u1.state.md', 'docs/harness/u1.steps.jsonl']), false);
  assert.equal(movedBeyondRecords(['docs/harness/u1.state.md', 'src/core/engine.ts']), true);
  assert.equal(movedBeyondRecords(['a.txt']), true);
  assert.equal(movedBeyondRecords(null), true);
  assert.equal(movedBeyondRecords(undefined), true);
  // a project's widened RECORDS is the second argument
  assert.equal(movedBeyondRecords(['docs/plan.md'], /(^|\/)plan\.md$/), false);
});

test('a records file edited while the model runs leaves treeMoved off; a records edit beside a code edit sets it', () => {
  const { root, git, repo, run } = landingRepo();
  fs.mkdirSync(path.join(repo, 'docs'));
  fs.writeFileSync(path.join(repo, 'docs/u1.state.md'), 'state\n');
  fs.writeFileSync(path.join(repo, 'docs/u1.steps.jsonl'), '{"step":"1"}\n');
  git('add', 'docs');
  git('commit', '-q', '-m', 'records');
  // Appends to both records mid-run (and, with EDIT_CODE set, to a.txt), then answers with a verdict.
  const fake = fakeCodex(
    '#!/bin/sh\nwhile [ $# -gt 0 ]; do [ "$1" = "-o" ] && out="$2"; shift; done\ncat > /dev/null\necho "8 review r1" >> docs/u1.state.md\necho \'{"step":"8"}\' >> docs/u1.steps.jsonl\n[ -n "$EDIT_CODE" ] && echo during >> a.txt\necho "No findings." > "$out"\necho \'{"type":"turn.completed","usage":{}}\'\nexit 0\n',
  );
  const prompt = path.join(root, 'p.md');
  const { res, row } = run(['adversarial', '--prompt', prompt, '--base', 'main'], fake);
  assert.equal(res.status, EXIT.ok, res.stdout + res.stderr);
  assert.equal(row.outcome, 'ok');
  assert.notEqual(row.treeAfter, row.tree, 'the records moved the tree');
  assert.equal('treeMoved' in row, false, 'a records-only move still counts at landing');
  assert.equal(git('cat-file', '-p', `${row.treeAfter}:docs/u1.state.md`), 'state\n8 review r1');
  // the same records edit beside a code edit: the reviewer did not read what lands
  const fakeCode = path.join(root, 'fake-code.sh');
  fs.writeFileSync(fakeCode, `#!/bin/sh\nEDIT_CODE=1 exec "${fake}" "$@"\n`, { mode: 0o755 });
  const { row: moved } = run(['adversarial', '--prompt', prompt, '--base', 'main'], fakeCode);
  assert.equal(moved.outcome, 'ok');
  assert.equal(moved.treeMoved, true);
});

/** Dirent-shaped entries as old Node 20.x returns them: `path` only, no `parentPath`. */
function rolloutEntries(t, entries) {
  t.mock.method(fs, 'readdirSync', () => entries);
}

test('rollouts are found on a Node whose Dirent has `path` but no `parentPath`', (t) => {
  const dir = tmpDir('codex-run-oldnode-');
  const sessions = path.join(dir, 'sessions');
  fs.mkdirSync(sessions);
  fs.writeFileSync(
    path.join(sessions, 'rollout.jsonl'),
    JSON.stringify({
      payload: { rate_limits: { secondary: { used_percent: 77, window_minutes: 10080 } } },
    }),
  );
  rolloutEntries(t, [{ name: 'rollout.jsonl', path: sessions, isFile: () => true }]);
  assert.equal(knownLimits(path.join(dir, 'no-ledger.jsonl'), sessions).usedPercent, 77);
});

test('an unreadable rollout entry means no reading, never a crash', (t) => {
  const dir = tmpDir('codex-run-oddentry-');
  rolloutEntries(t, [{ name: 'rollout.jsonl', isFile: () => true }]);
  assert.equal(knownLimits(path.join(dir, 'no-ledger.jsonl'), path.join(dir, 'sessions')), null);
});

test('a run with no CODEX_BIN reaches the PATH stub, proving the guard is first on PATH', () => {
  // An earlier test that let a run reach the PATH stub leaves the marker behind; fail here, not never.
  assert.equal(fs.existsSync(GUARD_MARKER), false, 'an earlier test called the PATH codex');
  const dir = tmpDir('codex-run-guardcheck-');
  fs.writeFileSync(path.join(dir, 'p.md'), 'task');
  const res = runWrapper(dir, [
    'investigate',
    '--prompt',
    'p.md',
    '--out',
    path.join(dir, 'v.md'),
    '--cwd',
    dir,
  ]);
  assert.equal(res.status, EXIT.failed, res.stdout + res.stderr);
  assert.match(fs.readFileSync(GUARD_MARKER, 'utf8'), /exec/);
  fs.rmSync(GUARD_MARKER); // deliberate: the closing test asserts nothing else called codex
});

// The safety filter's words, as a refused adversarial run's ledger row quoted them.
const CYBER = 'This content was flagged for possible cybersecurity risk. If this seems wrong, try rephrasing your request. If you are doing authorized security work that requires more cyber permissive safeguards, apply for access.';

test('classify: a safety-filter refusal is refused (exit 5), in a failed turn, an error event, an interrupted review or a turn that completed after it; a verdict that quotes it is ok', () => {
  const failedTurn = parseEvents(
    ['{"type":"thread.started","thread_id":"t-9"}', '{"type":"turn.started"}', JSON.stringify({ type: 'turn.failed', error: { message: CYBER } })].join('\n'),
  );
  const c = classify({ exitCode: 1, events: failedTurn, verdict: '' });
  assert.deepEqual([c.outcome, c.exit], ['refused', EXIT.refused]);
  assert.match(c.reason, /flagged for possible cybersecurity risk/);
  assert.equal(classify({ exitCode: 1, events: parseEvents(JSON.stringify({ type: 'error', message: CYBER })), verdict: '' }).outcome, 'refused');
  assert.equal(classify({ exitCode: 1, events: parseEvents(''), verdict: '', stderr: `ERROR: ${CYBER}` }).outcome, 'refused');
  const interrupted = parseEvents([JSON.stringify({ type: 'error', message: CYBER }), '{"type":"turn.completed","usage":{}}'].join('\n'));
  assert.equal(classify({ exitCode: 0, events: interrupted, verdict: 'Review was interrupted.', mode: 'review' }).exit, EXIT.refused);
  // a turn that completed after the filter turned it down: what it wrote is not the review asked for
  const completed = parseEvents([JSON.stringify({ type: 'error', message: CYBER }), '{"type":"turn.started"}', '{"type":"turn.completed","usage":{}}'].join('\n'));
  assert.equal(classify({ exitCode: 0, events: completed, verdict: 'No findings.' }).exit, EXIT.refused);
  assert.equal(classify({ exitCode: 0, events: parseEvents(ok), verdict: 'No findings.', stderr: `ERROR: ${CYBER}` }).exit, EXIT.refused);
  // an item error, which parseEvents keeps as a warning, in a turn that completed or a review it interrupted
  const item = parseEvents([JSON.stringify({ type: 'item.completed', item: { id: 'item_0', type: 'error', message: CYBER } }), '{"type":"turn.completed","usage":{}}'].join('\n'));
  assert.deepEqual(item.warnings, [CYBER]);
  const viaItem = classify({ exitCode: 0, events: item, verdict: 'No findings.' });
  assert.deepEqual([viaItem.outcome, viaItem.exit], ['refused', EXIT.refused]);
  assert.match(viaItem.reason, /^This content was flagged for possible cybersecurity risk/);
  assert.equal(classify({ exitCode: 0, events: item, verdict: 'Review was interrupted.', mode: 'review' }).exit, EXIT.refused);
  // the reason is the refusal's line, not a retry line before it
  const retried = parseEvents([JSON.stringify({ type: 'error', message: 'Reconnecting... 1/5 (stream disconnected)' }), JSON.stringify({ type: 'turn.failed', error: { message: CYBER } })].join('\n'));
  assert.match(classify({ exitCode: 1, events: retried, verdict: '' }).reason, /^This content was flagged for possible cybersecurity risk/);
  // an item error that is no refusal stays a warning on an ok verdict
  const meta = parseEvents([JSON.stringify({ type: 'item.completed', item: { id: 'item_0', type: 'error', message: 'Model metadata for `gpt-x` not found' } }), '{"type":"turn.completed","usage":{}}'].join('\n'));
  const warned = classify({ exitCode: 0, events: meta, verdict: 'No findings.' });
  assert.deepEqual([warned.outcome, warned.reason], ['ok', 'warnings: Model metadata for `gpt-x` not found']);
  // a finished verdict that quotes the filter's words (Codex reading this file) is a verdict
  assert.equal(classify({ exitCode: 0, events: parseEvents(ok), verdict: `the wrapper maps "${CYBER}" to refused` }).exit, EXIT.ok);
  // the codes stay distinct: a caller tells "rerun on Opus" from "take the fallback" by the exit alone
  assert.equal(new Set(Object.values(EXIT)).size, Object.keys(EXIT).length);
});

test('a refused run exits 5 with a refused ledger row and no verdict copy', () => {
  const dir = tmpDir('codex-run-refused-');
  fs.writeFileSync(path.join(dir, 'p.md'), 'task');
  const fake = fakeCodex(`#!/bin/sh\ncat > /dev/null\necho '${JSON.stringify({ type: 'turn.failed', error: { message: CYBER } })}'\nexit 1\n`);
  const res = runWrapper(dir, ['adversarial', '--prompt', 'p.md', '--out', path.join(dir, 'v.md'), '--cwd', dir], { CODEX_BIN: fake });
  assert.equal(res.status, EXIT.refused, res.stdout + res.stderr);
  assert.match(res.stdout, /^codex-run: refused kind=adversarial .* — This content was flagged for possible cybersecurity risk/m);
  const row = JSON.parse(fs.readFileSync(path.join(dir, '.codex-runs/ledger.jsonl'), 'utf8'));
  assert.equal(row.outcome, 'refused');
  assert.equal(row.verdictCopy, undefined);
  assert.equal(fs.existsSync(path.join(dir, '.codex-runs', 'verdicts')), false);
});

test("an ok run's verdict is copied beside the ledger and named in its row; it outlives --out, and a failed run keeps none", () => {
  const dir = tmpDir('codex-run-keep-');
  fs.writeFileSync(path.join(dir, 'p.md'), 'P1: the verdict text\n');
  // Copies stdin (the prompt) into the -o verdict file.
  const fake = fakeCodex('#!/bin/sh\nwhile [ $# -gt 0 ]; do [ "$1" = "-o" ] && out="$2"; shift; done\ncat > "$out"\nexit 0\n');
  const lastRow = () => JSON.parse(fs.readFileSync(path.join(dir, '.codex-runs/ledger.jsonl'), 'utf8').trim().split('\n').at(-1));
  const verdict = path.join(dir, 'v.md');
  const res = runWrapper(dir, ['investigate', '--prompt', 'p.md', '--out', verdict, '--cwd', dir], { CODEX_BIN: fake });
  assert.equal(res.status, EXIT.ok, res.stdout + res.stderr);
  const row = lastRow();
  assert.equal(row.verdictCopy, `verdicts/${row.run}-investigate.md`);
  assert.match(row.run, /^\d+-\d+$/);
  const copy = path.join(dir, '.codex-runs', row.verdictCopy);
  assert.equal(fs.readFileSync(copy, 'utf8'), 'P1: the verdict text\n');
  fs.rmSync(verdict);
  assert.equal(fs.readFileSync(copy, 'utf8'), 'P1: the verdict text\n', 'the copy went with --out');
  // A failed turn that wrote part of a verdict first: a copy is for an ok run only.
  const turnFailed = JSON.stringify({ type: 'turn.failed', error: { message: 'stream disconnected' } });
  const failing = fakeCodex(`#!/bin/sh\nwhile [ $# -gt 0 ]; do [ "$1" = "-o" ] && out="$2"; shift; done\ncat > /dev/null\necho "P0: half a verdict" > "$out"\necho '${turnFailed}'\nexit 1\n`);
  const bad = runWrapper(dir, ['investigate', '--prompt', 'p.md', '--out', path.join(dir, 'w.md'), '--cwd', dir], { CODEX_BIN: failing });
  assert.equal(bad.status, EXIT.failed, bad.stdout + bad.stderr);
  assert.equal(fs.readFileSync(path.join(dir, 'w.md'), 'utf8'), 'P0: half a verdict\n', 'the failed run wrote its --out');
  assert.equal(lastRow().verdictCopy, undefined);
  assert.deepEqual(fs.readdirSync(path.join(dir, '.codex-runs', 'verdicts')), [path.basename(copy)]);
});

test('a verdict copy never goes through a symlinked verdicts dir, a real one gets a regular file and no temp file, and a file there costs the run nothing', () => {
  const dir = tmpDir('codex-run-keep-link-');
  const elsewhere = tmpDir('codex-run-keep-elsewhere-');
  fs.writeFileSync(path.join(dir, 'p.md'), 'P1: the verdict text\n');
  const fake = fakeCodex('#!/bin/sh\nwhile [ $# -gt 0 ]; do [ "$1" = "-o" ] && out="$2"; shift; done\ncat > "$out"\nexit 0\n');
  const lastRow = () => JSON.parse(fs.readFileSync(path.join(dir, '.codex-runs/ledger.jsonl'), 'utf8').trim().split('\n').at(-1));
  fs.mkdirSync(path.join(dir, '.codex-runs'));
  fs.symlinkSync(elsewhere, path.join(dir, '.codex-runs', 'verdicts'));
  const res = runWrapper(dir, ['investigate', '--prompt', 'p.md', '--out', path.join(dir, 'v.md'), '--cwd', dir], { CODEX_BIN: fake });
  assert.equal(res.status, EXIT.ok, res.stdout + res.stderr);
  assert.equal(lastRow().verdictCopy, undefined);
  assert.deepEqual(fs.readdirSync(elsewhere), []);
  // A real verdicts dir: the copy is a regular file, renamed from a temp file that is gone.
  fs.rmSync(path.join(dir, '.codex-runs', 'verdicts'));
  fs.mkdirSync(path.join(dir, '.codex-runs', 'verdicts'));
  const res2 = runWrapper(dir, ['investigate', '--prompt', 'p.md', '--out', path.join(dir, 'w.md'), '--cwd', dir], { CODEX_BIN: fake });
  assert.equal(res2.status, EXIT.ok, res2.stdout + res2.stderr);
  const copy = path.join(dir, '.codex-runs', lastRow().verdictCopy);
  assert.equal(fs.lstatSync(copy).isFile(), true);
  assert.deepEqual(fs.readdirSync(path.join(dir, '.codex-runs', 'verdicts')), [path.basename(copy)]);
  // A file where the verdicts dir goes: the run still ends ok, with no copy.
  fs.rmSync(path.join(dir, '.codex-runs', 'verdicts'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.codex-runs', 'verdicts'), 'not a dir\n');
  const res3 = runWrapper(dir, ['investigate', '--prompt', 'p.md', '--out', path.join(dir, 'x.md'), '--cwd', dir], { CODEX_BIN: fake });
  assert.equal(res3.status, EXIT.ok, res3.stdout + res3.stderr);
  assert.equal(lastRow().verdictCopy, undefined);
});

test('no spawned run reached a codex binary other than a deliberately set CODEX_BIN', () => {
  assert.equal(fs.existsSync(GUARD_MARKER), false, 'a run called the PATH codex');
});
