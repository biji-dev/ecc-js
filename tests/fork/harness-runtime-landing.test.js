/**
 * The landing path through the host runtime (harness v14, DEC-105): the runtime installed from this worktree
 * into a temp HARNESS_HOME (templates/scripts/review-gate.mjs as shipped), a temp repository with the four
 * stubs under core.hooksPath, and `git merge --no-ff` of a task branch onto main through the pre-merge-commit
 * and reference-transaction stubs. No hook runs the review gate: the flow (sync main in, a green full run,
 * then merge) is what guards a landing, so a critical edit no review read lands, and only a rewind or a
 * deletion of main is refused. HOME, HARNESS_HOME and every repository are temp dirs; git reads no user or
 * system config; every spawn runs in its own process group, killed when it returns.
 */

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, '..', '..');
const SKILL = path.join(ROOT, 'skills', 'harness-bootstrap');
const rtUrl = (rel) => pathToFileURL(path.join(SKILL, 'runtime', rel)).href;
const TMP = fs.realpathSync(os.tmpdir());

const made = [];
process.on('exit', () => {
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});
function tmpDir(tag) {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(TMP, `harness-runtime-landing-${tag}-`)));
  made.push(d);
  return d;
}

const HOME = tmpDir('home');
const HH = tmpDir('hh');
// a login shell that prints nothing, so the shim's node lookup never reaches the caller's
const QUIET_SHELL = path.join(tmpDir('shell'), 'login-shell');
fs.writeFileSync(QUIET_SHELL, '#!/bin/sh\nexit 1\n', { mode: 0o755 });

/** No GIT_*, HARNESS_*, NODE_* or host variable of the caller; the host is claude by HARNESS_HOST alone. */
function env(extra = {}) {
  const out = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (/^(GIT_|HARNESS_|NODE_|ZCODE_|CODEX_)/.test(k) || k === 'CLAUDECODE') continue;
    out[k] = v;
  }
  return {
    ...out,
    HOME,
    HARNESS_HOME: HH,
    HARNESS_HOST: 'claude',
    SHELL: QUIET_SHELL,
    GIT_CONFIG_GLOBAL: os.devNull,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CEILING_DIRECTORIES: TMP,
    ...extra,
  };
}

function run(cmd, args, { cwd = HOME, extra = {} } = {}) {
  const r = spawnSync(cmd, args, { cwd, env: env(extra), encoding: 'utf8', timeout: 120000, killSignal: 'SIGKILL', detached: true });
  if (r.pid) {
    try { process.kill(-r.pid, 'SIGKILL'); } catch { /* the group is gone */ }
  }
  return r;
}
const git = (cwd, args, extra) => run('git', args, { cwd, extra });
function ok(cwd, args, extra) {
  const r = git(cwd, args, extra);
  assert.strictEqual(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}
function node(script) {
  const r = run(process.execPath, ['--input-type=module', '-e', script]);
  assert.strictEqual(r.status, 0, `node: ${r.stderr}`);
  return r.stdout;
}

// the runtime, once, as `harness install` lays it out: the copy, `current`, host.json and the shim
const RUNTIME = node(`
  import { copyRuntime, setCurrent } from ${JSON.stringify(rtUrl('install/copy.mjs'))};
  import { writeHost, defaultModels } from ${JSON.stringify(rtUrl('install/hostfile.mjs'))};
  import { writeShim } from ${JSON.stringify(rtUrl('install/shim.mjs'))};
  const skillDir = ${JSON.stringify(SKILL)};
  const rt = copyRuntime({ skillDir, agentsDir: ${JSON.stringify(path.join(ROOT, 'agents'))}, harnessHome: ${JSON.stringify(HH)} });
  setCurrent(${JSON.stringify(HH)}, rt.v);
  writeHost(${JSON.stringify(HH)}, { host: 'alpha', models: defaultModels(skillDir) });
  writeShim({ harnessHome: ${JSON.stringify(HH)}, node: process.execPath });
  process.stdout.write(rt.dir);
`);

const ENGINE = 'src/core/engine.js';
const BASE_JSON = { schema: 1, paths: { critical: ['^src/core/'] } };

function write(dir, rel, text) {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), text);
}

/** A v14 repository: the base bindings, the stubs, core.hooksPath at the main checkout's .githooks, the owner's first commit. */
function repo() {
  const dir = tmpDir('repo');
  ok(dir, ['init', '-q', '-b', 'main']);
  ok(dir, ['config', 'user.email', 'test@example.com']);
  ok(dir, ['config', 'user.name', 'test']);
  ok(dir, ['config', 'commit.gpgsign', 'false']);
  write(dir, '.agents/harness.json', `${JSON.stringify(BASE_JSON, null, 2)}\n`);
  // the registry and the ledgers are the run's, never part of a commit
  write(dir, '.gitignore', '.claude/registry.md\n.codex-runs/\n.claude-runs/\n');
  write(dir, '.claude/registry.md', [
    '# Registry', '<!-- harness:active -->', '| # | Task | Step | Branch | Claimed (UTC) |', '|---|---|---|---|---|',
    '| 0 | mainline | | | |', '<!-- /harness:active -->', '',
  ].join('\n'));
  write(dir, ENGINE, 'a\nb\nc\n');
  write(dir, 'README.md', 'x\n');
  node(`import { writeStubs } from ${JSON.stringify(rtUrl('stubs/index.mjs'))}; await writeStubs({ top: ${JSON.stringify(dir)} });`);
  ok(dir, ['config', 'core.hooksPath', path.join(dir, '.githooks')]);
  ok(dir, ['add', '-A']);
  ok(dir, ['commit', '-qm', 'base']);
  return dir;
}

