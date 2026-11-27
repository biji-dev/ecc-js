/**
 * Tests for the harness-bootstrap harness-due template (skills/harness-bootstrap/templates/scripts):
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
const TEST_REL = path.join('lib', 'harness-due-core.test.mjs');
const CORE_REL = path.join('lib', 'harness-due-core.mjs');
const CLI_REL = 'harness-due.mjs';
const GATHER_REL = path.join('lib', 'retro-gather.mjs');

// The number of tests in the shipped suite. Adding or removing a test changes this on purpose.
const EXPECTED_TESTS = 76;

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

/** Env with a fresh HOME, no GIT_* variable, no HARNESS_HOME, no global git config and no bindings file (HARNESS_BINDINGS=off). */
function hermeticEnv(cleanup, extra = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key];
  delete env.HARNESS_HOME;
  env.HOME = tmp('harness-due-suite-home-');
  env.GIT_CONFIG_GLOBAL = os.devNull;
  env.GIT_CONFIG_NOSYSTEM = '1';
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

const cleanup = [];

/** Copy the shipped scripts, apply a one-line mutation to the core (or `fileRel`), and assert the suite fails. */
function mutantFails(name, needle, replacement, fileRel = CORE_REL) {
  test(`mutant: ${name} makes the suite fail`, () => {
    const copy = tmp('harness-due-mutant-');
    cleanup.push(copy);
    fs.cpSync(SCRIPTS, copy, { recursive: true });
    const filePath = path.join(copy, fileRel);
    const before = fs.readFileSync(filePath, 'utf8');
    const mutated = before.replace(needle, replacement);
    assert.notStrictEqual(mutated, before, 'the mutation did not apply');
    fs.writeFileSync(filePath, mutated);
    const res = runSuite(copy, cleanup);
    const out = res.stdout + res.stderr;
    assert.notStrictEqual(res.status, 0, 'the mutant suite still passed');
    assert.ok(tapCount(out, 'fail') > 0, out.slice(-800));
  });
}

console.log('\nharness-bootstrap harness-due template');

