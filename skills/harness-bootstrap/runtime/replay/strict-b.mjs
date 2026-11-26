// harness replay and migrate: the strict [B] reader, whether a file's [B] regions hold only const declarations of plain data (harness v14, slice S3, C6, DEC-52, DEC-54, DEC-55, DEC-56, DEC-57). [M] mechanism (ships as-is).
/**
 *   strictB(text, regions) -> [{ name, line, ok, why[, value] }]
 *
 * `text` is one JS file's text; `regions` is extract.mjs findRegions(text, 'js') for it (0-based inclusive
 * line ranges), passed in by the caller, so this module imports node: built-ins only and never
 * extract.mjs. The result, in source order: one entry per `const` declaration in a region (`name` its
 * binding, `line` the 1-based line of its `const`), and one entry with `name: null` for each thing in a
 * region that is not a declaration or a comment, and for each step-0 character, at its line. `ok` is
 * whether the entry passes, `why` a short reason when it does not (null when it does). An ok entry also
 * has `value`: the plain value from this module's single evaluation of the initializer (the value
 * itself, not its carried text); a refused or null-name entry has no `value` key. Migrate takes [B]
 * values only from here. Each value is an object of one of this module's vm contexts (cross-realm):
 * a reader tests it with util.types.isRegExp and Array.isArray, never instanceof or a comparison with
 * its own realm's prototypes. A file's [B]
 * holds only values when every entry is ok (replay's verdict, closure.mjs maskedClosure); migrate names
 * each refused binding. Never throws on content. Masking hides a region whole, so this reads each region
 * itself and trusts no other reader.
 *
 * The scan, over each region's lines joined by '\n' (CRLF as LF), from a clean lexical state:
 *   0. A lone CR, U+2028, U+2029, `<!--` or `-->` anywhere in the region is a null entry at its line
 *      (`lone CR`, `line separator`, `paragraph separator`, `HTML-like comment`): JS ends a `//` comment
 *      at the three terminators, and vm.Script compiles sloppy script, where `<!--` and a line-leading
 *      `-->` are comments, while the core is an ES module that reads them as operators.
 *   1. Whitespace and comments are skipped: `//` to the end of the line, `/* ... *\/`. An unterminated
 *      `/*` is a null entry (`unterminated comment`) and ends the region's scan. This happens only at a
 *      statement boundary, where `//` and `/*` are always comments.
 *   2. At the end of the region's text the region ends.
 *   3. Else the text must match, sticky, `(?:export\s+)?const\s+(<NAME>)\s*=` (NAME `[A-Za-z_$][\w$]*`).
 *      Anything else (a statement, an assignment, `let`, `var`, a function, a class, a lone `;`, a
 *      string) is a null entry (`statement after the declaration` when it starts on the line a
 *      declaration ended on, else `not a const declaration`); the scan goes on after the shortest text
 *      from there, ending right before a '\n' or after a `;` or at the end, that compiles as a script
 *      (a leading `export ` or `export default ` dropped), and ends the region's scan when none does.
 *   4. The initializer E is the shortest text after `=` that ends right before a `;`, a '\n' or the end
 *      of the text, is not blank, compiles with new vm.Script both as `(E\n)` and as `0 ? E\n : 0` (the
 *      second makes E one expression: a top-level comma, which in a const declaration starts a second
 *      declarator, is never part of E), and, when it ends at a '\n' or the end, is not followed (next
 *      significant character, comments skipped) by a continuation character (`. ? : + - * / | & , ( [`,
 *      extract.mjs CONTINUES). The scan goes on after the `;` (consumed), or at the '\n'. No such E
 *      is a refused entry (`no complete initializer`) and the scan goes on as for a statement (3).
 *      An E that no longer compiles as `(E\n)` once each word `import` in it is replaced by
 *      `import` (the six characters backslash, u, 0, 0, 6, f in place of the `o`) is refused
 *      (`dynamic import`: the sandbox cannot see what the real module would load) and not evaluated. A
 *      keyword cannot hold an escape, so an import() call or import.meta stops compiling, while the
 *      word in a string, a template's text, a regex, a comment or a property name still compiles. The
 *      sandbox allows no code from strings (below), so no import() is built at run time.
 * Any split that differs from the JS parser's only makes the scan see text it cannot read as a
 * declaration, so it refuses; it never accepts code as a value.
 *
 * The evaluation. Each region gets a fresh vm context: microtaskMode 'afterEvaluate' (a promise job runs
 * inside the evaluation, its timeout and the after-snapshot), codeGeneration { strings: false, wasm:
 * false } (no eval, no Function from a string), FinalizationRegistry, WeakRef, WebAssembly, Atomics,
 * SharedArrayBuffer and ShadowRealm deleted from its global (their jobs would run after the snapshot;
 * naming one is a ReferenceError), one recorder function in place of every code-from-string entry point
 * (the globals Function and eval, and the `constructor` of Function.prototype and of the generator
 * function, async function and async generator function prototypes; it counts the call, then throws an
 * EvalError, and only the host and its own closure hold the count): a declaration whose evaluation
 * calls it is refused (`code from a string`), whether or not the initializer catches the error, since
 * the real module would run that string as code. As globals the values of the earlier ok declarations by name (every earlier
 * region's too), `process` ({ env: {} }) and `b` ((m, n, d) => d), migrate's evaluate shape, both made
 * inside the context (process and b win over a declaration of that name). Each declaration's E is
 * evaluated as `(E\n)`, in order, 100 ms each; one that throws or times out is refused (`throws or
 * times out`). A declaration whose E names (as a word) a refused declaration is refused (`uses <NAME>,
 * which is refused`) and not evaluated. Each declaration's checks stand alone: a refused one is not a
 * global of the later ones, and the reading goes on.
 * The snapshot. Before each evaluation, every object reachable from the context's globalThis and from
 * its hidden intrinsics (the prototypes of an array, Map, Set, string and RegExp-string iterator, of a
 * generator function, a generator, an async function, an async generator function and an async
 * generator, %TypedArray%, and where the context has them an iterator helper and an Iterator.from
 * wrapper), through own properties (Reflect.ownKeys, symbols too; a data value, a getter and a setter
 * each followed) and [[Prototype]], is recorded: its prototype, its own keys in order and each key's
 * descriptor (value by Object.is, get and set by identity; writable, enumerable, configurable). After the evaluation the
 * recorded objects are compared in walk order, stopping at the first difference and never reading an
 * object the record does not hold; a difference refuses the declaration (`changes <NAME>` for an object
 * inside an earlier declaration's value, else `changes a built-in`). After the last declaration each ok
 * declaration's carried JSON text (RegExp as { re: source, flags }, a bigint as `<n>n`) still equals its
 * text right after its own declaration, else it is refused (`changed by a later declaration`).
 * Plain data. A value is plain when it is, recursively:
 *   - a string, number, boolean, null, undefined or bigint; or
 *   - a RegExp (util.types.isRegExp), not a Proxy, whose prototype is a RegExp.prototype of a context
 *     this reading made, whose own keys are exactly ['lastIndex'], a data property with the value 0; or
 *   - an Array (Array.isArray), not a Proxy, whose prototype is an Array.prototype of such a context,
 *     whose own keys are its indices and `length` only, each a data property; or
 *   - an object, not a Proxy, whose prototype is an Object.prototype of such a context or null, every
 *     own key a string with a data property.
 * No symbol keys anywhere, and no cycle (a value shared twice is fine). util.types.isProxy is tested
 * before any other reflection on a value, so no sandbox trap runs in this module's code. Anything else
 * is refused: `holds a function`, `holds a Proxy`, `holds an accessor`, `holds a symbol key`, `holds a
 * cycle`, `holds a RegExp with own keys or a lastIndex`, `holds an object of another prototype` (a Map,
 * Set, Date, Promise, a class instance, a swapped prototype), `holds a symbol`.
 *
 * Residual: effects outside the sandbox, which a context without host objects cannot reach (no require,
 * import, fs or network inside it), and an initializer whose value depends on its environment (`this`,
 * `globalThis`, `process` beyond `process.env`), which is taken as the sandbox evaluates it.
 */
