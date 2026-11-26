/**
 * Tests for `harness tests time` (skills/harness-bootstrap/runtime/testing/time.mjs and
 * runtime/commands/tests.mjs, contract SK8, biji-dev/ecc-js): the JUnit scanner over each runner's
 * report (fixtures: node and bun as captured live, vitest, pytest xunit1 and playwright as their
 * reporters write them), a gate's command read as one run-counted call, the JUnit flags per kind, the
 * runner seams, and live runs of node's own runner through the CLI in a temp repository. Every child
 * runs in a process group of its own and is killed with it when done or on a timeout.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { spawn } = require('child_process');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, '..', '..');
const SKILL = path.join(ROOT, 'skills', 'harness-bootstrap');
const HARNESS = path.join(SKILL, 'runtime', 'harness.mjs');
const TIME = path.join(SKILL, 'runtime', 'testing', 'time.mjs');
const CORE = path.join(SKILL, 'templates', 'scripts', 'lib', 'run-counted-core.mjs');
const url = (file) => pathToFileURL(file).href;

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

const HOME = tmp('tests-time-home-');
const ENV = {
  HOME,
  HARNESS_HOME: path.join(HOME, 'harness-home'),
  HARNESS_LEASE_DIR: path.join(HOME, 'leases'),
  PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`,
  GIT_CONFIG_GLOBAL: os.devNull,
  GIT_CONFIG_NOSYSTEM: '1',
};

/** Run `node <args>` in a process group of its own; the group is killed on a timeout and when done. */
async function runGroup(args, { cwd, env = ENV, timeoutMs = 60000 } = {}) {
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

/** The nearest .agents/harness.json up from `dir` (a temp repository's), else 'off'. */
function bindingsFile(dir) {
  for (let d = dir; ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, '.agents', 'harness.json'))) return path.join(d, '.agents', 'harness.json');
    if (path.dirname(d) === d) return 'off';
  }
}
// `bind`: HARNESS_BINDINGS names the temp repository's .agents/harness.json; otherwise it is off
const harness = (args, cwd, { bind = true, env = {} } = {}) => runGroup([HARNESS, ...args], { cwd, env: { ...ENV, HARNESS_BINDINGS: bind ? bindingsFile(cwd) : 'off', ...env } });

/** A temp repository with .agents/harness.json binding `gates`, and test files under test/. */
function repo(gates, files = {}) {
  const top = tmp('tests-time-shop-');
  fs.mkdirSync(path.join(top, '.agents'));
  fs.writeFileSync(path.join(top, '.agents', 'harness.json'), `${JSON.stringify({ schema: 1, project: 'shop', ...(gates ? { gates } : {}) }, null, 2)}\n`);
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(top, rel)), { recursive: true });
    fs.writeFileSync(path.join(top, rel), text);
  }
  return top;
}

/** A spawn double: `act(opts)` runs on the next tick (it may write the JUnit file), then the child exits `code`. */
function fakeSpawn(code, act = () => {}) {
  const calls = [];
  const spawnImpl = (file, args, opts) => {
    calls.push({ file, args, opts });
    const child = new EventEmitter();
    child.pid = undefined;
    child.kill = () => true;
    setImmediate(() => {
      act({ file, args, opts });
      child.emit('exit', code, null);
    });
    return child;
  };
  return { spawnImpl, calls };
}

// node 26.12.1 `--test-reporter=junit`, as captured: an absolute file on each testcase, a describe as
// a nested testsuite with no file, a failure's text with a raw `>` and an escaped `<`, the counters as comments.
const NODE_XML = `<?xml version="1.0" encoding="utf-8"?>
<testsuites>
	<testcase name="a &amp; &lt;b>" time="0.000308" classname="test" file="/repo/t/a.test.mjs"/>
	<testsuite name="grp" time="0.053260" disabled="0" errors="0" tests="1" failures="0" skipped="0" timestamp="2026-11-26T00:05:20.215Z" hostname="h">
		<testcase name="inner" time="0.052686" classname="grp" file="/repo/t/a.test.mjs"/>
	</testsuite>
	<testcase name="fails" time="0.000535" classname="test" file="/repo/t/b.test.mjs" failure="1 == 2">
		<failure type="testCodeFailure" message="1 == 2">
      at TestContext.&lt;anonymous> (file:///repo/t/b.test.mjs:3:30) &lt;testcase name="never" time="9"/>
		</failure>
	</testcase>
	<!-- tests 3 -->
	<!-- <testcase name="commented" time="9" file="x"/> -->
</testsuites>
`;

