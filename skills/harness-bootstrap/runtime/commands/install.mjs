// harness install (harness v14): a stub until slice S2 builds it. S2 owns this file.
// It writes NOT BUILT install (S2) to stderr and exits 3 (runtime/harness.mjs dispatches here).
export async function run(_argv, _ctx) {
  process.stderr.write('NOT BUILT install (S2)\n');
  return 3;
}