test('the shipped harness-due suite passes with the pinned test count', () => {
  const res = runSuite(SCRIPTS, cleanup);
  const out = res.stdout + res.stderr;
  assert.strictEqual(res.status, 0, out.slice(-1500));
  assert.strictEqual(tapCount(out, 'fail'), 0, out.slice(-1500));
  assert.strictEqual(tapCount(out, 'pass'), EXPECTED_TESTS);
  assert.strictEqual(tapCount(out, 'tests'), EXPECTED_TESTS);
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
  const copy = tmp('harness-due-rebound-');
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
    const dir = tmp('harness-due-bindings-');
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

// PHASE_OF is read through b() (DEC-80): bound in harness.json as a RegExp, null or {match, phase}; a function form
// stays code, a text rewrite, with the suite's own [B] block (how the fixtures spell a row id, and an example of
// the phase PHASE_OF gives one).
const DUE_CORE = path.join('lib', 'harness-due-core.mjs');
const DUE_TEST = path.join('lib', 'harness-due-core.test.mjs');
const PHASE_OF_LINE = "export const PHASE_OF = b('harness-due-core', 'PHASE_OF', /^([A-Za-z]+-?\\d+)[-.]\\w/);";
const INSTALL_REWRITES = [
  [DUE_CORE, PHASE_OF_LINE, 'export const PHASE_OF = (id) => /^(M\\d+)\\.\\d/.exec(id)?.[1] ?? null;'],
  [DUE_TEST, "const ROW = (p, n) => `P${p}-${String(n).padStart(2, '0')}`;", 'const ROW = (p, n) => `M${p}.${n}`;'],
  [DUE_TEST, "const PHASE_EXAMPLE = [ROW(2, 16), 'P2'];", "const PHASE_EXAMPLE = [ROW(2, 16), 'M2'];"],
];
// The template's own REPORTS and CADENCE: a binding replaces the whole object, so a test that changes one kind
// binds the rest as the template has them. v14 (DEC-28): no retro report by default; an install that keeps the
// committed digest binds its path, as RETRO_REPORT here.
const TEMPLATE_REPORTS = {
  preflight: 'docs/harness/reports/preflight-<phase>.md',
  sweep: 'docs/harness/reports/sweep-<date>.md',
  retro: null,
  hygiene: 'docs/harness/reports/hygiene-<date>.md',
};
const RETRO_REPORT = 'docs/harness/reports/retro-<week>.md';
const TEMPLATE_CADENCE = { sweep: { days: 7, landings: 5 }, retro: { days: 7, landings: null }, hygiene: { days: 14, landings: 5 } };
/** A bindings file that binds only these harness-due-core names. */
const dueBindings = (names) => ({ schema: 1, project: 'ledger', bindings: { 'harness-due-core': names } });

test('the shipped suite passes with every binding rebound as an install binds them', () => {
  const { res, out } = reboundRun(INSTALL_BINDINGS, INSTALL_REWRITES);
  const failing = out.match(/^not ok .*$/gm) ?? [];
  assert.strictEqual(res.status, 0, `rebound: ${failing.length} failing, first: ${failing.slice(0, 3).join(' | ')}\n${out.slice(-1200)}`);
  assert.strictEqual(tapCount(out, 'fail'), 0, out.slice(-1200));
  assert.strictEqual(tapCount(out, 'pass'), EXPECTED_TESTS);
  assert.strictEqual(tapCount(out, 'tests'), EXPECTED_TESTS);
});

/** What the shipped suite no longer pins (it reads the bound values): the template's own, read from its core. */
function checkDefaults(scriptsDir) {
  const url = pathToFileURL(path.join(scriptsDir, CORE_REL)).href;
  const code = `import * as c from ${JSON.stringify(url)};
console.log(JSON.stringify({
  main: c.MAIN,
  log: c.LOG,
  followUps: c.FOLLOW_UPS,
  registry: c.REGISTRY,
  reports: c.REPORTS,
  phases: ['P2-16', 'EP-27.04', 'p3-12a', 'T-DATA-037', 'CR-021', 'P2'].map((id) => c.phaseOf(id)),
  cadence: c.CADENCE,
  kinds: c.KINDS,
  stateDir: c.STATE_DIR,
  owed: c.OWED_DAYS,
  digestLines: c.DIGEST_LINES,
  liveRef: [c.LIVE_REF, c.liveRef({}), c.liveRef({ HARNESS_LIVE_REF: 'deploy' })],
  gone: ['VALVE_ITEMS', 'VALVE_DAYS', 'valve', 'HOLD_COMMAND'].filter((k) => k in c),
  split: c.SPLIT_LINES,
  commands: { sweep: c.COMMANDS.sweep, retro: c.COMMANDS.retro, hygiene: c.COMMANDS.hygiene, p3: c.COMMANDS.p3 ?? null, proposals: c.COMMANDS.proposals ?? null },
  disk: c.DISK_MIN_GB,
  idle: c.WORKTREE_IDLE_HOURS,
  rebuildable: ['node_modules/', 'dist', '.next/', 'coverage', '.husky/_', '.DS_Store', 'x.tsbuildinfo', '.env.local', 'src/'].map((p) => c.REBUILDABLE.test(p)),
  shareMax: c.HARNESS_SHARE_MAX,
}));`;
  const res = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', env: hermeticEnv(cleanup) });
  assert.strictEqual(res.status, 0, res.stderr);
  const got = JSON.parse(res.stdout);
  assert.strictEqual(got.main, 'main', 'the template MAIN');
  assert.strictEqual(got.log, 'docs/harness/log.md', 'the template LOG');
  assert.strictEqual(got.followUps, 'docs/harness/follow-ups.md', 'the template FOLLOW_UPS');
  assert.strictEqual(got.registry, '.claude/registry.md', 'the template REGISTRY');
  assert.deepStrictEqual(got.reports, TEMPLATE_REPORTS, 'the template REPORTS');
  assert.deepStrictEqual(got.phases, ['P2', 'EP-27', 'p3', null, null, null], 'the template PHASE_OF');
  assert.deepStrictEqual(got.cadence, TEMPLATE_CADENCE, 'the template CADENCE');
  assert.deepStrictEqual(got.kinds, ['preflight', 'sweep', 'retro', 'hygiene', 'disk', 'worktrees'], 'the template KINDS');
  assert.strictEqual(got.stateDir, 'docs/plans', 'the template STATE_DIR');
  assert.strictEqual(got.owed, 3, 'the template OWED_DAYS');
  assert.strictEqual(got.digestLines, 5, 'the template DIGEST_LINES');
  assert.deepStrictEqual(got.liveRef, [null, null, 'deploy'], 'the template LIVE_REF: unbound, and the env var HARNESS_LIVE_REF names it');
  assert.deepStrictEqual(got.gone, [], 'the valve is gone: no VALVE_ITEMS, VALVE_DAYS, valve or HOLD_COMMAND');
  assert.strictEqual(got.split, 10000, 'the template SPLIT_LINES');
  assert.deepStrictEqual(
    got.commands,
    {
      sweep: "once the product queue is empty: write the sweep report in the background (a Sonnet runner, harness-bootstrap's reference/sweep.md); it rides in the next unit's land commit",
      retro: "once the product queue is empty: node scripts/retro.mjs in the background; the report rides in the next unit's land commit",
      hygiene: "once the product queue is empty: write the hygiene report in the background (harness-bootstrap's reference/hygiene.md); it rides in the next unit's land commit",
      p3: null,
      proposals: null,
    },
    'the template COMMANDS for the reports',
  );
  assert.strictEqual(got.disk, 10, 'the template DISK_MIN_GB');
  assert.strictEqual(got.idle, 6, 'the template WORKTREE_IDLE_HOURS');
  assert.deepStrictEqual(got.rebuildable, [true, true, true, true, true, true, true, false, false], 'the template REBUILDABLE');
  assert.strictEqual(got.shareMax, 0.15, 'the template HARNESS_SHARE_MAX');
}

test('the template core ships its default bindings', () => {
  checkDefaults(SCRIPTS);
});

test('mutant: a template OWED_DAYS of 4 fails the defaults check', () => {
  const copy = tmp('harness-due-defaults-');
  cleanup.push(copy);
  fs.cpSync(SCRIPTS, copy, { recursive: true });
  const corePath = path.join(copy, CORE_REL);
  const before = fs.readFileSync(corePath, 'utf8');
  assert.strictEqual(before.split("b('harness-due-core', 'OWED_DAYS', 3)").length - 1, 1);
  fs.writeFileSync(corePath, before.replace("b('harness-due-core', 'OWED_DAYS', 3)", "b('harness-due-core', 'OWED_DAYS', 4)"));
  assert.throws(() => checkDefaults(copy), /OWED_DAYS/);
});

/** The template with only these bindings and rewrites changed: the shipped suite must pass, with its pinned count. */
function passesRebound(bindings, rewrites = []) {
  const { res, out } = reboundRun(bindings, rewrites);
  const failing = out.match(/^not ok .*$/gm) ?? [];
  assert.strictEqual(res.status, 0, `rebound: ${failing.length} failing, first: ${failing.slice(0, 3).join(' | ')}\n${out.slice(-1200)}`);
  assert.strictEqual(tapCount(out, 'fail'), 0, out.slice(-1200));
  assert.strictEqual(tapCount(out, 'pass'), EXPECTED_TESTS);
  assert.strictEqual(tapCount(out, 'tests'), EXPECTED_TESTS);
}

test('the shipped suite passes for an install that keeps the committed retro report (REPORTS.retro bound)', () => {
  passesRebound(dueBindings({ REPORTS: { ...TEMPLATE_REPORTS, retro: RETRO_REPORT } }));
});

test('the shipped suite passes with a harness share cap of 40%', () => {
  passesRebound(dueBindings({ HARNESS_SHARE_MAX: 0.4 }));
});

test('the shipped suite passes with a sweep cadence of 14 days, whose fixture dates run into the next month', () => {
  passesRebound(dueBindings({ CADENCE: { ...TEMPLATE_CADENCE, sweep: { days: 14, landings: 5 } } }));
});

// An install with no phases: PHASE_OF gives none, so no preflight is ever due. The report path may stay bound or be null.
const NO_PHASES = [
  [DUE_CORE, PHASE_OF_LINE, 'export const PHASE_OF = () => null;'],
  [DUE_TEST, "const PHASE_EXAMPLE = [ROW(2, 16), 'P2'];", 'const PHASE_EXAMPLE = [ROW(2, 16), null];'],
];

test('the shipped suite passes for an install with no phases and no preflight report bound', () => {
  passesRebound(dueBindings({ REPORTS: { ...TEMPLATE_REPORTS, preflight: null } }), NO_PHASES);
});

test('the shipped suite passes for an install with no phases and a preflight report path still bound', () => {
  passesRebound(null, NO_PHASES);
});

// DEC-80: the same two installs bound in harness.json alone, no code edit to the core
const NO_PHASE_EXAMPLE = [DUE_TEST, "const PHASE_EXAMPLE = [ROW(2, 16), 'P2'];", 'const PHASE_EXAMPLE = [ROW(2, 16), null];'];

test('the shipped suite passes for an install whose harness.json binds PHASE_OF to null (no phases)', () => {
  passesRebound(dueBindings({ PHASE_OF: null }), [NO_PHASE_EXAMPLE]);
});

test('the shipped suite passes for an install whose harness.json binds PHASE_OF to {match, phase}', () => {
  passesRebound(dueBindings({ PHASE_OF: { match: { re: '^M(\\d+)\\.\\d' }, phase: 'M$1' } }), INSTALL_REWRITES.filter(([rel]) => rel === DUE_TEST));
});

test('the core\'s PHASE_OF rebound alone fails the [B] PHASE_OF test', () => {
  const only = INSTALL_REWRITES.filter(([rel, needle]) => rel === DUE_CORE && needle.startsWith('export const PHASE_OF'));
  assert.strictEqual(only.length, 1);
  const { res, out } = reboundRun(null, only);
  assert.notStrictEqual(res.status, 0, 'the suite still passed');
  assert.match(out, /^not ok \d+ - \[B\] PHASE_OF gives PHASE_EXAMPLE its phase/m);
});

mutantFails('blocking a phase that a merge already opened', 'const opens = rows === 0 && merged === 0;', 'const opens = rows === 0;');
mutantFails('matching a preflight report by case', '.some((r) => path.posix.basename(r.rel).toLowerCase() === want)', '.some((r) => path.posix.basename(r.rel) === want)');
mutantFails('counting landings from the log rows alone', 'const landings = Math.max(after(landed), after(merged));', 'const landings = after(landed);');
mutantFails('counting a harness unit\'s log row as a landing', 'records.filter((r) => !isHarnessUnit(r.id)).map((r) => r.landed)', 'records.map((r) => r.landed)');
mutantFails('counting a harness branch\'s merge as a landing', '(f.merges ?? []).filter((m) => !isHarnessMerge(m.subject)).map((m) => m.t)', '(f.merges ?? []).map((m) => m.t)');
mutantFails('running the cadences in the foundation stage', "if (stage !== 'foundation') return [];", 'return [];');
mutantFails('reading no stage from the manifest', 'stage: readJson(path.join(top, MANIFEST))?.stage ?? null,', 'stage: null,', CLI_REL);
mutantFails('taking a dirty worktree for residue', 'w.merged && w.own && w.clean)', 'w.merged && w.own)');
mutantFails('taking a branch with no commits of its own for residue', 'w.merged && w.own && w.clean)', 'w.merged && w.clean)');
mutantFails('losing an ignored file that is not rebuildable', '.every((p) => rebuildable.test(p))', '.every(() => true)');
mutantFails('counting an ignored link as a file it would lose', ".filter((p) => !isLink(path.join(w.path, p.replace(/\\/$/, ''))))", '', CLI_REL);
mutantFails('reading a fast-forwarded branch as one cut and never started', 'const own = merged && (!mainline.has(w.head) || moved);', 'const own = merged && !mainline.has(w.head);', CLI_REL);
mutantFails('moving a seen week backward', "if (!(typeof out[project] === 'string' && out[project] >= week)) out[project] = week;", 'out[project] = week;');
mutantFails('ignoring a report no commit holds yet', 'return time === null ? [] : [{ rel: r.rel, time, pending: true }];', 'return [];', CLI_REL);
mutantFails("counting a landed branch's merge of the mainline as a landing", "'--merges', '--first-parent', ", "'--merges', ", CLI_REL);
mutantFails('rounding the oldest undeployed land up instead of down', 'Math.floor((now - Math.min(...t)) / DAY)', 'Math.round((now - Math.min(...t)) / DAY)');
mutantFails('leaving --no-show-signature off the undeployed lands\' log', "['log', '--no-show-signature', '--merges', '--first-parent', '--format=%ct', ", "['log', '--merges', '--first-parent', '--format=%ct', ", CLI_REL);
mutantFails('reading a line that is no commit time as one', '/^\\d+$/.test(line.trim())', 'true');
mutantFails('not counting a line that is no commit time', 'else unparsed += 1;', '');
mutantFails('dating a line not committed yet by the time of the blame', 'committed ? time : null', 'time', GATHER_REL);
mutantFails('counting every merge subject as naming a function-bound phase', '.some((token) => phaseOf(token, pattern)?.toLowerCase() === phase.toLowerCase())', '.some(() => true)');
mutantFails('reading only separator-joined words of a merge subject as ids', 'const ID_TOKEN = /[A-Za-z0-9](?:[A-Za-z0-9._-]*[A-Za-z0-9])?/g;', 'const ID_TOKEN = /[A-Za-z0-9]+(?:[-.][A-Za-z0-9]+)+/g;');
mutantFails('exiting 0 when the claim is blocked', 'if (blocking) process.exitCode = 1;', '', CLI_REL);
mutantFails('letting the inbox change the exit code', 'if (blocking) process.exitCode = 1;', 'if (blocking || inboxLines(registryText).length) process.exitCode = 1;', CLI_REL);
mutantFails('reading the registry of the linked worktree instead of the main checkout', 'readRegistry(mainTop)', 'readRegistry(top)', CLI_REL);
const INBOX_AT = '    ...inbox,\n';
const REPORT_AT = '    ...reports.map((i) => `REPORT ${i.kind} — ${i.why} — ${i.command}`),\n';
const LINES_BLOCK = (text) => text.slice(text.indexOf(INBOX_AT), text.indexOf(REPORT_AT) + REPORT_AT.length);
const DUE_CORE_TEXT = fs.readFileSync(path.join(SCRIPTS, CORE_REL), 'utf8');
mutantFails('printing the inbox after the due lines', LINES_BLOCK(DUE_CORE_TEXT), LINES_BLOCK(DUE_CORE_TEXT).replace(INBOX_AT, '') + INBOX_AT);
mutantFails('printing the inbox before the owed lines', '    ...owed.map((o) => `OWED ${o.id} since ${o.since} — ${o.what}`),\n    ...inbox,\n', '    ...inbox,\n    ...owed.map((o) => `OWED ${o.id} since ${o.since} — ${o.what}`),\n');
mutantFails('owing a row at OWED_DAYS, not past it', 'now - r.at > days * DAY', 'now - r.at >= days * DAY');
mutantFails('counting a housekeeping line as unread', 'const n = items.length;', 'const n = items.length + housekeeping.length;');
mutantFails('making a product claim wait for the product units', 'if (claim === null || owner || !isHarnessId(claim)) return null;', 'if (claim === null || owner) return null;');
mutantFails('making a harness claim wait past the owner\'s word', 'if (claim === null || owner || !isHarnessId(claim)) return null;', 'if (claim === null || !isHarnessId(claim)) return null;');
mutantFails('waiting for a product unit that is only parked', 'const parked = parkedUnits(registryText).map((p) => p.unit);', 'const parked = [];');
mutantFails('waiting for the mainline row of the active table', "      .filter((row) => /^[1-9]\\d*$/.test(String(row[0] ?? '').replace(/\\s/g, '')))\n      .map((row) => row[unit] ?? '');", "      .map((row) => row[unit] ?? '');");
mutantFails('waiting for a harness unit', " && !isHarnessId(id)", '');
mutantFails('printing a line that does not block with a claim', 'items.filter((i) => i.blocking).map(dueLine)', 'items.map(dueLine)');
mutantFails('printing the whole report with a claim', 'args.claim === null ? formatDue(', 'true ? formatDue(', CLI_REL);
mutantFails('dropping the owner\'s word from the facts', 'owner: args.owner,', 'owner: false,', CLI_REL);
mutantFails('printing the disk check as a DUE line', 'const due = items.filter((i) => !REPORT_KINDS.includes(i.kind) && !HOUSEKEEPING.includes(i.kind));', 'const due = items.filter((i) => !REPORT_KINDS.includes(i.kind));');
mutantFails('counting docs and tests as production lines', '.filter((f) => production(f.path))', '.filter(() => true)');
mutantFails('splitting at the cap, not past it', 'return n > cap ? [', 'return n >= cap ? [');
mutantFails('dating a decision row by its Date cell alone', 'if (Number.isFinite(t)) rowTimes.set(key, t);', '', CLI_REL);
mutantFails('reading no last read of the digest', 'lastRead: lastReadOf(readJson(readFile), project),', 'lastRead: null,', CLI_REL);
mutantFails('reading the active table as the parked one', "registryTable(registryText, 'parked');", "registryTable(registryText, 'active');");
mutantFails('reading the rows outside the markers', 'else if (on && row) rows.push(line);', 'else if (row) rows.push(line);');
mutantFails('naming a worktree that a parked row names', "['parked', () => true]", "['parked', () => false]");
mutantFails('naming a worktree that a held row names', "['active', (row) =>", "['activ', (row) =>");
mutantFails('dropping the table header right above the begin marker', 'if (run && run.length > 1 && SEPARATOR.test(run.at(-1))) above = run.at(-2);', '');
mutantFails('reading a held row number with a space in it as no row', "/^[1-9]\\d*$/.test((row[0] ?? '').replace(/\\s/g, ''))", "/^[1-9]\\d*$/.test(row[0] ?? '')");
mutantFails('missing the worktree the guard reads in a row with an escaped pipe','.flatMap((l) => [cellsOf(l), guardCellsOf(l)])', '.map(cellsOf)');
mutantFails('comparing the worktrees a row names as written, not as real paths', '{ text: registryText, root: mainTop, real }', '{ text: registryText, root: mainTop }', CLI_REL);
// v14: the ready-row wait and the budget (DEC-23, DEC-27), the daily note's alarms (W1.1) and the harness directory.
mutantFails('letting a harness claim start while a product row is ready', 'if (ready === 0) return null;', 'return null;');
mutantFails('counting a held or parked unit as ready', '!taken.has(id) && ', '');
mutantFails('making a harness claim wait for a ready row or the budget past the owner\'s word', 'claim !== null && !owner && isHarnessId(claim)', 'claim !== null && isHarnessId(claim)');
// DEC-35 (F-1, F-3, F-4): a harness id is any id whose first segment is harness; the share is in dollars only, and unknown when a
// note gives one of the two.
mutantFails('reading harness/_probe as a product id (a letter or digit wanted after the slash)', 'const isHarnessId = (id) =>', 'const isHarnessId = isHarnessUnit; const wider = (id) =>');
mutantFails('falling back to the hours\' harness.share when no note gives dollars', '  if (measured === 0 || spend <= 0) return null;', "  if (measured === 0 || spend <= 0) { const s = (notes ?? []).filter(isObject).map((n) => n.harness?.share).filter(finite); return s.length ? { share: s.reduce((a, v) => a + v, 0) / s.length, notes: s.length } : null; }");
mutantFails('skipping a note with one of the two null', '    if (h === null || s === null) return null;', '    if (h === null || s === null) continue;');
mutantFails('leaving the budget out of --json', 'readyRows, budget: share, alarms }', 'readyRows, alarms }', CLI_REL);
mutantFails('stopping a harness claim at the cap, not over it', 'share.share <= max', 'share.share < max');
mutantFails('reading a baseline flag of the daily note as an alarm', "f.kind === 'alarm' && ", '');
mutantFails('reading the harness directory past --home', "if (home) return path.join(path.resolve(home), '.agents', 'harness');", '');
mutantFails('budgeting from every daily note, not the last 7 days', 'noteDates(names, now, 7)', 'noteDates(names, now)', CLI_REL);
mutantFails('reading the oldest daily note for the alarms', 'noteDates(names, now)[0]', 'noteDates(names, now).at(-1)', CLI_REL);

test('the daily notes are filed under the bindings\' project: an install-bound suite fails when the CLI files them under the directory name', () => {
  const { res, out } = reboundRun(INSTALL_BINDINGS, [...INSTALL_REWRITES, [CLI_REL, 'boundProject() ?? project', 'project']]);
  assert.notStrictEqual(res.status, 0, 'the suite still passed');
  assert.match(out, /^not ok \d+ - the wrapper: the newest daily note's alarms print/m);
});

test('the shipped suite never skips: bound to no preflight and a 72 h idle time it still passes with skipped 0 and todo 0', () => {
  const { res, out } = reboundRun(dueBindings({ REPORTS: { ...TEMPLATE_REPORTS, preflight: null }, WORKTREE_IDLE_HOURS: 72 }));
  assert.strictEqual(res.status, 0, out.slice(-1500));
  assert.strictEqual(tapCount(out, 'skipped'), 0, out.slice(-800));
  assert.strictEqual(tapCount(out, 'todo'), 0, out.slice(-800));
  assert.strictEqual(tapCount(out, 'pass'), EXPECTED_TESTS);
});

test('the COMMANDS defaults cite the references that hold the procedures, not skills nothing generates', () => {
  const text = fs.readFileSync(path.join(SCRIPTS, CORE_REL), 'utf8');
  const block = /^export const COMMANDS = b\('harness-due-core', 'COMMANDS', \{\n([\s\S]*?)^\}\);/m.exec(text);
  assert.ok(block, 'no COMMANDS block in the core');
  const lines = block[1].split('\n');
  const line = (kind) => lines.find((l) => l.trim().startsWith(`${kind}:`)) ?? '';
  for (const word of ['phase-preflight', 'workstream-sweep', 'task-runner']) assert.ok(!block[1].includes(word), `COMMANDS still names ${word}`);
  for (const [kind, reference] of [['preflight', 'preflight'], ['sweep', 'sweep'], ['hygiene', 'hygiene'], ['inbox', 'runner']]) {
    assert.ok(line(kind).includes(`harness-bootstrap\\'s reference/${reference}.md`), `COMMANDS.${kind} does not cite reference/${reference}.md: ${line(kind)}`);
  }
  assert.ok(line('inbox').includes('<unit>'), `COMMANDS.inbox does not name the unit it resumes: ${line('inbox')}`);
  assert.match(text, /bind each one to the project's own skill/, 'the comment does not say to bind each to the project\'s own skill');
});

test('CLI smoke: claiming the first row of a phase with no preflight report exits 1 and names the report', () => {
  const repo = tmp('harness-due-cli-');
  cleanup.push(repo);
  const env = hermeticEnv(cleanup, { GIT_AUTHOR_DATE: '2026-10-20T10:00:00Z', GIT_COMMITTER_DATE: '2026-10-20T10:00:00Z' });
  const git = (args) => {
    const r = spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, env, encoding: 'utf8' });
    assert.strictEqual(r.status, 0, r.stderr);
  };
  git(['init', '-q', '-b', 'main']);
  fs.mkdirSync(path.join(repo, 'docs', 'harness'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'docs', 'harness', 'log.md'), '| Unit · Mode · Type · Tier | Elapsed (work) | Cost |\n|---|---|---|\n| P1-01 · plan · Code · Small | 60m | $1 |\n');
  git(['add', '.']);
  git(['commit', '-q', '-m', 'log']);
  const res = spawnSync(process.execPath, [path.join(SCRIPTS, CLI_REL), '--claim', 'P2-01', '--home', repo, '--now', '2026-10-21T10:00:00Z'], { cwd: repo, encoding: 'utf8', env });
  assert.strictEqual(res.status, 1, res.stdout + res.stderr);
  assert.match(res.stdout, /^DUE preflight P2 — no report at docs\/harness\/reports\/preflight-P2\.md, and P2-01 opens the phase: the claim waits for it — /m);
});

/** A temp repository with one commit of `files` at `date`, and a runner of the CLI in it with a temp --home. */
function cliRepo(files, date) {
  const repo = tmp('harness-due-cli-');
  const home = tmp('harness-due-cli-home-');
  cleanup.push(repo, home);
  const env = hermeticEnv(cleanup, { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date });
  const git = (args) => {
    const r = spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, env, encoding: 'utf8' });
    assert.strictEqual(r.status, 0, r.stderr);
  };
  git(['init', '-q', '-b', 'main']);
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), text);
  }
  git(['add', '.']);
  git(['commit', '-q', '-m', 'start']);
  const run = (...args) => spawnSync(process.execPath, [path.join(SCRIPTS, CLI_REL), '--home', home, ...args], { cwd: repo, encoding: 'utf8', env });
  return { repo, home, run };
}

