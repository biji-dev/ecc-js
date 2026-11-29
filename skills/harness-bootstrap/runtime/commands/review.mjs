// harness review (harness v14, slice S1): the iteration review. [M] mechanism (ships as-is).
/**
 *   harness review daily    [--date D] [--project P | --repo PATH] [--no-repo-copy] [--no-due] [--no-backfill] [--dry-run]
 *   harness review backfill [--days N] [--project P | --repo PATH] [--force] [--dry-run]
 *   harness review week     [--days N] [--dry-run]
 *   harness review deep     <project|all> [--since D] [--yes] [--dry-run]
 *   harness review unit     <id> [--repo PATH]
 *   harness review note     [--project P | --repo PATH] [--date D] [--json]
 *   harness review export   [--days N] [--json]
 *
 * daily scores one local day (yesterday by default) for every repository of this host in
 * $HARNESS_HOME/repos.json, or the one named, and writes daily/<project>/<date>.{json,md} under the
 * harness home, plus a copy in the repository's .agents/harness/daily/ only when git says that path is
 * ignored there (--no-repo-copy: none). It prints one line per repository, then the host summary. A
 * repository's .agents/harness.json gives its measure config; its ready rows come from
 * `harness due --json` run in it, null while that command is a stub or fails (--no-due: never run).
 * A repository with no note under the harness home yet gets the 14 days before the date backfilled
 * first, so the judge has a baseline on day one (--no-backfill: none). backfill does the same for the last N days (default 14), oldest first, writing only under the harness
 * home, with ready rows null (today's rows say nothing about a past day). week gathers every host's
 * notes (ssh, each host's `review export`) and writes weekly/<YYYY-Www>-<mon|mid>.md; deep prints its
 * plan and runs only with --yes, writing deep/<until>-<target>.md; unit explains one unit; note prints a
 * stored note (the latest without --date); export prints this host's notes as JSON lines, for week.
 *
 * exit: 0; 1 when a repository or a week or deep run failed (a FAIL line: for week and deep, no
 * synthesis text, or another run holds the work dir), there is no note, or a run could not start; 2 for
 * a usage error (one line and the usage on stderr).
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { loadBindings } from '../lib/bindings.mjs';
import { backfill } from '../review/backfill.mjs';
import { dayWindow, resolveHost, runDaily, selectRepos, yesterday } from '../review/daily.mjs';
import { runDeep } from '../review/deep.mjs';
import { exportNotes } from '../review/export.mjs';
import { unitReport } from '../review/unit.mjs';
import { defaultExec, runWeek } from '../review/week.mjs';

const USAGE = [
  'usage: harness review daily    [--date D] [--project P | --repo PATH] [--no-repo-copy] [--no-due] [--no-backfill] [--dry-run]',
  '       harness review backfill [--days N] [--project P | --repo PATH] [--force] [--dry-run]',
  '       harness review week     [--days N] [--dry-run]',
  '       harness review deep     <project|all> [--since D] [--yes] [--dry-run]',
  '       harness review unit     <id> [--repo PATH]',
  '       harness review note     [--project P | --repo PATH] [--date D] [--json]',
  '       harness review export   [--days N] [--json]',
].join('\n');

// each subcommand: its options and how many positional arguments it takes
const SUBS = {
  daily: { opts: ['date', 'project', 'repo', 'no-repo-copy', 'no-due', 'no-backfill', 'dry-run'], args: 0 },
  backfill: { opts: ['days', 'project', 'repo', 'force', 'dry-run'], args: 0 },
  week: { opts: ['days', 'dry-run'], args: 0 },
  deep: { opts: ['since', 'yes', 'dry-run'], args: 1 },
  unit: { opts: ['repo'], args: 1 },
  note: { opts: ['project', 'repo', 'date', 'json'], args: 0 },
  export: { opts: ['days', 'json'], args: 0 },
};
const VALUE_OPTS = new Set(['date', 'project', 'repo', 'days', 'since']);
const CFG_KEYS = ['mainline', 'registry', 'idPattern', 'budgets', 'paths', 'dirs', 'log'];
const PROJECT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const DATE_FILE_RE = /^(\d{4}-\d{2}-\d{2})\.json$/;
const DUE_TIMEOUT_MS = 30_000;
const FIRST_RUN_DAYS = 14;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const firstLine = (s) => String(s ?? '').split('\n')[0];

class UsageError extends Error {}

/** argv -> { sub, opts, args }; a UsageError for anything the subcommand does not take. */
export function parseArgs(argv) {
  const [sub, ...rest] = argv;
  if (!Object.prototype.hasOwnProperty.call(SUBS, sub ?? '')) throw new UsageError(sub === undefined ? 'no subcommand' : `unknown subcommand ${JSON.stringify(sub)}`);
  const opts = {};
  const args = [];
  for (let i = 0; i < rest.length; i += 1) {
    const a = rest[i];
    if (!a.startsWith('--')) {
      args.push(a);
      continue;
    }
    const name = a.slice(2);
    if (!SUBS[sub].opts.includes(name)) throw new UsageError(`${sub}: unknown option ${a}`);
    if (VALUE_OPTS.has(name)) {
      if (i + 1 >= rest.length || rest[i + 1].startsWith('--')) throw new UsageError(`${sub}: ${a} needs a value`);
      i += 1;
      opts[name] = rest[i];
    } else opts[name] = true;
  }
  if (args.length !== SUBS[sub].args) throw new UsageError(`${sub}: takes ${SUBS[sub].args || 'no'} argument${SUBS[sub].args === 1 ? '' : 's'}, got ${args.length}`);
  if (opts.repo !== undefined && opts.project !== undefined) throw new UsageError(`${sub}: --repo and --project together`);
  return { sub, opts, args };
}

