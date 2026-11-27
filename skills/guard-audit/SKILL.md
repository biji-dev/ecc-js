---
name: guard-audit
description: "Use when checking that the gated harness's command guard and git hooks still refuse what they must and allow what they should: runs the guard matrix of real commands, counts each week's refusals by kind (a real catch, a habit, a false alarm, a self-failure), and checks the hooks are intact in every install on a host. Not for a repository's own security review (security-review) or tuning agent configuration (harness-audit)."
when_to_use: "Before a harness release, after a guard change, in the weekly round, or when the owner asks whether a refusal was right. Read-only on repositories."
metadata:
  origin: ecc-js
  version: 1
---

# Guard audit

The guard's job in one page: does it still stop what matters, and what does it
stop that it should not. The runtime command is `harness guard`
(`skills/harness-bootstrap/runtime/guard/`).

## When to Use

- Before a harness release or after any change to the command guard or the git hooks.
- In the weekly round, to see the week's refusals by kind.
- When the owner asks whether one refusal was right.

## How It Works

1. `harness guard matrix` runs every row of the guard matrix against this
   runtime's command guard, edit guard and git stubs, and prints
   `MATRIX <passed>/<total>`; anything below all passing fails.
2. `harness guard audit` prints one page and writes it to
   `<harness home>/guard-audit/<date>.md`. Its sections: the matrix; every
   command-guard rule against its cited real command; the window's refusals
   from the guard log by kind, from the iteration review's classifier (real,
   habit, false alarm, self-failure, owner key, other, asks and fail-opens),
   with the false alarms and the unknown rules to look at; and whether each
   install on this host still has its bindings, stubs, absolute
   core.hooksPath and own hooks intact. `--days <n>` sets the window (7 by
   default, 1 to 90); `--no-matrix` leaves the matrix out. It exits 1 when
   the page has findings.
3. `harness guard check` runs the same hooks check for one repository, the one
   up from the current directory or the directory given.
4. Known limits and accepted findings live in the runtime at
   `runtime/guard/known-limits.md`. A limit row of the matrix passes only when
   it is listed there with its backstop. A rule with no cited real command is a
   finding unless it is accepted there.
5. The Git layer note there: a refused `git branch -M <mainline>` from another
   branch leaves that branch deleted (git removes the old name first); the
   mainline and origin are unchanged, and the refusal prints the restore
   command.

## Examples

```bash
harness guard matrix   # MATRIX 76/76
harness guard audit --no-matrix
harness guard check
```
