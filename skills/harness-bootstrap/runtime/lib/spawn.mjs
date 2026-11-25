// The runtime's one way to run a file as a child (harness v14, the hub). [M] mechanism (ships as-is).
/**
 *   spawnFile(file, args, { cwd, env, label, stdio, node }) -> Promise<exit code>
 *
 * runs `node <file> args...` (node: process.execPath unless given) with cwd (default the process
 * cwd) and stdin, stdout and stderr passed through (stdio default 'inherit'), and resolves to the
 * child's exit code, 1 when a signal ended it or it could not start (one `<label>: <message>` line on
 * stderr). It never imports the file: several scripts act only as the entry script, and some run at
 * import. While the child runs, SIGINT and SIGHUP (which a terminal sends to the child as well) are
 * ignored here and SIGTERM is forwarded, so the child's code is the one seen.
 *
 * `harness run`, `harness due`, `harness hook`, `harness gates` and the other commands that wrap a
 * template script use it; a command never copies this code.
 */
import { spawn } from 'node:child_process';

export function spawnFile(file, args = [], { cwd = process.cwd(), env = process.env, label = 'harness', stdio = 'inherit', node = process.execPath } = {}) {
  return new Promise((resolve) => {
    const child = spawn(node, [file, ...args], { cwd, env, stdio });
    const ignore = () => {};
    const forward = () => child.kill('SIGTERM');
    process.on('SIGINT', ignore);
    process.on('SIGHUP', ignore);
    process.on('SIGTERM', forward);
    let settled = false;
    const done = (code) => {
      if (settled) return;
      settled = true;
      process.off('SIGINT', ignore);
      process.off('SIGHUP', ignore);
      process.off('SIGTERM', forward);
      resolve(code);
    };
    child.on('error', (e) => {
      process.stderr.write(`${label}: ${e.message}\n`);
      done(1);
    });
    child.on('exit', (code, signal) => done(signal || code === null ? 1 : code));
  });
}

/** templates/scripts/<name>.mjs inside a runtime directory. */
export function templateScript(runtimeDir, name) {
  return `${runtimeDir}/templates/scripts/${name}.mjs`;
}
