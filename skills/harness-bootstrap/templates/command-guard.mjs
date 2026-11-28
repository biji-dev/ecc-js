#!/usr/bin/env node
// harness-bootstrap command-guard hook (generated YYYY-MM-DD). PreToolUse(Bash) on Claude Code, Codex and ZCode.
// [M] mechanism (ship as-is): the splitter and the eight built-in RULES, each earned by a real command (runtime/guard/
// cites.json); [B] binding: the MAINLINE, HOOKS_DIR and EXTRA_RULES lines. A small text guard against an agent's own
// mistakes, not a sandbox (the mainline lives in the git hooks, credentials in the host sandbox). A block exits 2 with
// `BLOCKED (<rule>): <reason>`; an owner hit asks where the host can (askable), else is refused with the `! <command>`
// the owner types. Any exception allows. Not read: a program named by a variable, aliases, git aliases, the files a
// command runs, an earlier call's settings.
import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { b, findTop, usableEntries } from './scripts/lib/bindings.mjs';

// [B] The branches a push must never force or delete, the mainline first. The runtime's pre-push reads this
// binding (bindings.command-guard.MAINLINE in .agents/harness.json; DEC-43); this guard does not.
export const MAINLINE = ['main', 'master'];

// [B] The directory the repository's hooks live in. `git config core.hooksPath` may name only the main checkout's
// <this>: "$(cd "$(git rev-parse --git-common-dir)/.." && pwd -P)/<this>", its absolute path, or in the main checkout
// "$(git rev-parse --show-toplevel)/<this>"; a husky directory (.husky/_) also as written, since husky writes it relative.
export const HOOKS_DIR = '.githooks';

// [B] Project rules as data: [{ name, re, flags?, reason, cite?, owner? }], matched against each split command.
export const EXTRA_RULES = b('command-guard', 'EXTRA_RULES', []);

const OWN = usableEntries('command-guard', 'EXTRA_RULES', EXTRA_RULES);
export const DROPPED = OWN.dropped;
const HOOKS = String(b('command-guard', 'HOOKS_DIR', HOOKS_DIR)); // String(): extract reads no [B] value here

