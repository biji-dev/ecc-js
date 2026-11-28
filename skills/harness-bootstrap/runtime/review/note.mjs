// The daily note (contract C5, schema 1): an empty note, its shape check, the fitter that keeps the JSON
// within NOTE_MAX_BYTES, the markdown within MD_MAX_LINES, an atomic writer and a reader of past notes.
// Pure code over plain objects; only writeNote and readNotes touch the file system.

import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { bandText } from './judge.mjs';

export const NOTE_MAX_BYTES = 2048;
export const MD_MAX_LINES = 40;

// value kinds (runtime/schema/daily-note.schema.json): a count (integer >= 0 or null), an amount
// (number >= 0 or null), a share (0..1 or null), [{id, ageH}], [string], {name: amount}, {name: count},
// {p50, max}
const C = 'count';
const A = 'amount';
const SHARE = 'share';
const IN_FLIGHT = 'inFlight';
const STRINGS = 'strings';
const AMOUNT_MAP = 'amountMap';
const COUNT_MAP = 'countMap';
const P50_MAX = 'p50max';

const GROUPS = {
  product: { landed: C, lines: C, deployed: C, inFlight: IN_FLIGHT, claimToMergeH: P50_MAX },
  time: { work: A, owner: A, host: A, tests: A, hooks: A, quota: A, permission: A, silent: A, parked: A },
  tests: { fullRuns: C, fullMin: A, scopedMin: A, hookMin: A, redNoDefect: C, rerunSameTree: C, budgetBreach: STRINGS },
  harness: { share: SHARE, usd: A, hours: A, opened: C, closed: C },
  guard: { real: C, habit: C, falseAlarm: C, selfFail: C, falseAsk: C },
  spend: { usd: A, perUnit: A, meters: AMOUNT_MAP },
  quality: { reverts: C, fix7d: C, p0p1ByStep: COUNT_MAP },
  owner: { prompts: C, goAheads: C, cards: C, frozenMin: A },
};
const TEXT_KEYS = ['project', 'host', 'date', 'runtime'];
const TOP_KEYS = ['schema', ...TEXT_KEYS, ...Object.keys(GROUPS), 'flags', 'dropped'];
const KINDS = new Set(['baseline', 'fleet', 'alarm']);
const FLAG_KEYS = ['measure', 'value', 'band', 'kind', 'cause', 'normal', 'evidence', 'measured'];
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const NOTE_FILE_RE = /^\d{4}-\d{2}-\d{2}\.json$/;

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isStr = (v) => typeof v === 'string';
const size = (note) => Buffer.byteLength(JSON.stringify(note));

function emptyValue(kind) {
  if (kind === C || kind === A || kind === SHARE) return 0;
  if (kind === IN_FLIGHT || kind === STRINGS) return [];
  if (kind === P50_MAX) return { p50: 0, max: 0 };
  return {};
}

/** A note with every C5 key: zeros, empty arrays and empty objects. */
export function emptyNote({ project, host, date, runtime } = {}) {
  const note = { schema: 1, project: String(project ?? ''), host: String(host ?? ''), date: String(date ?? ''), runtime: String(runtime ?? '') };
  for (const [group, spec] of Object.entries(GROUPS)) {
    note[group] = {};
    for (const [key, kind] of Object.entries(spec)) note[group][key] = emptyValue(kind);
  }
  note.flags = [];
  return note;
}

// null is a value that could not be measured
const isAmount = (v) => v === null || (isNum(v) && v >= 0);
const isCount = (v) => v === null || (Number.isInteger(v) && v >= 0);
const isShare = (v) => v === null || (isNum(v) && v >= 0 && v <= 1);
const isBand = (v) => v === null || (Array.isArray(v) && v.length === 2 && v.every(isNum));

