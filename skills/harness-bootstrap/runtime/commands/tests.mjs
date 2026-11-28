// harness tests (harness v14, slice S3, contract SK8): test-time reports. [M] mechanism (ships as-is).
/**
 *   harness tests time [--top <n>] [--json]
 *
 * times each bound test gate of the repository once (runtime/testing/time.mjs › timeTests): the
 * slowest test files, `TESTTIME <ms> <file>`, the top <n> (default 10), then the total and the gates
 * it could not time; `--json` prints one JSON object instead. The bindings are ctx.bindings' data.
 *
 * exit: timeTests' (0 when a file was timed, else 1); 2 with one line on stderr for any other
 * arguments, or outside a repository with .agents/harness.json.
 */
const USAGE = 'usage: harness tests time [--top <n>] [--json]';

export async function run(argv, ctx) {
  const usage = () => {
    process.stderr.write(`${USAGE}\n`);
    return 2;
  };
  if (argv[0] !== 'time') return usage();
  let topN = 10;
  let json = false;
  let topGiven = false;
  for (let i = 1; i < argv.length; i++) {
    if (argv[i] === '--json' && !json) json = true;
    else if (argv[i] === '--top' && !topGiven && /^[1-9][0-9]*$/.test(argv[i + 1] ?? '')) {
      topN = Number(argv[++i]);
      topGiven = true;
    } else return usage();
  }
  if (!ctx.top) {
    process.stderr.write('harness tests: not in a repository with .agents/harness.json\n');
    return 2;
  }
  // loaded here, so a command table check that imports every command needs no templates/ beside it
  const { timeTests } = await import('../testing/time.mjs');
  return timeTests({ top: ctx.top, data: ctx.bindings?.data ?? null, topN, json });
}
