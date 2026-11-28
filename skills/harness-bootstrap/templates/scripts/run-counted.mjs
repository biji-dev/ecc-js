#!/usr/bin/env node
// harness-bootstrap run-counted (generated YYYY-MM-DD). The command a counted test gate in
// scripts/run-gates.sh runs through. [M] mechanism (ships as-is): everything; the kinds and their
// rules live in scripts/lib/run-counted-core.mjs. The floors are the gates' own: --min in each line.
/**
 * Runs one test command and passes it only when the runner's own summary shows nothing failed or
 * left out, no more than `--max-skipped` skipped (default 0), and at least `--min` passes.
 *
 *   node scripts/run-counted.mjs --kind <vitest|node|pytest|bun|playwright|turbo-vitest> --min <n> [--max-skipped <s>] -- <cmd> [args…]
 *
 * bound in run-gates.sh as, for example:
 *
 *   gate_counted test always '^COUNTED vitest [1-9][0-9]* passed' 'node scripts/run-counted.mjs --kind vitest --min 412 -- pnpm -s --filter web test'
 *
 * 1. `<cmd> args…` runs without a shell; its stdout and stderr stream through unchanged. The run
 *    stops first (exit 1) when this process's `NODE_OPTIONS` names a `--test…` flag. On POSIX the
 *    command leads a process group of its own with stdin ignored: outside the terminal's
 *    foreground group a read of the tty would stop it, and a gate reads no input. A terminal
 *    Ctrl-C then reaches the command once, through this process, not twice. The command runs in
 *    HARNESS_RUN_CWD when it is set (`harness run` starts this script at the top and names the
 *    caller's directory, so a gate's `cd <dir> &&` before it still holds), else in this process's
 *    cwd; the variable is not passed on.
 * 2. The stream its runner writes the summary to (stdout; bun's stderr) holds exactly one summary of
 *    `--kind`, which is read (the rules are in run-counted-core.mjs). A summary on the other stream
 *    alone is not read: the run fails closed.
 * 3. A newline, then the verdict lines, so `COUNTED` always starts a line of the gate's log. A
 *    failing run then names its failing tests, `run-counted: FAILED <file> :: <title>` each, and
 *    `run-counted: FAILED ?` when they are not its whole failure (run-counted-core.mjs › FAILING
 *    TESTS); files are relative to RUN_GATES_TOP, which run-gates.sh sets to the gate's repo top.
 *    A vitest path is read against the root vitest's RUN line names; another path a workspace
 *    runner prints from inside a package, which is no file at the top, is the one file git lists
 *    under the top that it is the tail of (run-counted-core.mjs › idFile).
 * 4. RUN_COUNTED_ONLY=<file> (run-gates' flaky retry): the file names test files relative to the top,
 *    one per line (blank lines dropped). When the runner's argv can be narrowed to them
 *    (run-counted-core.mjs › narrowArgv), `run-counted: narrowed to <n> file(s)` is the first line,
 *    the narrowed argv runs and `--min` is <n>. Otherwise `run-counted: cannot narrow (<why>); the
 *    whole command runs` (an unreadable file: its error code), and the run is as without the variable.
 *    Narrowing needs the command to run at the top (RUN_GATES_TOP, when set).
 *
 * exit: 0 when the command exited 0 and its one summary has no failed, errors, todo, flaky,
 * interrupted, not-run, cancelled, filtered-out, deselected, xfailed or xpassed count, at most
 * --max-skipped skipped, no marker, no unknown counter, its totals add up, and passed >= --min; the
 * last line is then exactly `COUNTED <kind> <passed> passed (min <n>)`, with the skipped count
 * (`run-counted: <s> skipped (max <m>)…`) above it when --max-skipped is above 0. 1 otherwise, one
 * `run-counted: FAIL` line per reason; a skip over the ceiling names each turbo workspace that
 * skipped, with its count. 2 usage (`--min` missing, 0 or not an integer, `--max-skipped` not an
 * integer of 0 or more, or above 0 for the node kind, an unknown kind, no command, a node command
 * with `--test-name-pattern`, `--test-skip-pattern`, `--test-only` or `--test-shard`). A SIGINT, SIGTERM
 * or SIGHUP sent to this process is forwarded to the command, which is still waited for; the run
 * then fails (`run-counted: FAIL interrupted by <SIG>`) and exits as a shell would report the
 * command: its own code when non-zero, else 128 + the number of the signal it died of (or of the
 * one forwarded), never 0. On POSIX the signal goes to the command's whole process group, so the
 * processes it started stop with it. Once the command has exited, a process it left holding its
 * pipes open is waited for at most STOP_GRACE_MS, and the run ends with what was read. A second
 * stop signal kills the command's group with SIGKILL (exit 137), and the verdict names the first.
 * A SIGKILL to this process cannot be forwarded, and the command's own group does not receive it:
 * the command runs on until a write to its closed pipes ends it, or to its end if it writes nothing.
 */
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { EXIT, SUMMARY_STREAM, explainNarrow, failedLines, failingTests, nodeOptionsProblem, parseArgs, parseSummary, verdict } from './lib/run-counted-core.mjs';

