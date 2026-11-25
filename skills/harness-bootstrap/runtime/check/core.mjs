// harness check core (harness v14, slice S5, W6). [M] mechanism (ships as-is).
/**
 * The weekly candidate check, pure: the upstream-notes line format, the daily alarms as items, the five
 * questions, the verdicts, the order, first-seen and the report. No I/O here: inputs.mjs reads, model.mjs
 * asks, runtime/commands/check.mjs writes.
 *
 * An item is a line of a repository's docs/harness/upstream-notes.md at its mainline (DEC-27):
 *   - YYYY-MM-DD | <unit id or none> | <what happened> | evidence: <path[:line] or transcript:line> | cost: <n>h or $<n> or none | where: template or bindings
 * or one measured alarm of the project's last 7 daily notes. Each gets five answers, pass, fail or unknown
 * with a one-line why: Real, Plain, Costs product, Where, Small. BUILD: Real and Small pass, and Plain or
 * Costs product. KNOWN-LIMIT: Real passes, Plain and Costs product fail (a crafted item). EXPIRE: any other
 * failure 14 days after the item was first seen. OPEN: the rest.
 */
import { createHash } from 'node:crypto';
import path from 'node:path';

export const QUESTIONS = ['real', 'plain', 'costsProduct', 'where', 'small'];
export const VERDICTS = ['BUILD', 'KNOWN-LIMIT', 'EXPIRE', 'OPEN'];
export const EXPIRE_DAYS = 14;
export const WINDOW_DAYS = 7;
export const MAX_MODEL_CALLS = 40;
export const MAX_REPORT_LINES = 80;
// Small: under this many dollars and hours (1 day).
export const SMALL_USD = 60;
export const SMALL_HOURS = 24;
// A line that loosens a check on main or on deploys is listed first.
export const LOOSENS = /\b(skip|disabl|allow|bypass|loosen)\w*|--no-verify/i;
// A path a template installs: under these, or a template's file name.
const TEMPLATE_PATH = /^(scripts|\.githooks|\.claude\/hooks)\//;
const BINDINGS_PATH = /^\.agents\/harness\.json$/;
// A transcript reference: `transcript:<line>` or `<session>.jsonl:<line>`.
const TRANSCRIPT = /^(transcript|\S+\.jsonl):\d+$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const WEEK = /^\d{4}-W(0[1-9]|[1-4]\d|5[0-3])$/;
const DAY = 86_400_000;

const ans = (answer, why) => ({ answer, why });
const day = (ms) => new Date(ms).toISOString().slice(0, 10);
const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();
const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** `harness check` argv -> { week, repos, model, json, now, help }; a bad argument throws. */
export function parseCheckArgs(argv = []) {
  const a = { week: null, repos: null, model: true, json: false, now: null, help: false };
  const values = { '--week': 'week', '--repos': 'repos', '--now': 'now' };
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t === '--no-model') a.model = false;
    else if (t === '--json') a.json = true;
    else if (t === '--help' || t === '-h') a.help = true;
    else if (t in values) {
      const v = argv[++i];
      if (v === undefined || v.startsWith('--')) throw new Error(`${t} needs a value`);
      a[values[t]] = v;
    } else throw new Error(t.startsWith('-') ? `unknown option ${t}` : `unexpected argument "${t}"`);
  }
  if (a.week !== null && !WEEK.test(a.week)) throw new Error(`--week takes YYYY-Www, not "${a.week}"`);
  if (a.now !== null && Number.isNaN(Date.parse(a.now))) throw new Error(`--now is not an ISO time: ${a.now}`);
  return a;
}

/** The ISO week (YYYY-Www) of a time in ms. */
export function isoWeek(ms) {
  const d = new Date(Date.parse(`${day(ms)}T00:00:00Z`));
  const dow = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dow);
  const year = d.getUTCFullYear();
  const week = Math.ceil(((d - Date.UTC(year, 0, 1)) / DAY + 1) / 7);
  return `${year}-W${String(week).padStart(2, '0')}`;
}

/** The last day (Sunday, YYYY-MM-DD) of an ISO week. */
export function weekEnd(week) {
  const [y, w] = week.split('-W').map(Number);
  const jan4 = new Date(Date.UTC(y, 0, 4));
  const monday = Date.UTC(y, 0, 4) - ((jan4.getUTCDay() || 7) - 1) * DAY + (w - 1) * 7 * DAY;
  return day(monday + 6 * DAY);
}

