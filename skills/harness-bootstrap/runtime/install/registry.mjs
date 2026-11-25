// $HARNESS_HOME/repos.json: schema 1 is {schema, repos: [{path, project, ...}]}; schema 2 adds `home`
// to each entry and keeps only the repositories whose home is this host (or unknown).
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
 * (null when unknown). Returns {lines, changed}; a second run changes nothing.
 */
export function upgradeRegistry({ harnessHome, host, readHome = readHomeOf, now } = {}) {
  if (!harnessHome) throw new Error('upgradeRegistry needs harnessHome');
  if (typeof host !== 'string' || !host) throw new Error('upgradeRegistry needs host');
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
  const p = path.join(harnessHome, REGISTRY_FILE);
  backup(p, now);
  const tmp = `${p}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`);
  fs.renameSync(tmp, p);
  return { lines, changed: true };
}
