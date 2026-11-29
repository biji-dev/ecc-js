/**
 * Tests for the guard matrix (biji-dev/ecc-js, harness v14 slice S4, W4 and DEC-42 G12):
 * skills/harness-bootstrap/runtime/guard/matrix.json, matrix.mjs and known-limits.md, and
 * `harness guard matrix` (runtime/commands/guard.mjs). The rows are counted and validated, the whole matrix
 * runs against this worktree's runtime and passes every row, the judge fails a row whose expectation is
 * wrong, the CLI prints its MATRIX line, no scratch root is left behind, and neither a hostile account git
 * config nor the cwd's repository bindings change a row.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, '..', '..');
const SKILL = path.join(ROOT, 'skills', 'harness-bootstrap');
const GUARD_DIR = path.join(SKILL, 'runtime', 'guard');
const HARNESS = path.join(SKILL, 'runtime', 'harness.mjs');
const MATRIX_JSON = path.join(GUARD_DIR, 'matrix.json');
const LIMITS = path.join(GUARD_DIR, 'known-limits.md');
const TOTAL = 76;
const COUNTS = { command: 26, edit: 2, git: 22, limit: 26 };
const OF_13_2 = [
  'c1', 'c2', 'c3', 'c4', 'c5', 'c6', 'c7', 'c8', 'c9', 'c10', 'g1', 'g2', 'g3', 'g4', 'g5', 'm1', 'm2', 'm3', 'm4',
  'o1', 'o2', 'o3', 'f1', 'b1', 'b2', 'd1', 'd2', 'd3', 'd4', 'd5', 'p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8',
  'q1', 'q2', 'q3', 'q5', 'q6', 'q7',
];
const SCRATCH = /^harness-matrix-/;

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    console.log(`  \u2713 ${name}`);
    passed += 1;
  } catch (error) {
    console.log(`  \u2717 ${name}`);
    console.log(`    Error: ${error.message}`);
    failed += 1;
  }
}

const made = [];
function tmp(prefix) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  made.push(dir);
  return dir;
}
const scratchRoots = () => new Set(fs.readdirSync(os.tmpdir()).filter((n) => SCRATCH.test(n)));

/** The env of a child: no GIT_*, NODE_* or HARNESS_* of this process, a temp HOME and HARNESS_HOME. */
function childEnv(home) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!/^(GIT_|NODE_|HARNESS_)/.test(k)) env[k] = v;
  return { ...env, HOME: home, HARNESS_HOME: path.join(home, 'harness-home'), GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1' };
}

/** Runs a command in its own process group; the group is killed at the timeout and when it ends. */
function run(cmd, args, { cwd, env, timeoutMs = 300000 }) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    const kill = () => {
      try { process.kill(-child.pid, 'SIGKILL'); } catch { /* the group is gone */ }
    };
    const timer = setTimeout(kill, timeoutMs);
    child.stdout.on('data', (c) => { stdout += c; });
    child.stderr.on('data', (c) => { stderr += c; });
    child.on('error', (e) => { clearTimeout(timer); kill(); resolve({ status: -1, stdout, stderr: String(e) }); });
    child.on('close', (status) => { clearTimeout(timer); kill(); resolve({ status, stdout, stderr }); });
  });
}

