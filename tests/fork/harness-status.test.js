/**
 * Tests for skills/harness-bootstrap/scripts/harness-status.js (biji-dev/ecc-js):
 * lineage detection, manifest status, hazards, hashing, read-only behaviour.
 * All fixtures are built in temp directories; nothing outside them is touched.
 */

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const SCRIPT = path.join(ROOT, 'skills', 'harness-bootstrap', 'scripts', 'harness-status.js');

// Env for every child: no inherited GIT_* variable (git sets GIT_DIR and friends inside hooks),
// a throwaway HOME so no global git config is read, and hermetic config switches.
const SUITE_HOME = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-status-home-')));
function cleanEnv() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key];
  delete env.CODEX_HOME; // the script reads <CODEX_HOME>/config.toml; never the developer's
  return {
    ...env,
    HOME: SUITE_HOME,
    XDG_CONFIG_HOME: path.join(SUITE_HOME, '.config'),
    GIT_CONFIG_GLOBAL: os.devNull,
    GIT_CONFIG_NOSYSTEM: '1',
  };
}
const ENV = cleanEnv();

// Every fixture is removed after the test that made it.
let created = [];
const everCreated = [];
function cleanupFixtures() {
  for (const dir of created) fs.rmSync(dir, { recursive: true, force: true });
  created = [];
}
process.on('exit', () => fs.rmSync(SUITE_HOME, { recursive: true, force: true }));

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
  } finally {
    cleanupFixtures();
  }
}

function tmp(prefix) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  created.push(dir);
  everCreated.push(dir);
  return dir;
}

function git(repo, args) {
  const r = spawnSync('git', ['-C', repo, ...args], { encoding: 'utf8', env: ENV });
  assert.strictEqual(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`);
  return r.stdout;
}

function write(repo, rel, content) {
  const file = path.join(repo, ...rel.split('/'));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
}

/** A fixture repo from a {relpath: content} map. */
function mk(files, { initGit = true } = {}) {
  const repo = tmp('harness-status-');
  if (initGit) {
    git(repo, ['init', '-q', '-b', 'main']);
    git(repo, ['config', 'user.email', 'test@example.invalid']);
    git(repo, ['config', 'user.name', 'Test']);
    git(repo, ['config', 'commit.gpgsign', 'false']);
  }
  for (const [rel, content] of Object.entries(files)) write(repo, rel, content);
  return repo;
}

function run(repo, args = [], script = SCRIPT) {
  return spawnSync(process.execPath, [script, repo, ...args], { encoding: 'utf8', env: ENV });
}

function report(repo, script = SCRIPT) {
  const r = run(repo, [], script);
  assert.strictEqual(r.status, 0, `exit ${r.status}: ${r.stderr}`);
  return JSON.parse(r.stdout);
}

function ids(rep) {
  return rep.hazards.map(h => h.id);
}

function statusOf(rep, rel, block) {
  const row = rep.entries.find(e => e.path === rel && (e.block || undefined) === block);
  assert.ok(row, `no entry for ${rel}${block ? `#${block}` : ''}`);
  return row.status;
}

function sha(text) {
  return crypto.createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex');
}

function hashes(repo, specs) {
  const r = run(repo, ['--hash', ...specs]);
  assert.strictEqual(r.status, 0, `hash exit ${r.status}: ${r.stderr}`);
  const out = {};
  for (const line of r.stdout.trim().split('\n')) {
    const m = line.match(/^([0-9a-f]{64}) {2}(.+)$/);
    assert.ok(m, `bad hash line: ${line}`);
    out[m[2]] = m[1];
  }
  return out;
}

function snapshot(dir) {
  const out = [];
  (function rec(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) { out.push(`d ${path.relative(dir, full)}`); rec(full); }
      else { const s = fs.lstatSync(full); out.push(`f ${path.relative(dir, full)} ${s.size} ${s.mtimeMs}`); }
    }
  })(dir);
  return out.sort().join('\n');
}

/** Writes a copy of the shipped script with one named replacement applied; asserts it applied. */
function mutantOf(from, to) {
  const src = fs.readFileSync(SCRIPT, 'utf8');
  assert.strictEqual(src.split(from).length - 1, 1, `the replaced text is not in the script exactly once: ${from}`);
  const mutated = src.replace(from, () => to);
  assert.notStrictEqual(mutated, src, `replacement did not apply: ${from}`);
  const file = path.join(tmp('harness-status-mutant-'), 'harness-status.js');
  fs.writeFileSync(file, mutated);
  return file;
}

const GATES = 'Gate rule one\nGate rule two';
const AGENTS_MD = [
  '# Agents', '',
  '<!-- harness:begin gates -->', GATES, '<!-- harness:end gates -->', '',
  '<!-- harness:begin policy -->', 'Stakes: account data · public web · one owner · a payment sent', 'Never-auto policy: REVIEWED', 'Money paths are never merged on agent output.', '<!-- harness:end policy -->', '',
].join('\n');
const PRE_COMMIT = '#!/bin/sh\n# harness-bootstrap commit guard\nexit 0\n';

/** A manifest install whose manifest hashes come from the script's own --hash. */
function manifestFixture() {
  const repo = mk({
    'AGENTS.md': AGENTS_MD,
    '.githooks/pre-commit': PRE_COMMIT,
    'docs/harness-log.md': '# Harness log\n',
    'scripts/gone.sh': 'echo hi\n',
    // the commit lock (item 3), its merge hook (item 4) and its ref hook of a complete install
    '.claude/registry.md': '# Registry\n<!-- harness:active -->\n<!-- /harness:active -->\n',
    '.githooks/pre-merge-commit': '#!/bin/sh\nsh .githooks/harness-guard.sh\n',
    '.githooks/reference-transaction': '#!/bin/sh\nsh .githooks/harness-guard.sh "$@"\n',
  });
  // absolute, as the install sets it: a relative core.hooksPath is a hazard of its own
  git(repo, ['config', 'core.hooksPath', path.join(repo, '.githooks')]);
  const h = hashes(repo, ['AGENTS.md#gates', '.githooks/pre-commit', 'scripts/gone.sh']);
  const manifest = {
    schema: 1, skill: 'harness-bootstrap', skillVersion: 2, generated: '2026-10-19',
    modes: ['change'], targets: ['claude'], roles: { runner: 'task-runner' },
    entries: [
      { path: 'AGENTS.md', block: 'gates', kind: 'generated', sha256: h['AGENTS.md#gates'] },
      { path: 'AGENTS.md', block: 'policy', kind: 'reviewed' },
      { path: '.githooks/pre-commit', kind: 'generated', template: 'templates/harness-guard.sh', templateSha256: 'f'.repeat(64), sha256: h['.githooks/pre-commit'] },
      { path: 'docs/harness-log.md', kind: 'scaffold' },
      { path: 'scripts/gone.sh', kind: 'generated', sha256: h['scripts/gone.sh'] },
    ],
  };
  write(repo, '.agents/harness-manifest.json', JSON.stringify(manifest, null, 2));
  fs.unlinkSync(path.join(repo, 'scripts', 'gone.sh'));
  return repo;
}

// ── fresh and legacy repos ───────────────────────────────────────────────────

console.log('\nharness-status: lineage and hazards');

test('empty fresh repo: verdict none, no hazards, manifest null', () => {
  const rep = report(mk({}));
  assert.strictEqual(rep.lineage.verdict, 'none');
  assert.deepStrictEqual(rep.hazards, []);
  assert.strictEqual(rep.manifest, null);
  assert.deepStrictEqual(rep.entries, []);
  assert.strictEqual(rep.sizes['AGENTS.md'], null);
  assert.deepStrictEqual(rep.ids, { DEC: 0, D: 0, Q: 0, Dnum: 0 });
});

test('a non-git directory is tolerated', () => {
  const rep = report(mk({ 'AGENTS.md': '# x\n' }, { initGit: false }));
  assert.strictEqual(rep.lineage.verdict, 'none');
  assert.strictEqual(rep.sizes['AGENTS.md'], 4);
});

function legacyPlan() {
  return mk({
    '.claude/registry.md': '# Registry\n',
    '.claude/skills/task-runner/SKILL.md': '# task-runner\n',
    '.claude/agents/plan-conformance-auditor.md': '---\nname: plan-conformance-auditor\ntools: Read, Grep\n---\nAudits.\n',
    'CLAUDE.md': '# Project\n\nThe registry lists open work; the guard will refuse commits otherwise.\n\n## Never-auto categories\n\n- money\n',
    '.agents/skills/vendor-x/SKILL.md': '# vendor-x\n',
  });
}

test('legacy plan install: verdict plan and the four hazards', () => {
  const rep = report(legacyPlan());
  assert.strictEqual(rep.lineage.verdict, 'plan');
  assert.deepStrictEqual(rep.lineage.change, []);
  for (const id of ['registry-no-markers', 'guard-snippet-only', 'policy-no-status', 'skill-unlinked']) {
    assert.ok(ids(rep).includes(id), `missing hazard ${id}; got ${ids(rep)}`);
  }
  assert.ok(!ids(rep).includes('guard-missing'));
  assert.strictEqual(rep.manifest, null);
  assert.ok(rep.entries.length >= 3);
  assert.ok(rep.entries.every(e => e.kind === 'unknown' && e.status === 'legacy'));
  assert.ok(rep.entries.some(e => e.path === '.claude/registry.md'));
});

test('registry with markers and a pre-commit hook raises neither hazard', () => {
  const repo = mk({
    '.claude/registry.md': '# Registry\n<!-- harness:active -->\n<!-- /harness:active -->\n',
    '.git/hooks/pre-commit': '#!/bin/sh\nexit 0\n',
  });
  const got = ids(report(repo));
  assert.ok(!got.includes('registry-no-markers') && !got.includes('guard-missing') && !got.includes('guard-snippet-only'), got.join());
});

test('registry without any guard and no snippet: guard-missing; husky mention clears it', () => {
  const repo = mk({ '.claude/registry.md': '# Registry\n<!-- harness:active -->\n<!-- /harness:active -->\n' });
  assert.ok(ids(report(repo)).includes('guard-missing'));
  write(repo, '.husky/pre-commit', 'sh .githooks/harness-guard.sh\n');
  const got = ids(report(repo));
  assert.ok(!got.includes('guard-missing') && !got.includes('guard-snippet-only'));
});

test('core.hooksPath is honoured for the guard check', () => {
  const repo = mk({ '.claude/registry.md': '<!-- harness:active -->\n<!-- /harness:active -->\n', '.githooks/pre-commit': 'exit 0\n' });
  assert.ok(ids(report(repo)).includes('guard-missing'));
  git(repo, ['config', 'core.hooksPath', '.githooks']);
  assert.ok(!ids(report(repo)).includes('guard-missing'));
});

const SECRET = ['abcd1234', 'efgh5678', 'ijkl'].join(''); // built at run time: no credential-shaped literal in this file

function legacyChange() {
  return mk({
    '.claude/skills/change-workflow/SKILL.md': `# change-workflow\napi_key: "${SECRET}"\n`,
    '.claude/agents/crosscheck-auditor.md': '---\nname: crosscheck-auditor\ndescription: Read-only auditor.\ntools: Read, Grep, Glob, Bash\n---\nBody.\n',
    '.claude/settings.json': JSON.stringify({ hooks: { PostToolUse: [{ matcher: 'Edit', hooks: [{ type: 'command', command: 'prettier --write $CLAUDE_FILE_PATHS' }] }] } }, null, 2),
    'docs/plans/x.state.md': 'x'.repeat(9000),
    '.githooks/commit-msg': '#!/bin/sh\ngrep -q "\\[tier:" "$1" || exit 1\n',
  });
}

test('legacy change install: verdict change and the five hazards', () => {
  const rep = report(legacyChange());
  assert.strictEqual(rep.lineage.verdict, 'change');
  assert.deepStrictEqual(rep.lineage.plan, []);
  for (const id of ['readonly-agent-has-write-tools', 'hook-undocumented-var', 'secret-in-agent-files', 'state-file-over-budget', 'keyword-commit-hook']) {
    assert.ok(ids(rep).includes(id), `missing hazard ${id}; got ${ids(rep)}`);
  }
  const secret = rep.hazards.find(h => h.id === 'secret-in-agent-files');
  assert.strictEqual(secret.path, '.claude/skills/change-workflow/SKILL.md');
  assert.strictEqual(secret.line, 2);
  assert.deepStrictEqual(rep.sizes.stateFiles, [{ path: 'docs/plans/x.state.md', bytes: 9000 }]);
});

test('an agent with no effort: is agent-effort-unpinned; xhigh or max is effort-above-high', () => {
  const repo = mk({
    '.claude/agents/pinned.md': '---\nname: pinned\nmodel: sonnet\neffort: high\n---\nBody.\n',
    '.claude/agents/unpinned.md': '---\nname: unpinned\nmodel: opus\n---\nBody.\n',
    '.claude/agents/maxed.md': '---\nname: maxed\nmodel: opus\neffort: max\n---\nBody.\n',
  });
  const rep = report(repo);
  const at = id => rep.hazards.filter(h => h.id === id).map(h => h.path).sort();
  assert.deepStrictEqual(at('agent-effort-unpinned'), ['.claude/agents/unpinned.md']);
  assert.deepStrictEqual(at('effort-above-high'), ['.claude/agents/maxed.md']);
  // mutant: pinning the unpinned agent clears its hazard
  write(repo, '.claude/agents/unpinned.md', '---\nname: unpinned\nmodel: opus\neffort: high\n---\nBody.\n');
  assert.ok(!ids(report(repo)).includes('agent-effort-unpinned'));
});

test('an agent with no model: (or model: inherit) is agent-model-unpinned', () => {
  const repo = mk({
    '.claude/agents/pinned.md': '---\nname: pinned\nmodel: sonnet\neffort: high\n---\nBody.\n',
    '.claude/agents/bare.md': '---\nname: bare\neffort: high\n---\nBody.\n',
    '.claude/agents/inherit.md': '---\nname: inherit\nmodel: "inherit" # default\neffort: high\n---\nBody.\n',
  });
  const at = id => report(repo).hazards.filter(h => h.id === id).map(h => h.path).sort();
  assert.deepStrictEqual(at('agent-model-unpinned'), ['.claude/agents/bare.md', '.claude/agents/inherit.md']);
  // mutant: pinning both clears the hazard
  write(repo, '.claude/agents/bare.md', '---\nname: bare\nmodel: opus\neffort: high\n---\nBody.\n');
  write(repo, '.claude/agents/inherit.md', '---\nname: inherit\nmodel: sonnet\neffort: high\n---\nBody.\n');
  assert.ok(!ids(report(repo)).includes('agent-model-unpinned'));
});

test('effort parsing: quoted keys and values, indentation and comments count; an empty value is unpinned', () => {
  const repo = mk({
    '.claude/agents/quoted.md': '---\nname: quoted\n"effort": \'high\'\n---\nBody.\n',
    '.claude/agents/indented.md': '---\n  name: indented\n  effort: max # left from a spike\n---\nBody.\n',
    '.claude/agents/empty.md': '---\nname: empty\neffort:\nmodel: opus\n---\nBody.\n',
    '.claude/agents/null.md': '---\nname: nulled\neffort: null\n---\nBody.\n',
  });
  const rep = report(repo);
  const at = id => rep.hazards.filter(h => h.id === id).map(h => h.path).sort();
  assert.deepStrictEqual(at('agent-effort-unpinned'), ['.claude/agents/empty.md', '.claude/agents/null.md']);
  assert.deepStrictEqual(at('effort-above-high'), ['.claude/agents/indented.md']);
  assert.strictEqual(rep.hazards.find(h => h.id === 'effort-above-high').line, 3);
});

test('project settings above high effort are effort-above-high; high is not', () => {
  const repo = mk({ '.claude/settings.json': JSON.stringify({ effortLevel: 'high', env: { CLAUDE_CODE_EFFORT_LEVEL: 'xhigh' } }) });
  const found = report(repo).hazards.filter(h => h.id === 'effort-above-high');
  assert.strictEqual(found.length, 1);
  assert.match(found[0].detail, /CLAUDE_CODE_EFFORT_LEVEL is xhigh/);
  write(repo, '.claude/settings.json', JSON.stringify({ effortLevel: 'high' }));
  assert.ok(!ids(report(repo)).includes('effort-above-high'));
});

test('the layer-0 scripts are fingerprinted as legacy harness files without a manifest', () => {
  const repo = mk({ 'scripts/review-gate.mjs': '// x\n', 'scripts/docs-drift.mjs': '// x\n', 'scripts/unit-record.mjs': '// x\n' });
  const paths = report(repo).entries.map(e => e.path);
  for (const p of ['scripts/review-gate.mjs', 'scripts/docs-drift.mjs', 'scripts/unit-record.mjs']) assert.ok(paths.includes(p), `${p} not listed; got ${paths}`);
});

test('the secret value never appears in stdout (json or text)', () => {
  const repo = legacyChange();
  assert.ok(!run(repo).stdout.includes(SECRET));
  assert.ok(!run(repo, ['--text']).stdout.includes(SECRET));
  assert.ok(!run(repo, ['--text']).stdout.includes('abcd1234'));
});

test('other secret shapes are found', () => {
  const aws = 'AKIA' + 'ABCDEFGHIJKLMNOP'; // built at run time: no credential-shaped literal in this file
  const sk = 'sk-' + 'abcdefghijklmnopqrstuv';
  const repo = mk({
    '.claude/rules/a.md': `key ${aws}\n`,
    '.agents/skills/s/SKILL.md': '-----BEGIN RSA ' + 'PRIVATE KEY-----\n',
    '.claude/agents/a.md': `token ${sk}\n`,
  });
  const found = report(repo).hazards.filter(h => h.id === 'secret-in-agent-files').map(h => h.path).sort();
  assert.deepStrictEqual(found, ['.agents/skills/s/SKILL.md', '.claude/agents/a.md', '.claude/rules/a.md']);
  assert.ok(!run(repo).stdout.includes(aws) && !run(repo, ['--text']).stdout.includes(aws));
});

test('a JSON-escaped credential in a settings file is found and never printed', () => {
  const v = ['Zx9Qw7', 'Lm3Np5Rt8'].join('');
  // JSON.stringify escapes the quotes inside the strings, so the file holds password=\"<v>\" and \"api_key\": \"<v>\"
  const settings = JSON.stringify({
    hooks: { PreToolUse: [{ hooks: [{ type: 'command', command: `curl -d password="${v}" https://example.invalid` }] }] },
    note: `{"api_key": "${v}"}`,
  }, null, 2);
  assert.ok(settings.includes('password=\\"' + v + '\\"'), 'the fixture does not hold the escaped value');
  assert.ok(settings.includes('\\"api_key\\": \\"' + v), 'the fixture does not hold the escaped key');
  const repo = mk({ '.claude/settings.json': settings + '\n' });
  const lines = report(repo).hazards.filter(h => h.id === 'secret-in-agent-files').map(h => h.line).sort();
  assert.strictEqual(lines.length, 2, `expected both escaped credentials flagged, got lines ${JSON.stringify(lines)}`);
  assert.ok(!run(repo).stdout.includes(v));
  assert.ok(!run(repo, ['--text']).stdout.includes(v));
});

test('harness-status and check-agent-docs scan with the same credential pattern', () => {
  // The two files cannot share a module, so read each as text and take the first regex literal that starts
  // with the credential key alternation, up to its `/i` flag (followed by `,` or `]`).
  const extract = rel => {
    const text = fs.readFileSync(path.join(ROOT, rel), 'utf8');
    const m = text.match(/\/(\(api\[_-\]\?key\|secret\|token\|password\|passwd\).*?)\/i(?=[,\]])/);
    assert.ok(m, `${rel} holds no credential pattern`);
    return m[1];
  };
  const status = extract('skills/harness-bootstrap/scripts/harness-status.js');
  const lint = extract('skills/harness-bootstrap/templates/scripts/check-agent-docs.mjs');
  assert.strictEqual(status, lint, 'the two credential patterns differ');
});

test('secrets in the settings files and the instruction files are found', () => {
  const v = 'Zx9' + 'Qw7Lm3Np5Rt8';
  const repo = mk({
    '.claude/settings.json': '{ "env": { "API_KEY": "' + v + '" } }\n',
    '.claude/settings.local.json': '{ "permissions": { "allow": ["Bash(curl -H password=' + v + ')"] } }\n',
    'CLAUDE.md': '# x\ntoken: ' + v + '\n',
    'AGENTS.md': '# x\nsecret = ' + v + '\n',
  });
  const found = report(repo).hazards.filter(h => h.id === 'secret-in-agent-files').map(h => h.path).sort();
  assert.deepStrictEqual(found, ['.claude/settings.json', '.claude/settings.local.json', 'AGENTS.md', 'CLAUDE.md']);
  assert.ok(!run(repo, ['--text']).stdout.includes(v));
});

test('a Phase B draft (marked blocks, no manifest) is not an install, and its policy line is reported', () => {
  const merge = 'Small merges locally when clean. Trivial lands on its own. Full waits for the owner (tier).';
  const draft = [
    '# Agents', '', 'Never-auto policy: DRAFT — owner has not reviewed', '',
    '<!-- harness:begin policy -->', '- Access control', '<!-- harness:end policy -->', '',
    '<!-- harness:begin merge -->', merge, '<!-- harness:end merge -->', '',
  ].join('\n');
  const r = report(mk({ 'AGENTS.md': draft, 'docs/spec.md': '# spec\n' }));
  assert.strictEqual(r.lineage.verdict, 'none', JSON.stringify(r.lineage));
  assert.deepStrictEqual(r.entries, []);
  assert.ok(!ids(r).includes('lock-missing'), ids(r).join(','));
  assert.deepStrictEqual(r.policy, [{ path: 'AGENTS.md', status: 'DRAFT' }]);
  // the same tier text outside any marker block is still a legacy fingerprint
  const legacy = report(mk({ 'AGENTS.md': `# Agents\n\n${merge}\n` }));
  assert.strictEqual(legacy.lineage.verdict, 'change');
});

test('state files and decision ids outside docs/ (harness docs moved to harness/) are still seen', () => {
  const big = `# EP-1 state\n\n| DEC-1 | x |\n| DEC-2 | y |\n${'z'.repeat(9000)}\n`;
  const r = report(mk({ 'harness/plans/EP-1.state.md': big, 'docs/spec.md': '# spec\n' }));
  assert.deepStrictEqual(r.sizes.stateFiles.map(s => s.path), ['harness/plans/EP-1.state.md']);
  assert.ok(ids(r).includes('state-file-over-budget'), ids(r).join(','));
  assert.strictEqual(r.ids.DEC, 2);
});

test('stakes line (v9): a policy block with no line starting Stakes: is stakes-line-missing; with one, or with no policy block, none', () => {
  const policy = (body, extra = []) => mk({ 'AGENTS.md': ['# Agents', '', ...extra, '<!-- harness:begin policy -->', ...body, '<!-- harness:end policy -->', ''].join('\n') });
  const h = report(policy(['Never-auto policy: REVIEWED', 'The stakes are low.'])).hazards.find(x => x.id === 'stakes-line-missing');
  assert.ok(h, 'expected stakes-line-missing');
  assert.deepStrictEqual([h.path, h.line], ['AGENTS.md', 3]);
  assert.strictEqual(h.detail, 'the policy block has no line starting "Stakes:": every reviewer brief judges severity with no threat model');
  assert.ok(!ids(report(policy(['Stakes: user notes · public web · one owner · a deleted note', 'Never-auto policy: REVIEWED']))).includes('stakes-line-missing'));
  assert.ok(!ids(report(policy(['  Stakes: a · b · c · d']))).includes('stakes-line-missing'), 'an indented line still starts with it');
  assert.ok(ids(report(policy(['Never-auto policy: REVIEWED'], ['Stakes: outside the block', '']))).includes('stakes-line-missing'), 'a line outside the block does not count');
  assert.ok(!ids(report(mk({ 'AGENTS.md': '# Agents\nNo policy block here.\n' }))).includes('stakes-line-missing'), 'no policy block: no hazard');
});

