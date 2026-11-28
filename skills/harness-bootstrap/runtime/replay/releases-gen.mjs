// harness replay: the release table's generator (harness v14, slice S3, C6, DEC-47, DEC-48, DEC-50). [M] mechanism (ships as-is).
/**
 *   node skills/harness-bootstrap/runtime/replay/releases-gen.mjs [--ref main] [--write]
 *
 * Run it in the ecc-js source repository only, from a full clone (not a shallow one) with the mainline
 * branch: it finds the repository from its own path (<root>/skills/harness-bootstrap/runtime/replay/),
 * and refuses with exit 2 when that is not the top of a git work tree whose <ref> holds
 * skills/harness-bootstrap/SKILL.md (an installed runtime copy, for one). The ref is --ref, else
 * refs/heads/main, else refs/remotes/origin/main (a CI checkout of a branch with fetch-depth 0 has main
 * only as origin/main). A shallow clone (`git rev-parse --is-shallow-repository` says true), or a ref
 * that does not resolve (the given --ref, or neither main nor origin/main), is refused with exit 2 and
 * one stderr line: `releases-gen: needs full history and main (shallow clone|no main or origin/main
 * ref)`. Regenerate after any change to the template core or a release:
 * `node skills/harness-bootstrap/runtime/replay/releases-gen.mjs --write`, then commit releases.json; a
 * fork test checks the file is what this prints.
 *
 * The release commits are `git log --first-parent --format=%H <ref> -- skills/harness-bootstrap/SKILL.md
 * <closure>`, the closure being the working tree's templates/scripts/lib/review-gate-core.mjs and every
 * file its relative imports name, recursively (readCore's walk on the working tree), so a commit that
 * changes only a module the core imports is read too. For each, the skill version is
 * SKILL.md's frontmatter `version:` at that commit (install/copy.mjs skillVersion); the core is that
 * commit's templates/scripts/lib/review-gate-core.mjs and every file its relative imports name,
 * recursively, from the same commit (readCore), written under a temp dir at their repository paths; it
 * runs in a cells child of its own (cells-child.mjs --release: HARNESS_BINDINGS off, the cells under
 * the matrix's injected bindings, as the replay's old side), detached, 120 s bound, its group killed. A
 * commit with no version, no core, or a child that fails is skipped and named on stderr. The working
 * tree's version (SKILL.md now, `newest`) gets one entry, from the working tree's template core, its
 * commits `["worktree"]`; a mainline commit of that version is replaced by it.
 *
 * Each version entry: `commits` (the sha8 of each commit read, newest first), `cores` (the sorted unique
 * sha256 hex of the core file's exact bytes at each), `masked` (the sorted unique closure.mjs
 * maskedClosure digest of each commit's closure, keys relative to templates/scripts/lib: the core's code
 * with each file's [B] regions masked, what replay's release-v<k> checks the old core against; a commit
 * whose [B] holds more than values has no digest, adds none, and stderr names it: `releases-gen: <sha8>
 * v<k>: its [B] holds more than values, no masked digest`), `maskedFiles` ({ <key>: the sorted unique
 * masked sha256 of that file over every commit of the version, an unreadable one too }, the files
 * replay's refusal names), `lists` (for each bound list name, the scalars FIX_LINES and NOTES among them, and each
 * `TRIGGERS:<key>`, the sorted unique rules.mjs listDigest of what the version shipped), and, for every
 * version but the newest, `cells` (the sorted unique rules.mjs cellDigest of each cell's key and its
 * rules.mjs words() text, over every commit of the version). The file is { about, newest, versions },
 * keys sorted, two-space JSON, one trailing newline: printed on stdout, or written to releases.json
 * beside this file with --write. stderr names each version's commits, each skip and, with --write, the
 * file's size. Nothing is written outside its temp dir but releases.json; the temp dir goes when it
 * ends, also on a SIGTERM or SIGINT (which kill the live child's group first).
 *
 * Each version keeps every distinct core its commits shipped (a follow-up release on the same version
 * adds its core's hash to `cores` and its cells to the union).
 *
 * exit: 0 done; 2 for a usage error, outside the source repository, a shallow clone or a ref that does
 * not resolve; 1 when `git log` fails or the working tree's core is absent or does not run (one line on
 * stderr).
 *
 *   readCore(root, ref) -> Promise<Map<repoPath, Buffer> | null>  (null: <ref> has no core)
 *   worktreeCore(root) -> the same from the working tree under root
 * Both are closure.mjs walkImports from CORE_REL; the newest entry's `masked` and `maskedFiles` come
 * from the working tree's closure.
 */
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { skillVersion } from '../install/copy.mjs';
import { replayEnv } from './child.mjs';
import { maskedClosure, walkImports } from './closure.mjs';
import { cellDigest, listDigest, words } from './rules.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SKILL_REL = 'skills/harness-bootstrap';
export const CORE_REL = `${SKILL_REL}/templates/scripts/lib/review-gate-core.mjs`;
// the directory the masked closure's keys are relative to: the core's own
const LIB_REL = path.posix.dirname(CORE_REL);
const ABOUT = 'generated by runtime/replay/releases-gen.mjs from the release commits; do not edit';
const USAGE = 'usage: node skills/harness-bootstrap/runtime/replay/releases-gen.mjs [--ref main] [--write]';
const TIMEOUT_MS = 120000;
const LIVE = new Set();

