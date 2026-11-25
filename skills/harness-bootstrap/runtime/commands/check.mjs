// harness check (harness v14): a stub until slice S5 builds it. S5 owns this file.
// It writes NOT BUILT check (S5) to stderr and exits 3 (runtime/harness.mjs dispatches here).
export async function run(_argv, _ctx) {
  process.stderr.write('NOT BUILT check (S5)\n');
  return 3;
}
