// harness-bootstrap migrate: `harness migrate --apply`. It carries out the dry-run plan of 05a/05b: writes
// `.agents/harness.json`, moves the project's own git hooks aside (and, A1, writes a forwarder in .githooks for
// each hook git ran from the common dir's hooks), puts the v14 stubs in, removes the
// project-level hook entries, deletes the copies the runtime now provides and the manifest, adds the
// .gitignore daily line, creates docs/harness/upstream-notes.md when missing and rewrites standing grants.
// DEC-39: core.hooksPath at the own .githooks is written absolute (unset or relative: git reads a relative
// one from the directory a command runs in), an absolute one stays; under husky it stays husky's .husky/_ and
// each hook husky wraps calls its stub from .husky/<name>. Every file it touches is snapshotted outside the repository first (N9), and any failure restores that
// snapshot. Lines follow C6.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  chmodSync, linkSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, rmdirSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { oneLine } from './bindings-plan.mjs';
import { checklist } from './checklist.mjs';
import { addGitignore, editOwnHook, editSettings, rewriteGrants } from './edits.mjs';
import {
  MANIFEST_PATH, STUB_HOOKS, UPSTREAM_NOTES, UPSTREAM_NOTES_TEXT, dropLine, forwarderText, hooksPathKind, planGates,
} from './files-plan.mjs';
import { recordCreated, restoreSnapshot, takeSnapshot } from './snapshot.mjs';
import { walkImports } from '../replay/closure.mjs';

export const HARNESS_JSON = '.agents/harness.json';
// DEC-60: the --accept file replay held in force, copied into the repository for review
export const ACCEPT_COPY = '.agents/harness/migrate-accept.json';
const HOOKS_DIR = '.githooks';
const OLD_CORE = 'scripts/lib/review-gate-core.mjs';
const KEEP_DIRS = new Set([HOOKS_DIR, '.agents']);
const KIND = { '.claude/settings.json': 'claude', '.codex/hooks.json': 'codex', '.zcode/config.json': 'zcode' };

// C6 (B-4): one physical line, every line break and control character escaped (bindings-plan.mjs)
const one = oneLine;
const list = (v) => (Array.isArray(v) ? v : []);
const pad = (n) => String(n).padStart(2, '0');
const abs = (top, rel) => join(top, ...rel.split('/'));
const byteOrder = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b));

function dateOf(now) {
  const d = now instanceof Date ? now : new Date(now === undefined || now === null ? Date.now() : now);
  if (Number.isNaN(d.getTime())) throw new Error(`invalid time: ${now}`);
  return d;
}

/** YYYY-MM-DD of `now` in local time. */
const dayOf = (now) => {
  const d = dateOf(now);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

function lstatOf(file) {
  try {
    return lstatSync(file);
  } catch {
    return null;
  }
}

function readText(file) {
  try {
    return readFileSync(file, 'utf8');
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return null;
    throw error;
  }
}

/** Writes `rel` below `root` atomically at `mode`; realDirs first, so never through a linked parent. */
function writeAtomic(root, rel, text, mode) {
  realDirs(root, rel);
  const file = abs(root, rel);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, text);
  chmodSync(tmp, mode);
  renameSync(tmp, file);
}

/** Writes a new file `rel` atomically at `mode` (realDirs first); a file already at the path is never overwritten (it throws EEXIST). */
function writeNew(top, rel, text, mode) {
  realDirs(top, rel);
  const file = abs(top, rel);
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  writeFileSync(tmp, text);
  try {
    chmodSync(tmp, mode);
    linkSync(tmp, file);
  } finally {
    rmSync(tmp, { force: true });
  }
}

const modeOf = (file, fallback = 0o644) => {
  const st = lstatOf(file);
  return st ? st.mode & 0o7777 : fallback;
};

