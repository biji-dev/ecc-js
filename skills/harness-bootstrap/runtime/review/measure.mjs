// harness-bootstrap iteration review: one repository's day measured as the daily note's groups
// (contract C5), with the facts and the evidence the judge takes and the list of what could not be
// measured.
/**
 * WHY. The scanners each read one side of a day: what landed, where the wall time went, the test
 * runs, the guard's refusals, the owner's touches. The note needs them as one record, with the
 * dollars split between product and harness work, and the judge needs a few facts no scanner keeps
 * (stalls, harness units, follow-ups growth, a repo-local guard copy, a new library skill in the
 * repository). This module puts them
 * together for one window. It takes plain values (the sessions, the guard log, the bindings) and
 * reads the repository only through `git` and `readFile`, so a test passes its own. A value that
 * cannot be measured is null and its note path is in `unknown`; a measured zero is 0.
 * Read-only: git runs `log`, `diff`, `rev-list`, `rev-parse`, `show`, `ls-tree`, `ls-files` and
 * `worktree list`; nothing is written and nothing but git is spawned.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { liveRef as dueLiveRef, productUnits } from '../../templates/scripts/lib/harness-due-core.mjs';
import { escapedKpis, isHarnessUnit, markerUnits, mergedBranch, openFollowUps, stepYield } from '../../templates/scripts/lib/retro-core.mjs';
import { mainlineHistory, readVerdicts } from '../../templates/scripts/lib/retro-gather.mjs';
import { parseLedger } from '../../templates/scripts/lib/unit-cost-core.mjs';
import { sinceArg } from './git-since.mjs';
import { percentile } from './judge.mjs';
import { refusalCounts } from './scan/guard.mjs';
import { landings } from './scan/landed.mjs';
import { ownerTouches } from './scan/owner.mjs';
import { hookWaits, testRuns, testSummary } from './scan/tests.mjs';
import { childMap, labelAll, stalls, timeBuckets } from './scan/time.mjs';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const MAX_BUFFER = 64 * 1024 * 1024;
const ASK_MATCH_MS = 10_000;
const GUARD_FILE = /^(command-guard|edit-guard|harness-guard)\.(mjs|js|cjs|sh)$/;
// a repository skill lives under a dot directory (.claude/skills, .agents/skills, ...); a top-level
// skills/ is a plugin's own product. One that names only a library: reference/vendor-skill.md's
// `<vendor>-traps` name, the older -vendor and -vendor-behaviour names, or metadata.packages.
const REPO_SKILL = /^\.[^/]+\/skills\/([^/]+)\/SKILL\.md$/;
const LIBRARY_NAME = /-(traps|vendor|vendor-behaviour)$/;
const PACKAGES = /^\s*packages:\s*\S/m;
// A unit id as the step marker writes it: `harness/<slug>`, `SHOP-7`, a change slug.
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)?$/;
const STEPS_SUFFIX = '.steps.jsonl';
// The spans of a harness main session that are its working time.
const HOURS_BUCKETS = new Set(['work', 'tests', 'hooks', 'host', 'quota', 'permission']);
const PRORATED = ['spend.usd', 'spend.perUnit', 'harness.usd', 'harness.share'];
// claimToMergeH covers the product merges of this many days up to the window's end (C5).
const CLAIM_DAYS = 14;

function deepFreeze(o) {
  for (const v of Object.values(o)) if (v && typeof v === 'object') deepFreeze(v);
  return Object.freeze(o);
}

/** The bindings measure falls back to; S0's bindings loader fills the real ones. */
export const DEFAULTS = deepFreeze({
  mainline: 'main',
  liveRef: null,
  registry: '.claude/registry.md',
  idPattern: '[A-Z][A-Z0-9]*-[0-9]+',
  budgets: { fullMin: 15, scopedMin: 3 },
  paths: { product: '', records: '' },
  dirs: { steps: 'docs/plans', codexLedger: '.codex-runs' },
  log: { file: 'docs/harness/log.md', followUps: ['docs/harness/follow-ups.md'], notes: 'docs/harness/upstream-notes.md' },
});

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const round1 = (v) => Math.round(v * 10) / 10;
const round2 = (v) => Math.round(v * 100) / 100;
const iso = (t) => {
  const d = new Date(t);
  return Number.isNaN(d.getTime()) ? String(t) : d.toISOString();
};
const safeRef = (r) => typeof r === 'string' && r !== '' && !r.startsWith('-');

/** A cfg key replaces the default key; an object key replaces the default's keys one level deep. */
function config(cfg) {
  const given = isObj(cfg) ? cfg : {};
  const out = {};
  for (const [k, v] of Object.entries(DEFAULTS)) {
    const g = given[k];
    if (g === undefined) out[k] = isObj(v) ? { ...v } : v;
    else out[k] = isObj(v) && isObj(g) ? { ...v, ...g } : g;
  }
  return out;
}

