// Test helper (no tests here): writes a small synthetic ZCode database with only the tables and columns
// the review's ZCode reader reads, same names and types as ZCode's own. Synthetic values only.

const TABLES = {
  session: 'id TEXT PRIMARY KEY, project_id TEXT, parent_id TEXT, slug TEXT, directory TEXT, path TEXT, title TEXT, version TEXT, time_created INTEGER, time_updated INTEGER, time_archived INTEGER, task_type TEXT',
  message: 'id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT, sequence INTEGER',
  part: 'id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, data TEXT, sequence INTEGER',
  input_history: 'id TEXT PRIMARY KEY, project_id TEXT, session_id TEXT, text TEXT, kind TEXT, time_created INTEGER, attachments TEXT',
  session_task_link: 'parent_session_id TEXT, child_session_id TEXT UNIQUE, role TEXT, depth INTEGER, agent_type TEXT, model TEXT, status TEXT, time_created INTEGER, time_updated INTEGER',
  model_usage:
    'session_id TEXT, turn_id TEXT, query_source TEXT, provider_id TEXT, model_id TEXT, agent TEXT, mode TEXT, status TEXT, started_at INTEGER, first_token_at INTEGER, completed_at INTEGER, duration_ms INTEGER, input_tokens INTEGER, output_tokens INTEGER, reasoning_tokens INTEGER, cache_creation_input_tokens INTEGER, cache_read_input_tokens INTEGER, retry_count INTEGER, error_type TEXT, error_code TEXT, error_message TEXT',
  turn_usage: 'session_id TEXT, turn_id TEXT, user_message_id TEXT, status TEXT, started_at INTEGER, completed_at INTEGER, duration_ms INTEGER, tool_call_count INTEGER, tool_error_count INTEGER, error_type TEXT',
  tool_usage:
    'session_id TEXT, turn_id TEXT, tool_call_id TEXT, tool_name TEXT, read_only INTEGER, destructive INTEGER, approval_status TEXT, status TEXT, started_at INTEGER, completed_at INTEGER, duration_ms INTEGER, exit_code INTEGER, output_bytes INTEGER, error_type TEXT, error_code TEXT, error_message TEXT',
};

const INDEXES = [
  'CREATE INDEX session_parent_idx ON session (parent_id)',
  'CREATE INDEX message_session_time_created_id_idx ON message (session_id, time_created, id)',
  'CREATE INDEX part_session_idx ON part (session_id)',
  'CREATE INDEX input_history_time_idx ON input_history (time_created, id)',
  'CREATE INDEX model_usage_session_turn_idx ON model_usage (session_id, turn_id)',
  'CREATE INDEX tool_usage_session_tool_call_idx ON tool_usage (session_id, tool_call_id)',
];

const columnsOf = (table) => TABLES[table].split(',').map((c) => c.trim().split(' ')[0]);

const cell = (v) => {
  if (v === undefined) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v !== null && typeof v === 'object') return JSON.stringify(v);
  return v;
};

/**
 * Creates `file` with the reader's tables and inserts the rows: `sessions` into `session`, and every
 * other key, named after its table (message, part, input_history, session_task_link, model_usage,
 * turn_usage, tool_usage), into that table. An object or array value is stored as JSON text.
 */
export function writeZcodeDb(file, { sessions = [], ...rows }, DatabaseSync) {
  const db = new DatabaseSync(file);
  try {
    for (const [table, cols] of Object.entries(TABLES)) db.exec(`CREATE TABLE ${table} (${cols})`);
    for (const sql of INDEXES) db.exec(sql);
    const insert = (table, list) => {
      const known = columnsOf(table);
      for (const row of list) {
        const keys = Object.keys(row);
        for (const k of keys) if (!known.includes(k)) throw new Error(`${table} has no column ${k}`);
        db.prepare(`INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`).run(...keys.map((k) => cell(row[k])));
      }
    };
    insert('session', sessions);
    for (const [table, list] of Object.entries(rows)) {
      if (!Object.hasOwn(TABLES, table)) throw new Error(`no table ${table}`);
      insert(table, list);
    }
  } finally {
    db.close();
  }
}

// ---- row builders

export function zSession({ id, directory, created, updated = created, parent = null, project = 'shop' }) {
  return { id, project_id: project, parent_id: parent, slug: id, directory, path: directory, title: 'synthetic', version: '1', time_created: created, time_updated: updated, time_archived: null, task_type: null };
}

export function zUserMessage({ id, session, t, synthetic = false }) {
  return { id, session_id: session, time_created: t, sequence: 0, data: { role: 'user', agent: 'build', synthetic, time: { created: t } } };
}

export function zTextPart({ id, message, session, t, text, synthetic = false }) {
  return { id, message_id: message, session_id: session, time_created: t, sequence: 0, data: { type: 'text', text, synthetic, time: { start: t, end: t } } };
}

export function zToolPart({ id, message, session, t, callID, tool = 'Bash', input = {}, output, error, status = error === undefined ? 'completed' : 'error', end = t + 1000, metadata = {} }) {
  const state = { input, status, time: { start: t, end } };
  if (output !== undefined) state.output = output;
  if (error !== undefined) state.error = error;
  return { id, message_id: message, session_id: session, time_created: t, sequence: 1, data: { type: 'tool', callID, tool, metadata, state } };
}

export function zInput({ id, session, text, t, project = 'shop' }) {
  return { id, project_id: project, session_id: session, text, kind: 'prompt', time_created: t, attachments: '[]' };
}

export function zModelUsage({ session, model, start, end = start + 2000, input = 0, output = 0, cacheRead = 0, cacheWrite = 0, status = 'completed', errorType = null, errorMessage = null, turn = 't1' }) {
  return {
    session_id: session,
    turn_id: turn,
    query_source: 'main',
    provider_id: 'account:plan',
    model_id: model,
    agent: 'build',
    mode: 'build',
    status,
    started_at: start,
    first_token_at: start + 100,
    completed_at: end,
    duration_ms: end - start,
    input_tokens: input,
    output_tokens: output,
    reasoning_tokens: 0,
    cache_creation_input_tokens: cacheWrite,
    cache_read_input_tokens: cacheRead,
    retry_count: 0,
    error_type: errorType,
    error_code: null,
    error_message: errorMessage,
  };
}

export function zTurnUsage({ session, turn, start, end }) {
  return { session_id: session, turn_id: turn, user_message_id: null, status: 'completed', started_at: start, completed_at: end, duration_ms: end - start, tool_call_count: 0, tool_error_count: 0, error_type: null };
}

export function zToolUsage({ session, callID, tool = 'Bash', start, end = start + 1000, status = 'completed', exitCode = 0, approval = 'none', errorMessage = null, turn = 't1' }) {
  return {
    session_id: session,
    turn_id: turn,
    tool_call_id: callID,
    tool_name: tool,
    read_only: 0,
    destructive: 0,
    approval_status: approval,
    status,
    started_at: start,
    completed_at: end,
    duration_ms: end - start,
    exit_code: exitCode,
    output_bytes: 0,
    error_type: null,
    error_code: null,
    error_message: errorMessage,
  };
}

export function zTaskLink({ parent, child, t }) {
  return { parent_session_id: parent, child_session_id: child, role: 'workflow_actor', depth: 0, agent_type: 'general', model: 'GLM-5.4', status: 'running', time_created: t, time_updated: t };
}
