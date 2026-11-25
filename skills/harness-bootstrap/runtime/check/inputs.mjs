// harness check inputs (harness v14, slice S5, W6). [M] mechanism (ships as-is).
/**
 * The check's reads, all read-only: this host's repositories from repos.json, each one's mainline and its
 * upstream notes at that mainline through `git show` (never the working tree, so an uncommitted edit is not
 * read), whether an evidence reference resolves (Real), the template files' names, and a project's daily notes.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { dailyDir } from '../lib/paths.mjs';

export const NOTES_PATH = 'docs/harness/upstream-notes.md';
const REF = /^(?!-)[A-Za-z0-9._/-]+$/;
const isRef = (m) => typeof m === 'string' && REF.test(m) && !m.includes('..');
// A session id: one file-name segment. The Codex search, by a part of the file name, wants at least 8 characters.
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const CODEX_ID_MIN = 8;
// Each transcript-store scan reads at most WALK_CAP directory entries; the Codex walk goes at most CODEX_DEPTH deep.
export const WALK_CAP = 50_000;
const CODEX_DEPTH = 5;
// A transcript is read up to READ_MAX_BYTES (a .jsonl or a .jsonl.zst alike); a .zst decompresses to at most ZST_OUT_MAX.
export const READ_MAX_BYTES = 64 * 1024 * 1024;
const ZST_OUT_MAX = 512 * 1024 * 1024;
// This host's transcript stores, under $HOME; a transcript reference passes only inside them (after symlinks).
const STORES = [['.claude', 'projects'], ['.codex', 'sessions']];
const OUTSIDE = 'outside this host\'s transcript stores';
const CAPPED = 'the transcript store is larger than the walk\'s cap';
const CHANGED = 'the transcript changed while it was read';
// Open a transcript without following a link (and without blocking on a FIFO swapped in).
const READ_FLAGS = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0) | (fs.constants.O_NONBLOCK ?? 0);
// The harness-home directories an evidence path may name.
const HOME_DIRS = ['daily', 'guard-log'];

/**
 * repos.json -> { repos: [{ path, project, mainline }] } for this host: schema 1 `{repos: [{path, project}]}`,
 * or schema 2 whose entries may carry `home`; an entry is this host's when its `home` is absent or equals
 * `host` (every entry when the host is unknown). An entry's `mainline` is kept when it is a valid branch name
 * (else null). Throws on an unreadable or invalid file; a missing default file is no repositories (`missingOk`).
 */
export function readRepos(file, host, { missingOk = false } = {}) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (missingOk && e.code === 'ENOENT') return { repos: [], missing: true };
    throw new Error(`cannot read ${file}: ${e.code || e.message}`);
  }
  let data;
  try {
    data = JSON.parse(text);
  } catch (e) {
    throw new Error(`${file} is not JSON: ${e.message}`);
  }
  if (!data || typeof data !== 'object' || ![1, 2].includes(data.schema) || !Array.isArray(data.repos)) {
    throw new Error(`${file} is not a repos.json at schema 1 or 2 with a repos array`);
  }
  return { repos: data.repos.map((r) => entryOf(r, file, host)).filter(Boolean), missing: false };
}

const text = (v) => (typeof v === 'string' && v ? v : null);

// One repos.json entry -> { path, project, mainline } when it is this host's, else null.
function entryOf(r, file, host) {
  const where = r && typeof r === 'object' ? text(r.path) : null;
  if (where === null) return null;
  const home = text(r.home);
  if (home !== null && host && home !== host) return null;
  return { path: path.resolve(path.dirname(file), where), project: text(r.project) ?? path.basename(path.resolve(where)), mainline: isRef(r.mainline) ? r.mainline : null };
}

const git = (repo, args) => spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', maxBuffer: 16 << 20, stdio: ['ignore', 'pipe', 'pipe'] });

/**
 * The repository's mainline, in order: the repos.json entry's `mainline` (`configured`), the branch
 * refs/remotes/origin/HEAD points to, the `mainline` of the .agents/harness.json committed at HEAD, else
 * main. The working tree's harness.json is never read: an uncommitted edit names no mainline.
 */
