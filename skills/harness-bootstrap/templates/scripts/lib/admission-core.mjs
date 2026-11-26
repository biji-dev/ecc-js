// harness-bootstrap admission core (generated YYYY-MM-DD). Pure core of scripts/lib/admission.mjs.
// [M] mechanism (ships as-is): everything below the [B] block. [B] binding: the block right below
// -- the floors, the wait and the command a refusal names.
/**
 * Admission: a FULL verify starts only on a machine with the memory, the disk and the CPU it needs.
 * No I/O here: the readers, the clock, the sleep, the writer, the file system and the sweep runner are
 * injected (the CLI passes the real ones), so `admission-core.test.mjs` can pin each floor, the queue and
 * a wait of any length on a fake clock.
 *
 * WHY. A FULL verify was killed when another session's test process peaked over 3 GiB; another went red
 * at a 1-minute load of 15 per CPU and was green on a re-run at 2. Nothing stopped either from starting.
 * Admission reads the machine before the gates and waits while it is short: a run that goes ahead
 * regardless is what both runs were. It never refuses for being short: there is no bound by default
 * (WAIT_S null); `--wait <s>` sets one (tests, and run-gates' in-lock re-check), and a run still short
 * at it is refused.
 *
 * WHAT IT READS. Memory available: on darwin `kern.memorystatus_level` % x `hw.memsize`, never
 * `os.freemem()`, which read 0.14 GiB while the OS reported 54% available; on Linux
 * `MemAvailable`. Disk: `statfs(top)`, bavail x bsize, the space this user may write. Load: the
 * 1-minute average against LOAD_PER_CPU x the CPU count. A reading that cannot be read is admitted
 * and noted (`ADMISSION unread <what>`): admission then falls back to the old behaviour, visibly. A
 * reading under its floor never admits. This is check-time admission: a machine that turns short
 * mid-run still runs short.
 *
 * THE LEASE. Given `--holder <pid>` (run-gates passes its own), an admitted run also holds one of the
 * host's LEASE_SLOTS slots, files in ~/.harness/leases (HARNESS_LEASE_DIR overrides), until run-gates'
 * EXIT trap removes it: two worktrees admitted in the same second no longer both run, whatever the
 * memory read. The slot is taken only once the machine reads ok; with every slot held by a live run the
 * machine counts as short (`lease held by <top> since <at>`) and waits as for memory. A dead holder's
 * slot is taken over. A lease that cannot be read or written is noted (`ADMISSION unread lease`) and the
 * run is admitted without one.
 *
 * THE QUEUE. A run given `--holder` that must wait takes a ticket in <lease dir>/queue/ (first come,
 * first served): with one, it takes a slot only while fewer live tickets are older than its own than
 * there are free slots, so a run that waited longest is admitted first whoever reads first. A run with
 * no ticket goes straight on only when no other live ticket exists. A ticket whose pid is dead is
 * removed by any reader; admit() removes its own when it ends. While it waits, a heartbeat line every
 * HEARTBEAT_S says its place and how long. A short disk starts the approved machine sweep once per wait
 * episode (the injected `sweep`); never an owner line.
 */

import { b } from './bindings.mjs';

// ---- [B] project bindings (the values come from .agents/harness.json through ./bindings.mjs; the third
// argument of each b() is the template default)
// [B] Memory the verify reserves, GB (1e9): the measured peak of the heaviest gate x 1.5, rounded.
export const MEM_RESERVE_GB = b('admission-core', 'MEM_RESERVE_GB', 4);
// [B] Free disk under which no verify starts, GB: above the line where the machine starts failing. A separate
// line from harness-due-core's DISK_MIN_GB (10), where the machine sweep comes due.
export const DISK_FLOOR_GB = b('admission-core', 'DISK_FLOOR_GB', 5);
// [B] The 1-minute load ceiling per CPU; null turns the load check off.
export const LOAD_PER_CPU = b('admission-core', 'LOAD_PER_CPU', 3);
// [B] How long admission waits for the machine before it refuses, seconds: null waits without a bound
// (admission never refuses for being short); `--wait <s>` sets one.
export const WAIT_S = b('admission-core', 'WAIT_S', null);
// [B] How often it reads the machine while waiting, seconds.
export const POLL_S = b('admission-core', 'POLL_S', 30);
// [B] What a refusal tells the owner to run: the sweep's read-only report.
export const FREE_COMMAND = b('admission-core', 'FREE_COMMAND', 'node ~/.agents/harness/machine-sweep/machine-sweep.mjs --report');
// [B] How many FULL verifies may run on this host at once (the lease slots); null is
// max(1, min(2, floor(memory GB / 8))) of the machine's total memory.
export const LEASE_SLOTS = b('admission-core', 'LEASE_SLOTS', null);
// ---- end [B]

