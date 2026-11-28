// harness replay and migrate: the strict [B] reader, whether a file's [B] regions hold only const declarations of literal values (harness v14, slice S3, C6, DEC-52, DEC-56, DEC-57, DEC-59, DEC-60). [M] mechanism (ships as-is).
/**
 *   strictB(text, regions) -> [{ name, line, ok, why[, value] }]
 *
 * `text` is one JS file's text; `regions` is extract.mjs findRegions(text, 'js') for it (0-based inclusive
 * line ranges), passed in by the caller, so this module imports node: built-ins only and never
 * extract.mjs. The result, in source order: one entry per `const` declaration in a region (`name` its
 * binding, `line` the 1-based line where it starts), and one entry with `name: null` for each thing in a
 * region that is not a declaration, for each step-0 character and for a lexical error outside a
 * declaration, at its line. `ok` is whether the entry passes, `why` a short reason when it does not (null
 * when it does). An ok entry also has `value`: the plain value read from the declaration's literal (the
 * value itself, not its carried text); a refused or null-name entry has no `value` key. Migrate takes
 * [B] values only from here. Each value is an object of the vm context this reading made (cross-realm):
 * a reader tests it with util.types.isRegExp and Array.isArray, never instanceof or a comparison with its
 * own realm's prototypes. A file's [B] holds only values when every entry is ok (replay's verdict,
 * closure.mjs maskedClosure); migrate names each refused binding. Never throws on content. Masking hides
 * a region whole, so this reads each region itself and trusts no other reader.
 *
 * The reading, over each region's lines joined by '\n' (CRLF as LF), from a clean lexical state:
 *   A1. A lone CR, U+2028, U+2029, `<!--` or `-->` anywhere in the region is a null entry at its line
 *       (`lone CR`, `line separator`, `paragraph separator`, `HTML-like comment`).
 *   A2. Tokens. Whitespace (U+00A0, U+FEFF and Unicode Zs too) and comments (`//` to a line terminator:
 *       LF, CR, U+2028 or U+2029; `/* ... *\/`) are skipped; a token records whether a line terminator
 *       precedes it (inside a skipped block comment too). A token is a string ('...' or "..." with
 *       backslash escapes, no raw line terminator, no legacy octal escape and no \8 or \9), a template
 *       (`...`; one with `${...}` substitutions is one token, each substitution lexed as code by these
 *       rules up to its own closing brace, and it is never a Value), a number (decimal with `_`
 *       separators, fraction and exponent; 0x, 0o, 0b; an `n` suffix; no leading 0 before a digit, not
 *       directly followed by an identifier character or a backslash), an ASCII identifier (no backslash or
 *       non-ASCII character in or right after it), a regex (where the JS lexer reads one: at the start of
 *       the text, after a punctuator other than `)` `]` `}` `++` `--`, or after `return` `typeof`
 *       `instanceof` `in` `new` `delete` `void` `throw` `case` `do` `else` `yield` `await` when that word
 *       does not follow `.` or `?.`; body to an unescaped `/` outside a class, no line terminator, flags
 *       identifier characters, and `new RegExp(body, flags)` compiles here) or an ECMAScript punctuator by
 *       maximal munch (elsewhere `/` and `/=` are punctuators). Anything else is a lexical error (an
 *       unterminated comment, string, template, substitution or regex, an invalid regex, a `#`, `@`, a
 *       lone backslash, a non-ASCII character outside a string, template, regex or comment). A lexical
 *       error refuses the declaration it falls in with its why, or is a null entry at its line outside
 *       one, and ends the region's reading; a declaration wholly before it keeps its verdict, unless its
 *       terminator would be the token at the error.
 *   A3. Grammar. A region is a sequence of
 *         Declaration := `export`? `const` NAME `=` Init Terminator
 *         Terminator  := `;` | the end of the region | a token that starts a new line and is `export`
 *                        or `const`
 *         Init        := Value | W1
 *         W1          := `Number` `(` `process` `.` `env` `.` ENV `??` Value `)`   (ENV [A-Z_][A-Z0-9_]*)
 *         Value       := string | template | number | `-` number | `true` | `false` | `null` | `undefined`
 *                      | regex | `[` (Elem (`,` Elem)* `,`?)? `]` | `{` (Prop (`,` Prop)* `,`?)? `}`
 *                      | `Object` `.` `freeze` `(` Value `)` | `b` `(` string `,` string `,` Value `)`
 *                      | REF | `(` Value `)`
 *         Elem        := Value | `...` REF   (no hole)          Prop := Key `:` Value
 *         Key         := identifier | string | number, never `__proto__` (an identifier, or a string whose
 *                        text it is), and a string key holds no backslash
 *         REF         := an identifier that names an earlier ok declaration of this file (any region)
 *       W1 is the whole initializer only, never inside a Value; its value is the fallback Value's.
 *       NAME: a reserved word (ES reserved words, `let`, `static`, `yield`, `await`, `implements`,
 *       `interface`, `package`, `private`, `protected`, `public`, `enum`) makes a null entry `not a const
 *       declaration`; an own property name of a fresh vm context's globalThis or of node's own globalThis
 *       when this module loads (setTimeout, fetch, URL, ...), or `undefined`, `NaN`,
 *       `Infinity`, `eval`, `arguments`, `b` or `process` is refused `shadows a global`; a NAME declared
 *       earlier in the file is refused `declared twice`. Anything that does not start with `export`?
 *       `const` NAME `=` is a null entry: `statement after the declaration` when it starts on the line of
 *       the previous declaration's `;`, else `not a const declaration` (a lone `;` too). The why of a
 *       refused declaration is the first of these that applies over its tokens up to where reading
 *       resumes: a lexical error's; the NAME's; an `import` identifier (not a property name: after `.` or
 *       `?.`, or before `:`) -> `dynamic import`; a `=>`, or a `function`, `class` or `async` identifier
 *       (not a property name) -> `holds a function`; a REF-position identifier naming an earlier refused
 *       declaration -> `uses <NAME>, which is refused`; `=` followed by a terminator -> `no complete
 *       initializer`; a complete Init followed by a token that is no Terminator and starts a new line ->
 *       `statement after the declaration` (on the same line it is part of the initializer); else `not a
 *       literal value`. The why only names a refusal; the grammar decides it.
 *       After a refused declaration or a null entry, reading resumes after the first `;` at bracket depth
 *       0 (over ( [ { from where the refused thing started), or at the first token at depth 0 that starts
 *       a new line and is `export` or `const`; else the region ends.
 *   A4. Evaluation reads the value only. An accepted declaration's value is the result of evaluating the
 *       exact source text of its Value (for W1, of the fallback Value) as `'use strict'; (<text>\n)` in the
 *       one fresh vm context of this strictB call (no code from strings), whose globals are the earlier ok
 *       values by name and `b` = `(m, n, d) => d` made inside the context; EVAL_MS (10 s) each as a
 *       backstop, wall-clock, so a loaded host never refuses a plain value (nothing the grammar admits
 *       loops; DEC-93: 100 ms fired on plain strings on a loaded server host). One that throws (a spread of an earlier value that is not iterable) is refused `throws or times out`.
 *       Then the value must be plain data, recursively:
 *         - a string, number, boolean, null, undefined or bigint; or
 *         - a RegExp (util.types.isRegExp), not a Proxy, whose prototype is the context's RegExp.prototype,
 *           whose own keys are exactly ['lastIndex'], a data property with the value 0; or
 *         - an Array (Array.isArray), not a Proxy, whose prototype is the context's Array.prototype, whose
 *           own keys are its indices and `length` only, each a data property; or
 *         - an object, not a Proxy, whose prototype is the context's Object.prototype or null, every own
 *           key a string with a data property.
 *       No symbol keys anywhere, and no cycle (a value shared twice is fine). util.types.isProxy is tested
 *       before any other reflection on a value and descriptors are read, never a getter or toJSON, so no
 *       code of the context runs on this module's stack. Anything else is refused: `holds a function`,
 *       `holds a Proxy`, `holds an accessor`, `holds a symbol key`, `holds a cycle`, `holds a RegExp with own
 *       keys or a lastIndex`, `holds an object of another prototype`, `holds an array with a named key`,
 *       `holds a symbol`.
 *
 * Why it is sound. In a region whose entries are all ok, every token sits where the JS lexer reads the
 * same token (a Value's regex only right after `=` `[` `(` `,` or `:`, which cannot end an expression;
 * no template with a substitution, which is never a Value; no escapes or non-ASCII in a name, no line
 * terminator the two readers could split differently), and a Value holds no call but
 * `b(...)` and `Object.freeze(...)`, no member access, no operator but `-` on a number literal, and no
 * assignment. Nothing in it can branch on where it runs or change anything else, so the real module
 * computes the value read here. This holds given that the module's code outside [B] does not rebind `b`,
 * `Object`, `Number` or `process`, which is that code's concern: replay compares it in the masked closure,
 * and migrate carries a template's.
 */
