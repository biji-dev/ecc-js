/**
 * The acceptance test of `harness migrate` (C6, reference/upgrade.md "Upgrading to v14"): an old-shape install
 * (v6, v12, v13) goes to v14. The dry run says READY, --apply does the script half, the owner's judgment
 * half (done here as an owner would) makes --check say MIGRATE READY, and a second run has nothing to do.
 *
 * The fixtures are built here from ecc-js history (`git show <commit>:skills/harness-bootstrap/...`), the
 * fixture builder of the v14 work folded in as CommonJS (N13). Only the HARNESS_HOME half of an install is
 * made, through the install modules, in temp dirs: never the user settings, a PATH link or a schedule. The
 * CLI runs from that installed copy with HOME and HARNESS_HOME in temp dirs.
 */

const { test } = require('node:test');
const assert = require('node:assert');
const { execFileSync, spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const {
  chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync,
  unlinkSync, writeFileSync,
} = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { dirname, join, relative, resolve, sep } = require('node:path');
const { pathToFileURL } = require('node:url');
const { isDeepStrictEqual } = require('node:util');

const ROOT = path.join(__dirname, '..', '..');
const SKILL_DIR = path.join(ROOT, 'skills', 'harness-bootstrap');
const load = rel => import(pathToFileURL(path.join(SKILL_DIR, 'runtime', rel)).href);
const RELEASES = ['ff79e380', 'fd630910', '931c8e3e'];
const TMP = realpathSync(os.tmpdir());

// ==== the fixture builder (.review-work/v14-runtime/fixtures/build.mjs), folded in ==========================
// Fixture installs of the copied harness at three historical shapes (v6, v12, v13), each a git repo, plus an
// oracle (returned, not written) of what `harness migrate` must find in it. Template text comes only from
// ecc-js history; everything else in a fixture is neutral text written here.
// Layout: <dir>/repo (the git repo).

const SKILL = 'skills/harness-bootstrap';
const FIXED_DATE = '2026-11-20T12:00:00+00:00';
const HARNESS_HOOKS = ['command-guard', 'edit-guard', 'context-budget', 'session-resume', 'leftover-processes'];
const HARNESS_HOOK_RE = /\.claude\/hooks\/(command-guard|edit-guard|context-budget|session-resume|leftover-processes)\.mjs/;

const SHAPES = {
  v6: {
    commit: 'ff79e380', version: 6, project: 'shop', generated: '2026-10-30', mode: 'change',
    targets: ['claude', 'codex'],
    roles: {
      runner: 'task-runner', 'lane-a': 'plan-conformance-auditor', 'lane-b': 'blast-radius-auditor',
      'lane-c': 'claim-auditor', implementer: 'implementer', 'rule-origins': 'docs/harness/rule-origins.md',
      log: 'docs/harness/log.md', 'follow-ups': 'docs/harness/follow-ups.md', 'decision-log': 'docs/harness/decisions.md',
    },
    ruleOrigins: 'docs/harness/rule-origins.md', decisions: 'docs/harness/decisions.md', extraScaffolds: [],
  },
  v12: {
    commit: 'fd630910', version: 12, project: 'shop', generated: '2026-11-08', mode: 'plan',
    targets: ['claude'],
    roles: {
      runner: 'task-runner', 'lane-a': 'plan-conformance-auditor', 'lane-b': 'blast-radius-auditor',
      'lane-c': 'claim-auditor', implementer: 'implementer', 'rule-origins': 'harness/rule-origins.md',
      log: 'harness/log.md', 'follow-ups': 'harness/follow-ups.md', 'decision-log': 'harness/decision-log.md',
    },
    ruleOrigins: 'harness/rule-origins.md', decisions: 'harness/decision-log.md', extraScaffolds: ['harness/upstream-notes.md'],
  },
  v13: {
    commit: '931c8e3e', version: 13, project: 'ledger', generated: '2026-11-20', mode: 'plan',
    targets: ['claude', 'zcode'],
    roles: { runner: 'task-runner', log: 'docs/harness-log.md', 'follow-ups': 'docs/follow-ups.md' },
    ruleOrigins: 'docs/harness/rule-origins.md', decisions: 'docs/harness/decisions.md', extraScaffolds: [],
  },
};

const PROJECTS = {
  shop: { prefix: 'SHOP', num: 12, pm: 'bun', mainline: 'main' },
  ledger: { prefix: 'LG', num: 7, pm: 'npm', mainline: 'trunk' },
};

// ---- small helpers -----------------------------------------------------------------------------

const sha = (text) => createHash('sha256').update(String(text).replace(/\r\n/g, '\n')).digest('hex');
const MARKER = /^\s*<!-- harness:(begin|end) (\S+) -->\s*$/;

/** Text strictly between a block's begin and end marker lines (as harness-status.js hashes it), or null. */
function blockText(text, block) {
  const ls = String(text).replace(/\r\n/g, '\n').split('\n');
  let begin = -1;
  for (let i = 0; i < ls.length; i += 1) {
    const m = ls[i].match(MARKER);
    if (!m || m[2] !== block) continue;
    if (m[1] === 'begin' && begin < 0) begin = i;
    else if (m[1] === 'end' && begin >= 0) return ls.slice(begin + 1, i).join('\n');
  }
  return null;
}

function gitEnv() {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!k.startsWith('GIT_')) env[k] = v;
  return {
    ...env,
    GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'fixture', GIT_AUTHOR_EMAIL: 'fixture@example.invalid',
    GIT_COMMITTER_NAME: 'fixture', GIT_COMMITTER_EMAIL: 'fixture@example.invalid',
    GIT_AUTHOR_DATE: FIXED_DATE, GIT_COMMITTER_DATE: FIXED_DATE,
  };
}

function git(cwd, args) {
  return execFileSync('git', ['-C', cwd, ...args], {
    env: gitEnv(), encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
  });
}

/** Replace `from` with `to`, refusing unless `from` occurs exactly once. */
function once(text, from, to, label) {
  const n = text.split(from).length - 1;
  if (n !== 1) throw new Error(`${label}: expected one occurrence of ${JSON.stringify(from)}, found ${n}`);
  return text.replace(from, () => to);
}

const sq = (s) => `'${String(s).replace(/'/g, "'\\''")}'`;
const lines = (...ls) => `${ls.join('\n')}\n`;

/** The ecc-js repository the templates are read from: this checkout's root. */
function defaultRepoRoot() {
  return ROOT;
}

const templateCache = new Map();
function templates(repoRoot, commit) {
  const key = `${repoRoot}\0${commit}`;
  if (!templateCache.has(key)) {
    const names = git(repoRoot, ['ls-tree', '-r', '--name-only', commit, '--', `${SKILL}/templates`])
      .split('\n').filter(Boolean).map((p) => p.slice(`${SKILL}/templates/`.length)).sort();
    templateCache.set(key, { names, text: new Map() });
  }
  return templateCache.get(key);
}
function templateText(repoRoot, commit, rel) {
  const t = templates(repoRoot, commit);
  if (!t.text.has(rel)) t.text.set(rel, git(repoRoot, ['show', `${commit}:${SKILL}/templates/${rel}`]));
  return t.text.get(rel);
}

function checkSkillVersion(repoRoot, shape) {
  const s = SHAPES[shape];
  const text = git(repoRoot, ['show', `${s.commit}:${SKILL}/SKILL.md`]);
  const m = text.match(/^\s*version:\s*(\d+)\s*$/m);
  if (!m || Number(m[1]) !== s.version) {
    throw new Error(`${s.commit}:${SKILL}/SKILL.md has version ${m ? m[1] : '(none)'}, expected ${s.version}`);
  }
}

function profile(project) {
  if (!/^[a-z][a-z0-9-]*$/.test(project)) throw new Error(`project name must match ^[a-z][a-z0-9-]*$: ${project}`);
  const p = PROJECTS[project] || { prefix: project.replace(/-/g, '').toUpperCase(), num: 12, pm: 'npm', mainline: 'main' };
  const unit = `${p.prefix}-${p.num}`;
  return { project, ...p, unit, idPattern: `${p.prefix}-[0-9]+`, branch: `task/${unit.toLowerCase()}` };
}

// ---- where each template goes --------------------------------------------------------------------

/** Install paths of one template at a shape ([] = not installed at this shape). */
function destsFor(shape, rel) {
  if (rel === 'agents-rules.md') return []; // copied as AGENTS.md's rules block, not a file
  if (rel === 'unit-stack.sh' || rel.startsWith('workflows/')) return [];
  if (rel === 'scripts/claude-run.mjs' || rel.startsWith('scripts/lib/claude-run-core')) return [];
  if (rel === 'harness-guard.sh') {
    return shape === 'v6' ? ['.githooks/harness-guard.sh']
      : ['.githooks/pre-commit', '.githooks/pre-merge-commit', '.githooks/reference-transaction'];
  }
  if (rel === 'leftover-processes.mjs' && shape === 'v6') return [];
  // the v13 install this shape mirrors carries no intake script
  if (shape === 'v13' && (rel === 'scripts/intake.mjs' || rel.startsWith('scripts/lib/intake-core'))) return [];
  const hook = rel.replace(/\.mjs$/, '');
  if (!rel.includes('/') && HARNESS_HOOKS.includes(hook)) return [`.claude/hooks/${rel}`];
  if (rel === 'run-gates.sh') return ['scripts/run-gates.sh'];
  if (rel === 'harness-models.json') return ['.agents/harness-models.json'];
  if (rel.startsWith('scripts/')) return [rel];
  throw new Error(`no install path for template ${rel} at ${shape}`);
}

