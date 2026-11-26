// harness-bootstrap unit-record core (generated YYYY-MM-DD). Pure core of scripts/unit-record.mjs.
// [M] mechanism (ships as-is): everything below the [B] block. [B] binding: the block right
// below -- the auditor lane names, the gate summary line, the state-file section names and the
// record's commit cap, each re-derived from the project's own harness.
/**
 * Turns a unit's state file plus what git and the gate log already know into the unit's record
 * block. No I/O here, so `unit-record-core.test.mjs` can pin each rule.
 *
 * WHY GENERATED. The runner's step 8b record was written by hand; in one project records grew to
 * 58-81 KB of prose and a unit took four consecutive `FALSE CLAIMS` rounds from the claim auditor,
 * 75% of whose P1s were about record prose, not product code. A record generated from git, the gate
 * log and the state file is true by construction, so the claim audit can stay on behaviour claims.
 * With the unit's steps file (unit-step.mjs) the record also carries each step's time.
 */
import { b } from './bindings.mjs';
import { formatMinutes, label, stepIntervals } from './unit-step-core.mjs';

// ---- [B] project bindings
// [B] The project's own auditor lanes: findings from these sources are not product defects.
export const AUDITOR_SOURCE = b('unit-record-core', 'AUDITOR_SOURCE', /conform|claim|lane-a|lane-c/i);
// [B] The one line the project's gate runner prints when it finishes (scripts/run-gates.sh).
export const SUMMARY_LINE = b('unit-record-core', 'SUMMARY_LINE', /^SUMMARY \d+ passed, \d+ failed, \d+ skipped.*$/gm);
// [B] The state file's table sections, matched case-insensitively on the `## ` heading.
export const LEDGER_HEADING = b('unit-record-core', 'LEDGER_HEADING', 'ledger');
export const FINDINGS_HEADING = b('unit-record-core', 'FINDINGS_HEADING', 'findings');
// [B] How many commit lines a record lists before it says "... and k more".
export const MAX_COMMITS = b('unit-record-core', 'MAX_COMMITS', 40);
// [B] The columns of the project's harness log, in its order: the draft row has one cell per name.
// A name is matched case-insensitively by prefix (a leading `★` or `*` ignored) to the cell this
// core knows for it (unit, deliverable, elapsed, owner wait, defects, scope, gate, verdicts, retries,
// model, cost, missed, yield, friction); any other name gets `<fill: name>`. The default is
// the table in harness-bootstrap's reference/log-format.md.
export const LOG_COLUMNS = b('unit-record-core', 'LOG_COLUMNS', [
  'Unit · Mode · Type · Tier',
  'Deliverable',
  'Elapsed (work)',
  'Owner wait',
  'Defects',
  'Scope',
  'Gate 1 · Gate 2',
  'Verdicts',
  'Retries',
  'Model',
  'Cost',
  '★ Missed by harness',
  'Yield by source',
  'Friction',
]);
// ---- end [B]

export const SEVERITIES = ['P0', 'P1', 'P2', 'P3'];
export const STATUSES = ['open', 'fixed', 'follow-up', 'retracted'];

const SEVERITY_WORDS = { critical: 'P0', high: 'P1', medium: 'P2', low: 'P3' };
// Keys are matched with case, spaces, hyphens and underscores ignored (`Owner-wait` = `owner_wait`).
const HEADER_KEYS = {
  unit: 'unit',
  mode: 'mode',
  type: 'type',
  tier: 'tier',
  deliverable: 'deliverable',
  branch: 'branch',
  base: 'base',
  claimed: 'claimed',
  deliverablestarted: 'deliverableStarted',
  ownerwait: 'ownerWait',
  rows: 'rows',
  neverauto: 'neverAuto',
};
// A combined key (`Type · tier: Feature · Full`) is split on these, key and value alike.
const COMBINED_SEP = /\s*[·/]\s*/;
const EMPTY_ALSO = new Set(['', '-', '—']);
// A `Never-auto:` value or category naming nothing: the retro's EMPTY pattern (retro-core), so `none (docs
// only)`, `None.` and `n/a` count as none.
const NO_CATEGORY = /^(?:|none|nothing|n\/a|-|\u2014|\u2013)(?:[\s.,;:]*\(.*\))?[\s.]*$/i;
const NO_SUMMARY = 'not run — no SUMMARY line found';
const MAX_OWNER_WAIT = 80;
const NO_CLAIMED = 'unknown — no Claimed: line in the state file';

