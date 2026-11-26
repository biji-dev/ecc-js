/**
 * Tests for `harness replay` (skills/harness-bootstrap/runtime/replay/ and runtime/commands/replay.mjs,
 * contract C6, biji-dev/ecc-js): the golden cells of an old review-gate core against the runtime's, the
 * old run-gates.sh gate list against .agents/harness.json, and the gate selection of each first-parent
 * merge replayed in a temp clone, with the INTENDED rules (light-run, gate-rewrite, t7-self-test,
 * guard-additions, guard-bindings) and the adversarial cases (a forged LIGHT_PATHS that skips a product
 * change, a bound NON_PRODUCTION, a child that exits non-zero after its SUMMARY must fail, a decide
 * that throws stays a DIFF), an old core that lacks a half's exports (that half alone skips; the v6 core
 * from history), an --old dir with neither half, and the
 * cleanup on a signal (no child and no temp dir outlives a SIGTERM). Temp repositories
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

// the two alternations v14 added to GUARDS (the template's text, then the v13 text without them)
const V14_GUARD_ADDITIONS = [
  ['/^\\.agents\\/(harness\\.json|harness-manifest\\.json|', '/^\\.agents\\/(harness-manifest\\.json|'],
  ['|claude-run-core|bindings)\\.mjs$/', '|claude-run-core)\\.mjs$/'],
];

/** `text` with `from` (found exactly once) replaced by `to`. */
function onceIn(text, from, to) {
  assert.strictEqual(text.split(from).length, 2, `the core holds ${JSON.stringify(from)} once`);
  return text.replace(from, () => to);
}

/**
 * An old copy dir: scripts/run-gates.sh from `gates` lines, the template core (and its imports) when
 * `core`; `v13Guards` takes the two v14 GUARDS alternations out of the core's defaults; `edits` are
 * [from, to] pairs applied to the core's text, each found exactly once.
 */
function oldCopy({ gates = null, core = false, fixLines = null, golden = null, v13Guards = false, edits = [] } = {}) {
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
      if (f === 'review-gate-core.mjs' && v13Guards) {
        for (const [v14, v13] of V14_GUARD_ADDITIONS) {
          assert.strictEqual(text.split(v14).length, 2, `the core's GUARDS hold ${v14} once`);
          text = text.replace(v14, v13);
        }
      }
      if (f === 'review-gate-core.mjs') for (const [from, to] of edits) text = onceIn(text, from, to);
      write(dir, `scripts/lib/${f}`, text);
    }
    if (golden !== null) write(dir, 'scripts/lib/review-gate.golden.json', golden);
  }
  return dir;
}