import { types } from 'node:util';
import vm from 'node:vm';

// step 0: a lone CR, U+2028, U+2029, or an HTML-like comment token, each with its why
const NOT_READ = /[\r\u2028\u2029]|<!--|-->/g;
const NOT_READ_WHY = { '\r': 'lone CR', '\u2028': 'line separator', '\u2029': 'paragraph separator', '<!--': 'HTML-like comment', '-->': 'HTML-like comment' };
// step 3: a const declaration up to its `=`, sticky
const DECL = /(?:export\s+)?const\s+([A-Za-z_$][\w$]*)\s*=/y;
// step 4: characters after which an expression continues on the next line (extract.mjs CONTINUES)
const CONTINUES = new Set(['.', '?', ':', '+', '-', '*', '/', '|', '&', ',', '(', '[']);
// step 4: the word `import`, and what replaces it for the dynamic-import test (`import`, an escape
// a keyword cannot hold)
const IMPORT = /\bimport\b/g;
const IMPORT_ESCAPED = 'imp\\u006frt';
const INDEX = /^(?:0|[1-9][0-9]*)$/;
const EVAL_MS = 100;
const DELETED = ['FinalizationRegistry', 'WeakRef', 'WebAssembly', 'Atomics', 'SharedArrayBuffer', 'ShadowRealm'];
// made inside each context before its first evaluation: its prototypes, process, b, the hidden
// intrinsics, and one recorder in place of every code-from-string entry point (the globals Function
// and eval, the `constructor` of the function, generator function, async function and async generator
// function prototypes): it counts the call, then throws an EvalError; only `calls`, which the host
// holds, reads the count
const SETUP = `(() => {
  const P = Object.getPrototypeOf;
  const hidden = [P([][Symbol.iterator]()), P(new Map().entries()), P(new Set().values()), P(''[Symbol.iterator]()),
    P(/a/[Symbol.matchAll]('')), P(function* () {}), P((function* () {})()), P(async function () {}),
    P(async function* () {}), P((async function* () {})()), P(Int8Array)];
  if (typeof [].values().map === 'function') hidden.push(P([].values().map((x) => x)));
  if (typeof Iterator === 'function' && typeof Iterator.from === 'function') hidden.push(P(Iterator.from({ next() { return { done: true }; } })));
  const Refused = EvalError;
  const define = Object.defineProperty;
  let count = 0;
  const recorder = function () {
    count += 1;
    throw new Refused('code from a string');
  };
  for (const proto of [P(function () {}), P(function* () {}), P(async function () {}), P(async function* () {})]) {
    define(proto, 'constructor', { value: recorder, writable: true, enumerable: false, configurable: true });
  }
  define(globalThis, 'Function', { value: recorder, writable: true, enumerable: false, configurable: true });
  define(globalThis, 'eval', { value: recorder, writable: true, enumerable: false, configurable: true });
  return { array: Array.prototype, object: Object.prototype, regexp: RegExp.prototype, process: { env: {} }, b: (m, n, d) => d, hidden, calls: () => count };
})()`;

