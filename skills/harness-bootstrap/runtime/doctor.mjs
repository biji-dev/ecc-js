// harness runtime: `harness doctor`, the read-only health checks of this host's runtime (C6). Each check
// prints `DOCTOR OK <check>`, `DOCTOR WARN <check> <why>` or `DOCTOR FAIL <check> <why>`; the run ends with
// `DOCTOR OK` when no check failed, and otherwise the FAIL lines stand as the end. WARN never fails.
// Doctor never writes: every check only reads, apart from the hook-noop probe, which runs the shim in a
// fresh temp dir under os.tmpdir() (in its own process group) and removes that dir.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { OWN_AGENTS, currentVersion, verifyRuntime } from './install/copy.mjs';
import { readHost, validateHost } from './install/hostfile.mjs';
import { findRepoEntry, readHomeOf, readRegistry } from './install/registry.mjs';
import { findTop } from './lib/bindings.mjs';
import { NODE_LOOKUP, SHIM_HEADER, onPath, shimText } from './install/shim.mjs';
import { GENERATED, codexAgentsDir } from './wire/agents.mjs';
import { claudeSettingsPath } from './wire/claude.mjs';
import { codexHooksPath } from './wire/codex.mjs';
import { detectHosts, hookRows } from './wire/index.mjs';
import { planHooks } from './wire/settings-merge.mjs';
import { zcodeConfigPath } from './wire/zcode.mjs';

export const HOOK_NOOP_FAIL_MS = 50;
export const HOOK_NOOP_WARN_MS = 20;
export const HOOK_NOOP_RUNS = 5;
export const MIN_NODE_MAJOR = 18;
export const CODEX_TRUST_STEP = 'approve: run `codex` once in a terminal on this host and choose '
  + '"Trust all and continue" at "Hooks need review" (or trust the harness hooks under /hooks)';

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const ok = check => `DOCTOR OK ${check}`;
const warn = (check, why) => `DOCTOR WARN ${check} ${why}`;
const fail = (check, why) => `DOCTOR FAIL ${check} ${why}`;

function lstatOrNull(p) {
  try { return fs.lstatSync(p); } catch (err) { if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return null; throw err; }
}

/** A JSON object file: {exists, value} or {error}. Missing is {exists: false, value: {}}. */
function readJson(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return { exists: false, value: {} };
    return { error: `${file}: ${err.message}` };
  }
  try {
    const value = JSON.parse(text);
    if (!isObject(value)) return { error: `${file}: the top level is not a JSON object` };
    return { exists: true, value };
  } catch (err) {
    return { error: `${file}: invalid JSON (${err.message})` };
  }
}

function envWithoutNode() {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!k.startsWith('NODE_')) env[k] = v;
  return env;
}

// 1. runtime-current
function checkRuntime(harnessHome) {
  const v = currentVersion(harnessHome);
  if (!v) return [fail('runtime-current', `no ${path.join(harnessHome, 'runtime', 'current')} link`)];
  const dir = path.join(harnessHome, 'runtime', v);
  if (!lstatOrNull(dir)?.isDirectory()) return [fail('runtime-current', `current points at ${v}, which is not a directory`)];
  const res = verifyRuntime(dir);
  if (!res.ok) return [fail('runtime-current', `${v}: ${res.problems.join('; ')}`)];
  // currentVersion reads only the link's basename: the link itself must resolve to runtime/<v>.
  const link = path.join(harnessHome, 'runtime', 'current');
  let same = false;
  try { same = fs.realpathSync(link) === fs.realpathSync(dir); } catch { same = false; }
  if (!same) return [fail('runtime-current', `current points at ${fs.readlinkSync(link)}, not runtime/${v}`)];
  return [ok('runtime-current')];
}

// 2. shim
function checkShim(harnessHome, shim) {
  const st = (() => { try { return fs.statSync(shim); } catch { return null; } })();
  if (!st || !st.isFile()) return [fail('shim', `no ${shim}`)];
  const problems = [];
  const mode = st.mode & 0o777;
  if (mode !== 0o755) problems.push(`mode ${mode.toString(8)}, not 755`);
  let text = '';
  try { text = fs.readFileSync(shim, 'utf8'); } catch (err) { problems.push(`unreadable: ${err.message}`); }
  if (!text.split('\n', 3).includes(SHIM_HEADER)) problems.push('no generated header');
  let want = null;
  try { want = shimText({ harnessHome }); } catch (err) { problems.push(err.message); }
  if (want !== null && text !== want) problems.push('the text differs from the generated shim; run harness install');
  return [problems.length ? fail('shim', problems.join('; ')) : ok('shim')];
}