export const FLOORS = { mem: MEM_RESERVE_GB, disk: DISK_FLOOR_GB, load: LOAD_PER_CPU };
// interrupted: admit()'s return when its signal aborted it; the CLI exits 128 + the signal's number instead.
export const EXIT = { admitted: 0, refused: 1, usage: 2, interrupted: 3 };
// How often a waiting run says where it stands, seconds (the CLI: HARNESS_ADMISSION_HEARTBEAT_S).
export const HEARTBEAT_S = 300;
// The approved sweep a short disk starts, under the home, and the line it prints when there is none.
export const SWEEP_SCRIPT = '.agents/harness/machine-sweep/machine-sweep.mjs';
export const SWEEP_MISSING = 'ADMISSION disk short: no approved sweep installed (machine-sweep --approve <ids>)';
const GB = 1e9;
const NUMBER = /^\d+(?:\.\d+)?$/;
const NUMBER_FLAGS = { '--mem-gb': 'mem', '--disk-gb': 'disk', '--load-per-cpu': 'load', '--wait': 'wait', '--poll': 'poll' };
const PATH_FLAGS = { '--top': 'top', '--reading': 'reading' };
const COUNT_FLAGS = { '--holder': 'holder', '--lease-slots': 'leaseSlots' };

/**
 * Reject an unknown flag, a repeated one, a value missing or not a plain number of 0 or more (a whole number of
 * 1 or more for --holder and --lease-slots), before anything is read. `wait` defaults to WAIT_S: null is no bound.
 */
export function parseArgs(argv) {
  const a = { mem: MEM_RESERVE_GB, disk: DISK_FLOOR_GB, load: LOAD_PER_CPU, wait: WAIT_S, poll: POLL_S, top: null, reading: null, holder: null, leaseSlots: null };
  const given = new Set();
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (!(t in NUMBER_FLAGS) && !(t in PATH_FLAGS) && !(t in COUNT_FLAGS)) throw new Error(t.startsWith('--') ? `unknown option ${t}` : `unexpected argument "${t}"`);
    if (given.has(t)) throw new Error(`${t} is given twice; give it once`);
    given.add(t);
    const v = argv[++i];
    if (v === undefined || v === '' || v.startsWith('--')) throw new Error(`${t} needs a value`);
    if (t in NUMBER_FLAGS) {
      if (!NUMBER.test(v)) throw new Error(`${t} takes a number of 0 or more, not "${v}"`);
      a[NUMBER_FLAGS[t]] = Number(v);
    } else if (t in COUNT_FLAGS) {
      if (!/^[1-9]\d*$/.test(v)) throw new Error(`${t} takes a whole number of 1 or more, not "${v}"`);
      a[COUNT_FLAGS[t]] = Number(v);
    } else a[PATH_FLAGS[t]] = v;
  }
  return a;
}

const count = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
const integerText = (s) => (typeof s === 'string' && /^\d+$/.test(s.trim()) ? Number(s.trim()) : null);

/** darwin memory available, bytes: `kern.memorystatus_level` (0-100) % of `hw.memsize`; null when either is not read. */
export function darwinMem(levelText, memsizeText) {
  const level = integerText(levelText);
  const size = integerText(memsizeText);
  if (level === null || level > 100 || size === null || size === 0) return null;
  return (level * size) / 100;
}

/** Linux memory available, bytes: /proc/meminfo's `MemAvailable` (kB); null without the line. */
export function linuxMem(meminfo) {
  const m = /^MemAvailable:\s+(\d+)\s*kB\s*$/m.exec(String(meminfo ?? ''));
  return m ? Number(m[1]) * 1024 : null;
}

/** Free disk this user may write, bytes: a statfs result's bavail x bsize; null when either is missing. */
export function diskFree(stat) {
  const bavail = count(stat?.bavail);
  const bsize = count(stat?.bsize);
  return bavail === null || bsize === null ? null : bavail * bsize;
}

