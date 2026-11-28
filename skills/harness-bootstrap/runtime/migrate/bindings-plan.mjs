// harness-bootstrap migrate: the bindings plan. It reads each template-backed file an old install copied,
// takes the values in its [B] regions, and keeps only the ones that are the project's own: a value equal to
// the install-time template default or to the runtime's current default is a default, not a binding (N6).
// The result is the v14 bindings file `.agents/harness.json` (C3) plus everything the page must see.
// Pure apart from reading files under `top` and `runtimeDir`: nothing here writes or spawns.
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { ALIASES, bindingErrors, bindingFrom, revive, sizeWarnings, validateBindings } from '../lib/bindings.mjs';
import { countName, extractBindings, kindOf, maskedSha, nextSignificant } from './extract.mjs';
import { holder } from './held.mjs';
import { lookup, matchMasked } from './history.mjs';
import { fileEntries, moduleOf } from './manifest.mjs';

const MAX_GUARD_LINES = 50;
const DEFAULT_MAINLINE = 'main'; // the runtime's mainline when harness.json names none
// C3's field order; any other field an existing harness.json holds follows, in its own order.
const ORDER = ['schema', 'project', 'home', 'runtime', 'mainline', 'registry', 'idPattern', 'gates', 'precommit',
  'budgets', 'paths', 'dirs', 'log', 'guard', 'models', 'bindings'];
// Fields whose keys merge one by one with an existing harness.json; `bindings` merges per module and name.
const KEYED = new Set(['budgets', 'paths', 'dirs', 'log', 'guard', 'models']);

const norm = (text) => String(text).replace(/\r\n/g, '\n');
const sha256 = (text) => createHash('sha256').update(text).digest('hex');
const has = (obj, key) => obj !== null && typeof obj === 'object' && Object.prototype.hasOwnProperty.call(obj, key);
// The JSON form of a value: what harness.json and history.json hold (undefined reads as null).
const jsonOf = (v) => (v === undefined ? null : JSON.parse(JSON.stringify(v)));
const eq = (a, b) => isDeepStrictEqual(a, b);
const byteOrder = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const keyOf = (module, name) => `${module}.${name}`;
const prettyLines = (v) => JSON.stringify(v, null, 2).split('\n').length;
// DEC-12: `mainline` feeds an array default as [value], so for that field alone a one-string array is that string.
const asField = (field, v) => (field === 'mainline' && Array.isArray(v) && v.length === 1 && typeof v[0] === 'string' ? v[0] : v);
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
// A shell template's lowercase value name (unit-stack's stack_* functions) is bound as UPPER_SNAKE, the
// only form the loader takes; comparisons with the defaults still use the name as extracted.
const boundName = (kind, name) => (kind === 'sh' && /^[a-z_][a-z0-9_]*$/.test(name) ? name.toUpperCase() : name);
// v14 reads models from host.json; harness.json `models` holds only a repository's own choices.
const MODELS_TEMPLATE = 'templates/harness-models.json';
// N (DEC-84): the runner's template, read for a runner the manifest keeps at its own path too
const RUNNER_TEMPLATE = 'templates/run-gates.sh';
const firstLineOf = (error) => String((error && error.message) || error).split('\n')[0];

/**
 * T (DEC-85): whether a copy with nothing to carry was edited after install: its text differs from the manifest's
 * sha256, or, for a copy written verbatim (a test, or no [B] in it), from its template's (templateSha256, the
 * generation date as YYYY-MM-DD), whatever the manifest's sha256 says (an install that re-recorded it).
 */
function editedCopy(entry, text, isTest) {
  if (typeof entry.sha256 === 'string' && sha256(text) !== entry.sha256) return true;
  if (typeof entry.templateSha256 !== 'string' || !(isTest || !text.includes('[B]'))) return false;
  const lf = String(text).replace(/\r\n/g, '\n');
  return ![text, lf, lf.replace(/\bgenerated \d{4}-\d{2}-\d{2}\b/g, 'generated YYYY-MM-DD')].some((t) => sha256(t) === entry.templateSha256);
}

/**
 * The gate lines a runner registers, uncommented `gate` and `gate_counted` lines: {inside, outside}, the count
 * between the harness:gates markers and the 1-based lines of those outside them (A-2: migrate reads only the
 * block; no runner template version has one outside it).
 */