import { types } from 'node:util';
import vm from 'node:vm';

// A1: a lone CR, U+2028, U+2029, or an HTML-like comment token, each with its why
const NOT_READ = /[\r\u2028\u2029]|<!--|-->/g;
const NOT_READ_WHY = { '\r': 'lone CR', '\u2028': 'line separator', '\u2029': 'paragraph separator', '<!--': 'HTML-like comment', '-->': 'HTML-like comment' };
const INDEX = /^(?:0|[1-9][0-9]*)$/;
export const EVAL_MS = 10000;

// A2: the lexer's character classes and token shapes
const isLT = (c) => c === '\n' || c === '\r' || c === '\u2028' || c === '\u2029';
const isWS = (c) => c === ' ' || c === '\t' || c === '\v' || c === '\f' || c === '\u00a0' || c === '\ufeff' || /\p{Zs}/u.test(c);
const ID_START = /[A-Za-z_$]/;
const ID_PART = /[A-Za-z0-9_$]/;
const nonAscii = (c) => c.charCodeAt(0) > 0x7f;
const NUM = /0[xX][0-9a-fA-F](?:_?[0-9a-fA-F])*n?|0[oO][0-7](?:_?[0-7])*n?|0[bB][01](?:_?[01])*n?|(?:0|[1-9](?:_?[0-9])*)n|(?:(?:0|[1-9](?:_?[0-9])*)(?:\.(?:[0-9](?:_?[0-9])*)?)?|\.[0-9](?:_?[0-9])*)(?:[eE][+-]?[0-9](?:_?[0-9])*)?/y;
const AFTER_NUMBER = /[A-Za-z0-9_$\\]|\p{ID_Continue}/u;
// a regex starts where an expression can (C, the ECMAScript lexer's goal): never after these punctuators,
// which can end one, and after an identifier only for these words, which cannot
const NO_REGEX_AFTER = new Set([')', ']', '}', '++', '--']);
const REGEX_WORDS = new Set(['return', 'typeof', 'instanceof', 'in', 'new', 'delete', 'void', 'throw', 'case', 'do', 'else', 'yield', 'await']);
const PUNCTUATORS = ['>>>=', '...', '===', '!==', '**=', '<<=', '>>=', '>>>', '&&=', '||=', '??=', '<=', '>=', '==', '!=', '**', '++', '--',
  '<<', '>>', '&&', '||', '??', '?.', '+=', '-=', '*=', '%=', '&=', '|=', '^=', '=>', '/=', '{', '}', '(', ')', '[', ']', '.', ';', ',',
  '<', '>', '+', '-', '*', '%', '&', '|', '^', '!', '~', '?', ':', '=', '/'];

