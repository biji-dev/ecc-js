// harness replay: the old copy against the runtime (harness v14, slice S3, C6). [M] mechanism (ships as-is).
/**
 *   replay({ top, oldDir, last, runtimeDir, release, accept }) -> Promise<{ same, diffs, skipped, release, closure }>
 *
 * top is the install (it holds .agents/harness.json), oldDir the old copy in the install layout
 * (<old>/scripts/run-gates.sh, <old>/scripts/lib/review-gate-core.mjs). Three comparisons, in this order:
 *   gates   the old script's gate list (its harness:gates block) against harness.json `gates`, by name:
 *           mode, cmd and counted regex. A block with a line that does not read as plain words (an
 *           assignment, an expansion) is read as the old script registers it (DEC-91): the block alone,
 *           run in bash in the temp dir with the replay's env, gate and gate_counted printing each call;
 *           when that fails (an exit, a timeout, a call that does not read) each such line is `gates parse`.
 *   merges  the last `last` first-parent merges of refs/heads/<mainline>, oldest first, replayed in a temp
 *           `git clone --shared --no-checkout` of top (never in top's own .git): per merge M the clone's
 *           replay-base branch is M^1 and HEAD is M, detached; the old script (its gates stubbed to
 *           `true`) and the runtime's run-gates.sh (with harness.json, its gates' cmd `true`, counted
 *           dropped) each run once, 120 s bound, and each gate's RUN | SKIP:<class> | ABSENT and the
 *           SUMMARY mode are compared. A run is ok only when it exits 0 and prints a SUMMARY; a side
 *           that is not ok (exit<n>, exitsignal, timeout) is a `run` diff, never SAME.
 *   cells   the review-gate golden matrix (matrix.mjs) of the old core (HARNESS_BINDINGS=off) against the
 *           runtime's core with top's harness.json, each in a child process, every cell under the
 *           injected bindings (the logic); then `bindings`, each side's own bound lists (matrix.mjs
 *           boundLists: the arrays and the scalars FIX_LINES and NOTES of BOUND_NAMES, then each TRIGGERS
 *           key), name by name as sets: one SAME, or a diff with old/new the sha8 of the sorted
 *           list joined by newlines (ABSENT for a name the new side does not export; a name only the
 *           new side exports, NOTES against a v12 core, is not compared). A scalar never shows in a
 *           cell (the cells are relative to each side's own FIX_LINES and NOTES), so `bindings` is
 *           where a bound FIX_LINES 999 against the old 40 is a DIFF.
 *           A cell half the old core cannot compute (matrix.mjs HALF_NEEDS: decide needs decide, TIERS,
 *           WRITERS and STAKES; landing needs landing and isLandingCritical) is skipped, that half only:
 *           one skipped entry, and no key of that half (its first word, decide or landing) is
 *           compared; the other half is compared, and `bindings` always once both children ran. A half
 *           the runtime's core misses is a `cells new` error. A child that fails (a non-zero exit, a
 *           timeout, output that does not read) is a `cells old|new` error diff, never a skip; a present
 *           export that throws is a cell outcome (decide: `throws | ...`) or a child failure (landing,
 *           isLandingCritical), so a DIFF either way.
 * The release table (releases.json beside this file, written by releases-gen.mjs; no env var, flag or
 * argument points replay at another) feeds two rules (rules.mjs): template-default on a `bindings` diff,
 * and release-v<k> on a cells diff cellRule gives none. k is `release` (the --release flag, source flag),
 * else <oldDir>/.agents/harness-manifest.json's skillVersion (source manifest), else the best match of
 * the old cells among the releases whose code it is (source best-match); the rule is in force only for k
 * below newest - 1, and `release` in the result is then { version: k, source }, else null. release-v<k>
 * also needs the new cell's text to be the template's stock outcome for its key, read from
 * <runtimeDir>/templates/scripts/lib/review-gate.golden.json only, and the old core's code to be one
 * release k shipped (F-19): the closure of <oldDir>/scripts/lib/review-gate-core.mjs (closure.mjs
 * walkImports over its relative imports, files absent under oldDir left out) with its [B] regions masked
 * (closure.mjs maskedClosure, keys relative to scripts/lib) must have a digest in versions[k].masked; a
 * walked file whose realpath is not its path under oldDir's realpath (a symlink at it or a directory
 * between) is linked, and a closure with one has no digest (FX7). A
 * claimed k (flag or manifest) it fails is refused (rules.mjs releaseVersion names the files that differ,
 * as scripts/lib/<key>): `release` is null and the refusal is a skipped { half: 'releases', why }. A
 * table that does not read is a skipped { half: 'releases', why } and neither rule fires; a golden that
 * does not read is one too, and release-v<k> is not in force. The old closure is read once per run (when
 * the old core exists); `closure` in the result is its masked digest (64 hex) or null.
 * `accept` (a path, DEC-60) is an --accept file: rules.mjs acceptance puts it in force or gives why not,
 * and then the last skipped entry is { half: 'accept', why } and the run is the run without it. In force,
 * its core stands in for versions[k].masked for its release k (`release` { version, source: 'accepted',
 * core }), and a diff with no INTENDED whose diffLine its `diffs` list gains `accepted: true`. DEC-92: so
 * does each merge's diff for a gate one side lacks when its `gates <name>` line was accepted, ABSENT on the
 * same side (it follows from that line alone); never a merge's mode, run or checkout diff.
 * A diff is { merge, field, old, new, intended, oldText?, newText?, accepted? }; `same` counts the comparisons that
 * matched; `skipped` lists what was not compared: { half: 'releases', why } first for a table, then a
 * golden, that does not read, { half: 'gates' | 'cells', path } for a half whose old file is missing, then
 * { half: 'cells decide' | 'cells landing', missing: [name], core } for a cell half the old core lacks
 * exports for, `core` where the old core's bytes come from (DEC-50, rules.mjs coreProvenance:
 * 'shipped v<a>[..v<b>][, ...]' (every version whose cores hold them, as runs), 'differs' or
 * 'unchecked'; skipLine prints each shape), then { half: 'releases', why } for a refused release claim
 * (`release-v<k> <source> not in force: the old core's ...`). The temp dir goes in a finally; while
 * replay() runs, a SIGTERM, SIGINT or SIGHUP kills every live child's group (child.mjs killLive), removes
 * the temp dir and the handlers, and raises the signal again, so the exit status is the signal's.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ALIASES, revive } from '../lib/bindings.mjs';
import { killLive, replayEnv, runCaptured } from './child.mjs';
import { maskedClosure, walkImports } from './closure.mjs';
import { BOUND_NAMES, HALF_NEEDS } from './matrix.mjs';
import {
  ABSENT, acceptance, bindingsRule, cellDigest, cellRule, claimedRelease, coreProvenance, gateRewrite, lightPathsHold, listText, readGolden, releaseRule, releaseTable, releaseVersion, t7SelfTest, words,
} from './rules.mjs';
import { assignedValue, blockScript, evaluatedGates, gatesBlock, stubGates } from './shell.mjs';

export const RUN_TIMEOUT_MS = 120000;
// DEC-91: the old gates block run alone (assignments and gate calls only)
const EVAL_TIMEOUT_MS = 30000;
// the release table beside this file: no env var, flag or argument names another one
const RELEASES = path.join(path.dirname(fileURLToPath(import.meta.url)), 'releases.json');

/** The release table: { table } or { why } (rules.mjs releaseTable; a missing file is a why too). */
function loadReleases() {
  let text;
  try {
    text = fs.readFileSync(RELEASES, 'utf8');
  } catch {
    return { why: 'releases.json is missing' };
  }
  return releaseTable(text);
}