// ---- bindings written into [B] regions at install ----------------------------------------------

const DOC_GLOBS_BASE = [
  '*.md', 'docs/**/*.md', 'harness/**/*.md', '.claude/rules/**/*.md', '.claude/skills/**/*.md',
  '.agents/skills/**/*.md', '.claude/agents/**/*.md',
];
const jsArray = (name, items) => `export const ${name} = [\n${items.map((g) => `  '${g}',\n`).join('')}];`;

const EXTRA_RULES_TEXT = [
  'export const EXTRA_RULES = [',
  '  {',
  "    name: 'no-db-reset',",
  "    test: ({ argv }) => basename(argv[0] || '') === 'npx' && argv.includes('db-reset'),",
  "    reason: 'a database reset drops the shared dev data: ask the owner to run it',",
  '  },',
  '];',
].join('\n');

function gatesFor(p) {
  const run = p.pm === 'bun' ? 'bun run' : 'npm run -s';
  if (p.pm === 'bun') {
    return [
      { name: 'typecheck', mode: 'always', cmd: `${run} typecheck` },
      { name: 'lint', mode: 'always', cmd: `${run} lint` },
      { name: 'test', mode: 'full', cmd: 'node scripts/run-counted.mjs --kind bun --min 40 -- bun test', counted: '^COUNTED bun [1-9][0-9]* passed' },
    ];
  }
  return [
    { name: 'typecheck', mode: 'always', cmd: `${run} typecheck` },
    { name: 'lint', mode: 'always', cmd: `${run} lint -- --format 'stylish'` },
    { name: 'test', mode: 'full', cmd: 'node scripts/run-counted.mjs --kind vitest --min 25 -- npx vitest run', counted: '^COUNTED vitest [1-9][0-9]* passed' },
  ];
}
const gateLine = (g) => (g.counted === undefined
  ? `gate ${g.name} ${g.mode} ${sq(g.cmd)}`
  : `gate_counted ${g.name} ${g.mode} ${sq(g.counted)} ${sq(g.cmd)}`);