// What doctor asks the found node: its version, and the two capabilities the review reads more sources with.
const NODE_PROBE = "JSON.stringify({ v: process.versions.node, zstd: typeof require('node:zlib').zstdDecompressSync === 'function', "
  + "sqlite: (() => { try { require('node:sqlite'); return true; } catch { return false; } })() })";

/** The probe's last stdout line as {v, zstd, sqlite}, or null when it is not that JSON. */
function probeResult(stdout) {
  const last = String(stdout || '').trim().split('\n').pop();
  try {
    const o = JSON.parse(last);
    if (isObject(o) && typeof o.v === 'string' && /^\d+\.\d+\.\d+/.test(o.v) && typeof o.zstd === 'boolean' && typeof o.sqlite === 'boolean') return o;
  } catch { /* not JSON */ }
  return null;
}

// 2b. node (DEC-75): the node the shim would run, found by the shim's own NODE_LOOKUP (PATH, then the login
// shell), runs and is at least MIN_NODE_MAJOR; without the review's two capabilities it is a WARN.
function checkNode() {
  const opts = { env: envWithoutNode(), encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'pipe'] };
  const script = [...NODE_LOOKUP, `printf '%s\\n%s\\n%s' "$src" "\${SHELL:-/bin/sh}" "$n"`].join('\n');
  const look = spawnSync('/bin/sh', ['-c', script], opts);
  if (look.error || look.status !== 0) {
    return [fail('node', `the node lookup gave ${JSON.stringify(String(look.stdout || '').trim() || String(look.error || look.status))}`)];
  }
  const [src, shell, ...rest] = String(look.stdout).split('\n');
  const node = rest.join('\n');
  if (!node) return [fail('node', `no node on PATH or from the login shell ${shell}; install node ${MIN_NODE_MAJOR} or later`)];
  const from = src === 'PATH' ? 'PATH' : `the login shell ${shell}`;
  const r = spawnSync(node, ['-p', NODE_PROBE], opts);
  const got = r.status === 0 && !r.error ? probeResult(r.stdout) : null;
  if (!got) {
    const out = String(r.stdout || '').trim();
    return [fail('node', `${node} (${from}) gave ${JSON.stringify(out || String(r.error || r.status))}`)];
  }
  if (Number(got.v.split('.')[0]) < MIN_NODE_MAJOR) return [fail('node', `${node} (${from}) is v${got.v}, below v${MIN_NODE_MAJOR}`)];
  const missing = [...(got.zstd ? [] : ['zlib.zstdDecompressSync']), ...(got.sqlite ? [] : ['node:sqlite'])];
  if (missing.length) return [warn('node', `${node} v${got.v} (${from}) has no ${missing.join(' or ')}: the review reads fewer sources`)];
  return [`${ok('node')} ${node} v${got.v} (${from})`];
}

// 3. path-link and path
function checkPathLink(home, shim) {
  const lines = [];
  const link = path.join(home, '.local', 'bin', 'harness');
  const st = lstatOrNull(link);
  if (!st) {
    lines.push(warn('path-link', `no ${link}`));
  } else if (!st.isSymbolicLink()) {
    lines.push(warn('path-link', `${link} is not a symlink (foreign; kept)`));
  } else {
    const target = path.resolve(path.dirname(link), fs.readlinkSync(link));
    lines.push(target === path.resolve(shim) ? ok('path-link') : warn('path-link', `${link} points at ${target}, not ${shim} (foreign; kept)`));
  }
  const dir = path.join(home, '.local', 'bin');
  lines.push(onPath(home, process.env.PATH) ? ok('path') : warn('path', `${dir} is not on PATH`));
  return lines;
}

// 4. host
function checkHost(harnessHome) {
  let obj;
  try { obj = readHost(harnessHome); } catch (err) { return { host: null, lines: [fail('host', err.message)] }; }
  if (obj === null) return { host: null, lines: [fail('host', `no ${path.join(harnessHome, 'host.json')}`)] };
  const errors = validateHost(obj);
  if (errors.length) return { host: null, lines: [fail('host', errors.join('; '))] };
  return { host: obj.host, lines: [ok('host')] };
}