/** git -C top with the GIT_* environment dropped (as files-plan.mjs runs it). */
function git(top, args) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (!k.startsWith('GIT_') || /^GIT_CONFIG_(GLOBAL|NOSYSTEM|SYSTEM)$/.test(k) || k === 'GIT_CEILING_DIRECTORIES') env[k] = v;
  }
  const r = spawnSync('git', ['-C', top, ...args], {
    env, encoding: 'utf8', timeout: 30000, stdio: ['ignore', 'pipe', 'pipe'],
  });
  return { status: r.error ? null : r.status, stdout: r.stdout || '', stderr: (r.error && r.error.message) || r.stderr || '' };
}

function hooksPathOf(top) {
  const r = git(top, ['config', '--get', 'core.hooksPath']);
  if (r.status === 1) return { value: null };
  if (r.status !== 0) return { error: `git config failed: ${one(r.stderr.trim())}` };
  return { value: r.stdout.trim() || null };
}

/** The parent prefixes of `rel`, shortest first (for `a/b/c.json`: `a`, `a/b`); none for a path that is not a string. */
function prefixesOf(rel) {
  if (typeof rel !== 'string') return [];
  const parts = rel.split('/').slice(0, -1);
  return parts.map((_, i) => parts.slice(0, i + 1).join('/'));
}

/** Whether `rel` exists below top and is not a directory (lstat: a symlink is not one). */
const notDir = (top, rel) => {
  const st = lstatOf(abs(top, rel));
  return Boolean(st) && !st.isDirectory();
};

/** Each parent prefix of `rel` that exists is a directory (lstat: a symlink is not one); a missing one is fine. */
function realDirs(top, rel) {
  for (const prefix of prefixesOf(rel)) {
    if (notDir(top, prefix)) throw new Error(`${prefix} is not a directory`);
  }
}

/**
 * Removes `rel`'s parent directories while they are empty, up to top; never top, .githooks or .agents. Each
 * one goes only while it and every prefix of it is a directory (lstat): at a link it stops, nothing removed.
 */
function pruneEmpty(top, rel) {
  const parts = rel.split('/').slice(0, -1);
  while (parts.length) {
    const d = parts.join('/');
    if (KEEP_DIRS.has(d)) return;
    try {
      if (![...prefixesOf(d), d].every((p) => lstatOf(abs(top, p))?.isDirectory())) return;
      if (readdirSync(abs(top, d)).length) return;
      rmdirSync(abs(top, d));
    } catch {
      return;
    }
    parts.pop();
  }
}

/** Whether the file at rel exists and no longer holds the bytes whose sha256 is `was`. */
function replaced(top, rel, was) {
  const st = lstatOf(abs(top, rel));
  if (!st || !st.isFile()) return false;
  return createHash('sha256').update(readFileSync(abs(top, rel))).digest('hex') !== was;
}

/** Unlinks the file `rel` (realDirs first, so never through a linked parent); false when it is missing. */
function removeFile(top, rel) {
  realDirs(top, rel);
  const st = lstatOf(abs(top, rel));
  if (!st) return false;
  if (st.isDirectory()) throw new Error(`${rel} is a directory`);
  unlinkSync(abs(top, rel));
  return true;
}

// DEC-66, DEC-67: what the plan bound by hand, left unread or found with no name in the old [B] regions;
// --check (check.mjs) reads every snapshot's copy
export const REFUSED_RECORD = 'bindings-refused.json';
const lineOr = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const byKey = (a, b) => byteOrder(`${a.module}.${a.name}`, `${b.module}.${b.name}`);

// a value as JSON (undefined reads as null)
const jsonOf = (v) => (v === undefined ? null : JSON.parse(JSON.stringify(v)));

/**
 * The record of the plan's refused bindings: handBound (each with v14's default, which --check's bindingTaken
 * reads) and unread by module.NAME, lines by path then line.
 */