/** A pattern binding as a RegExp without g or y; null for '' (change mode: no id matching, DEC-79); the default when it does not compile. */
function idRegExp(p) {
  if (p === '') return null;
  try {
    if (p instanceof RegExp) return new RegExp(p.source, p.flags.replace(/[gy]/g, ''));
    if (typeof p === 'string' && p) return new RegExp(p);
  } catch {
    // an invalid pattern falls back to the default
  }
  return new RegExp(DEFAULTS.idPattern);
}

/** `(args) => stdout` running `git -C top ...args` with no inherited GIT_* variable; '' on any error. */
function defaultGit(top) {
  return (args) => {
    const env = { ...process.env, GIT_OPTIONAL_LOCKS: '0' };
    for (const k of Object.keys(env)) if (k.startsWith('GIT_') && k !== 'GIT_OPTIONAL_LOCKS') delete env[k];
    try {
      return execFileSync('git', ['-C', top, ...args], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: MAX_BUFFER });
    } catch {
      return '';
    }
  };
}

/** A file's text, or null when it cannot be read. */
function defaultReadFile(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

// ---- sessions and units -----------------------------------------------------------------------------

/** The session's turns, sorted and merged where they overlap or touch, as [start, end]. */
function mergedTurns(session) {
  const turns = (Array.isArray(session?.turns) ? session.turns : [])
    .filter((x) => isNum(x?.start) && isNum(x?.end) && x.end >= x.start)
    .map((x) => [x.start, x.end])
    .sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const [a, b] of turns) {
    const last = out[out.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else out.push([a, b]);
  }
  return out;
}

const overlapMs = (a, b, lo, hi) => Math.max(0, Math.min(b, hi) - Math.max(a, lo));

/**
 * The fraction of a session's usage that falls in [sinceMs, untilMs): its merged turns' time inside
 * the window over their total; with no turns, its [startMs, endMs] overlap over its length; a
 * zero-length session 1 inside the window and 0 outside.
 */
export function prorate(session, { sinceMs, untilMs } = {}) {
  const lo = isNum(sinceMs) ? sinceMs : -Infinity;
  const hi = isNum(untilMs) ? untilMs : Infinity;
  const turns = mergedTurns(session);
  const total = turns.reduce((s, [a, b]) => s + (b - a), 0);
  if (total > 0) return Math.min(1, turns.reduce((s, [a, b]) => s + overlapMs(a, b, lo, hi), 0) / total);
  const a = session?.startMs;
  const b = session?.endMs;
  if (!isNum(a) || !isNum(b)) return 0;
  if (b > a) return Math.min(1, overlapMs(a, b, lo, hi) / (b - a));
  return a >= lo && a < hi ? 1 : 0;
}

/** A worktree branch's unit: `harness/<rest>` as itself, else the first id-pattern match; null when none or no pattern. */
function branchUnit(branch, idRx) {
  if (typeof branch !== 'string' || !branch) return null;
  if (branch.startsWith('harness/')) return branch;
  const m = idRx ? idRx.exec(branch) : null;
  return m ? m[0] : null;
}

/** A session's own units: its step-marker commands' units and the unit of the deepest worktree holding its cwd. */
function ownUnits(session, worktreeBranches, idRx) {
  const text = (Array.isArray(session?.tools) ? session.tools : [])
    .map((t) => (typeof t?.cmd === 'string' ? t.cmd : ''))
    .join('\n')
    .replaceAll('harness run unit-step.mjs ', 'unit-step.mjs ')
    .replaceAll('harness run unit-step ', 'unit-step.mjs ');
  const units = new Set(markerUnits(text));
  const cwd = session?.cwd;
  if (typeof cwd === 'string' && cwd) {
    let best = null;
    for (const [wt, branch] of worktreeBranches ?? []) {
      if (typeof wt !== 'string' || !wt) continue;
      const root = wt.replace(/\/+$/, '') || '/';
      if ((cwd === root || cwd.startsWith(root === '/' ? '/' : `${root}/`)) && (best === null || root.length > best.root.length)) best = { root, branch };
    }
    const u = best ? branchUnit(best.branch, idRx) : null;
    if (u) units.add(u);
  }
  return units;
}

/**
 * Each session id -> the units it worked on: the units of its `unit-step.mjs <unit>` commands (the
 * v14 `harness run unit-step` form read as the same), plus its worktree's unit (`worktreeBranches`:
 * worktree path -> branch). A subagent or child session also gets its root ancestor's units.
 */
export function unitsOfSessions(sessions, { worktreeBranches = new Map(), idPattern = DEFAULTS.idPattern } = {}) {
  const idRx = idRegExp(idPattern);
  const list = (Array.isArray(sessions) ? sessions : []).filter(isObj);
  const byId = new Map();
  const own = new Map();
  for (const s of list) {
    if (!byId.has(s.id)) byId.set(s.id, s);
    const units = ownUnits(s, worktreeBranches, idRx);
    const prev = own.get(s.id);
    own.set(s.id, prev ? new Set([...prev, ...units]) : units);
  }
  const rootOf = (s) => {
    let cur = s;
    const seen = new Set([s.id]);
    while (cur?.parentId && byId.has(cur.parentId) && !seen.has(cur.parentId)) {
      seen.add(cur.parentId);
      cur = byId.get(cur.parentId);
    }
    return cur;
  };
  const out = new Map();
  for (const s of list) {
    const units = new Set(own.get(s.id));
    if (s.parentId) {
      const root = rootOf(s);
      if (root && root.id !== s.id) for (const u of own.get(root.id) ?? []) units.add(u);
    }
    out.set(s.id, units);
  }
  return out;
}

/** 'harness' (every unit a harness unit), 'product' (at least one product unit) or null (no unit). */
function sessionKind(units) {
  if (!units || units.size === 0) return null;
  return [...units].every(isHarnessUnit) ? 'harness' : 'product';
}

/** The sessions with the tools a guard-log `ask` line points at (same session, within 10 s) made permission waits. */
function withAsks(sessions, guardLog) {
  const asks = new Map();
  for (const l of Array.isArray(guardLog) ? guardLog : []) {
    if (l?.decision !== 'ask' || l.session === null || l.session === undefined) continue;
    const t = isNum(l.t) ? l.t : Date.parse(l.at);
    if (!isNum(t)) continue;
    if (!asks.has(l.session)) asks.set(l.session, []);
    asks.get(l.session).push(t);
  }
  return sessions.map((s) => {
    const ts = asks.get(s.id);
    if (!ts || !Array.isArray(s.tools)) return s;
    let changed = false;
    const tools = s.tools.map((tool) => {
      if (!isObj(tool) || (tool.waitKind !== null && tool.waitKind !== undefined) || !ts.some((t) => Math.abs(tool.t - t) <= ASK_MATCH_MS)) return tool;
      changed = true;
      return { ...tool, waitKind: 'permission' };
    });
    return changed ? { ...s, tools } : s;
  });
}

// ---- repository reads ------------------------------------------------------------------------------

/** `git worktree list --porcelain` -> [{ path, branch }] (branch null when detached). */
function worktreeList(git) {
  const out = [];
  let cur = null;
  for (const line of String(git(['worktree', 'list', '--porcelain']) ?? '').split('\n')) {
    if (line.startsWith('worktree ')) {
      cur = { path: line.slice('worktree '.length), branch: null };
      out.push(cur);
    } else if (cur && line.startsWith('branch refs/heads/')) cur.branch = line.slice('branch refs/heads/'.length);
  }
  return out;
}

/** A marker time: a number of ms or an ISO string; null otherwise. */
function markerTime(v) {
  if (isNum(v)) return v;
  if (typeof v === 'string') {
    const t = Date.parse(v);
    return isNum(t) ? t : null;
  }
  return null;
}

/** A steps file's marker times in file order (a torn or foreign line skipped). */
function markerTimes(text) {
  const out = [];
  for (const line of String(text ?? '').split('\n')) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line);
      const t = isObj(e) ? markerTime(e.t) : null;
      if (t !== null) out.push(t);
    } catch {
      // a torn line
    }
  }
  return out;
}

