// harness-bootstrap iteration review: Claude Code transcripts -> Session records (contract K1).
/**
 * Reads a repository's Claude Code sessions, main threads and their subagents, for one time window
 * and turns each transcript into a Session: usage priced by unit-cost-core, the prompts and who sent
 * them, every tool call with its time, outcome, marks and hook refusal, the working intervals, the
 * system events (compactions, away summaries, stop hooks, quota and API errors) and the peer counts.
 * Read-only: it lists and reads files and never writes; a bad line or an unreadable file is recorded
 * in `unread`, never thrown.
 */
import fs from 'node:fs';
import path from 'node:path';
import { firstCwd, projectSessions, transcriptFiles } from '../../../templates/scripts/lib/run-sources.mjs';
import { dedupeRows, isOwnerPrompt, parseTranscript } from '../../../templates/scripts/lib/unit-cost-core.mjs';

// Contract K1: output lines worth keeping from a tool's result, a hook's refusal, and the hook's name.
export const MARK_RX = /^\s*(REUSED|SUMMARY|FAIL|PASS|KNOWN|SKIP|MACHINE WAIT|NOT ADMITTED|ADMISSION|WAITING for run|LEASE|COUNTED|NOT CACHED|FLAKY|flaky)\b.*$/;
export const REFUSAL_RX = /BLOCKED \(([a-z0-9-]+)\):\s*([\s\S]*)/;
export const HOOK_RX = /^(PreToolUse|PermissionRequest):(\w+) hook error:\s*\[([^\]]*)\]/;