const mapOf = (ok) => (v) => isObj(v) && Object.values(v).every(ok);
const CHECKS = {
  [C]: [isCount, 'expected an integer >= 0 or null'],
  [A]: [isAmount, 'expected a number >= 0 or null'],
  [SHARE]: [isShare, 'expected a number in 0..1 or null'],
  [STRINGS]: [(v) => Array.isArray(v) && v.every(isStr), 'expected an array of strings'],
  [AMOUNT_MAP]: [mapOf(isAmount), 'expected an object of numbers >= 0 or null'],
  [COUNT_MAP]: [mapOf(isCount), 'expected an object of integers >= 0 or null'],
  [P50_MAX]: [(v) => isObj(v) && isAmount(v.p50) && isAmount(v.max), 'expected {p50, max} numbers >= 0 or null'],
  [IN_FLIGHT]: [(v) => Array.isArray(v) && v.every((x) => isObj(x) && isStr(x.id) && x.id !== '' && isAmount(x.ageH)), 'expected an array of {id, ageH >= 0 or null}'],
};

/** Why `value` is not of `kind`, or null when it is. */
function kindError(kind, value) {
  const [ok, why] = CHECKS[kind];
  return ok(value) ? null : why;
}

function flagErrors(flag, i) {
  if (!isObj(flag)) return [`flags[${i}]: expected an object`];
  const errors = [];
  for (const key of Object.keys(flag)) if (!FLAG_KEYS.includes(key)) errors.push(`flags[${i}]: unknown key ${key}`);
  if (!isStr(flag.measure) || flag.measure === '') errors.push(`flags[${i}].measure: expected a non-empty string`);
  if (!isBand(flag.band)) errors.push(`flags[${i}].band: expected [low, high] numbers or null`);
  if (!(flag.cause === null || isStr(flag.cause))) errors.push(`flags[${i}].cause: expected a string or null`);
  if (!(flag.value === null || isNum(flag.value) || isStr(flag.value))) errors.push(`flags[${i}].value: expected a number, a string or null`);
  if (!KINDS.has(flag.kind)) errors.push(`flags[${i}].kind: expected baseline, fleet or alarm`);
  for (const key of ['normal', 'measured']) if (typeof flag[key] !== 'boolean') errors.push(`flags[${i}].${key}: expected a boolean`);
  if (!Array.isArray(flag.evidence) || !flag.evidence.every(isStr)) errors.push(`flags[${i}].evidence: expected an array of strings`);
  return errors;
}

/** Missing or wrong-typed C5 keys and unknown top-level keys; [] for a well-shaped note. */
export function noteShapeErrors(note) {
  if (!isObj(note)) return ['note: expected an object'];
  const errors = [];
  for (const key of Object.keys(note)) if (!TOP_KEYS.includes(key)) errors.push(`unknown key ${key}`);
  if (!('schema' in note)) errors.push('missing schema');
  else if (note.schema !== 1) errors.push('schema: expected 1');
  for (const key of TEXT_KEYS) {
    if (!(key in note)) errors.push(`missing ${key}`);
    else if (!isStr(note[key]) || note[key] === '') errors.push(`${key}: expected a non-empty string`);
    else if (key === 'date' && !DATE_RE.test(note[key])) errors.push('date: expected YYYY-MM-DD');
  }
  for (const [group, spec] of Object.entries(GROUPS)) {
    if (!(group in note)) {
      errors.push(`missing ${group}`);
      continue;
    }
    if (!isObj(note[group])) {
      errors.push(`${group}: expected an object`);
      continue;
    }
    for (const [key, kind] of Object.entries(spec)) {
      if (!(key in note[group])) errors.push(`missing ${group}.${key}`);
      else {
        const err = kindError(kind, note[group][key]);
        if (err) errors.push(`${group}.${key}: ${err}`);
      }
    }
  }
  if (!('flags' in note)) errors.push('missing flags');
  else if (!Array.isArray(note.flags)) errors.push('flags: expected an array');
  else note.flags.forEach((flag, i) => errors.push(...flagErrors(flag, i)));
  errors.push(...droppedErrors(note));
  return errors;
}

