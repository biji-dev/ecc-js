// harness guard (harness v14): a stub until slice S4 builds it. S4 owns this file.
// It writes NOT BUILT guard (S4) to stderr and exits 3 (runtime/harness.mjs dispatches here).
export async function run(_argv, _ctx) {
  process.stderr.write('NOT BUILT guard (S4)\n');
  return 3;
}
