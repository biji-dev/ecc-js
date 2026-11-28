// harness check core (harness v14, slice S5, W6). [M] mechanism (ships as-is).
/**
 * The weekly candidate check, pure: the upstream-notes line format, the daily alarms as items, the five
 * questions, the verdicts, the order, first-seen and the report. No I/O here: inputs.mjs reads, model.mjs
 * asks, runtime/commands/check.mjs writes.
 *
 * An item is a line of a repository's docs/harness/upstream-notes.md at its mainline (DEC-27):
 *   - YYYY-MM-DD | <unit id or none> | <what happened> | evidence: <path[:line] or transcript:<session id or file>:<line>> | cost: <n>h or $<n> or none | where: template or bindings
 * or one measured alarm of the project's last 7 daily notes. Each gets five answers, pass, fail or unknown
 * with a one-line why: Real, Plain, Costs product, Where, Small. BUILD: Real and Small pass, and Plain or
 * Costs product. KNOWN-LIMIT: Real passes, Plain and Costs product fail (a crafted item). EXPIRE: any other
 * failure 14 days after the item was first seen. OPEN: the rest.
 *
 * Who answers (DEC-35): Real and Where are the script's only. Small is the model's only (it sizes the fix,
 * not the incident). Plain and Costs product are the script's where it can tell, then the model's: a script
 * fail is final, a model fail beats a script pass, an unknown takes the model's answer.
 */
import { createHash } from 'node:crypto';
import path from 'node:path';

