#!/usr/bin/env node
// harness-bootstrap check-agent-docs (generated YYYY-MM-DD). Verify gate for the shared agent instruction files.
// [M] mechanism (ship as-is): everything below the CONFIG block - the eleven checks, the glob matcher,
//     `--rules-for`, `--base` and `--json`.
// [B] binding (re-derived per project): the CONFIG block only. Generation sets each budget to the
//     file's current size rounded up to the next 1,024 bytes, so a budget is a ratchet: a check reports
//     only ABOVE it. A budget set to null is off (its check does not run); a missing one fails.
//
// Checks (all run; every failure is reported; exit 1 if any failed). A size budget is a WARNING: it is printed
// and listed under `warnings`, and changes neither `ok` nor the exit code - a gate that failed on a size would
// turn every growth of an instruction file into work. What fails is a broken binding (a missing or invalid
// budget key) and a file over a host's hard read limit, where the host drops the rest and breaks.
//   import       CLAUDE.md's first non-blank line is `@AGENTS.md`
//   budget       WARNS. Byte size of AGENTS.md, CLAUDE.md, rule files, state files, processFile; line count of each SKILL.md
//   hard-limit   FAILS. A file over its host's hard read limit (CONFIG.hardLimits): Codex reads at most 32 KiB of
//                AGENTS.md and silently drops the rest
//   rule-paths   each rule file has a non-empty `paths:` list and every glob matches a file in the repo
//   rule-index   rule files and the index in `indexFile` agree both ways
//   links        relative markdown links resolve (a gitignored target counts as present)
//   paths        backticked repo paths exist on disk (a gitignored path counts as present)
//   frontmatter  skills and agents carry valid frontmatter; read-only agents hold no write tools
//   secrets      no credential-shaped strings in the instruction files
//   base         the bytes every session loads from the repository: CLAUDE.md, what it imports with `@`,
//                AGENTS.md and rule files without `paths:` (WARNS; off when budgets.base is null)
//   citations    each AGENTS.md section the instruction files or the code cite still exists: `AGENTS.md` › Name,
//                `AGENTS.md` (Name), or a quoted name or phrase after it (a renamed heading orphans them silently);
//                `process.md` › Name, or processFile's path › Name, the same against processFile
//
// `--rules-for <file...>` prints the rule files whose `paths:` globs match the given paths and exits 0.
// `--base` prints those always-loaded files with their bytes and the target, and exits 0.
// `--json` prints {ok, failures:[{check, file, line, detail}], warnings:[same shape]} instead of text (with --base: the files).
import { readFileSync, existsSync, readdirSync, statSync, realpathSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join, dirname, normalize, relative, isAbsolute, sep, posix } from 'node:path';
import { b } from './lib/bindings.mjs';

// ---- [B] binding: re-derive per project -------------------------------------------------------
export const CONFIG = b('check-agent-docs', 'CONFIG', {
  // Bytes (files and base) and lines (skillLines). The byte budgets of AGENTS.md, CLAUDE.md, rule and base are set
  // to the current size rounded up to the next 1,024 bytes at generation time; skillLines and stateFile keep their
  // defaults. base is the always-loaded total, lowered as it shrinks (each 10K tokens is about 2% of main-thread
  // spend). process.md is processFile, which no session loads whole (it is no part of base), set like AGENTS.md.
  // Each of the seven is a whole number >= 0 or null, which turns that budget off; a missing key fails.
  budgets: { 'AGENTS.md': 40960, 'CLAUDE.md': 8192, rule: 16384, skillLines: 500, stateFile: 8192, base: 49152, 'process.md': 24576 },
  rulesDir: '.claude/rules',
  indexFile: 'AGENTS.md', // holds the area-rules index
  skillDirs: ['.claude/skills', '.agents/skills'],
  agentDirs: ['.claude/agents'],
  statePattern: 'docs/plans/**/*.state.md',
  // A prefix counts only when its directory exists at the root (`src/` needs a root `src`): a monorepo has none,
  // and its rule files cite workspace-relative paths that are not root paths.
  pathPrefixes: ['src/', 'apps/', 'packages/', 'lib/', 'docs/', 'scripts/', '.claude/', '.agents/'],
  intentionallyAbsent: [], // backticked paths cited as deliberately absent
  requireImport: true, // CLAUDE.md line 1 must be @AGENTS.md
  citeFiles: ['**/*.{ts,tsx,js,jsx,mjs,cjs}'], // code whose comments may cite AGENTS.md (the instruction files always do)
  citeExempt: ['scripts/check-agent-docs.mjs', 'scripts/lib/check-agent-docs.test.mjs'], // their citations are fixtures
  processFile: '.agents/skills/task-runner/process.md', // the run's blocks moved out of AGENTS.md
  // A host's hard read limit in bytes (Codex's default `project_doc_max_bytes`): a file over it FAILS, since the host
  // drops the rest. null turns a limit off - an install with no Codex host binds { 'AGENTS.md': null }. A missing
  // `hardLimits` key means no hard limit; a present one is a whole number >= 0 or null, else it fails.
  hardLimits: { 'AGENTS.md': 32768 },
});
// ---- [M] mechanism: ship as-is ----------------------------------------------------------------

// ---- glob matcher: `**` (any depth), `*`, `?`, `[abc]`, `[a-z]`, `[!abc]`, `{a,b}`; no extglob -----
// `*`, `?` and a class match within one path segment: none of them ever matches `/`.
function escapeRegex(char) {
  return /[\\^$.*+?()[\]{}|/]/.test(char) ? `\\${char}` : char;
}

