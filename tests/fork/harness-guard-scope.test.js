/**
 * Tests for the checkout scope and Branch-cell matching of the shipped commit guard
 * (skills/harness-bootstrap/templates/harness-guard.sh), its four cases as shipped, and the
 * guards' template text: the edit guard's header and the v6 bindings upgrade.md names.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..', '..');
const GUARD = process.env.GUARD_UNDER_TEST
  || path.join(ROOT, 'skills', 'harness-bootstrap', 'templates', 'harness-guard.sh');
// GUARD_SHELL=/bin/dash runs the whole suite with the hook executed by that shell.
const GUARD_SHELL = process.env.GUARD_SHELL || '/bin/sh';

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

/**
 * Hermetic env for every git spawn. git sets GIT_DIR and GIT_INDEX_FILE inside hooks, so a
 * suite run from a hook would otherwise write into the parent repository.
 */
function gitEnv(extra = {}) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key];
  return { ...env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1', ...extra };
}

function git(cwd, args, extra = {}) {
  return spawnSync('git', args, { cwd, encoding: 'utf8', env: gitEnv(), ...extra });
}

/** The shipped guard with its SCOPE binding line (and, when given, its ID_PATTERN line) replaced. */
function guardText(scope, { idPattern } = {}) {
  const text = fs.readFileSync(GUARD, 'utf8').replace(/^#!.*\n/, `#!${GUARD_SHELL}\n`);
  let out = text.replace(/^SCOPE="[^"]*"/m, `SCOPE="${scope}"`);
  assert.ok(out.includes(`SCOPE="${scope}"`), 'SCOPE binding substituted');
  if (idPattern !== undefined) {
    out = out.replace(/^ID_PATTERN='[^']*'/m, `ID_PATTERN='${idPattern}'`);
    assert.ok(out.includes(`ID_PATTERN='${idPattern}'`), 'ID_PATTERN binding substituted');
  }
  return out;
}

function guardedRepo(guard, { tracked = false } = {}) {
  const dir = tmp('harness-scope-');
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'user.email', 'test@example.com']);
  git(dir, ['config', 'user.name', 'test']);
  git(dir, ['config', 'commit.gpgsign', 'false']);
  fs.mkdirSync(path.join(dir, '.githooks'));
  fs.mkdirSync(path.join(dir, '.claude'));
  fs.writeFileSync(path.join(dir, '.githooks', 'pre-commit'), guard, { mode: 0o755 });
  git(dir, ['config', 'core.hooksPath', '.githooks']);
  fs.writeFileSync(path.join(dir, '.gitignore'), `${tracked ? '' : '.claude/registry.md\n'}.worktrees/\n`);
  setRegistry(dir, '');
  git(dir, ['add', '-A']);
  const init = git(dir, ['commit', '-qm', 'init']);
  assert.strictEqual(init.status, 0, `init commit failed: ${init.stderr}`);
  return dir;
}

const WT_HEADER = '| # | Task | Step | Branch | Worktree | Claimed (UTC) |';
const PLAIN_HEADER = '| # | Task | Step | Branch | Claimed (UTC) |';

function setRegistry(dir, rows, header = PLAIN_HEADER) {
  const sep = `|${header.split('|').slice(1, -1).map(() => '---').join('|')}|`;
  fs.writeFileSync(
    path.join(dir, '.claude', 'registry.md'),
    ['# Registry', '<!-- harness:active -->', header, sep, '| 0 | mainline | | | |', rows, '<!-- /harness:active -->', ''].join('\n')
  );
}

/** Section lines written as given: no header, separator or row 0 added. */
function setRegistryRaw(dir, lines, eol = '\n') {
  fs.writeFileSync(
    path.join(dir, '.claude', 'registry.md'),
    ['# Registry', '<!-- harness:active -->', ...lines, '<!-- /harness:active -->', ''].join(eol)
  );
}

/** Markers around the data rows only: `above` (header, separator) sits outside the section. */
function setRegistryAround(dir, above, inside) {
  fs.writeFileSync(
    path.join(dir, '.claude', 'registry.md'),
    ['# Registry', ...above, '<!-- harness:active -->', ...inside, '<!-- /harness:active -->', ''].join('\n')
  );
}

const PARKED_HEADER = '| Unit | Gate | Parked (UTC) | Branch | Worktree | Cards |';

/** The registry with the parked section after the active one (reference/commit-guard.md): `active` and `parked` are data rows. */
function setRegistryParked(dir, active, parked) {
  const sep = (header) => `|${header.split('|').slice(1, -1).map(() => '---').join('|')}|`;
  fs.writeFileSync(
    path.join(dir, '.claude', 'registry.md'),
    [
      '# Registry', '<!-- harness:active -->', WT_HEADER, sep(WT_HEADER), '| 0 | mainline, never claimed | | | main | |', active, '<!-- /harness:active -->',
      '', '<!-- harness:parked -->', PARKED_HEADER, sep(PARKED_HEADER), parked, '<!-- /harness:parked -->', '',
    ].join('\n')
  );
}

function addWorktree(dir, rel, branch) {
  const target = path.resolve(dir, rel);
  const result = git(dir, ['worktree', 'add', '-q', target, '-b', branch]);
  assert.strictEqual(result.status, 0, `worktree add failed: ${result.stderr}`);
  return fs.realpathSync(target);
}

/** A detached linked worktree at `rel`: a checkout git lists, holding no branch. */
function addDetached(dir, rel) {
  const result = git(dir, ['worktree', 'add', '-q', '--detach', path.resolve(dir, rel)]);
  assert.strictEqual(result.status, 0, `worktree add --detach failed: ${result.stderr}`);
}

function tryCommit(dir) {
  fs.appendFileSync(path.join(dir, 'work.txt'), 'x\n');
  git(dir, ['add', 'work.txt']);
  const result = git(dir, ['commit', '-qm', 'work']);
  if (result.status !== 0) git(dir, ['reset', '-q']);
  return result;
}

function cleanup(dir, ...extra) {
  git(dir, ['worktree', 'prune']);
  for (const p of [dir, ...extra]) fs.rmSync(p, { recursive: true, force: true });
}

function assertAllowed(result) {
  assert.strictEqual(result.status, 0, `expected allow, got ${result.status}: ${result.stderr.trim()}`);
}

function assertRefused(result, pattern) {
  assert.notStrictEqual(result.status, 0, 'expected refuse, commit went through');
  assert.match(result.stderr, /harness guard: REFUSE/);
  if (pattern) assert.match(result.stderr, pattern);
}

const hasGit = spawnSync('git', ['--version'], { env: gitEnv() }).status === 0;

// Row locking the linked worktree .worktrees/fix-a, no matching branch on main.
const ROW_FIX_A = '| 1 | `fix-a` | 1 | fix/a | `.worktrees/fix-a` | 2026-10-09T10:00Z |';

/** Case 1's setup: main checkout on main, a held row whose Worktree is a real linked worktree. */
function case1Setup() {
  const dir = guardedRepo(guardText('checkout'));
  addWorktree(dir, '.worktrees/fix-a', 'fix/a');
  setRegistry(dir, ROW_FIX_A, WT_HEADER);
  return dir;
}

console.log('\nharness guard: checkout scope and Branch-cell matching (the shipped file)');

