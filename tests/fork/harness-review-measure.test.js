/**
 * Tests for the iteration review's measuring step (harness-bootstrap runtime/review/measure.mjs) and
 * its all-hosts session reader (runtime/review/sources/index.mjs): product landings, deploys, units in
 * flight and claim-to-merge time from a temp git repository with fixed commit dates; sessions
 * attributed to units and the harness share of spend; prorating; upstream-notes candidates; follow-ups
 * growth; a repo-local guard copy; a guard-log ask counted as a permission wait; an empty home; and a
 * directory that is no git repository.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, '..', '..');
const REVIEW = path.join(ROOT, 'skills', 'harness-bootstrap', 'runtime', 'review');

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    console.log(`  ✓ ${name}`);
    passed += 1;
  } catch (error) {
    console.log(`  ✗ ${name}`);
    console.log(`    Error: ${error.message}`);
    failed += 1;
  }
}

const cleanup = [];
function tmp(prefix) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  cleanup.push(dir);
  return dir;
}

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const S = Date.UTC(2026, 10, 20, 0, 0, 0);
const U = S + DAY;
const iso = (t) => new Date(t).toISOString();

// ---- Session records (contract K1), built inline
let toolSeq = 0;
function tool(t, { cmd = null, name = cmd === null ? 'Edit' : 'Bash', ms = 1000, endMs, waitKind = null, refusal = null } = {}) {
  toolSeq += 1;
  return { id: `tu${toolSeq}`, t, endMs: endMs === undefined ? t + ms : endMs, name, cmd, bg: false, ok: true, marks: [], refusal, waitKind };
}
function session(id, { tools = [], turns = [], usd = 0, parentId = null, kind = parentId ? 'subagent' : 'main', cwd = null, startMs, endMs, meters = {} } = {}) {
  const ts = [...tools.map((x) => x.t), ...turns.flatMap((x) => [x.start, x.end])];
  return {
    tool: 'claude', kind, id, parentId, cwd, file: null, host: null,
    startMs: startMs ?? Math.min(...ts), endMs: endMs ?? Math.max(...ts),
    usage: { usd, byFamily: {}, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } },
    meters, prompts: [], tools, turns, system: [], peers: { in: 0, out: 0 }, unread: [],
  };
}

// ---- a temp git repository, run with no inherited GIT_* variable and no hooks
const HOOKS = tmp('review-measure-hooks-');
function gitEnv(atMs) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith('GIT_')) delete env[k];
  if (atMs !== undefined) {
    const stamp = `@${Math.floor(atMs / 1000)} +0000`;
    env.GIT_AUTHOR_DATE = stamp;
    env.GIT_COMMITTER_DATE = stamp;
  }
  return env;
}
function git(dir, args, atMs) {
  const r = spawnSync('git', ['-c', `core.hooksPath=${HOOKS}`, ...args], { cwd: dir, env: gitEnv(atMs), encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}
const lines = (n, tag) => Array.from({ length: n }, (_, i) => `${tag} ${i + 1}`).join('\n') + '\n';
function write(dir, rel, text) {
  const file = path.join(dir, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}
function commit(dir, msg, atMs) {
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', msg], atMs);
}
function mergeBranch(dir, branch, files, msg, atMs) {
  git(dir, ['checkout', '-q', '-b', branch]);
  for (const [rel, text] of files) write(dir, rel, text);
  commit(dir, `${branch} work`, atMs - MIN);
  git(dir, ['checkout', '-q', 'main']);
  git(dir, ['merge', '-q', '--no-ff', '-m', msg, branch], atMs);
}
const followUps = (open, fixed = 0) =>
  ['# Follow-ups', '', '| ID | Item | Status |', '|----|------|--------|']
    .concat(Array.from({ length: open }, (_, i) => `| FU-${i + 1} | item ${i + 1} | open |`))
    .concat(Array.from({ length: fixed }, (_, i) => `| FX-${i + 1} | done ${i + 1} | fixed |`))
    .join('\n') + '\n';
const stepLine = (unit, t) => JSON.stringify({ t: iso(t), unit, step: '0', event: 'start', round: 1 }) + '\n';

/** The shop repository: a fixed history around the window [S, U), a worktree and its registry. */
function buildShop() {
  const base = tmp('review-measure-');
  const dir = path.join(base, 'shop');
  fs.mkdirSync(dir);
  git(dir, ['-c', 'init.defaultBranch=main', 'init', '-q']);
  for (const [k, v] of [['user.name', 'dev'], ['user.email', 'dev@example.com'], ['commit.gpgsign', 'false']]) git(dir, ['config', k, v]);
  write(dir, 'src/base.js', lines(4, 'base'));
  write(dir, 'README.md', lines(2, 'readme'));
  write(dir, 'docs/harness/upstream-notes.md', '# Notes\n- a\n- b\n');
  write(dir, 'scripts/command-guard.mjs', lines(250, '// guard'));
  commit(dir, 'initial', U - 20 * DAY);
  write(dir, 'docs/harness/follow-ups.md', followUps(1));
  commit(dir, 'docs: one follow-up', U - 15 * DAY);
  write(dir, 'docs/harness/follow-ups.md', followUps(2));
  commit(dir, 'docs: two follow-ups', U - 8 * DAY);
  mergeBranch(dir, 'feat/old', [['src/old.js', lines(7, 'old')]], "Merge branch 'feat/old'", S - 12 * HOUR);
  mergeBranch(dir, 'feat/SHOP-3-x', [['src/a.js', lines(5, 'a')], ['src/a.test.js', lines(3, 'case')]], "Merge branch 'feat/SHOP-3-x'", S + HOUR);
  mergeBranch(dir, 'harness/tool', [['scripts/lib/x.mjs', lines(6, 'x')]], "Merge branch 'harness/tool'", S + 2 * HOUR);
  write(dir, 'docs/guide.md', lines(2, 'guide'));
  commit(dir, 'docs: guide', S + 3 * HOUR);
  write(dir, 'docs/harness/upstream-notes.md', '# Notes\n- b\n\n## Later\n- c\n- d\n- e\n');
  commit(dir, 'docs: upstream notes', S + 4 * HOUR);
  write(dir, 'docs/harness/follow-ups.md', followUps(4, 1));
  commit(dir, 'docs: four follow-ups', S + 5 * HOUR);
  const productMerge = git(dir, ['log', '--first-parent', '--format=%H %s', 'main']).split('\n').find((l) => l.includes('feat/SHOP-3-x')).slice(0, 40);
  // a live ref at the product merge, a worktree for the unit in flight, its steps file and the registry
  git(dir, ['branch', 'live', productMerge]);
  const wt = path.join(base, 'shop-wt');
  git(dir, ['worktree', 'add', '-q', '-b', 'feat/SHOP-7-y', wt]);
  write(wt, 'docs/plans/SHOP-7.steps.jsonl', stepLine('SHOP-7', U - 30 * HOUR) + stepLine('SHOP-7', U - 29 * HOUR));
  write(dir, 'docs/plans/SHOP-3.steps.jsonl', stepLine('SHOP-3', S + HOUR - 10 * HOUR));
  write(dir, '.claude/registry.md', [
    '# Registry', '',
    '| # | Unit | Branch | Worktree |',
    '|---|------|--------|----------|',
    '<!-- harness:active -->',
    '| 0 | main | main | . |',
    '| 1 | SHOP-7 | feat/SHOP-7-y | ../shop-wt |',
    '<!-- /harness:active -->', '',
  ].join('\n'));
  return { dir, wt, productMerge };
}