function refusedRecord(bindings) {
  return {
    schema: 1,
    handBound: list(bindings.handBound)
      .map((x) => ({ module: x.module, name: x.name, field: x.field, default: jsonOf(x.default), path: x.path, line: lineOr(x.line) })).sort(byKey),
    unread: list(bindings.unread).map((x) => ({ module: x.module, name: x.name, path: x.path, line: lineOr(x.line) })).sort(byKey),
    lines: list(bindings.localLines).map((x) => ({ path: x.path, line: lineOr(x.line) }))
      .sort((a, b) => byteOrder(a.path, b.path) || (a.line ?? 0) - (b.line ?? 0)),
  };
}

/** Runs one check; a throw is a FAIL. Lines not in C6 form are prefixed with `MIGRATE <name> <status>`. */
/** DEC-90: the old review-gate core and every file its relative imports name, in top (none when it is absent). */
async function oldCoreClosure(top) {
  const read = (p) => {
    const st = lstatOf(abs(top, p));
    return st && st.isFile() ? readFileSync(abs(top, p)) : null;
  };
  const files = await walkImports(OLD_CORE, read);
  return files ? [...files.keys()] : [];
}

async function runCheck(c, ctx) {
  let r;
  try {
    r = await c.run(ctx);
  } catch (error) {
    r = { status: 'FAIL', lines: [`threw: ${error && error.message}`] };
  }
  const status = r && ['OK', 'DIFF', 'FAIL', 'SKIP'].includes(r.status) ? r.status : 'FAIL';
  const raw = list(r && r.lines);
  const lines = raw.length
    ? raw.map((l) => (/^MIGRATE /.test(l) ? one(l) : `MIGRATE ${c.name} ${status} ${one(l)}`))
    : [`MIGRATE ${c.name} ${status}${r && r.status === status ? '' : ` unknown status ${one(JSON.stringify(r && r.status))}`}`];
  // replay's verdict on an --accept file (run.mjs replaySummary), kept for the copy after the checks
  return r && r.accept && typeof r.accept === 'object' ? { status, lines, accept: r.accept } : { status, lines };
}

/**
 * Applies a ready migrate plan to the repository at `top`.
 * plan = {manifest, bindings, files, ready}; checks and afterChecks = [{name, run({top, oldDir})}];
 * writeStubs({top}) -> {lines, created}. acceptFile (an absolute path or null) is replay's --accept file: when
 * a check's result carries accept.given, it is copied to ACCEPT_COPY if in force (DEC-60). -> {code, lines, snapshotDir}
 * Every returned line is one physical line (oneLine), whichever step produced it.
 */
export async function applyMigration(args = {}) {
  const r = await applyLines(args);
  return { ...r, lines: r.lines.map(oneLine) };
}

