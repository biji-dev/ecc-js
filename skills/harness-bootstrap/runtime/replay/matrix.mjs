// harness replay: the review-gate golden matrix over a core module (harness v14, slice S3, C6, SK9). [M] mechanism (ships as-is).
/**
 *   goldenMatrix(core) -> { outcomes, decide, landing, missing: { decide: [name], landing: [name] } }
 *   missingExports(core) -> { decide: [name], landing: [name] }
 *   boundLists(core) -> { <NAME>: [entry], TRIGGERS?: { <reviewer>: [entry] } }  (NAME of BOUND_NAMES)
 *
 * Each half of the matrix names the exports it needs (HALF_NEEDS, in this order): decide needs `decide`
 * a function and `TIERS`, `WRITERS` and `STAKES` arrays (the inputs iterate them); landing needs
 * `landing` and `isLandingCritical` functions. A half whose need is missing (an older core: v6 exports
 * no STAKES, landing or isLandingCritical) is not computed: it is `{}` and `missing` names what it
 * lacks; a half with all its needs present is computed whole and its `missing` list is empty. A missing
 * export is not a failure; a present export that throws still is: a throwing decide() is the cell
 * outcome `throws | <message>`, and a throwing landing() or isLandingCritical() throws out of
 * goldenMatrix (the cells child then exits non-zero). `missing` is not part of the golden file.
 *
 * boundLists is the core's own bound values, read before goldenMatrix injects: each of ARRAY_NAMES the
 * core exports as an array, and each TRIGGERS key, as a list of `/source/flags` strings (a string entry
 * as `/<string>/`); and each of SCALAR_NAMES (FIX_LINES, NOTES) the core exports (not undefined) as a
 * one-entry list [scalarText(value)]: a RegExp's `/source/flags`, else its JSON text when that is a
 * string (40 is `40`, a path `"docs/harness/upstream-notes.md"`), else String(value). BOUND_NAMES is
 * ARRAY_NAMES then SCALAR_NAMES. The replay compares the two sides' lists as sets (replay.mjs,
 * `bindings`), so a scalar the install binds is compared too, though no cell can show it (below).
 *
 * The generator of templates/scripts/lib/review-gate-core.test.mjs, over the exports of a given core
 * module instead of the one beside the test: the same archetypes, cell keys, outcome texts and ids
 * (an id is the text's sha256, 8 hex). A fork test pins goldenMatrix(<template core>) to
 * review-gate.golden.json cell for cell, so the two generators cannot drift.
 *
 * The cells iterate the core's own TIERS, WRITERS and STAKES, so a cell one core lacks (a tier it does
 * not know) is absent from its matrix. Like the test, every cell runs under INJECTED (the test's copy of
 * the template's array bindings, CRITICAL set to src/core/), spliced into the core's live arrays and
 * restored after; an array the core does not export is left out. FIX_LINES and NOTES are the core's own
 * (bound) values: the line counts are FIX_LINES-relative and the reasons name them, as in the test, so
 * a scalar's value never shows in a cell; boundLists carries them to the `bindings` comparison instead.
 * One core per process: a core reads its bindings at import (runtime/replay/cells-child.mjs).
 */
import { createHash } from 'node:crypto';

export const GOLDEN_ABOUT =
  'review-gate golden matrix: decide() over tier x kind x writer x stakes x file archetype (fix: x max-fixed, rounds 1-5 left to right, one id when all agree) and landing() over archetype x ledger state x host. Each cell names an outcome: decision | reviewers | reason. Regenerate: REVIEW_GATE_GOLDEN=write node --test scripts/lib/review-gate-core.test.mjs';

