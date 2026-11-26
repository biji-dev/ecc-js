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
// one write, then the exit code: the pipe drains before the process ends
const out = (code, ls) => {
  process.stdout.write(ls.join('\\n') + '\\n');
  process.exitCode = code;
};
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
} else if (mode === 'replay-ok') {
  out(0, ['REPLAY SKIP cells decide (old core has no decide)', 'REPLAY DIFF m2 gates old=a new=b INTENDED template-default', 'REPLAY SAME 7']);
} else if (mode === 'replay-skip') {
  out(0, ['REPLAY SKIP gates (scripts/run-gates.sh not found)', 'REPLAY SKIP cells (scripts/lib/review-gate-core.mjs not found)', 'REPLAY SAME 0']);
} else if (mode === 'replay-silent') {
  out(0, ['REPLAY RELEASE v12 manifest', 'REPLAY SAME 0']);
} else if (mode === 'replay-order') {
  out(1, [
    'REPLAY DIFF m1 gates old=a new=b INTENDED r1',
    'REPLAY DIFF m2 gates old=a new=c',
    'REPLAY SKIP cells decide (old core has no decide)',
    'REPLAY DIFF m3 cells old=x new=y',
    'REPLAY SAME 4',
  ]);
} else if (mode === 'replay-many') {
  const ls = [];
  for (let j = 1; j <= 3; j += 1) ls.push('REPLAY DIFF i' + j + ' gates old=a new=b INTENDED r');
  for (let i = 1; i <= 25; i += 1) ls.push('REPLAY DIFF m' + i + ' gates old=a new=b');
  ls.push('REPLAY SAME 2');
  out(1, ls);
} else if (mode === 'replay-nosame') {
  process.stderr.write('oops\\n');
  out(0, ['hello']);
} else if (mode === 'replay-release') {
  out(0, ['REPLAY DIFF m1 gates old=a new=b INTENDED template-default', 'REPLAY RELEASE v12 manifest', 'REPLAY SAME 3']);
} else if (mode === 'replay-release-diff') {
  out(1, ['REPLAY RELEASE v11 best-match', 'REPLAY DIFF m4 gates old=a new=b', 'REPLAY SAME 1']);
} else if (mode === 'replay-release-odd') {
  out(0, ['REPLAY RELEASE twelve', 'REPLAY SAME 2']);
} else if (mode === 'replay-release-flag') {
  out(0, ['REPLAY RELEASE v9 flag', 'REPLAY SAME 4']);
} else if (mode === 'replay-accepted') {
  out(0, [
    'REPLAY DIFF m1 gates old=a new=b ACCEPTED',
    'REPLAY DIFF m2 gates old=a new=b INTENDED template-default',
    'REPLAY RELEASE v12 accepted 0123456789ab',
    'REPLAY SAME 3',
  ]);
} else if (mode === 'replay-accepted-open') {
  out(1, ['REPLAY DIFF m1 gates old=a new=b ACCEPTED', 'REPLAY DIFF m2 gates old=a new=c', 'REPLAY SAME 2']);
} else if (mode === 'replay-accept-skip') {
  out(0, ['REPLAY DIFF m1 gates old=a new=b INTENDED r1', 'REPLAY SKIP accept (core differs from the accepted one)', 'REPLAY SAME 5']);
} else if (mode === 'replay-accept-reason') {
  out(0, ['REPLAY SKIP accept (unreadable)', 'REPLAY SKIP gates (scripts/run-gates.sh not found)', 'REPLAY SAME 0']);
} else if (mode === 'replay-accept-alone') {
  out(0, ['REPLAY SKIP accept (unreadable)', 'REPLAY SAME 0']);
} else if (mode === 'matrix-ok') {
  out(0, ['MATRIX 76/76']);
} else if (mode === 'matrix-diff') {
  out(1, ['MATRIX FAIL g1 want refuse no-verify got null', 'MATRIX 75/76']);
} else if (mode === 'tests-ok') {
  out(0, ['TESTTIME 900 a.test.js', 'TESTTIME 100 b.test.js', 'TESTTIME total 1000 2 files', 'TESTTIME skipped lint (not a run-counted call)']);
} else if (mode === 'tests-none') {
  out(1, ['TESTTIME no bound gates']);
} else if (mode === 'tests-skipped') {
  out(1, ['TESTTIME total 0 0 files', 'TESTTIME skipped unit (timed out after 600 s)', 'TESTTIME skipped e2e (no junit)']);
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
  const { childCheck, KILL_GRACE_MS, CHECKS, AFTER_CHECKS } = await import(pathToFileURL(RUN).href);
  // the REAL table entry (its summary) with the stand-in's args
  const fromTable = (table, name, mode, dir) => ({ ...table.find((c) => c.name === name), args: () => [mode, dir], timeoutMs: 30000 });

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

  await test('replay: OK SAME/INTENDED; SKIP with the first reason when nothing was compared; DIFF with the open diffs first', async () => {
    await withRuntime('replay', async ({ base, dir }) => {
      const replay = (mode) => childCheck(fromTable(CHECKS, 'replay', mode, dir), base);
      assert.deepStrictEqual(await replay('replay-ok'), {
        status: 'OK',
        lines: [
          'MIGRATE replay OK SAME 7 INTENDED 1 SKIP 1',
          'REPLAY SKIP cells decide (old core has no decide)',
          'REPLAY DIFF m2 gates old=a new=b INTENDED template-default',
        ],
      });
      assert.deepStrictEqual(await replay('replay-skip'), {
        status: 'SKIP',
        lines: [
          'MIGRATE replay SKIP gates (scripts/run-gates.sh not found)',
          'REPLAY SKIP cells (scripts/lib/review-gate-core.mjs not found)',
        ],
      });
      assert.deepStrictEqual(await replay('replay-order'), {
        status: 'DIFF',
        lines: [
          'MIGRATE replay DIFF SAME 4 INTENDED 1 DIFF 2',
          'REPLAY DIFF m2 gates old=a new=c',
          'REPLAY DIFF m3 cells old=x new=y',
          'REPLAY SKIP cells decide (old core has no decide)',
          'REPLAY DIFF m1 gates old=a new=b INTENDED r1',
        ],
      });
    });
  });

  await test('replay: at most 20 details, the open diffs first; no SAME line is a FAIL', async () => {
    await withRuntime('replay-many', async ({ base, dir }) => {
      const r = await childCheck(fromTable(CHECKS, 'replay', 'replay-many', dir), base);
      assert.strictEqual(r.status, 'DIFF', JSON.stringify(r));
      assert.strictEqual(r.lines[0], 'MIGRATE replay DIFF SAME 2 INTENDED 3 DIFF 25');
      assert.strictEqual(r.lines.length, 21, JSON.stringify(r));
      assert.deepStrictEqual(r.lines.slice(1), Array.from({ length: 20 }, (_, i) => `REPLAY DIFF m${i + 1} gates old=a new=b`));
      assert.deepStrictEqual(await childCheck(fromTable(CHECKS, 'replay', 'replay-nosame', dir), base), {
        status: 'FAIL',
        lines: ['no REPLAY SAME line (exit 0)', 'oops'],
      });
    });
  });

  await test('replay: SAME 0 with nothing intended and no SKIP line is a FAIL: it compared nothing and named no skip', async () => {
    await withRuntime('silent', async ({ base, dir }) => {
      assert.deepStrictEqual(await childCheck(fromTable(CHECKS, 'replay', 'replay-silent', dir), base), {
        status: 'FAIL',
        lines: ['compared nothing and named no skip'],
      });
    });
  });

  await test('replay: RELEASE when the per-release rule was used; a malformed RELEASE line is a detail', async () => {
    await withRuntime('release', async ({ base, dir }) => {
      const replay = (mode) => childCheck(fromTable(CHECKS, 'replay', mode, dir), base);
      assert.deepStrictEqual(await replay('replay-release'), {
        status: 'OK',
        lines: ['MIGRATE replay OK SAME 3 INTENDED 1 RELEASE v12 manifest', 'REPLAY DIFF m1 gates old=a new=b INTENDED template-default'],
      });
      assert.deepStrictEqual(await replay('replay-release-diff'), {
        status: 'DIFF',
        lines: ['MIGRATE replay DIFF SAME 1 INTENDED 0 DIFF 1 RELEASE v11 best-match', 'REPLAY DIFF m4 gates old=a new=b'],
      });
      assert.deepStrictEqual(await replay('replay-release-odd'), {
        status: 'OK',
        lines: ['MIGRATE replay OK SAME 2 INTENDED 0', 'REPLAY RELEASE twelve'],
      });
      // replay's --release <k> override: migrate never passes it, but the line reads the same
      assert.deepStrictEqual(await replay('replay-release-flag'), { status: 'OK', lines: ['MIGRATE replay OK SAME 4 INTENDED 0 RELEASE v9 flag'] });
    });
  });

  await test('replay --accept (DEC-60): the table entry passes the file after --old; childCheck hands acceptFile to args', async () => {
    const entry = CHECKS.find((c) => c.name === 'replay');
    assert.deepStrictEqual(entry.args('/snap/old'), ['replay', '--old', '/snap/old']);
    assert.deepStrictEqual(entry.args('/snap/old', { acceptFile: null }), ['replay', '--old', '/snap/old']);
    assert.deepStrictEqual(entry.args('/snap/old', { acceptFile: '/work/accept.json' }), ['replay', '--old', '/snap/old', '--accept', '/work/accept.json']);
    for (const c of [...CHECKS, ...AFTER_CHECKS].filter((x) => x.name !== 'replay')) {
      assert.deepStrictEqual(c.args('/snap/old', { acceptFile: '/work/accept.json' }), c.args('/snap/old'), c.name);
    }
    await withRuntime('accept-args', async ({ base, dir }) => {
      const seen = [];
      const c = { ...fromTable(CHECKS, 'replay', 'replay-ok', dir), args: (oldDir, opts) => { seen.push([oldDir, opts]); return ['replay-ok', dir]; } };
      await childCheck(c, { ...base, acceptFile: '/work/accept.json' });
      await childCheck(c, base);
      assert.deepStrictEqual(seen, [[base.oldDir, { acceptFile: '/work/accept.json' }], [base.oldDir, { acceptFile: null }]]);
    });
  });

  await test('replay --accept: ACCEPTED lines counted apart, RELEASE accepted in the tail, inForce and the accepted lines returned', async () => {
    await withRuntime('accepted', async ({ base, dir }) => {
      const withAccept = { ...base, acceptFile: '/work/accept.json' };
      const replay = (mode, b = withAccept) => childCheck(fromTable(CHECKS, 'replay', mode, dir), b);
      assert.deepStrictEqual(await replay('replay-accepted'), {
        status: 'OK',
        lines: [
          'MIGRATE replay OK SAME 3 INTENDED 1 ACCEPTED 1 RELEASE v12 accepted 0123456789ab',
          'REPLAY DIFF m1 gates old=a new=b ACCEPTED',
          'REPLAY DIFF m2 gates old=a new=b INTENDED template-default',
        ],
        accept: { given: true, inForce: true, why: 'replay named no reason', accepted: ['REPLAY DIFF m1 gates old=a new=b'] },
      });
      assert.deepStrictEqual(await replay('replay-accepted-open'), {
        status: 'DIFF',
        lines: [
          'MIGRATE replay DIFF SAME 2 INTENDED 0 DIFF 1 ACCEPTED 1',
          'REPLAY DIFF m2 gates old=a new=c',
          'REPLAY DIFF m1 gates old=a new=b ACCEPTED',
        ],
        accept: { given: true, inForce: true, why: 'replay named no reason', accepted: ['REPLAY DIFF m1 gates old=a new=b'] },
      });
    });
  });

  await test('replay --accept not in force: ACCEPTED 0, the SKIP accept line a detail never counted; without --accept no ACCEPTED word', async () => {
    await withRuntime('accept-skip', async ({ base, dir }) => {
      const withAccept = { ...base, acceptFile: '/work/accept.json' };
      const replay = (mode, b = withAccept) => childCheck(fromTable(CHECKS, 'replay', mode, dir), b);
      const details = ['REPLAY SKIP accept (core differs from the accepted one)', 'REPLAY DIFF m1 gates old=a new=b INTENDED r1'];
      assert.deepStrictEqual(await replay('replay-accept-skip'), {
        status: 'OK',
        lines: ['MIGRATE replay OK SAME 5 INTENDED 1 ACCEPTED 0', ...details],
        accept: { given: true, inForce: false, why: 'core differs from the accepted one', accepted: [] },
      });
      assert.deepStrictEqual(await replay('replay-accept-skip', base), { status: 'OK', lines: ['MIGRATE replay OK SAME 5 INTENDED 1', ...details] });
    });
  });

  await test('replay --accept: a SKIP summary names the other SKIP line; the SKIP accept line alone compared nothing', async () => {
    await withRuntime('accept-reason', async ({ base, dir }) => {
      const withAccept = { ...base, acceptFile: '/work/accept.json' };
      const replay = (mode, b = withAccept) => childCheck(fromTable(CHECKS, 'replay', mode, dir), b);
      // the reason of a SKIP summary is the first other SKIP line, never the accept one
      assert.deepStrictEqual(await replay('replay-accept-reason'), {
        status: 'SKIP',
        lines: ['MIGRATE replay SKIP gates (scripts/run-gates.sh not found)', 'REPLAY SKIP accept (unreadable)'],
        accept: { given: true, inForce: false, why: 'unreadable', accepted: [] },
      });
      // the only skip: compared nothing and named no skip, as without it
      const alone = await replay('replay-accept-alone');
      assert.deepStrictEqual([alone.status, alone.lines], ['FAIL', ['compared nothing and named no skip']], JSON.stringify(alone));
    });
  });

  await test('matrix and tests time: the same shape', async () => {
    await withRuntime('shape', async ({ base, dir }) => {
      const matrix = (mode) => childCheck(fromTable(CHECKS, 'matrix', mode, dir), base);
      const tests = (mode) => childCheck(fromTable(AFTER_CHECKS, 'tests', mode, dir), base);
      assert.deepStrictEqual(await matrix('matrix-ok'), { status: 'OK', lines: ['MIGRATE matrix OK 76/76'] });
      assert.deepStrictEqual(await matrix('matrix-diff'), {
        status: 'DIFF',
        lines: ['MIGRATE matrix DIFF 75/76', 'MATRIX FAIL g1 want refuse no-verify got null'],
      });
      assert.deepStrictEqual(await tests('tests-ok'), {
        status: 'OK',
        lines: [
          'MIGRATE tests OK FILES 2 MS 1000 SKIPPED 1',
          'TESTTIME skipped lint (not a run-counted call)',
          'TESTTIME 900 a.test.js',
          'TESTTIME 100 b.test.js',
        ],
      });
      assert.deepStrictEqual(await tests('tests-none'), { status: 'SKIP', lines: ['MIGRATE tests SKIP no bound gates'] });
      assert.deepStrictEqual(await tests('tests-skipped'), {
        status: 'SKIP',
        lines: ['MIGRATE tests SKIP unit (timed out after 600 s)', 'TESTTIME skipped e2e (no junit)'],
      });
    });
  });

  await test('onOutput: one call with the whole output, on a close and on a timeout', async () => {
    await withRuntime('output', async ({ base, dir }) => {
      const calls = [];
      await childCheck(fromTable(CHECKS, 'replay', 'replay-many', dir), { ...base, onOutput: (o) => calls.push(o) });
      assert.strictEqual(calls.length, 1, JSON.stringify(calls));
      const o = calls[0];
      assert.deepStrictEqual(Object.keys(o), ['status', 'code', 'signal', 'stopped', 'stdout', 'stderr']);
      assert.deepStrictEqual([o.status, o.code, o.stopped], ['DIFF', 1, null], JSON.stringify(o));
      assert.strictEqual(o.stdout.split('\n').filter(Boolean).length, 29, o.stdout);
    });
    await withRuntime('output-timeout', async ({ base, dir, pids }) => {
      const calls = [];
      await childCheck(check('stderr', dir, 1000), { ...base, onOutput: (o) => calls.push(o) });
      assert.strictEqual(calls.length, 1, JSON.stringify(calls));
      assert.strictEqual(calls[0].status, 'FAIL', JSON.stringify(calls[0]));
      assert.strictEqual(calls[0].stopped, 'timeout', JSON.stringify(calls[0]));
      assert.ok(calls[0].stderr.includes('cleaning up'), JSON.stringify(calls[0]));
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
