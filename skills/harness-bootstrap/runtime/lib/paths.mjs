// harness-bootstrap runtime paths (harness v14). [M] mechanism (ships as-is).
/**
 * The command table of the `harness` CLI and the paths of the runtime on a host. Every helper is
 * pure: it reads only its arguments (HOME and the HARNESS_* variables come from the `env` argument,
 * so a test passes a temp HOME) and touches no file.
 *
 *   $HARNESS_HOME (default ~/.agents/harness)
 *     runtime/<v>/          one installed copy of the skill; <v> is <skillVersion>-<sha8>
 *     runtime/current       a symlink to the <v> in use; a rollback moves it
 *     bin/harness           the POSIX sh shim, the only path hooks and stubs call
 *     host.json             {schema: 1, host, models}
 *     repos.json            the repositories on this host (schema 2)
 *     daily/<project>/      <date>.json and <date>.md, one daily note per day
 *     weekly/<YYYY-Www>-{mon,mid}.md
 *     check/<YYYY-Www>.md
 *   ~/.local/bin/harness    a link to the shim
 *   ~/.harness/leases       the gate leases (HARNESS_LEASE_DIR overrides)
 */
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const row = (owner, summary) => Object.freeze({ owner, summary });

/** Every `harness` command, in help order, with the slice that builds it. */
export const COMMANDS = Object.freeze({
  version: row('S2', 'print the runtime version in use and where it lives'),
  doctor: row('S2', 'check the runtime, the shim and host.json: DOCTOR OK or DOCTOR FAIL <check>'),
  install: row('S2', 'install this copy as a runtime version and point current at it'),
  uninstall: row('S2', 'remove the shim, its link and the runtime versions'),
  rollback: row('S2', 'point current at the previous runtime version'),
  migrate: row('S2', 'move a repository onto the runtime: --dry-run, --apply or --check'),
  bindings: row('S0', 'check or print .agents/harness.json: --check, --json or --sh <module>'),
  run: row('S0', 'run templates/scripts/<script>.mjs at the repository top'),
  host: row('S2', "this host's name and models, from host.json"),
  hook: row('S2', 'answer an agent host hook: harness hook <name>'),
  gates: row('S3', "run the repository's gates"),
  'review-gate': row('S3', 'the review gate: decide or landing'),
  'codex-run': row('S3', 'a ledgered Codex run'),
  'claude-run': row('S3', 'a ledgered Claude run'),
  replay: row('S3', 'replay gate decisions against an older copy: REPLAY SAME or REPLAY DIFF'),
  tests: row('S3', 'test-time reports: harness tests time [--top 10]'),
  guard: row('S4', 'the command guard: matrix, audit or check'),
  'git-hook': row('S4', 'run a git hook: pre-commit, pre-merge-commit, reference-transaction or pre-push'),
  review: row('S1', 'iteration review: daily, week, deep, backfill, unit, note or export'),
  due: row('S5', 'what is due on this host'),
  check: row('S5', 'the weekly candidate check'),
});

const homeOf = (env) => (env && env.HOME) || os.homedir();

/** A single path segment: no separator, not `.` or `..`, no NUL. */
function segment(what, value) {
  const s = String(value ?? '');
  if (!s || s === '.' || s === '..' || /[/\\\0]/.test(s)) throw new TypeError(`${what} must be one path segment, got ${JSON.stringify(s)}`);
  return s;
}

function isoWeekOf(isoWeek) {
  if (!/^[0-9]{4}-W(0[1-9]|[1-4][0-9]|5[0-3])$/.test(String(isoWeek))) throw new TypeError(`an ISO week is YYYY-Www, got ${JSON.stringify(isoWeek)}`);
  return String(isoWeek);
}

/** $HARNESS_HOME, else <HOME>/.agents/harness. */
export function harnessHome(env = process.env) {
  if (env && env.HARNESS_HOME) return path.resolve(env.HARNESS_HOME);
  return path.join(homeOf(env), '.agents', 'harness');
}

/** The directory holding every installed runtime version and the `current` link. */
export function runtimeRoot(home) {
  return path.join(home, 'runtime');
}

/** The symlink to the runtime version in use. */
export function currentLink(home) {
  return path.join(runtimeRoot(home), 'current');
}

/** One installed runtime version's directory. */
export function versionDir(home, v) {
  const name = segment('a runtime version', v);
  if (name === 'current') throw new TypeError('current is the link, not a version');
  return path.join(runtimeRoot(home), name);
}

/**
 * A runtime version's name, `<skillVersion>-<sha8>`: the same content gets the same name on every
 * host. `sha` is the sha256 hex of the copy (its first 8 characters are used) or those 8 already.
 */
export function versionName(skillVersion, sha) {
  const v = String(skillVersion ?? '');
  const h = String(sha ?? '').toLowerCase();
  if (!/^[0-9]+$/.test(v)) throw new TypeError(`a skill version is an integer, got ${JSON.stringify(skillVersion)}`);
  if (!/^[0-9a-f]{8,64}$/.test(h)) throw new TypeError(`a content hash is 8 to 64 hex characters, got ${JSON.stringify(sha)}`);
  return `${v}-${h.slice(0, 8)}`;
}

/** The shim every hook and git stub calls by this absolute path, never through PATH. */
export function shimPath(home) {
  return path.join(home, 'bin', 'harness');
}

/** ~/.local/bin/harness, the link to the shim for a person's shell. */
export function localBinLink(env = process.env) {
  return path.join(homeOf(env), '.local', 'bin', 'harness');
}

/** host.json: {schema: 1, host, models}. */
export function hostFile(home) {
  return path.join(home, 'host.json');
}

/** repos.json: the repositories on this host. */
export function reposFile(home) {
  return path.join(home, 'repos.json');
}

/** The directory of one project's daily notes (<date>.json and <date>.md). */
export function dailyDir(home, project) {
  return path.join(home, 'daily', segment('a project', project));
}

/** The weekly review of an ISO week (YYYY-Www), its Monday (`mon`) or midweek (`mid`) part. */
export function weeklyFile(home, isoWeek, part) {
  if (part !== 'mon' && part !== 'mid') throw new TypeError(`a weekly part is mon or mid, got ${JSON.stringify(part)}`);
  return path.join(home, 'weekly', `${isoWeekOf(isoWeek)}-${part}.md`);
}

/** The candidate check of an ISO week (YYYY-Www). */
export function checkFile(home, isoWeek) {
  return path.join(home, 'check', `${isoWeekOf(isoWeek)}.md`);
}

/** The gate leases: $HARNESS_LEASE_DIR, else <HOME>/.harness/leases. */
export function leasesDir(env = process.env) {
  if (env && env.HARNESS_LEASE_DIR) return path.resolve(env.HARNESS_LEASE_DIR);
  return path.join(homeOf(env), '.harness', 'leases');
}

/**
 * The skill copy's root (the directory holding runtime/, templates/ and SKILL.md) for a module's
 * import.meta.url (or a plain path) inside runtime/ or templates/: the parent of the nearest
 * ancestor directory named one of those. null when there is none.
 */
export function skillRootFromUrl(url) {
  const s = url instanceof URL ? url.href : String(url ?? '');
  if (!s) return null;
  const file = s.startsWith('file:') ? fileURLToPath(s) : path.resolve(s);
  let dir = path.dirname(file);
  for (;;) {
    const up = path.dirname(dir);
    if (up === dir) return null;
    const name = path.basename(dir);
    if (name === 'runtime' || name === 'templates') return up;
    dir = up;
  }
}