/** The optional `dropped` (what fitNote cut): absent, or an array of non-empty strings. */
function droppedErrors(note) {
  if (!('dropped' in note)) return [];
  const ok = Array.isArray(note.dropped) && note.dropped.every((s) => isStr(s) && s !== '');
  return ok ? [] : ['dropped: expected an array of non-empty strings'];
}

const flagsOf = (note) => (Array.isArray(note.flags) ? note.flags.filter(isObj) : []);

/** Every flag's evidence cut to `keep` lines of at most `width` chars; true when anything changed. */
function cutEvidence(note, keep, width = Infinity) {
  let changed = false;
  for (const flag of flagsOf(note)) {
    if (!Array.isArray(flag.evidence)) continue;
    const next = flag.evidence.slice(0, keep).map((s) => (isStr(s) && s.length > width ? s.slice(0, width) : s));
    if (next.length !== flag.evidence.length || next.some((s, i) => s !== flag.evidence[i])) changed = true;
    flag.evidence = next;
  }
  return changed;
}

/** `obj` cut to its `keep` highest values (ties by name); the step label, or null when it was small enough. */
function topOf(holder, key, keep, label) {
  const obj = holder?.[key];
  if (!isObj(obj)) return null;
  const entries = Object.entries(obj);
  if (entries.length <= keep) return null;
  // an unmeasured (null) value ranks below every number
  const rank = (v) => (isNum(v) ? v : -1);
  const kept = [...entries].sort((a, b) => (rank(b[1]) - rank(a[1])) || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).slice(0, keep);
  holder[key] = Object.fromEntries(kept);
  return `${label} ${entries.length}->${keep}`;
}

function cutList(holder, key, keep, label, order) {
  const list = holder?.[key];
  if (!Array.isArray(list) || list.length <= keep) return null;
  holder[key] = (order ? [...list].sort(order) : list).slice(0, keep);
  return `${label} ${list.length}->${keep}`;
}

const ageOf = (x) => (isNum(x?.ageH) ? x.ageH : -1);
const oldestFirst = (a, b) => ageOf(b) - ageOf(a) || (String(a?.id) < String(b?.id) ? -1 : String(a?.id) > String(b?.id) ? 1 : 0);

const STRING_MAX = 64;
// the top-level strings strings>64 leaves whole
const UNCUT = new Set(['schema', 'project', 'host', 'date']);
// stands in for the label of the step under way while sizing; longer than any label a step writes
const RESERVED_LABEL = 'x'.repeat(24);

/** `s` cut to STRING_MAX characters (code points); `s` itself when it is short enough. */
function cut64(s) {
  if (s.length <= STRING_MAX) return s;
  const chars = Array.from(s);
  return chars.length <= STRING_MAX ? s : chars.slice(0, STRING_MAX).join('');
}

/** `v` with every string in it cut to 64 characters; `keyed` also cuts this object's own keys (a first key wins a clash). */
function cutStringsIn(v, keyed = false) {
  if (isStr(v)) return cut64(v);
  if (Array.isArray(v)) return v.map((x) => cutStringsIn(x));
  if (!isObj(v)) return v;
  const out = {};
  for (const [k, x] of Object.entries(v)) {
    const key = keyed ? cut64(k) : k;
    if (!Object.prototype.hasOwnProperty.call(out, key)) out[key] = cutStringsIn(x);
  }
  return out;
}

/** Every string value in `n` but schema, project, host and date, and the keys of spend.meters and quality.p0p1ByStep, cut to 64 characters; true when anything changed. */
function cutStrings(n) {
  const before = JSON.stringify(n);
  for (const key of Object.keys(n)) {
    if (UNCUT.has(key)) continue;
    n[key] = cutStringsIn(n[key]);
  }
  if (isObj(n.spend) && isObj(n.spend.meters)) n.spend.meters = cutStringsIn(n.spend.meters, true);
  if (isObj(n.quality) && isObj(n.quality.p0p1ByStep)) n.quality.p0p1ByStep = cutStringsIn(n.quality.p0p1ByStep, true);
  return JSON.stringify(n) !== before;
}

