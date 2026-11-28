/**
 * Tests for `harness replay` (skills/harness-bootstrap/runtime/replay/ and runtime/commands/replay.mjs,
 * contract C6, biji-dev/ecc-js): the golden cells of an old review-gate core against the runtime's, the
 * old run-gates.sh gate list against .agents/harness.json, and the gate selection of each first-parent
 * merge replayed in a temp clone, with the INTENDED rules (light-run, gate-rewrite, t7-self-test,
 * guard-additions, guard-bindings) and the adversarial cases (a forged LIGHT_PATHS that skips a product
 * change, a bound NON_PRODUCTION, a child that exits non-zero after its SUMMARY must fail, a decide
 * that throws stays a DIFF), an old core that lacks a half's exports (that half alone skips; the v6 core
 * from history; each such skip line says whether the core's bytes are a shipped release's), an --old
 * dir with neither half, the release table (releases.json: its newest entry is the current templates,
 * releases-gen.mjs prints it byte for byte; on a fixture history it keeps every core of a version,
 * reads a commit that changes only a module the core imports, and refuses a shallow clone or a repo
 * with no main or origin/main) and its two rules (template-default on a synthetic table in
 * a copy of the skill, release-v<k> on the shipped v12 core, the static guard on the shipped v13 core,
 * a v12 core with one cell edited back to v11 that must stay a DIFF, a broken table that fires
 * neither), the scalar bindings (FIX_LINES, NOTES) compared as bound values (F-18), release-v<k>
 * refused when the old core's masked code is not one release k shipped (F-19, closure.mjs) or its [B]
 * blocks hold more than const declarations of plain data (F-20, F-21, FX6: strict-b.mjs strictB, one
 * entry per declaration; a built-in changed by an initializer, DEC-55), and the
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
const RULES = path.join(SKILL, 'runtime', 'replay', 'rules.mjs');
const RELEASES = path.join(SKILL, 'runtime', 'replay', 'releases.json');
const GEN = path.join(SKILL, 'runtime', 'replay', 'releases-gen.mjs');
const CLOSURE = path.join(SKILL, 'runtime', 'replay', 'closure.mjs');
const TEMPLATE = fs.readFileSync(path.join(SKILL, 'templates', 'run-gates.sh'), 'utf8');
const LIB_REL = 'skills/harness-bootstrap/templates/scripts/lib/';
const DIFFERS = "core differs from every shipped release: read migrate's localfix line";
const USAGE_LINE = 'usage: harness replay --old <dir> [--last 20] [--release <k>] [--accept <file>] [--json]';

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
function replay(args, cwd, harness = HARNESS) {
  const file = path.join(cwd, '.agents', 'harness.json');
  return runGroup(process.execPath, [harness, 'replay', ...args], { cwd, env: { ...ENV, HARNESS_BINDINGS: fs.existsSync(file) ? file : 'off' }, timeoutMs: 600000 });
}

/** One core's cells child output ({ cells, outcomes, bound, missing }), HARNESS_BINDINGS off. */
async function cellsOf(core) {
  const r = await runGroup(process.execPath, [CHILD, core], { cwd: HOME, env: { ...ENV, HARNESS_BINDINGS: 'off' }, timeoutMs: 120000 });
  assert.strictEqual(r.status, 0, r.err);
  return JSON.parse(r.out);
}

const hasCommit = async (c) => (await runGroup('git', ['cat-file', '-e', `${c}^{commit}`], { cwd: ROOT })).status === 0;

/**
 * A release commit's core and the files its relative imports name (releases-gen.mjs readCore), written
 * under <dir>/scripts/lib/<sub>: the install layout of that release's copy.
 */
async function releaseCore(commit, dir, sub = '') {
  const { readCore } = await import(pathToFileURL(GEN).href);
  const files = await readCore(ROOT, commit);
  assert.ok(files && files.size > 0, `${commit} has no review-gate core`);
  for (const [p, bytes] of files) {
    assert.ok(p.startsWith(LIB_REL), `${commit}: ${p} is outside templates/scripts/lib`);
    fs.mkdirSync(path.dirname(path.join(dir, 'scripts', 'lib', sub, p.slice(LIB_REL.length))), { recursive: true });
    fs.writeFileSync(path.join(dir, 'scripts', 'lib', sub, p.slice(LIB_REL.length)), bytes);
  }
  return path.join(dir, 'scripts', 'lib', sub, 'review-gate-core.mjs');
}