/** Step 4: whether E holds an import() or import.meta: with each word `import` escaped it no longer compiles. */
const dynamicImport = (source) => source.search(IMPORT) >= 0 && !compiles(`(${source.replace(IMPORT, IMPORT_ESCAPED)}\n)`);

// Step 1: { at } the index of the next character after `pos` that is not whitespace or inside a
// comment, or { at: -1, open } when the `/*` at `open` is not closed.
function skipBlank(text, pos) {
  let i = pos;
  for (;;) {
    while (i < text.length && /\s/.test(text[i])) i += 1;
    if (text.startsWith('//', i)) {
      const nl = text.indexOf('\n', i);
      if (nl < 0) return { at: text.length };
      i = nl + 1;
    } else if (text.startsWith('/*', i)) {
      const end = text.indexOf('*/', i + 2);
      if (end < 0) return { at: -1, open: i };
      i = end + 2;
    } else {
      return { at: i };
    }
  }
}

function compiles(source) {
  try {
    new vm.Script(source);
    return true;
  } catch {
    return false;
  }
}

/** Step 4: the end of the initializer that starts at `start` (the index of its `;` or '\n', or text.length), or -1. */
function initializerEnd(text, start) {
  for (let p = start; p <= text.length; p += 1) {
    if (p < text.length && text[p] !== ';' && text[p] !== '\n') continue;
    const e = text.slice(start, p);
    if (e.trim() === '' || !compiles(`(${e}\n)`) || !compiles(`0 ? ${e}\n : 0`)) continue;
    if (p === text.length || text[p] === '\n') {
      const next = skipBlank(text, p).at;
      if (next >= 0 && next < text.length && CONTINUES.has(text[next])) continue;
    }
    return p;
  }
  return -1;
}

