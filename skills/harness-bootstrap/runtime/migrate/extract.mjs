// harness-bootstrap migrate: the [B] binding reader. It reads an install's copied harness file as text
// and returns the values in its [B] regions, without importing the file (some installs run at import).
// A JS value comes from replay/strict-b.mjs strictB, the literal grammar, never evaluated here (DEC-57);
// a shell value is read by its quoting rules. Nothing here writes or spawns.
import vm from 'node:vm';
import { createHash } from 'node:crypto';
import { strictB, tokenize } from '../replay/strict-b.mjs';

const NAME = '[A-Za-z_$][\\w$]*';
const JS_DECL = new RegExp(`^\\s*(?:export\\s+)?const\\s+(${NAME})\\s*=`);
const JS_BLOCK_START = /^\s*\/\/\s*-{2,}\s*\[B\]/;
const JS_BLOCK_END = /^\s*\/\/\s*-{2,}\s*end \[B\]/;
const JS_LINE_START = /^\s*\/\/\s*\[B\]/;
const JS_TRAILING = /;\s*\/\/\s*\[B\]/;
const JS_V14 = /=\s*(?:Number\(\s*process\.env\.[A-Za-z_]\w*\s*\?\?\s*)?b\(/;
const JS_COMMENT = /^\s*(\/\/|\/\*|\*)/;
const JS_MARKER_START = /^\s*\/\/\s*(-{2,}\s*(end\s+)?)?\[B\]/;
const JS_MARKER_TRAILING = /\S.*\/\/\s*\[B\]/;

const SH_ASSIGN = /^\s*([A-Za-z_]\w*)=([\s\S]*)$/;
const SH_COMMENT = /^\s*#/;
const SH_LINE_START = /^\s*#\s*\[B\]/;
const SH_TRAILING = /\s#\s*\[B\]/;
const SH_GATES_START = /^\s*#\s*>>>\s*harness:gates/;
const SH_GATES_END = /^\s*#\s*<<<\s*harness:gates/;
const SH_STACK_START = /^\s*#\s*>>>\s*unit-stack/;
const SH_STACK_END = /^\s*#\s*<<<\s*unit-stack/;
const SH_MARKER_DELIM = /^\s*#\s*(>>>|<<<).*\[B\]/;
const SH_FUNC = /^(\s*)([A-Za-z_][\w-]*)\s*\(\)\s*\{(.*)$/;

// Characters after which an expression continues on the next line.
const CONTINUES = new Set(['.', '?', ':', '+', '-', '*', '/', '|', '&', ',', '(', '[']);

const norm = (text) => String(text).replace(/\r\n/g, '\n');
const isRegExp = (v) => Object.prototype.toString.call(v) === '[object RegExp]';

/** The kind a template path is read as: 'js', 'sh', or null (not a file with [B] regions). */
export function kindOf(path) {
  if (/\.sh$/.test(path)) return 'sh';
  if (/\.(mjs|cjs|js)$/.test(path)) return 'js';
  return null;
}

/**
 * RegExp -> {re, flags}, deep inside arrays and plain objects; everything else as is. Arrays and
 * objects are rebuilt in this realm (a vm context's own fail deepStrictEqual against ours).
 */
export function toCarried(value) {
  if (isRegExp(value)) return { re: value.source, flags: value.flags };
  if (Array.isArray(value)) return Array.from(value, (v) => toCarried(v));
  if (value !== null && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) out[k] = toCarried(v);
    return out;
  }
  return value;
}

// Lines of comment runs (contiguous comment lines) that hold an [M] marker: the header prose.
function headerLines(lines, kind) {
  const comment = kind === 'js' ? JS_COMMENT : SH_COMMENT;
  const out = new Set();
  let i = 0;
  while (i < lines.length) {
    if (!comment.test(lines[i])) { i += 1; continue; }
    let j = i;
    while (j + 1 < lines.length && comment.test(lines[j + 1])) j += 1;
    let hasM = false;
    for (let k = i; k <= j; k += 1) if (lines[k].includes('[M]')) hasM = true;
    if (hasM) for (let k = i; k <= j; k += 1) out.add(k);
    i = j + 1;
  }
  return out;
}

// The index after `pos` of the next character that is not whitespace or inside a comment.
export function nextSignificant(text, pos) {
  let i = pos;
  for (;;) {
    while (i < text.length && /\s/.test(text[i])) i += 1;
    if (text.startsWith('//', i)) {
      const nl = text.indexOf('\n', i);
      if (nl < 0) return text.length;
      i = nl + 1;
    } else if (text.startsWith('/*', i)) {
      const end = text.indexOf('*/', i + 2);
      if (end < 0) return text.length;
      i = end + 2;
    } else {
      return i;
    }
  }
}

/** The declaration starting on line `i`: {name, source, end} (end: its last line), or {name, error, end}. */
function parseDecl(lines, i) {
  const m = JS_DECL.exec(lines[i]);
  if (!m) return null;
  const name = m[1];
  const rest = `${lines[i].slice(m[0].length)}\n${lines.slice(i + 1, Math.min(lines.length, i + 2000)).join('\n')}`;
  for (let pos = 0; pos <= rest.length; pos += 1) {
    if (pos < rest.length && rest[pos] !== ';' && rest[pos] !== '\n') continue;
    const prefix = rest.slice(0, pos);
    if (prefix.trim() === '') continue;
    try {
      new vm.Script(`(${prefix}\n)`);
    } catch {
      continue;
    }
    const next = rest[pos] === ';' ? pos : nextSignificant(rest, pos);
    if (next < rest.length && rest[next] !== ';' && CONTINUES.has(rest[next])) continue;
    const end = i + (prefix.match(/\n/g) || []).length;
    return { name, source: prefix.trim(), end };
  }
  return { name, error: 'no complete expression after =', end: i };
}

// Shell words of `s` up to an unquoted `#` at a word start: [{text, expansion}].
function shellWords(s) {
  const words = [];
  let i = 0;
  while (i < s.length) {
    while (i < s.length && (s[i] === ' ' || s[i] === '\t' || (s[i] === '\\' && s[i + 1] === '\n'))) i += s[i] === '\\' ? 2 : 1;
    if (i >= s.length || s[i] === '#') break;
    let text = '';
    let expansion = false;
    if (s[i] === '~') expansion = true;
    while (i < s.length && s[i] !== ' ' && s[i] !== '\t') {
      const c = s[i];
      if (c === "'") {
        const j = s.indexOf("'", i + 1);
        if (j < 0) throw new Error('unterminated single quote');
        text += s.slice(i + 1, j);
        i = j + 1;
      } else if (c === '"') {
        i += 1;
        while (i < s.length && s[i] !== '"') {
          if (s[i] === '\\' && i + 1 < s.length && '$`"\\\n'.includes(s[i + 1])) {
            if (s[i + 1] !== '\n') text += s[i + 1]; // backslash-newline joins lines
            i += 2;
          } else {
            if (s[i] === '$' || s[i] === '`') expansion = true;
            text += s[i];
            i += 1;
          }
        }
        if (i >= s.length) throw new Error('unterminated double quote');
        i += 1;
      } else if (c === '\\') {
        if (i + 1 < s.length && s[i + 1] !== '\n') text += s[i + 1]; // backslash-newline joins lines
        i += 2;
      } else {
        if ('$`;|&<>()'.includes(c)) expansion = true;
        text += c;
        i += 1;
      }
    }
    words.push({ text, expansion });
  }
  return words;
}

// The value of a shell `NAME=value` line: {name, value} or {name, error}.
function parseAssign(line) {
  const m = SH_ASSIGN.exec(line);
  if (!m) return null;
  const rest = m[2];
  try {
    let value = '';
    let after = rest;
    if (rest !== '' && rest[0] !== ' ' && rest[0] !== '\t') {
      const words = shellWords(rest);
      // the value is the first word; shellWords starts it right at the `=`
      const [first, ...others] = words;
      if (!first) return { name: m[1], value: '' };
      if (first.expansion) return { name: m[1], error: 'the value holds an expansion' };
      if (others.length) return { name: m[1], error: 'more than one word after =' };
      value = first.text;
      after = '';
    }
    if (after && shellWords(after).length) return { name: m[1], error: 'a command after an empty assignment' };
    return { name: m[1], value };
  } catch (error) {
    return { name: m[1], error: error.message };
  }
}

// Whether shell text `s` stops inside a quote or on a backslash-newline continuation.
function shellOpen(s) {
  let i = 0;
  let wordStart = true;
  while (i < s.length) {
    const c = s[i];
    if (c === "'") {
      const j = s.indexOf("'", i + 1);
      if (j < 0) return true;
      i = j + 1;
    } else if (c === '"') {
      i += 1;
      while (i < s.length && s[i] !== '"') i += s[i] === '\\' ? 2 : 1;
      if (i >= s.length) return true;
      i += 1;
    } else if (c === '\\') {
      if (i + 1 >= s.length) return true;
      i += 2;
    } else if (c === '#' && wordStart) {
      const nl = s.indexOf('\n', i);
      if (nl < 0) return false;
      i = nl;
    } else {
      i += 1;
    }
    wordStart = /\s/.test(c);
  }
  return false;
}

// The last line of the shell statement starting on line `i` (quotes and continuations may span lines).
function shellEnd(lines, i, last = lines.length - 1) {
  let text = lines[i];
  let j = i;
  while (shellOpen(text) && j < Math.min(last, i + 500)) {
    j += 1;
    text += `\n${lines[j]}`;
  }
  return j;
}

// The indexes, in `lines`, of the lines from `from` up to `to` that hold a `const` at bracket depth 0 by strictB's
// own lexer (never one in a comment, a string, a template or any body), or null when the lexer stops or the
// brackets do not balance.
const OPENS = new Set(['(', '[', '{']);
const CLOSES = new Set([')', ']', '}']);
function depthZeroConstLines(lines, from = 0, to = lines.length) {
  const starts = [];
  let off = 0;
  for (let k = from; k < to; k += 1) {
    starts.push(off);
    off += lines[k].length + 1;
  }
  const out = new Set();
  let depth = 0;
  for (const t of tokenize(lines.slice(from, to).join('\n'))) {
    if (t.t === 'err') return null;
    if (t.t === 'p' && OPENS.has(t.v)) depth += 1;
    else if (t.t === 'p' && CLOSES.has(t.v)) {
      depth -= 1;
      if (depth < 0) return null;
    } else if (depth === 0 && t.t === 'id' && t.v === 'const') {
      let lo = 0;
      let hi = starts.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (starts[mid] <= t.start) lo = mid;
        else hi = mid - 1;
      }
      out.add(from + lo);
    }
  }
  return depth === 0 ? out : null;
}

// R (DEC-85): the first declaration of a NAME in `known` after marker line `i` and before the next marker,
// a const at the start of a line and at depth 0 by the lexer (never one in a comment, a template or a body):
// {start, end} or null. A [B] comment above helper code (`const H = ...; function h() {}`) and then the
// binding names that binding. When the lexer cannot read the span, null (extractBindings' outside check
// then refuses the NAME).
function knownAfter(lines, i, known) {
  let stop = i + 1;
  while (stop < lines.length && !JS_MARKER_START.test(lines[stop])) stop += 1;
  const top = depthZeroConstLines(lines, i + 1, stop);
  if (top === null) return null;
  for (let m = i + 1; m < stop; m += 1) {
    const d = top.has(m) && /^(?:export\s+)?const\s/.test(lines[m]) ? parseDecl(lines, m) : null;
    if (d && !d.error && known.has(d.name)) return { start: m, end: d.end };
  }
  return null;
}

function findJsRegions(lines, header, known = null, keep = null) {
  const regions = [];
  let i = 0;
  // R: a marker whose first declaration is neither a NAME the runtime reads nor one in `keep` (a binding some
  // version declared), read at the NAME's declaration
  const moved = (decl) => (known && !known.has(decl.name) && !(keep && keep.has(decl.name)) ? knownAfter(lines, i, known) : null);
  while (i < lines.length) {
    const line = lines[i];
    if (JS_BLOCK_START.test(line)) {
      let j = i + 1;
      while (j < lines.length && !JS_BLOCK_END.test(lines[j]) && !JS_BLOCK_START.test(lines[j])) j += 1;
      if (j < lines.length && JS_BLOCK_END.test(lines[j])) {
        regions.push({ start: i, end: j, form: 'block' });
        i = j + 1;
        continue;
      }
      // a start marker with no end marker: the marker plus the one declaration after it
      let k = i + 1;
      while (k < lines.length && (lines[k].trim() === '' || JS_COMMENT.test(lines[k]))) k += 1;
      const decl = k < lines.length ? parseDecl(lines, k) : null;
      const at = decl && !decl.error ? moved(decl) : null;
      if (at) {
        regions.push({ start: at.start, end: at.end, form: 'block-open', marker: i });
        i = at.end + 1;
        continue;
      }
      if (decl && !decl.error) {
        regions.push({ start: i, end: decl.end, form: 'block-open' });
        i = decl.end + 1;
        continue;
      }
      i += 1;
      continue;
    }
    if (JS_DECL.test(line) && JS_TRAILING.test(line)) {
      regions.push({ start: i, end: i, form: 'line' });
      i += 1;
      continue;
    }
    if (JS_LINE_START.test(line) && !header.has(i)) {
      let k = i + 1;
      while (k < lines.length && JS_COMMENT.test(lines[k])) k += 1;
      const decl = k < lines.length ? parseDecl(lines, k) : null;
      const at = decl && !decl.error ? moved(decl) : null;
      if (at) {
        regions.push({ start: at.start, end: at.end, form: 'comment', marker: i });
        i = at.end + 1;
        continue;
      }
      if (decl && !decl.error) {
        regions.push({ start: i, end: decl.end, form: 'comment' });
        i = decl.end + 1;
        continue;
      }
      i += 1;
      continue;
    }
    if (JS_DECL.test(line) && JS_V14.test(line)) {
      const decl = parseDecl(lines, i);
      regions.push({ start: i, end: decl.end, form: 'b' });
      i = decl.end + 1;
      continue;
    }
    i += 1;
  }
  return regions;
}

function closeOf(lines, i, end, delim) {
  let j = i + 1;
  while (j <= end && !delim.test(lines[j])) j += 1;
  return j <= end ? j : -1;
}

function findShRegions(lines, header) {
  const regions = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (SH_GATES_START.test(line) || SH_STACK_START.test(line)) {
      const gates = SH_GATES_START.test(line);
      const j = closeOf(lines, i, lines.length - 1, gates ? SH_GATES_END : SH_STACK_END);
      if (j >= 0) {
        regions.push({ start: i, end: j, form: gates ? 'gates' : 'unit-stack' });
        i = j + 1;
        continue;
      }
      i += 1;
      continue;
    }
    if (SH_ASSIGN.test(line) && !SH_COMMENT.test(line) && SH_TRAILING.test(line)) {
      regions.push({ start: i, end: i, form: 'line' });
      i += 1;
      continue;
    }
    if (SH_LINE_START.test(line) && !header.has(i)) {
      let k = i + 1;
      while (k < lines.length && SH_COMMENT.test(lines[k])) k += 1;
      if (k < lines.length && SH_ASSIGN.test(lines[k])) {
        const end = shellEnd(lines, k);
        regions.push({ start: i, end, form: 'comment' });
        i = end + 1;
        continue;
      }
    }
    i += 1;
  }
  return regions;
}

