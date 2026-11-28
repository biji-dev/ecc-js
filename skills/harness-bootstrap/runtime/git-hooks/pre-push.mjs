// harness git-hook pre-push (harness v14, slice S4, C4 and DEC-42). [M] mechanism (ships as-is).
/**
 * A push from a v14 repository (.agents/harness.json at its top). args are [remote, url]; stdin lines are
 * `<local ref> <local sha> <remote ref> <remote sha>`. Each line whose remote ref is the mainline or another
 * protected branch, in order, first refusal wins (other refs and tags pass):
 *   a. home-host            a host that is not harness.json's home pushes no mainline (G5); the mainline only
 *   b. delete-mainline      the push deletes the remote branch
 *   c. force-push-mainline  the remote branch is at a commit this clone lacks, or one the push drops
 *   d. push-mainline        what goes is not on the local mainline; the mainline only
 *   e. push-mainline        a commit the push adds on the first-parent line that is neither a merge nor
 *                           record-only (every changed path the registry or a RECORDS match); the mainline only
 *   f. push-deploys         the pushed commit's AGENTS.md merge block says `Push deploys: yes` (the standing
 *                           grant): the push ships, so it is the owner's, one owner key (DEC-95)
 * The protected branches (DEC-43(1), amended by DEC-61) are an explicit bindings.command-guard.MAINLINE alone;
 * else the mainline field's names and DEFAULT_PROTECTED (main and master) with no repeats (the loader's
 * command-guard:MAINLINE alias, kind protect); else DEFAULT_PROTECTED. Always with the mainline first when the
 * list leaves it out; a bound value that is not a list of branch names is the mainline and DEFAULT_PROTECTED (C1). HARNESS_LANDING=owner skips a to f. Then .githooks/pre-push.local with the same
 * args and stdin. The bindings come from the committed mainline first (DEC-58, guardValues with the stub's
 * HARNESS_STUB_MAINLINE): refs/heads/<mainline>, else HEAD, else the working tree when no commit holds
 * harness.json, so a checkout that deleted it still pushes nothing to the mainline unchecked. With no
 * repository, or harness.json in none of the three, it passes. Each refusal appends a deny line to the guard log;
 * the remote is named as given with any URL userinfo removed.
 */
import { appendGuardLog } from '../guard/log.mjs';
import { bindingFrom } from '../lib/bindings.mjs';
import { gitOk, gitOut, guardValues, homeBlocked, isZero, refuse, repoOf, runLocal } from './common.mjs';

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
const HEX_ID = /^[0-9a-f]{40,64}$/;

/**
 * True when text (an AGENTS.md) holds `Push deploys: yes` as the first `Push deploys:` line of its merge block,
 * `<!-- harness:begin merge -->` to `<!-- harness:end merge -->` (gate-design.md › The standing grant). No text,
 * no block, no end marker or `Push deploys: no` is false.
 */
export function pushDeploys(text) {
  if (typeof text !== 'string') return false;
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  const begin = lines.findIndex((l) => l.trim() === '<!-- harness:begin merge -->');
  const end = lines.findIndex((l, i) => i > begin && l.trim() === '<!-- harness:end merge -->');
  if (begin < 0 || end < 0) return false;
  const m = lines.slice(begin + 1, end).map((l) => /^\s*Push deploys:\s*(yes|no)\b/i.exec(l)).find(Boolean);
  return Boolean(m) && m[1].toLowerCase() === 'yes';
}

/** The remote as given, with any `//user[:pass]@` userinfo removed. */
export function redactRemote(remote) {
  return String(remote ?? '').replace(/\/\/[^/]*@/, '//');
}

/**
 * The first-parent commits of range, oldest first, as {sha, parents, subject, paths}: one git log, read once.
 * Paths are against the first parent (a root commit: every path), no rename detection.
 */
function firstParentCommits(cwd, range) {
  const out = gitOut(cwd, ['log', '--first-parent', '--reverse', '--no-renames', '--root', '-z', '--format=%x01%H %P%x00%s', '--name-only', ...range, '--']);
  if (out === null) throw new Error(`git log ${range.join(' ')} failed`);
  const commits = [];
  let cur = null;
  let afterSubject = false;
  for (const token of out.split('\0')) {
    const ids = token.charCodeAt(0) === 1 ? token.slice(1).split(' ').filter(Boolean) : null;
    if (ids && ids.length && ids.every((id) => HEX_ID.test(id))) {
      cur = { sha: ids[0], parents: ids.slice(1), subject: null, paths: [] };
      commits.push(cur);
      afterSubject = false;
    } else if (cur && cur.subject === null) {
      cur.subject = token;
      afterSubject = true;
    } else if (cur) {
      const p = afterSubject && token.startsWith('\n') ? token.slice(1) : token;
      afterSubject = false;
      if (p) cur.paths.push(p);
    }
  }
  return commits;
}

