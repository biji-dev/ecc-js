// harness host (harness v14, slice S2). [M] mechanism (ships as-is).
/**
 *   harness host [--json]
 *
 * this host's name and models, from $HARNESS_HOME/host.json: `HOST <name>`, then one
 * `MODELS <agentHost> main=<model> bounded=<model>` line per entry of `models`, in key order.
 * --json prints the host.json object.
 * exit: 0; 1 host.json missing or invalid (`HOST none: run harness install --host <name>` on stderr); 2 usage.
 */
import { parseCommandArgs, usageExit } from '../install/args.mjs';
import { readHost, validateHost } from '../install/hostfile.mjs';

const USAGE = 'usage: harness host [--json]';
const FLAGS = { json: 'boolean' };

export async function run(argv, ctx) {
  const parsed = parseCommandArgs(argv, { flags: FLAGS, usage: USAGE });
  const early = usageExit('host', USAGE, parsed);
  if (early !== null) return early;
  let obj = null;
  try {
    obj = readHost(ctx.home);
  } catch {
    obj = null;
  }
  if (obj === null || validateHost(obj).length > 0) {
    process.stderr.write('HOST none: run harness install --host <name>\n');
    return 1;
  }
  if (parsed.values.json) {
    process.stdout.write(`${JSON.stringify(obj, null, 2)}\n`);
    return 0;
  }
  const lines = [`HOST ${obj.host}`];
  for (const [name, m] of Object.entries(obj.models)) lines.push(`MODELS ${name} main=${m.main.model} bounded=${m.bounded.model}`);
  process.stdout.write(`${lines.join('\n')}\n`);
  return 0;
}
