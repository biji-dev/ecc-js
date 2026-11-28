// harness-bootstrap iteration review: the ZCode source. Reads ZCode's session database read-only and
// turns one repository's sessions in a time window into Session records (contract K1).
/**
 * WHY. ZCode keeps its work in one SQLite database, not in transcript files, so a review that reads only
 * transcripts never sees it. This reader opens the database read-only, picks the sessions whose working
 * directory is one of the repository's roots and whose lifetime overlaps the window, and reads only
 * those sessions' rows: the usage tables by session id, and the message and part tables through their
 * session indexes. It never writes, never throws, and a node without `node:sqlite` gets an `unread`
 * entry instead of an error.
 */
import fs from 'node:fs';
import { family, rowCost } from '../../../templates/scripts/lib/unit-cost-core.mjs';
import { rootTest } from './claude.mjs';

const MARK_RX = /^\s*(REUSED|SUMMARY|FAIL|PASS|KNOWN|SKIP|MACHINE WAIT|NOT ADMITTED|ADMISSION|WAITING for run|LEASE|COUNTED|NOT CACHED|FLAKY|flaky)\b.*$/;
const REFUSAL_RX = /BLOCKED \(([a-z0-9-]+)\):\s*([\s\S]*)/;
const DENIED_RX = /Permission for this action was denied|The user doesn't want to proceed with this tool use/;
const QUOTA_RX = /rate|quota|limit/i;
const ASK_TOOLS = new Set(['AskUserQuestion', 'ExitPlanMode']);
const SHELL_TOOL = /bash|shell|exec/i;
const MAX_MARKS = 40;
// A bound left out is open; SQLite binds a finite number only.
const FAR = Number.MAX_SAFE_INTEGER;
// Ids bound per statement, well under SQLite's variable limit.
const CHUNK = 400;

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const time = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const str = (v) => (typeof v === 'string' ? v : null);
const clip = (s, n) => (s.length > n ? s.slice(0, n) : s);

/** node:sqlite's DatabaseSync, or null on a node without it. Imported lazily: older nodes warn on load. */
async function loadSqlite() {
  try {
    return (await import('node:sqlite')).DatabaseSync;
  } catch {
    return null;
  }
}

/** Rows of `sql` (with `IN (?)` standing for the id list) over every chunk of `ids`, bound only. */
function allIn(db, sql, ids) {
  const out = [];
  for (let i = 0; i < ids.length; i += CHUNK) {
    const part = ids.slice(i, i + CHUNK);
    const stmt = db.prepare(sql.replace('IN (?)', `IN (${part.map(() => '?').join(',')})`));
    for (const row of stmt.all(...part)) out.push(row);
  }
  return out;
}

function groupBy(rows, key) {
  const map = new Map();
  for (const r of rows) {
    const k = r[key];
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(r);
  }
  return map;
}

/** Output lines matching MARK_RX, at most MAX_MARKS, each clipped to 300 chars. */
function markLines(texts) {
  const marks = [];
  for (const text of texts) {
    for (const line of text.split('\n')) {
      if (marks.length >= MAX_MARKS) return marks;
      if (MARK_RX.test(line)) marks.push(clip(line, 300));
    }
  }
  return marks;
}

function refusalOf(texts) {
  for (const text of texts) {
    const m = REFUSAL_RX.exec(text);
    if (m) return { rule: m[1], reason: clip(m[2], 300), hook: '' };
  }
  return null;
}

const initiatorOf = (text) => (text.includes('<cross-session-message') ? 'peer' : text.includes('<task-notification') ? 'task' : 'other');

/** A [start, end] span from a start, an end and a duration; null without a start. */
function span(start, end, duration) {
  const s = time(start);
  if (s === null) return null;
  const e = time(end) ?? (time(duration) !== null ? s + duration : s);
  return { start: s, end: Math.max(s, e) };
}

