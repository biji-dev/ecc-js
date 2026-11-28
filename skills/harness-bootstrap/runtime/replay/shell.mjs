// harness replay: reading a run-gates.sh copy without running it (harness v14, slice S3, C6). [M] mechanism (ships as-is).
/**
 *   shellWords(text, { globs }) -> string[] | null
 *     the words of one shell line: blanks split, '...' and "..." (no $, ` or \ inside) quote, \x
 *     escapes one character (so the '\'' idiom reads), a # at a word's start ends the line. null for
 *     anything it does not read as plain words: an expansion ($, `), an operator (; & | < > ( ) { }),
 *     an unclosed quote, a ~ at a word's start, and an unquoted glob character unless `globs`.
 *   gatesBlock(text) -> { found, gates: [{ name, mode, cmd, counted }], bad: [line] }
 *     the gate and gate_counted lines between `# >>> harness:gates` and `# <<< harness:gates` that are
 *     not comments; a line that does not read as one (or a name registered twice) is in `bad`.
 *   stubGates(text, gates) -> text with the block's lines replaced by `gate <name> <mode> 'true'` each
 *   blockScript(text) -> bash text that runs the block's lines as they stand (DEC-91), its own stdout to
 *     /dev/null, with gate and gate_counted defined to print each call's arguments to fd 3, each NUL-ended;
 *     null without the markers
 *   evaluatedGates(out) -> { gates, bad } from blockScript's fd 3, or null when it does not read: a call with
 *     another argument count, an empty name, cmd or counted regex, a mode outside always|full|paths, or a
 *     name registered twice is in `bad`
 *   assignedValue(text, NAME) -> the value of the first `NAME='...'` line, or null
 */
const MODES = new Set(['always', 'full', 'paths']);
const START = '# >>> harness:gates';
const END = '# <<< harness:gates';

export const shq = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

/** A quoted run at s[i] (' or "): { text, next }, or null (unclosed, or an expansion inside "..."). */
function quoted(s, i) {
  const j = s.indexOf(s[i], i + 1);
  if (j < 0) return null;
  const inner = s.slice(i + 1, j);
  if (s[i] === '"' && /[$`\\]/.test(inner)) return null;
  return { text: inner, next: j + 1 };
}

/** The piece of a word at s[i]: { text, next }, { end: true } for a comment, or null when it does not read. */
function piece(s, i, atStart, globs) {
  const c = s[i];
  if (c === "'" || c === '"') return quoted(s, i);
  if (c === '\\') return i + 1 < s.length && s[i + 1] !== '\n' ? { text: s[i + 1], next: i + 2 } : null;
  if (atStart && c === '#') return { end: true };
  if (atStart && c === '~') return null;
  if (/[$`;&|<>(){}\n\r]/.test(c) || (!globs && /[*?[\]]/.test(c))) return null;
  return { text: c, next: i + 1 };
}

export function shellWords(text, { globs = false } = {}) {
  const s = String(text);
  const words = [];
  let cur = null;
  let i = 0;
  while (i < s.length) {
    if (s[i] === ' ' || s[i] === '\t') {
      if (cur !== null) words.push(cur);
      cur = null;
      i += 1;
      continue;
    }
    const p = piece(s, i, cur === null, globs);
    if (!p) return null;
    if (p.end) break;
    cur = (cur ?? '') + p.text;
    i = p.next;
  }
  if (cur !== null) words.push(cur);
  return words;
}

/** The block's lines (between the marker lines, exclusive), or null when a marker is missing. */
function blockLines(text) {
  const a = text.indexOf(START);
  const z = text.indexOf(END);
  if (a < 0 || z < 0 || z < a) return null;
  const from = text.indexOf('\n', a);
  if (from < 0 || from > z) return null;
  return text.slice(from + 1, z).split('\n');
}

export function gatesBlock(text) {
  const lines = blockLines(String(text));
  if (!lines) return { found: false, gates: [], bad: [] };
  const gates = [];
  const bad = [];
  const seen = new Set();
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const w = shellWords(line);
    let g = null;
    if (w && w[0] === 'gate' && w.length === 4 && MODES.has(w[2]) && w[3]) g = { name: w[1], mode: w[2], cmd: w[3], counted: null };
    else if (w && w[0] === 'gate_counted' && w.length === 5 && MODES.has(w[2]) && w[3] && w[4]) g = { name: w[1], mode: w[2], cmd: w[4], counted: w[3] };
    if (!g || !g.name || seen.has(g.name)) {
      bad.push(line);
      continue;
    }
    seen.add(g.name);
    gates.push(g);
  }
  return { found: true, gates, bad };
}

// the defs blockScript puts before the block: fd 3 is the record stream, the block's own output goes nowhere
const EVAL_DEFS = [
  'exec 3>&1 >/dev/null',
  'gate() { if [ "$#" -eq 3 ]; then printf \'gate\\0%s\\0%s\\0%s\\0\' "$1" "$2" "$3" >&3; else printf \'bad\\0gate with %s arguments\\0\' "$#" >&3; fi; }',
  'gate_counted() { if [ "$#" -eq 4 ]; then printf \'gate_counted\\0%s\\0%s\\0%s\\0%s\\0\' "$1" "$2" "$3" "$4" >&3; else printf \'bad\\0gate_counted with %s arguments\\0\' "$#" >&3; fi; }',
];

export function blockScript(text) {
  const lines = blockLines(String(text));
  return lines ? `${EVAL_DEFS.join('\n')}\n${lines.join('\n')}\nexit 0\n` : null;
}

export function evaluatedGates(out) {
  const f = String(out).split('\0');
  if (f.pop() !== '') return null;
  const gates = [];
  const bad = [];
  const seen = new Set();
  let i = 0;
  while (i < f.length) {
    let g;
    if (f[i] === 'gate' && i + 3 < f.length) {
      g = { name: f[i + 1], mode: f[i + 2], cmd: f[i + 3], counted: null };
      i += 4;
    } else if (f[i] === 'gate_counted' && i + 4 < f.length) {
      g = { name: f[i + 1], mode: f[i + 2], cmd: f[i + 4], counted: f[i + 3] };
      i += 5;
    } else if (f[i] === 'bad' && i + 1 < f.length) {
      bad.push(f[i + 1]);
      i += 2;
      continue;
    } else return null;
    if (!g.name || !MODES.has(g.mode) || !g.cmd || g.counted === '' || seen.has(g.name)) {
      bad.push(`gate ${g.name} ${g.mode}`);
      continue;
    }
    seen.add(g.name);
    gates.push(g);
  }
  return { gates, bad };
}

export function stubGates(text, gates) {
  const a = text.indexOf(START);
  const z = text.indexOf(END);
  const head = text.slice(0, text.indexOf('\n', a) + 1);
  const stubs = gates.map((g) => `gate ${shq(g.name)} ${shq(g.mode)} 'true'\n`).join('');
  return `${head}${stubs}${text.slice(z)}`;
}

export function assignedValue(text, name) {
  const m = String(text).match(new RegExp(`^${name}=(.*)$`, 'm'));
  if (!m) return null;
  const w = shellWords(m[1].trim());
  return w && w.length === 1 ? w[0] : w && w.length === 0 ? '' : null;
}
