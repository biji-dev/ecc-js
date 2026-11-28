// The judging of a daily note (contract C5): the measures turned into flags against the project's own
// recent notes (baseline), against other projects' notes of the same day (fleet) and against fixed
// alarms, each with a cause from the cause library. Pure code: same input, same output.

const row = (path, bad, floor, fleet) => Object.freeze({ path, bad, floor, fleet });

export const MEASURES = Object.freeze([
  row('time.silent', 'high', 0.5, true),
  row('time.parked', 'high', 1, false),
  row('time.permission', 'high', 0.25, false),
  row('time.quota', 'high', 0.5, false),
  row('time.hooks', 'high', 0.25, false),
  row('time.tests', 'high', 0.5, false),
  row('time.owner', 'high', 0.5, false),
  row('time.host', 'high', 0.25, false),
  row('tests.fullRuns', 'high', 2, false),
  row('tests.fullMin', 'high', 10, true),
  row('tests.scopedMin', 'high', 10, false),
  row('tests.hookMin', 'high', 5, false),
  row('tests.redNoDefect', 'high', 1, false),
  row('tests.rerunSameTree', 'high', 1, false),
  row('harness.share', 'high', 0.05, true),
  row('harness.usd', 'high', 5, false),
  row('guard.falseAlarm', 'high', 1, false),
  row('guard.selfFail', 'high', 1, false),
  row('guard.falseAsk', 'high', 1, false),
  row('spend.usd', 'high', 5, false),
  row('spend.perUnit', 'high', 5, true),
  row('quality.reverts', 'high', 1, false),
  row('quality.fix7d', 'high', 1, false),
  row('owner.prompts', 'high', 3, false),
  row('owner.cards', 'high', 2, false),
  row('owner.frozenMin', 'high', 10, true),
  row('product.landed', 'low', 1, false),
  row('product.lines', 'low', 50, false),
]);

const MIN_HISTORY = 7;
const MIN_FLEET = 3;
const SPREAD = 1.5;
const EPS = 1e-9;
const HOUR_MS = 3_600_000;
const MIN_MS = 60_000;

/** Each fixed alarm's limit, as the note's md shows it; the flag itself carries band null (schema). */
export const ALARM_LIMITS = Object.freeze({
  'harness.share': '<= 0.15',
  'product.claim': '< 24 h',
  'tests.budgetBreach': '0',
  'tests.waitH': '<= 1 h',
  'harness.followUps': 'not growing',
  'time.stall': '0',
  'harness.unit': '0',
  'harness.backToBack': '0',
  'harness.unitUsd': '<= 60',
  'guard.fileLines': '<= 200',
  'repo.librarySkill': '0',
});

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const round1 = (v) => Math.round(v * 10) / 10;
const round2 = (v) => Math.round(v * 100) / 100;
const dec2 = (v) => Number(v.toFixed(2));

/** A flag's band as text: `<low>..<high>`, a fixed alarm's limit, else '-'. */
export function bandText(flag) {
  const band = flag?.band;
  if (Array.isArray(band) && band.length === 2 && band.every(isNum)) return `${band[0]}..${band[1]}`;
  if (flag?.kind === 'alarm' && Object.prototype.hasOwnProperty.call(ALARM_LIMITS, String(flag.measure))) return ALARM_LIMITS[flag.measure];
  return '-';
}
const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const get = (obj, path) => String(path).split('.').reduce((o, k) => (isObj(o) ? o[k] : undefined), obj);
const listOf = (v) => (Array.isArray(v) ? v : []);

/** The p-quantile of the finite numbers in `values`, by linear interpolation; NaN when there are none. */
export function percentile(values, p) {
  const v = listOf(values).filter(isNum).sort((a, b) => a - b);
  if (!v.length) return NaN;
  const q = Math.min(1, Math.max(0, Number(p) || 0));
  const i = (v.length - 1) * q;
  const lo = Math.floor(i);
  const hi = Math.ceil(i);
  return v[lo] + (v[hi] - v[lo]) * (i - lo);
}

function makeFlag({ measure, value, band, kind, evidence = [] }, note, facts) {
  const { cause, normal } = causeFor(measure, note, facts);
  return { measure, value, band, kind, cause, normal, evidence: evidence.map(String), measured: true };
}

/** The band [p25/1.5, p75*1.5] when `value` lies outside it on the measure's bad side by its floor, else null. */
function outside(value, values, m) {
  const p25 = percentile(values, 0.25);
  const p75 = percentile(values, 0.75);
  if (!isNum(p25) || !isNum(p75)) return null;
  const lo = p25 / SPREAD;
  const hi = p75 * SPREAD;
  const hit = m.bad === 'low' ? value < lo && lo - value >= m.floor - EPS : value > hi && value - hi >= m.floor - EPS;
  return hit ? [dec2(lo), dec2(hi)] : null;
}

