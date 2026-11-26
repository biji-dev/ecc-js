#!/usr/bin/env node
// harness-bootstrap retro-weekly. The retro export across every registered repository, by hand.
// [M] mechanism: ships as-is, for one more release. v14 retired its review step and its schedule:
// `harness install` schedules the iteration review and removes the old job (`learning.md` › Schedule).
/**
 * Registers repositories, then exports each one's retro data and digest when run by hand: a source
 * for `harness review deep` (`learning.md` › The weekly job). Nothing calls claude.
 *
 *   node <skill dir>/scripts/retro-weekly.mjs --register <repo> [--project <name>] [--log <rel>]
 *     [--follow-ups <rel | dir/*.md>]... [--plans <rel>]...
 *   node <skill dir>/scripts/retro-weekly.mjs --unregister <repo | project>
 *   node <skill dir>/scripts/retro-weekly.mjs --list
 *   node <skill dir>/scripts/retro-weekly.mjs --run [--dry-run] | --dry-run
 *   node <skill dir>/scripts/retro-weekly.mjs --uninstall [--dry-run]
 *
 * options: --home <dir> (default $HARNESS_HOME when set, else ~/.agents/harness) · --projects-dir <dir>
 *          (default $CLAUDE_CONFIG_DIR/projects when that is set, else ~/.claude/projects) · --config-dir
 *          <dir> (the CLAUDE_CONFIG_DIR for this run) · --codex-home <dir> (the CODEX_HOME for this run,
 *          where the Codex host's threads are read)
 *
 * Files under the home: repos.json (the registry: schema 1 this script writes, schema 2 `harness install`
 * writes and this script only reads, each repository on its one home host, matched against host.json) ·
 * retro/<project>/retro-<YYYY-Www>.{json,md} (each export) · retro/weekly-log.jsonl (one line a run).
 * --uninstall removes the retired schedule (its LaunchAgent and retro-weekly/, the copy it ran) and keeps retro/.
 *
 * In a repository it only reads: git `ls-files`, `blame`, `log`, `rev-parse` and `worktree list`.
 *
 * exit: 0 ok | 1 an export failed (the rest still ran) | 2 usage, a retired flag among them.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { REPORTS_DIR, buildRetro, fitDigest, isoWeek, windowFor } from '../templates/scripts/lib/retro-core.mjs';
import { gather, readPrevious, repoTop } from '../templates/scripts/lib/retro-gather.mjs';
import { gitRead } from '../templates/scripts/lib/run-sources.mjs';
import {
  PROJECT_NAME,
  addRepo,
  assertWritable,
  emptyRegistry,
  harnessHomeDir,
  logColumns,
  parseArgs,
  readRegistry,
  removeRepo,
  reposForHost,
  resolveRepo,
  uninstallPlan,
} from './lib/retro-weekly-core.mjs';

const USAGE =
  'usage: node scripts/retro-weekly.mjs --register <repo> | --unregister <repo|project> | --list | --run [--dry-run] | --dry-run | --uninstall [--dry-run]';
const MANIFEST = '.agents/harness-manifest.json';

class Usage extends Error {}

const out = (s = '') => process.stdout.write(`${s}\n`);

function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

/** fn(), its error a usage error. */
function asUsage(fn) {
  try {
    return fn();
  } catch (e) {
    throw new Usage(e.message);
  }
}