function gitSync(cwd, args, env) {
  const r = spawnSync('git', args, { cwd, env, encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL', detached: true });
  if (r.pid) {
    try { process.kill(-r.pid, 'SIGKILL'); } catch { /* the group is gone */ }
  }
  assert.strictEqual(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
}

const failing = (r) => r.results.filter((x) => !x.ok).map((x) => `${x.id} want ${x.want} got ${x.got}`).join('\n    ');

async function main() {
  console.log('\nharness guard matrix');
  const before = scratchRoots();
  const { loadMatrix, validateRows, knownLimitIds, runMatrix } = await import(pathToFileURL(path.join(GUARD_DIR, 'matrix.mjs')).href);
  const rows = JSON.parse(fs.readFileSync(MATRIX_JSON, 'utf8'));
  const limitsText = fs.readFileSync(LIMITS, 'utf8');

  await test(`matrix.json: ${TOTAL} valid rows, ${Object.values(COUNTS).join('/')} by layer, the 44 of 13.2 with source 13.2`, () => {
    const loaded = loadMatrix(MATRIX_JSON);
    assert.strictEqual(loaded.length, TOTAL);
    const counts = Object.fromEntries(Object.keys(COUNTS).map((l) => [l, loaded.filter((r) => r.layer === l).length]));
    assert.deepStrictEqual(counts, COUNTS);
    assert.strictEqual(OF_13_2.length, 44);
    for (const id of OF_13_2) {
      const r = loaded.find((x) => x.id === id);
      assert.ok(r, `no row ${id}`);
      assert.strictEqual(r.source, '13.2', `${id}: source ${r.source}`);
    }
    for (const r of loaded) assert.strictEqual(r.expect === 'limit', r.layer === 'limit', `${r.id}: expect limit exactly on a limit row`);
  });

  await test('loadMatrix throws on a bad row: a repeated id, an unknown layer, a git row with no setup', () => {
    const one = (patch) => [{ ...rows[0] }, { ...rows.find((r) => r.layer === 'git'), ...patch }];
    const file = path.join(tmp('harness-guard-matrix-bad-'), 'matrix.json');
    for (const [patch, re] of [[{ id: rows[0].id }, /not unique/], [{ layer: 'shell' }, /layer/], [{ setup: undefined }, /setup/]]) {
      fs.writeFileSync(file, JSON.stringify(one(patch)));
      assert.throws(() => loadMatrix(file), re);
    }
  });

  await test('D.4, E.3: validateRows refuses a bad drops or reasonHas, naming the row: on a command row, on an allow row, empty, outside refs/heads/ or not a string', () => {
    const q1 = rows.find((r) => r.id === 'q1');
    assert.deepStrictEqual(q1.drops, ['refs/heads/feature']);
    assert.deepStrictEqual(rows.filter((r) => r.drops !== undefined).map((r) => r.id), ['q1'], 'only q1 carries drops');
    assert.strictEqual(q1.reasonHas, 'git already removed feature; git branch feature ');
    const cases = [
      [rows.find((r) => r.id === 'g1'), ['refs/heads/feature']],
      [rows.find((r) => r.id === 'a1'), ['refs/heads/feature']],
      [q1, []],
      [q1, ['refs/tags/v1']],
    ];
    for (const [row, drops] of cases) {
      const bad = { ...row, drops };
      assert.throws(() => validateRows([bad]), (e) => e.message.startsWith(`matrix row 1 (${row.id}): drops `), `${row.id} with drops ${JSON.stringify(drops)}`);
    }
    const { drops: _drops, ...plain } = q1;
    const reasons = [
      [rows.find((r) => r.id === 'g1'), 'x'],
      [rows.find((r) => r.id === 'a1'), 'x'],
      [plain, ''],
      [plain, 7],
    ];
    for (const [row, reasonHas] of reasons) {
      const bad = { ...row, reasonHas };
      assert.throws(() => validateRows([bad]), (e) => e.message.startsWith(`matrix row 1 (${row.id}): reasonHas `), `${row.id} with reasonHas ${JSON.stringify(reasonHas)}`);
    }
  });

  await test("every limit row's id has a line in known-limits.md, and every line of its Matrix limit rows section is a limit row", () => {
    const ids = knownLimitIds(limitsText);
    const limitRows = rows.filter((r) => r.layer === 'limit').map((r) => r.id);
    for (const id of limitRows) assert.ok(ids.has(id), `known-limits.md has no "- ${id}: " line`);
    for (const id of ids) assert.ok(limitRows.includes(id), `known-limits.md lists ${id}, which is no limit row`);
    assert.strictEqual(knownLimitIds(limitsText, 'Command guard').size, 0, 'the Command guard section holds no row ids');
    assert.strictEqual(knownLimitIds(limitsText, 'Git layer').size, 0, 'the Git layer section holds no row ids');
    assert.ok(/^## Git layer\n\n- A refused rename onto the mainline \(git branch -M <mainline> from another branch\): /m.test(limitsText), 'the Git layer bullet');
  });

  let wall = null;
  await test(`runMatrix over every row with this worktree's runtime: ${TOTAL}/${TOTAL}`, async () => {
    const times = [];
    const t0 = Date.now();
    const r = await runMatrix({ runtimeDir: SKILL, log: (l) => { const m = /^MATRIX row (\S+) \S+ (\d+) ms$/.exec(l); if (m) times.push([m[1], Number(m[2])]); } });
    wall = Date.now() - t0;
    const slowest = times.reduce((a, b) => (b[1] > a[1] ? b : a), ['-', -1]);
    console.log(`    matrix wall time ${wall} ms; slowest row ${slowest[0]} ${slowest[1]} ms`);
    assert.strictEqual(r.total, TOTAL, `total ${r.total}`);
    assert.strictEqual(r.passed, r.total, `failing rows:\n    ${failing(r)}`);
  });

  await test('the judge is not vacuous: g1 expecting allow, m1 expecting the landing-check refusal DEC-105 removed, a limit row known-limits.md lacks and a drops ref the setup lacks all FAIL', async () => {
    const changed = rows.map((r) => {
      if (r.id === 'g1') return { ...r, expect: 'allow', rule: null };
      if (r.id === 'm1') return { ...r, expect: 'refuse', rule: 'landing-check' };
      if (r.id === 'q1') return { ...r, drops: ['refs/heads/nope'] };
      return r;
    });
    const lacking = limitsText.split('\n').filter((l) => !l.startsWith('- c1: ')).join('\n');
    const r = await runMatrix({ runtimeDir: SKILL, rows: changed, limitsText: lacking, only: new Set(['g1', 'm1', 'c1', 'c2', 'q1']) });
    const by = Object.fromEntries(r.results.map((x) => [x.id, x]));
    assert.deepStrictEqual([by.g1.ok, by.g1.got], [false, 'refuse no-verify']);
    assert.deepStrictEqual([by.m1.ok, by.m1.got], [false, 'allow']);
    assert.deepStrictEqual([by.c1.ok, by.c1.got], [false, 'not in known-limits.md']);
    assert.deepStrictEqual([by.q1.ok, by.q1.got], [false, 'drops names refs/heads/nope, which the setup does not hold']);
    assert.strictEqual(by.c2.ok, true, 'c2 is still listed');
    assert.deepStrictEqual([r.passed, r.total], [1, 5]);
  });

  await test('harness guard matrix --only g1,m1,c1,e1 prints MATRIX 4/4 and exits 0; harness guard nope prints the usage line and exits 1', async () => {
    const home = tmp('harness-guard-matrix-home-');
    const r = await run(process.execPath, [HARNESS, 'guard', 'matrix', '--only', 'g1,m1,c1,e1'], { cwd: home, env: childEnv(home) });
    assert.deepStrictEqual([r.status, r.stdout], [0, 'MATRIX 4/4\n'], r.stderr);
    const u = await run(process.execPath, [HARNESS, 'guard', 'nope'], { cwd: home, env: childEnv(home) });
    assert.deepStrictEqual([u.status, u.stdout, u.stderr], [1, '', 'harness guard: usage: harness guard matrix [--only <id,id,...>] | audit [--days <n>] [--no-matrix] | check [<dir>]\n']);
    assert.ok(!fs.existsSync(path.join(home, 'harness-home', 'guard-log')), 'the matrix wrote the guard log of the HARNESS_HOME it was given');
  });

  await test('DEC-44(2): a hostile account git config (hooksPath /dev/null, gpgsign, a templateDir whose pre-push passes) and GIT_DIR change no row', async () => {
    const dir = tmp('harness-guard-matrix-hostile-');
    const template = path.join(dir, 'template');
    fs.mkdirSync(path.join(template, 'hooks'), { recursive: true });
    fs.writeFileSync(path.join(template, 'hooks', 'pre-push'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const config = path.join(dir, 'gitconfig');
    fs.writeFileSync(config, `[core]\n\thooksPath = /dev/null\n[commit]\n\tgpgsign = true\n[init]\n\ttemplateDir = ${template}\n`);
    const saved = {};
    for (const k of ['GIT_CONFIG_GLOBAL', 'GIT_DIR', 'GIT_AUTHOR_NAME']) saved[k] = process.env[k];
    try {
      process.env.GIT_CONFIG_GLOBAL = config;
      process.env.GIT_DIR = '/nonexistent';
      delete process.env.GIT_AUTHOR_NAME;
      // rows that refuse (a rewind; a force-push, which the template's pre-push would pass) and one that goes
      const r = await runMatrix({ runtimeDir: SKILL, only: new Set(['n2', 'm3', 'a1']) });
      assert.deepStrictEqual([r.passed, r.total], [3, 3], `failing rows:\n    ${failing(r)}`);
    } finally {
      for (const [k, v] of Object.entries(saved)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  await test(`harness guard matrix from a repository binding command-guard.MAINLINE ["trunk"] gives the same ${TOTAL}/${TOTAL}`, async () => {
    const home = tmp('harness-guard-matrix-home-');
    const repo = tmp('harness-guard-matrix-books-');
    const env = childEnv(home);
    gitSync(repo, ['init', '-q', '-b', 'trunk'], env);
    fs.mkdirSync(path.join(repo, '.agents'));
    const json = { schema: 1, project: 'books', mainline: 'trunk', bindings: { 'command-guard': { MAINLINE: ['trunk'] } } };
    fs.writeFileSync(path.join(repo, '.agents', 'harness.json'), `${JSON.stringify(json, null, 2)}\n`);
    const r = await run(process.execPath, [HARNESS, 'guard', 'matrix'], { cwd: repo, env });
    assert.deepStrictEqual([r.status, r.stdout.split('\n').filter(Boolean).pop()], [0, `MATRIX ${TOTAL}/${TOTAL}`], `${r.stdout}${r.stderr}`);
  });

  await test('no harness-matrix-* scratch root is left in os.tmpdir()', () => {
    const left = [...scratchRoots()].filter((n) => !before.has(n));
    assert.deepStrictEqual(left, []);
  });

  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
  console.log(`\nPassed: ${passed}`);
  console.log(`Failed: ${failed}`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
  process.exit(1);
});
