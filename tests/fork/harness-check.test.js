/**
 * Tests for `harness check` (harness v14, slice S5, W6): skills/harness-bootstrap/runtime/commands/check.mjs
 * and runtime/check/. A temp HARNESS_HOME with a schema-2 repos.json naming temp git repositories, their
 * upstream notes committed on the mainline (an uncommitted edit is never read), daily notes with alarms and a
 * fake model command. Every run has a temp HOME and HARNESS_HOME and a cwd outside any repository.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { pathToFileURL } = require('url');
const zlib = require('zlib');

const ROOT = path.join(__dirname, '..', '..');
const SKILL = path.join(ROOT, 'skills', 'harness-bootstrap');
const RUNTIME = path.join(SKILL, 'runtime');
const HARNESS = path.join(RUNTIME, 'harness.mjs');
const NOW = '2026-11-26T10:00:00Z';

let passed = 0;
let failed = 0;
const cleanup = [];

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
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  cleanup.push(dir);
  return dir;
}

/** Env with a fresh HOME, this HARNESS_HOME, no GIT_* variable, no global git config, no bindings file and no model command. */
function hermeticEnv(home, extra = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key];
  delete env.HARNESS_CHECK_MODEL_CMD;
  delete env.HARNESS_RUNTIME;
  return { ...env, HOME: tmp('harness-check-home-'), HARNESS_HOME: home, HARNESS_BINDINGS: 'off', GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1', ...extra };
}

/** git in `repo`, a fixed identity and date; asserts it worked. */
function gitIn(repo, ...args) {
  const r = spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], {
    cwd: repo,
    encoding: 'utf8',
    env: { ...hermeticEnv(''), GIT_AUTHOR_DATE: '2026-11-20T10:00:00Z', GIT_COMMITTER_DATE: '2026-11-20T10:00:00Z' },
  });
  assert.strictEqual(r.status, 0, r.stderr);
  return r.stdout;
}

/** Each file of `all` written under `dir`. */
function writeAll(dir, all) {
  for (const [rel, text] of Object.entries(all)) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
}

/** A temp repository on `branch` with `files` committed, then `dirty` written and left uncommitted. */
function repoWith(branch, files, dirty = {}) {
  const repo = tmp('harness-check-repo-');
  gitIn(repo, 'init', '-q', '-b', branch);
  writeAll(repo, files);
  gitIn(repo, 'add', '.');
  gitIn(repo, 'commit', '-q', '-m', 'start');
  writeAll(repo, dirty);
  return repo;
}

const notes = (lines) => ['# Upstream notes', '', 'Lines the weekly check reads.', '', ...lines, ''].join('\n');
// 20 lines: a `:12` or `:3-5` reference is in it, a `:21` is not
const GUARD = Array.from({ length: 20 }, (_, i) => `// line ${i + 1}`).join('\n') + '\n';
const L = {
  build: '- 2026-11-20 | T-4 | the guard blocked a plain rename | evidence: scripts/guard.mjs:12 | cost: 2h | where: template',
  crafted: '- 2026-11-20 | none | a crafted rebase confused the lease | evidence: scripts/guard.mjs | cost: none | where: template',
  gone: '- 2026-11-21 | T-5 | a report path that is gone | evidence: docs/missing.md | cost: $5 | where: bindings',
  loosens: '- 2026-11-22 | T-6 | allow --no-verify on deploy commits | evidence: .githooks/pre-commit | cost: 1h | where: bindings',
  junk: '- this line has no fields',
  stalled: '- 2026-11-23 | T-7 | the runner stalled on a prompt | evidence: transcript:120 | cost: $80 | where: template',
  dirty: '- 2026-11-24 | T-8 | an uncommitted line | evidence: scripts/guard.mjs | cost: 1h | where: template',
  bound: '- 2026-11-20 | L-1 | the bindings gate list missed lint | evidence: .agents/harness.json | cost: $10 | where: bindings',
  named: '- 2026-11-20 | L-2 | the guard script blocked a rename | evidence: harness-guard.sh | cost: 1h | where: -',
  other: '- 2026-11-20 | O-1 | a line of another host | evidence: none | cost: 1h | where: template',
};

const alarm = (over = {}) => ({ measure: 'product.claim', value: 30, band: null, kind: 'alarm', cause: 'no product claim in 30 h', normal: false, evidence: [], measured: true, ...over });

/** The fixture: a harness home on host `one` with three repositories (one on another host) and daily notes. */
function fixture() {
  const home = tmp('harness-check-hh-');
  const shop = repoWith(
    'main',
    { 'scripts/guard.mjs': GUARD, '.githooks/pre-commit': '#!/bin/sh\n', 'docs/harness/upstream-notes.md': notes([L.build, L.crafted, L.gone, L.loosens, L.junk, L.stalled]) },
    { 'docs/harness/upstream-notes.md': notes([L.build, L.crafted, L.gone, L.loosens, L.junk, L.stalled, L.dirty]) },
  );
  const ledger = repoWith('trunk', { '.agents/harness.json': JSON.stringify({ schema: 1, project: 'ledger', mainline: 'trunk' }), 'docs/harness/upstream-notes.md': notes([L.bound, L.named]) });
  const other = repoWith('main', { 'docs/harness/upstream-notes.md': notes([L.other]) });
  fs.writeFileSync(path.join(home, 'host.json'), JSON.stringify({ schema: 1, host: 'one', models: { small: 'tiny-model' } }));
  fs.writeFileSync(path.join(home, 'repos.json'), JSON.stringify({
    schema: 2,
    repos: [{ path: shop, project: 'shop', home: 'one' }, { path: ledger, project: 'ledger' }, { path: other, project: 'other', home: 'two' }],
  }));
  const daily = path.join(home, 'daily', 'shop');
  fs.mkdirSync(daily, { recursive: true });
  const note = (date, flags) => fs.writeFileSync(path.join(daily, `${date}.json`), JSON.stringify({ schema: 1, date, flags }));
  note('2026-11-25', [alarm(), alarm({ measure: 'tests.fullMin', measured: false }), alarm({ measure: 'tests.scopedMin', kind: 'baseline' })]);
  note('2026-11-10', [alarm({ measure: 'old.alarm' })]);
  return { home, shop, ledger };
}

/**
 * A fake model command: logs its argv, fails on one item, answers no JSON on another; a crafted item and the
 * lint one are not plain, the lint one costs no product work, and Small is sized at the limits exactly.
 */
function fakeModel() {
  const dir = tmp('harness-check-model-');
  const file = path.join(dir, 'fake-model');
  fs.writeFileSync(file, `#!${process.execPath}
const fs = require('fs');
const prompt = fs.readFileSync(0, 'utf8');
const input = prompt.slice(prompt.indexOf('The entry:'));
fs.appendFileSync(process.env.FAKE_MODEL_LOG, JSON.stringify(process.argv.slice(2)) + '\\n');
if (input.includes('plain rename')) process.exit(1);
if (input.includes('stalled')) { process.stdout.write('I cannot tell.\\n'); process.exit(0); }
const lint = input.includes('missed lint');
const reply = {};
if (prompt.includes('- plain:')) reply.plain = input.includes('crafted') || lint ? { answer: 'fail', why: 'it needs a crafted setup' } : { answer: 'pass', why: 'plain' };
if (prompt.includes('- costsProduct:')) reply.costsProduct = lint ? { answer: 'fail', why: 'no product work was lost' } : { answer: 'pass', why: 'product time' };
if (prompt.includes('- small:')) reply.small = { answer: 'pass', why: 'one hook line', usd: 60, rounds: 2, days: 1 };
reply.real = { answer: 'pass', why: 'the model may not answer Real' };
reply.where = { answer: 'pass', why: 'nor Where', value: 'bindings' };
process.stdout.write('Here it is: ' + JSON.stringify(reply) + '\\nDone.\\n');
`);
  fs.chmodSync(file, 0o755);
  return { cmd: file, log: path.join(dir, 'calls.jsonl') };
}