/** Flags popped from the end while `over()` and the last one passes `may`; the step label, or null when none went. */
function popFlags(n, over, may, label) {
  if (!Array.isArray(n.flags)) return null;
  const before = n.flags.length;
  while (n.flags.length && may(n.flags[n.flags.length - 1]) && over()) n.flags.pop();
  return n.flags.length === before ? null : `${label} ${before}->${n.flags.length}`;
}

/**
 * The note within NOTE_MAX_BYTES, `dropped` included: each step runs only while the note is still too
 * big, and each step that changed something is named, in step order, in `dropped` and in the returned
 * note's `dropped` key. Every evidence line goes before the first flag, and alarm flags outlast every
 * data cut: only the last step pops them. While fitting, the note is sized with the labels so far plus
 * one reserved label, so the final note with its real labels fits. No C5 key is ever removed. A note that fits comes back as
 * it was, with dropped [] and no `dropped` key. A note still over after every step throws.
 */
export function fitNote(note) {
  if (size(note) <= NOTE_MAX_BYTES) return { note, dropped: [] };
  const n = structuredClone(note);
  if (isObj(n)) delete n.dropped;
  const dropped = [];
  const over = () => size({ ...n, dropped: [...dropped, RESERVED_LABEL] }) > NOTE_MAX_BYTES;
  const steps = [
    () => (cutEvidence(n, 2, 100) ? 'evidence>2' : null),
    () => cutList(n.tests, 'budgetBreach', 3, 'budgetBreach'),
    () => cutList(n.product, 'inFlight', 5, 'inFlight', oldestFirst),
    () => (cutEvidence(n, 1) ? 'evidence>1' : null),
    () => topOf(n.spend, 'meters', 3, 'meters'),
    () => topOf(n.quality, 'p0p1ByStep', 4, 'p0p1ByStep'),
    // a flag outranks its evidence: every evidence line goes before the first flag does
    () => (cutEvidence(n, 0) ? 'evidence>0' : null),
    // the flags after the last alarm: judge's order puts the alarms first, so normal flags go first
    () => popFlags(n, over, (f) => f?.kind !== 'alarm', 'flags'),
    // the last resort: one of each list, then every string at 64 characters
    () => cutList(n.product, 'inFlight', 1, 'inFlight', oldestFirst),
    () => topOf(n.spend, 'meters', 1, 'meters'),
    () => topOf(n.quality, 'p0p1ByStep', 1, 'p0p1ByStep'),
    () => cutList(n.tests, 'budgetBreach', 1, 'budgetBreach'),
    () => (cutStrings(n) ? `strings>${STRING_MAX}` : null),
    // the alarms are the reason the note exists: they go last of all
    () => popFlags(n, over, () => true, 'alarms'),
  ];
  for (const step of steps) {
    if (!over()) break;
    const label = step();
    if (label) dropped.push(label);
  }
  if (dropped.length) n.dropped = [...dropped];
  const bytes = size(n);
  if (bytes > NOTE_MAX_BYTES) throw new Error(`note over ${NOTE_MAX_BYTES} bytes after every cut: ${bytes}`);
  return { note: n, dropped };
}

/** One line of printable ASCII. */
const ascii = (v) => String(v ?? '').replace(/[^\x20-\x7e]/g, '?');

function valueText(v) {
  if (v === null) return 'n/a';
  if (isNum(v)) return String(v);
  if (Array.isArray(v)) return String(v.length);
  if (isObj(v)) {
    const parts = Object.entries(v).map(([k, x]) => `${ascii(k)}=${x === null ? 'n/a' : isNum(x) ? x : ascii(x)}`);
    return parts.length ? parts.join(' ') : '-';
  }
  return ascii(v === undefined ? '-' : v);
}

