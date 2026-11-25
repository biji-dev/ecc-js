// harness-bootstrap migrate: the files half of the dry-run plan. It says which copied harness files the
// runtime now provides, which files stay, the project's own git hooks (N8, T2), the project-level hook
// entries in settings files (N7), the Grant: lines (DEC-16), the registry rows in flight and the
// .gitignore daily line and the upstream notes file, and (DEC-38) the kept files that import a copy it
// deletes. It only reads: its two spawns are `git -C <top> config --get core.hooksPath` and
// `git -C <top> ls-files -z --cached --others --exclude-standard`.
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { isAbsolute, join, posix, relative, sep } from 'node:path';
import { grantOf, grantsPresentIn, normalizeGrant } from './history.mjs';

export const MANIFEST_PATH = '.agents/harness-manifest.json';
export const ZCODE_CONFIG = '.zcode/config.json';
export const SETTINGS_FILES = ['.claude/settings.json', '.codex/hooks.json', ZCODE_CONFIG];
export const HARNESS_HOOKS = ['command-guard', 'edit-guard', 'context-budget', 'session-resume', 'leftover-processes'];
export const STUB_HOOKS = ['pre-commit', 'pre-merge-commit', 'reference-transaction', 'pre-push'];
export const V14_GRANT = 'Grant: merge when green \u00b7 push after merge \u00b7 recommendation on reversible cards \u00b7 Gate 1 on its recommendation';
// The v14 rules block cites this file; migrate creates it when missing and keeps an existing one as it is.
export const UPSTREAM_NOTES = 'docs/harness/upstream-notes.md';
export const UPSTREAM_NOTES_TEXT = [
  '# Upstream notes',
  '',
  '<!-- one line per harness problem: - YYYY-MM-DD | <unit id or none> | <what happened> | evidence: <...> | cost: <n>h or $<n> or none | where: template or bindings -->',
  '',
].join('\n');
const DEFAULT_STATE_DIR = 'docs/plans'; // the state file's format default (scope-guard.md: docs/plans/<unit>.state.md)
const PMS = new Set(['npm', 'pnpm', 'yarn', 'bun']);
const RESERVED = new Set(['if', 'then', 'else', 'elif', 'fi', 'do', 'done', 'while', 'until', '!', '{', '}', '(', ')', 'time', 'exec', 'command']);
const PLACEHOLDER = /^(?:-|n\/a|none|\u2014)$/i;
const UNIT_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)?$/;
const OUR_HOOK = new RegExp(`^(.*?)\\.claude/hooks/(?:${HARNESS_HOOKS.join('|')})\\.(?:mjs|cjs|js)$`);
// words before the command word that are not the command: reserved words and subshell or group marks
const LEADERS = new Set(['if', 'then', 'else', 'elif', 'do', 'while', 'until', '!', '{', '(']);
const ASSIGNMENT = /^[A-Za-z_]\w*=/;
// the repository top as Codex wiring writes it: `$(git rev-parse --show-toplevel)/` or its backtick form
const TOP_SUBST = /^(?:\$\(\s*git rev-parse --show-toplevel\s*\)|`\s*git rev-parse --show-toplevel\s*`)\/$/;
const VAR_LEAD = /^\$(?:\{[A-Za-z_]\w*\}|[A-Za-z_]\w*)\//;

const norm = (text) => String(text).replace(/\r\n?/g, '\n');
const byteOrder = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b));
const sortPaths = (list) => [...new Set(list)].sort(byteOrder);
const toPosix = (p) => p.split(sep).join('/');
const cmpBy = (...keys) => (a, b) => {
  for (const k of keys) {
    const x = a[k];
    const y = b[k];
    if (x === y) continue;
    if (typeof x === 'number' && typeof y === 'number') return x - y;
    return byteOrder(String(x ?? ''), String(y ?? ''));
  }
  return 0;
};

/** A repository-relative path that stays inside the repository, in POSIX form, or null. */
function safeRel(p) {
  if (typeof p !== 'string' || p === '' || isAbsolute(p) || p.includes('\0')) return null;
  const parts = p.replace(/\\/g, '/').split('/').filter((s) => s !== '' && s !== '.');
  if (!parts.length || parts.includes('..')) return null;
  return parts.join('/');
}

function lstatOf(file) {
  try {
    return lstatSync(file);
  } catch {
    return null;
  }
}

function readText(file) {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

/**
 * Every file under `top` (POSIX paths, relative): `.git` and `node_modules` left out at any depth, and
 * a nested checkout (a directory other than top holding a `.git` entry, e.g. a linked worktree) left
 * whole. A symbolic link is listed and never followed.
 */
export function walkFiles(top) {
  const out = [];
  const visit = (dir, rel) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (e.name === '.git' || e.name === 'node_modules') continue;
      const r = rel ? `${rel}/${e.name}` : e.name;
      const abs = join(dir, e.name);
      if (e.isDirectory()) {
        if (existsSync(join(abs, '.git'))) continue;
        visit(abs, r);
      } else if (e.isFile() || e.isSymbolicLink()) {
        out.push(r);
      }
    }
  };
  visit(top, '');
  return out.sort(byteOrder);
}

// ---- shell lines -------------------------------------------------------------------------------

/**
 * The simple commands of one shell line: [{start, end}] offsets into `line`, split on unquoted `&&`,
 * `||`, `;`, `|` and `&`, and cut at an unquoted `#` that starts a word.
 */
export function simpleCommands(line) {
  const out = [];
  let start = 0;
  let i = 0;
  let wordStart = true;
  const push = (end) => out.push({ start, end });
  while (i < line.length) {
    const c = line[i];
    if (c === "'") {
      const j = line.indexOf("'", i + 1);
      i = j < 0 ? line.length : j + 1;
      wordStart = false;
      continue;
    }
    if (c === '"') {
      i += 1;
      while (i < line.length && line[i] !== '"') i += line[i] === '\\' ? 2 : 1;
      i += 1;
      wordStart = false;
      continue;
    }
    if (c === '\\') {
      i += 2;
      wordStart = false;
      continue;
    }
    if (c === '#' && wordStart) {
      push(i);
      return out.filter((s) => line.slice(s.start, s.end).trim() !== '');
    }
    const two = line.slice(i, i + 2);
    if (two === '&&' || two === '||') {
      push(i);
      i += 2;
      start = i;
      wordStart = true;
      continue;
    }
    if (c === ';' || c === '|') {
      push(i);
      i += 1;
      start = i;
      wordStart = true;
      continue;
    }
    // `&` alone runs in the background; `>&`, `&>` and `<&` are redirections
    if (c === '&' && line[i - 1] !== '>' && line[i - 1] !== '<' && line[i + 1] !== '>') {
      push(i);
      i += 1;
      start = i;
      wordStart = true;
      continue;
    }
    wordStart = c === ' ' || c === '\t' || c === '(' || c === '{';
    i += 1;
  }
  push(line.length);
  return out.filter((s) => line.slice(s.start, s.end).trim() !== '');
}

