/**
 * Tests for the harness-bootstrap unit-record template (skills/harness-bootstrap/templates/scripts):
 * runs the shipped node:test suite hermetically, then proves it can fail by mutating the core.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, '..', '..');
const SCRIPTS = path.join(ROOT, 'skills', 'harness-bootstrap', 'templates', 'scripts');
const TEST_REL = path.join('lib', 'unit-record-core.test.mjs');
const CORE_REL = path.join('lib', 'unit-record-core.mjs');
const MID = String.fromCodePoint(0xb7);

// The number of tests in the shipped suite. Adding or removing a test changes this on purpose.
const EXPECTED_TESTS = 53;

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

/** Env with a fresh HOME, no GIT_* variable and no bindings file (HARNESS_BINDINGS=off); `extra` is applied last (the decoy test sets GIT_*). */
function hermeticEnv(cleanup, extra = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key];
  env.HOME = tmp('unit-record-suite-home-');
  env.HARNESS_BINDINGS = 'off';
  cleanup.push(env.HOME);
  return { ...env, ...extra };
}

function tapCount(output, key) {
  const match = output.match(new RegExp(`^# ${key} (\\d+)$`, 'm'));
  assert.ok(match, `no "# ${key} <n>" line in the TAP output:\n${output.slice(-600)}`);
  return Number(match[1]);
}

function runSuite(scriptsDir, cleanup, extraEnv = {}) {
  return spawnSync(
    process.execPath,
    ['--test', '--test-reporter=tap', path.join(scriptsDir, TEST_REL)],
    { encoding: 'utf8', env: hermeticEnv(cleanup, extraEnv), timeout: 120_000 },
  );
}

/** Run git in `cwd` with only hermetic GIT_* variables; returns trimmed stdout. */
function git(cwd, ...args) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key];
  env.GIT_CONFIG_GLOBAL = os.devNull;
  env.GIT_CONFIG_NOSYSTEM = '1';
  const r = spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], {
    cwd,
    env,
    encoding: 'utf8',
  });
  assert.strictEqual(r.status, 0, r.stderr);
  return r.stdout.trim();
}

const cleanup = [];

/** Copy the shipped scripts, apply a one-line mutation to the core (or `fileRel`), and assert the suite fails. */
function mutantFails(name, needle, replacement, fileRel = CORE_REL) {
  test(`mutant: ${name} makes the suite fail`, () => {
    const copy = tmp('unit-record-mutant-');
    cleanup.push(copy);
    fs.cpSync(SCRIPTS, copy, { recursive: true });
    const corePath = path.join(copy, fileRel);
    const before = fs.readFileSync(corePath, 'utf8');
    const mutated = before.replace(needle, replacement);
    assert.notStrictEqual(mutated, before, 'the mutation did not apply');
    fs.writeFileSync(corePath, mutated);
    const res = runSuite(copy, cleanup);
    const out = res.stdout + res.stderr;
    assert.notStrictEqual(res.status, 0, 'the mutant suite still passed');
    assert.ok(tapCount(out, 'fail') > 0, out.slice(-800));
  });
}

console.log('\nharness-bootstrap unit-record template');

test('the shipped unit-record suite passes with the pinned test count', () => {
  const res = runSuite(SCRIPTS, cleanup);
  const out = res.stdout + res.stderr;
  assert.strictEqual(res.status, 0, out.slice(-1500));
  assert.strictEqual(tapCount(out, 'fail'), 0, out.slice(-1500));
  assert.strictEqual(tapCount(out, 'pass'), EXPECTED_TESTS);
});

// The four report cores' [B] bindings as one install binds them (harness v14): one bindings file, read through
// HARNESS_BINDINGS. bindings[<module>][NAME] holds the install's whole value; FOLLOW_UPS, a list where the template
// binds one path, comes through the log.followUps alias, which takes a value of any kind. The values need not agree
// across cores: each suite builds its own fixtures from the core it tests.
const INSTALL_BINDINGS = path.join(__dirname, 'fixtures', 'harness-install-bindings.json');

