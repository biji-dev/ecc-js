// harness-bootstrap iteration review: the daily run. For each repository of this host, yesterday measured
// (measure.mjs), judged against the project's own recent notes and the other projects' notes of the
// same day (judge.mjs), and written as the daily note (contract C5) under
// `$HARNESS_HOME/daily/<project>/<date>.{json,md}`, plus a repo copy when that path is gitignored.
/**
 * WHY. The week run and `harness due` read the daily notes; something has to write them, once a day,
 * unattended, at low priority, without ever stopping on one bad repository. The run has two passes so
 * each note is judged against every other project's note of the same day (the fleet). Every outside
 * effect goes through `deps` (the session reader, measure, git, the priority call and the clock), so a
 * test passes its own. The only write inside a repository is the repo copy, and only when git says
 * both `.agents/harness/daily/<date>.json` and `<date>.md` are ignored there.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { worktreePaths } from '../../templates/scripts/lib/run-sources.mjs';
import { bandText, judge } from './judge.mjs';
import { measure as realMeasure } from './measure.mjs';
import { emptyNote, fitNote, noteShapeErrors, readNotes, renderNoteMd, writeNote } from './note.mjs';
import { readGuardLog } from './scan/guard.mjs';
import { readSessions as realReadSessions } from './sources/index.mjs';

const SLOW_MS = 120_000;
const GIT_TIMEOUT_MS = 30_000;
const HISTORY_DAYS = 14;
const SUMMARY_MAX_LINES = 24;
const SUMMARY_MAX_FLAGS = 10;
const GROUPS = ['product', 'time', 'tests', 'harness', 'guard', 'spend', 'quality', 'owner'];
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const PROJECT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const HOST_RE = /^[A-Za-z0-9][A-Za-z0-9._@-]*$/;
const REPO_COPY_DIR = path.join('.agents', 'harness', 'daily');
// A reader's unread entry naming a whole source it could not read (not one torn line): the day's
// sessions are then incomplete, and measure gets `sessions: null` (DEC-22); measure() names each path
// it then nulls.
const SOURCE_LOST = /^(?:(?:claude|codex|zcode) io|zcode no sqlite|zst)$/;

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const ascii = (v) => String(v ?? '').replace(/[^\x20-\x7e]/g, '?');
const show = (v) => (v === null || v === undefined ? 'n/a' : ascii(v));
const pad2 = (n) => String(n).padStart(2, '0');
const messageOf = (err) => ascii(err?.message ?? err).split('\n')[0];

// ---- dates -------------------------------------------------------------------------------------------

/** The local calendar date of `ms`, YYYY-MM-DD. */
export function localDate(ms) {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

/** [y, monthIndex, day] of a valid YYYY-MM-DD; a TypeError otherwise. */
function parts(date) {
  const m = DATE_RE.exec(String(date ?? ''));
  const p = m ? [Number(m[1]), Number(m[2]) - 1, Number(m[3])] : null;
  if (!p || localDate(new Date(...p).getTime()) !== date) throw new TypeError(`not a YYYY-MM-DD date: ${JSON.stringify(date)}`);
  return p;
}

/** The local day `date`: local 00:00 of it up to local 00:00 of the next date (23 or 25 h on a DST change). */
export function dayWindow(date) {
  const [y, mo, d] = parts(date);
  return { sinceMs: new Date(y, mo, d).getTime(), untilMs: new Date(y, mo, d + 1).getTime() };
}

/** The local date of the day before `now`'s local day. */
export function yesterday(now) {
  const d = new Date(now);
  return localDate(new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1).getTime());
}

// ---- git, deps and repositories ----------------------------------------------------------------------

/**
 * `(args) => { status, stdout, stderr }` running `git ...args` with no inherited GIT_* variable,
 * GIT_OPTIONAL_LOCKS=0 and a 30 s timeout; status null when git did not start or was killed.
 */
export function gitExec(args) {
  const env = { ...process.env, GIT_OPTIONAL_LOCKS: '0' };
  for (const k of Object.keys(env)) if (k.startsWith('GIT_') && k !== 'GIT_OPTIONAL_LOCKS') delete env[k];
  const r = spawnSync('git', args, { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: GIT_TIMEOUT_MS });
  return { status: r.error ? null : r.status, stdout: r.stdout ?? '', stderr: r.stderr || (r.error ? r.error.message : '') };
}

