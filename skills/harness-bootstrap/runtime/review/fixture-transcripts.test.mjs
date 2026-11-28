// harness-bootstrap iteration review: test-only writers for synthetic Claude Code and Codex transcripts.
/**
 * Writes a Claude Code projects tree (`<projectsDir>/<cwd as a dir name>/<id>.jsonl` plus
 * `<id>/subagents/agent-<aid>.jsonl`) and a Codex sessions tree (`YYYY/MM/DD/rollout-<time>-<id>.jsonl`,
 * or `.jsonl.zst`), and builds their lines. Every value is synthetic: the project `shop` under a temp
 * directory, the user `dev`. No tests here: the host runtime copy drops `*.test.*` files.
 */
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const iso = (t) => new Date(t).toISOString();
const lineOf = (l) => (typeof l === 'string' ? l : JSON.stringify(l));
const jsonl = (lines) => `${lines.map(lineOf).join('\n')}\n`;

/** Claude Code's project directory name for a working directory: every non-alphanumeric character a '-'. */
export const claudeProjectDir = (cwd) => cwd.replace(/[^A-Za-z0-9]/g, '-');

/**
 * Write a Claude Code session's main transcript and its subagents' (`subagents` maps an agent id to
 * its lines); a line is an object (written as JSON) or a raw string. Returns the main file's path.
 */
