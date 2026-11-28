// harness uninstall (harness v14, slice S2). [M] mechanism (ships as-is).
/**
 *   harness uninstall [--hosts <list>] [--purge-runtime] [--dry-run]
 *
 * removes the host wiring, the schedule, the PATH link, the shim and the `current` link
 * (runtime/install/index.mjs uninstall()); the runtime versions stay unless --purge-runtime, and the
 * data under $HARNESS_HOME always stays. Prints its lines on stdout, ending `UNINSTALLED`.
 * exit: 0 done (a second run finds nothing); 1 a step failed (`UNINSTALL FAIL <step> <why>`); 2 usage.
 */
import os from 'node:os';
import { parseCommandArgs, parseHosts, usageExit } from '../install/args.mjs';
import { uninstall } from '../install/index.mjs';

const USAGE = 'usage: harness uninstall [--hosts claude,codex,zcode] [--purge-runtime] [--dry-run]';
const FLAGS = { hosts: 'string', 'purge-runtime': 'boolean', 'dry-run': 'boolean' };

export async function run(argv, ctx) {
  const parsed = parseCommandArgs(argv, { flags: FLAGS, usage: USAGE });
  const early = usageExit('uninstall', USAGE, parsed);
  if (early !== null) return early;
  const { values } = parsed;
  const hosts = parseHosts(values.hosts);
  if (hosts.error) return usageExit('uninstall', USAGE, { error: hosts.error });
  const res = await uninstall({
    home: process.env.HOME || os.homedir(),
    harnessHome: ctx.home,
    hosts: hosts.hosts,
    purgeRuntime: Boolean(values['purge-runtime']),
    dryRun: Boolean(values['dry-run']),
  });
  for (const line of res.lines) process.stdout.write(`${line}\n`);
  return res.code;
}
