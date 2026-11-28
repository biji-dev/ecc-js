// harness rollback (harness v14, slice S2). [M] mechanism (ships as-is).
/**
 *   harness rollback [--to <v>] [--dry-run]
 *
 * points `current` at --to (an installed, verified version) or, without it, at the version before
 * it (runtime/install/index.mjs rollback()). The shim needs no change. Prints its line on stdout:
 * `ROLLBACK <from> -> <to>`, `ROLLBACK NONE` or `ROLLBACK FAIL <why>`.
 * exit: 0 moved; 1 nothing to roll back to or a failure; 2 usage.
 */
import { parseCommandArgs, usageExit } from '../install/args.mjs';
import { rollback } from '../install/index.mjs';

const USAGE = 'usage: harness rollback [--to <v>] [--dry-run]';
const FLAGS = { to: 'string', 'dry-run': 'boolean' };

export async function run(argv, ctx) {
  const parsed = parseCommandArgs(argv, { flags: FLAGS, usage: USAGE });
  const early = usageExit('rollback', USAGE, parsed);
  if (early !== null) return early;
  const { values } = parsed;
  const res = rollback({ harnessHome: ctx.home, to: values.to, dryRun: Boolean(values['dry-run']) });
  for (const line of res.lines) process.stdout.write(`${line}\n`);
  return res.code;
}
