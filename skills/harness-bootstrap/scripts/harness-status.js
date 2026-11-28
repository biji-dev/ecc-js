#!/usr/bin/env node
// harness-bootstrap harness-status (generated 2026-10-19)
// [M] mechanism: this whole file ships as-is. It has no [B] binding lines; it reads
// the target repository and never writes anything.
//
// Usage:
//   node harness-status.js <repo>                 JSON report on stdout
//   node harness-status.js <repo> --text          human-readable report
//   node harness-status.js <repo> --hash <spec>.. sha256 lines, spec = path or path#block
//   node harness-status.js <repo> --base <path|path#block> [--history <clone>]
//                                                 the template text a manifest entry was
//                                                 generated from, found by its templateSha256
//                                                 in this skill's git history: the base of an
//                                                 upgrade's three-way merge (upgrade.md); for a
//                                                 block, the whole template, markers and all
// Exit 0 on success, 2 on bad arguments or a missing path/block, 1 when --base finds no commit
// that holds the base.
//
// Read-only: the only commands run are `git rev-parse --show-toplevel`,
// `git rev-parse --git-path hooks` (finds the hooks directory of a linked worktree, a
// submodule, or a core.hooksPath, including a relative or ~/ path),
// `git rev-parse --git-common-dir` (finds the main checkout, where the registry lives, as the
// commit guard does), `git check-ignore -q` (a gitignored scaffold that is absent reads
// `ignored`), `git ls-files --cached --others --exclude-standard -z` (the files git knows: the
// foundation check and the grant check count a test file only when git would not ignore it; the grant check also reads `git ls-files --cached -z`, to count only tracked files) and, for --base, `git log` and `git cat-file blob` in this skill's own repository
// or the clone --history names. This is an accepted deviation from "git config --get /
// ls-files only": none of them writes, every inherited GIT_* variable is removed (a git hook's
// GIT_DIR must not redirect the lookup) and GIT_OPTIONAL_LOCKS=0 is set so no git command
// refreshes the index. When git fails, or <repo> is not itself a repository top level, the
// hooks directory falls back to <repo>/.git/hooks and nothing counts as ignored. Outside <repo>
// it reads only $CODEX_HOME/config.toml (default ~/.codex/config.toml) for
// project_doc_max_bytes, and this skill's own templates/: each template-backed entry's
// `template` state compares the template it names with the templateSha256 its manifest
// recorded. A v14 repository (.agents/harness.json and no manifest) also has the host runtime
// read: $HARNESS_HOME (default ~/.agents/harness) runtime/<current or the pinned version>/
// INSTALLED.json and that copy's templates/scripts/lib/harness-due-core.mjs.
//
// Hazard ids of a v14 repository: bindings-invalid, runtime-missing, stub-missing, stub-foreign.
// Its proposals: migrate-check, and bindings-large for a bindings file over the 150-line budget (DEC-78).
// Its lineage verdict is `v14` (source `harness.json`); no template-copy hazard and no legacy
// fingerprint applies, and its proposal is `run harness migrate --check`.
//
// Hazard ids that read the standing grant (skillVersion 10): grant-line-missing,
// push-deploys-missing, production-missing, grant-without-machine-gates. Below 10 the same gaps
// are `proposals` (the v10 upgrade's cards), not hazards.
//
// The read-only claim rule is exported (READONLY_CLAIM) so the agent-docs lint can use the
// same regex: `require('./harness-status.js').READONLY_CLAIM`.
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const { spawnSync } = require('child_process');

