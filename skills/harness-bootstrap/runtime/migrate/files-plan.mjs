// harness-bootstrap migrate: the files half of the dry-run plan. It says which copied harness files the
// runtime now provides, which files stay, the project's own git hooks (N8, T2), the project-level hook
// entries in settings files (N7), the Grant: lines (DEC-16), the registry rows in flight and the
// .gitignore daily line and the upstream notes file. It only reads: its one spawn is
// `git -C <top> config --get core.hooksPath`.
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { grantOf, grantsPresentIn, normalizeGrant } from './history.mjs';

export const MANIFEST_PATH = '.agents/harness-manifest.json';
export const ZCODE_CONFIG = '.zcode/config.json';
export const SETTINGS_FILES = ['.claude/settings.json', '.codex/hooks.json', ZCODE_CONFIG];
export const HARNESS_HOOKS = ['command-guard', 'edit-guard', 'context-budget', 'session-resume', 'leftover-processes'];
export const STUB_HOOKS = ['pre-commit', 'pre-merge-commit', 'reference-transaction', 'pre-push'];
export const V14_GRANT = 'Grant: merge when green \u00b7 push after merge \u00b7 recommendation on reversible cards \u00b7 Gate 1 on its recommendation';
// The v14 rules block cites this file; migrate creates it when missing and keeps an existing one as it is.
export const UPSTREAM_NOTES = 'docs/harness/upstream-notes.md';
export const UPSTREAM_NOTES_TEXT = [
  '# Upstream notes',
  '',
  '<!-- one line per harness problem: - YYYY-MM-DD | <unit id or none> | <what happened> | evidence: <...> | cost: <n>h or $<n> or none | where: template or bindings -->',
  '',
].join('\n');
const DEFAULT_STATE_DIR = 'docs/plans'; // the state file's format default (scope-guard.md: docs/plans/<unit>.state.md)
const PMS = new Set(['npm', 'pnpm', 'yarn', 'bun']);
const RESERVED = new Set(['if', 'then', 'else', 'elif', 'fi', 'do', 'done', 'while', 'until', '!', '{', '}', '(', ')', 'time', 'exec', 'command']);
const PLACEHOLDER = /^(?:-|n\/a|none|\u2014)$/i;
const UNIT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)?$/;
const OUR_HOOK = new RegExp(`(?:^|[\\s=;&|(])([^\\s=;&|()]*?)\\.claude/hooks/(?:${HARNESS_HOOKS.join('|')})\\.(?:mjs|cjs|js)(?=$|[\\s;&|)])`);

const norm = (text) => String(text).replace(/\r\n?/g, '\n');
const byteOrder = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b));
const sortPaths = (list) => [...new Set(list)].sort(byteOrder);
const toPosix = (p) => p.split(sep).join('/');
const cmpBy = (...keys) => (a, b) => {
  for (const k of keys) {
    const x = a[k];
    const y = b[k];
    if (x === y) continue;
    if (typeof x === 'number' && typeof y === 'number') return x - y;
    return byteOrder(String(x ?? ''), String(y ?? ''));
  }
  return 0;
};

/** A repository-relative path that stays inside the repository, in POSIX form, or null. */
function safeRel(p) {
  if (typeof p !== 'string' || p === '' || isAbsolute(p) || p.includes('\0')) return null;
  const parts = p.replace(/\\/g, '/').split('/').filter((s) => s !== '' && s !== '.');
  if (!parts.length || parts.includes('..')) return null;
  return parts.join('/');
}

function lstatOf(file) {
  try {
    return lstatSync(file);
  } catch {
    return null;
  }
}

function readText(file) {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

/**
 * Every file under `top` (POSIX paths, relative): `.git` and `node_modules` left out at any depth, and
 * a nested checkout (a directory other than top holding a `.git` entry, e.g. a linked worktree) left
 * whole. A symbolic link is listed and never followed.
 */
export function walkFiles(top) {
  const out = [];
  const visit = (dir, rel) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name === '.git' || e.name === 'node_modules') continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      const abs = join(dir, e.name);
      if (e.isDirectory()) {
        if (existsSync(join(abs, '.git'))) continue;
        visit(abs, r);
      } else if (e.isFile() || e.isSymbolicLink()) {
        out.push(r);
      }
    }
  };
  visit(top, '');
  return out.sort(byteOrder);
}

// ---- shell lines -------------------------------------------------------------------------------