/** The defaults behind every injectable dependency. */
export function withDeps(deps = {}) {
  const d = isObj(deps) ? deps : {};
  return {
    readSessions: d.readSessions ?? realReadSessions,
    measure: d.measure ?? realMeasure,
    git: d.git ?? gitExec,
    setPriority: d.setPriority ?? ((n) => os.setPriority(n)),
    clock: d.clock ?? Date.now,
  };
}

/** `top` and every worktree path of it, `top` first. */
export function rootsOf(top) {
  let wts = [];
  try {
    wts = worktreePaths(top);
  } catch {
    wts = [];
  }
  return [...new Set([top, ...(Array.isArray(wts) ? wts : [])].filter((r) => typeof r === 'string' && r))];
}

/**
 * Is `rel` gitignored in `top`? `git -C top check-ignore -q rel`: exit 0 true, exit 1 false; any other
 * exit, a spawn error or a throwing git: null (check-ignore failed).
 */
export function isIgnored(top, rel, { git = gitExec } = {}) {
  try {
    const r = git(['-C', top, 'check-ignore', '-q', rel]);
    if (r?.status === 0) return true;
    if (r?.status === 1) return false;
    return null;
  } catch {
    return null;
  }
}

/** This host's name: the one given, else host.json's, else 'local'. */
export function resolveHost(harnessHome, host) {
  if (typeof host === 'string' && host !== '') return host;
  try {
    const h = JSON.parse(fs.readFileSync(path.join(harnessHome, 'host.json'), 'utf8'));
    if (isObj(h) && typeof h.host === 'string' && HOST_RE.test(h.host)) return h.host;
  } catch {
    // no host.json, or not JSON
  }
  return 'local';
}

/**
 * `<harnessHome>/repos.json` -> the repositories of `thisHost`: schema 2 keeps the entries whose `home` is
 * this host, schema 1 keeps every entry. A missing or bad file gives no repos and a line saying why; an
 * entry without an absolute path or a usable project name, or a second entry of a project, is skipped
 * with a line.
 */
export function readRepos(harnessHome, thisHost) {
  const file = path.join(String(harnessHome ?? ''), 'repos.json');
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (err) {
    return { repos: [], lines: [err?.code === 'ENOENT' ? `repos.json missing: ${file}` : `repos.json unreadable: ${err?.code ?? messageOf(err)}`] };
  }
  let r;
  try {
    r = JSON.parse(text);
  } catch {
    return { repos: [], lines: ['repos.json unreadable: not JSON'] };
  }
  if (!isObj(r) || (r.schema !== 1 && r.schema !== 2) || !Array.isArray(r.repos)) {
    return { repos: [], lines: [`repos.json unreadable: schema ${ascii(JSON.stringify(isObj(r) ? r.schema : null))} with a repos list expected (1 or 2)`] };
  }
  const repos = [];
  const lines = [];
  const seen = new Set();
  r.repos.forEach((x, i) => {
    if (!isObj(x) || typeof x.path !== 'string' || !path.isAbsolute(x.path)) {
      lines.push(`repos.json: repos[${i}] skipped: no absolute path`);
      return;
    }
    if (typeof x.project !== 'string' || !PROJECT_RE.test(x.project)) {
      lines.push(`repos.json: repos[${i}] skipped: no usable project name`);
      return;
    }
    if (r.schema === 2 && x.home !== thisHost) return;
    if (seen.has(x.project)) {
      lines.push(`repos.json: repos[${i}] skipped: project ${x.project} listed twice`);
      return;
    }
    seen.add(x.project);
    repos.push({ top: x.path, project: x.project });
  });
  return { repos, lines };
}

/** The repos of this run: the given list, else repos.json's for this host; then only `only`. */
export function selectRepos({ harnessHome, host, repos = null, only = null }) {
  const lines = [];
  let list;
  if (Array.isArray(repos)) {
    list = repos.filter((r) => isObj(r) && typeof r.top === 'string' && r.top && typeof r.project === 'string' && PROJECT_RE.test(r.project));
  } else {
    const r = readRepos(harnessHome, host);
    lines.push(...r.lines);
    list = r.repos;
  }
  if (only !== null && only !== undefined) list = list.filter((r) => r.project === only);
  if (!list.length) lines.push(`no repos for host ${ascii(host)}${only ? ` (only ${ascii(only)})` : ''}`);
  return { repos: list, lines };
}

