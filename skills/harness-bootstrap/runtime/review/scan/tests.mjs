// Test time of an iteration from the Session records (contract K1): every gate run and direct test
// run with its minutes inside the window, the agents' waits on `git commit` / `git merge` hooks, FULL
// runs repeated on an unchanged tree, red FULL runs that went green with no change, and runs over the
// time budget. Pure: no file, process or clock is read.

const HOUR = 3_600_000;
const HOOK_WAIT_MAX = 4 * HOUR;

// ---- commands -------------------------------------------------------------------------------------

// A heredoc body and a quoted string are text, never an invocation.
const HEREDOC_RX = /<<-?\s*['"]?(\w+)['"]?[^\n]*\n[\s\S]*?\n\s*\1\b/g;
const QUOTED_RX = /"(?:[^"\\]|\\.)*"|'[^']*'/g;
// What a segment may start with before the program it runs: a cd, env assignments, a wrapper.
const PREFIX_RX = /^(?:cd \S+ (?:&&|;) ?|export \S+ (?:&&|;) ?|(?:\w+=\S* )+|env(?: -u \S+| -i| \w+=\S*)* |timeout(?: -\S+(?: \d+\w?)?)* \d+\w? |nice(?: -n -?\d+| -\d+)? |nohup |exec |command |time |set -\w+;? ?|(?:then|do|else) |[({]\s*)/;

function normCmd(c) {
  let s = String(c ?? '').replace(/\s+/g, ' ').trim();
  for (let i = 0; i < 8; i++) {
    const next = s.replace(PREFIX_RX, '');
    if (next === s) break;
    s = next;
  }
  return s;
}

/** The executed segments of a shell command: heredoc bodies and quoted strings dropped, split on && || ; | and newlines. */
export function segments(cmd) {
  const s = String(cmd ?? '').replace(HEREDOC_RX, '<<HEREDOC').replace(QUOTED_RX, 'Q');
  return s.split(/&&|\|\||;|\||\n/).map(normCmd).filter(Boolean);
}

const PM = '(?:pnpm|npm|yarn|bun)(?: (?:--dir|-C|--filter|--prefix|-F|-w|--cwd) \\S+)*';
const TEST_SEG = new RegExp(
  '^(?:' + PM + '(?: run)? (?:test|e2e|test:\\S+|check|verify|gate|ci)\\b' +
    '|(?:' + PM + ' exec |npx |bunx (?:--bun )?|pnpm dlx )?(?:vitest|jest|playwright test|playwright|pytest|detox)\\b' +
    '|bun test\\b|python3? -m pytest\\b|go test\\b|cargo test\\b|node (?:--\\S+ )*--test\\b' +
    '|node \\S*(?:run-counted|run-all|test-runner)\\S*|\\S*harness-gate\\S*|turbo (?:run )?test\\b|\\S*test:e2e\\b)',
);
const TYPECHECK_SEG = new RegExp('^(?:' + PM + '(?: run| exec)? (?:typecheck|type-check|check-types|tsc)\\b|(?:npx |bunx )?tsc\\b)');
const LINT_SEG = new RegExp('^(?:' + PM + '(?: run| exec)? (?:lint\\S*|eslint|biome|prettier)\\b|(?:npx |bunx )?(?:eslint|biome|prettier|markdownlint\\S*)\\b|shellcheck\\b)');
const BUILD_SEG = new RegExp('^(?:' + PM + '(?: run)? build\\b|(?:npx )?(?:next|vite) build\\b|expo export\\b)');
// run-gates.sh run as a program (a grep, cat or echo that names it starts with that program instead).
const GATES_SEG = /^(?:(?:bash|sh|zsh)(?: -\w+)* )?(?:\S*\/)?run-gates\.sh(?:\s|$)|^(?:(?:node|npx|bunx) (?:--\S+ )*)?(?:\S*\/)?harness(?:\.m?js)? gates(?:\s|$)/;
const OPT = (name) => new RegExp(`(?:^|\\s)--${name}(?:\\s|=|$)`);
const LIST_OPT = OPT('list');
const SNAPSHOT_OPT = OPT('snapshot');
const SINCE_OPT = OPT('since');
const GIT_OPTS = '(?: -C \\S+| -c \\S+| --no-pager)*';
const COMMIT_SEG = new RegExp(`^git${GIT_OPTS} (commit|merge)(?![\\w-])`);
// A git command that changes the working tree or the branch.
const CHANGE_SEG = new RegExp(`^git${GIT_OPTS} (?:commit|merge|checkout|switch|reset|rebase|pull|cherry-pick|restore|stash pop|am)(?![\\w-])`);

function testScope(seg) {
  const tail = seg.replace(TEST_SEG, '');
  if (/(?:--related|--changed|--findRelatedTests|-t |--testNamePattern|--grep|--project |--kind \S+)/.test(tail)) return 'scoped';
  if (/(?:^|\s)(?:\S*\/\S+|\S+\.(?:test|spec)\.\w+|\S+\.test\.m?js)/.test(tail)) return 'scoped';
  return 'full';
}

/**
 * What a shell command runs, by the first kind any segment matches in this order: gates (scope full,
 * scoped with --since, snapshot with --snapshot; --list is no run), test (full or scoped), typecheck,
 * lint, build, commit / merge; else other.
 */
export function commandKind(cmd) {
  const segs = segments(cmd);
  for (const seg of segs) {
    if (!GATES_SEG.test(seg) || LIST_OPT.test(seg)) continue;
    return { kind: 'gates', scope: SNAPSHOT_OPT.test(seg) ? 'snapshot' : SINCE_OPT.test(seg) ? 'scoped' : 'full' };
  }
  const test = segs.find((s) => TEST_SEG.test(s));
  if (test !== undefined) return { kind: 'test', scope: testScope(test) };
  for (const [kind, re] of [['typecheck', TYPECHECK_SEG], ['lint', LINT_SEG], ['build', BUILD_SEG]]) {
    if (segs.some((s) => re.test(s))) return { kind, scope: null };
  }
  for (const seg of segs) {
    const m = COMMIT_SEG.exec(seg);
    if (m) return { kind: m[1], scope: null };
  }
  return { kind: 'other', scope: null };
}

// ---- runs -----------------------------------------------------------------------------------------

const minutes = (ms) => Math.round(ms / 6e3) / 10;
const total = (rows) => rows.reduce((a, r) => a + r.ms, 0);
const endOf = (tool) => (Number.isFinite(tool.endMs) ? tool.endMs : null);
/** Started in the window, or started before it and still running at its start. */
const inWindow = (t, end, since, until) => Number.isFinite(t) && t < until && (t >= since || (end !== null && end > since));
const overlap = (t, end, since, until) => (end === null ? 0 : Math.max(0, Math.min(end, until) - Math.max(t, since)));
const isFull = (run) => run.kind === 'gates-full' || (run.kind === 'direct' && run.scope === 'full');
const byTime = (a, b) => a.t - b.t;

function failCount(line) {
  const m = /(\d+) failed\b/.exec(line);
  return m ? Number(m[1]) : 0;
}

function runOk(tool, marks) {
  const failed = tool.ok === false || marks.some((m) => /^\s*FAIL\b/.test(m) || (/^\s*SUMMARY\b/.test(m) && failCount(m) > 0));
  if (failed) return false;
  return tool.ok === true ? true : null;
}

/**
 * One Run per tool whose command runs the gates or a test runner, from every session (subagents
 * included), when it overlaps [sinceMs, untilMs); `ms` is its time inside the window, 0 with no end.
 */
export function testRuns(sessions, { sinceMs = -Infinity, untilMs = Infinity } = {}) {
  const runs = [];
  for (const s of sessions ?? []) {
    for (const tool of s.tools ?? []) {
      if (typeof tool.cmd !== 'string') continue;
      const k = commandKind(tool.cmd);
      if (k.kind !== 'gates' && k.kind !== 'test') continue;
      const endMs = endOf(tool);
      if (!inWindow(tool.t, endMs, sinceMs, untilMs)) continue;
      const kind = k.kind === 'gates' ? `gates-${k.scope}` : 'direct';
      const marks = Array.isArray(tool.marks) ? tool.marks : [];
      runs.push({
        sessionId: s.id,
        tool: s.tool,
        t: tool.t,
        endMs,
        ms: overlap(tool.t, endMs, sinceMs, untilMs),
        kind,
        scope: kind === 'gates-snapshot' ? null : k.scope,
        cmd: tool.cmd,
        bg: tool.bg === true,
        ok: runOk(tool, marks),
        reused: marks.some((m) => /^\s*REUSED\b/.test(m)),
      });
    }
  }
  return runs.sort(byTime);
}

/** The hook wait kind of a command: a commit or merge that is not itself a gate or test run, else null. */
function waitKind(cmd) {
  const k = commandKind(cmd);
  if (k.kind === 'commit' || k.kind === 'merge') return k.kind;
  if (k.kind === 'gates' || k.kind === 'test') return null; // counted as a test run
  for (const seg of segments(cmd)) {
    const m = COMMIT_SEG.exec(seg);
    if (m) return m[1];
  }
  return null;
}

/**
 * Foreground `git commit` / `git merge` tools that took more than 0 and at most 4 h: the agents' hook
 * waits. Each carries its span inside the window: `t` is the later of its start and sinceMs, `t + ms`
 * its clipped end.
 */
export function hookWaits(sessions, { sinceMs = -Infinity, untilMs = Infinity } = {}) {
  const waits = [];
  for (const s of sessions ?? []) {
    for (const tool of s.tools ?? []) {
      if (tool.bg === true || typeof tool.cmd !== 'string') continue;
      const endMs = endOf(tool);
      if (endMs === null || !(endMs - tool.t > 0 && endMs - tool.t <= HOOK_WAIT_MAX)) continue;
      const kind = waitKind(tool.cmd);
      if (kind === null || !inWindow(tool.t, endMs, sinceMs, untilMs)) continue;
      waits.push({ sessionId: s.id, t: Math.max(tool.t, sinceMs), ms: overlap(tool.t, endMs, sinceMs, untilMs), kind });
    }
  }
  return waits.sort(byTime);
}

// ---- changes between runs -------------------------------------------------------------------------

const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'apply_patch']);

