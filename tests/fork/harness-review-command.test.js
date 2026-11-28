/**
 * Tests for `harness review` (biji-dev/ecc-js, harness v14 slice S1, contract C2): the command run through
 * the runtime CLI with a temp HOME and HARNESS_HOME over temp git repositories - usage, daily (dry run,
 * home note plus the repo copy only where gitignored, the schema), note, export, backfill, deep without
 * --yes, week as a dry run, unit - and its helpers parseArgs, readyRowsOf and repoConfig.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, '..', '..');
const SKILL = path.join(ROOT, 'skills', 'harness-bootstrap');
const HARNESS = path.join(SKILL, 'runtime', 'harness.mjs');
const SCHEMA = path.join(SKILL, 'runtime', 'schema', 'daily-note.schema.json');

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

const BASE = tmp('review-cmd-');
const HOME = path.join(BASE, 'home');
const HH = path.join(BASE, 'harness');
const HOOKS = path.join(BASE, 'hooks');
for (const d of [HOME, HH, HOOKS]) fs.mkdirSync(d, { recursive: true });
fs.writeFileSync(path.join(HH, 'host.json'), JSON.stringify({ schema: 1, host: 'dev-mac' }));

function cleanEnv(over = {}) {
  const env = { ...process.env, HOME, HARNESS_HOME: HH };
  for (const k of Object.keys(env)) if (k.startsWith('GIT_') || k.startsWith('HARNESS_BINDINGS') || k === 'CLAUDE_CONFIG_DIR' || k === 'CODEX_HOME') delete env[k];
  return { ...env, ...over };
}

function harness(args, { cwd = BASE, env = {} } = {}) {
  const r = spawnSync(process.execPath, [HARNESS, 'review', ...args], { cwd, env: cleanEnv(env), encoding: 'utf8', timeout: 120000 });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

function git(dir, args) {
  const pre = ['-c', 'user.name=dev', '-c', 'user.email=dev@example.invalid', '-c', 'commit.gpgsign=false', '-c', `core.hooksPath=${HOOKS}`];
  const r = spawnSync('git', [...pre, ...args], { cwd: dir, env: cleanEnv(), encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
}

function makeRepo(name, { ignore }) {
  const dir = path.join(BASE, name);
  fs.mkdirSync(path.join(dir, '.agents'), { recursive: true });
  git(dir, ['init', '-q', '-b', 'main']);
  fs.writeFileSync(path.join(dir, '.agents', 'harness.json'), `${JSON.stringify({ schema: 1, project: name }, null, 2)}\n`);
  fs.writeFileSync(path.join(dir, '.gitignore'), ignore ? '.agents/harness/daily/\n' : 'node_modules/\n');
  fs.writeFileSync(path.join(dir, 'app.js'), 'module.exports = 1;\n');
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', 'first']);
  return dir;
}

const isAscii = (s) => /^[\x20-\x7e\n]*$/.test(s);

(async () => {
  console.log('\nharness review: the command');
  const cmd = await import(pathToFileURL(path.join(SKILL, 'runtime', 'commands', 'review.mjs')).href);
  const daily = await import(pathToFileURL(path.join(SKILL, 'runtime', 'review', 'daily.mjs')).href);
  const noteLib = await import(pathToFileURL(path.join(SKILL, 'runtime', 'review', 'note.mjs')).href);
  const Ajv2020 = require('ajv/dist/2020').default;
  const validate = new Ajv2020({ allErrors: true, strict: true, allowUnionTypes: true }).compile(JSON.parse(fs.readFileSync(SCHEMA, 'utf8')));

  const shop = makeRepo('shop', { ignore: true });
  const ledger = makeRepo('ledger', { ignore: false });
  const Y = daily.yesterday(Date.now());

  // ---- usage
  await test('--help lists every subcommand; a usage error is exit 2 with one line and the usage', () => {
    const help = harness(['--help']);
    assert.strictEqual(help.code, 0, help.err);
    for (const sub of ['daily', 'backfill', 'week', 'deep', 'unit', 'note', 'export']) assert.ok(help.out.includes(`harness review ${sub}`), sub);
    for (const args of [[], ['bogus'], ['daily', '--bogus'], ['daily', '--date'], ['daily', '--date', '2026-13-01'], ['unit'], ['deep'],
      ['daily', 'extra'], ['backfill', '--days', '0'], ['note', '--repo', shop, '--project', 'shop'], ['week', '--yes']]) {
      const r = harness(args);
      assert.strictEqual(r.code, 2, `${args.join(' ')}: ${r.out}${r.err}`);
      assert.ok(r.err.startsWith('harness review: ') && r.err.includes('usage: harness review daily'), r.err);
      assert.strictEqual(r.out, '', args.join(' '));
    }
  });

  await test('parseArgs: options, values and positional arguments by subcommand', () => {
    assert.deepStrictEqual(cmd.parseArgs(['daily', '--date', '2026-11-20', '--no-due', '--dry-run']), { sub: 'daily', opts: { date: '2026-11-20', 'no-due': true, 'dry-run': true }, args: [] });
    assert.deepStrictEqual(cmd.parseArgs(['deep', 'shop', '--since', '2026-11-01', '--yes']), { sub: 'deep', opts: { since: '2026-11-01', yes: true }, args: ['shop'] });
    assert.deepStrictEqual(cmd.parseArgs(['unit', 'SHOP-12', '--repo', '.']), { sub: 'unit', opts: { repo: '.' }, args: ['SHOP-12'] });
    assert.throws(() => cmd.parseArgs(['export', '--days', '--json']), /--days needs a value/);
    assert.throws(() => cmd.parseArgs(['unit', 'A-1', 'B-2']), /takes 1 argument/);
  });

  // ---- helpers
  await test('readyRowsOf: the readyRows of `harness due --json`, null on a stub exit, bad JSON or no count', () => {
    const fake = (body) => {
      const rt = tmp('review-cmd-rt-');
      fs.mkdirSync(path.join(rt, 'runtime'));
      fs.writeFileSync(path.join(rt, 'runtime', 'harness.mjs'), body);
      return rt;
    };
    const argsSeen = path.join(BASE, 'due-args.json');
    const ok = fake(`import fs from 'node:fs';\nfs.writeFileSync(${JSON.stringify(argsSeen)}, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd() }));\nprocess.stdout.write(JSON.stringify({ readyRows: 4, due: [] }));\n`);
    assert.strictEqual(cmd.readyRowsOf(ok, shop), 4);
    assert.deepStrictEqual(JSON.parse(fs.readFileSync(argsSeen, 'utf8')), { argv: ['due', '--json'], cwd: shop });
    assert.strictEqual(cmd.readyRowsOf(fake("process.stderr.write('NOT BUILT due (S5)\\n'); process.exit(3);\n"), shop), null);
    assert.strictEqual(cmd.readyRowsOf(fake("process.stdout.write('ready: 4');\n"), shop), null);
    assert.strictEqual(cmd.readyRowsOf(fake("process.stdout.write(JSON.stringify({ readyRows: -1 }));\n"), shop), null);
    assert.strictEqual(cmd.readyRowsOf(fake("process.stdout.write(JSON.stringify({ readyRows: 2.5 }));\n"), shop), null);
    // js.19: harness due prints { ready, ids }
    assert.strictEqual(cmd.readyRowsOf(fake("process.stdout.write(JSON.stringify({ readyRows: { ready: 3, ids: ['A-1', 'A-2', 'A-3'] } }));\n"), shop), 3);
    assert.strictEqual(cmd.readyRowsOf(fake("process.stdout.write(JSON.stringify({ readyRows: { ready: -1, ids: [] } }));\n"), shop), null);
    assert.strictEqual(cmd.readyRowsOf(fake("process.stdout.write(JSON.stringify({ readyRows: null }));\n"), shop), null);
    assert.strictEqual(cmd.readyRowsOf(path.join(BASE, 'no-runtime'), shop), null);
    assert.strictEqual(cmd.readyRowsOf(SKILL, shop), null, 'the S0 due stub exits 3');
  });

  await test('repoConfig: the measure keys and the live ref from .agents/harness.json, nothing else', () => {
    const dir = tmp('review-cmd-cfg-');
    fs.mkdirSync(path.join(dir, '.agents'));
    fs.mkdirSync(path.join(dir, '.git'));
    const data = {
      schema: 1, project: 'shop', mainline: 'trunk', registry: 'docs/registry.md', idPattern: 'SHOP-[0-9]+', budgets: { fullMin: 20 },
      paths: { product: { re: '^src/', flags: '' } }, dirs: { steps: 'plans' }, log: { followUps: 'docs/fu.md' }, guard: {},
      bindings: { 'harness-due-core': { LIVE_REF: 'origin/live' } },
    };
    fs.writeFileSync(path.join(dir, '.agents', 'harness.json'), JSON.stringify(data, null, 2));
    const r = cmd.repoConfig(dir);
    assert.strictEqual(r.project, 'shop');
    assert.deepStrictEqual(r.cfg, {
      mainline: 'trunk', registry: 'docs/registry.md', idPattern: 'SHOP-[0-9]+', budgets: { fullMin: 20 }, paths: { product: { re: '^src/', flags: '' } },
      dirs: { steps: 'plans' }, log: { followUps: 'docs/fu.md' }, liveRef: 'origin/live',
    });
    const none = tmp('review-cmd-none-');
    fs.mkdirSync(path.join(none, '.git'));
    assert.deepStrictEqual(cmd.repoConfig(none), { cfg: {}, project: null });
  });

  // ---- daily
  await test('daily --dry-run writes nothing and names the home note and the ignored repo copy', () => {
    const r = harness(['daily', '--repo', shop, '--no-due', '--no-backfill', '--dry-run']);
    assert.strictEqual(r.code, 0, r.out + r.err);
    for (const f of [path.join(HH, 'daily', 'shop', `${Y}.json`), path.join(shop, '.agents', 'harness', 'daily', `${Y}.md`)]) assert.ok(r.out.includes(`would write ${f}`), r.out);
    assert.ok(!fs.existsSync(path.join(HH, 'daily')), 'nothing under the home');
    assert.ok(!fs.existsSync(path.join(shop, '.agents', 'harness')), 'nothing in the repo');
  });

  await test('daily writes a schema-valid note at home and in the gitignored repo copy, the tree stays clean', () => {
    const r = harness(['daily', '--repo', shop, '--no-backfill']);
    assert.strictEqual(r.code, 0, r.out + r.err);
    assert.ok(isAscii(r.out), 'ASCII');
    assert.ok(r.out.split('\n').some((l) => l.startsWith(`shop ${Y} landed `)), r.out);
    assert.ok(r.out.includes(`# dev-mac ${Y}`), 'the host summary');
    const home = JSON.parse(fs.readFileSync(path.join(HH, 'daily', 'shop', `${Y}.json`), 'utf8'));
    assert.ok(validate(home), JSON.stringify(validate.errors));
    assert.deepStrictEqual(noteLib.noteShapeErrors(home), []);
    assert.strictEqual(home.host, 'dev-mac');
    assert.strictEqual(home.runtime, 'dev');
    assert.ok(Buffer.byteLength(JSON.stringify(home)) <= noteLib.NOTE_MAX_BYTES);
    const copy = JSON.parse(fs.readFileSync(path.join(shop, '.agents', 'harness', 'daily', `${Y}.json`), 'utf8'));
    assert.deepStrictEqual(copy, home);
    assert.ok(fs.readFileSync(path.join(HH, 'daily', 'shop', `${Y}.md`), 'utf8').split('\n').length <= noteLib.MD_MAX_LINES + 1);
    assert.strictEqual(git(shop, ['status', '--porcelain', '--untracked-files=all']), '', 'no untracked or changed file');
  });

  await test('daily in a repo that does not ignore .agents/harness/daily/ writes no copy there', () => {
    const r = harness(['daily', '--repo', ledger, '--no-due', '--no-backfill']);
    assert.strictEqual(r.code, 0, r.out + r.err);
    assert.ok(r.out.includes(`repo copy skipped (ledger): .agents/harness/daily/${Y}.json is not gitignored`), r.out);
    assert.ok(fs.existsSync(path.join(HH, 'daily', 'ledger', `${Y}.json`)));
    assert.ok(!fs.existsSync(path.join(ledger, '.agents', 'harness')));
    assert.strictEqual(git(ledger, ['status', '--porcelain', '--untracked-files=all']), '');
  });

  await test('daily with repos.json runs every repository of this host and judges each against the other', () => {
    fs.writeFileSync(path.join(HH, 'repos.json'), JSON.stringify({
      schema: 2,
      repos: [
        { path: shop, project: 'shop', home: 'dev-mac' },
        { path: ledger, project: 'ledger', home: 'dev-mac' },
        { path: '/srv/elsewhere', project: 'remote', home: 'a-server' },
      ],
    }));
    const date = daily.yesterday(daily.dayWindow(Y).sinceMs);
    const r = harness(['daily', '--date', date, '--no-due', '--no-repo-copy']);
    assert.strictEqual(r.code, 0, r.out + r.err);
    for (const p of ['shop', 'ledger']) assert.ok(fs.existsSync(path.join(HH, 'daily', p, `${date}.json`)), p);
    assert.ok(!fs.existsSync(path.join(HH, 'daily', 'remote')), 'another host repository is not scored here');
    assert.ok(!fs.existsSync(path.join(shop, '.agents', 'harness', 'daily', `${date}.json`)), '--no-repo-copy');
    const only = harness(['daily', '--date', date, '--project', 'nope', '--no-due']);
    assert.strictEqual(only.code, 0);
    assert.ok(only.out.includes('no repos for host dev-mac (only nope)'), only.out);
  });

  await test('the first daily run of a repository backfills its last 14 days first; later runs and --no-backfill do not', () => {
    const home = (name) => {
      const dir = path.join(BASE, name);
      fs.mkdirSync(dir);
      fs.writeFileSync(path.join(dir, 'host.json'), JSON.stringify({ schema: 1, host: 'dev-mac' }));
      return dir;
    };
    const first = home('harness-first');
    const notes = (hh) => fs.readdirSync(path.join(hh, 'daily', 'shop')).filter((f) => f.endsWith('.json')).sort();
    const r = harness(['daily', '--repo', shop, '--no-due', '--no-repo-copy'], { env: { HARNESS_HOME: first } });
    assert.strictEqual(r.code, 0, r.out + r.err);
    assert.ok(r.out.includes('first run of shop: backfilling 14 days'), r.out);
    const days = notes(first);
    assert.strictEqual(days.length, 15, days.join(' '));
    assert.strictEqual(days[14], `${Y}.json`);
    let d0 = Y;
    for (let i = 0; i < 14; i += 1) d0 = daily.yesterday(daily.dayWindow(d0).sinceMs);
    assert.strictEqual(days[0], `${d0}.json`, 'the 14 days before the date, oldest first');
    const again = harness(['daily', '--repo', shop, '--no-due', '--no-repo-copy'], { env: { HARNESS_HOME: first } });
    assert.strictEqual(again.code, 0, again.err);
    assert.ok(!again.out.includes('first run') && !again.out.includes('backfill'), again.out);
    const off = home('harness-off');
    const none = harness(['daily', '--repo', shop, '--no-due', '--no-repo-copy', '--no-backfill'], { env: { HARNESS_HOME: off } });
    assert.strictEqual(none.code, 0, none.err);
    assert.deepStrictEqual(notes(off), [`${Y}.json`]);
  });

  // ---- note and export
  await test('note prints the latest note of a project (md, or JSON with --json); no note is exit 1', () => {
    const md = harness(['note', '--project', 'shop']);
    assert.strictEqual(md.code, 0, md.err);
    assert.strictEqual(md.out, fs.readFileSync(path.join(HH, 'daily', 'shop', `${Y}.md`), 'utf8'));
    const json = harness(['note', '--repo', shop, '--json']);
    assert.strictEqual(json.code, 0, json.err);
    assert.strictEqual(JSON.parse(json.out).date, Y);
    const inside = harness(['note'], { cwd: shop });
    assert.strictEqual(inside.out, md.out, 'the project of the repository at cwd');
    const none = harness(['note', '--project', 'nope']);
    assert.strictEqual(none.code, 1);
    assert.ok(none.err.startsWith('harness review note: no note for nope'), none.err);
  });

  await test('export prints every note of the window as one JSON line, sorted by project then date', () => {
    const r = harness(['export', '--days', '7', '--json']);
    assert.strictEqual(r.code, 0, r.err);
    const notes = r.out.trim().split('\n').map((l) => JSON.parse(l));
    assert.strictEqual(notes.length, 4, r.out);
    assert.deepStrictEqual(notes.map((n) => n.project), ['ledger', 'ledger', 'shop', 'shop']);
    for (const n of notes) assert.ok(validate(n), JSON.stringify(validate.errors));
  });

  // ---- backfill, deep, week, unit
  await test('backfill writes the missing days under the home only, skips the ones there, one line per date', () => {
    const r = harness(['backfill', '--repo', shop, '--days', '3']);
    assert.strictEqual(r.code, 0, r.out + r.err);
    const dates = r.out.split('\n').filter((l) => l.startsWith('backfill '));
    assert.strictEqual(dates.length, 3, r.out);
    assert.strictEqual(dates[2], `backfill ${Y}: 0 notes, 1 skipped`);
    assert.strictEqual(fs.readdirSync(path.join(HH, 'daily', 'shop')).filter((f) => f.endsWith('.json')).length, 3);
    assert.deepStrictEqual(fs.readdirSync(path.join(shop, '.agents', 'harness', 'daily')).sort(), [`${Y}.json`, `${Y}.md`], 'no repo copy from a backfill');
  });

  await test('deep without --yes prints its plan and writes nothing', () => {
    const r = harness(['deep', 'shop']);
    assert.strictEqual(r.code, 0, r.out + r.err);
    assert.ok(r.out.includes('not run: re-run with --yes'), r.out);
    assert.ok(!fs.existsSync(path.join(HH, 'deep')));
  });

  await test('week --dry-run with no claude on PATH writes nothing; with no harness home it is exit 1', () => {
    const r = harness(['week', '--dry-run'], { env: { PATH: '/usr/bin:/bin' } });
    assert.strictEqual(r.code, 0, r.out + r.err);
    assert.ok(/would write .*weekly\/\d{4}-W\d{2}-(mon|mid)\.md/.test(r.out), r.out);
    assert.ok(r.out.includes('analysis skipped: claude not found') && !r.out.includes('FAIL '), 'a dry run without claude adds no FAIL line');
    assert.ok(!fs.existsSync(path.join(HH, 'weekly')));
    const gone = harness(['week', '--dry-run'], { env: { HARNESS_HOME: path.join(BASE, 'missing') } });
    assert.strictEqual(gone.code, 1);
    assert.ok(gone.err.startsWith('harness review week: no harness home'), gone.err);
  });

  await test('week and deep <project> --yes: every analyst failing is exit 1 with the FAIL line; a claude that succeeds is exit 0', async () => {
    const hh = tmp('review-cmd-runs-');
    fs.writeFileSync(path.join(hh, 'host.json'), JSON.stringify({ schema: 1, host: 'dev-mac' }));
    fs.mkdirSync(path.join(hh, 'daily', 'shop'), { recursive: true });
    fs.writeFileSync(path.join(hh, 'daily', 'shop', '2026-11-24.json'), JSON.stringify(noteLib.emptyNote({ project: 'shop', host: 'dev-mac', date: '2026-11-24', runtime: 'dev' })));
    // a local Wednesday: week 2026-W48 mid; deep until 2026-11-25
    const now = new Date(2026, 10, 25, 12).getTime();
    const ctx = { home: hh, host: 'dev-mac', runtimeDir: SKILL, top: shop };
    const crash = async () => ({ status: 1, stdout: '', stderr: 'analyst crashed\n', timedOut: false });
    const good = async () => ({ status: 0, stdout: JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'TEXT' }), stderr: '', timedOut: false });
    const runCli = async (args, exec) => {
      const write = process.stdout.write;
      let out = '';
      process.stdout.write = (s) => {
        out += s;
        return true;
      };
      try {
        return { code: await cmd.run(args, ctx, { now, claude: '/fake/bin/claude', exec }), out };
      } finally {
        process.stdout.write = write;
      }
    };
    const week = await runCli(['week'], crash);
    assert.strictEqual(week.code, 1, week.out);
    assert.ok(week.out.split('\n').includes('FAIL week 2026-W48-mid: synthesis skipped: no host analysis'), week.out);
    assert.ok(fs.existsSync(path.join(hh, 'weekly', '2026-W48-mid.md')), 'the week file is still written');
    const deepRun = await runCli(['deep', 'shop', '--yes'], crash);
    assert.strictEqual(deepRun.code, 1, deepRun.out);
    assert.ok(deepRun.out.split('\n').includes('FAIL deep 2026-11-25-shop: synthesis skipped: no project analysis'), deepRun.out);
    const weekOk = await runCli(['week'], good);
    assert.strictEqual(weekOk.code, 0, weekOk.out);
    const deepOk = await runCli(['deep', 'shop', '--yes'], good);
    assert.strictEqual(deepOk.code, 0, deepOk.out);
    assert.ok(!`${weekOk.out}${deepOk.out}`.includes('FAIL '));
  });

  await test('unit explains one unit as ASCII markdown; outside a repository without --repo it is exit 2', () => {
    const r = harness(['unit', 'SHOP-1', '--repo', shop]);
    assert.strictEqual(r.code, 0, r.out + r.err);
    assert.ok(r.out.startsWith('# SHOP-1') && isAscii(r.out), r.out);
    const outside = harness(['unit', 'SHOP-1'], { cwd: HOME });
    assert.strictEqual(outside.code, 2, outside.err);
  });

  await test('the built command file carries no stub marker', () => {
    assert.ok(!fs.readFileSync(path.join(SKILL, 'runtime', 'commands', 'review.mjs'), 'utf8').includes('NOT BUILT'));
  });

  for (const dir of cleanup.reverse()) fs.rmSync(dir, { recursive: true, force: true });
  console.log(`\nPassed: ${passed}`);
  console.log(`Failed: ${failed}`);
  process.exit(failed > 0 ? 1 : 0);
})();