const SKIP_DIRS = new Set(['node_modules', '.git', '.worktrees', 'dist', 'build', 'coverage']);
const MAX_READ = 2 * 1024 * 1024;
const MANIFEST = '.agents/harness-manifest.json';
// v14 (harness migrate --apply): the bindings file, a size warning over BINDINGS_MAX_LINES lines and a problem
// over BINDINGS_HARD_LINES (templates/scripts/lib/bindings.mjs MAX_LINES and MAX_HARD_LINES, DEC-78), and the
// four git stubs (runtime/stubs/index.mjs), each with this second line
const HARNESS_JSON = '.agents/harness.json';
const BINDINGS_MAX_LINES = 150;
const BINDINGS_HARD_LINES = 1000;
const V14_VERSION = 14;
const STUB_NAMES = ['pre-commit', 'pre-merge-commit', 'reference-transaction', 'pre-push'];
const STUB_MARK = '# harness v14 git stub:';
const RUNTIME_DUE_CORE = 'templates/scripts/lib/harness-due-core.mjs';
const RUNTIME_MISSING = 'no harness runtime on this host: harness install';
// skillVersion 9 keeps the run's blocks in PROCESS_FILE: AGENTS.md is loaded by every session and Codex run
const PROCESS_FILE = '.agents/skills/task-runner/process.md';
const RUN_BLOCKS = ['types', 'tiers', 'gates', 'stops', 'scope', 'context', 'triggers', 'models'];
const PROCESS_VERSION = 9;
// skillVersion 10 adds the standing grant (the merge block's Grant: and Push deploys: lines) and
// the policy block's production: field; PROCESS_VERSION stays the version the run blocks moved
const GRANT_VERSION = 10;
const STAKES_LINE = /^\s*Stakes:/m;
const STAKES_PRODUCTION = /^\s*Stakes:.*?\bproduction:\s*(none|live)\b/m;
const GRANT_LINE = /^\s*Grant:(.*)$/m;
const PUSH_DEPLOYS_LINE = /^\s*Push deploys:\s*(yes|no)\b/im;
const TEST_FILE = /(^|\/)([^/]+\.(test|spec)\.[cm]?[jt]sx?|test_[^/]+\.py|[^/]+_test\.(py|go)|[^/]+_spec\.rb)$/;
// the skill this script ships in: a template-backed manifest entry names a file under its
// templates/ (`template`) and that file's hash when the entry was generated (`templateSha256`)
const SKILL_DIR = path.join(__dirname, '..');
const TEMPLATE_STATES = ['current', 'newer', 'gone', 'unrecorded', 'invalid'];
// The skill version from which every install takes each template, read from the shipped copies: the
// version that shipped it, or made it core (leftover-processes.mjs, optional to v10); 6 stands for v6
// or before. A core template an install lacks is the upgrade's new file when it is newer than the
// install's skillVersion, else a file the install never took; a template not listed counts as new.
// A template a version adds or makes core goes under that version.
const TEMPLATES_SINCE = {
  6: [
    'templates/agents-rules.md', 'templates/command-guard.mjs', 'templates/context-budget.mjs',
    'templates/edit-guard.mjs', 'templates/harness-guard.sh', 'templates/harness-models.json',
    'templates/run-gates.sh', 'templates/scripts/check-agent-docs.mjs',
    'templates/scripts/claude-run.mjs', 'templates/scripts/codex-run.mjs',
    'templates/scripts/docs-drift.mjs', 'templates/scripts/estimate.mjs',
    'templates/scripts/harness-due.mjs', 'templates/scripts/harness-host.mjs',
    'templates/scripts/intake.mjs', 'templates/scripts/lib/check-agent-docs.test.mjs',
    'templates/scripts/lib/claude-run-core.mjs', 'templates/scripts/lib/claude-run-core.test.mjs',
    'templates/scripts/lib/codex-run-core.mjs', 'templates/scripts/lib/codex-run-core.test.mjs',
    'templates/scripts/lib/command-guard.test.mjs', 'templates/scripts/lib/context-budget.test.mjs',
    'templates/scripts/lib/docs-drift-core.mjs', 'templates/scripts/lib/docs-drift-core.test.mjs',
    'templates/scripts/lib/edit-guard.test.mjs', 'templates/scripts/lib/estimate-core.mjs',
    'templates/scripts/lib/estimate-core.test.mjs', 'templates/scripts/lib/harness-due-core.mjs',
    'templates/scripts/lib/harness-due-core.test.mjs', 'templates/scripts/lib/harness-guard.test.mjs',
    'templates/scripts/lib/harness-host-core.mjs', 'templates/scripts/lib/harness-host-core.test.mjs',
    'templates/scripts/lib/intake-core.mjs', 'templates/scripts/lib/intake-core.test.mjs',
    'templates/scripts/lib/retro-core.mjs', 'templates/scripts/lib/retro-core.test.mjs',
    'templates/scripts/lib/retro-gather.mjs', 'templates/scripts/lib/review-gate-core.mjs',
    'templates/scripts/lib/review-gate-core.test.mjs', 'templates/scripts/lib/run-counted-core.mjs',
    'templates/scripts/lib/run-counted-core.test.mjs', 'templates/scripts/lib/run-gates.test.mjs',
    'templates/scripts/lib/run-sources.mjs', 'templates/scripts/lib/unit-cost-core.mjs',
    'templates/scripts/lib/unit-cost-core.test.mjs', 'templates/scripts/lib/unit-record-core.mjs',
    'templates/scripts/lib/unit-record-core.test.mjs', 'templates/scripts/lib/unit-step-core.mjs',
    'templates/scripts/lib/unit-step-core.test.mjs', 'templates/scripts/retro.mjs',
    'templates/scripts/review-gate.mjs', 'templates/scripts/run-counted.mjs',
    'templates/scripts/unit-cost.mjs', 'templates/scripts/unit-record.mjs',
    'templates/scripts/unit-step.mjs', 'templates/unit-stack.sh', 'templates/workflows/review.workflow.js',
  ],
  7: [
    'templates/scripts/lib/run-status.mjs', 'templates/scripts/lib/run-status.test.mjs',
  ],
  8: [
    'templates/scripts/lib/session-resume.test.mjs', 'templates/session-resume.mjs',
  ],
  10: [
    'templates/scripts/lib/snapshot-tree.mjs', 'templates/scripts/lib/snapshot-tree.test.mjs',
  ],
  11: [
    'templates/leftover-processes.mjs',
    'templates/scripts/lib/admission-core.mjs', 'templates/scripts/lib/admission-core.test.mjs',
    'templates/scripts/lib/admission.mjs',
  ],
  13: [
    'templates/scripts/deploy-list.mjs', 'templates/scripts/lib/deploy-list-core.mjs',
    'templates/scripts/lib/deploy-list-core.test.mjs', 'templates/scripts/lib/review-gate.golden.json',
  ],
  14: [
    'templates/scripts/lib/bindings.mjs', 'templates/scripts/lib/bindings.test.mjs',
  ],
};
const TEMPLATE_SINCE = new Map(Object.entries(TEMPLATES_SINCE).flatMap(([v, ts]) => ts.map(t => [t, Number(v)])));
// where a template is installed when that is not its path below templates/ at some depth (the
// guard: its own hook, or the script husky and lefthook call)
const INSTALLED_AS = { 'templates/agents-rules.md': ['AGENTS.md#rules'], 'templates/harness-guard.sh': ['.githooks/pre-commit', '.githooks/harness-guard.sh'] };
const SKILL_ROOTS = ['.claude/skills', '.agents/skills'];
const DOCS = ['AGENTS.md', 'CLAUDE.md'];
const PLAN_SKILLS = ['task-runner', 'segment-runner', 'phase-preflight', 'workstream-sweep'];
const CHANGE_SKILLS = ['change-workflow', 'crosscheck', 'verify'];
const PLAN_AGENTS = ['plan-conformance-auditor.md', 'claim-auditor.md'];
const CHANGE_AGENTS = ['crosscheck-auditor.md', 'implementer.md'];
const MARKER = /^\s*<!-- harness:(begin|end) (\S+) -->\s*$/;
const WRITE_TOOLS = new Set(['Bash', 'Edit', 'Write', 'NotebookEdit']);
// A claim of read-only: the words "read-only" not directly preceded by a negation
// (not, never, no longer, isn't / aren't / wasn't ..., optionally followed by "a").
// "you hold Bash, so you are not read-only" is therefore not a claim.
const READONLY_CLAIM = /(?<!\b(?:not|never|no longer|\w+n['\u2019]t)\s+(?:a\s+)?)\bread-only\b/i;
const CODEX_DEFAULT_BYTES = 32768;
const V2_CORE_SKILLS = new Set(['task-runner']);
const NEUTRAL_FILES = [
  'scripts/codex-run.mjs', 'scripts/lib/codex-run-core.mjs', 'scripts/check-agent-docs.mjs', 'scripts/run-gates.sh',
  'scripts/review-gate.mjs', 'scripts/docs-drift.mjs', 'scripts/unit-record.mjs', 'scripts/unit-cost.mjs', 'scripts/estimate.mjs',
  '.claude/hooks/context-budget.mjs', '.claude/hooks/command-guard.mjs', 'docs/plans/decision-log.md',
  'docs/harness/follow-ups.md', 'docs/follow-ups.md', 'docs/guides/agent-workflow.md',
  // v5
  'scripts/unit-step.mjs', 'scripts/retro.mjs', 'scripts/harness-due.mjs', 'scripts/run-counted.mjs', 'scripts/unit-stack.sh',
  'scripts/intake.mjs', 'scripts/harness-host.mjs', 'scripts/claude-run.mjs', '.agents/harness-models.json',
  '.claude/hooks/edit-guard.mjs', '.claude/hooks/leftover-processes.mjs',
  // v8
  '.claude/hooks/session-resume.mjs',
];
// harness-due's checks, from files alone: where its reports are, the phase in a row id, and each
// cadence in days. A report's date is in its name. The places below are the defaults
// (templates/scripts/lib/harness-due-core.mjs holds the same): the v5 place first, then the paths
// earlier installs used. A project that rebinds REPORTS or PHASE_OF in its installed core is read
// from that file as text (dueBindings) -- a kind written as 'path', "path" or null, a PHASE_OF
// written as a one-line regex literal -- and anything else keeps these.
const DUE_REPORTS = {
  preflight: ['docs/harness/reports/preflight-<phase>.md', 'docs/preflight/<phase>.md'],
  sweep: ['docs/harness/reports/sweep-<date>.md', 'docs/sweeps/<date>.md'],
  retro: ['docs/harness/reports/retro-<week>.md'],
  hygiene: ['docs/harness/reports/hygiene-<date>.md'],
};
const DUE_CORE = 'scripts/lib/harness-due-core.mjs';
const DUE_CORE_TEMPLATE = 'templates/scripts/lib/harness-due-core.mjs';
// harness-host's models file (templates/harness-models.json) and the wrapper
// each second family runs through (templates/scripts/lib/harness-host-core.mjs holds the same).
const MODELS_FILE = '.agents/harness-models.json';
const WRAPPER_OF = { codex: 'scripts/codex-run.mjs', claude: 'scripts/claude-run.mjs' };
// what a placeholder's value looks like in a report's file name (the core's PLACEHOLDERS)
const DUE_VALUE = { phase: /^[A-Za-z0-9][A-Za-z0-9_-]*$/, date: /^\d{4}-\d{2}-\d{2}$/, week: /^\d{4}-W\d{2}$/ };
const DUE_DAYS = { sweep: 7, retro: 7, hygiene: 14, p3: 14 };
const PHASE_OF = /^([A-Za-z]+-?\d+)[-.]\w/;
const LOG_FILES = ['docs/harness/log.md', 'docs/harness-log.md', 'harness/log.md'];
const FOLLOW_UP_FILES = ['docs/harness/follow-ups.md', 'docs/follow-ups.md', 'harness/follow-ups.md'];
const DAY_MS = 86400000;
const GUARD_RUN = /harness[- ]guard|commit guard|pre-commit/i;
const NEVER_AUTO = /never[- ]auto|never merged on agent output|manual review categories/i;
const POLICY_STATUS = /Never-auto policy:\s*(DRAFT|REVIEWED)/;
const LEGACY_POLICY_HEADING = /^#{1,6}\s.*\b(?:hot[ -]modules|critical[ -]code)\b/i;
const SECRET_PATTERNS = [
  [/(api[_-]?key|secret|token|password|passwd)\\?['"]?\s*[:=]\s*\\?['"]?[A-Za-z0-9_\-/+]{12,}/i, 'credential-like assignment'],
  [/AKIA[0-9A-Z]{16}/, 'AWS access key id'],
  [/sk-[A-Za-z0-9]{20,}/, 'API key with sk- prefix'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, 'private key header'],
];

let REPO = '';

function fail(message) {
  if (message) process.stderr.write(`harness-status: ${message}\n`);
  process.stderr.write(
    'usage: node harness-status.js <repo> [--text]\n' +
    '       node harness-status.js <repo> --hash <path|path#block>...\n' +
    '       node harness-status.js <repo> --base <path|path#block> [--history <clone>]\n'
  );
  process.exit(2);
}

// ---- file helpers -----------------------------------------------------------

function abs(rel) {
  return path.join(REPO, ...rel.split('/'));
}

function stat(rel) {
  try { return fs.statSync(abs(rel)); } catch { return null; }
}

function isFile(rel) {
  const s = stat(rel);
  return Boolean(s && s.isFile());
}

function isDir(rel) {
  const s = stat(rel);
  return Boolean(s && s.isDirectory());
}

function read(rel, cap = MAX_READ) {
  const s = stat(rel);
  if (!s || !s.isFile() || s.size > cap) return null;
  try { return fs.readFileSync(abs(rel), 'utf8'); } catch { return null; }
}

function norm(text) {
  return text.replace(/\r\n/g, '\n');
}

function sha(text) {
  return crypto.createHash('sha256').update(norm(text)).digest('hex');
}

/** Repo-relative posix path, or null when empty, absolute or escaping the repo. */
function safeRel(p) {
  if (typeof p !== 'string' || !p) return null;
  const n = path.posix.normalize(p.replace(/\\/g, '/'));
  if (n === '.' || n === '..' || n.startsWith('../') || n.startsWith('/') || /^[A-Za-z]:/.test(n)) return null;
  return n;
}

/** Files below startRel (not following symlinks, skipping SKIP_DIRS, .claude/worktrees and any
 *  directory that holds its own .git entry); maxDepth = directory levels below start. */
function walk(startRel, maxDepth = Infinity) {
  const out = [];
  (function rec(rel, depth) {
    let entries;
    try { entries = fs.readdirSync(abs(rel), { withFileTypes: true }); } catch { return; }
    entries.sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const e of entries) {
      const child = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (SKIP_DIRS.has(e.name) || depth >= maxDepth) continue;
        // another checkout (Claude Code worktrees, nested clones, submodules) is not this repo
        if (rel === '.claude' && e.name === 'worktrees') continue;
        if (fs.existsSync(path.join(abs(child), '.git'))) continue;
        rec(child, depth + 1);
      } else if (e.isFile()) {
        out.push(child);
      }
    }
  })(startRel, 0);
  return out;
}

/** The files git knows (tracked, plus untracked that .gitignore does not hide), sorted, with the
 *  walk's own exclusions (SKIP_DIRS segments, .claude/worktrees) kept. Gitignored files never
 *  count, so review scratch is not the project. When git fails, or <repo> is not itself a
 *  repository top level, it is walk('') as before. */
function projectFiles() {
  const out = isRepoTop() ? gitAt(REPO, ['ls-files', '--cached', '--others', '--exclude-standard', '-z']) : null;
  if (out === null) return walk('');
  return [...new Set(out.split('\0').filter(Boolean))]
    .filter(rel => !rel.split('/').some(seg => SKIP_DIRS.has(seg)) && !rel.startsWith('.claude/worktrees/') && isFile(rel))
    .sort();
}

/** The test files that count as the project's own for the grant check (not `own`, the harness's manifest
 *  entries): a tracked regular file, or a tracked symlink whose resolved target is a tracked file inside
 *  the project. A link to an ignored or outside file, or one that dangles (a fresh clone), proves no
 *  test: nothing in the repository would run. When git cannot list the files, a regular file found by
 *  the walk counts as before and a link never does. */
function projectTests(own) {
  const listed = isRepoTop() ? gitAt(REPO, ['ls-files', '--cached', '-z']) : null;
  const tracked = listed === null ? null : new Set(listed.split('\0').filter(Boolean));
  let top = null;
  try { top = fs.realpathSync(REPO); } catch { /* the repository is gone: no link resolves */ }
  const countsLink = rel => {
    if (tracked === null || top === null || !tracked.has(rel)) return false;
    let target;
    try { target = path.relative(top, fs.realpathSync(abs(rel))); } catch { return false; }
    return target !== '' && !target.startsWith('..') && !path.isAbsolute(target) && tracked.has(target.split(path.sep).join('/'));
  };
  const isLinkRel = rel => { try { return fs.lstatSync(abs(rel)).isSymbolicLink(); } catch { return false; } };
  return projectFiles().filter(rel => {
    if (!TEST_FILE.test(rel) || own.has(rel)) return false;
    if (isLinkRel(rel)) return countsLink(rel);
    return tracked === null || tracked.has(rel);
  });
}

/** True when a path sits below a directory named archive: finished work kept there is not budgeted. */
function inArchive(rel) {
  return rel.split('/').slice(0, -1).some(seg => seg.toLowerCase() === 'archive');
}

/** A skill directory's files by path relative to it: { text with CRLF normalized | null when unreadable }. */
function skillFiles(root) {
  const out = new Map();
  for (const rel of walk(root)) {
    const text = read(rel, Infinity);
    out.set(rel.slice(root.length + 1), text === null ? null : norm(text));
  }
  return out;
}

function skillNames(root) {
  try {
    return fs.readdirSync(abs(root))
      .filter(n => !n.startsWith('.') && isDir(`${root}/${n}`))
      .sort();
  } catch { return []; }
}

// ---- hashing and blocks -----------------------------------------------------

/** Text strictly between the begin and end marker lines of a block, or null. */
function blockText(text, block) {
  const ls = norm(text).split('\n');
  let begin = -1;
  for (let i = 0; i < ls.length; i += 1) {
    const m = ls[i].match(MARKER);
    if (!m || m[2] !== block) continue;
    if (m[1] === 'begin' && begin < 0) begin = i;
    else if (m[1] === 'end' && begin >= 0) return ls.slice(begin + 1, i).join('\n');
  }
  return null;
}

/** `path` or `path#block` → { rel (null when not repo-relative), block (null for a whole file) }. */
function splitSpec(spec) {
  const cut = spec.lastIndexOf('#');
  return { rel: safeRel(cut > 0 ? spec.slice(0, cut) : spec), block: cut > 0 ? spec.slice(cut + 1) : null };
}

function hashSpec(spec) {
  const { rel, block } = splitSpec(spec);
  if (!rel) return { error: `invalid path in ${spec}` };
  const text = read(rel, Infinity);
  if (text === null) return { error: `file not found: ${rel}` };
  if (block === null) return { hash: sha(text) };
  const inner = blockText(text, block);
  if (inner === null) return { error: `block not found: ${rel}#${block}` };
  return { hash: sha(inner) };
}

// ---- git --------------------------------------------------------------------

/** Environment for git: every inherited GIT_* variable removed (GIT_DIR, GIT_WORK_TREE,
 *  GIT_INDEX_FILE ... are set inside hooks and would point git at some other repository). */
function gitEnv() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key];
  env.GIT_OPTIONAL_LOCKS = '0';
  return env;
}

function gitOut(args) {
  const r = spawnSync('git', ['-C', REPO, ...args], { encoding: 'utf8', env: gitEnv() });
  if (r.error || r.status !== 0) return null;
  return r.stdout.replace(/\r?\n$/, '');
}

/** git in another directory (the skill's history), stdout untouched: a blob is printed as it is. */
function gitAt(dir, args) {
  const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', env: gitEnv(), maxBuffer: 256 * 1024 * 1024 });
  if (r.error || r.status !== 0) return null;
  return r.stdout;
}

/** True when <repo> is itself a repository top level (not a plain directory nested in another one). */
function isRepoTop() {
  const top = gitOut(['rev-parse', '--show-toplevel']);
  if (!top) return false;
  try {
    return fs.realpathSync(top) === fs.realpathSync(REPO);
  } catch { return false; }
}

/** True when git reports <rel> as ignored (`git check-ignore -q`, exit 0). */
function isGitIgnored(rel) {
  if (!isRepoTop()) return false;
  const r = spawnSync('git', ['-C', REPO, 'check-ignore', '-q', '--', rel], { encoding: 'utf8', env: gitEnv() });
  return !r.error && r.status === 0;
}

/** Directory git runs hooks from: linked worktrees, submodules and core.hooksPath included.
 *  Only a repository whose top level IS <repo> counts: a plain directory nested inside another
 *  repository must not inherit that outer repository's hooks (it falls back to <repo>/.git/hooks). */
function hooksDir() {
  const fallback = path.join(REPO, '.git', 'hooks');
  if (!isRepoTop()) return fallback;
  const out = gitOut(['rev-parse', '--git-path', 'hooks']);
  return out ? path.resolve(REPO, out) : fallback;
}

/** AGENTS.md / CLAUDE.md that exist, one per real file (CLAUDE.md -> AGENTS.md counts once). */
function docFiles() {
  const seen = new Set();
  const out = [];
  for (const rel of DOCS) {
    let real;
    try { real = fs.realpathSync(abs(rel)); } catch { continue; }
    if (seen.has(real)) continue;
    seen.add(real);
    out.push(rel);
  }
  return out;
}

function readAbs(file) {
  try {
    const s = fs.statSync(file);
    return s.isFile() && s.size <= MAX_READ ? fs.readFileSync(file, 'utf8') : null;
  } catch { return null; }
}

/** project_doc_max_bytes from $CODEX_HOME/config.toml (default ~/.codex/config.toml), else Codex's default. */
function codexLimit() {
  const home = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
  const file = path.join(home, 'config.toml');
  const text = readAbs(file);
  const m = text === null ? null : /^\s*project_doc_max_bytes\s*=\s*([0-9_]+)\s*(?:#.*)?$/m.exec(norm(text));
  const bytes = m ? Number(m[1].replace(/_/g, '')) : 0;
  return bytes > 0 ? { bytes, source: file } : { bytes: CODEX_DEFAULT_BYTES, source: 'Codex default' };
}

/** Text with every balanced harness marker block (markers included) removed. */
function stripMarkerBlocks(text) {
  const ls = norm(text).split('\n');
  const skip = new Array(ls.length).fill(false);
  for (let i = 0; i < ls.length; i += 1) {
    const m = ls[i].match(MARKER);
    if (!m || m[1] !== 'begin') continue;
    for (let j = i + 1; j < ls.length; j += 1) {
      const e = ls[j].match(MARKER);
      if (!e) continue;
      if (e[1] === 'end' && e[2] === m[2]) {
        for (let k = i; k <= j; k += 1) skip[k] = true;
        i = j;
      }
      break;
    }
  }
  return ls.filter((_, i) => !skip[i]).join('\n');
}

/** The registry as the commit guard finds it: in the main checkout, so every linked worktree of the
 *  clone reads the same lock (`git rev-parse --git-common-dir`). { rel, text }: rel is relative to
 *  <repo> (`../../.claude/registry.md` from a worktree two levels below the main checkout), text null
 *  when there is no such file. Outside a repository top level it is <repo>'s own. `want` is the registry
 *  relative to the main checkout: .claude/registry.md, or a v14 repository's harness.json `registry`. */
function registryAt(want = '.claude/registry.md') {
  let rel = want;
  let file = abs(rel);
  const common = isRepoTop() ? gitOut(['rev-parse', '--git-common-dir']) : null;
  const dir = common ? path.resolve(REPO, common) : null;
  if (dir && path.basename(dir) === '.git') {
    let main = path.dirname(dir);
    let here = REPO;
    try { main = fs.realpathSync(main); here = fs.realpathSync(REPO); } catch { /* keep the unresolved paths */ }
    file = path.join(main, ...want.split('/'));
    rel = path.relative(here, file).split(path.sep).join('/');
  }
  return { rel, text: readAbs(file) };
}

/** Held rows of the registry: rows inside the active markers whose first cell is a number >= 1. */
function registryHeld(registry) {
  const text = registry.text;
  if (text === null) return null;
  const ls = norm(text).split('\n');
  const b = ls.findIndex(l => l.includes('<!-- harness:active -->'));
  const e = ls.findIndex(l => l.includes('<!-- /harness:active -->'));
  const scoped = b >= 0 && e > b;
  const rows = scoped ? ls.slice(b + 1, e) : ls;
  const held = rows.filter(l => {
    const m = l.match(/^\s*\|\s*(\d+)\s*\|/);
    return m && Number(m[1]) >= 1;
  }).length;
  return { path: registry.rel, held, scope: scoped ? 'active-markers' : 'whole-file' };
}

/** The installed guard and its ID_PATTERN: { file, pattern } for the first candidate with an
 *  ID_PATTERN='...' line (hooks dir, a guard named in husky / lefthook, .githooks, scripts), else null. */
function guardIdPattern() {
  const re = /^ID_PATTERN='([^']*)'/m;
  const found = (file, text) => {
    const m = text === null ? null : re.exec(norm(text));
    return m ? { file, pattern: m[1] } : null;
  };
  const hookFile = path.join(hooksDir(), 'pre-commit');
  const inRepo = path.relative(REPO, hookFile).split(path.sep).join('/');
  const hit = found(inRepo && !inRepo.startsWith('..') && !path.isAbsolute(inRepo) ? inRepo : hookFile, readAbs(hookFile));
  if (hit) return hit;
  for (const src of ['.husky/pre-commit', 'lefthook.yml']) {
    const text = read(src);
    const named = text === null ? null : /[\w./-]*harness-guard\.sh/.exec(text);
    const rel = named ? safeRel(named[0]) : null;
    const got = rel ? found(rel, read(rel)) : null;
    if (got) return got;
  }
  for (const rel of ['.githooks/harness-guard.sh', 'scripts/harness-guard.sh']) {
    const got = found(rel, read(rel));
    if (got) return got;
  }
  return null;
}

