// $HARNESS_HOME/host.json: {schema: 1, host: <name>, models: {...}, peers?: {<name>: <ssh target>}}, the
// per-host replacement for a repository's harness-models.json. `peers` names the other hosts the weekly review
// reads over ssh, each with the target ssh takes (`user@host` or an ssh config alias). Every function takes harnessHome; none reads the user's home directory.
import fs from 'node:fs';
import path from 'node:path';

export const HOST_NAME = /^[a-z][a-z0-9-]{0,31}$/;
export const HOST_FILE = 'host.json';
// an ssh target: a name or user@name, never an option (no leading -), no spaces
export const PEER_TARGET = /^[A-Za-z0-9_][A-Za-z0-9._-]*(@[A-Za-z0-9_][A-Za-z0-9._-]*)?$/;

function isObject(x) {
  return x !== null && typeof x === 'object' && !Array.isArray(x);
}

/** host.json as an object, or null when it does not exist; invalid JSON throws with the path. */
export function readHost(harnessHome) {
  const p = path.join(harnessHome, HOST_FILE);
  let text;
  try { text = fs.readFileSync(p, 'utf8'); } catch (err) { if (err.code === 'ENOENT') return null; throw err; }
  try {
    return JSON.parse(text);
  } catch (err) {
    throw new Error(`${p}: invalid JSON: ${err.message}`);
  }
}

/** The problems of a host.json object; [] when it is valid. */
export function validateHost(obj) {
  if (!isObject(obj)) return ['host.json is not an object'];
  const errors = [];
  if (obj.schema !== 1) errors.push(`schema must be 1, not ${JSON.stringify(obj.schema)}`);
  if (typeof obj.host !== 'string' || !HOST_NAME.test(obj.host)) {
    errors.push(`host must match ${HOST_NAME}, not ${JSON.stringify(obj.host)}`);
  }
  if (!isObject(obj.models)) {
    errors.push('models must be an object');
  } else {
    for (const [name, m] of Object.entries(obj.models)) {
      if (!isObject(m)) { errors.push(`models.${name} must be an object`); continue; }
      for (const role of ['main', 'bounded']) {
        if (!isObject(m[role]) || typeof m[role].model !== 'string' || !m[role].model) {
          errors.push(`models.${name}.${role}.model must be a string`);
        }
      }
      if (m.second !== undefined && typeof m.second !== 'string') errors.push(`models.${name}.second must be a string`);
    }
  }
  if (obj.peers !== undefined) {
    if (!isObject(obj.peers)) errors.push('peers must be an object');
    else {
      for (const [name, target] of Object.entries(obj.peers)) {
        if (!HOST_NAME.test(name)) errors.push(`peers: ${JSON.stringify(name)} must match ${HOST_NAME}`);
        if (typeof target !== 'string' || !PEER_TARGET.test(target)) errors.push(`peers.${name} must be an ssh target (name or user@name), not ${JSON.stringify(target)}`);
      }
    }
  }
  return errors;
}

/** `--peers <name>=<target>,...` -> {peers} or {error}. An empty text is no peers. */
export function parsePeers(text) {
  const peers = {};
  for (const part of String(text ?? '').split(',').map((x) => x.trim()).filter(Boolean)) {
    const at = part.indexOf('=');
    const name = at > 0 ? part.slice(0, at) : '';
    const target = at > 0 ? part.slice(at + 1) : '';
    if (!HOST_NAME.test(name) || !PEER_TARGET.test(target)) return { error: `--peers: ${JSON.stringify(part)} is not <name>=<ssh target>` };
    peers[name] = target;
  }
  return { peers };
}

/** Write host.json (schema 1, atomic), keeping the unknown keys of an existing file; `peers`, when given, replaces its peers. */
export function writeHost(harnessHome, { host, models, peers } = {}) {
  const existing = readHost(harnessHome);
  const base = isObject(existing) ? existing : {};
  const next = { ...base, schema: 1, host, models: models === undefined ? base.models : models };
  if (peers !== undefined) next.peers = peers;
  const ordered = { schema: next.schema, host: next.host, models: next.models, ...next };
  const errors = validateHost(ordered);
  if (errors.length) throw new Error(`host.json not written: ${errors.join('; ')}`);
  fs.mkdirSync(harnessHome, { recursive: true });
  const p = path.join(harnessHome, HOST_FILE);
  const tmp = `${p}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify(ordered, null, 2)}\n`);
  fs.renameSync(tmp, p);
  return { path: p, data: ordered };
}

/** The `hosts` object of the skill's templates/harness-models.json. */
export function defaultModels(skillDir) {
  const p = path.join(skillDir, 'templates', 'harness-models.json');
  const doc = JSON.parse(fs.readFileSync(p, 'utf8'));
  if (!isObject(doc) || !isObject(doc.hosts)) throw new Error(`${p}: no hosts object`);
  return doc.hosts;
}

/** A valid --host flag wins; else the existing host.json's host; else the first install needs a flag. */
export function resolveHost({ flag, existing } = {}) {
  if (flag !== undefined && flag !== null && flag !== '') {
    if (typeof flag !== 'string' || !HOST_NAME.test(flag)) {
      throw new Error(`invalid host name ${JSON.stringify(flag)}: it must match ${HOST_NAME}`);
    }
    return flag;
  }
  if (isObject(existing) && typeof existing.host === 'string' && HOST_NAME.test(existing.host)) return existing.host;
  throw new Error('first install needs --host <name>');
}
