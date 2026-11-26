// harness replay: a core's import closure and its code with the [B] values masked (harness v14, slice S3, C6, DEC-52). [M] mechanism (ships as-is).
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
 * of its bytes. `shas` holds every file's, `unreadable` the sorted keys whose extractBindings reports an
 * `unparsed` or `stray` entry (their [B] blocks hold more than values: a statement, a let, a marker
 * outside a region, so their code cannot be told apart from their values). `digest` is sha256 hex of the
 * `<key> <sha>` lines, sorted by key and joined by '\n', or null when `unreadable` is not empty.
 */
import { createHash } from 'node:crypto';
import path from 'node:path';
import { extractBindings, maskedText } from '../migrate/extract.mjs';

const JS = /\.[cm]?js$/;
// the module specifiers of `import ... from`, `export ... from`, `import '...'` and `import('...')`
const SPECIFIERS = /(?:\bfrom\s*|\bimport\s*\(?\s*)['"]([^'"\n]+)['"]/g;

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
    const b = extractBindings(text, { kind: 'js' });
    if (b.unparsed.length || b.stray.length) unreadable.push(key);
    shas[key] = sha256(maskedText(text, 'js'));
  }
  const keys = Object.keys(shas).sort();
  const sorted = Object.fromEntries(keys.map((k) => [k, shas[k]]));
  const digest = unreadable.length ? null : sha256(keys.map((k) => `${k} ${shas[k]}`).join('\n'));
  return { digest, shas: sorted, unreadable: unreadable.sort() };
}

/** maskedClosure's digest: sha256 hex, or null when a file's [B] holds more than values. */
export const closureDigest = (files, base) => maskedClosure(files, base).digest;