const SMOKE_LOG = '| Unit · Mode · Type · Tier | Elapsed (work) | Cost |\n|---|---|---|\n| P1-01 · plan · Code · Small | 60m | $1 |\n';

test('CLI: a due sweep, retro or hygiene report names its command after `once the product queue is empty: `', () => {
  const { run } = cliRepo({ 'docs/harness/log.md': SMOKE_LOG }, '2026-10-20T10:00:00Z');
  const out = run('--now', '2026-11-05T10:00:00Z').stdout;
  for (const kind of ['sweep', 'hygiene']) assert.match(out, new RegExp(`^REPORT ${kind} — .* — once the product queue is empty: `, 'm'), kind);
});

test('CLI: --digest-read records the read, and the next run shows DIGEST 0 unread', () => {
  const { repo, home, run } = cliRepo({ 'docs/harness/log.md': SMOKE_LOG }, '2026-10-20T10:00:00Z');
  const now = '2026-10-21T10:00:00.000Z';
  const first = run('--now', now);
  assert.strictEqual(first.status, 0, first.stdout + first.stderr);
  assert.match(first.stdout, /^DIGEST 1 unread since never$/m);
  assert.match(first.stdout, /^DIGEST merged P1-01 2026-10-20$/m);
  const read = run('--digest-read', '--now', now);
  assert.strictEqual(read.status, 0, read.stderr);
  assert.match(read.stdout, /has read the digest at 2026-10-21T10:00:00\.000Z/);
  const file = path.join(home, '.agents', 'harness', 'digest-read.json');
  assert.deepStrictEqual(JSON.parse(fs.readFileSync(file, 'utf8')), { [path.basename(repo)]: now });
  const second = run('--now', now);
  assert.strictEqual(second.status, 0, second.stderr);
  assert.match(second.stdout, /^DIGEST 0 unread since 2026-10-21T10:00:00\.000Z$/m);
  assert.doesNotMatch(second.stdout, /^DIGEST merged/m);
});

