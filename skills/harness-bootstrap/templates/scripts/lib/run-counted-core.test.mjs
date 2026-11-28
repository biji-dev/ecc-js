// harness-bootstrap run-counted tests (generated YYYY-MM-DD). Run: node --test scripts/lib/run-counted-core.test.mjs
// [M] mechanism (ships as-is): every test. Each kind's fixtures are real output, captured 2026-10-26:
// vitest 3.2.4 and 5.0.5, node 26.5.0 (TAP and spec reporters), pytest via uv, bun 1.3.6 and
// Playwright 1.58.2 (list reporter). Hermetic: the wrapper runs fake runners and node's own test
// runner on files in a temp directory.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { BAD_COUNTERS, KINDS, NOT_RUNNER, SUMMARY_STREAM, TURBO_WHY, explainNarrow, failedLines, failingTests, narrowArgv, nodeDirectiveMarkers, nodeOptionsProblem, parseArgs, parseSummary, stripAnsi, timingArgv, verdict } from './run-counted-core.mjs';

const WRAPPER = fileURLToPath(new URL('../run-counted.mjs', import.meta.url));
const ESC = '\u001b';
const STANDARD_KINDS = ['vitest', 'node', 'pytest', 'bun', 'playwright'];

// ---- the pure core

test('parseArgs reads the kind, the floor and the command after --; anything else is a usage error', () => {
  assert.deepEqual(parseArgs(['--kind', 'vitest', '--min', '12', '--', 'pnpm', '-s', 'test']), { kind: 'vitest', min: 12, cmd: 'pnpm', args: ['-s', 'test'] });
  // by membership: a project's own kind or flag is no failure here
  for (const k of STANDARD_KINDS) assert.ok(KINDS.includes(k), `${k} is not in KINDS`);
  assert.deepEqual(STANDARD_KINDS.map((k) => SUMMARY_STREAM[k]), ['stdout', 'stdout', 'stdout', 'stderr', 'stdout']);
  for (const k of KINDS) {
    assert.ok(['stdout', 'stderr'].includes(SUMMARY_STREAM[k]), `${k} has no summary stream`);
    assert.doesNotThrow(() => parseSummary(k, ''), `${k} has no parser`);
  }
  const usage = (argv, re) => assert.throws(() => parseArgs(argv), (e) => e.usage === true && re.test(e.message));
  usage(['--kind', 'vitest', '--min', '1', 'npm', 'test'], /missing `--`/);
  usage(['--kind', 'vitest', '--min', '1', '--'], /no command/);
  const named = (e) => e.message.startsWith('--kind must be one of: ') && e.message.slice(23).split(', ');
  assert.throws(() => parseArgs(['--kind', 'jest', '--min', '1', '--', 'jest']), (e) => e.usage === true && STANDARD_KINDS.every((k) => named(e).includes(k)));
  for (const min of [null, '0', '-3', '2.5', 'x']) usage(['--kind', 'bun', ...(min === null ? [] : ['--min', min]), '--', 'bun', 'test'], /--min must be an integer of 1 or more/);
  usage(['--kind', 'bun', '--kind', 'bun', '--min', '1', '--', 'bun', 'test'], /--kind given twice/);
  usage(['--kind', 'bun', '--min', '1', '--no-such-flag', '.', '--', 'bun', 'test'], /unknown option: --no-such-flag/);
  usage(['--kind', 'bun', '--min', '', '--', 'bun', 'test'], /--min needs a value/);
  for (const flag of ['--test-name-pattern=x', '--test-skip-pattern', '--test-only', '--test-shard=1/2']) usage(['--kind', 'node', '--min', '1', '--', 'node', '--test', flag, 'a.test.mjs'], /drops tests without counting them/);
  assert.equal(parseArgs(['--kind', 'vitest', '--min', '1', '--', 'vitest', 'run', '--test-name-pattern=x']).kind, 'vitest');
});

test('parseArgs reads the turbo-vitest kind and --max-skipped, an integer of 0 or more kept only when given; any other value is a usage error', () => {
  assert.ok(KINDS.includes('turbo-vitest'), 'turbo-vitest is not in KINDS');
  assert.equal(SUMMARY_STREAM['turbo-vitest'], 'stdout');
  const args = (...opts) => ['--kind', 'turbo-vitest', '--min', '1', ...opts, '--', 'bun', 'run', 'test'];
  assert.deepEqual(parseArgs(args('--max-skipped', '3')), { kind: 'turbo-vitest', min: 1, maxSkipped: 3, cmd: 'bun', args: ['run', 'test'] });
  // not given: no key, and the verdict's default of 0 holds the skips
  assert.equal(Object.hasOwn(parseArgs(args()), 'maxSkipped'), false);
  assert.equal(parseArgs(args('--max-skipped', '0')).maxSkipped, 0);
  assert.equal(parseArgs(args('--max-skipped', '57')).maxSkipped, 57);
  assert.equal(parseArgs(['--max-skipped', '3', '--kind', 'bun', '--min', '1', '--', 'bun', 'test']).maxSkipped, 3);
  const usage = (argv, re) => assert.throws(() => parseArgs(argv), (e) => e.usage === true && re.test(e.message));
  for (const v of ['-1', '1.5', 'x', '01', ' 3', '3 ', '1e3', '0x10']) usage(args('--max-skipped', v), /--max-skipped must be an integer of 0 or more/);
  usage(args('--max-skipped', ''), /--max-skipped needs a value/);
  usage(args('--max-skipped', '1', '--max-skipped', '2'), /--max-skipped given twice/);
  // node counts a skipped suite as a marker line, not a skip: only 0 applies to it
  usage(['--kind', 'node', '--min', '1', '--max-skipped', '1', '--', 'node', '--test'], /--max-skipped above 0 does not apply to the node kind/);
  assert.equal(parseArgs(['--kind', 'node', '--min', '1', '--max-skipped', '0', '--', 'node', '--test']).maxSkipped, 0);
});

test('NODE_OPTIONS with any --test flag stops the run, quoted or not', () => {
  assert.equal(nodeOptionsProblem({}), null);
  assert.equal(nodeOptionsProblem({ NODE_OPTIONS: '--max-old-space-size=4096' }), null);
  for (const v of ['--test-only', '"--test-name-pattern=a b"', '--enable-source-maps --test-shard=1/3']) assert.match(nodeOptionsProblem({ NODE_OPTIONS: v }), /NODE_OPTIONS holds a --test flag .*the command was not run/);
});

// vitest 5.0.5 (vitest 3.2.4 prints the same summary): a pass, a skip, a todo and a failure in two files.
const VITEST = [
  ' Test Files  1 failed | 1 passed (2)',
  '      Tests  1 failed | 1 passed | 1 skipped | 1 todo (4)',
  '   Start at  19:22:38',
  '   Duration  92ms (transform 48%, import 27%, tests 14%, worker 11%)',
].join('\n');

test('vitest: a skipped or todo file on the Test Files line fails the run unless --max-skipped allows skips; a failed file, a passed one and no line read as before', () => {
  // a file whose describe.skip has an empty body adds nothing to Tests and shows only on Test Files
  const hidden = ' Test Files  3 passed | 1 skipped (4)\n      Tests  40 passed (40)\n';
  const s = parseSummary('vitest', hidden);
  assert.equal(s.filesSkipped, 1);
  assert.deepEqual(verdict({ kind: 'vitest', min: 40, exitCode: 0, summary: s }).lines, [
    'run-counted: FAIL 1 test file(s) skipped or todo on the Test Files line (must be 0: a skipped file adds nothing to Tests; --max-skipped allows skips)',
  ]);
  assert.equal(parseSummary('vitest', ' Test Files  2 passed | 1 todo (3)\n      Tests  4 passed (4)\n').filesSkipped, 1);
  const allowed = verdict({ kind: 'vitest', min: 40, maxSkipped: 2, exitCode: 0, summary: s });
  assert.equal(allowed.ok, true);
  assert.equal(allowed.lines.at(-1), 'COUNTED vitest 40 passed (min 40)');
  // the Test Files line nearest above the Tests line is the one read
  assert.equal(parseSummary('vitest', ' Test Files  1 skipped (1)\nlater output\n Test Files  4 passed (4)\n      Tests  40 passed (40)\n').filesSkipped, undefined);
  assert.equal(parseSummary('vitest', '      Tests  40 passed (40)\n').filesSkipped, undefined);
  assert.deepEqual(parseSummary('vitest', ' Test Files  4 passed | 1 weird (5)\n      Tests  40 passed (40)\n').problems, ['unknown word on the Test Files line: "1 weird" in "Test Files  4 passed | 1 weird (5)"']);
  // a failing run beside a skipped file is not its failing tests' whole failure, unless skips are allowed
  const red = parseSummary('vitest', ' Test Files  1 failed | 1 skipped (2)\n      Tests  1 failed | 3 passed (4)\n');
  const ids = ['t/a.test.mjs :: x'];
  assert.deepEqual(failedLines({ ok: false, min: 3, summary: red, ids }), ['run-counted: FAILED t/a.test.mjs :: x', 'run-counted: FAILED ?']);
  assert.deepEqual(failedLines({ ok: false, min: 3, maxSkipped: 1, summary: red, ids }), ['run-counted: FAILED t/a.test.mjs :: x']);
});

test('vitest: the Tests line and every counter; a failed or passed Test Files count and words elsewhere count for nothing; Errors counts', () => {
  assert.deepEqual(parseSummary('vitest', ` ✓ t/a.test.mjs (3 tests) 4ms\n   ✓ says 5 passed (5)\n${VITEST}\n`), { passed: 1, failed: 1, skipped: 1, todo: 1, unknown: [], problems: [] });
  assert.equal(parseSummary('vitest', ' Test Files  9 passed (9)\nTests 5 passed\n'), null);
  const errors = ' Test Files  1 passed (1)\n      Tests  2 passed (2)\n     Errors  1 error\n   Start at  19:23:49\n';
  assert.equal(parseSummary('vitest', errors).errors, 1);
  assert.deepEqual(verdict({ kind: 'vitest', min: 2, exitCode: 1, summary: parseSummary('vitest', errors) }).lines, ['run-counted: FAIL the command exited 1', 'run-counted: FAIL 1 errors (must be 0)']);
  assert.deepEqual(parseSummary('vitest', '      Tests  1 passed (7)\n').problems, ['the vitest parts add up to 1, not the total (7)']);
  assert.deepEqual(parseSummary('vitest', '      Tests  2 passed | 1 flaky (3)\n').unknown, ['1 flaky']);
});

test('vitest: colour is stripped (FORCE_COLOR=1, vitest 5.0.5)', () => {
  const coloured = `${ESC}[2m      Tests ${ESC}[22m ${ESC}[1m${ESC}[32m1 passed${ESC}[39m${ESC}[22m${ESC}[2m | ${ESC}[22m${ESC}[33m1 skipped${ESC}[39m${ESC}[2m | ${ESC}[22m${ESC}[90m1 todo${ESC}[39m${ESC}[90m (3)${ESC}[39m\n`;
  assert.deepEqual(parseSummary('vitest', coloured), { passed: 1, skipped: 1, todo: 1, unknown: [], problems: [] });
});

test('one summary only: a second vitest, pytest, bun or playwright summary is a problem', () => {
  const two = '      Tests  10 passed | 5 skipped (15)\n      Tests  3 passed (3)\n';
  assert.deepEqual(parseSummary('vitest', two).problems, ['2 vitest summary lines in the output (one expected)']);
  assert.deepEqual(parseSummary('pytest', '1 passed, 1 skipped in 0.01s\n2 passed in 0.01s\n').problems, ['2 pytest summary lines in the output (one expected)']);
  const bun = '\n 3 pass\n 0 fail\nRan 3 tests across 1 file. [5.00ms]\n';
  assert.deepEqual(parseSummary('bun', `${bun}${bun}`).problems, ['2 bun summary lines in the output (one expected)']);
  assert.deepEqual(parseSummary('playwright', '  2 skipped\n  1 passed (1.0s)\n  4 passed (2.0s)\n').problems, ['more than one playwright summary in the output (passed repeated)']);
  assert.equal(verdict({ kind: 'vitest', min: 1, exitCode: 0, summary: parseSummary('vitest', two) }).ok, false);
});

// node 26.5.0, `node --test --test-reporter=tap`: a pass, a describe.skip with a test inside, a todo.
const TAP = [
  'TAP version 13',
  '# Subtest: one',
  'ok 1 - one',
  '  ---',
  '  duration_ms: 0.4',
  "  type: 'test'",
  '  ...',
  '# Subtest: later',
  'ok 2 - later # SKIP',
  '# Subtest: two',
  'ok 3 - two # TODO',
  '1..3',
  '# tests 2',
  '# suites 1',
  '# pass 1',
  '# fail 0',
  '# cancelled 0',
  '# skipped 0',
  '# todo 1',
  '# duration_ms 36.695959',
].join('\n');

test("node (TAP): the top-level counters after the plan line; a skipped suite's result line is the only trace of it", () => {
  const s = parseSummary('node', TAP);
  assert.deepEqual(s, { passed: 1, failed: 0, cancelled: 0, skipped: 0, todo: 1, unknown: [], problems: [], markers: ['ok 2 - later # SKIP', 'ok 3 - two # TODO'] });
  assert.deepEqual(verdict({ kind: 'node', min: 1, exitCode: 0, summary: s }).lines, [
    'run-counted: FAIL 1 todo (must be 0)',
    'run-counted: FAIL skip, todo or expected-failure marker in the output: "ok 2 - later # SKIP"',
    'run-counted: FAIL skip, todo or expected-failure marker in the output: "ok 3 - two # TODO"',
  ]);
  const ok = '# tests 2\n# suites 0\n# pass 2\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n';
  // a console line a test prints is a TAP comment before the plan line: never a counter
  assert.deepEqual(parseSummary('node', `TAP version 13\n# items 2\n# pass 1\nok 1 - a\nok 2 - b\n1..2\n${ok}`).problems, []);
  assert.deepEqual(parseSummary('node', ok).problems, ['the TAP output has no top-level 1..N plan line before its summary']);
  assert.deepEqual(parseSummary('node', `    1..4\n${ok}`).problems, ['the TAP output has no top-level 1..N plan line before its summary']);
  // node 26.5.0's default reporter in a gate's log is spec, not TAP
  // its glyphs (U+2714, U+2139) are built here so no pictograph is in the file
  const [tick, info] = [0x2714, 0x2139].map((c) => String.fromCodePoint(c));
  const spec = `${tick} one (0.4ms)\n${['tests 2', 'suites 1', 'pass 1', 'fail 0', 'cancelled 0', 'skipped 0', 'todo 1'].map((l) => `${info} ${l}\n`).join('')}`;
  assert.deepEqual(parseSummary('node', spec).problems, ["a spec reporter's summary, not TAP: the node kind reads --test-reporter=tap"]);
  assert.equal(parseSummary('node', 'nothing ran\n'), null);
});