async function main() {
  const golden = JSON.parse(fs.readFileSync(GOLDEN, 'utf8'));
  const DECIDE = Object.keys(golden.decide).length;
  const LANDING = Object.keys(golden.landing).length;
  const CELLS = DECIDE + LANDING;
  // each side's own bindings: the 7 arrays of matrix.mjs ARRAY_NAMES and the 3 TRIGGERS keys, compared once each
  const BOUND = 10;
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
      // cells and bindings, then the gate list's 5 matched fields (lint 3, test mode and counted), then 4 merges x 3 less the 4 DIFFs
      `REPLAY SAME ${CELLS + BOUND + 5 + 8}`,
    ]);
    assert.strictEqual(r.err, '');
    assert.strictEqual(await git(top, 'for-each-ref'), refs, 'the replay wrote a ref in the install');
    assert.strictEqual(await git(top, 'worktree', 'list', '--porcelain'), wts, 'the replay added a worktree to the install');
    assert.strictEqual(await git(top, 'status', '--porcelain'), status);

    const j = await replay(['--old', old, '--json'], top);
    assert.strictEqual(j.status, 0, j.err);
    const data = JSON.parse(j.out);
    assert.strictEqual(data.same, CELLS + BOUND + 13);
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
    assert.match(got[got.length - 1], new RegExp(`^REPLAY SAME ${CELLS + BOUND - diffs.length}$`));
  });

  await test('v12: an old dir with no review-gate.golden.json replays the same as one with it (the cells are the runtime\'s)', async () => {
    bind(FAITHFUL);
    const without = await replay(['--old', oldCopy({ core: true })], top);
    const withGolden = await replay(['--old', oldCopy({ core: true, golden: '{"about":"an older matrix","outcomes":{},"decide":{},"landing":{}}\n' })], top);
    assert.strictEqual(without.status, 0, `${without.out}${without.err}`);
    assert.strictEqual(withGolden.status, 0, `${withGolden.out}${withGolden.err}`);
    const strip = (r) => lines(r).filter((l) => !l.startsWith('REPLAY SKIP'));
    assert.deepStrictEqual(strip(without), [`REPLAY SAME ${CELLS + BOUND}`]);
    assert.deepStrictEqual(strip(withGolden), strip(without));
  });

  console.log('\nharness replay: each side\'s own bindings, the rules on both sides, a failed child, a signal');

  const rules = await import(pathToFileURL(path.join(SKILL, 'runtime', 'replay', 'rules.mjs')).href);

  await test('each side\'s own bindings: harness.json binding NON_PRODUCTION to src/ is a bindings DIFF without INTENDED, exit 1', async () => {
    bind(FAITHFUL, { bindings: { 'review-gate-core': { NON_PRODUCTION: [{ re: '^src/' }] } } });
    const old = oldCopy({ core: true });
    const j = await replay(['--old', old, '--json'], top);
    assert.strictEqual(j.status, 1, `${j.out}${j.err}`);
    const data = JSON.parse(j.out);
    const b = data.diffs.filter((d) => d.merge === 'bindings');
    assert.deepStrictEqual(b.map((d) => [d.field, d.intended, d.newText]), [['NON_PRODUCTION', null, '/^src\\//']], j.out);
    assert.ok(b[0].oldText.split('\n').includes('/^docs\\//'), b[0].oldText);
    assert.deepStrictEqual([b[0].old, b[0].new], [sha8(b[0].oldText), sha8(b[0].newText)]);
    // the cells still run under the injected bindings on both sides: they match
    assert.deepStrictEqual(data.diffs.filter((d) => d.merge !== 'bindings'), []);
    // 7 arrays and 3 TRIGGERS keys, one of them different
    assert.strictEqual(data.same, CELLS + BOUND - 1);
    const r = await replay(['--old', old], top);
    assert.strictEqual(r.status, 1, `${r.out}${r.err}`);
    assert.ok(lines(r).includes(`REPLAY DIFF bindings NON_PRODUCTION old=${b[0].old} new=${b[0].new}`), r.out);
  });

  await test('guard-additions: an old core without v14\'s two GUARDS alternations is INTENDED, exit 0; a GUARDS bound narrower is a plain DIFF, exit 1', async () => {
    bind(FAITHFUL);
    const old = oldCopy({ core: true, v13Guards: true });
    const r = await replay(['--old', old], top);
    assert.strictEqual(r.status, 0, `${r.out}${r.err}`);
    const got = lines(r).filter((l) => !l.startsWith('REPLAY SKIP'));
    assert.strictEqual(got.length, 2, r.out);
    assert.match(got[0], /^REPLAY DIFF bindings GUARDS old=[0-9a-f]{8} new=[0-9a-f]{8} INTENDED guard-additions$/);
    assert.strictEqual(got[1], `REPLAY SAME ${CELLS + BOUND - 1}`);
    bind(FAITHFUL, { bindings: { 'review-gate-core': { GUARDS: [{ re: '^\\.githooks\\/' }] } } });
    const narrow = await replay(['--old', old], top);
    assert.strictEqual(narrow.status, 1, `${narrow.out}${narrow.err}`);
    assert.ok(lines(narrow).some((l) => /^REPLAY DIFF bindings GUARDS old=[0-9a-f]{8} new=[0-9a-f]{8}$/.test(l)), narrow.out);
  });

  await test('guard-additions is a predicate on both lists: the two insertions alone, as a set', async () => {
    const v13 = ['/^\\.githooks\\//', '/^\\.agents\\/(harness-manifest\\.json|harness-models\\.json)/', '/^scripts\\/lib\\/(codex-run-core|claude-run-core)\\.mjs$/'];
    const v14 = ['/^\\.githooks\\//', '/^\\.agents\\/(harness\\.json|harness-manifest\\.json|harness-models\\.json)/', '/^scripts\\/lib\\/(codex-run-core|claude-run-core|bindings)\\.mjs$/'];
    assert.strictEqual(rules.guardAdditions(v13, v14), true);
    assert.strictEqual(rules.guardAdditions(v13, [...v14].reverse()), true);
    assert.strictEqual(rules.guardAdditions(v13, [...v14, '/^src\\//']), false);
    assert.strictEqual(rules.guardAdditions(v13, v14.slice(1)), false);
    assert.strictEqual(rules.guardAdditions(v14, v14.slice(1)), false);
  });

  await test('t7-self-test takes the self-test shape only: an optional run-counted wrapper, node --test and its reporter or bound flags, then scripts/lib/*.test.mjs paths', async () => {
    const yes = [
      'node scripts/run-counted.mjs --kind node --min 3 -- node --test --test-reporter=tap scripts/lib/a.test.mjs',
      'node scripts/run-counted.mjs --kind node --min 3 -- node --test --test-reporter=tap scripts/lib/a.test.mjs scripts/lib/b.test.mjs scripts/lib/c.test.mjs',
      'harness run run-counted --kind=node --min=1 -- node --test --test-reporter tap scripts/lib/a.test.mjs',
      'node --test scripts/lib/*.test.mjs',
      'node --test --test-concurrency=1 --test-timeout=60000 --test-reporter=spec scripts/lib/a.test.mjs',
    ];
    const no = [
      'node --eval=process.exitCode=7 scripts/lib/a.test.mjs',
      "node '--eval=process.exitCode=7' scripts/lib/a.test.mjs",
      'node --test --eval=process.exitCode=7 scripts/lib/a.test.mjs',
      'node --test --import x scripts/lib/a.test.mjs',
      'node --test --import=./src/setup.mjs scripts/lib/a.test.mjs',
      'node --test -r x scripts/lib/a.test.mjs',
      'node --test -e 1 scripts/lib/a.test.mjs',
      'node scripts/lib/a.test.mjs',
      'node --test scripts/lib/a.test.mjs tests/a.test.mjs',
      'node --test scripts/lib/a.test.mjs extra',
      'node --test scripts/lib/a.test.mjs --test-reporter=tap',
      'node --test --test-reporter=xml scripts/lib/a.test.mjs',
      'node --test',
      'bun --test scripts/lib/a.test.mjs',
      'node scripts/run-counted.mjs --kind node --min 3 node --test scripts/lib/a.test.mjs',
      'node scripts/run-counted.mjs --kind node --eval=1 -- node --test scripts/lib/a.test.mjs',
      'node scripts/run-counted.mjs --kind node --min x -- node --test scripts/lib/a.test.mjs',
      'harness run run-counted -- node --test node scripts/lib/a.test.mjs',
    ];
    assert.deepStrictEqual(yes.filter((c) => !rules.t7SelfTest(c)), [], 'the self-test shapes');
    assert.deepStrictEqual(no.filter((c) => rules.t7SelfTest(c)), [], 'not the self-test shape');
  });

  await test('guard-bindings reads both sides: the old instruction text and the new guard text, each with .agents/harness.json in place', async () => {
    const key = 'landing bindings chain-gap claude';
    const guarded = (p) => `NONE | from - | unreached - | a guard, a gate or a reviewed block changed (${p}): the owner merges`;
    const side = (cells, outcomes) => ({ cells, outcomes });
    const oldSide = side({ 'landing instruction chain-gap claude': 'oi', [key]: 'ob' }, { oi: 'PASS | from - | unreached - | instruction .claude/rules/x.md', ob: 'PASS | from - | unreached - | instruction .agents/harness.json' });
    const newSide = side({ 'landing guard chain-gap claude': 'ng', [key]: 'nb' }, { ng: guarded('.githooks/pre-commit'), nb: guarded('.agents/harness.json') });
    assert.strictEqual(rules.cellRule(key, oldSide, newSide), 'guard-bindings');
    // the Codex probe: the new text names the guard, with an unrelated reason and unreached path
    const regression = 'NONE | from unexpected-tree | unreached src/core/engine.ts | a guard, a gate or a reviewed block changed (.agents/harness.json): unrelated regression';
    assert.strictEqual(rules.cellRule(key, oldSide, side({ ...newSide.cells }, { ...newSide.outcomes, nb: regression })), null);
    assert.strictEqual(rules.cellRule(key, side({ ...oldSide.cells }, { ...oldSide.outcomes, ob: 'unrelated-old' }), newSide), null);
    assert.strictEqual(rules.cellRule(key, side({ 'landing instruction chain-gap claude': 'oi' }, oldSide.outcomes), newSide), null);
    // another landing archetype is never guard-bindings
    const g = 'landing guard chain-gap claude';
    assert.strictEqual(rules.cellRule(g, side({ [g]: 'oi' }, oldSide.outcomes), newSide), null);
  });

  await test('an old side that prints PASS and SUMMARY, then exits 7: a run DIFF without INTENDED, exit 1', async () => {
    bind([{ name: 'lint', mode: 'always', cmd: 'true' }]);
    const old = oldCopy();
    write(old, 'scripts/run-gates.sh', "MAINLINE='main'\ngate() { :; }\n# >>> harness:gates\ngate lint always 'true'\n# <<< harness:gates\nprintf 'PASS lint (0s)\\nSUMMARY 1 passed, 0 failed, 0 skipped (full)\\n'\nexit 7\n");
    const r = await replay(['--old', old, '--last', '1'], top);
    assert.strictEqual(r.status, 1, `${r.out}${r.err}`);
    assert.ok(lines(r).includes(`REPLAY DIFF ${M.records} run old=exit7 new=ok`), r.out);
  });

  await test('a SIGTERM while the old side runs: replay exits by SIGTERM within 10 s, no process of the old side lives, TMPDIR holds no replay temp dir', async () => {
    bind(FAITHFUL);
    const marks = tmp('replay-signal-');
    const tmpdir = tmp('replay-signal-tmpdir-');
    const pids = path.join(marks, 'pids');
    const old = oldCopy();
    const q = (s) => `'${s}'`;
    write(old, 'scripts/run-gates.sh', `MAINLINE='main'\n# >>> harness:gates\ngate lint always 'true'\n# <<< harness:gates\nsleep 60 &\nprintf '%s %s\\n' "$$" "$!" > ${q(`${pids}.tmp`)}\nmv ${q(`${pids}.tmp`)} ${q(pids)}\nwait\n`);
    const child = spawn(process.execPath, [HARNESS, 'replay', '--old', old, '--last', '1'], {
      cwd: top,
      env: { ...ENV, TMPDIR: tmpdir, HARNESS_BINDINGS: path.join(top, '.agents', 'harness.json') },
      stdio: 'ignore',
      detached: true,
    });
    const kill = (pid) => {
      try {
        process.kill(-pid, 'SIGKILL');
      } catch {
        // the group is gone
      }
    };
    const timer = setTimeout(() => kill(child.pid), 60000);
    const closed = new Promise((resolve) => child.on('close', (code, signal) => resolve({ code, signal })));
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const alive = (pid) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch (e) {
        return e.code === 'EPERM';
      }
    };
    let started = [];
    try {
      for (let i = 0; i < 600 && !fs.existsSync(pids); i += 1) await sleep(50);
      assert.ok(fs.existsSync(pids), 'the old side never started');
      started = fs.readFileSync(pids, 'utf8').trim().split(' ').map(Number);
      process.kill(child.pid, 'SIGTERM');
      const end = await Promise.race([closed, sleep(10000).then(() => null)]);
      assert.ok(end, 'replay still runs 10 s after its SIGTERM');
      assert.deepStrictEqual(end, { code: null, signal: 'SIGTERM' });
      for (let i = 0; i < 40 && started.some(alive); i += 1) await sleep(50);
      assert.deepStrictEqual(started.filter(alive), [], 'a process of the old side lives');
      assert.deepStrictEqual(fs.readdirSync(tmpdir).filter((n) => n.startsWith('harness-replay-')), [], 'a replay temp dir is left');
    } finally {
      clearTimeout(timer);
      kill(child.pid);
      for (const p of started) {
        kill(p);
        try {
          process.kill(p, 'SIGKILL');
        } catch {
          // gone
        }
      }
    }
  });

  console.log('\nharness replay: an old core that lacks a half skips only that half');

  const cellsAt = (rx) => (d) => d.merge === 'cells' && rx.test(d.field);

  await test('an old core without landing: REPLAY SKIP cells landing, every decide cell, the bindings and the gates compared, exit 0', async () => {
    bind(FAITHFUL);
    const old = oldCopy({ gates: [LINT, TEST_OLD], core: true, edits: [['export function landing(', 'function landingOff(']] });
    const r = await replay(['--old', old, '--last', '1'], top);
    assert.strictEqual(r.status, 0, `${r.out}${r.err}`);
    assert.deepStrictEqual(lines(r), [
      'REPLAY SKIP cells landing (old core has no landing)',
      `REPLAY DIFF gates test:cmd old=${sha8(TEST_OLD_CMD)} new=${sha8(TEST_NEW_CMD)} INTENDED gate-rewrite`,
      `REPLAY DIFF ${M.records} test old=RUN new=SKIP:light INTENDED light-run`,
      `REPLAY DIFF ${M.records} mode old=full new=light INTENDED light-run`,
      // every decide cell and the bindings, then the gate list's 5 matched fields and the merge's 3 less its 2 DIFFs
      `REPLAY SAME ${DECIDE + BOUND + 5 + 1}`,
    ]);
    assert.strictEqual(r.err, '');
    const j = await replay(['--old', old, '--last', '1', '--json'], top);
    assert.strictEqual(j.status, 0, j.err);
    const data = JSON.parse(j.out);
    assert.deepStrictEqual(data.skipped, [{ half: 'cells landing', missing: ['landing'] }]);
    assert.strictEqual(data.same, DECIDE + BOUND + 6);
    assert.deepStrictEqual(data.diffs.filter((d) => d.merge === 'cells'), []);
  });

  await test('an old core without STAKES: REPLAY SKIP cells decide, every landing cell and the bindings compared, exit 0', async () => {
    bind(FAITHFUL);
    const r = await replay(['--old', oldCopy({ core: true, edits: [['export const STAKES = ', 'const STAKES = ']] })], top);
    assert.strictEqual(r.status, 0, `${r.out}${r.err}`);
    const got = lines(r);
    assert.match(got[0], /^REPLAY SKIP gates \(.*\/scripts\/run-gates\.sh not found\)$/);
    assert.deepStrictEqual(got.slice(1), ['REPLAY SKIP cells decide (old core has no STAKES)', `REPLAY SAME ${LANDING + BOUND}`]);
  });

  const V6 = 'ff79e380';
  const v6Missing = (await runGroup('git', ['cat-file', '-e', `${V6}^{commit}`], { cwd: ROOT })).status !== 0;
  if (v6Missing) console.log(`    (skipped: the v6 core case needs ecc-js history; ${V6} is missing)`);
  else {
    await test('the v6 core (no STAKES, landing or isLandingCritical): both cell halves skip, no cells error, the bindings are compared', async () => {
      bind(FAITHFUL);
      const old = tmp('replay-v6-');
      for (const f of ['review-gate-core.mjs', 'harness-host-core.mjs']) {
        const s = await runGroup('git', ['show', `${V6}:skills/harness-bootstrap/templates/scripts/lib/${f}`], { cwd: ROOT });
        assert.strictEqual(s.status, 0, s.err);
        write(old, `scripts/lib/${f}`, s.out);
      }
      const r = await replay(['--old', old], top);
      console.log(`    (v6 prints: ${lines(r).join(' | ')})`);
      const got = lines(r);
      assert.match(got[0], /^REPLAY SKIP gates \(.*\/scripts\/run-gates\.sh not found\)$/);
      assert.deepStrictEqual(got.slice(1, 3), ['REPLAY SKIP cells decide (old core has no STAKES)', 'REPLAY SKIP cells landing (old core has no landing, isLandingCritical)']);
      assert.ok(!got.some((l) => l.startsWith('REPLAY DIFF cells ')), r.out);
      // the bindings: each list the v6 core exports, compared once (a SAME or a bindings DIFF)
      const { boundLists } = await import(pathToFileURL(MATRIX).href);
      const v6 = boundLists(await import(pathToFileURL(path.join(old, 'scripts', 'lib', 'review-gate-core.mjs')).href));
      const names = Object.keys(v6).filter((k) => k !== 'TRIGGERS').length + Object.keys(v6.TRIGGERS || {}).length;
      const j = await replay(['--old', old, '--json'], top);
      const data = JSON.parse(j.out);
      assert.deepStrictEqual(data.diffs.filter((d) => d.merge !== 'bindings'), [], j.out);
      assert.strictEqual(data.same + data.diffs.length, names, j.out);
      assert.ok(names > 0);
    });
  }

  await test('an old core whose decide throws for every input: its decide cells are throws outcomes, DIFFs without INTENDED, exit 1', async () => {
    bind(FAITHFUL);
    const edits = [['export function decide({', "export function decide() {\n  throw new Error('decide is out');\n}\nfunction decideKept({"]];
    const j = await replay(['--old', oldCopy({ core: true, edits }), '--json'], top);
    assert.strictEqual(j.status, 1, `${j.out}${j.err}`);
    const data = JSON.parse(j.out);
    assert.deepStrictEqual(data.skipped.map((s) => s.half), ['gates']);
    const decide = data.diffs.filter(cellsAt(/^decide:/));
    assert.strictEqual(decide.length, DECIDE, j.out.slice(0, 2000));
    assert.deepStrictEqual(decide.filter((d) => d.intended || d.oldText !== 'throws | decide is out'), []);
    assert.deepStrictEqual(data.diffs.filter((d) => !cellsAt(/^decide:/)(d)), []);
    assert.strictEqual(data.same, LANDING + BOUND);
  });

  console.log('\nharness replay: usage');

  await test('an --old dir with neither half: both SKIP lines and REPLAY SAME 0, exit 0; a missing dir or a file as --old: exit 2', async () => {
    bind(FAITHFUL);
    const empty = tmp('replay-empty-');
    const gates = path.join(empty, 'scripts', 'run-gates.sh');
    const core = path.join(empty, 'scripts', 'lib', 'review-gate-core.mjs');
    const r = await replay(['--old', empty], top);
    assert.deepStrictEqual([r.status, r.err], [0, ''], r.out);
    assert.deepStrictEqual(lines(r), [`REPLAY SKIP gates (${gates} not found)`, `REPLAY SKIP cells (${core} not found)`, 'REPLAY SAME 0']);
    const j = await replay(['--old', empty, '--json'], top);
    assert.strictEqual(j.status, 0, j.err);
    assert.deepStrictEqual(JSON.parse(j.out), { same: 0, diffs: [], skipped: [{ half: 'gates', path: gates }, { half: 'cells', path: core }] });
    const file = path.join(empty, 'a-file');
    fs.writeFileSync(file, 'x\n');
    for (const bad of [path.join(empty, 'nope'), file]) {
      const b = await replay(['--old', bad], top);
      assert.deepStrictEqual([b.status, b.out, b.err], [2, '', `harness replay: ${bad} is not a directory\nusage: harness replay --old <dir> [--last 20] [--json]\n`]);
    }
  });

  await test('usage errors exit 2 with the usage line; --help exits 0; outside a repository with harness.json exit 2', async () => {
    bind(FAITHFUL);
    const empty = tmp('replay-empty-');
    for (const args of [[], ['--old'], ['--old', empty, '--last', '0'], ['--old', empty, '--last', '201'], ['--old', empty, '--last', '1.5'], ['--old', empty, '--nope'], ['--old', empty, '--json', '--json']]) {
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
