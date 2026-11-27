// bindings.mjs: a repository's [B] values from its committed .agents/harness.json (harness v14).
//
// A core reads each binding as `export const X = b('<module>', 'X', <default>)`, where <module> is
// its file's basename without the extension and <default> is the template's value. A repository
// overrides only what differs. With no file every binding keeps its default, so a copy of this
// directory works anywhere: a test's temp dir, a landing check's archive, the host runtime.
//
// Which file (first match):
//   HARNESS_BINDINGS=off          none: every default
//   HARNESS_BINDINGS=<path>       that file (tests; a check that extracted a copy)
//   HARNESS_BINDINGS_REF=<ref>    the file in the commit <ref> names, read in the repository at cwd with
//                                 replace objects and grafts off: a landing check reads the base's bindings,
//                                 never the branch's. No file there: every default. A ref naming no commit,
//                                 or a file git cannot read: unreadable, every default plus one errors line
//   otherwise                     <top>/.agents/harness.json, <top> the nearest directory up from cwd
//                                 that holds one, never past the first directory holding a .git
// It prints nothing. Loading never throws: a file that does not parse, or a value of the wrong kind,
// leaves the default in place and adds a line to bindingErrors(): a gate or landing check that
// reads bindings refuses while that list is not empty, and `harness bindings --check` prints it.
// A guard list (GUARD_LISTS) never throws either: an entry that does not revive stays as written,
// for usableEntries to drop, and a guard list bound as no list is never revived: its default stands.
// Nor does a {"re", "flags"} that does not compile: one errors line, the default stands (C3). A plain
// string pattern that an alias kind makes a RegExp still throws where it is read (fail closed, DEC-45).
// Every regex the loader builds has g and y dropped (DEC-51), so no test() carries lastIndex to the next.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

export const FILE = '.agents/harness.json';
export const SCHEMA = 1;
export const MAX_LINES = 150; // the whole file, pretty-printed: over it is a warning to trim (DEC-78)
export const MAX_HARD_LINES = 1000; // the whole file: over it is a problem
export const MAX_GUARD_LINES = 50; // its `guard` part: over it is a problem

// One project fact that more than one module reads lives in one top-level field. A key is NAME or
// module:NAME (the module form wins); `bindings[module][NAME]` is more specific than either.
// kind: 'branch' (an array default takes [value]), 'protect' (as branch, but a value from the field
// is [...its names, ...the default] with no repeats, DEC-61: the command guard's protected list keeps
// main and master; bindings[module][NAME] still decides alone), 'regex' (a string becomes a RegExp when
// the default is one), 'regexList' (each string becomes a RegExp), 'any' (no kind check).
export const ALIASES = {
  MAIN: { field: 'mainline', kind: 'branch' },
  MAINLINE: { field: 'mainline', kind: 'branch' },
  'command-guard:MAINLINE': { field: 'mainline', kind: 'protect' },
  REGISTRY: { field: 'registry' },
  ID_PATTERN: { field: 'idPattern' },
  STATE_DIR: { field: 'dirs.state' },
  STEPS_DIR: { field: 'dirs.steps' },
  PLANS_DIR: { field: 'dirs.plans' },
  'run-sources:LEDGER_DIR': { field: 'dirs.codexLedger' },
  'codex-run:LEDGER_DIR': { field: 'dirs.codexLedger' },
  'codex-run-core:LEDGER_DIR': { field: 'dirs.codexLedger' },
  'claude-run:LEDGER_DIR': { field: 'dirs.claudeLedger' },
  'claude-run-core:LEDGER_DIR': { field: 'dirs.claudeLedger' },
  'run-sources:CLAUDE_LEDGER_DIR': { field: 'dirs.claudeLedger' },
  LOG: { field: 'log.file' },
  FOLLOW_UPS: { field: 'log.followUps', kind: 'any' },
  NOTES: { field: 'log.notes' },
  CRITICAL: { field: 'paths.critical', kind: 'regexList' },
  RECORDS: { field: 'paths.records', kind: 'regex' },
  PRODUCT_PATHS: { field: 'paths.product', kind: 'regex' },
  SCOPED_PATHS: { field: 'paths.scoped', kind: 'regex' },
  'run-gates:BUDGET_FULL_MIN': { field: 'budgets.fullMin' },
  'run-gates:BUDGET_SCOPED_MIN': { field: 'budgets.scopedMin' },
};

