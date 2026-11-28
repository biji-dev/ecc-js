// harness-bootstrap run-counted core (generated YYYY-MM-DD). Pure core of scripts/run-counted.mjs.
// [M] mechanism (ships as-is): everything. A runner no kind reads gets a kind of its own here,
// with a fixture of its real output in run-counted-core.test.mjs.
/**
 * Argument parsing, the summary parsers and the verdict. No I/O here, so
 * `run-counted-core.test.mjs` can pin each rule.
 *
 * WHY. Gates passed on what never ran. One project's `pnpm -r --if-present run build` stayed
 * green with no build script anywhere, and a `--filter` that matched no package exited 0; its
 * counted gate, a grep for `Tests +[1-9][0-9]* passed`, matched one pass among a hundred skips
 * and a suite that had lost half its tests. Two other projects wrote their own fix: a summary
 * check against a ratcheted floor, and a grep for skips. This wrapper reads the runner's own
 * summary from the command's stdout, fails on any failed, errors, skipped, todo, flaky,
 * interrupted, not-run, filtered-out, deselected, xfailed or xpassed count, and holds the pass
 * count to a floor (`--min`) kept in the gate's binding. No summary is a FAIL: a filter that
 * matched nothing and a script that is not there print none.
 *
 * SKIPS UNDER A CEILING. `--max-skipped <n>` (default 0) lets the skipped count reach `<n>`, for a
 * suite that skips by design (a test bound to one runtime, a service that is not configured). Like
 * `--min`, it is measured from a full run and ratcheted: `--min` goes up, `--max-skipped` comes down;
 * a run under the ceiling says so. It moves the skipped counter alone: every other bad counter,
 * problem, unknown word and the floor fail as before, so a skip never offsets a failure, and a
 * turbo workspace that only skipped still fails for passing nothing. Every kind that reads skips as
 * one counter takes it (vitest, pytest, bun, playwright, turbo-vitest); the node kind takes only 0,
 * since a skipped suite there is a marker line, uncounted (`describe.skip` reports `# skipped 0`).
 *
 * WHAT EACH KIND READS, from the stream its runner writes the summary to (`SUMMARY_STREAM`: stdout,
 * bun's stderr). A summary on the other stream alone is not seen, and the run fails closed with "no
 * summary line". Every kind but node is read after CSI escape sequences
 * (`ESC [ … final byte`, colour) are stripped; any other escape stays in the text, so a stripped
 * sequence never runs across a line. The node kind's TAP is read as printed: the TAP reporter
 * writes no colour, and a test title holding `ESC [` would otherwise swallow the ` # SKIP` after it.
 * - vitest: the whole line `Tests  <n> <word> | … (<total>)`, anchored at both ends; its parts
 *   must add up to `<total>`. An `Errors  <n> error(s)` line after it counts as errors. The
 *   `Test Files  <n> <word> | … (<total>)` line nearest above it is read too: a file that skipped
 *   or is todo there (`filesSkipped`) fails the run unless `--max-skipped` is above 0, since a
 *   `describe.skip` with an empty body adds nothing to `Tests` and shows only there (one install's
 *   own check, 2026-11). A failed file is the command's exit and its failed tests; an unknown word
 *   there is a problem. A run with no such line reads as before.
 * - node: the TAP reporter (the binding passes `--test-reporter=tap`). The summary is the
 *   top-level `# <word> <n>` lines after the last top-level `1..N` plan line; `tests`, `pass`,
 *   `fail`, `cancelled`, `skipped` and `todo` must each be there, and `tests` must equal pass +
 *   fail + cancelled + skipped + todo. Every `ok` / `not ok` result line, at any indent, whose
 *   text holds an unescaped `#` carries a directive (`# SKIP`, `# TODO`, `# EXPECTED FAILURE`)
 *   and is a marker that fails the run: node registers no children for a skipped suite, so
 *   `describe.skip` reports `# skipped 0` and its result line is the only trace. A console line
 *   a test prints is a TAP comment written before the plan line, so it is never read as a
 *   counter; a second top-level plan, or a `# tests <n>` line anywhere with `# suites <n>` on
 *   the next line (a console `# tests 5` alone has none), is a second summary (a suite's own plan
 *   is indented). A file that registers no tests is reported as one passing top-level test named
 *   by its path, so a top-level `ok` named like a file (no whitespace unless the name is an
 *   absolute path, `/…` or `C:\…`; a `.js`, `.mjs`, `.cjs`, `.ts`, `.mts`, `.cts`, `.jsx` or
 *   `.tsx` ending; no directive; not `type: 'suite'`) fails the run; a test whose whole title is
 *   a bare file name reads the same, and the fix is to retitle it. `--test-name-pattern`,
 *   `--test-skip-pattern`, `--test-only` and `--test-shard` in a node command are a usage error,
 *   and the same flags in `NODE_OPTIONS` stop the run: each drops tests without counting them.
 *   A vitest or playwright `--shard` (or `--shard=`) is never narrowed for the flaky retry (the
 *   whole command runs), for the same reason.
 * - pytest: the whole line `<n> <word>, … in <t>s`, bare or between `=` rules.
 * - bun: the block of ` <n> pass`, ` <n> skip`, ` <n> todo`, ` <n> filtered out`, ` <n> fail`
 *   lines (with its `expect() calls` and `snapshots` lines) that ends at `Ran <n> tests across
 *   <m> files. […]`; pass + skip + todo + fail must equal the Ran count.
 * - turbo-vitest: turbo 2's stream output over many workspaces, each running vitest. Turbo names
 *   the task once (a bullet, then `Running <task> in <n> packages`) and ends with
 *   ` Tasks:    <ok> successful, <total> total` and `Cached:    <c> cached, <total> total`; between
 *   them every line a task prints carries its `<package>:<task>: ` prefix. Each workspace that ran
 *   the named task is read as its own vitest output, by the vitest rules above: it must hold exactly
 *   one summary with at least one pass, and its cache status line must say it executed
 *   (`cache bypass, force executing` or `cache miss, executing`). A workspace that printed no summary (`--passWithNoTests` over no
 *   file), a cache hit, a `Cached` count above zero, a task count that is not the number of
 *   prefixes seen, or a second turbo run fails the run. Counters are summed across workspaces, and
 *   each workspace's bad counter is also named; its skips are listed (`skippedBy`), and the verdict
 *   names each workspace with its count. Without the task line or the Tasks line there is no
 *   summary. Its failing tests are not named, nor is its retry narrowed or its run timed: turbo
 *   runs each workspace's own script, whose files run-counted cannot see.
 * - playwright (the list, line or dot reporter): `  <n> passed (<time>)` with the `  <n> failed`,
 *   `  <n> interrupted`, `  <n> flaky`, `  <n> skipped` and `  <n> did not run` lines above it,
 *   and `  <n> error(s) was/were not a part of any test`. A flaky test passed only on a retry,
 *   so it fails the run too.
 *
 * ONE SUMMARY. More than one summary of the kind fails the run, so a script that runs its runner
 * twice cannot hide the first run's skips: bind one counted gate per package. A counter word a
 * parser does not know fails the run, never ignored (an own key of the parser's word table only:
 * `constructor` is unknown). A test title or a log line saying "5 passed" counts for nothing:
 * only the whole summary line is read.
 *
 * FAILING TESTS (v12). A failing run also names its failing tests, `run-counted: FAILED <file> ::
 * <title>` each, so run-gates.sh can hold them against the known-red baseline of the last mainline
 * FULL (run-gates.sh › Known reds). The line `run-counted: FAILED ?` follows whenever those tests
 * are not the run's whole failure, and then no red of the run is known. The readers are in
 * failingTests below; they read both streams.
 */