/** Reject unknown flags and a missing --state before any file is read. */
export function parseArgs(argv) {
  const a = { state: null, base: null, gates: null, cost: null, steps: null, json: false, trailer: false };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t === '--json') a.json = true;
    else if (t === '--trailer') a.trailer = true;
    else if (t === '--state' || t === '--base' || t === '--gates' || t === '--cost' || t === '--steps') {
      const v = argv[++i];
      if (v === undefined || v.startsWith('--')) throw new Error(`${t} needs a value`);
      a[t.slice(2)] = v;
    } else throw new Error(`unknown option ${t}`);
  }
  if (!a.state) throw new Error('--state <file> is required');
  if (a.trailer && (a.json || a.base || a.gates || a.cost || a.steps)) {
    throw new Error('--trailer prints the land commit trailer only: use it with --state alone');
  }
  return a;
}

/**
 * One markdown table row -> trimmed cells. A real cell splitter: `\|` is a literal pipe inside a
 * cell (never a split point) and is unescaped; the row's outer pipes do not make empty cells.
 */
export function splitRow(line) {
  const text = line.trim();
  const cells = [];
  let cur = '';
  let endedOnSeparator = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\\' && text[i + 1] === '|') {
      cur += '|';
      i++;
      endedOnSeparator = false;
    } else if (ch === '|') {
      cells.push(cur.trim());
      cur = '';
      endedOnSeparator = true;
    } else {
      cur += ch;
      endedOnSeparator = false;
    }
  }
  if (!endedOnSeparator) cells.push(cur.trim());
  if (text.startsWith('|')) cells.shift();
  return cells;
}

/** `P0`-`P3`, or CRITICAL/HIGH/MEDIUM/LOW mapped to P0-P3; anything else is '' (not counted). */
export function normalizeSeverity(raw) {
  const m = /^(P[0-3]|CRITICAL|HIGH|MEDIUM|LOW)\b/i.exec(String(raw).trim());
  if (!m) return '';
  const key = m[1].toLowerCase();
  return SEVERITY_WORDS[key] ?? key.toUpperCase();
}

/** fixed | follow-up | retracted | open; anything unrecognised is open, never silently closed. */
export function normalizeStatus(raw) {
  const s = String(raw).trim().toLowerCase();
  if (/^fixed\b/.test(s)) return 'fixed';
  if (/^(follow-?up|out|deferred)\b/.test(s)) return 'follow-up';
  if (/^(retracted|rejected)\b/.test(s)) return 'retracted';
  return 'open';
}

/** A section's table rows -> a cell lookup by header name (case-insensitive), '' when absent. */
function tableRows(rows) {
  const body = rows.filter((r) => !(r.length > 0 && r.every((c) => /^:?-+:?$/.test(c))));
  if (body.length === 0) return [];
  const names = body[0].map((c) => c.toLowerCase());
  return body.slice(1).map((cells) => (...wanted) => {
    for (const name of wanted) {
      const i = names.indexOf(name);
      if (i !== -1) return cells[i] ?? '';
    }
    return '';
  });
}

/**
 * The state file -> header fields, ledger rows and findings. Header lines are `Key: value` before
 * the first `##`; only the ledger and findings sections are read, every other section is ignored.
 */