function loadRegistry(home) {
  const file = path.join(home, 'repos.json');
  if (!fs.existsSync(file)) return emptyRegistry();
  try {
    return readRegistry(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Usage(`${file}: ${e.message}`);
  }
}

/** host.json's `host`, or null when the file is missing, unreadable or names none. */
function readHost(home) {
  try {
    const data = JSON.parse(fs.readFileSync(path.join(home, 'host.json'), 'utf8'));
    return data && typeof data.host === 'string' && data.host ? data.host : null;
  } catch {
    return null;
  }
}

/** The entries this host runs and lists, and the line that says why there are none on a schema 2 registry without a host. */
function selectRepos(reg, home) {
  if (reg.schema !== 2) return { repos: reposForHost(reg, null), note: null };
  const host = readHost(home);
  return { repos: reposForHost(reg, host), note: host ? null : 'host.json missing or unreadable: no home host to match (schema 2)' };
}

/** What resolveRepo reads from a repository: its manifest (or null) and its tracked files. */
function repoFacts(top) {
  let manifest = null;
  try {
    manifest = JSON.parse(fs.readFileSync(path.join(top, MANIFEST), 'utf8'));
  } catch {
    // no manifest, or not one: the candidates decide
  }
  let tracked = [];
  try {
    tracked = gitRead(['ls-files', '-z'], top).split('\0').filter(Boolean);
  } catch {
    // resolveRepo then finds nothing it was not given
  }
  return { manifest, tracked };
}

function resolved(entry) {
  return resolveRepo(entry, repoFacts(entry.path));
}

function describe(r) {
  const f = (rel, from) => (rel ? `${[rel].flat().join(', ')} (${from})` : 'none');
  return `log ${f(r.log, r.from.log)} · follow-ups ${f(r.followUps, r.from.followUps)} · plans ${r.plans.length ? `${r.plans.join(', ')} (${r.from.plans})` : 'none'}`;
}

function register(opts, home) {
  const current = loadRegistry(home);
  asUsage(() => assertWritable(current));
  let top;
  try {
    top = repoTop(path.resolve(opts.target));
  } catch {
    throw new Usage(`${opts.target}: not inside a git repository`);
  }
  const entry = { path: top, project: opts.project ?? path.basename(top), log: opts.log, followUps: opts.followUps, plans: opts.plans };
  if (!PROJECT_NAME.test(entry.project)) throw new Usage(`"${entry.project}" cannot name an export directory; pass --project <name>`);
  const r = resolved(entry);
  if (opts.log && !fs.existsSync(path.join(top, opts.log))) throw new Usage(`${opts.log}: no such file in ${top}`);
  const reg = asUsage(() => addRepo(current, entry));
  writeAtomic(path.join(home, 'repos.json'), `${JSON.stringify(reg, null, 2)}\n`);
  out(`registered ${entry.project}  ${top}`);
  out(`  ${describe(r)}`);
}

function unregister(opts, home) {
  const reg = loadRegistry(home);
  asUsage(() => assertWritable(reg));
  let key = opts.target;
  if (!reg.repos.some((x) => x.project === key)) {
    try {
      key = repoTop(path.resolve(key));
    } catch {
      key = path.resolve(key);
    }
  }
  const next = asUsage(() => removeRepo(reg, key));
  writeAtomic(path.join(home, 'repos.json'), `${JSON.stringify(next, null, 2)}\n`);
  out(`unregistered ${opts.target}`);
}

/** One repository's export: its data and its digest into retro/<project>/, both for the week of `now`. */
function exportOne(r, { retroDir, projectsDir, now }) {
  const top = repoTop(r.path);
  const dir = path.join(retroDir, r.project);
  const previous = readPrevious([path.join(top, REPORTS_DIR), dir]);
  const win = windowFor({ now, previous });
  const g = gather({ top, log: r.log, followUps: r.followUps, plansDirs: r.plans, projectsDir, sinceMs: Date.parse(win.baselineSince) });
  const d = buildRetro({ ...g, previous }, { project: r.project, now, columns: logColumns(g.log.text) });
  const base = path.join(dir, `retro-${d.week}`);
  writeAtomic(`${base}.json`, `${JSON.stringify(d, null, 2)}\n`);
  writeAtomic(`${base}.md`, fitDigest(d));
  return { week: d.week, file: path.relative(retroDir, `${base}.md`), units: d.kpis.log.units, sessions: d.sources.sessions };
}

function run(opts, home) {
  const reg = loadRegistry(home);
  const { repos, note } = selectRepos(reg, home);
  const retroDir = path.join(home, 'retro');
  const projectsDir = opts.projectsDir ?? path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'projects');
  const now = Date.now();
  const week = isoWeek(now);
  if (opts.dryRun) return dryRun({ repos, note, retroDir, week });
  if (note) out(note);
  if (repos.length === 0) {
    const file = path.join(home, 'repos.json');
    out(reg.schema === 2 ? `no repositories for this host in ${file}: harness migrate --apply in each one registers it` : `no repositories registered in ${file}: run --register <repo>`);
    return 0;
  }
  const exported = [];
  const failed = [];
  for (const entry of repos) {
    try {
      const x = exportOne(resolved(entry), { retroDir, projectsDir, now });
      exported.push(entry.project);
      out(`exported ${entry.project}: ${x.file} (${x.units} units, ${x.sessions} sessions)`);
    } catch (e) {
      failed.push({ project: entry.project, error: e.message });
      out(`FAILED ${entry.project}: ${e.message}`);
    }
  }
  const line = { t: new Date(now).toISOString(), week, exported, failed };
  fs.mkdirSync(retroDir, { recursive: true });
  fs.appendFileSync(path.join(retroDir, 'weekly-log.jsonl'), `${JSON.stringify(line)}\n`);
  return failed.length ? 1 : 0;
}

