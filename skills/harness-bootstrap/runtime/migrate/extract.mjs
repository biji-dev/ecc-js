// harness-bootstrap migrate: the [B] binding reader. It reads an install's copied harness file as text
// and returns the values in its [B] regions, without importing the file (some installs run at import).
// A JS value is evaluated alone in an empty vm context; a shell value is read by its quoting rules.
// Nothing here writes or spawns.
import vm from 'node:vm';
import { createHash } from 'node:crypto';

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

function containsFunction(value, seen = new Set()) {
  if (typeof value === 'function') return true;
  if (value === null || typeof value !== 'object' || isRegExp(value) || seen.has(value)) return false;
  seen.add(value);
  return Object.values(value).some((v) => containsFunction(v, seen));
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
function nextSignificant(text, pos) {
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

// The last line of the JS statement starting on line `i` that is not a const declaration (a function,
// a let), or `i` when no prefix of up to 2000 lines compiles.
function statementEnd(lines, i, last) {
  for (let j = i; j <= Math.min(last, i + 2000); j += 1) {
    const src = lines.slice(i, j + 1).join('\n').replace(/^\s*export\s+(default\s+)?/, '');
    try {
      new vm.Script(src);
      return j;
    } catch {
      // not complete yet
    }
  }
  return i;
}

function findJsRegions(lines, header) {
  const regions = [];
  let i = 0;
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

function evaluate(source, known, module) {
  const calls = [];
  const sandbox = {
    ...known,
    process: { env: {} },
    b: (m, n, d) => {
      calls.push([m, n]);
      return d;
    },
  };
  const value = vm.runInNewContext(`(${source}\n)`, sandbox, { timeout: 100 });
  if (module) for (const [m] of calls) if (m !== module) throw new Error(`b() names module ${m}, not ${module}`);
  return value;
}

function extractJs(lines, regions, module, out) {
  const known = {};
  for (const r of regions) {
    let i = r.start;
    while (i <= r.end) {
      const line = lines[i];
      if (line.trim() === '' || JS_COMMENT.test(line)) { i += 1; continue; }
      const decl = parseDecl(lines, i);
      if (!decl) {
        // a function, a let or any other statement: one entry for the whole statement
        const m = /^\s*(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:function\*?|class|let|var)\s+([A-Za-z_$][\w$]*)/.exec(line);
        out.unparsed.push({ name: m ? m[1] : null, line: i + 1, source: line.trim(), error: 'not a const declaration' });
        i = statementEnd(lines, i, r.end) + 1;
        continue;
      }
      if (decl.error) {
        out.unparsed.push({ name: decl.name, line: i + 1, source: line.trim(), error: decl.error });
        i += 1;
        continue;
      }
      try {
        const value = evaluate(decl.source, known, module);
        known[decl.name] = value;
        if (containsFunction(value)) out.functions[decl.name] = decl.source;
        else out.values[decl.name] = toCarried(value);
      } catch (error) {
        out.unparsed.push({ name: decl.name, line: i + 1, source: decl.source, error: String(error && error.message) });
      }
      i = decl.end + 1;
    }
  }
}

function assignInto(line, i, out) {
  const a = parseAssign(line);
  if (a.error) out.unparsed.push({ name: a.name, line: i + 1, source: line.trim(), error: a.error });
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
      out.unparsed.push({ name: 'gates', line: first + 1, source: line.trim(), error: error.message });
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
      out.unparsed.push({ name: 'gates', line: first + 1, source: line.trim(), error });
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
        out.unparsed.push({ name: f[2], line: i + 1, source: line.trim(), error: 'no closing } in the block' });
        i += 1;
        continue;
      }
      out.values[f[2]] = lines.slice(i + 1, j).join('\n');
      i = j + 1;
      continue;
    }
    const end = shellEnd(lines, i, r.end - 1);
    if (SH_ASSIGN.test(line)) assignInto(lines.slice(i, end + 1).join('\n'), i, out);
    else out.unparsed.push({ name: null, line: i + 1, source: line.trim(), error: 'not an assignment or a function' });
    i = end + 1;
  }
}

/** The [B] bindings of `text`: { values, functions, gates, unparsed, regions, stray }. Never throws on content. */
export function extractBindings(text, { kind, module } = {}) {
  const lines = norm(text).split('\n');
  const header = headerLines(lines, kind);
  const regions = kind === 'js' ? findJsRegions(lines, header) : kind === 'sh' ? findShRegions(lines, header) : null;
  if (!regions) throw new Error(`unknown kind: ${kind}`);
  const out = { values: {}, functions: {}, gates: null, unparsed: [], regions, stray: [] };
  if (kind === 'js') {
    extractJs(lines, regions, module, out);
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
  const inRegion = (i) => regions.some((r) => i >= r.start && i <= r.end);
  out.stray = markerLines(lines, kind, header).filter((i) => !inRegion(i)).map((i) => i + 1);
  return out;
}
