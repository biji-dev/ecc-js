/**
 * Tests for the harness-bootstrap admission CLI's host queue and disk sweep
 * (skills/harness-bootstrap/templates/scripts/lib/admission.mjs, SK5): real processes in a temp HOME with a
 * temp HARNESS_LEASE_DIR and a fake reading (--reading), and a mutant of the core that admits a younger
 * ticket first, which the shipped suite must catch. Every child runs in a process group of its own and the
 * group is killed when its test ends.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const LIB = path.join(ROOT, 'skills', 'harness-bootstrap', 'templates', 'scripts', 'lib');
const CLI = path.join(LIB, 'admission.mjs');
const OK = { mem: 9e9, disk: 20e9, load: 5, cpus: 10 };
const DISK = { ...OK, disk: 4.9e9 };

let passed = 0;
let failed = 0;
const tests = [];
const test = (name, fn) => tests.push({ name, fn });

const cleanup = [];
function tmp(prefix) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  cleanup.push(dir);
  return dir;
}

/** A temp HOME with its HARNESS_HOME and lease dir; no bindings file is read, no GIT_* variable leaks in. */
function hermetic(extra = {}) {
  const home = tmp('admission-home-');
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key];
  Object.assign(env, { HOME: home, HARNESS_HOME: path.join(home, 'harness-home'), HARNESS_LEASE_DIR: path.join(home, 'leases'), HARNESS_BINDINGS: 'off' }, extra);
  return { home, leases: env.HARNESS_LEASE_DIR, env };
}

function readingFile(readings) {
  const file = path.join(tmp('admission-reading-'), 'reading.json');
  fs.writeFileSync(file, JSON.stringify(readings));
  return file;
}

const children = new Set();
/** Kills a child's process group (it was started detached), then the child itself; already gone is fine. */
function killGroup(child) {
  for (const target of [-child.pid, child.pid]) {
    try {
      process.kill(target, 'SIGKILL');
    } catch {
      // gone
    }
  }
  children.delete(child);
}