/** One commit on `branch` (created from main on first use) writing `files`, through the hooks; back on main. -> its sha. */
function commitOn(dir, branch, files) {
  const exists = git(dir, ['rev-parse', '-q', '--verify', `refs/heads/${branch}`]).status === 0;
  ok(dir, ['switch', '-q', ...(exists ? [] : ['-c']), branch]);
  for (const [rel, text] of Object.entries(files)) write(dir, rel, text);
  ok(dir, ['add', '-A']);
  ok(dir, ['commit', '-qm', `work on ${branch}`]);
  const sha = ok(dir, ['rev-parse', 'HEAD']);
  ok(dir, ['switch', '-q', 'main']);
  return sha;
}

/** The guard-log deny lines of HH for the repository at top. */
function denies(top) {
  const dir = path.join(HH, 'guard-log');
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')).sort()
    .flatMap((f) => fs.readFileSync(path.join(dir, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)))
    .filter((e) => e.top === top && e.decision === 'deny');
}

test('the installed runtime carries the shipped review gate, byte for byte', () => {
  const rel = path.join('templates', 'scripts', 'review-gate.mjs');
  assert.ok(fs.readFileSync(path.join(RUNTIME, rel)).equals(fs.readFileSync(path.join(SKILL, rel))), rel);
});

test('DEC-105: a critical edit no review read lands through pre-merge-commit and reference-transaction, a bindings file on the git line changing nothing; a rewind of main is still refused', () => {
  const dir = repo();
  const before = ok(dir, ['rev-parse', 'main']);
  const tip = commitOn(dir, 'task/a', { [ENGINE]: 'A\nb\nc\n' });
  assert.ok(!fs.existsSync(path.join(dir, '.codex-runs')) && !fs.existsSync(path.join(dir, '.claude-runs')), 'no review ledger');
  const loose = path.join(tmpDir('loose'), 'harness.json');
  fs.writeFileSync(loose, `${JSON.stringify({ schema: 1, mainline: 'trunk' })}\n`);
  const r = git(dir, ['merge', '--no-ff', '-m', 'land task/a', 'task/a'], { HARNESS_BINDINGS: loose, HARNESS_BINDINGS_REF: 'task/a' });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(ok(dir, ['rev-parse', 'main^1']), before, 'main before is the first parent');
  assert.strictEqual(ok(dir, ['rev-parse', 'main^2']), tip, 'the task tip is the second parent');
  assert.deepStrictEqual(denies(dir), []);
  const landed = ok(dir, ['rev-parse', 'main']);
  const back = git(dir, ['reset', '-q', '--hard', 'HEAD~1']);
  assert.notStrictEqual(back.status, 0, 'main was rewound');
  assert.match(back.stderr, /harness guard: REFUSE - mainline-rewind: .* Only the owner rewinds or deletes main: ask the owner\.\n/);
  assert.strictEqual(ok(dir, ['rev-parse', 'main']), landed, 'main did not move');
  assert.deepStrictEqual(denies(dir).map((e) => e.rule), ['mainline-rewind']);
});

// ---- G: a guard that fails with no REFUSE line is guard-error; the find_registry exit is marked ----
test('ruleOf: no REFUSE line is guard-error with the first stderr line (a shell error, exit 127); a REFUSE line keeps its rule', () => {
  const out = node(`
    import { ruleOf, runGuard } from ${JSON.stringify(rtUrl('git-hooks/common.mjs'))};
    const cases = ['sh: 1: x: not found\\n', '\\nwarning: x\\n', '', 'harness guard: REFUSE - mainline-rewind: x\\n', 'note\\nharness guard: REFUSE - task T-1 is held in another checkout\\n'];
    const missing = await runGuard({ name: 'pre-commit', script: 'qzx_no_such_command_g\\n', cwd: ${JSON.stringify(TMP)} });
    process.stdout.write(JSON.stringify({ rules: cases.map((s) => ruleOf(s)), code: missing.code, missing: ruleOf(missing.stderr) }));
  `);
  const { rules, code, missing } = JSON.parse(out);
  assert.deepStrictEqual(rules, [
    { rule: 'guard-error', reason: 'sh: 1: x: not found' },
    { rule: 'guard-error', reason: 'warning: x' },
    { rule: 'guard-error', reason: '' },
    { rule: 'mainline-rewind', reason: 'mainline-rewind: x' },
    { rule: 'scope', reason: 'task T-1 is held in another checkout' },
  ]);
  assert.strictEqual(code, 127);
  assert.strictEqual(missing.rule, 'guard-error');
  assert.match(missing.reason, /qzx_no_such_command_g/);
});

test('the guard run outside the working tree refuses with a mark, which ruleOf names outside-worktree', () => {
  const dir = tmpDir('outside');
  ok(dir, ['init', '-q']);
  const r = run('/bin/sh', [path.join(SKILL, 'templates', 'harness-guard.sh')], { cwd: path.join(dir, '.git') });
  assert.strictEqual(r.status, 1, r.stderr);
  const line = 'harness guard: REFUSE - git ran outside the working tree (inside .git, or with --git-dir or GIT_DIR from another directory), where the guard cannot find the registry. Run git from the working tree.';
  assert.strictEqual(r.stderr, `${line}\n`);
  const rule = node(`
    import { ruleOf } from ${JSON.stringify(rtUrl('git-hooks/common.mjs'))};
    process.stdout.write(ruleOf(${JSON.stringify(r.stderr)}).rule);
  `);
  assert.strictEqual(rule, 'outside-worktree');
});
