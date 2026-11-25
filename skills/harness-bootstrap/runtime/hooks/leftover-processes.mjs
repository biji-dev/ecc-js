// harness hook leftover-processes (harness v14, slice S2). [M] mechanism (ships as-is).
// `harness hook leftover-processes` spawns this for Claude Code, Codex and ZCode alike. It reads the host's hook JSON
// on stdin, moves to the session's directory (input.cwd, when it is one) so the template's b() calls
// load that repository's .agents/harness.json, imports templates/leftover-processes.mjs from this runtime and
// runs its main. The template prints the host's answer (hookSpecificOutput.additionalContext) itself.
// The shim checked only the spawning process's directory: after the move, no .agents/harness.json from
// here up to the repository top (the first directory with .git, as bindings.mjs findTop; F-15) means no
// harness here, so the hook is a silent exit 0 and the template is never imported.
// A session hook never fails a turn: any throw, or input that does not parse, is exit 0.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { skillRootFromUrl } from '../lib/paths.mjs';

const NAME = 'leftover-processes';

try {
  let raw = '';
  for await (const chunk of process.stdin) raw += chunk;
  const input = JSON.parse(raw || '{}');
  if (input && typeof input.cwd === 'string' && fs.statSync(input.cwd, { throwIfNoEntry: false })?.isDirectory()) process.chdir(input.cwd);
  let dir = process.cwd();
  while (!fs.statSync(path.join(dir, '.agents', 'harness.json'), { throwIfNoEntry: false })?.isFile()) {
    if (fs.existsSync(path.join(dir, '.git')) || path.dirname(dir) === dir) process.exit(0);
    dir = path.dirname(dir);
  }
  const runtimeDir = skillRootFromUrl(import.meta.url);
  const { main } = await import(pathToFileURL(path.join(runtimeDir, 'templates', `${NAME}.mjs`)).href);
  await main(raw);
} catch {
  // nothing: the turn goes on
}
process.exit(0);