/** Step 3: where the scan goes on after a statement that starts at `pos`, or -1 when no prefix compiles. */
function statementEnd(text, pos) {
  for (let p = pos; p <= text.length; p += 1) {
    if (p < text.length && text[p] !== ';' && text[p] !== '\n') continue;
    const end = text[p] === ';' ? p + 1 : p;
    const s = text.slice(pos, end).replace(/^export\s+(default\s+)?/, '');
    if (s.trim() !== '' && compiles(s)) return end;
  }
  return -1;
}

/**
 * The scan of one region (see the header): pushes its null entries onto `entries` and returns its
 * declarations [{ name, line, at, source | why }]; `lineOf(offset)` is the 1-based file line of an
 * offset in `text`, `at` an offset into the whole file for ordering.
 */
function scanRegion(text, lineOf, base, entries) {
  for (const m of text.matchAll(NOT_READ)) entries.push({ name: null, line: lineOf(m.index), at: base + m.index, ok: false, why: NOT_READ_WHY[m[0]] });
  const decls = [];
  let pos = 0;
  let lastEndLine = -1;
  for (;;) {
    const { at: start, open } = skipBlank(text, pos);
    if (start < 0) {
      entries.push({ name: null, line: lineOf(open), at: base + open, ok: false, why: 'unterminated comment' });
      return decls;
    }
    if (start >= text.length) return decls;
    DECL.lastIndex = start;
    const m = DECL.exec(text);
    let next;
    if (m) {
      const from = start + m[0].length;
      const end = initializerEnd(text, from);
      const decl = { name: m[1], line: lineOf(start), at: base + start };
      if (end < 0) {
        decls.push({ ...decl, why: 'no complete initializer' });
        next = statementEnd(text, start);
      } else {
        const source = text.slice(from, end);
        decls.push(dynamicImport(source) ? { ...decl, why: 'dynamic import' } : { ...decl, source });
        next = text[end] === ';' ? end + 1 : end;
        lastEndLine = lineOf(Math.max(from, end - 1));
      }
    } else {
      const line = lineOf(start);
      entries.push({ name: null, line, at: base + start, ok: false, why: line === lastEndLine ? 'statement after the declaration' : 'not a const declaration' });
      next = statementEnd(text, start);
    }
    if (next < 0) return decls;
    pos = next;
  }
}

const isObjectLike = (v) => v !== null && (typeof v === 'object' || typeof v === 'function');

/**
 * The snapshot of every object reachable from `roots` (see the header): [{ o, proto, keys, descs }] in
 * walk order, or null when it meets a Proxy (whose traps it never runs).
 */
function snapshot(roots) {
  const seen = new Set();
  const queue = roots.filter(isObjectLike);
  const out = [];
  for (let i = 0; i < queue.length; i += 1) {
    const o = queue[i];
    if (seen.has(o)) continue;
    seen.add(o);
    if (types.isProxy(o)) return null;
    const proto = Object.getPrototypeOf(o);
    const keys = Reflect.ownKeys(o);
    const descs = keys.map((k) => Object.getOwnPropertyDescriptor(o, k));
    out.push({ o, proto, keys, descs });
    if (isObjectLike(proto)) queue.push(proto);
    for (const d of descs) for (const v of [d.value, d.get, d.set]) if (isObjectLike(v) && !seen.has(v)) queue.push(v);
  }
  return out;
}