// bun 1.3.6 `--reporter=junit`, as captured: files on suites and testcases, a describe nested.
const BUN_XML = `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="bun test" tests="3" assertions="1" failures="0" skipped="0" time="0.180957">
  <testsuite name="test/x.test.ts" file="test/x.test.ts" tests="2" assertions="1" failures="0" skipped="0" time="0" hostname="h">
    <testcase name="one" classname="" time="0.000729" file="test/x.test.ts" line="2" assertions="1" />
    <testsuite name="grp" file="test/x.test.ts" line="3" tests="1" assertions="0" failures="0" skipped="0" time="0" hostname="h">
      <testcase name="inner" classname="grp" time="0.25" line="3" assertions="0" />
    </testsuite>
  </testsuite>
  <testsuite name="test/y.test.ts" file="test/y.test.ts" tests="1">
    <testcase name="y" classname="" time="0.1" file="test/y.test.ts" line="1" />
  </testsuite>
</testsuites>
`;

// vitest --reporter=junit: one testsuite per file, its name the file; testcases carry no file.
const VITEST_XML = `<?xml version="1.0" encoding="UTF-8" ?>
<testsuites name="vitest tests" tests="3" failures="1" errors="0" time="0.41">
    <testsuite name="src/a.test.ts" timestamp="2026-11-26T00:00:00.000Z" hostname="h" tests="2" failures="1" errors="0" skipped="0" time="0.012">
        <testcase classname="src/a.test.ts" name="adds &amp; subtracts" time="0.004">
        </testcase>
        <testcase classname="src/a.test.ts" name="fails" time="0.008">
            <failure message="expected 1 to be 2" type="AssertionError"><![CDATA[AssertionError: <testcase time="99"> in a message]]></failure>
        </testcase>
    </testsuite>
    <testsuite name="src/b &amp; c.test.ts" timestamp="2026-11-26T00:00:00.000Z" hostname="h" tests="1" failures="0" errors="0" skipped="0" time="0.3">
        <testcase classname="src/b &amp; c.test.ts" name="slow" time="0.3"/>
    </testsuite>
</testsuites>
`;

// pytest --junitxml -o junit_family=xunit1: file and line on each testcase, the one suite named pytest.
const PYTEST_XML = `<?xml version="1.0" encoding="utf-8"?><testsuites><testsuite name="pytest" errors="0" failures="1" skipped="0" tests="3" time="0.050" timestamp="2026-11-26T00:00:00" hostname="h"><testcase classname="tests.test_a" name="test_b" file="tests/test_a.py" line="2" time="0.001" /><testcase classname="tests.test_a" name="test_c" file="tests/test_a.py" line="5" time="0.002"><failure message="assert 1 == 2">def test_c():
&gt;       assert 1 == 2
E       assert 1 == 2</failure></testcase><testcase classname="tests.test_d" name="test_e" file="tests/test_d.py" line="1" time="0.040" /></testsuite></testsuites>`;