/** applyMigration's steps; its lines go through oneLine at the export. */
async function applyLines({
  top, harnessHome, project, plan, now = new Date(), writeStubs, checks = [], afterChecks = [], runtimeDir = null, acceptFile = null,
} = {}) {
  const lines = [];
  const blocked = (why, snapshotDir = null) => {
    lines.push(`MIGRATE BLOCKED ${one(why)}`);
    return { code: 1, lines, snapshotDir };
  };
  const files = (plan && plan.files) || {};
  const bindings = (plan && plan.bindings) || {};

  // 1. prechecks: nothing is written when one fails
  if (!plan || plan.ready !== true) return blocked('the plan is not ready: run harness migrate --dry-run');
  if (typeof writeStubs !== 'function') return blocked('no stubs writer');
  if (!bindings.harnessJson || typeof bindings.harnessJson !== 'object') return blocked('the plan has no harness.json');
  const st = git(top, ['status', '--porcelain', '--untracked-files=no']);
  if (st.status !== 0) return blocked(`git status failed: ${one(st.stderr.trim())}`);
  if (st.stdout.trim()) return blocked(`uncommitted changes to tracked files: ${one(st.stdout.trim().split('\n')[0].trim())}`);
  // apply writes below .agents and .githooks: a link or a file there (lstat) blocks; a missing one is fine
  for (const d of ['.agents', HOOKS_DIR]) {
    const ds = lstatOf(abs(top, d));
    if (ds && !ds.isDirectory()) return blocked(`${d} is not a directory: migrate writes below it and never through a link`);
  }
  // every repository path apply writes, deletes or prunes (the snapshot's, the stubs, the upstream notes when
  // step 10b creates them; the accept copy is 4b's): the first parent prefix in byte order that exists and is
  // not a directory blocks
  const settings = files.settings || {};
  const removeFiles = [...new Set(list(settings.remove).map((e) => e.file))].sort(byteOrder);
  const ownHooks = list(files.ownHooks);
  const grantFiles = new Map();
  for (const g of list(files.grants)) {
    if (g.action !== 'REWRITE') continue;
    if (!grantFiles.has(g.file)) grantFiles.set(g.file, []);
    grantFiles.get(g.file).push({ line: g.line, text: g.text });
  }
  const provided = list(files.provided);
  // DEC-38: the listed tests of a deleted copy go with it
  const deletedTests = list(files.deletedTests).map((d) => d.path);
  const repoPaths = [
    // a carried hook (A1) stays where it is: only its forwarder is written, a created path
    MANIFEST_PATH, ...provided, ...deletedTests, ...ownHooks.filter((h) => !h.carry).map((h) => h.path),
    ...ownHooks.filter((h) => h.movesTo && !h.carry).map((h) => h.movesTo),
    ...removeFiles, '.gitignore', ...grantFiles.keys(), HARNESS_JSON,
  ];
  // B-5: step 10b's own test; an existing notes file (lstat follows a linked parent) is never written
  const notesPaths = lstatOf(abs(top, UPSTREAM_NOTES)) === null ? [UPSTREAM_NOTES] : [];
  const prefixes = new Set([...repoPaths, ...STUB_HOOKS.map((n) => `${HOOKS_DIR}/${n}`), ...notesPaths].flatMap(prefixesOf));
  const linkedPrefix = [...prefixes].sort(byteOrder).find((p) => notDir(top, p));
  if (linkedPrefix !== undefined) return blocked(`${linkedPrefix} is not a directory: migrate writes below it and never through a link`);
  const hp = hooksPathOf(top);
  if (hp.error) return blocked(hp.error);
  // DEC-39: unset, the own .githooks (written absolute or relative) or husky's .husky/_, as the plan saw it
  const kind = hooksPathKind(top, hp.value);
  if (kind.why) return blocked(kind.why);
  if ((kind.kind === 'husky') !== Boolean(files.husky)) return blocked('core.hooksPath changed since the plan: run harness migrate --dry-run');
  const settingsFiles = [...new Set([...list(settings.remove), ...list(settings.keep)].map((e) => e.file))].sort(byteOrder);
  for (const f of settingsFiles) {
    const text = readText(abs(top, f));
    if (text === null) return blocked(`settings file missing: ${f}`);
    try {
      JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
    } catch {
      return blocked(`invalid JSON ${f}`);
    }
  }
  // F-2 (DEC-33): a carried gate that runs a copy this apply deletes runs the runtime's script instead;
  // DEC-37: a harness self-test gate (or part) is dropped (DEC-38: the plan's selfTests). run.mjs rewrites
  // the plan already, so this is a no-op there; a plan built without it is fixed here.
  let harnessJson = bindings.harnessJson;
  if (Array.isArray(harnessJson.gates)) {
    const selfTests = Array.isArray(files.selfTests) ? files.selfTests : null;
    const g = planGates(harnessJson.gates, list(files.provided), runtimeDir || join(harnessHome, 'runtime', 'current'), top, selfTests, list(files.deletedTests).map((d) => d.path));
    if (g.blocked.length) return blocked(g.blocked[0]);
    if (g.fails.length) return blocked(`gate ${g.fails[0]}`);
    if (g.rewrites.length || g.drops.length) {
      harnessJson = { ...harnessJson, gates: g.gates };
      for (const r of g.rewrites) lines.push(`MIGRATE gates REWRITE ${one(r.gate)} ${one(r.from)} -> ${one(r.to)}`);
      for (const d of g.drops) lines.push(dropLine(d));
    }
  }

  // 2. snapshot. DEC-90: the replay loads the old core from the snapshot, so it holds every file the core
  // imports (an install's own helper among them), each only read and written back on a restore
  const snapPaths = [...repoPaths, ...(await oldCoreClosure(top)), ...(acceptFile !== null ? [ACCEPT_COPY] : [])];
  let snap;
  try {
    snap = takeSnapshot({ top, harnessHome, project, paths: snapPaths, now });
  } catch (error) {
    return blocked(`snapshot failed: ${error && error.message}`);
  }
  const dir = snap.dir;
  const inSnap = new Set(snap.index.files.map((f) => f.path));
  lines.push(`MIGRATE snapshot OK ${dir} ${snap.index.files.length} files`);
  const createdPaths = new Set();
  const created = (paths) => {
    for (const p of paths) createdPaths.add(p);
    return recordCreated(dir, paths);
  };
  let setHooksPath = false;
  let accepted = []; // the REPLAY DIFF lines an --accept file in force accepted, for the checklist

  const undo = (why) => {
    const r = restoreSnapshot({ dir, top });
    lines.push(...r.lines);
    if (setHooksPath && hp.value === null) {
      const u = git(top, ['config', '--unset', 'core.hooksPath']);
      lines.push(u.status === 0 ? 'MIGRATE hooks OK core.hooksPath unset again' : `MIGRATE hooks FAIL core.hooksPath unset: ${one(u.stderr.trim())}`);
    } else if (setHooksPath) {
      // the relative value apply rewrote goes back as written
      const u = git(top, ['config', 'core.hooksPath', hp.value]);
      lines.push(u.status === 0 ? `MIGRATE hooks OK core.hooksPath ${one(hp.value)} again` : `MIGRATE hooks FAIL core.hooksPath ${one(hp.value)}: ${one(u.stderr.trim())}`);
    }
    return blocked(r.ok ? `${why}; restored ${dir}` : `${why}; restore failed, the snapshot is at ${dir}`, dir);
  };

  try {
    // 3. harness.json
    const hj = abs(top, HARNESS_JSON);
    realDirs(top, HARNESS_JSON); // never written through a linked directory
    if (!inSnap.has(HARNESS_JSON)) created([HARNESS_JSON]);
    writeAtomic(top, HARNESS_JSON, `${JSON.stringify(harnessJson, null, 2)}\n`, modeOf(hj));
    lines.push(`MIGRATE bindings OK wrote ${HARNESS_JSON}`);

    // 4. checks: DIFF or FAIL restores
    const oldDir = join(dir, 'old');
    let verdict = null;
    for (const c of list(checks)) {
      const r = await runCheck(c, { top, oldDir });
      lines.push(...r.lines);
      if (r.status === 'DIFF' || r.status === 'FAIL') {
        const res = restoreSnapshot({ dir, top });
        lines.push(...res.lines);
        return blocked(c.name, dir);
      }
      if (r.accept && r.accept.given) verdict = r.accept;
    }

    // 4b. DEC-60: the --accept file replay held in force is copied byte for byte (a created path, or a
    // snapshot file when one was there), so the repository keeps what was accepted
    if (acceptFile !== null && verdict !== null) {
      if (verdict.inForce) {
        realDirs(top, ACCEPT_COPY);
        const bytes = readFileSync(acceptFile);
        if (!inSnap.has(ACCEPT_COPY)) created([ACCEPT_COPY]);
        writeAtomic(top, ACCEPT_COPY, bytes, 0o644);
        accepted = list(verdict.accepted);
        lines.push(`MIGRATE accept OK copied ${one(acceptFile)} to ${ACCEPT_COPY} (${accepted.length} accepted)`);
      } else {
        lines.push(`MIGRATE accept SKIP not in force (${one(verdict.why)})`);
      }
    }

    // 5. own hooks at a stub path move to <name>.local
    const date = dayOf(now);
    for (const h of ownHooks) {
      if (!h.husky || !h.stubPath) continue;
      // DEC-39 (c): a stub hook husky runs calls its stub; one husky wraps and the project lacks is written
      const file = abs(top, h.path);
      const runs = h.stubCall ? `, runs ${h.stubCall.split(' ')[0]}` : '';
      if (h.create && h.replacesCopy) {
        // DEC-41 (F-33): a harness copy at the path is never edited; the stub call takes its place (the snapshot holds it)
        if (!inSnap.has(h.path) || !lstatOf(file)?.isFile()) throw new Error(`husky hook ${h.path}: the harness copy changed since the plan`);
        const r = editOwnHook('', { stubCall: h.stubCall, date });
        if (!r.ok) throw new Error(`husky hook ${h.path}: ${r.why}`);
        writeAtomic(top, h.path, r.text, 0o755);
        lines.push(`MIGRATE hooks OK ${h.name} replaced ${h.path} (a harness copy)${runs}`);
        continue;
      }
      if (h.create) {
        if (lstatOf(file)) throw new Error(`husky hook ${h.path} appeared since the plan, never overwritten`);
        const r = editOwnHook('', { stubCall: h.stubCall, date });
        if (!r.ok) throw new Error(`husky hook ${h.path}: ${r.why}`);
        created([h.path]);
        writeAtomic(top, h.path, r.text, 0o755);
        lines.push(`MIGRATE hooks OK ${h.name} created ${h.path}${runs}`);
        continue;
      }
      if (!h.stubCall && !list(h.fullSuite).length && !list(h.guardCalls).length) continue;
      const text = readText(file);
      if (text === null) throw new Error(`husky hook ${h.path} is gone`);
      const r = editOwnHook(text, { fullSuite: list(h.fullSuite), guardCalls: list(h.guardCalls), stubCall: h.stubCall, date });
      if (!r.ok) {
        lines.push(`MIGRATE hooks DIFF ${h.path} left for the judgment half: ${one(r.why)}`);
        continue;
      }
      writeAtomic(top, h.path, r.text, modeOf(file, 0o755));
      lines.push(`MIGRATE hooks OK ${h.name} edited ${h.path}${runs}`);
    }
    for (const h of ownHooks) {
      if (h.husky || h.carry || !h.stubPath || !h.movesTo) continue;
      const src = abs(top, h.path);
      const text = readText(src);
      if (text === null) throw new Error(`own hook ${h.path} is gone`);
      const r = editOwnHook(text, { fullSuite: list(h.fullSuite), guardCalls: list(h.guardCalls), date });
      // F-1: never over an owner's file (the plan blocks this; a file that appeared since is refused here)
      if (lstatOf(abs(top, h.movesTo)) && !createdPaths.has(h.movesTo)) throw new Error(`own hook ${h.path}: ${h.movesTo} exists, never overwritten`);
      if (!inSnap.has(h.movesTo)) created([h.movesTo]);
      writeAtomic(top, h.movesTo, r.ok ? r.text : text, modeOf(src, 0o755));
      if (!r.ok) lines.push(`MIGRATE hooks DIFF ${h.path} T2 left for the judgment half: ${one(r.why)}`);
      removeFile(top, h.path);
      lines.push(`MIGRATE hooks CARRY ${h.name} ${h.path} -> ${h.movesTo}${r.ok && r.changed ? `, ${r.replaced.length} lines neutralized` : ''}`);
    }
    // A1 (DEC-53, DEC-56): each hook git ran from the common dir's hooks gets its forwarder, written new at
    // 0755 and never over a file; the created set takes it, so a restore removes it
    for (const h of ownHooks) {
      if (!h.carry || !h.movesTo) continue;
      const file = abs(top, h.movesTo);
      const exists = `own hook ${h.path}: ${h.movesTo} exists, never overwritten`;
      if (lstatOf(file)) throw new Error(exists);
      try {
        writeNew(top, h.movesTo, forwarderText(h.name), 0o755);
      } catch (error) {
        throw error && error.code === 'EEXIST' ? new Error(exists) : error;
      }
      try {
        created([h.movesTo]);
      } catch (error) {
        removeFile(top, h.movesTo);
        throw error;
      }
      lines.push(`MIGRATE hooks CARRY ${h.name} ${h.path} -> ${h.movesTo}`);
    }

    // 6. stubs, and core.hooksPath. A provided copy at a stub path (an older install's guard hook) goes
    // first: the stubs writer refuses any file that is not a stub, and the snapshot holds the copy.
    for (const p of provided) if (STUB_HOOKS.some((n) => p === `${HOOKS_DIR}/${n}`)) removeFile(top, p);
    const stubPaths = STUB_HOOKS.map((n) => `${HOOKS_DIR}/${n}`).filter((p) => !inSnap.has(p) && !lstatOf(abs(top, p)));
    if (stubPaths.length) created(stubPaths); // a writer that throws half way leaves nothing behind
    realDirs(top, `${HOOKS_DIR}/pre-commit`); // writeStubs runs synchronously to its end
    const stubs = await writeStubs({ top });
    const stubCreated = list(stubs && stubs.created);
    for (const l of list(stubs && stubs.lines)) lines.push(one(l));
    if (stubCreated.length) created(stubCreated);
    // unset or a relative own .githooks: written absolute, so git run from any directory (inside .git
    // too) finds the stubs; an absolute one and husky's stay as written
    const relativeOwn = kind.kind === 'githooks' && kind.relative === true;
    if (kind.kind === 'unset' || relativeOwn) {
      const absHooks = join(realpathSync(top), HOOKS_DIR);
      const r = git(top, ['config', 'core.hooksPath', absHooks]);
      if (r.status !== 0) throw new Error(`git config core.hooksPath ${absHooks}: ${one(r.stderr.trim())}`);
      setHooksPath = true;
      lines.push(relativeOwn ? `MIGRATE hooks REWRITE core.hooksPath -> ${absHooks}` : `MIGRATE hooks OK core.hooksPath ${absHooks}`);
    }

    // 7. settings: the project-level hook entries of ours go
    for (const f of removeFiles) {
      const file = abs(top, f);
      const text = readText(file);
      if (text === null) throw new Error(`settings file ${f} is gone`);
      const r = editSettings(text, { kind: KIND[f], top });
      if (r.changed) writeAtomic(top, f, r.text, modeOf(file));
      lines.push(`MIGRATE settings OK ${f} removed ${r.removed.length}`);
    }

    // 8. the provided copies, then the directories they leave empty. A copy at a stub path that the stubs
    // writer replaced (listed as created, or no longer the snapshot's bytes) is the stub now and stays, and
    // so does a husky hook that replaced a copy (DEC-41, F-33).
    const shaOf = new Map(snap.index.files.map((f) => [f.path, f.sha256]));
    const isStubPath = (p) => STUB_HOOKS.some((n) => p === `${HOOKS_DIR}/${n}`);
    const keepStub = new Set([
      ...provided.filter((p) => isStubPath(p) && (stubCreated.includes(p) || replaced(top, p, shaOf.get(p)))),
      ...ownHooks.filter((h) => h.husky && h.replacesCopy).map((h) => h.path),
    ]);
    let deleted = 0;
    for (const p of provided) {
      if (keepStub.has(p)) continue;
      if (removeFile(top, p)) deleted += 1;
    }
    for (const p of deletedTests) if (removeFile(top, p)) deleted += 1;
    for (const p of provided) if (!keepStub.has(p)) pruneEmpty(top, p);
    for (const p of deletedTests) pruneEmpty(top, p);
    lines.push(`MIGRATE files OK deleted ${deleted}`);

    // 9. the manifest
    removeFile(top, MANIFEST_PATH);
    lines.push(`MIGRATE manifest OK deleted ${MANIFEST_PATH}`);

    // 10. .gitignore
    const gi = abs(top, '.gitignore');
    const giText = readText(gi);
    const g = addGitignore(giText === null ? '' : giText);
    if (g.changed) {
      if (giText === null) created(['.gitignore']);
      writeAtomic(top, '.gitignore', g.text, modeOf(gi));
      lines.push('MIGRATE gitignore OK added .agents/harness/daily/');
    } else {
      lines.push('MIGRATE gitignore OK present');
    }

    // 10b. the upstream notes file: created when missing, an existing one left as it is
    const notes = abs(top, UPSTREAM_NOTES);
    const notesSt = lstatOf(notes);
    if (notesSt === null) {
      realDirs(top, UPSTREAM_NOTES);
      created([UPSTREAM_NOTES]); // a restore removes it and the directories it leaves empty
      writeAtomic(top, UPSTREAM_NOTES, UPSTREAM_NOTES_TEXT, 0o644);
      lines.push(`MIGRATE files OK created ${UPSTREAM_NOTES}`);
    } else if (notesSt.isFile()) {
      lines.push('MIGRATE files OK upstream notes present');
    } else {
      throw new Error(`${UPSTREAM_NOTES} is not a regular file`);
    }

    // 11. grants
    for (const [f, items] of [...grantFiles].sort((a, b) => byteOrder(a[0], b[0]))) {
      const file = abs(top, f);
      const text = readText(file);
      if (text === null) throw new Error(`grant file ${f} is gone`);
      const r = rewriteGrants(text, { lines: items });
      if (r.changed) writeAtomic(top, f, r.text, modeOf(file));
      for (const n of r.rewritten) lines.push(`MIGRATE grants REWRITE ${f}:${n}`);
      for (const s of r.skipped) lines.push(`MIGRATE grants DIFF ${f}:${s.line} ${one(s.why)}`);
    }
  } catch (error) {
    return undo(`apply failed: ${one(error && error.message)}`);
  }

  // 12. after-checks: a FAIL or DIFF prints as a DIFF (OK and SKIP as they are), and nothing is restored
  for (const c of list(afterChecks)) {
    const r = await runCheck(c, { top, oldDir: join(dir, 'old') });
    if (r.status === 'OK' || r.status === 'SKIP') {
      lines.push(...r.lines);
      continue;
    }
    const own = `MIGRATE ${c.name} ${r.status}`;
    const out = r.lines.map((l) => (l === own || l.startsWith(`${own} `) ? `MIGRATE ${c.name} DIFF ${r.status}${l.slice(own.length)}` : l));
    if (!out.some((l) => l.startsWith(`MIGRATE ${c.name} DIFF`))) out.push(`MIGRATE ${c.name} DIFF ${r.status}`);
    lines.push(...out);
  }

  // 12b. DEC-66, DEC-67: the refused-bindings record beside the snapshot, for --check. It is outside the
  // repository, never a created path, and a restore never reads it; a failed write never undoes the apply.
  try {
    writeAtomic(dir, REFUSED_RECORD, `${JSON.stringify(refusedRecord(bindings), null, 2)}\n`, 0o644);
  } catch (error) {
    rmSync(`${join(dir, REFUSED_RECORD)}.tmp-${process.pid}`, { force: true });
    lines.push(`MIGRATE apply DIFF refused-bindings record not written: ${one(error && error.message)}`);
  }

  // 13. the judgment-half checklist
  lines.push(...checklist({ plan, top, snapshotDir: dir, runtimeDir: runtimeDir || join(harnessHome, 'runtime', 'current'), accepted }));
  lines.push('MIGRATE READY');
  return { code: 0, lines, snapshotDir: dir };
}