// 5. registry and registry-home
function checkRegistry(harnessHome, host) {
  let reg;
  try { reg = readRegistry(harnessHome); } catch (err) { return [fail('registry', err.message)]; }
  if (!reg) return [ok('registry')];
  if (reg.schema !== 2) return [fail('registry', `repos.json is schema ${reg.schema}, not 2; run harness install`)];
  const lines = [ok('registry')];
  for (const entry of reg.repos) {
    const label = (entry && (entry.project || entry.path)) || '?';
    const home = entry ? entry.home : null;
    if (typeof home !== 'string') lines.push(warn('registry-home', `${label} home unknown`));
    else if (!host) lines.push(warn('registry-home', `${label} home ${home}; this host's name is unknown`));
    else if (home !== host) lines.push(fail('registry-home', `${label} home ${home}, not this host ${host}`));
  }
  return lines;
}

// 5b. repo-unregistered (DEC-36): the harness repository holding cwd, homed on this host, is in repos.json.
// Outside a harness repository, homed on another host, or with no readable schema 2 registry (the
// registry check says so): no line. A WARN, never a FAIL (DEC-24).
function checkRepoRegistered(harnessHome, host, cwd) {
  const top = findTop(cwd);
  if (!top || !host) return [];
  const home = readHomeOf(top);
  if (home !== null && home !== host) return [];
  let reg;
  try { reg = readRegistry(harnessHome); } catch { return []; }
  if (reg && reg.schema !== 2) return [];
  if (reg && findRepoEntry(reg.repos, top)) return [];
  return [warn('repo-unregistered', `${top}: harness migrate --apply`)];
}

// 5c. hooks-off (DEC-81): a harness repository homed here whose core.hooksPath names no directory runs no
// git hook at all, so nothing guards it. One git spawn per repository (2000 ms); unset is git's own default.
function hooksPathOf(top) {
  const r = spawnSync('git', ['-C', top, 'config', '--type=path', '--get', 'core.hooksPath'], { encoding: 'utf8', timeout: 2000, stdio: ['ignore', 'pipe', 'ignore'] });
  return r.status === 0 ? r.stdout.replace(/\n$/, '') : null;
}

function checkHooksOff(harnessHome, host) {
  let reg;
  try { reg = readRegistry(harnessHome); } catch { return []; }
  if (!host || !reg || reg.schema !== 2) return [];
  const lines = [];
  for (const entry of reg.repos) {
    const top = entry && typeof entry.path === 'string' ? entry.path : null;
    if (!top || entry.home !== host || !fs.existsSync(path.join(top, '.agents', 'harness.json'))) continue;
    const v = hooksPathOf(top);
    if (!v || fs.statSync(path.resolve(top, v), { throwIfNoEntry: false })?.isDirectory()) continue;
    const fix = /(^|\/)\.husky\/_\/?$/.test(v) ? `run husky in ${top} (its prepare script) to recreate it` : `git -C ${top} config core.hooksPath "${path.join(top, '.githooks')}"`;
    lines.push(fail('hooks-off', `${entry.project || top}: core.hooksPath ${v} names no directory, so git runs no hook at all: ${fix}`));
  }
  return lines.length ? lines : [ok('hooks-off')];
}

// 6. wire-<host> and allow-enterworktree
const HOST_FILE = { claude: claudeSettingsPath, codex: codexHooksPath, zcode: zcodeConfigPath };

function checkWire(home, name, shim) {
  const file = HOST_FILE[name](home);
  const read = readJson(file);
  if (read.error) return [fail(`wire-${name}`, read.error)];
  const doc = read.value;
  const hooks = name === 'zcode' ? doc.hooks?.events : doc.hooks;
  if (hooks !== undefined && !isObject(hooks)) return [fail(`wire-${name}`, `${file}: the hooks are not an object`)];
  let plan;
  try { plan = planHooks(hooks, hookRows(name), { shim }); } catch (err) { return [fail(`wire-${name}`, err.message)]; }
  const problems = [];
  if (plan.added.length || plan.removed.length) {
    problems.push(`added ${plan.added.length} removed ${plan.removed.length}${read.exists ? '' : ` (no ${file})`}; run harness install`);
  }
  if (name === 'zcode' && hooks !== undefined && doc.hooks.enabled !== true) problems.push('hooks.enabled is not true');
  const lines = [problems.length ? fail(`wire-${name}`, problems.join('; ')) : ok(`wire-${name}`)];
  if (name === 'claude') {
    const allow = doc.permissions?.allow;
    lines.push(Array.isArray(allow) && allow.includes('EnterWorktree')
      ? ok('allow-enterworktree')
      : fail('allow-enterworktree', `EnterWorktree is not in permissions.allow of ${file}; run harness install`));
  }
  return lines;
}

