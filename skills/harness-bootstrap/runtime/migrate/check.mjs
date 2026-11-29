// harness-bootstrap migrate: `harness migrate --check`, the test of a migrated repository (v14). It checks,
// in order: the bindings, the project rules (DEC-43: function rules in the newest snapshot's old command-guard
// are rewritten as bindings.command-guard.EXTRA_RULES), the refused bindings (DEC-66, DEC-67: what every
// apply on this host bound by hand or left unread), the manifest gone, the four stubs, core.hooksPath
// (DEC-39: the own .githooks written absolute, or
// husky's .husky/_ with each hook husky wraps calling its stub), no harness copy left, no hook
// entry of ours left, no own git hook that runs a harness file that is gone, the project page, AGENTS.md's blocks, the .gitignore daily line, the upstream notes
// and the own-agent copies. Each line is `MIGRATE check OK|DIFF|FAIL|SKIP <what>`; the last is `MIGRATE READY`
// or `MIGRATE BLOCKED <the first FAIL's what>`. DIFF and SKIP never block. It only reads: its one spawn is git.
// guardChecks runs only the bindings, stubs, core.hooksPath and own-hook checks, for harness guard check and audit.
// C2 (DEC-53, DEC-56): the checks of what git runs read the directory `git rev-parse --path-format=absolute
// --git-path hooks` names at top, so a linked worktree checks its main checkout's stubs. A1: each hook git ran
// from the common dir's hooks must still run through its forwarder in .githooks.
import { spawnSync } from 'node:child_process';
import { accessSync, closeSync, constants as fsConstants, lstatSync, openSync, readdirSync, readFileSync, readSync, realpathSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { revive, validateBindings } from '../lib/bindings.mjs';
import { stubsState, STUB_NAMES } from '../stubs/index.mjs';
import { OWN_AGENTS } from '../install/copy.mjs';
import { AGENTS_KEEP, lineCount, PAGE, PAGE_MAX_LINES, POINTER_BLOCK, PROCESS } from './checklist.mjs';
import { bindingTaken, fieldParts, oneLine } from './bindings-plan.mjs';
import { extractBindings } from './extract.mjs';
import {
  carryTarget, commonHooksDir, gitRunHooksDir, guardCallLines, huskyRunsStub, hooksPathKind, HUSKY_DIR, isGuardCopy, isHarnessHookCommand,
  LOCAL_STUBS, mainHooksPath, MANIFEST_PATH, missingNodeTests, pathRefs, runnableHooks, SETTINGS_FILES, shownPath, UPSTREAM_NOTES,
} from './files-plan.mjs';
import { templateTests } from './held.mjs';
import { loadHistory } from './history.mjs';

export const HARNESS_JSON = '.agents/harness.json';
const HOOKS_DIR = '.githooks';
// The page names its three parts by heading (R3, PROPOSED); each regex is tested on one line.
export const PAGE_HEADINGS = {
  plan: /^#{1,6}\s+plan\b/i,
  ids: /^#{1,6}\s+ids\b/i,
  'product rules': /^#{1,6}\s+product rules\b/i,
};
// R4: a harness copy without the header line, found by its path.
export const COPY_PATHS = [MANIFEST_PATH, '.agents/harness-models.json', 'scripts/lib/review-gate.golden.json'];
const COPY_EXT = /\.(?:mjs|js|cjs|sh|json)$/;
// A copy's header: every template since the first carries `harness-bootstrap <name> (generated YYYY-MM-DD)` in its
// first lines, the date filled in at install. The bare word is no mark: a product file may name the skill (js.19).
const COPY_MARK = /harness-bootstrap\b[^\n]*\(generated\b[^)\n]*\)/;
const BEGIN = /<!--\s*harness:begin\s+(\S+)\s*-->/;
const END = /<!--\s*harness:end\s+(\S+)\s*-->/;
const DAILY = new Set(['.agents/harness/daily', '.agents/harness/daily/', '/.agents/harness/daily', '/.agents/harness/daily/']);

// C6 (B-4): one physical line, every line break and control character escaped (bindings-plan.mjs)
const one = oneLine;
const abs = (top, rel) => join(top, ...rel.split('/'));
const byteOrder = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b));
const norm = (text) => text.replace(/\r\n/g, '\n');

function lstatOf(file) {
  try {
    return lstatSync(file);
  } catch {
    return null;
  }
}

function isFile(file) {
  const st = lstatOf(file);
  return Boolean(st && st.isFile());
}