/** The [B] regions of `text`: [{start, end, form}], 0-based inclusive line ranges, in order. */
export function findRegions(text, kind) {
  const lines = norm(text).split('\n');
  const header = headerLines(lines, kind);
  if (kind === 'js') return findJsRegions(lines, header);
  if (kind === 'sh') return findShRegions(lines, header);
  throw new Error(`unknown kind: ${kind}`);
}

// Generation stamps each template's `generated YYYY-MM-DD` header with the day it ran (SKILL.md, and
// reference/upgrade.md's three-way merge gives the base and the template the file's own date): the
// stamp is an install-time value, not a local fix, so the masked text writes it back as the placeholder.
const STAMP = /\bgenerated \d{4}-\d{2}-\d{2}\b/g;

/** `text` with each [B] region replaced by one line '@@B@@', CRLF as LF, the generation date as YYYY-MM-DD. */
export function maskedText(text, kind) {
  const lines = norm(text).split('\n');
  const out = [];
  let i = 0;
  for (const r of findRegions(text, kind)) {
    out.push(...lines.slice(i, r.start), '@@B@@');
    i = r.end + 1;
  }
  out.push(...lines.slice(i));
  return out.join('\n').replace(STAMP, 'generated YYYY-MM-DD');
}

/** sha256 hex of maskedText. */
export function maskedSha(text, kind) {
  return createHash('sha256').update(maskedText(text, kind)).digest('hex');
}

