// harness-bootstrap migrate: the text edits `harness migrate --apply` makes. Each function takes a file's
// text and returns the new text: nothing here reads or writes a project file. The caller (apply.mjs)
// reads, snapshots and writes. The one side effect is editOwnHook's syntax check: the edited hook goes to
// a temporary file under os.tmpdir() and `sh -n` (or `bash -n`) reads it, in its own process group.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { normalizeGrant } from './history.mjs';
import { DOC_GUARD, firstCommandLine, isHarnessHookCommand, simpleCommands, V14_GRANT } from './files-plan.mjs';

const KINDS = new Set(['claude', 'codex', 'zcode']);
const SH_CHECK_MS = 5000;
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const today = () => new Date().toISOString().slice(0, 10);

// ---- settings (N7) -------------------------------------------------------------------------------

/** The object that holds the event arrays: `hooks` (Claude Code, Codex) or `hooks.events` (ZCode). */
function eventsOf(obj, kind) {
  const hooks = isObj(obj) ? obj.hooks : null;
  if (!isObj(hooks)) return null;
  if (kind === 'zcode') return isObj(hooks.events) ? hooks.events : null;
  return hooks;
}

const ours = (h, top) => isObj(h) && typeof h.command === 'string' && isHarnessHookCommand(h.command, top);

/**
 * Removes from a settings file each hook handler that runs one of the five harness hooks under the
 * project's `.claude/hooks/` (N7), then each matcher group and event array that removal left empty.
 * Every other key stays, in its order. The text is written again only when something changed, with the
 * file's own indent and final newline. Invalid JSON throws.
 * -> { text, changed, removed: [{ event, command }] } (each event and command once, in file order)
 */
export function editSettings(text, { kind, top = null } = {}) {
  if (!KINDS.has(kind)) throw new Error(`editSettings: unknown kind ${JSON.stringify(kind)} (claude, codex or zcode)`);
  const src = String(text);
  const bom = src.charCodeAt(0) === 0xfeff ? src[0] : '';
  let obj;
  try {
    obj = JSON.parse(bom ? src.slice(1) : src);
  } catch (e) {
    throw new Error(`editSettings: invalid JSON in the ${kind} settings file: ${e.message}`);
  }
  const events = eventsOf(obj, kind);
  const removed = [];
  const seen = new Set();
  const note = (event, command) => {
    const key = `${event}\0${command}`;
    if (!seen.has(key)) {
      seen.add(key);
      removed.push({ event, command });
    }
  };
  if (events) {
    for (const event of Object.keys(events)) {
      const groups = events[event];
      if (!Array.isArray(groups)) continue;
      let touched = false;
      const left = [];
      for (const g of groups) {
        if (isObj(g) && Array.isArray(g.hooks)) {
          const keep = g.hooks.filter((h) => !ours(h, top));
          if (keep.length === g.hooks.length) {
            left.push(g);
            continue;
          }
          for (const h of g.hooks) if (ours(h, top)) note(event, h.command);
          touched = true;
          if (keep.length) {
            g.hooks = keep;
            left.push(g);
          }
        } else if (ours(g, top)) {
          // a handler written straight into the event array, as planFiles also reads it
          note(event, g.command);
          touched = true;
        } else {
          left.push(g);
        }
      }
      if (!touched) continue;
      if (left.length) events[event] = left;
      else delete events[event];
    }
  }
  if (!removed.length) return { text, changed: false, removed: [] };
  const indentMatch = /\n([ \t]+)\S/.exec(src);
  const eol = src.includes('\r\n') ? '\r\n' : '\n';
  let out = JSON.stringify(obj, null, indentMatch ? indentMatch[1] : 2).replace(/\n/g, eol);
  if (/\n$/.test(src)) out += eol;
  return { text: bom + out, changed: true, removed };
}

// ---- own git hooks (N8, T2) ----------------------------------------------------------------------