// 7. codex-agents
function expectedAgents(harnessHome) {
  try {
    const dir = path.join(harnessHome, 'runtime', 'current', 'agents');
    const names = fs.readdirSync(dir).filter(f => f.endsWith('.md')).map(f => f.slice(0, -3));
    return OWN_AGENTS.filter(n => names.includes(n));
  } catch {
    return [...OWN_AGENTS];
  }
}

function checkCodexAgents(home, harnessHome) {
  const dir = codexAgentsDir(home);
  const missing = [];
  const foreign = [];
  for (const name of expectedAgents(harnessHome)) {
    let text;
    try { text = fs.readFileSync(path.join(dir, `${name}.toml`), 'utf8'); } catch { missing.push(name); continue; }
    if (!text.startsWith(GENERATED)) foreign.push(name);
  }
  const why = [];
  if (missing.length) why.push(`missing ${missing.join(', ')}`);
  if (foreign.length) why.push(`not generated ${foreign.join(', ')}`);
  return [why.length ? fail('codex-agents', `${why.join('; ')} in ${dir}; run harness install`) : ok('codex-agents')];
}

// 8. codex-hook-trust. Codex 0.169 keeps a per-hook review status (new, trusted, modified since last
// trusted) and its trusted hashes in its own state; neither the key of a hook nor what the hash covers is
// documented, so doctor cannot tell from files whether <home>/.codex/hooks.json at its current content is
// trusted. It reads nothing of Codex's trust state and says so in an OK line with the one approval step
// (js.19: a WARN on every run, trusted or not, taught nothing).
function checkCodexTrust(home) {
  const file = codexHooksPath(home);
  return [`${ok('codex-hook-trust')} not checked: Codex keeps the trust of ${file} in its own state; if a Codex session shows "Hooks need review", ${CODEX_TRUST_STEP}`];
}

// 9. hook-noop
function harnessJsonAbove(dir) {
  for (let d = dir; ; d = path.dirname(d)) {
    const p = path.join(d, '.agents', 'harness.json');
    if (fs.existsSync(p)) return p;
    if (path.dirname(d) === d) return null;
  }
}

/** Run the shim once as `hook session-resume` in its own process group: {code, ms}. */
function runHookOnce(shim, cwd, timeoutMs = 5000) {
  return new Promise(resolve => {
    const t0 = process.hrtime.bigint();
    let child;
    try {
      child = spawn(shim, ['hook', 'session-resume'], { cwd, detached: true, stdio: ['pipe', 'ignore', 'ignore'] });
    } catch (err) {
      resolve({ code: -1, ms: 0, error: err.message });
      return;
    }
    const killGroup = () => { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ } };
    const timer = setTimeout(killGroup, timeoutMs);
    child.stdin.on('error', () => { /* the fast path exits before it reads stdin */ });
    child.on('error', err => { clearTimeout(timer); killGroup(); resolve({ code: -1, ms: 0, error: err.message }); });
    child.on('close', (code, signal) => {
      const ms = Number(process.hrtime.bigint() - t0) / 1e6;
      clearTimeout(timer);
      killGroup();
      resolve({ code: signal ? `signal ${signal}` : code, ms });
    });
    child.stdin.end('{}');
  });
}

/**
 * The hook-noop line for a median over the budget or not (js.19): over HOOK_NOOP_FAIL_MS on a host whose
 * 1-minute load is above its cpu count is a WARN that names the load, since a busy server at nice 19 is
 * slow for every process, not for the hook alone.
 */
