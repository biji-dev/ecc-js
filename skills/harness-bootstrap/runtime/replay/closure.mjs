// harness replay: a core's import closure and its code with the [B] values masked (harness v14, slice S3, C6, DEC-52, DEC-56). [M] mechanism (ships as-is).
/**
 *   relativeImports(repoPath, text) -> [repoPath]
 *   walkImports(start, read) -> Promise<Map<path, Buffer> | null>
 *   maskedClosure(files, base) -> { digest, shas, unreadable }
 *   closureDigest(files, base) -> digest (maskedClosure's)
 *
 * The one copy that replay.mjs (the old core under the old dir) and releases-gen.mjs (each release
 * commit's core, and the working tree's) both use.
 *
 * relativeImports: the paths a module's relative imports name (`import ... from`, `export ... from`,
 * `import '...'`, `import('...')` with a specifier that starts ./ or ../), joined to the module's own
 * path with path.posix and normalised; a path that climbs above the walk's root (starts ../) is dropped.
 *
 * walkImports: `start` and every file its relative imports name, recursively, each read once by
 * `read(path)` (a Buffer, a string or null when absent; it may be async). An import that does not read
 * is left out (the core fails on it if it needs it). The result maps each path to its bytes, or is null
 * when `start` itself does not read.
 *
 * maskedClosure: the closure's code with each file's [B] regions masked, migrate's own notion of "the
 * template's text and not a local fix" (runtime/migrate/extract.mjs maskedText: each [B] region one
 * placeholder line, the generation date a placeholder). Each file is keyed by path.posix.relative(base,
 * path). A .mjs, .js or .cjs file's sha is sha256 hex of its maskedText; any other file's is sha256 hex
 * of its bytes. `shas` holds every file's, `unreadable` the sorted keys of the JS files whose [B] blocks
 * hold more than values, so their code cannot be told apart from their values. `digest` is sha256 hex of
 * the `<key> <sha>` lines, sorted by key and joined by '\n', or null when `unreadable` is not empty.
 *
 * A JS file's [B] blocks hold more than values when an entry of strict-b.mjs strictB(text,
 * findRegions(text, 'js')) is not ok, or when it has a stray marker: a [B] marker line outside every
 * region and outside the header prose (extract.mjs extractBindings' `stray`, its markerLines and
 * headerLines rules for js, copied here). extractBindings itself is not called: it evaluates each
 * initializer with this process's own `process` and `b` objects in its sandbox, so `b.constructor` is
 * this process's Function and would run an install's code in replay's own process. Masking hides a
 * region whole, so strictB reads each region itself, by a literal grammar (FX7, DEC-59; its header has
 * the rules and why they are sound, the one copy replay and migrate share), in short: a lone CR,
 * U+2028, U+2029, `<!--` or `-->` fails; each statement must be `[export] const NAME = Init` where Init
 * is a literal value (strings, templates without a substitution, numbers, regexes, arrays, object
 * literals, `Object.freeze(...)` and `b('<module>', '<NAME>', ...)` over them, an earlier ok NAME) or
 * `Number(process.env.<ENV> ?? <value>)` as the whole initializer; anything else fails. Only the value's
 * own text is evaluated, and its result must be plain data.
 */
import { createHash } from 'node:crypto';
import path from 'node:path';
import { findRegions, maskedText } from '../migrate/extract.mjs';
import { strictB } from './strict-b.mjs';

const JS = /\.[cm]?js$/;
// the module specifiers of `import ... from`, `export ... from`, `import '...'` and `import('...')`
const SPECIFIERS = /(?:\bfrom\s*|\bimport\s*\(?\s*)['"]([^'"\n]+)['"]/g;
// extract.mjs's js comment and [B] marker patterns (JS_COMMENT, JS_MARKER_START, JS_MARKER_TRAILING)
const JS_COMMENT = /^\s*(\/\/|\/\*|\*)/;
const JS_MARKER_START = /^\s*\/\/\s*(-{2,}\s*(end\s+)?)?\[B\]/;
const JS_MARKER_TRAILING = /\S.*\/\/\s*\[B\]/;

const sha256 = (b) => createHash('sha256').update(b).digest('hex');
const asBuffer = (v) => (Buffer.isBuffer(v) ? v : Buffer.from(String(v), 'utf8'));

/** The paths a module's relative imports name (see the header). */
export function relativeImports(repoPath, text) {
  const out = [];
  for (const m of text.matchAll(SPECIFIERS)) {
    if (!m[1].startsWith('./') && !m[1].startsWith('../')) continue;
    const p = path.posix.normalize(path.posix.join(path.posix.dirname(repoPath), m[1]));
    if (!p.startsWith('../')) out.push(p);
  }
  return out;
}

/** `start` and every file its relative imports name, recursively: Map<path, Buffer>, or null when `start` does not read. */
export async function walkImports(start, read) {
  const files = new Map();
  const queue = [start];
  while (queue.length) {
    const p = queue.shift();
    if (files.has(p)) continue;
    const got = await read(p);
    if (got === null || got === undefined) {
      if (p === start) return null;
      continue; // an import that does not read: the core fails on it if it needs it
    }
    const bytes = asBuffer(got);
    files.set(p, bytes);
    if (JS.test(p)) queue.push(...relativeImports(p, bytes.toString('utf8')));
  }
  return files;
}

/**
 * Whether a JS text has a stray [B] marker: extract.mjs extractBindings' `stray` (markerLines outside
 * the regions; headerLines: the comment runs that hold an [M] marker are header prose), without its
 * evaluation.
 */
function hasStray(text, regions) {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const header = new Set();
  for (let i = 0; i < lines.length;) {
    if (!JS_COMMENT.test(lines[i])) {
      i += 1;
      continue;
    }
    let j = i;
    while (j + 1 < lines.length && JS_COMMENT.test(lines[j + 1])) j += 1;
    if (lines.slice(i, j + 1).some((l) => l.includes('[M]'))) for (let k = i; k <= j; k += 1) header.add(k);
    i = j + 1;
  }
  const marker = (l, i) => l.includes('[B]') && !header.has(i) && (JS_MARKER_START.test(l) || (!JS_COMMENT.test(l) && JS_MARKER_TRAILING.test(l)));
  return lines.some((l, i) => marker(l, i) && !regions.some((r) => i >= r.start && i <= r.end));
}

/** The closure's masked code: { digest, shas, unreadable } (see the header); `files` null reads as no file. */
export function maskedClosure(files, base) {
  const shas = {};
  const unreadable = [];
  for (const [p, bytes] of files || []) {
    const key = path.posix.relative(base, p);
    const buf = asBuffer(bytes);
    if (!JS.test(p)) {
      shas[key] = sha256(buf);
      continue;
    }
    const text = buf.toString('utf8');
    const regions = findRegions(text, 'js');
    if (strictB(text, regions).some((e) => !e.ok) || hasStray(text, regions)) unreadable.push(key);
    shas[key] = sha256(maskedText(text, 'js'));
  }
  const keys = Object.keys(shas).sort();
  const sorted = Object.fromEntries(keys.map((k) => [k, shas[k]]));
  const digest = unreadable.length ? null : sha256(keys.map((k) => `${k} ${shas[k]}`).join('\n'));
  return { digest, shas: sorted, unreadable: unreadable.sort() };
}

/** maskedClosure's digest: sha256 hex, or null when a file's [B] holds more than values. */
export const closureDigest = (files, base) => maskedClosure(files, base).digest;