// words that may stand before a command in a simple command: `if`, `!`, `exec`, a subshell's `(` ...
const LEAD = /^(?:\s|(?:if|then|else|elif|do|while|until|time|exec|command|!|\{|\()(?=\s|$))*$/;
const BEFORE = /[\s;&|(!{]/;
const AFTER = /[\s;&|)}]/;

/**
 * Where `cmd` runs as a command on `line`: [{start, end}]. An occurrence counts at a word edge, inside a
 * simple command (never in a comment) and with nothing but reserved words before it in that command, so
 * `echo bun test` and `pnpm test` never match `bun test` or `npm test`.
 */
function commandSpans(line, cmd) {
  const segs = simpleCommands(line);
  const out = [];
  if (!cmd) return out;
  for (let at = line.indexOf(cmd); at >= 0; at = line.indexOf(cmd, at + 1)) {
    const end = at + cmd.length;
    if (at > 0 && !BEFORE.test(line[at - 1])) continue;
    if (end < line.length && !AFTER.test(line[end])) continue;
    const seg = segs.find((s) => at >= s.start && at < s.end);
    if (!seg || !LEAD.test(line.slice(seg.start, at))) continue;
    out.push({ start: at, end });
  }
  return out;
}

/** The shell a hook's shebang names for the syntax check: bash, else sh. */
const shellOf = (first) => (/^#!.*\bbash\b/.test(first) ? 'bash' : 'sh');

/** `<shell> -n` on a temporary copy of `text`, in its own process group with a 5 s limit: null or the failure. */
function syntaxError(shell, text) {
  let dir = null;
  let pid = null;
  try {
    dir = mkdtempSync(join(tmpdir(), 'harness-migrate-hook-'));
    const file = join(dir, 'hook');
    writeFileSync(file, text);
    const r = spawnSync(shell, ['-n', file], {
      detached: true, encoding: 'utf8', timeout: SH_CHECK_MS, killSignal: 'SIGKILL', stdio: ['ignore', 'pipe', 'pipe'],
    });
    pid = r.pid || null;
    if (r.error) return r.error.code === 'ETIMEDOUT' ? `timed out after ${SH_CHECK_MS / 1000} s` : r.error.message;
    if (r.status === 0) return null;
    const first = String(r.stderr || '').split('\n').map((l) => l.trim()).find(Boolean);
    return (first || `exit ${r.status ?? r.signal}`).split(file).join('hook');
  } catch (e) {
    return e.message;
  } finally {
    if (pid) {
      try {
        process.kill(-pid, 'SIGKILL');
      } catch {
        // the group has already gone
      }
    }
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * Neutralizes a project's own git hook (N8 T2, as amended): each planned full-suite and guard-call `cmd`
 * on its 1-based line becomes `true`, nothing else on the line changes, and one comment line per
 * replacement goes after the shebang. The result must pass `sh -n` (`bash -n` under a bash shebang).
 * DEC-39, DEC-41 (b): with `stubCall` (a husky hook), the one guard call must be the documented guard line
 * (DOC_GUARD) and the hook's first command: that whole line becomes `<stubCall> || exit 1`, or `exec
 * <stubCall>` for the exec form. Any other shape (no guard call, two, one inside a compound command or not
 * first) fails and nothing changes. An empty text is a new hook holding only `<stubCall> || exit 1`.
 * -> { text, changed, replaced: [{ line, was }], ok, why }; on a failure the text comes back unchanged.
 */
export function editOwnHook(text, { fullSuite = [], guardCalls = [], date = today(), stubCall = null } = {}) {
  const items = [
    ...(fullSuite || []).map((it) => ({ ...it, guard: false })),
    ...(guardCalls || []).map((it) => ({ ...it, guard: true })),
  ];
  const fail = (why) => ({ text, changed: false, replaced: [], ok: false, why });
  if (!items.length && !stubCall) return { text, changed: false, replaced: [], ok: true, why: null };

  const lines = String(text).split('\n');
  // DEC-41 (b): under husky only the documented guard line is rewritten, the whole line
  let stubLine = null;
  if (stubCall && String(text) !== '') {
    const guards = items.filter((it) => it.guard);
    const first = firstCommandLine(text);
    const g = guards[0];
    if (guards.length !== 1 || first === null || g.line !== first.n || !DOC_GUARD.test(first.line)) {
      return fail(`not the one documented guard line as the first command: rewrite the hook by hand or as \`sh .githooks/harness-guard.sh "$@" || exit 1\` first`);
    }
    stubLine = g;
  }
  const edits = new Map(); // line index -> [{start, end}]
  for (const it of items) {
    if (it === stubLine) continue;
    const n = it.line;
    const cmd = typeof it.cmd === 'string' ? it.cmd : '';
    if (!Number.isInteger(n) || n < 1 || n > lines.length) return fail(`line ${n} changed since the plan`);
    const spans = commandSpans(lines[n - 1], cmd);
    if (!spans.length) return fail(`line ${n} changed since the plan`);
    const list = edits.get(n - 1) || [];
    for (const s of spans) {
      if (list.some((o) => o.start === s.start && o.end === s.end)) continue;
      if (list.some((o) => s.start < o.end && o.start < s.end)) return fail(`line ${n}: two planned commands overlap`);
      list.push(s);
    }
    edits.set(n - 1, list);
  }
  const order = items.map((it, k) => ({ it, k })).sort((a, b) => a.it.line - b.it.line || a.k - b.k).map((x) => x.it);
  for (const [i, list] of edits) {
    let line = lines[i];
    for (const s of [...list].sort((a, b) => b.start - a.start)) line = `${line.slice(0, s.start)}true${line.slice(s.end)}`;
    lines[i] = line;
  }
  if (stubLine) {
    const i = stubLine.line - 1;
    const m = /^([ \t]*)(exec[ \t]+)?.*?(\r?)$/.exec(lines[i]);
    lines[i] = `${m[1]}${m[2] ? `exec ${stubCall}` : `${stubCall} || exit 1`}${m[3]}`;
  }

  const cr = lines[0].endsWith('\r') ? '\r' : '';
  const notes = order.map((it) => (it.guard
    ? `# harness migrate ${date}: ${it === stubLine ? 'husky runs the stub' : 'the stub runs the guard'}; line ${it.line} was: ${it.cmd}${cr}`
    : `# harness migrate (T2) ${date}: line ${it.line} was: ${it.cmd}${cr}`));
  if (stubCall && !stubLine) notes.push(`# harness migrate ${date}: husky runs the harness stub${cr}`, `${stubCall} || exit 1${cr}`);
  const at = lines[0].startsWith('#!') ? 1 : 0;
  lines.splice(at, 0, ...notes);
  const out = lines.join('\n');

  const shell = shellOf(String(text).split('\n')[0]);
  const err = syntaxError(shell, out);
  if (err !== null) return fail(`${shell} -n failed: ${err}`);
  return { text: out, changed: true, replaced: order.map((it) => ({ line: it.line, was: it.cmd })), ok: true, why: null };
}

// ---- Grant: lines (DEC-16) -----------------------------------------------------------------------

const LIST_LEAD = /^\s*(?:(?:[-*+]|\d+[.)])\s+)?/;

