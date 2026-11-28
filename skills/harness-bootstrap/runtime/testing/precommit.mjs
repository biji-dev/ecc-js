// harness precommit (harness v14, slice S3, contract SK4): the repository's own pre-commit command.
/**
 *   runPrecommit({ top, bindings, staged, spawnImpl, now }) -> Promise<exit code>
 *
 * runtime/git-hooks/pre-commit.mjs (S4) calls it after its landing and scope checks. It runs the
 * bound `precommit.cmd` on the staged paths, within `precommit.timeoutSec`, and never a full suite.
 *
 * - `bindings` is loadBindings()'s result ({ top, data, source, errors }) or its `data`.
 * - No `data.precommit`, an empty `cmd`, or `staged` empty: resolves 0 and prints nothing.
 * - A full suite never runs in a hook: a `cmd` (trimmed) equal to the trimmed `cmd` of a bound gate
 *   whose mode is `full` or `paths`, or one that calls run-gates.sh or `harness gates` without
 *   `--since`, or a bare `npm|pnpm|yarn|bun [run] test`, is refused with one line and resolves 0
 *   (a binding problem never blocks a commit).
 * - Otherwise it runs `bash -c <cmd>` (cmd as the one argument after -c, never interpolated into
 *   another string) with cwd `top`, stdio inherited, in its own process group (detached), and env =
 *   process.env plus HARNESS_STAGED (a file, one staged path per line) and HARNESS_STAGED_COUNT (the
 *   number of lines in it). It resolves the child's exit code; a signal is 1, and a child that could
 *   not start is 1 with one `precommit: <message>` line.
 * - Timeout `precommit.timeoutSec` seconds (120 when that is not a positive integer): the group gets
 *   SIGTERM, then SIGKILL 5 s later if anything in it is still alive (checked every 100 ms); one
 *   `precommit: timed out after <n>s: <cmd>` line, and it resolves 1 once the group is gone or has
 *   had its SIGKILL.
 *
 * - What the command leaves in its group is stopped when it exits: after a normal exit, a group
 *   still alive gets SIGTERM, and SIGKILL 5 s later only if still alive (checked every 100 ms). The
 *   exit code resolves at once and never waits for that, but the process does: the check's timer is
 *   not unref'd, so a leftover that ignores SIGTERM holds it at most 5 s, one that dies on SIGTERM
 *   not at all.
 *
 * Details decided here:
 * - Every line goes to stderr (a git hook's stdout is not shown reliably).
 * - `staged` is an array of repository-relative paths. "Empty" is the array as given; a path that
 *   is not a non-empty string, or that holds a newline, is dropped from the file (one path per line),
 *   and HARNESS_STAGED_COUNT counts what was written.
 * - The file is `<os.tmpdir()>/harness-precommit-XXXXXX/staged-<now()>`, mode 0600 in a 0700
 *   directory (fs.mkdtempSync); the directory and the file are removed in a `finally`.
 * - While the child runs, SIGINT and SIGTERM to this process are forwarded to the child's group
 *   (so the child's own code or signal decides the result); the handlers and every timer are
 *   removed when it ends, so nothing keeps the event loop alive afterwards (but the leftover check
 *   above, while a leftover lives).
 * - `spawnImpl` (default node:child_process spawn, called as spawnImpl('bash', ['-c', cmd], opts))
 *   and `now` (default Date.now, used only in the staged file's name) are test seams.
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const DEFAULT_TIMEOUT_SEC = 120;
const KILL_GRACE_MS = 5000;
const POLL_MS = 100;

const RUN_GATES_RE = /(^|[\s;&|(])(bash\s+\S*run-gates\.sh|harness\s+gates)(?![^;&|]*--since)/;
const BARE_TEST_RE = /^(npm|pnpm|yarn|bun)\s+(run\s+)?test\s*$/;

const say = (line) => process.stderr.write(`${line}\n`);

/** True when cmd (trimmed) would run a full suite: a bound full or paths gate, run-gates without --since, or a bare test script. */
function isFullSuite(cmd, data) {
  const gates = data && Array.isArray(data.gates) ? data.gates : [];
  for (const g of gates) {
    if (g && (g.mode === 'full' || g.mode === 'paths') && typeof g.cmd === 'string' && g.cmd.trim() === cmd) return true;
  }
  return RUN_GATES_RE.test(cmd) || BARE_TEST_RE.test(cmd);
}