import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const EXIT = { ok: 0, failed: 1, usage: 2 };
export const KINDS = ['vitest', 'node', 'pytest', 'bun', 'playwright', 'turbo-vitest'];

/** Where each runner writes its summary (bun 1.3 writes its results to stderr, its version line alone to stdout). */
export const SUMMARY_STREAM = { vitest: 'stdout', node: 'stdout', pytest: 'stdout', bun: 'stderr', playwright: 'stdout', 'turbo-vitest': 'stdout' };

/** Counters that fail the run when above zero (`passed` is held to `--min` instead). */
export const BAD_COUNTERS = [
  'failed',
  'errors',
  'skipped',
  'todo',
  'flaky',
  'interrupted',
  'not run',
  'cancelled',
  'filtered out',
  'deselected',
  'xfailed',
  'xpassed',
];

/** node --test options that drop tests without counting them: a usage error in a node command. */
export const NODE_FILTER_FLAGS = ['--test-name-pattern', '--test-skip-pattern', '--test-only', '--test-shard'];

const FLAGS = { '--kind': 'kind', '--min': 'min', '--max-skipped': 'maxSkipped' };
const USAGE_ERROR = (msg) => Object.assign(new Error(msg), { usage: true });

/**
 * `--kind <k> --min <n> [--max-skipped <s>] -- <cmd> [args…]` -> `{ kind, min, cmd, args }`, with
 * `maxSkipped` only when `--max-skipped` is given (the verdict's default is 0). Throws on a usage
 * error (`err.usage`).
 */
export function parseArgs(argv) {
  const sep = argv.indexOf('--');
  if (sep === -1) throw USAGE_ERROR('missing `--` before the command');
  const opts = argv.slice(0, sep);
  const command = argv.slice(sep + 1);
  if (command.length === 0 || command[0] === '') throw USAGE_ERROR('no command after `--`');
  const a = { kind: null, min: null, maxSkipped: null };
  for (let i = 0; i < opts.length; i += 2) {
    const flag = opts[i];
    const value = opts[i + 1];
    if (!Object.hasOwn(FLAGS, flag)) throw USAGE_ERROR(`unknown option: ${flag}`);
    const key = FLAGS[flag];
    if (value === undefined || value === '') throw USAGE_ERROR(`${flag} needs a value`);
    if (a[key] !== null) throw USAGE_ERROR(`${flag} given twice`);
    a[key] = value;
  }
  if (!KINDS.includes(a.kind)) throw USAGE_ERROR(`--kind must be one of: ${KINDS.join(', ')}`);
  if (a.min === null || !/^[1-9][0-9]*$/.test(a.min)) throw USAGE_ERROR("--min must be an integer of 1 or more: the gate's floor, today's count");
  if (a.maxSkipped !== null && !/^(?:0|[1-9][0-9]*)$/.test(a.maxSkipped)) throw USAGE_ERROR("--max-skipped must be an integer of 0 or more: the gate's ceiling, today's count");
  if (a.kind === 'node') {
    if (Number(a.maxSkipped) > 0) throw USAGE_ERROR('--max-skipped above 0 does not apply to the node kind: a skipped suite is a marker line there, not a counted skip');
    const dropped = command.find((w) => NODE_FILTER_FLAGS.some((f) => w === f || w.startsWith(`${f}=`)));
    if (dropped !== undefined) throw USAGE_ERROR(`${dropped} in a node command drops tests without counting them`);
  }
  const { maxSkipped, ...rest } = a;
  return { ...rest, min: Number(a.min), ...(maxSkipped === null ? {} : { maxSkipped: Number(maxSkipped) }), cmd: command[0], args: command.slice(1) };
}

/** The reason the wrapper must not run when `env.NODE_OPTIONS` names a `--test…` flag (any kind: a node child inherits it), or null. */
export function nodeOptionsProblem(env) {
  const v = env.NODE_OPTIONS ?? '';
  if (!/--test/.test(v)) return null;
  return `NODE_OPTIONS holds a --test flag (${v}): it can drop tests without counting them; the command was not run`;
}

// CSI escape sequences only (ESC [ parameters intermediates final byte: colour, cursor). An OSC
// or any other escape stays in the text: an OSC ends at BEL or ST, which may be lines away.
// eslint-disable-next-line no-control-regex
const CSI = /\u001b\[[0-?]*[ -/]*[@-~]/g;

export function stripAnsi(text) {
  return String(text).replace(CSI, '');
}

const lines = (text) => stripAnsi(text).split(/\r?\n/);
const rawLines = (text) => String(text).split(/\r?\n/);

/** `"1 passed | 2 skipped"` style parts -> counters; unknown words go to `unknown`. */
export function countParts(parts, words) {
  const counts = { passed: 0, unknown: [], problems: [] };
  for (const part of parts) {
    const m = /^(\d+) ([A-Za-z_]+(?: [a-z]+)*)$/.exec(part.trim());
    const word = m && Object.hasOwn(words, m[2]) && words[m[2]];
    if (!word) counts.unknown.push(part.trim());
    else counts[word] = (counts[word] ?? 0) + Number(m[1]);
  }
  return counts;
}

/** The single summary hit, or null; a second hit becomes a problem. */
function oneHit(ls, re, kind, trim) {
  const hits = ls.map((l, index) => Object.assign(re.exec(trim ? l.trim() : l) ?? {}, { index })).filter((h) => h[0] !== undefined);
  if (hits.length === 0) return { hit: null, problems: [] };
  return { hit: hits.at(-1), problems: hits.length > 1 ? [`${hits.length} ${kind} summary lines in the output (one expected)`] : [] };
}

// vitest: `      Tests  1 passed | 1 skipped | 1 todo (3)`. `Test Files …` is not this line.
const VITEST_LINE = /^\s*Tests\s{2,}(\d+ [a-z]+(?: \| \d+ [a-z]+)*) \((\d+)\)\s*$/;
const VITEST_WORDS = { passed: 'passed', failed: 'failed', skipped: 'skipped', todo: 'todo' };
const VITEST_ERRORS = /^\s*Errors\s{2,}(\d+) errors?\b/;
const VITEST_FILES_LINE = /^\s*Test Files\s{2,}(\d+ [a-z]+(?: \| \d+ [a-z]+)*) \(\d+\)\s*$/;

/** The `Test Files` line nearest above the Tests line: its skipped and todo files, and its unknown words. */
function vitestFiles(above) {
  const line = above.findLast((l) => VITEST_FILES_LINE.test(l));
  if (line === undefined) return { skipped: 0, problems: [] };
  let skipped = 0;
  const problems = [];
  for (const part of VITEST_FILES_LINE.exec(line)[1].split(' | ')) {
    const [n, word] = part.split(' ');
    if (word === 'skipped' || word === 'todo') skipped += Number(n);
    else if (word !== 'passed' && word !== 'failed') problems.push(`unknown word on the Test Files line: "${part}" in "${line.trim()}"`);
  }
  return { skipped, problems };
}

// pytest: `1 passed, 1 skipped, 1 xfailed in 0.01s`, bare (-q) or between `=` rules, any order.
const PYTEST_LINE = /^=*\s*(\d+ [a-z]+(?:, \d+ [a-z]+)*) in \d+(?:\.\d+)?s(?: \(\d+:\d{2}:\d{2}\))?\s*=*$/;
const PYTEST_WORDS = {
  passed: 'passed',
  failed: 'failed',
  error: 'errors',
  errors: 'errors',
  skipped: 'skipped',
  xfailed: 'xfailed',
  xpassed: 'xpassed',
  deselected: 'deselected',
  warning: 'warnings', // reported by pytest, harmless to the count
  warnings: 'warnings',
};

// bun test: ` 2 pass`, ` 1 skip`, ` 1 todo`, ` 3 filtered out`, ` 0 fail`, ` 2 expect() calls`, then `Ran 4 tests across 2 files. [12.00ms]`.
const BUN_RAN = /^Ran (\d+) tests? across (\d+) files?\. \[[^\]]*\]$/;
const BUN_COUNTER = /^(\d+) (pass|skip|todo|fail|filtered out)$/;
const BUN_INFO = /^(?:\d+ snapshots, )?\d+ expect\(\) calls$|^snapshots: /;
const BUN_WORDS = { pass: 'passed', skip: 'skipped', todo: 'todo', fail: 'failed', 'filtered out': 'filtered out' };

