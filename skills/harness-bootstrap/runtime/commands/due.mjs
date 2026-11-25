// harness due (harness v14, slice S5). [M] mechanism (ships as-is).
/**
 *   harness due [args...]
 *
 * runs `node <runtimeDir>/templates/scripts/harness-due.mjs args...` with cwd at the repository top
 * (ctx.top, else the cwd) through runtime/lib/spawn.mjs, and resolves to its exit code: 0 nothing
 * blocks, 1 a claim is blocked, 2 usage. It adds `--harness-home <ctx.home>` unless the caller gave
 * --harness-home, so the script reads this host's daily notes, repos.json and digest-read.json. The
 * script's own --help prints its options.
 */
import { spawnFile, templateScript } from '../lib/spawn.mjs';

export async function run(argv, ctx) {
  const args = argv.includes('--harness-home') || !ctx.home ? [...argv] : [...argv, '--harness-home', ctx.home];
  return spawnFile(templateScript(ctx.runtimeDir, 'harness-due'), args, { cwd: ctx.top || process.cwd(), label: 'harness due' });
}