const USAGE =
  'usage: node scripts/run-counted.mjs --kind <vitest|node|pytest|bun|playwright|turbo-vitest> --min <n> [--max-skipped <s>] -- <cmd> [args...]';

function usage(msg) {
  process.stderr.write(`run-counted: ${msg}\n${USAGE}\n`);
  return EXIT.usage;
}

/** The signals a gate runner stops a run with: each goes on to the command, and the run fails. */
const FORWARDED = ['SIGINT', 'SIGTERM', 'SIGHUP'];
/** After a forwarded signal and the command's exit, how long its pipes may stay open. */
const STOP_GRACE_MS = 2000;
/** POSIX: the command leads its own process group, so a signal reaches what it started. */
const GROUP = process.platform !== 'win32';

/** Spawn without a shell, stream both outputs through, keep both for the parser, forward a stop signal. */
function run(cmd, args) {
  return new Promise((resolve) => {
    const out = [];
    const err = [];
    let settled = false;
    let interrupted = null;
    let exited = null;
    let grace = null;
    let child;
    try {
      child = spawn(cmd, args, { stdio: [GROUP ? 'ignore' : 'inherit', 'pipe', 'pipe'], detached: GROUP });
    } catch (e) {
      // node throws at once for some start errors (ENOTDIR: a path through a file) and emits the
      // rest (ENOENT, EACCES) as 'error'; both are the verdict's "did not start". No handler is set yet.
      resolve({ exitCode: null, signal: null, spawnError: e.message, stdout: '', stderr: '', interrupted: null });
      return;
    }
    const read = (code, signal) => ({ exitCode: code, signal, spawnError: null, stdout: Buffer.concat(out).toString(), stderr: Buffer.concat(err).toString() });
    const signalCommand = (sig) => {
      try {
        if (!GROUP) throw new Error('no process group');
        process.kill(-child.pid, sig);
      } catch {
        child.kill(sig);
      }
    };
    // A command that exited may leave a process it started holding the pipes: `close` would never
    // come. After a forwarded signal, wait for it STOP_GRACE_MS past the exit, then end the read.
    const waitForClose = () => {
      if (!interrupted || !exited || grace) return;
      grace = setTimeout(() => {
        child.stdout.destroy();
        child.stderr.destroy();
        if (!settled) settle(read(exited.code, exited.signal));
      }, STOP_GRACE_MS);
    };
    // Without a handler the signal ends this process at once and leaves the command running with
    // no reader. The first signal is the one reported; a second kills the command's group.
    const forward = (sig) => {
      if (interrupted) return signalCommand('SIGKILL');
      interrupted = sig;
      signalCommand(sig);
      waitForClose();
    };
    for (const sig of FORWARDED) process.on(sig, forward);
    const settle = (res) => {
      settled = true;
      clearTimeout(grace);
      for (const sig of FORWARDED) process.off(sig, forward);
      resolve({ ...res, interrupted });
    };
    child.stdout.on('data', (b) => {
      out.push(b);
      process.stdout.write(b);
    });
    child.stderr.on('data', (b) => {
      err.push(b);
      process.stderr.write(b);
    });
    child.on('error', (e) => {
      if (settled) return;
      settle({ exitCode: null, signal: null, spawnError: e.message, stdout: '', stderr: '' });
    });
    child.on('exit', (code, signal) => {
      exited = { code, signal };
      waitForClose();
    });
    child.on('close', (code, signal) => {
      if (settled) return;
      settle(read(code, signal));
    });
  });
}

