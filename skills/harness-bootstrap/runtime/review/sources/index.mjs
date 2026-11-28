// harness-bootstrap iteration review: every host tool's Session records (contract K1) for one repository.
/**
 * Reads the repository's sessions from each host tool this machine may run -- Claude Code's
 * transcripts, Codex's rollouts and ZCode's database -- for one time window, and returns them as one
 * list in start order. Each reader names what it could not read in `unread`; a reader that throws
 * (it should not) costs only its own source, `<tool> io`, and the others are still read.
 * Read-only: the readers list and read files and open the database read-only.
 *
 * A source that is absent on this host (no Claude projects directory, no Codex sessions directory,
 * no ZCode database file) gives no sessions and NO unread entry: absent is not unreadable. These
 * five entries are the source-level failures, each meaning that source's sessions are missing:
 *   `claude io`        the projects directory exists but cannot be listed, or the reader threw
 *   `codex io`         a Codex sessions directory exists but cannot be listed, or the reader threw
 *   `zcode io`         the database is there but will not open or read, or the reader threw
 *   `zcode no sqlite`  the database is there but this node has no node:sqlite
 *   `zst`              compressed rollouts this node cannot decompress (Codex's `zst <n> files`)
 * Every other entry (`line`, `io <n> files`) is per line or per file: the rest of the source counts.
 */
import os from 'node:os';
import path from 'node:path';
import { codexSessionsDir } from '../../../templates/scripts/lib/run-sources.mjs';
import { claudeSessions } from './claude.mjs';
import { codexSessions } from './codex.mjs';
import { zcodeSessions } from './zcode.mjs';

const byStart = (a, b) => a.startMs - b.startMs || (String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0);
// The Codex reader counts the rollouts it could not decompress; the source-level entry is `zst`.
const ZST_FILES_RX = /^zst \d+ files$/;

/**
 * The Session records of `roots` (the repository's top and its worktree paths) whose lifetime overlaps
 * [sinceMs, untilMs), from every host tool: { sessions, unread }. `home` places Claude Code's
 * config (unless CLAUDE_CONFIG_DIR is set), Codex's home (unless CODEX_HOME is set) and ZCode's
 * database. `zstd` and `sqlite` are passed to the readers only when given; undefined keeps each
 * reader's own default, null simulates a node without it.
 */
export async function readSessions({ roots, sinceMs, untilMs, host = null, env = process.env, home = os.homedir(), zstd, sqlite } = {}) {
  const e = env ?? {};
  const list = Array.isArray(roots) ? roots : [];
  const sessions = [];
  const unread = new Set();
  const take = (tool, r) => {
    for (const s of r?.sessions ?? []) sessions.push(s);
    for (const u of r?.unread ?? []) unread.add(ZST_FILES_RX.test(u) ? 'zst' : u);
    if (!r) unread.add(`${tool} io`);
  };
  try {
    const projectsDir = path.join(e.CLAUDE_CONFIG_DIR || path.join(home, '.claude'), 'projects');
    take('claude', claudeSessions({ projectsDir, roots: list, sinceMs, untilMs, host }));
  } catch {
    unread.add('claude io');
  }
  try {
    const codexDir = codexSessionsDir({ ...e, CODEX_HOME: e.CODEX_HOME || path.join(home, '.codex') });
    take('codex', codexSessions({ codexDir, roots: list, sinceMs, untilMs, host, ...(zstd === undefined ? {} : { zstd }) }));
  } catch {
    unread.add('codex io');
  }
  try {
    const dbFile = path.join(home, '.zcode', 'cli', 'db', 'db.sqlite');
    take('zcode', await zcodeSessions({ dbFile, roots: list, sinceMs, untilMs, host, ...(sqlite === undefined ? {} : { sqlite }) }));
  } catch {
    unread.add('zcode io');
  }
  sessions.sort(byStart);
  return { sessions, unread: [...unread] };
}
