// harness-bootstrap edit-guard tests (generated YYYY-MM-DD). Run: node --test scripts/lib/edit-guard.test.mjs
// [M] mechanism (ships as-is): every test. They test the INSTALLED hook, .claude/hooks/edit-guard.mjs,
// never a copy: each case pipes a Claude Code or Codex payload into it, the way both hosts call it.
// [B] binding: the REFUSED and ALLOWED lists, re-derived with the hook's PROTECTED line.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

// [B] Repo-relative paths PROTECTED must refuse, and look-alikes it must allow.
const REFUSED = [
  '.env', 'apps/web/.env.local', 'node_modules/left-pad/index.js',
  '.envrc', '.envrc.local', '.env~', '.env-local', '.env_local', 'prod.env', 'secrets.env', 'docker.env',
];
const ALLOWED = [
  '.env.example', 'src/env.ts', 'docs/environment.md', 'scripts/node_modules-audit.md',
  '.env.production.example', 'apps/.env.local.sample', '.env-example', '.env_template', 'foo.env.example',
  'src/config.env.ts', '.environment', '.envoy',
];

const HOOK = fileURLToPath(new URL('../../.claude/hooks/edit-guard.mjs', import.meta.url));
const ROOT = path.resolve(path.dirname(HOOK), '..', '..');
// Imported by its path at run time: the hook exists in the project, never beside this template.
const { PATTERNS, editedPaths, protectedHit } = await import(pathToFileURL(HOOK).href);

const pipe = (payload) => spawnSync(process.execPath, [HOOK], { input: typeof payload === 'string' ? payload : JSON.stringify(payload), encoding: 'utf8' });
const claude = (tool, rel) => ({
  tool_name: tool,
  tool_input: tool === 'NotebookEdit' ? { notebook_path: path.join(ROOT, rel) } : { file_path: path.join(ROOT, rel) },
  cwd: ROOT,
});
const patchOf = (lines) => ['*** Begin Patch', ...lines, '*** End Patch', ''].join('\n');
const codex = (lines, cwd = ROOT) => ({ tool_name: 'apply_patch', tool_input: { command: patchOf(lines) }, cwd });
const PATCHES = (rel) => [[`*** Add File: ${rel}`, '+x'], [`*** Update File: ${rel}`, '@@', '-a', '+b'], [`*** Delete File: ${rel}`], ['*** Update File: README.md', `*** Move to: ${rel}`, '@@', '-a', '+b']];

test('the bound lists agree with PATTERNS, the list the hook checks', () => {
  assert.ok(PATTERNS.length > 0, 'PATTERNS is empty: the hook allows every edit');
  for (const rel of REFUSED) assert.ok(PATTERNS.some((re) => re.test(rel)), `${rel} is in REFUSED but PATTERNS allows it`);
  for (const rel of ALLOWED) assert.ok(!PATTERNS.some((re) => re.test(rel)), `${rel} is in ALLOWED but PATTERNS refuses it`);
});

test('Claude Code: Edit, Write, MultiEdit and NotebookEdit of a protected path are refused through the hook', () => {
  for (const rel of REFUSED) {
    for (const tool of ['Edit', 'Write', 'MultiEdit', 'NotebookEdit']) {
      const r = pipe(claude(tool, rel));
      assert.equal(r.status, 2, `${tool} ${rel}: ${r.stderr}`);
      assert.match(r.stderr, /^BLOCKED \(protected-path\): /);
    }
  }
});

test('Codex: a patch that adds, updates, deletes or moves onto a protected path is refused', () => {
  for (const rel of REFUSED) {
    for (const lines of PATCHES(rel)) assert.equal(pipe(codex(lines)).status, 2, `${lines[0]} -> ${rel}`);
  }
  // one protected file among ordinary ones is enough, and an argv-style array reads the same
  const mixed = ['*** Update File: README.md', '@@', '-a', '+b', `*** Add File: ${REFUSED[0]}`, '+x'];
  assert.equal(pipe(codex(mixed)).status, 2);
  assert.equal(pipe({ tool_name: 'apply_patch', tool_input: { command: ['apply_patch', patchOf(mixed)] }, cwd: ROOT }).status, 2);
});

