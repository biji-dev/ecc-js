// harness replay: the old copy against the runtime (harness v14, slice S3, C6). [M] mechanism (ships as-is).
/**
 *   replay({ top, oldDir, last, runtimeDir }) -> Promise<{ same, diffs, skipped }>
 *
 * top is the install (it holds .agents/harness.json), oldDir the old copy in the install layout
 * (<old>/scripts/run-gates.sh, <old>/scripts/lib/review-gate-core.mjs). Three comparisons, in this order:
 *   gates   the old script's gate list (its harness:gates block) against harness.json `gates`, by name:
 *           mode, cmd and counted regex. A block line that does not read is `gates parse`.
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
 *           boundLists), name by name as sets: one SAME, or a diff with old/new the sha8 of the sorted
 *           list joined by newlines (ABSENT for a name the new side does not export; a name only the
 *           new side exports is not compared).
 *           A cell half the old core cannot compute (matrix.mjs HALF_NEEDS: decide needs decide, TIERS,
 *           WRITERS and STAKES; landing needs landing and isLandingCritical) is skipped, that half only:
 *           one skipped entry, and no key of that half (its first word, decide or landing) is
 *           compared; the other half is compared, and `bindings` always once both children ran. A half
 *           the runtime's core misses is a `cells new` error. A child that fails (a non-zero exit, a
 *           timeout, output that does not read) is a `cells old|new` error diff, never a skip; a present
 *           export that throws is a cell outcome (decide: `throws | ...`) or a child failure (landing,
 *           isLandingCritical), so a DIFF either way.
 * A diff is { merge, field, old, new, intended, oldText?, newText? }; `same` counts the comparisons that
 * matched; `skipped` lists what was not compared: { half: 'gates' | 'cells', path } for a half whose old
 * file is missing, then { half: 'cells decide' | 'cells landing', missing: [name] } for a cell half the
 * old core lacks exports for (skipLine prints both shapes). The temp dir goes in a finally; while
 * replay() runs, a SIGTERM, SIGINT or SIGHUP kills every live child's group (child.mjs killLive), removes
 * the temp dir and the handlers, and raises the signal again, so the exit status is the signal's.
 */
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ALIASES, revive } from '../lib/bindings.mjs';
import { killLive, replayEnv, runCaptured } from './child.mjs';
import { ARRAY_NAMES, HALF_NEEDS } from './matrix.mjs';
import { ABSENT, bindingsRule, cellRule, gateRewrite, lightPathsHold, t7SelfTest } from './rules.mjs';
import { assignedValue, gatesBlock, stubGates } from './shell.mjs';

export const RUN_TIMEOUT_MS = 120000;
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

const words = (outcomes, cell) => (cell === ABSENT ? ABSENT : String(cell).split(' ').map((k) => outcomes[k] ?? `?${k}`).join(' || '));
const showCell = (cell) => (cell === ABSENT ? ABSENT : String(cell).split(' ').join(','));
const unionNames = (a, b) => [...new Set([...a.map((g) => g.name), ...b.map((g) => g.name)])].sort();
const byName = (gates) => new Map(gates.map((g) => [g.name, g]));

/** Count a match, or push the diff `make()` builds. */
function compare(t, equal, make) {
  if (equal) t.same += 1;
  else t.diffs.push(make());
}

// ---- gates: the list

function compareGate(t, name, o, n) {
  if (!o || !n) {
    t.diffs.push(o
      ? { merge: 'gates', field: name, old: o.mode, new: ABSENT, intended: t7SelfTest(o.cmd) ? 't7-self-test' : null, oldText: o.cmd }
      : { merge: 'gates', field: name, old: ABSENT, new: n.mode, intended: null, newText: n.cmd });
    return;
  }
  compare(t, o.mode === n.mode, () => ({ merge: 'gates', field: `${name}:mode`, old: o.mode, new: n.mode, intended: null }));
  compare(t, o.cmd === n.cmd, () => ({ merge: 'gates', field: `${name}:cmd`, old: sha8(o.cmd), new: sha8(n.cmd), intended: gateRewrite(o.cmd, n.cmd) ? 'gate-rewrite' : null, oldText: o.cmd, newText: n.cmd }));
  const dash = (c) => (c === null ? '-' : sha8(c));
  compare(t, o.counted === n.counted, () => ({ merge: 'gates', field: `${name}:counted`, old: dash(o.counted), new: dash(n.counted), intended: null, oldText: o.counted ?? '', newText: n.counted ?? '' }));
}