/** Signal a process group; with no pid (a test double) the child itself. Never throws. */
function killGroup(child, signal) {
  try {
    if (child.pid) process.kill(-child.pid, signal);
    else child.kill(signal);
  } catch {
    // the group is already gone
  }
}

/** True while any process of the child's group is alive. */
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
 * the group gets SIGKILL at KILL_GRACE_MS; `done()` runs either way. The timer is not unref'd, so
 * this process waits for it.
 */
function stopGroup(child, done = () => {}) {
  killGroup(child, 'SIGTERM');
  const started = Date.now();
  const poll = setInterval(() => {
    const alive = groupAlive(child);
    if (alive && Date.now() - started < KILL_GRACE_MS) return;
    if (alive) killGroup(child, 'SIGKILL');
    clearInterval(poll);
    done();
  }, POLL_MS);
  return poll;
}

export async function runPrecommit({ top, bindings, staged, spawnImpl = spawn, now = Date.now } = {}) {
  const data = bindings?.data ?? bindings ?? null;
  const pc = data && typeof data === 'object' ? data.precommit : null;
  const cmd = pc && typeof pc.cmd === 'string' ? pc.cmd.trim() : '';
  if (!cmd || !Array.isArray(staged) || staged.length === 0) return 0;

  if (isFullSuite(cmd, data)) {
    say(`precommit: refused "${cmd}": a full suite never runs in a git hook; bind lint, typecheck or scoped tests on $HARNESS_STAGED`);
    return 0;
  }

  const timeoutSec = Number.isInteger(pc.timeoutSec) && pc.timeoutSec > 0 ? pc.timeoutSec : DEFAULT_TIMEOUT_SEC;
  const paths = staged.filter((p) => typeof p === 'string' && p !== '' && !p.includes('\n'));
  const dir = mkdtempSync(join(tmpdir(), 'harness-precommit-'));
  try {
    const file = join(dir, `staged-${now()}`);
    writeFileSync(file, paths.length ? `${paths.join('\n')}\n` : '', { mode: 0o600 });
    const env = { ...process.env, HARNESS_STAGED: file, HARNESS_STAGED_COUNT: String(paths.length) };
    return await runChild({ cmd, top, env, timeoutSec, spawnImpl });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function runChild({ cmd, top, env, timeoutSec, spawnImpl }) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawnImpl('bash', ['-c', cmd], { cwd: top, env, stdio: 'inherit', detached: true });
    } catch (e) {
      say(`precommit: ${e && e.message ? e.message : String(e)}`);
      resolve(1);
      return;
    }
    let settled = false;
    let timedOut = false;
    let exited = false;
    let killed = false; // the group is gone or has had its SIGKILL
    let killTimer = null;
    const forward = (signal) => killGroup(child, signal);
    process.on('SIGINT', forward);
    process.on('SIGTERM', forward);

    const finish = (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killTimer) clearInterval(killTimer);
      process.off('SIGINT', forward);
      process.off('SIGTERM', forward);
      resolve(code);
    };

    const timer = setTimeout(() => {
      timedOut = true;
      say(`precommit: timed out after ${timeoutSec}s: ${cmd}`);
      killTimer = stopGroup(child, () => {
        killed = true;
        if (exited) finish(1);
      });
    }, timeoutSec * 1000);

    child.on('error', (e) => {
      say(`precommit: ${e && e.message ? e.message : String(e)}`);
      exited = true;
      finish(1);
    });
    child.on('exit', (code, signal) => {
      exited = true;
      // after a timeout, wait for the SIGKILL only while something in the group still lives
      if (timedOut) {
        if (killed || !groupAlive(child)) finish(1);
        return;
      }
      // what the command leaves in its group is stopped when it exits; the result does not wait for it
      if (groupAlive(child)) stopGroup(child);
      finish(signal || code === null ? 1 : code);
    });
  });
}
