// harness migrate (harness v14, slice S2). [M] mechanism (ships as-is).
/**
 *   harness migrate --dry-run|--apply|--check [--json] [--accept <key>[,<key>...]]...
 *
 * moves the repository holding cwd onto the host runtime (runtime/migrate/run.mjs runMigrate()).
 * Prints `MIGRATE <step> OK|DIFF|FAIL|SKIP ...` lines, then `MIGRATE READY` or `MIGRATE BLOCKED <reason>`
 * (C6). --json prints one object {mode, code, ready, lines, snapshotDir, checks} instead, where checks holds
 * each check child's whole output: {name, status, code, signal, stopped, stdout, stderr}. --accept takes an
 * unparsed binding's key (module.NAME) as accepted; it repeats, and each value may be a comma list.
 * exit: 0 READY; 1 BLOCKED; 2 usage.
 */
import { parseCommandArgs, splitList, usageExit } from '../install/args.mjs';
import { MODES, runMigrate } from '../migrate/run.mjs';

const USAGE = 'usage: harness migrate --dry-run|--apply|--check [--json] [--accept <key>[,<key>...]]';
const FLAGS = { 'dry-run': 'boolean', apply: 'boolean', check: 'boolean', json: 'boolean' };

/** --accept values taken out of argv (the shared parser has no repeatable flag) -> {accept, rest} or {error}. */
function takeAccept(argv) {
  const accept = [];
  const rest = [];
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--') {
      rest.push(...argv.slice(i));
      break;
    }
    let value;
    if (a === '--accept') {
      value = argv[i + 1];
      if (value === undefined) return { error: "Option '--accept <value>' argument missing" };
      if (value.startsWith('-')) return { error: `Option '--accept <value>' argument is ambiguous: ${value}` };
      i += 1;
    } else if (a.startsWith('--accept=')) {
      value = a.slice('--accept='.length);
    } else {
      rest.push(a);
      continue;
    }
    const keys = splitList(value);
    if (keys.length === 0) return { error: '--accept needs a key, module.NAME' };
    accept.push(...keys);
  }
  return { accept, rest };
}

export async function run(argv, ctx) {
  const taken = takeAccept(argv);
  if (taken.error !== undefined) return usageExit('migrate', USAGE, taken);
  const parsed = parseCommandArgs(taken.rest, { flags: FLAGS, usage: USAGE });
  const early = usageExit('migrate', USAGE, parsed);
  if (early !== null) return early;
  const { values } = parsed;
  const modes = MODES.filter((m) => values[m]);
  if (modes.length !== 1) return usageExit('migrate', USAGE, { error: 'give exactly one of --dry-run, --apply, --check' });
  const r = await runMigrate({ mode: modes[0], accept: [...new Set(taken.accept)], cwd: process.cwd(), ctx });
  if (values.json) {
    const obj = { mode: r.mode, code: r.code, ready: r.ready, lines: r.lines, snapshotDir: r.snapshotDir, checks: r.checks };
    process.stdout.write(`${JSON.stringify(obj)}\n`);
  } else {
    for (const line of r.lines) process.stdout.write(`${line}\n`);
  }
  return r.code;
}
