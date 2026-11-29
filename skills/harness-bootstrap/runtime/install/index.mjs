// harness runtime: the install, uninstall and rollback flows that the `harness install|uninstall|rollback`
// command wrappers call after GO. They compose install/{copy,shim,hostfile,registry}.mjs and wire/index.mjs.
// Every function takes `home` (and `harnessHome`, default `<home>/.agents/harness`); none reads the user's
// home directory. Install never writes Codex trust state (`<home>/.codex/.hook-trust`, DEC-19).
// The schedule (runtime/review/schedule.mjs, DEC-15) is imported from the runtime when it is there.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { unwireAll, wireAll } from '../wire/index.mjs';
import {
  INSTALLED, OWN_AGENTS, VERSION_DIR, contentHash, copyRuntime, currentVersion, listRuntimeFiles, listVersions,
  previousVersion, setCurrent, skillVersion, verifyRuntime, versionName,
} from './copy.mjs';
import { HOST_FILE, defaultModels, readHost, resolveHost, validateHost, writeHost } from './hostfile.mjs';
import { removeLegacyRetro } from './legacy-retro.mjs';
import { REGISTRY_FILE, readRegistry, upgradeRegistry } from './registry.mjs';
import { SHIM_HEADER, linkOnPath, onPath, shimText, writeShim } from './shim.mjs';

const SCHEDULE_REL = ['runtime', 'review', 'schedule.mjs'];

const isObject = x => x !== null && typeof x === 'object' && !Array.isArray(x);

function oneLine(err) {
  return String(err && err.message !== undefined ? err.message : err).replace(/\s+/g, ' ').trim();
}

function lstatOrNull(p) {
  try { return fs.lstatSync(p); } catch (err) { if (err.code === 'ENOENT') return null; throw err; }
}

function isFile(p) {
  try { return fs.statSync(p).isFile(); } catch { return false; }
}

function readTextOrNull(p) {
  try { return fs.readFileSync(p, 'utf8'); } catch (err) { if (err.code === 'ENOENT') return null; throw err; }
}