/** A bound value as the loader builds it: every {re, flags} without g and y (DEC-51), and no flags key when none is left. */
function stateless(v) {
  if (Array.isArray(v)) return v.map(stateless);
  if (!v || typeof v !== 'object') return v;
  const keys = Object.keys(v);
  if (typeof v.re === 'string' && keys.every((k) => k === 're' || k === 'flags')) {
    const flags = String(v.flags ?? '').replace(/[gy]/g, '');
    return flags ? { re: v.re, flags } : { re: v.re };
  }
  return Object.fromEntries(keys.map((k) => [k, stateless(v[k])]));
}

/** Each [module, NAME, value] a bindings object binds: its bindings[module], and FOLLOW_UPS through log.followUps. */
function boundNames(data) {
  const own = Object.entries(data.bindings ?? {}).flatMap(([m, names]) => Object.entries(names).map(([n, v]) => [m, n, stateless(v)]));
  const followUps = data.log?.followUps;
  return followUps === undefined ? own : [...own, ['retro-core', 'FOLLOW_UPS', followUps], ['harness-due-core', 'FOLLOW_UPS', followUps]];
}

/** What the cores in `scriptsDir` export for `names` under HARNESS_BINDINGS=`file` (a RegExp as {re, flags}), and bindingErrors(). */
function takenValues(scriptsDir, file, names) {
  const url = (m) => JSON.stringify(pathToFileURL(path.join(scriptsDir, 'lib', `${m}.mjs`)).href);
  const mods = [...new Set(names.map(([m]) => m))];
  const code = [
    `import { bindingErrors } from ${url('bindings')};`,
    ...mods.map((m, i) => `import * as m${i} from ${url(m)};`),
    `const mods = { ${mods.map((m, i) => `${JSON.stringify(m)}: m${i}`).join(', ')} };`,
    "const json = (v) => (v instanceof RegExp ? (v.flags ? { re: v.source, flags: v.flags } : { re: v.source }) : Array.isArray(v) ? v.map(json) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, json(x)])) : v);",
    `const names = ${JSON.stringify(names.map(([m, n]) => [m, n]))};`,
    'console.log(JSON.stringify({ errors: bindingErrors(), values: names.map(([m, n]) => [m, n, json(mods[m][n])]) }));',
  ].join('\n');
  const res = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', env: hermeticEnv(cleanup, { HARNESS_BINDINGS: file }) });
  assert.strictEqual(res.status, 0, res.stderr);
  return JSON.parse(res.stdout);
}

/**
 * Copy the shipped scripts, apply each text rewrite (each needle exactly once), and run the suite with `bindings` as
 * HARNESS_BINDINGS: a bindings file, an object written to one, or null for none. Each binding must be its core's b()
 * binding, once, and the copied core must export the bound value with no binding error.
 */
function reboundRun(bindings, rewrites = []) {
  const copy = tmp('unit-record-rebound-');
  cleanup.push(copy);
  fs.cpSync(SCRIPTS, copy, { recursive: true });
  for (const [rel, needle, replacement] of rewrites) {
    const file = path.join(copy, rel);
    const before = fs.readFileSync(file, 'utf8');
    assert.strictEqual(before.split(needle).length - 1, 1, `${needle} is not in ${rel} exactly once`);
    fs.writeFileSync(file, before.replace(needle, () => replacement));
  }
  let file = 'off';
  if (typeof bindings === 'string') file = bindings;
  else if (bindings) {
    const dir = tmp('unit-record-bindings-');
    cleanup.push(dir);
    file = path.join(dir, 'harness.json');
    fs.writeFileSync(file, JSON.stringify(bindings));
  }
  if (file !== 'off') {
    const names = boundNames(JSON.parse(fs.readFileSync(file, 'utf8')));
    assert.ok(names.length > 0, `${file} binds nothing`);
    for (const [m, n] of names) {
      const call = `b('${m}', '${n}',`;
      assert.strictEqual(fs.readFileSync(path.join(copy, 'lib', `${m}.mjs`), 'utf8').split(call).length - 1, 1, `${call} is not in lib/${m}.mjs exactly once`);
    }
    const taken = takenValues(copy, file, names);
    assert.deepStrictEqual(taken.errors, [], 'a binding kept its default');
    assert.deepStrictEqual(taken.values, names, 'a core does not export the value bound to it');
  }
  const res = runSuite(copy, cleanup, { HARNESS_BINDINGS: file });
  return { res, out: res.stdout + res.stderr };
}