test('node (TAP): an escaped # is no directive; an unknown, repeated or missing counter, or tests != the sum, is a problem', () => {
  assert.deepEqual(nodeDirectiveMarkers(['ok 1 - a \\# SKIP', 'not ok 2 - b \\\\\\# TODO', '# ok 3 - c # SKIP', 'ok 4', '    ok 1 - in # SKIP'].join('\n')), ['ok 1 - in # SKIP']);
  const ok = '1..1\n# tests 1\n# suites 0\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n';
  assert.deepEqual(parseSummary('node', `${ok}# xfail 2\n`).unknown, ['xfail 2']);
  assert.deepEqual(parseSummary('node', ok.replace('# tests 1\n', '# tests 1\n# tests 1\n')).problems, ['more than one node summary in the output (# tests repeated)']);
  assert.deepEqual(parseSummary('node', ok.replace('# tests 1', '# tests 3')).problems, ['# tests 3 is not pass + fail + cancelled + skipped + todo (1)']);
  assert.deepEqual(parseSummary('node', ok.replace('# todo 0\n', '')).problems, ['the node summary has no # todo line']);
});

// node 26.5.0, `node --test --test-reporter=tap` twice in one gate command: a failing run, then a
// green one whose exit is the command's. The location and stack lines are cut.
const TAP_FAIL = [
  'TAP version 13',
  '# Subtest: broken',
  'not ok 1 - broken',
  '  ---',
  '  duration_ms: 0.6405',
  "  type: 'test'",
  "  failureType: 'testCodeFailure'",
  "  code: 'ERR_ASSERTION'",
  '  ...',
  '1..1',
  '# tests 1',
  '# suites 0',
  '# pass 0',
  '# fail 1',
  '# cancelled 0',
  '# skipped 0',
  '# todo 0',
  '# duration_ms 37.519541',
].join('\n');
const TAP_SUITE = [
  'TAP version 13',
  '# Subtest: group',
  '    # Subtest: inner',
  '    ok 1 - inner',
  '      ---',
  '      duration_ms: 0.25675',
  "      type: 'test'",
  '      ...',
  '    1..1',
  'ok 1 - group',
  '  ---',
  '  duration_ms: 0.65525',
  "  type: 'suite'",
  '  ...',
  '1..1',
  '# tests 1',
  '# suites 1',
  '# pass 1',
  '# fail 0',
  '# cancelled 0',
  '# skipped 0',
  '# todo 0',
  '# duration_ms 41.441',
].join('\n');

test("node (TAP): two runs in one output are two summaries, so a green last run cannot hide the first run's failure", () => {
  const s = parseSummary('node', `${TAP_FAIL}\n${TAP_SUITE}\n`);
  assert.deepEqual(s.problems, ['2 node summaries in the output (one expected)']);
  assert.equal(verdict({ kind: 'node', min: 1, exitCode: 0, summary: s }).ok, false);
  // a summary whose plan line is lost still counts by its # tests line
  assert.deepEqual(parseSummary('node', `${TAP_FAIL.replace('1..1\n', '')}\n${TAP_SUITE}\n`).problems, ['2 node summaries in the output (one expected)']);
  // a first run that died after its plan line, before its counters, still counts by its plan
  const died = `${TAP_FAIL.replace('# tests 1\n', '')}\n${TAP_SUITE}\n`;
  assert.deepEqual(parseSummary('node', died).problems, ['2 node summaries in the output (one expected)']);
  assert.equal(verdict({ kind: 'node', min: 1, exitCode: 0, summary: parseSummary('node', died) }).ok, false);
  // a suite's own plan is indented: one run is one summary
  assert.deepEqual(parseSummary('node', TAP_SUITE), { passed: 1, failed: 0, cancelled: 0, skipped: 0, todo: 0, unknown: [], problems: [], markers: [] });
});

// node 24.14.1, `node --test --test-reporter=tap`: a test that logs `tests 5`. The console line is a
// bare TAP comment before the plan; a summary's # tests line has # suites right after it.
const TAP_LOG = [
  'TAP version 13',
  '# tests 5',
  '# Subtest: logs',
  'ok 1 - logs',
  '  ---',
  '  duration_ms: 0.486459',
  "  type: 'test'",
  '  ...',
  '1..1',
  '# tests 1',
  '# suites 0',
  '# pass 1',
  '# fail 0',
  '# cancelled 0',
  '# skipped 0',
  '# todo 0',
  '# duration_ms 32.285625',
].join('\n');

test('node (TAP): a console # tests line is no summary; one followed by # suites is, and two real runs are two', () => {
  assert.deepEqual(parseSummary('node', TAP_LOG), { passed: 1, failed: 0, cancelled: 0, skipped: 0, todo: 0, unknown: [], problems: [], markers: [] });
  assert.deepEqual(parseSummary('node', TAP_LOG.replace('# tests 5\n', '# tests 5\n# suites 1\n')).problems, ['2 node summaries in the output (one expected)']);
  assert.deepEqual(parseSummary('node', `${TAP_LOG}\n${TAP_LOG}\n`).problems, ['2 node summaries in the output (one expected)']);
});

// node 24.14.1, `node --test --test-reporter=tap empty.test.mjs`: a file that registers no tests.
const TAP_EMPTY = [
  'TAP version 13',
  '# Subtest: empty.test.mjs',
  'ok 1 - empty.test.mjs',
  '  ---',
  '  duration_ms: 1',
  "  type: 'test'",
  '  ...',
  '1..1',
  '# tests 1',
  '# suites 0',
  '# pass 1',
  '# fail 0',
  '# cancelled 0',
  '# skipped 0',
  '# todo 0',
  '# duration_ms 26.168625',
].join('\n');

test('node (TAP): a file that registered no tests is a problem, not one pass; a suite or a test titled with a file name is not', () => {
  const empty = (name) => `${name} registered no tests: node counted the file itself as one passing test`;
  const s = parseSummary('node', TAP_EMPTY);
  assert.deepEqual(s.problems, [empty('empty.test.mjs')]);
  assert.equal(verdict({ kind: 'node', min: 1, exitCode: 0, summary: s }).ok, false);
  // under default discovery node names the file by its path
  assert.deepEqual(parseSummary('node', TAP_EMPTY.replaceAll('empty.test.mjs', 'sub/blank.test.mjs')).problems, [empty('sub/blank.test.mjs')]);
  assert.deepEqual(parseSummary('node', TAP_SUITE.replaceAll('group', 'utils.ts')).problems, []);
  assert.deepEqual(parseSummary('node', TAP_EMPTY.replaceAll('empty.test.mjs', 'reads a.mjs')).problems, []);
  // an absolute path may hold whitespace: node prints it as given
  for (const abs of ['/tmp/a b/empty.test.mjs', 'C:\\a b\\empty.test.mjs']) assert.deepEqual(parseSummary('node', TAP_EMPTY.replaceAll('empty.test.mjs', abs)).problems, [empty(abs)]);
});

test('pytest: the final counts line in any order, bare (-q) or between = rules; deselected and xfailed count', () => {
  assert.deepEqual(parseSummary('pytest', '============== 1 failed, 1 passed, 1 skipped, 1 xfailed in 0.02s ===============\n'), { passed: 1, failed: 1, skipped: 1, xfailed: 1, unknown: [], problems: [] });
  assert.deepEqual(parseSummary('pytest', '.                                                                        [100%]\n1 passed, 3 deselected in 0.00s\n'), { passed: 1, deselected: 3, unknown: [], problems: [] });
  // `-k` matching nothing: pytest exits 5
  const none = parseSummary('pytest', '============================ 4 deselected in 0.00s =============================\n');
  assert.deepEqual(verdict({ kind: 'pytest', min: 1, exitCode: 5, summary: none }).lines, ['run-counted: FAIL the command exited 5', 'run-counted: FAIL 4 deselected (must be 0)', 'run-counted: FAIL 0 passed, below --min 1']);
  assert.deepEqual(parseSummary('pytest', '3 passed, 2 warnings in 1.10s (0:00:01)\n').problems, []);
});

test('bun: the counter block that ends at its Ran line; filtered out, snapshot and colour lines', () => {
  const run = 'bun test v1.3.6 (d530ed99)\n\n 2 pass\n 1 skip\n 1 todo\n 0 fail\n 2 expect() calls\nRan 4 tests across 2 files. [12.00ms]\n';
  assert.deepEqual(parseSummary('bun', run), { passed: 2, skipped: 1, todo: 1, failed: 0, unknown: [], problems: [] });
  const failing = '(fail) five [0.44ms]\n\n 2 pass\n 1 skip\n 1 todo\n 1 fail\n 3 expect() calls\nRan 5 tests across 3 files. [5.00ms]\n';
  assert.equal(parseSummary('bun', failing).failed, 1);
  const filtered = parseSummary('bun', '\n 1 pass\n 3 filtered out\n 0 fail\n 1 expect() calls\nRan 1 test across 2 files. [12.00ms]\n');
  assert.deepEqual(verdict({ kind: 'bun', min: 1, exitCode: 0, summary: filtered }).lines, ['run-counted: FAIL 3 filtered out (must be 0)']);
  for (const snap of ['snapshots: +1 added\n 1 expect() calls', ' 1 snapshots, 1 expect() calls']) {
    assert.deepEqual(parseSummary('bun', `\n 1 pass\n 0 fail\n${snap}\nRan 1 test across 1 file. [5.00ms]\n`).problems, []);
  }
  const coloured = `${ESC}[0m${ESC}[1mbun test ${ESC}[0m${ESC}[2mv1.3.6 (d530ed99)${ESC}[0m\n\n${ESC}[0m${ESC}[32m 1 pass${ESC}[0m\n${ESC}[0m${ESC}[2m 0 fail${ESC}[0m\n 1 expect() calls\nRan 1 test across 1 file. ${ESC}[0m${ESC}[2m[${ESC}[1m4.00ms${ESC}[0m${ESC}[2m]${ESC}[0m\n`;
  assert.deepEqual(parseSummary('bun', coloured), { passed: 1, failed: 0, unknown: [], problems: [] });
  assert.deepEqual(parseSummary('bun', '\n 1 pass\n 0 fail\nRan 3 tests across 1 file. [1.00ms]\n').problems, ['pass + skip + todo + fail is 1, not the 3 tests bun ran']);
  assert.deepEqual(parseSummary('bun', '\n 1 pass\nRan 1 test across 1 file. [1.00ms]\n').problems, ['the bun summary has no fail line']);
  // `bun test -t nomatch` prints no summary
  assert.equal(parseSummary('bun', 'error: regex "nomatch" matched 0 tests. Searched 2 files (skipping 4 tests) [12.00ms]\n'), null);
});

test("playwright: each count on its own line, the tests listed below; flaky, interrupted, not run and errors fail", () => {
  const run = [
    '  1 failed',
    '    t/a.spec.mjs:5:1 › broken ──────────────────────',
    '  1 flaky',
    '    t/a.spec.mjs:4:1 › flaky ───────────────────────',
    '  1 skipped',
    '  1 passed (1.3s)',
  ].join('\n');
  assert.deepEqual(parseSummary('playwright', run), { passed: 1, failed: 1, flaky: 1, skipped: 1, unknown: [], problems: [] });
  const rest = parseSummary('playwright', '  1 interrupted\n    t/a.spec.mjs:9:1 › slow\n  2 did not run\n  3 passed (2.1m)\n  2 errors were not a part of any test, see above for details\n');
  assert.deepEqual(verdict({ kind: 'playwright', min: 3, exitCode: 1, summary: rest }).lines, [
    'run-counted: FAIL the command exited 1',
    'run-counted: FAIL 2 errors (must be 0)',
    'run-counted: FAIL 1 interrupted (must be 0)',
    'run-counted: FAIL 2 not run (must be 0)',
  ]);
  assert.deepEqual(parseSummary('playwright', `${ESC}[32m  1 passed${ESC}[39m${ESC}[2m (441ms)${ESC}[22m\n`), { passed: 1, unknown: [], problems: [] });
  assert.equal(parseSummary('playwright', '  1 error was not a part of any test, see above for details\n').errors, 1);
  // a flaky test passed on a retry, and playwright exits 0
  const flaky = parseSummary('playwright', '  1 flaky\n    t/a.spec.mjs:4:1 › flaky\n  2 passed (1.0s)\n');
  assert.deepEqual(verdict({ kind: 'playwright', min: 2, exitCode: 0, summary: flaky }).lines, ['run-counted: FAIL 1 flaky (must be 0)']);
  // `--pass-with-no-tests` with a grep that matches nothing exits 0 and prints no summary
  assert.equal(parseSummary('playwright', 'Running 0 tests using 0 workers\n'), null);
  assert.equal(parseSummary('playwright', '    2 passed (1.0s)\n'), null);
});

