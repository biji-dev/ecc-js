// harness version (harness v14, slice S2). [M] mechanism (ships as-is).
/**
 *   harness version [--json]
 *
 * An installed copy (<runtimeDir>/INSTALLED.json present):
 *   HARNESS <v> skill <skillVersion> plugin <pluginVersion|-> sha <sha8|-> node <node|-> dir <runtimeDir>
 * where <v> is the runtimeDir's basename and the plugin, sha and node come from INSTALLED.json. A source
 * copy: `HARNESS source skill <skillVersion> dir <runtimeDir>`. skillVersion is SKILL.md's. Then
 * `CURRENT <v>` when $HARNESS_HOME/runtime/current is a link, else `CURRENT none`. --json prints one
 * object {harness, skill, plugin, sha, node, dir, current} (null for what is not known).
 * exit: 0; 2 usage.
 */
import fs from 'node:fs';
import path from 'node:path';
import { parseCommandArgs, usageExit } from '../install/args.mjs';
import { INSTALLED, skillVersion } from '../install/copy.mjs';
import { currentLink } from '../lib/paths.mjs';

const USAGE = 'usage: harness version [--json]';
const FLAGS = { json: 'boolean' };

const str = (x) => (typeof x === 'string' && x ? x : null);

/** INSTALLED.json as an object; {} when unreadable; null when there is none (a source copy). */
function readInstalled(runtimeDir) {
  try {
    const doc = JSON.parse(fs.readFileSync(path.join(runtimeDir, INSTALLED), 'utf8'));
    return doc && typeof doc === 'object' && !Array.isArray(doc) ? doc : {};
  } catch (err) {
    return err && err.code === 'ENOENT' ? null : {};
  }
}

/** The basename of the `current` link's target, or null when it is not a link. */
function current(home) {
  const link = currentLink(home);
  try {
    if (!fs.lstatSync(link).isSymbolicLink()) return null;
    return path.basename(fs.readlinkSync(link));
  } catch {
    return null;
  }
}

export async function run(argv, ctx) {
  const parsed = parseCommandArgs(argv, { flags: FLAGS, usage: USAGE });
  const early = usageExit('version', USAGE, parsed);
  if (early !== null) return early;
  const dir = ctx.runtimeDir;
  const installed = readInstalled(dir);
  let skill = null;
  try {
    skill = skillVersion(dir);
  } catch {
    skill = installed && Number.isInteger(installed.skillVersion) ? installed.skillVersion : null;
  }
  const sha = installed ? str(installed.sha) : null;
  const info = {
    harness: installed ? path.basename(dir) : 'source',
    skill,
    plugin: installed ? str(installed.pluginVersion) : null,
    sha: sha ? sha.slice(0, 8) : null,
    node: installed ? str(installed.node) : null,
    dir,
    current: current(ctx.home),
  };
  if (parsed.values.json) {
    process.stdout.write(`${JSON.stringify(info)}\n`);
    return 0;
  }
  const d = (x) => (x === null || x === undefined ? '-' : String(x));
  const head = installed
    ? `HARNESS ${info.harness} skill ${d(skill)} plugin ${d(info.plugin)} sha ${d(info.sha)} node ${d(info.node)} dir ${dir}`
    : `HARNESS source skill ${d(skill)} dir ${dir}`;
  process.stdout.write(`${head}\nCURRENT ${info.current ?? 'none'}\n`);
  return 0;
}