/** Starts a process in a group of its own: { child, out(), err(), exited } (exited resolves to { code, signal }). */
function start(cmd, args, env, opts = {}) {
  const child = spawn(cmd, args, { env, cwd: opts.cwd ?? os.tmpdir(), detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  children.add(child);
  let out = '';
  let err = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (err += d));
  const exited = new Promise((resolve) => child.on('close', (code, signal) => resolve({ code, signal })));
  return { child, out: () => out, err: () => err, exited };
}

/** A live holder pid: a sleep in its own group. */
function holder() {
  const child = spawn('sleep', ['120'], { detached: true, stdio: 'ignore' });
  children.add(child);
  return child;
}

const cli = (args, env) => start(process.execPath, [CLI, ...args], env);

async function until(pred, ms, what) {
  const end = Date.now() + ms;
  while (!pred()) {
    assert.ok(Date.now() < end, `timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

async function within(p, ms, what) {
  let timer;
  const r = await Promise.race([p, new Promise((resolve) => (timer = setTimeout(() => resolve('timeout'), ms)))]);
  clearTimeout(timer);
  assert.notStrictEqual(r, 'timeout', `timed out waiting for ${what}`);
  return r;
}

/** Runs a command to its end in a group of its own, killed at the timeout: { status, out }. */
async function run(cmd, args, env, ms) {
  const p = start(cmd, args, env);
  try {
    const r = await within(p.exited, ms, `${path.basename(args[args.length - 1])} to finish`);
    return { status: r.code, out: p.out() + p.err() };
  } finally {
    killGroup(p.child);
  }
}

const queueFiles = (leases) => (fs.existsSync(path.join(leases, 'queue')) ? fs.readdirSync(path.join(leases, 'queue')).sort() : []);

console.log('\nharness-bootstrap admission: the host queue and the disk sweep');

test('two CLIs on one slot: the second queues, beats, and is admitted once the first lease file is removed', async () => {
  const { leases, env } = hermetic({ HARNESS_ADMISSION_HEARTBEAT_S: '1' });
  const reading = readingFile([OK]);
  const h1 = holder();
  const h2 = holder();
  let second = null;
  try {
    const first = cli(['--reading', reading, '--lease-slots', '1', '--holder', String(h1.pid), '--top', '/repo/shop', '--poll', '0.2'], env);
    try {
      const r = await within(first.exited, 15_000, 'the first admission');
      assert.deepStrictEqual(r, { code: 0, signal: null }, first.out() + first.err());
    } finally {
      killGroup(first.child);
    }
    const slot = path.join(leases, 'slot-1');
    assert.match(first.out(), new RegExp(`^LEASE ${slot.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'm'));
    assert.deepStrictEqual(queueFiles(leases), [], 'a run that never waited took a ticket');
    second = cli(['--reading', reading, '--lease-slots', '1', '--holder', String(h2.pid), '--top', '/repo/ledger', '--poll', '0.2'], env);
    await until(() => /^ADMISSION waiting lease held by \/repo\/shop since \S+ - queued 1 of 1, 0 min$/m.test(second.err()), 15_000, `the heartbeat:\n${second.err()}`);
    assert.match(second.err(), /^ADMISSION waiting lease held by \/repo\/shop since \S+$/m, 'the first waiting line');
    assert.strictEqual(second.out(), '', 'nothing on stdout while it waits');
    const tickets = queueFiles(leases);
    assert.strictEqual(tickets.length, 1, tickets.join(' '));
    assert.match(tickets[0], new RegExp(`^\\d{13}-\\d{6}-${h2.pid}$`));
    const line = JSON.parse(fs.readFileSync(path.join(leases, 'queue', tickets[0]), 'utf8'));
    assert.strictEqual(line.pid, h2.pid);
    assert.strictEqual(line.top, '/repo/ledger');
    assert.strictEqual(fs.statSync(path.join(leases, 'queue', tickets[0])).mode & 0o777, 0o600);
    fs.unlinkSync(slot);
    const r = await within(second.exited, 15_000, 'the second admission');
    assert.deepStrictEqual(r, { code: 0, signal: null }, second.out() + second.err());
    const lines = second.out().trim().split('\n');
    assert.match(lines[0], /^MACHINE WAIT \S+ → \S+ lease held by \/repo\/shop since \S+$/);
    assert.strictEqual(lines[1], `LEASE ${slot}`);
    assert.match(lines[2], /^ADMISSION admitted — /);
    assert.strictEqual(JSON.parse(fs.readFileSync(slot, 'utf8')).pid, h2.pid);
    assert.deepStrictEqual(queueFiles(leases), [], 'the admitted run dropped its ticket');
  } finally {
    if (second) killGroup(second.child);
    killGroup(h1);
    killGroup(h2);
  }
});

test('a disk-short reading starts the approved sweep once, detached, its output in the named log', async () => {
  const { home, leases, env } = hermetic();
  const stubDir = path.join(home, '.agents', 'harness', 'machine-sweep');
  fs.mkdirSync(stubDir, { recursive: true });
  const marker = path.join(home, 'sweep-marker');
  fs.writeFileSync(
    path.join(stubDir, 'machine-sweep.mjs'),
    "import fs from 'node:fs';\nimport os from 'node:os';\nimport path from 'node:path';\n" +
      "fs.appendFileSync(path.join(os.homedir(), 'sweep-marker'), `${process.argv.slice(2).join(' ')}\\n`);\n" +
      "console.log('stub sweep ran');\n",
  );
  const c = cli(['--reading', readingFile([DISK, DISK, DISK, OK]), '--poll', '0.1'], env);
  try {
    const r = await within(c.exited, 15_000, 'the admission');
    assert.deepStrictEqual(r, { code: 0, signal: null }, c.out() + c.err());
    const log = path.join(leases, `sweep-${c.child.pid}.log`);
    const started = c.err().split('\n').filter((l) => l.startsWith('ADMISSION disk short'));
    assert.deepStrictEqual(started, [`ADMISSION disk short: started the approved sweep (${log})`]);
    assert.ok(!c.out().includes('sweep'), 'the sweep line is on stderr, never in the record');
    await until(() => fs.existsSync(marker) && fs.readFileSync(log, 'utf8').includes('stub sweep ran'), 10_000, 'the stub sweep to run');
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.strictEqual(fs.readFileSync(marker, 'utf8'), '--apply-approved\n', 'the sweep ran once, with --apply-approved');
    assert.strictEqual(fs.statSync(log).mode & 0o777, 0o600);
  } finally {
    killGroup(c.child);
  }
});

