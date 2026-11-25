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

/**
 * The caller's NODE_* for a child that runs product code (DEC-34). The shim moves each NODE_<x> the
 * caller had to HARNESS_CALLER_NODE_<x>, so the harness's own node never sees it; `harness run` and
 * `harness gates` pass this env to the child they spawn, so a test run keeps the caller's
 * NODE_OPTIONS, NODE_EXTRA_CA_CERTS and NODE_ENV as in v13. Returns a copy of env with each
 * HARNESS_CALLER_NODE_<x> set back as NODE_<x> and every HARNESS_CALLER_NODE_ name removed; a NODE_<x>
 * already in env (set after the shim) is kept. No other command uses it.
 */
export function callerNodeEnv(env = process.env) {
  const out = {};
  const saved = {};
  for (const [k, v] of Object.entries(env)) {
    if (k.startsWith('HARNESS_CALLER_NODE_')) saved[k.slice('HARNESS_CALLER_'.length)] = v;
    else out[k] = v;
  }
  for (const [k, v] of Object.entries(saved)) if (!(k in out)) out[k] = v;
  return out;
}
