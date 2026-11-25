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
//   HARNESS_BINDINGS_REF=<ref>    `git show <ref>:.agents/harness.json` in the repository at cwd, so a
//                                 landing check reads the base commit's bindings, never the branch's
//   otherwise                     <top>/.agents/harness.json, <top> the nearest directory up from cwd
//                                 that holds one, never past the first directory holding a .git
// It never throws and prints nothing. A file that does not parse, or a value of the wrong kind,
// leaves the default in place and adds a line to bindingErrors(): a gate or landing check that
// reads bindings refuses while that list is not empty, and `harness bindings --check` prints it.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

export const FILE = '.agents/harness.json';
export const SCHEMA = 1;
export const MAX_LINES = 150; // the whole file, pretty-printed
export const MAX_GUARD_LINES = 50; // its `guard` part

// One project fact that more than one module reads lives in one top-level field. A key is NAME or
// module:NAME (the module form wins); `bindings[module][NAME]` is more specific than either.
// kind: 'branch' (an array default takes [value]), 'regex' (a string becomes a RegExp when the
// default is one), 'regexList' (each string becomes a RegExp), 'any' (no kind check).
export const ALIASES = {
  MAIN: { field: 'mainline', kind: 'branch' },
  MAINLINE: { field: 'mainline', kind: 'branch' },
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

/**
 * The bindings as { top, data, source, errors }; data is null when there is no file.
 * Cached by (file, ref, cwd); never throws.
 */
export function loadBindings({ cwd = process.cwd(), ref = process.env.HARNESS_BINDINGS_REF || '', file = process.env.HARNESS_BINDINGS || '' } = {}) {
  const key = `${file}\0${ref}\0${cwd}`;
  if (cache.has(key)) return cache.get(key);
  const out = { top: null, data: null, source: 'none', errors: [] };
  try {
    let text = null;
    if (file === 'off') {
      out.source = 'off';
    } else if (file) {
      out.source = resolve(cwd, file);
      text = readFileSync(out.source, 'utf8');
    } else if (ref) {
      out.source = `${ref}:${FILE}`;
      try {
        text = execFileSync('git', ['show', `${ref}:${FILE}`], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      } catch {
        text = null; // the base has no bindings file: every default
      }
      try {
        out.top = execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      } catch {
        out.top = null;
      }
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

/** A JSON value with every {"re": "...", "flags": "..."} turned into a RegExp, at any depth. */
export function revive(value) {
  if (Array.isArray(value)) return value.map(revive);
  if (value && typeof value === 'object') {
    const keys = Object.keys(value);
    if (typeof value.re === 'string' && keys.every(k => k === 're' || k === 'flags')) {
      return new RegExp(value.re, typeof value.flags === 'string' ? value.flags : '');
    }
    return Object.fromEntries(keys.map(k => [k, revive(value[k])]));
  }
  return value;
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
  if (kind === 'branch' && Array.isArray(fallback) && typeof value === 'string') return [value];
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
  // the alias's kind shapes the value whichever place gave it, so bindings[module][NAME] reads as the field does
  if (own && Object.prototype.hasOwnProperty.call(own, name)) {
    value = shape(alias && alias.kind, revive(own[name]), fallback);
    where = `bindings.${module}.${name}`;
  } else if (alias && getPath(data, alias.field) !== undefined) {
    value = shape(alias.kind, revive(getPath(data, alias.field)), fallback);
    where = alias.field;
  } else {
    return fallback;
  }
  if (alias && alias.kind === 'any') return value;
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
      if (alias && alias.kind === 'branch' && Array.isArray(v)) v = v[0];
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
  for (const k of ['project', 'home', 'runtime', 'mainline', 'registry', 'idPattern']) {
    if (obj[k] !== undefined && (typeof obj[k] !== 'string' || !obj[k])) p.push(`${k} must be a non-empty string`);
  }
  if (obj.idPattern !== undefined && !regexOk(obj.idPattern)) p.push('idPattern does not compile');
  if (obj.gates !== undefined) {
    if (!Array.isArray(obj.gates)) p.push('gates must be an array');
    else {
      const seen = new Set();
      obj.gates.forEach((g, i) => {
        if (!g || typeof g !== 'object') return p.push(`gates[${i}] must be an object`);
        if (typeof g.name !== 'string' || !/^[a-z][a-z0-9-]*$/.test(g.name)) p.push(`gates[${i}].name must match [a-z][a-z0-9-]*`);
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
      else for (const n of Object.keys(names)) if (!/^[A-Z][A-Z0-9_]*$/.test(n)) p.push(`bindings.${m}.${n}: a binding name is UPPER_SNAKE`);
    }
  }
  const pretty = JSON.stringify(obj, null, 2);
  const lines = (text && text.trim() ? text.trimEnd() : pretty).split('\n').length;
  if (lines > MAX_LINES) p.push(`${lines} lines, over the ${MAX_LINES}-line budget`);
  if (obj.guard && typeof obj.guard === 'object') {
    const g = JSON.stringify(obj.guard, null, 2).split('\n').length;
    if (g > MAX_GUARD_LINES) p.push(`guard is ${g} lines, over the ${MAX_GUARD_LINES}-line budget`);
  }
  return p;
}