// ---- turbo-vitest: one install's `bun run test --force` and `bun run test:bun --force`, cut to two
// workspaces, its package names and paths scrubbed (@shop/web, @shop/api, @shop/db, /repo). Real output
// of `bun run test --filter=<web> --filter=<api> --force` (and the other commands named on each
// fixture), turbo 2.10.12 and vitest 3.2.7. Glyphs (U+2022 bullet, U+2713 tick, U+2193 arrow) are
// built so none is in the file.
const [BULLET, TICK, DOWN] = [0x2022, 0x2713, 0x2193].map((c) => String.fromCodePoint(c));
const turboHead = (pkgs, task) => ['', `   ${BULLET} Packages in scope: ${pkgs}`, `   ${BULLET} Running ${task} in 2 packages`, `   ${BULLET} Remote caching disabled`, ''];
const turboTail = (cached) => ['', ' Tasks:    2 successful, 2 total', `Cached:    ${cached} cached, 2 total`, '  Time:    1.031s ', ''];
const turboRun = (pkgs, task, body, cached = 0) => [...turboHead(pkgs, task), ...body, ...turboTail(cached)].join('\n');
const vitestBlock = (p, dir, file, n, extra = '') => [
  `${p} `,
  `${p}  RUN  v3.2.7 /repo/packages/${dir}`,
  `${p} `,
  `${p}  ${TICK} src/${file} (${n} test${n === 1 ? '' : 's'}) 1ms`,
  `${p} `,
  `${p}  Test Files  1 passed (1)`,
  `${p}       Tests  ${n} passed (${n})${extra}`,
  `${p}    Start at  13:00:52`,
  `${p}    Duration  542ms (transform 27ms, setup 4ms, collect 15ms, tests 1ms, environment 0ms, prepare 130ms)`,
  `${p} `,
];
const turboTwo = (task, status = 'cache bypass, force executing', cached = 0) => {
  const [w, a] = [`@shop/web:${task}:`, `@shop/api:${task}:`];
  const cmd = task === 'test' ? 'vitest run --passWithNoTests' : 'bun --no-env-file --config=/dev/null ../../node_modules/.bin/vitest run --passWithNoTests';
  return turboRun('@shop/api, @shop/web', task, [
    `${w} ${status} 7ea4e73c462babef`,
    `${a} ${status} 6861259430cc6309`,
    `${a} $ ${cmd}`,
    `${w} $ ${cmd}`,
    ...vitestBlock(a, 'api', 'index.test.ts', 1),
    ...vitestBlock(w, 'web', 'index.test.ts', 20),
  ], cached);
};
// `bun run test --filter=<web> --filter=<db> --force -- cart`: db ran 8 tests and web none
// (`--passWithNoTests`); every exit was 0.
const TURBO_ONE_ZERO = turboRun('@shop/db, @shop/web', 'test', [
  '@shop/db:test: cache bypass, force executing b1e8d717abac7338',
  '@shop/web:test: cache bypass, force executing 39bf9c3e5a9a323d',
  '@shop/web:test: $ vitest run --passWithNoTests cart',
  '@shop/db:test: $ vitest run --passWithNoTests cart',
  '@shop/db:test: ',
  '@shop/web:test: ',
  '@shop/db:test:  RUN  v3.2.7 /repo/packages/db',
  '@shop/db:test: ',
  '@shop/web:test:  RUN  v3.2.7 /repo/packages/web',
  '@shop/web:test: ',
  '@shop/web:test: No test files found, exiting with code 0',
  '@shop/web:test: ',
  '@shop/web:test: filter: cart',
  '@shop/web:test: include: **/*.{test,spec}.?(c|m)[jt]s?(x)',
  '@shop/web:test: ',
  `@shop/db:test:  ${TICK} src/cart.test.ts (8 tests) 4ms`,
  '@shop/db:test: ',
  '@shop/db:test:  Test Files  1 passed (1)',
  '@shop/db:test:       Tests  8 passed (8)',
  '@shop/db:test:    Start at  13:05:30',
  '@shop/db:test: ',
]);
// `bun run test --filter=<web> --filter=<api> --force -- -t placeholder`: a name filter that
// matched no test; vitest skipped them all and exited 0.
const TURBO_SKIPPED = turboRun('@shop/api, @shop/web', 'test', [
  '@shop/web:test: cache bypass, force executing 5984b1a93702607a',
  '@shop/api:test: cache bypass, force executing d189345970fbb95a',
  `@shop/api:test:  ${DOWN} src/index.test.ts (1 test | 1 skipped)`,
  '@shop/api:test:  Test Files  1 skipped (1)',
  '@shop/api:test:       Tests  1 skipped (1)',
  `@shop/web:test:  ${DOWN} src/index.test.ts (20 tests | 20 skipped)`,
  '@shop/web:test:  Test Files  1 skipped (1)',
  '@shop/web:test:       Tests  20 skipped (20)',
]);
// Skips in both workspaces: api 2 of 3, web 1 of 20; 20 passed in all. A workspace is named in the
// order turbo first prints it (web's cache line comes first).
const TURBO_SOME_SKIPS = turboTwo('test')
  .replace('Tests  1 passed (1)', 'Tests  1 passed | 2 skipped (3)')
  .replace('Tests  20 passed (20)', 'Tests  19 passed | 1 skipped (20)');
// One workspace with a failing test: the captured run with web's vitest lines made to fail (a FAIL
// line, its Test Files and Tests lines) and turbo's Tasks line counting one success.
const TURBO_FAILING = turboTwo('test')
  .replace('@shop/web:test:  Test Files  1 passed (1)', '@shop/web:test:  FAIL  src/index.test.ts > formats > a price\n@shop/web:test:  Test Files  1 failed (1)')
  .replace('Tests  20 passed (20)', 'Tests  1 failed | 19 passed (20)')
  .replace(' Tasks:    2 successful, 2 total', ' Tasks:    1 successful, 2 total');

test('turbo-vitest: counts every workspace of one turbo run, on either arm; the vitest kind reads none of it', () => {
  for (const task of ['test', 'test:bun']) {
    const s = parseSummary('turbo-vitest', turboTwo(task));
    assert.deepEqual(s, { passed: 21, unknown: [], problems: [] }, task);
    assert.deepEqual(verdict({ kind: 'turbo-vitest', min: 21, exitCode: 0, summary: s }).lines, ['COUNTED turbo-vitest 21 passed (min 21)']);
  }
  // turbo's prefix is on every line: the single-runner kind finds no summary, so it fails closed
  assert.equal(parseSummary('vitest', turboTwo('test')), null);
  assert.equal(parseSummary('turbo-vitest', '      Tests  3 passed (3)\n'), null);
  assert.equal(parseSummary('turbo-vitest', turboTwo('test').replace(/ Tasks:.*\n/, '')), null);
});

test('turbo-vitest: one workspace that ran nothing fails the run, whatever the others passed', () => {
  const s = parseSummary('turbo-vitest', TURBO_ONE_ZERO);
  assert.deepEqual(s.problems, ['@shop/web: no vitest summary line for test: nothing ran in this workspace']);
  assert.equal(s.passed, 8);
  assert.deepEqual(verdict({ kind: 'turbo-vitest', min: 8, exitCode: 0, summary: s }).lines, ['run-counted: FAIL @shop/web: no vitest summary line for test: nothing ran in this workspace']);
  // a workspace whose summary reads zero passes nothing either
  const zero = parseSummary('turbo-vitest', turboTwo('test').replace('Tests  1 passed (1)', 'Tests  0 passed (0)'));
  assert.deepEqual(zero.problems, ['@shop/api: 0 passed']);
});

test('turbo-vitest: one workspace with a failing test fails the run; no failing test is named, so it ends with FAILED ?', () => {
  const s = parseSummary('turbo-vitest', TURBO_FAILING);
  assert.deepEqual([s.passed, s.failed, s.unknown, s.problems], [20, 1, [], ['@shop/web: 1 failed']]);
  assert.deepEqual(verdict({ kind: 'turbo-vitest', min: 20, exitCode: 1, summary: s }), {
    ok: false,
    lines: ['run-counted: FAIL the command exited 1', 'run-counted: FAIL @shop/web: 1 failed', 'run-counted: FAIL 1 failed (must be 0)'],
  });
  // turbo exiting 0 changes nothing, and a ceiling on skips does not cover a failure
  assert.equal(verdict({ kind: 'turbo-vitest', min: 20, exitCode: 0, summary: s }).ok, false);
  assert.equal(verdict({ kind: 'turbo-vitest', min: 20, maxSkipped: 1000, exitCode: 0, summary: s }).ok, false);
  // the vitest FAIL line sits in one workspace's prefixed output: no id, so no red of the run is known
  const ids = failingTests('turbo-vitest', TURBO_FAILING, { cwd: '/repo', top: '/repo' });
  assert.deepEqual(ids, []);
  assert.deepEqual(failedLines({ ok: false, min: 20, summary: s, ids }), ['run-counted: FAILED ?']);
});

test('turbo-vitest: a skip in any workspace is counted and listed by workspace; one that only skipped passed nothing', () => {
  const s = parseSummary('turbo-vitest', TURBO_SKIPPED);
  assert.deepEqual(s, {
    passed: 0,
    skipped: 21,
    unknown: [],
    problems: ['@shop/web: 0 passed', '@shop/api: 0 passed'],
    skippedBy: [
      ['@shop/web', 20],
      ['@shop/api', 1],
    ],
    // each workspace's Test Files line says its one file skipped
    filesSkipped: 2,
  });
  assert.ok(verdict({ kind: 'turbo-vitest', min: 1, exitCode: 0, summary: s }).lines.includes('run-counted: FAIL 21 skipped (must be 0): @shop/web 20, @shop/api 1'));
  const mixed = parseSummary('turbo-vitest', turboTwo('test').replace('Tests  20 passed (20)', 'Tests  19 passed | 1 skipped (20)'));
  assert.deepEqual([mixed.passed, mixed.skipped, mixed.problems, mixed.skippedBy], [20, 1, [], [['@shop/web', 1]]]);
});

test('--max-skipped: under or at the ceiling passes and says the count; over it fails naming each workspace; the default is 0', () => {
  const s = parseSummary('turbo-vitest', TURBO_SOME_SKIPS);
  assert.deepEqual([s.passed, s.skipped, s.problems], [20, 3, []]);
  const at = (maxSkipped) => verdict({ kind: 'turbo-vitest', min: 20, maxSkipped, exitCode: 0, summary: s });
  // under the ceiling: the count and each workspace, the lower hint, then COUNTED last
  assert.deepEqual(at(5), {
    ok: true,
    lines: ['run-counted: 3 skipped (max 5): @shop/web 1, @shop/api 2', "run-counted: 5 → 3: lower --max-skipped on the gate's line", 'COUNTED turbo-vitest 20 passed (min 20)'],
  });
  // at the ceiling: no hint
  assert.deepEqual(at(3), { ok: true, lines: ['run-counted: 3 skipped (max 3): @shop/web 1, @shop/api 2', 'COUNTED turbo-vitest 20 passed (min 20)'] });
  // over it
  assert.deepEqual(at(2), { ok: false, lines: ['run-counted: FAIL 3 skipped (must be 2 or fewer: --max-skipped): @shop/web 1, @shop/api 2'] });
  // the default, with one skip, is the old rule: any skip fails
  const one = parseSummary('turbo-vitest', turboTwo('test').replace('Tests  20 passed (20)', 'Tests  19 passed | 1 skipped (20)'));
  assert.deepEqual(verdict({ kind: 'turbo-vitest', min: 1, exitCode: 0, summary: one }), { ok: false, lines: ['run-counted: FAIL 1 skipped (must be 0): @shop/web 1'] });
  assert.deepEqual(verdict({ kind: 'turbo-vitest', min: 1, maxSkipped: 0, exitCode: 0, summary: one }).ok, false);
  // a ceiling of 0 and no skip prints no count: COUNTED alone, as before
  assert.deepEqual(verdict({ kind: 'turbo-vitest', min: 21, maxSkipped: 0, exitCode: 0, summary: parseSummary('turbo-vitest', turboTwo('test')) }).lines, ['COUNTED turbo-vitest 21 passed (min 21)']);
  // a single-runner kind: the same ceiling, no workspace to name; the raise hint comes first
  const v = parseSummary('vitest', '      Tests  2 passed | 1 skipped (3)\n');
  assert.deepEqual(verdict({ kind: 'vitest', min: 2, maxSkipped: 1, exitCode: 0, summary: v }).lines, ['run-counted: 1 skipped (max 1)', 'COUNTED vitest 2 passed (min 2)']);
  assert.deepEqual(verdict({ kind: 'vitest', min: 1, maxSkipped: 2, exitCode: 0, summary: v }).lines, [
    "run-counted: 1 → 2: raise --min on the gate's line",
    'run-counted: 1 skipped (max 2)',
    "run-counted: 2 → 1: lower --max-skipped on the gate's line",
    'COUNTED vitest 2 passed (min 1)',
  ]);
  assert.deepEqual(verdict({ kind: 'vitest', min: 2, exitCode: 0, summary: v }).lines, ['run-counted: FAIL 1 skipped (must be 0)']);
  const two = parseSummary('pytest', '2 passed, 2 skipped in 0.01s\n');
  assert.deepEqual(verdict({ kind: 'pytest', min: 2, maxSkipped: 1, exitCode: 0, summary: two }).lines, ['run-counted: FAIL 2 skipped (must be 1 or fewer: --max-skipped)']);
});

test('--max-skipped moves the skipped limit alone: a failure, an unknown counter, a cache hit, no summary and a workspace that passed nothing still fail', () => {
  const big = 1000;
  const failing = parseSummary('turbo-vitest', TURBO_SOME_SKIPS.replace('Tests  19 passed | 1 skipped (20)', 'Tests  1 failed | 18 passed | 1 skipped (20)'));
  for (const exitCode of [0, 1]) {
    const r = verdict({ kind: 'turbo-vitest', min: 1, maxSkipped: big, exitCode, summary: failing });
    assert.equal(r.ok, false);
    assert.ok(r.lines.includes('run-counted: FAIL @shop/web: 1 failed'), r.lines.join('\n'));
    assert.ok(r.lines.includes('run-counted: FAIL 1 failed (must be 0)'), r.lines.join('\n'));
    assert.ok(!r.lines.some((l) => l.startsWith('COUNTED')));
  }
  // every other bad counter's limit stays 0 under a ceiling
  const all = Object.fromEntries(BAD_COUNTERS.map((c) => [c, 1]));
  assert.deepEqual(verdict({ kind: 'bun', min: 1, maxSkipped: big, exitCode: 0, summary: { passed: 1, unknown: [], problems: [], ...all } }).lines, BAD_COUNTERS.filter((c) => c !== 'skipped').map((c) => `run-counted: FAIL 1 ${c} (must be 0)`));
  const odd = parseSummary('turbo-vitest', TURBO_SOME_SKIPS.replace('Tests  1 passed | 2 skipped (3)', 'Tests  1 passed | 2 skipped | 1 odd (4)'));
  assert.ok(verdict({ kind: 'turbo-vitest', min: 1, maxSkipped: big, exitCode: 0, summary: odd }).lines.includes('run-counted: FAIL unknown counter in the summary: "@shop/api: 1 odd"'));
  const hit = parseSummary('turbo-vitest', turboTwo('test', 'cache hit, replaying logs', 2).replace('Tests  20 passed (20)', 'Tests  19 passed | 1 skipped (20)'));
  assert.ok(verdict({ kind: 'turbo-vitest', min: 1, maxSkipped: big, exitCode: 0, summary: hit }).lines.includes("run-counted: FAIL turbo's cache answered 2 of 2 tasks: run it with --force"));
  assert.equal(verdict({ kind: 'turbo-vitest', min: 1, maxSkipped: big, exitCode: 0, summary: null }).ok, false);
  // every workspace only skipped: the ceiling covers the skips, never the empty workspaces
  assert.deepEqual(verdict({ kind: 'turbo-vitest', min: 1, maxSkipped: big, exitCode: 0, summary: parseSummary('turbo-vitest', TURBO_SKIPPED) }).lines, [
    'run-counted: FAIL @shop/web: 0 passed',
    'run-counted: FAIL @shop/api: 0 passed',
    'run-counted: FAIL 0 passed, below --min 1',
  ]);
  assert.equal(verdict({ kind: 'turbo-vitest', min: 1, maxSkipped: big, exitCode: 0, summary: parseSummary('turbo-vitest', TURBO_ONE_ZERO) }).ok, false);
});

