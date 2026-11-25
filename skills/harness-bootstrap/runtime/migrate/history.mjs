// harness-bootstrap migrate: the template history table (history.json, written by build-history.mjs).
// It maps each [B] template path and text sha256 to the [B] defaults that text shipped, so migrate can
// tell a project's own binding from an old template default. No template text is stored in it.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const DEFAULT_FILE = fileURLToPath(new URL('./history.json', import.meta.url));

/** The history table: the file next to this module unless `file` names another. */
export function loadHistory(file = DEFAULT_FILE) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

/** The entry for `templatePath` ("templates/<path>") at text `sha256`, or null. */
export function lookup(history, templatePath, sha256) {
  const byPath = history && history.templates && history.templates[templatePath];
  if (!byPath || !Object.prototype.hasOwnProperty.call(byPath, sha256)) return null;
  return byPath[sha256];
}

/**
 * The sha256 keys of `templatePath`'s entries whose masked text has `maskedSha`, sorted. Migrate tries the
 * manifest's entry first, then an exact masked match here (an install upgraded without a manifest update),
 * then reads the difference as a local fix against the manifest's entry.
 */
export function matchMasked(history, templatePath, maskedSha) {
  const byPath = (history && history.templates && history.templates[templatePath]) || {};
  return Object.keys(byPath).filter((sha) => byPath[sha].maskedSha === maskedSha).sort();
}

/**
 * The grant texts present in at least one skill version in [lo, hi]: a grant is present in
 * [first, (removed ?? Infinity) - 1].
 */
export function grantsPresentIn(history, lo, hi) {
  return ((history && history.grants) || [])
    .filter((g) => g.first <= hi && (g.removed === null || g.removed === undefined ? Infinity : g.removed) - 1 >= lo)
    .map((g) => g.text);
}

/**
 * A grant line in one form: surrounding backticks (and a period after them) stripped, whitespace
 * collapsed, and the separators U+00B7, `;` and `,` all written as ' . '.
 */
export function normalizeGrant(line) {
  let t = String(line).trim();
  const quoted = /^`([^`]*)`\.?$/.exec(t);
  if (quoted) t = quoted[1].trim();
  t = t.replace(/\s+/g, ' ');
  const m = /^Grant:\s*(.*)$/.exec(t);
  const body = m ? m[1] : t;
  const parts = body.split(/[\u00b7;,]/).map((p) => p.trim()).filter(Boolean);
  return `${m ? 'Grant: ' : ''}${parts.join(' . ')}`;
}

/**
 * The normalized grant a line states, or null when the line is not a grant line: prose about
 * grants (`Grant:` mid-sentence or in backticks of its own) and placeholders (`Grant: <...>`) are not.
 */
export function grantOf(line) {
  let t = String(line).trim();
  const quoted = /^`([^`]*)`\.?$/.exec(t);
  if (quoted) t = quoted[1].trim();
  if (t.includes('`')) return null;
  if (!/^Grant:\s*[^\s<]/.test(t)) return null;
  return normalizeGrant(t);
}