// The suite's own [B] examples are code, not values: an install rewrites them in the same edit as its bindings.
const UNIT_RECORD_TEST = path.join('lib', 'unit-record-core.test.mjs');
const INSTALL_REWRITES = [
  [UNIT_RECORD_TEST, "const SUMMARY_EXAMPLES = ['SUMMARY 3 passed, 1 failed, 0 skipped', 'SUMMARY 4 passed, 0 failed, 1 skipped (retry)'];", "const SUMMARY_EXAMPLES = ['All 3 stages passed in 12s.', 'All 4 stages passed in 9s.'];"],
  [UNIT_RECORD_TEST, "const AUDITOR_EXAMPLE = 'claim-check';", "const AUDITOR_EXAMPLE = 'spec-check';"],
];

test('the shipped suite passes with every binding rebound as an install binds them', () => {
  const { res, out } = reboundRun(INSTALL_BINDINGS, INSTALL_REWRITES);
  const failing = out.match(/^not ok .*$/gm) ?? [];
  assert.strictEqual(res.status, 0, `rebound: ${failing.length} failing, first: ${failing.slice(0, 3).join(' | ')}\n${out.slice(-1200)}`);
  assert.strictEqual(tapCount(out, 'fail'), 0, out.slice(-1200));
  assert.strictEqual(tapCount(out, 'pass'), EXPECTED_TESTS);
  assert.strictEqual(tapCount(out, 'tests'), EXPECTED_TESTS);
});

mutantFails('counting a finding another source also reported as unique', 'f.also.length === 0 &&', 'true &&');
mutantFails('splitting a table row on an escaped pipe', "if (ch === '\\\\' && text[i + 1] === '|') {", "if (false && text[i + 1] === '|') {");
mutantFails('counting retracted findings in the severity totals', "if (f.status === 'retracted') continue;", 'if (false) continue;');
mutantFails('counting auditor-lane findings as defects', 'if (!AUDITOR_SOURCE.test(f.source)) {', 'if (true) {');
mutantFails('taking the first SUMMARY line instead of the last', 'all[all.length - 1][0].trim()', 'all[0][0].trim()');
mutantFails('dropping the first-heading fallback for the unit', "header.unit === '' && title !== null", "false && title !== null");
mutantFails('reading a two-column header table as nothing', 'kvTable = cells.length === 2;', 'kvTable = false;');
mutantFails('printing wall time as work time', 'wallMs - wait.ms', 'wallMs');
mutantFails('letting a newline in the cost line break the draft row', ".replace(/[\\r\\n]+/g, ' ')", '');
mutantFails('measuring a deliverable from the unit claim', 'h.deliverableStarted || h.claimed', 'h.claimed');
mutantFails('counting owner-wait pairs from before the deliverable started', 'if (Number.isFinite(since) && to <= since) continue;', '');
mutantFails('listing every commit instead of capping the list', 'commits.slice(0, MAX_COMMITS)', 'commits');
mutantFails('counting a step again on its later ledger rows', 'if (seen.has(id)) return `(${id} above)`;', '');
mutantFails('reading a Gate row as no step', ".replace(/^Gate (\\d+)(?=\\s|$)/i, 'g$1')", '');
mutantFails('leaving the open step without a time up to now', 'stepIntervals(markers, Date.parse(now))', 'stepIntervals(markers)');
mutantFails('dropping the Steps line', '...(times ? [`- Steps: ${times.line}`] : []),', '');
mutantFails('reading a bare 0 owner wait as unreadable', "if (term === '0') continue;", '');
mutantFails('ignoring the bound log columns', '${columns.map((name) => logCell(name, known)).join', '${LOG_COLUMNS.map((name) => logCell(name, known)).join');
mutantFails('dropping a batch unit\'s Rows from the Deliverable cell', 'const rows = h.rows ?', 'const rows = false ?');
mutantFails('ignoring --steps', "if (args.steps) steps = parseSteps(readFile(args.steps, 'steps file'));", '', 'unit-record.mjs');
// The Never-auto header: one line is the contract, the categories split outside parentheses, a none can carry a note.
mutantFails('reading a category from a combined Type / Tier / Never-auto line', " && !(key === 'neverAuto' && keys.length > 1)", '');
mutantFails('splitting a category list inside a parenthesised note', "if (ch === ',' && depth === 0) parts.push('');", "if (ch === ',') parts.push('');");
mutantFails('keeping the parenthesised note in a category name', 'const c = withoutNotes(part).trim()', 'const c = part.trim()');
mutantFails('reading `none (docs only)` as a category', 'if (NO_CATEGORY.test(text)) return [];', '');
mutantFails('reading `None.` as a category', '(?:[\\s.,;:]*\\(.*\\))?[\\s.]*$/i;\n', '(?:[\\s.,;:]*\\(.*\\))?$/i;\n');
mutantFails('printing a trailer for a state whose Never-auto value names no category', 'if (neverAutoUnreadable(header.neverAuto)) {', 'if (false) {', 'unit-record.mjs');
mutantFails('reading a note alone as none', "return note ? !/^(?:none|nothing|n\\/a|-|\\u2014|\\u2013)$/i.test(note[1].trim()) : !NO_CATEGORY.test(text);", 'return false;');
mutantFails('printing a trailer for a state with no Never-auto line', 'if (!header.neverAuto.trim()) {', 'if (false) {', 'unit-record.mjs');

