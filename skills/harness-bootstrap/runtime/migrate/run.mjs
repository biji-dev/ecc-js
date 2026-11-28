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
import { oneLine, planBindings } from './bindings-plan.mjs';
import { linkedWorktreeBlock, planFiles, planGates } from './files-plan.mjs';
import { loadHistory } from './history.mjs';
import { readManifest } from './manifest.mjs';
import { formatPlan } from './report.mjs';

export const MODES = ['dry-run', 'apply', 'check'];
const MAX_DETAIL_LINES = 20;

// C6 (B-4): one physical line, every line break and control character escaped (bindings-plan.mjs)
const one = oneLine;
const nonEmpty = (text) => String(text ?? '').split(/\r?\n/).filter((l) => l.trim() !== '');
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const firstLine = (e) => one(String((e && e.message) || e).split('\n')[0]);

// DEC-47: each check's summary, (code 0|1, the child's stdout lines, the last stderr line or null) ->
// {status, lines}. lines[0] is `MIGRATE <name> <status> ...`; then at most MAX_DETAIL_LINES of the child's own
// lines, unchanged. A FAIL gives plain lines: the reason, then the last stderr line.
const failOf = (reason, errLast) => ({ status: 'FAIL', lines: [reason, ...(errLast === null || errLast === undefined ? [] : [errLast])] });
const detailsOf = (...groups) => groups.flat().slice(0, MAX_DETAIL_LINES);
/** The last line of `out` that matches `re`, as its match, or null. */
const lastMatch = (out, re) => {
  let m = null;
  for (const l of out) m = re.exec(l) ?? m;
  return m;
};

const SAME_RE = /^REPLAY SAME (\d+)$/;
const SKIP_RE = /^REPLAY SKIP (.+)$/;
const ACCEPT_SKIP_RE = /^REPLAY SKIP accept \((.*)\)$/;
const RELEASE_RE = /^REPLAY RELEASE (v\d+) (manifest|best-match|flag|accepted [0-9a-f]{12})$/;
const ACCEPTED_SUFFIX = ' ACCEPTED';

/**
 * `harness replay --old <dir> [--accept <file>]` (C6, Amendment A, DEC-60): DIFF, SKIP when nothing was
 * compared, FAIL when nothing was compared and no skip was named (a replay gone silent blocks), else OK. A
 * `REPLAY DIFF ... ACCEPTED` line is counted apart (never open); a `REPLAY SKIP accept (<why>)` line is a detail
 * among the skips, never counted in SKIP <s> and never a SKIP summary's reason. With `accept` (--accept was
 * given) the OK and DIFF lines carry ` ACCEPTED <a>`, and the result carries
 * accept: {given, inForce, why, accepted} (accepted: the ACCEPTED lines without the suffix, in order).
 */
export function replaySummary(code, out, errLast, { accept = false } = {}) {
  const open = [];
  const intended = [];
  const accepted = [];
  const skips = [];
  const acceptSkips = [];
  const others = [];
  const release = lastMatch(out, RELEASE_RE);
  for (const l of out) {
    if (SAME_RE.test(l) || RELEASE_RE.test(l)) continue;
    if (l.startsWith('REPLAY DIFF ')) {
      if (/ INTENDED \S+$/.test(l)) intended.push(l);
      else if (l.endsWith(ACCEPTED_SUFFIX) && !l.includes(' INTENDED ')) accepted.push(l);
      else open.push(l);
    } else if (SKIP_RE.test(l)) {
      skips.push(l);
      if (ACCEPT_SKIP_RE.test(l)) acceptSkips.push(l);
    } else others.push(l);
  }
  const r = replayStatus({ code, out, errLast, release, open, intended, accepted, skips, others, accept });
  if (!accept) return r;
  const inForce = Boolean(release && release[2].startsWith('accepted ')) || accepted.length > 0;
  const why = acceptSkips.length ? ACCEPT_SKIP_RE.exec(acceptSkips[0])[1] : 'replay named no reason';
  return { ...r, accept: { given: true, inForce, why, accepted: accepted.map((l) => l.slice(0, -ACCEPTED_SUFFIX.length)) } };
}