// [B] markers that are not header prose: a marker that starts a comment, a trailing comment
// marker on a code line, a block delimiter. A [B] mid-line in prose or inside a string is not one.
function markerLines(lines, kind, header) {
  const out = [];
  lines.forEach((line, i) => {
    if (!line.includes('[B]') || header.has(i)) return;
    if (kind === 'js') {
      if (JS_MARKER_START.test(line) || (!JS_COMMENT.test(line) && JS_MARKER_TRAILING.test(line))) out.push(i);
    } else if (SH_LINE_START.test(line) || SH_MARKER_DELIM.test(line) || (!SH_COMMENT.test(line) && SH_TRAILING.test(line))) {
      out.push(i);
    }
  });
  return out;
}

// The text of the strictB entry at 1-based `line` in region `r`: its line up to the line before the next
// entry's line in the region (or the region's end), less a trailing tail of lines that is only whitespace
// and comments taken whole (B-3): a line with code after a comment stays, with every line before it.
function entrySource(lines, r, line, nextLine) {
  const last = Math.max(line - 1, Math.min(r.end, nextLine === null ? r.end : nextLine - 2));
  const out = lines.slice(line - 1, last + 1);
  for (let k = 1; k < out.length; k += 1) {
    const tail = out.slice(k).join('\n');
    if (nextSignificant(tail, 0) === tail.length) return out.slice(0, k).join('\n');
  }
  return out.join('\n');
}

