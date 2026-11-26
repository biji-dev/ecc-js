/**
 * Tests for the harness-bootstrap harness-host template (skills/harness-bootstrap/templates/scripts):
 * runs the shipped node:test suite hermetically, proves it can fail by mutating the core, and runs
 * the D7 demo lines against the shipped templates/harness-models.json.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, '..', '..');
const TEMPLATES = path.join(ROOT, 'skills', 'harness-bootstrap', 'templates');
const SCRIPTS = path.join(TEMPLATES, 'scripts');
const TEST_REL = path.join('lib', 'harness-host-core.test.mjs');
const CORE_REL = path.join('lib', 'harness-host-core.mjs');
const CLI_REL = 'harness-host.mjs';

// The number of tests in the shipped suite. Adding or removing a test changes this on purpose.
const EXPECTED_TESTS = 10;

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

/** Env with a fresh HOME and HARNESS_HOME (no host.json), no GIT_* variable, no bindings variable and no global git config. */
function hermeticEnv(cleanup, extra = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key];
  for (const key of ['HARNESS_BINDINGS', 'HARNESS_BINDINGS_REF']) delete env[key];
  env.HOME = tmp('harness-host-suite-home-');
  env.HARNESS_HOME = tmp('harness-host-suite-harness-home-');
  env.GIT_CONFIG_GLOBAL = os.devNull;
  env.GIT_CONFIG_NOSYSTEM = '1';
  cleanup.push(env.HOME, env.HARNESS_HOME);
  return { ...env, ...extra };
}

function tapCount(output, key) {
  const match = output.match(new RegExp(`^# ${key} (\\d+)$`, 'm'));
  assert.ok(match, `no "# ${key} <n>" line in the TAP output:\n${output.slice(-600)}`);
  return Number(match[1]);
}

function runSuite(scriptsDir, cleanup) {
  return spawnSync(
    process.execPath,
    ['--test', '--test-reporter=tap', path.join(scriptsDir, TEST_REL)],
    { encoding: 'utf8', env: hermeticEnv(cleanup), timeout: 120_000 },
  );
}

const cleanup = [];