function byteOrder(a, b) {
  return Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

/** What copyRuntime would do, without writing: the same content gives the same <v>. */
function planRuntime({ skillDir, agentsDir, harnessHome }) {
  const entries = listRuntimeFiles(skillDir).map(rel => ({ rel, bytes: fs.readFileSync(path.join(skillDir, ...rel.split('/'))) }));
  const carried = new Set(entries.map(e => e.rel));
  const missingAgents = [];
  for (const name of OWN_AGENTS) {
    if (carried.has(`agents/${name}.md`)) continue; // carried by an installed runtime used as the source
    const src = agentsDir ? path.join(agentsDir, `${name}.md`) : null;
    if (src && isFile(src)) entries.push({ rel: `agents/${name}.md`, bytes: fs.readFileSync(src) });
    else missingAgents.push(name);
  }
  entries.sort((a, b) => byteOrder(a.rel, b.rel));
  const v = versionName(skillVersion(skillDir), contentHash(entries));
  const dir = path.join(harnessHome, 'runtime', v);
  const reused = fs.existsSync(path.join(dir, INSTALLED)) && verifyRuntime(dir).ok;
  return { v, dir, reused, missingAgents };
}

/** What linkOnPath would report, without writing. */
function planLink(home, shim) {
  const dir = path.join(home, '.local', 'bin');
  const p = path.join(dir, 'harness');
  const st = lstatOrNull(p);
  if (!st) return { path: p, status: 'would create' };
  if (!st.isSymbolicLink()) return { path: p, status: 'kept-foreign' };
  const target = path.resolve(dir, fs.readlinkSync(p));
  if (target === path.resolve(shim)) return { path: p, status: 'ok' };
  const text = /(^|\/)bin\/harness$/.test(target) ? readTextOrNull(target) : '';
  const ours = text === null || (typeof text === 'string' && text.split('\n', 3).includes(SHIM_HEADER));
  return { path: p, status: ours ? 'would replace' : 'kept-foreign' };
}

/** The schedule module at `file`, or null when it is not there. */
async function loadSchedule(file) {
  if (!isFile(file)) return null;
  return import(pathToFileURL(fs.realpathSync(file)).href);
}

/** The wire modules take a Date; copy and registry also take an ISO string or a number. */
function asDate(now) {
  if (now === undefined || now === null) return undefined;
  const d = now instanceof Date ? now : new Date(now);
  if (Number.isNaN(d.getTime())) throw new Error(`invalid time: ${now}`);
  return d;
}

function linesOf(res) {
  return res && Array.isArray(res.lines) ? res.lines.map(String) : [];
}

/**
 * Install the runtime from skillDir into harnessHome, point `current` at it, write the shim and its PATH
 * link, host.json, the schema 2 registry, the host wiring and the schedule. Stops at the first failure
 * (`INSTALL FAIL <step> <why>`, code 1). dryRun writes nothing. Returns {code, lines, v}. `node` is only
 * INSTALLED.json's record, which `harness version` prints; nothing reads it to choose or judge a node (DEC-75).
 */
export async function install({
  home, harnessHome, skillDir, agentsDir, hostFlag, peers, node = process.execPath, pluginVersion = null, sha = null,
  from = null, hosts, dryRun = false, now, platform, uid, run,
} = {}) {
  const lines = [];
  let v = null;
  const fail = (step, why) => {
    lines.push(`INSTALL FAIL ${step} ${oneLine(why)}`);
    return { code: 1, lines, v };
  };
  if (!home) return fail('args', 'home is required');
  if (!skillDir) return fail('args', 'skillDir is required');
  const hh = harnessHome ?? path.join(home, '.agents', 'harness');
  const shimPath = path.join(hh, 'bin', 'harness');
  const currentDir = path.join(hh, 'runtime', 'current');

  // 1. host
  let existing;
  let host;
  try {
    existing = readHost(hh);
    host = resolveHost({ flag: hostFlag, existing });
  } catch (err) {
    return fail('host', err);
  }
  lines.push(`INSTALL host ${host}`);

  // 2. runtime
  let rt;
  try {
    if (dryRun) {
      rt = planRuntime({ skillDir, agentsDir, harnessHome: hh });
      v = rt.v;
      lines.push(`INSTALL runtime ${rt.v} would ${rt.reused ? 'reuse' : 'copy'}`);
    } else {
      rt = copyRuntime({ skillDir, agentsDir, harnessHome: hh, pluginVersion, sha, from, node, now });
      v = rt.v;
      lines.push(`INSTALL runtime ${rt.v} ${rt.reused ? 'reused' : 'new'}`);
      const check = verifyRuntime(rt.dir);
      if (!check.ok) return fail('runtime', `${rt.v} does not verify: ${check.problems.join('; ')}`);
    }
  } catch (err) {
    return fail('runtime', err);
  }
  if (rt.missingAgents.length > 0) lines.push(`INSTALL agents missing ${rt.missingAgents.join(' ')}`);

  // 3. current
  try {
    const prev = currentVersion(hh);
    if (prev === v) lines.push(`INSTALL current ${v} (was ${prev})`);
    else if (dryRun) lines.push(`INSTALL current ${v} would set (was ${prev ?? 'none'})`);
    else {
      setCurrent(hh, v);
      lines.push(`INSTALL current ${v} (was ${prev ?? 'none'})`);
    }
  } catch (err) {
    return fail('current', err);
  }

  // 4. shim
  let shim = shimPath;
  try {
    // DEC-75: the shim bakes no node; it runs the node it finds at each call
    if (dryRun) {
      const st = lstatOrNull(shimPath);
      const same = readTextOrNull(shimPath) === shimText({ harnessHome: hh }) && st && (st.mode & 0o777) === 0o755;
      lines.push(`INSTALL shim ${shimPath} ${same ? 'unchanged' : 'would write'}`);
    } else {
      const r = writeShim({ harnessHome: hh });
      shim = r.path;
      lines.push(`INSTALL shim ${r.path} ${r.changed ? 'written' : 'unchanged'}`);
    }
  } catch (err) {
    return fail('shim', err);
  }

  // 5. path
  try {
    const r = dryRun ? planLink(home, shim) : linkOnPath({ home, shim });
    lines.push(`INSTALL path ${r.status} ${r.path}`);
    if (!onPath(home, process.env.PATH)) lines.push(`INSTALL path NOTE add ${path.join(home, '.local', 'bin')} to PATH`);
  } catch (err) {
    return fail('path', err);
  }

  // 6. host file
  let models;
  try {
    models = existing?.models ?? defaultModels(skillDir);
    const hostPath = path.join(hh, HOST_FILE);
    const want = { ...(isObject(existing) ? existing : {}), schema: 1, host, models };
    // --peers adds to (or re-points) the peers host.json already names
    if (isObject(peers) && Object.keys(peers).length > 0) want.peers = { ...(isObject(want.peers) ? want.peers : {}), ...peers };
    const errors = validateHost(want);
    if (errors.length > 0) return fail('hostfile', `host.json not valid: ${errors.join('; ')}`);
    if (isObject(existing) && isDeepStrictEqual(existing, want)) lines.push(`INSTALL hostfile ${hostPath} unchanged`);
    else if (dryRun) lines.push(`INSTALL hostfile ${hostPath} would write`);
    else lines.push(`INSTALL hostfile ${writeHost(hh, { host, models, peers: want.peers }).path} written`);
  } catch (err) {
    return fail('hostfile', err);
  }

  // 7. registry
  try {
    if (dryRun) {
      const reg = readRegistry(hh);
      lines.push(reg
        ? `INSTALL registry would bring ${path.join(hh, REGISTRY_FILE)} to schema 2 (now schema ${reg.schema}, ${reg.repos.length} entries)`
        : 'REGISTRY NONE');
    } else {
      lines.push(...upgradeRegistry({ harnessHome: hh, host, now }).lines);
    }
  } catch (err) {
    return fail('registry', err);
  }

  // 8. wiring
  try {
    lines.push(...wireAll({ home, harnessHome: hh, shim, runtimeDir: currentDir, hosts, models, dryRun, now: asDate(now) }).lines);
  } catch (err) {
    return fail('wire', err);
  }

  // 9. schedule: the installed runtime's module; a dry run reads the one it would install.
  const scheduleRoot = !dryRun ? currentDir : (fs.existsSync(rt.dir) ? rt.dir : skillDir);
  const scheduleFile = path.join(scheduleRoot, ...SCHEDULE_REL);
  let scheduled = false;
  try {
    const mod = await loadSchedule(scheduleFile);
    if (!mod) {
      lines.push('INSTALL schedule SKIP not built');
    } else {
      if (typeof mod.installSchedule !== 'function') throw new Error(`${scheduleFile} exports no installSchedule`);
      const out = linesOf(await mod.installSchedule({ home, harnessHome: hh, host, shim, dryRun }));
      lines.push(...out);
      // DEC-29: the old job goes only once the review schedule is really in place, never after its SKIP or FAIL
      scheduled = !out.some((l) => /^(SKIP|FAIL)\b/.test(l));
    }
  } catch (err) {
    return fail('schedule', err);
  }

  // 10. the old retro-weekly schedule (DEC-29), only once the review schedule is in place.
  if (!scheduled) {
    lines.push('INSTALL legacy-retro SKIP the review schedule is not installed');
  } else {
    try {
      lines.push(...linesOf(removeLegacyRetro({ home, harnessHome: hh, platform, uid, dryRun, now, run })));
    } catch (err) {
      return fail('legacy-retro', err);
    }
  }

  lines.push(`INSTALLED ${v} current${dryRun ? ' (dry run)' : ''}`);
  return { code: 0, lines, v };
}

/**
 * Undo the host wiring, the schedule, the PATH link, the shim and the `current` link. Runtime dirs stay
 * unless purgeRuntime; data (host.json, repos.json*, daily/, weekly/, check/, guard-log/, migrate/, ...)
 * always stays. Returns {code, lines}; a second run finds nothing to remove.
 */
export async function uninstall({ home, harnessHome, hosts, purgeRuntime = false, dryRun = false, now } = {}) {
  const lines = [];
  const fail = (step, why) => {
    lines.push(`UNINSTALL FAIL ${step} ${oneLine(why)}`);
    return { code: 1, lines };
  };
  if (!home) return fail('args', 'home is required');
  const hh = harnessHome ?? path.join(home, '.agents', 'harness');
  const shim = path.join(hh, 'bin', 'harness');
  const runtimeRoot = path.join(hh, 'runtime');
  const currentLink = path.join(runtimeRoot, 'current');
  const did = verb => (dryRun ? `would ${verb}` : `${verb}d`);

  // wiring (wired.json goes with it)
  try {
    lines.push(...unwireAll({ home, harnessHome: hh, shim, hosts, dryRun, now: asDate(now) }).lines);
  } catch (err) {
    return fail('wire', err);
  }

  // schedule, while `current` still points at the runtime that installed it
  const scheduleFile = path.join(currentLink, ...SCHEDULE_REL);
  try {
    const mod = await loadSchedule(scheduleFile);
    if (!mod) {
      lines.push('UNINSTALL schedule SKIP not built');
    } else {
      if (typeof mod.removeSchedule !== 'function') throw new Error(`${scheduleFile} exports no removeSchedule`);
      let host = null;
      try { host = readHost(hh)?.host ?? null; } catch { host = null; }
      lines.push(...linesOf(await mod.removeSchedule({ home, harnessHome: hh, host, shim, dryRun })));
    }
  } catch (err) {
    return fail('schedule', err);
  }

  try {
    // the PATH link, only when it points at this shim
    const link = path.join(home, '.local', 'bin', 'harness');
    const ls = lstatOrNull(link);
    if (!ls) {
      lines.push(`UNINSTALL path none ${link}`);
    } else if (ls.isSymbolicLink() && path.resolve(path.dirname(link), fs.readlinkSync(link)) === path.resolve(shim)) {
      if (!dryRun) fs.unlinkSync(link);
      lines.push(`UNINSTALL path ${did('remove')} ${link}`);
    } else {
      lines.push(`UNINSTALL path kept-foreign ${link}`);
    }

    // the shim, only when it is ours
    const ss = lstatOrNull(shim);
    if (!ss) {
      lines.push(`UNINSTALL shim none ${shim}`);
    } else if (ss.isFile() && (readTextOrNull(shim) ?? '').split('\n', 3).includes(SHIM_HEADER)) {
      if (!dryRun) fs.unlinkSync(shim);
      lines.push(`UNINSTALL shim ${did('remove')} ${shim}`);
    } else {
      lines.push(`UNINSTALL shim kept-foreign ${shim}`);
    }

    // the current link
    const cs = lstatOrNull(currentLink);
    if (!cs) {
      lines.push(`UNINSTALL current none ${currentLink}`);
    } else if (cs.isSymbolicLink()) {
      const was = currentVersion(hh);
      if (!dryRun) fs.unlinkSync(currentLink);
      lines.push(`UNINSTALL current ${did('remove')} (was ${was ?? 'none'})`);
    } else {
      lines.push(`UNINSTALL current kept-foreign ${currentLink}`);
    }

    // runtime dirs
    let names = [];
    try { names = fs.readdirSync(runtimeRoot); } catch (err) { if (err.code !== 'ENOENT') throw err; }
    const versions = names.filter(n => VERSION_DIR.test(n) && lstatOrNull(path.join(runtimeRoot, n))?.isDirectory()).sort(byteOrder);
    if (versions.length === 0) {
      lines.push('UNINSTALL runtime none');
    } else if (purgeRuntime) {
      for (const n of versions) {
        if (!dryRun) fs.rmSync(path.join(runtimeRoot, n), { recursive: true, force: true });
        lines.push(`UNINSTALL runtime ${did('remove')} ${n}`);
      }
    } else {
      lines.push(`UNINSTALL runtime kept ${versions.join(' ')}`);
    }
  } catch (err) {
    return fail('files', err);
  }

  lines.push(`UNINSTALL data kept ${hh}`);
  lines.push(`UNINSTALLED${dryRun ? ' (dry run)' : ''}`);
  return { code: 0, lines };
}

/**
 * Move `current` to `to` (an installed, verified version) or, without `to`, to the version before it.
 * The shim needs no change: it runs `current`. Returns {code, lines}.
 */
export function rollback({ harnessHome, to, dryRun = false } = {}) {
  const fail = why => ({ code: 1, lines: [`ROLLBACK FAIL ${oneLine(why)}`] });
  if (!harnessHome) return fail('harnessHome is required');
  try {
    const from = currentVersion(harnessHome);
    let target;
    if (to !== undefined && to !== null && to !== '') {
      if (!listVersions(harnessHome).includes(to)) return fail(`${to} is not an installed version`);
      const check = verifyRuntime(path.join(harnessHome, 'runtime', to));
      if (!check.ok) return fail(`${to} does not verify: ${check.problems.join('; ')}`);
      target = to;
    } else {
      target = previousVersion(harnessHome);
      if (!target) return { code: 1, lines: ['ROLLBACK NONE'] };
    }
    if (!dryRun) setCurrent(harnessHome, target);
    return { code: 0, lines: [`ROLLBACK ${from ?? 'none'} -> ${target}${dryRun ? ' (dry run)' : ''}`] };
  } catch (err) {
    return fail(err);
  }
}