const killGroup = (pid) => {
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    // the group is gone
  }
};

/** A child in a group of its own, bounded and group-killed: { code, out: Buffer, err, timedOut }. */
function run(cmd, args, { cwd, env, timeoutMs = TIMEOUT_MS }) {
  return new Promise((resolve) => {
    const out = [];
    let err = '';
    let timedOut = false;
    const child = spawn(cmd, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
    if (child.pid) LIVE.add(child.pid);
    child.stdout.on('data', (b) => out.push(b));
    child.stderr.on('data', (b) => (err += b));
    const timer = setTimeout(() => {
      timedOut = true;
      killGroup(child.pid);
    }, timeoutMs);
    const done = (code) => {
      clearTimeout(timer);
      if (child.pid) {
        killGroup(child.pid);
        LIVE.delete(child.pid);
      }
      resolve({ code, out: Buffer.concat(out), err, timedOut });
    };
    child.on('error', (e) => {
      err += `${e.message}\n`;
      done(127);
    });
    child.on('close', (code) => done(code));
  });
}

const gitEnv = () => ({ PATH: process.env.PATH || '/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: os.devNull, HOME: os.tmpdir() });
const git = (root, args) => run('git', ['-C', root, ...args], { cwd: root, env: gitEnv() });

/** The core at `ref` and every file its relative imports name, recursively, from the same commit (closure.mjs walkImports); null when `ref` has no core. */
export function readCore(root, ref) {
  return walkImports(CORE_REL, async (p) => {
    const r = await git(root, ['show', `${ref}:${p}`]);
    return r.code === 0 ? r.out : null;
  });
}

/** The same walk on the working tree under `root`; null when it has no core. */
export function worktreeCore(root) {
  return walkImports(CORE_REL, async (p) => {
    try {
      return fs.readFileSync(path.join(root, p));
    } catch {
      return null;
    }
  });
}

const sha256 = (b) => createHash('sha256').update(b).digest('hex');

/** One core's cells child (--release mode): { bound, cells, outcomes, missing } or { error }. */
async function cellsOf(corePath, tmp) {
  const env = { ...replayEnv(tmp, path.resolve(HERE, '..', '..')).env, HARNESS_BINDINGS: 'off' };
  const r = await run(process.execPath, [path.join(HERE, 'cells-child.mjs'), '--release', corePath], { cwd: tmp, env });
  if (r.timedOut) return { error: 'timeout' };
  if (r.code !== 0) return { error: r.err.trim().split('\n')[0] || `exit ${r.code}` };
  try {
    const j = JSON.parse(r.out.toString('utf8'));
    const obj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
    return obj(j) && obj(j.bound) && obj(j.cells) && obj(j.outcomes) && obj(j.missing) ? j : { error: 'no cells' };
  } catch (e) {
    return { error: e.message };
  }
}

/** Adds one core's facts to its version's accumulator (`closure`: maskedClosure of its closure). */
function addRelease(acc, { commit, coreBytes, side, closure }) {
  acc.commits.push(commit);
  acc.cores.add(sha256(coreBytes));
  if (closure.digest !== null) acc.masked.add(closure.digest);
  for (const [key, sha] of Object.entries(closure.shas)) {
    if (!acc.maskedFiles[key]) acc.maskedFiles[key] = new Set();
    acc.maskedFiles[key].add(sha);
  }
  const add = (field, list) => {
    if (!acc.lists[field]) acc.lists[field] = new Set();
    acc.lists[field].add(listDigest(list));
  };
  for (const [name, list] of Object.entries(side.bound)) {
    if (name !== 'TRIGGERS') add(name, list);
    else for (const [key, l] of Object.entries(list)) add(`TRIGGERS:${key}`, l);
  }
  for (const [key, cell] of Object.entries(side.cells)) acc.cells.add(cellDigest(key, words(side.outcomes, cell)));
}

const sortedKeys = (o) => Object.fromEntries(Object.keys(o).sort().map((k) => [k, o[k]]));

/** The table's text from the accumulators (see the header). */
export function tableText(newest, accs) {
  const versions = {};
  for (const [v, a] of [...accs.entries()].sort((x, y) => x[0] - y[0])) {
    const lists = sortedKeys(Object.fromEntries(Object.entries(a.lists).map(([f, s]) => [f, [...s].sort()])));
    const maskedFiles = sortedKeys(Object.fromEntries(Object.entries(a.maskedFiles).map(([k, s]) => [k, [...s].sort()])));
    const e = { commits: a.commits, cores: [...a.cores].sort(), lists, masked: [...a.masked].sort(), maskedFiles };
    if (v < newest) e.cells = [...a.cells].sort();
    versions[String(v)] = sortedKeys(e);
  }
  return `${JSON.stringify({ about: ABOUT, newest, versions }, null, 2)}\n`;
}

function parse(argv) {
  const o = { ref: null, write: false };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--write') o.write = true;
    else if (argv[i] === '--ref' && argv[i + 1] && !argv[i + 1].startsWith('-')) {
      o.ref = argv[i + 1];
      i += 1;
    } else throw new Error(`unknown argument: ${argv[i]}`);
  }
  return o;
}

/**
 * The source repository's root and the resolved ref: { root, skill, ref }, or { why } when this file is
 * not in one at <root>/skills/harness-bootstrap/runtime/replay, or { history } when the clone is shallow
 * or the ref does not resolve (`ref` null: refs/heads/main, else refs/remotes/origin/main).
 */
async function sourceRoot(given) {
  const skill = path.resolve(HERE, '..', '..');
  const root = path.resolve(skill, '..', '..');
  if (path.basename(skill) !== 'harness-bootstrap' || path.basename(path.dirname(skill)) !== 'skills') return { why: `${HERE} is not under skills/harness-bootstrap` };
  const top = await git(root, ['rev-parse', '--show-toplevel']);
  if (top.code !== 0 || fs.realpathSync(top.out.toString('utf8').trim()) !== fs.realpathSync(root)) return { why: `${root} is not the top of a git work tree` };
  const shallow = await git(root, ['rev-parse', '--is-shallow-repository']);
  if (shallow.code === 0 && shallow.out.toString('utf8').trim() === 'true') return { history: 'shallow clone' };
  const resolves = async (r) => (await git(root, ['rev-parse', '--verify', '--quiet', `${r}^{commit}`])).code === 0;
  let ref = null;
  for (const r of given === null ? ['refs/heads/main', 'refs/remotes/origin/main'] : [given]) {
    if (await resolves(r)) {
      ref = r;
      break;
    }
  }
  if (ref === null) return { history: 'no main or origin/main ref' };
  const has = await git(root, ['cat-file', '-e', `${ref}:${SKILL_REL}/SKILL.md`]);
  if (has.code !== 0) return { why: `${ref} holds no ${SKILL_REL}/SKILL.md in ${root}` };
  return { root, skill, ref };
}

/** One release commit's facts, or a skip reason. */
async function readRelease(root, commit, tmp, newest) {
  const dir = path.join(tmp, commit.slice(0, 8));
  const skillMd = await git(root, ['show', `${commit}:${SKILL_REL}/SKILL.md`]);
  if (skillMd.code !== 0) return { skip: 'no SKILL.md' };
  fs.mkdirSync(path.join(dir, 'skill'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'skill', 'SKILL.md'), skillMd.out);
  let version;
  try {
    version = skillVersion(path.join(dir, 'skill'));
  } catch {
    return { skip: 'no integer version: in SKILL.md' };
  }
  if (version === newest) return { skip: `v${version}, replaced by the working tree` };
  const files = await readCore(root, commit);
  if (!files) return { skip: `v${version} has no review-gate core` };
  for (const [p, bytes] of files) {
    fs.mkdirSync(path.dirname(path.join(dir, 'tree', p)), { recursive: true });
    fs.writeFileSync(path.join(dir, 'tree', p), bytes);
  }
  const side = await cellsOf(path.join(dir, 'tree', CORE_REL), dir);
  if (side.error) return { skip: `v${version}: the cells child failed: ${side.error}` };
  return { version, coreBytes: files.get(CORE_REL), side, closure: maskedClosure(files, LIB_REL) };
}

/** Adds one release's facts to its version's accumulator; a closure with no masked digest is named on stderr. */
function addTo(accOf, version, commit, facts) {
  if (facts.closure.digest === null) process.stderr.write(`releases-gen: ${commit} v${version}: its [B] holds more than values, no masked digest\n`);
  addRelease(accOf(version), { commit, ...facts });
}

async function main(argv) {
  let o;
  try {
    o = parse(argv);
  } catch (e) {
    process.stderr.write(`releases-gen: ${e.message}\n${USAGE}\n`);
    return 2;
  }
  const src = await sourceRoot(o.ref);
  if (src.history) {
    process.stderr.write(`releases-gen: needs full history and main (${src.history})\n`);
    return 2;
  }
  if (!src.root) {
    process.stderr.write(`releases-gen: run it in the ecc-js source repository only: ${src.why}\n${USAGE}\n`);
    return 2;
  }
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-releases-')));
  const onSignal = (signal) => {
    for (const pid of LIVE) killGroup(pid);
    fs.rmSync(tmp, { recursive: true, force: true });
    process.kill(process.pid, signal);
  };
  process.once('SIGTERM', onSignal);
  process.once('SIGINT', onSignal);
  try {
    const newest = skillVersion(src.skill);
    // the log paths: SKILL.md and the working tree core's relative-import closure, so a commit that
    // changes only a module the core imports is a release commit too
    const closure = await worktreeCore(src.root);
    if (!closure) throw new Error(`the working tree has no ${CORE_REL}`);
    const log = await git(src.root, ['log', '--first-parent', '--format=%H', src.ref, '--', `${SKILL_REL}/SKILL.md`, ...closure.keys()]);
    if (log.code !== 0) throw new Error(`git log ${src.ref}: ${log.err.trim()}`);
    const accs = new Map();
    const accOf = (v) => {
      if (!accs.has(v)) accs.set(v, { commits: [], cores: new Set(), lists: {}, cells: new Set(), masked: new Set(), maskedFiles: {} });
      return accs.get(v);
    };
    for (const commit of log.out.toString('utf8').split('\n').filter(Boolean)) {
      const r = await readRelease(src.root, commit, tmp, newest);
      if (r.skip) process.stderr.write(`releases-gen: skipped ${commit.slice(0, 8)} (${r.skip})\n`);
      else addTo(accOf, r.version, commit.slice(0, 8), { coreBytes: r.coreBytes, side: r.side, closure: r.closure });
    }
    const core = path.join(src.skill, 'templates', 'scripts', 'lib', 'review-gate-core.mjs');
    const now = await cellsOf(core, tmp);
    if (now.error) throw new Error(`the working tree's core: the cells child failed: ${now.error}`);
    addTo(accOf, newest, 'worktree', { coreBytes: fs.readFileSync(core), side: now, closure: maskedClosure(closure, LIB_REL) });
    for (const [v, a] of [...accs.entries()].sort((x, y) => x[0] - y[0])) process.stderr.write(`releases-gen: v${v} ${a.commits.join(' ')}\n`);
    const text = tableText(newest, accs);
    if (!o.write) process.stdout.write(text);
    else {
      fs.writeFileSync(path.join(HERE, 'releases.json'), text);
      process.stderr.write(`releases-gen: wrote ${path.join(HERE, 'releases.json')} (${Buffer.byteLength(text)} bytes)\n`);
    }
    return 0;
  } catch (e) {
    process.stderr.write(`releases-gen: ${e.message}\n`);
    return 1;
  } finally {
    process.removeListener('SIGTERM', onSignal);
    process.removeListener('SIGINT', onSignal);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url))) {
  process.exitCode = await main(process.argv.slice(2));
}
