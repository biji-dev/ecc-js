// harness-bootstrap retro-weekly tests. Run: node --test scripts/lib/retro-weekly-core.test.mjs
// [M] mechanism (ships as-is): every test. Hermetic: the CLI tests run in temp directories -- a git
// repository with every GIT_* variable stripped, a harness home, a temp HOME and HARNESS_HOME, an empty
// projects dir, and a fake `claude` that records any call -- and never touch launchd, cron, the real
// home or the network.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { isoWeek } from '../../templates/scripts/lib/retro-core.mjs';
import {
  LABEL,
  SCHEMA2_WRITE,
  addRepo,
  assertWritable,
  emptyRegistry,
  harnessHomeDir,
  logColumns,
  parseArgs,
  planDirs,
  readRegistry,
  removeRepo,
  reposForHost,
  resolveRepo,
  retiredMessage,
  uninstallPlan,
} from './retro-weekly-core.mjs';

const CLI = fileURLToPath(new URL('../retro-weekly.mjs', import.meta.url));
const posixOnly = { skip: process.platform === 'win32' ? 'the fake claude needs a shebang' : false };
const RETIRED = ['--install', '--print-schedule', '--no-review', '--no-notify', '--budget', '--claude'];

const tempDirs = [];
function tmpDir(prefix) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}
process.on('exit', () => {
  for (const d of tempDirs) fs.rmSync(d, { recursive: true, force: true });
});

test('parseArgs takes one command and its options; --dry-run alone is a dry --run', () => {
  const a = parseArgs(['--register', 'repo', '--project', 'shop', '--log', 'docs/log.md', '--plans', 'a', '--plans', 'b/c']);
  assert.deepEqual([a.command, a.target, a.project, a.log, a.plans], ['register', 'repo', 'shop', 'docs/log.md', ['a', 'b/c']]);
  assert.deepEqual([parseArgs(['--dry-run']).command, parseArgs(['--dry-run']).dryRun], ['run', true]);
  assert.deepEqual([parseArgs(['--uninstall', '--dry-run']).command, parseArgs(['--uninstall', '--dry-run']).dryRun], ['uninstall', true]);
  assert.throws(() => parseArgs([]), /no command/);
  assert.throws(() => parseArgs(['--run', '--list']), /pick one command/);
  assert.throws(() => parseArgs(['--list', '--dry-run']), /--dry-run goes with --run or --uninstall/);
  assert.throws(() => parseArgs(['--run', '--log', 'x.md']), /go with --register/);
  assert.throws(() => parseArgs(['--register']), /--register needs a value/);
  assert.throws(() => parseArgs(['--register', 'r', '--log', '../outside.md']), /relative and inside the repository/);
  assert.throws(() => parseArgs(['--register', 'r', '--plans', '/abs']), /relative and inside the repository/);
  assert.throws(() => parseArgs(['--register', 'r', '--project', 'a b']), /bad project name/);
  assert.throws(() => parseArgs(['--run', '--everything']), /unknown option --everything/);
});

test('every retired flag throws, wherever it stands, with the line that says harness install schedules the iteration review', () => {
  for (const flag of RETIRED) {
    const message = `${flag} is retired in v14: harness install schedules the iteration review (learning.md > Schedule)`;
    assert.equal(retiredMessage(flag), message);
    assert.throws(() => parseArgs([flag]), (e) => e.message === message, flag);
    assert.throws(() => parseArgs(['--run', flag, '5']), (e) => e.message === message, `${flag} after --run`);
  }
});

test('the home is --home, else a set and non-empty HARNESS_HOME, else ~/.agents/harness', () => {
  assert.equal(harnessHomeDir('/given', { HARNESS_HOME: '/env' }, '/u'), path.resolve('/given'));
  assert.equal(harnessHomeDir(null, { HARNESS_HOME: '/env' }, '/u'), path.resolve('/env'));
  assert.equal(harnessHomeDir(null, { HARNESS_HOME: '' }, '/u'), path.resolve('/u/.agents/harness'));
  assert.equal(harnessHomeDir(null, {}, '/u'), path.resolve('/u/.agents/harness'));
});