// Object.is: NaN (Number.NaN, globalThis.NaN) is the same as itself
const sameDesc = (a, b) => a !== undefined && b !== undefined && Object.is(a.value, b.value) && a.get === b.get && a.set === b.set
  && a.writable === b.writable && a.enumerable === b.enumerable && a.configurable === b.configurable;

/** The first recorded object whose prototype, keys or descriptors changed (walk order), or null. */
function firstChanged(record) {
  for (const { o, proto, keys, descs } of record) {
    if (Object.getPrototypeOf(o) !== proto) return o;
    const now = Reflect.ownKeys(o);
    if (now.length !== keys.length || now.some((k, j) => k !== keys[j])) return o;
    for (let j = 0; j < keys.length; j += 1) if (!sameDesc(Object.getOwnPropertyDescriptor(o, keys[j]), descs[j])) return o;
  }
  return null;
}

const PRIMITIVE = new Set(['string', 'number', 'boolean', 'undefined', 'bigint']);

/** Why an object's own shape (prototype, keys, descriptors) is not plain data, or null. */
function shapeWhy(v, keys, descs, protos) {
  const proto = Object.getPrototypeOf(v);
  if (keys.some((k) => typeof k !== 'string')) return 'holds a symbol key';
  if (descs.some((d) => !Object.hasOwn(d, 'value'))) return 'holds an accessor';
  if (descs.some((d) => typeof d.value === 'function')) return 'holds a function';
  if (types.isRegExp(v)) {
    if (!protos.regexp.has(proto)) return 'holds an object of another prototype';
    return keys.length === 1 && keys[0] === 'lastIndex' && descs[0].value === 0 ? null : 'holds a RegExp with own keys or a lastIndex';
  }
  if (Array.isArray(v)) {
    if (!protos.array.has(proto)) return 'holds an object of another prototype';
    return keys.every((k) => k === 'length' || INDEX.test(k)) ? null : 'holds an array with a named key';
  }
  return protos.object.has(proto) || proto === null ? null : 'holds an object of another prototype';
}

/** Why `v` is not plain data (see the header), or null; `protos` the { array, object, regexp } sets of this reading's contexts. */
function notPlain(v, protos, path = new Set(), done = new Set()) {
  if (v === null || PRIMITIVE.has(typeof v)) return null;
  if (typeof v === 'function') return 'holds a function';
  if (typeof v !== 'object') return `holds a ${typeof v}`;
  if (types.isProxy(v)) return 'holds a Proxy';
  if (done.has(v)) return null;
  if (path.has(v)) return 'holds a cycle';
  const keys = Reflect.ownKeys(v);
  const descs = keys.map((k) => Object.getOwnPropertyDescriptor(v, k));
  const shape = shapeWhy(v, keys, descs, protos);
  if (shape) return shape;
  path.add(v);
  let why = null;
  for (const d of descs) {
    why = notPlain(d.value, protos, path, done);
    if (why) break;
  }
  path.delete(v);
  if (!why) done.add(v);
  return why;
}

// A plain value's carried JSON text (extract.mjs toCarried, then JSON.stringify; a bigint as `<n>n`).
const carried = (v) => JSON.stringify(v, (k, x) => {
  if (typeof x === 'bigint') return `${x}n`;
  return types.isRegExp(x) ? { re: x.source, flags: x.flags } : x;
});

// The objects inside a plain value (its arrays, objects and regexps).
function objectsIn(v, into, name) {
  if (!isObjectLike(v) || into.has(v)) return;
  into.set(v, name);
  for (const k of Reflect.ownKeys(v)) objectsIn(Object.getOwnPropertyDescriptor(v, k).value, into, name);
}

const wordIn = (name, source) => new RegExp(`(^|[^\\w$])${name.replace(/\$/g, '\\$')}(?![\\w$])`).test(source);

/**
 * One initializer evaluated in `ctx` between two snapshots of `roots`: { value, why }; a call of the
 * recorder (`calls` its count) refuses it, caught or not; else it throws as the initializer does.
 */
