// harness runtime: one hook wiring per host, in user settings (DEC-4), the Codex agent files (DEC-5)
// and Claude Code's EnterWorktree allow entry (W1.5). The installer calls wireAll, the uninstaller
// unwireAll, the doctor hookRows and isOurs. Every host file is planned (and refused on invalid JSON)
// before any file is written. wireAll keeps a record, `<harnessHome>/wired.json`, of what it added that
// the owner might also have had (the allow entry, a created hooks.json, ZCode's `hooks` key and the
// `enabled` value before the first wire); unwireAll removes only what that record says the harness added.
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { removeCodexAgents, writeCodexAgents } from './agents.mjs';
import { planClaude } from './claude.mjs';
import { planCodex } from './codex.mjs';
import { commitJson, hookRows, isOurs } from './settings-merge.mjs';
import { planZcode } from './zcode.mjs';

export { hookRows, isOurs };

const HOSTS = ['claude', 'codex', 'zcode'];
const PLANNERS = { claude: planClaude, codex: planCodex, zcode: planZcode };

/** {claude, codex, zcode}: true for each host whose config dir exists under `home`. */
export function detectHosts(home) {
  return {
    claude: existsSync(join(home, '.claude')),
    codex: existsSync(join(home, '.codex')),
    zcode: existsSync(join(home, '.zcode', 'cli')),
  };
}

function defaultModels(harnessHome) {
  try {
    return JSON.parse(readFileSync(join(harnessHome, 'host.json'), 'utf8')).models ?? null;
  } catch {
    return null;
  }
}

const recordPath = harnessHome => join(harnessHome, 'wired.json');

/** The record, or null when absent. An unreadable record refuses, naming the file. */
function readRecord(harnessHome) {
  const file = recordPath(harnessHome);
  if (!existsSync(file)) return null;
  try {
    const value = JSON.parse(readFileSync(file, 'utf8'));
    if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('not an object');
    return value;
  } catch (error) {
    throw new Error(`refusing to wire: ${file} is unreadable (${error.message}); nothing written`);
  }
}

function writeRecord(harnessHome, record) {
  mkdirSync(harnessHome, { recursive: true });
  const tmp = join(harnessHome, `.wired.json.tmp-${process.pid}`);
  writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`);
  renameSync(tmp, recordPath(harnessHome));
}

/** A later wire keeps the earlier true flags and the first `enabledBefore` and `hooksKeyBefore`. */
const FIRST_VALUE = ['enabledBefore', 'hooksKeyBefore'];
function mergeRecord(old, host, part) {
  const prev = old?.[host];
  if (!prev) return part;
  const out = { ...part };
  for (const [k, v] of Object.entries(prev)) {
    if (FIRST_VALUE.includes(k)) out[k] = v;
    else if (v === true) out[k] = true;
  }
  return out;
}

function run({ home, shim, hosts, dryRun, now, unwire, record }) {
  const chosen = hosts ? Object.fromEntries(HOSTS.map(h => [h, Boolean(hosts[h])])) : detectHosts(home);
  const lines = [];
  const backups = [];
  const tag = dryRun ? ' (dry run)' : '';
  // Plan every host first: an invalid file refuses the whole run before anything is written.
  const plans = HOSTS.filter(h => chosen[h]).map(h => PLANNERS[h]({ home, shim, unwire, record: record?.[h] }));
  for (const h of HOSTS.filter(x => !chosen[x])) lines.push(`WIRE ${h} SKIP not selected or not detected`);
  for (const plan of plans) {
    const res = commitJson({ ...plan, dryRun, now });
    if (res.backup) backups.push(res.backup);
    lines.push(`WIRE ${plan.host} added ${plan.added.length} removed ${plan.removed.length} unchanged ${plan.unchanged.length}${tag}`);
    if (dryRun) {
      for (const a of plan.added) lines.push(`WIRE ${plan.host} would add ${a}`);
      for (const r of plan.removed) lines.push(`WIRE ${plan.host} would remove ${r}`);
      if (res.changed) lines.push(`WIRE ${plan.host} would write ${plan.file}${plan.exists ? ' (with a backup)' : ''}`);
    }
    for (const note of plan.notes) lines.push(`WIRE ${plan.host} ${note}${tag}`);
  }
  return { chosen, plans, lines, backups };
}

/**
 * Wire the hook rows into each chosen host's user settings, write the Codex agents and the record.
 * Returns {lines, backups}; dryRun writes nothing.
 */
export function wireAll({ home = homedir(), harnessHome, shim, runtimeDir, hosts, models, dryRun = false, now } = {}) {
  const hh = harnessHome ?? join(home, '.agents', 'harness');
  const sh = shim ?? join(hh, 'bin', 'harness');
  const rd = runtimeDir ?? join(hh, 'runtime', 'current');
  const old = readRecord(hh);
  const out = run({ home, shim: sh, hosts, dryRun, now, unwire: false });
  if (out.chosen.codex) {
    const agentsSrcDir = join(rd, 'agents');
    const a = writeCodexAgents({ home, agentsSrcDir, models: models ?? defaultModels(hh), dryRun });
    if (!existsSync(agentsSrcDir)) out.lines.push(`WIRE agents SKIP no ${agentsSrcDir}`);
    out.lines.push(`WIRE agents written ${a.written.length} kept-foreign ${a.keptForeign.length}${dryRun ? ' (dry run)' : ''}`);
    for (const f of a.keptForeign) out.lines.push(`WIRE agents kept-foreign ${f}`);
  }
  const record = { schema: 1, ...(old ?? {}) };
  record.schema = 1;
  for (const plan of out.plans) record[plan.host] = mergeRecord(old, plan.host, plan.recordPart);
  if (!dryRun && !isDeepStrictEqual(record, old)) writeRecord(hh, record);
  return { lines: out.lines, backups: out.backups };
}

/**
 * Remove every hook row of ours and our generated Codex agents; the allow entry, a hooks.json and ZCode's
 * `enabled` and `hooks` only as the record says. Returns {lines, backups}.
 */
export function unwireAll({ home = homedir(), harnessHome, shim, hosts, dryRun = false, now } = {}) {
  const hh = harnessHome ?? (shim ? dirname(dirname(shim)) : join(home, '.agents', 'harness'));
  const record = readRecord(hh);
  const out = run({ home, shim, hosts, dryRun, now, unwire: true, record });
  if (!record) out.lines.push('WIRE record none: kept allow, files, zcode enabled');
  if (out.chosen.codex) {
    const a = removeCodexAgents({ home, dryRun });
    out.lines.push(`WIRE agents removed ${a.removed.length} kept-foreign ${a.keptForeign.length}${dryRun ? ' (dry run)' : ''}`);
  }
  if (record && !dryRun) {
    // The record goes with the unwire; hosts left out of this run keep their entries.
    const left = { ...record };
    for (const plan of out.plans) delete left[plan.host];
    if (HOSTS.some(h => left[h])) writeRecord(hh, left);
    else unlinkSync(recordPath(hh));
  }
  return { lines: out.lines, backups: out.backups };
}
