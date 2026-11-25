// harness bindings (harness v14, slice S0). [M] mechanism (ships as-is).
/**
 *   harness bindings --check                 each problem, then BINDINGS OK <source> (0) or BINDINGS FAIL <n> (1)
 *   harness bindings --json                  the parsed .agents/harness.json, or null with no file
 *   harness bindings --sh <module> [NAME...] NAME='value' lines for `eval` in a shell template
 *
 * The file is the one loadBindings() picks (HARNESS_BINDINGS, HARNESS_BINDINGS_REF, else the
 * nearest .agents/harness.json up from cwd). --json and --sh write any problem to stderr and exit 1,
 * after their output; 2 is usage.
 */
import { bindingErrors, loadBindings, toShell } from '../lib/bindings.mjs';

const USAGE = 'usage: harness bindings --check | --json | --sh <module> [NAME...]';

/** The loader's errors, then any later bindingErrors() line it does not already hold. */
function problems(loaded) {
  const out = [...loaded.errors];
  for (const line of bindingErrors()) if (!out.includes(line)) out.push(line);
  return out;
}

function warn(lines) {
  for (const line of lines) process.stderr.write(`${line}\n`);
  return lines.length ? 1 : 0;
}

export async function run(argv, ctx) {
  const [flag, ...rest] = argv;
  const loaded = (ctx && ctx.bindings) || loadBindings();
  if (flag === '--help' || flag === '-h') {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  if (flag === '--check' && rest.length === 0) {
    const found = problems(loaded);
    for (const line of found) process.stdout.write(`${line}\n`);
    process.stdout.write(found.length ? `BINDINGS FAIL ${found.length}\n` : `BINDINGS OK ${loaded.source}\n`);
    return found.length ? 1 : 0;
  }
  if (flag === '--json' && rest.length === 0) {
    process.stdout.write(`${JSON.stringify(loaded.data, null, 2)}\n`);
    return warn(problems(loaded));
  }
  if (flag === '--sh' && rest.length > 0 && /^[a-z][a-z0-9.-]*$/.test(rest[0])) {
    const [module, ...names] = rest;
    process.stdout.write(toShell(module, names));
    return warn(problems(loaded));
  }
  process.stderr.write(`${USAGE}\n`);
  return 2;
}
