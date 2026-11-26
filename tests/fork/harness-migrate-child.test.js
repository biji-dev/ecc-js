/**
 * Tests for childCheck (skills/harness-bootstrap/runtime/migrate/run.mjs): one migrate apply check run as a
 * child of the runtime's CLI. The status mapping (OK, DIFF, SKIP, FAIL), the environment (HARNESS_HOME set,
 * every NODE_* dropped), and the limit: the child leads its own process group, which gets SIGTERM at the
 * timeout and SIGKILL KILL_GRACE_MS later, so neither a child that ignores TERM nor its own children outlive
 * the check. Each case runs a stand-in runtime/harness.mjs in a temp dir whose behaviour comes from its argv.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, '..', '..');
const RUN = path.join(ROOT, 'skills', 'harness-bootstrap', 'runtime', 'migrate', 'run.mjs');

const TMP = fs.realpathSync(os.tmpdir());
// A guard: anything that falls back to the process home lands in a temp dir, never the real one.
process.env.HOME = fs.realpathSync(fs.mkdtempSync(path.join(TMP, 'harness-migrate-child-guard-')));
delete process.env.HARNESS_HOME;
const made = [process.env.HOME];
process.on('exit', () => {
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    console.log(`  PASS ${name}`);
    passed += 1;
  } catch (error) {
    console.log(`  FAIL ${name}`);
    console.log(`    Error: ${error.message}`);
    failed += 1;
  }
}

// The stand-in CLI: argv is [mode, dir]; dir receives the pid record and the TERM marker.
const STAND_IN = `import { spawn } from 'node:child_process';
import { writeFileSync, writeSync } from 'node:fs';
import { join } from 'node:path';

const [mode, dir] = process.argv.slice(2);
const idle = () => setInterval(() => {}, 1000);
const marker = () => writeFileSync(join(dir, 'term'), 'term\\n');
function grandchild() {
  const g = spawn('sleep', ['60'], { stdio: 'ignore' });
  writeFileSync(join(dir, 'pids.json'), JSON.stringify({ child: process.pid, grandchild: g.pid }));
  return g;
}
function graceful(before) {
  const g = grandchild();
  process.on('SIGTERM', () => {
    try { process.kill(g.pid, 'SIGKILL'); } catch { /* gone */ }
    marker();
    before();
    process.exit(0);
  });
  idle();
}

