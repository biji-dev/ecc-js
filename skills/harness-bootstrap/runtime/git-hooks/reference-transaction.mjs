// harness git-hook reference-transaction (harness v14, slice S4, C4 and DEC-42). [M] mechanism (ships as-is).
/**
 * A ref transaction in state `prepared` that holds a mainline line (the stub forwards only those). Its stdin
 * lines are `<old> <new> <ref>`.
 *   1. The commit guard templates/harness-guard.sh, bound from harness.json and run from the runtime, with
 *      the same args and stdin: it refuses a deletion of the mainline (delete-mainline, but for pack-refs'
 *      prune) and a move to a commit that does not contain it (mainline-rewind); a fast-forward and a
 *      creation pass, on every host (DEC-105: the flow, not a hook, guards what lands). The bindings come
 *      from the committed mainline first (DEC-58, guardValues with the stub's HARNESS_STUB_MAINLINE; in
 *      `prepared` the mainline ref still holds its old value): refs/heads/<mainline>, else HEAD, else the
 *      working tree when no commit holds harness.json. With no repository, or harness.json in none of the
 *      three, it still runs (the template's own defaults): a rewind or a deletion is refused from inside
 *      .git and in a bare repository too, since the guard reads only refs there.
 *   2. .githooks/reference-transaction.local with the same args and stdin.
 * Each refusal appends a deny line to the guard log.
 */
import { appendGuardLog } from '../guard/log.mjs';
import { boundScript, guardValues, repoOf, ruleOf, runGuard, runLocal } from './common.mjs';

const exitCode = (n) => (Number.isInteger(n) && n >= 0 && n <= 255 ? n : 1);

export async function run({ args = [], stdin = Buffer.alloc(0), ctx, env = process.env }) {
  const state = args[0];
  if (state !== 'prepared') return 0;
  const cwd = process.cwd();
  const top = repoOf(cwd);
  const g = guardValues(ctx.runtimeDir, top, env);
  const cmd = `reference-transaction ${state}`;

  const script = boundScript(g.text, g.values);
  const r = await runGuard({ name: 'reference-transaction', args, stdin, script, env, cwd });
  if (r.code !== 0) {
    const { rule, reason } = ruleOf(r.stderr);
    appendGuardLog(ctx.home, { project: g.project, top, session: null, host: ctx.host, decision: 'deny', rule, reason, cmd });
    return exitCode(r.code);
  }

  return exitCode(await runLocal({ top, name: 'reference-transaction', args, stdin, env, cwd }));
}
