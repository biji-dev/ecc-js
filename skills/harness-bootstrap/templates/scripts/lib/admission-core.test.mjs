// harness-bootstrap admission tests (generated YYYY-MM-DD). Run: node --test scripts/lib/admission-core.test.mjs
// [M] mechanism (ships as-is): everything except the "bindings" test, which pins the [B] block of
// admission-core.mjs and moves with it. The core is driven with injected readers and a fake clock, so the
// 60-minute bound and a wait of 10,000 polls run in milliseconds; the queue runs over a temp lease dir; the CLI
// runs over a `--reading` file (the test seam), in a temp HOME, and, twice, over the real machine with floors no
// machine misses or meets.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  DISK_FLOOR_GB,
  EXIT,
  FLOORS,
  FREE_COMMAND,
  HEARTBEAT_S,
  LEASE_SLOTS,
  LOAD_PER_CPU,
  MEM_RESERVE_GB,
  POLL_S,
  SWEEP_MISSING,
  WAIT_S,
  admit,
  darwinMem,
  decide,
  diskFree,
  dropTicket,
  formatRefusal,
  formatWait,
  leaseSlots,
  linuxMem,
  liveTickets,
  parseArgs,
  queuePlace,
  readMachine,
  takeLease,
  takeTicket,
} from './admission-core.mjs';
import { parseOwnerWait } from './unit-record-core.mjs';

const CLI = fileURLToPath(new URL('./admission.mjs', import.meta.url));
const T0 = Date.parse('2026-01-15T10:00:00Z');
const F = { mem: 4, disk: 5, load: 3 };
const OK = { mem: 9e9, disk: 20e9, load: 5, cpus: 10 };
const SHORT = { ...OK, mem: 3.9e9 };
const MIN = 60_000;

const tempDirs = [];
function tmpDir() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'admission-')));
  tempDirs.push(dir);
  return dir;
}
process.on('exit', () => {
  for (const d of tempDirs) fs.rmSync(d, { recursive: true, force: true });
});
// Every CLI this file starts runs in a temp HOME with a temp HARNESS_HOME, a temp lease dir and no bindings
// file: a disk-short reading starts <HOME>/.agents/harness/machine-sweep/machine-sweep.mjs when it exists, and
// the real one must never run from a test.
const TEST_HOME = tmpDir();
const ENV = { ...process.env, HOME: TEST_HOME, HARNESS_HOME: path.join(TEST_HOME, 'harness-home'), HARNESS_LEASE_DIR: path.join(TEST_HOME, 'leases'), HARNESS_BINDINGS: 'off' };

/**
 * admit() over a fake clock: `readings` is a list (the last repeats) or a function of the elapsed ms. Sleep
 * advances the monotonic clock by what it was asked, and the wall clock by that plus `wallJump(n)` on the
 * n-th sleep (a clock step); a loop that reads 10,000 times is a runaway, never a pass. `notes` are the
 * stderr lines.
 */
async function fakeRun(readings, opts = {}) {
  const { wallJump = () => 0, maxReads = 10_000, ...rest } = opts;
  let t = T0;
  let wall = T0;
  let reads = 0;
  const lines = [];
  const notes = [];
  const sleeps = [];
  const read = () => {
    reads += 1;
    if (reads > maxReads) throw new Error(`runaway: ${maxReads} reads`);
    return typeof readings === 'function' ? readings(t - T0) : readings[Math.min(reads - 1, readings.length - 1)];
  };
  const code = await admit({
    read,
    now: () => wall,
    clock: () => t,
    sleep: async (ms) => {
      sleeps.push(ms);
      t += ms;
      wall += ms + wallJump(sleeps.length);
    },
    write: (l) => lines.push(l),
    note: (l) => notes.push(l),
    ...rest,
  });
  return { code, lines, notes, sleeps, reads, elapsed: t - T0 };
}

const waits = (lines) => lines.filter((l) => l.startsWith('MACHINE WAIT '));

// ---- the bindings

test('the bindings: a 4 GB memory reserve, a 5 GB disk floor, load 3.0 per CPU, no wait bound at 30 s polls, lease slots from memory', () => {
  assert.equal(LEASE_SLOTS, null);
  assert.equal(MEM_RESERVE_GB, 4);
  assert.equal(DISK_FLOOR_GB, 5);
  assert.equal(LOAD_PER_CPU, 3);
  assert.equal(WAIT_S, null);
  assert.equal(POLL_S, 30);
  assert.deepEqual(FLOORS, { mem: 4, disk: 5, load: 3 });
  assert.deepEqual(EXIT, { admitted: 0, refused: 1, usage: 2, interrupted: 3 });
  assert.equal(FREE_COMMAND, 'node ~/.agents/harness/machine-sweep/machine-sweep.mjs --report');
});

// ---- decide: each floor at, just above and just below its threshold

test('memory: 3.9e9 is short, exactly 4e9 is admitted, one byte under is short, just above is admitted (GB is 1e9)', () => {
  const at = (mem) => decide({ ...OK, mem }, F);
  assert.deepEqual(at(3.9e9).short, ['memory']);
  assert.equal(at(3.9e9).ok, false);
  assert.equal(at(3.9e9).reason, 'memory 3.9 GB available < 4');
  assert.equal(at(4e9).ok, true);
  assert.deepEqual(at(4e9).short, []);
  assert.equal(at(4e9 - 1).ok, false);
  assert.equal(at(4e9 + 1).ok, true);
  assert.equal(at(4.1e9).ok, true);
});

test('disk: 4.9e9 is refused, exactly 5e9 is admitted, one byte under is short, just above is admitted', () => {
  const at = (disk) => decide({ ...OK, disk }, F);
  assert.deepEqual(at(4.9e9).short, ['disk']);
  assert.equal(at(4.9e9).reason, 'disk 4.9 GB free < 5');
  assert.equal(at(5e9).ok, true);
  assert.equal(at(5e9 - 1).ok, false);
  assert.equal(at(5e9 + 1).ok, true);
});

test('load: on 10 CPUs 30.1 is refused, exactly 30 is admitted, 29.9 is admitted; the ceiling scales with the CPUs', () => {
  const at = (load, cpus = 10) => decide({ ...OK, load, cpus }, F);
  assert.deepEqual(at(30.1).short, ['load']);
  assert.equal(at(30.1).reason, 'load 30.1 > 30');
  assert.equal(at(30).ok, true);
  assert.equal(at(29.9).ok, true);
  assert.equal(at(30.1, 11).ok, true, '3.0 x 11 CPUs is 33');
  assert.equal(at(3.1, 1).ok, false, '3.0 x 1 CPU is 3');
  assert.equal(at(3, 1).ok, true);
  const frac = (load) => decide({ ...OK, load, cpus: 3 }, { ...F, load: 2.5 });
  assert.equal(frac(7.5).ok, true, '2.5 x 3 CPUs is 7.5, not rounded');
  assert.equal(frac(7.6).ok, false);
  assert.equal(frac(7.6).reason, 'load 7.6 > 7.5');
});

test('a null floor turns its check off; the load check can be turned off; a floor of 0 is a check', () => {
  assert.equal(decide({ ...OK, load: 500 }, { ...F, load: null }).ok, true);
  assert.equal(decide({ ...OK, load: 0.5 }, { ...F, load: 0 }).ok, false, 'a load ceiling of 0 admits only an idle machine');
  assert.equal(decide({ ...OK, load: 0 }, { ...F, load: 0 }).ok, true);
  assert.equal(decide({ ...OK, mem: 0 }, { ...F, mem: 0 }).detail.startsWith('memory 0.0 GB available ≥ 0;'), true);
  assert.equal(decide({ ...OK, mem: 1 }, { ...F, mem: null }).ok, true);
  assert.equal(decide({ ...OK, disk: 1 }, { ...F, disk: null }).ok, true);
});

test('the default floors are the bindings, at their thresholds', () => {
  assert.equal(decide({ ...OK, mem: 4e9 }).ok, true);
  assert.equal(decide({ ...OK, mem: 4e9 - 1 }).ok, false);
  assert.equal(decide({ ...OK, disk: 5e9 }).ok, true);
  assert.equal(decide({ ...OK, disk: 5e9 - 1 }).ok, false);
  assert.equal(decide({ ...OK, load: 30 }).ok, true);
  assert.equal(decide({ ...OK, load: 30.01 }).ok, false);
});