// ---- one repository's day ------------------------------------------------------------------------------

const overlaps = (s, sinceMs, untilMs) => isObj(s) && isNum(s.startMs) && isNum(s.endMs) && s.startMs < untilMs && s.endMs >= sinceMs;

/** A guard log as its lines in the window: a list of lines, or readGuardLog's `{ lines }`. */
function guardLines(given, sinceMs, untilMs) {
  const list = Array.isArray(given) ? given : Array.isArray(given?.lines) ? given.lines : [];
  return list.filter((l) => {
    const t = isNum(l?.t) ? l.t : Date.parse(l?.at);
    return isNum(t) && t >= sinceMs && t < untilMs;
  });
}

/**
 * One repository's local day `date`, measured and not yet judged: { note, facts, evidence, unknown, ms }.
 * `sessions` and `guardLog`, when given, are used instead of reading them (the sessions overlapping the
 * day are kept); `unread` is the list the reader of given sessions returned with them. A whole session
 * source that could not be read (SOURCE_LOST) makes measure's session values null. Never throws: a
 * failure while reading or measuring gives the empty note and `unknown: ['measure: <message>']`.
 */
export async function scoreRepo({
  top, project, date, host, runtime, cfg = {}, harnessHome, readyRows = null, sessions = null, unread = null, guardLog = null, deps = {},
} = {}) {
  const d = withDeps(deps);
  const t0 = d.clock();
  const elapsed = () => Math.max(0, Math.round(d.clock() - t0));
  const base = () => emptyNote({ project, host, date, runtime });
  try {
    const { sinceMs, untilMs } = dayWindow(date);
    const roots = rootsOf(top);
    const unknown = [];
    let list;
    let lost = false;
    const takeUnread = (given) => {
      for (const u of Array.isArray(given) ? given : []) {
        unknown.push(`unread: ${ascii(u)}`);
        if (SOURCE_LOST.test(String(u))) lost = true;
      }
    };
    if (Array.isArray(sessions)) {
      list = sessions.filter((s) => overlaps(s, sinceMs, untilMs));
      takeUnread(unread);
    } else {
      const r = await d.readSessions({ roots, sinceMs, untilMs, host });
      list = Array.isArray(r?.sessions) ? r.sessions : [];
      takeUnread(r?.unread);
    }
    let log;
    if (guardLog !== null && guardLog !== undefined) log = guardLines(guardLog, sinceMs, untilMs);
    else {
      const g = readGuardLog(harnessHome, { sinceMs, untilMs, top, project });
      log = g.lines;
      for (const u of g.unread) unknown.push(`unread: ${ascii(u)}`);
    }
    const r = d.measure({ top, sessions: lost ? null : list, sinceMs, untilMs, now: untilMs, cfg: isObj(cfg) ? cfg : {}, guardLog: log, roots, readyRows });
    const note = base();
    for (const g of GROUPS) {
      const src = r?.groups?.[g];
      if (!isObj(src)) continue;
      for (const k of Object.keys(note[g])) if (Object.prototype.hasOwnProperty.call(src, k)) note[g][k] = src[k];
    }
    note.flags = [];
    return {
      note,
      facts: { ...(isObj(r?.facts) ? r.facts : {}), readyRows },
      evidence: isObj(r?.evidence) ? r.evidence : {},
      unknown: [...(Array.isArray(r?.unknown) ? r.unknown : []), ...unknown],
      ms: elapsed(),
    };
  } catch (err) {
    return { note: base(), facts: { readyRows }, evidence: {}, unknown: [`measure: ${messageOf(err)}`], ms: elapsed() };
  }
}

/** The note judged, fitted to its size and rendered: { note, md, dropped }. A misshaped note throws. */
export function finishNote(note, { history = [], fleet = [], facts = {}, evidence = {} } = {}) {
  const judged = { ...note, flags: judge(note, { history, fleet, facts, evidence }) };
  const { note: fitted, dropped } = fitNote(judged);
  const errors = noteShapeErrors(fitted);
  if (errors.length) throw new Error(`note shape: ${errors.join('; ')}`);
  return { note: fitted, md: renderNoteMd(fitted, { dropped }), dropped };
}

