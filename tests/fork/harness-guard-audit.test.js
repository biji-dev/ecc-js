/**
 * Tests for the guard audit (biji-dev/ecc-js, harness v14 slice S4, W4 and DEC-42 G13):
 * runtime/migrate/check.mjs guardChecks, runtime/guard/audit.mjs (citeFindings, refusalSection,
 * installSection, auditPage) and `harness guard check` and `harness guard audit` (runtime/commands/guard.mjs).
 * Every repository, HOME and HARNESS_HOME is a temp dir; git reads an empty global config and no system
 * config; a child runs in its own process group, killed when it ends or at its timeout.
 */

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, '..', '..');
const SKILL = path.join(ROOT, 'skills', 'harness-bootstrap');
const RUNTIME = path.join(SKILL, 'runtime');
const HARNESS = path.join(RUNTIME, 'harness.mjs');
const GUARD_DIR = path.join(RUNTIME, 'guard');
const load = (rel) => import(pathToFileURL(path.join(RUNTIME, rel)).href);

const TMP = fs.realpathSync(os.tmpdir());
const made = [];
function tmpDir(tag) {
  const d = fs.realpathSync(fs.mkdtempSync(path.join(TMP, `harness-guard-audit-${tag}-`)));
  made.push(d);
  return d;
}

// git reads an empty global config and no system config, and finds no repository above a temp dir; HOME and
// HARNESS_HOME are temp, so nothing here falls back to the real ones
const BASE = tmpDir('base');
const GITCONFIG = path.join(BASE, 'gitconfig');
fs.writeFileSync(GITCONFIG, '');
for (const k of Object.keys(process.env)) if (/^(GIT_|HARNESS_)/.test(k)) delete process.env[k];
Object.assign(process.env, {
  HOME: path.join(BASE, 'home'),
  HARNESS_HOME: path.join(BASE, 'harness-home'),
  GIT_CONFIG_GLOBAL: GITCONFIG,
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CEILING_DIRECTORIES: TMP,
});
fs.mkdirSync(process.env.HOME);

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

/** git in cwd, in its own process group (killed when it ends); a non-zero exit fails the test. */
function git(cwd, args) {
  const r = spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL', detached: true });
  if (r.pid) {
    try { process.kill(-r.pid, 'SIGKILL'); } catch { /* the group is gone */ }
  }
  assert.strictEqual(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}

/** The env of a child: no GIT_*, NODE_* or HARNESS_* of this process; HOME, HARNESS_HOME and the git config temp. */
function childEnv(home, harnessHome) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!/^(GIT_|NODE_|HARNESS_)/.test(k)) env[k] = v;
  return { ...env, HOME: home, HARNESS_HOME: harnessHome, GIT_CONFIG_GLOBAL: GITCONFIG, GIT_CONFIG_NOSYSTEM: '1', GIT_CEILING_DIRECTORIES: TMP };
}

