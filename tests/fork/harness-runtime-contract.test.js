/**
 * Tests that pin the harness v14 host runtime frame (skills/harness-bootstrap/runtime) as a contract
 * (biji-dev/ecc-js): the command table and a file per command, the stub contract, the runtime paths,
 * both schemas, the loader's alias table, the dispatcher's ctx, and its `bindings` and `run` commands.
 * Every run has a temp HOME and HARNESS_HOME and a cwd outside any repository; the real home is never read.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, '..', '..');
const SKILL = path.join(ROOT, 'skills', 'harness-bootstrap');
const RUNTIME = path.join(SKILL, 'runtime');
const HARNESS = path.join(RUNTIME, 'harness.mjs');
const LOADER = path.join(SKILL, 'templates', 'scripts', 'lib', 'bindings.mjs');
const url = (file) => pathToFileURL(file).href;

// C2: every command, in help order, with the slice that builds it.
const EXPECTED_COMMANDS = [
  ['version', 'S2'], ['doctor', 'S2'], ['install', 'S2'], ['uninstall', 'S2'], ['rollback', 'S2'], ['migrate', 'S2'],
  ['bindings', 'S0'], ['run', 'S0'], ['host', 'S2'], ['hook', 'S2'],
  ['gates', 'S3'], ['review-gate', 'S3'], ['codex-run', 'S3'], ['claude-run', 'S3'], ['replay', 'S3'], ['tests', 'S3'],
  ['guard', 'S4'], ['git-hook', 'S4'],
  ['review', 'S1'],
  ['due', 'S5'], ['check', 'S5'],
];
const OWNER = Object.fromEntries(EXPECTED_COMMANDS);

// The commands still stubs: a command file that still writes its NOT BUILT line. A slice builds a command by
// replacing its file, which takes it out of this set with no edit here (this file is the controller's); the
// release gate asks for an empty set.
const STUB_LINE = (name) => `process.stderr.write('NOT BUILT ${name} (${OWNER[name]})\\n');`;
const STUBS = new Set(EXPECTED_COMMANDS.map(([n]) => n).filter((n) => {
  const file = path.join(__dirname, '..', '..', 'skills', 'harness-bootstrap', 'runtime', 'commands', `${n}.mjs`);
  return fs.existsSync(file) && fs.readFileSync(file, 'utf8').includes(STUB_LINE(n));
}));

// C3: the loader's alias table, each name to its top-level field and kind.
const EXPECTED_ALIASES = {
  MAIN: { field: 'mainline', kind: 'branch' },
  MAINLINE: { field: 'mainline', kind: 'branch' },
  'command-guard:MAINLINE': { field: 'mainline', kind: 'protect' },
  REGISTRY: { field: 'registry' },
  ID_PATTERN: { field: 'idPattern' },
  STATE_DIR: { field: 'dirs.state' },
  STEPS_DIR: { field: 'dirs.steps' },
  PLANS_DIR: { field: 'dirs.plans' },
  'run-sources:LEDGER_DIR': { field: 'dirs.codexLedger' },
  'codex-run:LEDGER_DIR': { field: 'dirs.codexLedger' },
  'codex-run-core:LEDGER_DIR': { field: 'dirs.codexLedger' },
  'claude-run:LEDGER_DIR': { field: 'dirs.claudeLedger' },
  'claude-run-core:LEDGER_DIR': { field: 'dirs.claudeLedger' },
  'run-sources:CLAUDE_LEDGER_DIR': { field: 'dirs.claudeLedger' },
  LOG: { field: 'log.file' },
  FOLLOW_UPS: { field: 'log.followUps', kind: 'any' },
  NOTES: { field: 'log.notes' },
  CRITICAL: { field: 'paths.critical', kind: 'regexList' },
  RECORDS: { field: 'paths.records', kind: 'regex' },
  PRODUCT_PATHS: { field: 'paths.product', kind: 'regex' },
  SCOPED_PATHS: { field: 'paths.scoped', kind: 'regex' },
  'run-gates:BUDGET_FULL_MIN': { field: 'budgets.fullMin' },
  'run-gates:BUDGET_SCOPED_MIN': { field: 'budgets.scopedMin' },
};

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

const created = [];
function tmp(prefix) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  created.push(dir);
  return dir;
}

// Hermetic: a temp HOME whose HARNESS_HOME does not exist yet, a cwd outside any repository, and an
// environment with nothing from a host, a hook or git.
const HOME = tmp('runtime-contract-home-');
const CWD = tmp('runtime-contract-cwd-');
const ENV = {
  HOME,
  HARNESS_HOME: path.join(HOME, 'harness-home'),
  PATH: `${path.dirname(process.execPath)}:/usr/bin:/bin`,
  GIT_CONFIG_GLOBAL: os.devNull,
  GIT_CONFIG_NOSYSTEM: '1',
};

function harness(args, { cwd = CWD, env = {}, input, bin = HARNESS } = {}) {
  const r = spawnSync(process.execPath, [bin, ...args], { cwd, env: { ...ENV, ...env }, input, encoding: 'utf8', timeout: 30000 });
  return { status: r.status, signal: r.signal, out: r.stdout, err: r.stderr };
}

/** Run an ES module body in a child node and parse the JSON it prints. */
function esm(body) {
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', body], { cwd: CWD, env: ENV, encoding: 'utf8', timeout: 30000 });
  assert.strictEqual(r.status, 0, `child exit ${r.status}\n${r.stdout}${r.stderr}`);
  return JSON.parse(r.stdout);
}