// playwright test, list / line / dot reporter: each count on its own line, two spaces in, the tests of
// failed, interrupted and flaky listed four spaces in below their line.
const PW_PASSED = /^ {2}(\d+) passed \([^()]+\)$/;
const PW_COUNTER = /^ {2}(\d+) (failed|interrupted|flaky|skipped|did not run)$/;
const PW_ERRORS = /^ {2}(\d+) errors? (?:was|were) not a part of any test, see above for details$/;
const PW_WORDS = { failed: 'failed', interrupted: 'interrupted', flaky: 'flaky', skipped: 'skipped', 'did not run': 'not run' };

// node --test, TAP reporter: the top-level summary counters, a result line at any indent, the top-level plan line.
const NODE_COUNTER = /^# ([a-z_]+) (\d+(?:\.\d+)?)$/;
const NODE_KNOWN = ['tests', 'suites', 'pass', 'fail', 'cancelled', 'skipped', 'todo', 'duration_ms'];
const NODE_SUMMED = ['pass', 'fail', 'cancelled', 'skipped', 'todo'];
const NODE_WORDS = { pass: 'passed', fail: 'failed', cancelled: 'cancelled', skipped: 'skipped', todo: 'todo' };
const NODE_RESULT = /^\s*(?:not )?ok \d+(.*)$/;
const NODE_PLAN = /^1\.\.\d+$/;
// A top-level pass named like a file: node's report of a file that registered no tests. An
// absolute path (`/…`, `C:\…`, `C:/…`) may hold whitespace; a relative one is read without.
const NODE_FILE_RESULT = /^ok \d+ - ((?:\/|[A-Za-z]:[\\/]).*\.(?:[cm]?[jt]s|[jt]sx)|\S+\.(?:[cm]?[jt]s|[jt]sx))$/;
// The spec reporter's info glyph (U+2139), built so no pictograph is in the file.
const NODE_SPEC = new RegExp(`^${String.fromCodePoint(0x2139)} (tests|pass) \\d+$`);

/** The text after the first unescaped `#` of a TAP result line's tail, or null. */
function tapDirective(tail) {
  for (let i = 0; i < tail.length; i++) {
    if (tail[i] === '\\') i++;
    else if (tail[i] === '#') return tail.slice(i + 1).trim();
  }
  return null;
}

/** node --test TAP result lines that carry a directive (skip, todo, …), trimmed, each once. */
export function nodeDirectiveMarkers(text) {
  const out = [];
  for (const l of rawLines(text)) {
    const m = NODE_RESULT.exec(l);
    if (m && tapDirective(m[1]) !== null && !out.includes(l.trim())) out.push(l.trim());
  }
  return out;
}

/** Top-level passes named like a file whose YAML block is not a suite's: files that registered no tests, each once. */
function nodeEmptyFiles(ls) {
  const out = [];
  for (let i = 0; i < ls.length; i++) {
    const m = NODE_FILE_RESULT.exec(ls[i]);
    if (!m || tapDirective(m[1]) !== null || out.includes(m[1])) continue;
    let suite = false;
    if (ls[i + 1] === '  ---') for (let j = i + 2; j < ls.length && ls[j] !== '  ...'; j++) if (ls[j] === "  type: 'suite'") suite = true;
    if (!suite) out.push(m[1]);
  }
  return out;
}

function parseNode(text) {
  const ls = rawLines(text);
  const plan = ls.findLastIndex((l) => NODE_PLAN.test(l));
  if (plan === -1) {
    if (ls.some((l) => NODE_COUNTER.test(l))) return { passed: 0, unknown: [], problems: ['the TAP output has no top-level 1..N plan line before its summary'], markers: nodeDirectiveMarkers(text) };
    if (lines(text).some((l) => NODE_SPEC.test(l.trim()))) return { passed: 0, unknown: [], problems: ["a spec reporter's summary, not TAP: the node kind reads --test-reporter=tap"], markers: [] };
    return null;
  }
  const seen = {};
  const unknown = [];
  for (const l of ls.slice(plan + 1)) {
    const m = NODE_COUNTER.exec(l);
    if (!m) continue;
    if (!NODE_KNOWN.includes(m[1])) unknown.push(`${m[1]} ${m[2]}`);
    else (seen[m[1]] ??= []).push(Number(m[2]));
  }
  if (!seen.tests) return null;
  const problems = [];
  // Two runs in one command print two summaries, and the counters after the last plan are the last
  // run's alone: a red first run would pass. A repeat after the last plan is the twice check's.
  // A summary's `# tests` line has `# suites` next; a console line's has not.
  const isRun = (l, i) => NODE_COUNTER.exec(l)?.[1] === 'tests' && NODE_COUNTER.exec(ls[i + 1] ?? '')?.[1] === 'suites';
  const plans = ls.filter((l) => NODE_PLAN.test(l)).length;
  const runs = Math.max(plans, ls.filter(isRun).length);
  if (plans > 1 || ls.slice(0, plan).some(isRun)) problems.push(`${runs} node summaries in the output (one expected)`);
  for (const f of nodeEmptyFiles(ls)) problems.push(`${f} registered no tests: node counted the file itself as one passing test`);
  const twice = NODE_KNOWN.filter((w) => seen[w]?.length > 1);
  if (twice.length) problems.push(`more than one node summary in the output (# ${twice.join(', # ')} repeated)`);
  const missing = ['tests', ...NODE_SUMMED].filter((w) => !seen[w]);
  if (missing.length) problems.push(`the node summary has no # ${missing.join(', # ')} line`);
  const counts = { passed: 0, unknown, problems, markers: nodeDirectiveMarkers(text) };
  for (const [w, key] of Object.entries(NODE_WORDS)) if (seen[w]) counts[key] = seen[w].at(-1);
  if (!missing.length) {
    const sum = NODE_SUMMED.reduce((t, w) => t + seen[w].at(-1), 0);
    if (seen.tests.at(-1) !== sum) problems.push(`# tests ${seen.tests.at(-1)} is not pass + fail + cancelled + skipped + todo (${sum})`);
  }
  return counts;
}

