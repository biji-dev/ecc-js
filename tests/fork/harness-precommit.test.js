/**
 * Tests for the harness v14 precommit runner (skills/harness-bootstrap/runtime/testing/precommit.mjs,
 * contract SK4, biji-dev/ecc-js): the silent no-ops, the staged file and its count, exit codes and
 * signals, the full-suite refusals, the timeout that kills the whole process group, and both shapes
 * of `bindings`. Every case runs on temp dirs; the real `bash` runs unless a case needs the seam.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { spawn, spawnSync } = require('child_process');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, '..', '..');
const SKILL = path.join(ROOT, 'skills', 'harness-bootstrap');
const PRECOMMIT = path.join(SKILL, 'runtime', 'testing', 'precommit.mjs');
const LOADER = path.join(SKILL, 'templates', 'scripts', 'lib', 'bindings.mjs');
const url = (file) => pathToFileURL(file).href;

const REFUSED = (cmd) => `precommit: refused "${cmd}": a full suite never runs in a git hook; bind lint, typecheck or scoped tests on $HARNESS_STAGED\n`;

let passed = 0;
let failed = 0;

async function test(name, fn) {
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

const created = [];
function tmp(prefix) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  created.push(dir);
  return dir;
}

/** Run fn with process.stderr.write captured; returns { value, err }. */
async function captured(fn) {
  const original = process.stderr.write;
  let err = '';
  process.stderr.write = (chunk, ...rest) => {
    err += String(chunk);
    const cb = rest.find((r) => typeof r === 'function');
    if (cb) cb();
    return true;
  };
  try {
    const value = await fn();
    return { value, err };
  } finally {
    process.stderr.write = original;
  }
}