function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, typeof obj === 'string' ? obj : `${JSON.stringify(obj, null, 2)}\n`);
  return file;
}

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const keys = (schema) => Object.keys(schema.properties);

/**
 * A copy of the runtime under a temp skill root, with the loader and a probe script, so a case can
 * replace one command file without touching the real ones.
 */
function runtimeCopy() {
  const root = tmp('runtime-contract-copy-');
  fs.cpSync(RUNTIME, path.join(root, 'runtime'), { recursive: true });
  fs.mkdirSync(path.join(root, 'templates', 'scripts', 'lib'), { recursive: true });
  fs.copyFileSync(LOADER, path.join(root, 'templates', 'scripts', 'lib', 'bindings.mjs'));
  fs.writeFileSync(path.join(root, 'templates', 'scripts', 'probe.mjs'), [
    "import fs from 'node:fs';",
    'const [mode, ...rest] = process.argv.slice(2);',
    "if (mode === 'signal') process.kill(process.pid, 'SIGTERM');",
    "if (mode === 'env') { process.stdout.write(JSON.stringify(Object.fromEntries(Object.entries(process.env).filter(([k]) => /^(HARNESS_CALLER_)?NODE_/.test(k))))); process.exit(0); }",
    "const input = mode === 'stdin' ? fs.readFileSync(0, 'utf8') : '';",
    'process.stdout.write(JSON.stringify({ cwd: process.cwd(), rest, input }));',
    "process.exitCode = /^[0-9]+$/.test(mode) ? Number(mode) : 0;",
    '',
  ].join('\n'));
  return root;
}

/** A directory holding .agents/harness.json, with a src/ below it. */
function bound(obj = { schema: 1, project: 'shop' }) {
  const top = tmp('runtime-contract-repo-');
  writeJson(path.join(top, '.agents', 'harness.json'), obj);
  fs.mkdirSync(path.join(top, 'src'));
  return top;
}

console.log('\nharness runtime contract: the command table (C2)');

test('COMMANDS: the names in help order and their owners, exactly; the table and its rows are frozen', () => {
  const got = esm(`import { COMMANDS } from ${JSON.stringify(url(path.join(RUNTIME, 'lib', 'paths.mjs')))};
    const rows = Object.entries(COMMANDS).map(([n, r]) => [n, r.owner, typeof r.summary === 'string' && r.summary.length > 0, Object.isFrozen(r)]);
    process.stdout.write(JSON.stringify({ frozen: Object.isFrozen(COMMANDS), rows }));`);
  assert.strictEqual(got.frozen, true);
  assert.deepStrictEqual(got.rows.map(([n, o]) => [n, o]), EXPECTED_COMMANDS);
  for (const [n, , summary, frozen] of got.rows) assert.ok(summary && frozen, `${n}: summary ${summary}, frozen ${frozen}`);
});

test('every command has runtime/commands/<name>.mjs exporting a run function, and no file is outside the table', () => {
  const names = EXPECTED_COMMANDS.map(([n]) => n);
  const files = fs.readdirSync(path.join(RUNTIME, 'commands')).filter((f) => f.endsWith('.mjs')).map((f) => f.slice(0, -4)).sort();
  assert.deepStrictEqual(files, [...names].sort());
  const got = esm(`const out = {};
    for (const n of ${JSON.stringify(names)}) {
      const mod = await import(${JSON.stringify(url(path.join(RUNTIME, 'commands')))} + '/' + n + '.mjs');
      out[n] = typeof mod.run;
    }
    process.stdout.write(JSON.stringify(out));`);
  for (const n of names) assert.strictEqual(got[n], 'function', `${n}: run is ${got[n]}`);
});

test('STUBS names only commands of the table, never bindings or run', () => {
  for (const n of STUBS) assert.ok(n in OWNER, `${n} is not a command`);
  assert.ok(!STUBS.has('bindings') && !STUBS.has('run'), 'bindings and run are built in S0');
});