if (!hasGit) {
  console.log('  - skipped: git is not available');
} else {
  test('checkout scope: main commit allowed while the only held row locks .worktrees/fix-a', () => {
    const dir = case1Setup();
    try { assertAllowed(tryCommit(dir)); } finally { cleanup(dir); }
  });

  test('checkout scope: main commit refused while a held row has Worktree main', () => {
    const dir = guardedRepo(guardText('checkout'));
    try {
      setRegistry(dir, '| 1 | `fix-b` | 1 | fix/b | main | 2026-10-09T10:00Z |', WT_HEADER);
      assertRefused(tryCommit(dir), /not the task branch|not its task branch/);
    } finally { cleanup(dir); }
  });

  test('checkout scope: linked worktree on id-less fix/login commits via its Branch cell and Worktree', () => {
    const dir = guardedRepo(guardText('checkout'));
    try {
      const wt = addWorktree(dir, '.worktrees/fix-login', 'fix/login');
      setRegistry(dir, '| 1 | `fix-login` | 1 | `fix/login` | `.worktrees/fix-login` · 2 files | 2026-10-09T10:00Z |', WT_HEADER);
      assertAllowed(tryCommit(wt));
    } finally { cleanup(dir); }
  });

  test('checkout scope: linked worktree with no row is not blocked by a row locking another worktree', () => {
    const dir = guardedRepo(guardText('checkout'));
    try {
      addWorktree(dir, '.worktrees/fix-a', 'fix/a');
      const other = addWorktree(dir, '.worktrees/fix-other', 'fix/other');
      setRegistry(dir, ROW_FIX_A, WT_HEADER);
      assertAllowed(tryCommit(other));
    } finally { cleanup(dir); }
  });

  test('checkout scope: row for the branch that locks another checkout refuses with "locks ... not this checkout"', () => {
    const dir = guardedRepo(guardText('checkout'));
    try {
      git(dir, ['switch', '-qc', 'fix/login']);
      addDetached(dir, '.worktrees/elsewhere');
      setRegistry(dir, '| 1 | `fix-login` | 1 | fix/login | `.worktrees/elsewhere` | 2026-10-09T10:00Z |', WT_HEADER);
      const result = tryCommit(dir);
      assertRefused(result, /row for fix\/login locks .*elsewhere, not this checkout/);
    } finally { cleanup(dir); }
  });

  test('checkout scope: a Worktree cell that does not resolve refuses every commit, naming the cell (fail closed)', () => {
    const dir = guardedRepo(guardText('checkout'));
    try {
      setRegistry(dir, '| 1 | `fix-login` | 1 | fix/login | `.worktrees/gone` | 2026-10-09T10:00Z |', WT_HEADER);
      assertRefused(tryCommit(dir), /row for fix\/login names Worktree '\.worktrees\/gone', which does not resolve: fix the cell in \.claude\/registry\.md/);
      fs.mkdirSync(path.join(dir, '.worktrees', 'gone'), { recursive: true });
      // a directory that exists but is no checkout still locks nothing: refused, naming git's list
      assertRefused(tryCommit(dir), /row for fix\/login names Worktree '\.worktrees\/gone', which is no checkout of this repository \(git worktree list\): fix the cell/);
      fs.rmSync(path.join(dir, '.worktrees', 'gone'), { recursive: true });
      addDetached(dir, '.worktrees/gone');
      assertAllowed(tryCommit(dir)); // a real checkout: it locks that one and not the main one
    } finally { cleanup(dir); }
  });

  test('checkout scope: a Worktree cell naming the worktrees parent directory refuses (it is no checkout)', () => {
    const dir = guardedRepo(guardText('checkout'));
    try {
      const wt = addWorktree(dir, '.worktrees/fix-a', 'fix/a');
      setRegistry(dir, '| 1 | `fix-a` | 1 | fix/a | `.worktrees` | 2026-10-09T10:00Z |', WT_HEADER);
      assertRefused(tryCommit(dir), /names Worktree '\.worktrees', which is no checkout/);
      assertRefused(tryCommit(wt), /names Worktree '\.worktrees', which is no checkout/);
    } finally { cleanup(dir); }
  });

  for (const scope of ['repo', 'checkout']) {
    test(`${scope} scope: task-id branch with no row is refused`, () => {
      const dir = guardedRepo(guardText(scope));
      try {
        git(dir, ['switch', '-qc', 'task/T-AB-12-x']);
        setRegistry(dir, '', scope === 'checkout' ? WT_HEADER : PLAIN_HEADER);
        assertRefused(tryCommit(dir), /Claim the lock first/);
      } finally { cleanup(dir); }
    });
  }

  test('repo scope: the checkout-scope setup is refused (one lock for the whole clone)', () => {
    const dir = guardedRepo(guardText('repo'));
    try {
      addWorktree(dir, '.worktrees/fix-a', 'fix/a');
      setRegistry(dir, ROW_FIX_A, WT_HEADER);
      assertRefused(tryCommit(dir));
    } finally { cleanup(dir); }
  });

  test('repo scope: id-less branch fix/login matching a held row Branch cell is allowed', () => {
    const dir = guardedRepo(guardText('repo'));
    try {
      git(dir, ['switch', '-qc', 'fix/login']);
      setRegistry(dir, '| 1 | `fix-login` | 1 | `fix/login` | 2026-10-09T10:00Z |');
      assertAllowed(tryCommit(dir));
    } finally { cleanup(dir); }
  });

  test('checkout scope: a registry without a Worktree column locks the main checkout', () => {
    const dir = guardedRepo(guardText('checkout'));
    try {
      setRegistry(dir, '| 1 | `fix-c` | 1 | fix/c | 2026-10-09T10:00Z |');
      assertRefused(tryCommit(dir));
      setRegistry(dir, '');
      assertAllowed(tryCommit(dir));
    } finally { cleanup(dir); }
  });

  // ---- Branch column: the branch name matches only that column's cell ----
  const BASE_HEADER = '| # | Task | Step | Branch | Base | Claimed (UTC) |';
  for (const scope of ['repo', 'checkout']) {
    test(`${scope} scope: a Base cell equal to main does not let a mainline commit through`, () => {
      const dir = guardedRepo(guardText(scope));
      try {
        setRegistry(dir, '| 1 | T-AB-12 | 1 | task/T-AB-12-x | main | 2026-10-09T10:00Z |', BASE_HEADER);
        assertRefused(tryCommit(dir), /not its task branch/);
      } finally { cleanup(dir); }
    });

    test(`${scope} scope: a branch named like a Task cell does not match that row`, () => {
      const dir = guardedRepo(guardText(scope));
      try {
        git(dir, ['switch', '-qc', 'login']);
        setRegistry(dir, '| 1 | login | 1 | fix/login | 2026-10-09T10:00Z |');
        assertRefused(tryCommit(dir), /not its task branch/);
      } finally { cleanup(dir); }
    });
  }

  test('a registry with no Branch column still matches the branch name against any other cell', () => {
    const dir = guardedRepo(guardText('repo'));
    try {
      git(dir, ['switch', '-qc', 'fix/login']);
      setRegistry(dir, '| 1 | `fix/login` | 1 | 2026-10-09T10:00Z |', '| # | Name | Step | Claimed (UTC) |');
      assertAllowed(tryCommit(dir));
    } finally { cleanup(dir); }
  });

  // ---- Worktree placeholders lock the main checkout like an empty cell ----
  for (const cell of ['-', '—', 'n/a', 'N/A', 'none', 'None']) {
    test(`checkout scope: Worktree placeholder '${cell}' locks the main checkout`, () => {
      const dir = guardedRepo(guardText('checkout'));
      try {
        setRegistry(dir, `| 1 | fix-b | 1 | fix/b | ${cell} | 2026-10-09T10:00Z |`, WT_HEADER);
        assertRefused(tryCommit(dir), /not its task branch/);
      } finally { cleanup(dir); }
    });
  }

  // ---- Worktree cells are compared as physical paths ----
  const wtSpecs = [
    ['a sibling worktree given as ../<name>', (dir) => {
      const sib = `${dir}-sib`;
      const wt = addWorktree(dir, sib, 'fix/x');
      return { cell: `../${path.basename(sib)}`, wt, extra: [sib] };
    }],
    ['a ./ prefix and a trailing slash', (dir) => {
      const wt = addWorktree(dir, '.worktrees/x', 'fix/x');
      return { cell: './.worktrees/x/', wt, extra: [] };
    }],
    ['an absolute path reached through a symlink', (dir) => {
      const wt = addWorktree(dir, '.worktrees/x', 'fix/x');
      const link = `${dir}-link`;
      fs.symlinkSync(dir, link);
      return { cell: `${link}/.worktrees/x`, wt, extra: [link] };
    }],
  ];
  function wtScenario(spec, ownerBranch, dirScope = 'checkout', mutate = (t) => t) {
    const dir = guardedRepo(mutate(guardText(dirScope)));
    const { cell, wt, extra } = spec(dir);
    const other = addWorktree(dir, '.worktrees/other', 'fix/other');
    setRegistry(dir, `| 1 | job | 1 | ${ownerBranch} | ${cell} | 2026-10-09T10:00Z |`, WT_HEADER);
    return { dir, other, wt, extra };
  }
  for (const [label, spec] of wtSpecs) {
    test(`checkout scope: ${label} -> allowed from the worktree it names, refused from the wrong one`, () => {
      const right = wtScenario(spec, 'fix/x');
      try {
        assertAllowed(tryCommit(right.wt));
      } finally { cleanup(right.dir, ...right.extra); }
      const wrong = wtScenario(spec, 'fix/other');
      try {
        assertRefused(tryCommit(wrong.other), /row for fix\/other locks .*, not this checkout/);
      } finally { cleanup(wrong.dir, ...wrong.extra); }
    });
  }

  test('checkout scope: a Worktree cell like `x`·2 files (no space before the dot) names that path', () => {
    const dir = guardedRepo(guardText('checkout'));
    try {
      const wt = addWorktree(dir, '.worktrees/x', 'fix/x');
      setRegistry(dir, '| 1 | job | 1 | fix/x | `.worktrees/x`·2 files | 2026-10-09T10:00Z |', WT_HEADER);
      assertAllowed(tryCommit(wt));
    } finally { cleanup(dir); }
  });

  // ---- The header is the row directly above a separator row ----
  for (const scope of ['repo', 'checkout']) {
    test(`${scope} scope: a section with data rows only (no separator) treats every numbered row as held`, () => {
      const dir = guardedRepo(guardText(scope));
      try {
        setRegistryRaw(dir, ['| 1 | T-AB-12 | 1 | task/T-AB-12-x | 2026-10-09T10:00Z |']);
        assertRefused(tryCommit(dir), /not its task branch/);
      } finally { cleanup(dir); }
    });
  }

  // ---- Markers around the data rows only: the table header sits right above the begin marker ----
  const HL_ROW = '| 1 | T-AB-12 | 1 | task/T-AB-12-x | main | t |';
  const aboveOf = (header) => [header, `|${header.split('|').slice(1, -1).map(() => '---').join('|')}|`];
  for (const scope of ['repo', 'checkout']) {
    for (const [label, header] of [['Base', BASE_HEADER], ['Worktree', WT_HEADER]]) {
      test(`${scope} scope: header above the markers, a ${label} cell main refuses a mainline commit`, () => {
        const dir = guardedRepo(guardText(scope));
        try {
          setRegistryAround(dir, aboveOf(header), [HL_ROW]);
          assertRefused(tryCommit(dir), /not its task branch/);
          git(dir, ['switch', '-qc', 'task/T-AB-12-x']);
          assertAllowed(tryCommit(dir));
        } finally { cleanup(dir); }
      });
    }
  }

  // ---- Rows without a trailing pipe (valid GFM) keep their last cell ----
  test('checkout scope: a Worktree column in last position, rows without a trailing pipe', () => {
    const dir = guardedRepo(guardText('checkout'));
    try {
      const wt = addWorktree(dir, '.worktrees/fix-a', 'fix/a');
      setRegistryRaw(dir, [
        '| # | Task | Branch | Worktree',
        '|---|---|---|---',
        '| 0 | mainline | |',
        '| 1 | fix-a | fix/a | .worktrees/fix-a',
      ]);
      assertAllowed(tryCommit(dir));
      assertAllowed(tryCommit(wt));
      setRegistryRaw(dir, ['| # | Task | Branch | Worktree', '|---|---|---|---', '| 1 | fix-b | fix/b | main']);
      assertRefused(tryCommit(dir), /not its task branch/);
    } finally { cleanup(dir); }
  });

  // ---- CRLF registries (written on Windows) keep their last cell ----
  test('a CRLF registry: a last-position Worktree cell and a last-position Branch cell still match', () => {
    const dir = guardedRepo(guardText('checkout'));
    try {
      setRegistryRaw(dir, ['| # | Task | Branch | Worktree', '|---|---|---|---', '| 0 | mainline | |', '| 1 | fix-b | fix/b | main'], '\r\n');
      assertRefused(tryCommit(dir), /not its task branch/);
      fs.writeFileSync(path.join(dir, '.githooks', 'pre-commit'), guardText('repo'), { mode: 0o755 });
      git(dir, ['switch', '-qc', 'fix/login']);
      setRegistryRaw(dir, ['| # | Task | Branch', '|---|---|---', '| 1 | fix-login | fix/login'], '\r\n');
      assertAllowed(tryCommit(dir));
    } finally { cleanup(dir); }
  });

  // ---- A Worktree cell is a path, never a name match ----
  test('a Worktree cell equal to the branch name is not a match (no Branch column)', () => {
    const header = '| # | Task | Worktree | Claimed (UTC) |';
    const row = '| 1 | job | fix/login | 2026-10-09T10:00Z |';
    const dir = guardedRepo(guardText('checkout'));
    const repoDir = guardedRepo(guardText('repo'));
    try {
      git(dir, ['switch', '-qc', 'fix/login']);
      addDetached(dir, 'fix/login');
      setRegistry(dir, row, header);
      assertAllowed(tryCommit(dir)); // the row locks another path, not this checkout
      git(repoDir, ['switch', '-qc', 'fix/login']);
      setRegistry(repoDir, row, header);
      assertRefused(tryCommit(repoDir), /not its task branch/); // unmatched: refused while a row is held
    } finally { cleanup(dir, repoDir); }
  });

  // ---- The current checkout is compared physically even when git reports a symlinked path ----
  test('the current checkout is resolved physically when rev-parse --show-toplevel returns a symlink', () => {
    const dir = guardedRepo(guardText('checkout'));
    const link = `${dir}-link`;
    const shimDir = tmp('harness-shim-');
    try {
      const wt = addWorktree(dir, '.worktrees/x', 'fix/x');
      fs.symlinkSync(dir, link);
      setRegistry(dir, '| 1 | job | 1 | fix/x | `.worktrees/x` | 2026-10-09T10:00Z |', WT_HEADER);
      const realGit = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
      fs.writeFileSync(path.join(shimDir, 'git'), [
        '#!/bin/sh',
        'if [ "$1" = rev-parse ] && [ "$2" = --show-toplevel ]; then printf "%s\\n" "$SHIM_TOP"; exit 0; fi',
        'exec "$SHIM_REAL_GIT" "$@"',
        '',
      ].join('\n'), { mode: 0o755 });
      const result = spawnSync(GUARD_SHELL, [path.join(dir, '.githooks', 'pre-commit')], {
        cwd: wt,
        encoding: 'utf8',
        env: gitEnv({
          PATH: `${shimDir}${path.delimiter}${process.env.PATH}`,
          SHIM_TOP: `${link}/.worktrees/x`,
          SHIM_REAL_GIT: realGit,
        }),
      });
      assertAllowed(result);
    } finally { cleanup(dir, link, shimDir); }
  });

  // ---- A tracked registry: the release commit is the only commit allowed without a row ----
  test('checkout scope: a tracked registry allows a commit that only removes this task row', () => {
    const dir = guardedRepo(guardText('checkout'), { tracked: true });
    try {
      git(dir, ['switch', '-qc', 'task/T-AB-12-x']);
      setRegistry(dir, '| 1 | T-AB-12 | 1 | task/T-AB-12-x | main | 2026-10-09T10:00Z |', WT_HEADER);
      git(dir, ['add', '.claude/registry.md']);
      assertAllowed(git(dir, ['commit', '-qm', 'claim']));
      setRegistry(dir, '', WT_HEADER);
      fs.appendFileSync(path.join(dir, 'work.txt'), 'x\n');
      git(dir, ['add', '.claude/registry.md', 'work.txt']);
      assertRefused(git(dir, ['commit', '-qm', 'release and work']), /Claim the lock first/);
      git(dir, ['reset', '-q', 'work.txt']);
      assertAllowed(git(dir, ['commit', '-qm', 'release']));
    } finally { cleanup(dir); }
  });

  // ---- Task ids match case-insensitively: ids are uppercase, branches conventionally lowercase ----
  for (const scope of ['repo', 'checkout']) {
    const header = scope === 'checkout' ? WT_HEADER : PLAIN_HEADER;
    const row = scope === 'checkout'
      ? '| 1 | P2-20 | 1 | seg/other | main | 2026-10-09T10:00Z |'
      : '| 1 | P2-20 | 1 | seg/other | 2026-10-09T10:00Z |';
    test(`${scope} scope: lowercase branch task/p2-20 owns the row whose Task cell is P2-20`, () => {
      const dir = guardedRepo(guardText(scope));
      try {
        setRegistry(dir, row, header);
        assertRefused(tryCommit(dir), /not its task branch/); // the mainline stays refused while held
        git(dir, ['switch', '-qc', 'task/p2-20']);
        assertAllowed(tryCommit(dir));
        git(dir, ['switch', '-qc', 'task/p2-21']);
        assertRefused(tryCommit(dir), /Claim the lock first/); // another lowercase id: no row
      } finally { cleanup(dir); }
    });
  }

  test('a suffixed id (T-SEC-030b) matches from a lowercase or mixed-case branch', () => {
    const dir = guardedRepo(guardText('repo'));
    try {
      setRegistry(dir, '| 1 | T-SEC-030b | 1 | seg/other | 2026-10-09T10:00Z |');
      for (const branch of ['task/t-sec-030b-x', 'task/T-Sec-030b-y']) {
        git(dir, ['switch', '-qc', branch]);
        assertAllowed(tryCommit(dir));
        git(dir, ['switch', '-q', 'main']);
      }
    } finally { cleanup(dir); }
  });

  // ---- Dotted ids (EP-27.01): the default pattern cuts them; the bound one owns the row ----
  test('dotted ids: the default pattern cuts EP-27.01 and refuses its owner; EP-[0-9]+\\.[0-9]+ allows it', () => {
    const row = '| 1 | EP-27.01 | 1 | seg/other | 2026-10-19T09:00Z |'; // Branch cell elsewhere: only the id can match
    const cut = guardedRepo(guardText('repo'));
    try {
      setRegistry(cut, row);
      git(cut, ['switch', '-qc', 'ep-27.01-contract']);
      assertRefused(tryCommit(cut)); // EP-27 holds no row: why the id self-test exists
    } finally { cleanup(cut); }
    const dir = guardedRepo(guardText('repo', { idPattern: 'EP-[0-9]+\\.[0-9]+' }));
    try {
      setRegistry(dir, row);
      assertRefused(tryCommit(dir), /not its task branch/);
      git(dir, ['switch', '-qc', 'ep-27.01-contract']);
      assertAllowed(tryCommit(dir));
      git(dir, ['switch', '-qc', 'ep-27.02-mock']);
      assertRefused(tryCommit(dir), /Claim the lock first/); // a neighbouring dotted id: no row
    } finally { cleanup(dir); }
  });

  test('a tracked registry: the release commit on a lowercase branch is allowed, other commits are not', () => {
    const dir = guardedRepo(guardText('repo'), { tracked: true });
    try {
      git(dir, ['switch', '-qc', 'task/p2-20']);
      setRegistry(dir, '| 1 | P2-20 | 1 | seg/other | 2026-10-09T10:00Z |');
      git(dir, ['add', '.claude/registry.md']);
      assertAllowed(git(dir, ['commit', '-qm', 'claim']));
      setRegistry(dir, '');
      fs.appendFileSync(path.join(dir, 'work.txt'), 'x\n');
      git(dir, ['add', '.claude/registry.md', 'work.txt']);
      assertRefused(git(dir, ['commit', '-qm', 'release and work']), /Claim the lock first/);
      git(dir, ['reset', '-q', 'work.txt']);
      assertAllowed(git(dir, ['commit', '-qm', 'release']));
    } finally { cleanup(dir); }
  });

  test('mutation: matching the id without uppercasing the branch refuses the lowercase owner', () => {
    const from = "tr '[:lower:]' '[:upper:]' | grep -oE";
    assert.ok(fs.readFileSync(GUARD, 'utf8').includes(from), 'the uppercasing exists in the shipped file');
    const mutant = guardText('repo').replace(from, 'grep -oE');
    assert.ok(!mutant.includes(from), 'replacement applied');
    const dir = guardedRepo(mutant);
    try {
      setRegistry(dir, '| 1 | P2-20 | 1 | seg/other | 2026-10-09T10:00Z |');
      git(dir, ['switch', '-qc', 'task/p2-20']);
      assertRefused(tryCommit(dir));
    } finally { cleanup(dir); }
  });

  // ---- Change mode: ID_PATTERN='' means no id matching; plan mode keeps the plan's id shape ----
  for (const scope of ['repo', 'checkout']) {
    const header = scope === 'checkout' ? WT_HEADER : PLAIN_HEADER;
    const cell = (v) => (scope === 'checkout' ? `| 1 | job | 1 | ${v} | main | 2026-10-09T10:00Z |` : `| 1 | job | 1 | ${v} | 2026-10-09T10:00Z |`);
    test(`${scope} scope: plan-mode pattern reads fix/UTF-8-bom as a task id and refuses it with no row`, () => {
      const dir = guardedRepo(guardText(scope));
      try {
        git(dir, ['switch', '-qc', 'fix/UTF-8-bom']);
        assertRefused(tryCommit(dir), /carries UTF-8, which holds no row/);
      } finally { cleanup(dir); }
    });

    test(`${scope} scope: empty ID_PATTERN allows fix/UTF-8-bom with no row held`, () => {
      const dir = guardedRepo(guardText(scope, { idPattern: '' }));
      try {
        git(dir, ['switch', '-qc', 'fix/UTF-8-bom']);
        setRegistry(dir, '', header);
        assertAllowed(tryCommit(dir));
      } finally { cleanup(dir); }
    });

    test(`${scope} scope: empty ID_PATTERN matches a row by its Branch cell only`, () => {
      const dir = guardedRepo(guardText(scope, { idPattern: '' }));
      try {
        git(dir, ['switch', '-qc', 'fix/UTF-8-bom']);
        setRegistry(dir, cell('fix/UTF-8-bom'), header);
        assertAllowed(tryCommit(dir)); // its own row
        setRegistry(dir, cell('fix/other'), header);
        assertRefused(tryCommit(dir), /not its task branch/); // another unit's row is held
        git(dir, ['switch', '-q', 'main']);
        assertRefused(tryCommit(dir), /not its task branch/); // the mainline is still locked
      } finally { cleanup(dir); }
    });

    test(`${scope} scope: empty ID_PATTERN does not let an id-shaped Task cell claim a row`, () => {
      const dir = guardedRepo(guardText(scope, { idPattern: '' }));
      try {
        git(dir, ['switch', '-qc', 'fix/UTF-8-bom']);
        setRegistry(dir, scope === 'checkout'
          ? '| 1 | UTF-8 | 1 | fix/other | main | 2026-10-09T10:00Z |'
          : '| 1 | UTF-8 | 1 | fix/other | 2026-10-09T10:00Z |', header);
        assertRefused(tryCommit(dir), /not its task branch/);
      } finally { cleanup(dir); }
    });
  }

  // ---- Merges: a --no-ff merge runs pre-merge-commit, not pre-commit ----
  function installMergeHook(dir, guard) {
    fs.writeFileSync(path.join(dir, '.githooks', 'pre-merge-commit'), guard, { mode: 0o755 });
  }
  /** feature branch with one commit, then back on main; the registry is not written yet. */
  function featureBranch(dir) {
    git(dir, ['switch', '-qc', 'feature']);
    fs.writeFileSync(path.join(dir, 'feature.txt'), 'f\n');
    git(dir, ['add', 'feature.txt']);
    assertAllowed(git(dir, ['commit', '-qm', 'feature work']));
    git(dir, ['switch', '-q', 'main']);
  }
  const mergeFeature = (dir) => git(dir, ['merge', '--no-ff', '-m', 'merge feature', 'feature']);

  for (const scope of ['repo', 'checkout']) {
    const header = scope === 'checkout' ? WT_HEADER : PLAIN_HEADER;
    const held = scope === 'checkout'
      ? '| 1 | T-AB-12 | 1 | task/T-AB-12-x | main | 2026-10-09T10:00Z |'
      : '| 1 | T-AB-12 | 1 | task/T-AB-12-x | 2026-10-09T10:00Z |';
    test(`${scope} scope: installed as pre-commit only, a no-ff merge goes through while a row is held (why pre-merge-commit is needed)`, () => {
      const dir = guardedRepo(guardText(scope));
      try {
        featureBranch(dir);
        setRegistry(dir, held, header);
        assertAllowed(mergeFeature(dir));
      } finally { cleanup(dir); }
    });

    test(`${scope} scope: installed as pre-merge-commit too, a no-ff merge into main is refused while a row is held, allowed after release`, () => {
      const guard = guardText(scope);
      const dir = guardedRepo(guard);
      installMergeHook(dir, guard);
      try {
        featureBranch(dir);
        setRegistry(dir, held, header);
        assertRefused(mergeFeature(dir), /not its task branch/);
        git(dir, ['merge', '--abort']);
        git(dir, ['reset', '-q', '--hard']);
        setRegistry(dir, '', header); // land order: release, then merge
        assertAllowed(mergeFeature(dir));
        assert.ok(fs.existsSync(path.join(dir, 'feature.txt')), 'the merge landed');
      } finally { cleanup(dir); }
    });
  }

  // ---- Merging a branch whose row is still held: refused in either scope (land order: release first) ----
  /** Checkout scope, both hooks; task/p2-20 in the linked worktree .worktrees/held with one commit to `file`. */
  function heldBranchSetup(file = 'held.txt') {
    const guard = guardText('checkout');
    const dir = guardedRepo(guard);
    installMergeHook(dir, guard);
    const wt = addWorktree(dir, '.worktrees/held', 'task/p2-20');
    fs.writeFileSync(path.join(wt, file), 'held\n');
    git(wt, ['add', file]);
    assertAllowed(git(wt, ['commit', '-qm', 'held work', '--no-verify'])); // set-up: before its row is written
    return { dir, wt };
  }
  const HELD_ROWS = [
    ['its Branch cell', '| 1 | P2-20 | 2 | task/p2-20 | `.worktrees/held` | 2026-10-09T10:00Z |'],
    ['the task id the merged name carries', '| 1 | P2-20 | 2 | seg/other | `.worktrees/held` | 2026-10-09T10:00Z |'],
  ];
  const mergeHeld = (dir) => git(dir, ['merge', '--no-ff', '-m', 'merge task/p2-20', 'task/p2-20']);
  const STILL_HELD = /merging 'task\/p2-20', which still holds a row in \.claude\/registry\.md.*release its row first/;

  for (const [label, row] of HELD_ROWS) {
    test(`checkout scope: a clean --no-ff merge of a branch whose row is held (matched by ${label}) is refused by pre-merge-commit; released, it merges`, () => {
      const { dir } = heldBranchSetup();
      try {
        setRegistry(dir, row, WT_HEADER);
        assertAllowed(tryCommit(dir)); // the row locks .worktrees/held, not the main checkout
        assertRefused(mergeHeld(dir), STILL_HELD);
        git(dir, ['merge', '--abort']);
        setRegistry(dir, '', WT_HEADER);
        assertAllowed(mergeHeld(dir));
        assert.ok(fs.existsSync(path.join(dir, 'held.txt')), 'the merge landed');
      } finally { cleanup(dir); }
    });
  }

  /** A conflicted merge of `branch` into main, resolved and staged: the commit that concludes it runs pre-commit. */
  function conflictedMerge(dir, branch) {
    fs.writeFileSync(path.join(dir, 'work.txt'), 'main\n');
    git(dir, ['add', 'work.txt']);
    assertAllowed(git(dir, ['commit', '-qm', 'main work']));
    const m = git(dir, ['merge', '--no-ff', '-m', `merge ${branch}`, branch]);
    assert.notStrictEqual(m.status, 0, 'the merge conflicts');
    assert.ok(fs.existsSync(path.join(dir, '.git', 'MERGE_HEAD')), 'the merge is in progress');
    fs.writeFileSync(path.join(dir, 'work.txt'), 'resolved\n');
    git(dir, ['add', 'work.txt']);
  }

  test('checkout scope: a conflicted merge of a branch whose row is held, concluded with git commit, is refused (MERGE_HEAD, no reflog action); released, it commits', () => {
    const { dir } = heldBranchSetup('work.txt');
    try {
      setRegistry(dir, HELD_ROWS[0][1], WT_HEADER);
      conflictedMerge(dir, 'task/p2-20');
      assertRefused(git(dir, ['commit', '-qm', 'conclude merge']), /merging 'task\/p2-20', which still holds a row.*release its row first/);
      setRegistry(dir, '', WT_HEADER);
      assertAllowed(git(dir, ['commit', '-qm', 'conclude merge']));
      assert.ok(!fs.existsSync(path.join(dir, '.git', 'MERGE_HEAD')), 'the merge is concluded');
    } finally { cleanup(dir); }
  });

  test('checkout scope: merging a branch that holds no row goes through, clean or concluded with git commit, while another branch holds one', () => {
    const { dir } = heldBranchSetup();
    try {
      featureBranch(dir);
      setRegistry(dir, HELD_ROWS[0][1], WT_HEADER);
      assertAllowed(mergeFeature(dir));
      git(dir, ['switch', '-qc', 'other']);
      fs.writeFileSync(path.join(dir, 'work.txt'), 'other\n');
      git(dir, ['add', 'work.txt']);
      assertAllowed(git(dir, ['commit', '-qm', 'other work']));
      git(dir, ['switch', '-q', 'main']);
      conflictedMerge(dir, 'other');
      assertAllowed(git(dir, ['commit', '-qm', 'conclude merge']));
    } finally { cleanup(dir); }
  });

  test("checkout scope: a held branch claimed at main's tip with no commits of its own; another branch merging main, concluded with git commit, is allowed", () => {
    const guard = guardText('checkout');
    const dir = guardedRepo(guard);
    installMergeHook(dir, guard);
    try {
      git(dir, ['switch', '-qc', 'other']);
      fs.writeFileSync(path.join(dir, 'work.txt'), 'other\n');
      git(dir, ['add', 'work.txt']);
      assertAllowed(git(dir, ['commit', '-qm', 'other work']));
      git(dir, ['switch', '-q', 'main']);
      fs.writeFileSync(path.join(dir, 'work.txt'), 'main\n');
      git(dir, ['add', 'work.txt']);
      assertAllowed(git(dir, ['commit', '-qm', 'main work']));
      addWorktree(dir, '.worktrees/held', 'task/p2-20'); // claimed at main's tip, no commits yet
      setRegistry(dir, HELD_ROWS[0][1], WT_HEADER);
      git(dir, ['switch', '-q', 'other']);
      assert.notStrictEqual(git(dir, ['merge', '--no-ff', '-m', 'merge main', 'main']).status, 0, 'the merge conflicts');
      fs.writeFileSync(path.join(dir, 'work.txt'), 'resolved\n');
      git(dir, ['add', 'work.txt']);
      const tip = git(dir, ['rev-parse', 'task/p2-20']).stdout.trim();
      assert.strictEqual(git(dir, ['rev-parse', 'MERGE_HEAD']).stdout.trim(), tip, 'MERGE_HEAD is the held branch tip');
      assertAllowed(git(dir, ['commit', '-qm', 'conclude merge'])); // main points at it too and holds no row
    } finally { cleanup(dir); }
  });

  test('checkout scope: a held branch with work of its own, also at refs/remotes/origin/task/p2-20, merged with a conflict and concluded, is still refused', () => {
    const { dir } = heldBranchSetup('work.txt');
    try {
      const tip = git(dir, ['rev-parse', 'task/p2-20']).stdout.trim();
      assert.strictEqual(git(dir, ['update-ref', 'refs/remotes/origin/task/p2-20', tip]).status, 0, 'update-ref');
      setRegistry(dir, HELD_ROWS[0][1], WT_HEADER);
      conflictedMerge(dir, 'task/p2-20');
      assertRefused(git(dir, ['commit', '-qm', 'conclude merge']), STILL_HELD);
    } finally { cleanup(dir); }
  });

  // ---- Names as typed, pulls and commit matches: refused while held work is merged ----
  /** Checkout scope, both hooks; task/held in .worktrees/held with a commit of its own to `file`, its row held. */
  function heldWorkSetup({ idPattern, file = 'held.txt' } = {}) {
    const guard = guardText('checkout', { idPattern });
    const dir = guardedRepo(guard);
    installMergeHook(dir, guard);
    const wt = addWorktree(dir, '.worktrees/held', 'task/held');
    fs.writeFileSync(path.join(wt, file), 'held\n');
    git(wt, ['add', file]);
    assertAllowed(git(wt, ['commit', '-qm', 'held work', '--no-verify'])); // set-up: before its row is written
    setRegistry(dir, '| 1 | held | 2 | task/held | `.worktrees/held` | 2026-10-09T10:00Z |', WT_HEADER);
    return { dir, wt };
  }
  const HELD_WORK = /merging 'task\/held', which still holds a row.*release its row first/;
  /** A bare remote `origin` with task/held pushed to it and fetched back. */
  function pushedHeld(dir, wt) {
    const bare = tmp('harness-scope-remote-');
    git(bare, ['init', '-q', '--bare']);
    assert.strictEqual(git(dir, ['remote', 'add', 'origin', bare]).status, 0, 'remote add');
    assertAllowed(git(wt, ['push', '-q', 'origin', 'task/held']));
    assertAllowed(git(dir, ['fetch', '-q', 'origin']));
    return bare;
  }

  test('checkout scope, change mode: a clean --no-ff merge of refs/heads/task/held is refused', () => {
    const { dir } = heldWorkSetup({ idPattern: '' });
    try {
      assertRefused(git(dir, ['merge', '--no-ff', '-m', 'merge', 'refs/heads/task/held']), HELD_WORK);
    } finally { cleanup(dir); }
  });

  test('checkout scope, change mode: a clean --no-ff merge of origin/task/held, pushed to a bare remote, is refused', () => {
    const { dir, wt } = heldWorkSetup({ idPattern: '' });
    const bare = pushedHeld(dir, wt);
    try {
      assertRefused(git(dir, ['merge', '--no-ff', '-m', 'merge', 'origin/task/held']), HELD_WORK);
    } finally { cleanup(dir, bare); }
  });

  test('checkout scope: git pull --no-ff origin task/held is refused', () => {
    const { dir, wt } = heldWorkSetup();
    const bare = pushedHeld(dir, wt);
    try {
      assertRefused(git(dir, ['pull', '-q', '--no-ff', '--no-edit', 'origin', 'task/held']), HELD_WORK);
    } finally { cleanup(dir, bare); }
  });

  test('checkout scope: a clean --no-ff merge of an unheld copy branch at the held tip (held work of its own) is refused', () => {
    const { dir } = heldWorkSetup();
    try {
      assert.strictEqual(git(dir, ['branch', 'copy', 'task/held']).status, 0, 'branch copy');
      assertRefused(git(dir, ['merge', '--no-ff', '-m', 'merge copy', 'copy']), HELD_WORK);
    } finally { cleanup(dir); }
  });

  test('checkout scope: a conflicted merge of that copy branch, concluded with git commit, is refused', () => {
    const { dir } = heldWorkSetup({ file: 'work.txt' });
    try {
      assert.strictEqual(git(dir, ['branch', 'copy', 'task/held']).status, 0, 'branch copy');
      conflictedMerge(dir, 'copy');
      assertRefused(git(dir, ['commit', '-qm', 'conclude merge']), HELD_WORK);
    } finally { cleanup(dir); }
  });

  // ---- The owning run's own merges: the rows it owns (they match its branch and lock its checkout) never refuse ----
  const OWN_ROW = {
    repo: '| 1 | P2-20 | 2 | task/p2-20 | 2026-10-09T10:00Z |',
    checkout: '| 1 | P2-20 | 2 | task/p2-20 | `.worktrees/held` | 2026-10-09T10:00Z |',
  };
  /** `scope`, both hooks; task/p2-20 holds row 1 (its checkout: the main one under repo, .worktrees/held under checkout) and has a commit. */
  function ownRunSetup(scope, more = '') {
    const guard = guardText(scope);
    const dir = guardedRepo(guard);
    installMergeHook(dir, guard);
    // tracked, as an install keeps it: a linked worktree runs the hooks its own checkout holds
    git(dir, ['add', '.githooks/pre-merge-commit']);
    assertAllowed(git(dir, ['commit', '-qm', 'merge hook']));
    let wt = dir;
    if (scope === 'checkout') wt = addWorktree(dir, '.worktrees/held', 'task/p2-20');
    else git(dir, ['switch', '-qc', 'task/p2-20']);
    // every other row's Worktree cell names a checkout that exists: one that does not resolve refuses all
    for (const cell of more.matchAll(/`(\.worktrees\/[^`]+)`/g)) addDetached(dir, cell[1]);
    setRegistry(dir, [OWN_ROW[scope], more].filter(Boolean).join('\n'), scope === 'checkout' ? WT_HEADER : PLAIN_HEADER);
    assertAllowed(tryCommit(wt));
    return { dir, wt };
  }
  /** A commit of its own on a new `branch` from main, made past the guard (set-up), then back on task/p2-20. */
  function sideBranch(wt, branch, file) {
    assert.strictEqual(git(wt, ['switch', '-qc', branch, 'main']).status, 0, `switch -c ${branch}`);
    fs.writeFileSync(path.join(wt, file), `${branch}\n`);
    git(wt, ['add', file]);
    assertAllowed(git(wt, ['commit', '-qm', `${branch} work`, '--no-verify']));
    git(wt, ['switch', '-q', 'task/p2-20']);
  }

  for (const scope of ['repo', 'checkout']) {
    test(`${scope} scope: the owning run pulls its own branch back, diverged; its own row does not refuse the merge`, () => {
      const { dir, wt } = ownRunSetup(scope);
      const bare = tmp('harness-scope-remote-');
      try {
        git(bare, ['init', '-q', '--bare']);
        assert.strictEqual(git(dir, ['remote', 'add', 'origin', bare]).status, 0, 'remote add');
        assertAllowed(git(wt, ['push', '-q', 'origin', 'task/p2-20']));
        // the pushed branch moves on elsewhere: a copy, committed past the guard, pushed over it
        assert.strictEqual(git(wt, ['switch', '-qc', 'elsewhere']).status, 0, 'switch -c elsewhere');
        fs.writeFileSync(path.join(wt, 'remote.txt'), 'r\n');
        git(wt, ['add', 'remote.txt']);
        assertAllowed(git(wt, ['commit', '-qm', 'remote work', '--no-verify']));
        assertAllowed(git(wt, ['push', '-q', 'origin', 'elsewhere:task/p2-20']));
        git(wt, ['switch', '-q', 'task/p2-20']);
        assertAllowed(tryCommit(wt)); // diverged
        assertAllowed(git(wt, ['pull', '-q', '--no-rebase', '--no-edit', 'origin', 'task/p2-20']));
        assert.ok(fs.existsSync(path.join(wt, 'remote.txt')), 'the pull merged');
      } finally { cleanup(dir, bare); }
    });

    test(`${scope} scope: the owning run merges a sub-branch that carries its task id; its own row does not refuse`, () => {
      const { dir, wt } = ownRunSetup(scope);
      try {
        assert.strictEqual(git(wt, ['switch', '-qc', 'task/p2-20-review']).status, 0, 'switch -c task/p2-20-review');
        fs.writeFileSync(path.join(wt, 'review.txt'), 'v\n');
        git(wt, ['add', 'review.txt']);
        assertAllowed(git(wt, ['commit', '-qm', 'review'])); // it carries P2-20: the owning run commits there too
        git(wt, ['switch', '-q', 'task/p2-20']);
        assertAllowed(tryCommit(wt));
        assertAllowed(git(wt, ['merge', '--no-ff', '-m', 'merge review', 'task/p2-20-review']));
        assert.ok(fs.existsSync(path.join(wt, 'review.txt')), 'the merge landed');
      } finally { cleanup(dir); }
    });

    test(`${scope} scope: the owning run merging another task's branch that still holds a row is refused`, () => {
      const other = scope === 'checkout'
        ? '| 2 | P2-21 | 2 | task/p2-21 | `.worktrees/other` | 2026-10-09T10:00Z |'
        : '| 2 | P2-21 | 2 | task/p2-21 | 2026-10-09T10:00Z |';
      const { dir, wt } = ownRunSetup(scope, other);
      try {
        sideBranch(wt, 'task/p2-21', 'other.txt');
        assertRefused(git(wt, ['merge', '--no-ff', '-m', 'merge p2-21', 'task/p2-21']), /merging 'task\/p2-21', which still holds a row.*release its row first/);
      } finally { cleanup(dir); }
    });
  }

  test("checkout scope: a sub-branch with the run's task id whose own row locks another checkout is still refused", () => {
    const { dir, wt } = ownRunSetup('checkout', '| 2 | P2-20 | 1 | task/p2-20-review | `.worktrees/review` | 2026-10-09T10:00Z |');
    try {
      sideBranch(wt, 'task/p2-20-review', 'review.txt');
      assertRefused(git(wt, ['merge', '--no-ff', '-m', 'merge review', 'task/p2-20-review']), /merging 'task\/p2-20-review', which still holds a row.*release its row first/);
    } finally { cleanup(dir); }
  });

  /** Tracked registry; task/T-AB-12-x has no row left after merging `side`, which only releases it. */
  function releaseMergeSetup(install) {
    const guard = guardText('repo');
    const dir = guardedRepo(guard, { tracked: true });
    install(dir, guard);
    const row = '| 1 | T-AB-12 | 1 | seg/other | 2026-10-09T10:00Z |';
    setRegistry(dir, row);
    git(dir, ['add', '.claude/registry.md']);
    assertAllowed(git(dir, ['commit', '-qm', 'claim', '--no-verify'])); // set-up: claimed on main
    // a side branch whose only change is the release; --no-verify: the row is still held here
    git(dir, ['switch', '-qc', 'side']);
    setRegistry(dir, '');
    git(dir, ['add', '.claude/registry.md']);
    assertAllowed(git(dir, ['commit', '-qm', 'release', '--no-verify']));
    git(dir, ['switch', '-q', 'main']);
    git(dir, ['switch', '-qc', 'task/T-AB-12-x']);
    fs.writeFileSync(path.join(dir, 'own.txt'), 'o\n');
    git(dir, ['add', 'own.txt']);
    assertAllowed(git(dir, ['commit', '-qm', 'own work'])); // its row is held: allowed
    return dir;
  }
  const asMergeHook = (dir, guard) => installMergeHook(dir, guard);
  // husky-style: the hook files are wrappers, so $0 of the guard is harness-guard.sh
  const asWrappedHooks = (dir, guard) => {
    fs.writeFileSync(path.join(dir, '.githooks', 'harness-guard.sh'), guard, { mode: 0o755 });
    const wrapper = '#!/bin/sh\nsh .githooks/harness-guard.sh || exit 1\n';
    fs.writeFileSync(path.join(dir, '.githooks', 'pre-commit'), wrapper, { mode: 0o755 });
    fs.writeFileSync(path.join(dir, '.githooks', 'pre-merge-commit'), wrapper, { mode: 0o755 });
  };

  test('a merge that only removes this task row from a tracked registry is not a release commit', () => {
    const dir = releaseMergeSetup(asMergeHook);
    try {
      assertRefused(git(dir, ['merge', '--no-ff', '-m', 'merge side', 'side']), /Claim the lock first/);
    } finally { cleanup(dir); }
  });

  test('the same merge through a wrapper hook (guard run as harness-guard.sh) is refused, clean and --no-commit', () => {
    const dir = releaseMergeSetup(asWrappedHooks);
    try {
      assertRefused(git(dir, ['merge', '--no-ff', '-m', 'merge side', 'side']), /Claim the lock first/);
      git(dir, ['merge', '--abort']);
      git(dir, ['reset', '-q', '--hard']);
      assertAllowed(git(dir, ['merge', '--no-ff', '--no-commit', 'side']));
      assertRefused(git(dir, ['commit', '-qm', 'conclude merge']), /Claim the lock first/); // MERGE_HEAD is set here
    } finally { cleanup(dir); }
  });

  test('mutation: dropping the merge check lets that merge through as a release commit', () => {
    const from = 'if [ "$merging" = 0 ] && [ "$staged"';
    assert.ok(fs.readFileSync(GUARD, 'utf8').includes(from), 'the merge check exists in the shipped file');
    const apply = (install) => (dir, guard) => {
      const out = guard.replace(from, 'if [ "$staged"');
      assert.ok(!out.includes(from), 'replacement applied');
      install(dir, out);
    };
    const dir = releaseMergeSetup(apply(asMergeHook));
    try {
      assertAllowed(git(dir, ['merge', '--no-ff', '-m', 'merge side', 'side']));
    } finally { cleanup(dir); }
  });

  test('the header comment lists exactly the [B] lines the file has', () => {
    const lines = fs.readFileSync(GUARD, 'utf8').split('\n');
    const bound = lines.filter((l) => /^[A-Z_]+=.*#\s*\[B\]/.test(l)).map((l) => l.split('=')[0]);
    assert.deepStrictEqual(bound, ['REGISTRY', 'ID_PATTERN', 'SCOPE', 'MAINLINE']);
    const header = lines.slice(0, 6).join('\n');
    assert.match(header, /\[B\] REGISTRY, ID_PATTERN, SCOPE and MAINLINE/);
    assert.ok(!/four settings|three settings/.test(header), 'no stale count');
    const stray = lines.slice(6).filter((l) => /\[B\]/.test(l) && !/^[A-Z_]+=/.test(l));
    assert.deepStrictEqual(stray, [], '[B] appears only on binding lines after the header');
  });

  test('an invalid SCOPE value is refused', () => {
    const dir = guardedRepo(guardText('repo'));
    try {
      const text = guardText('repo').replace('SCOPE="repo"', 'SCOPE="everything"');
      assert.ok(text.includes('SCOPE="everything"'), 'replacement applied');
      fs.writeFileSync(path.join(dir, '.githooks', 'pre-commit'), text, { mode: 0o755 });
      assertRefused(tryCommit(dir), /invalid SCOPE 'everything'/);
    } finally { cleanup(dir); }
  });

  test('mutation: counting every row as locking this checkout makes case 1 refuse', () => {
    const original = fs.readFileSync(GUARD, 'utf8');
    const from = 'is_here() { [ "$1" = "$curp" ]; }';
    const mutant = guardText('checkout').replace(from, 'is_here() { true; }');
    assert.ok(original.includes(from), 'the comparison exists in the shipped file');
    assert.ok(!mutant.includes(from), 'replacement applied');
    const dir = guardedRepo(mutant);
    try {
      addWorktree(dir, '.worktrees/fix-a', 'fix/a');
      setRegistry(dir, ROW_FIX_A, WT_HEADER);
      assertRefused(tryCommit(dir));
    } finally { cleanup(dir); }
  });

  test('mutation: dropping the physical-path resolve makes every non-trivial Worktree spelling refuse its owner', () => {
    const from = 'res=$(cd "$p" 2>/dev/null && pwd -P)';
    assert.ok(fs.readFileSync(GUARD, 'utf8').includes(from), 'the resolve exists in the shipped file');
    const apply = (t) => {
      const out = t.replace(from, 'res=$p');
      assert.ok(!out.includes(from), 'replacement applied');
      return out;
    };
    for (const [label, spec] of wtSpecs) {
      const s = wtScenario(spec, 'fix/x', 'checkout', apply);
      try {
        assertRefused(tryCommit(s.wt), /not this checkout|which is no checkout/);
      } catch (error) {
        error.message = `${label}: ${error.message}`;
        throw error;
      } finally { cleanup(s.dir, ...s.extra); }
    }
  });

  // A unit parked at an owner gate keeps its row in the parked section, which locks nothing: the active row
  // is released, so a mainline commit goes through. The same row in the active section is the control.
  const HELD_UNIT = '| 1 | CR-021 | 2 | change/cr-021 | main | 2026-11-06T04:10Z |';
  const PARKED_UNIT = '| CR-021 | Gate 2 | 2026-11-06T04:10Z | change/cr-021 | main | Q-1 merge or hold |';
  for (const scope of ['repo', 'checkout']) {
    test(`${scope} scope: a mainline commit goes through when the only unit row is in the parked section`, () => {
      const dir = guardedRepo(guardText(scope));
      try {
        setRegistryParked(dir, '', PARKED_UNIT);
        assertAllowed(tryCommit(dir));
      } finally { cleanup(dir); }
    });

    test(`${scope} scope: the same row inside the active section refuses the mainline commit`, () => {
      const dir = guardedRepo(guardText(scope));
      try {
        setRegistryParked(dir, HELD_UNIT, '');
        assertRefused(tryCommit(dir), /not its task branch/);
      } finally { cleanup(dir); }
    });
  }

  test('repo scope: a parked row beside a held row does not release the held one', () => {
    const dir = guardedRepo(guardText('repo'));
    try {
      setRegistryParked(dir, '| 1 | CR-022 | 2 | change/cr-022 | main | 2026-11-06T04:20Z |', PARKED_UNIT);
      assertRefused(tryCommit(dir), /not its task branch/);
    } finally { cleanup(dir); }
  });
}