// playwright --reporter=junit: one testsuite per spec file and project, the file its name; testcases carry no file.
const PLAYWRIGHT_XML = `<testsuites id="" name="" tests="3" failures="0" skipped="0" errors="0" time="2.5">
<testsuite name="e2e/login.spec.ts" timestamp="2026-11-26T00:00:00.000Z" hostname="chromium" tests="2" failures="0" skipped="0" time="1.5" errors="0">
<testcase name="logs in" classname="e2e/login.spec.ts" time="1.2">
</testcase>
<testcase name="logs out" classname="e2e/login.spec.ts" time="0.3">
</testcase>
</testsuite>
<testsuite name="e2e/login.spec.ts" timestamp="2026-11-26T00:00:00.000Z" hostname="firefox" tests="1" failures="0" skipped="0" time="1" errors="0">
<testcase name="logs in" classname="e2e/login.spec.ts" time="1">
</testcase>
</testsuite>
</testsuites>`;

const close = (a, b) => Math.abs(a - b) < 1e-6;
function assertTimes(map, want) {
  assert.deepStrictEqual([...map.keys()].sort(), Object.keys(want).sort());
  for (const [f, ms] of Object.entries(want)) assert.ok(close(map.get(f), ms), `${f}: ${map.get(f)} ms, want ${ms}`);
}