// Why the first b() call in `source` that does not plainly name `module` is refused, or null (DEC-66, R1).
// A call is `b` not after an identifier character or `.`, then `(`, with whitespace and comments allowed
// between `b`, `(` and the first argument (strictB's tokenizer drops them). Its first argument must be a
// plain quoted string with no backslash. A `b(` inside a string or comment of the source counts too, which
// fails closed.
function otherModule(source, module) {
  for (let i = source.indexOf('b'); i >= 0; i = source.indexOf('b', i + 1)) {
    if (i > 0 && /[\w$.]/.test(source[i - 1])) continue;
    const open = nextSignificant(source, i + 1);
    if (source[open] !== '(') continue;
    const m = /^(?:'([^'\\\n]*)'|"([^"\\\n]*)")/.exec(source.slice(nextSignificant(source, open + 1)));
    if (!m) return 'b() names a module this cannot read';
    const named = m[1] ?? m[2];
    if (named !== module) return `b() names module ${named}, not ${module}`;
  }
  return null;
}

const JOINED_CONST = /(?:^|[^\w$.])(?:export\s+)?const\s+/g;
const DECLARATOR = new RegExp(`^(${NAME})\\s*=(?![=>])`);
const FALLBACK_DECLARATOR = new RegExp(`,\\s*(${NAME})\\s*=(?![=>])`, 'g');
const JOINED_FUNCTION = /^\s*(?:export\s+)?(?:async\s+)?function\b/;