// -- the four cases, the id pattern, a linked worktree, a tracked registry and the refuse mutation --
// (from harness-skills.test.js: the guard as shipped, its SCOPE untouched)

console.log('\nharness guard: commit guard (the shipped file)');

/** A repo whose pre-commit hook is the guard text given (the shipped file by default). */
function shippedGuardRepo(hookText = fs.readFileSync(GUARD, 'utf8'), { trackRegistry = false } = {}) {
  const dir = tmp('harness-guard-');
  git(dir, ['init', '-q', '-b', 'main']);
  git(dir, ['config', 'user.email', 'test@example.com']);
  git(dir, ['config', 'user.name', 'test']);
  git(dir, ['config', 'commit.gpgsign', 'false']);
  fs.mkdirSync(path.join(dir, '.githooks'));
  fs.mkdirSync(path.join(dir, '.claude'));
  fs.writeFileSync(path.join(dir, '.githooks', 'pre-commit'), hookText, { mode: 0o755 });
  git(dir, ['config', 'core.hooksPath', '.githooks']);
  if (!trackRegistry) fs.writeFileSync(path.join(dir, '.gitignore'), '.claude/registry.md\n');
  setRegistryWithPorts(dir, '');
  git(dir, ['add', '-A']);
  const init = git(dir, ['commit', '-qm', 'init']);
  assert.strictEqual(init.status, 0, `init commit failed: ${init.stderr}`);
  return dir;
}

