// harness git-hook pre-push (harness v14, slice S4, C4 and DEC-42). [M] mechanism (ships as-is).
/**
 * A push from a v14 repository (.agents/harness.json at its top). args are [remote, url]; stdin lines are
 * `<local ref> <local sha> <remote ref> <remote sha>`. Each line whose remote ref is a protected branch, in
 * order, first refusal wins (other refs and tags pass):
 *   delete-mainline      the push deletes the remote branch
 *   force-push-mainline  the remote branch is at a commit this clone lacks, or one the push drops
 * Anything else goes, a plain commit to the mainline too, from any host: DEC-105 makes the flow the guard
 * (sync the mainline into the branch, a green full run on the synced tree, then merge), so the remote holds
 * every pushed commit and only a deletion or a rewrite of it is refused.
 * The protected branches (DEC-43(1), amended by DEC-61) are an explicit bindings.command-guard.MAINLINE alone;
 * else the mainline field's names and DEFAULT_PROTECTED (main and master) with no repeats (the loader's
 * command-guard:MAINLINE alias, kind protect); else DEFAULT_PROTECTED. Always with the mainline first when the
 * list leaves it out; a bound value that is not a list of branch names is the mainline and DEFAULT_PROTECTED (C1).
 * Then .githooks/pre-push.local with the same args and stdin. The bindings come from the committed mainline
 * first (DEC-58, guardValues with the stub's HARNESS_STUB_MAINLINE): refs/heads/<mainline>, else HEAD, else the
 * working tree when no commit holds harness.json, so a checkout that deleted it still deletes or rewrites no
 * protected branch unchecked. With no repository, or harness.json in none of the three, it passes. Each refusal
 * appends a deny line to the guard log; the remote is named as given with any URL userinfo removed.
 */
import { appendGuardLog } from '../guard/log.mjs';
import { bindingFrom } from '../lib/bindings.mjs';
import { gitOk, guardValues, isZero, refuse, repoOf, runLocal } from './common.mjs';

const exitCode = (n) => (Number.isInteger(n) && n >= 0 && n <= 255 ? n : 1);
const short = (sha) => String(sha).slice(0, 12);
const BRANCH_NAME = /^[A-Za-z0-9._/-]+$/;

// The command guard's MAINLINE default (templates/command-guard.mjs `export const MAINLINE`, a test pins the two
// equal). Not imported from there: importing the template runs its b() calls at load.
export const DEFAULT_PROTECTED = ['main', 'master'];

/** The protected branches: the command guard's MAINLINE binding, else its default, the mainline first when it leaves it out. */
export function protectedBranches(data, mainline) {
  const v = bindingFrom(data || null, 'command-guard', 'MAINLINE', DEFAULT_PROTECTED);
  const ok = Array.isArray(v) && v.length > 0 && v.every((b) => typeof b === 'string' && BRANCH_NAME.test(b));
  if (!ok) return [mainline, ...DEFAULT_PROTECTED.filter((b) => b !== mainline)];
  return v.includes(mainline) ? [...v] : [mainline, ...v];
}

/** The remote as given, with any `//user[:pass]@` userinfo removed. */
export function redactRemote(remote) {
  return String(remote ?? '').replace(/\/\/[^/]*@/, '//');
}

/** The refusal of one push line to protected branch B, [rule, message], or null when it may go (the two refusals of the header). */
function lineRefusal({ cwd, R, branch, local, remote }) {
  if (isZero(local)) return ['delete-mainline', `this push deletes ${branch} on ${R}. Only the owner deletes it: ask the owner.`];
  if (isZero(remote)) return null;
  if (!gitOk(cwd, ['cat-file', '-e', `${remote}^{commit}`])) {
    return ['force-push-mainline', `${R}'s ${branch} is at ${short(remote)}, which this clone does not have. Fetch, land what it holds on ${branch}, then push.`];
  }
  if (!gitOk(cwd, ['merge-base', '--is-ancestor', remote, local])) {
    return ['force-push-mainline', `this push replaces ${R}'s ${branch} (${short(remote)}) with ${short(local)}, which does not contain it. Only the owner rewrites ${branch} on a remote: ask the owner.`];
  }
  return null;
}

export async function run({ args = [], stdin = Buffer.alloc(0), ctx, env = process.env }) {
  const cwd = process.cwd();
  const top = repoOf(cwd);
  if (!top) return 0;
  const g = guardValues(ctx.runtimeDir, top, env);
  if (!g.harness) return 0;
  const R = redactRemote(args[0]);

  const branches = protectedBranches(g.loaded && g.loaded.data, g.values.MAINLINE);
  const lines = stdin.toString('utf8').split('\n').map((l) => l.trim().split(/\s+/)).filter((f) => f.length >= 4);
  for (const [, local, remoteRef, remote] of lines) {
    const branch = remoteRef.startsWith('refs/heads/') ? remoteRef.slice('refs/heads/'.length) : null;
    if (!branch || !branches.includes(branch)) continue;
    const refused = lineRefusal({ cwd, R, branch, local, remote });
    if (refused) {
      const [rule, message] = refused;
      refuse(rule, message);
      appendGuardLog(ctx.home, { project: g.project, top, session: null, host: ctx.host, decision: 'deny', rule, reason: message, cmd: `pre-push ${R}` });
      return 1;
    }
  }

  return exitCode(await runLocal({ top, name: 'pre-push', args, stdin, env, cwd }));
}