// The bindings every cell runs under: the core test's INJECTED, the template's values.
const INJECTED = {
  CRITICAL: [],
  NON_PRODUCTION: [/\.md$/, /^docs\//, /(^|\/)(__tests__|tests?|e2e|fixtures)\//, /\.(test|spec)\.[cm]?[jt]sx?$/],
  TESTS: [/(^|\/)(__tests__|tests?|e2e)\//, /\.(test|spec)\.[cm]?[jt]sx?$/],
  INSTRUCTIONS: [/(^|\/)(AGENTS|CLAUDE)\.md$/, /^\.(claude|agents|codex|zcode)\//],
  HARNESS: [/(^|\/)(AGENTS|CLAUDE)\.md$/, /^\.(claude|agents|codex|zcode)\//, /^\.githooks\//, /^scripts\//],
  GUARDS: [
    /^(AGENTS|CLAUDE)\.md$/,
    /^\.githooks\//,
    /^\.claude\/(settings(\.local)?\.json|hooks\/|agents\/)/,
    /^\.codex\/(hooks\.json|config\.toml|agents\/)/,
    /^\.agents\/(harness\.json|harness-manifest\.json|harness-models\.json|skills\/task-runner\/)/,
    /^\.claude\/skills\/task-runner(\/|$)/,
    /^scripts\/(run-gates\.sh|run-counted\.mjs|review-gate\.mjs|check-agent-docs\.mjs|codex-run\.mjs|claude-run\.mjs)$/,
    /^scripts\/lib\/(run-counted-core|review-gate-core|snapshot-tree|run-sources|unit-cost-core|unit-step-core|harness-host-core|codex-run-core|claude-run-core|bindings)\.mjs$/,
  ],
  TRIVIAL: [
    /(^|\/)(package\.json|package-lock\.json|npm-shrinkwrap\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|Cargo\.(toml|lock)|go\.(mod|sum)|pyproject\.toml|poetry\.lock|uv\.lock|requirements[^/]*\.txt|Gemfile(\.lock)?|composer\.(json|lock))$/,
  ],
  TRIGGERS: {
    'security-reviewer': [/auth|session|token|crypto|permission|rbac|tenant|webhook|public/i],
    'silent-failure-hunter': [/payment|billing|money|settle|ledger|invoice|refund|webhook|queue|job|notif/i],
    'database-reviewer': [/(^|\/)migrations?\//i, /(^|\/)drizzle\//i, /\.sql$/i, /(^|\/)schema\.(ts|js|prisma|sql)$/i],
  },
};
export const ARRAY_NAMES = ['CRITICAL', 'NON_PRODUCTION', 'TESTS', 'INSTRUCTIONS', 'HARNESS', 'GUARDS', 'TRIVIAL'];
export const SCALAR_NAMES = ['FIX_LINES', 'NOTES'];
export const BOUND_NAMES = [...ARRAY_NAMES, ...SCALAR_NAMES];

const entryText = (e) => (e instanceof RegExp ? `/${e.source}/${e.flags}` : `/${String(e)}/`);

/** A scalar binding's text (see the header). */
function scalarText(value) {
  if (value instanceof RegExp) return entryText(value);
  let json;
  try {
    json = JSON.stringify(value);
  } catch {
    json = undefined; // a BigInt, a cycle: String() below
  }
  return typeof json === 'string' ? json : String(value);
}

export function boundLists(core) {
  const out = {};
  for (const name of ARRAY_NAMES) if (Array.isArray(core[name])) out[name] = core[name].map(entryText);
  for (const name of SCALAR_NAMES) if (core[name] !== undefined) out[name] = [scalarText(core[name])];
  const triggers = core.TRIGGERS;
  if (triggers && typeof triggers === 'object' && !Array.isArray(triggers)) {
    out.TRIGGERS = Object.fromEntries(Object.entries(triggers).map(([k, v]) => [k, (Array.isArray(v) ? v : [v]).map(entryText)]));
  }
  return out;
}

const COLD = 'src/ui/panel.tsx';
const HOT = 'src/core/engine.ts';
const TEST_FILE = 'src/core/engine.test.ts';
const ns = (p, added, deleted, binary = false) => ({ path: p, lines: added + deleted, added, deleted, binary });
const edge = (from, to, row) => ({ from, to, row });

export const GOLDEN_ROUNDS = [1, 2, 3, 4, 5];
const GOLDEN_FIXED = ['P1', 'P2', 'P3']; // P0 counts as P1: the core test checks that apart
// the file archetypes: cold and critical production, tests under a critical path, docs, an
// instruction file, a guard and a harness script; FIX_LINES lines unless named large
const goldenFiles = (fixLines) => ({
  cold: () => [ns(COLD, fixLines, 0)],
  critical: () => [ns(HOT, fixLines, 0)],
  'critical-large': () => [ns(HOT, fixLines + 1, 0)],
  'critical-money': () => [ns('src/core/payment.ts', fixLines, 0)],
  'tests-added-critical': () => [ns(TEST_FILE, 30, 0)],
  'tests-edited-critical': () => [ns(TEST_FILE, 20, 4)],
  docs: () => [ns('docs/a.md', 5, 1)],
  instruction: () => [ns('.claude/rules/x.md', 6, 2)],
  guard: () => [ns('.githooks/pre-commit', 4, 1)],
  harness: () => [ns('scripts/retro.mjs', 9, 3)],
  'cold-and-critical': () => [ns(COLD, 3, 0), ns(HOT, 3, 0)],
});
const G_BASE = 'b'.repeat(40);
const G_RESULT = 'c'.repeat(40);
const G_TREES = ['0', '1', '2', '3'].map((c) => c.repeat(40));
// the landing archetypes: what the merge changed, the guard and block facts beside it
export const GOLDEN_LANDS = {
  cold: { changed: [COLD] },
  critical: { changed: [HOT] },
  'tests-critical': { changed: [TEST_FILE] },
  docs: { changed: ['docs/a.md'] },
  instruction: { changed: ['.claude/rules/x.md'] },
  guard: { changed: ['.githooks/pre-commit'] },
  'guard-and-critical': { changed: [HOT, 'scripts/review-gate.mjs'] },
  harness: { changed: ['scripts/retro.mjs'] },
  'agents-prose': { changed: ['AGENTS.md', HOT], blockChanged: { 'AGENTS.md': false } },
  bindings: { changed: ['.agents/harness.json'] },
};
// what the ledgers hold for each critical path: the base blob is A, the result blob B
const goldenRow = (k, from, to, at) => ({ kind: k, outcome: 'ok', at, ledger: '/r/.codex-runs/ledger.jsonl', family: 'codex', baseTree: G_TREES[from], tree: G_TREES[to] });
const GOLDEN_STATES = {
  unreviewed: () => ({ rows: [], facts: () => ({ starts: ['A'], result: 'B', edges: [] }) }),
  'empty-review': () => {
    const row = goldenRow('review', 1, 1, '2026-11-09T10:00:00.000Z');
    return { rows: [row], facts: () => ({ starts: ['A'], result: 'B', edges: [edge('B', 'B', row)] }) };
  },
  reviewed: () => {
    const row = goldenRow('review', 0, 1, '2026-11-09T10:00:00.000Z');
    return { rows: [row], facts: () => ({ starts: ['A'], result: 'B', edges: [edge('A', 'B', row)] }) };
  },
  partial: () => {
    const row = goldenRow('review', 0, 1, '2026-11-09T10:00:00.000Z');
    return { rows: [row], facts: () => ({ starts: ['A'], result: 'B', edges: [edge('A', 'X', row)] }) };
  },
  'chain-gap': () => {
    const unit = goldenRow('review', 0, 1, '2026-11-09T09:00:00.000Z');
    const fix = goldenRow('adversarial', 2, 3, '2026-11-09T10:00:00.000Z');
    return { rows: [unit, fix], facts: () => ({ starts: ['A'], result: 'B', edges: [edge('A', 'X', unit), edge('Y', 'B', fix)] }) };
  },
  trusted: () => ({ rows: [], trust: [G_TREES[2]], facts: () => ({ starts: ['A', 'B'], result: 'B', edges: [] }) }),
  'no-facts': () => ({ rows: [], facts: () => undefined }),
};
const GOLDEN_HOSTS = ['claude', 'codex', 'unknown'];

/** Run `fn` with the core's array bindings and TRIGGERS replaced by INJECTED (and `overrides`), then restore them. */
function withBindings(core, overrides, fn) {
  const want = { ...INJECTED, ...overrides };
  const arrays = Object.fromEntries(ARRAY_NAMES.filter((n) => Array.isArray(core[n])).map((n) => [n, core[n]]));
  const saved = {};
  for (const [name, arr] of Object.entries(arrays)) saved[name] = arr.splice(0, arr.length, ...want[name]);
  const triggers = core.TRIGGERS && typeof core.TRIGGERS === 'object' ? core.TRIGGERS : null;
  const savedTriggers = triggers ? { ...triggers } : null;
  const assign = (from) => {
    for (const key of Object.keys(triggers)) delete triggers[key];
    Object.assign(triggers, from);
  };
  if (triggers) assign(want.TRIGGERS);
  try {
    return fn();
  } finally {
    for (const [name, arr] of Object.entries(arrays)) arr.splice(0, arr.length, ...saved[name]);
    if (triggers) assign(savedTriggers);
  }
}

const list = (v) => (Array.isArray(v) ? v : []);
const isFunction = (v) => typeof v === 'function';

/** The exports each half of the matrix needs, in the order a missing list names them. */
export const HALF_NEEDS = {
  decide: [['decide', isFunction], ['TIERS', Array.isArray], ['WRITERS', Array.isArray], ['STAKES', Array.isArray]],
  landing: [['landing', isFunction], ['isLandingCritical', isFunction]],
};

/** Each half's needs the core does not export as needed (see the header). */
export function missingExports(core) {
  const lacks = (needs) => needs.filter(([name, ok]) => !ok(core[name])).map(([name]) => name);
  return { decide: lacks(HALF_NEEDS.decide), landing: lacks(HALF_NEEDS.landing) };
}

/** decide()'s inputs in the generator's order: tier x kind x writer x stakes x file archetype. */
function* decideInputs(core, files) {
  for (const tier of list(core.TIERS))
    for (const kind of ['slice', 'unit', 'fix'])
      for (const writer of list(core.WRITERS))
        for (const stakes of list(core.STAKES))
          for (const [arch, make] of Object.entries(files)) yield { tier, kind, writer, stakes, arch, make };
}

/** The matrix `core` computes: { outcomes, decide, landing, missing }, cells naming outcome ids. */
export function goldenMatrix(core) {
  const missing = missingExports(core);
  const FIX_LINES = core.FIX_LINES;
  const NOTES = core.NOTES;
  const files = goldenFiles(FIX_LINES);
  const goldenReason = (r) =>
    String(r.reason)
      .replaceAll(`in ${r.prodLines} `, 'in <lines> ')
      .replaceAll(`${FIX_LINES} production lines`, 'FIX_LINES production lines')
      .replaceAll(NOTES, '<notes>');
  const goldenLandingReason = (reason) => {
    let s = String(reason).replaceAll(G_BASE, '<base>').replaceAll(G_RESULT, '<result>');
    G_TREES.forEach((t, i) => {
      s = s.replaceAll(t, `<T${i}>`);
    });
    return s;
  };
  const outcomes = {};
  const id = (text) => {
    const key = createHash('sha256').update(text).digest('hex').slice(0, 8);
    if (outcomes[key] !== undefined && outcomes[key] !== text) throw new Error(`outcome id ${key} collides`);
    outcomes[key] = text;
    return key;
  };
  const decideCell = (o) => {
    try {
      const r = core.decide(o);
      return id(`${r.decision} | ${r.reviewers.join(' + ') || 'none'} | ${goldenReason(r)}`);
    } catch (e) {
      return id(`throws | ${e && e.message !== undefined ? e.message : String(e)}`);
    }
  };
  const cells = {};
  const lands = {};
  const decideHalf = () => {
    for (const { tier, kind, writer, stakes, arch, make } of decideInputs(core, files)) {
      const at = `${tier} ${kind} ${writer} ${stakes} ${arch}`;
      if (kind !== 'fix') {
        cells[at] = decideCell({ files: make(), kind, tier, writer, stakes });
        continue;
      }
      for (const maxFixed of GOLDEN_FIXED) {
        const ids = GOLDEN_ROUNDS.map((round) => decideCell({ files: make(), kind, tier, writer, stakes, maxFixed, round }));
        cells[`${at} ${maxFixed}`] = new Set(ids).size === 1 ? ids[0] : ids.join(' ');
      }
    }
  };
  const landingHalf = () => {
    for (const [arch, land] of Object.entries(GOLDEN_LANDS))
      for (const [state, make] of Object.entries(GOLDEN_STATES))
        for (const host of GOLDEN_HOSTS) {
          const s = make();
          const paths = {};
          for (const p of land.changed.filter(core.isLandingCritical)) {
            const facts = s.facts();
            if (facts) paths[p] = facts;
          }
          const r = core.landing({ result: G_RESULT, base: G_BASE, trust: s.trust ?? [], changed: land.changed, blockChanged: land.blockChanged ?? {}, rows: s.rows, paths, host });
          const from = r.from === null ? '-' : goldenLandingReason(r.from);
          lands[`${arch} ${state} ${host}`] = id(`${r.verdict} | from ${from} | unreached ${r.unreached.join(', ') || '-'} | ${goldenLandingReason(r.reason)}`);
        }
  };
  withBindings(core, { CRITICAL: [/^src\/core\//] }, () => {
    if (!missing.decide.length) decideHalf();
    if (!missing.landing.length) landingHalf();
  });
  const sorted = (o) => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  return { outcomes: sorted(outcomes), decide: cells, landing: lands, missing };
}