/** Runs node harness.mjs args in its own process group; the group is killed at the timeout and when it ends. */
function harness(args, { cwd, env, timeoutMs = 120000 }) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [HARNESS, ...args], { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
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

function put(top, rel, text, mode) {
  const file = path.join(top, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof text === 'string' ? text : `${JSON.stringify(text, null, 2)}\n`);
  if (mode) fs.chmodSync(file, mode);
}

const lines = (...ls) => `${ls.join('\n')}\n`;
const lastLine = (s) => String(s).split('\n').filter(Boolean).pop();

const PAGE = '.agents/skills/task-runner/SKILL.md';
const RUNNER = '$HARNESS_HOME/runtime/current/reference/runner.md';
const HJ = { schema: 1, project: 'shop', home: 'alpha', mainline: 'main', idPattern: 'SHOP-[0-9]+' };
const RELATIVE = (abs) => `core.hooksPath is .githooks, a relative path: git reads it from the directory a command runs in, so a git command run inside .git runs no hook: git config core.hooksPath ${abs}`;

/**
 * A checked v14 repository, as harness-migrate-check.test.js builds one: harness.json, the four stubs, the page,
 * AGENTS.md, .gitignore, the upstream notes, settings and package.json, committed with the identity in its own
 * config, then core.hooksPath set to its absolute .githooks. `markers`: a directory an executable
 * .githooks/pre-commit.local and package.json's scripts each write a file into when run. -> top
 */
async function v14Repo(tag, { project = 'shop', markers = null } = {}) {
  const { writeStubs } = await load('stubs/index.mjs');
  const top = tmpDir(tag);
  git(top, ['init', '-q', '-b', 'main']);
  for (const [k, v] of [['user.name', 'fixture'], ['user.email', 'fixture@example.invalid'], ['commit.gpgsign', 'false']]) git(top, ['config', k, v]);
  put(top, '.agents/harness.json', { ...HJ, project });
  await writeStubs({ top });
  put(top, PAGE, lines('---', 'name: task-runner', `description: the ${project} task runner page`, '---', '', `# Task runner: ${project}`, '', '## Plan', '', '## Ids', '', '## Product rules', '', `The runner: ${RUNNER}`));
  put(top, 'AGENTS.md', lines('# Agents', '', '<!-- harness:begin pointer -->', `The project page: ${PAGE}. The runner: ${RUNNER}.`, '<!-- harness:end pointer -->'));
  put(top, '.gitignore', lines('node_modules/', '.agents/harness/daily/'));
  put(top, 'docs/harness/upstream-notes.md', lines('# Upstream notes'));
  put(top, '.claude/settings.json', { hooks: { PostToolUse: [{ matcher: 'Edit|Write', hooks: [{ type: 'command', command: 'npx prettier --write .', timeout: 30 }] }] } });
  if (markers) {
    put(top, '.githooks/pre-commit.local', lines('#!/bin/sh', `echo ran > '${path.join(markers, 'hook')}'`), 0o755);
    const write = (name) => `node -e "require('fs').writeFileSync('${path.join(markers, name)}', 'ran')"`;
    put(top, 'package.json', { name: project, private: true, scripts: { prepare: write('prepare'), postinstall: write('postinstall'), test: write('test') } });
  } else {
    put(top, 'package.json', { name: project, private: true });
  }
  git(top, ['add', '-A']);
  git(top, ['commit', '-q', '-m', 'v14']);
  // set after the commit: no stub ever runs here
  git(top, ['config', 'core.hooksPath', path.join(top, '.githooks')]);
  return top;
}

const MARKERS = tmpDir('markers');
let good = null;
/** The good repository (shop), built once: markers wired, every check OK. */
async function goodRepo() {
  good ??= await v14Repo('shop', { markers: MARKERS });
  return good;
}

/** Every path under dir (relative, sorted), with its mtime when `withTimes`. */
function walk(dir, withTimes) {
  const out = [];
  const go = (rel) => {
    for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
      const child = rel ? `${rel}/${e.name}` : e.name;
      out.push(withTimes ? `${child} ${fs.lstatSync(path.join(dir, child)).mtimeMs}` : child);
      if (e.isDirectory()) go(child);
    }
  };
  go('');
  return out.sort();
}

function writeHome(dir, { host = 'alpha', repos = null } = {}) {
  if (host) put(dir, 'host.json', { schema: 1, host, models: {} });
  if (repos) put(dir, 'repos.json', { schema: 2, repos });
}

/** The template's module, imported with the cwd at a temp dir and no bindings variable, so no repository binds it. */
async function importGuard() {
  const was = process.cwd();
  try {
    process.chdir(tmpDir('import'));
    return await import(pathToFileURL(path.join(SKILL, 'templates', 'command-guard.mjs')).href);
  } finally {
    process.chdir(was);
  }
}

const pad = (n) => String(n).padStart(2, '0');
const localDate = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const today = new Date();
/** Today's local midnight plus h hours, in ms. */
const todayAt = (h) => new Date(today.getFullYear(), today.getMonth(), today.getDate(), h).getTime();
const NOON = todayAt(12);
const DAY_MS = 86400000;

