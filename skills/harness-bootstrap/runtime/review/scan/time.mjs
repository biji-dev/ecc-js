// Where each main session's wall time went: every millisecond of a main session in the window gets
// the first bucket whose span covers it (tests, host, hooks, quota, permission, owner, work), and the
// idle gaps between turns go by who ended them (the owner, a peer or a task notice, or nobody).
// Pure: Session records (contract K1) and the test runs and git hook waits of the tests scanner in.

export const BUCKETS = ['work', 'owner', 'host', 'tests', 'hooks', 'quota', 'permission', 'silent', 'parked'];

// Priority order of the candidate spans (index = priority, 0 highest) and the bucket each labels.
const PRIORITY = ['tests', 'host', 'hooks', 'quota', 'permission', 'owner', 'work', 'owner', 'parked', 'silent'];
const P = { tests: 0, host: 1, hooks: 2, quota: 3, permission: 4, ask: 5, work: 6, idleOwner: 7, idleParked: 8, idleSilent: 9 };
const IDLE = { human: P.idleOwner, peer: P.idleParked, task: P.idleParked };
const QUOTA_MAX_MS = 6 * 3600e3;
const PROMPT_SLACK_MS = 1000;
const MACHINE_WAIT = /MACHINE WAIT\s+(\S+)\s+(?:→|->)\s+(\S+)/;

const lower = (v) => (Number.isFinite(v) ? v : -Infinity);
const upper = (v) => (Number.isFinite(v) ? v : Infinity);