/** The install-time text of one template at one install path; records each binding in `oracle`. */
function bindTemplate(rel, text, ctx) {
  const { s, p, oracle } = ctx;
  const bind = (module, name, value) => { (oracle.bindings[module] ||= {})[name] = value; };
  let t = text.replace(/\(generated YYYY-MM-DD/, `(generated ${s.generated}`);
  const trunk = p.mainline !== 'main';
  switch (rel) {
    case 'harness-guard.sh': {
      t = once(t, "ID_PATTERN='[A-Z][A-Z0-9]*(-[A-Z][A-Z0-9]*)*-[0-9]+[A-Za-z]?'", `ID_PATTERN='${p.idPattern}'`, rel);
      bind('harness-guard', 'ID_PATTERN', p.idPattern);
      if (trunk) { t = once(t, 'MAINLINE="main"', `MAINLINE="${p.mainline}"`, rel); bind('harness-guard', 'MAINLINE', p.mainline); }
      break;
    }
    case 'run-gates.sh': {
      const gates = gatesFor(p);
      const block = [`# ${p.project}: the gates bound at install`, ...gates.map(gateLine), '# <<< harness:gates'].join('\n');
      t = once(t, '\n# <<< harness:gates\n', `\n${block}\n`, rel);
      oracle.gates = gates;
      if (trunk && ctx.shape !== 'v6') { t = once(t, "\nMAINLINE='main'\n", `\nMAINLINE='${p.mainline}'\n`, rel); bind('run-gates', 'MAINLINE', p.mainline); }
      break;
    }
    case 'scripts/lib/unit-step-core.mjs': {
      t = once(t, "export const STEPS_DIR = 'docs/plans';", `export const STEPS_DIR = '${ctx.stepsDir}';`, rel);
      bind('unit-step-core', 'STEPS_DIR', ctx.stepsDir);
      break;
    }
    case 'context-budget.mjs': {
      t = once(t, 'const WARN = Number(process.env.CONTEXT_BUDGET_WARN ?? 220_000);', 'const WARN = Number(process.env.CONTEXT_BUDGET_WARN ?? 200_000);', rel);
      bind('context-budget', 'WARN', 200000);
      break;
    }
    case 'scripts/lib/docs-drift-core.mjs': {
      const globs = [...DOC_GLOBS_BASE, 'notes/**/*.md'];
      t = once(t, jsArray('DOC_GLOBS', DOC_GLOBS_BASE), jsArray('DOC_GLOBS', globs), rel);
      bind('docs-drift-core', 'DOC_GLOBS', globs);
      break;
    }
    case 'scripts/lib/unit-record-core.mjs': {
      const re = 'conform|claim|lane-a|lane-b|lane-c|security';
      t = once(t, 'export const AUDITOR_SOURCE = /conform|claim|lane-a|lane-c/i;', `export const AUDITOR_SOURCE = /${re}/i;`, rel);
      bind('unit-record-core', 'AUDITOR_SOURCE', { re, flags: 'i' });
      break;
    }
    case 'command-guard.mjs': {
      t = once(t, 'export const EXTRA_RULES = [];', EXTRA_RULES_TEXT, rel);
      oracle.handBound.push('command-guard.EXTRA_RULES');
      if (trunk) {
        t = once(t, "export const MAINLINE = ['main', 'master'];", `export const MAINLINE = ['${p.mainline}'];`, rel);
        bind('command-guard', 'MAINLINE', [p.mainline]);
      }
      break;
    }
    case 'session-resume.mjs': {
      t = once(t, "export const STATE_DIR = 'docs/plans';", `export const STATE_DIR = '${ctx.stepsDir}';`, rel);
      bind('session-resume', 'STATE_DIR', ctx.stepsDir);
      t = once(t, 'export const MAX_BYTES = 4000;', 'export const MAX_BYTES = 6000;', rel);
      bind('session-resume', 'MAX_BYTES', 6000);
      if (trunk) { t = once(t, "export const MAIN = 'main';", `export const MAIN = '${p.mainline}';`, rel); bind('session-resume', 'MAIN', p.mainline); }
      break;
    }
    default:
  }
  return t;
}

/** Edits made after install: the manifest's sha256 no longer matches these files. */
function afterInstall(files, ctx) {
  const { oracle } = ctx;
  const est = 'scripts/lib/estimate-core.mjs';
  files[est].text = once(files[est].text, 'const MAX_LEFT_OUT_LINES = 10;',
    'const MAX_LEFT_OUT_LINES = 20; // local fix: ten lines hid most rows of a long log', est);
  oracle.localFixes.push(est);
  const sr = '.claude/hooks/session-resume.mjs';
  if (files[sr]) {
    files[sr].text = once(files[sr].text, 'export const MAX_BYTES = 6000;', 'export const MAX_BYTES = 8000;', sr);
    oracle.bindings['session-resume'].MAX_BYTES = 8000;
    oracle.editedBindingsAfterInstall.push({ path: sr, module: 'session-resume', name: 'MAX_BYTES', atInstall: 6000, now: 8000 });
  }
}

// ---- records and project files -------------------------------------------------------------------

const BLOCK_TEXT = {
  policy: ['Stakes: a fixture project with no production data; a wrong total is the worst outcome.', 'Critical paths: src/billing/.'],
  'risk-map': ['| Path | Risk |', '|---|---|', '| src/billing/ | critical |', '| src/ | cold |'],
  merge: ['Grant: merge when green after the owner reads the diff.', 'The owner merges units into the mainline.'],
  types: ['Task types: feature, fix, refactor, docs.'],
  tiers: ['Tiers: Trivial, Small, Full, chosen at intake.'],
  gates: ['Gate 1 approves the plan; Gate 2 approves the merge.'],
  stops: ['Stop on a red gate, a scope breach or an owner question.'],
  scope: ['A unit edits only the paths its scope block names.'],
  context: ['Past the context budget, send reading to subagents.'],
  triggers: ['A change under src/billing/ runs the Full tier.'],
  models: ['Models by role: .agents/harness-models.json.'],
  'do-not-adopt': ['No deploy from a unit branch.'],
  commands: ['- `bash scripts/run-gates.sh`: every gate, one result line each.', '- `node scripts/unit-step.mjs`: the step ledger.'],
  earned: ['Earned rules: none yet.'],
  run: ['Run a unit with the task-runner skill (.agents/skills/task-runner/SKILL.md).'],
  claude: ['@AGENTS.md'],
};
const block = (name, body) => [`<!-- harness:begin ${name} -->`, ...body, `<!-- harness:end ${name} -->`].join('\n');

/** Which harness blocks each record file holds at a shape, and each block's manifest kind. */
function blockLayout(shape) {
  if (shape === 'v6') {
    return {
      'AGENTS.md': [
        ['policy', 'reviewed'], ['risk-map', 'reviewed'], ['merge', 'reviewed'], ['types', 'generated'],
        ['tiers', 'generated'], ['gates', 'generated'], ['stops', 'generated'], ['scope', 'generated'],
        ['context', 'generated'], ['triggers', 'generated'], ['models', 'generated'], ['do-not-adopt', 'generated'],
        ['commands', 'generated'], ['earned', 'reviewed'], ['rules', 'generated'],
      ],
    };
  }
  const v13 = shape === 'v13';
  return {
    'AGENTS.md': [
      ['policy', 'reviewed'], ['risk-map', 'reviewed'], ['merge', 'reviewed'], ['run', 'generated'], ['rules', 'generated'],
      ['do-not-adopt', v13 ? 'reviewed' : 'generated'], ['commands', 'generated'], ['earned', 'reviewed'],
    ],
    '.agents/skills/task-runner/process.md': [
      ['types', 'generated'], ['scope', v13 ? 'reviewed' : 'generated'], ['gates', v13 ? 'reviewed' : 'generated'],
      ['tiers', v13 ? 'reviewed' : 'generated'], ['stops', v13 ? 'reviewed' : 'generated'], ['models', 'generated'],
      ['triggers', 'generated'], ['context', 'generated'],
    ],
    'CLAUDE.md': [['claude', 'generated']],
  };
}

function agentFile(name, description, model) {
  return lines('---', `name: ${name}`, `description: ${description}`, 'tools: Read, Grep, Glob, Bash', `model: ${model}`, '---', '',
    `You are the ${name}. Read the unit's state file and the diff; report findings as a table.`);
}

function ownPreCommit(p) {
  return lines(
    '#!/usr/bin/env bash',
    `# ${p.project} pre-commit: typecheck, then the full test suite, then lint. The project's own hook.`,
    '# Bypass: git commit --no-verify (the owner only).',
    'set -eo pipefail',
    '',
    'STAGED=$(git diff --cached --name-only --diff-filter=ACM)',
    'if [ -z "$STAGED" ]; then',
    '  echo "pre-commit: nothing staged."',
    '  exit 0',
    'fi',
    '',
    'echo "pre-commit: typecheck..."',
    'if ! bun run typecheck; then',
    '  echo "pre-commit: typecheck failed." >&2',
    '  exit 1',
    'fi',
    '',
    'echo "pre-commit: tests..."',
    'if ! bun test --bail 2>&1 | tail -20; then',
    '  echo ""',
    '  echo "pre-commit: tests failed. Fix them, or ask the owner." >&2',
    '  exit 1',
    'fi',
    '',
    'echo "pre-commit: lint..."',
    'if ! bun run lint; then',
    '  echo "pre-commit: lint failed." >&2',
    '  exit 1',
    'fi',
    '',
    'echo "pre-commit: ok"',
  );
}

function ownCommitMsg(p) {
  return lines(
    '#!/usr/bin/env bash',
    `# ${p.project} commit-msg: a commit that touches src/billing/ names its tier. The project's own hook.`,
    'set -eo pipefail',
    'MSG_FILE="$1"',
    '[ -f "$MSG_FILE" ] || exit 0',
    'STAGED=$(git diff --cached --name-only --diff-filter=ACM)',
    'case "$STAGED" in',
    '  *src/billing/*)',
    "    if ! grep -Eq '\\[tier: (trivial|small|full)\\]' \"$MSG_FILE\"; then",
    '      echo "commit-msg: a src/billing/ change names its tier, e.g. [tier: small]." >&2',
    '      exit 1',
    '    fi',
    '    ;;',
    'esac',
    'exit 0',
  );
}

function ownPrePush(p) {
  return lines(
    '#!/usr/bin/env bash',
    `# ${p.project} pre-push: refuse a push that would fail CI's cheap checks. Tests stay in CI.`,
    '# Bypass: git push --no-verify (the owner only).',
    'set -euo pipefail',
    '',
    'echo "pre-push: lint, typecheck"',
    'if ! npm run -s lint; then',
    '  echo "pre-push: lint failed." >&2',
    '  exit 1',
    'fi',
    'if ! npm run -s typecheck >/dev/null; then',
    '  echo "pre-push: typecheck failed. Run npm run typecheck to see it." >&2',
    '  exit 1',
    'fi',
    'echo "pre-push: ok"',
  );
}

const BROWSER_GUARD = lines(
  '#!/usr/bin/env node',
  "// The project's own browser-guard hook (no harness template): PreToolUse, PostToolUse and",
  '// PostToolUseFailure on browser MCP tools. One browser session at a time; exits 0 on any error.',
  "import { readFileSync } from 'node:fs';",
  '',
  'let input = {};',
  "try { input = JSON.parse(readFileSync(0, 'utf8') || '{}'); } catch { process.exit(0); }",
  "const tool = String(input.tool_name || '');",
  'if (!/playwright|chrome|devtools|puppeteer|browser/.test(tool)) process.exit(0);',
  'process.exit(0);',
);
const BROWSER_GUARD_TEST = lines(
  "import { spawnSync } from 'node:child_process';",
  "import { test } from 'node:test';",
  "import assert from 'node:assert/strict';",
  '',
  "test('browser-guard passes a non-browser tool', () => {",
  "  const r = spawnSync(process.execPath, ['.claude/hooks/browser-guard.mjs'], { input: '{\"tool_name\":\"Bash\"}' });",
  '  assert.equal(r.status, 0);',
  '});',
);

const hookEntry = (command, timeout = 10) => ({ type: 'command', command, timeout });
const ccHook = (h) => hookEntry(`node "$CLAUDE_PROJECT_DIR/.claude/hooks/${h}.mjs"`, h === 'leftover-processes' ? 30 : 10);
const zcHook = (h) => hookEntry(`node "\${ZCODE_PROJECT_DIR}/.claude/hooks/${h}.mjs"`, h === 'leftover-processes' ? 30 : 10);
const EDIT_MATCHER = 'Edit|Write|MultiEdit|NotebookEdit';
const BROWSER_MATCHER = 'mcp__.*(playwright|chrome|devtools|puppeteer|browser).*';
const PRETTIER = { matcher: 'Edit|Write', hooks: [hookEntry('npx prettier --write .', 30)] };

function settingsFor(shape, p) {
  const allow = p.pm === 'bun' ? ['Bash(bun test *)', 'Bash(git diff *)'] : ['Bash(npm run *)', 'Bash(git diff *)'];
  if (shape === 'v6') {
    return {
      permissions: { allow },
      hooks: {
        PreToolUse: [{ matcher: 'Bash', hooks: [ccHook('command-guard')] }, { matcher: EDIT_MATCHER, hooks: [ccHook('edit-guard')] }],
        Stop: [{ hooks: [ccHook('context-budget')] }],
        UserPromptSubmit: [{ hooks: [ccHook('context-budget')] }],
        PostToolUse: [{ hooks: [ccHook('context-budget')] }, PRETTIER],
      },
    };
  }
  if (shape === 'v12') {
    const browser = { matcher: BROWSER_MATCHER, hooks: [hookEntry('node "$CLAUDE_PROJECT_DIR/.claude/hooks/browser-guard.mjs"')] };
    return {
      autoCompactWindow: 300000,
      permissions: { allow },
      hooks: {
        PreToolUse: [{ matcher: 'Bash', hooks: [ccHook('command-guard')] }, { matcher: EDIT_MATCHER, hooks: [ccHook('edit-guard')] }, browser],
        UserPromptSubmit: [{ hooks: [ccHook('context-budget')] }, { hooks: [ccHook('session-resume')] }, { hooks: [ccHook('leftover-processes')] }],
        PostToolUse: [{ hooks: [ccHook('context-budget')] }, browser],
        PostToolUseFailure: [browser],
        SessionStart: [{ hooks: [ccHook('session-resume')] }, { hooks: [ccHook('leftover-processes')] }],
        Stop: [{ hooks: [ccHook('leftover-processes')] }],
      },
    };
  }
  return {
    permissions: { allow },
    hooks: {
      PreToolUse: [{ matcher: 'Bash', hooks: [ccHook('command-guard')] }, { matcher: EDIT_MATCHER, hooks: [ccHook('edit-guard')] }],
      PostToolUse: [{ hooks: [ccHook('context-budget')] }, PRETTIER],
      Stop: [{ hooks: [ccHook('leftover-processes')] }],
      UserPromptSubmit: [{ hooks: [ccHook('context-budget'), ccHook('leftover-processes')] }, { hooks: [ccHook('session-resume')] }],
      SessionStart: [{ matcher: 'startup|resume|clear|compact', hooks: [ccHook('session-resume')] }, { hooks: [ccHook('leftover-processes')] }],
    },
  };
}

function zcodeConfig() {
  return {
    $comment: 'ZCode project hooks. Config-file hooks run only with enabled: true.',
    hooks: {
      enabled: true,
      events: {
        SessionStart: [{ matcher: 'startup|resume|clear|compact', hooks: [zcHook('session-resume')] }],
        PreToolUse: [{ matcher: 'Bash', hooks: [zcHook('command-guard')] }, { matcher: 'Edit|Write', hooks: [zcHook('edit-guard')] }],
        UserPromptSubmit: [{ hooks: [zcHook('session-resume'), zcHook('leftover-processes')] }],
      },
    },
  };
}

function commandsOf(obj, out = []) {
  if (Array.isArray(obj)) obj.forEach((v) => commandsOf(v, out));
  else if (obj && typeof obj === 'object') {
    if (typeof obj.command === 'string' && obj.type === 'command') out.push(obj.command);
    else Object.values(obj).forEach((v) => commandsOf(v, out));
  }
  return out;
}

function stateFile(p, shape) {
  return lines(
    `Unit: ${p.unit}`,
    `Mode: ${SHAPES[shape].mode}`,
    'Type: feature',
    'Tier: small',
    'Never-auto: none',
    'Deliverable: 1 of 1 - totals on the summary page',
    'Deliverable started: 2026-11-20T09:00:00Z',
    'Demo: open the summary page; add two items; expect their sum',
    `Branch: ${p.branch}`,
    'Worktree: main',
    'Base: (recorded at claim)',
    'Claimed: 2026-11-20T09:00:00Z',
    'Owner wait: 0m',
    'Grant: the owner merges after review',
    'Stop: none',
    '',
    '## Scope',
    'src/ only.',
    '',
    '## Ledger',
    '| Step | Status | Evidence |',
    '|---|---|---|',
    '| 5 | started | implement |',
    '',
    '## Findings',
    '| ID | Sev | Source | Also | Status | Note |',
    '|---|---|---|---|---|---|',
    '',
    '## Decisions',
    '',
    '## Pushed back',
    'OUT dropped: 0',
    '',
    '## Next',
    'Step 5 (implement) is running; step 6 (gates) is next.',
  );
}

function registry(p) {
  return lines(
    '<!-- harness:active -->',
    '| # | Unit | Step | Branch | Worktree | Resources | Claimed (UTC) |',
    '|---|---|---|---|---|---|---|',
    '| 0 | mainline - never claimed | | | main | | |',
    `| 1 | ${p.unit} | 5 | ${p.branch} | main | | 2026-11-20 09:00 |`,
    '<!-- /harness:active -->',
  );
}

// ---- one fixture ---------------------------------------------------------------------------------

/** Build one fixture in `dir` (wiped first): `dir/repo`. Returns { dir, expected } (the oracle, not written). */
function buildFixture({ dir, shape, project, repoRoot = defaultRepoRoot() }) {
  const s = SHAPES[shape];
  if (!s) throw new Error(`unknown shape ${shape} (v6, v12 or v13)`);
  const p = profile(project || s.project);
  const abs = resolve(dir);
  if (abs === sep || resolve(repoRoot).startsWith(abs + sep) || abs === resolve(repoRoot)) throw new Error(`refusing to wipe ${abs}`);
  checkSkillVersion(repoRoot, shape);
  rmSync(abs, { recursive: true, force: true });
  const repo = join(abs, 'repo');
  mkdirSync(repo, { recursive: true });

  const stepsDir = 'docs/units';
  const oracle = {
    shape, project: p.project, repo: 'repo', skillVersion: s.version, templateCommit: s.commit, mainline: p.mainline,
    unitBranch: p.branch, bindings: {}, gates: [], handBound: [], localFixes: [], editedBindingsAfterInstall: [],
    ownHooks: {}, settingsRemove: [], settingsKeep: [], heldRows: [], kept: [], provided: [],
  };
  const ctx = { s, p, shape, oracle, stepsDir };
  const files = {}; // path -> { text, exec }
  const put = (path, text, exec = false) => { files[path] = { text, exec }; };
  const entries = [];
  const fileEntry = (path, kind, extra = {}, hashed = true) => entries.push({ path, kind, ...extra, ...(hashed ? { sha256: sha(files[path].text) } : {}) });

  // project base (commit 1)
  const pkg = p.pm === 'bun'
    ? { name: p.project, private: true, type: 'module', scripts: { typecheck: 'tsc --noEmit', lint: 'eslint .', test: 'bun test' } }
    : { name: p.project, private: true, type: 'module', scripts: { typecheck: 'tsc --noEmit', lint: 'eslint .', test: 'vitest run' } };
  put('package.json', `${JSON.stringify(pkg, null, 2)}\n`);
  put('src/summary.js', lines('export function total(items) {', '  return items.reduce((sum, item) => sum + item.price, 0);', '}'));
  put('.gitignore', lines('node_modules/', '.claude/registry.md', '.review-work/', '.codex-runs/'));
  const ownHookPaths = [];
  if (shape === 'v6') {
    put('.githooks/pre-commit', ownPreCommit(p), true);
    put('.githooks/commit-msg', ownCommitMsg(p), true);
    ownHookPaths.push('.githooks/pre-commit', '.githooks/commit-msg');
  }
  if (shape === 'v13') {
    put('.githooks/pre-push', ownPrePush(p), true);
    ownHookPaths.push('.githooks/pre-push');
  }
  const baseFiles = Object.keys(files);

  // harness install (commit 2): blocks first, as the real manifests list them
  const rulesTpl = templateText(repoRoot, s.commit, 'agents-rules.md');
  const rulesInner = blockText(rulesTpl, 'rules');
  if (rulesInner === null) throw new Error('agents-rules.md has no rules block');
  const layout = blockLayout(shape);
  const intro = {
    'AGENTS.md': [`# ${p.project}`, '', 'Agent rules for this repository.'],
    '.agents/skills/task-runner/process.md': ['# Task runner process', '', 'The steps, gates and stops of one unit.'],
    'CLAUDE.md': [`# ${p.project}`, ''],
  };
  for (const [path, blocks] of Object.entries(layout)) {
    const body = blocks.map(([name]) => block(name, name === 'rules' ? [rulesInner] : BLOCK_TEXT[name]));
    put(path, lines(...intro[path], '', body.join('\n\n')));
  }
  if (shape === 'v6') put('CLAUDE.md', lines(`# ${p.project}`, '', '@AGENTS.md'));
  const blockEntries = [];
  for (const [path, blocks] of Object.entries(layout)) {
    for (const [name, kind] of blocks) {
      const e = { path, block: name, kind };
      if (name === 'rules') { e.template = 'templates/agents-rules.md'; e.templateSha256 = sha(rulesTpl); }
      if (kind === 'generated' || shape === 'v6') e.sha256 = sha(blockText(files[path].text, name));
      blockEntries.push(e);
    }
  }
  entries.push(...blockEntries);
  if (shape === 'v6') fileEntry('CLAUDE.md', 'reviewed');

  // template-backed files
  const tplEntries = [];
  for (const rel of templates(repoRoot, s.commit).names) {
    const dests = destsFor(shape, rel);
    if (!dests.length) continue;
    const tpl = templateText(repoRoot, s.commit, rel);
    const bound = bindTemplate(rel, tpl, ctx);
    for (const d of dests) {
      put(d, bound, d.startsWith('.githooks/') || d.endsWith('.sh'));
      tplEntries.push({ path: d, kind: 'generated', template: `templates/${rel}`, templateSha256: sha(tpl), sha256: sha(bound) });
      oracle.provided.push(d);
    }
  }
  tplEntries.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  entries.push(...tplEntries);

  // records
  put('.agents/skills/task-runner/SKILL.md', lines('---', 'name: task-runner',
    `description: Runs one unit of ${p.project}'s work through claim, implement, gates, review and land.`, '---', '',
    '# Task runner', '', shape === 'v6' ? 'The steps and gates are in AGENTS.md.' : 'The steps and gates are in process.md.'));
  put('.claude/agents/implementer.md', agentFile('implementer', 'Implements one slice of a unit to its spec.', 'sonnet'));
  put('.claude/agents/claim-auditor.md', agentFile('claim-auditor', "Checks each claim in a unit's record against the diff.", 'opus'));
  put('.claude/agents/blast-radius-auditor.md', agentFile('blast-radius-auditor', 'Lists what a diff can break outside its scope.', 'opus'));
  put('.claude/agents/plan-conformance-auditor.md', agentFile('plan-conformance-auditor', "Checks a diff against the unit's plan rows.", 'opus'));
  put(s.ruleOrigins, lines('# Rule origins', '', "Each harness rule's origin is in the skill's reference/rules.md."));
  const v13 = shape === 'v13';
  fileEntry('.agents/skills/task-runner/SKILL.md', v13 ? 'reviewed' : 'generated', {}, !v13);
  for (const a of ['implementer', 'plan-conformance-auditor', 'blast-radius-auditor', 'claim-auditor']) {
    const reviewed = v13 && (a === 'implementer' || a === 'plan-conformance-auditor');
    fileEntry(`.claude/agents/${a}.md`, reviewed ? 'reviewed' : 'generated', {}, !reviewed);
  }
  fileEntry(s.ruleOrigins, 'generated');
  if (shape === 'v12') {
    put('.claude/hooks/browser-guard.mjs', BROWSER_GUARD);
    put('scripts/lib/browser-guard.test.mjs', BROWSER_GUARD_TEST);
    fileEntry('.claude/hooks/browser-guard.mjs', 'generated');
    fileEntry('scripts/lib/browser-guard.test.mjs', 'generated');
  }
  if (v13) {
    entries.push({ path: '.githooks/pre-push', kind: 'reviewed' });
    put('.gitattributes', lines('# Record docs merge by union: units append rows at the end, so two branches never conflict on them.',
      `${s.roles.log} merge=union`, `${s.decisions} merge=union`));
    fileEntry('.gitattributes', 'generated');
  }
  // scaffolds
  put(s.roles.log, lines('# Harness log', '', '| Unit | Deliverable | Elapsed | Owner wait | Defects | Gate 1 / Gate 2 |', '|---|---|---|---|---|---|'));
  put(s.roles['follow-ups'], lines('# Follow-ups', '', '| ID | Opened | Item | Status |', '|---|---|---|---|'));
  put(s.decisions, lines('# Decisions', '', '| ID | Date | Decision | Why |', '|---|---|---|---|'));
  for (const x of s.extraScaffolds) put(x, lines('# Upstream notes', '', 'Notes for the harness skill, none yet.'));
  put('.claude/registry.md', registry(p));
  const scaffolds = [s.roles.log, s.roles['follow-ups'], s.decisions, '.claude/registry.md', ...s.extraScaffolds];
  for (const x of scaffolds) fileEntry(x, 'scaffold', {}, shape === 'v6' && x === s.roles.log);
  // the unit's state file, the hook wiring
  put(`${stepsDir}/${p.unit}.state.md`, stateFile(p, shape));
  const settings = settingsFor(shape, p);
  put('.claude/settings.json', `${JSON.stringify(settings, null, 2)}\n`);
  const wired = [...commandsOf(settings)];
  if (v13) { const z = zcodeConfig(); put('.zcode/config.json', `${JSON.stringify(z, null, 2)}\n`); wired.push(...commandsOf(z)); }
  for (const c of wired) {
    const list = HARNESS_HOOK_RE.test(c) ? oracle.settingsRemove : oracle.settingsKeep;
    if (!list.includes(c)) list.push(c);
  }

  const notTracked = v13
    ? [
      { path: '.claude/settings.json', why: 'shared settings the project also edits; the hook entries the install added are listed in its report' },
      { path: '.zcode/config.json', why: 'the ZCode hook entries, as the Claude Code ones' },
    ]
    : ['.claude/settings.json: the hook entries the install added are listed in its report', '.gitignore: .claude/registry.md, .review-work/, .codex-runs/'];
  const manifest = {
    schema: 1, skill: 'harness-bootstrap', skillVersion: s.version, generated: s.generated, modes: [s.mode], targets: s.targets,
    ...(shape === 'v12' ? { stage: 'full', flipAfter: `${p.prefix}-3` } : {}),
    roles: s.roles, notTracked, entries,
  };
  put('.agents/harness-manifest.json', `${JSON.stringify(manifest, null, 2)}\n`);

  // oracle: own hooks, held rows, kept files
  for (const h of ownHookPaths) {
    const ls = files[h].text.split('\n');
    const i = ls.findIndex((l) => /\bbun test\b|\bnpm (run )?test\b/.test(l));
    oracle.ownHooks[h.slice('.githooks/'.length)] = { path: h, fullSuiteLine: i < 0 ? null : i + 1, ...(i < 0 ? {} : { fullSuiteCommand: 'bun test --bail' }) };
  }
  oracle.heldRows.push({ unit: p.unit, branch: p.branch, grant: 'the owner merges after review', stateFile: `${stepsDir}/${p.unit}.state.md` });
  const notKept = new Set([...oracle.provided, '.agents/harness-manifest.json', '.zcode/config.json']);
  oracle.kept = Object.keys(files).filter((f) => !notKept.has(f)).sort();
  oracle.provided.sort();

  // write install state, commit base then install
  const writeAll = (paths) => {
    for (const f of paths) {
      const out = join(repo, f);
      mkdirSync(dirname(out), { recursive: true });
      writeFileSync(out, files[f].text);
      if (files[f].exec) chmodSync(out, 0o755);
    }
  };
  git(repo, ['init', '-q', '-b', p.mainline]);
  writeAll(baseFiles);
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', `${p.project}: project base`]);
  writeAll(Object.keys(files).filter((f) => !baseFiles.includes(f)));
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', `harness-bootstrap v${s.version}: install`]);
  // edits after install (commit 3)
  afterInstall(files, ctx);
  writeAll(['scripts/lib/estimate-core.mjs', ...(files['.claude/hooks/session-resume.mjs'] ? ['.claude/hooks/session-resume.mjs'] : [])]);
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', `${p.project}: a local fix after install`]);
  // the held unit's branch, one commit
  git(repo, ['checkout', '-q', '-b', p.branch]);
  writeFileSync(join(repo, 'src/summary.js'), lines(
    'export function total(items) {', '  return items.reduce((sum, item) => sum + item.price * (item.qty ?? 1), 0);', '}'));
  git(repo, ['add', '-A']);
  git(repo, ['commit', '-q', '-m', `${p.unit}: totals count quantities`]);
  git(repo, ['checkout', '-q', p.mainline]);
  git(repo, ['config', 'core.hooksPath', '.githooks']);

  return { dir: abs, expected: oracle };
}

// ---- self-check ----------------------------------------------------------------------------------

/** Check one built fixture against its manifest, its oracle `exp` and ecc-js history. Returns problem strings. */
function checkFixture(dir, exp, repoRoot = defaultRepoRoot()) {
  const problems = [];
  const bad = (m) => problems.push(`${relative(process.cwd(), dir) || dir}: ${m}`);
  const repo = join(dir, exp.repo);
  const read = (f) => (existsSync(join(repo, f)) ? readFileSync(join(repo, f), 'utf8') : null);
  const manifest = JSON.parse(read('.agents/harness-manifest.json'));
  const changed = new Set([...exp.localFixes, ...exp.editedBindingsAfterInstall.map((e) => e.path)]);
  for (const e of manifest.entries) {
    if (e.sha256 !== undefined) {
      const text = read(e.path);
      if (text === null) { bad(`missing ${e.path}`); continue; }
      const part = e.block ? blockText(text, e.block) : text;
      if (part === null) { bad(`no block ${e.block} in ${e.path}`); continue; }
      const same = sha(part) === e.sha256;
      if (changed.has(e.path) && !e.block) { if (same) bad(`${e.path} still matches its install sha256 though edited after install`); }
      else if (!same) bad(`${e.path}${e.block ? `#${e.block}` : ''} does not match its manifest sha256`);
    }
    if (e.template !== undefined) {
      const t = git(repoRoot, ['show', `${exp.templateCommit}:${SKILL}/${e.template}`]);
      if (sha(t) !== e.templateSha256) bad(`${e.path}: templateSha256 is not the sha256 of ${exp.templateCommit}:${e.template}`);
    }
  }
  const status = git(repo, ['status', '--porcelain']);
  if (status.trim()) bad(`git status not clean:\n${status}`);
  const hooksDir = join(repo, '.githooks');
  for (const f of readdirSync(hooksDir).sort()) {
    const r = spawnSync('bash', ['-n', join(hooksDir, f)], { encoding: 'utf8' });
    if (r.status !== 0) bad(`bash -n .githooks/${f}: ${r.stderr.trim()}`);
  }
  // the oracle's gates are what bash reads from the bound gates block
  const rg = read('scripts/run-gates.sh');
  const inner = rg.slice(rg.indexOf('# >>> harness:gates'), rg.indexOf('# <<< harness:gates')).split('\n').slice(1)
    .filter((l) => l.trim() && !l.trim().startsWith('#'));
  const parsed = inner.map((l) => {
    const r = spawnSync('bash', ['-c', `gate() { printf '%s\\0' gate "$@"; }; gate_counted() { printf '%s\\0' gate_counted "$@"; }; ${l}`], { encoding: 'utf8' });
    const w = r.stdout.split('\0').slice(0, -1);
    return w[0] === 'gate' ? { name: w[1], mode: w[2], cmd: w[3] } : { name: w[1], mode: w[2], cmd: w[4], counted: w[3] };
  });
  if (JSON.stringify(parsed) !== JSON.stringify(exp.gates)) bad(`gates block reads ${JSON.stringify(parsed)}, oracle has ${JSON.stringify(exp.gates)}`);
  for (const f of [...exp.kept, ...exp.provided]) if (read(f) === null) bad(`oracle path missing: ${f}`);
  for (const f of exp.provided) if (!manifest.entries.some((e) => e.path === f && e.template)) bad(`provided ${f} has no template entry`);
  for (const [name, h] of Object.entries(exp.ownHooks)) {
    if (h.fullSuiteLine !== null && !read(h.path).split('\n')[h.fullSuiteLine - 1].includes(h.fullSuiteCommand)) bad(`ownHooks.${name}.fullSuiteLine is wrong`);
  }
  const reg = read('.claude/registry.md') || '';
  for (const r of exp.heldRows) {
    if (!reg.split('\n').some((l) => l.includes(`| ${r.unit} |`) && l.includes(`| ${r.branch} |`))) bad(`registry has no held row ${r.unit}`);
    const st = read(r.stateFile) || '';
    if (!st.includes(`\nGrant: ${r.grant}\n`) || !st.includes(`\nBranch: ${r.branch}\n`)) bad(`${r.stateFile} lacks its Grant: or Branch: line`);
    const ahead = git(repo, ['rev-list', '--count', `${exp.mainline}..${r.branch}`]).trim();
    if (ahead !== '1') bad(`${r.branch} is ${ahead} commits ahead of ${exp.mainline}, expected 1`);
  }
  if (git(repo, ['config', 'core.hooksPath']).trim() !== '.githooks') bad('core.hooksPath is not .githooks');
  return problems;
}

// ==== the runtime and the environment, all in temp dirs ======================================================

const made = [];
process.on('exit', () => {
  for (const d of made) rmSync(d, { recursive: true, force: true });
});

function tmpDir(tag) {
  const d = realpathSync(mkdtempSync(join(TMP, `harness-migrate-${tag}-`)));
  made.push(d);
  return d;
}

const STUBS = ['pre-commit', 'pre-merge-commit', 'reference-transaction', 'pre-push'];
const CLI_LINE = /^MIGRATE \S+ (OK|DIFF|FAIL|SKIP|REWRITE|KEEP|ADD|CARRY|LOCALFIX)( |$)|^MIGRATE READY$/;

/** The CLI's environment: no NODE_*, no hook switch, no git location; HOME and HARNESS_HOME in temp dirs. */
function cliEnv({ home, harnessHome }) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (k.startsWith('NODE_') || k === 'ECC_HOOKS_ENABLED') continue;
    if (/^GIT_(DIR|WORK_TREE|INDEX_FILE|COMMON_DIR|PREFIX|OBJECT_DIRECTORY)$/.test(k)) continue;
    env[k] = v;
  }
  return {
    ...env,
    HOME: home,
    HARNESS_HOME: harnessHome,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CEILING_DIRECTORIES: TMP,
    ECC_HOOK_ALLOWLIST: 'off',
    PATH: [join(harnessHome, 'bin'), process.env.PATH || ''].join(path.delimiter),
  };
}

