#!/usr/bin/env node
// harness-bootstrap harness (harness v14): the host runtime's CLI. [M] mechanism (ships as-is).
/**
 *   harness <command> [args...]
 *
 * runs runtime/commands/<command>.mjs, whose `export async function run(argv, ctx)` resolves to the
 * exit code. ctx is {top, bindings, home, runtimeDir, host}:
 *   top         the nearest directory up from cwd holding .agents/harness.json, or null
 *   bindings    loadBindings(): {top, data, source, errors}
 *   home        $HARNESS_HOME, else ~/.agents/harness
 *   runtimeDir  this copy's root, the directory holding runtime/, templates/ and SKILL.md
 *   host        host.json's `host` under home, or null
 * Sibling files are found from import.meta.url, never from a repository's scripts/.
 *
 * exit: what the command resolves to; 0 for no command or --help (the table on stdout); 2 for an
 * unknown command (usage on stderr); 1 when the command throws (one line, `harness: <message>`).
 * Outside a repository and with no home it prints only what was asked for.
 */
// Only node: modules are imported statically: ESM links every static import before this file's code runs,
// so an older node would fail inside one of them before the major check below could say why.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// DEC-63: the shim exports the major of the node harness install ran under. An older node refuses here with
// one line and 127 (the git stubs read it as a missing runtime). install (the remedy) and doctor (the
// diagnosis) still run. An unset or empty HARNESS_NODE_MAJOR (a direct run) is no check.
const bakedMajor = process.env.HARNESS_NODE_MAJOR;
if (typeof bakedMajor === 'string' && /^[1-9][0-9]*$/.test(bakedMajor) && !['install', 'doctor'].includes(process.argv[2])
  && Number(process.versions.node.split('.')[0]) < Number(bakedMajor)) {
  try {
    fs.writeSync(2, `harness: node ${process.execPath} is v${process.versions.node}, older than the v${bakedMajor} harness install used; run harness install\n`);
  } catch { /* stderr is gone */ }
  process.exit(127);
}

const { findTop, loadBindings } = await import('./lib/bindings.mjs');
const { COMMANDS, harnessHome, hostFile, skillRootFromUrl } = await import('./lib/paths.mjs');

const USAGE = 'usage: harness <command> [args...]';

function help() {
  const names = Object.keys(COMMANDS);
  const width = Math.max(...names.map((n) => n.length));
  const rows = names.map((n) => `  ${n.padEnd(width)}  ${COMMANDS[n].summary}`);
  return `${USAGE}\n\ncommands:\n${rows.join('\n')}\n`;
}

/** host.json's `host`, or null when the file is missing, unreadable or names none. */
function readHost(home) {
  try {
    const data = JSON.parse(fs.readFileSync(hostFile(home), 'utf8'));
    return data && typeof data.host === 'string' && data.host ? data.host : null;
  } catch {
    return null;
  }
}

async function main(argv) {
  const [cmd, ...rest] = argv;
  if (cmd === undefined || cmd === '--help' || cmd === '-h' || cmd === 'help') {
    process.stdout.write(help());
    return 0;
  }
  if (!Object.prototype.hasOwnProperty.call(COMMANDS, cmd)) {
    process.stderr.write(`harness: unknown command ${JSON.stringify(cmd)}\n${USAGE}\nharness --help lists the commands\n`);
    return 2;
  }
  const runtimeDir = skillRootFromUrl(import.meta.url);
  if (!runtimeDir) throw new Error(`cannot find the runtime root from ${import.meta.url}`);
  const home = harnessHome(process.env);
  const ctx = { top: findTop(process.cwd()), bindings: loadBindings(), home, runtimeDir, host: readHost(home) };
  const mod = await import(pathToFileURL(path.join(runtimeDir, 'runtime', 'commands', `${cmd}.mjs`)).href);
  if (typeof mod.run !== 'function') throw new Error(`${cmd}: the command exports no run function`);
  const code = await mod.run(rest, ctx);
  if (!Number.isInteger(code) || code < 0 || code > 255) throw new Error(`${cmd}: resolved ${JSON.stringify(code)}, not an exit code`);
  return code;
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (e) {
  const msg = e && e.message ? e.message : String(e);
  process.stderr.write(`harness: ${msg.split('\n')[0]}\n`);
  process.exitCode = 1;
}