test('the run\'s blocks (v9): one still in AGENTS.md is block-in-base at skillVersion 9 and an upgrade proposal below it', () => {
  const RUN = ['types', 'tiers', 'gates', 'stops', 'scope', 'context', 'triggers', 'models'];
  const blocks = RUN.flatMap(b => [`<!-- harness:begin ${b} -->`, `${b} text`, `<!-- harness:end ${b} -->`]);
  const agents = ['# Agents', '', ...blocks, '<!-- harness:begin run -->', 'Every change runs through task-runner.', '<!-- harness:end run -->', ''].join('\n');
  const manifest = (v) => JSON.stringify({ schema: 1, skill: 'harness-bootstrap', skillVersion: v, generated: '2026-11-07', modes: ['plan'], entries: [] });
  const at = (v, files = { 'AGENTS.md': agents }) => mk({ ...files, '.agents/harness-manifest.json': manifest(v) });
  const v9 = report(at(9));
  const haz = v9.hazards.filter(h => h.id === 'block-in-base');
  assert.deepStrictEqual(haz.map(h => [h.path, h.line]), RUN.map((b, i) => ['AGENTS.md', 3 + 3 * i]));
  assert.strictEqual(haz[0].detail, 'the types block is in AGENTS.md, which every session and Codex run loads; at skillVersion 9 it lives in .agents/skills/task-runner/process.md');
  assert.deepStrictEqual(v9.proposals, []);
  const v8 = report(at(8));
  assert.ok(!ids(v8).includes('block-in-base'), 'below 9 it is no hazard');
  assert.deepStrictEqual(v8.proposals.map(p => [p.id, p.line]), RUN.map((b, i) => ['block-in-base', 3 + 3 * i]));
  assert.strictEqual(v8.proposals[2].detail, 'the gates block is in AGENTS.md; the v9 upgrade moves it to .agents/skills/task-runner/process.md');
  assert.strictEqual(report(mk({ 'AGENTS.md': agents })).proposals.length, RUN.length, 'no manifest: an older install, proposals too');
  // moved: the blocks under process.md's markers are off the base
  const moved = at(9, { 'AGENTS.md': '# Agents\n<!-- harness:begin run -->\nrun\n<!-- harness:end run -->\n', '.agents/skills/task-runner/process.md': agents });
  assert.ok(!ids(report(moved)).includes('block-in-base'));
  assert.deepStrictEqual(report(moved).proposals, []);
  assert.match(run(at(8), ['--text']).stdout, /\nupgrade proposals \(8\):\n- block-in-base AGENTS\.md:3 -- the types block is in AGENTS\.md; the v9 upgrade moves it/);
  assert.doesNotMatch(run(moved, ['--text']).stdout, /upgrade proposals/, 'none: no section');
});

test('foundation stage: reported, and flagged once tests exist', () => {
  const manifest = (stage) => JSON.stringify({ schema: 1, skill: 'harness-bootstrap', skillVersion: 2, generated: '2026-10-19', modes: ['plan'], ...(stage ? { stage } : {}), entries: [] });
  const docsOnly = mk({ '.agents/harness-manifest.json': manifest('foundation'), 'docs/spec.md': '# spec\n' });
  const r1 = report(docsOnly);
  assert.strictEqual(r1.manifest.stage, 'foundation');
  assert.ok(!ids(r1).includes('foundation-stage-has-tests'), 'no tests yet: no hazard');
  assert.match(run(docsOnly, ['--text']).stdout, /stage foundation/);

  for (const testFile of ['packages/a/test/x.test.ts', 'tests/test_api.py', 'svc/handler_test.go', 'src/a.spec.js']) {
    const withTests = mk({ '.agents/harness-manifest.json': manifest('foundation'), [testFile]: 'x\n' });
    const h = report(withTests).hazards.find(x => x.id === 'foundation-stage-has-tests');
    assert.ok(h, 'expected the hazard for ' + testFile);
    assert.strictEqual(h.path, '.agents/harness-manifest.json');
  }
  // the harness's own template tests are listed in the manifest; they are not the project's first test
  const own = 'scripts/lib/check-agent-docs.test.mjs';
  const withOwn = (extra) => mk({
    '.agents/harness-manifest.json': JSON.stringify({ schema: 1, skill: 'harness-bootstrap', skillVersion: 2, generated: '2026-10-19', modes: ['plan'], stage: 'foundation', flipAfter: 'EP-27.01', entries: [{ path: own, kind: 'generated', sha256: sha('x\n') }] }),
    [own]: 'x\n', ...extra,
  });
  const stage1 = report(withOwn({}));
  assert.ok(!ids(stage1).includes('foundation-stage-has-tests'), 'a manifest-listed test file is the harness, not the project');
  assert.strictEqual(stage1.manifest.flipAfter, 'EP-27.01');
  assert.match(run(withOwn({}), ['--text']).stdout, /flip after EP-27\.01/);
  assert.ok(ids(report(withOwn({ 'packages/contract/a.test.ts': 'x\n' }))).includes('foundation-stage-has-tests'));
  const ignored = mk({ '.agents/harness-manifest.json': manifest('foundation'), 'node_modules/z/x.test.js': 'x\n' });
  assert.ok(!ids(report(ignored)).includes('foundation-stage-has-tests'), 'dependencies are not the project tests');
  const flipped = mk({ '.agents/harness-manifest.json': manifest('full'), 'src/a.test.js': 'x\n' });
  assert.ok(!ids(report(flipped)).includes('foundation-stage-has-tests'));
  const noStage = report(mk({ '.agents/harness-manifest.json': manifest(null), 'src/a.test.js': 'x\n' }));
  assert.strictEqual(noStage.manifest.stage, 'full');
  assert.ok(!ids(noStage).includes('foundation-stage-has-tests'));
});

test('foundation stage (js.13): a gitignored test file is not the first test; a tracked one is, and so is an untracked one git does not ignore', () => {
  const manifest = JSON.stringify({ schema: 1, skill: 'harness-bootstrap', skillVersion: 2, generated: '2026-10-19', modes: ['plan'], stage: 'foundation', entries: [] });
  const base = { '.agents/harness-manifest.json': manifest, '.gitignore': 'scratch/\n' };
  const ignored = mk({ ...base, 'scratch/x.test.js': 'x\n' });
  assert.ok(!ids(report(ignored)).includes('foundation-stage-has-tests'), 'review scratch under .gitignore is not the project');
  git(ignored, ['add', '-A']);
  assert.ok(!ids(report(ignored)).includes('foundation-stage-has-tests'), 'staging does not un-ignore it');
  const tracked = mk({ ...base, 'src/x.test.js': 'x\n' });
  git(tracked, ['add', '-A']);
  const h = report(tracked).hazards.find(x => x.id === 'foundation-stage-has-tests');
  assert.ok(h && /src\/x\.test\.js/.test(h.detail), 'a tracked test file counts');
  assert.ok(ids(report(mk({ ...base, 'src/x.test.js': 'x\n' }))).includes('foundation-stage-has-tests'), 'an untracked, unignored one counts');
  // mutant: a walk of the disk (the old check) counts the ignored file
  const mutant = mutantOf("const out = isRepoTop() ? gitAt(REPO, ['ls-files', '--cached', '--others', '--exclude-standard', '-z']) : null;", 'const out = null;');
  assert.ok(ids(report(ignored, mutant)).includes('foundation-stage-has-tests'));
});

// v10: the merge block's standing grant, the policy block's production field
const GRANT_TEXT = 'Grant: merge when green · push after merge · recommendation on reversible cards';
// DEC-16: the v14 standing grant, four parts (runtime/migrate/files-plan.mjs V14_GRANT)
const GRANT_TEXT_V14 = ['Grant: merge when green', 'push after merge', 'recommendation on reversible cards', 'Gate 1 on its recommendation'].join(` ${String.fromCodePoint(0xb7)} `);
function grantRepo({ v = 10, policy = ['Stakes: account data · one owner · production: none', 'Never-auto policy: REVIEWED'], merge = [GRANT_TEXT, 'Push deploys: no'], gates, files = {}, track = true } = {}) {
  const lines = ['# Agents', '', '<!-- harness:begin policy -->', ...policy, '<!-- harness:end policy -->', ''];
  if (merge) lines.push('<!-- harness:begin merge -->', ...merge, '<!-- harness:end merge -->', '');
  const repo = mk({
    'AGENTS.md': lines.join('\n'),
    '.agents/harness-manifest.json': JSON.stringify({ schema: 1, skill: 'harness-bootstrap', skillVersion: v, generated: '2026-11-09', modes: ['plan'], entries: [] }),
    ...(gates === undefined ? {} : { 'scripts/run-gates.sh': gates }),
    ...files,
  });
  if (track) git(repo, ['add', '-A']);
  return repo;
}
const COUNTED_GATES = "#!/bin/bash\n# >>> harness:gates [B]\n# gate_counted test always 'x' 'y'\ngate_counted test always '^COUNTED node [1-9]' 'node scripts/run-counted.mjs'\n# <<< harness:gates\n";
const UNCOUNTED_GATES = "#!/bin/bash\n# >>> harness:gates [B]\n# gate_counted test always 'x' 'y'\ngate test always 'npm test'\n# <<< harness:gates\n";
const GRANT_IDS = ['grant-line-missing', 'push-deploys-missing', 'production-missing', 'grant-without-machine-gates'];
const grantHazards = rep => rep.hazards.filter(h => GRANT_IDS.includes(h.id));

test('grant (v10): a merge block with no Grant: line is grant-line-missing at skillVersion 10; with one, not', () => {
  const missing = report(grantRepo({ merge: ['Small merges locally.', 'Push deploys: no'] }));
  const h = missing.hazards.find(x => x.id === 'grant-line-missing');
  assert.ok(h, ids(missing).join());
  assert.deepStrictEqual([h.path, h.line], ['AGENTS.md', 8]);
  assert.ok(!ids(report(grantRepo())).includes('grant-line-missing'));
  assert.ok(!ids(report(grantRepo({ merge: ['  Grant: none', 'Push deploys: yes'] }))).includes('grant-line-missing'));
  assert.deepStrictEqual(grantHazards(report(grantRepo({ merge: null }))), [], 'no merge block: no grant hazards');
});

test('grant (v10): push-deploys-missing without a Push deploys: yes|no line', () => {
  assert.ok(ids(report(grantRepo({ merge: [GRANT_TEXT] }))).includes('push-deploys-missing'));
  assert.ok(ids(report(grantRepo({ merge: [GRANT_TEXT, 'Push deploys: maybe'] }))).includes('push-deploys-missing'));
  assert.ok(!ids(report(grantRepo({ merge: [GRANT_TEXT, 'Push deploys: yes'] }))).includes('push-deploys-missing'));
  assert.ok(!ids(report(grantRepo())).includes('push-deploys-missing'));
});

test('production (v10): a Stakes line without production: none|live is production-missing; with one, or with no policy block, not', () => {
  const h = report(grantRepo({ policy: ['Stakes: account data · one owner', 'Never-auto policy: REVIEWED'] })).hazards.find(x => x.id === 'production-missing');
  assert.ok(h);
  assert.deepStrictEqual([h.path, h.line], ['AGENTS.md', 3]);
  assert.ok(ids(report(grantRepo({ policy: ['Stakes: a · production: maybe'] }))).includes('production-missing'));
  assert.ok(ids(report(grantRepo({ policy: ['production: none', 'Stakes: a · b'] }))).includes('production-missing'), 'the field belongs on the Stakes line');
  assert.ok(!ids(report(grantRepo())).includes('production-missing'));
  assert.ok(!ids(report(grantRepo({ policy: ['Stakes: a · production: live'] }))).includes('production-missing'));
  assert.ok(!ids(report(mk({ 'AGENTS.md': '# Agents\n', '.agents/harness-manifest.json': JSON.stringify({ schema: 1, skill: 'harness-bootstrap', skillVersion: 10, generated: '2026-11-09', modes: ['plan'], entries: [] }) }))).includes('production-missing'));
});

test('grant (v10): grant-without-machine-gates needs a gate_counted line in run-gates.sh and a tracked test file', () => {
  const test_ = { 'src/a.test.js': 'x\n' };
  const none = report(grantRepo({ gates: UNCOUNTED_GATES, files: test_ }));
  const h = none.hazards.find(x => x.id === 'grant-without-machine-gates');
  assert.ok(h, ids(none).join());
  assert.match(h.detail, /no gate_counted line/);
  assert.doesNotMatch(h.detail, /no test file/);
  assert.match(h.detail, /until a counted product test gate exists, the grant narrows to Small-only auto-merge; the first unit adds the gate/);
  assert.deepStrictEqual([h.path, h.line], ['AGENTS.md', 8]);
  const noFile = report(grantRepo({ gates: COUNTED_GATES })).hazards.find(x => x.id === 'grant-without-machine-gates');
  assert.ok(noFile && /git lists no test file/.test(noFile.detail) && !/gate_counted/.test(noFile.detail), JSON.stringify(noFile));
  const both = report(grantRepo({})).hazards.find(x => x.id === 'grant-without-machine-gates');
  assert.ok(both && /is missing/.test(both.detail) && /git lists no test file/.test(both.detail), 'a missing run-gates.sh counts as no counted gate');
  assert.ok(!ids(report(grantRepo({ gates: COUNTED_GATES, files: test_ }))).includes('grant-without-machine-gates'), 'both present: no hazard');
  assert.ok(ids(report(grantRepo({ gates: '# gate_counted a b c d\n', files: test_ }))).includes('grant-without-machine-gates'), 'a commented line, outside the markers, is no gate');
  // a gitignored test file is not a test file; the manifest's own template test is not the project's
  const ignored = grantRepo({ gates: COUNTED_GATES, files: { '.gitignore': 'scratch/\n', 'scratch/x.test.js': 'x\n' } });
  assert.ok(ids(report(ignored)).includes('grant-without-machine-gates'));
});

test('grant (v10): a tracked symlink named *.test.js to an ignored or outside file is no test; a tracked regular file or a link to a tracked file inside the project is', () => {
  const linked = ({ target, files }) => {
    const repo = grantRepo({ gates: COUNTED_GATES, files: { '.gitignore': 'outside.js\n', 'outside.js': 'x\n', ...files }, track: false });
    fs.mkdirSync(path.join(repo, 'test'), { recursive: true });
    fs.symlinkSync(target, path.join(repo, 'test', 'foo.test.js'));
    git(repo, ['add', '-A']);
    return repo;
  };
  const gap = repo => report(repo).hazards.find(x => x.id === 'grant-without-machine-gates');
  // The link's target is gitignored: git tracks the link, and nothing in the repository holds a test.
  const phony = linked({ target: '../outside.js', files: {} });
  assert.deepStrictEqual(git(phony, ['ls-files', 'test']).trim(), 'test/foo.test.js');
  assert.ok(gap(phony) && /git lists no test file/.test(gap(phony).detail), 'a link to an ignored file clears nothing');
  // A fresh clone has the link and no target at all.
  fs.rmSync(path.join(phony, 'outside.js'));
  assert.ok(gap(phony), 'a dangling link clears nothing');
  // A link out of the project, to a file that is there.
  const away = tmp('harness-status-away-');
  write(away, 'real.js', 'x\n');
  assert.ok(gap(linked({ target: path.join(away, 'real.js'), files: {} })), 'a link to a file outside the project clears nothing');
  // A link to a tracked file inside the project counts, and so does a plain tracked test file.
  assert.ok(!gap(linked({ target: '../src/real.js', files: { 'src/real.js': 'x\n' } })), 'a link to a tracked file inside the project is a test');
  assert.ok(!gap(grantRepo({ gates: COUNTED_GATES, files: { 'src/a.test.js': 'x\n' } })), 'a tracked regular test file counts');
});

test('grant (v10): Grant: none raises no grant-without-machine-gates', () => {
  assert.ok(!ids(report(grantRepo({ merge: ['Grant: none', 'Push deploys: no'] }))).includes('grant-without-machine-gates'));
  assert.ok(!ids(report(grantRepo({ merge: ['Grant:   NONE  ', 'Push deploys: no'] }))).includes('grant-without-machine-gates'));
  assert.ok(!ids(report(grantRepo({ merge: ['Push deploys: no'] }))).includes('grant-without-machine-gates'), 'at 10 an absent line is grant-line-missing, not a grant');
});

test('grant (v10): below skillVersion 10 the same gaps are upgrade proposals, not hazards', () => {
  const gaps = { v: 9, policy: ['Stakes: account data · one owner'], merge: ['Small merges locally.'] };
  const rep = report(grantRepo(gaps));
  assert.deepStrictEqual(grantHazards(rep), []);
  assert.deepStrictEqual(rep.proposals.map(p => p.id).sort(), ['grant-line-missing', 'grant-without-machine-gates', 'production-missing', 'push-deploys-missing']);
  const line = rep.proposals.find(p => p.id === 'grant-line-missing');
  assert.deepStrictEqual([line.path, line.line, line.detail], ['AGENTS.md', 7, 'the v10 upgrade writes the standing grant into the merge block']);
  assert.match(rep.proposals.find(p => p.id === 'grant-without-machine-gates').detail, /the first unit adds the gate/, 'an absent Grant: below 10 is the default grant');
  assert.deepStrictEqual(report(grantRepo({ v: 9, merge: ['Grant: none', 'Push deploys: no'] })).proposals.map(p => p.id), [], 'a written none and every line present: nothing to propose');
  const text = run(grantRepo(gaps), ['--text']).stdout;
  assert.match(text, /\nupgrade proposals \(4\):\n/);
  assert.match(text, /- grant-line-missing AGENTS\.md:7 -- the v10 upgrade writes the standing grant into the merge block/);
  const hazText = run(grantRepo({ v: 10, merge: [GRANT_TEXT] }), ['--text']).stdout;
  assert.match(hazText, /- push-deploys-missing AGENTS\.md:8 -- /);
  assert.match(hazText, /- grant-without-machine-gates AGENTS\.md:8 -- /);
});

test('lineage fingerprints: Missed by harness, codex-run, tier table, both', () => {
  const repo = mk({
    'docs/notes.md': 'Missed by harness: a thing\n',
    'scripts/codex-run.mjs': '// x\n',
    'AGENTS.md': '| tier | route |\n| Trivial | direct |\n| Full | everything |\n',
  });
  const rep = report(repo);
  assert.strictEqual(rep.lineage.verdict, 'both');
  assert.ok(rep.lineage.plan.some(e => e.startsWith('docs/notes.md')));
  assert.ok(rep.lineage.change.includes('scripts/codex-run.mjs'));
  assert.ok(rep.lineage.change.some(e => e.startsWith('AGENTS.md')));
});

test('size hazards, skill drift, id counts', () => {
  const repo = mk({
    'AGENTS.md': 'a'.repeat(32769),
    'CLAUDE.md': 'b'.repeat(40001),
    '.agents/skills/s/SKILL.md': 'one\n',
    '.claude/skills/s/SKILL.md': 'two\n',
    'docs/decisions.md': 'DEC-1 DEC-2 DEC-2 D-7 Q-1 Q-2 Q-3\n',
  });
  const rep = report(repo);
  for (const id of ['agents-md-codex-truncation', 'claude-md-large', 'skill-link-drift']) assert.ok(ids(rep).includes(id), id);
  assert.deepStrictEqual(rep.ids, { DEC: 2, D: 1, Q: 3, Dnum: 0 });
  // an identical copy is not drift, and a symlink to the .agents skill is not drift
  write(repo, '.claude/skills/s/SKILL.md', 'one\n');
  assert.ok(!ids(report(repo)).includes('skill-link-drift'));
  fs.rmSync(path.join(repo, '.claude', 'skills', 's'), { recursive: true });
  fs.symlinkSync(path.join(repo, '.agents', 'skills', 's'), path.join(repo, '.claude', 'skills', 's'), 'dir');
  assert.ok(!ids(report(repo)).includes('skill-link-drift'));
});

test('a read-only agent without write tools is fine', () => {
  const repo = mk({ '.claude/agents/a.md': '---\nname: a\ntools: Read, Grep\n---\nRead-only reviewer.\n' });
  assert.ok(!ids(report(repo)).includes('readonly-agent-has-write-tools'));
});

const REGISTRY = '# Registry\n<!-- harness:active -->\n<!-- /harness:active -->\n';

test('linked worktree: the shared hooks dir is found, no false guard-missing', () => {
  const repo = mk({ '.claude/registry.md': REGISTRY, '.git/hooks/pre-commit': '#!/bin/sh\nexit 0\n' });
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'fixture']);
  const wt = `${repo}-wt1`;
  created.push(wt);
  git(repo, ['worktree', 'add', '-q', wt]);
  assert.ok(fs.statSync(path.join(wt, '.git')).isFile(), 'worktree .git should be a file');
  assert.ok(!ids(report(repo)).includes('guard-missing'));
  assert.ok(!ids(report(wt)).includes('guard-missing'), 'false guard-missing in a linked worktree');
  // and a worktree of a repo with no guard still reports it
  fs.unlinkSync(path.join(repo, '.git', 'hooks', 'pre-commit'));
  assert.ok(ids(report(wt)).includes('guard-missing'));
});

test('a plain directory nested inside another repository does not inherit its hooks', () => {
  const outer = mk({ '.git/hooks/pre-commit': '#!/bin/sh\nexit 0\n' });
  write(outer, 'sub/.claude/registry.md', REGISTRY);
  const nested = path.join(outer, 'sub');
  assert.ok(ids(report(nested)).includes('guard-missing'), 'the outer repo hooks hid guard-missing');
  // the outer repository itself still sees its own hook
  write(outer, '.claude/registry.md', REGISTRY);
  assert.ok(!ids(report(outer)).includes('guard-missing'));
});

test('an inherited GIT_DIR (as inside a git hook) does not redirect the hooks lookup', () => {
  const decoy = mk({ '.git/hooks/pre-commit': '#!/bin/sh\nexit 0\n' });
  const plain = mk({ '.claude/registry.md': REGISTRY }, { initGit: false });
  const r = spawnSync(process.execPath, [SCRIPT, plain], {
    encoding: 'utf8',
    env: { ...ENV, GIT_DIR: path.join(decoy, '.git'), GIT_WORK_TREE: decoy, GIT_INDEX_FILE: path.join(decoy, '.git', 'index') },
  });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.ok(JSON.parse(r.stdout).hazards.some(h => h.id === 'guard-missing'), 'the decoy GIT_DIR hid guard-missing');
  // and a real repo is still judged by its own hooks, not the decoy's
  const real = mk({ '.claude/registry.md': REGISTRY, '.git/hooks/pre-commit': '#!/bin/sh\nexit 0\n' });
  const r2 = spawnSync(process.execPath, [SCRIPT, real], {
    encoding: 'utf8',
    env: { ...ENV, GIT_DIR: path.join(decoy, '.git') },
  });
  assert.ok(!JSON.parse(r2.stdout).hazards.some(h => h.id === 'guard-missing'));
});

test('the suite itself builds child envs without GIT_* variables', () => {
  process.env.GIT_DIR = '/nonexistent-decoy';
  try {
    assert.ok(!('GIT_DIR' in cleanEnv()));
  } finally {
    delete process.env.GIT_DIR;
  }
});

test('core.hooksPath with ~/ and a relative path resolve through git', () => {
  const home = tmp('harness-status-home-');
  write(home, 'hooks/pre-commit', 'exit 0\n');
  const repo = mk({ '.claude/registry.md': REGISTRY });
  git(repo, ['config', 'core.hooksPath', '~/hooks']);
  const r = spawnSync(process.execPath, [SCRIPT, repo], { encoding: 'utf8', env: { ...ENV, HOME: home, USERPROFILE: home } });
  assert.strictEqual(r.status, 0, r.stderr);
  assert.ok(!ids(JSON.parse(r.stdout)).includes('guard-missing'), 'tilde hooksPath not honoured');
});

test('lefthook.yml mentioning harness-guard counts as a guard; one that does not does not', () => {
  const repo = mk({ '.claude/registry.md': REGISTRY, 'lefthook.yml': 'pre-commit:\n  commands:\n    lint:\n      run: npm run lint\n' });
  assert.ok(ids(report(repo)).includes('guard-missing'));
  write(repo, 'lefthook.yml', 'pre-commit:\n  commands:\n    guard:\n      run: sh .githooks/harness-guard.sh\n');
  const got = ids(report(repo));
  assert.ok(!got.includes('guard-missing') && !got.includes('guard-snippet-only'), got.join());
});

test('mutant: lefthook lookup removed -> the lefthook assertion fails', () => {
  const mutantScript = mutantOf("read('lefthook.yml')", "read('lefthook.none')");
  const repo = mk({ '.claude/registry.md': REGISTRY, 'lefthook.yml': 'run: sh harness-guard.sh\n' });
  assert.ok(!ids(report(repo)).includes('guard-missing'));
  assert.ok(ids(report(repo, mutantScript)).includes('guard-missing'));
});

test('.agents/skills without .claude/skills is the expected layout: skill-unlinked stays quiet', () => {
  const repo = mk({ '.agents/skills/s/SKILL.md': 'one\n' });
  assert.ok(!ids(report(repo)).includes('skill-unlinked'));
  fs.mkdirSync(path.join(repo, '.claude', 'skills'), { recursive: true });
  assert.ok(ids(report(repo)).includes('skill-unlinked'));
  const mutantScript = mutantOf("if (isDir('.claude/skills')) haz('skill-unlinked'", "if (true) haz('skill-unlinked'");
  fs.rmSync(path.join(repo, '.claude'), { recursive: true });
  assert.ok(ids(report(repo, mutantScript)).includes('skill-unlinked'), 'mutant should be noisy');
});