function evaluateOne(source, ctx, roots, calls, { protos, owners }) {
  const before = snapshot(roots);
  if (!before) return { why: 'a Proxy among the sandbox objects' };
  const was = calls();
  let value;
  try {
    value = new vm.Script(`(${source}\n)`).runInContext(ctx, { timeout: EVAL_MS });
  } catch (error) {
    if (calls() !== was) return { why: 'code from a string' };
    throw error;
  }
  if (calls() !== was) return { why: 'code from a string' };
  const changed = firstChanged(before);
  if (changed) return { why: owners.has(changed) ? `changes ${owners.get(changed)}` : 'changes a built-in' };
  return { value, why: notPlain(value, protos) };
}

/** The entries of one context's evaluation of a region's declarations (see the header). */
function evaluateRegion(decls, state) {
  const { protos, known, refused, owners } = state;
  const out = [];
  let ctx = null;
  let roots = null;
  let calls = null;
  const setUp = () => {
    ctx = vm.createContext({}, { microtaskMode: 'afterEvaluate', codeGeneration: { strings: false, wasm: false } });
    for (const n of DELETED) vm.runInContext(`delete globalThis.${n};`, ctx);
    const setup = vm.runInContext(SETUP, ctx, { timeout: EVAL_MS });
    protos.array.add(setup.array);
    protos.object.add(setup.object);
    protos.regexp.add(setup.regexp);
    for (const [name, { value }] of known) if (name !== 'process' && name !== 'b') ctx[name] = value;
    ctx.process = setup.process;
    ctx.b = setup.b;
    calls = setup.calls;
    roots = [vm.runInContext('globalThis', ctx), ...setup.hidden];
  };
  for (const d of decls) {
    const entry = { name: d.name, line: d.line, at: d.at, ok: false, why: d.why || null };
    out.push(entry);
    if (!entry.why) {
      const uses = [...refused].find((n) => wordIn(n, d.source));
      if (uses) entry.why = `uses ${uses}, which is refused`;
    }
    if (!entry.why) {
      try {
        if (!ctx) setUp();
        const r = evaluateOne(d.source, ctx, roots, calls, state);
        entry.why = r.why;
        if (!r.why) {
          entry.ok = true;
          entry.value = r.value;
          known.set(d.name, { value: r.value, text: carried(r.value), entry });
          objectsIn(r.value, owners, d.name);
          if (d.name !== 'process' && d.name !== 'b') ctx[d.name] = r.value;
        }
      } catch {
        entry.why = 'throws or times out';
      }
    }
    if (!entry.ok) {
      refused.add(d.name);
      if (known.has(d.name)) known.delete(d.name); // a refused redeclaration hides the earlier value
    }
  }
  return out;
}

/** The entries of a JS file's [B] regions (see the header). */
export function strictB(text, regions) {
  const lines = String(text).replace(/\r\n/g, '\n').split('\n');
  const starts = [];
  for (let i = 0, at = 0; i < lines.length; i += 1) {
    starts.push(at);
    at += lines[i].length + 1;
  }
  const entries = [];
  const state = { protos: { array: new Set(), object: new Set(), regexp: new Set() }, known: new Map(), refused: new Set(), owners: new Map() };
  for (const r of regions || []) {
    const region = lines.slice(r.start, r.end + 1).join('\n');
    const lineOf = (offset) => r.start + 1 + (region.slice(0, offset).match(/\n/g) || []).length;
    const decls = scanRegion(region, lineOf, starts[r.start], entries);
    entries.push(...evaluateRegion(decls, state));
  }
  // after the last declaration: an ok value a later declaration changed
  for (const { value, text: was, entry } of state.known.values()) {
    try {
      if (carried(value) !== was) Object.assign(entry, { ok: false, why: 'changed by a later declaration' });
    } catch {
      Object.assign(entry, { ok: false, why: 'changed by a later declaration' });
    }
  }
  // an ok entry carries its value; a refused or null-name entry has no `value` key
  return entries.sort((a, b) => a.at - b.at).map(({ name, line, ok, why, value }) => (ok ? { name, line, ok, why, value } : { name, line, ok, why }));
}