/** Words of a simple command, quotes removed (a quoted word keeps its spaces). */
function words(text) {
  const out = [];
  let i = 0;
  while (i < text.length) {
    while (i < text.length && /\s/.test(text[i])) i += 1;
    if (i >= text.length) break;
    let w = '';
    while (i < text.length && !/\s/.test(text[i])) {
      const c = text[i];
      if (c === "'") {
        const j = text.indexOf("'", i + 1);
        const end = j < 0 ? text.length : j;
        w += text.slice(i + 1, end);
        i = end + 1;
      } else if (c === '"') {
        i += 1;
        while (i < text.length && text[i] !== '"') {
          if (text[i] === '\\' && i + 1 < text.length) i += 1;
          w += text[i];
          i += 1;
        }
        i += 1;
      } else if (c === '\\' && i + 1 < text.length) {
        w += text[i + 1];
        i += 2;
      } else {
        w += c;
        i += 1;
      }
    }
    out.push(w);
  }
  return out;
}

/** A simple command with its leading reserved words (`if`, `!`, `then`, ...) taken off: {cmd, words}. */
function bare(line, seg) {
  let text = line.slice(seg.start, seg.end);
  for (;;) {
    const m = /^\s*(\S+)(\s+|$)/.exec(text);
    if (!m || !RESERVED.has(m[1])) break;
    text = text.slice(m[0].length);
  }
  const cmd = text.trim().replace(/\s*[)}]+$/, '').trim();
  return { cmd, words: words(cmd) };
}

const isRedirect = (w) => /^(?:\d*|&)(?:>>?|>[&|]|<<<|<<?|<[&>])/.test(w);

/** The words that are arguments: assignments before the command and redirections (with their target) left out. */
function argv(ws) {
  const out = [];
  let i = 0;
  while (i < ws.length && /^[A-Za-z_]\w*=/.test(ws[i]) && !out.length) i += 1;
  for (; i < ws.length; i += 1) {
    const w = ws[i];
    if (isRedirect(w)) {
      if (/^(?:\d*|&)(?:>>?|<<?|>&|<&|&>)$/.test(w)) i += 1; // the target is the next word
      continue;
    }
    out.push(w);
  }
  return out;
}

const squash = (s) => String(s).trim().replace(/\s+/g, ' ');

/** Whether argv runs the full suite by T2's package-manager form: `<pm> test` or `<pm> run test`, flags only after. */
function pmTest(av) {
  if (!PMS.has(av[0])) return false;
  let rest;
  if (av[1] === 'test') rest = av.slice(2);
  else if (av[1] === 'run' && av[2] === 'test') rest = av.slice(3);
  else return false;
  return rest.every((w) => w.startsWith('-'));
}

/** T2 lines of a hook: [{line, cmd}], 1-based, each a simple command that runs the full suite. */
export function fullSuiteLines(text, fullCmds = []) {
  const gates = fullCmds.map(squash).filter(Boolean);
  const out = [];
  norm(text).split('\n').forEach((line, i) => {
    if (/^\s*#/.test(line)) return;
    const flat = squash(line);
    const seen = new Set();
    for (const g of gates) {
      // a gate command may itself hold `|` or `&&`: matched on the whole line, at word edges
      const at = flat.indexOf(g);
      const before = at > 0 ? flat[at - 1] : ' ';
      const after = flat[at + g.length] ?? ' ';
      if (at >= 0 && /[\s;&|(!{]/.test(before) && /[\s;&|)}]/.test(after) && !seen.has(g)) {
        seen.add(g);
        out.push({ line: i + 1, cmd: g });
      }
    }
    for (const seg of simpleCommands(line)) {
      const { cmd, words: ws } = bare(line, seg);
      if (!cmd || seen.has(squash(cmd))) continue;
      if (gates.includes(squash(cmd))) continue; // already listed above
      if (pmTest(argv(ws))) out.push({ line: i + 1, cmd });
    }
  });
  return out;
}

const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The words of a simple command for invokedFiles: quotes removed, a `$(...)`, `${...}` or backtick span
 * kept whole and verbatim, and an unquoted `(` or `)` outside those a word of its own. An unquoted
 * redirection operator is a word of its own too, with a file-descriptor number or `&` that is the whole
 * word before it (`2>`, `&>`), so `x.mjs>>log` is `x.mjs`, `>>`, `log` (F-2 round 3).
 */
function shellWords(text) {
  const out = [];
  let w = null;
  const add = (s) => {
    w = (w ?? '') + s;
  };
  const end = () => {
    if (w !== null) out.push(w);
    w = null;
  };
  // the index just past the span that opens at i: `$(...)`, `${...}` or a backtick pair
  const spanEnd = (i) => {
    if (text[i] === '`') {
      const j = text.indexOf('`', i + 1);
      return j < 0 ? text.length : j + 1;
    }
    const open = text[i + 1];
    const close = open === '(' ? ')' : '}';
    let depth = 0;
    let k = i + 1;
    while (k < text.length) {
      const c = text[k];
      if (c === "'") {
        const q = text.indexOf("'", k + 1);
        k = q < 0 ? text.length : q + 1;
        continue;
      }
      if (c === '"') {
        k += 1;
        while (k < text.length && text[k] !== '"') k += text[k] === '\\' ? 2 : 1;
        k += 1;
        continue;
      }
      if (c === '\\') {
        k += 2;
        continue;
      }
      if (c === open) depth += 1;
      else if (c === close) {
        depth -= 1;
        if (depth === 0) return k + 1;
      }
      k += 1;
    }
    return text.length;
  };
  const opensSpan = (i) => (text[i] === '$' && (text[i + 1] === '(' || text[i + 1] === '{')) || text[i] === '`';
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (/\s/.test(c)) {
      end();
      i += 1;
    } else if (c === "'") {
      const j = text.indexOf("'", i + 1);
      const e = j < 0 ? text.length : j;
      add(text.slice(i + 1, e));
      i = e + 1;
    } else if (c === '"') {
      i += 1;
      let s = '';
      while (i < text.length && text[i] !== '"') {
        if (opensSpan(i)) {
          const e = spanEnd(i);
          s += text.slice(i, e);
          i = e;
          continue;
        }
        if (text[i] === '\\' && i + 1 < text.length) i += 1;
        s += text[i];
        i += 1;
      }
      add(s);
      i += 1;
    } else if (c === '\\' && i + 1 < text.length) {
      add(text[i + 1]);
      i += 2;
    } else if (opensSpan(i)) {
      const e = spanEnd(i);
      add(text.slice(i, e));
      i = e;
    } else if (c === '(' || c === ')') {
      end();
      out.push(c);
      i += 1;
    } else if (c === '<' || c === '>') {
      const op = /^(?:>>|>[&|]|<<<|<<|<[&>]|[<>])/.exec(text.slice(i))[0];
      const fd = w !== null && /^(?:\d+|&)$/.test(w) ? w : '';
      if (!fd) end();
      w = null;
      out.push(fd + op);
      i += op.length;
    } else {
      add(c);
      i += 1;
    }
  }
  end();
  return out;
}

