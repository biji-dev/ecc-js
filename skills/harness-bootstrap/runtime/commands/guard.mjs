// harness guard (harness v14, slice S4, W4). [M] mechanism (ships as-is).
/**
 *   harness guard matrix [--only <id,id,...>]
 *
 * runs the guard matrix with this runtime (runtime/guard/matrix.mjs runMatrix, runtimeDir ctx.runtimeDir):
 * every row of runtime/guard/matrix.json, or the rows --only names. It prints one
 * `MATRIX FAIL <id> want <expect> <rule> got <what>` line per failing row (an allow row's want is `allow`),
 * then `MATRIX <passed>/<total>`, and exits 0 when every row passes, else 1. An unknown id throws (exit 1).
 * The matrix builds its own scratch HOME, HARNESS_HOME and repositories and reads nothing from the cwd.
 * No subcommand, another one or another argument: one usage line on stderr, exit 1.
 */
import { runMatrix } from '../guard/matrix.mjs';

const USAGE = 'harness guard: usage: harness guard matrix [--only <id,id,...>]';

function usage() {
  process.stderr.write(`${USAGE}\n`);
  return 1;
}

const idsOf = (v) => String(v).split(',').map((s) => s.trim()).filter(Boolean);

export async function run(argv, ctx) {
  const [sub, ...rest] = argv;
  if (sub !== 'matrix') return usage();
  let only = null;
  for (let i = 0; i < rest.length; i += 1) {
    const a = rest[i];
    if (a === '--only' && i + 1 < rest.length) only = idsOf(rest[(i += 1)]);
    else if (a.startsWith('--only=')) only = idsOf(a.slice('--only='.length));
    else return usage();
  }
  const r = await runMatrix({ runtimeDir: ctx.runtimeDir, only });
  const lines = r.results.filter((x) => !x.ok).map((x) => `MATRIX FAIL ${x.id} want ${x.want} got ${x.got}`);
  lines.push(`MATRIX ${r.passed}/${r.total}`);
  process.stdout.write(`${lines.join('\n')}\n`);
  return r.passed === r.total ? 0 : 1;
}
