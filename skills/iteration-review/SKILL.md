---
name: iteration-review
description: "Use when asking how the gated harness did today or this week, whether a measure is normal for this repository, what slowed a unit down, or what the harness cost against the product it shipped. Reads the host's session transcripts, run ledgers and git history read-only, writes one short daily note per repository under the harness home, and twice a week one review across every host. Not for setting up or upgrading a harness (harness-bootstrap) or tuning agent configuration (harness-audit)."
when_to_use: "The owner asks how the harness did, why a unit was slow, or what a measure means; the daily schedule runs it at 06:00; a week review runs Monday and Wednesday. Never edits a repository."
metadata:
  origin: ecc-js
  version: 1
---

# Iteration review

One note per repository per day, and a cross-host review on Monday and Wednesday, from the
records the harness already writes. The runtime command is `harness review`
(`skills/harness-bootstrap/runtime/review/`); this skill says when to run it and how
to read what it prints.

## When to Use

- The owner asks how today or this week went, or why a unit took as long as it did.
- A measure looks wrong and the question is whether it is normal for this repository.
- The weekly round needs its numbers: product landed, time by cause, test time,
  guard refusals, spend, quality.

## How It Works

1. `harness review daily` scores yesterday (local time; `--date D` for another day)
   for every repository of this host in `$HARNESS_HOME/repos.json`, or the one named
   by `--repo <path>` or `--project <name>`. It reads the transcripts (Claude Code,
   Codex, ZCode), the run ledgers, the guard log and git history read-only, and writes
   `daily/<project>/<date>.json` (at most 2 KB) and `.md` (at most 40 lines) under the
   harness home. A copy goes to the repository's `.agents/harness/daily/` only when git
   ignores that path there; otherwise one line says why it was skipped
   (`--no-repo-copy`: no copy). A value it cannot measure is null, never 0.
2. A repository's first daily run backfills its last 14 days first, so the judge has a
   baseline on day one (`--no-backfill` skips that). `harness review backfill
   [--days N]` fills gaps later, under the harness home only.
3. Each measure is judged against the repository's own last 14 notes (p25..p75 widened
   x1.5, from 7 notes on), the other repositories of this host on the same day (from
   3), and the fixed alarms: harness share over 0.15; no product claim in 24 h while
   rows are ready; a full run over budget; test waits over 1 h per product unit;
   follow-ups growing two weeks running; a stall over 20 min; a harness unit at all,
   two back to back, or one over $60; a guard copy of over 200 lines in the repository;
   a new repository skill that names only a library (a `-traps` name or
   `metadata.packages`: `vendor-skill.md` puts those in the plugin). Every flag names
   its likely cause, whether that cause is normal, and up to three evidence lines.
4. `harness.share` is the harness units' share of the day's spend (of their hours when
   nothing was spent). Harness-class lines that land inside product work do not count,
   so a day with no harness unit reads 0.
5. `harness review week` (Monday and Wednesday, on the macOS host) reads every host's
   notes, the others over `ssh -o BatchMode=yes` (`harness review export` there), runs
   one read-only analyst per host and one synthesis, and writes
   `weekly/<YYYY-Www>-<mon|mid>.md`. It is given the previous week file and the newest
   `harness check` page, and never proposes again an item the check scored.
6. `harness review unit <id>` explains one unit; `harness review note` prints the
   latest note; `harness review deep <project|all>` prints its plan and runs one analyst
   per project only with `--yes`.

## Examples

```bash
harness review daily                       # yesterday, every repository of this host
harness review daily --repo . --dry-run    # what it would write for this repository
harness review note --project shop         # the latest note of one project
harness review unit SHOP-12                # one unit, step by step
harness review week                        # the twice-weekly review across hosts
harness review deep shop --since 2026-11-01   # the plan; add --yes to run it
```