test('a disk-short reading with no approved sweep installed says so once', async () => {
  const { leases, env } = hermetic();
  const c = cli(['--reading', readingFile([DISK, DISK, OK]), '--poll', '0.1'], env);
  try {
    const r = await within(c.exited, 15_000, 'the admission');
    assert.deepStrictEqual(r, { code: 0, signal: null }, c.out() + c.err());
    assert.deepStrictEqual(
      c.err().split('\n').filter((l) => l.startsWith('ADMISSION disk short')),
      ['ADMISSION disk short: no approved sweep installed (machine-sweep --approve <ids>)'],
    );
    assert.ok(!fs.existsSync(path.join(leases, `sweep-${c.child.pid}.log`)), 'a log for a sweep that never started');
  } finally {
    killGroup(c.child);
  }
});

/** A copy of the template lib with one mutation, the FIFO test of its suite run over it: { status, out }. */
async function fifoSuite(mutate) {
  const copy = tmp('admission-mutant-');
  fs.cpSync(LIB, path.join(copy, 'lib'), { recursive: true });
  if (mutate) {
    const file = path.join(copy, 'lib', 'admission-core.mjs');
    const before = fs.readFileSync(file, 'utf8');
    const after = before.replace(mutate[0], mutate[1]);
    assert.notStrictEqual(after, before, 'the mutation did not apply');
    fs.writeFileSync(file, after);
  }
  const { env } = hermetic();
  delete env.ECC_HOOKS_ENABLED;
  return run(process.execPath, ['--test', '--test-reporter=tap', '--test-name-pattern=^FIFO', path.join(copy, 'lib', 'admission-core.test.mjs')], env, 120_000);
}
const tap = (out, key) => {
  const m = out.match(new RegExp(`^# ${key} (\\d+)$`, 'm'));
  assert.ok(m, `no "# ${key}" line:\n${out.slice(-800)}`);
  return Number(m[1]);
};

test('mutant: a younger ticket admitted first (no ticket counted ahead of it) fails the FIFO test', async () => {
  const control = await fifoSuite(null);
  assert.strictEqual(control.status, 0, control.out.slice(-1500));
  assert.ok(tap(control.out, 'pass') >= 1, 'the FIFO pattern matched no test');
  assert.strictEqual(tap(control.out, 'fail'), 0);
  const mutant = await fifoSuite(['return { k: i + 1, n, older: i };', 'return { k: i + 1, n, older: 0 };']);
  assert.notStrictEqual(mutant.status, 0, 'the mutant suite still passed');
  assert.ok(tap(mutant.out, 'fail') >= 1, mutant.out.slice(-800));
});

(async () => {
  for (const { name, fn } of tests) {
    try {
      await fn();
      console.log(`  ✓ ${name}`);
      passed += 1;
    } catch (error) {
      console.log(`  ✗ ${name}`);
      console.log(`    Error: ${error.message}`);
      failed += 1;
    }
  }
  for (const child of [...children]) killGroup(child);
  for (const dir of cleanup) fs.rmSync(dir, { recursive: true, force: true });
  console.log(`\nPassed: ${passed}`);
  console.log(`Failed: ${failed}`);
  process.exit(failed > 0 ? 1 : 0);
})();
