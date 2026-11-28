// harness tests time (harness v14, slice S3, contract SK8): where a repository's test time goes. [M] mechanism.
/**
 *   timeTests({ top, data, topN = 10, json = false, spawnImpl, tmpDir, log }) -> Promise<exit code>
 *
 * For each bound gate (harness.json `gates`) whose command is one run-counted call (gateArgv), it
 * runs the runner's own argv once with a JUnit reporter added (timingArgv in run-counted-core.mjs)
 * and sums each testcase's time per test file (parseJunit). A gate that is no single run-counted call
 * (a lint, a build, a script) never runs: the report costs at most one full run of the test gates.
 *
 * Output (stdout, through `log`): `TESTTIME <ms> <file>`, slowest first, the top `topN`; then
 * `TESTTIME total <ms> <n> files` over every file; then `TESTTIME skipped <gate> (<why>)` per gate it
 * could not time. `json`: one line, `{ files: [{ file, ms }], totalMs, skipped: [{ gate, why }] }`,
 * files the same top N. ms are rounded to integers; a file in two gates is summed. No bound gate: the
 * one line `TESTTIME no bound gates`. Exit 0 when at least one file was timed, else 1.
 *
 * Each runner runs with cwd `top`, env = callerNodeEnv(process.env) plus the timing env, RUN_GATES_MODE=full
 * and RUN_GATES_TOP=<top>, stdio ignored, in a process group of its own.
 * DEC-40: a runner is product code, so it gets the caller's NODE_* back (the shim's HARNESS_CALLER_NODE_*). Past GATE_TIMEOUT seconds the
 * group gets SIGTERM, then SIGKILL 5 s later if it is still alive (checked every 100 ms), and the gate
 * is skipped; whatever a runner leaves in its group when it exits gets the same. The result never
 * waits for that SIGKILL, but this process does: a group that ignores SIGTERM holds it at most 5 s,
 * one that dies on SIGTERM not at all. A non-zero exit with a JUnit file still counts: a failing
 * test has a time too. SIGINT or SIGTERM to this process goes to the running group, and no further
 * gate runs (exit 128 + the signal's number). A file a runner names by an absolute path inside `top`
 * is printed relative to it.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs, timingArgv } from '../../templates/scripts/lib/run-counted-core.mjs';
import { callerNodeEnv } from '../lib/spawn.mjs';

export const GATE_TIMEOUT = 3600;
const KILL_GRACE_MS = 5000;
const POLL_MS = 100;
const UNKNOWN = '(unknown)';
const NOT_ONE = 'not one run-counted call';

// ---- JUnit XML: a scanner over start and end tags (no XML library) ---------------------------

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (v) =>
  v.replace(/&(amp|lt|gt|quot|apos|#[0-9]+|#x[0-9a-fA-F]+);/g, (m, e) => {
    if (e[0] !== '#') return ENTITIES[e];
    const cp = e[1] === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
  });

const TAG_NAME = /<([A-Za-z_][\w:.-]*)/y;
const ATTR = /\s*([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/y;
const END_TAG = /<\/\s*([A-Za-z_][\w:.-]*)\s*>/y;

/** The start tag at `i`: `{ name, attrs, selfClosing, end }`, or null when it is not one. */
function readTag(s, i) {
  TAG_NAME.lastIndex = i;
  const m = TAG_NAME.exec(s);
  if (!m) return null;
  const attrs = Object.create(null);
  let j = TAG_NAME.lastIndex;
  for (;;) {
    while (j < s.length && /\s/.test(s[j])) j++;
    if (s[j] === '>') return { name: m[1], attrs, selfClosing: false, end: j + 1 };
    if (s.startsWith('/>', j)) return { name: m[1], attrs, selfClosing: true, end: j + 2 };
    ATTR.lastIndex = j;
    const a = ATTR.exec(s);
    if (!a) return null;
    attrs[a[1]] = decode(a[2] ?? a[3]);
    j = ATTR.lastIndex;
  }
}

/** Skip a construct that is not an element (comment, CDATA, declaration, processing instruction); the index after it, or -1. */
function skipSpecial(s, i) {
  for (const [open, close] of [['<!--', '-->'], ['<![CDATA[', ']]>'], ['<?', '?>'], ['<!', '>']]) {
    if (!s.startsWith(open, i)) continue;
    const e = s.indexOf(close, i + open.length);
    return e === -1 ? s.length : e + close.length;
  }
  return -1;
}

/**
 * Seconds per test file, as milliseconds, from a JUnit XML report: Map<file, ms>. Each `<testcase>`'s
 * `time` (seconds) goes to its `file` attribute, else to the nearest enclosing `<testsuite>` with a
 * `file`, else to the top-level `<testsuite>`'s `name`; a testcase with none of them to `(unknown)`.
 * Attribute values are entity-decoded; comments and CDATA (a failure's text) are skipped whole.
 */