const attempt = (fn) => {
  try {
    return fn();
  } catch {
    return null;
  }
};

/**
 * The machine as { mem, disk, load, cpus } (bytes, bytes, the 1-minute load, CPUs), each null when its
 * reader throws or gives nothing usable. The readers are injected: `platform`, `sysctl(name)` -> its
 * text, `readFile(path)` -> text, `statfs(top)`, `loadavg()` -> [1, 5, 15 min] and `cpus()` -> a count.
 */
export function readMachine({ platform, sysctl, readFile, statfs, loadavg, cpus, top }) {
  let mem = null;
  if (platform === 'darwin') mem = attempt(() => darwinMem(sysctl('kern.memorystatus_level'), sysctl('hw.memsize')));
  else if (platform === 'linux') mem = attempt(() => linuxMem(readFile('/proc/meminfo')));
  return {
    mem,
    disk: attempt(() => diskFree(statfs(top))),
    load: attempt(() => count(loadavg()[0])),
    cpus: attempt(() => count(cpus())),
  };
}

const gb = (bytes) => (bytes / GB).toFixed(1);
const num = (x) => String(Number(x.toFixed(2)));

/**
 * One reading against the floors (GB, GB, load per CPU; a null floor is no check) -> { ok, short, unread,
 * reason, detail }. Memory and disk admit at or above their floor, load at or under its ceiling. `short`
 * and `unread` name the checks, memory, disk, load in that order; `reason` joins the short ones' texts,
 * `detail` every check read. A reading that is not a number of 0 or more, or a load with no CPU count of
 * 1 or more, is unread: it admits and is noted. `ok` is no short check.
 */
export function decide(reading, floors = FLOORS) {
  const r = reading ?? {};
  const checks = [];
  const unread = [];
  const check = (what, value, ok, text) => {
    if (value === null) unread.push(what);
    else checks.push({ what, ok, text: text(ok) });
  };
  if (floors.mem !== null) {
    const mem = count(r.mem);
    check('memory', mem, mem >= floors.mem * GB, (ok) => `memory ${gb(mem)} GB available ${ok ? '≥' : '<'} ${num(floors.mem)}`);
  }
  if (floors.disk !== null) {
    const disk = count(r.disk);
    check('disk', disk, disk >= floors.disk * GB, (ok) => `disk ${gb(disk)} GB free ${ok ? '≥' : '<'} ${num(floors.disk)}`);
  }
  if (floors.load !== null) {
    const cpus = count(r.cpus);
    const load = cpus === null || cpus < 1 ? null : count(r.load);
    const ceiling = floors.load * cpus;
    check('load', load, load <= ceiling, (ok) => `load ${load.toFixed(1)} ${ok ? '≤' : '>'} ${num(ceiling)}`);
  }
  const short = checks.filter((c) => !c.ok);
  return {
    ok: short.length === 0,
    short: short.map((c) => c.what),
    unread,
    reason: short.map((c) => c.text).join('; '),
    detail: checks.map((c) => c.text).join('; '),
  };
}

const iso = (ms) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

/** One lease or ticket line, { pid, top, at } with a pid of 1 or more; null when it is not one. */
const parse = (text) => {
  try {
    const o = JSON.parse(text);
    return o !== null && typeof o === 'object' && Number.isInteger(o.pid) && o.pid > 0 ? o : null;
  } catch {
    return null;
  }
};

/** The lease slot count: `slots` (LEASE_SLOTS) when set, else max(1, min(2, floor(total memory GB / 8))). */
export function leaseSlots(totalBytes, slots = LEASE_SLOTS) {
  if (slots !== null) return slots;
  const eighths = Number.isFinite(totalBytes) && totalBytes > 0 ? Math.floor(totalBytes / GB / 8) : 0;
  return Math.max(1, Math.min(2, eighths));
}