test('the registry adds, replaces by path and removes by path or project; another path cannot take a project name', () => {
  let reg = addRepo(emptyRegistry(), { path: '/r/a', project: 'a', log: null, followUps: null, plans: [] });
  assert.deepEqual(reg.repos, [{ path: '/r/a', project: 'a' }]);
  reg = addRepo(reg, { path: '/r/b', project: 'b', log: 'docs/log.md' });
  reg = addRepo(reg, { path: '/r/a', project: 'a', plans: ['plans'] });
  assert.deepEqual(reg.repos, [{ path: '/r/a', project: 'a', plans: ['plans'] }, { path: '/r/b', project: 'b', log: 'docs/log.md' }]);
  assert.throws(() => addRepo(reg, { path: '/other/a', project: 'a' }), /project "a" is \/r\/a; pass --project/);
  assert.deepEqual(removeRepo(reg, 'b').repos.map((x) => x.project), ['a']);
  assert.deepEqual(removeRepo(reg, '/r/a').repos.map((x) => x.project), ['b']);
  assert.throws(() => removeRepo(reg, 'c'), /not registered: c/);
  assert.deepEqual(readRegistry(JSON.stringify(reg)), reg);
  assert.throws(() => readRegistry('{'), /not JSON/);
  assert.throws(() => readRegistry('{"schema":1,"repos":[{"path":"/x","project":"../x"}]}'), /schema 1 or 2/);
});

test('a schema 2 registry reads with every key it does not use kept; schema 3 or no repos list throws', () => {
  const two = { schema: 2, generated: 'by harness install', repos: [{ path: '/r/shop', project: 'shop', home: 'alpha', extra: { kept: true } }, { path: '/r/ledger', project: 'ledger', home: 'beta' }] };
  assert.deepEqual(readRegistry(JSON.stringify(two)), two);
  assert.throws(() => readRegistry('{"schema":3,"repos":[]}'), /schema 1 or 2/);
  assert.throws(() => readRegistry('{"schema":2}'), /schema 1 or 2/);
  assert.throws(() => readRegistry('{"schema":2,"repos":{}}'), /schema 1 or 2/);
});

test('reposForHost: schema 2 keeps the entries whose home is this host, and none without a host; schema 1 keeps every entry', () => {
  const two = { schema: 2, repos: [{ path: '/r/shop', project: 'shop', home: 'alpha' }, { path: '/r/ledger', project: 'ledger', home: 'beta' }, { path: '/r/x', project: 'x' }] };
  assert.deepEqual(reposForHost(two, 'alpha').map((x) => x.project), ['shop']);
  assert.deepEqual(reposForHost(two, 'beta').map((x) => x.project), ['ledger']);
  assert.deepEqual(reposForHost(two, 'gamma'), []);
  assert.deepEqual(reposForHost(two, null), []);
  const one = { schema: 1, repos: [{ path: '/r/shop', project: 'shop', home: 'beta' }, { path: '/r/ledger', project: 'ledger' }] };
  assert.deepEqual(reposForHost(one, 'alpha').map((x) => x.project), ['shop', 'ledger']);
  assert.deepEqual(reposForHost(one, null).map((x) => x.project), ['shop', 'ledger']);
});

test('a schema 2 registry is harness install\'s: adding or removing an entry throws, a schema 1 one does not', () => {
  const two = { schema: 2, repos: [{ path: '/r/shop', project: 'shop', home: 'alpha' }] };
  assert.equal(SCHEMA2_WRITE, 'repos.json is schema 2: harness migrate --apply registers a repository');
  assert.throws(() => assertWritable(two), (e) => e.message === SCHEMA2_WRITE);
  assert.throws(() => addRepo(two, { path: '/r/ledger', project: 'ledger' }), (e) => e.message === SCHEMA2_WRITE);
  assert.throws(() => removeRepo(two, 'shop'), (e) => e.message === SCHEMA2_WRITE);
  assert.doesNotThrow(() => assertWritable(emptyRegistry()));
});