/** replaySummary's status and lines from the classified lines. */
function replayStatus({ code, out, errLast, release, open, intended, accepted, skips, others, accept }) {
  const same = lastMatch(out, SAME_RE);
  if (!same) return failOf(`no REPLAY SAME line (exit ${code})`, errLast);
  const n = Number(same[1]);
  const tail = release ? ` RELEASE ${release[1]} ${release[2]}` : '';
  const counted = skips.filter((l) => !ACCEPT_SKIP_RE.test(l));
  const m = intended.length;
  const k = open.length;
  const a = accepted.length;
  const acc = accept ? ` ACCEPTED ${a}` : '';
  if (code === 1 || k > 0) {
    return { status: 'DIFF', lines: [`MIGRATE replay DIFF SAME ${n} INTENDED ${m} DIFF ${k}${acc}${tail}`, ...detailsOf(open, skips, accepted, intended, others)] };
  }
  // an accepted DIFF was compared: only a run with nothing compared, intended or accepted is the SKIP or FAIL
  if (n === 0 && m === 0 && a === 0 && counted.length) {
    const reason = SKIP_RE.exec(counted[0])[1];
    const at = skips.indexOf(counted[0]);
    return { status: 'SKIP', lines: [`MIGRATE replay SKIP ${reason}${tail}`, ...detailsOf([...skips.slice(0, at), ...skips.slice(at + 1)], intended, others)] };
  }
  if (n === 0 && m === 0 && a === 0) return failOf('compared nothing and named no skip', errLast);
  const s = counted.length ? ` SKIP ${counted.length}` : '';
  return { status: 'OK', lines: [`MIGRATE replay OK SAME ${n} INTENDED ${m}${acc}${s}${tail}`, ...detailsOf(skips, accepted, intended, others)] };
}

const TOTAL_RE = /^MATRIX (\d+)\/(\d+)$/;

/** `harness guard matrix` (C6): DIFF below 100%, SKIP with no rows, else OK. */
export function matrixSummary(code, out, errLast) {
  const total = lastMatch(out, TOTAL_RE);
  if (!total) return failOf(`no MATRIX <pass>/<total> line (exit ${code})`, errLast);
  const pass = Number(total[1]);
  const all = Number(total[2]);
  const fails = out.filter((l) => l.startsWith('MATRIX FAIL '));
  const others = out.filter((l) => !l.startsWith('MATRIX FAIL ') && !TOTAL_RE.test(l));
  const details = detailsOf(fails, others);
  if (code === 1 || pass < all) return { status: 'DIFF', lines: [`MIGRATE matrix DIFF ${pass}/${all}`, ...details] };
  if (all === 0) return { status: 'SKIP', lines: ['MIGRATE matrix SKIP no rows', ...details] };
  return { status: 'OK', lines: [`MIGRATE matrix OK ${pass}/${all}`, ...details] };
}

const TT_TOTAL_RE = /^TESTTIME total (\d+) (\d+) files$/;
const TT_SKIPPED_RE = /^TESTTIME skipped (.+)$/;
const TT_NONE = 'TESTTIME no bound gates';
const TT_FILE_RE = /^TESTTIME \d+ /;

/** `harness tests time --top 10` (C6): OK when a file was timed; exit 1 is SKIP when it names a reason. */
export function testsSummary(code, out, errLast) {
  const total = lastMatch(out, TT_TOTAL_RE);
  const skipped = [];
  const files = [];
  const others = [];
  let none = false;
  for (const l of out) {
    if (TT_TOTAL_RE.test(l)) continue;
    if (l === TT_NONE) none = true;
    else if (TT_SKIPPED_RE.test(l)) skipped.push(l);
    else if (TT_FILE_RE.test(l)) files.push(l);
    else others.push(l);
  }
  if (code === 0) {
    if (!total) return failOf('no TESTTIME total line (exit 0)', errLast);
    return {
      status: 'OK',
      lines: [`MIGRATE tests OK FILES ${Number(total[2])} MS ${Number(total[1])} SKIPPED ${skipped.length}`, ...detailsOf(skipped, files, others)],
    };
  }
  if (none) return { status: 'SKIP', lines: ['MIGRATE tests SKIP no bound gates', ...detailsOf(skipped, files, others)] };
  if (skipped.length) {
    const reason = TT_SKIPPED_RE.exec(skipped[0])[1];
    return { status: 'SKIP', lines: [`MIGRATE tests SKIP ${reason}`, ...detailsOf(skipped.slice(1), files, others)] };
  }
  return failOf('no TESTTIME reason (exit 1)', errLast);
}

