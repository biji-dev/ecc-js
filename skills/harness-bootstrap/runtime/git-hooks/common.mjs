// What the four git hooks share (harness v14, slice S4, C4 and DEC-42). [M] mechanism (ships as-is).
/**
 *   repoOf(cwd)                      the repository top, or null
 *   guardValues(runtimeDir, top, env) the commit guard's values: its [B] defaults, rebound by .agents/harness.json
 *   boundScript(text, values, dir)   templates/harness-guard.sh with its five binding lines set
 *   runGuard({...})                  runs that script as the named hook -> {code, stderr, signal}
 *   ruleOf(stderr)                   the rule word and message of the guard's REFUSE line
 *   homeBlocked({home, host, env})   is this host barred from moving the mainline (G5)
 *   runLocal({...})                  <top>/.githooks/<name>.local, when it is an executable file
 *   currentBranch(cwd)               the branch HEAD names, '' when detached
 *   refuse(rule, message)            the stderr line of a refusal written in node
 *   isZero(sha)                      an all-zero object name
 *
 * git runs here with the caller's environment as is: nothing here sets GIT_CONFIG_* or HARNESS_*.
 * The bindings come from the repository's .agents/harness.json only, never from HARNESS_BINDINGS or
 * HARNESS_BINDINGS_REF: a variable on a git command line must not rebind the guard.
 * DEC-58: a branch is checked under the committed mainline's rules until it lands. guardValues reads the
 * file, in order, from refs/heads/<the stub's baked mainline> (HARNESS_STUB_MAINLINE, which the stub sets
 * itself on every shim run), else from HEAD, else from the working tree only when neither commit holds it
 * (a first install). So an edit or a deletion of harness.json in the working tree, on a branch or in a merge
 * never re-points the check of its own commit, merge or push; an edit committed on the mainline applies from
 * the next commit on. HARNESS_STUB_MAINLINE is one name; one that is no branch name or starts with - is
 * ignored (no ref is read with it), and HEAD is next. When the file read names no mainline, MAINLINE is the
 * stub's baked name (a valid HARNESS_STUB_MAINLINE), else the template's.
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { bindingFrom, loadBindings } from '../lib/bindings.mjs';
import { callerNodeEnv } from '../lib/spawn.mjs';

const HARNESS_JSON = path.join('.agents', 'harness.json');
const DEFAULT_NAMES = ['REGISTRY', 'ID_PATTERN', 'SCOPE', 'MAINLINE'];
const BOUND_NAMES = [...DEFAULT_NAMES, 'RUNTIME_DIR'];
const MAINLINE_NAME = /^[A-Za-z0-9._/-]+$/;
const DEFAULT_RECORDS = /(^|\/)[^/]+\.(state\.md|steps\.jsonl)$/;
const REFUSE_MARK = 'harness guard: REFUSE - ';
const FORWARDED = ['SIGINT', 'SIGTERM', 'SIGHUP'];

/** `git <args>` in cwd: its trimmed stdout, or null when it fails. */
export function gitOut(cwd, args) {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  } catch {
    return null;
  }
}

/** Does `git <args>` exit 0 in cwd. */
export function gitOk(cwd, args) {
  return gitOut(cwd, args) !== null;
}

export const isZero = (sha) => /^0+$/.test(String(sha || ''));

/** The stderr line of a refusal a hook writes in node. */
export function refuse(rule, message) {
  process.stderr.write(`harness: ${rule}: ${message}\n`);
}

/** The repository top: --show-toplevel, else the parent of a common dir named .git (git run inside .git); else null. */
export function repoOf(cwd) {
  const top = gitOut(cwd, ['rev-parse', '--show-toplevel']);
  if (top !== null && top.trim()) return top.trim();
  const common = gitOut(cwd, ['rev-parse', '--git-common-dir']);
  if (common !== null && common.trim()) {
    const abs = path.resolve(cwd, common.trim());
    if (path.basename(abs) === '.git') return path.dirname(abs);
  }
  return null;
}

const bindError = (name) => new Error(`harness-guard.sh: the ${name} line is not where the runtime binds it`);

/** The quoted value of the guard's own `NAME="..."` or `NAME='...'` line. */
function defaultOf(text, name) {
  const m = text.match(new RegExp(`^${name}=("[^"\\n]*"|'[^'\\n]*')`, 'm'));
  if (!m) throw bindError(name);
  return m[1].slice(1, -1);
}