test('state files inside other checkouts (.claude/worktrees, any dir with .git) are ignored', () => {
  const repo = mk({
    'docs/ok.md': 'x\n',
    '.claude/worktrees/w1/docs/plans/old.state.md': 'x'.repeat(9000),
    '.claude/worktrees/w1/.git': 'gitdir: /nonexistent\n',
    '.claude/worktrees/w2/big.state.md': 'x'.repeat(9000),
    'docs/nested/.git': 'gitdir: /nonexistent\n',
    'docs/nested/big.state.md': 'x'.repeat(9000),
    '.claude/agents/note.md': 'Fine.\n',
    '.claude/worktrees/w1/.claude/agents/bad.md': 'token = abcdefghijklmnop1234\n',
  });
  const rep = report(repo);
  assert.deepStrictEqual(rep.sizes.stateFiles, []);
  assert.ok(!ids(rep).includes('state-file-over-budget'), JSON.stringify(rep.hazards));
  // each rule on its own
  const onlyPath = mk({ '.claude/worktrees/w2/big.state.md': 'x'.repeat(9000) });
  assert.deepStrictEqual(report(onlyPath).sizes.stateFiles, []);
  const onlyGit = mk({ 'docs/nested/.git': 'gitdir: x\n', 'docs/nested/big.state.md': 'x'.repeat(9000) });
  assert.deepStrictEqual(report(onlyGit).sizes.stateFiles, []);
  const normal = mk({ 'docs/plans/big.state.md': 'x'.repeat(9000) });
  assert.strictEqual(report(normal).sizes.stateFiles.length, 1);
});

test('mutants: the .claude/worktrees skip and the nested .git skip each matter', () => {
  const repo = mk({
    '.claude/worktrees/w2/big.state.md': 'x'.repeat(9000),
    'docs/nested/.git': 'gitdir: x\n',
    'docs/nested/big.state.md': 'x'.repeat(9000),
  });
  assert.strictEqual(report(repo).sizes.stateFiles.length, 0);
  const noPath = mutantOf("rel === '.claude' && e.name === 'worktrees'", 'false');
  assert.strictEqual(report(repo, noPath).sizes.stateFiles.length, 1);
  const noGit = mutantOf("fs.existsSync(path.join(abs(child), '.git'))", 'false');
  assert.strictEqual(report(repo, noGit).sizes.stateFiles.length, 1);
});

test('a read-only agent with no tools line inherits every tool and is flagged', () => {
  const repo = mk({
    '.claude/agents/a.md': '---\nname: a\n---\nRead-only reviewer.\n',
    '.claude/agents/b.md': '---\nname: b\ndescription: Read-only auditor\ntools: Read, Grep\n---\nBody.\n',
    '.claude/agents/c.md': '---\nname: c\n---\nWrites freely.\n',
  });
  const found = report(repo).hazards.filter(h => h.id === 'readonly-agent-has-write-tools');
  assert.deepStrictEqual(found.map(h => h.path), ['.claude/agents/a.md']);
  assert.ok(/no tools: line/.test(found[0].detail), found[0].detail);
});

test('a symlinked CLAUDE.md -> AGENTS.md is reported once (markers, policy, tier table)', () => {
  const repo = mk({
    'AGENTS.md': '<!-- harness:begin gates -->\n| tier | route |\n| Trivial | direct |\n| Full | all |\nNever-auto categories:\n- money\n',
  });
  fs.symlinkSync('AGENTS.md', path.join(repo, 'CLAUDE.md'));
  const rep = report(repo);
  const count = id => rep.hazards.filter(h => h.id === id).length;
  assert.strictEqual(count('marker-unbalanced'), 1, JSON.stringify(rep.hazards));
  assert.strictEqual(count('policy-no-status'), 1);
  assert.strictEqual(rep.markers.length, 1);
  assert.strictEqual(rep.lineage.change.filter(e => /tier table/.test(e)).length, 1);
  assert.strictEqual(rep.sizes['AGENTS.md'], rep.sizes['CLAUDE.md']);
});

test('skill-link-drift words a dangling link and a link elsewhere truthfully', () => {
  const dangling = mk({ '.agents/skills/s/SKILL.md': 'one\n' });
  fs.mkdirSync(path.join(dangling, '.claude', 'skills'), { recursive: true });
  fs.symlinkSync(path.join(dangling, 'nowhere'), path.join(dangling, '.claude', 'skills', 's'), 'dir');
  const d = report(dangling).hazards.find(h => h.id === 'skill-link-drift');
  assert.ok(d, 'dangling link not flagged');
  assert.ok(/dangling/.test(d.detail) && !/not a symlink/.test(d.detail), d.detail);

  const elsewhere = mk({ '.agents/skills/s/SKILL.md': 'one\n', 'other/s/SKILL.md': 'two\n' });
  fs.mkdirSync(path.join(elsewhere, '.claude', 'skills'), { recursive: true });
  fs.symlinkSync(path.join(elsewhere, 'other', 's'), path.join(elsewhere, '.claude', 'skills', 's'), 'dir');
  const e = report(elsewhere).hazards.find(h => h.id === 'skill-link-drift');
  assert.ok(e, 'link to another copy not flagged');
  assert.ok(/points elsewhere/.test(e.detail) && !/not a symlink/.test(e.detail), e.detail);

  const copy = mk({ '.agents/skills/s/SKILL.md': 'one\n', '.claude/skills/s/SKILL.md': 'two\n' });
  assert.ok(/not a symlink/.test(report(copy).hazards.find(h => h.id === 'skill-link-drift').detail));
});

// ── manifest ─────────────────────────────────────────────────────────────────

console.log('\nharness-status: manifest status');

test('--hash: block text excludes the marker lines and newlines; file hash is of the whole text', () => {
  const repo = manifestFixture();
  const h = hashes(repo, ['AGENTS.md#gates', 'AGENTS.md', '.githooks/pre-commit']);
  assert.strictEqual(h['AGENTS.md#gates'], sha(GATES));
  assert.strictEqual(h['AGENTS.md'], sha(AGENTS_MD));
  assert.strictEqual(h['.githooks/pre-commit'], sha(PRE_COMMIT));
});

test('manifest install: unchanged, reviewed, scaffold, and a deleted file is missing', () => {
  const rep = report(manifestFixture());
  assert.strictEqual(rep.manifest.schema, 1);
  assert.strictEqual(rep.manifest.skillVersion, 2);
  assert.deepStrictEqual(rep.manifest.modes, ['change']);
  assert.strictEqual(statusOf(rep, 'AGENTS.md', 'gates'), 'unchanged');
  assert.strictEqual(statusOf(rep, 'AGENTS.md', 'policy'), 'reviewed');
  assert.strictEqual(statusOf(rep, '.githooks/pre-commit'), 'unchanged');
  assert.strictEqual(statusOf(rep, 'docs/harness-log.md'), 'scaffold');
  assert.strictEqual(statusOf(rep, 'scripts/gone.sh'), 'missing');
  assert.deepStrictEqual(rep.markers.map(m => [m.block, m.ok]), [['gates', true], ['policy', true]]);
  // the fixture names one template of the real skill, so every other core template is not installed
  assert.deepStrictEqual(rep.hazards.map(h => h.id), ['template-not-installed']);
});

test('editing a generated file marks it edited; editing the gates block marks only gates', () => {
  const repo = manifestFixture();
  write(repo, '.githooks/pre-commit', `${PRE_COMMIT}# local tweak\n`);
  let rep = report(repo);
  assert.strictEqual(statusOf(rep, '.githooks/pre-commit'), 'edited');
  assert.strictEqual(statusOf(rep, 'AGENTS.md', 'gates'), 'unchanged');
  write(repo, 'AGENTS.md', AGENTS_MD.replace('Gate rule two', 'Gate rule TWO'));
  rep = report(repo);
  assert.strictEqual(statusOf(rep, 'AGENTS.md', 'gates'), 'edited');
  assert.strictEqual(statusOf(rep, 'AGENTS.md', 'policy'), 'reviewed');
});

test('editing outside the block leaves the block unchanged', () => {
  const repo = manifestFixture();
  write(repo, 'AGENTS.md', `Intro line\n${AGENTS_MD}\nTrailing\n`);
  assert.strictEqual(statusOf(report(repo), 'AGENTS.md', 'gates'), 'unchanged');
});

test('a removed block is missing', () => {
  const repo = manifestFixture();
  write(repo, 'AGENTS.md', '# Agents\n');
  assert.strictEqual(statusOf(report(repo), 'AGENTS.md', 'gates'), 'missing');
});

test('CRLF copies of unchanged files stay unchanged', () => {
  const repo = manifestFixture();
  for (const rel of ['AGENTS.md', '.githooks/pre-commit']) {
    const file = path.join(repo, ...rel.split('/'));
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/\n/g, '\r\n'));
  }
  const rep = report(repo);
  assert.strictEqual(statusOf(rep, 'AGENTS.md', 'gates'), 'unchanged');
  assert.strictEqual(statusOf(rep, '.githooks/pre-commit'), 'unchanged');
});

test('invalid JSON and unknown schema give manifest-invalid with no entries', () => {
  for (const body of ['{ not json', JSON.stringify({ schema: 2, entries: [{ path: 'a', kind: 'scaffold' }] })]) {
    const repo = mk({ '.agents/harness-manifest.json': body, '.claude/registry.md': 'x' });
    const rep = report(repo);
    assert.ok(ids(rep).includes('manifest-invalid'));
    assert.strictEqual(rep.manifest, null);
    assert.deepStrictEqual(rep.entries, []);
  }
});

test('manifest-invalid reports a position or fixed text, never input characters', () => {
  const secret = 'SECRETWORD9876';
  const bodies = [
    `{ "schema": 1, "token": ${secret} }`,
    JSON.stringify({ schema: secret, entries: [] }),
    JSON.stringify({ schema: 1, entries: secret }),
  ];
  for (const body of bodies) {
    const repo = mk({ '.agents/harness-manifest.json': body });
    for (const r of [run(repo), run(repo, ['--text'])]) {
      assert.strictEqual(r.status, 0, r.stderr);
      assert.ok(!r.stdout.includes(secret), `input text leaked: ${r.stdout}`);
    }
    assert.ok(ids(report(repo)).includes('manifest-invalid'));
  }
  const pos = report(mk({ '.agents/harness-manifest.json': '{ "schema": 1,, }' })).hazards.find(h => h.id === 'manifest-invalid');
  assert.ok(/^invalid JSON( at position \d+)?$/.test(pos.detail), pos.detail);
});

test('manifest paths that escape the repo are reported missing, not read', () => {
  const repo = mk({
    '.agents/harness-manifest.json': JSON.stringify({ schema: 1, entries: [{ path: '../outside.txt', kind: 'generated', sha256: 'x' }] }),
  });
  assert.strictEqual(statusOf(report(repo), '../outside.txt'), 'missing');
});

test('marker-unbalanced for a begin without an end, an orphan end, and nesting', () => {
  const rep1 = report(mk({ 'AGENTS.md': '<!-- harness:begin gates -->\ntext\n' }));
  assert.ok(ids(rep1).includes('marker-unbalanced'));
  assert.deepStrictEqual(rep1.markers.map(m => [m.block, m.ok]), [['gates', false]]);
  const rep2 = report(mk({ 'CLAUDE.md': 'text\n<!-- harness:end gates -->\n' }));
  assert.ok(ids(rep2).includes('marker-unbalanced'));
  const rep3 = report(mk({ 'AGENTS.md': '<!-- harness:begin a -->\n<!-- harness:begin b -->\n<!-- harness:end b -->\n<!-- harness:end a -->\n' }));
  assert.ok(ids(rep3).includes('marker-unbalanced'));
  assert.ok(rep3.markers.every(m => m.ok === false));
  // the run's blocks live in the task runner's process.md from v9: its markers balance there too
  const rep4 = report(mk({ '.agents/skills/task-runner/process.md': '<!-- harness:begin tiers -->\ntext\n' }));
  assert.ok(ids(rep4).includes('marker-unbalanced'));
  assert.deepStrictEqual(rep4.markers.map(m => [m.block, m.ok]), [['tiers', false]]);
});

// ── CLI behaviour ────────────────────────────────────────────────────────────

console.log('\nharness-status: cli');

/** Fixture whose run reaches the git hooks lookup: registry present, core.hooksPath set. */
function readOnlyFixture() {
  const repo = legacyChange();
  write(repo, 'AGENTS.md', AGENTS_MD);
  write(repo, '.claude/registry.md', '# Registry\n<!-- harness:active -->\n<!-- /harness:active -->\n');
  git(repo, ['config', 'core.hooksPath', '.githooks']);
  return repo;
}

test('a run never writes anything (git status and file tree identical)', () => {
  const repo = readOnlyFixture();
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'fixture']);
  const statusBefore = git(repo, ['status', '--porcelain']);
  const before = snapshot(repo);
  assert.strictEqual(run(repo).status, 0);
  assert.strictEqual(run(repo, ['--text']).status, 0);
  assert.strictEqual(run(repo, ['--hash', 'AGENTS.md', 'AGENTS.md#gates']).status, 0);
  const after = snapshot(repo);
  assert.strictEqual(after, before);
  assert.strictEqual(git(repo, ['status', '--porcelain']), statusBefore);
  assert.strictEqual(statusBefore, '');
});

test('read-only snapshot catches a git write in the hooks lookup (in-suite mutant)', () => {
  const mutantScript = mutantOf(
    'function hooksDir() {',
    "function hooksDir() { spawnSync('git', ['-C', REPO, 'config', 'harness.mutant', '1']);"
  );
  const repo = readOnlyFixture();
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'fixture']);
  git(repo, ['status', '--porcelain']);
  const before = snapshot(repo);
  assert.strictEqual(run(repo, [], mutantScript).status, 0);
  assert.notStrictEqual(snapshot(repo), before, 'the snapshot did not notice a write to .git/config');
});