test("turbo-vitest: turbo's cache never answers -- a replayed log, a Cached count or a missing Cached line fails", () => {
  // the same two-workspace command run twice: the second replayed both logs
  const hit = parseSummary('turbo-vitest', turboTwo('test', 'cache hit, replaying logs', 2));
  assert.deepEqual(hit.problems, [
    "turbo's cache answered 2 of 2 tasks: run it with --force",
    '@shop/web: turbo did not execute test (cache hit, replaying logs 7ea4e73c462babef)',
    '@shop/api: turbo did not execute test (cache hit, replaying logs 6861259430cc6309)',
  ]);
  assert.equal(hit.passed, 21);
  assert.deepEqual(parseSummary('turbo-vitest', turboTwo('test', 'cache miss, executing')).problems, []);
  assert.deepEqual(parseSummary('turbo-vitest', turboTwo('test').replace(/Cached:.*\n/, '')).problems, ["turbo's Cached line is missing: a cached task cannot be ruled out"]);
});

test('turbo-vitest: tasks are told apart by their full name; every task turbo ran must have printed', () => {
  // a dependency's build task prints too, and counts toward Tasks, but needs no summary
  const withBuild = turboTwo('test:bun')
    .replace(' Tasks:    2 successful, 2 total', ' Tasks:    3 successful, 3 total')
    .replace('Cached:    0 cached, 2 total', 'Cached:    0 cached, 3 total')
    .replace(`${BULLET} Remote caching disabled\n`, `${BULLET} Remote caching disabled\n\n@shop/site:build: cache bypass, force executing 0123abcd\n@shop/site:build: $ astro build\n`);
  assert.deepEqual(parseSummary('turbo-vitest', withBuild), { passed: 21, unknown: [], problems: [] });
  // a test task's lines are not the test:bun task's: the run names test:bun, so test's summary is not read
  const other = turboTwo('test:bun').replaceAll('@shop/api:test:bun:', '@shop/api:test:');
  assert.deepEqual(parseSummary('turbo-vitest', other).problems, []);
  assert.equal(parseSummary('turbo-vitest', other).passed, 20);
  // a task that printed nothing at all
  const silent = turboTwo('test').split('\n').filter((l) => !l.startsWith('@shop/api:')).join('\n');
  assert.deepEqual(parseSummary('turbo-vitest', silent).problems, ['turbo ran 2 tasks, but 1 printed output']);
  // two turbo runs in one command
  assert.deepEqual(parseSummary('turbo-vitest', `${turboTwo('test')}\n${turboTwo('test')}`).problems.slice(0, 1), ['2 turbo runs in the output (one expected)']);
  assert.deepEqual(parseSummary('turbo-vitest', turboTwo('test').replace('Tests  1 passed (1)', 'Tests  1 passed | 1 odd (2)')).unknown, ['@shop/api: 1 odd']);
});

test('counter words are own keys only, and colour is the one escape stripped', () => {
  for (const w of ['constructor', '__proto__', 'toString']) {
    assert.deepEqual(parseSummary('bun', `\n 1 pass\n 1 ${w}\n 0 fail\nRan 1 test across 1 file. [1.00ms]\n`).unknown, [`1 ${w}`]);
  }
  assert.deepEqual(parseSummary('vitest', '      Tests  1 passed | 1 constructor (2)\n').unknown, ['1 constructor']);
  assert.deepEqual(parseSummary('pytest', '1 passed, 1 constructor in 0.01s\n').unknown, ['1 constructor']);
  assert.equal(stripAnsi(`${ESC}[1;32mok${ESC}[0m`), 'ok');
  assert.equal(stripAnsi(`${ESC}]8;;https://x${ESC}\\link${ESC}]8;;${ESC}\\`), `${ESC}]8;;https://x${ESC}\\link${ESC}]8;;${ESC}\\`);
});

test('verdict: success ends with exactly the COUNTED line, above the floor with the raise hint; every reason is a line', () => {
  const s = parseSummary('vitest', '      Tests  52 passed (52)\n');
  assert.deepEqual(verdict({ kind: 'vitest', min: 52, exitCode: 0, summary: s }), { ok: true, lines: ['COUNTED vitest 52 passed (min 52)'] });
  assert.deepEqual(verdict({ kind: 'vitest', min: 50, exitCode: 0, summary: s }).lines, ["run-counted: 50 → 52: raise --min on the gate's line", 'COUNTED vitest 52 passed (min 50)']);
  assert.deepEqual(verdict({ kind: 'vitest', min: 60, exitCode: 0, summary: s }).lines, ['run-counted: FAIL 52 passed, below --min 60']);
  assert.deepEqual(BAD_COUNTERS, ['failed', 'errors', 'skipped', 'todo', 'flaky', 'interrupted', 'not run', 'cancelled', 'filtered out', 'deselected', 'xfailed', 'xpassed']);
  const all = Object.fromEntries(BAD_COUNTERS.map((c) => [c, 1]));
  const bad = verdict({ kind: 'bun', min: 1, exitCode: 0, summary: { passed: 1, unknown: ['2 odd'], problems: [], ...all } });
  assert.deepEqual(bad.lines, [...BAD_COUNTERS.map((c) => `run-counted: FAIL 1 ${c} (must be 0)`), 'run-counted: FAIL unknown counter in the summary: "2 odd"']);
  assert.deepEqual(verdict({ kind: 'bun', min: 1, exitCode: null, signal: 'SIGTERM', summary: null }).lines, [
    'run-counted: FAIL the command was killed by SIGTERM',
    'run-counted: FAIL no bun summary line in the output: nothing ran, or it ran somewhere this gate does not read',
  ]);
  assert.match(verdict({ kind: 'bun', min: 1, exitCode: null, spawnError: 'spawn nope ENOENT', summary: null }).lines[0], /FAIL the command did not start: spawn nope ENOENT/);
  assert.ok(bad.lines.every((l) => !l.startsWith('COUNTED')));
});

test('verdict: a forwarded signal fails the run, once, even when the command exited 0 with a clean summary', () => {
  const s = parseSummary('vitest', '      Tests  3 passed (3)\n');
  assert.deepEqual(verdict({ kind: 'vitest', min: 3, exitCode: 0, interrupted: 'SIGTERM', summary: s }), { ok: false, lines: ['run-counted: FAIL interrupted by SIGTERM (forwarded to the command)'] });
  assert.deepEqual(verdict({ kind: 'vitest', min: 3, exitCode: null, signal: 'SIGINT', interrupted: 'SIGINT', summary: s }).lines, ['run-counted: FAIL interrupted by SIGINT (forwarded to the command)']);
  assert.deepEqual(verdict({ kind: 'vitest', min: 3, exitCode: null, signal: 'SIGKILL', interrupted: 'SIGHUP', summary: s }).lines, [
    'run-counted: FAIL interrupted by SIGHUP (forwarded to the command)',
    'run-counted: FAIL the command was killed by SIGKILL',
  ]);
});

// ---- the failing tests a run names (run-gates' known-red baseline)

// node 26.5.0, TAP reporter, the stack lines cut and the temp path shortened to /repo
const TAP_FAILING = [
  'TAP version 13',
  '# Subtest: passes',
  'ok 1 - passes',
  '  ---',
  '  duration_ms: 0.82075',
  "  type: 'test'",
  '  ...',
  '# Subtest: top fails',
  'not ok 2 - top fails',
  '  ---',
  '  duration_ms: 1.249792',
  "  type: 'test'",
  "  location: '/repo/tests/a.test.mjs:4:1'",
  "  failureType: 'testCodeFailure'",
  '  ...',
  '# Subtest: group',
  '    # Subtest: inner fails',
  '    not ok 1 - inner fails',
  '      ---',
  '      duration_ms: 0.380375',
  "      type: 'test'",
  "      location: '/repo/tests/a.test.mjs:6:3'",
  "      failureType: 'testCodeFailure'",
  '      ...',
  '    # Subtest: inner passes',
  '    ok 2 - inner passes',
  '      ---',
  '      duration_ms: 0.144709',
  "      type: 'test'",
  '      ...',
  '    1..2',
  'not ok 3 - group',
  '  ---',
  '  duration_ms: 0.893541',
  "  type: 'suite'",
  "  location: '/repo/tests/a.test.mjs:5:1'",
  "  failureType: 'subtestsFailed'",
  "  error: '1 subtest failed'",
  '  ...',
  '# Subtest: parent',
  '    # Subtest: child fails',
  '    not ok 1 - child fails',
  '      ---',
  '      duration_ms: 7.033458',
  "      type: 'test'",
  "      location: '/repo/tests/a.test.mjs:10:11'",
  "      failureType: 'testCodeFailure'",
  '      ...',
  '    1..1',
  'not ok 4 - parent',
  '  ---',
  '  duration_ms: 7.358708',
  "  type: 'test'",
  "  location: '/repo/tests/a.test.mjs:9:1'",
  "  failureType: 'subtestsFailed'",
  "  error: '1 subtest failed'",
  '  ...',
  '# Subtest: b passes',
  'ok 5 - b passes',
  '  ---',
  '  duration_ms: 0.390833',
  "  type: 'test'",
  '  ...',
  '# Subtest: b \\# hash fails',
  'not ok 6 - b \\# hash fails',
  '  ---',
  '  duration_ms: 0.241917',
  "  type: 'test'",
  "  location: '/repo/tests/b.test.mjs:3:1'",
  "  failureType: 'testCodeFailure'",
  "  error: 'x'",
  '  ...',
  '1..6',
  '# tests 8',
  '# suites 1',
  '# pass 3',
  '# fail 5',
  '# cancelled 0',
  '# skipped 0',
  '# todo 0',
  '# duration_ms 155.143583',
].join('\n');

// vitest 4.0.18, stdout and stderr as the wrapper reads them, the error blocks cut
const VITEST_FAILING = [
  ' RUN  v4.0.18 /repo',
  '',
  ' ❯ src/a.test.js (4 tests | 2 failed) 6ms',
  '   ✓ passes 0ms',
  '   × top fails 4ms',
  '     × inner fails 0ms',
  '     ✓ inner passes 0ms',
  ' ❯ src/b.test.js (1 test | 1 failed) 98ms',
  '   × b fails 90ms',
  '',
  '⎯⎯⎯⎯⎯⎯⎯ Failed Tests 3 ⎯⎯⎯⎯⎯⎯⎯',
  '',
  ' FAIL  src/a.test.js > top fails',
  'AssertionError: expected 1 to be 2 // Object.is equality',
  ' ❯ src/a.test.js:2:37',
  '⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/3]⎯',
  '',
  ' FAIL  src/a.test.js > group > inner fails',
  'AssertionError: expected 1 to be 2 // Object.is equality',
  ' ❯ src/a.test.js:4:41',
  '⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/3]⎯',
  '',
  ' FAIL  src/b.test.js > b fails',
  'AssertionError: expected true to be false // Object.is equality',
  ' ❯ src/b.test.js:1:38',
  '⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[3/3]⎯',
  '',
  '',
  ' Test Files  2 failed (2)',
  '      Tests  3 failed | 2 passed (5)',
  '   Start at  10:58:55',
  '   Duration  405ms (transform 50ms, setup 0ms, import 164ms, tests 104ms, environment 0ms)',
].join('\n');

// vitest 4.0.18, a file that does not load and a suite whose beforeAll threw: neither is in the Tests count
const VITEST_SUITES = [
  ' RUN  v4.0.18 /repo',
  '',
  ' ❯ src/c.test.js (0 test)',
  ' ❯ src/a.test.js (2 tests | 1 failed) 4ms',
  '   ✓ passes 0ms',
  '   × top fails 2ms',
  '',
  ' Test Files  2 failed (2)',
  '      Tests  1 failed | 1 passed (2)',
  '',
  '⎯⎯⎯⎯⎯⎯ Failed Suites 2 ⎯⎯⎯⎯⎯⎯⎯',
  '',
  ' FAIL  src/c.test.js [ src/c.test.js ]',
  "Error: Cannot find module './missing.js' imported from '/repo/src/c.test.js'",
  '⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[1/3]⎯',
  '',
  ' FAIL  src/d.test.js > hooked',
  'Error: boom',
  '⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯⎯[2/3]⎯',
  '',
  '⎯⎯⎯⎯⎯⎯⎯ Failed Tests 1 ⎯⎯⎯⎯⎯⎯⎯',
  '',
  ' FAIL  src/a.test.js > top fails',
  'AssertionError: expected 1 to be 2 // Object.is equality',
].join('\n');

// bun 1.3.6, stderr, the source excerpts and stack lines cut
const BUN_FAILING = [
  'test/b.test.ts:',
  'error: expect(received).toBe(expected)',
  '(fail) b fails [7.05ms]',
  '',
  'test/a.test.ts:',
  'error: expect(received).toBe(expected)',
  '(fail) top fails [0.24ms]',
  'error: expect(received).toBe(expected)',
  '(fail) group > inner fails [0.16ms]',
  '',
  ' 2 pass',
  ' 3 fail',
  ' 3 expect() calls',
  'Ran 5 tests across 2 files. [211.00ms]',
].join('\n');

test('failingTests, node: each failing test with its parents and the file of its location; a suite is no test, `\\#` is unescaped', () => {
  const ids = failingTests('node', TAP_FAILING, { cwd: '/repo', top: '/repo' });
  assert.deepEqual(ids, [
    'tests/a.test.mjs :: top fails',
    'tests/a.test.mjs :: group > inner fails',
    'tests/a.test.mjs :: parent > child fails',
    'tests/a.test.mjs :: parent',
    'tests/b.test.mjs :: b # hash fails',
  ]);
  const summary = parseSummary('node', TAP_FAILING);
  assert.equal(summary.failed, 5);
  // the run's whole failure: one line per test, no `FAILED ?`
  assert.deepEqual(failedLines({ ok: false, min: 3, summary, ids }), ids.map((id) => `run-counted: FAILED ${id}`));
  // a result with no location names no file: `?`, and the run's failure is not whole
  assert.deepEqual(failingTests('node', TAP_FAIL), ['? :: broken']);
  assert.deepEqual(failedLines({ ok: false, min: 1, summary: parseSummary('node', TAP_FAIL), ids: ['? :: broken'] }), ['run-counted: FAILED ? :: broken', 'run-counted: FAILED ?']);
  // a skipped test is no failure; a directive on a `not ok` (todo) is none either
  assert.deepEqual(failingTests('node', 'not ok 1 - later # TODO\n  ---\n  type: \'test\'\n  ...\n'), []);
});