// The index after a quoted string or template that starts at `i`, or -1 when it does not end. A template's
// substitutions are skipped as code up to their own closing brace.
function skipQuoted(src, i) {
  const q = src[i];
  for (let p = i + 1; p < src.length;) {
    const d = src[p];
    if (d === '\\') { p += 2; continue; }
    if (d === q) return p + 1;
    if (q !== '`' && d === '\n') return -1;
    if (q === '`' && d === '$' && src[p + 1] === '{') {
      p = skipCode(src, p + 2);
      if (p < 0) return -1;
      continue;
    }
    p += 1;
  }
  return -1;
}

// The index after the `}` that closes code starting at `i` (a template substitution), or -1.
function skipCode(src, i) {
  let depth = 0;
  for (let p = i; p < src.length;) {
    const c = src[p];
    if (c === '\'' || c === '"' || c === '`') {
      p = skipQuoted(src, p);
      if (p < 0) return -1;
    } else if (src.startsWith('//', p) || src.startsWith('/*', p)) {
      p = nextSignificant(src, p);
    } else {
      if (c === '{') depth += 1;
      else if (c === '}' && depth-- === 0) return p + 1;
      p += 1;
    }
  }
  return -1;
}

// The further declarators of the const whose initializer starts at `start`: {names: [{name, index}], placed}.
// Depth counts () [] {}; strings, templates and comments are skipped. The declaration ends at a top-level
// `;`, at the end of `src`, or at a newline at depth 0 with no `,` as the last significant character before
// it or the first after it. `placed` is false when the scan lost its place (unbalanced brackets, a
// string that does not end, a regex literal holding a bracket).
function declarators(src, start) {
  const names = [];
  let depth = 0;
  let last = null; // the last significant character
  for (let i = start; i < src.length;) {
    const c = src[i];
    if (c === '\n') {
      if (depth === 0 && last !== null && last !== ',' && src[nextSignificant(src, i)] !== ',') return { names, placed: true };
      i += 1;
    } else if (/\s/.test(c)) {
      i += 1;
    } else if (src.startsWith('//', i)) {
      const nl = src.indexOf('\n', i);
      i = nl < 0 ? src.length : nl;
    } else if (src.startsWith('/*', i)) {
      const end = src.indexOf('*/', i + 2);
      if (end < 0) return { names, placed: false };
      i = end + 2;
    } else if (c === '\'' || c === '"' || c === '`') {
      i = skipQuoted(src, i);
      if (i < 0) return { names, placed: false };
      last = c;
    } else {
      if (c === '(' || c === '[' || c === '{') depth += 1;
      else if ((c === ')' || c === ']' || c === '}') && depth-- === 0) return { names, placed: false };
      else if (c === ';' && depth === 0) return { names, placed: true };
      else if (c === ',' && depth === 0) {
        const at = nextSignificant(src, i + 1);
        const m = DECLARATOR.exec(src.slice(at));
        if (m) names.push({ name: m[1], index: at });
      }
      last = c;
      i += 1;
    }
  }
  return { names, placed: depth === 0 };
}