const lineCount = (text) => (text ? text.split('\n').length - (text.endsWith('\n') ? 1 : 0) : 0);

/** Added and removed note lines (not blank, not a heading) in a `git log -p` text, hunk lines only. */
function noteChanges(text) {
  let opened = 0;
  let closed = 0;
  let inHunk = false;
  for (const line of String(text ?? '').split('\n')) {
    if (line.startsWith('\x1e') || line.startsWith('diff --git ')) {
      inHunk = false;
      continue;
    }
    if (line.startsWith('@@')) {
      inHunk = true;
      continue;
    }
    if (!inHunk || (line[0] !== '+' && line[0] !== '-')) continue;
    if (line.startsWith('+++') || line.startsWith('---')) continue;
    const body = line.slice(1).trim();
    if (!body || body.startsWith('#')) continue;
    if (line[0] === '+') opened += 1;
    else closed += 1;
  }
  return { opened, closed };
}

const evidenceLine = (item) => `${item.sessionId ?? 'log'} ${iso(item.t)} ${item.rule} ${String(item.cmd ?? '').replace(/\s+/g, ' ').slice(0, 80)}`;

// ---- measure: the shared context, then one function per group ------------------------------------------

/** Everything the group functions share: the bindings, the readers, the sessions and their units. */
function context({ top, sessions, sinceMs, untilMs, now, cfg, guardLog, roots, git, readFile, env }) {
  const c = config(cfg);
  const unknown = new Set();
  const read = (file) => {
    try {
      const t = readFile(file);
      return typeof t === 'string' ? t : null;
    } catch {
      return null;
    }
  };
  const run = (args) => {
    try {
      return String(git(args) ?? '');
    } catch {
      return '';
    }
  };
  const guarded = (fn, fallback, paths = []) => {
    try {
      return fn();
    } catch {
      for (const p of paths) unknown.add(p);
      return fallback;
    }
  };
  const list = (Array.isArray(sessions) ? sessions : []).filter(isObj);
  const wts = worktreeList(run);
  const worktreeBranches = new Map(wts.filter((w) => w.branch).map((w) => [w.path, w.branch]));
  const units = guarded(() => unitsOfSessions(list, { worktreeBranches, idPattern: c.idPattern }), new Map());
  const adjusted = withAsks(list, guardLog);
  const win = { sinceMs, untilMs };
  const ctx = {
    top, sinceMs, untilMs, now, env, c, unknown, read, run, guarded, list, adjusted, win,
    idRx: idRegExp(c.idPattern),
    estimated: new Set(),
    evidence: {},
    sinceIso: iso(sinceMs),
    untilIso: iso(untilMs - 1), // the retro libraries' windows include their end
    mainOk: safeRef(c.mainline) && run(['rev-parse', '--verify', '--quiet', `${c.mainline}^{commit}`]).trim() !== '',
    stepRoots: [...new Set([top, ...wts.map((w) => w.path), ...(Array.isArray(roots) ? roots : [])].filter((r) => typeof r === 'string' && r))],
    stepsDir: String(c.dirs?.steps ?? DEFAULTS.dirs.steps).replace(/\/+$/, ''),
    unitsOf: (s) => units.get(s.id) ?? new Set(),
    runs: guarded(() => testRuns(adjusted, win), []),
    waits: guarded(() => hookWaits(adjusted, win), []),
  };
  const cache = new Map();
  ctx.markersOf = (id) => {
    if (!cache.has(id)) cache.set(id, readMarkers(ctx, id));
    return cache.get(id);
  };
  ctx.claim = (id) => ctx.markersOf(id).claim;
  ctx.listedIds = listedStepIds(ctx);
  return ctx;
}