export function parseJunit(xml) {
  const s = String(xml ?? '');
  const out = new Map();
  const suites = [];
  let i = 0;
  while ((i = s.indexOf('<', i)) !== -1) {
    const after = skipSpecial(s, i);
    if (after !== -1) {
      i = after;
      continue;
    }
    if (s[i + 1] === '/') {
      END_TAG.lastIndex = i;
      const e = END_TAG.exec(s);
      if (e && e[1] === 'testsuite') suites.pop();
      i = e ? END_TAG.lastIndex : i + 1;
      continue;
    }
    const tag = readTag(s, i);
    if (!tag) {
      i += 1;
      continue;
    }
    i = tag.end;
    if (tag.name === 'testsuite') {
      if (!tag.selfClosing) suites.push(tag.attrs);
    } else if (tag.name === 'testcase') {
      const file = tag.attrs.file || suites.findLast((x) => x.file)?.file || suites[0]?.name || UNKNOWN;
      const secs = Number(tag.attrs.time);
      out.set(file, (out.get(file) ?? 0) + (Number.isFinite(secs) && secs > 0 ? secs * 1000 : 0));
    }
  }
  return out;
}

// ---- a gate's command as one run-counted call -----------------------------------------------

/** The command as shell words (single and double quotes, backslash), or null for an open quote. */
function shellWords(s) {
  const words = [];
  let cur = null;
  for (let i = 0; i < s.length; ) {
    const c = s[i];
    if (c === ' ' || c === '\t') {
      if (cur !== null) words.push(cur);
      cur = null;
      i++;
      continue;
    }
    cur ??= '';
    if (c === "'") {
      const end = s.indexOf("'", i + 1);
      if (end === -1) return null;
      cur += s.slice(i + 1, end);
      i = end + 1;
    } else if (c === '"') {
      i++;
      while (i < s.length && s[i] !== '"') {
        if (s[i] === '\\' && i + 1 < s.length && '"\\$`'.includes(s[i + 1])) {
          cur += s[i + 1];
          i += 2;
        } else cur += s[i++];
      }
      if (i >= s.length) return null;
      i++;
    } else if (c === '\\') {
      if (i + 1 < s.length) cur += s[i + 1];
      i += 2;
    } else {
      cur += c;
      i++;
    }
  }
  if (cur !== null) words.push(cur);
  return words;
}