/** The registry with `rows` in the active section and a port-range row naming T-ZZ-9 below it. */
function setRegistryWithPorts(dir, rows, header = ['| # | Task | Step | Branch | Claimed (UTC) |', '|---|---|---|---|---|', '| 0 | mainline | | | |']) {
  fs.writeFileSync(
    path.join(dir, '.claude', 'registry.md'),
    [
      '# Registry',
      '<!-- harness:active -->',
      ...header,
      rows,
      '<!-- /harness:active -->',
      '',
      '| 3000 | T-ZZ-9 port range | |',
      ''
    ].join('\n')
  );
}

const HELD = '| 1 | `T-AB-12` | 2 | task/T-AB-12-thing | 2026-10-09T10:00Z |';

/** The four cases the guard exists for, as [label, setup, expectAllowed]. */
const CASES = [
  ['mainline, no rows held → allow', dir => setRegistryWithPorts(dir, ''), true],
  ['mainline while a run holds a row → refuse', dir => setRegistryWithPorts(dir, HELD), false],
  ['the owning task branch → allow', dir => { git(dir, ['switch', '-qc', 'task/T-AB-12-thing']); setRegistryWithPorts(dir, HELD); }, true],
  ['a foreign task branch whose id appears only outside the active section → refuse', dir => { git(dir, ['switch', '-qc', 'task/T-ZZ-9-other']); setRegistryWithPorts(dir, HELD); }, false]
];

if (!hasGit) {
  console.log('  - skipped: git is not available');
} else {
  for (const [label, setup, allowed] of CASES) {
    test(label, () => {
      const dir = shippedGuardRepo();
      setup(dir);
      const result = tryCommit(dir);
      assert.strictEqual(result.status === 0, allowed, `status ${result.status}: ${result.stderr.trim()}`);
      if (!allowed) assert.match(result.stderr, /harness guard: REFUSE/);
    });
  }

  test('id pattern takes the whole multi-part id and only the first id of a range branch', () => {
    const pattern = fs.readFileSync(GUARD, 'utf8').match(/^ID_PATTERN='([^']+)'/m)[1];
    const re = new RegExp(pattern);
    const cases = { 'task/T-AB-12-thing': 'T-AB-12', 'segment/P0-12-P0-11': 'P0-12', 'x/T-SEC-030b-edge': 'T-SEC-030b', 'T-I18N-003': 'T-I18N-003' };
    for (const [branch, id] of Object.entries(cases)) {
      assert.strictEqual((branch.match(re) || [])[0], id, branch);
    }
  });

  test('a linked worktree reads the lock held in the main checkout', () => {
    const dir = shippedGuardRepo();
    const wt = `${dir}-wt`;
    assert.strictEqual(git(dir, ['worktree', 'add', '-q', wt, '-b', 'task/T-QQ-1-wt']).status, 0);
    try {
      assert.notStrictEqual(tryCommit(wt).status, 0, 'refused before its row is claimed');
      // the shipped scope is checkout: the row names the checkout it locks
      setRegistryWithPorts(dir, `| 1 | \`T-QQ-1\` | 1 | task/T-QQ-1-wt | ${wt} | 2026-10-09T11:00Z |`,
        ['| # | Task | Step | Branch | Worktree | Claimed (UTC) |', '|---|---|---|---|---|---|', '| 0 | mainline | | | main | |']);
      const allowed = tryCommit(wt);
      assert.strictEqual(allowed.status, 0, allowed.stderr);
    } finally {
      git(dir, ['worktree', 'remove', '--force', wt]);
    }
  });

  test('a tracked registry: the release commit is allowed, other commits after release are not', () => {
    const dir = shippedGuardRepo(undefined, { trackRegistry: true });
    git(dir, ['switch', '-qc', 'task/T-AB-12-thing']);
    setRegistryWithPorts(dir, HELD);
    git(dir, ['add', '.claude/registry.md']);
    assert.strictEqual(git(dir, ['commit', '-qm', 'claim']).status, 0, 'claim commit');
    setRegistryWithPorts(dir, '');
    git(dir, ['add', '.claude/registry.md']);
    const release = git(dir, ['commit', '-qm', 'release']);
    assert.strictEqual(release.status, 0, release.stderr);
    assert.notStrictEqual(tryCommit(dir).status, 0, 'work after release is refused');
  });

  test('mutation: with the refuse logic removed, the refusing cases go green (the tests can fail)', () => {
    const mutant = fs.readFileSync(GUARD, 'utf8').replace(/exit 1\n/, 'exit 0\n');
    assert.notStrictEqual(mutant, fs.readFileSync(GUARD, 'utf8'), 'mutation applied');
    for (const [label, setup, allowed] of CASES.filter(c => !c[2])) {
      const dir = shippedGuardRepo(mutant);
      setup(dir);
      assert.strictEqual(tryCommit(dir).status, 0, `mutant still refused: ${label}`);
      assert.strictEqual(allowed, false);
    }
  });
}

// -- the runtime git hooks: the four stubs run `harness git-hook <name>` through the shim (S4 12b) --
// One install of the runtime into temp HARNESS_HOMEs, a temp HOME, and v14 repositories with the stubs.

console.log('\nharness guard: runtime git hooks');

