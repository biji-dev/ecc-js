# Reference: the scope guard, the decision log and the state file

How a unit of work keeps the size it was approved at, and where its decisions go
so the next session — or the owner, months later — finds them. Both modes use it.
**Evidence:** a third project, a production multi-tenant platform, ~120 sessions:
one change request raised 28 questions and 16 open items mid-flow over five owner
rounds and sat 46 hours with no session running; its follow-ups file reached 254
rows, about 17% closed; its state files grew to 12–77 KB because nothing bounded
them.

**`[M]` mechanism · `[B]` binding**

## The Scope block

`[M]` Every unit above Trivial opens with three lines, written before
implementation:

```
In scope:  <what this unit changes>
Out of scope: <what a reader might expect and will not get>
Done when: <the checks, by command or observable result, that close it>
```

Optional, from a written acceptance brief where the project has one: **Must not**
lines (behaviour that must stay unchanged) and a **Verification plan** (which
command proves each "Done when").

`[M]` **Approval freezes it.** On Full, Gate 1 approves it; on Small it is frozen
when stated in the claim line. Every brief quotes it verbatim — a sub-agent that
cannot see the block cannot tell scope from drift.

`[M]` In plan mode the row's exit condition is "Done when", and the row's write set
is "In scope". The block still gets written, in the unit's state file; it is where
"Out of scope" lives.

## Classify every new item once

A review finding, an audit finding, a bug noticed in passing, a sub-agent's
suggestion, an owner's aside — each gets one class, the first time it appears.

| Class | Test | Goes to |
|---|---|---|
| **IN** | "Done when" needs it, or it is a defect in this unit's diff (whatever its severity) | the branch |
| **BLOCKER** | the unit cannot land or be verified without it | the branch + a `scope-in` decision row naming why |
| **CRITICAL** | a pre-existing or outside-the-diff defect in a never-auto category, or one that loses data, money or access | its own commit and test + a `scope-in` row; the owner is told at the next stop. Admitting it is not itself a stop unless its fix needs a product decision |
| **OUT** | everything else | **filed** (› Filing OUT) or **dropped**, a count under *Pushed back*; never fixed or raised again in this unit |

`[M]` **A pre-existing defect is OUT unless it is CRITICAL. "It's a one-liner" is
not a class.** Fixing an OUT item widens the diff past what was reviewed.

`[M]` **Filing OUT, by the relevance test** (`runner.md` › Shape). An OUT item
gets a follow-ups row only when it is a reproduced P0 or P1, work this unit owes and
defers (a `cut` area, a `SPLIT` remainder), an owner input (`Owner decides:` or
`Owner supplies:` in its why-it-waits cell) or the owner's own request; its
why-it-waits cell says `If never done: <what breaks>`, or it is dropped. A
reproduced P2 outside the diff goes to the doc's **30-day list**, dropped unscheduled
after 30 days. Everything else is dropped: a P3 outside the diff, a "could also", a
refactor idea, speculative hardening, anything that does not reproduce. **A finding
never becomes a plan row.** Deep reviews find more (`rules.md` §4); the filter is
relevance, not volume.
> Origin: one project held 1,547 open follow-ups, 1,331 of them P3; units filed 21
> to 48 rows each, some on screens the unit never touched.

`[M]` Severity and scope class are independent. Severity (P0–P3,
`gate-design.md`) decides whether a finding enters a fix round; the class decides
whether it belongs on this branch at all.

## The drift check — at every step boundary

`[M]` Compare each sub-agent report and recommendation with the Scope block and the
decision log. One that widens scope, or reverses a recorded decision, is labelled
**DRIFT** and rejected with a line under *Pushed back* — unless it is a BLOCKER or
CRITICAL, in which case it becomes a decision row saying what it reverses and why.

`[M]` The check applies to the main session's own recommendations: one that
changes between turns ("file it" → "fix it here") states the reversal and its
reason, or it does not change.

`[M]` **Push back.** Reject a finding that does not reproduce or is OUT; send back
a slice that deviated from its brief; tell the owner plainly when a request widens
the scope or contradicts a recorded decision, and propose OUT or a later unit. A
widening is a P decision: the owner decides, on a decision card; the decision is
logged.

`[M]` **A choice with a hidden cost is spelled out before it is taken** — an option
implying a new table, migration, endpoint, dependency or second platform says so:
in the card's option text when it is P or C, in the decision row's `Reversal`
cell when it is T. A hidden cost that is a one-way door — a migration, a public
contract, a second platform — makes the choice C, never T (`gate-design.md` ›
Who decides).
> Origin: an owner's "fix it here, fully" once added a table nobody had named.