/** The names of the scripts the runtime ships (templates/scripts/*.mjs), for gate-rewrite; empty when unread. */
function shippedScripts(runtimeDir) {
  try {
    return fs.readdirSync(path.join(runtimeDir, 'templates', 'scripts')).filter((f) => f.endsWith('.mjs')).map((f) => f.slice(0, -4)).sort();
  } catch {
    return [];
  }
}

/** The runtime template's golden matrix (rules.mjs readGolden): { golden } or { why }; read from runtimeDir only. */
function loadGolden(runtimeDir) {
  let text = null;
  try {
    text = fs.readFileSync(path.join(runtimeDir, 'templates', 'scripts', 'lib', 'review-gate.golden.json'), 'utf8');
  } catch {
    // does not read: readGolden(null) says so
  }
  return readGolden(text);
}

/** The old dir's manifest (.agents/harness-manifest.json) as parsed, or null. */
function readOldManifest(oldDir) {
  try {
    return JSON.parse(fs.readFileSync(path.join(oldDir, '.agents', 'harness-manifest.json'), 'utf8'));
  } catch {
    return null;
  }
}

/** sha256 hex of a file's bytes, or null when it does not read. */
function fileSha256(file) {
  try {
    return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  } catch {
    return null;
  }
}
const sha8 = (s) => createHash('sha256').update(String(s)).digest('hex').slice(0, 8);