export function parseState(text) {
  const header = {
    unit: '',
    mode: '',
    type: '',
    tier: '',
    deliverable: '',
    branch: '',
    base: '',
    claimed: '',
    deliverableStarted: '',
    ownerWait: '',
    neverAuto: '',
  };
  const raw = { [LEDGER_HEADING]: [], [FINDINGS_HEADING]: [] };
  let section = null;
  let inTable = false;
  let kvTable = false;
  let title = null;
  const setHeader = (name, value) => {
    const keys = name.split(COMBINED_SEP).map((part) => {
      const k = part.toLowerCase().replace(/[\s_-]/g, '');
      return Object.hasOwn(HEADER_KEYS, k) ? HEADER_KEYS[k] : undefined;
    });
    let values = [value];
    if (keys.length > 1) {
      values = value.split(COMBINED_SEP);
      if (values.length > keys.length) values.splice(keys.length - 1, Infinity, values.slice(keys.length - 1).join(' · '));
    }
    // `Never-auto` is its own header line: as a part of a combined key it is not read
    keys.forEach((key, i) => {
      if (key && !(key === 'neverAuto' && keys.length > 1) && !header[key]) header[key] = (values[i] ?? '').trim().replace(/^`(.*)`$/, '$1');
    });
  };
  for (const line of text.split(/\r?\n/)) {
    const heading = /^##(?!#)\s*(.*?)\s*$/.exec(line);
    if (heading) {
      section = heading[1].toLowerCase();
      continue;
    }
    if (section === null) {
      if (line.trim().startsWith('|')) {
        // A header table: its first row names the columns, and only a two-column one is key/value.
        const cells = splitRow(line);
        if (cells.every((c) => /^:?-+:?$/.test(c))) continue;
        if (!inTable) {
          inTable = true;
          kvTable = cells.length === 2;
        } else if (kvTable && cells.length === 2) setHeader(cells[0], cells[1]);
        continue;
      }
      inTable = false;
      const kv = /^([A-Za-z][A-Za-z _·/-]*?):\s*(.*?)\s*$/.exec(line);
      if (kv) setHeader(kv[1], kv[2]);
      else if (title === null) {
        const h1 = /^# (\S+)/.exec(line);
        if (h1) title = h1[1];
      }
    } else if (Object.hasOwn(raw, section) && line.trim().startsWith('|')) {
      raw[section].push(splitRow(line));
    }
  }
  // No Unit key: the first `# ` heading's first token names it, if it looks like an id.
  if (header.unit === '' && title !== null && /[0-9-]/.test(title)) header.unit = title;
  const ledger = tableRows(raw[LEDGER_HEADING])
    .map((get) => ({ step: get('step'), status: get('status'), evidence: get('evidence') }))
    .filter((r) => r.step || r.status || r.evidence);
  const findings = tableRows(raw[FINDINGS_HEADING])
    .map((get) => ({
      id: get('id'),
      sev: normalizeSeverity(get('sev', 'severity')),
      source: get('source'),
      also: get('also')
        .split(',')
        .map((s) => s.trim())
        .filter((s) => !EMPTY_ALSO.has(s)),
      status: normalizeStatus(get('status')),
    }))
    .filter((f) => f.id || f.source);
  return { header, ledger, findings };
}

/**
 * Counts for the record. `bySev` skips retracted findings; `byStatus` counts all of them;
 * `defects` is "P0/P1" among non-retracted findings an auditor lane did not raise; `yield` counts
 * UNIQUE valid findings per source (fixed or follow-up, no `also`, P0-P2).
 */
export function summarizeFindings(findings) {
  const bySev = { P0: 0, P1: 0, P2: 0, P3: 0 };
  const byStatus = { open: 0, fixed: 0, 'follow-up': 0, retracted: 0 };
  const yielded = new Map();
  let p0 = 0;
  let p1 = 0;
  for (const f of findings) {
    if (f.status in byStatus) byStatus[f.status] += 1;
    if (f.status === 'retracted') continue;
    if (f.sev in bySev) bySev[f.sev] += 1;
    if (!AUDITOR_SOURCE.test(f.source)) {
      if (f.sev === 'P0') p0 += 1;
      if (f.sev === 'P1') p1 += 1;
    }
    if (
      (f.status === 'fixed' || f.status === 'follow-up') &&
      f.also.length === 0 &&
      ['P0', 'P1', 'P2'].includes(f.sev)
    ) {
      const source = f.source || 'unknown';
      if (!yielded.has(source)) yielded.set(source, { P0: 0, P1: 0, P2: 0 });
      yielded.get(source)[f.sev] += 1;
    }
  }
  return { bySev, byStatus, defects: `${p0}/${p1}`, yield: Object.fromEntries(yielded) };
}