if (!hasGit) {
  console.log('  - skipped: git is not available');
} else {
  const { pathToFileURL } = require('url');
  const RT_SKILL = path.join(ROOT, 'skills', 'harness-bootstrap');
  const RT_ZERO = '0'.repeat(40);
  const RT_OWNER = { HARNESS_LANDING: 'owner' };
  const RT_KEYS = ['at', 'cmd', 'decision', 'host', 'project', 'reason', 'rule', 'session', 'top'];
  const rtDirs = [];
  const rtTmp = (tag) => {
    const d = tmp(`harness-rt-${tag}-`);
    rtDirs.push(d);
    return d;
  };
  const rtUrl = (rel) => pathToFileURL(path.join(RT_SKILL, 'runtime', rel)).href;
  const rtHome = rtTmp('home');
  const hhAlpha = rtTmp('hh-alpha');
  const hhBeta = rtTmp('hh-beta');
  const hhOpen = rtTmp('hh-open');
  const hhNoName = rtTmp('hh-noname');
  const rtCeiling = fs.realpathSync(os.tmpdir());

  /** The env of every spawn here: no GIT_*, HARNESS_* or NODE_* of the caller; the temp HOME and HARNESS_HOME. */
  const rtEnv = (hh, extra = {}) => {
    const env = gitEnv();
    for (const k of Object.keys(env)) if (k.startsWith('HARNESS_') || k.startsWith('NODE_')) delete env[k];
    return { ...env, HOME: rtHome, HARNESS_HOME: hh, GIT_CEILING_DIRECTORIES: rtCeiling, ...extra };
  };
  /** spawnSync in its own process group; what is left of the group is killed when it returns. */
  const rtSpawn = (cmd, args, options) => {
    const r = spawnSync(cmd, args, { encoding: 'utf8', timeout: 120000, killSignal: 'SIGKILL', ...options, detached: true });
    if (r.pid) {
      try { process.kill(-r.pid, 'SIGKILL'); } catch { /* the group is gone */ }
    }
    return r;
  };
  const rtNode = (script) => {
    const r = rtSpawn(process.execPath, ['--input-type=module', '-e', script], { env: rtEnv(hhAlpha) });
    assert.strictEqual(r.status, 0, `node: ${r.stderr}`);
    return r.stdout;
  };
  const rtGit = (cwd, args, hh, extra = {}, input) => rtSpawn('git', args, { cwd, env: rtEnv(hh, extra), input });
  const rtOk = (cwd, args, hh, extra = {}) => {
    const r = rtGit(cwd, args, hh, extra);
    assert.strictEqual(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  const rtRev = (cwd, ref) => rtOk(cwd, ['rev-parse', ref], hhAlpha);

  // the runtime, once: a copy in hhAlpha and hhOpen (host alpha); hhBeta (host beta) and hhNoName (a host.json
  // naming no host) link runtime/current to hhAlpha's copy; each home has its shim
  let rtReady = null;
  try {
    const out = rtNode(`
      import fs from 'node:fs';
      import path from 'node:path';
      import { copyRuntime, setCurrent } from ${JSON.stringify(rtUrl('install/copy.mjs'))};
      import { writeHost, defaultModels } from ${JSON.stringify(rtUrl('install/hostfile.mjs'))};
      import { writeShim } from ${JSON.stringify(rtUrl('install/shim.mjs'))};
      const skillDir = ${JSON.stringify(RT_SKILL)};
      const agentsDir = ${JSON.stringify(path.join(ROOT, 'agents'))};
      const models = defaultModels(skillDir);
      const dirs = {};
      for (const hh of ${JSON.stringify([hhAlpha, hhOpen])}) {
        const rt = copyRuntime({ skillDir, agentsDir, harnessHome: hh });
        setCurrent(hh, rt.v);
        writeHost(hh, { host: 'alpha', models });
        writeShim({ harnessHome: hh, node: process.execPath });
        dirs[hh] = rt.dir;
      }
      for (const [hh, host] of ${JSON.stringify([[hhBeta, 'beta'], [hhNoName, null]])}) {
        fs.mkdirSync(path.join(hh, 'runtime'), { recursive: true });
        fs.symlinkSync(dirs[${JSON.stringify(hhAlpha)}], path.join(hh, 'runtime', 'current'));
        if (host) writeHost(hh, { host, models });
        else fs.writeFileSync(path.join(hh, 'host.json'), JSON.stringify({ schema: 1, models }) + '\\n');
        writeShim({ harnessHome: hh, node: process.execPath });
      }
      process.stdout.write(JSON.stringify(dirs));
    `);
    rtReady = JSON.parse(out);
    // the fail-open home: its copy's commit guard lost the SCOPE line the runtime binds
    const broken = path.join(rtReady[hhOpen], 'templates', 'harness-guard.sh');
    const text = fs.readFileSync(broken, 'utf8');
    const cut = text.replace(/^SCOPE=.*\n/m, '');
    assert.notStrictEqual(cut, text, 'the SCOPE line removed');
    fs.writeFileSync(broken, cut);
  } catch (error) {
    rtReady = error;
  }
  const rtSetup = () => {
    if (rtReady instanceof Error || !rtReady) throw new Error(`the runtime install failed: ${rtReady && rtReady.message}`);
  };

  const rtRegistry = (dir, rel, rows, header = PLAIN_HEADER) => {
    const sep = `|${header.split('|').slice(1, -1).map(() => '---').join('|')}|`;
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), ['# Registry', '<!-- harness:active -->', header, sep, '| 0 | mainline | | | |', rows, '<!-- /harness:active -->', ''].join('\n'));
  };

  /** A v14 repository (json null: none) with the four stubs, hooksPath .githooks and an owner's first commit. */
  const rtRepo = (hh, { branch = 'main', json = { schema: 1 }, registry = '.claude/registry.md' } = {}) => {
    rtSetup();
    const dir = rtTmp('repo');
    rtOk(dir, ['init', '-q', '-b', branch], hh);
    rtOk(dir, ['config', 'user.email', 'test@example.com'], hh);
    rtOk(dir, ['config', 'user.name', 'test'], hh);
    rtOk(dir, ['config', 'commit.gpgsign', 'false'], hh);
    if (json) {
      fs.mkdirSync(path.join(dir, '.agents'));
      fs.writeFileSync(path.join(dir, '.agents', 'harness.json'), `${JSON.stringify(json, null, 2)}\n`);
    }
    fs.writeFileSync(path.join(dir, '.gitignore'), `${registry}\n.worktrees/\n`);
    rtRegistry(dir, registry, '');
    rtNode(`import { writeStubs } from ${JSON.stringify(rtUrl('stubs/index.mjs'))}; await writeStubs({ top: ${JSON.stringify(dir)} });`);
    rtOk(dir, ['config', 'core.hooksPath', '.githooks'], hh);
    rtOk(dir, ['add', '-A'], hh);
    rtOk(dir, ['commit', '-qm', 'init'], hh, RT_OWNER);
    return dir;
  };

  const rtCommit = (dir, hh, extra = {}, file = 'work.txt') => {
    fs.appendFileSync(path.join(dir, file), 'x\n');
    rtGit(dir, ['add', file], hh);
    const r = rtGit(dir, ['commit', '-qm', `work ${file}`], hh, extra);
    // undo a refused commit without a ref update: no transaction reaches the hooks
    if (r.status !== 0) {
      rtGit(dir, ['restore', '--staged', '--', file], hh);
      rtGit(dir, ['restore', '--', file], hh);
    }
    return r;
  };

  /** The guard-log lines of hh for the repository at top. */
  const rtLog = (hh, top) => {
    const dir = path.join(hh, 'guard-log');
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')).sort()
      .flatMap((f) => fs.readFileSync(path.join(dir, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)))
      .filter((e) => e.top === top);
  };
  const rtLast = (hh, top, before) => {
    const lines = rtLog(hh, top);
    assert.strictEqual(lines.length, before + 1, `one new guard-log line, got ${lines.length - before}`);
    const e = lines[lines.length - 1];
    assert.deepStrictEqual(Object.keys(e).sort(), RT_KEYS, 'the nine keys');
    return e;
  };

  /** A refusal written in node: `harness: <rule>: ` and the pattern on stderr, never the owner's key. */
  const rtRefused = (r, rule, pattern) => {
    assert.notStrictEqual(r.status, 0, `expected refuse (${rule}), it went through`);
    assert.ok(r.stderr.includes(`harness: ${rule}: `), `no harness: ${rule}: line in ${r.stderr.trim()}`);
    if (pattern) assert.match(r.stderr, pattern);
    assert.ok(!r.stderr.includes('HARNESS_LANDING'), 'a message names the owner key');
  };

  const rtBare = (dir, hh) => {
    const bare = path.join(rtTmp('origin'), 'origin.git');
    rtOk(path.dirname(bare), ['init', '-q', '--bare', '-b', 'main', bare], hh);
    rtOk(dir, ['remote', 'add', 'origin', bare], hh);
    rtOk(dir, ['push', '-q', 'origin', 'main'], hh, RT_OWNER);
    return bare;
  };
  /** A second clone of bare (no hooks) pushes a commit to its main. */
  const rtSecondPush = (bare, hh) => {
    const second = path.join(rtTmp('second'), 'clone');
    rtOk(path.dirname(second), ['clone', '-q', bare, second], hh);
    rtOk(second, ['config', 'user.email', 'test@example.com'], hh);
    rtOk(second, ['config', 'user.name', 'test'], hh);
    rtOk(second, ['config', 'commit.gpgsign', 'false'], hh);
    assertAllowed(rtCommit(second, hh, RT_OWNER, 'second.txt'));
    rtOk(second, ['push', '-q', 'origin', 'main'], hh, RT_OWNER);
    return rtOk(second, ['rev-parse', 'HEAD'], hh);
  };

  test('runtime git hooks: a commit on an id-less branch passes; task/p2-20 with no row is refused and logged once', () => {
    const dir = rtRepo(hhAlpha, { json: { schema: 1, project: 'shop' } });
    rtOk(dir, ['switch', '-qc', 'fix/login'], hhAlpha);
    assertAllowed(rtCommit(dir, hhAlpha));
    rtOk(dir, ['switch', '-qc', 'task/p2-20'], hhAlpha);
    const before = rtLog(hhAlpha, dir).length;
    assertRefused(rtCommit(dir, hhAlpha), /holds no row/);
    const e = rtLast(hhAlpha, dir, before);
    assert.strictEqual(e.decision, 'deny');
    assert.strictEqual(e.rule, 'scope');
    assert.strictEqual(e.cmd, 'pre-commit');
    assert.strictEqual(e.host, 'alpha');
    assert.strictEqual(e.top, dir);
    assert.strictEqual(e.session, null);
    assert.strictEqual(e.project, 'shop');
    assert.match(e.reason, /^branch 'task\/p2-20' carries P2-20, which holds no row/);
    assert.ok(Number.isFinite(Date.parse(e.at)), 'at is a time');
  });

  const RT_TRUNK = { schema: 1, mainline: 'trunk', registry: 'docs/locks.md', idPattern: 'T-[0-9]+' };

  test('runtime git hooks: harness.json binds mainline, registry and idPattern; HARNESS_BINDINGS on the git line changes nothing', () => {
    const dir = rtRepo(hhAlpha, { branch: 'trunk', json: RT_TRUNK, registry: 'docs/locks.md' });
    rtRegistry(dir, 'docs/locks.md', '| 1 | T-1 | 1 | task/T-1 | 2026-11-26T10:00Z |');
    rtOk(dir, ['switch', '-qc', 'task/T-1'], hhAlpha);
    assertAllowed(rtCommit(dir, hhAlpha));
    rtOk(dir, ['switch', '-qc', 'task/T-2'], hhAlpha);
    const refused = rtCommit(dir, hhAlpha);
    assertRefused(refused, /carries T-2, which holds no row in docs\/locks\.md/);
    // a bindings file on the git line (mainline main, every other value its default) is not read
    const other = path.join(rtTmp('bind'), 'harness.json');
    fs.writeFileSync(other, `${JSON.stringify({ schema: 1, mainline: 'main' })}\n`);
    const bind = { HARNESS_BINDINGS: other, HARNESS_BINDINGS_REF: 'HEAD' };
    assertRefused(rtCommit(dir, hhAlpha, bind), /carries T-2, which holds no row in docs\/locks\.md/);
    rtOk(dir, ['switch', '-q', 'trunk'], hhAlpha);
    rtRegistry(dir, 'docs/locks.md', '');
    assertAllowed(rtCommit(dir, hhAlpha, RT_OWNER));
    const tip = rtRev(dir, 'trunk');
    const rewind = rtGit(dir, ['reset', '-q', '--hard', 'HEAD~1'], hhAlpha, bind);
    assertRefused(rewind, /mainline-rewind: this move of trunk /);
    assert.strictEqual(rtRev(dir, 'trunk'), tip, 'trunk did not move');
  });

  test('runtime git hooks: bindings.harness-guard SCOPE repo makes a row locking a linked worktree refuse a trunk commit in the main checkout', () => {
    for (const [scope, json] of [['checkout', RT_TRUNK], ['repo', { ...RT_TRUNK, bindings: { 'harness-guard': { SCOPE: 'repo' } } }]]) {
      const dir = rtRepo(hhAlpha, { branch: 'trunk', json, registry: 'docs/locks.md' });
      rtOk(dir, ['worktree', 'add', '-q', path.join(dir, '.worktrees', 't1'), '-b', 'task/T-1'], hhAlpha);
      rtRegistry(dir, 'docs/locks.md', '| 1 | T-1 | 1 | task/T-1 | `.worktrees/t1` | 2026-11-26T10:00Z |', WT_HEADER);
      const r = rtCommit(dir, hhAlpha, RT_OWNER);
      if (scope === 'checkout') assertAllowed(r);
      else assertRefused(r, /a run holds a row in docs\/locks\.md and 'trunk' is not its task branch/);
    }
  });

  test('runtime git hooks: pre-merge-commit refuses a --no-ff merge into main of a branch whose row is held', () => {
    const dir = rtRepo(hhAlpha);
    rtRegistry(dir, '.claude/registry.md', '| 1 | P2-30 | 1 | task/p2-30 | 2026-11-26T10:00Z |');
    rtOk(dir, ['switch', '-qc', 'task/p2-30'], hhAlpha);
    assertAllowed(rtCommit(dir, hhAlpha, {}, 'unit.txt'));
    rtOk(dir, ['switch', '-q', 'main'], hhAlpha);
    const tip = rtRev(dir, 'main');
    const before = rtLog(hhAlpha, dir).length;
    assertRefused(rtGit(dir, ['merge', '--no-ff', '-m', 'land p2-30', 'task/p2-30'], hhAlpha), /merging 'task\/p2-30', which still holds a row/);
    const e = rtLast(hhAlpha, dir, before);
    assert.strictEqual(e.cmd, 'pre-merge-commit');
    assert.strictEqual(e.rule, 'scope');
    rtGit(dir, ['merge', '--abort'], hhAlpha);
    assert.strictEqual(rtRev(dir, 'main'), tip, 'main did not move');
  });

  test('runtime git hooks: reference-transaction refuses reset --hard HEAD~1 on main (mainline-rewind); the owner resets; a branch commit logs nothing', () => {
    const dir = rtRepo(hhAlpha);
    assertAllowed(rtCommit(dir, hhAlpha, RT_OWNER));
    const tip = rtRev(dir, 'main');
    const parent = rtRev(dir, 'main~1');
    const before = rtLog(hhAlpha, dir).length;
    assertRefused(rtGit(dir, ['reset', '-q', '--hard', 'HEAD~1'], hhAlpha), /REFUSE - mainline-rewind: /);
    assert.strictEqual(rtRev(dir, 'main'), tip, 'main did not move');
    const e = rtLast(hhAlpha, dir, before);
    assert.strictEqual(e.rule, 'mainline-rewind');
    assert.strictEqual(e.cmd, 'reference-transaction prepared');
    assert.strictEqual(e.decision, 'deny');
    rtOk(dir, ['reset', '-q', '--hard', 'HEAD~1'], hhAlpha, RT_OWNER);
    assert.strictEqual(rtRev(dir, 'main'), parent, 'the owner reset');
    rtOk(dir, ['switch', '-qc', 'fix/x'], hhAlpha);
    const quiet = rtLog(hhAlpha, dir).length;
    assertAllowed(rtCommit(dir, hhAlpha));
    assert.strictEqual(rtLog(hhAlpha, dir).length, quiet, 'a branch commit wrote a guard-log line');
  });

  test('runtime git hooks: with no registry file, reset --hard HEAD~1 on main is refused (mainline-rewind) and branch -D main (delete-mainline); a fast-forward and a branch commit pass', () => {
    const dir = rtRepo(hhAlpha);
    assertAllowed(rtCommit(dir, hhAlpha, RT_OWNER));
    fs.rmSync(path.join(dir, '.claude', 'registry.md'));
    const tip = rtRev(dir, 'main');
    let before = rtLog(hhAlpha, dir).length;
    assertRefused(rtGit(dir, ['reset', '-q', '--hard', 'HEAD~1'], hhAlpha), /REFUSE - mainline-rewind: /);
    assert.strictEqual(rtRev(dir, 'main'), tip, 'main did not move');
    assert.strictEqual(rtLast(hhAlpha, dir, before).rule, 'mainline-rewind');
    rtOk(dir, ['reset', '-q', '--hard'], hhAlpha);
    rtOk(dir, ['switch', '-qc', 'fix/r'], hhAlpha);
    assertAllowed(rtCommit(dir, hhAlpha));
    before = rtLog(hhAlpha, dir).length;
    assertRefused(rtGit(dir, ['branch', '-D', 'main'], hhAlpha), /REFUSE - delete-mainline: /);
    assert.strictEqual(rtRev(dir, 'main'), tip, 'main is still there');
    assert.strictEqual(rtLast(hhAlpha, dir, before).rule, 'delete-mainline');
    rtOk(dir, ['switch', '-q', 'main'], hhAlpha);
    assertAllowed(rtGit(dir, ['merge', '-q', '--ff-only', 'fix/r'], hhAlpha));
    assert.strictEqual(rtRev(dir, 'main'), rtRev(dir, 'fix/r'), 'the fast-forward moved main');
  });

  test('runtime git hooks: pre-push sends to main only merges and record-only commits that landed, never a deletion or a rewrite', () => {
    const dir = rtRepo(hhAlpha);
    const bare = rtBare(dir, hhAlpha);
    rtOk(dir, ['switch', '-qc', 'unit'], hhAlpha);
    assertAllowed(rtCommit(dir, hhAlpha, {}, 'u1.txt'));
    const u1 = rtRev(dir, 'HEAD');
    assertAllowed(rtCommit(dir, hhAlpha, {}, 'u2.txt'));
    assertAllowed(rtGit(dir, ['push', '-q', 'origin', 'unit'], hhAlpha));
    const before = rtLog(hhAlpha, dir).length;
    rtRefused(rtGit(dir, ['push', '-q', 'origin', 'HEAD:main'], hhAlpha), 'push-mainline', /is not on the local main/);
    const e = rtLast(hhAlpha, dir, before);
    assert.strictEqual(e.rule, 'push-mainline');
    assert.strictEqual(e.cmd, 'pre-push origin');
    assertAllowed(rtGit(dir, ['push', '-q', '--dry-run', 'origin', 'HEAD:main'], hhAlpha, RT_OWNER));
    rtOk(dir, ['switch', '-q', 'main'], hhAlpha);
    rtOk(dir, ['merge', '-q', '--ff-only', 'unit'], hhAlpha, RT_OWNER);
    rtRefused(rtGit(dir, ['push', '-q', 'origin', 'main'], hhAlpha), 'push-mainline',
      new RegExp(`${u1.slice(0, 12)} "work u1\\.txt" is on main without a merge`));
    assertAllowed(rtGit(dir, ['push', '-q', '--dry-run', 'origin', 'main'], hhAlpha, RT_OWNER));
    rtOk(dir, ['reset', '-q', '--hard', 'origin/main'], hhAlpha, RT_OWNER);
    rtOk(dir, ['merge', '-q', '--no-ff', '-m', 'land unit', 'unit'], hhAlpha, RT_OWNER);
    assertAllowed(rtGit(dir, ['push', '-q', 'origin', 'main'], hhAlpha));
    assertAllowed(rtCommit(dir, hhAlpha, RT_OWNER, 'x.state.md'));
    assertAllowed(rtGit(dir, ['push', '-q', 'origin', 'main'], hhAlpha));
    rtRefused(rtGit(dir, ['push', '-q', 'origin', ':main'], hhAlpha), 'delete-mainline', /this push deletes main on origin\. /);
    assertAllowed(rtGit(dir, ['push', '-q', '--dry-run', 'origin', ':main'], hhAlpha, RT_OWNER));
    const theirs = rtSecondPush(bare, hhAlpha);
    rtRefused(rtGit(dir, ['push', '-q', '--force', 'origin', 'main'], hhAlpha), 'force-push-mainline',
      new RegExp(`origin's main is at ${theirs.slice(0, 12)}, which this clone does not have`));
    assertAllowed(rtGit(dir, ['push', '-q', '--force', '--dry-run', 'origin', 'main'], hhAlpha, RT_OWNER));
    rtOk(dir, ['fetch', '-q', 'origin'], hhAlpha);
    rtRefused(rtGit(dir, ['push', '-q', '--force', 'origin', 'main'], hhAlpha), 'force-push-mainline', /which does not contain it/);
    assertAllowed(rtGit(dir, ['push', '-q', '--force', '--dry-run', 'origin', 'main'], hhAlpha, RT_OWNER));
    rtOk(dir, ['tag', 'v1'], hhAlpha);
    assertAllowed(rtGit(dir, ['push', '-q', 'origin', 'v1'], hhAlpha));
  });

  test('runtime git hooks (DEC-95): pre-push refuses a push that ships (the pushed commit\'s AGENTS.md merge block says Push deploys: yes), bare or named, to every protected branch; the owner form, other branches and Push deploys: no pass', () => {
    const dir = rtRepo(hhAlpha);
    rtBare(dir, hhAlpha);
    const grant = (v) => ['# Agents', '', '<!-- harness:begin merge -->', 'Grant: merge when green', `Push deploys: ${v}`, '<!-- harness:end merge -->', ''].join('\n');
    const land = (v) => {
      rtOk(dir, ['switch', '-qC', 'unit'], hhAlpha);
      fs.writeFileSync(path.join(dir, 'AGENTS.md'), grant(v));
      rtOk(dir, ['add', 'AGENTS.md'], hhAlpha);
      assertAllowed(rtGit(dir, ['commit', '-qm', `deploys ${v}`], hhAlpha));
      rtOk(dir, ['switch', '-q', 'main'], hhAlpha);
      rtOk(dir, ['merge', '-q', '--no-ff', '-m', `land deploys ${v}`, 'unit'], hhAlpha, RT_OWNER);
    };
    land('yes');
    const before = rtLog(hhAlpha, dir).length;
    rtRefused(rtGit(dir, ['push', '-q', 'origin', 'main'], hhAlpha), 'push-deploys',
      /this push updates origin's main, and AGENTS\.md at [0-9a-f]{12} says a push deploys \(Push deploys: yes\): the deploy is the owner's Ops step/);
    const e = rtLast(hhAlpha, dir, before);
    assert.strictEqual(e.rule, 'push-deploys');
    assert.strictEqual(e.cmd, 'pre-push origin');
    rtOk(dir, ['branch', '-q', '--set-upstream-to=origin/main'], hhAlpha);
    rtRefused(rtGit(dir, ['push', '-q'], hhAlpha), 'push-deploys', /origin's main/);
    rtRefused(rtGit(dir, ['push', '-q', 'origin', 'main:master'], hhAlpha), 'push-deploys', /origin's master/);
    assertAllowed(rtGit(dir, ['push', '-q', 'origin', 'unit'], hhAlpha));
    assertAllowed(rtGit(dir, ['push', '-q', 'origin', 'main'], hhAlpha, RT_OWNER));
    land('no');
    assertAllowed(rtGit(dir, ['push', '-q', 'origin', 'main'], hhAlpha));
  });

  test('runtime git hooks (DEC-95): pushDeploys reads only the first Push deploys: line inside the merge block', () => {
    rtSetup();
    const got = JSON.parse(rtNode(`const pp = await import(${JSON.stringify(rtUrl('git-hooks/pre-push.mjs'))});
      const B = '<!-- harness:begin merge -->', E = '<!-- harness:end merge -->';
      process.stdout.write(JSON.stringify([
        pp.pushDeploys([B, 'Push deploys: yes', E].join('\\n')),
        pp.pushDeploys(['x', B, '  Push deploys: YES', E, ''].join('\\r\\n')),
        pp.pushDeploys([B, 'Push deploys: no', 'Push deploys: yes', E].join('\\n')),
        pp.pushDeploys(['Push deploys: yes', B, E].join('\\n')),
        pp.pushDeploys([B, 'Push deploys: yes'].join('\\n')),
        pp.pushDeploys(null),
      ]));`));
    assert.deepStrictEqual(got, [true, true, false, false, false, false]);
  });

  test('runtime git hooks: pre-push names a URL remote without its userinfo, on stderr and in the guard log', () => {
    const dir = rtRepo(hhAlpha);
    const main = rtRev(dir, 'main');
    const before = rtLog(hhAlpha, dir).length;
    const r = rtSpawn(path.join(hhAlpha, 'bin', 'harness'), ['git-hook', 'pre-push', 'https://user:secret@example.invalid/x.git', 'x'], {
      cwd: dir, env: rtEnv(hhAlpha), input: `(delete) ${RT_ZERO} refs/heads/main ${main}\n`,
    });
    rtRefused(r, 'delete-mainline', /this push deletes main on https:\/\/example\.invalid\/x\.git\. /);
    assert.ok(!r.stderr.includes('secret'), r.stderr);
    const e = rtLast(hhAlpha, dir, before);
    assert.strictEqual(e.cmd, 'pre-push https://example.invalid/x.git');
    assert.ok(!JSON.stringify(e).includes('secret'), JSON.stringify(e));
  });

  test('runtime git hooks: pre-push guards deletes and rewrites of every protected branch (bindings.command-guard.MAINLINE), push-mainline only the mainline', () => {
    const PROTECT = { schema: 1, bindings: { 'command-guard': { MAINLINE: ['main', 'develop'] } } };
    for (const [label, json] of [['bound', PROTECT], ['unbound', { schema: 1 }]]) {
      const dir = rtRepo(hhAlpha, { json });
      rtBare(dir, hhAlpha);
      rtOk(dir, ['switch', '-qc', 'develop'], hhAlpha);
      assertAllowed(rtCommit(dir, hhAlpha, {}, 'd1.txt'));
      assertAllowed(rtGit(dir, ['push', '-q', 'origin', 'develop'], hhAlpha));
      assertAllowed(rtCommit(dir, hhAlpha, {}, 'd2.txt'));
      // a plain fast-forward of develop from a non-merge commit: push-mainline is the mainline's only
      assertAllowed(rtGit(dir, ['push', '-q', 'origin', 'develop'], hhAlpha));
      const theirs = rtRev(dir, 'develop');
      rtOk(dir, ['reset', '-q', '--hard', 'HEAD~1'], hhAlpha);
      assertAllowed(rtCommit(dir, hhAlpha, {}, 'd3.txt'));
      const force = rtGit(dir, ['push', '-q', '--force', 'origin', 'develop'], hhAlpha);
      if (label === 'unbound') {
        assertAllowed(force);
        continue;
      }
      rtRefused(force, 'force-push-mainline',
        new RegExp(`this push replaces origin's develop \\(${theirs.slice(0, 12)}\\) with [0-9a-f]{12}, which does not contain it\\. Only the owner rewrites develop`));
      rtRefused(rtGit(dir, ['push', '-q', 'origin', ':develop'], hhAlpha), 'delete-mainline', /this push deletes develop on origin\. /);
      assertAllowed(rtGit(dir, ['push', '-q', '--force', '--dry-run', 'origin', 'develop'], hhAlpha, RT_OWNER));
    }
  });

  test('runtime git hooks (C1): protectedBranches with no binding is the command guard\'s default (main, master), the mainline first when it is neither; a binding decides alone', () => {
    rtSetup();
    const got = JSON.parse(rtNode(`
      const pp = await import(${JSON.stringify(rtUrl('git-hooks/pre-push.mjs'))});
      const bound = (v) => ({ schema: 1, bindings: { 'command-guard': { MAINLINE: v } } });
      process.stdout.write(JSON.stringify({
        main: pp.protectedBranches({ schema: 1 }, 'main'),
        develop: pp.protectedBranches({ schema: 1 }, 'develop'),
        none: pp.protectedBranches(null, 'main'),
        bound: pp.protectedBranches(bound(['main']), 'main'),
        invalidDevelop: pp.protectedBranches(bound(['bad name']), 'develop'),
        invalidMaster: pp.protectedBranches(bound([]), 'master'),
        fieldMain: pp.protectedBranches({ schema: 1, mainline: 'main' }, 'main'),
        fieldDevelop: pp.protectedBranches({ schema: 1, mainline: 'develop' }, 'develop'),
        fieldList: pp.protectedBranches({ schema: 1, mainline: ['develop', 'release'] }, 'develop'),
        boundOverField: pp.protectedBranches({ schema: 1, mainline: 'develop', bindings: { 'command-guard': { MAINLINE: ['main'] } } }, 'develop'),
      }));`));
    assert.deepStrictEqual(got, {
      main: ['main', 'master'],
      develop: ['develop', 'main', 'master'],
      none: ['main', 'master'],
      bound: ['main'],
      invalidDevelop: ['develop', 'main', 'master'],
      invalidMaster: ['master', 'main'],
      // DEC-61: the mainline field joins the default; an explicit binding decides alone (the mainline still first)
      fieldMain: ['main', 'master'],
      fieldDevelop: ['develop', 'main', 'master'],
      fieldList: ['develop', 'release', 'main', 'master'],
      boundOverField: ['develop', 'main'],
    });
  });

  test('runtime git hooks (DEC-61): mainline develop and no MAINLINE binding: a push that deletes master is refused (delete-mainline)', () => {
    const dir = rtRepo(hhAlpha, { branch: 'develop', json: { schema: 1, mainline: 'develop' } });
    const tip = rtRev(dir, 'develop');
    const r = rtSpawn(path.join(hhAlpha, 'bin', 'harness'), ['git-hook', 'pre-push', 'origin', 'x'], {
      cwd: dir, env: rtEnv(hhAlpha), input: `(delete) ${RT_ZERO} refs/heads/master ${tip}\n`,
    });
    assert.strictEqual(r.status, 1, `exit ${r.status}: ${r.stderr}`);
    rtRefused(r, 'delete-mainline', /this push deletes master on origin\. /);
  });

  test('runtime git hooks (C1): pre-push DEFAULT_PROTECTED equals the command guard template\'s MAINLINE line', () => {
    rtSetup();
    const src = fs.readFileSync(path.join(RT_SKILL, 'templates', 'command-guard.mjs'), 'utf8');
    const m = src.match(/^export const MAINLINE = (\[[^\]]*\]);$/m);
    assert.ok(m, 'templates/command-guard.mjs: no one-line export const MAINLINE = [...]');
    const template = JSON.parse(m[1].replace(/'/g, '"'));
    const def = JSON.parse(rtNode(`const pp = await import(${JSON.stringify(rtUrl('git-hooks/pre-push.mjs'))}); process.stdout.write(JSON.stringify(pp.DEFAULT_PROTECTED ?? null));`));
    assert.deepStrictEqual(def, template);
  });

  test('runtime git hooks (C1): with no MAINLINE binding a push that deletes master is refused (delete-mainline) and logged', () => {
    const dir = rtRepo(hhAlpha);
    const main = rtRev(dir, 'main');
    const before = rtLog(hhAlpha, dir).length;
    const r = rtSpawn(path.join(hhAlpha, 'bin', 'harness'), ['git-hook', 'pre-push', 'origin', 'x'], {
      cwd: dir, env: rtEnv(hhAlpha), input: `(delete) ${RT_ZERO} refs/heads/master ${main}\n`,
    });
    assert.strictEqual(r.status, 1, `exit ${r.status}: ${r.stderr}`);
    rtRefused(r, 'delete-mainline', /this push deletes master on origin\. /);
    const e = rtLast(hhAlpha, dir, before);
    assert.strictEqual(e.decision, 'deny');
    assert.strictEqual(e.rule, 'delete-mainline');
  });

  test('runtime git hooks: home host beta, home alpha: main commits and pushes refused, a branch commits, a sync and pack-refs pass', () => {
    const dir = rtRepo(hhBeta, { json: { schema: 1, home: 'alpha' } });
    const before = rtLog(hhBeta, dir).length;
    rtRefused(rtCommit(dir, hhBeta), 'home-host', /main commits only on alpha \(\.agents\/harness\.json home\); this host is beta\./);
    const e = rtLast(hhBeta, dir, before);
    assert.strictEqual(e.rule, 'home-host');
    assert.strictEqual(e.host, 'beta');
    assertAllowed(rtGit(dir, ['reset', '-q'], hhBeta)); // a transaction that leaves main where it is
    assert.strictEqual(rtLog(hhBeta, dir).length, before + 1, 'a reset to HEAD was logged');
    rtOk(dir, ['switch', '-qc', 'fix/h'], hhBeta);
    assertAllowed(rtCommit(dir, hhBeta));
    rtOk(dir, ['switch', '-q', 'main'], hhBeta);
    const bare = rtBare(dir, hhBeta);
    const theirs = rtSecondPush(bare, hhBeta);
    rtOk(dir, ['fetch', '-q', 'origin'], hhBeta);
    assertAllowed(rtGit(dir, ['merge', '-q', '--ff-only', 'origin/main'], hhBeta));
    assert.strictEqual(rtRev(dir, 'main'), theirs, 'the sync moved main');
    rtOk(dir, ['switch', '-qc', 'fix/h2'], hhBeta);
    assertAllowed(rtCommit(dir, hhBeta, {}, 'h2.txt'));
    rtOk(dir, ['switch', '-q', 'main'], hhBeta);
    rtRefused(rtGit(dir, ['merge', '-q', '--ff-only', 'fix/h2'], hhBeta), 'home-host',
      /main moves on this host \(beta\) only to what a remote main holds; \.agents\/harness\.json home is alpha\./);
    assert.strictEqual(rtRev(dir, 'main'), theirs, 'main did not move');
    assertAllowed(rtGit(dir, ['pack-refs', '--all'], hhBeta));
    assert.strictEqual(rtRev(dir, 'main'), theirs, 'pack-refs kept main');
    assertAllowed(rtCommit(dir, hhBeta, RT_OWNER));
    rtRefused(rtGit(dir, ['push', '-q', 'origin', 'main'], hhBeta), 'home-host', /main is pushed only from alpha \(\.agents\/harness\.json home\); this host is beta\./);
  });

  test('runtime git hooks (r1b): on main, git rm .agents/harness.json then a commit is refused as a main commit is (home-host), main unchanged', () => {
    const dir = rtRepo(hhBeta, { json: { schema: 1, home: 'alpha' } });
    const HOME_HOST = /main commits only on alpha \(\.agents\/harness\.json home\); this host is beta\./;
    // control: a main commit with harness.json in place
    rtRefused(rtCommit(dir, hhBeta), 'home-host', HOME_HOST);
    const head = rtRev(dir, 'main');
    rtOk(dir, ['rm', '-q', '.agents/harness.json'], hhBeta);
    const r = rtGit(dir, ['commit', '-qm', 'drop harness.json'], hhBeta);
    rtRefused(r, 'home-host', HOME_HOST);
    assert.strictEqual(rtRev(dir, 'main'), head, 'main did not move');
  });

  test('runtime git hooks (r1c hole 2): a feature that deleted .agents/harness.json pushing feature:main is refused (push-mainline) as the control push is; origin main stays', () => {
    const dir = rtRepo(hhAlpha);
    const bare = rtBare(dir, hhAlpha);
    const originMain = rtOk(bare, ['rev-parse', 'main'], hhAlpha);
    const pushLine = (branch) => {
      const r = rtGit(dir, ['push', '-q', 'origin', `${branch}:main`], hhAlpha);
      rtRefused(r, 'push-mainline');
      assert.strictEqual(rtOk(bare, ['rev-parse', 'main'], hhAlpha), originMain, `${branch}: origin main did not move`);
      const line = r.stderr.split('\n').find((l) => l.startsWith('harness: push-mainline: '));
      return line.replace(/\b[0-9a-f]{12}\b/g, '<sha>');
    };
    rtOk(dir, ['switch', '-qc', 'fix/p'], hhAlpha);
    assertAllowed(rtCommit(dir, hhAlpha, {}, 'p.txt'));
    const control = pushLine('fix/p');
    rtOk(dir, ['switch', '-q', 'main'], hhAlpha);
    rtOk(dir, ['switch', '-qc', 'fix/q'], hhAlpha);
    rtOk(dir, ['rm', '-q', '.agents/harness.json'], hhAlpha);
    assertAllowed(rtGit(dir, ['commit', '-qm', 'drop harness.json'], hhAlpha));
    assert.ok(!fs.existsSync(path.join(dir, '.agents', 'harness.json')), 'the checkout has no harness.json');
    assert.strictEqual(pushLine('fix/q'), control, 'the push of the feature without harness.json is refused as the control is');
  });

  test('runtime git hooks (r1c): guardValues reads refs/heads/<HARNESS_STUB_MAINLINE>, else HEAD, else the working tree; a name that is no branch name or starts with - reads no ref', () => {
    // main holds project from-main; HEAD (fix/s) holds from-head; the working tree holds from-tree
    const dir = rtRepo(hhAlpha, { json: { schema: 1, project: 'from-main' } });
    // a branch named -x that holds the file too, made with update-ref (git branch refuses the name)
    rtOk(dir, ['update-ref', 'refs/heads/-x', 'main'], hhAlpha);
    rtOk(dir, ['switch', '-qc', 'fix/s'], hhAlpha);
    fs.writeFileSync(path.join(dir, '.agents', 'harness.json'), `${JSON.stringify({ schema: 1, project: 'from-head' })}\n`);
    rtOk(dir, ['add', '.agents/harness.json'], hhAlpha);
    assertAllowed(rtGit(dir, ['commit', '-qm', 'HEAD holds from-head'], hhAlpha));
    fs.writeFileSync(path.join(dir, '.agents', 'harness.json'), `${JSON.stringify({ schema: 1, project: 'from-tree' })}\n`);
    const trace = path.join(rtTmp('trace'), 'git.trace');
    const probe = (stub) => JSON.parse(rtNode(`
      import { guardValues } from ${JSON.stringify(rtUrl('git-hooks/common.mjs'))};
      process.env.GIT_TRACE = ${JSON.stringify(trace)};
      const env = ${JSON.stringify(stub === undefined ? {} : { HARNESS_STUB_MAINLINE: stub })};
      const g = guardValues(${JSON.stringify(RT_SKILL)}, ${JSON.stringify(dir)}, env);
      process.stdout.write(JSON.stringify({ source: g.source, project: g.project, harness: g.harness }));
    `));
    assert.deepStrictEqual(probe('main'), { source: 'mainline', project: 'from-main', harness: true });
    assert.deepStrictEqual(probe(undefined), { source: 'head', project: 'from-head', harness: true });
    for (const bad of ['a b', '-x']) {
      fs.rmSync(trace, { force: true });
      assert.deepStrictEqual(probe(bad), { source: 'head', project: 'from-head', harness: true }, `HARNESS_STUB_MAINLINE ${JSON.stringify(bad)}`);
      const seen = fs.existsSync(trace) ? fs.readFileSync(trace, 'utf8') : '';
      assert.ok(seen.includes('HEAD:.agents/harness.json'), `the trace shows the HEAD read: ${seen}`);
      assert.ok(!seen.includes(`refs/heads/${bad}`), `a ref was read with ${JSON.stringify(bad)}: ${seen}`);
    }
    // a first install: no commit holds the file, the working tree does
    const fresh = rtTmp('fresh');
    rtOk(fresh, ['init', '-q', '-b', 'main'], hhAlpha);
    fs.mkdirSync(path.join(fresh, '.agents'));
    fs.writeFileSync(path.join(fresh, '.agents', 'harness.json'), `${JSON.stringify({ schema: 1, project: 'first' })}\n`);
    const g = JSON.parse(rtNode(`
      import { guardValues } from ${JSON.stringify(rtUrl('git-hooks/common.mjs'))};
      const g = guardValues(${JSON.stringify(RT_SKILL)}, ${JSON.stringify(fresh)}, { HARNESS_STUB_MAINLINE: 'main' });
      process.stdout.write(JSON.stringify({ source: g.source, project: g.project, harness: g.harness }));
    `));
    assert.deepStrictEqual(g, { source: 'worktree', project: 'first', harness: true });
  });

  test('runtime git hooks (fx4g): a committed harness.json that names no mainline: MAINLINE is the stub\'s baked name, else the template\'s; a bound mainline wins', () => {
    const unbound = rtRepo(hhAlpha, { branch: 'trunk', json: { schema: 1, bindings: { 'command-guard': {} } } });
    const probe = (dir, env) => JSON.parse(rtNode(`
      import { guardValues } from ${JSON.stringify(rtUrl('git-hooks/common.mjs'))};
      const g = guardValues(${JSON.stringify(RT_SKILL)}, ${JSON.stringify(dir)}, ${JSON.stringify(env)});
      process.stdout.write(JSON.stringify({ source: g.source, MAINLINE: g.values.MAINLINE }));
    `));
    assert.deepStrictEqual(probe(unbound, { HARNESS_STUB_MAINLINE: 'trunk' }), { source: 'mainline', MAINLINE: 'trunk' });
    assert.strictEqual(probe(unbound, {}).MAINLINE, 'main', 'no stub mainline: the template default');
    assert.strictEqual(probe(unbound, { HARNESS_STUB_MAINLINE: '-x' }).MAINLINE, 'main', 'an invalid stub mainline: the template default');
    const bound = rtRepo(hhAlpha, { branch: 'trunk', json: { schema: 1, mainline: 'release', bindings: { 'command-guard': {} } } });
    assert.deepStrictEqual(probe(bound, { HARNESS_STUB_MAINLINE: 'trunk' }), { source: 'mainline', MAINLINE: 'release' }, 'the file binds the mainline');
  });

  test('runtime git hooks (fx4g): stubs that bake trunk while the committed harness.json names no mainline: a --no-verify commit on trunk is refused, the owner commits', () => {
    const json = { schema: 1, bindings: { 'command-guard': {} } };
    const dir = rtRepo(hhAlpha, { branch: 'trunk', json });
    // the working tree names trunk, uncommitted (as migrate --apply leaves it), and the stubs bake it
    fs.writeFileSync(path.join(dir, '.agents', 'harness.json'), `${JSON.stringify({ ...json, mainline: 'trunk' }, null, 2)}\n`);
    rtNode(`import { writeStubs } from ${JSON.stringify(rtUrl('stubs/index.mjs'))}; await writeStubs({ top: ${JSON.stringify(dir)} });`);
    assert.match(fs.readFileSync(path.join(dir, '.githooks', 'reference-transaction'), 'utf8'), /^MAINLINE='trunk'$/m);
    assert.strictEqual(rtOk(dir, ['show', 'trunk:.agents/harness.json'], hhAlpha).includes('mainline'), false, 'the committed file names no mainline');
    const tip = rtRev(dir, 'trunk');
    // the commit of that output (harness.json and the stubs), with pre-commit skipped
    rtOk(dir, ['add', '-A'], hhAlpha);
    assertRefused(rtGit(dir, ['commit', '--no-verify', '-qm', 'bypass'], hhAlpha), /this move of trunk/);
    assert.strictEqual(rtRev(dir, 'trunk'), tip, 'trunk did not move');
    assertAllowed(rtGit(dir, ['commit', '--no-verify', '-qm', 'owner'], hhAlpha, RT_OWNER));
    assert.notStrictEqual(rtRev(dir, 'trunk'), tip, 'the owner moved trunk');
  });

  test('runtime git hooks: with home unset beta moves main; a host.json with no host turns the home-host check off and says so', () => {
    const plain = rtRepo(hhBeta);
    assertAllowed(rtCommit(plain, hhBeta));
    rtOk(plain, ['switch', '-qc', 'fix/p'], hhBeta);
    assertAllowed(rtCommit(plain, hhBeta, {}, 'p.txt'));
    rtOk(plain, ['switch', '-q', 'main'], hhBeta);
    assertAllowed(rtGit(plain, ['merge', '-q', '--ff-only', 'fix/p'], hhBeta));
    const named = rtRepo(hhNoName, { json: { schema: 1, home: 'alpha' } });
    const r = rtCommit(named, hhNoName);
    assertAllowed(r);
    assert.ok(r.stderr.includes('harness: this host has no name in host.json, so the home-host check (home alpha) is off: harness install --host <name>'), r.stderr);
  });

  test('runtime git hooks: .githooks/<name>.local runs after the guard, when executable, with the same args and stdin', () => {
    const dir = rtRepo(hhAlpha);
    const mark = path.join(rtTmp('mark'), 'marker');
    const local = path.join(dir, '.githooks', 'pre-commit.local');
    const writes = `#!/bin/sh\necho ran >>'${mark}'\n`;
    rtOk(dir, ['switch', '-qc', 'fix/l'], hhAlpha);
    fs.writeFileSync(local, writes, { mode: 0o755 });
    assertAllowed(rtCommit(dir, hhAlpha));
    assert.ok(fs.existsSync(mark), 'the .local hook ran');
    fs.rmSync(mark);
    fs.writeFileSync(local, '#!/bin/sh\nexit 5\n');
    assert.notStrictEqual(rtCommit(dir, hhAlpha).status, 0, 'a .local exit 5 refuses the commit');
    fs.writeFileSync(local, writes);
    fs.chmodSync(local, 0o644);
    assertAllowed(rtCommit(dir, hhAlpha));
    assert.ok(!fs.existsSync(mark), 'a non-executable .local ran');
    fs.chmodSync(local, 0o755);
    rtOk(dir, ['switch', '-qc', 'task/p2-40'], hhAlpha);
    assertRefused(rtCommit(dir, hhAlpha), /holds no row/);
    assert.ok(!fs.existsSync(mark), 'the .local ran after the guard refused');
    rtOk(dir, ['switch', '-q', 'fix/l'], hhAlpha);
    const bare = rtBare(dir, hhAlpha);
    const rec = path.join(rtTmp('rec'), 'rec');
    fs.writeFileSync(path.join(dir, '.githooks', 'pre-push.local'), `#!/bin/sh\nprintf '%s\\n' "$@" >'${rec}'\ncat >>'${rec}'\n`, { mode: 0o755 });
    assertAllowed(rtGit(dir, ['push', '-q', 'origin', 'fix/l'], hhAlpha));
    assert.strictEqual(fs.readFileSync(rec, 'utf8'), `origin\n${bare}\nrefs/heads/fix/l ${rtRev(dir, 'fix/l')} refs/heads/fix/l ${RT_ZERO}\n`);
  });

  test('runtime git hooks: fail-open (G9): a guard the runtime cannot bind passes a branch commit, logged failopen, and refuses a main commit', () => {
    const dir = rtRepo(hhAlpha);
    rtOk(dir, ['switch', '-qc', 'fix/o'], hhAlpha);
    let before = rtLog(hhOpen, dir).length;
    const r = rtCommit(dir, hhOpen);
    assertAllowed(r);
    assert.ok(r.stderr.includes('harness git-hook pre-commit: harness-guard.sh: the SCOPE line is not where the runtime binds it; passed (the change is not to main).'), r.stderr);
    let e = rtLast(hhOpen, dir, before);
    assert.strictEqual(e.decision, 'failopen');
    assert.strictEqual(e.rule, 'guard-error');
    assert.strictEqual(e.cmd, 'pre-commit');
    rtOk(dir, ['switch', '-q', 'main'], hhOpen);
    before = rtLog(hhOpen, dir).length;
    const m = rtCommit(dir, hhOpen);
    assert.notStrictEqual(m.status, 0, 'a main commit went through a broken runtime');
    assert.ok(m.stderr.includes('harness git-hook pre-commit: harness-guard.sh: the SCOPE line is not where the runtime binds it; the change to main is refused until the runtime works (harness doctor).'), m.stderr);
    e = rtLast(hhOpen, dir, before);
    assert.strictEqual(e.decision, 'deny');
    assert.strictEqual(e.rule, 'guard-error');
  });

  // GIT_HOOK_UNDER_TEST points this test at another copy of git-hook.mjs.
  test('runtime git-hook (C7): its inline HOOK_NAMES equals STUB_NAMES, and every static import is a node: built-in', () => {
    const file = process.env.GIT_HOOK_UNDER_TEST || path.join(RT_SKILL, 'runtime', 'commands', 'git-hook.mjs');
    const src = fs.readFileSync(file, 'utf8');
    const m = src.match(/^const HOOK_NAMES = (\[[^\]]*\]);$/m);
    assert.ok(m, `${file}: no one-line const HOOK_NAMES = [...]`);
    const names = JSON.parse(m[1].replace(/'/g, '"'));
    const stubNames = JSON.parse(rtNode(`import { STUB_NAMES } from '${rtUrl('stubs/index.mjs')}'; console.log(JSON.stringify(STUB_NAMES));`));
    assert.deepStrictEqual(names, stubNames, `HOOK_NAMES ${JSON.stringify(names)} is not STUB_NAMES ${JSON.stringify(stubNames)}`);
    const froms = [...src.matchAll(/^import\s+(?:[^;]*?\sfrom\s+)?['"]([^'"]+)['"]/gm)].map((x) => x[1]);
    assert.ok(froms.length > 0, `${file}: no static import found`);
    assert.deepStrictEqual(froms.filter((x) => !x.startsWith('node:')), [], `${file}: a static import that is not node:`);
  });

  test('runtime git hooks (C7): a runtime copy without runtime/guard/log.mjs still answers G9: a branch commit passes with the guard-error line, a main commit is refused', () => {
    rtSetup();
    const root = rtTmp('broken');
    const copy = path.join(root, 'copy');
    fs.cpSync(RT_SKILL, copy, { recursive: true, filter: (p) => !p.endsWith('.test.mjs') });
    const hh = path.join(root, 'hh');
    fs.mkdirSync(path.join(hh, 'runtime'), { recursive: true });
    fs.symlinkSync(copy, path.join(hh, 'runtime', 'current'));
    rtNode(`import { writeShim } from ${JSON.stringify(rtUrl('install/shim.mjs'))}; writeShim({ harnessHome: ${JSON.stringify(hh)}, node: process.execPath });`);
    const dir = rtRepo(hh);
    fs.rmSync(path.join(copy, 'runtime', 'guard', 'log.mjs'));
    rtOk(dir, ['switch', '-qc', 'fix/c7'], hh);
    const r = rtCommit(dir, hh);
    assertAllowed(r);
    assert.ok(/^harness git-hook pre-commit: .*; passed \(the change is not to main\)\.$/m.test(r.stderr), r.stderr);
    rtOk(dir, ['switch', '-q', 'main'], hh);
    const m = rtCommit(dir, hh);
    assert.notStrictEqual(m.status, 0, 'a main commit went through a runtime with no log.mjs');
    assert.ok(m.stderr.includes('; the change to main is refused until the runtime works (harness doctor).'), m.stderr);
  });

  test('runtime git hooks (G9-M): with a broken runtime the stub\'s mainline decides, not the working tree: harness.json edited to name trunk, a main commit is still refused naming main; a branch commit passes', () => {
    rtSetup();
    const root = rtTmp('broken-m');
    const copy = path.join(root, 'copy');
    fs.cpSync(RT_SKILL, copy, { recursive: true, filter: (p) => !p.endsWith('.test.mjs') });
    const hh = path.join(root, 'hh');
    fs.mkdirSync(path.join(hh, 'runtime'), { recursive: true });
    fs.symlinkSync(copy, path.join(hh, 'runtime', 'current'));
    rtNode(`import { writeShim } from ${JSON.stringify(rtUrl('install/shim.mjs'))}; writeShim({ harnessHome: ${JSON.stringify(hh)}, node: process.execPath });`);
    const dir = rtRepo(hh);
    fs.rmSync(path.join(copy, 'runtime', 'guard', 'log.mjs'));
    // an uncommitted edit: the working tree names another mainline
    fs.writeFileSync(path.join(dir, '.agents', 'harness.json'), `${JSON.stringify({ schema: 1, mainline: 'trunk' }, null, 2)}\n`);
    const mainBefore = rtRev(dir, 'main');
    const m = rtCommit(dir, hh);
    assert.notStrictEqual(m.status, 0, 'a main commit went through a broken runtime whose working tree names trunk');
    assert.ok(m.stderr.includes('; the change to main is refused until the runtime works (harness doctor).'), m.stderr);
    assert.strictEqual(rtRev(dir, 'main'), mainBefore, 'main moved');
    rtOk(dir, ['switch', '-qc', 'fix/g9m'], hh);
    const r = rtCommit(dir, hh);
    assertAllowed(r);
    assert.ok(/^harness git-hook pre-commit: .*; passed \(the change is not to main\)\.$/m.test(r.stderr), r.stderr);
  });

  test('runtime git hooks (C7): a runtime copy without runtime/stubs/index.mjs still loads git-hook: a branch commit passes and the commit guard still runs', () => {
    rtSetup();
    const root = rtTmp('nostubs');
    const copy = path.join(root, 'copy');
    fs.cpSync(RT_SKILL, copy, { recursive: true, filter: (p) => !p.endsWith('.test.mjs') });
    const hh = path.join(root, 'hh');
    fs.mkdirSync(path.join(hh, 'runtime'), { recursive: true });
    fs.symlinkSync(copy, path.join(hh, 'runtime', 'current'));
    rtNode(`import { writeShim } from ${JSON.stringify(rtUrl('install/shim.mjs'))}; writeShim({ harnessHome: ${JSON.stringify(hh)}, node: process.execPath });`);
    const dir = rtRepo(hh);
    fs.rmSync(path.join(copy, 'runtime', 'stubs', 'index.mjs'));
    rtOk(dir, ['switch', '-qc', 'fix/c7'], hh);
    const r = rtCommit(dir, hh);
    assertAllowed(r);
    assert.ok(!r.stderr.includes('Cannot find module'), r.stderr);
    rtOk(dir, ['switch', '-qc', 'task/p2-70'], hh);
    assertRefused(rtCommit(dir, hh), /carries P2-70, which holds no row/);
  });

  test('runtime git hooks: git-hook turns a .local exit of 127 into 1, so it never reads as a gone node', () => {
    const dir = rtRepo(hhAlpha);
    rtOk(dir, ['switch', '-qc', 'fix/l127'], hhAlpha);
    fs.writeFileSync(path.join(dir, '.githooks', 'pre-commit.local'), '#!/bin/sh\nexit 127\n', { mode: 0o755 });
    const r = rtSpawn(path.join(hhAlpha, 'bin', 'harness'), ['git-hook', 'pre-commit'], { cwd: dir, env: rtEnv(hhAlpha), input: '' });
    assert.strictEqual(r.status, 1, `git-hook pre-commit with a .local exit 127: ${r.status} ${r.stderr}`);
    assert.notStrictEqual(rtCommit(dir, hhAlpha).status, 0, 'a .local exit 127 let the commit through');
  });

  test('runtime git hooks: no harness here (no .agents/harness.json): main and a branch commit, no guard-log line', () => {
    const dir = rtRepo(hhAlpha, { json: null });
    assertAllowed(rtCommit(dir, hhAlpha));
    rtOk(dir, ['switch', '-qc', 'fix/n'], hhAlpha);
    assertAllowed(rtCommit(dir, hhAlpha));
    assert.strictEqual(rtLog(hhAlpha, dir).length, 0);
  });

  test('runtime git hooks: harness git-hook with no name or an unknown one prints its usage and exits 1', () => {
    rtSetup();
    const shim = path.join(hhAlpha, 'bin', 'harness');
    for (const args of [['git-hook'], ['git-hook', 'post-commit']]) {
      const r = rtSpawn(shim, args, { cwd: rtHome, env: rtEnv(hhAlpha), input: '' });
      assert.strictEqual(r.status, 1, `${args.join(' ')}: exit ${r.status}`);
      assert.strictEqual(r.stderr, 'harness git-hook: usage: harness git-hook <pre-commit|pre-merge-commit|reference-transaction|pre-push> [args...]\n');
    }
  });

  // -- runtime git hooks: scope, landing and precommit (S4 12c) --
  // Its own HARNESS_HOME (host alpha), installed as above, with two files of its runtime copy replaced by
  // stand-ins that record what they get: templates/scripts/review-gate.mjs and runtime/testing/precommit.mjs.
  // Their paths are baked into their text: the hook env carries nothing from the test.

  console.log('\nharness guard: runtime git hooks: scope, landing and precommit');

  const scHH = rtTmp('hh-cases');
  const scRecDir = rtTmp('rec');
  const SC_GATE_REC = path.join(scRecDir, 'gate.jsonl');
  const SC_GATE_TOGGLE = path.join(scRecDir, 'gate.refuse');
  const SC_PRE_REC = path.join(scRecDir, 'precommit.jsonl');
  const SC_PRE_TOGGLE = path.join(scRecDir, 'precommit.code');
  const SC_BASE_REC = path.join(scRecDir, 'base-gate.jsonl');
  const SC_BIND_FILE = path.join(scRecDir, 'trunk.json');
  fs.writeFileSync(SC_BIND_FILE, `${JSON.stringify({ schema: 1, mainline: 'trunk' })}\n`);
  // G2: a bindings file naming mainline trunk, a bindings ref and NODE_OPTIONS on the git line; the gate gets none
  const SC_G2 = { HARNESS_BINDINGS: SC_BIND_FILE, HARNESS_BINDINGS_REF: 'HEAD~1', NODE_OPTIONS: '--no-warnings' };

  /** A review gate that records {argv, cwd, HARNESS_BINDINGS, HARNESS_BINDINGS_REF, NODE_OPTIONS}; it passes unless toggle exists. */
  const scGateText = (rec, toggle) => [
    "import fs from 'node:fs';",
    `const rec = ${JSON.stringify(rec)};`,
    `const toggle = ${JSON.stringify(toggle)};`,
    'const v = (k) => (process.env[k] === undefined ? null : process.env[k]);',
    "const seen = { argv: process.argv.slice(2), cwd: process.cwd(), HARNESS_BINDINGS: v('HARNESS_BINDINGS'), HARNESS_BINDINGS_REF: v('HARNESS_BINDINGS_REF'), NODE_OPTIONS: v('NODE_OPTIONS') };",
    "fs.appendFileSync(rec, JSON.stringify(seen) + '\\n');",
    "if (fs.existsSync(toggle)) { process.stdout.write('Landing: x REFUSE\\n'); process.exit(1); }",
    "process.stdout.write('Landing: x PASS — stand-in\\n');",
    '',
  ].join('\n');
  /** runPrecommit that records {top, staged, project} and returns the number in its toggle file (0 when absent). */
  const scPrecommitText = [
    "import fs from 'node:fs';",
    `const rec = ${JSON.stringify(SC_PRE_REC)};`,
    `const toggle = ${JSON.stringify(SC_PRE_TOGGLE)};`,
    'export async function runPrecommit({ top, bindings, staged }) {',
    "  fs.appendFileSync(rec, JSON.stringify({ top, staged, project: bindings && bindings.data && bindings.data.project }) + '\\n');",
    '  let code = 0;',
    "  try { code = Number(fs.readFileSync(toggle, 'utf8').trim()); } catch { code = 0; }",
    '  return code;',
    '}',
    '',
  ].join('\n');

  let scRuntime = null;
  try {
    rtSetup();
    scRuntime = rtNode(`
      import { copyRuntime, setCurrent } from ${JSON.stringify(rtUrl('install/copy.mjs'))};
      import { writeHost, defaultModels } from ${JSON.stringify(rtUrl('install/hostfile.mjs'))};
      import { writeShim } from ${JSON.stringify(rtUrl('install/shim.mjs'))};
      const skillDir = ${JSON.stringify(RT_SKILL)};
      const hh = ${JSON.stringify(scHH)};
      const rt = copyRuntime({ skillDir, agentsDir: ${JSON.stringify(path.join(ROOT, 'agents'))}, harnessHome: hh });
      setCurrent(hh, rt.v);
      writeHost(hh, { host: 'alpha', models: defaultModels(skillDir) });
      writeShim({ harnessHome: hh, node: process.execPath });
      process.stdout.write(rt.dir);
    `);
    for (const [rel, text] of [
      [['templates', 'scripts', 'review-gate.mjs'], scGateText(SC_GATE_REC, SC_GATE_TOGGLE)],
      [['runtime', 'testing', 'precommit.mjs'], scPrecommitText],
    ]) {
      const file = path.join(scRuntime, ...rel);
      assert.ok(fs.statSync(file).isFile(), `the runtime copy has ${rel.join('/')}`);
      fs.writeFileSync(file, text);
    }
  } catch (error) {
    scRuntime = error;
  }
  const scSetup = () => {
    if (typeof scRuntime !== 'string') throw new Error(`the stand-in runtime install failed: ${scRuntime && scRuntime.message}`);
  };

  const scRepo = (opts) => {
    scSetup();
    return rtRepo(scHH, opts);
  };
  const scGit = (cwd, args, extra = {}) => rtGit(cwd, args, scHH, extra);
  const scOk = (cwd, args, extra = {}) => rtOk(cwd, args, scHH, extra);
  const scCommit = (dir, extra = {}, file = 'work.txt') => rtCommit(dir, scHH, extra, file);
  const scReg = (dir, rows, header = PLAIN_HEADER) => rtRegistry(dir, '.claude/registry.md', rows, header);
  const scWorktree = (dir, rel, branch) => {
    const target = path.resolve(dir, rel);
    scOk(dir, ['worktree', 'add', '-q', target, '-b', branch]);
    return fs.realpathSync(target);
  };
  const scDetached = (dir, rel) => scOk(dir, ['worktree', 'add', '-q', '--detach', path.resolve(dir, rel)]);
  const scRecords = (file) => (fs.existsSync(file)
    ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
    : []);
  /** A repository whose .claude/registry.md is tracked (committed by the owner with no row held). */
  const scTracked = (json = { schema: 1 }) => {
    const dir = scRepo({ json });
    fs.writeFileSync(path.join(dir, '.gitignore'), '.worktrees/\n');
    scOk(dir, ['add', '-A']);
    scOk(dir, ['commit', '-qm', 'track the registry'], RT_OWNER);
    return dir;
  };
  /** task/held in .worktrees/held with a commit of its own to `file`, its row held. */
  const scHeldWork = ({ json, file = 'held.txt' } = {}) => {
    const dir = scRepo(json ? { json } : {});
    const wt = scWorktree(dir, '.worktrees/held', 'task/held');
    scReg(dir, '| 1 | held | 2 | task/held | `.worktrees/held` | 2026-10-09T10:00Z |', WT_HEADER);
    fs.writeFileSync(path.join(wt, file), 'held\n');
    scOk(wt, ['add', file]);
    assertAllowed(scGit(wt, ['commit', '-qm', 'held work']));
    return { dir, wt };
  };
  /** A conflicted merge of `branch` into main, resolved and staged: the commit that concludes it runs pre-commit. */
  const scConflicted = (dir, branch) => {
    fs.writeFileSync(path.join(dir, 'work.txt'), 'main\n');
    scOk(dir, ['add', 'work.txt']);
    assertAllowed(scGit(dir, ['commit', '-qm', 'main work']));
    assert.notStrictEqual(scGit(dir, ['merge', '--no-ff', '-m', `merge ${branch}`, branch]).status, 0, 'the merge conflicts');
    assert.ok(fs.existsSync(path.join(dir, '.git', 'MERGE_HEAD')), 'the merge is in progress');
    fs.writeFileSync(path.join(dir, 'work.txt'), 'resolved\n');
    scOk(dir, ['add', 'work.txt']);
  };
  /** task/x with one commit of its own (no row held anywhere), back on main. -> main's sha. */
  const scTaskX = (dir) => {
    scOk(dir, ['switch', '-qc', 'task/x']);
    assertAllowed(scCommit(dir, {}, 'x.txt'));
    scOk(dir, ['switch', '-q', 'main']);
    return rtRev(dir, 'main');
  };
  const SC_STILL_HELD = /merging 'task\/p2-20', which still holds a row in \.claude\/registry\.md.*release its row first/;
  const SC_HELD_WORK = /merging 'task\/held', which still holds a row.*release its row first/;
  const HEX40 = /^[0-9a-f]{40}$/;

  // ---- A. scope parity: the copy-mode cases above, through the stubs and the runtime ----
  test('runtime scope: main commit refused while a held row has Worktree main', () => {
    const dir = scRepo();
    scReg(dir, '| 1 | `fix-b` | 1 | fix/b | main | 2026-10-09T10:00Z |', WT_HEADER);
    assertRefused(scCommit(dir), /not the task branch|not its task branch/);
  });

  test('runtime scope: linked worktree on id-less fix/login commits via its Branch cell and Worktree', () => {
    const dir = scRepo();
    const wt = scWorktree(dir, '.worktrees/fix-login', 'fix/login');
    scReg(dir, '| 1 | `fix-login` | 1 | `fix/login` | `.worktrees/fix-login` · 2 files | 2026-10-09T10:00Z |', WT_HEADER);
    assertAllowed(scCommit(wt));
  });

  test('runtime scope: row for the branch that locks another checkout refuses with "locks ... not this checkout"', () => {
    const dir = scRepo();
    scOk(dir, ['switch', '-qc', 'fix/login']);
    scDetached(dir, '.worktrees/elsewhere');
    scReg(dir, '| 1 | `fix-login` | 1 | fix/login | `.worktrees/elsewhere` | 2026-10-09T10:00Z |', WT_HEADER);
    assertRefused(scCommit(dir), /row for fix\/login locks .*elsewhere, not this checkout/);
  });

  test('runtime scope: a Worktree cell that does not resolve refuses every commit, naming the cell (fail closed)', () => {
    const dir = scRepo();
    scReg(dir, '| 1 | `fix-login` | 1 | fix/login | `.worktrees/gone` | 2026-10-09T10:00Z |', WT_HEADER);
    assertRefused(scCommit(dir), /row for fix\/login names Worktree '\.worktrees\/gone', which does not resolve: fix the cell in \.claude\/registry\.md/);
    fs.mkdirSync(path.join(dir, '.worktrees', 'gone'), { recursive: true });
    assertRefused(scCommit(dir), /row for fix\/login names Worktree '\.worktrees\/gone', which is no checkout of this repository \(git worktree list\): fix the cell/);
    fs.rmSync(path.join(dir, '.worktrees', 'gone'), { recursive: true });
    scDetached(dir, '.worktrees/gone');
    assertAllowed(scCommit(dir)); // a real checkout: it locks that one and not the main one
  });

  test('runtime scope: bindings.harness-guard SCOPE repo refuses the checkout-scope setup (one lock for the whole clone)', () => {
    const dir = scRepo({ json: { schema: 1, bindings: { 'harness-guard': { SCOPE: 'repo' } } } });
    scWorktree(dir, '.worktrees/fix-a', 'fix/a');
    scReg(dir, ROW_FIX_A, WT_HEADER);
    assertRefused(scCommit(dir), /a run holds a row in \.claude\/registry\.md and 'main' is not its task branch/);
  });

  test('runtime scope: a tracked registry allows a commit that only removes this task row', () => {
    const dir = scTracked();
    scOk(dir, ['switch', '-qc', 'task/T-AB-12-x']);
    scReg(dir, '| 1 | T-AB-12 | 1 | task/T-AB-12-x | main | 2026-10-09T10:00Z |', WT_HEADER);
    scOk(dir, ['add', '.claude/registry.md']);
    assertAllowed(scGit(dir, ['commit', '-qm', 'claim']));
    scReg(dir, '', WT_HEADER);
    fs.appendFileSync(path.join(dir, 'work.txt'), 'x\n');
    scOk(dir, ['add', '.claude/registry.md', 'work.txt']);
    assertRefused(scGit(dir, ['commit', '-qm', 'release and work']), /Claim the lock first/);
    scOk(dir, ['reset', '-q', 'work.txt']);
    assertAllowed(scGit(dir, ['commit', '-qm', 'release']));
  });

  test('runtime scope: idPattern EP-[0-9]+\\.[0-9]+ in harness.json lets ep-27.01-contract own EP-27.01', () => {
    const dir = scRepo({ json: { schema: 1, idPattern: 'EP-[0-9]+\\.[0-9]+' } });
    scReg(dir, '| 1 | EP-27.01 | 1 | seg/other | 2026-10-19T09:00Z |');
    assertRefused(scCommit(dir), /not its task branch/);
    scOk(dir, ['switch', '-qc', 'ep-27.01-contract']);
    assertAllowed(scCommit(dir));
    scOk(dir, ['switch', '-qc', 'ep-27.02-mock']);
    assertRefused(scCommit(dir), /Claim the lock first/); // a neighbouring dotted id: no row
  });

  test('runtime scope: a conflicted merge of a branch whose row is held, concluded with git commit, is refused (MERGE_HEAD); released, it commits', () => {
    const dir = scRepo();
    const wt = scWorktree(dir, '.worktrees/held', 'task/p2-20');
    scReg(dir, '| 1 | P2-20 | 2 | task/p2-20 | `.worktrees/held` | 2026-10-09T10:00Z |', WT_HEADER);
    fs.writeFileSync(path.join(wt, 'work.txt'), 'held\n');
    scOk(wt, ['add', 'work.txt']);
    assertAllowed(scGit(wt, ['commit', '-qm', 'held work']));
    scConflicted(dir, 'task/p2-20');
    assertRefused(scGit(dir, ['commit', '-qm', 'conclude merge']), SC_STILL_HELD);
    scReg(dir, '', WT_HEADER);
    assertAllowed(scGit(dir, ['commit', '-qm', 'conclude merge']));
    assert.ok(!fs.existsSync(path.join(dir, '.git', 'MERGE_HEAD')), 'the merge is concluded');
  });

  test('runtime scope, change mode (idPattern ""): a clean --no-ff merge of refs/heads/task/held is refused', () => {
    const { dir } = scHeldWork({ json: { schema: 1, idPattern: '' } });
    const tip = rtRev(dir, 'main');
    assertRefused(scGit(dir, ['merge', '--no-ff', '-m', 'merge', 'refs/heads/task/held']), SC_HELD_WORK);
    scGit(dir, ['merge', '--abort']);
    assert.strictEqual(rtRev(dir, 'main'), tip, 'main did not move');
  });

  test('runtime scope: git pull --no-ff origin task/held is refused', () => {
    const { dir, wt } = scHeldWork();
    const bare = path.join(rtTmp('origin'), 'origin.git');
    scOk(path.dirname(bare), ['init', '-q', '--bare', bare]);
    scOk(dir, ['remote', 'add', 'origin', bare]);
    assertAllowed(scGit(wt, ['push', '-q', 'origin', 'task/held']));
    assertAllowed(scGit(dir, ['fetch', '-q', 'origin']));
    assertRefused(scGit(dir, ['pull', '-q', '--no-ff', '--no-edit', 'origin', 'task/held']), SC_HELD_WORK);
  });

  test('runtime scope: a linked worktree reads the lock held in the main checkout', () => {
    const dir = scRepo();
    const wt = path.join(rtTmp('wt'), 'wt');
    scOk(dir, ['worktree', 'add', '-q', wt, '-b', 'task/T-QQ-1-wt']);
    assertRefused(scCommit(wt), /carries T-QQ-1, which holds no row/);
    scReg(dir, `| 1 | \`T-QQ-1\` | 1 | task/T-QQ-1-wt | ${wt} | 2026-10-09T11:00Z |`, WT_HEADER);
    assertAllowed(scCommit(wt));
  });

  test('runtime scope: a merge that only removes this task row from a tracked registry is not a release commit', () => {
    const dir = scTracked({ schema: 1, bindings: { 'harness-guard': { SCOPE: 'repo' } } });
    scReg(dir, '| 1 | T-AB-12 | 1 | seg/other | 2026-10-09T10:00Z |');
    scOk(dir, ['add', '.claude/registry.md']);
    scOk(dir, ['commit', '-qm', 'claim', '--no-verify'], RT_OWNER); // set-up: claimed on main
    // a side branch whose only change is the release; --no-verify: the row is still held here
    scOk(dir, ['switch', '-qc', 'side']);
    scReg(dir, '');
    scOk(dir, ['add', '.claude/registry.md']);
    scOk(dir, ['commit', '-qm', 'release', '--no-verify']);
    scOk(dir, ['switch', '-q', 'main']);
    scOk(dir, ['switch', '-qc', 'task/T-AB-12-x']);
    assertAllowed(scCommit(dir, {}, 'own.txt')); // its row is held: allowed
    assertRefused(scGit(dir, ['merge', '--no-ff', '-m', 'merge side', 'side']), /Claim the lock first/);
  });

  // ---- B. the landing check through the runtime (G2): a v14 repository with no committed gate ----
  test('runtime landing: a --no-ff merge into main runs the runtime gate with --landing <tree> --base <main before>, cwd the top, no bindings or NODE_* variable; it lands', () => {
    const dir = scRepo();
    const before = scTaskX(dir);
    const n = scRecords(SC_GATE_REC).length;
    assertAllowed(scGit(dir, ['merge', '--no-ff', '-m', 'land task/x', 'task/x'], SC_G2));
    const merged = rtRev(dir, 'main');
    assert.notStrictEqual(merged, before, 'the merge landed');
    assert.strictEqual(rtRev(dir, 'main^1'), before, 'main before is the first parent');
    const runs = scRecords(SC_GATE_REC).slice(n);
    assert.ok(runs.length >= 1, 'the runtime gate ran');
    const [first] = runs;
    assert.strictEqual(first.argv[0], '--landing');
    assert.match(first.argv[1], HEX40, `a tree id: ${first.argv[1]}`);
    assert.strictEqual(first.argv[1], rtRev(dir, 'main^{tree}'), 'the tree that landed');
    assert.deepStrictEqual(first.argv.slice(2, 4), ['--base', before]);
    assert.strictEqual(first.argv.length, 4, `no --trust without a remote: ${first.argv.join(' ')}`);
    for (const r of runs) {
      assert.strictEqual(r.cwd, dir, 'cwd the repository top');
      assert.strictEqual(r.HARNESS_BINDINGS, null, 'HARNESS_BINDINGS reached the gate');
      assert.strictEqual(r.HARNESS_BINDINGS_REF, null, 'HARNESS_BINDINGS_REF reached the gate');
      assert.strictEqual(r.NODE_OPTIONS, null, 'NODE_OPTIONS reached the gate');
      assert.deepStrictEqual(r.argv.slice(2, 4), ['--base', before]);
    }
    // the reference-transaction hook checks the same commit again, as a move of main
    assert.strictEqual(runs.length, 2, `pre-merge-commit and reference-transaction: ${JSON.stringify(runs.map((r) => r.argv))}`);
    assert.deepStrictEqual(runs[1].argv, ['--landing', `${merged}^{tree}`, '--base', before]);
  });

  test('runtime landing: the gate refusing, the merge is refused (the landing check refused this merge), main unchanged, one guard-log line landing-check', () => {
    const dir = scRepo();
    const before = scTaskX(dir);
    const logged = rtLog(scHH, dir).length;
    fs.writeFileSync(SC_GATE_TOGGLE, '');
    try {
      const r = scGit(dir, ['merge', '--no-ff', '-m', 'land task/x', 'task/x'], SC_G2);
      assertRefused(r, /the landing check refused this merge: Landing: x REFUSE\./);
    } finally {
      fs.rmSync(SC_GATE_TOGGLE, { force: true });
    }
    scGit(dir, ['merge', '--abort']);
    assert.strictEqual(rtRev(dir, 'main'), before, 'main did not move');
    const e = rtLast(scHH, dir, logged);
    assert.strictEqual(e.rule, 'landing-check');
    assert.strictEqual(e.decision, 'deny');
    assert.strictEqual(e.cmd, 'pre-merge-commit');
  });

  /** A --no-ff merge of branch into main with the gate refusing: refused, main at before. -> its guard-log line's {rule, decision, cmd, reason}. */
  const scMergeRefused = (dir, before, branch) => {
    const logged = rtLog(scHH, dir).length;
    fs.writeFileSync(SC_GATE_TOGGLE, '');
    let r;
    try {
      r = scGit(dir, ['merge', '--no-ff', '-m', `land ${branch}`, branch]);
    } finally {
      fs.rmSync(SC_GATE_TOGGLE, { force: true });
    }
    scGit(dir, ['merge', '--abort']);
    scGit(dir, ['reset', '-q', '--hard'], RT_OWNER);
    assertRefused(r, /the landing check refused this merge: Landing: x REFUSE\./);
    assert.strictEqual(rtRev(dir, 'main'), before, `${branch}: main did not move`);
    const e = rtLast(scHH, dir, logged);
    return { rule: e.rule, decision: e.decision, cmd: e.cmd, reason: e.reason };
  };
  /** branch off main with one commit that changes .agents/harness.json (edit: the new JSON; null: git rm), back on main. */
  const scHarnessJsonBranch = (dir, branch, edit) => {
    scOk(dir, ['switch', '-qc', branch]);
    if (edit === null) scOk(dir, ['rm', '-q', '.agents/harness.json']);
    else {
      fs.writeFileSync(path.join(dir, '.agents', 'harness.json'), `${JSON.stringify(edit, null, 2)}\n`);
      scOk(dir, ['add', '.agents/harness.json']);
    }
    assertAllowed(scGit(dir, ['commit', '-qm', `harness.json on ${branch}`]));
    scOk(dir, ['switch', '-q', 'main']);
  };

  test('runtime landing (r1b/r1c): a --no-ff merge of a branch that deleted .agents/harness.json is landing-checked as the same merge without the deletion', () => {
    const dir = scRepo();
    const before = scTaskX(dir);
    scHarnessJsonBranch(dir, 'task/y', null);
    const control = scMergeRefused(dir, before, 'task/x');
    assert.deepStrictEqual(control, { rule: 'landing-check', decision: 'deny', cmd: 'pre-merge-commit', reason: control.reason });
    assert.deepStrictEqual(scMergeRefused(dir, before, 'task/y'), control, 'the merge that deletes harness.json is refused as the control is');
  });

  test('runtime landing (r1c hole 1): a branch that sets mainline to another name in harness.json is landing-checked on its merge into main as the control is', () => {
    const dir = scRepo();
    const before = scTaskX(dir);
    scHarnessJsonBranch(dir, 'task/m', { schema: 1, mainline: 'trunk' });
    const control = scMergeRefused(dir, before, 'task/x');
    assert.deepStrictEqual(control, { rule: 'landing-check', decision: 'deny', cmd: 'pre-merge-commit', reason: control.reason });
    assert.deepStrictEqual(scMergeRefused(dir, before, 'task/m'), control, 'the merge that re-points mainline is refused as the control is');
  });

  test('runtime precommit (r1c control): an edit of harness.json committed on main by the owner applies from the next commit on, not to its own commit', () => {
    const dir = scRepo({ json: { schema: 1, project: 'p-old' } });
    fs.writeFileSync(path.join(dir, '.agents', 'harness.json'), `${JSON.stringify({ schema: 1, project: 'p-new' }, null, 2)}\n`);
    scOk(dir, ['add', '.agents/harness.json']);
    let n = scRecords(SC_PRE_REC).length;
    assertAllowed(scGit(dir, ['commit', '-qm', 'project p-new'], RT_OWNER));
    assert.deepStrictEqual(scRecords(SC_PRE_REC).slice(n).map((x) => x.project), ['p-old'], 'the commit that makes the edit runs under the old value');
    scOk(dir, ['switch', '-qc', 'fix/next']);
    n = scRecords(SC_PRE_REC).length;
    assertAllowed(scCommit(dir, {}, 'next.txt'));
    assert.deepStrictEqual(scRecords(SC_PRE_REC).slice(n).map((x) => x.project), ['p-new'], 'the next commit runs under the new value');
  });

  test('runtime landing: merge --ff-only task/x on main runs the gate from reference-transaction with --base <main before>; refusing, main stays', () => {
    const dir = scRepo();
    const before = scTaskX(dir);
    const x = rtRev(dir, 'task/x');
    let n = scRecords(SC_GATE_REC).length;
    fs.writeFileSync(SC_GATE_TOGGLE, '');
    try {
      assertRefused(scGit(dir, ['merge', '-q', '--ff-only', 'task/x'], SC_G2), /the landing check refused this move of main: Landing: x REFUSE\./);
    } finally {
      fs.rmSync(SC_GATE_TOGGLE, { force: true });
    }
    assert.strictEqual(rtRev(dir, 'main'), before, 'main did not move');
    assert.deepStrictEqual(scRecords(SC_GATE_REC).slice(n).map((r) => r.argv), [['--landing', `${x}^{tree}`, '--base', before]]);
    n = scRecords(SC_GATE_REC).length;
    scOk(dir, ['reset', '-q', '--hard'], RT_OWNER);
    assertAllowed(scGit(dir, ['merge', '-q', '--ff-only', 'task/x'], SC_G2));
    assert.strictEqual(rtRev(dir, 'main'), x, 'the fast-forward landed');
    const runs = scRecords(SC_GATE_REC).slice(n);
    assert.deepStrictEqual(runs.map((r) => r.argv), [['--landing', `${x}^{tree}`, '--base', before]]);
    assert.deepStrictEqual([runs[0].cwd, runs[0].HARNESS_BINDINGS, runs[0].HARNESS_BINDINGS_REF, runs[0].NODE_OPTIONS], [dir, null, null, null]);
  });

  test("runtime landing: a base that commits its own scripts/review-gate.mjs runs that copy, not the runtime's", () => {
    const dir = scRepo();
    fs.mkdirSync(path.join(dir, 'scripts', 'lib'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'scripts', 'review-gate.mjs'), scGateText(SC_BASE_REC, `${SC_BASE_REC}.refuse`));
    fs.writeFileSync(path.join(dir, 'scripts', 'lib', '.keep'), '');
    scOk(dir, ['add', 'scripts']);
    scOk(dir, ['commit', '-qm', 'a committed gate'], RT_OWNER);
    const before = scTaskX(dir);
    const runtimeRuns = scRecords(SC_GATE_REC).length;
    const baseRuns = scRecords(SC_BASE_REC).length;
    assertAllowed(scGit(dir, ['merge', '--no-ff', '-m', 'land task/x', 'task/x']));
    const runs = scRecords(SC_BASE_REC).slice(baseRuns);
    assert.ok(runs.length >= 1, 'the committed gate ran');
    assert.deepStrictEqual(runs[0].argv.slice(2), ['--base', before]);
    assert.strictEqual(scRecords(SC_GATE_REC).length, runtimeRuns, "the runtime's gate ran");
  });

  test('runtime landing: a runtime copy with no templates/scripts/review-gate.mjs refuses the merge (found no review gate in the host runtime)', () => {
    const dir = scRepo();
    const before = scTaskX(dir);
    const gate = path.join(scRuntime, 'templates', 'scripts', 'review-gate.mjs');
    const aside = `${gate}.aside`;
    fs.renameSync(gate, aside);
    try {
      assertRefused(scGit(dir, ['merge', '--no-ff', '-m', 'land task/x', 'task/x']), /the landing check found no review gate in the host runtime \(/);
    } finally {
      fs.renameSync(aside, gate);
    }
    scGit(dir, ['merge', '--abort']);
    assert.strictEqual(rtRev(dir, 'main'), before, 'main did not move');
  });

  test('runtime landing: update-ref of main from inside .git is refused with an absolute hooksPath; with the relative .githooks no hook runs and main moves', () => {
    const dir = scRepo();
    assertAllowed(scCommit(dir, RT_OWNER));
    const tip = rtRev(dir, 'main');
    const parent = rtRev(dir, 'main~1');
    const gitDir = path.join(dir, '.git');
    scOk(dir, ['config', 'core.hooksPath', path.join(dir, '.githooks')]);
    const logged = rtLog(scHH, dir).length;
    // the sh guard's outside-the-working-tree refusal fires: from inside .git it finds no working tree
    const r = scGit(dir, ['-C', gitDir, 'update-ref', 'refs/heads/main', parent]);
    assertRefused(r, /the landing check refused this move of main: git ran outside the working tree/);
    assert.ok(!r.stderr.includes('mainline-rewind'), r.stderr);
    assert.strictEqual(rtRev(dir, 'main'), tip, 'main did not move');
    const e = rtLast(scHH, dir, logged);
    assert.strictEqual(e.decision, 'deny');
    assert.strictEqual(e.rule, 'outside-worktree');
    // the documented hole: git runs a relative hooksPath from where the hooks run, here .git, which holds none
    scOk(dir, ['config', 'core.hooksPath', '.githooks']);
    assertAllowed(scGit(dir, ['-C', gitDir, 'update-ref', 'refs/heads/main', parent]));
    assert.strictEqual(rtRev(dir, 'main'), parent, 'main moved with the relative hooksPath');
  });

  test('runtime landing: ruleOf names the outside-the-working-tree refusal outside-worktree, not landing-check', () => {
    const mark = 'harness guard: REFUSE - ';
    const cases = [
      [`${mark}the landing check refused this move of main: git ran outside the working tree (inside .git, or with --git-dir or GIT_DIR from another directory), where the check cannot read it. main did not move. Run git from the working tree.\n`, 'outside-worktree'],
      [`${mark}the landing check refused this move of main: x\n`, 'landing-check'],
      [`${mark}mainline-rewind: x\n`, 'mainline-rewind'],
    ];
    const out = rtNode(`
      import { ruleOf } from ${JSON.stringify(rtUrl('git-hooks/common.mjs'))};
      const cases = ${JSON.stringify(cases.map(([stderr]) => stderr))};
      process.stdout.write(JSON.stringify(cases.map((s) => ruleOf(s).rule)));
    `);
    assert.deepStrictEqual(JSON.parse(out), cases.map(([, rule]) => rule));
  });

  // ---- C. runPrecommit wiring ----
  test('runtime precommit: a branch commit hands runPrecommit the top, the two staged paths and the harness.json project; it lands', () => {
    const dir = scRepo({ json: { schema: 1, project: 'ledger' } });
    scOk(dir, ['switch', '-qc', 'fix/p']);
    fs.mkdirSync(path.join(dir, 'b'));
    fs.writeFileSync(path.join(dir, 'b', 'two.txt'), '2\n');
    fs.writeFileSync(path.join(dir, 'a.txt'), '1\n');
    scOk(dir, ['add', 'b/two.txt', 'a.txt']);
    const n = scRecords(SC_PRE_REC).length;
    const tip = rtRev(dir, 'fix/p');
    assertAllowed(scGit(dir, ['commit', '-qm', 'two files']));
    assert.notStrictEqual(rtRev(dir, 'fix/p'), tip, 'the commit landed');
    assert.deepStrictEqual(scRecords(SC_PRE_REC).slice(n), [{ top: dir, staged: ['a.txt', 'b/two.txt'], project: 'ledger' }]);
  });

  test('runtime precommit: runPrecommit returning 3 refuses the commit, the branch tip unchanged, one guard-log line precommit', () => {
    const dir = scRepo();
    scOk(dir, ['switch', '-qc', 'fix/p']);
    const tip = rtRev(dir, 'fix/p');
    const logged = rtLog(scHH, dir).length;
    fs.writeFileSync(SC_PRE_TOGGLE, '3\n');
    let r;
    try {
      r = scCommit(dir);
    } finally {
      fs.rmSync(SC_PRE_TOGGLE, { force: true });
    }
    assert.notStrictEqual(r.status, 0, 'the commit went through');
    assert.strictEqual(rtRev(dir, 'fix/p'), tip, 'the branch moved');
    const e = rtLast(scHH, dir, logged);
    assert.strictEqual(e.rule, 'precommit');
    assert.strictEqual(e.decision, 'deny');
    assert.strictEqual(e.cmd, 'pre-commit');
  });

  test('runtime precommit: a commit the commit guard refuses never calls runPrecommit', () => {
    const dir = scRepo();
    scOk(dir, ['switch', '-qc', 'task/p2-50']);
    const n = scRecords(SC_PRE_REC).length;
    assertRefused(scCommit(dir), /carries P2-50, which holds no row/);
    assert.strictEqual(scRecords(SC_PRE_REC).length, n, 'runPrecommit ran');
  });

  test('runtime precommit: a --no-ff merge commit (pre-merge-commit) never calls runPrecommit', () => {
    const dir = scRepo();
    scOk(dir, ['switch', '-qc', 'fix/n']);
    assertAllowed(scCommit(dir, {}, 'n.txt'));
    scOk(dir, ['switch', '-qc', 'fix/m', 'main']);
    assertAllowed(scCommit(dir, {}, 'm.txt'));
    const n = scRecords(SC_PRE_REC).length;
    assertAllowed(scGit(dir, ['merge', '--no-ff', '-m', 'merge fix/n', 'fix/n']));
    assert.ok(fs.existsSync(path.join(dir, 'n.txt')), 'the merge landed');
    assert.strictEqual(rtRev(dir, 'fix/m^2'), rtRev(dir, 'fix/n'), 'a merge commit');
    assert.strictEqual(scRecords(SC_PRE_REC).length, n, 'runPrecommit ran on a merge commit');
  });

  for (const d of rtDirs) fs.rmSync(d, { recursive: true, force: true });
}

// -- the guards' template text: the edit guard's header, and the v6 bindings upgrade.md names --
// (from harness-skills.test.js)

console.log('\nharness guard: the guards\' template text');

const BOOTSTRAP = path.join(ROOT, 'skills', 'harness-bootstrap');
const TEMPLATES = path.join(BOOTSTRAP, 'templates');

test("edit-guard.mjs's header names ZCode and its hooks.enabled switch", () => {
  const head = fs.readFileSync(path.join(BOOTSTRAP, 'templates', 'edit-guard.mjs'), 'utf8').split('\n').slice(0, 24).join('\n');
  assert.ok(head.includes('ZCode'), "edit-guard.mjs's header does not name ZCode");
  assert.ok(/hooks\.enabled: true/.test(head), "edit-guard.mjs's header does not say ZCode needs hooks.enabled: true");
});

test("upgrade.md's v6 section states each new binding's template default, and each binding its conflict list names exists: the guards' part", () => {
  const text = fs.readFileSync(path.join(BOOTSTRAP, 'reference', 'upgrade.md'), 'utf8').replace(/\s+/g, ' ');
  const v6 = text.slice(text.indexOf('### Upgrading to v6'));
  const source = rel => fs.readFileSync(path.join(TEMPLATES, rel), 'utf8');
  const lib = name => `scripts/lib/${name}.mjs`;
  assert.match(source('harness-guard.sh'), /^MAINLINE="main" /m, "the commit guard's MAINLINE default is not main");
  assert.ok(v6.includes('`MAINLINE` in the commit guard (`main`)'), 'the v6 section does not state MAINLINE');
  const conflicts = v6.slice(v6.indexOf('**Where else the merge conflicts.**'), v6.indexOf('**What the owner reviews again.**'));
  const bound = [['harness-guard.sh', ['SCOPE']], [lib('harness-guard.test'), ['MERGE_GUARD', 'HOOK_FILES']], ['edit-guard.mjs', ['PROTECTED']]];
  for (const [file, names] of bound) {
    for (const name of names) {
      assert.ok(conflicts.includes(`\`${name}\``), `the conflict list does not name ${name}`);
      // a literal and a b('<module>', '<name>', <default>) binding alike; a line break may follow the =
      assert.match(source(file), new RegExp(`^\\s*(?:export const |const )?${name}(?:=|\\s+=\\s+|: )`, 'm'), `${file} binds no ${name}`);
    }
  }
});

console.log(`\nPassed: ${passed}`);
console.log(`Failed: ${failed}`);
process.exit(failed > 0 ? 1 : 0);