function getPath(data, field) {
  let v = data;
  for (const part of field.split('.')) {
    if (!v || typeof v !== 'object' || !Object.prototype.hasOwnProperty.call(v, part)) return undefined;
    v = v[part];
  }
  return v;
}
function shellText(v) {
  if (v === null || v === undefined) return '';
  if (v instanceof RegExp) return v.source;
  if (Array.isArray(v)) return v.map(shellText).join(' ');
  return String(v);
}

/** The run-gates value harness.json binds for NAME, as `harness bindings --sh run-gates` prints it; undefined when unbound. */
export function boundRunGates(data, name) {
  if (!data || typeof data !== 'object') return undefined;
  const own = (data.bindings && data.bindings['run-gates']) || {};
  let v;
  if (Object.prototype.hasOwnProperty.call(own, name)) v = revive(own[name]);
  else {
    const alias = ALIASES[`run-gates:${name}`] || ALIASES[name];
    if (alias) v = revive(getPath(data, alias.field));
    if (alias && alias.kind === 'branch' && Array.isArray(v)) v = v[0];
  }
  return v === undefined ? undefined : shellText(v);
}

const countedText = (c) => (c === undefined || c === null || c === '' ? null : shellText(revive(c)));

/** harness.json `gates` as { name, mode, cmd, counted }. */
function boundGates(data) {
  const gates = data && Array.isArray(data.gates) ? data.gates : [];
  return gates.filter((g) => g && typeof g === 'object').map((g) => ({ name: String(g.name), mode: String(g.mode), cmd: String(g.cmd), counted: countedText(g.counted) }));
}

/**
 * One run's decisions: { status: ok | timeout | exit<n> | exitsignal, mode, gates: {name: RUN | SKIP:<class>} }.
 * ok only for an exit 0 with a SUMMARY; a non-zero exit or a signal keeps what it printed for the text.
 */
function readRun(r) {
  if (r.timedOut) return { status: 'timeout', mode: null, gates: {} };
  const gates = {};
  let mode = null;
  for (const line of r.out.split('\n')) {
    let m = line.match(/^(PASS|FAIL|KNOWN) (\S+) /);
    if (m) {
      gates[m[2]] = 'RUN';
      continue;
    }
    m = line.match(/^SKIP (\S+) \((.*)\)$/);
    if (m) {
      const why = m[2];
      gates[m[1]] = why === 'full only' ? 'SKIP:full-only' : why.startsWith('no path outside PRODUCT_PATHS') ? 'SKIP:paths' : why.startsWith('light:') ? 'SKIP:light' : 'SKIP:other';
      continue;
    }
    m = line.match(/^SUMMARY .*\(([a-z]+)\)$/);
    if (m) mode = m[1];
  }
  return { status: r.code === 0 && mode !== null ? 'ok' : `exit${r.code === null ? 'signal' : r.code}`, mode, gates };
}

const runText = (x) => `${x.status} mode=${x.mode ?? '-'}${Object.entries(x.gates).map(([g, v]) => ` ${g}=${v}`).join('')}`;

const showCell = (cell) => (cell === ABSENT ? ABSENT : String(cell).split(' ').join(','));
const unionNames = (a, b) => [...new Set([...a.map((g) => g.name), ...b.map((g) => g.name)])].sort();
const byName = (gates) => new Map(gates.map((g) => [g.name, g]));

/** Count a match, or push the diff `make()` builds. */
function compare(t, equal, make) {
  if (equal) t.same += 1;
  else t.diffs.push(make());
}

// ---- gates: the list

function compareGate(t, name, o, n, scripts) {
  if (!o || !n) {
    t.diffs.push(o
      ? { merge: 'gates', field: name, old: o.mode, new: ABSENT, intended: t7SelfTest(o.cmd) ? 't7-self-test' : null, oldText: o.cmd }
      : { merge: 'gates', field: name, old: ABSENT, new: n.mode, intended: null, newText: n.cmd });
    return;
  }
  compare(t, o.mode === n.mode, () => ({ merge: 'gates', field: `${name}:mode`, old: o.mode, new: n.mode, intended: null }));
  compare(t, o.cmd === n.cmd, () => ({ merge: 'gates', field: `${name}:cmd`, old: sha8(o.cmd), new: sha8(n.cmd), intended: gateRewrite(o.cmd, n.cmd, scripts) ? 'gate-rewrite' : null, oldText: o.cmd, newText: n.cmd }));
  const dash = (c) => (c === null ? '-' : sha8(c));
  compare(t, o.counted === n.counted, () => ({ merge: 'gates', field: `${name}:counted`, old: dash(o.counted), new: dash(n.counted), intended: null, oldText: o.counted ?? '', newText: n.counted ?? '' }));
}

