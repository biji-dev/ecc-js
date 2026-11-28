// harness gates (harness v14, slice S3, contract SK2). [M] mechanism (ships as-is).
/**
 *   harness gates [--since <ref> | --snapshot] [--no-cache] | --list | --help
 *
 * runs `bash <runtimeDir>/templates/run-gates.sh args...` with cwd at the repository top (ctx.top)
 * and stdin, stdout and stderr passed through (spawnFile), and resolves to its exit code. run-gates.sh
 * reads the repository's .agents/harness.json through `harness bindings --sh run-gates` (SK1).
 * The env is callerNodeEnv(process.env) (DEC-34, DEC-40: the gates run product code, so the caller's
 * NODE_OPTIONS, the reuse key run-gates hashes, NODE_EXTRA_CA_CERTS and NODE_ENV come back), with
 * <HARNESS_HOME>/bin first on PATH (DEC-33: a gate's `harness run run-counted ...` and run-gates' own
 * `harness bindings` reach this host's shim first).
 *
 * exit: run-gates.sh's (see its header); 0 for --help or -h (run-gates' usage on stdout); 2 with one
 * line on stderr outside a repository with .agents/harness.json.
 */
import path from 'node:path';
import { callerNodeEnv, spawnFile } from '../lib/spawn.mjs';

export async function run(argv, ctx) {
  const file = path.join(ctx.runtimeDir, 'templates', 'run-gates.sh');
  const help = argv.length === 1 && (argv[0] === '--help' || argv[0] === '-h');
  if (!help && !ctx.top) {
    process.stderr.write('harness gates: not in a repository with .agents/harness.json\n');
    return 2;
  }
  const env = callerNodeEnv(process.env);
  env.PATH = `${path.join(ctx.home, 'bin')}:${env.PATH ?? ''}`;
  return spawnFile(file, help ? ['--help'] : argv, { node: 'bash', cwd: ctx.top || process.cwd(), env, label: 'harness gates' });
}
