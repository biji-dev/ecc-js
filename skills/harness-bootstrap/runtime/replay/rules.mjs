// harness replay: the INTENDED rules (harness v14, slice S3, C6). [M] mechanism (ships as-is).
/**
 * Each rule is a predicate on the facts of both sides (the old copy, the change's paths, the cell's key),
 * never on the new side's own text alone. A DIFF no rule fits carries no INTENDED and fails the replay.
 *
 *   lightPathsHold(paths, rx)        light-run's own path check: the merge's paths (minus .review-work/)
 *                                    are not none and each matches a light pattern
 *   gateRewrite(oldCmd, newCmd, scripts) gate-rewrite (DEC-33, DEC-89)
 *   t7SelfTest(oldCmd)               t7-self-test (DEC-37): the cmd has the self-test shape only
 *   bindingsRule(field, oldList, newList, table)
 *                                    guard-additions (guardAdditions), else template-default (templateDefault),
 *                                    else null: a `bindings` diff, the two sides' bound lists as
 *                                    `/source/flags` strings
 *   cellRule(key, oldSide, newSide)  fix-round-cap, trivial-tier or guard-bindings (spec 21, SK9), else null;
 *                                    a side is { cells, outcomes } as its cells child printed them
 *   releaseRule(key, oldText, newText, release)
 *                                    release-v<k> on a cells diff cellRule gives none, else null
 *   coreProvenance(hash, table)      where an old core's bytes come from (DEC-50): 'shipped <runs>',
 *                                    'differs' or 'unchecked'
 *   maskedProvenance(digest, table)  where an old core's masked code comes from (F-19): 'shipped <runs>'
 *                                    over the versions' `masked`, or 'differs'
 *
 *   guard-additions  field GUARDS, and the old list with v14's two alternation insertions applied to each
 *                    entry (`^\.agents\/(harness-manifest\.json|` gains `harness\.json|`, and
 *                    `|claude-run-core)\.mjs$` gains `|bindings`) is the new list, as a set
 *   template-default field F, sha256(listText(old)) in some version's lists[F] of the release table and
 *                    sha256(listText(new)) in versions[newest].lists[F] (a field the newest entry
 *                    lacks never takes it)
 *   release-v<k>     the old cell's digest (cellDigest of its key and words() text) is in
 *                    versions[k].cells, k chosen by releaseVersion (flag, manifest or best match) and
 *                    only below newest - 1, AND the new cell's text is the template's stock outcome for
 *                    that key (stockText: the runtime's review-gate.golden.json, words(golden.outcomes,
 *                    golden.decide|landing[<rest of the key>])), so a new side that the install's
 *                    harness.json alone moves (FIX_LINES) never takes it; a key the golden lacks never does;
 *                    AND the old core's code is one release k shipped (F-19, DEC-52): its closure
 *                    (review-gate-core.mjs and every file its relative imports name, recursively) with
 *                    each file's [B] regions masked (closure.mjs maskedClosure, migrate's own extract.mjs
 *                    masking) has a digest in versions[k].masked. So a pre-v14 install whose only edits
 *                    are inline [B] values and the install-date stamp keeps the rule; any edit outside
 *                    [B], in the core or a module it imports, takes it away (more DIFFs, never fewer).
 *                    A claimed k (flag or manifest) whose code check fails is { refused: <why> }:
 *                      release-v<k> <source> not in force: the old core's code is not v<k>'s: <list>; <what>; core <digest>
 *                    <list> the old closure's files whose masked sha versions[k].maskedFiles lacks for
 *                    their key, as `<at>/<key>`, and v<k>'s files the old closure lacks, as `<at>/<key>
 *                    missing`, sorted by key, ', '-joined (when every file is one v<k> shipped but no
 *                    single v<k> commit shipped them together: every old file, then ` (no v<k> commit
 *                    shipped them together)`); <what> `it is shipped <runs>` (maskedProvenance) or `it
 *                    differs from every shipped release`; <digest> the old closure's masked digest (64
 *                    hex), the one an --accept file names. An old closure with a file whose realpath is
 *                    not under the old dir's realpath at its path (a symlinked core, module or
 *                    directory: node would run files replay never masked; FX7) has no digest:
 *                      release-v<k> <source> not in force: the old core's closure has a linked file: <at>/<key>[, ...]
 *                    An old closure whose [B] blocks hold more than const declarations of literal plain
 *                    data (FX6, FX7, DEC-59; strict-b.mjs strictB has an entry that is not ok: anything
 *                    outside its literal grammar, a value that is not plain data, an unterminated
 *                    comment, a lone CR, U+2028, U+2029, `<!--` or `-->`; or a stray marker) has no digest:
 *                      release-v<k> <source> not in force: the old core's [B] block holds more than values: <at>/<key>[, ...]
 *                    A best match is chosen among the versions whose `masked` hold the digest only, so
 *                    it is never refused. An accepted digest (replay --accept, DEC-60: `accepted`
 *                    { version, core }, a file acceptance() put in force) stands in for
 *                    versions[k].masked for that k only: source `accepted`, every other bound as above
 *
 * The release table (runtime/replay/releases.json) is written by releases-gen.mjs from the release
 * commits, never by hand; listText, words, listDigest and cellDigest are the one copy both it and
 * replay.mjs use. releaseTable(text) reads it: a table that does not parse, or lacks `newest` (an
 * integer) or `versions` (an object), is { why } and neither table rule fires (more DIFFs, never fewer).
 * readGolden(text) reads the golden the same way: null (it does not read), a text that does not parse,
 * or one without `outcomes`, `decide` and `landing` objects is { why } and release-v<k> is not in force.
 *
 * coreProvenance names every version whose `cores` hold the hash, as runs of the table's version list
 * (oldest first; versions next to each other in that list form one run): `shipped v6..v8` for v6, v7
 * and v8, `shipped v6` for one, `shipped v3..v4, v9` when the list has versions between v4 and v9.
 */
