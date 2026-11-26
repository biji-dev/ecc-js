// harness-bootstrap migrate: the snapshot `harness migrate --apply` takes before it deletes anything (N9).
// Every file apply will touch is copied, with its mode, to `<harnessHome>/migrate/<project>/<stamp>/old/`,
// never inside the repository, and `index.json` beside it lists each file with its sha256 plus every path
// apply created. restoreSnapshot puts the tree back from it. `harness replay --old` reads the `old/` dir.
import { createHash } from 'node:crypto';
import {
  chmodSync, copyFileSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync,
  rmSync, rmdirSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { oneLine } from './bindings-plan.mjs';

const INDEX = 'index.json';
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const byteOrder = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b));
const pad = (n) => String(n).padStart(2, '0');

function dateOf(now) {
  const d = now instanceof Date ? now : new Date(now === undefined || now === null ? Date.now() : now);
  if (Number.isNaN(d.getTime())) throw new Error(`invalid time: ${now}`);
  return d;
}

/** `YYYYMMDD-HHMMSS` in local time. */
export function stampOf(now) {
  const d = dateOf(now);
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}`;
}

/** A repository-relative path in POSIX form; an absolute path or a `..` segment throws. */
function checkRel(p) {
  if (typeof p !== 'string' || p === '' || p.includes('\0')) throw new Error(`snapshot: not a path: ${JSON.stringify(p)}`);
  if (isAbsolute(p) || /^[A-Za-z]:/.test(p)) throw new Error(`snapshot: absolute path: ${p}`);
  const parts = p.replace(/\\/g, '/').split('/').filter((s) => s !== '' && s !== '.');
  if (!parts.length) throw new Error(`snapshot: not a path: ${JSON.stringify(p)}`);
  if (parts.includes('..')) throw new Error(`snapshot: path leaves the repository: ${p}`);
  return parts.join('/');
}

const abs = (root, rel) => join(root, ...rel.split('/'));

function lstatOf(file) {
  try {
    return lstatSync(file);
  } catch {
    return null;
  }
}

function inside(parent, child) {
  const rel = relative(parent, child);
  return rel === '' || (!rel.startsWith(`..${sep}`) && rel !== '..' && !isAbsolute(rel));
}

/** The real path of `p`, or of its nearest existing parent joined with the rest. */
function realish(p) {
  const rest = [];
  let cur = p;
  for (;;) {
    try {
      return join(realpathSync(cur), ...rest.reverse());
    } catch {
      const up = dirname(cur);
      if (up === cur) return p;
      rest.push(cur.slice(up.length).replace(/^[\\/]+/, ''));
      cur = up;
    }
  }
}

function writeAtomic(file, data, mode) {
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, data);
  if (mode !== undefined) chmodSync(tmp, mode);
  renameSync(tmp, file);
}

function readIndex(dir) {
  return JSON.parse(readFileSync(join(dir, INDEX), 'utf8'));
}

function writeIndex(dir, index) {
  writeAtomic(join(dir, INDEX), `${JSON.stringify(index, null, 2)}\n`, 0o644);
}

/**
 * Copies each existing path (relative to top) to `<harnessHome>/migrate/<project>/<stamp>/old/<path>` with
 * its mode, and writes `<dir>/index.json`. The stamp is `YYYYMMDD-HHMMSS` of `now`, then `-2`, `-3` when
 * taken. A symbolic link is kept as a link (its target in `link`). -> {dir, index}
 */
export function takeSnapshot({ top, harnessHome, project, paths = [], now } = {}) {
  if (!top || !harnessHome) throw new Error('takeSnapshot needs top and harnessHome');
  if (typeof project !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(project)) {
    throw new Error(`takeSnapshot: not a project name: ${JSON.stringify(project)}`);
  }
  const realTop = realpathSync(top);
  const list = [...new Set(paths.map(checkRel))].sort(byteOrder);
  const base = join(harnessHome, 'migrate', project);
  if (inside(realTop, realish(base))) throw new Error(`takeSnapshot: the snapshot dir ${base} is inside the repository`);
  mkdirSync(base, { recursive: true });
  const stamp = stampOf(now);
  let dir = null;
  for (let i = 1; dir === null; i += 1) {
    const name = i === 1 ? stamp : `${stamp}-${i}`;
    try {
      mkdirSync(join(base, name));
      dir = join(base, name);
    } catch (error) {
      if (error && error.code === 'EEXIST') continue;
      throw error;
    }
  }
  try {
    const old = join(dir, 'old');
    mkdirSync(old);
    const files = [];
    for (const rel of list) {
      const src = abs(top, rel);
      const st = lstatOf(src);
      if (!st || st.isDirectory()) continue;
      const dst = abs(old, rel);
      mkdirSync(dirname(dst), { recursive: true });
      const mode = st.mode & 0o7777;
      if (st.isSymbolicLink()) {
        const link = readlinkSync(src);
        symlinkSync(link, dst);
        files.push({ path: rel, mode, sha256: sha256(link), link });
        continue;
      }
      if (!st.isFile()) throw new Error(`takeSnapshot: not a regular file: ${rel}`);
      copyFileSync(src, dst);
      chmodSync(dst, mode);
      const hash = sha256(readFileSync(src));
      if (sha256(readFileSync(dst)) !== hash) throw new Error(`takeSnapshot: the copy of ${rel} differs`);
      files.push({ path: rel, mode, sha256: hash });
    }
    const index = { schema: 1, top: realTop, at: dateOf(now).toISOString(), files, created: [] };
    writeIndex(dir, index);
    return { dir, index };
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}

/** Adds paths (relative to top) to the snapshot's `created` list, rewriting index.json atomically. */
export function recordCreated(dir, paths = []) {
  const index = readIndex(dir);
  const created = new Set(index.created || []);
  for (const p of paths) created.add(checkRel(p));
  index.created = [...created].sort(byteOrder);
  writeIndex(dir, index);
  return index;
}

/** The first parent prefix of `rel` under root that exists and is not a directory (lstat: a symlink is not one), or null. */
function linkedParent(root, rel) {
  const parts = rel.split('/').slice(0, -1);
  for (let i = 1; i <= parts.length; i += 1) {
    const prefix = parts.slice(0, i).join('/');
    const st = lstatOf(abs(root, prefix));
    if (st && !st.isDirectory()) return prefix;
  }
  return null;
}

/** Removes `rel`'s parent directories under top while they are empty; never top itself. */
function pruneEmpty(top, rel) {
  let cur = dirname(abs(top, rel));
  while (inside(top, cur) && relative(top, cur) !== '') {
    try {
      if (readdirSync(cur).length) return;
      rmdirSync(cur);
    } catch {
      return;
    }
    cur = dirname(cur);
  }
}

/**
 * Writes every snapshot file back into top with its mode and checks its sha256, then removes each
 * `created` path that is not a snapshot file and the directories that left empty (never top).
 * Refuses when realpath(top) is not the snapshot's top. A path with a parent that is not a directory (a link)
 * is left as it is and fails the restore. -> {ok, lines}
 */
export function restoreSnapshot({ dir, top } = {}) {
  const fails = [];
  const fail = (path, why) => fails.push(oneLine(`MIGRATE restore FAIL ${path} ${why}`));
  let index;
  try {
    index = readIndex(dir);
  } catch (error) {
    fail(join(dir, INDEX), `unreadable: ${error.message}`);
    return { ok: false, lines: fails };
  }
  let realTop;
  try {
    realTop = realpathSync(top);
  } catch (error) {
    fail(top, `no such repository: ${error.message}`);
    return { ok: false, lines: fails };
  }
  if (realTop !== index.top) {
    fail(top, `is not the snapshot's repository ${index.top}`);
    return { ok: false, lines: fails };
  }
  const files = Array.isArray(index.files) ? index.files : [];
  const inFiles = new Set();
  for (const f of files) {
    let rel;
    try {
      rel = checkRel(f.path);
    } catch (error) {
      fail(String(f.path), error.message);
      continue;
    }
    inFiles.add(rel);
    // never written, linked or unlinked through a linked parent
    const linked = linkedParent(realTop, rel);
    if (linked !== null) {
      fail(rel, `${linked} is not a directory: not restored through a link`);
      continue;
    }
    const src = abs(join(dir, 'old'), rel);
    const dst = abs(realTop, rel);
    try {
      const cur = lstatOf(dst);
      if (cur && cur.isDirectory()) throw new Error('a directory stands at the path');
      mkdirSync(dirname(dst), { recursive: true });
      if (typeof f.link === 'string') {
        if (cur) unlinkSync(dst);
        symlinkSync(f.link, dst);
        if (sha256(readlinkSync(dst)) !== f.sha256) throw new Error('sha256 differs after the restore');
        continue;
      }
      const bytes = readFileSync(src);
      if (sha256(bytes) !== f.sha256) throw new Error('the snapshot copy does not match its sha256');
      if (cur && cur.isSymbolicLink()) unlinkSync(dst);
      writeAtomic(dst, bytes, f.mode);
      if (sha256(readFileSync(dst)) !== f.sha256) throw new Error('sha256 differs after the restore');
    } catch (error) {
      fail(rel, error.message);
    }
  }
  for (const c of index.created || []) {
    let rel;
    try {
      rel = checkRel(c);
    } catch (error) {
      fail(String(c), error.message);
      continue;
    }
    if (inFiles.has(rel)) continue;
    // never unlinked or pruned through a linked parent
    const linked = linkedParent(realTop, rel);
    if (linked !== null) {
      fail(rel, `${linked} is not a directory: not restored through a link`);
      continue;
    }
    const dst = abs(realTop, rel);
    const st = lstatOf(dst);
    try {
      if (st && st.isDirectory()) throw new Error('a directory stands at a created path');
      if (st) unlinkSync(dst);
      pruneEmpty(realTop, rel);
    } catch (error) {
      fail(rel, error.message);
    }
  }
  if (fails.length) return { ok: false, lines: fails };
  return { ok: true, lines: [`MIGRATE restore OK ${files.length} files`] };
}
