// harness-bootstrap retro-weekly core. The pure half of scripts/retro-weekly.mjs.
// [M] mechanism: ships as-is. v14 retired the weekly review and its schedule: `harness install`
// schedules the iteration review (`learning.md` › Schedule); this core keeps the export, one release.
/**
 * The export across every registered repository (`learning.md` › The weekly job): each one's retro
 * data and digest with this skill's own retro core -- $0, and no repository code runs, so a
 * repository without retro.mjs still exports -- a source for `harness review deep`. No I/O here:
 * scripts/retro-weekly.mjs reads and writes.
 */
import path from 'node:path';
import { COLUMNS, tables } from '../../templates/scripts/lib/estimate-core.mjs';

// ---- settings
// The label the retired schedule ran under: --uninstall removes it by hand, `harness install` too.
export const LABEL = 'local.harness.retro-weekly';
// Where a repository with no manifest role keeps its log and follow-ups doc, tried in order.
export const LOG_CANDIDATES = ['docs/harness/log.md', 'docs/harness-log.md', 'harness/log.md'];
export const FOLLOW_UPS_CANDIDATES = ['docs/harness/follow-ups.md', 'docs/follow-ups.md', 'harness/follow-ups.md'];
// ---- end settings

const COMMANDS = {
  '--register': 'register',
  '--unregister': 'unregister',
  '--list': 'list',
  '--run': 'run',
  '--uninstall': 'uninstall',
};
const TARGETED = new Set(['register', 'unregister']);
const VALUE_FLAGS = {
  '--project': 'project',
  '--log': 'log',
  '--home': 'home',
  '--projects-dir': 'projectsDir',
  '--config-dir': 'configDir',
  '--codex-home': 'codexHome',
};
// The review step and the schedule went in v14; each of their flags is a usage error that says where they went.
const RETIRED = new Set(['--install', '--print-schedule', '--no-review', '--no-notify', '--budget', '--claude']);
const REGISTER_ONLY = ['project', 'log'];
// A project names its export directory.
export const PROJECT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
/** What --register and --unregister say to a schema 2 registry: `harness migrate --apply` registers (DEC-36). */
export const SCHEMA2_WRITE = 'repos.json is schema 2: harness migrate --apply registers a repository';

/** The usage error for a flag v14 retired. */
export const retiredMessage = (flag) => `${flag} is retired in v14: harness install schedules the iteration review (learning.md > Schedule)`;

/**
 * One command and its options. `--dry-run` alone is `--run --dry-run`; with `--uninstall` it prints
 * what that would do. A retired flag throws.
 */
export function parseArgs(argv) {
  const a = {
    command: null,
    target: null,
    dryRun: false,
    project: null,
    log: null,
    followUps: [],
    plans: [],
    home: null,
    projectsDir: null,
    configDir: null,
    codexHome: null,
  };
  const value = (flag, v) => {
    if (v === undefined || v.startsWith('--')) throw new Error(`${flag} needs a value`);
    return v;
  };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (RETIRED.has(t)) throw new Error(retiredMessage(t));
    if (Object.hasOwn(COMMANDS, t)) {
      if (a.command) throw new Error(`pick one command, not ${a.command} and ${COMMANDS[t]}`);
      a.command = COMMANDS[t];
      if (TARGETED.has(a.command)) a.target = value(t, argv[++i]);
    } else if (t === '--dry-run') a.dryRun = true;
    else if (t === '--plans') a.plans.push(value(t, argv[++i]));
    else if (t === '--follow-ups') a.followUps.push(value(t, argv[++i]));
    else if (Object.hasOwn(VALUE_FLAGS, t)) a[VALUE_FLAGS[t]] = value(t, argv[++i]);
    else throw new Error(`unknown option ${t}`);
  }
  if (!a.command && a.dryRun) a.command = 'run';
  if (!a.command) throw new Error('no command');
  if (a.dryRun && !['run', 'uninstall'].includes(a.command)) throw new Error(`--dry-run goes with --run or --uninstall, not ${a.command}`);
  if (a.command !== 'register' && (REGISTER_ONLY.some((k) => a[k] !== null) || a.followUps.length || a.plans.length)) {
    throw new Error('--project, --log, --follow-ups and --plans go with --register');
  }
  if (a.project !== null && !PROJECT_NAME.test(a.project)) throw new Error(`bad project name "${a.project}"`);
  for (const rel of [a.log, ...a.followUps, ...a.plans]) if (rel !== null) inside(rel, 'a path');
  return a;
}

/** The harness home: `--home`, else a set and non-empty HARNESS_HOME, else ~/.agents/harness. */
export function harnessHomeDir(given, env, homedir) {
  return path.resolve(given ?? (env?.HARNESS_HOME || path.join(homedir, '.agents', 'harness')));
}

/** A path relative to the repository that stays inside it; anything else throws. */
function inside(rel, what) {
  const p = String(rel);
  if (path.isAbsolute(p) || p.split(/[\\/]/).includes('..') || p === '') throw new Error(`${what} must be relative and inside the repository: ${p}`);
  return p.split(path.sep).join('/');
}

export const emptyRegistry = () => ({ schema: 1, repos: [] });

/**
 * The registry file's text -> { schema: 1 | 2, repos: [{ path, project, home?, log?, followUps?, plans? }] }
 * (followUps a list, or an older registry's string), every key it does not use kept; throws when it is not one.
 * Schema 2 is what `harness install` writes: each repository on its one home host.
 */