async function main() {
  console.log('\nharness guard audit');

  await test('guardChecks: a checked v14 repo is code 0 with bindings, stubs, hooksPath and own hooks OK; relative .githooks, a missing stub and a PROTECTED entry that does not compile FAIL', async () => {
    const { guardChecks } = await load('migrate/check.mjs');
    const top = await v14Repo('checks');
    const abs = path.join(top, '.githooks');
    const ok = await guardChecks({ top, runtimeDir: SKILL });
    assert.deepStrictEqual(ok, {
      code: 0,
      items: [
        { status: 'OK', what: 'bindings .agents/harness.json' },
        { status: 'OK', what: 'stubs 4 current' },
        { status: 'OK', what: 'core.hooksPath .githooks' },
        { status: 'OK', what: 'no own hook runs a harness file that is gone' },
      ],
    });
    git(top, ['config', 'core.hooksPath', '.githooks']);
    const rel = await guardChecks({ top, runtimeDir: SKILL });
    assert.strictEqual(rel.code, 1);
    assert.deepStrictEqual(rel.items.filter((x) => x.status === 'FAIL'), [{ status: 'FAIL', what: RELATIVE(abs) }]);
    git(top, ['config', 'core.hooksPath', abs]);
    const stub = fs.readFileSync(path.join(abs, 'pre-push'));
    fs.rmSync(path.join(abs, 'pre-push'));
    const missing = await guardChecks({ top, runtimeDir: SKILL });
    assert.strictEqual(missing.code, 1);
    assert.deepStrictEqual(missing.items.filter((x) => x.status === 'FAIL'), [{ status: 'FAIL', what: 'stub .githooks/pre-push missing' }]);
    fs.writeFileSync(path.join(abs, 'pre-push'), stub, { mode: 0o755 });
    put(top, '.agents/harness.json', { ...HJ, bindings: { 'edit-guard': { PROTECTED: [{ re: '(' }] } } });
    const dec44 = await guardChecks({ top, runtimeDir: SKILL });
    assert.strictEqual(dec44.code, 1);
    const fails = dec44.items.filter((x) => x.status === 'FAIL');
    assert.strictEqual(fails.length, 1, JSON.stringify(dec44.items));
    assert.match(fails[0].what, /^bindings bindings\.edit-guard\.PROTECTED\[0\]: does not compile: .*; the guard drops it$/);
  });

  await test('harness guard check: OK in a checked repo (exit 0); a relative hooksPath ends GUARD CHECK FAIL 1 (exit 1); no harness.json up from the cwd: exit 1', async () => {
    const top = await v14Repo('cli-check');
    const home = tmpDir('cli-check-home');
    const env = childEnv(home, path.join(home, 'harness-home'));
    const ok = await harness(['guard', 'check'], { cwd: top, env });
    assert.strictEqual(ok.status, 0, `${ok.stdout}${ok.stderr}`);
    assert.deepStrictEqual(ok.stdout.split('\n').filter(Boolean), [
      'GUARD check OK bindings .agents/harness.json',
      'GUARD check OK stubs 4 current',
      'GUARD check OK core.hooksPath .githooks',
      'GUARD check OK no own hook runs a harness file that is gone',
      'GUARD CHECK OK',
    ]);
    git(top, ['config', 'core.hooksPath', '.githooks']);
    const rel = await harness(['guard', 'check'], { cwd: top, env });
    assert.strictEqual(rel.status, 1, `${rel.stdout}${rel.stderr}`);
    assert.ok(rel.stdout.includes(`GUARD check FAIL ${RELATIVE(path.join(top, '.githooks'))}\n`), rel.stdout);
    assert.strictEqual(lastLine(rel.stdout), 'GUARD CHECK FAIL 1');
    const empty = tmpDir('cli-check-empty');
    const none = await harness(['guard', 'check'], { cwd: empty, env });
    assert.strictEqual(none.status, 1, `${none.stdout}${none.stderr}`);
    assert.ok(none.stdout.includes(`GUARD CHECK FAIL no .agents/harness.json up from ${empty}`), `${none.stdout}${none.stderr}`);
  });

  await test("citeFindings: with the real cites, known-limits.md and the template's check, all six rules are cited; a matrix-only cite is known only with its accepted line; a missing cite or catch is a FINDING", async () => {
    const { citeFindings } = await load('guard/audit.mjs');
    const { knownLimitIds } = await load('guard/matrix.mjs');
    const guard = await importGuard();
    const cites = JSON.parse(fs.readFileSync(path.join(GUARD_DIR, 'cites.json'), 'utf8'));
    const limits = fs.readFileSync(path.join(GUARD_DIR, 'known-limits.md'), 'utf8');
    const cwd = tmpDir('cites');
    const run = (c, text = limits) => citeFindings({ rules: guard.RULES, cites: c, knownIds: knownLimitIds(text, 'Accepted findings'), check: guard.check, cwd });
    const real = run(cites);
    assert.strictEqual(guard.RULES.length, 6);
    assert.deepStrictEqual(real.map((f) => [f.rule, f.status]), guard.RULES.map((r) => [r, 'cited']));
    const by = Object.fromEntries(real.map((f) => [f.rule, f.text]));
    assert.strictEqual(by['no-verify'], 'cited 2026-11-19 (state-file)');
    assert.strictEqual(by['remote-change'], 'cited 2026-11-23 (transcript)');
    const matrixOnly = { ...cites, 'unbounded-wait': { ...cites['unbounded-wait'], source: 'matrix' } };
    const wait = (text) => run(matrixOnly, text).find((f) => f.rule === 'unbounded-wait');
    const known = wait('## Accepted findings\n\n- cite-unbounded-wait: a matrix probe only\n');
    assert.deepStrictEqual([known.status, known.text], ['known', 'known (cite-unbounded-wait): matrix only']);
    const lacking = wait(limits);
    assert.deepStrictEqual([lacking.status, lacking.text], ['finding', 'FINDING matrix only: no real command cites it']);
    const { 'remote-change': _gone, ...noRemote } = cites;
    const remote = run(noRemote).find((f) => f.rule === 'remote-change');
    assert.deepStrictEqual([remote.status, remote.text], ['finding', 'FINDING no cite']);
    const status = run({ ...cites, 'no-verify': { ...cites['no-verify'], cmd: 'git status' } }).find((f) => f.rule === 'no-verify');
    assert.deepStrictEqual([status.status, status.text], ['finding', 'FINDING the cite no longer gets deny: got none']);
    assert.deepStrictEqual(fs.readdirSync(cwd), [], 'the cites ran in an empty cwd and left nothing');
  });

  await test("refusalSection: the window's guard log by kind, the made-up rule under To look at, a line 8 days old counted nowhere; an empty log says none", async () => {
    const { refusalSection } = await load('guard/audit.mjs');
    const { guardLogFile } = await load('guard/log.mjs');
    const hh = tmpDir('log-home');
    const entry = (t, decision, rule, cmd) => ({ at: new Date(t).toISOString(), project: 'shop', top: '/work/shop', session: null, host: 'alpha', decision, rule, reason: 'r', cmd });
    const append = (e) => {
      const file = guardLogFile(hh, new Date(e.at));
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.appendFileSync(file, `${JSON.stringify(e)}\n`);
    };
    const madeUp = entry(todayAt(5), 'deny', 'made-up', 'make deploy');
    for (const e of [
      entry(todayAt(1), 'deny', 'no-verify', 'git commit --no-verify -m x'),
      entry(todayAt(2), 'deny', 'unbounded-wait', 'until false; do sleep 5; done'),
      entry(todayAt(3), 'failopen', 'guard-error', 'git status'),
      entry(todayAt(4), 'ask', 'landing-override', 'HARNESS_LANDING=owner git merge --no-ff feature'),
      madeUp,
      entry(NOON - 8 * DAY_MS, 'deny', 'no-verify', 'git push --no-verify'),
    ]) append(e);
    assert.strictEqual(fs.readdirSync(path.join(hh, 'guard-log')).length, 2, 'today and the old day');
    const r = refusalSection({ harnessHome: hh, sinceMs: NOON - 7 * DAY_MS, untilMs: NOON });
    assert.deepStrictEqual(r.lines, [
      'real 1 | habit 1 | falseAlarm 0 | selfFail 1 | ownerKey 0 | other 1 | asks 1 (false 0) | failopen 1',
      'By rule: made-up 1, no-verify 1, unbounded-wait 1',
      'To look at (falseAlarm and other, at most 10):',
      `- ${madeUp.at} shop made-up other: make deploy`,
    ]);
    assert.deepStrictEqual(r.lookAt.map((x) => [x.rule, x.class]), [['made-up', 'other']]);
    const empty = refusalSection({ harnessHome: tmpDir('log-empty'), sinceMs: NOON - 7 * DAY_MS, untilMs: NOON });
    assert.deepStrictEqual(empty.lines, [
      'real 0 | habit 0 | falseAlarm 0 | selfFail 0 | ownerKey 0 | other 0 | asks 0 (false 0) | failopen 0',
      'By rule: none',
      'To look at: none',
    ]);
    assert.deepStrictEqual(empty.lookAt, []);
  });

  let installHome = null;
  let ledger = null;
  await test('installSection: shop OK, ledger SKIP missing, books SKIP home beta, findings 0, and read-only (the index stale, no write under .git, no hook or package script run); a relative hooksPath is a FAIL line and a finding', async () => {
    const { installSection } = await load('guard/audit.mjs');
    const shop = await goodRepo();
    ledger = path.join(tmpDir('gone'), 'ledger');
    const books = tmpDir('books');
    installHome = tmpDir('installs');
    const repos = [
      { project: 'shop', path: shop, home: 'alpha' },
      { project: 'ledger', path: ledger, home: 'alpha' },
      { project: 'books', path: books, home: 'beta' },
    ];
    writeHome(installHome, { repos });
    // a stale index: a tracked file's mtime forward, its content the same, so an index refresh would rewrite .git/index
    const future = Date.now() / 1000 + 3600;
    fs.utimesSync(path.join(shop, 'AGENTS.md'), future, future);
    const index = path.join(shop, '.git', 'index');
    const snap = () => {
      const st = fs.statSync(index);
      return {
        top: fs.statSync(shop).mtimeMs,
        index: [st.mtimeMs, st.size, crypto.createHash('sha256').update(fs.readFileSync(index)).digest('hex')],
        git: walk(path.join(shop, '.git'), true),
        files: walk(shop, false),
      };
    };
    const before = snap();
    const r = await installSection({ harnessHome: installHome, host: 'alpha', runtimeDir: SKILL });
    assert.deepStrictEqual(snap(), before, 'installSection changed the repository');
    assert.deepStrictEqual(fs.readdirSync(MARKERS), [], 'a hook or a package script ran');
    assert.deepStrictEqual(r.lines, ['- shop: OK', `- ledger: SKIP missing ${ledger}`, '- books: SKIP home beta']);
    assert.deepStrictEqual(r.findings, []);
    const cart = await v14Repo('cart', { project: 'cart' });
    git(cart, ['config', 'core.hooksPath', '.githooks']);
    writeHome(installHome, { repos: [...repos, { project: 'cart', path: cart, home: 'alpha' }] });
    const four = await installSection({ harnessHome: installHome, host: 'alpha', runtimeDir: SKILL });
    const line = `- cart: FAIL ${RELATIVE(path.join(cart, '.githooks'))}`;
    assert.deepStrictEqual(four.lines, ['- shop: OK', `- ledger: SKIP missing ${ledger}`, line, '- books: SKIP home beta']);
    assert.strictEqual(four.findings.length, 1);
    writeHome(installHome, { repos });
  });

  await test('auditPage: a stubbed matrix gives MATRIX 75/76 and its FAIL line, findings 1 (ledger a SKIP), every heading in order; --no-matrix runs no matrix; no host.json says no host', async () => {
    const { auditPage } = await load('guard/audit.mjs');
    assert.ok(installHome, 'the installSection case built the harness home');
    let calls = 0;
    const runMatrixFn = async ({ runtimeDir }) => {
      calls += 1;
      assert.strictEqual(runtimeDir, SKILL);
      return { results: [{ id: 'g1', ok: false, want: 'refuse no-verify', got: 'allow' }], passed: 75, total: 76 };
    };
    const date = localDate(NOON);
    const window = `${localDate(NOON - 7 * DAY_MS)} to ${date}`;
    const r = await auditPage({ harnessHome: installHome, runtimeDir: SKILL, now: NOON, runMatrixFn });
    const page = r.text.split('\n');
    assert.strictEqual(calls, 1);
    assert.ok(page.includes('MATRIX 75/76'), r.text);
    assert.ok(page.includes('- FAIL g1 want refuse no-verify got allow'), r.text);
    assert.strictEqual(r.findings.length, 1, JSON.stringify(r.findings));
    assert.deepStrictEqual(page.filter((l) => l.startsWith('#')), [
      `# Guard audit: alpha ${date}`, '## Matrix', '## Rules and cites', `## Refusals ${window} (guard log)`, '## Installs on alpha',
    ]);
    assert.ok(page.includes('- remote-change: cited 2026-11-23 (transcript)'), r.text);
    assert.ok(page.includes('- no-verify: cited 2026-11-19 (state-file)'), r.text);
    assert.ok(page.includes(`- ledger: SKIP missing ${ledger}`), r.text);
    assert.strictEqual(lastLine(r.text), 'Findings: 1');
    assert.ok(/^[\x20-\x7e\n]*$/.test(r.text), 'the page is plain ASCII');
    const off = await auditPage({ harnessHome: installHome, runtimeDir: SKILL, now: NOON, matrix: false, runMatrixFn });
    const offPage = off.text.split('\n');
    assert.strictEqual(calls, 1, 'matrix false runs no matrix');
    assert.strictEqual(offPage[offPage.indexOf('## Matrix') + 1], 'matrix: not run (--no-matrix)');
    assert.strictEqual(off.findings.length, 0);
    assert.strictEqual(lastLine(off.text), 'Findings: 0');
    const nohost = tmpDir('nohost');
    const n = await auditPage({ harnessHome: nohost, runtimeDir: SKILL, now: NOON, matrix: false });
    const nPage = n.text.split('\n');
    assert.strictEqual(nPage[0], `# Guard audit: no host ${date}`);
    assert.strictEqual(nPage[nPage.indexOf('## Installs on no host') + 1], '- no host name: harness host set <name> names this host');
  });

  await test('harness guard audit --no-matrix: exit 0, AUDIT OK <home>/guard-audit/<date>.md holding the printed page, the repo unchanged; --days 0 exits 2', async () => {
    const shop = await goodRepo();
    const hh = tmpDir('cli-audit-hh');
    writeHome(hh, { repos: [{ project: 'shop', path: shop, home: 'alpha' }] });
    const home = tmpDir('cli-audit-home');
    const env = childEnv(home, hh);
    const status = () => git(shop, ['--no-optional-locks', 'status', '--porcelain', '--untracked-files=all']);
    assert.strictEqual(status(), '');
    const files = walk(shop, false);
    const dates = [localDate(Date.now())];
    const r = await harness(['guard', 'audit', '--no-matrix'], { cwd: home, env });
    dates.push(localDate(Date.now()));
    assert.strictEqual(r.status, 0, `${r.stdout}${r.stderr}`);
    const out = r.stdout.split('\n');
    assert.strictEqual(out.pop(), '');
    const last = out.pop();
    const m = /^AUDIT OK (.+)$/.exec(last);
    assert.ok(m, last);
    assert.ok(dates.some((d) => m[1] === path.join(hh, 'guard-audit', `${d}.md`)), m[1]);
    assert.strictEqual(fs.readFileSync(m[1], 'utf8'), `${out.join('\n')}\n`);
    assert.ok(out.includes('- shop: OK'), r.stdout);
    assert.ok(out.includes('matrix: not run (--no-matrix)'), r.stdout);
    assert.deepStrictEqual(fs.readdirSync(path.join(hh, 'guard-audit')), [path.basename(m[1])], 'no temp file left');
    assert.strictEqual(status(), '');
    assert.deepStrictEqual(walk(shop, false), files);
    assert.deepStrictEqual(fs.readdirSync(MARKERS), []);
    const bad = await harness(['guard', 'audit', '--days', '0'], { cwd: home, env });
    assert.strictEqual(bad.status, 2, `${bad.stdout}${bad.stderr}`);
    assert.match(bad.stderr, /^harness guard: usage: harness guard matrix .*audit.*check/);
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
