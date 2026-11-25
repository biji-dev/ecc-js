// harness-bootstrap iteration review: the backfill. The daily run for each of the last N local days,
// oldest first, so a repository has a baseline on its first day instead of after two weeks.
/**
 * WHY. The judge needs at least a week of a project's own notes before it can say a day is unusual.
 * Instead of waiting, the backfill scores the days already behind us. Each repository's sessions and
 * guard log are read once over the whole span and handed to every date's scoring, which keeps the
 * overlapping sessions of its own day. Each date runs both passes before the next one starts, so a
 * date's history holds the dates just written. A date that already has a note is left alone unless
 * `force`. The backfill writes only under HARNESS_HOME: the repo copy starts with the first scheduled
 * daily run.
 */
import fs from 'node:fs';
import path from 'node:path';
import { dayWindow, resolveHost, rootsOf, runDate, selectRepos, withDeps, yesterday } from './daily.mjs';
import { readGuardLog } from './scan/guard.mjs';

const MAX_DAYS = 400;

/** The `days` local dates ending at yesterday(now), oldest first. */
function datesEnding(now, days) {
  const out = [yesterday(now)];
  while (out.length < days) out.unshift(yesterday(dayWindow(out[0]).sinceMs));
  return out;
}

/**
 * The daily run for each of the last `days` local dates, oldest first, writing only under harnessHome.
 * Takes runDaily's arguments (but `date` and `repoCopy`) plus `days` and `force`. Lines: one per date,
 * `backfill <date>: <n> notes, <m> skipped`, after that date's FAIL, SLOW and would-write lines.
 */
export async function backfill({
  days = 14, force = false, harnessHome, host = null, now = Date.now(), runtime = 'dev', repos = null, cfgFor = () => ({}),
  readyRowsFor = () => null, only = null, dryRun = false, deps = {},
} = {}) {
  if (typeof harnessHome !== 'string' || harnessHome === '') throw new TypeError('backfill: harnessHome must be a non-empty string');
  const n = Math.floor(Number(days));
  if (!(n >= 1 && n <= MAX_DAYS)) throw new TypeError(`backfill: days must be 1..${MAX_DAYS}, got ${JSON.stringify(days)}`);
  const d = withDeps(deps);
  try {
    d.setPriority(19);
  } catch {
    // not allowed here: run at the normal priority
  }
  const dates = datesEnding(now, n);
  const me = resolveHost(harnessHome, host);
  const sel = selectRepos({ harnessHome, host: me, repos, only });
  const lines = [...sel.lines];
  if (!sel.repos.length) return { lines, dates };

  // each repository's sessions and guard log, read once over the whole span
  const sinceMs = dayWindow(dates[0]).sinceMs;
  const untilMs = dayWindow(dates[dates.length - 1]).untilMs;
  const todo = (repo) => force || dates.some((date) => !fs.existsSync(path.join(harnessHome, 'daily', repo.project, `${date}.json`)));
  const prefetched = new Map();
  const live = [];
  for (const repo of sel.repos) {
    if (!todo(repo)) {
      live.push(repo);
      continue;
    }
    try {
      const r = await d.readSessions({ roots: rootsOf(repo.top), sinceMs, untilMs, host: me });
      const guardLog = readGuardLog(harnessHome, { sinceMs, untilMs, top: repo.top, project: repo.project }).lines;
      // the reader's unread list travels with its sessions: a lost source measures as null, never 0
      prefetched.set(repo.top, { sessions: Array.isArray(r?.sessions) ? r.sessions : [], guardLog, unread: Array.isArray(r?.unread) ? r.unread : [] });
      live.push(repo);
    } catch (err) {
      lines.push(`FAIL ${repo.project}: sessions: ${String(err?.message ?? err).split('\n')[0]}`);
    }
  }

  for (const date of dates) {
    const r = await runDate({
      harnessHome, host: me, date, runtime, repos: live, cfgFor, readyRowsFor, repoCopy: false, dryRun, deps,
      prefetched, skipExisting: true, force,
    });
    lines.push(...r.out.filter((x) => x.kind !== 'repo').map((x) => x.text));
    lines.push(`backfill ${date}: ${r.notes.length} notes, ${r.skipped} skipped`);
  }
  return { lines, dates };
}
