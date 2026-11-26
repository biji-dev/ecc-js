// harness replay: the INTENDED rules (harness v14, slice S3, C6). [M] mechanism (ships as-is).
/**
 * Each rule is a predicate on the facts of both sides (the old copy, the change's paths, the cell's key),
 * never on the new side's own text alone. A DIFF no rule fits carries no INTENDED and fails the replay.
 *
 *   lightPathsHold(paths, rx)        light-run's own path check: the merge's paths (minus .review-work/)
 *                                    are not none and each matches a light pattern
 *   gateRewrite(oldCmd, newCmd)      gate-rewrite (DEC-33)
 *   t7SelfTest(oldCmd)               t7-self-test (DEC-37): the cmd has the self-test shape only
 *   bindingsRule(field, oldList, newList)
 *                                    guard-additions (guardAdditions), else null: a `bindings` diff, the two
 *                                    sides' bound lists as `/source/flags` strings
 *   cellRule(key, oldSide, newSide)  fix-round-cap, trivial-tier or guard-bindings (spec 21, SK9), else null;
 *                                    a side is { cells, outcomes } as its cells child printed them
 *
 *   guard-additions  field GUARDS, and the old list with v14's two alternation insertions applied to each
 *                    entry (`^\.agents\/(harness-manifest\.json|` gains `harness\.json|`, and
 *                    `|claude-run-core)\.mjs$` gains `|bindings`) is the new list, as a set
 */
import { GOLDEN_LANDS, GOLDEN_ROUNDS } from './matrix.mjs';
import { shellWords } from './shell.mjs';

export const ABSENT = 'ABSENT';

const compile = (src) => {
  try {
    return new RegExp(src);
  } catch {
    return null;
  }
};

/**
 * One clause of the light check: a test that a path matches every pattern in `srcs`, or null (the
 * clause is off) when the list is empty or any of its patterns is empty or does not compile. Each
 * clause pairs a value the new side's harness.json can bind with one it cannot, so a widened binding
 * alone never makes a path light here.
 */
function allOf(srcs) {
  const res = (Array.isArray(srcs) ? srcs : []).map((s) => (typeof s === 'string' && s ? compile(s) : null));
  if (!res.length || !res.every(Boolean)) return null;
  return (p) => res.every((re) => re.test(p));
}

/**
 * light-run's path check. `rx` = { light, records, docsOnly }, each a list of patterns (see allOf):
 *   light     [the runtime template's LIGHT_PATHS, the bound LIGHT_PATHS when one is bound]
 *   records   [the old copy's RECORDS, the new side's RECORDS (bound, else the template's)]
 *   docsOnly  [the old copy's DOCS_ONLY, the new side's DOCS_ONLY (bound, else the template's)]
 * A path is light when it matches all of one clause's patterns. The merge's paths, minus .review-work/,
 * must be some and all light.
 */
export function lightPathsHold(paths, rx) {
  const list = paths.filter((p) => p && !p.startsWith('.review-work/'));
  if (!list.length) return false;
  const clauses = [allOf(rx.light), allOf(rx.records), allOf(rx.docsOnly)].filter(Boolean);
  return list.every((p) => clauses.some((holds) => holds(p)));
}

/** DEC-33: the old cmd, its run-counted and run-gates calls written as the harness command, is the new one. */
export function gateRewrite(oldCmd, newCmd) {
  if (typeof oldCmd !== 'string' || typeof newCmd !== 'string' || oldCmd === newCmd) return false;
  return oldCmd.replaceAll('node scripts/run-counted.mjs', 'harness run run-counted').replaceAll('bash scripts/run-gates.sh', 'harness gates') === newCmd;
}

const SELF_TEST = /^scripts\/lib\/[^/ ]*\.test\.mjs$/;
const NUM = /^[0-9]+$/;
const KIND_WORD = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/;
const REPORTERS = new Set(['tap', 'spec', 'dot', 'junit']);
// [name, value test, joined only (`--name=<v>`, never `--name <v>`)]
const WRAPPER_FLAGS = [['--kind', (v) => KIND_WORD.test(v), false], ['--min', (v) => NUM.test(v), false]];
const TEST_FLAGS = [['--test-reporter', (v) => REPORTERS.has(v), false], ['--test-concurrency', (v) => NUM.test(v), true], ['--test-timeout', (v) => NUM.test(v), true]];