import { createHash } from 'node:crypto';
import { GOLDEN_LANDS, GOLDEN_ROUNDS } from './matrix.mjs';
import { shellWords } from './shell.mjs';

export const ABSENT = 'ABSENT';

const sha256 = (s) => createHash('sha256').update(s).digest('hex');

/** A bound list's text: its entries as strings, unique, sorted, newline-joined. */
export const listText = (list) => [...new Set(list.map(String))].sort().join('\n');
/** A cell's outcome text, as replay prints it for oldText and newText (ABSENT for no cell). */
export const words = (outcomes, cell) => (cell === ABSENT ? ABSENT : String(cell).split(' ').map((k) => outcomes[k] ?? `?${k}`).join(' || '));
/** sha256 hex of a bound list's listText. */
export const listDigest = (list) => sha256(listText(list));
/** The first 16 hex of sha256(`<cell key>\0<outcome text>`). */
export const cellDigest = (key, text) => sha256(`${key}\0${text}`).slice(0, 16);

const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const holds = (arr, x) => Array.isArray(arr) && arr.includes(x);

/** The release table from its text: { table } or { why } (see the header). */
export function releaseTable(text) {
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return { why: 'releases.json does not parse' };
  }
  if (!isObject(data)) return { why: 'releases.json is not an object' };
  if (!Number.isInteger(data.newest)) return { why: 'releases.json has no newest' };
  if (!isObject(data.versions)) return { why: 'releases.json has no versions' };
  return { table: data };
}

/** The template's golden matrix from its text (null: it did not read): { golden } or { why } (see the header). */
export function readGolden(text) {
  if (text === null) return { why: 'review-gate.golden.json does not read' };
  let g;
  try {
    g = JSON.parse(text);
  } catch {
    return { why: 'review-gate.golden.json does not parse' };
  }
  if (!isObject(g) || !isObject(g.outcomes) || !isObject(g.decide) || !isObject(g.landing)) return { why: 'review-gate.golden.json is not a golden matrix' };
  return { golden: g };
}