// The checks apply runs as children of this runtime's own CLI: before anything is deleted (a DIFF or FAIL
// restores), and after (anything but OK is a DIFF). Each one's summary reads its exit 0 or 1. args(oldDir,
// {acceptFile}) and summary(code, lines, errLast, {accept}): only replay reads the --accept file (DEC-60).
export const CHECKS = [
  {
    name: 'replay',
    args: (oldDir, { acceptFile = null } = {}) => ['replay', '--old', oldDir, ...(acceptFile !== null ? ['--accept', acceptFile] : [])],
    timeoutMs: 600 * 1000,
    summary: replaySummary,
  },
  { name: 'matrix', args: () => ['guard', 'matrix'], timeoutMs: 600 * 1000, summary: matrixSummary },
];
export const AFTER_CHECKS = [
  { name: 'tests', args: () => ['tests', 'time', '--top', '10'], timeoutMs: 1800 * 1000, summary: testsSummary },
];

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
        top, manifest: m.manifest, history: loadHistory(), runtimeDir: ctx.runtimeDir, aliasOf, host, project: projectOf(top, ctx.home, null), existing: null, validate,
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
 * read while a pipe is still open. An exit 0 or 1 goes to c.summary when the check has one. onOutput, when
 * given, is called once before the promise settles with {status, code, signal, stopped, stdout, stderr}: the
 * whole text read (capped at MAX_OUTPUT). acceptFile (an absolute path, or null) goes to c.args and, as
 * {accept}, to c.summary.
 * -> Promise<{status: OK|DIFF|FAIL|SKIP, lines[, accept]}>
 */