export function readRegistry(text) {
  let r;
  try {
    r = JSON.parse(text);
  } catch {
    throw new Error('the registry is not JSON');
  }
  const ok = r && (r.schema === 1 || r.schema === 2) && Array.isArray(r.repos) && r.repos.every((x) => x && typeof x.path === 'string' && PROJECT_NAME.test(String(x.project)));
  if (!ok) throw new Error('the registry is not schema 1 or 2 with a repos list of { path, project }');
  return r;
}

/** The entries this host exports: schema 1 every one, schema 2 those whose `home` is `host` (none without a host). */
export function reposForHost(reg, host) {
  if (reg.schema !== 2) return reg.repos;
  return host ? reg.repos.filter((x) => x.home === host) : [];
}

/** Throws for a registry this script may not write: schema 2 belongs to `harness install`. */
export function assertWritable(reg) {
  if (reg.schema === 2) throw new Error(SCHEMA2_WRITE);
}

/** Add a repository, or replace its entry when the path is registered; a project name another path holds throws. */
export function addRepo(reg, entry) {
  assertWritable(reg);
  const clash = reg.repos.find((x) => x.project === entry.project && x.path !== entry.path);
  if (clash) throw new Error(`project "${entry.project}" is ${clash.path}; pass --project <another name>`);
  const clean = Object.fromEntries(Object.entries(entry).filter(([, v]) => v !== null && v !== undefined && !(Array.isArray(v) && v.length === 0)));
  const i = reg.repos.findIndex((x) => x.path === entry.path);
  const repos = [...reg.repos];
  if (i === -1) repos.push(clean);
  else repos[i] = clean;
  return { ...reg, repos };
}

/** Drop a repository by path or project name; one that is not registered throws. */
export function removeRepo(reg, key) {
  assertWritable(reg);
  const repos = reg.repos.filter((x) => x.path !== key && x.project !== key);
  if (repos.length === reg.repos.length) throw new Error(`not registered: ${key}`);
  return { ...reg, repos };
}

/**
 * What --uninstall does on a platform: the launchctl bootout (macOS only), the files to remove (the
 * LaunchAgent plist on macOS, and the scheduled copy), the exports it keeps, and on Linux or Windows
 * the line that says the crontab line or the scheduled task goes by hand (or by `harness install`).
 */
export function uninstallPlan({ platform, home, homedir, uid = 0 }) {
  const copyDir = path.join(home, 'retro-weekly');
  const keep = path.join(home, 'retro');
  if (platform === 'darwin') {
    const plist = path.join(homedir, 'Library', 'LaunchAgents', `${LABEL}.plist`);
    return { bootout: ['bootout', `gui/${uid}/${LABEL}`], remove: [plist, copyDir], keep, manual: null };
  }
  const what = platform === 'win32' ? 'the scheduled task harness-retro-weekly' : 'the crontab line that runs retro-weekly.mjs';
  return { bootout: null, remove: [copyDir], keep, manual: `${what} is removed by hand (or by harness install)` };
}

/** The fewest directories that hold every tracked state and steps file (`.` when one sits at the top). */
export function planDirs(tracked) {
  const dirs = [...new Set(tracked.filter((f) => /\.(?:state\.md|steps\.jsonl)$/.test(f)).map((f) => path.posix.dirname(f)))].sort();
  if (dirs.includes('.')) return ['.'];
  return dirs.filter((d) => !dirs.some((o) => o !== d && d.startsWith(`${o}/`)));
}

/**
 * A registered repository's files: the registry entry's own value, else the manifest's role, else
 * the first candidate the repository tracks; plans from the entry or from where its state and steps
 * files are. `from` says which, for the dry run. A manifest role outside the repository is ignored.
 * The follow-ups value is a path or a list of them (an older registry's string, or a list role), as given.
 */
export function resolveRepo(entry, { manifest = null, tracked = [] } = {}) {
  const has = new Set(tracked);
  const from = {};
  const pick = (key, role, candidates, { list = false } = {}) => {
    const roleValue = manifest?.roles?.[role];
    const given = entry[key];
    const roleOk = (typeof roleValue === 'string' && safe(roleValue)) || (list && Array.isArray(roleValue) && roleValue.length > 0 && roleValue.every((r) => typeof r === 'string' && safe(r)));
    let rel = null;
    if (Array.isArray(given) ? given.length : given) [rel, from[key]] = [given, 'registry'];
    else if (roleOk) [rel, from[key]] = [roleValue, 'manifest'];
    else {
      rel = candidates.find((c) => has.has(c)) ?? null;
      from[key] = rel ? 'found' : 'none';
    }
    return rel;
  };
  const log = pick('log', 'log', LOG_CANDIDATES);
  const followUps = pick('followUps', 'follow-ups', FOLLOW_UPS_CANDIDATES, { list: true });
  const plans = entry.plans?.length ? entry.plans : planDirs(tracked);
  from.plans = entry.plans?.length ? 'registry' : plans.length ? 'found' : 'none';
  return { path: entry.path, project: entry.project, log, followUps, plans, from };
}

function safe(rel) {
  try {
    inside(rel, 'a role');
    return true;
  } catch {
    return false;
  }
}

/**
 * The log columns to read a repository's log with: estimate-core's, but `task` for the unit column
 * when the log says Task and never Unit -- the word of runners from before the unit (two older installs).
 * A repository's own retro.mjs needs none of this: its estimate-core binding names the column.
 */
export function logColumns(text) {
  const names = tables(String(text ?? '')).flatMap((t) => t.names);
  if (names.some((n) => n.startsWith(COLUMNS.unit)) || !names.some((n) => n.startsWith('task'))) return COLUMNS;
  return { ...COLUMNS, unit: 'task' };
}
