// $HARNESS_HOME/repos.json: schema 1 is {schema, repos: [{path, project, ...}]}; schema 2 adds `home`
// to each entry and keeps only the repositories whose home is this host (or unknown). `harness migrate
// --apply` adds a repository's own entry (registerRepo, DEC-36).
// Every function takes harnessHome; none reads the user's home directory.
import fs from 'node:fs';
import path from 'node:path';

export const REGISTRY_FILE = 'repos.json';

/** repos.json as an object (schema 1 or 2), or null when it does not exist. */
export function readRegistry(harnessHome) {
  const p = path.join(harnessHome, REGISTRY_FILE);
  let text;
  try { text = fs.readFileSync(p, 'utf8'); } catch (err) { if (err.code === 'ENOENT') return null; throw err; }
  let doc;
  try { doc = JSON.parse(text); } catch (err) { throw new Error(`${p}: invalid JSON: ${err.message}`); }
  if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) throw new Error(`${p}: not an object`);
  if (doc.schema !== 1 && doc.schema !== 2) throw new Error(`${p}: unknown schema ${JSON.stringify(doc.schema)}`);
  if (!Array.isArray(doc.repos)) throw new Error(`${p}: repos is not an array`);
  return doc;
}

/** The `home` string of <repoPath>/.agents/harness.json, or null. */
export function readHomeOf(repoPath) {
  try {
    const doc = JSON.parse(fs.readFileSync(path.join(repoPath, '.agents', 'harness.json'), 'utf8'));
    return doc && typeof doc.home === 'string' ? doc.home : null;
  } catch {
    return null;
  }
}

const realOf = (p) => {
  try { return fs.realpathSync(p); } catch { return null; }
};

export const LOCK_WAIT_MS = 5000;
export const LOCK_STALE_MS = 60 * 1000;
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * The lock's owner: true when its pid runs (a stopped run too), false when that process is gone, null when the
 * lock names no pid (a run between its mkdir and its pid write, or one that died there).
 */
function ownerAlive(lock) {
  let pid;
  try { pid = Number(fs.readFileSync(path.join(lock, 'pid'), 'utf8').trim()); } catch { return null; }
  if (!Number.isInteger(pid) || pid <= 0) return null;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === 'EPERM';
  }
}

/**
 * F-20: every read-modify-write of repos.json runs under <harnessHome>/repos.json.lock (a directory: mkdir is
 * atomic; it holds the owner's pid), so two harness runs at once (two migrate --apply, an install) never drop
 * each other's entry. F-21: a lock is taken over only when its owner is gone, or when it names no pid and is
 * older than LOCK_STALE_MS; a live owner (a run stopped with Ctrl-Z too) is waited for. Held past `waitMs`:
 * throws, and nothing is written.
 */
function withRegistryLock(harnessHome, waitMs, fn) {
  fs.mkdirSync(harnessHome, { recursive: true });
  const lock = path.join(harnessHome, `${REGISTRY_FILE}.lock`);
  const deadline = Date.now() + waitMs;
  for (;;) {
    let made = false;
    try {
      fs.mkdirSync(lock);
      made = true;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
    }
    if (made) {
      try {
        fs.writeFileSync(path.join(lock, 'pid'), `${process.pid}\n`);
      } catch (err) {
        fs.rmSync(lock, { recursive: true, force: true });
        throw err;
      }
      break;
    }
    const alive = ownerAlive(lock);
    let age = 0;
    try { age = Date.now() - fs.statSync(lock).mtimeMs; } catch { /* released meanwhile: try again */ }
    if (alive === false || (alive === null && age > LOCK_STALE_MS)) {
      fs.rmSync(lock, { recursive: true, force: true });
      continue;
    }
    if (Date.now() >= deadline) {
      let owner = null;
      try { owner = fs.readFileSync(path.join(lock, 'pid'), 'utf8').trim(); } catch { /* none written */ }
      throw new Error(`${lock}: held by another run${owner ? ` (pid ${owner})` : ''}; retry when it ends, or remove the directory if no harness command runs`);
    }
    sleep(20);
  }
  try {
    return fn();
  } finally {
    fs.rmSync(lock, { recursive: true, force: true });
  }
}

function writeRegistry(harnessHome, doc) {
  const p = path.join(harnessHome, REGISTRY_FILE);
  const tmp = `${p}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify(doc, null, 2)}\n`);
  fs.renameSync(tmp, p);
}

/** The entry of `repos` whose path is `top`, compared by realpath (by the path itself when either is missing), or null. */
export function findRepoEntry(repos, top) {
  const real = realOf(top);
  for (const e of Array.isArray(repos) ? repos : []) {
    if (!e || typeof e.path !== 'string') continue;
    const r = realOf(e.path);
    if (real !== null ? r === real : e.path === top) return e;
  }
  return null;
}