const DAY_MS = 86_400_000;
const MAX_MARKS = 40;
const ASK_TOOLS = new Set(['AskUserQuestion', 'ExitPlanMode']);
const DENIED_RX = /Permission for this action was denied|The user doesn['’]t want to proceed with this tool use/;
const QUOTA_RX = /usage limit|rate limit|limit reached/i;
// A background start's result names the id its completion notice will carry.
const BG_ID_RX = [/running in background with ID: ?([A-Za-z0-9_-]+)/, /moved to the background \(ID: ?([A-Za-z0-9_-]+)/, /agentId: ?([A-Za-z0-9_-]+)/];
const MOVED_BG_RX = /moved to the background/;
const NOTICE_RX = /<task-notification>([\s\S]*?)(?:<\/task-notification>|$)/g;

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** `s` cut to `n` characters. */
export const clip = (s, n) => {
  const t = String(s ?? '');
  return t.length > n ? t.slice(0, n) : t;
};

/** A Session with nothing read yet (K1). */
export function emptySession(tool, kind, { id = null, file = null, host = null, parentId = null } = {}) {
  return {
    tool,
    kind,
    id,
    parentId,
    cwd: null,
    file,
    host,
    startMs: 0,
    endMs: 0,
    usage: { usd: 0, byFamily: {}, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } },
    meters: {},
    prompts: [],
    tools: [],
    turns: [],
    system: [],
    peers: { in: 0, out: 0 },
    unread: [],
  };
}

/** The lines of a tool's output that match MARK_RX, at most 40, each cut to 300 characters. */
export function marksOf(text) {
  const out = [];
  if (!text) return out;
  for (const line of String(text).split(/\r?\n/)) {
    if (!MARK_RX.test(line)) continue;
    out.push(clip(line, 300));
    if (out.length >= MAX_MARKS) break;
  }
  return out;
}

/**
 * A hook's refusal in a failed tool's output, or null. With `hookFirst` (Claude Code) the text must
 * start with a PreToolUse or PermissionRequest hook error, whose command is `hook`; otherwise `hook` is ''.
 */
export function refusalOf(text, { hookFirst = false } = {}) {
  const t = String(text ?? '');
  let hook = '';
  if (hookFirst) {
    const h = HOOK_RX.exec(t);
    if (!h) return null;
    hook = clip(h[3], 120);
  }
  const m = REFUSAL_RX.exec(t);
  return m ? { rule: m[1], reason: clip(m[2], 300), hook } : null;
}

/** Who sent a prompt: a peer session, a background task's notice, the owner, or something else. */
export function initiatorOf(text, owner, originKind = null) {
  if (text.includes('<cross-session-message') || originKind === 'peer') return 'peer';
  if (text.includes('<task-notification') || originKind === 'task-notification') return 'task';
  return owner ? 'human' : 'other';
}

/** True when a Session's [startMs, endMs] overlaps [sinceMs, untilMs). */
export const overlaps = (s, sinceMs, untilMs) => s.startMs > 0 && s.startMs < untilMs && s.endMs >= sinceMs;

/** A record's time: a string parsed, anything else NaN (Date.parse on an object can throw). */
export const timeOf = (v) => (typeof v === 'string' ? Date.parse(v) : NaN);

/** True when a record carries a timestamp that is not a string: the line is bad. */
export const badTime = (v) => v !== undefined && typeof v !== 'string';

/** `d` is `r` or inside it, path segment by path segment: `/x/shop2` is not inside `/x/shop`. */
const within = (d, r, sep) => d === r || d.startsWith(r.endsWith(sep) ? r : `${r}${sep}`);

/**
 * A test for a working directory inside one of `roots` (the repository's top and worktree paths).
 * Lexical first; when that fails, the directory's real path against each root's real path, so a
 * session that ran in a symlinked path to a root still belongs to it. Real paths are cached for the
 * test's life; a real path that cannot be had (the path is gone) matches nothing.
 */
export function rootTest(roots) {
  const list = (Array.isArray(roots) ? roots : []).filter((r) => typeof r === 'string' && r !== '').map((r) => (r === '/' ? '/' : r.replace(/\/+$/, '')));
  const cache = new Map();
  const real = (p) => {
    if (!cache.has(p)) {
      let v = null;
      try {
        v = fs.realpathSync(p);
      } catch {
        // gone, or never there: no match
      }
      cache.set(p, v);
    }
    return cache.get(p);
  };
  let realRoots = null;
  return (dir) => {
    if (typeof dir !== 'string' || dir === '') return false;
    if (list.some((r) => within(dir, r, '/'))) return true;
    realRoots ??= list.map(real).filter((r) => r !== null);
    if (realRoots.length === 0) return false;
    const d = real(dir);
    return d !== null && realRoots.some((r) => within(d, r, path.sep));
  };
}

const byTime = (a, b) => a.t - b.t;

/** The text of a message's content: the string, or its text parts joined. */
function contentText(c) {
  if (typeof c === 'string') return c;
  if (!Array.isArray(c)) return '';
  return c
    .filter((x) => x?.type === 'text')
    .map((x) => String(x.text ?? ''))
    .join('\n');
}

/** The text of a tool_result: its string content, or its text parts joined. */
function resultText(r) {
  if (typeof r.content === 'string') return r.content;
  if (!Array.isArray(r.content)) return '';
  return r.content
    .filter((x) => x?.type === 'text')
    .map((x) => String(x.text ?? ''))
    .join('\n');
}

/** The id a background start's result announces, from its text or its toolUseResult. */
function announcedId(text, tur) {
  if (isObject(tur)) {
    if (typeof tur.backgroundTaskId === 'string' && tur.backgroundTaskId) return tur.backgroundTaskId;
    if (typeof tur.agentId === 'string' && tur.agentId && tur.isAsync === true) return tur.agentId;
  }
  for (const rx of BG_ID_RX) {
    const m = rx.exec(text);
    if (m) return m[1];
  }
  return null;
}

/** The parser's working state for one transcript. */
function newState(kind) {
  return {
    sub: kind === 'subagent',
    rows: [],
    byId: new Map(), // tool_use id -> tool
    waiting: new Map(), // announced background id, or `tool:<tool_use id>` -> tool
    assistantTimes: [],
    durationTurns: [],
    bad: false,
    start: Infinity,
    end: -Infinity,
  };
}

function onAssistant(s, st, d, t, line) {
  if (line.includes('"usage"')) for (const r of parseTranscript(line)) st.rows.push(r);
  st.assistantTimes.push(t);
  const content = Array.isArray(d.message?.content) ? d.message.content : [];
  if (d.isApiErrorMessage) {
    s.system.push({ t, subtype: QUOTA_RX.test(contentText(d.message?.content)) ? 'quota' : 'api_error', ms: null });
  }
  for (const c of content) {
    if (c?.type !== 'tool_use' || typeof c.id !== 'string' || st.byId.has(c.id)) continue;
    const input = isObject(c.input) ? c.input : {};
    const name = String(c.name ?? '');
    const tool = {
      id: c.id,
      t,
      endMs: null,
      name,
      cmd: /^bash$/i.test(name) && typeof input.command === 'string' ? clip(input.command, 2000) : null,
      bg: input.run_in_background === true,
      ok: null,
      marks: [],
      refusal: null,
      waitKind: ASK_TOOLS.has(name) ? 'ask' : null,
    };
    st.byId.set(c.id, tool);
    s.tools.push(tool);
    if (name === 'SendMessage') s.peers.out += 1;
  }
}

/** A tool's result closes it, or for a background start, leaves it waiting for its completion notice. */
function onResult(st, r, d, t) {
  const tool = st.byId.get(r.tool_use_id);
  if (!tool || tool.ok !== null) return;
  const text = resultText(r);
  const isError = r.is_error === true;
  const tur = d.toolUseResult;
  tool.ok = !isError && !(/^bash$/i.test(tool.name) && isObject(tur) && tur.interrupted === true);
  tool.marks = marksOf(text);
  tool.refusal = isError ? refusalOf(text, { hookFirst: true }) : null;
  if (tool.waitKind === null && DENIED_RX.test(text)) tool.waitKind = 'permission';
  if (!isError && MOVED_BG_RX.test(text)) tool.bg = true;
  if (tool.bg && !isError) {
    const id = announcedId(text, tur);
    if (id) st.waiting.set(id, tool);
    st.waiting.set(`tool:${tool.id}`, tool);
  } else tool.endMs = t;
}

/** Each `<task-notification>` in a text ends the background tool it names. */
function onNotices(st, text, t) {
  if (!text.includes('<task-notification>')) return;
  for (const m of text.matchAll(NOTICE_RX)) {
    const body = m[1];
    const taskId = /<task-id>([^<]*)<\/task-id>/.exec(body)?.[1]?.trim();
    const toolUseId = /<tool-use-id>([^<]*)<\/tool-use-id>/.exec(body)?.[1]?.trim();
    const tool = (taskId && st.waiting.get(taskId)) || (toolUseId && st.waiting.get(`tool:${toolUseId}`));
    if (!tool || tool.endMs !== null) continue;
    tool.endMs = t;
    if (/<status>\s*failed\s*<\/status>/.test(body)) tool.ok = false;
  }
}

function onUser(s, st, d, t) {
  const content = d.message?.content;
  const results = Array.isArray(content) ? content.filter((c) => c?.type === 'tool_result') : [];
  if (results.length) {
    for (const r of results) onResult(st, r, d, t);
    return;
  }
  const text = contentText(content);
  onNotices(st, text, t);
  if (d.isCompactSummary || !text.trim()) return;
  const originKind = isObject(d.origin) ? d.origin.kind : d.origin;
  const marked = text.includes('<cross-session-message') || text.includes('<task-notification');
  if (d.isMeta && !marked && originKind !== 'peer') return;
  const initiator = initiatorOf(text, isOwnerPrompt(d), originKind ?? null);
  s.prompts.push({ t, text: clip(text, 500), initiator });
  if (initiator === 'peer') s.peers.in += 1;
}

function onSystem(s, st, d, t) {
  if (d.subtype === 'turn_duration') {
    if (Number.isFinite(d.durationMs)) st.durationTurns.push({ start: t - d.durationMs, end: t });
  } else if (d.subtype === 'compact_boundary') {
    const ms = d.compactMetadata?.durationMs;
    s.system.push({ t, subtype: 'compact', ms: Number.isFinite(ms) ? ms : null });
  } else if (d.subtype === 'away_summary') {
    s.system.push({ t, subtype: 'away', ms: null });
  } else if (d.subtype === 'stop_hook_summary') {
    const infos = Array.isArray(d.hookInfos) ? d.hookInfos : [];
    s.system.push({ t, subtype: 'stop_hook', ms: infos.reduce((a, h) => a + num(h?.durationMs), 0) });
  }
}

/** Turns from each prompt to the last assistant line before the next prompt (no turn_duration lines). */
function promptTurns(prompts, assistantTimes) {
  const times = [...assistantTimes].sort((a, b) => a - b);
  const turns = [];
  let k = 0;
  for (let i = 0; i < prompts.length; i++) {
    const from = prompts[i].t;
    const next = i + 1 < prompts.length ? prompts[i + 1].t : Infinity;
    while (k < times.length && times[k] < from) k += 1;
    let last = null;
    while (k < times.length && times[k] < next) last = times[k++];
    if (last !== null) turns.push({ start: from, end: last });
  }
  return turns;
}

function finish(s, st) {
  for (const r of dedupeRows(st.rows)) {
    s.usage.usd += r.cost;
    s.usage.byFamily[r.family] = (s.usage.byFamily[r.family] ?? 0) + r.cost;
    s.usage.tokens.input += r.input;
    s.usage.tokens.output += r.output;
    s.usage.tokens.cacheRead += r.cacheRead;
    s.usage.tokens.cacheWrite += r.cacheWrite;
  }
  s.prompts.sort(byTime);
  s.tools.sort(byTime);
  s.system.sort(byTime);
  s.turns = (st.durationTurns.length ? st.durationTurns : promptTurns(s.prompts, st.assistantTimes)).sort((a, b) => a.start - b.start);
  if (Number.isFinite(st.start)) {
    s.startMs = st.start;
    s.endMs = st.end;
  }
  if (st.bad) s.unread.push('line');
  return s;
}

/**
 * One transcript's text -> a Session (K1). A main transcript skips its sidechain lines; a subagent's
 * transcript is all sidechain and reads every line. A line that is not JSON is skipped and the
 * Session's `unread` gets 'line' once.
 *
 * `seen` (uuid -> file) is shared across the files of one read: a forked or resumed transcript
 * copies the earlier one's lines, uuids included, so a line whose uuid another file already took is
 * skipped whole, and every line this file takes is recorded under `file`. Lines without a uuid are
 * always read. Without `seen` nothing is skipped.
 */
export function parseClaudeTranscript(text, { id, file = null, host = null, parentId = null, kind = 'main', seen = new Map() } = {}) {
  const s = emptySession('claude', kind, { id: id ?? null, file, host, parentId });
  const st = newState(kind);
  st.seen = seen;
  st.file = file;
  for (const line of String(text ?? '').split('\n')) if (line.trim()) readLine(s, st, line);
  return finish(s, st);
}

/** True when another file already took this line's uuid; otherwise the uuid is recorded as this file's. */
function takenElsewhere(st, d) {
  if (typeof d.uuid !== 'string' || !d.uuid) return false;
  if (st.seen.has(d.uuid) && st.seen.get(d.uuid) !== st.file) return true;
  st.seen.set(d.uuid, st.file);
  return false;
}

/** One transcript line into the Session; a line that is not a JSON object marks the Session. */
function readLine(s, st, line) {
  let d;
  try {
    d = JSON.parse(line);
  } catch {
    st.bad = true;
    return;
  }
  if (!isObject(d) || badTime(d.timestamp)) {
    st.bad = true;
    return;
  }
  if (!st.sub && d.isSidechain) return;
  if (takenElsewhere(st, d)) return;
  if (s.cwd === null && typeof d.cwd === 'string' && d.cwd) s.cwd = d.cwd;
  const t = timeOf(d.timestamp);
  if (!Number.isFinite(t)) return;
  if (t < st.start) st.start = t;
  if (t > st.end) st.end = t;
  if (d.type === 'assistant') onAssistant(s, st, d, t, line);
  else if (d.type === 'user') onUser(s, st, d, t);
  else if (d.type === 'system') onSystem(s, st, d, t);
  else if (d.type === 'attachment' && typeof d.attachment?.prompt === 'string') onNotices(st, d.attachment.prompt, t);
}

/** A subagent's id from its file name: `agent-<id>.jsonl` -> `<id>`. */
const agentIdOf = (file) => path.basename(file, '.jsonl').replace(/^agent-/, '');

/**
 * The sessions to read, as projectSessions gives them ([{ id, files }]), plus those whose cwd reaches a
 * root only through a symlink: their project directory is named after the link, so projectSessions'
 * name and lexical cwd tests pass them by. Only main files changed since `sinceMs` are looked at for
 * that. An absent projects directory gives []; one that exists but cannot be listed throws, and so does
 * a project directory or main file that exists but cannot be read (it may hold such a session).
 */
function findSessions(projectsDir, roots, sinceMs) {
  let dirs;
  try {
    dirs = fs.readdirSync(projectsDir, { withFileTypes: true }).filter((d) => d.isDirectory());
  } catch (e) {
    if (e?.code === 'ENOENT') return [];
    throw e;
  }
  const found = projectSessions(projectsDir, roots, sinceMs - 2 * DAY_MS);
  const taken = new Set(found.flatMap(({ files }) => files.map((f) => f.file)));
  const inside = rootTest(roots);
  for (const d of dirs) {
    const dir = path.join(projectsDir, d.name);
    let names = [];
    try {
      names = fs.readdirSync(dir).filter((n) => n.endsWith('.jsonl')).sort();
    } catch (e) {
      if (e?.code !== 'ENOENT') throw e; // ENOENT: gone since it was listed
    }
    for (const name of names) {
      const file = path.join(dir, name);
      if (taken.has(file)) continue;
      try {
        if (fs.statSync(file).mtimeMs < sinceMs) continue;
      } catch (e) {
        if (e?.code !== 'ENOENT') throw e;
        continue; // gone since it was listed
      }
      if (!inside(firstCwd(file))) continue;
      const id = name.slice(0, -'.jsonl'.length);
      found.push({ id, files: transcriptFiles(dir, id) });
    }
  }
  return found;
}

/**
 * The repository's Claude Code sessions (main threads and subagents) whose [startMs, endMs] overlaps
 * [sinceMs, untilMs), each whole. `roots` are the repository's top and worktree paths; a session whose
 * cwd is a symlinked path to one counts too. A file last changed before `sinceMs` is not read.
 * Returns { sessions, unread }: `unread` names what could not be read (`io <n> files`, or `claude io`
 * when the projects directory exists but cannot be listed). An absent projects directory is no entry.
 */
export function claudeSessions({ projectsDir, roots, sinceMs = 0, untilMs = Infinity, host = null } = {}) {
  const sessions = [];
  let found;
  try {
    found = findSessions(projectsDir, roots ?? [], sinceMs);
  } catch {
    return { sessions, unread: ['claude io'] };
  }
  // Mains before subagents, each in projectSessions' order, with one `seen` across all of them: a
  // line a forked or resumed transcript copied counts once, in the first file that holds it.
  const all = found.flatMap(({ id, files }) => files.map((f) => ({ id, ...f })));
  const ordered = [...all.filter((f) => f.ctx?.kind !== 'sub'), ...all.filter((f) => f.ctx?.kind === 'sub')];
  const seen = new Map();
  let io = 0;
  for (const { id, file, ctx } of ordered) {
    let text;
    try {
      if (fs.statSync(file).mtimeMs < sinceMs) continue;
      text = fs.readFileSync(file, 'utf8');
    } catch {
      io += 1;
      continue;
    }
    const s =
      ctx?.kind === 'sub'
        ? parseClaudeTranscript(text, { id: agentIdOf(file), file, host, parentId: id, kind: 'subagent', seen })
        : parseClaudeTranscript(text, { id, file, host, seen });
    if (overlaps(s, sinceMs, untilMs)) sessions.push(s);
  }
  sessions.sort((a, b) => a.startMs - b.startMs);
  return { sessions, unread: io ? [`io ${io} files`] : [] };
}