/** Milliseconds from one time to another; null for a missing, invalid or negative interval. */
function intervalMs(fromIso, toIso) {
  const at = (v) => (v === null || v === undefined || v === '' ? NaN : new Date(v).getTime());
  const ms = at(toIso) - at(fromIso);
  return Number.isFinite(ms) && ms >= 0 ? ms : null;
}

/** "3h12m", "45m" under an hour. */
function formatMs(ms) {
  const minutes = Math.floor(ms / 60_000);
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h > 0 ? `${h}h${String(m).padStart(2, '0')}m` : `${m}m`;
}

/** "3h12m", "45m" under an hour; "unknown" for a missing, invalid or negative interval. */
export function formatElapsed(fromIso, toIso) {
  const ms = intervalMs(fromIso, toIso);
  return ms === null ? 'unknown' : formatMs(ms);
}

/**
 * Owner wait text -> minutes, or null when it is not a duration. A duration is `1h20m`, `45m`, `2h`
 * or `1h 20m`; several intervals separated by `,` or `+` are summed. A bare `0` is zero minutes (a
 * bare `45` is null: minutes or hours cannot be told). Anything else is null.
 */
export function parseDuration(text) {
  let total = 0;
  for (const term of String(text ?? '').trim().split(/\s*[,+]\s*/)) {
    if (term === '0') continue; // a recorded wait of nothing; a bare `45` stays unreadable (minutes or hours)
    const m = /^(?:(\d+)\s*h)?\s*(?:(\d+)\s*m)?$/i.exec(term);
    if (!m || (m[1] === undefined && m[2] === undefined)) return null;
    total += Number(m[1] ?? 0) * 60 + Number(m[2] ?? 0);
  }
  return total;
}

/** The last gate summary line in a run-gates log or output, or null when none was printed. */
export function lastSummary(text) {
  // its own global copy: a bound SUMMARY_LINE comes without g (DEC-51), and matchAll throws on one
  const all = [...text.matchAll(new RegExp(SUMMARY_LINE.source, `${SUMMARY_LINE.flags.replace(/[gy]/g, '')}g`))];
  return all.length ? all[all.length - 1][0].trim() : null;
}

const ISO = String.raw`\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?`;

/**
 * Owner wait text -> { ms, pairs, waiting } or null when it is neither. `<ISO> → <ISO>` (or `->`)
 * pairs anywhere in the text are summed (prose around them, and a word such as "answered" before the
 * end time, are ignored); a start with no end counts up to `nowIso` and sets `waiting`. Pairs win
 * over a duration form (`1h20m`, `45m`, sums over `,` and `+`); a pair that runs backwards is null.
 * With `sinceIso`, only the part of each pair after it counts: a pair that ended before it is left
 * out and one that spans it starts there (a duration form has no times, so it cannot be clipped).
 */
export function parseOwnerWait(text, nowIso, sinceIso = null) {
  const re = new RegExp(`(${ISO})\\s*(?:→|->)\\s*(?:[A-Za-z][\\w-]*\\s+)?(${ISO})?`, 'g');
  const pairs = [...String(text ?? '').matchAll(re)];
  if (pairs.length === 0) {
    const min = parseDuration(text);
    return min === null ? null : { ms: min * 60_000, pairs: false, waiting: false };
  }
  let ms = 0;
  let waiting = false;
  const since = sinceIso ? Date.parse(sinceIso) : NaN;
  for (const [, start, end] of pairs) {
    const span = intervalMs(start, end ?? nowIso);
    if (span === null) return null;
    const from = Date.parse(start);
    const to = from + span;
    if (Number.isFinite(since) && to <= since) continue;
    ms += Number.isFinite(since) && from < since ? to - since : span;
    if (!end) waiting = true;
  }
  return { ms, pairs: true, waiting };
}