// A3: names and words
const RESERVED = new Set(['break', 'case', 'catch', 'class', 'const', 'continue', 'debugger', 'default', 'delete', 'do', 'else', 'enum',
  'export', 'extends', 'false', 'finally', 'for', 'function', 'if', 'import', 'in', 'instanceof', 'new', 'null', 'return', 'super', 'switch',
  'this', 'throw', 'true', 'try', 'typeof', 'var', 'void', 'while', 'with', 'let', 'static', 'yield', 'await', 'implements', 'interface',
  'package', 'private', 'protected', 'public']);
// node's own globals too (setTimeout, fetch, URL, ...): a [B] const of that name would rebind it for the module's code
const GLOBALS = new Set([...Object.getOwnPropertyNames(vm.runInNewContext('globalThis')), ...Object.getOwnPropertyNames(globalThis), 'undefined', 'NaN', 'Infinity', 'eval', 'arguments', 'b', 'process']);
const LITERAL_WORDS = new Set(['true', 'false', 'null', 'undefined']);
const FUNCTION_WORDS = new Set(['function', 'class', 'async']);
const ENV = /^[A-Z_][A-Z0-9_]*$/;

/** A2: a string or template from `i` (its quote): { end, sub } (sub: a template held a substitution) or { why }. */
function quoted(src, i) {
  const q = src[i];
  const unterminated = q === '`' ? 'unterminated template' : 'unterminated string';
  let sub = false;
  for (let p = i + 1; ;) {
    if (p >= src.length) return { why: unterminated };
    const d = src[p];
    if (d === q) return { end: p + 1, sub };
    if (q !== '`' && isLT(d)) return { why: 'line terminator in a string' };
    if (q === '`' && d === '$' && src[p + 1] === '{') {
      const r = substitution(src, p + 2);
      if (r.why) return r;
      sub = true;
      p = r.end;
    } else if (d === '\\') {
      const e = src[p + 1];
      if (e === undefined) return { why: unterminated };
      if (/[1-9]/.test(e) || (e === '0' && /[0-9]/.test(src[p + 2] || ''))) return { why: 'legacy octal escape' };
      p += 2;
    } else {
      p += 1;
    }
  }
}

