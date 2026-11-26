// harness git-hook reference-transaction (harness v14, slice S4, C4 and DEC-42). [M] mechanism (ships as-is).
/**
 * A ref transaction in state `prepared` that holds a mainline line (the stub forwards only those, and
 * passes HARNESS_LANDING=owner itself). Its stdin lines are `<old> <new> <ref>`.
 *   1. The home-host check (G5): on a host that is not harness.json's home, the mainline moves only to a
 *      commit a remote mainline holds (a current refs/remotes/<remote>/<mainline> tip, or the new value of
 *      one in the same transaction), so a sync passes and local work does not. A deletion line is the sh
 *      guard's: it refuses it as delete-mainline, but for pack-refs' prune, which passes on every host.
 *   2. The commit guard templates/harness-guard.sh, bound from harness.json and run from the runtime, with
 *      the same args and stdin. The bindings come from the committed mainline first (DEC-58, guardValues
 *      with the stub's HARNESS_STUB_MAINLINE; in `prepared` the mainline ref still holds its old value):
 *      refs/heads/<mainline>, else HEAD, else the working tree when no commit holds harness.json. With no
 *      repository, or harness.json in none of the three, it still runs (the template's own defaults): it
 *      decides a bare repository and a move from outside the working tree.
 *   3. .githooks/reference-transaction.local with the same args and stdin.
 * Each refusal appends a deny line to the guard log.
 */
import { appendGuardLog } from '../guard/log.mjs';
import { boundScript, gitOk, gitOut, guardValues, homeBlocked, isZero, refuse, repoOf, ruleOf, runGuard, runLocal } from './common.mjs';

const exitCode = (n) => (Number.isInteger(n) && n >= 0 && n <= 255 ? n : 1);

/** Is ref refs/remotes/<remote>/<mainline>. */
const isRemoteMainline = (ref, mainline) => ref.startsWith('refs/remotes/') && ref.endsWith(`/${mainline}`)
  && ref.length > 'refs/remotes/'.length + mainline.length + 1;

export async function run({ args = [], stdin = Buffer.alloc(0), ctx, env = process.env }) {
  const state = args[0];
  if (state !== 'prepared') return 0;
  const cwd = process.cwd();
  const top = repoOf(cwd);
  const g = guardValues(ctx.runtimeDir, top, env);
  const mainline = g.values.MAINLINE;
  const cmd = `reference-transaction ${state}`;
  const deny = (rule, reason) => appendGuardLog(ctx.home, {
    project: g.project, top, session: null, host: ctx.host, decision: 'deny', rule, reason, cmd,
  });

  const lines = stdin.toString('utf8').split('\n').map((l) => l.trim().split(/\s+/)).filter((f) => f.length >= 3);
  // a line that leaves the mainline where it is (a reset to HEAD, a symref write of HEAD) is no new tip
  const now = (gitOut(cwd, ['rev-parse', '-q', '--verify', `refs/heads/${mainline}`]) || '').trim();
  const moves = lines.filter(([, n, ref]) => ref === `refs/heads/${mainline}` && !isZero(n) && n !== now);
  if (moves.length && homeBlocked({ home: g.home, host: ctx.host, env })) {
    const tips = (gitOut(cwd, ['for-each-ref', '--format=%(objectname)', `refs/remotes/*/${mainline}`]) || '')
      .split('\n').map((s) => s.trim()).filter(Boolean);
    for (const [, n, ref] of lines) if (isRemoteMainline(ref, mainline) && !isZero(n)) tips.push(n);
    for (const [, n] of moves) {
      if (!tips.some((t) => gitOk(cwd, ['merge-base', '--is-ancestor', n, t]))) {
        const message = `${mainline} moves on this host (${ctx.host}) only to what a remote ${mainline} holds; .agents/harness.json home is ${g.home}. Land it on ${g.home}, then pull.`;
        refuse('home-host', message);
        deny('home-host', message);
        return 1;
      }
    }
  }

  const script = boundScript(g.text, g.values, ctx.runtimeDir);
  const r = await runGuard({ name: 'reference-transaction', args, stdin, script, env, cwd });
  if (r.code !== 0) {
    const { rule, reason } = ruleOf(r.stderr);
    deny(rule, reason);
    return exitCode(r.code);
  }

  return exitCode(await runLocal({ top, name: 'reference-transaction', args, stdin, env, cwd }));
}
