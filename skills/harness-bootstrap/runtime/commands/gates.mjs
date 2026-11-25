// harness gates (harness v14): a stub until slice S3 builds it. S3 owns this file.
// It writes NOT BUILT gates (S3) to stderr and exits 3 (runtime/harness.mjs dispatches here).
export async function run(_argv, _ctx) {
  process.stderr.write('NOT BUILT gates (S3)\n');
  return 3;
}
