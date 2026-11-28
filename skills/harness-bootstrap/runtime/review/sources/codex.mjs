// harness-bootstrap iteration review: Codex rollouts -> Session records (contract K1).
/**
 * Reads a repository's Codex threads (interactive sessions, `codex exec` runs and subagents) for one
 * time window from `<CODEX_HOME>/sessions/YYYY/MM/DD` and `archived_sessions`, plain `.jsonl` and
 * `.jsonl.zst` alike (the plain one when a rollout has both), and turns each rollout into a Session:
 * shell calls in both record styles (function_call + function_call_output with
 * exec_command_begin/end, and CommandExecution items),
 * the prompts, the turns, the token totals and the rate-limit meters. Codex is a subscription: usd 0.
 * Read-only: it never writes; a missing zstd, an unreadable file or a bad line is recorded in
 * `unread`, never thrown.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileLines } from '../../../templates/scripts/lib/run-sources.mjs';
import { codexMeta, isCodexOwn } from '../../../templates/scripts/lib/unit-cost-core.mjs';
import { badTime, clip, emptySession, initiatorOf, marksOf, overlaps, refusalOf, rootTest, timeOf } from './claude.mjs';

const DAY_MS = 86_400_000;
// The function calls that run a shell command, and the ones that stop the thread for the owner.
const SHELL_CALLS = new Set(['exec_command', 'shell', 'shell_command', 'container.exec', 'local_shell']);
const ASK_CALLS = new Set(['request_user_input']);
// Code mode's `exec` wraps a script whose shell runs are recorded as CommandExecution items.
const CODE_MODE = 'exec';
const SHELL_RX = /(^|\/)(ba|z|da|k)?sh$/;
const EXIT_RX = /(?:Process exited with code|Exit code:?)\s*(-?\d+)/;
// Two prompt records of one input (an event and an item) within this many ms are one prompt.
const SAME_PROMPT_MS = 5_000;
const ROLLOUT_RX = /\.jsonl(\.zst)?$/;
const NAME_TIME_RX = /^rollout-(\d{4})-(\d\d)-(\d\d)T(\d\d)-(\d\d)-(\d\d)/;
// A rate-limit window this long (minutes) or longer is the weekly one.
const WEEK_MINUTES = 10080;

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const defaultZstd = typeof zlib.zstdDecompressSync === 'function' ? zlib.zstdDecompressSync : null;

/** A buffer's lines; a line split across nothing (the whole file is here) needs no joining. */
function bufferLines(buf) {
  if (!Buffer.isBuffer(buf)) return String(buf ?? '').split('\n').filter((l) => l !== '');
  const out = [];
  let start = 0;
  let nl;
  while ((nl = buf.indexOf(10, start)) !== -1) {
    out.push(buf.toString('utf8', start, nl));
    start = nl + 1;
  }
  if (start < buf.length) out.push(buf.toString('utf8', start));
  return out;
}

/**
 * A rollout's lines: `.jsonl` read as UTF-8, `.jsonl.zst` decompressed with `zstd`. No zstd (null or
 * not a function) -> { unread: 'zst' }; a read or decompress error -> { unread: 'io' }.
 */
export function readRollout(file, { zstd = defaultZstd } = {}) {
  const zst = String(file).endsWith('.zst');
  if (zst && typeof zstd !== 'function') return { unread: 'zst' };
  try {
    return { lines: zst ? bufferLines(zstd(fs.readFileSync(file))) : [...fileLines(file)] };
  } catch {
    return { unread: 'io' };
  }
}

/** A shell command: an argv array joined, minus a leading `sh -lc` wrapper; a string as it is. */
function shellCmd(c) {
  if (typeof c === 'string') return clip(c, 2000);
  if (!Array.isArray(c) || c.length === 0) return null;
  const argv = c.map(String);
  const wrapped = argv.length >= 3 && SHELL_RX.test(argv[0]) && /^-l?c$/.test(argv[1]);
  return clip((wrapped ? argv.slice(2) : argv).join(' '), 2000);
}

/** A {secs, nanos} duration in ms, or null. */
function durationMs(d) {
  if (isObject(d) && (Number.isFinite(d.secs) || Number.isFinite(d.nanos))) return num(d.secs) * 1000 + num(d.nanos) / 1e6;
  return null;
}