test('every short reading is named, memory, disk, load, in one reason; the readings read are listed in detail', () => {
  const d = decide({ mem: 3.9e9, disk: 20e9, load: 41, cpus: 10 }, F);
  assert.equal(d.ok, false);
  assert.deepEqual(d.short, ['memory', 'load']);
  assert.equal(d.reason, 'memory 3.9 GB available < 4; load 41.0 > 30');
  const all = decide({ mem: 1e9, disk: 2e9, load: 99, cpus: 10 }, F);
  assert.deepEqual(all.short, ['memory', 'disk', 'load']);
  assert.equal(decide(OK, F).detail, 'memory 9.0 GB available ≥ 4; disk 20.0 GB free ≥ 5; load 5.0 ≤ 30');
  assert.equal(decide(OK, F).reason, '');
});

test('an unread reading is admitted and noted; a reading under its floor never admits beside it', () => {
  const memUnread = decide({ ...OK, mem: null }, F);
  assert.equal(memUnread.ok, true);
  assert.deepEqual(memUnread.unread, ['memory']);
  const cpusUnread = decide({ ...OK, load: 500, cpus: null }, F);
  assert.equal(cpusUnread.ok, true);
  assert.deepEqual(cpusUnread.unread, ['load']);
  for (const bad of [undefined, NaN, -1, Infinity, '5']) assert.deepEqual(decide({ ...OK, disk: bad }, F).unread, ['disk'], String(bad));
  assert.deepEqual(decide({ ...OK, cpus: 0 }, F).unread, ['load']);
  const mixed = decide({ ...OK, mem: null, disk: 4.9e9 }, F);
  assert.equal(mixed.ok, false);
  assert.deepEqual(mixed.short, ['disk']);
  assert.deepEqual(decide({}, F), { ok: true, short: [], unread: ['memory', 'disk', 'load'], reason: '', detail: '' });
});

// ---- the readers

test('darwin memory is kern.memorystatus_level % x hw.memsize: 54 of 17179869184 is 9.28e9', () => {
  assert.equal(darwinMem('54\n', '17179869184\n'), (54 * 17179869184) / 100);
  assert.ok(Math.abs(darwinMem('54', '17179869184') - 9.28e9) < 0.005e9);
  assert.equal(darwinMem('100', '16000000000'), 16e9);
  assert.equal(darwinMem('0', '16000000000'), 0, 'level 0 is a reading, under every floor');
  for (const [level, size] of [['', '1'], ['abc', '1'], ['101', '1'], ['-1', '1'], ['5.5x', '1'], ['54', ''], ['54', '0'], ['54', 'x'], [null, '1'], ['54', undefined]]) {
    assert.equal(darwinMem(level, size), null, `${level} / ${size}`);
  }
});

test('linux memory is MemAvailable in kB x 1024; no MemAvailable line is unread', () => {
  const info = 'MemTotal:       16000000 kB\nMemFree:          100000 kB\nMemAvailable:    8000000 kB\nBuffers: 1 kB\n';
  assert.equal(linuxMem(info), 8000000 * 1024);
  assert.equal(linuxMem('MemTotal: 1 kB\nMemFree: 2 kB\n'), null);
  assert.equal(linuxMem(''), null);
  assert.equal(linuxMem(null), null);
});

test('free disk is bavail x bsize; a statfs without them is unread', () => {
  assert.equal(diskFree({ bavail: 1000, bsize: 4096, bfree: 99999 }), 4096000);
  assert.equal(diskFree({ bavail: 0, bsize: 4096 }), 0);
  for (const s of [null, {}, { bavail: 1 }, { bsize: 1 }, { bavail: -1, bsize: 1 }, { bavail: NaN, bsize: 1 }]) assert.equal(diskFree(s), null, JSON.stringify(s));
});

/** readMachine's injected readers, recording what each was asked. */
function machine(over = {}) {
  const asked = [];
  const deps = {
    platform: 'darwin',
    top: '/the/top',
    sysctl: (name) => {
      asked.push(['sysctl', name]);
      return { 'kern.memorystatus_level': '54\n', 'hw.memsize': '17179869184\n' }[name];
    },
    readFile: (p) => {
      asked.push(['readFile', p]);
      return 'MemAvailable:    8000000 kB\n';
    },
    statfs: (p) => {
      asked.push(['statfs', p]);
      return { bavail: 2_500_000, bsize: 4096 };
    },
    loadavg: () => [5.5, 50, 500],
    cpus: () => 10,
    ...over,
  };
  return { reading: readMachine(deps), asked };
}

test('readMachine on darwin: the sysctl pair, statfs of the top, the 1-minute load and the CPU count', () => {
  const { reading, asked } = machine();
  assert.deepEqual(reading, { mem: (54 * 17179869184) / 100, disk: 2_500_000 * 4096, load: 5.5, cpus: 10 });
  assert.deepEqual(asked, [['sysctl', 'kern.memorystatus_level'], ['sysctl', 'hw.memsize'], ['statfs', '/the/top']]);
});

test('readMachine on linux reads /proc/meminfo; another platform has no memory reading', () => {
  const linux = machine({ platform: 'linux' });
  assert.equal(linux.reading.mem, 8000000 * 1024);
  assert.deepEqual(linux.asked[0], ['readFile', '/proc/meminfo']);
  assert.equal(machine({ platform: 'win32' }).reading.mem, null);
});

test('readMachine: an unreadable sysctl, statfs, loadavg or CPU count is null, never a throw', () => {
  const boom = () => {
    throw new Error('ENOENT');
  };
  assert.equal(machine({ sysctl: boom }).reading.mem, null);
  assert.equal(machine({ sysctl: () => 'garbage' }).reading.mem, null);
  assert.equal(machine({ statfs: boom }).reading.disk, null);
  assert.equal(machine({ loadavg: boom }).reading.load, null);
  assert.equal(machine({ loadavg: () => [] }).reading.load, null);
  assert.equal(machine({ cpus: boom }).reading.cpus, null);
  const d = decide(machine({ sysctl: boom }).reading, F);
  assert.equal(d.ok, true);
  assert.deepEqual(d.unread, ['memory']);
});

// ---- the output pair

test('formatWait is `MACHINE WAIT <ISO> → <ISO> <reason>`, a pair the unit record reads as its wait span', () => {
  const line = formatWait(T0, T0 + 90_000, 'memory 3.9 GB available < 4');
  assert.equal(line, 'MACHINE WAIT 2026-01-15T10:00:00Z → 2026-01-15T10:01:30Z memory 3.9 GB available < 4');
  const parsed = parseOwnerWait(line, '2026-01-15T11:00:00Z');
  assert.deepEqual(parsed, { ms: 90_000, pairs: true, waiting: false });
});

test('formatRefusal names the reason and the read-only sweep report', () => {
  assert.equal(formatRefusal('disk 4.9 GB free < 5'), 'NOT ADMITTED disk 4.9 GB free < 5; free: node ~/.agents/harness/machine-sweep/machine-sweep.mjs --report');
});

// ---- admit: the loop, on a fake clock

test('admitted at once: no wait line, no sleep, one admitted line', async () => {
  const r = await fakeRun([OK], { floors: F });
  assert.equal(r.code, EXIT.admitted);
  assert.equal(r.reads, 1);
  assert.deepEqual(r.sleeps, []);
  assert.deepEqual(r.lines, ['ADMISSION admitted — memory 9.0 GB available ≥ 4; disk 20.0 GB free ≥ 5; load 5.0 ≤ 30']);
});

test('short, short, ok: admitted with one MACHINE WAIT pair over the wait, at the poll interval', async () => {
  const r = await fakeRun([SHORT, { ...SHORT, mem: 3.5e9 }, OK], { floors: F, pollS: 30 });
  assert.equal(r.code, EXIT.admitted);
  assert.deepEqual(r.sleeps, [30_000, 30_000]);
  assert.deepEqual(waits(r.lines), ['MACHINE WAIT 2026-01-15T10:00:00Z → 2026-01-15T10:01:00Z memory 3.5 GB available < 4']);
  assert.equal(r.lines.length, 2);
  assert.match(r.lines[1], /^ADMISSION admitted — /);
});