/**
 * The simple commands of one shell line: [{start, end}] offsets into `line`, split on unquoted `&&`,
 * `||`, `;`, `|` and `&`, and cut at an unquoted `#` that starts a word.
 */
export function simpleCommands(line) {
  const out = [];
  let start = 0;
  let i = 0;
  let wordStart = true;
  const push = (end) => out.push({ start, end });
  while (i < line.length) {
    const c = line[i];
    if (c === "'") {
      const j = line.indexOf("'", i + 1);
      i = j < 0 ? line.length : j + 1;
      wordStart = false;
      continue;
    }
    if (c === '"') {
      i += 1;
      while (i < line.length && line[i] !== '"') i += line[i] === '\\' ? 2 : 1;
      i += 1;
      wordStart = false;
      continue;
    }
    if (c === '\\') {
      i += 2;
      wordStart = false;
      continue;
    }
    if (c === '#' && wordStart) {
      push(i);
      return out.filter((s) => line.slice(s.start, s.end).trim() !== '');
    }
    const two = line.slice(i, i + 2);
    if (two === '&&' || two === '||') {
      push(i);
      i += 2;
      start = i;
      wordStart = true;
      continue;
    }
    if (c === ';' || c === '|') {
      push(i);
      i += 1;
      start = i;
      wordStart = true;
      continue;
    }
    // `&` alone runs in the background; `>&`, `&>` and `<&` are redirections
    if (c === '&' && line[i - 1] !== '>' && line[i - 1] !== '<' && line[i + 1] !== '>') {
      push(i);
      i += 1;
      start = i;
      wordStart = true;
      continue;
    }
    wordStart = c === ' ' || c === '\t' || c === '(' || c === '{';
    i += 1;
  }
  push(line.length);
  return out.filter((s) => line.slice(s.start, s.end).trim() !== '');
}

/** Words of a simple command, quotes removed (a quoted word keeps its spaces). */
function words(text) {
  const out = [];
  let i = 0;
  while (i < text.length) {
    while (i < text.length && /\s/.test(text[i])) i += 1;
    if (i >= text.length) break;
    let w = '';
    while (i < text.length && !/\s/.test(text[i])) {
      const c = text[i];
      if (c === "'") {
        const j = text.indexOf("'", i + 1);
        const end = j < 0 ? text.length : j;
        w += text.slice(i + 1, end);
        i = end + 1;
      } else if (c === '"') {
        i += 1;
        while (i < text.length && text[i] !== '"') {
          if (text[i] === '\\' && i + 1 < text.length) i += 1;
          w += text[i];
          i += 1;
        }
        i += 1;
      } else if (c === '\\' && i + 1 < text.length) {
        w += text[i + 1];
        i += 2;
      } else {
        w += c;
        i += 1;
      }
    }
    out.push(w);
  }
  return out;
}

/** A simple command with its leading reserved words (`if`, `!`, `then`, ...) taken off: {cmd, words}. */
function bare(line, seg) {
  let text = line.slice(seg.start, seg.end);
  for (;;) {
    const m = /^\s*(\S+)(\s+|$)/.exec(text);
    if (!m || !RESERVED.has(m[1])) break;
    text = text.slice(m[0].length);
  }
  const cmd = text.trim().replace(/\s*[)}]+$/, '').trim();
  return { cmd, words: words(cmd) };
}

const isRedirect = (w) => /^(?:\d*|&)(?:>>?|<<?|>&|<&|&>)/.test(w);

/** The words that are arguments: assignments before the command and redirections (with their target) left out. */
function argv(ws) {
  const out = [];
  let i = 0;
  while (i < ws.length && /^[A-Za-z_]\w*=/.test(ws[i]) && !out.length) i += 1;
  for (; i < ws.length; i += 1) {
    const w = ws[i];
    if (isRedirect(w)) {
      if (/^(?:\d*|&)(?:>>?|<<?|>&|<&|&>)$/.test(w)) i += 1; // the target is the next word
      continue;
    }
    out.push(w);
  }
  return out;
}

const squash = (s) => String(s).trim().replace(/\s+/g, ' ');

/** Whether argv runs the full suite by T2's package-manager form: `<pm> test` or `<pm> run test`, flags only after. */
function pmTest(av) {
  if (!PMS.has(av[0])) return false;
  let rest;
  if (av[1] === 'test') rest = av.slice(2);
  else if (av[1] === 'run' && av[2] === 'test') rest = av.slice(3);
  else return false;
  return rest.every((w) => w.startsWith('-'));
}