test('CLI: an open follow-up the owner supplies, past OWED_DAYS, is the first line; a fixed one and a young one are not', () => {
  const followUps = [
    '| # | Sev | What | Status |',
    '|---|---|---|---|',
    '| FU-1 | P2 | Owner supplies: the sandbox account id | open |',
    '| FU-2 | P2 | Owner decides: which plan tier | fixed |',
    '',
  ].join('\n');
  const { run } = cliRepo({ 'docs/harness/log.md': SMOKE_LOG, 'docs/harness/follow-ups.md': followUps }, '2026-10-15T10:00:00Z');
  const res = run('--now', '2026-10-21T10:00:00Z');
  assert.strictEqual(res.status, 0, res.stdout + res.stderr);
  assert.strictEqual(res.stdout.split('\n')[0], 'OWED FU-1 since 2026-10-15 — the sandbox account id');
  assert.doesNotMatch(res.stdout, /^OWED FU-2/m);
  const young = run('--now', '2026-10-17T10:00:00Z');
  assert.strictEqual(young.status, 0, young.stderr);
  assert.doesNotMatch(young.stdout, /^OWED /m);
});

test('CLI: a report written in the background but not committed yet clears its REPORT line, as pending; none on disk, it prints', () => {
  const { repo, run } = cliRepo({ 'docs/harness/log.md': SMOKE_LOG }, '2026-10-20T10:00:00Z');
  const now = '2026-11-05T10:00:00Z';
  const due = run('--now', now);
  assert.strictEqual(due.status, 0, due.stdout + due.stderr);
  assert.match(due.stdout, /^REPORT sweep — /m);
  assert.match(due.stdout, /^REPORT hygiene — /m);
  // The report rides in the next unit's land commit: until then the file is on disk and in no commit.
  const file = path.join(repo, 'docs', 'harness', 'reports', 'sweep-2026-11-05.md');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '# Sweep\n');
  const stamp = new Date('2026-11-05T09:00:00Z');
  fs.utimesSync(file, stamp, stamp);
  const pending = run('--now', now);
  assert.strictEqual(pending.status, 0, pending.stdout + pending.stderr);
  assert.doesNotMatch(pending.stdout, /^REPORT sweep/m, 'an uncommitted report clears the line: the runner must not start the same report twice');
  assert.match(pending.stdout, /^REPORT hygiene — /m, 'only its own kind');
  // Its file time dates it, so the cadence counts from there: a week on, it is due again.
  assert.match(run('--now', '2026-11-13T10:00:00Z').stdout, /^REPORT sweep — /m);
  // A file that is not a report of the kind (the wrong name) clears nothing.
  fs.renameSync(file, path.join(repo, 'docs', 'harness', 'reports', 'sweep-notes.md'));
  assert.match(run('--now', now).stdout, /^REPORT sweep — /m);
});