/**
 * DEC-36: this repository's entry in a schema 2 repos.json. A repository homed on another host is never
 * registered here (SKIP); an entry already present with a home stays as it is (OK); one present with no home
 * (an upgrade found none: the repository had no harness.json yet) gets this one (SET); else ADD {path: top,
 * project, home}. SET and ADD are written (tmp and rename, read again under the registry lock) only when
 * `write` is set; a plan takes no lock. Every other entry and key is kept. A schema 1 or unreadable
 * repos.json, or a lock held past `lockWaitMs`, is a FAIL and nothing is written. `home` is harness.json's,
 * else this host.
 * -> {status: 'OK'} | {status: 'ADD' | 'SET', entry} | {status: 'SKIP' | 'FAIL', why}
 */
export function registerRepo({ harnessHome, top, project, home, host, write = false, lockWaitMs = LOCK_WAIT_MS } = {}) {
  if (!harnessHome || !top || !project) throw new Error('registerRepo needs harnessHome, top and project');
  if (typeof host !== 'string' || !host) throw new Error('registerRepo needs host');
  const h = typeof home === 'string' && home ? home : host;
  if (h !== host) return { status: 'SKIP', why: `home ${h} is not this host ${host}` };
  const decide = () => {
    let reg;
    try { reg = readRegistry(harnessHome); } catch (err) { return { status: 'FAIL', why: err.message }; }
    if (reg && reg.schema !== 2) return { status: 'FAIL', why: `${REGISTRY_FILE} is schema ${reg.schema}, not 2; run harness install` };
    const found = reg ? findRepoEntry(reg.repos, top) : null;
    if (found && typeof found.home === 'string' && found.home) return { status: 'OK' };
    if (found) {
      const entry = { ...found, home: h };
      return { status: 'SET', entry, next: { ...reg, repos: reg.repos.map((e) => (e === found ? entry : e)) } };
    }
    const entry = { path: top, project, home: h };
    return { status: 'ADD', entry, next: reg ? { ...reg, repos: [...reg.repos, entry] } : { schema: 2, repos: [entry] } };
  };
  if (!write) {
    const { next: _next, ...r } = decide();
    return r;
  }
  try {
    return withRegistryLock(harnessHome, lockWaitMs, () => {
      const { next, ...r } = decide();
      if (r.status === 'ADD' || r.status === 'SET') writeRegistry(harnessHome, next);
      return r;
    });
  } catch (err) {
    return { status: 'FAIL', why: err.message };
  }
}

function stamp(now) {
  const d = now instanceof Date ? now : new Date(now === undefined ? Date.now() : now);
  if (Number.isNaN(d.getTime())) throw new Error(`invalid time: ${now}`);
  return d.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
}

function backup(p, now) {
  const base = `${p}.bak-${stamp(now)}`;
  for (let i = 0; ; i += 1) {
    const dst = i === 0 ? base : `${base}-${i}`;
    try {
      fs.copyFileSync(p, dst, fs.constants.COPYFILE_EXCL);
      return dst;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
    }
  }
}

/**
 * Bring repos.json to schema 2 on this host: entries homed elsewhere are dropped, the others get `home`
 * (null when unknown). Returns {lines, changed}; a second run changes nothing. Runs under the registry lock
 * (F-20); a lock held past `lockWaitMs` throws.
 */
export function upgradeRegistry({ harnessHome, host, readHome = readHomeOf, now, lockWaitMs = LOCK_WAIT_MS } = {}) {
  if (!harnessHome) throw new Error('upgradeRegistry needs harnessHome');
  if (typeof host !== 'string' || !host) throw new Error('upgradeRegistry needs host');
  if (readRegistry(harnessHome) === null) return { lines: ['REGISTRY NONE'], changed: false };
  return withRegistryLock(harnessHome, lockWaitMs, () => upgradeLocked({ harnessHome, host, readHome, now }));
}

function upgradeLocked({ harnessHome, host, readHome, now }) {
  const reg = readRegistry(harnessHome);
  if (!reg) return { lines: ['REGISTRY NONE'], changed: false };
  const lines = [];
  const repos = [];
  for (const entry of reg.repos) {
    const label = entry && (entry.project || entry.path);
    // A readable harness.json wins; else the home already recorded (an unmounted or another host's path).
    const read = entry && typeof entry.path === 'string' ? readHome(entry.path) : null;
    const h = read ?? (entry && typeof entry.home === 'string' && entry.home ? entry.home : null);
    if (typeof h === 'string' && h !== host) {
      lines.push(`REGISTRY DROP ${label} home ${h}`);
      continue;
    }
    if (typeof h === 'string') {
      lines.push(`REGISTRY KEEP ${label} home ${h}`);
      repos.push({ ...entry, home: h });
    } else {
      lines.push(`REGISTRY UNKNOWN ${label}`);
      repos.push({ ...entry, home: null });
    }
  }
  const next = { ...reg, schema: 2, repos };
  if (JSON.stringify(next) === JSON.stringify(reg)) return { lines, changed: false };
  backup(path.join(harnessHome, REGISTRY_FILE), now);
  writeRegistry(harnessHome, next);
  return { lines, changed: true };
}