function spreadFlags(note, notes, measures, kind) {
  const out = [];
  for (const m of measures) {
    const value = get(note, m.path);
    if (!isNum(value)) continue;
    const values = notes.map((n) => get(n, m.path)).filter(isNum);
    if (!values.length) continue;
    const band = outside(value, values, m);
    if (band) out.push(makeFlag({ measure: m.path, value, band, kind }, note, {}));
  }
  return out;
}

/** Flags against the project's own history (at least 7 notes, else []). */
export function baselineFlags(note, history, { measures = MEASURES } = {}) {
  const notes = listOf(history).filter(isObj);
  if (notes.length < MIN_HISTORY) return [];
  return spreadFlags(note, notes, measures, 'baseline');
}

/** Flags against other projects' notes of the same date (at least 3, else []); fleet measures only. */
export function fleetFlags(note, fleet, { measures = MEASURES } = {}) {
  const peers = listOf(fleet).filter((n) => isObj(n) && n.project !== note?.project && n.date === note?.date);
  if (peers.length < MIN_FLEET) return [];
  return spreadFlags(note, peers, measures.filter((m) => m.fleet), 'fleet');
}

function iso(t) {
  const d = new Date(t);
  return Number.isNaN(d.getTime()) ? String(t) : d.toISOString();
}

function stallFlag(stalls, add) {
  const list = listOf(stalls).filter((s) => isObj(s) && isNum(s.ms));
  if (!list.length) return;
  const sorted = [...list].sort((a, b) => b.ms - a.ms || byText(String(a.t), String(b.t)) || byText(String(a.sessionId), String(b.sessionId)));
  const min = (ms) => Math.round(ms / MIN_MS);
  add('time.stall', min(sorted[0].ms), sorted.slice(0, 3).map((s) => `${s.sessionId} ${iso(s.t)} ${min(s.ms)} min`));
}

function unitFlags(harnessUnits, add) {
  const units = listOf(harnessUnits).filter(isObj);
  if (!units.length) return;
  add('harness.unit', units.length, units.map((u) => String(u.id)));
  const timed = units.filter((u) => isNum(u.startMs) && isNum(u.endMs)).sort((a, b) => a.startMs - b.startMs || byText(String(a.id), String(b.id)));
  const pairs = [];
  for (let i = 1; i < timed.length; i += 1) {
    const gap = timed[i].startMs - timed[i - 1].endMs;
    if (gap < HOUR_MS) pairs.push(`${timed[i - 1].id} -> ${timed[i].id} ${Math.max(0, Math.round(gap / MIN_MS))} min`);
  }
  if (pairs.length) add('harness.backToBack', pairs.length, pairs);
  const priced = units.filter((u) => isNum(u.usd)).sort((a, b) => b.usd - a.usd || byText(String(a.id), String(b.id)));
  if (priced.length && priced[0].usd > 60) {
    add('harness.unitUsd', round2(priced[0].usd), priced.filter((u) => u.usd > 60).map((u) => `${u.id} $${u.usd.toFixed(2)}`));
  }
}

/**
 * Test minutes (full, scoped, hook) in hours per product unit landed (one at least), and the line saying
 * so. h is null when the landings or all three minutes are unknown; with some minutes unknown the sum of
 * the known ones is a lower bound and the line names each unknown one (`scoped n/a`).
 */
function testWait(note) {
  const mins = [['full', 'fullMin'], ['scoped', 'scopedMin'], ['hooks', 'hookMin']].map(([name, k]) => [name, get(note, `tests.${k}`)]);
  const landed = get(note, 'product.landed');
  const known = mins.filter(([, v]) => isNum(v));
  if (!isNum(landed) || !known.length) return { h: null, line: null };
  const units = Math.max(1, landed);
  const over = units === landed ? `over ${units} product unit${units === 1 ? '' : 's'}` : 'with no product unit landed';
  const sum = known.reduce((s, [, v]) => s + v, 0);
  const parts = mins.map(([name, v]) => (isNum(v) ? `${name} ${round1(v)} min` : `${name} n/a`));
  return { h: sum / 60 / units, line: `${parts.join(', ')} ${over}` };
}

/** Follow-ups grew two weeks running: now > 7 days ago > 14 days ago. */
const growing = (fu) => isObj(fu) && isNum(fu.now) && isNum(fu.d7) && isNum(fu.d14) && fu.now > fu.d7 && fu.d7 > fu.d14;