/** Cells of a registry data row: the trimmed text between its pipes. */
function tableCells(line) {
  const t = line.trim();
  if (!t.startsWith('|')) return null;
  return t.replace(/^\|/, '').replace(/\|$/, '').split('|').map(c => c.trim());
}

/** The markdown tables in `text`: each one's lower-cased header names and its data rows' cells. */
function mdTables(text) {
  const out = [];
  const ls = norm(text).split('\n');
  for (let i = 0; i + 1 < ls.length; i += 1) {
    if (!/^\s*\|/.test(ls[i]) || !/^\s*\|?\s*:?-{3,}/.test(ls[i + 1])) continue;
    const names = tableCells(ls[i]).map(c => c.replace(/^[\u2605*\s]+/, '').toLowerCase());
    const rows = [];
    let j = i + 2;
    for (; j < ls.length && /^\s*\|/.test(ls[j]); j += 1) rows.push(tableCells(ls[j]));
    out.push({ names, rows });
    i = j - 1;
  }
  return out;
}

/** A report template -> { template, dir, head, tail, key }, or null when harness-due could not read it
 *  either: not repo-relative, or a file name that does not carry exactly one of <phase>, <date>, <week>. */
function reportPlace(template) {
  const rel = safeRel(template);
  if (!rel) return null;
  const dir = path.posix.dirname(rel);
  const base = path.posix.basename(rel);
  const keys = [...base.matchAll(/<(\w+)>/g)].map(m => m[1]);
  if (/[<>]/.test(dir) || keys.length !== 1 || !Object.prototype.hasOwnProperty.call(DUE_VALUE, keys[0])) return null;
  const [head, tail] = base.split(`<${keys[0]}>`);
  return { template: rel, dir, head: head.toLowerCase(), tail: tail.toLowerCase(), key: keys[0] };
}

/** harness-due's bindings from the installed core, read as text and never imported: where each kind's
 *  reports are (a list of places, or null: bound to null, never due) and the phase in a row id (a
 *  RegExp, or null when PHASE_OF is a function or an expression this script cannot run). The core is
 *  the manifest entry whose template is the due core, else scripts/lib/harness-due-core.mjs; in a v14
 *  repository it is the host runtime's copy (`runtimeCore`, an absolute path). REPORTS is read in either
 *  form, `export const REPORTS = {` ... `};` or `export const REPORTS = b('harness-due-core', 'REPORTS', {`
 *  ... `});`. A v14 repository's harness.json (`bound`) comes first: bindings['harness-due-core'].REPORTS
 *  (kind -> place or null; a kind it does not name falls through) and .PHASE_OF (a regex source, or
 *  {re, flags}). A kind written any other way, a missing block or line, or no core keeps the defaults above. */
function dueBindings(rawEntries, bound = null, runtimeCore = null) {
  const out = { reports: {}, phase: PHASE_OF };
  for (const kind of Object.keys(DUE_REPORTS)) out.reports[kind] = DUE_REPORTS[kind].map(reportPlace);
  const entry = rawEntries.find(e => e && typeof e === 'object' && e.template === DUE_CORE_TEMPLATE);
  const named = entry ? safeRel(entry.path) : null;
  const texts = runtimeCore !== null ? [readAbs(runtimeCore)] : [named, DUE_CORE].filter(Boolean).map(rel => read(rel));
  const text = texts.find(t => t !== null);
  if (text !== undefined) dueFromCore(norm(text), out);
  const own = bound && bound.bindings && typeof bound.bindings === 'object' ? bound.bindings['harness-due-core'] : null;
  if (!own || typeof own !== 'object' || Array.isArray(own)) return out;
  const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const reports = own.REPORTS;
  if (reports && typeof reports === 'object' && !Array.isArray(reports)) {
    for (const kind of Object.keys(DUE_REPORTS)) {
      if (!has(reports, kind)) continue;
      const place = typeof reports[kind] === 'string' ? reportPlace(reports[kind]) : null;
      if (reports[kind] === null) out.reports[kind] = null;
      else if (place) out.reports[kind] = [place];
    }
  }
  if (has(own, 'PHASE_OF')) {
    const p = own.PHASE_OF;
    const source = typeof p === 'string' ? p : p && typeof p === 'object' && typeof p.re === 'string' ? p.re : null;
    const flags = p && typeof p === 'object' && typeof p.flags === 'string' ? p.flags.replace(/[gy]/g, '') : '';
    out.phase = null;
    try { if (source !== null) out.phase = new RegExp(source, flags); } catch { out.phase = null; }
  }
  return out;
}