// Q (DEC-85): the offsets of the `const` keywords of `source` that are not inside a function or arrow body, by
// strictB's own lexer (a template with substitutions is one token), or null when it stops or the brackets do not
// balance. A body is the `{` after `=>`, or after `)` whose `(` follows a name that is not if, for, while, switch,
// catch or with (a function, a method). An `export const` is named wherever it is: export is top-level only, so
// one inside a body is a statement strictB swallowed (DEC-71), and fails closed.
const BLOCK_WORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'with']);
const CLOSE = { ')': '(', ']': '[', '}': '{' };
function topConsts(source) {
  const toks = tokenize(source);
  const out = new Set();
  const stack = [];
  let bodies = 0;
  let closed = null; // the `(` the previous token closed
  for (let k = 0; k < toks.length; k += 1) {
    const t = toks[k];
    const prev = toks[k - 1];
    if (t.t === 'err') return null;
    if (t.t === 'p' && (t.v === '(' || t.v === '[' || t.v === '{')) {
      const fn = t.v === '{' && prev !== undefined && prev.t === 'p'
        && (prev.v === '=>' || (prev.v === ')' && closed !== null && closed.before !== undefined && closed.before.t === 'id' && !BLOCK_WORDS.has(closed.before.v)));
      stack.push({ c: t.v, fn, before: prev });
      if (fn) bodies += 1;
      closed = null;
    } else if (t.t === 'p' && Object.hasOwn(CLOSE, t.v)) {
      const open = stack.pop();
      if (!open || open.c !== CLOSE[t.v]) return null;
      if (open.fn) bodies -= 1;
      closed = t.v === ')' ? open : null;
    } else {
      closed = null;
      if (t.t === 'id' && t.v === 'const' && (bodies === 0 || (prev !== undefined && prev.t === 'id' && prev.v === 'export'))) out.add(t.start);
    }
  }
  return stack.length === 0 ? out : null;
}

// DEC-71: the names every const declaration in `source` declares, in order and once each: [{name, index,
// first}] (`first` the declaration's first NAME). Q (DEC-85): a const inside a function or arrow body is not
// named (topConsts); when the lexer cannot read `source`, it is, and so is text in a string or comment that
// looks like a declaration, which fails closed (it blocks only when v14 reads that name). When the scan cannot place a comma, every `, NAME =`
// after that `const` counts as well.
function constNames(source) {
  const out = [];
  const add = (name, index, first) => { if (!out.some((n) => n.name === name)) out.push({ name, index, first }); };
  const top = topConsts(source);
  for (const c of source.matchAll(JOINED_CONST)) {
    // Q (DEC-85): a const inside a function or arrow body is no binding of the module
    if (top !== null && !top.has(c.index + c[0].lastIndexOf('const'))) continue;
    const after = c.index + c[0].length;
    const m = DECLARATOR.exec(source.slice(after));
    if (!m) continue;
    add(m[1], after, m[1]);
    const d = declarators(source, after + m[0].length);
    for (const n of d.names) add(n.name, n.index, m[1]);
    if (!d.placed) for (const f of source.slice(after).matchAll(FALLBACK_DECLARATOR)) add(f[1], after + f.index + f[0].indexOf(f[1]), m[1]);
  }
  return out;
}

// Every JS [B] value comes from strictB, never from evaluating the install's text here (DEC-57). Returns the
// accepted entries, each value put in `values`: [{name, line, source}]. Each unparsed entry names the rule that
// refused it (DEC-73): `strictB` for strictB's own refusal, `scanner` for this reader's.
function extractJs(text, lines, regions, module, out) {
  const entries = strictB(text, regions);
  const accepted = [];
  const regionOf = (line) => regions.find((r) => line - 1 >= r.start && line - 1 <= r.end);
  const named = new Set(entries.filter((e) => e.name !== null).map((e) => e.name));
  const joined = new Set(); // DEC-71: each NAME is added at most once per file
  // a const strictB joined into a nameless entry, or a further declarator of a refused one, is refused by its NAME
  const refuseJoined = (e, source) => {
    const error = e.name === null ? (JOINED_FUNCTION.test(source) ? 'joined to a function statement' : 'joined to a statement') : `declared in the same const as ${e.name}`;
    for (const n of constNames(source)) {
      if (named.has(n.name) || joined.has(n.name)) continue;
      joined.add(n.name);
      const line = e.line + (source.slice(0, n.index).match(/\n/g) || []).length;
      out.unparsed.push({ name: n.name, line, source, error, refused: true, rule: 'scanner' });
    }
  };
  entries.forEach((e, k) => {
    const r = regionOf(e.line);
    let nextLine = null;
    for (let j = k + 1; j < entries.length && r; j += 1) {
      if (entries[j].line > e.line && regionOf(entries[j].line) === r) { nextLine = entries[j].line; break; }
    }
    const source = r ? entrySource(lines, r, e.line, nextLine) : lines[e.line - 1] ?? '';
    if (e.name === null) {
      out.lines.push({ line: e.line, source, why: e.why });
      refuseJoined(e, source);
      return;
    }
    const other = e.ok && module ? otherModule(source, module) : null;
    if (other !== null) out.unparsed.push({ name: e.name, line: e.line, source, error: other, refused: true, rule: 'scanner' });
    else if (e.ok) {
      out.values[e.name] = toCarried(e.value);
      accepted.push({ name: e.name, line: e.line, source });
    } else {
      out.unparsed.push({ name: e.name, line: e.line, source, error: e.why, refused: true, rule: 'strictB' });
      refuseJoined(e, source);
    }
  });
  return accepted;
}