function parseBun(text) {
  const ls = lines(text).map((l) => l.trim());
  const { hit, problems } = oneHit(ls, BUN_RAN, 'bun', false);
  if (!hit) return null;
  const parts = [];
  for (let i = hit.index - 1; i >= 0 && ls[i] !== ''; i--) {
    if (BUN_INFO.test(ls[i])) continue;
    parts.unshift(ls[i]);
  }
  const counts = countParts(parts, BUN_WORDS);
  counts.problems.push(...problems);
  for (const w of ['pass', 'fail']) if (!parts.some((p) => BUN_COUNTER.exec(p)?.[2] === w)) counts.problems.push(`the bun summary has no ${w} line`);
  const twice = Object.keys(BUN_WORDS).filter((w) => parts.filter((p) => BUN_COUNTER.exec(p)?.[2] === w).length > 1);
  if (twice.length) counts.problems.push(`more than one bun summary in the output (${twice.join(', ')} repeated)`);
  const ran = (counts.passed ?? 0) + (counts.skipped ?? 0) + (counts.todo ?? 0) + (counts.failed ?? 0);
  if (ran !== Number(hit[1])) counts.problems.push(`pass + skip + todo + fail is ${ran}, not the ${hit[1]} tests bun ran`);
  return counts;
}

function parsePlaywright(text) {
  const ls = lines(text);
  const counts = { passed: 0, unknown: [], problems: [] };
  const seen = {};
  let any = false;
  for (const l of ls) {
    let m = PW_PASSED.exec(l);
    if (m) {
      any = true;
      (seen.passed ??= []).push(Number(m[1]));
      continue;
    }
    m = PW_COUNTER.exec(l);
    if (m) {
      any = true;
      (seen[PW_WORDS[m[2]]] ??= []).push(Number(m[1]));
      continue;
    }
    m = PW_ERRORS.exec(l);
    if (m) {
      any = true;
      (seen.errors ??= []).push(Number(m[1]));
    }
  }
  if (!any) return null;
  const twice = Object.keys(seen).filter((k) => seen[k].length > 1);
  if (twice.length) counts.problems.push(`more than one playwright summary in the output (${twice.join(', ')} repeated)`);
  for (const [k, v] of Object.entries(seen)) counts[k] = v.at(-1);
  return counts;
}

// turbo 2 stream output (`ui: tui` falls back to it when stdout is no terminal). The bullet (U+2022)
// is built so no non-ASCII character is in the pattern. A package name holds no `:` or space; a task
// name holds no space and may hold `:` (`test:bun`), so the prefix ends at the first `: ` after it.
const TURBO_RUNNING = new RegExp(`^\\s*${String.fromCodePoint(0x2022)} Running (\\S+) in \\d+ packages?$`);
const TURBO_PREFIXED = /^([^\s:]+):(\S+?):(?: (.*))?$/;
const TURBO_TASKS = /^\s*Tasks:\s+(\d+) successful, (\d+) total$/;
const TURBO_CACHED = /^\s*Cached:\s+(\d+) cached, (\d+) total$/;
const TURBO_EXECUTED = /^cache (?:bypass, force executing|miss, executing) [0-9a-f]+$/;

function parseTurboVitest(text) {
  const ls = lines(text);
  const running = ls.map((l) => TURBO_RUNNING.exec(l)).filter(Boolean);
  const tasks = ls.map((l) => TURBO_TASKS.exec(l)).filter(Boolean);
  if (running.length === 0 || tasks.length === 0) return null;
  const counts = { passed: 0, unknown: [], problems: [] };
  const runs = Math.max(running.length, tasks.length);
  if (runs > 1) counts.problems.push(`${runs} turbo runs in the output (one expected)`);
  const task = running.at(-1)[1];
  const groups = new Map();
  for (const l of ls) {
    const m = TURBO_PREFIXED.exec(l);
    if (!m) continue;
    const key = `${m[1]}:${m[2]}`;
    if (!groups.has(key)) groups.set(key, { pkg: m[1], task: m[2], lines: [] });
    groups.get(key).lines.push(m[3] ?? '');
  }
  const total = Number(tasks.at(-1)[2]);
  if (groups.size !== total) counts.problems.push(`turbo ran ${total} tasks, but ${groups.size} printed output`);
  const cached = ls.map((l) => TURBO_CACHED.exec(l)).filter(Boolean).at(-1);
  if (!cached) counts.problems.push("turbo's Cached line is missing: a cached task cannot be ruled out");
  else if (Number(cached[1]) > 0) counts.problems.push(`turbo's cache answered ${cached[1]} of ${cached[2]} tasks: run it with --force`);
  const counted = [...groups.values()].filter((g) => g.task === task);
  if (counted.length === 0) counts.problems.push(`no workspace printed output for ${task}`);
  for (const g of counted) {
    const status = g.lines.find((l) => l.startsWith('cache '));
    if (!status || !TURBO_EXECUTED.test(status)) counts.problems.push(`${g.pkg}: turbo did not execute ${task} (${status ?? 'no cache status line'})`);
    const s = parseSummary('vitest', g.lines.join('\n'));
    if (!s) {
      counts.problems.push(`${g.pkg}: no vitest summary line for ${task}: nothing ran in this workspace`);
      continue;
    }
    for (const p of s.problems) counts.problems.push(`${g.pkg}: ${p}`);
    for (const u of s.unknown) counts.unknown.push(`${g.pkg}: ${u}`);
    for (const c of BAD_COUNTERS) {
      if (!(s[c] > 0)) continue;
      counts[c] = (counts[c] ?? 0) + s[c];
      // A skip is held to --max-skipped by the verdict, which names each workspace from this list.
      if (c === 'skipped') (counts.skippedBy ??= []).push([g.pkg, s[c]]);
      else counts.problems.push(`${g.pkg}: ${s[c]} ${c}`);
    }
    if (s.filesSkipped > 0) counts.filesSkipped = (counts.filesSkipped ?? 0) + s.filesSkipped;
    if (s.passed === 0) counts.problems.push(`${g.pkg}: 0 passed`);
    counts.passed += s.passed;
  }
  return counts;
}