function readText(file) {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

/** The first `n` lines of a regular file, read from at most its first 64 KiB. */
function headLines(file, n) {
  let fd;
  try {
    fd = openSync(file, 'r');
    const buf = Buffer.alloc(65536);
    const got = readSync(fd, buf, 0, buf.length, 0);
    return buf.subarray(0, got).toString('utf8').split('\n').slice(0, n).join('\n');
  } catch {
    return '';
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/**
 * git --no-optional-locks -C top with the GIT_* environment dropped (as files-plan.mjs runs it) and
 * GIT_OPTIONAL_LOCKS=0: no git it runs refreshes the index or takes an optional lock.
 */
function git(top, args) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (!k.startsWith('GIT_') || /^GIT_CONFIG_(GLOBAL|NOSYSTEM|SYSTEM)$/.test(k) || k === 'GIT_CEILING_DIRECTORIES') env[k] = v;
  }
  env.GIT_OPTIONAL_LOCKS = '0';
  const r = spawnSync('git', ['--no-optional-locks', '-C', top, ...args], {
    env, encoding: 'utf8', timeout: 30000, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
  });
  return { status: r.error ? null : r.status, stdout: r.stdout || '', stderr: (r.error && r.error.message) || r.stderr || '' };
}

/** Every `command` string in a JSON value, at any depth. */
function commandsOf(value, out = []) {
  if (Array.isArray(value)) value.forEach((v) => commandsOf(v, out));
  else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (k === 'command' && typeof v === 'string') out.push(v);
      else commandsOf(v, out);
    }
  }
  return out;
}

const parseJson = (text) => JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);

// ---- the checks: each pushes {status, what} through r() --------------------------------------------

function checkBindings(top, r) {
  const text = readText(abs(top, HARNESS_JSON));
  if (text === null) return r('FAIL', `bindings ${HARNESS_JSON} missing`);
  let obj;
  try {
    obj = parseJson(text);
  } catch (error) {
    return r('FAIL', `bindings ${HARNESS_JSON} does not parse: ${error.message}`);
  }
  const problems = validateBindings(obj, text);
  if (problems.length) return r('FAIL', `bindings ${problems.join('; ')}`);
  return r('OK', `bindings ${HARNESS_JSON}`);
}

const PROJECT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const SNAPSHOT_DIR = /^(\d{8}-\d{6})(?:-(\d+))?$/;
const OLD_GUARD = '.claude/hooks/command-guard.mjs';

/** Every snapshot under `dir` as {dir, stamp, n}, oldest first (by stamp, then by suffix as a number, none = 1). */
function snapshotEntries(dir) {
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names.map((n) => SNAPSHOT_DIR.exec(n)).filter(Boolean)
    .map((m) => ({ dir: join(dir, m[0]), stamp: m[1], n: m[2] === undefined ? 1 : Number(m[2]) }))
    .sort((a, b) => (a.stamp < b.stamp ? -1 : a.stamp > b.stamp ? 1 : a.n - b.n));
}

/** Every snapshot directory under `dir`, oldest first. */
function snapshotDirs(dir) {
  return snapshotEntries(dir).map((s) => s.dir);
}

/**
 * The repository a snapshot's index.json names (its string `top`), or null when index.json is not a regular
 * file (lstat), does not parse or names none.
 */
function snapshotTop(dir) {
  const file = join(dir, 'index.json');
  if (!isFile(file)) return null;
  try {
    const index = parseJson(readFileSync(file, 'utf8'));
    return index && typeof index === 'object' && typeof index.top === 'string' ? index.top : null;
  } catch {
    return null;
  }
}

/**
 * B-1, B-3 (fx4a2 r2): every snapshot of the repository at top on this host, under any project name: each
 * snapshot dir of each <harnessHome>/migrate/<name> (PROJECT_NAME, a directory by lstat) whose index.json
 * names realpath(top). Oldest first by (stamp, n), then project name in byte order. A snapshot belongs to its
 * repository by index.json's top, never by the project name harness.json holds now (the owner may rename or
 * delete it, and another repository may share it). Known limit: a repository moved to another path reads as
 * one with no snapshot on this host, the same as another host.
 */
function repoSnapshots(harnessHome, top) {
  if (!harnessHome) return [];
  let real;
  let projects;
  try {
    real = realpathSync(top);
    projects = readdirSync(join(harnessHome, 'migrate'));
  } catch {
    return [];
  }
  const out = [];
  for (const project of projects.filter((p) => PROJECT_NAME.test(p))) {
    const dir = join(harnessHome, 'migrate', project);
    const st = lstatOf(dir);
    if (!st || !st.isDirectory()) continue;
    for (const s of snapshotEntries(dir)) if (snapshotTop(s.dir) === real) out.push({ ...s, project });
  }
  out.sort((a, b) => (a.stamp < b.stamp ? -1 : a.stamp > b.stamp ? 1 : a.n - b.n || byteOrder(a.project, b.project)));
  return out.map((s) => s.dir);
}