test('--text mentions the verdict, evidence, every hazard id, and is ASCII', () => {
  const repo = legacyChange();
  const rep = report(repo);
  const r = run(repo, ['--text']);
  assert.strictEqual(r.status, 0);
  assert.ok(/lineage: change/.test(r.stdout));
  assert.ok(r.stdout.includes('.claude/skills/change-workflow/SKILL.md'));
  for (const id of new Set(ids(rep))) assert.ok(r.stdout.includes(id), `text lacks ${id}`);
  assert.ok([...r.stdout].every(c => c.charCodeAt(0) < 128), 'non-ASCII in text output');
  const m = run(manifestFixture(), ['--text']).stdout;
  assert.ok(/Path\[#block\] \| Kind \| Status/.test(m));
  assert.ok(m.includes('AGENTS.md#gates | generated | unchanged'));
  assert.ok(run(mk({}), ['--text']).stdout.includes('no manifest'));
});

test('usage errors exit 2', () => {
  const repo = mk({ 'a.txt': 'x\n' });
  const bad = [
    spawnSync(process.execPath, [SCRIPT], { encoding: 'utf8', env: ENV }),
    run(path.join(repo, 'does-not-exist')),
    run(path.join(repo, 'a.txt')),
    run(repo, ['--bogus']),
    run(repo, ['--hash']),
    run(repo, ['--hash', 'a.txt', '--text']),
    spawnSync(process.execPath, [SCRIPT, repo, 'second'], { encoding: 'utf8', env: ENV }),
  ];
  for (const r of bad) {
    assert.strictEqual(r.status, 2, `expected exit 2, got ${r.status}: ${r.stdout}`);
    assert.ok(r.stderr.length > 0);
  }
});

test('--hash and --text cannot be combined, in either order, and nothing is hashed', () => {
  const repo = mk({ 'a.txt': 'x\n' });
  for (const args of [['--hash', 'a.txt', '--text'], ['--text', '--hash', 'a.txt'], ['--hash', '--text']]) {
    const r = run(repo, args);
    assert.strictEqual(r.status, 2, args.join(' '));
    assert.ok(/cannot be combined/.test(r.stderr), `stderr for ${args.join(' ')}: ${r.stderr}`);
    assert.strictEqual(r.stdout, '', `stdout for ${args.join(' ')}: ${r.stdout}`);
  }
});

test('--hash on a missing path or block exits 2 but still prints the others', () => {
  const repo = manifestFixture();
  for (const spec of ['nope.md', 'AGENTS.md#nope', '../x']) {
    const r = run(repo, ['--hash', spec]);
    assert.strictEqual(r.status, 2, spec);
  }
  const r = run(repo, ['--hash', 'AGENTS.md', 'nope.md']);
  assert.strictEqual(r.status, 2);
  assert.ok(/^[0-9a-f]{64} {2}AGENTS\.md\n/.test(r.stdout));
});

test('node_modules, dist and .worktrees are not descended into', () => {
  const repo = mk({
    'docs/ok.md': 'x\n',
    'docs/node_modules/p/big.state.md': 'x'.repeat(9000),
    'docs/dist/big.state.md': 'x'.repeat(9000),
    '.claude/.worktrees/w/big.state.md': 'x'.repeat(9000),
  });
  assert.ok(!ids(report(repo)).includes('state-file-over-budget'));
});

// ── verification-round gaps ──────────────────────────────────────────────────

console.log('\nharness-status: verification round');

function reportEnv(repo, extra, script = SCRIPT) {
  const r = spawnSync(process.execPath, [script, repo], { encoding: 'utf8', env: { ...ENV, ...extra } });
  assert.strictEqual(r.status, 0, `exit ${r.status}: ${r.stderr}`);
  return JSON.parse(r.stdout);
}

function agentFlagged(body) {
  const repo = mk({ '.claude/agents/a.md': `---\nname: a\ntools: Read, Grep, Bash\n---\n${body}\n` });
  return ids(report(repo)).includes('readonly-agent-has-write-tools');
}

test('1. read-only claims: a negation is not a claim, a claim next to a negation still is', () => {
  for (const neg of [
    'You hold Bash, so you are not read-only.',
    "This agent isn't read-only.",
    'It is never read-only.',
    'No longer read-only since the tools changed.',
    'It is not a read-only agent.',
  ]) assert.ok(!agentFlagged(neg), `flagged a negation: ${neg}`);
  for (const claim of ['Read-only reviewer.', 'You are read-only. Report only.', 'You are not read-only here.\nElsewhere: a read-only pass.']) {
    assert.ok(agentFlagged(claim), `missed a claim: ${claim}`);
  }
});

test('1. the claim rule is exported for the agent-docs lint', () => {
  const { READONLY_CLAIM } = require(SCRIPT);
  assert.ok(READONLY_CLAIM instanceof RegExp);
  assert.ok(READONLY_CLAIM.test('Read-only auditor') && !READONLY_CLAIM.test('you are not read-only'));
});

test('1. mutant: the old anywhere-match flags the negation', () => {
  const m = mutantOf('!READONLY_CLAIM.test(t)', '!/read-only/i.test(t)');
  const repo = mk({ '.claude/agents/a.md': '---\nname: a\ntools: Bash\n---\nYou are not read-only.\n' });
  assert.ok(!ids(report(repo)).includes('readonly-agent-has-write-tools'));
  assert.ok(ids(report(repo, m)).includes('readonly-agent-has-write-tools'));
});

const V2_CORE = {
  '.claude/registry.md': '# Registry\n<!-- harness:active -->\n<!-- /harness:active -->\n',
  '.claude/skills/task-runner/SKILL.md': '# task-runner\n',
  '.claude/agents/plan-conformance-auditor.md': '---\nname: p\ntools: Read\n---\nx\n',
  '.claude/agents/claim-auditor.md': '---\nname: c\ntools: Read\n---\nx\n',
  'docs/harness/log.md': '# Log\n\nMissed by harness: none\n',
};

function v2(modes, extra = {}) {
  const manifest = { schema: 1, skill: 'harness-bootstrap', skillVersion: 2, generated: '2026-10-19', modes, targets: ['claude'], entries: [] };
  return mk({ ...V2_CORE, ...extra, '.agents/harness-manifest.json': JSON.stringify(manifest) });
}

test('2. lineage on a v2 install comes from manifest.modes; v2 core files are plan evidence only without a manifest', () => {
  const change = report(v2(['change'], { '.claude/skills/change-workflow/SKILL.md': '# cw\n' }));
  assert.strictEqual(change.lineage.verdict, 'change');
  assert.deepStrictEqual(change.lineage.plan, []);
  assert.strictEqual(report(v2(['plan'])).lineage.verdict, 'plan');
  assert.strictEqual(report(v2(['plan', 'change'])).lineage.verdict, 'both');
  assert.strictEqual(report(v2(['change'])).lineage.verdict, 'change');
  // the same files with no manifest are a v1 plan install
  const v1 = mk({ ...V2_CORE });
  assert.strictEqual(report(v1).lineage.verdict, 'plan');
  assert.ok(report(v1).lineage.plan.length >= 4);
});

test('3. lock-missing: a lineage or a manifest without a registry; not otherwise', () => {
  const lineage = mk({ '.claude/skills/change-workflow/SKILL.md': '# cw\n' });
  const rep = report(lineage);
  assert.ok(ids(rep).includes('lock-missing'), ids(rep).join());
  assert.ok(/no registry, no guard/.test(rep.hazards.find(h => h.id === 'lock-missing').detail));
  const man = mk({ '.agents/harness-manifest.json': JSON.stringify({ schema: 1, modes: ['change'], entries: [] }) });
  assert.ok(ids(report(man)).includes('lock-missing'));
  assert.ok(!ids(report(mk({}))).includes('lock-missing'));
  assert.ok(!ids(report(mk({ '.claude/registry.md': REGISTRY }))).includes('lock-missing'));
});

test('3. mutant: lock-missing keyed on the wrong condition is noticed', () => {
  const m = mutantOf("haz('lock-missing'", "haz('lock-missing-x'");
  const repo = mk({ '.claude/skills/change-workflow/SKILL.md': '# cw\n' });
  assert.ok(ids(report(repo)).includes('lock-missing') && !ids(report(repo, m)).includes('lock-missing'));
});

test('3. lock-missing names an installed guard: with no registry it passes every commit', () => {
  const cw = { '.claude/skills/change-workflow/SKILL.md': '# cw\n' };
  const detail = (files) => report(mk({ ...cw, ...files })).hazards.find(h => h.id === 'lock-missing').detail;
  for (const files of [
    { '.git/hooks/pre-commit': 'REGISTRY=".claude/registry.md"\n' },
    { '.git/hooks/pre-commit': '#!/bin/sh\nexec sh .githooks/harness-guard.sh "$@"\n' },
    { '.husky/pre-commit': 'sh .githooks/harness-guard.sh\n' },
    { 'lefthook.yml': 'pre-commit:\n  commands:\n    guard:\n      run: sh .githooks/harness-guard.sh\n' },
  ]) assert.match(detail(files), /the guard is installed, but with no registry \(\.claude\/registry\.md\) it passes every commit/, JSON.stringify(files));
  // a pre-commit hook that is not the guard (a linter) is no guard
  assert.match(detail({ '.git/hooks/pre-commit': '#!/bin/sh\nnpx lint-staged\n' }), /no registry, no guard/);
});

test('3. mutant: lock-missing that takes any pre-commit hook for the guard is noticed', () => {
  const m = mutantOf("haz('lock-missing', guardHooks().guard", "haz('lock-missing', guardHooks().installed");
  const repo = mk({ '.claude/skills/change-workflow/SKILL.md': '# cw\n', '.git/hooks/pre-commit': '#!/bin/sh\nnpx lint-staged\n' });
  const detail = (script) => report(repo, script).hazards.find(h => h.id === 'lock-missing').detail;
  assert.match(detail(SCRIPT), /no registry, no guard/);
  assert.doesNotMatch(detail(m), /no registry, no guard/);
});

test('4. merge-unguarded: a pre-commit guard without a pre-merge-commit guard', () => {
  const repo = mk({ '.claude/registry.md': REGISTRY, '.git/hooks/pre-commit': '#!/bin/sh\nexit 0\n' });
  const rep = report(repo);
  assert.ok(ids(rep).includes('merge-unguarded') && !ids(rep).includes('guard-missing'));
  assert.ok(/pre-merge-commit/.test(rep.hazards.find(h => h.id === 'merge-unguarded').detail));
  write(repo, '.git/hooks/pre-merge-commit', '#!/bin/sh\nexit 0\n');
  assert.ok(ids(report(repo)).includes('merge-unguarded'), 'a hook that does not run the guard');
  write(repo, '.git/hooks/pre-merge-commit', '#!/bin/sh\nexec "$(dirname "$0")/pre-commit"\n');
  assert.ok(!ids(report(repo)).includes('merge-unguarded'));
  // no guard at all: guard-missing, not merge-unguarded
  const none = ids(report(mk({ '.claude/registry.md': REGISTRY })));
  assert.ok(none.includes('guard-missing') && !none.includes('merge-unguarded'));
});

test('4. merge-unguarded: husky and lefthook', () => {
  const husky = mk({ '.claude/registry.md': REGISTRY, '.husky/pre-commit': 'sh .githooks/harness-guard.sh\n' });
  assert.ok(ids(report(husky)).includes('merge-unguarded'));
  write(husky, '.husky/pre-merge-commit', 'sh .githooks/harness-guard.sh\n');
  assert.ok(!ids(report(husky)).includes('merge-unguarded'));
  const guardOnly = 'pre-commit:\n  commands:\n    guard:\n      run: sh .githooks/harness-guard.sh\n';
  const lh = mk({ '.claude/registry.md': REGISTRY, 'lefthook.yml': guardOnly });
  assert.ok(ids(report(lh)).includes('merge-unguarded'));
  write(lh, 'lefthook.yml', `${guardOnly}pre-merge-commit:\n  commands:\n    guard:\n      run: sh .githooks/harness-guard.sh\n`);
  assert.ok(!ids(report(lh)).includes('merge-unguarded'));
  write(lh, 'lefthook.yml', `${guardOnly}pre-merge-commit:\n  commands:\n    lint:\n      run: npm run lint\n`);
  assert.ok(ids(report(lh)).includes('merge-unguarded'));
});

test('4. ref-unguarded: a hooks-dir guard with no reference-transaction hook that runs it', () => {
  const run = '#!/bin/sh\nsh .githooks/harness-guard.sh "$@"\n';
  const repo = mk({ '.claude/registry.md': REGISTRY, '.githooks/harness-guard.sh': '#!/bin/sh\nexit 0\n', '.githooks/pre-commit': run, '.githooks/pre-merge-commit': run });
  git(repo, ['config', 'core.hooksPath', '.githooks']);
  const rep = report(repo);
  assert.ok(ids(rep).includes('ref-unguarded') && !ids(rep).includes('merge-unguarded'), ids(rep).join());
  assert.ok(/reference-transaction/.test(rep.hazards.find(h => h.id === 'ref-unguarded').detail));
  write(repo, '.githooks/reference-transaction', '#!/bin/sh\nexit 0\n');
  assert.ok(ids(report(repo)).includes('ref-unguarded'), 'a hook that does not run the guard');
  write(repo, '.githooks/reference-transaction', run);
  assert.ok(!ids(report(repo)).includes('ref-unguarded'));
  // merge-unguarded fires alone for the same install
  fs.rmSync(path.join(repo, '.githooks', 'pre-merge-commit'));
  fs.rmSync(path.join(repo, '.githooks', 'reference-transaction'));
  const both = ids(report(repo));
  assert.ok(both.includes('merge-unguarded') && !both.includes('ref-unguarded'), both.join());
});

test('4. ref-unguarded: husky needs its .husky/_ stub too; lefthook needs the section', () => {
  const call = 'sh .githooks/harness-guard.sh "$@" || exit 1\n';
  const husky = mk({ '.claude/registry.md': REGISTRY, '.husky/pre-commit': call, '.husky/pre-merge-commit': call, '.husky/reference-transaction': call });
  assert.ok(ids(report(husky)).includes('ref-unguarded'), 'no .husky/_/reference-transaction stub');
  write(husky, '.husky/_/reference-transaction', '#!/usr/bin/env sh\n. "$(dirname "$0")/h"\n');
  assert.ok(!ids(report(husky)).includes('ref-unguarded'));
  write(husky, '.husky/reference-transaction', 'echo hi\n');
  assert.ok(ids(report(husky)).includes('ref-unguarded'), 'a husky hook that does not run the guard');
  // a husky install missing pre-merge-commit: merge-unguarded alone
  const half = mk({ '.claude/registry.md': REGISTRY, '.husky/pre-commit': call });
  assert.ok(ids(report(half)).includes('merge-unguarded') && !ids(report(half)).includes('ref-unguarded'));
  const section = name => `${name}:\n  commands:\n    guard:\n      run: sh .githooks/harness-guard.sh\n`;
  const lh = mk({ '.claude/registry.md': REGISTRY, 'lefthook.yml': `${section('pre-commit')}${section('pre-merge-commit')}` });
  assert.ok(ids(report(lh)).includes('ref-unguarded'));
  write(lh, 'lefthook.yml', `${section('pre-commit')}${section('pre-merge-commit')}${section('reference-transaction')}`);
  assert.ok(!ids(report(lh)).includes('ref-unguarded'));
});

const HOOKS_PATH_HAZARDS = ['hooks-path-relative', 'hooks-path-missing'];
const hooksPathIds = rep => ids(rep).filter(id => HOOKS_PATH_HAZARDS.includes(id));

test('4. hooks-path-relative: a complete .githooks install with a relative core.hooksPath; not with the absolute one, nor beside ref-unguarded', () => {
  const run = '#!/bin/sh\nsh .githooks/harness-guard.sh "$@"\n';
  const repo = mk({ '.claude/registry.md': REGISTRY, '.githooks/harness-guard.sh': '#!/bin/sh\nexit 0\n', '.githooks/pre-commit': run, '.githooks/pre-merge-commit': run, '.githooks/reference-transaction': run });
  git(repo, ['config', 'core.hooksPath', '.githooks']);
  const rep = report(repo);
  assert.deepStrictEqual(hooksPathIds(rep), ['hooks-path-relative'], ids(rep).join());
  assert.strictEqual(rep.hazards.find(h => h.id === 'hooks-path-relative').detail,
    'core.hooksPath is relative (.githooks); git run from inside .git, or with --git-dir or GIT_DIR from another directory, finds no hook, so a mainline move skips the guard: set it to "$(cd "$(git rev-parse --git-common-dir)/.." && pwd -P)/.githooks"');
  git(repo, ['config', 'core.hooksPath', path.join(repo, '.githooks')]);
  assert.deepStrictEqual(hooksPathIds(report(repo)), [], 'the absolute path');
  git(repo, ['config', 'core.hooksPath', '.githooks']);
  fs.rmSync(path.join(repo, '.githooks', 'reference-transaction'));
  const beside = ids(report(repo));
  assert.ok(beside.includes('ref-unguarded') && !beside.includes('hooks-path-relative'), beside.join());
});

test('4. hooks-path-missing: a husky install whose core.hooksPath names no directory; not once it exists, nor beside ref-unguarded, nor unset', () => {
  const call = 'sh .githooks/harness-guard.sh "$@" || exit 1\n';
  const husky = mk({ '.claude/registry.md': REGISTRY, '.husky/pre-commit': call, '.husky/pre-merge-commit': call, '.husky/reference-transaction': call, '.husky/_/reference-transaction': '#!/usr/bin/env sh\n. "$(dirname "$0")/h"\n' });
  git(husky, ['config', 'core.hooksPath', '/nonexistent/x']);
  const rep = report(husky);
  assert.deepStrictEqual(hooksPathIds(rep), ['hooks-path-missing'], ids(rep).join());
  assert.strictEqual(rep.hazards.find(h => h.id === 'hooks-path-missing').detail,
    'core.hooksPath names a directory that does not exist (/nonexistent/x); git runs no hook at all, so nothing is guarded. A moved clone needs the install step again');
  git(husky, ['config', 'core.hooksPath', path.join(husky, '.husky', '_')]);
  assert.deepStrictEqual(hooksPathIds(report(husky)), [], 'the directory exists');
  git(husky, ['config', 'core.hooksPath', '/nonexistent/x']);
  fs.rmSync(path.join(husky, '.husky', '_', 'reference-transaction'));
  const beside = ids(report(husky));
  assert.ok(beside.includes('ref-unguarded') && !beside.includes('hooks-path-missing'), beside.join());
  // unset: git uses $GIT_DIR/hooks, which it always finds (a complete lefthook install)
  const section = name => `${name}:\n  commands:\n    guard:\n      run: sh .githooks/harness-guard.sh\n`;
  const lh = mk({ '.claude/registry.md': REGISTRY, 'lefthook.yml': `${section('pre-commit')}${section('pre-merge-commit')}${section('reference-transaction')}` });
  assert.deepStrictEqual(ids(report(lh)).filter(id => id.includes('unguarded') || HOOKS_PATH_HAZARDS.includes(id)), []);
});

test('5. hook-undocumented-var: every line, and the detail says the hook receives nothing', () => {
  const settings = [
    '{', '  "hooks": { "PostToolUse": [', '    { "matcher": "Edit", "hooks": [',
    '      { "type": "command", "command": "prettier --write $CLAUDE_FILE_PATHS" },',
    '      { "type": "command", "command": "echo ok" },',
    '      { "type": "command", "command": "eslint ${CLAUDE_FILE_PATHS}" }',
    '    ] } ] } }', '',
  ].join('\n');
  const rep = report(mk({ '.claude/settings.json': settings }));
  const found = rep.hazards.filter(h => h.id === 'hook-undocumented-var');
  assert.deepStrictEqual(found.map(h => h.line), [4, 6]);
  for (const h of found) assert.ok(/receives nothing/.test(h.detail) && /not set/.test(h.detail), h.detail);
});

test('6. the Codex size limit is read from CODEX_HOME or ~/.codex config.toml', () => {
  const agents = 'a'.repeat(40000);
  const home = tmp('harness-status-codexhome-');
  const repo = mk({ 'AGENTS.md': agents });
  const hz = r => r.hazards.find(h => h.id === 'agents-md-codex-truncation');
  const none = reportEnv(repo, { HOME: home, USERPROFILE: home });
  assert.ok(/32768/.test(hz(none).detail), 'default limit');
  write(home, '.codex/config.toml', 'model = "x"\nproject_doc_max_bytes = 65536\n');
  const raised = reportEnv(repo, { HOME: home, USERPROFILE: home });
  assert.strictEqual(hz(raised), undefined);
  assert.strictEqual(raised.sizes.codexLimit.bytes, 65536);
  assert.ok(raised.sizes.codexLimit.source.includes('config.toml'));
  // a smaller limit flags a smaller file and names the source; CODEX_HOME wins over ~/.codex
  const other = tmp('harness-status-codexenv-');
  write(other, 'config.toml', 'project_doc_max_bytes = 20000\n');
  const small = mk({ 'AGENTS.md': 'a'.repeat(25000) });
  const got = hz(reportEnv(small, { HOME: home, USERPROFILE: home, CODEX_HOME: other }));
  assert.ok(got, 'limit from CODEX_HOME not used');
  assert.ok(/20000/.test(got.detail) && got.detail.includes(path.join(other, 'config.toml')), got.detail);
});

test('6. mutant: the hard-coded limit would flag a raised-limit install', () => {
  const m = mutantOf('> sizes.codexLimit.bytes', '> 32768');
  const home = tmp('harness-status-codexhome-');
  write(home, '.codex/config.toml', 'project_doc_max_bytes = 65536\n');
  const repo = mk({ 'AGENTS.md': 'a'.repeat(40000) });
  assert.ok(!ids(reportEnv(repo, { HOME: home })).includes('agents-md-codex-truncation'));
  assert.ok(ids(reportEnv(repo, { HOME: home }, m)).includes('agents-md-codex-truncation'));
});

test('7. ids: marker blocks ignored, D<digits> in its own bucket, .claude/plans walked', () => {
  const repo = mk({
    'AGENTS.md': '# A\n<!-- harness:begin rules -->\nkeep line: DEC-1 D-9 Q-9 D99\n<!-- harness:end rules -->\nDEC-2\n',
    'docs/d.md': 'D12 D345 D12 D1 D12345 d77 and D-3\n',
    '.claude/plans/p.md': 'DEC-5 Q-4 D200\n',
    '.claude/notes/deep.md': 'DEC-77\n',
  });
  assert.deepStrictEqual(report(repo).ids, { DEC: 2, D: 1, Q: 1, Dnum: 3 });
  // an unbalanced begin does not hide the rest of the file
  const open = mk({ 'AGENTS.md': '<!-- harness:begin rules -->\nDEC-1 DEC-2\n' });
  assert.strictEqual(report(open).ids.DEC, 2);
  const txt = run(repo, ['--text']).stdout;
  assert.ok(/Dnum 3/.test(txt), txt);
});

test('8. --text prints the markers section, balanced and unbalanced', () => {
  const ok = run(mk({ 'AGENTS.md': AGENTS_MD }), ['--text']).stdout;
  assert.ok(/markers:/.test(ok) && /AGENTS\.md: .*gates.*policy/.test(ok), ok);
  const bad = run(mk({ 'AGENTS.md': '<!-- harness:begin gates -->\ntext\n' }), ['--text']).stdout;
  assert.ok(/markers:/.test(bad) && /unbalanced/i.test(bad) && /gates/.test(bad), bad);
  assert.ok(/markers: none/.test(run(mk({}), ['--text']).stdout));
});

test('9. held registry rows are counted in both outputs', () => {
  const reg = [
    '# Registry', '', '| Held | Unit |', '|---|---|', '| 3 | outside the markers |', '',
    '<!-- harness:active -->', '| Held | Unit |', '|---|---|', '| 0 | idle |', '| 1 | busy |', '| - | none |', '<!-- /harness:active -->', '',
  ].join('\n');
  const repo = mk({ '.claude/registry.md': reg });
  assert.strictEqual(report(repo).registry.held, 1);
  assert.ok(run(repo, ['--text']).stdout.includes('registry: 1 held row(s)'));
  write(repo, '.claude/registry.md', reg.replace('| 1 | busy |', '| 2 | busy |\n| 1 | other |'));
  assert.strictEqual(report(repo).registry.held, 2);
  write(repo, '.claude/registry.md', REGISTRY);
  assert.strictEqual(report(repo).registry.held, 0);
  assert.strictEqual(report(mk({})).registry, null);
  assert.ok(/registry: absent/.test(run(mk({}), ['--text']).stdout));
});

test('10. a skill reached through a symlink is listed once, noting the link', () => {
  const repo = mk({ '.agents/skills/task-runner/SKILL.md': '# task-runner\n' });
  fs.mkdirSync(path.join(repo, '.claude', 'skills'), { recursive: true });
  fs.symlinkSync(path.join(repo, '.agents', 'skills', 'task-runner'), path.join(repo, '.claude', 'skills', 'task-runner'), 'dir');
  const rows = report(repo).entries.filter(e => /task-runner\/SKILL\.md$/.test(e.path));
  assert.strictEqual(rows.length, 1, JSON.stringify(rows));
  assert.strictEqual(rows[0].path, '.agents/skills/task-runner/SKILL.md');
  assert.ok(/symlink/.test(rows[0].detail) && rows[0].detail.includes('.claude/skills/task-runner/SKILL.md'), rows[0].detail);
  // two real copies are two entries
  const copies = mk({ '.agents/skills/task-runner/SKILL.md': 'a\n', '.claude/skills/task-runner/SKILL.md': 'b\n' });
  assert.strictEqual(report(copies).entries.filter(e => /task-runner\/SKILL\.md$/.test(e.path)).length, 2);
});

test('11. policy-no-status cites the never-auto heading, else the first match', () => {
  const withHeading = mk({ 'CLAUDE.md': '# P\n\nWe have a never-auto list somewhere.\n\n## Never-auto categories\n\n- money\n' });
  assert.strictEqual(report(withHeading).hazards.find(h => h.id === 'policy-no-status').line, 5);
  const noHeading = mk({ 'CLAUDE.md': '# P\n\nBody\n\nAnything on the never-auto list.\nNever-auto again.\n' });
  assert.strictEqual(report(noHeading).hazards.find(h => h.id === 'policy-no-status').line, 5);
});

test('12. lineage-neutral harness files are legacy entries and do not change the lineage', () => {
  const files = [
    'scripts/codex-run.mjs', 'scripts/lib/codex-run-core.mjs', 'scripts/check-agent-docs.mjs', 'scripts/run-gates.sh',
    '.claude/hooks/context-budget.mjs', '.claude/hooks/command-guard.mjs', 'docs/plans/decision-log.md',
    'docs/harness/follow-ups.md', 'docs/follow-ups.md', 'docs/guides/agent-workflow.md',
  ];
  const repo = mk(Object.fromEntries(files.map(f => [f, 'x\n'])));
  const rep = report(repo);
  for (const f of files) {
    const row = rep.entries.find(e => e.path === f);
    assert.ok(row, `no entry for ${f}`);
    assert.strictEqual(row.kind, 'unknown');
    assert.strictEqual(row.status, 'legacy');
  }
  // codex-run.mjs alone is a change fingerprint (existing rule); the others are neutral
  const neutral = files.filter(f => f !== 'scripts/codex-run.mjs');
  const rep2 = report(mk(Object.fromEntries(neutral.map(f => [f, 'x\n']))));
  assert.strictEqual(rep2.lineage.verdict, 'none');
  assert.strictEqual(rep2.entries.length, neutral.length);
  // with a manifest they are not invented as entries
  const man = mk({ 'scripts/run-gates.sh': 'x\n', '.agents/harness-manifest.json': JSON.stringify({ schema: 1, modes: ['change'], entries: [] }) });
  assert.deepStrictEqual(report(man).entries, []);
});

test('12b. v5\'s project files are lineage-neutral legacy entries too', () => {
  const files = [
    'scripts/unit-step.mjs', 'scripts/retro.mjs', 'scripts/harness-due.mjs', 'scripts/run-counted.mjs', 'scripts/unit-stack.sh',
    'scripts/intake.mjs', 'scripts/harness-host.mjs', 'scripts/claude-run.mjs', '.agents/harness-models.json',
    '.claude/hooks/edit-guard.mjs', '.claude/hooks/leftover-processes.mjs',
  ];
  const rep = report(mk(Object.fromEntries(files.map(f => [f, 'x\n']))));
  assert.strictEqual(rep.lineage.verdict, 'none');
  for (const f of files) {
    const row = rep.entries.find(e => e.path === f);
    assert.ok(row, `no entry for ${f}`);
    assert.strictEqual(row.status, 'legacy');
  }
});

test("12c. v8's session-resume hook is a lineage-neutral legacy entry, known as the context-budget hook is", () => {
  const hooks = ['.claude/hooks/session-resume.mjs', '.claude/hooks/context-budget.mjs'];
  const rep = report(mk(Object.fromEntries(hooks.map(f => [f, 'x\n']))));
  assert.strictEqual(rep.lineage.verdict, 'none');
  const [resume, budget] = hooks.map(f => rep.entries.find(e => e.path === f));
  assert.ok(resume, `no entry for ${hooks[0]}`);
  assert.deepStrictEqual({ ...resume, path: budget.path }, budget);
  assert.strictEqual(resume.status, 'legacy');
  // with a manifest it is not invented as an entry
  const man = mk({ [hooks[0]]: 'x\n', '.agents/harness-manifest.json': JSON.stringify({ schema: 1, modes: ['plan'], entries: [] }) });
  assert.deepStrictEqual(report(man).entries, []);
});

test('13. a gitignored scaffold that is absent reads ignored, not missing', () => {
  const manifest = JSON.stringify({ schema: 1, modes: ['plan'], entries: [{ path: '.claude/registry.md', kind: 'scaffold' }, { path: 'docs/log.md', kind: 'scaffold' }] });
  const repo = mk({ '.agents/harness-manifest.json': manifest, '.gitignore': '.claude/registry.md\n' });
  const rep = report(repo);
  assert.strictEqual(statusOf(rep, '.claude/registry.md'), 'ignored');
  assert.strictEqual(statusOf(rep, 'docs/log.md'), 'missing');
  write(repo, '.claude/registry.md', REGISTRY);
  assert.strictEqual(statusOf(report(repo), '.claude/registry.md'), 'scaffold');
  // not a git repository: nothing is ignored
  const plain = mk({ '.agents/harness-manifest.json': manifest, '.gitignore': '.claude/registry.md\n' }, { initGit: false });
  assert.strictEqual(statusOf(report(plain), '.claude/registry.md'), 'missing');
  // a generated entry is never softened
  const gen = JSON.stringify({ schema: 1, modes: ['plan'], entries: [{ path: 'x.sh', kind: 'generated', sha256: 'a' }] });
  const g = mk({ '.agents/harness-manifest.json': gen, '.gitignore': 'x.sh\n' });
  assert.strictEqual(statusOf(report(g), 'x.sh'), 'missing');
});

// ── guard ID_PATTERN hazard ──────────────────────────────────────────────────

console.log('\nharness-status: guard ID_PATTERN');

const DEFAULT_ID_PATTERN = '[A-Z][A-Z0-9]*(-[A-Z][A-Z0-9]*)*-[0-9]+[A-Za-z]?';
const idRegistry = rows => [
  '# Registry', '<!-- harness:active -->',
  '| # | Task | Branch | Notes |', '|---|---|---|---|',
  ...rows,
  '<!-- /harness:active -->', '',
].join('\n');

/** A repo with a guard that carries <pattern>, a registry, one commit and the given local branches. */
function patternFixture(pattern, rows, branches, guardRel = '.githooks/harness-guard.sh') {
  const repo = mk({
    [guardRel]: `#!/bin/sh\nREGISTRY='.claude/registry.md'\nID_PATTERN='${pattern}'  # [B]\nexit 0\n`,
    '.claude/registry.md': idRegistry(rows),
  });
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'init']);
  for (const b of branches) git(repo, ['branch', b]);
  return repo;
}

const idPatternIds = rep => ids(rep).filter(i => i.startsWith('id-pattern-'));
const DOT_ROW = '| 1 | EP-27.01 | ep-27.01-contract | open |';

test('id-pattern: the default pattern cuts EP-27.01 to EP-27 and the hazard names branch and id', () => {
  const repo = patternFixture(DEFAULT_ID_PATTERN, [DOT_ROW], ['ep-27.01-contract']);
  const rep = report(repo);
  const h = rep.hazards.find(x => x.id === 'id-pattern-truncates');
  assert.ok(h, `no id-pattern-truncates in ${ids(rep)}`);
  assert.strictEqual(h.path, '.githooks/harness-guard.sh');
  assert.ok(h.detail.includes("branch 'ep-27.01-contract'") && h.detail.includes('EP-27.01'), h.detail);
  assert.ok(h.detail.includes("takes 'EP-27' from 'EP-27.01-CONTRACT'"), h.detail);
  assert.ok(h.detail.includes("registry id 'EP-27.01'"), h.detail);
  assert.ok(h.detail.includes('bind ID_PATTERN to the full id shape'), h.detail);
});

test('id-pattern: a pattern that covers the dotted id raises nothing', () => {
  const repo = patternFixture('EP-[0-9]+\\.[0-9]+', [DOT_ROW], ['ep-27.01-contract']);
  assert.deepStrictEqual(idPatternIds(report(repo)), []);
});

test('id-pattern: an empty ID_PATTERN is skipped', () => {
  const repo = patternFixture('', [DOT_ROW], ['ep-27.01-contract']);
  assert.deepStrictEqual(idPatternIds(report(repo)), []);
});

test('id-pattern: ids the default pattern takes whole raise nothing', () => {
  const rows = ['| 1 | T-AB-12 | task/t-ab-12-thing | open |', '| 2 | T-AB-13 | task/t-ab-13-more | open |'];
  const repo = patternFixture(DEFAULT_ID_PATTERN, rows, ['task/t-ab-12-thing', 'task/t-ab-13-more']);
  assert.deepStrictEqual(idPatternIds(report(repo)), []);
});

test('id-pattern: a pattern that does not compile is id-pattern-invalid', () => {
  const repo = patternFixture('EP-[0-9+', [DOT_ROW], ['ep-27.01-contract']);
  const rep = report(repo);
  const h = rep.hazards.find(x => x.id === 'id-pattern-invalid');
  assert.ok(h, `no id-pattern-invalid in ${ids(rep)}`);
  assert.strictEqual(h.path, '.githooks/harness-guard.sh');
  assert.ok(h.detail.includes('EP-[0-9+'), h.detail);
  assert.ok(!ids(rep).includes('id-pattern-truncates'));
});

test('id-pattern: no guard installed means no check', () => {
  const repo = mk({ '.claude/registry.md': idRegistry([DOT_ROW]) });
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', 'init']);
  git(repo, ['branch', 'ep-27.01-contract']);
  assert.deepStrictEqual(idPatternIds(report(repo)), []);
});

test('id-pattern: the registry rows alone can show the hazard, header and separator rows are skipped', () => {
  const repo = patternFixture(DEFAULT_ID_PATTERN, ['| 1 | EP-27.01 | ep-27.01-contract | open |', '| 2 | AB-7 | ab-7-x | open |'], []);
  const h = report(repo).hazards.find(x => x.id === 'id-pattern-truncates');
  assert.ok(h);
  assert.ok(h.detail.includes("registry id 'EP-27.01'") && !h.detail.includes("registry id 'AB-7'"), h.detail);
  assert.ok(!h.detail.includes("registry id '#'") && !h.detail.includes('---'), h.detail);
});

test('id-pattern: the detail lists at most five items', () => {
  const rows = [];
  const branches = [];
  for (let i = 1; i <= 8; i += 1) { rows.push(`| ${i} | EP-${i}.01 | x | open |`); branches.push(`ep-${i}.01-c`); }
  const h = report(patternFixture(DEFAULT_ID_PATTERN, rows, branches)).hazards.find(x => x.id === 'id-pattern-truncates');
  assert.ok(h);
  assert.strictEqual(h.detail.split('ID_PATTERN takes').length - 1, 5, h.detail);
});

test('id-pattern: the guard is found in the hooks dir, then through husky and lefthook', () => {
  const body = `#!/bin/sh\nID_PATTERN='${DEFAULT_ID_PATTERN}'\n`;
  const reg = { '.claude/registry.md': idRegistry([DOT_ROW]) };
  const viaHooks = mk({ ...reg, '.git/hooks/pre-commit': body });
  const viaHusky = mk({ ...reg, '.husky/pre-commit': 'sh tools/harness-guard.sh\n', 'tools/harness-guard.sh': body });
  const viaLefthook = mk({ ...reg, 'lefthook.yml': 'pre-commit:\n  commands:\n    g:\n      run: sh scripts/x/harness-guard.sh\n', 'scripts/x/harness-guard.sh': body });
  const escaping = mk({ ...reg, '.husky/pre-commit': 'sh ../harness-guard.sh\n' });
  for (const repo of [viaHooks, viaHusky, viaLefthook]) {
    git(repo, ['add', '-A']);
    git(repo, ['commit', '-q', '-m', 'init']);
    git(repo, ['branch', 'ep-27.01-contract']);
    assert.ok(ids(report(repo)).includes('id-pattern-truncates'));
  }
  assert.deepStrictEqual(idPatternIds(report(escaping)), []);
});

