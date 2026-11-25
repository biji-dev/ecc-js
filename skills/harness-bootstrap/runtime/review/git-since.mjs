// harness-bootstrap iteration review: the lower date limit of a git walk.
/**
 * WHY. `git log --since` stops walking a line of history at the first commit older than the limit, so
 * one backdated commit (a rebase that kept the old dates, a host with a skewed clock) hides every
 * in-window commit behind it. `--since-as-filter` (git 2.38 and later) walks on and only filters. An
 * older git gets plain `--since`, today's behaviour, never an unknown option whose error would read as
 * "no commits".
 */
import { execFileSync } from 'node:child_process';

const MIN_MAJOR = 2;
const MIN_MINOR = 38;

/** True when `git version` output names 2.38 or later. */
export function supportsSinceFilter(versionText) {
  const m = /\bgit version (\d+)\.(\d+)/.exec(String(versionText ?? ''));
  if (!m) return false;
  const [major, minor] = [Number(m[1]), Number(m[2])];
  return major > MIN_MAJOR || (major === MIN_MAJOR && minor >= MIN_MINOR);
}

let filterOk = null; // one `git version` per process: the same binary serves every repository

function gitVersion() {
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith('GIT_')) delete env[k];
  try {
    return execFileSync('git', ['version'], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10000 });
  } catch {
    return '';
  }
}

/** The lower limit at `sec` (seconds since the epoch) for git log or rev-list: `--since-as-filter=@<sec>`, or `--since=@<sec>` on an older git. */
export function sinceArg(sec) {
  if (filterOk === null) filterOk = supportsSinceFilter(gitVersion());
  return `${filterOk ? '--since-as-filter' : '--since'}=@${Math.floor(sec)}`;
}
