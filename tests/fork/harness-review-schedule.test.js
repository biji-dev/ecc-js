/**
 * Tests for the iteration review's schedule (biji-dev/ecc-js, contract C8): launchd plists on macOS, one
 * marked crontab block on Linux, printed schtasks lines on Windows; idempotent, a dry run that writes
 * nothing, a failing bootstrap as a line, foreign crontab lines kept byte for byte. Every test runs on a
 * temp HOME with a recording exec: nothing real is scheduled.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, '..', '..');
const MODULE = path.join(ROOT, 'skills', 'harness-bootstrap', 'runtime', 'review', 'schedule.mjs');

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

/** A recording exec: launchctl answers with `bootstrapStatus`; crontab reads and writes `state.table`. */
function recorder({ bootstrapStatus = 0, table = null } = {}) {
  const calls = [];
  const state = { table };
  const exec = (cmd, args, opts = {}) => {
    calls.push({ cmd, args: [...args], input: opts.input });
    if (cmd === 'launchctl' && args[0] === 'bootstrap') {
      return bootstrapStatus === 0 ? { status: 0, stdout: '', stderr: '' } : { status: bootstrapStatus, stdout: '', stderr: 'Bootstrap failed: 5: Input/output error\nmore detail' };
    }
    if (cmd === 'launchctl') return { status: 0, stdout: '', stderr: '' };
    if (cmd === 'crontab' && args[0] === '-l') {
      return state.table === null ? { status: 1, stdout: '', stderr: 'crontab: no crontab for dev\n' } : { status: 0, stdout: state.table, stderr: '' };
    }
    if (cmd === 'crontab' && args[0] === '-') {
      state.table = opts.input;
      return { status: 0, stdout: '', stderr: '' };
    }
    throw new Error(`unexpected exec ${cmd} ${args.join(' ')}`);
  };
  return { exec, calls, state };
}

const BEGIN = '# >>> harness review (managed by harness install) >>>';
const END = '# <<< harness review <<<';
const MARKER = '<!-- managed by harness install: iteration review schedule -->';
const FOREIGN = ['MAILTO=dev', '15 3 * * * /usr/local/bin/backup --quiet   # nightly  ', '0 9 * * 1 /opt/retro/run.sh'];