/** A value split on the commas outside parentheses; an unclosed `(` runs to the end of the value. */
function splitOutsideParens(value) {
  const parts = [''];
  let depth = 0;
  for (const ch of value) {
    if (ch === '(') depth += 1;
    else if (ch === ')') depth = Math.max(0, depth - 1);
    if (ch === ',' && depth === 0) parts.push('');
    else parts[parts.length - 1] += ch;
  }
  return parts;
}

// A parenthesised note, nested ones and an unclosed one included, is no part of a category's name.
function withoutNotes(part) {
  let depth = 0;
  let out = '';
  for (const ch of part) {
    if (ch === '(') depth += 1;
    else if (ch === ')' && depth > 0) depth -= 1;
    else if (depth === 0) out += ch;
  }
  return out;
}

/**
 * A state file's `Never-auto:` value -> the categories it names: a comma list (commas inside parentheses
 * do not split, and a parenthesised note is no part of the name), lower-cased, in the file's order, each
 * once; `-`, `none`, `none (docs only)`, `None.`, `n/a` and an empty value name none.
 */
export function neverAutoCategories(value) {
  const text = String(value ?? '').trim();
  if (NO_CATEGORY.test(text)) return [];
  const out = [];
  for (const part of splitOutsideParens(text)) {
    const c = withoutNotes(part).trim().replace(/^`(.*)`$/, '$1').trim().toLowerCase();
    if (!NO_CATEGORY.test(c) && !out.includes(c)) out.push(c);
  }
  return out;
}

/**
 * Whether a `Never-auto:` value is there but reads as no category and is not a way of saying none (`(money)`,
 * a note with no name; `(none)` is none): the value was meant to name something and names nothing, which no caller should
 * take for none. `-`, `none`, `n/a`, an empty value and `none (docs only)` are none, so false.
 */
export function neverAutoUnreadable(value) {
  const text = String(value ?? '').trim();
  if (text === '' || neverAutoCategories(text).length > 0) return false;
  // a value that is a note alone: NO_CATEGORY takes it for none (its name part may be empty), so read the note
  const note = /^\(([^]*)\)[\s.]*$/.exec(text);
  return note ? !/^(?:none|nothing|n\/a|-|\u2014|\u2013)$/i.test(note[1].trim()) : !NO_CATEGORY.test(text);
}

/**
 * The land commit's trailer lines, which the owner reads at the deploy (deploy-list.mjs): `Unit: <id>`
 * and, when the unit touches a never-auto product category, `Never-auto: <cat>[, <cat>]`. The agent
 * passes each to `git commit --trailer` or pastes them at the end of the message.
 */
export function landTrailer(header) {
  const categories = neverAutoCategories(header.neverAuto);
  return [`Unit: ${header.unit}`, ...(categories.length ? [`Never-auto: ${categories.join(', ')}`] : [])];
}

// A table cell holds one line: CR/LF runs become one space (a multi-line --cost would break the row).
const cell = (s) => String(s).replace(/[\r\n]+/g, ' ').replaceAll('|', '\\|');

/**
 * Step markers -> { line, cells }: the record's `Steps:` line (each step and round in time order,
 * an open step up to `now`) and one Time cell per ledger row. A row names the step that is the first
 * word of its Step cell (`8b record` is step 8b; `Gate 1` is step g1). The first row naming a step
 * carries its time over all rounds and a later one points back to it, so the column never counts a
 * step twice. Null without markers.
 */
