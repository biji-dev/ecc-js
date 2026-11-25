---
name: iteration-review
description: "Use when asking how the gated harness did today or this week, whether a measure is normal for this repository, what slowed a unit down, or what the harness cost against the product it shipped. Reads the host's session transcripts, run ledgers and git history read-only, writes one short daily note per repository under the harness home, and twice a week one review across every host. Not for setting up or upgrading a harness (harness-bootstrap) or tuning agent configuration (harness-audit)."
when_to_use: "The owner asks how the harness did, why a unit was slow, or what a measure means; the daily schedule runs it at 06:00; a week review runs Monday and Wednesday. Never edits a repository."
metadata:
  origin: ecc-js
  version: 1
---

# Iteration review

One note per repository per day, and one review per week across hosts, from the
records the harness already writes. The runtime command is `harness review`
(`skills/harness-bootstrap/runtime/review/`); this skill says when to run it and how
to read what it prints.

## When to Use

- The owner asks how today or this week went, or why a unit took as long as it did.
- A measure looks wrong and the question is whether it is normal for this repository.
- The weekly round needs its numbers: product landed, time by cause, test time,
  guard refusals, spend, quality.

## How It Works

1. `harness review daily [--repo <path>]` reads the transcripts, run ledgers and
   git history for one day and writes `daily/<project>/<date>.json` and `.md` under
   the harness home, plus a gitignored copy in the repository's `.agents/harness/daily/`.
2. Each measure is judged against the repository's own last 14 days, the fleet,
   and a few fixed alarms; a flag names its likely cause and its evidence.
3. `harness review week` gathers every host's notes over ssh and writes one
   review; `harness review unit <id>` explains one unit.

## Examples

```bash
harness review daily            # today's note for the repository at cwd
harness review unit SHOP-12     # one unit, step by step
harness review week             # the twice-weekly review across hosts
```