/** The summary of `kind` in `text` as counters (`passed`, the bad counters, `unknown`, `problems`, `markers` for node, `skippedBy` for turbo-vitest, `filesSkipped` for the vitest kinds), or null when there is none. */
export function parseSummary(kind, text) {
  if (kind === 'vitest') {
    const ls = lines(text);
    const { hit, problems } = oneHit(ls, VITEST_LINE, kind, false);
    if (!hit) return null;
    const parts = hit[1].split(' | ');
    const counts = countParts(parts, VITEST_WORDS);
    const files = vitestFiles(ls.slice(0, hit.index));
    counts.problems.push(...problems, ...files.problems);
    if (files.skipped > 0) counts.filesSkipped = files.skipped;
    const sum = parts.reduce((t, p) => t + Number(p.trim().split(' ')[0]), 0);
    if (sum !== Number(hit[2])) counts.problems.push(`the vitest parts add up to ${sum}, not the total (${hit[2]})`);
    const errors = ls.slice(hit.index + 1).map((l) => VITEST_ERRORS.exec(l)).find(Boolean);
    if (errors) counts.errors = Number(errors[1]);
    return counts;
  }
  if (kind === 'pytest') {
    const { hit, problems } = oneHit(lines(text), PYTEST_LINE, kind, true);
    if (!hit) return null;
    const counts = countParts(hit[1].split(', '), PYTEST_WORDS);
    counts.problems.push(...problems);
    return counts;
  }
  if (kind === 'node') return parseNode(text);
  if (kind === 'bun') return parseBun(text);
  if (kind === 'playwright') return parsePlaywright(text);
  if (kind === 'turbo-vitest') return parseTurboVitest(text);
  throw new Error(`unknown kind: ${kind}`);
}

/** `: <workspace> <n>, …` from a turbo-vitest summary's `skippedBy`, or '' for a single-runner kind. */
function skippedByText(summary) {
  const by = summary.skippedBy ?? [];
  return by.length ? `: ${by.map(([pkg, n]) => `${pkg} ${n}`).join(', ')}` : '';
}

/** A reason for each bad counter over its limit (0 for every counter but skipped, whose limit is `maxSkipped`), and for a skipped vitest file under a limit of 0. */
function counterReasons(summary, maxSkipped) {
  const reasons = [];
  for (const c of BAD_COUNTERS) {
    const limit = c === 'skipped' ? maxSkipped : 0;
    const n = summary[c] ?? 0;
    if (n <= limit) continue;
    const must = limit === 0 ? 'must be 0' : `must be ${limit} or fewer: --max-skipped`;
    reasons.push(`${n} ${c} (${must})${c === 'skipped' ? skippedByText(summary) : ''}`);
  }
  if ((summary.filesSkipped ?? 0) > 0 && maxSkipped === 0) reasons.push(`${summary.filesSkipped} test file(s) skipped or todo on the Test Files line (must be 0: a skipped file adds nothing to Tests; --max-skipped allows skips)`);
  return reasons;
}

/** A pass's lines under a `--max-skipped` above 0: the skipped count, then the lower hint under the ceiling. */
function skippedLines(summary, maxSkipped) {
  if (maxSkipped <= 0) return [];
  const skipped = summary.skipped ?? 0;
  const lines = [`run-counted: ${skipped} skipped (max ${maxSkipped})${skippedByText(summary)}`];
  if (skipped < maxSkipped) lines.push(`run-counted: ${maxSkipped} → ${skipped}: lower --max-skipped on the gate's line`);
  return lines;
}

/**
 * The run's verdict: `{ ok, lines }`, printed in order. On success the last line is exactly
 * `COUNTED <kind> <passed> passed (min <n>)`; a count above the floor adds the raise hint above it,
 * and a `--max-skipped` above 0 adds the skipped count (each workspace named) and, under the
 * ceiling, the lower hint. On failure every reason gets its own line, and no line starts with
 * `COUNTED`. `maxSkipped` moves the skipped counter's limit alone; every other counter's is 0.
 * `interrupted` is the signal this process received and forwarded to the command: the run fails
 * whatever it printed.
 */
export function verdict({ kind, min, maxSkipped = 0, exitCode, signal = null, spawnError = null, interrupted, summary }) {
  const reasons = [];
  if (interrupted) reasons.push(`interrupted by ${interrupted} (forwarded to the command)`);
  if (spawnError) reasons.push(`the command did not start: ${spawnError}`);
  else if (signal) {
    if (signal !== interrupted) reasons.push(`the command was killed by ${signal}`);
  } else if (exitCode !== 0) reasons.push(`the command exited ${exitCode}`);
  if (!summary) reasons.push(`no ${kind} summary line in the output: nothing ran, or it ran somewhere this gate does not read`);
  else {
    for (const p of summary.problems ?? []) reasons.push(p);
    reasons.push(...counterReasons(summary, maxSkipped));
    for (const u of summary.unknown) reasons.push(`unknown counter in the summary: "${u}"`);
    for (const m of summary.markers ?? []) reasons.push(`skip, todo or expected-failure marker in the output: "${m}"`);
    if (summary.passed < min) reasons.push(`${summary.passed} passed, below --min ${min}`);
  }
  if (reasons.length) return { ok: false, lines: reasons.map((r) => `run-counted: FAIL ${r}`) };
  const out = [];
  if (summary.passed > min) out.push(`run-counted: ${min} → ${summary.passed}: raise --min on the gate's line`);
  out.push(...skippedLines(summary, maxSkipped));
  out.push(`COUNTED ${kind} ${summary.passed} passed (min ${min})`);
  return { ok: true, lines: out };
}

// ---- the failing tests a run names (run-gates' known-red baseline) ----------------------------

const unescapeTap = (t) => t.replace(/\\(.)/g, '$1');

/**
 * node TAP: each `not ok` at any indent that is not a suite's and has no directive; its `# Subtest:`
 * parents joined with ` > `. A suite that failed for itself (a hook or its describe body threw, any
 * failureType but subtestsFailed) is a `?`: node counts it in no `# fail`, and no test id names it.
 */
function nodeFailing(text) {
  const ls = rawLines(text);
  const out = [];
  const stack = [];
  for (let i = 0; i < ls.length; i++) {
    const sub = /^( *)# Subtest: (.*)$/.exec(ls[i]);
    if (sub) {
      const d = Math.floor(sub[1].length / 4);
      stack.length = d;
      stack[d] = unescapeTap(sub[2]);
      continue;
    }
    const m = /^( *)not ok \d+(.*)$/.exec(ls[i]);
    if (!m || tapDirective(m[2]) !== null) continue;
    const pad = `${m[1]}  `;
    let type = null;
    let loc = null;
    let failure = null;
    if (ls[i + 1] === `${pad}---`)
      for (let j = i + 2; j < ls.length && ls[j] !== `${pad}...` && ls[j].startsWith(pad); j++) {
        const kv = ls[j].slice(pad.length);
        if (kv.startsWith('type: ')) type = kv.slice(6).replace(/^'|'$/g, '');
        else if (kv.startsWith('location: ')) loc = kv.slice(10).replace(/^'|'$/g, '');
        else if (kv.startsWith('failureType: ')) failure = kv.slice(13).replace(/^'|'$/g, '');
      }
    const d = Math.floor(m[1].length / 4);
    const title = [...stack.slice(0, d), unescapeTap(m[2].replace(/^ - /, ''))].join(' > ');
    if (type === 'suite') {
      if (failure !== 'subtestsFailed') out.push({ file: '?', title });
      continue;
    }
    out.push({ file: loc ? loc.replace(/:\d+:\d+$/, '') : '?', title });
  }
  return out;
}

