#!/usr/bin/env node
// harness-bootstrap admission (generated YYYY-MM-DD).
// [M] mechanism (ships as-is): everything. The [B] bindings (the floors, the wait, the command a refusal
// names) live at the top of scripts/lib/admission-core.mjs.
/**
 * run-gates.sh runs it before a verify's gates, after the cache check and before the lock and the snapshot:
 *
 *   node scripts/lib/admission.mjs [--mem-gb <n>] [--disk-gb <n>] [--load-per-cpu <n>] [--wait <s>]
 *                                  [--poll <s>] [--top <dir>] [--reading <file>] [--holder <pid>]
 *                                  [--lease-slots <n>]
 *
 * options (numbers of 0 or more, fractions allowed):
 *   --mem-gb <n>        memory available the run needs, GB (default MEM_RESERVE_GB)
 *   --disk-gb <n>       free disk under which no run starts, GB (default DISK_FLOOR_GB)
 *   --load-per-cpu <n>  the 1-minute load ceiling per CPU (default LOAD_PER_CPU)
 *   --wait <s>          how long to wait for the machine before refusing (default WAIT_S; null: no bound,
 *                       a short machine is waited out and never refused)
 *   --poll <s>          how often to read it while waiting (default POLL_S)
 *   --top <dir>         the directory whose file system the disk floor reads (default the cwd)
 *   --reading <file>    the test seam: a JSON reading { mem, disk, load, cpus } (bytes, bytes, load, CPUs; a
 *                       null is unread), or a list of them, one per read, the last repeated; the machine is
 *                       not read
 *   --holder <pid>      take a host lease slot for this pid (run-gates passes its own and removes the slot
 *                       when it exits): slot-<i> files in HARNESS_LEASE_DIR, default ~/.harness/leases; a
 *                       run that must wait queues for one, first come first served, with a ticket in
 *                       <lease dir>/queue/ that it removes when it ends
 *   --lease-slots <n>   the slot count (default LEASE_SLOTS, or from the machine's total memory when null)
 *
 * It prints on stdout: `ADMISSION unread <what>` once for a reading it could not read (admitted on the
 * rest; `lease` when the lease dir cannot be read or written); after a wait, `MACHINE WAIT <ISO> → <ISO>
 * <reason>` (`lease held by <top> since <at>` when every slot was held); with --holder, `LEASE <slot path>`;
 * then `ADMISSION admitted — <readings>` or, at a --wait bound only, `NOT ADMITTED <reason>; free:
 * <command>`. On stderr, once, at the first short reading: `ADMISSION waiting <reason>`; then every
 * HARNESS_ADMISSION_HEARTBEAT_S seconds (default 300) `ADMISSION waiting <reason> - queued <k> of <n>, <m>
 * min` (`- <m> min` without --holder); and, on the first disk-short reading of a wait, `ADMISSION disk
 * short: started the approved sweep (<log>)` when <HOME>/.agents/harness/machine-sweep/machine-sweep.mjs
 * exists (started as `node <it> --apply-approved`, detached, its output to <lease dir>/sweep-<pid>.log,
 * never waited on), else `ADMISSION disk short: no approved sweep installed (machine-sweep --approve
 * <ids>)`. SIGTERM or SIGINT during a wait ends it with the pair, `<reason> (interrupted)`, so the wait is
 * not lost from the record. The wait limit is on the monotonic clock; the pair's times are wall-clock. It
 * reads sysctl, /proc/meminfo, statfs and the load average; it writes only the lease slot and the queue
 * ticket (with --holder) and the sweep's log, and starts only the approved sweep.
 *
 * exit: 0 admitted | 1 not admitted at the --wait limit | 2 usage | 128 + the signal (143 SIGTERM, 130
 * SIGINT) interrupted.
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
import { EXIT, HEARTBEAT_S, SWEEP_SCRIPT, admit, leaseSlots, parseArgs, readMachine, takeLease } from './admission-core.mjs';

const USAGE =
  'usage: node scripts/lib/admission.mjs [--mem-gb <n>] [--disk-gb <n>] [--load-per-cpu <n>] [--wait <s>] [--poll <s>] [--top <dir>] [--reading <file>] [--holder <pid>] [--lease-slots <n>]';

/** A pid runs: signal 0 reaches it, or it exists under another user (EPERM). */
function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code === 'EPERM';
  }
}