test('a command file is either a whole stub or built: no NOT BUILT text outside the stub line', () => {
  for (const [n] of EXPECTED_COMMANDS) {
    const text = fs.readFileSync(path.join(RUNTIME, 'commands', `${n}.mjs`), 'utf8');
    if (!STUBS.has(n)) assert.ok(!text.includes('NOT BUILT'), `${n}: a NOT BUILT line that is not its stub line`);
  }
});

for (const name of STUBS) {
  test(`stub ${name}: NOT BUILT ${name} (${OWNER[name]}) on stderr, exit 3, its header names ${OWNER[name]}`, () => {
    const r = harness([name, '--any', 'arg']);
    assert.strictEqual(r.status, 3, `exit ${r.status}\n${r.out}${r.err}`);
    assert.strictEqual(r.out, '');
    assert.strictEqual(r.err, `NOT BUILT ${name} (${OWNER[name]})\n`);
    const head = fs.readFileSync(path.join(RUNTIME, 'commands', `${name}.mjs`), 'utf8').split('\n')[0];
    assert.ok(head.startsWith('//') && head.includes(`slice ${OWNER[name]}`), `header: ${head}`);
  });
}

console.log('\nharness runtime contract: the dispatcher');

test('no arguments, outside any repository and with no home: the table on stdout, exit 0, nothing else', () => {
  assert.ok(!fs.existsSync(ENV.HARNESS_HOME), 'the temp HARNESS_HOME exists');
  for (const args of [[], ['--help']]) {
    const r = harness(args);
    assert.strictEqual(r.status, 0, `${args}: exit ${r.status}\n${r.err}`);
    assert.strictEqual(r.err, '');
    assert.ok(r.out.startsWith('usage: harness <command> [args...]\n'), r.out);
    for (const [n] of EXPECTED_COMMANDS) assert.match(r.out, new RegExp(`^  ${n} +\\S`, 'm'), `the table lacks ${n}`);
  }
  assert.ok(!fs.existsSync(ENV.HARNESS_HOME), 'the dispatcher created HARNESS_HOME');
});

test('an unknown command: usage on stderr, nothing on stdout, exit 2', () => {
  const r = harness(['no-such-command']);
  assert.strictEqual(r.status, 2, `exit ${r.status}`);
  assert.strictEqual(r.out, '');
  assert.ok(r.err.startsWith('harness: unknown command "no-such-command"\nusage: harness'), r.err);
  assert.strictEqual(harness(['__proto__']).status, 2, 'an inherited property is not a command');
});

test('ctx: top, bindings, home, runtimeDir and host, as the dispatcher gives them', () => {
  const root = runtimeCopy();
  fs.writeFileSync(path.join(root, 'runtime', 'commands', 'version.mjs'), [
    'export async function run(argv, ctx) {',
    '  process.stdout.write(JSON.stringify({ argv, keys: Object.keys(ctx).sort(), top: ctx.top, home: ctx.home, runtimeDir: ctx.runtimeDir, host: ctx.host, source: ctx.bindings.source, data: ctx.bindings.data }));',
    '  return 4;',
    '}',
    '',
  ].join('\n'));
  const bin = path.join(root, 'runtime', 'harness.mjs');
  const top = bound();
  const home = tmp('runtime-contract-hh-');
  writeJson(path.join(home, 'host.json'), { schema: 1, host: 'bench', models: {} });
  const r = harness(['version', 'a', '--b'], { cwd: path.join(top, 'src'), env: { HARNESS_HOME: home }, bin });
  assert.strictEqual(r.status, 4, `exit ${r.status}\n${r.err}`);
  assert.deepStrictEqual(JSON.parse(r.out), {
    argv: ['a', '--b'],
    keys: ['bindings', 'home', 'host', 'runtimeDir', 'top'],
    top,
    home,
    runtimeDir: root,
    host: 'bench',
    source: path.join(top, '.agents', 'harness.json'),
    data: { schema: 1, project: 'shop' },
  });
  const outside = JSON.parse(harness(['version'], { bin }).out);
  assert.deepStrictEqual([outside.top, outside.home, outside.host, outside.source], [null, ENV.HARNESS_HOME, null, 'none']);
  const unset = { ...ENV };
  delete unset.HARNESS_HOME;
  const r2 = spawnSync(process.execPath, [bin, 'version'], { cwd: CWD, env: unset, encoding: 'utf8' });
  assert.strictEqual(JSON.parse(r2.stdout).home, path.join(HOME, '.agents', 'harness'));
});