test('uninstallPlan: macOS boots the LaunchAgent out and removes its plist and the copy; Linux and Windows remove the copy and say the rest goes by hand; retro/ stays', () => {
  const mac = uninstallPlan({ platform: 'darwin', home: '/h', homedir: '/u', uid: 501 });
  assert.deepEqual(mac, {
    bootout: ['bootout', `gui/501/${LABEL}`],
    remove: [path.join('/u', 'Library', 'LaunchAgents', 'local.harness.retro-weekly.plist'), path.join('/h', 'retro-weekly')],
    keep: path.join('/h', 'retro'),
    manual: null,
  });
  const linux = uninstallPlan({ platform: 'linux', home: '/h', homedir: '/u' });
  assert.deepEqual([linux.bootout, linux.remove, linux.keep], [null, [path.join('/h', 'retro-weekly')], path.join('/h', 'retro')]);
  assert.match(linux.manual, /crontab line .* is removed by hand \(or by harness install\)/);
  const win = uninstallPlan({ platform: 'win32', home: '/h', homedir: '/u' });
  assert.equal(win.bootout, null);
  assert.match(win.manual, /scheduled task harness-retro-weekly is removed by hand \(or by harness install\)/);
});

test('planDirs is the fewest directories holding every state and steps file; a file at the top wins', () => {
  const tracked = ['docs/plans/active/EP-1.state.md', 'docs/plans/active/EP-1.steps.jsonl', 'docs/plans/archive/old/EP-0.state.md', 'docs/plans/archive/EP-x.state.md', 'src/a.ts'];
  assert.deepEqual(planDirs(tracked), ['docs/plans/active', 'docs/plans/archive']);
  assert.deepEqual(planDirs(['x.state.md', 'docs/y.state.md']), ['.']);
  assert.deepEqual(planDirs(['src/a.ts']), []);
});

test('resolveRepo: the registry entry, then the manifest role, then a tracked candidate, and says which', () => {
  const tracked = ['docs/harness-log.md', 'docs/follow-ups.md', 'docs/harness/log.md', 'plans/U-1.state.md'];
  const manifest = { roles: { log: 'harness/log.md', 'follow-ups': '../../etc/passwd' } };
  assert.deepEqual(resolveRepo({ path: '/r', project: 'r' }, { manifest, tracked }), {
    path: '/r',
    project: 'r',
    log: 'harness/log.md',
    followUps: 'docs/follow-ups.md',
    plans: ['plans'],
    from: { log: 'manifest', followUps: 'found', plans: 'found' },
  });
  const own = resolveRepo({ path: '/r', project: 'r', log: 'mine.md', followUps: 'fu.md', plans: ['p'] }, { manifest, tracked });
  assert.deepEqual([own.log, own.followUps, own.plans, own.from], ['mine.md', 'fu.md', ['p'], { log: 'registry', followUps: 'registry', plans: 'registry' }]);
  // The first candidate the repository tracks, in LOG_CANDIDATES order.
  assert.equal(resolveRepo({ path: '/r', project: 'r' }, { tracked }).log, 'docs/harness/log.md');
  const bare = resolveRepo({ path: '/r', project: 'r' }, {});
  assert.deepEqual([bare.log, bare.followUps, bare.plans, bare.from], [null, null, [], { log: 'none', followUps: 'none', plans: 'none' }]);
});

test('--follow-ups repeats like --plans: each value is kept, in order, and each stays inside the repository', () => {
  const a = parseArgs(['--register', 'r', '--follow-ups', 'a.md', '--follow-ups', 'b/*.md']);
  assert.deepEqual(a.followUps, ['a.md', 'b/*.md'], 'a second --follow-ups adds to the first');
  assert.deepEqual(parseArgs(['--register', 'r']).followUps, [], 'no --follow-ups is an empty list');
  assert.throws(() => parseArgs(['--register', 'r', '--follow-ups', 'a.md', '--follow-ups', '../x']), /relative and inside the repository/);
  assert.throws(() => parseArgs(['--register', 'r', '--follow-ups', '/abs/*.md']), /relative and inside the repository/);
  assert.throws(() => parseArgs(['--run', '--follow-ups', 'a.md']), /go with --register/, 'a list counts as a register-only option');
  assert.deepEqual(addRepo(emptyRegistry(), { path: '/r/a', project: 'a', followUps: [] }).repos, [{ path: '/r/a', project: 'a' }], 'an empty list is not stored');
  assert.deepEqual(addRepo(emptyRegistry(), { path: '/r/a', project: 'a', followUps: ['a.md', 'b/*.md'] }).repos[0].followUps, ['a.md', 'b/*.md']);
});