export function childCheck(c, { runtimeDir, home, top, oldDir, onOutput, acceptFile = null }) {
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
      if (typeof onOutput === 'function') {
        try {
          onOutput({ status: r.status, code: exit.code, signal: exit.signal, stopped, stdout: text.stdout, stderr: text.stderr });
        } catch {
          // a sink that throws never keeps the check from settling
        }
      }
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
      if (c.summary && (code === 0 || code === 1)) {
        try {
          return c.summary(code, nonEmpty(text.stdout), lastErr(), { accept: acceptFile !== null });
        } catch (error) {
          return { status: 'FAIL', lines: [`summary threw: ${firstLine(error)}`] };
        }
      }
      if (code === 0) return { status: 'OK', lines: nonEmpty(text.stdout) };
      if (code === 1) return { status: 'DIFF', lines: [...nonEmpty(text.stdout), ...err()].slice(0, MAX_DETAIL_LINES) };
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
      child = spawn(process.execPath, [join(runtimeDir, 'runtime', 'harness.mjs'), ...c.args(oldDir, { acceptFile })], {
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

/** One table entry as an apply check; each child's whole output goes to sink as {name, ...output}. */
const asCheck = (c, base, sink) => ({
  name: c.name,
  run: async ({ top, oldDir }) => childCheck(c, { ...base, top, oldDir, onOutput: (o) => sink.push({ name: c.name, ...o }) }),
});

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
 * -> {ok, line}: `MIGRATE register OK|ADD <project>|SET <project> home <home>|SKIP <why>`, or a FAIL line with ok false.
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
  if (r.status === 'SET') return { ok: true, line: `MIGRATE register SET ${one(project)} home ${one(r.entry.home)}` };
  if (r.status === 'SKIP') return { ok: true, line: `MIGRATE register SKIP ${one(r.why)}` };
  return { ok: false, line: `MIGRATE register FAIL ${one(r.why)}` };
}

/** `lines` with `line` put before the last one (the READY line). */
const beforeLast = (lines, line) => [...lines.slice(0, -1), line, ...lines.slice(-1)];

const ACCEPT_NOT_RUN = 'MIGRATE accept SKIP replay runs only at --apply';

/**
 * Runs one migrate mode for the repository holding cwd.
 * {mode: 'dry-run'|'apply'|'check', acceptFile: an absolute path or null, cwd, ctx: {home, runtimeDir}}
 * acceptFile is replay's --accept file (DEC-60): --apply passes it to the replay check; --dry-run and --check
 * run no replay and, given one, say so in one line before the last.
 * -> {mode, code, ready, lines, snapshotDir, checks}; checks holds each check child's whole output, in run
 * order ([] when none ran).
 */
export async function runMigrate({ mode, acceptFile = null, cwd = process.cwd(), ctx }) {
  if (!MODES.includes(mode)) throw new Error(`migrate: unknown mode ${JSON.stringify(mode)}`);
  const reports = [];
  const done = ({ code, lines, snapshotDir = null }) => ({
    mode, code, ready: code === 0, lines: (mode !== 'apply' && acceptFile !== null ? beforeLast(lines, ACCEPT_NOT_RUN) : lines).map(one), snapshotDir, checks: reports,
  });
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
      top, manifest: m.manifest, history, runtimeDir: ctx.runtimeDir, aliasOf, host, project, existing, validate,
    });
    files = planFiles({
      top,
      manifest: m.manifest,
      history,
      gates: bindings.harnessJson?.gates ?? [],
      registry: bindings.harnessJson?.registry ?? '.claude/registry.md',
      stateDir: bindings.harnessJson?.dirs?.state ?? null,
      mainline: mainlineOf(bindings.harnessJson),
      runtimeDir: ctx.runtimeDir,
    });
    // F-2 (DEC-33): a carried gate that runs a provided copy runs the runtime's script instead; any
    // other deleted file a gate names blocks. DEC-37: a harness self-test gate (or part) is dropped;
    // DEC-38: every test file the manifest lists is one. planFiles above read the original gate commands.
    const g = planGates(bindings.harnessJson?.gates, files.provided, ctx.runtimeDir, top, files.selfTests, files.deletedTests.map((d) => d.path));
    if (Array.isArray(g.gates)) bindings.harnessJson.gates = g.gates;
    bindings.gateRewrites = g.rewrites;
    bindings.gateDrops = g.drops;
    // M, P: a gate line the runtime would fail on every run is a `MIGRATE gates FAIL`
    bindings.gateFails = g.fails;
    // N (DEC-84): never READY with no gate left when the install registered some (all dropped by T7)
    const registered = (bindings.gatesRegistered || []).reduce((n, r) => n + r.count, 0);
    if (registered > 0 && g.drops.length && Array.isArray(g.gates) && g.gates.length === 0) {
      bindings.gateFails = [...bindings.gateFails, `none left: every gate the install registered (${registered}) is dropped as a harness self-test (T7): bind the project's own gates in .agents/harness.json`];
    }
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
  const base = { runtimeDir: ctx.runtimeDir, home: ctx.home, acceptFile };
  const r = await applyMigration({
    acceptFile,
    top,
    harnessHome: ctx.home,
    project,
    plan: { manifest: m.manifest, bindings, files, ready: true },
    writeStubs: ({ top: t }) => writeStubs({ top: t, mainline }),
    checks: CHECKS.map((c) => asCheck(c, base, reports)),
    afterChecks: AFTER_CHECKS.map((c) => asCheck(c, base, reports)),
    runtimeDir: ctx.runtimeDir,
  });
  const snapshotDir = r.snapshotDir ?? null;
  if (r.code !== 0) return done({ code: r.code, lines: [...lines, ...r.lines], snapshotDir });
  const written = register({ ...reg, home, write: true });
  if (!written.ok) return done({ code: 1, lines: [...lines, ...r.lines.slice(0, -1), written.line, 'MIGRATE BLOCKED register'], snapshotDir });
  return done({ code: 0, lines: [...lines, ...beforeLast(r.lines, written.line)], snapshotDir });
}
