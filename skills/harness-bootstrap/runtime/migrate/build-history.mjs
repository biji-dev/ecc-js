#!/usr/bin/env node
// harness-bootstrap migrate: build history.json from the history of one recorded mainline commit
// (read-only git; nothing is written but --out, and the working tree is never read).
//
//   node build-history.mjs [--repo <dir>] [--from <commit>] [--out <file>]
//
// Sources, oldest first: every first-parent commit of `builtFrom` (`--from`; by default the builtFrom of
// the history.json next to this script) that touched skills/harness-bootstrap. Each source carries the skill
// version its SKILL.md `version:` names (a commit before the first `version:` line counts as 1). A text
// seen only on a side branch is never included. To take in a new mainline, pass --from <the merge commit>.
//
// Each template whose text holds [B] (test files skipped; .mjs/.js read as JS, .sh as shell) is keyed by
// its path relative to the skill and the sha256 of its text (CRLF as LF, as harness-status hashes it), and
// stores its [B] defaults, the sha256 of each function binding's source, its gates, the masked-text
// sha256, the names it could not read, `first`, the skill version it was first seen at, and the token rule's
// `counts` and `escape` (extract.mjs tokens, DEC-72, DEC-73). `grants` lists
// every distinct grant line of the skill's *.md files and templates: {text, first, removed}. The one commit
// sha stored is builtFrom (full); no template text is stored. Same repo and builtFrom, same bytes.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractBindings, kindOf, maskedSha } from './extract.mjs';
import { grantOf } from './history.mjs';

const SKILL = 'skills/harness-bootstrap';
const HERE = fileURLToPath(new URL('.', import.meta.url));
const LIMIT = 300 * 1024;
const VERSION = /^\s+version:\s*(\d+)\s*$/m;

const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const norm = (text) => text.replace(/\r\n/g, '\n');

function gitEnv() {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith('GIT_')) delete env[k];
  return env;
}