// node's own output for a suite whose after hook threw beside a failing test of another file: the
// hook counts in no `# fail` (node 22 and 26 print the same fields)
const TAP_HOOK_FAILED = [
  'TAP version 13',
  '# Subtest: grp3',
  '    # Subtest: fine',
  '    ok 1 - fine',
  '      ---',
  '      duration_ms: 0.218208',
  "      type: 'test'",
  '      ...',
  '    1..1',
  'not ok 1 - grp3',
  '  ---',
  '  duration_ms: 0.665791',
  "  type: 'suite'",
  "  location: '/repo/tests/c.test.mjs:2:1'",
  "  failureType: 'hookFailed'",
  "  error: 'after only'",
  "  code: 'ERR_TEST_FAILURE'",
  '  ...',
  '# Subtest: two',
  'not ok 2 - two',
  '  ---',
  '  duration_ms: 0.269458',
  "  type: 'test'",
  "  location: '/repo/tests/e.test.mjs:2:1'",
  "  failureType: 'testCodeFailure'",
  "  error: 'x'",
  "  code: 'ERR_TEST_FAILURE'",
  '  ...',
  '1..2',
  '# tests 2',
  '# suites 1',
  '# pass 1',
  '# fail 1',
  '# cancelled 0',
  '# skipped 0',
  '# todo 0',
  '# duration_ms 34.934',
].join('\n');

test('failingTests, node: a suite that failed for itself (its hook, its describe body) is a `?`, so the run is never its tests alone', () => {
  const ids = failingTests('node', TAP_HOOK_FAILED, { cwd: '/repo', top: '/repo' });
  assert.deepEqual(ids, ['? :: grp3', 'tests/e.test.mjs :: two']);
  const summary = parseSummary('node', TAP_HOOK_FAILED);
  assert.equal(summary.failed, 1, 'node counts the hook in no # fail');
  assert.deepEqual(failedLines({ ok: false, min: 1, summary, ids }).at(-1), 'run-counted: FAILED ?');
  const describeThrew = TAP_HOOK_FAILED.replace("failureType: 'hookFailed'", "failureType: 'testCodeFailure'");
  assert.deepEqual(failingTests('node', describeThrew, { cwd: '/repo', top: '/repo' })[0], '? :: grp3');
});

test('failingTests, vitest: the FAIL lines of Failed Tests; a Failed Suites section is a `?` (its files are not in the Tests count)', () => {
  const ids = failingTests('vitest', VITEST_FAILING, { cwd: '/repo', top: '/repo' });
  assert.deepEqual(ids, ['src/a.test.js :: top fails', 'src/a.test.js :: group > inner fails', 'src/b.test.js :: b fails']);
  assert.equal(failedLines({ ok: false, min: 2, summary: parseSummary('vitest', VITEST_FAILING), ids }).includes('run-counted: FAILED ?'), false);
  const suites = failingTests('vitest', VITEST_SUITES, { cwd: '/repo', top: '/repo' });
  assert.deepEqual(suites, ['? :: Failed Suites 2', 'src/a.test.js :: top fails']);
  assert.deepEqual(failedLines({ ok: false, min: 1, summary: parseSummary('vitest', VITEST_SUITES), ids: suites }).at(-1), 'run-counted: FAILED ?');
  // in colour, in a workspace (`|project|` before the file), and a FAIL line that names no test
  assert.deepEqual(failingTests('vitest', `${ESC}[41m${ESC}[1m FAIL ${ESC}[22m${ESC}[49m src/a.test.js${ESC}[2m > ${ESC}[22mtop fails\n`), ['src/a.test.js :: top fails']);
  assert.deepEqual(failingTests('vitest', ' FAIL  |unit| src/a.test.ts > group > t\n'), ['src/a.test.ts :: group > t']);
  assert.deepEqual(failingTests('vitest', ' FAIL  src/c.test.js [ src/c.test.js ]\n'), ['? :: FAIL  src/c.test.js [ src/c.test.js ]']);
});

test("failingTests: a path printed from inside a package is the one file of the top's it is the tail of", () => {
  const pkg = ' FAIL  test/keys.test.ts > signs\n';
  const files = new Set(['packages/keys/test/keys.test.ts', 'packages/keys/src/keys.ts', 'packages/web/test/app.test.ts']);
  // `pnpm --filter keys test` from the top: vitest prints the path from packages/keys
  assert.deepEqual(failingTests('vitest', pkg, { cwd: '/repo', top: '/repo', files }), ['packages/keys/test/keys.test.ts :: signs']);
  // without the file list, or with no top, the path stays as resolved (the gate fails closed)
  assert.deepEqual(failingTests('vitest', pkg, { cwd: '/repo', top: '/repo' }), ['test/keys.test.ts :: signs']);
  assert.deepEqual(failingTests('vitest', pkg, { cwd: '/repo', files }), ['test/keys.test.ts :: signs']);
  // two packages with that tail: never a guess
  const two = new Set([...files, 'packages/wallet/test/keys.test.ts']);
  assert.deepEqual(failingTests('vitest', pkg, { cwd: '/repo', top: '/repo', files: two }), ['test/keys.test.ts :: signs']);
  // a file at the top itself is the one the path names, as before
  const atTop = new Set([...files, 'test/keys.test.ts']);
  assert.deepEqual(failingTests('vitest', pkg, { cwd: '/repo', top: '/repo', files: atTop }), ['test/keys.test.ts :: signs']);
  // a tail matches at a directory boundary only
  const near = new Set(['packages/keys/mytest/keys.test.ts']);
  assert.deepEqual(failingTests('vitest', pkg, { cwd: '/repo', top: '/repo', files: near }), ['test/keys.test.ts :: signs']);
  // an absolute path names its file exactly, even with a listed file of the same tail
  const deep = new Set([...files, 'vendor/repo/test/keys.test.ts']);
  assert.deepEqual(failingTests('vitest', ' FAIL  /repo/test/keys.test.ts > signs\n', { cwd: '/repo', top: '/repo', files: deep }), ['test/keys.test.ts :: signs']);
  assert.deepEqual(failingTests('vitest', ' FAIL  /elsewhere/test/keys.test.ts > signs\n', { cwd: '/repo', top: '/repo', files }), ['/elsewhere/test/keys.test.ts :: signs']);
  assert.deepEqual(failingTests('vitest', ' FAIL  ../test/keys.test.ts > signs\n', { cwd: '/repo/packages/web', top: '/repo', files }), ['packages/test/keys.test.ts :: signs']);
  // each failing test of one file takes the same match
  assert.deepEqual(failingTests('vitest', `${pkg} FAIL  test/keys.test.ts > verifies\n`, { cwd: '/repo', top: '/repo', files }), ['packages/keys/test/keys.test.ts :: signs', 'packages/keys/test/keys.test.ts :: verifies']);
  // a gate run inside the package resolves against its cwd, as before
  assert.deepEqual(failingTests('vitest', pkg, { cwd: '/repo/packages/keys', top: '/repo', files }), ['packages/keys/test/keys.test.ts :: signs']);
});

test('failingTests, bun: each (fail) line under the file line before it; the closing list is not read again', () => {
  const ids = failingTests('bun', BUN_FAILING, { cwd: '/repo', top: '/repo' });
  assert.deepEqual(ids, ['test/b.test.ts :: b fails', 'test/a.test.ts :: top fails', 'test/a.test.ts :: group > inner fails']);
  assert.equal(failedLines({ ok: false, min: 2, summary: parseSummary('bun', BUN_FAILING), ids }).length, 3);
  // bun's closing list repeats the failures without their files: none of them lands under test/a.test.ts
  const closing = `${BUN_FAILING}\n\n3 tests failed:\n(fail) b fails [7.05ms]\n(fail) top fails [0.24ms]\n(fail) group > inner fails [0.16ms]\n`;
  assert.deepEqual(failingTests('bun', closing, { cwd: '/repo', top: '/repo' }), ids);
  // a file that did not load: bun counts it in fail with no (fail) line, and adds an error counter
  const load = 'c.test.js:\n# Unhandled error between tests\na.test.js:\n(fail) top fails [3.53ms]\n 1 pass\n 2 fail\n 1 error\n 1 expect() calls\nRan 3 tests across 2 files. [162.00ms]\n';
  const loadIds = failingTests('bun', load);
  assert.deepEqual(loadIds, ['a.test.js :: top fails']);
  assert.equal(failedLines({ ok: false, min: 1, summary: parseSummary('bun', load), ids: loadIds }).at(-1), 'run-counted: FAILED ?');
});

test("failingTests, pytest and playwright: pytest's short summary, a parameter's ` - ` kept; the tests under playwright's `failed` line, a project kept in the title", () => {
  const py = [
    '=========================== short test summary info ============================',
    'FAILED tests/test_a.py::test_b - assert 1 == 2',
    'FAILED tests/test_a.py::TestX::test_y',
    '========================= 2 failed, 3 passed in 0.12s ==========================',
  ].join('\n');
  const pyIds = failingTests('pytest', py, { cwd: '/repo', top: '/repo' });
  assert.deepEqual(pyIds, ['tests/test_a.py :: test_b', 'tests/test_a.py :: TestX::test_y']);
  assert.equal(failedLines({ ok: false, min: 3, summary: parseSummary('pytest', py), ids: pyIds }).length, 2);
  // a parameter that holds ` - ` stays in the id, so two such cases never share one
  const params = [
    'FAILED tests/test_a.py::test_p[a - b] - assert 1 == 2',
    'FAILED tests/test_a.py::test_p[a - c]',
    'FAILED tests/test_a.py::test_p[x[1] - y] - ValueError: no',
    'FAILED tests/test_a.py::test_q[open - x',
    'FAILED tests/test_a.py::test_r extra words',
  ].join('\n');
  assert.deepEqual(failingTests('pytest', params, { cwd: '/repo', top: '/repo' }), [
    'tests/test_a.py :: test_p[a - b]',
    'tests/test_a.py :: test_p[a - c]',
    'tests/test_a.py :: test_p[x[1] - y]',
    '? :: tests/test_a.py::test_q[open - x',
    '? :: tests/test_a.py::test_r extra words',
  ]);
  const pw = [
    '  1 failed',
    '    t/a.spec.mjs:5:1 › broken ──────────────────────',
    '  1 flaky',
    '    t/a.spec.mjs:4:1 › flaky ───────────────────────',
    '  1 passed (1.3s)',
  ].join('\n');
  const pwIds = failingTests('playwright', pw);
  // the flaky test is no failing test, and its counter keeps the failure from being whole
  assert.deepEqual(pwIds, ['t/a.spec.mjs :: broken']);
  assert.equal(failedLines({ ok: false, min: 1, summary: parseSummary('playwright', pw), ids: pwIds }).at(-1), 'run-counted: FAILED ?');
  assert.deepEqual(failingTests('playwright', '  2 failed\n    [chromium] › tests/a.spec.ts:3:5 › group › title ─────\n    something else\n  1 passed (2.0s)\n'), [
    'tests/a.spec.ts :: [chromium] group › title',
    '? :: something else',
  ]);
});

test('failingTests: the file is relative to the top when inside it, absolute outside it, relative to cwd with no top', () => {
  const line = ' FAIL  src/a.test.ts > t\n';
  assert.deepEqual(failingTests('vitest', line, { cwd: '/repo/packages/x', top: '/repo' }), ['packages/x/src/a.test.ts :: t']);
  assert.deepEqual(failingTests('vitest', line, { cwd: '/elsewhere', top: '/repo' }), ['/elsewhere/src/a.test.ts :: t']);
  assert.deepEqual(failingTests('vitest', line, { cwd: '/repo/packages/x' }), ['src/a.test.ts :: t']);
  const url = "not ok 1 - u\n  ---\n  type: 'test'\n  location: 'file:///repo/t/u.test.mjs:1:1'\n  ...\n";
  assert.deepEqual(failingTests('node', url, { cwd: '/repo', top: '/repo' }), ['t/u.test.mjs :: u']);
  // each id once
  assert.deepEqual(failingTests('vitest', `${line}${line}`, { cwd: '/repo', top: '/repo' }), ['src/a.test.ts :: t']);
  assert.throws(() => failingTests('jest', line), /unknown kind: jest/);
});

test('failedLines: nothing for a pass; `FAILED ?` unless the named tests are the whole failure of a run that ran to its end', () => {
  const s = (extra = {}) => ({ passed: 2, failed: 2, unknown: [], problems: [], markers: [], ...extra });
  const ids = ['a.test.mjs :: one', 'a.test.mjs :: two'];
  const named = ids.map((id) => `run-counted: FAILED ${id}`);
  assert.deepEqual(failedLines({ ok: true, min: 1, summary: s(), ids: [] }), []);
  assert.deepEqual(failedLines({ ok: false, min: 4, summary: s(), ids }), named);
  const partial = (args) => assert.deepEqual(failedLines({ ok: false, min: 1, summary: s(), ids, ...args }), [...named, 'run-counted: FAILED ?'], JSON.stringify(args));
  partial({ signal: 'SIGKILL' });
  partial({ interrupted: 'SIGTERM' });
  partial({ spawnError: 'ENOENT' });
  partial({ summary: null });
  partial({ summary: s({ problems: ['2 vitest summary lines in the output (one expected)'] }) });
  partial({ summary: s({ unknown: ['1 error'] }) });
  partial({ summary: s({ markers: ['ok 2 - later # SKIP'] }) });
  for (const c of BAD_COUNTERS.filter((c) => c !== 'failed')) partial({ summary: s({ [c]: 1 }) });
  partial({ summary: s({ failed: 3 }) });
  partial({ min: 5 });
  assert.deepEqual(failedLines({ ok: false, min: 1, summary: s(), ids: ['? :: one', ids[1]] }).at(-1), 'run-counted: FAILED ?');
  // a failure with no failing test named (an exit code alone): `FAILED ?` only
  assert.deepEqual(failedLines({ ok: false, min: 1, summary: s({ failed: 0 }), ids: [] }), ['run-counted: FAILED ?']);
});

test('failedLines: skips under --max-skipped are no failure, so the named tests can be the whole of it; over the ceiling they are not', () => {
  const s = parseSummary('vitest', '      Tests  1 failed | 2 passed | 2 skipped (5)\n');
  const ids = ['src/a.test.ts :: t'];
  assert.deepEqual(failedLines({ ok: false, min: 2, maxSkipped: 2, summary: s, ids }), ['run-counted: FAILED src/a.test.ts :: t']);
  assert.deepEqual(failedLines({ ok: false, min: 2, maxSkipped: 3, summary: s, ids }), ['run-counted: FAILED src/a.test.ts :: t']);
  for (const maxSkipped of [undefined, 0, 1]) {
    assert.deepEqual(failedLines({ ok: false, min: 2, maxSkipped, summary: s, ids }), ['run-counted: FAILED src/a.test.ts :: t', 'run-counted: FAILED ?'], String(maxSkipped));
  }
  // the ceiling is the skipped counter's alone: a todo still makes the failure more than its tests
  assert.deepEqual(failedLines({ ok: false, min: 2, maxSkipped: 5, summary: { ...s, todo: 1 }, ids }).at(-1), 'run-counted: FAILED ?');
});

// ---- narrowing a retry to its failing files (RUN_COUNTED_ONLY), timing a run