const flagLine = (f) => `- [${ascii(f?.kind)}] ${ascii(f?.measure)} ${f?.value === null ? 'n/a' : ascii(f?.value)} (${ascii(bandText(f))}): ${f?.cause === null ? 'n/a' : ascii(f?.cause)}${f?.normal ? ' (normal)' : ''}`;

/**
 * The note's markdown: a title, one line per C5 group, one per flag, and what fitNote dropped (the note's
 * `dropped`, else the option's); at most MD_MAX_LINES lines.
 */
export function renderNoteMd(note, { dropped = [] } = {}) {
  const n = isObj(note) ? note : {};
  const head = [`# ${ascii(n.project)} ${ascii(n.date)} (${ascii(n.host)})`];
  for (const [group, spec] of Object.entries(GROUPS)) {
    const g = isObj(n[group]) ? n[group] : {};
    head.push(`- ${group}: ${Object.keys(spec).map((key) => `${key} ${valueText(g[key])}`).join(', ')}`);
  }
  const cut = Array.isArray(n.dropped) ? n.dropped : Array.isArray(dropped) ? dropped : [];
  const tail = cut.length ? [`- dropped: ${cut.map(ascii).join(', ')}`] : [];
  const flags = (Array.isArray(n.flags) ? n.flags : []).map(flagLine);
  const room = Math.max(1, MD_MAX_LINES - head.length - tail.length);
  const shown = flags.length <= room ? flags : [...flags.slice(0, room - 1), `- ... ${flags.length - (room - 1)} more flags`];
  return `${[...head, ...shown, ...tail].join('\n')}\n`;
}

/**
 * Writes `<date>.json` and `<date>.md` into each dir (created when missing), each to a temp name in the
 * same dir and then renamed. A failure in one dir is returned as `error <dir>: <message>` and the other
 * dirs are still written; it never throws.
 */
export function writeNote(note, md, { dirs = [] } = {}) {
  const files = [];
  const date = isObj(note) ? note.date : undefined;
  const text = String(md ?? '');
  const bodies = () => [
    [`${date}.json`, JSON.stringify(note)],
    [`${date}.md`, text.endsWith('\n') ? text : `${text}\n`],
  ];
  for (const dir of dirs) {
    try {
      if (!isStr(date) || !DATE_RE.test(date)) throw new Error(`bad note date ${JSON.stringify(date)}`);
      fs.mkdirSync(dir, { recursive: true });
      for (const [name, body] of bodies()) {
        const file = path.join(dir, name);
        const temp = path.join(dir, `.${name}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`);
        try {
          fs.writeFileSync(temp, body);
          fs.renameSync(temp, file);
        } catch (err) {
          try {
            fs.rmSync(temp, { force: true });
          } catch {
            // the temp file was never created
          }
          throw err;
        }
        files.push(file);
      }
    } catch (err) {
      files.push(`error ${dir}: ${err.message}`);
    }
  }
  return { files };
}

function validDate(s) {
  if (!isStr(s) || !DATE_RE.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

const shiftDate = (s, days) => {
  const d = new Date(`${s}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

/**
 * The notes in `dir` dated before `beforeDate` and no more than `days` days before it, sorted by date.
 * Only `<YYYY-MM-DD>.json` files are read; a file that does not parse, is misshaped or carries another
 * date is skipped. A missing dir gives [].
 */
export function readNotes(dir, { beforeDate, days = 14 } = {}) {
  if (!validDate(beforeDate)) throw new TypeError(`readNotes: beforeDate must be YYYY-MM-DD, got ${JSON.stringify(beforeDate)}`);
  const from = shiftDate(beforeDate, -days);
  let names;
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const notes = [];
  for (const name of names.filter((x) => NOTE_FILE_RE.test(x)).sort()) {
    const date = name.slice(0, 10);
    if (date >= beforeDate || date < from) continue;
    let note;
    try {
      note = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
    } catch {
      continue;
    }
    if (noteShapeErrors(note).length || note.date !== date) continue;
    notes.push(note);
  }
  return notes;
}