function isChange(tool, host) {
  if (EDIT_TOOLS.has(tool.name)) return true;
  if (host !== 'claude' && /edit|write|patch/i.test(String(tool.name ?? ''))) return true;
  return typeof tool.cmd === 'string' && segments(tool.cmd).some((s) => CHANGE_SEG.test(s));
}

/** `(sessionId, t1, t2) => boolean`: a change in that session or a child session strictly between t1 and t2. */
function changeTest(sessions) {
  const own = new Map();
  const children = new Map();
  for (const s of sessions ?? []) {
    if (!own.has(s.id)) own.set(s.id, []);
    own.get(s.id).push(s);
    if (typeof s.parentId === 'string') {
      if (!children.has(s.parentId)) children.set(s.parentId, []);
      children.get(s.parentId).push(s);
    }
  }
  return (id, t1, t2) => [...(own.get(id) ?? []), ...(children.get(id) ?? [])].some((s) =>
    (s.tools ?? []).some((tool) => tool.t > t1 && tool.t < t2 && isChange(tool, s.tool)));
}

/** FULL runs per session, in time order. */
function fullBySession(runs) {
  const out = new Map();
  for (const r of [...(runs ?? [])].sort(byTime)) {
    if (!isFull(r)) continue;
    if (!out.has(r.sessionId)) out.set(r.sessionId, []);
    out.get(r.sessionId).push(r);
  }
  return out;
}