test("narrowArgv: each kind's own argv keeps its flags and their values, and its test files become the given ones", () => {
  const f = ['tests/a.test.mjs'];
  const cases = [
    ['node', ['node', '--import', 'tsx', '--test', '--test-reporter=tap', '--test-concurrency', '1', 'tests/', 'more.test.mjs'], ['node', '--import', 'tsx', '--test', '--test-reporter=tap', '--test-concurrency', '1', ...f]],
    ['node', ['/usr/local/bin/node', '--test', '--test-reporter', 'tap', '--env-file=.env', '-C', 'dev', 'a.test.mjs'], ['/usr/local/bin/node', '--test', '--test-reporter', 'tap', '--env-file=.env', '-C', 'dev', ...f]],
    ['vitest', ['npx', 'vitest', 'run', '--project', 'unit', 'src/x'], ['npx', 'vitest', 'run', '--project', 'unit', ...f]],
    ['vitest', ['pnpm', 'exec', 'vitest', 'run', '--silent'], ['pnpm', 'exec', 'vitest', 'run', '--silent', ...f]],
    ['vitest', ['bunx', 'vitest', 'run', 'a', 'b'], ['bunx', 'vitest', 'run', ...f]],
    ['vitest', ['node_modules/.bin/vitest', 'run', '--config=vitest.config.ts'], ['node_modules/.bin/vitest', 'run', '--config=vitest.config.ts', ...f]],
    ['bun', ['bun', 'test', '--timeout', '5000', 'test/'], ['bun', 'test', '--timeout', '5000', ...f]],
    ['pytest', ['pytest', '-q', '-k', 'not slow', '-o', 'x=1', 'tests/', 'tests/test_a.py::test_b'], ['pytest', '-q', '-k', 'not slow', '-o', 'x=1', ...f]],
    ['pytest', ['python3', '-m', 'pytest', '-rfE', '--rootdir', '.', 'tests'], ['python3', '-m', 'pytest', '-rfE', '--rootdir', '.', ...f]],
    ['playwright', ['npx', 'playwright', 'test', '--project', 'chromium', '-j', '2', 'e2e/'], ['npx', 'playwright', 'test', '--project', 'chromium', '-j', '2', ...f]],
    ['playwright', ['pnpm', 'exec', 'playwright', 'test', '--grep=@smoke'], ['pnpm', 'exec', 'playwright', 'test', '--grep=@smoke', ...f]],
  ];
  for (const [kind, argv, want] of cases) assert.deepEqual(explainNarrow(kind, argv, f), { argv: want }, `${kind}: ${argv.join(' ')}`);
  assert.deepEqual(narrowArgv('node', ['node', '--test', 'a.test.mjs'], ['x/a.test.mjs', 'x/b.test.mjs']), ['node', '--test', 'x/a.test.mjs', 'x/b.test.mjs']);
});

test('narrowArgv: null, with its why, for a script or a shell, a flag it cannot read, vitest without run, and files that are not top-relative', () => {
  const f = ['a.test.mjs'];
  const why = (kind, argv, files = f) => {
    assert.equal(narrowArgv(kind, argv, files), null, `${kind}: ${argv.join(' ')}`);
    return explainNarrow(kind, argv, files).why;
  };
  for (const [kind, argv] of [
    ['node', ['npm', 'test']],
    ['vitest', ['pnpm', '-s', '--filter', 'web', 'test']],
    ['vitest', ['yarn', 'test']],
    ['bun', ['bun', 'run', 'test']],
    ['node', ['bash', '-c', 'node --test']],
    ['pytest', ['sh', 'run-tests.sh']],
    ['playwright', ['npx', 'playwright', 'show-report']],
  ]) assert.equal(why(kind, argv), NOT_RUNNER);
  assert.equal(why('node', ['node', 'tests/run-all.js']), 'no --test');
  assert.equal(why('node', ['node', 'script.mjs', '--test']), 'no --test');
  assert.equal(why('node', ['node', '--test', '--experimental-something', 'a.test.mjs']), 'unknown flag --experimental-something');
  assert.equal(why('pytest', ['pytest', '-n', '4', 'tests']), 'unknown flag -n');
  assert.equal(why('node', ['node', '--test', '--', 'a.test.mjs']), 'unknown flag --');
  assert.equal(why('vitest', ['npx', 'vitest']), 'vitest without run');
  assert.equal(why('vitest', ['npx', 'vitest', 'related', '--run', 'src/a.ts']), 'vitest related');
  assert.equal(why('vitest', ['npx', 'vitest', 'run', '--changed', 'main']), 'vitest --changed');
  // vitest and playwright with --shard, as node with --test-shard: the shard drops tests without counting them
  for (const argv of [['npx', 'vitest', 'run', '--shard', '1/2'], ['npx', 'vitest', 'run', '--shard=1/2'], ['npx', 'playwright', 'test', '--shard', '1/2'], ['npx', 'playwright', 'test', '--shard=1/2']]) {
    assert.equal(why(argv[1], argv, ['tests/a.test.ts']), '--shard drops tests without counting them');
  }
  assert.equal(why('jest', ['jest']), 'unknown kind jest');
  const node = ['node', '--test', 'a.test.mjs'];
  assert.equal(why('node', node, []), 'no files');
  assert.equal(why('node', node, ['a\nb.test.mjs']), 'a file name holds a newline');
  for (const bad of ['/repo/a.test.mjs', '../a.test.mjs', 'x/../../a.test.mjs']) assert.equal(why('node', node, [bad]), `${bad} is not a relative path inside the top`);
  assert.equal(why('node', node, ['--test-only']), '--test-only reads as a flag');
});

test('narrowArgv: a value flag with no value, or an unknown flag wherever it stands, is not narrowed, so no requested file becomes a value', () => {
  const why = (kind, argv, files = ['a.test.mjs']) => {
    assert.equal(narrowArgv(kind, argv, files), null, `${kind}: ${argv.join(' ')}`);
    return explainNarrow(kind, argv, files).why;
  };
  // the files appended after a trailing flag would be its value: pytest --ignore test_a.py test_b.py
  assert.equal(why('pytest', ['pytest', 'old.py', '--ignore'], ['test_a.py', 'test_b.py']), 'unknown flag --ignore');
  assert.equal(why('node', ['node', '--test', 'old.test.mjs', '--import'], ['a.test.mjs', 'b.test.mjs']), 'flag --import has no value');
  assert.equal(why('vitest', ['npx', 'vitest', 'run', 'src/a.test.ts', '--sequence.shuffle']), 'unknown flag --sequence.shuffle');
  assert.equal(why('bun', ['bun', 'test', '--watch', '--bail', 'test/']), 'unknown flag --watch');
  assert.equal(why('playwright', ['npx', 'playwright', 'test', '--last-failed', '--quiet', 'e2e/']), 'unknown flag --last-failed');
  // still narrowed: a known bool flag last, a value flag with its value, a flag with its value after =
  const f = ['tests/a.test.mjs'];
  assert.deepEqual(explainNarrow('node', ['node', '--test', 'old.test.mjs', '--test-force-exit'], f), { argv: ['node', '--test', '--test-force-exit', ...f] });
  assert.deepEqual(explainNarrow('pytest', ['pytest', 'tests', '-k', 'fast'], f), { argv: ['pytest', '-k', 'fast', ...f] });
  assert.deepEqual(explainNarrow('bun', ['bun', 'test', 'test/', '--seed=7'], f), { argv: ['bun', 'test', '--seed=7', ...f] });
});

test('timingArgv: a JUnit reporter to the given file per kind, the reporter flags the argv had dropped; null for a script', () => {
  const o = '/t/out.xml';
  assert.deepEqual(timingArgv('node', ['node', '--test', '--test-reporter=tap', '--test-reporter', 'spec', '--test-reporter-destination', 'stdout', 'a.test.mjs'], o), {
    argv: ['node', '--test-reporter=junit', `--test-reporter-destination=${o}`, '--test', 'a.test.mjs'],
    env: {},
  });
  assert.deepEqual(timingArgv('vitest', ['npx', 'vitest', 'run', '--reporter=dot', '--outputFile.json', 'r.json', 'src'], o), { argv: ['npx', 'vitest', 'run', '--reporter=junit', `--outputFile.junit=${o}`, 'src'], env: {} });
  assert.deepEqual(timingArgv('bun', ['bun', 'test', 'test/'], o), { argv: ['bun', 'test', '--reporter=junit', `--reporter-outfile=${o}`, 'test/'], env: {} });
  assert.deepEqual(timingArgv('pytest', ['python', '-m', 'pytest', '-q', 'tests'], o), { argv: ['python', '-m', 'pytest', `--junitxml=${o}`, '-o', 'junit_family=xunit1', '-q', 'tests'], env: {} });
  assert.deepEqual(timingArgv('playwright', ['npx', 'playwright', 'test', '--reporter', 'list'], o), { argv: ['npx', 'playwright', 'test', '--reporter=junit'], env: { PLAYWRIGHT_JUNIT_OUTPUT_NAME: o } });
  for (const [kind, argv] of [['node', ['npm', 'test']], ['vitest', ['pnpm', 'test']], ['bun', ['bun', 'run', 'test']], ['pytest', ['make', 'test']], ['playwright', ['yarn', 'e2e']]]) assert.equal(timingArgv(kind, argv, o), null, kind);
});

test("turbo-vitest: never narrowed for a retry and never timed, whatever its argv: turbo runs each workspace's script", () => {
  const files = ['packages/web/src/index.test.ts'];
  for (const argv of [['bun', 'run', 'test', '--force'], ['npx', 'turbo', 'run', 'test', '--force'], ['npx', 'vitest', 'run', 'src/a.test.ts']]) {
    assert.equal(narrowArgv('turbo-vitest', argv, files), null, argv.join(' '));
    assert.deepEqual(explainNarrow('turbo-vitest', argv, files), { why: TURBO_WHY }, argv.join(' '));
    assert.equal(timingArgv('turbo-vitest', argv, '/t/out.xml'), null, argv.join(' '));
  }
  assert.match(TURBO_WHY, /turbo runs each workspace's own script/);
});

// ---- the wrapper

const tempDirs = [];
process.on('exit', () => {
  for (const d of tempDirs) fs.rmSync(d, { recursive: true, force: true });
});
function tmp() {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'run-counted-')));
  tempDirs.push(d);
  return d;
}

/** A runner that prints `out` on stdout (and `err` on stderr) and exits `code`. */
function fakeRunner(dir, out, { code = 0, err = '' } = {}) {
  const file = path.join(dir, `fake-${tempDirs.length}-${Math.random().toString(36).slice(2)}.mjs`);
  fs.writeFileSync(file, `process.stdout.write(${JSON.stringify(out)});\nprocess.stderr.write(${JSON.stringify(err)});\nprocess.exitCode = ${code};\n`);
  return [process.execPath, file];
}

let hermeticHome = null;
function wrapEnv(env = {}) {
  const base = { ...process.env };
  // the wrapper and what it runs never see the host's home, harness home or a repository's bindings
  hermeticHome ??= tmp();
  base.HOME = hermeticHome;
  base.HARNESS_HOME = path.join(hermeticHome, 'harness-home');
  base.HARNESS_BINDINGS = 'off';
  // git sets GIT_DIR, GIT_WORK_TREE and GIT_INDEX_FILE inside hooks: the wrapper's git and a fixture's
  // must not reach the caller's repository
  for (const k of Object.keys(base)) if (k.startsWith('GIT_')) delete base[k];
  base.GIT_CONFIG_GLOBAL = os.devNull;
  base.GIT_CONFIG_NOSYSTEM = '1';
  delete base.NODE_OPTIONS;
  // node --test marks its children with NODE_TEST_CONTEXT: a nested `node --test` that inherits it
  // reports to this run instead of printing its own TAP
  delete base.NODE_TEST_CONTEXT;
  return { ...base, ...env };
}

function wrap(args, env = {}, cwd = undefined) {
  return spawnSync(process.execPath, [WRAPPER, ...args], { encoding: 'utf8', env: wrapEnv(env), cwd });
}

test('the wrapper: a passing run ends with COUNTED; a skip, a floor above the count or a non-zero exit fails', () => {
  const d = tmp();
  const pass = wrap(['--kind', 'vitest', '--min', '3', '--', ...fakeRunner(d, '      Tests  3 passed (3)\n')]);
  assert.equal(pass.status, 0, pass.stdout + pass.stderr);
  assert.equal(pass.stdout.trim().split('\n').at(-1), 'COUNTED vitest 3 passed (min 3)');
  const skip = wrap(['--kind', 'vitest', '--min', '2', '--', ...fakeRunner(d, '      Tests  2 passed | 1 skipped (3)\n')]);
  assert.equal(skip.status, 1);
  assert.match(skip.stdout, /^run-counted: FAIL 1 skipped \(must be 0\)$/m);
  assert.equal(wrap(['--kind', 'vitest', '--min', '4', '--', ...fakeRunner(d, '      Tests  3 passed (3)\n')]).status, 1);
  const exit = wrap(['--kind', 'vitest', '--min', '3', '--', ...fakeRunner(d, '      Tests  3 passed (3)\n', { code: 2 })]);
  assert.equal(exit.status, 1);
  assert.match(exit.stdout, /^run-counted: FAIL the command exited 2$/m);
});

test('the wrapper: nothing ran is a FAIL — a filter that matched nothing, a summary on the wrong stream, a missing binary', () => {
  const d = tmp();
  const none = wrap(['--kind', 'vitest', '--min', '1', '--', ...fakeRunner(d, 'No projects matched the filters in "/repo"\n')]);
  assert.equal(none.status, 1);
  assert.match(none.stdout, /^run-counted: FAIL no vitest summary line in the output: nothing ran/m);
  assert.equal(wrap(['--kind', 'vitest', '--min', '1', '--', ...fakeRunner(d, '', { err: '      Tests  3 passed (3)\n' })]).status, 1);
  // bun 1.3 prints its version line on stdout and its results on stderr
  const bun = '\n 1 pass\n 0 fail\nRan 1 test across 1 file. [1.00ms]\n';
  assert.equal(wrap(['--kind', 'bun', '--min', '1', '--', ...fakeRunner(d, 'bun test v1.3.6 (d530ed99)\n', { err: bun })]).status, 0);
  assert.equal(wrap(['--kind', 'bun', '--min', '1', '--', ...fakeRunner(d, bun)]).status, 1);
  const missing = wrap(['--kind', 'bun', '--min', '1', '--', path.join(d, 'no-such-runner')]);
  assert.equal(missing.status, 1);
  assert.match(missing.stdout, /^run-counted: FAIL the command did not start: /m);
  // a path through a file: spawn throws ENOTDIR at once instead of emitting 'error'
  fs.writeFileSync(path.join(d, 'a-file'), '');
  const through = wrap(['--kind', 'vitest', '--min', '1', '--', path.join(d, 'a-file', 'runner')]);
  assert.equal(through.status, 1);
  assert.match(through.stdout, /^run-counted: FAIL the command did not start: spawn ENOTDIR$/m);
  assert.doesNotMatch(through.stderr, /run-counted: Error/);
  // the child's output ended without a newline: COUNTED still starts a line
  const tail = wrap(['--kind', 'vitest', '--min', '1', '--', ...fakeRunner(d, '      Tests  1 passed (1)\nno newline')]);
  assert.match(tail.stdout, /^COUNTED vitest 1 passed \(min 1\)$/m);
});