/**
 * Why the repo copy of `date` is not written in `top`, or null when it is: both `<date>.json` and
 * `<date>.md` must be gitignored (a repo ignoring only *.json may track its <date>.md). The first file
 * not ignored is named; a failed check says so.
 */
function repoCopySkip(top, date, git) {
  for (const ext of ['json', 'md']) {
    const rel = `${REPO_COPY_DIR.split(path.sep).join('/')}/${date}.${ext}`;
    const ignored = isIgnored(top, rel, { git });
    if (ignored === false) return `${rel} is not gitignored`;
    if (ignored !== true) return 'check-ignore failed';
  }
  return null;
}

const notNormal = (note) => (Array.isArray(note?.flags) ? note.flags.filter((f) => !f?.normal).length : 0);

function repoLine(note, ms) {
  const flags = Array.isArray(note.flags) ? note.flags.length : 0;
  return `${note.project} ${note.date} landed ${show(note.product?.landed)} share ${show(note.harness?.share)} flags ${flags} (${notNormal(note)} not normal) ${ms}ms`;
}

/**
 * One date over `repos`: pass 1 scores each repo, pass 2 judges each against its history and the other
 * repos' pass-1 notes, then writes. Returns `{ out: [{ kind, text }], notes, skipped }`; kind is 'repo'
 * for the one summary line per repo and 'fail', 'slow', 'skip', 'would' or 'wrote' otherwise.
 * `prefetched` (top -> { sessions, guardLog }) replaces the reads; `skipExisting` skips a repo whose
 * note of the date exists (unless `force`). Never throws on one repo's failure.
 */
export async function runDate({
  harnessHome, host, date, runtime, repos, cfgFor = () => ({}), readyRowsFor = () => null, repoCopy = true, dryRun = false,
  deps = {}, prefetched = null, skipExisting = false, force = false,
}) {
  const d = withDeps(deps);
  const out = [];
  const notes = [];
  let skipped = 0;
  const scored = [];
  for (const repo of repos) {
    const homeDir = path.join(harnessHome, 'daily', repo.project);
    if (skipExisting && !force && fs.existsSync(path.join(homeDir, `${date}.json`))) {
      skipped += 1;
      continue;
    }
    let cfg;
    let readyRows;
    try {
      cfg = cfgFor(repo) ?? {};
      const rr = readyRowsFor(repo);
      readyRows = isNum(rr) ? rr : null;
    } catch (err) {
      out.push({ kind: 'fail', text: `FAIL ${repo.project} ${date}: bindings: ${messageOf(err)}` });
      continue;
    }
    const pre = prefetched?.get(repo.top) ?? null;
    const r = await scoreRepo({
      top: repo.top, project: repo.project, date, host, runtime, cfg, harnessHome, readyRows,
      sessions: pre ? pre.sessions : null, unread: pre ? pre.unread ?? null : null, guardLog: pre ? pre.guardLog : null, deps,
    });
    if (r.ms > SLOW_MS) out.push({ kind: 'slow', text: `SLOW ${repo.project} ${Math.round(r.ms / 1000)}s` });
    const failure = r.unknown.find((u) => String(u).startsWith('measure: '));
    if (failure) {
      out.push({ kind: 'fail', text: `FAIL ${repo.project} ${date}: ${failure}` });
      continue;
    }
    scored.push({ repo, homeDir, ...r });
  }
  for (const s of scored) {
    const { repo, homeDir } = s;
    try {
      const history = readNotes(homeDir, { beforeDate: date, days: HISTORY_DAYS });
      const fleet = scored.filter((o) => o !== s).map((o) => o.note);
      const { note, md } = finishNote(s.note, { history, fleet, facts: s.facts, evidence: s.evidence });
      const dirs = [homeDir];
      if (repoCopy) {
        const skip = repoCopySkip(repo.top, date, d.git);
        if (skip === null) dirs.push(path.join(repo.top, REPO_COPY_DIR));
        else out.push({ kind: 'skip', text: `repo copy skipped (${repo.project}): ${skip}` });
      }
      if (dryRun) {
        for (const dir of dirs) for (const ext of ['json', 'md']) out.push({ kind: 'would', text: `would write ${path.join(dir, `${date}.${ext}`)}` });
      } else {
        for (const f of writeNote(note, md, { dirs }).files) {
          if (f.startsWith('error ')) out.push({ kind: 'fail', text: `FAIL ${repo.project} ${date}: write ${f.slice('error '.length)}` });
        }
      }
      out.push({ kind: 'repo', text: repoLine(note, s.ms) });
      notes.push(note);
    } catch (err) {
      out.push({ kind: 'fail', text: `FAIL ${repo.project} ${date}: ${messageOf(err)}` });
    }
  }
  return { out, notes, skipped };
}

