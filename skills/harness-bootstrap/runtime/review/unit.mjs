// harness-bootstrap iteration review: "why is this unit slow?" One unit's sessions since its claim, its
// step markers as a timeline, where its wall time went, its brakes with a cause each, and its spend, as
// markdown of at most 30 lines. Read-only: nothing is written anywhere.
/**
 * WHY. The daily note says a day was slow; the owner then asks about one unit. This report answers from
 * the same scanners the note uses, narrowed to the sessions that worked on the unit (its step-marker
 * commands or its worktree) and their child sessions, over the window from an hour before its claim to
 * now. The causes come from the judge's cause library, so the report and the note name a brake the
 * same way.
 */
import fs from 'node:fs';
import path from 'node:path';
import { gitExec, rootsOf } from './daily.mjs';
import { causeFor } from './judge.mjs';
import { DEFAULTS, unitsOfSessions } from './measure.mjs';
import { readGuardLog, refusalCounts } from './scan/guard.mjs';
import { ownerTouches } from './scan/owner.mjs';
import { hookWaits, testRuns, testSummary } from './scan/tests.mjs';
import { BUCKETS, labelAll, stalls, timeBuckets } from './scan/time.mjs';
import { readSessions as realReadSessions } from './sources/index.mjs';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const MAX_LINES = 30;
const EVIDENCE_MAX = 80;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)?$/;
const STEPS_SUFFIX = '.steps.jsonl';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const ascii = (v) => String(v ?? '').replace(/[^\x20-\x7e]/g, '?');
const round1 = (v) => Math.round(v * 10) / 10;
const usd = (v) => `$${(isNum(v) ? v : 0).toFixed(2)}`;
const iso = (t) => {
  const d = new Date(t);
  return Number.isNaN(d.getTime()) ? ascii(t) : d.toISOString();
};
const minuteIso = (t) => iso(t).replace(/:\d\d\.\d{3}Z$/, 'Z');
const cut = (s, n = EVIDENCE_MAX) => ascii(String(s ?? '').replace(/\s+/g, ' ').trim()).slice(0, n);
const show = (v) => (v === null || v === undefined ? 'n/a' : ascii(v));

/** A marker time: ms or an ISO string; null otherwise. */
function markerTime(v) {
  if (isNum(v)) return v;
  if (typeof v === 'string') {
    const t = Date.parse(v);
    return isNum(t) ? t : null;
  }
  return null;
}

/** The unit's step markers over every root's steps file, in time order (the same line twice kept once). */
function readSteps(roots, stepsDir, unit) {
  const seen = new Set();
  const out = [];
  for (const root of roots) {
    let text;
    try {
      text = fs.readFileSync(path.join(root, stepsDir, `${unit}${STEPS_SUFFIX}`), 'utf8');
    } catch {
      continue;
    }
    for (const line of text.split('\n')) {
      if (!line.trim() || seen.has(line)) continue;
      seen.add(line);
      let e;
      try {
        e = JSON.parse(line);
      } catch {
        continue; // a torn line
      }
      const t = isObj(e) ? markerTime(e.t) : null;
      if (t !== null) out.push({ t, step: e.step ?? null, event: e.event ?? null, round: e.round ?? null });
    }
  }
  return out.sort((a, b) => a.t - b.t);
}

/** `git worktree list --porcelain` -> Map(worktree path -> branch), through a status-returning git exec. */
function worktreeBranches(top, git) {
  const map = new Map();
  let text = '';
  try {
    const r = git(['-C', top, 'worktree', 'list', '--porcelain']);
    text = r?.status === 0 ? String(r.stdout ?? '') : '';
  } catch {
    text = '';
  }
  let cur = null;
  for (const line of text.split('\n')) {
    if (line.startsWith('worktree ')) cur = line.slice('worktree '.length);
    else if (cur && line.startsWith('branch refs/heads/')) map.set(cur, line.slice('branch refs/heads/'.length));
  }
  return map;
}