function git(repo, args, input) {
  const r = spawnSync('git', ['-C', repo, ...args], { env: gitEnv(), input, maxBuffer: 1 << 30 });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${String(r.stderr).trim()}`);
  return r.stdout;
}

const lines = (buf) => buf.toString('utf8').split('\n').filter(Boolean);

// blob id -> text, for many blobs in one `git cat-file --batch`.
function readBlobs(repo, ids) {
  const out = new Map();
  if (!ids.length) return out;
  const buf = git(repo, ['cat-file', '--batch'], `${ids.join('\n')}\n`);
  let pos = 0;
  while (pos < buf.length) {
    const nl = buf.indexOf(10, pos);
    const [id, type, size] = buf.slice(pos, nl).toString('utf8').split(' ');
    if (type !== 'blob') throw new Error(`git cat-file: ${id} is ${type}`);
    const n = Number(size);
    out.set(id, buf.slice(nl + 1, nl + 1 + n).toString('utf8'));
    pos = nl + 1 + n + 1;
  }
  return out;
}

/** The full sha `commit` names in `repo`, or null when it is not there (a shallow or partial clone). */
export function resolveCommit(repo, commit) {
  const r = spawnSync('git', ['-C', repo, 'rev-parse', '--verify', '--quiet', `${commit}^{commit}`], { env: gitEnv(), encoding: 'utf8' });
  return r.status === 0 && r.stdout.trim() ? r.stdout.trim() : null;
}

const wanted = (p) => /\.md$/.test(p) || p.startsWith(`${SKILL}/templates/`);

/**
 * { history, grantSources, texts } for the first-parent history of `from` in `repo`. grantSources:
 * text -> {file, line, first}; texts: "<template path>\0<sha256>" -> text (for a survey; never written).
 */
export function buildHistory({ repo, from }) {
  if (!from) throw new Error('no builtFrom commit: pass --from <commit>');
  const tip = resolveCommit(repo, from);
  if (!tip) throw new Error(`${from} is not a commit in ${repo}`);

  // the sources, oldest first: {version, files: [{path, blob | text}]}
  const commits = lines(git(repo, ['log', '--first-parent', '--format=%H', tip, '--', SKILL])).reverse();
  const sources = [];
  const blobIds = new Set();
  for (const c of commits) {
    const files = lines(git(repo, ['ls-tree', '-r', c, '--', SKILL])).map((l) => {
      const tab = l.indexOf('\t');
      return { path: l.slice(tab + 1), blob: l.slice(0, tab).split(' ')[2] };
    });
    for (const f of files) if (wanted(f.path) || f.path === `${SKILL}/SKILL.md`) blobIds.add(f.blob);
    sources.push({ files });
  }
  const blobs = readBlobs(repo, [...blobIds]);
  const textOf = (f) => (f.text !== undefined ? f.text : blobs.get(f.blob));
  let lastVersion = 1;
  for (const s of sources) {
    const skillMd = s.files.find((f) => f.path === `${SKILL}/SKILL.md`);
    const m = skillMd ? VERSION.exec(textOf(skillMd)) : null;
    s.version = m ? Number(m[1]) : lastVersion;
    lastVersion = s.version;
  }

  // templates: (path, sha256) -> entry; the earliest sighting wins
  const templates = {};
  const texts = new Map();
  const seen = new Set();
  for (const s of sources) {
    for (const f of s.files) {
      if (!f.path.startsWith(`${SKILL}/templates/`) || /\.test\./.test(f.path)) continue;
      const key = `${f.path}\0${f.blob || ''}`;
      if (f.blob && seen.has(key)) continue;
      if (f.blob) seen.add(key);
      const rel = f.path.slice(SKILL.length + 1);
      const kind = kindOf(rel);
      const text = norm(textOf(f));
      if (!kind || !text.includes('[B]')) continue;
      const sha = sha256(text);
      templates[rel] = templates[rel] || {};
      if (templates[rel][sha]) continue;
      texts.set(`${rel}\0${sha}`, text);
      const x = extractBindings(text, { kind });
      const functions = {};
      for (const [name, source] of Object.entries(x.functions)) functions[name] = sha256(source);
      templates[rel][sha] = {
        defaults: x.values,
        functions,
        gates: x.gates,
        maskedSha: maskedSha(text, kind),
        unparsed: x.unparsed.map((u) => u.name || `line ${u.line}`),
        first: s.version,
        // DEC-72, DEC-73: the token rule's baseline, as extract gives it
        counts: x.tokens.counts,
        escape: x.tokens.escape,
      };
    }
  }
  const sorted = {};
  for (const rel of Object.keys(templates).sort()) {
    sorted[rel] = {};
    for (const sha of Object.keys(templates[rel]).sort()) sorted[rel][sha] = templates[rel][sha];
  }

  // grants: the versions each normalized grant line is present in
  const grantSources = new Map();
  const grantsOfBlob = new Map();
  const present = new Map(); // text -> Set of versions
  const sourceSets = [];
  for (const s of sources) {
    const set = new Set();
    for (const f of s.files) {
      if (!wanted(f.path)) continue;
      const cacheKey = f.blob || null;
      let found = cacheKey ? grantsOfBlob.get(cacheKey) : undefined;
      if (!found) {
        found = [];
        norm(textOf(f)).split('\n').forEach((line, i) => {
          if (!line.includes('Grant:')) return;
          const g = grantOf(line);
          if (g) found.push({ g, line: i + 1 });
        });
        if (cacheKey) grantsOfBlob.set(cacheKey, found);
      }
      for (const { g, line } of found) {
        set.add(g);
        if (!grantSources.has(g)) grantSources.set(g, { file: f.path, line, first: s.version });
      }
    }
    for (const g of set) {
      if (!present.has(g)) present.set(g, new Set());
      present.get(g).add(s.version);
    }
    sourceSets.push(set);
  }
  const versions = sources.map((s) => s.version);
  const now = sourceSets[sourceSets.length - 1];
  const grants = [...present.keys()].sort().map((text) => {
    const vs = [...present.get(text)];
    const first = Math.min(...vs);
    let removed = null;
    if (!now.has(text)) {
      const last = Math.max(...vs);
      const later = versions.filter((v) => v > last);
      removed = later.length ? Math.min(...later) : last + 1;
    }
    return { text, first, removed };
  });

  const history = { schema: 1, builtFrom: tip, grants, templates: sorted };
  return { history, grantSources, texts };
}

// JSON with every non-ASCII character written as a \u escape: the file stays ASCII, parses the same.
const ascii = (json) => json.replace(/[\u0080-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);

/** The bytes history.json is written as: indented by one unless that passes 300 KB. */
export function serialize(history) {
  const indented = `${ascii(JSON.stringify(history, null, 1))}\n`;
  return Buffer.byteLength(indented) <= LIMIT ? indented : `${ascii(JSON.stringify(history))}\n`;
}

function main(argv) {
  const committed = resolve(HERE, 'history.json');
  const opts = { repo: resolve(HERE, '..', '..', '..', '..'), from: null, out: committed };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--repo' || a === '--from' || a === '--out') {
      if (i + 1 >= argv.length) throw new Error(`${a} needs a value`);
      opts[a.slice(2)] = argv[(i += 1)];
    } else if (a === '--help' || a === '-h') {
      process.stdout.write('usage: node build-history.mjs [--repo <dir>] [--from <commit>] [--out <file>]\n');
      return 0;
    } else {
      throw new Error(`unknown argument: ${a}`);
    }
  }
  if (!opts.from && existsSync(committed)) opts.from = JSON.parse(readFileSync(committed, 'utf8')).builtFrom;
  const { history } = buildHistory({ repo: opts.repo, from: opts.from });
  const text = serialize(history);
  writeFileSync(opts.out, text);
  const entries = Object.values(history.templates).reduce((n, byPath) => n + Object.keys(byPath).length, 0);
  const bytes = Buffer.byteLength(text);
  process.stdout.write(`build-history: ${Object.keys(history.templates).length} templates, ${entries} texts, ${history.grants.length} grants, ${bytes} bytes${bytes > LIMIT ? ' (OVER 300 KB)' : ''} -> ${opts.out}\n`);
  return bytes > LIMIT ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`build-history: ${error.message}\n`);
    process.exitCode = 2;
  }
}