export function mainlineOf(repo, configured = null) {
  if (isRef(configured)) return configured;
  const origin = git(repo, ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD']);
  const branch = origin.status === 0 ? origin.stdout.trim().replace(/^refs\/remotes\/origin\//, '') : null;
  if (isRef(branch) && branch !== 'HEAD') return branch;
  const committed = git(repo, ['show', 'HEAD:.agents/harness.json']);
  if (committed.status !== 0) return 'main';
  try {
    const m = JSON.parse(committed.stdout)?.mainline;
    return isRef(m) ? m : 'main';
  } catch {
    return 'main';
  }
}

/** The upstream notes at the mainline: { text } or { text: null, why }. */
export function notesAt(repo, mainline) {
  if (!fs.existsSync(repo)) return { text: null, why: 'no such directory' };
  const r = git(repo, ['show', `${mainline}:${NOTES_PATH}`]);
  if (r.status === 0) return { text: r.stdout };
  const has = git(repo, ['rev-parse', '--verify', '--quiet', `${mainline}^{commit}`]).status === 0;
  return { text: null, why: has ? 'no upstream notes at the mainline' : `no ${mainline} branch` };
}

// The number of lines of a text: a last line with no newline counts.
const lineCount = (s) => (s === '' ? 0 : s.split('\n').length - (s.endsWith('\n') ? 1 : 0));
// Whether lines from..to (from null: no line asked) are in a text of `count` lines (null: unreadable).
const inLines = (count, from, to) => from === null || (count !== null && from >= 1 && to >= from && to <= count);
const readText = (file) => {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
};
const isFile = (file) => {
  try {
    return fs.statSync(file).isFile();
  } catch {
    return false;
  }
};
const realOf = (p) => {
  try {
    return fs.realpathSync(p);
  } catch {
    return null;
  }
};

const unknown = (why) => ({ unknown: why });
const isInside = (file, root) => file.startsWith(`${root}${path.sep}`);

// The lines of a buffer: a last line with no newline counts.
function bufferLines(b) {
  let n = 0;
  for (let i = b.indexOf(10); i !== -1; i = b.indexOf(10, i + 1)) n += 1;
  return b.length && b[b.length - 1] !== 10 ? n + 1 : n;
}

// The entries of `dir`, read one at a time; each counts against `budget.left`. With the budget spent, no further
// entry is read: the scan stops and `budget.capped` is set. An unreadable directory has none.
function* entriesOf(dir, budget) {
  let d;
  try {
    d = fs.opendirSync(dir);
  } catch {
    return;
  }
  try {
    for (;;) {
      if (budget.left <= 0) {
        budget.capped = true;
        return;
      }
      const e = d.readSync();
      if (e === null) return;
      budget.left -= 1;
      yield e;
    }
  } catch {
    // a directory that cannot be read further: what was read stands
  } finally {
    d.closeSync();
  }
}

// At most cap + 1 bytes from `fd`: the bytes, or null when there are more than `cap`.
function readCapped(fd, cap) {
  const chunks = [];
  let total = 0;
  for (let want = Math.min(1 << 20, cap + 1); want > 0; want = Math.min(1 << 20, cap + 1 - total)) {
    const b = Buffer.allocUnsafe(want);
    const n = fs.readSync(fd, b, 0, want, null);
    if (n === 0) break;
    chunks.push(b.subarray(0, n));
    total += n;
  }
  return total > cap ? null : Buffer.concat(chunks, total);
}

// The bytes of the transcript at `real` through one descriptor: still the regular file `st` (dev and ino) that
// the containment check saw, and at most `cap` bytes; else { unknown }.
function readHeld(real, st, cap) {
  let fd;
  try {
    fd = fs.openSync(real, READ_FLAGS);
  } catch (e) {
    return unknown(['ELOOP', 'ENOENT', 'EMLINK'].includes(e.code) ? CHANGED : 'the transcript cannot be read');
  }
  try {
    const now = fs.fstatSync(fd);
    if (!now.isFile() || now.dev !== st.dev || now.ino !== st.ino) return unknown(CHANGED);
    return readCapped(fd, cap) ?? unknown(`the transcript is over the ${cap}-byte cap`);
  } catch {
    return unknown('the transcript cannot be read');
  } finally {
    fs.closeSync(fd);
  }
}

// `<id>.jsonl` in each project directory of the Claude Code store; one entry per project directory read.
// Each scan counts the entries it looks at in `budget.read`.
function claudeFiles(projects, name, budget) {
  const out = [];
  for (const e of entriesOf(projects, budget)) {
    budget.read += 1;
    const file = path.join(projects, e.name, name);
    if ((e.isDirectory() || e.isSymbolicLink()) && fs.existsSync(file)) out.push(file);
  }
  return out;
}

// The files (or links) of the Codex store whose name holds `id` and ends .jsonl or .jsonl.zst; linked directories are not walked.
function codexFiles(root, id, budget) {
  const out = [];
  const stack = [[root, 0]];
  while (stack.length && !budget.capped) {
    const [d, depth] = stack.pop();
    for (const e of entriesOf(d, budget)) {
      budget.read += 1;
      const p = path.join(d, e.name);
      if (e.isDirectory()) {
        if (depth < CODEX_DEPTH) stack.push([p, depth + 1]);
      } else if ((e.isFile() || e.isSymbolicLink()) && e.name.includes(id) && /\.jsonl(\.zst)?$/.test(e.name)) out.push(p);
    }
  }
  return out;
}

/**
 * A Real resolver over parsed references (core.mjs parseRef), cached. It answers true, false, or
 * { unknown: why } (transcripts only):
 *   - a repository path exists at the mainline, and its `:line` or `:a-b` is in the file there;
 *   - a `daily/` or `guard-log/` path (relative, or absolute inside them) exists under the harness `home`, with its line;
 *   - `transcript:<ref>:<line>`: `ref` an absolute file, or a session id found as `<id>.jsonl` in a project
 *     directory of `<userHome>/.claude/projects/` or in a file name under `<userHome>/.codex/sessions/`. The
 *     file must realpath inside one of the two stores, each realpath'd and inside the realpath'd home (else
 *     unknown, OUTSIDE), and hold the line. It is read once, through one descriptor opened without following
 *     a link, still the file the containment check saw (else unknown, CHANGED), and at most `readMax` bytes
 *     (else unknown). It is decompressed (`decompress`) when the reference's, the candidate's or the target's
 *     name ends .zst; no zstd or a bad one is unknown. Each store scan reads at most `walkCap` entries: a scan
 *     cut there that finds no passing file is unknown (CAPPED).
 * A `..` segment, an option-like path or another absolute path never resolves. Tests only: `stats.walked` gets
 * each scan's entries read ({ claude, codex }, the last lookup's), and `onChecked(real)` runs after the
 * containment check, before the read.
 */
export function resolverAt(repo, mainline, {
  home = null, userHome = os.homedir(), walkCap = WALK_CAP, readMax = READ_MAX_BYTES, decompress = zlib.zstdDecompressSync, stats = null, onChecked = null,
} = {}) {
  const seen = new Map();
  const atRepo = (clean, from, to) => {
    if (!clean || clean.startsWith('-') || clean.startsWith('/') || clean.split('/').includes('..')) return false;
    if (git(repo, ['cat-file', '-e', `${mainline}:${clean}`]).status !== 0) return false;
    if (from === null) return true;
    const blob = git(repo, ['cat-file', 'blob', `${mainline}:${clean}`]);
    return blob.status === 0 && inLines(lineCount(blob.stdout), from, to);
  };
  const atHome = (p, from, to) => {
    if (!home || p.split(/[\\/]/).includes('..')) return false;
    const root = realOf(home);
    const file = realOf(path.isAbsolute(p) ? p : path.join(home, p));
    if (!root || !file || !HOME_DIRS.some((d) => file.startsWith(`${path.join(root, d)}${path.sep}`))) return false;
    return from === null || (isFile(file) && inLines(lineCount(readText(file) ?? ''), from, to));
  };
  const realHome = userHome ? realOf(userHome) : null;
  const stores = STORES.map((s) => (userHome ? path.join(userHome, ...s) : null));
  const realStores = stores.map((s) => (s && realHome ? realOf(s) : null)).filter((s) => s && isInside(s, realHome));
  // Whether the bytes hold the line, decompressed when any of `names` ends .zst: true, false or { unknown }.
  const holds = (bytes, line, names) => {
    if (!names.some((n) => /\.zst$/i.test(n))) return line >= 1 && line <= bufferLines(bytes);
    if (typeof decompress !== 'function') return unknown('this node has no zstd');
    try {
      return line >= 1 && line <= bufferLines(decompress(bytes, { maxOutputLength: ZST_OUT_MAX }));
    } catch {
      return unknown('the compressed transcript does not decompress');
    }
  };
  // One candidate file (`ref` as the note names it): inside a store after symlinks, a regular file, and holding
  // the line. The containment check ends at its lstat; after it, only the descriptor is read. A full race-free
  // walk (openat per component) is out of scope: the check guards against crafted note lines, not a process
  // racing the filesystem during the run.
  const judge = (file, line, ref) => {
    const real = realOf(file);
    if (real === null) return stores.some((s) => s && isInside(path.resolve(file), s)) ? false : unknown(OUTSIDE);
    if (!realStores.some((s) => isInside(real, s))) return unknown(OUTSIDE);
    let st;
    try {
      st = fs.lstatSync(real);
    } catch {
      return unknown(CHANGED);
    }
    if (st.isSymbolicLink()) return unknown(CHANGED);
    if (!st.isFile()) return false;
    if (typeof onChecked === 'function') onChecked(real);
    const bytes = readHeld(real, st, readMax);
    return Buffer.isBuffer(bytes) ? holds(bytes, line, [ref, file, real]) : bytes;
  };
  const transcript = (ref, line) => {
    if (path.isAbsolute(ref)) return ref.split(/[\\/]/).includes('..') ? unknown(OUTSIDE) : judge(ref, line, ref);
    if (!SESSION_ID.test(ref) || ref.includes('..')) return unknown(OUTSIDE);
    if (!userHome) return false;
    const [claude, codex] = [{ left: walkCap, read: 0, capped: false }, { left: walkCap, read: 0, capped: false }];
    const files = [
      ...claudeFiles(stores[0], ref.endsWith('.jsonl') ? ref : `${ref}.jsonl`, claude),
      ...(ref.length >= CODEX_ID_MIN ? codexFiles(stores[1], ref, codex) : []),
    ];
    if (stats && typeof stats === 'object') stats.walked = { claude: claude.read, codex: codex.read };
    const found = files.map((f) => judge(f, line, ref));
    if (found.includes(true)) return true;
    return found.find((a) => a && typeof a === 'object') ?? (claude.capped || codex.capped ? unknown(CAPPED) : false);
  };
  const resolve = (r) => {
    if (r?.kind === 'transcript') return transcript(String(r.ref), r.line);
    if (r?.kind !== 'path') return false;
    const p = String(r.path);
    const homePath = path.isAbsolute(p) || HOME_DIRS.some((d) => p.startsWith(`${d}/`));
    return atRepo(p, r.from, r.to) || (homePath && atHome(p, r.from, r.to));
  };
  return (r) => {
    const key = JSON.stringify(r ?? null);
    if (!seen.has(key)) seen.set(key, resolve(r));
    return seen.get(key);
  };
}

/** The names of the shipped templates' files (templates/ and templates/scripts/, one level each). */
export function templateNames(runtimeDir) {
  const names = new Set();
  for (const sub of ['templates', path.join('templates', 'scripts'), path.join('templates', 'scripts', 'lib')]) {
    try {
      for (const e of fs.readdirSync(path.join(runtimeDir, sub), { withFileTypes: true })) if (e.isFile()) names.add(e.name);
    } catch {
      // no such directory in this copy
    }
  }
  return names;
}

/** A project's daily notes on the given dates: [{ date, data }], oldest first, the unreadable ones left out. */
export function dailyNotes(home, project, dates) {
  let dir;
  try {
    dir = dailyDir(home, project);
  } catch {
    return [];
  }
  const out = [];
  for (const date of dates) {
    try {
      out.push({ date, data: JSON.parse(fs.readFileSync(path.join(dir, `${date}.json`), 'utf8')) });
    } catch {
      // missing or invalid: no alarms from it
    }
  }
  return out;
}
