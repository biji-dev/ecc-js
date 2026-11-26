// harness git-hook pre-commit (harness v14, slice S4, C4). [M] mechanism (ships as-is).
/**
 * A commit in a v14 repository (.agents/harness.json at its top): the home-host check (G5: the mainline
 * commits only on harness.json's home), the commit guard templates/harness-guard.sh bound from
 * harness.json and run from the runtime, then runPrecommit (runtime/testing/precommit.mjs) over the staged
 * paths, then .githooks/pre-commit.local. The first that refuses ends it, and each refusal appends a deny
 * line to the guard log. The bindings come from the committed mainline first (DEC-58, guardValues with the
 * stub's HARNESS_STUB_MAINLINE): refs/heads/<mainline>, else HEAD, else the working tree when no commit holds
 * harness.json. With no repository, or harness.json in none of the three, it passes. pre-merge-commit runs
 * the same steps but runPrecommit (commitHook).
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { appendGuardLog } from '../guard/log.mjs';
import { boundScript, currentBranch, gitOut, guardValues, homeBlocked, refuse, repoOf, ruleOf, runGuard, runLocal } from './common.mjs';

const exitCode = (n) => (Number.isInteger(n) && n >= 0 && n <= 255 ? n : 1);

/** The commit hook `name` (pre-commit or pre-merge-commit) -> its exit code. */
export async function commitHook(name, { args = [], stdin = Buffer.alloc(0), ctx, env = process.env }) {
  const cwd = process.cwd();
  const top = repoOf(cwd);
  if (!top) return 0;
  const g = guardValues(ctx.runtimeDir, top, env);
  if (!g.harness) return 0;
  const mainline = g.values.MAINLINE;
  const deny = (rule, reason) => appendGuardLog(ctx.home, {
    project: g.project, top, session: null, host: ctx.host, decision: 'deny', rule, reason, cmd: name,
  });

  if (homeBlocked({ home: g.home, host: ctx.host, env }) && currentBranch(cwd) === mainline) {
    const message = `${mainline} commits only on ${g.home} (.agents/harness.json home); this host is ${ctx.host}. Commit on a branch here and land it on ${g.home}.`;
    refuse('home-host', message);
    deny('home-host', message);
    return 1;
  }

  const script = boundScript(g.text, g.values, ctx.runtimeDir);
  const r = await runGuard({ name, args: [], stdin: Buffer.alloc(0), script, env, cwd });
  if (r.code !== 0) {
    const { rule, reason } = ruleOf(r.stderr);
    deny(rule, reason);
    return exitCode(r.code);
  }

  if (name === 'pre-commit') {
    const { runPrecommit } = await import(pathToFileURL(path.join(ctx.runtimeDir, 'runtime', 'testing', 'precommit.mjs')).href);
    const listed = gitOut(cwd, ['diff', '--cached', '--name-only', '-z']);
    if (listed === null) throw new Error('git diff --cached --name-only failed');
    const staged = listed.split('\0').filter(Boolean);
    const code = await runPrecommit({ top, bindings: g.loaded, staged });
    if (code !== 0) {
      deny('precommit', `runPrecommit exited ${code}`);
      return exitCode(code);
    }
  }

  return exitCode(await runLocal({ top, name, args, stdin, env, cwd }));
}

export function run(opts) {
  return commitHook('pre-commit', opts);
}