function usageOf(modelRows) {
  const usage = { usd: 0, byFamily: {}, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } };
  for (const m of modelRows) {
    const u = {
      input_tokens: num(m.input_tokens),
      output_tokens: num(m.output_tokens),
      cache_read_input_tokens: num(m.cache_read_input_tokens),
      cache_creation_input_tokens: num(m.cache_creation_input_tokens),
    };
    usage.tokens.input += u.input_tokens;
    usage.tokens.output += u.output_tokens;
    usage.tokens.cacheRead += u.cache_read_input_tokens;
    usage.tokens.cacheWrite += u.cache_creation_input_tokens;
    const fam = family(m.model_id);
    // A Claude model is priced; GLM and anything else runs on a subscription: 0 usd.
    const key = fam !== 'other' ? fam : /glm/i.test(String(m.model_id ?? '')) ? 'glm' : 'other';
    const cost = fam !== 'other' ? rowCost(fam, u) : 0;
    usage.byFamily[key] = (usage.byFamily[key] ?? 0) + cost;
    usage.usd += cost;
  }
  return usage;
}

function systemOf(modelRows) {
  const out = [];
  for (const m of modelRows) {
    const type = str(m.error_type) ?? '';
    const message = str(m.error_message) ?? '';
    // A run the owner cancelled is not an API error.
    if (m.status === 'cancelled' || type === 'cancelled') continue;
    if (type === '' && message === '' && m.status !== 'error') continue;
    const t = time(m.started_at);
    if (t === null) continue;
    out.push({ t, subtype: QUOTA_RX.test(`${type} ${message}`) ? 'quota' : 'api_error', ms: time(m.duration_ms) });
  }
  return out;
}

const objectOr = (v) => (v !== null && typeof v === 'object' ? v : {});

/** 'ask' for a question tool; 'permission' when an approval was asked or the result says it was denied. */
function waitKindOf(name, approval, ok, failTexts) {
  if (ASK_TOOLS.has(name)) return 'ask';
  if (approval !== null && approval !== '' && approval !== 'none') return 'permission';
  return !ok && failTexts.some((s) => DENIED_RX.test(s)) ? 'permission' : null;
}

/** A tool_usage row, with its part (by callID) for the command, the marks and a refusal. */
function toolOf(r, part) {
  const st = objectOr(part?.state);
  const input = objectOr(st.input);
  const name = str(r.tool_name) ?? str(part?.tool) ?? '';
  const ok = r.status === 'completed' && (r.exit_code === null || r.exit_code === undefined || r.exit_code === 0);
  const failTexts = [str(st.error), str(st.output), str(r.error_message)].filter((s) => s !== null);
  return {
    id: String(r.tool_call_id ?? ''),
    t: time(r.started_at) ?? time(st.time?.start) ?? 0,
    endMs: time(r.completed_at) ?? time(st.time?.end),
    name,
    cmd: SHELL_TOOL.test(name) && typeof input.command === 'string' ? clip(input.command, 2000) : null,
    bg: input.run_in_background === true || part?.metadata?.background === true,
    ok,
    marks: markLines([str(st.output), str(st.error)].filter((s) => s !== null)),
    refusal: ok ? null : refusalOf(failTexts),
    waitKind: waitKindOf(name, str(r.approval_status), ok, failTexts),
  };
}

function toolsOf(toolRows, parts) {
  return toolRows.map((r) => toolOf(r, parts.get(r.tool_call_id) ?? null));
}

/** What the owner typed (input_history), then the session's other user messages, synthetic ones left out. */
function promptsOf(history, messages, textParts) {
  const prompts = [];
  const typed = new Map();
  for (const h of history) {
    const text = String(h.text ?? '');
    prompts.push({ t: time(h.time_created) ?? 0, text: clip(text, 500), initiator: 'human' });
    typed.set(text.trim(), (typed.get(text.trim()) ?? 0) + 1);
  }
  for (const m of messages) {
    const text = (textParts.get(m.id) ?? []).join('\n');
    if (text.trim() === '') continue;
    const left = typed.get(text.trim()) ?? 0;
    if (left > 0) {
      typed.set(text.trim(), left - 1);
      continue;
    }
    prompts.push({ t: m.t, text: clip(text, 500), initiator: initiatorOf(text) });
  }
  return prompts.sort((x, y) => x.t - y.t);
}