/**
 * Takes a host lease slot for `holder` (the pid of the run that holds it) in `dir` (made 0700): the files
 * slot-1 .. slot-<slots>, each one JSON line {"pid","top","at"} (mode 0600), written to a temp file and
 * linked into place, so a slot is never seen half-written and two takers never share one. A slot that
 * already names `holder` is its own (a second admission of the same run). A slot whose pid is dead
 * (`alive(pid)` false), or that is not a lease line, is taken over under a `slot-<i>.reap` mutex
 * directory: re-read, removed only when unchanged, then linked like a free one; a mutex older than
 * `reapMs` is a dead reaper's and is removed. Returns { path } or, every slot held by a live pid,
 * { held: 'lease held by <top> since <at>' } naming the oldest holder. `older` (the queue: live tickets
 * older than the caller's) leaves the slots to them: free = the slots not held by a live pid, read once
 * with the rest; with 0 < free <= older it returns { held: 'queued behind <older> older run(s)', free }
 * and takes nothing. Throws on an I/O error. `fs` is node:fs or a stand-in, `now()` wall ms. The run
 * releases its slot itself (run-gates' EXIT trap); a pid reused by another process after its run died
 * keeps the slot held until that process ends.
 */
export function takeLease({ dir, slots, holder, top, now, fs, alive, reapMs = 60_000, older = 0 }) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const slot = (i) => `${dir}/slot-${i}`;
  const read = (p) => {
    try {
      return fs.readFileSync(p, 'utf8');
    } catch (e) {
      if (e.code === 'ENOENT') return null;
      throw e;
    }
  };
  const ids = Array.from({ length: slots }, (_, k) => k + 1);
  const seen = ids.map((i) => read(slot(i)));
  const own = ids.find((i, k) => seen[k] !== null && parse(seen[k])?.pid === holder);
  if (own !== undefined) return { path: slot(own) };
  if (older > 0) {
    const free = seen.filter((text) => {
      const o = text === null ? null : parse(text);
      return o === null || !alive(o.pid);
    }).length;
    if (free > 0 && older >= free) return { held: `queued behind ${older} older run${older === 1 ? '' : 's'}`, free };
  }
  // A dead holder's slot: removed under the mutex when it still holds what was read; false = leave it.
  const reap = (i, text) => {
    const mutex = `${slot(i)}.reap`;
    try {
      fs.mkdirSync(mutex);
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      const st = attempt(() => fs.statSync(mutex));
      if (st === null || now() - st.mtimeMs < reapMs) return false;
      attempt(() => fs.rmdirSync(mutex));
      if (attempt(() => fs.mkdirSync(mutex) ?? true) === null) return false;
    }
    try {
      if (read(slot(i)) !== text) return false;
      try {
        fs.unlinkSync(slot(i));
      } catch (e) {
        if (e.code !== 'ENOENT') throw e;
      }
      return true;
    } finally {
      attempt(() => fs.rmdirSync(mutex));
    }
  };
  const tmp = `${dir}/.take-${holder}-${Math.random().toString(36).slice(2)}`;
  fs.writeFileSync(tmp, `${JSON.stringify({ pid: holder, top: top ?? null, at: iso(now()) })}\n`, { mode: 0o600 });
  try {
    for (const [k, i] of ids.entries()) {
      if (seen[k] !== null) {
        const o = parse(seen[k]);
        if ((o !== null && alive(o.pid)) || !reap(i, seen[k])) continue;
      }
      try {
        fs.linkSync(tmp, slot(i));
        return { path: slot(i) };
      } catch (e) {
        if (e.code !== 'EEXIST') throw e;
      }
    }
  } finally {
    attempt(() => fs.unlinkSync(tmp));
  }
  const holders = ids
    .map((i) => parse(read(slot(i)) ?? ''))
    .filter((o) => o !== null)
    .sort((a, b) => String(a.at).localeCompare(String(b.at)));
  const oldest = holders[0];
  return { held: oldest ? `lease held by ${oldest.top} since ${oldest.at}` : 'lease slots taken while read' };
}

// ---- the queue: <lease dir>/queue/<13-digit ms>-<6-digit seq>-<holder pid>, one JSON line {"pid","top","at"}

const TICKET = /^\d{13}-\d{6}-[1-9]\d*$/;
const base = (p) => p.slice(p.lastIndexOf('/') + 1);

/**
 * Takes a queue ticket for `holder` in `<dir>/queue` (made 0700) and returns its path: the name is the wall
 * ms (13 digits), a sequence number (6 digits, from `seq`) and the holder pid, so names sort oldest first;
 * the content is one JSON line {"pid","top","at"} (mode 0600). The line is written to a temp file created
 * exclusively (`wx`) and linked into place, so no reader ever sees a ticket half-written (and reaps it as
 * not a ticket line); a name that exists already (EEXIST) is retried with the next sequence number.
 * The sequence starts one past the largest of the queue's tickets in the same ms (or at `seq` when that
 * is larger), so a later taker sorts after an earlier one whatever their pids. Two takers that read the
 * queue at the same instant may still take the same sequence and sort by pid: they arrived at the same
 * time, so either order is first come first served.
 * Throws on any other I/O error.
 */
