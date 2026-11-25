// harness review (harness v14): a stub until slice S1 builds it. S1 owns this file.
// It writes NOT BUILT review (S1) to stderr and exits 3 (runtime/harness.mjs dispatches here).
export async function run(_argv, _ctx) {
  process.stderr.write('NOT BUILT review (S1)\n');
  return 3;
}