/** The index past the flags of `allowed` from words[i] on (up to a `--` or a word that is no flag), or -1 at a flag that does not read. */
function skipFlags(words, i, allowed) {
  let k = i;
  while (k < words.length && words[k].startsWith('-') && words[k] !== '--') {
    const w = words[k];
    const eq = w.indexOf('=');
    const f = allowed.find(([name]) => name === (eq < 0 ? w : w.slice(0, eq)));
    if (!f) return -1;
    const [, ok, joinedOnly] = f;
    if (eq >= 0) {
      if (!ok(w.slice(eq + 1))) return -1;
      k += 1;
    } else {
      if (joinedOnly || k + 1 >= words.length || !ok(words[k + 1])) return -1;
      k += 2;
    }
  }
  return k;
}

/**
 * DEC-37: the cmd is the self-test shape, its words (plain: no operator, no expansion) in this order:
 * optionally a run-counted wrapper (`node scripts/run-counted.mjs` or `harness run run-counted`, then
 * only --kind <word> and --min <n>, each also as --name=<v>, then `--`); then `node --test`, then only
 * --test-reporter <tap|spec|dot|junit> (or =), --test-concurrency=<n> and --test-timeout=<n>; then one
 * or more paths, each ^scripts/lib/[^/ ]*\.test\.mjs$ (a glob allowed), and nothing after them.
 */
export function t7SelfTest(cmd) {
  const words = typeof cmd === 'string' ? shellWords(cmd, { globs: true }) : null;
  if (!words || !words.length) return false;
  const at = (i, ...seq) => seq.every((s, k) => words[i + k] === s);
  let i = 0;
  if (at(0, 'node', 'scripts/run-counted.mjs') || at(0, 'harness', 'run', 'run-counted')) {
    i = skipFlags(words, words[0] === 'node' ? 2 : 3, WRAPPER_FLAGS);
    if (i < 0 || words[i] !== '--') return false;
    i += 1;
  }
  if (!at(i, 'node', '--test')) return false;
  i = skipFlags(words, i + 2, TEST_FLAGS);
  if (i < 0 || i >= words.length) return false;
  return words.slice(i).every((w) => SELF_TEST.test(w));
}

// v14's two GUARDS alternation insertions, on the `/source/flags` text of an entry
const GUARD_INSERTIONS = [
  ['^\\.agents\\/(harness-manifest\\.json|', '^\\.agents\\/(harness\\.json|harness-manifest\\.json|'],
  ['|claude-run-core)\\.mjs$', '|claude-run-core|bindings)\\.mjs$'],
];

/** guard-additions on two bound GUARDS lists (see the header). */
export function guardAdditions(oldList, newList) {
  if (!Array.isArray(oldList) || !Array.isArray(newList)) return false;
  const moved = new Set(oldList.map((e) => GUARD_INSERTIONS.reduce((s, [from, to]) => s.replace(from, to), String(e))));
  const want = new Set(newList.map(String));
  return moved.size === want.size && [...moved].every((e) => want.has(e));
}

export function bindingsRule(field, oldList, newList) {
  return field === 'GUARDS' && guardAdditions(oldList, newList) ? 'guard-additions' : null;
}

// the file archetypes a harness-tier fix round routes as product (the others are the harness lane's)
const PRODUCT_ARCHS = new Set(['cold', 'critical', 'critical-large', 'critical-money', 'tests-added-critical', 'tests-edited-critical', 'cold-and-critical']);

/** A cell's ids per round 1-5 (one id stands for every round). */
const rounds = (cell) => {
  const ids = String(cell).split(' ');
  return ids.length === 1 ? GOLDEN_ROUNDS.map(() => ids[0]) : ids;
};