test('a command that throws: one line, harness: <message>, exit 1', () => {
  const root = runtimeCopy();
  fs.writeFileSync(path.join(root, 'runtime', 'commands', 'version.mjs'), "export async function run() {\n  throw new Error('boom\\nsecond line');\n}\n");
  fs.writeFileSync(path.join(root, 'runtime', 'commands', 'doctor.mjs'), 'export async function run() {\n  return 1.5;\n}\n');
  const bin = path.join(root, 'runtime', 'harness.mjs');
  const r = harness(['version'], { bin });
  assert.strictEqual(r.status, 1);
  assert.strictEqual(r.err, 'harness: boom\n');
  assert.strictEqual(r.out, '');
  const r2 = harness(['doctor'], { bin });
  assert.strictEqual(r2.status, 1, 'a resolved value that is not an exit code');
  assert.match(r2.err, /^harness: doctor: resolved 1\.5, not an exit code\n$/);
});

console.log('\nharness runtime contract: the paths (C1)');

test('the path helpers, under a temp HOME and HARNESS_HOME', () => {
  const home = path.join(HOME, 'hh');
  const leases = path.join(HOME, 'leases');
  const got = esm(`import * as p from ${JSON.stringify(url(path.join(RUNTIME, 'lib', 'paths.mjs')))};
    const tryIt = (f) => { try { return f(); } catch (e) { return 'THROW ' + e.constructor.name; } };
    const home = ${JSON.stringify(home)};
    process.stdout.write(JSON.stringify({
      homeDefault: p.harnessHome({ HOME: ${JSON.stringify(HOME)} }),
      homeSet: p.harnessHome({ HOME: '/elsewhere', HARNESS_HOME: home }),
      homeProcess: p.harnessHome(),
      runtimeRoot: p.runtimeRoot(home),
      currentLink: p.currentLink(home),
      versionDir: p.versionDir(home, '14-abcdef01'),
      versionCurrent: tryIt(() => p.versionDir(home, 'current')),
      versionUp: tryIt(() => p.versionDir(home, '..')),
      versionName: p.versionName(14, 'ABCDEF0123456789abcdef0123456789abcdef0123456789abcdef0123456789'),
      versionName8: p.versionName('14', 'abcdef01'),
      versionNameBad: [tryIt(() => p.versionName('v14', 'abcdef01')), tryIt(() => p.versionName(14, 'abc')), tryIt(() => p.versionName(14, 'zzzzzzzz'))],
      shimPath: p.shimPath(home),
      localBinLink: p.localBinLink({ HOME: ${JSON.stringify(HOME)} }),
      hostFile: p.hostFile(home),
      reposFile: p.reposFile(home),
      dailyDir: p.dailyDir(home, 'shop'),
      dailyBad: [tryIt(() => p.dailyDir(home, '../ledger')), tryIt(() => p.dailyDir(home, ''))],
      weeklyMon: p.weeklyFile(home, '2026-W48', 'mon'),
      weeklyMid: p.weeklyFile(home, '2026-W48', 'mid'),
      weeklyBad: [tryIt(() => p.weeklyFile(home, '2026-W48', 'fri')), tryIt(() => p.weeklyFile(home, '2026-48', 'mon'))],
      checkFile: p.checkFile(home, '2026-W01'),
      leasesDefault: p.leasesDir({ HOME: ${JSON.stringify(HOME)} }),
      leasesSet: p.leasesDir({ HOME: ${JSON.stringify(HOME)}, HARNESS_LEASE_DIR: ${JSON.stringify(leases)} }),
      rootFromDispatcher: p.skillRootFromUrl(${JSON.stringify(url(HARNESS))}),
      rootFromCommand: p.skillRootFromUrl(${JSON.stringify(url(path.join(RUNTIME, 'commands', 'run.mjs')))}),
      rootFromTemplate: p.skillRootFromUrl(${JSON.stringify(url(LOADER))}),
      rootFromInstalled: p.skillRootFromUrl('file:///h/runtime/14-abcdef01/runtime/lib/paths.mjs'),
      rootNone: p.skillRootFromUrl('file:///x/y.mjs'),
    }));`);
  assert.deepStrictEqual(got, {
    homeDefault: path.join(HOME, '.agents', 'harness'),
    homeSet: home,
    homeProcess: ENV.HARNESS_HOME,
    runtimeRoot: path.join(home, 'runtime'),
    currentLink: path.join(home, 'runtime', 'current'),
    versionDir: path.join(home, 'runtime', '14-abcdef01'),
    versionCurrent: 'THROW TypeError',
    versionUp: 'THROW TypeError',
    versionName: '14-abcdef01',
    versionName8: '14-abcdef01',
    versionNameBad: ['THROW TypeError', 'THROW TypeError', 'THROW TypeError'],
    shimPath: path.join(home, 'bin', 'harness'),
    localBinLink: path.join(HOME, '.local', 'bin', 'harness'),
    hostFile: path.join(home, 'host.json'),
    reposFile: path.join(home, 'repos.json'),
    dailyDir: path.join(home, 'daily', 'shop'),
    dailyBad: ['THROW TypeError', 'THROW TypeError'],
    weeklyMon: path.join(home, 'weekly', '2026-W48-mon.md'),
    weeklyMid: path.join(home, 'weekly', '2026-W48-mid.md'),
    weeklyBad: ['THROW TypeError', 'THROW TypeError'],
    checkFile: path.join(home, 'check', '2026-W01.md'),
    leasesDefault: path.join(HOME, '.harness', 'leases'),
    leasesSet: leases,
    rootFromDispatcher: SKILL,
    rootFromCommand: SKILL,
    rootFromTemplate: SKILL,
    rootFromInstalled: '/h/runtime/14-abcdef01',
    rootNone: null,
  });
});

