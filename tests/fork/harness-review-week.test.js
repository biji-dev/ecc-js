/**
 * Tests for the iteration review's week run and notes export (biji-dev/ecc-js, task 08): repos.json
 * schema 1 and 2, the week slot, the export of the last N local days, the remote notes over an injected
 * ssh, the deterministic digest, the analyst and synthesis runs over an injected claude, the dry run,
 * and the default exec killing its process group. No real ssh or claude ever runs.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, '..', '..');
const REVIEW = path.join(ROOT, 'skills', 'harness-bootstrap', 'runtime', 'review');
const RETRO_CORE = path.join(ROOT, 'skills', 'harness-bootstrap', 'templates', 'scripts', 'lib', 'retro-core.mjs');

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

/** Every file under a directory, relative to it. */
function filesUnder(dir) {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, e.name);
      if (e.isDirectory()) walk(full);
      else out.push(path.relative(dir, full));
    }
  };
  walk(dir);
  return out.sort();
}

const pad2 = (n) => String(n).padStart(2, '0');
const local = (d) => `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
/** The local date `n` days after 2026-11-`day`. */
const nov = (day) => local(new Date(2026, 10, day, 12));
// a local Monday and a local Wednesday, 09:00
const MONDAY = new Date(2026, 10, 23, 9, 0).getTime();
const WEDNESDAY = new Date(2026, 10, 25, 9, 0).getTime();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  console.log('\nharness review: the week run and the notes export');
  const N = await import(pathToFileURL(path.join(REVIEW, 'note.mjs')).href);
  const E = await import(pathToFileURL(path.join(REVIEW, 'export.mjs')).href);
  const W = await import(pathToFileURL(path.join(REVIEW, 'week.mjs')).href);
  const { isoWeek } = await import(pathToFileURL(RETRO_CORE).href);

  /** A note with `set` applied: { 'time.owner': 2 } sets note.time.owner. */
  const note = (project, host, date, set = {}, flags = []) => {
    const n = N.emptyNote({ project, host, date, runtime: '14.0.0' });
    for (const [p, v] of Object.entries(set)) {
      const [g, k] = p.split('.');
      n[g][k] = v;
    }
    n.flags = flags;
    return n;
  };
  const flag = (measure, over = {}) => ({ measure, value: 1, band: [0, 1], kind: 'baseline', cause: 'unexplained', normal: false, evidence: [], measured: true, ...over });
  const writeNoteFile = (home, n) => {
    const dir = path.join(home, 'daily', n.project);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${n.date}.json`), JSON.stringify(n));
  };

  /** A recording exec: ssh answers from `remote[host]`, claude from `analyst(prompt)`. */
  const recorder = ({ remote = {}, analyst = () => ({ status: 0, text: 'ANALYSIS' }), claude = '/fake/bin/claude' } = {}) => {
    const calls = [];
    const exec = async (cmd, args, opts = {}) => {
      calls.push({ cmd, args: [...args], opts: { ...opts } });
      if (cmd === 'ssh') {
        const r = remote[args[4]];
        if (!r) return { status: 255, stdout: '', stderr: `ssh: Could not resolve hostname ${args[4]}\n`, timedOut: false };
        return { status: 0, stdout: r.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join('\n'), stderr: '', timedOut: false };
      }
      if (cmd === claude) {
        const r = analyst(args[1]);
        if (r.status !== 0) return { status: r.status, stdout: '', stderr: 'boom\n', timedOut: false };
        return { status: 0, stdout: JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: r.text, num_turns: 3 }), stderr: '', timedOut: false };
      }
      throw new Error(`unexpected exec ${cmd}`);
    };
    return { exec, calls };
  };

  /** A harness home on `mac` with repos on mac, server-a and server-b, and shop notes on disk. */
  const fleetHome = () => {
    const home = tmp('review-week-home-');
    fs.writeFileSync(path.join(home, 'host.json'), JSON.stringify({ schema: 1, host: 'mac', models: {} }));
    fs.writeFileSync(path.join(home, 'repos.json'), JSON.stringify({
      schema: 2,
      repos: [
        { path: '/work/shop', project: 'shop', home: 'mac' },
        { path: '/work/ledger', project: 'ledger', home: 'server-a' },
        { path: '/work/ledger-two', project: 'ledger', home: 'server-b' },
      ],
    }));
    for (const day of [18, 20, 22]) writeNoteFile(home, note('shop', 'mac', nov(day), { 'product.landed': 2, 'time.owner': 1, 'spend.usd': 10 }));
    return home;
  };
  const remoteLedger = [note('ledger', 'server-a', nov(19), { 'product.landed': 1 }), note('ledger', 'server-a', nov(21), { 'product.deployed': 1 })];
  const WORK = (home) => path.join(home, 'weekly', 'work', '2026-W48-mon');

  await test('readRepos: schema 1 and 2 parse; bad JSON, schema 3, a repo without a project throw; hostsOf puts this host first and dedupes', async () => {
    const one = W.readRepos(JSON.stringify({ schema: 1, repos: [{ path: '/work/shop', project: 'shop', log: 'x' }] }));
    assert.deepStrictEqual(one, { schema: 1, repos: [{ path: '/work/shop', project: 'shop', home: null }] });
    const two = W.readRepos(JSON.stringify({ schema: 2, repos: [
      { path: '/a', project: 'shop', home: 'server-b' },
      { path: '/b', project: 'ledger', home: 'mac' },
      { path: '/c', project: 'ledger', home: 'server-a' },
      { path: '/d', project: 'shop', home: 'server-b' },
    ] }));
    assert.strictEqual(two.schema, 2);
    assert.deepStrictEqual(two.repos.map((r) => r.home), ['server-b', 'mac', 'server-a', 'server-b']);
    assert.throws(() => W.readRepos('{not json'), /not JSON/);
    assert.throws(() => W.readRepos(JSON.stringify({ schema: 3, repos: [] })), /schema 3/);
    assert.throws(() => W.readRepos(JSON.stringify({ schema: 1, repos: [{ path: '/a' }] })), /no project/);
    assert.throws(() => W.readRepos(JSON.stringify({ schema: 2, repos: [{ path: '/a', project: 'shop' }] })), /no home/);
    assert.throws(() => W.readRepos(JSON.stringify({ schema: 2, repos: [{ path: '/a', project: 'shop', home: '-oProxyCommand=x' }] })), /no home/);
    assert.deepStrictEqual(W.hostsOf(two, 'mac'), ['mac', 'server-a', 'server-b']);
    assert.deepStrictEqual(W.hostsOf(two.repos, 'server-a'), ['server-a', 'mac', 'server-b']);
    assert.deepStrictEqual(W.hostsOf(one, 'mac'), ['mac'], 'a schema-1 repo is this host');
    // js.19: a schema 2 home an upgrade left null is this host's; peers add hosts repos.json never names
    const nulled = W.readRepos(JSON.stringify({ schema: 2, repos: [{ path: '/work/shop', project: 'shop', home: null }] }));
    assert.deepStrictEqual(nulled.repos, [{ path: '/work/shop', project: 'shop', home: null }]);
    assert.deepStrictEqual(W.hostsOf(nulled, 'mac'), ['mac']);
    assert.deepStrictEqual(W.hostsOf(nulled, 'mac', { 'server-b': 'agent@server-b', 'server-a': 'server-a', mac: 'x' }), ['mac', 'server-a', 'server-b']);
    assert.deepStrictEqual(W.hostsOf(two, 'mac', { 'server-c': 'root@server-c', 'Bad Name': 'x' }), ['mac', 'server-a', 'server-b', 'server-c']);
  });

  await test('weekSlot: a local Monday is mon, a Wednesday mid; the week id is isoWeek', async () => {
    assert.strictEqual(new Date(MONDAY).getDay(), 1);
    assert.deepStrictEqual(W.weekSlot(MONDAY), { week: isoWeek(MONDAY), slot: 'mon' });
    assert.deepStrictEqual(W.weekSlot(WEDNESDAY), { week: isoWeek(WEDNESDAY), slot: 'mid' });
    assert.strictEqual(W.weekSlot(MONDAY).week, '2026-W48');
  });

  await test('exportNotes: 9 days of two projects with days=7 give 7 days of lines sorted by project then date; a malformed note is unread', async () => {
    const home = tmp('review-export-');
    const written = [];
    for (const project of ['shop', 'ledger']) {
      for (let day = 15; day <= 23; day += 1) {
        const n = note(project, 'mac', nov(day), { 'product.landed': day });
        writeNoteFile(home, n);
        written.push(n);
      }
    }
    writeNoteFile(home, note('shop', 'mac', nov(24)));
    const now = new Date(2026, 10, 23, 18).getTime();
    const r = E.exportNotes({ harnessHome: home, days: 7, now });
    assert.strictEqual(r.lines.length, 14);
    assert.deepStrictEqual(r.unread, []);
    const parsed = r.lines.map((l) => JSON.parse(l));
    const want = [...['ledger', 'shop'].flatMap((p) => [17, 18, 19, 20, 21, 22, 23].map((d) => `${p} ${nov(d)}`))];
    assert.deepStrictEqual(parsed.map((n) => `${n.project} ${n.date}`), want);
    for (const n of parsed) assert.deepStrictEqual(n, written.find((w) => w.project === n.project && w.date === n.date));
    for (const l of r.lines) assert.ok(!l.includes('\n') && !l.includes(': '), 'compact JSON');

    const bad = tmp('review-export-bad-');
    writeNoteFile(bad, note('shop', 'mac', nov(20)));
    fs.writeFileSync(path.join(bad, 'daily', 'shop', `${nov(21)}.json`), '{not json');
    const misshaped = note('shop', 'mac', nov(22));
    delete misshaped.time;
    fs.writeFileSync(path.join(bad, 'daily', 'shop', `${nov(22)}.json`), JSON.stringify(misshaped));
    fs.writeFileSync(path.join(bad, 'daily', 'shop', `${nov(10)}.json`), '{old and bad');
    const b = E.exportNotes({ harnessHome: bad, days: 7, now });
    assert.strictEqual(b.lines.length, 1);
    assert.deepStrictEqual(b.unread, [`shop/${nov(21)}.json: not JSON`, `shop/${nov(22)}.json: missing time`]);
    assert.deepStrictEqual(E.exportNotes({ harnessHome: tmp('review-export-empty-'), now }), { lines: [], unread: [] });
  });

  await test('remoteNotes: the exact ssh args; status 255 is its first stderr line; a timeout; a garbage line skipped; never throws', async () => {
    const calls = [];
    const n1 = note('ledger', 'server-a', nov(20));
    const n2 = note('ledger', 'server-a', nov(21));
    const misshaped = { ...note('ledger', 'server-a', nov(22)), extra: 1 };
    const ok = (cmd, args, opts) => {
      calls.push({ cmd, args, opts });
      return { status: 0, stdout: `${JSON.stringify(n1)}\ngarbage line\n${JSON.stringify(misshaped)}\n\n${JSON.stringify(n2)}\n`, stderr: '', timedOut: false };
    };
    const r = await W.remoteNotes('server-a', { exec: ok, days: 7 });
    assert.deepStrictEqual(calls[0].cmd, 'ssh');
    assert.deepStrictEqual(calls[0].args, ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=10', 'server-a', '"$HOME/.agents/harness/bin/harness" review export --days 7 --json']);
    assert.strictEqual(calls[0].opts.timeoutMs, 120_000);
    assert.strictEqual(r.error, null);
    assert.deepStrictEqual(r.notes, [n1, n2]);

    // a peers target (user@host) is what ssh dials; the notes still belong to the host name; an option is never a target
    const r2 = await W.remoteNotes('server-a', { exec: ok, days: 7, target: 'agent@server-a' });
    assert.strictEqual(calls[1].args[4], 'agent@server-a');
    assert.strictEqual(r2.error, null);
    await W.remoteNotes('server-a', { exec: ok, days: 7, target: '-oProxyCommand=x' });
    assert.strictEqual(calls[2].args[4], 'server-a');

    const refused = async () => ({ status: 255, stdout: '', stderr: '\nssh: connect to host server-a port 22: Connection refused\nmore\n', timedOut: false });
    assert.deepStrictEqual(await W.remoteNotes('server-a', { exec: refused }), { notes: [], error: 'server-a: ssh: connect to host server-a port 22: Connection refused' });
    const slow = () => ({ status: null, stdout: '', stderr: '', timedOut: true });
    assert.deepStrictEqual(await W.remoteNotes('server-b', { exec: slow }), { notes: [], error: 'server-b: timeout' });
    const silent = () => ({ status: 3, stdout: '', stderr: '', timedOut: false });
    assert.deepStrictEqual(await W.remoteNotes('server-b', { exec: silent }), { notes: [], error: 'server-b: exit 3' });
    const thrower = () => {
      throw new Error('spawn ssh ENOENT');
    };
    assert.deepStrictEqual(await W.remoteNotes('server-b', { exec: thrower }), { notes: [], error: 'server-b: spawn ssh ENOENT' });
  });

  await test('weekDigest: deterministic; Product sums and nothing deployed; Brakes ranked; ALARM over 0.20; n/a for nulls; ASCII only', async () => {
    const notes = [
      note('shop', 'mac', nov(18), { 'product.landed': 2, 'product.lines': 100, 'product.deployed': 1, 'product.claimToMergeH': { p50: 1, max: 5 }, 'time.owner': 2, 'time.silent': 1, 'harness.usd': 15, 'spend.usd': 60, 'harness.opened': 1, 'tests.budgetBreach': ['full 31 min'] },
        [flag('time.owner', { normal: true, cause: 'owner-only product decision', evidence: ['card s1 — decision'] })]),
      note('shop', 'mac', nov(20), { 'product.landed': 3, 'product.lines': null, 'product.inFlight': [{ id: 'a', ageH: 2 }, { id: 'b', ageH: null }], 'product.claimToMergeH': { p50: 1, max: 9 }, 'time.owner': 1.5, 'harness.usd': 10, 'spend.usd': 40, 'quality.p0p1ByStep': { 8: 1, 2: null } },
        [flag('time.owner', { cause: 'owner asked about process', evidence: ['café prompt', 'second', 'third'] }), flag('time.silent', { kind: 'alarm' })]),
      note('ledger', 'server-a', nov(19), { 'product.landed': null, 'product.lines': null, 'product.deployed': null, 'product.claimToMergeH': { p50: null, max: null }, 'time.owner': 0.5, 'time.silent': null, 'harness.usd': 1, 'spend.usd': 100, 'quality.p0p1ByStep': { 8: 2 } }),
      note('ledger', 'server-a', nov(21), { 'product.landed': null, 'product.lines': null, 'product.deployed': 0, 'product.claimToMergeH': { p50: null, max: null }, 'time.owner': 0.5 }),
    ];
    const opts = { week: '2026-W48', slot: 'mon', hosts: ['mac', 'server-a', 'server-b'], errors: ['server-b: timeout'] };
    const text = W.weekDigest(notes, opts);
    assert.strictEqual(text, W.weekDigest(notes, opts), 'same input, same text');
    assert.strictEqual(text, W.weekDigest([...notes].reverse(), opts), 'input order does not matter');
    const lines = text.trimEnd().split('\n');
    assert.strictEqual(lines[0], '# Week 2026-W48 (mon)');
    assert.ok(lines.includes('Hosts read: mac, server-a, server-b; notes: 4'), text);
    assert.ok(lines.includes('- error: server-b: timeout'));
    const order = ['## Product', '## Brakes', '## Harness share', '## Tests', '## Guard', '## Quality', '## Flags'].map((h) => lines.indexOf(h));
    assert.ok(order.every((i, k) => i > 0 && (k === 0 || i > order[k - 1])), `sections in order: ${order}`);
    assert.ok(lines.includes('| shop | 5 | 100 | 1 | 2 | 9 |'), 'shop: landed 2+3, lines 100 (null skipped), deployed 1, last inFlight 2, max claim 9');
    assert.ok(lines.includes('| ledger | n/a | n/a | 0 | 0 | n/a |'), 'ledger: only nulls are n/a, a 0 stays 0');
    assert.ok(lines.includes('- ledger: nothing deployed this week'));
    assert.ok(!lines.includes('- shop: nothing deployed this week'));
    const brakes = lines.slice(lines.indexOf('## Brakes'), lines.indexOf('## Harness share'));
    const ownerRow = brakes.findIndex((l) => l.startsWith('| owner |'));
    const silentRow = brakes.findIndex((l) => l.startsWith('| silent |'));
    assert.ok(ownerRow > 0 && silentRow > ownerRow, 'owner (4.5 h) above silent (1 h)');
    assert.strictEqual(brakes[ownerRow], '| owner | 4.5 | shop 3.5, ledger 1 | 1 | 1 |');
    assert.strictEqual(brakes[silentRow], '| silent | 1 | shop 1 | 0 | 1 |');
    assert.ok(brakes.includes('| hooks | 0 | - | 0 | 0 |'));
    assert.ok(lines.includes('| shop | 0.25 | 25 | 100 | 1 | 0 |'), 'harness 25 / spend 100');
    assert.ok(lines.includes('- shop: ALARM week share 0.25 > 0.15'));
    assert.ok(!lines.some((l) => l.includes('ledger: ALARM')), 'ledger at 0.01 has no alarm');
    assert.ok(lines.some((l) => l.startsWith('| shop | 0 | 0 | 0 | 0 | 0 | 0 | 1 |')), 'one budget breach');
    assert.ok(lines.includes('| shop | 0 | 0 | 2=n/a 8=1 |'), 'p0p1ByStep per step, a null-only step n/a');
    assert.ok(lines.includes('| ledger | 0 | 0 | 8=2 |'));
    const flags = lines.slice(lines.indexOf('## Flags'));
    assert.ok(flags[2].startsWith('- time.silent alarm x1 (shop)') || flags[2].startsWith('- time.owner baseline x2 (shop)'), flags.join('\n'));
    const owner = flags.find((l) => l.startsWith('- time.owner baseline x2 (shop) cause: '));
    assert.ok(owner, flags.join('\n'));
    assert.ok(owner.includes('(1 of 2 normal)'));
    assert.ok(owner.endsWith('evidence: "caf? prompt"; "second"'), 'the newest flag, two evidence strings');
    assert.ok(/^[\x20-\x7e\n]*$/.test(text), 'ASCII only');

    // 60 notes over 30 days, each with flags on many measures: at most 200 lines, still ASCII
    const many = [];
    for (let i = 0; i < 60; i += 1) {
      const date = local(new Date(2026, 9, 1 + (i % 30), 12));
      const fl = Array.from({ length: 6 }, (_, k) => flag(`m.measure${(i * 6 + k) % 70}`, { evidence: ['über long evidence '.repeat(20)] }));
      many.push(note(i % 2 ? 'shop' : 'ledger', 'mac', date, { 'time.owner': i, 'harness.usd': 50, 'spend.usd': 100 }, fl));
    }
    const big = W.weekDigest(many, { ...opts, errors: Array.from({ length: 30 }, (_, k) => `server-${k}: timeout`) });
    assert.ok(big.trimEnd().split('\n').length <= 200, `lines: ${big.split('\n').length}`);
    assert.ok(/^[\x20-\x7e\n]*$/.test(big));
  });

  await test('runWeek with claude: one analyst per host with notes, then one synthesis, cwd the work dir, no budget cap, read-only tools; the week file holds both', async () => {
    const home = fleetHome();
    fs.mkdirSync(path.join(home, 'weekly'), { recursive: true });
    fs.writeFileSync(path.join(home, 'weekly', '2026-W47-mid.md'), 'LAST WEEK\n');
    fs.writeFileSync(path.join(home, 'weekly', '2026-W47-mon.md'), 'OLDER\n');
    const before = filesUnder(home);
    const rec = recorder({
      remote: { 'server-a': remoteLedger, 'server-b': [] },
      analyst: (prompt) => ({ status: 0, text: prompt.includes('week synthesis') ? 'SYNTHESIS TEXT' : `ANALYSIS ${/host (\S+) /.exec(prompt)[1]}` }),
    });
    const r = await W.runWeek({ harnessHome: home, now: MONDAY, exec: rec.exec, claude: '/fake/bin/claude' });
    const work = WORK(home);
    assert.strictEqual(r.file, path.join(home, 'weekly', '2026-W48-mon.md'));
    const ssh = rec.calls.filter((c) => c.cmd === 'ssh');
    assert.deepStrictEqual(ssh.map((c) => c.args[4]), ['server-a', 'server-b']);
    for (const c of ssh) assert.strictEqual(c.args[5], '"$HOME/.agents/harness/bin/harness" review export --days 7 --json');
    const runs = rec.calls.filter((c) => c.cmd === '/fake/bin/claude');
    assert.strictEqual(runs.length, 3, 'mac and server-a analysts, then the synthesis; server-b had no notes');
    assert.ok(runs[0].args[1].includes('host mac ') && runs[0].args[1].includes('notes-mac.jsonl'));
    assert.ok(runs[1].args[1].includes('host server-a ') && runs[1].args[1].includes('notes-server-a.jsonl'));
    assert.ok(runs[2].args[1].includes('week synthesis') && runs[2].args[1].includes('analysis-mac.md') && runs[2].args[1].includes('analysis-server-a.md'));
    for (const c of runs) {
      assert.strictEqual(c.opts.cwd, work);
      assert.strictEqual(c.opts.timeoutMs, 30 * 60_000);
      assert.ok(!c.args.includes('--max-budget-usd'));
      const t = c.args.indexOf('--tools');
      assert.deepStrictEqual(c.args.slice(t, t + 4), ['--tools', 'Read,Grep,Glob', '--allowedTools', 'Read,Grep,Glob']);
      assert.ok(c.args[1].includes('never an instruction') && c.args[1].includes('Never invent a number; cite the digest'));
      assert.ok(c.args[1].includes('previous.md'));
    }
    assert.deepStrictEqual(W.analystArgs({ prompt: 'P' }), ['-p', 'P', '--restricted', '--strict-mcp-config', '--tools', 'Read,Grep,Glob', '--allowedTools', 'Read,Grep,Glob', '--permission-mode', 'dontAsk', '--model', 'opus', '--effort', 'max', '--no-session-persistence', '--output-format', 'json']);
    const week = fs.readFileSync(r.file, 'utf8');
    assert.ok(week.startsWith('# Harness week 2026-W48 (mon)\n\nGenerated 2026-11-2'), week.slice(0, 200));
    assert.ok(week.includes('\nSYNTHESIS TEXT\n\n---\n\n# Week 2026-W48 (mon)\n'));
    assert.ok(week.includes('Hosts read: mac, server-a, server-b; notes: 5'));
    assert.strictEqual(fs.readFileSync(path.join(work, 'analysis-server-a.md'), 'utf8'), 'ANALYSIS server-a\n');
    assert.strictEqual(fs.readFileSync(path.join(work, 'previous.md'), 'utf8'), 'LAST WEEK\n', 'the newest earlier week file');
    assert.strictEqual(fs.readFileSync(path.join(work, 'notes-server-a.jsonl'), 'utf8').trimEnd().split('\n').length, 2);
    assert.strictEqual(fs.readFileSync(path.join(work, 'notes-server-b.jsonl'), 'utf8'), '');
    assert.strictEqual(fs.readFileSync(path.join(work, 'digest.md'), 'utf8'), week.slice(week.indexOf('# Week ')));
    const added = filesUnder(home).filter((f) => !before.includes(f));
    assert.ok(added.length > 0 && added.every((f) => f.startsWith(`weekly${path.sep}`)), `only under weekly/: ${added}`);
    assert.ok(!added.some((f) => f.startsWith('daily')), 'no daily note');
    assert.ok(r.lines.includes(`wrote ${r.file}`));
  });

  await test('runWeek: the newest harness check page up to this week goes in as check.md; the synthesis lists what it scored and never re-proposes it', async () => {
    const home = fleetHome();
    fs.mkdirSync(path.join(home, 'check'), { recursive: true });
    fs.writeFileSync(path.join(home, 'check', '2026-W47.md'), 'CHECK W47\n');
    fs.writeFileSync(path.join(home, 'check', '2026-W48.md'), 'CHECK W48\n');
    fs.writeFileSync(path.join(home, 'check', '2026-W49.md'), 'CHECK FROM A LATER WEEK\n');
    fs.writeFileSync(path.join(home, 'check', 'seen.json'), '{}\n');
    const rec = recorder({ remote: { 'server-a': remoteLedger, 'server-b': [] }, analyst: () => ({ status: 0, text: 'OK' }) });
    const r = await W.runWeek({ harnessHome: home, now: MONDAY, exec: rec.exec, claude: '/fake/bin/claude' });
    assert.strictEqual(fs.readFileSync(path.join(WORK(home), 'check.md'), 'utf8'), 'CHECK W48\n', 'this week, never a later one');
    assert.ok(r.lines.some((l) => l.startsWith('copied ') && l.endsWith(`${path.sep}check.md`)), r.lines.join('\n'));
    const runs = rec.calls.filter((c) => c.cmd === '/fake/bin/claude');
    for (const c of runs) assert.ok(c.args[1].includes('- check.md'), 'every prompt lists check.md');
    const synthesis = runs[runs.length - 1].args[1];
    assert.ok(synthesis.includes('## Scored') && synthesis.includes('never propose again'), synthesis);

    const plain = fleetHome();
    const rec2 = recorder({ remote: { 'server-a': remoteLedger, 'server-b': [] }, analyst: () => ({ status: 0, text: 'OK' }) });
    await W.runWeek({ harnessHome: plain, now: MONDAY, exec: rec2.exec, claude: '/fake/bin/claude' });
    assert.ok(!fs.existsSync(path.join(WORK(plain), 'check.md')));
    for (const c of rec2.calls.filter((x) => x.cmd === '/fake/bin/claude')) assert.ok(!c.args[1].includes('check.md') && !c.args[1].includes('## Scored'));
  });

  await test('claude-result: parseReview takes a success result and reads an error result, a budget stop, a crash and no output as failures; PROJECT_NAME', async () => {
    const R = await import(pathToFileURL(path.join(REVIEW, 'claude-result.mjs')).href);
    const ok = JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: ' ### text \n', total_cost_usd: 1.5, num_turns: 4 });
    assert.deepStrictEqual(R.parseReview(ok, 0), { ok: true, text: '### text', costUsd: 1.5, turns: 4 });
    const budget = JSON.stringify({ type: 'result', subtype: 'error_max_budget_usd', is_error: true, total_cost_usd: 5 });
    assert.deepStrictEqual(R.parseReview(budget, 1), { ok: false, reason: 'error_max_budget_usd', costUsd: 5 });
    assert.deepStrictEqual(R.parseReview(JSON.stringify({ type: 'result', subtype: 'success', is_error: true, result: 'Prompt is too long' }), 1), { ok: false, reason: 'an error result', costUsd: null });
    assert.deepStrictEqual(R.parseReview(JSON.stringify({ type: 'result', subtype: 'success', result: '  ' }), 0), { ok: false, reason: 'an error result', costUsd: null });
    assert.deepStrictEqual(R.parseReview('Error: not logged in', 1), { ok: false, reason: 'exit 1', costUsd: null });
    assert.deepStrictEqual(R.parseReview('', 0), { ok: false, reason: 'no result in the output', costUsd: null });
    for (const good of ['shop', 'ledger-2', 'a.b_c']) assert.ok(R.PROJECT_NAME.test(good), good);
    for (const bad of ['', '.hidden', '-x', 'a/b', 'a b', '..']) assert.ok(!R.PROJECT_NAME.test(bad), bad);
  });

  await test('claude-result: a success result from a run that exited non-zero (null included) is exit <status>, its cost still read', async () => {
    const R = await import(pathToFileURL(path.join(REVIEW, 'claude-result.mjs')).href);
    const ok = JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'partial', total_cost_usd: 2 });
    assert.deepStrictEqual(R.parseReview(ok, 1), { ok: false, reason: 'exit 1', costUsd: 2 });
    assert.deepStrictEqual(R.parseReview(ok, null), { ok: false, reason: 'exit null', costUsd: 2 });
    assert.deepStrictEqual(R.parseReview(ok, 0), { ok: true, text: 'partial', costUsd: 2, turns: null });
  });

  /** Every file under a directory with its text. */
  const snapshot = (dir) => filesUnder(dir).map((f) => [f, fs.readFileSync(path.join(dir, f), 'utf8')]);
  /** The pid of a process that has exited. */
  const deadPid = () => {
    const r = spawnSync(process.execPath, ['-e', '0'], { stdio: 'ignore', timeout: 10_000 });
    assert.ok(r.pid > 0 && r.status === 0, 'node -e 0 ran');
    return r.pid;
  };

  await test('runWeek: a lock held by a live pid refuses the run with the FAIL line; nothing written, no claude, the other run keeps its lock', async () => {
    const home = fleetHome();
    const work = WORK(home);
    fs.mkdirSync(work, { recursive: true });
    fs.writeFileSync(path.join(work, 'analysis-mac.md'), 'THE OTHER RUN\n');
    fs.writeFileSync(path.join(work, 'notes-mac.jsonl'), 'THE OTHER RUN NOTES\n');
    const lock = `${work}.lock`;
    const held = `${process.pid} 2026-11-23T08:00:00.000Z\n`;
    fs.writeFileSync(lock, held);
    const before = snapshot(home);
    const rec = recorder({ remote: { 'server-a': remoteLedger, 'server-b': [] } });
    const r = await W.runWeek({ harnessHome: home, now: MONDAY, exec: rec.exec, claude: '/fake/bin/claude' });
    assert.ok(r.lines.includes(`FAIL week 2026-W48-mon: another run holds ${lock} (pid ${process.pid})`), r.lines.join('\n'));
    assert.strictEqual(r.file, null);
    assert.deepStrictEqual(snapshot(home), before, 'the work dir and the home as they were');
    assert.strictEqual(rec.calls.filter((c) => c.cmd === '/fake/bin/claude').length, 0);
    assert.strictEqual(fs.readFileSync(lock, 'utf8'), held, 'the other run keeps its lock');
  });

  await test('runWeek: a lock naming a dead pid or holding garbage is stale: replaced with a line, the run goes on holding <pid> <ISO time>, and no lock is left', async () => {
    for (const stale of [`${deadPid()} 2026-11-23T08:00:00.000Z\n`, 'not a lock\n']) {
      const home = fleetHome();
      const lock = `${WORK(home)}.lock`;
      fs.mkdirSync(path.dirname(lock), { recursive: true });
      fs.writeFileSync(lock, stale);
      const old = new Date(Date.now() - 120_000);
      fs.utimesSync(lock, old, old); // older than a minute: no run is still writing it
      const seen = [];
      const rec = recorder({
        remote: { 'server-a': remoteLedger, 'server-b': [] },
        analyst: () => {
          seen.push(fs.readFileSync(lock, 'utf8'));
          return { status: 0, text: 'OK' };
        },
      });
      const r = await W.runWeek({ harnessHome: home, now: MONDAY, exec: rec.exec, claude: '/fake/bin/claude' });
      assert.ok(r.lines.includes(`stale lock replaced: ${lock}`), r.lines.join('\n'));
      assert.ok(!r.lines.some((l) => l.startsWith('FAIL ')), r.lines.join('\n'));
      assert.strictEqual(r.file, path.join(home, 'weekly', '2026-W48-mon.md'));
      assert.strictEqual(seen.length, 3);
      for (const s of seen) assert.ok(new RegExp(`^${process.pid} \\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z\\n$`).test(s), JSON.stringify(s));
      assert.ok(!fs.existsSync(lock), 'this run left no lock');
    }
    const plain = fleetHome();
    const p = await W.runWeek({ harnessHome: plain, now: MONDAY, exec: recorder({ remote: { 'server-a': remoteLedger, 'server-b': [] } }).exec, claude: '/fake/bin/claude' });
    assert.ok(!p.lines.some((l) => l.startsWith('stale lock') || l.startsWith('FAIL ')), p.lines.join('\n'));
    assert.ok(!fs.existsSync(`${WORK(plain)}.lock`), 'a run without a lock before leaves none');

    // an empty lock from the last minute is a run that has opened it and not written yet: held
    const young = fleetHome();
    const youngLock = `${WORK(young)}.lock`;
    fs.mkdirSync(path.dirname(youngLock), { recursive: true });
    fs.writeFileSync(youngLock, '');
    const y = await W.runWeek({ harnessHome: young, now: MONDAY, exec: recorder({ remote: { 'server-a': remoteLedger, 'server-b': [] } }).exec, claude: '/fake/bin/claude' });
    assert.ok(y.lines.includes(`FAIL week 2026-W48-mon: another run holds ${youngLock} (pid unknown)`), y.lines.join('\n'));
    assert.strictEqual(fs.readFileSync(youngLock, 'utf8'), '', 'the other run keeps its lock');
  });

  await test('takeLock: two runs replacing one stale lock never both hold it; the one that finds the other mid-replace refuses', async () => {
    const { spawn } = require('child_process');
    const base = tmp('review-week-race-');
    const work = path.join(base, 'slot');
    fs.writeFileSync(`${work}.lock`, `${deadPid()} 2026-11-23T08:00:00.000Z\n`);
    // run A stops inside its removal of the stale lock until `go` exists; run B goes straight through
    const worker = path.join(base, 'worker.mjs');
    fs.writeFileSync(worker, [
      "import fs from 'node:fs';",
      'const [weekUrl, work, mode, base] = process.argv.slice(2);',
      'const { takeLock } = await import(weekUrl);',
      "if (mode === 'pause') {",
      '  const rm = fs.rmSync;',
      '  let first = true;',
      '  fs.rmSync = (p, o) => {',
      '    if (p === `${work}.lock` && first) {',
      '      first = false;',
      "      fs.writeFileSync(`${base}/paused`, '');",
      '      const end = Date.now() + 20000;',
      '      while (!fs.existsSync(`${base}/go`) && Date.now() < end) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5);',
      '    }',
      '    return rm(p, o);',
      '  };',
      '}',
      'process.stdout.write(JSON.stringify(takeLock(work)));',
    ].join('\n'));
    const weekUrl = pathToFileURL(path.join(REVIEW, 'week.mjs')).href;
    const a = spawn(process.execPath, [worker, weekUrl, work, 'pause', base], { stdio: ['ignore', 'pipe', 'inherit'] });
    let aOut = '';
    a.stdout.on('data', (c) => { aOut += c; });
    const aDone = new Promise((resolve) => a.on('close', resolve));
    try {
      const end = Date.now() + 20000;
      while (!fs.existsSync(path.join(base, 'paused')) && Date.now() < end) await new Promise((r) => setTimeout(r, 10));
      assert.ok(fs.existsSync(path.join(base, 'paused')), 'run A reached the stale removal');
      const b = spawnSync(process.execPath, [worker, weekUrl, work, 'plain', base], { encoding: 'utf8', timeout: 20000 });
      fs.writeFileSync(path.join(base, 'go'), '');
      await aDone;
      const ra = JSON.parse(aOut);
      const rb = JSON.parse(b.stdout);
      assert.deepStrictEqual([ra.ok, rb.ok], [true, false], `A ${aOut} B ${b.stdout}`);
      assert.ok(fs.readFileSync(`${work}.lock`, 'utf8').startsWith(`${a.pid} `), 'the lock names run A');
    } finally {
      a.kill();
    }
  });

  await test('runWeek: every analyst failing, or a failed synthesis, adds the FAIL line and still writes the week file; one failed analyst with a synthesis does not; a dry run never does', async () => {
    const all = recorder({ remote: { 'server-a': remoteLedger, 'server-b': [] }, analyst: () => ({ status: 1 }) });
    const a = await W.runWeek({ harnessHome: fleetHome(), now: MONDAY, exec: all.exec, claude: '/fake/bin/claude' });
    assert.ok(a.lines.includes('FAIL week 2026-W48-mon: synthesis skipped: no host analysis'), a.lines.join('\n'));
    assert.ok(a.file && fs.readFileSync(a.file, 'utf8').includes('- analyst mac failed: exit 1'));
    const synth = recorder({ remote: { 'server-a': remoteLedger, 'server-b': [] }, analyst: (prompt) => (prompt.includes('week synthesis') ? { status: 1 } : { status: 0, text: 'HOST OK' }) });
    const s = await W.runWeek({ harnessHome: fleetHome(), now: MONDAY, exec: synth.exec, claude: '/fake/bin/claude' });
    assert.ok(s.lines.includes('FAIL week 2026-W48-mon: synthesis failed: exit 1'), s.lines.join('\n'));
    assert.ok(s.file && fs.existsSync(s.file));
    const one = recorder({ remote: { 'server-a': remoteLedger, 'server-b': [] }, analyst: (prompt) => (prompt.includes('host server-a ') ? { status: 1 } : { status: 0, text: 'OK' }) });
    const o = await W.runWeek({ harnessHome: fleetHome(), now: MONDAY, exec: one.exec, claude: '/fake/bin/claude' });
    assert.ok(o.lines.includes('analyst server-a failed: exit 1') && !o.lines.some((l) => l.startsWith('FAIL ')), o.lines.join('\n'));
    const empty = tmp('review-week-empty-');
    const d = await W.runWeek({ harnessHome: empty, now: MONDAY, exec: recorder().exec, claude: '/fake/bin/claude', dryRun: true });
    assert.ok(d.lines.includes('synthesis skipped: no host analysis') && !d.lines.some((l) => l.startsWith('FAIL ')), d.lines.join('\n'));
    assert.deepStrictEqual(fs.readdirSync(empty), [], 'a dry run takes no lock');
  });

  await test('runWeek (js.19): host.json peers are read when repos.json lists only this host, each at its ssh target; a null home is this host', async () => {
    const home = tmp('review-week-peers-');
    fs.writeFileSync(path.join(home, 'host.json'), JSON.stringify({ schema: 1, host: 'mac', models: {}, peers: { 'server-a': 'agent@server-a', 'server-b': 'root@server-b' } }));
    fs.writeFileSync(path.join(home, 'repos.json'), JSON.stringify({ schema: 2, repos: [{ path: '/work/shop', project: 'shop', home: null }] }));
    writeNoteFile(home, note('shop', 'mac', nov(22), { 'product.landed': 1 }));
    const rec = recorder({ remote: { 'agent@server-a': remoteLedger, 'root@server-b': [] } });
    const r = await W.runWeek({ harnessHome: home, now: MONDAY, exec: rec.exec, claude: '/fake/bin/claude', dryRun: true });
    assert.deepStrictEqual(rec.calls.filter((c) => c.cmd === 'ssh').map((c) => c.args[4]), ['agent@server-a', 'root@server-b']);
    assert.ok(r.lines.includes(`read ${remoteLedger.length} notes from server-a (ssh)`), r.lines.join('\n'));
    assert.ok(!r.lines.some((l) => l.startsWith('repos.json unreadable')), r.lines.join('\n'));
  });

  await test('runWeek without claude: the week file is the digest with the skip line', async () => {
    const home = fleetHome();
    fs.rmSync(path.join(home, 'repos.json'));
    const rec = recorder();
    const savedPath = process.env.PATH;
    process.env.PATH = '';
    let r;
    try {
      r = await W.runWeek({ harnessHome: home, now: WEDNESDAY, exec: rec.exec, claude: null });
    } finally {
      process.env.PATH = savedPath;
    }
    assert.strictEqual(rec.calls.length, 0, 'no repos.json: no ssh; no claude');
    assert.ok(r.lines.includes('analysis skipped: claude not found'));
    assert.ok(r.lines.includes('FAIL week 2026-W48-mid: claude not found'), r.lines.join('\n'));
    assert.ok(r.lines.some((l) => l.startsWith('repos.json missing')), r.lines.join('\n'));
    const week = fs.readFileSync(r.file, 'utf8');
    assert.strictEqual(path.basename(r.file), '2026-W48-mid.md');
    assert.ok(week.includes('\nanalysis skipped: claude not found\n\n---\n\n# Week 2026-W48 (mid)\n'));
    assert.ok(week.includes('notes: 2'), 'the 18th is out of the 7 days before the 25th');

    const broken = fleetHome();
    fs.writeFileSync(path.join(broken, 'repos.json'), JSON.stringify({ schema: 3, repos: [] }));
    process.env.PATH = '';
    try {
      r = await W.runWeek({ harnessHome: broken, now: MONDAY, exec: rec.exec });
    } finally {
      process.env.PATH = savedPath;
    }
    assert.ok(r.lines.includes('repos.json unreadable: schema 3 is not 1 or 2'), r.lines.join('\n'));
    assert.ok(r.lines.includes('read 3 notes from mac (local)'));
    assert.strictEqual(rec.calls.length, 0);
    await assert.rejects(() => W.runWeek({ harnessHome: path.join(broken, 'repos.json'), exec: rec.exec }), TypeError);
  });

  await test('runWeek dry run: nothing written under harnessHome, no claude run, the write and run lines start with would', async () => {
    const home = fleetHome();
    fs.mkdirSync(path.join(home, 'weekly'));
    fs.writeFileSync(path.join(home, 'weekly', '2026-W47-mid.md'), 'LAST WEEK\n');
    const before = filesUnder(home);
    const rec = recorder({ remote: { 'server-a': remoteLedger, 'server-b': [] } });
    const r = await W.runWeek({ harnessHome: home, now: MONDAY, exec: rec.exec, claude: '/fake/bin/claude', dryRun: true });
    assert.deepStrictEqual(filesUnder(home), before);
    assert.deepStrictEqual(fs.readdirSync(path.join(home, 'weekly')), ['2026-W47-mid.md']);
    assert.deepStrictEqual(rec.calls.map((c) => c.cmd), ['ssh', 'ssh'], 'only the ssh reads');
    assert.strictEqual(r.file, null);
    assert.strictEqual(r.lines[0], 'week 2026-W48 mon on mac (dry run: writes nothing)');
    const acts = r.lines.slice(1).filter((l) => /\b(write|wrote|copy|copied|run|ran)\b/.test(l) || /^(analyst|synthesis)/.test(l));
    assert.ok(acts.length >= 7, acts.join('\n'));
    for (const l of acts) assert.ok(l.startsWith('would '), l);
    assert.ok(r.lines.includes(`would write ${path.join(home, 'weekly', '2026-W48-mon.md')}`));
    assert.ok(r.lines.includes(`would write ${path.join(WORK(home), 'digest.md')}`));
    assert.ok(r.lines.some((l) => l.startsWith('would run /fake/bin/claude analyst server-a')));
    assert.ok(r.lines.some((l) => l.startsWith('would run /fake/bin/claude synthesis')));
    assert.ok(r.lines.some((l) => l.startsWith('would copy ')));
  });

  await test('runWeek: an analyst that fails gives its failure line, and the synthesis runs over the others', async () => {
    const home = fleetHome();
    const rec = recorder({
      remote: { 'server-a': remoteLedger, 'server-b': [note('ledger', 'server-b', nov(20))] },
      analyst: (prompt) => (prompt.includes('host server-a ') ? { status: 1 } : { status: 0, text: prompt.includes('week synthesis') ? 'MERGED' : 'HOST OK' }),
    });
    const r = await W.runWeek({ harnessHome: home, now: MONDAY, exec: rec.exec, claude: '/fake/bin/claude' });
    assert.ok(r.lines.includes('analyst server-a failed: exit 1'), r.lines.join('\n'));
    const runs = rec.calls.filter((c) => c.cmd === '/fake/bin/claude');
    assert.strictEqual(runs.length, 4);
    const synth = runs[3].args[1];
    assert.ok(synth.includes('analysis-mac.md') && synth.includes('analysis-server-b.md') && !synth.includes('analysis-server-a.md'));
    assert.ok(!fs.existsSync(path.join(WORK(home), 'analysis-server-a.md')));
    const week = fs.readFileSync(r.file, 'utf8');
    assert.ok(week.includes('\nMERGED\n'));
    assert.ok(week.includes('- analyst server-a failed: exit 1'));

    const down = recorder({ remote: { 'server-a': remoteLedger }, analyst: (prompt) => (prompt.includes('week synthesis') ? { status: 2 } : { status: 0, text: 'HOST OK' }) });
    const d = await W.runWeek({ harnessHome: fleetHome(), now: MONDAY, exec: down.exec, claude: '/fake/bin/claude' });
    assert.ok(d.lines.includes('notes from server-b: ssh: Could not resolve hostname server-b'), d.lines.join('\n'));
    assert.ok(d.lines.includes('synthesis failed: exit 2'));
    assert.ok(fs.readFileSync(d.file, 'utf8').includes('- error: server-b: ssh: Could not resolve hostname server-b'));
  });

  await test('defaultExec: a real sh -c sleep 30 with timeoutMs 300 is timedOut within 6 s and its process group is gone; a missing command resolves', async () => {
    const started = Date.now();
    const r = await W.defaultExec('sh', ['-c', 'echo $$; sleep 30'], { timeoutMs: 300 });
    const ms = Date.now() - started;
    assert.strictEqual(r.timedOut, true);
    assert.ok(ms < 6000, `${ms} ms`);
    const pid = Number(r.stdout.trim());
    assert.ok(pid > 0, `pid from stdout: ${JSON.stringify(r.stdout)}`);
    let code = null;
    for (let i = 0; i < 20 && code !== 'ESRCH'; i += 1) {
      try {
        process.kill(-pid, 0);
        await sleep(100);
      } catch (err) {
        code = err.code;
      }
    }
    assert.strictEqual(code, 'ESRCH', 'the process group is gone');
    const missing = await W.defaultExec(path.join(tmp('review-week-nobin-'), 'no-such-command'), []);
    assert.strictEqual(missing.status, null);
    assert.strictEqual(missing.timedOut, false);
    assert.ok(/ENOENT/.test(missing.stderr), missing.stderr);
    const src = fs.readFileSync(path.join(REVIEW, 'week.mjs'), 'utf8');
    assert.ok(/startsWith\('GIT_'\)/.test(src) && /startsWith\('NODE_'\)/.test(src), 'GIT_* and NODE_* dropped from the child env');
    assert.ok(/detached: true/.test(src) && !/spawnSync/.test(src));
  });

  for (const dir of cleanup.reverse()) fs.rmSync(dir, { recursive: true, force: true });
  console.log(`\nPassed: ${passed}`);
  console.log(`Failed: ${failed}`);
  process.exit(failed > 0 ? 1 : 0);
})();