/** The template's stock outcome text for a cell key (`decide <rest>` | `landing <rest>`), or null when the golden lacks it. */
export function stockText(golden, key) {
  const i = key.indexOf(' ');
  const half = key.slice(0, i);
  const cells = half === 'decide' || half === 'landing' ? golden[half] : null;
  const rest = key.slice(i + 1);
  return i > 0 && isObject(cells) && Object.hasOwn(cells, rest) ? words(golden.outcomes, cells[rest]) : null;
}

/** The table's version entries as [number, entry], newest first. */
function entries(table) {
  return Object.keys(table.versions)
    .filter((k) => /^[0-9]+$/.test(k) && isObject(table.versions[k]))
    .map((k) => [Number(k), table.versions[k]])
    .sort((a, b) => b[0] - a[0]);
}

/** template-default on two bound lists (see the header). */
export function templateDefault(field, oldList, newList, table) {
  if (!table || !Array.isArray(oldList) || !Array.isArray(newList)) return false;
  const newest = table.versions[String(table.newest)];
  if (!isObject(newest) || !isObject(newest.lists) || !holds(newest.lists[field], listDigest(newList))) return false;
  const od = listDigest(oldList);
  return entries(table).some(([, e]) => isObject(e.lists) && holds(e.lists[field], od));
}

/** The claimed release: the --release flag's k, else the manifest's skillVersion (an integer or a string of digits), else null. */
export function claimedRelease(flag, manifest) {
  const sv = isObject(manifest) ? manifest.skillVersion : undefined;
  if (Number.isInteger(flag)) return flag;
  if (Number.isInteger(sv) || (typeof sv === 'string' && /^[0-9]+$/.test(sv))) return Number(sv);
  return null;
}

/** k and its source (flag, manifest or best-match over the versions in `inM` only), or [null, null]; see releaseVersion. */
function chooseRelease(flag, manifest, oldDigests, table, inM) {
  const claim = claimedRelease(flag, manifest);
  if (claim !== null) return [claim, Number.isInteger(flag) ? 'flag' : 'manifest'];
  let [best, k, source] = [0, null, null];
  for (const [v, e] of entries(table)) {
    if (!inM.has(v) || !Array.isArray(e.cells)) continue;
    const set = new Set(e.cells);
    const n = oldDigests.filter((d) => set.has(d)).length;
    if (n > best) [best, k, source] = [n, v, 'best-match']; // newest first: a tie keeps the newer
  }
  return [k, source];
}

/** A closure key as the install path `<at>/<key>`. */
const atOf = (oldClosure) => (key) => (typeof oldClosure.at === 'string' && oldClosure.at ? `${oldClosure.at}/${key}` : key);

/** The files of the old closure that are not v<k>'s, as `<at>/<key>[ missing]` (see the header). */
function filesNotShipped(k, e, oldClosure) {
  const at = atOf(oldClosure);
  const shipped = isObject(e.maskedFiles) ? e.maskedFiles : {};
  const old = isObject(oldClosure.shas) ? oldClosure.shas : {};
  const list = [];
  for (const key of [...new Set([...Object.keys(old), ...Object.keys(shipped)])].sort()) {
    if (!Object.hasOwn(old, key)) list.push(`${at(key)} missing`);
    else if (!Object.hasOwn(shipped, key) || !holds(shipped[key], old[key])) list.push(at(key));
  }
  if (list.length) return list.join(', ');
  return `${Object.keys(old).sort().map(at).join(', ')} (no v${k} commit shipped them together)`;
}