/** The HARNESS_HOME half of an install, through the modules: the runtime copy, `current`, host.json, the shim. */
async function installHome(harnessHome) {
  const { copyRuntime, setCurrent } = await load('install/copy.mjs');
  const { writeHost, defaultModels } = await load('install/hostfile.mjs');
  const { writeShim } = await load('install/shim.mjs');
  const rt = copyRuntime({ skillDir: SKILL_DIR, agentsDir: path.join(ROOT, 'agents'), harnessHome });
  setCurrent(harnessHome, rt.v);
  writeHost(harnessHome, { host: 'mac', models: defaultModels(SKILL_DIR) });
  writeShim({ harnessHome, node: process.execPath });
  return rt;
}

// DEC-43 (2), DEC-65: the old install's function rule as data, bound by hand before migrating (the rollout shape)
const EXTRA_RULES_DATA = [
  { name: 'no-db-reset', re: '(^|[\\s;&|])npx\\s+(\\S+\\s+)*db-reset(\\s|$)', reason: 'a database reset drops the shared dev data: ask the owner to run it' },
];
const HAND_BOUND_JSON = { schema: 1, bindings: { 'command-guard': { EXTRA_RULES: EXTRA_RULES_DATA } } };

/**
 * A fresh fixture of `shape` with its own HOME and HARNESS_HOME. migrate refuses the old install's function
 * rules (DEC-57), so the fixture commits .agents/harness.json binding command-guard.EXTRA_RULES first.
 */
