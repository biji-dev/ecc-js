// harness run (harness v14, slice S0). [M] mechanism (ships as-is).
/**
 *   harness run <script> [args...]
 *
 * spawns `node <runtimeDir>/templates/scripts/<script>.mjs args...` with cwd at the repository top
 * (ctx.top, else the cwd) and stdin, stdout and stderr passed through, and resolves to the child's
 * exit code (1 when a signal ended it). It never imports the script: several act only as the entry
 * script, and some run at import. While the child runs, SIGINT and SIGHUP (which a terminal sends to
 * the child as well) are ignored here, and SIGTERM is forwarded, so the child's code is the one seen.
 *
 * exit: the child's; 2 with one line on stderr for no script, a name that is not [a-z][a-z0-9-]*,
 * or a name with no templates/scripts/<script>.mjs. --help lists the scripts.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const NAME = /^[a-z][a-z0-9-]*$/;
const USAGE = 'usage: harness run <script> [args...]';

const scriptsDir = (ctx) => path.join(ctx.runtimeDir, 'templates', 'scripts');

function scripts(ctx) {
  try {
    return fs.readdirSync(scriptsDir(ctx)).filter((f) => f.endsWith('.mjs')).map((f) => f.slice(0, -4)).filter((n) => NAME.test(n)).sort();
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
  const file = path.join(scriptsDir(ctx), `${script}.mjs`);
  if (!fs.existsSync(file)) {
    process.stderr.write(`harness run: no script ${script} (templates/scripts/${script}.mjs is not in ${ctx.runtimeDir})\n`);
    return 2;
  }
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [file, ...args], { cwd: ctx.top || process.cwd(), stdio: 'inherit' });
    const ignore = () => {};
    const forward = () => child.kill('SIGTERM');
    process.on('SIGINT', ignore);
    process.on('SIGHUP', ignore);
    process.on('SIGTERM', forward);
    const done = (code) => {
      process.off('SIGINT', ignore);
      process.off('SIGHUP', ignore);
      process.off('SIGTERM', forward);
      resolve(code);
    };
    child.on('error', (e) => {
      process.stderr.write(`harness run: ${script}: ${e.message}\n`);
      done(1);
    });
    child.on('exit', (code, signal) => done(signal || code === null ? 1 : code));
  });
}