test('id-pattern: a run reads branches only and writes nothing', () => {
  const repo = patternFixture(DEFAULT_ID_PATTERN, [DOT_ROW], ['ep-27.01-contract']);
  const before = git(repo, ['for-each-ref']) + snapshot(repo);
  report(repo);
  assert.strictEqual(git(repo, ['for-each-ref']) + snapshot(repo), before);
});

test('id-pattern: mutant that drops the character-after-the-match test changes the outcome', () => {
  const m = mutantOf('/[A-Z0-9.]/.test(ch)', 'true');
  const whole = patternFixture(DEFAULT_ID_PATTERN, ['| 1 | T-AB-12 | task/t-ab-12-thing | open |'], ['task/t-ab-12-thing']);
  assert.deepStrictEqual(idPatternIds(report(whole)), []);
  assert.ok(ids(report(whole, m)).includes('id-pattern-truncates'), 'mutant still silent on whole ids');
  const cut = patternFixture(DEFAULT_ID_PATTERN, [DOT_ROW], ['ep-27.01-contract']);
  assert.ok(ids(report(cut)).includes('id-pattern-truncates'));
  const mutantCut = mutantOf('/[A-Z0-9.]/.test(ch)', 'false');
  assert.deepStrictEqual(idPatternIds(report(cut, mutantCut)), []);
});

// ── the registry's parked table ──────────────────────────────────────────────

console.log("\nharness-status: the registry's parked table");

const REGISTRY_HAZARDS = ['registry-no-markers', 'guard-missing', 'guard-snippet-only', 'merge-unguarded', 'lock-missing', 'id-pattern-truncates', 'id-pattern-invalid'];

/** A registry: row 0 and `active` in the active table, then a parked table holding `parked` (gate-design.md › Parking a unit). */
const parkedRegistry = (active, parked) => [
  '# Registry', '<!-- harness:active -->',
  '| # | Unit | Step | Branch | Worktree | Resources | Claimed (UTC) |', '|---|---|---|---|---|---|---|',
  '| 0 | mainline — never claimed | | | main | | |', ...active,
  '<!-- /harness:active -->', '',
  '<!-- harness:parked -->',
  '| Unit | Gate | Parked (UTC) | Branch | Worktree | Cards |', '|---|---|---|---|---|---|', ...parked,
  '<!-- /harness:parked -->', '',
].join('\n');

/** A repo with the guard run by both hooks (core.hooksPath .githooks) and the given registry. */
function guardedRepo(registryText) {
  const run = '#!/bin/sh\nsh .githooks/harness-guard.sh\n';
  const repo = mk({
    '.githooks/harness-guard.sh': `#!/bin/sh\nREGISTRY='.claude/registry.md'\nID_PATTERN='${DEFAULT_ID_PATTERN}'  # [B]\nexit 0\n`,
    '.githooks/pre-commit': run,
    '.githooks/pre-merge-commit': run,
    '.claude/registry.md': registryText,
  });
  git(repo, ['config', 'core.hooksPath', '.githooks']);
  return repo;
}

test("a parked table after the active one trips no registry hazard, and its rows are neither held nor read as registry ids", () => {
  const held = '| 1 | CR-021 | 5 implement | change/cr-021 | ../wt-cr-021 | | 2026-11-06T02:00Z |';
  // EP-27.01 is an id the default ID_PATTERN cuts short; 3 is a number in the first cell
  const parked = [
    '| EP-27.01 | Gate 2 | 2026-11-06T04:10Z | ep-27.01-contract | ../wt-ep-27.01 | Q-1 merge or hold · Q-2 button copy |',
    '| 3 | Gate 1 | 2026-11-06T05:00Z | change/cr-022 | main | Q-1 the copy |',
  ];
  const repo = guardedRepo(parkedRegistry([held], parked));
  const rep = report(repo);
  assert.deepStrictEqual(ids(rep).filter(id => REGISTRY_HAZARDS.includes(id)), []);
  assert.deepStrictEqual(rep.registry, { path: '.claude/registry.md', held: 1, scope: 'active-markers' });
  assert.ok(run(repo, ['--text']).stdout.includes('registry: 1 held row(s)'));
  // the same id in the active table is read, so the check above is not merely off
  const active = guardedRepo(parkedRegistry([held, '| 2 | EP-27.01 | 1 | ep-27.01-contract | main | | |'], []));
  assert.ok(ids(report(active)).includes('id-pattern-truncates'), ids(report(active)).join());
});

// ── due-checks ───────────────────────────────────────────────────────────────

console.log('\nharness-status: due-checks');

const DAY_MS = 86400000;
const daysAgo = n => new Date(Date.now() - n * DAY_MS).toISOString().slice(0, 10);
function isoWeekAgo(n) {
  const d = new Date(Date.now() - n * DAY_MS);
  const thursday = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - ((d.getUTCDay() + 6) % 7) + 3);
  const year = new Date(thursday).getUTCFullYear();
  const jan4 = Date.UTC(year, 0, 4);
  const firstThursday = jan4 - ((new Date(jan4).getUTCDay() + 6) % 7) * DAY_MS + 3 * DAY_MS;
  return `${year}-W${String(1 + Math.round((thursday - firstThursday) / (7 * DAY_MS))).padStart(2, '0')}`;
}
const dueLog = ids => `# Log\n\n| Unit \u00b7 Mode \u00b7 Type \u00b7 Tier | Elapsed (work) | Cost |\n|---|---|---|\n${ids.map(id => `| ${id} \u00b7 plan \u00b7 Code \u00b7 Small | 60m | $1 |`).join('\n')}\n`;
const dueManifest = generated => JSON.stringify({ schema: 1, skill: 'harness-bootstrap', skillVersion: 5, generated, modes: ['plan'], targets: ['claude'], entries: [] });
const hazardsOf = (rep, id) => rep.hazards.filter(h => h.id === id);

test('preflight-missing: the phase under way has no report at either place, only where preflights run', () => {
  const repo = mk({
    '.agents/skills/phase-preflight/SKILL.md': '# phase-preflight\n',
    'docs/harness/log.md': dueLog(['P1-01', 'P1-02', 'CR-3', 'P2-01', 'P2-02', 'CR-4']),
    'docs/preflight/P1.md': '# P1\n',
  });
  const found = hazardsOf(report(repo), 'preflight-missing');
  assert.strictEqual(found.length, 1, JSON.stringify(found));
  assert.strictEqual(found[0].path, 'docs/harness/log.md');
  assert.match(found[0].detail, /^phase P2 is under way \(2 log rows\) and has no preflight report at docs\/harness\/reports\/preflight-P2\.md or docs\/preflight\/P2\.md$/);
  write(repo, 'docs/harness/reports/preflight-p2.md', '# P2\n');
  assert.deepStrictEqual(hazardsOf(report(repo), 'preflight-missing'), []);
  const none = mk({ 'docs/harness/log.md': dueLog(['P1-01']) });
  assert.deepStrictEqual(hazardsOf(report(none), 'preflight-missing'), [], 'no preflight skill and no report: preflights are not run here');
});

test('sweep-, retro- and hygiene-overdue: the newest report by the date in its name, or none once the install is that old', () => {
  const repo = mk({
    '.claude/skills/workstream-sweep/SKILL.md': '# workstream-sweep\n',
    [`docs/sweeps/${daysAgo(20)}.md`]: '# old\n',
    [`docs/sweeps/${daysAgo(8)}.md`]: '# sweep\n',
    'docs/sweeps/notes.md': 'not a report\n',
    'scripts/retro.mjs': '// retro\n',
    [`docs/harness/reports/retro-${isoWeekAgo(21)}.md`]: '# retro\n',
    'scripts/harness-due.mjs': '// due\n',
    '.agents/harness-manifest.json': dueManifest(daysAgo(20)),
  });
  const rep = report(repo);
  const sweep = hazardsOf(rep, 'sweep-overdue');
  assert.strictEqual(sweep.length, 1);
  assert.strictEqual(sweep[0].path, `docs/sweeps/${daysAgo(8)}.md`);
  assert.match(sweep[0].detail, /^the newest sweep report is 8 days old; due every 7 days$/);
  assert.strictEqual(hazardsOf(rep, 'retro-overdue').length, 1);
  assert.match(hazardsOf(rep, 'hygiene-overdue')[0].detail, /^no hygiene report at docs\/harness\/reports\/hygiene-<date>\.md$/);
  write(repo, `docs/harness/reports/sweep-${daysAgo(2)}.md`, '# sweep\n');
  write(repo, `docs/harness/reports/retro-${isoWeekAgo(0)}.md`, '# retro\n');
  write(repo, `docs/harness/reports/hygiene-${daysAgo(1)}.md`, '# hygiene\n');
  const after = ids(report(repo));
  for (const id of ['sweep-overdue', 'retro-overdue', 'hygiene-overdue']) assert.ok(!after.includes(id), `${id} still raised: ${after}`);
  // a fresh install has not had its first week yet; with no manifest it is an older one
  const fresh = mk({ 'scripts/retro.mjs': '// retro\n', 'scripts/harness-due.mjs': '// due\n', '.agents/harness-manifest.json': dueManifest(daysAgo(2)) });
  assert.ok(!ids(report(fresh)).some(id => id.endsWith('-overdue')), ids(report(fresh)).join());
  const older = mk({ 'scripts/retro.mjs': '// retro\n' });
  assert.ok(ids(report(older)).includes('retro-overdue'));
  // the foundation stage holds every cadence and the P3 batch until the flip, as harness-due does
  const p3 = '| # | Area | Severity | Status |\n|---|---|---|---|\n| 1 | a.ts | P3 | open |\n';
  const held = mk({
    'scripts/retro.mjs': '// retro\n',
    'scripts/harness-due.mjs': '// due\n',
    'docs/harness/follow-ups.md': p3,
    '.agents/harness-manifest.json': JSON.stringify({ ...JSON.parse(dueManifest(daysAgo(20))), stage: 'foundation' }),
  });
  assert.ok(!ids(report(held)).some(id => id.endsWith('-overdue') || id === 'p3-queue-aging'), ids(report(held)).join());
});

test('p3-queue-aging: open P3 rows and no hygiene report for as long as a P3 may wait', () => {
  const rows = ['| # | Area | Severity | Status |', '|---|---|---|---|', '| 1 | a.ts | P3 | open |', '| 2 | b.ts | P3 | fixed `abc1234` |', '| 3 | c.ts | P2 | open |'];
  const repo = mk({ 'docs/harness/follow-ups.md': `${rows.join('\n')}\n` });
  const found = hazardsOf(report(repo), 'p3-queue-aging');
  assert.strictEqual(found.length, 1);
  assert.strictEqual(found[0].path, 'docs/harness/follow-ups.md');
  assert.match(found[0].detail, /^1 open P3 row, and no hygiene report: a P3 outside any diff is dropped, never queued$/);
  write(repo, `docs/harness/reports/hygiene-${daysAgo(3)}.md`, '# hygiene\n');
  assert.deepStrictEqual(hazardsOf(report(repo), 'p3-queue-aging'), []);
  write(repo, `docs/harness/reports/hygiene-${daysAgo(3)}.md`, '');
  fs.renameSync(path.join(repo, 'docs', 'harness', 'reports', `hygiene-${daysAgo(3)}.md`), path.join(repo, 'docs', 'harness', 'reports', `hygiene-${daysAgo(15)}.md`));
  assert.match(hazardsOf(report(repo), 'p3-queue-aging')[0].detail, /the newest hygiene report is 15 days old/);
  const closed = mk({ 'docs/harness/follow-ups.md': `${rows.slice(0, 2).concat(rows[3]).join('\n')}\n` });
  assert.deepStrictEqual(hazardsOf(report(closed), 'p3-queue-aging'), []);
  // the follow-ups doc the manifest's roles name, outside the usual paths (one install keeps it at docs/qa/known-issues.md)
  const roles = { 'follow-ups': 'docs/qa/known-issues.md' };
  const named = mk({ 'docs/qa/known-issues.md': `${rows.join('\n')}\n`, '.agents/harness-manifest.json': JSON.stringify({ ...JSON.parse(dueManifest(daysAgo(20))), roles }) });
  assert.strictEqual((hazardsOf(report(named), 'p3-queue-aging')[0] || {}).path, 'docs/qa/known-issues.md');
});

test('p3-queue-aging: with a Severity column only that cell makes a P3; a P1 row that names P3 in its Area raises nothing', () => {
  const rows = ['| # | Area | Severity | Status |', '|---|---|---|---|', '| 1 | the P3 cleanup of a.ts | P1 | open |', '| 2 | b.ts | P3 | fixed `abc1234` |'];
  const repo = mk({ 'docs/harness/follow-ups.md': `${rows.join('\n')}\n` });
  assert.deepStrictEqual(hazardsOf(report(repo), 'p3-queue-aging'), [], 'a P1 row is not a P3 because its Area says so');
  const p3 = mk({ 'docs/harness/follow-ups.md': `${rows.concat('| 3 | c.ts | P3 | open |').join('\n')}\n` });
  assert.match(hazardsOf(report(p3), 'p3-queue-aging')[0].detail, /^1 open P3 row, and no hygiene report/, 'the P3 row is counted, the P1 row is not');
  const priority = mk({ 'docs/harness/follow-ups.md': '| # | Priority | Note | Status |\n|---|---|---|---|\n| 1 | P2 | P3 later | open |\n' });
  assert.deepStrictEqual(hazardsOf(report(priority), 'p3-queue-aging'), [], 'a Priority column is a severity column too');
});

test('p3-queue-aging: the follow-ups role may be a list of paths and <dir>/*.md entries; the hazard names the first file with an open P3', () => {
  const head = '| # | Area | Severity | Status |\n|---|---|---|---|\n';
  const roles = { 'follow-ups': ['docs/fu/drops.md', 'docs/fu/batches/*.md'] };
  const manifest = JSON.stringify({ ...JSON.parse(dueManifest(daysAgo(20))), roles });
  const files = {
    'docs/fu/drops.md': `${head}| 1 | a.ts | P1 | open |\n`,
    'docs/fu/batches/b-1.md': `${head}| 2 | b.ts | P2 | open |\n`,
    'docs/fu/batches/b-2.md': `${head}| 3 | c.ts | P3 | open |\n| 4 | d.ts | P3 | open |\n`,
    'docs/fu/batches/notes.txt': 'not markdown\n',
    '.agents/harness-manifest.json': manifest,
  };
  const repo = mk(files);
  const found = hazardsOf(report(repo), 'p3-queue-aging');
  assert.strictEqual(found.length, 1, 'the role list is read: the open P3 sits in a batch file');
  assert.strictEqual(found[0].path, 'docs/fu/batches/b-2.md');
  assert.match(found[0].detail, /^2 open P3 rows, and no hygiene report/, 'the count is over every file the role names');
  // an unsafe entry drops the whole role: the usual places are tried, and none exists here
  const unsafe = mk({ ...files, '.agents/harness-manifest.json': JSON.stringify({ ...JSON.parse(manifest), roles: { 'follow-ups': ['docs/fu/drops.md', '../outside.md'] } }) });
  assert.deepStrictEqual(hazardsOf(report(unsafe), 'p3-queue-aging'), [], 'one unsafe entry drops the role');
  // a string role still works
  const one = mk({ 'docs/fu/one.md': `${head}| 1 | a.ts | P3 | open |\n`, '.agents/harness-manifest.json': JSON.stringify({ ...JSON.parse(manifest), roles: { 'follow-ups': 'docs/fu/one.md' } }) });
  assert.strictEqual(hazardsOf(report(one), 'p3-queue-aging')[0].path, 'docs/fu/one.md');
});

test('p3-queue-aging: the role `./*.md` is the root\'s markdown files, as the retro reads it; a bare `*.md` is a literal name and reads none', () => {
  const doc = '| # | Area | Severity | Status |\n|---|---|---|---|\n| 1 | a.ts | P3 | open |\n';
  const withRole = role => mk({ 'known.md': doc, '.agents/harness-manifest.json': JSON.stringify({ ...JSON.parse(dueManifest(daysAgo(20))), roles: { 'follow-ups': role } }) });
  const root = hazardsOf(report(withRole(['./*.md'])), 'p3-queue-aging');
  assert.strictEqual(root.length, 1, 'the root glob is read: the open P3 sits in a root file');
  assert.strictEqual(root[0].path, 'known.md');
  assert.strictEqual(hazardsOf(report(withRole('./*.md')), 'p3-queue-aging').length, 1, 'a string role may be the glob too');
  assert.deepStrictEqual(hazardsOf(report(withRole(['*.md'])), 'p3-queue-aging'), [], 'a bare *.md is a literal file name');
  assert.deepStrictEqual(hazardsOf(report(withRole(['../*.md'])), 'p3-queue-aging'), [], 'a glob outside the repository drops the role');
});

test('mutants: the older report places and the phase-under-way rule each matter', () => {
  const repo = mk({
    '.claude/skills/workstream-sweep/SKILL.md': '# workstream-sweep\n',
    [`docs/sweeps/${daysAgo(1)}.md`]: '# sweep\n',
    '.agents/skills/phase-preflight/SKILL.md': '# phase-preflight\n',
    'docs/harness/log.md': dueLog(['P1-01', 'P2-01']),
    'docs/preflight/P2.md': '# P2\n',
  });
  assert.ok(!ids(report(repo)).includes('sweep-overdue'));
  assert.ok(!ids(report(repo)).includes('preflight-missing'));
  const newOnly = mutantOf("sweep: ['docs/harness/reports/sweep-<date>.md', 'docs/sweeps/<date>.md'],", "sweep: ['docs/harness/reports/sweep-<date>.md'],");
  assert.ok(ids(report(repo, newOnly)).includes('sweep-overdue'), 'a sweep report at the older docs/sweeps/ path must count');
  const firstPhase = mutantOf('const current = logIds.filter(phaseOf).pop();', 'const current = logIds.filter(phaseOf)[0];');
  assert.ok(ids(report(repo, firstPhase)).includes('preflight-missing'), 'only the phase under way is checked');
});

// ── hosts ────────────────────────────────────────────────────────────────────

console.log('\nharness-status: hosts');

const MODELS = '.agents/harness-models.json';
const role = model => ({ model, effort: 'high' });
const models = hosts => JSON.stringify({ schema: 1, hosts });
const THREE = {
  claude: { main: role('opus'), bounded: role('sonnet'), second: 'codex' },
  codex: { main: role('gpt-6.1-sol'), bounded: role('gpt-6-luna'), second: 'claude' },
  zcode: { main: { model: 'GLM-5.3' }, bounded: { model: 'GLM-5.3-Flash' }, second: 'codex', fallback: 'claude' },
};

test('host-models-missing: harness-host with no models file or a file that is not one; a manifest target with no entry is not one', () => {
  const repo = mk({ 'scripts/harness-host.mjs': '// x\n' });
  const missing = hazardsOf(report(repo), 'host-models-missing');
  assert.strictEqual(missing.length, 1, JSON.stringify(missing));
  assert.strictEqual(missing[0].path, MODELS);
  assert.match(missing[0].detail, /^scripts\/harness-host\.mjs reads \.agents\/harness-models\.json, which is missing/);
  write(repo, MODELS, '{');
  assert.strictEqual(hazardsOf(report(repo), 'host-models-missing')[0].detail, 'invalid JSON');
  write(repo, MODELS, JSON.stringify({ schema: 1, hosts: [] }));
  assert.match(hazardsOf(report(repo), 'host-models-missing')[0].detail, /^not a schema 1 models file/);
  write(repo, MODELS, models({ claude: THREE.claude }));
  write(repo, 'scripts/codex-run.mjs', '// x\n');
  write(repo, '.agents/harness-manifest.json', JSON.stringify({ schema: 1, skillVersion: 5, generated: daysAgo(1), modes: ['change'], targets: ['claude', 'codex'], entries: [] }));
  // the models file lists the hosts the project runs, not every manifest target
  assert.deepStrictEqual(hazardsOf(report(repo), 'host-models-missing'), [], 'a claude-only models file is complete for targets claude and codex');
  assert.deepStrictEqual(hazardsOf(report(mk({})), 'host-models-missing'), [], 'an install without harness-host owes no models file');
});

test('second-family-absent: a host that names none, or whose second family\'s wrapper is not installed; an installed fallback is named', () => {
  const repo = mk({ [MODELS]: models(THREE), 'scripts/codex-run.mjs': '// x\n' });
  assert.deepStrictEqual(hazardsOf(report(repo), 'second-family-absent').map(h => h.detail), [
    "codex's second family, claude, runs through scripts/claude-run.mjs, which is not installed: every cross-family pass on codex is degraded (if the project never runs on codex, drop its entry)",
  ]);
  fs.rmSync(path.join(repo, 'scripts', 'codex-run.mjs'));
  write(repo, 'scripts/claude-run.mjs', '// x\n');
  assert.deepStrictEqual(hazardsOf(report(repo), 'second-family-absent').map(h => h.detail), [
    "claude's second family, codex, runs through scripts/codex-run.mjs, which is not installed: every cross-family pass on claude is degraded (if the project never runs on claude, drop its entry)",
    "zcode's second family, codex, runs through scripts/codex-run.mjs, which is not installed; the fallback, claude, takes its passes (if the project never runs on zcode, drop its entry)",
  ]);
  write(repo, MODELS, models({ zcode: { ...THREE.zcode, second: null, fallback: null } }));
  assert.match(hazardsOf(report(repo), 'second-family-absent')[0].detail, /^zcode names no second family: every cross-family pass is degraded by design$/);
});

test('mutant: the wrapper check skipped -> second-family-absent is never raised', () => {
  const mutant = mutantOf('if (!wrapper || isFile(wrapper)) return;', 'return;');
  const repo = mk({ [MODELS]: models(THREE) });
  assert.ok(hazardsOf(report(repo), 'second-family-absent').length > 0);
  assert.deepStrictEqual(hazardsOf(report(repo, mutant), 'second-family-absent'), []);
});

// ── js.8: bound reports and phases, archived state files, the registry from a worktree, legacy policy headings, copied skills ──

console.log('\nharness-status: js.8 due-checks, registry and skills');

// the installed core, as text: only the lines harness-status reads (it never imports a core)
const DEFAULT_REPORT_LINES = [
  "preflight: 'docs/harness/reports/preflight-<phase>.md',",
  "sweep: 'docs/harness/reports/sweep-<date>.md',",
  "retro: 'docs/harness/reports/retro-<week>.md',",
  "hygiene: 'docs/harness/reports/hygiene-<date>.md',",
];
const DEFAULT_PHASE_LINE = 'export const PHASE_OF = /^([A-Za-z]+-?\\d+)[-.]\\w/;';
function dueCore(over = {}, phaseLine = DEFAULT_PHASE_LINE) {
  const lines = DEFAULT_REPORT_LINES.filter(l => !Object.keys(over).some(k => l.startsWith(`${k}:`)));
  return ["export const MAIN = 'main';", 'export const REPORTS = {', ...lines.map(l => `  ${l}`), ...Object.values(over).map(l => `  ${l}`), '};', phaseLine, ''].join('\n');
}
const CORE = 'scripts/lib/harness-due-core.mjs';
const PREFLIGHT_SKILL = { '.agents/skills/phase-preflight/SKILL.md': '# phase-preflight\n' };

test('D1: a preflight report bound elsewhere in the installed core clears preflight-missing, and a missing one is named at the bound place', () => {
  const base = { ...PREFLIGHT_SKILL, 'docs/harness/log.md': dueLog(['P2-01']), [CORE]: dueCore({ preflight: "preflight: 'docs/x/preflight-<phase>.md', // moved" }) };
  assert.deepStrictEqual(hazardsOf(report(mk({ ...base, 'docs/x/preflight-P2.md': '# P2\n' })), 'preflight-missing'), [], 'the report sits at the bound place');
  const missing = hazardsOf(report(mk(base)), 'preflight-missing');
  assert.strictEqual(missing.length, 1, JSON.stringify(missing));
  assert.match(missing[0].detail, /has no preflight report at docs\/x\/preflight-P2\.md$/, 'the hazard names the bound place and no other');
  // harness-due reads the bound path only: the older places do not count
  const older = hazardsOf(report(mk({ ...base, 'docs/preflight/P2.md': '# P2\n', 'docs/harness/reports/preflight-P2.md': '# P2\n' })), 'preflight-missing');
  assert.strictEqual(older.length, 1, 'a report at a default place is not at the bound one');
  // a double-quoted path reads the same
  const dq = mk({ ...base, [CORE]: dueCore({ preflight: 'preflight: "docs/x/preflight-<phase>.md"' }), 'docs/x/preflight-P2.md': '# P2\n' });
  assert.deepStrictEqual(hazardsOf(report(dq), 'preflight-missing'), []);
});

