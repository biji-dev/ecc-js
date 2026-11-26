// harness-bootstrap migrate: the orchestration behind `harness migrate --dry-run|--apply|--check` (C6).
// It composes the pieces the other migrate modules build (manifest, history, bindings plan, files plan,
// report, apply, stubs) and decides nothing of its own: every planning rule lives in those modules.
// runtime/commands/migrate.mjs is the argv layer on top of it. It writes only under `top` (through
// applyMigration and writeStubs) and under ctx.home (the snapshot, and this repository's repos.json entry
// after a READY apply, DEC-36); every path comes from ctx. The checks run in their own process group, TERM then
// KILL at the limit.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readHost, HOST_NAME } from '../install/hostfile.mjs';
import { readRegistry, registerRepo } from '../install/registry.mjs';
import { stubsState, writeStubs } from '../stubs/index.mjs';
import { ALIASES, FILE, validateBindings } from '../lib/bindings.mjs';
import { applyMigration } from './apply.mjs';
import { planBindings } from './bindings-plan.mjs';
import { linkedWorktreeBlock, planFiles, planGates } from './files-plan.mjs';
import { loadHistory } from './history.mjs';
import { readManifest } from './manifest.mjs';
import { formatPlan } from './report.mjs';

export const MODES = ['dry-run', 'apply', 'check'];
// The checks apply runs as children of this runtime's own CLI: before anything is deleted (a DIFF or FAIL
// restores), and after (anything but OK is a DIFF).
const CHECKS = [
  { name: 'replay', args: (oldDir) => ['replay', '--old', oldDir], timeoutMs: 600 * 1000 },
  { name: 'matrix', args: () => ['guard', 'matrix'], timeoutMs: 600 * 1000 },
];
const AFTER_CHECKS = [
  { name: 'tests', args: () => ['tests', 'time', '--top', '10'], timeoutMs: 1800 * 1000 },
];
const MAX_DIFF_LINES = 20;

const one = (s) => String(s).replace(/\r?\n/g, '\\n');
const nonEmpty = (text) => String(text ?? '').split(/\r?\n/).filter((l) => l.trim() !== '');
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const firstLine = (e) => one(String((e && e.message) || e).split('\n')[0]);

/** The git environment of files-plan.mjs and apply.mjs: GIT_* dropped but the config and ceiling switches. */
function gitEnv() {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (!k.startsWith('GIT_') || /^GIT_CONFIG_(GLOBAL|NOSYSTEM|SYSTEM)$/.test(k) || k === 'GIT_CEILING_DIRECTORIES') env[k] = v;
  }
  return env;
}