/** The core's default LOG_COLUMNS are log-format.md's columns, in its order, and each one has a cell (Yield, Friction, Missed). */
function checkLogColumns(scriptsDir) {
  const doc = fs.readFileSync(path.join(ROOT, 'skills', 'harness-bootstrap', 'reference', 'log-format.md'), 'utf8');
  const columns = [];
  for (const line of doc.slice(doc.indexOf('| Unit · Mode · Type · Tier')).split('\n')) {
    if (!line.startsWith('| ')) break;
    columns.push(line.split(' | ')[0].replace(/^\| /, '').replace(/[*★]/g, '').trim());
  }
  const core = path.join(scriptsDir, CORE_REL);
  const probe = `
    import { LOG_COLUMNS, buildRecord, parseState } from ${JSON.stringify(pathToFileURL(core).href)};
    const state = parseState('Unit: U-1\\nClaimed: 2026-10-24T03:10:00Z\\n\\n## Findings\\n| ID | Sev | Source | Also | Status | Note |\\n|---|---|---|---|---|---|\\n| F-1 | P1 | codex-review | | fixed abc1234 | a |\\n');
    const rec = buildRecord({ state, commits: [], diffstat: '', gatesSummary: null, now: '2026-10-24T06:22:00Z' });
    const lines = rec.split('\\n');
    process.stdout.write(JSON.stringify({ columns: LOG_COLUMNS, row: lines[lines.indexOf('Draft log row:') + 1] }));
  `;
  const res = spawnSync(process.execPath, ['--input-type=module', '-e', probe], { encoding: 'utf8', env: hermeticEnv(cleanup) });
  assert.strictEqual(res.status, 0, res.stderr);
  const out = JSON.parse(res.stdout);
  assert.deepStrictEqual(out.columns.map((c) => c.replace(/[*★]/g, '').trim()), columns);
  const cells = out.row.slice(2, -2).split(' | ');
  assert.strictEqual(cells.length, columns.length, `${cells.length} cells for ${columns.length} columns`);
  assert.strictEqual(cells[columns.indexOf('Yield by source')], 'codex-review 0/1/0');
  assert.match(cells[columns.indexOf('Friction')], /friction/);
  assert.match(cells[columns.indexOf('Missed by harness')], /missed by harness/);
  for (const [i, name] of columns.entries()) assert.ok(!cells[i].startsWith(`<fill: ${name}>`), `${name} has no cell of its own`);
}

test('the core\'s default LOG_COLUMNS are log-format.md\'s columns, in its order, and each one has a cell (Yield, Friction, Missed)', () => {
  checkLogColumns(SCRIPTS);
});

test('mutant: swapping the Yield and Friction columns of the draft row fails the LOG_COLUMNS check', () => {
  const copy = tmp('unit-record-columns-');
  cleanup.push(copy);
  fs.cpSync(SCRIPTS, copy, { recursive: true });
  const corePath = path.join(copy, CORE_REL);
  const before = fs.readFileSync(corePath, 'utf8');
  const mutated = before.replace("'Yield by source',\n  'Friction',", "'Friction',\n  'Yield by source',");
  assert.notStrictEqual(mutated, before, 'the mutation did not apply');
  fs.writeFileSync(corePath, mutated);
  assert.throws(() => checkLogColumns(copy));
});