/** A unit's marker times over every root's steps file, and its claim: the earliest first marker. */
function readMarkers({ stepRoots, stepsDir, read }, id) {
  const times = [];
  const firsts = [];
  if (SAFE_ID.test(id) && !id.includes('..')) {
    for (const root of stepRoots) {
      const ts = markerTimes(read(path.join(root, stepsDir, `${id}${STEPS_SUFFIX}`)));
      if (ts.length) firsts.push(ts[0]);
      times.push(...ts);
    }
  }
  return { times: times.sort((a, b) => a - b), claim: firsts.length ? Math.min(...firsts) : null };
}

/** The unit ids of every steps file under each root's steps directory, tracked or not. */
function listedStepIds({ stepRoots, stepsDir, run }) {
  const ids = new Set();
  for (const root of stepRoots) {
    for (const rel of run(['-C', root, 'ls-files', '-co', '--', stepsDir]).split('\n')) {
      if (!rel.startsWith(`${stepsDir}/`) || !rel.endsWith(STEPS_SUFFIX)) continue;
      const id = rel.slice(stepsDir.length + 1, -STEPS_SUFFIX.length);
      if (SAFE_ID.test(id)) ids.add(id);
    }
  }
  return ids;
}

const TIME_KEYS = ['work', 'owner', 'host', 'tests', 'hooks', 'quota', 'permission', 'silent', 'parked'];
const TEST_KEYS = ['fullRuns', 'fullMin', 'scopedMin', 'hookMin', 'redNoDefect', 'rerunSameTree'];
const GUARD_KEYS = ['real', 'habit', 'falseAlarm', 'selfFail', 'falseAsk'];
const OWNER_KEYS = ['prompts', 'goAheads', 'cards', 'frozenMin'];
const nulls = (keys) => Object.fromEntries(keys.map((k) => [k, null]));
const pathsOf = (group, keys) => keys.map((k) => `${group}.${k}`);

function measureTime({ guarded, adjusted, runs, waits, sinceMs, untilMs }) {
  return guarded(() => timeBuckets(adjusted, { runs, waits, sinceMs, untilMs }), nulls(TIME_KEYS), pathsOf('time', TIME_KEYS));
}

function measureTests({ guarded, list, sinceMs, untilMs, c }) {
  const read = () => {
    const { directMin: _directMin, ...rest } = testSummary(list, { sinceMs, untilMs, budgets: c.budgets });
    return rest;
  };
  return guarded(read, { ...nulls(TEST_KEYS), budgetBreach: [] }, pathsOf('tests', TEST_KEYS));
}

function measureGuard(ctx, guardLog) {
  const { guarded, list, sinceMs, untilMs, unitsOf, evidence } = ctx;
  const isTestSession = (s) => [...unitsOf(s)].some((u) => /guard/i.test(u) && isHarnessUnit(u));
  const read = () => {
    const r = refusalCounts(list, { sinceMs, untilMs, guardLog: Array.isArray(guardLog) ? guardLog : [], isTestSession });
    const items = {
      'guard.falseAlarm': r.items.filter((i) => i.class === 'falseAlarm' && i.decision === 'deny'),
      'guard.selfFail': r.items.filter((i) => i.class === 'selfFail'),
      'guard.falseAsk': r.items.filter((i) => i.class === 'falseAlarm' && i.decision === 'ask'),
    };
    for (const [k, v] of Object.entries(items)) if (v.length) evidence[k] = v.slice(0, 3).map(evidenceLine);
    return Object.fromEntries(GUARD_KEYS.map((k) => [k, r[k]]));
  };
  return guarded(read, nulls(GUARD_KEYS), pathsOf('guard', GUARD_KEYS));
}