/** A spawn double: records each call and exits with `code` on the next tick. */
function fakeSpawn(code = 0) {
  const calls = [];
  const spawnImpl = (file, args, opts) => {
    calls.push({ file, args, opts });
    const child = new EventEmitter();
    child.pid = undefined;
    child.kill = () => true;
    setImmediate(() => child.emit('exit', code, null));
    return child;
  };
  return { spawnImpl, calls };
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Run `node <args>` in a process group of its own; the group is killed on a timeout and when done. */
async function runGroup(args, { cwd, env, timeoutMs }) {
  const child = spawn(process.execPath, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  let out = '';
  let err = '';
  child.stdout.on('data', (b) => (out += b));
  child.stderr.on('data', (b) => (err += b));
  const killGroup = () => {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      // the group is gone
    }
  };
  const timer = setTimeout(killGroup, timeoutMs);
  try {
    const status = await new Promise((resolve) => child.on('close', (code) => resolve(code)));
    return { status, out, err };
  } finally {
    clearTimeout(timer);
    killGroup();
  }
}

async function main() {
  const { runPrecommit } = await import(url(PRECOMMIT));
  const { loadBindings } = await import(url(LOADER));
  const listeners = () => [process.listenerCount('SIGINT'), process.listenerCount('SIGTERM')];
  const before = listeners();

  const data = (cmd, extra = {}) => ({ schema: 1, project: 'shop', precommit: { cmd, timeoutSec: 30 }, ...extra });

  console.log('\nharness precommit: the silent no-ops');

  await test('no bindings, no precommit, an empty cmd, or nothing staged: 0 and nothing printed', async () => {
    const top = tmp('precommit-shop-');
    const marker = path.join(top, 'ran');
    const run = `touch ${JSON.stringify(marker)}`;
    const cases = [
      { bindings: null, staged: ['a.js'] },
      { bindings: undefined, staged: ['a.js'] },
      { bindings: { schema: 1, project: 'shop' }, staged: ['a.js'] },
      { bindings: { top, data: null, source: 'none', errors: [] }, staged: ['a.js'] },
      { bindings: data(''), staged: ['a.js'] },
      { bindings: data('   '), staged: ['a.js'] },
      { bindings: data(run), staged: [] },
      { bindings: data(run), staged: undefined },
      { bindings: data('npm test'), staged: [] },
    ];
    for (const [i, c] of cases.entries()) {
      const { value, err } = await captured(() => runPrecommit({ top, ...c }));
      assert.strictEqual(value, 0, `case ${i}`);
      assert.strictEqual(err, '', `case ${i}: ${err}`);
    }
    assert.ok(!fs.existsSync(marker), 'a no-op ran the command');
  });

  console.log('\nharness precommit: the staged file');

  await test('HARNESS_STAGED holds one path per line (a path with a newline dropped), its count, cwd top; the file and its dir are gone after', async () => {
    const top = tmp('precommit-shop-');
    const out = tmp('precommit-out-');
    const o = (n) => JSON.stringify(path.join(out, n));
    const cmd = [
      `printf '%s' "$HARNESS_STAGED_COUNT" > ${o('count')}`,
      `cat "$HARNESS_STAGED" > ${o('paths')}`,
      `printf '%s' "$HARNESS_STAGED" > ${o('where')}`,
      `ls -l "$HARNESS_STAGED" > ${o('ls')}`,
      `pwd -P > ${o('pwd')}`,
    ].join('; ');
    const staged = ['src/a.js', 'docs/b c.md', 'bad\nname', "it's.txt"];
    const { value, err } = await captured(() => runPrecommit({ top, bindings: data(cmd), staged }));
    assert.strictEqual(value, 0, err);
    assert.strictEqual(err, '');
    const read = (n) => fs.readFileSync(path.join(out, n), 'utf8');
    assert.strictEqual(read('count'), '3');
    assert.strictEqual(read('paths'), "src/a.js\ndocs/b c.md\nit's.txt\n");
    assert.ok(read('ls').startsWith('-rw-------'), `mode: ${read('ls')}`);
    assert.strictEqual(read('pwd').trim(), top);
    const where = read('where');
    assert.ok(where.startsWith(fs.realpathSync(os.tmpdir())) || where.startsWith(os.tmpdir()), where);
    assert.ok(!fs.existsSync(where), 'the staged file is still there');
    assert.ok(!fs.existsSync(path.dirname(where)), 'its directory is still there');
  });

  await test('bash -c gets the cmd as one argument, detached, stdio inherited, env has the staged pair', async () => {
    const top = tmp('precommit-shop-');
    const fake = fakeSpawn(0);
    const cmd = 'eslint $(cat "$HARNESS_STAGED") && echo "a; b"';
    const { value } = await captured(() => runPrecommit({ top, bindings: data(`  ${cmd}  `), staged: ['a.js'], spawnImpl: fake.spawnImpl, now: () => 42 }));
    assert.strictEqual(value, 0);
    assert.strictEqual(fake.calls.length, 1);
    const [{ file, args, opts }] = fake.calls;
    assert.deepStrictEqual([file, args], ['bash', ['-c', cmd]]);
    assert.deepStrictEqual([opts.cwd, opts.stdio, opts.detached], [top, 'inherit', true]);
    assert.strictEqual(opts.env.HARNESS_STAGED_COUNT, '1');
    assert.strictEqual(path.basename(opts.env.HARNESS_STAGED), 'staged-42');
    assert.strictEqual(opts.env.PATH, process.env.PATH);
  });

  console.log('\nharness precommit: exit codes');

  await test('the exit code passes through (exit 3 -> 3, exit 0 -> 0); a signal-killed child is 1', async () => {
    const top = tmp('precommit-shop-');
    assert.strictEqual((await captured(() => runPrecommit({ top, bindings: data('exit 3'), staged: ['a.js'] }))).value, 3);
    assert.strictEqual((await captured(() => runPrecommit({ top, bindings: data('true'), staged: ['a.js'] }))).value, 0);
    const sig = await captured(() => runPrecommit({ top, bindings: data('kill -9 $$'), staged: ['a.js'] }));
    assert.strictEqual(sig.value, 1);
    assert.strictEqual(sig.err, '');
  });

  await test('a child that cannot start is 1 with one precommit: line', async () => {
    const top = tmp('precommit-shop-');
    const spawnImpl = () => {
      const child = new EventEmitter();
      child.kill = () => true;
      setImmediate(() => child.emit('error', new Error('spawn bash ENOENT')));
      return child;
    };
    const r = await captured(() => runPrecommit({ top, bindings: data('true'), staged: ['a.js'], spawnImpl }));
    assert.deepStrictEqual([r.value, r.err], [1, 'precommit: spawn bash ENOENT\n']);
  });

  console.log('\nharness precommit: a full suite never runs in a hook');

  await test('refused with the exact line and 0: a full gate, a paths gate, run-gates.sh, harness gates, npm test, pnpm run test', async () => {
    const top = tmp('precommit-shop-');
    const gates = [
      { name: 'test', mode: 'full', cmd: 'node tests/run-all.js' },
      { name: 'unit', mode: 'paths', cmd: 'node --test src ' },
      { name: 'lint', mode: 'always', cmd: 'npm run lint' },
    ];
    const refused = ['node tests/run-all.js', 'node --test src', 'bash scripts/run-gates.sh', 'harness gates', 'npm test', 'pnpm run test',
      'bash ./scripts/run-gates.sh --list', 'npm run lint && harness gates', 'yarn test', 'bun test '];
    for (const cmd of refused) {
      const fake = fakeSpawn(5);
      const r = await captured(() => runPrecommit({ top, bindings: data(cmd, { gates }), staged: ['a.js'], spawnImpl: fake.spawnImpl }));
      assert.strictEqual(r.value, 0, cmd);
      assert.strictEqual(r.err, REFUSED(cmd.trim()), cmd);
      assert.strictEqual(fake.calls.length, 0, `${cmd} ran`);
    }
  });

  await test('not refused (they run): harness gates --since main, run-gates.sh --since HEAD~1, npm run lint, an always gate\'s cmd', async () => {
    const top = tmp('precommit-shop-');
    const gates = [{ name: 'lint', mode: 'always', cmd: 'node scripts/lint-staged.js' }, { name: 'test', mode: 'full', cmd: 'npm test' }];
    for (const cmd of ['harness gates --since main', 'bash scripts/run-gates.sh --since HEAD~1', 'npm run lint', 'node scripts/lint-staged.js', 'npm test -- src/a.test.js']) {
      const fake = fakeSpawn(4);
      const r = await captured(() => runPrecommit({ top, bindings: data(cmd, { gates }), staged: ['a.js'], spawnImpl: fake.spawnImpl }));
      assert.strictEqual(r.err, '', `${cmd}: ${r.err}`);
      assert.strictEqual(fake.calls.length, 1, `${cmd} did not run`);
      assert.deepStrictEqual(fake.calls[0].args, ['-c', cmd]);
      assert.strictEqual(r.value, 4, cmd);
    }
  });

  await test('a process the cmd leaves in its group is stopped when it exits: 0 at once, and within 2 s the leftover is gone', async () => {
    const top = tmp('precommit-shop-');
    const pidFile = path.join(tmp('precommit-out-'), 'pid');
    const cmd = `sleep 30 & echo $! > ${JSON.stringify(pidFile)}; exit 0`;
    let pid = null;
    try {
      const started = Date.now();
      const r = await captured(() => runPrecommit({ top, bindings: data(cmd), staged: ['a.js'] }));
      assert.deepStrictEqual([r.value, r.err], [0, '']);
      assert.ok(Date.now() - started < 3000, 'the result waited for the leftover');
      pid = Number(fs.readFileSync(pidFile, 'utf8').trim());
      assert.ok(pid > 0, `pid: ${pid}`);
      const until = Date.now() + 2000;
      while (alive(pid) && Date.now() < until) await new Promise((res) => setTimeout(res, 50));
      assert.throws(() => process.kill(pid, 0), `pid ${pid} is still alive`);
    } finally {
      if (pid) {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          // gone
        }
      }
    }
  });

  await test('a leftover that ignores SIGTERM: the process waits for its SIGKILL (under 8 s), the result is still 0, and the leftover is gone once it exits', async () => {
    const dir = tmp('precommit-ledger-');
    const pidFile = path.join(dir, 'pid');
    // the leftover lets go of the driver's stdout, so the driver's output closes when the driver exits
    const cmd = `(trap '' TERM; exec sleep 60 </dev/null >/dev/null 2>&1) & echo $! > ${JSON.stringify(pidFile)}; exit 0`;
    const driver = [
      `import { runPrecommit } from ${JSON.stringify(url(PRECOMMIT))};`,
      `const code = await runPrecommit({ top: ${JSON.stringify(dir)}, bindings: { precommit: { cmd: ${JSON.stringify(cmd)}, timeoutSec: 30 } }, staged: ['a.js'] });`,
      "process.stdout.write('code ' + code);",
    ].join('\n');
    let pid = 0;
    try {
      const started = Date.now();
      const r = await runGroup(['--input-type=module', '-e', driver], { cwd: dir, env: { PATH: process.env.PATH, HOME: dir, HARNESS_HOME: path.join(dir, 'harness-home') }, timeoutMs: 30000 });
      const ms = Date.now() - started;
      assert.deepStrictEqual([r.status, r.out], [0, 'code 0'], r.err);
      pid = Number(fs.readFileSync(pidFile, 'utf8').trim());
      assert.ok(pid > 0, `pid: ${pid}`);
      // a killed orphan is reaped by init; give it a moment before calling it alive
      const until = Date.now() + 1000;
      while (alive(pid) && Date.now() < until) await new Promise((res) => setTimeout(res, 50));
      assert.ok(!alive(pid), `pid ${pid} (it ignores SIGTERM) outlived the process`);
      assert.ok(ms < 5000 + 3000, `took ${ms} ms`);
    } finally {
      if (pid) {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          // gone
        }
      }
    }
  });

  console.log('\nharness precommit: the timeout');

  await test('timeoutSec 1 with a grandchild: 1 within 8 s, the timed-out line, and the whole group is gone', async () => {
    const top = tmp('precommit-shop-');
    const out = tmp('precommit-out-');
    const pidFile = path.join(out, 'pids');
    const cmd = `sleep 30 & echo $! > ${JSON.stringify(pidFile)}; echo $$ >> ${JSON.stringify(pidFile)}; sleep 30; wait`;
    const bindings = { schema: 1, project: 'ledger', precommit: { cmd, timeoutSec: 1 } };
    let pids = [];
    try {
      const started = Date.now();
      const r = await captured(() => runPrecommit({ top, bindings, staged: ['a.js'] }));
      const secs = (Date.now() - started) / 1000;
      pids = fs.readFileSync(pidFile, 'utf8').trim().split('\n').map(Number);
      assert.strictEqual(r.value, 1);
      assert.strictEqual(r.err, `precommit: timed out after 1s: ${cmd}\n`);
      assert.ok(secs < 8, `took ${secs}s`);
      assert.strictEqual(pids.length, 2, `pids: ${pids}`);
      // a killed grandchild is reaped by init; give it a moment before calling it alive
      const until = Date.now() + 2000;
      while (pids.some(alive) && Date.now() < until) await new Promise((res) => setTimeout(res, 50));
      for (const pid of pids) assert.throws(() => process.kill(pid, 0), `pid ${pid} is still alive`);
    } finally {
      for (const pid of pids) {
        try {
          process.kill(-pid, 'SIGKILL');
        } catch {
          // gone
        }
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          // gone
        }
      }
    }
  });

  await test('the signal handlers are removed after each run, and a finished run keeps no timer alive', async () => {
    assert.deepStrictEqual(listeners(), before);
    const top = tmp('precommit-shop-');
    const body = `import { runPrecommit } from ${JSON.stringify(url(PRECOMMIT))};
      const code = await runPrecommit({ top: ${JSON.stringify(top)}, bindings: { precommit: { cmd: 'exit 6', timeoutSec: 600 } }, staged: ['a.js'] });
      process.stdout.write(String(code));`;
    const started = Date.now();
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', body], { cwd: top, encoding: 'utf8', timeout: 20000 });
    assert.strictEqual(r.status, 0, r.stderr);
    assert.strictEqual(r.stdout, '6');
    assert.ok(Date.now() - started < 15000, 'the driver stayed alive on a timer');
  });

  console.log('\nharness precommit: both shapes of bindings');

  await test('loadBindings() result and its bare data behave the same (run, refuse, no-op)', async () => {
    const top = tmp('precommit-shop-');
    const out = tmp('precommit-out-');
    const variants = [
      { cmd: `printf '%s' "$HARNESS_STAGED_COUNT" > ${JSON.stringify(path.join(out, 'n'))}; exit 2`, expect: { value: 2, err: '' } },
      { cmd: 'npm test', expect: { value: 0, err: REFUSED('npm test') } },
      { cmd: '', expect: { value: 0, err: '' } },
    ];
    for (const v of variants) {
      const file = path.join(tmp('precommit-bindings-'), 'harness.json');
      fs.writeFileSync(file, `${JSON.stringify({ schema: 1, project: 'ledger', precommit: { cmd: v.cmd, timeoutSec: 30 } }, null, 2)}\n`);
      const loaded = loadBindings({ cwd: top, file });
      assert.deepStrictEqual(loaded.errors, [], loaded.errors.join('\n'));
      for (const bindings of [loaded, loaded.data]) {
        const r = await captured(() => runPrecommit({ top, bindings, staged: ['a.js', 'b.js'] }));
        assert.deepStrictEqual({ value: r.value, err: r.err }, v.expect, `${v.cmd} (${bindings === loaded ? 'result' : 'data'})`);
      }
    }
    assert.strictEqual(fs.readFileSync(path.join(out, 'n'), 'utf8'), '2');
  });

  for (const dir of created) fs.rmSync(dir, { recursive: true, force: true });

  console.log(`\nPassed: ${passed}`);
  console.log(`Failed: ${failed}`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((error) => {
  console.log(`  ✗ the suite crashed: ${error && error.stack ? error.stack : error}`);
  process.exit(1);
});