/** What the shipped suite no longer pins: it injects or imports the bound values, so the template's own are read here. */
function checkDefaults(scriptsDir) {
  const url = pathToFileURL(path.join(scriptsDir, CORE_REL)).href;
  const code = `import * as c from ${JSON.stringify(url)};
const state = c.parseState('Unit: U-1\\nClaimed: 2026-10-24T03:10:00Z\\nOwner wait: 20m\\nDeliverable: docs/x.md\\n\\n## Findings\\n| ID | Sev | Source | Also | Status |\\n|---|---|---|---|---|\\n| F-1 | P1 | codex-review | | fixed |\\n\\n## Ledger\\n| Step | Status | Evidence |\\n|---|---|---|\\n| 8 review | ran | ok |\\n');
const rec = c.buildRecord({ state, commits: [], diffstat: '', gatesSummary: null, now: '2026-10-24T06:22:00Z', cost: 'Cost $1.00' });
const lines = rec.split('\\n');
console.log(JSON.stringify({
  row: lines[lines.indexOf('Draft log row:') + 1],
  columns: c.LOG_COLUMNS.length,
  headings: [c.LEDGER_HEADING, c.FINDINGS_HEADING],
  found: [state.ledger.length, state.findings.length],
  maxCommits: c.MAX_COMMITS,
  auditor: ['conform-x', 'claim-y', 'lane-a', 'lane-c', 'codex-review'].map((x) => c.AUDITOR_SOURCE.test(x)),
  summary: [c.lastSummary('x\\nSUMMARY 1 passed, 0 failed, 0 skipped\\ny'), c.lastSummary('no summary here\\n  SUMMARY 1 passed, 0 failed, 0 skipped'), c.lastSummary('SUMMARY 1 passed, 0 failed, 0 skipped\\r\\nbye')],
}));`;
  const res = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', env: hermeticEnv(cleanup) });
  assert.strictEqual(res.status, 0, res.stderr);
  const got = JSON.parse(res.stdout);
  const row = `| U-1 ${MID} ? ${MID} ? ${MID} ? | docs/x.md | 2h52m | 20m | 0/1 | <fill: scope counts> | <fill: gates as decided> | <fill: verdicts> | <fill: retries> | <fill: models as dispatched> | Cost $1.00 | <fill: missed by harness> | codex-review 0/1/0 | <fill: friction> |`;
  assert.strictEqual(got.row, row, 'the template draft row');
  assert.strictEqual(got.columns, 14, 'the template LOG_COLUMNS count');
  assert.deepStrictEqual(got.headings, ['ledger', 'findings'], 'the template headings');
  assert.deepStrictEqual(got.found, [1, 1], 'the template headings read the ledger and the findings');
  assert.strictEqual(got.maxCommits, 40, 'the template MAX_COMMITS');
  assert.deepStrictEqual(got.auditor, [true, true, true, true, false], 'the template AUDITOR_SOURCE');
  assert.deepStrictEqual(got.summary, ['SUMMARY 1 passed, 0 failed, 0 skipped', null, 'SUMMARY 1 passed, 0 failed, 0 skipped'], 'the template SUMMARY_LINE: unindented, anchored');
}

test('the template core ships its default bindings', () => {
  checkDefaults(SCRIPTS);
});

test('mutant: a template MAX_COMMITS of 41 fails the defaults check', () => {
  const copy = tmp('unit-record-defaults-');
  cleanup.push(copy);
  fs.cpSync(SCRIPTS, copy, { recursive: true });
  const corePath = path.join(copy, CORE_REL);
  const before = fs.readFileSync(corePath, 'utf8');
  assert.strictEqual(before.split("b('unit-record-core', 'MAX_COMMITS', 40)").length - 1, 1);
  fs.writeFileSync(corePath, before.replace("b('unit-record-core', 'MAX_COMMITS', 40)", "b('unit-record-core', 'MAX_COMMITS', 41)"));
  assert.throws(() => checkDefaults(copy), /MAX_COMMITS/);
});

/** A bindings file with only the install's value of this one unit-record-core binding. */
function installOnly(name) {
  const install = JSON.parse(fs.readFileSync(INSTALL_BINDINGS, 'utf8'));
  assert.ok(Object.hasOwn(install.bindings['unit-record-core'], name), `the install binds no ${name}`);
  return { schema: 1, project: install.project, bindings: { 'unit-record-core': { [name]: install.bindings['unit-record-core'][name] } } };
}

