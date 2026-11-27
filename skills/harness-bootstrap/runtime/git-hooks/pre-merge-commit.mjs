// harness git-hook pre-merge-commit (harness v14, slice S4, C4). [M] mechanism (ships as-is).
// A clean merge's commit: the steps of pre-commit.mjs but runPrecommit. The guard runs as $0
// pre-merge-commit, which it reads as a merge (a merge of a branch that still holds a row refuses).
import { commitHook } from './pre-commit.mjs';

export function run(opts) {
  return commitHook('pre-merge-commit', opts);
}