test('CLI: a committed report rewritten and not committed yet is pending: its file time, not its commit, counts for the cadence', () => {
  const { repo, run } = cliRepo({ 'docs/harness/log.md': SMOKE_LOG }, '2026-11-04T00:00:00Z');
  const git = (date, ...args) => {
    const env = hermeticEnv(cleanup, { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date });
    const r = spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd: repo, env, encoding: 'utf8' });
    assert.strictEqual(r.status, 0, r.stderr);
  };
  const rel = 'docs/harness/reports/sweep-2026-11-05.md';
  const file = path.join(repo, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '# Sweep\n');
  git('2026-11-05T00:00:00Z', 'add', '.');
  git('2026-11-05T00:00:00Z', 'commit', '-q', '-m', 'sweep report');
  // Five product landings after the committed report.
  for (let hour = 1; hour <= 5; hour += 1) {
    const at = `2026-11-05T0${hour}:00:00Z`;
    git(at, 'checkout', '-q', '-b', `feat-${hour}`);
    fs.writeFileSync(path.join(repo, `feat-${hour}.txt`), 'x\n');
    git(at, 'add', '.');
    git(at, 'commit', '-q', '-m', `feat ${hour}`);
    git(at, 'checkout', '-q', 'main');
    git(at, 'merge', '-q', '--no-ff', '-m', `Merge branch 'feat-${hour}'`, `feat-${hour}`);
  }
  const now = '2026-11-05T07:00:00Z';
  const clean = run('--now', now);
  assert.strictEqual(clean.status, 0, clean.stdout + clean.stderr);
  assert.match(clean.stdout, /^REPORT sweep — .*5 landings since sweep-2026-11-05\.md/m, 'a clean committed report keeps its commit time');
  // The report is rewritten at 06:00 and rides in the next unit's land commit: after the landings, it is the newest report.
  fs.writeFileSync(file, '# Sweep, rewritten\n');
  const stamp = new Date('2026-11-05T06:00:00Z');
  fs.utimesSync(file, stamp, stamp);
  const rewritten = run('--now', now);
  assert.strictEqual(rewritten.status, 0, rewritten.stdout + rewritten.stderr);
  assert.doesNotMatch(rewritten.stdout, /^REPORT sweep/m, 'a rewrite of a committed report clears the line: the runner must not start the same report twice');
  // Staged, it is still pending.
  git('2026-11-05T06:30:00Z', 'add', rel);
  assert.doesNotMatch(run('--now', now).stdout, /^REPORT sweep/m, 'a staged rewrite is pending too');
});