function compareGateList(t, oldScript, block, newGates, scripts) {
  if (!block.found) t.diffs.push({ merge: 'gates', field: 'parse', old: 'no-markers', new: '-', intended: null, oldText: oldScript });
  for (const line of block.bad) t.diffs.push({ merge: 'gates', field: 'parse', old: sha8(line), new: '-', intended: null, oldText: line });
  const o = byName(block.gates);
  const n = byName(newGates);
  for (const name of unionNames(block.gates, newGates)) compareGate(t, name, o.get(name), n.get(name), scripts);
}

// ---- gates: each merge

/**
 * The light-run check's clauses (rules.mjs lightPathsHold): each pairs what harness.json binds with a
 * value it cannot change, the runtime template's LIGHT_PATHS or the old copy's own RECORDS and
 * DOCS_ONLY lines (a missing or unreadable line is empty, so that clause is off).
 */
function lightRx(data, template, oldText) {
  const bound = boundRunGates(data, 'LIGHT_PATHS');
  const newSide = (name) => boundRunGates(data, name) ?? assignedValue(template, name) ?? '';
  return {
    light: [assignedValue(template, 'LIGHT_PATHS') ?? '', ...(bound === undefined ? [] : [bound])],
    records: [assignedValue(oldText, 'RECORDS') ?? '', newSide('RECORDS')],
    docsOnly: [assignedValue(oldText, 'DOCS_ONLY') ?? '', newSide('DOCS_ONLY')],
  };
}

/** Runs one side's script in the clone with the replay's env; each run gets its own log and cache dirs. */
function sideRunner(cx, clone) {
  let k = 0;
  return async (script, side, bindings) => {
    k += 1;
    const r = await runCaptured('bash', [script], {
      cwd: clone,
      timeoutMs: RUN_TIMEOUT_MS,
      env: {
        ...cx.env,
        HARNESS_BINDINGS: bindings,
        RUN_GATES_MAINLINE: 'replay-base',
        RUN_GATES_ADMIT: '',
        RUN_GATES_NO_CACHE: '1',
        RUN_GATES_KEY_EXTRA: '',
        RUN_GATES_GATE_TIMEOUT: '0',
        RUN_GATES_RETRY_FLAKY: '0',
        RUN_GATES_GATE_JOBS: '1',
        RUN_GATES_LOG_DIR: path.join(cx.tmp, 'logs', `${k}-${side}`),
        RUN_GATES_CACHE_DIR: path.join(cx.tmp, 'cache', `${k}-${side}`),
      },
    });
    return readRun(r);
  };
}

function mergeGateRule(ov, nv, lightOk, oldGate, newGate) {
  if (ov === 'RUN' && nv === 'SKIP:light' && lightOk) return 'light-run';
  if (nv === ABSENT && oldGate && !newGate && t7SelfTest(oldGate.cmd)) return 't7-self-test';
  return null;
}

function compareMerge(t, mk, sides, o, n, lightOk) {
  const oldBy = byName(sides.oldGates);
  const newBy = byName(sides.newGates);
  for (const name of unionNames(sides.oldGates, sides.newGates)) {
    const ov = oldBy.has(name) ? (o.gates[name] ?? ABSENT) : ABSENT;
    const nv = newBy.has(name) ? (n.gates[name] ?? ABSENT) : ABSENT;
    compare(t, ov === nv, () => ({ merge: mk, field: name, old: ov, new: nv, intended: mergeGateRule(ov, nv, lightOk, oldBy.get(name), newBy.get(name)) }));
  }
  compare(t, o.mode === n.mode, () => ({ merge: mk, field: 'mode', old: o.mode, new: n.mode, intended: o.mode === 'full' && n.mode === 'light' && lightOk ? 'light-run' : null }));
}