function compareGateList(t, oldScript, block, newGates) {
  if (!block.found) t.diffs.push({ merge: 'gates', field: 'parse', old: 'no-markers', new: '-', intended: null, oldText: oldScript });
  for (const line of block.bad) t.diffs.push({ merge: 'gates', field: 'parse', old: sha8(line), new: '-', intended: null, oldText: line });
  const o = byName(block.gates);
  const n = byName(newGates);
  for (const name of unionNames(block.gates, newGates)) compareGate(t, name, o.get(name), n.get(name));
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

async function compareGates(t, cx, oldScript) {
  const oldText = fs.readFileSync(oldScript, 'utf8');
  const block = gatesBlock(oldText);
  const newGates = boundGates(cx.data);
  compareGateList(t, oldScript, block, newGates);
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

const listText = (list) => [...new Set(list.map(String))].sort().join('\n');

function compareBound(t, field, ol, nl) {
  if (!Array.isArray(ol)) return; // a name only the new side exports (TRIVIAL against v13) is not compared
  const ot = listText(ol);
  if (!Array.isArray(nl)) {
    t.diffs.push({ merge: 'bindings', field, old: sha8(ot), new: ABSENT, intended: null, oldText: ot });
    return;
  }
  const nt = listText(nl);
  compare(t, ot === nt, () => ({ merge: 'bindings', field, old: sha8(ot), new: sha8(nt), intended: bindingsRule(field, ol, nl), oldText: ot, newText: nt }));
}

function compareBindings(t, o, n) {
  for (const name of ARRAY_NAMES) compareBound(t, name, o[name], n[name]);
  const ot = o.TRIGGERS && typeof o.TRIGGERS === 'object' ? o.TRIGGERS : {};
  const nt = n.TRIGGERS && typeof n.TRIGGERS === 'object' ? n.TRIGGERS : {};
  for (const key of Object.keys(ot).sort()) compareBound(t, `TRIGGERS:${key}`, ot[key], nt[key]);
}

async function compareCells(t, cx, oldCore, newCore, skipped) {
  const o = await cellsSide(cx, oldCore, 'off');
  let n = await cellsSide(cx, newCore, cx.bindingsFile);
  // the runtime's core computes both halves: one it misses is an error, never a skip
  const newLacks = n.error ? [] : HALVES.flatMap((h) => n.missing[h]);
  if (newLacks.length) n = { error: `the runtime core has no ${newLacks.join(', ')}` };
  // a half the old core lacks exports for: skipped, that half only
  const off = new Set(o.error ? [] : HALVES.filter((h) => o.missing[h].length));
  for (const h of HALVES) if (off.has(h)) skipped.push({ half: `cells ${h}`, missing: [...o.missing[h]] });
  if (o.error) t.diffs.push({ merge: 'cells', field: 'old', old: 'error', new: n.error ? 'error' : 'ok', intended: null, oldText: o.error });
  if (n.error) t.diffs.push({ merge: 'cells', field: 'new', old: o.error ? 'error' : 'ok', new: 'error', intended: null, newText: n.error });
  if (o.error || n.error) return;
  const keys = [...new Set([...Object.keys(o.cells), ...Object.keys(n.cells)])].filter((k) => !off.has(k.split(' ')[0])).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  for (const key of keys) {
    const ov = o.cells[key] ?? ABSENT;
    const nv = n.cells[key] ?? ABSENT;
    compare(t, ov === nv, () => ({ merge: 'cells', field: key.split(' ').join(':'), old: showCell(ov), new: showCell(nv), intended: cellRule(key, o, n), oldText: words(o.outcomes, ov), newText: words(n.outcomes, nv) }));
  }
  compareBindings(t, o.bound, n.bound);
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

export async function replay({ top, oldDir, last = 20, runtimeDir }) {
  const oldScript = path.join(oldDir, 'scripts', 'run-gates.sh');
  const oldCore = path.join(oldDir, 'scripts', 'lib', 'review-gate-core.mjs');
  const bindingsFile = path.join(top, '.agents', 'harness.json');
  const data = JSON.parse(fs.readFileSync(bindingsFile, 'utf8'));
  const gatesT = { same: 0, diffs: [] };
  const cellsT = { same: 0, diffs: [] };
  const skipped = [];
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
      newScript: path.join(runtimeDir, 'templates', 'run-gates.sh'),
      git: (cwd, ...args) => runCaptured('git', args, { cwd, env, timeoutMs: RUN_TIMEOUT_MS }),
    };
    if (fs.existsSync(oldScript)) await compareGates(gatesT, cx, oldScript);
    else skipped.push({ half: 'gates', path: oldScript });
    if (fs.existsSync(oldCore)) await compareCells(cellsT, cx, oldCore, path.join(runtimeDir, 'templates', 'scripts', 'lib', 'review-gate-core.mjs'), skipped);
    else skipped.push({ half: 'cells', path: oldCore });
  } finally {
    offSignals();
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  }
  return { same: gatesT.same + cellsT.same, diffs: [...gatesT.diffs, ...cellsT.diffs], skipped };
}

/** One diff as its line: REPLAY DIFF <merge> <field> old=<..> new=<..> [INTENDED <rule>]. */
export const diffLine = (d) => `REPLAY DIFF ${d.merge} ${d.field} old=${d.old} new=${d.new}${d.intended ? ` INTENDED ${d.intended}` : ''}`;
/** One skipped entry as its line: REPLAY SKIP <half> (<path> not found | old core has no <names>). */
export const skipLine = (s) => `REPLAY SKIP ${s.half} (${Array.isArray(s.missing) ? `old core has no ${s.missing.join(', ')}` : `${s.path} not found`})`;