/** A tool output's text: a string, a JSON string with `output`, or content parts joined. */
function outputText(o) {
  if (typeof o === 'string') {
    if (o.startsWith('{"output"')) {
      try {
        const j = JSON.parse(o);
        return { text: String(j.output ?? ''), exit: Number.isFinite(j.metadata?.exit_code) ? j.metadata.exit_code : null };
      } catch {
        // not the JSON form after all
      }
    }
    return { text: o, exit: null };
  }
  const parts = Array.isArray(o) ? o : isObject(o) ? Object.values(o) : [];
  return {
    text: parts
      .filter((x) => typeof x?.text === 'string')
      .map((x) => x.text)
      .join('\n'),
    exit: null,
  };
}

function parseArgs(a) {
  if (isObject(a)) return a;
  try {
    const j = JSON.parse(String(a ?? ''));
    return isObject(j) ? j : {};
  } catch {
    return {};
  }
}

/** The parser's working state for one rollout. */
function newState() {
  return {
    byId: new Map(), // call id or item id -> tool
    exitKnown: new Set(), // tool ids whose exit code came from the command's own record
    openTurns: [],
    rawPrompts: [],
    meta: null,
    totals: null,
    bad: false,
    start: Infinity,
    end: -Infinity,
  };
}

/** The tool for `id`, made on first sight; a shell record names it 'exec' and gives it its command. */
function upsert(s, st, id, t, { name = null, cmd = null, waitKind = null } = {}) {
  if (typeof id !== 'string' || !id) return null;
  let tool = st.byId.get(id);
  if (!tool) {
    tool = { id, t, endMs: null, name: name ?? 'tool', cmd: null, bg: false, ok: null, marks: [], refusal: null, waitKind };
    st.byId.set(id, tool);
    s.tools.push(tool);
  } else if (Number.isFinite(t) && t < tool.t) tool.t = t;
  if (name === 'exec') tool.name = 'exec';
  if (cmd !== null && tool.cmd === null) tool.cmd = cmd;
  return tool;
}

/** A command's outcome: its exit code, output and end. A failed run's output may carry a refusal. */
function settle(st, tool, { exit, text, endMs, authoritative }) {
  if (!tool) return;
  if (tool.endMs === null && Number.isFinite(endMs)) tool.endMs = endMs;
  if (st.exitKnown.has(tool.id) && !authoritative) return;
  if (Number.isFinite(exit)) tool.ok = exit === 0;
  if (text) tool.marks = marksOf(text);
  tool.refusal = tool.ok === false ? refusalOf(text) : null;
  if (authoritative && Number.isFinite(exit)) st.exitKnown.add(tool.id);
}

function onResponseItem(s, st, p, t) {
  if (p.type === 'function_call' && typeof p.name === 'string') {
    if (SHELL_CALLS.has(p.name)) {
      const a = parseArgs(p.arguments);
      upsert(s, st, p.call_id, t, { name: 'exec', cmd: shellCmd(a.cmd ?? a.command) });
    } else upsert(s, st, p.call_id, t, { name: p.name, waitKind: ASK_CALLS.has(p.name) ? 'ask' : null });
  } else if (p.type === 'local_shell_call') {
    upsert(s, st, p.call_id ?? p.id, t, { name: 'exec', cmd: shellCmd(p.action?.command) });
  } else if (p.type === 'custom_tool_call' && typeof p.name === 'string' && p.name !== CODE_MODE) {
    upsert(s, st, p.call_id, t, { name: p.name });
  } else if (p.type === 'function_call_output' || p.type === 'custom_tool_call_output') {
    const tool = st.byId.get(p.call_id);
    if (!tool) return;
    if (tool.name !== 'exec') {
      if (tool.endMs === null) tool.endMs = t;
      return;
    }
    const { text, exit } = outputText(p.output);
    const code = exit ?? (EXIT_RX.exec(text) ? Number(EXIT_RX.exec(text)[1]) : null);
    settle(st, tool, { exit: code, text, endMs: t, authoritative: false });
  }
}