export function stepTimes(markers, now, ledger = []) {
  if (!markers || markers.length === 0) return null;
  const { intervals, problems } = stepIntervals(markers, Date.parse(now));
  const total = new Map();
  for (const iv of intervals) {
    if (iv.end !== null) total.set(iv.step, (total.get(iv.step) ?? 0) + iv.end - iv.start);
  }
  const shown = intervals.map((iv) => `${label(iv)} ${iv.end === null ? 'open' : formatMinutes(iv.end - iv.start)}${iv.open ? ' (open)' : ''}`);
  const line = `${shown.join(' · ') || 'none'}${problems.length ? ` · ${problems.length} out of order` : ''}`;
  const seen = new Set();
  const cells = ledger.map((r) => {
    const [id] = String(r.step).trim().replace(/^Gate (\d+)(?=\s|$)/i, 'g$1').split(/\s+/);
    if (!total.has(id)) return '—';
    if (seen.has(id)) return `(${id} above)`;
    seen.add(id);
    return formatMinutes(total.get(id));
  });
  return { line, cells };
}

const normName = (c) => String(c).toLowerCase().replace(/^[\s*★]+/, '').replace(/-/g, ' ').replace(/\s+/g, ' ').trim();

/** The draft-row cell for a log column name: the known cell whose key starts the name, else a fill. */
function logCell(name, known) {
  const n = normName(name);
  const key = Object.keys(known).find((k) => n.startsWith(k));
  return key === undefined ? `<fill: ${cell(name)}>` : String(known[key]);
}

/**
 * The record markdown. `commits` is [{sha, subject}], newest last. `base` and `head` default to the
 * state file's `Base:` and the newest commit; the wrapper passes the resolved ones (a `--base` flag
 * wins over the file). `steps` (the unit's step markers) adds a `Steps:` line and a Time column to
 * the ledger. `columns` (default LOG_COLUMNS) are the log's column names, in its order, for the draft
 * row. Every `<fill: ...>` cell is the session's to complete -- never invented here.
 */