/** `git rev-parse --show-toplevel` from cwd, or null outside a repository. */
export function gitTop(cwd) {
  const r = spawnSync('git', ['rev-parse', '--show-toplevel'], {
    cwd, env: gitEnv(), encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (r.error || r.status !== 0) return null;
  const top = String(r.stdout || '').trim();
  return top || null;
}

/** host.json's host name under home, or null when the file is missing, unreadable or names no valid host. */
function hostOf(home) {
  try {
    const h = readHost(home);
    return isObject(h) && typeof h.host === 'string' && HOST_NAME.test(h.host) ? h.host : null;
  } catch {
    return null;
  }
}

const realOf = (p) => {
  try {
    return realpathSync(p);
  } catch {
    return null;
  }
};

/** existing.project, else the repos.json entry for top, else top's basename. */
function projectOf(top, home, existing) {
  if (existing && typeof existing.project === 'string' && existing.project) return existing.project;
  let reg = null;
  try {
    reg = readRegistry(home);
  } catch {
    reg = null; // an unreadable repos.json names no project; the basename stands
  }
  const real = realOf(top);
  for (const e of (reg && Array.isArray(reg.repos) ? reg.repos : [])) {
    if (!e || typeof e.path !== 'string' || typeof e.project !== 'string' || !e.project) continue;
    if (real !== null && realOf(e.path) === real) return e.project;
  }
  return basename(top);
}

/** The mainline a harness.json names: a string, or an array's first string; else main. */
function mainlineOf(obj) {
  const v = isObject(obj) ? obj.mainline : undefined;
  if (typeof v === 'string' && v) return v;
  if (Array.isArray(v) && typeof v[0] === 'string' && v[0]) return v[0];
  return 'main';
}

/**
 * F-39 (DEC-41): the mainline a linked worktree's block names, read best effort from harness.json, else from
 * the old install's bindings, else main: nothing that fails to parse here hides the block.
 */
function worktreeMainline({ top, ctx, host }) {
  try {
    const text = readFileSync(join(top, ...FILE.split('/')), 'utf8');
    return mainlineOf(JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text));
  } catch { /* none, or not JSON */ }
  try {
    const m = readManifest(top);
    if (m) {
      const b = planBindings({
        top, manifest: m.manifest, history: loadHistory(), runtimeDir: ctx.runtimeDir, aliasOf, host, project: projectOf(top, ctx.home, null), accept: [], existing: null, validate,
      });
      return mainlineOf(b.harnessJson);
    }
  } catch { /* unread */ }
  return 'main';
}

const aliasOf = (m, n) => (ALIASES[`${m}:${n}`] || ALIASES[n] || null)?.field ?? null;
const validate = (obj) => validateBindings(obj, `${JSON.stringify(obj, null, 2)}\n`);

export const KILL_GRACE_MS = 5000;
const MAX_OUTPUT = 64 * 1024 * 1024;

/**
 * One check as a child of this runtime's CLI, run at top with HARNESS_HOME = home and no NODE_* variable.
 * The child leads its own process group: at c.timeoutMs (or one stream past 64 MiB) the group gets SIGTERM,
 * then SIGKILL KILL_GRACE_MS later if the check has not ended. After a stop the check settles only when the
 * group is gone (at close, else right after the SIGKILL), or KILL_GRACE_MS after the SIGKILL with what was
 * read while a pipe is still open.
 * -> Promise<{status: OK|DIFF|FAIL|SKIP, lines}>
 */
export function childCheck(c, { runtimeDir, home, top, oldDir }) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!k.startsWith('NODE_')) env[k] = v;
  env.HARNESS_HOME = home;
  return new Promise((resolve) => {
    const text = { stdout: '', stderr: '' };
    const bytes = { stdout: 0, stderr: 0 };
    const timers = [];
    let child = null;
    let stopped = null; // 'timeout' | 'overflow' once the stop began
    let settled = false;
    let closed = false;
    let exit = { code: null, signal: null };
    const err = () => nonEmpty(text.stderr);
    const lastErr = () => {
      const e = err();
      return e.length ? e[e.length - 1] : null;
    };
    const finish = (r) => {
      if (settled) return;
      settled = true;
      for (const t of timers) clearTimeout(t);
      resolve(r);
    };
    const killGroup = (sig) => {
      try {
        process.kill(-child.pid, sig);
      } catch {
        // ESRCH: the group has already gone
      }
    };
    const result = () => {
      if (stopped === 'timeout') {
        const last = lastErr();
        return { status: 'FAIL', lines: [`timed out after ${c.timeoutMs / 1000} s`, ...(last ? [last] : [])] };
      }
      if (stopped === 'overflow') return { status: 'FAIL', lines: ['output over 64 MiB'] };
      const { code, signal } = exit;
      if (code === 3 && text.stderr.includes('NOT BUILT')) return { status: 'SKIP', lines: ['not built in this runtime'] };
      if (code === 0) return { status: 'OK', lines: nonEmpty(text.stdout) };
      if (code === 1) return { status: 'DIFF', lines: [...nonEmpty(text.stdout), ...err()].slice(0, MAX_DIFF_LINES) };
      return { status: 'FAIL', lines: [lastErr() ?? (code === null ? `killed by ${signal}` : `exit ${code}`)] };
    };
    const groupAlive = () => {
      try {
        process.kill(-child.pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    const stop = (why) => {
      if (stopped || settled) return;
      stopped = why;
      killGroup('SIGTERM');
      timers.push(setTimeout(() => {
        if (settled) return;
        killGroup('SIGKILL');
        // close came while a member of the group lived on: the KILL above was the last step
        if (closed) {
          finish(result());
          return;
        }
        // backstop: a process that left the group may still hold a pipe
        timers.push(setTimeout(() => {
          child.stdout.destroy();
          child.stderr.destroy();
          finish(result());
        }, KILL_GRACE_MS));
      }, KILL_GRACE_MS));
    };
    try {
      child = spawn(process.execPath, [join(runtimeDir, 'runtime', 'harness.mjs'), ...c.args(oldDir)], {
        cwd: top, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (error) {
      finish({ status: 'FAIL', lines: [firstLine(error)] });
      return;
    }
    for (const name of ['stdout', 'stderr']) {
      child[name].setEncoding('utf8');
      child[name].on('data', (chunk) => {
        if (bytes[name] > MAX_OUTPUT) return;
        bytes[name] += Buffer.byteLength(chunk, 'utf8');
        if (bytes[name] > MAX_OUTPUT) stop('overflow');
        else text[name] += chunk;
      });
    }
    timers.push(setTimeout(() => stop('timeout'), c.timeoutMs));
    child.on('error', (error) => finish({ status: 'FAIL', lines: [lastErr() ?? firstLine(error)] }));
    child.on('exit', (code, signal) => { exit = { code, signal }; });
    child.on('close', (code, signal) => {
      exit = { code, signal };
      closed = true;
      // after a stop the check settles only once the group is gone; else the KILL timer settles it
      if (stopped && groupAlive()) return;
      finish(result());
    });
  });
}

const asCheck = (c, base) => ({ name: c.name, run: async ({ top, oldDir }) => childCheck(c, { ...base, top, oldDir }) });

/** `harness migrate --check`: runtime/migrate/check.mjs's checkMigration, or SKIP when that file is not built. */
async function check({ top, ctx }) {
  const file = join(ctx.runtimeDir, 'runtime', 'migrate', 'check.mjs');
  const url = pathToFileURL(file).href;
  let mod;
  try {
    mod = await import(url);
  } catch (error) {
    if (error && error.code === 'ERR_MODULE_NOT_FOUND' && (error.url === url || !existsSync(file))) {
      return { code: 1, lines: ['MIGRATE check SKIP not built', 'MIGRATE BLOCKED check not built'], snapshotDir: null };
    }
    throw error;
  }
  const r = await mod.checkMigration({ top, harnessHome: ctx.home, runtimeDir: ctx.runtimeDir });
  return { code: r.code, lines: Array.isArray(r.lines) ? r.lines : [], snapshotDir: null };
}

/** No manifest and a harness.json: the stubs are refreshed when one is not current, nothing else. */
async function refreshStubs({ top, existing, lines }) {
  const mainline = mainlineOf(existing);
  try {
    const state = stubsState({ top, mainline });
    if (Object.values(state).some((s) => s !== 'ok')) {
      const r = await writeStubs({ top, mainline });
      lines.push(...r.lines.map(one));
    }
  } catch (error) {
    lines.push(`MIGRATE stubs FAIL ${firstLine(error)}`, 'MIGRATE BLOCKED stubs');
    return 1;
  }
  return 0;
}

/**
 * DEC-36: this repository's repos.json entry (registry.mjs registerRepo), planned or, with `write`, written.
 * -> {ok, line}: `MIGRATE register OK|ADD <project>|SKIP <why>`, or a FAIL line with ok false.
 */
function register({ top, ctx, host, project, home, write }) {
  let r;
  try {
    r = registerRepo({ harnessHome: ctx.home, top, project, home, host, write });
  } catch (error) {
    r = { status: 'FAIL', why: firstLine(error) };
  }
  if (r.status === 'OK') return { ok: true, line: 'MIGRATE register OK' };
  if (r.status === 'ADD') return { ok: true, line: `MIGRATE register ADD ${one(project)}` };
  if (r.status === 'SKIP') return { ok: true, line: `MIGRATE register SKIP ${one(r.why)}` };
  return { ok: false, line: `MIGRATE register FAIL ${one(r.why)}` };
}

/** `lines` with `line` put before the last one (the READY line). */
const beforeLast = (lines, line) => [...lines.slice(0, -1), line, ...lines.slice(-1)];

/**
 * Runs one migrate mode for the repository holding cwd.
 * {mode: 'dry-run'|'apply'|'check', accept: [key], cwd, ctx: {home, runtimeDir}} -> {mode, code, ready, lines, snapshotDir}
 */
export async function runMigrate({ mode, accept = [], cwd = process.cwd(), ctx }) {
  if (!MODES.includes(mode)) throw new Error(`migrate: unknown mode ${JSON.stringify(mode)}`);
  const done = ({ code, lines, snapshotDir = null }) => ({ mode, code, ready: code === 0, lines, snapshotDir });
  const blocked = (why, lines = []) => done({ code: 1, lines: [...lines, `MIGRATE BLOCKED ${one(why)}`] });

  const top = gitTop(cwd);
  if (top === null) return blocked('not inside a git repository');
  const host = hostOf(ctx.home);
  if (host === null) return blocked(`no host.json under ${ctx.home}: run harness install first`);

  if (mode === 'check') return done(await check({ top, ctx }));
  // DEC-39 (b), F-39: a linked worktree takes the migration from its main checkout; it blocks before any
  // file of the repository is parsed, and nothing is written
  if (linkedWorktreeBlock(top) !== null) return blocked(linkedWorktreeBlock(top, worktreeMainline({ top, ctx, host })));

  // the plan
  let existing = null;
  const hjFile = join(top, ...FILE.split('/'));
  if (existsSync(hjFile)) {
    try {
      const text = readFileSync(hjFile, 'utf8');
      existing = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
    } catch (error) {
      return blocked(`invalid ${FILE}: ${firstLine(error)}`);
    }
    if (!isObject(existing)) return blocked(`invalid ${FILE}: not a JSON object`);
  }
  let m;
  try {
    m = readManifest(top);
  } catch (error) {
    return blocked(firstLine(error));
  }
  const project = projectOf(top, ctx.home, existing);
  // DEC-36: the registration is planned before anything is written, and written only after a READY apply.
  const reg = { top, ctx, host, project };
  const regBlocked = (lines, line) => done({ code: 1, lines: [...lines, line, 'MIGRATE BLOCKED register'] });

  if (!m) {
    const report = formatPlan({ manifest: null, harnessJson: existing });
    if (!report.ready) return done({ code: 1, lines: report.lines });
    const home = existing.home;
    const planned = register({ ...reg, home, write: false });
    if (!planned.ok) return regBlocked(report.lines.slice(0, -1), planned.line);
    if (mode === 'dry-run') return done({ code: 0, lines: beforeLast(report.lines, planned.line) });
    const lines = [];
    const code = await refreshStubs({ top, existing, lines });
    if (code !== 0) return done({ code, lines });
    const written = register({ ...reg, home, write: true });
    if (!written.ok) return regBlocked(lines, written.line);
    return done({ code: 0, lines: [...lines, written.line, 'MIGRATE READY nothing to do'] });
  }

  let bindings;
  let files;
  let report;
  try {
    const history = loadHistory();
    bindings = planBindings({
      top, manifest: m.manifest, history, runtimeDir: ctx.runtimeDir, aliasOf, host, project, accept, existing, validate,
    });
    files = planFiles({
      top,
      manifest: m.manifest,
      history,
      gates: bindings.harnessJson?.gates ?? [],
      registry: bindings.harnessJson?.registry ?? '.claude/registry.md',
      stateDir: bindings.harnessJson?.dirs?.state ?? null,
      mainline: mainlineOf(bindings.harnessJson),
    });
    // F-2 (DEC-33): a carried gate that runs a provided copy runs the runtime's script instead; any
    // other deleted file a gate names blocks. DEC-37: a harness self-test gate (or part) is dropped;
    // DEC-38: every test file the manifest lists is one. planFiles above read the original gate commands.
    const g = planGates(bindings.harnessJson?.gates, files.provided, ctx.runtimeDir, top, files.selfTests);
    if (Array.isArray(g.gates)) bindings.harnessJson.gates = g.gates;
    bindings.gateRewrites = g.rewrites;
    bindings.gateDrops = g.drops;
    if (g.blocked.length) {
      files.blocked = [...new Set([...files.blocked, ...g.blocked])].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
    }
    report = formatPlan({ manifest: m, bindings, files, harnessJson: existing });
  } catch (error) {
    return blocked(`plan failed: ${firstLine(error)}`);
  }

  if (!report.ready) return done({ code: 1, lines: report.lines });
  const home = bindings.harnessJson?.home;
  const planned = register({ ...reg, home, write: false });
  if (!planned.ok) return regBlocked(report.lines.slice(0, -1), planned.line);
  if (mode === 'dry-run') return done({ code: 0, lines: beforeLast(report.lines, planned.line) });

  // apply
  const lines = report.lines.slice(0, -1);
  const mainline = bindings.harnessJson.mainline ?? 'main';
  const base = { runtimeDir: ctx.runtimeDir, home: ctx.home };
  const r = await applyMigration({
    top,
    harnessHome: ctx.home,
    project,
    plan: { manifest: m.manifest, bindings, files, ready: true },
    writeStubs: ({ top: t }) => writeStubs({ top: t, mainline }),
    checks: CHECKS.map((c) => asCheck(c, base)),
    afterChecks: AFTER_CHECKS.map((c) => asCheck(c, base)),
    runtimeDir: ctx.runtimeDir,
  });
  const snapshotDir = r.snapshotDir ?? null;
  if (r.code !== 0) return done({ code: r.code, lines: [...lines, ...r.lines], snapshotDir });
  const written = register({ ...reg, home, write: true });
  if (!written.ok) return done({ code: 1, lines: [...lines, ...r.lines.slice(0, -1), written.line, 'MIGRATE BLOCKED register'], snapshotDir });
  return done({ code: 0, lines: [...lines, ...beforeLast(r.lines, written.line)], snapshotDir });
}