/** A2: a template substitution's code from `i` (just after its `${`): { end } (after its closing `}`) or { why }. */
function substitution(src, i) {
  const toks = [];
  let depth = 0;
  for (let p = i; p < src.length;) {
    if (isLT(src[p]) || isWS(src[p])) {
      p += 1;
    } else if (src.startsWith('//', p)) {
      while (p < src.length && !isLT(src[p])) p += 1;
    } else if (src.startsWith('/*', p)) {
      const close = src.indexOf('*/', p + 2);
      if (close < 0) return { why: 'unterminated comment' };
      p = close + 2;
    } else {
      const r = token(src, p, toks[toks.length - 1], toks[toks.length - 2]);
      if (r.why) return r;
      const v = src.slice(p, r.end);
      if (r.t === 'p' && v === '}' && depth === 0) return { end: r.end };
      if (r.t === 'p' && v === '{') depth += 1;
      else if (r.t === 'p' && v === '}') depth -= 1;
      toks.push({ t: r.t, v });
      p = r.end;
    }
  }
  return { why: 'unterminated substitution' };
}

/** A2: whether a `/` after `prev` (and `before` it) starts a regex, as the JS lexer reads it. */
const regexAllowed = (prev, before) => prev === undefined
  || (prev.t === 'p' && !NO_REGEX_AFTER.has(prev.v))
  || (prev.t === 'id' && REGEX_WORDS.has(prev.v) && !isP(before, '.') && !isP(before, '?.'));