console.log('\nharness runtime contract: the schemas (C3, C5)');

test('harness.schema.json: JSON Schema 2020-12, its top-level and nested property names, closed at the top', () => {
  const s = readJson(path.join(RUNTIME, 'schema', 'harness.schema.json'));
  assert.strictEqual(s.$schema, 'https://json-schema.org/draft/2020-12/schema');
  assert.strictEqual(s.additionalProperties, false);
  assert.deepStrictEqual(s.properties.schema, { const: 1 });
  assert.deepStrictEqual(keys(s), ['schema', 'project', 'home', 'runtime', 'mainline', 'registry', 'idPattern', 'gates', 'precommit', 'budgets', 'paths', 'dirs', 'log', 'guard', 'models', 'bindings']);
  assert.deepStrictEqual(keys(s.properties.gates.items), ['name', 'mode', 'cmd', 'counted']);
  assert.deepStrictEqual(s.properties.gates.items.properties.mode.enum, ['always', 'full', 'paths']);
  assert.deepStrictEqual(keys(s.properties.precommit), ['cmd', 'timeoutSec']);
  assert.deepStrictEqual(keys(s.properties.paths), ['critical', 'product', 'records', 'scoped']);
  assert.deepStrictEqual(keys(s.properties.dirs), ['state', 'steps', 'plans', 'codexLedger', 'claudeLedger']);
  assert.deepStrictEqual(keys(s.properties.log), ['file', 'followUps', 'notes']);
});

test("harness.schema.json agrees with the loader: its top-level keys are the loader's, and every alias field is in it", () => {
  const s = readJson(path.join(RUNTIME, 'schema', 'harness.schema.json'));
  const got = esm(`import { ALIASES, validateBindings } from ${JSON.stringify(url(LOADER))};
    const unknown = (k) => validateBindings({ schema: 1, [k]: {} }).some((p) => p === 'unknown key ' + k);
    process.stdout.write(JSON.stringify({
      unknown: ${JSON.stringify(keys(s))}.filter((k) => k !== 'schema' && unknown(k)),
      stray: unknown('notAKey'),
      fields: Object.values(ALIASES).map((a) => a.field),
    }));`);
  assert.deepStrictEqual(got.unknown, [], 'the loader refuses a key the schema has');
  assert.strictEqual(got.stray, true, 'the loader takes a key the schema lacks');
  for (const field of got.fields) {
    const node = field.split('.').reduce((n, part) => n && n.properties && n.properties[part], s);
    assert.ok(node, `${field} is not in the schema`);
  }
});

test('daily-note.schema.json: schema 1, every key and sub-key of the daily note', () => {
  const s = readJson(path.join(RUNTIME, 'schema', 'daily-note.schema.json'));
  const p = s.properties;
  assert.strictEqual(s.$schema, 'https://json-schema.org/draft/2020-12/schema');
  assert.strictEqual(s.additionalProperties, false);
  assert.deepStrictEqual(p.schema, { const: 1 });
  assert.deepStrictEqual(keys(s), ['schema', 'project', 'host', 'date', 'runtime', 'product', 'time', 'tests', 'harness', 'guard', 'spend', 'quality', 'owner', 'flags', 'dropped']);
  assert.ok(!s.required.includes('dropped'), 'dropped is optional');
  assert.deepStrictEqual(keys(p.product), ['landed', 'lines', 'deployed', 'inFlight', 'claimToMergeH']);
  assert.deepStrictEqual(keys(p.product.properties.inFlight.items), ['id', 'ageH']);
  assert.deepStrictEqual(keys(p.product.properties.claimToMergeH), ['p50', 'max']);
  assert.deepStrictEqual(keys(p.time), ['work', 'owner', 'host', 'tests', 'hooks', 'quota', 'permission', 'silent', 'parked']);
  assert.deepStrictEqual(keys(p.tests), ['fullRuns', 'fullMin', 'scopedMin', 'hookMin', 'redNoDefect', 'rerunSameTree', 'budgetBreach']);
  assert.strictEqual(p.tests.properties.budgetBreach.type, 'array');
  assert.deepStrictEqual(keys(p.harness), ['share', 'usd', 'hours', 'opened', 'closed']);
  assert.deepStrictEqual(keys(p.guard), ['real', 'habit', 'falseAlarm', 'selfFail', 'falseAsk']);
  assert.deepStrictEqual(keys(p.spend), ['usd', 'perUnit', 'meters']);
  assert.strictEqual(p.spend.properties.meters.type, 'object');
  assert.deepStrictEqual(keys(p.quality), ['reverts', 'fix7d', 'p0p1ByStep']);
  assert.strictEqual(p.quality.properties.p0p1ByStep.type, 'object');
  assert.deepStrictEqual(keys(p.owner), ['prompts', 'goAheads', 'cards', 'frozenMin']);
  assert.deepStrictEqual(keys(p.flags.items), ['measure', 'value', 'band', 'kind', 'cause', 'normal', 'evidence', 'measured']);
  assert.deepStrictEqual(p.flags.items.properties.kind.enum, ['baseline', 'fleet', 'alarm']);
  assert.strictEqual(p.flags.items.properties.evidence.type, 'array');
});

