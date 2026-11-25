// harness-bootstrap iteration review: what the week and deep runs take from a `claude -p` run and from a
// project name. Moved here from scripts/lib/retro-weekly-core.mjs when retro-weekly's own review
// step retired (v14), so the runtime keeps no import of the retiring script's core.
/**
 * WHY. The analysts run `claude -p --output-format json`, whose single JSON object says whether the
 * run succeeded; an error result, a budget stop or a crash must read as a failure with its reason,
 * never as an analysis. A project name becomes a directory name under the harness home, so it is
 * checked before use.
 */

/** A name that can be a directory under the harness home: a letter or digit, then letters, digits, `.`, `_`, `-`. */
export const PROJECT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/**
 * `claude -p --output-format json` output and exit status -> { ok, text, costUsd, turns } or { ok: false, reason, costUsd }.
 * Any status but 0 (null included) is a failure: a success-shaped result from a run that exited non-zero
 * is `exit <status>`; an error result keeps its own reason.
 */
export function parseReview(stdout, status) {
  let r = null;
  try {
    r = JSON.parse(String(stdout ?? '').trim());
  } catch {
    // reported below
  }
  if (!r || r.type !== 'result') return { ok: false, reason: status === 0 ? 'no result in the output' : `exit ${status}`, costUsd: null };
  const costUsd = Number.isFinite(r.total_cost_usd) ? r.total_cost_usd : null;
  if (r.is_error || r.subtype !== 'success' || typeof r.result !== 'string' || !r.result.trim()) {
    return { ok: false, reason: r.subtype && r.subtype !== 'success' ? r.subtype : 'an error result', costUsd };
  }
  if (status !== 0) return { ok: false, reason: `exit ${status}`, costUsd };
  return { ok: true, text: r.result.trim(), costUsd, turns: r.num_turns ?? null };
}
