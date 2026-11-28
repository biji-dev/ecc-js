// harness due (harness v14, slice S5). [M] mechanism (ships as-is).
/**
 *   harness due [args...]
 *
 * runs `node <runtimeDir>/templates/scripts/harness-due.mjs args...` with cwd at the repository top
 * (ctx.top, else the cwd) through runtime/lib/spawn.mjs, and resolves to its exit code: 0 nothing
 * blocks, 1 a claim is blocked, 2 usage. It adds `--harness-home <ctx.home>` unless the caller gave
 * --home or --harness-home (as `--x v` or `--x=v`), so the script reads this host's daily notes,
 * repos.json and digest-read.json, and a home the caller chose wins. The script's own --help prints its
 * options.
 */
import { spawnFile, templateScript } from '../lib/spawn.mjs';

// A flag that names the harness directory, in either form: `--home <dir>` or `--home=<dir>`.
const HOME_FLAG = /^--(home|harness-home)(=|$)/;

/** The script's argv: `argv`, plus `--harness-home <home>` when it names no home and `home` is set. */
export function dueArgs(argv, home) {
  return argv.some((a) => HOME_FLAG.test(a)) || !home ? [...argv] : [...argv, '--harness-home', home];
}

export async function run(argv, ctx) {
  return spawnFile(templateScript(ctx.runtimeDir, 'harness-due'), dueArgs(argv, ctx.home), { cwd: ctx.top || process.cwd(), label: 'harness due' });
}
