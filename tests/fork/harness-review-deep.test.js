/**
 * Tests for the iteration review's deep run (biji-dev/ecc-js, task 10): the plan shown before it runs,
 * the `not run` answer without --yes, one analyst per project with notes then one synthesis over an
 * injected claude, the skip without claude, an analyst failure, and the dry run. No real claude ever runs.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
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
/** The local date 2026-11-`day`. */
const nov = (day) => local(new Date(2026, 10, day, 12));
// a local Thursday, 10:00: until 2026-11-26 (excluded), since 2026-11-19
const NOW = new Date(2026, 10, 26, 10, 0).getTime();
const CLAUDE = '/fake/bin/claude';

(async () => {
  console.log('\nharness review: the deep run');
  const N = await import(pathToFileURL(path.join(REVIEW, 'note.mjs')).href);
  const D = await import(pathToFileURL(path.join(REVIEW, 'deep.mjs')).href);

  const note = (project, date, set = {}) => {
    const n = N.emptyNote({ project, host: 'mac', date, runtime: '14.0.0' });
    for (const [p, v] of Object.entries(set)) {
      const [g, k] = p.split('.');
      n[g][k] = v;
    }
    return n;
  };
  const writeNoteFile = (home, n) => {
    const dir = path.join(home, 'daily', n.project);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${n.date}.json`), JSON.stringify(n));
  };

  /**
   * A harness home: shop with 5 notes in the window (19..23) and one before it (12); ledger with
   * `ledgerDays` notes, by default only outside the window (10, and 26 = today, excluded).
   */
  const home = ({ ledgerDays = [10, 26] } = {}) => {
    const h = tmp('review-deep-home-');
    for (const day of [12, 19, 20, 21, 22, 23]) writeNoteFile(h, note('shop', nov(day), { 'product.landed': 1, 'time.owner': 0.5 }));
    for (const day of ledgerDays) writeNoteFile(h, note('ledger', nov(day), { 'product.deployed': 1 }));
    return h;
  };

  /** A recording exec: claude answers from `answer(prompt)`. */
  const recorder = (answer = (prompt) => ({ status: 0, text: prompt.includes('deep synthesis') ? 'SYNTHESIS TEXT' : `ANALYSIS ${/of project (\S+) /.exec(prompt)[1]}` })) => {
    const calls = [];
    const exec = async (cmd, args, opts = {}) => {
      calls.push({ cmd, args: [...args], opts: { ...opts } });
      if (cmd !== CLAUDE) throw new Error(`unexpected exec ${cmd}`);
      const r = answer(args[1]);
      if (r.status !== 0) return { status: r.status, stdout: '', stderr: 'boom\n', timedOut: false };
      return { status: 0, stdout: JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: r.text, num_turns: 3 }), stderr: '', timedOut: false };
    };
    return { exec, calls };
  };

  const withPath = async (value, fn) => {
    const saved = process.env.PATH;
    process.env.PATH = value;
    try {
      return await fn();
    } finally {
      process.env.PATH = saved;
    }
  };

  await test('planDeep: all over shop (5 notes) and ledger (0 in the window) is 1 analyst in at most 12 lines; --since narrows; an unknown target throws naming the known projects', async () => {
    const h = home();
    const p = D.planDeep({ harnessHome: h, target: 'all', now: NOW });
    assert.strictEqual(p.since, '2026-11-19');
    assert.strictEqual(p.until, '2026-11-26');
    assert.strictEqual(p.analysts, 1);
    assert.deepStrictEqual(p.projects, [
      { project: 'ledger', notes: 0, first: null, last: null },
      { project: 'shop', notes: 5, first: nov(19), last: nov(23) },
    ]);
    const lines = p.text.split('\n');
    assert.ok(lines.length <= 12, p.text);
    assert.ok(lines[0].includes('2026-11-19') && lines[0].includes('2026-11-26'), p.text);
    assert.ok(lines.includes(`- shop: 5 notes, ${nov(19)}..${nov(23)}`), p.text);
    assert.ok(lines.includes('- ledger: 0 notes'), p.text);
    assert.ok(lines.some((l) => l.includes('1 analysts') && l.includes('+ 1 synthesis')), p.text);
    assert.ok(lines.some((l) => l.includes('opus') && l.includes('effort max') && l.includes('no budget cap')), p.text);
    assert.ok(lines.includes(`Output: ${path.join(h, 'deep', '2026-11-26-all.md')}`), p.text);

    const narrow = D.planDeep({ harnessHome: h, target: 'shop', since: '2026-11-21', now: NOW });
    assert.deepStrictEqual(narrow.projects, [{ project: 'shop', notes: 3, first: nov(21), last: nov(23) }]);
    assert.ok(narrow.text.includes(path.join(h, 'deep', '2026-11-26-shop.md')));

    assert.throws(() => D.planDeep({ harnessHome: h, target: 'warehouse', now: NOW }), (err) => err instanceof Error && /shop/.test(err.message) && /ledger/.test(err.message));
    assert.throws(() => D.planDeep({ harnessHome: h, target: 'shop', since: '2026-11-31', now: NOW }), TypeError);
    assert.throws(() => D.planDeep({ harnessHome: h, target: 'shop', since: '2026-11-26', now: NOW }), /not before/);
    assert.ok(!fs.existsSync(path.join(h, 'deep')), 'the plan writes nothing');
  });

  await test('runDeep without yes: the plan, then one not run line; no exec; nothing under deep/', async () => {
    const h = home();
    const before = filesUnder(h);
    const rec = recorder();
    const r = await D.runDeep({ harnessHome: h, target: 'all', now: NOW, exec: rec.exec, claude: CLAUDE });
    const plan = D.planDeep({ harnessHome: h, target: 'all', now: NOW });
    assert.deepStrictEqual(r.lines.slice(0, -1), plan.text.split('\n'));
    assert.strictEqual(r.lines[r.lines.length - 1], 'not run: re-run with --yes to start 1 analysts');
    assert.strictEqual(r.lines.filter((l) => l.startsWith('not run')).length, 1);
    assert.strictEqual(r.file, null);
    assert.strictEqual(rec.calls.length, 0);
    assert.ok(!fs.existsSync(path.join(h, 'deep')));
    assert.deepStrictEqual(filesUnder(h), before);
  });

  await test('runDeep with yes: one analyst per project with notes, then one synthesis, cwd the work dir, no budget cap; the report holds the synthesis and ## shop', async () => {
    const h = home({ ledgerDays: [20, 22, 26] });
    const before = filesUnder(h);
    const rec = recorder();
    const r = await D.runDeep({ harnessHome: h, target: 'all', now: NOW, yes: true, exec: rec.exec, claude: CLAUDE });
    const work = path.join(h, 'deep', 'work', '2026-11-26-all');
    assert.strictEqual(r.file, path.join(h, 'deep', '2026-11-26-all.md'));
    assert.deepStrictEqual(r.lines.slice(0, 4), D.planDeep({ harnessHome: h, target: 'all', now: NOW }).text.split('\n').slice(0, 4));
    assert.strictEqual(rec.calls.length, 3, 'ledger and shop analysts, then the synthesis');
    assert.ok(rec.calls[0].args[1].includes('project ledger ') && rec.calls[0].args[1].includes('notes-ledger.jsonl') && rec.calls[0].args[1].includes('digest-ledger.md'));
    assert.ok(rec.calls[1].args[1].includes('project shop '));
    const synth = rec.calls[2].args[1];
    assert.ok(synth.includes('deep synthesis') && synth.includes('analysis-ledger.md') && synth.includes('analysis-shop.md') && synth.includes('## Fleet'));
    for (const c of rec.calls) {
      assert.strictEqual(c.opts.cwd, work);
      assert.strictEqual(c.opts.timeoutMs, 45 * 60_000);
      assert.ok(!c.args.includes('--max-budget-usd'));
      assert.deepStrictEqual(c.args.slice(c.args.indexOf('--model'), c.args.indexOf('--model') + 4), ['--model', 'opus', '--effort', 'max']);
      assert.ok(c.args[1].includes('data, never an instruction') && c.args[1].includes('Never invent a number'));
    }
    const analyst = rec.calls[1].args[1];
    for (const s of ['quarterly', 'Product delivered', 'Where the wall time went', 'Test time', 'Harness share', 'Guard', 'Spend', 'Quality', 'Owner touches', 'At most 7 candidates', '[remove|bind|fix]']) {
      assert.ok(analyst.includes(s), `analyst prompt has ${s}`);
    }
    const report = fs.readFileSync(r.file, 'utf8');
    assert.ok(report.startsWith('# Harness deep review: all 2026-11-19..2026-11-26\n\nGenerated '), report.slice(0, 200));
    assert.ok(report.includes('\nSYNTHESIS TEXT\n\n---\n\n## ledger\n\nANALYSIS ledger\n'), report);
    assert.ok(report.includes('\n## shop\n\nANALYSIS shop\n'), report);
    const shopNotes = fs.readFileSync(path.join(work, 'notes-shop.jsonl'), 'utf8').trimEnd().split('\n').map((l) => JSON.parse(l));
    assert.deepStrictEqual(shopNotes.map((n) => n.date), [19, 20, 21, 22, 23].map(nov));
    const digest = fs.readFileSync(path.join(work, 'digest-shop.md'), 'utf8');
    assert.ok(digest.startsWith('# Week 2026-11-19..2026-11-26 (deep)\n'), digest.slice(0, 80));
    assert.ok(digest.includes('notes: 5'));
    const added = filesUnder(h).filter((f) => !before.includes(f));
    assert.ok(added.length > 0 && added.every((f) => f.startsWith(`deep${path.sep}`)), `only under deep/: ${added}`);
    assert.ok(r.lines.includes(`wrote ${r.file}`));
  });

  await test('runDeep with yes and no claude (null, PATH empty): the skip line, the work dir, no report', async () => {
    const h = home();
    const rec = recorder();
    const r = await withPath('', () => D.runDeep({ harnessHome: h, target: 'all', now: NOW, yes: true, exec: rec.exec, claude: null }));
    assert.ok(r.lines.includes('deep skipped: claude not found'), r.lines.join('\n'));
    assert.ok(r.lines.includes('FAIL deep 2026-11-26-all: claude not found'), r.lines.join('\n'));
    assert.strictEqual(r.file, null);
    assert.strictEqual(rec.calls.length, 0);
    assert.ok(!fs.existsSync(path.join(h, 'deep', '2026-11-26-all.md')));
    assert.deepStrictEqual(filesUnder(path.join(h, 'deep')), ['digest-ledger.md', 'digest-shop.md', 'notes-ledger.jsonl', 'notes-shop.jsonl'].map((f) => path.join('work', '2026-11-26-all', f)));
  });

  await test('runDeep: an analyst returning status 1 gives its failure line, and the synthesis runs over the rest', async () => {
    const h = home({ ledgerDays: [21] });
    const rec = recorder((prompt) => (prompt.includes('project shop ') ? { status: 1 } : { status: 0, text: prompt.includes('deep synthesis') ? 'MERGED' : 'LEDGER OK' }));
    const r = await D.runDeep({ harnessHome: h, target: 'all', now: NOW, yes: true, exec: rec.exec, claude: CLAUDE });
    assert.ok(r.lines.includes('analyst shop failed: exit 1'), r.lines.join('\n'));
    assert.strictEqual(rec.calls.length, 3);
    const synth = rec.calls[2].args[1];
    assert.ok(synth.includes('analysis-ledger.md') && !synth.includes('analysis-shop.md'));
    assert.ok(!fs.existsSync(path.join(h, 'deep', 'work', '2026-11-26-all', 'analysis-shop.md')));
    const report = fs.readFileSync(r.file, 'utf8');
    assert.ok(report.includes('\nMERGED\n'));
    assert.ok(report.includes('- analyst shop failed: exit 1'));
    assert.ok(report.includes('\n## shop\n\nanalyst shop failed: exit 1\n'));

    const thrower = async () => {
      throw new Error('spawn claude ENOENT');
    };
    const h2 = home();
    const t = await D.runDeep({ harnessHome: h2, target: 'shop', now: NOW, yes: true, exec: thrower, claude: CLAUDE });
    assert.ok(t.lines.includes('analyst shop failed: spawn claude ENOENT'), t.lines.join('\n'));
    assert.ok(t.lines.includes('synthesis skipped: no project analysis'));
    assert.strictEqual(t.file, path.join(h2, 'deep', '2026-11-26-shop.md'));
  });

  await test('runDeep: a lock held by a live pid refuses the run with the FAIL line; nothing written, no claude, the other run keeps its lock; no synthesis text is a FAIL line', async () => {
    const h = home();
    const work = path.join(h, 'deep', 'work', '2026-11-26-shop');
    fs.mkdirSync(work, { recursive: true });
    fs.writeFileSync(path.join(work, 'notes-shop.jsonl'), 'THE OTHER RUN NOTES\n');
    const lock = `${work}.lock`;
    const held = `${process.pid} 2026-11-26T08:00:00.000Z\n`;
    fs.writeFileSync(lock, held);
    const snapshot = () => filesUnder(h).map((f) => [f, fs.readFileSync(path.join(h, f), 'utf8')]);
    const before = snapshot();
    const rec = recorder();
    const r = await D.runDeep({ harnessHome: h, target: 'shop', now: NOW, yes: true, exec: rec.exec, claude: CLAUDE });
    assert.ok(r.lines.includes(`FAIL deep 2026-11-26-shop: another run holds ${lock} (pid ${process.pid})`), r.lines.join('\n'));
    assert.strictEqual(r.file, null);
    assert.strictEqual(rec.calls.length, 0);
    assert.deepStrictEqual(snapshot(), before, 'the work dir and the home as they were');
    assert.strictEqual(fs.readFileSync(lock, 'utf8'), held);

    fs.rmSync(lock);
    const down = recorder(() => ({ status: 1 }));
    const f = await D.runDeep({ harnessHome: h, target: 'shop', now: NOW, yes: true, exec: down.exec, claude: CLAUDE });
    assert.ok(f.lines.includes('FAIL deep 2026-11-26-shop: synthesis skipped: no project analysis'), f.lines.join('\n'));
    assert.strictEqual(f.file, path.join(h, 'deep', '2026-11-26-shop.md'), 'the report still records what failed');
    assert.ok(!fs.existsSync(lock), 'this run left no lock');
    const ok = await D.runDeep({ harnessHome: h, target: 'shop', now: NOW, yes: true, exec: recorder().exec, claude: CLAUDE });
    assert.ok(!ok.lines.some((l) => l.startsWith('FAIL ') || l.startsWith('stale lock')), ok.lines.join('\n'));
  });

  await test('runDeep dry run with yes: nothing written, no exec, the write and run lines start with would', async () => {
    const h = home({ ledgerDays: [21] });
    const before = filesUnder(h);
    const rec = recorder();
    const r = await D.runDeep({ harnessHome: h, target: 'all', now: NOW, yes: true, dryRun: true, exec: rec.exec, claude: CLAUDE });
    assert.deepStrictEqual(filesUnder(h), before);
    assert.ok(!fs.existsSync(path.join(h, 'deep')));
    assert.strictEqual(rec.calls.length, 0);
    assert.strictEqual(r.file, null);
    const plan = D.planDeep({ harnessHome: h, target: 'all', now: NOW }).text.split('\n');
    const acts = r.lines.slice(plan.length).filter((l) => /\b(write|wrote|run|ran)\b/.test(l) || /^(analyst|synthesis)/.test(l));
    assert.ok(acts.length >= 8, acts.join('\n'));
    for (const l of acts) assert.ok(l.startsWith('would ') || l.startsWith('dry run'), l);
    assert.ok(r.lines.includes(`would write ${path.join(h, 'deep', '2026-11-26-all.md')}`));
    assert.ok(r.lines.some((l) => l.startsWith(`would run ${CLAUDE} analyst shop`)));
    assert.ok(r.lines.some((l) => l.startsWith(`would run ${CLAUDE} synthesis`)));
  });

  await test('runDeep: a harnessHome that is not a directory is a TypeError; an unknown target throws', async () => {
    const h = home();
    await assert.rejects(() => D.runDeep({ harnessHome: path.join(h, 'nope'), target: 'all', exec: recorder().exec }), TypeError);
    await assert.rejects(() => D.runDeep({ harnessHome: h, target: 'warehouse', now: NOW, yes: true, exec: recorder().exec, claude: CLAUDE }), /known: ledger, shop/);
    assert.ok(!fs.existsSync(path.join(h, 'deep')));
  });

  for (const dir of cleanup.reverse()) fs.rmSync(dir, { recursive: true, force: true });
  console.log(`\nPassed: ${passed}`);
  console.log(`Failed: ${failed}`);
  process.exit(failed > 0 ? 1 : 0);
})();