// A torn data row makes json_extract throw for the whole statement: it is passed through to the parser
// instead, which skips it and marks the session's unread 'line'.
const MESSAGE_SQL = "SELECT id, time_created, data FROM message WHERE session_id = ? AND CASE WHEN json_valid(data) THEN json_extract(data, '$.role') = 'user' ELSE 1 END ORDER BY time_created, id";
const PART_SQL = "SELECT message_id, data FROM part WHERE session_id = ? AND CASE WHEN json_valid(data) THEN json_extract(data, '$.type') IN ('tool', 'text') ELSE 1 END ORDER BY message_id, sequence";

/** One session's user messages and tool and text parts, through the session indexes only. */
function readContent(db, id, parse) {
  const messages = [];
  for (const row of db.prepare(MESSAGE_SQL).all(id)) {
    const d = parse(row.data);
    if (d === null || d.role !== 'user' || d.synthetic === true) continue;
    messages.push({ id: row.id, t: time(row.time_created) ?? time(d.time?.created) ?? 0 });
  }
  const users = new Set(messages.map((m) => m.id));
  const tools = new Map();
  const textParts = new Map();
  for (const row of db.prepare(PART_SQL).all(id)) {
    const d = parse(row.data);
    if (d === null) continue;
    if (d.type === 'tool' && typeof d.callID === 'string') tools.set(d.callID, d);
    else if (d.type === 'text' && users.has(row.message_id) && d.synthetic !== true && typeof d.text === 'string') {
      if (!textParts.has(row.message_id)) textParts.set(row.message_id, []);
      textParts.get(row.message_id).push(d.text);
    }
  }
  return { messages, tools, textParts };
}

function buildSession(db, row, ctx) {
  const unread = new Set();
  const parse = (text) => {
    try {
      const d = JSON.parse(text);
      if (d !== null && typeof d === 'object') return d;
    } catch {
      // a torn row is skipped
    }
    unread.add('line');
    return null;
  };
  const { messages, tools: toolParts, textParts } = readContent(db, row.id, parse);
  const modelRows = ctx.model.get(row.id) ?? [];
  const turnSpans = (ctx.turns.get(row.id) ?? []).map((t) => span(t.started_at, t.completed_at, t.duration_ms)).filter(Boolean);
  const turns = (turnSpans.length ? turnSpans : modelRows.map((m) => span(m.started_at, m.completed_at, m.duration_ms)).filter(Boolean)).sort((x, y) => x.start - y.start);
  const tools = toolsOf(ctx.tools.get(row.id) ?? [], toolParts).sort((x, y) => x.t - y.t);
  const prompts = promptsOf(ctx.history.get(row.id) ?? [], messages, textParts);
  const parentId = str(row.parent_id) ?? ctx.links.get(row.id) ?? null;
  // the session query admits only rows with a time_created
  const startMs = time(row.time_created) ?? 0;
  const ends = [time(row.time_updated) ?? startMs, ...turns.map((t) => t.end), ...tools.map((t) => t.endMs ?? t.t)];
  return {
    tool: 'zcode',
    kind: parentId ? 'subagent' : 'main',
    id: row.id,
    parentId,
    cwd: str(row.directory),
    file: `zcode:${row.id}`,
    host: ctx.host,
    startMs,
    endMs: Math.max(...ends),
    usage: usageOf(modelRows),
    meters: {},
    prompts,
    tools,
    turns,
    system: systemOf(modelRows).sort((x, y) => x.t - y.t),
    peers: { in: prompts.filter((p) => p.initiator === 'peer').length, out: 0 },
    unread: [...unread],
  };
}