/**
 * The refusal of one push line to protected branch B, [rule, message], or null when it may go. Checks a to
 * e of the header, in order; a, d and e only when B is the mainline.
 */
function lineRefusal({ cwd, g, ctx, env, remoteName, R, branch, local, remote }) {
  const mainline = g.values.MAINLINE;
  const isMain = branch === mainline;
  if (isMain && homeBlocked({ home: g.home, host: ctx.host, env })) {
    return ['home-host', `${mainline} is pushed only from ${g.home} (.agents/harness.json home); this host is ${ctx.host}.`];
  }
  if (isZero(local)) return ['delete-mainline', `this push deletes ${branch} on ${R}. Only the owner deletes it: ask the owner.`];
  if (!isZero(remote)) {
    if (!gitOk(cwd, ['cat-file', '-e', `${remote}^{commit}`])) {
      return ['force-push-mainline', `${R}'s ${branch} is at ${short(remote)}, which this clone does not have. Fetch, land what it holds on ${branch}, then push.`];
    }
    if (!gitOk(cwd, ['merge-base', '--is-ancestor', remote, local])) {
      return ['force-push-mainline', `this push replaces ${R}'s ${branch} (${short(remote)}) with ${short(local)}, which does not contain it. Only the owner rewrites ${branch} on a remote: ask the owner.`];
    }
  }
  if (!isMain) return null;
  if (!gitOk(cwd, ['merge-base', '--is-ancestor', local, `refs/heads/${mainline}`])) {
    return ['push-mainline', `${short(local)} is not on the local ${mainline}. Only what landed on ${mainline} goes to ${R}'s ${mainline}: land it first.`];
  }
  const records = new RegExp(g.records.source, g.records.flags.replace(/[gy]/g, ''));
  const isRecord = (p) => p === g.values.REGISTRY || records.test(p);
  const range = isZero(remote) ? [local, '--not', remoteName ? `--remotes=${remoteName}` : '--remotes'] : [`${remote}..${local}`];
  const c = firstParentCommits(cwd, range).find((x) => x.parents.length < 2 && !x.paths.every(isRecord));
  if (!c) return null;
  const subject = String(c.subject ?? '').slice(0, 80);
  return ['push-mainline', `${short(c.sha)} "${subject}" is on ${mainline} without a merge: only merges that passed the landing check, and record-only commits (the registry and RECORDS paths), go to ${R}'s ${mainline}. Land the work with git merge --no-ff, or ask the owner to push.`];
}

export async function run({ args = [], stdin = Buffer.alloc(0), ctx, env = process.env }) {
  const cwd = process.cwd();
  const top = repoOf(cwd);
  if (!top) return 0;
  const g = guardValues(ctx.runtimeDir, top, env);
  if (!g.harness) return 0;
  const R = redactRemote(args[0]);

  if (env.HARNESS_LANDING !== 'owner') {
    const branches = protectedBranches(g.loaded && g.loaded.data, g.values.MAINLINE);
    const lines = stdin.toString('utf8').split('\n').map((l) => l.trim().split(/\s+/)).filter((f) => f.length >= 4);
    for (const [, local, remoteRef, remote] of lines) {
      const branch = remoteRef.startsWith('refs/heads/') ? remoteRef.slice('refs/heads/'.length) : null;
      if (!branch || !branches.includes(branch)) continue;
      let refused = lineRefusal({ cwd, g, ctx, env, remoteName: args[0], R, branch, local, remote });
      // f: what ships is what the pushed commit says about deploys (a change to AGENTS.md lands through the owner)
      if (!refused && pushDeploys(gitOut(cwd, ['show', `${local}:AGENTS.md`]))) {
        refused = ['push-deploys', `this push updates ${R}'s ${branch}, and AGENTS.md at ${short(local)} says a push deploys (Push deploys: yes): the deploy is the owner's Ops step, one owner key. Push the unit's branch, or ask the owner to push.`];
      }
      if (refused) {
        const [rule, message] = refused;
        refuse(rule, message);
        appendGuardLog(ctx.home, { project: g.project, top, session: null, host: ctx.host, decision: 'deny', rule, reason: message, cmd: `pre-push ${R}` });
        return 1;
      }
    }
  }

  return exitCode(await runLocal({ top, name: 'pre-push', args, stdin, env, cwd }));
}