test('resolveRepo takes follow-ups as a list from the entry or a manifest role, an older registry\'s string as it is, and drops a role with an unsafe entry', () => {
  const tracked = ['docs/follow-ups.md'];
  const list = resolveRepo({ path: '/r', project: 'r', followUps: ['a.md', 'b/*.md'] }, { tracked });
  assert.deepEqual([list.followUps, list.from.followUps], [['a.md', 'b/*.md'], 'registry'], 'a list in the registry entry is returned as given');
  const old = resolveRepo({ path: '/r', project: 'r', followUps: 'old.md' }, { tracked });
  assert.deepEqual([old.followUps, old.from.followUps], ['old.md', 'registry'], "an older registry's string still works");
  const role = resolveRepo({ path: '/r', project: 'r' }, { manifest: { roles: { 'follow-ups': ['docs/fu/drops.md', 'docs/fu/batches/*.md'] } }, tracked });
  assert.deepEqual([role.followUps, role.from.followUps], [['docs/fu/drops.md', 'docs/fu/batches/*.md'], 'manifest'], 'a list role is returned as given');
  const unsafe = resolveRepo({ path: '/r', project: 'r' }, { manifest: { roles: { 'follow-ups': ['docs/fu/drops.md', '../../etc/passwd'] } }, tracked });
  assert.deepEqual([unsafe.followUps, unsafe.from.followUps], ['docs/follow-ups.md', 'found'], 'one unsafe entry drops the whole role');
  const mixed = resolveRepo({ path: '/r', project: 'r' }, { manifest: { roles: { 'follow-ups': ['docs/fu/drops.md', 7] } }, tracked });
  assert.equal(mixed.from.followUps, 'found', 'a role entry that is not a string drops the role');
  const empty = resolveRepo({ path: '/r', project: 'r', followUps: [] }, { tracked });
  assert.deepEqual([empty.followUps, empty.from.followUps], ['docs/follow-ups.md', 'found'], 'an empty list is no value');
});

test('logColumns reads a log that says Task and never Unit by its Task column, and leaves every other log alone', () => {
  const head = (cols) => `| ${cols.join(' | ')} |\n|${cols.map(() => '---').join('|')}|\n| x |`;
  assert.equal(logColumns(head(['Task', 'Sz', 'Elapsed'])).unit, 'task');
  assert.equal(logColumns(head(['Unit · Mode · Type · Tier', 'Elapsed', 'Task notes'])).unit, 'unit');
  assert.equal(logColumns('no table').unit, 'unit');
  assert.equal(logColumns(head(['Task', 'Sz', 'Elapsed'])).elapsed, 'elapsed');
});

test('parseArgs reads --codex-home like --config-dir: a value is needed, and the default is none', () => {
  assert.equal(parseArgs(['--run']).codexHome, null);
  assert.equal(parseArgs(['--run', '--codex-home', '/x/codex']).codexHome, '/x/codex');
  assert.equal(parseArgs(['--run', '--config-dir', '/x/config']).configDir, '/x/config');
  assert.throws(() => parseArgs(['--run', '--codex-home']), /--codex-home needs a value/);
});

// ---- the CLI, in temp directories

function cleanEnv(extra = {}) {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith('GIT_')) delete env[k];
  delete env.CLAUDE_CONFIG_DIR; // the owner's, not the test's: a test that wants one passes it in `extra`
  delete env.CODEX_HOME; // likewise
  return { ...env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1', HOME: tmpDir('retro-weekly-home-'), HARNESS_HOME: tmpDir('retro-weekly-hh-'), ...extra };
}