/** FULL runs, not reused, whose previous FULL run in the same session saw no change between them. */
export function rerunsSameTree(sessions, runs) {
  const changed = changeTest(sessions);
  let n = 0;
  for (const list of fullBySession(runs).values()) {
    for (let i = 1; i < list.length; i++) {
      if (!list[i].reused && !changed(list[i].sessionId, list[i - 1].t, list[i].t)) n++;
    }
  }
  return n;
}

/** Red FULL runs whose next FULL run in the same session went green with no change between them. */
export function redNoDefect(sessions, runs) {
  const changed = changeTest(sessions);
  let n = 0;
  for (const list of fullBySession(runs).values()) {
    for (let i = 0; i + 1 < list.length; i++) {
      const [a, b] = [list[i], list[i + 1]];
      if (a.ok === false && b.ok === true && !changed(a.sessionId, a.t, b.t)) n++;
    }
  }
  return n;
}

/** One line per run (reused ones left out) over its budget: FULL runs over fullMin, scoped runs over scopedMin. */
export function budgetBreaches(runs, { fullMin = 15, scopedMin = 3 } = {}) {
  const out = [];
  for (const r of [...(runs ?? [])].sort(byTime)) {
    if (r.reused) continue;
    const m = minutes(r.ms);
    const at = `(${r.sessionId} ${new Date(r.t).toISOString()})`;
    if (isFull(r) && m > fullMin) out.push(`full ${m} min > ${fullMin} ${at}`);
    else if (r.scope === 'scoped' && m > scopedMin) out.push(`scoped ${m} min > ${scopedMin} ${at}`);
  }
  return out;
}

/**
 * The daily note's test-time numbers: FULL runs (gates-full and full direct runs, reused ones left
 * out) and their minutes, the minutes of scoped runs (gates and direct), of direct runs, of hook
 * waits, and the red-without-defect, same-tree rerun and budget counts.
 */
export function testSummary(sessions, { sinceMs = -Infinity, untilMs = Infinity, budgets = {} } = {}) {
  const runs = testRuns(sessions, { sinceMs, untilMs });
  const full = runs.filter((r) => isFull(r) && !r.reused);
  return {
    fullRuns: full.length,
    fullMin: minutes(total(full)),
    scopedMin: minutes(total(runs.filter((r) => r.scope === 'scoped'))),
    directMin: minutes(total(runs.filter((r) => r.kind === 'direct'))),
    hookMin: minutes(total(hookWaits(sessions, { sinceMs, untilMs }))),
    redNoDefect: redNoDefect(sessions, runs),
    rerunSameTree: rerunsSameTree(sessions, runs),
    budgetBreach: budgetBreaches(runs, budgets ?? {}),
  };
}