function registeredGates(text) {
  let inBlock = false;
  let inside = 0;
  const outside = [];
  String(text).replace(/\r\n?/g, '\n').split('\n').forEach((line, k) => {
    if (/^\s*#\s*>>>\s*harness:gates/.test(line)) inBlock = true;
    else if (/^\s*#\s*<<<\s*harness:gates/.test(line)) inBlock = false;
    else if (/^\s*gate(?:_counted)?\s/.test(line)) {
      if (inBlock) inside += 1;
      else outside.push(k + 1);
    }
  });
  return { inside, outside };
}

/**
 * N (DEC-84): the shell files the manifest lists with no template (kept: a reviewed runner at its own path,
 * `.agents/skills/verify/run-gates.sh`) that hold the gates block or set one of the runner's [B] names
 * (`names`), as entries read against the runner's template: [{path, template, keptRunner: true}].
 */
function keptRunners(m, top, names) {
  const entries = m && Array.isArray(m.entries) ? m.entries : [];
  const out = [];
  for (const e of entries) {
    if (!e || typeof e.path !== 'string' || typeof e.template === 'string' || (e.block !== undefined && e.block !== null) || !/\.sh$/.test(e.path)) continue;
    const text = readText(join(top, e.path));
    if (text === null) continue;
    const sets = text.includes('[B]') && names.some((n) => new RegExp(`^\\s*${n}=`, 'm').test(text));
    if (/^\s*#\s*>>>\s*harness:gates/m.test(text) || sets) out.push({ path: e.path, template: RUNNER_TEMPLATE, keptRunner: true });
  }
  return out.sort((a, b) => byteOrder(a.path, b.path));
}

// A line break or a control character that would split or hide one report line (TAB stays).
// eslint-disable-next-line no-control-regex -- the class exists to match control characters (DEC-47: one physical line)
const BREAKS = /\r\n|[\n\r\u2028\u2029\u0085\u0000-\u0008\u000b-\u001f\u007f]/g;
const breakEscape = (c) => {
  if (c === '\r\n' || c === '\n') return '\\n';
  if (c === '\r') return '\\r';
  return `\\u${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`;
};
/**
 * `s` as one physical line: CRLF and LF as \n, a lone CR as \r, U+2028, U+2029 and U+0085 as \u2028,
 * \u2029 and \u0085, every other C0 control but TAB, and DEL, as \u00XX; everything else unchanged.
 */
export const oneLine = (s) => String(s).replace(BREAKS, breakEscape);

const REGION_TEXT_MAX = 160;
// One piece of a preview: CRLF, a surrogate pair, or one code unit.
const PIECE = /\r\n|[\ud800-\udbff][\udc00-\udfff]|[\s\S]/g;
const LONE_SURROGATE = /^[\ud800-\udfff]$/;
/**
 * A refused binding's source as one line (oneLine), cut to at most 160 code units with `...` when longer.
 * The cut keeps whole pieces only: a code point, or one escape; a lone surrogate reads as \uXXXX.
 */
export const regionText = (source) => {
  const pieces = (String(source ?? '').match(PIECE) || [])
    .map((p) => (LONE_SURROGATE.test(p) ? `\\u${p.charCodeAt(0).toString(16).toUpperCase()}` : oneLine(p)));
  const whole = pieces.join('');
  if (whole.length <= REGION_TEXT_MAX) return whole;
  let out = '';
  for (const p of pieces) {
    if (out.length + p.length > REGION_TEXT_MAX) break;
    out += p;
  }
  return `${out}...`;
};
const atLine = (path, line) => (line ? `${path}:${line}` : path);

// The `hosts` object of a models file's text; throws when the text does not parse or holds none.
function hostsOf(text) {
  const data = JSON.parse(text);
  if (!isObject(data) || !isObject(data.hosts)) throw new Error('no hosts object');
  return data.hosts;
}

// The three largest top-level fields or bindings[module][NAME] entries, by their own pretty-printed lines.
function largestItems(obj) {
  const items = [];
  for (const [k, v] of Object.entries(obj)) {
    if (k !== 'bindings' || !isObject(v)) { items.push([k, prettyLines(v)]); continue; }
    for (const [mod, names] of Object.entries(v)) {
      if (!isObject(names)) { items.push([`bindings.${mod}`, prettyLines(names)]); continue; }
      for (const [n, val] of Object.entries(names)) items.push([`bindings.${mod}.${n}`, prettyLines(val)]);
    }
  }
  items.sort((a, b) => b[1] - a[1] || byteOrder(a[0], b[0]));
  return items.slice(0, 3);
}

// A [B] declaration whose value is a function returning null and nothing else: `() => null`, `id => (null)`,
// `(a, b) => { return null; }` or `function () { return null; }`, comments aside. No async or generator, no
// default parameter, and nothing quoted: a string, a template or a regex in it is some other function.
const IDENT = '[A-Za-z_$][\\w$]*';
const PARAMS = `\\(\\s*(?:${IDENT}(?:\\s*,\\s*${IDENT})*\\s*,?\\s*)?\\)`;
const NULL_FN = new RegExp(`^(?:export\\s+)?const\\s+(${IDENT})\\s*=\\s*(?:(?:${PARAMS}|${IDENT})\\s*=>\\s*(?:null|\\(\\s*null\\s*\\)|\\{\\s*return\\s+null\\s*;?\\s*\\})|function\\s*(?:${IDENT}\\s*)?${PARAMS}\\s*\\{\\s*return\\s+null\\s*;?\\s*\\})\\s*;?$`);
export function nullFunction(source, name) {
  const code = String(source ?? '').replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ').trim();
  if (/['"`/]/.test(code)) return false;
  const m = NULL_FN.exec(code);
  return Boolean(m) && m[1] === name;
}

/** Whether binding module.NAME to null in harness.json takes effect over v14's default `def` (its JSON form). */
function takesNull(module, name, def) {
  return bindingTaken({ schema: 1, bindings: { [module]: { [name]: null } } }, module, name, revive(jsonOf(def)), `bindings.${module}.${name}`);
}

/** The parts of a dotted field. `bindings.<module>.<NAME>` keeps a module name that holds a dot whole. */
export function fieldParts(field) {
  if (field.startsWith('bindings.')) {
    const rest = field.slice('bindings.'.length);
    const dot = rest.lastIndexOf('.');
    return ['bindings', rest.slice(0, dot), rest.slice(dot + 1)];
  }
  return field.split('.');
}

function getPath(obj, parts) {
  let cur = obj;
  for (const p of parts) {
    if (!has(cur, p)) return undefined;
    cur = cur[p];
  }
  return cur;
}

/** True when `field` is a place the loader's bindingFrom reads module.NAME from: its own key or its alias field. */
function loaderReads(module, name, field) {
  const alias = ALIASES[`${module}:${name}`] || ALIASES[name];
  return field === undefined || field === null || field === `bindings.${module}.${name}` || Boolean(alias && field === alias.field);
}

// L (DEC-83): the modules a shell template reads through `harness bindings --sh` (toShell), never bindingFrom
const SHELL_MODULES = new Set(['run-gates', 'unit-stack']);

/**
 * B-2 (fx4a2 r2): whether the repository's binding of module.NAME in `data` (a harness.json object) takes
 * effect. At a field the loader reads (`bindings.<module>.<NAME>` or the alias field): a value is there and
 * bindingFrom(data, module, NAME, fallback) adds no line to bindingErrors(), so it returns the repository's
 * value rather than the fallback. At a field it never reads (top-level `models`, `gates`): a value is there
 * and validateBindings(data) names no problem at that field. data null: false. L: a SHELL_MODULES NAME bound
 * to a number or a boolean where the default is a string is taken.
 */
export function bindingTaken(data, module, name, fallback, field) {
  if (!isObject(data)) return false;
  if (!loaderReads(module, name, field)) {
    if (getPath(data, fieldParts(field)) === undefined) return false;
    return !validateBindings(data).some((p) => p.startsWith(field) && /^[ .[]/.test(p.slice(field.length)));
  }
  const own = data.bindings && data.bindings[module];
  const alias = ALIASES[`${module}:${name}`] || ALIASES[name];
  const isOwn = Boolean(own) && Object.prototype.hasOwnProperty.call(own, name);
  const bound = isOwn || Boolean(alias && getPath(data, alias.field.split('.')) !== undefined);
  if (!bound) return false;
  // L (DEC-83): a shell template's NAME reaches it through toShell, which prints a number or a boolean as its text
  if (SHELL_MODULES.has(module) && typeof fallback === 'string') {
    const v = isOwn ? own[name] : getPath(data, alias.field.split('.'));
    if ((typeof v === 'number' && Number.isFinite(v)) || typeof v === 'boolean') return true;
  }
  const before = bindingErrors().length;
  bindingFrom(data, module, name, fallback);
  return bindingErrors().length === before;
}

function setPath(obj, parts, value) {
  let cur = obj;
  for (const p of parts.slice(0, -1)) {
    if (!has(cur, p) || cur[p] === null || typeof cur[p] !== 'object' || Array.isArray(cur[p])) cur[p] = {};
    cur = cur[p];
  }
  cur[parts[parts.length - 1]] = value;
}

// The 1-based line where NAME is declared inside a [B] region of `lines`, or undefined.
function lineOf(lines, regions, kind, name) {
  const esc = name.replace(/[$]/g, '\\$');
  const re = kind === 'js'
    ? new RegExp(`^\\s*(?:export\\s+)?const\\s+${esc}\\s*=`)
    : new RegExp(`^\\s*(?:${esc}=|${esc}\\s*\\(\\))`);
  for (const r of regions) {
    for (let i = r.start; i <= r.end; i += 1) if (re.test(lines[i])) return i + 1;
  }
  return undefined;
}

/**
 * DEC-72, DEC-73: the token rule for one install file whose template has a v14 text. A NAME v14 reads there is
 * carried only when its text agrees with the template's: one accepted entry, no more whole-word mentions of
 * NAME in the token text (extract's `tokens`: every [B] region line and stray marker line) than the template's
 * baseline t, and (js) an accepted value that names no other read NAME mentioned more often than its t.
 *   ext       extractBindings' result for the install file
 *   reads     the NAMEs v14 reads in `module` (now14 values and functions; `gates` is exempt)
 *   at        V, the history entry the plan matched for the file, or null (one without `counts` reads as null)
 *   versions  every history entry recorded for the file's path; those with `counts` are H(F)
 * c(NAME) leaves out the NAME argument of the b() call that heads N's own value (DEC-74); history counts stay raw.
 * t is V.counts[NAME] (0 without the key) with V, else the highest counts[NAME] over H(F), at least 1. A NAME
 * extract already refused is left to DEC-66/67. Returns the refused NAMEs in byte order:
 * [{name, line, source, error, refused: true, rule: 'token'}]. Known limits: a NAME computed at run time, eval.
 */
export function tokenRule({ ext, kind, module, reads, at = null, versions = [] }) {
  const V = at && isObject(at.counts) ? at : null;
  const H = (Array.isArray(versions) ? versions : []).filter((e) => e && isObject(e.counts));
  const tokens = ext.tokens || { lines: [], accepted: [], escapeAt: null };
  const text = tokens.lines.map((l) => l.text).join('\n');
  const memo = new Map();
  // DEC-74: one mention goes uncounted, the NAME argument of the b('<module>', '<NAME>', ...) call that heads N's
  // own value (js, one accepted entry whose first line starts with `[export] const NAME =`). From that `=` the
  // value must read, token by token with whitespace and comments between: an optional `Number(process.env.X ??`,
  // any `(`, then `b`, `(`, '<module>', `,`, '<NAME>', `,` (plain quoted strings, no backslash or line break).
  // A nested self-call, a later declaration, a comment, a string or another argument still counts.
  const selfArg = (n) => {
    const own = kind === 'js' ? tokens.accepted.filter((a) => a.name === n) : [];
    if (own.length !== 1 || typeof module !== 'string' || module === '') return 0;
    const src = own[0].source;
    const lit = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const head = new RegExp(`^\\s*(?:export\\s+)?const\\s+${lit(n)}\\s*=`).exec(src.split('\n')[0]);
    if (!head) return 0;
    let i = head[0].length;
    const ID = /[A-Za-z0-9_$]/;
    // each reader takes one token at the next significant index and advances i, or returns false
    const word = (w) => {
      const j = nextSignificant(src, i);
      if (!src.startsWith(w, j) || ID.test(src[j + w.length] || '')) return false;
      i = j + w.length;
      return true;
    };
    const ident = () => {
      const m = /^[A-Za-z_$][A-Za-z0-9_$]*/.exec(src.slice(nextSignificant(src, i)));
      return m ? word(m[0]) : false;
    };
    const punct = (p) => {
      const j = nextSignificant(src, i);
      if (!src.startsWith(p, j)) return false;
      i = j + p.length;
      return true;
    };
    const str = (s) => {
      const j = nextSignificant(src, i);
      const m = /^(?:'([^'\\\n\r\u2028\u2029]*)'|"([^"\\\n\r\u2028\u2029]*)")/.exec(src.slice(j));
      if (!m || (m[1] ?? m[2]) !== s) return false;
      i = j + m[0].length;
      return true;
    };
    const start = i;
    const env = word('Number') && punct('(') && word('process') && punct('.') && word('env') && punct('.') && ident() && punct('??');
    if (!env) i = start;
    while (punct('(')) { /* any number of ( */ }
    return word('b') && punct('(') && str(module) && punct(',') && str(n) && punct(',') ? 1 : 0;
  };
  const c = (n) => {
    if (!memo.has(n)) memo.set(n, countName(n, text) - selfArg(n));
    return memo.get(n);
  };
  const t = (n) => {
    if (V) return has(V.counts, n) ? V.counts[n] : 0;
    let max = 1;
    for (const e of H) if (has(e.counts, n) && e.counts[n] > max) max = e.counts[n];
    return max;
  };
  const names = [...new Set(reads)].filter((n) => n !== 'gates').sort(byteOrder);
  const skip = new Set(ext.unparsed.map((u) => u.name));
  const acceptedOf = (n) => (kind === 'js' ? tokens.accepted.filter((a) => a.name === n) : []);
  const countOf = (n) => (kind === 'js' ? acceptedOf(n).length : has(ext.values, n) || has(ext.functions, n) ? 1 : 0);
  const asPlace = (l) => ({ line: l.line, source: l.text });
  const holding = (n) => tokens.lines.find((l) => countName(n, l.text) > 0);
  // where a refused NAME is reported: its first accepted entry (js), its assignment or function line (sh),
  // else the first token line that names it
  const placeOf = (n) => {
    const e = acceptedOf(n)[0];
    if (e) return { line: e.line, source: e.source };
    const esc = n.replace(/[$]/g, '\\$');
    const decl = kind === 'sh' && countOf(n) > 0 ? tokens.lines.find((l) => new RegExp(`^\\s*(?:${esc}=|${esc}\\s*\\(\\))`).test(l.text)) : undefined;
    return asPlace(decl || holding(n));
  };
  const out = [];
  const refused = new Set();
  const refuse = (n, error, place) => {
    refused.add(n);
    out.push({ name: n, line: place.line, source: place.source, error, refused: true, rule: 'token' });
  };
  for (const n of names) {
    if (skip.has(n)) continue;
    const cn = c(n);
    const a = countOf(n);
    if (a === 0) {
      if (cn > 0) refuse(n, `named ${cn} times, the template ${t(n)}, in no entry migrate reads`, asPlace(holding(n)));
      continue;
    }
    if (a >= 2) {
      refuse(n, `named ${cn} times, the template ${t(n)}, in ${a} entries`, placeOf(n));
      continue;
    }
    if (cn > t(n)) {
      refuse(n, `named ${cn} times, the template ${t(n)}`, placeOf(n));
      continue;
    }
    if (kind === 'js') {
      const source = acceptedOf(n)[0].source;
      const x = names.find((y) => y !== n && countName(y, source) > 0 && c(y) > t(y));
      if (x !== undefined) refuse(n, `its value names ${module}.${x}`, placeOf(n));
    }
  }
  // rule 5: an identifier escape outside every accepted entry, where the template has none
  const escapeAt = kind === 'js' ? tokens.escapeAt : null;
  if (escapeAt && (V ? V.escape !== true : !H.some((e) => e.escape === true))) {
    for (const n of names) {
      if (!skip.has(n) && !refused.has(n) && countOf(n) === 0) refuse(n, 'identifier escape', asPlace(escapeAt));
    }
  }
  return out.sort((x, y) => byteOrder(x.name, y.name));
}

// The first line of the gates region, 1-based.
const gatesLine = (regions) => {
  const r = regions.find((x) => x.form === 'gates');
  return r ? r.start + 1 : undefined;
};

function readText(file) {
  try {
    return norm(readFileSync(file, 'utf8'));
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR' || error.code === 'EISDIR')) return null;
    throw error;
  }
}

/**
 * The bindings plan for the install at `top`. See the spec of slice 05a for each list.
 * aliasOf(module, NAME) -> a dotted field ('dirs.steps') or null; validate(obj) -> errors[] (null: skip).
 * A [B] binding extract.mjs refused (unparsed) is hand-bound by `existing` (handBound), blocks when v14
 * reads it and `existing` does not bind it, or is unread when v14 does not read it; a thing in a region
 * with no name is a localLines entry. Each of the three lists carries the install's full `source`.
 */
export function planBindings({ top, manifest, history, runtimeDir, aliasOf, host, project, existing = null, validate = null }) {
  const m = manifest && manifest.manifest && manifest.file ? manifest.manifest : manifest;
  const alias = typeof aliasOf === 'function' ? aliasOf : () => null;
  const out = {
    harnessJson: null, carried: [], defaults: [], localFixes: [], unparsed: [], stray: [], conflicts: [],
    unknownTemplates: [], retired: [], retiredNames: [], edited: [], missing: [], keptExisting: [], blocked: [],
    dropped: [], models: [], modelsRetired: [], handBound: [], unread: [], localLines: [], sizeWarnings: [], largest: [],
  };
  const templateOf = new Map(); // module -> the template its runtime default is read from
  const observations = []; // one per value read: {module, name, value, path, line?, field?, cls, reason?, note?}
  const runtimeCache = new Map();
  const holds = holder(runtimeDir); // a test template the install left out is held too (C1)
  const runtimeOf = (template, kind, module) => {
    if (!runtimeCache.has(template)) {
      const text = readText(join(runtimeDir, template));
      runtimeCache.set(template, text === null ? null : extractBindings(text, { kind, module }));
    }
    return runtimeCache.get(template);
  };

  // N (DEC-84): with no template entry for the runner, a runner the manifest keeps at its own path is read as it
  const entriesRead = fileEntries(m);
  const runnerNames = existsSync(join(runtimeDir, RUNNER_TEMPLATE)) ? Object.keys(runtimeOf(RUNNER_TEMPLATE, 'sh', 'run-gates')?.values ?? {}) : [];
  const runners = entriesRead.some((e) => e.template === RUNNER_TEMPLATE) ? [] : keptRunners(m, top, runnerNames);
  out.gatesRegistered = [];
  // A2-1: the runner's "bind gates by hand" blockers, dropped once `existing` binds gates (they replace the runner's)
  const gateBlocks = new Set();
  const gateBlock = (line) => { gateBlocks.add(line); out.blocked.push(line); };
  for (const entry of [...entriesRead, ...runners]) {
    const { path, template } = entry;
    const kind = kindOf(template);
    const text = readText(join(top, path));
    if (text === null) {
      out.missing.push({ path, template });
      continue;
    }
    if (template === MODELS_TEMPLATE) {
      // the file is deleted by the files plan; a key it holds that differs from the runtime's is carried
      // DEC-67: v14 reads models, so a models file it cannot read is bound by hand or blocks
      const source = text.replace(/\s+$/, '');
      let hosts;
      try {
        hosts = hostsOf(text);
      } catch (error) {
        out.unparsed.push({ module: 'harness-models', path, line: null, name: 'hosts', error: String(error && error.message), field: 'models', source, read: true });
      }
      if (hosts) {
        const rtText = readText(join(runtimeDir, MODELS_TEMPLATE));
        const rt = rtText === null ? {} : hostsOf(rtText);
        for (const [h, keys] of Object.entries(hosts)) {
          if (!isObject(keys)) {
            out.unparsed.push({ module: 'harness-models', path, line: null, name: 'hosts', error: `hosts.${h} is not an object`, field: 'models', source, read: true });
            continue;
          }
          for (const [k, raw] of Object.entries(keys)) {
            const value = jsonOf(raw);
            if (!has(rt, h) || !isObject(rt[h]) || !has(rt[h], k)) out.modelsRetired.push({ host: h, key: k, value });
            else if (!eq(value, jsonOf(rt[h][k]))) out.models.push({ host: h, key: k, value, runtime: jsonOf(rt[h][k]) });
          }
        }
      }
      if (typeof entry.sha256 === 'string' && sha256(text) !== entry.sha256) out.edited.push({ path, template });
      continue;
    }
    const knownPath = has(history && history.templates, template);
    const isTest = /\.test\./.test(template.split('/').pop()); // build-history skips them: [B] there is prose
    if (!kind || isTest || (!knownPath && !text.includes('[B]'))) {
      // json, md, a test, or a script whose template never held [B]: nothing to carry; an edit is lost on delete
      if (kind && !holds(template)) out.retired.push({ path, template, values: {} });
      else if (editedCopy(entry, text, isTest)) out.edited.push({ path, template });
      continue;
    }
    const module = moduleOf(template);
    if (!templateOf.has(module)) templateOf.set(module, { template, kind });
    if (template === RUNNER_TEMPLATE) {
      const n = registeredGates(text);
      if (n.inside + n.outside.length > 0) out.gatesRegistered.push({ path, count: n.inside + n.outside.length });
      if (n.outside.length) {
        const shown = n.outside.slice(0, 5).join(', ') + (n.outside.length > 5 ? ` (+${n.outside.length - 5} more)` : '');
        gateBlock(`bind gates by hand in .agents/harness.json: ${path} registers gates outside the harness:gates block migrate reads (line ${shown})`);
      }
    }
    // R (DEC-85): the NAMEs v14 reads here, so a [B] comment above helper code is read at its binding
    const rt14 = existsSync(join(runtimeDir, template)) ? runtimeOf(template, kind, module) : null;
    const known = rt14 ? new Set([...Object.keys(rt14.values), ...Object.keys(rt14.functions)]) : null;
    const keep = new Set(Object.values((history && history.templates && history.templates[template]) || {})
      .flatMap((v) => [...Object.keys((v && v.defaults) || {}), ...Object.keys((v && v.functions) || {})]));
    let ext;
    try {
      ext = extractBindings(text, { kind, module, known, keep });
    } catch (error) {
      if (entry.keptRunner) gateBlock(`bind gates by hand in .agents/harness.json: ${path}, the runner the manifest keeps, holds run-gates [B] migrate cannot read: ${firstLineOf(error)}`);
      else out.unparsed.push({ module, path, line: null, name: null, error: String(error && error.message) });
      continue;
    }
    if (entry.keptRunner && ext.gates === null && registeredGates(text).inside > 0) {
      gateBlock(`bind gates by hand in .agents/harness.json: ${path}, the runner the manifest keeps, registers gates outside a block migrate reads`);
    }
    const lines = text.split('\n');

    let at = lookup(history, template, entry.templateSha256);
    let note;
    if (!at) {
      const matches = matchMasked(history, template, maskedSha(text, kind));
      if (matches.length === 1) {
        at = history.templates[template][matches[0]];
        note = 'matched by masked text';
      } else {
        at = null;
        out.unknownTemplates.push({ path, template, templateSha256: entry.templateSha256 || null, matches: matches.length });
      }
    }

    const now14 = rt14;
    // DEC-67: `read`, whether v14's runtime reads module.NAME; a file whose template is gone reads nothing
    const reads = (name) => now14 !== null && (has(now14.values, name) || has(now14.functions, name) || (name === 'gates' && now14.gates !== null));
    if (now14) {
      // DEC-72, DEC-73: a NAME the token rule refuses leaves `values` and is an unparsed entry like extract's own
      const versions = Object.values((history && history.templates && history.templates[template]) || {});
      const read14 = [...Object.keys(now14.values), ...Object.keys(now14.functions)];
      for (const r of tokenRule({ ext, kind, module, reads: read14, at, versions })) {
        delete ext.values[r.name];
        delete ext.functions[r.name];
        ext.unparsed.push(r);
      }
      // A function whose whole body is null, for a NAME v14 reads through b() and binds to null, is that
      // value. Another function for PHASE_OF goes to the page, below: the names the scanner found in its
      // body (`declared in the same const as PHASE_OF`) that v14 does not read go with it.
      const phaseFn = ext.unparsed.some((u) => u.name === 'PHASE_OF' && u.error === 'holds a function');
      ext.unparsed = ext.unparsed.filter((u) => {
        if (module === 'harness-due-core' && phaseFn && u.error === 'declared in the same const as PHASE_OF' && !reads(u.name)) return false;
        if (u.rule !== 'strictB' || u.error !== 'holds a function' || typeof u.name !== 'string' || !has(now14.values, u.name)) return true;
        if (!nullFunction(u.source, u.name) || !takesNull(module, u.name, now14.values[u.name])) return true;
        ext.values[u.name] = null;
        return false;
      });
    }
    for (const u of ext.unparsed) {
      out.unparsed.push({ module, path, line: u.line, name: u.name, error: u.error, source: u.source, ...(u.refused ? { refused: true } : {}), ...(u.rule ? { rule: u.rule } : {}), read: reads(u.name) });
    }
    for (const l of ext.lines) out.localLines.push({ module, path, line: l.line, why: l.why, source: l.source });
    if (!now14) {
      const values = jsonOf(ext.values);
      if (ext.gates !== null) values.gates = jsonOf(ext.gates);
      out.retired.push({ path, template, values });
      continue;
    }

    // values
    for (const [name, raw] of Object.entries(ext.values)) {
      const value = jsonOf(raw);
      const obs = { module, name: boundName(kind, name), value, path, line: lineOf(lines, ext.regions, kind, name), note };
      if (at && has(at.defaults, name) && eq(value, at.defaults[name])) Object.assign(obs, { cls: 'default', reason: 'install-time default' });
      else if (has(now14.values, name) && eq(value, jsonOf(now14.values[name]))) Object.assign(obs, { cls: 'default', reason: 'equals the runtime default' });
      else if (!has(now14.values, name) && !has(now14.functions, name)) Object.assign(obs, { cls: 'retired', template });
      else obs.cls = 'carried';
      observations.push(obs);
    }

    // gates: carried whole, as the top-level `gates`
    if (ext.gates !== null) {
      const value = jsonOf(ext.gates);
      const obs = { module, name: 'gates', value, path, line: gatesLine(ext.regions), field: 'gates', note };
      if (at && eq(value, at.gates)) Object.assign(obs, { cls: 'default', reason: 'install-time default' });
      else if (now14.gates !== null && eq(value, jsonOf(now14.gates))) Object.assign(obs, { cls: 'default', reason: 'equals the runtime default' });
      else obs.cls = 'carried';
      observations.push(obs);
    }

    // a kept runner stays as it is: its text outside [B] is the owner's, never a local fix of a deleted copy
    if (at && !entry.keptRunner && maskedSha(text, kind) !== at.maskedSha) out.localFixes.push({ path, template });
    for (const line of ext.stray) out.stray.push({ path, line });
  }

  // the effective value `existing` gives module.NAME: bindings[module][NAME] beats an alias field
  const fieldFor = (module, name) => (name === 'gates' && module === 'run-gates' ? 'gates' : alias(module, name) || `bindings.${module}.${name}`);
  const existingFor = (module, name) => {
    if (!existing || typeof existing !== 'object') return undefined;
    const own = getPath(existing, ['bindings', module, name]);
    if (own !== undefined) return own;
    const field = fieldFor(module, name);
    return field.startsWith('bindings.') ? undefined : getPath(existing, fieldParts(field));
  };

  // merge: one item per module.NAME; different values for one module.NAME are a conflict
  const groups = new Map();
  for (const o of observations) {
    const k = keyOf(o.module, o.name);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(o);
  }
  for (const k of [...groups.keys()].sort(byteOrder)) {
    const obs = groups.get(k);
    const { module, name } = obs[0];
    const distinct = [];
    for (const o of obs) if (!distinct.some((v) => eq(v, o.value))) distinct.push(o.value);
    if (distinct.length > 1) {
      const resolved = existingFor(module, name) !== undefined ? 'existing' : null;
      out.conflicts.push({ module, name, values: obs.map((o) => ({ path: o.path, line: o.line, value: o.value })), resolved });
      if (!resolved) out.blocked.push(`conflict ${k}: ${distinct.length} values in ${obs.map((o) => o.path).join(', ')}`);
      continue;
    }
    const first = obs.find((o) => o.cls === 'carried') || obs[0];
    const item = { module, name, value: first.value, path: first.path };
    if (first.line !== undefined) item.line = first.line;
    if (obs.length > 1) item.paths = obs.map((o) => o.path);
    if (first.note) item.note = first.note;
    if (first.cls === 'carried') out.carried.push({ ...item, field: first.field || fieldFor(module, name) });
    else if (first.cls === 'retired') out.retiredNames.push({ ...item, template: first.template });
    else out.defaults.push({ ...item, reason: first.reason });
  }

  // DEC-28: retro digests are not committed, so a carried REPORTS never carries a retro path
  const reports = out.carried.findIndex((c) => c.module === 'harness-due-core' && c.name === 'REPORTS');
  if (reports >= 0) {
    const c = out.carried[reports];
    if (c.value !== null && typeof c.value === 'object' && !Array.isArray(c.value) && has(c.value, 'retro') && c.value.retro !== null) {
      out.dropped.push({ module: c.module, name: 'REPORTS', key: 'retro', was: c.value.retro });
      c.value = { ...c.value, retro: null };
    }
    const t = templateOf.get(c.module);
    const now14 = t ? runtimeCache.get(t.template) : null;
    if (now14 && has(now14.values, 'REPORTS') && eq(c.value, jsonOf(now14.values.REPORTS))) {
      out.carried.splice(reports, 1);
      const item = { ...c, reason: 'equals the runtime default after DEC-28' };
      delete item.field;
      out.defaults.push(item);
    }
  }

  // F-13: a `mainline` value that is a list of two or more branches (command-guard MAINLINE, its protected
  // branches) cannot be the string field. The whole list stays the module binding, which the loader reads
  // before the alias field; its first branch is an ordinary mainline carry, dropped when it is the
  // runtime default and resolved against the other mainline carries below.
  const arrays = [];
  for (const c of [...out.carried]) {
    if (c.field !== 'mainline' || !Array.isArray(c.value) || c.value.length < 2 || !c.value.every((v) => typeof v === 'string')) continue;
    c.field = `bindings.${c.module}.${c.name}`;
    c.splitArray = true;
    arrays.push(c);
    if (c.value[0] === DEFAULT_MAINLINE) continue;
    const first = { ...c, value: c.value[0], field: 'mainline', fromArray: true };
    delete first.splitArray;
    out.carried.push(first);
  }

  // one alias field fed by several modules with different values: the most frequent value takes it
  const byField = new Map();
  for (const c of out.carried) {
    if (c.field.startsWith('bindings.') || c.field === 'gates') continue;
    if (!byField.has(c.field)) byField.set(c.field, []);
    byField.get(c.field).push(c);
  }
  for (const [field, items] of byField) {
    const values = [];
    for (const c of items) {
      const value = asField(field, c.value);
      let v = values.find((x) => eq(x.value, value));
      if (!v) values.push((v = { value, count: 0, firstModule: c.module }));
      v.count += 1;
      if (c.module < v.firstModule) v.firstModule = c.module;
    }
    if (values.length < 2) continue;
    values.sort((a, b) => b.count - a.count || byteOrder(a.firstModule, b.firstModule));
    const winner = values[0].value;
    for (const c of items) {
      if (eq(asField(field, c.value), winner)) continue;
      // a list's first branch that loses: the list is already the module binding, so it just goes
      if (c.fromArray) {
        out.carried.splice(out.carried.indexOf(c), 1);
        continue;
      }
      c.aliasSplit = { field, value: winner };
      c.field = `bindings.${c.module}.${c.name}`;
    }
  }
  if (arrays.length) {
    const taken = out.carried.find((c) => c.field === 'mainline');
    const value = taken ? asField('mainline', taken.value) : DEFAULT_MAINLINE;
    for (const c of arrays) c.aliasSplit = { field: 'mainline', value };
  }

  // unparsed (DEC-65, DEC-67): a binding v14 reads is bound by hand in `existing` or blocks; one it does not
  // read never blocks. A whole-file throw (no name) stays one blocker. B-2 (fx4a2 r2): `existing` binds it by
  // hand only when that binding takes effect (bindingTaken over v14's default, which the entry carries as `default`).
  const defaultOf = (u, field) => {
    if (!loaderReads(u.module, u.name, field)) return null; // a field bindingFrom never reads: unused
    const t = templateOf.get(u.module);
    const now14 = t ? runtimeCache.get(t.template) : null;
    if (now14 && has(now14.values, u.name)) return jsonOf(now14.values[u.name]);
    if (now14 && has(now14.functions, u.name)) return ''; // a function: any string takes effect
    return null;
  };
  for (const u of out.unparsed) {
    if (u.name === null || u.name === undefined) {
      u.key = u.module;
      u.resolved = null;
      out.blocked.push(`unparsed ${u.module} at ${atLine(u.path, u.line)}: ${u.error}`);
      continue;
    }
    const key = keyOf(u.module, u.name);
    u.key = key;
    const why = u.error;
    // DEC-73: a [B] reader's refusal names its rule right after the place
    const place = `${atLine(u.path, u.line)}${u.rule ? ` (refused by ${u.rule})` : ''}`;
    if (!u.read) {
      u.resolved = 'unread';
      out.unread.push({ module: u.module, name: u.name, path: u.path, line: u.line, why, source: u.source });
    } else if (u.field ? existing && getPath(existing, fieldParts(u.field)) !== undefined : existingFor(u.module, u.name) !== undefined) {
      const own = existing && typeof existing === 'object' && getPath(existing, ['bindings', u.module, u.name]) !== undefined;
      const field = u.field || (own ? `bindings.${u.module}.${u.name}` : fieldFor(u.module, u.name));
      const def = defaultOf(u, field);
      if (bindingTaken(existing, u.module, u.name, revive(def), field)) {
        u.resolved = 'existing';
        out.handBound.push({ module: u.module, name: u.name, field, default: def, path: u.path, line: u.line, why, source: u.source });
      } else {
        u.resolved = null;
        out.blocked.push(`bind ${key} by hand in .agents/harness.json: the install's code was ${regionText(u.source)} at ${place}; ${field} in .agents/harness.json does not take effect`);
      }
    } else if (u.module === 'harness-due-core' && u.name === 'PHASE_OF' && u.error === 'holds a function') {
      // v14 takes no function here: the project's rule is a local fix the page restates, never a blocker
      u.resolved = 'page';
      out.localLines.push({
        module: u.module, path: u.path, line: u.line, source: u.source,
        why: `PHASE_OF holds a function, which v14 does not take${u.rule ? ` (refused by ${u.rule})` : ''}: bind harness-due-core.PHASE_OF in .agents/harness.json as a RegExp {re, flags}, null, or {match: {re, flags}, phase: 'P-$1'}, or let v14's default stand`,
      });
    } else {
      u.resolved = null;
      out.blocked.push(`bind ${key} by hand in .agents/harness.json: the install's code was ${regionText(u.source)} at ${place}`);
    }
  }

  // harness.json: the carried fields, then `existing` wins field by field
  const json = { schema: 1, project, home: host, runtime: 'current' };
  for (const c of [...out.carried].sort((a, b) => byteOrder(a.field, b.field))) {
    // a split list and its first branch (F-13) each meet the existing file at their own field
    const ev = c.splitArray || c.fromArray ? (existing && typeof existing === 'object' ? getPath(existing, fieldParts(c.field)) : undefined) : existingFor(c.module, c.name);
    if (ev !== undefined) {
      if (!eq(asField(c.field, jsonOf(ev)), asField(c.field, c.value))) {
        c.kept = true;
        out.keptExisting.push({ module: c.module, name: c.name, field: c.field, value: c.value, existing: ev });
      }
      continue;
    }
    setPath(json, fieldParts(c.field), asField(c.field, c.value));
  }
  for (const m of out.models) {
    const eh = existing && typeof existing === 'object' ? getPath(existing, ['models', m.host]) : undefined;
    const ev = isObject(eh) ? getPath(eh, [m.key]) : eh;
    if (ev !== undefined) {
      if (!eq(jsonOf(ev), m.value)) {
        m.kept = true;
        out.keptExisting.push({ module: 'models', name: `${m.host}.${m.key}`, field: `models.${m.host}.${m.key}`, value: m.value, existing: ev });
      }
      continue;
    }
    setPath(json, ['models', m.host, m.key], m.value);
  }
  if (existing && typeof existing === 'object') {
    for (const [k, v] of Object.entries(existing)) {
      if (k === 'bindings' && v && typeof v === 'object' && !Array.isArray(v)) {
        for (const [mod, names] of Object.entries(v)) {
          if (!names || typeof names !== 'object' || Array.isArray(names)) { setPath(json, ['bindings', mod], names); continue; }
          for (const [n, val] of Object.entries(names)) setPath(json, ['bindings', mod, n], val);
        }
      } else if (k === 'models' && isObject(v)) {
        // per host and key, so a carried choice the existing file does not name stays
        for (const [h, val] of Object.entries(v)) {
          if (isObject(val) && isObject(getPath(json, ['models', h]))) for (const [kk, x] of Object.entries(val)) setPath(json, ['models', h, kk], x);
          else setPath(json, ['models', h], val);
        }
      } else if (KEYED.has(k) && v && typeof v === 'object' && !Array.isArray(v)) {
        for (const [kk, val] of Object.entries(v)) setPath(json, [k, kk], val);
      } else {
        json[k] = v;
      }
    }
  }
  const ordered = {};
  for (const k of ORDER) if (has(json, k)) ordered[k] = json[k];
  for (const k of Object.keys(json)) if (!has(ordered, k)) ordered[k] = json[k];
  if (has(ordered, 'bindings') && ordered.bindings && typeof ordered.bindings === 'object') {
    const b = {};
    for (const mod of Object.keys(ordered.bindings).sort(byteOrder)) {
      const names = ordered.bindings[mod];
      if (!names || typeof names !== 'object' || Array.isArray(names)) { b[mod] = names; continue; }
      b[mod] = {};
      for (const n of Object.keys(names).sort(byteOrder)) b[mod][n] = names[n];
    }
    ordered.bindings = b;
  }
  out.harnessJson = ordered;
  const handGates = Boolean(existing && typeof existing === 'object' && Array.isArray(existing.gates) && existing.gates.length);
  if (handGates && gateBlocks.size) out.blocked = out.blocked.filter((b) => !gateBlocks.has(b));
  // N (DEC-84): an install whose runner registered gates is never READY with none carried
  const registered = out.gatesRegistered.reduce((n, r) => n + r.count, 0);
  const named = out.blocked.some((b) => b.startsWith('bind gates by hand') || b.startsWith('bind run-gates.gates by hand'));
  if (registered > 0 && !named && !(Array.isArray(ordered.gates) && ordered.gates.length)) {
    out.blocked.push(`bind gates by hand in .agents/harness.json: ${out.gatesRegistered.map((r) => r.path).join(', ')} registered ${registered} gate${registered === 1 ? '' : 's'}, and migrate carried none`);
  }

  // DEC-78: over the line budget is a warning and a checklist item, never a blocker; nothing is trimmed to fit
  out.sizeWarnings = sizeWarnings(ordered);
  out.largest = out.sizeWarnings.length ? largestItems(ordered) : [];
  if (has(ordered, 'guard')) {
    const g = prettyLines(ordered.guard);
    if (g > MAX_GUARD_LINES) out.blocked.push(`harness.json guard is ${g} lines, over ${MAX_GUARD_LINES}`);
  }
  if (typeof validate === 'function') {
    for (const e of validate(ordered) || []) out.blocked.push(`harness.json: ${e}`);
  }
  return out;
}
