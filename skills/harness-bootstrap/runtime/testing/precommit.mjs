// harness precommit (harness v14): a placeholder from slice S0; slice S3 owns this file and builds it.
// runtime/git-hooks/pre-commit.mjs (S4) calls runPrecommit after its landing and scope checks. Once
// built it runs bindings' precommit.cmd within precommit.timeoutSec, never a full suite, and
// resolves to the exit code. Until then it passes, so S4 can build before S3 lands.
// eslint-disable-next-line no-unused-vars -- the placeholder takes the contract's arguments and reads none
export async function runPrecommit({ top, bindings, staged }) {
  return 0;
}
