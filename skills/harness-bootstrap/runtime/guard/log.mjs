// The guard log (harness v14, slice S4, G8). [M] mechanism (ships as-is).
/**
 *   appendGuardLog(home, entry)          one JSON line per deny, ask or fail-open
 *   guardLogFile(home, date = new Date()) <home>/guard-log/<local YYYY-MM-DD>.jsonl
 *
 * Every guard (the git hooks, the command guard, the edit guard) appends here, and
 * runtime/review/scan/guard.mjs readGuardLog reads it back: the file is named by the local date
 * (getFullYear, getMonth() + 1, getDate, zero-padded), as readGuardLog's localDate names it. A line
 * holds exactly {at, project, top, session, host, decision, rule, reason, cmd}: `at` is the time of
 * the append (toISOString), reason is clipped to 500 characters and cmd to 1000. The caller passes
 * what ran, never env values. The log drops a URL's userinfo itself (C4), in cmd and reason before it
 * clips them: `scheme://user:pass@` and `scheme://token@` become `scheme://`, every URL on the line;
 * `git@host:path` has no scheme and stays. A failed write is ignored: no throw, no output.
 */
import fs from 'node:fs';
import path from 'node:path';

const REASON_MAX = 500;
const CMD_MAX = 1000;
const USERINFO = /([A-Za-z][A-Za-z0-9+.-]*:\/\/)[^/\s]*@/g;

const pad = (n) => String(n).padStart(2, '0');
const clip = (s, n) => String(s ?? '').replace(USERINFO, '$1').slice(0, n);
const orNull = (v) => (v === undefined || v === null ? null : v);

/** The day's log file under home, named by the local date of `date`. */
export function guardLogFile(home, date = new Date()) {
  return path.join(home, 'guard-log', `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}.jsonl`);
}

/** Appends one line for entry {project, top, session, host, decision, rule, reason, cmd}; never throws. */
export function appendGuardLog(home, entry = {}) {
  try {
    if (!home) return;
    const now = new Date();
    const line = {
      at: now.toISOString(),
      project: orNull(entry.project),
      top: orNull(entry.top),
      session: orNull(entry.session),
      host: orNull(entry.host),
      decision: entry.decision,
      rule: entry.rule,
      reason: clip(entry.reason, REASON_MAX),
      cmd: clip(entry.cmd, CMD_MAX),
    };
    const file = guardLogFile(home, now);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, `${JSON.stringify(line)}\n`);
  } catch {
    // the log never breaks a hook
  }
}