test('D1: the core is found by the manifest entry whose template is the due core, else at scripts/lib', () => {
  const manifest = JSON.stringify({ schema: 1, skillVersion: 5, generated: daysAgo(1), modes: ['plan'], targets: ['claude'], entries: [{ path: 'tools/due-core.mjs', kind: 'generated', template: 'templates/scripts/lib/harness-due-core.mjs', sha256: 'x' }] });
  const repo = mk({ ...PREFLIGHT_SKILL, 'docs/harness/log.md': dueLog(['P2-01']), 'tools/due-core.mjs': dueCore({ preflight: "preflight: 'docs/y/pf-<phase>.md'," }), 'docs/y/pf-P2.md': '# P2\n', '.agents/harness-manifest.json': manifest });
  assert.deepStrictEqual(hazardsOf(report(repo), 'preflight-missing'), [], 'the entry names where the core is installed');
});

test('D1: a kind bound to null is never due: no preflight-missing, no sweep-overdue', () => {
  const log = { 'docs/harness/log.md': dueLog(['P2-01']) };
  const withCore = (over, extra = {}) => mk({ ...PREFLIGHT_SKILL, ...log, ...extra, [CORE]: dueCore(over) });
  assert.strictEqual(hazardsOf(report(withCore({})), 'preflight-missing').length, 1, 'control: bound to its default place the report is missing');
  assert.deepStrictEqual(hazardsOf(report(withCore({ preflight: 'preflight: null,' })), 'preflight-missing'), [], 'preflight: null');
  const sweepFiles = { '.claude/skills/workstream-sweep/SKILL.md': '# workstream-sweep\n', '.agents/harness-manifest.json': dueManifest(daysAgo(30)) };
  assert.strictEqual(hazardsOf(report(mk({ ...sweepFiles, [CORE]: dueCore({}) })), 'sweep-overdue').length, 1, 'control: a 30-day-old install with no sweep');
  assert.deepStrictEqual(hazardsOf(report(mk({ ...sweepFiles, [CORE]: dueCore({ sweep: 'sweep: null // none here' }) })), 'sweep-overdue'), [], 'sweep: null');
  // a bound sweep place counts, and the hazard that finds none names it
  const bound = { ...sweepFiles, [CORE]: dueCore({ sweep: "sweep: 'ops/sweep-<date>.md'," }) };
  assert.deepStrictEqual(hazardsOf(report(mk({ ...bound, [`ops/sweep-${daysAgo(1)}.md`]: '# s\n' })), 'sweep-overdue'), []);
  assert.match(hazardsOf(report(mk(bound)), 'sweep-overdue')[0].detail, /^no sweep report at ops\/sweep-<date>\.md$/);
});

test('D1: a kind written any other way keeps the usual places, as does a core with no REPORTS block', () => {
  const log = { ...PREFLIGHT_SKILL, 'docs/harness/log.md': dueLog(['P2-01']) };
  const literal = mk({ ...log, [CORE]: dueCore({ preflight: 'preflight: `docs/x/preflight-<phase>.md`,' }), 'docs/preflight/P2.md': '# P2\n' });
  assert.deepStrictEqual(hazardsOf(report(literal), 'preflight-missing'), [], 'a template literal is not read: the older place still counts');
  const atX = mk({ ...log, [CORE]: dueCore({ preflight: 'preflight: `docs/x/preflight-<phase>.md`,' }), 'docs/x/preflight-P2.md': '# P2\n' });
  assert.strictEqual(hazardsOf(report(atX), 'preflight-missing').length, 1, 'and the template literal\'s own place does not');
  const noBlock = mk({ ...log, [CORE]: "export const MAIN = 'main';\n", 'docs/preflight/P2.md': '# P2\n' });
  assert.deepStrictEqual(hazardsOf(report(noBlock), 'preflight-missing'), []);
  // a path whose file name carries no placeholder is not one harness-due can read
  const none = mk({ ...log, [CORE]: dueCore({ preflight: "preflight: 'docs/x/preflight.md'," }), 'docs/preflight/P2.md': '# P2\n' });
  assert.deepStrictEqual(hazardsOf(report(none), 'preflight-missing'), []);
});

test('D2: the bound PHASE_OF decides the phase; a phase with no digit can have a report', () => {
  const files = (phaseLine, extra = {}) => mk({ ...PREFLIGHT_SKILL, 'docs/harness/log.md': dueLog(['DATA-12']), [CORE]: dueCore({}, phaseLine), ...extra });
  const bound = 'export const PHASE_OF = /^([A-Z]+)-\\d/;';
  const missing = hazardsOf(report(files(bound)), 'preflight-missing');
  assert.strictEqual(missing.length, 1, 'the bound regex gives DATA-12 the phase DATA');
  assert.match(missing[0].detail, /^phase DATA is under way \(1 log row\) and has no preflight report at docs\/harness\/reports\/preflight-DATA\.md$/);
  assert.deepStrictEqual(hazardsOf(report(files(bound, { 'docs/harness/reports/preflight-DATA.md': '# DATA\n' })), 'preflight-missing'), [], 'a report named for a phase without a digit is found');
  // flags are kept
  assert.strictEqual(hazardsOf(report(files('export const PHASE_OF = /^([a-z]+)-\\d/i;')), 'preflight-missing').length, 1);
  // the default regex when the core binds none
  assert.deepStrictEqual(hazardsOf(report(files('')), 'preflight-missing'), [], 'DATA-12 has no phase under the default regex');
  assert.strictEqual(hazardsOf(report(mk({ ...PREFLIGHT_SKILL, 'docs/harness/log.md': dueLog(['P2-01']) })), 'preflight-missing').length, 1, 'no core: the default regex');
});

test('D2: a PHASE_OF that is a function, an expression or a literal that does not compile skips preflight-missing', () => {
  const log = { ...PREFLIGHT_SKILL, 'docs/harness/log.md': dueLog(['P2-01', 'DATA-12']) };
  assert.strictEqual(hazardsOf(report(mk({ ...log, [CORE]: dueCore({}) })), 'preflight-missing').length, 1, 'control: the default regex finds P2 under way');
  for (const line of [
    'export const PHASE_OF = (id) => /^T-([A-Z]+)-\\d/.exec(id)?.[1] ?? null;',
    'export const PHASE_OF = new RegExp("^([A-Z]+)-\\\\d");',
    'export const PHASE_OF = /^(P\\d+/;',
  ]) {
    assert.deepStrictEqual(hazardsOf(report(mk({ ...log, [CORE]: dueCore({}, line) })), 'preflight-missing'), [], line);
  }
});

test('F37: a state file under an archive directory is neither budgeted nor listed; one elsewhere still is', () => {
  const rep = report(mk({ 'docs/plans/archive/T-1.state.md': 'x'.repeat(9216), 'docs/plans/T-2.state.md': 'x'.repeat(9216) }));
  assert.deepStrictEqual(rep.sizes.stateFiles.map(s => s.path), ['docs/plans/T-2.state.md']);
  assert.deepStrictEqual(hazardsOf(rep, 'state-file-over-budget').map(h => h.path), ['docs/plans/T-2.state.md']);
});

/** A repository with an untracked, ignored registry holding one held row and a guard, plus a linked worktree of it. */
function worktreeFixture() {
  const repo = mk({
    '.gitignore': '.claude/registry.md\n',
    '.agents/harness-manifest.json': dueManifest(daysAgo(1)),
    '.claude/registry.md': '# Registry\n<!-- harness:active -->\n| 1 | T-1 | task/t-1 |\n<!-- /harness:active -->\n',
    '.git/hooks/pre-commit': '#!/bin/sh\n# harness-bootstrap commit guard\nexit 0\n',
    '.git/hooks/pre-merge-commit': '#!/bin/sh\n# harness-bootstrap commit guard\nexit 0\n',
  });
  git(repo, ['add', '.']);
  git(repo, ['commit', '-q', '-m', 'init']);
  const wt = path.join(tmp('harness-status-wt-'), 'wt');
  git(repo, ['worktree', 'add', '-q', '-b', 'wt', wt]);
  return { repo, wt };
}

test('F54: a linked worktree reads the registry in the main checkout, as the guard does', () => {
  const { repo, wt } = worktreeFixture();
  assert.ok(!fs.existsSync(path.join(wt, '.claude', 'registry.md')), 'the registry is untracked: the worktree has none of its own');
  const rep = report(wt);
  assert.ok(!ids(rep).includes('lock-missing'), ids(rep).join());
  assert.ok(!ids(rep).includes('guard-missing'), ids(rep).join());
  assert.strictEqual(rep.registry.held, 1);
  assert.strictEqual(rep.registry.path, path.relative(wt, path.join(repo, '.claude', 'registry.md')).split(path.sep).join('/'));
  assert.match(rep.registry.path, /^\.\.\/.*\/\.claude\/registry\.md$/);
  // the main checkout reads as before
  const main = report(repo);
  assert.strictEqual(main.registry.path, '.claude/registry.md');
  assert.strictEqual(main.registry.held, 1);
  assert.ok(!ids(main).includes('lock-missing'));
  // a registry with no markers is named at the path it was read from
  write(repo, '.claude/registry.md', '# Registry\n| 1 | T-1 |\n');
  assert.strictEqual(hazardsOf(report(wt), 'registry-no-markers')[0].path, report(wt).registry.path);
});

test('F1: a hot-modules or critical-code heading is a legacy policy and needs a status line; prose is not', () => {
  const hot = hazardsOf(report(mk({ 'AGENTS.md': '# Agents\n\nBody\n\n### Hot modules\n\n| Path | Why |\n|---|---|\n| src/pay.ts | money |\n' })), 'policy-no-status');
  assert.strictEqual(hot.length, 1, JSON.stringify(hot));
  assert.strictEqual(hot[0].path, 'AGENTS.md');
  assert.strictEqual(hot[0].line, 5);
  assert.match(hot[0].detail, /hot-modules or critical-code heading/);
  const critical = hazardsOf(report(mk({ 'CLAUDE.md': '# P\n\n## Critical code\n\n- src/pay.ts\n' })), 'policy-no-status');
  assert.deepStrictEqual(critical.map(h => h.line), [3]);
  assert.deepStrictEqual(hazardsOf(report(mk({ 'AGENTS.md': '# A\n\nTouch the critical code and the hot modules with care.\n' })), 'policy-no-status'), [], 'prose without a heading');
  assert.deepStrictEqual(hazardsOf(report(mk({ 'AGENTS.md': '# A\n\n## Hot modules\n\n- x\n\nNever-auto policy: REVIEWED because the owner read it\n' })), 'policy-no-status'), [], 'a status line settles it');
  const both = hazardsOf(report(mk({ 'AGENTS.md': '# A\n\n## Hot modules\n\n- x\n\n## Never-auto\n\n- y\n' })), 'policy-no-status');
  assert.strictEqual(both.length, 1, 'one hazard per doc');
  assert.match(both[0].detail, /^has a never-auto section but no/);
});

test('I2: a copied skill is compared file by file, not by its SKILL.md alone', () => {
  const same = { '.agents/skills/x/SKILL.md': 'one\n', '.claude/skills/x/SKILL.md': 'one\n' };
  assert.deepStrictEqual(hazardsOf(report(mk(same)), 'skill-link-drift'), [], 'identical SKILL.md files');
  assert.deepStrictEqual(hazardsOf(report(mk({ ...same, '.agents/skills/x/reference/a.md': 'a\r\nb\n', '.claude/skills/x/reference/a.md': 'a\nb\n' })), 'skill-link-drift'), [], 'identical copies, whatever the line ends');
  const differ = hazardsOf(report(mk({ ...same, '.agents/skills/x/reference/a.md': 'a\n', '.claude/skills/x/reference/a.md': 'b\n', '.agents/skills/x/reference/b.md': 'c\n', '.claude/skills/x/reference/b.md': 'd\n' })), 'skill-link-drift');
  assert.strictEqual(differ.length, 1, 'one hazard per skill');
  assert.strictEqual(differ[0].path, '.claude/skills/x');
  assert.match(differ[0].detail, /reference\/a\.md/, differ[0].detail);
  assert.match(differ[0].detail, /2 files differ/, differ[0].detail);
  assert.match(differ[0].detail, /not a symlink/);
  const oneSide = hazardsOf(report(mk({ ...same, '.claude/skills/x/reference/extra.md': 'e\n' })), 'skill-link-drift');
  assert.strictEqual(oneSide.length, 1);
  assert.match(oneSide[0].detail, /reference\/extra\.md/);
  const missing = hazardsOf(report(mk({ ...same, '.agents/skills/x/scripts/run.sh': '#!/bin/sh\n' })), 'skill-link-drift');
  assert.strictEqual(missing.length, 1);
  assert.match(missing[0].detail, /scripts\/run\.sh/);
  assert.match(missing[0].detail, /1 file differs/);
});

test('mutants (js.8): the archive skip, the common-dir lookup, the whole-skill compare and the bound reports each matter', () => {
  const archive = mk({ 'docs/plans/archive/T-1.state.md': 'x'.repeat(9216) });
  assert.deepStrictEqual(hazardsOf(report(archive), 'state-file-over-budget'), []);
  assert.strictEqual(hazardsOf(report(archive, mutantOf(' || inArchive(rel)', '')), 'state-file-over-budget').length, 1, 'the archive skip removed');

  const { wt } = worktreeFixture();
  assert.ok(!ids(report(wt)).includes('lock-missing'));
  assert.ok(ids(report(wt, mutantOf("gitOut(['rev-parse', '--git-common-dir'])", "'.git'"))).includes('lock-missing'), 'the registry read from the worktree itself');

  const copy = mk({ '.agents/skills/x/SKILL.md': 'one\n', '.claude/skills/x/SKILL.md': 'one\n', '.agents/skills/x/reference/a.md': 'a\n', '.claude/skills/x/reference/a.md': 'b\n' });
  assert.ok(ids(report(copy)).includes('skill-link-drift'));
  assert.ok(!ids(report(copy, mutantOf('const names = [...new Set([...left.keys(), ...right.keys()])].sort();', "const names = ['SKILL.md'];"))).includes('skill-link-drift'), 'the copy compared by its SKILL.md alone');

  const moved = mk({ ...PREFLIGHT_SKILL, 'docs/harness/log.md': dueLog(['P2-01']), [CORE]: dueCore({ preflight: "preflight: 'docs/x/preflight-<phase>.md'," }), 'docs/x/preflight-P2.md': '# P2\n' });
  assert.deepStrictEqual(hazardsOf(report(moved), 'preflight-missing'), []);
  assert.strictEqual(hazardsOf(report(moved, mutantOf('if (block) for (const kind of Object.keys(DUE_REPORTS)) {', 'if (false) for (const kind of Object.keys(DUE_REPORTS)) {')), 'preflight-missing').length, 1, 'the bound REPORTS ignored');
});

// ── the upgrade path: template state and the merge base (js.8) ──────────────

console.log('\nharness-status: template state and --base');

// One template in two versions: the second changes a line the project's fix does not touch.
const TEMPLATE_V1 = ['// demo template', 'export const A = 1;', '', 'export const B = 2;', '', 'export const C = 3;', ''].join('\n');
const TEMPLATE_V2 = TEMPLATE_V1.replace('export const C = 3;', 'export const C = 30; // the template fix');
const LOCAL_FIX = TEMPLATE_V1.replace('export const A = 1;', 'export const A = 1; // the project fix');

/** A skill repository holding the script and two versions of one template (by default
 *  templates/demo.mjs), one commit each. */
function skillClone(template = 'templates/demo.mjs', v1 = TEMPLATE_V1, v2 = TEMPLATE_V2) {
  const clone = mk({ [`skills/harness-bootstrap/${template}`]: v1 });
  const script = path.join(clone, 'skills', 'harness-bootstrap', 'scripts', 'harness-status.js');
  fs.mkdirSync(path.dirname(script), { recursive: true });
  fs.copyFileSync(SCRIPT, script);
  git(clone, ['add', '-A']);
  git(clone, ['commit', '-q', '-m', 'v1']);
  write(clone, `skills/harness-bootstrap/${template}`, v2);
  git(clone, ['commit', '-q', '-am', 'v2']);
  return { clone, script };
}

/** An install of templates/demo.mjs whose manifest records `templateSha` and the file as it is now. */
function installOf(text, templateSha) {
  const repo = mk({ 'scripts/demo.mjs': text, 'docs/harness-log.md': '# Harness log\n' });
  const h = hashes(repo, ['scripts/demo.mjs']);
  const manifest = {
    schema: 1, skill: 'harness-bootstrap', skillVersion: 5, generated: '2026-10-27', modes: ['change'], targets: ['claude'],
    entries: [
      { path: 'scripts/demo.mjs', kind: 'generated', template: 'templates/demo.mjs', templateSha256: templateSha, sha256: h['scripts/demo.mjs'] },
      { path: 'scripts/old.mjs', kind: 'generated', template: 'templates/old.mjs', templateSha256: 'a'.repeat(64), sha256: 'b'.repeat(64) },
      { path: 'scripts/bare.mjs', kind: 'generated', template: 'templates/demo.mjs', sha256: 'c'.repeat(64) },
      { path: 'docs/harness-log.md', kind: 'scaffold' },
    ],
  };
  write(repo, '.agents/harness-manifest.json', JSON.stringify(manifest, null, 2));
  return repo;
}

test('template state (js.8): an entry whose template changed since the install reads newer; current, gone and unrecorded too', () => {
  const { script } = skillClone();
  const repo = installOf(LOCAL_FIX, sha(TEMPLATE_V1));
  const rep = report(repo, script);
  const row = (rel) => rep.entries.find(e => e.path === rel);
  assert.strictEqual(row('scripts/demo.mjs').status, 'unchanged', 'the project fix predates the manifest, so it is folded into sha256');
  assert.strictEqual(row('scripts/demo.mjs').template, 'newer');
  assert.strictEqual(row('scripts/old.mjs').template, 'gone', 'the skill no longer ships templates/old.mjs');
  assert.strictEqual(row('scripts/bare.mjs').template, 'unrecorded', 'no templateSha256');
  assert.ok(!('template' in row('docs/harness-log.md')), 'an entry with no template has no template state');
  assert.deepStrictEqual(rep.templates, { current: 0, newer: 1, gone: 1, unrecorded: 1, invalid: 0 });
  const r = run(repo, ['--text'], script);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.ok(r.stdout.includes('scripts/demo.mjs | generated | unchanged | template newer'), r.stdout);
  assert.ok(r.stdout.includes('docs/harness-log.md | scaffold | scaffold\n'), 'a row with no template is unchanged');
  assert.match(r.stdout, /^templates: 1 newer, 0 current, 1 gone, 1 unrecorded \(against the skill at .+\)$/m);
  // recorded against the new template, the same install reads current
  assert.strictEqual(report(installOf(LOCAL_FIX, sha(TEMPLATE_V2)), script).entries.find(e => e.path === 'scripts/demo.mjs').template, 'current');
});

test('template state (js.8): a template path outside templates/ is invalid and is never read', () => {
  const { script } = skillClone();
  const repo = mk({ 'scripts/x.mjs': 'x\n' });
  const entries = ['../../../etc/hosts', 'scripts/harness-status.js', '/etc/hosts'].map((t, i) => ({ path: `scripts/x${i}.mjs`, kind: 'generated', template: t, templateSha256: 'd'.repeat(64), sha256: 'e'.repeat(64) }));
  write(repo, '.agents/harness-manifest.json', JSON.stringify({ schema: 1, skillVersion: 5, modes: ['change'], entries }));
  const rep = report(repo, script);
  assert.deepStrictEqual(rep.entries.map(e => e.template), ['invalid', 'invalid', 'invalid']);
  assert.strictEqual(rep.templates.invalid, 3);
});

/** A skill with core templates, an optional one with its core and test, and an optional table whose
 *  Needs cell names a core template; `script` is harness-status in it, mutated `from` -> `to` if given. */
function skillWithOptional(from, to) {
  const skill = mk({
    'skills/harness-bootstrap/templates/demo.mjs': TEMPLATE_V1,
    'skills/harness-bootstrap/templates/new-core.mjs': 'export {};\n',
    'skills/harness-bootstrap/templates/extra.mjs': 'export {};\n',
    'skills/harness-bootstrap/templates/scripts/lib/extra-core.mjs': 'export {};\n',
    'skills/harness-bootstrap/templates/scripts/lib/extra-core.test.mjs': 'export {};\n',
    'skills/harness-bootstrap/SKILL.md': [
      '**Core — every install:**', '', '| File | From | Notes |', '|---|---|---|', '| `scripts/new-core.mjs` | `templates/new-core.mjs` | x |', '',
      '**Optional — ask first.**', '', '| Component | From | Needs | Default |', '|---|---|---|---|',
      '| `scripts/extra.mjs` + `scripts/lib/extra-core.mjs` + its test | `templates/extra.mjs` | units that call new-core | no |', '',
    ].join('\n'),
  });
  const script = path.join(skill, 'skills', 'harness-bootstrap', 'scripts', 'harness-status.js');
  fs.mkdirSync(path.dirname(script), { recursive: true });
  fs.writeFileSync(script, from === undefined ? fs.readFileSync(SCRIPT, 'utf8') : fs.readFileSync(mutantOf(from, to), 'utf8'));
  return script;
}

/** An install at `skillVersion` whose manifest names `templates` (one entry each), or has entries with no
 *  template. */
function installNaming(templates, skillVersion = 13) {
  const repo = mk({ 'docs/harness-log.md': '# Harness log\n' });
  const entries = templates.length
    ? templates.map((tpl, i) => ({ path: `scripts/f${i}.mjs`, kind: 'generated', template: tpl, templateSha256: 'a'.repeat(64), sha256: 'b'.repeat(64) }))
    : [{ path: 'docs/harness-log.md', kind: 'scaffold' }];
  write(repo, '.agents/harness-manifest.json', JSON.stringify({ schema: 1, skillVersion, modes: ['change'], entries }));
  return repo;
}

/** `repo`'s manifest, `change` applied to it and written back. */
function editManifest(repo, change) {
  const file = path.join(repo, '.agents/harness-manifest.json');
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
  change(manifest);
  fs.writeFileSync(file, JSON.stringify(manifest));
}

test('template-not-installed (v13): a core template the manifest names nowhere; optional ones are listed, not a hazard', () => {
  const script = skillWithOptional();
  const rep = report(installNaming(['templates/demo.mjs']), script);
  assert.deepStrictEqual(rep.notInstalled, {
    core: ['templates/new-core.mjs'],
    gaps: [],
    unrecorded: [],
    reviewedAt: [],
    optional: ['templates/extra.mjs', 'templates/scripts/lib/extra-core.mjs', 'templates/scripts/lib/extra-core.test.mjs'],
  });
  const h = rep.hazards.filter(x => x.id === 'template-not-installed');
  assert.strictEqual(h.length, 1);
  assert.strictEqual(h[0].path, '.agents/harness-manifest.json');
  assert.match(h[0].detail, /ships 1 core template no manifest entry names: templates\/new-core\.mjs$/);
  const text = run(installNaming(['templates/demo.mjs']), ['--text'], script).stdout;
  assert.ok(text.includes('not installed: 1 core (templates/new-core.mjs), 3 optional (templates/extra.mjs, '), text);
  // named by an entry, it is installed; a manifest that names no template at all says nothing
  const all = report(installNaming(['templates/demo.mjs', 'templates/new-core.mjs']), script);
  assert.ok(!ids(all).includes('template-not-installed'), ids(all).join());
  assert.deepStrictEqual(all.notInstalled.core, []);
  const none = report(installNaming([]), script);
  assert.strictEqual(none.notInstalled, null);
  assert.ok(!ids(none).includes('template-not-installed'));
  // a template path is read as templateState reads it
  assert.deepStrictEqual(report(installNaming(['templates/demo.mjs', './templates/new-core.mjs']), script).notInstalled.core, []);
});

test('template-not-installed (v13): a file the project wrote in place of a template names it in `replaces`', () => {
  const script = skillWithOptional();
  const repo = installNaming(['templates/demo.mjs']);
  const manifest = JSON.parse(fs.readFileSync(path.join(repo, '.agents/harness-manifest.json'), 'utf8'));
  manifest.entries.push({ path: 'scripts/own-lint.mjs', kind: 'reviewed', replaces: 'templates/new-core.mjs' });
  write(repo, '.agents/harness-manifest.json', JSON.stringify(manifest));
  const one = report(repo, script);
  assert.ok(!ids(one).includes('template-not-installed'), ids(one).join());
  manifest.entries[manifest.entries.length - 1].replaces = ['templates/new-core.mjs', 'templates/extra.mjs'];
  write(repo, '.agents/harness-manifest.json', JSON.stringify(manifest));
  assert.deepStrictEqual(report(repo, script).notInstalled, { core: [], gaps: [], unrecorded: [], reviewedAt: [], optional: ['templates/scripts/lib/extra-core.mjs', 'templates/scripts/lib/extra-core.test.mjs'] });
  // on a generated entry, or one that records a template, `replaces` names nothing
  for (const extra of [{ kind: 'generated' }, { template: 'templates/demo.mjs' }]) {
    Object.assign(manifest.entries[manifest.entries.length - 1], extra);
    write(repo, '.agents/harness-manifest.json', JSON.stringify(manifest));
    assert.ok(report(repo, script).notInstalled.core.includes('templates/new-core.mjs'), JSON.stringify(extra));
  }
});