/** A CommandExecution item, started or completed. */
function onCommandItem(s, st, p, t, done) {
  const item = p.item;
  const begun = Number.isFinite(p.started_at_ms) ? p.started_at_ms : null;
  const dur = durationMs(item.duration);
  const start = begun ?? (done && dur !== null ? t - dur : t);
  const tool = upsert(s, st, item.id, start, { name: 'exec', cmd: shellCmd(item.command) });
  if (!done || !tool) return;
  const end = Number.isFinite(p.completed_at_ms) ? p.completed_at_ms : t;
  const exit = Number.isFinite(item.exit_code) ? item.exit_code : item.status === 'completed' ? 0 : item.status === 'failed' ? 1 : null;
  settle(st, tool, { exit, text: typeof item.aggregated_output === 'string' ? item.aggregated_output : '', endMs: end, authoritative: true });
}

function closeTurn(st, s, p, t) {
  const i = st.openTurns.findLastIndex((o) => p.turn_id === undefined || o.id === p.turn_id || o.id === undefined);
  if (i !== -1) {
    const [o] = st.openTurns.splice(i, 1);
    s.turns.push({ start: o.start, end: t });
  } else if (Number.isFinite(p.duration_ms)) s.turns.push({ start: t - p.duration_ms, end: t });
}

/** An item event: a CommandExecution started or completed, or a completed UserMessage (a prompt). */
function onItemEvent(s, st, p, t) {
  if (!isObject(p.item)) return;
  const done = p.type === 'item_completed';
  if (p.item.type === 'CommandExecution') onCommandItem(s, st, p, t, done);
  else if (p.item.type === 'UserMessage' && done) {
    const parts = Array.isArray(p.item.content) ? p.item.content : [];
    st.rawPrompts.push({ t, text: parts.map((x) => (typeof x?.text === 'string' ? x.text : '')).join('') });
  }
}

function onExecEnd(s, st, p, t) {
  const dur = durationMs(p.duration);
  const tool = upsert(s, st, p.call_id, dur !== null ? t - dur : t, { name: 'exec', cmd: shellCmd(p.command) });
  const text = typeof p.aggregated_output === 'string' ? p.aggregated_output : [p.stdout, p.stderr].filter((x) => typeof x === 'string').join('\n');
  settle(st, tool, { exit: Number.isFinite(p.exit_code) ? p.exit_code : null, text, endMs: t, authoritative: true });
}

/**
 * A rate-limit window's meter: by its length when it states one (Codex reports the weekly window as
 * `primary` when it is the only one), else by its place (primary the 5-hour window, secondary the week).
 */
function meterName(w, fallback) {
  const minutes = w.window_minutes;
  if (Number.isFinite(minutes) && minutes >= WEEK_MINUTES) return 'codexWeek';
  if (Number.isFinite(minutes) && minutes > 0) return 'codex5h';
  return fallback;
}

/** The thread's running token totals and the latest used percent of each rate-limit window. */
function onTokenCount(s, st, p) {
  if (isObject(p.info?.total_token_usage)) st.totals = p.info.total_token_usage;
  for (const [w, fallback] of [
    [p.rate_limits?.primary, 'codex5h'],
    [p.rate_limits?.secondary, 'codexWeek'],
  ]) {
    if (isObject(w) && Number.isFinite(w.used_percent)) s.meters[meterName(w, fallback)] = w.used_percent;
  }
}

const openTurn = (s, st, p, t) => st.openTurns.push({ id: p.turn_id, start: t });
const endTurn = (s, st, p, t) => closeTurn(st, s, p, t);

// event_msg payload type -> its reader.
const EVENTS = {
  user_message: (s, st, p, t) => st.rawPrompts.push({ t, text: String(p.message ?? '') }),
  item_started: onItemEvent,
  item_completed: onItemEvent,
  exec_command_begin: (s, st, p, t) => upsert(s, st, p.call_id, t, { name: 'exec', cmd: shellCmd(p.command) }),
  exec_command_end: onExecEnd,
  task_started: openTurn,
  turn_started: openTurn,
  task_complete: endTurn,
  turn_complete: endTurn,
  turn_completed: endTurn,
  turn_aborted: endTurn,
  token_count: onTokenCount,
};