async function replayOne(t, cx, sides, m) {
  const mk = m.slice(0, 12);
  const b = await cx.git(sides.clone, 'branch', '-f', 'replay-base', `${m}^1`);
  // --force: the --no-checkout clone has no index, and each merge's tree replaces the last whole
  const c = b.code === 0 ? await cx.git(sides.clone, 'checkout', '--quiet', '--force', '--detach', m) : b;
  const d = c.code === 0 ? await cx.git(sides.clone, 'diff', '--name-only', '--no-renames', `${m}^1`, m, '--') : c;
  if (d.code !== 0) {
    t.diffs.push({ merge: mk, field: 'checkout', old: '-', new: 'error', intended: null, newText: d.err.trim() });
    return;
  }
  const none = { status: 'ok', mode: ABSENT, gates: {} };
  const o = sides.oldGates.length ? await sides.run(sides.oldCopy, 'old', 'off') : none;
  const n = sides.newGates.length ? await sides.run(cx.newScript, 'new', sides.stubJson) : none;
  if (o.status !== 'ok' || n.status !== 'ok') {
    t.diffs.push({ merge: mk, field: 'run', old: o.status, new: n.status, intended: null, oldText: runText(o), newText: runText(n) });
    return;
  }
  compareMerge(t, mk, sides, o, n, lightPathsHold(d.out.split('\n').filter(Boolean), sides.rx));
}

/** The clone and both sides' scripts, or null (with a diff) when the clone fails. */
async function prepareSides(t, cx, oldText, oldGates, newGates) {
  const clone = path.join(cx.tmp, 'clone');
  const cl = await cx.git(cx.tmp, 'clone', '--quiet', '--shared', '--no-checkout', cx.top, clone);
  if (cl.code !== 0) {
    t.diffs.push({ merge: 'merges', field: 'clone', old: '-', new: 'error', intended: null, newText: cl.err.trim() });
    return null;
  }
  const oldCopy = path.join(cx.tmp, 'old', 'run-gates.sh');
  fs.mkdirSync(path.dirname(oldCopy), { recursive: true });
  fs.writeFileSync(oldCopy, stubGates(oldText, oldGates));
  const stubJson = path.join(cx.tmp, 'harness.json');
  fs.writeFileSync(stubJson, `${JSON.stringify({ ...cx.data, gates: newGates.map((g) => ({ name: g.name, mode: g.mode, cmd: 'true' })) })}\n`);
  const rx = lightRx(cx.data, fs.readFileSync(cx.newScript, 'utf8'), oldText);
  return { clone, oldCopy, stubJson, rx, oldGates, newGates, run: sideRunner(cx, clone) };
}

async function replayMerges(t, cx, oldText, oldGates, newGates) {
  const mainline = (typeof cx.data.mainline === 'string' && cx.data.mainline) || assignedValue(oldText, 'MAINLINE') || 'main';
  const revs = await cx.git(cx.top, 'rev-list', '--first-parent', '--merges', '-n', String(cx.last), `refs/heads/${mainline}`, '--');
  if (revs.code !== 0) {
    t.diffs.push({ merge: 'merges', field: 'rev-list', old: mainline, new: 'error', intended: null, newText: revs.err.trim() });
    return;
  }
  const merges = revs.out.split('\n').filter(Boolean).reverse();
  if (!merges.length) return;
  const sides = await prepareSides(t, cx, oldText, oldGates, newGates);
  if (!sides) return;
  for (const m of merges) await replayOne(t, cx, sides, m);
}

/** DEC-91: the block as the old script registers it, run alone (gatesBlock's shape), or null when that fails. */
async function evaluatedBlock(cx, oldText) {
  const script = blockScript(oldText);
  if (script === null) return null;
  const file = path.join(cx.tmp, 'gates-block.sh');
  fs.writeFileSync(file, script);
  const r = await runCaptured('bash', [file], { cwd: cx.tmp, env: cx.env, timeoutMs: EVAL_TIMEOUT_MS });
  if (r.code !== 0 || r.timedOut) return null;
  const ev = evaluatedGates(r.out);
  return ev && !ev.bad.length ? { found: true, gates: ev.gates, bad: [] } : null;
}

async function compareGates(t, cx, oldScript) {
  const oldText = fs.readFileSync(oldScript, 'utf8');
  const read = gatesBlock(oldText);
  const block = read.found && read.bad.length ? ((await evaluatedBlock(cx, oldText)) ?? read) : read;
  const newGates = boundGates(cx.data);
  compareGateList(t, oldScript, block, newGates, cx.scripts);
  // the merges: only with an old list that read whole (a stub of part of it would compare the wrong gates)
  if (block.found && !block.bad.length) await replayMerges(t, cx, oldText, block.gates, newGates);
}

// ---- cells

