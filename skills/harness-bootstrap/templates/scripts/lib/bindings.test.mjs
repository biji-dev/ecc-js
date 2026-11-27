// harness-bootstrap bindings tests (generated YYYY-MM-DD). Run: node --test scripts/lib/bindings.test.mjs
// [M] mechanism (ships as-is): every test. Each case writes its files in a temp directory and drops the
// loader's cache first; the environment has no GIT_* variable, no global git config and no
// HARNESS_BINDINGS or HARNESS_BINDINGS_REF unless the case sets one.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, test } from 'node:test';
import {
  ALIASES, FILE, b, bindingErrors, bindingFrom, findTop, loadBindings, resetBindings, revive, sizeWarnings, toShell, validateBindings,
} from './bindings.mjs';
import * as loader from './bindings.mjs';

const { GUARD_LISTS, entryProblem, usableEntries } = loader;
const LOADER = new URL('./bindings.mjs', import.meta.url).href;

const tempDirs = [];
function tmpDir(prefix) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}
process.on('exit', () => {
  for (const d of tempDirs) fs.rmSync(d, { recursive: true, force: true });
});

// Hermetic: no git setting and no bindings choice from the caller reaches the loader or git.
for (const k of Object.keys(process.env)) if (k.startsWith('GIT_')) delete process.env[k];
process.env.GIT_CONFIG_GLOBAL = os.devNull;
process.env.GIT_CONFIG_NOSYSTEM = '1';
delete process.env.HARNESS_BINDINGS;
delete process.env.HARNESS_BINDINGS_REF;

beforeEach(() => {
  delete process.env.HARNESS_BINDINGS;
  delete process.env.HARNESS_BINDINGS_REF;
  resetBindings();
});

function git(cwd, ...args) {
  const r = spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    encoding: 'utf8',
  });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
}

function write(dir, rel, text) {
  fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
  fs.writeFileSync(path.join(dir, rel), text);
}

/** A temp bindings file holding `obj` (pretty-printed), chosen through HARNESS_BINDINGS. */
function use(obj) {
  const dir = tmpDir('bindings-file-');
  const file = path.join(dir, 'harness.json');
  fs.writeFileSync(file, typeof obj === 'string' ? obj : `${JSON.stringify(obj, null, 2)}\n`);
  process.env.HARNESS_BINDINGS = file;
  resetBindings();
  return file;
}

test('findTop: the nearest directory holding .agents/harness.json, never past the first .git', () => {
  const root = tmpDir('bindings-top-');
  write(root, FILE, '{"schema": 1}\n');
  fs.mkdirSync(path.join(root, 'a', 'b'), { recursive: true });
  assert.equal(findTop(path.join(root, 'a', 'b')), root);
  assert.equal(findTop(root), root);
  // a repository below it with no file of its own: the search stops at its .git
  fs.mkdirSync(path.join(root, 'inner', '.git'), { recursive: true });
  fs.mkdirSync(path.join(root, 'inner', 'src'), { recursive: true });
  assert.equal(findTop(path.join(root, 'inner', 'src')), null);
  // the same repository with its own file at its top
  write(path.join(root, 'inner'), FILE, '{"schema": 1}\n');
  assert.equal(findTop(path.join(root, 'inner', 'src')), path.join(root, 'inner'));
});

test('loadBindings: the file found from cwd, with its source and top', () => {
  const root = tmpDir('bindings-cwd-');
  write(root, FILE, '{"schema": 1, "project": "shop"}\n');
  fs.mkdirSync(path.join(root, 'src'));
  const got = loadBindings({ cwd: path.join(root, 'src') });
  assert.equal(got.top, root);
  assert.equal(got.source, path.join(root, FILE));
  assert.deepEqual(got.data, { schema: 1, project: 'shop' });
  assert.deepEqual(got.errors, []);
});

test('HARNESS_BINDINGS=off: every default, even where a file is found', () => {
  const root = tmpDir('bindings-off-');
  write(root, FILE, '{"schema": 1, "mainline": "trunk"}\n');
  process.env.HARNESS_BINDINGS = 'off';
  const got = loadBindings({ cwd: root });
  assert.equal(got.source, 'off');
  assert.equal(got.data, null);
  assert.deepEqual(got.errors, []);
  assert.equal(b('harness-guard', 'MAINLINE', 'main'), 'main');
});

test('HARNESS_BINDINGS=<path>: that file, a relative path read from cwd, over the one found from cwd', () => {
  const root = tmpDir('bindings-path-');
  write(root, FILE, '{"schema": 1, "mainline": "found"}\n');
  write(root, 'fixtures/shop.json', '{"schema": 1, "mainline": "chosen"}\n');
  process.env.HARNESS_BINDINGS = 'fixtures/shop.json';
  const got = loadBindings({ cwd: root });
  assert.equal(got.source, path.join(root, 'fixtures', 'shop.json'));
  assert.equal(got.data.mainline, 'chosen');
  assert.deepEqual(got.errors, []);
});