/**
 * The golden-diff rules (golden-s3-review-gate.md names each changed cell with one of them):
 *   fix-round-cap   decide <tier> fix <writer> <stakes> <arch> <P0|P1> on both sides, tier small or full
 *                   (any archetype but docs) or harness (a product archetype); rounds 1-2 unchanged and
 *                   each of rounds 3-5 now `cut | none | fix round <n>: two fix rounds spent...`
 *   trivial-tier    decide trivial ...: absent on the old side (its TIERS has no trivial)
 *   guard-bindings  landing <arch> <state> <host> where the archetype's changed paths are exactly
 *                   [.agents/harness.json], on both sides: the old cell is present and its text is the old
 *                   side's `landing instruction <state> <host>` text with .claude/rules/x.md replaced by
 *                   .agents/harness.json (v13 routed the bindings file as an instruction file), and the
 *                   new cell's text is the new side's `landing guard <state> <host>` text with
 *                   .githooks/pre-commit replaced by .agents/harness.json (v14 routes it as a guard)
 */
const present = (cell) => cell !== ABSENT && cell !== undefined;
const BINDINGS_FILE = '.agents/harness.json';

/** A side's cell for `key`, ABSENT when it has none. */
const cellOf = (side, key) => (side && side.cells && Object.prototype.hasOwnProperty.call(side.cells, key) ? side.cells[key] : ABSENT);
/** The outcome text of a side's cell for `key`, or undefined. */
function textOf(side, key) {
  const cell = cellOf(side, key);
  const text = present(cell) && side.outcomes ? side.outcomes[cell] : undefined;
  return typeof text === 'string' ? text : undefined;
}

function fixRoundCap(parts, oldCell, newCell, newOutcomes) {
  const [, tier, kind, , , arch, maxFixed] = parts;
  if (parts.length !== 7 || kind !== 'fix' || !['P0', 'P1'].includes(maxFixed) || !present(oldCell)) return false;
  const product = tier === 'harness' ? PRODUCT_ARCHS.has(arch) : (tier === 'small' || tier === 'full') && arch !== 'docs';
  if (!product) return false;
  const o = rounds(oldCell);
  const n = rounds(newCell);
  if (o.length !== GOLDEN_ROUNDS.length || n.length !== GOLDEN_ROUNDS.length) return false;
  return GOLDEN_ROUNDS.every((round, i) =>
    round < 3 ? o[i] === n[i] : String(newOutcomes[n[i]] ?? '').startsWith(`cut | none | fix round ${round}: two fix rounds spent`));
}

function guardBindings(parts, oldSide, newSide) {
  const land = parts.length === 4 && Object.prototype.hasOwnProperty.call(GOLDEN_LANDS, parts[1]) ? GOLDEN_LANDS[parts[1]] : null;
  if (!land || land.changed.length !== 1 || land.changed[0] !== BINDINGS_FILE) return false;
  const [, arch, state, host] = parts;
  const at = (a) => `landing ${a} ${state} ${host}`;
  const oldText = textOf(oldSide, at(arch));
  const newText = textOf(newSide, at(arch));
  const oldWant = textOf(oldSide, at('instruction'));
  const newWant = textOf(newSide, at('guard'));
  if (oldText === undefined || newText === undefined || oldWant === undefined || newWant === undefined) return false;
  return oldText === oldWant.replaceAll('.claude/rules/x.md', BINDINGS_FILE) && newText === newWant.replaceAll('.githooks/pre-commit', BINDINGS_FILE);
}

export function cellRule(key, oldSide, newSide) {
  const parts = String(key).split(' ');
  const oldCell = cellOf(oldSide, key);
  const newCell = cellOf(newSide, key);
  if (!present(newCell)) return null;
  if (parts[0] === 'decide' && parts[1] === 'trivial') return present(oldCell) ? null : 'trivial-tier';
  if (parts[0] === 'decide') return fixRoundCap(parts, oldCell, newCell, (newSide && newSide.outcomes) || {}) ? 'fix-round-cap' : null;
  if (parts[0] === 'landing') return guardBindings(parts, oldSide, newSide) ? 'guard-bindings' : null;
  return null;
}