/** The REPORTS and PHASE_OF a core's text binds, written into `out` (dueBindings). */
function dueFromCore(src, out) {
  const form = /^export const REPORTS = (?:\{([\s\S]*?)^\};|b\(\s*['"]harness-due-core['"]\s*,\s*['"]REPORTS['"]\s*,\s*\{([\s\S]*?)^\}\);)/m.exec(src);
  const block = form ? [form[0], form[1] !== undefined ? form[1] : form[2]] : null;
  if (block) for (const kind of Object.keys(DUE_REPORTS)) {
    const bound = new RegExp(`^[ \\t]*${kind}[ \\t]*:[ \\t]*(?:'([^'\\\\\\n]*)'|"([^"\\\\\\n]*)"|(null))[ \\t]*,?[ \\t]*(?://.*)?$`, 'm').exec(block[1]);
    const place = bound && !bound[3] ? reportPlace(bound[1] !== undefined ? bound[1] : bound[2]) : null;
    if (bound && bound[3]) out.reports[kind] = null;
    else if (place) out.reports[kind] = [place];
  }
  const line = /^export const PHASE_OF\s*=\s*(.*)$/m.exec(src);
  if (line) {
    // a one-line regex literal is used as it is; a function or any other expression cannot be run here
    const literal = /^\/((?:[^/\\\n[]|\\.|\[(?:[^\]\\\n]|\\.)*\])+)\/([a-z]*)\s*;\s*(?:\/\/.*)?$/.exec(line[1].trim());
    out.phase = null;
    try { if (literal) out.phase = new RegExp(literal[1], literal[2].replace(/[gy]/g, '')); } catch { out.phase = null; }
  }
  return out;
}

// ---- v14 --------------------------------------------------------------------

/** .agents/harness.json: { path, lines, problem (null when valid), warning (the loader's size warning over the
 *  line budget, else null), data (the object, kept while it is a schema 1 object, as the runtime keeps it) }.
 *  Parsed here: this file stays CommonJS. */
function readBindingsFile() {
  const out = { path: HARNESS_JSON, lines: null, problem: null, warning: null, data: null };
  const raw = read(HARNESS_JSON, Infinity);
  if (raw === null) {
    out.problem = 'not a readable file';
    return out;
  }
  const text = norm(raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw);
  out.lines = text.trim() ? text.trimEnd().split('\n').length : 0;
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (e) {
    const pos = /position (\d+)/.exec(String(e && e.message));
    out.problem = pos ? `invalid JSON at position ${pos[1]}` : 'invalid JSON';
    return out;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) out.problem = 'not a JSON object';
  else if (parsed.schema !== 1) out.problem = typeof parsed.schema === 'number' ? `unknown schema ${parsed.schema}` : `unknown schema (${typeof parsed.schema})`;
  else {
    out.data = parsed;
    if (out.lines > BINDINGS_HARD_LINES) out.problem = `${out.lines} lines, over the ${BINDINGS_HARD_LINES}-line cap`;
    else if (out.lines > BINDINGS_MAX_LINES) out.warning = `${out.lines} lines, over the ${BINDINGS_MAX_LINES}-line budget: drop values that restate a default or that the project no longer uses`;
  }
  return out;
}

/** The host runtime a v14 repository runs: $HARNESS_HOME (else ~/.agents/harness) runtime/current, or the
 *  version harness.json `runtime` pins; `installed` is its INSTALLED.json (null: missing or unreadable). */
function runtimeOf(bound) {
  const home = process.env.HARNESS_HOME ? path.resolve(process.env.HARNESS_HOME) : path.join(os.homedir(), '.agents', 'harness');
  const version = bound && typeof bound.runtime === 'string' && bound.runtime !== '' ? bound.runtime : 'current';
  const dir = version === '.' || version === '..' || /[\\/\0]/.test(version) ? null : path.join(home, 'runtime', version);
  let installed = null;
  try {
    const j = dir === null ? null : JSON.parse(readAbs(path.join(dir, 'INSTALLED.json')));
    if (j && typeof j === 'object' && !Array.isArray(j)) {
      installed = { skillVersion: j.skillVersion === undefined ? null : j.skillVersion, pluginVersion: j.pluginVersion === undefined ? null : j.pluginVersion, at: typeof j.at === 'string' ? j.at : null };
    }
  } catch { installed = null; }
  return { home, version, dir, installed, dueCore: dir === null ? null : path.join(dir, ...RUNTIME_DUE_CORE.split('/')) };
}

/** Each git stub's state: ok (a file whose second line is the stub mark), missing or foreign. */
function stubStates() {
  const out = {};
  for (const name of STUB_NAMES) {
    const rel = `.githooks/${name}`;
    let st = null;
    try { st = fs.lstatSync(abs(rel)); } catch { st = null; }
    const text = st && st.isFile() ? read(rel) : null;
    out[name] = !st ? 'missing' : text !== null && (norm(text).split('\n')[1] || '').startsWith(STUB_MARK) ? 'ok' : 'foreign';
  }
  return out;
}

/** A v14 repository's bindings, runtime and stubs, with their hazards; `skillVersion` is the runtime's, else 14. */
function v14State(haz) {
  const bindings = readBindingsFile();
  if (bindings.problem) haz('bindings-invalid', bindings.problem, HARNESS_JSON);
  const runtime = runtimeOf(bindings.data);
  if (!runtime.installed) haz('runtime-missing', RUNTIME_MISSING);
  const stubs = stubStates();
  for (const name of STUB_NAMES) {
    if (stubs[name] === 'missing') haz('stub-missing', `the v14 git stub ${name} is missing: harness migrate --apply writes it`, `.githooks/${name}`);
    else if (stubs[name] === 'foreign') haz('stub-foreign', `not a v14 git stub (its second line does not start "${STUB_MARK}"): the hook is not the harness's; move it to .githooks/${name}.local`, `.githooks/${name}`);
  }
  const sv = runtime.installed ? runtime.installed.skillVersion : null;
  const skillVersion = Number.isInteger(sv) ? sv : typeof sv === 'string' && /^\d+$/.test(sv) ? Number(sv) : V14_VERSION;
  let hooksWired = false;
  try { hooksWired = fs.realpathSync(hooksDir()) === fs.realpathSync(abs('.githooks')); } catch { hooksWired = false; }
  return { bindings, runtime, stubs, skillVersion, hooksWired, stubsOk: STUB_NAMES.every(n => stubs[n] === 'ok') };
}

/** The reports at a kind's places (null: none), newest first: [{ rel, value, time }]. A week's time is its end. */
function dueReports(places) {
  const out = [];
  for (const place of places || []) {
    let names = [];
    try { names = fs.readdirSync(abs(place.dir)); } catch { continue; }
    for (const name of names) {
      const low = name.toLowerCase();
      if (low.length <= place.head.length + place.tail.length || !low.startsWith(place.head) || !low.endsWith(place.tail)) continue;
      const value = name.slice(place.head.length, name.length - place.tail.length);
      if (!DUE_VALUE[place.key].test(value)) continue;
      let time = NaN;
      if (place.key === 'week') {
        const [y, w] = value.split('-W').map(Number);
        const jan4 = Date.UTC(y, 0, 4);
        time = jan4 - ((new Date(jan4).getUTCDay() + 6) % 7) * DAY_MS + w * 7 * DAY_MS;
      } else if (place.key === 'date') {
        time = Date.parse(`${value}T00:00:00Z`);
      }
      out.push({ rel: place.dir === '.' ? name : `${place.dir}/${name}`, value, time });
    }
  }
  return out.sort((a, b) => (b.time || 0) - (a.time || 0));
}

/** Registry table cells inside the active markers (else the whole file), header and separator rows left out. */
function registryCells(registry) {
  const text = registry.text;
  if (text === null) return [];
  const ls = norm(text).split('\n');
  const b = ls.findIndex(l => l.includes('<!-- harness:active -->'));
  const e = ls.findIndex(l => l.includes('<!-- /harness:active -->'));
  const rows = b >= 0 && e > b ? ls.slice(b + 1, e) : ls;
  const isSep = l => /^\s*\|[\s|:-]*-[\s|:-]*$/.test(l);
  const out = [];
  rows.forEach((l, i) => {
    const cells = tableCells(l);
    if (!cells || isSep(l) || (i + 1 < rows.length && isSep(rows[i + 1]))) return;
    out.push(...cells);
  });
  return out;
}

/** The commit guard's hooks: a pre-commit hook in the hooks dir, or the guard in husky / lefthook
 *  (installed); the guard itself there, not just any pre-commit hook (guard); and whether a
 *  pre-merge-commit hook (mergeGuarded) and a reference-transaction hook (refGuarded) run it. */
function guardHooks() {
  // a guard in the hooks dir, or in husky / lefthook; each must be paired with a pre-merge-commit
  // hook that runs it, because a non-conflicting `git merge` runs pre-merge-commit, not pre-commit
  const hooks = hooksDir();
  const husky = read('.husky/pre-commit');
  const lefthook = read('lefthook.yml') || '';
  const hooksPre = readAbs(path.join(hooks, 'pre-commit'));
  let installed = hooksPre !== null;
  // the guard's own file (its REGISTRY binding) or a hook that runs it
  let guard = /harness-guard|^REGISTRY=/m.test(hooksPre ?? '');
  let mergeGuarded = installed && GUARD_RUN.test(readAbs(path.join(hooks, 'pre-merge-commit')) || '');
  // and with a reference-transaction hook that runs it: a fast-forward, reset or update-ref of the
  // mainline writes no commit, so no other hook sees it. husky v9 writes .husky/_ stubs only for its
  // own hook list, which lacks reference-transaction, so the project must write that stub too.
  let refGuarded = installed && GUARD_RUN.test(readAbs(path.join(hooks, 'reference-transaction')) || '');
  if (husky !== null && /harness-guard/.test(husky)) {
    installed = true;
    guard = true;
    if (GUARD_RUN.test(read('.husky/pre-merge-commit') || '')) mergeGuarded = true;
    if (GUARD_RUN.test(read('.husky/reference-transaction') || '') && isFile('.husky/_/reference-transaction')) refGuarded = true;
  }
  if (/harness-guard/.test(lefthook)) {
    installed = true;
    guard = true;
    if (/harness-guard/.test(lefthookSection(lefthook, 'pre-merge-commit') || '')) mergeGuarded = true;
    if (/harness-guard/.test(lefthookSection(lefthook, 'reference-transaction') || '')) refGuarded = true;
  }
  return { installed, guard, mergeGuarded, refGuarded };
}

/** Section of a lefthook.yml below a top-level `key:` (up to the next top-level key). */
function lefthookSection(text, key) {
  const ls = norm(text).split('\n');
  const at = ls.findIndex(l => l.startsWith(`${key}:`));
  if (at < 0) return null;
  const out = [];
  for (let i = at + 1; i < ls.length && (ls[i] === '' || /^\s/.test(ls[i])); i += 1) out.push(ls[i]);
  return out.join('\n');
}

/** Legacy entries from lineage evidence, listed once per real file (a symlinked skill is one entry). */
function legacyEntries(sources) {
  let realRepo = REPO;
  try { realRepo = fs.realpathSync(REPO); } catch { realRepo = REPO; }
  const groups = new Map();
  for (const [ev, tag] of sources) {
    const rel = ev.split(': ')[0];
    let key = rel;
    try { key = fs.realpathSync(abs(rel)); } catch { key = rel; }
    if (!groups.has(key)) groups.set(key, { rels: [], tag });
    const g = groups.get(key);
    if (!g.rels.includes(rel)) g.rels.push(rel);
  }
  const out = [];
  for (const [key, g] of groups) {
    const own = path.relative(realRepo, key).split(path.sep).join('/');
    const canonical = g.rels.includes(own) ? own : g.rels[0];
    const others = g.rels.filter(r => r !== canonical);
    const label = g.tag === 'neutral' ? 'harness file (lineage-neutral)' : `${g.tag} lineage`;
    const detail = others.length ? `${label}; also reached as ${others.join(', ')} (symlink)` : label;
    out.push({ path: canonical, kind: 'unknown', status: 'legacy', detail });
  }
  return out;
}

// ---- report -----------------------------------------------------------------

function buildReport() {
  const hazards = [];
  const haz = (id, detail, rel, line) => {
    const h = { id };
    if (rel !== undefined) h.path = rel;
    if (line !== undefined) h.line = line;
    h.detail = detail;
    hazards.push(h);
  };
  const lineOf = (text, re) => {
    const ls = norm(text).split('\n');
    for (let i = 0; i < ls.length; i += 1) if (re.test(ls[i])) return i + 1;
    return undefined;
  };

  // manifest and entries
  let manifest = null;
  let entries = [];
  let rawEntries = [];
  const manifestText = read(MANIFEST, Infinity);
  if (manifestText !== null) {
    let parsed = null;
    let problem = null;
    try {
      parsed = JSON.parse(manifestText);
    } catch (e) {
      // the parser message can quote input characters; report the position only
      const pos = /position (\d+)/.exec(String(e && e.message));
      problem = pos ? `invalid JSON at position ${pos[1]}` : 'invalid JSON';
    }
    if (!problem && (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))) problem = 'not a JSON object';
    if (!problem && parsed.schema !== 1) problem = typeof parsed.schema === 'number' ? `unknown schema ${parsed.schema}` : `unknown schema (${typeof parsed.schema})`;
    if (!problem && parsed.entries !== undefined && !Array.isArray(parsed.entries)) problem = 'entries is not an array';
    if (problem) {
      haz('manifest-invalid', problem, MANIFEST);
    } else {
      manifest = {
        path: MANIFEST,
        schema: parsed.schema,
        skillVersion: parsed.skillVersion,
        generated: parsed.generated,
        modes: parsed.modes,
        targets: parsed.targets,
        roles: parsed.roles,
        // a foundation-stage install (reference/foundation.md) until its flip; no stage means full
        stage: parsed.stage === 'foundation' ? 'foundation' : 'full',
        flipAfter: typeof parsed.flipAfter === 'string' ? parsed.flipAfter : null,
      };
      rawEntries = parsed.entries || [];
      entries = rawEntries.map(manifestEntry);
    }
  }
  // v14: harness migrate --apply wrote .agents/harness.json and deleted the manifest and every copy.
  // With both, the manifest path runs as before and the migration is unfinished.
  const hasBindings = stat(HARNESS_JSON) !== null;
  const v14 = hasBindings && manifestText === null ? v14State(haz) : null;
  const bound = v14 ? v14.bindings.data : null;
  // a manifest that records templates names every core one it installed: one it lacks is new since,
  // unless the install's own version shipped it and nothing kept or new imports it (a file it never
  // took), or an entry holds it unrecorded
  const notInstalled = rawEntries.some(e => e && typeof e.template === 'string') ? templatesNotInstalled(rawEntries, manifest && manifest.skillVersion) : null;
  if (notInstalled && notInstalled.core.length) {
    const at = notInstalled.reviewedAt;
    const held = at.length ? `; a reviewed entry sits where ${at.length === 1 ? 'one is' : 'they are'} installed: ${at.join(', ')}` : '';
    haz('template-not-installed', `the skill ships ${notInstalled.core.length} core template${notInstalled.core.length === 1 ? '' : 's'} no manifest entry names: ${notInstalled.core.join(', ')}${held}`, MANIFEST);
  }
  if (notInstalled && notInstalled.gaps.length) {
    haz('template-never-installed', `the install never took ${notInstalled.gaps.length} core template${notInstalled.gaps.length === 1 ? '' : 's'} its skillVersion ${manifest.skillVersion} already shipped: ${notInstalled.gaps.join(', ')}`, MANIFEST);
  }
  if (notInstalled && notInstalled.unrecorded.length) {
    const one = notInstalled.unrecorded.length === 1;
    haz('template-unrecorded', `${notInstalled.unrecorded.length} manifest entr${one ? 'y' : 'ies'} not reviewed hold${one ? 's' : ''} a template's file and record${one ? 's' : ''} no template: ${notInstalled.unrecorded.join(', ')}`, MANIFEST);
  }

  // the registry is in the main checkout, from a linked worktree too (the commit guard finds it so)
  const registryFile = registryAt(bound && safeRel(bound.registry) ? safeRel(bound.registry) : undefined);

  // lineage: a manifest names its modes; without one the fingerprints decide, and the v2 core
  // files (registry, task-runner, plan auditors, a log with "Missed by harness") are plan evidence
  // (v1 was plan-only). With a manifest they are plan evidence only when it lists the plan mode.
  const modes = manifest && Array.isArray(manifest.modes) ? manifest.modes.filter(m => m === 'plan' || m === 'change') : [];
  const coreIsPlan = !manifest || modes.includes('plan');
  const plan = [];
  const change = [];
  if (coreIsPlan && registryFile.text !== null) plan.push(registryFile.rel);
  for (const root of SKILL_ROOTS) {
    for (const name of PLAN_SKILLS) {
      if ((coreIsPlan || !V2_CORE_SKILLS.has(name)) && isFile(`${root}/${name}/SKILL.md`)) plan.push(`${root}/${name}/SKILL.md`);
    }
    for (const name of CHANGE_SKILLS) if (isFile(`${root}/${name}/SKILL.md`)) change.push(`${root}/${name}/SKILL.md`);
  }
  if (coreIsPlan) for (const name of PLAN_AGENTS) if (isFile(`.claude/agents/${name}`)) plan.push(`.claude/agents/${name}`);
  for (const name of CHANGE_AGENTS) if (isFile(`.claude/agents/${name}`)) change.push(`.claude/agents/${name}`);
  if (isFile('scripts/codex-run.mjs')) change.push('scripts/codex-run.mjs');
  if (coreIsPlan) {
    for (const f of [...walk('', 0), ...walk('docs', 1)]) {
      if (!/\.md$/i.test(f)) continue;
      const t = read(f);
      if (t !== null && t.includes('Missed by harness')) plan.push(`${f}: contains "Missed by harness"`);
    }
  }
  // a marked block is this skill's own output (a Phase B draft has no manifest yet), never a legacy fingerprint
  for (const f of docFiles()) {
    const raw = read(f);
    if (raw === null) continue;
    const t = stripMarkerBlocks(raw);
    const hasTierRow = t.split('\n').some(l => /\b(Trivial|Hot-small)\b/.test(l));
    if (hasTierRow && /\btier\b/i.test(t) && /\bFull\b/.test(t)) change.push(`${f}: tier table`);
  }
  let verdict = plan.length && change.length ? 'both' : plan.length ? 'plan' : change.length ? 'change' : 'none';
  let lineageSource = 'fingerprints';
  if (modes.length) {
    verdict = modes.length === 2 ? 'both' : modes[0];
    lineageSource = 'manifest';
  }
  // a v14 repository is read from its bindings: the legacy fingerprints say nothing of it
  if (v14) {
    plan.length = 0;
    change.length = 0;
    verdict = 'v14';
    lineageSource = 'harness.json';
  }

  if (manifestText === null && !v14) {
    const sources = [...plan.map(e => [e, 'plan']), ...change.map(e => [e, 'change'])];
    for (const f of NEUTRAL_FILES) if (isFile(f)) sources.push([f, 'neutral']);
    entries = legacyEntries(sources);
  }

  // markers
  const markers = [];
  // the run's blocks sit in PROCESS_FILE from v9, so their markers balance there too
  for (const rel of [...docFiles(), ...(isFile(PROCESS_FILE) ? [PROCESS_FILE] : [])]) scanMarkers(rel, markers, haz);

  // sizes
  const sizes = { 'AGENTS.md': null, 'CLAUDE.md': null, stateFiles: [], codexLimit: codexLimit() };
  for (const rel of DOCS) {
    const s = stat(rel);
    if (s && s.isFile()) sizes[rel] = s.size;
  }
  if (sizes['AGENTS.md'] !== null && sizes['AGENTS.md'] > sizes.codexLimit.bytes) {
    const src = sizes.codexLimit.source === 'Codex default'
      ? 'the Codex default project_doc_max_bytes'
      : `project_doc_max_bytes from ${sizes.codexLimit.source}`;
    haz('agents-md-codex-truncation', `AGENTS.md is ${sizes['AGENTS.md']} bytes; Codex reads at most ${sizes.codexLimit.bytes} (${src})`, 'AGENTS.md');
  }
  if (sizes['CLAUDE.md'] !== null && sizes['CLAUDE.md'] > 40000) {
    haz('claude-md-large', `CLAUDE.md is ${sizes['CLAUDE.md']} bytes; over 40000`, 'CLAUDE.md');
  }
  // anywhere: the harness docs live in docs/ by default, elsewhere when docs/ is a governed set;
  // finished work kept in an archive directory is not budgeted
  for (const rel of walk('')) {
    if (!rel.endsWith('.state.md') || inArchive(rel)) continue;
    const bytes = stat(rel).size;
    sizes.stateFiles.push({ path: rel, bytes });
    if (bytes > 8192) haz('state-file-over-budget', `${bytes} bytes; budget is 8192`, rel);
  }

  // ids
  // text inside harness marker blocks (the keep-line template names DEC-1) is not an id in use;
  // D<digits> (no hyphen) is its own bucket, Dnum
  const idSets = { DEC: new Set(), D: new Set(), Q: new Set(), Dnum: new Set() };
  for (const f of [...walk('', 0), ...walk('docs'), ...walk('harness'), ...walk('.claude', 0), ...walk('.claude/plans')]) {
    if (!/\.md$/i.test(f)) continue;
    const raw = read(f);
    if (raw === null) continue;
    const t = stripMarkerBlocks(raw);
    for (const m of t.matchAll(/\b(DEC|D|Q)-(\d+)\b/g)) idSets[m[1]].add(Number(m[2]));
    for (const m of t.matchAll(/\bD(\d{2,4})\b/g)) idSets.Dnum.add(Number(m[1]));
  }
  const ids = { DEC: idSets.DEC.size, D: idSets.D.size, Q: idSets.Q.size, Dnum: idSets.Dnum.size };

  // registry and guard
  const registry = registryHeld(registryFile);
  if (registry) {
    const reg = registryFile.text;
    if (!reg.includes('<!-- harness:active -->') || !reg.includes('<!-- /harness:active -->')) {
      haz('registry-no-markers', 'registry lacks the <!-- harness:active --> / <!-- /harness:active --> markers', registryFile.rel);
    }
    // v14: the guard is the four git stubs in .githooks (stub-missing and stub-foreign judge each one);
    // git must run its hooks from there
    const { installed, mergeGuarded, refGuarded } = v14 ? { installed: v14.hooksWired, mergeGuarded: true, refGuarded: true } : guardHooks();
    if (!installed && v14) {
      haz('guard-missing', 'registry exists but git runs no hook from .githooks, where the v14 git stubs are: set core.hooksPath to "$(cd "$(git rev-parse --git-common-dir)/.." && pwd -P)/.githooks"');
    } else if (!installed) {
      const snippet = DOCS.some(f => {
        const t = read(f) || '';
        return /registry/i.test(t) && /refuse/i.test(t);
      });
      if (snippet) {
        haz('guard-snippet-only', 'registry exists; AGENTS.md/CLAUDE.md describe refusing commits but no pre-commit guard is installed');
      } else {
        haz('guard-missing', 'registry exists but no pre-commit guard is installed');
      }
    } else if (!mergeGuarded) {
      haz('merge-unguarded', 'a pre-commit guard is installed but no pre-merge-commit hook runs it; a non-conflicting `git merge` runs pre-merge-commit, not pre-commit');
    } else if (!refGuarded) {
      haz('ref-unguarded', 'a pre-commit guard is installed but no reference-transaction hook runs it; a fast-forward, reset or update-ref of the mainline runs no other hook');
    } else {
      // git resolves a relative core.hooksPath against the directory a command runs in; unset, git
      // uses $GIT_DIR/hooks (lefthook's place), which it always finds
      const hooksPath = isRepoTop() ? gitOut(['config', '--local', '--get', 'core.hooksPath']) : null;
      if (hooksPath && !hooksPath.startsWith('/') && !hooksPath.startsWith('~/')) {
        haz('hooks-path-relative', `core.hooksPath is relative (${hooksPath}); git run from inside .git, or with --git-dir or GIT_DIR from another directory, finds no hook, so a mainline move skips the guard: set it to "$(cd "$(git rev-parse --git-common-dir)/.." && pwd -P)/${hooksPath}"`);
      } else if (hooksPath) {
        const dir = hooksPath.startsWith('~/') ? path.join(os.homedir(), hooksPath.slice(2)) : hooksPath;
        let found = false;
        try { found = fs.statSync(dir).isDirectory(); } catch { found = false; }
        if (!found) haz('hooks-path-missing', `core.hooksPath names a directory that does not exist (${hooksPath}); git runs no hook at all, so nothing is guarded. A moved clone needs the install step again`);
      }
    }
  } else if (verdict !== 'none' || manifest) {
    // the guard passes every commit while there is no registry, so an installed guard locks nothing either
    haz('lock-missing', guardHooks().guard || Boolean(v14 && v14.stubsOk)
      ?`a harness is installed but no commit lock: the guard is installed, but with no registry (${registryFile.rel}) it passes every commit`
      : 'a harness is installed but no commit lock: no registry, no guard', registryFile.rel);
  }

  // the guard's ID_PATTERN must take whole task ids: it is cut short by '.' or a trailing alnum run
  // v14: the stubs carry no ID_PATTERN; harness.json `idPattern` binds it, else the runtime default stands
  const guardId = v14 ? (bound && typeof bound.idPattern === 'string' ? { file: HARNESS_JSON, pattern: bound.idPattern } : null) : guardIdPattern();
  if (guardId && guardId.pattern !== '') {
    let idRe = null;
    try { idRe = new RegExp(guardId.pattern); } catch { idRe = null; }
    if (!idRe) {
      haz('id-pattern-invalid', `ID_PATTERN '${guardId.pattern}' is not a valid expression`, guardId.file);
    } else {
      const cut = [];
      const continues = ch => ch !== undefined && /[A-Z0-9.]/.test(ch); // the id goes on past the match
      const refs = gitOut(['for-each-ref', 'refs/heads', '--format=%(refname:short)']);
      for (const name of refs ? refs.split('\n').filter(Boolean) : []) {
        const s = name.toUpperCase();
        const m = s.match(idRe);
        if (m && m[0] !== '' && continues(s[m.index + m[0].length])) {
          const run = /^[A-Z0-9.-]+/.exec(s.slice(m.index))[0];
          cut.push(`branch '${name}': ID_PATTERN takes '${m[0]}' from '${run}'`);
        }
      }
      for (const cell of registryCells(registryFile)) {
        if (!cell || /\s/.test(cell) || cell.includes('/')) continue;
        const c = cell.toUpperCase();
        const m = c.match(idRe);
        if (m && m.index === 0 && m[0].length < c.length && continues(c[m[0].length])) {
          cut.push(`registry id '${cell}': ID_PATTERN takes '${m[0]}'`);
        }
      }
      if (cut.length) {
        haz('id-pattern-truncates', `${cut.slice(0, 5).join('; ')} — the guard can match these rows only by their Branch cell, never by id; bind ID_PATTERN to the full id shape`, guardId.file);
      }
    }
  }

  // skills
  const agentSkills = skillNames('.agents/skills');
  for (const name of agentSkills) {
    const a = `.agents/skills/${name}`;
    const c = `.claude/skills/${name}`;
    let link = null;
    try { link = fs.lstatSync(abs(c)); } catch { link = null; }
    const linked = link !== null;
    if (!linked) {
      if (isDir('.claude/skills')) haz('skill-unlinked', `skill ${name} has no .claude/skills counterpart`, a);
      continue;
    }
    let same = false;
    let dangling = false;
    try { same = fs.realpathSync(abs(a)) === fs.realpathSync(abs(c)); } catch { same = false; dangling = link.isSymbolicLink(); }
    if (same) continue;
    // a copy is compared file by file: a file on one side only, or whose text differs, is drift
    const left = skillFiles(a);
    const right = skillFiles(c);
    const names = [...new Set([...left.keys(), ...right.keys()])].sort();
    const differing = names.filter(n => left.get(n) !== right.get(n));
    if (differing.length) {
      const how = !link.isSymbolicLink() ? 'is not a symlink' : dangling ? 'is a dangling symlink' : 'is a symlink that points elsewhere';
      const count = differing.length === 1 ? '1 file differs' : `${differing.length} files differ`;
      haz('skill-link-drift', `skill ${name} differs between .agents/skills and .claude/skills (first: ${differing[0]}; ${count}) and the .claude copy ${how}`, c);
    }
  }

  // read-only agents with write tools
  for (const rel of walk('.claude/agents')) {
    if (!rel.endsWith('.md')) continue;
    const t = read(rel);
    if (t === null || !READONLY_CLAIM.test(t)) continue;
    const tools = frontmatterTools(t);
    if (tools === null) {
      haz('readonly-agent-has-write-tools', 'says read-only but has no tools: line, so it inherits every tool (Bash, Edit, Write)', rel);
      continue;
    }
    const bad = tools.map(x => x.replace(/\(.*$/, '')).filter(x => WRITE_TOOLS.has(x));
    if (bad.length) haz('readonly-agent-has-write-tools', `says read-only but tools include ${[...new Set(bad)].join(', ')}`, rel);
  }

  // effort: every agent pins its own (frontmatter beats the session level), and nothing sits above high
  const ABOVE_HIGH = /^(xhigh|max)$/i;
  for (const rel of walk('.claude/agents')) {
    if (!rel.endsWith('.md')) continue;
    const t = read(rel);
    const fm = t === null ? null : t.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    if (!fm) continue;
    // `effort: high`, `"effort": 'high'`, indented or with a comment; a key with no value is unpinned
    const EFFORT_KEY = /^[ \t]*["']?effort["']?[ \t]*:[ \t]*(.*)$/m;
    const key = fm[1].match(EFFORT_KEY);
    const value = key ? key[1].replace(/[ \t]+#.*$/, '').trim().replace(/^["']|["']$/g, '') : '';
    if (!value || /^(null|~)$/i.test(value)) haz('agent-effort-unpinned', 'no effort: in its frontmatter, so it inherits the session level (a session at max reaches it)', rel);
    else if (ABOVE_HIGH.test(value)) haz('effort-above-high', `effort: ${value} in its frontmatter`, rel, lineOf(t, EFFORT_KEY));
    // a dispatch that names no model falls back to the agent's; an agent with none runs on the session model (Opus)
    const model = (fm[1].match(/^[ \t]*["']?model["']?[ \t]*:[ \t]*(.*)$/m) || [])[1];
    const modelValue = model ? model.replace(/[ \t]+#.*$/, '').trim().replace(/^["']|["']$/g, '') : '';
    if (!modelValue || /^(null|~|inherit)$/i.test(modelValue)) haz('agent-model-unpinned', 'no model: in its frontmatter, so a dispatch that names none runs it on the session model (Opus)', rel);
  }
  for (const rel of ['.claude/settings.json', '.claude/settings.local.json']) {
    const t = read(rel);
    if (t === null) continue;
    let cfg;
    try { cfg = JSON.parse(t); } catch { continue; }
    const levels = [['effortLevel', cfg && cfg.effortLevel], ['env.CLAUDE_CODE_EFFORT_LEVEL', cfg && cfg.env && cfg.env.CLAUDE_CODE_EFFORT_LEVEL]];
    for (const [key, value] of levels) {
      if (typeof value === 'string' && ABOVE_HIGH.test(value)) haz('effort-above-high', `${key} is ${value}: every session and subagent starts there`, rel);
    }
  }

  // v14 keeps no models file or wrapper copy: host.json and the runtime's codex-run and claude-run serve
  if (!v14) hostHazards(haz);

  // hooks
  for (const rel of ['.claude/settings.json', '.claude/settings.local.json']) {
    const t = read(rel);
    if (t === null) continue;
    const re = /\$\{?CLAUDE_FILE_PATHS\}?/;
    let hit = false;
    try { hit = hookCommands(JSON.parse(t).hooks).some(cmd => re.test(cmd)); } catch { hit = re.test(t); }
    if (!hit) continue;
    const detail = 'hook command uses $CLAUDE_FILE_PATHS; the variable is not set, so the hook receives nothing and never acts on the edited file';
    const lines = norm(t).split('\n').map((l, i) => (re.test(l) ? i + 1 : 0)).filter(Boolean);
    if (!lines.length) haz('hook-undocumented-var', detail, rel);
    for (const n of lines) haz('hook-undocumented-var', detail, rel, n);
  }

  // secrets
  // agent folders, plus the settings and instruction files every session reads
  const secretFiles = ['.claude/settings.json', '.claude/settings.local.json', 'AGENTS.md', 'CLAUDE.md'];
  for (const root of ['.claude/skills', '.agents/skills', '.claude/agents', '.claude/rules', ...secretFiles]) {
    for (const rel of secretFiles.includes(root) ? [root] : walk(root)) {
      const t = read(rel);
      if (t === null || t.includes('\0')) continue;
      norm(t).split('\n').forEach((l, i) => {
        const hit = SECRET_PATTERNS.find(([re]) => re.test(l));
        if (hit) haz('secret-in-agent-files', `${hit[1]} (value masked)`, rel, i + 1);
      });
    }
  }

  // never-auto policy status
  const policy = [];
  for (const rel of docFiles()) {
    const t = read(rel);
    if (t === null) continue;
    const status = t.match(POLICY_STATUS);
    if (status) policy.push({ path: rel, status: status[1] });
    if (status) continue;
    // a never-auto section, or a hot-modules or critical-code heading (upgrade.md: a legacy policy is
    // recognised by what it governs): either needs the status line
    const hot = norm(t).split('\n').findIndex(l => LEGACY_POLICY_HEADING.test(l));
    if (!NEVER_AUTO.test(t) && hot < 0) continue;
    if (!NEVER_AUTO.test(t)) {
      haz('policy-no-status', 'has a hot-modules or critical-code heading but no "Never-auto policy: DRAFT|REVIEWED" line', rel, hot + 1);
      continue;
    }
    const heading = norm(t).split('\n').findIndex(l => /^#{1,6}\s/.test(l) && /never.?auto/i.test(l));
    haz('policy-no-status', 'has a never-auto section but no "Never-auto policy: DRAFT|REVIEWED" line', rel, heading >= 0 ? heading + 1 : lineOf(t, NEVER_AUTO));
  }

  // keyword commit-msg hooks
  for (const rel of ['.githooks/commit-msg', '.husky/commit-msg']) {
    const t = read(rel);
    if (t !== null && /\[(tier|fresh-agent|codex|review)/.test(t)) {
      haz('keyword-commit-hook', 'commit-msg hook inspects the message for self-written review tags', rel, lineOf(t, /\[(tier|fresh-agent|codex|review)/));
    }
  }

  // due-checks: what harness-due would say, from files alone -- no git, so a report is dated by its
  // name and a landing is not counted; with no manifest the install is taken to be an older one
  const now = Date.now();
  // a role is a path, or a list of them; `<dir>/*.md` is that directory's markdown files by name;
  // one unsafe entry drops the whole role
  const roleNamed = role => {
    // a v14 repository names them in harness.json: log.file and log.followUps
    const log = bound && bound.log && typeof bound.log === 'object' ? bound.log : {};
    const v = manifest && manifest.roles ? manifest.roles[role] : v14 ? { log: log.file, 'follow-ups': log.followUps }[role] : null;
    // a glob is judged as written: `./*.md` is the root's files, a bare `*.md` a literal name
    const parsed = (typeof v === 'string' ? [v] : Array.isArray(v) ? v : []).map(spec => {
      if (typeof spec === 'string' && spec.endsWith('/*.md')) {
        const dir = spec.slice(0, -'/*.md'.length);
        const rel = dir === '.' ? '.' : safeRel(dir);
        return rel && { dir: rel };
      }
      const rel = safeRel(spec);
      return rel && { file: rel };
    });
    if (!parsed.length || !parsed.every(Boolean)) return [];
    return parsed.flatMap(p => {
      if (p.file) return [p.file];
      let names = [];
      try { names = fs.readdirSync(abs(p.dir)).filter(n => n.endsWith('.md')).sort(); } catch { /* no such directory */ }
      return names.map(n => (p.dir === '.' ? n : `${p.dir}/${n}`));
    });
  };
  const roleFile = (role, list) => [...roleNamed(role), ...list].find(isFile) || null;
  const roleFiles = (role, list) => {
    const named = roleNamed(role).filter(isFile);
    return named.length ? named : [list.find(isFile)].filter(Boolean);
  };
  const hasSkill = name => SKILL_ROOTS.some(root => isDir(`${root}/${name}`));
  // a v14 repository's clock starts with the host runtime it runs (INSTALLED.json `at`), as an install's
  // starts with its manifest's `generated`
  const installed = manifest ? Date.parse(manifest.generated) : v14 && v14.runtime.installed ? Date.parse(v14.runtime.installed.at) : NaN;
  const settled = days => !Number.isFinite(installed) || now - installed >= days * DAY_MS;
  const ageOf = r => Math.floor((now - r.time) / DAY_MS);
  const logRel = roleFile('log', LOG_FILES);
  // where each kind's reports are and what a row id's phase is: harness.json's, the installed core's, else the defaults
  const due = dueBindings(rawEntries, bound, v14 ? v14.runtime.dueCore : null);
  const phaseOf = id => ((due.phase && due.phase.exec(id) || [])[1] || '').toLowerCase();
  const logIds = [];
  for (const t of mdTables(logRel ? read(logRel) || '' : '')) {
    const col = t.names.findIndex(n => n.startsWith('unit') || n.startsWith('task'));
    if (col === -1) continue;
    for (const cells of t.rows) {
      const id = (cells[col] || '').split('\u00b7')[0].replace(/[`*]/g, '').trim();
      if (id) logIds.push(id);
    }
  }
  // the phase under way -- the last phased log row's -- with no preflight report
  const preflights = dueReports(due.reports.preflight);
  // a kind bound to null is never due; a PHASE_OF this script cannot run names no phase
  if (due.reports.preflight && due.phase && (hasSkill('phase-preflight') || preflights.length)) {
    const current = logIds.filter(phaseOf).pop();
    if (current && !preflights.some(r => r.value.toLowerCase() === phaseOf(current))) {
      const phase = due.phase.exec(current)[1];
      const rows = logIds.filter(id => phaseOf(id) === phaseOf(current)).length;
      haz('preflight-missing', `phase ${phase} is under way (${rows} log row${rows === 1 ? '' : 's'}) and has no preflight report at ${due.reports.preflight.map(p => p.template.replace(/<\w+>/, () => phase)).join(' or ')}`, logRel);
    }
  }
  // a recurring report older than its cadence, or none once the install is that old; the foundation stage
  // holds the cadences and the P3 batch until the flip (reference/foundation.md), as harness-due does
  const held = manifest !== null && manifest.stage === 'foundation';
  const overdue = (kind, runs) => {
    if (held || !runs || due.reports[kind] === null) return;
    const r = dueReports(due.reports[kind])[0];
    if (r && ageOf(r) >= DUE_DAYS[kind]) haz(`${kind}-overdue`, `the newest ${kind} report is ${ageOf(r)} days old; due every ${DUE_DAYS[kind]} days`, r.rel);
    else if (!r && settled(DUE_DAYS[kind])) haz(`${kind}-overdue`, `no ${kind} report at ${due.reports[kind].map(p => p.template).join(' or ')}`);
  };
  overdue('sweep', hasSkill('workstream-sweep') || dueReports(due.reports.sweep).length > 0);
  // v14: harness-due runs from the host runtime; the retro digest is committed only where harness.json binds
  // REPORTS.retro to a place (DEC-28: by default it is never due)
  const retroBound = Boolean(bound && bound.bindings && bound.bindings['harness-due-core'] && bound.bindings['harness-due-core'].REPORTS
    && typeof bound.bindings['harness-due-core'].REPORTS.retro === 'string');
  overdue('retro', v14 ? retroBound : isFile('scripts/retro.mjs'));
  overdue('hygiene', v14 ? true : isFile('scripts/harness-due.mjs'));
  // open P3s past the age a P3 may wait: v10 queues none outside a diff (scope-guard.md › Filing OUT)
  // The template's own rules, not a project's retro-core bindings (this script never imports a core): the
  // status column starts with `status`, open is the word `open`, and a table with a column starting with
  // `sev` or `priority` makes a P3 of that cell alone, else of any cell.
  let openP3 = 0;
  let fuRel = null;
  for (const rel of roleFiles('follow-ups', FOLLOW_UP_FILES)) {
    const text = read(rel);
    if (text === null) continue;
    let here = 0;
    for (const t of mdTables(text)) {
      const st = t.names.findIndex(n => n.startsWith('status'));
      if (st === -1) continue;
      const sev = t.names.findIndex(n => n.startsWith('sev') || n.startsWith('priority'));
      for (const cells of t.rows) {
        if (/^open\b/i.test(cells[st] || '') && (sev === -1 ? cells.some(c => /\bP3\b/.test(c)) : /\bP3\b/.test(cells[sev] || ''))) here += 1;
      }
    }
    openP3 += here;
    if (here && fuRel === null) fuRel = rel;
  }
  const h = dueReports(due.reports.hygiene)[0];
  if (!held && openP3 && (!h || ageOf(h) >= DUE_DAYS.p3) && settled(DUE_DAYS.p3)) {
    haz('p3-queue-aging', `${openP3} open P3 row${openP3 === 1 ? '' : 's'}, and ${h ? `the newest hygiene report is ${ageOf(h)} days old` : 'no hygiene report'}: a P3 outside any diff is dropped, never queued`, fuRel);
  }

  // foundation stage: the pass-signal unit landed and the flip did not run
  if (manifest && manifest.stage === 'foundation') {
    // the harness's own template tests are manifest entries, not the project's first test
    const own = new Set(entries.map((e) => e.path));
    const found = projectFiles().find((rel) => TEST_FILE.test(rel) && !own.has(rel));
    if (found) haz('foundation-stage-has-tests', `manifest says foundation, and test files exist (e.g. ${found}): run the flip`, MANIFEST);
  }

  // v9: the policy block opens with the stakes line, and the run's blocks are off the base -- below
  // skillVersion 9 a run block in AGENTS.md is an upgrade proposal, not a hazard
  const proposals = [];
  const agentsText = read('AGENTS.md');
  if (agentsText !== null) {
    const policyText = blockText(agentsText, 'policy');
    if (policyText !== null && !STAKES_LINE.test(policyText)) {
      haz('stakes-line-missing', 'the policy block has no line starting "Stakes:": every reviewer brief judges severity with no threat model', 'AGENTS.md', lineOf(agentsText, /^\s*<!-- harness:begin policy -->\s*$/));
    }
    // a v14 repository is at its runtime's skillVersion (INSTALLED.json), else at 14
    const v = manifest && Number.isInteger(manifest.skillVersion) ? manifest.skillVersion : v14 ? v14.skillVersion : null;
    const inBase = new Set(markers.filter(m => m.path === 'AGENTS.md' && RUN_BLOCKS.includes(m.block)).map(m => m.block));
    for (const block of inBase) {
      const line = lineOf(agentsText, new RegExp(`^\\s*<!-- harness:begin ${block} -->\\s*$`));
      if (v !== null && v >= PROCESS_VERSION) haz('block-in-base', `the ${block} block is in AGENTS.md, which every session and Codex run loads; at skillVersion ${v} it lives in ${PROCESS_FILE}`, 'AGENTS.md', line);
      else proposals.push({ id: 'block-in-base', path: 'AGENTS.md', ...(line !== undefined ? { line } : {}), detail: `the ${block} block is in AGENTS.md; the v9 upgrade moves it to ${PROCESS_FILE}` });
    }

    // v10: the standing grant and the production field. A gap is a hazard at skillVersion 10 and an
    // upgrade proposal below it (the v10 sheet's cards). No merge block: no grant hazards.
    const grantNow = v !== null && v >= GRANT_VERSION;
    const grantGap = (id, rel, line, detail, proposal) => {
      if (grantNow) haz(id, detail, rel, line);
      else proposals.push({ id, path: rel, ...(line !== undefined ? { line } : {}), detail: proposal });
    };
    if (policyText !== null && !STAKES_PRODUCTION.test(policyText)) {
      grantGap('production-missing', 'AGENTS.md', lineOf(agentsText, /^\s*<!-- harness:begin policy -->\s*$/),
        'the policy block\'s Stakes line has no "production: none" or "production: live": the review routing cannot tell a project with nothing live from one with users',
        'the v10 upgrade adds production: none|live to the policy block\'s Stakes line');
    }
    const mergeText = blockText(agentsText, 'merge');
    if (mergeText !== null) {
      const mergeLine = lineOf(agentsText, /^\s*<!-- harness:begin merge -->\s*$/);
      const grantMatch = GRANT_LINE.exec(mergeText);
      if (!grantMatch) {
        grantGap('grant-line-missing', 'AGENTS.md', mergeLine,
          'the merge block has no line starting "Grant:": the standing grant is unwritten',
          'the v10 upgrade writes the standing grant into the merge block');
      }
      if (!PUSH_DEPLOYS_LINE.test(mergeText)) {
        grantGap('push-deploys-missing', 'AGENTS.md', mergeLine,
          'the merge block has no "Push deploys: yes" or "Push deploys: no" line: a grant to push after merge does not say whether a push ships',
          'the v10 upgrade writes the Push deploys line into the merge block');
      }
      // an absent line is the default grant below 10 and no grant at 10 (grant-line-missing covers it)
      const granted = grantMatch ? grantMatch[1].trim().toLowerCase() !== 'none' : !grantNow;
      if (granted) {
        const gaps = [];
        if (v14) {
          // v14 deletes run-gates.sh: harness.json `gates` holds them, and a counted gate (one with
          // `counted`, run-gates' gate_counted) is the machine gate; an always gate with no count is not
          const bound14 = bound && Array.isArray(bound.gates) ? bound.gates : [];
          if (!bound14.some(g => g && typeof g === 'object' && g.counted)) {
            gaps.push(`${HARNESS_JSON} ${bound14.length ? 'binds no counted gate (a gates entry with counted)' : 'binds no gates'}`);
          }
        } else {
          const gates = read('scripts/run-gates.sh');
          const gateLines = gates === null ? [] : norm(gates).split('\n');
          const from = gateLines.findIndex(l => /^#\s*>>>\s*harness:gates\b/.test(l));
          const to = gateLines.findIndex((l, i) => i > from && /^#\s*<<<\s*harness:gates\b/.test(l));
          if (from < 0 || to < 0 || !gateLines.slice(from + 1, to).some(l => /^\s*gate_counted\s/.test(l))) {
            gaps.push(`scripts/run-gates.sh ${gates === null ? 'is missing' : 'has no gate_counted line between its harness:gates markers'}`);
          }
        }
        const own = new Set(entries.map(e => e.path));
        if (projectTests(own).length === 0) gaps.push('git lists no test file');
        if (gaps.length) {
          const detail = `the merge grant is on, and ${gaps.join(' and ')}: until a counted product test gate exists, the grant narrows to Small-only auto-merge; the first unit adds the gate`;
          grantGap('grant-without-machine-gates', 'AGENTS.md', mergeLine, detail, detail);
        }
      }
    }
  }

  // the next step of a move to v14 (reference/upgrade.md): finish it, or test it
  if (hasBindings && manifestText !== null) {
    proposals.push({ id: 'migrate-apply', path: MANIFEST, detail: `${HARNESS_JSON} and ${MANIFEST} are both here: run harness migrate --apply to finish the move to v14` });
  }
  if (v14) proposals.push({ id: 'migrate-check', path: HARNESS_JSON, detail: 'run harness migrate --check: the v14 test of this repository' });
  // DEC-78: over the budget is the loader's warning, never bindings-invalid
  if (v14 && v14.bindings.warning) proposals.push({ id: 'bindings-large', path: HARNESS_JSON, detail: v14.bindings.warning });

  return {
    repo: REPO,
    manifest,
    v14: v14 ? { bindings: v14.bindings, runtime: v14.runtime, stubs: v14.stubs } : null,
    lineage: { plan, change, verdict, source: lineageSource },
    entries,
    templates: templateCounts(entries),
    notInstalled,
    markers,
    sizes,
    ids,
    registry,
    policy,
    hazards,
    proposals,
  };
}

// models by host: harness-host.mjs reads the models file; each second family runs through its
// wrapper (from files alone -- the login checks are harness-host's)
/** The models file's hosts, or null; a missing or malformed file is host-models-missing where harness-host needs it. */
function hostModelsOf(haz) {
  const text = read(MODELS_FILE);
  if (text === null) {
    if (isFile('scripts/harness-host.mjs')) haz('host-models-missing', `scripts/harness-host.mjs reads ${MODELS_FILE}, which is missing: no host has models for its roles`, MODELS_FILE);
    return null;
  }
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { /* reported below */ }
  if (parsed && parsed.schema === 1 && parsed.hosts && typeof parsed.hosts === 'object' && !Array.isArray(parsed.hosts)) return parsed.hosts;
  haz('host-models-missing', parsed ? 'not a schema 1 models file with a hosts object' : 'invalid JSON', MODELS_FILE);
  return null;
}

/** second-family-absent for one host: none named, or its wrapper not installed (an installed fallback is named). */
function secondFamilyHazard(host, entry, haz) {
  const second = entry && entry.second;
  if (!second) {
    haz('second-family-absent', `${host} names no second family: every cross-family pass is degraded by design`, MODELS_FILE);
    return;
  }
  const wrapper = WRAPPER_OF[second];
  if (!wrapper || isFile(wrapper)) return;
  const fallback = entry.fallback;
  const fbWrapper = fallback && WRAPPER_OF[fallback];
  const then = fbWrapper && isFile(fbWrapper) ? `; the fallback, ${fallback}, takes its passes` : `: every cross-family pass on ${host} is degraded`;
  // the template lists every host: one the project never runs on is an entry to drop, not a wrapper to install
  haz('second-family-absent', `${host}'s second family, ${second}, runs through ${wrapper}, which is not installed${then} (if the project never runs on ${host}, drop its entry)`, MODELS_FILE);
}

// The models file lists the hosts the project runs, not every manifest target: harness-host flags
// the session's own host at step 0, so no entry is owed for a target the project does not run on.
function hostHazards(haz) {
  const hostModels = hostModelsOf(haz);
  if (!hostModels) return;
  for (const [host, entry] of Object.entries(hostModels)) secondFamilyHazard(host, entry, haz);
}

/** The entry's template in this skill against the templateSha256 its manifest recorded: current,
 *  newer (the skill changed it since: an upgrade merges it, upgrade.md step 2), gone (the skill
 *  no longer ships it), unrecorded (no templateSha256) or invalid (a path outside templates/). */
function templateState(entry) {
  const rel = safeRel(entry.template);
  if (!rel || !rel.startsWith('templates/')) return 'invalid';
  let text;
  try { text = fs.readFileSync(path.join(SKILL_DIR, ...rel.split('/')), 'utf8'); } catch { return 'gone'; }
  if (typeof entry.templateSha256 !== 'string') return 'unrecorded';
  return sha(text) === entry.templateSha256 ? 'current' : 'newer';
}

/** Every file under the skill's templates/, as `templates/...` paths, sorted. */
function shippedTemplates() {
  const walk = (dir) => {
    let names = [];
    try { names = fs.readdirSync(dir, { withFileTypes: true }); } catch { return []; }
    return names.flatMap(d => (d.isDirectory() ? walk(path.join(dir, d.name)) : d.isFile() ? [path.join(dir, d.name)] : []));
  };
  // a dotfile (.DS_Store) or an editor's or a merge's leftover is no template
  const stray = (f) => /^\./.test(path.basename(f)) || /(\.(orig|rej|bak|swp)|~)$/.test(f);
  return walk(path.join(SKILL_DIR, 'templates')).filter(f => !stray(f)).map(f => path.relative(SKILL_DIR, f).split(path.sep).join('/')).sort();
}

/** The Component and From cells of SKILL.md's optional table (below its `**Optional` line), or ''. */
function optionalCells() {
  let lines = [];
  try { lines = norm(fs.readFileSync(path.join(SKILL_DIR, 'SKILL.md'), 'utf8')).split('\n'); } catch { return ''; }
  const at = lines.findIndex(l => l.startsWith('**Optional'));
  if (at < 0) return '';
  let i = lines.findIndex((l, j) => j > at && l.startsWith('|'));
  const cells = [];
  for (; i >= 0 && i < lines.length && lines[i].startsWith('|'); i += 1) cells.push(lines[i].split('|').slice(1, 3).join('|'));
  return cells.join('\n');
}

/** The templates the skill ships that no manifest entry names, as its `template` or in `replaces` (a
 *  file the project wrote in place of them): optional when the optional table names their stem
 *  (`claude-run-core` for its test too), else core, which every install takes (SKILL.md › Core). A
 *  core one newer than `skillVersion` (TEMPLATES_SINCE) is the upgrade's new file (`core`); one that
 *  version already shipped is a file the install never took (`gaps`), unless a template the install
 *  has, or one in `core`, imports or runs it (templateDeps), which puts it, or an optional one, in
 *  `core` too (a name only `replaces` gives is the project's file, whose imports are its own). An entry with
 *  no template where the template is installed (installedAt) holds it: one not reviewed is listed in
 *  `unrecorded` as `<path>[#block] (<template>)`; a reviewed one is the project's own file for a
 *  template the install's version shipped, and for a newer one leaves it in `core`, listed in
 *  `reviewedAt` (the project says in `replaces` that its file stands in). */
function templatesNotInstalled(rawEntries, skillVersion) {
  // `replaces` counts on a file the project wrote itself: a reviewed entry with no template
  const named = (e) => (e && typeof e === 'object' ? [e.template, ...(e.kind === 'reviewed' && e.template === undefined ? [e.replaces].flat() : [])] : []);
  const recorded = new Set(rawEntries.flatMap(named).map(safeRel).filter(Boolean));
  const installed = new Set(rawEntries.map(e => (e && typeof e === 'object' ? safeRel(e.template) : null)).filter(Boolean));
  const unnamed = rawEntries.filter(e => e && typeof e === 'object' && e.template === undefined && safeRel(e.path) && (e.block === undefined || typeof e.block === 'string'));
  const optional = optionalCells();
  const shipped = shippedTemplates();
  const old = (t) => Number.isInteger(skillVersion) && (TEMPLATE_SINCE.get(t) ?? Infinity) <= skillVersion;
  const out = { core: [], gaps: [], unrecorded: [], reviewedAt: [], optional: [] };
  // the templates the install has or this upgrade installs: what they import must be there too
  const kept = [];
  for (const t of shipped) {
    if (recorded.has(t)) {
      if (installed.has(t)) kept.push(t);
      continue;
    }
    const holder = unnamed.find(e => installedAt(t, e));
    const label = holder ? `${safeRel(holder.path)}${holder.block ? `#${holder.block}` : ''} (${t})` : null;
    if (holder && holder.kind !== 'reviewed') {
      out.unrecorded.push(label);
      kept.push(t);
      continue;
    }
    if (holder && old(t)) continue;
    const stem = path.posix.basename(t).replace(/(\.test)?\.[a-z]+$/, '').replace(/\.golden$/, '');
    const isOptional = new RegExp(`(^|[^\\w-])${stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^\\w-]|$)`).test(optional);
    if (isOptional) {
      out.optional.push(t);
    } else if (old(t)) {
      out.gaps.push(t);
    } else {
      out.core.push(t);
      kept.push(t);
      if (holder) out.reviewedAt.push(label);
    }
  }
  const known = new Set(shipped);
  for (let i = 0; i < kept.length; i += 1) {
    for (const d of templateDeps(kept[i], known)) {
      const from = [out.gaps, out.optional].find(list => list.includes(d));
      if (!from) continue;
      from.splice(from.indexOf(d), 1);
      out.core.push(d);
      kept.push(d);
    }
  }
  out.core.sort();
  return out;
}

/** Whether manifest entry `e` sits where template `t` is installed: an INSTALLED_AS place, else the
 *  template's path below templates/, at the top or under a directory (`.claude/hooks/edit-guard.mjs`). */
function installedAt(t, e) {
  const at = safeRel(e.path);
  if (INSTALLED_AS[t]) return INSTALLED_AS[t].includes(`${at}${e.block ? `#${e.block}` : ''}`);
  const rest = t.slice('templates/'.length);
  return !e.block && (at === rest || at.endsWith(`/${rest}`));
}

/** The shipped templates (`known`) template `t` imports, by a relative import in a .mjs or .js
 *  template, or runs, by a `scripts/` path in a .sh one (a .mjs one names optional lanes it may run,
 *  so its paths are not read): an install keeps templates/scripts/'s layout
 *  under scripts/, so an import resolves the same in both. */
function templateDeps(t, known) {
  let text = '';
  try { text = fs.readFileSync(path.join(SKILL_DIR, ...t.split('/')), 'utf8'); } catch { return []; }
  const deps = /\.sh$/.test(t)
    ? [...text.matchAll(/\bscripts\/(?:lib\/)?[\w.-]+\.mjs\b/g)].map(m => `templates/${m[0]}`)
    : [...text.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)['"](\.\.?\/[^'"]+)['"]/g)].map(m => path.posix.join(path.posix.dirname(t), m[1].replace(/[?#].*$/, '')));
  return deps.filter(d => known.has(d));
}

function templateCounts(entries) {
  const counts = Object.fromEntries(TEMPLATE_STATES.map(s => [s, 0]));
  for (const e of entries) if (e.template) counts[e.template] += 1;
  return counts;
}

function manifestEntry(entry) {
  if (!entry || typeof entry !== 'object' || typeof entry.path !== 'string' || typeof entry.kind !== 'string') {
    return { path: String(entry && entry.path), kind: String(entry && entry.kind), status: 'invalid', detail: 'malformed entry' };
  }
  const row = { path: entry.path };
  if (entry.block) row.block = entry.block;
  row.kind = entry.kind;
  if (typeof entry.template === 'string') row.template = templateState(entry);
  const rel = safeRel(entry.path);
  if (!rel) return { ...row, status: 'missing', detail: 'path is not repo-relative' };
  const text = read(rel, Infinity);
  if (text === null) {
    if (entry.kind === 'scaffold' && isGitIgnored(rel)) {
      return { ...row, status: 'ignored', detail: 'gitignored and absent: a fresh clone has no such file' };
    }
    return { ...row, status: 'missing', detail: 'file not found' };
  }
  let content = text;
  if (entry.block) {
    content = blockText(text, entry.block);
    if (content === null) return { ...row, status: 'missing', detail: 'block not found or unbalanced' };
  }
  if (entry.kind === 'generated') {
    const actual = sha(content);
    const status = actual === entry.sha256 ? 'unchanged' : 'edited';
    return entry.sha256 ? { ...row, status } : { ...row, status, detail: 'no recorded hash' };
  }
  if (entry.kind === 'scaffold') return { ...row, status: 'scaffold' };
  if (entry.kind === 'reviewed') return { ...row, status: 'reviewed' };
  return { ...row, status: 'unknown', detail: `unrecognised kind ${entry.kind}` };
}

function scanMarkers(rel, markers, haz) {
  const text = read(rel);
  if (text === null) return;
  const open = [];
  const bad = (rec, line, detail) => {
    rec.ok = false;
    rec.detail = rec.detail ? `${rec.detail}; ${detail}` : detail;
    haz('marker-unbalanced', `${rec.block}: ${detail}`, rel, line);
  };
  norm(text).split('\n').forEach((l, i) => {
    const m = l.match(MARKER);
    if (!m) return;
    const line = i + 1;
    if (m[1] === 'begin') {
      const rec = { path: rel, block: m[2], ok: true };
      markers.push(rec);
      if (open.length) {
        const outer = open[open.length - 1];
        outer.rec.ok = false;
        outer.rec.detail = `contains nested block ${m[2]}`;
        bad(rec, line, `nested inside block ${outer.rec.block}`);
      }
      open.push({ rec, line });
    } else if (open.length && open[open.length - 1].rec.block === m[2]) {
      open.pop();
    } else {
      const rec = { path: rel, block: m[2], ok: true };
      markers.push(rec);
      bad(rec, line, 'end marker without a matching begin');
    }
  });
  for (const o of open) bad(o.rec, o.line, 'begin marker without an end');
}

/** Tool names from the frontmatter `tools:` line; null when there is frontmatter but no such line (all tools). */
function frontmatterTools(text) {
  const m = norm(text).match(/^---\n([\s\S]*?)\n---(?:\n|$)/);
  if (!m) return [];
  const fm = m[1].split('\n');
  const out = [];
  let found = false;
  for (let i = 0; i < fm.length; i += 1) {
    const kv = fm[i].match(/^tools:\s*(.*)$/);
    if (!kv) continue;
    found = true;
    const value = kv[1].trim();
    if (value) {
      out.push(...value.replace(/^\[|\]$/g, '').split(',').map(s => s.trim().replace(/^['"]|['"]$/g, '')).filter(Boolean));
    } else {
      for (let j = i + 1; j < fm.length && /^\s*-\s+/.test(fm[j]); j += 1) out.push(fm[j].replace(/^\s*-\s+/, '').trim());
    }
  }
  return found ? out : null;
}

function hookCommands(node) {
  const out = [];
  (function rec(n) {
    if (Array.isArray(n)) { n.forEach(rec); return; }
    if (!n || typeof n !== 'object') return;
    for (const [k, v] of Object.entries(n)) {
      if (k === 'command' && typeof v === 'string') out.push(v);
      else rec(v);
    }
  })(node);
  return out;
}

// ---- text output ------------------------------------------------------------

function renderText(r) {
  const out = [];
  out.push(`harness-status: ${r.repo}`);
  out.push(r.manifest
    ? `manifest: ${r.manifest.path} (schema ${r.manifest.schema}, skillVersion ${r.manifest.skillVersion}, generated ${r.manifest.generated}, stage ${r.manifest.stage}${r.manifest.flipAfter ? `, flip after ${r.manifest.flipAfter}` : ''})`
    : 'manifest: no manifest');
  if (r.v14) {
    const b = r.v14.bindings;
    const stubs = Object.entries(r.v14.stubs).map(([n, s]) => `${n} ${s}`).join(', ');
    out.push(`v14: ${b.path} (${b.problem ? `invalid: ${b.problem}` : `${b.lines} lines`}); stubs: ${stubs}`);
    const rt = r.v14.runtime;
    out.push(rt.installed
      ? `runtime: skillVersion ${rt.installed.skillVersion}, plugin ${rt.installed.pluginVersion} (${rt.dir})`
      : `runtime: none at ${rt.dir || `${rt.home} (runtime ${rt.version})`}: harness install`);
  }
  out.push('');
  out.push(`lineage: ${r.lineage.verdict}${r.lineage.source === 'manifest' ? ' (from manifest modes)' : r.lineage.source === 'harness.json' ? ` (from ${HARNESS_JSON})` : ''}`);
  for (const tag of ['plan', 'change']) {
    for (const ev of r.lineage[tag]) out.push(`  ${tag}: ${ev}`);
  }
  out.push('');
  out.push('entries:');
  if (!r.entries.length) {
    out.push('  (none)');
  } else {
    out.push('  Path[#block] | Kind | Status');
    for (const e of r.entries) out.push(`  ${e.path}${e.block ? `#${e.block}` : ''} | ${e.kind} | ${e.status}${e.template ? ` | template ${e.template}` : ''}`);
  }
  if (r.entries.some(e => e.template)) {
    const t = r.templates;
    out.push(`templates: ${t.newer} newer, ${t.current} current, ${t.gone} gone, ${t.unrecorded} unrecorded${t.invalid ? `, ${t.invalid} invalid` : ''} (against the skill at ${SKILL_DIR})`);
  }
  if (r.notInstalled && (r.notInstalled.core.length || r.notInstalled.gaps.length || r.notInstalled.optional.length)) {
    const n = r.notInstalled;
    const gaps = n.gaps.length ? `, ${n.gaps.length} core the install never took (${n.gaps.join(', ')})` : '';
    out.push(`not installed: ${n.core.length} core${n.core.length ? ` (${n.core.join(', ')})` : ''}${gaps}, ${n.optional.length} optional${n.optional.length ? ` (${n.optional.join(', ')})` : ''}`);
  }
  if (r.notInstalled && r.notInstalled.unrecorded.length) out.push(`no template recorded: ${r.notInstalled.unrecorded.join(', ')}`);
  out.push('');
  if (!r.markers.length) {
    out.push('markers: none');
  } else {
    out.push('markers:');
    const byPath = new Map();
    for (const m of r.markers) byPath.set(m.path, [...(byPath.get(m.path) || []), m]);
    for (const [file, recs] of byPath) {
      const bad = recs.filter(m => !m.ok);
      const state = bad.length ? `UNBALANCED: ${bad.map(m => `${m.block}: ${m.detail}`).join('; ')}` : 'balanced';
      out.push(`  ${file}: ${recs.map(m => m.block).join(', ')} (${state})`);
    }
  }
  out.push('');
  out.push('sizes:');
  for (const f of DOCS) out.push(`  ${f}: ${r.sizes[f] === null ? 'absent' : `${r.sizes[f]} bytes`}`);
  for (const s of r.sizes.stateFiles) out.push(`  ${s.path}: ${s.bytes} bytes`);
  out.push(`codex project_doc_max_bytes: ${r.sizes.codexLimit.bytes} (${r.sizes.codexLimit.source === 'Codex default' ? 'Codex default' : r.sizes.codexLimit.source})`);
  out.push(`ids: DEC ${r.ids.DEC}, D ${r.ids.D}, Q ${r.ids.Q}, Dnum ${r.ids.Dnum}`);
  out.push(r.registry
    ? `registry: ${r.registry.held} held row(s)${r.registry.scope === 'whole-file' ? ' (no active markers: counted the whole file)' : ''}`
    : 'registry: absent');
  out.push(`policy: ${r.policy.length ? r.policy.map(p => `${p.path} ${p.status}`).join(', ') : 'no status line'}`);
  out.push('');
  if (!r.hazards.length) {
    out.push('hazards: none');
  } else {
    out.push(`hazards (${r.hazards.length}):`);
    for (const h of r.hazards) {
      const where = h.path ? ` ${h.path}${h.line ? `:${h.line}` : ''}` : '';
      out.push(`- ${h.id}${where} -- ${h.detail}`);
    }
  }
  if (r.proposals.length) {
    out.push('', `upgrade proposals (${r.proposals.length}):`);
    for (const p of r.proposals) out.push(`- ${p.id} ${p.path}${p.line ? `:${p.line}` : ''} -- ${p.detail}`);
  }
  return `${out.join('\n').replace(/[^\x20-\x7e\n]/g, '?')}\n`;
}

// ---- --base -----------------------------------------------------------------

const FULL_CLONE = 'pass --history <a full clone of the skill repository>';

/** --base: prints the template text a manifest entry was generated from, found in the skill
 *  repository's history by the templateSha256 the manifest recorded: the base of the
 *  upgrade's three-way merge (upgrade.md step 2). A block entry (`path#block`, as --hash takes
 *  it) prints its whole template, the hash covering the whole file; the merge cuts the block out
 *  of it. Exit 1 when no commit holds it. */
function printBase(spec, history) {
  const { rel, block } = splitSpec(spec);
  const name = block === null ? rel : `${rel}#${block}`;
  let entries = null;
  try { entries = JSON.parse(read(MANIFEST, Infinity)).entries; } catch { entries = null; }
  if (!Array.isArray(entries)) fail(`--base needs ${MANIFEST} with an entries list`);
  const entry = entries.find(e => e && typeof e === 'object' && e.path === rel && (block === null ? !e.block : e.block === block) && typeof e.template === 'string');
  if (!rel || !entry) fail(`${MANIFEST} has no template-backed entry ${spec}`);
  if (typeof entry.templateSha256 !== 'string') fail(`${spec} records no templateSha256: its base is unknown`);
  const template = safeRel(entry.template);
  if (!template || !template.startsWith('templates/')) fail(`${spec}: its template ${entry.template} is not under templates/`);
  const top = history === null
    ? (gitAt(SKILL_DIR, ['rev-parse', '--show-toplevel']) || '').trim()
    : path.resolve(history);
  if (!top) {
    process.stderr.write(`harness-status: the skill at ${SKILL_DIR} is not in a git repository: ${FULL_CLONE}\n`);
    process.exit(1);
  }
  // every version of the template any commit wrote (a merge's own resolution too), oldest last
  const log = gitAt(top, ['log', '--all', '-m', '--no-abbrev', '--format=%x01%H %cs', '--raw', '--', `:(top,glob)**/${template}`]);
  if (log === null) {
    process.stderr.write(`harness-status: ${top} is not a git repository: ${FULL_CLONE}\n`);
    process.exit(1);
  }
  const written = new Map();
  for (const chunk of log.split('\x01').slice(1)) {
    const [commit, date] = chunk.slice(0, chunk.indexOf('\n')).split(' ');
    for (const m of chunk.matchAll(/^:\d+ \d+ [0-9a-f]+ ([0-9a-f]+) /gm)) {
      if (!/^0+$/.test(m[1])) written.set(m[1], { commit, date });
    }
  }
  for (const [blob, at] of written) {
    const text = gitAt(top, ['cat-file', 'blob', blob]);
    if (text === null || sha(text) !== entry.templateSha256) continue;
    process.stdout.write(text);
    process.stderr.write(`harness-status: base of ${name}: ${template} at ${at.commit.slice(0, 12)} (${at.date})\n`);
    process.exit(0);
  }
  process.stderr.write(`harness-status: no commit in ${top} holds ${template} with sha256 ${entry.templateSha256.slice(0, 12)}; a plugin cache is a shallow clone: ${FULL_CLONE}\n`);
  process.exit(1);
}

// ---- main -------------------------------------------------------------------

/** { repoArg, text, specs, base, history } from argv; an unknown option or a missing value exits 2. */
function parseArgs(argv) {
  const out = { repoArg: null, text: false, specs: null, base: null, history: null };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--text') out.text = true;
    else if (out.specs) out.specs.push(a);
    else if (a === '--hash') out.specs = [];
    else if (a === '--base' || a === '--history') {
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('--')) fail(`${a} needs a value`);
      out[a.slice(2)] = value;
      i += 1;
    } else if (a.startsWith('--')) fail(`unknown option ${a}`);
    else if (out.repoArg === null) out.repoArg = a;
    else fail(`unexpected argument ${a}`);
  }
  return out;
}

/** --hash: one sha256 line per spec; exit 2 when any path or block is missing. */
function printHashes(specs) {
  let missing = false;
  for (const spec of specs) {
    const r = hashSpec(spec);
    if (r.error) {
      process.stderr.write(`harness-status: ${r.error}\n`);
      missing = true;
    } else {
      process.stdout.write(`${r.hash}  ${spec}\n`);
    }
  }
  process.exit(missing ? 2 : 0);
}

function main() {
  const { repoArg, text, specs, base, history } = parseArgs(process.argv.slice(2));
  if (repoArg === null) fail('missing <repo>');
  if (specs && text) fail('--hash and --text cannot be combined');
  if (specs && !specs.length) fail('--hash needs at least one path or path#block');
  if (base !== null && (specs || text)) fail('--base cannot be combined with --hash or --text');
  if (history !== null && base === null) fail('--history needs --base');
  REPO = path.resolve(repoArg);
  let s = null;
  try { s = fs.statSync(REPO); } catch { s = null; }
  if (!s || !s.isDirectory()) fail(`not a directory: ${repoArg}`);
  if (base !== null) printBase(base, history);
  if (specs) printHashes(specs);

  const report = buildReport();
  process.stdout.write(text ? renderText(report) : `${JSON.stringify(report, null, 2)}\n`);
}

module.exports = { READONLY_CLAIM, TEMPLATES_SINCE, BINDINGS_MAX_LINES, BINDINGS_HARD_LINES };

if (require.main === module) main();