const noGit = () => '';
const noFile = () => null;

(async () => {
  console.log('\nharness-bootstrap review: measure and the all-hosts session reader');
  const m = await import(pathToFileURL(path.join(REVIEW, 'measure.mjs')).href);
  const src = await import(pathToFileURL(path.join(REVIEW, 'sources', 'index.mjs')).href);
  const daily = await import(pathToFileURL(path.join(REVIEW, 'daily.mjs')).href);
  const noteLib = await import(pathToFileURL(path.join(REVIEW, 'note.mjs')).href);
  const shop = buildShop();
  const base = { top: shop.dir, sessions: [], sinceMs: S, untilMs: U, env: {} };

  await test('product: one product merge in the window landed, its lines, deployed by the live ref or unknown without one', () => {
    const withLive = m.measure({ ...base, cfg: { liveRef: 'live' } });
    const p = withLive.groups.product;
    assert.strictEqual(p.landed, 1, 'the harness merge, the docs and notes commits and the merge the day before are not product landings');
    assert.strictEqual(p.lines, 8, 'src/a.js 5 + src/a.test.js 3');
    assert.strictEqual(p.deployed, 1);
    assert.ok(!withLive.unknown.includes('product.deployed'));
    assert.match(withLive.evidence['product.landed'][0], new RegExp(`^${shop.productMerge.slice(0, 12)} product \\+8 Merge branch 'feat/SHOP-3-x'$`));
    assert.strictEqual(withLive.groups.spend.perUnit, 0, 'no sessions: $0 per landed unit');
    const noLive = m.measure(base);
    assert.strictEqual(noLive.groups.product.deployed, null);
    assert.ok(noLive.unknown.includes('product.deployed'));
    const envLive = m.measure({ ...base, env: { HARNESS_LIVE_REF: 'live' } });
    assert.strictEqual(envLive.groups.product.deployed, 1, 'the env names the live ref when the bindings do not');
    const badRef = m.measure({ ...base, cfg: { liveRef: 'no-such-ref' } });
    assert.strictEqual(badRef.groups.product.deployed, null);
    assert.ok(badRef.unknown.includes('product.deployed'));
    assert.deepStrictEqual([withLive.groups.quality.reverts, withLive.groups.quality.fix7d, withLive.groups.quality.p0p1ByStep], [0, 0, {}]);
  });

  await test('inFlight and claimToMergeH: the registry\'s unit aged from its worktree steps file, a merge timed from its claim', () => {
    const r = m.measure(base);
    assert.deepStrictEqual(r.groups.product.inFlight, [{ id: 'SHOP-7', ageH: 30 }]);
    assert.deepStrictEqual(r.groups.product.claimToMergeH, { p50: 10, max: 10 });
    assert.ok(!r.unknown.includes('product.inFlight') && !r.unknown.includes('product.claimToMergeH'));
    assert.strictEqual(r.facts.hoursSinceClaim, 30, 'the latest product claim: SHOP-7, 30 h before now');
    const noRegistry = m.measure({ ...base, cfg: { registry: '.claude/none.md' } });
    assert.deepStrictEqual(noRegistry.groups.product.inFlight, []);
    assert.ok(noRegistry.unknown.includes('product.inFlight'));
  });

  await test('claimToMergeH covers the product merges of the last 14 days, not the day alone', () => {
    const dir = path.join(tmp('review-measure-ledger-'), 'ledger');
    fs.mkdirSync(dir);
    git(dir, ['-c', 'init.defaultBranch=main', 'init', '-q']);
    for (const [k, v] of [['user.name', 'dev'], ['user.email', 'dev@example.com'], ['commit.gpgsign', 'false']]) git(dir, ['config', k, v]);
    write(dir, 'src/base.js', lines(3, 'base'));
    commit(dir, 'initial', U - 30 * DAY);
    const old = U - 16 * DAY;
    mergeBranch(dir, 'feat/LEDGER-1-x', [['src/one.js', lines(2, 'one')]], "Merge branch 'feat/LEDGER-1-x'", old);
    const merged = S - 3 * DAY;
    mergeBranch(dir, 'feat/LEDGER-2-y', [['src/two.js', lines(4, 'two')]], "Merge branch 'feat/LEDGER-2-y'", merged);
    write(dir, 'docs/plans/LEDGER-1.steps.jsonl', stepLine('LEDGER-1', old - 40 * HOUR));
    write(dir, 'docs/plans/LEDGER-2.steps.jsonl', stepLine('LEDGER-2', merged - 10 * HOUR));
    const r = m.measure({ top: dir, sessions: [], sinceMs: S, untilMs: U, env: {} });
    assert.strictEqual(r.groups.product.landed, 0, 'nothing landed on the day');
    assert.deepStrictEqual(r.groups.product.claimToMergeH, { p50: 10, max: 10 }, 'the merge 3 days back counts; the one 16 days back does not');
    assert.ok(!r.unknown.includes('product.claimToMergeH'));
  });

  await test('harness share by working hours when the day\'s spend is $0', () => {
    const h = session('H0', { tools: [tool(S + HOUR, { cmd: 'node scripts/unit-step.mjs harness/fix-y s1 start' })], turns: [{ start: S + HOUR, end: S + 2 * HOUR }] });
    const p = session('P0', { tools: [tool(S + 3 * HOUR, { cmd: 'node scripts/unit-step.mjs SHOP-5 s1 start' })], turns: [{ start: S + 3 * HOUR, end: S + 6 * HOUR }] });
    const r = m.measure({ top: '/nowhere/shop', sessions: [h, p], sinceMs: S, untilMs: U, git: noGit, readFile: noFile, env: {} });
    assert.deepStrictEqual([r.groups.spend.usd, r.groups.harness.usd, r.groups.harness.hours], [0, 0, 1]);
    assert.strictEqual(r.groups.harness.share, 0.25);
    assert.ok(!r.unknown.includes('harness.share'));
  });

  await test('unitsOfSessions and the harness share: markers in both CLI forms, a subagent inheriting its parent\'s unit', () => {
    const turns = [{ start: S + HOUR, end: S + 2 * HOUR }];
    const a = session('A', { tools: [tool(S + HOUR, { cmd: 'node scripts/unit-step.mjs harness/fix-x s1 start' })], turns, usd: 6 });
    const b = session('B', { tools: [tool(S + 3 * HOUR, { cmd: 'harness run unit-step SHOP-3 s2 start' })], turns: [{ start: S + 3 * HOUR, end: S + 4 * HOUR }], usd: 14 });
    const sub = session('A-sub', { parentId: 'A', tools: [tool(S + 90 * MIN, { cmd: 'npm run lint' })], turns: [{ start: S + 90 * MIN, end: S + 100 * MIN }], usd: 2 });
    const units = m.unitsOfSessions([a, b, sub]);
    assert.deepStrictEqual([...units.get('A')], ['harness/fix-x']);
    assert.deepStrictEqual([...units.get('B')], ['SHOP-3']);
    assert.deepStrictEqual([...units.get('A-sub')], ['harness/fix-x']);
    const wt = new Map([['/w/shop-wt', 'feat/SHOP-7-y'], ['/w/shop', 'main'], ['/w/shop-h', 'harness/guard-z']]);
    const inWt = m.unitsOfSessions([session('W', { cwd: '/w/shop-wt/src', turns }), session('H', { cwd: '/w/shop-h', turns }), session('X', { cwd: '/w/shop-wtx', turns })], { worktreeBranches: wt });
    assert.deepStrictEqual([[...inWt.get('W')], [...inWt.get('H')], [...inWt.get('X')]], [['SHOP-7'], ['harness/guard-z'], []]);
    // idPattern '' is change mode's "no id matching": no branch gives an id unit, never the default pattern's
    const noIds = m.unitsOfSessions([session('W', { cwd: '/w/shop-wt/src', turns }), session('H', { cwd: '/w/shop-h', turns })], { worktreeBranches: wt, idPattern: '' });
    assert.deepStrictEqual([[...noIds.get('W')], [...noIds.get('H')]], [[], ['harness/guard-z']]);

    const r = m.measure({ top: '/nowhere/shop', sessions: [a, b, sub], sinceMs: S, untilMs: U, git: noGit, readFile: noFile, env: {} });
    assert.strictEqual(r.groups.harness.usd, 8);
    assert.strictEqual(r.groups.spend.usd, 22);
    assert.strictEqual(r.groups.harness.share, 0.36);
    assert.deepStrictEqual(r.facts.harnessUnits, [{ id: 'harness/fix-x', usd: 8, startMs: S + HOUR, endMs: S + 2 * HOUR }]);
    assert.strictEqual(r.groups.harness.hours, 1, 'the harness main session\'s working hour');
    assert.deepStrictEqual(r.facts.estimated, []);
    const mixed = session('M', { tools: [tool(S + HOUR, { cmd: 'node scripts/unit-step.mjs harness/fix-x s1 start && node scripts/unit-step.mjs SHOP-9 s1 start' })], turns, usd: 4 });
    const rm = m.measure({ top: '/nowhere/shop', sessions: [mixed], sinceMs: S, untilMs: U, git: noGit, readFile: noFile, env: {} });
    assert.deepStrictEqual([rm.groups.harness.usd, rm.groups.spend.usd], [0, 4], 'a session with both kinds counts as product');
    assert.deepStrictEqual(rm.facts.estimated, ['harness.share']);
  });

  await test('prorate: turns half in the window give 0.5 and mark the spend estimated', () => {
    const half = session('P', { turns: [{ start: S - 2 * HOUR, end: S - HOUR }, { start: S + HOUR, end: S + 2 * HOUR }], usd: 10 });
    assert.strictEqual(m.prorate(half, { sinceMs: S, untilMs: U }), 0.5);
    assert.strictEqual(m.prorate(session('N', { startMs: S - HOUR, endMs: S + HOUR }), { sinceMs: S, untilMs: U }), 0.5, 'no turns: the lifetime');
    assert.strictEqual(m.prorate(session('Z', { startMs: S + HOUR, endMs: S + HOUR }), { sinceMs: S, untilMs: U }), 1);
    assert.strictEqual(m.prorate(session('O', { startMs: U + HOUR, endMs: U + HOUR }), { sinceMs: S, untilMs: U }), 0);
    const r = m.measure({ top: '/nowhere/shop', sessions: [half], sinceMs: S, untilMs: U, git: noGit, readFile: noFile, env: {} });
    assert.strictEqual(r.groups.spend.usd, 5);
    for (const p of ['spend.usd', 'spend.perUnit', 'harness.usd', 'harness.share']) assert.ok(r.facts.estimated.includes(p), p);
  });

  await test('opened / closed: upstream-notes lines added and removed in the window, headings and blank lines aside', () => {
    const r = m.measure(base);
    assert.deepStrictEqual([r.groups.harness.opened, r.groups.harness.closed], [3, 1]);
    const none = m.measure({ ...base, cfg: { log: { notes: 'docs/harness/none.md' } } });
    assert.deepStrictEqual([none.groups.harness.opened, none.groups.harness.closed], [0, 0]);
  });

  await test('followUps: the open rows at now, 7 and 14 days back', () => {
    const r = m.measure(base);
    assert.deepStrictEqual(r.facts.followUps, { now: 4, d7: 2, d14: 1 });
    assert.strictEqual(m.measure({ ...base, cfg: { log: { followUps: ['docs/none.md'] } } }).facts.followUps, null, 'no follow-ups file in history');
  });

  await test('guardFileLines: a tracked scripts/command-guard.mjs of 250 lines, with its evidence', () => {
    const r = m.measure(base);
    assert.strictEqual(r.facts.guardFileLines, 250);
    assert.deepStrictEqual(r.evidence['guard.fileLines'], ['scripts/command-guard.mjs 250']);
  });

  await test('librarySkills: a repo skill added on the mainline in the window that names only a library; a project skill, an edit and an older one are not', () => {
    const skill = (name, packages = null) =>
      `---\nname: ${name}\ndescription: "Use when x."\nmetadata:\n  origin: task-run\n${packages ? `  packages: [${packages.join(', ')}]\n` : ''}---\n\n# ${name}\n`;
    const dir = path.join(tmp('review-measure-skills-'), 'shop');
    fs.mkdirSync(dir);
    git(dir, ['-c', 'init.defaultBranch=main', 'init', '-q']);
    for (const [k, v] of [['user.name', 'dev'], ['user.email', 'dev@example.com'], ['commit.gpgsign', 'false']]) git(dir, ['config', k, v]);
    write(dir, 'src/a.js', lines(2, 'a'));
    write(dir, 'skills/zod-traps/SKILL.md', skill('zod-traps'));
    commit(dir, 'initial', S - 2 * DAY);
    write(dir, '.agents/skills/old-traps/SKILL.md', skill('old-traps'));
    commit(dir, 'docs: an older library skill', S - DAY);
    mergeBranch(dir, 'feat/skills', [
      ['.agents/skills/zod-traps/SKILL.md', skill('zod-traps')],
      ['.agents/skills/shop-deploy/SKILL.md', skill('shop-deploy')],
      ['.claude/skills/cache-notes/SKILL.md', skill('cache-notes', ['ioredis'])],
      ['.agents/skills/store-vendor-behaviour/SKILL.md', skill('store-vendor-behaviour')],
      ['skills/pg-traps/SKILL.md', skill('pg-traps')],
    ], "Merge branch 'feat/skills'", S + HOUR);
    write(dir, '.agents/skills/old-traps/SKILL.md', `${skill('old-traps')}more\n`);
    commit(dir, 'docs: edit the older skill', S + 2 * HOUR);
    const r = m.measure({ top: dir, sessions: [], sinceMs: S, untilMs: U, env: {} });
    assert.deepStrictEqual(r.facts.librarySkills, [
      '.agents/skills/store-vendor-behaviour/SKILL.md',
      '.agents/skills/zod-traps/SKILL.md',
      '.claude/skills/cache-notes/SKILL.md',
    ], 'a project skill, an edit, an older skill and a top-level skills/ dir are not flagged');
    assert.strictEqual(r.evidence['repo.librarySkill'].length, 3);
    const mergeSha = git(dir, ['log', '--first-parent', '--format=%H %s', 'main']).split('\n').find((l) => l.includes('feat/skills')).slice(0, 12);
    assert.ok(r.evidence['repo.librarySkill'].every((e) => e.endsWith(` ${mergeSha}`)), r.evidence['repo.librarySkill'].join('; '));
    assert.deepStrictEqual(m.measure(base).facts.librarySkills, [], 'none in the shop history');
    assert.strictEqual(m.measure({ ...base, top: tmp('review-measure-nogit-'), git: noGit }).facts.librarySkills, null, 'no mainline: unknown');
  });

  await test('a guard-log ask within 10 s of a tool makes its time a permission wait; the input is not changed', () => {
    const t = S + 2 * HOUR;
    const s = session('m8', { tools: [tool(t, { cmd: 'rm -rf build', ms: 30 * MIN })], turns: [{ start: S + HOUR, end: S + 3 * HOUR }] });
    const sessions = [s];
    const before = structuredClone(sessions);
    const guardLog = [{ at: iso(t + 2000), t: t + 2000, session: 'm8', decision: 'ask', rule: 'protected-path', reason: '', cmd: 'rm -rf build' }];
    const args = { top: '/nowhere/shop', sessions, sinceMs: S, untilMs: U, git: noGit, readFile: noFile, env: {} };
    const r = m.measure({ ...args, guardLog });
    assert.strictEqual(r.groups.time.permission, 0.5);
    assert.strictEqual(r.groups.time.work, 1.5);
    assert.deepStrictEqual(sessions, before);
    const plain = m.measure(args);
    assert.deepStrictEqual([plain.groups.time.permission, plain.groups.time.work], [0, 2]);
    const far = m.measure({ ...args, guardLog: [{ ...guardLog[0], t: t + 20_000, at: iso(t + 20_000) }] });
    assert.strictEqual(far.groups.time.permission, 0, 'an ask 20 s away is another tool\'s');
  });

  await test('guard: classes counted, a guard unit\'s refusals are its tests, false alarms carry evidence', () => {
    const turns = [{ start: S + HOUR, end: S + 2 * HOUR }];
    const refusal = (rule) => ({ rule, reason: 'x', hook: 'command-guard' });
    const plain = session('g1', { turns, tools: [tool(S + HOUR, { cmd: 'grep -r token src/', refusal: refusal('credential-read') }), tool(S + 70 * MIN, { cmd: 'cat .env', refusal: refusal('credential-read') })] });
    const unit = session('g2', { turns, tools: [tool(S + HOUR, { cmd: 'node scripts/unit-step.mjs harness/guard-fix s1 start' }), tool(S + 80 * MIN, { cmd: 'cat .env', refusal: refusal('credential-read') })] });
    const r = m.measure({ top: '/nowhere/shop', sessions: [plain, unit], sinceMs: S, untilMs: U, git: noGit, readFile: noFile, env: {} });
    assert.deepStrictEqual(r.groups.guard, { real: 1, habit: 0, falseAlarm: 1, selfFail: 0, falseAsk: 0 });
    assert.deepStrictEqual(r.evidence['guard.falseAlarm'], [`g1 ${iso(S + HOUR)} credential-read grep -r token src/`]);
    assert.ok(!('guard.selfFail' in r.evidence));
  });

  const registryOf = (...ids) => [
    '# Registry', '',
    '| # | Unit | Branch | Worktree |',
    '|---|------|--------|----------|',
    '<!-- harness:active -->',
    '| 0 | main | main | . |',
    ...ids.map((id, i) => `| ${i + 1} | ${id} | feat/${id} | ../${id} |`),
    '<!-- /harness:active -->', '',
  ].join('\n');

  await test('inFlight on a past day: a unit claimed after the day is left out, no age is negative, the note passes finishNote', () => {
    const registry = registryOf('SHOP-7', 'SHOP-8');
    const readFile = (p) => {
      if (p.endsWith('registry.md')) return registry;
      if (p.endsWith('SHOP-7.steps.jsonl')) return stepLine('SHOP-7', U + HOUR);
      if (p.endsWith('SHOP-8.steps.jsonl')) return stepLine('SHOP-8', U - 5 * HOUR);
      return null;
    };
    const args = { top: '/nowhere/shop', sessions: [], sinceMs: S, untilMs: U, git: noGit, readFile, env: {} };
    const r = m.measure(args);
    assert.deepStrictEqual(r.groups.product.inFlight, [{ id: 'SHOP-8', ageH: 5 }], 'SHOP-7 was claimed after the day');
    assert.strictEqual(r.facts.hoursSinceClaim, 5);
    const early = m.measure({ ...args, now: U - 6 * HOUR });
    assert.deepStrictEqual(early.groups.product.inFlight, [{ id: 'SHOP-8', ageH: 0 }], 'a claim after now ages 0, never below');
    const note = { ...noteLib.emptyNote({ project: 'shop', host: 'mac', date: '2026-11-20', runtime: 'dev' }), ...r.groups };
    assert.ok(daily.finishNote(note, { facts: r.facts, evidence: r.evidence }).note);
  });

  await test('inFlight reads the registry at the last mainline commit of the day: a unit added after it is out, one removed after it is in', () => {
    const dir = path.join(tmp('review-measure-registry-'), 'ledger');
    fs.mkdirSync(dir);
    git(dir, ['-c', 'init.defaultBranch=main', 'init', '-q']);
    for (const [k, v] of [['user.name', 'dev'], ['user.email', 'dev@example.com'], ['commit.gpgsign', 'false']]) git(dir, ['config', k, v]);
    write(dir, 'src/base.js', lines(3, 'base'));
    commit(dir, 'initial', S - 2 * DAY);
    write(dir, '.claude/registry.md', registryOf('LEDGER-1'));
    commit(dir, 'registry: claim LEDGER-1', S - DAY);
    write(dir, '.claude/registry.md', registryOf('LEDGER-2'));
    commit(dir, 'registry: LEDGER-1 out, LEDGER-2 in', U + 2 * HOUR);
    write(dir, 'docs/plans/LEDGER-1.steps.jsonl', stepLine('LEDGER-1', U - 10 * HOUR));
    write(dir, 'docs/plans/LEDGER-2.steps.jsonl', stepLine('LEDGER-2', U - 3 * HOUR));
    const r = m.measure({ top: dir, sessions: [], sinceMs: S, untilMs: U, env: {} });
    assert.deepStrictEqual(r.groups.product.inFlight, [{ id: 'LEDGER-1', ageH: 10 }]);
    const next = m.measure({ top: dir, sessions: [], sinceMs: U, untilMs: U + DAY, env: {} });
    assert.deepStrictEqual(next.groups.product.inFlight, [{ id: 'LEDGER-2', ageH: 27 }], 'the next day reads the later commit');
  });

  await test('librarySkills: a backdated mainline commit on top of the in-window one that added a library skill does not hide it', () => {
    const dir = path.join(tmp('review-measure-backdated-'), 'shop');
    fs.mkdirSync(dir);
    git(dir, ['-c', 'init.defaultBranch=main', 'init', '-q']);
    for (const [k, v] of [['user.name', 'dev'], ['user.email', 'dev@example.com'], ['commit.gpgsign', 'false']]) git(dir, ['config', k, v]);
    write(dir, 'src/a.js', lines(2, 'a'));
    commit(dir, 'initial', S - 2 * DAY);
    write(dir, '.agents/skills/zod-traps/SKILL.md', '---\nname: zod-traps\ndescription: "Use when x."\n---\n\n# zod-traps\n');
    commit(dir, 'docs: a library skill', S + HOUR);
    write(dir, 'src/b.js', lines(2, 'b'));
    commit(dir, 'chore: backdated', S - 30 * DAY);
    const r = m.measure({ top: dir, sessions: [], sinceMs: S, untilMs: U, env: {} });
    assert.deepStrictEqual(r.facts.librarySkills, ['.agents/skills/zod-traps/SKILL.md']);
    assert.strictEqual(r.evidence['repo.librarySkill'].length, 1);
  });

  /** A repository with an initial commit two days before the window; `registry` is committed when given. */
  function ledgerRepo(prefix, registry = []) {
    const dir = path.join(tmp(prefix), 'ledger');
    fs.mkdirSync(dir);
    git(dir, ['-c', 'init.defaultBranch=main', 'init', '-q']);
    for (const [k, v] of [['user.name', 'dev'], ['user.email', 'dev@example.com'], ['commit.gpgsign', 'false']]) git(dir, ['config', k, v]);
    write(dir, 'src/base.js', lines(3, 'base'));
    commit(dir, 'initial', S - 2 * DAY);
    for (const [text, at] of registry) {
      write(dir, '.claude/registry.md', text);
      commit(dir, 'registry', at);
    }
    write(dir, 'docs/plans/LEDGER-9.steps.jsonl', stepLine('LEDGER-9', S - 3 * DAY));
    return dir;
  }

  await test('inFlight: a registry empty at the day\'s last mainline commit, or on the mainline only after the day, holds no unit that day; one never committed is read from the working tree', () => {
    const later = [registryOf('LEDGER-9'), U + 2 * DAY];
    const empty = ledgerRepo('review-measure-reg-empty-', [['', S - DAY], later]);
    assert.deepStrictEqual(m.measure({ top: empty, sessions: [], sinceMs: S, untilMs: U, env: {} }).groups.product.inFlight, [], 'empty that day');
    const late = ledgerRepo('review-measure-reg-late-', [later]);
    assert.deepStrictEqual(m.measure({ top: late, sessions: [], sinceMs: S, untilMs: U, env: {} }).groups.product.inFlight, [], 'not on the mainline yet');
    const gone = ledgerRepo('review-measure-reg-gone-', [[registryOf('LEDGER-9'), S - DAY]]);
    git(gone, ['rm', '-q', '.claude/registry.md']);
    commit(gone, 'registry: removed', S - HOUR);
    write(gone, '.claude/registry.md', registryOf('LEDGER-9'));
    assert.deepStrictEqual(m.measure({ top: gone, sessions: [], sinceMs: S, untilMs: U, env: {} }).groups.product.inFlight, [], 'held once, removed before the day');
    const loose = ledgerRepo('review-measure-reg-loose-');
    write(loose, '.claude/registry.md', registryOf('LEDGER-9'));
    assert.deepStrictEqual(m.measure({ top: loose, sessions: [], sinceMs: S, untilMs: U, env: {} }).groups.product.inFlight, [{ id: 'LEDGER-9', ageH: 96 }], 'never committed');
  });

  await test('quality: a backdated mainline commit on top of an in-window revert does not hide it', () => {
    const dir = ledgerRepo('review-measure-quality-');
    write(dir, 'src/base.js', lines(4, 'base'));
    commit(dir, 'Revert incorrect behavior', S + HOUR);
    assert.strictEqual(m.measure({ top: dir, sessions: [], sinceMs: S, untilMs: U, env: {} }).groups.quality.reverts, 1);
    write(dir, 'src/b.js', lines(2, 'b'));
    commit(dir, 'chore: backdated', S - 50 * DAY);
    assert.strictEqual(m.measure({ top: dir, sessions: [], sinceMs: S, untilMs: U, env: {} }).groups.quality.reverts, 1);
  });

  await test('sessions null (a source could not be read): every session-derived value null and in unknown, guard too; git and registry values measured', () => {
    const t = S + 2 * HOUR;
    const guardLog = [{ at: iso(t), t, session: 'x', decision: 'deny', rule: 'credential-read', reason: 'x', cmd: 'cat .env' }];
    const r = m.measure({ ...base, sessions: null, guardLog });
    const g = r.groups;
    for (const k of Object.keys(g.time)) assert.strictEqual(g.time[k], null, `time.${k}`);
    for (const k of Object.keys(g.owner)) assert.strictEqual(g.owner[k], null, `owner.${k}`);
    for (const k of ['fullRuns', 'fullMin', 'scopedMin', 'hookMin', 'redNoDefect', 'rerunSameTree']) assert.strictEqual(g.tests[k], null, `tests.${k}`);
    assert.deepStrictEqual([g.tests.budgetBreach, g.spend.usd, g.spend.perUnit, g.spend.meters], [[], null, null, {}]);
    assert.deepStrictEqual([g.harness.share, g.harness.usd, g.harness.hours], [null, null, null]);
    const paths = [
      ...['work', 'owner', 'host', 'tests', 'hooks', 'quota', 'permission', 'silent', 'parked'].map((k) => `time.${k}`),
      ...['fullRuns', 'fullMin', 'scopedMin', 'hookMin', 'redNoDefect', 'rerunSameTree', 'budgetBreach'].map((k) => `tests.${k}`),
      ...['prompts', 'goAheads', 'cards', 'frozenMin'].map((k) => `owner.${k}`),
      'spend.usd', 'spend.perUnit', 'spend.meters', 'harness.share', 'harness.usd', 'harness.hours',
    ];
    for (const p of paths) assert.ok(r.unknown.includes(p), p);
    assert.deepStrictEqual([r.facts.stalls, r.facts.harnessUnits], [null, null]);
    assert.strictEqual(g.product.landed, 1);
    assert.deepStrictEqual(g.product.inFlight, [{ id: 'SHOP-7', ageH: 30 }]);
    assert.deepStrictEqual([g.harness.opened, g.harness.closed], [3, 1]);
    // a refusal's class needs its session (a guard unit's own tests are no real catch), and transcript
    // refusals live in sessions alone: with the sessions lost, guard is unmeasured too
    for (const k of Object.keys(g.guard)) {
      assert.strictEqual(g.guard[k], null, `guard.${k}`);
      assert.ok(r.unknown.includes(`guard.${k}`), `guard.${k} in unknown`);
    }
    for (const p of ['product.landed', 'product.inFlight', 'harness.opened']) assert.ok(!r.unknown.includes(p), p);
    const measured = m.measure(base);
    assert.deepStrictEqual([measured.groups.spend.usd, measured.groups.time.work, measured.groups.owner.prompts], [0, 0, 0], 'an empty list is a measured zero');
  });

  await test('readSessions: an empty temp home reads nothing, and a tool that is not there is not unreadable', async () => {
    const home = tmp('review-measure-home-');
    const roots = [path.join(home, 'work', 'shop')];
    const none = await src.readSessions({ roots, sinceMs: S, untilMs: U, env: {}, home, sqlite: null, zstd: null });
    assert.deepStrictEqual(none.sessions, []);
    assert.deepStrictEqual(none.unread, [], 'absent sources, even without node:sqlite');
    const noDb = await src.readSessions({ roots, sinceMs: S, untilMs: U, env: {}, home });
    assert.deepStrictEqual(noDb.sessions, []);
    assert.deepStrictEqual(noDb.unread, [], 'no ZCode database is no source, not zcode io');

    // one Claude Code transcript under the temp home, found through the root it ran in
    const root = roots[0];
    const now = Date.now();
    const dir = path.join(home, '.claude', 'projects', root.replace(/[^A-Za-z0-9]/g, '-'));
    write(dir, 'sess-1.jsonl', [
      { type: 'user', cwd: root, timestamp: iso(now - 20 * MIN), message: { role: 'user', content: 'hello' } },
      { type: 'assistant', cwd: root, timestamp: iso(now - 19 * MIN), message: { role: 'assistant', content: [{ type: 'text', text: 'hi' }] } },
    ].map((x) => JSON.stringify(x)).join('\n') + '\n');
    const one = await src.readSessions({ roots, sinceMs: now - HOUR, untilMs: now + HOUR, env: {}, home, sqlite: null });
    assert.deepStrictEqual(one.sessions.map((s) => [s.tool, s.id, s.cwd]), [['claude', 'sess-1', root]]);
  });

  await test('measure on a directory that is no git repository: no throw, product unknown', () => {
    const dir = tmp('review-measure-plain-');
    const r = m.measure({ top: dir, sessions: [], sinceMs: S, untilMs: U, env: {} });
    const p = r.groups.product;
    assert.deepStrictEqual([p.landed, p.lines, p.deployed, p.inFlight, p.claimToMergeH], [null, null, null, [], { p50: null, max: null }]);
    for (const k of ['product.landed', 'product.lines', 'product.deployed', 'product.inFlight', 'product.claimToMergeH', 'spend.perUnit', 'quality.reverts', 'quality.fix7d']) {
      assert.ok(r.unknown.includes(k), k);
    }
    assert.deepStrictEqual([r.groups.spend.usd, r.groups.harness.share, r.facts.followUps, r.facts.guardFileLines], [0, 0, null, null]);
    assert.deepStrictEqual(Object.keys(r.groups), ['product', 'time', 'tests', 'harness', 'guard', 'spend', 'quality', 'owner']);
    assert.ok(Object.isFrozen(m.DEFAULTS) && Object.isFrozen(m.DEFAULTS.budgets));
  });

  for (const dir of cleanup.reverse()) fs.rmSync(dir, { recursive: true, force: true });
  console.log(`\nPassed: ${passed}`);
  console.log(`Failed: ${failed}`);
  process.exit(failed > 0 ? 1 : 0);
})();