// ---- v14: the daily note's alarms, the ready-row wait, the budget, the retro report, and `harness due`

const HARNESS = path.join(ROOT, 'skills', 'harness-bootstrap', 'runtime', 'harness.mjs');
const CLI_NOW = '2026-10-21T10:00:00Z';
const ALARM_FLAG = { measure: 'product.claim', value: 30, band: null, kind: 'alarm', cause: 'no product claim in 30 h', normal: false, evidence: [], measured: true };
const ALARM_OUT = /^ALARM product\.claim 30 — no product claim in 30 h$/m;

/** A temp harness directory holding one daily note per [project, date, note] (schema 1, the date filled in). */
function harnessDir(notes) {
  const dir = tmp('harness-due-harness-home-');
  cleanup.push(dir);
  for (const [project, date, note] of notes) {
    fs.mkdirSync(path.join(dir, 'daily', project), { recursive: true });
    fs.writeFileSync(path.join(dir, 'daily', project, `${date}.json`), JSON.stringify({ schema: 1, date, flags: [], ...note }));
  }
  return dir;
}

/** The CLI (or with `runtime`, `harness due`) in `repo` at CLI_NOW with no --home, its env hermetic plus `extra`. */
function runIn(repo, args, extra = {}, runtime = false) {
  const cmd = runtime ? [HARNESS, 'due'] : [path.join(SCRIPTS, CLI_REL)];
  return spawnSync(process.execPath, [...cmd, '--now', CLI_NOW, ...args], { cwd: repo, encoding: 'utf8', env: hermeticEnv(cleanup, extra) });
}

/** A bindings file with these top-level fields. */
function bindingsFile(data) {
  const dir = tmp('harness-due-cli-bindings-');
  cleanup.push(dir);
  const file = path.join(dir, 'harness.json');
  fs.writeFileSync(file, JSON.stringify({ schema: 1, ...data }));
  return file;
}

test('CLI: the newest daily note\'s alarms print as ALARM lines and in --json, read under HARNESS_HOME or --harness-home; never a stop', () => {
  const { repo } = cliRepo({ 'docs/harness/log.md': SMOKE_LOG }, '2026-10-20T10:00:00Z');
  const project = path.basename(repo);
  const home = harnessDir([[project, '2026-10-21', { flags: [ALARM_FLAG, { ...ALARM_FLAG, kind: 'baseline', measure: 'tests.fullMin' }] }], [project, '2026-10-19', { flags: [{ ...ALARM_FLAG, measure: 'older.alarm' }] }]]);
  const byEnv = runIn(repo, [], { HARNESS_HOME: home });
  assert.strictEqual(byEnv.status, 0, byEnv.stdout + byEnv.stderr);
  assert.match(byEnv.stdout, ALARM_OUT);
  assert.strictEqual(byEnv.stdout.split('\n').filter((l) => l.startsWith('ALARM')).length, 1, 'only the newest note, only its alarms');
  const byFlag = runIn(repo, ['--harness-home', home]);
  assert.strictEqual(byFlag.status, 0, byFlag.stderr);
  assert.match(byFlag.stdout, ALARM_OUT);
  assert.doesNotMatch(runIn(repo, []).stdout, /^ALARM/m, 'a fresh HOME holds no note');
  const json = JSON.parse(runIn(repo, ['--json'], { HARNESS_HOME: home }).stdout);
  assert.deepStrictEqual(json.alarms, [{ measure: 'product.claim', value: 30, cause: 'no product claim in 30 h', date: '2026-10-21' }]);
  const claim = runIn(repo, ['--claim', 'T-9'], { HARNESS_HOME: home });
  assert.strictEqual(claim.status, 0, claim.stdout + claim.stderr);
  assert.doesNotMatch(claim.stdout, /ALARM/, 'a claim hears only what blocks it');
  fs.writeFileSync(path.join(home, 'daily', project, '2026-10-21.json'), '{ not json');
  const invalid = runIn(repo, [], { HARNESS_HOME: home });
  assert.strictEqual(invalid.status, 0, invalid.stderr);
  assert.doesNotMatch(invalid.stdout, /^ALARM/m, 'an invalid newest note prints nothing, and the older one does not stand in');
});

