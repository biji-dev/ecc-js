// harness hook command-guard (harness v14, slice S4). [M] mechanism (ships as-is).
// `harness hook command-guard` spawns this for Claude Code, Codex and ZCode alike (PreToolUse, tool Bash). It
// reads the host's hook JSON on stdin, moves to the session's directory (input.cwd, when it is one) so the
// template's b() calls load that repository's .agents/harness.json, imports templates/command-guard.mjs from
// this runtime, and answers as the template's own main does: decide()'s stdout and stderr, its exit code.
// No .agents/harness.json from there up to the repository top (the first directory with .git, as bindings.mjs
// findTop) means no harness here: exit 0, no output, no log, and the template is never imported.
// Each hit is one guard-log line (runtime/guard/log.mjs): decision ask or deny. A throw is one failopen line
// with rule guard-error and exit 0; so is each EXTRA_RULES entry the guard dropped (DEC-44(1)) and each
// command-guard kind error of the bindings, once per hook process, before the guard answers. Input that does
// not parse is exit 0 with no log. No env value is ever logged.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { appendGuardLog } from '../guard/log.mjs';
import { readHost } from '../install/hostfile.mjs';
import { harnessHome, skillRootFromUrl } from '../lib/paths.mjs';

const firstLine = (e) => String(e && e.message !== undefined ? e.message : e).split('\n')[0];
const fileUrl = (...parts) => pathToFileURL(path.join(...parts)).href;

let raw = '';
let input;
let top = null;
try {
  for await (const chunk of process.stdin) raw += chunk;
  input = JSON.parse(raw || '{}');
  if (input && typeof input.cwd === 'string' && fs.statSync(input.cwd, { throwIfNoEntry: false })?.isDirectory()) process.chdir(input.cwd);
  let dir = process.cwd();
  while (!fs.statSync(path.join(dir, '.agents', 'harness.json'), { throwIfNoEntry: false })?.isFile()) {
    if (fs.existsSync(path.join(dir, '.git')) || path.dirname(dir) === dir) process.exit(0);
    dir = path.dirname(dir);
  }
  top = dir;
} catch {
  process.exit(0);
}

const home = harnessHome(process.env);
const command = typeof input?.tool_input?.command === 'string' ? input.tool_input.command : null;
const hostName = () => {
  try {
    const h = readHost(home);
    return h && typeof h.host === 'string' ? h.host : null;
  } catch {
    return null;
  }
};
const projectName = () => {
  try {
    const j = JSON.parse(fs.readFileSync(path.join(top, '.agents', 'harness.json'), 'utf8'));
    return j && typeof j.project === 'string' ? j.project : null;
  } catch {
    return null;
  }
};
const log = (decision, rule, reason) => appendGuardLog(home, {
  project: projectName(), top, session: input?.session_id ?? null, host: hostName(), decision, rule, reason, cmd: command,
});

try {
  const runtimeDir = skillRootFromUrl(import.meta.url);
  const guard = await import(fileUrl(runtimeDir, 'templates', 'command-guard.mjs'));
  if (input?.tool_name === 'Bash') {
    const { bindingErrors } = await import(fileUrl(runtimeDir, 'templates', 'scripts', 'lib', 'bindings.mjs'));
    for (const d of guard.DROPPED ?? []) log('failopen', 'guard-error', `bad binding: bindings.${d.module}.${d.name}[${d.index}]: ${d.why}; the guard drops it`);
    for (const line of bindingErrors()) if (line.includes('(command-guard:')) log('failopen', 'guard-error', `bad binding: ${line}`);
    const agentId = typeof input.agent_id === 'string' && input.agent_id ? input.agent_id : null;
    const background = input.tool_input?.run_in_background === true;
    const hit = guard.check(command ?? '', { cwd: process.cwd(), top, background, agentId });
    const answer = guard.decide(hit, { input, env: process.env });
    if (answer.stdout) process.stdout.write(`${answer.stdout}\n`);
    if (answer.stderr) process.stderr.write(answer.stderr);
    if (hit) log(String(answer.stdout ?? '').includes('"permissionDecision":"ask"') ? 'ask' : 'deny', hit.rule, hit.reason);
    process.exitCode = answer.exit === 2 ? 2 : 0;
  }
} catch (e) {
  log('failopen', 'guard-error', firstLine(e));
  process.exitCode = 0;
}
