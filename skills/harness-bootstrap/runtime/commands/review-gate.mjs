// harness review-gate (harness v14, slice S3). [M] mechanism (ships as-is).
/**
 *   harness review-gate [args...]
 *
 * runs `node <runtimeDir>/templates/scripts/review-gate.mjs args...` with cwd at the repository top
 * (ctx.top, else the cwd) and stdin, stdout and stderr passed through, and resolves to its exit code
 * (the review decision: 0, a usage error 2; --landing: 0 PASS, 1 RE-REVIEW or NONE, 2 a usage error;
 * 1 when a signal ended it). The template script is the gate; `--help` prints its usage. The child
 * gets this process's env as it is: review-gate runs no product code, so the caller's NODE_* never
 * comes back (DEC-34).
 */
import { spawnFile, templateScript } from '../lib/spawn.mjs';

export async function run(argv, ctx) {
  return spawnFile(templateScript(ctx.runtimeDir, 'review-gate'), argv, { cwd: ctx.top || process.cwd(), env: process.env, label: 'harness review-gate' });
}