/** The sessions that worked on `unit`, plus every session below them (subagents, child sessions). */
function unitSessions(sessions, unit, { worktreeBranches: wtb, idPattern }) {
  const units = unitsOfSessions(sessions, { worktreeBranches: wtb, idPattern });
  const keep = new Set(sessions.filter((s) => units.get(s.id)?.has(unit)).map((s) => s.id));
  for (let grew = true; grew; ) {
    grew = false;
    for (const s of sessions) {
      if (s.parentId && keep.has(s.parentId) && !keep.has(s.id)) {
        keep.add(s.id);
        grew = true;
      }
    }
  }
  return sessions.filter((s) => keep.has(s.id));
}

/** The timeline: `- <time> <step> <event> r<round>`, the middle cut when longer than `room`. */
function timeline(steps, room) {
  const rows = steps.map((x) => `- ${minuteIso(x.t)} ${show(x.step)} ${show(x.event)} r${show(x.round)}`);
  if (rows.length <= room) return rows;
  const head = Math.max(1, Math.floor((room - 1) / 2));
  const tail = Math.max(0, room - 1 - head);
  return [...rows.slice(0, head), `- ... ${rows.length - head - tail} more markers`, ...(tail ? rows.slice(-tail) : [])];
}

/** One evidence line per bucket: the longest run's command for tests, else the longest span's session and start. */
function bucketEvidence(labelled, runs) {
  const longest = new Map();
  for (const { session, spans } of labelled) {
    for (const x of spans) {
      const prev = longest.get(x.bucket);
      if (!prev || x.end - x.start > prev.ms) longest.set(x.bucket, { ms: x.end - x.start, text: `${session.id} ${iso(x.start)}` });
    }
  }
  const out = new Map([...longest].map(([b, v]) => [b, cut(v.text)]));
  const run = [...runs].sort((a, b) => b.ms - a.ms || a.t - b.t)[0];
  if (run && typeof run.cmd === 'string') out.set('tests', cut(run.cmd));
  return out;
}

/**
 * Why one unit is slow, as markdown (at most 30 lines, ASCII) and the list of what could not be read.
 * The window runs from an hour before the unit's claim (its earliest step marker over every root; 7
 * days back without a steps file) to `now`. Read-only.
 */