// vitest: ` FAIL  src/a.test.ts > group > title` (` FAIL  |project| src/a.test.ts > …` in a workspace),
// under a `⎯⎯ Failed Tests 3 ⎯⎯` rule; a file that did not load or a suite whose hook threw is under
// `⎯⎯ Failed Suites 1 ⎯⎯` and is not in the Tests count. Each run starts with ` RUN  v3.2.7 <root>`:
// a path without `|project|` is relative to that root, one with it to the project's own root.
const VITEST_RUN = /^\s*RUN\s+v\d\S*\s+(\S.*?)\s*$/;
const VITEST_FAIL = /^\s*FAIL\s+(\|[^|]*\|\s+)?(\S+) > (.+?)\s*$/;
const VITEST_FAIL_ANY = /^\s*FAIL\s/;
const VITEST_SECTION = /^\s*⎯*\s*Failed (Suites|Tests) \d+\s*⎯*\s*$/;
// pytest's short summary (its default -rfE): `FAILED tests/test_a.py::test_b[p] - AssertionError: …`
const PYTEST_FAILED = /^FAILED \S.*::/;

/**
 * A pytest short-summary line as `{ file, title }`: the node id ends at the first space outside
 * brackets, since a parameter may hold ` - ` itself, and what follows it is ` - <message>` or
 * nothing. A line whose brackets do not balance, or that does not end that way, names no file.
 */
function pytestFailed(line) {
  const rest = line.slice('FAILED '.length);
  let depth = 0;
  let end = rest.length;
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '[') depth++;
    else if (rest[i] === ']' && --depth < 0) break;
    else if (rest[i] === ' ' && depth === 0) {
      end = i;
      break;
    }
  }
  const id = rest.slice(0, end);
  const sep = id.indexOf('::');
  const tail = rest.slice(end);
  if (depth !== 0 || sep <= 0 || sep + 2 >= id.length || (tail && !tail.startsWith(' - '))) return { file: '?', title: rest };
  return { file: id.slice(0, sep), title: id.slice(sep + 2) };
}
// bun: `test/a.test.ts:` before a file's results, `(fail) group > title [0.24ms]`, and a closing list without files
const BUN_FILE = /^(\S+\.[cm]?[jt]sx?):$/;
const BUN_FAIL = /^\(fail\) (.+?)(?: \[[^\]]*\])?$/;
const BUN_FAILED_LIST = /^\d+ tests? failed:$/;
// playwright, under `  1 failed`: `    [chromium] › tests/a.spec.ts:3:5 › group › title ───`
const PW_FAILED = /^ {2}\d+ failed$/;
const PW_TEST = /^ {4}(?:\[([^\]]+)\] › )?(.+?):\d+:\d+ › (.+?)(?:\s+─+)?\s*$/;

function textFailing(kind, text) {
  const ls = lines(text);
  const out = [];
  if (kind === 'vitest') {
    let section = null;
    let root = null;
    for (const l of ls) {
      const run = VITEST_RUN.exec(l);
      if (run) {
        root = path.isAbsolute(run[1]) ? run[1] : null;
        section = null;
        continue;
      }
      const sec = VITEST_SECTION.exec(l);
      if (sec) {
        section = sec[1];
        // a failed suite is no test of the count: the run's failure is not only its failing tests
        if (section === 'Suites') out.push({ file: '?', title: l.replace(/⎯/g, '').trim() });
        continue;
      }
      if (section === 'Suites' || !VITEST_FAIL_ANY.test(l)) continue;
      const m = VITEST_FAIL.exec(l);
      out.push(m ? { file: m[2], title: m[3], root: m[1] ? null : root } : { file: '?', title: l.trim() });
    }
  } else if (kind === 'pytest') {
    for (const l of ls) if (PYTEST_FAILED.test(l.trim())) out.push(pytestFailed(l.trim()));
  } else if (kind === 'bun') {
    let file = '?';
    for (const raw of ls) {
      const l = raw.trim();
      if (BUN_FAILED_LIST.test(l)) break;
      const f = BUN_FILE.exec(l);
      if (f) file = f[1];
      const m = BUN_FAIL.exec(l);
      if (m) out.push({ file, title: m[1] });
    }
  } else if (kind === 'playwright') {
    for (let i = 0; i < ls.length; i++) {
      if (!PW_FAILED.test(ls[i])) continue;
      for (let j = i + 1; j < ls.length && ls[j].startsWith('    '); j++) {
        const m = PW_TEST.exec(ls[j]);
        out.push(m ? { file: m[2], title: m[1] ? `[${m[1]}] ${m[3]}` : m[3] } : { file: '?', title: ls[j].trim() });
      }
    }
  }
  return out;
}

/** The one file of `files` that ends with `tail`, or null when none or several do. */
function tailMatch(files, tail) {
  let hit = null;
  for (const f of files) {
    if (!f.endsWith(tail)) continue;
    if (hit !== null) return null;
    hit = f;
  }
  return hit;
}

/**
 * A test file as the id names it: relative to `top` when inside it, else as resolved against `cwd`; `?`
 * stays. A path the runner gave a root for (vitest's RUN line) is resolved against that root, exactly,
 * when that lands inside `top` (or `cwd`). Otherwise a relative path that resolves to none of the
 * files `getFiles()` returns (top's files, top-relative) but is the tail of exactly one of them is
 * that one: a workspace runner (`pnpm --filter`, a script that enters the package) runs a package's
 * tests there and prints their paths from there. No match, or several, keeps the path as resolved.
 * The search's limits: the files must hold every test file the runner can name, since a file git
 * does not list (an ignored one) could otherwise stand for a listed one in a sibling package, and a
 * file at the top with the printed path is taken over one in the package. `memo` keeps each printed
 * path's match for the call.
 */
function idFile({ file, root }, cwd, top, getFiles, memo) {
  if (file === '?') return file;
  const local = file.startsWith('file://') ? fileURLToPath(file) : file;
  const underTop = (abs) => {
    const rel = path.relative(top ?? cwd, abs);
    return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel.split(path.sep).join('/') : null;
  };
  const exact = root ? underTop(path.resolve(root, local)) : null;
  if (exact) return exact;
  const abs = path.resolve(cwd, local);
  const id = underTop(abs) ?? abs;
  if (!top || id === abs || path.isAbsolute(local)) return id;
  const files = getFiles();
  if (!files || files.has(id)) return id;
  if (!memo.has(local)) memo.set(local, tailMatch(files, `/${path.posix.normalize(local.split(path.sep).join('/'))}`));
  return memo.get(local) ?? id;
}