/** harness.json as an object, or null when it is missing or does not parse (the bindings check says so). */
function harnessJsonOf(top) {
  const text = readText(abs(top, HARNESS_JSON));
  if (text === null) return null;
  try {
    const obj = parseJson(text);
    return obj && typeof obj === 'object' && !Array.isArray(obj) ? obj : null;
  } catch {
    return null;
  }
}

/**
 * DEC-43 (2): the newest snapshot's old command-guard (read through extract.mjs only: never imported,
 * never run) had function rules, so harness.json must bind command-guard.EXTRA_RULES as data. The snapshot
 * is this repository's newest (repoSnapshots), so a deleted project or a missing harness.json still FAILs.
 * No line when there is no harness home, snapshot, old copy or function rule.
 */
function checkProjectRules(top, harnessHome, r) {
  if (!harnessHome) return;
  const obj = harnessJsonOf(top);
  const snaps = repoSnapshots(harnessHome, top);
  if (!snaps.length) return;
  const snap = snaps[snaps.length - 1];
  const file = abs(join(snap, 'old'), OLD_GUARD);
  if (!isFile(file)) return;
  const source = readText(file);
  if (source === null) return;
  const ext = extractBindings(source, { kind: 'js' });
  const unparsed = ext.unparsed.find((u) => u.name === 'EXTRA_RULES');
  // strictB refuses a function, so the rules are the refused entry's source (extract's `functions` is {})
  const decl = unparsed ? unparsed.source : null;
  if (decl === null) return;
  const ruleNames = [...new Set([...String(decl).matchAll(/name:\s*(['"])([^'"\n]*)\1/g)].map((m) => m[2]))];
  // B-1: no project, or no harness.json, is read as unbound (repoSnapshots needs no project)
  const own = obj && obj.bindings && typeof obj.bindings === 'object' ? obj.bindings['command-guard'] : null;
  if (own && typeof own === 'object' && Array.isArray(own.EXTRA_RULES)) {
    return r('OK', "project rules: the old install's function rules are rewritten as data");
  }
  return r('FAIL', `command-guard.EXTRA_RULES: the old install's function rules (${ruleNames.length ? ruleNames.join(', ') : 'unnamed'}) are not rewritten: set bindings.command-guard.EXTRA_RULES in .agents/harness.json (an empty list retires them)`);
}

// DEC-66, DEC-67: the record each apply writes beside its snapshot (apply.mjs REFUSED_RECORD)
const REFUSED_RECORD = 'bindings-refused.json';
const has = (obj, key) => obj !== null && typeof obj === 'object' && Object.prototype.hasOwnProperty.call(obj, key);
const isName = (v) => typeof v === 'string' && v !== '';
const isLine = (v) => v === null || (Number.isInteger(v) && v > 0);
const at = (path, line) => (line ? `${path}:${line}` : path);

/** A record's three lists when it has the shape apply writes, else null. */
function recordLists(obj) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj) || obj.schema !== 1) return null;
  const { handBound, unread, lines } = obj;
  if (![handBound, unread, lines].every(Array.isArray)) return null;
  const entry = (x, keys) => x !== null && typeof x === 'object' && !Array.isArray(x) && keys.every((k) => isName(x[k])) && isLine(x.line);
  if (!handBound.every((x) => entry(x, ['module', 'name', 'field', 'path']) && has(x, 'default'))) return null;
  if (!unread.every((x) => entry(x, ['module', 'name', 'path']))) return null;
  if (!lines.every((x) => entry(x, ['path']))) return null;
  return { handBound, unread, lines };
}

/** The value harness.json holds at a dotted field (fieldParts), or undefined. */
function valueAt(obj, field) {
  let cur = obj;
  for (const p of fieldParts(field)) {
    if (!has(cur, p)) return undefined;
    cur = cur[p];
  }
  return cur;
}

/** True when `key` occurs in `text` at a place whose next character does not match `cont` (P3: a whole token). */
function namesToken(text, key, cont) {
  for (let i = text.indexOf(key); i !== -1; i = text.indexOf(key, i + 1)) {
    const next = text[i + key.length];
    if (next === undefined || !cont.test(next)) return true;
  }
  return false;
}

/**
 * DEC-66, DEC-67: what an apply on this host bound by hand or left unread in the old [B] regions stays
 * accounted for. Every record of this repository's snapshots is read (repoSnapshots: a later apply never
 * erases an earlier one, and a record belongs to its repository by its snapshot's index.json, whatever
 * harness.json names): a hand-bound module.NAME is still bound in harness.json and takes effect
 * (bindingTaken over v14's default), and the page names each unread module.NAME and each nameless path:line,
 * as a whole token. A record under the project harness.json names whose snapshot names no repository FAILs.
 * SKIP when no record of this repository is on this host.
 */
function checkRefusedBindings(top, harnessHome, r) {
  const obj = harnessJsonOf(top);
  const files = harnessHome ? repoSnapshots(harnessHome, top).map((d) => join(d, REFUSED_RECORD)).filter((f) => lstatOf(f)) : [];
  // fail closed: a record that cannot be traced to a repository, under the project name harness.json holds
  const untraced = harnessHome && obj && typeof obj.project === 'string' && PROJECT_NAME.test(obj.project)
    ? snapshotDirs(join(harnessHome, 'migrate', obj.project)).filter((d) => lstatOf(join(d, REFUSED_RECORD)) && snapshotTop(d) === null).map((d) => join(d, REFUSED_RECORD))
    : [];
  if (!files.length && !untraced.length) return r('SKIP', 'refused-bindings (no migrate record on this host)');
  let fails = 0;
  const fail = (what) => {
    fails += 1;
    r('FAIL', what);
  };
  for (const file of untraced) fail(`refused-bindings record ${file}: its snapshot's index.json does not name a repository`);
  // the newest record's entry stands for a key every record names
  const hand = new Map();
  const unread = new Map();
  const nameless = new Map();
  for (const file of files.reverse()) {
    let lists = null;
    if (isFile(file)) {
      try {
        lists = recordLists(parseJson(readFileSync(file, 'utf8')));
      } catch {
        lists = null;
      }
    }
    if (lists === null) {
      fail(`refused-bindings record ${file} does not parse`);
      continue;
    }
    for (const x of lists.handBound) if (!hand.has(`${x.module}.${x.name}`)) hand.set(`${x.module}.${x.name}`, x);
    for (const x of lists.unread) if (!unread.has(`${x.module}.${x.name}`)) unread.set(`${x.module}.${x.name}`, x);
    for (const x of lists.lines) if (!nameless.has(at(x.path, x.line))) nameless.set(at(x.path, x.line), x);
  }
  const sorted = (m) => [...m].sort((a, b) => byteOrder(a[0], b[0]));
  for (const [key, x] of sorted(hand)) {
    // no harness.json (missing, or not parsing): no binding is in effect
    const own = `bindings.${x.module}.${x.name}`;
    const atField = obj ? valueAt(obj, x.field) : undefined;
    if (atField === undefined && (obj ? valueAt(obj, own) : undefined) === undefined) {
      fail(`${key}: bound by hand at migrate (the old install's code at ${at(x.path, x.line)}), now gone from ${HARNESS_JSON}: bind it again`);
      continue;
    }
    let fallback;
    try {
      fallback = revive(x.default);
    } catch {
      fallback = x.default;
    }
    if (bindingTaken(obj, x.module, x.name, fallback, x.field)) continue;
    fail(`${key}: bound by hand at migrate (the old install's code at ${at(x.path, x.line)}), but ${atField !== undefined ? x.field : own} in ${HARNESS_JSON} does not take effect: bind it again`);
  }
  const raw = readText(abs(top, PAGE));
  const page = raw === null ? '' : norm(raw);
  for (const [key, x] of sorted(unread)) {
    if (namesToken(page, key, /[A-Za-z0-9_$]/)) continue;
    fail(`${key}: v14 does not read it (the old install's code at ${at(x.path, x.line)}); name it on the project page: re-created as a project rule, or v14 stands`);
  }
  for (const [key] of sorted(nameless)) {
    if (namesToken(page, key, /[0-9]/)) continue;
    fail(`${key}: the old install's code there was not a binding; name ${key} on the project page`);
  }
  if (!fails) r('OK', `refused-bindings: ${hand.size} hand-bound, ${unread.size} unread and ${nameless.size} lines acknowledged`);
}

const MAINLINE_NAME = /^[A-Za-z0-9._/-]+$/;
const BAKED_MAINLINE = /^MAINLINE='([^'\n]*)'$/m;

/** The mainline the pre-commit stub under stubTop bakes (its MAINLINE='<name>' line, read as text), else main. */
function bakedMainline(stubTop) {
  const text = readText(abs(stubTop, `${HOOKS_DIR}/pre-commit`));
  const m = text === null ? null : BAKED_MAINLINE.exec(norm(text));
  return m && MAINLINE_NAME.test(m[1]) ? m[1] : 'main';
}

/**
 * The mainline harness.json names (a string or an array's first element). DEC-70: when the working-tree file
 * names none, the hooks fall back to the stubs' baked name, so this reads the pre-commit stub under stubTop.
 */
function mainlineOf(top, stubTop = top) {
  const text = readText(abs(top, HARNESS_JSON));
  if (text === null) return bakedMainline(stubTop);
  try {
    const data = parseJson(text);
    const v = data && typeof data === 'object' && !Array.isArray(data) ? data.mainline : undefined;
    if (v === undefined) return bakedMainline(stubTop);
    return Array.isArray(v) ? v[0] : v;
  } catch {
    return bakedMainline(stubTop);
  }
}

/** A path's realpath, or the path itself when it has none. */
function realOr(p) {
  try {
    return realpathSync(p);
  } catch {
    return p;
  }
}

/**
 * What git runs at top: {value (core.hooksPath as written, '' when unset), kind (hooksPathKind), runDir (the
 * absolute directory `git rev-parse --path-format=absolute --git-path hooks` names at top, or null), error
 * (git config's message when it failed, else null)}.
 */
function hooksOf(top) {
  const g = git(top, ['config', '--get', 'core.hooksPath']);
  if (g.status !== 0 && g.status !== 1) return { value: '', kind: null, runDir: null, error: g.stderr.trim() };
  const value = g.status === 0 ? g.stdout.trim() : '';
  return { value, kind: hooksPathKind(top, value || null), runDir: gitRunHooksDir(top), error: null };
}

/** C2: for the own .githooks kind, the checkout whose .githooks git runs (the run directory's parent); else top. */
function githooksTop(top, hooks) {
  if (hooks && hooks.kind && hooks.kind.kind === 'githooks' && hooks.runDir) return dirname(realOr(hooks.runDir));
  return top;
}

function checkStubs(top, r, hooks = null) {
  // C2: the stubs in the directory git runs, against the mainline of the checkout being checked
  const stubTop = githooksTop(top, hooks);
  const state = stubsState({ top: stubTop, mainline: mainlineOf(top, stubTop) });
  const bad = STUB_NAMES.filter((n) => state[n] !== 'ok');
  for (const n of bad) {
    r('FAIL', `stub ${HOOKS_DIR}/${n} ${state[n]}${state[n] === 'stale' ? '; harness migrate --apply rewrites it' : ''}`);
  }
  if (!bad.length) r('OK', `stubs ${STUB_NAMES.length} current`);
  return state;
}

/** -> the core.hooksPath kind (hooksPathKind), or null when git config failed. */
function checkHooksPath(top, r, hooks = hooksOf(top)) {
  if (hooks.error !== null) {
    r('FAIL', `core.hooksPath: git config failed: ${hooks.error}`);
    return null;
  }
  const v = hooks.value;
  const { kind } = hooks;
  if (kind.kind === 'githooks' && kind.relative === true) {
    r('FAIL', `core.hooksPath is ${v}, a relative path: git reads it from the directory a command runs in, so a git command run inside .git runs no hook: git config core.hooksPath ${mainHooksPath(top)}`);
  } else if (kind.kind === 'githooks') r('OK', `core.hooksPath ${HOOKS_DIR}`);
  else if (kind.kind === 'unset') r('FAIL', `core.hooksPath is unset, not ${HOOKS_DIR}`);
  else if (kind.why) r('FAIL', kind.why);
  if (kind.kind !== 'husky') return kind;
  // DEC-39 (c), DEC-41 (b): husky runs .husky/<name> for each hook it wraps; its first command runs the stub.
  // C2: the wrappers are the run directory's files, the hooks they run its parent's
  r('OK', `core.hooksPath husky ${HUSKY_DIR}/_`);
  const wrappers = hooks.runDir || abs(top, `${HUSKY_DIR}/_`);
  for (const n of STUB_NAMES) {
    if (!isFile(join(wrappers, n))) {
      r('DIFF', `husky ${n} not run by husky (pre-existing)`);
      continue;
    }
    const text = readText(join(dirname(realOr(wrappers)), n));
    if (text === null || !huskyRunsStub(text, n)) r('FAIL', `husky ${HUSKY_DIR}/${n} does not run ${HOOKS_DIR}/${n}`);
  }
  return kind;
}

/** R4: the harness copies left, by content and by the named paths. */
function checkCopies(top, r, stubs) {
  const g = git(top, ['ls-files', '-co', '--exclude-standard', '-z']);
  if (g.status !== 0) return r('FAIL', `copies: git ls-files failed: ${g.stderr.trim()}`);
  const currentStubs = new Set(STUB_NAMES.filter((n) => stubs && stubs[n] === 'ok').map((n) => `${HOOKS_DIR}/${n}`));
  const left = new Set();
  for (const p of new Set(g.stdout.split('\0').filter((p) => p && !p.endsWith('/')))) {
    if (p.startsWith('docs/') || p.endsWith('.md') || currentStubs.has(p)) continue;
    const hookDir = p.startsWith('.githooks/') || p.startsWith('.husky/');
    if (hookDir && p.endsWith('.local')) continue;
    if (!hookDir && !COPY_EXT.test(p)) continue;
    if (!isFile(abs(top, p))) continue;
    if (COPY_MARK.test(headLines(abs(top, p), 3))) left.add(p);
  }
  for (const p of COPY_PATHS) if (lstatOf(abs(top, p))) left.add(p);
  const sorted = [...left].sort(byteOrder);
  for (const p of sorted) r('FAIL', `copy left ${p}`);
  if (!sorted.length) r('OK', 'no harness copy left');
}

function checkHookEntries(top, r) {
  let n = 0;
  for (const file of SETTINGS_FILES) {
    const text = readText(abs(top, file));
    if (text === null) continue;
    let obj;
    try {
      obj = parseJson(text);
    } catch {
      r('FAIL', `invalid JSON ${file}`);
      n += 1;
      continue;
    }
    for (const command of new Set(commandsOf(obj))) {
      if (!isHarnessHookCommand(command, top)) continue;
      r('FAIL', `hook entry left ${file}: ${command}`);
      n += 1;
    }
  }
  if (!n) r('OK', 'no harness hook entry left');
}

/** Template paths (`templates/...`) under dir, sorted; none when dir is missing. */
function templatePaths(dir) {
  const out = [];
  const walk = (d, rel) => {
    let ents;
    try {
      ents = readdirSync(d, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of ents) {
      if (e.isDirectory()) walk(join(d, e.name), `${rel}/${e.name}`);
      else if (e.isFile()) out.push(`${rel}/${e.name}`);
    }
  };
  walk(dir, 'templates');
  return out.sort(byteOrder);
}

/**
 * The paths a harness file was installed at that are gone from top: every template the history or this
 * runtime knows, at its own path under the repository and at the usual install places.
 */
function gonePaths(top, runtimeDir) {
  const keys = new Set(Object.keys(loadHistory().templates || {}));
  if (runtimeDir) for (const k of templatePaths(join(runtimeDir, 'templates'))) keys.add(k);
  for (const k of templateTests(runtimeDir)) keys.add(k); // the install leaves the test files out (C1)
  const out = new Set();
  for (const k of keys) {
    const rel = k.replace(/^templates\//, '');
    const base = rel.split('/').pop();
    for (const p of [rel, `scripts/${base}`, `scripts/lib/${base}`, `.claude/hooks/${base}`, `${HOOKS_DIR}/${base}`]) {
      if (!lstatOf(abs(top, p))) out.add(p);
    }
  }
  return [...out].sort(byteOrder);
}

/**
 * An own git hook (any file in the hooks dir but a current stub; under husky, DEC-39, each file in .husky
 * too) that still runs a harness file that is gone.
 */
function checkOwnHookCalls(top, r, stubs, runtimeDir, hooksKind, hooks = null) {
  const dirs = hooksKind && hooksKind.kind === 'husky' ? [HOOKS_DIR, HUSKY_DIR] : [HOOKS_DIR];
  // C2: the own .githooks git runs (a linked worktree's: its main checkout's)
  const githooks = githooksTop(top, hooks);
  const gone = gonePaths(top, runtimeDir);
  let n = 0;
  for (const dir of dirs) {
    const base = dir === HOOKS_DIR ? githooks : top;
    let ents;
    try {
      ents = readdirSync(abs(base, dir), { withFileTypes: true });
    } catch {
      ents = []; // no hooks dir: the stubs check has failed already
    }
    for (const name of ents.filter((e) => e.isFile() || e.isSymbolicLink()).map((e) => e.name).sort(byteOrder)) {
      if (name.endsWith('.sample') || name.startsWith('.')) continue;
      if (dir === HOOKS_DIR && STUB_NAMES.includes(name) && stubs && stubs[name] === 'ok') continue;
      const file = abs(base, `${dir}/${name}`);
      const path = base === top ? `${dir}/${name}` : shownPath(top, file);
      const text = readText(file);
      if (text === null) continue;
      for (const g of guardCallLines(text, gone, dir, top)) {
        r('FAIL', `hook ${path}:${g.line} runs ${g.cmd}, a harness file that is gone`);
        n += 1;
      }
    }
  }
  if (!n) r('OK', 'no own hook runs a harness file that is gone');
}

/**
 * A1 backstop, own .githooks kind only: each hook git would run from the common dir's hooks (git ran it there
 * before core.hooksPath moved) runs through its forwarder, present and executable: .githooks/<name>.local for
 * the three stub names (the runtime runs it from the checkout's own .githooks), .githooks/<name> in the
 * directory git runs for any other. A harness guard copy there is left out (the stubs replace it);
 * reference-transaction has no forwarder (its stub runs .local only for a mainline change). No line when the
 * common dir's hooks hold no such hook.
 */
function checkCarried(top, r, hooks) {
  if (!hooks || !hooks.kind || hooks.kind.kind !== 'githooks') return;
  const common = commonHooksDir(top);
  if (common === null) return;
  const runs = (file) => {
    try {
      if (!statSync(file).isFile()) return false;
      accessSync(file, fsConstants.X_OK);
      return true;
    } catch {
      return false;
    }
  };
  let carried = 0;
  let fails = 0;
  for (const { name, file } of runnableHooks(common)) {
    if (isGuardCopy(file)) continue;
    const base = LOCAL_STUBS.includes(name) ? top : githooksTop(top, hooks);
    if (name !== 'reference-transaction' && runs(abs(base, carryTarget(name)))) {
      carried += 1;
      continue;
    }
    fails += 1;
    r('FAIL', `own hook ${shownPath(top, file)} no longer runs: core.hooksPath is ${HOOKS_DIR} and nothing there runs it`);
  }
  if (carried && !fails) r('OK', `own hooks ${carried} carried from ${shownPath(top, common)}`);
}

/** A harness.json gate that still names a harness file that is gone (F-2). No line when harness.json does not parse: the bindings check says so. */
function checkGateCalls(top, r, runtimeDir) {
  const text = readText(abs(top, HARNESS_JSON));
  if (text === null) return;
  let obj;
  try {
    obj = parseJson(text);
  } catch {
    return;
  }
  const gates = obj && typeof obj === 'object' && Array.isArray(obj.gates) ? obj.gates : [];
  const gone = gonePaths(top, runtimeDir);
  let n = 0;
  for (const g of gates) {
    if (!g || typeof g !== 'object' || typeof g.cmd !== 'string') continue;
    for (const p of pathRefs(g.cmd, gone, top)) {
      r('FAIL', `gate ${g.name} runs ${p}, a harness file that is gone`);
      n += 1;
    }
    // DEC-95: a test a gate runs under node --test that is not in the tree fails the gate on every run
    for (const p of missingNodeTests(g.cmd, top)) {
      r('FAIL', `gate ${g.name} runs ${p} under node --test, which is not in the tree`);
      n += 1;
    }
  }
  if (!n) r('OK', 'no gate runs a harness file that is gone or a test that is not in the tree');
}

function checkPage(top, r) {
  let fails = 0;
  const fail = (what) => {
    fails += 1;
    r('FAIL', what);
  };
  const raw = readText(abs(top, PAGE));
  if (raw === null) fail(`page ${PAGE} missing`);
  else {
    const page = norm(raw);
    const n = lineCount(page);
    if (n > PAGE_MAX_LINES) fail(`page ${n} lines, at most ${PAGE_MAX_LINES}`);
    if (!page.includes('reference/runner.md')) fail('page names no runner pointer');
    const lines = page.split('\n');
    for (const [name, re] of Object.entries(PAGE_HEADINGS)) {
      if (!lines.some((l) => re.test(l))) fail(`page has no ${name} heading`);
    }
    if (!fails) r('OK', `page ${PAGE} ${n} lines`);
  }
  if (lstatOf(abs(top, PROCESS))) fail('process.md left: fold it into the page');
}

function checkAgents(top, r) {
  const raw = readText(abs(top, 'AGENTS.md'));
  if (raw === null) return r('FAIL', 'AGENTS.md missing');
  const lines = norm(raw).split('\n');
  const unbalanced = [];
  const left = [];
  const blocks = [];
  const open = new Map();
  lines.forEach((l, i) => {
    const b = BEGIN.exec(l);
    if (b) {
      const id = b[1];
      if (open.has(id)) unbalanced.push({ line: open.get(id), what: `begin ${id}` });
      open.set(id, i + 1);
      if (!AGENTS_KEEP.includes(id)) left.push({ line: i + 1, id });
    }
    const e = END.exec(l);
    if (e) {
      const id = e[1];
      if (!open.has(id)) unbalanced.push({ line: i + 1, what: `end ${id}` });
      else {
        blocks.push({ id, from: open.get(id), to: i + 1 });
        open.delete(id);
      }
    }
  });
  for (const [id, line] of open) unbalanced.push({ line, what: `begin ${id}` });
  unbalanced.sort((a, b) => a.line - b.line);
  let fails = 0;
  const fail = (what) => {
    fails += 1;
    r('FAIL', what);
  };
  for (const u of unbalanced) fail(`AGENTS.md:${u.line} unbalanced harness:${u.what}`);
  for (const x of left) fail(`AGENTS.md:${x.line} harness:begin ${x.id} left`);
  const pointer = blocks.filter((b) => b.id === POINTER_BLOCK.id).sort((a, b) => a.from - b.from)[0];
  if (!pointer) fail('AGENTS.md has no pointer block');
  else {
    const inner = lines.slice(pointer.from, pointer.to - 1).join('\n');
    for (const p of POINTER_BLOCK.names) if (!inner.includes(p)) fail(`pointer block names no ${p}`);
  }
  if (!fails) r('OK', `AGENTS.md pointer block, blocks kept: ${[...new Set(blocks.map((b) => b.id))].join(', ')}`);
}

function checkGitignore(top, r) {
  const text = readText(abs(top, '.gitignore'));
  if (text !== null && norm(text).split('\n').some((l) => DAILY.has(l.trim()))) return r('OK', 'gitignore .agents/harness/daily/');
  return r('FAIL', 'gitignore has no .agents/harness/daily/ line');
}

function checkUpstreamNotes(top, r) {
  const st = lstatOf(abs(top, UPSTREAM_NOTES));
  if (st && st.isFile()) return r('OK', `upstream notes ${UPSTREAM_NOTES}`);
  return r('FAIL', `upstream notes ${UPSTREAM_NOTES} ${st ? 'is not a regular file' : 'missing'}`);
}

function checkOwnAgents(top, r) {
  for (const name of OWN_AGENTS) {
    const rel = `.claude/agents/${name}.md`;
    if (isFile(abs(top, rel))) r('DIFF', `own agent copy ${rel}: delete it once its facts are in the page; ZCode keeps it`);
  }
}

/**
 * Checks a migrated repository at `top`. harnessHome is read for the newest migrate snapshot (DEC-43),
 * runtimeDir for its templates. -> {code, lines}: code 0 with a last line `MIGRATE READY`, else 1 and
 * `MIGRATE BLOCKED <what>`.
 */
export async function checkMigration({ top, harnessHome = null, runtimeDir = null } = {}) {
  const lines = [];
  let firstFail = null;
  const r = (status, what) => {
    const w = one(what);
    lines.push(`MIGRATE check ${status} ${w}`);
    if (status === 'FAIL' && firstFail === null) firstFail = w;
  };
  const run = (name, fn) => {
    try {
      return fn();
    } catch (error) {
      r('FAIL', `${name} threw: ${error && error.message}`);
      return null;
    }
  };

  run('bindings', () => checkBindings(top, r));
  run('project rules', () => checkProjectRules(top, harnessHome, r));
  run('refused bindings', () => checkRefusedBindings(top, harnessHome, r));
  run('manifest', () => (lstatOf(abs(top, MANIFEST_PATH))
    ? r('FAIL', 'manifest still present: run harness migrate --apply')
    : r('OK', `manifest ${MANIFEST_PATH} gone`)));
  const hooks = run('hooks', () => hooksOf(top));
  const stubs = run('stubs', () => checkStubs(top, r, hooks));
  const hooksKind = run('hooksPath', () => (hooks ? checkHooksPath(top, r, hooks) : checkHooksPath(top, r)));
  run('copies', () => checkCopies(top, r, stubs));
  run('hook entries', () => checkHookEntries(top, r));
  run('own hooks', () => checkOwnHookCalls(top, r, stubs, runtimeDir, hooksKind, hooks));
  run('carried hooks', () => checkCarried(top, r, hooks));
  run('gates', () => checkGateCalls(top, r, runtimeDir));
  run('page', () => checkPage(top, r));
  run('AGENTS.md', () => checkAgents(top, r));
  run('gitignore', () => checkGitignore(top, r));
  run('upstream notes', () => checkUpstreamNotes(top, r));
  run('own agents', () => checkOwnAgents(top, r));

  if (firstFail === null) {
    lines.push('MIGRATE READY');
    return { code: 0, lines };
  }
  lines.push(`MIGRATE BLOCKED ${firstFail}`);
  return { code: 1, lines };
}

/**
 * The hooks part of the check, for `harness guard check` and the guard audit: the bindings, the four stubs,
 * core.hooksPath, the own hooks and the carried hooks (A1), in that order, each wrapped as checkMigration
 * wraps it. Read-only: the checks read files and run `git config --get core.hooksPath` and `git rev-parse`;
 * an own hook's text is read, never run.
 * -> {code: 1 when an item is FAIL, else 0, items: [{status, what}]}.
 */
export function guardChecks({ top, runtimeDir = null } = {}) {
  const items = [];
  const r = (status, what) => {
    items.push({ status, what: one(what) });
  };
  const run = (name, fn) => {
    try {
      return fn();
    } catch (error) {
      r('FAIL', `${name} threw: ${error && error.message}`);
      return null;
    }
  };
  run('bindings', () => checkBindings(top, r));
  const hooks = run('hooks', () => hooksOf(top));
  const stubs = run('stubs', () => checkStubs(top, r, hooks));
  const hooksKind = run('hooksPath', () => (hooks ? checkHooksPath(top, r, hooks) : checkHooksPath(top, r)));
  run('own hooks', () => checkOwnHookCalls(top, r, stubs, runtimeDir, hooksKind, hooks));
  run('carried hooks', () => checkCarried(top, r, hooks));
  return { code: items.some((x) => x.status === 'FAIL') ? 1 : 0, items };
}
