// harness git stubs (harness v14): a placeholder from slice S0; slice S4 owns this file and builds it.
// Once built, writeStubs writes .githooks/{pre-commit,pre-merge-commit,reference-transaction,pre-push}
// under top, each a short POSIX sh stub that execs the shim's `git-hook <name>`, and returns the
// paths written. S2's migrate calls it. Until then it writes nothing.
// eslint-disable-next-line no-unused-vars -- the placeholder takes the contract's argument and reads none
export function writeStubs({ top }) {
  return { written: [] };
}