/** A2: a regex literal from `i` (its `/`): { end } or { why }. */
function regex(src, i) {
  let p = i + 1;
  let inClass = false;
  for (;;) {
    if (p >= src.length || isLT(src[p])) return { why: 'unterminated regex' };
    const d = src[p];
    if (d === '\\') {
      if (p + 1 >= src.length || isLT(src[p + 1])) return { why: 'unterminated regex' };
      p += 2;
      continue;
    }
    p += 1;
    if (inClass) {
      if (d === ']') inClass = false;
    } else if (d === '[') {
      inClass = true;
    } else if (d === '/') {
      break;
    }
  }
  const bodyEnd = p - 1;
  while (p < src.length && ID_PART.test(src[p])) p += 1;
  try {
    new RegExp(src.slice(i + 1, bodyEnd), src.slice(bodyEnd + 1, p));
  } catch {
    return { why: 'invalid regex' };
  }
  return { end: p };
}

/** A2: a number from `i`: { t: 'num', end } or { why }. */
function numberToken(src, i) {
  if (src[i] === '0' && /[0-9]/.test(src[i + 1] || '')) return { why: 'legacy octal number' };
  NUM.lastIndex = i;
  const m = NUM.exec(src);
  if (!m) return { why: 'invalid number' };
  const end = i + m[0].length;
  if (end < src.length && AFTER_NUMBER.test(src[end])) return { why: 'number followed by a name' };
  return { t: 'num', end };
}

/** A2: an identifier from `i`: { t: 'id', end } or { why }. */
function idToken(src, i) {
  let p = i + 1;
  while (p < src.length && ID_PART.test(src[p])) p += 1;
  if (p < src.length && (src[p] === '\\' || nonAscii(src[p]))) return { why: 'identifier with an escape or a non-ASCII character' };
  return { t: 'id', end: p };
}

/**
 * A2: one token's kind and end from `i`, a token's first character, after tokens `prev` and `before`:
 * { t, end } or { why }. A template with a substitution is kind 'tplx', which no Value accepts.
 */
function token(src, i, prev, before) {
  const c = src[i];
  if (c === '\'' || c === '"' || c === '`') {
    const r = quoted(src, i);
    return r.why ? r : { t: c !== '`' ? 'str' : r.sub ? 'tplx' : 'tpl', end: r.end };
  }
  if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(src[i + 1] || ''))) return numberToken(src, i);
  if (ID_START.test(c)) return idToken(src, i);
  if (c === '/' && regexAllowed(prev, before)) {
    const r = regex(src, i);
    return r.why ? r : { t: 're', end: r.end };
  }
  return punctuator(src, i);
}

/** A2: the longest punctuator at `i`: { t: 'p', end } or { why }. */
function punctuator(src, i) {
  for (const p of PUNCTUATORS) {
    if (!src.startsWith(p, i)) continue;
    if (p === '?.' && /[0-9]/.test(src[i + 2] || '')) continue; // `? .5`: a conditional, not optional chaining
    return { t: 'p', end: i + p.length };
  }
  return { why: 'unexpected character' };
}

/**
 * A2: the tokens of a region's text, [{ t, v, start, end, nl }] (t: str, tpl, num, id, re, p), ending
 * with { t: 'err', why, start, nl } at a lexical error.
 */
export function tokenize(src) {
  const toks = [];
  let nl = false;
  for (let i = 0; i < src.length;) {
    const c = src[i];
    if (isLT(c)) {
      nl = true;
      i += 1;
    } else if (isWS(c)) {
      i += 1;
    } else if (src.startsWith('//', i)) {
      while (i < src.length && !isLT(src[i])) i += 1;
    } else if (src.startsWith('/*', i)) {
      const close = src.indexOf('*/', i + 2);
      if (close < 0) {
        toks.push({ t: 'err', why: 'unterminated comment', start: i, end: i, nl });
        return toks;
      }
      for (let p = i + 2; p < close; p += 1) if (isLT(src[p])) nl = true;
      i = close + 2;
    } else {
      const r = token(src, i, toks[toks.length - 1], toks[toks.length - 2]);
      if (r.why) {
        toks.push({ t: 'err', why: r.why, start: i, end: i, nl });
        return toks;
      }
      toks.push({ t: r.t, v: src.slice(i, r.end), start: i, end: r.end, nl });
      nl = false;
      i = r.end;
    }
  }
  return toks;
}