const REDIRECT_ALONE = /^(?:\d*|&)(?:>>?|>[&|]|<<<|<<?|<[&>])$/;

// F-4, F-5, F-17: per interpreter, the options that take the next word as their value, the options whose
// value is code or a module so that no file runs, and a subcommand that comes before the file. Node's and
// Bun's lists are from `node --help` (26) and `bun --help` (1.3); `--opt=value` is one word either way.
const ARG_OPTS = {
  node: {
    value: ['-r', '--require', '--import', '--loader', '--experimental-loader', '--title', '-C', '--conditions', '--env-file',
      '--env-file-if-exists', '--input-type', '--inspect-port', '--debug-port', '--redirect-warnings', '--disable-warning',
      '--disable-proto', '--dns-result-order', '--watch-path', '--watch-kill-signal', '--test-name-pattern', '--test-skip-pattern',
      '--test-reporter', '--test-reporter-destination', '--test-shard', '--test-concurrency', '--test-timeout',
      '--test-global-setup', '--test-coverage-include', '--test-coverage-exclude', '--diagnostic-dir', '--report-dir',
      '--report-directory', '--report-filename', '--report-signal', '--cpu-prof-dir', '--cpu-prof-name', '--cpu-prof-interval',
      '--heap-prof-dir', '--heap-prof-name', '--heap-prof-interval', '--heapsnapshot-signal', '--heapsnapshot-near-heap-limit',
      '--icu-data-dir', '--openssl-config', '--tls-cipher-list', '--tls-keylog', '--unhandled-rejections', '--secure-heap',
      '--secure-heap-min', '--localstorage-file', '--snapshot-blob', '--max-http-header-size', '--trace-event-categories',
      '--trace-event-file-pattern', '--allow-fs-read', '--allow-fs-write', '--experimental-config-file', '--use-largepages',
      '--v8-pool-size', '--process-timeout'],
    code: ['-e', '--eval', '-p', '--print', '-pe', '--run'],
  },
  bun: {
    value: ['-r', '--preload', '--require', '--import', '--cwd', '-c', '--config', '--env-file', '--port', '--conditions', '--title',
      '--shell', '-F', '--filter', '--install', '--console-depth', '--user-agent', '--elide-lines', '--dns-result-order',
      '--max-http-header-size', '--unhandled-rejections', '--cpu-prof-name', '--cpu-prof-dir', '--fetch-preconnect'],
    code: ['-e', '--eval', '-p', '--print'],
    sub: ['run'],
  },
  deno: { value: ['-c', '--config', '--import-map', '--lock', '--cert', '--location', '--seed'], code: [], sub: ['run'] },
  python: { value: ['-W', '-X', '--check-hash-based-pycs'], code: [] },
  sh: { value: ['-o', '+o', '-O', '+O'], code: [] },
  dot: { value: [], code: [] },
};
const SHELLS = new Set(['sh', 'bash', 'dash', 'zsh', 'ksh']);

/** The interpreter family of a command word (by its base name), or null when the word is the file. */
function familyOf(word) {
  const name = String(word).split('/').pop();
  if (name === 'node' || name === 'nodejs') return 'node';
  if (name === 'bun' || name === 'deno') return name;
  if (/^python(?:\d+(?:\.\d+)?)?$/.test(name)) return 'python';
  if (SHELLS.has(name)) return 'sh';
  if (name === '.' || name === 'source') return 'dot';
  return null;
}

/**
 * The files one simple command runs, quotes removed: none, one, or for `sh -c '<commands>'` those of each
 * command in the string (F-4, F-5, F-17). Leading reserved words, assignments and redirections are skipped,
 * then the wrappers exec, command, env (with its own assignments and options), time and nohup. The file is
 * the command word, or for an interpreter (node, bun, deno, python, sh and the other shells, `.`, source) its
 * first argument that is neither an option nor an option's value, after `run` for bun and deno. Code given
 * with -e, -p, --eval or python's -c and -m runs no file. A file only named as an argument
 * (`--exclude scripts/x.mjs`, `--title scripts/x.mjs`) is never the one run.
 */
export function invokedFiles(segmentText, depth = 0) {
  const ws = shellWords(String(segmentText));
  let i = 0;
  const options = (withArg) => {
    while (i < ws.length && /^-./.test(ws[i]) && ws[i] !== '--') i += withArg.includes(ws[i]) ? 2 : 1;
    if (ws[i] === '--') i += 1;
  };
  for (;;) {
    if (i >= ws.length) return [];
    const w = ws[i];
    if (LEADERS.has(w) || ASSIGNMENT.test(w)) i += 1;
    else if (isRedirect(w)) i += REDIRECT_ALONE.test(w) ? 2 : 1; // the target is the next word
    else if (w === 'exec') {
      i += 1;
      options(['-a']);
    } else if (w === 'command') {
      i += 1;
      if (ws[i] === '-v' || ws[i] === '-V') return []; // a lookup: nothing runs
      options([]);
    } else if (w === 'env') {
      i += 1;
      while (i < ws.length && ws[i] !== '--' && (ASSIGNMENT.test(ws[i]) || ws[i].startsWith('-'))) i += ['-u', '-C', '-S'].includes(ws[i]) ? 2 : 1;
      if (ws[i] === '--') i += 1;
    } else if (w === 'time') {
      i += 1;
      options([]);
    } else if (w === 'nohup') {
      i += 1;
      if (ws[i] === '--') i += 1;
    } else break;
  }
  const word = ws[i];
  if (word === ')' || word === '}') return [];
  const fam = familyOf(word);
  if (fam === null) return [word];
  const opts = ARG_OPTS[fam];
  // `sh -c '<commands>'`: the first argument is a command string, whose own commands run files
  let commandString = false;
  let subSeen = false;
  const found = (a) => {
    if (!commandString) return [a];
    if (depth >= 3) return [];
    return simpleCommands(a).flatMap((seg) => invokedFiles(a.slice(seg.start, seg.end), depth + 1));
  };
  for (i += 1; i < ws.length; i += 1) {
    const a = ws[i];
    if (a === ')' || a === '}') return [];
    if (isRedirect(a)) {
      if (REDIRECT_ALONE.test(a)) i += 1;
      continue;
    }
    if (a === '--') return i + 1 < ws.length ? found(ws[i + 1]) : [];
    const isOption = (a.startsWith('-') && a !== '-') || (fam === 'sh' && /^\+./.test(a));
    if (isOption) {
      // `--opt=value` is one word: its value is never the next one; `--eval=<code>` is code all the same
      const eq = a.startsWith('--') ? a.indexOf('=') : -1;
      if (opts.code.includes(eq > 0 ? a.slice(0, eq) : a)) return [];
      if (fam === 'python' && /^-[A-Za-z]*[cm]/.test(a) && !/^-[WX]/.test(a)) return [];
      if (fam === 'sh' && /^-[A-Za-z]*c[A-Za-z]*$/.test(a)) commandString = true;
      else if (opts.value.includes(a)) i += 1;
      continue;
    }
    if (!subSeen && opts.sub && opts.sub.includes(a)) {
      subSeen = true;
      continue;
    }
    return found(a);
  }
  return [];
}

