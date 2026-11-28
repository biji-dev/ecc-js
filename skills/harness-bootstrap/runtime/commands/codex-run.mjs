// harness codex-run (harness v14, slice S3). [M] mechanism (ships as-is).
/**
 *   harness codex-run <kind> [args...]
 *
 * spawns `node <runtimeDir>/templates/scripts/codex-run.mjs args...` with cwd at the repository top
 * (ctx.top, else the cwd) through runtime/lib/spawn.mjs, and resolves to its exit code. The env is
 * this process's as it is: never callerNodeEnv (DEC-34: a Codex run runs no product code, so the
 * caller's NODE_* stays away). The script's own --help prints its usage.
 */
import { spawnFile, templateScript } from '../lib/spawn.mjs';

export async function run(argv, ctx) {
  return spawnFile(templateScript(ctx.runtimeDir, 'codex-run'), argv, { cwd: ctx.top || process.cwd(), env: process.env, label: 'harness codex-run' });
}