test('never admitted: refused at exactly 60 minutes, by a 3600 s bound, with the pair and NOT ADMITTED', async () => {
  const r = await fakeRun([SHORT], { floors: F, waitS: 3600 });
  assert.equal(r.code, EXIT.refused);
  assert.equal(r.elapsed, 60 * MIN);
  assert.equal(r.reads, 121, 'a read at 0, every 30 s, and one at the bound');
  assert.ok(r.sleeps.every((ms) => ms === 30_000));
  assert.deepEqual(r.lines, [
    'MACHINE WAIT 2026-01-15T10:00:00Z → 2026-01-15T11:00:00Z memory 3.9 GB available < 4',
    'NOT ADMITTED memory 3.9 GB available < 4; free: node ~/.agents/harness/machine-sweep/machine-sweep.mjs --report',
  ]);
});

test('the bound: ok on the read at 60 minutes is admitted; ok only after it is never reached', async () => {
  const at = await fakeRun((ms) => (ms >= 60 * MIN ? OK : SHORT), { floors: F, waitS: 3600 });
  assert.equal(at.code, EXIT.admitted);
  assert.equal(at.elapsed, 60 * MIN);
  assert.deepEqual(waits(at.lines), ['MACHINE WAIT 2026-01-15T10:00:00Z → 2026-01-15T11:00:00Z memory 3.9 GB available < 4']);
  const after = await fakeRun((ms) => (ms > 60 * MIN ? OK : SHORT), { floors: F, waitS: 3600 });
  assert.equal(after.code, EXIT.refused);
  assert.equal(after.elapsed, 60 * MIN);
  const before = await fakeRun((ms) => (ms >= 59.5 * MIN ? OK : SHORT), { floors: F, waitS: 3600 });
  assert.equal(before.code, EXIT.admitted);
  assert.equal(before.elapsed, 59.5 * MIN);
});

test('the last sleep is cut to the bound: --wait 45 at 30 s polls reads at 0, 30 and 45 s', async () => {
  const r = await fakeRun([SHORT], { floors: F, waitS: 45, pollS: 30 });
  assert.equal(r.code, EXIT.refused);
  assert.deepEqual(r.sleeps, [30_000, 15_000]);
  assert.equal(r.elapsed, 45_000);
  const zero = await fakeRun([SHORT], { floors: F, waitS: 0 });
  assert.equal(zero.code, EXIT.refused);
  assert.equal(zero.reads, 1);
  assert.deepEqual(waits(zero.lines), ['MACHINE WAIT 2026-01-15T10:00:00Z → 2026-01-15T10:00:00Z memory 3.9 GB available < 4']);
});

test('an unread reading is noted once, `ADMISSION unread <what>`, and the run is admitted on the rest', async () => {
  const r = await fakeRun([{ ...SHORT, cpus: null }, { ...OK, cpus: null }], { floors: F, pollS: 1 });
  assert.equal(r.code, EXIT.admitted);
  assert.equal(r.lines.filter((l) => l === 'ADMISSION unread load').length, 1);
  assert.equal(r.lines[0], 'ADMISSION unread load');
  const none = await fakeRun([{}], { floors: F });
  assert.equal(none.code, EXIT.admitted);
  assert.deepEqual(none.lines, ['ADMISSION unread memory', 'ADMISSION unread disk', 'ADMISSION unread load', 'ADMISSION admitted — nothing read']);
});

test('the bound is on the monotonic clock: a wall clock stepped back an hour during a sleep still refuses at 60 minutes, and the pair spans them', async () => {
  const r = await fakeRun([SHORT], { floors: F, waitS: 3600, wallJump: (n) => (n === 1 ? -60 * MIN : 0) });
  assert.equal(r.code, EXIT.refused);
  assert.equal(r.elapsed, 60 * MIN, 'the wait ran past its 60-minute bound');
  assert.equal(r.reads, 121);
  // The pair starts at the wall time of the first short read and spans the monotonic wait: 60 minutes, never 0 or 120.
  assert.deepEqual(waits(r.lines), ['MACHINE WAIT 2026-01-15T10:00:00Z → 2026-01-15T11:00:00Z memory 3.9 GB available < 4']);
  const fwd = await fakeRun([SHORT], { floors: F, waitS: 3600, wallJump: (n) => (n === 1 ? 60 * MIN : 0) });
  assert.equal(fwd.elapsed, 60 * MIN, 'a wall clock stepped forward cut the wait short');
  assert.deepEqual(waits(fwd.lines), ['MACHINE WAIT 2026-01-15T10:00:00Z → 2026-01-15T11:00:00Z memory 3.9 GB available < 4']);
});

test('the first short reading notes `ADMISSION waiting <reason>` once, on the note channel, never on stdout', async () => {
  const r = await fakeRun([SHORT, { ...SHORT, mem: 3.5e9 }, OK], { floors: F, pollS: 30 });
  assert.deepEqual(r.notes, ['ADMISSION waiting memory 3.9 GB available < 4']);
  assert.ok(!r.lines.some((l) => l.startsWith('ADMISSION waiting')), r.lines.join('\n'));
  const once = await fakeRun([OK], { floors: F });
  assert.deepEqual(once.notes, [], 'admitted at once is no wait');
});

test('aborted during a sleep, admit writes the closing pair (interrupted) up to the abort and returns EXIT.interrupted', async () => {
  const ac = new AbortController();
  let t = T0;
  const lines = [];
  const code = await admit({
    read: () => SHORT,
    now: () => t,
    clock: () => t,
    sleep: async (ms, signal) => {
      assert.equal(signal, ac.signal, 'the sleep is not given the signal, so an abort cannot cut it short');
      t += 30 * MIN;
      ac.abort('SIGTERM');
      throw signal.reason;
    },
    write: (l) => lines.push(l),
    floors: F,
    signal: ac.signal,
  });
  assert.equal(code, EXIT.interrupted);
  assert.deepEqual(lines, ['MACHINE WAIT 2026-01-15T10:00:00Z → 2026-01-15T10:30:00Z memory 3.9 GB available < 4 (interrupted)']);
  assert.equal(parseOwnerWait(lines[0], '2026-01-15T11:00:00Z').ms, 30 * MIN, 'the unit record reads the 30 minutes');
  // A sleep that resolves although the signal was aborted meanwhile ends the wait too.
  const ac2 = new AbortController();
  let t2 = T0;
  const lines2 = [];
  const code2 = await admit({
    read: () => SHORT,
    now: () => t2,
    clock: () => t2,
    sleep: async () => {
      t2 += MIN;
      ac2.abort('SIGINT');
    },
    write: (l) => lines2.push(l),
    floors: F,
    signal: ac2.signal,
  });
  assert.equal(code2, EXIT.interrupted);
  assert.deepEqual(lines2, ['MACHINE WAIT 2026-01-15T10:00:00Z → 2026-01-15T10:01:00Z memory 3.9 GB available < 4 (interrupted)']);
  // A sleep that fails for another reason is not an interrupt.
  await assert.rejects(
    admit({ read: () => SHORT, now: () => T0, clock: () => T0, sleep: async () => { throw new Error('boom'); }, write: () => {}, floors: F, signal: new AbortController().signal }),
    /boom/,
  );
});

// ---- parseArgs

test('parseArgs: the defaults are the bindings; each flag reads a number of 0 or more, or a path', () => {
  assert.deepEqual(parseArgs([]), { mem: 4, disk: 5, load: 3, wait: null, poll: 30, top: null, reading: null, holder: null, leaseSlots: null });
  const all = ['--mem-gb', '999', '--disk-gb', '0', '--load-per-cpu', '2.5', '--wait', '5', '--poll', '0.2', '--top', '/x', '--reading', 'r.json'];
  assert.deepEqual(parseArgs([...all, '--holder', '4242', '--lease-slots', '3']), {
    mem: 999,
    disk: 0,
    load: 2.5,
    wait: 5,
    poll: 0.2,
    top: '/x',
    reading: 'r.json',
    holder: 4242,
    leaseSlots: 3,
  });
  for (const argv of [
    ['--bogus'],
    ['stray'],
    ['--wait'],
    ['--wait', '--poll', '1'],
    ['--wait', 'abc'],
    ['--wait', '-1'],
    ['--mem-gb', ''],
    ['--mem-gb', '1e3'],
    ['--top', ''],
    ['--wait', '1', '--wait', '2'],
    ['--holder', '0'],
    ['--holder', '1.5'],
    ['--holder', '012'],
    ['--lease-slots', '0'],
    ['--holder', '1', '--holder', '2'],
  ]) {
    assert.throws(() => parseArgs(argv), Error, JSON.stringify(argv));
  }
});