test('Codex: an indented patch header, spaces or a tab, is read as one', () => {
  for (const rel of REFUSED) {
    for (const indent of ['  ', '\t']) {
      for (const lines of PATCHES(rel)) {
        const indented = lines.map((l) => (l.startsWith('*** ') ? `${indent}${l}` : l));
        const r = pipe(codex(indented));
        assert.equal(r.status, 2, `the indented header ${JSON.stringify(indented.find((l) => l.includes(rel)))} is not refused`);
      }
      // Inside an Update hunk a space-led line is context: a doc that holds a patch example writes only the doc.
      const context = ['*** Update File: README.md', '@@', '-a', '+b', ` *** Add File: ${rel}`, `  *** Delete File: ${rel}`, ` *** Update File: ${rel}`];
      assert.equal(pipe(codex(context)).status, 0, `the context line naming ${rel} in an Update hunk is refused as a header`);
      assert.deepEqual(editedPaths(codex(context)).map((p) => p.rel), ['README.md'], `an Update hunk's context lines are read as headers (${rel})`);
      // A column-0 `***` line ends the hunk: an indented header after it is a header again.
      const after = ['*** Update File: README.md', '@@', '-a', '+b', '*** Add File: docs/x.md', '+x', `${indent}*** Add File: ${rel}`, '+y'];
      assert.equal(pipe(codex(after)).status, 2, `the indented header after an ended Update hunk is not refused (${rel})`);
    }
  }
});

test("Codex: a patch path is read against the call's cwd", () => {
  const sub = path.join(ROOT, 'docs');
  assert.deepEqual(editedPaths(codex([`*** Add File: ../${REFUSED[0]}`, '+x'], sub)).map((p) => p.rel), [REFUSED[0]]);
  assert.equal(pipe(codex([`*** Add File: ../${REFUSED[0]}`, '+x'], sub)).status, 2);
});

test('the look-alikes, other tools and input that does not parse pass', () => {
  for (const rel of ALLOWED) {
    assert.equal(pipe(claude('Write', rel)).status, 0, rel);
    assert.equal(pipe(codex([`*** Add File: ${rel}`, '+x'])).status, 0, rel);
  }
  assert.equal(pipe({ tool_name: 'Bash', tool_input: { command: 'cat .env' } }).status, 0, "a Bash command is the command guard's, not this hook's");
  assert.equal(pipe({ tool_name: 'Edit', tool_input: {} }).status, 0);
  assert.equal(pipe('not json').status, 0);
  assert.equal(pipe('').status, 0);
});

test('case variants are refused too: on a macOS or Windows volume .ENV is .env', () => {
  for (const rel of REFUSED.map((r) => r.toUpperCase())) {
    assert.equal(pipe(claude('Write', rel)).status, 2, rel);
    assert.equal(pipe(codex([`*** Add File: ${rel}`, '+x'])).status, 2, rel);
  }
  for (const rel of ALLOWED.map((r) => r.toUpperCase())) assert.equal(pipe(claude('Write', rel)).status, 0, rel);
});

test('an edit through a link is checked where the write lands, and where it is named', () => {
  const temps = [];
  const tmpRepo = () => {
    const d = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'edit-guard-')));
    temps.push(d);
    return d;
  };
  const write = (rel, root) => ({ tool_name: 'Write', tool_input: { file_path: path.join(root, rel) }, cwd: root });
  // These repos sit outside the hook's root, where it tests absolute paths and a project's anchored
  // pattern never matches: the link cases call protectedHit with the temp repo as root, the function the hook runs.
  const refused = (rel, root) => assert.ok(protectedHit(write(rel, root), root), `${rel} writes a protected path`);
  try {
    REFUSED.forEach((r, i) => {
      const repo = tmpRepo();
      const [top, ...rest] = r.split('/');
      // a link to nothing yet: a write through it creates r
      fs.symlinkSync(r, path.join(repo, `link-${i}.txt`));
      refused(`link-${i}.txt`, repo);
      // a new file under a linked directory
      const viaDir = rest.length > 0 ? `dir-${i}/${rest.join('/')}` : null;
      if (viaDir) {
        fs.mkdirSync(path.join(repo, top));
        fs.symlinkSync(top, path.join(repo, `dir-${i}`), 'dir');
        refused(viaDir, repo);
        assert.deepEqual(editedPaths(write(viaDir, repo), repo).map((p) => p.real), [r]);
      }
      // the same writes once r exists
      fs.mkdirSync(path.dirname(path.join(repo, r)), { recursive: true });
      fs.writeFileSync(path.join(repo, r), 'x\n');
      refused(`link-${i}.txt`, repo);
      if (viaDir) refused(viaDir, repo);
    });
    const repo = tmpRepo();
    fs.symlinkSync('.', path.join(repo, 'here'), 'dir'); // the control: every ALLOWED path, reached through a link
    for (const rel of ALLOWED) {
      assert.equal(protectedHit(write(`here/${rel}`, repo), repo), null, `here/${rel} writes ${rel}, which ALLOWED allows`);
    }
    // the other way round: a protected name that links to an allowed file is still refused by its name
    const other = tmpRepo();
    fs.mkdirSync(path.dirname(path.join(other, REFUSED[0])), { recursive: true });
    fs.mkdirSync(path.dirname(path.join(other, ALLOWED[0])), { recursive: true });
    fs.writeFileSync(path.join(other, ALLOWED[0]), 'x\n');
    fs.symlinkSync(path.join(other, ALLOWED[0]), path.join(other, REFUSED[0]));
    assert.ok(protectedHit(write(REFUSED[0], other), other), `${REFUSED[0]} -> ${ALLOWED[0]} is refused`);
  } finally {
    for (const d of temps) fs.rmSync(d, { recursive: true, force: true });
  }
});