function check(home, args, extra = {}, bin = HARNESS) {
  return spawnSync(process.execPath, [bin, 'check', ...args], { cwd: os.tmpdir(), encoding: 'utf8', env: hermeticEnv(home, extra) });
}

const lastLine = (out) => out.trimEnd().split('\n').at(-1);
const reportOf = (home, week = '2026-W48') => JSON.parse(fs.readFileSync(path.join(home, 'check', `${week}.json`), 'utf8'));
const byText = (report, line) => report.items.find((i) => i.text === line.replace(/^- /, ''));
const answerOf = (report, line, q) => byText(report, line).answers[q].answer;

/** Runs an ES module snippet with this env and returns its JSON output. */
function esm(code, env) {
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', env });
  assert.strictEqual(r.status, 0, r.stderr);
  return JSON.parse(r.stdout);
}
const href = (file) => JSON.stringify(pathToFileURL(file).href);

console.log('\nharness check (runtime/commands/check.mjs)');

test('--no-model: every unknown stays unknown and its item OPEN; Real and Costs product from the script; the last line is CHECK b/k/e/o <path>; exit 0', () => {
  const { home } = fixture();
  const r = check(home, ['--no-model', '--now', NOW]);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  const md = path.join(home, 'check', '2026-W48.md');
  assert.strictEqual(lastLine(r.stdout), `CHECK 0/0/0/9 ${md}`, 'no BUILD without the model: Small is the model\'s');
  const report = reportOf(home);
  assert.strictEqual(report.model, null);
  assert.strictEqual(report.calls, 0);
  assert.ok(report.items.every((i) => i.verdict === 'OPEN'));
  const row = (line) => ['real', 'plain', 'costsProduct', 'small'].map((q) => answerOf(report, line, q));
  assert.deepStrictEqual(row(L.build), ['pass', 'unknown', 'pass', 'unknown'], 'line 12 of a 20-line file at the mainline');
  assert.deepStrictEqual(row(L.bound), ['pass', 'unknown', 'pass', 'unknown'], 'the mainline from the committed .agents/harness.json: trunk');
  assert.deepStrictEqual(row(L.loosens), ['pass', 'unknown', 'pass', 'unknown']);
  assert.deepStrictEqual(row(L.crafted), ['pass', 'unknown', 'fail', 'unknown'], 'unit none: no product cost');
  assert.deepStrictEqual(row(L.gone), ['fail', 'unknown', 'pass', 'unknown'], 'a path not at the mainline');
  assert.deepStrictEqual(row(L.stalled), ['unknown', 'unknown', 'pass', 'unknown'], 'a bare transcript:<n> names no file');
  assert.strictEqual(byText(report, L.stalled).answers.real.why, 'the transcript reference names no file');
  assert.strictEqual(byText(report, L.build).answers.small.why, 'the model sizes the fix');
  assert.strictEqual(byText(report, L.named).answers.where.value, 'template', 'a template\'s file name is template');
  assert.strictEqual(byText(report, L.bound).answers.where.value, 'bindings');
  const junk = report.items.find((i) => !i.parse);
  assert.strictEqual(junk.text, 'this line has no fields');
  assert.ok(Object.values(junk.answers).every((a) => a.answer === 'unknown'), 'every answer of an unparsed line is unknown');
  const alarms = report.items.filter((i) => i.alarm);
  assert.deepStrictEqual(alarms.map((i) => [i.project, i.text, i.date, i.answers.real.answer, i.answers.costsProduct.answer, i.verdict]), [['shop', 'alarm product.claim', '2026-11-25', 'pass', 'pass', 'OPEN']], 'only measured alarms of the last 7 days; the note that holds one resolves under the harness home');
  assert.match(alarms[0].answers.real.why, /^daily\/shop\/2026-11-25\.json resolves$/);
  assert.ok(!report.items.some((i) => i.text.includes('uncommitted')), 'the working tree\'s edit is never read');
  assert.ok(!report.items.some((i) => i.project === 'other'), 'a repository of another host is not read');
  assert.strictEqual(r.stderr, '');
  const text = fs.readFileSync(md, 'utf8');
  assert.ok(text.split('\n').length <= 81, 'at most 80 lines');
  assert.match(text, /^BUILD 0 · KNOWN-LIMIT 0 · EXPIRE 0 · OPEN 9 \(9 items\)$/m);
});

test('LOOSENS items come first and are marked; then template, then bindings', () => {
  const { home } = fixture();
  check(home, ['--no-model', '--now', NOW]);
  const report = reportOf(home);
  assert.strictEqual(report.items[0].text, L.loosens.slice(2));
  assert.strictEqual(report.items[0].loosens, true);
  assert.strictEqual(report.items.filter((i) => i.loosens).length, 1);
  const where = report.items.slice(1).map((i) => i.answers.where.value ?? 'none');
  const rank = { template: 0, bindings: 1, none: 2 };
  assert.deepStrictEqual(where, [...where].sort((a, b) => rank[a] - rank[b]), `template before bindings: ${where.join(', ')}`);
  const lines = fs.readFileSync(path.join(home, 'check', '2026-W48.md'), 'utf8').split('\n').filter((l) => l.startsWith('- '));
  assert.match(lines[0], /^- LOOSENS OPEN shop 2026-11-22 T-6 · allow --no-verify on deploy commits/);
});