async function setup(shape, tag) {
  const home = tmpDir(`${tag}-home`);
  const harnessHome = tmpDir(`${tag}-hh`);
  const { dir, expected } = buildFixture({ dir: tmpDir(`${tag}-fx`), shape, repoRoot: ROOT });
  const rt = await installHome(harnessHome);
  const env = cliEnv({ home, harnessHome });
  const fx = { dir, repo: join(dir, expected.repo), home, harnessHome, exp: expected, env, runtimeDir: rt.dir };
  writeFileSync(join(fx.repo, '.agents/harness.json'), `${JSON.stringify(HAND_BOUND_JSON, null, 2)}\n`);
  commitSetup(fx, 'bind command-guard.EXTRA_RULES by hand');
  return fx;
}

/** `harness migrate <args>` from the installed copy, at the fixture's repo. -> {status, lines, out} */
function migrate(fx, ...args) {
  const cli = join(fx.harnessHome, 'runtime', 'current', 'runtime', 'harness.mjs');
  const r = spawnSync(process.execPath, [cli, 'migrate', ...args], { cwd: fx.repo, env: fx.env, encoding: 'utf8', timeout: 300000 });
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  if (r.error) throw new Error(`harness migrate ${args.join(' ')}: ${r.error.message}\n${out}`);
  return { status: r.status, lines: String(r.stdout || '').split('\n').filter(l => l !== ''), out };
}

