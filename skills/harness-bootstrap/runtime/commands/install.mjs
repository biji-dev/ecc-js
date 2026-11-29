// harness install (harness v14, slice S2). [M] mechanism (ships as-is).
/**
 *   harness install [--host <name>] [--hosts <list>] [--peers <name>=<ssh target>,...] [--from <skillDir>] [--dry-run]
 *
 * installs the skill copy at --from (default this runtime's root) as a runtime version under
 * $HARNESS_HOME and points `current` at it (runtime/install/index.mjs install()). Prints install()'s
 * lines, one per line on stdout, ending `INSTALLED <v> current`, and resolves to its code.
 * --hosts is a comma list of claude, codex, zcode (default: the hosts whose config dir exists). --peers names
 * the other hosts the weekly review reads over ssh, each with its ssh target (user@host or an ssh alias); they
 * are added to host.json's peers.
 * exit: 0 installed; 1 a step failed (`INSTALL FAIL <step> <why>`); 2 usage.
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseCommandArgs, parseHosts, usageExit } from '../install/args.mjs';
import { OWN_AGENTS } from '../install/copy.mjs';
import { parsePeers } from '../install/hostfile.mjs';
import { install } from '../install/index.mjs';

const USAGE = 'usage: harness install [--host <name>] [--hosts claude,codex,zcode] [--peers <name>=<ssh target>,...] [--from <skillDir>] [--dry-run]';
const FLAGS = { host: 'string', hosts: 'string', peers: 'string', from: 'string', 'dry-run': 'boolean' };

/** <skillDir>/../../agents when it holds the own agents, else null. */
function agentsDirOf(skillDir) {
  const dir = path.resolve(skillDir, '..', '..', 'agents');
  const has = (name) => {
    try { return fs.statSync(path.join(dir, `${name}.md`)).isFile(); } catch { return false; }
  };
  return OWN_AGENTS.some(has) ? dir : null;
}

/** `version` of <skillDir>/../../.claude-plugin/plugin.json, or null. */
function pluginVersionOf(skillDir) {
  try {
    const doc = JSON.parse(fs.readFileSync(path.resolve(skillDir, '..', '..', '.claude-plugin', 'plugin.json'), 'utf8'));
    return doc && typeof doc.version === 'string' && doc.version ? doc.version : null;
  } catch {
    return null;
  }
}

/** `git -C <skillDir> rev-parse HEAD` with no GIT_* variables and a 5 s timeout, or null. */
function shaOf(skillDir) {
  const env = {};
  for (const [k, v] of Object.entries(process.env)) if (!k.startsWith('GIT_')) env[k] = v;
  try {
    const r = spawnSync('git', ['-C', skillDir, 'rev-parse', 'HEAD'], { env, encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'] });
    const out = String(r.stdout ?? '').trim();
    return r.status === 0 && /^[0-9a-f]{40,64}$/.test(out) ? out : null;
  } catch {
    return null;
  }
}

export async function run(argv, ctx) {
  const parsed = parseCommandArgs(argv, { flags: FLAGS, usage: USAGE });
  const early = usageExit('install', USAGE, parsed);
  if (early !== null) return early;
  const { values } = parsed;
  const hosts = parseHosts(values.hosts);
  if (hosts.error) return usageExit('install', USAGE, { error: hosts.error });
  const peers = parsePeers(values.peers);
  if (peers.error) return usageExit('install', USAGE, { error: peers.error });
  const home = process.env.HOME || os.homedir();
  const skillDir = values.from ? path.resolve(values.from) : ctx.runtimeDir;
  const res = await install({
    home,
    harnessHome: ctx.home,
    skillDir,
    agentsDir: agentsDirOf(skillDir),
    hostFlag: values.host,
    peers: peers.peers,
    pluginVersion: pluginVersionOf(skillDir),
    sha: shaOf(skillDir),
    from: skillDir,
    hosts: hosts.hosts,
    dryRun: Boolean(values['dry-run']),
  });
  for (const line of res.lines) process.stdout.write(`${line}\n`);
  return res.code;
}