function onEvent(s, st, p, t) {
  if (typeof p.type === 'string' && Object.hasOwn(EVENTS, p.type)) EVENTS[p.type](s, st, p, t);
}

/** The Session's kind and parent from its first session_meta. */
function applyMeta(s, p) {
  const m = codexMeta(p);
  const parent = m.parent ?? (m.kind === 'sub' && m.session && m.session !== m.id ? m.session : null);
  s.id = m.id;
  s.cwd = m.cwd;
  s.parentId = m.kind === 'sub' && parent ? parent : null;
  s.kind = s.parentId ? 'subagent' : m.host ? 'main' : 'exec';
}

function finish(s, st) {
  let last = null;
  for (const p of st.rawPrompts.sort((a, b) => a.t - b.t)) {
    if (!p.text.trim() || isCodexOwn(p.text)) continue;
    if (last && last.text === p.text && p.t - last.t <= SAME_PROMPT_MS) continue;
    last = p;
    const initiator = initiatorOf(p.text, s.kind === 'main');
    s.prompts.push({ t: p.t, text: clip(p.text, 500), initiator });
    if (initiator === 'peer') s.peers.in += 1;
  }
  const u = st.totals;
  if (u) {
    const cached = num(u.cached_input_tokens);
    s.usage.tokens = { input: Math.max(0, num(u.input_tokens) - cached), output: num(u.output_tokens), cacheRead: cached, cacheWrite: 0 };
  }
  s.tools.sort((a, b) => a.t - b.t);
  s.turns.sort((a, b) => a.start - b.start);
  if (Number.isFinite(st.start)) {
    s.startMs = st.start;
    s.endMs = st.end;
  }
  if (st.bad) s.unread.push('line');
  return s;
}

/** A line that is no JSON object, or whose time (or its session_meta's) is there but no string. */
const badRecord = (d) => !isObject(d) || badTime(d.timestamp) || (d.type === 'session_meta' && isObject(d.payload) && badTime(d.payload.timestamp));

/**
 * One rollout's lines -> a Session (K1). Only the first session_meta counts (a subagent's rollout
 * repeats its parent's). A line that is not JSON, or whose timestamp is not a string, is skipped and
 * the Session's `unread` gets 'line'.
 */
export function parseCodexRollout(lines, { file = null, host = null } = {}) {
  const s = emptySession('codex', 'main', { file, host });
  s.usage.byFamily = { gpt: 0 };
  const st = newState();
  for (const line of lines ?? []) {
    if (typeof line !== 'string' || !line.trim()) continue;
    let d;
    try {
      d = JSON.parse(line);
    } catch {
      st.bad = true;
      continue;
    }
    if (badRecord(d)) {
      st.bad = true;
      continue;
    }
    const t = timeOf(d.timestamp);
    if (Number.isFinite(t)) {
      if (t < st.start) st.start = t;
      if (t > st.end) st.end = t;
    }
    const p = d.payload;
    if (!isObject(p)) continue;
    if (d.type === 'session_meta') {
      if (!st.meta) applyMeta(s, p);
      st.meta = true;
    } else if (!Number.isFinite(t)) continue;
    else if (d.type === 'response_item') onResponseItem(s, st, p, t);
    else if (d.type === 'event_msg') onEvent(s, st, p, t);
  }
  return finish(s, st);
}

/**
 * A directory's entries, sorted. Absent (or gone since it was listed) gives []; one that exists but
 * cannot be listed sets `io.failed`. Below the sessions directory a path that is no directory is
 * skipped; the sessions directory itself being a file is a failure.
 */
function listDir(d, io, top = false) {
  try {
    return fs.readdirSync(d).sort();
  } catch (e) {
    if (e?.code !== 'ENOENT' && (top || e?.code !== 'ENOTDIR')) io.failed = true;
    return [];
  }
}

/** Every day directory `<dir>/YYYY/MM/DD` whose local day starts at or before `hi`. */
function dayDirs(dir, hi, io) {
  const out = [];
  const list = (d, top = false) => listDir(d, io, top).filter((n) => /^\d+$/.test(n));
  for (const y of list(dir, true)) {
    if (new Date(Number(y), 0, 1).getTime() > hi) continue;
    for (const m of list(path.join(dir, y))) {
      if (new Date(Number(y), Number(m) - 1, 1).getTime() > hi) continue;
      for (const day of list(path.join(dir, y, m))) {
        if (new Date(Number(y), Number(m) - 1, Number(day)).getTime() <= hi) out.push(path.join(dir, y, m, day));
      }
    }
  }
  return out;
}