export function buildRecord({ state, commits, diffstat, gatesSummary, now, base, head, cost, steps = null, columns = LOG_COLUMNS }) {
  const h = state.header;
  const sum = summarizeFindings(state.findings);
  const unit = h.unit || 'unit';
  const neverAuto = neverAutoCategories(h.neverAuto);
  const sources = Object.entries(sum.yield);
  const yieldLine = sources.length
    ? sources.map(([s, y]) => `${s} P0/P1/P2 ${y.P0}/${y.P1}/${y.P2}`).join(' · ')
    : 'none';
  const yieldCompact = sources.length
    ? sources.map(([s, y]) => `${cell(s)} ${y.P0}/${y.P1}/${y.P2}`).join(' · ')
    : 'none';
  const shown = commits.slice(0, MAX_COMMITS).map((c) => `  - ${c.sha} ${c.subject}`);
  if (commits.length > MAX_COMMITS) shown.push(`  - … and ${commits.length - MAX_COMMITS} more`);
  const times = stepTimes(steps, now, state.ledger);
  const ledgerRows = state.ledger.length
    ? state.ledger.map((r, i) => `| ${cell(r.step)} | ${cell(r.status)} | ${cell(r.evidence)} |${times ? ` ${times.cells[i]} |` : ''}`)
    : [`| — | missing | no ## Ledger section |${times ? ' — |' : ''}`];
  const s = sum.byStatus;
  const ownerWait =
    h.ownerWait.length > MAX_OWNER_WAIT ? `${h.ownerWait.slice(0, MAX_OWNER_WAIT)}…` : h.ownerWait || 'none recorded';
  const kind = [h.mode, h.type, h.tier].map((v) => cell(v || '?'));
  // Elapsed in the log is work time: wall time minus the owner's wait. The window opens at the
  // deliverable's own start when the state file has one, else at the unit's claim, so deliverable k
  // does not include deliverables 1..k-1 (nor the owner waits that happened before it).
  const windowStart = h.deliverableStarted || h.claimed;
  const wallMs = windowStart ? intervalMs(windowStart, now) : null;
  const wait = h.ownerWait ? parseOwnerWait(h.ownerWait, now, h.deliverableStarted || null) : null;
  const workMs = wallMs !== null && wait !== null ? wallMs - wait.ms : null;
  // Interval pairs are shown as their total (the raw text is long); a duration is shown as written.
  const waitShown = wait?.pairs ? `${formatMs(wait.ms)}${wait.waiting ? ' (still waiting)' : ''}` : ownerWait;
  const wall = wallMs === null ? 'unknown' : formatMs(wallMs);
  let elapsedLine;
  if (!windowStart) elapsedLine = `${NO_CLAIMED} · owner wait ${ownerWait}`;
  else if (wait === null)
    elapsedLine = `${wall} wall · owner wait not recorded — work time unknown${h.ownerWait ? ` (state has: ${ownerWait})` : ''}`;
  else if (workMs === null || workMs < 0)
    elapsedLine = `${wall} wall · owner wait ${waitShown}${workMs === null ? '' : ' exceeds wall time'} — work time unknown`;
  else elapsedLine = `${formatMs(workMs)} work · ${wall} wall · owner wait ${waitShown}`;
  const elapsedCell = workMs !== null && workMs >= 0 ? formatMs(workMs) : '<fill: work time>';
  // A batch unit's state names its plan rows (`Rows: T0.02, T0.03`); the cell starts with them, so the
  // retro counts each. A key with no default: without the line the header and the record are as before.
  const rows = h.rows ? `rows ${h.rows.split(/\s*,\s*/).filter(Boolean).join(', ')} — ` : '';
  const deliverable = cell(`${rows}${h.deliverable || '—'}`);
  const waitCell = h.ownerWait ? cell(waitShown) : '<fill: owner wait>';
  const costCell = cost ? cell(cost) : '<fill: node scripts/unit-cost.mjs --session …>';
  // The draft row's cells by the prefix of a log column's name (LOG_COLUMNS).
  const known = {
    unit: `${cell(unit)} · ${kind.join(' · ')}`,
    deliverable,
    elapsed: elapsedCell,
    'owner wait': waitCell,
    defects: sum.defects,
    scope: '<fill: scope counts>',
    gate: '<fill: gates as decided>',
    verdicts: '<fill: verdicts>',
    retries: '<fill: retries>',
    model: '<fill: models as dispatched>',
    cost: costCell,
    missed: '<fill: missed by harness>',
    yield: yieldCompact,
    friction: '<fill: friction>',
  };
  return [
    `## Record — ${unit} (generated by unit-record.mjs — regenerate, never edit by hand)`,
    '',
    `- Base: ${base || h.base || 'unknown'} · Head: ${head || commits.at(-1)?.sha || 'unknown'}`,
    `- Commits: ${commits.length}`,
    ...shown,
    `- Diffstat: ${diffstat.trim() || 'none'}`,
    `- Gates: ${gatesSummary ?? NO_SUMMARY}`,
    ...(neverAuto.length ? [`- Land commit trailer: Never-auto: ${neverAuto.join(', ')}`] : []),
    `- Findings: P0 ${sum.bySev.P0} · P1 ${sum.bySev.P1} · P2 ${sum.bySev.P2} · P3 ${sum.bySev.P3} (open ${s.open} · fixed ${s.fixed} · follow-up ${s['follow-up']} · retracted ${s.retracted})`,
    `- Yield by source: ${yieldLine}`,
    `- Elapsed: ${elapsedLine}`,
    ...(times ? [`- Steps: ${times.line}`] : []),
    '- Ledger:',
    '',
    times ? '| Step | Status | Evidence | Time |' : '| Step | Status | Evidence |',
    times ? '|---|---|---|---|' : '|---|---|---|',
    ...ledgerRows,
    '',
    'Draft log row:',
    `| ${columns.map((name) => logCell(name, known)).join(' | ')} |`,
    '',
  ].join('\n');
}