// a list, a pipe, a substitution, a redirection or a compound command is never one call
const COMPOUND = /[;&|<>`\r\n]|\$\(|(^|[\s(])if\s/;
const base = (w) => path.basename(String(w ?? ''));
const isCall = (w) => w === 'run-counted' || base(w) === 'run-counted.mjs';

/**
 * A gate's command as `{ kind, argv }`, the runner's argv after run-counted's `--`, when it is one
 * run-counted call and nothing else: `harness run run-counted --kind <k> ... -- <argv>` or `node
 * <path>/run-counted.mjs --kind <k> ... -- <argv>`. Otherwise `{ why }`: `not one run-counted call`, or
 * the usage error run-counted itself would give.
 */
export function gateArgv(cmd) {
  if (typeof cmd !== 'string' || COMPOUND.test(cmd)) return { why: NOT_ONE };
  const words = shellWords(cmd.trim());
  if (!words) return { why: 'unbalanced quotes' };
  let rest = null;
  if (base(words[0]) === 'harness' && words[1] === 'run' && words[2] === 'run-counted') rest = words.slice(3);
  else if (/^node(\.exe)?$/.test(base(words[0])) && base(words[1]) === 'run-counted.mjs') rest = words.slice(2);
  if (!rest || rest.some(isCall)) return { why: NOT_ONE };
  try {
    const a = parseArgs(rest);
    return { kind: a.kind, argv: [a.cmd, ...a.args] };
  } catch (e) {
    return { why: `run-counted: ${e.message}` };
  }
}

// ---- running a runner ---------------------------------------------------------------------

function killGroup(child, signal) {
  try {
    if (child.pid) process.kill(-child.pid, signal);
    else child.kill(signal);
  } catch {
    // the group is gone
  }
}

function groupAlive(child) {
  if (!child.pid) return false;
  try {
    process.kill(-child.pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * SIGTERM to the group, then a check every POLL_MS: the timer is cleared once the group is gone, else
 * the group gets SIGKILL at KILL_GRACE_MS. The timer is not unref'd, so this process waits for it.
 */
function stopGroup(child) {
  killGroup(child, 'SIGTERM');
  const started = Date.now();
  const poll = setInterval(() => {
    if (!groupAlive(child)) clearInterval(poll);
    else if (Date.now() - started >= KILL_GRACE_MS) {
      killGroup(child, 'SIGKILL');
      clearInterval(poll);
    }
  }, POLL_MS);
  return poll;
}

/** Run argv in a group of its own; resolves `{ code, signal, timedOut, error, interrupted }`. */
function runRunner({ argv, cwd, env, spawnImpl, timeoutSec }) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawnImpl(argv[0], argv.slice(1), { cwd, env, stdio: 'ignore', detached: true });
    } catch (e) {
      resolve({ error: e && e.message ? e.message : String(e) });
      return;
    }
    let settled = false;
    let timedOut = false;
    let interrupted = null;
    let killTimer = null;
    const forward = (sig) => {
      interrupted ??= sig;
      killGroup(child, sig);
    };
    process.on('SIGINT', forward);
    process.on('SIGTERM', forward);
    const stop = () => {
      killTimer = stopGroup(child);
    };
    const timer = setTimeout(() => {
      timedOut = true;
      stop();
    }, timeoutSec * 1000);
    const finish = (res) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      process.off('SIGINT', forward);
      process.off('SIGTERM', forward);
      resolve({ ...res, timedOut, interrupted });
    };
    child.on('error', (e) => finish({ error: e && e.message ? e.message : String(e) }));
    child.on('exit', (code, signal) => {
      // what the runner leaves in its group goes with it; the result does not wait for that
      if (groupAlive(child) && !killTimer) stop();
      finish({ code, signal });
    });
  });
}

/** A runner's file name as printed: relative to `top` when it is inside it. */
function shownFile(file, tops) {
  let f = file;
  if (f.startsWith('file://')) {
    try {
      f = fileURLToPath(f);
    } catch {
      return file;
    }
  }
  if (!path.isAbsolute(f)) return f;
  for (const t of tops) {
    const rel = path.relative(t, f);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return rel.split(path.sep).join('/');
  }
  return f;
}

function realOr(p) {
  try {
    return fs.realpathSync(p);
  } catch {
    return p;
  }
}

const safeName = (s) => String(s).replace(/[^A-Za-z0-9._-]/g, '_');

function readOr(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

/** Time one gate: `{ per }` (Map<file, ms>), `{ why }` to skip it, or `{ interrupted }`. */
async function timeGate({ g, i, top, dir, spawnImpl, timeoutSec }) {
  const call = gateArgv(g.cmd);
  if (call.why) return { why: call.why };
  const outFile = path.join(dir, `${i}-${safeName(g.name)}.xml`);
  const timing = timingArgv(call.kind, call.argv, outFile);
  if (!timing) return { why: "not the runner's own argv" };
  fs.rmSync(outFile, { force: true });
  const env = { ...callerNodeEnv(process.env), ...timing.env, RUN_GATES_MODE: 'full', RUN_GATES_TOP: top };
  const res = await runRunner({ argv: timing.argv, cwd: top, env, spawnImpl, timeoutSec });
  if (res.interrupted) return { interrupted: res.interrupted };
  if (res.error) return { why: `the runner did not start: ${res.error}` };
  if (res.timedOut) return { why: `timed out after ${timeoutSec}s` };
  const exit = res.code ?? res.signal;
  const xml = readOr(outFile);
  if (!xml.trim()) return { why: `no junit output, exit ${exit}` };
  const per = parseJunit(xml);
  return per.size ? { per } : { why: `no testcases in the junit output, exit ${exit}` };
}

/** Print the report (lines, or one JSON object) and resolve the exit code: 0 when a file was timed. */
function report({ totals, skipped, topN, json, log }) {
  const ranked = [...totals].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const files = ranked.slice(0, topN).map(([file, ms]) => ({ file, ms: Math.round(ms) }));
  const totalMs = Math.round(ranked.reduce((t, [, ms]) => t + ms, 0));
  if (json) log(JSON.stringify({ files, totalMs, skipped }));
  else {
    for (const f of files) log(`TESTTIME ${f.ms} ${f.file}`);
    log(`TESTTIME total ${totalMs} ${ranked.length} files`);
    for (const s of skipped) log(`TESTTIME skipped ${s.gate} (${s.why})`);
  }
  return ranked.length ? 0 : 1;
}

const DEFAULTS = { topN: 10, json: false, spawnImpl: spawn, tmpDir: null, log: (l) => process.stdout.write(`${l}\n`), gateTimeoutSec: GATE_TIMEOUT };

export async function timeTests(options = {}) {
  const o = { ...DEFAULTS, ...Object.fromEntries(Object.entries(options).filter(([, v]) => v !== undefined)) };
  const gates = Array.isArray(o.data?.gates) ? o.data.gates.filter((g) => g && typeof g === 'object') : [];
  if (!gates.length) {
    o.log('TESTTIME no bound gates');
    return 1;
  }
  const own = o.tmpDir ? null : fs.mkdtempSync(path.join(os.tmpdir(), 'harness-tests-time-'));
  const tops = [...new Set([o.top, realOr(o.top)])];
  const totals = new Map();
  const skipped = [];
  try {
    for (const [i, g] of gates.entries()) {
      const r = await timeGate({ g, i, top: o.top, dir: o.tmpDir ?? own, spawnImpl: o.spawnImpl, timeoutSec: o.gateTimeoutSec });
      if (r.interrupted) return 128 + (os.constants.signals[r.interrupted] ?? 2);
      if (r.why) skipped.push({ gate: String(g.name), why: r.why });
      else for (const [file, ms] of r.per) totals.set(shownFile(file, tops), (totals.get(shownFile(file, tops)) ?? 0) + ms);
    }
  } finally {
    if (own) fs.rmSync(own, { recursive: true, force: true });
  }
  return report({ totals, skipped, topN: o.topN, json: o.json, log: o.log });
}