/** A rollout name's start time (`rollout-YYYY-MM-DDTHH-MM-SS-...`, local), or null. */
function nameTime(name) {
  const m = NAME_TIME_RX.exec(name);
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6])).getTime() : null;
}

/**
 * The rollout files to open: every rollout in a day directory up to `hi`'s day, and every archived one
 * whose name time is not after `hi`, kept when last changed at or after `sinceMs` (a rollout is
 * appended to, so its mtime is its last activity; an interactive thread started days before the
 * window may still work inside it). When both forms of one rollout exist (the same name once `.zst`
 * is dropped) only the `.jsonl` is kept, as run-sources' rolloutFiles does. A file that cannot be
 * stat'ed is kept: its read reports it.
 */
function candidates(codexDir, sinceMs, hi, io) {
  const listed = [];
  for (const d of dayDirs(codexDir, hi, io)) for (const n of listDir(d, io)) if (ROLLOUT_RX.test(n)) listed.push(path.join(d, n));
  const archive = path.join(path.dirname(codexDir), 'archived_sessions');
  for (const n of listDir(archive, io)) {
    if (!ROLLOUT_RX.test(n)) continue;
    const t = nameTime(n);
    if (t === null || t <= hi) listed.push(path.join(archive, n));
  }
  const plain = new Set(listed.filter((f) => !f.endsWith('.zst')).map((f) => path.basename(f)));
  return listed
    .filter((f) => !f.endsWith('.zst') || !plain.has(path.basename(f, '.zst')))
    .filter((f) => {
      try {
        return fs.statSync(f).mtimeMs >= sinceMs;
      } catch {
        return true;
      }
    });
}

/** A plain rollout's first-line cwd, read without the rest of the file; undefined when unknown. */
function headCwd(file) {
  try {
    for (const line of fileLines(file, 64 * 1024)) {
      const d = JSON.parse(line);
      return d?.type === 'session_meta' && typeof d.payload?.cwd === 'string' ? d.payload.cwd : undefined;
    }
  } catch {
    // the full read decides
  }
  return undefined;
}

/**
 * The repository's Codex threads whose cwd is a root or inside one (directly or through a symlink)
 * and whose [startMs, endMs] overlaps [sinceMs, untilMs), each whole. `codexDir` is
 * `<CODEX_HOME>/sessions`; its rollouts last changed at or after sinceMs and started no later than
 * untilMs's day are opened, plus those in `archived_sessions` beside it. `zstd` null simulates a node
 * without zstd. Returns { sessions, unread }: `unread` counts the files that could not be read by kind
 * (`zst <n> files`, `io <n> files`), and has `codex io` when a directory that exists cannot be listed.
 * An absent sessions directory is no entry.
 */
export function codexSessions({ codexDir, roots, sinceMs = 0, untilMs = Infinity, host = null, zstd = defaultZstd } = {}) {
  const hi = Number.isFinite(untilMs) ? untilMs : Date.now() + DAY_MS;
  const inside = rootTest(roots);
  const sessions = [];
  const missed = { zst: 0, io: 0 };
  const io = { failed: false };
  for (const file of candidates(codexDir, sinceMs, hi, io)) {
    if (!file.endsWith('.zst')) {
      const cwd = headCwd(file);
      if (cwd !== undefined && !inside(cwd)) continue;
    }
    const r = readRollout(file, { zstd });
    if (r.unread) {
      missed[r.unread] += 1;
      continue;
    }
    const s = parseCodexRollout(r.lines, { file, host });
    if (inside(s.cwd) && overlaps(s, sinceMs, untilMs)) sessions.push(s);
  }
  sessions.sort((a, b) => a.startMs - b.startMs);
  const unread = Object.entries(missed)
    .filter(([, n]) => n > 0)
    .map(([k, n]) => `${k} ${n} files`);
  if (io.failed) unread.unshift('codex io');
  return { sessions, unread };
}