test('CLI: the bindings\' project names the daily-note directory, not the checkout\'s name', () => {
  const { repo } = cliRepo({ 'docs/harness/log.md': SMOKE_LOG }, '2026-10-20T10:00:00Z');
  const home = harnessDir([['shop', '2026-10-21', { flags: [ALARM_FLAG] }]]);
  const bound = runIn(repo, ['--harness-home', home], { HARNESS_BINDINGS: bindingsFile({ project: 'shop' }) });
  assert.strictEqual(bound.status, 0, bound.stdout + bound.stderr);
  assert.match(bound.stdout, ALARM_OUT);
  assert.doesNotMatch(runIn(repo, ['--harness-home', home]).stdout, /^ALARM/m, 'unbound, the checkout\'s name: no note there');
  const unsafe = runIn(repo, ['--harness-home', home], { HARNESS_BINDINGS: bindingsFile({ project: '../shop' }) });
  assert.strictEqual(unsafe.status, 0, unsafe.stderr);
  assert.doesNotMatch(unsafe.stdout, /^ALARM/m, 'a project that is not one path segment falls back to the checkout\'s name');
});

const READY_REGISTRY = ['<!-- harness:ready -->', '| Unit | Plan |', '|---|---|', '| T-1 | docs/plans/plan.md |', '| harness/y | docs/plans/h.md |', '<!-- /harness:ready -->', ''].join('\n');

test('CLI: a harness claim waits while the registry\'s ready table holds a product row; --owner and a product claim do not; --json readyRows', () => {
  const bare = cliRepo({ 'docs/harness/log.md': SMOKE_LOG }, '2026-10-20T10:00:00Z');
  assert.strictEqual(JSON.parse(runIn(bare.repo, ['--json']).stdout).readyRows, null, 'no registry: null');
  const { repo } = cliRepo({ 'docs/harness/log.md': SMOKE_LOG, '.claude/registry.md': READY_REGISTRY }, '2026-10-20T10:00:00Z');
  const wait = runIn(repo, ['--claim', 'harness/x']);
  assert.strictEqual(wait.status, 1, wait.stdout + wait.stderr);
  assert.match(wait.stdout, /^WAIT harness\/x — a product row is ready \(T-1\) — product units come first/);
  assert.strictEqual(wait.stdout.split('\n').filter(Boolean).length, 1);
  const owner = runIn(repo, ['--claim', 'harness/x', '--owner']);
  assert.strictEqual(owner.status, 0, owner.stdout + owner.stderr);
  const product = runIn(repo, ['--claim', 'T-9']);
  assert.strictEqual(product.status, 0, product.stdout + product.stderr);
  assert.doesNotMatch(product.stdout, /^WAIT/m);
  assert.deepStrictEqual(JSON.parse(runIn(repo, ['--json']).stdout).readyRows, { ready: 1, ids: ['T-1'] });
});

test('CLI: a harness claim stops over 15% harness spend in the last 7 daily notes; --owner and a product claim do not', () => {
  const { repo } = cliRepo({ 'docs/harness/log.md': SMOKE_LOG }, '2026-10-20T10:00:00Z');
  const project = path.basename(repo);
  const note = (harness, spend) => ({ harness: { share: null, usd: harness, hours: null, opened: null, closed: null }, spend: { usd: spend, perUnit: null, meters: {} } });
  const under = harnessDir([[project, '2026-10-14', note(100, 100)], [project, '2026-10-21', note(5, 50)]]);
  assert.strictEqual(runIn(repo, ['--claim', 'harness/x', '--harness-home', under]).status, 0, 'a note 7 days back is out of the week: 10%');
  const over = harnessDir([[project, '2026-10-18', note(15, 50)], [project, '2026-10-21', note(5, 50)]]);
  const stop = runIn(repo, ['--claim', 'harness/x', '--harness-home', over]);
  assert.strictEqual(stop.status, 1, stop.stdout + stop.stderr);
  assert.strictEqual(stop.stdout, "BUDGET harness/x — harness spend 20% of the week's spend, over 15%\n");
  assert.strictEqual(runIn(repo, ['--claim', 'harness/x', '--harness-home', over, '--owner']).status, 0, '--owner');
  assert.strictEqual(runIn(repo, ['--claim', 'T-9', '--harness-home', over]).status, 0, 'a product claim');
});

test('CLI: no REPORT retro line by default (DEC-28); an install that binds REPORTS.retro still gets it', () => {
  const { repo } = cliRepo({ 'docs/harness/log.md': SMOKE_LOG }, '2026-10-20T10:00:00Z');
  const now = ['--now', '2026-11-05T10:00:00Z'];
  const plain = runIn(repo, now);
  assert.strictEqual(plain.status, 0, plain.stdout + plain.stderr);
  assert.match(plain.stdout, /^REPORT sweep — /m);
  assert.doesNotMatch(plain.stdout, /^REPORT retro/m);
  const bound = runIn(repo, now, { HARNESS_BINDINGS: bindingsFile({ project: 'ledger', bindings: { 'harness-due-core': { REPORTS: { ...TEMPLATE_REPORTS, retro: RETRO_REPORT } } } }) });
  assert.strictEqual(bound.status, 0, bound.stdout + bound.stderr);
  assert.match(bound.stdout, /^REPORT retro — /m);
});