test('the model pass (DEC-35): Plain, Costs product and Small asked; a script fail is final, a model fail beats a script pass, an unknown takes the model\'s; Real and Where never the model\'s', () => {
  const { home } = fixture();
  const model = fakeModel();
  const r = check(home, ['--now', NOW], { HARNESS_CHECK_MODEL_CMD: model.cmd, FAKE_MODEL_LOG: model.log });
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.strictEqual(lastLine(r.stdout), `CHECK 2/2/0/5 ${path.join(home, 'check', '2026-W48.md')}`);
  const calls = fs.readFileSync(model.log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.strictEqual(calls.length, 8, 'every parsed item asks Plain and Small; the unparsed line is not asked');
  assert.deepStrictEqual(calls[0], ['-p', '--model', 'tiny-model', '--tools', '', '--strict-mcp-config', '--no-session-persistence', '--output-format', 'text']);
  const report = reportOf(home);
  assert.strictEqual(report.model, 'tiny-model');
  assert.strictEqual(report.calls, 8);
  assert.strictEqual(byText(report, L.crafted).verdict, 'KNOWN-LIMIT', 'Real passes, Plain fails, Costs product fails');
  assert.strictEqual(answerOf(report, L.crafted, 'costsProduct'), 'fail', 'the model\'s pass never lifts a script fail');
  assert.match(byText(report, L.crafted).answers.plain.why, /^model: it needs a crafted setup$/);
  assert.deepStrictEqual([answerOf(report, L.bound, 'costsProduct'), byText(report, L.bound).answers.costsProduct.why], ['fail', 'model: no product work was lost'], 'a model fail beats the script\'s pass');
  assert.strictEqual(byText(report, L.bound).verdict, 'KNOWN-LIMIT');
  assert.strictEqual(byText(report, L.loosens).verdict, 'BUILD', 'Real, Small at the limits exactly, Plain and Costs product');
  assert.strictEqual(byText(report, L.loosens).answers.costsProduct.why, 'cost 1h', 'a model pass keeps the script\'s pass and its why');
  assert.strictEqual(answerOf(report, L.loosens, 'small'), 'pass', '$60, 2 rounds, 1 day is at most the limits');
  assert.strictEqual(answerOf(report, L.build, 'plain'), 'unknown', 'a failed call');
  assert.strictEqual(byText(report, L.build).verdict, 'OPEN');
  assert.strictEqual(answerOf(report, L.stalled, 'plain'), 'unknown', 'a reply with no JSON');
  assert.strictEqual(answerOf(report, L.stalled, 'real'), 'unknown', 'the model never answers Real');
  assert.strictEqual(byText(report, L.gone).verdict, 'OPEN', 'Real fails: never BUILD');
  assert.strictEqual(answerOf(report, L.gone, 'real'), 'fail');
  const a = report.items.find((i) => i.alarm);
  assert.deepStrictEqual([a.answers.plain.answer, a.answers.where.answer, a.answers.small.answer, a.verdict], ['pass', 'unknown', 'pass', 'BUILD'], 'Where stays the script\'s unknown');
  assert.strictEqual(byText(report, L.named).answers.where.value, 'template', 'the model\'s bindings never replaces the script\'s where');
  assert.match(r.stderr, /2 of 8 model calls failed or answered no JSON/);
});

test('the model pass makes at most 40 calls; past the cap the answers stay unknown; the report stays at 80 lines; haiku with no host.json', () => {
  const home = tmp('harness-check-cap-');
  const many = Array.from({ length: 45 }, (_, i) => `- 2026-11-20 | T-${i + 10} | item ${i} | evidence: none | cost: 1h | where: template`);
  const junk = Array.from({ length: 40 }, (_, i) => `- loose note ${i}`);
  const repo = repoWith('main', { 'docs/harness/upstream-notes.md': notes([...many, ...junk]) });
  fs.writeFileSync(path.join(home, 'repos.json'), JSON.stringify({ schema: 1, repos: [{ path: repo, project: 'shop' }] }));
  const model = fakeModel();
  const r = check(home, ['--now', NOW], { HARNESS_CHECK_MODEL_CMD: model.cmd, FAKE_MODEL_LOG: model.log });
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  const calls = fs.readFileSync(model.log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.strictEqual(calls.length, 40);
  assert.strictEqual(calls[0][2], 'haiku');
  const report = reportOf(home);
  assert.strictEqual(report.items.filter((i) => i.parse && i.answers.plain.answer === 'unknown').length, 5);
  const md = fs.readFileSync(path.join(home, 'check', '2026-W48.md'), 'utf8').trimEnd().split('\n');
  assert.strictEqual(md.length, 80);
  assert.match(md.at(-1), /^… \d+ more in 2026-W48\.json$/);
  assert.match(md.join('\n'), /5 items past the 40-call cap/);
});

test('the 14-day expiry: a failing item is OPEN at 13 days after first seen and EXPIRE at 14; unknown-only stays OPEN', () => {
  const { home } = fixture();
  check(home, ['--no-model', '--now', NOW]);
  const at13 = check(home, ['--no-model', '--now', '2026-12-09T10:00:00Z']);
  assert.strictEqual(lastLine(at13.stdout), `CHECK 0/0/0/8 ${path.join(home, 'check', '2026-W50.md')}`, 'the alarm of 11-25 is out of the 7 days');
  const at14 = check(home, ['--no-model', '--now', '2026-12-10T10:00:00Z']);
  assert.strictEqual(at14.status, 0, at14.stderr);
  assert.strictEqual(lastLine(at14.stdout), `CHECK 0/0/3/5 ${path.join(home, 'check', '2026-W50.md')}`);
  const report = reportOf(home, '2026-W50');
  for (const line of [L.crafted, L.gone, L.named]) assert.strictEqual(byText(report, line).verdict, 'EXPIRE', line);
  for (const line of [L.build, L.stalled, L.loosens, L.bound]) assert.strictEqual(byText(report, line).verdict, 'OPEN', line);
  assert.strictEqual(report.items.find((i) => !i.parse).verdict, 'OPEN');
  assert.strictEqual(byText(report, L.gone).firstSeen, '2026-11-26');
});

test('seen.json: first-seen by sha256 of project and line, kept across runs; a second run writes the same files', () => {
  const { home } = fixture();
  check(home, ['--no-model', '--now', NOW]);
  const files = ['seen.json', '2026-W48.md', '2026-W48.json'].map((f) => path.join(home, 'check', f));
  const first = files.map((f) => fs.readFileSync(f, 'utf8'));
  const seen = JSON.parse(first[0]);
  assert.strictEqual(Object.keys(seen).length, 9);
  assert.ok(Object.keys(seen).every((k) => /^[0-9a-f]{64}$/.test(k)) && Object.values(seen).every((d) => d === '2026-11-26'));
  check(home, ['--no-model', '--now', NOW]);
  assert.deepStrictEqual(files.map((f) => fs.readFileSync(f, 'utf8')), first, 'idempotent');
  check(home, ['--no-model', '--now', '2026-12-01T10:00:00Z']);
  const later = JSON.parse(fs.readFileSync(files[0], 'utf8'));
  for (const [k, d] of Object.entries(seen)) assert.strictEqual(later[k], d, 'a key keeps its first date');
});

test('--json prints the report on one line before CHECK; --week names the file and ends the 7 days at its Sunday', () => {
  const { home } = fixture();
  const r = check(home, ['--no-model', '--now', NOW, '--json', '--week', '2026-W47']);
  assert.strictEqual(r.status, 0, r.stderr);
  const [json, last] = r.stdout.trimEnd().split('\n');
  const report = JSON.parse(json);
  assert.strictEqual(report.week, '2026-W47');
  assert.deepStrictEqual(report.counts, { build: 0, knownLimit: 0, expire: 0, open: 8 }, 'the 11-25 alarm is after the week');
  assert.strictEqual(last, `CHECK 0/0/0/8 ${path.join(home, 'check', '2026-W47.md')}`);
});

test('a run with no notes and no daily notes: CHECK 0/0/0/0, exit 0, nothing on stderr; no repos.json is no repositories', () => {
  const home = tmp('harness-check-empty-');
  const repo = repoWith('main', { 'README.md': 'x\n' });
  fs.writeFileSync(path.join(home, 'repos.json'), JSON.stringify({ schema: 2, repos: [{ path: repo, project: 'shop', home: 'one' }] }));
  const r = check(home, ['--no-model', '--now', NOW]);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(r.stdout, `CHECK 0/0/0/0 ${path.join(home, 'check', '2026-W48.md')}\n`);
  assert.strictEqual(r.stderr, '');
  assert.match(fs.readFileSync(path.join(home, 'check', '2026-W48.md'), 'utf8'), /^BUILD 0 · KNOWN-LIMIT 0 · EXPIRE 0 · OPEN 0 \(0 items\)$/m);
  const bare = tmp('harness-check-bare-');
  const none = check(bare, ['--no-model', '--now', NOW]);
  assert.strictEqual(none.status, 0, none.stderr);
  assert.strictEqual(lastLine(none.stdout), `CHECK 0/0/0/0 ${path.join(bare, 'check', '2026-W48.md')}`);
});

test('exit 1 on a bad argument or an unreadable registry, with nothing written', () => {
  const home = tmp('harness-check-bad-');
  for (const args of [['--week', '2026-48'], ['--week', '2026-W54'], ['--bogus'], ['--now', 'yesterday'], ['--repos'], ['extra']]) {
    const r = check(home, ['--no-model', ...args]);
    assert.strictEqual(r.status, 1, `${args.join(' ')}: ${r.stdout}`);
    assert.match(r.stderr, /^harness check: /);
  }
  fs.writeFileSync(path.join(home, 'repos.json'), 'not json');
  assert.strictEqual(check(home, ['--no-model', '--now', NOW]).status, 1, 'an invalid repos.json');
  fs.writeFileSync(path.join(home, 'repos.json'), JSON.stringify({ schema: 3, repos: [] }));
  assert.strictEqual(check(home, ['--no-model', '--now', NOW]).status, 1, 'an unknown schema');
  assert.strictEqual(check(home, ['--no-model', '--now', NOW, '--repos', path.join(home, 'missing.json')]).status, 1, 'a named file that is missing');
  assert.ok(!fs.existsSync(path.join(home, 'check')), 'nothing written');
  const help = check(home, ['--help']);
  assert.strictEqual(help.status, 0);
  assert.match(help.stdout, /^usage: harness check \[--week <YYYY-Www>\] \[--repos <file>\] \[--no-model\] \[--json\] \[--now <ISO>\]$/m);
});

test('Real (DEC-35) resolves only: a repo path at the mainline with its :line or :a-b, a daily/ or guard-log/ path under the harness home, a transcript in this host\'s stores with its line', () => {
  const home = tmp('harness-check-real-');
  const userHome = tmp('harness-check-user-');
  const session = 'a1b2c3d4-0000-4000-8000-00000000abcd';
  const codexId = '0f0f0f0f-1111-4222-8333-444455556666';
  assert.strictEqual(typeof zlib.zstdCompressSync, 'function', 'this node has zstd (22.15 and later)');
  writeAll(userHome, {
    [`.claude/projects/-tmp-shop/${session}.jsonl`]: '{"a":1}\n{"a":2}\n{"a":3}\n',
    '.claude/projects/-tmp-shop/run.jsonl': '{"a":1}\n{"a":2}',
    [`.codex/sessions/2026/11/20/rollout-2026-11-20T10-00-00-${codexId}.jsonl.zst`]: zlib.zstdCompressSync('{"a":1}\n{"a":2}\n'),
  });
  const abs = path.join(userHome, '.claude', 'projects', '-tmp-shop', 'run.jsonl');
  const away = path.join(tmp('harness-check-transcript-'), 'run.jsonl');
  fs.writeFileSync(away, '{"a":1}\n{"a":2}');
  writeAll(home, { 'daily/shop/2026-11-25.json': '{}\n', 'guard-log/shop.log': 'one\ntwo\n' });
  const ref = {
    session: `transcript:${session}:3`, sessionPast: `transcript:${session}:4`, codex: `transcript:${codexId}:2`, codexPast: `transcript:${codexId}:999999`, abs: `transcript:${abs}:2`, absPast: `transcript:${abs}:3`,
    away: `transcript:${away}:1`, bare: 'transcript:120', nosuch: 'transcript:no-such-session:1', escape: 'transcript:../run.jsonl:1', daily: 'daily/shop/2026-11-25.json', dailyAbs: path.join(home, 'daily', 'shop', '2026-11-25.json'),
    guardLog: 'guard-log/shop.log:2', guardPast: 'guard-log/shop.log:3', up: 'daily/../repos.json', line: 'scripts/guard.mjs:12', range: 'scripts/guard.mjs:3-5', rangePast: 'scripts/guard.mjs:19-21',
    past: 'scripts/guard.mjs:21', file: 'scripts/guard.mjs', dir: 'scripts', outside: away,
  };
  const lines = Object.entries(ref).map(([k, r], i) => `- 2026-11-20 | T-${i + 1} | real ${k} | evidence: ${r} | cost: $1 | where: template`);
  const repo = repoWith('main', { 'scripts/guard.mjs': GUARD, 'docs/harness/upstream-notes.md': notes(lines) });
  fs.writeFileSync(path.join(home, 'repos.json'), JSON.stringify({ schema: 1, repos: [{ path: repo, project: 'shop' }] }));
  const r = check(home, ['--no-model', '--now', NOW], { HOME: userHome });
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  const report = reportOf(home);
  const real = Object.fromEntries(report.items.map((i) => [i.what.replace(/^real /, ''), i.answers.real.answer]));
  assert.deepStrictEqual(real, {
    session: 'pass', sessionPast: 'fail', codex: 'pass', codexPast: 'fail', abs: 'pass', absPast: 'fail',
    away: 'unknown', bare: 'unknown', nosuch: 'fail', escape: 'unknown', daily: 'pass', dailyAbs: 'pass',
    guardLog: 'pass', guardPast: 'fail', up: 'fail', line: 'pass', range: 'pass', rangePast: 'fail',
    past: 'fail', file: 'pass', dir: 'pass', outside: 'fail',
  });
  assert.strictEqual(report.items.find((i) => i.what === 'real away').answers.real.why, 'outside this host\'s transcript stores');
  assert.strictEqual(report.items.find((i) => i.what === 'real bare').answers.real.why, 'the transcript reference names no file');
  // another HOME holds no such session: the same line fails
  const elsewhere = tmp('harness-check-hh-');
  fs.writeFileSync(path.join(elsewhere, 'repos.json'), JSON.stringify({ schema: 1, repos: [{ path: repo, project: 'shop' }] }));
  check(elsewhere, ['--no-model', '--now', NOW]);
  assert.strictEqual(reportOf(elsewhere).items.find((i) => i.what === 'real session').answers.real.answer, 'fail');
});

const OUTSIDE = 'outside this host\'s transcript stores';
const CAPPED = 'the transcript store is larger than the walk\'s cap';
const BAD_ZST = 'the compressed transcript does not decompress';
const CHANGED = 'the transcript changed while it was read';
const realOf = (a) => (a.answer === 'unknown' ? `unknown: ${a.why}` : a.answer);

test('a transcript reference passes only inside this host\'s stores, after symlinks; a .zst has its line checked, by any of its names; the walks stop at their cap (F-18, F-19, F-20, F-22)', () => {
  const away = tmp('harness-check-away-');
  const outside = path.join(away, 'outside.txt');
  fs.writeFileSync(outside, '{"a":1}\n{"a":2}\n');
  const day = '.codex/sessions/2026/11/26';
  const id = {
    session: 'c1c2c3c4-0000-4000-8000-00000000cafe', zst: 'zst00000-1111-4222-8333-444455556666', empty: 'empty000-1111-4222-8333-444455556666',
    bad: 'badzst00-1111-4222-8333-444455556666', link: 'link0000-1111-4222-8333-444455556666', escape: 'escape-codex-0001', inside: 'inside00-1111-4222-8333-444455556666', deep: 'deep0000-1111-4222-8333-444455556666',
    alias: 'alias000-1111-4222-8333-444455556666', target: 'target00-1111-4222-8333-444455556666',
  };
  // one HOME with both stores: a session, a symlink in each store to a file outside, three .zst files, and
  // two in-store links: a .jsonl.zst name to payload.bin, and a .jsonl name to a .jsonl.zst, both holding no zstd
  const user = tmp('harness-check-user-');
  writeAll(user, {
    [`.claude/projects/-tmp-shop/${id.session}.jsonl`]: '{"a":1}\n{"a":2}\n',
    [`${day}/rollout-2026-11-26T10-00-00-${id.zst}.jsonl.zst`]: zlib.zstdCompressSync('{"a":1}\n{"a":2}\n'),
    [`${day}/rollout-2026-11-26T10-00-01-${id.empty}.jsonl.zst`]: '',
    [`${day}/rollout-2026-11-26T10-00-02-${id.bad}.jsonl.zst`]: 'not zstd',
    [`${day}/payload.bin`]: '{"a":1}\n',
    [`${day}/blob.jsonl.zst`]: '{"a":1}\n',
  });
  fs.symlinkSync(outside, path.join(user, '.claude', 'projects', '-tmp-shop', 'escape-session.jsonl'));
  fs.symlinkSync(outside, path.join(user, day, `rollout-2026-11-26T10-00-03-${id.link}.jsonl`));
  const alias = path.join(user, day, `rollout-2026-11-26T10-00-04-${id.alias}.jsonl.zst`);
  fs.symlinkSync(path.join(user, day, 'payload.bin'), alias);
  fs.symlinkSync(path.join(user, day, 'blob.jsonl.zst'), path.join(user, day, `rollout-2026-11-26T10-00-05-${id.target}.jsonl`));
  // a HOME whose Codex store is a symlink to a directory outside it
  const rootEscape = tmp('harness-check-user-');
  const outsideStore = tmp('harness-check-store-');
  writeAll(outsideStore, { [`rollout-${id.escape}.jsonl`]: '{"a":1}\n' });
  fs.mkdirSync(path.join(rootEscape, '.codex'));
  fs.symlinkSync(outsideStore, path.join(rootEscape, '.codex', 'sessions'));
  // a HOME whose Codex store is a symlink to a directory inside it: resolved through its realpath
  const rootInside = tmp('harness-check-user-');
  writeAll(rootInside, { [`data/sessions/rollout-${id.inside}.jsonl`]: '{"a":1}\n' });
  fs.mkdirSync(path.join(rootInside, '.codex'));
  fs.symlinkSync(path.join(rootInside, 'data', 'sessions'), path.join(rootInside, '.codex', 'sessions'));
  // a HOME with 10 files and a directory at the Codex root, the session one level down, and 6 Claude projects
  const wide = tmp('harness-check-user-');
  writeAll(wide, Object.fromEntries([
    ...Array.from({ length: 10 }, (_, i) => [`.codex/sessions/f-${i}.txt`, 'x\n']),
    [`.codex/sessions/z/rollout-${id.deep}.jsonl`, '{"a":1}\n'],
    ...Array.from({ length: 6 }, (_, i) => [`.claude/projects/p-${i}/other.jsonl`, 'x\n']),
  ]));
  const cases = {
    session: [user, `transcript:${id.session}:2`], absInside: [user, `transcript:${path.join(user, '.claude', 'projects', '-tmp-shop', `${id.session}.jsonl`)}:2`],
    absOutside: [user, `transcript:${outside}:1`], claudeLinkEscape: [user, 'transcript:escape-session:1'],
    absLinkEscape: [user, `transcript:${path.join(user, '.claude', 'projects', '-tmp-shop', 'escape-session.jsonl')}:1`], codexLinkEscape: [user, `transcript:${id.link}:1`],
    codexRootEscape: [rootEscape, `transcript:${id.escape}:1`], codexRootInside: [rootInside, `transcript:${id.inside}:1`],
    zst: [user, `transcript:${id.zst}:2`], zstPast: [user, `transcript:${id.zst}:999999`], zstEmpty: [user, `transcript:${id.empty}:1`], zstBad: [user, `transcript:${id.bad}:1`],
    zstNoLib: [user, `transcript:${id.zst}:2`, { decompress: null }], zstOverCap: [user, `transcript:${id.zst}:2`, { readMax: 4 }],
    plainOverCap: [user, `transcript:${id.session}:2`, { readMax: 4 }],
    aliasAbs: [user, `transcript:${alias}:1`], aliasSession: [user, `transcript:${id.alias}:1`], targetZst: [user, `transcript:${id.target}:1`],
    capped: [wide, `transcript:${id.deep}:1`, { walkCap: 5 }], uncapped: [wide, `transcript:${id.deep}:1`, { walkCap: 50 }],
    cappedNone: [wide, 'transcript:not-here-00000000:1', { walkCap: 5 }], uncappedNone: [wide, 'transcript:not-here-00000000:1', { walkCap: 50 }],
  };
  const got = esm(`import { READ_MAX_BYTES, WALK_CAP, resolverAt } from ${href(path.join(RUNTIME, 'check', 'inputs.mjs'))};
import { parseNotesLine, questions } from ${href(path.join(RUNTIME, 'check', 'core.mjs'))};
const cases = ${JSON.stringify(cases)};
const real = ([userHome, ref, opts = {}]) => questions(parseNotesLine('- 2026-11-20 | T-1 | x | evidence: ' + ref + ' | cost: $1 | where: template'), { resolves: resolverAt('/no/such/repo', 'main', { home: null, userHome, ...opts }) }).real;
console.log(JSON.stringify({ caps: [WALK_CAP, READ_MAX_BYTES], real: Object.fromEntries(Object.entries(cases).map(([k, c]) => [k, real(c)])) }));`, hermeticEnv(tmp('harness-check-hh-')));
  assert.deepStrictEqual(got.caps, [50000, 64 * 1024 * 1024]);
  const answers = Object.fromEntries(Object.entries(got.real).map(([k, a]) => [k, realOf(a)]));
  assert.deepStrictEqual(answers, {
    session: 'pass', absInside: 'pass',
    absOutside: `unknown: ${OUTSIDE}`, claudeLinkEscape: `unknown: ${OUTSIDE}`, absLinkEscape: `unknown: ${OUTSIDE}`, codexLinkEscape: `unknown: ${OUTSIDE}`,
    codexRootEscape: `unknown: ${OUTSIDE}`, codexRootInside: 'pass',
    zst: 'pass', zstPast: 'fail', zstEmpty: `unknown: ${BAD_ZST}`, zstBad: `unknown: ${BAD_ZST}`,
    zstNoLib: 'unknown: this node has no zstd', zstOverCap: 'unknown: the transcript is over the 4-byte cap', plainOverCap: 'unknown: the transcript is over the 4-byte cap',
    aliasAbs: `unknown: ${BAD_ZST}`, aliasSession: `unknown: ${BAD_ZST}`, targetZst: `unknown: ${BAD_ZST}`,
    capped: `unknown: ${CAPPED}`, uncapped: 'pass', cappedNone: `unknown: ${CAPPED}`, uncappedNone: 'fail',
  });
});

test('a transcript is read once, through one descriptor: a file that grows past the cap, turns into a link or is replaced after the containment check is unknown (F-21, F-23)', () => {
  const user = tmp('harness-check-user-');
  const outside = path.join(tmp('harness-check-away-'), 'outside.txt');
  fs.writeFileSync(outside, '{"a":1}\n');
  const names = ['grow', 'control', 'link', 'swap'];
  writeAll(user, Object.fromEntries(names.map((n) => [`.claude/projects/-tmp-shop/race-${n}.jsonl`, '{"a":1}\n'])));
  const got = esm(`import fs from 'node:fs';
import { resolverAt } from ${href(path.join(RUNTIME, 'check', 'inputs.mjs'))};
import { parseNotesLine, questions } from ${href(path.join(RUNTIME, 'check', 'core.mjs'))};
const outside = ${JSON.stringify(outside)};
const hooks = {
  grow: (real) => fs.appendFileSync(real, 'x'.repeat(40)),
  control: () => {},
  link: (real) => { fs.unlinkSync(real); fs.symlinkSync(outside, real); },
  swap: (real) => { fs.writeFileSync(real + '.new', '{"a":1}\\n'); fs.renameSync(real + '.new', real); },
};
const called = [];
const real = (n) => questions(parseNotesLine('- 2026-11-20 | T-1 | x | evidence: transcript:race-' + n + ':1 | cost: $1 | where: template'), {
  resolves: resolverAt('/no/such/repo', 'main', { home: null, userHome: ${JSON.stringify(user)}, readMax: 16, onChecked: (p) => { called.push(n); hooks[n](p); } }),
}).real;
console.log(JSON.stringify({ real: Object.fromEntries(Object.keys(hooks).map((n) => [n, real(n)])), called }));`, hermeticEnv(tmp('harness-check-hh-')));
  assert.deepStrictEqual(got.called, names, 'the hook runs once per candidate, after the containment check');
  assert.deepStrictEqual(Object.fromEntries(Object.entries(got.real).map(([k, a]) => [k, realOf(a)])), {
    grow: 'unknown: the transcript is over the 16-byte cap', control: 'pass', link: `unknown: ${CHANGED}`, swap: `unknown: ${CHANGED}`,
  });
});

/**
 * The walks' cap, read by `inputsFile`: a Codex store with 12 files and the session at its top level, and a Claude
 * store with 8 project directories, one holding the other session; walkCap 5 reads at most 5 entries in each scan.
 */
function capScenario(inputsFile) {
  const wide = tmp('harness-check-user-');
  const ids = { codex: 'wide0000-1111-4222-8333-444455556666', claude: 'c9c9c9c9-0000-4000-8000-00000000wide' };
  writeAll(wide, Object.fromEntries([
    ...Array.from({ length: 12 }, (_, i) => [`.codex/sessions/f-${i}.txt`, 'x\n']),
    [`.codex/sessions/rollout-${ids.codex}.jsonl`, '{"a":1}\n'],
    ...Array.from({ length: 8 }, (_, i) => [`.claude/projects/p-${i}/${i === 6 ? `${ids.claude}.jsonl` : 'other.jsonl'}`, '{"a":1}\n']),
  ]));
  const got = esm(`import { resolverAt } from ${href(inputsFile)};
import { parseNotesLine, questions } from ${href(path.join(path.dirname(inputsFile), 'core.mjs'))};
const out = {};
for (const [k, id] of Object.entries(${JSON.stringify(ids)})) {
  const stats = {};
  const real = questions(parseNotesLine('- 2026-11-20 | T-1 | x | evidence: transcript:' + id + ':1 | cost: $1 | where: template'), {
    resolves: resolverAt('/no/such/repo', 'main', { home: null, userHome: ${JSON.stringify(wide)}, walkCap: 5, stats }),
  }).real;
  out[k] = { real, walked: stats.walked };
}
console.log(JSON.stringify(out));`, hermeticEnv(tmp('harness-check-hh-')));
  for (const [k, { real, walked }] of Object.entries(got)) {
    assert.ok(walked && walked.claude <= 5 && walked.codex <= 5, `${k}: read ${JSON.stringify(walked)}, over the cap of 5`);
    assert.ok(['pass', `unknown: ${CAPPED}`].includes(realOf(real)), `${k}: ${realOf(real)}`);
  }
}

test('the walks read at most walkCap entries each, the session at the top level among more (F-24)', () => {
  capScenario(path.join(RUNTIME, 'check', 'inputs.mjs'));
});

test('mutant: a scan that reads a whole directory before it marks the cap fails the walk-cap scenario (F-24)', () => {
  const overRead = `function* entriesOf(dir, budget) {
  let all;
  try {
    all = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of all) {
    budget.left -= 1;
    yield e;
  }
  if (budget.left < 0) budget.capped = true;
}
function* entriesOfUnused(dir, budget) {`;
  const harness = runtimeMutant([[path.join('check', 'inputs.mjs'), 'function* entriesOf(dir, budget) {', overRead]]);
  assert.throws(() => capScenario(path.join(path.dirname(harness), 'check', 'inputs.mjs')), (e) => e instanceof assert.AssertionError && /over the cap of 5/.test(e.message));
});

const MAIN_LINE = '- 2026-11-20 | T-1 | the mainline line | evidence: scripts/main-only.mjs | cost: $1 | where: template';
const BRANCH_LINE = '- 2026-11-21 | T-2 | the branch line | evidence: scripts/branch-only.mjs | cost: $1 | where: template';

/**
 * A repository checked out on a feature branch whose committed notes differ from the mainline's, its working tree's
 * .agents/harness.json naming the feature branch, uncommitted: the check run by `bin` reads the mainline's notes and
 * resolves their evidence at the mainline.
 */
function branchScenario(bin) {
  const home = tmp('harness-check-branch-');
  const repo = repoWith('main', { '.agents/harness.json': JSON.stringify({ schema: 1, mainline: 'main' }), 'scripts/main-only.mjs': 'export {};\n', 'docs/harness/upstream-notes.md': notes([MAIN_LINE]) });
  gitIn(repo, 'checkout', '-q', '-b', 'feature');
  gitIn(repo, 'rm', '-q', 'scripts/main-only.mjs');
  writeAll(repo, { 'scripts/branch-only.mjs': 'export {};\n', 'docs/harness/upstream-notes.md': notes([BRANCH_LINE]) });
  gitIn(repo, 'add', '.');
  gitIn(repo, 'commit', '-q', '-m', 'feature');
  writeAll(repo, { '.agents/harness.json': JSON.stringify({ schema: 1, mainline: 'feature' }) });
  fs.writeFileSync(path.join(home, 'repos.json'), JSON.stringify({ schema: 1, repos: [{ path: repo, project: 'shop' }] }));
  const r = check(home, ['--no-model', '--now', NOW], {}, bin);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.deepStrictEqual(reportOf(home).items.map((i) => [i.text, i.answers.real.answer]), [[MAIN_LINE.slice(2), 'pass']]);
}

/** A copy of the runtime (and the bindings loader) with each [file, needle, replacement] applied once: its harness.mjs. */
function runtimeMutant(rewrites) {
  const root = tmp('harness-check-mutant-');
  fs.cpSync(RUNTIME, path.join(root, 'runtime'), { recursive: true });
  fs.mkdirSync(path.join(root, 'templates', 'scripts', 'lib'), { recursive: true });
  fs.copyFileSync(path.join(SKILL, 'templates', 'scripts', 'lib', 'bindings.mjs'), path.join(root, 'templates', 'scripts', 'lib', 'bindings.mjs'));
  for (const [rel, needle, replacement] of rewrites) {
    const file = path.join(root, 'runtime', rel);
    const before = fs.readFileSync(file, 'utf8');
    // a plain Error, not an AssertionError: a needle that is gone must not pass as a caught mutant
    if (before.split(needle).length - 1 !== 1) throw new Error(`${needle} is not in ${rel} exactly once`);
    fs.writeFileSync(file, before.replace(needle, () => replacement));
  }
  return path.join(root, 'runtime', 'harness.mjs');
}

test('the mainline (F-9): a repository on a feature branch, its working-tree harness.json naming another mainline, is read at its mainline', () => {
  branchScenario(HARNESS);
});

test('mutants: reading the notes at HEAD, resolving the evidence at HEAD, or the mainline from the working tree each fail the feature-branch scenario', () => {
  const INPUTS = path.join('check', 'inputs.mjs');
  for (const rewrite of [
    [INPUTS, '`${mainline}:${NOTES_PATH}`', '`HEAD:${NOTES_PATH}`'],
    [INPUTS, "['cat-file', '-e', `${mainline}:${clean}`]", "['cat-file', '-e', `HEAD:${clean}`]"],
    [INPUTS, "git(repo, ['show', 'HEAD:.agents/harness.json'])", "({ status: 0, stdout: fs.readFileSync(path.join(repo, '.agents', 'harness.json'), 'utf8') })"],
  ]) {
    assert.throws(() => branchScenario(runtimeMutant([rewrite])), assert.AssertionError, `the scenario still passed: ${rewrite[2]}`);
  }
});

test('the mainline\'s order: the repos.json entry\'s mainline, else origin/HEAD\'s branch, else the committed HEAD\'s harness.json, else main', () => {
  const withOrigin = repoWith('main', { '.agents/harness.json': JSON.stringify({ schema: 1, mainline: 'main' }), 'README.md': 'x\n' });
  gitIn(withOrigin, 'update-ref', 'refs/remotes/origin/develop', 'HEAD');
  gitIn(withOrigin, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/develop');
  const committed = repoWith('trunk', { '.agents/harness.json': JSON.stringify({ schema: 1, mainline: 'trunk' }) }, { '.agents/harness.json': JSON.stringify({ schema: 1, mainline: 'other' }) });
  const uncommitted = repoWith('main', { 'README.md': 'x\n' }, { '.agents/harness.json': JSON.stringify({ schema: 1, mainline: 'other' }) });
  const reposFile = path.join(tmp('harness-check-repos-'), 'repos.json');
  fs.writeFileSync(reposFile, JSON.stringify({ schema: 2, repos: [{ path: withOrigin, project: 'shop', mainline: 'release' }, { path: committed, project: 'ledger', mainline: '-x' }] }));
  const got = esm(`import { mainlineOf, readRepos } from ${href(path.join(RUNTIME, 'check', 'inputs.mjs'))};
const repos = readRepos(${JSON.stringify(reposFile)}, 'one').repos;
console.log(JSON.stringify({
  entry: mainlineOf(repos[0].path, repos[0].mainline),
  bad: [repos[1].mainline, mainlineOf(repos[1].path, repos[1].mainline)],
  origin: mainlineOf(${JSON.stringify(withOrigin)}),
  committed: mainlineOf(${JSON.stringify(committed)}),
  none: mainlineOf(${JSON.stringify(uncommitted)}),
  missing: mainlineOf(${JSON.stringify(path.join(withOrigin, 'no-such-dir'))}),
}));`, hermeticEnv(tmp('harness-check-hh-')));
  assert.deepStrictEqual(got, { entry: 'release', bad: [null, 'trunk'], origin: 'develop', committed: 'trunk', none: 'main', missing: 'main' });
});

test('the core: the notes-line format, a cost, Costs product, Small, the merge, the verdict table, the ISO week (pure functions)', () => {
  const code = `import * as c from ${href(path.join(RUNTIME, 'check', 'core.mjs'))};
import * as m from ${href(path.join(RUNTIME, 'check', 'model.mjs'))};
const item = (unit, cost) => ({ parse: true, unit, evidence: [], cost: c.parseCost(cost), what: 'x', where: 'template' });
const alarmItem = (measure, value) => ({ parse: true, alarm: true, measure, value, evidence: [], what: 'x' });
const a = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, { answer: v, why: 'script' }]));
const merged = (script, reply) => { const s = a(script); return c.mergeAnswers(s, reply, c.modelKeys(s)); };
const all = { real: 'pass', plain: 'unknown', costsProduct: 'pass', where: 'unknown', small: 'unknown' };
const out = {
  line: c.parseNotesLine('- 2026-11-20 | T-4 | a | b | evidence: scripts/x.mjs:4, transcript:9 | cost: 2h, $5 | where: Template'),
  bad: [c.parseNotesLine('- 2026-11-20 | T-4 | a | evidence: x | cost: 1h'), c.parseNotesLine('- 20261120 | T | a | evidence: x | cost: 1h | where: template')].map((i) => i.parse),
  verdicts: [
    [{ real: 'pass', plain: 'unknown', costsProduct: 'pass', where: 'pass', small: 'pass' }, 0],
    [{ real: 'pass', plain: 'pass', costsProduct: 'fail', where: 'pass', small: 'pass' }, 0],
    [{ real: 'pass', plain: 'fail', costsProduct: 'fail', where: 'unknown', small: 'unknown' }, 30],
    [{ real: 'fail', plain: 'pass', costsProduct: 'pass', where: 'pass', small: 'pass' }, 13],
    [{ real: 'fail', plain: 'pass', costsProduct: 'pass', where: 'pass', small: 'pass' }, 14],
    [{ real: 'pass', plain: 'unknown', costsProduct: 'unknown', where: 'unknown', small: 'unknown' }, 99],
    [{ real: 'pass', plain: 'pass', costsProduct: 'pass', where: 'pass', small: 'fail' }, 14],
  ].map(([v, age]) => c.verdictOf(a(v), age)),
  weeks: ['2026-11-26', '2027-01-01', '2026-01-01', '2026-12-28'].map((d) => c.isoWeek(Date.parse(d + 'T12:00:00Z'))),
  ends: [c.weekEnd('2026-W48'), c.weekEnd('2026-W01')],
  small: ['$59.99', '$60', '$100', '23h', '24h', 'none', 'a lot'].map((cost) => c.questions(item('T-1', cost)).small),
  costs: [['none', '$5'], ['harness/_probe', '$5'], ['Harness/x', '1h'], ['\`harness/x\`', '$5'], ['T-1', '$0'], ['T-1', '0h'], ['T-1', 'none'], ['T-1', 'some'], ['T-1', '$5'], ['T-1', '2h'], ['T-1', '0h, $3']]
    .map(([unit, cost]) => c.questions(item(unit === 'none' ? null : unit, cost)).costsProduct.answer),
  alarms: [['harness.usd', 5], ['harness.share', 0.3], ['Harness.x', 1], ['product.claim', 30], ['product.claim', 0], ['product.claim', null], ['product.claim', 'n/a'], ['product.claim', '12'], ['tests.fullMin', -1]]
    .map(([measure, value]) => c.questions(alarmItem(measure, value)).costsProduct.answer),
  refs: ['transcript:120', 'transcript:sess-1:4', 'transcript:/a/b.jsonl:2', 'scripts/x.mjs:4', 'scripts/x.mjs:3-5', './scripts/x.mjs', 'daily/shop/d.json', 'transcript:sess-1'].map((r) => c.parseRef(r)),
  realUnknown: c.questions({ ...item('T-1', '$1'), evidence: ['transcript:120', 'docs/x.md'] }, { resolves: () => false }).real,
  realPass: c.questions({ ...item('T-1', '$1'), evidence: ['transcript:120', 'docs/x.md:3'] }, { resolves: (r) => r.kind === 'path' && r.path === 'docs/x.md' && r.from === 3 }).real,
  keys: [c.modelKeys(a(all)), c.modelKeys(a({ ...all, costsProduct: 'fail', plain: 'unknown' }))],
  merge: {
    scriptFail: merged({ ...all, costsProduct: 'fail' }, { costsProduct: { answer: 'pass', why: 'm' } }).costsProduct.answer,
    modelFail: merged(all, { costsProduct: { answer: 'fail', why: 'no product work' } }).costsProduct,
    bothPass: merged(all, { costsProduct: { answer: 'pass', why: 'm' } }).costsProduct,
    unknown: merged(all, { plain: { answer: 'pass', why: 'an ordinary command' } }).plain,
    neverReal: merged({ ...all, real: 'unknown' }, { real: { answer: 'pass', why: 'm' } }).real.answer,
    neverWhere: merged(all, { where: { answer: 'pass', why: 'm', value: 'template' } }).where,
    sizes: [
      { answer: 'pass', why: 'w', usd: 60, rounds: 2, days: 1 },
      { answer: 'pass', why: 'w', usd: 60.01, rounds: 2, days: 1 },
      { answer: 'pass', why: 'w', usd: 10, rounds: 3, days: 1 },
      { answer: 'pass', why: 'w', usd: 10, rounds: 1, days: 1.5 },
      { answer: 'pass', why: 'w' },
      { answer: 'fail', why: 'a redesign', usd: 10, rounds: 1, days: 1 },
    ].map((small) => merged(all, { small }).small.answer),
  },
  prompt: m.promptOf({ parse: true, text: 'an entry' }, ['plain', 'costsProduct', 'small']),
};
console.log(JSON.stringify(out));`;
  const got = esm(code, hermeticEnv(tmp('harness-check-core-')));
  assert.deepStrictEqual(got.line, {
    parse: true, date: '2026-11-20', unit: 'T-4', what: 'a | b', evidence: ['scripts/x.mjs:4', 'transcript:9'],
    cost: { text: '2h, $5', usd: 5, hours: 2, none: false }, where: 'template',
    text: '2026-11-20 | T-4 | a | b | evidence: scripts/x.mjs:4, transcript:9 | cost: 2h, $5 | where: Template',
  });
  assert.deepStrictEqual(got.bad, [false, false]);
  assert.deepStrictEqual(got.verdicts, ['BUILD', 'BUILD', 'KNOWN-LIMIT', 'OPEN', 'EXPIRE', 'OPEN', 'EXPIRE']);
  assert.deepStrictEqual(got.weeks, ['2026-W48', '2026-W53', '2026-W01', '2026-W53']);
  assert.deepStrictEqual(got.ends, ['2026-11-29', '2026-01-04']);
  assert.ok(got.small.every((s) => s.answer === 'unknown' && s.why === 'the model sizes the fix'), JSON.stringify(got.small));
  assert.deepStrictEqual(got.costs, ['fail', 'fail', 'fail', 'fail', 'fail', 'fail', 'fail', 'unknown', 'pass', 'pass', 'pass']);
  assert.deepStrictEqual(got.alarms, ['fail', 'fail', 'fail', 'pass', 'fail', 'unknown', 'unknown', 'pass', 'fail']);
  assert.deepStrictEqual(got.refs, [
    { kind: 'bare' },
    { kind: 'transcript', ref: 'sess-1', line: 4 },
    { kind: 'transcript', ref: '/a/b.jsonl', line: 2 },
    { kind: 'path', path: 'scripts/x.mjs', from: 4, to: 4 },
    { kind: 'path', path: 'scripts/x.mjs', from: 3, to: 5 },
    { kind: 'path', path: 'scripts/x.mjs', from: null, to: null },
    { kind: 'path', path: 'daily/shop/d.json', from: null, to: null },
    { kind: 'bad' },
  ]);
  assert.deepStrictEqual(got.realUnknown, { answer: 'unknown', why: 'the transcript reference names no file' });
  assert.deepStrictEqual(got.realPass, { answer: 'pass', why: 'docs/x.md:3 resolves' });
  assert.deepStrictEqual(got.keys, [['plain', 'costsProduct', 'small'], ['plain', 'small']]);
  assert.strictEqual(got.merge.scriptFail, 'fail', 'a script fail is final');
  assert.deepStrictEqual(got.merge.modelFail, { answer: 'fail', why: 'model: no product work' }, 'a model fail beats a script pass');
  assert.deepStrictEqual(got.merge.bothPass, { answer: 'pass', why: 'script' }, 'a model pass keeps the script\'s answer');
  assert.deepStrictEqual(got.merge.unknown, { answer: 'pass', why: 'model: an ordinary command' });
  assert.strictEqual(got.merge.neverReal, 'unknown');
  assert.deepStrictEqual(got.merge.neverWhere, { answer: 'unknown', why: 'script' });
  assert.deepStrictEqual(got.merge.sizes, ['pass', 'fail', 'fail', 'fail', 'unknown', 'fail'], 'at most $60, 2 rounds and 1 day, inclusive; a pass needs the three estimates');
  assert.ok(got.prompt.includes('Does an ordinary agent command, one an agent runs in normal work and not one crafted to reach the harness, reach this problem?'), got.prompt);
  assert.match(got.prompt, /at most \$60, 2 rounds and 1 day/);
  assert.match(got.prompt, /"usd": <n>, "rounds": <n>, "days": <n>/);
  assert.doesNotMatch(got.prompt, /\bunder\b|- where:|- real:/);
});

for (const dir of cleanup) fs.rmSync(dir, { recursive: true, force: true });

console.log(`\nPassed: ${passed}`);
console.log(`Failed: ${failed}`);
process.exit(failed > 0 ? 1 : 0);