function dryRun({ repos, note, retroDir, week }) {
  out(`retro-weekly dry run — ${week}; writes nothing`);
  if (note) out(note);
  out(`repositories (${repos.length}):`);
  for (const entry of repos) {
    const r = resolved(entry);
    out(`  ${entry.project}  ${entry.path}`);
    out(`    ${describe(r)}`);
    out(`    export → ${path.join(retroDir, entry.project, `retro-${week}.{json,md}`)}`);
  }
  return 0;
}

function uninstall(opts, home) {
  const p = uninstallPlan({ platform: process.platform, home, homedir: os.homedir(), uid: process.getuid?.() ?? 0 });
  if (opts.dryRun) {
    out('uninstall dry run; writes nothing');
    if (p.bootout) out(`launchctl ${p.bootout.join(' ')}`);
    out(`remove ${p.remove.join(' and ')}; keep ${p.keep}`);
    if (p.manual) out(p.manual);
    return 0;
  }
  // only on macOS: the plan has a bootout there and nowhere else
  if (p.bootout && process.platform === 'darwin') spawnSync('launchctl', p.bootout, { stdio: 'ignore' });
  for (const f of p.remove) fs.rmSync(f, { recursive: true, force: true });
  out(`removed ${p.remove.join(' and ')}; the exports and proposals in ${p.keep} stay`);
  if (p.manual) out(p.manual);
  return 0;
}

function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (e) {
    process.stderr.write(`retro-weekly: ${e.message}\n${USAGE}\n`);
    return 2;
  }
  // set first: the transcripts' directory and the Codex threads' read them
  if (opts.configDir) process.env.CLAUDE_CONFIG_DIR = path.resolve(opts.configDir);
  if (opts.codexHome) process.env.CODEX_HOME = path.resolve(opts.codexHome);
  const home = harnessHomeDir(opts.home, process.env, os.homedir());
  try {
    switch (opts.command) {
      case 'register':
        register(opts, home);
        return 0;
      case 'unregister':
        unregister(opts, home);
        return 0;
      case 'list': {
        const { repos, note } = selectRepos(loadRegistry(home), home);
        if (note) out(note);
        if (repos.length === 0) out('no repositories registered');
        for (const entry of repos) out(`${entry.project}  ${entry.path}\n  ${describe(resolved(entry))}`);
        return 0;
      }
      case 'run':
        return run(opts, home);
      case 'uninstall':
        return uninstall(opts, home);
      default:
        throw new Usage(`no command ${opts.command}`);
    }
  } catch (e) {
    process.stderr.write(`retro-weekly: ${e.message}\n`);
    if (e instanceof Usage) {
      process.stderr.write(`${USAGE}\n`);
      return 2;
    }
    return 1;
  }
}

process.exitCode = main();