test('harness due runs the script at the repository top with --harness-home <HARNESS_HOME>, unless the caller gives --home or --harness-home; --help exits 0', () => {
  const { repo } = cliRepo({ 'docs/harness/log.md': SMOKE_LOG }, '2026-10-20T10:00:00Z');
  const project = path.basename(repo);
  const home = harnessDir([[project, '2026-10-21', { flags: [ALARM_FLAG] }]]);
  const other = harnessDir([[project, '2026-10-21', { flags: [{ ...ALARM_FLAG, measure: 'other.alarm' }] }]]);
  fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
  const added = spawnSync(process.execPath, [HARNESS, 'due', '--now', CLI_NOW], { cwd: path.join(repo, 'src'), encoding: 'utf8', env: hermeticEnv(cleanup, { HARNESS_HOME: home }) });
  assert.strictEqual(added.status, 0, added.stdout + added.stderr);
  assert.match(added.stdout, ALARM_OUT, 'the --harness-home the command adds reads HARNESS_HOME\'s notes');
  // an explicit --home wins: the script reads <home>/.agents/harness, not HARNESS_HOME
  const chosen = tmp('harness-due-runtime-home-');
  cleanup.push(chosen);
  const chosenDaily = path.join(chosen, '.agents', 'harness', 'daily', project);
  fs.mkdirSync(chosenDaily, { recursive: true });
  fs.writeFileSync(path.join(chosenDaily, '2026-10-21.json'), JSON.stringify({ schema: 1, date: '2026-10-21', flags: [{ ...ALARM_FLAG, measure: 'chosen.alarm' }], harness: { share: null, usd: 30, hours: null, opened: null, closed: null }, spend: { usd: 100, perUnit: null, meters: {} } }));
  const byHome = runIn(repo, ['--home', chosen], { HARNESS_HOME: home }, true);
  assert.strictEqual(byHome.status, 0, byHome.stdout + byHome.stderr);
  assert.match(byHome.stdout, /^ALARM chosen\.alarm 30/m);
  assert.doesNotMatch(byHome.stdout, ALARM_OUT);
  const budget = runIn(repo, ['--home', chosen, '--claim', 'harness/x'], { HARNESS_HOME: home }, true);
  assert.strictEqual(budget.status, 1, 'the chosen home\'s 30% harness spend stops the claim through harness due');
  assert.strictEqual(budget.stdout, "BUDGET harness/x — harness spend 30% of the week's spend, over 15%\n");
  // the wrapper's argv: nothing added when either flag is there, in the `--x v` or the `--x=v` form
  const code = `import { dueArgs } from ${JSON.stringify(pathToFileURL(path.join(ROOT, 'skills', 'harness-bootstrap', 'runtime', 'commands', 'due.mjs')).href)};
console.log(JSON.stringify([[], ['--claim', 'harness/x'], ['--home', '/c'], ['--home=/c'], ['--harness-home', '/o'], ['--harness-home=/o', '--json']].map((a) => dueArgs(a, '/h')).concat([dueArgs(['--json'], null)])));`;
  const argv = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', env: hermeticEnv(cleanup) });
  assert.strictEqual(argv.status, 0, argv.stderr);
  assert.deepStrictEqual(JSON.parse(argv.stdout), [
    ['--harness-home', '/h'], ['--claim', 'harness/x', '--harness-home', '/h'], ['--home', '/c'], ['--home=/c'], ['--harness-home', '/o'], ['--harness-home=/o', '--json'], ['--json'],
  ]);
  const kept = runIn(repo, ['--harness-home', other], { HARNESS_HOME: home }, true);
  assert.strictEqual(kept.status, 0, kept.stdout + kept.stderr);
  assert.match(kept.stdout, /^ALARM other\.alarm 30/m);
  assert.doesNotMatch(kept.stdout, ALARM_OUT);
  const waiting = cliRepo({ '.claude/registry.md': READY_REGISTRY }, '2026-10-20T10:00:00Z');
  const blocked = runIn(waiting.repo, ['--claim', 'harness/x'], {}, true);
  assert.strictEqual(blocked.status, 1, 'the script\'s exit code passes through');
  const help = spawnSync(process.execPath, [HARNESS, 'due', '--help'], { cwd: os.tmpdir(), encoding: 'utf8', env: hermeticEnv(cleanup) });
  assert.strictEqual(help.status, 0, help.stderr);
  assert.match(help.stdout, /^usage: .*--harness-home <dir>/);
  assert.ok(!fs.readFileSync(path.join(ROOT, 'skills', 'harness-bootstrap', 'runtime', 'commands', 'due.mjs'), 'utf8').includes('NOT BUILT'));
});

const hasSshKeygen = spawnSync('ssh-keygen', ['-?'], { encoding: 'utf8' }).error === undefined;

/**
 * Signed merges past a live tag, in a repository whose config has log.showSignature=true (git then prints signature
 * lines ahead of each log record). The digest must count them and say nothing on stderr. The repository's own config
 * carries the setting: the CLI's git runs with no GIT_* variable, so GIT_CONFIG_* could not reach it. Run against the CLI
 * at `cli`, so a mutated copy can fail it.
 */
function signedMergesScenario(cli) {
  const { repo, home } = cliRepo({ 'docs/harness/log.md': SMOKE_LOG }, '2026-11-01T10:00:00Z');
  const keyDir = tmp('harness-due-key-');
  cleanup.push(keyDir);
  const key = path.join(keyDir, 'key');
  assert.strictEqual(spawnSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', key], { encoding: 'utf8' }).status, 0);
  fs.writeFileSync(path.join(keyDir, 'allowed'), `t@t ${fs.readFileSync(`${key}.pub`, 'utf8')}`);
  const date = '2026-11-04T10:00:00Z';
  const env = hermeticEnv(cleanup, { GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date });
  const git = (...args) => {
    const r = spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', ...args], { cwd: repo, env, encoding: 'utf8' });
    assert.strictEqual(r.status, 0, r.stderr);
    return r.stdout;
  };
  for (const [k, v] of [['gpg.format', 'ssh'], ['user.signingkey', `${key}.pub`], ['gpg.ssh.allowedSignersFile', path.join(keyDir, 'allowed')], ['log.showSignature', 'true']]) git('config', k, v);
  git('tag', 'live');
  git('checkout', '-q', '-b', 'feat-s');
  fs.writeFileSync(path.join(repo, 's.txt'), 's\n');
  git('add', '.');
  git('commit', '-q', '-S', '-m', 'feat s');
  git('checkout', '-q', 'main');
  git('merge', '-q', '--no-ff', '-S', '-m', "Merge branch 'feat-s'", 'feat-s');
  assert.doesNotMatch(git('log', '-1', '--format=%ct'), /^\d+\n$/, 'the repository config makes git print signature lines ahead of each record');
  const res = spawnSync(process.execPath, [cli, '--home', home, '--now', '2026-11-05T10:00:00Z'], { cwd: repo, env: { ...env, HARNESS_LIVE_REF: 'live' }, encoding: 'utf8' });
  assert.strictEqual(res.status, 0, res.stderr);
  assert.match(res.stdout, /^1 lands not deployed \(oldest 1 days\)$/m);
  assert.strictEqual(res.stderr, '');
}

if (hasSshKeygen) {
  test('CLI: signed merges under log.showSignature=true are counted as undeployed lands, with nothing on stderr', () => {
    signedMergesScenario(path.join(SCRIPTS, CLI_REL));
  });
  test('mutant: leaving --no-show-signature off the undeployed lands\' log makes the signed-merge scenario fail', () => {
    const copy = tmp('harness-due-cli-mutant-');
    cleanup.push(copy);
    fs.cpSync(SCRIPTS, copy, { recursive: true });
    const file = path.join(copy, CLI_REL);
    const needle = "['log', '--no-show-signature', '--merges', '--first-parent', '--format=%ct', ";
    const before = fs.readFileSync(file, 'utf8');
    assert.strictEqual(before.split(needle).length - 1, 1, `${needle} is not in ${CLI_REL} exactly once`);
    fs.writeFileSync(file, before.replace(needle, () => "['log', '--merges', '--first-parent', '--format=%ct', "));
    assert.throws(() => signedMergesScenario(file), 'the scenario still passed');
  });
} else {
  console.log('  - skipped the signed-merge cases: ssh-keygen is not installed, so there is no commit to sign (the CLI flag is unpinned on this machine)');
}

for (const dir of cleanup) fs.rmSync(dir, { recursive: true, force: true });

console.log(`\nPassed: ${passed}`);
console.log(`Failed: ${failed}`);
process.exit(failed > 0 ? 1 : 0);