/** A git repository named `name` with one committed harness log row. */
function makeRepo(name) {
  const repo = path.join(tmpDir('retro-weekly-repo-'), name);
  fs.mkdirSync(path.join(repo, 'docs', 'harness'), { recursive: true });
  const day = new Date(Date.now() - 2 * 86_400_000).toISOString();
  const git = (...args) => {
    const r = spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], {
      cwd: repo,
      env: cleanEnv({ GIT_AUTHOR_DATE: day, GIT_COMMITTER_DATE: day }),
      encoding: 'utf8',
    });
    assert.equal(r.status, 0, r.stderr);
  };
  git('init', '-q', '-b', 'main');
  fs.writeFileSync(
    path.join(repo, 'docs', 'harness', 'log.md'),
    '| Unit · Mode · Type · Tier | Elapsed (work) | Owner wait | Defects | Cost | ★ Missed by harness | Friction |\n|---|---|---|---|---|---|---|\n| EP-1 · plan · Code · Full | 60m | 10m | 0/1 | Cost $5 | a gate passed having run nothing | stale env |\n',
  );
  git('add', '.');
  git('commit', '-q', '-m', 'log');
  return repo;
}

function fixture() {
  const repo = makeRepo('shop');
  const home = tmpDir('retro-weekly-harness-');
  const projects = tmpDir('retro-weekly-projects-');
  const bin = tmpDir('retro-weekly-bin-');
  const claude = path.join(bin, 'claude');
  fs.writeFileSync(claude, ['#!/usr/bin/env node', "require('fs').writeFileSync(process.env.FAKE_CLAUDE_LOG, JSON.stringify(process.argv.slice(2)));"].join('\n'));
  fs.chmodSync(claude, 0o755);
  return { repo, home, projects, bin, calls: path.join(bin, 'calls.json') };
}

function cli(f, args, extra = {}) {
  return spawnSync(process.execPath, [CLI, ...args, '--home', f.home], { encoding: 'utf8', env: cleanEnv({ FAKE_CLAUDE_LOG: f.calls, ...extra }) });
}

const writeJson = (file, value) => fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);

test('the CLI registers a repository, lists it resolved, and its dry run names the sources and targets and writes nothing', () => {
  const f = fixture();
  const reg = cli(f, ['--register', f.repo]);
  assert.equal(reg.status, 0, reg.stderr);
  assert.match(reg.stdout, /^registered shop {2}.*\/shop\n {2}log docs\/harness\/log\.md \(found\) · follow-ups none · plans none$/m);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(f.home, 'repos.json'), 'utf8')).repos, [{ path: f.repo, project: 'shop' }]);
  assert.match(cli(f, ['--list']).stdout, /^shop {2}.*\/shop\n {2}log docs\/harness\/log\.md \(found\)/m);
  const before = fs.readdirSync(f.home);
  const dry = cli(f, ['--dry-run']);
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /^retro-weekly dry run — \d{4}-W\d{2}; writes nothing$/m);
  assert.match(dry.stdout, /^ {4}log docs\/harness\/log\.md \(found\) · follow-ups none · plans none$/m);
  assert.match(dry.stdout, /^ {4}export → .*\/retro\/shop\/retro-\d{4}-W\d{2}\.\{json,md\}$/m);
  assert.doesNotMatch(dry.stdout, /review|PROMPT|claude/i);
  assert.deepEqual(fs.readdirSync(f.home), before);
});

test('the CLI registers a list of follow-ups and describes it joined; the registry keeps the list', () => {
  const f = fixture();
  const reg = cli(f, ['--register', f.repo, '--follow-ups', 'a.md', '--follow-ups', 'b/*.md']);
  assert.equal(reg.status, 0, reg.stderr);
  assert.match(reg.stdout, /follow-ups a\.md, b\/\*\.md \(registry\)/, 'describe prints the list joined by ", "');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(f.home, 'repos.json'), 'utf8')).repos[0].followUps, ['a.md', 'b/*.md']);
  assert.match(cli(f, ['--list']).stdout, /follow-ups a\.md, b\/\*\.md \(registry\)/);
  const bad = cli(f, ['--register', f.repo, '--follow-ups', '../x']);
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /relative and inside the repository/);
});