function assignInto(line, i, out) {
  const a = parseAssign(line);
  if (a.error) out.unparsed.push({ name: a.name, line: i + 1, source: line.trim(), error: a.error, rule: 'scanner' });
  else out.values[a.name] = a.value;
}

function extractGates(lines, r, out) {
  out.gates = out.gates || [];
  for (let i = r.start + 1; i < r.end; i += 1) {
    const line = lines[i];
    if (line.trim() === '' || SH_COMMENT.test(line)) continue;
    const end = shellEnd(lines, i, r.end - 1);
    const stmt = lines.slice(i, end + 1).join('\n');
    const first = i;
    i = end;
    let words;
    try {
      words = shellWords(stmt);
    } catch (error) {
      out.unparsed.push({ name: 'gates', line: first + 1, source: stmt.trim(), error: error.message, rule: 'scanner' });
      continue;
    }
    const t = words.map((w) => w.text);
    const bad = words.some((w) => w.expansion);
    if (!bad && t[0] === 'gate' && t.length === 4) out.gates.push({ name: t[1], mode: t[2], cmd: t[3] });
    else if (!bad && t[0] === 'gate_counted' && t.length === 5) out.gates.push({ name: t[1], mode: t[2], cmd: t[4], counted: t[3] });
    else {
      const error = SH_ASSIGN.test(line) ? 'an assignment inside the gates block'
        : bad && /^gate(_counted)?$/.test(t[0]) ? 'a gate line with an expansion outside single quotes'
          : 'not a gate or gate_counted line';
      out.unparsed.push({ name: 'gates', line: first + 1, source: stmt.trim(), error, rule: 'scanner' });
    }
  }
}

function extractStack(lines, r, out) {
  let i = r.start + 1;
  while (i < r.end) {
    const line = lines[i];
    if (line.trim() === '' || SH_COMMENT.test(line)) { i += 1; continue; }
    const f = SH_FUNC.exec(line);
    if (f) {
      const indent = f[1].length;
      const tail = f[3];
      if (/\}\s*$/.test(tail)) {
        out.values[f[2]] = tail.replace(/\}\s*$/, '').trim();
        i += 1;
        continue;
      }
      let j = i + 1;
      while (j < r.end && !(lines[j].trim() === '}' && lines[j].length - lines[j].trimStart().length <= indent)) j += 1;
      if (j >= r.end) {
        out.unparsed.push({ name: f[2], line: i + 1, source: line.trim(), error: 'no closing } in the block', rule: 'scanner' });
        i += 1;
        continue;
      }
      out.values[f[2]] = lines.slice(i + 1, j).join('\n');
      i = j + 1;
      continue;
    }
    const end = shellEnd(lines, i, r.end - 1);
    if (SH_ASSIGN.test(line)) assignInto(lines.slice(i, end + 1).join('\n'), i, out);
    else out.lines.push({ line: i + 1, source: lines.slice(i, end + 1).join('\n').trim(), why: 'not an assignment or a function' });
    i = end + 1;
  }
}

const WORD = /[A-Za-z0-9_$]+/g;
const COUNTED = /^[A-Z_][A-Z0-9_]*$/;
const ESCAPE = /\\[ux]/;
const byteOrder = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** The whole-word occurrences of `name` in `text`: (?<![A-Za-z0-9_$])name(?![A-Za-z0-9_$]). */
export function countName(name, text) {
  let n = 0;
  for (const m of String(text).matchAll(WORD)) if (m[0] === name) n += 1;
  return n;
}