test("the wrapper over node's own runner: TAP passes, a skipped suite fails, the spec reporter names the fix, a filter is a usage error", () => {
  const d = tmp();
  fs.writeFileSync(path.join(d, 'a.test.mjs'), "import { test } from 'node:test';\ntest('one', () => {});\ntest('two', () => {});\n");
  fs.writeFileSync(path.join(d, 'b.test.mjs'), "import { describe, test } from 'node:test';\ntest('one', () => {});\ndescribe.skip('later', () => { test('inner', () => {}); });\n");
  const tap = (file, extra = []) => wrap(['--kind', 'node', '--min', '1', '--', process.execPath, '--test', '--test-reporter=tap', ...extra, path.join(d, file)]);
  const ok = tap('a.test.mjs');
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /^COUNTED node 2 passed \(min 1\)$/m);
  const skipped = tap('b.test.mjs');
  assert.equal(skipped.status, 1);
  assert.match(skipped.stdout, /^run-counted: FAIL skip, todo or expected-failure marker in the output: "ok 2 - later # SKIP"$/m);
  const spec = wrap(['--kind', 'node', '--min', '1', '--', process.execPath, '--test', '--test-reporter=spec', path.join(d, 'a.test.mjs')]);
  assert.equal(spec.status, 1);
  assert.match(spec.stdout, /the node kind reads --test-reporter=tap/);
  assert.equal(tap('a.test.mjs', ['--test-name-pattern=one']).status, 2);
});

test("the wrapper over node's own runner: a file that registers no tests fails, alone or beside a real test file", () => {
  const d = tmp();
  fs.writeFileSync(path.join(d, 'empty.test.mjs'), '');
  fs.writeFileSync(path.join(d, 'real.test.mjs'), "import { test } from 'node:test';\ntest('one', () => {});\n");
  // relative names, run from the directory: node names the empty file by the path it was given
  const tap = (...files) => wrap(['--kind', 'node', '--min', '1', '--', process.execPath, '--test', '--test-reporter=tap', ...files], {}, d);
  // and by an absolute path whose directory name has a space
  const spaced = path.join(d, 'a dir');
  fs.mkdirSync(spaced);
  fs.writeFileSync(path.join(spaced, 'empty.test.mjs'), '');
  const abs = tap(path.join(spaced, 'empty.test.mjs'));
  assert.equal(abs.status, 1, abs.stdout + abs.stderr);
  assert.match(abs.stdout, / dir\/empty\.test\.mjs registered no tests: node counted the file itself as one passing test$/m);
  for (const r of [tap('empty.test.mjs'), tap('empty.test.mjs', 'real.test.mjs')]) {
    assert.equal(r.status, 1, r.stdout + r.stderr);
    assert.match(r.stdout, /^run-counted: FAIL empty\.test\.mjs registered no tests: node counted the file itself as one passing test$/m);
    assert.doesNotMatch(r.stdout, /^COUNTED/m);
  }
});

test('the wrapper over two node runs in one command: the first failed, the last exited 0, and the gate fails', () => {
  const d = tmp();
  fs.writeFileSync(path.join(d, 'fail.test.mjs'), "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\ntest('broken', () => { assert.equal(1, 2); });\n");
  fs.writeFileSync(path.join(d, 'pass.test.mjs'), "import { test } from 'node:test';\ntest('fine', () => {});\n");
  const both = path.join(d, 'both.mjs');
  const runs = ['fail.test.mjs', 'pass.test.mjs'].map((f) => path.join(d, f));
  fs.writeFileSync(both, `import { spawnSync } from 'node:child_process';\nlet code = 0;\nfor (const f of ${JSON.stringify(runs)}) code = spawnSync(process.execPath, ['--test', '--test-reporter=tap', f], { stdio: 'inherit' }).status;\nprocess.exitCode = code;\n`);
  const r = wrap(['--kind', 'node', '--min', '1', '--', process.execPath, both]);
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /^# fail 1$/m);
  assert.match(r.stdout, /^run-counted: FAIL 2 node summaries in the output \(one expected\)$/m);
  assert.doesNotMatch(r.stdout, /^COUNTED/m);
});

test('the wrapper over turbo: a workspace that ran nothing or failed fails the gate, ending with FAILED ?; a retry is never narrowed', () => {
  const d = tmp();
  const zero = wrap(['--kind', 'turbo-vitest', '--min', '8', '--', ...fakeRunner(d, TURBO_ONE_ZERO)]);
  assert.equal(zero.status, 1, zero.stdout + zero.stderr);
  assert.match(zero.stdout, /^run-counted: FAIL @shop\/web: no vitest summary line for test: nothing ran in this workspace$/m);
  assert.doesNotMatch(zero.stdout, /^COUNTED/m);
  const ok = wrap(['--kind', 'turbo-vitest', '--min', '21', '--', ...fakeRunner(d, turboTwo('test:bun'))]);
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.equal(ok.stdout.trim().split('\n').at(-1), 'COUNTED turbo-vitest 21 passed (min 21)');
  const failing = wrap(['--kind', 'turbo-vitest', '--min', '20', '--', ...fakeRunner(d, TURBO_FAILING, { code: 1 })], { RUN_GATES_TOP: d }, d);
  assert.equal(failing.status, 1, failing.stdout + failing.stderr);
  assert.match(failing.stdout, /^run-counted: FAIL @shop\/web: 1 failed$/m);
  assert.equal(failing.stdout.trim().split('\n').at(-1), 'run-counted: FAILED ?');
  const only = path.join(d, 'only');
  fs.writeFileSync(only, 'packages/web/src/index.test.ts\n');
  const retry = wrap(['--kind', 'turbo-vitest', '--min', '21', '--', ...fakeRunner(d, turboTwo('test'))], { RUN_GATES_TOP: d, RUN_COUNTED_ONLY: only }, d);
  assert.equal(retry.stdout.split('\n')[0], `run-counted: cannot narrow (${TURBO_WHY}); the whole command runs`);
  assert.equal(retry.status, 0, retry.stdout + retry.stderr);
  assert.equal(retry.stdout.trim().split('\n').at(-1), 'COUNTED turbo-vitest 21 passed (min 21)');
});

test('the wrapper: --max-skipped lets skips pass up to the ceiling, names each workspace over it, and a bad value exits 2', () => {
  const d = tmp();
  const runner = fakeRunner(d, TURBO_SOME_SKIPS);
  const under = wrap(['--kind', 'turbo-vitest', '--min', '20', '--max-skipped', '3', '--', ...runner]);
  assert.equal(under.status, 0, under.stdout + under.stderr);
  assert.deepEqual(under.stdout.trim().split('\n').slice(-2), ['run-counted: 3 skipped (max 3): @shop/web 1, @shop/api 2', 'COUNTED turbo-vitest 20 passed (min 20)']);
  const over = wrap(['--kind', 'turbo-vitest', '--min', '20', '--max-skipped', '2', '--', ...runner]);
  assert.equal(over.status, 1);
  assert.match(over.stdout, /^run-counted: FAIL 3 skipped \(must be 2 or fewer: --max-skipped\): @shop\/web 1, @shop\/api 2$/m);
  assert.doesNotMatch(over.stdout, /^COUNTED/m);
  const unset = wrap(['--kind', 'turbo-vitest', '--min', '20', '--', ...runner]);
  assert.equal(unset.status, 1);
  assert.match(unset.stdout, /^run-counted: FAIL 3 skipped \(must be 0\): @shop\/web 1, @shop\/api 2$/m);
  const failed = wrap(['--kind', 'vitest', '--min', '1', '--max-skipped', '5', '--', ...fakeRunner(d, '      Tests  1 failed | 1 passed | 1 skipped (3)\n', { code: 1 })]);
  assert.equal(failed.status, 1);
  assert.match(failed.stdout, /^run-counted: FAIL 1 failed \(must be 0\)$/m);
  // a failing test beside skips under the ceiling: the named test is the run's whole failure
  const named = (ceiling) => wrap(['--kind', 'vitest', '--min', '1', '--max-skipped', ceiling, '--', ...fakeRunner(d, ' FAIL  src/a.test.ts > t\n      Tests  1 failed | 1 passed | 1 skipped (3)\n', { code: 1 })], { RUN_GATES_TOP: d }, d);
  assert.equal(named('1').stdout.trim().split('\n').at(-1), 'run-counted: FAILED src/a.test.ts :: t');
  assert.deepEqual(named('0').stdout.trim().split('\n').slice(-2), ['run-counted: FAILED src/a.test.ts :: t', 'run-counted: FAILED ?']);
  for (const v of ['-1', 'x', '2.0', '']) {
    const bad = wrap(['--kind', 'turbo-vitest', '--min', '1', '--max-skipped', v, '--', ...runner]);
    assert.equal(bad.status, 2, `--max-skipped '${v}': ${bad.stdout}${bad.stderr}`);
    assert.match(bad.stderr, /^run-counted: --max-skipped (must be an integer of 0 or more|needs a value)[^\n]*\nusage: .*\[--max-skipped <s>\]/);
  }
  // a command that cannot recurse: a bare `node --test` here, had the guard gone, would find this file again
  assert.equal(wrap(['--kind', 'node', '--min', '1', '--max-skipped', '1', '--', process.execPath, '-e', '']).status, 2);
});

test('the wrapper: a --test flag in its own NODE_OPTIONS fails before the command runs; a usage error exits 2', () => {
  const d = tmp();
  const marker = path.join(d, 'ran');
  const r = wrap(['--kind', 'node', '--min', '1', '--', process.execPath, '-e', `require('fs').writeFileSync(${JSON.stringify(marker)}, '')`], { NODE_OPTIONS: '--test-only' });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^run-counted: FAIL NODE_OPTIONS holds a --test flag/m);
  assert.ok(!fs.existsSync(marker), 'the command ran');
  const usage = wrap(['--kind', 'vitest', '--', process.execPath, '-e', '']);
  assert.equal(usage.status, 2);
  assert.match(usage.stderr, /^run-counted: --min must be an integer[^\n]*\nusage: node scripts\/run-counted\.mjs --kind/);
});

/** Resolve once `check()` holds; throw after `ms`, the bound on a wait that polls for its condition. */
async function until(check, ms, what) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 10));
  }
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code !== 'ESRCH';
  }
}

// run-counted's STOP_GRACE_MS (2 s) and a margin: the bound on a wrapper that must not hang.
const GRACE_BOUND_MS = 4000;
// A wait for something that comes at once on an idle machine (a PID file, a trapped signal, a
// process ending): a loaded test pool can stall a process past 2 s, and a pass returns as soon as
// the condition holds, so this bound only decides how long a real failure takes to report.
const SETTLE_MS = 10_000;

/**
 * A script that writes its PID to `pidFile` (written, then renamed, so it appears whole) once it
 * runs, then waits. `trap`: SIGTERM is caught; `exitOnTrap` then exits 0, else it writes
 * `${pidFile}.term` and keeps waiting. `launch`: it first starts that script on its own pipes.
 */
function waiter(file, pidFile, { trap = false, exitOnTrap = false, launch = null } = {}) {
  const lines = ["import fs from 'node:fs';", "import { spawn } from 'node:child_process';"];
  if (launch) lines.push(`spawn(process.execPath, [${JSON.stringify(launch)}], { stdio: 'inherit' });`);
  if (trap) lines.push(`process.on('SIGTERM', () => ${exitOnTrap ? 'process.exit(0)' : `fs.writeFileSync(${JSON.stringify(`${pidFile}.term`)}, '')`});`);
  lines.push(`fs.writeFileSync(${JSON.stringify(`${pidFile}.part`)}, String(process.pid));`, `fs.renameSync(${JSON.stringify(`${pidFile}.part`)}, ${JSON.stringify(pidFile)});`);
  lines.push('setInterval(() => {}, 1000);');
  fs.writeFileSync(file, `${lines.join('\n')}\n`);
  return file;
}

/** Start the wrapper over `script`; `stop()` kills whatever is left of it and of the PIDs in `pids`. */
function startWrap(script) {
  const w = spawn(process.execPath, [WRAPPER, '--kind', 'node', '--min', '1', '--', process.execPath, script], { env: wrapEnv(), stdio: ['ignore', 'pipe', 'pipe'] });
  const r = { out: '', closed: null, pids: [] };
  w.stdout.on('data', (b) => (r.out += b));
  w.on('close', (code, signal) => (r.closed = { code, signal }));
  r.kill = (sig) => w.kill(sig);
  r.stop = () => {
    if (r.closed === null) w.kill('SIGKILL');
    for (const pid of r.pids) if (alive(pid)) process.kill(pid, 'SIGKILL');
  };
  return r;
}

const pidOf = async (pidFile, r) => {
  await until(() => fs.existsSync(pidFile), SETTLE_MS, `${path.basename(pidFile)} to appear`);
  const pid = Number(fs.readFileSync(pidFile, 'utf8'));
  r.pids.push(pid);
  return pid;
};
const INTERRUPTED = /^run-counted: FAIL interrupted by SIGTERM \(forwarded to the command\)$/m;

test('the wrapper forwards SIGTERM to the command, waits for it and exits 128 + 15, even when the command traps it and exits 0', async () => {
  const d = tmp();
  for (const exitOnTrap of [false, true]) {
    const pidFile = path.join(d, `pid-${exitOnTrap}`);
    const r = startWrap(waiter(path.join(d, `wait-${exitOnTrap}.mjs`), pidFile, { trap: exitOnTrap, exitOnTrap }));
    try {
      const pid = await pidOf(pidFile, r);
      r.kill('SIGTERM');
      await until(() => r.closed !== null, GRACE_BOUND_MS, 'the wrapper to exit');
      assert.deepEqual(r.closed, { code: 143, signal: null }, r.out);
      assert.match(r.out, INTERRUPTED);
      assert.doesNotMatch(r.out, /killed by SIGTERM|^COUNTED/m);
      await until(() => !alive(pid), SETTLE_MS, 'the command to end');
    } finally {
      r.stop();
    }
  }
});