/** Why release-v<k>, claimed by `source`, is not in force for an old closure whose code is not v<k>'s (see the header). */
function refusal(k, source, oldClosure, table, e) {
  const head = `release-v${k} ${source} not in force: the old core's`;
  if (!isObject(oldClosure)) return `${head} code was not read`;
  if (Array.isArray(oldClosure.linked) && oldClosure.linked.length) return `${head} closure has a linked file: ${oldClosure.linked.map(atOf(oldClosure)).join(', ')}`;
  if (typeof oldClosure.digest !== 'string') {
    return `${head} [B] block holds more than values: ${(Array.isArray(oldClosure.unreadable) ? oldClosure.unreadable : []).map(atOf(oldClosure)).join(', ')}`;
  }
  const prov = maskedProvenance(oldClosure.digest, table);
  return `${head} code is not v${k}'s: ${filesNotShipped(k, e, oldClosure)}; ${prov === 'differs' ? 'it differs from every shipped release' : `it is ${prov}`}; core ${oldClosure.digest}`;
}

const ACCEPT_KEYS = ['core', 'diffs', 'release', 'schema', 'why'];

/** An --accept file's text (null: it did not read) as { accept: { version, core, diffs, why } } or { why: 'unreadable' } (DEC-60 F2 1). */
function readAccept(text) {
  const no = { why: 'unreadable' };
  if (typeof text !== 'string') return no;
  let a;
  try {
    a = JSON.parse(text);
  } catch {
    return no;
  }
  if (!isObject(a) || Object.keys(a).sort().join(',') !== ACCEPT_KEYS.join(',')) return no;
  if (a.schema !== 1 || typeof a.release !== 'string' || !/^v[1-9][0-9]{0,2}$/.test(a.release)) return no;
  if (typeof a.core !== 'string' || !/^[0-9a-f]{64}$/.test(a.core)) return no;
  if (typeof a.why !== 'string' || !a.why) return no;
  const line = (d) => typeof d === 'string' && d.startsWith('REPLAY DIFF ') && !/[\n\r]/.test(d) && !d.includes(' INTENDED ') && !d.endsWith(' ACCEPTED') && !/^REPLAY DIFF (cells (old|new)|gates parse|[0-9a-f]{12} (checkout|run)|merges (clone|rev-list)) old=/.test(d); // an abort line (nothing compared) is never accepted
  if (!Array.isArray(a.diffs) || !a.diffs.every(line)) return no;
  return { accept: { version: Number(a.release.slice(1)), core: a.core, diffs: [...a.diffs], why: a.why } };
}

/**
 * An --accept file in force for this run, or why not (DEC-60 F2, checked in this order): it reads
 * (readAccept), its release is v<claim> (claim: claimedRelease's), its core is `digest` (the old
 * closure's masked digest, null when there is none). -> { accept } | { why }
 */
export function acceptance(text, claim, digest) {
  const r = readAccept(text);
  if (!r.accept) return r;
  if (r.accept.version !== claim) return { why: `release v${r.accept.version} does not match the manifest/flag` };
  if (typeof digest !== 'string' || r.accept.core !== digest) return { why: 'core differs from the accepted one' };
  return r;
}

/** Whether `accepted` ({ version, core }) names release k and the old closure's digest. */
const acceptedFor = (accepted, k, digest) => isObject(accepted) && accepted.version === k && digest !== null && accepted.core === digest;

/** The old closure's masked digest, or null when there is none. */
const digestOf = (oldClosure) => (isObject(oldClosure) && typeof oldClosure.digest === 'string' ? oldClosure.digest : null);

/**
 * The release whose rule is in force, or null, or { refused: <why> }. M is the set of versions whose
 * `masked` hold oldClosure.digest (closure.mjs maskedClosure's, with `at` the install directory its
 * keys are relative to; empty when the digest is null). k is `flag` (source flag), else the manifest's
 * skillVersion (an integer or a string of digits; source manifest), else the version in M whose `cells`
 * hold the most of `oldDigests`, ties to the newer, none for zero (source best-match). null when k is
 * none, k >= newest - 1, versions[k] has no `cells` or they are empty (a version whose cores had no
 * cell half, v3 to v9, can match no cell), or there is no golden (`golden`, readGolden's) to check the
 * new side against. Then, with `accepted` ({ version, core }, an --accept file in force) for k: in force
 * with source `accepted` (and `core`) when the digest is its core, the digest standing in for
 * versions[k].masked; else a k outside M (a claim only: a best match is always in M) is { refused }
 * (see the header). -> { version, source, cells: Set, golden[, core] } | { refused } | null
 */