test("HARNESS_BINDINGS_REF: the base commit's file, never the working tree's; a ref with no file is every default", () => {
  const repo = tmpDir('bindings-ref-');
  git(repo, 'init', '-q', '-b', 'main');
  write(repo, 'README', 'x\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'no bindings');
  const bare = git(repo, 'rev-parse', 'HEAD');
  write(repo, FILE, '{"schema": 1, "mainline": "trunk"}\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'bindings');
  const base = git(repo, 'rev-parse', 'HEAD');
  write(repo, FILE, '{"schema": 1, "mainline": "loosened"}\n'); // the branch's edit, not committed

  const got = loadBindings({ cwd: repo, ref: base });
  assert.equal(got.source, `${base}:${FILE}`);
  assert.equal(got.top, repo);
  assert.equal(got.data.mainline, 'trunk');

  process.env.HARNESS_BINDINGS_REF = base;
  resetBindings();
  const cwd = process.cwd();
  process.chdir(repo);
  try {
    assert.deepEqual(b('harness-guard', 'MAINLINE', ['main']), ['trunk']);
    process.env.HARNESS_BINDINGS_REF = bare;
    resetBindings();
    const none = loadBindings();
    assert.equal(none.data, null);
    assert.deepEqual(none.errors, []);
    assert.deepEqual(b('harness-guard', 'MAINLINE', ['main']), ['main']);
  } finally {
    process.chdir(cwd);
  }
});

/** bare (README), base (mainline trunk), tip (another file) on main; evil (mainline loosened) off bare on a side branch. */
function refFixture() {
  const repo = tmpDir('bindings-ref46-');
  git(repo, 'init', '-q', '-b', 'main');
  write(repo, 'README', 'x\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'bare');
  const bare = git(repo, 'rev-parse', 'HEAD');
  write(repo, FILE, '{"schema": 1, "mainline": "trunk"}\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'base');
  const base = git(repo, 'rev-parse', 'HEAD');
  write(repo, 'other', 'y\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'tip');
  const tip = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'checkout', '-q', '-b', 'side', bare);
  write(repo, FILE, '{"schema": 1, "mainline": "loosened"}\n');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'evil');
  const evil = git(repo, 'rev-parse', 'HEAD');
  git(repo, 'checkout', '-q', 'main');
  return { repo, bare, base, tip, evil };
}

test('HARNESS_BINDINGS_REF (DEC-46): a replace object never changes the base\'s file', () => {
  const { repo, base, evil } = refFixture();
  git(repo, 'replace', base, evil);
  const got = loadBindings({ cwd: repo, ref: base });
  assert.equal(got.data && got.data.mainline, 'trunk');
  assert.equal(got.unreadable, false);
  assert.deepEqual(got.errors, []);
});

test('HARNESS_BINDINGS_REF (DEC-46): a graft never changes which commit a ref names', () => {
  const { repo, tip, evil } = refFixture();
  fs.writeFileSync(path.join(repo, '.git', 'info', 'grafts'), `${tip} ${evil}\n`);
  const got = loadBindings({ cwd: repo, ref: `${tip}^` });
  assert.equal(got.data && got.data.mainline, 'trunk');
  assert.equal(got.unreadable, false);
  assert.deepEqual(got.errors, []);
});

test('HARNESS_BINDINGS_REF (DEC-46): a ref that names no commit is unreadable, one errors line, and never a git option', () => {
  const { repo, base } = refFixture();
  const outDir = tmpDir('bindings-out-');
  for (const ref of ['nope', `${base}^{tree}`, `--output=${outDir}/out`]) {
    resetBindings();
    const line = `${ref}:${FILE}: unreadable: ${ref} does not name a commit; every default stands`;
    const got = loadBindings({ cwd: repo, ref });
    assert.equal(got.unreadable, true, ref);
    assert.equal(got.data, null, ref);
    assert.deepEqual(got.errors, [line], ref);
    assert.deepEqual(bindingErrors(), [line], ref);
    process.env.HARNESS_BINDINGS_REF = ref;
    resetBindings();
    const cwd = process.cwd();
    process.chdir(repo);
    try {
      assert.deepEqual(b('harness-guard', 'MAINLINE', ['main']), ['main'], ref);
    } finally {
      process.chdir(cwd);
      delete process.env.HARNESS_BINDINGS_REF;
    }
  }
  assert.deepEqual(fs.readdirSync(outDir), [], 'the --output ref never reached git as an option');
});

test('HARNESS_BINDINGS_REF (DEC-46): a commit with no file is every default; one whose tree git cannot read is unreadable', () => {
  const { repo, bare, base } = refFixture();
  const none = loadBindings({ cwd: repo, ref: bare });
  assert.equal(none.data, null);
  assert.deepEqual(none.errors, []);
  assert.equal(none.unreadable, false);

  const tree = git(repo, 'rev-parse', `${base}:.agents`);
  const loose = path.join(repo, '.git', 'objects', tree.slice(0, 2), tree.slice(2));
  assert.ok(fs.existsSync(loose), loose);
  fs.rmSync(loose);
  resetBindings();
  const got = loadBindings({ cwd: repo, ref: base });
  assert.equal(got.unreadable, true);
  assert.equal(got.data, null);
  assert.equal(got.errors.length, 1);
  assert.match(got.errors[0], new RegExp(`^${base}:\\.agents/harness\\.json: unreadable: git ls-tree ${base}: .+; every default stands$`));
});

test('revive: every {re, flags} becomes a RegExp at any depth; another object stays one', () => {
  const got = revive({ a: [{ re: '^x', flags: 'i' }, 'plain'], b: { c: { re: 'y' } }, d: { re: 'z', other: 1 }, n: 3 });
  assert.ok(got.a[0] instanceof RegExp);
  assert.equal(got.a[0].source, '^x');
  assert.equal(got.a[0].flags, 'i');
  assert.equal(got.a[1], 'plain');
  assert.ok(got.b.c instanceof RegExp);
  assert.equal(got.b.c.source, 'y');
  assert.equal(got.b.c.flags, '');
  assert.deepEqual(got.d, { re: 'z', other: 1 });
  assert.equal(got.n, 3);
});

test('alias MAINLINE: a string takes a string default, and becomes [value] for an array default', () => {
  use({ schema: 1, mainline: 'trunk' });
  assert.deepEqual(b('harness-guard', 'MAINLINE', ['main']), ['trunk']);
  assert.equal(b('unit-step-core', 'MAINLINE', 'main'), 'trunk');
  assert.equal(b('retro-core', 'MAIN', 'main'), 'trunk');
  assert.deepEqual(bindingErrors(), []);
});

test('alias LEDGER_DIR: per module, the Codex ledger or the Claude one; no bare alias', () => {
  use({ schema: 1, dirs: { codexLedger: '.cx', claudeLedger: '.cl' } });
  for (const m of ['run-sources', 'codex-run', 'codex-run-core']) assert.equal(b(m, 'LEDGER_DIR', '.codex-runs'), '.cx', m);
  for (const m of ['claude-run', 'claude-run-core']) assert.equal(b(m, 'LEDGER_DIR', '.claude-runs'), '.cl', m);
  assert.equal(b('estimate-core', 'LEDGER_DIR', 'kept'), 'kept');
  assert.equal(ALIASES.LEDGER_DIR, undefined);
});

test('alias CRITICAL (regexList): each string and each {re, flags} becomes a RegExp', () => {
  use({ schema: 1, paths: { critical: ['^src/', { re: '^db/', flags: 'i' }] } });
  const got = b('review-gate-core', 'CRITICAL', [/^x/]);
  assert.equal(got.length, 2);
  assert.ok(got.every((re) => re instanceof RegExp));
  assert.ok(got[0].test('src/a.ts') && !got[0].test('lib/src/a.ts'));
  assert.ok(got[1].test('DB/schema.sql'), 'the flags are kept');
  assert.equal(got[1].flags, 'i');
  assert.deepEqual(bindingErrors(), []);
});

test('alias RECORDS (regex): a string becomes a RegExp for a RegExp default, and stays a string for a string one', () => {
  use({ schema: 1, paths: { records: '\\.state\\.md$' } });
  const re = b('unit-step-core', 'RECORDS', /x/);
  assert.ok(re instanceof RegExp);
  assert.equal(re.source, '\\.state\\.md$');
  assert.equal(b('harness-guard', 'RECORDS', 'x'), '\\.state\\.md$');
  assert.deepEqual(bindingErrors(), []);
});

test('alias FOLLOW_UPS (any): a string or an array, whatever the default, with no error', () => {
  use({ schema: 1, log: { followUps: 'follow-ups.md' } });
  assert.equal(b('retro-core', 'FOLLOW_UPS', ['a', 'b']), 'follow-ups.md');
  use({ schema: 1, log: { followUps: ['one.md', 'two.md'] } });
  assert.deepEqual(b('retro-core', 'FOLLOW_UPS', 'single.md'), ['one.md', 'two.md']);
  assert.deepEqual(bindingErrors(), []);
});

test("a module's own binding beats the alias; another module still reads the alias", () => {
  use({ schema: 1, mainline: 'trunk', bindings: { 'harness-guard': { MAINLINE: ['dev', 'release'] } } });
  assert.deepEqual(b('harness-guard', 'MAINLINE', ['main']), ['dev', 'release']);
  assert.deepEqual(b('run-gates', 'MAINLINE', ['main']), ['trunk']);
});

test("a module's own binding is shaped by its alias's kind: an any name takes an array, a branch a string, a regex a string", () => {
  use({ schema: 1, bindings: { 'retro-core': { FOLLOW_UPS: ['docs/fu/*.md', 'docs/other.md'] }, 'command-guard': { MAINLINE: 'trunk' }, 'codex-run-core': { RECORDS: '\\.steps\\.jsonl$' } } });
  assert.deepEqual(b('retro-core', 'FOLLOW_UPS', 'docs/harness/follow-ups.md'), ['docs/fu/*.md', 'docs/other.md']);
  assert.deepEqual(b('command-guard', 'MAINLINE', ['main', 'master']), ['trunk']);
  const re = b('codex-run-core', 'RECORDS', /x/);
  assert.ok(re instanceof RegExp && re.source === '\\.steps\\.jsonl$');
  assert.deepEqual(bindingErrors(), []);
});

test('a value of the wrong kind keeps the default and adds a bindingErrors line', () => {
  use({ schema: 1, paths: { records: ['a', 'b'] }, bindings: { 'estimate-core': { MIN_RUNS: 'five' } } });
  assert.equal(b('estimate-core', 'MIN_RUNS', 5), 5);
  const re = /x/;
  assert.equal(b('unit-step-core', 'RECORDS', re), re);
  assert.deepEqual(bindingErrors(), [
    'bindings.estimate-core.MIN_RUNS (estimate-core:MIN_RUNS): expected number, got string; the default stands',
    'paths.records (unit-step-core:RECORDS): expected regex, got array; the default stands',
  ]);
});

test('a file that does not parse, or is missing, is every default plus one error, and never throws', () => {
  const file = use('{"schema": 1, "mainline": ');
  const got = loadBindings();
  assert.equal(got.data, null);
  assert.equal(got.errors.length, 1);
  assert.ok(got.errors[0].startsWith(`${file}: `), got.errors[0]);
  assert.ok(got.errors[0].endsWith('; every default stands'), got.errors[0]);
  assert.equal(b('harness-guard', 'MAINLINE', 'main'), 'main');
  assert.deepEqual(bindingErrors(), got.errors);

  process.env.HARNESS_BINDINGS = path.join(tmpDir('bindings-missing-'), 'none.json');
  resetBindings();
  const missing = loadBindings();
  assert.equal(missing.data, null);
  assert.equal(missing.errors.length, 1);
  assert.match(missing.errors[0], /ENOENT/);
});

test('outside any repository: no file, every default, and nothing printed', () => {
  const dir = tmpDir('bindings-outside-');
  const probe = [
    `import { b, bindingErrors, loadBindings, toShell } from ${JSON.stringify(LOADER)};`,
    'const got = loadBindings();',
    "const ok = got.data === null && got.source === 'none' && got.top === null && got.errors.length === 0",
    "  && b('harness-guard', 'MAINLINE', 'main') === 'main' && toShell('run-gates', ['MAINLINE']) === ''",
    '  && bindingErrors().length === 0;',
    'process.exitCode = ok ? 0 : 9;',
  ].join('\n');
  const env = { ...process.env };
  delete env.HARNESS_BINDINGS;
  delete env.HARNESS_BINDINGS_REF;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', probe], { cwd: dir, env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '');
  assert.equal(r.stderr, '');
});

test("toShell: NAME='value' lines a shell reads back exactly, a single quote included", () => {
  use({ schema: 1, registry: "it's here.md", mainline: 'trunk', paths: { records: { re: '\\.md$', flags: 'i' } } });
  const out = toShell('unit-step', ['REGISTRY', 'MAINLINE', 'RECORDS', 'STATE_DIR', 'bad-name']);
  assert.equal(out, "REGISTRY='it'\\''s here.md'\nMAINLINE='trunk'\nRECORDS='\\.md$'\n");
  const r = spawnSync('/bin/sh', ['-c', `${out}printf '%s|%s|%s' "$REGISTRY" "$MAINLINE" "$RECORDS"`], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, "it's here.md|trunk|\\.md$");
});

test('toShell run-gates: a gate or gate_counted line per bound gate, then HARNESS_GATES_BOUND=1', () => {
  use({
    schema: 1,
    gates: [
      { name: 'test', mode: 'full', cmd: 'npm test', counted: '^# pass (\\d+)' },
      { name: 'lint', mode: 'always', cmd: "echo 'hi'" },
    ],
  });
  assert.equal(toShell('run-gates', []), [
    "gate_counted 'test' 'full' '^# pass (\\d+)' 'npm test'",
    "gate 'lint' 'always' 'echo '\\''hi'\\'''",
    'HARNESS_GATES_BOUND=1',
    '',
  ].join('\n'));
  assert.equal(toShell('review-gate', []), '', 'gate lines are only for run-gates');
});

test('toShell: a bindings[module] name the script did not ask for prints as a comment', () => {
  use({ schema: 1, bindings: { 'run-gates': { FULL_MIN: 15, TYPO_NAME: 'x' } } });
  assert.equal(toShell('run-gates', ['FULL_MIN']), "FULL_MIN='15'\n# not a run-gates binding: TYPO_NAME\n");
});

test('validateBindings: the schema, unknown keys and gate modes', () => {
  assert.deepEqual(validateBindings({ schema: 1, project: 'shop', mainline: 'main', gates: [{ name: 'test', mode: 'full', cmd: 'npm test' }] }), []);
  assert.ok(validateBindings({ schema: 2 }).includes('schema must be 1'));
  assert.ok(validateBindings({ project: 'shop' }).includes('schema must be 1'));
  assert.ok(validateBindings({ schema: 1, ledger: 'x' }).includes('unknown key ledger'));
  assert.ok(validateBindings({ schema: 1, gates: [{ name: 'test', mode: 'sometimes', cmd: 'x' }] }).includes('gates[0].mode must be always, full or paths'));
  assert.deepEqual(validateBindings([]), ['not a JSON object']);
});

test('validateBindings: a 51-line guard and a 1001-line file are problems; 151 lines is only a size warning (DEC-78)', () => {
  const sized = (n) => ({ schema: 1, bindings: { m: Object.fromEntries(Array.from({ length: n - 7 }, (_, i) => [`N${i}`, i])) } });
  const guarded = (n) => ({ schema: 1, guard: Object.fromEntries(Array.from({ length: n - 2 }, (_, i) => [`k${i}`, i])) });
  const lines = (obj) => JSON.stringify(obj, null, 2).split('\n').length;
  assert.equal(lines(sized(151)), 151);
  assert.equal(lines(guarded(51).guard), 51);
  assert.deepEqual(validateBindings(sized(151)), []);
  assert.match(sizeWarnings(sized(151))[0], /^151 lines, over the 150-line budget: /);
  assert.deepEqual(sizeWarnings(sized(150)), []);
  assert.deepEqual(validateBindings(sized(1001)), ['1001 lines, over the 1000-line cap']);
  assert.deepEqual(validateBindings(sized(1000)), []);
  assert.deepEqual(validateBindings(guarded(51)), ['guard is 51 lines, over the 50-line budget']);
  assert.deepEqual(validateBindings(guarded(50)), []);
  // the text counts when given: the same object printed on one line is within budget
  assert.deepEqual(sizeWarnings(sized(151), JSON.stringify(sized(151))), []);
  assert.deepEqual(validateBindings(sized(1001), JSON.stringify(sized(1001))), []);
});

test('validateBindings: idPattern "" (no id matching), gate names with _, and the three PHASE_OF shapes (DEC-79, DEC-80, DEC-82)', () => {
  assert.deepEqual(validateBindings({ schema: 1, idPattern: '' }), []);
  assert.deepEqual(validateBindings({ schema: 1, idPattern: 7 }), ['idPattern must be a string']);
  assert.deepEqual(validateBindings({ schema: 1, gates: [{ name: 'test_py', mode: 'always', cmd: 'pytest' }] }), []);
  assert.deepEqual(validateBindings({ schema: 1, gates: [{ name: 'Test', mode: 'always', cmd: 'x' }] }), ['gates[0].name must match [a-z][a-z0-9_-]*']);
  const due = (v) => ({ schema: 1, bindings: { 'harness-due-core': { PHASE_OF: v } } });
  for (const v of [null, { re: '^(P\\d+)-' }, { match: { re: '^T(\\d+)\\.\\d{2}$' }, phase: 'P-$1' }]) {
    assert.deepEqual(validateBindings(due(v)), [], JSON.stringify(v));
  }
  for (const v of ['^(P\\d+)-', { match: '^T', phase: 'P' }, { match: { re: '^T' }, phase: '' }, { match: { re: '^T' }, phase: 'P', extra: 1 }]) {
    assert.ok(validateBindings(due(v)).some((p) => p.startsWith('bindings.harness-due-core.PHASE_OF: ')), JSON.stringify(v));
  }
  // b() keeps a bound null or {match, phase} where the default is a RegExp, for this name only
  const re = /^(x)/;
  assert.equal(bindingFrom(due(null), 'harness-due-core', 'PHASE_OF', re), null);
  const form = bindingFrom(due({ match: { re: '^T(\\d+)' }, phase: 'P-$1' }), 'harness-due-core', 'PHASE_OF', re);
  assert.ok(form.match instanceof RegExp && form.phase === 'P-$1');
  assert.equal(bindingFrom({ schema: 1, bindings: { other: { PHASE_OF: null } } }, 'other', 'PHASE_OF', re), re, 'another module keeps the kind rule');
});

test("bindingFrom: b() over a given object, never the loaded file: aliases, module keys and revive apply; null is the fallback", () => {
  use({ schema: 1, paths: { critical: ['^work/'] }, budgets: { fullMin: 99 } });
  assert.deepEqual(b('review-gate-core', 'CRITICAL', []), [/^work\//], 'b() reads the loaded file');
  const base = { schema: 1, paths: { critical: ['^a/'] }, budgets: { fullMin: 20 } };
  assert.deepEqual(bindingFrom(base, 'review-gate-core', 'CRITICAL', []), [/^a\//]);
  assert.deepEqual(bindingFrom({ schema: 1 }, 'review-gate-core', 'CRITICAL', [/^d\//]), [/^d\//], 'the base binds none: the default, not the working file');
  assert.equal(bindingFrom(null, 'm', 'X', 7), 7);
  assert.equal(bindingFrom(base, 'run-gates', 'BUDGET_FULL_MIN', 15), 20);
  assert.equal(bindingFrom(base, 'run-gates', 'BUDGET_SCOPED_MIN', 3), 3);
  assert.equal(bindingFrom(base, 'other', 'BUDGET_FULL_MIN', 15), 15, 'a module-qualified alias reaches only its module');
});

const NOT_PATTERN = 'not a pattern: want {"re": "<regex>", "flags": "<letters>"}';
const UNTERMINATED = 'does not compile: Invalid regular expression: /(/: Unterminated group';
const GOOD_RULE = { name: 'no-make', re: '^make$', reason: 'run the scoped build' };

test('GUARD_LISTS: the two guard lists and their entry kinds, exactly', () => {
  assert.deepEqual(GUARD_LISTS, { 'edit-guard': { PROTECTED: 'pattern' }, 'command-guard': { EXTRA_RULES: 'rule' } });
});

test('bindingFrom (DEC-44): a guard list entry that does not revive stays as written; the rest revive; nothing throws', () => {
  const protectedData = { schema: 1, bindings: { 'edit-guard': { PROTECTED: [{ re: '(' }, { re: '^a/' }] } } };
  assert.deepEqual(bindingFrom(protectedData, 'edit-guard', 'PROTECTED', []), [{ re: '(' }, /^a\//]);
  const bad = { name: 'bad', re: { re: '(' }, reason: 'x' };
  const ruleData = { schema: 1, bindings: { 'command-guard': { EXTRA_RULES: [bad, GOOD_RULE] } } };
  assert.deepEqual(bindingFrom(ruleData, 'command-guard', 'EXTRA_RULES', []), [bad, GOOD_RULE]);
});

test('bindingFrom (DEC-45): any other binding whose pattern does not compile still throws where it is read; so does revive', () => {
  assert.throws(() => bindingFrom({ schema: 1, paths: { critical: ['('] } }, 'review-gate', 'CRITICAL', []), /Unterminated group/);
  assert.throws(() => revive({ re: '(' }), /Unterminated group/);
});

test('entryProblem pattern: a RegExp or a compiling {re, flags} is usable; each other entry has its why', () => {
  assert.equal(entryProblem('pattern', /^a/), null);
  assert.equal(entryProblem('pattern', { re: '^a', flags: 'i' }), null);
  assert.equal(entryProblem('pattern', '^x/'), NOT_PATTERN);
  assert.equal(entryProblem('pattern', { re: '^a', other: 1 }), NOT_PATTERN);
  assert.equal(entryProblem('pattern', { re: '(' }), UNTERMINATED);
});

test('entryProblem rule: a {name, re, reason, flags, owner} that compiles is usable; each other entry has its why', () => {
  assert.equal(entryProblem('rule', GOOD_RULE), null);
  assert.equal(entryProblem('rule', { ...GOOD_RULE, re: /^make$/, flags: 'i', owner: true }), null);
  assert.equal(entryProblem('rule', 'no-make'), 'not an object');
  assert.equal(entryProblem('rule', { re: '^make$', reason: 'r' }), 'no name');
  assert.equal(entryProblem('rule', { name: 'n', re: '', reason: 'r' }), 'no re');
  assert.equal(entryProblem('rule', { name: 'n', re: '^make$' }), 'no reason');
  assert.equal(entryProblem('rule', { ...GOOD_RULE, flags: 'zz' }), 'flags must be letters of dgimsuy');
  assert.equal(entryProblem('rule', { ...GOOD_RULE, owner: 'yes' }), 'owner must be true or false');
  assert.equal(entryProblem('rule', { ...GOOD_RULE, test: 'x' }), 'unknown key test');
  assert.equal(entryProblem('rule', { ...GOOD_RULE, re: '(' }), UNTERMINATED);
});

test('usableEntries: the usable entries compiled, each other one dropped with its index and why; never throws', () => {
  const p = usableEntries('edit-guard', 'PROTECTED', [{ re: '^gen/' }, '^x/', { re: '(' }]);
  assert.deepEqual(p.kept, [/^gen\//]);
  assert.deepEqual(p.dropped, [
    { module: 'edit-guard', name: 'PROTECTED', index: 1, why: NOT_PATTERN },
    { module: 'edit-guard', name: 'PROTECTED', index: 2, why: UNTERMINATED },
  ]);
  const r = usableEntries('command-guard', 'EXTRA_RULES', [GOOD_RULE, { name: 'n', re: 'x' }, { ...GOOD_RULE, flags: 'zz' }]);
  assert.deepEqual(r.kept, [{ name: 'no-make', re: /^make$/, reason: 'run the scoped build', owner: false }]);
  assert.deepEqual(r.dropped, [
    { module: 'command-guard', name: 'EXTRA_RULES', index: 1, why: 'no reason' },
    { module: 'command-guard', name: 'EXTRA_RULES', index: 2, why: 'flags must be letters of dgimsuy' },
  ]);
  assert.deepEqual(usableEntries('command-guard', 'EXTRA_RULES', {}), { kept: [], dropped: [] });
});

test('validateBindings (DEC-44): each unusable guard list entry, as written, is a problem; a guard list that is no list is one', () => {
  const obj = {
    schema: 1,
    bindings: {
      'edit-guard': { PROTECTED: [{ re: '^gen/' }, '^x/', { re: '(' }] },
      'command-guard': { EXTRA_RULES: [GOOD_RULE, { name: 'n', re: 'x' }, { ...GOOD_RULE, flags: 'zz' }] },
    },
  };
  assert.deepEqual(validateBindings(obj), [
    `bindings.edit-guard.PROTECTED[1]: ${NOT_PATTERN}; the guard drops it`,
    `bindings.edit-guard.PROTECTED[2]: ${UNTERMINATED}; the guard drops it`,
    'bindings.command-guard.EXTRA_RULES[1]: no reason; the guard drops it',
    'bindings.command-guard.EXTRA_RULES[2]: flags must be letters of dgimsuy; the guard drops it',
  ]);
  assert.deepEqual(validateBindings({ schema: 1, bindings: { 'command-guard': { EXTRA_RULES: {} } } }), ['bindings.command-guard.EXTRA_RULES must be a list']);
});

test('alias CRITICAL (DEC-51): a {re, flags} with g revives without it, so every critical path matches', () => {
  const data = { schema: 1, paths: { critical: [{ re: '^src/auth/', flags: 'g' }] } };
  const got = bindingFrom(data, 'review-gate-core', 'CRITICAL', []);
  assert.equal(got.length, 1);
  assert.equal(got[0].test('src/auth/a.ts'), true);
  assert.equal(got[0].test('src/auth/a.ts'), true, 'a second test() of the same path still matches');
  assert.ok(['src/auth/a.ts', 'src/auth/b.ts', 'src/auth/c.ts'].every((p) => got.some((re) => re.test(p))), 'every critical path matches');
  assert.equal(got[0].flags, '');
  const gi = bindingFrom({ schema: 1, paths: { critical: [{ re: '^src/auth/', flags: 'gi' }] } }, 'review-gate-core', 'CRITICAL', []);
  assert.equal(gi[0].flags, 'i');
});

test('usableEntries PROTECTED (DEC-51): a pattern entry with g or y is kept without them, revived or a RegExp', () => {
  const data = { schema: 1, bindings: { 'edit-guard': { PROTECTED: [{ re: '^gen/', flags: 'gy' }] } } };
  const { kept, dropped } = usableEntries('edit-guard', 'PROTECTED', bindingFrom(data, 'edit-guard', 'PROTECTED', []));
  assert.deepEqual(dropped, []);
  assert.equal(kept.length, 1);
  assert.equal(kept[0].test('gen/a.ts'), true);
  assert.equal(kept[0].test('gen/a.ts'), true, 'a second test() of the same path still matches');
  assert.ok(['gen/a.ts', 'gen/b.ts', 'gen/c.ts'].every((p) => kept.some((re) => re.test(p))), 'every protected path matches');
  assert.equal(kept[0].flags, '');
  const direct = usableEntries('edit-guard', 'PROTECTED', [/^gen\//g]).kept[0];
  assert.equal(direct.source, '^gen\\/');
  assert.equal(direct.flags, '');
});

test('usableEntries EXTRA_RULES (DEC-51): a rule regex drops g and y and keeps its other flags', () => {
  const data = { schema: 1, bindings: { 'command-guard': { EXTRA_RULES: [{ name: 'r', re: '^make', reason: 'x', flags: 'g' }] } } };
  const { kept, dropped } = usableEntries('command-guard', 'EXTRA_RULES', bindingFrom(data, 'command-guard', 'EXTRA_RULES', []));
  assert.deepEqual(dropped, []);
  assert.equal(kept[0].re.test('make all'), true);
  assert.equal(kept[0].re.test('make all'), true, 'a second test() of the same command still matches');
  assert.equal(kept[0].re.flags, '');
  const ruled = usableEntries('command-guard', 'EXTRA_RULES', [{ name: 'r', re: /^make/gi, reason: 'x' }]).kept[0];
  assert.equal(ruled.re.source, '^make');
  assert.equal(ruled.re.flags, 'i');
  const every = usableEntries('command-guard', 'EXTRA_RULES', [{ name: 'r', re: /^make/dgimsuy, reason: 'x' }]).kept[0];
  assert.equal(every.re.flags, 'dimsu', 'd, i, m, s and u stay');
});

test('bindingFrom (C3): a guard list bound as no list keeps the default with a kind line, never revived, never a throw', () => {
  const bad = { re: '(' };
  const fallback = [/x/];
  const protectedData = { schema: 1, bindings: { 'edit-guard': { PROTECTED: bad } } };
  assert.equal(bindingFrom(protectedData, 'edit-guard', 'PROTECTED', fallback), fallback);
  const ruleData = { schema: 1, bindings: { 'command-guard': { EXTRA_RULES: bad } } };
  assert.equal(bindingFrom(ruleData, 'command-guard', 'EXTRA_RULES', fallback), fallback);
  assert.deepEqual(bindingErrors(), [
    'bindings.edit-guard.PROTECTED (edit-guard:PROTECTED): expected array, got object; the default stands',
    'bindings.command-guard.EXTRA_RULES (command-guard:EXTRA_RULES): expected array, got object; the default stands',
  ]);
  assert.deepEqual(validateBindings({ schema: 1, bindings: { 'edit-guard': { PROTECTED: bad }, 'command-guard': { EXTRA_RULES: bad } } }), [
    'bindings.edit-guard.PROTECTED must be a list',
    'bindings.command-guard.EXTRA_RULES must be a list',
  ]);
});

test('bindingFrom (C3): any other binding whose {re, flags} does not compile keeps the default with one line; validateBindings fails it', () => {
  const fallback = [/x/];
  const own = { schema: 1, bindings: { 'review-gate': { CRITICAL: [{ re: '(' }] } } };
  assert.equal(bindingFrom(own, 'review-gate', 'CRITICAL', fallback), fallback);
  const aliased = { schema: 1, paths: { critical: [{ re: '(' }] } };
  assert.equal(bindingFrom(aliased, 'review-gate-core', 'CRITICAL', fallback), fallback);
  assert.deepEqual(bindingErrors(), [
    `bindings.review-gate.CRITICAL (review-gate:CRITICAL): ${UNTERMINATED}; the default stands`,
    `paths.critical (review-gate-core:CRITICAL): ${UNTERMINATED}; the default stands`,
  ]);
  assert.deepEqual(validateBindings(own), [`bindings.review-gate.CRITICAL: ${UNTERMINATED}`]);
  assert.deepEqual(validateBindings(aliased), ['paths: {"re":"("} does not compile']);
});

test('entryProblem rule (C5): cite is a known key; a string cite is kept, any other cite is dropped', () => {
  const cited = { ...GOOD_RULE, cite: 'transcript 2026-11-20' };
  assert.equal(entryProblem('rule', cited), null);
  const kept = usableEntries('command-guard', 'EXTRA_RULES', [cited]);
  assert.equal(kept.kept.length, 1);
  assert.deepEqual(kept.dropped, []);
  assert.equal(entryProblem('rule', { ...GOOD_RULE, cite: 7 }), 'cite is not a string');
  assert.deepEqual(usableEntries('command-guard', 'EXTRA_RULES', [{ ...GOOD_RULE, cite: 7 }]).dropped, [
    { module: 'command-guard', name: 'EXTRA_RULES', index: 0, why: 'cite is not a string' },
  ]);
  assert.deepEqual(validateBindings({ schema: 1, bindings: { 'command-guard': { EXTRA_RULES: [cited] } } }), []);
});

test('validateBindings (A6): a bound harness-guard SCOPE other than repo or checkout is one problem naming it', () => {
  assert.deepEqual(validateBindings({ schema: 1, bindings: { 'harness-guard': { SCOPE: 'chekout' } } }), [
    'bindings.harness-guard.SCOPE: "chekout" is not repo or checkout',
  ]);
  for (const scope of ['repo', 'checkout']) assert.deepEqual(validateBindings({ schema: 1, bindings: { 'harness-guard': { SCOPE: scope } } }), [], scope);
});

test('alias command-guard:MAINLINE (DEC-61, kind protect): the mainline field joins the default; an explicit binding decides alone', () => {
  const def = ['main', 'master'];
  const rows = [
    [{ schema: 1 }, ['main', 'master']],
    [{ schema: 1, mainline: 'main' }, ['main', 'master']],
    [{ schema: 1, mainline: 'develop' }, ['develop', 'main', 'master']],
    [{ schema: 1, mainline: ['develop', 'release'] }, ['develop', 'release', 'main', 'master']],
    [{ schema: 1, mainline: 'develop', bindings: { 'command-guard': { MAINLINE: ['main'] } } }, ['main']],
  ];
  for (const [data, want] of rows) assert.deepEqual(bindingFrom(data, 'command-guard', 'MAINLINE', def), want, JSON.stringify(data));
  assert.deepEqual(def, ['main', 'master'], 'the fallback is never changed');
  assert.deepEqual(bindingFrom({ schema: 1, mainline: 'develop' }, 'harness-guard', 'MAINLINE', ['main']), ['develop']);
  assert.deepEqual(bindingErrors(), []);
});

test('revive (DEC-51): g and y are dropped at any depth, and an entry with them is never a problem', () => {
  assert.equal(revive({ a: { b: [{ re: 'x', flags: 'gimsy' }] } }).a.b[0].flags, 'ims');
  assert.equal(entryProblem('rule', { name: 'r', re: 'x', reason: 'y', flags: 'gy' }), null);
  assert.equal(entryProblem('pattern', { re: 'x', flags: 'g' }), null);
  assert.deepEqual(validateBindings({
    schema: 1,
    paths: { critical: [{ re: '^src/auth/', flags: 'g' }] },
    bindings: {
      'edit-guard': { PROTECTED: [{ re: '^gen/', flags: 'gy' }] },
      'command-guard': { EXTRA_RULES: [{ name: 'r', re: 'x', reason: 'y', flags: 'gy' }] },
    },
  }), []);
});
