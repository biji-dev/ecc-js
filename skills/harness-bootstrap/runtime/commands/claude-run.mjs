// harness claude-run (harness v14): a stub until slice S3 builds it. S3 owns this file.
// It writes NOT BUILT claude-run (S3) to stderr and exits 3 (runtime/harness.mjs dispatches here).
export async function run(_argv, _ctx) {
  process.stderr.write('NOT BUILT claude-run (S3)\n');
  return 3;
}