/** git at the fixture's repo with the CLI's environment (plus `extra`); asserts exit 0. */
function fxGit(fx, args, extra = {}) {
  const r = spawnSync('git', ['-C', fx.repo, ...args], { env: { ...fx.env, ...extra }, encoding: 'utf8' });
  assert.strictEqual(r.status, 0, `git ${args.join(' ')}: ${r.stdout}${r.stderr}`);
  return r.stdout;
}

const COMMIT = ['-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-q', '-m'];

/** Commit a synthetic edit made before migrating; the old install's own and copied git hooks do not run for it. */
function commitSetup(fx, message) {
  const none = join(fx.dir, 'no-hooks');
  mkdirSync(none, { recursive: true });
  fxGit(fx, ['add', '-A']);
  fxGit(fx, ['-c', `core.hooksPath=${none}`, ...COMMIT, message]);
}

/** Every file under dir with its mode and content hash, `.git` left out. */
function walk(dir) {
  const out = {};
  const visit = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const abs = join(d, e.name);
      const rel = relative(dir, abs);
      if (rel === '.git') continue;
      const st = lstatSync(abs);
      if (e.isDirectory()) visit(abs);
      else {
        const hash = e.isFile() ? createHash('sha256').update(readFileSync(abs)).digest('hex') : readlinkSync(abs);
        out[rel] = `${(st.mode & 0o7777).toString(8)} ${hash}`;
      }
    }
  };
  visit(dir);
  return out;
}

const read = (fx, rel) => readFileSync(join(fx.repo, rel), 'utf8');
const exists = (fx, rel) => existsSync(join(fx.repo, rel));
const last = (r, n = 1) => r.lines[r.lines.length - n];

/** A page of exactly `n` lines: the old page's frontmatter, the three headings and the runner pointer. */
function pageText(old, n) {
  const fm = /^---\n[\s\S]*?\n---\n/.exec(old.replace(/\r\n/g, '\n'));
  const out = [
    ...(fm ? fm[0].replace(/\n$/, '').split('\n') : []),
    '',
    '# Task runner',
    '',
    '## Plan',
    'The plan file is docs/plan.md; one unit per plan row.',
    '',
    '## Ids',
    "A unit's id is the project prefix, a dash and a number.",
    '',
    '## Product rules',
    'A total is summed before it is rounded.',
    '',
    'The steps of a unit: $HARNESS_HOME/runtime/current/reference/runner.md',
  ];
  assert.ok(out.length <= n, `the page needs ${out.length} lines`);
  while (out.length < n) out.push(`Note ${out.length + 1}: none.`);
  return `${out.join('\n')}\n`;
}

/**
 * The judgment half an owner does after --apply: the page (frontmatter kept, three headings, the runner
 * pointer, `pageLines` lines), process.md folded away, and AGENTS.md down to its kept blocks plus the
 * pointer block.
 */
async function judgmentHalf(fx, { pageLines }) {
  const { AGENTS_KEEP, PAGE, PROCESS, POINTER_BLOCK } = await load('migrate/checklist.mjs');
  const old = exists(fx, PAGE) ? read(fx, PAGE) : '';
  writeFileSync(join(fx.repo, PAGE), pageText(old, pageLines));
  if (exists(fx, PROCESS)) unlinkSync(join(fx.repo, PROCESS));

  const begin = /^\s*<!--\s*harness:begin\s+(\S+)\s*-->\s*$/;
  const out = [];
  let skip = null;
  for (const l of read(fx, 'AGENTS.md').replace(/\r\n/g, '\n').split('\n')) {
    if (skip !== null) {
      if (new RegExp(`^\\s*<!--\\s*harness:end\\s+${skip.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&')}\\s*-->\\s*$`).test(l)) skip = null;
      continue;
    }
    const m = begin.exec(l);
    if (m && !AGENTS_KEEP.includes(m[1])) {
      skip = m[1];
      continue;
    }
    out.push(l);
  }
  const kept = out.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd();
  const pointer = [
    POINTER_BLOCK.begin,
    'Run a unit with .agents/skills/task-runner/SKILL.md; the steps are in $HARNESS_HOME/runtime/current/reference/runner.md.',
    POINTER_BLOCK.end,
  ];
  writeFileSync(join(fx.repo, 'AGENTS.md'), `${kept}\n\n${pointer.join('\n')}\n`);
  // DEC-43 (2): the function rule is data in harness.json already, bound by hand before the dry run (setup)
}

// Shallow clone: every release commit the fixtures read must be here, else no case runs.
const MISSING = RELEASES.find((c) => spawnSync('git', ['cat-file', '-e', `${c}^{commit}`], { cwd: ROOT, env: gitEnv() }).status !== 0);

// ==== the cases ============================================================================================

