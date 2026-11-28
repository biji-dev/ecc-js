// harness runtime: the flag parser of the install-side commands (install, uninstall, rollback, doctor,
// version, host). [M] mechanism (ships as-is).
/**
 *   parseCommandArgs(argv, {flags: {name: 'boolean'|'string'}, usage}) -> {values} | {help: true} | {error}
 *
 * wraps node:util parseArgs (strict, no positionals). --help and -h are always accepted. A list flag
 * such as `--hosts claude,codex` is a string flag; splitList and parseHosts split it on commas.
 * usageExit prints what a command prints for --help (usage on stdout, 0) or an error
 * (`harness <cmd>: <error>` and the usage on stderr, 2), and returns null for parsed values.
 */
import { parseArgs } from 'node:util';

export const HOST_NAMES = Object.freeze(['claude', 'codex', 'zcode']);

function firstSentence(message) {
  const line = String(message ?? '').split('\n')[0].trim();
  const cut = line.search(/\. To specify a positional argument/);
  return cut > 0 ? line.slice(0, cut) : line;
}

export function parseCommandArgs(argv, { flags = {}, usage } = {}) {
  void usage;
  const options = { help: { type: 'boolean', short: 'h' } };
  for (const [name, type] of Object.entries(flags)) {
    if (type !== 'boolean' && type !== 'string') throw new TypeError(`flag ${name}: type ${JSON.stringify(type)} is not boolean or string`);
    options[name] = { type };
  }
  let values;
  try {
    ({ values } = parseArgs({ args: [...argv], options, strict: true, allowPositionals: false }));
  } catch (err) {
    return { error: firstSentence(err && err.message !== undefined ? err.message : err) };
  }
  if (values.help) return { help: true };
  const out = {};
  for (const [k, v] of Object.entries(values)) if (k !== 'help') out[k] = v;
  return { values: out };
}

/** A comma list: trimmed, empty items dropped. */
export function splitList(text) {
  return String(text ?? '').split(',').map((s) => s.trim()).filter(Boolean);
}

/** `--hosts claude,codex` -> {hosts: {claude: true, codex: true, zcode: false}}, or {error}; undefined stays undefined. */
export function parseHosts(text) {
  if (text === undefined) return { hosts: undefined };
  const names = splitList(text);
  if (names.length === 0) return { error: '--hosts needs a comma list of claude, codex, zcode' };
  const bad = names.filter((n) => !HOST_NAMES.includes(n));
  if (bad.length) return { error: `--hosts: unknown host ${bad.join(', ')} (known: ${HOST_NAMES.join(', ')})` };
  return { hosts: Object.fromEntries(HOST_NAMES.map((h) => [h, names.includes(h)])) };
}

/** For --help or an error: print as the command contract says and return the exit code; else null. */
export function usageExit(cmd, usage, parsed) {
  if (parsed.help) {
    process.stdout.write(`${usage}\n`);
    return 0;
  }
  if (parsed.error !== undefined) {
    process.stderr.write(`harness ${cmd}: ${parsed.error}\n${usage}\n`);
    return 2;
  }
  return null;
}