export function takeTicket({ dir, holder, top, now, fs, seq = 0 }) {
  const q = `${dir}/queue`;
  fs.mkdirSync(q, { recursive: true, mode: 0o700 });
  const at = now();
  const ms = String(Math.max(0, Math.floor(at))).padStart(13, '0');
  let start = seq;
  for (const name of fs.readdirSync(q)) {
    if (TICKET.test(name) && name.startsWith(`${ms}-`)) start = Math.max(start, Number(name.slice(14, 20)) + 1);
  }
  const tmp = `${q}/.take-${holder}-${Math.random().toString(36).slice(2)}`;
  fs.writeFileSync(tmp, `${JSON.stringify({ pid: holder, top: top ?? null, at: iso(at) })}\n`, { flag: 'wx', mode: 0o600 });
  try {
    for (let s = start; s < 1e6; s++) {
      const p = `${q}/${ms}-${String(s).padStart(6, '0')}-${holder}`;
      try {
        fs.linkSync(tmp, p);
        return p;
      } catch (e) {
        if (e.code !== 'EEXIST') throw e;
      }
    }
    throw new Error(`no free ticket name in ${q} for ${ms}`);
  } finally {
    attempt(() => fs.unlinkSync(tmp));
  }
}

/**
 * The live tickets in `<dir>/queue`, their names sorted oldest first. A ticket whose pid is dead
 * (`alive(pid)` false), or whose content is not a ticket line, is removed (errors ignored) and left out; a
 * name that is not a ticket name (a taker's temp file) is skipped. No queue directory: none. Throws on any
 * other I/O error.
 */
export function liveTickets({ dir, fs, alive }) {
  const q = `${dir}/queue`;
  let names;
  try {
    names = fs.readdirSync(q);
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    throw e;
  }
  const live = [];
  for (const name of names) {
    if (!TICKET.test(name)) continue;
    let text;
    try {
      text = fs.readFileSync(`${q}/${name}`, 'utf8');
    } catch (e) {
      if (e.code === 'ENOENT') continue;
      throw e;
    }
    const o = parse(text);
    if (o !== null && alive(o.pid)) live.push(name);
    else attempt(() => fs.unlinkSync(`${q}/${name}`));
  }
  return live.sort();
}

/** Removes a ticket; an error (already gone) is ignored. */
export function dropTicket(path, fs) {
  attempt(() => fs.unlinkSync(path));
}

/**
 * A run's place in the queue: `own` its ticket's name (null: none), `live` the sorted live names. k is its
 * 1-based place among the n live tickets (null without one), older the live tickets ahead of it (every one,
 * for a run with no ticket).
 */
export function queuePlace(own, live) {
  const n = live.length;
  const i = own === null ? -1 : live.indexOf(own);
  if (i < 0) return { k: null, n, older: n };
  return { k: i + 1, n, older: i };
}

/** `MACHINE WAIT <ISO> → <ISO> <reason>`: one wait episode, the pair unit-record subtracts from Work. */
export const formatWait = (startMs, endMs, reason) => `MACHINE WAIT ${iso(startMs)} → ${iso(endMs)} ${reason}`;

/** `NOT ADMITTED <reason>; free: <FREE_COMMAND>`: the refusal at the bound. */
export const formatRefusal = (reason) => `NOT ADMITTED ${reason}; free: ${FREE_COMMAND}`;

const formatAdmitted = (d) => `ADMISSION admitted — ${d.detail || 'nothing read'}`;