const isP = (t, v) => t !== undefined && t.t === 'p' && t.v === v;
const isId = (t, v) => t !== undefined && t.t === 'id' && (v === undefined || t.v === v);
// A3: a token that starts a new line and is `export` or `const`
const startsDeclaration = (t) => t !== undefined && t.nl && (isId(t, 'export') || isId(t, 'const'));

/** A3: the grammar stops at a token; `uses` names an earlier refused declaration met as a REF. */
class NotValue {
  constructor(uses = null) {
    this.uses = uses;
  }
}

/** A3: a REF at `i`: the index after it, or throws NotValue. */
function ref(toks, i, state) {
  const t = toks[i];
  if (isId(t) && state.ok.has(t.v)) return i + 1;
  throw new NotValue(isId(t) && state.refused.has(t.v) ? t.v : null);
}

/** A3: the punctuator `v` at `j`: the index after it, or throws NotValue. */
function expect(toks, j, v) {
  if (!isP(toks[j], v)) throw new NotValue();
  return j + 1;
}

/** A3: a string token at `j`: the index after it, or throws NotValue. */
function str(toks, j) {
  if (toks[j] === undefined || toks[j].t !== 'str') throw new NotValue();
  return j + 1;
}

/** A3: an array literal's Elems after its `[` at `i`: the index after its `]`, or throws NotValue. */
function arrayValue(toks, i, state) {
  for (let j = i + 1; ;) {
    if (isP(toks[j], ']')) return j + 1;
    j = isP(toks[j], '...') ? ref(toks, j + 1, state) : value(toks, j, state);
    if (isP(toks[j], ',')) j += 1;
    else return expect(toks, j, ']');
  }
}

/** A3: a Key at `j` (never `__proto__`, a string key without a backslash), or throws NotValue. */
function key(toks, j) {
  const k = toks[j];
  if (k === undefined || !(k.t === 'id' || k.t === 'str' || k.t === 'num')) throw new NotValue();
  if (k.v === '__proto__' || (k.t === 'str' && (k.v.includes('\\') || k.v.slice(1, -1) === '__proto__'))) throw new NotValue();
  return j + 1;
}

/** A3: an object literal's Props after its `{` at `i`: the index after its `}`, or throws NotValue. */
function objectValue(toks, i, state) {
  for (let j = i + 1; ;) {
    if (isP(toks[j], '}')) return j + 1;
    j = value(toks, expect(toks, key(toks, j), ':'), state);
    if (isP(toks[j], ',')) j += 1;
    else return expect(toks, j, '}');
  }
}

/** A3: `Object.freeze(Value)`, `b(string, string, Value)` or `(Value)` at `i`: the index after it, or null for none. */
function wrappedValue(toks, i, state) {
  const t = toks[i];
  if (isId(t, 'Object') && isP(toks[i + 1], '.') && isId(toks[i + 2], 'freeze') && isP(toks[i + 3], '(')) {
    return expect(toks, value(toks, i + 4, state), ')');
  }
  if (isId(t, 'b') && isP(toks[i + 1], '(')) {
    const at = expect(toks, str(toks, expect(toks, str(toks, i + 2), ',')), ',');
    return expect(toks, value(toks, at, state), ')');
  }
  if (isP(t, '(')) return expect(toks, value(toks, i + 1, state), ')');
  return null;
}

/** A3: a Value at `i`: the index after it, or throws NotValue. */
function value(toks, i, state) {
  const t = toks[i];
  if (t === undefined) throw new NotValue();
  if (t.t === 'str' || t.t === 'tpl' || t.t === 'num' || t.t === 're') return i + 1;
  if (isP(t, '-') && toks[i + 1] !== undefined && toks[i + 1].t === 'num') return i + 2;
  if (isId(t) && LITERAL_WORDS.has(t.v)) return i + 1;
  if (isP(t, '[')) return arrayValue(toks, i, state);
  if (isP(t, '{')) return objectValue(toks, i, state);
  return wrappedValue(toks, i, state) ?? ref(toks, i, state);
}

