/**
 * Tests for `harness replay` (skills/harness-bootstrap/runtime/replay/ and runtime/commands/replay.mjs,
 * contract C6, biji-dev/ecc-js): the golden cells of an old review-gate core against the runtime's, the
 * old run-gates.sh gate list against .agents/harness.json, and the gate selection of each first-parent
 * merge replayed in a temp clone, with the INTENDED rules (light-run, gate-rewrite, t7-self-test) and
 * the adversarial case (a forged LIGHT_PATHS that skips a product change must fail). Temp repositories
 * only (a `shop` fixture); HOME, HARNESS_HOME and HARNESS_LEASE_DIR are temp dirs in every child's env;
 * every child runs in a process group of its own and is killed with it when done or on a timeout.
 */

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, '..', '..');
const SKILL = path.join(ROOT, 'skills', 'harness-bootstrap');
const HARNESS = path.join(SKILL, 'runtime', 'harness.mjs');
const LIB = path.join(SKILL, 'templates', 'scripts', 'lib');
const CORE = path.join(LIB, 'review-gate-core.mjs');
const GOLDEN = path.join(LIB, 'review-gate.golden.json');
const CHILD = path.join(SKILL, 'runtime', 'replay', 'cells-child.mjs');
const MATRIX = path.join(SKILL, 'runtime', 'replay', 'matrix.mjs');
const TEMPLATE = fs.readFileSync(path.join(SKILL, 'templates', 'run-gates.sh'), 'utf8');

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