// DEC-72, DEC-73: the token facts of a text. The token text is every line of every [B] region plus every stray
// [B] marker line, code, comments and strings alike. `counts` (keys in byte order) holds each maximal
// [A-Za-z0-9_$]+ run that is UPPER_SNAKE or names one of the text's own values, functions or unparsed entries;
// `escape` is whether a token line outside every accepted entry's source lines holds \u or \x (js only), and
// `escapeAt` that first line.
function tokenFacts(lines, kind, out, accepted) {
  const at = new Set(out.stray.map((l) => l - 1));
  for (const r of out.regions) for (let i = r.start; i <= r.end; i += 1) at.add(i);
  const idx = [...at].sort((a, b) => a - b);
  const own = new Set([...Object.keys(out.values), ...Object.keys(out.functions), ...out.unparsed.map((u) => u.name).filter((n) => typeof n === 'string')]);
  const counts = new Map();
  for (const i of idx) {
    for (const m of lines[i].matchAll(WORD)) if (COUNTED.test(m[0]) || own.has(m[0])) counts.set(m[0], (counts.get(m[0]) || 0) + 1);
  }
  const covered = new Set();
  for (const a of accepted) {
    const n = a.source.split('\n').length;
    for (let k = 0; k < n; k += 1) covered.add(a.line - 1 + k);
  }
  const esc = kind === 'js' ? idx.find((i) => !covered.has(i) && ESCAPE.test(lines[i])) : undefined;
  return {
    lines: idx.map((i) => ({ line: i + 1, text: lines[i] })),
    accepted,
    counts: Object.fromEntries([...counts].sort((a, b) => byteOrder(a[0], b[0]))),
    escape: esc !== undefined,
    escapeAt: esc === undefined ? null : { line: esc + 1, text: lines[esc] },
  };
}

/**
 * The [B] bindings of `text`: { values, functions, gates, unparsed, regions, stray, lines, tokens }. Never
 * throws on content. `functions` is always {} (strictB refuses a function). A refused JS binding is an
 * `unparsed` entry {name, line, source, error, refused: true, rule}; a thing in a region with no name (a
 * function statement, a stray expression) is a `lines` entry {line, source, why}, never in `unparsed`. A const
 * strictB joined into such a thing, or a further declarator of a refused const, is also an `unparsed` entry
 * under its own NAME (DEC-71). Every unparsed entry names its `rule`: 'strictB' or 'scanner' (DEC-73).
 * `tokens` is the token rule's facts (DEC-72): {lines: [{line, text}], accepted: [{name, line, source}] (js),
 * counts, escape, escapeAt}.
 */
export function extractBindings(text, { kind, module, known = null, keep = null } = {}) {
  const lines = norm(text).split('\n');
  const header = headerLines(lines, kind);
  const regions = kind === 'js' ? findJsRegions(lines, header, known instanceof Set ? known : null, keep instanceof Set ? keep : null)
    : kind === 'sh' ? findShRegions(lines, header) : null;
  if (!regions) throw new Error(`unknown kind: ${kind}`);
  const out = { values: {}, functions: {}, gates: null, unparsed: [], regions, stray: [], lines: [] };
  let accepted = [];
  if (kind === 'js') {
    accepted = extractJs(String(text), lines, regions, module, out);
  } else {
    for (const r of regions) {
      if (r.form === 'gates') extractGates(lines, r, out);
      else if (r.form === 'unit-stack') extractStack(lines, r, out);
      else {
        let k = r.start;
        while (k < r.end && SH_COMMENT.test(lines[k])) k += 1; // the comment form's assignment line
        assignInto(lines.slice(k, r.end + 1).join('\n'), k, out);
      }
    }
  }
  const inRegion = (i) => regions.some((r) => (i >= r.start && i <= r.end) || r.marker === i);
  out.stray = markerLines(lines, kind, header).filter((i) => !inRegion(i)).map((i) => i + 1);
  if (kind === 'js' && known instanceof Set && keep instanceof Set) outsideBindings(lines, inRegion, known, keep, out);
  out.tokens = tokenFacts(lines, kind, out, accepted);
  return out;
}

/**
 * A-1 (DEC-85 review): a NAME v14 reads (`known`) that some version declared in [B] (`keep`), declared at
 * depth 0 outside every region, is refused by its NAME: its value would otherwise go unread and v14's default
 * take its place. A NAME already carried or refused is left. When the lexer cannot read the file, every line
 * that starts a const counts (fails closed).
 */
function outsideBindings(lines, inRegion, known, keep, out) {
  const seen = new Set([...Object.keys(out.values), ...out.unparsed.map((u) => u.name)]);
  const top = depthZeroConstLines(lines);
  for (let m = 0; m < lines.length; m += 1) {
    if (inRegion(m) || !/^\s*(?:export\s+)?const\s/.test(lines[m]) || (top !== null && !top.has(m))) continue;
    const d = parseDecl(lines, m);
    const source = lines.slice(m, (d && Number.isInteger(d.end) ? d.end : m) + 1).join('\n');
    for (const n of constNames(source)) {
      if (!known.has(n.name) || !keep.has(n.name) || seen.has(n.name)) continue;
      seen.add(n.name);
      out.unparsed.push({ name: n.name, line: m + 1 + (source.slice(0, n.index).match(/\n/g) || []).length, source, error: 'declared outside a [B] block', refused: true, rule: 'scanner' });
    }
  }
}