/**
 * Rewrites each planned REWRITE grant line to `to`: the span from `Grant:` to the end of the grant body
 * is replaced; what stands before `Grant:` (indent, a list marker, an opening backtick) and a closing
 * backtick with its period stay. A line whose text is not the planned text, or whose result does not
 * normalize to `to` (list marker and indent aside), is skipped.
 * -> { text, changed, rewritten: [line], skipped: [{ line, why }] }
 */
export function rewriteGrants(text, { lines: planned = [], to = V14_GRANT } = {}) {
  const lines = String(text).split('\n');
  const want = normalizeGrant(to);
  const rewritten = [];
  const skipped = [];
  for (const item of planned || []) {
    const n = item && item.line;
    if (item && item.action !== undefined && item.action !== 'REWRITE') {
      skipped.push({ line: n, why: `action ${item.action}, not REWRITE` });
      continue;
    }
    if (!Number.isInteger(n) || n < 1 || n > lines.length) {
      skipped.push({ line: n, why: 'changed since the plan' });
      continue;
    }
    const cur = lines[n - 1];
    if (cur.replace(/\r$/, '') !== item.text) {
      skipped.push({ line: n, why: 'changed since the plan' });
      continue;
    }
    const at = cur.indexOf('Grant:');
    if (at < 0) {
      skipped.push({ line: n, why: 'no Grant: on the line' });
      continue;
    }
    const rest = cur.slice(at);
    const tail = /(`\.?)?([ \t\r]*)$/.exec(rest);
    const next = `${cur.slice(0, at)}${to}${tail[1] || ''}${tail[2]}`;
    if (normalizeGrant(next.replace(/\r$/, '').replace(LIST_LEAD, '')) !== want) {
      skipped.push({ line: n, why: 'the rewritten line does not normalize to the v14 grant' });
      continue;
    }
    lines[n - 1] = next;
    rewritten.push(n);
  }
  if (!rewritten.length) return { text, changed: false, rewritten, skipped };
  return { text: lines.join('\n'), changed: true, rewritten, skipped };
}

// ---- .gitignore ----------------------------------------------------------------------------------

/**
 * Appends `entry` to a .gitignore text unless a line already names it (with or without a leading `/`
 * or the trailing `/`). A text without a final newline gets one first. -> { text, changed }
 */
export function addGitignore(text, entry = '.agents/harness/daily/') {
  const src = text === null || text === undefined ? '' : String(text);
  const base = String(entry).replace(/^\/+/, '').replace(/\/+$/, '');
  const forms = new Set([base, `${base}/`, `/${base}`, `/${base}/`]);
  if (src.split('\n').some((l) => forms.has(l.trim()))) return { text, changed: false };
  const eol = src.includes('\r\n') ? '\r\n' : '\n';
  const sep = src === '' || src.endsWith('\n') ? '' : eol;
  return { text: `${src}${sep}${entry}${eol}`, changed: true };
}
