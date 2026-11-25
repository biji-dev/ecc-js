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

1. `harness guard matrix` runs every command in the matrix through the guard and
   prints `MATRIX <pass>/<total>`; anything below 100% fails.
2. `harness guard audit` writes one page: the matrix, the week's refusals by kind
   from the iteration review's classifier, and whether each install's hooks and
   stubs are intact.
3. A rule with no cited real command is a finding, never a refusal to keep.

## Examples

```bash
harness guard matrix          # MATRIX 44/44
harness guard audit           # one page for the weekly round
```