(async () => {
  console.log('\nharness-bootstrap review: the schedule');
  const s = await import(pathToFileURL(MODULE).href);

  const setup = (extra = {}) => {
    const home = tmp('review-schedule-home-');
    const harnessHome = tmp('review-schedule-harness-');
    const shim = path.join(harnessHome, 'bin', 'harness');
    return { home, harnessHome, host: 'devbox', shim, dryRun: false, uid: 501, env: {}, loginShell: '/bin/test-login-sh', ...extra };
  };
  const plistOf = (home, kind) => path.join(home, 'Library', 'LaunchAgents', `local.harness.review-${kind}.plist`);

  await test('darwin install: both plists with the marker, calendars, Nice 19, environment; bootout then bootstrap per label', async () => {
    const rec = recorder();
    const a = setup({ platform: 'darwin', exec: rec.exec, env: { CLAUDE_CONFIG_DIR: '/tmp/cfg-dir', HOME: '/nowhere' } });
    const r = s.installSchedule(a);
    assert.strictEqual(r.lines[0], 'schedule devbox: darwin');
    const daily = fs.readFileSync(plistOf(a.home, 'daily'), 'utf8');
    const week = fs.readFileSync(plistOf(a.home, 'week'), 'utf8');
    for (const t of [daily, week]) {
      assert.ok(t.includes(MARKER), 'the marker comment');
      assert.ok(t.includes(`<key>HARNESS_HOME</key><string>${a.harnessHome}</string>`), 'HARNESS_HOME');
      assert.ok(t.includes('<key>CLAUDE_CONFIG_DIR</key><string>/tmp/cfg-dir</string>'), 'CLAUDE_CONFIG_DIR from env');
      assert.ok(!t.includes('CODEX_HOME'), 'CODEX_HOME not set in env');
      assert.ok(t.includes(`<key>PATH</key><string>/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:${path.dirname(a.shim)}</string>`), 'PATH with the shim dir');
    }
    assert.ok(daily.includes('<key>Label</key><string>local.harness.review-daily</string>'));
    assert.ok(daily.includes('<dict><key>Hour</key><integer>6</integer><key>Minute</key><integer>0</integer></dict>'), 'daily 06:00');
    assert.ok(daily.includes('<key>Nice</key><integer>19</integer>'));
    assert.ok(daily.includes('<key>LowPriorityIO</key><true/>'));
    assert.ok(daily.includes(`<string>${a.shim}</string>\n    <string>review</string>\n    <string>daily</string>`), 'ProgramArguments');
    assert.ok(daily.includes(path.join(a.harnessHome, 'logs', 'review-daily.log')));
    assert.ok(week.includes('<key>Label</key><string>local.harness.review-week</string>'));
    assert.ok(/<array>\s*<dict><key>Weekday<\/key><integer>1<\/integer><key>Hour<\/key><integer>9<\/integer><key>Minute<\/key><integer>0<\/integer><\/dict>\s*<dict><key>Weekday<\/key><integer>3<\/integer><key>Hour<\/key><integer>9<\/integer><key>Minute<\/key><integer>0<\/integer><\/dict>\s*<\/array>/.test(week), 'Monday and Wednesday 09:00');
    assert.ok(week.includes(path.join(a.harnessHome, 'logs', 'review-week.log')));
    assert.ok(fs.existsSync(path.join(a.harnessHome, 'logs')), 'the logs dir made');
    assert.deepStrictEqual(rec.calls.map((c) => [c.cmd, ...c.args]), [
      ['launchctl', 'bootout', 'gui/501/local.harness.review-daily'],
      ['launchctl', 'bootstrap', 'gui/501', plistOf(a.home, 'daily')],
      ['launchctl', 'bootout', 'gui/501/local.harness.review-week'],
      ['launchctl', 'bootstrap', 'gui/501', plistOf(a.home, 'week')],
    ]);
    assert.ok(!r.lines.some((l) => l.startsWith('FAIL')), r.lines.join('\n'));
    const plain = setup({ platform: 'darwin', exec: recorder().exec, env: {} });
    s.installSchedule(plain);
    assert.ok(!fs.readFileSync(plistOf(plain.home, 'daily'), 'utf8').includes('CLAUDE_CONFIG_DIR'), 'no CLAUDE_CONFIG_DIR when env has none');
  });

  await test('darwin second install with the same args: unchanged twice, no exec', async () => {
    const a = setup({ platform: 'darwin', exec: recorder().exec });
    s.installSchedule(a);
    const rec = recorder();
    const r = s.installSchedule({ ...a, exec: rec.exec });
    assert.deepStrictEqual(r.lines.slice(1), [`unchanged ${plistOf(a.home, 'daily')}`, `unchanged ${plistOf(a.home, 'week')}`]);
    assert.strictEqual(rec.calls.length, 0);
  });

  await test('darwin dry run: no file under HOME or harnessHome, no exec, every line a "would"', async () => {
    const rec = recorder();
    const a = setup({ platform: 'darwin', exec: rec.exec, dryRun: true });
    const r = s.installSchedule(a);
    assert.deepStrictEqual(filesUnder(a.home), []);
    assert.deepStrictEqual(fs.readdirSync(a.home), []);
    assert.deepStrictEqual(fs.readdirSync(a.harnessHome), []);
    assert.strictEqual(rec.calls.length, 0);
    assert.ok(r.lines.length > 1);
    for (const l of r.lines.slice(1)) assert.ok(l.startsWith('would '), l);
    assert.ok(r.lines.includes(`would write ${plistOf(a.home, 'daily')}`));
    assert.ok(r.lines.includes(`would run launchctl bootstrap gui/501 ${plistOf(a.home, 'week')}`));
    const rm = s.removeSchedule(a);
    assert.deepStrictEqual(rm.lines.slice(1), ['nothing to remove']);
  });

  await test('darwin week false: only the daily plist; a week plist from before is booted out and removed', async () => {
    const a = setup({ platform: 'darwin', exec: recorder().exec });
    s.installSchedule(a);
    assert.ok(fs.existsSync(plistOf(a.home, 'week')));
    const rec = recorder();
    const r = s.installSchedule({ ...a, week: false, exec: rec.exec });
    assert.ok(fs.existsSync(plistOf(a.home, 'daily')));
    assert.ok(!fs.existsSync(plistOf(a.home, 'week')), 'the old week plist is gone');
    assert.ok(r.lines.includes(`removed ${plistOf(a.home, 'week')}`), r.lines.join('\n'));
    assert.deepStrictEqual(rec.calls.map((c) => [c.cmd, ...c.args]), [['launchctl', 'bootout', 'gui/501/local.harness.review-week']]);
    const fresh = setup({ platform: 'darwin', exec: recorder().exec, week: false });
    s.installSchedule(fresh);
    assert.deepStrictEqual(fs.readdirSync(path.join(fresh.home, 'Library', 'LaunchAgents')), ['local.harness.review-daily.plist']);
  });

  await test('darwin bootstrap failing with status 5: a FAIL line, no throw, the plist still written', async () => {
    const rec = recorder({ bootstrapStatus: 5 });
    const a = setup({ platform: 'darwin', exec: rec.exec });
    const r = s.installSchedule(a);
    assert.ok(r.lines.includes('FAIL launchctl bootstrap local.harness.review-daily: Bootstrap failed: 5: Input/output error'), r.lines.join('\n'));
    assert.ok(r.lines.includes('FAIL launchctl bootstrap local.harness.review-week: Bootstrap failed: 5: Input/output error'));
    assert.ok(fs.existsSync(plistOf(a.home, 'daily')));
    assert.ok(fs.existsSync(plistOf(a.home, 'week')));
  });

  await test('darwin removeSchedule: both plists booted out and unlinked, a foreign plist kept', async () => {
    const a = setup({ platform: 'darwin', exec: recorder().exec });
    s.installSchedule(a);
    const foreign = path.join(a.home, 'Library', 'LaunchAgents', 'local.harness.retro-weekly.plist');
    fs.writeFileSync(foreign, 'foreign');
    const rec = recorder();
    const r = s.removeSchedule({ ...a, exec: rec.exec });
    assert.deepStrictEqual(r.lines.slice(1), [`removed ${plistOf(a.home, 'daily')}`, `removed ${plistOf(a.home, 'week')}`]);
    assert.deepStrictEqual(fs.readdirSync(path.join(a.home, 'Library', 'LaunchAgents')), ['local.harness.retro-weekly.plist']);
    assert.strictEqual(fs.readFileSync(foreign, 'utf8'), 'foreign');
    assert.deepStrictEqual(rec.calls.map((c) => c.args.join(' ')), ['bootout gui/501/local.harness.review-daily', 'bootout gui/501/local.harness.review-week']);
    assert.deepStrictEqual(s.removeSchedule({ ...a, exec: rec.exec }).lines.slice(1), ['nothing to remove']);
  });

  await test('linux install on 3 foreign lines: kept byte for byte, one block appended; idempotent; a new shim replaces the block in place', async () => {
    const table = `${FOREIGN.join('\n')}\n`;
    const rec = recorder({ table });
    const a = setup({ platform: 'linux', exec: rec.exec, week: true, env: { CODEX_HOME: '/tmp/codex home' } });
    const r = s.installSchedule(a);
    assert.strictEqual(r.lines[0], 'schedule devbox: linux');
    const rows = rec.state.table.split('\n');
    assert.deepStrictEqual(rows.slice(0, 3), FOREIGN, 'the foreign lines, in order');
    assert.strictEqual(rows[3], BEGIN);
    assert.strictEqual(rows.filter((l) => l === BEGIN).length, 1);
    const logs = path.join(a.harnessHome, 'logs');
    const envs = `PATH=/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:${path.dirname(a.shim)} HARNESS_HOME=${a.harnessHome} SHELL=/bin/test-login-sh CODEX_HOME='/tmp/codex home'`;
    assert.strictEqual(rows[4], `0 6 * * * mkdir -p ${logs} && ${envs} nice -n 19 ${a.shim} review daily >> ${logs}/review-daily.log 2>&1`);
    assert.strictEqual(rows[5], `0 9 * * 1,3 ${envs} ${a.shim} review week >> ${logs}/review-week.log 2>&1`);
    assert.strictEqual(rows[6], END);
    assert.strictEqual(rec.state.table.endsWith(`${END}\n`), true);
    assert.ok(r.lines.includes('wrote crontab block (4 lines)'), r.lines.join('\n'));

    const writes = () => rec.calls.filter((c) => c.cmd === 'crontab' && c.args[0] === '-').length;
    assert.strictEqual(writes(), 1);
    const again = s.installSchedule(a);
    assert.strictEqual(writes(), 1, 'a second install does not write');
    assert.ok(again.lines.includes('unchanged crontab'));

    rec.state.table += '30 4 * * * /usr/bin/after-block\n';
    const moved = { ...a, shim: path.join(a.harnessHome, 'bin2', 'harness') };
    s.installSchedule(moved);
    const after = rec.state.table.split('\n');
    assert.strictEqual(after.filter((l) => l === BEGIN).length, 1, 'one block, never two');
    assert.strictEqual(after.indexOf(BEGIN), 3, 'in place');
    assert.ok(after[4].includes(`${moved.shim} review daily`));
    assert.ok(!rec.state.table.includes(`${a.shim} review`), 'the old shim is gone');
    assert.strictEqual(after[7], '30 4 * * * /usr/bin/after-block', 'a line after the block stays after it');
    assert.deepStrictEqual(after.slice(0, 3), FOREIGN);

    const dry = recorder({ table });
    const d = s.installSchedule({ ...a, exec: dry.exec, dryRun: true });
    assert.deepStrictEqual(dry.calls.map((c) => [c.cmd, ...c.args]), [['crontab', '-l']], 'a dry run only reads');
    assert.deepStrictEqual(d.lines.slice(1), ['would write crontab block (4 lines)']);
  });

  await test('linux install with no crontab: the block alone, week off by default', async () => {
    const rec = recorder({ table: null });
    const a = setup({ platform: 'linux', exec: rec.exec });
    s.installSchedule(a);
    const rows = rec.state.table.split('\n');
    assert.deepStrictEqual([rows[0], rows[2], rows[3]], [BEGIN, END, '']);
    assert.ok(!rec.state.table.includes('review week'));
  });

  await test('linux removeSchedule: the block gone, foreign lines kept; an empty crontab is nothing to remove, no write', async () => {
    const rec = recorder({ table: `${FOREIGN.join('\n')}\n` });
    const a = setup({ platform: 'linux', exec: rec.exec, week: true });
    s.installSchedule(a);
    const r = s.removeSchedule(a);
    assert.strictEqual(rec.state.table, `${FOREIGN.join('\n')}\n`);
    assert.ok(r.lines.includes('removed crontab block'), r.lines.join('\n'));

    const empty = recorder({ table: null });
    const e = s.removeSchedule({ ...a, exec: empty.exec });
    assert.deepStrictEqual(e.lines.slice(1), ['nothing to remove']);
    assert.deepStrictEqual(empty.calls.map((c) => [c.cmd, ...c.args]), [['crontab', '-l']]);
  });

  await test('linux: an unreadable crontab or an unclosed block is a FAIL line and no write', async () => {
    const calls = [];
    const broken = (cmd, args) => {
      calls.push([cmd, ...args]);
      return { status: 1, stdout: '', stderr: 'crontab: permission denied\n' };
    };
    const a = setup({ platform: 'linux', exec: broken });
    assert.ok(s.installSchedule(a).lines.includes('FAIL crontab -l: crontab: permission denied'));
    assert.deepStrictEqual(calls, [['crontab', '-l']]);
    const rec = recorder({ table: `${FOREIGN[0]}\n${BEGIN}\n0 6 * * * x\n` });
    const r = s.installSchedule({ ...a, exec: rec.exec });
    assert.ok(r.lines.some((l) => l.startsWith('FAIL crontab:')), r.lines.join('\n'));
    assert.strictEqual(rec.calls.filter((c) => c.args[0] === '-').length, 0);
  });

  await test('win32: no write, no exec, schtasks lines', async () => {
    const rec = recorder();
    const a = setup({ platform: 'win32', exec: rec.exec, week: true });
    const r = s.installSchedule(a);
    assert.strictEqual(rec.calls.length, 0);
    assert.deepStrictEqual(fs.readdirSync(a.home), []);
    assert.deepStrictEqual(fs.readdirSync(a.harnessHome), []);
    assert.strictEqual(r.lines.length, 3);
    for (const l of r.lines.slice(1)) assert.ok(l.startsWith('schedule by hand: schtasks '), l);
    assert.ok(r.lines[1].includes('/SC DAILY /ST 06:00'));
    assert.ok(r.lines[2].includes('/SC WEEKLY /D MON,WED /ST 09:00'));
    const rm = s.removeSchedule(a);
    assert.strictEqual(rec.calls.length, 0);
    assert.ok(rm.lines.slice(1).every((l) => l.includes('schtasks')));
  });

  await test('quoting: a shim path with a space is quoted in the crontab and one ProgramArguments entry in the plist', async () => {
    const base = tmp('review-schedule-space-');
    const shim = path.join(base, 'my tools', 'harness');
    const rec = recorder({ table: null });
    const a = setup({ platform: 'linux', exec: rec.exec, shim, week: true });
    s.installSchedule(a);
    assert.ok(rec.state.table.includes(` nice -n 19 '${shim}' review daily >> `), rec.state.table);
    assert.ok(rec.state.table.includes(` '${shim}' review week >> `));
    assert.ok(rec.state.table.includes(`PATH='/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:${path.dirname(shim)}'`), 'the PATH value quoted, the name not');

    const d = setup({ platform: 'darwin', exec: recorder().exec, shim });
    s.installSchedule(d);
    const plist = fs.readFileSync(plistOf(d.home, 'daily'), 'utf8');
    const args = plist.slice(plist.indexOf('<key>ProgramArguments</key>'), plist.indexOf('</array>'));
    assert.deepStrictEqual([...args.matchAll(/<string>([^<]*)<\/string>/g)].map((m) => m[1]), [shim, 'review', 'daily']);
  });

  await test('PATH starts with the directories of claude and codex found on env.PATH; empty env.PATH starts at /usr/local/bin', async () => {
    const base = tmp('review-schedule-tools-');
    const decoy = path.join(base, 'decoy');
    const claudeDir = path.join(base, 'claude-bin');
    const codexDir = path.join(base, 'codex-bin');
    for (const d of [decoy, claudeDir, codexDir]) fs.mkdirSync(d);
    fs.writeFileSync(path.join(decoy, 'claude'), '#!/bin/sh\n', { mode: 0o644 });
    fs.mkdirSync(path.join(decoy, 'codex'));
    fs.writeFileSync(path.join(claudeDir, 'claude'), '#!/bin/sh\n', { mode: 0o755 });
    fs.writeFileSync(path.join(codexDir, 'codex'), '#!/bin/sh\n', { mode: 0o755 });
    fs.writeFileSync(path.join(codexDir, 'claude'), '#!/bin/sh\n', { mode: 0o755 });
    const envPath = [decoy, codexDir, claudeDir, '/usr/bin'].join(path.delimiter);
    const expected = (shim) => `${codexDir}:/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:${path.dirname(shim)}`;

    const d = setup({ platform: 'darwin', exec: recorder().exec, env: { PATH: envPath } });
    s.installSchedule(d);
    const plist = fs.readFileSync(plistOf(d.home, 'daily'), 'utf8');
    // codexDir holds both and comes first on env.PATH: one entry, no duplicate
    assert.ok(plist.includes(`<key>PATH</key><string>${expected(d.shim)}</string>`), plist);

    const envPath2 = [decoy, claudeDir, codexDir].join(path.delimiter);
    const both = `${claudeDir}:${codexDir}:/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin`;
    const d2 = setup({ platform: 'darwin', exec: recorder().exec, env: { PATH: envPath2 } });
    s.installSchedule(d2);
    assert.ok(fs.readFileSync(plistOf(d2.home, 'week'), 'utf8').includes(`<key>PATH</key><string>${both}:`), 'claude dir, then codex dir; the non-executable and directory decoys skipped');
    const rec = recorder({ table: null });
    s.installSchedule(setup({ platform: 'linux', exec: rec.exec, env: { PATH: envPath2 } }));
    assert.ok(rec.state.table.includes(` && PATH=${both}:`), rec.state.table);

    const empty = recorder({ table: null });
    const e = setup({ platform: 'linux', exec: empty.exec, env: { PATH: '' } });
    s.installSchedule(e);
    assert.ok(empty.state.table.includes(` && PATH=/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:${path.dirname(e.shim)} `), empty.state.table);
    const ed = setup({ platform: 'darwin', exec: recorder().exec, env: { PATH: '' } });
    s.installSchedule(ed);
    assert.ok(fs.readFileSync(plistOf(ed.home, 'daily'), 'utf8').includes('<key>PATH</key><string>/usr/local/bin:'));
  });

  await test('the default exec drops GIT_* and NODE_* from the child env and has a 30 s timeout', async () => {
    const src = fs.readFileSync(MODULE, 'utf8');
    assert.ok(/startsWith\('GIT_'\)/.test(src) && /startsWith\('NODE_'\)/.test(src));
    assert.ok(/EXEC_TIMEOUT_MS = 30_000/.test(src));
    assert.ok(/encoding: 'utf8'/.test(src));
    assert.strictEqual(typeof s.installSchedule, 'function');
    assert.strictEqual(typeof s.removeSchedule, 'function');
  });

  await test('SHELL: the login shell after HARNESS_HOME in the plist and the inline cron env, never a crontab SHELL= line; idempotent; quoted; absent when not absolute (DEC-76)', async () => {
    const shellKey = (v) => `<key>SHELL</key><string>${v}</string>`;
    const envDict = (t) => t.slice(t.indexOf('<key>EnvironmentVariables</key>'), t.indexOf('</dict>', t.indexOf('<key>EnvironmentVariables</key>')));
    const cronLines = (table) => table.split('\n').filter((l) => / review (daily|week) >> /.test(l));

    const d = setup({ platform: 'darwin', exec: recorder().exec, env: { CLAUDE_CONFIG_DIR: '/tmp/cfg-dir' } });
    s.installSchedule(d);
    for (const kind of ['daily', 'week']) {
      const t = fs.readFileSync(plistOf(d.home, kind), 'utf8');
      assert.ok(t.includes(`<key>HARNESS_HOME</key><string>${d.harnessHome}</string>${shellKey('/bin/test-login-sh')}<key>CLAUDE_CONFIG_DIR</key>`), `${kind}: SHELL right after HARNESS_HOME\n${t}`);
      assert.strictEqual(t.split('<key>SHELL</key>').length, 2, `${kind}: one SHELL key`);
    }
    const dRec = recorder();
    const dAgain = s.installSchedule({ ...d, exec: dRec.exec });
    assert.deepStrictEqual(dAgain.lines.slice(1), [`unchanged ${plistOf(d.home, 'daily')}`, `unchanged ${plistOf(d.home, 'week')}`]);
    assert.strictEqual(dRec.calls.length, 0, 'no write, no bootout or bootstrap');

    const rec = recorder({ table: `${FOREIGN.join('\n')}\n` });
    const l = setup({ platform: 'linux', exec: rec.exec, week: true, env: { CLAUDE_CONFIG_DIR: '/tmp/cfg-dir' } });
    s.installSchedule(l);
    const lines = cronLines(rec.state.table);
    assert.strictEqual(lines.length, 2);
    for (const line of lines) assert.ok(line.includes(` HARNESS_HOME=${l.harnessHome} SHELL=/bin/test-login-sh CLAUDE_CONFIG_DIR=/tmp/cfg-dir `), line);
    assert.ok(!rec.state.table.split('\n').some((row) => row.startsWith('SHELL=')), 'no crontab-level SHELL= line');
    const writes = () => rec.calls.filter((c) => c.cmd === 'crontab' && c.args[0] === '-').length;
    assert.strictEqual(writes(), 1);
    assert.ok(s.installSchedule(l).lines.includes('unchanged crontab'));
    assert.strictEqual(writes(), 1, 'a second install does not write');

    const spaced = '/opt/my shells/zsh';
    const sRec = recorder({ table: null });
    s.installSchedule(setup({ platform: 'linux', exec: sRec.exec, week: true, loginShell: spaced }));
    for (const line of cronLines(sRec.state.table)) assert.ok(line.includes(` SHELL='${spaced}' `), line);
    const sd = setup({ platform: 'darwin', exec: recorder().exec, loginShell: spaced });
    s.installSchedule(sd);
    const sdDict = envDict(fs.readFileSync(plistOf(sd.home, 'daily'), 'utf8'));
    assert.ok(sdDict.includes(shellKey(spaced)), sdDict);
    const amp = setup({ platform: 'darwin', exec: recorder().exec, loginShell: '/opt/a&b <c>/zsh' });
    s.installSchedule(amp);
    assert.ok(envDict(fs.readFileSync(plistOf(amp.home, 'daily'), 'utf8')).includes(shellKey('/opt/a&amp;b &lt;c&gt;/zsh')), 'xml-escaped');

    for (const loginShell of [null, '', 'zsh']) {
      const nr = recorder({ table: null });
      s.installSchedule(setup({ platform: 'linux', exec: nr.exec, week: true, loginShell }));
      assert.ok(!nr.state.table.includes('SHELL='), `${JSON.stringify(loginShell)}: no SHELL in the crontab\n${nr.state.table}`);
      const nd = setup({ platform: 'darwin', exec: recorder().exec, loginShell });
      s.installSchedule(nd);
      for (const kind of ['daily', 'week']) {
        assert.ok(!fs.readFileSync(plistOf(nd.home, kind), 'utf8').includes('<key>SHELL</key>'), `${JSON.stringify(loginShell)}: no SHELL in the ${kind} plist`);
      }
    }

    let real = null;
    try { real = os.userInfo().shell; } catch { real = null; }
    const usable = typeof real === 'string' && real !== '' && path.isAbsolute(real);
    const dr = recorder({ table: null });
    const da = setup({ platform: 'linux', exec: dr.exec });
    delete da.loginShell;
    s.installSchedule(da);
    const dd = setup({ platform: 'darwin', exec: recorder().exec });
    delete dd.loginShell;
    s.installSchedule(dd);
    const dPlist = fs.readFileSync(plistOf(dd.home, 'daily'), 'utf8');
    if (usable) {
      const q = /^[A-Za-z0-9_./:=@%+,-]+$/.test(real) ? real : `'${real.replace(/'/g, "'\\''")}'`;
      assert.ok(dr.state.table.includes(` SHELL=${q.replace(/%/g, '\\%')} `), dr.state.table);
      const xmlReal = real.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
      assert.ok(dPlist.includes(`<key>HARNESS_HOME</key><string>${dd.harnessHome}</string>${shellKey(xmlReal)}`), dPlist);
    } else {
      assert.ok(!dr.state.table.includes('SHELL='), dr.state.table);
      assert.ok(!dPlist.includes('<key>SHELL</key>'), dPlist);
    }
  });

  await test('no injected exec and a home that is not the account home: one SKIP line, nothing written or run', async () => {
    for (const platform of ['darwin', 'linux']) {
      const a = setup({ platform });
      delete a.exec;
      const i = s.installSchedule(a);
      assert.deepStrictEqual(i.lines, [`schedule devbox: ${platform}`, `SKIP ${a.home} is not the account home`]);
      assert.ok(!fs.existsSync(path.join(a.home, 'Library')), 'no plist written');
      const r = s.removeSchedule(a);
      assert.deepStrictEqual(r.lines, [`schedule devbox: ${platform}`, `SKIP ${a.home} is not the account home`]);
    }
  });

  for (const dir of cleanup.reverse()) fs.rmSync(dir, { recursive: true, force: true });
  console.log(`\nPassed: ${passed}`);
  console.log(`Failed: ${failed}`);
  process.exit(failed > 0 ? 1 : 0);
})();
