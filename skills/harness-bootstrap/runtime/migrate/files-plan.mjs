// harness-bootstrap migrate: the files half of the dry-run plan. It says which copied harness files the
// runtime now provides, which files stay, the project's own git hooks (N8, T2), the project-level hook
// entries in settings files (N7), the Grant: lines (DEC-16), the registry rows in flight and the
// .gitignore daily line and the upstream notes file, and (DEC-38) the kept files that import a copy it
// deletes. DEC-39: core.hooksPath is the own .githooks (absolute or relative) or husky's .husky/_, and a
// linked worktree takes the migration from its main checkout. DEC-53/DEC-56 (A1): with core.hooksPath unset,
// every hook git runs from the common dir's hooks is carried into .githooks as a forwarder. It only reads: its
// spawns are `git -C <top> config --get core.hooksPath`, `git -C <top> ls-files -z --cached --others
// --exclude-standard` and, with core.hooksPath unset, `git rev-parse --path-format=absolute --git-path hooks` at top.
import { spawnSync } from 'node:child_process';
import { accessSync, constants as fsConstants, existsSync, lstatSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { basename, dirname, isAbsolute, join, posix, relative, sep } from 'node:path';
import { oneLine } from './bindings-plan.mjs';
import { holder } from './held.mjs';
import { grantOf, grantsPresentIn, normalizeGrant } from './history.mjs';
import { parseArgs as countedArgs } from '../../templates/scripts/lib/run-counted-core.mjs';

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

// The index just past the span that opens at i: `$(...)`, `${...}` or a backtick pair.
function spanEndIn(text, i) {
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
}

const opensSpanIn = (text, i) => (text[i] === '$' && (text[i + 1] === '(' || text[i + 1] === '{')) || text[i] === '`';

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
  const spanEnd = (i) => spanEndIn(text, i);
  const opensSpan = (i) => opensSpanIn(text, i);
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
/**
 * The index of a simple command's command word in its shell words: leading reserved words, assignments and
 * redirections are skipped, then the wrappers exec, command, env (with its own assignments and options),
 * time and nohup. ws.length when there is none, or for `command -v` (a lookup: nothing runs).
 */
function commandWordAt(ws) {
  let i = 0;
  const options = (withArg) => {
    while (i < ws.length && /^-./.test(ws[i]) && ws[i] !== '--') i += withArg.includes(ws[i]) ? 2 : 1;
    if (ws[i] === '--') i += 1;
  };
  for (;;) {
    if (i >= ws.length) return ws.length;
    const w = ws[i];
    if (LEADERS.has(w) || ASSIGNMENT.test(w)) i += 1;
    else if (isRedirect(w)) i += REDIRECT_ALONE.test(w) ? 2 : 1; // the target is the next word
    else if (w === 'exec') {
      i += 1;
      options(['-a']);
    } else if (w === 'command') {
      i += 1;
      if (ws[i] === '-v' || ws[i] === '-V') return ws.length;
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
    } else return i;
  }
}

export function invokedFiles(segmentText, depth = 0) {
  const ws = shellWords(String(segmentText));
  let i = commandWordAt(ws);
  if (i >= ws.length) return [];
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

// F-16: a simple command that starts (after reserved words, a subshell mark and assignments) with
// `node scripts/<x>.mjs` or `node ./scripts/<x>.mjs`; the only form DEC-33 rewrites. A redirection may
// follow the path with no space (F-2 round 3). DEC-39: an assignment's value is bare, '...', "..." with
// plain $VAR or ${VAR} only, or a bare $VAR or ${VAR}; a command substitution never matches.
const SHELL_VAR = String.raw`\$(?:[A-Za-z_]\w*|\{[A-Za-z_]\w*\})`;
const ENV_VALUE = String.raw`(?:[^\s'"\`$\\();&|<>]|'[^']*'|"(?:[^"\\\`$]|\\.|${SHELL_VAR})*"|${SHELL_VAR})*`;
const COMMAND_PREFIX = String.raw`(\s*(?:(?:if|then|else|elif|do|while|until|!|\{)\s+|\(\s*)*(?:[A-Za-z_]\w*=${ENV_VALUE}\s+)*)`;
const NODE_SCRIPT_START = new RegExp(String.raw`^${COMMAND_PREFIX}node\s+((?:\.\/)?scripts\/([^/\s'"\`$;&|()<>]+)\.mjs)(?=$|[\s)<>])`);
const NODE_START = new RegExp(String.raw`^${COMMAND_PREFIX}(?=node\s)`);

/**
 * The words of a simple command with their offsets, [{start, end, plain}]: `plain` when the word has no
 * quote, escape, `$` or backtick in it. An unquoted `(`, `)`, `<` or `>` ends a word and is a word of its own.
 */
function wordSpans(text) {
  const out = [];
  let i = 0;
  while (i < text.length) {
    if (/\s/.test(text[i])) {
      i += 1;
      continue;
    }
    const start = i;
    if ('()<>'.includes(text[i])) {
      i += 1;
      out.push({ start, end: i, plain: false });
      continue;
    }
    let plain = true;
    while (i < text.length && !/\s/.test(text[i]) && !'()<>'.includes(text[i])) {
      const c = text[i];
      if (c === "'") {
        const j = text.indexOf("'", i + 1);
        i = j < 0 ? text.length : j + 1;
      } else if (c === '"') {
        i += 1;
        while (i < text.length && text[i] !== '"') i = opensSpanIn(text, i) ? spanEndIn(text, i) : i + (text[i] === '\\' ? 2 : 1);
        i += 1;
      } else if (c === '\\') {
        i += 2;
      } else if (opensSpanIn(text, i)) {
        i = spanEndIn(text, i);
      } else {
        i += 1;
        if (c !== '$') continue;
      }
      plain = false;
    }
    out.push({ start, end: Math.min(i, text.length), plain });
  }
  return out;
}

/**
 * F (v14 dry run): `node scripts/<x>.mjs`, `<x>` one of `scripts`, as the command a node wrapper runs after
 * its unquoted `--` word (`node scripts/gate-scope.mjs apps/web -- node scripts/run-counted.mjs ...`),
 * wrapper after wrapper, in a simple command `text` that starts with `node <file>`. The wrapper runs the
 * command through PATH, where `harness gates` puts `<HARNESS_HOME>/bin` first. The first command is
 * NODE_SCRIPT_START's. -> [{start, end, from, x}], offsets into `text`.
 */
function wrappedScripts(text, scripts) {
  const pre = NODE_START.exec(text);
  if (!pre) return [];
  const w = wordSpans(text).filter((s) => s.start >= pre[1].length);
  const word = (k) => (w[k] && w[k].plain ? text.slice(w[k].start, w[k].end) : null);
  const nodeFile = (k) => {
    const t = word(k);
    return t !== null && !t.startsWith('-') && /\.(?:mjs|cjs|js)$/.test(t);
  };
  const hits = [];
  let k = 0;
  while (word(k) === 'node' && nodeFile(k + 1)) {
    const m = k > 0 ? /^(?:\.\/)?scripts\/([^/]+)\.mjs$/.exec(word(k + 1)) : null;
    if (m && scripts.includes(m[1])) hits.push({ start: w[k].start, end: w[k + 1].end, from: `node ${word(k + 1)}`, x: m[1] });
    let j = k + 2;
    while (j < w.length && word(j) !== '--') j += 1;
    k = j + 1;
  }
  return hits;
}

// DEC-38: a test file by its name
export const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
const HAS_GLOB = /[*?[]/;
const globRe = (pat) => new RegExp(`^${pat.split('').map((c) => (c === '*' ? '[^/]*' : c === '?' ? '[^/]' : escapeRe(c))).join('')}$`);

/**
 * What a test-file word runs (`rel`: its path from top), given the harness self-tests `self` (DEC-38: every
 * test file the manifest lists, the provided copies among them): 'self' (one of them, or a glob, `*` or `?`
 * in its last part, that matches one and no other file in that directory of `top`), 'mixed' (such a glob
 * that also matches files the manifest does not list: `others`) or 'product' (anything else; it is its own
 * `others`). `files`: the self-tests it runs.
 */
function testWordKind(rel, self, top) {
  if (!HAS_GLOB.test(rel)) return self.has(rel) ? { kind: 'self', files: [rel], others: [] } : { kind: 'product', files: [], others: [rel] };
  const cut = rel.lastIndexOf('/');
  const dir = cut < 0 ? '' : rel.slice(0, cut);
  const product = { kind: 'product', files: [], others: [rel] };
  if (HAS_GLOB.test(dir) || rel.includes('[')) return product;
  const re = globRe(rel.slice(cut + 1));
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

// ---- DEC-41: the one gate form migrate drops ------------------------------------------------------

// a word of the plain form: bare, or wholly in '...' or "...", over these characters only (no $, `, \, ~,
// brace, bracket, space, ; & | ( ) < > #): what the shell passes on as written, a * or ? glob aside
const PLAIN_WORD = /^(?:[A-Za-z0-9_@%+=:,./*?-]+|'[A-Za-z0-9_@%+=:,./*?-]*'|"[A-Za-z0-9_@%+=:,./*?-]*")$/;
const PLAIN_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
// F-40: the only names an assignment of the plain form sets: none of them changes what node loads or runs
const SAFE_ASSIGNMENT = /^(?:NO_COLOR|FORCE_COLOR|CI|TZ|LANG|LC_[A-Z]+|TERM)=/;
const RUN_COUNTED = /^(?:\.\/)?scripts\/run-counted\.mjs$/;
// the node --test options the plain form takes; none of them loads a module
const TEST_FLAGS = new Set(['--test', '--test-only', '--test-force-exit', '--test-update-snapshots', '--experimental-test-coverage', '--experimental-test-snapshots', '--experimental-test-module-mocks']);
const TEST_VALUE_FLAGS = new Set([
  '--test-reporter', '--test-reporter-destination', '--test-name-pattern', '--test-skip-pattern', '--test-concurrency',
  '--test-timeout', '--test-shard', '--test-isolation', '--experimental-test-isolation', '--test-coverage-include',
  '--test-coverage-exclude', '--test-coverage-branches', '--test-coverage-functions', '--test-coverage-lines',
]);
// --test-reporter by name only: a path there is a module node loads
const BUILTIN_REPORTERS = new Set(['spec', 'tap', 'dot', 'junit', 'lcov']);
const PRODUCT_GATE = 'move those to a product gate with a recounted --min, then run harness migrate again (T7)';
const NOT_PLAIN = 'outside the one form migrate drops (node --test <self-tests>, alone or after node scripts/run-counted.mjs --kind node --min <n> --): rewrite it to that form or move the self-tests out of it, then run harness migrate again (T7)';

/** A path from top with no symlink on the way: its real path is itself (a path that does not exist has nothing to follow). */
function unlinked(top, rel) {
  if (!top || rel === '') return true;
  const abs = join(top, rel);
  if (!lstatOf(abs)) return true;
  try {
    return toPosix(relative(realpathSync.native(top), realpathSync.native(abs))) === rel;
  } catch {
    return false;
  }
}

/** The paths from top of the entries of `dir` whose name a `*`/`?` glob matches (dot files too). */
function globMatches(top, dir, pat) {
  const re = globRe(pat);
  let names = [];
  try { names = readdirSync(join(top, dir)); } catch { names = []; }
  return names.filter((n) => re.test(n)).map((n) => (dir ? `${dir}/${n}` : n));
}

/**
 * DEC-41: `cmd` as the one plain form, or null when it is not: optional bare env assignments (F-40: of the
 * SAFE_ASSIGNMENT names only), then `node`,
 * then optionally `scripts/run-counted.mjs` (or `./`) with `--kind node` and `--min N` only, `--` and `node`
 * again; then `--test` with the TEST_FLAGS options, then at least one operand: a path from top (`./` allowed,
 * no `..`, not absolute, no symlink on the way) or a `*`/`?` glob in its last part only, no file it matches
 * a symlink (F-41).
 * -> {operands: [{word, rel, glob}], min: N | null}
 */
function plainForm(cmd, top) {
  const raw = String(cmd).trim().split(/[ \t]+/);
  if (!raw.length || raw[0] === '' || !raw.every((w) => PLAIN_WORD.test(w))) return null;
  const w = raw.map((x) => (x[0] === "'" || x[0] === '"' ? x.slice(1, -1) : x));
  let i = 0;
  while (i < w.length && PLAIN_ASSIGNMENT.test(w[i]) && raw[i] === w[i]) {
    if (!SAFE_ASSIGNMENT.test(w[i])) return null;
    i += 1;
  }
  if (w[i] !== 'node') return null;
  i += 1;
  let min = null;
  if (RUN_COUNTED.test(w[i] ?? '')) {
    i += 1;
    while (i < w.length && w[i] !== '--') {
      if (w[i] === '--kind' && w[i + 1] === 'node') i += 2;
      else if (w[i] === '--kind=node') i += 1;
      else if (w[i] === '--min' && /^\d+$/.test(w[i + 1] ?? '')) { min = Number(w[i + 1]); i += 2; }
      else if (/^--min=\d+$/.test(w[i])) { min = Number(w[i].slice(6)); i += 1; }
      else return null;
    }
    if (w[i] !== '--' || w[i + 1] !== 'node') return null;
    i += 2;
  }
  let test = false;
  while (i < w.length && w[i].startsWith('-')) {
    const a = w[i];
    const eq = a.indexOf('=');
    const name = eq < 0 ? a : a.slice(0, eq);
    if (TEST_FLAGS.has(a)) {
      if (a === '--test') test = true;
      i += 1;
      continue;
    }
    if (!TEST_VALUE_FLAGS.has(name)) return null;
    const value = eq < 0 ? w[i + 1] : a.slice(eq + 1);
    if (value === undefined || value === '' || (eq < 0 && value.startsWith('-'))) return null;
    if (name === '--test-reporter' && !BUILTIN_REPORTERS.has(value)) return null;
    i += eq < 0 ? 2 : 1;
  }
  if (!test || i >= w.length) return null;
  const operands = [];
  for (const word of w.slice(i)) {
    if (word.startsWith('-')) return null;
    const rel = word.replace(/^(?:\.\/)+/, '').replace(/\/+$/, '');
    if (rel === '' || isAbsolute(rel) || rel.split('/').some((s) => s === '..' || s === '.' || s === '')) return null;
    const glob = HAS_GLOB.test(rel);
    const cut = rel.lastIndexOf('/');
    const dir = cut < 0 ? '' : rel.slice(0, cut);
    if (glob && (HAS_GLOB.test(dir) || rel.includes('**'))) return null;
    if (!unlinked(top, glob ? dir : rel)) return null;
    // F-41: and no file the glob matches is a symbolic link
    if (glob && top && globMatches(top, dir, rel.slice(cut + 1)).some((p) => !unlinked(top, p))) return null;
    operands.push({ word, rel, glob });
  }
  return { operands, min };
}

// a glob as a regular expression source: * ? [..] and one level of {a,b}, each within one path part, and
// with `paths` a `**` part for any number of parts; a word without them matches itself only; null when a
// [ or { is never closed
function globSource(glob, paths = false) {
  let out = '';
  for (let k = 0; k < glob.length; k += 1) {
    const c = glob[k];
    if (paths && c === '*' && glob[k + 1] === '*' && (k === 0 || glob[k - 1] === '/') && (k + 2 === glob.length || glob[k + 2] === '/')) {
      out += k + 2 === glob.length ? '.*' : '(?:[^/]+/)*';
      k += 2;
    } else if (c === '*') out += '[^/]*';
    else if (c === '?') out += '[^/]';
    else if (c === '[') {
      const end = glob.indexOf(']', k + 2);
      if (end < 0) return null;
      out += `[${glob.slice(k + 1, end).replace(/^!/, '^').replace(/[\\\]]/g, '\\$&')}]`;
      k = end;
    } else if (c === '{') {
      const end = glob.indexOf('}', k + 1);
      if (end < 0) return null;
      out += `(?:${glob.slice(k + 1, end).split(',').map(escapeRe).join('|')})`;
      k = end;
    } else out += escapeRe(c);
  }
  return out;
}

// the repository path `rel` (posix) really is, through any symlink, or null when it is not there or leaves the repository
function realRel(top, rel) {
  try {
    const r = toPosix(relative(realpathSync.native(top), realpathSync.native(join(top, ...rel.split('/')))));
    return r === '' || r === '..' || r.startsWith('../') || isAbsolute(r) ? null : r;
  } catch {
    return null;
  }
}

// a regular expression for `src` (globSource), or null when it does not compile
function regexOf(src) {
  try {
    return new RegExp(src);
  } catch {
    return null;
  }
}

// the parts a word leads with that name no repository directory: `.`, `..`, an empty part (an absolute
// path) and any part with `$`, `~` or a backtick (a variable, a home or a substitution)
const UNSEEN_PART = (s) => s === '' || s === '.' || s === '..' || /[$~`]/.test(s);
// J (DEC-83): a glob names a file only when a literal character besides `.` and `/` survives once its
// metacharacters go: `*.test.mjs` and `run-*.mjs` do; `*`, `*[!0-9]*` and a case pattern's `*)` never do
const LITERAL_NAME = (glob) => /[^./]/.test(glob.replace(/\[.[^\]]*\]|[*?{},]/g, ''));

/**
 * DEC-41, J: the words of `cmd` that name a harness self-test. A word with no slash names one by its file
 * name, or as a glob over file names; a word with a directory part names one only as its whole repository
 * path, or as a glob over whole paths (`scripts/lib/*.test.mjs` does, `src/*` and `packages/ui/*` never do);
 * behind parts migrate cannot place (UNSEEN_PART: `$ROOT/`, `$(..)/`, `/abs/`, `../`) it names one by the
 * trailing parts it shows. A glob with no literal part (LITERAL_NAME: `*`, `$TMP/*`) names none. With `top`,
 * the word's longest literal leading part that is a symlink in the repository is read at its real path too
 * (F-37: `links/self.test.mjs` linking to a self-test names it). B-1: a word is read against every literal
 * directory the command moves to or names as a base (`cd scripts &&`, `--dir scripts`) too, and with `top`, a
 * literal path that is no repository file, read from the top or from any of those directories, names a self-test it
 * is a whole-part suffix of (fails closed).
 */
const BASE_WORDS = new Set(['cd', 'pushd', '--dir', '--root', '--cwd', '--prefix', '-C']);
function selfTestNames(cmd, self, top = null) {
  const paths = [...self];
  const names = paths.map((p) => p.slice(p.lastIndexOf('/') + 1));
  const out = [];
  const words = String(cmd).split(/[\s'"`;&|()<>=]+/);
  const bases = [];
  for (let k = 0; k + 1 < words.length; k += 1) {
    if (!BASE_WORDS.has(words[k])) continue;
    const d = words[k + 1].replace(/\/+$/, '').replace(/^(?:\.\/)+/, '');
    if (d && !d.split('/').some((x) => UNSEEN_PART(x) || /[*?[{]/.test(x)) && !bases.includes(d)) bases.push(d);
  }
  for (const word of words) {
    if (!word || out.includes(word)) continue;
    let w = word.replace(/\/+$/, '');
    while (w.startsWith('./')) w = w.slice(2);
    if (w === '') continue;
    const parts = w.split('/');
    if (parts.length === 1) {
      if (!LITERAL_NAME(w)) continue;
      const src = globSource(w);
      const re = src === null ? null : regexOf(`^${src}$`);
      if (names.includes(w) || (re && names.some((n) => re.test(n)))) out.push(word);
      continue;
    }
    let k = 0;
    while (k < parts.length - 1 && UNSEEN_PART(parts[k])) k += 1;
    const rest = parts.slice(k).join('/');
    if (!LITERAL_NAME(rest)) continue;
    const forms = [rest, ...(k === 0 ? bases.map((d) => posix.normalize(`${d}/${rest}`)).filter((f) => !f.startsWith('../')) : [])];
    const literal = !/[*?[{]/.test(rest);
    const suffix = k > 0 || (top !== null && literal && !forms.some((f) => existsSync(join(top, ...f.split('/')))));
    if (top !== null && k === 0) {
      const meta = parts.findIndex((x) => /[*?[{]/.test(x));
      for (let d = meta < 0 ? parts.length : meta; d >= 1; d -= 1) {
        const real = realRel(top, parts.slice(0, d).join('/'));
        if (real === null) continue;
        const alt = [real, ...parts.slice(d)].join('/');
        if (alt !== rest) forms.push(alt);
        break;
      }
    }
    const hit = forms.some((f, n) => {
      const tail = n === 0 && suffix;
      const src = globSource(f, true);
      const re = src === null ? null : regexOf(tail ? `(?:^|/)${src}$` : `^${src}$`);
      return re ? paths.some((x) => re.test(x)) : paths.some((x) => x === f || (tail && x.endsWith(`/${f}`)));
    });
    if (hit) out.push(word);
  }
  return out;
}

/**
 * DEC-37, DEC-41 (T7): a gate's harness self-tests. Only the plain form (plainForm) drops, when every operand
 * is a self-test or a glob over self-tests only; a plain form that also runs other test files, a directory or
 * a glob over other files blocks, naming them; any other command that names a self-test blocks, naming the fix.
 * -> null (it runs no self-test) | {drop: {files, tests}} | {block: why}.
 */
function selfTests(cmd, self, top) {
  const plain = plainForm(cmd, top);
  if (plain) {
    const files = new Set();
    const others = [];
    for (const o of plain.operands) {
      const k = o.glob ? testWordKind(o.rel, self, top) : self.has(o.rel) ? { kind: 'self', files: [o.rel] } : { kind: 'product' };
      if (k.kind === 'mixed') return { block: `runs harness self-tests and test files the manifest does not list through one glob ${o.word} (${k.others.join(', ')}): ${PRODUCT_GATE}` };
      if (k.kind === 'self') for (const f of k.files) files.add(f);
      else others.push(o.word);
    }
    if (!files.size) return null;
    if (others.length) return { block: `runs harness self-tests and test files the manifest does not list in one command (${sortPaths(others).join(', ')}): ${PRODUCT_GATE}` };
    return { drop: { files: files.size, tests: plain.min } };
  }
  const named = selfTestNames(cmd, self, top);
  return named.length ? { block: `names harness self-tests (${named.join(', ')}) ${NOT_PLAIN}` } : null;
}

/**
 * DEC-37, DEC-38: the report line of one drop: `MIGRATE gates DROP <name> [part <text>] (harness self-test,
 * T7): <k> test file(s), <N> tests`, N the run-counted --min it ran, or `tests not counted` without one.
 */
export function dropLine(d) {
  const one = oneLine; // B-5: every line break and control character escaped
  const head = `MIGRATE gates DROP ${one(d.gate)}${d.part === null ? '' : ` part ${one(d.part)}`} (harness self-test, T7)`;
  if (!Number.isInteger(d.files)) return head;
  return `${head}: ${d.files} test file${d.files === 1 ? '' : 's'}, ${d.tests === null ? 'tests not counted' : `${d.tests} tests`}`;
}

/**
 * F-2 (DEC-33): the carried gates with each simple command that starts with `node scripts/<x>.mjs` or
 * `node ./scripts/<x>.mjs`, where that is a provided copy of a script the runtime ships
 * (`<runtimeDir>/templates/scripts/<x>.mjs`), rewritten to `harness run <x>` (F-16: never the same text as
 * an argument or inside quotes), and so is the command a node wrapper runs after its `--` (wrappedScripts).
 * Any other provided path a gate still names, the repository's absolute path
 * `top` included, blocks: migrate deletes it.
 * DEC-37, DEC-41 (T7): first, a gate that runs only harness self-tests in the one plain form is dropped
 * whole; any other gate that names a self-test blocks (selfTests). DEC-38: the self-tests are `selfTestList`
 * (the files plan's selfTests: every test file the manifest lists), else the provided test copies.
 * M (DEC-83), P (DEC-84): fails, the gate lines the runtime would fail on every run: a run-counted call its
 * parseArgs refuses (countedRefusals), a deleted test or a directory migrate empties of `provided` and `deletedTests` (deadWords).
 * -> {gates, rewrites: [{gate, from, to}], blocked, fails, drops: [{gate, part: null, files, tests}]} (a part drop
 * from a plan made before DEC-41 still formats). The input is not changed.
 */
export function planGates(gates, provided, runtimeDir, top = null, selfTestList = null, deletedTests = null) {
  const rewrites = [];
  const blocked = [];
  const drops = [];
  if (!Array.isArray(gates)) return { gates, rewrites, blocked, fails: [], drops };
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
  const fails = [];
  const provSet = new Set(prov);
  const dead = new Set([...prov, ...(Array.isArray(deletedTests) ? deletedTests : [])]);
  let tracked;
  const trackedFiles = () => (tracked === undefined ? (tracked = top ? gitTracked(top) : null) : tracked);
  const out = gates.map((g) => {
    if (!g || typeof g !== 'object' || typeof g.cmd !== 'string') return g;
    const t7 = selfTests(g.cmd, self, top);
    if (t7?.drop) {
      drops.push({ gate: g.name, part: null, ...t7.drop });
      return DROPPED;
    }
    if (t7?.block) {
      blocked.push(`gate ${g.name} ${t7.block}`);
      return g;
    }
    const hits = [];
    for (const seg of simpleCommands(g.cmd)) {
      const text = g.cmd.slice(seg.start, seg.end);
      const m = NODE_SCRIPT_START.exec(text);
      if (m && scripts.includes(m[3])) hits.push({ start: seg.start + m[1].length, end: seg.start + m[0].length, from: `node ${m[2]}`, x: m[3] });
      for (const h of wrappedScripts(text, scripts)) hits.push({ ...h, start: seg.start + h.start, end: seg.start + h.end });
    }
    const seen = new Set();
    for (const h of hits) {
      if (seen.has(h.from)) continue;
      seen.add(h.from);
      rewrites.push({ gate: g.name, from: h.from, to: `harness run ${h.x}` });
    }
    let cmd = g.cmd;
    for (const h of [...hits].reverse()) cmd = `${cmd.slice(0, h.start)}harness run ${h.x}${cmd.slice(h.end)}`;
    for (const p of pathRefs(cmd, prov, top)) {
      // DEC-39: the block names the fix the install's own session applies
      const s = /^scripts\/([^/]+)\.mjs$/.exec(p);
      const fix = s && scripts.includes(s[1]) ? `rewrite it on harness run ${s[1]} or drop it` : 'drop it or rewrite it on a harness command';
      blocked.push(`gate ${g.name} runs ${p}, a harness file migrate deletes: ${fix}, then run harness migrate again`);
    }
    // M (DEC-83): a run-counted call the runtime refuses fails the gate on every run after the apply
    for (const why of countedRefusals(cmd)) fails.push(`${g.name} runs run-counted with options the runtime refuses: ${why}: change the gate's line in .agents/harness.json`);
    // P (DEC-84): a deleted test, or a directory migrate empties (ESLint's "No files matching the pattern")
    for (const d of dead.size ? deadWords(cmd, dead, provSet, top, trackedFiles()) : []) fails.push(`${g.name} names ${d.path}, which migrate ${d.how}: drop it from the gate's line in .agents/harness.json`);
    // DEC-95: a test the gate runs that is not in the tree at all (deleted before the plan)
    for (const p of missingNodeTests(cmd, top)) if (!dead.has(p)) fails.push(`${g.name} runs ${p} under node --test, which is not in the tree: drop it from the gate's line (recount its --min) or drop the gate, in .agents/harness.json`);
    return cmd === g.cmd ? g : { ...g, cmd };
  });
  return { gates: out.filter((g) => g !== DROPPED), rewrites, blocked, fails, drops };
}

// M: options and command start, before a run-counted call's words
const PREFIX_ONLY = new RegExp(`^${COMMAND_PREFIX}`);

/**
 * M (DEC-83): the usage errors the runtime's own run-counted (run-counted-core.mjs parseArgs) gives each
 * `harness run run-counted` call of `cmd`, at a simple command's start or right after a wrapper's `--`. Its
 * options are the plain words up to its `--`, and the plain words after it stand for the command; a call
 * with any other word among its options is not read.
 */
function countedRefusals(cmd) {
  const out = [];
  for (const seg of simpleCommands(cmd)) {
    const text = cmd.slice(seg.start, seg.end);
    const pre = PREFIX_ONLY.exec(text)[1].length;
    const w = wordSpans(text).filter((s) => s.start >= pre);
    const word = (k) => (w[k] && w[k].plain ? text.slice(w[k].start, w[k].end) : null);
    for (let i = 0; i + 2 < w.length; i += 1) {
      if ((i > 0 && word(i - 1) !== '--') || word(i) !== 'harness' || word(i + 1) !== 'run' || word(i + 2) !== 'run-counted') continue;
      let j = i + 3;
      while (j < w.length && word(j) !== null && word(j) !== '--') j += 1;
      if (j < w.length && word(j) === null) continue;
      const opts = w.slice(i + 3, j).map((_, k) => word(i + 3 + k));
      const rest = w.slice(j + 1).map((_, k) => word(j + 1 + k)).filter((x) => x !== null);
      try {
        countedArgs(j < w.length ? [...opts, '--', ...(rest.length || j + 1 >= w.length ? rest : ['command'])] : opts);
      } catch (e) {
        out.push(String(e && e.message));
      }
    }
  }
  return [...new Set(out)];
}

/** The files git tracks (no untracked file: a CI checkout has none), or null outside a repository. */
function gitTracked(top) {
  const r = spawnSync('git', ['-C', top, 'ls-files', '-z', '--cached'], {
    env: gitEnv(), encoding: 'utf8', timeout: 30000, maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (r.error || r.status !== 0) return null;
  return r.stdout.split('\0').filter(Boolean);
}

/**
 * P (DEC-84): what `cmd` names as a plain repository-relative word (`p`, `./p`, `p/`) that migrate takes away,
 * in the order named: a file of `dead` that is not in `prov` (a provided copy is pathRefs' block), or a
 * directory whose tracked files are every one in `dead`. -> [{path, how: 'deletes' | 'empties'}]
 */
/**
 * DEC-95: the test files a gate runs under `node --test` that are not in the working tree (a test a pre-step
 * deleted before the plan, which deadWords never sees), so the gate fails on every run. Read: a plain relative
 * word with a .js, .cjs, .mjs, .ts, .cts, .mts, .jsx or .tsx extension after `node <options> --test <options>`,
 * where node starts the simple command (after any assignments) or follows a wrapper's `--`. A gate that changes
 * directory (`cd`, `pushd`) is not read. -> [path], each once, in order.
 */
export function missingNodeTests(cmd, top) {
  if (!top || typeof cmd !== 'string') return [];
  const segs = simpleCommands(cmd).map((s) => cmd.slice(s.start, s.end));
  if (segs.some((t) => /^\s*(?:cd|pushd)(?:\s|$)/.test(t))) return [];
  const out = [];
  for (const text of segs) {
    const words = wordSpans(text).map((s) => ({ w: text.slice(s.start, s.end), plain: s.plain }));
    const at = words.findIndex((x, k) => x.plain && /^(?:[^\s]*\/)?node$/.test(x.w)
      && (words[k - 1]?.w === '--' || words.slice(0, k).every((y) => y.plain && /^[A-Za-z_][A-Za-z0-9_]*=/.test(y.w))));
    if (at < 0) continue;
    let i = at + 1;
    let test = false;
    for (; i < words.length && words[i].w.startsWith('-'); i += 1) if (words[i].w === '--test') test = true;
    if (!test) continue;
    for (; i < words.length; i += 1) {
      const { w, plain } = words[i];
      if (!plain || w.startsWith('-') || /[*?[\]{}$`]/.test(w) || !/\.(?:[cm]?[jt]s|[jt]sx)$/.test(w)) continue;
      const rel = safeRel(w);
      if (rel === null || out.includes(rel) || lstatOf(join(top, rel))) continue;
      out.push(rel);
    }
  }
  return out;
}

function deadWords(cmd, dead, prov, top, tracked) {
  if (!top) return [];
  const out = [];
  const seen = new Set();
  for (const seg of simpleCommands(cmd)) {
    const text = cmd.slice(seg.start, seg.end);
    for (const s of wordSpans(text)) {
      const w = text.slice(s.start, s.end);
      if (!s.plain || w.startsWith('-')) continue;
      const rel = safeRel(w.replace(/\/+$/, ''));
      if (rel === null || seen.has(rel)) continue;
      seen.add(rel);
      if (dead.has(rel)) {
        if (!prov.has(rel)) out.push({ path: rel, how: 'deletes' });
        continue;
      }
      if (!Array.isArray(tracked)) continue;
      const st = lstatOf(join(top, rel));
      if (!st || !st.isDirectory()) continue;
      const under = tracked.filter((f) => f.startsWith(`${rel}/`));
      if (under.length && under.every((f) => dead.has(f))) out.push({ path: rel, how: 'empties' });
    }
  }
  return out;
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
const TS_MODULE = /\.(?:[cm]?ts|tsx)$/;
// F-29: a module up to this size is read; a bigger one blocks (DEC-41: what it imports is unknown)
export const MAX_MODULE_BYTES = 64 * 1024 * 1024;
// F-43: the words that take a specifier, then spaces and comments, then a quoted literal or a template
// literal that starts like a relative path (`./`, `../`, `.` or `..` alone, or a backslash escape); `require(`
// also stands for `module.require(` and `import.meta.require(`; `new URL(<literal>, import.meta.url)` reads a
// path next to the module (a test that spawns or reads a harness file through fileURLToPath)
const IMPORT_GAP = String.raw`(?:\s|\/\*[\s\S]*?\*\/|\/\/[^\n]*\n)*`;
const IMPORT_SPEC = new RegExp(
  String.raw`(?:\bfrom|\bimport\s*\(|\bimport|\brequire\s*\(|\brequire\.resolve\s*\(|\bimport\.meta\.resolve\s*\(|\bnew\s+URL\s*\()`
  + IMPORT_GAP
  + String.raw`(?:(['"])((?:\.\.?[\/\\]|\\)[^'"\n]*|\.\.?)\1|` + '`' + String.raw`((?:\.\.?[\/\\]|\\)[^` + '`' + String.raw`]*|\.\.?)` + '`)',
  'g',
);
// F-44: what follows a `new URL(` literal for it to name a path next to the module
const URL_BASE = new RegExp(String.raw`^${IMPORT_GAP},${IMPORT_GAP}import\.meta\.url${IMPORT_GAP}\)`);
// DEC-41 (c): every tail a specifier may leave off, in Node (CommonJS and ESM) and TypeScript, any order
const TAILS = [
  '', '.js', '.mjs', '.cjs', '.jsx', '.json', '.node', '.ts', '.tsx', '.d.ts', '.mts', '.cts',
  '/index.js', '/index.mjs', '/index.cjs', '/index.jsx', '/index.json', '/index.node', '/index.ts', '/index.tsx', '/index.d.ts',
];

/**
 * F-26: the file a repository path names, through any symbolic link: its real path (native, so in the case
 * on disk) from top's real path, null when that is outside top, undefined when it is no file. Cached by path.
 */
function realFile(top, realTop, rel, cache) {
  if (cache.has(rel)) return cache.get(rel);
  let out;
  try {
    const abs = join(top, rel);
    if (statSync(abs).isFile()) {
      const r = toPosix(relative(realTop, realpathSync.native(abs)));
      out = r && r !== '..' && !r.startsWith('../') && !isAbsolute(r) ? r : null;
    }
  } catch {
    out = undefined;
  }
  cache.set(rel, out);
  return out;
}

/** A directory's package.json main, as a path from top, or null. */
function packageMain(top, dir) {
  const text = readText(join(top, dir, 'package.json'));
  if (text === null) return null;
  try {
    const main = JSON.parse(text)?.main;
    if (typeof main !== 'string' || !main) return null;
    const p = posix.normalize(posix.join(dir, main));
    return p === '.' || p === '..' || p.startsWith('../') ? null : p.replace(/\/+$/, '');
  } catch {
    return null;
  }
}

/**
 * DEC-41 (c): the repository files a relative import may resolve to. `certain`: the one file it resolves
 * to, known for sure: no `?query` or `#hash`, an explicit extension, that exact path a regular file reached
 * through no symbolic link and in the case on disk, and (a TypeScript importer of `.js`, `.mjs` or `.cjs`)
 * no TypeScript source of the same stem. Else `may`: every file an extension, an index file, a
 * package.json main, a TypeScript source or a symbolic link could make it, in any resolver's order, for
 * every form the literal may stand for (F-42: specForms; a `%XX` or backslash escape is never certain).
 * -> {certain: path | null, may: [path]}
 */
function resolveImport(top, realTop, file, spec, cache) {
  const forms = specForms(spec);
  if (forms.length === 1 && forms[0] === spec) return resolveForm(top, realTop, file, spec, true, cache);
  const may = new Set();
  for (const f of forms) for (const x of resolveForm(top, realTop, file, f, false, cache).may) may.add(x);
  return { certain: null, may: sortPaths([...may]) };
}

/** A literal's text with its JavaScript escapes decoded (`\u..`, `\u{..}`, `\x..`, a legacy octal, `\<c>`). */
function jsUnescape(s) {
  const named = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', v: '\v' };
  return s.replace(/\\(?:u\{([0-9A-Fa-f]+)\}|u([0-9A-Fa-f]{4})|x([0-9A-Fa-f]{2})|([0-3][0-7]{0,2}|[4-7][0-7]?)|([\s\S]))/g, (all, cp, u, x, oct, c) => {
    const hex = cp ?? u ?? x;
    if (hex !== undefined) return Number.parseInt(hex, 16) <= 0x10ffff ? String.fromCodePoint(Number.parseInt(hex, 16)) : all;
    if (oct !== undefined) return String.fromCharCode(Number.parseInt(oct, 8));
    return named[c] ?? c;
  });
}

/**
 * F-42: every relative specifier a literal's text may stand for: as written (a CommonJS path), with its
 * JavaScript escapes decoded, without a `?query` or `#hash` and with its `%XX` escapes decoded (an ESM URL).
 * Only the text itself, as written, can resolve with certainty.
 */
function specForms(text) {
  const out = new Set();
  for (const s of new Set([text, jsUnescape(text)])) {
    for (const f of [s, s.replace(/[?#].*$/, '')]) {
      out.add(f);
      try { out.add(decodeURIComponent(f)); } catch { /* not a URL escape */ }
    }
  }
  return [...out].filter((f) => /^\.\.?(?:\/|$)/.test(f));
}

/**
 * F-43: the path prefixes from top a template literal's static start may reach: the importer's directory
 * joined to it as written, and through the real path of its directory part; '' when that is everything.
 */
function templatePrefixes(top, realTop, file, start) {
  const out = new Set();
  for (const f of specForms(start)) {
    const p = posix.join(posix.dirname(file), f);
    if (p === '..' || p.startsWith('../')) continue;
    const lex = p === '.' || p === './' ? '' : p.replace(/^\.\//, '');
    out.add(lex);
    const cut = lex.lastIndexOf('/');
    if (cut <= 0) continue;
    try {
      const r = toPosix(relative(realTop, realpathSync.native(join(top, lex.slice(0, cut)))));
      if (r && r !== '..' && !r.startsWith('../') && !isAbsolute(r)) out.add(`${r}${lex.slice(cut)}`);
    } catch { /* no such directory: the lexical prefix only */ }
  }
  return [...out];
}

/** One relative specifier form: certain only when `sure` (see resolveImport). */
function resolveForm(top, realTop, file, spec, sure, cache) {
  const none = { certain: null, may: [] };
  const base = posix.normalize(posix.join(posix.dirname(file), spec)).replace(/\/+$/, '');
  if (base === '.' || base === '..' || base.startsWith('../')) return none;
  const ts = TS_MODULE.test(file);
  const m = ts ? /\.([mc]?)js$/.exec(base) : null;
  const mapped = m ? [`${base.slice(0, -m[0].length)}.${m[1]}ts`, ...(m[1] ? [] : [`${base.slice(0, -m[0].length)}.tsx`]), `${base.slice(0, -m[0].length)}.d.${m[1]}ts`] : [];
  if (sure && posix.extname(base) && realFile(top, realTop, base, cache) === base
    && mapped.every((c) => realFile(top, realTop, c, cache) === undefined)) return { certain: base, may: [] };
  const cands = [...mapped, ...TAILS.map((t) => `${base}${t}`)];
  const main = packageMain(top, base);
  if (main !== null) cands.push(...TAILS.map((t) => `${main}${t}`));
  const may = new Set();
  for (const c of cands) {
    const r = realFile(top, realTop, c, cache);
    if (r) may.add(r);
  }
  return { certain: null, may: sortPaths([...may]) };
}

// S (DEC-85): no harness command reaches a library import: the project keeps its own copy; a CLI runs on the runtime
const CLI_COPY = /^scripts\/([^/]+)\.mjs$/;
// the library CLIs harness run takes by name (runtime/commands/run.mjs LIB_CLIS), at their install paths
const LIB_CLI_COPIES = { 'scripts/lib/admission.mjs': 'admission' };
const cliName = (p) => (Object.hasOwn(LIB_CLI_COPIES, p) ? LIB_CLI_COPIES[p] : CLI_COPY.exec(p)?.[1] ?? null);
// B-3: a name harness run takes only when the runtime ships the script (runtime/commands/run.mjs); with no
// runtime given, every CLI copy's name
function runsAs(p, runtimeDir) {
  const name = cliName(p);
  if (name === null || !runtimeDir) return name !== null;
  const st = lstatOf(join(runtimeDir, 'templates', ...p.split('/')));
  return Boolean(st && st.isFile());
}
function importFix(paths, runtimeDir = null) {
  if (paths.length && paths.every((p) => runsAs(p, runtimeDir))) {
    return `run it as ${paths.map((p) => `harness run ${cliName(p)}`).join(' or ')} in place of the import, or delete the import, then run harness migrate again (T7)`;
  }
  return 'copy it to scripts/lib/<name>.mjs, a path the manifest does not list, and point the import there, or delete the import, then run harness migrate again (T7)';
}

/**
 * DEC-38 (c), DEC-41 (c): the kept files that import a file migrate deletes. A manifest-listed test whose
 * import resolves with certainty to such a file goes with it (to a fixed point: a listed test of a deleted
 * test goes too); any other kept file that imports one, or whose import may resolve to one, blocks, and so
 * does a kept symbolic link to one (F-26) and a kept module too big to read (F-29). Only files git lists
 * (tracked, or untracked and not ignored) are read, or every kept file outside a repository. ->
 * {deletedTests: [{path, copy}], blocks: [text], blockedFiles: Set of the files those blocks name, unread: [the
 * modules over `limit` bytes]}
 */
function deadImports(top, kept, provided, listedTests, limit = MAX_MODULE_BYTES, listed = gitListed(top), runtimeDir = null) {
  let realTop = top;
  try { realTop = realpathSync.native(top); } catch { /* keep */ }
  const cache = new Map();
  const targets = new Map();
  const links = [];
  const unread = [];
  for (const f of kept) {
    if (listed !== null && !listed.has(f)) continue;
    const st = lstatOf(join(top, f));
    if (!st) continue;
    if (st.isSymbolicLink()) {
      links.push(f);
      continue;
    }
    if (!st.isFile() || !MODULE_FILE.test(f)) continue;
    if (st.size > limit) {
      unread.push(f);
      continue;
    }
    const text = readText(join(top, f));
    if (text === null) continue;
    const t = [];
    for (const mt of text.matchAll(IMPORT_SPEC)) {
      const spec = mt[2] ?? mt[3];
      const hole = mt[3] === undefined ? -1 : spec.search(/(?<!\\)\$\{/);
      // F-43: a module load from a template with a ${..} part may reach every file its static start leads
      // to; in `new URL(` it is a computed path, like path.join, which migrate does not read
      if (hole >= 0 && /^new\b/.test(mt[0])) continue;
      // F-44: and so is one on any base but import.meta.url
      if (/^new\b/.test(mt[0]) && !URL_BASE.test(text.slice(mt.index + mt[0].length))) continue;
      if (hole >= 0) t.push({ spec, certain: null, may: [], prefixes: templatePrefixes(top, realTop, f, spec.slice(0, hole)) });
      else t.push({ spec, prefixes: [], ...resolveImport(top, realTop, f, spec, cache) });
    }
    if (t.length) targets.set(f, t);
  }
  const dead = new Set(provided);
  const hit = (f) => (targets.get(f) ?? []).find((t) => t.certain !== null && dead.has(t.certain))?.certain ?? null;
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
  const blockedFiles = new Set();
  for (const [f, list] of targets) {
    if (dead.has(f)) continue;
    const p = hit(f);
    if (p !== null) {
      blocks.push(`kept ${f} imports ${p}, a harness file migrate deletes: ${importFix([p], runtimeDir)}`);
      blockedFiles.add(f);
      continue;
    }
    for (const t of list) {
      const gone = sortPaths([...new Set([...t.may.filter((x) => dead.has(x)), ...[...dead].filter((x) => t.prefixes.some((p) => x.startsWith(p)))])]);
      if (gone.length) blocks.push(`kept ${f} imports '${t.spec}', which may resolve to ${gone.join(' or ')}, ${gone.length === 1 ? 'a harness file' : 'harness files'} migrate deletes: ${importFix(gone, runtimeDir)}`);
      if (gone.length) blockedFiles.add(f);
    }
  }
  for (const f of links) {
    const p = realFile(top, realTop, f, cache);
    if (p && dead.has(p)) blocks.push(`kept ${f} links to ${p}, a harness file migrate deletes: delete it or point it at a file the repository keeps, then run harness migrate again (T7)`);
  }
  // what it imports is unknown, so it blocks whenever migrate deletes anything it could reach
  if (dead.size) for (const f of unread) blocks.push(`kept ${f} is over ${limit} bytes, more than migrate reads for imports: move it out of the repository or stop tracking it, then run harness migrate again (T7)`);
  return { deletedTests: deletedTests.sort(cmpBy('path')), blocks, blockedFiles, unread: unread.sort(byteOrder) };
}

// ---- kept files that name a deleted copy by its path (K) --------------------------------------------

// a kept file that runs commands or code: a CI workflow, package.json, a Makefile, a script or a module
const RUNS_FILE = /^\.github\/workflows\/[^/]+\.ya?ml$|(?:^|\/)(?:\.gitlab-ci\.yml|package\.json|Makefile|(?:GNU)?makefile)$|\.(?:sh|bash|[cm]?js|jsx|[cm]?ts|tsx|py|mk)$/;
// a lint or format tool's config, whose path lists skip a file that is gone: read like a doc
const TOOL_CONFIG = /(?:^|\/)(?:(?:eslint|prettier|knip)\.config|\.eslintrc|\.prettierrc)\.[cm]?[jt]s$/;
// the comment lines, which run nothing, by file kind
const HASH_COMMENTS = /\.(?:ya?ml|sh|bash|py|mk)$|(?:^|\/)(?:Makefile|(?:GNU)?makefile)$/;
const SLASH_COMMENTS = /\.(?:[cm]?js|jsx|[cm]?ts|tsx)$/;
const VAR_SRC = String.raw`\$(?:\{[A-Za-z_]\w*\}|[A-Za-z_]\w*)`;
const MENTION_FIX = 'rewrite it on the runtime (harness gates / harness run <x>; a CI job needs the runtime installed, or runs the product commands itself) or delete it';
const MAX_LINES_SHOWN = 5;
// DEC-85: a `./` or `../` path token, whole
const RELATIVE = /(?<![\w.\-/$])((?:\.\.?\/)+[\w.\-/]*[\w-])(?![\w.\-/])/g;

// `12`, `12,40` or `12,40,55,61,70 (+3 more)`
export const lineList = (lines) => {
  const s = [...lines].sort((a, b) => a - b);
  return `${s.slice(0, MAX_LINES_SHOWN).join(',')}${s.length > MAX_LINES_SHOWN ? ` (+${s.length - MAX_LINES_SHOWN} more)` : ''}`;
};

/**
 * K: the kept files that name a file migrate deletes (`dead`) by its repository path, as a whole token: bare,
 * after `./` or `../`, after a variable (`$ROOT/`, `${ROOT}/`, `"$ROOT"/`), a command substitution or the
 * repository's absolute path, never after another directory name or before more path (`x.sh.bak`). DEC-84:
 * or as path segments, its base name a quoted string right after quoted strings that hold its directories
 * (`path.join(ROOT, 'scripts', 'lib', 'x.mjs')`, `'scripts/lib', 'x.mjs'`). In a file that runs commands or
 * code (RUNS_FILE) outside its comment lines, each one blocks: it breaks once the copy is gone. A Markdown file
 * or a lint tool's config only names it, and so does a quoted base name alone in code: a checklist mention.
 * `skip` leaves out what migrate deletes, rewrites or keeps as its own records. ->
 * {blocks: [text], mentions: [{file, lines, paths}]}
 */
function deadMentions({ top, kept, dead, skip, listed, limit }) {
  const blocks = [];
  const mentions = [];
  if (!dead.size) return { blocks, mentions };
  const lead = [`${VAR_SRC}\\/`, `"${VAR_SRC}"\\/`, String.raw`\$\([^()\n]*\)\/`, String.raw`(?:\.\.?\/)+`, ...topsOf(top).map((t) => `${escapeRe(t)}\\/`)].join('|');
  const alt = [...dead].sort((a, b) => b.length - a.length || byteOrder(a, b)).map(escapeRe).join('|');
  const re = new RegExp(String.raw`(?<![\w.\-/$])(?:${lead})?(${alt})(?![\w.\-/])`, 'g');
  // DEC-84: the base names of the deleted files under a directory, each with the paths that end in it
  const byBase = new Map();
  for (const p of dead) {
    const cut = p.lastIndexOf('/');
    if (cut < 0) continue;
    const base = p.slice(cut + 1);
    if (!byBase.has(base)) byBase.set(base, []);
    byBase.get(base).push(p);
  }
  const baseAlt = [...byBase.keys()].sort((a, b) => b.length - a.length || byteOrder(a, b)).map(escapeRe).join('|');
  const baseRe = byBase.size ? new RegExp(String.raw`(['"\x60])(${baseAlt})\1`, 'g') : null;
  const QUOTED = /(['"\x60])((?:(?!\1)[^\\\n])*)\1/g;
  for (const f of kept) {
    if (skip(f) || (listed !== null && !listed.has(f))) continue;
    const runs = RUNS_FILE.test(f) && !TOOL_CONFIG.test(f);
    if (!runs && !f.endsWith('.md') && !TOOL_CONFIG.test(f)) continue;
    const st = lstatOf(join(top, f));
    if (!st || !st.isFile() || st.size > limit) continue;
    const raw = readText(join(top, f));
    if (raw === null) continue;
    const text = norm(raw);
    const comment = HASH_COMMENTS.test(f) ? /^\s*#/ : SLASH_COMMENTS.test(f) ? /^\s*(?:\/\/|\/\*(?![\s\S]*\*\/)|\*(?!\/))/ : null;
    let breaks = null;
    const lineAt = (index) => {
      if (breaks === null) {
        breaks = [];
        for (let k = text.indexOf('\n'); k !== -1; k = text.indexOf('\n', k + 1)) breaks.push(k);
      }
      let lo = 0;
      let hi = breaks.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (breaks[mid] < index) lo = mid + 1;
        else hi = mid;
      }
      return lo + 1;
    };
    const lineStart = (index) => text.lastIndexOf('\n', index - 1) + 1;
    const inComment = (index) => Boolean(comment) && comment.test(text.slice(lineStart(index), index));
    const byPath = new Map();
    const only = new Map();
    const add = (map, p, line) => {
      if (!map.has(p)) map.set(p, new Set());
      map.get(p).add(line);
    };
    for (const m of text.matchAll(re)) if (!inComment(m.index)) add(byPath, m[1], lineAt(m.index));
    // DEC-85: a relative path read against the file's own directory (`../../scripts/x.mjs` from app/tools/)
    for (const m of text.matchAll(RELATIVE)) {
      if (inComment(m.index)) continue;
      const p = posix.normalize(posix.join(posix.dirname(f), m[1]));
      if (dead.has(p)) add(byPath, p, lineAt(m.index));
    }
    if (runs && baseRe) {
      for (const m of text.matchAll(baseRe)) {
        if (inComment(m.index)) continue;
        // the segments of the quoted strings before it on its line, in order
        const segs = [...text.slice(lineStart(m.index), m.index).matchAll(QUOTED)].flatMap((q) => q[2].split('/').filter(Boolean));
        const line = lineAt(m.index);
        const joined = byBase.get(m[2]).filter((p) => {
          const dirs = p.split('/').slice(0, -1);
          return dirs.length <= segs.length && dirs.every((d, k) => segs[segs.length - dirs.length + k] === d);
        });
        for (const p of joined) add(byPath, p, line);
        if (!joined.length) for (const p of byBase.get(m[2])) add(only, p, line);
      }
    }
    for (const p of byPath.keys()) only.delete(p);
    if (runs) {
      for (const [p, lines] of byPath) blocks.push(`kept ${f}:${lineList(lines)} runs or reads ${p}, a harness file migrate deletes: ${MENTION_FIX}`);
    }
    const named = runs ? only : byPath;
    if (named.size) {
      mentions.push({ file: f, lines: [...new Set([...named.values()].flatMap((s) => [...s]))].sort((a, b) => a - b), paths: sortPaths([...named.keys()]) });
    }
  }
  return { blocks, mentions: mentions.sort(cmpBy('file')) };
}

// ---- core.hooksPath (DEC-39) ---------------------------------------------------------------------

export const GITHOOKS = '.githooks';
export const HUSKY_DIR = '.husky';

/** A path's realpath, or its deepest existing parent's realpath with the rest joined on. */
function realish(p) {
  try {
    return realpathSync(p);
  } catch {
    const d = dirname(p);
    return d === p ? p : join(realish(d), basename(p));
  }
}

/**
 * DEC-41 (F-38): a path with its leading `~` resolved as git does: `~` and `~/` are HOME, `~<user>` that
 * user's home from the user database (the current user's without a shell); null for an unknown user or a
 * name git would not read. Any other path comes back as it is.
 */
export function tildePath(p) {
  const v = String(p);
  if (!v.startsWith('~')) return v;
  const cut = v.indexOf('/');
  const user = cut < 0 ? v.slice(1) : v.slice(1, cut);
  const rest = cut < 0 ? '' : v.slice(cut);
  if (user === '') return `${homedir()}${rest}`;
  // a plain user name only: bash reads ~0, ~-0 and ~<n> as the cwd or the directory stack, and the name is
  // spliced into the sh text below, so nothing but these characters may reach it (12j)
  if (!/^[A-Za-z_][A-Za-z0-9._-]*$/.test(user)) return null;
  let home = null;
  try {
    const me = userInfo();
    if (me.username === user) home = me.homedir;
  } catch { /* no passwd entry for this process */ }
  if (home === null) {
    const r = spawnSync('/bin/sh', ['-c', `printf %s ~${user}`], { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });
    if (r.status === 0 && r.stdout.startsWith('/')) home = r.stdout;
  }
  return home === null ? null : `${home.replace(/\/+$/, '')}${rest}`;
}

/**
 * DEC-39: what core.hooksPath `value` is for the repository at `top`: {kind, dir, why}. kind 'unset';
 * 'githooks' (its real path is `<top>/.githooks`, or in a linked worktree its main checkout's .githooks,
 * core.hooksPath being shared config), with `relative` true when the value as written (after `~`) is not
 * an absolute path, which git reads from the directory a command runs in; 'husky'
 * (husky's `<top>/.husky/_`, with its runner `h`: kept, the hooks are `.husky/<name>`); 'inside' (another
 * directory of the repository) or 'outside' (any other place). For the last two `why` is the block, naming
 * the fix with the main checkout's absolute .githooks (DEC-81: core.hooksPath is shared by every worktree);
 * `dir` is the directory whose files git runs as hooks, from top (null when none is read).
 */
export function hooksPathKind(top, value) {
  if (value === null || value === undefined || value === '') return { kind: 'unset', dir: null, why: null };
  const v = String(value);
  const hooks = mainHooksPath(top);
  const outside = (gone) => ({
    kind: 'outside',
    dir: null,
    why: gone
      ? `core.hooksPath is outside the repository and names no directory: ${v}: git runs no hook at all, so nothing is guarded: set core.hooksPath to ${hooks}, then run harness migrate again`
      : `core.hooksPath is outside the repository: ${v}: copy the hooks this repository needs into ${hooks} and set core.hooksPath to ${hooks}, then run harness migrate again`,
  });
  const p = tildePath(v);
  if (p === null) return outside(false);
  const resolved = realish(isAbsolute(p) ? p : join(top, p));
  const rel = toPosix(relative(realish(top), resolved));
  if (rel === '..' || rel.startsWith('../') || isAbsolute(rel)) {
    // a linked worktree reads the shared config: its main checkout's absolute .githooks is what apply writes
    const main = linkedWorktreeMain(top);
    if (main !== null && resolved === join(main, GITHOOKS)) return { kind: 'githooks', dir: GITHOOKS, why: null, relative: false };
    let dirThere = false;
    try {
      dirThere = statSync(resolved).isDirectory();
    } catch { /* no such directory */ }
    return outside(!dirThere);
  }
  if (rel === GITHOOKS) return { kind: 'githooks', dir: GITHOOKS, why: null, relative: !isAbsolute(p) };
  const runner = lstatOf(join(top, HUSKY_DIR, '_', 'h'));
  if (rel === `${HUSKY_DIR}/_` && runner && runner.isFile()) return { kind: 'husky', dir: HUSKY_DIR, why: null };
  return {
    kind: 'inside',
    dir: rel === '' ? null : rel,
    why: `core.hooksPath is ${v}, not ${GITHOOKS} or husky's ${HUSKY_DIR}/_: move its hooks to ${GITHOOKS}, set core.hooksPath to ${hooks}, then run harness migrate again`,
  };
}

/** DEC-81: the main checkout's absolute .githooks for the repository at `top`: the one core.hooksPath every worktree shares. */
export function mainHooksPath(top) {
  return join(linkedWorktreeMain(top) ?? realish(top), GITHOOKS);
}

// DEC-81: a script that sets core.hooksPath from the checkout's top, and the main-worktree test that makes it safe
const FROM_TOP = /core\.hookspath\s+["']?\$\(git rev-parse --show-toplevel\)\/?([^"'\s;&|)]*)/i;
const MAIN_ONLY = /--git-dir\b[\s\S]*--git-common-dir\b|--git-common-dir\b[\s\S]*--git-dir\b/;
export const COMMON_FORM = '$(cd "$(git rev-parse --git-common-dir)/.." && pwd -P)';
// B-2: COMMON_FORM names the main checkout only when the common directory is named .git (not a separate git dir
// or a submodule's); true when git cannot say (the form the fix text has always named)
function commonBesideGit(top) {
  const r = spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: top, env: gitEnv(), encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });
  const common = r.status === 0 ? r.stdout.trim() : '';
  return common === '' || basename(common) === '.git';
}
export const MAIN_GUARD = '[ "$(git rev-parse --path-format=absolute --git-dir)" = "$(git rev-parse --path-format=absolute --git-common-dir)" ] || exit 0';

/**
 * DEC-81: a block per package.json script that writes core.hooksPath from `git rev-parse --show-toplevel`
 * without the main-worktree test. A package manager runs it in every checkout (prepare runs on each
 * install), and in a linked worktree it points the shared config at that worktree: once the worktree is
 * gone git runs no hook at all. [] when package.json is absent or not JSON (another check reports that).
 */
export function packageHooksPathBlocks(top) {
  let scripts;
  try {
    scripts = JSON.parse(readText(join(top, 'package.json')) ?? 'null')?.scripts;
  } catch {
    return [];
  }
  if (!scripts || typeof scripts !== 'object') return [];
  const out = [];
  for (const [name, cmd] of Object.entries(scripts)) {
    const m = typeof cmd === 'string' ? FROM_TOP.exec(cmd) : null;
    if (!m || MAIN_ONLY.test(cmd)) continue;
    const dir = m[1].replace(/\/+$/, '') || GITHOOKS;
    const fix = commonBesideGit(top) ? `write git config core.hooksPath "${COMMON_FORM}/${dir}", or begin the script with ${MAIN_GUARD}` : `begin the script with ${MAIN_GUARD}`;
    out.push(`package.json script ${name} sets core.hooksPath from git rev-parse --show-toplevel, so run in a linked worktree it points every checkout's hooks at that worktree, and once the worktree is gone git runs no hook at all: ${fix}, then run harness migrate again`);
  }
  return out;
}

/** DEC-39 (b): the main checkout of a linked worktree at `top` (its `.git` file names a git dir with a commondir), or null. */
function linkedWorktreeMain(top) {
  const dotGit = join(top, '.git');
  const st = lstatOf(dotGit);
  if (!st || !st.isFile()) return null;
  const m = /^gitdir:\s*(.+?)\s*$/m.exec(readText(dotGit) ?? '');
  if (!m) return null;
  const gitDir = isAbsolute(m[1]) ? m[1] : join(top, m[1]);
  const common = readText(join(gitDir, 'commondir'));
  if (common === null || !common.trim()) return null; // a submodule's git dir has none
  const c = common.trim();
  const real = realish(isAbsolute(c) ? c : join(gitDir, c));
  return basename(real) === '.git' ? dirname(real) : real;
}

/** DEC-39 (b): the block for a linked worktree at `top`, or null when top is no linked worktree. */
export function linkedWorktreeBlock(top, mainline = 'main') {
  const main = linkedWorktreeMain(top);
  return main === null ? null : `a linked worktree of ${main}: run harness migrate in that checkout; this worktree takes the migration when it merges ${mainline}`;
}

// DEC-41 (b): the one guard line migrate rewrites under husky, as the harness documented it
export const DOC_GUARD = /^(?:exec sh \.githooks\/harness-guard\.sh "\$@"|sh \.githooks\/harness-guard\.sh(?: "\$@")? \|\| exit 1)[ \t]*$/;

/** The first command line of a hook, past blank and comment lines (a shebang among them): {n (1-based), line (trimmed)}; null when none. */
export function firstCommandLine(text) {
  const lines = norm(text).split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const t = lines[i].trim();
    if (t && !t.startsWith('#')) return { n: i + 1, line: t };
  }
  return null;
}

/**
 * DEC-41 (b): a husky hook runs its stub: its first command is `.githooks/<name> "$@" || exit 1` (bare, `./`
 * or after `sh`) or `exec` of the same with no `|| exit 1`, and nothing else on that line.
 */
export function huskyRunsStub(text, name) {
  const first = firstCommandLine(text);
  if (first === null) return false;
  const call = String.raw`(?:sh[ \t]+)?(?:\.\/)?\.githooks\/${escapeRe(name)}[ \t]+"\$@"`;
  return new RegExp(String.raw`^(?:exec[ \t]+${call}|${call}[ \t]*\|\|[ \t]*exit[ \t]+1)[ \t]*$`).test(first.line);
}

const ONE_GUARD_LINE = 'make `sh .githooks/harness-guard.sh "$@" || exit 1` its first command and its only harness call, then run harness migrate again';

/**
 * DEC-39 (c), DEC-41 (b): the own hooks under husky, read only. A stub name husky wraps (or one with a harness
 * call) is ready when its first command runs its stub (huskyRunsStub) and it makes no other harness call; its
 * first command, the documented guard line (DOC_GUARD) and its only harness call, becomes the stub call; a
 * name husky wraps with no file is created; a harness copy at such a name is replaced by the stub call, never
 * edited (F-33); any other shape blocks, naming the fix. -> {ownHooks, blocked, notRun}
 */
function huskyHooks(top, providedSet, fullCmds) {
  const ownHooks = [];
  const blocked = [];
  const wraps = (n) => {
    const st = lstatOf(join(top, HUSKY_DIR, '_', n));
    return Boolean(st && st.isFile());
  };
  const stubCall = (n) => `${GITHOOKS}/${n} "$@"`;
  const entry = (name, more) => ({
    name, path: `${HUSKY_DIR}/${name}`, stubPath: STUB_HOOKS.includes(name), movesTo: null, fullSuite: [], guardCalls: [],
    husky: true, stubCall: null, create: false, replacesCopy: false, ...more,
  });
  // a harness call is a provided file run, or a stub run (F-31: a stub path that is a copy today is the stub after)
  const callable = sortPaths([...providedSet, ...STUB_HOOKS.map((n) => `${GITHOOKS}/${n}`)].filter((p, i, a) => a.indexOf(p) === i));
  const seen = new Set();
  const names = readdirSync(join(top, HUSKY_DIR), { withFileTypes: true })
    .filter((ent) => (ent.isFile() || ent.isSymbolicLink()) && !ent.name.startsWith('.') && ent.name !== '_')
    .sort((a, b) => byteOrder(a.name, b.name));
  for (const ent of names) {
    const name = ent.name;
    const path = `${HUSKY_DIR}/${name}`;
    const stub = STUB_HOOKS.includes(name);
    seen.add(name);
    if (providedSet.has(path)) {
      // F-33: a harness copy is never edited: at a stub name husky runs, the stub call takes its place
      if (stub && wraps(name)) ownHooks.push(entry(name, { stubCall: stubCall(name), create: true, replacesCopy: true }));
      continue;
    }
    if (ent.isSymbolicLink()) {
      blocked.push(`${path} is a symlink: replace it with the file it points to, then run harness migrate again`);
      continue;
    }
    const text = readText(join(top, path)) ?? '';
    const calls = guardCallLines(text, callable, HUSKY_DIR, top);
    const fullSuite = fullSuiteLines(text, fullCmds);
    if (!stub) {
      if (calls.length) blocked.push(`${path} runs the harness at line ${calls[0].line} (${calls[0].cmd}), but ${name} has no harness stub: remove that call, then run harness migrate again`);
      ownHooks.push(entry(name, { fullSuite }));
      continue;
    }
    const first = firstCommandLine(text);
    const onFirst = (c) => first !== null && c.line === first.n;
    if (huskyRunsStub(text, name)) {
      const other = calls.find((c) => !onFirst(c));
      if (other) blocked.push(`${path} calls the harness outside the one line migrate rewrites (line ${other.line}: ${other.cmd}): ${ONE_GUARD_LINE}`);
      ownHooks.push(entry(name, { fullSuite }));
      continue;
    }
    if (first !== null && DOC_GUARD.test(first.line) && calls.length === 1 && onFirst(calls[0])) {
      ownHooks.push(entry(name, { fullSuite, guardCalls: calls, stubCall: stubCall(name) }));
      continue;
    }
    if (calls.length) {
      const bad = first !== null && DOC_GUARD.test(first.line) ? calls.find((c) => !onFirst(c)) ?? calls[0] : calls[0];
      blocked.push(`${path} calls the harness outside the one line migrate rewrites (line ${bad.line}: ${bad.cmd}): ${ONE_GUARD_LINE}`);
    } else if (wraps(name)) {
      blocked.push(`husky runs ${path}, which does not call the harness: add \`${stubCall(name)} || exit 1\` as its first command, then run harness migrate again`);
    }
    ownHooks.push(entry(name, { fullSuite }));
  }
  for (const n of STUB_HOOKS) {
    if (!seen.has(n) && wraps(n)) ownHooks.push(entry(n, { stubCall: stubCall(n), create: true }));
  }
  // the stubs go to .githooks, which husky never runs itself: a project file there blocks
  for (const n of STUB_HOOKS) {
    const p = `${GITHOOKS}/${n}`;
    if (!providedSet.has(p) && lstatOf(join(top, p))) {
      blocked.push(`${p} is the project's own file and husky does not run it: move it out of ${GITHOOKS} or fold it into ${HUSKY_DIR}/${n}, then run harness migrate again`);
    }
  }
  ownHooks.sort(cmpBy('path'));
  return { ownHooks, blocked: blocked.sort(byteOrder), notRun: STUB_HOOKS.filter((n) => !wraps(n)).sort(byteOrder) };
}

// ---- the hooks git runs now (DEC-53, DEC-56: A1) ----------------------------------------------------

// the stub names whose own hook the runtime runs as .githooks/<name>.local (runLocal); reference-transaction's
// stub runs its .local only for a mainline change, so an own hook there is never carried
export const LOCAL_STUBS = ['pre-commit', 'pre-merge-commit', 'pre-push'];
const COPY_MARK = 'harness-bootstrap';
// a name written into the forwarder's sh text as it is
const SAFE_HOOK_NAME = /^[A-Za-z0-9_][A-Za-z0-9._+-]*$/;

/**
 * The absolute directory git runs hooks from now: `git rev-parse --path-format=absolute --git-path hooks`
 * run at top (core.hooksPath when set, else the common dir's hooks). `args` swaps in another rev-parse
 * query (the common dir). null when git fails or names no absolute path.
 */
export function gitRunHooksDir(top, args = ['--git-path', 'hooks']) {
  const r = spawnSync('git', ['rev-parse', '--path-format=absolute', ...args], {
    cwd: top, env: gitEnv(), encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (r.error || r.status !== 0) return null;
  const v = r.stdout.replace(/\r?\n$/, '');
  return v && isAbsolute(v) ? v : null;
}

/** The common dir's hooks (where git runs hooks with core.hooksPath unset), absolute, or null. */
export function commonHooksDir(top) {
  const d = gitRunHooksDir(top, ['--git-common-dir']);
  return d === null ? null : join(d, 'hooks');
}

/**
 * The hooks git would run from `dir`: each regular file or symbolic link there, not a `.sample` and not a
 * dot name, that resolves to a regular file this process may execute. [{name, file}] in byte order.
 */
export function runnableHooks(dir) {
  let ents;
  try {
    ents = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out = [];
  for (const e of ents) {
    if (!(e.isFile() || e.isSymbolicLink()) || e.name.endsWith('.sample') || e.name.startsWith('.')) continue;
    const file = join(dir, e.name);
    try {
      if (!statSync(file).isFile()) continue;
      accessSync(file, fsConstants.X_OK);
    } catch {
      continue;
    }
    out.push({ name: e.name, file });
  }
  return out.sort((a, b) => byteOrder(a.name, b.name));
}

/** Whether a hook file is a harness guard copy: its first 3 lines hold `harness-bootstrap`. */
export function isGuardCopy(file) {
  const text = readText(file);
  return text !== null && text.split('\n').slice(0, 3).join('\n').includes(COPY_MARK);
}

/** Where a carried own hook `name` goes: .githooks/<name>.local for the three stub names, else .githooks/<name>. */
export const carryTarget = (name) => (LOCAL_STUBS.includes(name) ? `${GITHOOKS}/${name}.local` : `${GITHOOKS}/${name}`);

/**
 * The forwarder migrate writes at a carried hook's target. .githooks is committed and shared by every clone,
 * so it bakes no path of this machine: it finds the common dir when it runs (git runs hooks at the top of the
 * working tree) and passes when the old hook is gone. POSIX sh.
 */
export function forwarderText(name) {
  if (!SAFE_HOOK_NAME.test(name)) throw new Error(`forwarder: not a hook name: ${JSON.stringify(name)}`);
  return [
    '#!/bin/sh',
    `# harness migrate carried this clone's ${name} hook from its git dir's hooks/${name}, where git ran it before core.hooksPath moved to ${GITHOOKS}`,
    `d=$(git rev-parse --git-common-dir) && h="$(cd "$d" && pwd -P)/hooks/${name}" || exit 0`,
    '[ -x "$h" ] || exit 0',
    'exec "$h" "$@"',
    '',
  ].join('\n');
}

/** A path for a line: relative to top (POSIX) when inside it, else absolute. */
export function shownPath(top, file) {
  const rel = toPosix(relative(realish(top), realish(file)));
  return rel && rel !== '..' && !rel.startsWith('../') && !isAbsolute(rel) ? rel : toPosix(file);
}

/**
 * A1: with core.hooksPath unset, every hook git runs now from `runDir` (the common dir's hooks) is carried to
 * carryTarget(name) as a forwarder, never copied. A harness guard copy there, a reference-transaction hook,
 * a name the forwarder cannot hold, and a target that exists or that another own hook moves to block, naming
 * the fix. `ownHooks`: the .githooks own hooks already planned. -> {carries: own-hook entries with carry:
 * true, blocked}
 */
function carryHooks(top, runDir, ownHooks) {
  const carries = [];
  const blocked = [];
  const taken = new Map(ownHooks.filter((h) => h.movesTo).map((h) => [h.movesTo, h.path]));
  for (const { name, file } of runnableHooks(runDir)) {
    const from = shownPath(top, file);
    if (isGuardCopy(file)) {
      blocked.push(`${from} is a harness guard copy that git runs now: delete it (the stubs replace it), then run harness migrate again`);
      continue;
    }
    if (name === 'reference-transaction') {
      blocked.push(`own hook ${from}: the reference-transaction stub runs ${GITHOOKS}/reference-transaction.local only for a mainline change, so migrate cannot carry it: fold it into another hook or remove it, then run harness migrate again`);
      continue;
    }
    if (!SAFE_HOOK_NAME.test(name)) {
      blocked.push(`own hook ${from}: its name holds characters migrate does not write into a forwarder: rename or remove it, then run harness migrate again`);
      continue;
    }
    const to = carryTarget(name);
    if (taken.has(to)) {
      blocked.push(`own hook ${from} and ${taken.get(to)} both move to ${to}: fold one into the other, then run harness migrate again`);
      continue;
    }
    if (lstatOf(join(top, ...to.split('/')))) {
      const runs = LOCAL_STUBS.includes(name) ? `the stub runs only ${to}` : `git runs only ${to} once core.hooksPath is ${GITHOOKS}`;
      blocked.push(`own hook ${from} and ${to} both exist: fold one into the other (${runs}), then run harness migrate again`);
      continue;
    }
    taken.set(to, from);
    carries.push({ name, path: from, stubPath: STUB_HOOKS.includes(name), movesTo: to, fullSuite: [], guardCalls: [], carry: true });
  }
  return { carries, blocked };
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

/** The plan of a checkout migrate does not touch: every list empty, one block. */
function emptyPlan(hooksPath, why, limit) {
  return {
    hooksPath,
    provided: [],
    missing: [],
    kept: [],
    ownHooks: [],
    settings: { remove: [], keep: [] },
    grants: [],
    heldRows: [],
    gitignore: { file: '.gitignore', hasDaily: false },
    upstreamNotes: { file: UPSTREAM_NOTES, exists: false },
    deletedTests: [],
    selfTests: [],
    unread: [],
    mentions: [],
    readLimit: limit,
    husky: null,
    blocked: [why],
  };
}

/**
 * The files plan (see 05b): { hooksPath, provided, missing, kept, ownHooks, settings, grants, heldRows,
 * gitignore, upstreamNotes, deletedTests, selfTests, unread, readLimit, mentions, husky, blocked }. All paths relative
 * to top, lists sorted in byte order. Reads only. O (DEC-84): selfTests, the test files the manifest lists with
 * a template the runtime holds, not reviewed (the harness self-tests a gate may run); DEC-38: deletedTests,
 * the listed tests of a deleted copy (any listed test), deleted with it.
 * F-29: unread, the kept modules over readLimit bytes, not read for imports. K: mentions, the kept docs that
 * name a deleted copy ({file, lines, paths}, deadMentions). DEC-39: husky, for a
 * core.hooksPath at husky's .husky/_: {dir, notRun: the stub names husky has no wrapper for}; each own
 * hook there is `.husky/<name>` with {husky: true, stubCall, create, replacesCopy} (huskyHooks). A1: with
 * core.hooksPath unset, ownHooks also holds each hook git runs from the common dir's hooks, {carry: true, path:
 * where it is, movesTo: its forwarder} (carryHooks). A linked worktree blocks first.
 */
export function planFiles({
  top, manifest, history, gates = [], registry = '.claude/registry.md', stateDir = null, mainline = 'main', moduleLimit = MAX_MODULE_BYTES, runtimeDir = null,
}) {
  const blocked = [];
  const worktree = linkedWorktreeBlock(top, mainline);
  if (worktree !== null) return emptyPlan(gitHooksPath(top), worktree, moduleLimit);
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
  // O (DEC-84): a harness self-test is a listed test with a template the runtime holds; a reviewed one, or
  // one with no such template, tests the project's own kept code and stays a product test. The install leaves
  // the test files out (C1): the runtime's template-tests.json names them (held.mjs)
  const holds = runtimeDir ? holder(runtimeDir) : null;
  const heldTemplate = (e) => typeof e.template === 'string' && e.kind !== 'reviewed' && (!holds || holds(e.template));
  const testsOf = (list) => sortPaths([...new Set(list.map((e) => safeRel(e.path)).filter((p) => p !== null && TEST_FILE.test(p)))]);
  const listedTests = testsOf(entries.filter((e) => e && typeof e.path === 'string'));
  const heldTests = testsOf(entries.filter((e) => e && typeof e.path === 'string' && heldTemplate(e)));

  // kept, less the listed tests of a deleted copy (DEC-38)
  const all = walkFiles(top);
  const notKept = new Set([...providedSet, MANIFEST_PATH, ZCODE_CONFIG]);
  const listed = gitListed(top);
  // DEC-38: a listed test of a deleted copy goes with it, a self-test or not
  const dead = deadImports(top, all.filter((f) => !notKept.has(f)), provided, new Set(listedTests), moduleLimit, listed, runtimeDir);
  blocked.push(...dead.blocks);
  for (const d of dead.deletedTests) notKept.add(d.path);
  // a listed test deleted with its copy is gone after the apply too: a gate over it is a harness self-test (T7)
  const selfTests = sortPaths([...new Set([...heldTests, ...dead.deletedTests.map((d) => d.path)])]);
  const kept = all.filter((f) => !notKept.has(f));

  // own git hooks
  const hooksPath = gitHooksPath(top);
  const hp = hooksPathKind(top, hooksPath);
  if (hp.why) blocked.push(hp.why);
  blocked.push(...packageHooksPathBlocks(top));
  let hooksDir = hp.kind === 'unset' || hp.kind === 'githooks' ? GITHOOKS : hp.dir;
  if (hooksDir !== null) {
    const st = lstatOf(join(top, hooksDir));
    if (!st || !st.isDirectory()) hooksDir = null;
  }
  // the ORIGINAL carried gate commands, before planGates rewrites them (F-2): an own hook still holds the old text
  const fullCmds = (gates || []).filter((g) => g && g.mode === 'full' && typeof g.cmd === 'string').map((g) => g.cmd);
  const ownHooks = [];
  let husky = null;
  if (hp.kind === 'husky') {
    // DEC-39 (c): husky keeps core.hooksPath (its prepare script resets it on every install)
    const h = huskyHooks(top, providedSet, fullCmds);
    ownHooks.push(...h.ownHooks);
    blocked.push(...h.blocked);
    husky = { dir: HUSKY_DIR, notRun: h.notRun };
  } else if (hooksDir !== null) {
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
        blocked.push(`own hook ${path} and ${movesTo} both exist: fold one into the other (the stub runs only ${movesTo}), then run harness migrate again`);
      }
      ownHooks.push({
        name: ent.name, path, stubPath: stub, movesTo,
        fullSuite: fullSuiteLines(text, fullCmds),
        guardCalls: guardCallLines(text, sorted, hooksDir, top),
      });
    }
    ownHooks.sort(cmpBy('path'));
  }
  // A1 (DEC-53, DEC-56): unset, git runs the common dir's hooks; apply points core.hooksPath at .githooks, so
  // each hook there is carried as a forwarder (an own-hook entry with carry: true), never silently dropped
  if (hp.kind === 'unset') {
    const runDir = gitRunHooksDir(top);
    if (runDir !== null) {
      const c = carryHooks(top, runDir, ownHooks);
      blocked.push(...c.blocked);
      ownHooks.push(...c.carries);
      ownHooks.sort(cmpBy('path'));
    }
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

  // K: a kept file that runs or reads a deleted copy by its path blocks; a doc that names one is a mention.
  // Left out: what migrate deletes or rewrites (a manifest block, the settings files, the own hooks), the
  // harness's own records and a file an import block already names
  // DEC-85: a file the manifest lists with no block (a reviewed test or runner) is the project's, and read
  const records = new Set([...entries.filter((e) => e && typeof e.path === 'string' && (e.block !== undefined || e.kind === 'scaffold')).map((e) => safeRel(e.path)), ...SETTINGS_FILES, ...ownHooks.map((h) => h.path), regRel]);
  const record = (f) => records.has(f) || f.startsWith('.agents/harness/') || f.startsWith('docs/harness/') || f.endsWith('.state.md') || dead.blockedFiles.has(f);
  // js.19: the apply writes a v14 stub at each .githooks/<hook>, so a kept file naming that path still finds a hook there
  const stubAt = new Set(STUB_HOOKS.map((n) => `.githooks/${n}`));
  const named = deadMentions({
    top, kept, dead: new Set([...provided, ...dead.deletedTests.map((d) => d.path)].filter((p) => !stubAt.has(p))), skip: record, listed, limit: moduleLimit,
  });
  blocked.push(...named.blocks);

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
    unread: dead.unread,
    mentions: named.mentions,
    readLimit: moduleLimit,
    husky,
    blocked: [...new Set(blocked)].sort(byteOrder),
  };
}