async function main() {
  // Only what precedes a bare `--` is ours; the wrapped command keeps its own --help.
  const own = process.argv.slice(2);
  if (own.slice(0, own.includes('--') ? own.indexOf('--') : own.length).some((arg) => arg === '--help' || arg === '-h')) {
    process.stdout.write(`${USAGE}\n`);
    process.exit(0);
  }
  let a;
  try {
    a = parseArgs(process.argv.slice(2));
  } catch (e) {
    return usage(e.message);
  }
  const callerCwd = process.env.HARNESS_RUN_CWD;
  delete process.env.HARNESS_RUN_CWD;
  if (callerCwd) {
    try {
      process.chdir(callerCwd);
    } catch (e) {
      console.log(`run-counted: FAIL the caller's directory ${callerCwd} cannot be entered (${e.code ?? e.message}); the command was not run`);
      return EXIT.failed;
    }
  }
  const envProblem = nodeOptionsProblem(process.env);
  if (envProblem) {
    console.log(`run-counted: FAIL ${envProblem}`);
    return EXIT.failed;
  }
  const top = realTop(process.env.RUN_GATES_TOP);
  if (process.env.RUN_COUNTED_ONLY) {
    const n = narrowTo(a, process.env.RUN_COUNTED_ONLY, top);
    if (n.argv) {
      console.log(`run-counted: narrowed to ${n.files} file(s)`);
      a = { ...a, cmd: n.argv[0], args: n.argv.slice(1), min: n.files };
    } else console.log(`run-counted: cannot narrow (${n.why}); the whole command runs`);
  }
  const res = await run(a.cmd, a.args);
  const summary = res.spawnError ? null : parseSummary(a.kind, res[SUMMARY_STREAM[a.kind]]);
  const v = verdict({
    kind: a.kind,
    min: a.min,
    maxSkipped: a.maxSkipped,
    exitCode: res.exitCode,
    signal: res.signal,
    spawnError: res.spawnError,
    interrupted: res.interrupted,
    summary,
  });
  // The verdict starts a line of its own: the child's output (both land in the gate's one log)
  // may have ended without a newline.
  process.stdout.write('\n');
  for (const l of v.lines) console.log(l);
  const ids = v.ok || res.spawnError ? [] : failingTests(a.kind, `${res.stdout}\n${res.stderr}`, { cwd: process.cwd(), top, files: () => topFiles(top) });
  for (const l of failedLines({ ok: v.ok, min: a.min, maxSkipped: a.maxSkipped, summary, ids, signal: res.signal, spawnError: res.spawnError, interrupted: res.interrupted })) console.log(l);
  if (res.interrupted) return res.exitCode || 128 + os.constants.signals[res.signal ?? res.interrupted];
  return v.ok ? EXIT.ok : EXIT.failed;
}

/**
 * RUN_COUNTED_ONLY: the files `only` names (one per line, blank lines dropped, each once) and the
 * narrowed argv, `{ argv, files }`, or `{ why }`. The files are top-relative: a command that runs
 * anywhere but the top is not narrowed.
 */
function narrowTo(a, only, top) {
  let text;
  try {
    text = fs.readFileSync(only, 'utf8');
  } catch (e) {
    return { why: e.code ?? e.message };
  }
  const files = [...new Set(text.split('\n').map((l) => l.replace(/\r$/, '')).filter((l) => l.trim() !== ''))];
  if (top && realTop(process.cwd()) !== top) return { why: 'the command does not run at the top' };
  const n = explainNarrow(a.kind, [a.cmd, ...a.args], files);
  return n.argv ? { argv: n.argv, files: files.length } : n;
}

/**
 * The files git lists under `top`, tracked or untracked but not ignored, top-relative. Null without a
 * repository, and null when it holds a submodule or a nested repository: git lists none of their
 * files, so a path inside one could be taken for a listed file of the same tail.
 */
function topFiles(top) {
  if (!top) return null;
  // a hook's GIT_DIR and GIT_INDEX_FILE name the caller's repository, not the gate's tree
  const env = { ...process.env };
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_PREFIX', 'GIT_COMMON_DIR']) delete env[k];
  const list = (args) => spawnSync('git', ['-C', top, 'ls-files', '-z', ...args], { encoding: 'utf8', env, maxBuffer: 256 * 1024 * 1024 });
  const cached = list(['--stage']);
  const others = list(['--others', '--exclude-standard']);
  if (cached.status !== 0 || others.status !== 0) return null;
  const files = new Set();
  for (const rec of cached.stdout.split('\0').filter(Boolean)) {
    if (rec.startsWith('160000 ')) return null; // a submodule
    files.add(rec.slice(rec.indexOf('\t') + 1));
  }
  for (const f of others.stdout.split('\0').filter(Boolean)) {
    if (f.endsWith('/')) return null; // a nested repository
    files.add(f);
  }
  return files;
}

/** The gate's repo top as a real path (a test's location is one; macOS /tmp is a link), or null. */
function realTop(top) {
  if (!top) return null;
  try {
    return fs.realpathSync(top);
  } catch {
    return top;
  }
}

// Run only as the entry script; compare real paths (macOS /tmp is a symlink). The exit code is
// set, never forced: process.exit() can cut a pipe's pending output short.
function isEntry() {
  try {
    return Boolean(process.argv[1]) && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntry())
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (e) => {
      process.stderr.write(`run-counted: ${e.stack ?? e}\n`);
      process.exitCode = EXIT.failed;
    },
  );
