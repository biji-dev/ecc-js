/**
 * Tests for the iteration review's daily runners (harness-bootstrap runtime/review/daily.mjs,
 * backfill.mjs and unit.mjs): the local day window, repos.json of both schemas, the daily run over two
 * temp repositories (notes, repo copy only where gitignored, dry run, history and fleet judging, the
 * claim alarm, a failing measure, the priority call), the host summary, the backfill and the unit
 * report. Sessions come from an injected reader; nothing under the real home directory is read.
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
const DATE = '2026-11-20';
const iso = (t) => new Date(t).toISOString();
const noop = () => {};
const isAscii = (s) => /^[\x20-\x7e\n]*$/.test(s);
const lineCount = (s) => s.replace(/\n$/, '').split('\n').length;

// ---- Session records (contract K1), built inline
let toolSeq = 0;
function tool(t, { cmd = null, name = cmd === null ? 'Edit' : 'Bash', ms = 1000, waitKind = null } = {}) {
  toolSeq += 1;
  return { id: `tu${toolSeq}`, t, endMs: t + ms, name, cmd, bg: false, ok: true, marks: [], refusal: null, waitKind };
}
function session(id, { tools = [], turns = [], usd = 0, parentId = null, cwd = null } = {}) {
  const ts = [...tools.map((x) => x.t), ...tools.map((x) => x.endMs), ...turns.flatMap((x) => [x.start, x.end])];
  return {
    tool: 'claude', kind: parentId ? 'subagent' : 'main', id, parentId, cwd, file: null, host: null,
    startMs: Math.min(...ts), endMs: Math.max(...ts),
    usage: { usd, byFamily: usd ? { opus: usd } : {}, tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } },
    meters: {}, prompts: [], tools, turns, system: [], peers: { in: 0, out: 0 }, unread: [],
  };
}

// ---- temp git repositories, run with no inherited GIT_* variable and no hooks
const HOOKS = tmp('review-daily-hooks-');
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
  const pre = ['-c', 'user.name=dev', '-c', 'user.email=dev@example.invalid', '-c', 'commit.gpgsign=false', '-c', `core.hooksPath=${HOOKS}`];
  const r = spawnSync('git', [...pre, ...args], { cwd: dir, env: gitEnv(atMs), encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}
function write(dir, rel, text) {
  const file = path.join(dir, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}
function commit(dir, msg, atMs) {
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', msg], atMs);
}
const textLines = (n, tag) => Array.from({ length: n }, (_, i) => `${tag} ${i + 1}`).join('\n') + '\n';
const stepLine = (unit, t, step) => JSON.stringify({ t: iso(t), unit, step, event: 'start', round: 1 }) + '\n';

(async () => {
  console.log('\nharness-bootstrap review: daily, backfill and unit');
  const daily = await import(pathToFileURL(path.join(REVIEW, 'daily.mjs')).href);
  const { backfill } = await import(pathToFileURL(path.join(REVIEW, 'backfill.mjs')).href);
  const { unitReport } = await import(pathToFileURL(path.join(REVIEW, 'unit.mjs')).href);
  const noteLib = await import(pathToFileURL(path.join(REVIEW, 'note.mjs')).href);
  const { measure: realMeasure } = await import(pathToFileURL(path.join(REVIEW, 'measure.mjs')).href);

  const { sinceMs: S, untilMs: U } = daily.dayWindow(DATE);
  const NOW = U + 6 * HOUR; // 06:00 local the day after
  const before = (date, n) => {
    let d = date;
    for (let i = 0; i < n; i += 1) d = daily.yesterday(daily.dayWindow(d).sinceMs);
    return d;
  };

  /** A repository with a commit before the day and a product commit in it; shop ignores the repo copy and has a steps file. */
  function makeRepo(base, name, { ignore = false, steps = false } = {}) {
    const dir = path.join(base, name);
    fs.mkdirSync(dir);
    git(dir, ['-c', 'init.defaultBranch=main', 'init', '-q']);
    write(dir, 'src/base.js', textLines(3, 'base'));
    if (ignore) write(dir, '.gitignore', '.agents/harness/daily/\n');
    commit(dir, 'initial', S - 5 * DAY);
    if (steps) {
      write(dir, 'docs/plans/SHOP-7.steps.jsonl', stepLine('SHOP-7', U - 30 * HOUR, 's1') + stepLine('SHOP-7', U - 28 * HOUR, 's2'));
      commit(dir, 'docs: steps', S - DAY);
    }
    write(dir, `src/${name}.js`, textLines(6, name));
    commit(dir, `feat: ${name}`, S + 2 * HOUR);
    return dir;
  }

  /** Two repositories of host mac, a third of server-a, a temp HARNESS_HOME with repos.json (schema 2). */
  function fixture() {
    const base = tmp('review-daily-');
    const shop = makeRepo(base, 'shop', { ignore: true, steps: true });
    const ledger = makeRepo(base, 'ledger');
    const hh = path.join(base, 'hh');
    fs.mkdirSync(hh);
    write(hh, 'repos.json', JSON.stringify({
      schema: 2,
      repos: [
        { path: shop, project: 'shop', home: 'mac' },
        { path: ledger, project: 'ledger', home: 'mac' },
        { path: path.join(base, 'elsewhere'), project: 'other', home: 'server-a' },
      ],
    }));
    return { base, shop, ledger, hh };
  }

  /** An injected session reader over a map top -> sessions, recording each call's first root. */
  function reader(f, { shopUsd = 12, ledgerUsd = 3, days = [DATE] } = {}) {
    const byTop = new Map([[f.shop, []], [f.ledger, []]]);
    for (const date of days) {
      const { sinceMs } = daily.dayWindow(date);
      const turns = [{ start: sinceMs + HOUR, end: sinceMs + 3 * HOUR }];
      byTop.get(f.shop).push(session(`shop-${date}`, { cwd: f.shop, usd: shopUsd, turns, tools: [tool(sinceMs + HOUR, { cmd: 'node scripts/unit-step.mjs SHOP-7 s2 start' })] }));
      byTop.get(f.ledger).push(session(`ledger-${date}`, { cwd: f.ledger, usd: ledgerUsd, turns }));
    }
    const calls = [];
    const fn = async ({ roots, sinceMs, untilMs }) => {
      calls.push(roots[0]);
      return { sessions: (byTop.get(roots[0]) ?? []).filter((s) => s.startMs < untilMs && s.endMs >= sinceMs), unread: [] };
    };
    return { fn, calls };
  }

  const status = (dir) => git(dir, ['status', '--porcelain']);
  const noteFile = (hh, project, date, ext = 'json') => path.join(hh, 'daily', project, `${date}.${ext}`);
  const readNote = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));

  await test('localDate, dayWindow and yesterday: one local day each, the next day starting where it ends', () => {
    for (const date of ['2026-03-08', '2026-03-29', '2026-10-25', '2026-11-01', DATE, '2026-12-31']) {
      const w = daily.dayWindow(date);
      const next = daily.localDate(w.untilMs);
      assert.strictEqual(daily.localDate(w.sinceMs), date);
      assert.notStrictEqual(next, date);
      assert.strictEqual(w.untilMs, daily.dayWindow(next).sinceMs, `${date} ends where ${next} starts`);
      assert.ok([23, 24, 25].includes((w.untilMs - w.sinceMs) / HOUR), `${date}: ${(w.untilMs - w.sinceMs) / HOUR} h`);
      assert.strictEqual(daily.localDate(w.untilMs - 1), date);
      assert.strictEqual(daily.yesterday(daily.dayWindow(next).sinceMs + HOUR), date);
    }
    assert.strictEqual(daily.yesterday(NOW), DATE);
    assert.strictEqual(daily.yesterday(daily.dayWindow('2027-01-01').sinceMs + 12 * HOUR), '2026-12-31');
    assert.throws(() => daily.dayWindow('2026-02-30'), TypeError);
    assert.throws(() => daily.dayWindow('yesterday'), TypeError);
  });

  await test('runDaily over two repos: both notes written, shape-valid and small, the summary names both, setPriority(19) once', async () => {
    const f = fixture();
    const r = reader(f);
    const prio = [];
    const res = await daily.runDaily({ harnessHome: f.hh, host: 'mac', now: NOW, deps: { readSessions: r.fn, setPriority: (n) => prio.push(n) } });
    assert.deepStrictEqual(prio, [19]);
    assert.deepStrictEqual(r.calls.sort(), [f.ledger, f.shop].sort(), 'one read per repo of this host; server-a\'s repo is not read');
    for (const project of ['shop', 'ledger']) {
      const json = fs.readFileSync(noteFile(f.hh, project, DATE), 'utf8');
      const md = fs.readFileSync(noteFile(f.hh, project, DATE, 'md'), 'utf8');
      const note = JSON.parse(json);
      assert.deepStrictEqual(noteLib.noteShapeErrors(note), [], project);
      assert.ok(Buffer.byteLength(json) <= 2048, `${project} json ${Buffer.byteLength(json)} bytes`);
      assert.ok(lineCount(md) <= 40, `${project} md ${lineCount(md)} lines`);
      assert.deepStrictEqual([note.project, note.host, note.date, note.runtime], [project, 'mac', DATE, 'dev']);
      assert.strictEqual(note.product.landed, 1);
    }
    assert.strictEqual(readNote(noteFile(f.hh, 'shop', DATE)).spend.usd, 12);
    assert.strictEqual(readNote(noteFile(f.hh, 'ledger', DATE)).spend.usd, 3);
    assert.ok(!fs.existsSync(path.join(f.hh, 'daily', 'other')));
    assert.ok(res.lines.some((l) => /^shop 2026-11-20 landed 1 share \S+ flags \d+ \(\d+ not normal\) \d+ms$/.test(l)), res.lines.join('\n'));
    assert.ok(res.lines.some((l) => l.startsWith('ledger 2026-11-20 landed 1 ')), res.lines.join('\n'));
    assert.strictEqual(res.notes.length, 2);
    assert.ok(lineCount(res.summary) <= 24 && isAscii(res.summary));
    assert.ok(res.summary.startsWith('# mac 2026-11-20\n'));
    assert.ok(/- shop: landed 1,/.test(res.summary) && /- ledger: landed 1,/.test(res.summary), res.summary);
  });

  await test('the repo copy: written where .agents/harness/daily/ is gitignored, skipped with a line elsewhere, git status unchanged', async () => {
    const f = fixture();
    const st = [status(f.shop), status(f.ledger)];
    const res = await daily.runDaily({ harnessHome: f.hh, host: 'mac', now: NOW, deps: { readSessions: reader(f).fn, setPriority: noop } });
    for (const ext of ['json', 'md']) assert.ok(fs.existsSync(path.join(f.shop, '.agents', 'harness', 'daily', `${DATE}.${ext}`)), ext);
    assert.deepStrictEqual(fs.readFileSync(path.join(f.shop, '.agents', 'harness', 'daily', `${DATE}.json`), 'utf8'), fs.readFileSync(noteFile(f.hh, 'shop', DATE), 'utf8'));
    assert.ok(res.lines.includes(`repo copy skipped (ledger): .agents/harness/daily/${DATE}.json is not gitignored`), res.lines.join('\n'));
    assert.ok(!res.lines.some((l) => l.startsWith('repo copy skipped (shop)')));
    assert.ok(!fs.existsSync(path.join(f.ledger, '.agents')));
    assert.deepStrictEqual([status(f.shop), status(f.ledger)], st);
  });

  await test('the repo copy needs both files ignored: a repo ignoring only *.json keeps its tracked <date>.md, the home copy is written', async () => {
    const base = tmp('review-daily-md-');
    const dir = path.join(base, 'shop');
    fs.mkdirSync(dir);
    git(dir, ['-c', 'init.defaultBranch=main', 'init', '-q']);
    write(dir, '.gitignore', '.agents/harness/daily/*.json\n');
    write(dir, 'src/base.js', textLines(3, 'base'));
    const tracked = path.join(dir, '.agents', 'harness', 'daily', `${DATE}.md`);
    write(dir, `.agents/harness/daily/${DATE}.md`, 'tracked owner content\n');
    commit(dir, 'initial', S - 5 * DAY);
    const hh = path.join(base, 'hh');
    fs.mkdirSync(hh);
    const res = await daily.runDate({
      harnessHome: hh, host: 'mac', date: DATE, runtime: 'dev', repos: [{ top: dir, project: 'shop' }],
      deps: { readSessions: async () => ({ sessions: [], unread: [] }), setPriority: noop },
    });
    const lines = res.out.map((x) => x.text);
    assert.ok(lines.includes(`repo copy skipped (shop): .agents/harness/daily/${DATE}.md is not gitignored`), lines.join('\n'));
    assert.strictEqual(status(dir), '', 'the tracked markdown is unchanged');
    assert.strictEqual(fs.readFileSync(tracked, 'utf8'), 'tracked owner content\n');
    assert.ok(!fs.existsSync(path.join(dir, '.agents', 'harness', 'daily', `${DATE}.json`)), 'neither file in the repo');
    for (const ext of ['json', 'md']) assert.ok(fs.existsSync(noteFile(hh, 'shop', DATE, ext)), `home ${ext}`);
  });

  await test('isIgnored: true, false, and null when check-ignore fails or git does not start', () => {
    const f = fixture();
    const rel = `.agents/harness/daily/${DATE}.json`;
    assert.strictEqual(daily.isIgnored(f.shop, rel), true);
    assert.strictEqual(daily.isIgnored(f.ledger, rel), false);
    assert.strictEqual(daily.isIgnored(path.join(f.base, 'missing'), rel), null);
    assert.strictEqual(daily.isIgnored(f.shop, rel, { git: () => ({ status: null, stdout: '', stderr: 'spawn git ENOENT' }) }), null);
    assert.strictEqual(daily.isIgnored(f.shop, rel, { git: () => { throw new Error('boom'); } }), null);
  });

  await test('a check-ignore failure skips the repo copy with its line', async () => {
    const f = fixture();
    const res = await daily.runDaily({ harnessHome: f.hh, host: 'mac', now: NOW, only: 'shop', deps: { readSessions: reader(f).fn, setPriority: noop, git: () => ({ status: 128, stdout: '', stderr: 'fatal' }) } });
    assert.ok(res.lines.includes('repo copy skipped (shop): check-ignore failed'), res.lines.join('\n'));
    assert.ok(!fs.existsSync(path.join(f.shop, '.agents')));
    assert.ok(fs.existsSync(noteFile(f.hh, 'shop', DATE)));
    assert.ok(!fs.existsSync(path.join(f.hh, 'daily', 'ledger')), 'only shop ran');
  });

  await test('repoCopy false: no file in either repository', async () => {
    const f = fixture();
    const st = [status(f.shop), status(f.ledger)];
    const res = await daily.runDaily({ harnessHome: f.hh, host: 'mac', now: NOW, repoCopy: false, deps: { readSessions: reader(f).fn, setPriority: noop } });
    assert.ok(!fs.existsSync(path.join(f.shop, '.agents')) && !fs.existsSync(path.join(f.ledger, '.agents')));
    assert.ok(!res.lines.some((l) => l.startsWith('repo copy skipped')));
    assert.ok(fs.existsSync(noteFile(f.hh, 'shop', DATE)) && fs.existsSync(noteFile(f.hh, 'ledger', DATE)));
    assert.deepStrictEqual([status(f.shop), status(f.ledger)], st);
  });

  await test('dryRun: nothing written under HARNESS_HOME or in a repository, would-write lines, the summary still returned', async () => {
    const f = fixture();
    const res = await daily.runDaily({ harnessHome: f.hh, host: 'mac', now: NOW, dryRun: true, deps: { readSessions: reader(f).fn, setPriority: noop } });
    assert.deepStrictEqual(fs.readdirSync(f.hh), ['repos.json']);
    assert.ok(!fs.existsSync(path.join(f.shop, '.agents')));
    for (const p of [noteFile(f.hh, 'shop', DATE), noteFile(f.hh, 'ledger', DATE, 'md'), path.join(f.shop, '.agents', 'harness', 'daily', `${DATE}.json`)]) {
      assert.ok(res.lines.includes(`would write ${p}`), p);
    }
    assert.strictEqual(res.notes.length, 2);
    assert.ok(/- shop: /.test(res.summary) && /- ledger: /.test(res.summary));
  });

  await test('history: 8 earlier notes (spend 1..8) flag today\'s $50 against the baseline; 6 notes do not', async () => {
    const runWith = async (n) => {
      const f = fixture();
      for (let i = 1; i <= n; i += 1) {
        const date = before(DATE, i);
        const note = noteLib.emptyNote({ project: 'shop', host: 'mac', date, runtime: 'dev' });
        note.spend.usd = i;
        noteLib.writeNote(note, noteLib.renderNoteMd(note), { dirs: [path.join(f.hh, 'daily', 'shop')] });
      }
      await daily.runDaily({ harnessHome: f.hh, host: 'mac', now: NOW, repoCopy: false, deps: { readSessions: reader(f, { shopUsd: 50 }).fn, setPriority: noop } });
      return readNote(noteFile(f.hh, 'shop', DATE));
    };
    const eight = await runWith(8);
    assert.strictEqual(eight.spend.usd, 50);
    const flag = eight.flags.find((x) => x.measure === 'spend.usd');
    assert.ok(flag, JSON.stringify(eight.flags));
    assert.deepStrictEqual([flag.kind, flag.value], ['baseline', 50]);
    const six = await runWith(6);
    assert.ok(!six.flags.some((x) => x.kind === 'baseline'), JSON.stringify(six.flags));
  });

  await test('readyRows 2 and no claim in 24 h raise the product.claim alarm; readyRows null raises none', async () => {
    const f = fixture();
    const deps = { readSessions: reader(f).fn, setPriority: noop };
    await daily.runDaily({ harnessHome: f.hh, host: 'mac', now: NOW, repoCopy: false, readyRowsFor: (r) => (r.project === 'shop' ? 2 : null), deps });
    const claim = readNote(noteFile(f.hh, 'shop', DATE)).flags.find((x) => x.measure === 'product.claim');
    assert.ok(claim, 'shop: SHOP-7 claimed 30 h before the day ended');
    assert.deepStrictEqual([claim.kind, claim.value], ['alarm', 30]);
    assert.ok(!readNote(noteFile(f.hh, 'ledger', DATE)).flags.some((x) => x.measure === 'product.claim'));
    const g = fixture();
    await daily.runDaily({ harnessHome: g.hh, host: 'mac', now: NOW, repoCopy: false, deps: { readSessions: reader(g).fn, setPriority: noop } });
    assert.ok(!readNote(noteFile(g.hh, 'shop', DATE)).flags.some((x) => x.measure === 'product.claim'));
  });

  await test('a measure that throws: a FAIL line for that repo, no note for it, the other repo still written', async () => {
    const f = fixture();
    const measure = (args) => {
      if (args.top === f.shop) throw new Error('boom');
      return realMeasure(args);
    };
    const res = await daily.runDaily({ harnessHome: f.hh, host: 'mac', now: NOW, deps: { readSessions: reader(f).fn, measure, setPriority: noop } });
    assert.ok(res.lines.includes(`FAIL shop ${DATE}: measure: boom`), res.lines.join('\n'));
    assert.ok(!fs.existsSync(noteFile(f.hh, 'shop', DATE)));
    assert.ok(fs.existsSync(noteFile(f.hh, 'ledger', DATE)));
    assert.deepStrictEqual(res.notes.map((n) => n.project), ['ledger']);
    const s = await daily.scoreRepo({ top: f.shop, project: 'shop', date: DATE, host: 'mac', runtime: 'dev', harnessHome: f.hh, sessions: [], guardLog: [], deps: { measure } });
    assert.deepStrictEqual(s.unknown, ['measure: boom']);
    assert.deepStrictEqual(noteLib.noteShapeErrors(s.note), []);
  });

  await test('a source that could not be read: time, tests, spend, owner and the harness share null and in unknown; a torn line measures as today', async () => {
    const f = fixture();
    const r = reader(f);
    const withUnread = (unread) => async (args) => ({ ...(await r.fn(args)), unread });
    const score = (extra) => daily.scoreRepo({ top: f.shop, project: 'shop', date: DATE, host: 'mac', runtime: 'dev', harnessHome: f.hh, guardLog: [], ...extra });
    const LOST = ['time.work', 'time.owner', 'time.silent', 'tests.fullRuns', 'tests.fullMin', 'tests.scopedMin', 'tests.hookMin', 'tests.budgetBreach',
      'spend.usd', 'spend.perUnit', 'owner.prompts', 'owner.goAheads', 'harness.share', 'harness.usd', 'harness.hours'];
    const lost = await score({ deps: { readSessions: withUnread(['codex io']) } });
    const n = lost.note;
    assert.deepStrictEqual(
      [n.time.work, n.tests.fullRuns, n.tests.fullMin, n.spend.usd, n.spend.perUnit, n.owner.prompts, n.harness.share, n.harness.usd, n.harness.hours],
      [null, null, null, null, null, null, null, null, null],
    );
    assert.deepStrictEqual(n.tests.budgetBreach, []);
    for (const p of [...LOST, 'unread: codex io']) assert.ok(lost.unknown.includes(p), p);
    assert.strictEqual(n.product.landed, 1, 'git is still read');
    assert.deepStrictEqual(noteLib.noteShapeErrors(daily.finishNote(n, { facts: lost.facts, evidence: lost.evidence }).note), []);

    const torn = await score({ deps: { readSessions: withUnread(['line']) } });
    assert.strictEqual(torn.note.spend.usd, 12);
    assert.strictEqual(typeof torn.note.time.work, 'number');
    assert.strictEqual(torn.note.tests.fullRuns, 0);
    assert.ok(torn.unknown.includes('unread: line'));
    for (const p of LOST.filter((x) => x !== 'spend.perUnit')) assert.ok(!torn.unknown.includes(p), p);

    // prefetched sessions (the backfill's) carry their reader's unread list
    const sessions = (await r.fn({ roots: [f.shop], sinceMs: S, untilMs: U })).sessions;
    const pre = await score({ sessions, unread: ['zcode no sqlite'] });
    assert.strictEqual(pre.note.spend.usd, null);
    assert.ok(pre.unknown.includes('spend.usd') && pre.unknown.includes('unread: zcode no sqlite'), pre.unknown.join(', '));
    const res = await daily.runDate({
      harnessHome: f.hh, host: 'mac', date: DATE, runtime: 'dev', repos: [{ top: f.shop, project: 'shop' }], repoCopy: false,
      prefetched: new Map([[f.shop, { sessions, guardLog: [], unread: ['zst'] }]]), deps: { setPriority: noop },
    });
    assert.strictEqual(res.notes.length, 1, res.out.map((x) => x.text).join('\n'));
    assert.strictEqual(readNote(noteFile(f.hh, 'shop', DATE)).spend.usd, null);
  });

  await test('a repo over 120 s by the clock gets a SLOW line and is still written', async () => {
    const f = fixture();
    let t = 0;
    const clock = () => (t += 130_000);
    const res = await daily.runDaily({ harnessHome: f.hh, host: 'mac', now: NOW, only: 'ledger', deps: { readSessions: reader(f).fn, setPriority: noop, clock } });
    assert.ok(res.lines.includes('SLOW ledger 130s'), res.lines.join('\n'));
    assert.ok(fs.existsSync(noteFile(f.hh, 'ledger', DATE)));
  });

  await test('readRepos: schema 2 keeps this host\'s repos, schema 1 keeps all, a missing file gives a line', async () => {
    const hh = tmp('review-daily-repos-');
    const entries = [{ path: '/w/shop', project: 'shop', home: 'mac' }, { path: '/w/ledger', project: 'ledger', home: 'server-a' }];
    write(hh, 'repos.json', JSON.stringify({ schema: 2, repos: entries }));
    assert.deepStrictEqual(daily.readRepos(hh, 'mac'), { repos: [{ top: '/w/shop', project: 'shop' }], lines: [] });
    assert.deepStrictEqual(daily.readRepos(hh, 'server-a').repos, [{ top: '/w/ledger', project: 'ledger' }]);
    write(hh, 'repos.json', JSON.stringify({ schema: 1, repos: entries.map(({ path: p, project }) => ({ path: p, project })) }));
    assert.deepStrictEqual(daily.readRepos(hh, 'mac').repos, [{ top: '/w/shop', project: 'shop' }, { top: '/w/ledger', project: 'ledger' }]);
    write(hh, 'repos.json', JSON.stringify({ schema: 1, repos: [{ path: 'relative', project: 'shop' }, { path: '/w/x', project: '../x' }] }));
    const bad = daily.readRepos(hh, 'mac');
    assert.deepStrictEqual(bad.repos, []);
    assert.strictEqual(bad.lines.length, 2);
    fs.rmSync(path.join(hh, 'repos.json'));
    const missing = daily.readRepos(hh, 'mac');
    assert.deepStrictEqual(missing.repos, []);
    assert.ok(missing.lines.length === 1 && missing.lines[0].startsWith('repos.json missing'), missing.lines.join('\n'));
    const res = await daily.runDaily({ harnessHome: hh, host: 'mac', now: NOW, deps: { readSessions: () => assert.fail('no repo, no read'), setPriority: noop } });
    assert.ok(res.lines.includes('no repos for host mac'), res.lines.join('\n'));
    assert.deepStrictEqual(fs.readdirSync(hh), []);
  });

  await test('hostSummary: at most 24 lines, ASCII, alarms first, deterministic', () => {
    const notes = Array.from({ length: 30 }, (_, i) => {
      const n = noteLib.emptyNote({ project: `p${String(i).padStart(2, '0')}`, host: 'mac', date: DATE, runtime: 'dev' });
      n.product.deployed = null;
      n.flags = [
        { measure: 'time.silent', value: 2, band: [0.1, 1], kind: 'baseline', cause: 'silence', normal: false, evidence: [], measured: true },
        { measure: 'harness.share', value: 0.4, band: null, kind: 'alarm', cause: 'harness unit in a product slot', normal: false, evidence: [], measured: true },
        { measure: 'spend.usd', value: 9, band: [1, 3], kind: 'baseline', cause: 'review round found a P1', normal: true, evidence: [], measured: true },
      ];
      return n;
    });
    const out = daily.hostSummary(notes, { host: 'mac', date: DATE });
    assert.ok(lineCount(out) <= 24 && isAscii(out), out);
    assert.strictEqual(out, daily.hostSummary([...notes].reverse(), { host: 'mac', date: DATE }));
    assert.ok(/deployed n\/a/.test(out));
    assert.ok(/more projects/.test(out));
    const flagLines = out.split('\n').filter((l) => /^- p\d\d (time|harness|spend)\./.test(l));
    assert.strictEqual(flagLines.length, 10);
    assert.ok(flagLines.every((l) => l.includes('harness.share 0.4 (<= 0.15): harness unit in a product slot')), 'alarms first');
    assert.ok(!out.includes('review round found a P1'), 'normal flags are left out');
  });

  await test('backfill 3 days: oldest first, sessions read once per repo, an existing date skipped, force rewrites, no repo copy', async () => {
    const f = fixture();
    const dates = [before(DATE, 2), before(DATE, 1), DATE];
    const r = reader(f, { days: dates });
    const sentinel = noteFile(f.hh, 'shop', dates[1]);
    write(path.dirname(sentinel), path.basename(sentinel), 'sentinel\n');
    const res = await backfill({ days: 3, harnessHome: f.hh, host: 'mac', now: NOW, deps: { readSessions: r.fn, setPriority: noop } });
    assert.deepStrictEqual(res.dates, dates);
    assert.deepStrictEqual(r.calls.sort(), [f.ledger, f.shop].sort(), 'one read per repository');
    assert.deepStrictEqual(res.lines.filter((l) => l.startsWith('backfill ')), [
      `backfill ${dates[0]}: 2 notes, 0 skipped`,
      `backfill ${dates[1]}: 1 notes, 1 skipped`,
      `backfill ${dates[2]}: 2 notes, 0 skipped`,
    ]);
    assert.strictEqual(fs.readFileSync(sentinel, 'utf8'), 'sentinel\n');
    for (const date of dates) for (const project of ['shop', 'ledger']) assert.ok(fs.existsSync(noteFile(f.hh, project, date)), `${project} ${date}`);
    assert.strictEqual(readNote(noteFile(f.hh, 'shop', dates[0])).spend.usd, 12, 'each date keeps its own sessions');
    assert.ok(!fs.existsSync(path.join(f.shop, '.agents')), 'no repo copy');

    const forced = await backfill({ days: 3, force: true, harnessHome: f.hh, host: 'mac', now: NOW, deps: { readSessions: r.fn, setPriority: noop } });
    assert.ok(forced.lines.includes(`backfill ${dates[1]}: 2 notes, 0 skipped`), forced.lines.join('\n'));
    assert.deepStrictEqual(noteLib.noteShapeErrors(readNote(sentinel)), []);
    assert.strictEqual(r.calls.length, 4);
    assert.ok(!fs.existsSync(path.join(f.shop, '.agents')));

    // a source the reader could not read reaches every backfilled date as null, never a measured 0
    const lost = async (args) => ({ ...(await r.fn(args)), unread: ['codex io'] });
    await backfill({ days: 3, force: true, harnessHome: f.hh, host: 'mac', now: NOW, deps: { readSessions: lost, setPriority: noop } });
    for (const date of dates) assert.strictEqual(readNote(noteFile(f.hh, 'shop', date)).spend.usd, null, date);
  });

  await test('unitReport: SHOP-7\'s steps, its buckets ranked, an owner brake from a 40 min wait; no session found', async () => {
    const f = fixture();
    const t0 = U - 29 * HOUR;
    const unitSession = session('u1', {
      cwd: f.shop,
      usd: 7.5,
      turns: [{ start: t0, end: t0 + 3 * HOUR }],
      tools: [
        tool(t0, { cmd: 'node scripts/unit-step.mjs SHOP-7 s2 start' }),
        tool(t0 + HOUR, { name: 'AskUserQuestion', ms: 40 * MIN, waitKind: 'ask' }),
        tool(t0 + 2 * HOUR, { cmd: 'npm test', ms: 20 * MIN }),
      ],
    });
    const sub = session('u1-sub', { parentId: 'u1', cwd: f.shop, usd: 1, turns: [{ start: t0 + 10 * MIN, end: t0 + 20 * MIN }] });
    const other = session('o1', { cwd: f.ledger, usd: 99, turns: [{ start: t0, end: t0 + HOUR }] });
    const seen = [];
    const readSessions = async (args) => {
      seen.push(args);
      return { sessions: [unitSession, sub, other], unread: [] };
    };
    const r = await unitReport({ top: f.shop, unit: 'SHOP-7', now: NOW, harnessHome: f.hh, deps: { readSessions } });
    const text = r.text;
    assert.strictEqual(seen[0].sinceMs, U - 31 * HOUR, 'an hour before the claim');
    assert.strictEqual(seen[0].untilMs, NOW);
    assert.ok(text.startsWith('# SHOP-7: 36 h since claim, $8.50\n'), text);
    assert.ok(lineCount(text) <= 30 && isAscii(text), text);
    assert.ok(text.includes('s1 start r1') && text.includes('s2 start r1'), text);
    const work = text.indexOf('- work 2 h');
    const owner = text.indexOf('- owner 0.7 h\n');
    const testsAt = text.indexOf('- tests 0.3 h\n');
    assert.ok(text.indexOf('## Where the time went') < work && work < owner && owner < testsAt, text);
    assert.ok(/## Brakes\n- owner 0\.7 h: owner asked about process \(u1 /.test(text), text);
    assert.ok(text.includes('- tests 0.3 h: full run over budget (npm test)'), text);
    assert.ok(/## Spend\n- \$8\.50 over 2 sessions/.test(text), text);
    assert.deepStrictEqual(r.unknown, []);

    const none = await unitReport({ top: f.shop, unit: 'SHOP-7', now: NOW, harnessHome: f.hh, deps: { readSessions: async () => ({ sessions: [other], unread: [] }) } });
    assert.ok(none.text.startsWith('# SHOP-7: no session found\n'), none.text);
    assert.ok(none.unknown.some((u) => u.startsWith('no session ran SHOP-7')), none.unknown.join('\n'));
    const noSteps = await unitReport({ top: f.shop, unit: 'SHOP-99', now: NOW, harnessHome: f.hh, deps: { readSessions: async (a) => (seen.push(a), { sessions: [], unread: [] }) } });
    assert.ok(noSteps.text.startsWith('# SHOP-99: no session found'));
    assert.strictEqual(seen[seen.length - 1].sinceMs, NOW - 7 * DAY - HOUR, 'no steps file: 7 days back');
    assert.deepStrictEqual(fs.readdirSync(f.hh), ['repos.json'], 'read-only');
  });

  for (const dir of cleanup.reverse()) fs.rmSync(dir, { recursive: true, force: true });
  console.log(`\nPassed: ${passed}`);
  console.log(`Failed: ${failed}`);
  process.exit(failed > 0 ? 1 : 0);
})();