// ---- the CLI

function cli(args, readings) {
  const dir = tmpDir();
  const file = path.join(dir, 'reading.json');
  if (readings !== undefined) fs.writeFileSync(file, JSON.stringify(readings));
  return spawnSync(process.execPath, [CLI, ...(readings !== undefined ? ['--reading', file] : []), ...args], { encoding: 'utf8', timeout: 30_000, env: ENV });
}
const ISO = String.raw`\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z`;

test('CLI over a --reading sequence short, short, ok: exit 0, one MACHINE WAIT line, then admitted', () => {
  const r = cli(['--poll', '0'], [SHORT, SHORT, OK]);
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.trim().split('\n');
  assert.equal(lines.length, 2, r.stdout);
  assert.match(lines[0], new RegExp(`^MACHINE WAIT ${ISO} → ${ISO} memory 3\\.9 GB available < 4$`));
  assert.match(lines[1], /^ADMISSION admitted — memory 9\.0 GB available ≥ 4; disk 20\.0 GB free ≥ 5; load 5\.0 ≤ 30$/);
});

test('CLI always short with --wait 1: exit 1, the pair, then NOT ADMITTED', () => {
  const r = cli(['--wait', '1', '--poll', '0.2'], [{ ...OK, disk: 4.9e9 }]);
  assert.equal(r.status, 1, r.stderr);
  const lines = r.stdout.trim().split('\n');
  assert.equal(lines.length, 2, r.stdout);
  assert.match(lines[0], new RegExp(`^MACHINE WAIT ${ISO} → ${ISO} disk 4\\.9 GB free < 5$`));
  assert.equal(lines[1], `NOT ADMITTED disk 4.9 GB free < 5; free: ${FREE_COMMAND}`);
});

test('CLI --poll sets the read interval: short, short, short, ok at --poll 0.1 is admitted well inside --wait 10', () => {
  const r = cli(['--wait', '10', '--poll', '0.1'], [SHORT, SHORT, SHORT, OK]);
  assert.equal(r.status, 0, r.stdout);
  assert.equal(waits(r.stdout.trim().split('\n')).length, 1);
});

test('CLI floors come from the flags: --mem-gb, --disk-gb and --load-per-cpu move each threshold', () => {
  const reading = [{ mem: 3e9, disk: 3e9, load: 15, cpus: 10 }];
  assert.equal(cli(['--wait', '0'], reading).status, 1);
  assert.equal(cli(['--wait', '0', '--mem-gb', '3', '--disk-gb', '3', '--load-per-cpu', '1.5'], reading).status, 0);
  assert.equal(cli(['--wait', '0', '--mem-gb', '3.1', '--disk-gb', '3', '--load-per-cpu', '1.5'], reading).status, 1);
  assert.equal(cli(['--wait', '0', '--mem-gb', '3', '--disk-gb', '3.1', '--load-per-cpu', '1.5'], reading).status, 1);
  assert.equal(cli(['--wait', '0', '--mem-gb', '3', '--disk-gb', '3', '--load-per-cpu', '1.4'], reading).status, 1);
});

test('CLI usage errors exit 2 and print the usage: a bad flag, a bad number, an unreadable or malformed --reading', () => {
  for (const [args, readings] of [[['--bogus']], [['--wait', 'abc']], [['--reading', '/no/such/file.json']], [['--wait', '0'], 'not an object'], [['--wait', '0'], []]]) {
    const r = cli(args, readings);
    assert.equal(r.status, 2, `${JSON.stringify(args)}: ${r.stdout}${r.stderr}`);
    assert.match(r.stderr, /usage: node scripts\/lib\/admission\.mjs/);
    assert.equal(r.stdout, '');
  }
});

test('CLI on the real machine: disk and load are read, a missing --top is unread disk, and --mem-gb 999 decides by the memory it read', () => {
  // The values are the machine's and move; only their presence, the format, the CPU ceiling and the exit the
  // printed reading gives are checked, never a value. A memory that cannot be read (sysctl failing or slow) is
  // the approved unread fallback: it admits.
  const top = tmpDir();
  const admitted = cli(['--mem-gb', '0', '--disk-gb', '0', '--load-per-cpu', '100000', '--wait', '0', '--top', top]);
  assert.equal(admitted.status, 0, admitted.stderr);
  assert.doesNotMatch(admitted.stdout, /^ADMISSION unread (disk|load)$/m, admitted.stdout);
  const memUnread = /^ADMISSION unread memory$/m.test(admitted.stdout);
  const m = /^ADMISSION admitted — (memory \d+\.\d GB available ≥ 0; )?disk \d+\.\d GB free ≥ 0; load \d+\.\d ≤ (\d+)$/m.exec(admitted.stdout);
  assert.ok(m, admitted.stdout);
  assert.equal(m[1] === undefined, memUnread, `memory is in the admitted line exactly when it was read: ${admitted.stdout}`);
  assert.equal(Number(m[2]), 100000 * os.availableParallelism());
  const missing = cli(['--mem-gb', '0', '--disk-gb', '0', '--load-per-cpu', '100000', '--wait', '0', '--top', path.join(top, 'no-such-dir')]);
  assert.equal(missing.status, 0, missing.stderr);
  assert.match(missing.stdout, /^ADMISSION unread disk$/m, 'statfs of the --top given, not the cwd');
  // The memory floor is the only one that can refuse here, so the exit follows from the memory line printed.
  const r = cli(['--mem-gb', '999', '--disk-gb', '0', '--load-per-cpu', '100000', '--wait', '0', '--top', tmpDir()]);
  const out = r.stdout + r.stderr;
  if (/^ADMISSION unread memory$/m.test(r.stdout)) {
    assert.equal(r.status, 0, `an unread memory admits: ${out}`);
    assert.match(r.stdout, /^ADMISSION admitted — disk /m, out);
    return;
  }
  const ok = /^ADMISSION admitted — memory (\d+\.\d) GB available ≥ 999; /m.exec(r.stdout);
  const short = /^NOT ADMITTED memory (\d+\.\d) GB available < 999; free: /m.exec(r.stdout);
  assert.ok(Boolean(ok) !== Boolean(short), `exactly one of admitted or refused on memory: ${out}`);
  if (ok) {
    assert.equal(r.status, 0, out);
    assert.ok(Number(ok[1]) >= 998.95, out); // printed to one decimal
  } else {
    assert.equal(r.status, 1, out);
    assert.ok(Number(short[1]) <= 999.05, out);
  }
});

test('CLI: the bound is monotonic — with Date.now stepping back an hour on every call, --wait 1 still refuses in about a second', () => {
  const dir = tmpDir();
  const stub = path.join(dir, 'clock-back.mjs');
  fs.writeFileSync(stub, 'const real = Date.now;\nlet n = 0;\nDate.now = () => real() - 3_600_000 * n++;\n');
  const file = path.join(dir, 'reading.json');
  fs.writeFileSync(file, JSON.stringify([SHORT]));
  const t = performance.now();
  const r = spawnSync(process.execPath, ['--import', pathToFileURL(stub).href, CLI, '--reading', file, '--wait', '1', '--poll', '0.2'], { encoding: 'utf8', timeout: 15_000, env: ENV });
  assert.equal(r.status, 1, `not refused at the bound (status ${r.status}, signal ${r.signal}): ${r.stdout}${r.stderr}`);
  assert.ok(performance.now() - t < 10_000, 'the wait ran far past --wait 1');
  const pair = waits(r.stdout.trim().split('\n'))[0] ?? '';
  const span = parseOwnerWait(pair, new Date(8.64e15).toISOString());
  assert.ok(span && span.ms >= 0 && span.ms <= 5_000, `the pair does not span the ~1 s wait: ${pair}`);
});

