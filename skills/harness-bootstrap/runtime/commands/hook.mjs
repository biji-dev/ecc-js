// harness hook (harness v14, slice S2). [M] mechanism (ships as-is).
/**
 *   harness hook <name> [args...]
 *
 * answers one agent host hook (Claude Code, Codex and ZCode alike): spawns
 * `node <runtimeDir>/runtime/hooks/<name>.mjs args...` with cwd at the repository top (ctx.top) and
 * stdin, stdout and stderr passed through, and resolves to the child's exit code as is (the guards
 * deny with 2). It never imports the adapter. <name> is one of HOOK_NAMES (runtime/wire/settings-merge.mjs).
 *
 * A hook never breaks a session (DEC-4): outside a harness repository (no .agents/harness.json up from
 * the cwd) it exits 0 at once and prints nothing; an adapter this runtime does not ship yet is exit 0
 * with one line on stderr. No name or an unknown name is exit 1 with one line on stderr, never 2,
 * which would block the tool call in Claude Code's PreToolUse. --help lists the names.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnFile } from '../lib/spawn.mjs';
import { HOOK_NAMES } from '../wire/settings-merge.mjs';

const USAGE = 'usage: harness hook <name> [args...]';

export async function run(argv, ctx) {
  const [name, ...args] = argv;
  if (name === '--help' || name === '-h') {
    process.stdout.write(`${USAGE}\n\nnames:\n${HOOK_NAMES.map((n) => `  ${n}\n`).join('')}`);
    return 0;
  }
  if (name === undefined || !HOOK_NAMES.includes(name)) {
    process.stderr.write(name === undefined ? `harness hook: ${USAGE}\n` : `harness hook: unknown hook ${JSON.stringify(name)} (one of ${HOOK_NAMES.join(', ')})\n`);
    return 1;
  }
  if (!ctx.top) return 0;
  const adapter = path.join(ctx.runtimeDir, 'runtime', 'hooks', `${name}.mjs`);
  if (!fs.existsSync(adapter)) {
    process.stderr.write(`harness hook: ${name} not built in this runtime\n`);
    return 0;
  }
  return spawnFile(adapter, args, { cwd: ctx.top, label: `harness hook ${name}` });
}