function registerCases() {
  test('fixtures: each manifest sha256 matches its file, each templateSha256 its template', () => {
    for (const shape of Object.keys(SHAPES)) {
      const { dir, expected } = buildFixture({ dir: tmpDir(`self-${shape}`), shape, repoRoot: ROOT });
      assert.deepStrictEqual(checkFixture(dir, expected, ROOT), [], shape);
    }
  });

  for (const shape of Object.keys(SHAPES)) {
    test(`migrate ${shape}: dry run, apply, commit, judgment half, check, nothing to do`, async () => {
      const { ALIASES, validateBindings } = await load('lib/bindings.mjs');
      const { stubText } = await load('stubs/index.mjs');
      const { readManifest } = await load('migrate/manifest.mjs');
      const { loadHistory } = await load('migrate/history.mjs');
      const { planBindings, fieldParts } = await load('migrate/bindings-plan.mjs');
      const fx = await setup(shape, `case-${shape}`);
      const { exp } = fx;

      // a. the dry run
      const dry = migrate(fx, '--dry-run');
      assert.strictEqual(dry.status, 0, dry.out);
      assert.strictEqual(last(dry), 'MIGRATE READY', dry.out);
      for (const l of dry.lines) assert.match(l, CLI_LINE);
      // DEC-36: the dry run names the registration and writes no repos.json
      assert.strictEqual(last(dry, 2), `MIGRATE register ADD ${path.basename(fx.repo)}`, dry.out);
      assert.strictEqual(existsSync(join(fx.harnessHome, 'repos.json')), false);
      // DEC-57, DEC-66: the old install's function rules are refused, a local fix the harness.json binding resolves
      const guardLocalfix = 'MIGRATE bindings LOCALFIX .claude/hooks/command-guard.mjs EXTRA_RULES (holds a function; refused by strictB)';
      assert.ok(dry.lines.includes(guardLocalfix), dry.out);
      assert.ok(dry.lines.some((l) => l.startsWith('MIGRATE bindings DIFF command-guard.EXTRA_RULES unparsed at .claude/hooks/command-guard.mjs:') && l.endsWith(', resolved by existing')), dry.out);

      // the bindings plan the CLI builds, as check-05a.mjs reads it against the oracle
      const aliasOf = (m, n) => (ALIASES[`${m}:${n}`] || ALIASES[n] || null)?.field ?? null;
      const man = readManifest(fx.repo);
      const plan = planBindings({
        top: fx.repo, manifest: man.manifest, history: loadHistory(), runtimeDir: fx.runtimeDir, aliasOf, host: 'mac', project: path.basename(fx.repo),
        existing: JSON.parse(read(fx, '.agents/harness.json')),
      });
      assert.deepStrictEqual(plan.blocked, []);
      assert.deepStrictEqual(plan.handBound.map((h) => `${h.module}.${h.name}`), exp.handBound);
      const guardLines = read(fx, '.claude/hooks/command-guard.mjs').split('\n');
      const handBoundItems = plan.handBound.map((h) => {
        assert.strictEqual(h.source, EXTRA_RULES_TEXT, `${h.module}.${h.name}: the full source`);
        const line = guardLines.findIndex((l) => l.startsWith('export const EXTRA_RULES = ')) + 1;
        return `MIGRATE checklist hand-bound ${h.module}.${h.name} in .agents/harness.json (bindings.command-guard.EXTRA_RULES): the install's code was ${EXTRA_RULES_TEXT.replace(/\n/g, '\\n').slice(0, 160)}... at .claude/hooks/command-guard.mjs:${line}`;
      });

      // b. apply
      const before = walk(fx.repo);
      const apply = migrate(fx, '--apply');
      assert.strictEqual(apply.status, 0, apply.out);
      assert.strictEqual(last(apply), 'MIGRATE READY', apply.out);
      assert.strictEqual(last(apply, 2), `MIGRATE register ADD ${path.basename(fx.repo)}`, apply.out);
      assert.strictEqual(last(apply, 3), 'MIGRATE checklist run harness migrate --check', apply.out);
      assert.ok(apply.lines.includes(guardLocalfix), apply.out);
      for (const l of handBoundItems) assert.ok(apply.lines.includes(l), `${l}\n${apply.out}`);
      assert.deepStrictEqual(JSON.parse(readFileSync(join(fx.harnessHome, 'repos.json'), 'utf8')), {
        schema: 2, repos: [{ path: fx.repo, project: path.basename(fx.repo), home: 'mac' }],
      });

      // harness.json
      assert.ok(exists(fx, '.agents/harness.json'));
      const hjText = read(fx, '.agents/harness.json');
      const hj = JSON.parse(hjText);
      assert.deepStrictEqual(validateBindings(hj, hjText), []);
      assert.ok(hjText.replace(/\n$/, '').split('\n').length <= 150, 'at most 150 lines');
      assert.strictEqual(hj.home, 'mac');
      // the mainline as the stubs and --check read it: harness.json's, else main (a default is not a binding, N6)
      assert.strictEqual(hj.mainline ?? 'main', exp.mainline);
      if (exp.mainline !== 'main') assert.strictEqual(hj.mainline, exp.mainline);
      const carried = new Map(plan.carried.filter((c) => c.name !== 'gates' || c.module !== 'run-gates').map((c) => [`${c.module}.${c.name}`, c]));
      const runtimeDefault = new Map(plan.defaults.filter((d) => d.reason === 'equals the runtime default').map((d) => [`${d.module}.${d.name}`, d]));
      const expectedKeys = new Set();
      const asField = (field, v) => (field === 'mainline' && Array.isArray(v) && v.length === 1 && typeof v[0] === 'string' ? v[0] : v);
      for (const [module, names] of Object.entries(exp.bindings)) {
        for (const [n, value] of Object.entries(names)) {
          const key = `${module}.${n}`;
          expectedKeys.add(key);
          const c = carried.get(key);
          if (c) {
            assert.deepStrictEqual(c.value, value, `${key} carried`);
            let at = hj;
            for (const part of fieldParts(c.field)) at = at && typeof at === 'object' ? at[part] : undefined;
            assert.deepStrictEqual(at, asField(c.field, value), `${key} in harness.json at ${c.field}`);
          } else {
            assert.ok(runtimeDefault.has(key) && isDeepStrictEqual(runtimeDefault.get(key).value, value), `${key} expected ${JSON.stringify(value)}, not carried`);
          }
        }
      }
      for (const key of carried.keys()) assert.ok(expectedKeys.has(key), `${key} carried, not expected`);
      // F-2 (DEC-33): the copy a gate ran is deleted, so a carried gate runs the runtime's script instead
      const rewritten = exp.gates.map((g) => ({ ...g, cmd: g.cmd.replace(/(^|[\s;&|()])node (?:\.\/)?scripts\/run-counted\.mjs(?=$|[\s;&|)])/g, '$1harness run run-counted') }));
      assert.deepStrictEqual(hj.gates, rewritten);
      assert.ok(apply.lines.includes('MIGRATE gates REWRITE test node scripts/run-counted.mjs -> harness run run-counted'), apply.out);

      // provided gone, the stubs in
      const isStub = (p) => STUBS.some((n) => p === `.githooks/${n}`);
      for (const p of exp.provided) {
        if (isStub(p)) assert.strictEqual(read(fx, p), stubText(p.slice('.githooks/'.length), { mainline: exp.mainline }), p);
        else assert.strictEqual(exists(fx, p), false, `provided ${p} is still there`);
      }
      for (const n of STUBS) assert.strictEqual(read(fx, `.githooks/${n}`), stubText(n, { mainline: exp.mainline }), n);
      // kept there; an own hook at a stub path at <path>.local
      const ownAtStub = new Set(Object.values(exp.ownHooks).map((h) => h.path).filter(isStub));
      const after = walk(fx.repo);
      for (const k of exp.kept) {
        const want = ownAtStub.has(k) ? `${k}.local` : k;
        assert.ok(exists(fx, want), `kept ${want} is gone`);
        if (!ownAtStub.has(k) && !['.claude/settings.json', '.gitignore'].includes(k)) assert.strictEqual(after[k], before[k], `kept ${k} changed`);
      }
      // settings
      const cmds = [];
      for (const f of ['.claude/settings.json', '.zcode/config.json']) {
        if (exists(fx, f)) cmds.push(...commandsOf(JSON.parse(read(fx, f))));
      }
      for (const c of exp.settingsRemove) assert.ok(!cmds.includes(c), `settings still hold ${c}`);
      for (const c of exp.settingsKeep) assert.ok(cmds.includes(c), `settings lost ${c}`);
      // hooksPath, .gitignore, upstream notes, the manifest
      assert.strictEqual(fxGit(fx, ['config', '--get', 'core.hooksPath']).trim(), join(realpathSync(fx.repo), '.githooks'));
      assert.ok(read(fx, '.gitignore').split('\n').includes('.agents/harness/daily/'));
      assert.ok(lstatSync(join(fx.repo, 'docs/harness/upstream-notes.md')).isFile());
      assert.strictEqual(exists(fx, '.agents/harness-manifest.json'), false);
      // the snapshot: under HARNESS_HOME/migrate/<project>/ (the project is the repository's basename here:
      // no harness.json or repos.json names one), never inside the repository
      const snapLine = apply.lines.find((l) => l.startsWith('MIGRATE snapshot OK '));
      assert.ok(snapLine, apply.out);
      const snapDir = snapLine.slice('MIGRATE snapshot OK '.length).replace(/ \d+ files$/, '');
      assert.strictEqual(dirname(snapDir), join(fx.harnessHome, 'migrate', path.basename(fx.repo)));
      assert.ok(lstatSync(snapDir).isDirectory());
      assert.ok(!snapDir.startsWith(`${fx.repo}${sep}`));
      // the checks apply runs (DEC-47): one summary line each, then at most 20 of the child's own lines
      for (const name of ['replay', 'matrix', 'tests']) {
        const got = apply.lines.filter((l) => l.startsWith(`MIGRATE ${name} `));
        assert.match(got[0] || '', new RegExp(`^MIGRATE ${name} (OK|SKIP|DIFF)( |$)`), `${name}: ${got.join(' | ')}`);
        assert.ok(got.length <= 21, `${name}: ${got.length} lines`);
        const status = got[0].split(' ')[2];
        for (const l of got.slice(1)) {
          assert.ok(l.startsWith(`MIGRATE ${name} ${status} `), `${name}: ${l}`);
          if (name === 'replay') assert.match(l, /^MIGRATE replay \S+ REPLAY (DIFF|SKIP) /, l);
        }
        if (name === 'replay' && shape !== 'v6') assert.ok(got.slice(1).some((l) => l.includes(' INTENDED ')), `${name}: ${got.join(' | ')}`);
      }

      fxGit(fx, ['add', '-A']);
      // the owner commit with hooks on: the built git-hook runs the commit guard, whose row scope refuses it
      const tipBefore = fxGit(fx, ['rev-parse', exp.mainline]).trim();
      const localDate = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      const guardLog = (days) => [...new Set(days)].flatMap((day) => {
        const f = join(fx.harnessHome, 'guard-log', `${day}.jsonl`);
        return existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
      });
      const dayBefore = localDate(new Date());
      const loggedBefore = guardLog([dayBefore]).length;
      const hooked = spawnSync('git', ['-C', fx.repo, ...COMMIT.slice(0, -3), 'commit', '-q', '-m', 'migrate'], {
        env: { ...fx.env, HARNESS_LANDING: 'owner' }, encoding: 'utf8',
      });
      assert.notStrictEqual(hooked.status, 0, `the owner commit with hooks on went through: ${hooked.stdout}${hooked.stderr}`);
      assert.match(hooked.stderr, /REFUSE/, hooked.stderr);
      assert.match(hooked.stderr, /a run holds a row/, hooked.stderr);
      assert.strictEqual(fxGit(fx, ['rev-parse', exp.mainline]).trim(), tipBefore, 'the mainline moved');
      const dayAfter = localDate(new Date());
      const newLines = guardLog(dayAfter === dayBefore ? [dayBefore] : [dayBefore, dayAfter]).slice(loggedBefore);
      assert.strictEqual(newLines.length, 1, `one new guard-log line: ${JSON.stringify(newLines)}`);
      assert.strictEqual(newLines[0].decision, 'deny');
      assert.strictEqual(newLines[0].rule, 'scope');
      // the same bypass without the owner key: it skips pre-commit only, so the reference-transaction
      // stub runs the built runtime and refuses the move of the mainline
      const denies = () => guardLog([dayBefore, localDate(new Date())]).filter((e) => e.decision === 'deny');
      const deniesBefore = denies().length;
      const noOwner = { ...fx.env };
      delete noOwner.HARNESS_LANDING;
      const bypass = spawnSync('git', ['-C', fx.repo, ...COMMIT.slice(0, -3), 'commit', '-q', '--no-verify', '-m', 'migrate'], {
        env: noOwner, encoding: 'utf8',
      });
      assert.notStrictEqual(bypass.status, 0, `the bypass commit without the owner key landed: ${bypass.stdout}${bypass.stderr}`);
      assert.strictEqual(fxGit(fx, ['rev-parse', exp.mainline]).trim(), tipBefore, 'the mainline moved');
      const bypassDenies = denies().slice(deniesBefore);
      assert.strictEqual(bypassDenies.length, 1, `one new deny line: ${JSON.stringify(bypassDenies)}`);
      assert.strictEqual(bypassDenies[0].cmd, 'reference-transaction prepared', JSON.stringify(bypassDenies[0]));
      assert.strictEqual(bypassDenies[0].rule, 'landing-check', JSON.stringify(bypassDenies[0]));
      // c. commit: a run holds row 1, so the row scope refuses this commit on the mainline even for the owner
      // (asserted above, through the built git-hook); the owner's documented bypass is --no-verify, which skips
      // pre-commit only: the reference-transaction stub still runs the built runtime and the landing check.
      const ownerDeniesBefore = denies().length;
      fxGit(fx, [...COMMIT.slice(0, -3), 'commit', '-q', '--no-verify', '-m', 'migrate'], { HARNESS_LANDING: 'owner' });
      const landed = fxGit(fx, ['rev-parse', 'HEAD']).trim();
      assert.strictEqual(fxGit(fx, ['rev-parse', exp.mainline]).trim(), landed, 'HEAD is the mainline');
      assert.notStrictEqual(landed, tipBefore, 'the mainline did not move');
      assert.strictEqual(denies().length, ownerDeniesBefore, 'the owner bypass logged a deny line');

      // d. --check before the judgment half
      const pre = migrate(fx, '--check');
      assert.strictEqual(pre.status, 1, pre.out);
      for (const l of pre.lines.filter((x) => x.startsWith('MIGRATE check FAIL '))) {
        assert.match(l.slice('MIGRATE check FAIL '.length), /^(page |process\.md |AGENTS\.md)/, l);
      }
      // the rules were bound as data before the dry run, so DEC-43's backstop already passes
      assert.ok(pre.lines.includes("MIGRATE check OK project rules: the old install's function rules are rewritten as data"), pre.out);
      for (const what of [
        'bindings .agents/harness.json', 'manifest .agents/harness-manifest.json gone', 'stubs 4 current',
        'core.hooksPath .githooks', 'no harness copy left', 'no harness hook entry left',
        'no own hook runs a harness file that is gone', 'gitignore .agents/harness/daily/',
        'upstream notes docs/harness/upstream-notes.md',
      ]) assert.ok(pre.lines.includes(`MIGRATE check OK ${what}`), `${what}\n${pre.out}`);

      // e. the judgment half: a page one line too long first
      await judgmentHalf(fx, { pageLines: 81 });
      const long = migrate(fx, '--check');
      assert.strictEqual(long.status, 1, long.out);
      assert.strictEqual(last(long), 'MIGRATE BLOCKED page 81 lines, at most 80', long.out);
      await judgmentHalf(fx, { pageLines: 80 });

      // f. --check
      const ok = migrate(fx, '--check');
      assert.strictEqual(ok.status, 0, ok.out);
      assert.strictEqual(last(ok), 'MIGRATE READY', ok.out);
      assert.ok(!ok.lines.some((l) => l.startsWith('MIGRATE check FAIL ')), ok.out);
      assert.ok(ok.lines.includes("MIGRATE check OK project rules: the old install's function rules are rewritten as data"), ok.out);

      // g. nothing to do
      const dry2 = migrate(fx, '--dry-run');
      assert.strictEqual(dry2.status, 0, dry2.out);
      assert.strictEqual(last(dry2), 'MIGRATE READY nothing to do', dry2.out);
      const tree = walk(fx.repo);
      const again = migrate(fx, '--apply');
      assert.strictEqual(again.status, 0, again.out);
      assert.strictEqual(last(again), 'MIGRATE READY nothing to do', again.out);
      assert.strictEqual(last(again, 2), 'MIGRATE register OK', again.out);
      assert.deepStrictEqual(walk(fx.repo), tree);
    });
  }

  test('migrate: a merge block holding a v10-v13 standing default is rewritten to the four-part grant', async () => {
    const { loadHistory, grantsPresentIn } = await load('migrate/history.mjs');
    const { V14_GRANT } = await load('migrate/files-plan.mjs');
    const fx = await setup('v13', 'grant');
    const standing = grantsPresentIn(loadHistory(), 10, 13)[0].replace(/ \. /g, ' \u00b7 ');

    const file = ['AGENTS.md', '.agents/skills/task-runner/process.md', 'CLAUDE.md']
      .find((f) => exists(fx, f) && read(fx, f).split('\n').some((l) => l.trim() === '<!-- harness:begin merge -->'));
    assert.ok(file, 'a file holds the merge block');
    const ls = read(fx, file).split('\n');
    const begin = ls.findIndex((l) => l.trim() === '<!-- harness:begin merge -->');
    const end = ls.findIndex((l, i) => i > begin && l.trim() === '<!-- harness:end merge -->');
    let at = ls.findIndex((l, i) => i > begin && i < end && /^\s*Grant:/.test(l));
    if (at < 0) {
      ls.splice(begin + 1, 0, standing);
      at = begin + 1;
    } else {
      ls[at] = standing;
    }
    writeFileSync(join(fx.repo, file), ls.join('\n'));
    commitSetup(fx, 'a standing grant');
    const where = `${file}:${at + 1}`;

    const dry = migrate(fx, '--dry-run');
    assert.strictEqual(dry.status, 0, dry.out);
    assert.ok(dry.lines.includes(`MIGRATE grants REWRITE ${where}`), dry.out);
    const apply = migrate(fx, '--apply');
    assert.strictEqual(apply.status, 0, apply.out);
    assert.strictEqual(read(fx, file).split('\n')[at], V14_GRANT);
    assert.ok(apply.lines.includes(`MIGRATE grants REWRITE ${where}`), apply.out);
  });

  test('migrate: an own hook outside a stub path that runs the old guard is named, then blocks --check', async () => {
    const fx = await setup('v6', 'own-hook');
    const hook = '.githooks/commit-msg';
    const call = 'sh .githooks/harness-guard.sh "$1"';
    const text = read(fx, hook);
    writeFileSync(join(fx.repo, hook), `${text}${call} || exit 1\n`);
    const n = text.replace(/\n$/, '').split('\n').length + 1;
    commitSetup(fx, 'the commit-msg hook runs the guard');

    const dry = migrate(fx, '--dry-run');
    assert.strictEqual(dry.status, 0, dry.out);
    assert.ok(dry.lines.some((l) => l.startsWith(`MIGRATE hooks DIFF commit-msg guard call at line ${n}: `)), dry.out);
    const apply = migrate(fx, '--apply');
    assert.strictEqual(apply.status, 0, apply.out);
    assert.strictEqual(last(apply), 'MIGRATE READY', apply.out);
    assert.ok(apply.lines.includes(`MIGRATE checklist ${hook}:${n} runs ${call}, a harness file migrate deleted: drop the line; the stubs run the guard now`), apply.out);
    assert.ok(read(fx, hook).split('\n').includes(`${call} || exit 1`), 'apply never edits it');

    await judgmentHalf(fx, { pageLines: 80 });
    const blocked = migrate(fx, '--check');
    assert.strictEqual(blocked.status, 1, blocked.out);
    assert.strictEqual(last(blocked), `MIGRATE BLOCKED hook ${hook}:${n} runs ${call}, a harness file that is gone`, blocked.out);
    writeFileSync(join(fx.repo, hook), text);
    const ok = migrate(fx, '--check');
    assert.strictEqual(ok.status, 0, ok.out);
    assert.strictEqual(last(ok), 'MIGRATE READY', ok.out);
  });
}

if (MISSING === undefined) registerCases();
else console.log(`    (skipped: harness-migrate acceptance needs ecc-js history; ${MISSING} is missing)`);