/** The CLI in the background over a --reading file: { child, out(), err(), exited } (exited resolves to { code, signal }). */
function cliBackground(args, readings) {
  const file = path.join(tmpDir(), 'reading.json');
  fs.writeFileSync(file, JSON.stringify(readings));
  const child = spawn(process.execPath, [CLI, '--reading', file, ...args], { stdio: ['ignore', 'pipe', 'pipe'], env: ENV });
  let out = '';
  let err = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (err += d));
  const exited = new Promise((resolve) => child.on('close', (code, signal) => resolve({ code, signal })));
  return { child, out: () => out, err: () => err, exited };
}
const until = async (pred, ms, what) => {
  const end = Date.now() + ms;
  while (!pred()) {
    assert.ok(Date.now() < end, `timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
};
const within = (p, ms) => Promise.race([p, new Promise((r) => setTimeout(() => r('timeout'), ms))]);

test('CLI: SIGTERM or SIGINT during a wait prints the closing MACHINE WAIT pair and exits 128 + the signal', async () => {
  for (const [sig, code] of [['SIGTERM', 143], ['SIGINT', 130]]) {
    const run = cliBackground(['--wait', '30', '--poll', '0.2'], [SHORT]);
    try {
      await until(() => run.err().includes('ADMISSION waiting '), 15_000, `${sig}: the ADMISSION waiting line on stderr`);
      assert.match(run.err(), /^ADMISSION waiting memory 3\.9 GB available < 4$/m);
      assert.equal(run.out(), '', 'nothing on stdout before the wait ends');
      run.child.kill(sig);
      const r = await within(run.exited, 10_000);
      assert.deepEqual(r, { code, signal: null }, `${sig}: ${run.out()}${run.err()}`);
      const lines = run.out().trim().split('\n');
      assert.equal(lines.length, 1, run.out());
      assert.match(lines[0], new RegExp(`^MACHINE WAIT ${ISO} → ${ISO} memory 3\\.9 GB available < 4 \\(interrupted\\)$`));
      const span = parseOwnerWait(lines[0], new Date(8.64e15).toISOString());
      assert.ok(span && span.ms >= 0 && span.ms < 30_000, lines[0]);
    } finally {
      run.child.kill('SIGKILL');
    }
  }
});

// ---- the host lease

const alivePids = (...pids) => (pid) => pids.includes(pid);
const slotText = (pid, top, at) => `${JSON.stringify({ pid, top, at })}\n`;
const lease = (dir, holder, opts = {}) =>
  takeLease({ dir, slots: 2, holder, top: `/repo/${holder}`, now: () => T0, fs, alive: alivePids(holder), ...opts });

test('leaseSlots: LEASE_SLOTS when set; null is max(1, min(2, floor(memory GB / 8)))', () => {
  assert.equal(LEASE_SLOTS, null);
  assert.equal(leaseSlots(7.9e9, null), 1);
  assert.equal(leaseSlots(15.9e9, null), 1);
  assert.equal(leaseSlots(16e9, null), 2);
  assert.equal(leaseSlots(17179869184, null), 2, 'a 16 GiB machine');
  assert.equal(leaseSlots(128e9, null), 2);
  assert.equal(leaseSlots(0, null), 1);
  assert.equal(leaseSlots(Number.NaN, null), 1);
  assert.equal(leaseSlots(128e9, 3), 3);
  assert.equal(leaseSlots(1e9, 1), 1);
});

test('takeLease: the first free slot, one JSON line {pid, top, at}, mode 0600 in a 0700 dir; the same holder gets it back', () => {
  const dir = path.join(tmpDir(), 'leases');
  const a = lease(dir, 101);
  assert.deepEqual(a, { path: path.join(dir, 'slot-1') });
  assert.equal(fs.readFileSync(a.path, 'utf8'), slotText(101, '/repo/101', '2026-01-15T10:00:00Z'));
  assert.equal(fs.statSync(dir).mode & 0o777, 0o700);
  assert.equal(fs.statSync(a.path).mode & 0o777, 0o600);
  assert.deepEqual(lease(dir, 101, { alive: alivePids(101) }), a, 'a second admission of the same run reuses its slot');
  assert.deepEqual(fs.readdirSync(dir), ['slot-1'], 'no temp file is left');
});

test('takeLease: two holders take two slots; a third, with both live, is held and named by the oldest', () => {
  const dir = path.join(tmpDir(), 'leases');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'slot-1'), slotText(201, '/repo/shop', '2026-01-15T09:30:00Z'));
  const b = lease(dir, 202, { alive: alivePids(201, 202) });
  assert.deepEqual(b, { path: path.join(dir, 'slot-2') });
  const c = lease(dir, 203, { alive: alivePids(201, 202, 203) });
  assert.deepEqual(c, { held: 'lease held by /repo/shop since 2026-01-15T09:30:00Z' });
  assert.deepEqual(fs.readdirSync(dir).sort(), ['slot-1', 'slot-2']);
  const one = lease(dir, 203, { slots: 1, alive: alivePids(201, 202, 203) });
  assert.ok(one.held, 'slots past the count are never taken');
});

test('takeLease: a slot whose holder is dead is taken over; a live one never is; a held reap mutex is waited out until stale', () => {
  const dir = path.join(tmpDir(), 'leases');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'slot-1'), slotText(301, '/repo/ledger', '2026-01-15T09:00:00Z'));
  fs.writeFileSync(path.join(dir, 'slot-2'), slotText(302, '/repo/shop', '2026-01-15T09:10:00Z'));
  const taken = lease(dir, 303, { alive: alivePids(302, 303) });
  assert.deepEqual(taken, { path: path.join(dir, 'slot-1') });
  assert.match(fs.readFileSync(taken.path, 'utf8'), /^\{"pid":303,/);
  assert.match(fs.readFileSync(path.join(dir, 'slot-2'), 'utf8'), /^\{"pid":302,/, 'the live holder kept its slot');
  // a reaper that is still at work (its mutex is fresh) is left to it; a mutex older than a minute is stale
  fs.writeFileSync(path.join(dir, 'slot-1'), slotText(301, '/repo/ledger', '2026-01-15T09:00:00Z'));
  fs.mkdirSync(path.join(dir, 'slot-1.reap'));
  const fresh = fs.statSync(path.join(dir, 'slot-1.reap')).mtimeMs;
  assert.ok(lease(dir, 304, { alive: alivePids(302, 304), now: () => fresh + 1000 }).held);
  assert.deepEqual(lease(dir, 304, { alive: alivePids(302, 304), now: () => fresh + 61_000 }), { path: path.join(dir, 'slot-1') });
  assert.ok(!fs.existsSync(path.join(dir, 'slot-1.reap')), 'the mutex is removed');
  // a slot that is not a lease line is no live holder
  fs.writeFileSync(path.join(dir, 'slot-2'), 'not json\n');
  assert.deepEqual(lease(dir, 305, { alive: alivePids(304, 305) }), { path: path.join(dir, 'slot-2') });
});

test('takeLease: an I/O error throws (the caller notes it); a free slot raced away is skipped, never overwritten', () => {
  const file = path.join(tmpDir(), 'a-file');
  fs.writeFileSync(file, '');
  assert.throws(() => lease(path.join(file, 'leases'), 401));
  const dir = path.join(tmpDir(), 'leases');
  const racing = {
    ...fs,
    linkSync: (from, to) => {
      if (to.endsWith('slot-1') && !fs.existsSync(to)) fs.writeFileSync(to, slotText(402, '/repo/shop', '2026-01-15T09:59:00Z'));
      return fs.linkSync(from, to);
    },
  };
  assert.deepEqual(lease(dir, 401, { fs: racing, alive: alivePids(401, 402) }), { path: path.join(dir, 'slot-2') });
  assert.match(fs.readFileSync(path.join(dir, 'slot-1'), 'utf8'), /^\{"pid":402,/);
});

test('admit with a lease: taken only once the machine is ok; LEASE <path> after the pair and before the admitted line', async () => {
  const takes = [];
  const r = await fakeRun([SHORT, OK], {
    floors: F,
    lease: () => {
      takes.push(1);
      return { path: '/leases/slot-1' };
    },
  });
  assert.equal(r.code, EXIT.admitted);
  assert.equal(takes.length, 1, 'a short machine holds no slot while it waits');
  assert.equal(r.lines.length, 3);
  assert.match(r.lines[0], /^MACHINE WAIT /);
  assert.equal(r.lines[1], 'LEASE /leases/slot-1');
  assert.match(r.lines[2], /^ADMISSION admitted — /);
});

test('admit with every slot held: it waits as for a short machine, the pair names the holder, and at the bound NOT ADMITTED', async () => {
  const held = { held: 'lease held by /repo/shop since 2026-01-15T09:30:00Z' };
  const later = await fakeRun([OK], { floors: F, lease: (n => () => (++n < 3 ? held : { path: '/leases/slot-2' }))(0) });
  assert.equal(later.code, EXIT.admitted);
  assert.deepEqual(later.notes, [`ADMISSION waiting ${held.held}`]);
  assert.deepEqual(waits(later.lines), [`MACHINE WAIT 2026-01-15T10:00:00Z → 2026-01-15T10:01:00Z ${held.held}`]);
  assert.equal(later.lines[1], 'LEASE /leases/slot-2');
  const never = await fakeRun([OK], { floors: F, waitS: 3600, lease: () => held });
  assert.equal(never.code, EXIT.refused);
  assert.equal(never.elapsed, 60 * MIN);
  assert.deepEqual(never.lines, [`MACHINE WAIT 2026-01-15T10:00:00Z → 2026-01-15T11:00:00Z ${held.held}`, formatRefusal(held.held)]);
});

test('admit with a lease that cannot be read: noted `ADMISSION unread lease`, admitted without a LEASE line', async () => {
  const r = await fakeRun([OK], {
    floors: F,
    lease: () => {
      throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
    },
  });
  assert.equal(r.code, EXIT.admitted);
  assert.equal(r.lines[0], 'ADMISSION unread lease');
  assert.match(r.lines[1], /^ADMISSION admitted — /);
  assert.equal(r.lines.length, 2);
});

function readingFile(readings) {
  const file = path.join(tmpDir(), 'reading.json');
  fs.writeFileSync(file, JSON.stringify(readings));
  return file;
}

test('CLI --holder takes a slot in HARNESS_LEASE_DIR and prints LEASE; without --holder no lease is taken', () => {
  const dir = path.join(tmpDir(), 'leases');
  const env = { ...ENV, HARNESS_LEASE_DIR: dir };
  const run = (args) =>
    spawnSync(process.execPath, [CLI, '--reading', readingFile([OK]), ...args], { encoding: 'utf8', timeout: 30_000, env });
  const none = run(['--wait', '0']);
  assert.equal(none.status, 0, none.stderr);
  assert.ok(!fs.existsSync(dir), 'no --holder, no lease dir');
  const one = run(['--wait', '0', '--holder', String(process.pid), '--lease-slots', '1', '--top', '/repo/shop']);
  assert.equal(one.status, 0, one.stderr);
  assert.deepEqual(one.stdout.trim().split('\n').slice(0, 1), [`LEASE ${path.join(dir, 'slot-1')}`]);
  const slot = JSON.parse(fs.readFileSync(path.join(dir, 'slot-1'), 'utf8'));
  assert.equal(slot.pid, process.pid);
  assert.equal(slot.top, '/repo/shop');
  const again = run(['--wait', '0', '--holder', String(process.pid), '--lease-slots', '1']);
  assert.equal(again.status, 0, 'the same holder is admitted again on its own slot');
  const other = spawn('sleep', ['30']);
  try {
    const refused = run(['--wait', '0', '--holder', String(other.pid), '--lease-slots', '1']);
    assert.equal(refused.status, 1, refused.stdout);
    assert.equal(refused.stdout.trim().split('\n').at(-1), formatRefusal(`lease held by /repo/shop since ${slot.at}`));
  } finally {
    other.kill();
  }
  for (const args of [['--holder', '0'], ['--holder', '1.5'], ['--lease-slots', '0'], ['--holder', 'x']]) {
    assert.equal(run(['--wait', '0', ...args]).status, 2, JSON.stringify(args));
  }
});

// ---- the bindings come from .agents/harness.json (C3)

test('C3: the seven [B] values are read through b() from bindings.mjs, WAIT_S with no bound by default', () => {
  const src = fs.readFileSync(fileURLToPath(new URL('./admission-core.mjs', import.meta.url)), 'utf8');
  assert.match(src, /^import \{ b \} from '\.\/bindings\.mjs';$/m);
  assert.equal(src.match(/b\('admission-core'/g).length, 7);
  for (const name of ['MEM_RESERVE_GB', 'DISK_FLOOR_GB', 'LOAD_PER_CPU', 'WAIT_S', 'POLL_S', 'FREE_COMMAND', 'LEASE_SLOTS']) {
    assert.match(src, new RegExp(`^export const ${name} = b\\('admission-core', '${name}', `, 'm'), name);
  }
  assert.match(src, /^export const WAIT_S = b\('admission-core', 'WAIT_S', null\);$/m);
  assert.equal(HEARTBEAT_S, 300);
});

// ---- no bound by default; --wait still sets one

test('WAIT_S null never refuses: 10,000 short polls on a fake clock, then admitted on the next read', async () => {
  const polls = 10_000;
  const r = await fakeRun((ms) => (ms >= polls * 30_000 ? OK : SHORT), { floors: F, maxReads: polls + 1 });
  assert.equal(r.code, EXIT.admitted);
  assert.equal(r.reads, polls + 1);
  assert.equal(r.sleeps.length, polls);
  assert.ok(r.sleeps.every((ms) => ms === 30_000), 'a sleep that is not the poll interval (NaN math on a null bound)');
  assert.equal(r.elapsed, polls * 30_000);
  assert.ok(!r.lines.some((l) => l.startsWith('NOT ADMITTED')), r.lines.join('\n'));
  assert.equal(parseArgs([]).wait, null);
});

test('--wait 5 still refuses at 5 s, as before', async () => {
  assert.equal(parseArgs(['--wait', '5']).wait, 5);
  const r = await fakeRun([SHORT], { floors: F, waitS: 5 });
  assert.equal(r.code, EXIT.refused);
  assert.equal(r.elapsed, 5_000);
  assert.deepEqual(r.sleeps, [5_000]);
  assert.deepEqual(r.lines, [
    'MACHINE WAIT 2026-01-15T10:00:00Z → 2026-01-15T10:00:05Z memory 3.9 GB available < 4',
    formatRefusal('memory 3.9 GB available < 4'),
  ]);
});

// ---- the queue

const ticketText = (pid, top, at) => `${JSON.stringify({ pid, top, at })}\n`;
const ticketName = (ms, seq, pid) => `${String(ms).padStart(13, '0')}-${String(seq).padStart(6, '0')}-${pid}`;
const queueFiles = (dir) => (fs.existsSync(path.join(dir, 'queue')) ? fs.readdirSync(path.join(dir, 'queue')).sort() : []);

test('takeTicket: <13-digit ms>-<6-digit seq>-<holder>, one JSON line, 0600 in a 0700 queue dir; a taken name moves to the next seq', () => {
  const dir = path.join(tmpDir(), 'leases');
  const p = takeTicket({ dir, holder: 4242, top: '/repo/shop', now: () => T0, fs });
  assert.equal(p, path.join(dir, 'queue', ticketName(T0, 0, 4242)));
  assert.equal(fs.readFileSync(p, 'utf8'), ticketText(4242, '/repo/shop', '2026-01-15T10:00:00Z'));
  assert.equal(fs.statSync(path.join(dir, 'queue')).mode & 0o777, 0o700);
  assert.equal(fs.statSync(p).mode & 0o777, 0o600);
  const again = takeTicket({ dir, holder: 4242, top: '/repo/shop', now: () => T0, fs });
  assert.equal(again, path.join(dir, 'queue', ticketName(T0, 1, 4242)));
  assert.deepEqual(queueFiles(dir), [ticketName(T0, 0, 4242), ticketName(T0, 1, 4242)], 'no temp file is left');
  dropTicket(again, fs);
  dropTicket(again, fs);
  assert.deepEqual(queueFiles(dir), [ticketName(T0, 0, 4242)]);
});

test('takeTicket: in one ms each taker starts one past the largest sequence there, so arrival order is queue order, whatever the pids', () => {
  const dir = path.join(tmpDir(), 'leases');
  const older = takeTicket({ dir, holder: 602, top: '/repo/shop', now: () => T0, fs });
  const younger = takeTicket({ dir, holder: 501, top: '/repo/ledger', now: () => T0, fs });
  assert.equal(path.basename(older), ticketName(T0, 0, 602));
  assert.equal(path.basename(younger), ticketName(T0, 1, 501), 'the later taker sorts after the earlier one');
  const live = liveTickets({ dir, fs, alive: () => true });
  assert.deepEqual([queuePlace(path.basename(older), live).k, queuePlace(path.basename(younger), live).k], [1, 2]);
  // three takers at one ms get sequences 0, 1, 2; another ms starts again at 0; a larger `seq` wins
  const three = path.join(tmpDir(), 'leases');
  const seqOf = (p) => path.basename(p).split('-')[1];
  const take = (holder, opts = {}) => takeTicket({ dir: three, holder, top: '/repo/shop', now: () => T0, fs, ...opts });
  assert.deepEqual([take(700), take(300), take(500)].map(seqOf), ['000000', '000001', '000002']);
  assert.equal(seqOf(take(300, { now: () => T0 + 1 })), '000000');
  assert.equal(seqOf(take(300, { seq: 9 })), '000009');
  // a name taken since the queue was read (a stale read) still steps on to the next sequence (EEXIST)
  assert.equal(path.basename(take(700, { fs: { ...fs, readdirSync: () => [] } })), ticketName(T0, 1, 700));
});

test('liveTickets: sorted oldest first; a dead pid or a line that is not a ticket is removed; other names are skipped', () => {
  const dir = path.join(tmpDir(), 'leases');
  assert.deepEqual(liveTickets({ dir, fs, alive: () => true }), [], 'no queue dir: none');
  const q = path.join(dir, 'queue');
  fs.mkdirSync(q, { recursive: true });
  fs.writeFileSync(path.join(q, ticketName(T0 + 5, 0, 11)), ticketText(11, '/repo/shop', 'x'));
  fs.writeFileSync(path.join(q, ticketName(T0, 0, 12)), ticketText(12, '/repo/ledger', 'x'));
  fs.writeFileSync(path.join(q, ticketName(T0 + 1, 0, 13)), ticketText(13, '/repo/shop', 'x'));
  fs.writeFileSync(path.join(q, ticketName(T0 + 2, 0, 14)), 'not json\n');
  fs.writeFileSync(path.join(q, '.take-15-abc'), ticketText(15, '/repo/shop', 'x'));
  const live = liveTickets({ dir, fs, alive: alivePids(11, 12, 14, 15) });
  assert.deepEqual(live, [ticketName(T0, 0, 12), ticketName(T0 + 5, 0, 11)]);
  assert.deepEqual(queueFiles(dir), ['.take-15-abc', ticketName(T0, 0, 12), ticketName(T0 + 5, 0, 11)], 'the dead and the garbage ticket are gone');
});

test('queuePlace: k of n and the tickets ahead; a run with no ticket has every live ticket ahead of it', () => {
  const live = ['a', 'b', 'c'];
  assert.deepEqual(queuePlace('a', live), { k: 1, n: 3, older: 0 });
  assert.deepEqual(queuePlace('c', live), { k: 3, n: 3, older: 2 });
  assert.deepEqual(queuePlace(null, live), { k: null, n: 3, older: 3 });
  assert.deepEqual(queuePlace(null, []), { k: null, n: 0, older: 0 });
});

test('takeLease with older: a free slot is left to the older tickets while they number as many as the free slots', () => {
  const dir = path.join(tmpDir(), 'leases');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'slot-1'), slotText(501, '/repo/shop', '2026-01-15T09:30:00Z'));
  const ask = (older, alive) => takeLease({ dir, slots: 2, holder: 503, top: '/repo/503', now: () => T0, fs, alive, older });
  assert.deepEqual(ask(1, alivePids(501, 503)), { held: 'queued behind 1 older run', free: 1 });
  assert.deepEqual(ask(2, alivePids(503)), { held: 'queued behind 2 older runs', free: 2 }, "a dead holder's slot counts as free");
  assert.ok(!fs.existsSync(path.join(dir, 'slot-2')), 'a queued run takes nothing');
  assert.deepEqual(ask(1, alivePids(503)), { path: path.join(dir, 'slot-1') }, 'two free slots, one older ticket: it takes one');
  assert.deepEqual(ask(5, alivePids(503)), { path: path.join(dir, 'slot-1') }, 'its own slot is its own, whoever is queued');
});

/**
 * Two (or more) admit() runs on one shared fake clock over a real temp lease dir: each sleeps until the test
 * wakes it, so the test decides which reads first. `alive` is a mutable set of pids.
 */
function queueBench({ slots = 1 } = {}) {
  const dir = path.join(tmpDir(), 'leases');
  const clk = { t: T0 };
  const live = new Set();
  const alive = (pid) => live.has(pid);
  const runs = {};
  const settle = async () => {
    for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
  };
  const start = async (name, holder, opts = {}) => {
    live.add(holder);
    const run = { lines: [], notes: [], wake: null, done: false, code: undefined, error: undefined };
    runs[name] = run;
    run.promise = admit({
      read: () => OK,
      now: () => clk.t,
      clock: () => clk.t,
      sleep: () =>
        new Promise((r) => {
          run.wake = r;
        }),
      write: (l) => run.lines.push(l),
      note: (l) => run.notes.push(l),
      floors: F,
      pollS: 30,
      lease: (older) => takeLease({ dir, slots, holder, top: `/repo/${name}`, now: () => clk.t, fs, alive, older }),
      queue: { dir, holder, top: `/repo/${name}`, fs, alive },
      ...opts,
    }).then(
      (code) => Object.assign(run, { done: true, code }),
      (error) => Object.assign(run, { done: true, error }),
    );
    await settle();
    return run;
  };
  const wake = async (name) => {
    const run = runs[name];
    assert.ok(run.wake && !run.done, `${name} is not asleep`);
    const w = run.wake;
    run.wake = null;
    w();
    await settle();
    return run;
  };
  return { dir, clk, live, start, wake, runs };
}

test('FIFO: of two waiters the older ticket gets the first free slot, even when the younger reads first', async () => {
  const bench = queueBench({ slots: 1 });
  fs.mkdirSync(bench.dir, { recursive: true });
  fs.writeFileSync(path.join(bench.dir, 'slot-1'), slotText(900, '/repo/ledger', '2026-01-15T09:00:00Z'));
  bench.live.add(900);
  // The older waiter has the larger pid: its place comes from its ticket's time, not its pid.
  const a = await bench.start('a', 602);
  assert.equal(a.done, false);
  assert.deepEqual(a.notes, ['ADMISSION waiting lease held by /repo/ledger since 2026-01-15T09:00:00Z']);
  bench.clk.t += 1000;
  const b = await bench.start('b', 501);
  assert.equal(b.done, false);
  assert.deepEqual(queueFiles(bench.dir), [ticketName(T0, 0, 602), ticketName(T0 + 1000, 0, 501)]);
  // The holder ends; the younger reads first and must leave the slot to the older.
  bench.live.delete(900);
  bench.clk.t += 30_000;
  await bench.wake('b');
  assert.equal(b.done, false, `the younger ticket was admitted first: ${b.lines.join(' | ')}`);
  assert.ok(!b.lines.some((l) => l.startsWith('LEASE ')), b.lines.join('\n'));
  await bench.wake('a');
  assert.equal(a.done, true);
  assert.equal(a.code, EXIT.admitted);
  assert.ok(a.lines.includes(`LEASE ${path.join(bench.dir, 'slot-1')}`), a.lines.join('\n'));
  assert.deepEqual(queueFiles(bench.dir), [ticketName(T0 + 1000, 0, 501)], "the admitted run's ticket is gone");
  // Now first in line, the younger still waits for the slot the older holds.
  bench.clk.t += 30_000;
  await bench.wake('b');
  assert.equal(b.done, false);
  bench.live.delete(602);
  bench.clk.t += 30_000;
  await bench.wake('b');
  assert.equal(b.code, EXIT.admitted);
  assert.deepEqual(queueFiles(bench.dir), []);
});

test('a run with no other ticket and a free slot takes no ticket; one with another live ticket takes one and still goes when places allow', async () => {
  const bench = queueBench({ slots: 2 });
  const a = await bench.start('a', 701);
  assert.equal(a.code, EXIT.admitted);
  assert.ok(!fs.existsSync(path.join(bench.dir, 'queue')), 'a ticket was taken by a run that never waited');
  const q = path.join(bench.dir, 'queue');
  fs.mkdirSync(q);
  fs.writeFileSync(path.join(q, ticketName(T0 - 5000, 0, 702)), ticketText(702, '/repo/shop', 'x'));
  bench.live.add(702);
  bench.live.add(701);
  const c = await bench.start('c', 703, { lease: () => ({ held: 'lease held by /repo/a since then' }), waitS: 0 });
  assert.equal(c.code, EXIT.refused);
  assert.deepEqual(queueFiles(bench.dir), [ticketName(T0 - 5000, 0, 702)], 'a refused run drops its ticket');
  // Two free slots, one older ticket: the run takes a ticket (another is live) and a slot at once.
  fs.unlinkSync(path.join(bench.dir, 'slot-1'));
  const takes = [];
  const spy = { ...fs, linkSync: (from, to) => (takes.push(path.basename(to)), fs.linkSync(from, to)) };
  const d = await bench.start('d', 704, { queue: { dir: bench.dir, holder: 704, top: '/repo/d', fs: spy, alive: (pid) => bench.live.has(pid) } });
  assert.equal(d.code, EXIT.admitted);
  assert.ok(takes.some((n) => n.endsWith('-704')), `no ticket was taken beside a live one: ${takes.join(' ')}`);
  assert.ok(d.lines.some((l) => l.startsWith('LEASE ')), d.lines.join('\n'));
  assert.deepEqual(queueFiles(bench.dir), [ticketName(T0 - 5000, 0, 702)]);
});

test('the ticket is gone after an abort (signal) and after a read that throws', async () => {
  const dir = path.join(tmpDir(), 'leases');
  const queue = { dir, holder: 801, top: '/repo/shop', fs, alive: alivePids(801) };
  const ac = new AbortController();
  let t = T0;
  const code = await admit({
    read: () => SHORT,
    now: () => t,
    clock: () => t,
    sleep: async () => {
      assert.equal(queueFiles(dir).length, 1, 'a waiting run holds a ticket');
      t += MIN;
      ac.abort('SIGTERM');
    },
    write: () => {},
    floors: F,
    signal: ac.signal,
    queue,
  });
  assert.equal(code, EXIT.interrupted);
  assert.deepEqual(queueFiles(dir), []);
  let n = 0;
  await assert.rejects(
    admit({
      read: () => {
        n += 1;
        if (n === 2) throw new Error('read failed');
        return SHORT;
      },
      now: () => T0,
      clock: () => T0,
      sleep: async () => assert.equal(queueFiles(dir).length, 1),
      write: () => {},
      floors: F,
      queue,
    }),
    /read failed/,
  );
  assert.deepEqual(queueFiles(dir), []);
});

test("a dead ticket is reaped by the next reader and the waiter behind it moves up; a stale ticket of the run's own holder is its own", async () => {
  const fakeNow = { t: T0 };
  const dir = path.join(tmpDir(), 'leases');
  const q = path.join(dir, 'queue');
  fs.mkdirSync(q, { recursive: true });
  fs.writeFileSync(path.join(q, ticketName(T0 - 1000, 0, 851)), ticketText(851, '/repo/ledger', 'x'));
  const r = await fakeRun([SHORT], {
    floors: F,
    waitS: 600,
    heartbeatS: 300,
    // the older run dies after 7 minutes
    queue: { dir, holder: 852, top: '/repo/shop', fs, alive: (pid) => pid === 852 || (pid === 851 && fakeNow.t < T0 + 7 * MIN) },
    now: () => fakeNow.t,
    clock: () => fakeNow.t,
    sleep: async (ms) => {
      fakeNow.t += ms;
    },
  });
  assert.equal(r.code, EXIT.refused);
  assert.deepEqual(r.notes, [
    'ADMISSION waiting memory 3.9 GB available < 4',
    'ADMISSION waiting memory 3.9 GB available < 4 - queued 2 of 2, 5 min',
    'ADMISSION waiting memory 3.9 GB available < 4 - queued 1 of 1, 10 min',
  ]);
  assert.deepEqual(queueFiles(dir), [], 'the dead ticket was reaped and the own one dropped');
  // An earlier admission of the same run left its ticket (stopped before its finally): it is this run's place.
  fs.writeFileSync(path.join(q, ticketName(T0 - 9000, 0, 852)), ticketText(852, '/repo/shop', 'x'));
  fs.writeFileSync(path.join(q, ticketName(T0 - 5000, 0, 853)), ticketText(853, '/repo/ledger', 'x'));
  const own = await fakeRun([OK], { floors: F, lease: (older) => (older === 0 ? { path: '/leases/slot-1' } : { held: `queued behind ${older}` }), queue: { dir, holder: 852, top: '/repo/shop', fs, alive: alivePids(852, 853) } });
  assert.equal(own.code, EXIT.admitted);
  assert.deepEqual(queueFiles(dir), [ticketName(T0 - 5000, 0, 853)]);
});

// ---- the heartbeat

test('heartbeat: the waiting line at 0, then one every heartbeatS on the monotonic clock, with the minutes; no ticket: no place', async () => {
  const r = await fakeRun([SHORT], { floors: F, waitS: 600, pollS: 30, heartbeatS: 300 });
  assert.equal(r.code, EXIT.refused);
  assert.deepEqual(r.notes, [
    'ADMISSION waiting memory 3.9 GB available < 4',
    'ADMISSION waiting memory 3.9 GB available < 4 - 5 min',
    'ADMISSION waiting memory 3.9 GB available < 4 - 10 min',
  ]);
  assert.ok(!r.lines.some((l) => l.startsWith('ADMISSION waiting')), 'a heartbeat on stdout would land in the record');
  const odd = await fakeRun([SHORT], { floors: F, waitS: 200, pollS: 45, heartbeatS: 60 });
  assert.deepEqual(odd.notes.slice(1), [
    'ADMISSION waiting memory 3.9 GB available < 4 - 1 min',
    'ADMISSION waiting memory 3.9 GB available < 4 - 2 min',
    'ADMISSION waiting memory 3.9 GB available < 4 - 3 min',
  ], 'a heartbeat lands on the first read at or past each mark');
});

// ---- a short disk starts the approved sweep

const DISK = { ...OK, disk: 4.9e9 };

test('disk short: the sweep is started once per wait episode (twice for two episodes an ok read separates); memory short never starts it', async () => {
  const calls = [];
  const sweep = () => {
    calls.push(1);
    return { started: '/leases/sweep-1.log' };
  };
  const held = { held: 'lease held by /repo/shop since 2026-01-15T09:30:00Z' };
  const two = await fakeRun([DISK, DISK, OK, DISK, DISK, OK], { floors: F, sweep, lease: ((n) => () => (++n === 1 ? held : { path: '/leases/slot-1' }))(0) });
  assert.equal(two.code, EXIT.admitted);
  assert.equal(calls.length, 2);
  assert.deepEqual(two.notes.filter((l) => l.startsWith('ADMISSION disk short')), [
    'ADMISSION disk short: started the approved sweep (/leases/sweep-1.log)',
    'ADMISSION disk short: started the approved sweep (/leases/sweep-1.log)',
  ]);
  assert.ok(!two.lines.some((l) => l.includes('sweep')), 'the sweep line is a note, never in the record');
  calls.length = 0;
  const one = await fakeRun([DISK, DISK, DISK, OK], { floors: F, sweep });
  assert.equal(calls.length, 1);
  assert.equal(one.code, EXIT.admitted);
  calls.length = 0;
  const mem = await fakeRun([SHORT, SHORT, OK], { floors: F, sweep });
  assert.equal(mem.code, EXIT.admitted);
  assert.equal(calls.length, 0);
  const missing = await fakeRun([DISK, OK, DISK, OK], { floors: F, sweep: () => ({ missing: true }), lease: ((n) => () => (++n === 1 ? held : { path: '/leases/slot-1' }))(0) });
  assert.deepEqual(missing.notes.filter((l) => l.startsWith('ADMISSION disk short')), [SWEEP_MISSING], 'the missing line is printed once');
  assert.equal(SWEEP_MISSING, 'ADMISSION disk short: no approved sweep installed (machine-sweep --approve <ids>)');
  const broken = await fakeRun([DISK, OK], { floors: F, sweep: () => { throw new Error('EACCES'); } });
  assert.equal(broken.code, EXIT.admitted);
  assert.deepEqual(broken.notes.slice(1), ['ADMISSION disk short: the approved sweep did not start (EACCES)']);
});