export async function unitReport({ top, unit, cfg = {}, now = Date.now(), harnessHome, host = null, deps = {} } = {}) {
  const readSessions = deps?.readSessions ?? realReadSessions;
  const git = deps?.git ?? gitExec;
  const c = isObj(cfg) ? cfg : {};
  const id = String(unit ?? '');
  const unknown = [];
  if (!SAFE_ID.test(id) || id.includes('..')) {
    return { text: `# ${ascii(id)}: no session found\n`, unknown: [`not a unit id: ${ascii(id)}`] };
  }
  const stepsDir = String(c.dirs?.steps ?? DEFAULTS.dirs.steps).replace(/\/+$/, '');
  const roots = rootsOf(top);
  const steps = readSteps(roots, stepsDir, id);
  const claim = steps.length ? steps[0].t : null;
  if (claim === null) unknown.push(`no steps file ${stepsDir}/${id}${STEPS_SUFFIX}: the window starts 7 days back`);
  const sinceMs = (claim ?? now - 7 * DAY) - HOUR;
  const untilMs = now;

  let sessions = [];
  try {
    const r = await readSessions({ roots, sinceMs, untilMs, host });
    sessions = (Array.isArray(r?.sessions) ? r.sessions : []).filter(isObj);
    for (const u of r?.unread ?? []) unknown.push(`unread: ${ascii(u)}`);
  } catch (err) {
    unknown.push(`sessions: ${ascii(err?.message ?? err)}`);
  }
  const mine = unitSessions(sessions, id, { worktreeBranches: worktreeBranches(top, git), idPattern: c.idPattern ?? DEFAULTS.idPattern });
  if (!mine.length) {
    unknown.push(`no session ran ${id} in ${iso(sinceMs)}..${iso(untilMs)}`);
    const lines = [`# ${id}: no session found`];
    if (steps.length) lines.push('## Steps', ...timeline(steps, MAX_LINES - 2));
    return { text: `${lines.join('\n')}\n`, unknown };
  }

  const win = { sinceMs, untilMs };
  const runs = testRuns(mine, win);
  const waits = hookWaits(mine, win);
  const hours = timeBuckets(mine, { runs, waits, sinceMs, untilMs });
  const ranked = BUCKETS.map((b, i) => ({ b, h: hours[b], i })).filter((x) => x.h > 0).sort((a, b) => b.h - a.h || a.i - b.i);
  const evidence = bucketEvidence(labelAll(mine, { runs, waits, sinceMs, untilMs }), runs);
  const tests = testSummary(mine, { sinceMs, untilMs, budgets: c.budgets ?? DEFAULTS.budgets });
  const stalled = stalls(mine, { sinceMs, untilMs, runs, waits }).sort((a, b) => b.ms - a.ms || a.t - b.t);
  const ids = new Set(mine.map((s) => s.id));
  const guardLog = harnessHome ? readGuardLog(harnessHome, { sinceMs, untilMs, top }).lines.filter((l) => ids.has(l.session)) : [];
  const guard = refusalCounts(mine, { sinceMs, untilMs, guardLog });
  const owner = ownerTouches(mine, { sinceMs, untilMs, runs, waits });
  const spent = mine.reduce((s, x) => s + (isNum(x.usage?.usd) ? x.usage.usd : 0), 0);
  const facts = { ownerDecisions: 0 };
  const cause = (measure) => causeFor(measure, {}, facts).cause;

  const brakes = [
    ...ranked.filter((x) => x.b !== 'work').slice(0, 3)
      .map((x) => `- ${x.b} ${x.h} h: ${cause(`time.${x.b}`)} (${evidence.get(x.b) ?? 'no span'})`),
    ...stalled.slice(0, 2).map((s) => `- stall ${Math.round(s.ms / 60_000)} min: ${cause('time.stall')} (${cut(`${s.sessionId} ${iso(s.t)}`)})`),
    ...tests.budgetBreach.slice(0, 2).map((b) => `- budget: ${cause('tests.budgetBreach')} (${cut(b)})`),
  ];
  const families = Object.entries(mine.reduce((acc, s) => {
    for (const [f, v] of Object.entries(isObj(s.usage?.byFamily) ? s.usage.byFamily : {})) if (isNum(v) && v > 0) acc[f] = (acc[f] ?? 0) + v;
    return acc;
  }, {})).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));

  const age = claim === null ? 'n/a' : String(round1((now - claim) / HOUR));
  const head = [`# ${id}: ${age} h since claim, ${usd(spent)}`];
  const rest = [
    '## Where the time went',
    ...(ranked.length ? ranked.map((x) => `- ${x.b} ${x.h} h`) : ['- no time in the window']),
    '## Brakes',
    ...(brakes.length ? brakes : ['- none']),
    '## Counts',
    `- tests: full runs ${tests.fullRuns} (${tests.fullMin} min), scoped ${tests.scopedMin} min, hooks ${tests.hookMin} min, red without defect ${tests.redNoDefect}, same-tree reruns ${tests.rerunSameTree}`,
    `- guard: real ${guard.real}, habit ${guard.habit}, false alarm ${guard.falseAlarm}, self-fail ${guard.selfFail}, asks ${guard.asks}; owner: prompts ${owner.prompts}, go-aheads ${owner.goAheads}, cards ${owner.cards}, frozen ${owner.frozenMin} min`,
    '## Spend',
    `- ${usd(spent)} over ${mine.length} sessions${families.length ? `: ${families.slice(0, 4).map(([f, v]) => `${ascii(f)} ${usd(v)}`).join(', ')}` : ''}`,
  ];
  const room = MAX_LINES - head.length - rest.length - 1;
  const stepBlock = steps.length && room > 0 ? ['## Steps', ...timeline(steps, room)] : [];
  const lines = [...head, ...stepBlock, ...rest].slice(0, MAX_LINES);
  return { text: `${lines.join('\n')}\n`, unknown };
}