async function main() {
  // timeTests runs in this process and gives its runners process.env: the temp homes, no bindings
  Object.assign(process.env, { HOME: ENV.HOME, HARNESS_HOME: ENV.HARNESS_HOME, HARNESS_BINDINGS: 'off' });
  const { parseJunit, gateArgv, timeTests } = await import(url(TIME));
  const { timingArgv } = await import(url(CORE));

  console.log('\nharness tests time: the JUnit scanner');

  await test('parseJunit: node (absolute files, a describe suite, comments and a failure text skipped)', () => {
    assertTimes(parseJunit(NODE_XML), { '/repo/t/a.test.mjs': 0.308 + 52.686, '/repo/t/b.test.mjs': 0.535 });
  });

  await test("parseJunit: bun (a suite's file for a testcase without one), vitest (the suite's name, decoded; CDATA skipped)", () => {
    assertTimes(parseJunit(BUN_XML), { 'test/x.test.ts': 0.729 + 250, 'test/y.test.ts': 100 });
    assertTimes(parseJunit(VITEST_XML), { 'src/a.test.ts': 12, 'src/b & c.test.ts': 300 });
  });

  await test('parseJunit: pytest xunit1 (file on the testcase, not the suite named pytest), playwright (two projects of one file summed)', () => {
    assertTimes(parseJunit(PYTEST_XML), { 'tests/test_a.py': 3, 'tests/test_d.py': 40 });
    assertTimes(parseJunit(PLAYWRIGHT_XML), { 'e2e/login.spec.ts': 2500 });
  });

  await test('parseJunit: a testcase with no file anywhere is (unknown); a missing or bad time is 0; entities in single quotes too', () => {
    assertTimes(parseJunit('<testsuites><testcase name="a" time="0.5"/><testcase name="b"/></testsuites>'), { '(unknown)': 500 });
    assertTimes(parseJunit("<testsuite name='top'><testsuite name='inner'><testcase time='x'/><testcase time='0.002' file='a&apos;s &quot;q&quot;.test.js'/></testsuite></testsuite>"), {
      top: 0,
      'a\'s "q".test.js': 2,
    });
    assert.strictEqual(parseJunit('').size, 0);
    assert.strictEqual(parseJunit('not xml < at all').size, 0);
  });

  console.log("\nharness tests time: a gate's command as one run-counted call");

  await test('gateArgv: harness run run-counted and node <path>/run-counted.mjs, quotes read as a shell would', () => {
    assert.deepStrictEqual(gateArgv('harness run run-counted --kind node --min 3 -- node --test --test-reporter=tap test/'), { kind: 'node', argv: ['node', '--test', '--test-reporter=tap', 'test/'] });
    assert.deepStrictEqual(gateArgv(`node scripts/run-counted.mjs --kind vitest --min 412 -- npx vitest run --project 'unit tests' "src/a b"`), {
      kind: 'vitest',
      argv: ['npx', 'vitest', 'run', '--project', 'unit tests', 'src/a b'],
    });
    assert.deepStrictEqual(gateArgv('/opt/bin/harness run run-counted --kind pytest --min 1 -- python -m pytest -k "not \\"slow\\""'), { kind: 'pytest', argv: ['python', '-m', 'pytest', '-k', 'not "slow"'] });
  });

  await test('gateArgv: a list, a pipe, a substitution, a redirection, an if, a second call or no run-counted is not one call; a usage error says so', () => {
    const NOT_ONE = { why: 'not one run-counted call' };
    for (const cmd of [
      'npm run lint',
      'node scripts/run-counted.mjs --kind node --min 1 -- node --test a.mjs; echo done',
      'node scripts/run-counted.mjs --kind node --min 1 -- node --test a.mjs && true',
      'node scripts/run-counted.mjs --kind node --min 1 -- node --test a.mjs | tee log',
      'node scripts/run-counted.mjs --kind vitest --min 1 -- npx vitest related --run $(cat "$RUN_GATES_CHANGED_FILE")',
      'node scripts/run-counted.mjs --kind node --min 1 -- node --test `ls`',
      'node scripts/run-counted.mjs --kind node --min 1 -- node --test a.mjs > out',
      'node scripts/run-counted.mjs --kind node --min 1 -- node --test < in',
      'if true\nthen node scripts/run-counted.mjs --kind node --min 1 -- node --test a.mjs\nfi',
      'node scripts/run-counted.mjs --kind node --min 1 -- node scripts/run-counted.mjs --kind node --min 1 -- node --test',
      'FOO=1 node scripts/run-counted.mjs --kind node --min 1 -- node --test a.mjs',
      'harness run run-gates',
      42,
    ]) assert.deepStrictEqual(gateArgv(cmd), NOT_ONE, String(cmd));
    assert.deepStrictEqual(gateArgv('node scripts/run-counted.mjs --kind node --min 1 -- node --test "a.mjs'), { why: 'unbalanced quotes' });
    assert.match(gateArgv('harness run run-counted --kind jest --min 1 -- jest').why, /^run-counted: --kind must be one of/);
    assert.match(gateArgv('harness run run-counted --kind node -- node --test').why, /^run-counted: --min must be an integer/);
  });

  console.log('\nharness tests time: the JUnit flags per kind (timingArgv)');

  await test('timingArgv: node, vitest, bun, pytest and playwright get their reporter to the file; existing reporter flags go; a script is null', () => {
    const f = '/t/0-test.xml';
    assert.deepStrictEqual(timingArgv('node', ['node', '--test', '--test-reporter=tap', 'test/'], f), { argv: ['node', '--test-reporter=junit', `--test-reporter-destination=${f}`, '--test', 'test/'], env: {} });
    assert.deepStrictEqual(timingArgv('vitest', ['npx', 'vitest', 'run', '--reporter', 'verbose', '--outputFile=x.json'], f), { argv: ['npx', 'vitest', 'run', '--reporter=junit', `--outputFile.junit=${f}`], env: {} });
    assert.deepStrictEqual(timingArgv('bun', ['bun', 'test'], f), { argv: ['bun', 'test', '--reporter=junit', `--reporter-outfile=${f}`], env: {} });
    assert.deepStrictEqual(timingArgv('pytest', ['pytest', 'tests'], f), { argv: ['pytest', `--junitxml=${f}`, '-o', 'junit_family=xunit1', 'tests'], env: {} });
    assert.deepStrictEqual(timingArgv('playwright', ['npx', 'playwright', 'test', '--reporter=list,html'], f), { argv: ['npx', 'playwright', 'test', '--reporter=junit'], env: { PLAYWRIGHT_JUNIT_OUTPUT_NAME: f } });
    for (const [kind, argv] of [['node', ['npm', 'test']], ['vitest', ['pnpm', '-s', '--filter', 'web', 'test']], ['bun', ['bun', 'run', 'test']], ['pytest', ['bash', 'test.sh']], ['playwright', ['npm', 'run', 'e2e']]]) {
      assert.strictEqual(timingArgv(kind, argv, f), null, kind);
    }
  });

  console.log('\nharness tests time: timeTests through its seams');

  await test('a failing run with a JUnit file counts, a run with none is skipped with its exit, a script gate is skipped; files merge across gates', async () => {
    const top = tmp('tests-time-ledger-');
    const lines = [];
    const xml = (file, secs) => `<testsuites><testcase name="t" time="${secs}" file="${path.join(top, file)}"/></testsuites>`;
    const writes = { 0: xml('a.test.mjs', 0.2), 2: xml('a.test.mjs', 0.05) + xml('b.test.mjs', 0.4) };
    let n = 0;
    const fake = fakeSpawn(1, ({ args }) => {
      const dest = args.find((a) => a.startsWith('--test-reporter-destination=')).split('=')[1];
      if (writes[n] !== undefined) fs.writeFileSync(dest, writes[n]);
      n += 1;
    });
    const call = (min) => `harness run run-counted --kind node --min ${min} -- node --test --test-reporter=tap test/`;
    const data = {
      gates: [
        { name: 'unit', mode: 'always', cmd: call(1) },
        { name: 'e2e', mode: 'full', cmd: call(2) },
        { name: 'lint', mode: 'always', cmd: 'npm run lint' },
        { name: 'all', mode: 'full', cmd: call(3) },
        { name: 'script', mode: 'full', cmd: 'harness run run-counted --kind node --min 1 -- npm test' },
      ],
    };
    const code = await timeTests({ top, data, spawnImpl: fake.spawnImpl, log: (l) => lines.push(l) });
    assert.strictEqual(code, 0);
    assert.deepStrictEqual(lines, [
      'TESTTIME 400 b.test.mjs',
      'TESTTIME 250 a.test.mjs',
      'TESTTIME total 650 2 files',
      'TESTTIME skipped e2e (no junit output, exit 1)',
      'TESTTIME skipped lint (not one run-counted call)',
      "TESTTIME skipped script (not the runner's own argv)",
    ]);
    assert.strictEqual(fake.calls.length, 3);
    for (const c of fake.calls) {
      assert.strictEqual(c.file, 'node');
      assert.deepStrictEqual([c.opts.cwd, c.opts.detached, c.opts.stdio], [top, true, 'ignore']);
      assert.deepStrictEqual([c.opts.env.RUN_GATES_MODE, c.opts.env.RUN_GATES_TOP], ['full', top]);
      assert.strictEqual(c.opts.env.PATH, process.env.PATH);
    }
    // --json: one object, the same top N; a top of 1
    const json = [];
    n = 0;
    assert.strictEqual(await timeTests({ top, data, topN: 1, json: true, spawnImpl: fake.spawnImpl, log: (l) => json.push(l) }), 0);
    assert.strictEqual(json.length, 1);
    assert.deepStrictEqual(JSON.parse(json[0]), {
      files: [{ file: 'b.test.mjs', ms: 400 }],
      totalMs: 650,
      skipped: [
        { gate: 'e2e', why: 'no junit output, exit 1' },
        { gate: 'lint', why: 'not one run-counted call' },
        { gate: 'script', why: "not the runner's own argv" },
      ],
    });
  });

  await test('no bound gates: the one line and 1; nothing timed: the total line and 1; playwright gets its file in the env', async () => {
    for (const data of [null, {}, { gates: [] }]) {
      const lines = [];
      assert.strictEqual(await timeTests({ top: '/nowhere', data, log: (l) => lines.push(l) }), 1);
      assert.deepStrictEqual(lines, ['TESTTIME no bound gates']);
    }
    const lines = [];
    const fake = fakeSpawn(0);
    const data = { gates: [{ name: 'e2e', mode: 'full', cmd: 'harness run run-counted --kind playwright --min 1 -- npx playwright test' }] };
    assert.strictEqual(await timeTests({ top: tmp('tests-time-shop-'), data, spawnImpl: fake.spawnImpl, log: (l) => lines.push(l) }), 1);
    assert.deepStrictEqual(lines, ['TESTTIME total 0 0 files', 'TESTTIME skipped e2e (no junit output, exit 0)']);
    assert.deepStrictEqual([fake.calls[0].file, fake.calls[0].args], ['npx', ['playwright', 'test', '--reporter=junit']]);
    assert.match(fake.calls[0].opts.env.PLAYWRIGHT_JUNIT_OUTPUT_NAME, /0-e2e\.xml$/);
  });

  await test('a runner past the gate timeout: its whole group is killed and the gate is skipped', async () => {
    const top = repo(null, {
      'test/hang.test.mjs': "import { test } from 'node:test';\nimport { spawn } from 'node:child_process';\nimport fs from 'node:fs';\ntest('hangs', async () => {\n  const c = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });\n  fs.writeFileSync('pids', `${process.pid}\\n${c.pid}\\n`);\n  await new Promise((r) => setTimeout(r, 60000));\n});\n",
    });
    const data = { gates: [{ name: 'hang', mode: 'full', cmd: `harness run run-counted --kind node --min 1 -- ${process.execPath} --test test/hang.test.mjs` }] };
    const lines = [];
    let pids = [];
    try {
      const started = Date.now();
      const code = await timeTests({ top, data, gateTimeoutSec: 2, log: (l) => lines.push(l) });
      assert.strictEqual(code, 1);
      assert.ok(Date.now() - started < 20000, `took ${Date.now() - started} ms`);
      assert.deepStrictEqual(lines, ['TESTTIME total 0 0 files', 'TESTTIME skipped hang (timed out after 2s)']);
      pids = fs.readFileSync(path.join(top, 'pids'), 'utf8').trim().split('\n').map(Number);
      const alive = (pid) => {
        try {
          process.kill(pid, 0);
          return true;
        } catch {
          return false;
        }
      };
      const until = Date.now() + 8000;
      while (pids.some(alive) && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
      for (const pid of pids) assert.ok(!alive(pid), `pid ${pid} is still alive`);
    } finally {
      for (const pid of pids) {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          // gone
        }
      }
    }
  });

  await test('a timed-out runner leaving a child that ignores SIGTERM: the process waits for its SIGKILL, and that child is gone once it exits', async () => {
    const dir = tmp('tests-time-ledger-');
    const pidFile = path.join(dir, 'pid');
    const script = `(trap '' TERM; exec sleep 60) & echo $! > ${JSON.stringify(pidFile)}; sleep 60`;
    const driver = [
      "import { spawn } from 'node:child_process';",
      `import { timeTests } from ${JSON.stringify(url(TIME))};`,
      "const data = { gates: [{ name: 'stubborn', mode: 'full', cmd: 'harness run run-counted --kind node --min 1 -- node --test x.mjs' }] };",
      `const spawnImpl = (_f, _a, o) => spawn('bash', ['-c', ${JSON.stringify(script)}], o);`,
      `const code = await timeTests({ top: ${JSON.stringify(dir)}, data, gateTimeoutSec: 1, spawnImpl, log: (l) => process.stdout.write(l + '\\n') });`,
      "process.stdout.write('code ' + code + '\\n');",
    ].join('\n');
    let pid = 0;
    try {
      const started = Date.now();
      const r = await runGroup(['--input-type=module', '-e', driver], { cwd: dir, timeoutMs: 30000 });
      const ms = Date.now() - started;
      assert.strictEqual(r.status, 0, r.out + r.err);
      assert.deepStrictEqual(r.out.trim().split('\n'), ['TESTTIME total 0 0 files', 'TESTTIME skipped stubborn (timed out after 1s)', 'code 1']);
      pid = Number(fs.readFileSync(pidFile, 'utf8').trim());
      assert.ok(pid > 0, `pid: ${pid}`);
      // a killed orphan is reaped by init; give it a moment before calling it alive
      const alive = () => {
        try {
          process.kill(pid, 0);
          return true;
        } catch {
          return false;
        }
      };
      const until = Date.now() + 1000;
      while (alive() && Date.now() < until) await new Promise((res) => setTimeout(res, 50));
      assert.ok(!alive(), `pid ${pid} (it ignores SIGTERM) outlived the process`);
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

  console.log('\nharness tests time: live, through the CLI');

  const nodeGate = 'harness run run-counted --kind node --min 3 -- node --test --test-reporter=tap test/fast.test.mjs test/slow.test.mjs';
  const files = {
    'test/fast.test.mjs': "import { test } from 'node:test';\ntest('quick', () => {});\ntest('quicker', () => {});\n",
    'test/slow.test.mjs': "import { test } from 'node:test';\ntest('sleeps', async () => { await new Promise((r) => setTimeout(r, 300)); });\n",
    'lint.js': "require('fs').writeFileSync('lint-ran', '');\n",
  };
  const gates = [
    { name: 'test', mode: 'always', cmd: nodeGate },
    { name: 'lint', mode: 'always', cmd: 'node lint.js' },
  ];

  await test('harness tests time: the slow file first, then the fast one, the total and the non-counted gate skipped; exit 0', async () => {
    const top = repo(gates, files);
    const r = await harness(['tests', 'time'], top);
    assert.strictEqual(r.status, 0, r.out + r.err);
    const lines = r.out.trim().split('\n');
    assert.strictEqual(lines.length, 4, r.out);
    const [slow, fast, total, skipped] = lines;
    const m = /^TESTTIME (\d+) test\/slow\.test\.mjs$/.exec(slow);
    assert.ok(m && Number(m[1]) >= 290, slow);
    const f = /^TESTTIME (\d+) test\/fast\.test\.mjs$/.exec(fast);
    assert.ok(f && Number(f[1]) < Number(m[1]), fast);
    const t = /^TESTTIME total (\d+) 2 files$/.exec(total);
    assert.ok(t && Math.abs(Number(t[1]) - Number(m[1]) - Number(f[1])) <= 1, total);
    assert.strictEqual(skipped, 'TESTTIME skipped lint (not one run-counted call)');
    assert.ok(!fs.existsSync(path.join(top, 'lint-ran')));
  });

  await test('harness tests time --json --top 1 from a subdirectory: one JSON object, the slow file alone', async () => {
    const top = repo(gates, files);
    const r = await harness(['tests', 'time', '--json', '--top', '1'], path.join(top, 'test'));
    assert.strictEqual(r.status, 0, r.out + r.err);
    const obj = JSON.parse(r.out);
    assert.deepStrictEqual(Object.keys(obj), ['files', 'totalMs', 'skipped']);
    assert.strictEqual(obj.files.length, 1);
    assert.strictEqual(obj.files[0].file, 'test/slow.test.mjs');
    assert.ok(Number.isInteger(obj.files[0].ms) && obj.files[0].ms >= 290, JSON.stringify(obj));
    assert.ok(obj.totalMs >= obj.files[0].ms);
    assert.deepStrictEqual(obj.skipped, [{ gate: 'lint', why: 'not one run-counted call' }]);
  });

  await test('harness tests time: no gates bound is exit 1; bad arguments and no repository are exit 2 with one line', async () => {
    const none = await harness(['tests', 'time'], repo(null, files));
    assert.deepStrictEqual([none.status, none.out, none.err], [1, 'TESTTIME no bound gates\n', '']);
    const top = repo(gates, files);
    for (const args of [[], ['times'], ['time', '--top'], ['time', '--top', '0'], ['time', '--json', '--json'], ['time', 'extra']]) {
      const r = await harness(['tests', ...args], top, { bind: false });
      assert.deepStrictEqual([r.status, r.out, r.err], [2, '', 'usage: harness tests time [--top <n>] [--json]\n'], args.join(' '));
    }
    const outside = await harness(['tests', 'time'], tmp('tests-time-outside-'), { bind: false });
    assert.deepStrictEqual([outside.status, outside.out, outside.err], [2, '', 'harness tests: not in a repository with .agents/harness.json\n']);
  });

  console.log("\nharness tests time: the caller's NODE_* reach the runner (DEC-40)");

  // a node test file that writes the NODE_OPTIONS and the HARNESS_CALLER_NODE_* names it sees
  const probeFiles = {
    'test/probe.test.mjs': [
      "import { test } from 'node:test';",
      "import fs from 'node:fs';",
      "test('probe', () => {",
      "  const names = Object.keys(process.env).filter((k) => k.startsWith('HARNESS_CALLER_NODE_'));",
      "  fs.writeFileSync('probe.json', JSON.stringify({ nodeOptions: process.env.NODE_OPTIONS ?? null, names }));",
      '});',
      '',
    ].join('\n'),
  };
  const probeGates = [{ name: 'probe', mode: 'always', cmd: 'harness run run-counted --kind node --min 1 -- node --test --test-reporter=tap test/probe.test.mjs' }];
  const readProbe = (top) => JSON.parse(fs.readFileSync(path.join(top, 'probe.json'), 'utf8'));

  await test('harness tests time: HARNESS_CALLER_NODE_OPTIONS reaches the runner as NODE_OPTIONS, and no HARNESS_CALLER_NODE_* name does', async () => {
    const top = repo(probeGates, probeFiles);
    assert.strictEqual(ENV.NODE_OPTIONS, undefined);
    const r = await harness(['tests', 'time'], top, { env: { HARNESS_CALLER_NODE_OPTIONS: '--no-warnings' } });
    assert.strictEqual(r.status, 0, r.out + r.err);
    assert.deepStrictEqual(readProbe(top), { nodeOptions: '--no-warnings', names: [] });
  });

  await test('mutant: a timeGate that passes process.env on as it is (no callerNodeEnv) fails the probe', async () => {
    const root = tmp('tests-time-mutant-');
    fs.mkdirSync(path.join(root, 'runtime', 'testing'), { recursive: true });
    fs.mkdirSync(path.join(root, 'runtime', 'lib'), { recursive: true });
    fs.mkdirSync(path.join(root, 'templates', 'scripts', 'lib'), { recursive: true });
    const text = fs.readFileSync(TIME, 'utf8');
    const mutant = text.replace('{ ...callerNodeEnv(process.env), ...timing.env', '{ ...process.env, ...timing.env');
    assert.notStrictEqual(mutant, text, 'mutation did not apply');
    fs.writeFileSync(path.join(root, 'runtime', 'testing', 'time.mjs'), mutant);
    fs.copyFileSync(path.join(SKILL, 'runtime', 'lib', 'spawn.mjs'), path.join(root, 'runtime', 'lib', 'spawn.mjs'));
    fs.copyFileSync(CORE, path.join(root, 'templates', 'scripts', 'lib', 'run-counted-core.mjs'));
    const mutantTime = await import(url(path.join(root, 'runtime', 'testing', 'time.mjs')));
    const top = repo(probeGates, probeFiles);
    const saved = { NODE_OPTIONS: process.env.NODE_OPTIONS, HARNESS_CALLER_NODE_OPTIONS: process.env.HARNESS_CALLER_NODE_OPTIONS };
    delete process.env.NODE_OPTIONS;
    process.env.HARNESS_CALLER_NODE_OPTIONS = '--no-warnings';
    try {
      const data = { gates: probeGates };
      assert.strictEqual(await timeTests({ top, data, log: () => {} }), 0);
      assert.deepStrictEqual(readProbe(top), { nodeOptions: '--no-warnings', names: [] }, 'the shipped timeGate, in this process');
      fs.rmSync(path.join(top, 'probe.json'));
      assert.strictEqual(await mutantTime.timeTests({ top, data, log: () => {} }), 0);
      const seen = readProbe(top);
      assert.notStrictEqual(seen.nodeOptions, '--no-warnings', 'the mutant still gave the runner NODE_OPTIONS');
      assert.deepStrictEqual(seen.names, ['HARNESS_CALLER_NODE_OPTIONS']);
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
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