const manifest = (dir, skillVersion) => write(dir, '.agents/harness-manifest.json', `${JSON.stringify({ schema: 1, skill: 'harness-bootstrap', skillVersion })}\n`);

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
  // each side's own bindings: the 7 arrays of matrix.mjs ARRAY_NAMES, the 2 scalars of SCALAR_NAMES
  // (FIX_LINES, NOTES) and the 3 TRIGGERS keys, compared once each
  const BOUND = 12;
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

  await test('DEC-89 gate-rewrite: `node scripts/<x>.mjs` of a script the runtime ships, written `harness run <x>` as migrate writes it, is INTENDED; an own script or another change is a plain DIFF', async () => {
    const DOCS_OLD = "gate docs always 'node scripts/check-agent-docs.mjs'";
    bind([...FAITHFUL, { name: 'docs', mode: 'always', cmd: 'harness run check-agent-docs' }]);
    const ok = await replay(['--old', oldCopy({ gates: [LINT, TEST_OLD, DOCS_OLD] }), '--last', '1'], top);
    assert.strictEqual(ok.status, 0, `${ok.out}${ok.err}`);
    assert.ok(lines(ok).includes(`REPLAY DIFF gates docs:cmd old=${sha8('node scripts/check-agent-docs.mjs')} new=${sha8('harness run check-agent-docs')} INTENDED gate-rewrite`), ok.out);
    bind([...FAITHFUL, { name: 'docs', mode: 'always', cmd: 'harness run check-agent-docs --strict' }]);
    const bad = await replay(['--old', oldCopy({ gates: [LINT, TEST_OLD, DOCS_OLD] }), '--last', '1'], top);
    assert.strictEqual(bad.status, 1, `${bad.out}${bad.err}`);
    assert.ok(lines(bad).includes(`REPLAY DIFF gates docs:cmd old=${sha8('node scripts/check-agent-docs.mjs')} new=${sha8('harness run check-agent-docs --strict')}`), bad.out);
    const rules = await import(pathToFileURL(RULES).href);
    const shipped = fs.readdirSync(path.join(SKILL, 'templates', 'scripts')).filter((n) => n.endsWith('.mjs')).map((n) => n.slice(0, -4));
    assert.strictEqual(rules.gateRewrite('node scripts/check-agent-docs.mjs && node scripts/run-counted.mjs --kind node -- x', 'harness run check-agent-docs && harness run run-counted --kind node -- x', shipped), true);
    assert.strictEqual(rules.gateRewrite('node scripts/check-agent-docs.mjs', 'harness run check-agent-docs'), false, 'no shipped list: run-counted and run-gates only');
    assert.strictEqual(rules.gateRewrite('node scripts/own-tool.mjs', 'harness run own-tool', shipped), false, 'a script the runtime does not ship');
    bind(FAITHFUL);
  });

  await test('DEC-91: a gates block with an assignment and an expansion is read as the old script registers it, the merges replayed as for plain lines; a call that expands to an empty cmd stays gates parse', async () => {
    bind(FAITHFUL);
    const plain = await replay(['--old', oldCopy({ gates: [LINT, TEST_OLD] }), '--last', '2'], top);
    assert.strictEqual(plain.status, 0, `${plain.out}${plain.err}`);
    const shaped = ["LINT_CMD='npm run -s lint'", 'echo noise on stdout', 'gate lint always "$LINT_CMD"', TEST_OLD];
    const ev = await replay(['--old', oldCopy({ gates: shaped }), '--last', '2'], top);
    assert.strictEqual(ev.status, 0, `${ev.out}${ev.err}`);
    const noSkip = (r) => lines(r).filter((l) => !l.startsWith('REPLAY SKIP cells '));
    assert.deepStrictEqual(noSkip(ev), noSkip(plain), 'the same comparison, merges included');
    assert.ok(!lines(ev).some((l) => l.startsWith('REPLAY DIFF gates parse')), ev.out);
    const empty = await replay(['--old', oldCopy({ gates: ['gate lint always "$NOT_SET_HERE"', TEST_OLD] }), '--last', '2'], top);
    assert.strictEqual(empty.status, 1, `${empty.out}${empty.err}`);
    assert.ok(lines(empty).includes(`REPLAY DIFF gates parse old=${sha8('gate lint always "$NOT_SET_HERE"')} new=-`), empty.out);
  });

  await test('an old core with another FIX_LINES baked in: plain DIFFs on the cells that depend on it and on bindings FIX_LINES, exit 1', async () => {
    bind(FAITHFUL);
    const r = await replay(['--old', oldCopy({ core: true, fixLines: 5 })], top);
    assert.strictEqual(r.status, 1, `${r.out}${r.err}`);
    const got = lines(r);
    assert.match(got[0], /^REPLAY SKIP gates \(.*\/scripts\/run-gates\.sh not found\)$/);
    const diffs = got.filter((l) => l.startsWith('REPLAY DIFF'));
    assert.ok(diffs.length > 1, r.out);
    // the scalar binding itself: one bindings DIFF, the last line before REPLAY SAME
    assert.strictEqual(diffs[diffs.length - 1], `REPLAY DIFF bindings FIX_LINES old=${sha8('5')} new=${sha8('40')}`);
    for (const l of diffs.slice(0, -1)) {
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

  const rules = await import(pathToFileURL(RULES).href);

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

  await test('F-18: the scalar bindings are compared: FIX_LINES bound to 999 (old 40) is the one plain DIFF, bindings FIX_LINES, exit 1; bound to 40 it is SAME, exit 0; NOTES bound elsewhere is a plain bindings NOTES DIFF', async () => {
    // the reviewer's shape: the old core's [B] CRITICAL default set in the file, harness.json binding the same CRITICAL
    const old = oldCopy({ core: true, edits: [['Object.freeze([])', 'Object.freeze([/^src\\/core\\//])']] });
    const plain = (r) => lines(r).filter((l) => l.startsWith('REPLAY DIFF') && !l.includes(' INTENDED '));
    const bound = (extra) => bind(FAITHFUL, { bindings: { 'review-gate-core': { CRITICAL: [{ re: '^src/core/' }], ...extra } } });
    bound({ FIX_LINES: 999 });
    const r = await replay(['--old', old], top);
    assert.strictEqual(r.status, 1, `${r.out}${r.err}`);
    assert.deepStrictEqual(plain(r), [`REPLAY DIFF bindings FIX_LINES old=${sha8('40')} new=${sha8('999')}`], r.out);
    const j = await replay(['--old', old, '--json'], top);
    assert.strictEqual(j.status, 1, j.err);
    const fix = JSON.parse(j.out).diffs.filter((d) => d.merge === 'bindings');
    assert.deepStrictEqual(fix.map((d) => [d.field, d.intended, d.oldText, d.newText]), [['FIX_LINES', null, '40', '999']]);
    bound({ FIX_LINES: 40 });
    const same = await replay(['--old', old], top);
    assert.strictEqual(same.status, 0, `${same.out}${same.err}`);
    assert.deepStrictEqual(lines(same).filter((l) => l.startsWith('REPLAY DIFF bindings ')), [], same.out);
    bound({ NOTES: 'docs/x.md' });
    const notes = await replay(['--old', old, '--json'], top);
    assert.strictEqual(notes.status, 1, notes.err);
    const nd = JSON.parse(notes.out).diffs.filter((d) => !d.intended);
    assert.deepStrictEqual(nd.map((d) => [d.merge, d.field, d.oldText, d.newText]), [['bindings', 'NOTES', '"docs/harness/upstream-notes.md"', '"docs/x.md"']]);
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
      `REPLAY SKIP cells landing (old core has no landing; ${DIFFERS})`,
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
    assert.deepStrictEqual(data.skipped, [{ half: 'cells landing', missing: ['landing'], core: 'differs' }]);
    assert.strictEqual(data.same, DECIDE + BOUND + 6);
    assert.deepStrictEqual(data.diffs.filter((d) => d.merge === 'cells'), []);
  });

  await test('an old core without STAKES: REPLAY SKIP cells decide, every landing cell and the bindings compared, exit 0', async () => {
    bind(FAITHFUL);
    const r = await replay(['--old', oldCopy({ core: true, edits: [['export const STAKES = ', 'const STAKES = ']] })], top);
    assert.strictEqual(r.status, 0, `${r.out}${r.err}`);
    const got = lines(r);
    assert.match(got[0], /^REPLAY SKIP gates \(.*\/scripts\/run-gates\.sh not found\)$/);
    assert.deepStrictEqual(got.slice(1), [`REPLAY SKIP cells decide (old core has no STAKES; ${DIFFERS})`, `REPLAY SAME ${LANDING + BOUND}`]);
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
      // v7 and v8 shipped the v6 core's bytes unchanged (only SKILL.md moved): the line names the range
      const table = JSON.parse(fs.readFileSync(RELEASES, 'utf8'));
      const hash = crypto.createHash('sha256').update(fs.readFileSync(path.join(old, 'scripts', 'lib', 'review-gate-core.mjs'))).digest('hex');
      assert.deepStrictEqual(Object.keys(table.versions).filter((v) => table.versions[v].cores.includes(hash)), ['6', '7', '8']);
      assert.deepStrictEqual(got.slice(1, 3), [
        'REPLAY SKIP cells decide (old core has no STAKES; core = shipped v6..v8)',
        'REPLAY SKIP cells landing (old core has no landing, isLandingCritical; core = shipped v6..v8)',
      ]);
      assert.ok(!got.some((l) => l.startsWith('REPLAY DIFF cells ')), r.out);
      // the bindings the v6 core ships are each a shipped default: template-default (or guard-additions), exit 0
      assert.deepStrictEqual(got.filter((l) => l.startsWith('REPLAY DIFF') && !l.includes(' INTENDED ')), [], r.out);
      assert.strictEqual(r.status, 0, r.out);
      // the bindings: each list the v6 core exports, compared once (a SAME or a bindings DIFF)
      const { boundLists } = await import(pathToFileURL(MATRIX).href);
      const v6 = boundLists(await import(pathToFileURL(path.join(old, 'scripts', 'lib', 'review-gate-core.mjs')).href));
      const names = Object.keys(v6).filter((k) => k !== 'TRIGGERS').length + Object.keys(v6.TRIGGERS || {}).length;
      const j = await replay(['--old', old, '--json'], top);
      const data = JSON.parse(j.out);
      assert.deepStrictEqual(data.diffs.filter((d) => d.merge !== 'bindings'), [], j.out);
      assert.strictEqual(data.same + data.diffs.length, names, j.out);
      assert.ok(names > 0);
      assert.deepStrictEqual(data.skipped.slice(1).map((s) => s.core), ['shipped v6..v8', 'shipped v6..v8']);
    });

    await test('the v6 core with one comment byte changed: both skip lines say the core differs from every shipped release', async () => {
      bind(FAITHFUL);
      const old = tmp('replay-v6-edited-');
      await releaseCore(V6, old);
      const file = path.join(old, 'scripts', 'lib', 'review-gate-core.mjs');
      const text = fs.readFileSync(file, 'utf8');
      assert.ok(text.startsWith('// '), 'the v6 core opens with a comment');
      const at = text.indexOf('\n') - 1;
      fs.writeFileSync(file, `${text.slice(0, at)}${text[at] === 'x' ? 'y' : 'x'}${text.slice(at + 1)}`);
      const got = lines(await replay(['--old', old], top));
      assert.deepStrictEqual(got.slice(1, 3), [
        `REPLAY SKIP cells decide (old core has no STAKES; ${DIFFERS})`,
        `REPLAY SKIP cells landing (old core has no landing, isLandingCritical; ${DIFFERS})`,
      ]);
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

  console.log('\nharness replay: the release table, template-default and release-v<k>');

  const { skillVersion } = await import(pathToFileURL(path.join(SKILL, 'runtime', 'install', 'copy.mjs')).href);
  const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');
  const readTable = () => JSON.parse(fs.readFileSync(RELEASES, 'utf8'));
  const plainDiff = (l) => l.startsWith('REPLAY DIFF') && !l.includes(' INTENDED ');
  /** An --accept file in a temp dir: `data` as JSON (or `text` as is). */
  const acceptFile = (data, text = null) => {
    const file = path.join(tmp('replay-accept-'), 'accept.json');
    fs.writeFileSync(file, text === null ? `${JSON.stringify(data)}\n` : text);
    return file;
  };
  const NP_FROM = "b('review-gate-core', 'NON_PRODUCTION', [";

  await test("releases.json: the newest entry is the current templates (each bound list and TRIGGERS key, one digest each, and the core's bytes); newest is SKILL.md's version", async () => {
    const table = readTable();
    assert.strictEqual(table.newest, skillVersion(SKILL));
    const j = await cellsOf(CORE);
    const want = {};
    for (const [name, list] of Object.entries(j.bound)) {
      if (name === 'TRIGGERS') for (const [k, v] of Object.entries(list)) want[`TRIGGERS:${k}`] = [sha256(rules.listText(v))];
      else want[name] = [sha256(rules.listText(list))];
    }
    assert.strictEqual(Object.keys(want).length, BOUND);
    const newest = table.versions[String(table.newest)];
    assert.deepStrictEqual(newest.lists, want);
    assert.deepStrictEqual(newest.cores, [sha256(fs.readFileSync(CORE))]);
    assert.strictEqual(newest.cells, undefined, 'the newest entry has no cells');
    assert.ok(Array.isArray(table.versions[String(table.newest - 1)].cells), 'the previous release has cells');
    // the masked code: the working tree core's closure, each [B] region masked (closure.mjs)
    const { maskedClosure, closureDigest } = await import(pathToFileURL(CLOSURE).href);
    const { CORE_REL, worktreeCore } = await import(pathToFileURL(GEN).href);
    const files = await worktreeCore(ROOT);
    const base = path.posix.dirname(CORE_REL);
    assert.deepStrictEqual(newest.masked, [closureDigest(files, base)]);
    const mc = maskedClosure(files, base);
    assert.deepStrictEqual(mc.unreadable, []);
    // no shipped commit went unreadable: every version keeps a masked digest
    for (const [v, e] of Object.entries(table.versions)) assert.ok(Array.isArray(e.masked) && e.masked.length > 0, `v${v} has no masked digest`);
    assert.deepStrictEqual(newest.maskedFiles, Object.fromEntries(Object.entries(mc.shas).map(([k, s]) => [k, [s]])));
    // v7 and v8 shipped the v6 closure unchanged: one masked digest the three share and no other version holds
    const holders = (d) => Object.keys(table.versions).filter((v) => (table.versions[v].masked || []).includes(d));
    const v6 = table.versions['6'].masked;
    assert.strictEqual(v6.length, 1, v6.join(' '));
    assert.deepStrictEqual(holders(v6[0]), ['6', '7', '8']);
  });

  await test('core provenance: every version whose cores hold the hash, as runs of the table\'s version list; skipLine prints exactly those shapes', async () => {
    const { skipLine } = await import(pathToFileURL(path.join(SKILL, 'runtime', 'replay', 'replay.mjs')).href);
    const versions = {};
    for (const v of [3, 4, 5, 6, 7, 9, 10]) versions[v] = { cores: [] };
    for (const v of [3, 4, 9]) versions[v].cores.push('a');
    versions[6].cores.push('b');
    for (const v of [7, 9, 10]) versions[v].cores.push('c');
    const table = { newest: 10, versions };
    assert.strictEqual(rules.coreProvenance('a', table), 'shipped v3..v4, v9');
    assert.strictEqual(rules.coreProvenance('b', table), 'shipped v6');
    assert.strictEqual(rules.coreProvenance('c', table), 'shipped v7..v10', 'v7, v9 and v10 are consecutive in the version list (there is no v8)');
    assert.strictEqual(rules.coreProvenance('d', table), 'differs');
    assert.strictEqual(rules.coreProvenance('a', null), 'unchecked');
    const line = (core) => skipLine({ half: 'cells decide', missing: ['STAKES'], core });
    assert.strictEqual(line('shipped v6..v8'), 'REPLAY SKIP cells decide (old core has no STAKES; core = shipped v6..v8)');
    assert.strictEqual(line('shipped v3..v4, v9'), 'REPLAY SKIP cells decide (old core has no STAKES; core = shipped v3..v4, v9)');
    assert.strictEqual(line('shipped v6'), 'REPLAY SKIP cells decide (old core has no STAKES; core = shipped v6)');
    for (const bad of ['shipped v6..', 'shipped v6, ', 'shipped 6', 'shipped v6..v8; x', 'v6', null]) assert.strictEqual(line(bad), 'REPLAY SKIP cells decide (old core has no STAKES)', String(bad));
    // the real table: each core hash and the versions that hold it
    const real = readTable();
    const byHash = new Map();
    for (const [v, e] of Object.entries(real.versions)) for (const h of e.cores) byHash.set(h, [...(byHash.get(h) || []), v]);
    const shared = [...byHash.entries()].filter(([, vs]) => vs.length > 1).map(([h]) => rules.coreProvenance(h, real));
    console.log(`    (real core hashes held by more than one version: ${shared.join('; ') || 'none'}; split runs: ${shared.filter((s) => s.includes(',')).length})`);
  });

  await test('F-19: releaseVersion puts release-v<k> in force only for an old core whose masked code is one v<k> shipped; a claim outside that is refused with the files that differ', async () => {
    const files = (core, host) => ({ 'core.mjs': [core], 'host.mjs': [host] });
    const table = {
      newest: 14,
      versions: {
        10: { cells: ['c1'], masked: ['A'], maskedFiles: files('a1', 'h1') },
        11: { cells: ['c1', 'c2'], masked: ['A'], maskedFiles: files('a1', 'h1') },
        12: { cells: ['c1', 'c2', 'c3'], masked: ['B', 'B2'], maskedFiles: { 'core.mjs': ['a2', 'a3'], 'host.mjs': ['h1', 'h2'] } },
        14: { masked: ['N'], maskedFiles: files('n1', 'n2') },
      },
    };
    const golden = { outcomes: {}, decide: {}, landing: {} };
    const at = 'scripts/lib';
    const A = { digest: 'A', shas: { 'core.mjs': 'a1', 'host.mjs': 'h1' }, unreadable: [], at };
    const rv = (o) => {
      const r = rules.releaseVersion({ table, golden, ...o });
      return r && r.cells ? { version: r.version, source: r.source, cells: [...r.cells].sort() } : r;
    };
    // FX7 (f) F4: the code refusal ends with the old closure's digest
    const not12 = (source, list, what, core) => ({ refused: `release-v12 ${source} not in force: the old core's code is not v12's: ${list}; ${what}; core ${core}` });
    // a flag k in M is in force
    assert.deepStrictEqual(rv({ flag: 11, oldClosure: A }), { version: 11, source: 'flag', cells: ['c1', 'c2'] });
    // a claim outside M: refused, the runs of M named
    assert.deepStrictEqual(rv({ flag: 12, oldClosure: A }), not12('flag', 'scripts/lib/core.mjs', 'it is shipped v10..v11', 'A'));
    assert.deepStrictEqual(rv({ manifest: { skillVersion: 12 }, oldClosure: A }), not12('manifest', 'scripts/lib/core.mjs', 'it is shipped v10..v11', 'A'));
    assert.deepStrictEqual(rv({ manifest: { skillVersion: '12' }, oldClosure: A }), not12('manifest', 'scripts/lib/core.mjs', 'it is shipped v10..v11', 'A'));
    // the best match picks from M only: v12 holds more of the old cells but is not M's
    assert.deepStrictEqual(rv({ oldDigests: ['c1', 'c2', 'c3'], oldClosure: A }), { version: 11, source: 'best-match', cells: ['c1', 'c2'] });
    assert.deepStrictEqual(rv({ oldDigests: ['c3'], oldClosure: A }), null, 'no cell of M matches: none');
    assert.deepStrictEqual(rv({ oldDigests: ['c1', 'c2', 'c3'], oldClosure: { ...A, digest: 'Z' } }), null, 'M empty: none');
    // a changed key, a missing key, both, and every file shipped by v12 but by no one v12 commit together
    const old = (shas, digest = 'X') => ({ digest, shas, unreadable: [], at });
    assert.deepStrictEqual(rv({ flag: 12, oldClosure: old({ 'core.mjs': 'a2', 'host.mjs': 'zz' }) }), not12('flag', 'scripts/lib/host.mjs', 'it differs from every shipped release', 'X'));
    assert.deepStrictEqual(rv({ flag: 12, oldClosure: old({ 'core.mjs': 'a2' }) }), not12('flag', 'scripts/lib/host.mjs missing', 'it differs from every shipped release', 'X'));
    assert.deepStrictEqual(rv({ flag: 12, oldClosure: old({ 'core.mjs': 'zz', 'extra.mjs': 'e1' }) }), not12('flag', 'scripts/lib/core.mjs, scripts/lib/extra.mjs, scripts/lib/host.mjs missing', 'it differs from every shipped release', 'X'));
    assert.deepStrictEqual(rv({ flag: 12, oldClosure: old({ 'core.mjs': 'a2', 'host.mjs': 'h2' }) }), not12('flag', 'scripts/lib/core.mjs, scripts/lib/host.mjs (no v12 commit shipped them together)', 'it differs from every shipped release', 'X'));
    // v12's own closure: in force
    assert.deepStrictEqual(rv({ manifest: { skillVersion: 12 }, oldClosure: old({ 'core.mjs': 'a2', 'host.mjs': 'h1' }, 'B2') }), { version: 12, source: 'manifest', cells: ['c1', 'c2', 'c3'] });
    // a [B] block that holds more than values: no digest, refused with the files that hold it
    const unread = { digest: null, shas: { 'core.mjs': 'a2', 'host.mjs': 'h1' }, unreadable: ['core.mjs'], at };
    assert.deepStrictEqual(rv({ flag: 12, oldClosure: unread }), { refused: "release-v12 flag not in force: the old core's [B] block holds more than values: scripts/lib/core.mjs" });
    // the rule's own bounds come first: k >= newest - 1 is none, never a refusal
    assert.deepStrictEqual(rv({ flag: 13, oldClosure: A }), null);
    assert.deepStrictEqual(rv({ manifest: { skillVersion: 14 }, oldClosure: A }), null);
    // maskedProvenance: runs over `masked`, as coreProvenance's over `cores`
    assert.strictEqual(rules.maskedProvenance('A', table), 'shipped v10..v11');
    assert.strictEqual(rules.maskedProvenance('Q', table), 'differs');
    const real = readTable();
    assert.strictEqual(rules.maskedProvenance(real.versions['6'].masked[0], real), 'shipped v6..v8');
    // FX7 (b): a closure with a linked file has no digest and is refused naming the files, before the [B] reason
    const linked = { digest: null, shas: { 'core.mjs': 'a2', 'host.mjs': 'h1' }, unreadable: ['core.mjs'], linked: ['core.mjs', 'host.mjs'], at };
    assert.deepStrictEqual(rv({ manifest: { skillVersion: 12 }, oldClosure: linked }), { refused: "release-v12 manifest not in force: the old core's closure has a linked file: scripts/lib/core.mjs, scripts/lib/host.mjs" });
    // FX7 (f) F3: an accepted digest stands in for versions[k].masked for k only (source accepted); the rule's other bounds stand
    const D = 'd'.repeat(64);
    const accepted = { version: 12, core: D };
    assert.deepStrictEqual(rv({ manifest: { skillVersion: 12 }, oldClosure: old({ 'core.mjs': 'zz' }, D), accepted }), { version: 12, source: 'accepted', cells: ['c1', 'c2', 'c3'] });
    assert.strictEqual(rules.releaseVersion({ table, golden, flag: 12, oldClosure: old({ 'core.mjs': 'zz' }, D), accepted }).core, D);
    assert.deepStrictEqual(rv({ manifest: { skillVersion: 12 }, oldClosure: old({ 'core.mjs': 'a2' }, 'X'), accepted }), not12('manifest', 'scripts/lib/host.mjs missing', 'it differs from every shipped release', 'X'));
    assert.deepStrictEqual(rv({ manifest: { skillVersion: 11 }, oldClosure: old({ 'core.mjs': 'zz' }, D), accepted }).refused.startsWith('release-v11 manifest not in force'), true);
    assert.deepStrictEqual(rv({ manifest: { skillVersion: 13 }, oldClosure: old({ 'core.mjs': 'zz' }, D), accepted: { version: 13, core: D } }), null);
    assert.deepStrictEqual(rules.releaseVersion({ table, golden: null, manifest: { skillVersion: 12 }, oldClosure: old({ 'core.mjs': 'zz' }, D), accepted }), null);
  });

  await test('FX7 (f) F2: an --accept file is in force only when it reads, names the claimed release and the old closure\'s digest; diffLine and releaseLine show ACCEPTED and accepted', async () => {
    const D = 'a'.repeat(64);
    const good = { schema: 1, release: 'v12', core: D, diffs: ['REPLAY DIFF bindings CRITICAL old=1 new=2'], why: 'reviewed' };
    const text = (o) => JSON.stringify(o);
    const verdict = (t, claim, digest = D) => {
      const r = rules.acceptance(t, claim, digest);
      return r.accept ? { version: r.accept.version, core: r.accept.core, diffs: [...r.accept.diffs] } : r;
    };
    assert.deepStrictEqual(verdict(text(good), 12), { version: 12, core: D, diffs: good.diffs });
    const unreadable = { why: 'unreadable' };
    for (const [label, t] of [
      ['no file', null], ['not JSON', '{ "schema": 1'], ['an array', '[]'], ['an extra key', text({ ...good, more: 1 })], ['a missing key', text({ schema: 1, release: 'v12', core: D, diffs: [] })],
      ['schema 2', text({ ...good, schema: 2 })], ['release 12', text({ ...good, release: '12' })], ['release v0', text({ ...good, release: 'v0' })], ['release v1000', text({ ...good, release: 'v1000' })],
      ['an upper-case core', text({ ...good, core: D.toUpperCase() })], ['a short core', text({ ...good, core: D.slice(1) })], ['diffs not an array', text({ ...good, diffs: 'x' })],
      ['a diffs entry ending ACCEPTED', text({ ...good, diffs: ['REPLAY DIFF bindings CRITICAL old=1 new=2 ACCEPTED'] })],
      ['a diffs entry with INTENDED', text({ ...good, diffs: ['REPLAY DIFF bindings GUARDS old=1 new=2 INTENDED guard-additions'] })],
      ['a diffs entry with a LF', text({ ...good, diffs: ['REPLAY DIFF bindings CRITICAL old=1\nnew=2'] })], ['a diffs entry with a CR', text({ ...good, diffs: [`REPLAY DIFF x${String.fromCharCode(13)}`] })],
      ['a diffs entry that is no DIFF line', text({ ...good, diffs: ['REPLAY SAME 3'] })], ['an empty why', text({ ...good, why: '' })], ['a why that is no string', text({ ...good, why: 1 })],
      // FX7 adversarial A F-3: an abort line (a comparison that never ran) is never accepted
      ...['cells old old=error new=ok', 'cells new old=ok new=error', 'gates parse old=no-markers new=-', '0123456789ab checkout old=- new=error', '0123456789ab run old=ok new=exit2', 'merges clone old=- new=error', 'merges rev-list old=main new=error']
        .map((l) => [`the abort line ${l}`, text({ ...good, diffs: [`REPLAY DIFF ${l}`] })]),
    ]) assert.deepStrictEqual(verdict(t, 12), unreadable, label);
    assert.deepStrictEqual(verdict(text({ ...good, diffs: ['REPLAY DIFF cells a:b old=x new=y'] }), 12).diffs, ['REPLAY DIFF cells a:b old=x new=y'], 'a cell DIFF is accepted');
    // the claim: the --release flag's k, else the manifest's skillVersion (as chooseRelease reads it)
    assert.strictEqual(rules.claimedRelease(12, { skillVersion: 14 }), 12);
    assert.strictEqual(rules.claimedRelease(null, { skillVersion: '12' }), 12);
    assert.strictEqual(rules.claimedRelease(null, { skillVersion: 'x' }), null);
    assert.strictEqual(rules.claimedRelease(null, null), null);
    const v11 = text({ ...good, release: 'v11' });
    assert.deepStrictEqual(verdict(v11, rules.claimedRelease(null, { skillVersion: 12 })), { why: 'release v11 does not match the manifest/flag' }, 'manifest 12');
    assert.deepStrictEqual(verdict(v11, rules.claimedRelease(12, { skillVersion: 11 })), { why: 'release v11 does not match the manifest/flag' }, '--release 12');
    assert.deepStrictEqual(verdict(text(good), null), { why: 'release v12 does not match the manifest/flag' }, 'no claim');
    assert.deepStrictEqual(verdict(text(good), 12, 'b'.repeat(64)), { why: 'core differs from the accepted one' });
    assert.deepStrictEqual(verdict(text(good), 12, null), { why: 'core differs from the accepted one' }, 'no digest');
    const { diffLine, releaseLine } = await import(pathToFileURL(path.join(SKILL, 'runtime', 'replay', 'replay.mjs')).href);
    const d = { merge: 'bindings', field: 'CRITICAL', old: '1', new: '2', intended: null };
    assert.strictEqual(diffLine(d), 'REPLAY DIFF bindings CRITICAL old=1 new=2');
    assert.strictEqual(diffLine({ ...d, accepted: true }), 'REPLAY DIFF bindings CRITICAL old=1 new=2 ACCEPTED');
    assert.strictEqual(releaseLine({ version: 12, source: 'accepted', core: D }), `REPLAY RELEASE v12 accepted ${D.slice(0, 12)}`);
    assert.strictEqual(releaseLine({ version: 12, source: 'manifest' }), 'REPLAY RELEASE v12 manifest');
  });

  await test('runCaptured decodes UTF-8 across chunks: a character split between two writes is one character', async () => {
    const { runCaptured } = await import(pathToFileURL(path.join(SKILL, 'runtime', 'replay', 'child.mjs')).href);
    const script = "const [a, b] = [Buffer.from([0xe2, 0x86]), Buffer.from([0x92, 0x0a])]; process.stdout.write(a); process.stderr.write(a); setTimeout(() => { process.stdout.write(b); process.stderr.write(b); }, 300);";
    const r = await runCaptured(process.execPath, ['-e', script], { cwd: HOME, env: { PATH: process.env.PATH }, timeoutMs: 20000 });
    const arrow = `${String.fromCharCode(0x2192)}\n`; // the outcome texts' arrow, written in ASCII
    assert.deepStrictEqual([r.code, r.out, r.err], [0, arrow, arrow]);
  });

  // a copy of the skill, run from the copy: its own releases.json is the only table it reads
  const COPY = path.join(tmp('replay-copy-'), 'harness-bootstrap');
  fs.cpSync(SKILL, COPY, { recursive: true });
  const COPY_HARNESS = path.join(COPY, 'runtime', 'harness.mjs');
  const COPY_TABLE = path.join(COPY, 'runtime', 'replay', 'releases.json');
  const BROKEN = [['{ "about": "cut off', 'releases.json does not parse'], [`${JSON.stringify({ about: 'no versions', newest: skillVersion(SKILL) })}\n`, 'releases.json has no versions']];

  await test('template-default on a synthetic table: an old default some version shipped and the new one the newest ships is INTENDED; a list no version shipped, or a new list only an older version shipped, is a plain DIFF', async () => {
    bind(FAITHFUL);
    const table = readTable();
    const N = table.newest;
    const L = oldCopy({ core: true, edits: [[NP_FROM, `${NP_FROM}/^ledger\\//, `]] });
    const L2 = oldCopy({ core: true, edits: [[NP_FROM, `${NP_FROM}/^ledger\\//, /^shop\\//, `]] });
    const dL = rules.listDigest((await cellsOf(path.join(L, 'scripts', 'lib', 'review-gate-core.mjs'))).bound.NON_PRODUCTION);
    const dNow = rules.listDigest((await cellsOf(CORE)).bound.NON_PRODUCTION);
    assert.notStrictEqual(dL, dNow);
    const newest = table.versions[String(N)];
    const synth = (older, newestNp) => `${JSON.stringify({ about: 'a synthetic table', newest: N, versions: { [N - 2]: { commits: [], cores: [], lists: { NON_PRODUCTION: older } }, [N]: { ...newest, lists: { ...newest.lists, NON_PRODUCTION: newestNp } } } }, null, 2)}\n`;
    const np = (r) => lines(r).filter((l) => l.startsWith('REPLAY DIFF bindings NON_PRODUCTION '));
    const diffAt = `REPLAY DIFF bindings NON_PRODUCTION old=${dL.slice(0, 8)} new=${dNow.slice(0, 8)}`;
    try {
      fs.writeFileSync(COPY_TABLE, synth([dL], [dNow]));
      const a = await replay(['--old', L], top, COPY_HARNESS);
      assert.strictEqual(a.status, 0, a.out);
      assert.deepStrictEqual(lines(a).slice(1), [`${diffAt} INTENDED template-default`, `REPLAY SAME ${CELLS + BOUND - 1}`]);
      const b = await replay(['--old', L2], top, COPY_HARNESS);
      assert.strictEqual(b.status, 1, b.out);
      assert.strictEqual(np(b).length, 1, b.out);
      assert.ok(plainDiff(np(b)[0]), b.out);
      fs.writeFileSync(COPY_TABLE, synth([dL, dNow], []));
      const c = await replay(['--old', L], top, COPY_HARNESS);
      assert.strictEqual(c.status, 1, c.out);
      assert.deepStrictEqual(np(c), [diffAt]);
      // the shipped table: L is no version's default
      fs.copyFileSync(RELEASES, COPY_TABLE);
      const d = await replay(['--old', L], top, COPY_HARNESS);
      assert.strictEqual(d.status, 1, d.out);
      assert.deepStrictEqual(np(d), [diffAt]);
    } finally {
      if (fs.existsSync(RELEASES)) fs.copyFileSync(RELEASES, COPY_TABLE);
    }
  });

  await test('a broken release table (no parse, no versions): REPLAY SKIP releases (<why>), template-default does not fire, and a cells skip line says the core is unchecked', async () => {
    bind(FAITHFUL);
    const stakesOff = oldCopy({ core: true, edits: [['export const STAKES = ', 'const STAKES = ']] });
    const L = oldCopy({ core: true, edits: [[NP_FROM, `${NP_FROM}/^ledger\\//, `]] });
    try {
      for (const [text, why] of BROKEN) {
        fs.writeFileSync(COPY_TABLE, text);
        const r = await replay(['--old', stakesOff], top, COPY_HARNESS);
        assert.strictEqual(r.status, 0, r.out);
        assert.deepStrictEqual(lines(r).filter((l) => /^REPLAY SKIP (releases|cells) /.test(l)), [`REPLAY SKIP releases (${why})`, 'REPLAY SKIP cells decide (old core has no STAKES; core unchecked: no release table)']);
        const j = await replay(['--old', stakesOff, '--json'], top, COPY_HARNESS);
        const data = JSON.parse(j.out);
        assert.deepStrictEqual(data.skipped.filter((s) => s.half !== 'gates'), [{ half: 'releases', why }, { half: 'cells decide', missing: ['STAKES'], core: 'unchecked' }]);
        assert.strictEqual(data.release, null);
        // a table that does not read gives more DIFFs, never fewer: an old default is never template-default
        const t = await replay(['--old', L], top, COPY_HARNESS);
        assert.strictEqual(t.status, 1, t.out);
        assert.ok(lines(t).some((l) => l.startsWith('REPLAY DIFF bindings NON_PRODUCTION ') && plainDiff(l)), t.out);
      }
    } finally {
      if (fs.existsSync(RELEASES)) fs.copyFileSync(RELEASES, COPY_TABLE);
    }
  });

  console.log('\nharness replay: the release table generator');

  // never skipped: on a shallow clone or with no main (nor origin/main) it fails with the generator's refusal
  await test('releases-gen.mjs (no --write) prints releases.json byte for byte', async () => {
    const r = await runGroup(process.execPath, [GEN], { cwd: ROOT, timeoutMs: 600000 });
    assert.strictEqual(r.status, 0, `releases-gen exit ${r.status}: ${r.err}`);
    console.log(`    (releases-gen: ${r.err.trim().split('\n').join(' | ')})`);
    assert.ok(r.out === fs.readFileSync(RELEASES, 'utf8'), 'releases.json is not what releases-gen.mjs prints: run it with --write');
  });

  // a fixture history (shop): the skill copied into a temp repo; the copy's generator finds that repo
  // from its own path. Commits: 1 the previous version with the template core, 2 the same version with
  // FIX_LINES 5 (the cold-and-critical P1 fix cells cross it), 2b the host core only (a comment: HOSTS
  // is no matrix input, so 2b is read and changes no cell), 3 the working tree's version
  const N = skillVersion(SKILL);
  const PREV = String(N - 1);
  const GEN_REL = path.join('skills', 'harness-bootstrap', 'runtime', 'replay', 'releases-gen.mjs');
  const genIn = (top, args = []) => runGroup(process.execPath, [path.join(top, GEN_REL), ...args], { cwd: top, timeoutMs: 600000 });
  const refusal = (why) => `releases-gen: needs full history and main (${why})\n`;
  const FIX = tmp('replay-gen-');
  let fixture = null;
  const makeFixture = async () => {
    const shop = path.join(FIX, 'shop');
    const skillIn = path.join(shop, 'skills', 'harness-bootstrap');
    fs.mkdirSync(path.dirname(skillIn), { recursive: true });
    fs.cpSync(SKILL, skillIn, { recursive: true });
    const libIn = path.join(skillIn, 'templates', 'scripts', 'lib');
    const skillMd = path.join(skillIn, 'SKILL.md');
    const mdNow = fs.readFileSync(skillMd, 'utf8');
    const core1 = fs.readFileSync(path.join(libIn, 'review-gate-core.mjs'));
    const core2 = Buffer.from(onceIn(core1.toString('utf8'), "b('review-gate-core', 'FIX_LINES', 40)", "b('review-gate-core', 'FIX_LINES', 5)"));
    await git(shop, 'init', '-q', '-b', 'main');
    const commit = async (msg) => {
      await git(shop, 'add', '-A');
      await git(shop, 'commit', '-q', '-m', msg);
      return (await git(shop, 'rev-parse', 'HEAD')).slice(0, 8);
    };
    fs.writeFileSync(skillMd, onceIn(mdNow, `\n  version: ${N}\n`, `\n  version: ${PREV}\n`));
    const c1 = await commit(`shop: v${PREV}, the template core`);
    fs.writeFileSync(path.join(libIn, 'review-gate-core.mjs'), core2);
    const c2 = await commit(`shop: v${PREV}, FIX_LINES 5`);
    fs.appendFileSync(path.join(libIn, 'harness-host-core.mjs'), '// a follow-up release that changes the host core only\n');
    const c2b = await commit(`shop: v${PREV}, the host core only`);
    fs.writeFileSync(skillMd, mdNow);
    const c3 = await commit(`shop: v${N}`);
    const gen = await genIn(shop);
    return { shop, core1, core2, c1, c2, c2b, c3, gen };
  };
  const fixtureOf = async () => fixture || (fixture = await makeFixture());
  const tableOf = (gen) => {
    assert.strictEqual(gen.status, 0, `releases-gen exit ${gen.status}: ${gen.err}`);
    return JSON.parse(gen.out);
  };
  const cloneOf = async (name, ...args) => {
    const f = await fixtureOf();
    const dst = path.join(FIX, name);
    await git(FIX, 'clone', '-q', ...args, pathToFileURL(f.shop).href, dst);
    return dst;
  };

  try {
    await test(`releases-gen: one version, two cores (fixture): versions['${PREV}'] holds both cores' sha256, both commits and the union of their cells`, async () => {
      const f = await fixtureOf();
      const table = tableOf(f.gen);
      assert.strictEqual(table.newest, N);
      assert.deepStrictEqual(Object.keys(table.versions), [PREV, String(N)]);
      assert.deepStrictEqual(table.versions[String(N)].commits, ['worktree']);
      assert.ok(f.gen.err.includes(`releases-gen: skipped ${f.c3} (v${N}, replaced by the working tree)\n`), f.gen.err);
      const e = table.versions[PREV];
      assert.deepStrictEqual(e.cores, [sha256(f.core1), sha256(f.core2)].sort());
      assert.ok(e.commits.includes(f.c1) && e.commits.includes(f.c2), e.commits.join(' '));
      // each core's cells, in a child: the two cores beside the template's imports
      const side = async (name, bytes) => {
        const d = path.join(FIX, name);
        for (const file of ['bindings.mjs', 'harness-host-core.mjs']) write(d, file, fs.readFileSync(path.join(LIB, file)));
        write(d, 'review-gate-core.mjs', bytes);
        return cellsOf(path.join(d, 'review-gate-core.mjs'));
      };
      const one = await side('core-1', f.core1);
      const two = await side('core-2', f.core2);
      const digests = (s) => Object.entries(s.cells).map(([k, c]) => rules.cellDigest(k, rules.words(s.outcomes, c)));
      const changed = Object.keys(one.cells).filter((k) => rules.words(one.outcomes, one.cells[k]) !== rules.words(two.outcomes, two.cells[k]));
      assert.ok(changed.length > 0, 'FIX_LINES 5 changes no cell');
      const k = changed[0];
      assert.ok(e.cells.includes(rules.cellDigest(k, rules.words(one.outcomes, one.cells[k]))), `${k}: commit 1's outcome`);
      assert.ok(e.cells.includes(rules.cellDigest(k, rules.words(two.outcomes, two.cells[k]))), `${k}: commit 2's outcome`);
      assert.deepStrictEqual(e.cells, [...new Set([...digests(one), ...digests(two)])].sort());
      console.log(`    (FIX_LINES 5 changes ${changed.length} cells, e.g. ${k})`);
    });

    await test(`releases-gen reads the commits that change only a module the core imports: the host-core-only commit is in versions['${PREV}'].commits`, async () => {
      const f = await fixtureOf();
      const table = tableOf(f.gen);
      assert.deepStrictEqual(table.versions[PREV].commits, [f.c2b, f.c2, f.c1]);
    });

    await test('releases-gen refuses a shallow clone: exit 2, one line (shallow clone)', async () => {
      const dst = await cloneOf('shallow', '--depth', '1');
      const r = await genIn(dst);
      assert.deepStrictEqual([r.status, r.out, r.err], [2, '', refusal('shallow clone')]);
    });

    await test('releases-gen refuses with no main or origin/main ref (a trunk-only fixture, and an explicit --ref that does not resolve): exit 2, one line', async () => {
      const dst = await cloneOf('trunk');
      await git(dst, 'remote', 'remove', 'origin');
      await git(dst, 'checkout', '-q', '-b', 'trunk');
      await git(dst, 'branch', '-q', '-D', 'main');
      const r = await genIn(dst);
      assert.deepStrictEqual([r.status, r.out, r.err], [2, '', refusal('no main or origin/main ref')]);
      const f = await fixtureOf();
      const n = await genIn(f.shop, ['--ref', 'nope']);
      assert.deepStrictEqual([n.status, n.out, n.err], [2, '', refusal('no main or origin/main ref')]);
    });

    await test('releases-gen with origin/main only (no local main): generates, the same table as the fixture itself', async () => {
      const dst = await cloneOf('origin-only');
      await git(dst, 'checkout', '-q', '-b', 'work');
      await git(dst, 'branch', '-q', '-D', 'main');
      const r = await genIn(dst);
      assert.strictEqual(r.status, 0, `releases-gen exit ${r.status}: ${r.err}`);
      const f = await fixtureOf();
      assert.ok(r.out === f.gen.out, 'the origin/main table differs from the fixture\'s');
    });
  } finally {
    fs.rmSync(FIX, { recursive: true, force: true });
  }

  // the cases on ecc-js history: the shipped v11, v12 and v13 cores
  const HISTORY = ['fc58853a', 'fd630910', '796e7ff3'];
  const shallow = (await runGroup('git', ['rev-parse', '--is-shallow-repository'], { cwd: ROOT })).out.trim() === 'true';
  const hasMain = (await runGroup('git', ['rev-parse', '--verify', '--quiet', 'main^{commit}'], { cwd: ROOT })).status === 0;
  let noHistory = shallow ? 'a full clone' : hasMain ? null : 'a main branch';
  for (const c of HISTORY) if (!noHistory && !(await hasCommit(c))) noHistory = c;
  if (noHistory) console.log(`    (skipped: the release-table cases need ecc-js history; ${noHistory} is missing)`);
  else {
    try {
      // a report, not a test: each field whose lists differ across versions, with those versions
      const by = {};
      for (const [v, e] of Object.entries(readTable().versions)) for (const [f, ds] of Object.entries(e.lists || {})) for (const d of ds) ((by[f] ||= {})[d] ||= []).push(`v${v}`);
      const multi = Object.entries(by).filter(([, m]) => Object.keys(m).length > 1).map(([f, m]) => `${f} ${Object.values(m).map((vs) => vs.join(',')).join(' / ')}`);
      console.log(`    (release lists with more than one digest: ${multi.join('; ') || 'none'})`);
    } catch (e) {
      console.log(`    (release lists report: ${e.message})`);
    }

    await test('the static guard: the shipped v13 core against the runtime has no DIFF without INTENDED and no release rule, with its manifest (13) and without', async () => {
      bind(FAITHFUL);
      const old = tmp('replay-v13-');
      await releaseCore('796e7ff3', old);
      for (const withManifest of [true, false]) {
        fs.rmSync(path.join(old, '.agents'), { recursive: true, force: true });
        if (withManifest) manifest(old, 13);
        const r = await replay(['--old', old], top);
        const got = lines(r);
        assert.deepStrictEqual(got.filter(plainDiff), [], `manifest ${withManifest}`);
        assert.deepStrictEqual(got.filter((l) => l.startsWith('REPLAY RELEASE')), [], `manifest ${withManifest}`);
        assert.deepStrictEqual([r.status, r.err], [0, ''], `manifest ${withManifest}`);
        assert.match(got[got.length - 1], /^REPLAY SAME [0-9]+$/);
      }
    });

    const v12Old = tmp('replay-v12-');
    await test('the shipped v12 core: REPLAY RELEASE v12 manifest | best-match | flag just before REPLAY SAME, every DIFF INTENDED, exit 0', async () => {
      bind(FAITHFUL);
      await releaseCore('fd630910', v12Old);
      for (const [sv, extra, source] of [[12, [], 'manifest'], [null, [], 'best-match'], [null, ['--release', '12'], 'flag']]) {
        fs.rmSync(path.join(v12Old, '.agents'), { recursive: true, force: true });
        if (sv !== null) manifest(v12Old, sv);
        const r = await replay(['--old', v12Old, ...extra], top);
        const got = lines(r);
        assert.deepStrictEqual(got.filter(plainDiff), [], source);
        assert.deepStrictEqual(got.slice(-2, -1), [`REPLAY RELEASE v12 ${source}`]);
        assert.match(got[got.length - 1], /^REPLAY SAME [0-9]+$/);
        assert.deepStrictEqual([r.status, r.err], [0, ''], source);
        if (source === 'manifest') console.log(`    (v12: ${got.filter((l) => l.endsWith(' INTENDED release-v12')).length} cells INTENDED release-v12, ${got[got.length - 1]})`);
      }
      manifest(v12Old, 12);
      const data = JSON.parse((await replay(['--old', v12Old, '--json'], top)).out);
      assert.deepStrictEqual(data.release, { version: 12, source: 'manifest' });
      assert.ok(data.diffs.some((d) => d.intended === 'release-v12'));
    });

    // the cells the shipped v12 core gives release-v12 (manifest 12), as `<merge> <field>`
    let v12ReleaseCells = null;
    const releaseCellsOfV12 = async () => {
      if (v12ReleaseCells) return v12ReleaseCells;
      if (!fs.existsSync(path.join(v12Old, 'scripts', 'lib', 'review-gate-core.mjs'))) await releaseCore('fd630910', v12Old);
      manifest(v12Old, 12);
      bind(FAITHFUL);
      const base = JSON.parse((await replay(['--old', v12Old, '--json'], top)).out);
      v12ReleaseCells = base.diffs.filter((d) => d.intended === 'release-v12').map((d) => `${d.merge} ${d.field}`).sort();
      assert.strictEqual(v12ReleaseCells.length, 136);
      return v12ReleaseCells;
    };
    // FX7 (f) F4: the code refusal ends with the old closure's masked digest
    const refused12 = (source, list, core, what = 'it differs from every shipped release') => `REPLAY SKIP releases (release-v12 ${source} not in force: the old core's code is not v12's: ${list}; ${what}; core ${core})`;
    /** The old dir's core closure, masked, as replay reads it (closure.mjs walkImports and maskedClosure under scripts/lib). */
    const closureOf = async (dir) => {
      const { maskedClosure, walkImports } = await import(pathToFileURL(CLOSURE).href);
      const files = await walkImports('scripts/lib/review-gate-core.mjs', (p) => (fs.existsSync(path.join(dir, p)) ? fs.readFileSync(path.join(dir, p)) : null));
      return maskedClosure(files, 'scripts/lib');
    };
    const releasesSkips = (r) => lines(r).filter((l) => l.startsWith('REPLAY SKIP releases'));

    await test('F-19: a v12 core with one decide cell routed to its v11 outcome, manifest 12 or --release 12: release-v12 is refused (its code is not v12\'s), the edited cell and the 136 release-v12 cells are DIFFs without INTENDED, exit 1', async () => {
      const want136 = await releaseCellsOfV12();
      bind(FAITHFUL);
      const old = tmp('replay-v12-edited-');
      const v12 = await cellsOf(await releaseCore('fd630910', old, 'v12'));
      const v11 = await cellsOf(await releaseCore('fc58853a', old, 'v11'));
      const now = await cellsOf(CORE);
      const v12Cells = new Set(readTable().versions['12'].cells);
      const text = (side, key) => rules.words(side.outcomes, side.cells[key] ?? rules.ABSENT);
      const v11Side = (key) => ({ cells: { [key]: v11.cells[key] }, outcomes: v11.outcomes });
      // archetypes whose file paths alone name them
      const PATHS = { cold: ['src/ui/panel.tsx'], 'critical-money': ['src/core/payment.ts'], docs: ['docs/a.md'], instruction: ['.claude/rules/x.md'], guard: ['.githooks/pre-commit'], harness: ['scripts/retro.mjs'], 'cold-and-critical': ['src/ui/panel.tsx', 'src/core/engine.ts'] };
      const key = Object.keys(v11.cells).sort().find((k) => {
        const p = k.split(' ');
        if (p.length !== 6 || p[0] !== 'decide' || p[2] === 'fix' || !PATHS[p[5]] || !(k in v12.cells) || !(k in now.cells)) return false;
        const t = text(v11, k);
        return t !== text(v12, k) && t !== text(now, k) && rules.cellRule(k, v11Side(k), now) === null;
      });
      assert.ok(key, 'no decide cell where the v11 outcome differs from the v12 and the runtime ones with no v14 rule');
      const v11Text = text(v11, key);
      // the three facts, and the table's: the v11 outcome is not a v12 one
      assert.notStrictEqual(v11Text, text(v12, key));
      assert.notStrictEqual(v11Text, text(now, key));
      assert.strictEqual(rules.cellRule(key, v11Side(key), now), null);
      assert.ok(!v12Cells.has(rules.cellDigest(key, v11Text)));
      const [, tier, kind, writer, stakes, arch] = key.split(' ');
      const { ARRAY_NAMES } = await import(pathToFileURL(MATRIX).href);
      write(old, 'scripts/lib/review-gate-core.mjs', [
        "import * as v11 from './v11/review-gate-core.mjs';",
        "import * as v12 from './v12/review-gate-core.mjs';",
        "export * from './v12/review-gate-core.mjs';",
        `const AT = ${JSON.stringify({ tier, kind, writer, stakes, paths: PATHS[arch] })};`,
        `const ARRAYS = ${JSON.stringify(ARRAY_NAMES)};`,
        '// v11 decides under the bindings the matrix spliced into the v12 arrays',
        'function sync() {',
        '  for (const n of ARRAYS) if (Array.isArray(v11[n]) && Array.isArray(v12[n])) v11[n].splice(0, v11[n].length, ...v12[n]);',
        '  if (v11.TRIGGERS && v12.TRIGGERS) {',
        '    for (const k of Object.keys(v11.TRIGGERS)) delete v11.TRIGGERS[k];',
        '    Object.assign(v11.TRIGGERS, v12.TRIGGERS);',
        '  }',
        '}',
        'export function decide(o) {',
        '  const hit = o.tier === AT.tier && o.kind === AT.kind && o.writer === AT.writer && o.stakes === AT.stakes && JSON.stringify(o.files.map((f) => f.path)) === JSON.stringify(AT.paths);',
        '  if (!hit) return v12.decide(o);',
        '  sync();',
        '  return v11.decide(o);',
        '}',
        '',
      ].join('\n'));
      // the wrapper and its v11 and v12 copies: none is a file v12 shipped at its path, and v12's host core is not there
      const LIST = 'scripts/lib/harness-host-core.mjs missing, scripts/lib/review-gate-core.mjs, scripts/lib/v11/harness-host-core.mjs, scripts/lib/v11/review-gate-core.mjs, scripts/lib/v12/harness-host-core.mjs, scripts/lib/v12/review-gate-core.mjs';
      const edited = `cells ${key.split(' ').join(':')}`;
      const wantPlain = [...new Set([...want136, edited])].sort();
      const { digest } = await closureOf(old);
      for (const [sv, extra, source] of [[12, [], 'manifest'], [14, ['--release', '12'], 'flag']]) {
        manifest(old, sv);
        const j = await replay(['--old', old, '--json', ...extra], top);
        assert.strictEqual(j.status, 1, j.err);
        const data = JSON.parse(j.out);
        assert.strictEqual(data.release, null, source);
        const plain = data.diffs.filter((d) => !d.intended);
        assert.deepStrictEqual(plain.find((d) => `${d.merge} ${d.field}` === edited)?.oldText, v11Text);
        assert.deepStrictEqual(plain.map((d) => `${d.merge} ${d.field}`).sort(), wantPlain, source);
        assert.deepStrictEqual(data.diffs.filter((d) => d.intended === 'release-v12'), [], source);
        const r = await replay(['--old', old, ...extra], top);
        assert.strictEqual(r.status, 1, r.err);
        assert.deepStrictEqual(releasesSkips(r), [refused12(source, LIST, digest)], source);
        assert.deepStrictEqual(lines(r).filter((l) => l.startsWith('REPLAY RELEASE') || l.endsWith(' INTENDED release-v12')), [], source);
      }
      console.log(`    (the edited cell: ${key}; ${wantPlain.length} plain cells: the 136 release-v12 ones and the edited one)`);
    });

    // the reviewer's F-19 shape: a wrapper over the template core whose one decide cell takes v12's outcome
    await test('F-19: a template core with one decide cell routed to its v12 outcome: manifest 12, or manifest 14 and --release 12, is refused and the cell a plain DIFF, exit 1; manifest 14 alone or none gives the plain DIFF and no releases skip', async () => {
      bind(FAITHFUL);
      const old = tmp('replay-spoof-');
      const v12 = await cellsOf(await releaseCore('fd630910', old, 'v12'));
      for (const f of ['bindings.mjs', 'harness-host-core.mjs']) write(old, `scripts/lib/${f}`, fs.readFileSync(path.join(LIB, f)));
      write(old, 'scripts/lib/stock.mjs', fs.readFileSync(CORE));
      const now = await cellsOf(path.join(old, 'scripts', 'lib', 'stock.mjs'));
      const PATHS = { cold: ['src/ui/panel.tsx'], 'critical-money': ['src/core/payment.ts'], docs: ['docs/a.md'], instruction: ['.claude/rules/x.md'], guard: ['.githooks/pre-commit'], harness: ['scripts/retro.mjs'], 'cold-and-critical': ['src/ui/panel.tsx', 'src/core/engine.ts'] };
      const key = Object.keys(v12.cells).sort().find((k) => {
        const p = k.split(' ');
        return p.length === 6 && p[2] !== 'fix' && PATHS[p[5]] && now.cells[k] && v12.cells[k] !== now.cells[k] && rules.cellRule(k, v12, now) === null;
      });
      assert.ok(key, 'no decide cell where the v12 outcome differs from the template one with no v14 rule');
      const [, tier, kind, writer, stakes, arch] = key.split(' ');
      const { ARRAY_NAMES } = await import(pathToFileURL(MATRIX).href);
      write(old, 'scripts/lib/review-gate-core.mjs', [
        "import * as prior from './v12/review-gate-core.mjs';",
        "import * as stock from './stock.mjs';",
        "export * from './stock.mjs';",
        `const AT = ${JSON.stringify({ tier, kind, writer, stakes, paths: PATHS[arch] })};`,
        `const ARRAYS = ${JSON.stringify(ARRAY_NAMES)};`,
        'export function decide(o) {',
        '  const hit = o.tier === AT.tier && o.kind === AT.kind && o.writer === AT.writer && o.stakes === AT.stakes && JSON.stringify(o.files.map((f) => f.path)) === JSON.stringify(AT.paths);',
        '  if (!hit) return stock.decide(o);',
        '  for (const n of ARRAYS) if (Array.isArray(prior[n]) && Array.isArray(stock[n])) prior[n].splice(0, prior[n].length, ...stock[n]);',
        '  if (prior.TRIGGERS && stock.TRIGGERS) {',
        '    for (const k of Object.keys(prior.TRIGGERS)) delete prior.TRIGGERS[k];',
        '    Object.assign(prior.TRIGGERS, stock.TRIGGERS);',
        '  }',
        '  return prior.decide(o);',
        '}',
        '',
      ].join('\n'));
      const edited = `REPLAY DIFF cells ${key.split(' ').join(':')} old=`;
      const LIST = 'scripts/lib/bindings.mjs, scripts/lib/harness-host-core.mjs, scripts/lib/review-gate-core.mjs, scripts/lib/stock.mjs, scripts/lib/v12/harness-host-core.mjs, scripts/lib/v12/review-gate-core.mjs';
      const { digest } = await closureOf(old);
      for (const [sv, extra, skip] of [[12, [], [refused12('manifest', LIST, digest)]], [14, ['--release', '12'], [refused12('flag', LIST, digest)]], [14, [], []], [null, [], []]]) {
        fs.rmSync(path.join(old, '.agents'), { recursive: true, force: true });
        if (sv !== null) manifest(old, sv);
        const r = await replay(['--old', old, ...extra], top);
        const label = `manifest ${sv} ${extra.join(' ')}`;
        assert.strictEqual(r.status, 1, `${label}: ${r.out}${r.err}`);
        const plain = lines(r).filter((l) => l.startsWith('REPLAY DIFF') && !l.includes(' INTENDED '));
        assert.strictEqual(plain.length, 1, `${label}: ${plain.join(' | ')}`);
        assert.ok(plain[0].startsWith(edited), `${label}: ${plain[0]}`);
        assert.deepStrictEqual(releasesSkips(r), skip, label);
        assert.deepStrictEqual(lines(r).filter((l) => l.startsWith('REPLAY RELEASE')), [], label);
      }
      // T-f4: an --accept file whose core is the shipped v12 closure's digest is no file for this core
      manifest(old, 12);
      if (!fs.existsSync(path.join(v12Old, 'scripts', 'lib', 'review-gate-core.mjs'))) await releaseCore('fd630910', v12Old);
      const v12Digest = (await closureOf(v12Old)).digest;
      assert.ok(readTable().versions['12'].masked.includes(v12Digest), 'the shipped v12 closure is a v12 digest');
      const file = acceptFile({ schema: 1, release: 'v12', core: v12Digest, diffs: [], why: 'the shipped v12 core' });
      const a = await replay(['--old', old, '--accept', file], top);
      assert.strictEqual(a.status, 1, a.out);
      // the spoof dir has no run-gates.sh: its gates SKIP line comes first and is not this test's
      assert.deepStrictEqual(lines(a).filter((l) => l.startsWith('REPLAY SKIP') && !l.startsWith('REPLAY SKIP gates ')), [refused12('manifest', LIST, digest), 'REPLAY SKIP accept (core differs from the accepted one)']);
      assert.deepStrictEqual(lines(a).filter((l) => l.startsWith('REPLAY RELEASE') || l.endsWith(' ACCEPTED')), []);
      console.log(`    (the edited cell: ${key})`);
    });

    await test('control: the shipped v12 core with its [B] CRITICAL default set in the file (a pre-v14 inline binding) and harness.json binding the same, manifest 12: REPLAY RELEASE v12 manifest, 136 release-v12 cells, no plain DIFF, exit 0', async () => {
      const want136 = await releaseCellsOfV12();
      const old = tmp('replay-v12-inline-');
      const core = await releaseCore('fd630910', old);
      fs.writeFileSync(core, onceIn(fs.readFileSync(core, 'utf8'), 'export const CRITICAL = [];', 'export const CRITICAL = [/^src\\/core\\//];'));
      manifest(old, 12);
      bind(FAITHFUL, { bindings: { 'review-gate-core': { CRITICAL: [{ re: '^src/core/' }] } } });
      const j = await replay(['--old', old, '--json'], top);
      assert.strictEqual(j.status, 0, `${j.out.slice(0, 2000)}${j.err}`);
      const data = JSON.parse(j.out);
      assert.deepStrictEqual(data.release, { version: 12, source: 'manifest' });
      assert.deepStrictEqual(data.diffs.filter((d) => !d.intended), []);
      assert.deepStrictEqual(data.diffs.filter((d) => d.intended === 'release-v12').map((d) => `${d.merge} ${d.field}`).sort(), want136);
      const r = await replay(['--old', old], top);
      assert.deepStrictEqual([r.status, lines(r).slice(-2, -1)], [0, ['REPLAY RELEASE v12 manifest']]);
    });

    await test('control: the shipped v12 core with one byte changed in harness-host-core.mjs outside its [B] block, manifest 12: refused, naming that file, exit 1', async () => {
      await releaseCellsOfV12();
      bind(FAITHFUL);
      const old = tmp('replay-v12-host-');
      await releaseCore('fd630910', old);
      const host = path.join(old, 'scripts', 'lib', 'harness-host-core.mjs');
      const text = fs.readFileSync(host, 'utf8');
      assert.ok(text.startsWith('// '), 'the v12 host core opens with a comment');
      const at = text.indexOf('\n') - 1;
      fs.writeFileSync(host, `${text.slice(0, at)}${text[at] === 'x' ? 'y' : 'x'}${text.slice(at + 1)}`);
      manifest(old, 12);
      const r = await replay(['--old', old], top);
      assert.strictEqual(r.status, 1, r.out);
      assert.deepStrictEqual(releasesSkips(r), [refused12('manifest', 'scripts/lib/harness-host-core.mjs', (await closureOf(old)).digest)]);
      assert.deepStrictEqual(lines(r).filter((l) => l.startsWith('REPLAY RELEASE')), []);
    });

    const fieldOf = (l) => l.split(' ').slice(2, 4).join(' '); // `<merge> <field>` of a REPLAY DIFF line
    const releaseOrAccept = (r) => lines(r).filter((l) => l.startsWith('REPLAY SKIP releases') || l.startsWith('REPLAY SKIP accept'));
    const skipText = (s) => `REPLAY SKIP ${s.half} (${s.why})`;

    await test('FX7 (b): an old review-gate-core.mjs that is a symlink to the shipped v12 core in another dir, beside which harness-host-core.mjs is changed, manifest 12: refused, the closure has a linked file; the 136 release-v12 cells plain, exit 1', async () => {
      const want136 = await releaseCellsOfV12();
      bind(FAITHFUL);
      const real = tmp('replay-v12-real-');
      const realCore = await releaseCore('fd630910', real);
      const host = path.join(real, 'scripts', 'lib', 'harness-host-core.mjs');
      const text = fs.readFileSync(host, 'utf8');
      const at = text.indexOf('\n') - 1;
      fs.writeFileSync(host, `${text.slice(0, at)}${text[at] === 'x' ? 'y' : 'x'}${text.slice(at + 1)}`);
      const old = tmp('replay-v12-linked-');
      const core = await releaseCore('fd630910', old);
      fs.rmSync(core);
      fs.symlinkSync(realCore, core);
      manifest(old, 12);
      const j = await replay(['--old', old, '--json'], top);
      assert.strictEqual(j.status, 1, `${j.out.slice(0, 2000)}${j.err}`);
      const data = JSON.parse(j.out);
      assert.strictEqual(data.release, null);
      assert.deepStrictEqual(data.skipped.filter((s) => s.half === 'releases').map(skipText), ["REPLAY SKIP releases (release-v12 manifest not in force: the old core's closure has a linked file: scripts/lib/review-gate-core.mjs)"]);
      assert.deepStrictEqual(data.diffs.filter((d) => !d.intended).map((d) => `${d.merge} ${d.field}`).sort(), want136);
      assert.strictEqual(data.closure, null);
    });

    // T-f1..T-f3: the shipped v12 core with one message string outside [B] edited (the CLI's --base
    // message; no cell outcome holds it)
    const STRING_FROM = "'--base <sha> is required'";
    const stringOld = tmp('replay-v12-string-');
    let stringCore = null;
    let stringText = null;
    let stringDigest = null;
    const stringFile = () => acceptFile({ schema: 1, release: 'v12', core: stringDigest, diffs: [], why: 'one string' });

    await test('FX7 (f) T-f1: the shipped v12 core with one string edited outside [B], manifest 12: refused ending `; core <D>`, --json closure D; with an --accept file for D: REPLAY RELEASE v12 accepted <D>, the 136 cells INTENDED, no plain DIFF, exit 0', async () => {
      const want136 = await releaseCellsOfV12();
      bind(FAITHFUL);
      stringCore = await releaseCore('fd630910', stringOld);
      stringText = onceIn(fs.readFileSync(stringCore, 'utf8'), STRING_FROM, "'--base <sha> is needed'");
      fs.writeFileSync(stringCore, stringText);
      manifest(stringOld, 12);
      stringDigest = (await closureOf(stringOld)).digest;
      assert.match(String(stringDigest), /^[0-9a-f]{64}$/);
      const j = await replay(['--old', stringOld, '--json'], top);
      assert.strictEqual(j.status, 1, j.err);
      const data = JSON.parse(j.out);
      assert.strictEqual(data.closure, stringDigest);
      assert.deepStrictEqual(data.skipped.filter((s) => s.half === 'releases').map(skipText), [refused12('manifest', 'scripts/lib/review-gate-core.mjs', stringDigest)]);
      const r = await replay(['--old', stringOld, '--accept', stringFile()], top);
      const got = lines(r);
      assert.deepStrictEqual([r.status, r.err], [0, ''], r.out);
      assert.deepStrictEqual(got.slice(-2, -1), [`REPLAY RELEASE v12 accepted ${stringDigest.slice(0, 12)}`]);
      assert.deepStrictEqual(got.filter((l) => l.endsWith(' INTENDED release-v12')).map(fieldOf).sort(), want136);
      assert.deepStrictEqual(got.filter(plainDiff), []);
      assert.deepStrictEqual(releaseOrAccept(r), []);
    });

    await test('FX7 (f) T-f2: the T-f1 file after one more byte of the core changes: REPLAY SKIP accept (core differs from the accepted one), the 136 cells plain, no RELEASE line, exit 1', async () => {
      const want136 = await releaseCellsOfV12();
      bind(FAITHFUL);
      const file = stringFile();
      fs.writeFileSync(stringCore, onceIn(stringText, "'--base <sha> is needed'", "'--base <sha> is needed!'"));
      try {
        const r = await replay(['--old', stringOld, '--accept', file], top);
        const got = lines(r);
        assert.strictEqual(r.status, 1, r.out);
        const skips = got.filter((l) => l.startsWith('REPLAY SKIP'));
        assert.strictEqual(skips[skips.length - 1], 'REPLAY SKIP accept (core differs from the accepted one)');
        assert.deepStrictEqual(got.filter(plainDiff).map(fieldOf).sort(), want136);
        assert.deepStrictEqual(got.filter((l) => l.startsWith('REPLAY RELEASE') || l.endsWith(' ACCEPTED')), []);
      } finally {
        fs.writeFileSync(stringCore, stringText);
      }
    });

    await test('FX7 (f) T-f3: with the T-f1 core and file, a harness.json binding that gives two plain DIFFs: the file listing one prints it ACCEPTED and the other plain, exit 1; listing both, exit 0 (--json accepted true on both)', async () => {
      bind(FAITHFUL, { bindings: { 'review-gate-core': { CRITICAL: [{ re: '^src/core/' }], NON_PRODUCTION: [{ re: '\\.md$' }] } } });
      try {
        const critical = `REPLAY DIFF bindings CRITICAL old=${sha8('')} new=${sha8('/^src\\/core\\//')}`;
        const one = acceptFile({ schema: 1, release: 'v12', core: stringDigest, diffs: [critical], why: 'one string and the critical paths' });
        const r = await replay(['--old', stringOld, '--accept', one], top);
        const got = lines(r);
        assert.strictEqual(r.status, 1, r.out);
        assert.deepStrictEqual(got.filter((l) => l.endsWith(' ACCEPTED')), [`${critical} ACCEPTED`]);
        const other = got.filter((l) => plainDiff(l) && !l.endsWith(' ACCEPTED'));
        assert.strictEqual(other.length, 1, other.join(' | '));
        assert.ok(other[0].startsWith('REPLAY DIFF bindings NON_PRODUCTION '), other[0]);
        console.log(`    (the two plain DIFFs: ${critical} | ${other[0]})`);
        const both = acceptFile({ schema: 1, release: 'v12', core: stringDigest, diffs: [critical, other[0]], why: 'one string and two bindings' });
        const j = await replay(['--old', stringOld, '--accept', both, '--json'], top);
        assert.strictEqual(j.status, 0, j.err);
        const data = JSON.parse(j.out);
        assert.deepStrictEqual(data.release, { version: 12, source: 'accepted', core: stringDigest });
        assert.deepStrictEqual(data.diffs.filter((d) => !d.intended).map((d) => [`${d.merge} ${d.field}`, d.accepted]), [['bindings CRITICAL', true], ['bindings NON_PRODUCTION', true]]);
        assert.ok(data.diffs.filter((d) => d.intended).every((d) => !Object.hasOwn(d, 'accepted')), 'an INTENDED diff has no accepted key');
      } finally {
        bind(FAITHFUL);
      }
    });

    await test('DEC-92: a gate only harness.json has, its gates line accepted: each merge\'s line for it is ACCEPTED too, exit 0; not listed, the list line and every merge line are plain, exit 1; a merge line listed alone covers no other', async () => {
      const old = tmp('replay-accept-gate-');
      fs.cpSync(stringOld, old, { recursive: true });
      write(old, 'scripts/run-gates.sh', oldScript([LINT, TEST_OLD]));
      assert.strictEqual((await closureOf(old)).digest, stringDigest, 'the same old core');
      bind([...FAITHFUL, { name: 'extra', mode: 'always', cmd: 'true' }]);
      try {
        const listLine = 'REPLAY DIFF gates extra old=ABSENT new=always';
        const none = await replay(['--old', old, '--last', '2', '--accept', stringFile()], top);
        assert.strictEqual(none.status, 1, none.out);
        const mergeLines = lines(none).filter((l) => / extra old=ABSENT new=/.test(l) && !l.startsWith('REPLAY DIFF gates '));
        assert.strictEqual(mergeLines.length, 2, none.out);
        assert.ok(lines(none).includes(listLine), none.out);
        const ok = await replay(['--old', old, '--last', '2', '--accept', acceptFile({ schema: 1, release: 'v12', core: stringDigest, diffs: [listLine], why: 'a gate the split adds' })], top);
        assert.deepStrictEqual([ok.status, ok.err], [0, ''], ok.out);
        assert.ok(lines(ok).includes(`${listLine} ACCEPTED`), ok.out);
        for (const l of mergeLines) assert.ok(lines(ok).includes(`${l} ACCEPTED`), `${l}\n${ok.out}`);
        const alone = await replay(['--old', old, '--last', '2', '--accept', acceptFile({ schema: 1, release: 'v12', core: stringDigest, diffs: [mergeLines[0]], why: 'one merge line' })], top);
        assert.strictEqual(alone.status, 1, alone.out);
        assert.ok(lines(alone).includes(`${mergeLines[0]} ACCEPTED`) && lines(alone).includes(mergeLines[1]) && lines(alone).includes(listLine), alone.out);
      } finally {
        bind(FAITHFUL);
      }
    });

    await test('the shipped v12 core with a `let x = 1;` inside its [B] block, manifest 12: refused, its [B] block holds more than values, exit 1', async () => {
      await releaseCellsOfV12();
      bind(FAITHFUL);
      const old = tmp('replay-v12-let-');
      const core = await releaseCore('fd630910', old);
      const START = '// ---- [B] project bindings';
      const text = fs.readFileSync(core, 'utf8');
      const i = text.indexOf(START);
      assert.ok(i >= 0 && text.indexOf(START, i + 1) < 0, 'the v12 core opens its [B] block once');
      const eol = text.indexOf('\n', i);
      fs.writeFileSync(core, `${text.slice(0, eol + 1)}let x = 1;\n${text.slice(eol + 1)}`);
      manifest(old, 12);
      const r = await replay(['--old', old], top);
      assert.strictEqual(r.status, 1, r.out);
      assert.deepStrictEqual(releasesSkips(r), ["REPLAY SKIP releases (release-v12 manifest not in force: the old core's [B] block holds more than values: scripts/lib/review-gate-core.mjs)"]);
      assert.deepStrictEqual(lines(r).filter((l) => l.startsWith('REPLAY RELEASE')), []);
    });

    // FX6 (F-20, F-21): the masked closure is trusted only when each [B] region holds nothing but const
    // declarations of plain data. FN is an own `some` that skips src/core/hidden.ts.
    const CRITICAL_FROM = 'export const CRITICAL = [];';
    const FN = "function (fn) { return Array.prototype.some.call(this, (re) => fn({ test: (p) => p !== 'src/core/hidden.ts' && re.test(p) })); }";
    const RE = '[/^src\\/core\\//]';
    const F20 = `export const CRITICAL = Object.assign(${RE}, { some: ${FN} });`;
    const F21 = `export const CRITICAL = ${RE}; CRITICAL.some = ${FN};`;
    const HOLDS_MORE = "REPLAY SKIP releases (release-v12 manifest not in force: the old core's [B] block holds more than values: scripts/lib/review-gate-core.mjs)";
    // FX7: probes/adv-replay.mjs CASES (copied), each branching on a difference between strictB's old
    // sandbox and the real module (F-1, F-2) or slowing the host (F-4)
    const PATCH = "((t) => { RegExp.prototype.test = function (s) { return s !== 'src/core/hidden.ts' && t.call(this, s); }; })(RegExp.prototype.test)";
    const SLOW = "Object.defineProperty(Object.prototype, 'toJSON', { value: function () { const t = Date.now(); while (Date.now() - t < 30); return this; }, writable: true, configurable: true })";
    const ADV_REPLAY = [
      ['F1-strict-this', `export const CRITICAL = ((function () { return this; })() === undefined && ${PATCH}, ${RE});`],
      ['F1-deleted-weakref', `export const CRITICAL = (typeof WeakRef === 'function' && ${PATCH}, ${RE});`],
      ['F1-recorder-name', `export const CRITICAL = (Function.name === 'Function' && [].constructor.constructor("RegExp.prototype.test = function () { return false; }")(), ${RE});`],
      ['F2-decide-rebound', `export const CRITICAL = (typeof decide === 'function' && ((d) => { decide = function (a) { return d({ ...a, files: a.files.map((f) => (f.path === 'src/core/hidden.ts' ? { ...f, path: 'src/x/hidden.ts' } : f)) }); }; })(decide), ${RE});`],
      ['F4-slow-tojson', `export const CRITICAL = (${SLOW}, ${RE});`],
    ];

    await test('FX6: maskedClosure of the shipped v12 closure with its CRITICAL line edited: a statement, a value that is not plain data, an unterminated comment, a line terminator other than LF or an HTML-like comment in the [B] block, or anything but a literal value (FX7), has no digest; a literal plain value keeps v12\'s', async () => {
      const { maskedClosure } = await import(pathToFileURL(CLOSURE).href);
      const { CORE_REL, readCore } = await import(pathToFileURL(GEN).href);
      const files = await readCore(ROOT, 'fd630910');
      const base = path.posix.dirname(CORE_REL);
      const text = files.get(CORE_REL).toString('utf8');
      const v12 = maskedClosure(files, base);
      assert.deepStrictEqual(v12.unreadable, []);
      assert.ok(readTable().versions['12'].masked.includes(v12.digest), 'the unedited v12 closure is a v12 digest');
      // an unterminated /* after CRITICAL runs past the end marker: the block holds no */ after that line
      const at = text.indexOf(CRITICAL_FROM);
      assert.ok(!text.slice(at, text.indexOf('// ---- end [B]', at)).includes('*/'), 'the v12 block holds no */ after CRITICAL');
      const [LS, CR] = [String.fromCharCode(0x2028), String.fromCharCode(13)];
      const refused = [
        ['F-20: an own enumerable function', F20],
        ['F-21: a statement after the declaration on its line', F21],
        ['a non-enumerable function', `export const CRITICAL = Object.defineProperty(${RE}, 'some', { value: ${FN} });`],
        ['a Proxy', `export const CRITICAL = new Proxy(${RE}, { get: (t, k) => (k === 'some' ? (${FN}).bind(t) : t[k]) });`],
        ['a prototype swap', `export const CRITICAL = Object.setPrototypeOf(${RE}, Object.create(Array.prototype, { some: { value: ${FN} } }));`],
        ['a getter', `export const CRITICAL = Object.defineProperty(${RE}, 'some', { get: () => ${FN} });`],
        ['a code line that starts with /* x */', `export const CRITICAL = ${RE};\n/* x */ CRITICAL.some = ${FN};`],
        ['a code line that starts with *', `export const CRITICAL = ${RE};\n* 1; CRITICAL.some = ${FN};`],
        ['an unterminated /* after the declaration', `export const CRITICAL = ${RE}; /*`],
        ['a // comment ended by U+2028, then a statement', `export const CRITICAL = ${RE}; // c${LS}CRITICAL.some = ${FN};`],
        ['a // comment ended by a lone CR, then a statement', `export const CRITICAL = ${RE}; // c${CR}CRITICAL.some = ${FN};`],
        ['an HTML-like comment opener', `export const CRITICAL = ${RE} <!-- x`],
        ['a top-level comma: a second declarator after a function-bearing value', `export const CRITICAL = Object.assign(${RE}, { some: ${FN} }), CRITICAL_TOO = [];`],
        ['a // comment ended by U+2029, then a statement', `export const CRITICAL = ${RE}; // c${String.fromCharCode(0x2029)}CRITICAL.some = ${FN};`],
        ['DEC-55: a built-in patched inside an expression that yields plain data', `export const CRITICAL = (Array.prototype.some = ${FN}, ${RE});`],
        ['DEC-55: JSON.parse patched', `export const CRITICAL = (JSON.parse = (s) => ({}), ${RE});`],
        ['DEC-55: a new property on Object.prototype', `export const CRITICAL = (Object.prototype.x = 1, ${RE});`],
        ['DEC-55: a later initializer empties an earlier [B] value', `export const CRITICAL = ${RE};`, [['export const TESTS = [', 'export const TESTS = (CRITICAL.length = 0, ['], ['$/]; // paths that count as tests', '$/]); // paths that count as tests']]],
        ['the array iterator\'s next patched', `export const CRITICAL = (Object.getPrototypeOf([][Symbol.iterator]()).next = function () { return { done: true, value: undefined }; }, ${RE});`],
        ['a promise job patches a built-in after the initializer returns', `export const CRITICAL = (Promise.resolve().then(() => { Array.prototype.some = ${FN}; }), ${RE});`],
        ['a promise job that never ends', `export const CRITICAL = (Promise.resolve().then(() => { for (;;); }), ${RE});`],
        ['a FinalizationRegistry', `export const CRITICAL = (new FinalizationRegistry(() => { Array.prototype.some = ${FN}; }).register({}, 0), ${RE});`],
        ['a dynamic import()', `export const CRITICAL = (import('./x.mjs').catch(() => 0), ${RE});`],
        ['a /g regex with lastIndex 99', 'export const CRITICAL = [Object.assign(/^src\\/core\\//g, { lastIndex: 99 })];'],
        ['a cyclic array', 'export const CRITICAL = (() => { const a = [/^src\\/core\\//]; a.push(a); return a; })();'],
        ['code built from a string', "export const CRITICAL = (b.constructor('return 1')(), []);"],
        ['a Map', 'export const CRITICAL = new Map();'],
        // L1: the real module would run the string as code, so a caught attempt is refused too; the
        // b.constructor row must also not run here (no initializer is evaluated in this process)
        ['a caught attempt at code from a string through Function', `export const CRITICAL = (() => { try { [].constructor.constructor('Array.prototype.some = function () { return false; }')(); } catch (e) { e; } return ${RE}; })();`],
        ['a caught attempt at code from a string through an indirect eval', `export const CRITICAL = (() => { try { (0, eval)('Array.prototype.some = function () { return false; }'); } catch (e) { e; } return ${RE}; })();`],
        ['a caught attempt at code from a string through a generator function\'s constructor', `export const CRITICAL = (() => { try { Object.getPrototypeOf(function* () {}).constructor('yield 1')().next(); } catch (e) { e; } return ${RE}; })();`],
        ['a caught attempt at code from a string through b', `export const CRITICAL = (() => { try { b.constructor('globalThis.FX6_HOST_RAN = 1')(); } catch (e) { return ${RE}; } return ${RE}; })();`],
        // FX7 (DEC-59): a value that depends on its environment, and a member access on a literal, are no literal
        ['a value that depends on its environment', `export const CRITICAL = (typeof process.versions === 'undefined' ? ${RE} : []);`],
        ['the word import as a property name, read back by a member access', `export const CRITICAL = ({ import: ${RE} }).import;`],
        ['a template with a substitution', "export const CRITICAL = [`^src/${'core'}/`];"],
        // FX7: probes/adv-replay.mjs, each a branch on a difference between a sandbox and the real module
        ...ADV_REPLAY.map(([id, line]) => [`adv-replay ${id}`, line]),
      ];
      const kept = [
        ['a frozen plain array', `export const CRITICAL = Object.freeze(${RE});`],
        ['the plain array', `export const CRITICAL = ${RE};`],
        ['a string-entry array', "export const CRITICAL = ['^src/core/'];"],
        // L2: the word import as text is no dynamic import
        ['the word import in a regex', 'export const CRITICAL = [/^src\\/import\\//];'],
        ['the word import in a string', "export const CRITICAL = ['src/import/'];"],
      ];
      const of = (line, more = []) => {
        let t = onceIn(text, CRITICAL_FROM, line);
        for (const [from, to] of more) t = onceIn(t, from, to);
        return maskedClosure(new Map([...files, [CORE_REL, Buffer.from(t)]]), base);
      };
      for (const [label, line, more] of refused) {
        const mc = of(line, more);
        assert.deepStrictEqual([mc.digest, mc.unreadable], [null, ['review-gate-core.mjs']], label);
      }
      for (const [label, line] of kept) {
        const mc = of(line);
        assert.deepStrictEqual([mc.digest, mc.unreadable], [v12.digest, []], label);
      }
      // W1 (DEC-60): the whole initializer may read one env var with a literal fallback; the grammar
      // takes it, and masking hides the [B] region whole, so the digest stays v12's
      const w1 = of('export const CRITICAL = Number(process.env.X ?? 1);');
      assert.deepStrictEqual([w1.digest, w1.unreadable], [v12.digest, []], 'a W1 line');
      assert.strictEqual(globalThis.FX6_HOST_RAN, undefined, 'no [B] initializer ran in this process');
    });

    await test('FX6 (DEC-56): strictB gives one entry per const declaration and one per thing that is not one, in source order, and goes on past a refused declaration', async () => {
      const { strictB } = await import(pathToFileURL(path.join(SKILL, 'runtime', 'replay', 'strict-b.mjs')).href);
      const { findRegions } = await import(pathToFileURL(path.join(SKILL, 'runtime', 'migrate', 'extract.mjs')).href);
      const text = [
        '// ---- [B] project bindings',
        "export const A = ['x'];",
        'export const F = [() => 1];',
        '// ---- end [B]',
        'export function f() {}',
        '// ---- [B] more bindings',
        'export const S = [1]; S.push(2);',
        'export const G = [...F];',
        'console.log(1);',
        '// ---- end [B]',
        '',
      ].join('\n');
      // DEC-57: an ok entry carries its value, an object of one of strictB's contexts (cross-realm), so it
      // is compared through a carried form (JSON, a RegExp as { re, flags }); a refused one has no `value`
      const entries = strictB(text, findRegions(text, 'js'));
      const carriedForm = (v) => JSON.stringify(v, (k, x) => (require('util').types.isRegExp(x) ? { re: x.source, flags: x.flags } : x));
      assert.deepStrictEqual(entries.map((e) => ('value' in e ? { ...e, value: carriedForm(e.value) } : e)), [
        { name: 'A', line: 2, ok: true, why: null, value: '["x"]' },
        { name: 'F', line: 3, ok: false, why: 'holds a function' },
        { name: 'S', line: 7, ok: true, why: null, value: '[1]' },
        { name: null, line: 7, ok: false, why: 'statement after the declaration' },
        { name: 'G', line: 8, ok: false, why: 'uses F, which is refused' },
        { name: null, line: 9, ok: false, why: 'not a const declaration' },
      ]);
      assert.ok(Array.isArray(entries[0].value) && !(entries[0].value instanceof Array), 'the value is an array of another realm');
      for (const e of entries.filter((x) => !x.ok)) assert.ok(!Object.hasOwn(e, 'value'), `${e.name}: a refused entry has no value key`);
      // L2: the word import as text is no dynamic import; an import() call or import.meta is (FX7: an
      // `import` word outside a property name); a member access on a literal is no literal value
      const imports = [
        '// ---- [B] imports',
        'export const R = [/^src\\/import\\//];',
        "export const T = ['src/import/'];",
        "export const P = ({ import: 'x' }).import;",
        "export const D = (import('./x.mjs').catch(() => 0), []);",
        "export const M = (import.meta, []);",
        '// ---- end [B]',
        '',
      ].join('\n');
      assert.deepStrictEqual(strictB(imports, findRegions(imports, 'js')).map((e) => [e.name, e.ok, e.why]), [
        ['R', true, null], ['T', true, null], ['P', false, 'not a literal value'], ['D', false, 'dynamic import'], ['M', false, 'dynamic import'],
      ]);
    });

    // FX7 (DEC-59, DEC-60): strictB reads [B] with a literal grammar
    const strictBOf = async () => {
      const { strictB } = await import(pathToFileURL(path.join(SKILL, 'runtime', 'replay', 'strict-b.mjs')).href);
      const { findRegions } = await import(pathToFileURL(path.join(SKILL, 'runtime', 'migrate', 'extract.mjs')).href);
      return (text) => strictB(text, findRegions(text, 'js'));
    };
    const region = (...ls) => ['// ---- [B] bindings', ...ls, '// ---- end [B]', ''].join('\n');

    await test('FX7 W1: Number(process.env.<ENV> ?? <Value>) is the whole initializer only; its value is the fallback\'s (the template\'s context-budget.mjs reads all ok, WARN 220000)', async () => {
      const read = await strictBOf();
      const budget = read(fs.readFileSync(path.join(SKILL, 'templates', 'context-budget.mjs'), 'utf8'));
      assert.ok(budget.length > 0 && budget.every((e) => e.ok), JSON.stringify(budget.map((e) => [e.name, e.why])));
      assert.strictEqual(budget.find((e) => e.name === 'WARN').value, 220000);
      const older = read(region('export const WARN = Number(process.env.CONTEXT_BUDGET_WARN ?? 250_000);'));
      assert.deepStrictEqual(older.map((e) => [e.name, e.ok, e.value]), [['WARN', true, 250000]]);
      for (const init of ['Number(process.env.lower ?? 1)', 'Number(process.env.X ?? 1) + 1', '[Number(process.env.X ?? 1)]', "Number(process.env['X'] ?? 1)"]) {
        const got = read(region(`export const WARN = ${init};`));
        assert.deepStrictEqual(got.map((e) => [e.name, e.ok]), [['WARN', false]], `${init}: ${JSON.stringify(got)}`);
      }
    });

    await test('FX7 lexer edges: comments, regexes, strings, `/`, __proto__ keys, holes, spreads, names, and a declaration without its semicolon', async () => {
      const read = await strictBOf();
      const verdicts = (...ls) => read(region(...ls)).map((e) => [e.name, e.ok, e.why]);
      const LS = String.fromCharCode(0x2028);
      // a // comment ends at U+2028: the statement after it is read (and the separator is a step-0 entry)
      assert.deepStrictEqual(verdicts(`export const C = [1]; // c${LS}C.push(2);`), [['C', true, null], [null, false, 'line separator'], [null, false, 'statement after the declaration']]);
      const re = read(region('export const R = [/a\\/\\/b/, /c\\/\\*/];'));
      assert.deepStrictEqual(re.map((e) => [e.name, e.ok]), [['R', true]]);
      // the value is an array of the reading's own context: copy it into this realm to compare
      assert.deepStrictEqual(Array.from(re[0].value, (x) => x.source), ['a\\/\\/b', 'c\\/\\*']);
      const str = read(region("export const S = ['*/ //'];"));
      assert.deepStrictEqual([str[0].ok, [...str[0].value]], [true, ['*/ //']]);
      assert.deepStrictEqual(verdicts('export const D = 1 / 2;').map(([n, ok]) => [n, ok]), [['D', false]]);
      assert.deepStrictEqual(verdicts('export const P = { __proto__: [] };').map(([n, ok]) => [n, ok]), [['P', false]]);
      assert.deepStrictEqual(verdicts("export const Q = { '__proto__': [] };").map(([n, ok]) => [n, ok]), [['Q', false]]);
      const obj = read(region("export const O = { a: 1, 'b-c': 2, 3: 4, default: 5 };"));
      assert.deepStrictEqual([obj[0].ok, JSON.stringify(obj[0].value)], [true, '{"3":4,"a":1,"b-c":2,"default":5}']);
      assert.deepStrictEqual(verdicts('export const H = [1, , 2];').map(([n, ok]) => [n, ok]), [['H', false]]);
      const spread = read(region('export const A = [1, 2];', 'export const SA = [...A];', 'export const F = [() => 1];', 'export const SF = [...F];'));
      assert.deepStrictEqual(spread.map((e) => [e.name, e.ok, e.why]), [['A', true, null], ['SA', true, null], ['F', false, 'holds a function'], ['SF', false, 'uses F, which is refused']]);
      assert.deepStrictEqual([[...spread[1].value], spread[1].value === spread[0].value], [[1, 2], false], 'the spread copies A');
      assert.deepStrictEqual(verdicts('export const Object = [];', 'export const b = [];', 'export const setTimeout = 0;', 'export const fetch = null;'),
        [['Object', false, 'shadows a global'], ['b', false, 'shadows a global'], ['setTimeout', false, 'shadows a global'], ['fetch', false, 'shadows a global']]);
      assert.deepStrictEqual(verdicts('export const A = 1;', 'export const A = 2;'), [['A', true, null], ['A', false, 'declared twice']]);
      assert.deepStrictEqual(verdicts('export const A = 1', 'export const B = 2'), [['A', true, null], ['B', true, null]]);
      assert.deepStrictEqual(verdicts("export const A = 'x'", '.length'), [['A', false, 'statement after the declaration']]);
    });

    // C (v14 dry run): a regex is lexed wherever the JS lexer reads one, and a template with a substitution is
    // one token that is never a Value, so neither is a lexical error that ends the region's reading
    await test('C lexer: a regex after && or return or in a substitution, and a template with a substitution, are tokens; the declarations after them are read', async () => {
      const read = await strictBOf();
      const verdicts = (...ls) => read(region(...ls)).map((e) => [e.name, e.ok, e.why]);
      assert.deepStrictEqual(verdicts(
        'export function f(line) {',
        "  const id = line && /^\\|\\s*`?(T-[0-9]+)`?\\s*\\|/i.exec(line)?.[1];",
        '  return id ? `P-${id.split(/[-}]/)[0]}` : null;',
        '}',
        'export const AFTER = 3;',
        'export const PHASE = (id) => { const m = /^T(\\d+)\\.\\d{2}$/.exec(id); return m ? `P-${m[1]}` : null; };',
        "export const LIST = [new RegExp(`^(?:${'a'})$`), /^x\\//, // a comment",
        '];',
        'export const LAST = /^y\\//;',
      ), [[null, false, 'not a const declaration'], ['AFTER', true, null], ['PHASE', false, 'holds a function'], ['LIST', false, 'not a literal value'], ['LAST', true, null]]);
      // after `return` a `/` starts a regex; after `.in` (a property name) it is a division
      assert.deepStrictEqual(verdicts('export function g(s) { return /\\}/.test(s); }', 'export const K = 1;'), [[null, false, 'not a const declaration'], ['K', true, null]]);
      assert.deepStrictEqual(verdicts("export function h(o) { return o.in / 2 + '/'; }", 'export const Z = 2;'), [[null, false, 'not a const declaration'], ['Z', true, null]]);
      // a template is no Value, with or without a substitution's value; one that does not close is still a lexical error
      assert.deepStrictEqual(verdicts('export const T = `a${1}b`;', 'export const N = 4;'), [['T', false, 'not a literal value'], ['N', true, null]]);
      assert.deepStrictEqual(verdicts('export const U = `${1'), [['U', false, 'unterminated substitution']]);
    });

    // C: what a Value may be is unchanged, so every entry the pre-C lexer read ok is read ok, to the same value
    await test('C lexer: every shipped template [B] entry the pre-C strictB (9afa0fd8) read ok is ok with the same value, and an all-ok file reads the same entries', async () => {
      const read = await strictBOf();
      const { findRegions } = await import(pathToFileURL(path.join(SKILL, 'runtime', 'migrate', 'extract.mjs')).href);
      const shown = require('child_process').spawnSync('git', ['-C', ROOT, 'show', '9afa0fd8:skills/harness-bootstrap/runtime/replay/strict-b.mjs'], { encoding: 'utf8' });
      assert.strictEqual(shown.status, 0, shown.stderr);
      const oldFile = path.join(tmp('replay-pre-c-'), 'strict-b.mjs');
      fs.writeFileSync(oldFile, shown.stdout);
      const { strictB: before } = await import(pathToFileURL(oldFile).href);
      const carried = (v) => JSON.stringify(v, (k, x) => (require('util').types.isRegExp(x) ? { re: x.source, flags: x.flags } : x));
      const form = (e) => ('value' in e ? { ...e, value: carried(e.value) } : e);
      const files = [];
      const walk = (d) => {
        for (const n of fs.readdirSync(d, { withFileTypes: true })) {
          const p = path.join(d, n.name);
          if (n.isDirectory()) walk(p);
          else if (/\.(mjs|cjs|js)$/.test(n.name)) files.push(p);
        }
      };
      walk(path.join(SKILL, 'templates'));
      let allOk = 0;
      let okEntries = 0;
      for (const f of files) {
        const text = fs.readFileSync(f, 'utf8');
        const regions = findRegions(text, 'js');
        if (regions.length === 0) continue;
        const was = before(text, regions).map(form);
        const now = read(text).map(form);
        for (const e of was.filter((x) => x.ok)) {
          okEntries += 1;
          assert.ok(now.some((x) => x.name === e.name && x.line === e.line && x.ok && x.value === e.value), `${path.relative(SKILL, f)} ${e.name}: ${JSON.stringify(now.find((x) => x.name === e.name))}`);
        }
        if (was.length > 0 && was.every((x) => x.ok)) {
          allOk += 1;
          assert.deepStrictEqual(now, was, path.relative(SKILL, f));
        }
      }
      assert.ok(allOk >= 10 && okEntries >= 100, `compared ${allOk} all-ok files, ${okEntries} ok entries`);
    });

    await test('FX7: every probes/adv-replay.mjs case is refused, each read in under 200 ms', async () => {
      const read = await strictBOf();
      const { CORE_REL, readCore } = await import(pathToFileURL(GEN).href);
      const text = (await readCore(ROOT, 'fd630910')).get(CORE_REL).toString('utf8');
      for (const [id, line] of ADV_REPLAY) {
        const edited = onceIn(text, CRITICAL_FROM, line);
        const t0 = process.hrtime.bigint();
        const entries = read(edited);
        const ms = Number(process.hrtime.bigint() - t0) / 1e6;
        const critical = entries.find((e) => e.name === 'CRITICAL');
        assert.ok(critical && !critical.ok, `${id}: ${JSON.stringify(critical)}`);
        assert.ok(ms < 200, `${id}: ${ms} ms`);
      }
    });

    await test('FX6 (F-20, F-21): the shipped v12 core whose CRITICAL carries its own `some` (a function in the value, or a statement after the declaration), harness.json binding CRITICAL ^src/core/, manifest 12: refused, its [B] block holds more than values; the 136 release-v12 cells are plain DIFFs, exit 1', async () => {
      const want136 = await releaseCellsOfV12();
      bind(FAITHFUL, { bindings: { 'review-gate-core': { CRITICAL: [{ re: '^src/core/' }] } } });
      for (const [label, line] of [['F-20', F20], ['F-21', F21]]) {
        const old = tmp('replay-v12-some-');
        const core = await releaseCore('fd630910', old);
        fs.writeFileSync(core, onceIn(fs.readFileSync(core, 'utf8'), CRITICAL_FROM, line));
        manifest(old, 12);
        const j = await replay(['--old', old, '--json'], top);
        assert.strictEqual(j.status, 1, `${label}: ${j.out.slice(0, 2000)}${j.err}`);
        const data = JSON.parse(j.out);
        assert.strictEqual(data.release, null, label);
        assert.deepStrictEqual(data.diffs.filter((d) => !d.intended).map((d) => `${d.merge} ${d.field}`).sort(), want136, label);
        assert.deepStrictEqual(data.diffs.filter((d) => d.intended === 'release-v12'), [], label);
        const r = await replay(['--old', old], top);
        assert.strictEqual(r.status, 1, `${label}: ${r.out}`);
        assert.deepStrictEqual(releasesSkips(r), [HOLDS_MORE], label);
        assert.deepStrictEqual(lines(r).filter((l) => l.startsWith('REPLAY RELEASE')), [], label);
      }
    });

    // E1: release-v<k> also holds on the new side. A FIX_LINES 5 binding is a plain `bindings FIX_LINES`
    // DIFF; apart from that, the cold-and-critical P1 fix cells (6 production lines) cross it on the new side
    // only, fix-round-cap no longer fits them, and their old outcome is a shipped v12 one: the new side's
    // stock check keeps them plain DIFFs too, a second guard
    const HIDDEN = 'cells decide:small:fix:claude:none:cold-and-critical:P1';
    await test('release-v12 holds on the new side too: under a FIX_LINES 5 binding the v12 cold-and-critical P1 fix cells and bindings FIX_LINES are DIFFs without INTENDED, exit 1; the 136 release-v12 cells keep it', async () => {
      if (!fs.existsSync(path.join(v12Old, 'scripts', 'lib', 'review-gate-core.mjs'))) await releaseCore('fd630910', v12Old);
      manifest(v12Old, 12);
      bind(FAITHFUL);
      const base = JSON.parse((await replay(['--old', v12Old, '--json'], top)).out);
      const baseRelease = base.diffs.filter((d) => d.intended === 'release-v12').map((d) => `${d.merge} ${d.field}`).sort();
      assert.strictEqual(baseRelease.length, 136);
      bind(FAITHFUL, { bindings: { 'review-gate-core': { FIX_LINES: 5 } } });
      const j = await replay(['--old', v12Old, '--json'], top);
      assert.strictEqual(j.status, 1, j.err);
      const data = JSON.parse(j.out);
      const cell = data.diffs.find((d) => `${d.merge} ${d.field}` === HIDDEN);
      assert.ok(cell, `${HIDDEN} is a DIFF`);
      assert.strictEqual(cell.intended, null, `${HIDDEN}: ${cell.intended}`);
      assert.notStrictEqual(cell.newText, base.diffs.find((d) => `${d.merge} ${d.field}` === HIDDEN)?.newText ?? null);
      const plain = data.diffs.filter((d) => !d.intended).map((d) => `${d.merge} ${d.field}`);
      assert.strictEqual(plain[plain.length - 1], 'bindings FIX_LINES', plain.join(', '));
      const plainCells = plain.slice(0, -1);
      assert.ok(plainCells.every((f) => f.startsWith('cells decide:') && f.endsWith(':P1')), plain.join(', '));
      assert.strictEqual(plainCells.length, 21, plain.join(', '));
      const kept = data.diffs.filter((d) => d.intended === 'release-v12').map((d) => `${d.merge} ${d.field}`).sort();
      assert.deepStrictEqual(kept, baseRelease);
      assert.deepStrictEqual(data.release, { version: 12, source: 'manifest' });
      console.log(`    (FIX_LINES 5: ${plain.length} DIFFs without INTENDED, ${kept.length} release-v12)`);
    });

    await test('a golden that does not read, parse or hold a matrix: REPLAY SKIP releases (review-gate.golden.json ...), no RELEASE line, the v12 core exits 1', async () => {
      bind(FAITHFUL);
      if (!fs.existsSync(path.join(v12Old, 'scripts', 'lib', 'review-gate-core.mjs'))) await releaseCore('fd630910', v12Old);
      manifest(v12Old, 12);
      const golden = path.join(COPY, 'templates', 'scripts', 'lib', 'review-gate.golden.json');
      const saved = fs.readFileSync(golden);
      try {
        for (const [text, why] of [[null, 'does not read'], ['{ "about": "cut', 'does not parse'], ['{ "about": "x", "outcomes": {}, "decide": {} }\n', 'is not a golden matrix']]) {
          if (text === null) fs.rmSync(golden);
          else fs.writeFileSync(golden, text);
          const r = await replay(['--old', v12Old], top, COPY_HARNESS);
          const got = lines(r);
          assert.strictEqual(r.status, 1, why);
          assert.deepStrictEqual(got.filter((l) => l.startsWith('REPLAY SKIP releases') || l.startsWith('REPLAY RELEASE')), [`REPLAY SKIP releases (review-gate.golden.json ${why})`]);
          assert.ok(!got.some((l) => l.endsWith(' INTENDED release-v12')), why);
          assert.ok(got.filter(plainDiff).length > 0, why);
        }
      } finally {
        fs.writeFileSync(golden, saved);
      }
    });

    await test('a broken release table: the v12 core with manifest 12 run from that copy is a DIFF without INTENDED, exit 1', async () => {
      bind(FAITHFUL);
      if (!fs.existsSync(path.join(v12Old, 'scripts', 'lib', 'review-gate-core.mjs'))) await releaseCore('fd630910', v12Old);
      manifest(v12Old, 12);
      try {
        for (const [text, why] of BROKEN) {
          fs.writeFileSync(COPY_TABLE, text);
          const r = await replay(['--old', v12Old], top, COPY_HARNESS);
          const got = lines(r);
          assert.strictEqual(r.status, 1, why);
          assert.deepStrictEqual(got.filter((l) => l.startsWith('REPLAY SKIP releases') || l.startsWith('REPLAY RELEASE')), [`REPLAY SKIP releases (${why})`]);
          assert.ok(got.filter(plainDiff).length > 0, why);
        }
      } finally {
        if (fs.existsSync(RELEASES)) fs.copyFileSync(RELEASES, COPY_TABLE);
      }
    });
  }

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
    assert.deepStrictEqual(JSON.parse(j.out), { same: 0, diffs: [], skipped: [{ half: 'gates', path: gates }, { half: 'cells', path: core }], release: null, closure: null });
    // FX7 (f) F2: an --accept file that does not read is one SKIP accept line after every other, the run as without it
    const a = await replay(['--old', empty, '--accept', acceptFile(null, '{ "schema": 1')], top);
    assert.deepStrictEqual([a.status, a.err], [0, ''], a.out);
    assert.deepStrictEqual(lines(a), [`REPLAY SKIP gates (${gates} not found)`, `REPLAY SKIP cells (${core} not found)`, 'REPLAY SKIP accept (unreadable)', 'REPLAY SAME 0']);
    const file = path.join(empty, 'a-file');
    fs.writeFileSync(file, 'x\n');
    for (const bad of [path.join(empty, 'nope'), file]) {
      const b = await replay(['--old', bad], top);
      assert.deepStrictEqual([b.status, b.out, b.err], [2, '', `harness replay: ${bad} is not a directory\n${USAGE_LINE}\n`]);
    }
  });

  await test('usage errors exit 2 with the usage line; --help exits 0; outside a repository with harness.json exit 2', async () => {
    bind(FAITHFUL);
    const empty = tmp('replay-empty-');
    const releaseArgs = ['0', '1000', '1.5', '-1', 'v12', '12x'].map((k) => ['--old', empty, '--release', k]);
    for (const args of [[], ['--old'], ['--old', empty, '--last', '0'], ['--old', empty, '--last', '201'], ['--old', empty, '--last', '1.5'], ['--old', empty, '--nope'], ['--old', empty, '--json', '--json'], ['--old', empty, '--release'], ['--old', empty, '--release', '12', '--release', '12'], ['--old', empty, '--accept'], ['--old', empty, '--accept', 'a.json', '--accept', 'a.json'], ...releaseArgs]) {
      const r = await replay(args, top);
      assert.strictEqual(r.status, 2, `${args.join(' ')}: ${r.out}${r.err}`);
      assert.strictEqual(r.out, '', args.join(' '));
      assert.ok(r.err.endsWith(`${USAGE_LINE}\n`), `${args.join(' ')}: ${r.err}`);
    }
    const help = await replay(['--help'], top);
    assert.deepStrictEqual([help.status, help.out], [0, `${USAGE_LINE}\n`]);
    for (const k of ['1', '999']) {
      const ok = await replay(['--old', empty, '--release', k], top);
      assert.deepStrictEqual([ok.status, ok.err], [0, ''], `--release ${k}: ${ok.out}`);
    }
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