const HOME = tmp('replay-home-');
const ENV = {
  HOME,
  HARNESS_HOME: path.join(HOME, 'harness-home'),
  HARNESS_LEASE_DIR: path.join(HOME, 'leases'),
  TMPDIR: tmp('replay-tmpdir-'),
  PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`,
  GIT_CONFIG_GLOBAL: os.devNull,
  GIT_CONFIG_NOSYSTEM: '1',
};

/** Run a child in a process group of its own; the group is killed on a timeout and when done. */
async function runGroup(cmd, args, { cwd, env = ENV, timeoutMs = 60000 } = {}) {
  const child = spawn(cmd, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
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

async function git(cwd, ...args) {
  const r = await runGroup('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd });
  assert.strictEqual(r.status, 0, `git ${args.join(' ')}: ${r.err}`);
  return r.out.trim();
}

const sha8 = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 8);
const write = (top, rel, text) => {
  fs.mkdirSync(path.dirname(path.join(top, rel)), { recursive: true });
  fs.writeFileSync(path.join(top, rel), text);
};

/** `harness replay ...` in `cwd`, HARNESS_BINDINGS naming the repository's harness.json when it has one. */
function replay(args, cwd) {
  const file = path.join(cwd, '.agents', 'harness.json');
  return runGroup(process.execPath, [HARNESS, 'replay', ...args], { cwd, env: { ...ENV, HARNESS_BINDINGS: fs.existsSync(file) ? file : 'off' }, timeoutMs: 600000 });
}

const LIGHT_DEFAULT = TEMPLATE.match(/^LIGHT_PATHS='(.*)'$/m)[1];
const LINT = "gate lint always 'npm run -s lint'";
const COUNTED = '^COUNTED node [1-9][0-9]* passed';
const TEST_OLD_CMD = 'node scripts/run-counted.mjs --kind node --min 1 -- node --test tests/';
const TEST_NEW_CMD = 'harness run run-counted --kind node --min 1 -- node --test tests/';
const TEST_OLD = `gate_counted test full '${COUNTED}' '${TEST_OLD_CMD}'`;
const FAITHFUL = [
  { name: 'lint', mode: 'always', cmd: 'npm run -s lint' },
  { name: 'test', mode: 'full', counted: COUNTED, cmd: TEST_NEW_CMD },
];

/** The runtime's run-gates.sh with `lines` as its gates block and, as a v13 copy has, no light run. */
function oldScript(lines) {
  const a = TEMPLATE.indexOf('# >>> harness:gates');
  const z = TEMPLATE.indexOf('# <<< harness:gates');
  const text = `${TEMPLATE.slice(0, TEMPLATE.indexOf('\n', a) + 1)}${lines.map((l) => `${l}\n`).join('')}${TEMPLATE.slice(z)}`;
  const v13 = text.replace(/^LIGHT_PATHS=.*$/m, "LIGHT_PATHS=''");
  assert.notStrictEqual(v13, text, 'the template has a LIGHT_PATHS line');
  return v13;
}

/** An old copy dir: scripts/run-gates.sh from `gates` lines, the template core (and its imports) when `core`. */
function oldCopy({ gates = null, core = false, fixLines = null, golden = null } = {}) {
  const dir = tmp('replay-old-');
  if (gates) write(dir, 'scripts/run-gates.sh', oldScript(gates));
  if (core) {
    for (const f of ['review-gate-core.mjs', 'bindings.mjs', 'harness-host-core.mjs']) {
      let text = fs.readFileSync(path.join(LIB, f), 'utf8');
      if (f === 'review-gate-core.mjs' && fixLines !== null) {
        const changed = text.replace("b('review-gate-core', 'FIX_LINES', 40)", `b('review-gate-core', 'FIX_LINES', ${fixLines})`);
        assert.notStrictEqual(changed, text, "the core binds b('review-gate-core', 'FIX_LINES', 40)");
        text = changed;
      }
      write(dir, `scripts/lib/${f}`, text);
    }
    if (golden !== null) write(dir, 'scripts/lib/review-gate.golden.json', golden);
  }
  return dir;
}

async function main() {
  const golden = JSON.parse(fs.readFileSync(GOLDEN, 'utf8'));
  const CELLS = Object.keys(golden.decide).length + Object.keys(golden.landing).length;
  const { GOLDEN_ABOUT } = await import(pathToFileURL(MATRIX).href);

  // the install: a mainline of four --no-ff merges, a product, a light, a docs and a records change
  const top = tmp('replay-shop-');
  await git(top, 'init', '-q', '-b', 'main');
  write(top, 'README.md', '# shop\n');
  write(top, 'src/a.js', 'module.exports = 1;\n');
  await git(top, 'add', '-A');
  await git(top, 'commit', '-q', '-m', 'init');
  const CHANGES = [['product', 'src/a.js'], ['light', '.agents/notes.json'], ['docs', 'docs/x.md'], ['records', 'x.state.md']];
  for (const [name, file] of CHANGES) {
    await git(top, 'checkout', '-q', '-b', `f-${name}`, 'main');
    write(top, file, `${name}\n`);
    await git(top, 'add', '-A');
    await git(top, 'commit', '-q', '-m', name);
    await git(top, 'checkout', '-q', 'main');
    await git(top, 'merge', '-q', '--no-ff', '-m', `merge ${name}`, `f-${name}`);
  }
  const M = {};
  for (const line of (await git(top, 'log', '--first-parent', '--merges', '--format=%H %s', 'main')).split('\n')) {
    const [sha, , name] = line.split(' ');
    M[name] = sha.slice(0, 12);
  }
  // the bindings file stays untracked: each case rewrites it
  const bind = (gates, extra = {}) => write(top, '.agents/harness.json', `${JSON.stringify({ schema: 1, project: 'shop', gates, ...extra }, null, 2)}\n`);
  const lines = (r) => r.out.split('\n').filter(Boolean);

  console.log('\nharness replay: the golden matrix');

  await test('goldenMatrix(<template core>) is review-gate.golden.json, cell for cell', async () => {
    const r = await runGroup(process.execPath, [CHILD, CORE], { cwd: HOME, env: { ...ENV, HARNESS_BINDINGS: 'off' } });
    assert.strictEqual(r.status, 0, r.err);
    const j = JSON.parse(r.out);
    const decide = {};
    const landing = {};
    for (const [k, v] of Object.entries(j.cells)) {
      if (k.startsWith('decide ')) decide[k.slice(7)] = v;
      else if (k.startsWith('landing ')) landing[k.slice(8)] = v;
      else assert.fail(`a cell key of no part: ${k}`);
    }
    assert.deepStrictEqual({ about: GOLDEN_ABOUT, outcomes: j.outcomes, decide, landing }, golden);
  });

  console.log('\nharness replay: faithful bindings');

  await test('faithful bindings: exit 0, the light-run and gate-rewrite DIFFs carry INTENDED, REPLAY SAME counts the rest; the install .git is untouched', async () => {
    bind(FAITHFUL);
    const old = oldCopy({ gates: [LINT, TEST_OLD], core: true });
    const refs = await git(top, 'for-each-ref');
    const wts = await git(top, 'worktree', 'list', '--porcelain');
    const status = await git(top, 'status', '--porcelain');
    const r = await replay(['--old', old], top);
    assert.strictEqual(r.status, 0, `${r.out}${r.err}`);
    assert.deepStrictEqual(lines(r), [
      `REPLAY DIFF gates test:cmd old=${sha8(TEST_OLD_CMD)} new=${sha8(TEST_NEW_CMD)} INTENDED gate-rewrite`,
      `REPLAY DIFF ${M.light} test old=RUN new=SKIP:light INTENDED light-run`,
      `REPLAY DIFF ${M.light} mode old=full new=light INTENDED light-run`,
      `REPLAY DIFF ${M.records} test old=RUN new=SKIP:light INTENDED light-run`,
      `REPLAY DIFF ${M.records} mode old=full new=light INTENDED light-run`,
      // cells, then the gate list's 5 matched fields (lint 3, test mode and counted), then 4 merges x 3 less the 4 DIFFs
      `REPLAY SAME ${CELLS + 5 + 8}`,
    ]);
    assert.strictEqual(r.err, '');
    assert.strictEqual(await git(top, 'for-each-ref'), refs, 'the replay wrote a ref in the install');
    assert.strictEqual(await git(top, 'worktree', 'list', '--porcelain'), wts, 'the replay added a worktree to the install');
    assert.strictEqual(await git(top, 'status', '--porcelain'), status);

    const j = await replay(['--old', old, '--json'], top);
    assert.strictEqual(j.status, 0, j.err);
    const data = JSON.parse(j.out);
    assert.strictEqual(data.same, CELLS + 13);
    assert.deepStrictEqual(data.skipped, []);
    const asLine = (d) => `REPLAY DIFF ${d.merge} ${d.field} old=${d.old} new=${d.new}${d.intended ? ` INTENDED ${d.intended}` : ''}`;
    assert.deepStrictEqual([...data.diffs.map(asLine), `REPLAY SAME ${data.same}`], lines(r));
    const rewrite = data.diffs[0];
    assert.deepStrictEqual([rewrite.oldText, rewrite.newText], [TEST_OLD_CMD, TEST_NEW_CMD]);
  });

  await test('--last 1 replays only the newest merge', async () => {
    bind(FAITHFUL);
    const r = await replay(['--old', oldCopy({ gates: [LINT, TEST_OLD] }), '--last', '1'], top);
    assert.strictEqual(r.status, 0, `${r.out}${r.err}`);
    const old = lines(r);
    assert.match(old[0], /^REPLAY SKIP cells \(.*\/scripts\/lib\/review-gate-core\.mjs not found\)$/);
    assert.deepStrictEqual(old.slice(1), [
      `REPLAY DIFF gates test:cmd old=${sha8(TEST_OLD_CMD)} new=${sha8(TEST_NEW_CMD)} INTENDED gate-rewrite`,
      `REPLAY DIFF ${M.records} test old=RUN new=SKIP:light INTENDED light-run`,
      `REPLAY DIFF ${M.records} mode old=full new=light INTENDED light-run`,
      'REPLAY SAME 6',
    ]);
  });

  console.log('\nharness replay: the differences it must not hide');

  await test('a wrong binding (test bound always): a DIFF without INTENDED, exit 1', async () => {
    bind([FAITHFUL[0], { ...FAITHFUL[1], mode: 'always' }]);
    const r = await replay(['--old', oldCopy({ gates: [LINT, TEST_OLD] }), '--last', '1'], top);
    assert.strictEqual(r.status, 1, `${r.out}${r.err}`);
    assert.ok(lines(r).includes('REPLAY DIFF gates test:mode old=full new=always'), r.out);
  });

  await test('a forged light (LIGHT_PATHS bound to match src/ too): the product merge skips its test gate, no INTENDED, exit 1', async () => {
    bind(FAITHFUL, { bindings: { 'run-gates': { LIGHT_PATHS: `${LIGHT_DEFAULT}|^src/` } } });
    const r = await replay(['--old', oldCopy({ gates: [LINT, TEST_OLD] })], top);
    assert.strictEqual(r.status, 1, `${r.out}${r.err}`);
    const got = lines(r);
    assert.ok(got.includes(`REPLAY DIFF ${M.product} test old=RUN new=SKIP:light`), r.out);
    assert.ok(got.includes(`REPLAY DIFF ${M.product} mode old=full new=light`), r.out);
    // the real light change still holds its rule
    assert.ok(got.includes(`REPLAY DIFF ${M.light} test old=RUN new=SKIP:light INTENDED light-run`), r.out);
  });

  await test('a forged records pattern (RECORDS bound to match src/ too): the product merge skips its test gate, no INTENDED, exit 1', async () => {
    const RECORDS_DEFAULT = TEMPLATE.match(/^RECORDS='(.*)'$/m)[1];
    bind(FAITHFUL, { bindings: { 'run-gates': { RECORDS: `${RECORDS_DEFAULT}|^src/` } } });
    const r = await replay(['--old', oldCopy({ gates: [LINT, TEST_OLD] })], top);
    assert.strictEqual(r.status, 1, `${r.out}${r.err}`);
    const got = lines(r);
    assert.ok(got.includes(`REPLAY DIFF ${M.product} test old=RUN new=SKIP:light`), r.out);
    assert.ok(got.includes(`REPLAY DIFF ${M.product} mode old=full new=light`), r.out);
    // the records merge matches the old copy's own RECORDS too, so it keeps its rule
    assert.ok(got.includes(`REPLAY DIFF ${M.records} test old=RUN new=SKIP:light INTENDED light-run`), r.out);
  });

  await test('an old self-test gate absent from harness.json: INTENDED t7-self-test; one that also runs tests/a.test.mjs: a plain DIFF', async () => {
    bind(FAITHFUL);
    const ok = await replay(['--old', oldCopy({ gates: [LINT, TEST_OLD, "gate selftest always 'node --test scripts/lib/*.test.mjs'"] }), '--last', '1'], top);
    assert.strictEqual(ok.status, 0, `${ok.out}${ok.err}`);
    assert.ok(lines(ok).includes('REPLAY DIFF gates selftest old=always new=ABSENT INTENDED t7-self-test'), ok.out);
    assert.ok(lines(ok).includes(`REPLAY DIFF ${M.records} selftest old=RUN new=ABSENT INTENDED t7-self-test`), ok.out);
    const bad = await replay(['--old', oldCopy({ gates: [LINT, TEST_OLD, "gate selftest always 'node --test scripts/lib/*.test.mjs tests/a.test.mjs'"] }), '--last', '1'], top);
    assert.strictEqual(bad.status, 1, `${bad.out}${bad.err}`);
    assert.ok(lines(bad).includes('REPLAY DIFF gates selftest old=always new=ABSENT'), bad.out);
    assert.ok(lines(bad).includes(`REPLAY DIFF ${M.records} selftest old=RUN new=ABSENT`), bad.out);
  });

  await test('an old core with another FIX_LINES baked in: plain DIFFs on the cells that depend on it, exit 1', async () => {
    bind(FAITHFUL);
    const r = await replay(['--old', oldCopy({ core: true, fixLines: 5 })], top);
    assert.strictEqual(r.status, 1, `${r.out}${r.err}`);
    const got = lines(r);
    assert.match(got[0], /^REPLAY SKIP gates \(.*\/scripts\/run-gates\.sh not found\)$/);
    const diffs = got.filter((l) => l.startsWith('REPLAY DIFF'));
    assert.ok(diffs.length > 0, r.out);
    for (const l of diffs) {
      assert.match(l, /^REPLAY DIFF cells decide:\S+ old=\S+ new=\S+$/, l);
      assert.ok(!l.includes('INTENDED'), l);
    }
    assert.ok(diffs.some((l) => l.includes(':cold-and-critical:')), 'cold-and-critical (6 lines) crosses FIX_LINES 5');
    assert.match(got[got.length - 1], new RegExp(`^REPLAY SAME ${CELLS - diffs.length}$`));
  });

  await test('v12: an old dir with no review-gate.golden.json replays the same as one with it (the cells are the runtime\'s)', async () => {
    bind(FAITHFUL);
    const without = await replay(['--old', oldCopy({ core: true })], top);
    const withGolden = await replay(['--old', oldCopy({ core: true, golden: '{"about":"an older matrix","outcomes":{},"decide":{},"landing":{}}\n' })], top);
    assert.strictEqual(without.status, 0, `${without.out}${without.err}`);
    assert.strictEqual(withGolden.status, 0, `${withGolden.out}${withGolden.err}`);
    const strip = (r) => lines(r).filter((l) => !l.startsWith('REPLAY SKIP'));
    assert.deepStrictEqual(strip(without), [`REPLAY SAME ${CELLS}`]);
    assert.deepStrictEqual(strip(withGolden), strip(without));
  });

  console.log('\nharness replay: usage');

  await test('usage errors exit 2 with the usage line; --help exits 0; outside a repository with harness.json exit 2', async () => {
    bind(FAITHFUL);
    const empty = tmp('replay-empty-');
    for (const args of [[], ['--old'], ['--old', empty, '--last', '0'], ['--old', empty, '--last', '201'], ['--old', empty, '--last', '1.5'], ['--old', empty, '--nope'], ['--old', empty, '--json', '--json'], ['--old', empty]]) {
      const r = await replay(args, top);
      assert.strictEqual(r.status, 2, `${args.join(' ')}: ${r.out}${r.err}`);
      assert.strictEqual(r.out, '', args.join(' '));
      assert.match(r.err, /usage: harness replay --old <dir> \[--last 20\] \[--json\]\n$/, args.join(' '));
    }
    const help = await replay(['--help'], top);
    assert.deepStrictEqual([help.status, help.out], [0, 'usage: harness replay --old <dir> [--last 20] [--json]\n']);
    const outside = await replay(['--old', oldCopy({ core: true })], tmp('replay-none-'));
    assert.deepStrictEqual([outside.status, outside.out, outside.err], [2, '', 'harness replay: not in a repository with .agents/harness.json\n']);
  });

  for (const dir of created) fs.rmSync(dir, { recursive: true, force: true });

  console.log(`\nPassed: ${passed}`);
  console.log(`Failed: ${failed}`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((error) => {
  console.log(`  ✗ the suite crashed: ${error && error.stack ? error.stack : error}`);
  for (const dir of created) fs.rmSync(dir, { recursive: true, force: true });
  process.exit(1);
});