/** The daily-note dates the check reads: the WINDOW_DAYS days ending at `end` (YYYY-MM-DD), oldest first. */
export function windowDates(end, days = WINDOW_DAYS) {
  const t = Date.parse(`${end}T00:00:00Z`);
  return Array.from({ length: days }, (_, i) => day(t - (days - 1 - i) * DAY));
}

/** A cost cell -> { text, usd, hours, none }: `$<n>`, `<n>h` (both may appear), `none`; anything else reads nothing. */
export function parseCost(text) {
  const t = oneLine(text);
  const usd = /\$\s*(\d+(?:\.\d+)?)/.exec(t);
  const hours = /(\d+(?:\.\d+)?)\s*h\b/i.exec(t);
  return { text: t, usd: usd ? Number(usd[1]) : null, hours: hours ? Number(hours[1]) : null, none: /^none$/i.test(t) };
}

/** An evidence cell -> its references: split at commas, semicolons and spaces; `none` and `-` are none. */
export function evidenceRefs(text) {
  return oneLine(text).split(/[,;]\s*|\s+/).map((r) => r.replace(/^`|`$/g, '')).filter((r) => r && !/^(none|-|n\/a)$/i.test(r));
}

/**
 * One upstream-notes line -> an item: { parse: true, date, unit, what, evidence, cost, where, text } or
 * { parse: false, text }. A line is a list item (`- ` or `* `); the fields are split at `|`, the last three
 * named evidence:, cost: and where:, so a `|` inside what happened stays in it.
 */
export function parseNotesLine(line) {
  const text = oneLine(String(line ?? '').replace(/^\s*[-*]\s+/, ''));
  const parts = text.split('|').map((p) => p.trim());
  const field = (p, name) => (p.toLowerCase().startsWith(`${name}:`) ? p.slice(name.length + 1).trim() : null);
  if (parts.length >= 6 && DATE.test(parts[0])) {
    const [evidence, cost, where] = [field(parts.at(-3), 'evidence'), field(parts.at(-2), 'cost'), field(parts.at(-1), 'where')];
    const what = parts.slice(2, -3).join(' | ');
    if (evidence !== null && cost !== null && where !== null && what !== '' && parts[1] !== '') {
      return { parse: true, date: parts[0], unit: /^none$/i.test(parts[1]) ? null : parts[1], what, evidence: evidenceRefs(evidence), cost: parseCost(cost), where: where.toLowerCase(), text };
    }
  }
  return { parse: false, text };
}

/** The items of an upstream-notes file: one per list line (`- ` or `* `); headings, prose and blank lines are none. */
export function notesItems(fileText) {
  return String(fileText ?? '')
    .split(/\r?\n/)
    .filter((l) => /^\s*[-*]\s+\S/.test(l))
    .map(parseNotesLine);
}

/**
 * The alarm items of a project's daily notes ([{ date, data }], oldest first): each `flags[]` entry with
 * `kind: "alarm"` and `measured: true`, one item per measure, the newest note's.
 */
export function alarmItems(notes = []) {
  const byMeasure = new Map();
  for (const { date, data } of notes) {
    if (!data || typeof data !== 'object' || !Array.isArray(data.flags)) continue;
    for (const f of data.flags) {
      if (!f || f.kind !== 'alarm' || f.measured !== true || typeof f.measure !== 'string' || !f.measure) continue;
      const value = typeof f.value === 'number' || typeof f.value === 'string' ? f.value : null;
      const cause = typeof f.cause === 'string' ? oneLine(f.cause) : '';
      const evidence = Array.isArray(f.evidence) ? f.evidence.filter((e) => typeof e === 'string' && e) : [];
      byMeasure.set(f.measure, { parse: true, alarm: true, date, unit: null, measure: f.measure, value, what: `${f.measure} ${value ?? '?'}${cause ? ` — ${cause}` : ''}`, evidence, text: `alarm ${f.measure}` });
    }
  }
  return [...byMeasure.values()];
}

