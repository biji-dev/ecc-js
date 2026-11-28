/**
 * Tests for skills/harness-bootstrap/templates/run-gates.sh (biji-dev/ecc-js):
 * the never-bail verification runner, its result lines, exit status and scoped mode.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const TEMPLATE = path.join(ROOT, 'skills', 'harness-bootstrap', 'templates', 'run-gates.sh');

/**
 * Hermetic git env for every spawn: all inherited GIT_* variables are dropped first (a stray
 * GIT_DIR or GIT_INDEX_FILE would redirect the fixtures), then no global or system config
 * (and so no global hooks) is read. HOME, HARNESS_HOME and HARNESS_LEASE_DIR are temp dirs and
 * HARNESS_BINDINGS is off, so no run reaches this host's home, its leases or a repository's
 * bindings. `extra` is applied last.
 */
const SAFE_HOME = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'run-gates-home-')));
const SAFE = {
  HOME: SAFE_HOME,
  HARNESS_HOME: path.join(SAFE_HOME, '.harness'),
  HARNESS_LEASE_DIR: path.join(SAFE_HOME, 'leases'),
  HARNESS_BINDINGS: 'off',
};
function gitEnv(extra = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith('GIT_')) delete env[key];
  }
  return { ...env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1', ...SAFE, ...extra };
}

const OPEN_MARKER = '# >>> harness:gates';
const CLOSE_MARKER = '# <<< harness:gates';

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    console.log(`  ✓ ${name}`);
    passed += 1;
  } catch (error) {
    console.log(`  ✗ ${name}`);
    console.log(`    Error: ${error.message}`);
    failed += 1;
  }
}

function tmp(prefix) {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

function git(cwd, ...args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: gitEnv() });
  assert.strictEqual(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout;
}

/** Replace ONLY the text between the two gate markers, keeping the marker lines. */
function withGates(source, gates) {
  const open = source.indexOf(OPEN_MARKER);
  const close = source.indexOf(CLOSE_MARKER);
  assert.ok(open !== -1 && close > open, 'template has both harness:gates markers');
  const afterOpen = source.indexOf('\n', open) + 1;
  const out = source.slice(0, afterOpen) + gates.map(g => `${g}\n`).join('') + source.slice(close);
  assert.notStrictEqual(out, source, 'gate replacement applied');
  assert.ok(out.includes(gates[0]), 'new gate text present');
  return out;
}

/** A temp git repo with one commit; the runner (given text) is committed at scripts/run-gates.sh. */
function makeRepo(runnerText) {
  const dir = tmp('run-gates-');
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'config', 'user.email', 'test@example.com');
  git(dir, 'config', 'user.name', 'Test');
  git(dir, 'config', 'commit.gpgsign', 'false');
  git(dir, 'config', 'core.hooksPath', os.devNull);
  fs.mkdirSync(path.join(dir, 'scripts'));
  fs.writeFileSync(path.join(dir, 'scripts', 'run-gates.sh'), runnerText);
  fs.writeFileSync(path.join(dir, 'README.md'), '# fixture\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'init');
  return dir;
}

/**
 * Runs the runner in `repo`. By default the result cache is off and instant-failure notes are
 * off, so one test's earlier run never answers another's and FAIL lines keep the plain shape;
 * admission is off (the fixture repos have no admission script) and an inherited HARNESS_ROLE is
 * dropped (an executor's FULL run is refused); pass `cache: true` to use the real cache, and `env`
 * to override anything.
 */
function runnerEnv(repo, args, { logDir, env: extraEnv, cache } = {}) {
  const base = { RUN_GATES_INSTANT_SECS: '0', RUN_GATES_ADMIT: '' };
  if (!cache) base.RUN_GATES_NO_CACHE = '1';
  const env = gitEnv({ ...base, ...extraEnv });
  delete env.RUN_GATES_LOG_DIR;
  if (!(extraEnv && 'HARNESS_ROLE' in extraEnv)) delete env.HARNESS_ROLE;
  if (cache && !(extraEnv && 'RUN_GATES_NO_CACHE' in extraEnv)) delete env.RUN_GATES_NO_CACHE;
  if (logDir) env.RUN_GATES_LOG_DIR = logDir;
  return { cmd: ['bash', [path.join(repo, 'scripts', 'run-gates.sh'), ...args]], env };
}

function run(repo, args, opts = {}) {
  const { cmd, env } = runnerEnv(repo, args, opts);
  const r = spawnSync(cmd[0], cmd[1], { cwd: repo, env, encoding: 'utf8' });
  const lines = r.stdout.split('\n').filter(l => l !== '');
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, lines };
}

const SOURCE = fs.readFileSync(TEMPLATE, 'utf8');

/** Gates for the never-bail case; `marker` is touched by `ok` so tests can see it ran. */
function neverBailGates(markerFile) {
  return [
    "gate bad always 'echo bad-out; echo bad-err >&2; exit 3'",
    `gate ok always 'echo ok-out; touch ${markerFile}'`,
    "gate bad2 always 'false'",
  ];
}

// ── template shape ───────────────────────────────────────────────────────────

console.log('\nrun-gates.sh: template');

test('template parses with bash -n', () => {
  const r = spawnSync('bash', ['-n', TEMPLATE], { encoding: 'utf8', env: gitEnv() });
  assert.strictEqual(r.status, 0, r.stderr);
});

