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
import { dailyDir } from '../lib/paths.mjs';

export const NOTES_PATH = 'docs/harness/upstream-notes.md';
const REF = /^(?!-)[A-Za-z0-9._/-]+$/;
const isRef = (m) => typeof m === 'string' && REF.test(m) && !m.includes('..');
// A session id: one file-name segment. The Codex search, by a part of the file name, wants at least 8 characters.
const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const CODEX_ID_MIN = 8;
// The Codex sessions walk: at most this deep (sessions/YYYY/MM/DD/<file>) and this many entries.
const CODEX_DEPTH = 5;
const CODEX_ENTRIES = 50_000;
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

// The files under `dir` whose name holds `id` and ends .jsonl or .jsonl.zst: a bounded walk.
function codexFiles(dir, id) {
  const out = [];
  const stack = [[dir, 0]];
  let seen = 0;
  while (stack.length && seen < CODEX_ENTRIES) {
    const [d, depth] = stack.pop();
    let entries = [];
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      seen += 1;
      if (e.isDirectory() && depth < CODEX_DEPTH) stack.push([path.join(d, e.name), depth + 1]);
      else if (e.isFile() && e.name.includes(id) && /\.jsonl(\.zst)?$/.test(e.name)) out.push(path.join(d, e.name));
    }
  }
  return out;
}

// A transcript file holds the line: a .zst file by its existence, any other by its line count.
const transcriptHas = (file, line) => isFile(file) && line >= 1 && (/\.zst$/.test(file) || inLines(lineCount(readText(file) ?? ''), line, line));

/**
 * A Real resolver over parsed references (core.mjs parseRef), cached:
 *   - a repository path exists at the mainline, and its `:line` or `:a-b` is in the file there;
 *   - a `daily/` or `guard-log/` path (relative, or absolute inside them) exists under the harness `home`, with its line;
 *   - `transcript:<ref>:<line>`: `ref` an existing absolute file, or a session id found as `<id>.jsonl` under
 *     `<userHome>/.claude/projects/<dir>/` or in a file name under `<userHome>/.codex/sessions/` (.jsonl, or
 *     .jsonl.zst whose existence is enough); the line must be in a .jsonl.
 * A `..` segment, an option-like path or another absolute path never resolves.
 */
export function resolverAt(repo, mainline, { home = null, userHome = os.homedir() } = {}) {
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
  const transcript = (ref, line) => {
    if (path.isAbsolute(ref)) return !ref.split(/[\\/]/).includes('..') && transcriptHas(ref, line);
    if (!SESSION_ID.test(ref) || ref.includes('..') || !userHome) return false;
    const name = ref.endsWith('.jsonl') ? ref : `${ref}.jsonl`;
    const projects = path.join(userHome, '.claude', 'projects');
    let dirs = [];
    try {
      dirs = fs.readdirSync(projects, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name);
    } catch {
      // no Claude Code projects on this host
    }
    if (dirs.some((d) => transcriptHas(path.join(projects, d, name), line))) return true;
    return ref.length >= CODEX_ID_MIN && codexFiles(path.join(userHome, '.codex', 'sessions'), ref).some((f) => transcriptHas(f, line));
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