/** Copy the shipped scripts, apply a one-line mutation to the core (or `fileRel`), and assert the suite fails. */
function mutantFails(name, needle, replacement, fileRel = CORE_REL) {
  test(`mutant: ${name} makes the suite fail`, () => {
    const copy = tmp('harness-host-mutant-');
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

console.log('\nharness-bootstrap harness-host template');

test('the shipped harness-host suite passes with the pinned test count', () => {
  const res = runSuite(SCRIPTS, cleanup);
  const out = res.stdout + res.stderr;
  assert.strictEqual(res.status, 0, out.slice(-1500));
  assert.strictEqual(tapCount(out, 'fail'), 0, out.slice(-1500));
  assert.strictEqual(tapCount(out, 'pass'), EXPECTED_TESTS);
  assert.strictEqual(tapCount(out, 'tests'), EXPECTED_TESTS);
});

mutantFails('probing CLAUDECODE before every other host variable', "  if (set('HARNESS_HOST')) {", "  if (set('CLAUDECODE')) return { host: 'claude', by: 'CLAUDECODE' };\n  if (set('HARNESS_HOST')) {");
mutantFails('dropping CODEX_SANDBOX from the Codex variables', "for (const k of ['CODEX_THREAD_ID', 'CODEX_SANDBOX'])", "for (const k of ['CODEX_THREAD_ID'])");
mutantFails('letting a host name its own family as the second', 'if (f === FAMILY_OF[host]) throw', 'if (false) throw');
mutantFails('reading an effort set inside a TOML table', "if (/^\\s*\\[/.test(line)) break;", 'if (false) break;');
mutantFails('the user config beating the project one', 'for (const c of codexConfigs) {', 'for (const c of [...codexConfigs].reverse()) {');
mutantFails('missing an effort of max', 'const ABOVE_HIGH = /^(xhigh|max|ultra)$/i;', 'const ABOVE_HIGH = /^(xhigh)$/i;');
mutantFails('trusting a codex login that exited non-zero', 'return login?.status === 0 ?', 'return login?.status !== undefined ?');
mutantFails('reporting the fallback while the second family runs', 'if (second?.ok) return [];', 'if (false) return [];');
mutantFails('counting a host with no models as known', 'known: Boolean(entry)', 'known: true');
mutantFails('citing a skill file bare, as a project file', "by design (harness-bootstrap's reference/cross-model.md)", 'by design (cross-model.md)');
mutantFails('skipping the wrapper check', 'const wrapper = fs.existsSync(path.join(repo, WRAPPERS[fam]));', 'const wrapper = true;', CLI_REL);
mutantFails('exiting 0 when the models are missing', 'return report.known ? 0 : 1;', 'return 0;', CLI_REL);

/** A repo holding the shipped models file, logged-in stubs first on PATH, and an empty Codex home. */
function demoRun(extraEnv) {
  const dir = tmp('harness-host-demo-');
  cleanup.push(dir);
  const bin = path.join(dir, 'bin');
  const repo = path.join(dir, 'repo');
  for (const d of [bin, path.join(repo, '.agents'), path.join(repo, 'scripts'), path.join(dir, '.codex')]) fs.mkdirSync(d, { recursive: true });
  fs.copyFileSync(path.join(TEMPLATES, 'harness-models.json'), path.join(repo, '.agents', 'harness-models.json'));
  for (const f of ['codex-run.mjs', 'claude-run.mjs']) fs.writeFileSync(path.join(repo, 'scripts', f), '');
  fs.writeFileSync(path.join(bin, 'codex'), '#!/bin/sh\necho "Logged in using ChatGPT"\n');
  fs.writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\necho \'{"loggedIn": true}\'\n');
  for (const f of ['codex', 'claude']) fs.chmodSync(path.join(bin, f), 0o755);
  return spawnSync(process.execPath, [path.join(SCRIPTS, CLI_REL), '--repo', repo], {
    encoding: 'utf8',
    env: { PATH: `${bin}:${process.env.PATH}`, HOME: dir, HARNESS_HOME: path.join(dir, 'harness-home'), ...extraEnv },
  });
}

test('demo: CODEX_THREAD_ID=x prints the Codex role line from the shipped models file', () => {
  const res = demoRun({ CODEX_THREAD_ID: 'x' });
  assert.strictEqual(res.status, 0, res.stdout + res.stderr);
  assert.deepStrictEqual(res.stdout.trim().split('\n'), [
    'host codex · main gpt-6.1-sol high · second family claude',
    '  bounded gpt-6-luna high · detected by CODEX_THREAD_ID',
    'harness-host: no hazards',
  ]);
});

test('demo: ZCODE_SESSION_ID with CLAUDECODE set prints the ZCode line, not Claude Code\'s', () => {
  const res = demoRun({ ZCODE_SESSION_ID: 'z', CLAUDECODE: '1' });
  assert.strictEqual(res.status, 0, res.stdout + res.stderr);
  assert.strictEqual(res.stdout.split('\n')[0], 'host zcode · main GLM-5.3 · second family codex');
});

test('the shipped models file: every host the role table names, each second family another family', () => {
  const models = JSON.parse(fs.readFileSync(path.join(TEMPLATES, 'harness-models.json'), 'utf8'));
  assert.deepStrictEqual(Object.keys(models.hosts), ['claude', 'codex', 'zcode']);
  assert.deepStrictEqual(models.hosts.claude.main, { model: 'opus', effort: 'high' });
  assert.deepStrictEqual(models.hosts.claude.bounded, { model: 'sonnet', effort: 'high' });
  assert.deepStrictEqual([models.hosts.claude.second, models.hosts.codex.second, models.hosts.zcode.second, models.hosts.zcode.fallback], ['codex', 'claude', 'codex', 'claude']);
});

// harness v14: the models from host.json, the repository's harness.json `models` over them, or the runtime's default.
const DOT = '\u00b7';
const SHIPPED_MODELS = JSON.parse(fs.readFileSync(path.join(TEMPLATES, 'harness-models.json'), 'utf8'));
const HOST_MODELS = { ...SHIPPED_MODELS.hosts, codex: { ...SHIPPED_MODELS.hosts.codex, main: { model: 'gpt-host', effort: 'medium' } } };

/**
 * Run harness-host from `scriptsDir` against a repo holding `files` (path -> text), with logged-in stubs first on
 * PATH and HARNESS_HOME a temp dir holding host.json when `host` is given. HARNESS_HOME is never the real one.
 */
function hostRun({ files = {}, host = null, env = {}, scriptsDir = SCRIPTS, args = [] } = {}) {
  const dir = tmp('harness-host-v14-');
  cleanup.push(dir);
  const bin = path.join(dir, 'bin');
  const repo = path.join(dir, 'repo');
  const harnessHome = path.join(dir, 'harness-home');
  assert.ok(!harnessHome.startsWith(`${os.homedir()}${path.sep}`), `HARNESS_HOME ${harnessHome} is under the real home`);
  for (const d of [bin, repo, harnessHome]) fs.mkdirSync(d, { recursive: true });
  for (const [rel, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
    fs.writeFileSync(path.join(repo, rel), text);
  }
  if (host) fs.writeFileSync(path.join(harnessHome, 'host.json'), JSON.stringify({ schema: 1, host: 'test', models: host }));
  fs.writeFileSync(path.join(bin, 'codex'), '#!/bin/sh\necho "Logged in using ChatGPT"\n');
  fs.writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\necho \'{"loggedIn": true}\'\n');
  for (const f of ['codex', 'claude']) fs.chmodSync(path.join(bin, f), 0o755);
  const base = hermeticEnv(cleanup);
  delete base.CLAUDECODE;
  for (const key of Object.keys(base)) if (/^(ZCODE_|CODEX_|CLAUDE_)/.test(key)) delete base[key];
  return spawnSync(process.execPath, [path.join(scriptsDir, CLI_REL), '--repo', repo, ...args], {
    encoding: 'utf8',
    env: { ...base, PATH: `${bin}:${process.env.PATH}`, HOME: dir, HARNESS_HOME: harnessHome, CODEX_HOME: path.join(dir, '.codex'), ...env },
  });
}

const V14 = JSON.stringify({ schema: 1 });
const WRAPPED = { 'scripts/codex-run.mjs': '', 'scripts/claude-run.mjs': '' };

test('v14: with no models file in the repo, host.json gives the models and the detail line names it', () => {
  const res = hostRun({ files: { '.agents/harness.json': V14, ...WRAPPED }, host: HOST_MODELS, env: { CODEX_THREAD_ID: 'x' } });
  assert.strictEqual(res.status, 0, res.stdout + res.stderr);
  assert.deepStrictEqual(res.stdout.trim().split('\n'), [
    `host codex ${DOT} main gpt-host medium ${DOT} second family claude`,
    `  bounded gpt-6-luna high ${DOT} detected by CODEX_THREAD_ID ${DOT} models from host.json`,
    'harness-host: no hazards',
  ]);
  const json = hostRun({ files: { '.agents/harness.json': V14, ...WRAPPED }, host: HOST_MODELS, env: { CODEX_THREAD_ID: 'x' }, args: ['--json'] });
  assert.strictEqual(JSON.parse(json.stdout).modelsSource, 'host.json');
});

test('v14: harness.json models lay one role over host.json, the rest of host.json stands', () => {
  const harness = JSON.stringify({ schema: 1, models: { codex: { bounded: { model: 'gpt-repo' } } } });
  const res = hostRun({ files: { '.agents/harness.json': harness, ...WRAPPED }, host: HOST_MODELS, env: { CODEX_THREAD_ID: 'x' } });
  assert.strictEqual(res.status, 0, res.stdout + res.stderr);
  assert.deepStrictEqual(res.stdout.trim().split('\n').slice(0, 2), [
    `host codex ${DOT} main gpt-host medium ${DOT} second family claude`,
    `  bounded gpt-repo ${DOT} detected by CODEX_THREAD_ID ${DOT} models from host.json`,
  ]);
});

test('v14: no host.json and no repo models file: the runtime default, with the overlay; the repo file still wins', () => {
  const res = hostRun({ files: { '.agents/harness.json': V14, ...WRAPPED }, env: { CODEX_THREAD_ID: 'x' }, args: ['--json'] });
  assert.strictEqual(res.status, 0, res.stdout + res.stderr);
  const report = JSON.parse(res.stdout);
  assert.strictEqual(report.modelsSource, 'runtime default');
  assert.strictEqual(report.line, `host codex ${DOT} main gpt-6.1-sol high ${DOT} second family claude`);
  const harness = JSON.stringify({ schema: 1, models: { codex: { main: { model: 'gpt-repo', effort: 'low' } } } });
  const over = hostRun({ files: { '.agents/harness.json': harness, ...WRAPPED }, env: { CODEX_THREAD_ID: 'x' } });
  assert.strictEqual(over.stdout.split('\n')[0], `host codex ${DOT} main gpt-repo low ${DOT} second family claude`);
  assert.match(over.stdout, / models from runtime default$/m);
  const repoFile = hostRun({ files: { '.agents/harness.json': harness, '.agents/harness-models.json': JSON.stringify({ schema: 1, hosts: HOST_MODELS }), ...WRAPPED }, host: SHIPPED_MODELS.hosts, env: { CODEX_THREAD_ID: 'x' }, args: ['--json'] });
  const fromRepo = JSON.parse(repoFile.stdout);
  assert.deepStrictEqual([fromRepo.modelsSource, fromRepo.line], ['repo', `host codex ${DOT} main gpt-host medium ${DOT} second family claude`], 'the repo file wins, with no overlay');
});

test('v14: a wrapper beside the script counts as installed; a copy without it does not', () => {
  // the repo models file, since a copy of the scripts has no runtime default beside it
  const files = { '.agents/harness.json': V14, '.agents/harness-models.json': JSON.stringify(SHIPPED_MODELS) };
  const sibling = hostRun({ files, env: { CODEX_THREAD_ID: 'x' } });
  assert.strictEqual(sibling.status, 0, sibling.stdout + sibling.stderr);
  assert.doesNotMatch(sibling.stdout, /HAZARD second-family-absent/, sibling.stdout);
  const copy = tmp('harness-host-nosibling-');
  cleanup.push(copy);
  fs.cpSync(SCRIPTS, copy, { recursive: true });
  for (const f of ['codex-run.mjs', 'claude-run.mjs']) fs.rmSync(path.join(copy, f));
  const none = hostRun({ files, env: { CODEX_THREAD_ID: 'x' }, scriptsDir: copy });
  assert.match(none.stdout, /^HAZARD second-family-absent .*claude: scripts\/claude-run\.mjs is not installed/m, none.stdout);
});

test('[B] WRAPPERS bound through HARNESS_BINDINGS is the path the script checks; without it, the default', () => {
  const copy = tmp('harness-host-wrappers-');
  cleanup.push(copy);
  fs.cpSync(SCRIPTS, copy, { recursive: true });
  for (const f of ['codex-run.mjs', 'claude-run.mjs']) fs.rmSync(path.join(copy, f));
  const bindings = path.join(tmp('harness-host-bindings-'), 'harness.json');
  cleanup.push(path.dirname(bindings));
  fs.writeFileSync(bindings, JSON.stringify({ schema: 1, bindings: { 'harness-host-core': { WRAPPERS: { codex: 'tools/codex-run.mjs', claude: 'tools/claude-run.mjs' } } } }));
  const files = { '.agents/harness-models.json': JSON.stringify(SHIPPED_MODELS), 'tools/codex-run.mjs': '', 'tools/claude-run.mjs': '' };
  const bound = hostRun({ files, env: { CODEX_THREAD_ID: 'x', HARNESS_BINDINGS: bindings }, scriptsDir: copy });
  assert.strictEqual(bound.status, 0, bound.stdout + bound.stderr);
  assert.doesNotMatch(bound.stdout, /HAZARD second-family-absent/, bound.stdout);
  const plain = hostRun({ files, env: { CODEX_THREAD_ID: 'x' }, scriptsDir: copy });
  assert.match(plain.stdout, /^HAZARD second-family-absent .*claude: scripts\/claude-run\.mjs is not installed/m, plain.stdout);
});

test('overlayModels: per host and per role key, a new object; a non-object overlay throws', () => {
  const url = pathToFileURL(path.join(SCRIPTS, CORE_REL)).href;
  const code = `import { overlayModels } from ${JSON.stringify(url)};
const hosts = { codex: { main: { model: 'a', effort: 'high' }, bounded: { model: 'b' }, second: 'claude' }, claude: { main: { model: 'c' }, bounded: { model: 'd' } } };
const out = overlayModels(hosts, { codex: { main: { model: 'x' } }, zcode: { main: { model: 'z' } } });
const threw = [null, [], 'x', { codex: 'x' }].map((o) => { try { overlayModels(hosts, o); return false; } catch { return true; } });
console.log(JSON.stringify({ out, hosts, same: out === hosts, threw }));`;
  const res = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', env: hermeticEnv(cleanup) });
  assert.strictEqual(res.status, 0, res.stderr);
  const got = JSON.parse(res.stdout);
  assert.deepStrictEqual(got.out.codex, { main: { model: 'x' }, bounded: { model: 'b' }, second: 'claude' }, 'a role key replaces its whole value');
  assert.deepStrictEqual(got.out.claude, { main: { model: 'c' }, bounded: { model: 'd' } });
  assert.deepStrictEqual(got.out.zcode, { main: { model: 'z' } });
  assert.deepStrictEqual(got.hosts.codex.main, { model: 'a', effort: 'high' }, 'the input is not changed');
  assert.deepStrictEqual(got.threw, [true, true, true, true]);
});

for (const dir of cleanup) fs.rmSync(dir, { recursive: true, force: true });

console.log(`\nPassed: ${passed}`);
console.log(`Failed: ${failed}`);
process.exit(failed > 0 ? 1 : 0);