/**
 * Read the machine until it is admitted or, with a bound, `waitS` has passed since the first read; returns
 * the exit code. `waitS` null (WAIT_S, the default) is no bound: a short machine is waited out, never
 * refused. Each read's unread checks are noted once (`ADMISSION unread <what>`). Admitted at once: one
 * admitted line. Short: `note` gets `ADMISSION waiting <reason>` once (stderr in the CLI, so a wait is
 * visible while it lasts), then it reads again every `pollS`, the last sleep cut to the bound, so a read
 * falls on it; admitted later, the episode's `MACHINE WAIT` pair (with the last short reason) and then the
 * admitted line; still short on the read at the bound, the pair and then NOT ADMITTED. `signal` aborted (the
 * CLI's SIGTERM or SIGINT): the pair, its reason ending ` (interrupted)`, and EXIT.interrupted.
 * The bound and every span are on `clock`, a monotonic ms clock (a wall clock stepped back would stretch
 * the wait); `now` (wall ms) only places the pair: it starts at the wall time of the first short read and
 * ends the monotonic span later. `read`, `now`, `clock` (default `now`), `sleep(ms, signal)` (a promise),
 * `write(line)` and `note(line)` are injected. `lease` (null: none) is called on a read that is ok with the
 * number of live tickets older than this run's (0 without a queue), and gives takeLease's answer: { path }
 * admits with `LEASE <path>` after the pair, before the admitted line; { held } makes the read short with
 * that reason; a throw is noted `ADMISSION unread lease` and admits.
 *
 * `queue` (null: none; the CLI passes one with --holder) is { dir, holder, top, fs, alive }, the lease dir
 * and takeTicket's seams. Every read lists the live tickets (liveTickets). A run with no ticket of its own
 * takes one when another live ticket exists, or once it must wait for any reason; a live ticket already
 * naming its holder (an earlier admission of the same run, stopped before it could drop it) is its own.
 * The lease is asked with queuePlace's `older`, so a slot goes only to a run with fewer live tickets ahead
 * of it than free slots. Its ticket is dropped when admit() ends, however (admitted, refused, interrupted,
 * a throw). A queue that cannot be read or written is noted `ADMISSION unread queue` and dropped: the run
 * goes on without one. While waiting, every `heartbeatS` on `clock` after the first short read, `note`
 * gets `ADMISSION waiting <reason> - queued <k> of <n>, <m> min` (with a ticket) or
 * `ADMISSION waiting <reason> - <m> min`.
 *
 * `sweep` (null: none) is called on the first read of each disk-short episode (a read whose short checks
 * include disk, after one that did not) and returns { started: <log path> } or { missing: true }; `note`
 * gets `ADMISSION disk short: started the approved sweep (<log>)`, or SWEEP_MISSING once per admit(). A
 * sweep that throws is noted `ADMISSION disk short: the approved sweep did not start (<message>)`. Admission
 * never waits on the sweep.
 */
export async function admit(opts) {
  const { read, now, clock, sleep, write, note, signal, floors, waitS, pollS, lease, queue, sweep, heartbeatS } = admitOptions(opts);
  const bound = waitS === null ? null : clock() + waitS * 1000;
  const unread = unreadOnce(write);
  const q = queueRunner(queue, now, unread);
  const w = waitEpisode({ now, note, heartbeatS, sweep });
  try {
    for (;;) {
      const t = clock();
      if (signal?.aborted) {
        if (w.first !== null) write(w.pair(t, `${w.reason} (interrupted)`));
        return EXIT.interrupted;
      }
      const reading = decide(read(), floors);
      for (const what of reading.unread) unread(what);
      q.read();
      const { d, leased } = askLease(lease, reading, q.place()?.older ?? 0, unread);
      if (d.ok) {
        if (w.first !== null) write(w.pair(t, w.reason));
        if (leased) write(`LEASE ${leased}`);
        write(formatAdmitted(d));
        return EXIT.admitted;
      }
      q.wait();
      w.short(t, d, reading.short.includes('disk'), q.place());
      if (bound !== null && t >= bound) {
        write(w.pair(t, w.reason));
        write(formatRefusal(w.reason));
        return EXIT.refused;
      }
      try {
        await sleep(bound === null ? pollS * 1000 : Math.min(pollS * 1000, bound - t), signal);
      } catch (e) {
        if (!signal?.aborted) throw e;
      }
    }
  } finally {
    q.drop();
  }
}

const ADMIT_DEFAULTS = { note: () => {}, floors: FLOORS, waitS: WAIT_S, pollS: POLL_S, lease: null, queue: null, sweep: null, heartbeatS: HEARTBEAT_S };