const HALVES = Object.keys(HALF_NEEDS); // decide, landing: a cell key's first word

async function cellsSide(cx, core, bindings) {
  const child = path.join(cx.runtimeDir, 'runtime', 'replay', 'cells-child.mjs');
  const r = await runCaptured(process.execPath, [child, core], { cwd: cx.tmp, env: { ...cx.env, HARNESS_BINDINGS: bindings }, timeoutMs: RUN_TIMEOUT_MS });
  if (r.timedOut) return { error: 'timeout' };
  if (r.code !== 0) return { error: r.err.trim().split('\n')[0] || `exit ${r.code}` };
  try {
    const j = JSON.parse(r.out);
    const obj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
    const names = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string');
    const halves = Boolean(j) && obj(j.missing) && HALVES.every((h) => names(j.missing[h]));
    return j && obj(j.cells) && obj(j.outcomes) && obj(j.bound) && halves ? j : { error: 'no cells' };
  } catch (e) {
    return { error: e.message };
  }
}

// ---- bindings: each side's own bound lists

function compareBound(t, field, ol, nl, table) {
  if (!Array.isArray(ol)) return; // a name only the new side exports (TRIVIAL against v13) is not compared
  const ot = listText(ol);
  if (!Array.isArray(nl)) {
    t.diffs.push({ merge: 'bindings', field, old: sha8(ot), new: ABSENT, intended: null, oldText: ot });
    return;
  }
  const nt = listText(nl);
  compare(t, ot === nt, () => ({ merge: 'bindings', field, old: sha8(ot), new: sha8(nt), intended: bindingsRule(field, ol, nl, table), oldText: ot, newText: nt }));
}

function compareBindings(t, o, n, table) {
  for (const name of BOUND_NAMES) compareBound(t, name, o[name], n[name], table);
  const ot = o.TRIGGERS && typeof o.TRIGGERS === 'object' ? o.TRIGGERS : {};
  const nt = n.TRIGGERS && typeof n.TRIGGERS === 'object' ? n.TRIGGERS : {};
  for (const key of Object.keys(ot).sort()) compareBound(t, `TRIGGERS:${key}`, ot[key], nt[key], table);
}

// the old core and the directory its closure's keys are relative to, in the install layout
const OLD_LIB = 'scripts/lib';
const OLD_CORE_REL = `${OLD_LIB}/review-gate-core.mjs`;

/**
 * The old core's closure under oldDir with its [B] regions masked (closure.mjs maskedClosure), `at` the
 * install directory of its keys. A walked file whose realpath is not its path under oldDir's realpath
 * (a symlink at it or at a directory between: node would load and resolve from elsewhere) is linked,
 * and a closure with one has no digest: { digest: null, shas, unreadable, linked: [key], at }.
 */
async function oldClosureOf(oldDir) {
  const real = fs.realpathSync(oldDir);
  const linked = [];
  const files = await walkImports(OLD_CORE_REL, (p) => {
    try {
      const bytes = fs.readFileSync(path.join(oldDir, p));
      if (fs.realpathSync(path.join(oldDir, p)) !== path.join(real, p)) linked.push(path.posix.relative(OLD_LIB, p));
      return bytes;
    } catch {
      return null; // absent: the walk leaves it out
    }
  });
  const closure = { ...maskedClosure(files, OLD_LIB), at: OLD_LIB };
  return linked.length ? { ...closure, digest: null, linked: linked.sort() } : closure;
}

/** The release rule for the old side (rules.mjs releaseVersion): in force, { refused }, or null. */
function releaseFor(cx, o) {
  const oldDigests = Object.entries(o.cells).map(([key, cell]) => cellDigest(key, words(o.outcomes, cell)));
  return releaseVersion({ flag: cx.releaseFlag, manifest: cx.manifest, oldDigests, oldClosure: cx.oldClosure, table: cx.table, golden: cx.golden, accepted: cx.accepted });
}