export const RULES = ['no-verify', 'hooks-path-override', 'landing-override', 'host-override', 'unbounded-wait', 'full-verify-executor', 'codex-background', 'remote-change'];
const MAX_DEPTH = 4, SHELLS = new Set(['bash', 'rbash', 'sh', 'ash', 'dash', 'zsh', 'ksh', 'mksh', 'yash', 'fish', 'csh', 'tcsh']);
// A command's front words (while and until mark a loop); its wrappers, each with the short options that take a value.
const FRONT = new Set(['(', ')', '{', '}', '!', 'if', 'then', 'else', 'elif', 'fi', 'do', 'done', 'case', 'esac', 'while', 'until']);
const WRAP = { env: 'uSCPa', command: '', builtin: '', exec: 'a', nohup: '', nice: 'n', time: 'of', timeout: 'sk', gtimeout: 'sk', sudo: 'ugpChDRrtTU', xargs: 'InLPsdEa', setsid: '', stdbuf: 'ioe' };
const WRAP_LONG = /^--(unset|split-string|chdir|argv0|signal|kill-after|adjustment|output|format|user|group|max-args|max-lines|max-procs|arg-file|delimiter|input|error)$/;
const LAND_NAMES = new Set(['unset', 'read', 'export', 'declare', 'typeset', 'readonly', 'local', 'for', 'getopts', 'mapfile', 'readarray']);
const DECLS = new Set(['export', 'declare', 'typeset', 'readonly', 'local']), NAME_EQ = /^([A-Za-z_][A-Za-z0-9_]*)\+?=/;
const HOST_VAR = /^(HARNESS_HOST|CLAUDECODE|CODEX_THREAD_ID|CODEX_SANDBOX|ZCODE_[A-Za-z0-9_]*)$/;
const NO_VERIFY_SUBS = new Set(['commit', 'push', 'merge', 'pull', 'rebase', 'am', 'cherry-pick']), COMMIT_LONG = /^--(message|file|reuse-message|reedit-message|fixup|squash|template|author|date|cleanup|trailer)$/;
const GIT_VALUE = new Set(['--git-dir', '--work-tree', '--namespace', '--super-prefix', '--exec-path']), CFG_READ = /^(--get|--get-all|--get-regexp|--get-urlmatch|--get-color|--get-colorbool|-l|--list|-e|--edit)$/;
const CFG_VALUE = new Set(['-f', '--file', '--blob', '--type', '--default', '--comment']), CFG_SCOPE = /^(--global|--system|--worktree|-f|--file|--blob)(=|$)/;
const CFG_SUBS = new Set(['set', 'unset', 'get', 'list', 'edit', 'remove-section', 'rename-section']), HUSKY_BIN = /(^|\/)husky\/bin\.m?js$|(^|\/)node_modules\/\.bin\/husky$/;
const REMOTE_SUBS = new Set(['set-url', 'add', 'remove', 'rm', 'rename']);
const RUNNERS = new Set(['codex', 'codex-run.mjs', 'claude-run.mjs']), SCRIPT_RUNNERS = new Set(['codex-run.mjs', 'claude-run.mjs']);
// The permission modes in which Claude Code asks the owner on a PreToolUse `ask`; the longest ask text.
const ASK_MODES = new Set(['default', 'acceptEdits', 'auto', 'plan']), ASK_MAX = 300;
const WHY = {
  noVerify: (sub) => `\`git ${sub} --no-verify\` (or commit's -n) skips the repository's hooks, so the commit guard never runs. Fix what the hook reports, or ask the owner to override.`,
  huskyEnv: 'HUSKY set on a command turns husky\'s hooks off, so the commit guard never runs. Run it without HUSKY.', husky: 'the husky CLI rewrites core.hooksPath (`husky <arg>` sets it to `<arg>/_`, which turns every hook off); `pnpm install` runs the project\'s own prepare script.',
  hooksC: 'git\'s -c or --config-env core.hooksPath replaces the repository\'s hooks for that command, so no guard runs. Run it without the override.',
  hooksEnv: 'GIT_CONFIG_PARAMETERS or GIT_CONFIG_KEY_<n> can set core.hooksPath, which turns the repository\'s hooks off. Run git without it.',
  hooksWrite: (at) => at && at.main === null ? `core.hooksPath may be set only to the main checkout's hooks directory, and git cannot name the main checkout from this linked worktree (its git directory is kept outside the main checkout): run git config core.hooksPath "<main checkout>/${HOOKS}" in the main checkout. Leave it alone otherwise.` : `core.hooksPath may be set only to the main checkout's hooks directory, absolute and in the repository's own config: git config core.hooksPath "${at && at.common !== at.main ? at.main : COMMON}/${HOOKS}". Leave it alone otherwise.`,
  relative: () => `a relative core.hooksPath is read from the directory each git command runs in, so git run inside .git runs no hook. Set it absolute: git config core.hooksPath "${COMMON}/${HOOKS}"`,
  section: 'removing or renaming git\'s core section drops core.hooksPath, which turns the repository\'s hooks off. Leave it alone.',
  landing: 'HARNESS_LANDING is the owner\'s key past the landing check: an agent never sets, reads into or clears it. Fix what the landing check reports, or ask the owner.',
  owner: 'HARNESS_LANDING=owner is the owner\'s key past the landing check: the owner turns it, never an agent.', host: 'the landing check reads the host from HARNESS_HOST, CLAUDECODE, CODEX_THREAD_ID, CODEX_SANDBOX and ZCODE_*: a line that runs git must not set, clear or drop them. Run git in the host\'s own environment.',
  wait: "a background wait with no bound runs until someone kills it. Bound it with timeout <seconds> (timeout 1800 bash -c '...'), or wait for the background task's completion notice.",
  full: "FULL is the session's, once at landing; an executor runs bash scripts/run-gates.sh --since <the slice's base>", codex: "launch it in the background with the host's own option instead (Claude Code: the Bash tool's run_in_background) and the default --timeout-min; only a shell `&` is refused. A `&` launch detaches the run from the session, so the host never reports its exit and a run that died with its shell leaves no verdict. Count the run only once its ledger row or output file exists.",
  remote: 'a change to a remote\'s URL moves where every fetch and push goes: that is the owner\'s to approve.',
};
const base = (v) => (v ? basename(v) : ''), trim = (v) => v.replace(/\/+$/, ''), shortOpt = (t) => /^-[^-]/.test(t), COMMON = '$(cd "$(git rev-parse --git-common-dir)/.." && pwd -P)';
const hit = (rule, reason, owner = false) => (owner ? { rule, reason, owner: true } : { rule, reason });
const upTo = (s, c, from) => (s.indexOf(c, from) < 0 ? s.length : s.indexOf(c, from));
function real(p) { try { return realpathSync(p); } catch { return p; } }
// The index of the `)` closing the `(` at s[i], quotes respected (s.length when none); of the backtick closing s[i].
function close(s, i) {
  for (let j = i, depth = 0; j < s.length; j++) {
    if (s[j] === '\\') j++; else if (s[j] === "'") j = upTo(s, "'", j + 1); else if (s[j] === '(') depth++; else if (s[j] === ')' && --depth === 0) return j;
    else if (s[j] === '"') for (j++; j < s.length && s[j] !== '"'; j += s[j] === '\\' ? 2 : 1);
  }
  return s.length;
}
function tick(s, i) { let j = i + 1; while (j < s.length && s[j] !== '`') j += s[j] === '\\' ? 2 : 1; return j; }
function ansi(s, j) { // a $'...' string from s[j] (after the quote): [value, the index after its closing quote]
  const MAP = { n: '\n', t: '\t', r: '\r', e: '\x1b', a: '\x07', b: '\b', f: '\f', v: '\v' };
  let v = '';
  for (let m; j < s.length && s[j] !== "'"; j += 1 + m[0].length) {
    m = s[j] === '\\' ? (/^(?:x([0-9a-fA-F]{1,2})|([0-7]{1,3})|([\s\S]))/.exec(s.slice(j + 1, j + 4)) ?? ['']) : [''];
    v += s[j] !== '\\' ? s[j] : m[1] ? String.fromCharCode(parseInt(m[1], 16)) : m[2] ? String.fromCharCode(parseInt(m[2], 8)) : (MAP[m[3]] ?? m[3] ?? '');
  }
  return [v, j + 1];
}
function subsOf(body) { // the $(...) and backtick bodies of an expanding heredoc body
  const out = [];
  for (let j = 0; j < body.length; j++) if (body[j] === '\\') j++; else if (body.startsWith('$(', j)) out.push(body.slice(j + 2, (j = close(body, j + 1)))); else if (body[j] === '`') out.push(body.slice(j + 1, (j = tick(body, j))));
  return out;
}
// One level of a line: { cmds, bg (a lone &), landing (${HARNESS_LANDING= or :=) }. A command is { words: [{ v, q }],
// raw, heredocs: [{ body, expands }], subs (its $(...), backtick and <(...) bodies) }; redirection targets are no words.
function split(text) {
  const s = String(text), out = { cmds: [], bg: false, landing: false }, pending = [];
  let cmd = null, word = null, drop = false; // drop: the next word is a redirection's target
  const open = (at) => (cmd ??= { words: [], start: at, heredocs: [], subs: [] });
  const add = (t, quoted, at) => { open(at); word ??= { v: '', q: quoted }; word.v += t; };
  const endWord = () => { if (word && !drop) cmd.words.push(word); if (word) drop = false; word = null; };
  const endCmd = (at) => { endWord(); if (cmd) out.cmds.push(Object.assign(cmd, { raw: s.slice(cmd.start, at).trim() })); cmd = null; drop = false; };
  const sub = (from, to, body, quoted) => { add(s.slice(from, to + 1), quoted, from); cmd.subs.push(body); return to + 1; };
  const dollar = (j, quoted) => {
    if (s[j] === '`') return sub(j, tick(s, j), s.slice(j + 1, tick(s, j)), quoted);
    if (s[j + 1] === '(') return sub(j, close(s, j + 1), s.slice(j + 2, close(s, j + 1)), quoted);
    if (s[j + 1] !== '{') { add('$', quoted, j); return j + 1; }
    if (/^\$\{HARNESS_LANDING:?=/.test(s.slice(j, j + 20))) out.landing = true;
    const e = upTo(s, '}', j); add(s.slice(j, e + 1), quoted, j); return e + 1;
  };
  const dquote = (j) => {
    for (add('', true, j - 1); j < s.length && s[j] !== '"';) {
      if (s[j] === '\\' && '"\\$`\n'.includes(s[j + 1] || '_')) { if (s[j + 1] !== '\n') word.v += s[j + 1]; j += 2; }
      else if (s[j] === '$' || s[j] === '`') j = dollar(j, true);
      else word.v += s[j++];
    }
    return j + 1;
  };
  const heredoc = (j) => {
    const strip = s[j] === '-', h = { body: '', expands: true }; let delim = '';
    for (j += strip ? 1 : 0; s[j] === ' ' || s[j] === '\t'; j++);
    while (j < s.length && !/[\s;&|<>()]/.test(s[j])) {
      if (s[j] === "'" || s[j] === '"') { const e = upTo(s, s[j], j + 1); delim += s.slice(j + 1, e); j = e + 1; h.expands = false; }
      else if (s[j] === '\\') { delim += s[j + 1] ?? ''; j += 2; h.expands = false; }
      else delim += s[j++];
    }
    cmd.heredocs.push(h); pending.push({ h, delim, strip }); return j;
  };
  const bodies = (j) => {
    for (const { h, delim, strip } of pending.splice(0)) { const lines = [];
      for (let e, line = null; j < s.length && line !== delim; j = e + 1) {
        e = upTo(s, '\n', j); line = strip ? s.slice(j, e).replace(/^\t+/, '') : s.slice(j, e);
        if (line !== delim) lines.push(line);
      }
      h.body = lines.join('\n');
    }
    return j;
  };
  const redirect = (j) => {
    if (word && !word.q && /^\d+$/.test(word.v)) word = null; else endWord(); // a word of digits is an fd number: 2>&1
    open(j);
    if (s.startsWith('<<<', j)) { drop = true; return j + 3; }
    if (s.startsWith('<<', j)) return heredoc(j + 2);
    if (s[j + 1] === '(') { const e = close(s, j + 1); cmd.subs.push(s.slice(j + 2, e)); return e + 1; }
    drop = true; return j + /^(>>|>&|>\||<&|<>|>|<)/.exec(s.slice(j, j + 2))[0].length;
  };
  for (let i = 0; i < s.length;) { const c = s[i];
    if (c === '\n') { endCmd(i); i = bodies(i + 1); }
    else if (c === ' ' || c === '\t' || c === '\r') { endWord(); i++; }
    else if (c === '\\') { if (s[i + 1] !== '\n') add(s[i + 1] ?? '', true, i); i += 2; }
    else if (c === '#' && !word) i = upTo(s, '\n', i);
    else if (c === "'") { const e = upTo(s, "'", i + 1); add(s.slice(i + 1, e), true, i); i = e + 1; }
    else if (c === '$' && s[i + 1] === "'") { const [v, e] = ansi(s, i + 2); add(v, true, i); i = e; }
    else if (c === '"') i = dquote(i + 1);
    else if (c === '$' || c === '`') i = dollar(i, false);
    else if (c === '&' && s[i + 1] === '>') { endWord(); open(i); drop = true; i += s[i + 2] === '>' ? 3 : 2; }
    else if (c === '&' && s[i + 1] !== '&') { out.bg = true; endCmd(i); i++; }
    else if (';&|()'.includes(c)) { endCmd(i); i += (c === '&' || c === '|') && (s[i + 1] === c || (c === '|' && s[i + 1] === '&')) ? 2 : 1; }
    else if (c === '<' || c === '>') i = redirect(i);
    else { add(c, false, i); i++; }
  }
  endCmd(s.length); bodies(s.length); return out;
}
function shellArgs(a) { // a shell's argv: { script (its -c script, else null), at (its first operand, else -1), syntax (-n) }
  let c = false, syntax = false;
  for (let j = 1; j < a.length; j++) { const t = a[j];
    if (/^-[A-Za-z]*c[A-Za-z]*$/.test(t)) c = true;
    else if (/^[-+][A-Za-z]*[oO]$/.test(t) || t === '--rcfile' || t === '--init-file') j++;
    else if (!/^[-+]/.test(t)) return { script: c ? t : null, at: j, syntax };
    if (/^-[A-Za-z]*n[A-Za-z]*$/.test(t)) syntax = true;
  }
  return { script: null, at: -1, syntax };
}
// Reads command c's program: its assigns, the wrappers stripped (env's unsets and clear, exec -c, timeout), argv.
function program(c, timed) {
  const w = c.words.slice();
  Object.assign(c, { assigns: [], unsets: [], clear: false, execC: false, timed, loop: false });
  // env, sudo and the declaration builtins parse their own NAME=value operands, quoted or not; a leading word needs
  // an unquoted name (`"A=b" cmd` runs a command named A=b).
  const assign = (x, quoted) => { const m = x && (quoted || !x.q) ? NAME_EQ.exec(x.v) : null; if (m) c.assigns.push({ name: m[1], value: x.v.slice(m[0].length) }); return Boolean(m); };
  const option = (name, o, val) => {
    if (name === 'env' && (o === 'u' || o === '--unset')) c.unsets.push(val ?? '');
    else if (name === 'env' && (o === 'i' || o === '-' || o === '--ignore-environment')) c.clear = true;
    else if (name === 'env' && (o === 'S' || o === '--split-string')) w.unshift(...split(val ?? '').cmds.flatMap((x) => x.words));
    else if (name === 'exec' && o === 'c') c.execC = true;
  };
  while (w.length && !w[0].q && FRONT.has(w[0].v)) if (['while', 'until'].includes(w.shift().v)) c.loop = true;
  while (w.length && assign(w[0])) w.shift();
  while (w.length && Object.hasOwn(WRAP, base(w[0].v))) { const name = base(w.shift().v);
    while (w.length) {
      const t = w[0].v, eq = t.indexOf('=');
      if ((name === 'env' || name === 'sudo') && assign(w[0], true)) { w.shift(); continue; }
      if (!t.startsWith('-') || (w.shift() && t === '--')) break;
      if (t === '-' || t.startsWith('--')) option(name, eq > 0 ? t.slice(0, eq) : t, eq > 0 ? t.slice(eq + 1) : WRAP_LONG.test(t) ? w.shift()?.v : undefined);
      else for (let k = 1, takes = false; k < t.length && !takes; k++) {
        takes = WRAP[name].includes(t[k]);
        option(name, t[k], takes ? (k + 1 < t.length ? t.slice(k + 1) : w.shift()?.v) : undefined);
      }
    }
    if ((name === 'timeout' || name === 'gtimeout') && w.shift()) c.timed = true;
    while (w.length && assign(w[0])) w.shift(); } // C6: bash's time takes NAME=value after it (time HUSKY=0 git)
  if (DECLS.has(base(w[0]?.v))) w.slice(1).forEach((x) => assign(x, true));
  c.argv = w.map((x) => x.v);
}
// Splits `text` into line.cmds at `depth`, and reads every script a command runs at depth + 1: its substitutions,
// eval's words, a shell's -c script or, with no script operand, its heredoc; any other heredoc's substitutions.
function collect(text, depth, timed, line) {
  if (depth > MAX_DEPTH) return; const one = split(text);
  line.bg ||= one.bg; line.landing ||= one.landing;
  for (const c of one.cmds) {
    c.depth = depth; program(c, timed); line.cmds.push(c);
    const inner = (t) => collect(t, depth + 1, c.timed, line), sh = SHELLS.has(base(c.argv[0])) ? shellArgs(c.argv) : null;
    c.subs.forEach(inner);
    if (base(c.argv[0]) === 'eval') inner(c.argv.slice(1).join(' '));
    if (sh && sh.script !== null) inner(sh.script);
    for (const h of c.heredocs) if (sh && sh.at < 0) inner(h.body); else if (h.expands) subsOf(h.body).forEach(inner);
  }
}
function gitOf(c) { // git's argv: { C: [-C dirs], config: [-c and --config-env values], sub, rest }, or null when not git
  const a = c.argv, g = { C: [], config: [] };
  if (base(a[0]) !== 'git') return null; let j = 1;
  for (let t = a[j]; j < a.length; t = a[++j]) {
    if (t === '-C') g.C.push(a[++j] ?? '');
    else if (t === '-c' || t === '--config-env') g.config.push(a[++j] ?? '');
    else if (t.startsWith('--config-env=')) g.config.push(t.slice(13));
    else if (GIT_VALUE.has(t)) j++;
    else if (!t.startsWith('-')) break;
  }
  return Object.assign(g, { sub: a[j] ?? null, rest: a.slice(j + 1) });
}
function configOp(rest) { // a `git config` write: { key, value (null for an unset), scoped } or { section }; null for a read
  const pos = [], flags = [];
  for (let j = 0; j < rest.length; j++) { const t = rest[j];
    if (t === '--') { pos.push(...rest.slice(j + 1)); break; } else if (!t.startsWith('-') || t === '-') pos.push(t); else if (flags.push(t) && CFG_VALUE.has(t)) j++;
  }
  let mode = flags.find((f) => /^--(unset|unset-all|add|replace-all|remove-section|rename-section)$/.test(f))?.slice(2) ?? null;
  if (!mode && CFG_SUBS.has(pos[0])) mode = pos.shift();
  const scoped = flags.some((f) => CFG_SCOPE.test(f));
  if (mode === 'remove-section' || mode === 'rename-section') return { section: pos[0] ?? '' };
  if (mode === 'get' || mode === 'list' || mode === 'edit' || flags.some((f) => CFG_READ.test(f))) return null;
  if (mode === 'unset' || mode === 'unset-all') return { key: pos[0] ?? '', value: null, scoped };
  return mode || pos.length >= 2 ? { key: pos[0] ?? '', value: pos[1] ?? null, scoped } : null;
}
// The real top, main checkout and common directory's parent of the directory git runs in (opts.top, or its -C): one rev-parse spawn (2000 ms).
// The main checkout is the common directory's parent when that directory is named .git, else the top (a separate git dir, a submodule),
// and null in a linked worktree of such a repository (its git dir is not the common dir): git cannot name it there (R2-1).
function checkouts(g, opts) {
  const dir = g.C.reduce((d, x) => resolve(d, x), g.C.length ? opts.cwd : opts.top ?? opts.cwd);
  const r = spawnSync('git', ['-C', dir, 'rev-parse', '--show-toplevel', '--git-common-dir', '--git-dir'], { encoding: 'utf8', timeout: 2000, killSignal: 'SIGKILL', stdio: ['ignore', 'pipe', 'ignore'], detached: true });
  try { if (r.pid > 0) process.kill(-r.pid, 'SIGKILL'); } catch { /* the process group is gone */ }
  const [top, common, gd] = r.status === 0 ? r.stdout.split('\n') : []; if (!top || !common) return null;
  const c = resolve(dir, common), beside = basename(c) === '.git', linked = Boolean(gd) && real(resolve(dir, gd)) !== real(c);
  return { top: real(top), main: beside ? real(dirname(c)) : linked ? null : real(top), common: real(dirname(c)) };
}
function skipsHooks(args) {
  for (const t of args) {
    if (t === '--') break;
    if (/^--no-verif?$/.test(t)) return true;
    if (t === '--no-verify') return true;
  }
  return false;
}
function commitN(args) { // commit's short cluster holding n before any of mFCct (-n, -an; not -mnote)
  for (let j = 0; j < args.length && args[j] !== '--'; j++) {
    if (COMMIT_LONG.test(args[j])) j++;
    else for (let k = 1, t = args[j]; shortOpt(t) && k < t.length; k++) {
      if (t[k] === 'n') return true; else if ('mFCct'.includes(t[k])) { if (k === t.length - 1) j++; break; }
    }
  }
  return false;
}
function isHusky(a) {
  const name = base(a[0]), isH = (v) => /^husky(@|$)/.test(v ?? ''), w = a.slice(1).filter((t) => !t.startsWith('-'));
  if (name === 'husky' || (['npx', 'bunx', 'pnpx'].includes(name) && isH(w[0]))) return true;
  if (['pnpm', 'yarn', 'npm', 'bun'].includes(name) && ((['exec', 'dlx', 'x'].includes(w[0]) && isH(w[1])) || (['pnpm', 'yarn'].includes(name) && isH(w[0])))) return true;
  return (name === 'node' || name === 'bun') && a.slice(1).some((t) => HUSKY_BIN.test(t));
}
function noVerify(c, g) {
  if (c.assigns.some((x) => x.name === 'HUSKY')) return hit('no-verify', WHY.huskyEnv);
  if (isHusky(c.argv)) return hit('no-verify', WHY.husky);
  return g && NO_VERIFY_SUBS.has(g.sub) && (skipsHooks(g.rest) || (g.sub === 'commit' && commitN(g.rest))) ? hit('no-verify', WHY.noVerify(g.sub)) : null;
}
function hooksPath(c, g, op, opts) {
  if (c.assigns.some((x) => /^GIT_CONFIG_(PARAMETERS|KEY_\d+)$/.test(x.name) && /hookspath|[$`]/i.test(x.value))) return hit('hooks-path-override', WHY.hooksEnv);
  if (!g) return null;
  if (g.config.some((k) => k.split('=')[0].toLowerCase() === 'core.hookspath')) return hit('hooks-path-override', WHY.hooksC);
  if (op?.section !== undefined) return op.section.toLowerCase() === 'core' ? hit('hooks-path-override', WHY.section) : null;
  if (op?.key?.toLowerCase() !== 'core.hookspath') return null;
  const v = trim(op.value ?? ''), h = trim(HOOKS), husky = h.startsWith('.husky/'), local = op.value !== null && !op.scoped;
  let at;
  if (local) {
    if (husky && (v === h || v === `./${h}`)) return null;
    const dir = isAbsolute(v) && v.endsWith(`/${h}`) ? real(v.slice(0, -h.length - 1)) : null, st = v === `$(git rev-parse --show-toplevel)/${h}`, cm = v === `${COMMON}/${h}`;
    if (dir || st || cm) at = checkouts(g, opts);
    if (cm && (!at || at.common === at.main)) return null; // the common form names the main checkout only beside a .git
    if (at && at.main !== null && (dir === at.main || (st && at.top === at.main))) return null; // real: macOS /var
  }
  if (!husky && (v === h || v === `./${h}`)) return hit('hooks-path-override', WHY.relative());
  return hit('hooks-path-override', WHY.hooksWrite(local ? (at === undefined ? checkouts(g, opts) : at) : null)); // one spawn at most
}
function ownerForm(c) { // HARNESS_LANDING=owner git [-C DIR] merge|commit|push ..., no substitution, at depth 0
  const w = c.words.map((x) => x.v);
  if (c.depth !== 0 || c.loop || c.words[0]?.q || w[0] !== 'HARNESS_LANDING=owner' || base(w[1]) !== 'git') return false;
  return ['merge', 'commit', 'push'].includes(w[w[2] === '-C' ? 4 : 2]) && !w.some((v) => /\$\(|`/.test(v));
}
// Blocks: (a) an assign of it but the owner form's; (b) an unquoted-first word HARNESS_LANDING= or +=, anywhere but the
// owner form's first; (c) env -u; (d) it named by a builtin that sets or clears a name, or printf -v. Other mentions pass.
function landing(c) {
  const own = ownerForm(c), a = c.argv, p = base(a[0]), named = (t) => /^HARNESS_LANDING(\+?=|$)/.test(t);
  let pv = false;
  for (let j = 1; p === 'printf' && j < a.length && a[j].startsWith('-') && a[j] !== '--'; j++) pv ||= a[j] === '-vHARNESS_LANDING' || (a[j] === '-v' && a[j + 1] === 'HARNESS_LANDING');
  if ((!own && c.assigns.some((x) => x.name === 'HARNESS_LANDING')) || c.words.some((x, k) => !(own && k === 0) && !x.q && /^HARNESS_LANDING\+?=/.test(x.v))
    || c.unsets.includes('HARNESS_LANDING') || (LAND_NAMES.has(p) && a.slice(1).some(named)) || pv) return hit('landing-override', WHY.landing);
  return own ? hit('landing-override', WHY.owner, true) : null;
}
function hostOverride(c) {
  const name = base(c.argv[0]);
  const set = c.words.some((x) => !x.q && HOST_VAR.test(NAME_EQ.exec(x.v)?.[1] ?? '')) || c.assigns.some((x) => HOST_VAR.test(x.name));
  const dropped = (name === 'unset' || (name === 'export' && c.argv.includes('-n'))) && c.argv.slice(1).some((t) => HOST_VAR.test(t));
  return set || dropped || c.unsets.some((t) => HOST_VAR.test(t)) || c.clear || c.execC ? hit('host-override', WHY.host) : null;
}
function tailFollows(rest) { // -f or -F in a cluster, or --follow[=...]; -n 20 takes a value
  for (let j = 0; j < rest.length && rest[j] !== '--'; j++) {
    const t = rest[j];
    if (t === '--follow' || t.startsWith('--follow=')) return true;
    for (let k = 1; shortOpt(t) && k < t.length; k++) if (t[k] === 'f' || t[k] === 'F') return true; else if ('ncsb'.includes(t[k])) { if (k === t.length - 1) j++; break; }
  }
  return false;
}
function unboundedWait(c, line, opts) {
  if (!(opts.background || line.bg) || c.timed) return null;
  const name = base(c.argv[0]), a = c.argv.slice(1), pid = a.some((t, k) => t.startsWith('--pid=') || (t === '--pid' && k + 1 < a.length));
  return c.loop || name === 'watch' || (name === 'tail' && tailFollows(a) && !pid) ? hit('unbounded-wait', WHY.wait) : null;
}
function fullVerify(c, opts) {
  if (!opts.agentId) return null;
  const a = c.argv, name = base(a[0]), sh = SHELLS.has(name) || name === 'source' || name === '.' ? shellArgs(a) : null;
  let at = name === 'run-gates.sh' ? 0 : name === 'harness' && a[1] === 'gates' ? 1 : -1;
  if (sh && sh.script === null && !sh.syntax && sh.at > 0 && base(a[sh.at]) === 'run-gates.sh') at = sh.at;
  return at >= 0 && !a.slice(at + 1).some((t) => t === '--list' || t === '--since' || t.startsWith('--since=')) ? hit('full-verify-executor', WHY.full) : null;
}
function codexBackground(c, line) {
  const name = base(c.argv[0]);
  const runs = RUNNERS.has(name) || ((name === 'node' || name === 'bun') && c.argv.slice(1).some((t) => SCRIPT_RUNNERS.has(base(t))));
  return line.bg && runs ? hit('codex-background', WHY.codex) : null;
}
function remoteChange(g, op) {
  const first = g?.sub === 'remote' ? g.rest.find((t) => !t.startsWith('-')) : null;
  return REMOTE_SUBS.has(first) || /^remote\.[^.]+\.(url|pushurl)$/i.test(op?.key ?? '') ? hit('remote-change', WHY.remote, true) : null;
}
// null when allowed, else the first hit that is not an owner one { rule, reason }, else the first owner hit { rule, reason,
// owner: true }. top: the repository top of cwd; background: run_in_background; agentId: the input's agent_id. Never throws.
export function check(command, { cwd = process.cwd(), top = null, background = false, agentId = null } = {}) {
  try {
    const line = { cmds: [], bg: false, landing: false };
    collect(typeof command === 'string' ? command : '', 0, false, line);
    const opts = { cwd, top, background, agentId }, runsGit = line.cmds.some((c) => base(c.argv[0]) === 'git');
    const found = line.landing ? [hit('landing-override', WHY.landing)] : [];
    for (const c of line.cmds) {
      const g = gitOf(c), op = g?.sub === 'config' ? configOp(g.rest) : null;
      found.push(noVerify(c, g), hooksPath(c, g, op, opts), landing(c), runsGit ? hostOverride(c) : null,
        unboundedWait(c, line, opts), fullVerify(c, opts), codexBackground(c, line), remoteChange(g, op));
    }
    // the project rules after every built-in one, so a project rule named like a built-in hides none
    for (const c of line.cmds) for (const r of OWN.kept) if (((r.re.lastIndex = 0), r.re.test(c.raw))) found.push(hit(r.name, r.reason, r.owner));
    const hits = found.filter(Boolean);
    return hits.find((h) => !h.owner) ?? hits[0] ?? null;
  } catch { return null; }
}
// One line of at most ASK_MAX characters: each run of control, format (bidi, zero-width), line and paragraph
// separator characters becomes one space, the middle `part` is clipped to fit.
function askLine(head, part, tail) {
  const room = Math.max(0, ASK_MAX - head.length - tail.length), clean = (s) => s.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ');
  let middle = clean(part); if (middle.length > room) middle = `${middle.slice(0, Math.max(0, room - 1))}\u2026`;
  return clean(`${head}${middle}${tail}`).slice(0, ASK_MAX);
}
// True when the host can put an owner-class hit to the owner: Claude Code (CLAUDE_PROJECT_DIR set, neither
// CODEX_THREAD_ID nor a ZCODE_* name in `env`) in a permission mode that asks (ASK_MODES).
export function askable(input, env) {
  const e = env ?? {}; if (typeof e.CLAUDE_PROJECT_DIR !== 'string' || e.CLAUDE_PROJECT_DIR === '') return false;
  if ('CODEX_THREAD_ID' in e || Object.keys(e).some((name) => name.startsWith('ZCODE_'))) return false;
  return ASK_MODES.has(input?.permission_mode);
}
// The hook's answer to `hit` ({ exit, stdout?, stderr? }), pure: null exits 0 silently; an owner-class hit the host can ask
// exits 0 with a PreToolUse `ask`; any other exits 2 with `BLOCKED (<rule>): <reason>`, an owner one ending with `! <command>`.
export function decide(hit, { input = {}, env = {} } = {}) {
  if (!hit) return { exit: 0 };
  if (hit.owner && askable(input, env)) {
    const text = askLine('Owner key: ', hit.reason, ' Approve to run it as the owner.');
    const answer = { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: text } };
    return { exit: 0, stdout: JSON.stringify(answer) };
  }
  const owner = hit.owner ? ` The owner runs it: \`! ${String(input?.tool_input?.command ?? '').trim()}\`.` : '';
  return { exit: 2, stderr: `BLOCKED (${hit.rule}): ${hit.reason}${owner}\n` };
}
async function main() {
  try {
    let raw = ''; for await (const chunk of process.stdin) raw += chunk;
    const input = JSON.parse(raw || '{}');
    if (input?.tool_name !== 'Bash') return 0;
    const cwd = input.cwd || process.env.CLAUDE_PROJECT_DIR || process.cwd();
    const agentId = typeof input?.agent_id === 'string' && input.agent_id ? input.agent_id : null;
    const hit = check(String(input?.tool_input?.command ?? ''), { cwd, top: findTop(cwd) ?? null, background: input?.tool_input?.run_in_background === true, agentId });
    const answer = decide(hit, { input, env: process.env });
    if (answer.stdout) process.stdout.write(`${answer.stdout}\n`);
    if (answer.stderr) process.stderr.write(answer.stderr);
    return answer.exit;
  } catch { return 0; } // never block on a parse failure
}
// Run only as the entry script, by REAL paths (import.meta.url is symlink-resolved, argv[1] is not: macOS /tmp, a
// symlinked hooks directory); exitCode, not exit(): a macOS pipe is written asynchronously and the ask JSON must arrive whole.
const isEntry = () => Boolean(process.argv[1]) && real(process.argv[1]) === real(fileURLToPath(import.meta.url));
if (isEntry()) process.exitCode = await main();