/**
 * The failing tests `text` names, as `<file> :: <title>` ids, each once, in output order. The file
 * is relative to `top` (run-gates' RUN_GATES_TOP) when inside it, else resolved against `cwd`; vitest's
 * against the root its RUN line names, or the one file of `files` (a Set of top-relative paths, or a
 * function that returns one, called at most once and only when a path needs it) it is the tail of
 * (idFile); a file the output does not name is `?`.
 * - node: each `not ok` result line, at any indent, whose YAML block is not a suite's and that has
 *   no directive; its `# Subtest:` parents joined with ` > `, the file its `location:`. A suite that
 *   failed for itself (a hook, its describe body: failureType not subtestsFailed) is a `?`.
 * - vitest: each ` FAIL  <file> > <title>` line (a `|project|` before the file is dropped) outside
 *   the `Failed Suites` section; that section itself, or a FAIL line naming no test, is a `?`.
 * - pytest: each `FAILED <file>::<title>` line of the short summary (pytest's default -rfE); the
 *   node id ends at the first space outside brackets, and a line it cannot split names no file.
 * - bun: each `(fail) <title> [<time>]` line, under the last `<file>:` line before it; reading stops
 *   at bun's closing `<n> tests failed:` list, which repeats them without their files.
 * - playwright: each line four spaces in under `  <n> failed`, `[<project>] › <file>:<l>:<c> › <title>`.
 * - turbo-vitest: none, so a failing run ends with `FAILED ?` and no red of it is known.
 */
