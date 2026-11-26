// harness doctor (harness v14, slice S2). [M] mechanism (ships as-is).
/**
 *   harness doctor [--hosts <list>] [--no-probe] [--json]
 *
 * the read-only health checks of this host's runtime (runtime/doctor.mjs). Prints one line per check
 * (`DOCTOR OK <check>`, `DOCTOR WARN <check> <why>`, `DOCTOR FAIL <check> <why>`) and ends with
 * `DOCTOR OK`, or with one `DOCTOR FAIL <check>` line per failure; a WARN never fails. --json prints one
 * object {ok, lines}. --no-probe skips the hook-noop timing probe. --hosts is a comma list of claude,
 * codex, zcode (default: the hosts whose config dir exists). Run inside a harness repository that this
 * host's repos.json lacks, it warns `repo-unregistered` (DEC-36).
 * exit: 0 ok; 1 a check failed; 2 usage.
 */
import os from 'node:os';
import { doctor } from '../doctor.mjs';
import { parseCommandArgs, parseHosts, usageExit } from '../install/args.mjs';

const USAGE = 'usage: harness doctor [--hosts claude,codex,zcode] [--no-probe] [--json]';
const FLAGS = { hosts: 'string', 'no-probe': 'boolean', json: 'boolean' };

export async function run(argv, ctx) {
  const parsed = parseCommandArgs(argv, { flags: FLAGS, usage: USAGE });
  const early = usageExit('doctor', USAGE, parsed);
  if (early !== null) return early;
  const { values } = parsed;
  const hosts = parseHosts(values.hosts);
  if (hosts.error) return usageExit('doctor', USAGE, { error: hosts.error });
  const res = await doctor({
    home: process.env.HOME || os.homedir(),
    harnessHome: ctx.home,
    hosts: hosts.hosts,
    probeHook: !values['no-probe'],
  });
  if (values.json) process.stdout.write(`${JSON.stringify({ ok: res.ok, lines: res.lines })}\n`);
  else for (const line of res.lines) process.stdout.write(`${line}\n`);
  return res.ok ? 0 : 1;
}