/** A3: an Init at `i`: { end, from, to } (the Value's token range), or throws NotValue. */
function init(toks, i, state) {
  if (isId(toks[i], 'Number') && isP(toks[i + 1], '(')) {
    const shape = isId(toks[i + 2], 'process') && isP(toks[i + 3], '.') && isId(toks[i + 4], 'env') && isP(toks[i + 5], '.')
      && isId(toks[i + 6]) && ENV.test(toks[i + 6].v) && isP(toks[i + 7], '??');
    if (!shape) throw new NotValue();
    const to = value(toks, i + 8, state);
    if (!isP(toks[to], ')')) throw new NotValue();
    return { end: to + 1, from: i + 8, to };
  }
  const to = value(toks, i, state);
  return { end: to, from: i, to };
}

/**
 * A3 resume: from a refused thing that starts at token `from` (depth counted from there; a new line's
 * `export` or `const` counts from `check`): { next } the token index reading resumes at, -1 for the end,
 * or { err } the lexical error met first.
 */
function resume(toks, from, check) {
  let depth = 0;
  for (let j = from; j < toks.length; j += 1) {
    const t = toks[j];
    if (t.t === 'err') return { err: t };
    if (j >= check && depth === 0 && startsDeclaration(t)) return { next: j };
    if (t.t !== 'p') continue;
    if (t.v === '(' || t.v === '[' || t.v === '{') depth += 1;
    else if (t.v === ')' || t.v === ']' || t.v === '}') depth = Math.max(0, depth - 1);
    else if (t.v === ';' && depth === 0) return { next: j + 1 };
  }
  return { next: -1 };
}

/** A3: an identifier used as a word, not as a property name (after `.` or `?.`, or before `:`). */
const asWord = (toks, j, words) => isId(toks[j]) && words.has(toks[j].v) && !isP(toks[j - 1], '.') && !isP(toks[j - 1], '?.') && !isP(toks[j + 1], ':');

/**
 * A3: the why of a declaration the grammar refused, over its tokens [from, to); `after` when a complete
 * Init is followed by a token on a new line that is no Terminator.
 */