test('the SUMMARY_LINE rebound alone fails the [B] SUMMARY_LINE test', () => {
  const { res, out } = reboundRun(installOnly('SUMMARY_LINE'));
  assert.notStrictEqual(res.status, 0, 'the suite still passed');
  assert.match(out, /^not ok \d+ - \[B\] the core's SUMMARY_LINE matches SUMMARY_EXAMPLES/m);
  // for the [B] reason, the assertion's own message: a throw inside lastSummary once passed this test
  assert.match(out, /the core's SUMMARY_LINE does not match the test's SUMMARY_EXAMPLES line "SUMMARY 3 passed, 1 failed, 0 skipped"/);
  assert.doesNotMatch(out, /non-global RegExp/);
});

test('lastSummary reads a bound SUMMARY_LINE the loader built without g (DEC-51): the carried gm install', () => {
  const bound = JSON.parse(fs.readFileSync(INSTALL_BINDINGS, 'utf8')).bindings['unit-record-core'].SUMMARY_LINE;
  assert.ok(String(bound.flags).includes('g'), 'the fixture no longer binds a global SUMMARY_LINE');
  const dir = tmp('unit-record-gm-');
  cleanup.push(dir);
  const file = path.join(dir, 'harness.json');
  fs.writeFileSync(file, JSON.stringify(installOnly('SUMMARY_LINE')));
  const url = pathToFileURL(path.join(SCRIPTS, CORE_REL)).href;
  const code = `import * as c from ${JSON.stringify(url)};
const safe = (t) => { try { return c.lastSummary(t); } catch (e) { return 'THREW ' + e.message; } };
const log = 'All 3 stages passed in 12s.\\nx\\nAll 4 stages passed in 9s.\\ny';
console.log(JSON.stringify({ flags: c.SUMMARY_LINE.flags, last: [safe(log), safe(log)], none: safe('no summary\\n') }));`;
  const res = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', env: hermeticEnv(cleanup, { HARNESS_BINDINGS: file }) });
  assert.strictEqual(res.status, 0, res.stderr);
  const got = JSON.parse(res.stdout);
  assert.strictEqual(got.flags, 'm', 'the bound SUMMARY_LINE kept g: this test no longer covers a non-global one');
  assert.deepStrictEqual(got.last, ['All 4 stages passed in 9s.', 'All 4 stages passed in 9s.'], 'the last summary, twice');
  assert.strictEqual(got.none, null);
});

test('the AUDITOR_SOURCE rebound alone fails the [B] AUDITOR_SOURCE test', () => {
  const { res, out } = reboundRun(installOnly('AUDITOR_SOURCE'));
  assert.notStrictEqual(res.status, 0, 'the suite still passed');
  assert.match(out, /^not ok \d+ - \[B\] the core's AUDITOR_SOURCE takes AUDITOR_EXAMPLE/m);
});

test('a suite run with GIT_DIR and GIT_INDEX_FILE set (as inside a git hook) leaves that repo untouched', () => {
  const decoy = tmp('unit-record-decoy-');
  cleanup.push(decoy);
  git(decoy, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(decoy, 'f.txt'), 'x\n');
  git(decoy, 'add', '.');
  git(decoy, 'commit', '-q', '-m', 'base');
  const snapshot = () => ({
    log: git(decoy, 'log', '--all', '--format=%H'),
    branches: git(decoy, 'branch', '--format=%(refname)'),
    status: git(decoy, 'status', '--porcelain'),
  });
  const before = snapshot();
  const res = runSuite(SCRIPTS, cleanup, {
    GIT_DIR: path.join(decoy, '.git'),
    GIT_WORK_TREE: decoy,
    GIT_INDEX_FILE: path.join(decoy, '.git', 'index'),
  });
  const out = res.stdout + res.stderr;
  assert.strictEqual(tapCount(out, 'pass'), EXPECTED_TESTS, out.slice(-1500));
  assert.deepStrictEqual(snapshot(), before, 'the suite wrote into the repository named by GIT_DIR');
});

for (const dir of cleanup) fs.rmSync(dir, { recursive: true, force: true });

console.log(`\nPassed: ${passed}`);
console.log(`Failed: ${failed}`);
process.exit(failed > 0 ? 1 : 0);