function usage(msg) {
  process.stderr.write(`admission: ${msg}\n${USAGE}\n`);
  process.exitCode = EXIT.usage;
}

/** The --reading file as a reader: each call gives the next reading, the last repeated. Throws on a bad file. */
function seam(file) {
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
  const list = Array.isArray(parsed) ? parsed : [parsed];
  if (list.length === 0 || !list.every((r) => r !== null && typeof r === 'object' && !Array.isArray(r))) {
    throw new Error(`${file} holds no reading object`);
  }
  let i = 0;
  return () => list[Math.min(i++, list.length - 1)];
}

/** HARNESS_ADMISSION_HEARTBEAT_S when it is a number above 0, else HEARTBEAT_S. */
function heartbeatS() {
  const v = process.env.HARNESS_ADMISSION_HEARTBEAT_S;
  return v && /^\d+(?:\.\d+)?$/.test(v) && Number(v) > 0 ? Number(v) : HEARTBEAT_S;
}

/**
 * The approved sweep, started for a short disk: `node <HOME>/.agents/harness/machine-sweep/machine-sweep.mjs
 * --apply-approved`, detached, stdout and stderr to <dir>/sweep-<pid>.log, unref'd; { missing } without it.
 */
function startSweep(dir) {
  const script = path.join(os.homedir(), SWEEP_SCRIPT);
  if (!fs.existsSync(script)) return { missing: true };
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const log = path.join(dir, `sweep-${process.pid}.log`);
  const fd = fs.openSync(log, 'a', 0o600);
  try {
    spawn(process.execPath, [script, '--apply-approved'], { detached: true, stdio: ['ignore', fd, fd] }).unref();
  } finally {
    fs.closeSync(fd);
  }
  return { started: log };
}

const sysctl = (name) => execFileSync('sysctl', ['-n', name], { encoding: 'utf8', timeout: 4000, stdio: ['ignore', 'pipe', 'ignore'] });

async function main() {
  let a;
  let read;
  try {
    a = parseArgs(process.argv.slice(2));
    read = a.reading
      ? seam(a.reading)
      : () =>
          readMachine({
            platform: process.platform,
            sysctl,
            readFile: (p) => fs.readFileSync(p, 'utf8'),
            statfs: (p) => fs.statfsSync(p),
            loadavg: () => os.loadavg(),
            cpus: () => os.availableParallelism(),
            top: a.top ?? process.cwd(),
          });
  } catch (e) {
    usage(e.message);
    return;
  }
  // A signal ends the wait through the abort: admit() writes the closing pair, then the exit is the signal's.
  const ac = new AbortController();
  let caught = null;
  for (const sig of ['SIGTERM', 'SIGINT']) {
    process.on(sig, () => {
      caught ??= sig;
      ac.abort(sig);
    });
  }
  const dir = path.resolve(process.env.HARNESS_LEASE_DIR || path.join(os.homedir(), '.harness', 'leases'));
  const top = a.top ?? process.cwd();
  const code = await admit({
    read,
    now: () => Date.now(),
    clock: () => performance.now(),
    sleep: (ms, signal) => delay(ms, undefined, { signal }),
    write: (line) => process.stdout.write(`${line}\n`),
    note: (line) => process.stderr.write(`${line}\n`),
    signal: ac.signal,
    floors: { mem: a.mem, disk: a.disk, load: a.load },
    waitS: a.wait,
    pollS: a.poll,
    heartbeatS: heartbeatS(),
    lease:
      a.holder === null
        ? null
        : (older) =>
            takeLease({
              dir,
              slots: a.leaseSlots ?? leaseSlots(os.totalmem()),
              holder: a.holder,
              top,
              now: () => Date.now(),
              fs,
              alive,
              older,
            }),
    queue: a.holder === null ? null : { dir, holder: a.holder, top, fs, alive },
    sweep: () => startSweep(dir),
  });
  process.exitCode = code === EXIT.interrupted ? 128 + os.constants.signals[caught] : code;
}

await main();
