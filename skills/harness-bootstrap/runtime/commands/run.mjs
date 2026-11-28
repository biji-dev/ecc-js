// harness run (harness v14, slice S0). [M] mechanism (ships as-is).
/**
 *   harness run <script> [args...]
 *
 * spawns `node <runtimeDir>/templates/scripts/<script>.mjs args...` with cwd at the repository top
 * (ctx.top, else the cwd) and stdin, stdout and stderr passed through, and resolves to the child's
 * exit code (1 when a signal ended it). It never imports the script: several act only as the entry
 * script, and some run at import. While the child runs, SIGINT and SIGHUP (which a terminal sends to
 * the child as well) are ignored here, and SIGTERM is forwarded, so the child's code is the one seen.
 * The child gets the caller's NODE_* back from the shim's HARNESS_CALLER_NODE_* (callerNodeEnv, DEC-34),
 * and HARNESS_RUN_CWD, the caller's own directory: run-counted runs its command there, so a gate's
 * `cd <dir> && harness run run-counted …` counts the tests of <dir> as the v13 form did.
 *
 * One library CLI runs the same way: `harness run admission` is templates/scripts/lib/admission.mjs, the
 * machine and host-lease check run-gates runs before its gates, for a project script that waits for the
 * machine as run-gates does (LIB_CLIS).
 *
 * exit: the child's; 2 with one line on stderr for no script, a name that is not [a-z][a-z0-9-]*,
 * or a name with no templates/scripts/<script>.mjs (nor in LIB_CLIS). --help lists the scripts.
 */
import fs from 'node:fs';
import path from 'node:path';
import { callerNodeEnv, spawnFile } from '../lib/spawn.mjs';

const NAME = /^[a-z][a-z0-9-]*$/;
const USAGE = 'usage: harness run <script> [args...]';
/** Library files that are CLIs of their own, by the name harness run takes (relative to templates/scripts). */
const LIB_CLIS = { admission: 'lib/admission.mjs' };

const scriptsDir = (ctx) => path.join(ctx.runtimeDir, 'templates', 'scripts');

function scripts(ctx) {
  try {
    const top = fs.readdirSync(scriptsDir(ctx)).filter((f) => f.endsWith('.mjs')).map((f) => f.slice(0, -4)).filter((n) => NAME.test(n));
    const lib = Object.keys(LIB_CLIS).filter((n) => fs.existsSync(path.join(scriptsDir(ctx), LIB_CLIS[n])));
    return [...new Set([...top, ...lib])].sort();
  } catch {
    return [];
  }
}

export async function run(argv, ctx) {
  const [script, ...args] = argv;
  if (script === '--help' || script === '-h') {
    process.stdout.write(`${USAGE}\n\nscripts:\n${scripts(ctx).map((n) => `  ${n}\n`).join('')}`);
    return 0;
  }
  if (script === undefined || !NAME.test(script)) {
    process.stderr.write(script === undefined ? `harness run: ${USAGE}\n` : `harness run: not a script name: ${JSON.stringify(script)} (${USAGE})\n`);
    return 2;
  }
  const own = path.join(scriptsDir(ctx), `${script}.mjs`);
  const file = !fs.existsSync(own) && Object.hasOwn(LIB_CLIS, script) ? path.join(scriptsDir(ctx), LIB_CLIS[script]) : own;
  if (!fs.existsSync(file)) {
    process.stderr.write(`harness run: no script ${script} (templates/scripts/${script}.mjs is not in ${ctx.runtimeDir})\n`);
    return 2;
  }
  // The script runs product code (run-counted's test runner, a deploy list): the caller's NODE_* comes back (DEC-34).
  const env = { ...callerNodeEnv(), HARNESS_RUN_CWD: process.cwd() };
  return spawnFile(file, args, { cwd: ctx.top || process.cwd(), env, label: `harness run: ${script}` });
}