/** The fixed alarms, from the note and the measuring step's facts; a missing fact never raises one. */
export function alarmFlags(note, facts = {}) {
  const f = isObj(facts) ? facts : {};
  const out = [];
  // a fixed alarm's band is null; its limit is ALARM_LIMITS[measure]
  const add = (measure, value, evidence) => out.push(makeFlag({ measure, value, band: null, kind: 'alarm', evidence }, note, f));
  const share = get(note, 'harness.share');
  if (isNum(share) && share > 0.15) add('harness.share', share);
  if (isNum(f.readyRows) && f.readyRows > 0 && isNum(f.hoursSinceClaim) && f.hoursSinceClaim >= 24) add('product.claim', f.hoursSinceClaim);
  const breach = get(note, 'tests.budgetBreach');
  if (Array.isArray(breach) && breach.length) add('tests.budgetBreach', breach.length, breach);
  const wait = testWait(note);
  if (isNum(wait.h) && wait.h > 1) add('tests.waitH', round1(wait.h), [wait.line]);
  if (growing(f.followUps)) {
    const fu = f.followUps;
    add('harness.followUps', fu.now, [`now ${fu.now}, 7 d ago ${fu.d7}, 14 d ago ${fu.d14}`]);
  }
  stallFlag(f.stalls, add);
  unitFlags(f.harnessUnits, add);
  if (isNum(f.guardFileLines) && f.guardFileLines > 200) add('guard.fileLines', f.guardFileLines);
  // a repository skill that names only a library belongs in the plugin (reference/vendor-skill.md)
  if (Array.isArray(f.librarySkills) && f.librarySkills.length) add('repo.librarySkill', f.librarySkills.length, f.librarySkills);
  return out;
}

const FIXED = {
  'time.silent': 'silence',
  'time.stall': 'silence',
  'time.permission': 'permission stop',
  'tests.redNoDefect': 'red run with no defect',
  'tests.rerunSameTree': 're-run on an unchanged tree',
  'tests.budgetBreach': 'full run over budget',
  'tests.fullMin': 'full run over budget',
  'tests.waitH': 'full run over budget',
  'time.tests': 'full run over budget',
  'guard.falseAsk': 'false ask',
  'guard.falseAlarm': 'guard false alarm',
  'guard.selfFail': 'guard failed on itself',
  'guard.fileLines': 'guard copy still in the repository',
  'repo.librarySkill': 'library skill in a repository',
  'owner.frozenMin': 'unit not parked during an owner wait',
};
const OWNER = new Set(['time.owner', 'owner.cards']);
const P1 = new Set(['time.work', 'quality.fix7d', 'tests.fullRuns']);
const READY = new Set(['product.landed', 'product.lines', 'product.claim']);
const UNEXPLAINED = { cause: 'unexplained', normal: false };

/** The cause library: the likely cause of a flag on `measure`, and whether that cause is normal. */
export function causeFor(measure, note, facts = {}) {
  const f = isObj(facts) ? facts : {};
  const m = String(measure);
  if (Object.prototype.hasOwnProperty.call(FIXED, m)) return { cause: FIXED[m], normal: false };
  if (m.startsWith('harness.')) return { cause: 'harness unit in a product slot', normal: false };
  if (OWNER.has(m)) {
    return isNum(f.ownerDecisions) && f.ownerDecisions > 0
      ? { cause: 'owner-only product decision', normal: true }
      : { cause: 'owner asked about process', normal: false };
  }
  if (m.startsWith('spend.') || P1.has(m)) {
    return isNum(f.p1Rounds) && f.p1Rounds > 0 ? { cause: 'review round found a P1', normal: true } : { ...UNEXPLAINED };
  }
  if (READY.has(m)) return f.readyRows === 0 ? { cause: 'no ready rows', normal: true } : { ...UNEXPLAINED };
  return { ...UNEXPLAINED };
}

const RANK = (flag) => [flag.kind === 'alarm' ? 0 : 1, flag.normal ? 1 : 0];

/**
 * All three kinds, one flag per measure (alarm, then baseline, then fleet), cause and normal from
 * causeFor, at most 3 evidence lines (evidence[measure] when given, else the alarm's own), measured
 * false for a measure in facts.estimated; alarms first, then not-normal before normal, then by path.
 */
export function judge(note, { history = [], fleet = [], facts = {}, evidence = {} } = {}) {
  const f = isObj(facts) ? facts : {};
  const ev = isObj(evidence) ? evidence : {};
  const estimated = listOf(f.estimated);
  const byMeasure = new Map();
  for (const flag of [...alarmFlags(note, f), ...baselineFlags(note, history), ...fleetFlags(note, fleet)]) {
    if (!byMeasure.has(flag.measure)) byMeasure.set(flag.measure, flag);
  }
  const flags = [...byMeasure.values()].map((flag) => {
    const { cause, normal } = causeFor(flag.measure, note, f);
    const given = Object.prototype.hasOwnProperty.call(ev, flag.measure) && listOf(ev[flag.measure]).length ? ev[flag.measure] : flag.evidence;
    return {
      measure: flag.measure,
      value: flag.value,
      band: flag.band,
      kind: flag.kind,
      cause,
      normal,
      evidence: given.slice(0, 3).map(String),
      measured: !estimated.includes(flag.measure),
    };
  });
  return flags.sort((a, b) => {
    const [ka, na] = RANK(a);
    const [kb, nb] = RANK(b);
    return ka - kb || na - nb || byText(a.measure, b.measure);
  });
}