function dateOpt(opts) {
  if (opts.date === undefined) return undefined;
  try {
    dayWindow(opts.date);
  } catch {
    throw new UsageError(`--date must be a YYYY-MM-DD date, got ${JSON.stringify(opts.date)}`);
  }
  return opts.date;
}

function daysOpt(opts, fallback, max) {
  if (opts.days === undefined) return fallback;
  const n = Number(opts.days);
  if (!Number.isInteger(n) || n < 1 || n > max) throw new UsageError(`--days must be a whole number 1..${max}, got ${JSON.stringify(opts.days)}`);
  return n;
}

/** The repository's measure config from its .agents/harness.json, and its project name; warnings once each. */
export function repoConfig(top, warnings = new Set()) {
  const r = loadBindings({ cwd: top, ref: '', file: process.env.HARNESS_BINDINGS === 'off' ? 'off' : '' });
  for (const e of r.errors.slice(0, 1)) warnings.add(`WARN bindings: ${firstLine(e)}`);
  const data = isObj(r.data) ? r.data : {};
  const cfg = {};
  for (const k of CFG_KEYS) if (data[k] !== undefined) cfg[k] = data[k];
  const live = isObj(data.bindings) && isObj(data.bindings['harness-due-core']) ? data.bindings['harness-due-core'].LIVE_REF : undefined;
  if (typeof live === 'string' && live) cfg.liveRef = live;
  return { cfg, project: typeof data.project === 'string' && PROJECT_RE.test(data.project) ? data.project : null };
}

/**
 * readyRows of `harness due --json` run in `top` with this runtime: an integer >= 0, or null when the
 * command is a stub (exit 3), fails, times out or prints no readyRows. `harness due` prints readyRows as
 * `{ ready, ids }` (readyProductRows); a bare integer is read too.
 */
export function readyRowsOf(runtimeDir, top) {
  const r = spawnSync(process.execPath, [path.join(runtimeDir, 'runtime', 'harness.mjs'), 'due', '--json'], {
    cwd: top, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: DUE_TIMEOUT_MS,
  });
  if (r.error || r.status !== 0) return null;
  try {
    const raw = JSON.parse(r.stdout)?.readyRows;
    const v = raw !== null && typeof raw === 'object' ? raw.ready : raw;
    return Number.isInteger(v) && v >= 0 ? v : null;
  } catch {
    return null;
  }
}

/** The installed version's directory name (runtime/<v>), else 'dev' for a copy run from a checkout. */
const runtimeName = (runtimeDir) => (path.basename(path.dirname(runtimeDir)) === 'runtime' ? path.basename(runtimeDir) : 'dev');