const TOP_KEYS = new Set([
  'schema', 'project', 'home', 'runtime', 'mainline', 'registry', 'idPattern', 'gates', 'precommit',
  'budgets', 'paths', 'dirs', 'log', 'guard', 'models', 'bindings',
]);
const GATE_MODES = new Set(['always', 'full', 'paths']);
const GATE_NAME = /^[a-z][a-z0-9_-]*$/; // DEC-82: v13 shell gates use _ too

const cache = new Map();
let errors = [];

/** Drop the cache and the errors (tests that change cwd or the environment between loads). */
export function resetBindings() {
  cache.clear();
  errors = [];
}

/** Lines that explain why a binding kept its default; empty when every value was taken. */
export function bindingErrors() {
  return [...errors];
}

/** The nearest directory up from cwd holding .agents/harness.json, stopping at the first .git. */
export function findTop(cwd = process.cwd()) {
  let dir = resolve(cwd);
  for (;;) {
    if (existsSync(join(dir, FILE))) return dir;
    if (existsSync(join(dir, '.git'))) return null;
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}

/** One ref-mode git call with replace objects and grafts off: { ok, out, line }; never throws. */
function refGit(cwd, args) {
  const env = { ...process.env, GIT_NO_REPLACE_OBJECTS: '1', GIT_GRAFT_FILE: '/dev/null' };
  const r = spawnSync('git', ['-c', 'advice.graftFileDeprecated=false', ...args], { cwd, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  const line = String(r.stderr || '').split('\n').find(l => l.trim() !== '' && !l.startsWith('hint:'));
  return { ok: !r.error && r.status === 0, out: r.stdout || '', line: line || (r.error ? r.error.message : `exit ${r.status}`) };
}

/** FILE in the commit `ref` names: { text } (null when the commit has none) or { why } it cannot be read. */
function readAtRef(cwd, ref) {
  const named = ref.startsWith('-') ? null : refGit(cwd, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`]);
  if (!named || !named.ok || !named.out.trim()) return { why: `${ref} does not name a commit` };
  const sha = named.out.trim();
  const ls = refGit(cwd, ['ls-tree', '-z', '--full-tree', sha, '--', FILE]);
  if (!ls.ok) return { why: `git ls-tree ${sha}: ${ls.line}` };
  if (ls.out === '') return { text: null };
  const [mode, type, blob] = ls.out.split('\t')[0].split(' ');
  if (type !== 'blob' || mode === '120000') return { why: `${FILE} in ${sha} is not a file` };
  const cat = refGit(cwd, ['cat-file', 'blob', blob]);
  return cat.ok ? { text: cat.out } : { why: `git cat-file ${blob}: ${cat.line}` };
}

/**
 * The bindings as { top, data, source, errors, unreadable }; data is null when there is no file.
 * unreadable is true only in ref mode, when the ref names no commit or git cannot read the file there.
 * Cached by (file, ref, cwd); never throws.
 */
export function loadBindings({ cwd = process.cwd(), ref = process.env.HARNESS_BINDINGS_REF || '', file = process.env.HARNESS_BINDINGS || '' } = {}) {
  const key = `${file}\0${ref}\0${cwd}`;
  if (cache.has(key)) return cache.get(key);
  const out = { top: null, data: null, source: 'none', errors: [], unreadable: false };
  try {
    let text = null;
    if (file === 'off') {
      out.source = 'off';
    } else if (file) {
      out.source = resolve(cwd, file);
      text = readFileSync(out.source, 'utf8');
    } else if (ref) {
      out.source = `${ref}:${FILE}`;
      const got = readAtRef(cwd, ref); // DEC-46: a commit with no file is every default; any other failure is unreadable
      if (got.why !== undefined) {
        out.unreadable = true;
        out.errors.push(`${out.source}: unreadable: ${got.why}; every default stands`);
      } else text = got.text;
      const top = refGit(cwd, ['rev-parse', '--show-toplevel']);
      out.top = top.ok ? top.out.trim() : null;
    } else {
      out.top = findTop(cwd);
      if (out.top) {
        out.source = join(out.top, FILE);
        text = readFileSync(out.source, 'utf8');
      }
    }
    if (text !== null) {
      const data = JSON.parse(text);
      const problems = validateBindings(data, text);
      if (problems.length) out.errors.push(...problems.map(p => `${out.source}: ${p}`));
      if (data && typeof data === 'object' && !Array.isArray(data)) out.data = data;
    }
  } catch (e) {
    out.errors.push(`${out.source}: ${e && e.message ? e.message.split('\n')[0] : String(e)}; every default stands`);
    out.data = null;
  }
  errors.push(...out.errors);
  cache.set(key, out);
  return out;
}

const stateless = (flags) => String(flags ?? '').replace(/[gy]/g, '');

/** A JSON value with every {"re": "...", "flags": "..."} turned into a RegExp, at any depth. */
export function revive(value) {
  if (Array.isArray(value)) return value.map(revive);
  if (value && typeof value === 'object') {
    const keys = Object.keys(value);
    if (typeof value.re === 'string' && keys.every(k => k === 're' || k === 'flags')) {
      return new RegExp(value.re, stateless(typeof value.flags === 'string' ? value.flags : ''));
    }
    return Object.fromEntries(keys.map(k => [k, revive(value[k])]));
  }
  return value;
}

// The guard lists whose every entry must be usable (DEC-44): the guard drops a bad entry and its hook
// logs it as guard-error; harness bindings --check and harness migrate --check FAIL on it.
export const GUARD_LISTS = { 'edit-guard': { PROTECTED: 'pattern' }, 'command-guard': { EXTRA_RULES: 'rule' } };

// DEC-80: a binding whose value may be of another kind than its default. harness-due-core's PHASE_OF is a
// RegExp by default; it may be bound to null (no phases) or {match: {re, flags}, phase: 'P-$1'}.
const ANY_VALUE = new Set(['harness-due-core:PHASE_OF']);
const isRegexJson = (v) => isPlain(v) && typeof v.re === 'string' && Object.keys(v).every((k) => k === 're' || k === 'flags');
const phaseShapeOk = (v) => v === null || isRegexJson(v)
  || (isPlain(v) && Object.keys(v).every((k) => k === 'match' || k === 'phase') && isRegexJson(v.match) && typeof v.phase === 'string' && v.phase !== '');

const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
/** The entry kind of module:NAME when it is a guard list, else null. */
const guardKind = (module, name) => (hasOwn(GUARD_LISTS, module) && hasOwn(GUARD_LISTS[module], name) ? GUARD_LISTS[module][name] : null);
const isPlain = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v) && !(v instanceof RegExp);
const firstLine = (e) => String(e && e.message !== undefined ? e.message : e).split('\n')[0];
const RULE_KEYS = new Set(['name', 're', 'reason', 'flags', 'owner', 'cite']);

function compiles(re, flags) {
  try {
    new RegExp(re, flags);
    return null;
  } catch (e) {
    return `does not compile: ${firstLine(e)}`;
  }
}

function patternProblem(entry) {
  if (entry instanceof RegExp) return null;
  const keys = isPlain(entry) ? Object.keys(entry) : [];
  if (!isPlain(entry) || typeof entry.re !== 'string' || !keys.every(k => k === 're' || k === 'flags')
    || (entry.flags !== undefined && typeof entry.flags !== 'string')) {
    return 'not a pattern: want {"re": "<regex>", "flags": "<letters>"}';
  }
  return compiles(entry.re, entry.flags === undefined ? '' : entry.flags);
}

const nonEmpty = (v) => typeof v === 'string' && v !== '';

function ruleProblem(entry) {
  if (!isPlain(entry)) return 'not an object';
  if (!nonEmpty(entry.name)) return 'no name';
  if (!(entry.re instanceof RegExp) && !nonEmpty(entry.re)) return 'no re';
  if (!nonEmpty(entry.reason)) return 'no reason';
  if (entry.flags !== undefined && !(typeof entry.flags === 'string' && /^[dgimsuy]*$/.test(entry.flags))) return 'flags must be letters of dgimsuy';
  if (entry.owner !== undefined && typeof entry.owner !== 'boolean') return 'owner must be true or false';
  if (entry.cite !== undefined && typeof entry.cite !== 'string') return 'cite is not a string';
  const extra = Object.keys(entry).find(k => !RULE_KEYS.has(k));
  if (extra !== undefined) return `unknown key ${extra}`;
  return compiles(entry.re, entry.flags);
}

/** Why one guard list entry of `kind` ('pattern' or 'rule') is unusable, or null; never throws. */
export function entryProblem(kind, entry) {
  if (kind === 'pattern') return patternProblem(entry);
  if (kind === 'rule') return ruleProblem(entry);
  return `not a guard list kind: ${String(kind)}`;
}

/** A guard list's entries split: { kept, dropped: [{ module, name, index, why }] }; never throws. */
export function usableEntries(module, name, list) {
  const out = { kept: [], dropped: [] };
  if (!Array.isArray(list)) return out; // b() kept the default and recorded the kind line
  const kind = guardKind(module, name);
  list.forEach((e, index) => {
    const why = entryProblem(kind, e);
    if (why !== null) {
      out.dropped.push({ module, name, index, why });
    } else if (kind === 'pattern') {
      out.kept.push(e instanceof RegExp ? new RegExp(e.source, stateless(e.flags)) : new RegExp(e.re, stateless(e.flags)));
    } else {
      const flags = e.flags !== undefined ? e.flags : e.re instanceof RegExp ? e.re.flags : '';
      out.kept.push({ name: e.name, re: new RegExp(e.re instanceof RegExp ? e.re.source : e.re, stateless(flags)), reason: e.reason, owner: e.owner === true });
    }
  });
  return out;
}

/** revive() for one guard list entry: one that throws stays as written. */
function reviveEntry(entry) {
  try {
    return revive(entry);
  } catch {
    return entry;
  }
}

const kindOf = (v) => (v === null ? 'null' : v instanceof RegExp ? 'regex' : Array.isArray(v) ? 'array' : typeof v);

function getPath(data, field) {
  let v = data;
  for (const part of field.split('.')) {
    if (!v || typeof v !== 'object' || !Object.prototype.hasOwnProperty.call(v, part)) return undefined;
    v = v[part];
  }
  return v;
}

function shape(kind, value, fallback) {
  if ((kind === 'branch' || kind === 'protect') && Array.isArray(fallback) && typeof value === 'string') return [value];
  if (kind === 'regex' && fallback instanceof RegExp && typeof value === 'string') return new RegExp(value);
  if (kind === 'regexList' && Array.isArray(value)) return value.map(v => (typeof v === 'string' ? new RegExp(v) : v));
  return value;
}

/** The bound value of module:NAME, or the fallback when the repository binds none (or a wrong kind). */
export function b(module, name, fallback) {
  return bindingFrom(loadBindings().data, module, name, fallback);
}

/** b() over a given bindings object, e.g. loadBindings({ cwd, ref: base }).data: the landing check reads the base commit's. */
export function bindingFrom(data, module, name, fallback) {
  if (!data) return fallback;
  const own = data.bindings && data.bindings[module];
  const alias = ALIASES[`${module}:${name}`] || ALIASES[name];
  let value;
  let where;
  let raw;
  const isOwn = Boolean(own) && Object.prototype.hasOwnProperty.call(own, name);
  if (isOwn) [raw, where] = [own[name], `bindings.${module}.${name}`];
  else if (alias && getPath(data, alias.field) !== undefined) [raw, where] = [getPath(data, alias.field), alias.field];
  else return fallback;
  const tag = `${where} (${module}:${name})`;
  if (isOwn && guardKind(module, name)) {
    // C3: a guard list that is no list is never revived; DEC-44: one revives entry by entry, and an entry
    // that does not compile stays for usableEntries to drop
    if (!Array.isArray(raw)) {
      errors.push(`${tag}: expected array, got ${kindOf(raw)}; the default stands`);
      return fallback;
    }
    value = raw.map(reviveEntry);
  } else {
    let revived;
    try {
      revived = revive(raw);
    } catch (e) {
      errors.push(`${tag}: does not compile: ${firstLine(e)}; the default stands`);
      return fallback;
    }
    // the alias's kind shapes the value whichever place gave it, so bindings[module][NAME] reads as the field does
    value = shape(alias && alias.kind, revived, fallback);
    // DEC-61: from the field, a protect list is the field's names, then the default, with no repeats
    if (!isOwn && alias.kind === 'protect' && Array.isArray(fallback) && Array.isArray(value)) {
      value = [...new Set([...value.filter((v) => typeof v === 'string'), ...fallback])];
    }
  }
  if ((alias && alias.kind === 'any') || ANY_VALUE.has(`${module}:${name}`)) return value;
  if (fallback === null || fallback === undefined || kindOf(value) === kindOf(fallback)) return value;
  errors.push(`${where} (${module}:${name}): expected ${kindOf(fallback)}, got ${kindOf(value)}; the default stands`);
  return fallback;
}

const shellQuote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
function shellText(v) {
  if (v === null || v === undefined) return '';
  if (v instanceof RegExp) return v.source;
  if (Array.isArray(v)) return v.map(shellText).join(' ');
  return String(v);
}

/**
 * Shell lines for `eval` in a shell template: NAME='value' for each name the script asks for that
 * the repository binds (its own bindings[module], then the aliases), then for run-gates one
 * `gate` or `gate_counted` line per bound gate and HARNESS_GATES_BOUND=1. A bindings[module]
 * name the script did not ask for prints as a comment line, so a typo shows.
 */
export function toShell(module, names = []) {
  const { data } = loadBindings();
  const lines = [];
  if (!data) return '';
  const own = (data.bindings && data.bindings[module]) || {};
  const asked = new Set(names);
  for (const name of names) {
    if (!/^[A-Z][A-Z0-9_]*$/.test(name)) continue;
    let v;
    if (Object.prototype.hasOwnProperty.call(own, name)) v = revive(own[name]);
    else {
      const alias = ALIASES[`${module}:${name}`] || ALIASES[name];
      if (alias) v = revive(getPath(data, alias.field));
      if (alias && (alias.kind === 'branch' || alias.kind === 'protect') && Array.isArray(v)) v = v[0];
    }
    if (v !== undefined) lines.push(`${name}=${shellQuote(shellText(v))}`);
  }
  for (const name of Object.keys(own)) if (!asked.has(name)) lines.push(`# not a ${module} binding: ${name.replace(/[^A-Za-z0-9_]/g, '?')}`);
  if (module === 'run-gates' && Array.isArray(data.gates) && data.gates.length) {
    for (const g of data.gates) {
      if (!g || typeof g !== 'object') continue;
      lines.push(g.counted
        ? `gate_counted ${shellQuote(g.name)} ${shellQuote(g.mode)} ${shellQuote(shellText(revive(g.counted)))} ${shellQuote(g.cmd)}`
        : `gate ${shellQuote(g.name)} ${shellQuote(g.mode)} ${shellQuote(g.cmd)}`);
    }
    lines.push('HARNESS_GATES_BOUND=1');
  }
  return lines.length ? `${lines.join('\n')}\n` : '';
}

function regexOk(v) {
  try {
    revive(v) instanceof RegExp || new RegExp(String(v));
    return true;
  } catch {
    return false;
  }
}

/** The problems with a parsed bindings object (and its text, for the size budget); [] when none. */
export function validateBindings(obj, text = null) {
  const p = [];
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return ['not a JSON object'];
  if (obj.schema !== SCHEMA) p.push(`schema must be ${SCHEMA}`);
  for (const k of Object.keys(obj)) if (!TOP_KEYS.has(k)) p.push(`unknown key ${k}`);
  for (const k of ['project', 'home', 'runtime', 'mainline', 'registry']) {
    if (obj[k] !== undefined && (typeof obj[k] !== 'string' || !obj[k])) p.push(`${k} must be a non-empty string`);
  }
  // DEC-79: '' is change mode's "no id matching", as the commit guard's ID_PATTERN=''
  if (obj.idPattern !== undefined && typeof obj.idPattern !== 'string') p.push('idPattern must be a string');
  if (obj.idPattern !== undefined && !regexOk(obj.idPattern)) p.push('idPattern does not compile');
  if (obj.gates !== undefined) {
    if (!Array.isArray(obj.gates)) p.push('gates must be an array');
    else {
      const seen = new Set();
      obj.gates.forEach((g, i) => {
        if (!g || typeof g !== 'object') return p.push(`gates[${i}] must be an object`);
        if (typeof g.name !== 'string' || !GATE_NAME.test(g.name)) p.push(`gates[${i}].name must match [a-z][a-z0-9_-]*`);
        else if (seen.has(g.name)) p.push(`gates[${i}].name ${g.name} is listed twice`);
        else seen.add(g.name);
        if (!GATE_MODES.has(g.mode)) p.push(`gates[${i}].mode must be always, full or paths`);
        if (typeof g.cmd !== 'string' || !g.cmd.trim()) p.push(`gates[${i}].cmd must be a non-empty string`);
        if (g.counted !== undefined && !regexOk(g.counted)) p.push(`gates[${i}].counted does not compile`);
        for (const k of Object.keys(g)) if (!['name', 'mode', 'cmd', 'counted'].includes(k)) p.push(`gates[${i}]: unknown key ${k}`);
      });
    }
  }
  if (obj.precommit !== undefined) {
    const pc = obj.precommit;
    if (!pc || typeof pc !== 'object' || typeof pc.cmd !== 'string') p.push('precommit must be {cmd, timeoutSec}');
    else if (pc.timeoutSec !== undefined && !(Number.isInteger(pc.timeoutSec) && pc.timeoutSec > 0 && pc.timeoutSec <= 600)) p.push('precommit.timeoutSec must be 1..600');
  }
  if (obj.budgets !== undefined) {
    if (!obj.budgets || typeof obj.budgets !== 'object') p.push('budgets must be an object');
    else for (const [k, v] of Object.entries(obj.budgets)) if (typeof v !== 'number' || v <= 0) p.push(`budgets.${k} must be a positive number`);
  }
  for (const k of ['paths', 'dirs', 'log', 'guard', 'models', 'bindings']) {
    if (obj[k] !== undefined && (!obj[k] || typeof obj[k] !== 'object' || Array.isArray(obj[k]))) p.push(`${k} must be an object`);
  }
  if (obj.paths && typeof obj.paths === 'object') {
    if (obj.paths.critical !== undefined && !Array.isArray(obj.paths.critical)) p.push('paths.critical must be an array');
    for (const re of [].concat(obj.paths.critical || [], ['records', 'product', 'scoped'].map(k => obj.paths[k]).filter(v => v !== undefined && v !== ''))) {
      if (!regexOk(re)) p.push(`paths: ${JSON.stringify(re).slice(0, 60)} does not compile`);
    }
  }
  if (obj.bindings && typeof obj.bindings === 'object') {
    for (const [m, names] of Object.entries(obj.bindings)) {
      if (!/^[a-z][a-z0-9.-]*$/.test(m)) p.push(`bindings: module ${m} must be a file basename`);
      if (!names || typeof names !== 'object' || Array.isArray(names)) p.push(`bindings.${m} must be an object`);
      else for (const n of Object.keys(names)) {
        if (!/^[A-Z][A-Z0-9_]*$/.test(n)) p.push(`bindings.${m}.${n}: a binding name is UPPER_SNAKE`);
        else if (!guardKind(m, n)) {
          // C3: a {re, flags} that does not compile (a guard list's entries are checked one by one below)
          try {
            revive(names[n]);
          } catch (e) {
            p.push(`bindings.${m}.${n}: does not compile: ${firstLine(e)}`);
          }
        }
      }
    }
    const due = obj.bindings['harness-due-core'];
    if (isPlain(due) && hasOwn(due, 'PHASE_OF') && !phaseShapeOk(due.PHASE_OF)) {
      p.push('bindings.harness-due-core.PHASE_OF: a RegExp {re, flags}, null, or {match: {re, flags}, phase}');
    }
    // A6: the commit guard takes only these two scopes and refuses every commit on any other
    const hg = obj.bindings['harness-guard'];
    if (isPlain(hg) && hasOwn(hg, 'SCOPE') && hg.SCOPE !== 'repo' && hg.SCOPE !== 'checkout') {
      p.push(`bindings.harness-guard.SCOPE: ${JSON.stringify(hg.SCOPE)} is not repo or checkout`);
    }
    // DEC-44: each guard list entry as written (never revived here: revive throws on the very entries this reports)
    for (const [m, names] of Object.entries(GUARD_LISTS)) {
      const bound = obj.bindings[m];
      if (!isPlain(bound)) continue;
      for (const [n, kind] of Object.entries(names)) {
        if (!hasOwn(bound, n)) continue;
        if (!Array.isArray(bound[n])) {
          p.push(`bindings.${m}.${n} must be a list`);
          continue;
        }
        bound[n].forEach((e, i) => {
          const why = entryProblem(kind, e);
          if (why !== null) p.push(`bindings.${m}.${n}[${i}]: ${why}; the guard drops it`);
        });
      }
    }
  }
  const lines = lineCount(obj, text);
  if (lines > MAX_HARD_LINES) p.push(`${lines} lines, over the ${MAX_HARD_LINES}-line cap`);
  if (obj.guard && typeof obj.guard === 'object') {
    const g = JSON.stringify(obj.guard, null, 2).split('\n').length;
    if (g > MAX_GUARD_LINES) p.push(`guard is ${g} lines, over the ${MAX_GUARD_LINES}-line budget`);
  }
  return p;
}

/** The lines of a bindings file: its text as written, else the object pretty-printed. */
function lineCount(obj, text) {
  return (text && text.trim() ? text.trimEnd() : JSON.stringify(obj, null, 2)).split('\n').length;
}

/** DEC-78: the size warnings for a bindings object (and its text); [] when it is within MAX_LINES. Never a problem. */
export function sizeWarnings(obj, text = null) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return [];
  const lines = lineCount(obj, text);
  return lines > MAX_LINES
    ? [`${lines} lines, over the ${MAX_LINES}-line budget: drop values that restate a default or that the project no longer uses`]
    : [];
}