## The decision sheet — Gate 1

`[M]` **Classify every open decision first** — P, C, T or H (`gate-design.md` ›
Who decides). Only **P and C** go on the sheet, each **once**, as a decision card:
the recommendation and why, two or three options with pros, cons, reversal cost and
the data behind them, and the default. **Each fact carries its source**, a
`file:line` or the search that found it; a claim of absence ("no secrets there",
"no other caller") without its search is marked `unchecked`. Approval accepts every
default the owner does not change. **T** decisions are taken now and listed under
*Decided* — one line each with its reversal cost — so the owner can strike one;
**H** never appears. Under the standing grant a reversible card whose kind the
`ASK` line does not list takes its recommendation as a `By: grant` row, and the
sheet goes to the digest.
> Origin: an owner's choice rested on an agent's unchecked "that folder holds no
> secrets"; the next step's investigation found a live key there.

`[M]` A P or C question found later is batched — at most one owner round per
working day — unless it blocks the next step or decides a never-auto category; then
it is asked now, as a card. A non-blocking one gets its default written as a
decision row of kind `default`, goes on the next owner round's sheet, and work
continues. The owner's answer confirms it or replaces it with a `reversal` row. A T
decision found later is decided, logged and listed at Gate 2 under **Decided for
you**.

`[M]` **Uncertainty about intent is a reason to ask, never a reason to hand the
session back** — ask with a card; never resolve a P or C silently and report it
later. **Uncertainty about technique is not** — decide it, write why, and list it.

## The decision log

`[M]` In the unit's state file, one table, rewritten in place:

```
| ID | Date | Class (P / C / T) | Card kind | Decision | By | Why | Rejected alternative | Reversal cost | Kind (scope-in / scope-out / reversal / default) |
```

`By` is `owner`, `owner-other` (the owner chose another option), `grant` (the
standing grant took the recommendation), `default` or `agent`; `By: agent` is
allowed only on a T row. `Card kind` is the card's (`gate-design.md` › Who decides).
A reversal row's Decision says `reverses DEC-n` and states the fact it adds; the
owner's promotion of a kind is a row with ID `KIND-<kind>` and a Decision starting
`promote`. Columns are read by name, so the retro's reversal rates come from here. `Reversal cost` says what undoing it takes —
`edit + tests`, `a migration`, `a customer-visible change`; a cost beyond `edit +
tests` makes the row C, not T.

plus **Scope changes** (each BLOCKER or CRITICAL admitted, with its id) and **Pushed
back** (each rejected finding or recommendation: source, one line, reason).

`[M]` **Ids:** `DEC-n`, numbered per unit; an open question is `Q-n` until answered,
then becomes a `DEC` row. Outside the state file, cite it as `<unit>/DEC-n`.
`[B]` Phase A lists the id prefixes the project already uses (`D-`, `DEC-`, `Q-`);
pick one prefix for decisions and one for questions, each colliding with none — a
specification often numbers its own open questions `Q-n`.
> Origin: bare `D-n` ids collided three times across follow-up rows and design
> decisions in the third project, and one adopting project already numbers its own
> locked decisions `DEC-n`.

`[M]` **At close-out**, append one line per decision with lasting value to the
project's decision log (`date · unit · DEC-n · decision · why · link`). The done
report carries a **Scope** line: admitted (ids and reason), OUT filed (the new rows,
linked) and dropped (count), drift rejected (count). It lists no other next steps.

`[B]` The decision-log path (default `docs/plans/decision-log.md`), created as a
scaffold.

## The state file

`[M]` **One per unit, beside its plan, a few KB, rewritten in place.** It holds:
branch and worktree, mode, type and tier, base commit, the claim time (copied from
the registry row, which is deleted at land) and any time spent waiting on the
owner, the Scope block's "Done when", slices or steps done and next, the decision
log, open findings, ledger rows so far, and the last gate lines. A resume, a post-compaction turn or a fresh session
reads **this file** — the plan stops collecting resume notes and progress rows.

`[M]` **Its shape is a contract** — `unit-record.mjs` reads it, so the record is
generated rather than retyped:

```
Unit: <id>
Mode: <plan | change>
Type: <type>
Tier: <tier>
Never-auto: <the claim line's never-auto categories, comma-separated, or none>
Deliverable: <n of m — its one-line name>
Deliverable started: <ISO time this deliverable's context began>
Demo: <open · do · expect>
Branch: <b>
Worktree: <path, or main>
Base: <merge-base sha>
Claimed: <ISO time from the registry row>
Owner wait: <e.g. 1h20m>
Grant: <none, or a kickoff's narrowing of the standing grant's four parts>
Stop: <the kickoff's stop line>
Landing: <the landing check's PASS line, at step 9>
Parked: <gate or wait> <ISO time, while the unit is parked>
Rows: <every plan row a batched unit carries, comma-separated>
Paths: <planned risk-map paths this unit first gave code>

## Scope            the block, verbatim
## Ledger           | Step | Status | Evidence |
## Findings         | ID | Sev | Source | Also | Status | Note |
## Decisions        the decision log
## Pushed back      one line per rejected item; OUT dropped: <count>
## Next             the step done and the step next
```

`Deliverable:` and `Demo:` name the deliverable the run is on
(`gate-design.md` › Milestone size); a unit that is one deliverable writes `1 of 1`. `Deliverable started:` is reset at
each new deliverable; the record measures the row's time from it. `Grant:` and
`Stop:` are copied from the kickoff at the claim, only to narrow the standing grant,
and `Parked:` is written when the unit parks (`gate-design.md` › The standing grant,
› Parking a unit). `Rows:` marks a
batch (`runner.md` › Batched rows); `Paths:` is what the flip and the milestone
re-derive read (`foundation.md`). Each is left out when it does not apply.

Header lines come before the first `##`, one `Key: value` each. `Source` is the
reviewer that first reported a finding (`codex-review`, `opus-code-reviewer`,
`security-reviewer`, …), `Also` the others that reported it, `Status` one of `open`
· `fixed <sha>` · `follow-up` · `retracted`. Columns are read by header name, so a
project may add its own. A ledger row's Step cell starts with the step's id (`8b record`,
`Gate 1`), so the record can put that step's time beside it.

`[M]` **Written at every step boundary, committed on the unit branch at Gate 1,
before the FULL verify and at land**, never per fix or per step: the file survives a
compaction on disk.
> Origin: one change request spent 49 commits on progress rows, state and
> hand-off notes; in the v12 study units still made 12–28 harness commits each.

`[M]` **Its steps file sits beside it:** `<unit>.steps.jsonl`, one JSON line per step
start or end, appended by `unit-step.mjs` and never edited by hand (`runner.md` › Step
markers). Committed when the state file is, at the same three points — where the project keeps its state files
out of git, both stay on this machine — and kept after the unit lands: it is the only
record of which step spent the time. About 30 lines a unit, so no byte budget.

`[M]` **Byte budget**, enforced by the agent-docs lint (`check-agent-docs.mjs`):
decisions with lasting value move to the decision log, and the state file keeps
only what the next step needs. A closed finding stays in `## Findings` as a one-line
row — its `Note` emptied — until step 8b's record has counted it, because
`unit-record.mjs` reads only this table; after the record, closed rows may move to
the follow-ups doc. A sub-milestone's step 8b runs before its rows leave.

`[B]` Path (default `docs/plans/<unit>.state.md`, the steps file beside it) and budget (default 8 KB). The
same budget binds a written record; an existing file over it is ratcheted at its
current size, never grandfathered upward.

## The follow-ups doc

`[M]` **One doc** for everything filed OUT and everything deferred. It replaces plan
mode's separate deferral queue. Each row: `file:line` or area, why it waits (with
its `If never done:` line, › Filing OUT), the unit that filed it, and a **Status**: `open` · `scheduled <unit>` · `fixed <sha>` ·
`dropped — <why>`.

`[M]` **At each close-out, every row still `open` from an earlier unit is marked
`scheduled <unit>` only when it passes the relevance test for that unit, else
`dropped — <why>`;** a row waiting on the owner stays `open`, and a 30-day-list
row is dropped at its 30 days. The sweep fixes nothing; a row becomes
`fixed` only by entering a later unit's Scope block.

`[M]` Grounding reads it: rows the owner scheduled for this unit are part of its
requirement. Rows waiting on the owner print as `OWED` lines after 3 days
(`runner.md` › Due-checks).

`[B]` Path (default `docs/harness/follow-ups.md`), created as a scaffold. The path may
be a list, with `<dir>/*.md` entries (a directory's markdown files, by name); a doc of
another shape binds STATUS_COLUMNS, STATUS_WORDS and SEVERITY_COLUMNS in retro-core.