function measureOwner({ guarded, adjusted, sinceMs, untilMs, runs, waits }) {
  return guarded(() => ownerTouches(adjusted, { sinceMs, untilMs, runs, waits }), nulls(OWNER_KEYS), pathsOf('owner', OWNER_KEYS));
}

const landingLines = (l) => (l.lines?.product ?? 0) + (l.lines?.test ?? 0);

/** product{landed, lines, deployed, inFlight, claimToMergeH} and the product landings in the window. */
function measureProduct(ctx) {
  const { c, unknown, evidence, mainOk, guarded, run, top, sinceMs, untilMs } = ctx;
  const product = { landed: null, lines: null, deployed: null, inFlight: [], claimToMergeH: { p50: null, max: null } };
  let mine = [];
  const all = mainOk ? guarded(() => landings(top, { sinceMs, untilMs, ref: c.mainline, paths: c.paths, git: run }), null) : null;
  if (all) {
    mine = all.filter((l) => l.class === 'product' || l.class === 'mixed');
    product.landed = mine.length;
    product.lines = mine.reduce((s, l) => s + landingLines(l), 0);
    if (mine.length) evidence['product.landed'] = mine.slice(0, 3).map((l) => `${l.sha.slice(0, 12)} ${l.class} +${landingLines(l)} ${String(l.subject ?? '').slice(0, 60)}`);
  } else {
    unknown.add('product.landed');
    unknown.add('product.lines');
  }
  product.deployed = all ? deployedCount(ctx, mine) : null;
  if (product.deployed === null) unknown.add('product.deployed');
  const flight = inFlight(ctx);
  product.inFlight = flight.rows;
  // C5: over the units landed in the last 14 days, not the day alone
  const recent = mainOk
    ? guarded(() => landings(top, { sinceMs: untilMs - CLAIM_DAYS * DAY, untilMs, ref: c.mainline, paths: c.paths, git: run }), [])
    : [];
  product.claimToMergeH = claimToMerge(ctx, recent.filter((l) => l.class === 'product' || l.class === 'mixed'));
  return { product, mine, inFlightIds: flight.ids };
}

/** The product landings the live ref holds; null with no live ref or one git does not know. */
function deployedCount({ c, env, run, sinceMs }, mine) {
  const live = c.liveRef ?? dueLiveRef(env ?? {});
  if (!safeRef(live) || run(['rev-parse', '--verify', '--quiet', `${live}^{commit}`]).trim() === '') return null;
  const shas = new Set(run(['rev-list', sinceArg(Math.floor(sinceMs / 1000) - 86400), live, '--']).split('\n').filter(Boolean));
  return mine.filter((l) => shas.has(l.sha)).length;
}

/**
 * The registry's text as of the scored day: the file at the last first-parent mainline commit at or
 * before `untilMs`, empty or not; '' when that commit lacks the file but a mainline commit ever touched
 * it (added later, or removed before); the working-tree file when there is no such commit or the
 * mainline never held the file.
 */
function registryText({ read, run, top, c, mainOk, untilMs }) {
  const rel = path.posix.normalize(String(c.registry ?? '').replace(/\\/g, '/'));
  if (mainOk && rel !== '.' && !rel.startsWith('../') && !path.posix.isAbsolute(rel)) {
    const sha = run(['rev-list', '-1', '--first-parent', `--until=@${Math.floor(untilMs / 1000)}`, c.mainline, '--']).trim();
    if (/^[0-9a-f]{40,64}$/.test(sha)) {
      // run gives '' both for an empty file and for a failure: the size tells them apart
      const holds = (rev) => /^\d+$/.test(run(['cat-file', '-s', `${rev}:./${rel}`]).trim());
      if (holds(sha)) return run(['show', `${sha}:./${rel}`]);
      if (/^[0-9a-f]{40,64}$/.test(run(['log', '-1', '--format=%H', c.mainline, '--', rel]).trim())) return '';
    }
  }
  return read(path.join(top, c.registry));
}

/**
 * The registry's product units of the scored day, each aged from its claim, oldest first. A unit
 * claimed at or after `untilMs` was not in flight that day; an age is never below 0.
 */