function expandBraces(pattern) {
  const open = pattern.indexOf('{');
  if (open === -1) return [pattern];
  const close = pattern.indexOf('}', open);
  if (close === -1) return [pattern];
  const head = pattern.slice(0, open);
  const tail = pattern.slice(close + 1);
  return pattern
    .slice(open + 1, close)
    .split(',')
    .flatMap((option) => expandBraces(`${head}${option}${tail}`));
}

/** A `[...]` / `[!...]` class starting at `start`: {source, end} (index of the `]`), or null when not a class. */
function parseClass(pattern, start) {
  let j = start + 1;
  const negated = pattern[j] === '!' || pattern[j] === '^';
  if (negated) j += 1;
  const bodyStart = j;
  if (pattern[j] === ']') j += 1; // a leading `]` is a literal member
  const end = pattern.indexOf(']', j);
  if (end === -1) return null;
  const body = pattern.slice(bodyStart, end).replace(/[\\[\]^]/g, '\\$&');
  const source = negated ? `[^/${body}]` : `(?!/)[${body}]`;
  try {
    new RegExp(source);
  } catch {
    return null; // e.g. a reversed range: treat the `[` as a literal character
  }
  return { source, end };
}

function toRegexSource(pattern) {
  let source = '';
  for (let i = 0; i < pattern.length; i += 1) {
    const char = pattern[i];
    const cls = char === '[' ? parseClass(pattern, i) : null;
    if (cls) {
      source += cls.source;
      i = cls.end;
    } else if (char === '*' && pattern[i + 1] === '*') {
      const slashAfter = pattern[i + 2] === '/';
      source += slashAfter ? '(?:.*/)?' : '.*';
      i += slashAfter ? 2 : 1;
    } else if (char === '*') {
      source += '[^/]*';
    } else if (char === '?') {
      source += '[^/]';
    } else {
      source += escapeRegex(char);
    }
  }
  return source;
}