test('template-not-installed (v13): a dotfile or a leftover under templates/ is no template', () => {
  const script = skillWithOptional();
  const tpl = path.join(path.dirname(path.dirname(script)), 'templates');
  for (const f of ['.DS_Store', 'new-core.mjs.orig', 'demo.mjs~']) fs.writeFileSync(path.join(tpl, f), 'x\n');
  assert.deepStrictEqual(report(installNaming(['templates/demo.mjs', 'templates/new-core.mjs']), script).notInstalled.core, []);
});

test('template-not-installed (v13): mutants that read the Needs cell, or count a named template, are noticed', () => {
  const repo = installNaming(['templates/demo.mjs']);
  const wide = report(repo, skillWithOptional("split('|').slice(1, 3)", "split('|').slice(1)"));
  assert.ok(wide.notInstalled.optional.includes('templates/new-core.mjs'), 'the mutant still reads only Component and From');
  const blind = report(installNaming(['templates/demo.mjs', 'templates/new-core.mjs']), skillWithOptional('    if (recorded.has(t)) {\n      if (installed.has(t)) kept.push(t);\n      continue;\n    }\n', ''));
  assert.ok(ids(blind).includes('template-not-installed'), 'the mutant still skips the templates the manifest names');
});

test("template-not-installed (v13): the real skill's tables sort its templates into core and optional", () => {
  const rep = report(installNaming(['templates/harness-guard.sh'], 12));
  for (const t of ['templates/run-gates.sh', 'templates/scripts/claude-run.mjs', 'templates/scripts/lib/claude-run-core.test.mjs', 'templates/unit-stack.sh', 'templates/workflows/review.workflow.js', 'templates/scripts/codex-run.mjs', 'templates/context-budget.mjs']) {
    assert.ok(rep.notInstalled.optional.includes(t), `${t} is not optional`);
  }
  const core = [...rep.notInstalled.core, ...rep.notInstalled.gaps];
  for (const t of ['templates/agents-rules.md', 'templates/scripts/deploy-list.mjs', 'templates/scripts/lib/deploy-list-core.test.mjs', 'templates/scripts/lib/review-gate.golden.json', 'templates/scripts/intake.mjs', 'templates/command-guard.mjs']) {
    assert.ok(core.includes(t), `${t} is not core`);
  }
  assert.ok(!core.includes('templates/harness-guard.sh'), 'a template the manifest names is installed');
});

const NEW_IN_V13 = ['templates/scripts/deploy-list.mjs', 'templates/scripts/lib/deploy-list-core.mjs', 'templates/scripts/lib/deploy-list-core.test.mjs', 'templates/scripts/lib/review-gate.golden.json'];

const INTAKE = ['templates/scripts/intake.mjs', 'templates/scripts/lib/intake-core.mjs', 'templates/scripts/lib/intake-core.test.mjs'];

test("template-never-installed (v13): a core template the install's own version shipped is no new file of the upgrade", () => {
  // an install with every template but the intake script's at v12: the upgrade installs v13's four
  const { TEMPLATES_SINCE } = require(SCRIPT);
  const all = Object.values(TEMPLATES_SINCE).flat();
  const repo = installNaming(all.filter(t => !INTAKE.includes(t) && !NEW_IN_V13.includes(t)), 12);
  const at12 = report(repo);
  assert.deepStrictEqual([at12.notInstalled.core, at12.notInstalled.gaps], [NEW_IN_V13, INTAKE]);
  assert.match(at12.hazards.find(h => h.id === 'template-not-installed').detail, /^the skill ships 4 core templates no manifest entry names: templates\/scripts\/deploy-list\.mjs, [^;]*$/);
  assert.strictEqual(at12.hazards.find(h => h.id === 'template-never-installed').detail, `the install never took 3 core templates its skillVersion 12 already shipped: ${INTAKE.join(', ')}`);
  assert.ok(run(repo, ['--text']).stdout.includes(`not installed: 4 core (${NEW_IN_V13.join(', ')}), 3 core the install never took (${INTAKE.join(', ')})`));
  // at v13 every core template is one the install never took, but for what v14 ships (the bindings
  // loader and its tests): the kept guard runs no template since js.19 (DEC-105, no landing check);
  // with no integer skillVersion, each is new
  const at13 = report(installNaming(['templates/harness-guard.sh'], 13));
  assert.deepStrictEqual(at13.notInstalled.core, ['bindings', 'bindings.test'].map(f => `templates/scripts/lib/${f}.mjs`));
  assert.ok(at13.notInstalled.gaps.includes('templates/scripts/review-gate.mjs'), at13.notInstalled.gaps.join());
  assert.ok(NEW_IN_V13.every(t => at13.notInstalled.gaps.includes(t)), at13.notInstalled.gaps.join());
  for (const v of [null, '12', 12.5]) {
    const unknown = report(installNaming(['templates/harness-guard.sh'], v));
    assert.deepStrictEqual(unknown.notInstalled.gaps, [], String(v));
    assert.ok(unknown.notInstalled.core.includes('templates/scripts/intake.mjs'), String(v));
    assert.ok(!ids(unknown).includes('template-never-installed'), String(v));
  }
  // leftover-processes.mjs became core at v11: a v10 install takes it now
  const at10 = report(installNaming(['templates/harness-guard.sh'], 10)).notInstalled;
  assert.ok(at10.core.includes('templates/leftover-processes.mjs') && !at10.gaps.includes('templates/leftover-processes.mjs'));
});

test('template-never-installed (v13): a template a kept or new file imports or runs is the upgrade\'s, not a gap', () => {
  // deploy-list.mjs (new) imports retro-core and run-sources; the guard (kept) runs no template (DEC-105)
  const at12 = report(installNaming(['templates/harness-guard.sh'], 12)).notInstalled;
  for (const t of [...NEW_IN_V13, 'templates/scripts/lib/retro-core.mjs', 'templates/scripts/lib/retro-gather.mjs', 'templates/scripts/lib/run-sources.mjs',
    'templates/scripts/lib/review-gate-core.mjs', 'templates/scripts/lib/unit-record-core.mjs', 'templates/scripts/lib/harness-due-core.mjs']) {
    assert.ok(at12.core.includes(t) && !at12.gaps.includes(t), t);
  }
  assert.ok(at12.gaps.includes('templates/scripts/intake.mjs'), 'nothing kept or new imports the intake script');
  assert.ok(at12.gaps.includes('templates/scripts/review-gate.mjs'), 'nothing kept or new runs the review gate');
  // an optional template a kept file needs: the v13 runner runs admission (v11), codex-run imports snapshot-tree (v10)
  const runner = report(installNaming(['templates/harness-guard.sh', 'templates/run-gates.sh', 'templates/scripts/run-counted.mjs'], 10)).notInstalled;
  for (const t of ['templates/scripts/lib/admission.mjs', 'templates/scripts/lib/admission-core.mjs']) assert.ok(runner.core.includes(t) && !runner.optional.includes(t), t);
  assert.ok(runner.optional.includes('templates/scripts/lib/admission-core.test.mjs'), 'nothing kept imports the test');
  const lane = report(installNaming(['templates/harness-guard.sh', 'templates/scripts/codex-run.mjs', 'templates/scripts/lib/codex-run-core.mjs'], 9)).notInstalled;
  assert.ok(lane.core.includes('templates/scripts/lib/snapshot-tree.mjs'), lane.optional.join());
  assert.ok(lane.optional.includes('templates/scripts/claude-run.mjs'), 'an optional lane nothing kept imports stays optional');
  // a name only `replaces` gives is the project's file: its template's imports are not pulled in
  const own = installNaming(['templates/harness-guard.sh'], 12);
  editManifest(own, m => m.entries.push({ path: 'tools/deploy.mjs', kind: 'reviewed', replaces: ['templates/scripts/deploy-list.mjs', 'templates/scripts/lib/deploy-list-core.mjs'] }));
  const replaced = report(own).notInstalled;
  assert.ok(replaced.gaps.includes('templates/scripts/lib/retro-gather.mjs') && !replaced.core.includes('templates/scripts/lib/deploy-list-core.mjs'), replaced.core.join());
  assert.deepStrictEqual(at12.core, [...at12.core].sort());
  // a fixture: a new template importing an old one; the mutant without the closure leaves it a gap
  const withImport = (script) => {
    const tpl = path.join(path.dirname(path.dirname(script)), 'templates', 'scripts');
    fs.mkdirSync(path.join(tpl, 'lib'), { recursive: true });
    fs.writeFileSync(path.join(tpl, 'deploy-list.mjs'), "import { a } from './lib/retro-core.mjs';\nexport { a };\n");
    fs.writeFileSync(path.join(tpl, 'lib', 'retro-core.mjs'), 'export const a = 1;\n');
    return script;
  };
  const named = ['templates/demo.mjs', 'templates/new-core.mjs'];
  const fixed = report(installNaming(named, 12), withImport(skillWithOptional())).notInstalled;
  assert.deepStrictEqual([fixed.core, fixed.gaps], [['templates/scripts/deploy-list.mjs', 'templates/scripts/lib/retro-core.mjs'], []]);
  const blind = report(installNaming(named, 12), withImport(skillWithOptional('    for (const d of templateDeps(kept[i], known)) {', '    for (const d of []) {'))).notInstalled;
  assert.deepStrictEqual(blind.gaps, ['templates/scripts/lib/retro-core.mjs'], 'the mutant still reads the imports');
});

test('template-never-installed (v13): a template not listed is new, and the version boundary is noticed', () => {
  const withV13 = (script) => {
    const tpl = path.join(path.dirname(path.dirname(script)), 'templates', 'scripts');
    fs.mkdirSync(tpl, { recursive: true });
    fs.writeFileSync(path.join(tpl, 'deploy-list.mjs'), 'export {};\n');
    return script;
  };
  const script = withV13(skillWithOptional());
  const named = ['templates/demo.mjs'];
  assert.deepStrictEqual(report(installNaming(named, 12), script).notInstalled.core, ['templates/new-core.mjs', 'templates/scripts/deploy-list.mjs']);
  const at13 = report(installNaming(named, 13), script).notInstalled;
  assert.deepStrictEqual([at13.core, at13.gaps], [['templates/new-core.mjs'], ['templates/scripts/deploy-list.mjs']]);
  const early = withV13(skillWithOptional("(TEMPLATE_SINCE.get(t) ?? Infinity) <= skillVersion", "(TEMPLATE_SINCE.get(t) ?? Infinity) < skillVersion"));
  assert.ok(report(installNaming(named, 13), early).notInstalled.core.includes('templates/scripts/deploy-list.mjs'), 'the mutant still reads the boundary');
});

test("template-unrecorded (v13): an entry with no template where the template is installed holds it", () => {
  const script = skillWithOptional();
  const repo = installNaming(['templates/demo.mjs']);
  editManifest(repo, m => m.entries.push({ path: 'scripts/new-core.mjs', kind: 'generated', sha256: 'b'.repeat(64) }));
  const rep = report(repo, script);
  assert.deepStrictEqual([rep.notInstalled.core, rep.notInstalled.unrecorded], [[], ['scripts/new-core.mjs (templates/new-core.mjs)']]);
  assert.match(rep.hazards.find(h => h.id === 'template-unrecorded').detail, /^1 manifest entry not reviewed holds a template's file and records no template: scripts\/new-core\.mjs \(templates\/new-core\.mjs\)$/);
  assert.ok(run(repo, ['--text'], script).stdout.includes('no template recorded: scripts/new-core.mjs (templates/new-core.mjs)'));
  // at the top, under a directory, or with no kind, an entry not reviewed holds it
  for (const holder of [{ path: 'new-core.mjs', kind: 'generated' }, { path: '.claude/hooks/new-core.mjs', kind: 'scaffold' }, { path: 'new-core.mjs' }]) {
    editManifest(repo, m => { m.entries[m.entries.length - 1] = holder; });
    assert.deepStrictEqual(report(repo, script).notInstalled.unrecorded, [`${holder.path} (templates/new-core.mjs)`], JSON.stringify(holder));
  }
  // a path that only ends in the name, or a block, holds nothing; a block that is no string is no holder and no crash
  for (const holder of [{ path: 'scripts/my-new-core.mjs' }, { path: 'scripts/new-core.mjs', block: 'x' }, { path: 'scripts/new-core.mjs', block: { toString: 1 } }]) {
    editManifest(repo, m => { m.entries[m.entries.length - 1] = { kind: 'generated', ...holder }; });
    assert.ok(report(repo, script).notInstalled.core.includes('templates/new-core.mjs'), JSON.stringify(holder));
  }
  const blind = skillWithOptional('    const holder = unnamed.find(e => installedAt(t, e));\n', '    const holder = null;\n');
  editManifest(repo, m => { m.entries[m.entries.length - 1] = { path: '.claude/hooks/new-core.mjs', kind: 'generated' }; });
  assert.deepStrictEqual(report(repo, script).notInstalled.core, []);
  assert.ok(report(repo, blind).notInstalled.core.includes('templates/new-core.mjs'), 'the mutant still finds the holder');
  // the rules block holds the rules template, and the guard's hook or husky script the guard; another block does not
  const real = installNaming(['templates/command-guard.mjs'], 12);
  editManifest(real, m => m.entries.push({ path: 'AGENTS.md', block: 'rules', kind: 'generated' }, { path: 'AGENTS.md', block: 'policy', kind: 'reviewed' }));
  const rules = report(real).notInstalled;
  assert.deepStrictEqual(rules.unrecorded, ['AGENTS.md#rules (templates/agents-rules.md)']);
  assert.ok(![...rules.gaps, ...rules.core].includes('templates/agents-rules.md'));
  const odd = installNaming(['templates/command-guard.mjs'], 12);
  editManifest(odd, m => m.entries.push({ path: 'AGENTS.md', block: { toString: 1 }, kind: 'generated' }));
  assert.ok(report(odd).notInstalled.gaps.includes('templates/agents-rules.md'), 'a block that is no string holds no rules block');
  for (const hook of ['.githooks/pre-commit', '.githooks/harness-guard.sh']) {
    const guard = installNaming(['templates/command-guard.mjs'], 12);
    editManifest(guard, m => m.entries.push({ path: hook, kind: 'generated' }));
    const held = report(guard).notInstalled;
    assert.ok(held.unrecorded.includes(`${hook} (templates/harness-guard.sh)`), hook);
    assert.ok(!held.core.includes('templates/scripts/review-gate.mjs'), `${hook}: the guard it holds runs no review gate (DEC-105)`);
  }
});

test("template-unrecorded (v13): a reviewed entry is the project's own file for an old template, never for a new one", () => {
  // the install's version shipped the intake script: a reviewed file in its place is the project's
  const old = installNaming(['templates/harness-guard.sh'], 12);
  editManifest(old, m => m.entries.push({ path: 'scripts/intake.mjs', kind: 'reviewed' }));
  const own = report(old).notInstalled;
  assert.ok(![...own.core, ...own.gaps, ...own.unrecorded].includes('templates/scripts/intake.mjs'));
  // deploy-list.mjs is new at v13: a reviewed file where it goes leaves it to install, and is named
  const fresh = installNaming(['templates/harness-guard.sh'], 12);
  editManifest(fresh, m => m.entries.push({ path: 'tools/scripts/deploy-list.mjs', kind: 'reviewed' }));
  const rep = report(fresh);
  assert.ok(rep.notInstalled.core.includes('templates/scripts/deploy-list.mjs'));
  assert.deepStrictEqual(rep.notInstalled.reviewedAt, ['tools/scripts/deploy-list.mjs (templates/scripts/deploy-list.mjs)']);
  assert.match(rep.hazards.find(h => h.id === 'template-not-installed').detail, /; a reviewed entry sits where one is installed: tools\/scripts\/deploy-list\.mjs \(templates\/scripts\/deploy-list\.mjs\)$/);
  // in the fixture skill a template not listed is new, so a reviewed holder never silences it
  const script = skillWithOptional();
  const repo = installNaming(['templates/demo.mjs']);
  editManifest(repo, m => m.entries.push({ path: 'scripts/new-core.mjs', kind: 'reviewed' }));
  assert.deepStrictEqual(report(repo, script).notInstalled.reviewedAt, ['scripts/new-core.mjs (templates/new-core.mjs)']);
});

test('TEMPLATES_SINCE (v13): every shipped template, once, at a version from 6 to the skill\'s', () => {
  const { TEMPLATES_SINCE } = require(SCRIPT);
  const skill = path.dirname(path.dirname(SCRIPT));
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap(d => (d.isDirectory() ? walk(path.join(dir, d.name)) : [path.join(dir, d.name)]));
  const stray = (f) => /^\./.test(path.basename(f)) || /(\.(orig|rej|bak|swp)|~)$/.test(f);
  const shipped = walk(path.join(skill, 'templates')).filter(f => !stray(f)).map(f => path.relative(skill, f).split(path.sep).join('/')).sort();
  const listed = Object.values(TEMPLATES_SINCE).flat();
  assert.strictEqual(new Set(listed).size, listed.length, 'a template listed twice');
  assert.deepStrictEqual([...listed].sort(), shipped, 'a new template takes the version that ships it');
  const version = Number(/^\s+version:\s*(\d+)\s*$/m.exec(fs.readFileSync(path.join(skill, 'SKILL.md'), 'utf8'))[1]);
  for (const v of Object.keys(TEMPLATES_SINCE).map(Number)) assert.ok(v >= 6 && v <= version, `version ${v}`);
});

test('TEMPLATES_SINCE (js.17): each version is the one the mainline first shipped the template at, or when it became core', () => {
  const git = (...args) => {
    const r = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 << 20 });
    return r.status === 0 ? r.stdout : null;
  };
  if (git('rev-parse', '--is-shallow-repository')?.trim() !== 'false') {
    console.log('    (skipped: no full git history to date the templates by)');
    return;
  }
  const { TEMPLATES_SINCE } = require(SCRIPT);
  const SKILL = 'skills/harness-bootstrap';
  // optional before the version given here, core from it
  const CORE_LATER = { 'templates/leftover-processes.mjs': 11 };
  const shipped = new Map();
  const commits = git('log', '--first-parent', '--reverse', '--format=%H', 'HEAD', '--', `${SKILL}/templates`).split('\n').filter(Boolean);
  for (const c of commits) {
    const skillMd = git('show', `${c}:${SKILL}/SKILL.md`);
    const m = skillMd && /^\s+version:\s*(\d+)\s*$/m.exec(skillMd);
    if (!m) continue;
    for (const f of git('ls-tree', '-r', '--name-only', c, `${SKILL}/templates`).split('\n').filter(Boolean)) {
      const t = f.slice(SKILL.length + 1);
      if (!shipped.has(t)) shipped.set(t, Math.max(6, Number(m[1])));
    }
  }
  const wrong = (table) => Object.entries(table).flatMap(([v, ts]) => ts
    .filter(t => (CORE_LATER[t] ?? shipped.get(t)) !== Number(v) || (CORE_LATER[t] !== undefined && CORE_LATER[t] <= shipped.get(t)))
    .map(t => `${t}: listed at ${v}, shipped at ${shipped.get(t) ?? 'none'}${CORE_LATER[t] ? `, core from ${CORE_LATER[t]}` : ''}`));
  assert.deepStrictEqual(wrong(TEMPLATES_SINCE), [], 'a template dated at the wrong version');
  // the check itself: a table that dates v13's deploy list at v12 is refused
  const early = { ...TEMPLATES_SINCE, 12: ['templates/scripts/deploy-list.mjs'], 13: TEMPLATES_SINCE[13].filter(t => t !== 'templates/scripts/deploy-list.mjs') };
  assert.deepStrictEqual(wrong(early), ['templates/scripts/deploy-list.mjs: listed at 12, shipped at 13']);
});

test('--base (js.8): prints the template an entry was installed from, found by its hash in the skill repository history', () => {
  const { clone, script } = skillClone();
  const repo = installOf(LOCAL_FIX, sha(TEMPLATE_V1));
  const before = `${snapshot(repo)}\n${snapshot(clone)}`;
  const r = run(repo, ['--base', 'scripts/demo.mjs'], script);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(r.stdout, TEMPLATE_V1, 'stdout is the base text, byte for byte');
  assert.match(r.stderr, /base of scripts\/demo\.mjs: templates\/demo\.mjs at [0-9a-f]{12} \(\d{4}-\d{2}-\d{2}\)/);
  // the current template is found as well (the newest commit holds it)
  const now = installOf(LOCAL_FIX, sha(TEMPLATE_V2));
  assert.strictEqual(run(now, ['--base', 'scripts/demo.mjs'], script).stdout, TEMPLATE_V2);
  assert.strictEqual(`${snapshot(repo)}\n${snapshot(clone)}`, before, 'nothing was written in the install or the skill repository');
});

test('--base (js.8): a skill copy outside any repository reads the clone --history names; a shallow clone or no history exits 1 and names --history', () => {
  const { clone } = skillClone();
  const repo = installOf(LOCAL_FIX, sha(TEMPLATE_V1));
  const copy = tmp('harness-status-skillcopy-');
  fs.cpSync(path.join(clone, 'skills', 'harness-bootstrap'), path.join(copy, 'harness-bootstrap'), { recursive: true });
  const copied = path.join(copy, 'harness-bootstrap', 'scripts', 'harness-status.js');
  const withHistory = run(repo, ['--base', 'scripts/demo.mjs', '--history', clone], copied);
  assert.strictEqual(withHistory.status, 0, withHistory.stderr);
  assert.strictEqual(withHistory.stdout, TEMPLATE_V1);
  const none = run(repo, ['--base', 'scripts/demo.mjs'], copied);
  assert.strictEqual(none.status, 1, none.stderr);
  assert.strictEqual(none.stdout, '');
  assert.match(none.stderr, /--history <a full clone of the skill repository>/);
  const shallow = tmp('harness-status-shallow-');
  const c = spawnSync('git', ['clone', '-q', '--depth', '1', `file://${clone}`, shallow], { encoding: 'utf8', env: ENV });
  assert.strictEqual(c.status, 0, c.stderr);
  const thin = run(repo, ['--base', 'scripts/demo.mjs', '--history', shallow], copied);
  assert.strictEqual(thin.status, 1, 'a shallow clone holds only the newest version');
  assert.match(thin.stderr, /no commit in .+ holds templates\/demo\.mjs with sha256 [0-9a-f]{12}/);
  assert.match(thin.stderr, /shallow clone/);
});

