// harness check inputs (harness v14, slice S5, W6). [M] mechanism (ships as-is).
/**
 * The check's reads, all read-only: this host's repositories from repos.json, each one's upstream notes
 * at its mainline through `git show` (never the working tree, so an uncommitted edit is not read), whether
 * an evidence path exists at the mainline, the template files' names, and a project's daily notes.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { dailyDir } from '../lib/paths.mjs';

export const NOTES_PATH = 'docs/harness/upstream-notes.md';
const REF = /^(?!-)[A-Za-z0-9._/-]+$/;

/**
 * repos.json -> { repos: [{ path, project }] } for this host: schema 1 `{repos: [{path, project}]}`, or
 * schema 2 whose entries may carry `home`; an entry is this host's when its `home` is absent or equals
 * `host` (every entry when the host is unknown). Throws on an unreadable or invalid file; a missing
 * default file is no repositories (`missingOk`).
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

// One repos.json entry -> { path, project } when it is this host's, else null.
function entryOf(r, file, host) {
  const where = r && typeof r === 'object' ? text(r.path) : null;
  if (where === null) return null;
  const home = text(r.home);
  if (home !== null && host && home !== host) return null;
  return { path: path.resolve(path.dirname(file), where), project: text(r.project) ?? path.basename(path.resolve(where)) };
}

const git = (repo, args) => spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', maxBuffer: 16 << 20, stdio: ['ignore', 'pipe', 'pipe'] });

/** The repository's mainline: the working tree's .agents/harness.json `mainline`, else main. */
export function mainlineOf(repo) {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(repo, '.agents', 'harness.json'), 'utf8'))?.mainline;
    return typeof m === 'string' && REF.test(m) ? m : 'main';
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

/** A resolver: whether a repository-relative path exists at the mainline. */
export function resolverAt(repo, mainline) {
  const seen = new Map();
  return (p) => {
    const clean = String(p).replace(/^\.\//, '');
    if (!clean || clean.startsWith('-') || clean.startsWith('/') || clean.split('/').includes('..')) return false;
    if (!seen.has(clean)) seen.set(clean, git(repo, ['cat-file', '-e', `${mainline}:${clean}`]).status === 0);
    return seen.get(clean);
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
