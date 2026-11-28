// harness git-hook (harness v14, slice S4, C4 and DEC-42). [M] mechanism (ships as-is).
/**
 *   harness git-hook <pre-commit|pre-merge-commit|reference-transaction|pre-push> [args...]
 *
 * answers one git hook for a repository's .githooks/ stub (runtime/stubs/index.mjs): reads stdin whole for
 * reference-transaction and pre-push (the other two get none and never wait on it), imports
 * runtime/git-hooks/<name>.mjs in this process and resolves to what its run({args, stdin, ctx, env})
 * resolves to: 0 passes, 1 refuses. Refusals print `harness: <rule>: <message>` (the checks written in
 * node) or the commit guard's own `harness guard: REFUSE - <message>`, and append a deny line to the guard
 * log (runtime/guard/log.mjs).
 *
 * G9: a throw from a hook module is refused when the change touches the mainline (pre-commit and
 * pre-merge-commit: the current branch is it; reference-transaction and pre-push: stdin names
 * refs/heads/<it>, or the mainline cannot be told) and passes otherwise, each with one stderr line and a
 * guard-log line (deny or failopen, rule guard-error). The mainline there is the stub's baked name
 * (HARNESS_STUB_MAINLINE, DEC-58) when it is a valid one, so a working-tree edit of harness.json never
 * decides it; the working tree's harness.json only when the stub gave none. No name or an unknown one:
 * usage, exit 1.
 *
 * C7: the only static imports are node: built-ins, so this file loads even when another runtime file is
 * missing (a hook module that does not load is a throw, and G9 answers it). The four hook names are this
 * file's own constant; the guard log is imported inside failSafe, and when that import fails failSafe
 * still writes its stderr line and returns the same code, with no log line.
 *
 * A hook's 127 is returned as 1: the stubs read the shim's 127 as "no node can run the runtime" and take
 * the missing-runtime path, so a .githooks/<name>.local that exits 127 must never reach them as 127.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

// the same four names as STUB_NAMES in runtime/stubs/index.mjs, kept here so this file imports nothing else
const HOOK_NAMES = ['pre-commit', 'pre-merge-commit', 'reference-transaction', 'pre-push'];
const USAGE = 'harness git-hook: usage: harness git-hook <pre-commit|pre-merge-commit|reference-transaction|pre-push> [args...]';
const WITH_STDIN = new Set(['reference-transaction', 'pre-push']);

// G9 must answer even when a hook module does not load, so it reads git with its own few lines.
function gitLine(args) {
  try {
    return execFileSync('git', args, { cwd: process.cwd(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
}

function repoTop() {
  const top = gitLine(['rev-parse', '--show-toplevel']);
  if (top) return top;
  const common = gitLine(['rev-parse', '--git-common-dir']);
  const abs = common ? path.resolve(process.cwd(), common) : '';
  return abs && path.basename(abs) === '.git' ? path.dirname(abs) : null;
}

const redact = (remote) => String(remote ?? '').replace(/\/\/[^/]*@/, '//');

async function readStdin() {
  const chunks = [];
  for await (const c of process.stdin) chunks.push(c);
  return Buffer.concat(chunks);
}

/** The mainline .agents/harness.json at top names now: {name, known, project}. */
function mainlineNow(top) {
  if (!top) return { name: 'main', known: true, project: null };
  let data;
  try {
    const text = fs.readFileSync(path.join(top, '.agents', 'harness.json'), 'utf8');
    data = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
  } catch (e) {
    if (e && (e.code === 'ENOENT' || e.code === 'ENOTDIR')) return { name: 'main', known: true, project: null };
    return { name: 'main', known: false, project: null };
  }
  const obj = data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  const v = Array.isArray(obj.mainline) ? obj.mainline[0] : obj.mainline;
  const project = typeof obj.project === 'string' && obj.project ? obj.project : null;
  return { name: typeof v === 'string' && v ? v : 'main', known: true, project };
}

/**
 * The stub's mainline (HARNESS_STUB_MAINLINE), or null: unset, no branch name, or a leading -. The same check
 * as runtime/git-hooks/common.mjs stubMainline, restated here because this file imports only node: (C7).
 */
function stubMainline(env) {
  const v = env && typeof env.HARNESS_STUB_MAINLINE === 'string' ? env.HARNESS_STUB_MAINLINE : '';
  return /^[A-Za-z0-9._/-]+$/.test(v) && !v.startsWith('-') ? v : null;
}

/** What ran, for the guard log: the hook name, the state of a transaction, the remote of a push. */
function cmdOf(name, args) {
  if (name === 'reference-transaction') return `${name} ${args[0] ?? ''}`.trim();
  if (name === 'pre-push') return `${name} ${redact(args[0])}`.trim();
  return name;
}

/** The guard log's appendGuardLog, or null when runtime/guard/log.mjs does not load. */
async function guardLog() {
  try {
    const { appendGuardLog } = await import(new URL('../guard/log.mjs', import.meta.url).href);
    return typeof appendGuardLog === 'function' ? appendGuardLog : null;
  } catch {
    return null;
  }
}

/** G9: a hook that threw. Refused when the change touches the mainline, else passed; both logged when the log loads. */
async function failSafe(name, args, stdin, ctx, error) {
  const first = String(error && error.message ? error.message : error).split('\n')[0];
  const top = repoTop();
  const now = mainlineNow(top);
  const stub = stubMainline(process.env);
  // G9-M: with the stub's name the mainline is known; the working tree gives only the project for the log
  const m = stub ? { ...now, name: stub, known: true } : now;
  let touches;
  if (name === 'pre-commit' || name === 'pre-merge-commit') {
    touches = gitLine(['symbolic-ref', '--short', '-q', 'HEAD']) === m.name;
  } else {
    // the ref is the third field of a transaction line (<old> <new> <ref>) and of a push line (the remote ref)
    const ref = `refs/heads/${m.name}`;
    touches = !m.known || stdin.toString('utf8').split('\n').some((l) => l.trim().split(/\s+/)[2] === ref);
  }
  const entry = { project: m.project, top, session: null, host: ctx.host ?? null, rule: 'guard-error', reason: first, cmd: cmdOf(name, args) };
  const code = touches ? 1 : 0;
  if (touches) {
    process.stderr.write(`harness git-hook ${name}: ${first}; the change to ${m.name} is refused until the runtime works (harness doctor).\n`);
  } else {
    process.stderr.write(`harness git-hook ${name}: ${first}; passed (the change is not to ${m.name}).\n`);
  }
  const append = await guardLog();
  if (append) append(ctx.home, { ...entry, decision: touches ? 'deny' : 'failopen' });
  return code;
}

export async function run(argv, ctx) {
  const [name, ...args] = argv;
  if (name === undefined || !HOOK_NAMES.includes(name)) {
    process.stderr.write(`${USAGE}\n`);
    return 1;
  }
  const stdin = WITH_STDIN.has(name) ? await readStdin() : Buffer.alloc(0);
  let code;
  try {
    const mod = await import(new URL(`../git-hooks/${name}.mjs`, import.meta.url).href);
    code = await mod.run({ args, stdin, ctx, env: process.env });
  } catch (error) {
    return failSafe(name, args, stdin, ctx, error);
  }
  return code === 127 ? 1 : code;
}