function inFlight(ctx) {
  const { unknown, guarded, claim, now, untilMs } = ctx;
  const text = registryText(ctx);
  if (text === null) {
    unknown.add('product.inFlight');
    return { ids: [], rows: [] };
  }
  const ids = guarded(() => productUnits(text), [], ['product.inFlight']).filter((id) => {
    const at = claim(id);
    return at === null || at < untilMs;
  });
  const rows = ids
    .map((id) => {
      const at = claim(id);
      return { id, ageH: at === null ? null : Math.max(0, round1((now - at) / HOUR)) };
    })
    .sort((a, b) => Number(a.ageH === null) - Number(b.ageH === null) || (b.ageH ?? 0) - (a.ageH ?? 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { ids, rows };
}

/** Hours from each product merge's claim to the merge: {p50, max}, nulls (and unknown) with none. */
function claimToMerge({ idRx, claim, unknown }, mine) {
  const hours = [];
  for (const l of mine) {
    if (!l.merge) continue;
    const branch = mergedBranch(l.subject);
    const m = idRx ? (branch !== null ? idRx.exec(branch) : null) ?? idRx.exec(String(l.subject ?? '')) : null;
    const at = m ? claim(m[0]) : null;
    const h = at === null ? -1 : (l.t - at) / HOUR;
    if (h >= 0) hours.push(h);
  }
  if (!hours.length) {
    unknown.add('product.claimToMergeH');
    return { p50: null, max: null };
  }
  return { p50: round1(percentile(hours, 0.5)), max: round1(Math.max(...hours)) };
}

/** The dollars in the window, all and harness, prorated; each session's kind. */
function dollars({ list, unitsOf, win, estimated }) {
  let all = 0;
  let harness = 0;
  const kinds = new Map();
  for (const s of list) {
    const u = unitsOf(s);
    const kind = sessionKind(u);
    kinds.set(s.id, kind);
    if (kind === 'product' && [...u].some(isHarnessUnit)) estimated.add('harness.share');
    const usd = isNum(s.usage?.usd) ? s.usage.usd : 0;
    const f = prorate(s, win);
    if (f > 0 && f < 1) for (const p of PRORATED) estimated.add(p);
    all += usd * f;
    if (kind === 'harness') harness += usd * f;
  }
  return { all, harness, kinds };
}

/** Each meter's value from the session with the latest end that has it. */
function latestMeters(list) {
  const meters = {};
  const at = {};
  for (const s of list) {
    if (!isObj(s.meters)) continue;
    const end = isNum(s.endMs) ? s.endMs : -Infinity;
    for (const [name, v] of Object.entries(s.meters)) {
      if (!isNum(v) || (name in at && end < at[name])) continue;
      at[name] = end;
      meters[name] = v;
    }
  }
  return meters;
}

/**
 * Working hours, in one labelling pass: `harness`, of the harness main sessions and of the main
 * sessions with a harness child; `all`, of every main session (no parentId). Both null on a failure.
 */
function workingHours({ guarded, adjusted, runs, waits, sinceMs, untilMs }, kinds) {
  const read = () => {
    const kids = childMap(adjusted);
    let harnessMs = 0;
    let allMs = 0;
    for (const { session, spans } of labelAll(adjusted, { runs, waits, sinceMs, untilMs })) {
      if (session.parentId) continue;
      const counted = kinds.get(session.id) === 'harness' || (kids.get(session.id) ?? []).some((k) => kinds.get(k) === 'harness');
      for (const x of spans) {
        if (!HOURS_BUCKETS.has(x.bucket)) continue;
        allMs += x.end - x.start;
        if (counted) harnessMs += x.end - x.start;
      }
    }
    return { harness: harnessMs / HOUR, all: allMs / HOUR };
  };
  return guarded(read, { harness: null, all: null }, ['harness.hours']);
}

/** C5 share: harness spend over all spend; by working hours when the day's spend is $0 (unpriced models). */
function harnessShare(usd, hours, unknown) {
  if (usd.all > 0) return round2(usd.harness / usd.all);
  if (hours.harness === null || hours.all === null) {
    unknown.add('harness.share');
    return null;
  }
  return hours.all > 0 ? round2(hours.harness / hours.all) : 0;
}

/** Upstream-notes candidates opened and closed on the mainline in the window. */
function noteCandidates({ mainOk, run, c, sinceMs, untilMs, unknown }) {
  if (!mainOk) {
    unknown.add('harness.opened');
    unknown.add('harness.closed');
    return { opened: null, closed: null };
  }
  const notes = String(c.log?.notes ?? DEFAULTS.log.notes);
  return noteChanges(run([
    'log', '--no-show-signature', c.mainline, sinceArg(sinceMs / 1000), `--until=@${Math.floor((untilMs - 1) / 1000)}`,
    '--format=%x1e%H', '-p', '--no-color', '--no-renames', '--', notes,
  ]));
}

/** The harness units with a session or a steps marker in the window, each with its own dollars and span. */
function harnessUnitsOf({ list, unitsOf, listedIds, markersOf, sinceMs, untilMs }) {
  const ids = new Set();
  for (const s of list) {
    if (s.startMs < untilMs && s.endMs >= sinceMs) for (const u of unitsOf(s)) if (isHarnessUnit(u)) ids.add(u);
  }
  for (const id of listedIds) if (isHarnessUnit(id) && markersOf(id).times.some((t) => t >= sinceMs && t < untilMs)) ids.add(id);
  const usdOf = (s) => (isNum(s.usage?.usd) ? s.usage.usd : 0);
  return [...ids]
    .map((id) => {
      const mine = list.filter((s) => unitsOf(s).has(id));
      const { times } = markersOf(id);
      const starts = [...times.slice(0, 1), ...mine.map((s) => s.startMs).filter(isNum)];
      const ends = [...times.slice(-1), ...mine.map((s) => s.endMs).filter(isNum)];
      return {
        id,
        usd: round2(mine.filter((s) => unitsOf(s).size === 1).reduce((a, s) => a + usdOf(s), 0)),
        startMs: starts.length ? Math.min(...starts) : null,
        endMs: ends.length ? Math.max(...ends) : null,
      };
    })
    .sort((a, b) => (a.startMs ?? Infinity) - (b.startMs ?? Infinity) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

/** quality{reverts, fix7d, p0p1ByStep} and the review rounds that found a P0 or P1. */
function measureQuality({ mainOk, guarded, top, sinceMs, untilMs, c, sinceIso, untilIso, unknown, read }) {
  const none = { merges: null, fixes: null };
  const history = mainOk ? guarded(() => mainlineHistory(top, { sinceMs, untilMs, ref: c.mainline, sinceArg }), none) : none;
  const escaped = guarded(() => escapedKpis({ merges: history.merges ?? null, fixes: history.fixes ?? null, open: [] }, sinceIso, untilIso), { reverts: null, fixes: null });
  const quality = { reverts: escaped.reverts, fix7d: escaped.fixes, p0p1ByStep: {} };
  if (quality.reverts === null) unknown.add('quality.reverts');
  if (quality.fix7d === null) unknown.add('quality.fix7d');
  let p1Rounds = 0;
  const ledgerFile = path.join(top, String(c.dirs?.codexLedger ?? DEFAULTS.dirs.codexLedger), 'ledger.jsonl');
  const text = read(ledgerFile);
  if (text !== null) {
    guarded(() => {
      const entries = parseLedger(text);
      const verdicts = guarded(() => readVerdicts(ledgerFile, entries, sinceMs), new Map());
      for (const row of stepYield(entries, verdicts, { since: sinceIso, until: untilIso })) {
        if (row.p0p1 > 0) quality.p0p1ByStep[row.kind] = row.p0p1;
        p1Rounds += row.hits;
      }
    }, null);
  }
  return { quality, p1Rounds };
}

/** Open follow-up rows on the mainline at untilMs, 7 and 14 days before; null when no file is in history. */
function followUpsAt({ mainOk, run, c, untilMs, guarded }) {
  if (!mainOk) return null;
  const files = [c.log?.followUps].flat().filter((f) => typeof f === 'string' && f);
  const counts = {};
  let found = false;
  for (const [k, at] of [['now', untilMs], ['d7', untilMs - 7 * DAY], ['d14', untilMs - 14 * DAY]]) {
    counts[k] = 0;
    const sha = run(['rev-list', '-1', '--first-parent', `--before=@${Math.floor(at / 1000)}`, c.mainline, '--']).trim();
    if (!/^[0-9a-f]{40,64}$/.test(sha)) continue;
    for (const f of files) {
      const text = run(['show', `${sha}:${f}`]);
      if (!text) continue;
      found = true;
      counts[k] += guarded(() => openFollowUps(text).length, 0);
    }
  }
  return found ? counts : null;
}

/** The longest repo-local guard copy on the mainline, in lines; 0 with none, null without a mainline. */
function guardFileLinesOf({ mainOk, run, c, evidence }) {
  if (!mainOk) return null;
  let largest = null;
  for (const p of run(['ls-tree', '-r', '-z', '--name-only', c.mainline]).split('\0')) {
    if (!p || !GUARD_FILE.test(path.posix.basename(p))) continue;
    const n = lineCount(run(['show', `${c.mainline}:${p}`]));
    if (largest === null || n > largest.n) largest = { p, n };
  }
  if (!largest) return 0;
  evidence['guard.fileLines'] = [`${largest.p} ${largest.n}`];
  return largest.n;
}

/**
 * The repository skills added on the mainline in the window that name only a library, sorted, each
 * path's evidence `<path> <sha12>` (the first-parent commit that added it); [] with none, null without a
 * mainline.
 */
function librarySkillsOf({ mainOk, run, c, sinceMs, untilMs, evidence }) {
  if (!mainOk) return null;
  const added = new Map();
  let sha = '';
  const log = run([
    'log', '--no-show-signature', '--first-parent', '--diff-merges=first-parent', '--diff-filter=A', '--no-renames', '--name-only',
    sinceArg(sinceMs / 1000), `--until=@${Math.floor((untilMs - 1) / 1000)}`, '--format=%x1e%H', c.mainline,
    '--', ':(glob).*/skills/*/SKILL.md',
  ]);
  for (const raw of log.split('\n')) {
    if (raw.startsWith('\x1e')) {
      sha = raw.slice(1).trim();
      continue;
    }
    const p = raw.trim();
    const m = REPO_SKILL.exec(p);
    if (!m || added.has(p) || !/^[0-9a-f]{40,64}$/.test(sha)) continue;
    const head = /^---\n([\s\S]*?)\n---/.exec(run(['show', `${sha}:${p}`]).replace(/\r\n?/g, '\n'));
    if (LIBRARY_NAME.test(m[1]) || (head && PACKAGES.test(head[1]))) added.set(p, sha);
  }
  const paths = [...added.keys()].sort();
  if (paths.length) evidence['repo.librarySkill'] = paths.map((p) => `${p} ${added.get(p).slice(0, 12)}`);
  return paths;
}

/** Hours since the latest claim before `untilMs` of a product unit with a steps file in any root; null with none. */
function hoursSinceClaimOf({ listedIds, claim, now, untilMs }, inFlightIds) {
  const ids = [...new Set([...inFlightIds, ...[...listedIds].filter((id) => !isHarnessUnit(id))])];
  const claims = ids.map(claim).filter((t) => isNum(t) && t < untilMs);
  return claims.length ? Math.max(0, round1((now - Math.max(...claims)) / HOUR)) : null;
}

/** `values` as a group none of whose keys was measured: each `<group>.<key>` added to `unknown`. */
function unmeasured(unknown, group, values) {
  for (const k of Object.keys(values)) unknown.add(`${group}.${k}`);
  return values;
}

/**
 * One repository's window [sinceMs, untilMs) as the note's groups, the judge's facts and evidence, and
 * the note paths that could not be measured (`unknown`). Synchronous; reads only through `git` and
 * `readFile`; never throws on bad data. `sessions` null (not a list) means a session source could not
 * be read: see the rule in the body.
 */
export function measure({
  top,
  sessions,
  sinceMs,
  untilMs,
  now = untilMs,
  cfg = {},
  guardLog = [],
  roots = [top],
  git = defaultGit(top),
  readFile = defaultReadFile,
  env = process.env,
  readyRows = null,
} = {}) {
  const ctx = context({ top, sessions, sinceMs, untilMs, now, cfg, guardLog, roots, git, readFile, env });
  const { unknown } = ctx;
  // DEC-22, a session source that could not be read: `sessions` is null, not a list, and every value
  // derived from sessions is null with its path in `unknown`: time.work, time.owner, time.host,
  // time.tests, time.hooks, time.quota, time.permission, time.silent, time.parked; tests.fullRuns,
  // tests.fullMin, tests.scopedMin, tests.hookMin, tests.redNoDefect, tests.rerunSameTree and
  // tests.budgetBreach ([], an array the schema keeps non-null); owner.prompts, owner.goAheads,
  // owner.cards, owner.frozenMin; spend.usd, spend.perUnit and spend.meters ({}, non-null in the
  // schema); harness.share, harness.usd, harness.hours; every guard count (a refusal's class needs its
  // session, and transcript refusals live in sessions alone); and the facts stalls and harnessUnits
  // (null), estimated ([]). Still measured: product (git, the registry, the steps markers),
  // harness.opened and harness.closed (git), quality, and the facts from git and markers.
  const known = Array.isArray(sessions);
  const time = known ? measureTime(ctx) : unmeasured(unknown, 'time', nulls(TIME_KEYS));
  const tests = known ? measureTests(ctx) : unmeasured(unknown, 'tests', { ...nulls(TEST_KEYS), budgetBreach: [] });
  const guard = known ? measureGuard(ctx, guardLog) : unmeasured(unknown, 'guard', nulls(GUARD_KEYS));
  const owner = known ? measureOwner(ctx) : unmeasured(unknown, 'owner', nulls(OWNER_KEYS));
  const { product, inFlightIds } = measureProduct(ctx);

  let spend;
  let harness;
  if (known) {
    const usd = dollars(ctx);
    spend = { usd: round2(usd.all), perUnit: null, meters: latestMeters(ctx.list) };
    if (isNum(product.landed) && product.landed > 0) spend.perUnit = round2(usd.all / product.landed);
    else unknown.add('spend.perUnit');
    const hours = workingHours(ctx, usd.kinds);
    harness = {
      share: harnessShare(usd, hours, unknown),
      usd: round2(usd.harness),
      hours: hours.harness === null ? null : round1(hours.harness),
      ...noteCandidates(ctx),
    };
  } else {
    spend = unmeasured(unknown, 'spend', { usd: null, perUnit: null, meters: {} });
    harness = { ...unmeasured(unknown, 'harness', { share: null, usd: null, hours: null }), ...noteCandidates(ctx) };
  }
  const { quality, p1Rounds } = measureQuality(ctx);

  const facts = {
    readyRows,
    hoursSinceClaim: hoursSinceClaimOf(ctx, inFlightIds),
    stalls: known ? ctx.guarded(() => stalls(ctx.adjusted, { sinceMs, untilMs, runs: ctx.runs, waits: ctx.waits }), []) : null,
    harnessUnits: known ? harnessUnitsOf(ctx) : null,
    followUps: followUpsAt(ctx),
    guardFileLines: guardFileLinesOf(ctx),
    librarySkills: librarySkillsOf(ctx),
    p1Rounds,
    ownerDecisions: 0,
    estimated: [...ctx.estimated],
  };
  return {
    groups: { product, time, tests, harness, guard, spend, quality, owner },
    facts,
    evidence: ctx.evidence,
    unknown: [...ctx.unknown],
  };
}