export function globToRegExp(pattern) {
  const normalized = String(pattern).replace(/\\/g, '/').replace(/^\.\//, '');
  const alternatives = expandBraces(normalized).map(toRegexSource);
  return new RegExp(`^(?:${alternatives.join('|')})$`);
}

export function matchGlob(filePath, glob) {
  return globToRegExp(glob).test(String(filePath).replace(/\\/g, '/'));
}

// ---- text helpers -------------------------------------------------------------------------------
const FM = /^---\n([\s\S]*?)\n---[ \t]*(?:\n|$)/;

/** Parsed top-level frontmatter keys, or null when the file has none. */
function frontmatter(text) {
  const m = text.match(FM);
  if (!m) return null;
  const fields = new Map();
  let cur = null;
  for (const line of m[1].split('\n')) {
    const kv = line.match(/^([A-Za-z0-9_-]+):[ \t]*(.*)$/);
    if (kv) {
      cur = { value: kv[2].trim(), extra: [] };
      fields.set(kv[1], cur);
    } else if (cur && /^\s+\S/.test(line)) {
      cur.extra.push(line.trim());
    }
  }
  return { fields, body: text.slice(m[0].length) };
}

/**
 * Does the text claim read-only? Each `read-only` counts unless the 20 characters before it end in a negation
 * ("not", "isn't", "is not", "never", "no longer", optionally followed by "be"): "so you are not read-only" is no claim.
 */
export function claimsReadOnly(text) {
  for (const m of String(text).matchAll(/\bread-only\b/gi)) {
    const before = text.slice(Math.max(0, m.index - 20), m.index);
    if (!/\b(not|isn't|is not|never|no longer)\s+(be\s+)?$/i.test(before)) return true;
  }
  return false;
}

const unquote = (s) => s.trim().replace(/^(['"])(.*)\1$/, '$2');

/** The `paths:` globs of a rule file, or null when it has no frontmatter. */
export function parsePaths(text) {
  const fm = frontmatter(text);
  if (!fm) return null;
  const field = fm.fields.get('paths');
  if (!field) return [];
  const out = [];
  const inline = field.value.match(/^\[(.*)\]$/);
  if (inline) {
    for (const part of inline[1].split(/,(?![^{]*\})/)) if (unquote(part)) out.push(unquote(part));
  } else if (field.value !== '') {
    out.push(unquote(field.value));
  }
  for (const line of field.extra) {
    const item = line.match(/^-\s+(.+)$/);
    if (item && unquote(item[1])) out.push(unquote(item[1]));
  }
  return out;
}

/** Lines of a markdown file with frontmatter and fenced code blocks blanked (line numbers kept). */
function proseLines(text) {
  const lines = text.split('\n');
  const fmMatch = text.match(FM);
  const fmLines = fmMatch ? fmMatch[0].split('\n').length - 1 : 0;
  let fenced = false;
  return lines.map((line, i) => {
    if (i < fmLines) return '';
    if (/^\s*(```|~~~)/.test(line)) {
      fenced = !fenced;
      return '';
    }
    return fenced ? '' : line;
  });
}

// ---- section citations ---------------------------------------------------------------------------
/** A section name or a quoted phrase as a citation is compared: no backticks or bold, single spaces, lowercase. */
const nameKey = (text) =>
  String(text)
    .replace(/`|\*\*/g, '')
    .replace(/\s+/g, ' ')
    .replace(/[\s.,:;]+$/, '')
    .trim()
    .toLowerCase();

/**
 * Every name a citation may give a place in AGENTS.md: each heading and each bold lead (at the start of a line,
 * a list item or a table row) in full, without a trailing parenthetical, the parenthetical alone, and the head
 * before a dash, colon, comma or parenthesis ("Owner stops, and what is not one" answers to "Owner stops").
 */
export function sectionNames(lines) {
  const names = new Set();
  const add = (text) => {
    const key = nameKey(text);
    if (key) names.add(key);
  };
  for (const line of lines) {
    const text =
      line.match(/^ {0,3}#{1,6}[ \t]+(.+?)(?:[ \t]+#+)?[ \t]*$/)?.[1] ??
      line.match(/^\s*(?:[-*+]\s+|\d+\.\s+|\|\s*)?\*\*([^*]+)\*\*/)?.[1];
    if (!text) continue;
    add(text);
    const paren = text.match(/^(.*?)\s*\(([^()]*)\)\s*$/);
    if (paren) {
      add(paren[1]);
      add(paren[2]);
    }
    const head = text.match(/^(.+?)(?:\s+[—–-]\s+|:\s|,\s|\s\()/);
    if (head) add(head[1]);
  }
  return names;
}

// A cited name is a run of words that ends at punctuation, a dash, a sentence end or the next `›`.
const CITE_STOP = /[()",;:|[\]*`]|\s[—–-]\s|\.(?:\s|$)|\s?[›→]/;

/** The names in `A › B, C`: each starts with a capital; `›` or `→` goes a level down, `, C` names a sibling. */
function citedRuns(text) {
  const runs = [];
  let rest = text;
  for (;;) {
    const stop = rest.match(CITE_STOP);
    const run = (stop ? rest.slice(0, stop.index) : rest).trim();
    if (!/^[A-Z]/.test(run) || run.includes('§')) break; // prose, or a numbered section of another document
    runs.push(run);
    rest = rest.slice(rest.indexOf(run) + run.length);
    const next = rest.match(/^\s*[›→]\s*|^,\s*(?=[A-Z])/);
    if (!next) break;
    rest = rest.slice(next[0].length);
  }
  return runs;
}

/**
 * The AGENTS.md (or `file`) sections one line cites, `following` being the next lines without comment markers (a citation
 * may wrap): [{names, quoted}]. Three forms follow the name: `› A › B`, `(A)`, and a "quoted" name or phrase
 * (after an optional `'s <words>`). After a path (`apps/web/AGENTS.md`), `@` (an import) or a quote (a string
 * literal) it is another file or no citation; followed by anything else it cites nothing this check can hold.
 */
export function citationsIn(line, following = [], file = 'AGENTS.md') {
  const out = [];
  for (let at = line.indexOf(file); at !== -1; at = line.indexOf(file, at + file.length)) {
    if (at > 0 && /[\w./@'"-]/.test(line[at - 1])) continue;
    let rest = line.slice(at + file.length);
    if (rest.startsWith('`')) rest = rest.slice(1); // the end of the code span that holds the name
    const harness = rest.match(/^\s*›\s*/);
    if (harness) {
      const tail = rest.slice(harness[0].length);
      const names = citedRuns(tail.trim() ? tail : (following[0] ?? ''));
      if (names.length) out.push({ names, quoted: false });
      continue;
    }
    const quoted = [rest, ...following]
      .join(' ')
      .match(/^(?:['’]s(?:\s+[a-z]+)*)?[\s,(]*(?:"([^"]+)"|“([^”]+)”)/);
    if (quoted) {
      const names = (quoted[1] ?? quoted[2])
        .split(/[›→]/)
        .map((s) => s.trim())
        .filter(Boolean);
      if (names.length) out.push({ names, quoted: true });
      continue;
    }
    const paren = rest.match(/^\s*\(([^()]*)\)/);
    const names = paren ? citedRuns(paren[1]) : [];
    if (names.length) out.push({ names, quoted: false });
  }
  return out;
}

// The comment marker a wrapped citation's next line opens with.
const COMMENT_MARKER = /^\s*(?:\/\*+|\*+\/?|\/\/+|#+|<!--)?\s?/;

// ---- main ---------------------------------------------------------------------------------------
const args = process.argv.slice(2);

const USAGE = 'usage: node scripts/check-agent-docs.mjs [--json] [--base] | --rules-for <file...>';
// Only what precedes `--rules-for` is ours: the words after it are paths, even `-h`.
const own = args.slice(0, args.includes('--rules-for') ? args.indexOf('--rules-for') : args.length);
if (own.some((arg) => arg === '--help' || arg === '-h')) {
  process.stdout.write(`${USAGE}\n`);
  process.exit(0);
}
// Before `--rules-for` only `--json` and `--base` are ours; anything else is a usage error, never a lint run.
for (const arg of own) {
  if (arg === '--json' || arg === '--base') continue;
  process.stderr.write(`check-agent-docs: ${arg.startsWith('-') ? 'unknown option' : 'unexpected argument'} ${arg}\n${USAGE}\n`);
  process.exit(2);
}

const wantJson = args.includes('--json');
const rulesForAt = args.indexOf('--rules-for');
const wantBase = args.includes('--base') && rulesForAt === -1;

const failures = [];
const warnings = [];
let checks = 0;

// Credential-shaped strings. Any value that matches is masked in every message, whichever check quotes it.
const SECRET_PATTERNS = [
  // `\\?['"]?` on both sides of the separator: a JSON key ("password":), a JSON-escaped key and value (\"password\": \"...\")
  // when the text was stringified. Keep the same source as SECRET_PATTERNS in harness-status.js.
  ['credential assignment', /(api[_-]?key|secret|token|password|passwd)\\?['"]?\s*[:=]\s*\\?['"]?[A-Za-z0-9_\-/+]{12,}/i],
  ['AWS access key id', /AKIA[0-9A-Z]{16}/],
  ['API key (sk-)', /(?<![A-Za-z0-9])sk-[A-Za-z0-9]{20,}/], // not inside a word: `task-<20 letters>` is a name
  ['private key block', /-----BEGIN [A-Z ]*PRIVATE KEY-----/],
];
const mask = (text) =>
  SECRET_PATTERNS.reduce((s, [, re]) => s.replace(new RegExp(re.source, `${re.flags}g`), '[masked]'), String(text));

function finish() {
  // Every result passes through here, so no check can quote a secret into text or JSON output.
  const masked = (list) => list.map((f) => ({ ...f, file: mask(f.file), detail: mask(f.detail) }));
  const shown = masked(failures);
  const warned = masked(warnings);
  const line = (word, f) => `${word} ${f.check}: ${f.file ? `${f.file}${f.line ? `:${f.line}` : ''} ` : ''}${f.detail}`;
  if (wantJson) {
    console.log(JSON.stringify({ ok: shown.length === 0, failures: shown, warnings: warned }, null, 2));
  } else {
    // Warnings go to stderr beside the failures, so the OK line on stdout stays what a caller matches.
    for (const f of shown) console.error(line('FAIL', f));
    for (const f of warned) console.error(line('WARN', f));
  }
  if (!wantJson && !shown.length) {
    console.log(`check-agent-docs: OK (${checks} checks)`);
  }
  process.exitCode = failures.length ? 1 : 0;
}

let ROOT;
try {
  ROOT = execFileSync('git', ['rev-parse', '--show-toplevel'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  }).trim();
} catch {
  if (rulesForAt !== -1) {
    process.exitCode = 0;
  } else {
    failures.push({ check: 'root', file: '', line: 0, detail: 'not inside a git repository' });
    finish();
  }
}

if (ROOT) main();

function main() {
  const abs = (p) => join(ROOT, p);
  const exists = (p) => existsSync(abs(p));
  const isFile = (p) => {
    try {
      return statSync(abs(p)).isFile(); // follows symlinks; a dangling one throws
    } catch {
      return false;
    }
  };
  const isDir = (p) => {
    try {
      return statSync(abs(p)).isDirectory(); // a file named like the directory does not count
    } catch {
      return false;
    }
  };
  const read = (p) => readFileSync(abs(p), 'utf8').replace(/\r\n/g, '\n');
  const size = (p) => statSync(abs(p)).size;
  const fail = (check, file, line, detail) => failures.push({ check, file, line: line || 0, detail });
  const verify = (cond, check, file, line, detail) => {
    checks += 1;
    if (!cond) fail(check, file, line, detail);
  };
  // A size is reported, never a failure: it must not change `ok` or the exit code.
  const verifyWarn = (cond, check, file, line, detail) => {
    checks += 1;
    if (!cond) warnings.push({ check, file, line: line || 0, detail });
  };

  // On disk and in the index or untracked-but-not-ignored: a file deleted but not yet staged
  // still shows in the index, and a new file is not in it until `git add`.
  const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
    .split('\0')
    .filter((f) => f && exists(f));

  /** Of the repo-relative `candidates`, those git ignores. On any git error: none (every absent path then fails). */
  function gitIgnored(candidates) {
    const inside = [...new Set(candidates)].filter((p) => p && p !== '..' && !p.startsWith('../') && !isAbsolute(p));
    if (inside.length === 0) return new Set();
    try {
      const out = execFileSync('git', ['check-ignore', '--stdin', '-z'], {
        cwd: ROOT,
        input: `${inside.join('\0')}\0`,
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'ignore'],
        maxBuffer: 64 * 1024 * 1024,
      });
      return new Set(out.split('\0').filter(Boolean));
    } catch {
      return new Set(); // exit 1 = nothing ignored; anything else = git failed: keep today's behaviour
    }
  }

  const listMd = (dir, filter) =>
    existsSync(abs(dir))
      ? readdirSync(abs(dir))
          .filter(filter)
          .sort()
          .map((f) => `${dir}/${f}`)
          .filter(isFile)
      : [];

  // Claude Code loads `.claude/rules/**/*.md`, nested directories included. Recurse into real directories only:
  // a symlinked one is never followed, so a link back up the tree cannot loop.
  const listRules = (dir) => {
    if (!existsSync(abs(dir))) return [];
    const out = [];
    for (const entry of readdirSync(abs(dir), { withFileTypes: true })) {
      const p = `${dir}/${entry.name}`;
      if (entry.isDirectory()) out.push(...listRules(p));
      else if (entry.name.endsWith('.md') && isFile(p)) out.push(p);
    }
    return out.sort();
  };

  const ruleDirExists = existsSync(abs(CONFIG.rulesDir));
  const ruleFiles = listRules(CONFIG.rulesDir);
  // A skill reached through two skill directories (one links into the other) is read once, by its real path.
  // Of the paths that share one, keep the one not behind a symlink (the file a fix edits), else the first listed.
  const realRoot = realpathSync(ROOT);
  const realOf = (p) => {
    try {
      return realpathSync(abs(p));
    } catch {
      return abs(p); // unresolvable: kept as it is
    }
  };
  const unlinked = (p) => realOf(p) === join(realRoot, p);
  const skillByReal = new Map();
  for (const p of CONFIG.skillDirs.flatMap((dir) =>
    existsSync(abs(dir))
      ? readdirSync(abs(dir))
          .sort()
          .map((d) => `${dir}/${d}/SKILL.md`)
          .filter(isFile)
      : [],
  )) {
    const key = realOf(p);
    const kept = skillByReal.get(key);
    if (!kept || (!unlinked(kept) && unlinked(p))) skillByReal.set(key, p);
  }
  const skillFiles = [...skillByReal.values()];
  const agentFiles = CONFIG.agentDirs.flatMap((dir) => listMd(dir, (f) => f.endsWith('.md')));
  // State files are the pattern's matches in the git list plus every match on disk under the pattern's static
  // prefix (its segments before the first one holding a wildcard), so a gitignored state file is seen too. Real
  // directories only, and a directory is entered only while its path can still match the pattern's leading
  // segments (below a `**` nothing is pruned), so `apps/*/docs/plans/**` never reads a workspace's node_modules.
  // With no static prefix the git list stays the only source: a walk from the root would read node_modules.
  // Built where the stateFile budget is read, so `--rules-for` and a null budget never walk.
  const listStateFiles = () => {
    const pattern = String(CONFIG.statePattern).replace(/\\/g, '/').replace(/^\.\//, ''); // as globToRegExp reads it
    const found = new Set(files.filter((f) => matchGlob(f, pattern)));
    for (const alt of expandBraces(pattern)) {
      const segs = alt.split('/');
      const at = segs.findIndex((x) => /[*?[{]/.test(x));
      const prefix = at === -1 ? segs.slice(0, -1) : segs.slice(0, at);
      if (prefix.length === 0) continue;
      const segRes = segs.map((x) => (x.includes('**') ? null : globToRegExp(x)));
      const canEnter = (parts) =>
        parts.every((part, i) => {
          if (segRes.slice(0, i + 1).includes(null)) return true; // at or below a `**`
          return i < segs.length - 1 && segRes[i].test(part);
        });
      const walk = (parts) => {
        const dir = parts.join('/');
        let entries;
        try {
          entries = readdirSync(abs(dir), { withFileTypes: true });
        } catch {
          return; // absent or unreadable: nothing to see
        }
        for (const entry of entries) {
          const p = `${dir}/${entry.name}`;
          if (entry.isDirectory()) {
            if (canEnter([...parts, entry.name])) walk([...parts, entry.name]);
          } else if (matchGlob(p, pattern) && isFile(p)) found.add(p);
        }
      };
      walk(prefix);
    }
    return [...found].sort();
  };
  const topFiles = ['AGENTS.md', 'CLAUDE.md'].filter(isFile);
  const docFiles = [...topFiles, ...ruleFiles, ...skillFiles, ...agentFiles];

  // `--rules-for <file...>`: rule files that apply to the given paths, then exit.
  if (rulesForAt !== -1) {
    const real = (p) => {
      try {
        return realpathSync(p);
      } catch {
        return p;
      }
    };
    const realRoot = real(ROOT);
    const targets = args
      .slice(rulesForAt + 1)
      .filter((a) => a && !a.startsWith('--'))
      .map((a) => {
        const rel = isAbsolute(a) ? relative(realRoot, real(a)) : normalize(a);
        return rel.split(sep).join('/').replace(/^\.\//, '');
      })
      .filter((t) => t && !t.startsWith('../') && t !== '..');
    for (const f of ruleFiles) {
      const globs = parsePaths(read(f)) ?? [];
      if (targets.some((t) => globs.some((g) => matchGlob(t, g)))) console.log(f);
    }
    return;
  }

  // The files every session loads from this repository, as Claude Code resolves them: CLAUDE.md (at the
  // root or in .claude/), each file it imports with `@` (relative to the importing file, never inside code,
  // five hops deep), AGENTS.md (Codex reads it directly), and each rule file without `paths:` (a path-scoped
  // rule loads only when a matching file is read). `~/` and absolute imports are per machine, not counted.
  const base = new Map();
  const reached = new Map(); // the shallowest depth a file was walked from: a shorter path walks it again
  const load = (f, via, depth) => {
    if (!isFile(f)) return;
    if (!base.has(f)) base.set(f, via);
    else if (depth >= reached.get(f)) return;
    reached.set(f, depth);
    if (depth >= 5) return;
    for (const line of proseLines(read(f))) {
      for (const m of line.replace(/`[^`]*`/g, ' ').matchAll(/(?:^|\s)@([^\s`]+)/g)) {
        const target = m[1].replace(/[),.;:]+$/, '');
        if (target.startsWith('~') || isAbsolute(target)) continue;
        const p = normalize(join(dirname(f), target)).split(sep).join('/');
        if (p !== '..' && !p.startsWith('../')) load(p, `imported by ${f}`, depth + 1);
      }
    }
  };
  for (const f of ['CLAUDE.md', '.claude/CLAUDE.md', 'AGENTS.md']) load(f, 'loaded', 0);
  for (const f of ruleFiles) if (!parsePaths(read(f))?.length) load(f, 'a rule without paths:', 0);
  const baseFiles = [...base].map(([file, via]) => ({ file, via, bytes: size(file) }));
  const baseTotal = baseFiles.reduce((n, f) => n + f.bytes, 0);
  // A budget is a whole number >= 0, or null (off). budgetOf is null for off, missing and invalid alike: the
  // problem itself is reported once, by check 2.
  const BUDGET_KEYS = ['AGENTS.md', 'CLAUDE.md', 'rule', 'stateFile', 'skillLines', 'base', 'process.md'];
  const processFile = CONFIG.processFile && isFile(CONFIG.processFile) ? CONFIG.processFile : null;
  const budgetOf = (key) => {
    const v = CONFIG.budgets?.[key];
    return Number.isInteger(v) && v >= 0 ? v : null;
  };
  const baseTarget = budgetOf('base');

  // `--base`: the always-loaded files, largest first, against the target; then exit.
  if (wantBase) {
    baseFiles.sort((a, b) => b.bytes - a.bytes || a.file.localeCompare(b.file));
    const over = baseTarget === null ? null : Math.max(0, baseTotal - baseTarget);
    if (wantJson) {
      console.log(JSON.stringify({ total: baseTotal, target: baseTarget, over, files: baseFiles }, null, 2));
      return;
    }
    const target = baseTarget === null ? 'no target set (budgets.base)' : `target ${baseTarget}`;
    console.log(`check-agent-docs --base: every session loads ${baseTotal} bytes from this repository, ${target}`);
    for (const f of baseFiles) console.log(`  ${String(f.bytes).padStart(8)}  ${f.file}${f.via === 'loaded' ? '' : ` (${f.via})`}`);
    if (over) console.log(`  ${over} bytes over the target - move content into path-scoped rules, skills or reference files`);
    return;
  }

  // 1. import
  if (CONFIG.requireImport && isFile('AGENTS.md') && isFile('CLAUDE.md')) {
    const first = read('CLAUDE.md')
      .split('\n')
      .find((l) => l.trim() !== '');
    verify(
      first?.trim() === '@AGENTS.md',
      'import',
      'CLAUDE.md',
      1,
      // Mask the raw line before quoting it: JSON.stringify would turn a value's quotes into \" first.
      `must open with the line "@AGENTS.md" (found: ${JSON.stringify(mask(first ?? ''))})`,
    );
  }

  // 2. budget
  // A key that is missing or not a whole number FAILS once (a broken binding) and its files are not checked;
  // null is off. A file over a budget only warns.
  const shown = (v) => (typeof v === 'number' && !Number.isFinite(v) ? String(v) : (JSON.stringify(v) ?? String(v)));
  for (const key of BUDGET_KEYS) {
    const v = CONFIG.budgets?.[key];
    if (v === null || budgetOf(key) !== null) continue;
    const what =
      v === undefined ? 'is missing - set a number, or null to turn it off' : `is ${shown(v)}, not a whole number or null`;
    fail('budget', '', 0, `CONFIG.budgets.${key} ${what}`);
  }
  for (const f of topFiles) {
    const limit = budgetOf(f);
    if (limit === null) continue;
    const n = size(f);
    verifyWarn(n <= limit, 'budget', f, 0, `${n} bytes, budget ${limit} - move content into path-scoped rules`);
  }
  const processLimit = budgetOf('process.md');
  if (processLimit !== null && processFile) {
    const n = size(processFile);
    verifyWarn(n <= processLimit, 'budget', processFile, 0, `${n} bytes, budget ${processLimit} - move detail into reference files`);
  }
  const ruleLimit = budgetOf('rule');
  for (const f of ruleLimit === null ? [] : ruleFiles) {
    const n = size(f);
    verifyWarn(n <= ruleLimit, 'budget', f, 0, `${n} bytes, budget ${ruleLimit} - split or trim it`);
  }
  const stateLimit = budgetOf('stateFile');
  for (const f of stateLimit === null ? [] : listStateFiles()) {
    const n = size(f);
    verifyWarn(n <= stateLimit, 'budget', f, 0, `${n} bytes, budget ${stateLimit} - archive finished entries`);
  }
  const skillLimit = budgetOf('skillLines');
  for (const f of skillLimit === null ? [] : skillFiles) {
    const n = read(f).replace(/\n$/, '').split('\n').length;
    verifyWarn(n <= skillLimit, 'budget', f, 0, `${n} lines, budget ${skillLimit} - move detail into reference files`);
  }

  // 2b. hard-limit: a host reads at most this many bytes of the file and drops the rest, so over it is a failure.
  const HARD_LIMIT_HOSTS = { 'AGENTS.md': 'Codex' };
  const hardLimits = CONFIG.hardLimits ?? {};
  if (typeof hardLimits !== 'object' || Array.isArray(hardLimits)) {
    fail('hard-limit', '', 0, `CONFIG.hardLimits is ${shown(hardLimits)}, not an object`);
  } else {
    for (const [key, limit] of Object.entries(hardLimits)) {
      if (limit === null) continue;
      if (!Number.isInteger(limit) || limit < 0) {
        fail('hard-limit', '', 0, `CONFIG.hardLimits.${key} is ${shown(limit)}, not a whole number or null`);
        continue;
      }
      if (!isFile(key)) continue;
      const n = size(key);
      const host = HARD_LIMIT_HOSTS[key] ?? 'host';
      verify(n <= limit, 'hard-limit', key, 0, `${n} bytes, over the ${host} hard read limit ${limit}: the host drops the rest - move content out`);
    }
  }

  // 3. rule-paths
  const ruleNames = new Set();
  for (const f of ruleFiles) {
    ruleNames.add(f.slice(CONFIG.rulesDir.length + 1));
    const globs = parsePaths(read(f));
    const hasPaths = Boolean(globs && globs.length > 0);
    verify(
      hasPaths,
      'rule-paths',
      f,
      0,
      'has no non-empty `paths:` frontmatter list - an unscoped rule loads in every session',
    );
    if (!hasPaths) continue;
    for (const glob of globs) {
      verify(
        files.some((t) => matchGlob(t, glob)),
        'rule-paths',
        f,
        0,
        `glob \`${glob}\` matches no file in the repo - the rule never loads for it`,
      );
    }
  }

  // 4. rule-index
  // The index is the markdown section (its heading up to the next heading of the same or a higher level)
  // that holds the first bullet naming an existing rule file. Bullets elsewhere (a "key docs" list) are not
  // part of it. With no such bullet there is no index section: every rule file is missing, no extras.
  const indexExists = isFile(CONFIG.indexFile);
  if (ruleDirExists && indexExists) {
    const lines = proseLines(read(CONFIG.indexFile));
    // A nested rule is indexed by its path under the rules dir (`web/react.md`); a slash bullet that names
    // no rule file is another doc, not an index entry.
    const bulletOf = (line) => {
      const name = line.match(/^[ \t]*[-*] `([^`]+\.md)`[ \t]*(?:—|–|-|:)(?:\s|$)/)?.[1];
      return name && (!name.includes('/') || ruleNames.has(name)) ? name : undefined;
    };
    const levelOf = (line) => line.match(/^ {0,3}(#{1,6})(?:[ \t]|$)/)?.[1].length ?? 0;
    const first = lines.findIndex((l) => ruleNames.has(bulletOf(l) ?? ''));
    const indexed = new Set();
    if (first !== -1) {
      let start = first;
      while (start > 0 && !levelOf(lines[start])) start -= 1;
      const level = levelOf(lines[start]) || 7; // no heading above: the section ends at the first heading
      let end = first + 1;
      while (end < lines.length && !(levelOf(lines[end]) && levelOf(lines[end]) <= level)) end += 1;
      for (const l of lines.slice(start, end)) if (bulletOf(l)) indexed.add(bulletOf(l));
    }
    for (const n of ruleNames) {
      verify(
        indexed.has(n),
        'rule-index',
        CONFIG.indexFile,
        0,
        `${CONFIG.rulesDir}/${n} is missing from the rules index - add a line like: - \`${n}\` — what it covers`,
      );
    }
    for (const n of indexed) {
      verify(
        ruleNames.has(n),
        'rule-index',
        CONFIG.indexFile,
        0,
        `indexes ${n}, which does not exist in ${CONFIG.rulesDir}/`,
      );
    }
  }

  // 5. links and 6. paths cite files that may be gitignored (a registry kept out of the repo by design): a cited
  // path that is absent but ignored passes. Candidates are collected first so git is asked once per run.
  const refs = [];
  const ref = (check, file, line, cands, detail) => refs.push({ check, file, line, cands: [].concat(cands), detail });

  // 5. links
  for (const f of docFiles) {
    proseLines(read(f)).forEach((line, i) => {
      const noCode = line.replace(/`[^`]*`/g, (s) => ' '.repeat(s.length));
      for (const m of noCode.matchAll(/\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
        const target = m[1].split('#')[0];
        if (!target || /^[a-z][a-z0-9+.-]*:/i.test(target)) continue; // anchor, http:, mailto:
        let decoded = target;
        try {
          decoded = decodeURI(target);
        } catch {
          // keep the raw target
        }
        // A relative link is read against the citing file's directory and, where that fails, against the
        // repository root: a nested file (a rule, a skill) often links `docs/x.md` meaning the repository's.
        // A link is a URL path: its root-relative form is built with `/` whatever the platform.
        const rootRel = posix.normalize(decoded.startsWith('/') ? decoded.slice(1) : decoded);
        const escapes = rootRel === '..' || rootRel.startsWith('../');
        const cands = decoded.startsWith('/')
          ? [rootRel]
          : [...new Set([normalize(join(dirname(f), decoded)), ...(escapes ? [] : [rootRel])])];
        ref('links', f, i + 1, cands, `link target \`${target}\` does not exist`);
      }
    });
  }

  // 6. paths
  const absent = new Set(CONFIG.intentionallyAbsent);
  // A prefix counts only when the directory it names (up to its last `/`) exists at the root, so a monorepo's
  // workspace-relative citations (`src/x.ts` in a rule for one app) are not read as root paths.
  const prefixes = CONFIG.pathPrefixes.filter((p) => !p.includes('/') || isDir(p.slice(0, p.lastIndexOf('/'))));
  for (const f of docFiles) {
    proseLines(read(f)).forEach((line, i) => {
      for (const m of line.matchAll(/`([^`\n]+)`/g)) {
        const span = m[1].trim().replace(/[:,;.]+$/, '');
        if (!prefixes.some((p) => span.startsWith(p))) continue;
        if (/\s/.test(span) || /[*?[{]/.test(span) || /<[^>]*>/.test(span)) continue;
        const p = span.replace(/#.*$/, '').replace(/:\d+(-\d+)?$/, '').replace(/\/$/, '');
        if (absent.has(p) || absent.has(span)) continue;
        ref('paths', f, i + 1, [p], `\`${span}\` does not exist - fix the path or say what replaced it`);
      }
    });
  }
  const ignored = gitIgnored(refs.flatMap((r) => r.cands).filter((p) => !exists(p)));
  for (const r of refs) verify(r.cands.some((p) => exists(p) || ignored.has(p)), r.check, r.file, r.line, r.detail);

  // 7. frontmatter
  const WRITE_TOOLS = /\b(Bash|Edit|Write|NotebookEdit)\b/g;
  const fieldText = (field) => (field ? [field.value, ...field.extra].join(' ') : '');
  for (const f of [...skillFiles, ...agentFiles]) {
    const isAgent = agentFiles.includes(f);
    const fm = frontmatter(read(f));
    verify(Boolean(fm), 'frontmatter', f, 1, 'has no frontmatter');
    if (!fm) continue;
    for (const key of ['name', 'description']) {
      const field = fm.fields.get(key);
      verify(
        Boolean(field && (field.value !== '' || field.extra.length > 0)),
        'frontmatter',
        f,
        0,
        `missing \`${key}\``,
      );
    }
    const desc = fm.fields.get('description');
    if (desc && desc.value !== '' && !/^['"|>]/.test(desc.value)) {
      // An unquoted ": " or " #" opens a second YAML mapping or a comment: strict parsers drop the file.
      verify(
        !/: |\s#/.test(desc.value),
        'frontmatter',
        f,
        0,
        'plain `description` contains ": " or " #" - quote the value',
      );
    }
    if (isAgent) {
      const tools = fm.fields.get('tools');
      verify(Boolean(tools), 'frontmatter', f, 0, 'agent is missing `tools:`');
      if (tools && claimsReadOnly(`${fieldText(desc)}\n${fm.body}`)) {
        const held = [...new Set(fieldText(tools).match(WRITE_TOOLS) ?? [])];
        verify(
          held.length === 0,
          'frontmatter',
          f,
          0,
          `agent says "read-only" but lists ${held.join(', ')} in \`tools\``,
        );
      }
    }
  }

  // 8. secrets (values are never printed)
  for (const f of docFiles) {
    const lines = read(f).split('\n');
    const hits = [];
    lines.forEach((line, i) => {
      for (const [name, re] of SECRET_PATTERNS) if (re.test(line)) hits.push([i + 1, name]);
    });
    checks += 1;
    for (const [line, name] of hits) {
      fail('secrets', f, line, `looks like a secret (${name}); value masked`);
    }
  }

  // 9. base
  if (baseTarget !== null) {
    verifyWarn(
      baseTotal <= baseTarget,
      'base',
      '',
      0,
      `every session loads ${baseTotal} bytes from this repository, budget ${baseTarget} - \`--base\` lists the files`,
    );
  }

  // 10. citations
  if (isFile('AGENTS.md')) checkCitations(proseLines(read('AGENTS.md')));

  // A quoted citation holds while AGENTS.md has the name or the words; `› A` while a name is A, begins A
  // ("› Gates apply") or A begins it ("› Context" for "Context budget and reporting").
  // processFile holds the blocks moved out of AGENTS.md: `process.md` › A and its path › A hold against it the same
  // way, and an `AGENTS.md` › A that fails where processFile has A says to cite process.md.
  function checkCitations(agentsMd) {
    const holder = (lines) => {
      const names = sectionNames(lines);
      const words = nameKey(lines.join(' '));
      return (name, quoted) => {
        const key = nameKey(name);
        if (names.has(key)) return true;
        if (quoted) return words.includes(key);
        return [...names].some((n) => key.startsWith(`${n} `) || n.startsWith(`${key} `));
      };
    };
    const holds = holder(agentsMd);
    // a bound processFile that is missing holds nothing: a citation of it fails rather than going unchecked
    const missing = !processFile && CONFIG.processFile ? CONFIG.processFile : null;
    const inProcess = processFile ? holder(proseLines(read(processFile))) : missing ? () => false : null;
    const moved = (name) => (inProcess?.(name, false) ? ` - it moved: cite \`process.md\` › ${name}` : null);
    const exempt = new Set(CONFIG.citeExempt ?? []);
    const citeRes = (CONFIG.citeFiles ?? []).map(globToRegExp);
    // A glob may match a directory git lists as one entry (a submodule, a symlinked directory): files only.
    const citing = [...new Set([...docFiles, ...(processFile ? [processFile] : []), ...files.filter((f) => citeRes.some((re) => re.test(f)))])].filter(isFile);
    const cites = (line) => line.includes('AGENTS.md') || (inProcess !== null && line.includes('process.md'));
    for (const f of citing.filter((p) => !exempt.has(p))) {
      const text = read(f);
      if (!cites(text)) continue;
      const lines = f.endsWith('.md') ? proseLines(text) : text.split('\n');
      lines.forEach((line, i) => {
        if (!cites(line)) return;
        const following = lines.slice(i + 1, i + 3).map((l) => l.replace(COMMENT_MARKER, ''));
        for (const { names: cited, quoted } of citationsIn(line, following)) {
          for (const name of cited) {
            verify(
              holds(name, quoted),
              'citations',
              f,
              i + 1,
              quoted
                ? `cites "${name}", which AGENTS.md no longer has as a heading, a bold lead or its words${moved(name) ?? ' - cite what replaced it'}`
                : `cites \`AGENTS.md\` › ${name}, which names no heading or bold lead of AGENTS.md${moved(name) ?? ' - cite the section by its name, ended by punctuation'}`,
            );
          }
        }
        if (!inProcess) return;
        for (const { names: cited, quoted } of citationsIn(line.replaceAll(processFile ?? missing, 'process.md'), following, 'process.md')) {
          for (const name of cited) {
            verify(
              inProcess(name, quoted),
              'citations',
              f,
              i + 1,
              missing
                ? `cites \`process.md\` › ${name}, but ${missing} does not exist - write it or cite AGENTS.md`
                : quoted
                  ? `cites "${name}", which ${processFile} no longer has as a heading, a bold lead or its words - cite what replaced it`
                  : `cites \`process.md\` › ${name}, which names no heading or bold lead of ${processFile} - cite the section by its name, ended by punctuation`,
            );
          }
        }
      });
    }
  }
}

if (ROOT && rulesForAt === -1 && !wantBase) finish();