test('the wrapper stops the processes the command started: SIGTERM reaches its whole process group', async () => {
  const d = tmp();
  const pidFile = path.join(d, 'worker.pid');
  const worker = waiter(path.join(d, 'worker.mjs'), pidFile);
  const launcherPid = path.join(d, 'launcher.pid');
  const r = startWrap(waiter(path.join(d, 'launcher.mjs'), launcherPid, { launch: worker }));
  try {
    await pidOf(launcherPid, r);
    const pid = await pidOf(pidFile, r);
    r.kill('SIGTERM');
    await until(() => r.closed !== null, GRACE_BOUND_MS, 'the wrapper to exit');
    assert.deepEqual(r.closed, { code: 143, signal: null }, r.out);
    assert.match(r.out, INTERRUPTED);
    await until(() => !alive(pid), SETTLE_MS, 'the worker to end');
  } finally {
    r.stop();
  }
});

test('the wrapper does not hang on a worker that traps SIGTERM and holds the pipes open after the command exited', async () => {
  const d = tmp();
  const pidFile = path.join(d, 'worker.pid');
  const worker = waiter(path.join(d, 'worker.mjs'), pidFile, { trap: true });
  const launcherPid = path.join(d, 'launcher.pid');
  const r = startWrap(waiter(path.join(d, 'launcher.mjs'), launcherPid, { launch: worker }));
  try {
    await pidOf(launcherPid, r);
    await pidOf(pidFile, r);
    r.kill('SIGTERM');
    await until(() => r.closed !== null, GRACE_BOUND_MS, 'the wrapper to exit');
    assert.deepEqual(r.closed, { code: 143, signal: null }, r.out);
    assert.match(r.out, INTERRUPTED);
  } finally {
    r.stop();
  }
});

test('a second SIGTERM kills a command that traps the first and never exits: exit 128 + 9, the first signal named', async () => {
  const d = tmp();
  const pidFile = path.join(d, 'pid');
  const r = startWrap(waiter(path.join(d, 'stubborn.mjs'), pidFile, { trap: true }));
  try {
    const pid = await pidOf(pidFile, r);
    r.kill('SIGTERM');
    await until(() => fs.existsSync(`${pidFile}.term`), SETTLE_MS, 'the command to get the first SIGTERM');
    r.kill('SIGTERM');
    await until(() => r.closed !== null, GRACE_BOUND_MS, 'the wrapper to exit');
    assert.deepEqual(r.closed, { code: 137, signal: null }, r.out);
    assert.match(r.out, INTERRUPTED);
    await until(() => !alive(pid), SETTLE_MS, 'the command to end');
  } finally {
    r.stop();
  }
});

test('the wrapper names each failing test after its verdict: relative to RUN_GATES_TOP (a link resolved), to its cwd without one', () => {
  const d = tmp();
  fs.mkdirSync(path.join(d, 'pkg'));
  fs.writeFileSync(
    path.join(d, 'pkg', 'a.test.mjs'),
    "import assert from 'node:assert/strict';\nimport { describe, test } from 'node:test';\ntest('passes', () => {});\ntest('top fails', () => { assert.equal(1, 2); });\ndescribe('group', () => { test('inner fails', () => { assert.equal(1, 2); }); });\n",
  );
  fs.writeFileSync(path.join(d, 'pkg', 'b.test.mjs'), "import { test } from 'node:test';\ntest('passes', () => {});\n");
  const node = (file) => ['--kind', 'node', '--min', '1', '--', process.execPath, '--test', '--test-reporter=tap', file];
  const tail = (r) => r.stdout.trim().split('\n').slice(-4);
  const top = wrap(node('a.test.mjs'), { RUN_GATES_TOP: d }, path.join(d, 'pkg'));
  assert.equal(top.status, 1, top.stdout + top.stderr);
  assert.deepEqual(tail(top), [
    'run-counted: FAIL the command exited 1',
    'run-counted: FAIL 2 failed (must be 0)',
    'run-counted: FAILED pkg/a.test.mjs :: top fails',
    'run-counted: FAILED pkg/a.test.mjs :: group > inner fails',
  ]);
  const link = path.join(tmp(), 'top');
  fs.symlinkSync(d, link);
  assert.deepEqual(tail(wrap(node('a.test.mjs'), { RUN_GATES_TOP: link }, path.join(d, 'pkg'))), tail(top));
  assert.deepEqual(tail(wrap(node('a.test.mjs'), { RUN_GATES_TOP: '' }, path.join(d, 'pkg'))).slice(2), [
    'run-counted: FAILED a.test.mjs :: top fails',
    'run-counted: FAILED a.test.mjs :: group > inner fails',
  ]);
  const pass = wrap(node('b.test.mjs'), { RUN_GATES_TOP: d }, path.join(d, 'pkg'));
  assert.equal(pass.status, 0, pass.stdout + pass.stderr);
  assert.doesNotMatch(pass.stdout, /FAILED/);
});

test('the wrapper: a path a workspace runner prints from inside a package is the one file git lists under RUN_GATES_TOP; with a submodule or a nested repository, none is', () => {
  const touch = (d, files) => {
    for (const f of files) {
      fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true });
      fs.writeFileSync(path.join(d, f), '\n');
    }
  };
  const gitIn = (d, ...args) => assert.equal(spawnSync('git', ['-C', d, ...args], { env: wrapEnv() }).status, 0, `git ${args.join(' ')}`);
  const failing = (d, env = {}, banner = '') => {
    const r = wrap(['--kind', 'vitest', '--min', '1', '--', ...fakeRunner(d, `${banner} FAIL  test/keys.test.ts > signs\n      Tests  1 failed | 1 passed (2)\n`, { code: 1 })], { RUN_GATES_TOP: d, ...env }, d);
    assert.equal(r.status, 1, r.stdout + r.stderr);
    return r.stdout.trim().split('\n').at(-1);
  };
  const d = tmp();
  touch(d, ['packages/keys/test/keys.test.ts', 'packages/web/test/app.test.ts']);
  gitIn(d, 'init', '-q');
  assert.equal(failing(d), 'run-counted: FAILED packages/keys/test/keys.test.ts :: signs');
  // packages/keys is a repository of its own: git lists wallet's file only, which is not the one run
  const nested = tmp();
  touch(nested, ['packages/keys/test/keys.test.ts', 'packages/wallet/test/keys.test.ts']);
  gitIn(nested, 'init', '-q');
  gitIn(path.join(nested, 'packages', 'keys'), 'init', '-q');
  assert.equal(failing(nested), 'run-counted: FAILED test/keys.test.ts :: signs');
  // vitest's RUN line names the root its paths are relative to: no search is needed
  assert.equal(failing(nested, {}, ` RUN  v3.2.7 ${path.join(fs.realpathSync(nested), 'packages', 'keys')}\n\n`), 'run-counted: FAILED packages/keys/test/keys.test.ts :: signs');
  const sub = tmp();
  touch(sub, ['packages/wallet/test/keys.test.ts']);
  gitIn(sub, 'init', '-q');
  gitIn(sub, 'update-index', '--add', '--cacheinfo', `160000,${'1'.repeat(40)},packages/keys`);
  assert.equal(failing(sub), 'run-counted: FAILED test/keys.test.ts :: signs');
  // a hook's GIT_INDEX_FILE names another repository's index: the wrapper lists the gate's tree
  assert.equal(failing(d, { GIT_INDEX_FILE: path.join(sub, '.git', 'index') }), 'run-counted: FAILED packages/keys/test/keys.test.ts :: signs');
});

test('failingTests: a vitest path is relative to the root its RUN line names; a |project| path is not', () => {
  const run = (root, body) => ` RUN  v3.2.7 ${root}\n\n${body}`;
  const signs = ' FAIL  test/keys.test.ts > signs\n';
  // a file at the top with that path, a sibling package with that tail, the run's own file unlisted
  const files = new Set(['test/keys.test.ts', 'packages/wallet/test/keys.test.ts']);
  assert.deepEqual(failingTests('vitest', run('/repo/packages/keys', signs), { cwd: '/repo', top: '/repo', files }), ['packages/keys/test/keys.test.ts :: signs']);
  // the file list is not read when every path has its root
  const unread = () => assert.fail('the file list was read');
  assert.deepEqual(failingTests('vitest', run('/repo/packages/keys', signs), { cwd: '/repo', top: '/repo', files: unread }), ['packages/keys/test/keys.test.ts :: signs']);
  const banner = `${ESC}[1m${ESC}[7m${ESC}[36m RUN ${ESC}[39m${ESC}[27m${ESC}[22m ${ESC}[36mv3.2.7 ${ESC}[39m${ESC}[90m/repo/packages/keys${ESC}[39m\n`;
  assert.deepEqual(failingTests('vitest', banner + signs, { cwd: '/repo', top: '/repo', files }), ['packages/keys/test/keys.test.ts :: signs']);
  // each run's paths follow its own RUN line
  assert.deepEqual(failingTests('vitest', run('/repo/packages/keys', signs) + run('/repo/packages/wallet', signs), { cwd: '/repo', top: '/repo', files }), ['packages/keys/test/keys.test.ts :: signs', 'packages/wallet/test/keys.test.ts :: signs']);
  // a |project| path is relative to that project's root, which the RUN line does not name
  assert.deepEqual(failingTests('vitest', run('/repo', ' FAIL  |keys| test/keys.test.ts > signs\n'), { cwd: '/repo', top: '/repo', files: new Set(['packages/keys/test/keys.test.ts']) }), ['packages/keys/test/keys.test.ts :: signs']);
  // a root outside the top is read as before; without a top the id is relative to cwd
  assert.deepEqual(failingTests('vitest', run('/elsewhere', signs), { cwd: '/repo/packages/keys', top: '/repo' }), ['packages/keys/test/keys.test.ts :: signs']);
  assert.deepEqual(failingTests('vitest', run('/repo/packages/keys', signs), { cwd: '/repo' }), ['packages/keys/test/keys.test.ts :: signs']);
  // paths with no root take the list once, when the first needs it
  let calls = 0;
  const once = () => (calls++, new Set(['packages/keys/test/keys.test.ts']));
  assert.deepEqual(failingTests('vitest', `${signs} FAIL  test/keys.test.ts > verifies\n`, { cwd: '/repo', top: '/repo', files: once }), ['packages/keys/test/keys.test.ts :: signs', 'packages/keys/test/keys.test.ts :: verifies']);
  assert.equal(calls, 1);
});

test("the wrapper: a failure it cannot put down to named tests ends with `FAILED ?` -- a missing binary, a count the names do not cover", () => {
  const d = tmp();
  const named = wrap(['--kind', 'vitest', '--min', '1', '--', ...fakeRunner(d, ' FAIL  src/a.test.ts > t\n      Tests  1 failed | 1 passed (2)\n', { code: 1 })], { RUN_GATES_TOP: d }, d);
  assert.equal(named.status, 1);
  assert.equal(named.stdout.trim().split('\n').at(-1), 'run-counted: FAILED src/a.test.ts :: t');
  const short = wrap(['--kind', 'vitest', '--min', '1', '--', ...fakeRunner(d, ' FAIL  src/a.test.ts > t\n      Tests  2 failed | 1 passed (3)\n', { code: 1 })], { RUN_GATES_TOP: d }, d);
  assert.deepEqual(short.stdout.trim().split('\n').slice(-2), ['run-counted: FAILED src/a.test.ts :: t', 'run-counted: FAILED ?']);
  const missing = wrap(['--kind', 'bun', '--min', '1', '--', path.join(d, 'no-such-runner')], { RUN_GATES_TOP: d }, d);
  assert.equal(missing.stdout.trim().split('\n').at(-1), 'run-counted: FAILED ?');
});

/** The wrapper in a process group of its own, killed with its group on a timeout and when done: `{ status, stdout }`. */
async function wrapGroup(args, env, cwd, ms = 60_000) {
  const w = spawn(process.execPath, [WRAPPER, ...args], { env: wrapEnv(env), cwd, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  let stdout = '';
  w.stdout.on('data', (b) => (stdout += b));
  w.stderr.resume();
  const killGroup = () => {
    try {
      process.kill(-w.pid, 'SIGKILL');
    } catch {
      // the group is gone
    }
  };
  const timer = setTimeout(killGroup, ms);
  try {
    const status = await new Promise((resolve) => w.on('close', (code) => resolve(code)));
    return { status, stdout };
  } finally {
    clearTimeout(timer);
    killGroup();
  }
}

test('the wrapper with RUN_COUNTED_ONLY: a node run narrowed to the named files, --min their number; an argv or a file it cannot narrow runs whole', async () => {
  const d = tmp();
  fs.mkdirSync(path.join(d, 't'));
  fs.writeFileSync(path.join(d, 't', 'good.test.mjs'), "import { test } from 'node:test';\ntest('one', () => {});\ntest('two', () => {});\n");
  fs.writeFileSync(path.join(d, 't', 'bad.test.mjs'), "import assert from 'node:assert/strict';\nimport { test } from 'node:test';\ntest('broken', () => { assert.equal(1, 2); });\n");
  const only = path.join(d, 'only');
  fs.writeFileSync(only, '\nt/good.test.mjs\n\nt/good.test.mjs\n');
  const node = ['--kind', 'node', '--min', '3', '--', process.execPath, '--test', '--test-reporter=tap', 't/good.test.mjs', 't/bad.test.mjs'];
  const narrowed = await wrapGroup(node, { RUN_GATES_TOP: d, RUN_COUNTED_ONLY: only }, d);
  assert.equal(narrowed.stdout.split('\n')[0], 'run-counted: narrowed to 1 file(s)', narrowed.stdout);
  assert.equal(narrowed.status, 0, narrowed.stdout);
  assert.equal(narrowed.stdout.trim().split('\n').at(-1), 'COUNTED node 2 passed (min 1)');
  // the variable unset: the whole command, which fails on bad.test.mjs
  const whole = await wrapGroup(node, { RUN_GATES_TOP: d }, d);
  assert.equal(whole.status, 1);
  assert.doesNotMatch(whole.stdout, /narrow/);
  // an unreadable file, and a command that is not the runner's own: one line, then the whole command
  const missing = await wrapGroup(node, { RUN_GATES_TOP: d, RUN_COUNTED_ONLY: path.join(d, 'nope') }, d);
  assert.equal(missing.stdout.split('\n')[0], 'run-counted: cannot narrow (ENOENT); the whole command runs');
  assert.equal(missing.status, 1);
  const fake = await wrapGroup(['--kind', 'vitest', '--min', '3', '--', ...fakeRunner(d, '      Tests  3 passed (3)\n')], { RUN_COUNTED_ONLY: only }, d);
  assert.equal(fake.stdout.split('\n')[0], "run-counted: cannot narrow (not the runner's own argv); the whole command runs");
  assert.equal(fake.stdout.trim().split('\n').at(-1), 'COUNTED vitest 3 passed (min 3)');
  // files are top-relative: a command run below the top is not narrowed
  const below = await wrapGroup(node, { RUN_GATES_TOP: d, RUN_COUNTED_ONLY: only }, path.join(d, 't'));
  assert.equal(below.stdout.split('\n')[0], 'run-counted: cannot narrow (the command does not run at the top); the whole command runs');
});
