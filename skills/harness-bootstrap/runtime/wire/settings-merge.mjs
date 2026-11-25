// harness runtime: the hook planner shared by the Claude Code, Codex and ZCode wiring, and the
// file helpers the three host modules use. planHooks is pure: it never reads or writes a file.
// "Ours" is a hook whose command runs the runtime's shim (`"<home>/bin/harness" hook <name>`);
// every other hook is the owner's and is never modified, reordered or removed.
import { copyFileSync, existsSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync, chmodSync, mkdirSync } from 'node:fs';
import { dirname, basename, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

export const HOOK_NAMES = ['command-guard', 'edit-guard', 'context-budget', 'leftover-processes', 'session-resume'];
// Exactly what hookCommand writes (`"<abs>/bin/harness" hook <name>`), or the same unquoted with no
// whitespace, quote or shell metacharacter in the path; a command that only mentions such a call is the owner's.
const OURS = /^(?:"\/[^"]*\/bin\/harness"|\/[^\s"'`$;&|<>()]*\/bin\/harness) hook (command-guard|edit-guard|context-budget|leftover-processes|session-resume)$/;

// The one hook table. `matcher: EDIT` takes each host's own edit-tool matcher. `hosts` lists who takes
// the row: context-budget stays Claude Code's (it reads Claude Code's transcript usage and compaction
// window; harness-targets.md, ZCode), and ZCode wires leftover-processes on UserPromptSubmit only.
const EDIT = Symbol('edit');
const ALL = ['claude', 'codex', 'zcode'];
const HOOK_TABLE = [
  { event: 'PreToolUse', matcher: 'Bash', hook: 'command-guard', timeout: 10, hosts: ALL },
  { event: 'PreToolUse', matcher: EDIT, hook: 'edit-guard', timeout: 10, hosts: ALL },
  { event: 'PostToolUse', hook: 'context-budget', timeout: 10, hosts: ['claude'] },
  { event: 'UserPromptSubmit', hook: 'context-budget', timeout: 10, hosts: ['claude'] },
  { event: 'UserPromptSubmit', hook: 'session-resume', timeout: 10, hosts: ALL },
  { event: 'UserPromptSubmit', hook: 'leftover-processes', timeout: 30, hosts: ALL },
  { event: 'SessionStart', matcher: 'startup|resume|clear|compact', hook: 'session-resume', timeout: 10, hosts: ALL },
  { event: 'SessionStart', hook: 'leftover-processes', timeout: 30, hosts: ['claude', 'codex'] },
  { event: 'Stop', hook: 'leftover-processes', timeout: 30, hosts: ['claude', 'codex'] },
];
const EDIT_MATCHER = { claude: 'Edit|Write|MultiEdit|NotebookEdit', codex: 'apply_patch|Edit|Write', zcode: 'Edit|Write' };

/** The rows one host takes, matchers resolved: [{event, matcher?, hook, timeout}]. */
export function hookRows(hostName) {
  if (!EDIT_MATCHER[hostName]) throw new Error(`unknown host for hook wiring: ${hostName}`);
  return HOOK_TABLE.filter(r => r.hosts.includes(hostName)).map(({ event, matcher, hook, timeout }) => {
    const row = { event, hook, timeout };
    if (matcher !== undefined) row.matcher = matcher === EDIT ? EDIT_MATCHER[hostName] : matcher;
    return row;
  });
}

/** True when `command` runs one of the five harness hooks through a shim (quoted or not). */
export function isOurs(command) {
  return typeof command === 'string' && OURS.test(command);
}

/** The hook name of one of our commands, or null. */
export function oursName(command) {
  const m = typeof command === 'string' ? command.match(OURS) : null;
  return m ? m[1] : null;
}

/** `"<shim>" hook <name>`; the shim must be an absolute `.../bin/harness` path that is safe inside double quotes. */
export function hookCommand(shim, name) {
  if (typeof shim !== 'string' || !shim.startsWith('/') || !/\/bin\/harness$/.test(shim)) {
    throw new Error(`shim must be an absolute path ending in /bin/harness: ${shim}`);
  }
  if (/["$`\\\n]/.test(shim)) throw new Error(`shim path holds a character that cannot be double-quoted safely: ${shim}`);
  if (!HOOK_NAMES.includes(name)) throw new Error(`unknown harness hook: ${name}`);
  return `"${shim}" hook ${name}`;
}

const norm = matcher => (matcher === undefined || matcher === null ? '' : String(matcher));
const describe = (event, matcher, hook) => `${event} ${matcher || '*'} ${hook}`;
const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * Plan one hooks object (`{<Event>: [{matcher?, hooks: [{type, command, timeout}]}]}`) against the
 * desired rows (`{event, matcher, hook, timeout}`). Returns {next, added, removed, unchanged}; the
 * three lists hold `<Event> <matcher|*> <hook>` strings. `current` is never mutated.
 */
export function planHooks(current, desiredRows, { shim, matcherFor = row => row.matcher } = {}) {
  if (current !== undefined && current !== null && !isObject(current)) throw new Error('hooks must be an object');
  const next = structuredClone(current ?? {});
  const desired = [];
  for (const row of desiredRows) {
    const d = { event: row.event, matcher: norm(matcherFor(row)), hook: row.hook, timeout: row.timeout, command: hookCommand(shim, row.hook) };
    if (!desired.some(o => o.event === d.event && o.matcher === d.matcher && o.command === d.command)) desired.push(d);
  }
  const keyOf = (event, matcher, command) => `${event}\0${matcher}\0${command}`;
  const satisfied = new Set();
  const added = [];
  const removed = [];
  const unchanged = [];

  for (const event of Object.keys(next)) {
    const groups = next[event];
    if (!Array.isArray(groups)) continue; // an owner's value we do not understand stays as is
    const kept = [];
    let touched = false;
    for (const group of groups) {
      if (!isObject(group) || !Array.isArray(group.hooks)) {
        kept.push(group);
        continue;
      }
      const matcher = norm(group.matcher);
      const hooks = [];
      let removedHere = false;
      for (const h of group.hooks) {
        const name = isObject(h) ? oursName(h.command) : null;
        if (!name) {
          hooks.push(h);
          continue;
        }
        const key = keyOf(event, matcher, h.command);
        const wanted = desired.some(d => keyOf(d.event, d.matcher, d.command) === key);
        if (wanted && !satisfied.has(key)) {
          satisfied.add(key);
          unchanged.push(describe(event, matcher, name));
          hooks.push(h);
        } else {
          removed.push(describe(event, matcher, name));
          removedHere = true;
        }
      }
      if (!removedHere) {
        kept.push(group);
        continue;
      }
      touched = true;
      if (hooks.length > 0) kept.push({ ...group, hooks });
    }
    if (!touched) continue;
    if (kept.length > 0) next[event] = kept;
    else delete next[event];
  }

  for (const d of desired) {
    if (satisfied.has(keyOf(d.event, d.matcher, d.command))) continue;
    if (next[d.event] !== undefined && !Array.isArray(next[d.event])) {
      throw new Error(`hooks.${d.event} must be an array`);
    }
    const group = d.matcher ? { matcher: d.matcher, hooks: [] } : { hooks: [] };
    group.hooks.push({ type: 'command', command: d.command, timeout: d.timeout });
    (next[d.event] ??= []).push(group);
    satisfied.add(keyOf(d.event, d.matcher, d.command));
    added.push(describe(d.event, d.matcher, d.hook));
  }
  return { next, added, removed, unchanged };
}

// ---- file helpers (the host modules' fs wrappers) ----

/** Read a JSON object file: missing -> {exists: false, value: {}}; invalid or not an object -> throw naming the file. */
export function readJsonObject(file) {
  if (!existsSync(file)) return { exists: false, value: {} };
  let value;
  try {
    value = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`refusing to wire ${file}: invalid JSON (${error.message}); nothing written`);
  }
  if (!isObject(value)) throw new Error(`refusing to wire ${file}: the top level is not a JSON object; nothing written`);
  return { exists: true, value };
}

/** UTC YYYYMMDDTHHMMSS. */
export function stamp(now = new Date()) {
  return now.toISOString().replace(/[-:]/g, '').slice(0, 15);
}

export { isDeepStrictEqual as deepEqual };

/**
 * Commit a planned file: no change -> nothing written; else back up the current file to
 * `<file>.harness-bak-<stamp>` (when it exists), then write `next` atomically (temp file in the same
 * directory, renamed over the file). A symlinked file is written through to its target.
 * `removeWhenEmpty`: an empty `next` deletes the file instead (after the backup).
 * Returns {changed, backup, removed}.
 */
export function commitJson({ file, exists, current, next, dryRun = false, now, removeWhenEmpty = false }) {
  if (isDeepStrictEqual(current, next)) return { changed: false, backup: null, removed: false };
  if (dryRun) return { changed: true, backup: null, removed: false, dryRun: true };
  const target = exists ? realpathSync(file) : file;
  let backup = null;
  if (exists) {
    const base = `${target}.harness-bak-${stamp(now)}`;
    backup = base;
    for (let i = 2; existsSync(backup); i += 1) backup = `${base}-${i}`;
    copyFileSync(target, backup);
  }
  if (removeWhenEmpty && Object.keys(next).length === 0) {
    if (exists) unlinkSync(target);
    return { changed: true, backup, removed: true };
  }
  mkdirSync(dirname(target), { recursive: true });
  const tmp = join(dirname(target), `.${basename(target)}.harness-tmp-${process.pid}`);
  writeFileSync(tmp, `${JSON.stringify(next, null, 2)}\n`);
  if (exists) chmodSync(tmp, statSync(target).mode & 0o7777);
  renameSync(tmp, target);
  return { changed: true, backup, removed: false };
}