export function releaseVersion({ flag = null, manifest = null, oldDigests = [], oldClosure = null, table, golden = null, accepted = null }) {
  if (!table || !isObject(golden)) return null;
  const digest = digestOf(oldClosure);
  const inM = new Set(digest === null ? [] : entries(table).filter(([, e]) => holds(e.masked, digest)).map(([v]) => v));
  const [k, source] = chooseRelease(flag, manifest, oldDigests, table, inM);
  const e = k === null ? null : table.versions[String(k)];
  if (k === null || k >= table.newest - 1 || !isObject(e) || !Array.isArray(e.cells) || !e.cells.length) return null;
  if (acceptedFor(accepted, k, digest)) return { version: k, source: 'accepted', cells: new Set(e.cells), golden, core: digest };
  if (!inM.has(k)) return { refused: refusal(k, source, oldClosure, table, e) };
  return { version: k, source, cells: new Set(e.cells), golden };
}

/** release-v<k> for a cells diff: the old cell's text a shipped v<k> one, the new cell's the template's stock one (see the header). */
export function releaseRule(key, oldText, newText, release) {
  if (!release || !isObject(release.golden) || !release.cells.has(cellDigest(key, oldText))) return null;
  const stock = stockText(release.golden, key);
  return stock !== null && stock === newText ? `release-v${release.version}` : null;
}

/** 'shipped <runs>' over the versions whose entry `has` (as runs of the table's version list, see the header), or 'differs'. */
function shippedRuns(table, has) {
  const runs = [];
  let last = -2;
  entries(table)
    .reverse()
    .forEach(([v, e], i) => {
      if (!has(e)) return;
      if (last === i - 1) runs[runs.length - 1][1] = v;
      else runs.push([v, v]);
      last = i;
    });
  return runs.length ? `shipped ${runs.map(([a, b]) => (a === b ? `v${a}` : `v${a}..v${b}`)).join(', ')}` : 'differs';
}

/** Where an old core's bytes (their sha256 hex) come from: 'shipped <runs>', 'differs', or 'unchecked' with no table (see the header). */
export function coreProvenance(hash, table) {
  if (!table) return 'unchecked';
  return shippedRuns(table, (e) => holds(e.cores, hash));
}

/** Where an old core's masked code (closure.mjs maskedClosure's digest) comes from: 'shipped <runs>' over `masked`, or 'differs'. */
export function maskedProvenance(digest, table) {
  if (!table || typeof digest !== 'string') return 'differs';
  return shippedRuns(table, (e) => holds(e.masked, digest));
}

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

const SCRIPT_NAME = /^[a-z0-9][a-z0-9-]*$/;

/**
 * DEC-33: the old cmd, its run-counted and run-gates calls written as the harness command, is the new one.
 * DEC-89: so is each `node scripts/<x>.mjs` call of a script the runtime ships, written `harness run <x>`
 * as migrate's planGates writes it; `scripts` holds those names (<runtimeDir>/templates/scripts/*.mjs).
 */
export function gateRewrite(oldCmd, newCmd, scripts = []) {
  if (typeof oldCmd !== 'string' || typeof newCmd !== 'string' || oldCmd === newCmd) return false;
  let cmd = oldCmd.replaceAll('node scripts/run-counted.mjs', 'harness run run-counted').replaceAll('bash scripts/run-gates.sh', 'harness gates');
  for (const x of Array.isArray(scripts) ? scripts : []) if (typeof x === 'string' && SCRIPT_NAME.test(x)) cmd = cmd.replaceAll(`node scripts/${x}.mjs`, `harness run ${x}`);
  return cmd === newCmd;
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

export function bindingsRule(field, oldList, newList, table = null) {
  if (field === 'GUARDS' && guardAdditions(oldList, newList)) return 'guard-additions';
  return templateDefault(field, oldList, newList, table) ? 'template-default' : null;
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
