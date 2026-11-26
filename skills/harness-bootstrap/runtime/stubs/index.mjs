// harness git stubs (harness v14, C4). A repository's .githooks/ holds four short POSIX sh stubs,
// {pre-commit,pre-merge-commit,reference-transaction,pre-push}; each hands its git hook to the host runtime
// through the shim, `${HARNESS_HOME:-$HOME/.agents/harness}/bin/harness git-hook <name>`, with every NODE_*
// variable unset. reference-transaction keeps the shell fast path of templates/harness-guard.sh: a state
// other than `prepared`, or a transaction with no mainline line, ends in the stub with no shim run.
// With the shim or its runtime missing a stub passes, except when the change would commit to or move the
// mainline: then it prints `harness: install the harness runtime: harness install` and exits 1;
// HARNESS_LANDING=owner still passes. The harness counts as present only when the shim is executable and
// the runtime it execs, <HARNESS_HOME>/runtime/current/runtime/harness.mjs, is a file. The mainline is baked
// in as MAINLINE='<name>' when the stub is written (from .agents/harness.json); with the harness missing,
// or on reference-transaction's fast path, the name that harness.json holds now counts as the mainline
// too (Ruling 2), so a stale stub never fails open. A stub without the owner's exec bit reads stale: git
// skips a hook that is not executable.
// `harness migrate --apply` calls writeStubs({top}); stubsState serves doctor and `migrate --check`.
import { chmodSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const STUB_NAMES = ['pre-commit', 'pre-merge-commit', 'reference-transaction', 'pre-push'];

const HOOKS_DIR = '.githooks';
const HARNESS_JSON = '.agents/harness.json';
const MAINLINE_NAME = /^[A-Za-z0-9._/-]+$/;
const REFUSE = "echo 'harness: install the harness runtime: harness install' >&2";
const UNSET_NODE = String.raw`for v in $(env | sed -n 's/^\(NODE_[A-Za-z0-9_]*\)=.*/\1/p'); do unset "$v"; done`;
const SHIM = 'h="${HARNESS_HOME:-$HOME/.agents/harness}/bin/harness"';
// the shim execs <its home>/runtime/current/runtime/harness.mjs, and h is <that home>/bin/harness
const RUNTIME_FILE = '"${h%/bin/harness}/runtime/current/runtime/harness.mjs"';
const PRESENT = `[ -x "$h" ] && [ -f ${RUNTIME_FILE} ]`;
// j: the mainline .agents/harness.json holds now (a string, or an array's first element), read with no node
const NOW_MAINLINE = String.raw`j=''; t=$(git rev-parse --show-toplevel 2>/dev/null) && [ -f "$t/.agents/harness.json" ] && j=$(tr -d '\n' <"$t/.agents/harness.json" | sed -n 's/.*"mainline": *\[* *"\([^"]*\)".*/\1/p')`;
const IS_MAINLINE_REF = '"refs/heads/$MAINLINE"|"refs/heads/$j"';

function checkMainline(mainline) {
  if (typeof mainline !== 'string' || !MAINLINE_NAME.test(mainline)) {
    throw new Error(`stubs: mainline ${JSON.stringify(mainline)} is not a branch name matching ${MAINLINE_NAME}`);
  }
  return mainline;
}

const header = (name, mainline) => [
  '#!/bin/sh',
  `# harness v14 git stub: ${name}. harness migrate writes it; put your own hook in .githooks/${name}.local`,
  `MAINLINE='${mainline}'`,
];

/** The exact text of one stub, ending in a newline. */
export function stubText(name, { mainline } = {}) {
  if (!STUB_NAMES.includes(name)) throw new Error(`stubs: unknown stub ${JSON.stringify(name)}`);
  checkMainline(mainline);
  let body;
  if (name === 'reference-transaction') {
    body = [
      'if [ "${1-}" != prepared ]; then while IFS= read -r _; do :; done; exit 0; fi',
      NOW_MAINLINE,
      "l=''; m=0",
      `while read -r o x r; do l="$l$o $x $r\\n"; case "$r" in ${IS_MAINLINE_REF}) m=1 ;; esac; done`,
      'if [ "$m" != 1 ] || [ "${HARNESS_LANDING-}" = owner ]; then exit 0; fi',
      SHIM,
      `if [ ! -x "$h" ] || [ ! -f ${RUNTIME_FILE} ]; then ${REFUSE}; exit 1; fi`,
      UNSET_NODE,
      `printf '%b' "$l" | "$h" git-hook reference-transaction "$@"`,
    ];
  } else if (name === 'pre-push') {
    body = [
      UNSET_NODE,
      SHIM,
      `if ${PRESENT}; then exec "$h" git-hook pre-push "$@"; fi`,
      NOW_MAINLINE,
      'r=0',
      `while read -r _ _ ref _; do case "$ref" in ${IS_MAINLINE_REF}) r=1 ;; esac; done`,
      '[ "${HARNESS_LANDING-}" != owner ] || exit 0',
      `[ "$r" = 0 ] || { ${REFUSE}; exit 1; }`,
    ];
  } else {
    body = [
      UNSET_NODE,
      SHIM,
      `if ${PRESENT}; then exec "$h" git-hook ${name} "$@"; fi`,
      '[ "${HARNESS_LANDING-}" != owner ] || exit 0',
      NOW_MAINLINE,
      'b=$(git symbolic-ref --short -q HEAD) || exit 0',
      '[ "$b" = "$MAINLINE" ] || [ "$b" = "$j" ] || exit 0',
      REFUSE,
      'exit 1',
    ];
  }
  return `${[...header(name, mainline), ...body].join('\n')}\n`;
}

/** The mainline to bake: the argument, else <top>/.agents/harness.json `mainline` (a string or an array's first element), else main. */
function mainlineFor(top, mainline) {
  if (mainline !== undefined) return checkMainline(mainline);
  let text;
  try {
    text = readFileSync(join(top, ...HARNESS_JSON.split('/')), 'utf8');
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return 'main';
    throw error;
  }
  let data;
  try {
    data = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch (error) {
    throw new Error(`stubs: ${HARNESS_JSON} does not parse: ${error.message}`);
  }
  const value = data && typeof data === 'object' && !Array.isArray(data) ? data.mainline : undefined;
  if (value === undefined) return 'main';
  return checkMainline(Array.isArray(value) ? value[0] : value);
}

function stateOf(file, text) {
  let st;
  try {
    st = lstatSync(file);
  } catch (error) {
    if (error && error.code === 'ENOENT') return 'missing';
    throw error;
  }
  if (!st.isFile()) return 'foreign';
  const cur = readFileSync(file, 'utf8');
  // git skips a hook without the exec bit, so a current text at 0644 guards nothing
  if (cur === text) return (st.mode & 0o100) === 0 ? 'stale' : 'ok';
  const head = (s) => s.split('\n').slice(0, 2).join('\n');
  return head(cur) === head(text) ? 'stale' : 'foreign';
}

/** {<name>: 'ok' | 'missing' | 'stale' | 'foreign'} for the four stubs under <top>/.githooks. */
export function stubsState({ top, mainline } = {}) {
  const m = mainlineFor(top, mainline);
  return Object.fromEntries(STUB_NAMES.map((n) => [n, stateOf(join(top, HOOKS_DIR, n), stubText(n, { mainline: m }))]));
}

function writeAtomic(file, text) {
  const tmp = `${file}.tmp-${process.pid}-${Math.random().toString(36).slice(2, 10)}`;
  try {
    writeFileSync(tmp, text, { mode: 0o755 });
    chmodSync(tmp, 0o755);
    renameSync(tmp, file);
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
}

/**
 * Writes the missing and stale stubs under <top>/.githooks (0755, atomically) and leaves the current ones.
 * A path holding anything else throws before any file is written. Never touches <name>.local or git config.
 * -> {lines, created, written}, paths relative to top.
 */
export async function writeStubs({ top, mainline } = {}) {
  const m = mainlineFor(top, mainline);
  const plan = STUB_NAMES.map((name) => {
    const text = stubText(name, { mainline: m });
    return { name, text, file: join(top, HOOKS_DIR, name), state: stateOf(join(top, HOOKS_DIR, name), text) };
  });
  const foreign = plan.find((p) => p.state === 'foreign');
  if (foreign) throw new Error(`writeStubs: ${HOOKS_DIR}/${foreign.name} is not a harness stub`);
  mkdirSync(join(top, HOOKS_DIR), { recursive: true });
  const lines = [];
  const created = [];
  const written = [];
  for (const p of plan) {
    const rel = `${HOOKS_DIR}/${p.name}`;
    if (p.state === 'ok') {
      lines.push(`MIGRATE stubs OK ${p.name} unchanged`);
      continue;
    }
    writeAtomic(p.file, p.text);
    written.push(rel);
    if (p.state === 'missing') {
      created.push(rel);
      lines.push(`MIGRATE stubs OK ${p.name} written`);
    } else {
      lines.push(`MIGRATE stubs OK ${p.name} updated`);
    }
  }
  return { lines, created, written };
}
