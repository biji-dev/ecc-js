// harness replay: the INTENDED rules (harness v14, slice S3, C6). [M] mechanism (ships as-is).
/**
 * Each rule is a predicate on the facts of both sides (the old copy, the change's paths, the cell's key),
 * never on the new side's own text alone. A DIFF no rule fits carries no INTENDED and fails the replay.
 *
 *   lightPathsHold(paths, rx)        light-run's own path check: the merge's paths (minus .review-work/)
 *                                    are not none and each matches a light pattern
 *   gateRewrite(oldCmd, newCmd)      gate-rewrite (DEC-33)
 *   t7SelfTest(oldCmd)               t7-self-test (DEC-37)
 *   cellRule(key, oldCell, newCell, newOutcomes)
 *                                    fix-round-cap, trivial-tier or guard-bindings (spec 21, SK9), else null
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

// a test path argument: a test file name (a glob allowed) or a path through a tests directory
const TEST_ARG = /(^|\/)[^/]*\.(test|spec)\.[cm]?[jt]sx?$|(^|\/)(tests?|__tests__|e2e)(\/|$)/;
const SELF_TEST = /^scripts\/lib\/[^/ ]*\.test\.mjs$/;
// the words a runner line may hold besides flags, numbers and its test paths
const RUNNER_WORDS = new Set(['node', 'bun', 'npx', 'vitest', 'harness', 'run', 'run-counted', 'scripts/run-counted.mjs', 'test', 'tap', 'spec', 'dot', 'junit']);

/**
 * DEC-37: the cmd runs only scripts/lib/*.test.mjs files: it reads as plain words (no operator, no
 * expansion), every test path argument matches ^scripts/lib/[^/ ]*\.test\.mjs$ (a glob included),
 * there is at least one, and every other word is a flag, a number or a runner word.
 */
export function t7SelfTest(cmd) {
  const words = typeof cmd === 'string' ? shellWords(cmd, { globs: true }) : null;
  if (!words || !words.length) return false;
  let tests = 0;
  for (const w of words) {
    if (TEST_ARG.test(w)) {
      if (!SELF_TEST.test(w)) return false;
      tests += 1;
    } else if (!(w.startsWith('-') || /^[0-9]+$/.test(w) || RUNNER_WORDS.has(w))) return false;
  }
  return tests > 0;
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
 *   guard-bindings  landing <arch> ... where the archetype's changed paths hold .agents/harness.json:
 *                   now a NONE whose guard list names .agents/harness.json
 */
const present = (cell) => cell !== ABSENT && cell !== undefined;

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

function guardBindings(parts, newCell, newOutcomes) {
  const land = parts.length === 4 ? GOLDEN_LANDS[parts[1]] : null;
  if (!land || !land.changed.includes('.agents/harness.json')) return false;
  const m = String(newOutcomes[newCell] ?? '').match(/^NONE \| .* \| a guard, a gate or a reviewed block changed \(([^)]*)\)/);
  return Boolean(m && m[1].split(', ').includes('.agents/harness.json'));
}

export function cellRule(key, oldCell, newCell, newOutcomes = {}) {
  const parts = String(key).split(' ');
  if (!present(newCell)) return null;
  if (parts[0] === 'decide' && parts[1] === 'trivial') return present(oldCell) ? null : 'trivial-tier';
  if (parts[0] === 'decide') return fixRoundCap(parts, oldCell, newCell, newOutcomes) ? 'fix-round-cap' : null;
  if (parts[0] === 'landing') return guardBindings(parts, newCell, newOutcomes) ? 'guard-bindings' : null;
  return null;
}