test('a `..` after a link climbs out of where the link leads, as the file system does, not out of the link', () => {
  const repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'edit-guard-')));
  try {
    REFUSED.forEach((r, i) => {
      if (!r.includes('/')) return;
      // jump-<i>/.. is dirname(r) on the disk, though the text reads as the repo root
      fs.mkdirSync(path.join(repo, path.dirname(r), 'sub'), { recursive: true });
      fs.symlinkSync(`${path.dirname(r)}/sub`, path.join(repo, `jump-${i}`), 'dir');
      fs.symlinkSync(`jump-${i}/../${path.basename(r)}`, path.join(repo, `alias-${i}`));
      const write = { tool_name: 'Write', tool_input: { file_path: path.join(repo, `alias-${i}`) }, cwd: repo };
      assert.deepEqual(editedPaths(write, repo).map((p) => p.real), [r]);
      assert.ok(protectedHit(write, repo), `alias-${i} -> jump-${i}/../${path.basename(r)} writes ${r}`);
      assert.ok(protectedHit(codex([`*** Add File: jump-${i}/../${path.basename(r)}`, '+x'], repo), repo), `the patch path jump-${i}/../${path.basename(r)} writes ${r}`);
    });
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

// A temp git repository (its real path) with `harness` as its .agents/harness.json, or none; no global or system git config.
function harnessRepo(harness) {
  const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'edit-guard-top-')));
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith('GIT_')));
  const g = spawnSync('git', ['init', '-q'], { cwd: top, env: { ...env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1' }, encoding: 'utf8' });
  assert.equal(g.status, 0, g.stderr);
  if (harness) {
    fs.mkdirSync(path.join(top, '.agents'));
    fs.writeFileSync(path.join(top, '.agents', 'harness.json'), `${JSON.stringify(harness, null, 2)}\n`);
  }
  return top;
}
const ownPatterns = (list) => ({ schema: 1, project: 'shop', bindings: { 'edit-guard': { PROTECTED: list } } });
// The hook run as a host runs it: spawned in `cwd`, the input's cwd the same, the bindings read from there.
const pipeIn = (cwd, payload) => {
  const env = { ...process.env };
  delete env.HARNESS_BINDINGS;
  delete env.HARNESS_BINDINGS_REF;
  return spawnSync(process.execPath, [HOOK], { cwd, env, input: JSON.stringify({ ...payload, cwd }), encoding: 'utf8' });
};
const writeAt = (top, rel) => ({ tool_name: 'Write', tool_input: { file_path: path.join(top, rel) } });

test("the root is the input cwd's harness repository: its own PROTECTED patterns are refused beside the built-ins", () => {
  const top = harnessRepo(ownPatterns([{ re: '^generated/', flags: '' }]));
  const plain = harnessRepo(null);
  try {
    const gen = pipeIn(top, writeAt(top, 'generated/api.ts'));
    assert.equal(gen.status, 2, gen.stderr);
    assert.match(gen.stderr, /^BLOCKED \(protected-path\): generated\/api\.ts is a path an agent never edits/);
    assert.equal(pipeIn(top, writeAt(top, 'src/a.ts')).status, 0, 'src/a.ts is refused');
    assert.equal(pipeIn(top, writeAt(top, '.env')).status, 2, 'the built-in patterns do not stay');
    const none = pipeIn(plain, writeAt(plain, 'generated/api.ts'));
    assert.equal(none.status, 0, `a repository with no harness.json refuses generated/api.ts: ${none.stderr}`);
  } finally {
    for (const d of [top, plain]) fs.rmSync(d, { recursive: true, force: true });
  }
});

test('a bad PROTECTED entry is dropped, never the guard: the built-ins and the good entries still refuse', () => {
  const top = harnessRepo(ownPatterns(['^generated/', { re: 5 }, { re: '(' }, { re: '^gen2/' }]));
  try {
    for (const [rel, exit] of [['.env', 2], ['gen2/x.ts', 2], ['generated/api.ts', 0]]) {
      const r = pipeIn(top, writeAt(top, rel));
      assert.equal(r.status, exit, `${rel}: ${r.stderr}`);
      if (exit === 2) assert.match(r.stderr, /^BLOCKED \(protected-path\): [^\n]*\n$/, rel);
      else assert.equal(r.stderr, '', rel);
    }
  } finally {
    fs.rmSync(top, { recursive: true, force: true });
  }
});

test('a binding of edit-guard.BUILT_IN changes nothing: both built-ins still refuse', () => {
  const both = harnessRepo({ schema: 1, project: 'shop', bindings: { 'edit-guard': { BUILT_IN: [], PROTECTED: [{ re: '^gen/' }] } } });
  const only = harnessRepo({ schema: 1, project: 'shop', bindings: { 'edit-guard': { BUILT_IN: [] } } });
  try {
    for (const [rel, exit] of [['.env', 2], ['node_modules/x/y.js', 2], ['gen/a.ts', 2], ['src/a.ts', 0]]) {
      const r = pipeIn(both, writeAt(both, rel));
      assert.equal(r.status, exit, `BUILT_IN and PROTECTED bound, ${rel}: ${r.stderr}`);
    }
    for (const rel of ['.env', 'node_modules/x/y.js']) {
      const r = pipeIn(only, writeAt(only, rel));
      assert.equal(r.status, 2, `only BUILT_IN bound, ${rel}: ${r.stderr}`);
    }
  } finally {
    for (const d of [both, only]) fs.rmSync(d, { recursive: true, force: true });
  }
});

test('with no harness.json, PATTERNS is BUILT_IN by source and flags (two entries) and PROTECTED is BUILT_IN', () => {
  const plain = harnessRepo(null);
  try {
    const env = { ...process.env };
    delete env.HARNESS_BINDINGS;
    delete env.HARNESS_BINDINGS_REF;
    const probe = [
      `const g = await import(${JSON.stringify(pathToFileURL(HOOK).href)});`,
      'const shape = (list) => (Array.isArray(list) ? list.map((re) => [re.source, re.flags]) : null);',
      'process.stdout.write(JSON.stringify({ same: g.PROTECTED === g.BUILT_IN, builtIn: shape(g.BUILT_IN), patterns: shape(g.PATTERNS) }));',
    ].join('\n');
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', probe], { cwd: plain, env, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    const got = JSON.parse(r.stdout);
    assert.equal(got.same, true, 'PROTECTED is not BUILT_IN with no harness.json');
    assert.equal(got.builtIn?.length, 2, `BUILT_IN: ${JSON.stringify(got.builtIn)}`);
    assert.deepEqual(got.patterns, got.builtIn, 'PATTERNS is not BUILT_IN with no harness.json');
  } finally {
    fs.rmSync(plain, { recursive: true, force: true });
  }
});

test("a Codex patch from a subdirectory: the root is found up from the input's cwd", () => {
  const top = harnessRepo(ownPatterns([{ re: '^generated/', flags: '' }]));
  const src = path.join(top, 'src');
  fs.mkdirSync(src);
  try {
    const up = pipeIn(src, codex(['*** Add File: ../generated/api.ts', '+x'], src));
    assert.equal(up.status, 2, up.stderr);
    assert.match(up.stderr, /^BLOCKED \(protected-path\): generated\/api\.ts is /);
    // src/generated/api.ts, which ^generated/ does not match
    const here = pipeIn(src, codex(['*** Add File: generated/api.ts', '+x'], src));
    assert.equal(here.status, 0, here.stderr);
  } finally {
    fs.rmSync(top, { recursive: true, force: true });
  }
});