/** admit()'s options over ADMIT_DEFAULTS (an option given as undefined keeps its default); `clock` defaults to `now`. */
function admitOptions(opts) {
  const o = { ...ADMIT_DEFAULTS };
  for (const [k, v] of Object.entries(opts)) if (v !== undefined) o[k] = v;
  o.clock ??= o.now;
  return o;
}

/** `ADMISSION unread <what>` on `write`, once per what per admit(). */
function unreadOnce(write) {
  const noted = new Set();
  return (what) => {
    if (!noted.has(what)) write(`ADMISSION unread ${what}`);
    noted.add(what);
  };
}

/** The lease asked on an ok read: { d, leased }; held makes d short with its reason; a throw is `unread lease`. */
function askLease(lease, d, older, unread) {
  if (!d.ok || !lease) return { d, leased: null };
  let l = null;
  try {
    l = lease(older);
  } catch {
    unread('lease');
  }
  if (l?.held) return { d: { ...d, ok: false, short: [...d.short, 'lease'], reason: l.held }, leased: null };
  return { d, leased: l?.path ?? null };
}

/**
 * admit()'s queue (see admit): read() lists the live tickets and adopts or takes a ticket, wait() takes one
 * when the run holds none, place() is queuePlace's answer (null: no queue), drop() removes the run's ticket.
 * An I/O error notes `ADMISSION unread queue` and the run goes on without the queue.
 */
function queueRunner(queue, now, unread) {
  let q = queue;
  let ticket = null;
  let live = null;
  const guarded = (fn) => {
    try {
      return fn();
    } catch {
      unread('queue');
      q = null;
      return null;
    }
  };
  const take = () => {
    ticket = guarded(() => takeTicket({ dir: q.dir, holder: q.holder, top: q.top, now, fs: q.fs }));
    live = ticket === null ? null : [...live, base(ticket)].sort();
  };
  const open = () => q !== null && live !== null && ticket === null;
  return {
    read() {
      live = q === null ? null : guarded(() => liveTickets({ dir: q.dir, fs: q.fs, alive: q.alive }));
      if (!open()) return;
      const mine = live.find((name) => name.endsWith(`-${q.holder}`));
      if (mine !== undefined) ticket = `${q.dir}/queue/${mine}`;
      else if (live.length > 0) take();
    },
    wait() {
      if (open()) take();
    },
    place: () => (q === null || live === null ? null : queuePlace(ticket === null ? null : base(ticket), live)),
    drop() {
      if (ticket !== null) dropTicket(ticket, queue.fs);
    },
  };
}

/**
 * admit()'s wait episode: short(t, d, diskShort, place) on each short read notes the waiting line at the
 * first, a heartbeat every heartbeatS after it, and starts the sweep on the first read of a disk-short run of
 * reads; pair(t, why) is the episode's MACHINE WAIT line.
 */
function waitEpisode({ now, note, heartbeatS, sweep }) {
  const beatMs = Number.isFinite(heartbeatS) && heartbeatS > 0 ? heartbeatS * 1000 : Infinity;
  let nextBeat = null;
  let disk = false;
  let missingNoted = false;
  const w = {
    first: null,
    firstWall: null,
    reason: '',
    pair: (t, why) => formatWait(w.firstWall, w.firstWall + (t - w.first), why),
    short(t, d, diskShort, place) {
      if (w.first === null) {
        w.first = t;
        w.firstWall = now();
        nextBeat = t + beatMs;
        note(`ADMISSION waiting ${d.reason}`);
      } else if (t >= nextBeat) {
        const at = place?.k ? `queued ${place.k} of ${place.n}, ` : '';
        note(`ADMISSION waiting ${d.reason} - ${at}${Math.floor((t - w.first) / 60_000)} min`);
        while (nextBeat <= t) nextBeat += beatMs;
      }
      if (diskShort && !disk && sweep) missingNoted = runSweep(sweep, note, missingNoted);
      disk = diskShort;
      w.reason = d.reason;
    },
  };
  return w;
}

/** Starts the sweep and notes what it did; returns whether the missing line has been noted. */
function runSweep(sweep, note, missingNoted) {
  try {
    const s = sweep();
    if (s?.started) note(`ADMISSION disk short: started the approved sweep (${s.started})`);
    else if (!missingNoted) {
      note(SWEEP_MISSING);
      return true;
    }
  } catch (e) {
    note(`ADMISSION disk short: the approved sweep did not start (${e?.message ?? e})`);
  }
  return missingNoted;
}