export function failingTests(kind, text, { cwd = '.', top = null, files = null } = {}) {
  if (!KINDS.includes(kind)) throw new Error(`unknown kind: ${kind}`);
  const ids = [];
  const memo = new Map();
  let fileSet = typeof files === 'function' ? undefined : files;
  const getFiles = () => (fileSet === undefined ? (fileSet = files()) : fileSet);
  for (const t of kind === 'node' ? nodeFailing(text) : textFailing(kind, text)) {
    const id = `${idFile(t, cwd, top, getFiles, memo)} :: ${t.title}`;
    if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

/**
 * The lines a failing run prints after its verdict: `run-counted: FAILED <id>` per failing test,
 * then `run-counted: FAILED ?` unless those tests are the run's whole failure -- it ran to its end
 * (no signal, interruption or spawn error), its summary has no problem, unknown counter, marker or
 * bad counter but `failed` (skips up to `maxSkipped` are no failure), `failed` is the number of
 * ids, every id names its file, and the passes plus those tests reach `min`. Nothing for a passing run.
 */
export function failedLines({ ok, min, maxSkipped = 0, summary, ids, signal = null, spawnError = null, interrupted = null }) {
  if (ok) return [];
  const whole =
    !interrupted &&
    !spawnError &&
    !signal &&
    Boolean(summary) &&
    (summary.problems ?? []).length === 0 &&
    (summary.unknown ?? []).length === 0 &&
    (summary.markers ?? []).length === 0 &&
    BAD_COUNTERS.every((c) => c === 'failed' || (summary[c] ?? 0) <= (c === 'skipped' ? maxSkipped : 0)) &&
    ((summary.filesSkipped ?? 0) === 0 || maxSkipped > 0) &&
    (summary.failed ?? 0) > 0 &&
    summary.failed === ids.length &&
    ids.every((id) => !id.startsWith('? :: ')) &&
    summary.passed + ids.length >= min;
  return [...ids.map((id) => `run-counted: FAILED ${id}`), ...(whole ? [] : ['run-counted: FAILED ?'])];
}

// ---- the runner's own argv: narrowing a retry to its failing files (SK7), timing a run (SK8) ----

/**
 * NARROWING (v14). run-gates' flaky retry sets RUN_COUNTED_ONLY to a file naming the failing test
 * files, one per line, relative to the top. run-counted then runs the runner's own argv with its
 * test-file positionals replaced by those files, and holds the run to `--min <the number of files>`.
 * It narrows only an argv it can read whole: the runner's own command (`node --test`, `[npx|bunx|pnpm
 * exec] vitest run`, `bun test`, `[python -m] pytest`, `[npx|bunx|pnpm exec] playwright test`), never
 * a package-manager script or a shell, whose test files it cannot see. A flag it does not know (one
 * without `=`) may take the next word as its value, the requested files too when it stands last, and
 * a value flag with nothing after it would take the first requested file: such an argv is not
 * narrowed, wherever the flag stands; nor is a vitest or playwright argv with `--shard` or `--shard=`
 * (`--shard drops tests without counting them`). A turbo-vitest command is never narrowed (TURBO_WHY).
 * Every refusal has its why, and the whole command runs.
 */
export const NOT_RUNNER = "not the runner's own argv";
/** turbo-vitest: turbo runs a script in each workspace, and run-counted sees none of their test files. */
export const TURBO_WHY = "turbo runs each workspace's own script, whose test files run-counted cannot see";

/** Per kind: the flags that take the next word as their value, and the flags known to take none. */
const RUNNER_FLAGS = {
  node: {
    value: ['--import', '--require', '-r', '--loader', '--experimental-loader', '--test-reporter', '--test-reporter-destination', '--test-concurrency', '--test-timeout', '--conditions', '-C', '--env-file'],
    bool: ['--test', '--test-force-exit', '--test-update-snapshots', '--experimental-test-coverage', '--experimental-test-module-mocks', '--experimental-strip-types', '--experimental-transform-types', '--experimental-vm-modules', '--no-warnings', '--enable-source-maps', '--trace-warnings', '--expose-gc'],
  },
  vitest: {
    value: ['--project', '--config', '-c', '--root', '-r', '--dir', '--reporter', '--outputFile', '--environment', '--pool', '--mode', '--maxWorkers', '--minWorkers', '--retry', '--testTimeout', '--exclude', '--testNamePattern', '-t'],
    bool: ['--coverage', '--silent', '--passWithNoTests', '--no-file-parallelism', '--globals', '--allowOnly', '--no-color', '--bail'],
  },
  bun: {
    value: ['--timeout', '--preload', '--test-name-pattern', '-t', '--rerun-each', '--reporter', '--reporter-outfile', '--coverage-reporter', '--coverage-dir', '--max-concurrency'],
    bool: ['--coverage', '--bail', '--only', '--todo', '--concurrent', '--randomize', '--update-snapshots', '-u'],
  },
  pytest: {
    value: ['-k', '-m', '-o', '-p', '-c', '--rootdir', '--junitxml'],
    bool: ['-q', '-qq', '-v', '-vv', '-x', '-s', '-l', '--quiet', '--verbose', '--exitfirst', '--strict-markers', '--no-header', '--disable-warnings'],
  },
  playwright: {
    value: ['--project', '--config', '-c', '--grep', '-g', '--workers', '-j', '--reporter', '--retries', '--timeout', '--max-failures'],
    bool: ['--headed', '--forbid-only', '--fully-parallel', '--quiet', '--pass-with-no-tests', '--update-snapshots', '-u', '--debug'],
  },
};

const base = (w) => path.basename(String(w ?? ''));
const isNode = (w) => /^node(\.exe)?$/.test(base(w));
/** How many words name `tool` at the start of argv: `tool` (any directory), `npx|bunx tool`, `pnpm exec tool`; 0 for none. */
function toolWords(argv, tool) {
  if (base(argv[0]) === tool) return 1;
  if (['npx', 'bunx'].includes(argv[0]) && base(argv[1]) === tool) return 2;
  if (argv[0] === 'pnpm' && argv[1] === 'exec' && base(argv[2]) === tool) return 3;
  return 0;
}

/**
 * The runner's own argv split into `head` (the launcher and its subcommand: `node`, `npx vitest run`,
 * `bun test`, `python -m pytest`, `npx playwright test`) and `rest`, with vitest's subcommand as `sub`;
 * `{ why: NOT_RUNNER }` for anything else (a package-manager script, a shell, another program).
 */
function runnerShape(kind, argv) {
  const a = Array.isArray(argv) ? argv.map(String) : [];
  let n = 0;
  if (kind === 'node') n = isNode(a[0]) ? 1 : 0;
  else if (kind === 'vitest') n = toolWords(a, 'vitest');
  else if (kind === 'bun') n = base(a[0]) === 'bun' && a[1] === 'test' ? 2 : 0;
  else if (kind === 'pytest') n = base(a[0]) === 'pytest' ? 1 : /^python[0-9.]*$/.test(base(a[0])) && a[1] === '-m' && a[2] === 'pytest' ? 3 : 0;
  else if (kind === 'playwright') {
    const t = toolWords(a, 'playwright');
    n = t && a[t] === 'test' ? t + 1 : 0;
  }
  if (!n) return { why: NOT_RUNNER };
  const sub = kind === 'vitest' ? a[n] : null;
  if (sub === 'run' || sub === 'related') n += 1;
  return { head: a.slice(0, n), rest: a.slice(n), sub };
}

/** The runner's flags (with their values) and its positionals, in order, or `{ why }`. */
function splitRunnerArgs(kind, rest) {
  const { value, bool } = RUNNER_FLAGS[kind];
  const kept = [];
  const positionals = [];
  let sawTest = kind !== 'node';
  for (let i = 0; i < rest.length; i++) {
    const w = rest[i];
    if (w === '--') return { why: 'unknown flag --' };
    if (w.length > 1 && w.startsWith('-')) {
      kept.push(w);
      if (w === '--test') sawTest = true;
      if (w.includes('=')) continue;
      if (value.includes(w)) {
        // the files appended after it would become its value
        if (i + 1 >= rest.length) return { why: `flag ${w} has no value` };
        kept.push(rest[++i]);
        continue;
      }
      const known = bool.includes(w) || (kind === 'pytest' && /^-r[a-zA-Z]+$/.test(w));
      if (!known) return { why: `unknown flag ${w}` };
      continue;
    }
    // node: a word before --test is the script node runs, not a test file
    if (!sawTest) return { why: 'no --test' };
    positionals.push(w);
  }
  if (!sawTest) return { why: 'no --test' };
  return { kept, positionals };
}

/** Why `files` cannot replace a runner's test files, or null. */
function filesProblem(files) {
  if (!Array.isArray(files) || files.length === 0) return 'no files';
  for (const f of files) {
    if (typeof f !== 'string' || f === '') return 'an empty file name';
    if (/[\r\n]/.test(f)) return 'a file name holds a newline';
    const norm = path.posix.normalize(f.split(path.sep).join('/'));
    if (path.isAbsolute(f) || /^[A-Za-z]:/.test(f) || norm === '..' || norm.startsWith('../')) return `${f} is not a relative path inside the top`;
    if (f.startsWith('-')) return `${f} reads as a flag`;
  }
  return null;
}

/** narrowArgv with its reason: `{ argv }`, or `{ why }` when the argv cannot be narrowed. */
export function explainNarrow(kind, argv, files) {
  if (kind === 'turbo-vitest') return { why: TURBO_WHY };
  if (!Object.hasOwn(RUNNER_FLAGS, kind)) return { why: `unknown kind ${kind}` };
  const shape = runnerShape(kind, argv);
  if (shape.why) return shape;
  if (kind === 'vitest') {
    if (shape.sub === 'related') return { why: 'vitest related' };
    if (shape.sub !== 'run') return { why: 'vitest without run' };
    if (shape.rest.some((w) => w === '--changed' || w.startsWith('--changed='))) return { why: 'vitest --changed' };
  }
  // a shard runs part of the files: narrowed, it would drop tests without counting them (node's --test-shard is a usage error)
  if ((kind === 'vitest' || kind === 'playwright') && shape.rest.some((w) => w === '--shard' || w.startsWith('--shard='))) return { why: '--shard drops tests without counting them' };
  const split = splitRunnerArgs(kind, shape.rest);
  if (split.why) return split;
  const problem = filesProblem(files);
  if (problem) return { why: problem };
  return { argv: [...shape.head, ...split.kept, ...files] };
}

/** The runner's argv with its own test-file positionals replaced by `files` (top-relative), or null (explainNarrow says why). */
export function narrowArgv(kind, argv, files) {
  return explainNarrow(kind, argv, files).argv ?? null;
}

/**
 * TIMING (v14, `harness tests time`). The runner's own argv with a JUnit reporter writing to
 * `outFile`, as `{ argv, env }`; null for an argv that is not the runner's own (NOT_RUNNER) and for
 * a kind with no entry here (turbo-vitest, whose workspaces' runners it cannot reach). The
 * reporter flags the argv had are dropped first (a value given as the next word with them), so the
 * JUnit one is the only reporter: node `--test-reporter*`, vitest `--reporter*` and `--outputFile*`,
 * bun `--reporter*`, pytest `--junitxml*`, playwright `--reporter*` (its file goes in the env).
 */
const TIMING = {
  node: { drop: ['--test-reporter'], add: (f) => ['--test-reporter=junit', `--test-reporter-destination=${f}`] },
  vitest: { drop: ['--reporter', '--outputFile'], add: (f) => ['--reporter=junit', `--outputFile.junit=${f}`] },
  bun: { drop: ['--reporter'], add: (f) => ['--reporter=junit', `--reporter-outfile=${f}`] },
  pytest: { drop: ['--junitxml', '--junit-xml'], add: (f) => [`--junitxml=${f}`, '-o', 'junit_family=xunit1'] },
  playwright: { drop: ['--reporter'], add: () => ['--reporter=junit'], env: (f) => ({ PLAYWRIGHT_JUNIT_OUTPUT_NAME: f }) },
};

export function timingArgv(kind, argv, outFile) {
  if (!Object.hasOwn(TIMING, kind)) return null;
  const shape = runnerShape(kind, argv);
  if (shape.why) return null;
  const t = TIMING[kind];
  const rest = [];
  for (let i = 0; i < shape.rest.length; i++) {
    const w = shape.rest[i];
    if (!t.drop.some((d) => w.startsWith(d))) {
      rest.push(w);
      continue;
    }
    const next = shape.rest[i + 1];
    if (!w.includes('=') && next !== undefined && !next.startsWith('-')) i++;
  }
  return { argv: [...shape.head, ...t.add(outFile), ...rest], env: t.env ? t.env(outFile) : {} };
}
