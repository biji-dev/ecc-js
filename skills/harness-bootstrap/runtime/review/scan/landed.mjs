// What landed on a branch (first-parent): merges and direct commits, each with its lines by path
// class against its first parent, classed product | harness | docs-records | mixed by its own diff.
// Read-only: the default git runs `log`, `diff` and `diff-tree` only.

import { execFileSync } from 'node:child_process';
import { sinceArg } from '../git-since.mjs';

const LOCK_RX = /(^|\/)(pnpm-lock\.yaml|package-lock\.json|bun\.lockb?|yarn\.lock)$/;
const HARNESS_RX = /\/(harness|\.agents|\.claude|\.review-work|\.coord|coord|\.harness|\.githooks|\.codex)\/|\/(AGENTS|CLAUDE)\.md$|\.steps\.jsonl$|\.state\.md$|\.record\.md$|harness-manifest|registry|\/board\.md$|\/follow-?ups|harness-log|\/plans\/|run-gates|\/scripts\/lib\/|\/scripts\/[^/]*\.(mjs|sh)$/;
const TEST_RX = /(\.test\.|\.spec\.|\/__tests__\/|\/tests?\/|\/e2e\/|\/fixtures?\/)/;
const DOCS_RX = /\/docs?\/|\.md$/;
// One line per commit: hash, parents, committer date (ISO), subject.
const LOG_FORMAT = '%H%x09%P%x09%cI%x09%s';
const SLACK_MS = 86_400_000;
const MAX_BUFFER = 64 * 1024 * 1024;

/** A binding pattern: a regex source string, a { re, flags } object or a RegExp; null when empty or invalid. */
function pattern(p) {
  try {
    if (p instanceof RegExp) return new RegExp(p.source, p.flags.replace(/[gy]/g, ''));
    if (typeof p === 'string') return p ? new RegExp(p) : null;
    if (p && typeof p === 'object' && typeof p.re === 'string' && p.re) return new RegExp(p.re, String(p.flags ?? '').replace(/[gy]/g, ''));
  } catch {
    // an invalid pattern is ignored
  }
  return null;
}

const compile = (paths) => ({ product: pattern(paths?.product), records: pattern(paths?.records) });

function classOf(file, { product, records }) {
  const p = String(file ?? '').replace(/^"(.*)"$/, '$1');
  const s = `/${p}`;
  if (LOCK_RX.test(p)) return 'lock';
  if (records && records.test(p)) return 'harness';
  if (product && product.test(p) && !TEST_RX.test(s)) return 'product';
  if (HARNESS_RX.test(s)) return 'harness';
  if (TEST_RX.test(s)) return 'test';
  if (DOCS_RX.test(s)) return 'docs';
  return product ? 'docs' : 'product';
}

/**
 * A repository-relative path's class. `paths.records` (a repo's bindings) makes a matching file
 * harness; a non-empty `paths.product` makes a matching file product (a test stays test) and a file
 * matching no class docs.
 */
export function pathClass(file, paths = {}) {
  return classOf(file, compile(paths));
}

/** A landing's lines by path class from `git diff --numstat` text (a binary file counts 0), and its class. */
export function classifyLanding(numstat, paths = {}) {
  const c = compile(paths);
  const lines = { product: 0, test: 0, harness: 0, docs: 0, lock: 0 };
  for (const row of String(numstat ?? '').split('\n')) {
    const m = /^(-|\d+)\t(-|\d+)\t(.+)$/.exec(row);
    if (!m) continue;
    lines[classOf(m[3], c)] += (m[1] === '-' ? 0 : Number(m[1])) + (m[2] === '-' ? 0 : Number(m[2]));
  }
  const prodTest = lines.product + lines.test;
  const cls = prodTest === 0
    ? (lines.harness > 0 && lines.harness >= lines.docs ? 'harness' : 'docs-records')
    : (lines.harness > 3 * prodTest ? 'mixed' : 'product');
  return { class: cls, lines };
}

/**
 * `git log --first-parent --format=%H%x09%P%x09%cI%x09%s` text -> Landing[] in the order given, with
 * `class` and `lines` null (landings() fills them from each diff). Malformed lines are skipped.
 */
export function parseFirstParentLog(text) {
  const out = [];
  for (const line of String(text ?? '').split('\n')) {
    const [sha, parents, date, ...subject] = line.split('\t');
    if (!/^[0-9a-f]{40,64}$/.test(sha ?? '') || date === undefined) continue;
    const t = Date.parse(date);
    if (!Number.isFinite(t)) continue;
    const ps = parents.split(' ').filter(Boolean);
    out.push({ sha, parents: ps, merge: ps.length > 1, t, subject: subject.join('\t'), class: null, lines: null });
  }
  return out;
}

/** `(args) => stdout` running `git -C top ...args` with no inherited GIT_* variable; '' on any error. */
function defaultGit(top) {
  return (args) => {
    const env = { ...process.env, GIT_OPTIONAL_LOCKS: '0' };
    for (const k of Object.keys(env)) if (k.startsWith('GIT_') && k !== 'GIT_OPTIONAL_LOCKS') delete env[k];
    try {
      return execFileSync('git', ['-C', top, ...args], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: MAX_BUFFER });
    } catch {
      return '';
    }
  };
}

/**
 * The first-parent commits on `ref` with a commit time in [sinceMs, untilMs), oldest first, each
 * classed by its diff to its first parent (a root commit by its whole tree).
 */
export function landings(top, { sinceMs = -Infinity, untilMs = Infinity, ref = 'HEAD', paths = {}, git = defaultGit(top) } = {}) {
  if (typeof ref !== 'string' || !ref || ref.startsWith('-')) return [];
  // git's own date limit is only a first cut (with a day of slack, and a walk that goes on past a
  // backdated commit where git can filter); the window is applied here.
  const range = [];
  const lo = Math.floor((sinceMs - SLACK_MS) / 1000);
  const hi = Math.ceil((untilMs + SLACK_MS) / 1000);
  if (Number.isFinite(lo) && lo > 0) range.push(sinceArg(lo));
  if (Number.isFinite(hi) && hi > 0) range.push(`--until=@${hi}`);
  const rows = parseFirstParentLog(git(['log', '--first-parent', '--no-show-signature', `--format=${LOG_FORMAT}`, ...range, ref, '--']))
    .filter((r) => r.t >= sinceMs && r.t < untilMs)
    .reverse();
  return rows.map((r) => {
    const numstat = r.parents.length
      ? git(['-c', 'core.quotePath=false', 'diff', '--numstat', '--no-renames', r.parents[0], r.sha, '--'])
      : git(['-c', 'core.quotePath=false', 'diff-tree', '--root', '-r', '--numstat', '--no-renames', '--no-commit-id', r.sha]);
    const { class: cls, lines } = classifyLanding(numstat, paths);
    return { ...r, class: cls, lines };
  });
}