test('--base (js.8): bad arguments exit 2 with the usage', () => {
  const { script } = skillClone();
  const repo = installOf(LOCAL_FIX, sha(TEMPLATE_V1));
  for (const args of [['--base'], ['--base', 'docs/harness-log.md'], ['--base', 'scripts/nothing.mjs'], ['--base', 'scripts/bare.mjs'], ['--history', '.'], ['--base', 'scripts/demo.mjs', '--text'], ['--base', 'scripts/demo.mjs', '--hash', 'x']]) {
    const r = run(repo, args, script);
    assert.strictEqual(r.status, 2, `${args.join(' ')}: exit ${r.status} ${r.stderr}`);
    assert.strictEqual(r.stdout, '', args.join(' '));
    assert.match(r.stderr, /usage: [\s\S]*--base <path\|path#block> \[--history <clone>\]/, args.join(' '));
  }
});

test('upgrade merge (js.8): git merge-file over the file, its base and the new template keeps the project fix and takes the template fix; the same line conflicts', () => {
  const { script } = skillClone();
  const repo = installOf(LOCAL_FIX, sha(TEMPLATE_V1));
  const dir = tmp('harness-status-merge-');
  const base = run(repo, ['--base', 'scripts/demo.mjs'], script);
  assert.strictEqual(base.status, 0, base.stderr);
  write(dir, 'base.mjs', base.stdout);
  write(dir, 'new.mjs', TEMPLATE_V2);
  write(dir, 'file.mjs', LOCAL_FIX);
  const merge = (ours) => spawnSync('git', ['merge-file', '-p', ours, 'base.mjs', 'new.mjs'], { cwd: dir, encoding: 'utf8', env: ENV });
  const clean = merge('file.mjs');
  assert.strictEqual(clean.status, 0, clean.stdout);
  assert.strictEqual(clean.stdout, LOCAL_FIX.replace('export const C = 3;', 'export const C = 30; // the template fix'));
  write(dir, 'same.mjs', TEMPLATE_V1.replace('export const C = 3;', 'export const C = 4; // the project fix'));
  const conflict = merge('same.mjs');
  assert.ok(conflict.status > 0, `a fix on the line the template changed conflicts (exit ${conflict.status})`);
  assert.match(conflict.stdout, /^<{7} /m);
  assert.ok(conflict.stdout.includes('// the project fix') && conflict.stdout.includes('// the template fix'), 'both sides are shown');
});

// A block entry: a rules template in two versions, its block installed in a project's AGENTS.md
// with a binding the project filled. The second version changes a rule and the comment above the
// block, which the install deleted.
const RULES_V1 = ['<!-- demo rules block (generated YYYY-MM-DD).', 'Delete this comment after copying. -->', '<!-- harness:begin rules -->', '## Rules', '', '- **Rule one.** See the runner.', '', '- **Rule two.** Why two.', '', '- **Rule three.** Why three.', '<!-- harness:end rules -->', ''].join('\n');
const RULES_V2 = RULES_V1.replace('Why three.', 'Why three, at Full.').replace('Delete this comment', 'Bind the names, then delete this comment');
const installedBlock = (rules) => rules.split('\n').slice(2).join('\n').replace('See the runner.', 'See `scripts/run-task.mjs`.');
const agentsWith = (block) => `# Project\n\nProject text before.\n\n${block}\nProject text after.\n`;

test('--base (js.8): a block entry prints its whole template; the block cut from the file, the base and the template merges three-way, keeping the project fix', () => {
  const { script } = skillClone('templates/rules.md', RULES_V1, RULES_V2);
  const agents = agentsWith(installedBlock(RULES_V1));
  const repo = mk({ 'AGENTS.md': agents });
  const h = hashes(repo, ['AGENTS.md#rules']);
  write(repo, '.agents/harness-manifest.json', JSON.stringify({
    schema: 1, skillVersion: 5, modes: ['change'], entries: [
      { path: 'AGENTS.md', block: 'other', kind: 'generated', template: 'templates/demo.mjs', templateSha256: sha(TEMPLATE_V1), sha256: 'e'.repeat(64) },
      { path: 'AGENTS.md', block: 'rules', kind: 'generated', template: 'templates/rules.md', templateSha256: sha(RULES_V1), sha256: h['AGENTS.md#rules'] },
    ],
  }, null, 2));
  assert.strictEqual(report(repo, script).entries.find(e => e.block === 'rules').template, 'newer');
  const r = run(repo, ['--base', 'AGENTS.md#rules'], script);
  assert.strictEqual(r.status, 0, r.stderr);
  assert.strictEqual(r.stdout, RULES_V1, 'stdout is the whole template the block came from, byte for byte');
  assert.match(r.stderr, /base of AGENTS\.md#rules: templates\/rules\.md at [0-9a-f]{12} \(\d{4}-\d{2}-\d{2}\)/);
  for (const spec of ['AGENTS.md', 'AGENTS.md#nope']) {
    const bad = run(repo, ['--base', spec], script);
    assert.strictEqual(bad.status, 2, `${spec}: exit ${bad.status} ${bad.stderr}`);
    assert.ok(bad.stderr.includes(`has no template-backed entry ${spec}\n`), bad.stderr);
  }
  // upgrade.md step 2's recipe: cut the block, marker lines included, out of all three, merge the cuts, put the result back
  const dir = tmp('harness-status-block-');
  write(dir, 'AGENTS.md', agents);
  write(dir, 'base', r.stdout);
  write(dir, 'theirs', RULES_V2);
  const cut = (f) => spawnSync('sed', ['-n', '/<!-- harness:begin rules -->/,/<!-- harness:end rules -->/p', f], { cwd: dir, encoding: 'utf8' }).stdout;
  for (const f of ['AGENTS.md', 'base', 'theirs']) write(dir, `${f}.block`, cut(f));
  const merged = spawnSync('git', ['merge-file', '-p', 'AGENTS.md.block', 'base.block', 'theirs.block'], { cwd: dir, encoding: 'utf8', env: ENV });
  assert.strictEqual(merged.status, 0, merged.stdout);
  const ours = cut('AGENTS.md');
  assert.strictEqual(agents.split(ours).length, 2, 'the cut is the block, once');
  assert.strictEqual(agents.replace(ours, () => merged.stdout), agentsWith(installedBlock(RULES_V2)), 'the binding the project filled and the text around the block stay; the rule the template changed comes in');
});

test('mutant (js.8): a template state that ignores the hash reads every template current', () => {
  const { clone } = skillClone();
  const repo = installOf(LOCAL_FIX, sha(TEMPLATE_V1));
  const src = fs.readFileSync(path.join(clone, 'skills', 'harness-bootstrap', 'scripts', 'harness-status.js'), 'utf8');
  const from = "sha(text) === entry.templateSha256 ? 'current' : 'newer'";
  assert.strictEqual(src.split(from).length - 1, 1, 'the compare is in the script exactly once');
  fs.writeFileSync(path.join(clone, 'skills', 'harness-bootstrap', 'scripts', 'mutant.js'), src.replace(from, () => "'current'"));
  const mutant = path.join(clone, 'skills', 'harness-bootstrap', 'scripts', 'mutant.js');
  assert.strictEqual(report(repo, mutant).entries.find(e => e.path === 'scripts/demo.mjs').template, 'current');
});

// -- v14: a migrated repository (.agents/harness.json, the git stubs, the host runtime) --

console.log('\nharness-status: v14');

const V14_STUBS = ['pre-commit', 'pre-merge-commit', 'reference-transaction', 'pre-push'];
const v14Stub = name => `#!/bin/sh\n# harness v14 git stub: ${name}. harness migrate writes it; put your own hook in .githooks/${name}.local\nMAINLINE='main'\n`;
const V14_BINDINGS = {
  schema: 1,
  project: 'shop',
  home: 'mac',
  runtime: 'current',
  mainline: 'main',
  registry: '.claude/registry.md',
  gates: [{ name: 'test', mode: 'always', cmd: 'node --test', counted: '^COUNTED' }],
  bindings: {},
};
const V14_AGENTS = [
  '# Agents', '',
  '<!-- harness:begin policy -->', 'Stakes: account data \u00b7 one owner \u00b7 production: none', 'Never-auto policy: REVIEWED', '<!-- harness:end policy -->', '',
  '<!-- harness:begin merge -->', GRANT_TEXT_V14, 'Push deploys: no', '<!-- harness:end merge -->', '',
  '<!-- harness:begin pointer -->', 'The harness runs from the host runtime: harness help.', '<!-- harness:end pointer -->', '',
].join('\n');

/** A migrated repository and a temp HARNESS_HOME with runtime/<version>/INSTALLED.json (installed: false, none). */
function v14Fixture({ bindings = V14_BINDINGS, raw, installed = { skillVersion: 14, pluginVersion: '2.2.3-js.18', at: daysAgo(1) }, version = 'current', core, files = {}, stubs = V14_STUBS } = {}) {
  const repo = mk({
    'AGENTS.md': V14_AGENTS,
    '.agents/harness.json': raw !== undefined ? raw : `${JSON.stringify(bindings, null, 2)}\n`,
    '.claude/registry.md': REGISTRY,
    'src/a.test.js': 'x\n',
    ...Object.fromEntries(stubs.map(n => [`.githooks/${n}`, v14Stub(n)])),
    ...files,
  });
  git(repo, ['config', 'core.hooksPath', path.join(repo, '.githooks')]);
  git(repo, ['add', '-A']);
  const home = tmp('harness-status-v14-home-');
  const dir = path.join(home, 'runtime', version);
  fs.mkdirSync(dir, { recursive: true });
  if (installed) fs.writeFileSync(path.join(dir, 'INSTALLED.json'), JSON.stringify({ sha: 'x', from: 'test', node: process.version, ...installed }));
  if (core !== undefined) write(dir, 'templates/scripts/lib/harness-due-core.mjs', core);
  return { repo, home };
}
const v14Report = ({ repo, home }) => reportEnv(repo, { HARNESS_HOME: home });
const V14_IDS = ['bindings-invalid', 'runtime-missing', 'stub-missing', 'stub-foreign'];
// the core's REPORTS as the v14 template writes it: wrapped in b() (templates/scripts/lib/harness-due-core.mjs)
function dueCoreB(over = {}) {
  const lines = DEFAULT_REPORT_LINES.filter(l => !Object.keys(over).some(k => l.startsWith(`${k}:`)));
  return ["import { b } from './bindings.mjs';", "export const REPORTS = b('harness-due-core', 'REPORTS', {", ...lines.map(l => `  ${l}`), ...Object.values(over).map(l => `  ${l}`), '});', DEFAULT_PHASE_LINE, ''].join('\n');
}

test('v14: a migrated repository reads as v14, with its runtime, stubs and the migrate --check proposal, and no template or legacy hazard', () => {
  const fx = v14Fixture();
  const rep = v14Report(fx);
  assert.deepStrictEqual(rep.hazards, [], JSON.stringify(rep.hazards));
  assert.deepStrictEqual(rep.lineage, { plan: [], change: [], verdict: 'v14', source: 'harness.json' });
  assert.strictEqual(rep.manifest, null);
  assert.deepStrictEqual(rep.entries, []);
  assert.strictEqual(rep.notInstalled, null);
  assert.strictEqual(rep.v14.bindings.problem, null);
  assert.strictEqual(rep.v14.bindings.data.project, 'shop');
  assert.deepStrictEqual([rep.v14.runtime.installed.skillVersion, rep.v14.runtime.installed.pluginVersion], [14, '2.2.3-js.18']);
  assert.strictEqual(rep.v14.runtime.dir, path.join(fx.home, 'runtime', 'current'));
  assert.deepStrictEqual(rep.v14.stubs, { 'pre-commit': 'ok', 'pre-merge-commit': 'ok', 'reference-transaction': 'ok', 'pre-push': 'ok' });
  assert.deepStrictEqual(rep.proposals.map(p => [p.id, p.path]), [['migrate-check', '.agents/harness.json']]);
  assert.match(rep.proposals[0].detail, /^run harness migrate --check/);
  const text = spawnSync(process.execPath, [SCRIPT, fx.repo, '--text'], { encoding: 'utf8', env: { ...ENV, HARNESS_HOME: fx.home } });
  assert.strictEqual(text.status, 0, text.stderr);
  assert.match(text.stdout, /^v14: \.agents\/harness\.json \(\d+ lines\); stubs: pre-commit ok, pre-merge-commit ok, reference-transaction ok, pre-push ok$/m);
  assert.match(text.stdout, /^runtime: skillVersion 14, plugin 2\.2\.3-js\.18 \(/m);
  assert.match(text.stdout, /^lineage: v14 \(from \.agents\/harness\.json\)$/m);
  assert.match(text.stdout, /- migrate-check \.agents\/harness\.json -- run harness migrate --check/);
  // the same repository without the variable reads <HOME>/.agents/harness, here the suite's empty HOME
  assert.ok(ids(report(fx.repo)).includes('runtime-missing'));
});

test('v14: no INSTALLED.json is runtime-missing; a pinned runtime reads runtime/<v>', () => {
  const rep = v14Report(v14Fixture({ installed: false }));
  const h = hazardsOf(rep, 'runtime-missing');
  assert.strictEqual(h.length, 1, ids(rep).join());
  assert.strictEqual(h[0].detail, 'no harness runtime on this host: harness install');
  assert.strictEqual(rep.v14.runtime.installed, null);
  assert.strictEqual(rep.lineage.verdict, 'v14');
  const unreadable = v14Fixture({ installed: false });
  fs.writeFileSync(path.join(unreadable.home, 'runtime', 'current', 'INSTALLED.json'), '{ not json');
  assert.strictEqual(hazardsOf(v14Report(unreadable), 'runtime-missing').length, 1, 'an unreadable INSTALLED.json is no runtime');
  // harness.json pins 14.1.0: only runtime/14.1.0 counts
  const pinned = v14Fixture({ bindings: { ...V14_BINDINGS, runtime: '14.1.0' }, version: '14.1.0', installed: { skillVersion: 15, pluginVersion: '2.2.3-js.19', at: daysAgo(1) } });
  const pr = v14Report(pinned);
  assert.deepStrictEqual(hazardsOf(pr, 'runtime-missing'), []);
  assert.deepStrictEqual([pr.v14.runtime.version, pr.v14.runtime.installed.skillVersion], ['14.1.0', 15]);
  const wrong = v14Fixture({ bindings: { ...V14_BINDINGS, runtime: '14.1.0' } });
  assert.strictEqual(hazardsOf(v14Report(wrong), 'runtime-missing').length, 1, 'runtime/current is not the pinned version');
});

test('v14: a removed stub is stub-missing, a hook of another kind stub-foreign, each with its path', () => {
  const fx = v14Fixture({ stubs: ['pre-commit', 'pre-merge-commit', 'reference-transaction'] });
  write(fx.repo, '.githooks/pre-commit', PRE_COMMIT);
  const rep = v14Report(fx);
  assert.deepStrictEqual(hazardsOf(rep, 'stub-missing').map(h => h.path), ['.githooks/pre-push']);
  assert.deepStrictEqual(hazardsOf(rep, 'stub-foreign').map(h => h.path), ['.githooks/pre-commit']);
  assert.deepStrictEqual([rep.v14.stubs['pre-push'], rep.v14.stubs['pre-commit'], rep.v14.stubs['pre-merge-commit']], ['missing', 'foreign', 'ok']);
  assert.ok(!ids(rep).includes('merge-unguarded') && !ids(rep).includes('ref-unguarded'), 'the v14 stubs are not read as a legacy guard');
});

test('v14: bindings-invalid for schema 2, not JSON, not an object, or over 1000 lines; 151 to 1000 lines is the bindings-large proposal (DEC-78)', () => {
  const schema2 = v14Report(v14Fixture({ bindings: { ...V14_BINDINGS, schema: 2 } }));
  const h = hazardsOf(schema2, 'bindings-invalid');
  assert.strictEqual(h.length, 1, ids(schema2).join());
  assert.deepStrictEqual([h[0].path, h[0].detail], ['.agents/harness.json', 'unknown schema 2']);
  assert.strictEqual(schema2.lineage.verdict, 'v14');
  assert.match(hazardsOf(v14Report(v14Fixture({ raw: '{ "schema": 1, ' })), 'bindings-invalid')[0].detail, /^invalid JSON/);
  assert.strictEqual(hazardsOf(v14Report(v14Fixture({ raw: '[1]\n' })), 'bindings-invalid')[0].detail, 'not a JSON object');
  const keys = (n) => ({ ...V14_BINDINGS, bindings: { m: Object.fromEntries(Array.from({ length: n }, (_, i) => [`K${i}`, i])) } });
  // 150 keys: over the budget, a warning in the loader's words, not invalid
  const long = v14Report(v14Fixture({ bindings: keys(150) }));
  const lines = long.v14.bindings.lines;
  assert.ok(lines > 150 && lines <= 1000, `${lines} lines`);
  assert.deepStrictEqual(hazardsOf(long, 'bindings-invalid'), [], ids(long).join());
  assert.deepStrictEqual(long.proposals.filter(p => p.id === 'bindings-large'), [
    { id: 'bindings-large', path: '.agents/harness.json', detail: `${lines} lines, over the 150-line budget: drop values that restate a default or that the project no longer uses` },
  ]);
  assert.strictEqual(long.v14.bindings.problem, null);
  // over the 1000-line cap: invalid, in the loader's words, and no second line for the budget
  const huge = v14Report(v14Fixture({ bindings: keys(1000) }));
  const h1 = hazardsOf(huge, 'bindings-invalid');
  assert.deepStrictEqual(h1.map(x => x.detail), [`${huge.v14.bindings.lines} lines, over the 1000-line cap`]);
  assert.ok(huge.v14.bindings.lines > 1000);
  assert.deepStrictEqual(huge.proposals.filter(p => p.id === 'bindings-large'), []);
  // the clean fixture: neither
  const clean = v14Report(v14Fixture());
  assert.deepStrictEqual(hazardsOf(clean, 'bindings-invalid'), []);
  assert.deepStrictEqual(clean.proposals.filter(p => p.id === 'bindings-large'), []);
});

test('v14: status pins the loader\'s size limits (templates/scripts/lib/bindings.mjs MAX_LINES, MAX_HARD_LINES)', async () => {
  const status = require(SCRIPT);
  const lib = await import(require('url').pathToFileURL(path.join(path.dirname(SCRIPT), '..', 'templates', 'scripts', 'lib', 'bindings.mjs')).href);
  assert.deepStrictEqual([status.BINDINGS_MAX_LINES, status.BINDINGS_HARD_LINES], [lib.MAX_LINES, lib.MAX_HARD_LINES]);
});

test('v14: harness.json and the manifest both here: the manifest path as before, plus the migrate --apply proposal', () => {
  const repo = mk({
    '.agents/harness.json': `${JSON.stringify(V14_BINDINGS)}\n`,
    '.agents/harness-manifest.json': JSON.stringify({ schema: 1, skill: 'harness-bootstrap', skillVersion: 13, generated: daysAgo(1), modes: ['plan'], entries: [] }),
  });
  const home = tmp('harness-status-v14-home-');
  const rep = reportEnv(repo, { HARNESS_HOME: home });
  assert.strictEqual(rep.v14, null);
  assert.notStrictEqual(rep.lineage.verdict, 'v14');
  assert.strictEqual(rep.lineage.source, 'manifest');
  assert.ok(!ids(rep).some(id => V14_IDS.includes(id)), ids(rep).join());
  const apply = rep.proposals.filter(p => p.id === 'migrate-apply');
  assert.strictEqual(apply.length, 1, JSON.stringify(rep.proposals));
  assert.strictEqual(apply[0].path, '.agents/harness-manifest.json');
  assert.match(apply[0].detail, /run harness migrate --apply/);
  assert.ok(!rep.proposals.some(p => p.id === 'migrate-check'));
  // no harness.json: no proposal of either kind
  const plain = report(mk({ '.agents/harness-manifest.json': JSON.stringify({ schema: 1, skill: 'harness-bootstrap', skillVersion: 13, generated: daysAgo(1), modes: ['plan'], entries: [] }) }));
  assert.ok(!plain.proposals.some(p => p.id.startsWith('migrate-')));
});

test('grant (v14): the four-part grant raises no grant hazard at skillVersion 10 nor in a v14 repository', () => {
  const tests_ = { 'src/a.test.js': 'x\n' };
  assert.deepStrictEqual(grantHazards(report(grantRepo({ merge: [GRANT_TEXT_V14, 'Push deploys: no'], gates: COUNTED_GATES, files: tests_ }))), []);
  assert.deepStrictEqual(grantHazards(v14Report(v14Fixture())), []);
});

test('grant (v14): the counted gates come from harness.json gates, run-gates.sh being gone; an always gate with no count is none', () => {
  const gap = fx => hazardsOf(v14Report(fx), 'grant-without-machine-gates');
  const uncounted = gap(v14Fixture({ bindings: { ...V14_BINDINGS, gates: [{ name: 'test', mode: 'always', cmd: 'node --test' }] } }));
  assert.strictEqual(uncounted.length, 1);
  assert.match(uncounted[0].detail, /\.agents\/harness\.json binds no counted gate/);
  assert.doesNotMatch(uncounted[0].detail, /run-gates\.sh/);
  const none = { ...V14_BINDINGS };
  delete none.gates;
  assert.match(gap(v14Fixture({ bindings: none }))[0].detail, /\.agents\/harness\.json binds no gates/);
  assert.deepStrictEqual(gap(v14Fixture({ bindings: { ...V14_BINDINGS, gates: [{ name: 't', mode: 'paths', cmd: 'x', counted: { re: '^C', flags: 'm' } }] } })), [], 'a {re, flags} count counts');
  // the skillVersion is the runtime's: below 10 the same gap is a proposal
  const old = v14Report(v14Fixture({ installed: { skillVersion: 9, pluginVersion: 'x', at: daysAgo(1) }, bindings: { ...V14_BINDINGS, gates: [] } }));
  assert.deepStrictEqual(hazardsOf(old, 'grant-without-machine-gates'), []);
  assert.ok(old.proposals.some(p => p.id === 'grant-without-machine-gates'));
});

test('v14 dueBindings: harness.json REPORTS come first: retro bound null is never due, a bound sweep place is read', () => {
  const sweepSkill = { '.claude/skills/workstream-sweep/SKILL.md': '# workstream-sweep\n' };
  const at = daysAgo(30);
  const due = reports => ({ ...V14_BINDINGS, bindings: { 'harness-due-core': { REPORTS: reports } } });
  const sweepHome = v14Fixture({ bindings: due({ retro: null, sweep: 'ops/sweep-<date>.md' }), installed: { skillVersion: 14, pluginVersion: 'x', at }, files: { ...sweepSkill, [`ops/sweep-${daysAgo(1)}.md`]: '# s\n' } });
  const rep = v14Report(sweepHome);
  assert.deepStrictEqual(hazardsOf(rep, 'sweep-overdue'), [], 'the sweep report at the bound place');
  assert.deepStrictEqual(hazardsOf(rep, 'retro-overdue'), [], 'retro: null');
  assert.strictEqual(hazardsOf(rep, 'hygiene-overdue').length, 1, 'harness-due runs from the runtime: a 30-day-old install with no hygiene report');
  fs.rmSync(path.join(sweepHome.repo, 'ops'), { recursive: true });
  write(sweepHome.repo, `docs/harness/reports/sweep-${daysAgo(1)}.md`, '# s\n');
  assert.match(hazardsOf(v14Report(sweepHome), 'sweep-overdue')[0].detail, /^no sweep report at ops\/sweep-<date>\.md$/, 'the default place does not count');
  // retro bound to a place is due there; a kind harness.json does not name keeps the runtime core's or the default
  const retro = v14Report(v14Fixture({ bindings: due({ retro: 'ops/retro-<week>.md' }), installed: { skillVersion: 14, pluginVersion: 'x', at } }));
  assert.match(hazardsOf(retro, 'retro-overdue')[0].detail, /^no retro report at ops\/retro-<week>\.md$/);
  assert.deepStrictEqual(hazardsOf(v14Report(v14Fixture({ installed: { skillVersion: 14, pluginVersion: 'x', at } })), 'retro-overdue'), [], 'DEC-28: no binding, no retro due in v14');
  // PHASE_OF as a regex source, or {re, flags}
  const phased = p => v14Report(v14Fixture({ bindings: { ...V14_BINDINGS, bindings: { 'harness-due-core': { PHASE_OF: p } } }, files: { ...PREFLIGHT_SKILL, 'docs/harness/log.md': dueLog(['DATA-12']) } }));
  assert.match(hazardsOf(phased('^([A-Z]+)-\\d'), 'preflight-missing')[0].detail, /^phase DATA is under way/);
  assert.strictEqual(hazardsOf(phased({ re: '^([a-z]+)-\\d', flags: 'i' }), 'preflight-missing').length, 1);
  assert.deepStrictEqual(hazardsOf(phased('(['), 'preflight-missing'), [], 'a source that does not compile names no phase');
});

test('dueBindings: the b()-form REPORTS of a core is read, in a repository and in the v14 runtime', () => {
  const base = { ...PREFLIGHT_SKILL, 'docs/harness/log.md': dueLog(['P2-01']) };
  const moved = { preflight: "preflight: 'docs/x/preflight-<phase>.md'," };
  const legacy = mk({ ...base, [CORE]: dueCoreB(moved) });
  assert.match(hazardsOf(report(legacy), 'preflight-missing')[0].detail, /has no preflight report at docs\/x\/preflight-P2\.md$/);
  write(legacy, 'docs/x/preflight-P2.md', '# P2\n');
  assert.deepStrictEqual(hazardsOf(report(legacy), 'preflight-missing'), []);
  assert.deepStrictEqual(hazardsOf(report(mk({ ...base, [CORE]: dueCoreB({ preflight: 'preflight: null,' }) })), 'preflight-missing'), [], 'a kind bound null in the b() form');
  // v14: the runtime's copy of the core; a repository copy is not read
  const fx = v14Fixture({ core: dueCoreB(moved), files: { ...base, [CORE]: dueCore({ preflight: "preflight: 'docs/y/pf-<phase>.md'," }), 'docs/y/pf-P2.md': '# P2\n' } });
  assert.match(hazardsOf(v14Report(fx), 'preflight-missing')[0].detail, /has no preflight report at docs\/x\/preflight-P2\.md$/);
  // harness.json comes before the runtime core
  const first = v14Fixture({ core: dueCoreB(moved), bindings: { ...V14_BINDINGS, bindings: { 'harness-due-core': { REPORTS: { preflight: 'docs/z/pf-<phase>.md' } } } }, files: { ...base, 'docs/z/pf-P2.md': '# P2\n' } });
  assert.deepStrictEqual(hazardsOf(v14Report(first), 'preflight-missing'), []);
});

// ── mutation ─────────────────────────────────────────────────────────────────

console.log('\nharness-status: mutation');

test('mutant: generated status ignores the hash -> the edited assertion fails', () => {
  const src = fs.readFileSync(SCRIPT, 'utf8');
  const from = "actual === entry.sha256 ? 'unchanged' : 'edited'";
  const mutated = src.replace(from, "'unchanged'");
  assert.notStrictEqual(mutated, src, 'replacement did not apply');
  const dir = tmp('harness-status-mutant-');
  const mutantScript = path.join(dir, 'harness-status.js');
  fs.writeFileSync(mutantScript, mutated);

  const repo = manifestFixture();
  write(repo, '.githooks/pre-commit', `${PRE_COMMIT}# local tweak\n`);
  assert.strictEqual(statusOf(report(repo), '.githooks/pre-commit'), 'edited');
  assert.strictEqual(statusOf(report(repo, mutantScript), '.githooks/pre-commit'), 'unchanged');
});

test('fixtures of earlier tests are removed (the suite leaves no temp directories)', () => {
  const mine = created.slice();
  const left = everCreated.filter(dir => !mine.includes(dir) && fs.existsSync(dir));
  assert.deepStrictEqual(left, []);
});

console.log(`\nPassed: ${passed}`);
console.log(`Failed: ${failed}`);
process.exit(failed > 0 ? 1 : 0);