/** The session's turns, sorted and merged where they overlap or touch. */
function mergedTurns(session) {
  const turns = (session.turns ?? [])
    .filter((x) => Number.isFinite(x?.start) && Number.isFinite(x?.end) && x.end >= x.start)
    .map((x) => [x.start, x.end])
    .sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const [a, b] of turns) {
    const last = out[out.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

/** The initiator of the prompt that starts a turn at `start` after a gap from `from`, else null. */
function startedBy(prompts, from, start) {
  // prompts are in time order: the latest one in [from, start + slack]
  let lo = 0;
  let hi = prompts.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (prompts[mid].t <= start + PROMPT_SLACK_MS) lo = mid + 1;
    else hi = mid;
  }
  const p = prompts[lo - 1];
  return p && p.t >= from ? p.initiator ?? 'other' : null;
}

/**
 * The gaps between one turn's end and the next turn's start, clipped to the window, each with the
 * initiator of the prompt that started the next turn (null: none). After the last turn: no gap.
 */
export function idleGaps(session, { sinceMs, untilMs } = {}) {
  const lo = Math.max(lower(session?.startMs), lower(sinceMs));
  const hi = Math.min(upper(session?.endMs), upper(untilMs));
  const turns = mergedTurns(session ?? {});
  const prompts = (session?.prompts ?? []).filter((p) => Number.isFinite(p?.t)).slice().sort((a, b) => a.t - b.t);
  const out = [];
  for (let i = 1; i < turns.length; i++) {
    const from = turns[i - 1][1];
    const to = turns[i][0];
    const start = Math.max(from, lo);
    const end = Math.min(to, hi);
    if (end <= start) continue;
    out.push({ start, end, endedBy: startedBy(prompts, from, to) });
  }
  return out;
}

/** The candidate spans of a main session: [start, end, priority]. */
function candidates(session, { runs, waits, childIds, sinceMs, untilMs }) {
  const spans = [];
  const push = (a, b, pri) => {
    if (Number.isFinite(a) && Number.isFinite(b) && b > a) spans.push([a, b, pri]);
  };
  const own = new Set([session.id, ...(childIds ?? [])]);
  for (const r of runs ?? []) {
    if (!own.has(r?.sessionId)) continue;
    push(r.t, Number.isFinite(r.endMs) ? r.endMs : r.t + r.ms, P.tests);
  }
  const tools = session.tools ?? [];
  for (const tool of tools) {
    for (const mark of tool?.marks ?? []) {
      const m = MACHINE_WAIT.exec(mark);
      if (m) push(Date.parse(m[1]), Date.parse(m[2]), P.host);
    }
    if (tool?.waitKind === 'permission') push(tool.t, tool.endMs, P.permission);
    else if (tool?.waitKind === 'ask') push(tool.t, tool.endMs, P.ask);
  }
  for (const w of waits ?? []) if (w?.sessionId === session.id) push(w.t, w.t + w.ms, P.hooks);
  const turns = mergedTurns(session);
  const wakes = [...turns.map((x) => x[0]), ...(session.prompts ?? []).map((p) => p?.t)].filter(Number.isFinite).sort((a, b) => a - b);
  for (const e of session.system ?? []) {
    if (e?.subtype === 'stop_hook' && Number.isFinite(e.ms)) push(e.t - e.ms, e.t, P.hooks);
    if (e?.subtype !== 'quota' || !Number.isFinite(e.t)) continue;
    const next = wakes.find((x) => x > e.t);
    push(e.t, Math.min(next ?? Infinity, e.t + QUOTA_MAX_MS), P.quota);
  }
  for (const [a, b] of turns) push(a, b, P.work);
  for (const g of idleGaps(session, { sinceMs, untilMs })) push(g.start, g.end, IDLE[g.endedBy] ?? P.idleSilent);
  return spans;
}

/**
 * A main session's wall time in the window as disjoint, ordered spans `{ start, end, bucket }`, each
 * millisecond in the first bucket whose candidate span covers it; a subagent or exec session: [].
 * `childIds` (optional) are the session's subagents and children, whose runs count as its tests.
 */
export function labelSession(session, { runs = [], waits = [], sinceMs, untilMs, childIds = [] } = {}) {
  if (!session || session.kind !== 'main') return [];
  const lo = Math.max(lower(session.startMs), lower(sinceMs));
  const hi = Math.min(upper(session.endMs), upper(untilMs));
  if (!(hi > lo)) return [];
  const events = [];
  for (const [a, b, pri] of candidates(session, { runs, waits, childIds, sinceMs, untilMs })) {
    const s = Math.max(a, lo);
    const e = Math.min(b, hi);
    if (e <= s) continue;
    events.push([s, 1, pri], [e, -1, pri]);
  }
  events.sort((x, y) => x[0] - y[0]);
  const open = new Array(PRIORITY.length).fill(0);
  const out = [];
  for (let i = 0; i < events.length; ) {
    const t = events[i][0];
    while (i < events.length && events[i][0] === t) {
      open[events[i][2]] += events[i][1];
      i++;
    }
    if (i >= events.length) break;
    const next = events[i][0];
    const pri = open.findIndex((n) => n > 0);
    if (pri === -1) continue;
    const bucket = PRIORITY[pri];
    const last = out[out.length - 1];
    if (last && last.bucket === bucket && last.end === t) last.end = next;
    else out.push({ start: t, end: next, bucket });
  }
  return out;
}

/** Each session id -> the ids of its subagents and children, at any depth. */
export function childMap(sessions) {
  const kids = new Map();
  for (const s of sessions ?? []) {
    if (!s?.parentId) continue;
    if (!kids.has(s.parentId)) kids.set(s.parentId, []);
    kids.get(s.parentId).push(s.id);
  }
  const all = new Map();
  const walk = (id, seen) => {
    for (const k of kids.get(id) ?? []) {
      if (seen.has(k)) continue;
      seen.add(k);
      walk(k, seen);
    }
    return seen;
  };
  for (const s of sessions ?? []) if (s?.kind === 'main') all.set(s.id, [...walk(s.id, new Set())]);
  return all;
}

/** Every main session labelled, its children's runs among its tests: [{ session, spans }]. */
export function labelAll(sessions, { runs = [], waits = [], sinceMs, untilMs } = {}) {
  const kids = childMap(sessions);
  return (sessions ?? [])
    .filter((s) => s?.kind === 'main')
    .map((s) => ({ session: s, spans: labelSession(s, { runs, waits, sinceMs, untilMs, childIds: kids.get(s.id) ?? [] }) }));
}

/** Hours per bucket over every main session in the window, to 0.1. */
export function timeBuckets(sessions, { runs = [], waits = [], sinceMs, untilMs } = {}) {
  const ms = Object.fromEntries(BUCKETS.map((b) => [b, 0]));
  for (const { spans } of labelAll(sessions, { runs, waits, sinceMs, untilMs })) for (const x of spans) ms[x.bucket] += x.end - x.start;
  return Object.fromEntries(BUCKETS.map((b) => [b, Math.round(ms[b] / 360000) / 10]));
}

/** The silent spans of at least `minMs`: a session that stopped with nobody to wake it. */
export function stalls(sessions, { sinceMs, untilMs, minMs = 20 * 60000, runs = [], waits = [] } = {}) {
  const out = [];
  for (const { session, spans } of labelAll(sessions, { runs, waits, sinceMs, untilMs })) {
    for (const x of spans) if (x.bucket === 'silent' && x.end - x.start >= minMs) out.push({ sessionId: session.id, t: x.start, ms: x.end - x.start });
  }
  return out.sort((a, b) => a.t - b.t);
}