function readSessions(db, { roots, sinceMs, untilMs, host }) {
  const lo = Number.isFinite(sinceMs) ? sinceMs : -FAR;
  const hi = Number.isFinite(untilMs) ? untilMs : FAR;
  // a root or inside one, directly or through a symlink; a sibling that only shares the prefix is not
  const inside = rootTest(roots);
  const picked = db
    .prepare('SELECT id, parent_id, directory, time_created, time_updated FROM session WHERE COALESCE(time_updated, time_created) >= ? AND time_created < ? ORDER BY time_created, id')
    .all(lo, hi)
    .filter((r) => typeof r.id === 'string' && inside(r.directory));
  const ids = picked.map((r) => r.id);
  if (ids.length === 0) return [];
  const links = new Map(allIn(db, 'SELECT child_session_id, parent_session_id FROM session_task_link WHERE child_session_id IN (?)', ids).map((l) => [l.child_session_id, str(l.parent_session_id)]));
  const ctx = {
    host,
    links,
    model: groupBy(
      allIn(db, 'SELECT session_id, model_id, status, started_at, completed_at, duration_ms, input_tokens, output_tokens, cache_creation_input_tokens, cache_read_input_tokens, error_type, error_message FROM model_usage WHERE session_id IN (?) ORDER BY started_at', ids),
      'session_id',
    ),
    turns: groupBy(allIn(db, 'SELECT session_id, started_at, completed_at, duration_ms FROM turn_usage WHERE session_id IN (?) ORDER BY started_at', ids), 'session_id'),
    tools: groupBy(
      allIn(db, 'SELECT session_id, tool_call_id, tool_name, approval_status, status, started_at, completed_at, exit_code, error_message FROM tool_usage WHERE session_id IN (?) ORDER BY started_at', ids),
      'session_id',
    ),
    history: groupBy(allIn(db, 'SELECT session_id, text, time_created FROM input_history WHERE session_id IN (?) ORDER BY time_created', ids), 'session_id'),
  };
  return picked.map((r) => buildSession(db, r, ctx)).sort((x, y) => x.startMs - y.startMs);
}

/**
 * True when the database file is there, false when it is absent (no path, or nothing at it); throws
 * when something is there but is no file, or cannot be looked at.
 */
function dbPresent(dbFile) {
  if (typeof dbFile !== 'string' || dbFile === '') return false;
  let st;
  try {
    st = fs.statSync(dbFile);
  } catch (e) {
    if (e?.code === 'ENOENT' || e?.code === 'ENOTDIR') return false;
    throw e;
  }
  if (!st.isFile()) throw new Error('the database path is no file');
  return true;
}

/**
 * The ZCode sessions of `roots` whose [time_created, time_updated] overlaps [sinceMs, untilMs).
 * `sqlite` is node:sqlite's DatabaseSync (injectable; null simulates a node without it). Never throws.
 * The database file is looked for first: absent (ZCode not on this host) -> no sessions and no unread
 * entry; there but no sqlite -> unread 'zcode no sqlite'; there but no file, or it will not open or
 * read -> unread 'zcode io'.
 */
export async function zcodeSessions({ dbFile, roots = [], sinceMs = null, untilMs = null, host = null, sqlite } = {}) {
  try {
    if (!dbPresent(dbFile)) return { sessions: [], unread: [] };
  } catch {
    return { sessions: [], unread: ['zcode io'] };
  }
  const DatabaseSync = sqlite === undefined ? await loadSqlite() : sqlite;
  if (typeof DatabaseSync !== 'function') return { sessions: [], unread: ['zcode no sqlite'] };
  let db = null;
  try {
    db = new DatabaseSync(dbFile, { readOnly: true });
    const list = Array.isArray(roots) ? roots : [];
    return { sessions: readSessions(db, { roots: list, sinceMs, untilMs, host }), unread: [] };
  } catch {
    return { sessions: [], unread: ['zcode io'] };
  } finally {
    try {
      db?.close();
    } catch {
      // already closed
    }
  }
}