test('template has header, markers, SCOPED_PATHS and default gates', () => {
  const lines = SOURCE.split('\n');
  assert.strictEqual(lines[0], '#!/usr/bin/env bash');
  assert.ok(/^# harness-bootstrap run-gates \(generated YYYY-MM-DD\)$/.test(lines[1]), 'header line');
  assert.ok(SOURCE.includes('# >>> harness:gates [B] — one line per gate: gate <name> <always|full|paths> \'<command>\''));
  assert.ok(SOURCE.includes('# <<< harness:gates'));
  assert.ok(SOURCE.includes("SCOPED_PATHS='^(src|apps|packages|lib|docs|tests?)/|\\.md$'"));
  for (const g of [
    "gate typecheck always 'npm run -s typecheck'",
    "gate lint always 'npm run -s lint'",
    "gate test always 'npm test'",
    "gate build full 'npm run -s build'",
  ]) {
    assert.ok(SOURCE.includes(g), `default gate: ${g}`);
  }
  assert.ok(!/^set -e/m.test(SOURCE), 'never set -e');
});

test('--list prints each gate and mode, exit 0', () => {
  const repo = makeRepo(withGates(SOURCE, ["gate a always 'true'", "gate b full 'true'"]));
  const r = run(repo, ['--list']);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.deepStrictEqual(r.lines, ['a always', 'b full']);
});

// ── full run ─────────────────────────────────────────────────────────────────

console.log('\nrun-gates.sh: full run');

const fullDir = tmp('run-gates-full-');
const fullMarker = path.join(fullDir, 'ok-ran');
const fullRepo = makeRepo(withGates(SOURCE, neverBailGates(fullMarker)));
const fullLogs = path.join(fullDir, 'logs');
const full = run(fullRepo, [], { logDir: fullLogs });

test('never bails: exit 2, lines in registration order, ok ran after bad failed', () => {
  assert.strictEqual(full.status, 2, full.stdout + full.stderr);
  assert.strictEqual(full.lines[0], `logs: ${fullLogs}`);
  assert.ok(/^FAIL bad \d+s \S+bad\.log \(exit 3\)$/.test(full.lines[1]), full.lines[1]);
  assert.ok(/^PASS ok \d+s \S+ok\.log$/.test(full.lines[2]), full.lines[2]);
  assert.ok(/^FAIL bad2 \d+s \S+bad2\.log \(exit 1\)$/.test(full.lines[3]), full.lines[3]);
  assert.strictEqual(full.lines[4], 'SUMMARY 1 passed, 2 failed, 0 skipped (full)');
  assert.strictEqual(full.lines.length, 5);
  assert.ok(fs.existsSync(fullMarker), 'ok ran although bad failed first');
});

test('each gate has a log file holding its output', () => {
  const bad = fs.readFileSync(path.join(fullLogs, 'bad.log'), 'utf8');
  assert.ok(bad.includes('bad-out') && bad.includes('bad-err'), 'stdout and stderr captured');
  assert.ok(fs.readFileSync(path.join(fullLogs, 'ok.log'), 'utf8').includes('ok-out'));
  assert.ok(fs.existsSync(path.join(fullLogs, 'bad2.log')));
});

test('default log dir is created under .review-work/verify and printed first', () => {
  const repo = makeRepo(withGates(SOURCE, ["gate a always 'true'"]));
  const r = run(repo, []);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  const m = r.lines[0].match(/^logs: (\.review-work\/verify\/\d{8}T\d{6}-\d+)$/);
  assert.ok(m, r.lines[0]);
  assert.ok(fs.existsSync(path.join(repo, m[1], 'a.log')));
});

// ── scoped mode ──────────────────────────────────────────────────────────────

console.log('\nrun-gates.sh: --since');

const SCOPED_GATES = [
  "gate quick always 'echo mode=$RUN_GATES_MODE since=$RUN_GATES_SINCE'",
  "gate slow full 'echo slow ran'",
];

test('--since HEAD with only an untracked src file: scoped, full gate SKIPs, list has the file', () => {
  const repo = makeRepo(withGates(SOURCE, SCOPED_GATES));
  fs.mkdirSync(path.join(repo, 'src'));
  fs.writeFileSync(path.join(repo, 'src', 'new.ts'), 'export {};\n');
  const r = run(repo, ['--since', 'HEAD']);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.ok(r.lines.includes('SKIP slow (full only)'), r.stdout);
  assert.ok(!r.stdout.includes('PROMOTED'), r.stdout);
  assert.strictEqual(r.lines[r.lines.length - 1], 'SUMMARY 1 passed, 0 failed, 1 skipped (scoped)');
  const logsDir = path.join(repo, r.lines[0].replace(/^logs: /, ''));
  const changed = fs.readFileSync(path.join(logsDir, 'changed-files.txt'), 'utf8').split('\n').filter(Boolean);
  assert.deepStrictEqual(changed, ['src/new.ts']);
});

test('a second scoped run does not count the first run\'s logs as a change', () => {
  const repo = makeRepo(withGates(SOURCE, SCOPED_GATES));
  fs.mkdirSync(path.join(repo, 'src'));
  fs.writeFileSync(path.join(repo, 'src', 'new.ts'), 'export {};\n');
  run(repo, ['--since', 'HEAD']);
  const r = run(repo, ['--since', 'HEAD']);
  assert.ok(!r.stdout.includes('PROMOTED'), r.stdout);
  assert.strictEqual(r.lines[r.lines.length - 1], 'SUMMARY 1 passed, 0 failed, 1 skipped (scoped)');
});

test('RUN_GATES_MODE and RUN_GATES_SINCE are visible to a gate command', () => {
  const logs = path.join(tmp('run-gates-env-'), 'logs');
  const repo = makeRepo(withGates(SOURCE, SCOPED_GATES));
  fs.mkdirSync(path.join(repo, 'src'));
  fs.writeFileSync(path.join(repo, 'src', 'a.ts'), 'export {};\n');
  const r = run(repo, ['--since', 'HEAD'], { logDir: logs });
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.strictEqual(fs.readFileSync(path.join(logs, 'quick.log'), 'utf8').trim(), 'mode=scoped since=HEAD');
  const f = run(repo, [], { logDir: path.join(logs, 'full') });
  assert.strictEqual(fs.readFileSync(path.join(logs, 'full', 'quick.log'), 'utf8').trim(), 'mode=full since=');
  assert.strictEqual(f.status, 0);
});

test('RUN_GATES_CHANGED_FILE points at the changed-file list in scoped mode', () => {
  const logs = path.join(tmp('run-gates-cf-'), 'logs');
  const repo = makeRepo(withGates(SOURCE, ["gate show always 'cat \"$RUN_GATES_CHANGED_FILE\"'"]));
  fs.writeFileSync(path.join(repo, 'README.md'), '# changed\n');
  fs.mkdirSync(path.join(repo, 'src'));
  fs.writeFileSync(path.join(repo, 'src', 'b.ts'), 'export {};\n');
  const r = run(repo, ['--since', 'HEAD'], { logDir: logs });
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  const seen = fs.readFileSync(path.join(logs, 'show.log'), 'utf8').split('\n').filter(Boolean).sort();
  assert.deepStrictEqual(seen, ['README.md', 'src/b.ts']);
});

test('a change outside the scoped paths promotes the run to FULL', () => {
  const repo = makeRepo(withGates(SOURCE, SCOPED_GATES));
  fs.mkdirSync(path.join(repo, 'infra'));
  fs.writeFileSync(path.join(repo, 'infra', 'x.yml'), 'a: 1\n');
  const r = run(repo, ['--since', 'HEAD']);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.ok(r.lines.includes('PROMOTED to FULL: infra/x.yml'), r.stdout);
  assert.ok(r.lines.some(l => /^PASS slow /.test(l)), 'full gate ran');
  assert.strictEqual(r.lines[r.lines.length - 1], 'SUMMARY 2 passed, 0 failed, 0 skipped (full)');
});

test('nothing changed: says so and still runs the always gates', () => {
  const repo = makeRepo(withGates(SOURCE, SCOPED_GATES));
  const r = run(repo, ['--since', 'HEAD']);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.ok(r.lines.includes('SCOPED: nothing changed since HEAD'), r.stdout);
  assert.ok(r.lines.some(l => /^PASS quick /.test(l)));
  assert.ok(r.lines.includes('SKIP slow (full only)'));
});

test('committed changes since a ref count too', () => {
  const repo = makeRepo(withGates(SOURCE, SCOPED_GATES));
  fs.mkdirSync(path.join(repo, 'src'));
  fs.writeFileSync(path.join(repo, 'src', 'c.ts'), 'export {};\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'add c');
  const r = run(repo, ['--since', 'HEAD~1']);
  assert.ok(!r.stdout.includes('nothing changed'), r.stdout);
  assert.strictEqual(r.lines[r.lines.length - 1], 'SUMMARY 1 passed, 0 failed, 1 skipped (scoped)');
});

function changedList(repo, r) {
  const logsDir = path.resolve(repo, r.lines[0].replace(/^logs: /, ''));
  return fs.readFileSync(path.join(logsDir, 'changed-files.txt'), 'utf8').split('\n').filter(Boolean);
}

test('a ref named like a path (tag docs and directory docs/) is read as the ref', () => {
  const repo = makeRepo(withGates(SOURCE, SCOPED_GATES));
  fs.mkdirSync(path.join(repo, 'docs'));
  fs.writeFileSync(path.join(repo, 'docs', 'a.md'), '# a\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'docs');
  git(repo, 'tag', 'docs', 'HEAD~1');
  fs.mkdirSync(path.join(repo, 'infra'));
  fs.writeFileSync(path.join(repo, 'infra', 'x.yml'), 'a: 1\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'infra');
  const r = run(repo, ['--since', 'docs']);
  assert.ok(!r.stdout.includes('nothing changed'), r.stdout);
  assert.ok(r.lines.includes('PROMOTED to FULL: infra/x.yml'), r.stdout + r.stderr);
});

test('a log dir name with regex metacharacters does not hide changes (fail-open)', () => {
  const repo = makeRepo(withGates(SOURCE, SCOPED_GATES));
  fs.mkdirSync(path.join(repo, 'infra'));
  fs.writeFileSync(path.join(repo, 'infra', 'x.yml'), 'a: 1\n');
  const r = run(repo, ['--since', 'HEAD'], { logDir: 'logs[x' });
  assert.ok(!r.stdout.includes('nothing changed'), r.stdout);
  assert.ok(r.lines.includes('PROMOTED to FULL: infra/x.yml'), r.stdout + r.stderr);
});

test('the log dir is filtered by literal prefix, not as a pattern', () => {
  const repo = makeRepo(withGates(SOURCE, SCOPED_GATES));
  fs.mkdirSync(path.join(repo, 'lxgs'));
  fs.writeFileSync(path.join(repo, 'lxgs', 'q.txt'), 'q\n');
  const r = run(repo, ['--since', 'HEAD'], { logDir: 'l.gs' });
  assert.ok(r.lines.includes('PROMOTED to FULL: lxgs/q.txt'), r.stdout + r.stderr);
});

test('a git failure while listing changes exits 99 instead of reading as nothing changed', () => {
  const repo = makeRepo(withGates(SOURCE, SCOPED_GATES));
  fs.writeFileSync(path.join(repo, '.git', 'index'), 'not an index');
  const r = run(repo, ['--since', 'HEAD']);
  assert.strictEqual(r.status, 99, r.stdout + r.stderr);
  assert.ok(!r.stdout.includes('nothing changed'), r.stdout);
  assert.ok(r.stderr.length > 0, 'a message on stderr');
  assert.ok(!r.lines.some(l => /^(PASS|FAIL) /.test(l)), 'no gate ran');
});

test('a non-ASCII path is listed as written and is not promoted to FULL', () => {
  const repo = makeRepo(withGates(SOURCE, SCOPED_GATES));
  fs.mkdirSync(path.join(repo, 'src'));
  fs.writeFileSync(path.join(repo, 'src', 'café.ts'), 'export {};\n');
  const r = run(repo, ['--since', 'HEAD']);
  assert.ok(!r.stdout.includes('PROMOTED'), r.stdout);
  assert.deepStrictEqual(changedList(repo, r), ['src/café.ts']);
  assert.strictEqual(r.lines[r.lines.length - 1], 'SUMMARY 1 passed, 0 failed, 1 skipped (scoped)');
});

/** A `git` shim first on PATH that fails for one subcommand and runs the real git otherwise. */
function failingGitEnv(subcommand) {
  const realGit = (process.env.PATH || '')
    .split(path.delimiter)
    .map(d => path.join(d, 'git'))
    .find(p => fs.existsSync(p));
  assert.ok(realGit, 'a real git is on PATH');
  const bin = tmp('run-gates-shim-');
  const shim = [
    '#!/bin/sh',
    'for a in "$@"; do',
    `  if [ "$a" = '${subcommand}' ]; then echo "shim: ${subcommand} failed" >&2; exit 2; fi`,
    'done',
    `exec '${realGit}' "$@"`,
    '',
  ].join('\n');
  fs.writeFileSync(path.join(bin, 'git'), shim, { mode: 0o755 });
  return { PATH: `${bin}${path.delimiter}${process.env.PATH}` };
}

test('a failing git diff alone exits 99 instead of reading as nothing changed', () => {
  const repo = makeRepo(withGates(SOURCE, SCOPED_GATES));
  // The base commit exists (the ref check passes) but its tree is gone, so only the diff fails.
  const tree = git(repo, 'rev-parse', 'HEAD^{tree}').trim();
  fs.rmSync(path.join(repo, '.git', 'objects', tree.slice(0, 2), tree.slice(2)));
  assert.strictEqual(git(repo, 'ls-files', '--others', '--exclude-standard'), '', 'ls-files still works');
  const r = run(repo, ['--since', 'HEAD']);
  assert.strictEqual(r.status, 99, r.stdout + r.stderr);
  assert.ok(r.stderr.includes('git diff against HEAD failed'), r.stderr);
  assert.ok(!r.stdout.includes('nothing changed'), r.stdout);
  assert.ok(!r.lines.some(l => /^(PASS|FAIL) /.test(l)), 'no gate ran');
});

test('a failing git ls-files alone exits 99 instead of dropping the untracked files', () => {
  const repo = makeRepo(withGates(SOURCE, SCOPED_GATES));
  fs.mkdirSync(path.join(repo, 'infra'));
  fs.writeFileSync(path.join(repo, 'infra', 'u.yml'), 'a: 1\n');
  const r = run(repo, ['--since', 'HEAD'], { env: failingGitEnv('ls-files') });
  assert.strictEqual(r.status, 99, r.stdout + r.stderr);
  assert.ok(r.stderr.includes('git ls-files failed'), r.stderr);
  assert.ok(!r.stdout.includes('nothing changed') && !r.stdout.includes('PROMOTED'), r.stdout);
  assert.ok(!r.lines.some(l => /^(PASS|FAIL) /.test(l)), 'no gate ran');
  // Control: the same shim for a subcommand the runner does not use changes nothing.
  const ok = run(repo, ['--since', 'HEAD'], { env: failingGitEnv('no-such-subcommand') });
  assert.ok(ok.lines.includes('PROMOTED to FULL: infra/u.yml'), ok.stdout + ok.stderr);
});

test('a relative log dir inside the repo never counts as a change (two runs)', () => {
  const repo = makeRepo(withGates(SOURCE, SCOPED_GATES));
  fs.mkdirSync(path.join(repo, 'src'));
  fs.writeFileSync(path.join(repo, 'src', 'new.ts'), 'export {};\n');
  run(repo, ['--since', 'HEAD'], { logDir: 'mylogs' });
  assert.ok(fs.existsSync(path.join(repo, 'mylogs', 'changed-files.txt')), 'first run left logs in the repo');
  const r = run(repo, ['--since', 'HEAD'], { logDir: 'mylogs' });
  assert.ok(!r.stdout.includes('PROMOTED'), r.stdout);
  assert.deepStrictEqual(changedList(repo, r), ['src/new.ts']);
  assert.strictEqual(r.lines[r.lines.length - 1], 'SUMMARY 1 passed, 0 failed, 1 skipped (scoped)');
});

test('an absolute log dir inside the repo never counts as a change (two runs)', () => {
  const repo = makeRepo(withGates(SOURCE, SCOPED_GATES));
  fs.mkdirSync(path.join(repo, 'src'));
  fs.writeFileSync(path.join(repo, 'src', 'new.ts'), 'export {};\n');
  const logs = path.join(repo, 'abslogs');
  run(repo, ['--since', 'HEAD'], { logDir: logs });
  assert.ok(fs.existsSync(path.join(logs, 'changed-files.txt')), 'first run left logs in the repo');
  const r = run(repo, ['--since', 'HEAD'], { logDir: logs });
  assert.ok(!r.stdout.includes('PROMOTED'), r.stdout);
  assert.deepStrictEqual(changedList(repo, r), ['src/new.ts']);
  assert.strictEqual(r.lines[r.lines.length - 1], 'SUMMARY 1 passed, 0 failed, 1 skipped (scoped)');
});

test('a rename out of a non-scoped path is seen as its old path and promotes to FULL', () => {
  const repo = makeRepo(withGates(SOURCE, SCOPED_GATES));
  fs.mkdirSync(path.join(repo, 'infra'));
  fs.writeFileSync(path.join(repo, 'infra', 'k.ts'), 'export const k = 1;\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'infra k');
  fs.mkdirSync(path.join(repo, 'src'));
  git(repo, 'mv', 'infra/k.ts', 'src/k.ts');
  const r = run(repo, ['--since', 'HEAD']);
  assert.ok(r.lines.includes('PROMOTED to FULL: infra/k.ts'), r.stdout + r.stderr);
  assert.strictEqual(r.lines[r.lines.length - 1], 'SUMMARY 2 passed, 0 failed, 0 skipped (full)');
});

test('a tracked non-ASCII path changed since the base is listed as written and stays scoped', () => {
  const repo = makeRepo(withGates(SOURCE, SCOPED_GATES));
  fs.mkdirSync(path.join(repo, 'src'));
  fs.writeFileSync(path.join(repo, 'src', 'café.ts'), 'export const a = 1;\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'cafe');
  fs.writeFileSync(path.join(repo, 'src', 'café.ts'), 'export const a = 2;\n');
  const r = run(repo, ['--since', 'HEAD']);
  assert.ok(!r.stdout.includes('PROMOTED'), r.stdout + r.stderr);
  assert.deepStrictEqual(changedList(repo, r), ['src/café.ts']);
  assert.strictEqual(r.lines[r.lines.length - 1], 'SUMMARY 1 passed, 0 failed, 1 skipped (scoped)');
});

test('a path that is both in git diff and untracked is listed once', () => {
  const repo = makeRepo(withGates(SOURCE, SCOPED_GATES));
  git(repo, 'rm', '-q', '--cached', 'README.md');
  const r = run(repo, ['--since', 'HEAD']);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.deepStrictEqual(changedList(repo, r), ['README.md']);
});

// ── usage errors ─────────────────────────────────────────────────────────────

console.log('\nrun-gates.sh: usage errors');

test('bad flag exits 99 with a message on stderr', () => {
  const repo = makeRepo(withGates(SOURCE, ["gate a always 'true'"]));
  const r = run(repo, ['--bogus']);
  assert.strictEqual(r.status, 99);
  assert.ok(r.stderr.includes('unknown argument'), r.stderr);
});

test('--since with an unknown ref or no ref exits 99', () => {
  const repo = makeRepo(withGates(SOURCE, ["gate a always 'true'"]));
  const bad = run(repo, ['--since', 'nonexistent-ref']);
  assert.strictEqual(bad.status, 99);
  assert.ok(bad.stderr.includes('unknown ref'), bad.stderr);
  const none = run(repo, ['--since']);
  assert.strictEqual(none.status, 99);
});

test('outside a git repository exits 99', () => {
  const dir = tmp('run-gates-nogit-');
  const script = path.join(dir, 'run-gates.sh');
  fs.writeFileSync(script, withGates(SOURCE, ["gate a always 'true'"]));
  const env = gitEnv({ GIT_CEILING_DIRECTORIES: path.dirname(dir) });
  const r = spawnSync('bash', [script], { cwd: dir, env, encoding: 'utf8' });
  assert.strictEqual(r.status, 99, r.stdout + r.stderr);
});

test('an invalid gate mode exits 99', () => {
  const repo = makeRepo(withGates(SOURCE, ["gate a sometimes 'true'"]));
  const r = run(repo, ['--list']);
  assert.strictEqual(r.status, 99);
});

test('--since with an empty ref exits 99', () => {
  const repo = makeRepo(withGates(SOURCE, ["gate a always 'true'"]));
  const r = run(repo, ['--since', '']);
  assert.strictEqual(r.status, 99, r.stdout + r.stderr);
  assert.ok(!r.lines.some(l => /^(PASS|FAIL) /.test(l)), 'no gate ran');
});

test('a gate line with the wrong argument count or an empty command exits 99 naming the gate', () => {
  for (const line of ["gate t always make test", "gate t always ''", "gate t always", "gate t always 'true' extra"]) {
    const repo = makeRepo(withGates(SOURCE, [line]));
    const r = run(repo, ['--list']);
    assert.strictEqual(r.status, 99, `${line}: ${r.stdout}${r.stderr}`);
    assert.ok(r.stderr.includes("gate 't'"), `${line}: ${r.stderr}`);
  }
});

test('two runs in the same second get different default log dirs', () => {
  const repo = makeRepo(withGates(SOURCE, ["gate a always 'true'"]));
  const a = run(repo, []).lines[0];
  const b = run(repo, []).lines[0];
  assert.notStrictEqual(a, b);
});

test('99 or more failing gates cap the exit status at 98', () => {
  const gates = [];
  for (let n = 0; n < 100; n += 1) gates.push(`gate f${n} always 'false'`);
  const repo = makeRepo(withGates(SOURCE, gates));
  const r = run(repo, []);
  assert.strictEqual(r.status, 98, r.stdout + r.stderr);
  assert.strictEqual(r.lines[r.lines.length - 1], 'SUMMARY 0 passed, 100 failed, 0 skipped (full)');
});

test('97 failing gates exit 98, never 97; 96 failing gates exit 96', () => {
  for (const [n, status] of [[97, 98], [96, 96]]) {
    const gates = [];
    for (let k = 0; k < n; k += 1) gates.push(`gate f${k} always 'false'`);
    const r = run(makeRepo(withGates(SOURCE, gates)), []);
    assert.strictEqual(r.status, status, `${n} failing gates: ${r.stderr}`);
    assert.strictEqual(r.lines[r.lines.length - 1], `SUMMARY 0 passed, ${n} failed, 0 skipped (full)`);
  }
});

// ── counted gates ────────────────────────────────────────────────────────────

console.log('\nrun-gates.sh: gate_counted');

// Runners print an info glyph (U+2139) before the count; built here so no pictograph is in the file.
const INFO = String.fromCodePoint(0x2139);
const COUNT_RX = `(${INFO}|#) pass [1-9]`;

/** A node:test file with `pass` passing tests and `skip` skipped ones. */
function nodeTestFile(dir, pass, skip) {
  const lines = ["const t = require('node:test');"];
  for (let n = 0; n < pass; n += 1) lines.push(`t.test('p${n}', () => {});`);
  for (let n = 0; n < skip; n += 1) lines.push(`t.test.skip('s${n}', () => {});`);
  const file = path.join(dir, 'sample.test.js');
  fs.writeFileSync(file, lines.join('\n') + '\n');
  return file;
}

function countedOutcome(command, extraLines = []) {
  const logs = path.join(tmp('run-gates-cnt-'), 'logs');
  const repo = makeRepo(withGates(SOURCE, [`gate_counted t always '${COUNT_RX}' '${command}'`, ...extraLines]));
  const r = run(repo, [], { logDir: logs });
  return { r, logs, repo };
}

test('gate_counted: a runner that ran zero tests (exit 0) FAILs with the no-count message', () => {
  const { r, logs } = countedOutcome(`echo "${INFO} tests 0"; echo "${INFO} pass 0"`);
  assert.strictEqual(r.status, 1, r.stdout + r.stderr);
  assert.ok(/^FAIL t \d+s \S+t\.log \(no count line matched\)$/.test(r.lines[1]), r.lines[1]);
  assert.strictEqual(r.lines[r.lines.length - 1], 'SUMMARY 0 passed, 1 failed, 0 skipped (full)');
  assert.ok(fs.readFileSync(path.join(logs, 't.log'), 'utf8').includes('pass 0'), 'log holds the output');
});

test('gate_counted: node --test with every test skipped (exit 0) FAILs', () => {
  const dir = tmp('run-gates-skip-');
  const file = nodeTestFile(dir, 0, 2);
  const direct = spawnSync(process.execPath, ['--test', file], { encoding: 'utf8' });
  assert.strictEqual(direct.status, 0, 'precondition: node --test exits 0 with only skipped tests');
  const { r } = countedOutcome(`${process.execPath} --test ${file}`);
  assert.strictEqual(r.status, 1, r.stdout + r.stderr);
  assert.ok(/^FAIL t .*\(no count line matched\)$/.test(r.lines[1]), r.lines[1]);
});

test('gate_counted: node --test with 3 passing tests PASSes', () => {
  const dir = tmp('run-gates-pass3-');
  const file = nodeTestFile(dir, 3, 0);
  const { r } = countedOutcome(`${process.execPath} --test ${file}`);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.ok(/^PASS t \d+s \S+t\.log$/.test(r.lines[1]), r.lines[1]);
  assert.strictEqual(r.lines[r.lines.length - 1], 'SUMMARY 1 passed, 0 failed, 0 skipped (full)');
});

test('gate_counted: a command that exits 1 with a matching line FAILs with its exit code', () => {
  const { r } = countedOutcome(`echo "${INFO} pass 3"; exit 1`);
  assert.strictEqual(r.status, 1, r.stdout + r.stderr);
  assert.ok(/^FAIL t \d+s \S+t\.log \(exit 1\)$/.test(r.lines[1]), r.lines[1]);
});

test('gate_counted: stderr counts as output, and plain gates around it are unaffected', () => {
  const { r } = countedOutcome('echo "# pass 2" >&2', ["gate z always 'true'"]);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.ok(/^PASS t /.test(r.lines[1]) && /^PASS z /.test(r.lines[2]), r.stdout);
});

test('gate_counted: colour codes are stripped before the regex is matched', () => {
  // vitest 5.0.5's Tests line under FORCE_COLOR=1: the escapes sit between the words.
  const gates = [`gate_counted t always 'Tests +[1-9][0-9]* passed' 'printf "\\033[2m      Tests \\033[22m \\033[1m\\033[32m3 passed\\033[39m\\033[90m (3)\\033[39m\\n"'`];
  const r = run(makeRepo(withGates(SOURCE, gates)), []);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.ok(/^PASS t /.test(r.lines[1]), r.stdout);
  const from = 'strip_csi <"$logfile" |';
  assert.ok(SOURCE.includes(from), 'mutation anchor present in the shipped file');
  const m = run(makeRepo(withGates(SOURCE.replace(from, 'cat "$logfile" |'), gates)), []);
  assert.strictEqual(m.status, 1, 'the mutant matches against the escapes: ' + m.stdout);
});

test('gate_counted: --list shows it like any gate, and scoped mode skips a full one', () => {
  const repo = makeRepo(withGates(SOURCE, ["gate_counted a always 'x' 'true'", "gate_counted b full 'x' 'true'"]));
  const list = run(repo, ['--list']);
  assert.deepStrictEqual(list.lines, ['a always', 'b full']);
  const scoped = run(repo, ['--since', 'HEAD']);
  assert.ok(scoped.lines.includes('SKIP b (full only)'), scoped.stdout);
});

test('gate_counted: wrong arg count, empty regex or command, bad mode or bad regex exits 99 naming the gate', () => {
  const bad = [
    "gate_counted t always 'x'",
    "gate_counted t always 'x' 'true' extra",
    "gate_counted t always '' 'true'",
    "gate_counted t always 'x' ''",
    "gate_counted t sometimes 'x' 'true'",
    "gate_counted t always '[' 'true'",
  ];
  for (const line of bad) {
    const repo = makeRepo(withGates(SOURCE, [line]));
    const r = run(repo, ['--list']);
    assert.strictEqual(r.status, 99, `${line}: ${r.stdout}${r.stderr}`);
    assert.ok(r.stderr.includes("gate 't'"), `${line}: ${r.stderr}`);
  }
});

// ── result cache, single-flight lock, instant failures ───────────────────────

console.log('\nrun-gates.sh: result cache, lock and instant failures');

const REUSED_RX = /^REUSED [0-9a-f]{40} \d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/;
const DOCS = { RUN_GATES_DOCS_ONLY: '\\.md$|^docs/' }; // docs-only reuse is opt-in
const DOCS_ONLY_RX = /^REUSED [0-9a-f]{40} docs-only change since \d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/;

/** How many times a gate appended to `file`. */
function count(file) {
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).length : 0;
}

function sleepMs(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function waitForFile(file, ms = 10000) {
  const end = Date.now() + ms;
  while (!fs.existsSync(file)) {
    assert.ok(Date.now() < end, `timed out waiting for ${file}`);
    sleepMs(50);
  }
}

/** Starts a run in the background, stdout and stderr going to one file; returns { child, out }. */
function spawnRun(repo, args, opts = {}) {
  const { cmd, env } = runnerEnv(repo, args, opts);
  const out = path.join(tmp('run-gates-out-'), 'out');
  const fd = fs.openSync(out, 'w');
  const child = spawn(cmd[0], cmd[1], { cwd: repo, env, stdio: ['ignore', fd, fd] });
  fs.closeSync(fd);
  return { child, out };
}

function waitForText(file, text, ms = 15000) {
  const end = Date.now() + ms;
  while (!(fs.existsSync(file) && fs.readFileSync(file, 'utf8').includes(text))) {
    assert.ok(Date.now() < end, `timed out waiting for "${text}" in ${file}`);
    sleepMs(50);
  }
}

/** True once no lock directory is left, i.e. the run holding it has exited. */
function waitLocksGone(repo, ms = 15000) {
  const locks = path.join(repo, '.git', 'run-gates-cache', 'locks');
  const end = Date.now() + ms;
  while (fs.existsSync(locks) && fs.readdirSync(locks).length > 0) {
    assert.ok(Date.now() < end, 'timed out waiting for the lock to be released');
    sleepMs(50);
  }
}

/** A repo whose one gate appends a line to a counter file kept outside the repo. */
function counterRepo(gateBody = '') {
  const dir = tmp('run-gates-cache-');
  const counter = path.join(dir, 'count');
  const repo = makeRepo(withGates(SOURCE, [`gate t always '${gateBody}echo x >> ${counter}'`, "gate u full 'true'"]));
  return { dir, counter, repo };
}

test('header documents the cache, the lock and the instant note', () => {
  const header = SOURCE.slice(0, SOURCE.indexOf('set -u'));
  const words = ['--no-cache', 'REUSED', 'docs-only', 'WAITING for run', 'RUN_GATES_CACHE_DIR', 'instant:',
    'NOT CACHED', 'RUN_GATES_KEY_EXTRA', 'ignored inputs', 'share the cache', 'outside the working tree'];
  for (const word of words) {
    assert.ok(header.includes(word), `header mentions ${word}`);
  }
});

test('cache: a second identical run prints REUSED and does not execute the gate', () => {
  const { counter, repo } = counterRepo();
  const a = run(repo, [], { cache: true });
  assert.strictEqual(a.status, 0, a.stdout + a.stderr);
  assert.strictEqual(count(counter), 1);
  assert.ok(a.lines[0].startsWith('logs: '), a.lines[0]);
  const b = run(repo, [], { cache: true });
  assert.strictEqual(b.status, 0, b.stdout + b.stderr);
  assert.strictEqual(count(counter), 1, 'gate was not executed again');
  assert.ok(REUSED_RX.test(b.lines[0]), b.lines[0]);
  assert.deepStrictEqual(b.lines.slice(1), a.lines.slice(1), 'original result lines and SUMMARY');
  assert.strictEqual(b.lines[b.lines.length - 1], 'SUMMARY 2 passed, 0 failed, 0 skipped (full)');
  assert.ok(!b.lines.some(l => l.startsWith('logs: ')), 'a reused run creates no log dir');
});

test('cache: a docs-only change since the recorded tree reuses it when a docs pattern is bound', () => {
  const { counter, repo } = counterRepo();
  const a = run(repo, [], { cache: true });
  fs.writeFileSync(path.join(repo, 'README.md'), '# changed docs\n');
  fs.mkdirSync(path.join(repo, 'docs'));
  fs.writeFileSync(path.join(repo, 'docs', 'guide.txt'), 'new guide\n');
  const b = run(repo, [], { cache: true, env: DOCS });
  assert.strictEqual(b.status, 0, b.stdout + b.stderr);
  assert.strictEqual(count(counter), 1, 'gate was not executed again');
  assert.ok(DOCS_ONLY_RX.test(b.lines[0]), b.lines[0]);
  assert.deepStrictEqual(b.lines.slice(1), a.lines.slice(1));
});

test('cache: RUN_GATES_DOCS_ONLY narrows what counts as docs', () => {
  const { counter, repo } = counterRepo();
  run(repo, [], { cache: true, env: { RUN_GATES_DOCS_ONLY: '^docs/' } });
  fs.writeFileSync(path.join(repo, 'README.md'), '# changed\n');
  const b = run(repo, [], { cache: true, env: { RUN_GATES_DOCS_ONLY: '^docs/' } });
  assert.ok(b.lines[0].startsWith('logs: '), 'README.md is not docs under this pattern: ' + b.lines[0]);
  assert.strictEqual(count(counter), 2);
});

test('cache: with no docs pattern (or an empty one) a README edit runs a gate that reads it again', () => {
  const repo = makeRepo(withGates(SOURCE, [`gate readme always 'grep -q GOOD README.md'`]));
  fs.writeFileSync(path.join(repo, 'README.md'), '# GOOD\n');
  assert.strictEqual(run(repo, [], { cache: true }).status, 0, 'GOOD README passes');
  fs.writeFileSync(path.join(repo, 'README.md'), '# BAD\n');
  // DEC-64 (FX7 adversarial B F-2): '-v' is a pattern, not a grep option, so README.md is no docs path under it
  for (const env of [undefined, { RUN_GATES_DOCS_ONLY: '' }, { RUN_GATES_DOCS_ONLY: '-v' }]) {
    const b = run(repo, [], { cache: true, env });
    assert.strictEqual(b.status, 1, 'the gate re-ran and failed on the edited README: ' + b.stdout);
    assert.ok(!b.stdout.includes('REUSED'), b.stdout);
  }
});

test('mutant that falls back to a default docs regex reuses a stale PASS for a README edit', () => {
  const from = 'DOCS_RX="${RUN_GATES_DOCS_ONLY-$DOCS_ONLY}"';
  assert.ok(SOURCE.includes(from), 'mutation anchor present in the shipped file');
  const mutant = SOURCE.replace(from, `DOCS_RX="\${RUN_GATES_DOCS_ONLY:-\\.md$|^docs/}"`);
  const repo = makeRepo(withGates(mutant, [`gate readme always 'grep -q GOOD README.md'`]));
  fs.writeFileSync(path.join(repo, 'README.md'), '# GOOD\n');
  run(repo, [], { cache: true });
  fs.writeFileSync(path.join(repo, 'README.md'), '# BAD\n');
  const b = run(repo, [], { cache: true });
  assert.ok(DOCS_ONLY_RX.test(b.lines[0]) && b.status === 0, 'the mutant reuses: ' + b.stdout);
});

test('cache: a code change runs the gates again', () => {
  const { counter, repo } = counterRepo();
  run(repo, [], { cache: true });
  fs.mkdirSync(path.join(repo, 'src'));
  fs.writeFileSync(path.join(repo, 'src', 'a.js'), 'module.exports = 1;\n');
  const b = run(repo, [], { cache: true });
  assert.strictEqual(b.status, 0, b.stdout + b.stderr);
  assert.strictEqual(count(counter), 2, 'gate executed again');
  assert.ok(b.lines[0].startsWith('logs: '), b.lines[0]);
  assert.ok(!b.stdout.includes('REUSED'), b.stdout);
  // A docs edit on top of a code change is not covered by the older record either.
  fs.writeFileSync(path.join(repo, 'README.md'), '# docs again\n');
  const c = run(repo, [], { cache: true, env: DOCS });
  assert.ok(DOCS_ONLY_RX.test(c.lines[0]), c.lines[0]);
  assert.strictEqual(count(counter), 2);
});

test('cache: a FAIL is never cached', () => {
  const dir = tmp('run-gates-cache-fail-');
  const counter = path.join(dir, 'count');
  const repo = makeRepo(withGates(SOURCE, [`gate bad always 'echo x >> ${counter}; exit 1'`]));
  const a = run(repo, [], { cache: true });
  const b = run(repo, [], { cache: true });
  assert.strictEqual(a.status, 1);
  assert.strictEqual(b.status, 1, b.stdout + b.stderr);
  assert.strictEqual(count(counter), 2, 'the failing gate ran both times');
  assert.ok(!b.stdout.includes('REUSED'), b.stdout);
  assert.ok(/^FAIL bad \d+s \S+bad\.log \(exit 1\)$/.test(b.lines[1]), b.lines[1]);
});

test('cache: --no-cache and RUN_GATES_NO_CACHE=1 force a run, which still refreshes the cache', () => {
  const { counter, repo } = counterRepo();
  run(repo, [], { cache: true });
  const b = run(repo, ['--no-cache'], { cache: true });
  assert.ok(b.lines[0].startsWith('logs: '), b.lines[0]);
  assert.strictEqual(count(counter), 2);
  const c = run(repo, [], { cache: true, env: { RUN_GATES_NO_CACHE: '1' } });
  assert.ok(c.lines[0].startsWith('logs: '), c.lines[0]);
  assert.strictEqual(count(counter), 3);
  const d = run(repo, [], { cache: true });
  assert.ok(REUSED_RX.test(d.lines[0]), d.lines[0]);
  assert.strictEqual(count(counter), 3);
});

test('cache: scoped and full runs are cached apart, and a scoped hit keeps its (scoped) SUMMARY', () => {
  const { counter, repo } = counterRepo();
  fs.mkdirSync(path.join(repo, 'src'));
  fs.writeFileSync(path.join(repo, 'src', 'a.ts'), 'export {};\n');
  const a = run(repo, ['--since', 'HEAD'], { cache: true });
  assert.strictEqual(a.lines[a.lines.length - 1], 'SUMMARY 1 passed, 0 failed, 1 skipped (scoped)');
  const b = run(repo, ['--since', 'HEAD'], { cache: true });
  assert.ok(REUSED_RX.test(b.lines[0]), b.lines[0]);
  assert.strictEqual(b.lines[b.lines.length - 1], 'SUMMARY 1 passed, 0 failed, 1 skipped (scoped)');
  assert.strictEqual(count(counter), 1);
  const full = run(repo, [], { cache: true });
  assert.ok(full.lines[0].startsWith('logs: '), 'a full run is not answered by a scoped record: ' + full.lines[0]);
  assert.strictEqual(count(counter), 2);
});

test('cache: the real index and the working tree state are untouched', () => {
  const { repo } = counterRepo();
  fs.mkdirSync(path.join(repo, 'src'));
  fs.writeFileSync(path.join(repo, 'src', 'staged.ts'), 'export {};\n');
  git(repo, 'add', 'src/staged.ts');
  fs.writeFileSync(path.join(repo, 'README.md'), '# unstaged edit\n');
  fs.writeFileSync(path.join(repo, 'untracked.txt'), 'u\n');
  const logs = path.join(tmp('run-gates-idx-logs-'), 'logs');
  const snapshot = () => ({
    status: git(repo, 'status', '--porcelain'),
    cached: git(repo, 'diff', '--cached'),
    staged: git(repo, 'ls-files', '-s'),
    index: fs.readFileSync(path.join(repo, '.git', 'index')).toString('hex'),
  });
  snapshot(); // a first `git status` may refresh the index itself
  const before = snapshot();
  const a = run(repo, [], { cache: true, logDir: logs });
  const b = run(repo, [], { cache: true, logDir: logs });
  assert.strictEqual(a.status, 0, a.stdout + a.stderr);
  assert.ok(REUSED_RX.test(b.lines[0]), 'the cache was exercised: ' + b.lines[0]);
  assert.deepStrictEqual(snapshot(), before);
  assert.ok(before.status.includes('?? untracked.txt') && before.cached.includes('staged.ts'), 'fixture is dirty');
});

test('cache: worktrees of one repository share it', () => {
  const { counter, repo } = counterRepo();
  const wt = path.join(tmp('run-gates-wt-'), 'wt');
  git(repo, 'worktree', 'add', '-q', '--detach', wt);
  run(repo, [], { cache: true });
  const b = run(wt, [], { cache: true });
  assert.strictEqual(b.status, 0, b.stdout + b.stderr);
  assert.ok(REUSED_RX.test(b.lines[0]), b.lines[0]);
  assert.strictEqual(count(counter), 1);
});

test('cache: RUN_GATES_CACHE_DIR moves the cache', () => {
  const { counter, repo } = counterRepo();
  const cacheDir = path.join(tmp('run-gates-cdir-'), 'cache');
  run(repo, [], { cache: true, env: { RUN_GATES_CACHE_DIR: cacheDir } });
  assert.ok(fs.existsSync(path.join(cacheDir, 'records')), 'records written there');
  assert.ok(!fs.existsSync(path.join(repo, '.git', 'run-gates-cache')), 'default location unused');
  const b = run(repo, [], { cache: true, env: { RUN_GATES_CACHE_DIR: cacheDir } });
  assert.ok(REUSED_RX.test(b.lines[0]), b.lines[0]);
  assert.strictEqual(count(counter), 1);
});

test('lock: a concurrent run waits, then reuses the first run\'s result', () => {
  const dir = tmp('run-gates-lock-');
  const counter = path.join(dir, 'count');
  const started = path.join(dir, 'started');
  const repo = makeRepo(withGates(SOURCE, [`gate slow always 'touch ${started}; sleep 3; echo x >> ${counter}'`]));
  const { cmd, env } = runnerEnv(repo, [], { cache: true });
  const first = spawn(cmd[0], cmd[1], { cwd: repo, env, stdio: 'ignore' });
  try {
    waitForFile(started);
    const second = run(repo, [], { cache: true, env: { RUN_GATES_LOCK_POLL: '1' } });
    assert.strictEqual(second.status, 0, second.stdout + second.stderr);
    assert.ok(second.stderr.includes(`WAITING for run ${first.pid}`), second.stderr);
    assert.ok(REUSED_RX.test(second.lines[0]), second.stdout);
    assert.strictEqual(count(counter), 1, 'the gate ran once for both');
  } finally {
    first.kill();
  }
});

test('lock: after the wait limit the run goes ahead without the lock', () => {
  const dir = tmp('run-gates-lockwait-');
  const counter = path.join(dir, 'count');
  const started = path.join(dir, 'started');
  const repo = makeRepo(withGates(SOURCE, [`gate slow always 'touch ${started}; sleep 3; echo x >> ${counter}'`]));
  const { cmd, env } = runnerEnv(repo, [], { cache: true });
  const first = spawn(cmd[0], cmd[1], { cwd: repo, env, stdio: 'ignore' });
  try {
    waitForFile(started);
    const second = run(repo, [], { cache: true, env: { RUN_GATES_LOCK_POLL: '1', RUN_GATES_LOCK_WAIT: '1' } });
    assert.strictEqual(second.status, 0, second.stdout + second.stderr);
    assert.ok(second.stderr.includes('WAITING for run') && second.stderr.includes('without the lock'), second.stderr);
    assert.ok(second.lines.some(l => /^PASS slow /.test(l)), second.stdout);
  } finally {
    first.kill();
  }
});

test('lock: a lock left by a dead run is taken over without waiting', () => {
  const dir = tmp('run-gates-stale-');
  const counter = path.join(dir, 'count');
  const started = path.join(dir, 'started');
  const body = `touch ${started}; echo x >> ${counter}; [ "$(wc -l < ${counter} | tr -d " ")" -gt 1 ] || sleep 4`;
  const repo = makeRepo(withGates(SOURCE, [`gate slow always '${body}'`]));
  const { cmd, env } = runnerEnv(repo, [], { cache: true });
  // SIGKILL after 1.5s (spawnSync also reaps it, so the dead pid is not a zombie): no trap runs
  // and the lock directory stays behind.
  spawnSync(cmd[0], cmd[1], { cwd: repo, env, stdio: 'ignore', timeout: 1500, killSignal: 'SIGKILL' });
  assert.ok(fs.existsSync(started), 'the first run got as far as its gate');
  assert.strictEqual(fs.readdirSync(path.join(repo, '.git', 'run-gates-cache', 'locks')).length, 1, 'stale lock left');
  const second = run(repo, [], { cache: true });
  assert.strictEqual(second.status, 0, second.stdout + second.stderr);
  assert.ok(!second.stderr.includes('WAITING'), second.stderr);
  assert.ok(second.lines.some(l => /^PASS slow /.test(l)), second.stdout);
  assert.strictEqual(count(counter), 2);
});

test('lock: the lock is released when a run ends, so the next run does not wait', () => {
  const repo = makeRepo(withGates(SOURCE, [`gate bad always 'exit 1'`]));
  for (let n = 0; n < 2; n += 1) {
    const r = run(repo, [], { cache: true });
    assert.strictEqual(r.status, 1);
    assert.ok(!r.stderr.includes('WAITING'), r.stderr);
  }
  const locks = path.join(repo, '.git', 'run-gates-cache', 'locks');
  assert.deepStrictEqual(fs.readdirSync(locks), [], 'no lock directory left behind');
});

/**
 * A slow-gate repo for the tree-changes-during-the-run cases: the gate signals `started`, waits for
 * `go`, then appends to the counter. Returns the paths the test drives it with.
 */
function slowRepo(source = SOURCE, extraGates = []) {
  const dir = tmp('run-gates-slow-');
  const p = { dir, counter: path.join(dir, 'count'), started: path.join(dir, 'started'), go: path.join(dir, 'go') };
  const body = `touch ${p.started}; while [ ! -f ${p.go} ]; do sleep 0.1; done; echo x >> ${p.counter}`;
  p.repo = makeRepo(withGates(source, [`gate slow always '${body}'`, ...extraGates]));
  return p;
}

function notCachedScenario(source) {
  const p = slowRepo(source);
  const a = spawnRun(p.repo, [], { cache: true });
  try {
    waitForFile(p.started);
    fs.writeFileSync(path.join(p.repo, 'edit.txt'), 'edited while the gates ran\n');
    fs.writeFileSync(p.go, '');
    waitLocksGone(p.repo);
    fs.rmSync(path.join(p.repo, 'edit.txt'));
    const b = run(p.repo, [], { cache: true }); // the tree is the one the first run started from
    return { p, a, b };
  } finally {
    a.child.kill();
  }
}

test('cache: a result is not recorded when the tree changed during the run (reverting does not REUSE)', () => {
  const { p, a, b } = notCachedScenario(SOURCE);
  assert.ok(fs.readFileSync(a.out, 'utf8').includes('NOT CACHED tree changed during the run'), fs.readFileSync(a.out, 'utf8'));
  assert.ok(!b.stdout.includes('REUSED'), b.stdout);
  assert.strictEqual(count(p.counter), 2, 'the gate ran again');
});

test('mutant that records without re-checking the tree reuses a result for a tree it never ran against', () => {
  const from = '[ "$KEY" != "$START_KEY" ] || ';
  assert.ok(SOURCE.includes(from), 'mutation anchor present in the shipped file');
  const { p, b } = notCachedScenario(SOURCE.replace(from, ''));
  assert.ok(REUSED_RX.test(b.lines[0]), 'the mutant reuses: ' + b.stdout);
  assert.strictEqual(count(p.counter), 1);
});

test('lock: after a wait the changed files, the mode and the variant are worked out again', () => {
  const scenario = source => {
    const dir = tmp('run-gates-promote-');
    const fullCounter = path.join(dir, 'full');
    const p = slowRepo(source, [`gate fullonly full 'echo x >> ${fullCounter}'`]);
    fs.mkdirSync(path.join(p.repo, 'src'));
    fs.writeFileSync(path.join(p.repo, 'src', 'a.ts'), 'export {};\n');
    const args = ['--since', 'HEAD'];
    const a = spawnRun(p.repo, args, { cache: true, env: { RUN_GATES_LOCK_POLL: '1' } });
    let b;
    try {
      waitForFile(p.started);
      b = spawnRun(p.repo, args, { cache: true, env: { RUN_GATES_LOCK_POLL: '1' } });
      waitForText(b.out, 'WAITING for run');
      fs.writeFileSync(path.join(p.repo, 'package.json'), '{}\n'); // outside SCOPED_PATHS: promotes to full
      fs.writeFileSync(p.go, '');
      waitForText(b.out, 'SUMMARY');
      waitLocksGone(p.repo);
      return { out: fs.readFileSync(b.out, 'utf8'), fullRuns: count(fullCounter) };
    } finally {
      a.child.kill();
      if (b) b.child.kill();
    }
  };
  const r = scenario(SOURCE);
  assert.ok(r.out.includes('PROMOTED to FULL: package.json'), r.out);
  assert.ok(r.out.includes('SUMMARY 2 passed, 0 failed, 0 skipped (full)'), r.out);
  assert.strictEqual(r.fullRuns, 1, 'the full gate ran');
  // Mutant: refresh only the tree key after the wait, as before.
  const from = '      refresh_state || CACHE_ON=0\n';
  assert.ok(SOURCE.includes(from), 'mutation anchor present in the shipped file');
  const m = scenario(SOURCE.replace(from, '      compute_key || CACHE_ON=0\n'));
  assert.ok(m.out.includes('(scoped)') && m.fullRuns === 0, 'the mutant stays scoped: ' + m.out);
});

test('cache: RUN_GATES_KEY_EXTRA output joins the key, so changing it forces a run', () => {
  const { counter, repo } = counterRepo();
  const extra = path.join(path.dirname(counter), 'extra');
  fs.writeFileSync(extra, 'lock v1\n');
  const env = { RUN_GATES_KEY_EXTRA: `cat ${extra}` };
  run(repo, [], { cache: true, env });
  const same = run(repo, [], { cache: true, env });
  assert.ok(REUSED_RX.test(same.lines[0]), 'same extra output reuses: ' + same.lines[0]);
  fs.writeFileSync(extra, 'lock v2\n');
  const changed = run(repo, [], { cache: true, env });
  assert.ok(changed.lines[0].startsWith('logs: '), 'changed extra output runs: ' + changed.lines[0]);
  assert.strictEqual(count(counter), 2);
  const none = run(repo, [], { cache: true }); // no extra at all is a variant of its own
  assert.ok(none.lines[0].startsWith('logs: '), none.lines[0]);
  assert.strictEqual(count(counter), 3);
  // A [B] constant in the file works too, and an empty env value switches it off again.
  const bound = SOURCE.replace("KEY_EXTRA=''", `KEY_EXTRA='cat ${extra}'`);
  assert.notStrictEqual(bound, SOURCE, 'constant bound');
  const c2 = path.join(path.dirname(counter), 'count2');
  const repoB = makeRepo(withGates(bound, [`gate t always 'echo x >> ${c2}'`]));
  run(repoB, [], { cache: true });
  fs.writeFileSync(extra, 'lock v3\n');
  assert.ok(run(repoB, [], { cache: true }).lines[0].startsWith('logs: '), 'bound constant is in the key');
  assert.strictEqual(count(c2), 2);
});

test('cache: a KEY_EXTRA that exits non-zero names no inputs, so its run neither reuses a record nor writes one', () => {
  const { counter, repo } = counterRepo();
  const extra = path.join(path.dirname(counter), 'extra');
  fs.writeFileSync(extra, 'lock v1\n');
  // the output before the failure is what an unchecked key would hash: the same on every run
  const failing = { RUN_GATES_KEY_EXTRA: `cat ${extra}; exit 3` };
  const first = run(repo, [], { cache: true, env: failing });
  assert.ok(first.lines[0].startsWith('logs: '), first.lines[0]);
  assert.match(first.stderr, /^run-gates: no cache this run: KEY_EXTRA exited 3$/m, first.stderr);
  const again = run(repo, [], { cache: true, env: failing });
  assert.ok(again.lines[0].startsWith('logs: '), 'a failed KEY_EXTRA was answered from a record: ' + again.lines[0]);
  assert.strictEqual(count(counter), 2);
  const records = path.join(repo, '.git', 'run-gates-cache', 'records');
  assert.deepStrictEqual(fs.existsSync(records) ? fs.readdirSync(records).flatMap(v => fs.readdirSync(path.join(records, v))) : [], [], 'a failed KEY_EXTRA wrote a record');
  // the same command when it succeeds caches as before
  const ok = { RUN_GATES_KEY_EXTRA: `cat ${extra}` };
  assert.ok(run(repo, [], { cache: true, env: ok }).lines[0].startsWith('logs: '));
  assert.ok(REUSED_RX.test(run(repo, [], { cache: true, env: ok }).lines[0]), 'a KEY_EXTRA that succeeds reuses');
  assert.strictEqual(count(counter), 3);
});

test('cache: NODE_OPTIONS joins the key (unset equals empty, hashed, never stored), so changing it forces a run', () => {
  const { counter, repo } = counterRepo();
  const runWith = value => {
    const { cmd, env } = runnerEnv(repo, [], { cache: true });
    if (value === undefined) delete env.NODE_OPTIONS;
    else env.NODE_OPTIONS = value;
    const r = spawnSync(cmd[0], cmd[1], { cwd: repo, env, encoding: 'utf8' });
    return { out: r.stdout + r.stderr, lines: r.stdout.split('\n').filter(l => l !== '') };
  };
  const probe = '--title=nodeopts-probe';
  assert.ok(runWith(undefined).lines[0].startsWith('logs: '));
  const empty = runWith('');
  assert.ok(REUSED_RX.test(empty.lines[0]), 'an empty NODE_OPTIONS is the unset variant: ' + empty.lines[0]);
  const other = runWith(probe);
  assert.ok(other.lines[0].startsWith('logs: '), 'another NODE_OPTIONS runs the gates: ' + other.lines[0]);
  assert.strictEqual(count(counter), 2);
  const same = runWith(probe);
  assert.ok(REUSED_RX.test(same.lines[0]), 'the same NODE_OPTIONS reuses: ' + same.lines[0]);
  assert.strictEqual(count(counter), 2);
  assert.ok(![other.out, same.out].some(o => o.includes('nodeopts-probe')), 'NODE_OPTIONS is printed');
  const records = path.join(repo, '.git', 'run-gates-cache', 'records');
  const files = fs.readdirSync(records).flatMap(v => fs.readdirSync(path.join(records, v)).map(f => path.join(records, v, f)));
  assert.ok(files.length > 0 && !files.some(f => fs.readFileSync(f, 'utf8').includes('nodeopts-probe')), 'NODE_OPTIONS is stored in the cache');
});

test('header and gate block: KEY_EXTRA names runtime versions and its quoting; a runner\'s own cache only hides a stale result', () => {
  const flat = text => text.replace(/\n#\s*/g, ' ').replace(/\s+/g, ' ');
  const header = flat(SOURCE.slice(0, SOURCE.indexOf('set -u')));
  for (const w of ['NODE_OPTIONS (hashed, never stored; unset = empty', 'node --version; pnpm --version',
    'runs under `bash -c` with no stdin', 'single quotes (double quotes inside)', 'its output is hashed, never stored']) {
    assert.ok(header.includes(w), `header does not say: ${w}`);
  }
  const block = flat(SOURCE.slice(SOURCE.indexOf(OPEN_MARKER), SOURCE.indexOf(CLOSE_MARKER)));
  for (const w of ['(turbo, nx) only hides a stale result', 'already reuses by tree', 'turbo run <task> --force', '--skip-nx-cache']) {
    assert.ok(block.includes(w), `the gate block does not say: ${w}`);
  }
});

test('lock: release_lock removes only a lock whose pid is ours', () => {
  const scenario = source => {
    const repo = makeRepo(withGates(source, [`gate steal always 'for f in .git/run-gates-cache/locks/*/pid; do echo 999999 > "$f"; done'`]));
    const r = run(repo, [], { cache: true });
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    return fs.readdirSync(path.join(repo, '.git', 'run-gates-cache', 'locks')).length;
  };
  assert.strictEqual(scenario(SOURCE), 1, "another pid's lock is left alone");
  const from = '[ "$(cat "$LOCK_DIR/pid" 2>/dev/null)" = "$$" ]';
  assert.ok(SOURCE.includes(from), 'mutation anchor present in the shipped file');
  assert.strictEqual(scenario(SOURCE.replace(from, 'true')), 0, 'the mutant removes it');
});

/** Runs acquire_lock from `source` alone, with `shims` (bash function definitions) in front of it. */
function acquireHarness(source, lockDir, shims) {
  const fn = source.slice(source.indexOf('acquire_lock() {'), source.indexOf('\nif [ "$CACHE_ON" -eq 1 ]; then'));
  const script = [
    `LOCK_DIR='${lockDir}'; LOCK_WAIT=0; LOCK_POLL=1; LOCK_OWNED=0; LOCK_WAITED=0`,
    fn,
    shims,
    'acquire_lock; rc=$?',
    'echo "rc=$rc owned=$LOCK_OWNED pid=$(cat "$LOCK_DIR/pid" 2>/dev/null)"',
  ].join('\n');
  return spawnSync('bash', ['-c', script], { encoding: 'utf8', env: gitEnv() });
}

test('lock: a stale lock is taken over only while it still names the stale pid', () => {
  const lockDir = path.join(tmp('run-gates-race-'), 'lock');
  fs.mkdirSync(lockDir);
  fs.writeFileSync(path.join(lockDir, 'pid'), '111\n');
  // Checking pid 111 finds it dead, but meanwhile another waiter has replaced the lock with its own (live) 222.
  const shims = `kill() { if [ "$2" = 111 ]; then echo 222 > "$LOCK_DIR/pid"; return 1; fi; return 0; }`;
  const r = acquireHarness(SOURCE, lockDir, shims);
  assert.ok(/rc=1 owned=0 pid=222/.test(r.stdout), r.stdout + r.stderr);
  assert.ok(fs.existsSync(path.join(lockDir, 'pid')), "the other waiter's lock was not moved away");
  // Mutant: take over without re-reading the pid.
  const from = 'if [ "$(cat "$LOCK_DIR/pid" 2>/dev/null)" = "$holder" ]; then';
  assert.ok(SOURCE.includes(from), 'mutation anchor present in the shipped file');
  fs.writeFileSync(path.join(lockDir, 'pid'), '111\n');
  const m = acquireHarness(SOURCE.replace(from, 'if true; then'), lockDir, shims);
  assert.ok(!/pid=222/.test(m.stdout), 'the mutant moved the live lock: ' + m.stdout);
});

test('lock: a holder that releases between the failed mkdir and the check makes the run retry, not go unlocked', () => {
  const lockDir = path.join(tmp('run-gates-retry-'), 'lock');
  const shims = 'mkdir() { n=$((${n:-0} + 1)); if [ "$n" -eq 1 ]; then return 1; fi; command mkdir "$@"; }';
  const r = acquireHarness(SOURCE, lockDir, shims);
  assert.ok(/rc=0 owned=1/.test(r.stdout), r.stdout + r.stderr);
  const from = '      [ "$retries" -le 5 ] || return 1\n      continue\n';
  assert.ok(SOURCE.includes(from), 'mutation anchor present in the shipped file');
  const m = acquireHarness(SOURCE.replace(from, '      return 1\n'), lockDir + '2', shims);
  assert.ok(/rc=1 owned=0/.test(m.stdout), 'the mutant goes unlocked: ' + m.stdout);
});

test('cache: a record name that is not a 40-64 char lowercase hex id is never handed to git', () => {
  const scenario = source => {
    const counter = path.join(tmp('run-gates-hex-'), 'count');
    const repo = makeRepo(withGates(source, [`gate t always 'echo x >> ${counter}'`]));
    run(repo, [], { cache: true, env: DOCS });
    const recs = path.join(repo, '.git', 'run-gates-cache', 'records');
    const variant = path.join(recs, fs.readdirSync(recs)[0]);
    const evil = `--output=pwned-${'x'.repeat(36)}`; // 51 chars; git would take it as an option
    fs.writeFileSync(path.join(variant, evil), 'T\nSUMMARY 1 passed, 0 failed, 0 skipped (full)\n');
    const future = new Date(Date.now() + 60000);
    fs.utimesSync(path.join(variant, evil), future, future);
    fs.writeFileSync(path.join(repo, 'README.md'), '# docs edit\n');
    const b = run(repo, [], { cache: true, env: DOCS });
    return { b, created: fs.existsSync(path.join(repo, `pwned-${'x'.repeat(36)}`)) };
  };
  const r = scenario(SOURCE);
  assert.ok(!r.created, 'git did not see the record name as an option');
  assert.ok(DOCS_ONLY_RX.test(r.b.lines[0]), 'the genuine record still answers: ' + r.b.lines[0]);
  const from = '    case "$t" in *[!0-9a-f]*) continue ;; esac\n';
  assert.ok(SOURCE.includes(from), 'mutation anchor present in the shipped file');
  assert.ok(scenario(SOURCE.replace(from, '')).created, 'the mutant lets git create the --output file');
});

test('instant failures: a FAIL under RUN_GATES_INSTANT_SECS is annotated, a slower one is not', () => {
  const repo = makeRepo(withGates(SOURCE, ["gate quick always 'exit 3'", "gate slow always 'sleep 2; exit 1'"]));
  const a = run(repo, [], { env: { RUN_GATES_INSTANT_SECS: '1' } });
  assert.ok(
    /^FAIL quick \d+s \S+quick\.log \(exit 3\) \(instant: if the log shows no real failure, check the command\/env before re-running\)$/.test(a.lines[1]),
    a.lines[1],
  );
  assert.ok(/^FAIL slow \d+s \S+slow\.log \(exit 1\)$/.test(a.lines[2]), a.lines[2]);
  assert.strictEqual(a.status, 2);
  const d = run(repo, [], { env: { RUN_GATES_INSTANT_SECS: '' } }); // default threshold: 10s
  assert.ok(/\(exit 3\) \(instant: /.test(d.lines[1]) && /\(exit 1\) \(instant: /.test(d.lines[2]), d.stdout);
  assert.ok(d.lines[1].startsWith('FAIL quick '), 'the FAIL prefix is unchanged');
  assert.strictEqual(d.lines[d.lines.length - 1], 'SUMMARY 0 passed, 2 failed, 0 skipped (full)');
});

// ── --snapshot ───────────────────────────────────────────────────────────────

console.log('\nrun-gates.sh: --snapshot');

/**
 * A repo whose commit has packages/ui and a tracked .env.example, and whose working tree adds
 * an ignored node_modules (holding a pnpm-style relative link to packages/ui) and an ignored .env.
 */
function snapshotRepo(gates, source = SOURCE) {
  const repo = makeRepo(withGates(source, gates));
  fs.writeFileSync(path.join(repo, '.gitignore'), 'node_modules/\n.env\n.review-work/\n');
  fs.mkdirSync(path.join(repo, 'packages', 'ui'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'packages', 'ui', 'index.js'), 'committed ui\n');
  fs.writeFileSync(path.join(repo, '.env.example'), 'EXAMPLE=committed\n');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'fixture');
  fs.mkdirSync(path.join(repo, 'node_modules', 'dep'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'node_modules', 'dep', 'index.js'), 'dep\n');
  fs.mkdirSync(path.join(repo, 'node_modules', '@x'));
  fs.symlinkSync('../../packages/ui', path.join(repo, 'node_modules', '@x', 'ui'));
  fs.writeFileSync(path.join(repo, '.env'), 'FROM_ENV=1\n');
  return repo;
}

/** A gate that writes what it sees, one fact per line, to `probe` (outside the repo); a fact it cannot read fails it. */
function probeGate(probe) {
  const facts = [
    'pwd -P',
    '[ -L node_modules ] && echo link || echo dir',
    'cat node_modules/dep/index.js',
    'readlink node_modules/@x/ui',
    '(cd node_modules/@x/ui && pwd -P)',
    '[ -L .env ] && echo link || echo file',
    'cat .env',
    'cat .env.example',
  ];
  return `gate probe always 'set -e; { ${facts.join('; ')}; } > ${probe}'`;
}

test('--snapshot: the header and the [B] line document it', () => {
  const header = SOURCE.slice(0, SOURCE.indexOf('set -u'));
  for (const w of ['--snapshot', 'SNAPSHOT_COPY', 'input: commit', 'not in this run:', 'RUN_GATES_SNAPSHOT_COPY', 'Not with --since']) {
    assert.ok(header.includes(w), `header names ${w}`);
  }
  assert.ok(SOURCE.includes("SNAPSHOT_COPY='node_modules .env*'"), 'the default binding');
});

test('--snapshot: the gates run on the commit; an untracked scratch file that turns lint red on the working tree is not in the run', () => {
  const gates = [`gate lint always 'if [ -e scratch.md ]; then echo "scratch.md: not formatted"; exit 1; fi'`];
  const repo = snapshotRepo(gates);
  fs.writeFileSync(path.join(repo, 'scratch.md'), '#  notes\n');
  const plain = run(repo, []);
  assert.strictEqual(plain.status, 1, 'the working-tree run reads the scratch file: ' + plain.stdout);
  const snap = run(repo, ['--snapshot']);
  assert.strictEqual(snap.status, 0, snap.stdout + snap.stderr);
  const sha = git(repo, 'rev-parse', '--short', 'HEAD').trim();
  assert.deepStrictEqual(snap.lines.slice(1, 3), [`input: commit ${sha}`, 'not in this run: 1 untracked file(s)']);
  assert.strictEqual(snap.lines[snap.lines.length - 1], 'SUMMARY 1 passed, 0 failed, 0 skipped (full)');
  const from = 'GATE_DIR="$SNAP_DIR/tree"';
  assert.ok(SOURCE.includes(from), 'mutation anchor present in the shipped file');
  const mrepo = snapshotRepo(gates, SOURCE.replace(from, 'GATE_DIR=$TOP'));
  fs.writeFileSync(path.join(mrepo, 'scratch.md'), '#  notes\n');
  assert.strictEqual(run(mrepo, ['--snapshot']).status, 1, 'the mutant runs the gates on the working tree');
});

test('--snapshot: node_modules is copied with its links resolving inside the snapshot; .env is copied, a symlinked one as its target; a tracked file comes from the commit', () => {
  const dir = tmp('run-gates-snapprobe-');
  const probe = path.join(dir, 'probe');
  const repo = snapshotRepo([probeGate(probe)]);
  const r = run(repo, ['--snapshot']);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  const facts = fs.readFileSync(probe, 'utf8').trim().split('\n');
  assert.ok(/\/run-gates-snapshot\.[^/]+\/tree$/.test(facts[0]), 'the gate runs in the snapshot: ' + facts[0]);
  assert.deepStrictEqual(facts.slice(1, 4), ['dir', 'dep', '../../packages/ui']);
  assert.strictEqual(facts[4], `${facts[0]}/packages/ui`, "the link reaches the snapshot's own package");
  assert.deepStrictEqual(facts.slice(5), ['file', 'FROM_ENV=1', 'EXAMPLE=committed']);

  // A .env shared between worktrees by a relative symlink: copied as its target, so it still reads.
  const shared = tmp('run-gates-shared-');
  fs.writeFileSync(path.join(shared, 'shared.env'), 'FROM_ENV=shared\n');
  fs.rmSync(path.join(repo, '.env'));
  fs.symlinkSync(`../${path.basename(shared)}/shared.env`, path.join(repo, '.env'));
  assert.strictEqual(run(repo, ['--snapshot']).status, 0);
  assert.deepStrictEqual(fs.readFileSync(probe, 'utf8').trim().split('\n').slice(5, 7), ['file', 'FROM_ENV=shared']);
  const noH = SOURCE.split('cp -cRpH').join('cp -cRp').split('cp -RpH').join('cp -Rp');
  assert.notStrictEqual(noH, SOURCE, 'mutation applied');
  const mrepo = snapshotRepo([probeGate(probe)], noH);
  fs.rmSync(path.join(mrepo, '.env'));
  fs.symlinkSync(`../${path.basename(shared)}/shared.env`, path.join(mrepo, '.env'));
  const dangling = run(mrepo, ['--snapshot']);
  assert.strictEqual(dangling.status, 1, 'the mutant copies the link, which dangles in the snapshot: ' + dangling.stdout);

  // A tracked file hidden from git status (skip-worktree) still comes from the commit.
  git(repo, 'update-index', '--skip-worktree', '.env.example');
  fs.writeFileSync(path.join(repo, '.env.example'), 'EXAMPLE=working-tree\n');
  assert.strictEqual(run(repo, ['--snapshot']).status, 0);
  assert.strictEqual(fs.readFileSync(probe, 'utf8').trim().split('\n')[7], 'EXAMPLE=committed');
  const from = '    if [ -e "$dst" ] || [ -L "$dst" ]; then continue; fi\n';
  assert.ok(SOURCE.includes(from), 'mutation anchor present in the shipped file');
  const over = snapshotRepo([probeGate(probe)], SOURCE.replace(from, ''));
  git(over, 'update-index', '--skip-worktree', '.env.example');
  fs.writeFileSync(path.join(over, '.env.example'), 'EXAMPLE=working-tree\n');
  run(over, ['--snapshot']);
  assert.strictEqual(fs.readFileSync(probe, 'utf8').trim().split('\n')[7], 'EXAMPLE=working-tree', 'the mutant copies over the commit');
});

test('--snapshot: a tracked or staged change is refused with exit 99 and listed; nothing runs', () => {
  const marker = path.join(tmp('run-gates-snapdirty-'), 'ran');
  const gates = [`gate t always 'touch ${marker}'`];
  const repo = snapshotRepo(gates);
  fs.writeFileSync(path.join(repo, 'README.md'), '# edited\n');
  const r = run(repo, ['--snapshot']);
  assert.strictEqual(r.status, 99, r.stdout + r.stderr);
  assert.ok(r.stderr.includes('commit or stash these first') && r.stderr.includes(' M README.md'), r.stderr);
  assert.ok(r.stdout === '' && !fs.existsSync(marker), 'nothing ran');
  git(repo, 'checkout', '--', 'README.md');
  fs.writeFileSync(path.join(repo, 'new.txt'), 'x\n');
  git(repo, 'add', 'new.txt');
  const staged = run(repo, ['--snapshot']);
  assert.strictEqual(staged.status, 99, staged.stdout + staged.stderr);
  assert.ok(staged.stderr.includes('A  new.txt'), staged.stderr);
  const from = '[ -z "$dirty" ] ||';
  assert.ok(SOURCE.includes(from), 'mutation anchor present in the shipped file');
  const mrepo = snapshotRepo(gates, SOURCE.replace(from, 'true ||'));
  fs.writeFileSync(path.join(mrepo, 'README.md'), '# edited\n');
  assert.strictEqual(run(mrepo, ['--snapshot']).status, 0, 'the mutant verifies a commit that lacks the edit');
  assert.ok(fs.existsSync(marker), 'the mutant ran the gate');
});

test('--snapshot: --since, no commit, a missing SNAPSHOT_COPY name or a path outside the repo exits 99', () => {
  const repo = snapshotRepo(["gate t always 'true'"]);
  const since = run(repo, ['--snapshot', '--since', 'HEAD']);
  assert.strictEqual(since.status, 99);
  assert.ok(since.stderr.includes('does not take --since'), since.stderr);
  const outside = run(repo, ['--snapshot'], { env: { RUN_GATES_SNAPSHOT_COPY: 'node_modules ../elsewhere' } });
  assert.strictEqual(outside.status, 99);
  assert.ok(outside.stderr.includes('../elsewhere is outside the repository'), outside.stderr);
  const bare = makeRepo(withGates(SOURCE, ["gate t always 'true'"]));
  const missing = run(bare, ['--snapshot']);
  assert.strictEqual(missing.status, 99);
  assert.ok(missing.stderr.includes('SNAPSHOT_COPY names node_modules'), missing.stderr);
  const glob = run(bare, ['--snapshot'], { env: { RUN_GATES_SNAPSHOT_COPY: '.env* packages/*/node_modules' } });
  assert.strictEqual(glob.status, 0, 'a glob that matches nothing is no error: ' + glob.stdout + glob.stderr);
  const empty = tmp('run-gates-nocommit-');
  git(empty, 'init', '-q', '-b', 'main');
  fs.mkdirSync(path.join(empty, 'scripts'));
  fs.writeFileSync(path.join(empty, 'scripts', 'run-gates.sh'), withGates(SOURCE, ["gate t always 'true'"]));
  const none = run(empty, ['--snapshot']);
  assert.strictEqual(none.status, 99);
  assert.ok(none.stderr.includes('needs a commit'), none.stderr);
});

test('--snapshot: no git hook runs in the snapshot', () => {
  const repo = snapshotRepo(["gate t always 'true'"]);
  const hooks = tmp('run-gates-snaphook-');
  const marker = path.join(hooks, 'hook-ran');
  fs.writeFileSync(path.join(hooks, 'post-checkout'), `#!/bin/sh\ntouch ${marker}\n`, { mode: 0o755 });
  git(repo, 'config', 'core.hooksPath', hooks);
  assert.strictEqual(run(repo, ['--snapshot'], { env: { RUN_GATES_SNAPSHOT_COPY: '' } }).status, 0);
  assert.ok(!fs.existsSync(marker), 'post-checkout did not run');
  const mutant = SOURCE.replace('git -c core.hooksPath=/dev/null worktree add', 'git worktree add');
  assert.notStrictEqual(mutant, SOURCE, 'mutation applied');
  fs.writeFileSync(path.join(repo, 'scripts', 'run-gates.sh'), withGates(mutant, ["gate t always 'true'"]));
  git(repo, 'commit', '-q', '-am', 'mutant');
  const m = run(repo, ['--snapshot'], { env: { RUN_GATES_SNAPSHOT_COPY: '' } });
  assert.strictEqual(m.status, 0, m.stdout + m.stderr);
  assert.ok(fs.existsSync(marker), 'the mutant runs the hook');
});

test('--snapshot: the worktree and its temp dir are gone after a FAIL and after an INT', () => {
  const dir = tmp('run-gates-snapclean-');
  const where = path.join(dir, 'where');
  const repo = snapshotRepo([`gate where always 'pwd -P > ${where}'`, "gate bad always 'exit 1'"]);
  const worktrees = () => (git(repo, 'worktree', 'list', '--porcelain').match(/^worktree /gm) || []).length;
  const r = run(repo, ['--snapshot']);
  assert.strictEqual(r.status, 1, r.stdout + r.stderr);
  const tree = fs.readFileSync(where, 'utf8').trim();
  assert.ok(!fs.existsSync(path.dirname(tree)), 'temp dir removed: ' + tree);
  assert.strictEqual(worktrees(), 1, 'only the main worktree is registered');

  const started = path.join(dir, 'started');
  const slow = snapshotRepo([`gate slow always 'pwd -P > ${started}; sleep 30'`]);
  const { cmd, env } = runnerEnv(slow, ['--snapshot']);
  const child = spawn(cmd[0], cmd[1], { cwd: slow, env, stdio: 'ignore', detached: true });
  try {
    waitForFile(started);
    sleepMs(100);
    const snap = path.dirname(fs.readFileSync(started, 'utf8').trim());
    assert.ok(fs.existsSync(snap), 'the snapshot exists while the gate runs');
    process.kill(-child.pid, 'SIGINT');
    const end = Date.now() + 15000;
    while (fs.existsSync(snap)) {
      assert.ok(Date.now() < end, 'timed out waiting for the snapshot to be removed');
      sleepMs(50);
    }
    assert.strictEqual((git(slow, 'worktree', 'list', '--porcelain').match(/^worktree /gm) || []).length, 1);
  } finally {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      // already gone
    }
  }
  const from = `trap 'trap "" INT TERM; restore_hooks_path; remove_snapshot; release_lock; release_lease' EXIT`;
  assert.ok(SOURCE.includes(from), 'mutation anchor present in the shipped file');
  const kept = snapshotRepo([`gate where always 'pwd -P > ${where}'`], SOURCE.replace(from, `trap 'trap "" INT TERM; restore_hooks_path; release_lock; release_lease' EXIT`));
  run(kept, ['--snapshot']);
  const left = path.dirname(fs.readFileSync(where, 'utf8').trim());
  assert.ok(fs.existsSync(left), 'the mutant leaves the snapshot behind');
  git(kept, 'worktree', 'remove', '--force', path.join(left, 'tree'));
  fs.rmSync(left, { recursive: true, force: true });
});

test('--snapshot: the cache is keyed by the commit, apart from plain FULL runs; a gate that edits a tracked file is not recorded', () => {
  const env = { RUN_GATES_SNAPSHOT_COPY: '' };
  const { counter, repo } = counterRepo();
  const a = run(repo, ['--snapshot'], { cache: true, env });
  assert.strictEqual(a.status, 0, a.stdout + a.stderr);
  assert.ok(a.lines[0].startsWith('logs: '), a.lines[0]);
  fs.writeFileSync(path.join(repo, 'scratch.md'), 'not in the commit\n');
  const b = run(repo, ['--snapshot'], { cache: true, env });
  assert.ok(REUSED_RX.test(b.lines[0]), 'an untracked file does not change the input: ' + b.stdout);
  assert.strictEqual(b.lines[0].split(' ')[1], git(repo, 'rev-parse', 'HEAD^{tree}').trim(), "keyed by the commit's tree");
  fs.rmSync(path.join(repo, 'scratch.md')); // the working tree is the commit again: the same tree, another mode
  const full = run(repo, [], { cache: true, env });
  assert.ok(full.lines[0].startsWith('logs: '), 'a plain FULL run is not answered by a snapshot record: ' + full.lines[0]);
  assert.strictEqual(count(counter), 2);

  const edit = counterRepo('echo formatted >> README.md; ');
  const e1 = run(edit.repo, ['--snapshot'], { cache: true, env });
  assert.strictEqual(e1.status, 0, e1.stdout + e1.stderr);
  assert.ok(e1.stderr.includes('NOT CACHED tree changed during the run'), e1.stderr);
  assert.ok(run(edit.repo, ['--snapshot'], { cache: true, env }).lines[0].startsWith('logs: '), 'not reused');
  assert.strictEqual(git(edit.repo, 'status', '--porcelain', '--untracked-files=no'), '', 'the working tree is untouched');
  const from = 'if [ -n "$SNAP_DIR" ] && [ -n "$(git -C "$SNAP_DIR/tree" status --porcelain --untracked-files=no 2>&1)" ]; then return 1; fi';
  assert.ok(SOURCE.includes(from), 'mutation anchor present in the shipped file');
  const dir = tmp('run-gates-snapcache-');
  const mcounter = path.join(dir, 'count');
  const mrepo = makeRepo(withGates(SOURCE.replace(from, ':'), [`gate t always 'echo formatted >> README.md; echo x >> ${mcounter}'`]));
  run(mrepo, ['--snapshot'], { cache: true, env });
  assert.ok(REUSED_RX.test(run(mrepo, ['--snapshot'], { cache: true, env }).lines[0]), 'the mutant records a run whose input changed');
});

// ── core.hooksPath ───────────────────────────────────────────────────────────

console.log('\nrun-gates.sh: core.hooksPath');

/** core.hooksPath in the repository's own config, or null when it is unset. */
function hooksPath(repo) {
  const r = spawnSync('git', ['-C', repo, 'config', '--local', '--get', 'core.hooksPath'], { encoding: 'utf8', env: gitEnv() });
  if (r.status === 1) return null;
  assert.strictEqual(r.status, 0, `git config --get core.hooksPath failed: ${r.stderr}`);
  return r.stdout.replace(/\n$/, '');
}
/** The stderr lines that name core.hooksPath. */
const hooksLines = (r) => r.stderr.split('\n').filter(l => l.includes('core.hooksPath'));
const hooksWarn = (now, was) => `run-gates: WARN a gate changed core.hooksPath (${now}); restored ${was}`;
const ELSEWHERE = '/nonexistent/elsewhere';
const SET_ELSEWHERE = `gate prepare always 'git config core.hooksPath ${ELSEWHERE}'`;
// What a package's prepare script does: name the .githooks of the top it runs in.
const SET_FROM_TOP = `gate prepare always 'git config core.hooksPath "$(git rev-parse --show-toplevel)/.githooks"'`;
const NO_COPY = { env: { RUN_GATES_SNAPSHOT_COPY: '' } };

/** A fixture repo whose core.hooksPath is its own .githooks, or unset with own: false; returns [repo, that value or null]. */
function hooksRepo(gates, { source = SOURCE, own = true } = {}) {
  const repo = makeRepo(withGates(source, gates));
  const value = own ? path.join(repo, '.githooks') : null;
  if (value) git(repo, 'config', 'core.hooksPath', value);
  else git(repo, 'config', '--unset', 'core.hooksPath');
  return [repo, value];
}

test('core.hooksPath: the header documents the put-back and its WARN line', () => {
  const header = SOURCE.slice(0, SOURCE.indexOf('set -u'));
  assert.ok(header.includes('\n# Hooks path: '), 'header has a Hooks path paragraph');
  const prose = header.replace(/\n#\s+/g, ' ');
  assert.ok(prose.includes('"run-gates: WARN a gate changed core.hooksPath (<new or unset>); restored <old or unset>"'), 'header quotes the WARN line');
});

test('core.hooksPath: a gate that points it elsewhere has it put back after a plain and a --snapshot run, with one WARN line', () => {
  const [repo, own] = hooksRepo([SET_ELSEWHERE]);
  const r = run(repo, []);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.strictEqual(hooksPath(repo), own, 'the plain run left it changed');
  assert.deepStrictEqual(hooksLines(r), [hooksWarn(ELSEWHERE, own)]);

  const s = run(repo, ['--snapshot'], NO_COPY);
  assert.strictEqual(s.status, 0, s.stdout + s.stderr);
  assert.ok(s.lines.some(l => l.startsWith('input: commit ')), 'a snapshot run: ' + s.stdout);
  assert.strictEqual(hooksPath(repo), own, 'the --snapshot run left it changed');
  assert.deepStrictEqual(hooksLines(s), [hooksWarn(ELSEWHERE, own)]);
});

test('core.hooksPath: a prepare script that names the snapshot\'s or a linked worktree\'s .githooks has the main one put back', () => {
  const [repo, own] = hooksRepo([SET_FROM_TOP]);
  const s = run(repo, ['--snapshot'], NO_COPY);
  assert.strictEqual(s.status, 0, s.stdout + s.stderr);
  assert.strictEqual(hooksPath(repo), own, 'it still names the removed snapshot');
  const warns = hooksLines(s);
  assert.strictEqual(warns.length, 1, s.stderr);
  const m = /^run-gates: WARN a gate changed core\.hooksPath \((.+\/run-gates-snapshot\.[^/]+\/tree\/\.githooks)\); restored (.+)$/.exec(warns[0]);
  assert.ok(m && m[2] === own, warns[0]);
  assert.ok(!fs.existsSync(path.dirname(path.dirname(m[1]))), 'the snapshot it named is gone');

  const wt = path.join(tmp('run-gates-hookswt-'), 'linked');
  git(repo, 'worktree', 'add', '-q', '--detach', wt);
  const w = run(wt, []);
  assert.strictEqual(w.status, 0, w.stdout + w.stderr);
  assert.strictEqual(hooksPath(repo), own, 'it still names the linked worktree');
  assert.deepStrictEqual(hooksLines(w), [hooksWarn(path.join(wt, '.githooks'), own)]);
  git(repo, 'worktree', 'remove', '--force', wt);
});

test('core.hooksPath: a gate that sets an unset one has it unset again; a gate that removes one has it set again', () => {
  const [repo] = hooksRepo([SET_ELSEWHERE], { own: false });
  const r = run(repo, []);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.strictEqual(hooksPath(repo), null, 'it is still set');
  assert.deepStrictEqual(hooksLines(r), [hooksWarn(ELSEWHERE, 'unset')]);

  const [gone, own] = hooksRepo(["gate prepare always 'git config --unset core.hooksPath'"]);
  const g = run(gone, []);
  assert.strictEqual(g.status, 0, g.stdout + g.stderr);
  assert.strictEqual(hooksPath(gone), own, 'it is still removed');
  assert.deepStrictEqual(hooksLines(g), [hooksWarn('unset', own)]);
});

test('core.hooksPath: a gate that leaves it alone, or sets the same value, prints no WARN and changes nothing', () => {
  const [repo, own] = hooksRepo(["gate look always 'git config --get core.hooksPath'", "gate same always 'git config core.hooksPath \"$(git config --get core.hooksPath)\"'"]);
  const r = run(repo, []);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.strictEqual(hooksPath(repo), own);
  assert.deepStrictEqual(hooksLines(r), [], r.stderr);
  const [unset] = hooksRepo(["gate look always 'true'"], { own: false });
  const u = run(unset, ['--snapshot'], NO_COPY);
  assert.strictEqual(u.status, 0, u.stdout + u.stderr);
  assert.strictEqual(hooksPath(unset), null);
  assert.deepStrictEqual(hooksLines(u), [], u.stderr);
});

test('core.hooksPath: an INT while a gate runs still puts it back', () => {
  const started = path.join(tmp('run-gates-hooksint-'), 'started');
  const [repo, own] = hooksRepo([`gate slow always 'git config core.hooksPath ${ELSEWHERE}; touch ${started}; sleep 30'`]);
  const { cmd, env } = runnerEnv(repo, []);
  const child = spawn(cmd[0], cmd[1], { cwd: repo, env, stdio: 'ignore', detached: true });
  try {
    waitForFile(started);
    sleepMs(100);
    assert.strictEqual(hooksPath(repo), ELSEWHERE, 'the gate changed it');
    process.kill(-child.pid, 'SIGINT');
    const end = Date.now() + 15000;
    while (hooksPath(repo) !== own) {
      assert.ok(Date.now() < end, 'timed out waiting for core.hooksPath to be put back');
      sleepMs(50);
    }
  } finally {
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch {
      // already gone
    }
  }
});

test('mutant without restore_hooks_path in the EXIT trap leaves the gate\'s core.hooksPath behind', () => {
  const from = 'trap \'trap "" INT TERM; restore_hooks_path; remove_snapshot;';
  assert.ok(SOURCE.includes(from), 'mutation anchor present in the shipped file');
  const [repo, own] = hooksRepo([SET_ELSEWHERE], { source: SOURCE.replace(from, 'trap \'trap "" INT TERM; remove_snapshot;') });
  const r = run(repo, []);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.notStrictEqual(hooksPath(repo), own, 'the mutant puts it back');
  assert.strictEqual(hooksPath(repo), ELSEWHERE);
  assert.deepStrictEqual(hooksLines(r), [], r.stderr);
});

// ── unbound and interpreter ──────────────────────────────────────────────────

console.log('\nrun-gates.sh: unbound template and interpreter');

test('every shipped example gate is commented out', () => {
  const block = SOURCE.slice(SOURCE.indexOf(OPEN_MARKER), SOURCE.indexOf(CLOSE_MARKER));
  const live = block.split('\n').filter(l => /^\s*gate(_counted)?\s/.test(l));
  assert.deepStrictEqual(live, [], 'no live gate line in the shipped [B] block');
  assert.ok(/^# gate_counted /m.test(block), 'a counted example is shown');
});

test('a run with no gates bound exits 99 with a clear message and no SUMMARY', () => {
  const repo = makeRepo(SOURCE);
  for (const args of [[], ['--list'], ['--since', 'HEAD']]) {
    const r = run(repo, args);
    assert.strictEqual(r.status, 99, `${args.join(' ')}: ${r.stdout}${r.stderr}`);
    assert.ok(r.stderr.includes('no gates bound') && r.stderr.includes('[B] block'), r.stderr);
    assert.ok(!r.stdout.includes('SUMMARY') && !r.lines.some(l => /^(PASS|FAIL) /.test(l)), r.stdout);
  }
});

test('the header tells the reader to invoke it as bash scripts/run-gates.sh', () => {
  assert.ok(SOURCE.split('\n').slice(0, 12).some(l => l.includes('bash scripts/run-gates.sh')));
});

test('a non-bash shell (dash) exits 99 with a message instead of a syntax error', () => {
  const dash = ['/bin/dash', '/usr/bin/dash'].find(p => fs.existsSync(p));
  if (!dash) {
    console.log('    (dash not installed here; case not exercised)');
    return;
  }
  const repo = makeRepo(withGates(SOURCE, ["gate a always 'true'"]));
  const r = spawnSync(dash, [path.join(repo, 'scripts', 'run-gates.sh')], { cwd: repo, env: gitEnv(), encoding: 'utf8' });
  assert.strictEqual(r.status, 99, r.stdout + r.stderr);
  assert.ok(r.stderr.includes('needs bash'), r.stderr);
  assert.strictEqual(r.stdout, '', 'nothing ran');
});

// ── mutation ─────────────────────────────────────────────────────────────────

console.log('\nrun-gates.sh: mutation');

test('mutant that stops after the first FAIL no longer runs later gates', () => {
  const from = '    take_result "${GATE_NAMES[$i]}"\n';
  const to = '    take_result "${GATE_NAMES[$i]}"\n    [ "$R_STATUS" != FAIL ] || break\n';
  assert.ok(SOURCE.includes(from), 'mutation anchor present in the shipped file');
  const mutant = SOURCE.replace(from, to);
  assert.notStrictEqual(mutant, SOURCE, 'mutation applied');

  const dir = tmp('run-gates-mut-');
  const marker = path.join(dir, 'ok-ran');
  const repo = makeRepo(withGates(mutant, neverBailGates(marker)));
  const r = run(repo, [], { logDir: path.join(dir, 'logs') });
  assert.ok(!fs.existsSync(marker), 'ok did not run against the mutant');
  assert.notStrictEqual(r.status, 2, 'exit status differs from the shipped runner');
  assert.ok(!r.lines.some(l => /^PASS ok /.test(l)), 'no PASS ok line against the mutant');
});

test('mutant that ignores the count regex lets a zero-test runner PASS', () => {
  const from = '! strip_csi <"$logfile" | grep -Eq -- "$rx"';
  assert.ok(SOURCE.includes(from), 'mutation anchor present in the shipped file');
  const mutant = SOURCE.replace(from, 'false');
  assert.notStrictEqual(mutant, SOURCE, 'mutation applied');
  const gates = [`gate_counted t always '${COUNT_RX}' 'echo "# pass 0"'`];
  const shipped = run(makeRepo(withGates(SOURCE, gates)), []);
  assert.strictEqual(shipped.status, 1, 'shipped runner FAILs the zero-test gate');
  const r = run(makeRepo(withGates(mutant, gates)), []);
  assert.strictEqual(r.status, 0, 'mutant passes a gate that checked nothing');
});

test('mutant that sends the timeout to the gate\'s pid alone leaves the gate\'s children running', () => {
  // `sleep 63` is this test's own marker: no other test starts it.
  const sleepers = () => spawnSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' }).stdout
    .split('\n')
    .map(l => (/^\s*(\d+)\s+sleep 63$/.exec(l) || [])[1])
    .filter(Boolean)
    .map(Number);
  const gates = ["gate hang always 'sh -c \"sleep 63 & sleep 63\"'"];
  const env = { RUN_GATES_GATE_TIMEOUT: '1' };
  try {
    const shipped = run(makeRepo(withGates(SOURCE, gates)), [], { env });
    assert.strictEqual(shipped.status, 1, shipped.stdout + shipped.stderr);
    assert.ok(/^FAIL hang \d+s \S+hang\.log \(timeout after 1s\)$/.test(shipped.lines[1]), shipped.lines[1]);
    assert.deepStrictEqual(sleepers(), [], 'the shipped runner left a child of the timed-out gate running');
    const from = 'kill -"$1" -- -"$GATE_PID" 2>/dev/null || ';
    assert.ok(SOURCE.includes(from), 'mutation anchor present in the shipped file');
    const m = run(makeRepo(withGates(SOURCE.replace(from, ''), gates)), [], { env });
    assert.strictEqual(m.status, 1, m.stdout + m.stderr);
    assert.ok(sleepers().length > 0, 'the mutant stopped the whole group: ' + m.stdout);
  } finally {
    for (const pid of sleepers()) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // already gone
      }
    }
  }
});

// ── bindings, harness gates, the light run (harness v14 S3: SK1, SK2, SK3, DEC-40) ────────────
// Each case below starts its runs in a process group of their own (runGroup), killed as a group
// on a timeout and once the run exits.

const SKILL = path.join(ROOT, 'skills', 'harness-bootstrap');
const HARNESS_CLI = path.join(SKILL, 'runtime', 'harness.mjs');
const asyncTests = [];
function atest(name, fn) {
  asyncTests.push([name, fn]);
}

/** Runs `cmd args` detached; its group is killed on a timeout and when the leader exits. */
function runGroup(cmd, args, { cwd, env, timeoutMs = 120000 }) {
  return new Promise(resolve => {
    const child = spawn(cmd, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', d => { stdout += d; });
    child.stderr.on('data', d => { stderr += d; });
    const killGroup = () => {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        // the group is gone
      }
    };
    const timer = setTimeout(killGroup, timeoutMs);
    let status = null;
    child.on('error', e => { stderr += e.message; });
    child.on('exit', (code, signal) => {
      clearTimeout(timer);
      status = code === null ? signal : code;
      killGroup();
    });
    child.on('close', () => resolve({ status, stdout, stderr, lines: stdout.split('\n').filter(l => l !== '') }));
  });
}

/** run(), in a process group of its own. */
function runG(repo, args, opts = {}) {
  const { cmd, env } = runnerEnv(repo, args, opts);
  return runGroup(cmd[0], cmd[1], { cwd: repo, env });
}

/** PATH without any directory that holds a `harness`, so only a test's own one is found. */
const PATH_NO_HARNESS = (process.env.PATH || '').split(':').filter(d => d && !fs.existsSync(path.join(d, 'harness'))).join(':');

/** Writes `rel` in `repo` (directories made) and commits it. */
function commitFile(repo, rel, text) {
  fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
  fs.writeFileSync(path.join(repo, rel), text);
  git(repo, 'add', rel);
  git(repo, 'commit', '-q', '-m', rel);
}

/**
 * A stand-in `harness` in a temp bin: `harness bindings --sh ...` writes its arguments and cwd to
 * files beside it, prints `lines` and `err` (stderr) and exits `code`.
 */
function stubHarness(lines, { code = 0, err = '' } = {}) {
  const bin = tmp('run-gates-stub-');
  const args = path.join(bin, 'args');
  const cwd = path.join(bin, 'cwd');
  const body = [
    '#!/bin/bash',
    `printf '%s\\n' "$*" > ${args}`,
    `pwd -P > ${cwd}`,
    "cat <<'EOF'",
    ...lines,
    'EOF',
    err ? `echo ${JSON.stringify(err)} >&2` : ':',
    `exit ${code}`,
    '',
  ].join('\n');
  fs.writeFileSync(path.join(bin, 'harness'), body, { mode: 0o755 });
  const read = f => (fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim() : null);
  return { bin, args: () => read(args), cwd: () => read(cwd), PATH: `${bin}:${PATH_NO_HARNESS}` };
}

/** A temp bin whose `harness` runs this skill's runtime CLI. */
function realHarnessBin(bin = tmp('run-gates-cli-')) {
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'harness'), `#!/bin/bash\nexec node ${HARNESS_CLI} "$@"\n`, { mode: 0o755 });
  return bin;
}

const BIND_NAMES = 'SCOPED_PATHS DOCS_ONLY KEY_EXTRA SNAPSHOT_COPY ADMIT GATE_TIMEOUT MAINLINE PRODUCT_PATHS RECORDS RETRY_FLAKY GATE_JOBS SERIAL LIGHT_PATHS BUDGET_FULL_MIN BUDGET_SCOPED_MIN';
const BIND_PROBLEM = 'run-gates: the bindings have problems (harness bindings --check)';
const NOT_ON_PATH = 'run-gates: .agents/harness.json is here but harness is not on PATH (run it as: harness gates)';

/** A repo with inline gates and a committed .agents/harness.json (what is in it is the stub's to say). */
function boundRepo(gates = ["gate a always 'true'", "gate b full 'true'"]) {
  const repo = makeRepo(withGates(SOURCE, gates));
  commitFile(repo, '.agents/harness.json', '{"schema": 1, "project": "shop"}\n');
  return { repo, file: path.join(repo, '.agents', 'harness.json') };
}

console.log('\nrun-gates.sh: bindings (SK1)');

atest('bindings: a bound SCOPED_PATHS and MAINLINE take effect, read once in the top; RUN_GATES_MAINLINE still wins', async () => {
  const { repo, file } = boundRepo();
  const stub = stubHarness(["SCOPED_PATHS='^web/'", "MAINLINE='trunk'", '# not a run-gates binding: X']);
  const env = { HARNESS_BINDINGS: file, PATH: stub.PATH };
  fs.mkdirSync(path.join(repo, 'web'));
  fs.writeFileSync(path.join(repo, 'web', 'x.js'), 'x\n');
  const scoped = await runG(repo, ['--since', 'HEAD'], { env });
  assert.strictEqual(scoped.status, 0, scoped.stdout + scoped.stderr);
  assert.ok(scoped.lines.includes('SKIP b (full only)'), scoped.stdout);
  assert.strictEqual(scoped.lines[scoped.lines.length - 1], 'SUMMARY 1 passed, 0 failed, 1 skipped (scoped)');
  assert.strictEqual(stub.args(), `bindings --sh run-gates ${BIND_NAMES}`);
  assert.strictEqual(stub.cwd(), repo);
  const inline = await runG(repo, ['--since', 'HEAD'], { env: { ...env, HARNESS_BINDINGS: 'off' } });
  assert.ok(inline.lines.includes('PROMOTED to FULL: web/x.js'), `with bindings off the template SCOPED_PATHS stands: ${inline.stdout}`);
  fs.rmSync(path.join(repo, 'web'), { recursive: true });
  git(repo, 'checkout', '-q', '-b', 'unit');
  commitFile(repo, '.agents/y.json', '{}\n');
  // the bound mainline does not exist: no reference commit, so no light run
  const bound = await runG(repo, [], { env });
  assert.strictEqual(bound.lines[bound.lines.length - 1], 'SUMMARY 2 passed, 0 failed, 0 skipped (full)', bound.stdout);
  const envWins = await runG(repo, [], { env: { ...env, RUN_GATES_MAINLINE: 'main' } });
  assert.strictEqual(envWins.lines[envWins.lines.length - 1], 'SUMMARY 1 passed, 0 failed, 1 skipped (light)', envWins.stdout);
});

atest('bindings: a bound gate list replaces the inline one whole; without HARNESS_GATES_BOUND=1 the inline gates stay; HARNESS_BINDINGS=off reads nothing', async () => {
  const { repo, file } = boundRepo();
  const list = ["gate x always 'true'", "gate_counted y full '^ok' 'echo ok'", 'HARNESS_GATES_BOUND=1'];
  const stub = stubHarness(list);
  const bound = await runG(repo, ['--list'], { env: { HARNESS_BINDINGS: file, PATH: stub.PATH } });
  assert.strictEqual(bound.status, 0, bound.stderr);
  assert.deepStrictEqual(bound.lines, ['x always', 'y full']);
  const values = stubHarness(["MAINLINE='main'"]);
  const kept = await runG(repo, ['--list'], { env: { HARNESS_BINDINGS: file, PATH: values.PATH } });
  assert.deepStrictEqual(kept.lines, ['a always', 'b full']);
  const off = stubHarness(list);
  const offRun = await runG(repo, ['--list'], { env: { HARNESS_BINDINGS: 'off', PATH: off.PATH } });
  assert.deepStrictEqual(offRun.lines, ['a always', 'b full']);
  assert.strictEqual(off.args(), null, 'HARNESS_BINDINGS=off ran harness bindings');
  // a bound gate line is checked like an inline one
  const bad = stubHarness(["gate x sometimes 'true'", 'HARNESS_GATES_BOUND=1']);
  const badRun = await runG(repo, ['--list'], { env: { HARNESS_BINDINGS: file, PATH: bad.PATH } });
  assert.strictEqual(badRun.status, 99, badRun.stdout + badRun.stderr);
  assert.ok(badRun.stderr.includes("gate 'x': mode must be always, full or paths"), badRun.stderr);
});

atest('bindings: .agents/harness.json with no harness on PATH exits 99 naming harness gates; harness bindings exiting 1 exits 99 after its stderr; no file, nothing read', async () => {
  const { repo, file } = boundRepo();
  // HARNESS_BINDINGS empty reads the top's file; no harness is on this PATH, so none can run
  const none = await runG(repo, [], { env: { HARNESS_BINDINGS: '', PATH: PATH_NO_HARNESS } });
  assert.strictEqual(none.status, 99, none.stdout + none.stderr);
  assert.ok(none.stderr.startsWith(`${NOT_ON_PATH}\n`), none.stderr);
  assert.ok(!none.lines.some(l => /^(PASS|FAIL|SUMMARY) /.test(l)), none.stdout);
  const stub = stubHarness(["MAINLINE='main'"], { code: 1, err: 'shop: gates[0].mode must be always, full or paths' });
  const failing = await runG(repo, [], { env: { HARNESS_BINDINGS: file, PATH: stub.PATH } });
  assert.strictEqual(failing.status, 99, failing.stdout + failing.stderr);
  assert.strictEqual(failing.stderr, `shop: gates[0].mode must be always, full or paths\n${BIND_PROBLEM}\n`);
  assert.ok(!failing.lines.some(l => /^(PASS|FAIL|SUMMARY) /.test(l)), failing.stdout);
  git(repo, 'rm', '-q', '.agents/harness.json');
  git(repo, 'commit', '-q', '-m', 'no bindings');
  const quiet = stubHarness(["gate x always 'true'", 'HARNESS_GATES_BOUND=1']);
  const v13 = await runG(repo, ['--list'], { env: { HARNESS_BINDINGS: '', PATH: quiet.PATH } });
  assert.deepStrictEqual(v13.lines, ['a always', 'b full']);
  assert.strictEqual(quiet.args(), null, 'a repo without .agents/harness.json ran harness bindings');
});

atest('bindings: HARNESS_BINDINGS=<file> with no harness.json at the top: the real harness bindings gives the file\'s gates and values', async () => {
  const repo = makeRepo(withGates(SOURCE, ["gate a always 'true'"]));
  const dir = tmp('run-gates-bindfile-');
  const ran = path.join(dir, 'ran');
  const file = path.join(dir, 'harness.json');
  fs.writeFileSync(file, `${JSON.stringify({
    schema: 1,
    project: 'ledger',
    paths: { scoped: '^web/' },
    gates: [{ name: 'lint', mode: 'always', cmd: `echo lint >> ${ran}` }, { name: 'unit', mode: 'full', cmd: 'true' }],
  }, null, 2)}\n`);
  const env = { HARNESS_BINDINGS: file, PATH: `${realHarnessBin()}:${PATH_NO_HARNESS}` };
  const list = await runG(repo, ['--list'], { env });
  assert.strictEqual(list.status, 0, list.stderr);
  assert.deepStrictEqual(list.lines, ['lint always', 'unit full']);
  fs.mkdirSync(path.join(repo, 'web'));
  fs.writeFileSync(path.join(repo, 'web', 'x.js'), 'x\n');
  const r = await runG(repo, ['--since', 'HEAD'], { env });
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.ok(r.lines.includes('SKIP unit (full only)'), r.stdout);
  assert.strictEqual(fs.readFileSync(ran, 'utf8'), 'lint\n');
});

console.log('\nrun-gates.sh: harness gates (SK2, DEC-40)');

/**
 * A repo whose .agents/harness.json binds one gate, `probe`, that writes its NODE_OPTIONS, the
 * HARNESS_CALLER_NODE_* names it sees and its PATH to a file; a temp HARNESS_HOME whose bin holds a
 * `harness` running this skill's CLI; and the env `harness gates` runs in.
 */
function gatesFixture() {
  const repo = makeRepo(withGates(SOURCE, ["gate a always 'true'"]));
  const dir = tmp('run-gates-cli-home-');
  const home = path.join(dir, 'harness-home');
  realHarnessBin(path.join(home, 'bin'));
  const out = path.join(dir, 'probe.json');
  const probe = path.join(dir, 'probe.cjs');
  fs.writeFileSync(probe, [
    "const fs = require('fs');",
    'const names = Object.keys(process.env).filter(k => k.startsWith("HARNESS_CALLER_NODE_"));',
    'fs.writeFileSync(process.argv[2], JSON.stringify({ nodeOptions: process.env.NODE_OPTIONS ?? null, names, path: process.env.PATH }));',
    '',
  ].join('\n'));
  const file = path.join(repo, '.agents', 'harness.json');
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(file, `${JSON.stringify({ schema: 1, project: 'shop', gates: [{ name: 'probe', mode: 'always', cmd: `node ${probe} ${out}` }] }, null, 2)}\n`);
  git(repo, 'add', '.agents');
  git(repo, 'commit', '-q', '-m', 'bindings');
  const env = gitEnv({ HARNESS_HOME: home, HARNESS_BINDINGS: file, RUN_GATES_ADMIT: '', RUN_GATES_NO_CACHE: '1', RUN_GATES_INSTANT_SECS: '0', PATH: PATH_NO_HARNESS });
  delete env.NODE_OPTIONS;
  delete env.HARNESS_ROLE;
  delete env.RUN_GATES_LOG_DIR;
  for (const k of Object.keys(env)) if (k.startsWith('HARNESS_CALLER_NODE_')) delete env[k];
  const readProbe = () => JSON.parse(fs.readFileSync(out, 'utf8'));
  return { repo, home, env, out, readProbe };
}

/** A copy of the runtime whose `harness gates` passes process.env on as it is (no callerNodeEnv). */
function noCallerEnvRuntime() {
  const root = tmp('run-gates-mutant-runtime-');
  fs.cpSync(path.join(SKILL, 'runtime'), path.join(root, 'runtime'), { recursive: true });
  fs.mkdirSync(path.join(root, 'templates', 'scripts', 'lib'), { recursive: true });
  fs.copyFileSync(path.join(SKILL, 'templates', 'run-gates.sh'), path.join(root, 'templates', 'run-gates.sh'));
  fs.copyFileSync(path.join(SKILL, 'templates', 'scripts', 'lib', 'bindings.mjs'), path.join(root, 'templates', 'scripts', 'lib', 'bindings.mjs'));
  const gates = path.join(root, 'runtime', 'commands', 'gates.mjs');
  const text = fs.readFileSync(gates, 'utf8');
  const mutant = text.replace('const env = callerNodeEnv(process.env);', 'const env = { ...process.env };');
  assert.notStrictEqual(mutant, text, 'mutation did not apply');
  fs.writeFileSync(gates, mutant);
  return path.join(root, 'runtime', 'harness.mjs');
}

atest('harness gates: --list prints the bound gates; --help and -h print the usage (0); outside a repository: exit 2 and the line', async () => {
  const f = gatesFixture();
  const list = await runGroup('node', [HARNESS_CLI, 'gates', '--list'], { cwd: f.repo, env: f.env });
  assert.strictEqual(list.status, 0, list.stdout + list.stderr);
  assert.deepStrictEqual(list.lines, ['probe always']);
  const usage = 'usage: run-gates.sh [--since <ref> | --snapshot] [--no-cache] | --list | --help\n';
  for (const flag of ['--help', '-h']) {
    const h = await runGroup('node', [HARNESS_CLI, 'gates', flag], { cwd: f.repo, env: f.env });
    assert.deepStrictEqual([h.status, h.stdout, h.stderr], [0, usage, ''], flag);
  }
  const outside = await runGroup('node', [HARNESS_CLI, 'gates', '--list'], { cwd: tmp('run-gates-outside-'), env: f.env });
  assert.deepStrictEqual([outside.status, outside.stdout, outside.stderr], [2, '', 'harness gates: not in a repository with .agents/harness.json\n']);
});

atest('harness gates: HARNESS_CALLER_NODE_OPTIONS reaches a gate as NODE_OPTIONS, no HARNESS_CALLER_NODE_* name does, <HARNESS_HOME>/bin is first on its PATH; a mutant without callerNodeEnv fails the probe', async () => {
  const f = gatesFixture();
  const env = { ...f.env, HARNESS_CALLER_NODE_OPTIONS: '--no-warnings' };
  const r = await runGroup('node', [HARNESS_CLI, 'gates'], { cwd: f.repo, env });
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.strictEqual(r.lines[r.lines.length - 1], 'SUMMARY 1 passed, 0 failed, 0 skipped (full)');
  const seen = f.readProbe();
  assert.strictEqual(seen.nodeOptions, '--no-warnings');
  assert.deepStrictEqual(seen.names, []);
  assert.strictEqual(seen.path.split(':')[0], path.join(f.home, 'bin'));
  fs.rmSync(f.out);
  const m = await runGroup('node', [noCallerEnvRuntime(), 'gates'], { cwd: f.repo, env });
  assert.strictEqual(m.status, 0, m.stdout + m.stderr);
  const mutant = f.readProbe();
  assert.notStrictEqual(mutant.nodeOptions, '--no-warnings', 'the mutant still restored NODE_OPTIONS');
  assert.deepStrictEqual(mutant.names, ['HARNESS_CALLER_NODE_OPTIONS']);
});

console.log('\nrun-gates.sh: the light run (SK3)');

/** A repo with an always, a full and a paths gate, each appending `<name>:<RUN_GATES_MODE>` to `ran`. */
function lightRepo(extra = []) {
  const ran = path.join(tmp('run-gates-ran-'), 'ran');
  const g = (name, mode) => `gate ${name} ${mode} 'echo ${name}:$RUN_GATES_MODE >> ${ran}'`;
  const repo = makeRepo(withGates(SOURCE, [g('a', 'always'), g('f', 'full'), g('p', 'paths'), ...extra]));
  const readRan = () => (fs.existsSync(ran) ? fs.readFileSync(ran, 'utf8').split('\n').filter(Boolean) : []);
  const head = () => git(repo, 'rev-parse', 'HEAD').trim();
  return { repo, readRan, head };
}
const lightSkips = r12 => [
  `SKIP f (light: only docs, records or harness paths changed since ${r12})`,
  `SKIP p (light: only docs, records or harness paths changed since ${r12})`,
];
const last = r => r.lines[r.lines.length - 1];

atest('light: a branch changing only .agents/ runs the always gates, prints the light SKIP for the full and paths gates, ends (light); its gates see RUN_GATES_MODE=full', async () => {
  const L = lightRepo();
  const mb = L.head();
  git(L.repo, 'checkout', '-q', '-b', 'unit');
  commitFile(L.repo, '.agents/x.json', '{}\n');
  const r = await runG(L.repo, []);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  for (const s of lightSkips(mb.slice(0, 12))) assert.ok(r.lines.includes(s), `${s}: ${r.stdout}`);
  assert.strictEqual(last(r), 'SUMMARY 1 passed, 0 failed, 2 skipped (light)');
  assert.deepStrictEqual(L.readRan(), ['a:full']);
});

atest('light: .agents/ plus a product path is FULL; records only is light; LIGHT_PATHS empty never is; a --since run (promoted to FULL) never is', async () => {
  const L = lightRepo();
  git(L.repo, 'checkout', '-q', '-b', 'mixed');
  commitFile(L.repo, '.agents/x.json', '{}\n');
  commitFile(L.repo, 'src/a.js', 'a\n');
  const mixed = await runG(L.repo, []);
  assert.strictEqual(last(mixed), 'SUMMARY 3 passed, 0 failed, 0 skipped (full)', mixed.stdout);
  git(L.repo, 'checkout', '-q', 'main');
  git(L.repo, 'checkout', '-q', '-b', 'records');
  commitFile(L.repo, 'plans/unit/u1.state.md', '# state\n');
  fs.writeFileSync(path.join(L.repo, 'plans', 'unit', 'u1.steps.jsonl'), '{}\n');
  const records = await runG(L.repo, []);
  assert.strictEqual(last(records), 'SUMMARY 1 passed, 0 failed, 2 skipped (light)', records.stdout);
  git(L.repo, 'checkout', '-q', 'main');
  git(L.repo, 'checkout', '-q', '-b', 'harness');
  fs.rmSync(path.join(L.repo, 'plans'), { recursive: true, force: true });
  commitFile(L.repo, '.agents/x.json', '{}\n');
  const off = await runG(L.repo, [], { env: { RUN_GATES_LIGHT_PATHS: '' } });
  assert.strictEqual(last(off), 'SUMMARY 3 passed, 0 failed, 0 skipped (full)', off.stdout);
  const since = await runG(L.repo, ['--since', 'main']);
  assert.ok(since.lines.includes('PROMOTED to FULL: .agents/x.json'), since.stdout);
  assert.strictEqual(last(since), 'SUMMARY 3 passed, 0 failed, 0 skipped (full)', since.stdout);
});

atest('light: a bound DOCS_ONLY path alone is REUSED from the mainline\'s FULL record when one exists, else light', async () => {
  const env = { RUN_GATES_DOCS_ONLY: '^docs/' };
  const L = lightRepo();
  const main = await runG(L.repo, [], { cache: true, env });
  assert.strictEqual(last(main), 'SUMMARY 3 passed, 0 failed, 0 skipped (full)', main.stdout);
  git(L.repo, 'checkout', '-q', '-b', 'unit');
  commitFile(L.repo, 'docs/x.md', '# x\n');
  const reused = await runG(L.repo, [], { cache: true, env });
  assert.ok(DOCS_ONLY_RX.test(reused.lines[0]), reused.stdout);
  assert.strictEqual(last(reused), 'SUMMARY 3 passed, 0 failed, 0 skipped (full)');
  assert.strictEqual(L.readRan().length, 3, 'a gate ran for the docs-only branch');
  const fresh = lightRepo();
  git(fresh.repo, 'checkout', '-q', '-b', 'unit');
  commitFile(fresh.repo, 'docs/x.md', '# x\n');
  const light = await runG(fresh.repo, [], { cache: true, env });
  assert.strictEqual(last(light), 'SUMMARY 1 passed, 0 failed, 2 skipped (light)', light.stdout);
});

atest('light: the clean mainline tip (no merge) runs FULL and records the baseline; a light merge onto it runs light and records none', async () => {
  const red = "gate red always 'echo \"run-counted: FAILED tests/a.test.mjs :: one\"; exit 1'";
  const L = lightRepo([red]);
  const baseline = path.join(L.repo, '.git', 'run-gates-cache', 'baseline');
  const tip = await runG(L.repo, [], { cache: true });
  assert.strictEqual(tip.status, 1, tip.stdout + tip.stderr);
  assert.strictEqual(last(tip), 'SUMMARY 3 passed, 1 failed, 0 skipped (full)');
  assert.strictEqual(fs.readdirSync(baseline).length, 1, 'the tip run recorded no baseline');
  for (const f of fs.readdirSync(baseline)) fs.rmSync(path.join(baseline, f));
  git(L.repo, 'checkout', '-q', '-b', 'unit');
  commitFile(L.repo, '.agents/x.json', '{}\n');
  git(L.repo, 'checkout', '-q', 'main');
  git(L.repo, 'merge', '-q', '--no-ff', '-m', 'merge unit', 'unit');
  const merged = await runG(L.repo, [], { cache: true });
  assert.strictEqual(last(merged), 'SUMMARY 1 passed, 1 failed, 2 skipped (light)', merged.stdout);
  assert.deepStrictEqual(fs.readdirSync(baseline), [], 'a light run recorded the baseline');
});

atest('light (DEC-59 (c)): the mainline tip after a merge whose reflog entry was removed has no R: the merge runs FULL, not light', async () => {
  const red = "gate red always 'echo \"run-counted: FAILED tests/a.test.mjs :: one\"; exit 1'";
  const L = lightRepo([red]);
  git(L.repo, 'checkout', '-q', '-b', 'unit');
  commitFile(L.repo, '.agents/x.json', '{}\n');
  git(L.repo, 'checkout', '-q', 'main');
  git(L.repo, 'merge', '-q', '--no-ff', '-m', 'merge unit', 'unit');
  fs.rmSync(path.join(L.repo, '.git', 'logs', 'refs', 'heads', 'main'));
  const merged = await runG(L.repo, [], { cache: true });
  assert.strictEqual(merged.status, 1, merged.stdout + merged.stderr);
  assert.strictEqual(last(merged), 'SUMMARY 3 passed, 1 failed, 0 skipped (full)', merged.stdout);
});

/**
 * The mainline fast-forwards onto a branch tip that merged the mainline into itself: main gets
 * `base`, the branch `feature` commits `bad`, main commits `own`, feature merges main, main runs
 * `git merge --ff-only feature`. HEAD on main is then a merge whose HEAD^1 is feature's commit.
 */
function ffOntoBranchMerge(extra, base, bad, own) {
  const L = lightRepo(extra);
  commitFile(L.repo, base[0], base[1]);
  git(L.repo, 'checkout', '-q', '-b', 'feature');
  commitFile(L.repo, bad[0], bad[1]);
  const f1 = L.head();
  git(L.repo, 'checkout', '-q', 'main');
  commitFile(L.repo, own[0], own[1]);
  git(L.repo, 'checkout', '-q', 'feature');
  git(L.repo, 'merge', '-q', '--no-edit', 'main');
  git(L.repo, 'checkout', '-q', 'main');
  git(L.repo, 'merge', '-q', '--ff-only', 'feature');
  assert.strictEqual(git(L.repo, 'rev-parse', 'HEAD^1').trim(), f1, 'HEAD^1 is the branch commit');
  return L;
}

atest('light (gates F-1): the mainline fast-forwarded onto a branch merge of a light-only mainline commit runs the full gate the branch broke (FAIL, exit 1), no light SKIP', async () => {
  const prod = "gate prod full 'grep -q good src/app.js'";
  const L = ffOntoBranchMerge([prod], ['src/app.js', 'good\n'], ['src/app.js', 'bad\n'], ['.agents/x.json', '{}\n']);
  const r = await runG(L.repo, []);
  assert.strictEqual(r.status, 1, r.stdout + r.stderr);
  assert.ok(r.lines.some(l => /^FAIL prod\b/.test(l)), r.stdout);
  assert.ok(!r.lines.some(l => /^SKIP .*\(light:/.test(l)), r.stdout);
  assert.strictEqual(last(r), 'SUMMARY 3 passed, 1 failed, 0 skipped (full)', r.stdout);
});

atest('paths (gates F-1): the mainline fast-forwarded onto a branch merge of a product-only mainline commit runs the paths gate the branch broke (FAIL, exit 1), no paths SKIP', async () => {
  const tooling = "gate tooling paths 'grep -q good tools/t.sh'";
  const L = ffOntoBranchMerge([tooling], ['tools/t.sh', 'good\n'], ['tools/t.sh', 'bad\n'], ['src/other.js', 'b\n']);
  const r = await runG(L.repo, [], { env: { RUN_GATES_PRODUCT_PATHS: '^src/', RUN_GATES_LIGHT_PATHS: '' } });
  assert.strictEqual(r.status, 1, r.stdout + r.stderr);
  assert.ok(r.lines.some(l => /^FAIL tooling\b/.test(l)), r.stdout);
  assert.ok(!r.lines.some(l => /^SKIP .*\(no path outside PRODUCT_PATHS/.test(l)), r.stdout);
  assert.strictEqual(last(r), 'SUMMARY 3 passed, 1 failed, 0 skipped (full)', r.stdout);
});

atest('baseline: a mainline merge whose paths gate skipped records no known-red baseline; the same merge with the paths gate run records it', async () => {
  const red = "gate red always 'echo \"run-counted: FAILED tests/a.test.mjs :: one\"; exit 1'";
  const env = { RUN_GATES_PRODUCT_PATHS: '^src/', RUN_GATES_RETRY_FLAKY: '0' };
  // a branch changing src/a.js (and `extra`, outside PRODUCT_PATHS, when given), merged --no-ff onto main; the run on main
  const merged = async extra => {
    const repo = makeRepo(withGates(SOURCE, [red, "gate p paths 'true'"]));
    git(repo, 'checkout', '-q', '-b', 'unit');
    commitFile(repo, 'src/a.js', 'a\n');
    if (extra) commitFile(repo, extra, 'x\n');
    git(repo, 'checkout', '-q', 'main');
    git(repo, 'merge', '-q', '--no-ff', '-m', 'merge unit', 'unit');
    const r = await runG(repo, [], { cache: true, env });
    const dir = path.join(repo, '.git', 'run-gates-cache', 'baseline');
    return { r, files: fs.existsSync(dir) ? fs.readdirSync(dir) : [] };
  };
  const skip = await merged();
  assert.strictEqual(skip.r.status, 1, skip.r.stdout + skip.r.stderr);
  assert.ok(skip.r.lines.some(l => /^SKIP p \(no path outside PRODUCT_PATHS changed since [0-9a-f]{12}\)$/.test(l)), skip.r.stdout);
  assert.strictEqual(last(skip.r), 'SUMMARY 0 passed, 1 failed, 1 skipped (full)');
  assert.deepStrictEqual(skip.files, [], 'a run whose paths gate skipped recorded the baseline');
  const ran = await merged('notes.txt');
  assert.strictEqual(ran.r.status, 1, ran.r.stdout + ran.r.stderr);
  assert.strictEqual(last(ran.r), 'SUMMARY 1 passed, 1 failed, 0 skipped (full)', ran.r.stdout);
  assert.strictEqual(ran.files.length, 1, 'the run that ran every gate recorded no baseline');
});

/**
 * Runs on branch `unit` after `prepare`, merges it --no-ff onto main (moved first by `move`), runs
 * on the mainline: returns both runs and how many gates each ran.
 */
async function mergeCase(prepare, { env = {}, move } = {}) {
  const L = lightRepo();
  git(L.repo, 'checkout', '-q', '-b', 'unit');
  prepare(L.repo);
  const branch = await runG(L.repo, [], { cache: true, env });
  assert.strictEqual(branch.status, 0, branch.stdout + branch.stderr);
  const n1 = L.readRan().length;
  git(L.repo, 'checkout', '-q', 'main');
  if (move) move(L.repo);
  git(L.repo, 'merge', '-q', '--no-ff', '-m', 'merge unit', 'unit');
  const mainline = await runG(L.repo, [], { cache: true, env });
  assert.strictEqual(mainline.status, 0, mainline.stdout + mainline.stderr);
  return { branch, mainline, n1, n2: L.readRan().length - n1 };
}

atest('reuse at the merge: a FULL product branch, merged --no-ff onto the unmoved mainline, is REUSED there', async () => {
  const c = await mergeCase(repo => commitFile(repo, 'src/a.js', 'a\n'));
  assert.strictEqual(last(c.branch), 'SUMMARY 3 passed, 0 failed, 0 skipped (full)');
  assert.ok(REUSED_RX.test(c.mainline.lines[0]), c.mainline.stdout);
  assert.strictEqual(c.n2, 0, 'a gate ran on the mainline after the merge');
});

atest('reuse at the merge: a product-only branch whose paths gate skipped is REUSED on the mainline after the merge (R = HEAD^1)', async () => {
  const c = await mergeCase(repo => commitFile(repo, 'src/a.js', 'a\n'), { env: { RUN_GATES_PRODUCT_PATHS: '^src/' } });
  assert.ok(c.branch.lines.some(l => /^SKIP p \(no path outside PRODUCT_PATHS changed since [0-9a-f]{12}\)$/.test(l)), c.branch.stdout);
  assert.ok(REUSED_RX.test(c.mainline.lines[0]), c.mainline.stdout);
  assert.ok(c.mainline.lines.some(l => /^SKIP p \(no path outside PRODUCT_PATHS/.test(l)), c.mainline.stdout);
  assert.strictEqual(c.n2, 0, 'a gate ran on the mainline after the merge');
});

atest('reuse at the merge: a light branch is REUSED on the mainline after the merge', async () => {
  const c = await mergeCase(repo => commitFile(repo, '.agents/x.json', '{}\n'));
  assert.strictEqual(last(c.branch), 'SUMMARY 1 passed, 0 failed, 2 skipped (light)');
  assert.ok(REUSED_RX.test(c.mainline.lines[0]), c.mainline.stdout);
  assert.strictEqual(last(c.mainline), 'SUMMARY 1 passed, 0 failed, 2 skipped (light)');
  assert.strictEqual(c.n2, 0, 'a gate ran on the mainline after the merge');
});

atest('reuse at the merge: with a moved mainline (another product commit landed) the merge is not REUSED and the full gates run', async () => {
  const c = await mergeCase(repo => commitFile(repo, 'src/a.js', 'a\n'), { move: repo => commitFile(repo, 'src/b.js', 'b\n') });
  assert.ok(!c.mainline.lines.some(l => /^REUSED /.test(l)), c.mainline.stdout);
  assert.strictEqual(last(c.mainline), 'SUMMARY 3 passed, 0 failed, 0 skipped (full)');
  assert.strictEqual(c.n2, 3);
});

console.log('\nrun-gates.sh: the requeue and the narrowed flaky retry (SK5, SK7)');

atest('admission: a refusal requeues in-process (the requeued line, then the gates, exit 0); a mutant that restores exit 97 on a refusal fails that check', async () => {
  const dir = tmp('run-gates-requeue-');
  const refused = path.join(dir, 'refused');
  const stub = path.join(dir, 'admit.sh');
  fs.writeFileSync(stub, [
    `if [ ! -e ${refused} ]; then : > ${refused}; echo "NOT ADMITTED disk 1.0 GB free < 5; free: x"; exit 1; fi`,
    'echo "ADMISSION admitted"',
    '',
  ].join('\n'));
  const gates = ["gate a always 'true'"];
  const env = { RUN_GATES_ADMIT: `sh ${stub}`, RUN_GATES_REQUEUE_SECS: '0' };
  const check = r => {
    assert.strictEqual(r.status, 0, r.stdout + r.stderr);
    assert.ok(r.stderr.includes('run-gates: requeued (disk 1.0 GB free < 5)\n'), r.stderr);
    assert.strictEqual(last(r), 'SUMMARY 1 passed, 0 failed, 0 skipped (full)');
  };
  check(await runG(makeRepo(withGates(SOURCE, gates)), [], { env }));
  const from = '    ADMIT_REASON=$reason\n    return 1\n';
  assert.ok(SOURCE.includes(from), 'mutation anchor present in the shipped file');
  fs.rmSync(refused);
  const m = await runG(makeRepo(withGates(SOURCE.replace(from, '    exit 97\n'), gates)), [], { env });
  assert.strictEqual(m.status, 97, m.stdout + m.stderr);
  assert.throws(() => check(m), 'the exit-97 mutant passed the requeue check');
});

atest('admission: an in-lock refusal waits RUN_GATES_REQUEUE_SECS before it requeues, so an admission that admits at once does not spin', async () => {
  const repo = makeRepo(withGates(SOURCE, ["gate ok always 'true'"]));
  const dir = tmp('run-gates-recheck-');
  const calls = path.join(dir, 'calls');
  const stub = path.join(dir, 'admit.sh');
  // admits at once, refuses the in-lock re-check (--wait 0)
  fs.writeFileSync(stub, `echo "$*" >> ${calls}\ncase " $* " in *" --wait 0 "*) echo 'NOT ADMITTED memory short'; exit 1;; *) echo 'ADMISSION admitted'; exit 0;; esac\n`);
  // the FULL run's lock, held by this live process: with LOCK_WAIT 0 every lock wait ends at once
  const h = s => spawnSync('git', ['hash-object', '--stdin'], { input: s, encoding: 'utf8', env: gitEnv() }).stdout.trim();
  const lock = path.join(repo, '.git', 'run-gates-cache', 'locks', `${h(repo).slice(0, 16)}-${h('full').slice(0, 16)}`);
  fs.mkdirSync(lock, { recursive: true });
  fs.writeFileSync(path.join(lock, 'pid'), `${process.pid}\n`);
  const env = { RUN_GATES_ADMIT: `sh ${stub}`, RUN_GATES_NO_CACHE: '1', RUN_GATES_LOCK_WAIT: '0', RUN_GATES_LOCK_POLL: '1', RUN_GATES_REQUEUE_SECS: '1' };
  const { cmd, env: runEnv } = runnerEnv(repo, [], { cache: true, env });
  const child = spawn(cmd[0], cmd[1], { cwd: repo, env: runEnv, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  let stderr = '';
  child.stdout.resume();
  child.stderr.on('data', d => { stderr += d; });
  const closed = new Promise(resolve => child.on('close', resolve));
  const killGroup = sig => {
    try {
      process.kill(-child.pid, sig);
    } catch {
      // the group is gone
    }
  };
  const hard = setTimeout(() => killGroup('SIGKILL'), 60000);
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  let n;
  try {
    const end = Date.now() + 30000;
    while (!fs.existsSync(calls)) {
      assert.ok(Date.now() < end, 'timed out waiting for the first admission call');
      await pause(20);
    }
    // 1.5 s from the first call: admitted, refused in the lock, 1 s, admitted, refused (4); unpaused, the loop spins
    await pause(1500);
    n = count(calls);
    killGroup('SIGTERM');
    await Promise.race([closed, pause(15000)]);
  } finally {
    clearTimeout(hard);
    killGroup('SIGKILL');
  }
  assert.ok(stderr.includes('run-gates: requeued (memory short)\n'), stderr);
  assert.ok(n <= 4, `${n} admission calls in 1.5 s: ${fs.readFileSync(calls, 'utf8')}`);
});

/** An admission.mjs stand-in at `file` that appends its arguments to `log` (JSON, a line each) and admits. */
function admissionStub(file, log) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `import fs from 'node:fs';\nfs.appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + '\\n');\nconsole.log('ADMISSION admitted');\n`);
}
const readCalls = log => (fs.existsSync(log) ? fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : []);
const ADMIT_MAP = "[ \"$ADMIT\" != 'node scripts/lib/admission.mjs' ] || ADMIT=$ADMIT_DEFAULT\n";

atest('admission: the [B] ADMIT is the v13 literal, which means the admission.mjs beside the script: an install copy runs its scripts/lib one, the runtime layout its templates/scripts/lib one', async () => {
  assert.ok(/^ADMIT='node scripts\/lib\/admission\.mjs'$/m.test(SOURCE), 'the [B] ADMIT line is not the v13 literal');
  const gates = ["gate a always 'true'"];
  const dir = tmp('run-gates-admit-');
  // an install copy: scripts/run-gates.sh with scripts/lib/admission.mjs beside it
  const install = makeRepo(withGates(SOURCE, gates));
  const installLog = path.join(dir, 'install');
  admissionStub(path.join(install, 'scripts', 'lib', 'admission.mjs'), installLog);
  const { cmd, env } = runnerEnv(install, []);
  delete env.RUN_GATES_ADMIT;
  const r = await runGroup(cmd[0], cmd[1], { cwd: install, env });
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.ok(r.lines.includes('ADMISSION admitted'), r.stdout);
  const calls = readCalls(installLog);
  assert.strictEqual(calls.length, 1, JSON.stringify(calls));
  assert.deepStrictEqual(calls[0].slice(0, 1).concat(calls[0].slice(2)), ['--holder', '--top', install]);
  assert.ok(/^\d+$/.test(calls[0][1]), JSON.stringify(calls[0]));
  // the runtime layout: templates/run-gates.sh beside templates/scripts/lib/admission.mjs, run in a repository
  // that has no scripts/lib of its own, so the literal used as it is would find no admission
  const rtCase = async source => {
    const rt = tmp('run-gates-rt-');
    const script = path.join(rt, 'templates', 'run-gates.sh');
    fs.mkdirSync(path.dirname(script), { recursive: true });
    fs.writeFileSync(script, withGates(source, gates));
    const log = path.join(rt, 'calls');
    admissionStub(path.join(rt, 'templates', 'scripts', 'lib', 'admission.mjs'), log);
    const repo = makeRepo(withGates(SOURCE, gates));
    fs.rmSync(path.join(repo, 'scripts'), { recursive: true });
    git(repo, 'commit', '-q', '-am', 'no scripts');
    const e = runnerEnv(repo, []).env;
    delete e.RUN_GATES_ADMIT;
    return { r: await runGroup('bash', [script], { cwd: repo, env: e }), calls: readCalls(log) };
  };
  const rt = await rtCase(SOURCE);
  assert.strictEqual(rt.r.status, 0, rt.r.stdout + rt.r.stderr);
  assert.strictEqual(rt.calls.length, 1, 'the admission beside the runtime copy did not run');
  assert.ok(SOURCE.includes(ADMIT_MAP), 'mutation anchor present in the shipped file');
  const m = await rtCase(SOURCE.replace(ADMIT_MAP, ''));
  assert.strictEqual(m.r.status, 99, 'the mutant that keeps the literal as it is still found an admission: ' + m.r.stdout + m.r.stderr);
  assert.ok(m.r.stderr.includes("run-gates: the admission command failed (exit 1): node scripts/lib/admission.mjs"), m.r.stderr);
});

atest('admission: a harness.json binding ADMIT to another command runs that command, not the admission.mjs beside the script; ADMIT bound to \'\' runs no admission', async () => {
  const dir = tmp('run-gates-admit-bound-');
  const defaultLog = path.join(dir, 'default');
  const boundLog = path.join(dir, 'bound');
  const stub = path.join(dir, 'admit.sh');
  fs.writeFileSync(stub, `echo "$*" >> ${boundLog}\necho 'ADMISSION admitted (bound)'\n`);
  const repo = makeRepo(withGates(SOURCE, ["gate a always 'true'"]));
  admissionStub(path.join(repo, 'scripts', 'lib', 'admission.mjs'), defaultLog);
  const bin = realHarnessBin();
  const runBound = async admit => {
    const file = path.join(tmp('run-gates-admit-file-'), 'harness.json');
    fs.writeFileSync(file, `${JSON.stringify({ schema: 1, project: 'shop', bindings: { 'run-gates': { ADMIT: admit } } }, null, 2)}\n`);
    const { cmd, env } = runnerEnv(repo, [], { env: { HARNESS_BINDINGS: file, PATH: `${bin}:${PATH_NO_HARNESS}` } });
    delete env.RUN_GATES_ADMIT;
    return runGroup(cmd[0], cmd[1], { cwd: repo, env });
  };
  const bound = await runBound(`sh ${stub}`);
  assert.strictEqual(bound.status, 0, bound.stdout + bound.stderr);
  assert.ok(bound.lines.includes('ADMISSION admitted (bound)'), bound.stdout);
  assert.strictEqual(count(boundLog), 1, 'the bound ADMIT did not run');
  assert.ok(/^--holder \d+ --top /.test(fs.readFileSync(boundLog, 'utf8')), fs.readFileSync(boundLog, 'utf8'));
  assert.strictEqual(count(defaultLog), 0, 'the admission.mjs beside the script ran under a bound ADMIT');
  const off = await runBound('');
  assert.strictEqual(off.status, 0, off.stdout + off.stderr);
  assert.strictEqual(last(off), 'SUMMARY 1 passed, 0 failed, 0 skipped (full)', off.stdout);
  assert.ok(!off.lines.some(l => l.startsWith('ADMISSION')), off.stdout);
  assert.strictEqual(count(boundLog) + count(defaultLog), 1, "an ADMIT bound to '' ran an admission");
});

const RUN_COUNTED = path.join(SKILL, 'templates', 'scripts', 'run-counted.mjs');

/**
 * A repo on main with tests/a.test.mjs (title `a flips`: fails while `marker` is missing and writes
 * it, or always with `always`), tests/b.test.mjs (`b holds`, passes) and tests/run.sh (both files
 * through node --test, a script run-counted cannot narrow), gated by gate t running `cmd` and by gate
 * probe, which prints the RUN_COUNTED_ONLY it sees.
 */
function retryRepo(cmd, { always = false } = {}) {
  const marker = path.join(tmp('run-gates-marker-'), 'marker');
  const gates = [
    `gate_counted t always '^COUNTED node [1-9][0-9]* passed' '${cmd}'`,
    'gate probe always \'echo "only=${RUN_COUNTED_ONLY-unset}"\'',
  ];
  const repo = makeRepo(withGates(SOURCE, gates));
  const flip = always
    ? "throw new Error('red every time');"
    : `if (!fs.existsSync(${JSON.stringify(marker)})) { fs.writeFileSync(${JSON.stringify(marker)}, ''); throw new Error('red once'); }`;
  commitFile(repo, 'tests/a.test.mjs', `import fs from 'node:fs';\nimport { test } from 'node:test';\ntest('a flips', () => { ${flip} });\n`);
  commitFile(repo, 'tests/b.test.mjs', "import { test } from 'node:test';\ntest('b holds', () => {});\n");
  commitFile(repo, 'tests/run.sh', 'exec node --test --test-reporter=tap tests/a.test.mjs tests/b.test.mjs\n');
  const logDir = r => path.join(repo, r.lines[0].replace(/^logs: /, ''));
  const read = (r, f) => fs.readFileSync(path.join(logDir(r), f), 'utf8');
  const flakes = path.join(repo, '.git', 'run-gates-cache', 'flakes.jsonl');
  return { repo, read, flakes };
}
const NODE_CMD = `node ${RUN_COUNTED} --kind node --min 1 -- node --test --test-reporter=tap tests/a.test.mjs tests/b.test.mjs`;

atest('flaky retry: the retry runs only the failing file (RUN_COUNTED_ONLY, narrowed to 1 file), a pass is PASS (flaky ...) with a flakes row; the first run never sees RUN_COUNTED_ONLY', async () => {
  const R = retryRepo(NODE_CMD);
  // an inherited RUN_COUNTED_ONLY never reaches a first run
  const r = await runG(R.repo, [], { env: { RUN_COUNTED_ONLY: path.join(tmp('run-gates-outer-'), 'outer.only') } });
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.ok(r.lines.some(l => /^PASS t \d+s \S+\/t\.retry\.log \(flaky: tests\/a\.test\.mjs :: a flips, retried\)$/.test(l)), r.stdout);
  assert.strictEqual(R.read(r, 't.only'), 'tests/a.test.mjs\n');
  const first = R.read(r, 't.log');
  assert.ok(!/run-counted: (narrowed|cannot narrow)/.test(first), `the first run was narrowed: ${first}`);
  assert.ok(first.includes('b holds'), first);
  const retry = R.read(r, 't.retry.log');
  assert.ok(retry.includes('run-counted: narrowed to 1 file(s)'), retry);
  assert.ok(retry.includes('a flips') && !retry.includes('b holds'), `the retry ran more than tests/a.test.mjs: ${retry}`);
  assert.ok(/^COUNTED node 1 passed \(min 1\)$/m.test(retry), retry);
  assert.strictEqual(R.read(r, 'probe.log'), 'only=unset\n');
  assert.strictEqual(fs.readFileSync(R.flakes, 'utf8').trim().split('\n').length, 1);
});

atest('flaky retry: a red on both runs is FAIL and writes no flakes row; a command run-counted cannot narrow retries whole (cannot narrow)', async () => {
  const red = retryRepo(NODE_CMD, { always: true });
  const r = await runG(red.repo, []);
  assert.strictEqual(r.status, 1, r.stdout + r.stderr);
  assert.ok(r.lines.some(l => /^FAIL t \d+s \S+\/t\.retry\.log \(exit 1\)$/.test(l)), r.stdout);
  assert.ok(red.read(r, 't.retry.log').includes('run-counted: narrowed to 1 file(s)'));
  assert.ok(!fs.existsSync(red.flakes), 'a red that repeated was registered as a flake');
  const script = retryRepo(`node ${RUN_COUNTED} --kind node --min 1 -- sh tests/run.sh`);
  const s = await runG(script.repo, []);
  assert.strictEqual(s.status, 0, s.stdout + s.stderr);
  assert.ok(s.lines.some(l => /^PASS t \d+s \S+\/t\.retry\.log \(flaky: tests\/a\.test\.mjs :: a flips, retried\)$/.test(l)), s.stdout);
  const retry = script.read(s, 't.retry.log');
  assert.ok(/^run-counted: cannot narrow \(.+\); the whole command runs$/m.test(retry), retry);
  assert.ok(retry.includes('b holds'), `the whole command did not run: ${retry}`);
});

(async () => {
  for (const [name, fn] of asyncTests) {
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
  console.log(`\nPassed: ${passed}`);
  console.log(`Failed: ${failed}`);
  process.exit(failed > 0 ? 1 : 0);
})();
