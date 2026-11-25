// The runtime copy under $HARNESS_HOME/runtime/<v>: list the skill's files, hash them, copy them with
// the own agents, verify a copy, and move the `current` link. Every function takes harnessHome; none
// reads the user's home directory.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const OWN_AGENTS = ['claim-auditor', 'blast-radius-auditor', 'plan-conformance-auditor', 'implementer', 'crosscheck-auditor'];
export const INSTALLED = 'INSTALLED.json';
export const VERSION_DIR = /^(\d+)-([0-9a-f]{8})$/;

function byteOrder(a, b) {
  return Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

function excluded(name) {
  return name === 'node_modules' || name === '.DS_Store' || name.includes('.test.');
}

function walk(root, skipInstalled) {
  const out = [];
  const visit = (abs, rel) => {
    for (const d of fs.readdirSync(abs, { withFileTypes: true })) {
      if (excluded(d.name)) continue;
      const r = rel ? `${rel}/${d.name}` : d.name;
      const a = path.join(abs, d.name);
      if (d.isDirectory()) {
        if (d.name === 'tests') throw new Error(`runtime files: a directory is named tests: ${a}`);
        visit(a, r);
      } else if (d.isFile()) {
        if (skipInstalled && r === INSTALLED) continue;
        out.push(r);
      }
    }
  };
  visit(root, '');
  return out.sort(byteOrder);
}

/**
 * Every regular file under skillDir, relative with `/`, in byte order; no tests, node_modules or .DS_Store,
 * and no top-level INSTALLED.json, so an installed runtime used as the source copies to its own name.
 */
export function listRuntimeFiles(skillDir) {
  return walk(skillDir, true);
}

/** The integer `version:` of SKILL.md's frontmatter. */
export function skillVersion(skillDir) {
  const p = path.join(skillDir, 'SKILL.md');
  const text = fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');
  const fm = text.match(/^---\n([\s\S]*?)\n---(\n|$)/);
  if (!fm) throw new Error(`${p}: no frontmatter`);
  const m = fm[1].match(/^[ \t]*version:[ \t]*(\d+)[ \t]*$/m);
  if (!m) throw new Error(`${p}: no integer version: in the frontmatter`);
  return Number(m[1]);
}

function sha256hex(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

/** sha256 over `rel \0 sha256hex(bytes) \n` for each entry, in the given (sorted) order. */
export function contentHash(entries) {
  const h = crypto.createHash('sha256');
  for (const { rel, bytes } of entries) h.update(`${rel}\0${sha256hex(bytes)}\n`, 'utf8');
  return h.digest('hex');
}

export function versionName(version, hash) {
  return `${version}-${hash.slice(0, 8)}`;
}

function entryOf(src, rel) {
  const st = fs.statSync(src);
  return { rel, src, mode: st.mode & 0o7777, bytes: fs.readFileSync(src) };
}

function sortEntries(entries) {
  entries.sort((a, b) => byteOrder(a.rel, b.rel));
  for (let i = 1; i < entries.length; i += 1) {
    if (entries[i].rel === entries[i - 1].rel) throw new Error(`runtime files: ${entries[i].rel} appears twice`);
  }
  return entries;
}

function collect(skillDir, agentsDir) {
  const entries = listRuntimeFiles(skillDir).map(rel => entryOf(path.join(skillDir, ...rel.split('/')), rel));
  const carried = new Set(entries.map(e => e.rel));
  const missingAgents = [];
  for (const name of OWN_AGENTS) {
    // an installed runtime used as the source carries its agents: that copy wins, so <v> stays the same
    if (carried.has(`agents/${name}.md`)) continue;
    const src = agentsDir ? path.join(agentsDir, `${name}.md`) : null;
    let ok = false;
    try { ok = Boolean(src) && fs.statSync(src).isFile(); } catch { ok = false; }
    if (ok) entries.push(entryOf(src, `agents/${name}.md`));
    else missingAgents.push(name);
  }
  return { entries: sortEntries(entries), missingAgents };
}

function iso(now) {
  const d = now instanceof Date ? now : new Date(now === undefined ? Date.now() : now);
  if (Number.isNaN(d.getTime())) throw new Error(`invalid time: ${now}`);
  return d.toISOString();
}

function stamp(now) {
  return iso(now).replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
}

function freeName(dir, base) {
  let name = base;
  for (let i = 1; fs.existsSync(path.join(dir, name)); i += 1) name = `${base}-${i}`;
  return path.join(dir, name);
}

function writeFileAtomic(p, text, mode = 0o644) {
  const tmp = `${p}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, text, { mode });
  fs.chmodSync(tmp, mode);
  fs.renameSync(tmp, p);
}

function isDir(p) {
  try { return fs.lstatSync(p).isDirectory(); } catch { return false; }
}

/** Recompute the hash of a runtime dir (without INSTALLED.json) and compare it to the dir name's sha8. */
export function verifyRuntime(dir) {
  const v = path.basename(dir);
  const problems = [];
  const name = v.match(VERSION_DIR);
  if (!name) problems.push(`${v}: not a runtime version name (<skillVersion>-<sha8>)`);
  let installed = null;
  try {
    installed = JSON.parse(fs.readFileSync(path.join(dir, INSTALLED), 'utf8'));
  } catch (err) {
    problems.push(err.code === 'ENOENT' ? `${INSTALLED} missing` : `${INSTALLED} unreadable: ${err.message}`);
  }
  if (installed && name && installed.skillVersion !== Number(name[1])) {
    problems.push(`${INSTALLED} skillVersion ${installed.skillVersion} does not match the name ${v}`);
  }
  try {
    const entries = sortEntries(walk(dir, true).map(rel => entryOf(path.join(dir, ...rel.split('/')), rel)));
    const got = contentHash(entries).slice(0, 8);
    if (name && got !== name[2]) problems.push(`content hash ${got} does not match the name ${v}`);
  } catch (err) {
    problems.push(`cannot hash ${dir}: ${err.message}`);
  }
  return { ok: problems.length === 0, v, problems };
}

function reusable(dir) {
  return fs.existsSync(path.join(dir, INSTALLED)) && verifyRuntime(dir).ok;
}

/**
 * Copy skillDir (without tests) plus the own agents into $harnessHome/runtime/<v>, or reuse an intact copy.
 * Returns {v, dir, reused, missingAgents}.
 */
export function copyRuntime({ skillDir, agentsDir, harnessHome, pluginVersion = null, sha = null, from = null, node = null, now } = {}) {
  if (!skillDir) throw new Error('copyRuntime needs skillDir');
  if (!harnessHome) throw new Error('copyRuntime needs harnessHome');
  const { entries, missingAgents } = collect(skillDir, agentsDir);
  const version = skillVersion(skillDir);
  const v = versionName(version, contentHash(entries));
  const root = path.join(harnessHome, 'runtime');
  const dir = path.join(root, v);
  fs.mkdirSync(root, { recursive: true });
  if (fs.existsSync(dir)) {
    if (reusable(dir)) return { v, dir, reused: true, missingAgents };
    fs.renameSync(dir, freeName(root, `${v}.bad-${stamp(now)}`));
  }
  const tmp = path.join(root, `${v}.tmp-${process.pid}`);
  fs.rmSync(tmp, { recursive: true, force: true });
  try {
    for (const e of entries) {
      const dst = path.join(tmp, ...e.rel.split('/'));
      fs.mkdirSync(path.dirname(dst), { recursive: true });
      fs.writeFileSync(dst, e.bytes, { mode: e.mode });
      fs.chmodSync(dst, e.mode);
    }
    const installed = { skillVersion: version, pluginVersion, sha, from, at: iso(now), node };
    writeFileAtomic(path.join(tmp, INSTALLED), `${JSON.stringify(installed, null, 2)}\n`);
    try {
      fs.renameSync(tmp, dir);
    } catch (err) {
      // Another install of the same content won the rename: keep its copy when it is intact.
      if (!['ENOTEMPTY', 'EEXIST'].includes(err.code) || !reusable(dir)) throw err;
      fs.rmSync(tmp, { recursive: true, force: true });
      return { v, dir, reused: true, missingAgents };
    }
  } catch (err) {
    fs.rmSync(tmp, { recursive: true, force: true });
    throw err;
  }
  return { v, dir, reused: false, missingAgents };
}

/** Point $harnessHome/runtime/current at <v> with a relative link, swapped by rename. */
export function setCurrent(harnessHome, v) {
  if (!VERSION_DIR.test(String(v))) throw new Error(`not a runtime version name: ${v}`);
  const root = path.join(harnessHome, 'runtime');
  if (!isDir(path.join(root, v))) throw new Error(`no runtime ${v} under ${root}`);
  const link = path.join(root, 'current');
  const tmp = `${link}.tmp-${process.pid}`;
  fs.rmSync(tmp, { force: true });
  fs.symlinkSync(v, tmp);
  fs.renameSync(tmp, link);
  return { link, v };
}

/** The version `current` points at, or null. */
export function currentVersion(harnessHome) {
  try {
    return path.basename(fs.readlinkSync(path.join(harnessHome, 'runtime', 'current')));
  } catch (err) {
    if (err.code === 'ENOENT' || err.code === 'EINVAL') return null;
    throw err;
  }
}

/** The runtime versions that carry an INSTALLED.json, oldest `at` first. */
export function listVersions(harnessHome) {
  const root = path.join(harnessHome, 'runtime');
  let names = [];
  try { names = fs.readdirSync(root); } catch (err) { if (err.code === 'ENOENT') return []; throw err; }
  const found = [];
  for (const v of names) {
    if (!VERSION_DIR.test(v) || !isDir(path.join(root, v))) continue;
    let at;
    try { at = JSON.parse(fs.readFileSync(path.join(root, v, INSTALLED), 'utf8')).at; } catch { continue; }
    const t = Date.parse(at);
    found.push({ v, t: Number.isNaN(t) ? 0 : t });
  }
  found.sort((a, b) => a.t - b.t || byteOrder(a.v, b.v));
  return found.map(f => f.v);
}

/** The newest installed version before `current`, or null. */
export function previousVersion(harnessHome) {
  const cur = currentVersion(harnessHome);
  if (!cur) return null;
  const list = listVersions(harnessHome);
  const i = list.indexOf(cur);
  return i > 0 ? list[i - 1] : null;
}