function isFile(p) {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

/** Does the commit ref names hold .agents/harness.json (git cat-file -e). */
const holdsHarnessJson = (top, ref) => gitOk(top, ['cat-file', '-e', `${ref}:.agents/harness.json`]);

/** The one mainline name the stub baked (HARNESS_STUB_MAINLINE), or null: unset, no branch name, or a leading -. */
function stubMainline(env) {
  const v = env && typeof env.HARNESS_STUB_MAINLINE === 'string' ? env.HARNESS_STUB_MAINLINE : '';
  return MAINLINE_NAME.test(v) && !v.startsWith('-') ? v : null;
}

/**
 * The guard's values for the repository at top (null: none). -> {harness, source, text, values: {REGISTRY,
 * ID_PATTERN, SCOPE, MAINLINE}, records, home, project, loaded}. source is where harness.json was read:
 * 'mainline' (refs/heads/<env.HARNESS_STUB_MAINLINE>), 'head', 'worktree' (no commit holds it), or null (no
 * harness). Throws when MAINLINE is no branch name or a value holds a newline or NUL.
 */
export function guardValues(runtimeDir, top, env = {}) {
  const text = fs.readFileSync(path.join(runtimeDir, 'templates', 'harness-guard.sh'), 'utf8');
  const defaults = Object.fromEntries(DEFAULT_NAMES.map((n) => [n, defaultOf(text, n)]));
  let source = null;
  let loaded = null;
  if (top) {
    const name = stubMainline(env);
    if (name && holdsHarnessJson(top, `refs/heads/${name}`)) {
      source = 'mainline';
      loaded = loadBindings({ cwd: top, file: '', ref: `refs/heads/${name}` });
    } else if (holdsHarnessJson(top, 'HEAD')) {
      source = 'head';
      loaded = loadBindings({ cwd: top, file: '', ref: 'HEAD' });
    } else if (isFile(path.join(top, HARNESS_JSON))) {
      source = 'worktree';
      loaded = loadBindings({ cwd: top, file: '', ref: '' });
    }
  }
  const harness = source !== null;
  const data = loaded ? loaded.data : null;
  const values = {};
  for (const name of DEFAULT_NAMES) {
    if (name === 'MAINLINE') {
      const v = bindingFrom(data, 'harness-guard', name, [stubMainline(env) ?? defaults[name]]);
      values[name] = Array.isArray(v) ? v[0] : v;
    } else {
      values[name] = bindingFrom(data, 'harness-guard', name, defaults[name]);
    }
  }
  for (const [name, v] of Object.entries(values)) {
    if (typeof v !== 'string') throw new Error(`harness-guard ${name}: ${JSON.stringify(v)} is not a string`);
    if (/[\n\0]/.test(v)) throw new Error(`harness-guard ${name}: the value holds a newline or NUL`);
  }
  if (!MAINLINE_NAME.test(values.MAINLINE)) {
    throw new Error(`harness-guard MAINLINE: ${JSON.stringify(values.MAINLINE)} is not a branch name matching ${MAINLINE_NAME}`);
  }
  const records = bindingFrom(data, 'harness-guard', 'RECORDS', DEFAULT_RECORDS);
  const str = (v) => (typeof v === 'string' && v ? v : null);
  return {
    harness,
    source,
    text,
    values,
    records,
    home: data ? str(data.home) : null,
    project: data ? str(data.project) : null,
    loaded,
  };
}

const shQuote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

/** The guard text with REGISTRY, ID_PATTERN, SCOPE, MAINLINE and RUNTIME_DIR each set to NAME='<value>'. */
export function boundScript(text, values, runtimeDir) {
  if (/[\n\0]/.test(String(runtimeDir))) throw new Error('harness-guard RUNTIME_DIR: the runtime path holds a newline or NUL');
  const all = { ...values, RUNTIME_DIR: runtimeDir };
  let out = text;
  for (const name of BOUND_NAMES) {
    const re = new RegExp(`^${name}=.*$`, 'gm');
    if ((out.match(re) || []).length !== 1) throw bindError(name);
    const line = `${name}=${shQuote(all[name])}`;
    out = out.replace(re, () => line);
  }
  return out;
}

/**
 * Spawns file in its own process group, passes SIGINT, SIGTERM and SIGHUP on to the group while it
 * runs and kills what is left of the group when it ends. -> the child.
 */
function spawnGroup(file, args, options) {
  const child = spawn(file, args, { ...options, detached: true });
  const pass = (sig) => () => {
    try { process.kill(-child.pid, sig); } catch { /* the group is gone */ }
  };
  const handlers = FORWARDED.map((sig) => [sig, pass(sig)]);
  for (const [sig, h] of handlers) process.on(sig, h);
  child.once('close', () => {
    for (const [sig, h] of handlers) process.off(sig, h);
    try { process.kill(-child.pid, 'SIGKILL'); } catch { /* the group is gone */ }
  });
  if (child.stdin) child.stdin.on('error', () => { /* the hook may exit before it reads */ });
  return child;
}

/**
 * Runs script with /bin/sh as the hook `name` ($0, which the guard reads), args as $1..., stdin the buffer.
 * stdout passes through; stderr passes through and is kept. -> {code, stderr, signal}; a signal or a
 * spawn error rejects (G9).
 */
export function runGuard({ name, args = [], stdin = Buffer.alloc(0), script, env = process.env, cwd = process.cwd() }) {
  return new Promise((resolve, reject) => {
    const child = spawnGroup('/bin/sh', ['-c', script, name, ...args], { cwd, env, stdio: ['pipe', 'inherit', 'pipe'] });
    const chunks = [];
    child.stderr.on('data', (c) => {
      chunks.push(c);
      process.stderr.write(c);
    });
    child.once('error', (e) => reject(new Error(`the commit guard did not start: ${e.message}`)));
    child.once('close', (code, signal) => {
      const stderr = Buffer.concat(chunks).toString('utf8');
      if (signal || code === null) reject(new Error(`the commit guard ended on ${signal || 'no exit code'}`));
      else resolve({ code, stderr, signal: null });
    });
    child.stdin.end(stdin);
  });
}

/**
 * {rule, reason} from the first `harness guard: REFUSE - ` line of the guard's stderr. A guard that failed
 * with no such line (a shell error, `sh: 1: x: not found`) is guard-error, with its first stderr line.
 */
export function ruleOf(stderr) {
  const lines = String(stderr || '').split('\n');
  const line = lines.find((l) => l.includes(REFUSE_MARK));
  if (line === undefined) return { rule: 'guard-error', reason: lines.find((l) => l.trim() !== '') ?? '' };
  const reason = line.slice(line.indexOf(REFUSE_MARK) + REFUSE_MARK.length);
  let rule = 'scope';
  if (reason.startsWith('mainline-rewind: ')) rule = 'mainline-rewind';
  else if (reason.startsWith('delete-mainline: ')) rule = 'delete-mainline';
  else if (reason.includes('outside the working tree')) rule = 'outside-worktree';
  else if (reason.includes('landing check')) rule = 'landing-check';
  return { rule, reason };
}

let unnamedTold = false;

/** True when this host may not move the mainline: harness.json names a home and this host is another (G5). */
export function homeBlocked({ home, host, env = process.env }) {
  if (env.HARNESS_LANDING === 'owner' || !home || home === host) return false;
  if (!host) {
    if (!unnamedTold) {
      unnamedTold = true;
      process.stderr.write(`harness: this host has no name in host.json, so the home-host check (home ${home}) is off: harness install --host <name>\n`);
    }
    return false;
  }
  return true;
}

/**
 * <top>/.githooks/<name>.local when it is a regular file (links followed) with an execute bit: runs it with
 * args and the same stdin. -> its exit code (a signal: 1), 0 when there is none. callerNodeEnv restores only
 * the HARNESS_CALLER_NODE_* the shim saved; under the git stubs there are none (the stub unsets NODE_* before
 * the shim runs), so a .local run from git gets none of the caller's NODE_*.
 */
export function runLocal({ top, name, args = [], stdin = Buffer.alloc(0), env = process.env, cwd = process.cwd() }) {
  if (!top) return Promise.resolve(0);
  const file = path.join(top, '.githooks', `${name}.local`);
  let st;
  try {
    st = fs.statSync(file);
  } catch {
    return Promise.resolve(0);
  }
  if (!st.isFile() || (st.mode & 0o111) === 0) return Promise.resolve(0);
  return new Promise((resolve) => {
    const child = spawnGroup(file, args, { cwd, env: callerNodeEnv(env), stdio: ['pipe', 'inherit', 'inherit'] });
    child.once('error', (e) => {
      process.stderr.write(`harness: .githooks/${name}.local did not start: ${e.message}\n`);
      resolve(1);
    });
    child.once('close', (code, signal) => resolve(signal || code === null ? 1 : code));
    child.stdin.end(stdin);
  });
}

/** The branch HEAD names, or '' when it is detached. */
export function currentBranch(cwd) {
  const out = gitOut(cwd, ['symbolic-ref', '--short', '-q', 'HEAD']);
  return out === null ? '' : out.trim();
}