/** The cells and bindings comparison; resolves to the release rule in force ({ version, source }) or null. */
async function compareCells(t, cx, oldCore, newCore, skipped) {
  const o = await cellsSide(cx, oldCore, 'off');
  let n = await cellsSide(cx, newCore, cx.bindingsFile);
  // the runtime's core computes both halves: one it misses is an error, never a skip
  const newLacks = n.error ? [] : HALVES.flatMap((h) => n.missing[h]);
  if (newLacks.length) n = { error: `the runtime core has no ${newLacks.join(', ')}` };
  // a half the old core lacks exports for: skipped, that half only, with where the core's bytes come from
  const off = new Set(o.error ? [] : HALVES.filter((h) => o.missing[h].length));
  const core = off.size ? coreProvenance(fileSha256(oldCore), cx.table) : null;
  for (const h of HALVES) if (off.has(h)) skipped.push({ half: `cells ${h}`, missing: [...o.missing[h]], core });
  if (o.error) t.diffs.push({ merge: 'cells', field: 'old', old: 'error', new: n.error ? 'error' : 'ok', intended: null, oldText: o.error });
  if (n.error) t.diffs.push({ merge: 'cells', field: 'new', old: o.error ? 'error' : 'ok', new: 'error', intended: null, newText: n.error });
  if (o.error || n.error) return null;
  let release = releaseFor(cx, o);
  // a claimed release the old core's code does not back: one skipped entry after the cells half ones, no rule
  if (release && release.refused) {
    skipped.push({ half: 'releases', why: release.refused });
    release = null;
  }
  const keys = [...new Set([...Object.keys(o.cells), ...Object.keys(n.cells)])].filter((k) => !off.has(k.split(' ')[0])).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  for (const key of keys) {
    const ov = o.cells[key] ?? ABSENT;
    const nv = n.cells[key] ?? ABSENT;
    const oldText = words(o.outcomes, ov);
    const newText = words(n.outcomes, nv);
    compare(t, ov === nv, () => ({ merge: 'cells', field: key.split(' ').join(':'), old: showCell(ov), new: showCell(nv), intended: cellRule(key, o, n) ?? releaseRule(key, oldText, newText, release), oldText, newText }));
  }
  compareBindings(t, o.bound, n.bound, cx.table);
  return release && (release.source === 'accepted' ? { version: release.version, source: release.source, core: release.core } : { version: release.version, source: release.source });
}

const SIGNALS = ['SIGTERM', 'SIGINT', 'SIGHUP'];

/** TERM, INT and HUP handlers for the replay's run: kill the live children, remove `dirs`, raise the signal again. -> remove() */
function onSignals(dirs) {
  const remove = () => {
    for (const s of SIGNALS) process.removeListener(s, handler);
  };
  function handler(signal) {
    killLive();
    for (const d of dirs) {
      try {
        fs.rmSync(d, { recursive: true, force: true });
      } catch {
        // best effort: the process ends by the signal next
      }
    }
    remove();
    process.kill(process.pid, signal);
  }
  for (const s of SIGNALS) process.on(s, handler);
  return remove;
}

/** The --accept file's text, or null when it does not read. */
function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null; // unreadable: acceptance() says so
  }
}

/**
 * The old side's facts, read once per run before anything runs: the old closure (null without an old
 * core), its digest (`closure`, null when it has none), the manifest, and the --accept file's verdict
 * (rules.mjs acceptance: { accept } | { why }, null without a file).
 */
async function oldFacts(oldDir, oldCore, releaseFlag, accept) {
  const oldClosure = fs.existsSync(oldCore) ? await oldClosureOf(oldDir) : null;
  const closure = oldClosure && typeof oldClosure.digest === 'string' ? oldClosure.digest : null;
  const manifest = readOldManifest(oldDir);
  const verdict = accept === null ? null : acceptance(readText(accept), claimedRelease(releaseFlag, manifest), closure);
  return { oldClosure, closure, manifest, verdict };
}

// a merge's own diff key (12 hex) and the fields of a merge diff that are not a gate's
const MERGE_ID = /^[0-9a-f]{12}$/;
const MERGE_FIELDS = new Set(['mode', 'run', 'checkout']);

/** An --accept file's effect after the comparisons: each listed DIFF with no INTENDED gains accepted, or the SKIP accept entry goes last. */
function applyAccept(verdict, diffs, skipped) {
  if (verdict && verdict.accept) {
    const listed = new Set(verdict.accept.diffs);
    for (const d of diffs) if (!d.intended && listed.has(diffLine(d))) d.accepted = true;
    const lacks = { old: new Set(), new: new Set() };
    for (const d of diffs) {
      if (!d.accepted || d.merge !== 'gates') continue;
      if (d.old === ABSENT) lacks.old.add(d.field);
      else if (d.new === ABSENT) lacks.new.add(d.field);
    }
    for (const d of diffs) {
      if (d.intended || d.accepted || !MERGE_ID.test(d.merge) || MERGE_FIELDS.has(d.field)) continue;
      if ((d.old === ABSENT && lacks.old.has(d.field)) || (d.new === ABSENT && lacks.new.has(d.field))) d.accepted = true;
    }
  } else if (verdict) skipped.push({ half: 'accept', why: verdict.why });
}

