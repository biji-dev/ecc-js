// harness check model pass (harness v14, slice S5, W6). [M] mechanism (ships as-is).
/**
 * One bounded model call per item, for the answers a script cannot give (Plain, and Costs product, Where
 * and Small when the line leaves them open). The command is $HARNESS_CHECK_MODEL_CMD, else `claude`, run
 * without a shell as
 *   <cmd> -p --model <model> --tools "" --strict-mcp-config --no-session-persistence --output-format text
 * with the prompt on stdin. The model is host.json's models.small, else haiku. A call that fails, times
 * out or answers no JSON object leaves the answers unknown. At most MAX_MODEL_CALLS calls a run.
 */
import { spawnSync } from 'node:child_process';
import { MAX_MODEL_CALLS, SMALL_HOURS, SMALL_USD, mergeAnswers, modelKeys } from './core.mjs';

export const DEFAULT_MODEL = 'haiku';
export const CALL_TIMEOUT_MS = 120_000;

const QUESTION_TEXT = {
  plain: 'plain: is the problem and its fix plain to a reader of this line alone, with no crafted setup? pass or fail',
  costsProduct: 'costsProduct: did it cost product work (time or money spent on the product, not on the harness)? pass or fail',
  where: 'where: is the fix in a shipped template (scripts, hooks) or in the repository bindings? answer pass with value "template" or "bindings", or fail',
  small: `small: is the fix under $${SMALL_USD} and under ${SMALL_HOURS} hours? pass or fail`,
};

/** host.json's models.small (a name or {model}), else haiku. */
export function modelOf(hostData) {
  const s = hostData && typeof hostData === 'object' ? hostData.models?.small : null;
  const name = typeof s === 'string' ? s : typeof s?.model === 'string' ? s.model : null;
  return name && /^[A-Za-z0-9._:/-]+$/.test(name) ? name : DEFAULT_MODEL;
}

/** The prompt for one item and the questions asked. */
export function promptOf(item, keys) {
  return [
    'You check one entry of a gated agent harness\'s upstream notes: a problem the harness caused, and whether to fix it in the harness.',
    'Answer only from the entry. Reply with one JSON object and nothing else, of the form',
    `{${keys.map((k) => `"${k}": {"answer": "pass" | "fail", "why": "<one line>"${k === 'where' ? ', "value": "template" | "bindings"' : ''}}`).join(', ')}}`,
    'The questions:',
    ...keys.map((k) => `- ${QUESTION_TEXT[k]}`),
    '',
    'The entry:',
    item.parse && item.alarm ? `a daily-note alarm: ${item.what}` : item.text,
  ].join('\n');
}

/** The first JSON object in a reply, or null. */
export function parseReply(text) {
  const s = String(text ?? '');
  const start = s.indexOf('{');
  if (start < 0) return null;
  for (let end = s.lastIndexOf('}'); end > start; end = s.lastIndexOf('}', end - 1)) {
    try {
      const v = JSON.parse(s.slice(start, end + 1));
      return v && typeof v === 'object' && !Array.isArray(v) ? v : null;
    } catch {
      // a shorter span may parse
    }
  }
  return null;
}

/** Runs one call: { ok, reply } (reply the parsed object or null). */
export function callModel(prompt, { cmd, model, env = process.env, timeout = CALL_TIMEOUT_MS }) {
  const args = ['-p', '--model', model, '--tools', '', '--strict-mcp-config', '--no-session-persistence', '--output-format', 'text'];
  const r = spawnSync(cmd, args, { input: prompt, encoding: 'utf8', env, timeout, maxBuffer: 1 << 20, stdio: ['pipe', 'pipe', 'pipe'] });
  if (r.error || r.status !== 0) return { ok: false, reply: null };
  const reply = parseReply(r.stdout);
  return { ok: reply !== null, reply };
}

/**
 * The model pass over items (each with `answers`): fills the unknown answers it may, in order, until
 * MAX_MODEL_CALLS calls. Unparsed lines are not asked (every answer of theirs stays unknown). Returns
 * { calls, failed, skipped } and sets each asked item's `answers`.
 */
export function modelPass(items, { cmd, model, env = process.env, call = callModel, max = MAX_MODEL_CALLS } = {}) {
  let calls = 0;
  let failed = 0;
  let skipped = 0;
  for (const item of items) {
    if (!item.parse) continue;
    const keys = modelKeys(item.answers);
    if (!keys.length) continue;
    if (calls >= max) {
      skipped += 1;
      continue;
    }
    calls += 1;
    const { ok, reply } = call(promptOf(item, keys), { cmd, model, env });
    if (!ok) failed += 1;
    else item.answers = mergeAnswers(item.answers, reply, keys);
  }
  return { calls, failed, skipped };
}
