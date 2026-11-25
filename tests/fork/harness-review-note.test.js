/**
 * Tests for the iteration review's daily note (biji-dev/ecc-js, contract C5) and its judging: the empty
 * note and its shape check, the fitter under 2 KB, the markdown under 40 lines, the atomic writer and
 * the reader of past notes, then the baseline, fleet and alarm flags, the cause library and judge.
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
let skipped = 0;

async function test(name, fn, { skip = false } = {}) {
  if (skip) {
    console.log(`  - ${name} (skipped: ${skip})`);
    skipped += 1;
    return;
  }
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

const DATE = '2026-11-20';
const dayOf = (n) => {
  const d = new Date(Date.UTC(2026, 10, 1 + n));
  return d.toISOString().slice(0, 10);
};

(async () => {
  console.log('\nharness review: daily note and judge');
  const N = await import(pathToFileURL(path.join(REVIEW, 'note.mjs')).href);
  const J = await import(pathToFileURL(path.join(REVIEW, 'judge.mjs')).href);
  const base = (over = {}) => N.emptyNote({ project: 'shop', host: 'dev-mac', date: DATE, runtime: '14.0.0', ...over });
  /** A note with `set` applied: { 'time.silent': 2 } sets note.time.silent. */
  const noteWith = (set = {}, over = {}) => {
    const n = base(over);
    for (const [p, v] of Object.entries(set)) {
      const [g, k] = p.split('.');
      n[g][k] = v;
    }
    return n;
  };

  const flag = (i, evidenceLines = 0) => ({
    measure: `time.m${String(i).padStart(2, '0')}`,
    value: i,
    band: [0.2, 1.4],
    kind: 'baseline',
    cause: 'unexplained',
    normal: false,
    evidence: Array.from({ length: evidenceLines }, (_, j) => `scripts/lib/file-${i}-${j}.mjs:${j + 1} ${'x'.repeat(140)}`),
    measured: true,
  });
  const bigNote = () => {
    const n = base();
    n.flags = Array.from({ length: 30 }, (_, i) => flag(i, 5));
    n.tests.budgetBreach = Array.from({ length: 10 }, (_, i) => `tests/fork/suite-${i}.test.js took ${60 + i} s, budget 30 s`);
    n.product.inFlight = Array.from({ length: 12 }, (_, i) => ({ id: `P1-${String(i).padStart(2, '0')}`, ageH: round1(i * 3.3) }));
    n.spend.meters = { codex5h: 41, codexWeek: 77, claude5h: 12, claudeWeek: 55, zcode: 3 };
    n.quality.p0p1ByStep = { s1: 1, s2: 5, s3: 2, s4: 0, s5: 3, s6: 4 };
    return n;
  };
  function round1(v) {
    return Math.round(v * 10) / 10;
  }

  // ---- 1. shape
  await test('emptyNote has every C5 key with the right types and passes its shape check', () => {
    const n = base();
    assert.deepStrictEqual(Object.keys(n), ['schema', 'project', 'host', 'date', 'runtime', 'product', 'time', 'tests', 'harness', 'guard', 'spend', 'quality', 'owner', 'flags']);
    assert.strictEqual(n.schema, 1);
    assert.deepStrictEqual(n.product, { landed: 0, lines: 0, deployed: 0, inFlight: [], claimToMergeH: { p50: 0, max: 0 } });
    assert.deepStrictEqual(Object.keys(n.time), ['work', 'owner', 'host', 'tests', 'hooks', 'quota', 'permission', 'silent', 'parked']);
    assert.deepStrictEqual(n.tests, { fullRuns: 0, fullMin: 0, scopedMin: 0, hookMin: 0, redNoDefect: 0, rerunSameTree: 0, budgetBreach: [] });
    assert.deepStrictEqual(n.harness, { share: 0, usd: 0, hours: 0, opened: 0, closed: 0 });
    assert.deepStrictEqual(n.guard, { real: 0, habit: 0, falseAlarm: 0, selfFail: 0, falseAsk: 0 });
    assert.deepStrictEqual(n.spend, { usd: 0, perUnit: 0, meters: {} });
    assert.deepStrictEqual(n.quality, { reverts: 0, fix7d: 0, p0p1ByStep: {} });
    assert.deepStrictEqual(n.owner, { prompts: 0, goAheads: 0, cards: 0, frozenMin: 0 });
    assert.deepStrictEqual(n.flags, []);
    assert.deepStrictEqual(N.noteShapeErrors(n), []);
  });

  await test('noteShapeErrors names a missing key, a wrong type and an unknown top-level key', () => {
    const missing = base();
    delete missing.time.silent;
    assert.ok(N.noteShapeErrors(missing).some((e) => e.includes('time.silent')), 'missing time.silent');
    const notArray = base();
    notArray.flags = {};
    assert.ok(N.noteShapeErrors(notArray).some((e) => e.startsWith('flags')), 'flags not an array');
    const extra = { ...base(), extra: 1 };
    assert.ok(N.noteShapeErrors(extra).some((e) => e.includes('extra')), 'unknown key');
    const badFlag = base();
    badFlag.flags = [{ ...flag(1), kind: 'other' }];
    assert.ok(N.noteShapeErrors(badFlag).some((e) => e.includes('kind')), 'bad flag kind');
    assert.ok(N.noteShapeErrors(null).length > 0);
  });

  /** A note with the not-measurable values the schema allows as null. */
  const nullNote = () => {
    const n = noteWith({ 'product.deployed': null, 'spend.perUnit': null, 'quality.reverts': null, 'product.lines': null });
    n.product.claimToMergeH = { p50: null, max: null };
    n.product.inFlight = [{ id: 'P1-01', ageH: null }, { id: 'P1-02', ageH: 4.2 }];
    n.spend.meters = { codex5h: null, codexWeek: 77 };
    n.quality.p0p1ByStep = { s5: null };
    return n;
  };

  await test('noteShapeErrors accepts null for a value that could not be measured, and refuses a negative one', () => {
    assert.deepStrictEqual(N.noteShapeErrors(nullNote()), []);
    const places = [
      (n) => { n.product.deployed = -1; },
      (n) => { n.product.claimToMergeH.p50 = -1; },
      (n) => { n.product.claimToMergeH.max = -1; },
      (n) => { n.spend.perUnit = -1; },
      (n) => { n.product.inFlight[0].ageH = -1; },
      (n) => { n.spend.meters.codex5h = -1; },
      (n) => { n.quality.p0p1ByStep.s5 = -1; },
      (n) => { n.time.silent = -0.5; },
    ];
    for (const [i, set] of places.entries()) {
      const n = nullNote();
      set(n);
      assert.strictEqual(N.noteShapeErrors(n).length, 1, `place ${i}: ${N.noteShapeErrors(n).join('; ')}`);
    }
    const nullValue = nullNote();
    nullValue.flags = [{ ...flag(1), value: null, cause: null, band: null }];
    assert.deepStrictEqual(N.noteShapeErrors(nullValue), [], 'a flag value, cause and band may be null');
    const objValue = nullNote();
    objValue.flags = [{ ...flag(1), value: {} }];
    assert.ok(N.noteShapeErrors(objValue).some((e) => e.includes('flags[0].value')), 'a flag value is a number, a string or null');
    assert.deepStrictEqual(N.emptyNote({ project: 'ledger', host: 'h', date: DATE, runtime: '1' }).product.claimToMergeH, { p50: 0, max: 0 }, 'emptyNote keeps zeros');
  });

  await test('noteShapeErrors follows the schema value types: integer counts, share 0..1, band [low, high] or null', () => {
    const wrong = [
      ['guard.real', (n) => { n.guard.real = 1.5; }],
      ['product.landed', (n) => { n.product.landed = 0.5; }],
      ['tests.fullRuns', (n) => { n.tests.fullRuns = 2.5; }],
      ['quality.p0p1ByStep', (n) => { n.quality.p0p1ByStep = { s1: 1.5 }; }],
      ['harness.share', (n) => { n.harness.share = 1.2; }],
      ['project', (n) => { n.project = ''; }],
      ['date', (n) => { n.date = '2026-1-2'; }],
      ['flags[0].band', (n) => { n.flags = [{ ...flag(1), band: '0.2..1.4' }]; }],
      ['flags[0].band', (n) => { n.flags = [{ ...flag(1), band: [1] }]; }],
      ['flags[0].measure', (n) => { n.flags = [{ ...flag(1), measure: '' }]; }],
    ];
    for (const [where, set] of wrong) {
      const n = base();
      set(n);
      const errors = N.noteShapeErrors(n);
      assert.strictEqual(errors.length, 1, `${where}: ${errors.join('; ')}`);
      assert.ok(errors[0].startsWith(where), `${where}: ${errors[0]}`);
    }
    const amounts = noteWith({ 'time.silent': 0.25, 'spend.usd': 3.5, 'harness.share': 1, 'owner.frozenMin': 2.5 });
    amounts.spend.meters = { codex5h: 41.5 };
    amounts.product.claimToMergeH = { p50: 1.5, max: 30.25 };
    assert.deepStrictEqual(N.noteShapeErrors(amounts), [], 'amounts take fractions, share takes 1');
  });

  await test('null values: the md shows n/a, fit, write and read handle them, judge raises no flag on them', () => {
    const n = nullNote();
    const md = N.renderNoteMd(n);
    assert.ok(md.includes('deployed n/a'), md);
    assert.ok(md.includes('claimToMergeH p50=n/a max=n/a'), md);
    assert.ok(md.includes('perUnit n/a') && md.includes('meters codex5h=n/a codexWeek=77') && md.includes('reverts n/a'), md);
    const heavy = nullNote();
    heavy.product.inFlight = Array.from({ length: 12 }, (_, i) => ({ id: `P1-${String(i).padStart(2, '0')}`, ageH: i % 3 ? i : null }));
    heavy.spend.meters = { a: null, b: 5, c: 9, d: null, e: 1 };
    heavy.flags = Array.from({ length: 30 }, (_, i) => flag(i, 5));
    const fit = N.fitNote(heavy);
    assert.ok(Buffer.byteLength(JSON.stringify(fit.note)) <= N.NOTE_MAX_BYTES);
    assert.deepStrictEqual(N.noteShapeErrors(fit.note), []);
    const dir = tmp('note-null-');
    const w = N.writeNote(n, md, { dirs: [dir] });
    assert.ok(w.files.every((f) => !f.startsWith('error')), w.files.join('\n'));
    assert.deepStrictEqual(N.readNotes(dir, { beforeDate: '2026-11-21' }), [n]);
    const history = Array.from({ length: 8 }, (_, i) => noteWith({ 'spend.perUnit': 2, 'quality.reverts': 0, 'product.lines': 200, 'product.deployed': 1 }, { date: dayOf(i) }));
    const fleet = [1, 2, 3].map((i) => noteWith({ 'spend.perUnit': 1 }, { project: `ledger${i}` }));
    const flags = J.judge(n, { history, fleet, facts: { readyRows: 2 } });
    const nulls = ['product.deployed', 'spend.perUnit', 'quality.reverts', 'product.lines', 'product.claimToMergeH'];
    assert.deepStrictEqual(flags.filter((f) => nulls.some((p) => f.measure.startsWith(p))), [], JSON.stringify(flags));
    // the same history does flag a measured value there
    assert.ok(J.judge(noteWith({ 'product.lines': 0 }), { history }).some((f) => f.measure === 'product.lines'));
  });

  // ---- 2. fit
  const big = bigNote();
  const bigCopy = JSON.parse(JSON.stringify(big));
  const fitted = N.fitNote(big);
  await test('fitNote shrinks a big note under 2048 bytes, keeps it shape-valid and names what it dropped', () => {
    assert.ok(Buffer.byteLength(JSON.stringify(big)) > N.NOTE_MAX_BYTES, 'the fixture is big');
    assert.ok(Buffer.byteLength(JSON.stringify(fitted.note)) <= N.NOTE_MAX_BYTES, `${Buffer.byteLength(JSON.stringify(fitted.note))} bytes`);
    assert.deepStrictEqual(N.noteShapeErrors(fitted.note), []);
    assert.ok(fitted.dropped.length > 0);
    assert.strictEqual(fitted.dropped[0], 'evidence>2');
    assert.ok(fitted.dropped.includes('budgetBreach 10->3'), fitted.dropped.join(', '));
    assert.ok(fitted.dropped.includes('inFlight 12->5'), fitted.dropped.join(', '));
    assert.ok(fitted.dropped.some((d) => /^flags 30->\d+$/.test(d)), fitted.dropped.join(', '));
    // oldest in flight kept, and the flags kept are the head of the judge order
    assert.deepStrictEqual(fitted.note.product.inFlight.map((x) => x.id), ['P1-11', 'P1-10', 'P1-09', 'P1-08', 'P1-07']);
    fitted.note.flags.forEach((f, i) => assert.strictEqual(f.measure, big.flags[i].measure));
    for (const f of fitted.note.flags) assert.ok(f.evidence.length <= 2 && f.evidence.every((s) => s.length <= 100));
    assert.deepStrictEqual(Object.keys(fitted.note), Object.keys(big));
    assert.deepStrictEqual(big, bigCopy, 'the input is not mutated');
    assert.deepStrictEqual(N.fitNote(bigNote()), fitted, 'deterministic');
  });

  await test('fitNote returns a note that fits unchanged, with nothing dropped', () => {
    const small = noteWith({ 'time.silent': 0.4 });
    small.flags = [flag(1, 2)];
    const r = N.fitNote(small);
    assert.deepStrictEqual(r, { note: small, dropped: [] });
  });

  // ---- 3. markdown
  await test('renderNoteMd of the big note stays within 40 ASCII lines and ends with the dropped line', () => {
    for (const n of [big, fitted.note]) {
      const md = N.renderNoteMd(n, { dropped: fitted.dropped });
      const lines = md.replace(/\n$/, '').split('\n');
      assert.ok(lines.length <= N.MD_MAX_LINES, `${lines.length} lines`);
      assert.ok(/^[\x20-\x7e\n]*$/.test(md), 'ASCII only');
      assert.strictEqual(lines[0], `# shop ${DATE} (dev-mac)`);
      assert.ok(lines[lines.length - 1].startsWith('- dropped: evidence>2'), lines[lines.length - 1]);
      assert.ok(lines.some((l) => l.startsWith('- product: landed 0')), 'product line');
      assert.ok(lines.some((l) => l === '- [baseline] time.m00 0 (0.2..1.4): unexplained'), 'flag line');
    }
    // 1 title + 8 groups + 30 flags + 1 dropped is exactly 40; 45 flags are cut and counted
    assert.strictEqual(N.renderNoteMd(big, { dropped: fitted.dropped }).trimEnd().split('\n').length, N.MD_MAX_LINES);
    const lines = N.renderNoteMd({ ...big, flags: Array.from({ length: 45 }, (_, i) => flag(i)) }, { dropped: fitted.dropped }).trimEnd().split('\n');
    assert.strictEqual(lines.length, N.MD_MAX_LINES);
    assert.strictEqual(lines[lines.length - 2], '- ... 16 more flags');
    assert.ok(lines[lines.length - 1].startsWith('- dropped: '), 'the dropped line stays last');
    const plain = N.renderNoteMd({ ...base({ project: 'shöp' }), flags: [{ ...flag(1), normal: true }] }).trimEnd().split('\n');
    assert.strictEqual(plain.length, 10);
    assert.ok(plain[0].startsWith('# sh?p'), plain[0]);
    assert.ok(plain[9].endsWith(': unexplained (normal)'), plain[9]);
  });

  // ---- 4. write and read
  await test('writeNote writes both files in each dir, a read-only dir gives an error entry, others are written', () => {
    const a = path.join(tmp('note-a-'), 'reports', 'daily');
    const b = tmp('note-b-');
    const n = base();
    const md = N.renderNoteMd(n);
    const r = N.writeNote(n, md, { dirs: [a, b] });
    assert.deepStrictEqual(r.files, [path.join(a, `${DATE}.json`), path.join(a, `${DATE}.md`), path.join(b, `${DATE}.json`), path.join(b, `${DATE}.md`)]);
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(path.join(b, `${DATE}.json`), 'utf8')), n);
    assert.strictEqual(fs.readFileSync(path.join(a, `${DATE}.md`), 'utf8'), md);
    assert.deepStrictEqual(fs.readdirSync(b).sort(), [`${DATE}.json`, `${DATE}.md`], 'no temp file left');
    const bad = N.writeNote({ ...n, date: '../x' }, md, { dirs: [b] });
    assert.ok(bad.files[0].startsWith(`error ${b}: `), 'a date that is not a date is refused');
  });

  const isRoot = typeof process.getuid === 'function' && process.getuid() === 0;
  await test('writeNote: a read-only dir is an error entry and the next dir is still written', () => {
    const ro = tmp('note-ro-');
    const ok = tmp('note-ok-');
    fs.chmodSync(ro, 0o500);
    try {
      const r = N.writeNote(base(), '# x\n', { dirs: [ro, ok] });
      assert.strictEqual(r.files.length, 3, r.files.join('\n'));
      assert.ok(r.files[0].startsWith(`error ${ro}: `), r.files[0]);
      assert.deepStrictEqual(r.files.slice(1), [path.join(ok, `${DATE}.json`), path.join(ok, `${DATE}.md`)]);
      assert.deepStrictEqual(fs.readdirSync(ro), []);
    } finally {
      fs.chmodSync(ro, 0o700);
    }
  }, { skip: isRoot && 'root ignores a read-only dir' });

  await test('readNotes returns the last 14 dates before beforeDate in order, skipping bad files', () => {
    const dir = tmp('note-read-');
    for (let i = 0; i < 21; i += 1) {
      const n = base({ date: dayOf(i) });
      N.writeNote(n, N.renderNoteMd(n), { dirs: [dir] });
    }
    // dayOf(14) is 2026-11-15, dayOf(15) is 2026-11-16
    fs.writeFileSync(path.join(dir, `${dayOf(14)}.json`), '{ not json');
    fs.writeFileSync(path.join(dir, `${dayOf(15)}.json`), JSON.stringify({ schema: 1, date: dayOf(15) }));
    fs.writeFileSync(path.join(dir, 'notes.json'), JSON.stringify(base()));
    const notes = N.readNotes(dir, { beforeDate: dayOf(20) });
    const want = [];
    for (let i = 6; i < 20; i += 1) if (i !== 14 && i !== 15) want.push(dayOf(i));
    assert.deepStrictEqual(notes.map((n) => n.date), want);
    assert.deepStrictEqual(N.readNotes(dir, { beforeDate: dayOf(20), days: 3 }).map((n) => n.date), [dayOf(17), dayOf(18), dayOf(19)]);
    assert.deepStrictEqual(N.readNotes(path.join(dir, 'missing'), { beforeDate: dayOf(20) }), []);
  });

  // ---- 5. baseline
  const silentHistory = Array.from({ length: 14 }, (_, i) => noteWith({ 'time.silent': [0.2, 0.3, 0.4, 0.5, 0.6][i % 5] }, { date: dayOf(i) }));
  await test('baselineFlags: a value far over the history is flagged with its band, a near one is not, 6 notes give []', () => {
    const p25 = J.percentile(silentHistory.map((n) => n.time.silent), 0.25);
    const p75 = J.percentile(silentHistory.map((n) => n.time.silent), 0.75);
    const flags = J.baselineFlags(noteWith({ 'time.silent': 2.0 }), silentHistory);
    assert.strictEqual(flags.length, 1, JSON.stringify(flags));
    assert.strictEqual(flags[0].measure, 'time.silent');
    assert.strictEqual(flags[0].kind, 'baseline');
    assert.strictEqual(flags[0].value, 2.0);
    assert.deepStrictEqual(flags[0].band, [Number((p25 / 1.5).toFixed(2)), Number((p75 * 1.5).toFixed(2))]);
    assert.strictEqual(J.bandText(flags[0]), `${Number((p25 / 1.5).toFixed(2))}..${Number((p75 * 1.5).toFixed(2))}`);
    assert.strictEqual(flags[0].cause, 'silence');
    assert.ok(0.8 > p75 * 1.5, 'the near value is over the band but within the floor');
    assert.deepStrictEqual(J.baselineFlags(noteWith({ 'time.silent': 0.8 }), silentHistory), []);
    assert.deepStrictEqual(J.baselineFlags(noteWith({ 'time.silent': 2.0 }), silentHistory.slice(0, 6)), []);
  });

  await test('baselineFlags: product.landed is bad low, flagged at 0 against a history of 3..6', () => {
    const history = Array.from({ length: 8 }, (_, i) => noteWith({ 'product.landed': 3 + (i % 4), 'product.lines': 60 }, { date: dayOf(i) }));
    const flags = J.baselineFlags(noteWith({ 'product.lines': 60 }), history);
    assert.deepStrictEqual(flags.map((f) => [f.measure, f.value, f.kind]), [['product.landed', 0, 'baseline']]);
    assert.deepStrictEqual(J.baselineFlags(noteWith({ 'product.landed': 3, 'product.lines': 60 }), history), []);
  });

  await test('percentile interpolates linearly', () => {
    assert.strictEqual(J.percentile([1, 2, 3, 4, 5], 0.5), 3);
    assert.strictEqual(J.percentile([4, 1, 3, 2], 0.25), 1.75);
    assert.strictEqual(J.percentile([7], 0.75), 7);
    assert.ok(Number.isNaN(J.percentile([], 0.5)));
  });

  // ---- 6. fleet
  await test('fleetFlags: 3 other projects with harness.share 0.05..0.1 flag today 0.4; 2 give []', () => {
    const fleet = [0.05, 0.08, 0.1].map((s, i) => noteWith({ 'harness.share': s }, { project: `ledger${i}` }));
    const today = noteWith({ 'harness.share': 0.4 });
    const flags = J.fleetFlags(today, fleet);
    assert.deepStrictEqual(flags.map((f) => [f.measure, f.kind, f.value]), [['harness.share', 'fleet', 0.4]]);
    assert.deepStrictEqual(J.fleetFlags(today, fleet.slice(0, 2)), []);
    assert.deepStrictEqual(J.fleetFlags(today, [...fleet.slice(0, 2), noteWith({ 'harness.share': 0.05 })]), [], 'the own project is no fleet');
    // a non-fleet measure is never judged against the fleet
    const far = [1, 2, 3].map((i) => noteWith({ 'time.parked': 0 }, { project: `ledger${i}` }));
    assert.deepStrictEqual(J.fleetFlags(noteWith({ 'time.parked': 9 }), far), []);
  });

  // ---- 7. alarms
  await test('alarmFlags: none from an empty note and empty facts', () => {
    assert.deepStrictEqual(J.alarmFlags(base(), {}), []);
    assert.deepStrictEqual(J.alarmFlags(base()), []);
    assert.deepStrictEqual(J.alarmFlags(base(), { followUps: { now: 3 }, stalls: [], harnessUnits: [], readyRows: 2 }), []);
  });

  await test('alarmFlags: each alarm raised by its field or fact', () => {
    const one = (note, facts) => {
      const flags = J.alarmFlags(note, facts);
      assert.ok(flags.every((f) => f.kind === 'alarm'));
      return flags;
    };
    const share = one(noteWith({ 'harness.share': 0.2 }), {});
    assert.deepStrictEqual(share.map((f) => [f.measure, f.value, f.band]), [['harness.share', 0.2, null]]);
    assert.strictEqual(J.bandText(share[0]), '<= 0.15', 'a fixed alarm shows its limit');
    assert.deepStrictEqual(one(noteWith({ 'harness.share': 0.15 }), {}), []);

    assert.deepStrictEqual(one(base(), { readyRows: 2, hoursSinceClaim: 30.5 }).map((f) => [f.measure, f.value]), [['product.claim', 30.5]]);
    assert.deepStrictEqual(one(base(), { readyRows: 0, hoursSinceClaim: 30.5 }), []);
    assert.deepStrictEqual(one(base(), { readyRows: 2, hoursSinceClaim: 23.9 }), []);

    const units = one(base(), { harnessUnits: [{ id: 'H-02', usd: 4 }, { id: 'H-01', usd: 2 }] });
    assert.deepStrictEqual(units.map((f) => [f.measure, f.value, f.band, f.evidence]), [['harness.unit', 2, null, ['H-02', 'H-01']]]);
    assert.deepStrictEqual(one(noteWith({ 'harness.opened': 3 }), {}), [], 'opened candidates are no alarm');

    const breach = one(noteWith({ 'tests.budgetBreach': ['tests/a.test.js 90 s', 'tests/b.test.js 70 s'] }), {});
    assert.deepStrictEqual(breach.map((f) => [f.measure, f.value, f.evidence]), [['tests.budgetBreach', 2, ['tests/a.test.js 90 s', 'tests/b.test.js 70 s']]]);

    const wait = one(noteWith({ 'tests.fullMin': 100, 'tests.scopedMin': 20, 'tests.hookMin': 10, 'product.landed': 2 }), {});
    assert.deepStrictEqual(wait.map((f) => [f.measure, f.value, f.cause, f.evidence]), [
      ['tests.waitH', 1.1, 'full run over budget', ['full 100 min, scoped 20 min, hooks 10 min over 2 product units']],
    ]);
    assert.deepStrictEqual(one(noteWith({ 'tests.fullMin': 100, 'tests.scopedMin': 20, 'product.landed': 2 }), {}), []);
    assert.strictEqual(one(noteWith({ 'tests.fullMin': 90 }), {})[0].value, 1.5, 'no landing counts as one');

    assert.deepStrictEqual(one(base(), { followUps: { now: 9, d7: 6, d14: 4 } }).map((f) => [f.measure, f.value]), [['harness.followUps', 9]]);
    assert.deepStrictEqual(one(base(), { followUps: { now: 9, d7: 6, d14: 6 } }), []);

    const t0 = Date.UTC(2026, 10, 20, 9, 0, 0);
    const stalls = [
      { sessionId: 's-a', t: t0, ms: 12 * 60000 },
      { sessionId: 's-b', t: t0 + 1000, ms: 45 * 60000 },
      { sessionId: 's-c', t: new Date(t0 + 2000).toISOString(), ms: 20 * 60000 },
      { sessionId: 's-d', t: t0 + 3000, ms: 5 * 60000 },
    ];
    const stall = one(base(), { stalls });
    assert.deepStrictEqual(stall.map((f) => [f.measure, f.value, f.cause]), [['time.stall', 45, 'silence']]);
    assert.deepStrictEqual(stall[0].evidence, ['s-b 2026-11-20T09:00:01.000Z 45 min', 's-c 2026-11-20T09:00:02.000Z 20 min', 's-a 2026-11-20T09:00:00.000Z 12 min']);

    const h = 3600000;
    const back = one(base(), { harnessUnits: [{ id: 'H-1', startMs: 0, endMs: h }, { id: 'H-2', startMs: h + 30 * 60000, endMs: 2 * h }] });
    assert.deepStrictEqual(back.map((f) => [f.measure, f.value, f.evidence]), [['harness.unit', 2, ['H-1', 'H-2']], ['harness.backToBack', 1, ['H-1 -> H-2 30 min']]]);
    const apart = one(base(), { harnessUnits: [{ id: 'H-1', startMs: 0, endMs: h }, { id: 'H-2', startMs: 2 * h, endMs: 3 * h }] });
    assert.deepStrictEqual(apart.map((f) => f.measure), ['harness.unit']);

    const usd = one(base(), { harnessUnits: [{ id: 'H-1', usd: 75.5 }, { id: 'H-2', usd: 61 }, { id: 'H-3', usd: 10 }] });
    assert.deepStrictEqual(usd.filter((f) => f.measure === 'harness.unitUsd').map((f) => [f.value, f.band, f.evidence]), [[75.5, null, ['H-1 $75.50', 'H-2 $61.00']]]);
    for (const m of Object.keys(J.ALARM_LIMITS)) assert.ok(J.bandText({ measure: m, kind: 'alarm', band: null }) !== '-', `${m} has a limit`);

    assert.deepStrictEqual(one(base(), { guardFileLines: 240 }).map((f) => [f.measure, f.value, f.cause]), [['guard.fileLines', 240, 'guard copy still in the repository']]);
    assert.deepStrictEqual(one(base(), { guardFileLines: 200 }), []);

    const lib = one(base(), { librarySkills: ['.agents/skills/zod-traps/SKILL.md', '.claude/skills/cache-notes/SKILL.md'] });
    assert.deepStrictEqual(lib.map((f) => [f.measure, f.value, f.band, f.cause, f.normal, f.evidence]), [
      ['repo.librarySkill', 2, null, 'library skill in a repository', false, ['.agents/skills/zod-traps/SKILL.md', '.claude/skills/cache-notes/SKILL.md']],
    ]);
    assert.deepStrictEqual(one(base(), { librarySkills: [] }), []);
    assert.deepStrictEqual(one(base(), { librarySkills: null }), [], 'unknown raises nothing');
  });

  // ---- 8. causes
  await test('causeFor: every row of the cause library, both branches of the conditional rows', () => {
    const n = base();
    const rows = [
      ['time.silent', {}, 'silence', false],
      ['time.stall', {}, 'silence', false],
      ['time.permission', {}, 'permission stop', false],
      ['tests.redNoDefect', {}, 'red run with no defect', false],
      ['tests.rerunSameTree', {}, 're-run on an unchanged tree', false],
      ['tests.budgetBreach', {}, 'full run over budget', false],
      ['tests.fullMin', {}, 'full run over budget', false],
      ['tests.waitH', {}, 'full run over budget', false],
      ['time.tests', {}, 'full run over budget', false],
      ['guard.falseAsk', {}, 'false ask', false],
      ['guard.falseAlarm', {}, 'guard false alarm', false],
      ['guard.selfFail', {}, 'guard failed on itself', false],
      ['guard.fileLines', {}, 'guard copy still in the repository', false],
      ['repo.librarySkill', {}, 'library skill in a repository', false],
      ['harness.share', {}, 'harness unit in a product slot', false],
      ['harness.unit', {}, 'harness unit in a product slot', false],
      ['owner.frozenMin', {}, 'unit not parked during an owner wait', false],
      ['time.owner', { ownerDecisions: 2 }, 'owner-only product decision', true],
      ['time.owner', {}, 'owner asked about process', false],
      ['owner.cards', { ownerDecisions: 1 }, 'owner-only product decision', true],
      ['owner.cards', { ownerDecisions: 0 }, 'owner asked about process', false],
      ['spend.usd', { p1Rounds: 1 }, 'review round found a P1', true],
      ['spend.perUnit', {}, 'unexplained', false],
      ['time.work', { p1Rounds: 2 }, 'review round found a P1', true],
      ['quality.fix7d', { p1Rounds: 0 }, 'unexplained', false],
      ['tests.fullRuns', { p1Rounds: 1 }, 'review round found a P1', true],
      ['product.landed', { readyRows: 0 }, 'no ready rows', true],
      ['product.lines', { readyRows: 3 }, 'unexplained', false],
      ['product.claim', { readyRows: 0 }, 'no ready rows', true],
      ['product.claim', {}, 'unexplained', false],
      ['owner.prompts', {}, 'unexplained', false],
      ['quality.reverts', { p1Rounds: 3, readyRows: 0, ownerDecisions: 1 }, 'unexplained', false],
    ];
    for (const [measure, facts, cause, normal] of rows) {
      assert.deepStrictEqual(J.causeFor(measure, n, facts), { cause, normal }, measure);
    }
  });

  // ---- 9. judge
  await test('judge: alarm beats baseline on one measure, alarms first then not-normal then path, deterministic', () => {
    const history = Array.from({ length: 10 }, (_, i) => noteWith({ 'harness.share': 0.02, 'owner.cards': 1, 'time.silent': 0.3 }, { date: dayOf(i) }));
    const today = noteWith({ 'harness.share': 0.5, 'owner.cards': 6, 'time.silent': 3, 'tests.budgetBreach': ['tests/a.test.js 90 s'] });
    const fleet = [0.02, 0.03, 0.04].map((s, i) => noteWith({ 'harness.share': s }, { project: `ledger${i}` }));
    const facts = { ownerDecisions: 1, guardFileLines: 300, estimated: ['time.silent'] };
    const evidence = { 'time.silent': ['s-1 2026-11-20T09:00:00.000Z', 's-2 2026-11-20T10:00:00.000Z', 's-3 x', 's-4 y'], 'tests.budgetBreach': ['override'] };
    const flags = J.judge(today, { history, fleet, facts, evidence });
    assert.deepStrictEqual(flags.map((f) => [f.measure, f.kind, f.normal]), [
      ['guard.fileLines', 'alarm', false],
      ['harness.share', 'alarm', false],
      ['tests.budgetBreach', 'alarm', false],
      ['time.silent', 'baseline', false],
      ['owner.cards', 'baseline', true],
    ]);
    const silent = flags.find((f) => f.measure === 'time.silent');
    assert.strictEqual(silent.measured, false);
    assert.deepStrictEqual(silent.evidence, evidence['time.silent'].slice(0, 3));
    assert.deepStrictEqual(flags.find((f) => f.measure === 'tests.budgetBreach').evidence, ['override']);
    assert.ok(flags.filter((f) => f.measure !== 'time.silent').every((f) => f.measured));
    assert.strictEqual(flags.find((f) => f.measure === 'owner.cards').cause, 'owner-only product decision');
    for (const f of flags) assert.deepStrictEqual(Object.keys(f), ['measure', 'value', 'band', 'kind', 'cause', 'normal', 'evidence', 'measured']);
    assert.deepStrictEqual(J.judge(today, { history, fleet, facts, evidence }), flags, 'same input, same output');
    // the judged flags fit into a valid note
    const n = { ...today, flags };
    assert.deepStrictEqual(N.noteShapeErrors(n), []);
    assert.deepStrictEqual(J.judge(base()), []);
  });

  await test('judge: fleet only when neither alarm nor baseline holds the measure', () => {
    const fleet = [0.02, 0.03, 0.04].map((s, i) => noteWith({ 'harness.share': s }, { project: `ledger${i}` }));
    const flags = J.judge(noteWith({ 'harness.share': 0.12 }), { fleet });
    assert.deepStrictEqual(flags.map((f) => [f.measure, f.kind, f.cause]), [['harness.share', 'fleet', 'harness unit in a product slot']]);
  });

  // ---- 10. the runtime's schema (S0)
  await test('notes made, fitted and judged here validate against runtime/schema/daily-note.schema.json', () => {
    const Ajv2020 = require('ajv/dist/2020').default;
    const schemaFile = path.join(ROOT, 'skills', 'harness-bootstrap', 'runtime', 'schema', 'daily-note.schema.json');
    const validate = new Ajv2020({ allErrors: true, strict: true, allowUnionTypes: true }).compile(JSON.parse(fs.readFileSync(schemaFile, 'utf8')));
    const ok = (n, label) => assert.ok(validate(n), `${label}: ${JSON.stringify(validate.errors)}`);
    ok(base(), 'empty');
    ok(nullNote(), 'nulls');
    ok(fitted.note, 'fitted');
    const h = 3600000;
    const today = noteWith({ 'harness.share': 0.5, 'time.silent': 3, 'tests.fullMin': 100, 'tests.budgetBreach': ['tests/a.test.js 90 s'] });
    const history = Array.from({ length: 10 }, (_, i) => noteWith({ 'time.silent': 0.3 }, { date: dayOf(i) }));
    const facts = {
      readyRows: 2,
      hoursSinceClaim: 30,
      followUps: { now: 9, d7: 6, d14: 4 },
      stalls: [{ sessionId: 's-1', t: 0, ms: 40 * 60000 }],
      harnessUnits: [{ id: 'H-1', usd: 70, startMs: 0, endMs: h }, { id: 'H-2', usd: 2, startMs: h + 60000, endMs: 2 * h }],
      guardFileLines: 240,
      librarySkills: ['.agents/skills/zod-traps/SKILL.md'],
    };
    const flags = J.judge(today, { history, facts });
    assert.deepStrictEqual(Object.keys(J.ALARM_LIMITS).filter((m) => !flags.some((f) => f.measure === m && f.kind === 'alarm')), [], 'every alarm is raised');
    assert.ok(flags.some((f) => f.kind === 'baseline'), 'and a baseline flag');
    ok({ ...today, flags }, 'every alarm');
    const fleet = [0.02, 0.03, 0.04].map((s, i) => noteWith({ 'harness.share': s }, { project: `ledger${i}` }));
    const fleetNote = noteWith({ 'harness.share': 0.12 });
    ok({ ...fleetNote, flags: J.judge(fleetNote, { fleet }) }, 'a fleet flag');
    const bad = base();
    bad.guard.real = 1.5;
    assert.ok(!validate(bad) && N.noteShapeErrors(bad).length === 1, 'both refuse a fractional count');
  });

  for (const dir of cleanup.reverse()) {
    try {
      fs.chmodSync(dir, 0o700);
    } catch {
      // already writable or gone
    }
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log(`\nPassed: ${passed}`);
  console.log(`Failed: ${failed}`);
  if (skipped) console.log(`Skipped: ${skipped}`);
  process.exit(failed > 0 ? 1 : 0);
})();