export function writeClaudeSession(projectsDir, cwd, id, lines, { subagents = {} } = {}) {
  const dir = path.join(projectsDir, claudeProjectDir(cwd));
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${id}.jsonl`);
  fs.writeFileSync(file, jsonl(lines));
  const entries = Object.entries(subagents);
  if (entries.length) {
    const subDir = path.join(dir, id, 'subagents');
    fs.mkdirSync(subDir, { recursive: true });
    for (const [aid, subLines] of entries) fs.writeFileSync(path.join(subDir, `agent-${aid}.jsonl`), jsonl(subLines));
  }
  return file;
}

/** A user prompt line. `origin` is Claude Code's origin field ({ kind: 'human' } and the like), left out by default. */
export function claudePrompt(t, text, { cwd = null, origin, isSidechain = false, sessionId = 's-1' } = {}) {
  return {
    type: 'user',
    timestamp: iso(t),
    ...(cwd ? { cwd } : {}),
    sessionId,
    isSidechain,
    ...(origin === undefined ? {} : { origin }),
    message: { role: 'user', content: text },
  };
}

/** An assistant line: a model turn with its usage, optional text, tool_use blocks and API-error flag. */
export function claudeAssistant(t, { model = 'claude-opus-5-5', id = null, requestId = null, usage = null, tools = [], text = null, cwd = null, isSidechain = false, isApiErrorMessage = false } = {}) {
  const content = [];
  if (text !== null) content.push({ type: 'text', text });
  for (const tool of tools) content.push({ type: 'tool_use', id: tool.id, name: tool.name, input: tool.input ?? {} });
  return {
    type: 'assistant',
    timestamp: iso(t),
    ...(cwd ? { cwd } : {}),
    isSidechain,
    ...(requestId ? { requestId } : {}),
    ...(isApiErrorMessage ? { isApiErrorMessage: true } : {}),
    message: { id, model, role: 'assistant', content, ...(usage ? { usage } : {}) },
  };
}

/** A tool_result line for `toolUseId`; `toolUseResult` is the structured result Claude Code records beside it. */
export function claudeToolResult(t, toolUseId, text, { isError = false, toolUseResult, isSidechain = false } = {}) {
  return {
    type: 'user',
    timestamp: iso(t),
    isSidechain,
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content: text, ...(isError ? { is_error: true } : {}) }] },
    ...(toolUseResult === undefined ? {} : { toolUseResult }),
  };
}

/** A system line of `subtype` (turn_duration, compact_boundary, away_summary, stop_hook_summary, ...). */
export function claudeSystem(t, subtype, extra = {}) {
  return { type: 'system', subtype, timestamp: iso(t), isSidechain: false, ...extra };
}

/** A background task's completion notice as the user line Claude Code writes. */
export function taskNotification(t, taskId, status, { toolUseId = null, summary = 'done' } = {}) {
  const body = [
    '<task-notification>',
    `<task-id>${taskId}</task-id>`,
    ...(toolUseId ? [`<tool-use-id>${toolUseId}</tool-use-id>`] : []),
    `<status>${status}</status>`,
    `<summary>${summary}</summary>`,
    '</task-notification>',
  ].join('\n');
  return { type: 'user', timestamp: iso(t), isSidechain: false, origin: { kind: 'task-notification' }, message: { role: 'user', content: body } };
}

/**
 * Write a Codex rollout under `sessionsDir` for the day `dayIso` (YYYY-MM-DD, or a full ISO time whose
 * date and time name the file): `YYYY/MM/DD/rollout-<YYYY-MM-DDTHH-MM-SS>-<id>.jsonl`, or `.jsonl.zst`
 * compressed with zlib's zstd. Returns the file's path.
 */
export function writeCodexRollout(sessionsDir, dayIso, id, records, { zst = false } = {}) {
  const [date, time = '10:00:00'] = String(dayIso).replace(/Z$/, '').split('T');
  const [y, m, d] = date.split('-');
  const dir = path.join(sessionsDir, y, m, d);
  fs.mkdirSync(dir, { recursive: true });
  const stamp = `${date}T${time.slice(0, 8).replace(/:/g, '-')}`;
  const file = path.join(dir, `rollout-${stamp}-${id}.jsonl${zst ? '.zst' : ''}`);
  const text = jsonl(records);
  fs.writeFileSync(file, zst ? zlib.zstdCompressSync(Buffer.from(text)) : text);
  return file;
}

/** A rollout's session_meta: an interactive session by default; `originator: 'codex_exec', source: 'exec'` for a run. */
export function codexSessionMeta(t, { id, cwd, originator = 'codex_desktop', source = 'vscode', parentId = null } = {}) {
  return {
    timestamp: iso(t),
    type: 'session_meta',
    payload: { id, timestamp: iso(t), cwd, originator, source, cli_version: '0.0.0-test', ...(parentId ? { parent_thread_id: parentId } : {}) },
  };
}

/** What the owner typed, as Codex's user_message event. */
export function codexUserMessage(t, text) {
  return { timestamp: iso(t), type: 'event_msg', payload: { type: 'user_message', message: text, images: [] } };
}

/** A turn's start or end event (`task_started` / `task_complete`). */
export function codexTask(t, kind, turnId) {
  return { timestamp: iso(t), type: 'event_msg', payload: { type: kind === 'started' ? 'task_started' : 'task_complete', turn_id: turnId } };
}

/**
 * A shell call in the function-call style: the exec_command call, the exec_command_end event (left out
 * with `withEnd: false`, as older rollouts have none) and the call's output ("Process exited with code
 * N"), at `t` and `endT`.
 */
export function codexShellCall(t, callId, cmd, { exitCode = 0, output = '', endT = t + 1000, withEnd = true } = {}) {
  const end = { timestamp: iso(endT), type: 'event_msg', payload: { type: 'exec_command_end', call_id: callId, exit_code: exitCode, aggregated_output: output, duration: { secs: Math.floor((endT - t) / 1000), nanos: 0 } } };
  return [
    { timestamp: iso(t), type: 'response_item', payload: { type: 'function_call', name: 'exec_command', call_id: callId, arguments: JSON.stringify({ cmd, workdir: '.' }) } },
    ...(withEnd ? [end] : []),
    {
      timestamp: iso(endT),
      type: 'response_item',
      payload: { type: 'function_call_output', call_id: callId, output: `Chunk ID: c1\nWall time: 1.0 seconds\nProcess exited with code ${exitCode}\nOutput:\n${output}` },
    },
  ];
}

/** A shell call in the item style: CommandExecution started and completed, `zsh -lc <cmd>` in `cwd`. */
export function codexCommandItem(t, itemId, cmd, { exitCode = 0, output = '', endT = t + 1000, cwd = '/tmp' } = {}) {
  const item = { type: 'CommandExecution', id: itemId, command: ['/bin/zsh', '-lc', cmd], cwd: `file://${cwd}`, source: 'unified_exec_startup' };
  return [
    { timestamp: iso(t), type: 'event_msg', payload: { type: 'item_started', item: { ...item, status: 'in_progress' }, started_at_ms: t } },
    {
      timestamp: iso(endT),
      type: 'event_msg',
      payload: {
        type: 'item_completed',
        item: { ...item, status: exitCode === 0 ? 'completed' : 'failed', exit_code: exitCode, aggregated_output: output, duration: { secs: Math.floor((endT - t) / 1000), nanos: 0 } },
        started_at_ms: t,
        completed_at_ms: endT,
      },
    },
  ];
}

/**
 * A token_count with the thread's running totals and its rate-limit windows: primary 5 h and secondary
 * weekly by default; `primaryMinutes` sets the primary window's length (Codex reports a lone weekly
 * window as primary, with secondary null).
 */
export function codexTokenCount(t, { input = 0, cached = 0, output = 0, primary = null, secondary = null, primaryMinutes = 300 } = {}) {
  const win = (used, minutes) => (used === null ? null : { used_percent: used, window_minutes: minutes, resets_at: Math.floor(t / 1000) + 3600 });
  return {
    timestamp: iso(t),
    type: 'event_msg',
    payload: {
      type: 'token_count',
      info: { total_token_usage: { input_tokens: input, cached_input_tokens: cached, output_tokens: output, total_tokens: input + output } },
      rate_limits: { primary: win(primary, primaryMinutes), secondary: win(secondary, 10080) },
    },
  };
}