/** Template or bindings from an evidence path: under scripts/, .githooks/ or .claude/hooks/, or a template's file name; the bindings file. */
export function whereOfPath(ref, templateNames = new Set()) {
  const p = ref.replace(/:\d+(-\d+)?$/, '').replace(/^\.\//, '');
  if (TEMPLATE_PATH.test(p) || templateNames.has(path.posix.basename(p))) return 'template';
  if (BINDINGS_PATH.test(p)) return 'bindings';
  return null;
}

/**
 * The five answers a script can give. `resolves(path)` says whether a path exists in the repository at its
 * mainline; `templateNames` are the template files' names. Plain is the model's (or unknown with no model).
 */
export function questions(item, { resolves = () => false, templateNames = new Set() } = {}) {
  if (!item.parse) {
    return Object.fromEntries(QUESTIONS.map((q) => [q, ans('unknown', 'the line is not in the upstream-notes format')]));
  }
  const out = {
    plain: ans('unknown', 'a reader judges it: the model pass'),
    ...(item.alarm ? alarmAnswers(item) : lineAnswers(item, resolves)),
    where: whereAnswer(item, templateNames),
  };
  return Object.fromEntries(QUESTIONS.map((q) => [q, out[q]]));
}

// An alarm is Real; its value is what it cost the product; it gives no cost to size.
function alarmAnswers(item) {
  let costsProduct = ans('pass', `the alarm's value: ${item.value}`);
  if (item.value === null || item.value === '') costsProduct = ans('unknown', 'the alarm has no value');
  else if (item.value === 0) costsProduct = ans('fail', 'the alarm\'s value is 0');
  return { real: ans('pass', 'a measured alarm of the daily note'), costsProduct, small: ans('unknown', 'no cost given') };
}

// A notes line: Real from its evidence, Costs product and Small from its cost cell.
function lineAnswers(item, resolves) {
  const found = item.evidence.find((r) => TRANSCRIPT.test(r) || resolves(r.replace(/:\d+(-\d+)?$/, '').replace(/^\.\//, '')));
  let real = ans('fail', 'no evidence');
  if (found) real = ans('pass', `${found} resolves`);
  else if (item.evidence.length) real = ans('fail', `${item.evidence.join(', ')} does not resolve at the mainline`);
  const { usd, hours, none, text } = item.cost;
  const given = usd !== null || hours !== null;
  let costsProduct = ans('unknown', text ? `the cost "${text}" reads no amount` : 'no cost given');
  if (none || (given && !usd && !hours)) costsProduct = ans('fail', `no product cost (${text})`);
  else if (given) costsProduct = ans('pass', `cost ${text}`);
  let small = ans('unknown', 'no cost given');
  if (given) small = (usd ?? 0) < SMALL_USD && (hours ?? 0) < SMALL_HOURS ? ans('pass', `${text}: under $${SMALL_USD} and 1 day`) : ans('fail', `${text}: not under $${SMALL_USD} and 1 day`);
  return { real, costsProduct, small };
}

// Where: what the line says, else the first evidence path that names template or bindings.
function whereAnswer(item, templateNames) {
  const said = item.where === 'template' || item.where === 'bindings' ? item.where : null;
  const fromPath = (item.evidence ?? []).filter((r) => !TRANSCRIPT.test(r)).map((p) => whereOfPath(p, templateNames)).find(Boolean) ?? null;
  const where = said ?? fromPath;
  if (!where) return ans('unknown', 'neither the line nor the evidence names template or bindings');
  return { ...ans('pass', said ? `the line says ${said}` : 'from the evidence path'), value: where };
}

/** The questions the model pass answers for an item: Plain and every other unknown but Real (which a reader cannot resolve). */
export function modelKeys(answers) {
  return QUESTIONS.filter((q) => q !== 'real' && answers[q].answer === 'unknown');
}

/** The model's answers merged into the unknown ones it was asked; a model answer never overrides a script's. */
export function mergeAnswers(answers, model, keys) {
  const out = { ...answers };
  for (const k of keys) {
    const m = model?.[k];
    if (!m || !['pass', 'fail'].includes(m.answer) || answers[k].answer !== 'unknown') continue;
    out[k] = { answer: m.answer, why: `model: ${clip(oneLine(m.why) || m.answer, 120)}`, ...(k === 'where' && ['template', 'bindings'].includes(m.value) ? { value: m.value } : {}) };
    if (k === 'where' && out[k].value === undefined && m.answer === 'pass') out[k] = ans('unknown', 'model: no template or bindings named');
  }
  return out;
}

/** The verdict from the answers and the item's age in whole days since first seen. */
export function verdictOf(answers, ageDays) {
  const is = (q, v) => answers[q]?.answer === v;
  if (is('real', 'pass') && is('small', 'pass') && (is('plain', 'pass') || is('costsProduct', 'pass'))) return 'BUILD';
  if (is('real', 'pass') && is('plain', 'fail') && is('costsProduct', 'fail')) return 'KNOWN-LIMIT';
  if (QUESTIONS.some((q) => is(q, 'fail')) && ageDays >= EXPIRE_DAYS) return 'EXPIRE';
  return 'OPEN';
}

/** Whether an item's text loosens a check (LOOSENS). */
export function loosens(item) {
  return LOOSENS.test(item.parse ? item.what : item.text);
}

/** The report order: LOOSENS items first, then template, then bindings, then the rest; stable otherwise. */
export function orderItems(items) {
  const rank = (i) => (i.loosens ? 0 : i.answers?.where?.value === 'template' ? 1 : i.answers?.where?.value === 'bindings' ? 2 : 3);
  return items.map((i, n) => [i, n]).sort(([a, x], [b, y]) => rank(a) - rank(b) || x - y).map(([i]) => i);
}

/** An item's first-seen key: sha256 of its project and its line text. */
export function seenKey(project, text) {
  return createHash('sha256').update(`${project}\n${text}`).digest('hex');
}

/** seen.json with every key not in it yet first seen `today`; a key already there keeps its date. */
export function markFirstSeen(seen, keys, today) {
  const out = seen && typeof seen === 'object' && !Array.isArray(seen) ? { ...seen } : {};
  for (const k of keys) if (!(typeof out[k] === 'string' && DATE.test(out[k]))) out[k] = today;
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => (a < b ? -1 : 1)));
}

/** Whole days from a first-seen date to `now` (ms), never negative. */
export function ageDays(firstSeen, now) {
  const t = Date.parse(`${firstSeen}T00:00:00Z`);
  return Number.isFinite(t) ? Math.max(0, Math.floor((Date.parse(`${day(now)}T00:00:00Z`) - t) / DAY)) : 0;
}

/** The counts of each verdict, as { build, knownLimit, expire, open }. */
export function counts(items) {
  const n = (v) => items.filter((i) => i.verdict === v).length;
  return { build: n('BUILD'), knownLimit: n('KNOWN-LIMIT'), expire: n('EXPIRE'), open: n('OPEN') };
}

/** `CHECK <build>/<known-limit>/<expire>/<open> <path>`. */
export function checkLine(c, file) {
  return `CHECK ${c.build}/${c.knownLimit}/${c.expire}/${c.open} ${file}`;
}

const short = { pass: '+', fail: '-', unknown: '?' };
/** One item as a report line. */
export function itemLine(i) {
  const a = i.answers;
  const marks = `R${short[a.real.answer]} P${short[a.plain.answer]} C${short[a.costsProduct.answer]} W${a.where.value ?? short[a.where.answer]} S${short[a.small.answer]}`;
  const head = [i.loosens ? 'LOOSENS' : null, i.verdict, i.project, i.date ?? '', i.unit ?? ''].filter(Boolean).join(' ');
  return `- ${head} · ${clip(i.parse ? i.what : `(unparsed) ${i.text}`, 110)} · ${marks}`;
}

/**
 * The weekly page, at most MAX_REPORT_LINES lines: a title, the counts, the sources, then the LOOSENS items
 * and each verdict's items in the report order; past the limit, one `… <n> more in <json>` line.
 */
export function formatReport({ week, items, repos = [], model = null, calls = 0, skipped = 0, json = '' }) {
  const c = counts(items);
  const head = [
    `# Harness check ${week}`,
    '',
    `BUILD ${c.build} · KNOWN-LIMIT ${c.knownLimit} · EXPIRE ${c.expire} · OPEN ${c.open} (${items.length} items)`,
    `Sources: ${repos.length} repositories, ${items.filter((i) => i.alarm).length} daily alarms. Model pass: ${model === null ? 'skipped' : `${model}, ${calls} calls${skipped ? `, ${skipped} items past the ${MAX_MODEL_CALLS}-call cap` : ''}`}.`,
    'Answers: R real, P plain, C costs product, W where, S small; + pass, - fail, ? unknown.',
  ];
  const body = [];
  const section = (title, list) => {
    if (list.length) body.push('', `## ${title}`, ...list.map(itemLine));
  };
  section('LOOSENS (a check on main or on deploys)', items.filter((i) => i.loosens));
  for (const v of VERDICTS) section(v, items.filter((i) => !i.loosens && i.verdict === v));
  const lines = [...head, ...body];
  if (lines.length <= MAX_REPORT_LINES) return `${lines.join('\n')}\n`;
  const kept = lines.slice(0, MAX_REPORT_LINES - 1);
  const shown = kept.filter((l) => l.startsWith('- ')).length;
  return `${[...kept, `… ${items.length - shown} more in ${json}`].join('\n')}\n`;
}