/**
 * The daily run: at low priority, each repository of this host scored for `date` (yesterday by default),
 * judged and written. Returns the report lines, the notes and the host summary. A dry run writes
 * nothing and says what it would write. Never throws on one repository's failure.
 */
export async function runDaily({
  harnessHome, host = null, now = Date.now(), date = yesterday(now), runtime = 'dev', repos = null, cfgFor = () => ({}),
  readyRowsFor = () => null, repoCopy = true, only = null, dryRun = false, deps = {},
} = {}) {
  if (typeof harnessHome !== 'string' || harnessHome === '') throw new TypeError('runDaily: harnessHome must be a non-empty string');
  dayWindow(date); // a bad date is the caller's error
  const d = withDeps(deps);
  try {
    d.setPriority(19);
  } catch {
    // not allowed here: run at the normal priority
  }
  const me = resolveHost(harnessHome, host);
  const sel = selectRepos({ harnessHome, host: me, repos, only });
  const lines = [...sel.lines];
  if (!sel.repos.length) return { lines, notes: [], summary: hostSummary([], { host: me, date }) };
  const r = await runDate({ harnessHome, host: me, date, runtime, repos: sel.repos, cfgFor, readyRowsFor, repoCopy, dryRun, deps });
  lines.push(...r.out.map((x) => x.text));
  return { lines, notes: r.notes, summary: hostSummary(r.notes, { host: me, date }) };
}

// ---- the host summary -----------------------------------------------------------------------------------

const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * One screen for the host: a title, one line per project (landed, lines, deployed, inFlight, share, usd,
 * flags and how many are not normal; null as n/a), then the not-normal flags across projects, alarms
 * first, at most 10. At most 24 lines, ASCII, deterministic.
 */
export function hostSummary(notes, { host, date } = {}) {
  const list = (Array.isArray(notes) ? notes : []).filter(isObj).sort((a, b) => byText(String(a.project), String(b.project)));
  const head = [`# ${ascii(host)} ${ascii(date)}`];
  const projects = list.map((n) => {
    const flags = Array.isArray(n.flags) ? n.flags.length : 0;
    const inFlight = Array.isArray(n.product?.inFlight) ? n.product.inFlight.length : null;
    return `- ${ascii(n.project)}: landed ${show(n.product?.landed)}, lines ${show(n.product?.lines)}, deployed ${show(n.product?.deployed)}, `
      + `inFlight ${show(inFlight)}, share ${show(n.harness?.share)}, usd ${show(n.spend?.usd)}, flags ${flags} (${notNormal(n)} not normal)`;
  });
  if (!projects.length) projects.push('- no notes');
  const rows = [];
  for (const n of list) {
    (Array.isArray(n.flags) ? n.flags : []).forEach((f, i) => {
      if (isObj(f) && !f.normal) rows.push({ project: String(n.project), f, i });
    });
  }
  rows.sort((a, b) => Number(a.f.kind !== 'alarm') - Number(b.f.kind !== 'alarm') || byText(a.project, b.project) || a.i - b.i);
  const shown = rows.slice(0, SUMMARY_MAX_FLAGS).map(({ project, f }) => `- ${ascii(project)} ${ascii(f.measure)} ${show(f.value)} (${ascii(bandText(f))}): ${show(f.cause)}`);
  const flagBlock = shown.length ? [`## not normal (${rows.length})`, ...shown] : [];
  const room = SUMMARY_MAX_LINES - head.length - flagBlock.length;
  const projectBlock = projects.length <= room ? projects : [...projects.slice(0, room - 1), `- ... ${projects.length - (room - 1)} more projects`];
  return `${[...head, ...projectBlock, ...flagBlock].join('\n')}\n`;
}