if (mode === 'ok') {
  process.stdout.write('a\\nb\\n');
} else if (mode === 'diff') {
  process.stdout.write('out one\\n');
  process.stderr.write('err one\\n');
  process.exitCode = 1;
} else if (mode === 'notbuilt') {
  process.stderr.write('NOT BUILT x (S4)\\n');
  process.exitCode = 3;
} else if (mode === 'fail') {
  process.stderr.write('e1\\ne2\\n');
  process.exitCode = 2;
} else if (mode === 'env') {
  const node = Object.keys(process.env).filter((k) => k.startsWith('NODE_'));
  process.stdout.write(JSON.stringify({ home: process.env.HARNESS_HOME, node }) + '\\n');
} else if (mode === 'stubborn') {
  process.on('SIGTERM', marker);
  grandchild();
  idle();
} else if (mode === 'graceful') {
  graceful(() => {});
} else if (mode === 'stderr') {
  graceful(() => writeSync(2, 'cleaning up\\n'));
} else if (mode === 'orphan') {
  // a group member that ignores TERM and holds no pipe of the check
  const code = "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);";
  const g = spawn(process.execPath, ['-e', code], { stdio: 'ignore' });
  writeFileSync(join(dir, 'pids.json'), JSON.stringify({ child: process.pid, grandchild: g.pid }));
  process.on('SIGTERM', () => {
    marker();
    process.exit(0);
  });
  idle();
} else {
  process.stderr.write('unknown mode ' + mode + '\\n');
  process.exitCode = 9;
}
`;

const killQuiet = (pid, sig) => {
  try { process.kill(pid, sig); } catch { /* already gone */ }
};

/** A fake runtime dir per case; every pid its stand-in recorded is killed and the dir removed afterwards. */
async function withRuntime(tag, fn) {
  const rt = fs.realpathSync(fs.mkdtempSync(path.join(TMP, `harness-migrate-child-${tag}-`)));
  const dir = path.join(rt, 'work');
  const home = path.join(rt, 'harness-home');
  const top = path.join(rt, 'shop');
  fs.mkdirSync(path.join(rt, 'runtime'));
  fs.mkdirSync(dir);
  fs.mkdirSync(home);
  fs.mkdirSync(top);
  fs.writeFileSync(path.join(rt, 'runtime', 'harness.mjs'), STAND_IN);
  const pidsFile = path.join(dir, 'pids.json');
  try {
    await fn({ base: { runtimeDir: rt, home, top, oldDir: path.join(rt, 'old') }, dir, home, pids: () => JSON.parse(fs.readFileSync(pidsFile, 'utf8')) });
  } finally {
    if (fs.existsSync(pidsFile)) {
      const p = JSON.parse(fs.readFileSync(pidsFile, 'utf8'));
      killQuiet(-p.child, 'SIGKILL');
      killQuiet(p.child, 'SIGKILL');
      killQuiet(p.grandchild, 'SIGKILL');
    }
    fs.rmSync(rt, { recursive: true, force: true });
  }
}

const check = (mode, dir, timeoutMs = 30000) => ({ name: mode, args: () => [mode, dir], timeoutMs });
const esrch = { code: 'ESRCH' };

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code !== 'ESRCH';
  }
};

/**
 * No process of the group and neither recorded pid is left, within 1000 ms polled every 50 ms: a killed
 * process can stay a zombie for a moment until it is reaped.
 */
async function assertGone(p) {
  const until = Date.now() + 1000;
  while (Date.now() < until && [-p.child, p.child, p.grandchild].some(alive)) {
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.throws(() => process.kill(-p.child, 0), esrch, 'the process group survived');
  assert.throws(() => process.kill(p.child, 0), esrch, 'the child survived');
  assert.throws(() => process.kill(p.grandchild, 0), esrch, 'the grandchild survived');
}

async function main() {
  const { childCheck, KILL_GRACE_MS } = await import(pathToFileURL(RUN).href);

  console.log('\nharness migrate: childCheck');

  await test('ok: exit 0 -> OK with the stdout lines', async () => {
    await withRuntime('ok', async ({ base, dir }) => {
      assert.deepStrictEqual(await childCheck(check('ok', dir), base), { status: 'OK', lines: ['a', 'b'] });
    });
  });

  await test('diff, notbuilt, fail: exit 1 -> DIFF stdout first; exit 3 NOT BUILT -> SKIP; exit 2 -> FAIL last stderr line', async () => {
    await withRuntime('map', async ({ base, dir }) => {
      assert.deepStrictEqual(await childCheck(check('diff', dir), base), { status: 'DIFF', lines: ['out one', 'err one'] });
      assert.deepStrictEqual(await childCheck(check('notbuilt', dir), base), { status: 'SKIP', lines: ['not built in this runtime'] });
      assert.deepStrictEqual(await childCheck(check('fail', dir), base), { status: 'FAIL', lines: ['e2'] });
    });
  });

  await test('env: HARNESS_HOME is home, no NODE_* variable reaches the child', async () => {
    await withRuntime('env', async ({ base, dir, home }) => {
      const had = Object.prototype.hasOwnProperty.call(process.env, 'NODE_OPTIONS');
      const was = process.env.NODE_OPTIONS;
      process.env.NODE_OPTIONS = '--max-old-space-size=256';
      let r;
      try {
        r = await childCheck(check('env', dir), base);
      } finally {
        if (had) process.env.NODE_OPTIONS = was;
        else delete process.env.NODE_OPTIONS;
      }
      assert.strictEqual(r.status, 'OK', JSON.stringify(r));
      assert.deepStrictEqual(JSON.parse(r.lines[0]), { home, node: [] });
    });
  });

  await test('stubborn: TERM reaches the handler, KILL follows after the grace, no process of the group survives', async () => {
    await withRuntime('stubborn', async ({ base, dir, pids }) => {
      const start = Date.now();
      const r = await childCheck(check('stubborn', dir, 1000), base);
      const elapsed = Date.now() - start;
      assert.strictEqual(r.status, 'FAIL', JSON.stringify(r));
      assert.strictEqual(r.lines[0], 'timed out after 1 s', JSON.stringify(r));
      assert.ok(fs.existsSync(path.join(dir, 'term')), 'the TERM never reached the handler (no term marker)');
      await assertGone(pids());
      assert.ok(elapsed >= 1000 + KILL_GRACE_MS - 200, `elapsed ${elapsed} ms`);
      assert.ok(elapsed < 1000 + KILL_GRACE_MS + 4000, `elapsed ${elapsed} ms`);
    });
  });

  await test('graceful: the child exits on TERM; FAIL timed out, the marker, the group gone, no wait for the grace', async () => {
    await withRuntime('graceful', async ({ base, dir, pids }) => {
      const start = Date.now();
      const r = await childCheck(check('graceful', dir, 1000), base);
      const elapsed = Date.now() - start;
      assert.strictEqual(r.status, 'FAIL', JSON.stringify(r));
      assert.strictEqual(r.lines[0], 'timed out after 1 s', JSON.stringify(r));
      assert.ok(fs.existsSync(path.join(dir, 'term')), 'no term marker');
      await assertGone(pids());
      assert.ok(elapsed < 1000 + 2000, `elapsed ${elapsed} ms`);
    });
  });

  await test('stderr kept: the last stderr line follows the timed-out line', async () => {
    await withRuntime('stderr', async ({ base, dir, pids }) => {
      const r = await childCheck(check('stderr', dir, 1000), base);
      assert.deepStrictEqual(r, { status: 'FAIL', lines: ['timed out after 1 s', 'cleaning up'] });
      await assertGone(pids());
    });
  });

  await test('orphan: the child exits on TERM, a group member that ignores TERM and holds no pipe still gets the KILL', async () => {
    await withRuntime('orphan', async ({ base, dir, pids }) => {
      const start = Date.now();
      const r = await childCheck(check('orphan', dir, 1000), base);
      const elapsed = Date.now() - start;
      assert.strictEqual(r.status, 'FAIL', JSON.stringify(r));
      assert.strictEqual(r.lines[0], 'timed out after 1 s', JSON.stringify(r));
      assert.ok(fs.existsSync(path.join(dir, 'term')), 'no term marker');
      assert.ok(elapsed >= 1000 + KILL_GRACE_MS - 200, `elapsed ${elapsed} ms: settled before the KILL`);
      assert.ok(elapsed < 1000 + KILL_GRACE_MS + 4000, `elapsed ${elapsed} ms`);
      await assertGone(pids());
    });
  });

  console.log(`\nPassed: ${passed}`);
  console.log(`Failed: ${failed}`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((error) => {
  console.log(`  FAIL harness migrate child: ${error && error.stack}`);
  console.log(`\nPassed: ${passed}`);
  console.log(`Failed: ${failed + 1}`);
  process.exit(1);
});
