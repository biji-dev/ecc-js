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

const ROOT = path.join(__dirname, '..', '..');
const RUNTIME = path.join(ROOT, 'skills', 'harness-bootstrap', 'runtime');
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

/** A temp repository on `branch` with `files` committed, then `dirty` written and left uncommitted. */
function repoWith(branch, files, dirty = {}) {
  const repo = tmp('harness-check-repo-');
  const git = (...args) => {
    const r = spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], {
      cwd: repo,
      encoding: 'utf8',
      env: { ...hermeticEnv(''), GIT_AUTHOR_DATE: '2026-11-20T10:00:00Z', GIT_COMMITTER_DATE: '2026-11-20T10:00:00Z' },
    });
    assert.strictEqual(r.status, 0, r.stderr);
  };
  const write = (all) => {
    for (const [rel, text] of Object.entries(all)) {
      fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
      fs.writeFileSync(path.join(repo, rel), text);
    }
  };
  git('init', '-q', '-b', branch);
  write(files);
  git('add', '.');
  git('commit', '-q', '-m', 'start');
  write(dirty);
  return repo;
}

const notes = (lines) => ['# Upstream notes', '', 'Lines the weekly check reads.', '', ...lines, ''].join('\n');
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
    { 'scripts/guard.mjs': 'export {};\n', '.githooks/pre-commit': '#!/bin/sh\n', 'docs/harness/upstream-notes.md': notes([L.build, L.crafted, L.gone, L.loosens, L.junk, L.stalled]) },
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