/** The index just past a `$(...)` that starts `w`, or -1. */
function substEnd(w) {
  if (!w.startsWith('$(')) return -1;
  let depth = 0;
  for (let k = 1; k < w.length; k += 1) {
    if (w[k] === '(') depth += 1;
    else if (w[k] === ')') {
      depth -= 1;
      if (depth === 0) return k + 1;
    }
  }
  return -1;
}

/**
 * Lines of a hook that run a provided file: [{line, cmd}], 1-based. A line counts only when a provided
 * path is the file one of its simple commands runs (invokedFiles, F-4), at a path edge: bare, `./`, behind
 * a variable (`$ROOT/`, `${ROOT}/`, `"$ROOT"/`), a command substitution (`$(git rev-parse
 * --show-toplevel)/`) or the repository's absolute path `top`, as given or its realpath (F-14); never
 * behind another directory name. A provided file in the hook's own directory also counts by its base name
 * after `$(dirname "$0")/`, `${0%/*}/` or a variable.
 */
export function guardCallLines(text, provided, hooksDir, top = null) {
  const tops = topsOf(top);
  const set = new Set(provided);
  const bases = new Set();
  if (hooksDir) {
    for (const p of provided) {
      if (p.startsWith(`${hooksDir}/`) && !p.slice(hooksDir.length + 1).includes('/')) bases.add(p.slice(hooksDir.length + 1));
    }
  }
  const runs = (w) => {
    if (set.has(w) || (w.startsWith('./') && set.has(w.slice(2)))) return true;
    const v = VAR_LEAD.exec(w);
    if (v && set.has(w.slice(v[0].length))) return true;
    const s = substEnd(w);
    const afterSubst = s > 0 && w[s] === '/' ? w.slice(s + 1) : null;
    if (afterSubst !== null && set.has(afterSubst)) return true;
    for (const t of tops) if (t && w.startsWith(`${t}/`) && set.has(w.slice(t.length + 1))) return true;
    let base = null;
    if (v) base = w.slice(v[0].length);
    else if (afterSubst !== null) base = afterSubst;
    else if (w.startsWith('${0%/*}/')) base = w.slice('${0%/*}/'.length);
    return base !== null && bases.has(base);
  };
  const out = [];
  norm(text).split('\n').forEach((line, i) => {
    if (/^\s*#/.test(line)) return;
    for (const seg of simpleCommands(line)) {
      if (invokedFiles(line.slice(seg.start, seg.end)).some(runs)) out.push({ line: i + 1, cmd: bare(line, seg).cmd });
    }
  });
  return out;
}

/** The repository top as given and its realpath, posix, without a trailing slash; [] for none. */
function topsOf(top) {
  if (!top) return [];
  const out = [toPosix(String(top)).replace(/\/+$/, '')];
  try {
    out.push(toPosix(realpathSync(top)).replace(/\/+$/, ''));
  } catch {
    // a top that is not there has no realpath
  }
  return [...new Set(out.filter(Boolean))];
}

/**
 * The provided paths `cmd` names anywhere at a path edge (bare, `./`, a variable, `$(...)`, or the
 * repository's absolute path `top` as given or its realpath), in the order of `provided`. For gate
 * commands (F-2), where any use of a file that is deleted is a dead reference.
 */
export function pathRefs(cmd, provided, top = null) {
  const atTop = topsOf(top).map((t) => `|${escapeRe(t)}/`).join('');
  // a redirection attached to the path (`<x.mjs`, `x.mjs>log`) is an edge too (F-2 round 3)
  const lead = `(?:^|[\\s"'=(<>])(?:\\./|\\$\\{?[A-Za-z_]\\w*\\}?"?/|\\$\\([^)]*\\)"?/${atTop})?`;
  const tail = '(?=$|[\\s"\';&|)<>])';
  return [...new Set(provided)].filter((p) => new RegExp(`${lead}${escapeRe(p)}${tail}`).test(String(cmd)));
}

// F-16: a simple command that starts (after reserved words, a subshell mark and plain assignments) with
// `node scripts/<x>.mjs` or `node ./scripts/<x>.mjs`; the only form DEC-33 rewrites. A redirection may
// follow the path with no space (F-2 round 3).
const NODE_SCRIPT_START = /^(\s*(?:(?:if|then|else|elif|do|while|until|!|\{)\s+|\(\s*)*(?:[A-Za-z_]\w*=[^\s'"`$();&|<>]*\s+)*)node\s+((?:\.\/)?scripts\/([^/\s'"`$;&|()<>]+)\.mjs)(?=$|[\s)<>])/;

// DEC-37 (T7): a test file a command names: a path-like word ending .test.<ext> or .spec.<ext>, a glob too
const TEST_WORD = /(?:^|[\s"'=<>])((?:\.\/)?[^\s"'`;&|()<>$]+\.(?:test|spec)\.[cm]?[jt]sx?)(?=$|[\s"';&|<>])/g;
// DEC-38: a test file by its name
export const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
const globRe = (pat) => new RegExp(`^${pat.split('').map((c) => (c === '*' ? '[^/]*' : c === '?' ? '[^/]' : escapeRe(c))).join('')}$`);
// a run-counted floor: `--min N` or `--min=N`
const MIN_FLOOR = /(?:^|\s)--min(?:=|\s+)(\d+)(?=\s|$)/g;

/**
 * What a test-file word runs, given the harness self-tests `self` (DEC-38: every test file the manifest lists,
 * the provided copies among them): 'self' (one of them, or a glob, `*` or `?` in its last part, that matches
 * one and no other file in that directory of `top`), 'mixed' (such a glob that also matches files the
 * manifest does not list: `others`) or 'product' (anything else; a plain name is its own `others`).
 * `files`: the self-tests it runs.
 */
function testWordKind(word, self, top) {
  const w = word.replace(/^\.\//, '');
  if (!/[*?[]/.test(w)) return self.has(w) ? { kind: 'self', files: [w], others: [] } : { kind: 'product', files: [], others: [w] };
  const cut = w.lastIndexOf('/');
  const dir = cut < 0 ? '' : w.slice(0, cut);
  const product = { kind: 'product', files: [], others: [] };
  if (/[*?[]/.test(dir) || w.includes('[')) return product;
  const re = globRe(w.slice(cut + 1));
  const inDir = (p) => (cut < 0 ? !p.includes('/') : p.startsWith(`${dir}/`) && !p.slice(dir.length + 1).includes('/'));
  const listed = [...self].filter((p) => inDir(p) && re.test(p.slice(cut + 1)));
  if (!listed.length) return product;
  if (!top) return { kind: 'self', files: listed, others: [] };
  let names = [];
  try { names = readdirSync(join(top, dir)); } catch { names = []; }
  const hits = names.filter((n) => re.test(n)).map((n) => (dir ? `${dir}/${n}` : n));
  const others = hits.filter((p) => !self.has(p)).sort(byteOrder);
  return { kind: others.length ? 'mixed' : 'self', files: hits.filter((p) => self.has(p)), others };
}

// a command that only sets up the shell for the next one: left alone it runs no test
const SETUP_ONLY = /^\s*(?:(?:cd|pushd|popd|export|unset|set|source|\.|umask|ulimit|alias|shopt|true|:)(?=\s|$)|(?:[A-Za-z_]\w*=\S*\s*)+$)/;
const PRODUCT_GATE = 'move those to a product gate with a recounted --min, then run harness migrate again (T7)';

// what dropped pipelines ran: their self-test files and the sum of their run-counted floors (null: none)
function counted(els) {
  const files = new Set(els.flatMap((e) => e.files));
  const mins = els.flatMap((e) => [...e.text.matchAll(MIN_FLOOR)].map((m) => Number(m[1])));
  return { files: files.size, tests: mins.length ? mins.reduce((a, b) => a + b, 0) : null };
}

/**
 * DEC-37 (T7): a gate's harness self-tests. Its pipelines (simple commands joined by `|`) split on `&&`,
 * `||`, `;` and `&`; a pipeline is a self-test when every test file it names is one (and it names one).
 * -> null (no self-test named) | {drop: {files, tests}} (only self-tests) | {keep, parts: [{text, files,
 * tests}]} (the product pipelines, joined by ` && `, and the dropped ones) | {block: why} (mixed: one glob or
 * one command that also runs test files the manifest does not list, not a plain && list, or nothing left
 * but shell setup).
 */
function selfTests(cmd, self, top) {
  const segs = simpleCommands(cmd);
  if (!segs.length) return null;
  const els = [];
  for (let i = 0; i < segs.length; i += 1) {
    const sep = i ? cmd.slice(segs[i - 1].end, segs[i].start).trim() : null;
    if (sep === '|' && els.length) els[els.length - 1].end = segs[i].end;
    else els.push({ start: segs[i].start, end: segs[i].end, sep });
  }
  let named = false;
  let glob = null;
  let one = null;
  for (const e of els) {
    e.text = cmd.slice(e.start, e.end).trim();
    const kinds = [...e.text.matchAll(TEST_WORD)].map((m) => ({ word: m[1], ...testWordKind(m[1], self, top) }));
    e.files = kinds.flatMap((k) => k.files);
    e.self = kinds.length > 0 && kinds.every((k) => k.kind === 'self');
    const g = kinds.find((k) => k.kind === 'mixed');
    if (g && !glob) glob = g;
    e.mixed = Boolean(g) || (!e.self && kinds.some((k) => k.kind === 'self'));
    if (e.mixed && !g && !one) one = kinds.filter((k) => k.kind === 'product').flatMap((k) => k.others);
    named = named || kinds.some((k) => k.kind !== 'product');
  }
  if (!named) return null;
  if (els.every((e) => e.self)) return { drop: counted(els) };
  if (glob) {
    return { block: `runs harness self-tests and test files the manifest does not list through one glob ${glob.word} (${glob.others.join(', ')}): ${PRODUCT_GATE}` };
  }
  if (one && one.length) {
    return { block: `runs harness self-tests and test files the manifest does not list in one command (${sortPaths(one).join(', ')}): ${PRODUCT_GATE}` };
  }
  const kept = els.filter((e) => !e.self);
  const plain = !/[()`\n]/.test(cmd) && els.slice(1).every((e) => e.sep === '&&')
    && cmd.slice(0, els[0].start).trim() === '' && cmd.slice(els[els.length - 1].end).trim() === '';
  if (!plain || els.some((e) => e.mixed) || kept.every((e) => SETUP_ONLY.test(e.text))) {
    return { block: 'runs harness self-tests beside other commands and does not split on &&: split it by hand (T7)' };
  }
  return { keep: kept.map((e) => e.text).join(' && '), parts: els.filter((e) => e.self).map((e) => ({ text: e.text, ...counted([e]) })) };
}

/**
 * DEC-37, DEC-38: the report line of one drop: `MIGRATE gates DROP <name> [part <text>] (harness self-test,
 * T7): <k> test file(s), <N> tests`, N the run-counted --min it ran, or `tests not counted` without one.
 */
export function dropLine(d) {
  const one = (s) => String(s).replace(/\r?\n/g, '\\n');
  const head = `MIGRATE gates DROP ${one(d.gate)}${d.part === null ? '' : ` part ${one(d.part)}`} (harness self-test, T7)`;
  if (!Number.isInteger(d.files)) return head;
  return `${head}: ${d.files} test file${d.files === 1 ? '' : 's'}, ${d.tests === null ? 'tests not counted' : `${d.tests} tests`}`;
}

/**
 * F-2 (DEC-33): the carried gates with each simple command that starts with `node scripts/<x>.mjs` or
 * `node ./scripts/<x>.mjs`, where that is a provided copy of a script the runtime ships
 * (`<runtimeDir>/templates/scripts/<x>.mjs`), rewritten to `harness run <x>` (F-16: never the same text as
 * an argument or inside quotes). Any other provided path a gate still names, the repository's absolute path
 * `top` included, blocks: migrate deletes it.
 * DEC-37 (T7): first, a gate that runs only harness self-tests is dropped; a mixed gate that is a plain &&
 * list keeps its product part; any other mixed gate blocks. DEC-38: the self-tests are `selfTestList` (the
 * files plan's selfTests: every test file the manifest lists), else the provided test copies.
 * -> {gates, rewrites: [{gate, from, to}], blocked, drops: [{gate, part: null | text, files, tests}]}. The
 * input is not changed.
 */
export function planGates(gates, provided, runtimeDir, top = null, selfTestList = null) {
  const rewrites = [];
  const blocked = [];
  const drops = [];
  if (!Array.isArray(gates)) return { gates, rewrites, blocked, drops };
  const prov = sortPaths(Array.isArray(provided) ? provided : []);
  const self = new Set(Array.isArray(selfTestList) ? selfTestList : prov.filter((p) => TEST_FILE.test(p)));
  const scripts = [];
  for (const p of prov) {
    const m = /^scripts\/([^/]+)\.mjs$/.exec(p);
    if (!m || !runtimeDir) continue;
    const st = lstatOf(join(runtimeDir, 'templates', 'scripts', `${m[1]}.mjs`));
    if (st && st.isFile()) scripts.push(m[1]);
  }
  const DROPPED = Symbol('dropped');
  const out = gates.map((g0) => {
    if (!g0 || typeof g0 !== 'object' || typeof g0.cmd !== 'string') return g0;
    let g = g0;
    const t7 = selfTests(g.cmd, self, top);
    if (t7?.drop) {
      drops.push({ gate: g.name, part: null, ...t7.drop });
      return DROPPED;
    }
    if (t7?.block) {
      blocked.push(`gate ${g.name} ${t7.block}`);
      return g;
    }
    if (t7) {
      for (const part of t7.parts) drops.push({ gate: g.name, part: part.text, files: part.files, tests: part.tests });
      g = { ...g, cmd: t7.keep };
    }
    const hits = [];
    for (const seg of simpleCommands(g.cmd)) {
      const m = NODE_SCRIPT_START.exec(g.cmd.slice(seg.start, seg.end));
      if (m && scripts.includes(m[3])) hits.push({ start: seg.start + m[1].length, end: seg.start + m[0].length, from: `node ${m[2]}`, x: m[3] });
    }
    const seen = new Set();
    for (const h of hits) {
      if (seen.has(h.from)) continue;
      seen.add(h.from);
      rewrites.push({ gate: g.name, from: h.from, to: `harness run ${h.x}` });
    }
    let cmd = g.cmd;
    for (const h of [...hits].reverse()) cmd = `${cmd.slice(0, h.start)}harness run ${h.x}${cmd.slice(h.end)}`;
    for (const p of pathRefs(cmd, prov, top)) blocked.push(`gate ${g.name} runs ${p}, a harness file migrate deletes`);
    return cmd === g.cmd ? g : { ...g, cmd };
  });
  return { gates: out.filter((g) => g !== DROPPED), rewrites, blocked, drops };
}

// ---- settings ----------------------------------------------------------------------------------

/**
 * Whether a hook command runs one of the five harness hooks under the project's `.claude/hooks/` (N7):
 * the path bare or relative (`./`), behind any project-dir variable (`$CLAUDE_PROJECT_DIR`,
 * `${ZCODE_PROJECT_DIR}`), the Codex `$(git rev-parse --show-toplevel)/` or the repository's absolute
 * path, quoted or not. A path under the home
 * directory (`~/`, `$HOME/`) is the owner's own hook and stays.
 */
export function isHarnessHookCommand(command, top = null) {
  const text = String(command);
  for (const seg of simpleCommands(text)) {
    // F-5: only a file a simple command runs counts; a hook path named as an argument is the owner's
    for (const w of invokedFiles(text.slice(seg.start, seg.end))) {
      const m = OUR_HOOK.exec(w);
      if (!m) continue;
      const prefix = m[1];
      if (prefix === '' || prefix === './') return true;
      if (/^\$(?:\{[A-Za-z_]\w*\}|[A-Za-z_]\w*)\/$/.test(prefix) && !/^\$\{?HOME\}?\/$/.test(prefix)) return true;
      if (TOP_SUBST.test(prefix)) return true;
      if (top && (prefix === `${top}/` || prefix === `${toPosix(top)}/`)) return true;
    }
  }
  return false;
}

/** Each hook command of a settings object: [{event, command}]. `hooks.events` (ZCode) or `hooks` (Claude Code, Codex). */
function hookCommands(obj) {
  const root = obj && typeof obj === 'object' ? obj.hooks : null;
  if (!root || typeof root !== 'object' || Array.isArray(root)) return [];
  const events = root.events && typeof root.events === 'object' && !Array.isArray(root.events) ? root.events : root;
  const out = [];
  for (const [event, groups] of Object.entries(events)) {
    if (!Array.isArray(groups)) continue;
    for (const g of groups) {
      if (!g || typeof g !== 'object') continue;
      const list = Array.isArray(g.hooks) ? g.hooks : [g];
      for (const h of list) if (h && typeof h.command === 'string') out.push({ event, command: h.command });
    }
  }
  return out;
}

// ---- registry and state files --------------------------------------------------------------------

const cellsOf = (line) => (/^\s*\|/.test(line) ? line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim()) : null);
const isSep = (line) => /^\s*\|[\s:|-]*-[\s:|-]*$/.test(line);
const trimCell = (v) => String(v ?? '').replace(/^[\s`]+|[\s`]+$/g, '');

/** The table between `<!-- harness:<name> -->` and its end marker, read as session-resume reads it. */
function section(text, name) {
  const lines = norm(text).split('\n');
  const begin = lines.findIndex((l) => l.includes(`<!-- harness:${name} -->`));
  const end = lines.findIndex((l, i) => i > begin && l.includes(`<!-- /harness:${name} -->`));
  if (begin < 0 || end < 0) return null;
  const above = begin >= 2 && isSep(lines[begin - 1]) && cellsOf(lines[begin - 2]) ? lines[begin - 2] : null;
  const body = lines.slice(begin + 1, end).filter((l) => cellsOf(l));
  const at = body.findIndex((l, i) => i + 1 < body.length && isSep(body[i + 1]));
  const header = at >= 0 ? body[at] : above;
  const rows = body.filter((l, i) => i !== at && !isSep(l)).map(cellsOf);
  return { header: header ? cellsOf(header).map((c) => trimCell(c).toLowerCase()) : null, rows };
}

function cellBy(header, cells, ...names) {
  const i = header.findIndex((h) => names.some((n) => h === n || h.startsWith(`${n} `)));
  return i >= 0 ? trimCell(cells[i]) : '';
}

const finished = (v) => /^(?:done|dropped)\b/i.test(String(v ?? '').trim());

/**
 * The registry's rows in flight: the active table's rows numbered 1 or more, then the parked table's
 * rows, each left out when its Step or Status cell says done or dropped. [{unit, branch, worktree, state}]
 * plus `problems` for a table with no header row.
 */
export function rowsInFlight(text) {
  const rows = [];
  const problems = [];
  const active = section(text, 'active');
  for (const cells of active?.rows ?? []) {
    if (!/^[1-9][0-9]*$/.test((cells[0] ?? '').replace(/\s/g, ''))) continue;
    if (!active.header) {
      problems.push('registry: the active table has no header row; its held rows cannot be read');
      break;
    }
    rows.push({ header: active.header, cells });
  }
  const parked = section(text, 'parked');
  if (parked && parked.rows.length && !parked.header) problems.push('registry: the parked table has no header row');
  for (const cells of parked?.header ? parked.rows : []) rows.push({ header: parked.header, cells });
  const out = [];
  for (const { header, cells } of rows) {
    const unit = cellBy(header, cells, 'unit', 'task');
    if (!unit || PLACEHOLDER.test(unit)) continue;
    if (finished(cellBy(header, cells, 'step')) || finished(cellBy(header, cells, 'status'))) continue;
    const branch = cellBy(header, cells, 'branch');
    const wt = cellBy(header, cells, 'worktree').split(/\s/)[0].split('\u00b7')[0];
    out.push({
      unit,
      branch: branch && !PLACEHOLDER.test(branch) ? branch : null,
      worktree: wt && !PLACEHOLDER.test(wt) ? wt : '',
      state: cellBy(header, cells, 'state', 'state file'),
    });
  }
  return { rows: out, problems };
}

/** The first `Grant:` header line's value of a state file (before its first `##`), or null. */
export function stateGrant(text) {
  for (const line of norm(text).split('\n')) {
    if (/^##\s/.test(line)) break;
    const m = /^\s*Grant:(.*)$/.exec(line);
    if (m) return m[1].trim() || null;
  }
  return null;
}

// ---- the plan ------------------------------------------------------------------------------------

// git's environment for a read of `top`: no GIT_DIR, GIT_INDEX_FILE or other repository override
function gitEnv() {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (!k.startsWith('GIT_') || /^GIT_CONFIG_(GLOBAL|NOSYSTEM|SYSTEM)$/.test(k) || k === 'GIT_CEILING_DIRECTORIES') env[k] = v;
  }
  return env;
}

function gitHooksPath(top) {
  const r = spawnSync('git', ['-C', top, 'config', '--get', 'core.hooksPath'], {
    env: gitEnv(), encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (r.error || r.status !== 0) return null;
  const v = r.stdout.trim();
  return v || null;
}

/** The files git would commit or does track (ignored files left out), or null outside a repository. */
function gitListed(top) {
  const r = spawnSync('git', ['-C', top, 'ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    env: gitEnv(), encoding: 'utf8', timeout: 30000, maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (r.error || r.status !== 0) return null;
  return new Set(r.stdout.split('\0').filter(Boolean));
}

// DEC-38 (T7): what a kept module imports by a relative path
const MODULE_FILE = /\.(?:[cm]?js|jsx|[cm]?ts|tsx)$/;
const MAX_MODULE_BYTES = 2 * 1024 * 1024;
const IMPORT_SPEC = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)(['"])(\.\.?\/[^'"\n]*)\1/g;
const RESOLVE_TAILS = ['', '.mjs', '.js', '.cjs', '.ts', '.mts', '.cts', '/index.mjs', '/index.js'];

/** The repository paths a module's relative imports may name, in order (inside top only). */
function importTargets(file, text) {
  const out = [];
  for (const m of text.matchAll(IMPORT_SPEC)) {
    const p = posix.normalize(posix.join(posix.dirname(file), m[2]));
    if (p === '..' || p.startsWith('../') || p === '.') continue;
    out.push(RESOLVE_TAILS.map((t) => `${p}${t}`));
  }
  return out;
}

/**
 * DEC-38 (c): the kept files that import a file migrate deletes. A manifest-listed test of such a file goes
 * with it (to a fixed point: a listed test of a deleted test goes too); any other kept file blocks. Only
 * files git lists (tracked, or untracked and not ignored) are read, or every kept file outside a repository.
 * -> {deletedTests: [{path, copy}], blocks: [text]}
 */
function deadImports(top, kept, provided, listedTests) {
  const listed = gitListed(top);
  const scan = kept.filter((f) => MODULE_FILE.test(f) && (listed === null || listed.has(f)));
  const targets = new Map();
  for (const f of scan) {
    const st = lstatOf(join(top, f));
    if (!st || !st.isFile() || st.size > MAX_MODULE_BYTES) continue;
    const text = readText(join(top, f));
    if (text === null) continue;
    const t = importTargets(f, text);
    if (t.length) targets.set(f, t);
  }
  const dead = new Set(provided);
  const hit = (f) => {
    for (const cands of targets.get(f) ?? []) {
      const p = cands.find((c) => dead.has(c));
      if (p !== undefined) return p;
    }
    return null;
  };
  const deletedTests = [];
  for (let changed = true; changed;) {
    changed = false;
    for (const f of targets.keys()) {
      if (dead.has(f) || !listedTests.has(f)) continue;
      const copy = hit(f);
      if (copy === null) continue;
      deletedTests.push({ path: f, copy });
      dead.add(f);
      changed = true;
    }
  }
  const blocks = [];
  for (const f of targets.keys()) {
    if (dead.has(f)) continue;
    const p = hit(f);
    if (p !== null) blocks.push(`kept ${f} imports ${p}, a harness file migrate deletes`);
  }
  return { deletedTests: deletedTests.sort(cmpBy('path')), blocks };
}

/** The hooks directory relative to top, from core.hooksPath (or `.githooks` when unset and present). */
function hooksDirOf(top, hooksPath, blocked) {
  if (hooksPath === null) {
    const st = lstatOf(join(top, '.githooks'));
    return st && st.isDirectory() ? '.githooks' : null;
  }
  let p = hooksPath.replace(/\/+$/, '');
  if (p.startsWith('~')) {
    blocked.push(`core.hooksPath is outside the repository: ${hooksPath}`);
    return null;
  }
  if (isAbsolute(p)) {
    let realTop = top;
    let realP = p;
    try { realTop = realpathSync(top); } catch { /* keep */ }
    try { realP = realpathSync(p); } catch { /* keep */ }
    const rel = relative(realTop, realP);
    if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) {
      blocked.push(`core.hooksPath is outside the repository: ${hooksPath}`);
      return null;
    }
    p = toPosix(rel);
  }
  const rel = safeRel(p);
  if (rel === null) {
    blocked.push(`core.hooksPath is outside the repository: ${hooksPath}`);
    return null;
  }
  const st = lstatOf(join(top, rel));
  return st && st.isDirectory() ? rel : null;
}

/** The merge blocks' line ranges (0-based, exclusive of the markers) in a text. */
function mergeBlockLines(lines) {
  const inside = new Set();
  let open = -1;
  lines.forEach((l, i) => {
    if (l.trim() === '<!-- harness:begin merge -->' && open < 0) open = i;
    else if (l.trim() === '<!-- harness:end merge -->' && open >= 0) {
      for (let k = open + 1; k < i; k += 1) inside.add(k);
      open = -1;
    }
  });
  return inside;
}

/**
 * The files plan (see 05b): { hooksPath, provided, missing, kept, ownHooks, settings, grants, heldRows,
 * gitignore, upstreamNotes, deletedTests, selfTests, blocked }. All paths relative to top, lists sorted in
 * byte order. Reads only. DEC-38: selfTests, every test file the manifest lists (the harness self-tests a
 * gate may run); deletedTests, the listed tests of a deleted copy, deleted with it.
 */
export function planFiles({ top, manifest, history, gates = [], registry = '.claude/registry.md', stateDir = null }) {
  const blocked = [];
  const entries = Array.isArray(manifest?.entries) ? manifest.entries : [];
  if (!Array.isArray(manifest?.entries)) blocked.push('manifest has no entries list');

  // provided and missing
  const provided = [];
  const missing = [];
  for (const e of entries) {
    if (!e || typeof e.template !== 'string' || e.block !== undefined) continue;
    const rel = safeRel(e.path);
    if (rel === null) {
      blocked.push(`manifest path outside the repository: ${String(e.path)}`);
      continue;
    }
    if (rel === UPSTREAM_NOTES) continue; // never deleted: migrate keeps it, or creates it when missing
    const st = lstatOf(join(top, rel));
    if (st && !st.isDirectory()) provided.push(rel);
    else missing.push(rel);
  }
  const providedSet = new Set(provided);
  const selfTests = sortPaths([...new Set(entries.map((e) => (e && typeof e.path === 'string' ? safeRel(e.path) : null))
    .filter((p) => p !== null && TEST_FILE.test(p)))]);

  // kept, less the listed tests of a deleted copy (DEC-38)
  const all = walkFiles(top);
  const notKept = new Set([...providedSet, MANIFEST_PATH, ZCODE_CONFIG]);
  const dead = deadImports(top, all.filter((f) => !notKept.has(f)), provided, new Set(selfTests));
  blocked.push(...dead.blocks);
  for (const d of dead.deletedTests) notKept.add(d.path);
  const kept = all.filter((f) => !notKept.has(f));

  // own git hooks
  const hooksPath = gitHooksPath(top);
  const hooksDir = hooksDirOf(top, hooksPath, blocked);
  // the ORIGINAL carried gate commands, before planGates rewrites them (F-2): an own hook still holds the old text
  const fullCmds = (gates || []).filter((g) => g && g.mode === 'full' && typeof g.cmd === 'string').map((g) => g.cmd);
  const ownHooks = [];
  if (hooksDir !== null) {
    const sorted = [...providedSet].sort(byteOrder);
    for (const ent of readdirSync(join(top, hooksDir), { withFileTypes: true })) {
      if (!(ent.isFile() || ent.isSymbolicLink()) || ent.name.endsWith('.sample')) continue;
      const path = `${hooksDir}/${ent.name}`;
      if (providedSet.has(path)) continue;
      const text = readText(join(top, path)) ?? '';
      const stub = STUB_HOOKS.includes(ent.name);
      const movesTo = stub ? `.githooks/${ent.name}.local` : null;
      // F-1: the move never writes over the owner's file; any entry there blocks
      if (movesTo && lstatOf(join(top, movesTo))) {
        blocked.push(`own hook ${path} and ${movesTo} both exist: fold one into the other by hand (the stub runs only ${movesTo}), then run harness migrate again`);
      }
      ownHooks.push({
        name: ent.name, path, stubPath: stub, movesTo,
        fullSuite: fullSuiteLines(text, fullCmds),
        guardCalls: guardCallLines(text, sorted, hooksDir, top),
      });
    }
    ownHooks.sort(cmpBy('path'));
  }

  // settings
  const remove = [];
  const keep = [];
  for (const file of SETTINGS_FILES) {
    const text = readText(join(top, file));
    if (text === null) continue;
    let obj;
    try {
      obj = JSON.parse(text);
    } catch {
      blocked.push(`invalid JSON ${file}`);
      continue;
    }
    const seen = new Set();
    for (const { event, command } of hookCommands(obj)) {
      const key = `${event}\0${command}`;
      if (seen.has(key)) continue;
      seen.add(key);
      (isHarnessHookCommand(command, top) ? remove : keep).push({ file, event, command });
    }
  }
  remove.sort(cmpBy('file', 'event', 'command'));
  keep.sort(cmpBy('file', 'event', 'command'));

  // rows in flight
  const heldRows = [];
  const regRel = safeRel(registry);
  const regText = regRel === null ? null : readText(join(top, regRel));
  if (regText !== null) {
    const { rows, problems } = rowsInFlight(regText);
    blocked.push(...problems);
    const keptSet = new Set(all);
    for (const row of rows) {
      let stateFile = null;
      if (UNIT_ID.test(row.unit) && !row.unit.includes('..')) {
        const wt = row.worktree && row.worktree !== 'main' && row.worktree !== '.' ? safeRel(row.worktree) : '';
        const base = wt ? `${wt}/` : '';
        const candidates = [];
        const named = row.state ? safeRel(row.state) : null;
        if (named) candidates.push(named);
        if (stateDir) candidates.push(`${base}${safeRel(stateDir) ?? ''}/${row.unit}.state.md`.replace(/^\//, ''));
        else candidates.push(`${base}${DEFAULT_STATE_DIR}/${row.unit}.state.md`);
        stateFile = candidates.find((c) => {
          const st = lstatOf(join(top, c));
          return st && st.isFile();
        }) ?? null;
        if (stateFile === null && !stateDir) {
          // the bound STATE_DIR is unknown: one file of that name anywhere in the tree
          const name = `${row.unit}.state.md`;
          const hits = [...keptSet].filter((f) => f === name || f.endsWith(`/${name}`));
          if (hits.length === 1) stateFile = hits[0];
        }
      }
      const text = stateFile === null ? null : readText(join(top, stateFile));
      heldRows.push({ unit: row.unit, branch: row.branch, stateFile, grant: text === null ? null : stateGrant(text) });
    }
    heldRows.sort(cmpBy('unit', 'branch'));
  }

  // grants
  const defaults = new Set(grantsPresentIn(history, 10, 13).map((t) => normalizeGrant(t)));
  const v14 = normalizeGrant(V14_GRANT);
  const stateFiles = new Set(heldRows.map((r) => r.stateFile).filter(Boolean));
  const grantFiles = sortPaths([...kept.filter((f) => f.endsWith('.md')), ...stateFiles]);
  const grants = [];
  for (const file of grantFiles) {
    const st = lstatOf(join(top, file));
    if (!st || !st.isFile()) continue;
    const text = readText(join(top, file));
    if (text === null) continue;
    const lines = norm(text).split('\n');
    const inMerge = mergeBlockLines(lines);
    const held = stateFiles.has(file);
    lines.forEach((line, i) => {
      const g = grantOf(line);
      if (g === null) return;
      const eligible = held || inMerge.has(i);
      const action = eligible && g !== v14 && defaults.has(g) ? 'REWRITE' : 'KEEP';
      grants.push({ file, line: i + 1, text: line, action });
    });
  }

  // .gitignore
  const gi = readText(join(top, '.gitignore'));
  const hasDaily = gi !== null && norm(gi).split('\n').some((l) => /^\/?\.agents\/harness\/daily\/?$/.test(l.trim()));

  // the upstream notes file: anything at the path counts as there; only a regular file may stand there
  const notesSt = lstatOf(join(top, UPSTREAM_NOTES));
  if (notesSt && !notesSt.isFile()) blocked.push(`${UPSTREAM_NOTES} is not a regular file`);

  return {
    hooksPath,
    provided: sortPaths(provided),
    missing: sortPaths(missing),
    kept,
    ownHooks,
    settings: { remove, keep },
    grants,
    heldRows,
    gitignore: { file: '.gitignore', hasDaily },
    upstreamNotes: { file: UPSTREAM_NOTES, exists: notesSt !== null },
    deletedTests: dead.deletedTests,
    selfTests,
    blocked: [...new Set(blocked)].sort(byteOrder),
  };
}