export const QUESTIONS = ['real', 'plain', 'costsProduct', 'where', 'small'];
export const VERDICTS = ['BUILD', 'KNOWN-LIMIT', 'EXPIRE', 'OPEN'];
export const EXPIRE_DAYS = 14;
export const WINDOW_DAYS = 7;
export const MAX_MODEL_CALLS = 40;
export const MAX_REPORT_LINES = 80;
// Small: the fix's estimated cost, review rounds and days, each at most these (inclusive).
export const SMALL_USD = 60;
export const SMALL_ROUNDS = 2;
export const SMALL_DAYS = 1;
// The questions the model pass may answer; Real and Where never.
export const MODEL_QUESTIONS = ['plain', 'costsProduct', 'small'];
// A line that loosens a check on main or on deploys is listed first.
export const LOOSENS = /\b(skip|disabl|allow|bypass|loosen)\w*|--no-verify/i;
// A path a template installs: under these, or a template's file name.
const TEMPLATE_PATH = /^(scripts|\.githooks|\.claude\/hooks)\//;
const BINDINGS_PATH = /^\.agents\/harness\.json$/;
// A harness unit: its first `/` segment is `harness`, or it starts `harness-` (an older install's form), in any case,
// quoted or not. A harness measure starts with `harness`.
const HARNESS_UNIT = /^[`'"]?harness([/-]|[`'"]?$)/i;
const HARNESS_MEASURE = /^harness/i;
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
 * `kind: "alarm"` and `measured: true`, one item per measure, the newest note's. With the project named,
 * the note that holds the alarm (`daily/<project>/<date>.json`, under the harness home) is its first evidence.
 */
export function alarmItems(notes = [], project = null) {
  const byMeasure = new Map();
  for (const { date, data } of notes) {
    if (!data || typeof data !== 'object' || !Array.isArray(data.flags)) continue;
    const note = typeof project === 'string' && project ? [`daily/${project}/${date}.json`] : [];
    for (const f of data.flags) {
      if (!f || f.kind !== 'alarm' || f.measured !== true || typeof f.measure !== 'string' || !f.measure) continue;
      byMeasure.set(f.measure, alarmItem(f, date, note));
    }
  }
  return [...byMeasure.values()];
}

// One measured alarm flag of the note of `date` as an item; `note` is the note's own reference, or none.
function alarmItem(f, date, note) {
  const value = typeof f.value === 'number' || typeof f.value === 'string' ? f.value : null;
  const cause = typeof f.cause === 'string' ? oneLine(f.cause) : '';
  const evidence = [...note, ...(Array.isArray(f.evidence) ? f.evidence.filter((e) => typeof e === 'string' && e) : [])];
  return { parse: true, alarm: true, date, unit: null, measure: f.measure, value, what: `${f.measure} ${value ?? '?'}${cause ? ` — ${cause}` : ''}`, evidence, text: `alarm ${f.measure}` };
}

/** Template or bindings from an evidence path: under scripts/, .githooks/ or .claude/hooks/, or a template's file name; the bindings file. */
export function whereOfPath(ref, templateNames = new Set()) {
  const p = ref.replace(/:\d+(-\d+)?$/, '').replace(/^\.\//, '');
  if (TEMPLATE_PATH.test(p) || templateNames.has(path.posix.basename(p))) return 'template';
  if (BINDINGS_PATH.test(p)) return 'bindings';
  return null;
}

/**
 * An evidence reference, parsed: `transcript:<n>` names no file ({ kind: 'bare' }); `transcript:<session id or
 * file>:<line>` is { kind: 'transcript', ref, line }; another `transcript:` form is { kind: 'bad' }; anything
 * else is a path, `./` dropped, with its `:line` or `:a-b` as { kind: 'path', path, from, to }.
 */
export function parseRef(text) {
  const r = String(text ?? '').trim();
  if (/^transcript:/i.test(r)) {
    if (/^transcript:\d+$/i.test(r)) return { kind: 'bare' };
    const t = /^transcript:(.+):(\d+)$/i.exec(r);
    return t ? { kind: 'transcript', ref: t[1], line: Number(t[2]) } : { kind: 'bad' };
  }
  const p = /^(.*?):(\d+)(?:-(\d+))?$/.exec(r);
  const clean = (s) => s.replace(/^\.\//, '');
  if (p && p[1]) return { kind: 'path', path: clean(p[1]), from: Number(p[2]), to: Number(p[3] ?? p[2]) };
  return { kind: 'path', path: clean(r), from: null, to: null };
}

/**
 * The five answers a script can give. `resolves(ref)` says whether a parsed path or transcript reference
 * (parseRef) resolves: a repository path at the mainline, a daily/ or guard-log/ path under the harness home,
 * a transcript on this host, each with its line; `templateNames` are the template files' names. Plain and
 * Small are unknown here: the model pass asks them.
 */
export function questions(item, { resolves = () => false, templateNames = new Set() } = {}) {
  if (!item.parse) {
    return Object.fromEntries(QUESTIONS.map((q) => [q, ans('unknown', 'the line is not in the upstream-notes format')]));
  }
  const out = {
    real: realAnswer(item.evidence ?? [], resolves),
    plain: ans('unknown', 'a reader judges it: the model pass'),
    costsProduct: item.alarm ? alarmCost(item) : lineCost(item),
    where: whereAnswer(item, templateNames),
    small: ans('unknown', 'the model sizes the fix'),
  };
  return Object.fromEntries(QUESTIONS.map((q) => [q, out[q]]));
}

// Real: the first reference that resolves (`resolves` answers true, false or { unknown: why }); with none, the
// first unknown (a bare transcript:<n> names no file), else fail.
function realAnswer(evidence, resolves) {
  let open = null;
  for (const r of evidence) {
    const ref = parseRef(r);
    if (ref.kind === 'bare') open ??= 'the transcript reference names no file';
    if (ref.kind !== 'path' && ref.kind !== 'transcript') continue;
    const got = resolves(ref);
    if (got === true) return ans('pass', `${r} resolves`);
    if (got && typeof got === 'object' && typeof got.unknown === 'string') open ??= got.unknown;
  }
  if (open !== null) return ans('unknown', open);
  return evidence.length ? ans('fail', `${evidence.join(', ')} does not resolve`) : ans('fail', 'no evidence');
}

// An alarm's Costs product: a measure that is not the harness's own, with a value over 0.
function alarmCost(item) {
  if (HARNESS_MEASURE.test(item.measure)) return ans('fail', `${item.measure} measures the harness, not the product`);
  const v = typeof item.value === 'string' && item.value.trim() !== '' ? Number(item.value) : item.value;
  if (typeof v !== 'number' || !Number.isFinite(v)) return ans('unknown', 'the alarm has no value');
  return v > 0 ? ans('pass', `the alarm's value: ${item.value}`) : ans('fail', `the alarm's value is ${item.value}`);
}

// A notes line's Costs product: a product unit (not none, not a harness id) and a cost amount over 0.
function lineCost(item) {
  if (item.unit === null) return ans('fail', 'the unit is none: no product unit');
  if (HARNESS_UNIT.test(item.unit)) return ans('fail', `${item.unit} is a harness unit`);
  const { usd, hours, none, text } = item.cost;
  if (none) return ans('fail', 'no product cost (none)');
  if (usd === null && hours === null) return ans('unknown', text ? `the cost "${text}" reads no amount` : 'no cost given');
  return (usd ?? 0) > 0 || (hours ?? 0) > 0 ? ans('pass', `cost ${text}`) : ans('fail', `no product cost (${text})`);
}

// Where: what the line says, else the first evidence path (not a transcript) that names template or bindings.
function whereAnswer(item, templateNames) {
  const said = item.where === 'template' || item.where === 'bindings' ? item.where : null;
  const fromPath = (item.evidence ?? []).filter((r) => parseRef(r).kind === 'path').map((p) => whereOfPath(p, templateNames)).find(Boolean) ?? null;
  const where = said ?? fromPath;
  if (!where) return ans('unknown', 'neither the line nor the evidence names template or bindings');
  return { ...ans('pass', said ? `the line says ${said}` : 'from the evidence path'), value: where };
}

/** The questions the model pass asks for an item: Plain, Costs product and Small, but not one the script failed. */
export function modelKeys(answers) {
  return MODEL_QUESTIONS.filter((q) => answers[q].answer !== 'fail');
}

const estimate = (v) => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);

// The model's answer to one question, 'pass', 'fail' or null; Small passes only on its three estimates at most the limits.
function modelAnswer(k, m) {
  if (!m || typeof m !== 'object' || !['pass', 'fail'].includes(m.answer)) return null;
  if (k !== 'small' || m.answer === 'fail') return m.answer;
  const [usd, rounds, days] = [m.usd, m.rounds, m.days].map(estimate);
  if (![usd, rounds, days].every((n) => Number.isFinite(n) && n >= 0)) return null;
  return usd <= SMALL_USD && rounds <= SMALL_ROUNDS && days <= SMALL_DAYS ? 'pass' : 'fail';
}

/**
 * The model's answers merged into the ones it was asked (DEC-35): a script fail is final, an unknown takes
 * the model's pass or fail, a model fail beats a script pass, and a model pass keeps the script's pass.
 * Small passes only when the model gives the fix's cost, rounds and days, each at most the limits.
 */
export function mergeAnswers(answers, model, keys) {
  const out = { ...answers };
  for (const k of keys.filter((q) => MODEL_QUESTIONS.includes(q))) {
    const m = model?.[k];
    const answer = modelAnswer(k, m);
    if (answer === null || answers[k].answer === 'fail' || (answers[k].answer === 'pass' && answer === 'pass')) continue;
    const sizes = k === 'small' ? [m.usd, m.rounds, m.days].map(estimate) : [];
    const sized = sizes.length && sizes.every(Number.isFinite) ? ` ($${sizes[0]}, ${sizes[1]} rounds, ${sizes[2]} days)` : '';
    out[k] = ans(answer, `model: ${clip(oneLine(m.why) || answer, 120)}${sized}`);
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