/** T2 lines of a hook: [{line, cmd}], 1-based, each a simple command that runs the full suite. */
export function fullSuiteLines(text, fullCmds = []) {
  const gates = fullCmds.map(squash).filter(Boolean);
  const out = [];
  norm(text).split('\n').forEach((line, i) => {
    if (/^\s*#/.test(line)) return;
    const flat = squash(line);
    const seen = new Set();
    for (const g of gates) {
      // a gate command may itself hold `|` or `&&`: matched on the whole line, at word edges
      const at = flat.indexOf(g);
      const before = at > 0 ? flat[at - 1] : ' ';
      const after = flat[at + g.length] ?? ' ';
      if (at >= 0 && /[\s;&|(!{]/.test(before) && /[\s;&|)}]/.test(after) && !seen.has(g)) {
        seen.add(g);
        out.push({ line: i + 1, cmd: g });
      }
    }
    for (const seg of simpleCommands(line)) {
      const { cmd, words: ws } = bare(line, seg);
      if (!cmd || seen.has(squash(cmd))) continue;
      if (gates.includes(squash(cmd))) continue; // already listed above
      if (pmTest(argv(ws))) out.push({ line: i + 1, cmd });
    }
  });
  return out;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Lines of a hook that run a provided file: [{line, cmd}], 1-based. A provided path counts at a path
 * edge (`.githooks/harness-guard.sh`, `./scripts/x.mjs`, `"$ROOT/scripts/x.mjs"`); a provided file in the
 * hook's own directory also counts by its base name after `$(dirname "$0")/` or a variable.
 */
export function guardCallLines(text, provided, hooksDir) {
  // what may stand before a path: nothing, `./`, a variable (`$ROOT/`, `${ROOT}/`, `"$ROOT"/`) or a
  // command substitution (`$(git rev-parse --show-toplevel)/`); never another directory name
  const lead = '(?:^|[\\s"\'=(])(?:\\./|\\$\\{?[A-Za-z_]\\w*\\}?"?/|\\$\\([^)]*\\)"?/)?';
  const tail = '(?=$|[\\s"\';&|)])';
  const res = provided.map((p) => {
    const alts = [`${lead}${escapeRe(p)}${tail}`];
    if (hooksDir && p.startsWith(`${hooksDir}/`) && !p.slice(hooksDir.length + 1).includes('/')) {
      const base = escapeRe(p.slice(hooksDir.length + 1));
      alts.push(`(?:\\$\\([^)]*\\)|\\$\\{?[A-Za-z_]\\w*\\}?|\\$\\{0%/\\*\\})"?/${base}${tail}`);
    }
    return new RegExp(alts.join('|'));
  });
  const out = [];
  norm(text).split('\n').forEach((line, i) => {
    if (/^\s*#/.test(line)) return;
    for (const seg of simpleCommands(line)) {
      const part = line.slice(seg.start, seg.end);
      if (res.some((re) => re.test(part))) out.push({ line: i + 1, cmd: bare(line, seg).cmd });
    }
  });
  return out;
}

// ---- settings ----------------------------------------------------------------------------------

/**
 * Whether a hook command runs one of the five harness hooks under the project's `.claude/hooks/` (N7):
 * the path bare or relative (`./`), behind any project-dir variable (`$CLAUDE_PROJECT_DIR`,
 * `${ZCODE_PROJECT_DIR}`) or the repository's absolute path, quoted or not. A path under the home
 * directory (`~/`, `$HOME/`) is the owner's own hook and stays.
 */
export function isHarnessHookCommand(command, top = null) {
  const flat = String(command).replace(/["']/g, '');
  const re = new RegExp(OUR_HOOK.source, 'g');
  let m;
  while ((m = re.exec(flat)) !== null) {
    const prefix = m[1];
    if (prefix === '' || prefix === './') return true;
    if (/^\$(?:\{[A-Za-z_]\w*\}|[A-Za-z_]\w*)\/$/.test(prefix) && !/^\$\{?HOME\}?\/$/.test(prefix)) return true;
    if (top && (prefix === `${top}/` || prefix === `${toPosix(top)}/`)) return true;
  }
  return false;
}

/** Each hook command of a settings object: [{event, command}]. `hooks.events` (ZCode) or `hooks` (Claude Code, Codex). */
function hookCommands(obj) {
  const root = obj && typeof obj === 'object' ? obj.hooks : null;
  if (!root || typeof root !== 'object' || Array.isArray(root)) return [];
  const events = root.events && typeof root.events === 'object' && !Array.isArray(root.events) ? root.events : root;
  const out = [];
  for (const [event, groups] of Object.entries(events)) {
    if (!Array.isArray(groups)) continue;
    for (const g of groups) {
      if (!g || typeof g !== 'object') continue;
      const list = Array.isArray(g.hooks) ? g.hooks : [g];
      for (const h of list) if (h && typeof h.command === 'string') out.push({ event, command: h.command });
    }
  }
  return out;
}

// ---- registry and state files --------------------------------------------------------------------

const cellsOf = (line) => (/^\s*\|/.test(line) ? line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim()) : null);
const isSep = (line) => /^\s*\|[\s:|-]*-[\s:|-]*$/.test(line);
const trimCell = (v) => String(v ?? '').replace(/^[\s`]+|[\s`]+$/g, '');

/** The table between `<!-- harness:<name> -->` and its end marker, read as session-resume reads it. */
function section(text, name) {
  const lines = norm(text).split('\n');
  const begin = lines.findIndex((l) => l.includes(`<!-- harness:${name} -->`));
  const end = lines.findIndex((l, i) => i > begin && l.includes(`<!-- /harness:${name} -->`));
  if (begin < 0 || end < 0) return null;
  const above = begin >= 2 && isSep(lines[begin - 1]) && cellsOf(lines[begin - 2]) ? lines[begin - 2] : null;
  const body = lines.slice(begin + 1, end).filter((l) => cellsOf(l));
  const at = body.findIndex((l, i) => i + 1 < body.length && isSep(body[i + 1]));
  const header = at >= 0 ? body[at] : above;
  const rows = body.filter((l, i) => i !== at && !isSep(l)).map(cellsOf);
  return { header: header ? cellsOf(header).map((c) => trimCell(c).toLowerCase()) : null, rows };
}

function cellBy(header, cells, ...names) {
  const i = header.findIndex((h) => names.some((n) => h === n || h.startsWith(`${n} `)));
  return i >= 0 ? trimCell(cells[i]) : '';
}

const finished = (v) => /^(?:done|dropped)\b/i.test(String(v ?? '').trim());

/**
 * The registry's rows in flight: the active table's rows numbered 1 or more, then the parked table's
 * rows, each left out when its Step or Status cell says done or dropped. [{unit, branch, worktree, state}]
 * plus `problems` for a table with no header row.
 */
export function rowsInFlight(text) {
  const rows = [];
  const problems = [];
  const active = section(text, 'active');
  for (const cells of active?.rows ?? []) {
    if (!/^[1-9][0-9]*$/.test((cells[0] ?? '').replace(/\s/g, ''))) continue;
    if (!active.header) {
      problems.push('registry: the active table has no header row; its held rows cannot be read');
      break;
    }
    rows.push({ header: active.header, cells });
  }
  const parked = section(text, 'parked');
  if (parked && parked.rows.length && !parked.header) problems.push('registry: the parked table has no header row');
  for (const cells of parked?.header ? parked.rows : []) rows.push({ header: parked.header, cells });
  const out = [];
  for (const { header, cells } of rows) {
    const unit = cellBy(header, cells, 'unit', 'task');
    if (!unit || PLACEHOLDER.test(unit)) continue;
    if (finished(cellBy(header, cells, 'step')) || finished(cellBy(header, cells, 'status'))) continue;
    const branch = cellBy(header, cells, 'branch');
    const wt = cellBy(header, cells, 'worktree').split(/\s/)[0].split('\u00b7')[0];
    out.push({
      unit,
      branch: branch && !PLACEHOLDER.test(branch) ? branch : null,
      worktree: wt && !PLACEHOLDER.test(wt) ? wt : '',
      state: cellBy(header, cells, 'state', 'state file'),
    });
  }
  return { rows: out, problems };
}

/** The first `Grant:` header line's value of a state file (before its first `##`), or null. */
export function stateGrant(text) {
  for (const line of norm(text).split('\n')) {
    if (/^##\s/.test(line)) break;
    const m = /^\s*Grant:(.*)$/.exec(line);
    if (m) return m[1].trim() || null;
  }
  return null;
}

// ---- the plan ------------------------------------------------------------------------------------

function gitHooksPath(top) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (!k.startsWith('GIT_') || /^GIT_CONFIG_(GLOBAL|NOSYSTEM|SYSTEM)$/.test(k) || k === 'GIT_CEILING_DIRECTORIES') env[k] = v;
  }
  const r = spawnSync('git', ['-C', top, 'config', '--get', 'core.hooksPath'], {
    env, encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (r.error || r.status !== 0) return null;
  const v = r.stdout.trim();
  return v || null;
}

/** The hooks directory relative to top, from core.hooksPath (or `.githooks` when unset and present). */
function hooksDirOf(top, hooksPath, blocked) {
  if (hooksPath === null) {
    const st = lstatOf(join(top, '.githooks'));
    return st && st.isDirectory() ? '.githooks' : null;
  }
  let p = hooksPath.replace(/\/+$/, '');
  if (p.startsWith('~')) {
    blocked.push(`core.hooksPath is outside the repository: ${hooksPath}`);
    return null;
  }
  if (isAbsolute(p)) {
    let realTop = top;
    let realP = p;
    try { realTop = realpathSync(top); } catch { /* keep */ }
    try { realP = realpathSync(p); } catch { /* keep */ }
    const rel = relative(realTop, realP);
    if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
      blocked.push(`core.hooksPath is outside the repository: ${hooksPath}`);
      return null;
    }
    p = toPosix(rel);
  }
  const rel = safeRel(p);
  if (rel === null) {
    blocked.push(`core.hooksPath is outside the repository: ${hooksPath}`);
    return null;
  }
  const st = lstatOf(join(top, rel));
  return st && st.isDirectory() ? rel : null;
}

/** The merge blocks' line ranges (0-based, exclusive of the markers) in a text. */
function mergeBlockLines(lines) {
  const inside = new Set();
  let open = -1;
  lines.forEach((l, i) => {
    if (l.trim() === '<!-- harness:begin merge -->' && open < 0) open = i;
    else if (l.trim() === '<!-- harness:end merge -->' && open >= 0) {
      for (let k = open + 1; k < i; k += 1) inside.add(k);
      open = -1;
    }
  });
  return inside;
}

/**
 * The files plan (see 05b): { hooksPath, provided, missing, kept, ownHooks, settings, grants, heldRows,
 * gitignore, upstreamNotes, blocked }. All paths relative to top, lists sorted in byte order. Reads only.
 */
export function planFiles({ top, manifest, history, gates = [], registry = '.claude/registry.md', stateDir = null }) {
  const blocked = [];
  const entries = Array.isArray(manifest?.entries) ? manifest.entries : [];
  if (!Array.isArray(manifest?.entries)) blocked.push('manifest has no entries list');

  // provided and missing
  const provided = [];
  const missing = [];
  for (const e of entries) {
    if (!e || typeof e.template !== 'string' || e.block !== undefined) continue;
    const rel = safeRel(e.path);
    if (rel === null) {
      blocked.push(`manifest path outside the repository: ${String(e.path)}`);
      continue;
    }
    if (rel === UPSTREAM_NOTES) continue; // never deleted: migrate keeps it, or creates it when missing
    const st = lstatOf(join(top, rel));
    if (st && !st.isDirectory()) provided.push(rel);
    else missing.push(rel);
  }
  const providedSet = new Set(provided);

  // kept
  const all = walkFiles(top);
  const notKept = new Set([...providedSet, MANIFEST_PATH, ZCODE_CONFIG]);
  const kept = all.filter((f) => !notKept.has(f));

  // own git hooks
  const hooksPath = gitHooksPath(top);
  const hooksDir = hooksDirOf(top, hooksPath, blocked);
  const fullCmds = (gates || []).filter((g) => g && g.mode === 'full' && typeof g.cmd === 'string').map((g) => g.cmd);
  const ownHooks = [];
  if (hooksDir !== null) {
    const sorted = [...providedSet].sort(byteOrder);
    for (const ent of readdirSync(join(top, hooksDir), { withFileTypes: true })) {
      if (!(ent.isFile() || ent.isSymbolicLink()) || ent.name.endsWith('.sample')) continue;
      const path = `${hooksDir}/${ent.name}`;
      if (providedSet.has(path)) continue;
      const text = readText(join(top, path)) ?? '';
      const stub = STUB_HOOKS.includes(ent.name);
      ownHooks.push({
        name: ent.name, path, stubPath: stub, movesTo: stub ? `.githooks/${ent.name}.local` : null,
        fullSuite: fullSuiteLines(text, fullCmds),
        guardCalls: guardCallLines(text, sorted, hooksDir),
      });
    }
    ownHooks.sort(cmpBy('path'));
  }

  // settings
  const remove = [];
  const keep = [];
  for (const file of SETTINGS_FILES) {
    const text = readText(join(top, file));
    if (text === null) continue;
    let obj;
    try {
      obj = JSON.parse(text);
    } catch {
      blocked.push(`invalid JSON ${file}`);
      continue;
    }
    const seen = new Set();
    for (const { event, command } of hookCommands(obj)) {
      const key = `${event}\0${command}`;
      if (seen.has(key)) continue;
      seen.add(key);
      (isHarnessHookCommand(command, top) ? remove : keep).push({ file, event, command });
    }
  }
  remove.sort(cmpBy('file', 'event', 'command'));
  keep.sort(cmpBy('file', 'event', 'command'));

  // rows in flight
  const heldRows = [];
  const regRel = safeRel(registry);
  const regText = regRel === null ? null : readText(join(top, regRel));
  if (regText !== null) {
    const { rows, problems } = rowsInFlight(regText);
    blocked.push(...problems);
    const keptSet = new Set(all);
    for (const row of rows) {
      let stateFile = null;
      if (UNIT_ID.test(row.unit) && !row.unit.includes('..')) {
        const wt = row.worktree && row.worktree !== 'main' && row.worktree !== '.' ? safeRel(row.worktree) : '';
        const base = wt ? `${wt}/` : '';
        const candidates = [];
        const named = row.state ? safeRel(row.state) : null;
        if (named) candidates.push(named);
        if (stateDir) candidates.push(`${base}${safeRel(stateDir) ?? ''}/${row.unit}.state.md`.replace(/^\//, ''));
        else candidates.push(`${base}${DEFAULT_STATE_DIR}/${row.unit}.state.md`);
        stateFile = candidates.find((c) => {
          const st = lstatOf(join(top, c));
          return st && st.isFile();
        }) ?? null;
        if (stateFile === null && !stateDir) {
          // the bound STATE_DIR is unknown: one file of that name anywhere in the tree
          const name = `${row.unit}.state.md`;
          const hits = [...keptSet].filter((f) => f === name || f.endsWith(`/${name}`));
          if (hits.length === 1) stateFile = hits[0];
        }
      }
      const text = stateFile === null ? null : readText(join(top, stateFile));
      heldRows.push({ unit: row.unit, branch: row.branch, stateFile, grant: text === null ? null : stateGrant(text) });
    }
    heldRows.sort(cmpBy('unit', 'branch'));
  }

  // grants
  const defaults = new Set(grantsPresentIn(history, 10, 13).map((t) => normalizeGrant(t)));
  const v14 = normalizeGrant(V14_GRANT);
  const stateFiles = new Set(heldRows.map((r) => r.stateFile).filter(Boolean));
  const grantFiles = sortPaths([...kept.filter((f) => f.endsWith('.md')), ...stateFiles]);
  const grants = [];
  for (const file of grantFiles) {
    const st = lstatOf(join(top, file));
    if (!st || !st.isFile()) continue;
    const text = readText(join(top, file));
    if (text === null) continue;
    const lines = norm(text).split('\n');
    const inMerge = mergeBlockLines(lines);
    const held = stateFiles.has(file);
    lines.forEach((line, i) => {
      const g = grantOf(line);
      if (g === null) return;
      const eligible = held || inMerge.has(i);
      const action = eligible && g !== v14 && defaults.has(g) ? 'REWRITE' : 'KEEP';
      grants.push({ file, line: i + 1, text: line, action });
    });
  }

  // .gitignore
  const gi = readText(join(top, '.gitignore'));
  const hasDaily = gi !== null && norm(gi).split('\n').some((l) => /^\/?\.agents\/harness\/daily\/?$/.test(l.trim()));

  // the upstream notes file: anything at the path counts as there; only a regular file may stand there
  const notesSt = lstatOf(join(top, UPSTREAM_NOTES));
  if (notesSt && !notesSt.isFile()) blocked.push(`${UPSTREAM_NOTES} is not a regular file`);

  return {
    hooksPath,
    provided: sortPaths(provided),
    missing: sortPaths(missing),
    kept,
    ownHooks,
    settings: { remove, keep },
    grants,
    heldRows,
    gitignore: { file: '.gitignore', hasDaily },
    upstreamNotes: { file: UPSTREAM_NOTES, exists: notesSt !== null },
    blocked: [...new Set(blocked)].sort(byteOrder),
  };
}