/** A fake model command: logs its argv, fails on one item, answers no JSON on another, a crafted item is not plain. */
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
const reply = {};
if (prompt.includes('- plain:')) reply.plain = input.includes('crafted') ? { answer: 'fail', why: 'it needs a crafted setup' } : { answer: 'pass', why: 'plain' };
if (prompt.includes('- costsProduct:')) reply.costsProduct = { answer: 'pass', why: 'product time' };
if (prompt.includes('- where:')) reply.where = { answer: 'pass', why: 'a hook', value: 'template' };
if (prompt.includes('- small:')) reply.small = { answer: 'pass', why: 'an hour' };
process.stdout.write('Here it is: ' + JSON.stringify(reply) + '\\nDone.\\n');
`);
  fs.chmodSync(file, 0o755);
  return { cmd: file, log: path.join(dir, 'calls.jsonl') };
}

function check(home, args, extra = {}) {
  return spawnSync(process.execPath, [HARNESS, 'check', ...args], { cwd: os.tmpdir(), encoding: 'utf8', env: hermeticEnv(home, extra) });
}

const lastLine = (out) => out.trimEnd().split('\n').at(-1);
const reportOf = (home, week = '2026-W48') => JSON.parse(fs.readFileSync(path.join(home, 'check', `${week}.json`), 'utf8'));
const byText = (report, line) => report.items.find((i) => i.text === line.replace(/^- /, ''));

console.log('\nharness check (runtime/commands/check.mjs)');

test('--no-model: the verdicts from the script\'s answers; the last line is CHECK b/k/e/o <path>; exit 0', () => {
  const { home } = fixture();
  const r = check(home, ['--no-model', '--now', NOW]);
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  const md = path.join(home, 'check', '2026-W48.md');
  assert.strictEqual(lastLine(r.stdout), `CHECK 3/0/0/6 ${md}`);
  const report = reportOf(home);
  assert.strictEqual(report.model, null);
  assert.strictEqual(report.calls, 0);
  const verdict = (line) => byText(report, line)?.verdict;
  assert.strictEqual(verdict(L.build), 'BUILD', 'Real, Small and Costs product pass');
  assert.strictEqual(verdict(L.bound), 'BUILD', 'the mainline from .agents/harness.json: trunk');
  assert.strictEqual(verdict(L.loosens), 'BUILD');
  assert.strictEqual(verdict(L.crafted), 'OPEN', 'Costs product fails, Plain unknown, first seen today');
  assert.strictEqual(verdict(L.gone), 'OPEN', 'Real fails, young');
  assert.strictEqual(verdict(L.stalled), 'OPEN', 'Small fails ($80), young');
  const answers = (line) => byText(report, line).answers;
  assert.deepStrictEqual(answers(L.build).real.answer, 'pass');
  assert.deepStrictEqual(answers(L.gone).real.answer, 'fail', 'a path not at the mainline');
  assert.deepStrictEqual(answers(L.stalled).real.answer, 'pass', 'a transcript reference');
  assert.deepStrictEqual([answers(L.stalled).small.answer, answers(L.stalled).costsProduct.answer], ['fail', 'pass']);
  assert.deepStrictEqual([answers(L.crafted).costsProduct.answer, answers(L.crafted).plain.answer], ['fail', 'unknown']);
  assert.strictEqual(answers(L.named).where.value, 'template', 'a template\'s file name is template');
  assert.strictEqual(answers(L.bound).where.value, 'bindings');
  const junk = report.items.find((i) => !i.parse);
  assert.strictEqual(junk.text, 'this line has no fields');
  assert.strictEqual(junk.verdict, 'OPEN');
  assert.ok(Object.values(junk.answers).every((a) => a.answer === 'unknown'), 'every answer of an unparsed line is unknown');
  const alarms = report.items.filter((i) => i.alarm);
  assert.deepStrictEqual(alarms.map((i) => [i.project, i.text, i.date, i.answers.real.answer, i.answers.costsProduct.answer, i.verdict]), [['shop', 'alarm product.claim', '2026-11-25', 'pass', 'pass', 'OPEN']], 'only measured alarms of the last 7 days');
  assert.ok(!report.items.some((i) => i.text.includes('uncommitted')), 'the working tree\'s edit is never read');
  assert.ok(!report.items.some((i) => i.project === 'other'), 'a repository of another host is not read');
  assert.strictEqual(r.stderr, '');
  const text = fs.readFileSync(md, 'utf8');
  assert.ok(text.split('\n').length <= 81, 'at most 80 lines');
  assert.match(text, /^BUILD 3 · KNOWN-LIMIT 0 · EXPIRE 0 · OPEN 6 \(9 items\)$/m);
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
  assert.match(lines[0], /^- LOOSENS BUILD shop 2026-11-22 T-6 · allow --no-verify on deploy commits/);
});

test('the model pass: one call per item with an open answer, models.small, no tools; a failed or unparsable call stays unknown', () => {
  const { home } = fixture();
  const model = fakeModel();
  const r = check(home, ['--now', NOW], { HARNESS_CHECK_MODEL_CMD: model.cmd, FAKE_MODEL_LOG: model.log });
  assert.strictEqual(r.status, 0, r.stdout + r.stderr);
  assert.strictEqual(lastLine(r.stdout), `CHECK 4/1/0/4 ${path.join(home, 'check', '2026-W48.md')}`);
  const calls = fs.readFileSync(model.log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.strictEqual(calls.length, 8, 'every parsed item asks Plain; the unparsed line is not asked');
  assert.deepStrictEqual(calls[0], ['-p', '--model', 'tiny-model', '--tools', '', '--strict-mcp-config', '--no-session-persistence', '--output-format', 'text']);
  const report = reportOf(home);
  assert.strictEqual(report.model, 'tiny-model');
  assert.strictEqual(report.calls, 8);
  assert.strictEqual(byText(report, L.crafted).verdict, 'KNOWN-LIMIT', 'Real passes, Plain and Costs product fail');
  assert.match(byText(report, L.crafted).answers.plain.why, /^model: it needs a crafted setup$/);
  assert.strictEqual(byText(report, L.build).answers.plain.answer, 'unknown', 'a failed call');
  assert.strictEqual(byText(report, L.stalled).answers.plain.answer, 'unknown', 'a reply with no JSON');
  assert.strictEqual(byText(report, L.gone).verdict, 'OPEN', 'Real fails: never BUILD');
  const a = report.items.find((i) => i.alarm);
  assert.deepStrictEqual([a.answers.plain.answer, a.answers.where.value, a.answers.small.answer, a.verdict], ['pass', 'template', 'pass', 'BUILD']);
  assert.strictEqual(byText(report, L.build).answers.costsProduct.why, 'cost 2h', 'a model answer never replaces a script\'s');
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
  assert.strictEqual(lastLine(at13.stdout), `CHECK 3/0/0/5 ${path.join(home, 'check', '2026-W50.md')}`, 'the alarm of 11-25 is out of the 7 days');
  const at14 = check(home, ['--no-model', '--now', '2026-12-10T10:00:00Z']);
  assert.strictEqual(at14.status, 0, at14.stderr);
  assert.strictEqual(lastLine(at14.stdout), `CHECK 3/0/4/1 ${path.join(home, 'check', '2026-W50.md')}`);
  const report = reportOf(home, '2026-W50');
  for (const line of [L.crafted, L.gone, L.stalled, L.named]) assert.strictEqual(byText(report, line).verdict, 'EXPIRE', line);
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
  assert.deepStrictEqual(report.counts, { build: 3, knownLimit: 0, expire: 0, open: 5 }, 'the 11-25 alarm is after the week');
  assert.strictEqual(last, `CHECK 3/0/0/5 ${path.join(home, 'check', '2026-W47.md')}`);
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

test('the core: the notes-line format, a cost, the verdict table, the ISO week (pure functions)', () => {
  const code = `import * as c from ${JSON.stringify(pathToFileURL(path.join(RUNTIME, 'check', 'core.mjs')).href)};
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
  ].map(([a, age]) => c.verdictOf(Object.fromEntries(Object.entries(a).map(([k, v]) => [k, { answer: v }])), age)),
  weeks: ['2026-11-26', '2027-01-01', '2026-01-01', '2026-12-28'].map((d) => c.isoWeek(Date.parse(d + 'T12:00:00Z'))),
  ends: [c.weekEnd('2026-W48'), c.weekEnd('2026-W01')],
  small: [c.parseCost('$59.99'), c.parseCost('$60'), c.parseCost('23h'), c.parseCost('24h'), c.parseCost('none'), c.parseCost('a lot')].map((cost) => c.questions({ parse: true, evidence: [], cost, what: 'x', where: 'template' }).small.answer),
  loosens: ['skip the lint gate', 'disabled a hook', 'bypass the lease', 'git commit --no-verify', 'loosen the scope', 'add a test'].map((what) => c.loosens({ parse: true, what })),
  key: c.seenKey('shop', 'a') === c.seenKey('shop', 'a') && c.seenKey('shop', 'a') !== c.seenKey('ledger', 'a'),
};
console.log(JSON.stringify(out));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', env: hermeticEnv(tmp('harness-check-core-')) });
  assert.strictEqual(r.status, 0, r.stderr);
  const got = JSON.parse(r.stdout);
  assert.deepStrictEqual(got.line, {
    parse: true, date: '2026-11-20', unit: 'T-4', what: 'a | b', evidence: ['scripts/x.mjs:4', 'transcript:9'],
    cost: { text: '2h, $5', usd: 5, hours: 2, none: false }, where: 'template',
    text: '2026-11-20 | T-4 | a | b | evidence: scripts/x.mjs:4, transcript:9 | cost: 2h, $5 | where: Template',
  });
  assert.deepStrictEqual(got.bad, [false, false]);
  assert.deepStrictEqual(got.verdicts, ['BUILD', 'BUILD', 'KNOWN-LIMIT', 'OPEN', 'EXPIRE', 'OPEN', 'EXPIRE']);
  assert.deepStrictEqual(got.weeks, ['2026-W48', '2026-W53', '2026-W01', '2026-W53']);
  assert.deepStrictEqual(got.ends, ['2026-11-29', '2026-01-04']);
  assert.deepStrictEqual(got.small, ['pass', 'fail', 'pass', 'fail', 'unknown', 'unknown']);
  assert.deepStrictEqual(got.loosens, [true, true, true, true, true, false]);
  assert.strictEqual(got.key, true);
});

for (const dir of cleanup) fs.rmSync(dir, { recursive: true, force: true });

console.log(`\nPassed: ${passed}`);
console.log(`Failed: ${failed}`);
process.exit(failed > 0 ? 1 : 0);