function grammarWhy(toks, from, to, at, stop, after) {
  const range = [];
  for (let j = from; j < to; j += 1) range.push(j);
  if (range.some((j) => asWord(toks, j, new Set(['import'])))) return 'dynamic import';
  if (range.some((j) => isP(toks[j], '=>') || asWord(toks, j, FUNCTION_WORDS))) return 'holds a function';
  if (stop && stop.uses) return `uses ${stop.uses}, which is refused`;
  const first = toks[at];
  if (first === undefined || isP(first, ';') || startsDeclaration(first)) return 'no complete initializer';
  return after ? 'statement after the declaration' : 'not a literal value';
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

/** Why `v` is not plain data (see the header), or null; `protos` the { array, object, regexp } sets of this reading's context. */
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

/** A4: the value of one Value's source text in this reading's context (made on first use): { value, why }. */
function evaluate(source, state) {
  try {
    if (!state.ctx) {
      state.ctx = vm.createContext({}, { codeGeneration: { strings: false, wasm: false } });
      const [array, object, regexp] = vm.runInContext("'use strict'; globalThis.b = (m, n, d) => d; [Array.prototype, Object.prototype, RegExp.prototype]", state.ctx);
      state.protos = { array: new Set([array]), object: new Set([object]), regexp: new Set([regexp]) };
    }
    const value = new vm.Script(`'use strict'; (${source}\n)`).runInContext(state.ctx, { timeout: EVAL_MS });
    return { value, why: notPlain(value, state.protos) };
  } catch {
    return { why: 'throws or times out' };
  }
}

/** A3: the Init at `at`: { parsed, stop } (one of them null) and `next`, the token after its Terminator (-1: none). */
function parseInit(toks, at, state) {
  let parsed = null;
  let stop = null;
  try {
    parsed = init(toks, at, state);
  } catch (error) {
    if (!(error instanceof NotValue)) throw error;
    stop = error;
  }
  const term = parsed && toks[parsed.end];
  let next = -1;
  if (parsed && term === undefined) next = toks.length;
  else if (parsed && isP(term, ';')) next = parsed.end + 1;
  else if (parsed && startsDeclaration(term)) next = parsed.end;
  return { parsed, stop, next, after: Boolean(parsed && term && term.nl) };
}

/**
 * One declaration whose `const` NAME `=` starts at token k (`at` its Init): sets entry's verdict and
 * the state's names; -> the token reading goes on at (toks.length at the end), or -1 at a lexical error.
 */
function readDeclaration(text, toks, k, at, entry, state) {
  const { name } = entry;
  const { parsed, stop, next: end, after } = parseInit(toks, at, state);
  let next = end;
  const nameWhy = GLOBALS.has(name) ? 'shadows a global' : state.declared.has(name) ? 'declared twice' : null;
  state.declared.add(name);
  if (next >= 0 && !nameWhy) {
    const r = evaluate(text.slice(toks[parsed.from].start, toks[parsed.to - 1].end), state);
    if (!r.why) {
      Object.assign(entry, { ok: true, value: r.value });
      state.ok.set(name, r.value);
      state.ctx[name] = r.value;
      return next;
    }
    entry.why = r.why;
  } else if (next >= 0) {
    entry.why = nameWhy;
  } else {
    const r = resume(toks, k, at);
    next = r.err ? -1 : r.next < 0 ? toks.length : r.next;
    entry.why = r.err ? r.err.why : nameWhy || grammarWhy(toks, k, next, at, stop, after);
  }
  state.refused.add(name);
  state.ok.delete(name);
  return next;
}

/** The reading of one region (see the header): pushes its entries onto `entries`. */
function readRegion(text, lineOf, base, state, entries) {
  for (const m of text.matchAll(NOT_READ)) entries.push({ name: null, line: lineOf(m.index), at: base + m.index, ok: false, why: NOT_READ_WHY[m[0]] });
  const toks = tokenize(text);
  const nullEntry = (t, why) => entries.push({ name: null, line: lineOf(t.start), at: base + t.start, ok: false, why });
  let semicolonLine = -1; // the line of the previous declaration's `;`
  for (let k = 0; k < toks.length;) {
    const t = toks[k];
    if (t.t === 'err') return void nullEntry(t, t.why);
    const c = isId(t, 'export') ? k + 1 : k;
    const nameTok = toks[c + 1];
    let next;
    if (!isId(toks[c], 'const') || !isId(nameTok) || RESERVED.has(nameTok.v) || !isP(toks[c + 2], '=')) {
      nullEntry(t, lineOf(t.start) === semicolonLine ? 'statement after the declaration' : 'not a const declaration');
      const r = resume(toks, k, k + 1);
      if (r.err) return void nullEntry(r.err, r.err.why);
      next = r.next < 0 ? toks.length : r.next;
    } else {
      const entry = { name: nameTok.v, line: lineOf(t.start), at: base + t.start, ok: false, why: null };
      entries.push(entry);
      next = readDeclaration(text, toks, k, c + 3, entry, state);
      if (next < 0) return;
    }
    if (isP(toks[next - 1], ';')) semicolonLine = lineOf(toks[next - 1].start);
    k = next;
  }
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
  const state = { ctx: null, protos: null, ok: new Map(), refused: new Set(), declared: new Set() };
  for (const r of regions || []) {
    const region = lines.slice(r.start, r.end + 1).join('\n');
    const lineOf = (offset) => r.start + 1 + (region.slice(0, offset).match(/\n/g) || []).length;
    readRegion(region, lineOf, starts[r.start], state, entries);
  }
  // an ok entry carries its value; a refused or null-name entry has no `value` key
  return entries.sort((a, b) => a.at - b.at).map(({ name, line, ok, why, value }) => (ok ? { name, line, ok, why, value } : { name, line, ok, why }));
}