/** The repositories asked for: { repos } for --repo, { only } for --project, else {} (all of this host). */
function chosen(opts, warnings) {
  if (opts.repo === undefined) return { repos: null, only: opts.project ?? null };
  const top = path.resolve(opts.repo);
  if (!fs.statSync(top, { throwIfNoEntry: false })?.isDirectory()) throw new UsageError(`--repo ${JSON.stringify(opts.repo)} is not a directory`);
  const project = repoConfig(top, warnings).project ?? path.basename(top);
  if (!PROJECT_RE.test(project)) throw new UsageError(`--repo: no usable project name (set "project" in its .agents/harness.json)`);
  return { repos: [{ top, project }], only: null };
}

function print(lines, stream = process.stdout) {
  if (lines.length) stream.write(`${lines.join('\n')}\n`);
}

const failed = (lines) => lines.some((l) => String(l).startsWith('FAIL '));

function homeDir(ctx, sub) {
  if (fs.statSync(ctx.home, { throwIfNoEntry: false })?.isDirectory()) return true;
  process.stderr.write(`harness review ${sub}: no harness home at ${ctx.home}\n`);
  return false;
}

/** Whether `dir` holds a daily note (`YYYY-MM-DD.json`). */
function hasNotes(dir) {
  try {
    return fs.readdirSync(dir).some((n) => DATE_FILE_RE.test(n));
  } catch {
    return false;
  }
}

/**
 * The first daily run of a repository (no note under the harness home yet): the 14 days before `date`,
 * under the harness home only, with ready rows null. Its lines; none with --no-backfill.
 */
async function firstRuns(opts, ctx, deps, { repos, only, date }, cfgFor) {
  if (opts['no-backfill']) return [];
  const sel = selectRepos({ harnessHome: ctx.home, host: resolveHost(ctx.home, ctx.host), repos, only });
  const fresh = sel.repos.filter((repo) => !hasNotes(path.join(ctx.home, 'daily', repo.project)));
  if (!fresh.length) return [];
  const r = await backfill({
    days: FIRST_RUN_DAYS, harnessHome: ctx.home, host: ctx.host, now: dayWindow(date).sinceMs, runtime: runtimeName(ctx.runtimeDir),
    repos: fresh, cfgFor, readyRowsFor: () => null, dryRun: Boolean(opts['dry-run']), deps,
  });
  return [...fresh.map((repo) => `first run of ${repo.project}: backfilling ${FIRST_RUN_DAYS} days`), ...r.lines];
}

async function daily(opts, ctx, deps) {
  const warnings = new Set();
  const { repos, only } = chosen(opts, warnings);
  const now = deps.now ?? Date.now();
  const date = dateOpt(opts) ?? yesterday(now);
  const cfgFor = (repo) => repoConfig(repo.top, warnings).cfg;
  const first = await firstRuns(opts, ctx, deps, { repos, only, date }, cfgFor);
  const r = await runDaily({
    harnessHome: ctx.home, host: ctx.host, now, date, runtime: runtimeName(ctx.runtimeDir), repos, only, cfgFor,
    readyRowsFor: opts['no-due'] ? () => null : (repo) => readyRowsOf(ctx.runtimeDir, repo.top),
    repoCopy: !opts['no-repo-copy'], dryRun: Boolean(opts['dry-run']), deps,
  });
  print([...first, ...r.lines, ...warnings]);
  process.stdout.write(r.summary);
  return failed(first) || failed(r.lines) ? 1 : 0;
}

async function backfillCmd(opts, ctx, deps) {
  const warnings = new Set();
  const { repos, only } = chosen(opts, warnings);
  const r = await backfill({
    days: daysOpt(opts, 14, 400), force: Boolean(opts.force), harnessHome: ctx.home, host: ctx.host, now: deps.now ?? Date.now(),
    runtime: runtimeName(ctx.runtimeDir), repos, only, cfgFor: (repo) => repoConfig(repo.top, warnings).cfg, readyRowsFor: () => null,
    dryRun: Boolean(opts['dry-run']), deps,
  });
  print([...r.lines, ...warnings]);
  return failed(r.lines) ? 1 : 0;
}