export async function replay({ top, oldDir, last = 20, runtimeDir, release: releaseFlag = null, accept = null }) {
  const oldScript = path.join(oldDir, 'scripts', 'run-gates.sh');
  const oldCore = path.join(oldDir, 'scripts', 'lib', 'review-gate-core.mjs');
  const bindingsFile = path.join(top, '.agents', 'harness.json');
  const data = JSON.parse(fs.readFileSync(bindingsFile, 'utf8'));
  const gatesT = { same: 0, diffs: [] };
  const cellsT = { same: 0, diffs: [] };
  const skipped = [];
  const releases = loadReleases();
  if (releases.why) skipped.push({ half: 'releases', why: releases.why });
  const golden = loadGolden(runtimeDir);
  if (golden.why) skipped.push({ half: 'releases', why: golden.why });
  let release = null;
  // the old closure, once per run: the release rule, the --accept file and --json's closure read it
  const { oldClosure, closure, manifest, verdict } = await oldFacts(oldDir, oldCore, releaseFlag, accept);
  const dirs = [];
  const offSignals = onSignals(dirs);
  let tmp;
  try {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-replay-')));
    dirs.push(tmp);
    const { env } = replayEnv(tmp, runtimeDir);
    const cx = {
      top,
      data,
      env,
      tmp,
      last,
      runtimeDir,
      bindingsFile,
      oldDir,
      table: releases.table || null,
      golden: golden.golden || null,
      releaseFlag,
      manifest,
      oldClosure,
      accepted: verdict && verdict.accept ? { version: verdict.accept.version, core: verdict.accept.core } : null,
      newScript: path.join(runtimeDir, 'templates', 'run-gates.sh'),
      scripts: shippedScripts(runtimeDir),
      git: (cwd, ...args) => runCaptured('git', args, { cwd, env, timeoutMs: RUN_TIMEOUT_MS }),
    };
    if (fs.existsSync(oldScript)) await compareGates(gatesT, cx, oldScript);
    else skipped.push({ half: 'gates', path: oldScript });
    if (fs.existsSync(oldCore)) release = await compareCells(cellsT, cx, oldCore, path.join(runtimeDir, 'templates', 'scripts', 'lib', 'review-gate-core.mjs'), skipped);
    else skipped.push({ half: 'cells', path: oldCore });
  } finally {
    offSignals();
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  }
  const diffs = [...gatesT.diffs, ...cellsT.diffs];
  applyAccept(verdict, diffs, skipped);
  return { same: gatesT.same + cellsT.same, diffs, skipped, release, closure };
}

/** One diff as its line: REPLAY DIFF <merge> <field> old=<..> new=<..> [INTENDED <rule>| ACCEPTED]. */
export const diffLine = (d) => `REPLAY DIFF ${d.merge} ${d.field} old=${d.old} new=${d.new}${d.intended ? ` INTENDED ${d.intended}` : ''}${d.accepted && !d.intended ? ' ACCEPTED' : ''}`;

// a cells half skip's core provenance (DEC-50), inside the parentheses after the names
const coreSuffix = (core) => {
  if (core === 'unchecked') return '; core unchecked: no release table';
  if (core === 'differs') return "; core differs from every shipped release: read migrate's localfix line";
  return typeof core === 'string' && /^shipped v[0-9]+(\.\.v[0-9]+)?(, v[0-9]+(\.\.v[0-9]+)?)*$/.test(core) ? `; core = ${core}` : '';
};

/** One skipped entry as its line: REPLAY SKIP <half> (<path> not found | old core has no <names>[; core ...] | <why>). */
export function skipLine(s) {
  if (Array.isArray(s.missing)) return `REPLAY SKIP ${s.half} (old core has no ${s.missing.join(', ')}${coreSuffix(s.core)})`;
  if (typeof s.why === 'string') return `REPLAY SKIP ${s.half} (${s.why})`;
  return `REPLAY SKIP ${s.half} (${s.path} not found)`;
}

/** The release line, printed just before REPLAY SAME when the per-release rule is in force: REPLAY RELEASE v<k> <source>[ <first 12 hex of the accepted core>]. */
export const releaseLine = (r) => `REPLAY RELEASE v${r.version} ${r.source}${r.source === 'accepted' ? ` ${String(r.core).slice(0, 12)}` : ''}`;