test('a run exports the digest and data, logs the run with no review, and never calls claude', posixOnly, () => {
  const f = fixture();
  assert.equal(cli(f, ['--register', f.repo]).status, 0);
  const res = cli(f, ['--run', '--projects-dir', f.projects], { PATH: [f.bin, process.env.PATH].join(path.delimiter) });
  assert.equal(res.status, 0, res.stdout + res.stderr);
  const week = isoWeek(Date.now());
  const retro = path.join(f.home, 'retro');
  assert.deepEqual(fs.readdirSync(retro).sort(), ['shop', 'weekly-log.jsonl']);
  assert.deepEqual(fs.readdirSync(path.join(retro, 'shop')).sort(), [`retro-${week}.json`, `retro-${week}.md`]);
  assert.match(fs.readFileSync(path.join(retro, 'shop', `retro-${week}.md`), 'utf8'), /^- EP-1: a gate passed having run nothing$/m);
  const lines = fs.readFileSync(path.join(retro, 'weekly-log.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines.length, 1);
  assert.deepEqual(Object.keys(lines[0]).sort(), ['exported', 'failed', 't', 'week']);
  assert.deepEqual([lines[0].week, lines[0].exported, lines[0].failed], [week, ['shop'], []]);
  assert.match(res.stdout, /^exported shop: shop\/retro-\d{4}-W\d{2}\.md \(1 units, 0 sessions\)$/m);
  assert.doesNotMatch(res.stdout, /review/i);
  assert.equal(fs.existsSync(f.calls), false, 'nothing calls claude');
});

test('a failed export is logged, the others still run, and the run exits 1', () => {
  const f = fixture();
  const ledger = makeRepo('ledger');
  assert.equal(cli(f, ['--register', ledger]).status, 0);
  assert.equal(cli(f, ['--register', f.repo]).status, 0);
  fs.rmSync(ledger, { recursive: true, force: true });
  const res = cli(f, ['--run', '--projects-dir', f.projects]);
  assert.equal(res.status, 1, res.stdout + res.stderr);
  assert.match(res.stdout, /^FAILED ledger: /m);
  assert.match(res.stdout, /^exported shop: /m);
  const retro = path.join(f.home, 'retro');
  assert.equal(fs.readdirSync(path.join(retro, 'shop')).length, 2);
  assert.equal(fs.existsSync(path.join(retro, 'ledger')), false);
  const line = JSON.parse(fs.readFileSync(path.join(retro, 'weekly-log.jsonl'), 'utf8').trim());
  assert.deepEqual([line.exported, line.failed.map((x) => x.project), typeof line.failed[0].error, 'review' in line], [['shop'], ['ledger'], 'string', false]);
});

test('a retired flag exits 2 with the retired line then the usage; --uninstall --dry-run writes nothing; bad input exits 2', () => {
  const f = fixture();
  for (const flag of RETIRED) {
    const res = cli(f, flag === '--budget' || flag === '--claude' ? ['--run', flag, '5'] : [flag]);
    assert.equal(res.status, 2, flag);
    const [first, second] = res.stderr.split('\n');
    assert.equal(first, `retro-weekly: ${flag} is retired in v14: harness install schedules the iteration review (learning.md > Schedule)`);
    assert.match(second, /^usage: node scripts\/retro-weekly\.mjs /);
  }
  const dry = cli(f, ['--uninstall', '--dry-run']);
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /^uninstall dry run; writes nothing$/m);
  assert.ok(dry.stdout.includes(path.join(f.home, 'retro-weekly')), dry.stdout);
  assert.ok(dry.stdout.includes(`keep ${path.join(f.home, 'retro')}`), dry.stdout);
  assert.deepEqual(fs.readdirSync(f.home), []);
  const bad = cli(f, ['--unregister', 'nobody']);
  assert.equal(bad.status, 2);
  assert.match(bad.stderr, /not registered/);
  assert.equal(cli(f, ['--frobnicate']).status, 2);
});

test('on a schema 2 registry the CLI runs, lists and dry-runs only this host\'s entries, refuses to register or unregister, and says so without host.json', () => {
  const f = fixture();
  const ledger = makeRepo('ledger');
  const registry = { schema: 2, repos: [{ path: f.repo, project: 'shop', home: 'alpha', extra: 1 }, { path: ledger, project: 'ledger', home: 'beta' }] };
  const reposFile = path.join(f.home, 'repos.json');
  writeJson(reposFile, registry);
  writeJson(path.join(f.home, 'host.json'), { schema: 1, host: 'alpha' });
  const text = fs.readFileSync(reposFile, 'utf8');
  const list = cli(f, ['--list']);
  assert.equal(list.status, 0, list.stderr);
  assert.match(list.stdout, /^shop {2}/m);
  assert.doesNotMatch(list.stdout, /ledger/);
  const dry = cli(f, ['--dry-run']);
  assert.match(dry.stdout, /^repositories \(1\):$/m);
  assert.doesNotMatch(dry.stdout, /ledger/);
  const res = cli(f, ['--run', '--projects-dir', f.projects]);
  assert.equal(res.status, 0, res.stdout + res.stderr);
  assert.deepEqual(fs.readdirSync(path.join(f.home, 'retro')).sort(), ['shop', 'weekly-log.jsonl']);
  for (const args of [['--register', ledger], ['--unregister', 'shop']]) {
    const refused = cli(f, args);
    assert.equal(refused.status, 2, args.join(' '));
    assert.equal(refused.stderr.split('\n')[0], 'retro-weekly: repos.json is schema 2: harness migrate --apply registers a repository');
    assert.equal(fs.readFileSync(reposFile, 'utf8'), text, 'the registry is untouched');
  }
  fs.rmSync(path.join(f.home, 'host.json'));
  const none = cli(f, ['--list']);
  assert.equal(none.status, 0, none.stderr);
  assert.equal(none.stdout, 'host.json missing or unreadable: no home host to match (schema 2)\nno repositories registered\n');
  assert.match(cli(f, ['--dry-run']).stdout, /^host\.json missing or unreadable: no home host to match \(schema 2\)\nrepositories \(0\):$/m);
});

test('CLAUDE_CONFIG_DIR is where the transcripts are read, and --config-dir over the environment; empty or unset, it is ~/.claude', posixOnly, () => {
  const f = fixture();
  assert.equal(cli(f, ['--register', f.repo]).status, 0);
  const config = tmpDir('retro-weekly-config-');
  const dir = path.join(config, 'projects', f.repo.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 's1.jsonl'), `${JSON.stringify({ type: 'user', cwd: f.repo, timestamp: new Date().toISOString() })}\n`);
  const sessions = (args, extra) => /exported shop: .* \(\d+ units, (\d+) sessions\)/.exec(cli(f, ['--run', ...args], extra).stdout)?.[1];
  assert.equal(sessions([], { CLAUDE_CONFIG_DIR: config }), '1');
  assert.equal(sessions([], { CLAUDE_CONFIG_DIR: '' }), '0');
  assert.equal(sessions([], {}), '0');
  assert.equal(sessions(['--config-dir', config], { CLAUDE_CONFIG_DIR: '' }), '1', 'the option over the environment');
});