async function week(opts, ctx, deps) {
  if (!homeDir(ctx, 'week')) return 1;
  const r = await runWeek({
    harnessHome: ctx.home, now: deps.now ?? Date.now(), thisHost: ctx.host || undefined, exec: deps.exec ?? defaultExec,
    claude: deps.claude ?? null, dryRun: Boolean(opts['dry-run']), days: daysOpt(opts, 7, 60),
  });
  print(r.lines);
  return failed(r.lines) ? 1 : 0;
}

async function deep(opts, ctx, deps, [target]) {
  if (!homeDir(ctx, 'deep')) return 1;
  try {
    const r = await runDeep({
      harnessHome: ctx.home, target, since: opts.since ?? null, now: deps.now ?? Date.now(), yes: Boolean(opts.yes),
      exec: deps.exec ?? defaultExec, claude: deps.claude ?? null, dryRun: Boolean(opts['dry-run']),
    });
    print(r.lines);
    return failed(r.lines) ? 1 : 0;
  } catch (e) {
    process.stderr.write(`harness review deep: ${firstLine(e?.message ?? e)}\n`);
    return 1;
  }
}

async function unit(opts, ctx, deps, [id]) {
  const top = opts.repo !== undefined ? path.resolve(opts.repo) : ctx.top;
  if (!top || !fs.statSync(top, { throwIfNoEntry: false })?.isDirectory()) throw new UsageError('unit: no repository (run it inside one, or pass --repo)');
  const r = await unitReport({ top, unit: id, cfg: repoConfig(top).cfg, now: deps.now ?? Date.now(), harnessHome: ctx.home, host: ctx.host, deps });
  process.stdout.write(r.text);
  print(r.unknown.map((u) => `unread: ${firstLine(u)}`), process.stderr);
  return 0;
}

function note(opts, ctx) {
  let project = opts.project ?? null;
  if (project === null) {
    const top = opts.repo !== undefined ? path.resolve(opts.repo) : ctx.top;
    if (top) project = repoConfig(top).project ?? path.basename(top);
  }
  if (!project || !PROJECT_RE.test(project)) throw new UsageError('note: no project (pass --project, or run it inside a repository)');
  const dir = path.join(ctx.home, 'daily', project);
  let date = dateOpt(opts);
  if (date === undefined) {
    let names = [];
    try {
      names = fs.readdirSync(dir).filter((n) => DATE_FILE_RE.test(n)).sort();
    } catch {
      names = [];
    }
    date = names.length ? DATE_FILE_RE.exec(names[names.length - 1])[1] : null;
  }
  const file = date && path.join(dir, `${date}.${opts.json ? 'json' : 'md'}`);
  let text = null;
  try {
    text = file ? fs.readFileSync(file, 'utf8') : null;
  } catch {
    text = null;
  }
  if (text === null) {
    process.stderr.write(`harness review note: no note for ${project}${date ? ` on ${date}` : ''} under ${dir}\n`);
    return 1;
  }
  process.stdout.write(text.endsWith('\n') ? text : `${text}\n`);
  return 0;
}

function exportCmd(opts, ctx, deps) {
  const r = exportNotes({ harnessHome: ctx.home, days: daysOpt(opts, 7, 60), now: deps.now ?? Date.now() });
  print(r.lines);
  print(r.unread.map((u) => `unread ${firstLine(u)}`), process.stderr);
  return 0;
}

const RUN = { daily, backfill: backfillCmd, week, deep, unit, note, export: exportCmd };

/** The `harness review` command (contract C2); `deps` (now, exec, claude, readSessions, ...) is for tests. */
export async function run(argv, ctx, deps = {}) {
  if (argv[0] === '--help' || argv[0] === '-h' || argv[0] === 'help') {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  try {
    const { sub, opts, args } = parseArgs(argv);
    return await RUN[sub](opts, ctx, isObj(deps) ? deps : {}, args);
  } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    process.stderr.write(`harness review: ${e.message}\n${USAGE}\n`);
    return 2;
  }
}