console.log('\nharness runtime contract: the loader (C3)');

test('ALIASES: the keys and their fields and kinds, exactly', () => {
  const got = esm(`import { ALIASES } from ${JSON.stringify(url(LOADER))}; process.stdout.write(JSON.stringify(ALIASES));`);
  assert.deepStrictEqual(got, EXPECTED_ALIASES);
});

test('runtime/lib/bindings.mjs re-exports the loader, one module instance', () => {
  const got = esm(`import * as viaRuntime from ${JSON.stringify(url(path.join(RUNTIME, 'lib', 'bindings.mjs')))};
    import * as loader from ${JSON.stringify(url(LOADER))};
    const names = Object.keys(loader).sort();
    process.stdout.write(JSON.stringify({ names, same: names.every((n) => viaRuntime[n] === loader[n]), extra: Object.keys(viaRuntime).filter((n) => !(n in loader)) }));`);
  assert.ok(got.names.includes('loadBindings') && got.names.includes('ALIASES'), got.names.join(' '));
  assert.strictEqual(got.same, true);
  assert.deepStrictEqual(got.extra, []);
});

test('the shipped loader suite passes (node --test scripts/lib/bindings.test.mjs)', () => {
  const r = spawnSync(process.execPath, ['--test', '--test-reporter=tap', path.join(path.dirname(LOADER), 'bindings.test.mjs')], { cwd: CWD, env: ENV, encoding: 'utf8', timeout: 120000 });
  const out = r.stdout + r.stderr;
  assert.strictEqual(r.status, 0, out.slice(-1500));
  assert.match(out, /^# fail 0$/m, out.slice(-1500));
  assert.match(out, /^# pass [1-9][0-9]*$/m, out.slice(-1500));
});

console.log('\nharness runtime contract: harness bindings');

const GOOD = { schema: 1, project: 'shop', mainline: 'trunk', gates: [{ name: 'test', mode: 'full', cmd: 'npm test', counted: '^# pass (\\d+)' }] };

test('harness bindings --check: a good file is BINDINGS OK <source>, exit 0', () => {
  const file = writeJson(path.join(tmp('runtime-contract-good-'), 'harness.json'), GOOD);
  const r = harness(['bindings', '--check'], { env: { HARNESS_BINDINGS: file } });
  assert.strictEqual(r.status, 0, r.out + r.err);
  assert.strictEqual(r.out, `BINDINGS OK ${file}\n`);
  assert.strictEqual(r.err, '');
});

test('harness bindings --check: each problem of a bad file, then BINDINGS FAIL <n>, exit 1', () => {
  const file = writeJson(path.join(tmp('runtime-contract-bad-'), 'harness.json'), { schema: 2, ledger: 'x', gates: [{ name: 'test', mode: 'sometimes', cmd: 'npm test' }] });
  const r = harness(['bindings', '--check'], { env: { HARNESS_BINDINGS: file } });
  assert.strictEqual(r.status, 1, r.out + r.err);
  assert.strictEqual(r.out, [
    `${file}: schema must be 1`,
    `${file}: unknown key ledger`,
    `${file}: gates[0].mode must be always, full or paths`,
    'BINDINGS FAIL 3',
    '',
  ].join('\n'));
  const broken = writeJson(path.join(tmp('runtime-contract-broken-'), 'harness.json'), '{"schema": 1,');
  const r2 = harness(['bindings', '--check'], { env: { HARNESS_BINDINGS: broken } });
  assert.strictEqual(r2.status, 1);
  assert.match(r2.out, /; every default stands\nBINDINGS FAIL 1\n$/);
});

test('harness bindings --check with no file, outside any repository: BINDINGS OK none; off: BINDINGS OK off', () => {
  const r = harness(['bindings', '--check']);
  assert.deepStrictEqual([r.status, r.out, r.err], [0, 'BINDINGS OK none\n', '']);
  const off = harness(['bindings', '--check'], { cwd: path.join(bound(), 'src'), env: { HARNESS_BINDINGS: 'off' } });
  assert.deepStrictEqual([off.status, off.out], [0, 'BINDINGS OK off\n']);
});

test('harness bindings --check finds the file from cwd; --json prints it, or null', () => {
  const top = bound(GOOD);
  const r = harness(['bindings', '--check'], { cwd: path.join(top, 'src') });
  assert.deepStrictEqual([r.status, r.out], [0, `BINDINGS OK ${path.join(top, '.agents', 'harness.json')}\n`]);
  const json = harness(['bindings', '--json'], { cwd: path.join(top, 'src') });
  assert.strictEqual(json.status, 0, json.err);
  assert.deepStrictEqual(JSON.parse(json.out), GOOD);
  const none = harness(['bindings', '--json']);
  assert.deepStrictEqual([none.status, none.out], [0, 'null\n']);
});

test('harness bindings --sh <module> [NAME...]: the loader\'s toShell lines; a bad call is usage, exit 2', () => {
  const file = writeJson(path.join(tmp('runtime-contract-sh-'), 'harness.json'), GOOD);
  const r = harness(['bindings', '--sh', 'run-gates', 'MAINLINE'], { env: { HARNESS_BINDINGS: file } });
  assert.strictEqual(r.status, 0, r.err);
  assert.strictEqual(r.out, "MAINLINE='trunk'\ngate_counted 'test' 'full' '^# pass (\\d+)' 'npm test'\nHARNESS_GATES_BOUND=1\n");
  for (const args of [[], ['--sh'], ['--sh', 'Bad/Module'], ['--nope'], ['--check', 'extra']]) {
    const bad = harness(['bindings', ...args]);
    assert.strictEqual(bad.status, 2, `${args.join(' ')}: exit ${bad.status}`);
    assert.strictEqual(bad.out, '');
    assert.ok(bad.err.startsWith('usage: harness bindings'), bad.err);
  }
});

console.log('\nharness runtime contract: harness run');

test("harness run passes a template script's exit code through (run-counted: --help 0, a failing command 1, a bad flag 2)", () => {
  const help = harness(['run', 'run-counted', '--help']);
  assert.strictEqual(help.status, 0, help.err);
  assert.ok(help.out.startsWith('usage: node scripts/run-counted.mjs'), help.out);
  const fail = harness(['run', 'run-counted', '--kind', 'node', '--min', '1', '--', process.execPath, '-e', 'process.exit(5)']);
  assert.strictEqual(fail.status, 1, fail.out + fail.err);
  assert.match(fail.out + fail.err, /run-counted: FAIL the command exited 5/);
  const bad = harness(['run', 'run-counted', '--no-such-flag']);
  assert.strictEqual(bad.status, 2);
  assert.ok(bad.err.startsWith('run-counted: '), `the 2 is not run-counted's: ${bad.err}`);
});

test('harness run admission is the admission CLI under templates/scripts/lib (LIB_CLIS), and --help lists it', () => {
  const reading = writeJson(path.join(tmp('runtime-contract-admission-'), 'reading.json'), { mem: 64 * 2 ** 30, disk: 500 * 2 ** 30, load: 0, cpus: 8 });
  const ok = harness(['run', 'admission', '--reading', reading, '--mem-gb', '1', '--disk-gb', '1', '--wait', '0']);
  assert.strictEqual(ok.status, 0, ok.out + ok.err);
  assert.match(ok.out, /^ADMISSION admitted/m);
  const bad = harness(['run', 'admission', '--no-such-flag']);
  assert.strictEqual(bad.status, 2, bad.out + bad.err);
  assert.ok(bad.err.startsWith('admission: '), `the 2 is not admission's: ${bad.err}`);
  assert.match(harness(['run', '--help']).out, /^ {2}admission$/m);
});

test("harness run run-counted runs its command in the caller's directory (HARNESS_RUN_CWD), as cd <dir> && node <path>/run-counted.mjs did", () => {
  const top = bound();
  const where = path.join(tmp('runtime-contract-cwd-'), 'where.txt');
  const probe = `require('fs').writeFileSync(${JSON.stringify(where)}, process.cwd() + '\\n' + (process.env.HARNESS_RUN_CWD ?? 'unset')); console.log('      Tests  1 passed (1)')`;
  const from = (cwd) => {
    const r = harness(['run', 'run-counted', '--kind', 'vitest', '--min', '1', '--', process.execPath, '-e', probe], { cwd });
    assert.strictEqual(r.status, 0, r.out + r.err);
    const [ran, inherited] = fs.readFileSync(where, 'utf8').split('\n');
    assert.strictEqual(inherited, 'unset', 'the command inherited HARNESS_RUN_CWD');
    return fs.realpathSync(ran);
  };
  assert.strictEqual(from(path.join(top, 'src')), fs.realpathSync(path.join(top, 'src')), 'a gate that cd-ed into a package ran its tests at the top');
  assert.strictEqual(from(top), fs.realpathSync(top));
});

test('harness run: cwd at the repository top, args, stdin and any exit code passed through; a signal is 1', () => {
  const bin = path.join(runtimeCopy(), 'runtime', 'harness.mjs');
  const top = bound();
  const r = harness(['run', 'probe', '7', 'a b', '--c'], { cwd: path.join(top, 'src'), bin });
  assert.strictEqual(r.status, 7, r.err);
  assert.deepStrictEqual(JSON.parse(r.out), { cwd: top, rest: ['a b', '--c'], input: '' });
  const outside = harness(['run', 'probe', '0'], { bin });
  assert.strictEqual(JSON.parse(outside.out).cwd, CWD);
  const stdin = harness(['run', 'probe', 'stdin'], { bin, input: 'from the caller\n' });
  assert.strictEqual(JSON.parse(stdin.out).input, 'from the caller\n');
  const sig = harness(['run', 'probe', 'signal'], { bin });
  assert.strictEqual(sig.status, 1, `exit ${sig.status} ${sig.signal}\n${sig.err}`);
});

test("harness run gives the script the caller's NODE_* the shim saved, as NODE_* only; one set after the shim wins (DEC-34)", () => {
  const bin = path.join(runtimeCopy(), 'runtime', 'harness.mjs');
  const saved = { HARNESS_CALLER_NODE_OPTIONS: '--max-old-space-size=123', HARNESS_CALLER_NODE_ENV: 'test' };
  const r = harness(['run', 'probe', 'env'], { bin, env: saved });
  assert.strictEqual(r.status, 0, r.err);
  assert.deepStrictEqual(JSON.parse(r.out), { NODE_OPTIONS: '--max-old-space-size=123', NODE_ENV: 'test' });
  const later = harness(['run', 'probe', 'env'], { bin, env: { ...saved, NODE_ENV: 'production' } });
  assert.strictEqual(JSON.parse(later.out).NODE_ENV, 'production');
  const none = harness(['run', 'probe', 'env'], { bin });
  assert.deepStrictEqual(JSON.parse(none.out), {});
});

test('callerNodeEnv: only HARNESS_CALLER_NODE_ names come back, and the input is not changed', () => {
  const body = `import { callerNodeEnv } from ${JSON.stringify(url(path.join(RUNTIME, 'lib', 'spawn.mjs')))};
const env = { PATH: '/bin', HARNESS_CALLER_NODE_EXTRA_CA_CERTS: '/ca.pem', HARNESS_CALLER_OTHER: 'x', NODE_PATH: '/keep' };
const out = callerNodeEnv(env);
process.stdout.write(JSON.stringify({ out, env }));`;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', body], { cwd: CWD, env: ENV, encoding: 'utf8', timeout: 30000 });
  assert.strictEqual(r.status, 0, r.stderr);
  const { out, env } = JSON.parse(r.stdout);
  assert.deepStrictEqual(out, { PATH: '/bin', HARNESS_CALLER_OTHER: 'x', NODE_PATH: '/keep', NODE_EXTRA_CA_CERTS: '/ca.pem' });
  assert.strictEqual(env.HARNESS_CALLER_NODE_EXTRA_CA_CERTS, '/ca.pem');
});

test('harness run: no script, a bad name or a missing script is exit 2 with one line on stderr', () => {
  for (const args of [[], ['../run-counted'], ['lib/bindings'], ['Run-counted'], ['run-counted.mjs'], ['no-such-script']]) {
    const r = harness(['run', ...args]);
    assert.strictEqual(r.status, 2, `${args.join(' ')}: exit ${r.status}`);
    assert.strictEqual(r.out, '');
    assert.strictEqual(r.err.split('\n').length, 2, `${args.join(' ')}: ${r.err}`);
    assert.ok(r.err.startsWith('harness run: '), r.err);
  }
});

for (const dir of created) fs.rmSync(dir, { recursive: true, force: true });

console.log(`\nPassed: ${passed}`);
console.log(`Failed: ${failed}`);
process.exit(failed > 0 ? 1 : 0);