test('CODEX_HOME is where the Codex host\'s threads are read, and --codex-home over the environment; with neither, they are not', posixOnly, () => {
  const f = fixture();
  assert.equal(cli(f, ['--register', f.repo]).status, 0);
  const codex = tmpDir('retro-weekly-codex-');
  const day = path.join(codex, 'sessions', '2026', '10', '23');
  fs.mkdirSync(day, { recursive: true });
  const at = new Date().toISOString();
  const line = (type, payload) => JSON.stringify({ timestamp: at, type, payload });
  fs.writeFileSync(
    path.join(day, 'rollout-2026-10-23T17-00-00-th-1.jsonl'),
    `${[line('session_meta', { id: 'th-1', session_id: 'th-1', cwd: f.repo, originator: 'Codex Desktop', source: 'vscode' }), line('event_msg', { type: 'task_started' })].join('\n')}\n`,
  );
  // what the export wrote: the Codex threads it read
  const counted = (args, extra) => {
    const res = cli(f, ['--run', ...args], extra);
    assert.equal(res.status, 0, res.stderr);
    const file = fs.readdirSync(path.join(f.home, 'retro', 'shop')).find((n) => /^retro-.*\.json$/.test(n));
    return JSON.parse(fs.readFileSync(path.join(f.home, 'retro', 'shop', file), 'utf8')).sources.codexSessions;
  };
  assert.equal(counted([], { CODEX_HOME: codex }), 1);
  assert.equal(counted(['--codex-home', codex], { CODEX_HOME: '' }), 1, 'the option over the environment');
  assert.equal(counted([], { CODEX_HOME: '' }), 0);
  assert.equal(counted([], {}), 0);
});
