// harness migrate (harness v14, slice S2). [M] mechanism (ships as-is).
/**
 *   harness migrate --dry-run|--apply|--check [--json] [--accept <file>]
 *
 * moves the repository holding cwd onto the host runtime (runtime/migrate/run.mjs runMigrate()).
 * Prints `MIGRATE <step> OK|DIFF|FAIL|SKIP ...` lines, then `MIGRATE READY` or `MIGRATE BLOCKED <reason>`
 * (C6). --json prints one object {mode, code, ready, lines, snapshotDir, checks} instead, where checks holds
 * each check child's whole output: {name, status, code, signal, stopped, stdout, stderr}. --accept <file>
 * (DEC-60, DEC-65; at most once) is replay's --accept file, a path from the cwd passed on absolute: --apply's
 * replay check reads it, and a file replay holds in force is copied to .agents/harness/migrate-accept.json;
 * --dry-run and --check run no replay and say so. A value that is not a regular file is exit 2.
 * exit: 0 READY; 1 BLOCKED; 2 usage.
 */
import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseCommandArgs, usageExit } from '../install/args.mjs';
import { oneLine } from '../migrate/bindings-plan.mjs';
import { MODES, runMigrate } from '../migrate/run.mjs';

const USAGE = 'usage: harness migrate --dry-run|--apply|--check [--json] [--accept <file>]';
const FLAGS = { 'dry-run': 'boolean', apply: 'boolean', check: 'boolean', json: 'boolean' };
// An argv value in an error stays on one line (oneLine); usageExit's own newline before the usage stays.
const escaped = (x) => (x.error === undefined ? x : { ...x, error: oneLine(x.error) });

/** The --accept value taken out of argv (the shared parser has no file flag) -> {accept: value|null, rest} or {error}. */
function takeAccept(argv) {
  let accept = null;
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
      if (value === undefined) return { error: "Option '--accept <file>' argument missing" };
      if (value.startsWith('-')) return { error: `Option '--accept <file>' argument is ambiguous: ${oneLine(value)}` };
      i += 1;
    } else if (a.startsWith('--accept=')) {
      value = a.slice('--accept='.length);
    } else {
      rest.push(a);
      continue;
    }
    if (accept !== null) return { error: "Option '--accept <file>' is given twice" };
    if (value === '') return { error: '--accept needs a file' };
    accept = value;
  }
  return { accept, rest };
}

/** Whether p is a regular file, links followed. */
function isFile(p) {
  try {
    return statSync(p).isFile();
  } catch {
    return false; // missing or unreadable: not a file here
  }
}

export async function run(argv, ctx) {
  const taken = takeAccept(argv);
  if (taken.error !== undefined) return usageExit('migrate', USAGE, escaped(taken));
  const parsed = parseCommandArgs(taken.rest, { flags: FLAGS, usage: USAGE });
  const early = usageExit('migrate', USAGE, escaped(parsed));
  if (early !== null) return early;
  const { values } = parsed;
  const modes = MODES.filter((m) => values[m]);
  if (modes.length !== 1) return usageExit('migrate', USAGE, { error: 'give exactly one of --dry-run, --apply, --check' });
  const acceptFile = taken.accept === null ? null : resolve(process.cwd(), taken.accept);
  if (acceptFile !== null && !isFile(acceptFile)) {
    process.stderr.write(`harness migrate: --accept ${oneLine(taken.accept)}: not a file\n`);
    return 2;
  }
  const r = await runMigrate({ mode: modes[0], acceptFile, cwd: process.cwd(), ctx });
  if (values.json) {
    const obj = { mode: r.mode, code: r.code, ready: r.ready, lines: r.lines, snapshotDir: r.snapshotDir, checks: r.checks };
    process.stdout.write(`${JSON.stringify(obj)}\n`);
  } else {
    for (const line of r.lines) process.stdout.write(`${line}\n`);
  }
  return r.code;
}