export function noopVerdict({ median, load = os.loadavg()[0], cpus = os.cpus().length || 1 }) {
  const m = `median ${median.toFixed(1)} ms`;
  if (median > HOOK_NOOP_FAIL_MS) {
    if (load > cpus) return warn('hook-noop', `${m}, over ${HOOK_NOOP_FAIL_MS} ms on a busy host (load ${load.toFixed(1)} on ${cpus} cpus)`);
    return fail('hook-noop', `${m}, over ${HOOK_NOOP_FAIL_MS} ms`);
  }
  if (median > HOOK_NOOP_WARN_MS) return warn('hook-noop', `${m}, over ${HOOK_NOOP_WARN_MS} ms`);
  return `${ok('hook-noop')} ${m}`;
}

async function checkHookNoop(shim) {
  try { fs.accessSync(shim, fs.constants.X_OK); } catch { return [fail('hook-noop', `no executable shim at ${shim}`)]; }
  const dir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'harness-doctor-probe-'));
  try {
    const above = harnessJsonAbove(dir);
    if (above) return [warn('hook-noop', `skipped: ${above} lies above the temp dir ${dir}`)];
    const probe = async () => {
      const runs = [];
      for (let i = 0; i < HOOK_NOOP_RUNS; i += 1) runs.push(await runHookOnce(shim, dir));
      return { bad: runs.find(r => r.code !== 0), median: runs.map(r => r.ms).sort((a, b) => a - b)[Math.floor(HOOK_NOOP_RUNS / 2)] };
    };
    let { bad, median } = await probe();
    if (bad) return [fail('hook-noop', `exit ${bad.code}${bad.error ? ` (${bad.error})` : ''}; median ${median.toFixed(1)} ms`)];
    // over the budget: one more round before a verdict, the faster round counts (a burst of load passes)
    if (median > HOOK_NOOP_FAIL_MS) {
      const again = await probe();
      if (again.bad) return [fail('hook-noop', `exit ${again.bad.code}${again.bad.error ? ` (${again.bad.error})` : ''}; median ${again.median.toFixed(1)} ms`)];
      median = Math.min(median, again.median);
    }
    return [noopVerdict({ median })];
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Run every check; returns {ok, lines}. `hosts` = {claude, codex, zcode} booleans, default detectHosts(home).
 * `now` is accepted for the command wrapper and unused by the checks. `cwd` is where repo-unregistered
 * looks for the harness repository.
 */
export async function doctor({ home = os.homedir(), harnessHome, hosts, now, probeHook = true, cwd = process.cwd() } = {}) {
  void now;
  const hh = harnessHome ?? path.join(home, '.agents', 'harness');
  const shim = path.join(hh, 'bin', 'harness');
  const chosen = hosts ? { claude: Boolean(hosts.claude), codex: Boolean(hosts.codex), zcode: Boolean(hosts.zcode) } : detectHosts(home);
  const lines = [];
  const guard = (check, fn) => {
    try { lines.push(...fn()); } catch (err) { lines.push(fail(check, err.message)); }
  };
  guard('runtime-current', () => checkRuntime(hh));
  guard('shim', () => checkShim(hh, shim));
  guard('node', () => checkNode());
  guard('path-link', () => checkPathLink(home, shim));
  let host = null;
  guard('host', () => { const r = checkHost(hh); host = r.host; return r.lines; });
  guard('registry', () => checkRegistry(hh, host));
  guard('repo-unregistered', () => checkRepoRegistered(hh, host, cwd));
  guard('hooks-off', () => checkHooksOff(hh, host));
  for (const name of ['claude', 'codex', 'zcode']) if (chosen[name]) guard(`wire-${name}`, () => checkWire(home, name, shim));
  if (chosen.codex) {
    guard('codex-agents', () => checkCodexAgents(home, hh));
    guard('codex-hook-trust', () => checkCodexTrust(home));
  }
  if (probeHook) {
    try { lines.push(...await checkHookNoop(shim)); } catch (err) { lines.push(fail('hook-noop', err.message)); }
  }
  // C6: the run ends with `DOCTOR OK`, or with the FAIL lines (one per failure, moved after the rest).
  const failLines = lines.filter(l => l.startsWith('DOCTOR FAIL '));
  const rest = lines.filter(l => !l.startsWith('DOCTOR FAIL '));
  if (!failLines.length) return { ok: true, lines: [...rest, 'DOCTOR OK'] };
  return { ok: false, lines: [...rest, ...failLines] };
}
