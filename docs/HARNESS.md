# The gated agent harness

**Describes:** skills `version: 14`, plugin `2.2.3-js.18`, on main since 2026-11-28 (`632659da`).
`tests/fork/harness-doc.test.js` fails when the skills' version moves on without this file. A
plugin build that changes other things needs no edit here, so the build above can trail the
plugin's current one.

This document owns the **why, the flow and the analysis**. The references under
[`skills/harness-bootstrap/reference/`](../skills/harness-bootstrap/reference/) own
thresholds, cadences and exact wording, so it links to them instead of copying them. When
this document and a reference disagree on a threshold, the reference wins, and the
disagreement is a bug here.

**Where to start:** [§2](#2-one-page) for what it is, [§7](#7-how-a-run-works) for how a
run goes, [§18](#18-analysis-does-it-pay-for-itself) for whether it pays for itself,
[§19](#19-open-issues) for what is known to be wrong.

**How to read the numbers.** The evidence comes from the repositories that run the harness,
and those repositories are not named here. Each figure carries one of these labels and a date
or window:

| Label | Meaning |
|---|---|
| **measured** | Computed by a script from transcripts, git or usage records |
| **self-reported** | Written by a project's own harness log or report; not independently checked |
| **classified** | A model or a regex assigned the category; the count depends on that classifier |
| **estimate** | Modelled or projected; never observed as a result |

Dollar figures are API-list equivalents, not invoices: useful for ranking causes. They leave
out compaction calls and a few small items, so they are a floor. Where two sources disagree,
this document prints both ([§19](#numbers-that-do-not-agree)).

## Contents

1. [Terms first](#1-terms-first)
2. [One page](#2-one-page)
3. [Why it exists and how it started](#3-why-it-exists-and-how-it-started)
4. [Architecture](#4-architecture)
5. [Bootstrap and upgrade](#5-bootstrap-and-upgrade)
6. [What gets installed](#6-what-gets-installed)
7. [How a run works](#7-how-a-run-works)
8. [The human gates](#8-the-human-gates)
9. [Review and verification](#9-review-and-verification)
10. [Models and hosts](#10-models-and-hosts)
11. [`delegate-tasks`](#11-delegate-tasks)
12. [Context](#12-context)
13. [Guards, merge and push](#13-guards-merge-and-push)
14. [Measurement and learning](#14-measurement-and-learning)
15. [Inventory](#15-inventory)
16. [Distribution and rollout](#16-distribution-and-rollout)
17. [Version history](#17-version-history)
18. [Analysis: does it pay for itself?](#18-analysis-does-it-pay-for-itself)
19. [Open issues](#19-open-issues)

Appendices: [A, the rules](#appendix-a-the-rules-one-line-each) · [B, commands](#appendix-b-commands) · [C, test map](#appendix-c-test-map) · [D, reference-file map](#appendix-d-reference-file-map) · [E, sources](#appendix-e-sources)

## 1. Terms first

Several words here mean something else elsewhere, and the collisions cause real confusion.

| Term | Meaning here |
|---|---|
| **Gated harness**, "the harness" | Instructions, scripts and hooks that one runtime per host applies to each repository through its bindings (up to v13, copies generated into it). They make coding agents run each piece of work through numbered steps, with independent checks and human decision points |
| **Host** | The coding-agent program: Claude Code, Codex, ZCode or Kimi. ECC's own docs call these "harnesses"; this document never does |
| **Owner** | The human who decides product questions and one-way doors |
| **Unit** | One piece of work with a claim, a branch and a land: a plan row, a change, or a harness job |
| **Plan mode**, **change mode** | The two ways units arise. Plan mode takes rows with stable ids from a plan. Change mode takes change requests, issues or nothing yet, and picks a type and a tier. Neither is Claude Code's plan mode (`ExitPlanMode`), which the harness only uses as one way to show a plan |
| **Type** | What a task is: Ops, Answer, Intake, Docs-light, Docs-heavy or Code |
| **Tier** | How much process a Code unit gets: Trivial, Small or Full |
| **Slice** | The part of a unit handed to one executor |
| **Deliverable** | What the owner can open and check, named on a `Demo:` line. A unit may carry several, one at a time |
| **Gate** | Three meanings. **Gate 1 and Gate 2** are the human decision points. The **`Gate` column** of a slicing table is the command that decides whether a slice passed. The **run gates** are the commands `run-gates.sh` runs for verification. Unqualified, this document means the human ones |
| **Lane** | An independent audit: A plan conformance, B blast radius, C claims |
| **Family** | A model vendor. The **second family** is the one that did not write the code, and reviews it. Each host also has a **judgment model** and a **bounded model** |
| **Critical code**, **cold code** | Paths in a project's risk map where a miss cannot be corrected forward, and paths where it can |
| **Never-auto** | Categories from the project's reviewed policy that the grant treats apart. What it never covers (a production write, credentials, a durable public name) still asks; the never-auto product categories (money, migrations, shared contracts) merge when green, and the owner reads them on the deploy list |
| **Registry** | `.claude/registry.md`, a gitignored table that is the lock: one row per held unit, and a table of parked ones |
| **State file** | `docs/plans/<unit>.state.md`, committed, at most 8 KB: where a unit resumes from |
| **Ledger** | The state file's table of steps: ran, skipped, unavailable or degraded. A step missing from it did not run |
| **Parked** | A unit waiting on the owner with no lock held, so that other units can run |
| **Standing grant** | A line in the project's `merge` block that approves, for every run, what the owner would otherwise approve unread: merge when green, push after merge, the recommendation on reversible cards. A kickoff may only narrow it |
| **`[M]`, `[B]`** | Reference-file markers. `[M]` mechanism ships as written. `[B]` binding is filled in per project |

**Not to be confused with** these ECC items, which share the word and do different jobs:

| ECC item | What it does | Relation to this harness |
|---|---|---|
| `harness-audit` (command) | Scores a repository's agent setup, deterministically | Separate; the skill's description sends config tuning there |
| `harness-optimizer` (agent) | Tunes local agent configuration with eval grading | Unused |
| `agent-harness-construction` (skill) | Designs agent action spaces and tool definitions | Unused |
| `autonomous-agent-harness` (skill) | Turns Claude Code into an autonomous system with queues and scheduling | Unused, and the opposite premise: this one is gated, not autonomous |
| `eval-harness` (skill) | Eval-driven development with pass rates | Unused |
| `gan-style-harness` (skill) | A generator and an evaluator loop | Unused; its "evaluator that loops until a score" is not how this harness decides |

## 2. One page

A gated harness makes coding agents take every piece of work through the same numbered steps,
with independent checks, and with two points where a human decides. The
[`harness-bootstrap`](../skills/harness-bootstrap/SKILL.md) skill installs it once per host as
the `harness` runtime, and each repository keeps only its facts: the bindings, four git stubs, a
short project page and a pointer block in `AGENTS.md`. Its other half,
[`delegate-tasks`](../skills/delegate-tasks/SKILL.md), hands well-specified pieces of work
to cheaper or different models behind checks that are commands, not reports.

```mermaid
flowchart TD
  K["Owner: /task-runner, optional narrowing Grant and Stop lines"] --> C["Step 0: claim, due-checks, type, tier, lock, branch"]
  C --> G["Step 1: ground in the plan, or investigate and plan"]
  G --> G1{"Gate 1: does the grant not cover it?"}
  G1 -- "yes" --> P1["Park the unit, post cards, run other units"]
  P1 --> G1A["Owner answers"]
  G1A --> I
  G1 -- "no" --> I["Steps 2-3: implement in slices, sync"]
  I --> A["Step 4: lane A, was the plan built?"]
  A --> L["Steps 5-7: run live, integrate, visual"]
  L --> R["Step 8: routed reviewers, second family, fix rounds"]
  R --> RC["Steps 8a-8c: docs, generated record, claim audit on critical code"]
  RC --> V["Step 8d: the one FULL verify, over the tree that lands"]
  V --> G2{"Gate 2: is it green, and did the landing check pass?"}
  G2 -- "yes, merge when green" --> M["Step 9: landing check, land, merge --no-ff, push by the grant"]
  G2 -- "no" --> P2["Park, brief, run other units"]
  P2 -- "owner answers" --> M
  M --> T["Step 10: teardown"]
  T --> N{"Another ready unit?"}
  N -- "yes" --> C
  N -- "no" --> E["State line: RUNNING, WAITING ON OWNER, DONE or BLOCKED"]
  M -.-> D["Before each deploy: the deploy list, one adversarial pass, the owner approves"]
```

**The owner does:** write and review the never-auto policy and the standing grant once; answer
blocking cards, which are the never-by-the-grant list and the owner's own facts; read the digest;
read the deploy list before each deploy, where never-auto product code merged since the last one
waits ([§8](#the-deploy-list)); approve Ops steps, a deploying push included, and a merge of guard
files or a harness upgrade, each with one key press after a yes in chat ([§8](#the-standing-grant)).

**The design says the owner no longer does:** approve steps or product merges, manage the context, restart
sessions, ask what is next, answer technical questions, or click through a dialog nobody asked about
first. These are the aims of v8 to v14, and no install runs all of them yet: none runs v14
([§16](#install-state-2026-11-14)).

**v11 in one line:** the owner is asked last and once, and the machine cleans up after itself
instead of warning ([§3](#the-arc-of-the-versions)).

**v12 in one line:** pay only for the steps that find things, keep the evidence that says which
ones do, and give big work a controller session instead of the owner relaying by hand.

**v13 in one line:** the owner reads never-auto product code once per deploy instead of clicking at
each merge, each unit runs one FULL verify that the merge reuses, and worker sessions never sit
silent ([§18](#the-v12-study-2026-11-17)).

**v14 in one line:** one harness per host instead of a copy per repository, product first with no
blockers, and a daily note at $0 that says whether the harness costs product time
([§3](#why-a-generator-first-and-one-runtime-now)).

**What it is not:**

- **Not autonomous.** The phrase in the references is "gated, not autonomous".
- **Not a judge of whether the work is right.** No step decides that. Product judgment stays
  at the gates.
- **Not the project's code.** Since v14 a project edits its bindings, never the harness; a
  defect is one line in its upstream notes, fixed in this repository ([§14](#the-learning-loop)).
- **Not free.** Costs and defects of the harness itself are in [§18](#costs).

## 3. Why it exists and how it started

### The failures that forced it

Agents reported work as done that was not. Tests passed without testing. Reviews approved what
they had not read. Each of these happened in a real project before any rule existed, and every
figure below is **self-reported** by that project's log unless marked.

| What happened | Evidence |
|---|---|
| False claims shipped in records | 9 of the first 21 tasks shipped at least one false claim; one shipped 8 |
| A conformance check is not a correctness check | Conformance read `CLEAN` on `CRITICAL` findings nine tasks running |
| Another session's work got swept into a commit | `git add -A` took 588 lines of another session's work |
| Green suite that tested nothing | A validation passed while skipping all eleven of its live cases |
| "Done" reports could not be trusted | Of 88 audited "done" reports, a cross-check found something in 87 and contradicted 81 |
| Sessions ended in hand-offs | 28 of 118 sessions, about 90% forced by a "start a new session" rule the harness itself had |
| Owner decisions spread thin | One change request carried 28 questions and then 16 more, over five owner rounds; one 45.7-hour stretch ran with no session at all, waiting on the owner and on a second family that was out |

### Two lineages, one skill

The harness was not designed in one sitting. Two projects grew their own answers.

- **Plan-mode lineage.** A regulated rental platform scaffolded a task runner over a plan with
  stable ids on 2026-09-06. A multi-tenant agent platform adopted it on 2026-10-02. It brought
  the registry lock, the commit guard, two gates, two auditors and the log.
- **Change-mode lineage.** A production multi-tenant platform, about 120 sessions in, grew task
  types, tiers and a review gate. Its earliest tier table dates from 2026-04-23 at the latest,
  it was formalised on 2026-09-25, and its review gate came on 2026-10-19.

On 2026-10-09, three diverging copies were ported into `harness-bootstrap` v1, plan mode only.
On 2026-10-19, v2 generalised change mode beside it, with an upgrade path, because repositories
were refusing the install and installs carried no version stamp. The owner rejected a
from-scratch orchestration design at that point and reused `delegate-tasks` instead.

### Why a generator first, and one runtime now

Up to v13 the skill generated a copy into each repository, for four reasons. v14 answers each
and keeps the code once per host ([§4](#4-architecture)):

- **Critical paths and gate commands differ per project**, and the risky part cannot be
  templated: Phase B's policy. *Now:* they stay per project, as bindings in
  `.agents/harness.json`.
- **Thresholds imported from another project hand a team rules whose reasons they have not
  lived.** So the never-auto categories, risk map, tripwire numbers and medians ship empty, to
  be earned. *Now:* they stay per project, as bindings.
- **Each project could edit its copy**, and an upgrade kept the edits. *Now:* that caused the
  drift. The copies held 35k to 51k lines each, about 476k across 11 installs, and the guard
  copies differed from the template by 3 to 2,822 lines (measured, 2026-11-25). A project edits
  its bindings only, and a code fix goes upstream with no approval ([§14](#the-learning-loop)).
- **No dependency on ECC's plugin hooks**, so a plugin hook change cannot silently remove a
  guard. *Now:* kept. The hooks are wired into user settings, not shipped as plugin hooks; the
  git stubs need no plugin; and a hooks-intact check runs in `harness doctor`, at session start and
  in `harness guard check`. It does not run at every landing yet (§19).

A release passes this repository's tests, the guard matrix and a golden replay, then reaches the
hosts one a day; a repository may pin a version in its bindings ([§16](#16-distribution-and-rollout)).

### The arc of the versions

Each round followed measurement of the last one ([§17](#17-version-history)):

1. **v1–v2, correctness:** make false reports hard to ship.
2. **v3–v5, cost and measurement:** a 14-day usage study priced the reviews and rerouted them;
   v5 added step markers and a weekly retro so that the next round would not need a study.
3. **v6, the harness's own defects:** about 95 distinct template defects found in four rollouts.
4. **v7, judgment:** decision-first planning, plan critique, a simplicity lens.
5. **v8, owner flow:** the run continues without the owner wherever it can.
6. **v9, fit:** the process scales to the stakes, and a documents-only start reaches product
   code in its first unit.
7. **v10, subtraction:** the owner waits only where they must decide, and product code comes
   first ([§18](#the-v10-study-2026-11-09)).
8. **v11, asked last, cleaned up:** one key press for an owner landing, the run's asks at its end,
   product units before harness units, and orphaned shells reaped instead of reported.
9. **v12, pay for what finds:** a 10-day study of 14 installs priced each step by what it found;
   re-reviews of P2-only fixes, the Sonnet reviewer, the claim audit on Small and known reds stop
   costing a step, verdicts are kept so the next cut is measured, and the own skill
   `coordinate-sessions` runs worker sessions behind one controller.
10. **v13, the owner at deploy:** a 54-hour study of v12 in five installs timed the critical path
    ([§18](#the-v12-study-2026-11-17)). Never-auto product code merges when green and the owner
    reads it on a deploy list; the owner key is left for guard files and upgrades, asked in chat
    first; one FULL verify per unit comes last and the merge reuses it; FULL runs share a host-wide
    lease; and the controller's watchdog reads its workers' transcripts instead of sending the owner
    to a terminal.
11. **v14, one harness, product first:** the v13 week landed 4.8 product units a day against
    v12's 14.1, and about half its spend ($2.0k of $4.1k) went to the harness working on itself
    (measured, 2026-11-25). The code leaves the
    repositories for one runtime per host; the runner claims product first and parks any wait
    over 15 minutes; a daily note replaces the weekly retro; harness fixes need no approval; the
    guard shrinks to the plain cases.

## 4. Architecture

```mermaid
flowchart LR
  subgraph S["Layer 1: the plugin"]
    HB["harness-bootstrap: assess, derive, install, migrate"]
    DT["delegate-tasks: dispatch behind command gates"]
    AA["five own agents: auditors and the implementer"]
  end
  subgraph H["Layer 2: the runtime, once per host in user scope"]
    RT["harness command: runner, scripts, gates, guard"]
    HK["hooks wired into user settings"]
    RV["harness review: daily note, week review"]
    CK["harness check, weekly"]
  end
  subgraph P["Layer 3: each repository"]
    BD["bindings: .agents/harness.json"]
    PG["project page and the AGENTS.md pointer"]
    ST["four git stubs"]
    LG["registry, state, log, upstream notes"]
  end
  HB -- "harness install" --> H
  RT -- "harness migrate" --> P
  ST -- "harness git-hook" --> RT
  BD -- "read at each call" --> RT
  RT -- "hands every bounded segment to" --> DT
  LG -- "read by" --> RV
  RV -- "alarms" --> CK
  LG -- "upstream notes" --> CK
  CK -- "next release" --> HB
```

The plugin ships layer 1. `harness install` copies it into layer 2 once per host, so a plugin
update cannot move it under a running session, and `harness rollback` points back. Layer 3 holds
only the project's facts. Up to v13, layer 2 was a copy generated into each repository and
upgraded through a manifest ([§3](#why-a-generator-first-and-one-runtime-now)).

**Mechanism and binding.** Every reference marks its content `[M]`, copied as written, or `[B]`,
filled in for the project. A binding is what makes a rule true here: `CRITICAL` paths, the
gate commands, the id pattern, the cadences. Since v14 the bindings are one file of values, and
the runtime's loader gives every other name its default. Tests check that the mechanisms still work after
binding ([Appendix C](#appendix-c-test-map)).

**Who orchestrates.** The runtime's runner, with the project page, holds the sequence, and the main session on the
judgment model coordinates it. The runner is stateless: everything it needs is in the registry
row and the state file, so any session can pick up cold. The main session owns tier, gates, plan
text, slicing, every brief, critique of reports, triage, scope guard, decision log, commits and
merge. Above Small, it writes no feature code and reads no file whole.

No single engine runs all of it, on purpose: the gates need the owner, and a workflow can neither
ask the owner nor run a command.

### What code enforces, and what only instructions ask

This table matters more than any other for judging the harness. A rule in the right-hand part
holds only as well as the model follows it.

| Rule | How it holds | Limit |
|---|---|---|
| No commit on a task branch without a row; no commit by a non-owner of a locked checkout; no merge of a branch that holds a row; no rewind of the mainline | **Refused** by the runtime's git guard through the four stubs, for agents and humans, under the bindings the mainline commits | A fresh clone is unguarded until `core.hooksPath` names `.githooks`. On a host without the runtime, or with no node it can find, a stub refuses a commit or move of the mainline and elsewhere runs only the project's `.githooks/<name>.local` |
| No force push or delete of a protected branch, and nothing on the remote mainline but merges and record-only commits of the local mainline | **Refused** by the `pre-push` stub, alone: the command guard reads no push | Only a push from a guarded checkout; `HARNESS_LANDING=owner` skips it |
| No hooks-off words (`--no-verify`, `HUSKY=`, the husky CLI, `core.hooksPath`), no `HARNESS_LANDING` or host variable an agent sets, no backgrounded Codex or Claude run, no wait without a bound | **Refused** by the generic guard on PreToolUse, wired in user settings; the owner form and a remote URL change are asked | Plain commands only: a crafted bypass is a known limit. It fails open and logs, and the git side is the backstop ([§13](#13-guards-merge-and-push)) |
| No agent edit of env files or installed packages | **Refused** by `edit-guard.mjs` | Tool edits only; a shell command is not an edit |
| No FULL verify in a subagent or a wrapped run | **Refused** by the generic guard (`agent_id` set) and by `run-gates.sh` under `HARNESS_ROLE=executor` | A hand-started shell with neither is not seen |
| A test gate fails on any skip (past its `--max-skipped` ceiling, 0 by default), zero tests, or a count below the minimum | **Refused** by `run-counted.mjs` through `run-gates.sh` | Only for gates bound through it |
| The lane A and lane B agents cannot edit | **Refused** by the host through `tools:` frontmatter | On Claude Code. A Codex TOML cannot bound its sandbox, and the claim auditor has Bash on purpose |
| The second-family review is read-only | **Refused** by the wrapper's sandbox or restricted argv | Applies only when run through the wrapper |
| Links and paths alive, no secrets, no file over a host's hard read limit | **Refused** by `check-agent-docs.mjs`, run as a gate | Only when the gate runs. Size budgets warn and never fail |
| The critical content merged is content a cross-family review read | **Refused** by the commit, merge and ref hooks, through the mainline's committed `review-gate.mjs --landing` | Not a branch that edits the hook itself, nor a remote mainline ref moved by hand ([§9](#the-landing-check)); `HARNESS_LANDING=owner` overrides, as the owner key ([§13](#13-guards-merge-and-push)) |
| Git-derived record fields true by construction | **Generated** by `unit-record.mjs` from git | Its ledger and findings rows are copied as the session wrote them, and the prose beside them is still written |
| Which reviewers a diff is owed | **Computed** by `review-gate.mjs` | It prints a decision; the model has to dispatch them |
| A fix round is never numbered below one already run | **Refused** by `review-gate.mjs --state` (exit 2) | Only when the state file is passed; without it the line says the round was not checked |
| One FULL verify per unit, reused by the land commit and the merge | **Computed** by `run-gates.sh`, whose cache key leaves out `RECORDS` paths | Right only while no gate reads a state or steps file; the upgrade checks each install's gates for that |
| At most a set number of FULL runs on one host at once | **Held** by admission's host-wide lease | A lease it cannot read or write is noted and the run admitted without one |
| Never-auto product code reaches the owner before users | **Listed** by `deploy-list.mjs` from the land commit's `Never-auto:` trailer | The trailer comes from the state file's `Never-auto:` line, which the session writes; running the list and its audit is the deploy runbook's step |
| A step ran | **Recorded** by `unit-step.mjs`, and it refuses a wrong checkout | Nothing forces the marker or the order |
| Stop on the never-by-the-grant list | **Instruction only**, except a `GUARDS` diff, which the landing check sends to the owner | The row is released before the merge, so no guard knows whether the owner agreed |
| Push only by the grant | **Instruction only**, a deploying push too since v14: the command guard asks only for the owner form and a remote URL change | `pre-push` refuses only what row 2 names; no guard refuses any other plain `git push` |
| Decision classes, tier choice, "ask only what only the owner can decide" | **Instruction only** | The re-tier checks at both gates are also instructions |
| What the grant covers and how far | **Instruction only** | The grant sits in `AGENTS.md`, a narrowing and a stop line in the state file |
| Main session reads little and writes no feature code | **Instruction only** | The budget hook shows the figure and blocks nothing |

## 5. Bootstrap and upgrade

The skill runs in phases. Phase 0 and Phase A only read. Phase B writes an uncommitted draft
policy and stops, and nothing is generated until the owner has reviewed it.

```mermaid
flowchart TD
  P0["Phase 0: harness-status.js"] --> Q{"Anything installed?"}
  Q -- "yes" --> SH["harness migrate: dry-run, apply, checklist, check"]
  Q -- "no" --> A["Phase A: seven preconditions, evidence table, coverage map, fit and forecast"]
  A -- "pass" --> B["Phase B: stakes line, policy, risk map, merge policy. Status line DRAFT"]
  A -- "only row 1 fails, nothing built" --> F["Short foundation"]
  A -- "throwaway, or speed over a false-claim rate" --> N["No harness: hard rules only"]
  F --> B
  A -- "row 1, 2 or 3 fails" --> R["Refusal: a readiness plan, then rerun Phase A"]
  R --> A
  B --> O["Owner reads it and sets REVIEWED date"]
  O --> C["Phase C: harness install once per host, then bindings, stubs, page"]
  C --> IR["Install review by a fresh judgment-model agent, one fix round, one re-review"]
  IR --> D["Phase D: calibrate on the lowest-risk unit"]
  D --> E["Phase E: vendor skills, rules from the log, the daily iteration review"]
  E --> PF["Phase F: harness check, weekly, promotes mechanism"]
```

### Phase A: assess, and be willing to refuse

| # | Precondition | If absent |
|---|---|---|
| 1 | A **pass signal** that can fail: at least one real test, run once and seen red once | Stop. "Done" would be unfalsifiable |
| 2 | A reachable **owner** who answers gates | Stop. Gates with nobody behind them are decoration |
| 3 | **Non-trivial work** | Stop. The harness would cost more than it catches |
| 4 | A **unit of work** | Routes to plan mode or change mode, never stops |
| 5 | A **risk signal** | Phase B derives the risk map |
| 6 | A **written** never-auto policy | Phase B derives it. This is the usual gap |
| 7 | The **stakes**: data, exposure, who runs it, what cannot be corrected forward | Ask the owner. It scales every review |

**Fit and forecast** come before anything is installed. The stakes line is weighed against
what the harness costs; a throwaway repository gets hard rules only. The plan's rows are
classified by tier, and each tier gets a cost range from the owner's other harness logs
(`estimate.mjs --log <a> --log <b>`), labelled *estimate*. The owner sees the gates and the
cost before the first unit, not after the fifteenth.

Lint, a type check and a format check are gates, not a pass signal. A command that runs nothing
is not a pass signal either. The output is a table with cited evidence and a coverage map per
path, and a unit that touches a path nothing covers is Full and never auto-merges.

**A refusal is a readiness plan,** written in the report and not the repository: the smallest
units that would make the failed rows pass, each with a "Done when", ending with *rerun Phase A*.

**The foundation stage** ([`reference/foundation.md`](../skills/harness-bootstrap/reference/foundation.md))
exists because of an embarrassment. One documents-only repository was refused, and then landed
three units in eleven minutes with no lock, no gate, no review and no log row (self-reported).
The foundation stage installs everything that needs no pass signal. Since v9 it is **short**:
the skeleton, the plan's first row, is the pass-signal unit, Full and owner-merged (until the
flip no gate counts a product test, so nothing has a pass signal to merge on), its "Done when"
one counted product test; the flip follows at once and takes the risk-map re-derive with
it, and no other harness unit runs first. v8 let an install name a later row the pass-signal
unit, and one did: row fifteen, reached after eight units in 29 hours, seven of them on the
harness itself ([§18](#a-documents-only-start-on-v7)).

### Phase B: the one piece that cannot be templated

[`reference/policy-derivation.md`](../skills/harness-bootstrap/reference/policy-derivation.md)
holds a single test: *if this is wrong and ships, can it be corrected forward?* The same test
yields three things: the never-auto policy, the risk map (hot, critical and cold modules, each
citing evidence), and the merge policy. The test is asked against Phase A's stakes line, which
opens the policy block, and since v9 every critical entry cites a harm under it or a never-auto
category; a coverage target or an importer count alone makes a path standard or hot, never
critical. The stakes line also carries `production: none | live`, which scales the review
lineup ([§7](#what-each-tier-runs)). All three go into the harness file under one line:

```text
Never-auto policy: DRAFT — owner has not reviewed
```

The skill does not commit this, and stops. The owner reads it and changes the line to
`REVIEWED <date>`. Phase C refuses while the line says `DRAFT`, because a policy adopted without
being read is not a policy.

### Phase C: install the runtime, write the bindings

`harness install` runs once per host and `harness doctor` checks it. The repository then gets
the bindings, the four git stubs, the project page and the pointer block; the per-mode binding
follows, and each optional part is asked about. [§6](#6-what-gets-installed) lists them. The project's own names win: where its documents
define agent roles and working rules, the generated files use those names. Project rules may
tighten the defaults and may never loosen them.

Then a **fresh agent on the judgment model reviews the install**, with one fix round and one
re-review. All four recorded install reviews found at least one P1 (self-reported; a total of 1
P0 and 10 P1, the P0 being a guard that let an unclaimed branch commit). The install lands on a
`harness/<slug>` branch, `harness migrate --apply` registers the repository on its home host for
the daily note (`MIGRATE register ADD <project>`), and the machine sweep is offered once per host.

### Phase D and on

- **Phase D** calibrates on one lowest-risk unit. The first failure writes the first rule. A fresh
  agent then reviews the generated harness against `rules.md` (ECC's `loop-design-check`, where
  installed) before the second unit. The skill says to expect being wrong: about 15 corrections in the origin's first 21 tasks, and
  roughly one reasoned rule in five later disproved ([§18](#rules-that-turned-out-wrong)).
- **Phase E** adds vendor-trap skills when a library behaves against its docs and the run
  measured it, adds rules from the log, and reads the daily iteration review ([§14](#the-learning-loop)).
- **Phase F** is the weekly `harness check` in this repository: mechanism travels, thresholds
  never do.

### Left empty, to be earned

Never-auto categories and the risk map (Phase B derives them), the importer threshold, the
Hot-small tier, tripwire numbers and medians. The milestone cap starts at 15 slices or 10k
changed production lines, and the log moves it. Budgets on instruction files ratchet from their
current size. The model split is the deliberate exception, because it is mechanism: the judgment
model where a miss cannot be corrected forward.

### Upgrading an install

[`reference/upgrade.md`](../skills/harness-bootstrap/reference/upgrade.md) is the procedure. Since
v14 an upgrade is a host update plus one migration per repository, with no owner card:

1. **`harness install`, once per host,** then `harness doctor` until it ends `DOCTOR OK`. It also
   removes the old weekly retro job and moves `repos.json` to schema 2
   ([§16](#16-distribution-and-rollout)).
2. **`harness migrate --dry-run`**, in the main checkout (a linked worktree blocks, and takes the
   migration when it merges the mainline), writes nothing and prints one `MIGRATE <step>` line per step:
   each value it carries into `.agents/harness.json`, the copies it deletes, each project hook that
   moves to `<name>.local`, each permission grant it rewrites, each gate rewritten to `harness run
   <x>` (an env prefix kept), each gate that runs only the harness's self-tests (the listed tests
   whose template the runtime holds, by its list of test templates), dropped (`MIGRATE gates DROP <name> (harness self-test, T7)`),
   each test of a deleted copy, deleted with it (`MIGRATE files DELETE <f> (tests a deleted copy
   <p>)`), and the registration (`MIGRATE register OK|ADD|SKIP`). It ends `MIGRATE READY` or
   `MIGRATE BLOCKED <reason>`, and every block names its fix: a gate that mixes self-tests with
   product tests, or names them in another form (after a literal `cd` or `--dir` too), a kept file
   that imports a deleted copy or runs or reads one by path, a runner gate outside its block, a
   `core.hooksPath` other than `.githooks` or husky's `.husky/_`. A gate the runtime would fail on
   every run (a run-counted call its option parser refuses, a word naming a deleted test or an
   emptied directory) is `MIGRATE gates FAIL`, and an install whose runner registered gates is
   never READY with none carried or with every one dropped as a self-test.
   It reads each old `[B]` region as text, never running the install's code: a value is carried
   only when `runtime/replay/strict-b.mjs` reads it as a literal and the token rule finds its name
   no more often than the template does. A refused value that v14 reads blocks, `MIGRATE BLOCKED bind
   <module>.<NAME> by hand in .agents/harness.json: …`, until `.agents/harness.json` binds it; one
   v14 does not read, and a line in a region with no name, is a `MIGRATE bindings LOCALFIX` line.
3. **`harness migrate --apply`,** the script half, between units on a clean tree: it snapshots
   outside the repository (the old review-gate core with every file it imports among it), writes
   the bindings, runs the golden replay and the guard matrix
   against the old copy before deleting anything, deletes the copies and the manifest, writes the
   stubs and times the tests, then registers the repository. Under husky it keeps
   `core.hooksPath`, and each `.husky/<name>` calls its stub first; otherwise it writes
   `core.hooksPath` absolute. A hook git ran from the git dir's hooks gets a forwarder in
   `.githooks` (`MIGRATE hooks CARRY`). It never writes through a link. Any failure from the
   bindings to the grants restores the snapshot; the test timing after them only reports. Beside the
   snapshot it records the values bound by hand and left unread, `bindings-refused.json`. The replay
   prints one of four summary lines, then at most 20 of its own lines:
   `MIGRATE replay OK SAME <n> INTENDED <m>[ ACCEPTED <a>][ SKIP <s>][ RELEASE v<k> <how>]`,
   `MIGRATE replay SKIP <first reason>[ RELEASE …]` (nothing compared and a skip named; it does not
   block), `MIGRATE replay DIFF SAME <n> INTENDED <m> DIFF <k>[ ACCEPTED <a>][ RELEASE …]` or
   `MIGRATE replay FAIL compared nothing and named no skip`; a DIFF or a FAIL restores the snapshot.
   An old core that lacks a half's exports skips that half, `REPLAY SKIP cells …`, and an old list
   that was a shipped template default, against the current default, is `INTENDED template-default`
   ([`reference/upgrade.md`](../skills/harness-bootstrap/reference/upgrade.md) › Upgrading to v14).
4. **The checklist,** the judgment half: `MIGRATE checklist` lines the session works through. It
   builds the project page (at most 80 lines), folds `process.md` into it, replaces the harness
   blocks in `AGENTS.md` with one pointer block, turns each local fix into an upstream-notes
   line, and names each unread value and nameless line on the page.
5. **`harness migrate --check`** is the test: the page fits and names the plan file, the ids and
   the product rules, `AGENTS.md` holds the pointer block, the stubs are current and run, no
   harness copy is left, and every value an apply on this host bound by hand still takes effect.

An install with no manifest takes `harness-status.js` and the decision sheet first, which write the
manifest migrate reads. Up to v13 every upgrade went that way: a sheet
(`Path[#block] | Lineage | Status | Proposed | Default`), a three-way merge against the template
that generated each file, and a manifest of `generated`, `scaffold` and `reviewed` entries. Each
version's own steps are in `reference/upgrade.md`.

**Never install alongside.** An existing runner keeps its name through the manifest's `roles`,
since two files governing the same steps is the drift the rules warn about.

**The upgrade cadence.** Up to v13 an install upgraded only between units, when a defect in its
version cost product work or the owner asked, and a version with an owner card was piloted on two
installs first. Since v14 a release reaches a host, one host a day. The bindings accept a `runtime`
pin, but v14 does not read it yet: every repository runs its host's `current` (§19).

**The kickoff.** A migration starts from a prompt in a fresh session, between units, in this form:

```text
Use the harness-bootstrap skill to move this repository to the v14 runtime, following
reference/upgrade.md. Confirm harness version names 14. Start between units, on branch
harness/v14. Run harness migrate --dry-run first and show me its lines.
```

## 6. What gets installed

Since v14 a repository holds only the project's facts, and the code, the hooks and the agents are
the runtime's, once per host. `*` marks an optional part, asked about at install
([`SKILL.md`](../skills/harness-bootstrap/SKILL.md) › Phase C has both tables).

```text
In the repository:
AGENTS.md                 rules, stakes and policy, risk map, merge and standing grant, commands, the pointer block, plus the project's text
CLAUDE.md                 line 1 is @AGENTS.md, then Claude specifics only
CODEOWNERS                never-auto paths as required review, where the platform supports it
.githooks/                pre-commit, pre-merge-commit, reference-transaction and pre-push stubs; <name>.local is the project's own hook
.husky/<name>             under husky, which keeps core.hooksPath: the project's hook, calling its stub first
.claude/
  registry.md             the lock; gitignored
  skills/task-runner      committed relative symlink to the project page
  rules/<area>.md         the project's path-scoped rules
.agents/
  harness.json            the bindings: only the values that differ from the defaults; 150 lines a budget, 1000 the cap
  skills/task-runner/SKILL.md     the project page, at most 80 lines
  harness/daily/          the daily note's copy; gitignored
  harness/migrate-accept.json   the replay accept file migrate --apply held in force, when it was given one
.zcode/config.json        the project's own entries, and its agent files, where ZCode is a target
docs/harness/
  log.md                  one row per unit: "the engine"
  rule-origins.md         the incident behind each shipped rule
  follow-ups.md           the register of deferred work
  upstream-notes.md       one line per harness finding, read by the weekly harness check; not a queue
docs/plans/               <unit>.md, <unit>.state.md, <unit>.steps.jsonl, decision-log.md
docs/changes/<unit>.md    change requests, unless the project has its own home for them

On each host, under $HARNESS_HOME (default ~/.agents/harness):
runtime/<version>/        this skill without its tests, the own agents and INSTALLED.json; current links one
bin/harness               the shim, linked onto PATH
host.json                 the host's name and each role's model
repos.json                the registered repositories, each with its one home host; harness migrate --apply adds one
wired.json                what install added to each agent host's settings, so uninstall takes out only that
migrate/<project>/<stamp>/old/   each file migrate --apply touched, as it was; bindings-refused.json beside old/
daily/ weekly/ check/ deep/   the iteration review's notes and the weekly check
guard-log/                each guard's asks, refusals and fail-open errors, <date>.jsonl, one file a day
guard-audit/              harness guard audit's page, <date>.md
backup/                   the old weekly retro job, as install removed it (its plist, or the crontab before)
The user settings of Claude Code, Codex and ZCode hold the hook entries, each change backed up beside the file as <file>.harness-bak-<stamp>; Claude Code's also allows EnterWorktree; Codex's user agents are its five .toml files.
```

Runtime directories stay gitignored: `.review-work/`, `.codex-runs/`, `.claude-runs/`,
`.unit-stack.env` and `.agents/harness/daily/`.

### Guards and hooks

Each hook is `harness hook <name>`, wired once per host into the user settings by `harness
install`, and a no-op outside a harness repository; the file names below are the runtime's.
The stubs hand each git hook to `harness git-hook <name>`.

| File | Fires | What it does |
|---|---|---|
| `.githooks/pre-commit`, `.githooks/pre-merge-commit`, `.githooks/reference-transaction`, `.githooks/pre-push` | Every commit, merge, ref move and push, by anyone | Commit guard: refuses a rewind or delete of the mainline, and at `pre-push` a force push or delete of a protected branch and an update of the remote mainline with anything but merges and record-only commits of the local mainline. Each stub is at most 16 lines and hands its hook to `harness git-hook <name>`. With `.agents/harness.json` in none of the working tree, `HEAD` and the mainline, `pre-commit`, `pre-merge-commit` and `pre-push` run only the project's `.githooks/<name>.local`, while `reference-transaction` still guards a mainline move with the template's defaults. Without the runtime (the shim or its runtime absent, or the shim exiting 127 because no node can run it), a commit, move or push of the mainline is refused (`harness: install the harness runtime: harness install`); otherwise `pre-commit`, `pre-merge-commit` and `pre-push` run `.githooks/<name>.local` with the same arguments and stdin, after one line, `harness runtime missing: ran .githooks/<name>.local only; run harness install`, and exit with its exit code (no `.local`: they pass with no line), while `reference-transaction` runs no `.local` and passes. The bindings come from the committed mainline (`refs/heads/<mainline>`), else `HEAD`, else, on a first install, the working tree, so an edit to `.agents/harness.json` takes effect from the commit after it lands on the mainline; with no mainline named there, the stub's baked name counts, then `main`. It refuses a task-id branch with no row, a commit by a non-owner while a row locks, and a merge of a branch that holds a row. A commit, merge or any other move of mainline (a fast-forward, reset, pull or `update-ref`) also runs the landing check on its result, and refuses unless `HARNESS_LANDING=owner`; without `node`, or when git runs outside the working tree, it refuses. No registry at all exits 0; bad markers or a bad `SCOPE` refuse. Under the default `SCOPE=checkout`, a held row whose `Worktree` cell names no checkout `git worktree list` shows refuses every commit |
| `command-guard`, the generic guard | Before a shell command on Claude Code, Codex and ZCode | At most 400 lines and 100 ms: eight built-in rules, each citing a real command (`runtime/guard/cites.json`). Refuses the hooks-off words (`--no-verify` or commit's `-n`, `HUSKY=`, the husky CLI, a `core.hooksPath` other than the absolute `.githooks`, `--remove-section core`: `no-verify`, `hooks-path-override`), an agent that sets, reads into or clears `HARNESS_LANDING` (`landing-override`), a git line that sets or clears a host variable (`host-override`), a background wait that no `timeout` bounds (`unbounded-wait`), a FULL `run-gates.sh` inside a subagent (`full-verify-executor`) and a Codex or Claude run sent to the background with `&` (`codex-background`). Two owner-class hits are asked, `Owner key: <reason> Approve to run it as the owner.`: the owner form, `HARNESS_LANDING=owner git [-C <dir>] merge\|commit\|push …` (the owner key, [§8](#the-standing-grant)), and a remote URL change (`remote-change`). A project's own rules are data, `bindings.command-guard.EXTRA_RULES`, checked after the built-ins; it reads no push, which is `pre-push`'s. **Limits:** written for honest mistakes, so a crafted bypass is a known limit (`runtime/guard/known-limits.md`). It fails open and logs, and the git side is the backstop. v14 removed the 2,256-line guard's parser, `credential-read`, its push rules and the fail-closed machinery ([§13](#13-guards-merge-and-push)) |
| `edit-guard` | Before an agent's file edit | Refuses env files (except `.example`, `.sample`, `.template`) and installed packages, case-insensitively and through symlinks: its `BUILT_IN` patterns always, plus a project's `bindings.edit-guard.PROTECTED`, which can only add |
| `context-budget`* | `UserPromptSubmit`, `PostToolUse`, on Claude Code only | Gives the model a one-line context figure in 25K bands. Silent after a compaction until the next reply, and on `Stop`. Never blocks |
| `session-resume`* | `SessionStart`: startup, resume, clear, compact; `UserPromptSubmit` | At `SessionStart`, for each held or parked unit, prints step, branch, worktree, the state file's `## Next`, open `Q-n` cards, the standing grant from `AGENTS.md`, a kickoff's narrowing and `Stop:` line, and the inbox, capped at 4,000 bytes. A session started in a linked worktree that a held row names sees only that checkout's rows in full, first the line `in <checkout> (the unit's): do not re-enter`, and each other held row as one `HELD ELSEWHERE` line it never continues; the main checkout sees every row. At `UserPromptSubmit`, one line of what other sessions did since this one's last turn (`[other sessions] since your last turn: main +2 (…) · <unit> claimed · …`), compared with its own tmp file; the first run of a session says nothing. Writes only that file; any failure says nothing |
| `leftover-processes` | `SessionStart`, `Stop`, `UserPromptSubmit`, on every Claude Code host | **Reaps** (SIGTERM, then SIGKILL a second later) an orphan of the hook's own uid: parent 1, no TTY, 10 minutes old, nothing in its subtree listening (so `npm run dev &`, whose server is npm's child, stays, but only until 6 hours old, the `LISTEN_HOURS` binding, or until its directory is gone, so a finished unit's server never keeps its worktree from the sweep) and no match for the `KEEP` binding, its process group's leader gone, and no service manager runs it (a launchd job, a systemd service other than the hook's own). It must run in this checkout or its worktrees, or be a shell on `-c` using 30% of a CPU anywhere. A failed reading reaps nothing. **Reports**, once and on `Stop` only, a tool shell of the session 30 minutes old with no CPU and no listener, so the session stops it. The reaped line says how to keep a job running (the host's background option, not a shell `&`); a `Stop` with nothing stuck keeps it for the next prompt. Lists this checkout's listeners to the model at most once an hour, and notifies the desktop once a day under 5 GB free. No memory notice, and nothing to the owner on `Stop`. **Limits:** a process in its own live group, or one a service manager runs, is never touched; a gate's grandchild that starts its own session is the gate's to stop |

### Scripts the run calls

Each runs from the runtime: `run-gates.sh` as `harness gates`, the wrappers as `harness codex-run`
and `harness claude-run`, `review-gate.mjs` as `harness review-gate`, `harness-due.mjs` as
`harness due`, `harness-host.mjs` as `harness host`, and every other script as `harness run <name>`.

| Script | Called at | What it does |
|---|---|---|
| `scripts/harness-host.mjs` | Step 0, once a session | Names the host and each role's model; `HAZARD` lines flag an effort above `high`, a second family that cannot run, a host with no models |
| `scripts/harness-due.mjs` | Step 0 with `--claim`; plain, once at the end of a run | The due-checks, the `ASK` line and the digest ([§7](#due-checks)). `--claim` prints only what blocks that claim (`DUE preflight`, `WAIT`; `--owner` skips `WAIT`); `--digest-read` records the owner's read and holds nothing. With `LIVE_REF` bound, it also counts the lands the deployed commit is behind |
| `scripts/unit-step.mjs` | Each step | Marks start and end in the steps file; refuses a wrong checkout outside the resume, claim and teardown steps; `--check`, `--where`, `--list` |
| `scripts/unit-stack.sh`* | Step 0 | Gives a unit a slot (1–6) when units run live stacks side by side |
| `scripts/estimate.mjs` | Phase A, Gate 1 | p25–p75 ranges from the log, or "no history" below three rows; `--log` repeats to pool other installs' logs for a forecast |
| `scripts/intake.mjs` | Intake | `--check` holds a drafted request to the owner sheet; `--gate1` makes unit 1's Gate 1 automatic while its approval still matches |
| `scripts/review-gate.mjs` | Each slice, step 8, each fix round, step 9 | Names the reviewers from facts about the diff ([§9](#who-reviews-what)); `--tier harness` names one cross-family reviewer over harness paths only; `--kind fix --state <state file>` counts the fix round from the ledger; `--landing <result>` is the landing check ([§9](#the-landing-check)). A golden matrix in its suite pins one decision per case |
| `scripts/docs-drift.mjs` | Step 8a | Lists docs that may have gone stale against the diff |
| `scripts/run-gates.sh`*, `scripts/run-counted.mjs`*, `scripts/lib/admission.mjs` + `admission-core.mjs` | Verification | Runs every gate and never bails; prints PASS, FAIL or SKIP and a summary; reuses a result by tree (`REUSED`); waits for another run's lock, 30 minutes by default, then goes ahead without it. A FULL run first passes admission: it waits in a host queue, first come first served, for 4 GB of memory, 5 GB of disk and a load under 3 per CPU; a refusal at an install's own bound requeues, so no FULL run exits on a short machine. Each gate runs in its own process group and fails after `GATE_TIMEOUT` (60 minutes). A gate running long prints `HEARTBEAT <gate> <m> min` on stderr every 5 minutes (`RUN_GATES_HEARTBEAT_SECS`). Under `HARNESS_ROLE=executor` a FULL run exits 99, and so does a `--since` run that a change outside `SCOPED_PATHS` promotes to FULL (`PROMOTED to FULL by <path>`). A clean FULL run on `MAINLINE` records each gate's failing tests; elsewhere a gate that fails only on those, in files the branch left alone, prints `KNOWN` and does not count ([§9](#what-counts-as-proof)). Counted gates pass only with no failed, todo or flaky test, no skip past the gate's `--max-skipped` (0 by default), and at least the minimum count. From v13: a gate in `paths` mode skips on a branch that changed nothing outside `PRODUCT_PATHS`, and on the mainline's tip is measured against `HEAD^1` only when HEAD is a merge commit and the mainline's reflog says `HEAD^1` was its previous tip, else runs; `RECORDS` paths (the state and steps files by default) stay out of the cache key, so the land commit and the merge reuse the unit's FULL; under `RETRY_FLAKY` (on in the template) a counted gate whose failures all sit in files the branch left alone runs once more, only the failing tests' files when run-counted can narrow the command, and a pass prints `(flaky: …, retried)` and goes into a flakes register the worktrees share; a FULL run passes admission with `--holder` and holds one slot of a host-wide lease under the user's home (`LEASE_SLOTS`, by default one per 8 GB of memory and at most two), so installs on one machine take turns, and its exit releases the slot; `GATE_JOBS` runs gates side by side, except the `SERIAL` ones, with results in the same order and the same summary ([`reference/upgrade.md`](../skills/harness-bootstrap/reference/upgrade.md) › Upgrading to v13). **Limits:** a gate's child that starts its own session outlives it; admission is checked at the start, so a machine that turns short mid-run still runs short |
| `scripts/unit-record.mjs` | Step 8b, step 9 | Record fields and the log row, from git, state and steps. `--trailer` prints the land commit's `Unit:` and `Never-auto:` trailers from the state file |
| `scripts/deploy-list.mjs` + `lib/deploy-list-core.mjs` | Before each deploy | Lists the never-auto lands between the live commit and the one to deploy, each with its landing verdict, reviews and audit, and the critical paths for one adversarial pass ([§8](#the-deploy-list)). Read-only; a list is not a gate |
| `scripts/unit-cost.mjs` | Step 8b, retro | The log's Cost cell; `--times` and `--by-step` show where time and money went |
| `scripts/retro.mjs` | By hand, a source | The digest on stdout, never committed from v14 ([§14](#the-learning-loop)), with *Yield by step* from the kept verdicts, and a `FLAKY` line for each test a retry rescued 3 or more times in 7 days: a follow-up, never a unit |
| `scripts/check-agent-docs.mjs` | A `full`-level gate | Eleven checks: import, budget (warns), hard-limit, rule-paths, rule-index, links, paths, frontmatter, secrets, base (warns), citations |
| `scripts/codex-run.mjs`*, `scripts/claude-run.mjs`* | Whenever the second family runs | Fixed model, effort and sandbox per kind; budget guard; run ledger, whose review rows carry the reviewed `tree` and `branch` from `scripts/lib/snapshot-tree.mjs` ([§10](#wrappers)). The model runs in a process group of its own with `HARNESS_ROLE=executor`, and a timeout stops the whole group. A `--timeout-min` under 20 is raised to 20: one install's 9-minute foreground limit cut off 5 of its 22 builds. A pass the provider's safety filter turned down is `refused`, exit 5, and reruns on Opus, never on Codex. An `ok` run's verdict is copied to `.codex-runs/verdicts/`, named in the row's `verdictCopy`, so the retro can count it after the worktree is gone |

### Scripts the skill itself runs

These stay in the plugin and run from it, or from the runtime it installs:

| Script | What it does |
|---|---|
| [`scripts/harness-status.js`](../skills/harness-bootstrap/scripts/harness-status.js) | Read-only inspection for Phase 0 and upgrades |
| [`runtime/harness.mjs`](../skills/harness-bootstrap/runtime/harness.mjs) | The `harness` command ([Appendix B](#appendix-b-commands)); `install` copies the skill into the runtime |
| [`scripts/retro-weekly.mjs`](../skills/harness-bootstrap/scripts/retro-weekly.mjs) | The old weekly job. `harness install` removes its schedule; `--run` exports by hand for one more release; `--register` writes only a schema 1 `repos.json` and refuses schema 2, so `harness migrate --apply` registers a repository |
| [`scripts/machine-sweep.mjs`](../skills/harness-bootstrap/scripts/machine-sweep.mjs) | Reports reclaimable disk by default across 14 categories; applies only what `--approve` allowed; never uses sudo |

### Shapes worth knowing

**Registry** (active table, between markers, row 0 being mainline):

```markdown
| # | Unit | Step | Branch | Worktree | Resources | Claimed (UTC) |
```

**Parked table**, between `<!-- harness:parked -->` markers:

```markdown
| Unit | Gate | Parked (UTC) | Branch | Worktree | Cards |
```

**State file** (budget 8 KB; shape in
[`reference/scope-guard.md`](../skills/harness-bootstrap/reference/scope-guard.md)). Header keys
are `Unit`, `Mode`, `Type`, `Tier`, `Never-auto`, `Deliverable`, `Deliverable started`, `Demo`, `Branch`,
`Worktree`, `Base`, `Claimed`, `Owner wait`, `Grant`, `Stop`, `Landing` and `Parked`. Sections are Scope,
Ledger, Findings, Decisions, Pushed back and Next.

**Log row** ([`reference/log-format.md`](../skills/harness-bootstrap/reference/log-format.md)):
Unit, mode, type and tier; Deliverable; Elapsed (work); Owner wait; Defects; Scope; Gate 1 and
Gate 2; Verdicts; Retries; Model; Cost; Missed by harness; Yield by source; Friction.

**Bindings** (`.agents/harness.json`, schema in
[`runtime/schema/harness.schema.json`](../skills/harness-bootstrap/runtime/schema/harness.schema.json);
up to v13 the manifest held the install's record instead):

```json
{ "schema": 1, "project": "shop", "home": "<host>", "mainline": "main",
  "gates": [{ "name": "unit", "mode": "full", "cmd": "pnpm test" }],
  "precommit": { "cmd": "pnpm lint-staged", "timeoutSec": 120 },
  "paths": { "critical": ["^src/billing/"] }, "bindings": { "harness-due-core": { "OWED_DAYS": 2 } } }
```

The git hooks read it from the committed mainline, else `HEAD`, else the working tree (a first install), so an
edit takes effect from the commit after it lands on the mainline.

## 7. How a run works

[`reference/runner.md`](../skills/harness-bootstrap/reference/runner.md) is the source for this
section. Since v14 the runtime holds it, and each project's page binds it to that project.

### Starting

A session starts in one of three ways. In all of them, the state file is what gets read.

- **A new, compacted or cleared session on Claude Code:** the session-resume hook puts each held or
  parked unit's resume point into the first turn. After a compaction, the turn continues the next
  step itself. Other hosts have no such hook, so the turn reads the state file first. Either
  way the runner reads its `process.md`, which holds the blocks below, before step 0 and on
  every resume.
- **`/task-runner`** resumes what is held, then the queue. **`/task-runner <unit>`** runs that unit,
  then the queue. **`/task-runner <unit> only`** runs that unit alone.
- **A kickoff may only narrow the standing grant,** with `Grant: none` or a stop line:

  ```text
  /task-runner
  Stop: until 18:00
  ```

### The task type comes first

Checked in order, and when unsure the heavier one wins:

| Type | When | What happens |
|---|---|---|
| **Ops** | A deploy, migration run, production data fix or credential rotation, even with no repo change | Follows its runbook, with owner approval first |
| **Answer** | Nothing changes: a question, an investigation, a review, a status, a plan only | No steps. A bug's cause still takes step 1's root-cause route |
| **Intake** | New behaviour no request covers, with open decisions or several deliverables | [`reference/intake.md`](../skills/harness-bootstrap/reference/intake.md): no code, one owner sheet |
| **Docs-light** | Small prose | Write, format, lint, commit, one ledger row |
| **Docs-heavy** | A rule file, runbook, change request, or about 200 lines or more | Adds one other-family review and one fix pass |
| **Code** | Everything else, and always the harness's own files | Tiers and the sequence below; a diff of harness files alone runs the harness lane |

Docs units still claim a row, a branch and a land. Under a controller, a Docs-light or records-only
diff takes no FULL slot: the gate cache reuses the unit branch's result through `DOCS_ONLY` or
`RECORDS`, and a records-only diff never runs FULL. One install had spent four FULL starts on a
change request's text edits (measured, the v12 study).

**What runs next.** After a land the runner starts, in order: a unit that can land; answered
parked units; the next ready **original plan row**; follow-ups the owner scheduled, one at a time
and only when no plan row is ready. It never invents work. Anything that is not a plan row or the owner's request (a unit, a fix round, a
lane, a card option) passes the **relevance test** or does not start: it is *related* to the
deliverable in flight or *critical* (a reproduced P0 or P1, a never-auto category, a blocker, a
guard or gate broken now). Anything else is dropped or goes to the 30-day list, never a row.

### The tier

| Tier | What qualifies |
|---|---|
| **Trivial** | A typo, a comment, a one-line config value, a rename |
| **Small** | Local, outside critical code, no never-auto category, no new dependency, no shared contract |
| **Full** | Critical code, a never-auto category, critical code in more than one module, a new external dependency the specs do not name or that is not exact-pinned, a shared contract or schema, a migration, or, at `production: live`, an uncovered path |
| **Harness** | A diff of harness paths only: one cross-family review, no lane A or claim audit. The owner still merges a diff that weakens a guard or a gate, or changes a reviewed block or the rules block |
| **Hot-small** | An empty slot that a project may earn: 5 or more critical-code units ran Full and found nothing a cheaper path would have missed |

A unit is re-tiered at both gates. A re-tier into never-auto discards earlier reviews. The tier
line names the Full condition it meets: unsure whether a named condition holds means Full at
`live` and Small plus the adversarial pass at `none`, and no condition named means Small. Taste
is a card, not a tier. **Tier by diff, not by path:** a diff that only adds tests under a critical
path, deleting no line, routes as cold. Size alone never makes a unit Full; a large row splits.
v8 made "more than one module", "a taste call" and "unsure" Full, which on one plan classified
about half of 115 rows Full (classified).

### The sequence

```mermaid
flowchart TD
  S0a["0a resume: verify, do not trust the marker"] --> S0["0 claim: due-checks, type, tier, overlap, branch, lock, state file"]
  S0 --> S1["1 ground: sync and read the plan, or investigate and write one"]
  S1 --> G1(["GATE 1"])
  G1 --> S2["2 implement: slices with Traps lines and tests"]
  S2 --> S3["3 sync with mainline"]
  S3 --> S4["4 conform: lane A"]
  S4 --> S5["5 run live"]
  S5 --> S6["6 integrate: assert the downstream effect"]
  S6 --> S7["7 visual: structure before pixels"]
  S7 --> S8["8 review: routed reviewers, second family, fix rounds"]
  S8 --> S8a["8a docs: the sweep"]
  S8a --> S8b["8b record: from the diff, before the verify"]
  S8b --> S8c["8c claims: Full with critical code, on Sonnet"]
  S8c --> S8d["8d verify: the one FULL, over the tree that lands"]
  S8d --> G2(["GATE 2: merge when green"])
  G2 --> S9["9 land: guard, landing check, records-only land commit, release row, merge --no-ff, push by the grant"]
  S9 --> S10["10 teardown: stop by PID, vendor skill, follow-ups, next ready unit"]
```

| Step | What it does | Why it is there |
|---|---|---|
| **0a resume** | Compares the marker against branch, tree and state file | A compaction summary once carried a wrong timestamp; files win |
| **0 claim** | Decides first. Runs `harness-due --claim`, picks type and tier, checks overlap (overlap means sequence, not parallel), creates branch and worktree, takes the lock, writes the state file | One unit in flight plus hotfixes; a parked unit is not in flight |
| **1 ground** | Plan mode: sync both ways, follow the trace, read follow-ups. Change mode: investigate, then plan with an Impact Analysis and a Scope block; plan check on Full when the approach is open | Prevents building from a stale or thin understanding |
| **Gate 1** | The grant approves it and the sheet goes to the digest, or a blocking card parks the unit ([§8](#8-the-human-gates)) | Last point where a change of direction is cheap |
| **2 implement** | One executor per slice, by routing. Every brief has a `Traps:` line. Tests land with their slice, proven with a control. Targeted tests only | Keeps the coordinator small and the slices cheap |
| **3 sync** | Merges mainline in | "Audit the merged reality": step 4 reads the result, not the branch alone |
| **4 conform** | Lane A checks the plan against the diff, once per unit | Was the plan built, all of it, and nothing else? |
| **5 run live** | Runs the system | Unit tests pass while features do not |
| **6 integrate** | Asserts the downstream effect, not a 200 | A status code proves little |
| **7 visual** | Structure first, then pixels | Screenshots are costly and easy to over-trust |
| **8 review** | Dispatches what `review-gate.mjs` names, independently and in one message; triages; bounded fix rounds | [§9](#9-review-and-verification) |
| **8a docs** | The doc sweep | Docs that drift from the diff mislead the next unit |
| **8b record** | Written from the diff, as fields, and committed before the verify; every prose claim is quoted with its evidence or deleted | A record written earlier described what was planned |
| **8c claims** | The claim audit, on Sonnet, checks each "Done when" behaviour claim and the tests behind it. Full units with critical code only, one round | 9 of 21 tasks shipped a false claim; in the v11 study 170 audit runs found 1 P1 (measured) |
| **8d verify** | The one FULL verify, last, over the tree that lands; the session's alone, and executors and reviewers run `--since`. A red the mainline shows too is `KNOWN`; any other red is diagnosed from its log before a re-run | 2–3 FULL runs per landed unit and about 30 re-runs on an unchanged tree in the v12 study, because the closing steps changed the tree after the pass (measured) |
| **Gate 2** | Merge when green: verify passed, every step `ran`, no open P0 or P1, claims held | [§8](#8-the-human-gates) |
| **9 land** | Guard, landing check, land commit on the unit branch (the closed state file and the FULL's summary, records only, with the `Unit:` and `Never-auto:` trailers), release the row, merge `--no-ff`, push by the grant. The land commit and the merge reuse 8d's result; a mainline that moved is re-verified, scoped when its delta misses the unit's paths. A `NONE` landing parks the unit, its merge asked in chat | Fixed order so that the guard does not refuse its own land |
| **10 teardown** | Stops what the unit started by recorded PID, writes a vendor skill if a library misbehaved, closes follow-ups, starts the next ready unit | Leftover servers once held 11.25 GB of swap (self-reported, 2026-10-17) |

**Deliberately absent:** no step decides whether the work is the right work. That stays at the
gates.

### What each tier runs

| Step | Trivial | Small | Full |
|---|---|---|---|
| 0 claim | Type and tier in the claim line | Plus a Scope block, frozen when stated | Plus a Scope block for Gate 1 |
| 1 ground | — | Light | Root cause, Impact Analysis, plan check |
| Gate 1 | — | Automatic unless a risk-map or policy hit | The grant; the sheet goes to the digest |
| 2 implement | The session | The session or one executor | One executor per slice |
| Per-slice review | — | — | `review-gate --kind slice`, critical slices only |
| 4 conform | — | Against the Scope block, carrying the claim checklist | Against plan and Scope block, once |
| 5–7 live | If behaviour changes | Yes, never dropped | Yes |
| 8 review | — | `--tier small`: the other family | `--tier full`: one Opus code-reviewer, adversarial pass with lane B, specialists, test analyzer on Sonnet; at `none`, see below |
| 8a docs | Same commit | `docs-drift`, same commit | `docs-drift`, then a separate sweep |
| 8b record | A ledger line | `unit-record` | Plus deviations |
| 8c claims | — | Skipped; the record is generated, and lane A checks its claims | With critical code: blocking, on Sonnet, "Done when" behaviour claims, one round. Without: skipped, as Small |
| 8d verify | Scoped | FULL, once before merge | FULL, once before merge |
| Gate 2 | Merge when green | Merge when green | Merge when green, the landing check passed |

A P0 or P1 from review promotes a Small unit to Full.

**`production: none` against `live`.** The stakes line's value scales the lineup (unbound, `review-gate.mjs`
routes as `live` and says so):

| | `none` | `live` |
|---|---|---|
| Critical code | The Small lineup plus the second family's adversarial pass | The Full lineup |
| Opus code-reviewer | None | Once per unit, critical code only |
| Claim audit | None | On Sonnet, behaviour claims, one round |
| Specialists | `security-reviewer` on its trigger, `database-reviewer` on a migration | The same, plus `silent-failure-hunter` on money, webhooks and notifications |

Changing the value is a never-auto C card. The retro's escaped-defect proxy watches what `none` gives up.

**The harness lane** runs Small's column with an impact note at step 1, the shipped tests and
the agent-docs lint at 5–7, `review-gate --tier harness` at step 8, and no steps 4 or 8c. A
path outside the harness's own files sends it back to Full. **The harness freeze:** no harness
unit runs inside a project except an upgrade and a guard or gate broken now, and `harness-due
--claim` enforces it with a `WAIT` line. Any other harness
finding is one line in `docs/harness/upstream-notes.md`, read at the next skill round. On one v7
install, seven of the first eight units were harness units, and a commands edit to `CLAUDE.md`
ran the whole Full sequence (measured, to 2026-11-07; [§18](#a-documents-only-start-on-v7)).

**Batched rows.** Two or three consecutive Small rows of one phase, with no critical path and no
open card, run as one unit: one branch `<first>-<last>-<slug>`, one slice per row, one review,
one fix round, one record whose Deliverable cell lists the rows, one `Demo:` per row at Gate 2.
A row promoted to Full splits the batch: the earlier rows land, and it runs alone.

**Step markers and dispatch tags.** `node scripts/unit-step.mjs <unit> <step> start`, chained onto
the step's first command, gives each step a time and a cost. Each dispatch carries a tag,
`[<unit> s<step> r<n>]`, so that spend can be attributed. Before each step the session writes one
line: `Unit · Type/Tier · Step · Model · Effort · Context · Reason`.

### Due-checks

`harness-due.mjs --claim <row>` runs at step 0 and prints only what blocks that claim: `DUE
preflight` and `WAIT`; nothing blocking prints `harness-due: nothing due`. The plain run, with every
other line below, comes once at the end of the run, not after each land. **No queue is stored:** each
line comes from the current state of reports and logs. Lines print in this order:

| Line | Meaning | Effect |
|---|---|---|
| `OWED <id> since <date> — <what>` | An owner input waiting for over 3 days, or a card already asked twice | Goes to the digest once a day; the end line carries only `owner: <n> open` |
| `INBOX <unit> <gate> since <time> · <cards>` | A parked unit waits | Shown to the owner |
| `WAIT <unit> — …` | A harness unit is claimed while a product unit is held or parked | Exit 1 stops the claim; product units come first. `--owner` skips it, on the owner's word |
| `SPLIT <unit> — …` | A held branch is past the deliverable's line cap | Land the green slices, flag-off where unfinished; the rest is the next unit |
| `DUE preflight <phase>` | This row opens a phase that has no report | Exit 1 stops the claim |
| `REPORT sweep\|retro\|hygiene — …` | A cadence has passed | Runs in the background once the product queue is empty, or on the owner's word; rides in the next land commit. **Never a unit, never mid-unit** |
| `ASK <kinds> — <why>` | The card kinds that ask the owner ([§8](#the-standing-grant)) | Read by the session |
| `<n> lands not deployed (oldest <d> days)` | The mainline's merges past `LIVE_REF`, what production runs; printed only when it is bound and behind | Goes in the end message for the owner's next deploy ([§8](#the-deploy-list)). **Never a stop** |
| `DIGEST …` | Up to five unread grant decisions and merges; then `DIGEST disk` (under 10 GB free) and `DIGEST worktrees` | Goes to the owner in the end message and holds nothing; `--digest-read` only marks it read. The housekeeping lines start the approved sweep and remove idle worktrees |

Default cadences are bindings and live in `CADENCE` in the template
[`harness-due-core.mjs`](../skills/harness-bootstrap/templates/scripts/lib/harness-due-core.mjs).
They count product landings only, never a `harness/` unit, and nothing is due while the
manifest's stage is `foundation`. A v7 install's sweep and hygiene came due one day in, counted
on its own harness units (measured, to 2026-11-07). Before v11 the lines printed at every step 0 and
step 9: 190 times in three days, 77 of them while a product unit was held (measured).

### The queue run and the state line

After a land, the runner announces the next unit in one line and starts it, in the order of
[§7](#the-task-type-comes-first). It stops only when all that is left waits on the owner, at the
stop line, at the host's usage limit, or when nothing passes the relevance test. An admission
refusal requeues inside run-gates with no owner message; a wait past 30 minutes goes into the state
line as a fact, never a question. **Asks are the run's last action:** a unit whose landing needs the owner
key (a `GUARDS` diff or an upgrade) parks with its merge ready, and the run goes on. Before asking,
the session runs what the merge hook will run, on a branch that holds the mainline's tip. At the end
it asks in one chat line, and on the owner's yes it runs each owner-key merge itself, one at a time,
so each dialog appears while the owner is looking. It never prints a command for the owner to type.
The owner-fact cards go out in the same message, and the end message adds one `Later (harness): …`
line, the digest and, with the product queue dry, a `cleanup available:` line from the hygiene report.

Every turn that ends a run ends on a state line that names who is waiting, so the owner can tell at
a glance whether anything is theirs:

```text
RUNNING — <what> (<task id>)
WAITING ON OWNER — <the one question>
WAITING ON CONTROLLER <name> — <what>
DONE — <what landed>
BLOCKED — <cause>; <who acts>
```

`WAITING ON CONTROLLER` is a worker's, under a controller ([§11](#11-delegate-tasks)); a worker's
`DONE` adds `; nothing runs here, close this terminal`, and a worker never says "you". When
something waits on the owner, `DONE` and the controller's status line add `owner: <n> open`; the
`OWED` lines go to the digest. Before v13 the lines were `WAITING ON YOU` and kin, which did not say
whose turn it was: every install in the v12 study had a silent stall of an hour or more, the longest
353 minutes (measured).

### A worked example

*Illustrative only: invented, and v13 has no real-session record yet.* A project `shop` runs on
Claude Code with Codex as second family and `production: live`. Its risk map marks `src/billing/`
as critical, money is on its never-auto list, `LIVE_REF` is bound, and its `merge` block holds the
default standing grant.

1. The owner sends `/task-runner`.
2. Step 0 prints nothing that blocks. The first ready row is
   `change/export-columns`, adding two columns to an order export: Code, Small, no risk-map hit,
   so Gate 1 is automatic.
3. Codex builds it as a cold slice, with no per-slice review. Lane A checks it against the Scope
   block. The run step exports a real file and the integrate step asserts its columns.
4. `review-gate --kind unit --tier small --writer second` names the Opus code-reviewer, because the
   second family wrote it. The reviewer finds one P2. The session reproduces it, and Codex fixes it.
   `--kind fix --max-fixed P2 --round 1 --writer second --state <state file>` answers `defer`: a
   cold fix that closed only P2s gets no re-review of its own, and its regression test proves it.
5. The session commits the record `unit-record` prints, then the one FULL verify passes and every
   ledger row reads `ran`. The land commit holds only the state file, so the merge prints `REUSED`.
   The unit merges because it is green, and the grant pushes it.
6. The due report prints once, at the end of the run, and the retro runs then, when no product unit
   is ready. No unit is spent on it.
7. The third unit, `change/refund-rounding`, touches `src/billing/` and money, so it is Full. Its
   plan holds a card on a refund label, a reversible kind, which the session decides and logs
   `By: grant`. It also holds a card on backfilling past refunds, a production write, which the
   grant never covers. The unit parks with `Q-1`, the card goes out as text, and the run checks for
   other ready units.
8. Nothing else is ready. The turn ends: `WAITING ON OWNER — change/refund-rounding Q-1: backfill
   past refunds?`
9. The owner replies `answered: Q-1 B`, no backfill. The unit resumes from its state file. Its
   critical slice gets the second family's review, step 8 runs the Full lineup, and the claim audit
   on Sonnet checks the "Done when" lines before the FULL.
10. The unit is green and the landing check passes, so it merges by the grant. Its land commit
    carries `Never-auto: money`. The end line is `DONE — 3 units landed`, and the due report adds
    `1 lands not deployed (oldest 0 days)`.
11. Before the next deploy, `deploy-list.mjs` names that land with its landing verdict, its reviews
    and its audit, and lists its critical paths for one adversarial pass over them. The owner reads
    it there and approves the deploy, an Ops step.

## 8. The human gates

[`reference/gate-design.md`](../skills/harness-bootstrap/reference/gate-design.md) is the source.

### Who decides what

| Class | Examples | Who decides |
|---|---|---|
| **P** product | What the user sees, what the feature does | A card; the grant takes a reversible one's recommendation |
| **C** confirmation | A one-way door, a spec contradiction, a framework or vendor choice, a never-auto hit, spend above the estimate | A card; one-way doors and never-auto items always ask. A reversible C card, and one the session is unsure of, takes the grant's recommendation, `By: grant` |
| **T** technical | Everything recoverable and product-neutral | The session decides, logs it, and lists it at Gate 2 under **Decided for you** |
| **H** process | Approve a step, another review round, "summary now or later" | **Never asked.** A rule decides |

The test is recoverability and product-neutrality. Unsure between T and C means C.

**Never a card.** Some reversible kinds are decided and logged `By: grant` in the digest, never
asked: copy and labels within the glossary, UI inside the design system, ordering and internal
names, demo-data defaults, deleting a merged branch, re-running a flaky gate, which reviewer runs,
and read-only queries against a dev database. Money policy, production, a security residual,
anything irreversible, an owner-only fact and scope still ask. A project rule that sends a
reversible kind to the owner holds only where one of the owner's decision rows names it.

**A card is asked at most twice.** Unanswered after the second ask, it is `OWED`: its unit stays
parked, the digest carries it once a day, and the end line stops listing it. In the v12 study about
90 of 169 controller stops needed no owner (classified), and one unanswered card was listed 11
times (measured).

**Measure on real data before recommending.** A card that proposes a validation rule or a data
constraint counts it against real data, a fixture sample or a read-only dev or copy database, and
quotes the count. In the v12 study a reference rule approved on its recommendation refused 22 of 39
real references (measured).

This came from measurement: 373 owner questions across three projects in 15 days, classified as
51% process, 30% technical, 10% product and 9% genuine confirmation. The owner took the recommended
option 89% of the time and overrode 2 defaults in total, and one 124-item round was answered in one
line, "use your recommendation" (classified and measured, 2026-10-10 to 25).

### Decision cards

```text
<id> · <class> · <card kind> · <one-line question>
Recommend: <option> — <why>
A <option> — pros · cons · reversal cost · data
B <option> — pros · cons · reversal cost · data
Adds process: none | <round, unit, lane or follow-up> — closes <P0/P1 id or never-auto item>
Default if unanswered: <option> (park-and-carry)
```

The **card kind** is the session's: `code`, `taste`, `owner-fact` (what only the owner holds: a
host, an account, a date) or `never-auto`. **`Recommend:` is** the option that lands the deliverable
soonest among those that leave no P0 or P1 open; an option that adds process is recommended only
when its `Adds process:` line names the P0, P1 or never-auto item it closes. Silence is never
consent: the standing grant is the consent, in writing, and outside it an unanswered question parks.

### Gate 1 and Gate 2

**The Gate 1 sheet,** in order: deliverables with `Demo:` lines; P and C cards; the estimate; what was
decided (T decisions with their reversal cost); and the slicing table, where the owner may change
an executor (`S3: codex`). Under the grant it goes to the digest and the unit goes on.

**The Gate 2 brief:** demo evidence; Decided for you; open cards; verdicts; unresolved findings;
diffstat; cost against estimate; what is still running; the step ledger; and five lists: fixed,
admitted, deferred, retracted and not verified. It is never presented while a review round is
outstanding, and goes to the digest. With nothing open, its only recommendation is "merge, and
file the rest".

### What the gates ask

| Situation | Gate 1 | Gate 2 |
|---|---|---|
| Never by the grant: production, credentials, unrestorable data, spend, a public name, a contradiction | Ask | Ask, never automatic |
| Never-auto product category: money, a stored-data format, a dependency, a shared contract, a migration | Ask only with an open P, C or `owner-fact` card; with none, the grant, its plan to the digest | Merge when green, the landing check passed; its `Never-auto:` trailer puts it on the deploy list |
| Critical code | The grant; the sheet goes to the digest | Merge when green, the landing check passed |
| Small | Automatic | Merge when green |
| Taste call | A `taste` card, by the grant | The demo goes to the digest |
| Foundation stage: the skeleton, then the flip | The grant | Ask, never automatic: no gate counts a product test yet |
| Harness lane: a diff to a guard, a gate, a reviewed block or the rules block | Ask | Never automatic: the landing check says `NONE` (`GUARDS`) |
| Harness lane, nothing else | Automatic | Merge when green |
| Batched rows | Automatic | Merge when green, one `Demo:` per row |
| Intake's unit 1 | Automatic while approval matches | — |
| Blocking conformance gap, unresolved P0 or P1, `FALSE CLAIMS` on Full | — | Never automatic |
| Failing invariant | Stop; never modify the check | |
| Retries out, or a tripwire | — | Redesign once; park only when it trips again with a never-auto way forward |

**The default merge policy,** one rule for every tier, is **merge when green:** the FULL verify passed (a red the mainline shows too is `KNOWN`),
every step reads `ran`, the run re-verified if mainline moved, there is no open P0 or P1 and no
blocking conformance gap, every failed behaviour claim is fixed or deleted, and **the landing check
passed** ([§9](#the-landing-check)). **The owner merges a `GUARDS` diff:** a guard, a gate, a
reviewed block or the rules block, where the landing check says `NONE`, so no agent judges its own
edit. The merge is asked in chat first. A critical path no review read is `RE-REVIEW` from the base,
never `NONE`: the second family's adversarial pass reads it where the owner's click used to stand
in. **A never-auto product category merges by this policy when green:** its land commit carries a
`Never-auto: <category>` trailer, and the owner reads it at the deploy (below). Push follows the
grant.

Until v12 the owner merged every never-auto unit too. In the v12 study about 60 owner-key dialogs
froze controllers for about 1,800 minutes (measured); about 1 in 6 protected a harness file
(classified), and every Gate 1 answer in the window took the recommendation.

### The deploy list

The owner reads never-auto product code once per deploy, not once per merge.
`node scripts/deploy-list.mjs <live-sha> [<sha>]` lists every land commit between the live commit
and the one to deploy that carries a `Never-auto:` trailer: the unit, its category, its landing
line, its review rows with their P0 and P1 counts, and whether a post-merge audit read it. It ends on
the critical paths those lands touched. A `-` for the live commit lists everything since the root;
a live commit that is not an ancestor exits 2. What it cannot read cleanly prints a warning rather
than a silent miss: a `Never-auto:` line outside a trailer (a bullet, bold or quote prefix too), a log
record that did not parse, a value that names no category, and a land that is not a merge. A unit's categories are the union over its
commits, and commits already in the live commit are left out. The list is read-only and is not a
gate.

The deploy runbook runs it before the deploy approval. A list that is not empty gets one
second-family adversarial pass over the combined diff of its critical paths, and the owner approves
the deploy with both in front of them. This is the batch audit: in the v12 study a post-merge audit
over several units found two defects that per-unit review had missed (self-reported). With
`LIVE_REF` bound, the due report's `<n> lands not deployed` line says how far the mainline has run
ahead of production ([§7](#due-checks)). The source is `gate-design.md` › The deploy list.

### Parking and the inbox

v8's main change: a gate stops one unit, not the run.

```mermaid
stateDiagram-v2
  Held --> Parked: Blocking card, or a gate the grant does not cover
  Parked --> Held: Answer arrives and the row is reclaimed
  Held --> Landed: Gate passes
  note right of Parked
    Brief and cards committed in the state file.
    No lock and no resources held.
    Other units keep running.
  end note
```

To park, the session writes the brief and cards to the state file as `Q-n` rows and commits them on
the unit branch; stops what the unit started; moves the row to the parked table; posts the gate as
text with a notification where the host has one; and starts the next ready unit whose write set
overlaps nothing held or parked. With none, it ends on `WAITING ON OWNER —` and the one question.

The owner answers any number of units in one message: `answered: Q-1 <answer> · Q-2 <answer>`.

**A blocking card always goes out as text,** never through the question tool: an idle compaction
cannot run while a question is pending (measured: 0 of 44, over 21 days).

### The standing grant

Phase B writes the grant once, in the `merge` block of `AGENTS.md`, on by default. It replaces
approvals the owner was already giving unread; the v9 per-run grant never took hold
([§18](#the-v10-study-2026-11-09)).

```text
Grant: merge when green · push after merge · recommendation on reversible cards
Push deploys: no
Owner merges: GUARDS
Owner at deploy: <the never-auto product categories>
```

Merge when green is the policy above. `Owner merges:` names what only the owner key merges;
`Owner at deploy:` lists the never-auto product categories, which merge by the grant and reach the
owner on the deploy list. With `Push deploys: yes`, read from the workflows, a push is
the owner's Ops step, one key press (below). A P or C card whose reversal is a revert or a forward fix takes its
recommendation, logged `By: grant`. A kickoff can only narrow the grant (`Grant: none`, or a stop
line such as `until 18:00`), and the session-resume hook reads the block, so the grant survives a
compaction. Until a counted product test gate exists (`grant-without-machine-gates`), it covers
Small only.

**The owner key** is for `GUARDS` diffs and harness upgrades only. The session asks in chat first, in
one line at the end of the run, after running the merge hook's checks itself. On the owner's yes it
runs `HARNESS_LANDING=owner git merge --no-ff <branch>`, alone on one line, and the command guard
turns it into a permission prompt, `Owner key: <reason> Approve to run it as the owner.` (since v14
it runs no landing check and shows no verdict); the owner approves it with one key. It never prints
a command for the owner to type. A push to mainline under `Push deploys: yes` is the owner's Ops
step, asked in chat: `pre-push` refuses it (`push-deploys`, a bare `git push` too), and on the
owner's yes it goes as the owner form, `HARNESS_LANDING=owner git push`, one owner key. In `bypassPermissions` or `dontAsk` mode, and on Codex, ZCode and Kimi, the guard refuses the
owner form and the owner types `! <the command>`. Any other line that sets, reads into or clears
`HARNESS_LANDING` is refused. Upgrading to v11 was the one landing typed by hand, since the guard that reads the line was
still the older one ([§16](#16-distribution-and-rollout)). 30 owner-typed landing merges in three days were
96% approved as proposed, and none changed (measured).

**What the grant never covers, at any step:** a production write, deploy or Ops step; credentials;
production data that cannot be restored; spend past the estimate's upper bound; a durable public
name or a store build; a specification contradiction that changes a deliverable; an edit to
`GUARDS`. Each parks its unit, and the run goes on.

**What the grant merges, and the owner reads at deploy:** money, stored-data formats, dependency
changes, shared contracts and schemas, and migrations (a migration runs at deploy, an Ops step).
Every review the tier runs still runs, and the landing check passes first. A real money decision,
such as a chargeback policy or a live provider, is a card, and still asks.

**Which card kinds ask.** `code` and `taste` are decided by the grant; `owner-fact` and
`never-auto` ask. The `ASK` line comes from every state file's decision rows: a kind whose
reversals pass 10% of its last 20 grant decisions joins it. Widening is the owner's word, a
`KIND-<kind>` row, proposed by the retro when 90% of the last 20 answers took the recommendation;
`never-auto` is never promoted.

**The digest** is how the owner reads the grant: every `By: grant` and `By: default` decision and
merge since the last read, each with its reversal cost. The owner answers "ok"
(`harness-due.mjs --digest-read`) or with a reversal row stating the fact it adds. Nothing blocks
on it: `--digest-read` only marks it read, and the end of a run shows at most five items. (The v10
valve that held claims over 10 unread items cost 31 owner stops; [§17](#17-version-history).)

### Owner stops, and what is not one

Four things stop for the owner, and each parks its unit: a card on the never-by-the-grant list, of
the `never-auto` kind, or of a kind `ASK` lists; a divergence that changes a deliverable or its `Demo:` line; a gate the grant
does not cover (the table says ask, the kickoff narrowed it, or the landing check said `NONE`);
and an Ops step, a deploying push included. Each is asked last: the run parks the unit with its merge
line ready, goes on, and a deploying push runs at the very end.

**Not a stop:** finishing a step, a full context, the second family being unavailable, findings
arriving, a red gate that can be attributed, a T decision, a non-blocking question, a third or
fourth fix round, a `SPLIT`, a due report, a reversible kind, a flaky gate's re-run, an admission
refusal for low memory, a never-auto product merge, or "what next?". In the v12 study, "wait for
the owner's go" after low memory cost one install 6 stops and 189 minutes (measured).

### Tripwires

[`reference/rules.md`](../skills/harness-bootstrap/reference/rules.md) §2 lists events that mean a run
has gone wrong. A tripwire stops the fixing: the judgment model re-plans the area once, and a
redesign that trips again cuts it. How often each fired in the origin project is in brackets
(self-reported).

- A fix introduces a new blocking finding (4). The strongest of them.
- Scope has outgrown the tier (4).
- Elapsed work time beyond 3× the tier median (3).
- A re-tier into never-auto (1).
- A behaviour claim the claim auditor failed that its fix's re-run still does not back. Until v9
  this was a second consecutive `FALSE CLAIMS`, and on one install it fired twice on record prose.

The numbers ship as empty slots: "Do not ship the thresholds".

### The scope guard

[`reference/scope-guard.md`](../skills/harness-bootstrap/reference/scope-guard.md) classes each finding
as **IN**, **BLOCKER**, **CRITICAL** or **OUT**. OUT is filed only when it is a reproduced P0–P2,
owed deferred work, an owner decision or the owner's request; otherwise it is dropped. Decisions go
in a log with reversal cost: `ID | Date | Class | Card kind | Decision | By | Why | Rejected alternative
| Reversal cost | Kind`. `By` is `owner`, `owner-other` (the owner chose another option), `grant`, `default`
or `agent`. A reversal row says `reverses DEC-n`, and a promotion is a `KIND-<kind>` row; the retro
reads both. Later questions are batched to at most one owner round per working day.

## 9. Review and verification

### The three lanes

| Lane | Question | Runs | On | Verdict |
|---|---|---|---|---|
| **A** plan conformance | Was the plan built, all of it, and nothing else? On Small, also: does the tree back each claim of the record? | Step 4, once per unit | Sonnet, read-only, or Codex `lane-a` | `CLEAN` or `GAPS — n blocking, m advisory` |
| **B** blast radius | Who else reads what changed? | Step 8, riding in the second family's adversarial pass | Opus agent only when the second family is out and the Impact Analysis lists a reader outside the diff | Findings |
| **C** claims | Does each test fail when its behaviour breaks, and is each "Done when" behaviour claim true? | Step 8c, before the FULL, Full units with critical code only, one round | Sonnet, passed on dispatch since v13; may sabotage in its own worktree only | `CLAIMS HOLD` or `FALSE CLAIMS (<n>)` |

Sources:
[`reference/conformance-auditor.md`](../skills/harness-bootstrap/reference/conformance-auditor.md),
[`reference/blast-radius-auditor.md`](../skills/harness-bootstrap/reference/blast-radius-auditor.md),
[`reference/claim-auditor.md`](../skills/harness-bootstrap/reference/claim-auditor.md).

### Who reviews what

`review-gate.mjs` decides from facts about a diff, and it names the role that wrote it with a
required `--writer` (`main`, `bounded`, `second`, `mixed`). The rule underneath is: **whatever one
model family writes, the other reviews.**

| Review point | Written by | Reviewed by |
|---|---|---|
| Slice, cold | Anyone | Nobody (`defer`); the unit review covers it |
| Slice, critical | Opus | The second family |
| Slice, critical | Anyone but Opus | An Opus code-reviewer, immediately |
| Unit, Small | Opus or Sonnet | The second family, plus triggered specialists |
| Unit, Small | Second family or mixed | The Opus code-reviewer, plus triggered specialists |
| Unit, Small but a critical path | Any | The Full lineup; the row must be re-tiered |
| Unit, harness lane | Any | One cross-family review over the diff; a path outside the harness's files sends it to the Full lineup |
| Unit, Full, `production: live` | Any | One Opus code-reviewer, the second family's adversarial pass, triggered specialists, the test analyzer when tests changed |
| Unit, critical code, `production: none` | Any | The second family's review and adversarial pass, plus specialists but no `silent-failure-hunter` |
| Fix, P3 only | Any | None. At `live`, a P3 batch once per slice set; at `none`, no batch. On critical code not written by Opus, an Opus reader (the cross-family reviewer at `none`) |
| Fix, cold, P2 only | Any | None (`defer`): the unit review reads it when one is still to come, its regression tests otherwise |
| Fix, cold, P1 or P0, round 1 | Main or bounded model | The second family |
| Fix, cold, P1 or P0, round 1 | Second family | The Opus code-reviewer |
| Fix, cold, round 2 or later | Any | Round 2: none, "its regression tests prove it"; round 3 or later with a P1 or P0 fixed: `cut` (below) |
| Fix, critical, P2 (rounds 1 and 2), or P1 within 40 lines | Opus | The second family |
| Fix, critical, P1 over 40 lines | Opus | The second family and Opus, at most two Opus rounds |
| Fix, critical | Anyone but Opus | Opus |
| Fix, critical, P2 only, round 3 or later | Any | None (`defer`): no ladder; the landing check re-reads every critical path it changed beyond reviewed content |
| Fix, P1 or P0, round 3 or later, cold or critical | Any | `cut`: the open area goes behind a flag or out of the diff, the unit lands what is green, the rest becomes the next ready row. None is asked |
| A new P2 a re-review finds | Any | A follow-up, never another round |
| Fix, harness lane | Any | Round 1: the other family; round 2: `adversarial`; round 3: `drop` the change, one line in `upstream-notes.md` |

**v12 cut what did not find.** A study of 14 installs over 10 days (*classified*) counted what each step
found. Fix re-reviews hit in 5% of 281 runs; the Sonnet reviewer, the database reviewer and the Opus
blast-radius auditor found 0, 0 and 2 P0 or P1 in 67 runs between them, while the Opus reviewer found
22 in 205; the claim audit spent 23.5 hours over 170 runs for one P1. So a fix that closed only P2s is
`defer`, P2s go in one batch round, the Opus reviewer reads what the second family wrote, a Sonnet one
runs only as the fallback when the second family is out, and lane B's Opus auditor needs a reader
outside the diff. The two families still rarely find the same bug, 16 of 174 P0 or P1 (9%), so
neither family's pass was cut.

**v13 ran exactly what the gate names.** The unit review dispatches what `review-gate.mjs` names and
nothing more: an agent whose description says "MUST BE USED" never adds a reviewer, the blind second
plan runs on Full only, lanes A and C never run on a test-only diff, and a change to a `RECORDS` path
leaves every review row standing. In the v12 study the reviewers run beyond the lineup cost about
$150 and found no P0 or P1 (classified), and one install's 5 landing re-reviews came from state
commits, a missing `--base` and 3 test lines. Per-slice review now runs on critical slices only: the
second family's P1s per slice came from stateful money and data-store slices, and it was mostly
clean on the rest, so its quota goes to the passes that find (`reference/cross-model.md`). A golden
matrix in the gate's suite, `review-gate.golden.json`, pins one decision per case, so a change to
the routing shows as a diff of that file.

**Fix rounds are counted and capped.** Rounds 1 and 2 are re-reviews of the fix diff by the
reviewer whose finding was fixed. Round 3 cuts the open area when it fixed a P1 or P0.
`review-gate.mjs --kind fix --state <state file>` counts the round from the ledger's fix
rows, and a `--round` below the highest recorded exits 2, so a ladder cannot restart at 1. In the
v12 study one unit's fix rounds reached round 10 (measured).

**The batch audit.** Per-unit review is not the last read of never-auto product code: before each
deploy the deploy list gets one second-family adversarial pass over the combined diff of its
critical paths ([§8](#the-deploy-list)).

Specialists join where the risk map's triggers hit, including fix re-reads and a deferred fix:

| Specialist | Trigger |
|---|---|
| `silent-failure-hunter` | Money, settlement, webhooks, notifications, a discarded result |
| `security-reviewer` | Auth, sessions, tenancy, permissions, a public route |
| `database-reviewer` | A migration or schema file only |
| `pr-test-analyzer` | Tests changed, on Full, on Sonnet |
| `react-reviewer` | Only on project opt-in |
| `typescript-reviewer` | Folded into the code-reviewer's brief, after finding 1 unique P0 or P1 in 14 days (classified, 2026-10-10 to 24) |

A diff of docs alone skips `review-gate`. The simplicity lens runs once per family, on Full only. The optional review workflow
(`templates/workflows/review.workflow.js`) runs the Claude side of the fan-out deterministically, and fails
closed: a finding is refuted only with `isReal === false` and confidence of at least 0.8. The second family's
review and adversarial pass stay outside it, through `codex-run`, and it runs lane B only when the second
family is unavailable.

### Severity

| Severity | Means | Consequence |
|---|---|---|
| **P0** | Data loss, security or isolation breach, wrong money, outage | Blocks |
| **P1** | Correctness defect or blocker | Blocks; opens a round |
| **P2** | Robustness | Fixed if in scope at `live`; at `none` it rides along |
| **P3** | Nit | **Never opens a round.** Rides along on a line the round already changes; at `live` the unit's P3 batch, at `none` dropped outside the diff |

**Severity is judged against the stakes line,** which every reviewer brief carries since v9. A P0
or P1 must be reachable under it: a finding that needs a hostile local user on a one-developer
local app, or real records in a fictional-data prototype, is P3 or OUT, and names the condition.
Before this, one documents-only install raised P1s on exactly those conditions (classified, to
2026-11-07).

### The landing check

An edit to critical code after its last review once reached mainline unread, so the check is code.
A review run's ledger row records the tracked tree the reviewer read (`tree`; none when an index flag hides an edit),
the tree it diffed from (`baseTree`), and whether the tree moved during the run. `review-gate.mjs
--landing <result> --base <mainline> [--trust <commit>]` follows each critical file from the
mainline's content through the `baseTree → tree` changes of the `ok` rows of `review`,
`adversarial` and `adversarial-frontier` runs, and passes when it reaches the result's content. A
row from the host's own family never counts: on Claude Code only Codex rows do, whatever `HARNESS_HOST` says. Where no host
names itself, no row counts, so a stripped environment fails closed. An adversarial row counts for its
whole `baseTree → tree` range, whatever its brief narrowed, so from v12 both wrappers append that range's
files (up to 200) to the pass's prompt and ask it to read each. From v13 a run whose tree moved only
in `RECORDS` paths, the state and steps files, still counts as not moved, in `codex-run` and in
`claude-run`, so bookkeeping during a review never voids it. One line, exit 1 unless `PASS`:

| Verdict | Means | Then |
|---|---|---|
| `PASS` | No critical file changed, or each one's content is reached | Copied to the state file's `Landing:` |
| `RE-REVIEW` | Critical content beyond what the reviews read: an edit after them, an auto-merge, a conflict resolution, or, from v13, a critical path no review read at all (then from the base) | The second family's adversarial pass over the delta, with the `--base` the line names, then check again |
| `NONE` | A path in `GUARDS` changed (a guard, a gate, a reviewed block), the host is unknown so no row counts, or a path git cannot look up | The owner merges, with the owner key, asked in chat first ([§8](#the-standing-grant)) |

The commit and merge hooks run the check on the result being committed, and the
`reference-transaction` hook on every other move of mainline, with the mainline's committed copy of
the script and every `NODE_*` variable unset, so the state-file line is a record, never the
enforcement. `core.hooksPath` is absolute: git resolves a relative one from the directory a command
runs in, and `git -C .git update-ref` then found no hook and moved mainline. `harness migrate --apply`
rewrites a relative `.githooks` (`MIGRATE hooks REWRITE core.hooksPath -> <top>/.githooks`), and
`harness migrate --check` fails a relative one. Under husky migrate keeps the value as written, and husky writes
`.husky/_`, relative, so a mainline move run from inside `.git` runs no hook; `pre-push` is the backstop
(`runtime/guard/known-limits.md`, row h2). The value must name the main checkout: set from
`--show-toplevel` in a linked worktree or the run-gates snapshot, it names a directory that goes away,
after which git runs no hook ([`reference/commit-guard.md`](../skills/harness-bootstrap/reference/commit-guard.md)
› Installing has the canonical form). A move git runs outside
the working tree (inside `.git`, or with `GIT_DIR` from another directory) is refused. The stakes a review decision reads come from `AGENTS.md` at the base, outside fenced
examples, so a branch cannot lower its own review. **Limits:** a remote-tracking mainline ref moved
by hand is trusted; the hook runs a working-tree copy of the guard, so a branch that edits
`.githooks/` can run its own copy at its own merge; a moved clone runs no hook until
the install step runs again (`harness-status` names it); an edit undone before the reviewer exits is not seen; a sparse
checkout earns no landing; rows written before v10 carry no `baseTree`, so a unit in flight across
the upgrade lands on a fresh review; that an adversarial pass read every file of its range is asked in its
prompt, not checked.

### How findings are handled

- **One scratch directory per dispatch,** `.review-work/<name>/`. Four reviewers once overwrote each
  other's files in a shared directory, and a compaction once lost reviewer reports held only in chat.
- **Hold edits until every reviewer has reported, and never stage with `git add -A`.** Reviewer probe
  files were swept into commits six times (self-reported).
- **Reproduce before fixing.** A finding that does not reproduce is retracted, never "fixed", while a P0 or
  P1 nobody can verify stays blocking ([§19](#verified-disagreements-in-the-skills) on where that line falls).
  About 6% of findings were artefacts in one project's log (self-reported), and 2.4% were rejected across
  2,961 findings ([§19](#numbers-that-do-not-agree)).
- **Triage by scope class, then severity.**
- **One fix brief per area.** A fix commit is new code, and it gets reviewed as such: 42 of 200 valid
  product P0 or P1 findings were introduced by fix rounds (classified, 2026-10-10 to 24).

### What counts as proof

- **A control is seen failing.** One guard sat inside a `describe.skip` and had never run. A control
  never seen red is only an assertion.
- **Validation cannot pass having run nothing.** All eleven live cases once skipped on a green suite,
  which is why counted gates exist.
- **No pass by cache, skip or missing binary, and no piping through `tail` inside `&&`,** where the
  pipe hides the exit code.
- **Mutation has rules:** restore with `cp` and check with `cmp`; confirm the mutant applied; mutate
  operands as well as branches; a kill belongs to the tree it was measured on. One pass over call
  arguments found 18 survivors that branch mutants had missed (self-reported).
- **FULL is the session's, once per unit, last, at step 8d.** Executors and reviewers run `harness gates
  --since <the slice's base>`: the command guard refuses FULL inside a subagent and `run-gates.sh` exits 99
  under `HARNESS_ROLE=executor`, which both wrappers set. 128 of 324 FULL runs in three days ran inside
  subagents (measured). FULL waits for admission and a lease slot, and a gate past 60 minutes fails with
  `(timeout after <n>s)`. A FULL red after its retry is diagnosed from its log before any re-run, and a
  re-run on the same tree names its changed cause; a flake never goes to a cold fix. In one install of
  the v12 study, 0 of 21 FULL reds came from the diff (classified).
- **A known red is not a fix round, and code says which reds are known.** `run-gates.sh` keeps, per gate,
  the failing tests of the last FULL run at the mainline's tip from a clean tree, read from the `run-counted:
  FAILED <file> :: <test>` lines (the file relative to the repo top, also when a workspace runner prints it
  from inside a package), with the commit it ran on; a mainline pass clears them, and a run whose
  tree moved records nothing. On a branch whose merge base that commit contains, a gate that is one
  run-counted call and fails naming only tests in that record, each in a file the merge base has, the diff
  and the untracked files leave alone and that spells the test's title, prints `KNOWN`
  instead of `FAIL`: it blocks nothing, is never cached, and gets one follow-up row. A failure it cannot
  name stays `FAIL`. With no record yet, one `--snapshot` run at the mainline's tip makes it. 28 of 179 FULL reds in the v12 study were pre-existing or flaky (*classified*). It
  checks the failing test's file, not the code the test covers ([§19](#known-gaps)).
- **Commands decide, not claims.** "The report is a claim" became a rule after the 87-of-88 figure.
- **A "done" report ends with the step ledger.** A step missing from it did not run.

## 10. Models and hosts

The routing follows one idea: **split by recoverability**. The judgment model works where a miss
cannot be corrected forward, the bounded model where an exit condition bounds the work, and the
second family where it finds the most for the least.

| Role | Claude Code | Codex | ZCode |
|---|---|---|---|
| Main session, critical implementer, Full code review, specialists, the reviewer of what the second family wrote | Opus | gpt-6.1-sol | GLM-5.3 |
| First builder for cold slices, cold fixes, cold tests and doc rewrites | Codex, through `codex-run` | The bounded model, since `claude-run` has no write kind | Codex |
| Per-slice review, Small review, re-reviews, adversarial pass | Codex | Claude, through `claude-run` | Codex, then Claude when it is out |
| Fallback cold builder, delegated builders, P3 batch, conformance auditor, the step 8c claim audit (since v13), test analyzer, runners, release runbooks, the code reviewer when the second family is out | Sonnet | gpt-6-luna | GLM-5.3-Flash |
| Lane B when the second family is out and a reader sits outside the diff | Opus | gpt-6.1-sol | GLM-5.3 |

The model names come from `templates/harness-models.json` and date quickly: each install re-derives
them from its host's CLI. **Kimi** is supported in the skills' wording and has no row in that file
([§19](#verified-disagreements-in-the-skills)). The canonical table is in
[`reference/gate-design.md`](../skills/harness-bootstrap/reference/gate-design.md) › Model and effort.

**Effort.** The floor is `high`, on every dispatch and the main session. `xhigh` needs a reason in the
brief. `max` needs the owner's word, because `max` reviewers cost 5.5–8× what `high` did (measured,
2026-10-24), and a session left at `max` passes it on to every subagent. Every generated agent pins
`effort: high`. The `CLAUDE_CODE_EFFORT_LEVEL` variable overrides both.

**Pass the model explicitly on every dispatch,** so that nothing inherits a session's or a global
setting.

**Executor override.** A slice may say `executor: codex | opus | sonnet | auto`. The owner's word beats
risk routing, which beats the default. Lowering the writer on critical or never-auto code is a C
decision.

**When the second family is out.** Quota, a login or a missing binary never stops a run. Per-slice
review falls back to a Sonnet code-reviewer on cold code or an Opus one on critical code, and the
adversarial pass falls back to Opus. All of these are recorded `degraded`, which itself blocks an
automatic merge. A pass the provider's safety filter refused is different: `codex-run` exits 5, the
ledger says `refused`, and only that pass reruns on Opus with the same brief. In the v12 study 9 of 362
adversarial passes were refused, and the wrapper had recorded them as `failed`.

### Wrappers

[`reference/cross-model.md`](../skills/harness-bootstrap/reference/cross-model.md) owns the table of
kinds. What the wrappers are for:

- **`codex-run.mjs` fixes model, effort and sandbox per kind,** because a bare `codex review` inherits
  the global effort. Review kinds run read-only, and `implement-cold`, `fix-cold` and `docs` run
  `workspace-write` inside the worktree.
- **`claude-run.mjs` has read-only kinds only,** with a per-run cost cap and tools restricted to
  Read, Grep and Glob. Writing is never a kind: the host builds, and Claude reviews.
- **Trust the wrapper's exit code,** never the agent CLI's own. Exit 3 means unavailable, which takes
  the fallback route.
- **A budget guard** holds back non-essential kinds past a threshold (default 85% of the weekly
  meter), and `CODEX_RUN=on|essential|off` is the owner's switch.
- **Spend the quota on the high-yield passes.** In the v12 study the Codex weekly meter ended at
  91–97% (measured), much of it on per-slice reviews of cold code that were mostly clean. From v13 a
  cold slice gets no per-slice review, and a flake never goes to `fix-cold`
  ([`reference/cross-model.md`](../skills/harness-bootstrap/reference/cross-model.md)). The v13
  target is a meter under 80% at the end of a week.

## 11. `delegate-tasks`

[`skills/delegate-tasks/SKILL.md`](../skills/delegate-tasks/SKILL.md) is the dispatch engine. Run by
hand, it handles a batch of well-specified work. Inside a harness run, the runner hands it each
bounded segment, and Gate 1 approves the slicing table.

**The idea:** the main session stays the architect. It writes specs, executors build, and commands
decide what passed. "Commands decide, not claims."

**What never delegates:** understanding, design, diagnosis, triage and the commit.

**The slicing table:**

```markdown
| Slice | Files | Kind | Executor | Order / wave | Gate | Expected counts | Risk | Deliverable |
```

**Routing, by what the work is:**

| Work | Executor |
|---|---|
| Copy, mechanical changes, UI against a contract, tests for cold code, non-critical fixes, docs | The second family first, while it is available and under its budget, else Sonnet. Sonnet when the slice needs a browser, a service the sandbox cannot reach, or steering mid-run |
| A contract or domain logic | Opus, serially |
| Critical code | Opus only, serially |

**Five spec kinds** ([`delegate-tasks/reference/spec-templates.md`](../skills/delegate-tasks/reference/spec-templates.md)):
Build, Fix, Control, Check and Plan. Specs are written to `.claude/tasks/<run-id>/NN-slug.md`.

**How a dispatch is checked:**

1. The spec is checked before dispatch.
2. A slice is sized to about 70 tool calls and a peak under 200K of context. This matters because
   after a subagent compaction 147 of its next 170 Reads re-read files it had already read (measured,
   over 59 compactions).
3. Its file fence is checked with git (`git status --porcelain -uall`), not from its report.
4. Its gates run as separate commands, never one `&&` chain, so that the first failure does not hide
   the others.
5. At most three fix rounds standalone; in a harness, `review-gate.mjs` cuts at round 3 when the round
   fixed a P1 or P0, none asked. A slice reads `verified` only when green.
   Inside a harness the runner's step 8d FULL verify is the strongest check, and nothing extra runs on
   the same tree.
6. Every brief runs the scoped tier only (`harness gates --since <the slice's base>`, never FULL), and tells
   a script that starts a shell or a server to give it its own process group (`detached: true`) and kill
   the group (`process.kill(-pid)`) on timeout or when done. One review's probes killed only their direct
   child, and about 96 shells spun for 9.5 hours (measured).
7. **Budgets end stuck runs.** Each dispatch gets a wall-clock budget of twice the slice's estimate, at
   most 45 minutes. Past it, an executor whose output has not grown for 15 minutes is stopped with
   `TaskStop`, re-dispatched once with a note in its spec, then cut. The state line shows what runs
   (`running: <slice> <model> <age> · … (quiet <m>)`), so the owner never asks. A wait uses the host's
   completion notice or a bounded `timeout`, never a background `until` or `tail -f`. 21 "is it still
   running?" prompts in three days, four of them real hangs (measured).

**Worker sessions, when subagents will not do.** Since v12 a separate own skill,
[`coordinate-sessions`](../skills/coordinate-sessions/SKILL.md), covers work that is too big for a
subagent: two or more units, each over about 70 tool calls or a 200K peak, or needing the owner mid-run
or review rounds of its own, with disjoint write sets, ready now. This session becomes the controller.
It writes one board and one kickoff per worker, gives each worker its own worktree, write set and ID
range, and keeps for itself what two sessions must never do at once: FULL, every merge into the
mainline, hub files and the next free record number. Workers are sessions the owner starts in their own
terminals; they talk to the controller over cross-session messages, the file first and the message
second. `board-check.mjs --plan` refuses write sets that share a file; run against a live board it prints
`FENCE` for a write outside a worker's set and `OVERLAP` for two workers changing one file. Three
controllers had been built by hand in three installs, and each re-learned the same traps: one owner
relayed 16 messages by hand, and another controller's 32 sends drew 18 replies (*measured*). It is
suggested as one card and starts nothing before the owner's yes, since N sessions cost N times the quota
and the owner's attention. In a harness, a worker runs its unit to the land commit and stops; the
session-resume hook shows a worker only its own row, and a worker's `--since` run that is promoted to
FULL exits 99. Codex, ZCode and Kimi workers cannot receive messages and report through their log.

**coordinate-sessions v2**, shipped with v13, answers what the v12 study found on the owner's
machines: up to 16 sessions at once on a 16 GB Mac, 8 or more for 28 of the 54 hours, and silent
worker stalls of 1 to 6 hours, the longest 353 minutes (measured).

- **One cap for the machine.** The worker cap now counts every worker on the host, every project's
  runs included. Each controller registers its run with `board-check.mjs --host --register <board>`
  and releases it at the end; `--host` prints the workers, the cap and the free memory, and says
  `HOST AT CAP: start no new worker` at the cap. Five projects had each computed the cap alone, and
  the caps added up to 15. The formula is in the skill's When to Use.
- **A watchdog instead of the owner.** `board-check.mjs <board> --transcripts` reads each worker's
  transcript: `PROMPT` is a tool call waiting on a permission dialog, and the controller tells the
  owner which terminal, by row and worktree; `IDLE` is a turn that ended on no state line, or on `RUNNING`
  with nothing running, and the controller sends it `GO` or `PING`, never the owner; `NOTRANSCRIPT` gets a `PING`, and
  the owner hears of it only after two unanswered. `--watch <board> --every 600` runs in the
  background, prints a baseline, exits on the first new finding, and is re-armed after each event.
- **Worktrees from a script.** `worktree-add.mjs --branch --path --base --board` makes each worker's
  worktree the same way every time: env files linked, never copied; the files the project names
  copied; the board's `Setup:` line run; the main checkout's hooks path restored; leftovers removed.
  It ends on `WORKTREE READY <path>` or `WORKTREE FAILED <step>: <reason>`. Workers re-entering their
  worktree after a compaction lost 851 worker-minutes in the v12 study (measured); now a worker
  re-enters only when `git rev-parse --show-toplevel` differs, and the session-resume hook says
  `do not re-enter`.
- **Worker rules.** A worker's turn never ends while a next step can be dispatched. It sends
  `STOPPED <unit> · <cause>` when it cannot go on, ends on the state lines of
  [§7](#the-queue-run-and-the-state-line), and never addresses the owner as "you". A never-auto
  product unit merges like any other; only a `GUARDS` diff or an upgrade needs the owner key, asked
  in chat.
- **A fresh worker session after 2 units or a compaction.** The worker ends on `DONE — …; nothing
  runs here, close this terminal`, and the controller writes the next kickoff. One worker had run
  11 compactions at 170–220K (measured).
- **On the owner's side:** at most two projects run worker sessions at once on one machine. The cap
  keeps the sessions within the machine; this keeps the owner's attention within reach.

## 12. Context

[`reference/context.md`](../skills/harness-bootstrap/reference/context.md) is the source.

**Why context is the cost.** Every API call re-reads the whole context. So a turn is the unit of
cost, spend tracks context size rather than output, and subagents do reading that the main thread
would otherwise pay for on every later turn.

**"The owner never manages the context."** The harness never stops for a compaction, never offers
`/compact` or `/clear`, and never asks for a new session. Auto-compaction is the reset and the state
file is what survives it. The model cannot clear or compact itself: no tool, hook field or setting
requests either. What it can judge is what the main thread reads.

The evidence for this rule is a reversal. v3 to v7 offered `/compact` with a keep-line, and `/clear` at
gates. Over 14 days the owner pasted 94 keep-lines and typed 38 `/clear`s. A clear came at a median of
170K and the cleared session cost a median of 90K before its first step, so it freed about 80K, not
the "resume from about 8 KB" the references had claimed (measured, 2026-10-23 to 11-06).

**The levers,** as measured over 21 days and nine installs (2026-10-05 to 26):

| Lever | Finding | Kind |
|---|---|---|
| Auto-compact window | Against the configured windows, 300K −4.0% of main-thread spend, 250K −5.4% with more compactions, 150K +69%, 1M +20% | Estimate, from a replay within 0.1% of actual spend |
| Cache expiry while the owner is away | 183 requests after a gap of over an hour rewrote the whole context: $267, 9.6% of main-thread spend | Measured |
| The always-loaded base | Compaction lands near 106K; a fresh session starts at 22–108K by project | Measured |
| Subagents | 59% of spend in that window | Measured |

So the harness sets `autoCompactWindow: 300000`, sends every blocking card as text, and holds the
base to a ratcheted budget: `check-agent-docs.mjs` warns over that budget, and its `--base` lists the files.
Only a file over a host's hard read limit fails, since the host drops the rest.

**What survives a compaction:** the registry `Step`, the state file, the steps file, commits,
`.review-work/`, `CLAUDE.md` and `AGENTS.md`, which holds the standing grant. Chat does not. A kickoff's
stop line survives only inside the summary while no row is held ([§19](#known-gaps)).

**State is written at every step boundary and committed at three points:** Gate 1, before the FULL
verify, and the land. The file survives a compaction on disk, so a commit per step buys nothing. The
v12 study counted 12 to 28 harness commits per unit (measured); the v13 target is 5 or fewer.

**Tool discipline** is a verbatim block in every generated agent and every brief: parallel tool calls
in one message, whole-file reads rather than small `sed -n` slices, one search with several patterns,
a completion notice rather than a sleep loop, shrunken screenshots. Its origin is a measurement: 96%
of implementer turns made one tool call, there were about 4,500 slice reads, and one session had 41
sleep polls (measured, 2026-10-24).

## 13. Guards, merge and push

[`reference/commit-guard.md`](../skills/harness-bootstrap/reference/commit-guard.md) is the source.

**Land order is fixed:** guard → landing check → land commit on the unit branch (the closed state file
and the FULL's summary, records only, with the `Unit:` and `Never-auto:` trailers; the record and log
row were committed at 8b) → release the row → merge `--no-ff` → push by the grant. A runner that
merges before releasing its row gets refused by its own guard.

**The landing refusal.** Every commit, merge and other move of mainline runs the landing check on
its result, with the mainline's committed `review-gate.mjs`, and refuses on anything but `PASS`
([§9](#the-landing-check)). A squash, a SHA, a tag, a pull, a fast-forward and a reset are checked
the same way; a machine without `node` is refused. `HARNESS_LANDING=owner` is the owner's override:
the refusal never names it, and it is for a `GUARDS` diff or a harness upgrade only. The session asks
in chat first, after running the merge hook's checks itself, and never prints a command for the owner
to type. On the owner's yes on Claude Code it runs `HARNESS_LANDING=owner git merge --no-ff
<branch>` (or `git commit`, or `git push`) itself, as one command (since v14 also with `-C <dir>`,
in a pipe or a chain, but never inside a substitution or a loop), and the generic guard turns it
into a prompt (`landing-override`, owner-class), `Owner key: HARNESS_LANDING=owner is the owner's
key past the landing check: the owner turns it, never an agent. Approve to run it as the owner.`;
the owner approves it with one key. Since v14 the prompt runs no landing check of its own. Every
other line that sets, reads into or clears the variable is refused, `BLOCKED (landing-override):
HARNESS_LANDING is the owner's key past the landing check: an agent never sets, reads into or clears
it. Fix what the landing check reports, or ask the owner.` The guard also refuses a git line that
sets or clears a host variable (`host-override`).

**The generic guard (v14).** The text guard is at most 400 lines and 100 ms, and written for honest
mistakes: a crafted bypass is a known limit, never a P1. Its eight built-in rules each cite a real
command (`runtime/guard/cites.json`). It refuses the hooks-off words (`no-verify`:
`--no-verify` or commit's `-n`, `HUSKY=`, the husky CLI; `hooks-path-override`: a `core.hooksPath`
set by `-c`, `GIT_CONFIG_*`, a relative or foreign value, or `--remove-section core`),
`landing-override` and `host-override` as above, and three habits: `unbounded-wait`, a background
loop, `tail -f` or `watch` that no `timeout <n>` encloses (96 orphaned shells spun for about 9.5
hours after a probe killed only its direct child, measured); `full-verify-executor`, a FULL
`run-gates.sh` inside a subagent; and `codex-background`, a Codex or Claude run sent to the
background with `&`. Two hits are the owner's and asked: the owner form, and `remote-change`, a
`git remote set-url|add|remove|rm|rename` or a `remote.<name>.url` or `.pushurl` write. A refusal exits 2 with
`BLOCKED (<rule>): <reason>`. The prompt appears only in the modes that ask; elsewhere an owner hit
is refused, ending `` The owner runs it: `! <command>`. `` It fails open: any error of its own lets
the command through, and it logs each ask, refusal and error to `$HARNESS_HOME/guard-log/`. The git
side is the backstop: the landing check, a refused rewind or delete of the mainline, and the
`pre-push` stub, which alone refuses a force push or delete of a protected branch, and any push to
one when the pushed commit's merge block says `Push deploys: yes` (`push-deploys`). Those branches
are `bindings.command-guard.MAINLINE` when bound, else the `mainline` field's names with `main` and
`master`, the mainline always among them (migrate carries a v13 one-branch `MAINLINE` into the field,
so v14 protects `main` and `master` beside it; to protect it alone, bind `bindings.command-guard.MAINLINE`);
the command guard itself reads no push. **Why it shrank:**
the template guard had reached 2,256 lines and the installs' copies 31.5k; in 131,525 commands it
made 5 real catches and 63 useful habit corrections, and `credential-read` made 97 refusals, none of
them a real secret read (measured, 2026-11-25). v14 removed the 829-line parser, `credential-read`
(with no replacement: no sandbox `denyRead` and no deny rules, since the agents' hosts are dev
environments whose credentials are for testing; the owner's decision, 2026-11-28), the push rules (`push-deploys`, the
force-push and delete rules, `merge-ff-mainline`; the git hooks now refuse each, since they see
the real target), the fail-closed machinery and every install's
own guard code. Its limits are tests in this repository: the size and time budget, and a real
transcript command behind each new rule. Edited guard code is caught by content, not by a lint:
`harness doctor` re-hashes the runtime, and `harness migrate --check` fails on a harness copy left in
a repository.
`harness guard matrix` runs `runtime/guard/matrix.json` with the default bindings, 76 rows: 26 command
rows (3 of them asks), 2 edit rows, 22 git rows (5 of them allowed) and 26 known limits, each with its backstop in
`runtime/guard/known-limits.md`. `harness guard audit`, which the `guard-audit` skill runs, checks
each rule against its cite, counts the week's refusals by kind (real catch, habit, false alarm,
self-failure) and checks that every install's hooks are intact (`harness guard check` for one
repository); a rule with no real catch in four weeks and any false alarm goes.

**`SCOPE`.** `SCOPE=checkout` is the default from v13. With one checkout it behaves as `repo` did:
every row locks the main checkout. With worktrees, a held row locks only its own checkout, and the
merge hook refuses a merge of a branch that still holds a row. **It fails closed:** a `Worktree` cell
that does not resolve, or names a directory that is no checkout `git worktree list` shows, refuses
every commit and names the cell. Two installs had flipped to `checkout` by hand, and one closed a
fail-open where such a cell locked nothing; another ran one unit at a time for 40 hours under
`SCOPE=repo` (measured, the v12 study). `SCOPE=repo` stays for an owner who asks for it: the guard
then refuses a mainline commit while any row is held. Either way, a parked row sits in another table
and blocks nothing. `core.hooksPath` names `.githooks`, which every worktree holds, and coordinate-sessions' worktree
script restores it if a tool in a worktree rewrote it. A session started in a unit's worktree is told
`in <checkout> (the unit's): do not re-enter`, so it works where it is.

**Who may do what:**

| Action | Small | Full | Never-auto product category | `GUARDS` diff, never by the grant |
|---|---|---|---|---|
| Merge | The session, when green and the landing check passes | The same | The same, with the `Never-auto:` trailer; the owner reads it at deploy, on the deploy list | The owner, with the owner key, asked in chat first |
| Push | The grant (`push after merge`) | The same | The same | The owner: `push after merge` reaches only a merge the policy or grant made |

Where a push deploys (`Push deploys: yes`), it is the owner's Ops step, whatever the tier, asked in chat;
`pre-push` refuses it in any form but the owner form, which the command guard turns into one owner key.

**Failure handling.** The generic guard fails open if it errors, and no rule refuses a plain `git
push` of a branch that is not protected. This is a recorded choice with a cost ([§19](#verified-disagreements-in-the-skills)).
Bypasses happened in five projects, where a rule lived only in prose (self-reported); this document does
not describe how. v10 moved the landing rule into the hook for that reason.

**What a project may add:** its own command rules as data in `bindings.command-guard.EXTRA_RULES`,
`{name, re, flags?, reason, cite?, owner?}`, each citing a real command and matched against each
command of a line after the built-ins (an entry that does not read is dropped and logged as a
`guard-error`); its own protected paths in `bindings.edit-guard.PROTECTED`, which add to the
built-in ones; its protected branches in `bindings.command-guard.MAINLINE`; and `CODEOWNERS` with
branch protection where the platform has it. Project rules tighten, never loosen. `harness migrate --check`
fails while the old guard's function rules are not rewritten as `EXTRA_RULES` data (`MIGRATE check FAIL
command-guard.EXTRA_RULES: the old install's function rules (<names>) are not rewritten: …`), and on a guard
list entry that is not usable (`MIGRATE check FAIL bindings bindings.<module>.<NAME>[<i>]: <why>; the guard
drops it`).

**What the skill refuses to adopt** ([`reference/gate-design.md`](../skills/harness-bootstrap/reference/gate-design.md)
› Do not adopt): `orch-*` pipelines; reviewers that edit inside a review; self-evaluation; multi-model
wrappers pinned to an older CLI; loops that push on their own; keyword-matching hooks and disabled
hooks; verification loops whose pipes hide exit codes; and generators that write into hand-curated
instruction files.

## 14. Measurement and learning

[`reference/learning.md`](../skills/harness-bootstrap/reference/learning.md) and
[`reference/log-format.md`](../skills/harness-bootstrap/reference/log-format.md) are the sources.

Before v5, the learning loop was the owner's memory. Transcripts expire after 21 days, and an observer
plugin kept 209 MB without producing one instinct (self-reported). So measurement moved into the run.

### What gets measured

- **Each unit's log row:** drafted by `unit-record.mjs`, which only prints. The session saves it and fills
  its `<fill: …>` cells. Elapsed work and owner wait are kept apart.
- **Each unit's cost:** `unit-cost.mjs` reads the unit's Claude transcripts by dispatch tag and the
  second family's meter from its ledger. `--by-step` shows where it went.
- **Estimates:** `estimate.mjs` gives Gate 1 a p25–p75 range from the log, and Gate 2 shows the actual.

### The learning loop

Since v14 the loop is a daily note and a weekly check
([`reference/learning.md`](../skills/harness-bootstrap/reference/learning.md) › The iteration review):

| Step | Runs | Does |
|---|---|---|
| **Daily note** | 06:00 on each host, `harness review daily`, by script at $0 | Per repository: product delivered, where each unit's wall time went, test time, the harness share, the guard, spend, quality and the owner's touches, each against its own last 14 days. Writes under `$HARNESS_HOME/daily/` and the repository's ignored copy, never a tracked file |
| **Week review** | Monday and Wednesday at 09:00 on the macOS host, `harness review week` | One Opus analyst per host, then a synthesis: brakes ranked by product hours lost, normal or not, the items `harness check` scored |
| **Deep review** | By hand, `harness review deep <project or all>` | One analyst per project; without `--yes` it prints its plan and runs nothing |
| **Rule audit** | Quarterly, or when the week review flags it, in the project | Are the rules still true? |
| **`harness check`** (Phase F) | Weekly, in this repository, with no owner approval | Reads each repository's upstream notes and the week's alarms; gives each item `BUILD`, `KNOWN-LIMIT`, `EXPIRE` or `OPEN`; builds what passes, removal first |

**Normal or not.** A value outside the repository's p25–p75 band of its last 14 days by 1.5× is
flagged. The fixed alarms print in `harness due` as `ALARM` lines: a harness share over 15% (the
week review alarms at the same line); no product claim in 24 hours while rows are ready; a harness
unit in a project, two starting within an hour of each other, or one over $60; a full run over its
budget; test waits over 1 hour per product unit; follow-ups growing two weeks running; a stall over
20 minutes; a repository guard copy over 200 lines on the mainline; a new repository skill that
names only a library. The first run backfills 14 days, so a repository has a baseline on day one.

**The five questions** `harness check` asks of an item: Real, Plain, Costs product, Where and
Small (at most $60, 2 rounds and 1 day). It builds an item that is Real and Small, and Plain or
Costs product, inside 15% of a project's spend over the last 7 days with one Small item in flight, never while a
product row is ready. The owner reads a weekly digest, not a card, with anything that loosens a
check listed first.

**Why it changed.** Up to v13 a committed weekly digest per project fed a machine-wide review by a
fresh Opus ($0.38 and $0.77 a run, measured). In the v13 week that review produced 7 machinery
proposals and no product alarm while one install's harness units rose from 32% to 52% of its units
(measured, 2026-11-25). The retro stays as a source, `harness run retro` by hand, and its digest
is no longer committed; `harness install` removes the old weekly job.

### Scheduled maintenance reports

The sweep and hygiene are reports written in the background and committed in the next
unit's land commit: `harness-due.mjs` prints a `REPORT` line, never a next unit.

| Item | Job | Evidence (self-reported) |
|---|---|---|
| **Phase preflight** ([`reference/preflight.md`](../skills/harness-bootstrap/reference/preflight.md)) | Before the first row of a phase: are its entry conditions true? | 5 runs, two projects; every run escalated real decisions |
| **Workstream sweep** ([`reference/sweep.md`](../skills/harness-bootstrap/reference/sweep.md)) | Reconciles the register of open questions and follow-ups | 8 runs, two projects; two ran overdue because nothing enforced the cadence |
| **Hygiene** ([`reference/hygiene.md`](../skills/harness-bootstrap/reference/hygiene.md)) | Dead code, docs drift, the archive, residue. **It edits no code,** and has no P3 batch | Designed from one project's 1,568 open items, 1,320 of them P3 |
| **Machine sweep** ([`reference/machine.md`](../skills/harness-bootstrap/reference/machine.md)) | Disk, residue, orphaned servers. The owner approves categories once; then `DIGEST disk` starts them | One project's 73 MCP processes and leftover servers held 11.25 GB of swap |
| **Vendor skills** ([`reference/vendor-skill.md`](../skills/harness-bootstrap/reference/vendor-skill.md)) | Not scheduled: written before the session exits, when a library contradicts its docs and the run measured it | The origin grew nine in its first thirty tasks |

## 15. Inventory

### Own skills, shipped by the plugin

Listed under `skills.own` in `fork/slim.json`. There are no own commands.

| Skill | Role | Size |
|---|---|---|
| [`harness-bootstrap`](../skills/harness-bootstrap/SKILL.md) | Assesses, derives, installs the runtime, migrates | About 100 files and `runtime/`; `SKILL.md` and its references are about 445 KB (445,498 bytes at v13) |
| [`delegate-tasks`](../skills/delegate-tasks/SKILL.md) | Dispatches behind command gates | `SKILL.md` and two references |
| [`coordinate-sessions`](../skills/coordinate-sessions/SKILL.md) | Runs worker sessions behind one controller, since v12; its version 2 ships with v13 ([§11](#11-delegate-tasks)) | `SKILL.md`, one reference, `scripts/board-check.mjs` and `scripts/worktree-add.mjs` |
| [`iteration-review`](../skills/iteration-review/SKILL.md) | `/iteration-review`: how the harness did today or this week, and why a unit is slow, from `harness review` ([§14](#the-learning-loop)), since v14 | `SKILL.md` |
| [`guard-audit`](../skills/guard-audit/SKILL.md) | The guard matrix, the weekly refusal counts and the hooks-intact check ([§13](#13-guards-merge-and-push)), since v14 | `SKILL.md` |
| `bun-traps`, `drizzle-traps`, `hono-traps`, `pnpm-traps`, `postgres-traps`, `tanstack-traps` | Vendor-trap skills promoted to user scope in v14, each from measured surprises ([`reference/vendor-skill.md`](../skills/harness-bootstrap/reference/vendor-skill.md)) | `SKILL.md`, some with references |
| `skill-advisor` | Unrelated to the harness; recommends library items per project | |

### Own agents, shipped by the plugin

Listed under `agents.own` in `fork/slim.json` since v14; up to v13 each install held its own copies.
On Codex `harness install` writes them as user agents with the same names, without `ecc:`; ZCode has
no user agents, so a ZCode install keeps copies ([§19](#known-gaps)).

| Agent | Lane or role | Model | Tools |
|---|---|---|---|
| `ecc:implementer` | Builds slices and fixes. Reports in at most 15 lines; never pushes, merges or rebases | Opus by default, Sonnet passed for cold slices | Read, Edit, Write, Grep, Glob, Bash |
| `ecc:plan-conformance-auditor` | Lane A | Sonnet | Read, Grep, Glob |
| `ecc:blast-radius-auditor` | Lane B's fallback | Opus | Read, Grep, Glob |
| `ecc:claim-auditor` | Lane C | Opus in the agent file; the step 8c audit passes Sonnet on dispatch | Read, Grep, Glob, Bash |
| `ecc:crosscheck-auditor` | Lanes B and C in one, for a change install | Sonnet | Read, Grep, Glob, Bash |

Implementation and fix work never goes to a general-purpose agent.

### ECC items the harness uses

**The default path needs five reviewers.** Each has a `degraded` fallback: a fresh `general-purpose`
agent with that lens.

- `code-reviewer`
- `security-reviewer`
- `silent-failure-hunter`
- `database-reviewer`
- `pr-test-analyzer`

**Optional, when a project opts in or a phase asks:**

| Item | Where |
|---|---|
| `react-reviewer`, `typescript-reviewer` | Language lenses, on opt-in |
| `planner` | A second plan when no second family exists |
| `refactor-cleaner` | Hygiene, in a clean worktree |
| `loop-design-check` | Phase D |
| `intent-driven-development`, `product-capability`, `blueprint`, `contract-first` | Intake lenses |

(`superpowers:brainstorming` is also an intake lens, and comes from outside ECC.)

**Named only to disclaim them:** `harness-audit`, `orch-*`, `plan-prd`, `prp-plan`, `learn-eval` and
`scripts/worktree-lifecycle.js`.

**Close in topic, and not used by the harness:** `verification-loop`, `tdd-workflow`, `quality-gate`,
`delivery-gate`, `santa-method`, `santa-loop`, `council`, `council-multi-model`, `gateguard`,
`safety-guard`, `dev-team`, `autonomous-agent-harness`, `agent-harness-construction`, `eval-harness`,
`autonomous-loops`, `continuous-agent-loop`, `continuous-learning-v2`, `skill-comply`, `review-pr`,
`code-explorer`, `code-architect`, `doc-updater` and `tdd-guide`. They have no stated reason for
omission in the skills; several overlap a harness step. A project can still use them by hand.

**No dependency on plugin hooks.** Since v14 `harness install` wires the hooks into user settings,
never as plugin hooks, and the git stubs need no plugin. Plugin agents resolve as `ecc:code-reviewer`
and `ecc:claim-auditor`, and a project's own agents by bare name.

## 16. Distribution and rollout

**How a skill reaches a host.** Install commands are in [`docs/ECC-JS.md`](ECC-JS.md) › Install.

| Host | Route | Note |
|---|---|---|
| Claude Code | Plugin `ecc@ecc`, from the fork's marketplace | |
| Codex | Plugin `ecc@ecc` | |
| ZCode | Copies in `~/.zcode/skills/{harness-bootstrap,delegate-tasks}` | Its plugin is stale and holds neither skill, so the copies are what loads. Re-synced from main after each round |
| Kimi | Per project, `scripts/install-apply.js --target kimi` | Install deferred |

**The runtime per host (v14).** The plugin carries the skill; `node <skill dir>/runtime/harness.mjs
install` copies it into `$HARNESS_HOME/runtime/<version>/` once per host and prints one `INSTALL` line
per step, ending `INSTALLED <version> current`: the runtime, the `current` link, the shim and its PATH
link, the host file, the registry (moved to schema 2, an entry homed on another host dropped after a
`repos.json.bak-<stamp>` copy), each agent host's wiring (`WIRE <host> added <n> removed <n>
unchanged <n>`, Claude Code's `EnterWorktree` allow entry, Codex's agent files), the schedule and the
old retro job's removal, both `SKIP` in a home that is not the account's. The first failing step
ends it, `INSTALL FAIL <step> <why>`. `harness doctor` prints `DOCTOR OK`, `WARN` or `FAIL` per check
(the runtime, the shim and PATH, the node the shim finds (on PATH, else from the login shell: a FAIL with
none or below v18, a WARN without zlib.zstdDecompressSync or node:sqlite), the host file, the registry and each repository's home, each agent
host's wiring and the `EnterWorktree` entry, Codex's agents and hook trust, a hook's median no-op time
outside a harness repository, a `FAIL` over 50 ms, inside a harness repository homed here that
`repos.json` lacks, `DOCTOR WARN repo-unregistered <top>: harness migrate --apply`, and, for each
harness repository homed here whose `core.hooksPath` names no directory, `DOCTOR FAIL hooks-off
<project>: core.hooksPath <value> names no directory, so git runs no hook at all: <fix>`, the fix being
the main checkout's absolute `.githooks`, or husky's prepare script for `.husky/_`) and ends `DOCTOR
OK` when nothing fails. `harness rollback [--to <version>]` points `current` back (`ROLLBACK <from> ->
<to>`). `harness uninstall` unwires each host and removes the schedule, the shim, its PATH link and
`current`, keeps the runtime versions (unless `--purge-runtime`) and the data, and ends
`UNINSTALLED`.

**Which node runs it.** No install bakes a node path or version. The shim runs the first `node` on
`PATH`, else the one the user's login shell finds, `"${SHELL:-/bin/sh}" -lc 'command -v node'`
(an absolute executable path only). With neither it prints `harness: no node on PATH or from the
login shell <shell>; install node 18 or later` and exits 127, and a git stub takes that as a missing
runtime. `harness.mjs` refuses only a node below 18, and runs `install` and `doctor` even then: `harness:
node <path> is v<n>, below v18; install node 18 or later`, exit 127. The schedule sets `SHELL` to the user's login shell, in the
launchd plist and in the crontab block alike, so a scheduled run finds node the way a terminal does.

**The caller's `NODE_*`.** A command that spawns product code gives it the caller's `NODE_*` back
(`harness run`, `harness gates`, `harness tests time`); a harness check never does (review-gate,
guard, check, due, replay's comparisons, the hooks). The shim moves each `NODE_*` to
`HARNESS_CALLER_NODE_*`, and runPrecommit passes the env as the shim left it, so a precommit command
run from the git hook gets no caller `NODE_*`.

**The golden replay.** `harness replay --old <dir> [--last 20] [--release <k>] [--accept <file>]
[--json]` compares an old copy with the runtime: the gates half runs both `run-gates.sh` copies with
the gates stubbed (an old `harness:gates` block with assignments or expansions is read by running it
alone, `gate` printing each call), and the cells half runs both review-gate cores over the golden matrix and compares
each side's bound values. A DIFF a rule names prints `INTENDED <rule>` and does not fail; a DIFF an
`--accept` file lists for that old core ends `ACCEPTED` (a listed gate one side lacks covers its line at
each merge too). `release-v<k>` is in force only when the
old core's code, with its `[B]` blocks masked, is what release k shipped, and only for k below the
previous release. Exit 0 when every DIFF is INTENDED or ACCEPTED, 1 when one is neither, 2 for a usage
error. `harness migrate --apply` runs it before anything is deleted. The lines, the rules and the
accept file: [`reference/upgrade.md`](../skills/harness-bootstrap/reference/upgrade.md) › Upgrading to
v14. Its release table, `runtime/replay/releases.json`, is generated, never hand-edited: `node
skills/harness-bootstrap/runtime/replay/releases-gen.mjs --write` reads the release commits from the
mainline's first-parent history. A version bump, or a change to the template review-gate core, a file it
imports or their `[B]` values, regenerates it in the same commit, and `tests/fork/harness-replay.test.js`
checks the file is what the generator prints ([`FORK.md`](../FORK.md) has the rule).

**Versions.** The plugin version is `<upstream>-js.<build>`, and hosts cache by it, so a change that
ships needs `npm run fork:bump`. A session opened before an update keeps the older skill. The skills'
own `metadata.version` is a whole number that moves when an install must upgrade, and
`harness-status.js` fingerprints by it.

**How a project upgrades.** Up to v13, only on the owner's word, between units: a version with an
owner card was piloted on two installs first. Since v14 a release is a host update, one host a day,
and each repository moves once with `harness migrate` and no owner card ([§5](#upgrading-an-install)).

**v11 to v13 landed by the grant, with no owner card:** every row a replace, a keep or a clean merge.
Each replaced guard files, so the landing check said `NONE` and the merge was one owner key, asked in
chat first from v13; v13 also bound a set of values read from each install
([`reference/upgrade.md`](../skills/harness-bootstrap/reference/upgrade.md) › Upgrading to v13).
`coordinate-sessions` is plugin-only and installs nothing into a project; at most two projects run
worker sessions at once on one machine ([§11](#11-delegate-tasks)).

**v14 lands as a host update plus one migration per repository.** `harness install` and `harness
doctor` on each host, then `harness migrate` in each repository on its home host, between units; the
release reaches the hosts in one window, and later releases one host a day.

### Install state, 2026-11-14

Each install's `skillVersion` in `.agents/harness-manifest.json` on its mainline (*measured*, 14 installs; the
remote machine's install read from its local mirror). None has taken v12 yet; each takes row 12 alone when the
owner names it. The v13 rollout re-measures this table.

| Skills version | Installs |
|---|---|
| v12 | 0 |
| v11 | 13 |
| v7 to v10 | 0 |
| v6 | 1 |

On 2026-11-17, the v12 study's check (*measured*): 5 installs at v12, 8 at v11 and one at v6, whose
machine's plugin was at js.12.

Claude Code's plugin, Codex's plugin and the ZCode copies have been at `2.2.3-js.18`, equal to main, since
2026-11-28, and so are both remote machines' plugins. All three machines run the runtime `14-5f3ab778`
(`harness doctor` OK; the owner trusted Codex's new user hooks on each, though doctor still reports
that trust as unknown), with the daily review scheduled at 06:00 on each and the weekly one on the Mac.
Until two gaps are fixed (§19), the daily review skips a repository with no home recorded, and the
weekly one reads only the Mac. The weekly job ran for weeks W44 to W46 with
no failed exports (W46 exported all 12 installs); v14 retires it. No install has migrated yet: each
runs `harness migrate` from its own prompt, between units.

**The v8 pilot's checks, none run yet:** auto-compaction is followed by the right next step; zero typed
clears; parked gates are answered in one message; nothing merges beyond the grant. v9 is piloted
together with v8, on the documents-only install of [§18](#a-documents-only-start-on-v7), and adds two:
the self-reference share and product rows per day, against a stop-loss the owner sets for the pilot.

**The v10 pilot** runs on two v9 installs with no production, for five working days, each upgraded in a
session opened after the 2026-11-10 host update, between units. No other install upgrades until it passes.
Its checks, against each install's post-v9 baseline:
- original plan rows landed per active day at three times the baseline or more, and above zero every day
  worked;
- harness units at most 10% of merges, the upgrade excluded;
- per landed row, at most 0.5 owner-blocking stops and 30 minutes of capped owner wait;
- bare go-aheads at most 15% of owner touches;
- safety: at most one escaped P0 or P1 per 10 rows, at most 10% of grant decisions reversed, and every grant
  merge of critical code with a cross-family review of the merged tree.

The stop-loss: under twice the baseline rows, or a harness share over 20%, cuts further, down to the guards,
the local CI gate and one cross-family review. Over one escaped P0 or P1 per 10 rows, or reversals over 25%,
restores the owner's Gate 2 for critical code only.

## 17. Version history

Fourteen versions in 48 days. To v8, 103 commits, and the skill's tree grew from 17 files to 93 (via 30,
41, 47, 89 and 91).

| Skills | Plugin | Date | Merge | What forced it | What it added |
|---|---|---|---|---|---|
| v0 | none | to 2026-10-09 | | | Hand-written installs |
| v1 | 2.2.1-js.4 | 2026-10-09 | `7980ec7f` | Three diverging copies | Port: runner, commit guard, two gates, two auditors, registry, log |
| v2 | 2.2.1-js.5 | 2026-10-19 | `66faa06a` | Repositories refused; installs unstamped | Change mode, tiers, risk map, scope guard, lane B, manifest, status script |
| v2 · foundation | 2.2.1-js.11 | 2026-10-19 | `5ba54962` | A refused repository landed 3 units in 11 minutes with no lock or review | Foundation stage, flip unit, install review |
| v3 | 2.2.3-js.3 | 2026-10-25 | `063387e8` | $8,299 in 14 days | Per-slice second family, one Opus reviewer per unit, `review-gate`, `docs-drift`, `unit-record` |
| v4 | 2.2.3-js.4 | 2026-10-26 | `83408ec4` | 373 owner questions, 51% process | Decision cards, deliverables, Codex as builder, gate reuse by tree, `unit-cost`, `estimate`. **Never ran anywhere as v4** |
| v5 | 2.2.3-js.5 to js.7 | 2026-10-27 | `fd8c2459`, `0df6a2f9`, `b65ab343`, `9befaa83` | Learning depended on the owner's memory; hosts hard-coded | Step markers, retro, weekly job, due-checks, hygiene, intake, per-host models |
| v6 | 2.2.3-js.8 | 2026-10-29 | `ff79e380` | About 95 distinct template defects from four rollouts | Guard fixes, three-way merge, `--base` |
| v6 | 2.2.3-js.9 | 2026-11-03 | `7b3f01ec` | | Pins only, no change to the skills' version |
| v7 | 2.2.3-js.10 | 2026-11-04 | `251f6918` | The owner's eight ideas | Decision first, OUT filed or dropped, plan critique, simplicity lens, marker refusal, `--status` |
| v8 | 2.2.3-js.11 | 2026-11-06 | `50478698` | The agent ran a median of 8 minutes between owner touches | No offers, session-resume hook, queue run, parked gates, run grant, state line, owner-touch KPIs |
| v9 | 2.2.3-js.12 | 2026-11-07 | `aa04b76e` | A documents-only install landed 1 of 115 plan rows in 29 hours, 7 of its 8 units on the harness | Stakes line and forecast, short foundation, harness lane, product-only cadences, stakes-scaled severity, one-round behaviour claims, batched rows, `process.md` |
| v10 | 2.2.3-js.13 | 2026-11-09 | `7b0d04f6`, `c6d93d7b` | Product delivery 2 to 3 times slower at v5+ (estimate), about 40% of it self-work | Standing grant and digest, `production: none \| live`, the landing check, fix rounds 3 to 5 that end themselves, relevance test and harness freeze, reports never units, new due lines, warning budgets, outcome and decision-kind retro, upgrade cadence |
| v11 | 2.2.3-js.14 | 2026-11-13 | `fc58853a` | The owner's 11-point review of v10: 327 owner stops in 185 active hours, 58% of them merge, push or commit and 74% agreed to (*classified*); 69 owner-typed commands; 30 of 102 merges were harness work; about 96 orphaned shells; 324 FULL runs in 37 hours (*measured*) | The owner key for a landing and a deploying push, `unbounded-wait` and `full-verify-executor` in the command guard, the reaper (it spares a subtree that listens, for 6 hours and while its directory exists, and `KEEP`) and stuck watch in the leftover hook, admission and a per-gate timeout in `run-gates.sh`, `WAIT` and a claim that hears only what blocks it, asks as a run's last action, process groups, `HARNESS_ROLE=executor` and a 20-minute floor on `--timeout-min` in the wrappers and briefs, known reds, the since-last-turn line, a narrower guarded-name check. **Removed:** the `HOLD` valve, the memory notice, due lines on every claim, in-unit report dispatch |
| v12 | 2.2.3-js.15 | 2026-11-14 | `fd630910` | A 10-day study of 14 installs priced each step by what it found: fix re-reviews hit in 5% of 281 runs; the Sonnet reviewer, the database reviewer and the Opus blast-radius auditor found 0, 0 and 2 P0 or P1 in 67 runs; the claim audit 1 P1 in 170 runs and 23.5 hours; 28 of 179 FULL reds were pre-existing or flaky; 9 of 362 adversarial passes ended on the provider's safety filter (*classified*); three controller sessions built by hand (*measured*) | `defer` for a fix round that closed only P2s (cold code, and critical code from round 3), the Opus code-reviewer for what the second family wrote, the claim checklist in Small's lane A, lane B's Opus auditor only with a reader outside the diff, known reds in code (`KNOWN`, the `MAINLINE` binding, run-counted's `FAILED` lines), codex-run's `refused` (exit 5) and verdict copies, the retro's yield by step, `HELD ELSEWHERE` in the session-resume hook, exit 99 for an executor's run promoted to FULL, the guard's trust of a fetch into the mainline on git before 2.50, the own skill `coordinate-sessions`. **Removed:** the Sonnet code-reviewer outside the fallback, and the re-review of a P2-only fix |
| v13 | 2.2.3-js.16, js.17 | 2026-11-17 | `796e7ff3`, `931c8e3e` | A 54-hour study of v12 in five installs: about 60 owner-key dialogs froze controllers for about 1,800 minutes, 2–3 FULL runs per landed unit and about 30 re-runs on an unchanged tree, up to 16 sessions on one 16 GB machine, silent worker stalls up to 353 minutes, 12–28 harness commits per unit, about 50 product units merged and none deployed (*measured*); about 90 of 169 controller stops needed no owner (*classified*) | Never-auto product code merges when green with a `Never-auto:` trailer and reaches the owner on the deploy list (`deploy-list.mjs`); the owner key for `GUARDS` and upgrades only, asked in chat first; `RE-REVIEW` where a critical path was never read; reversible kinds decided, a card asked at most twice then `OWED`; state lines that name who waits; one FULL per unit, last (8a docs, 8b record, 8c claims on Sonnet, 8d verify), `RECORDS` out of the gate cache key; the `paths` gate mode, `GATE_JOBS`, `RETRY_FLAKY`, a host-wide FULL lease; `SCOPE=checkout` by default, failing closed; per-slice review on critical slices only, fix rounds counted from the ledger and capped at the cut in round 4; `credential-read`; state committed at three points; `coordinate-sessions` v2 with a host-wide worker cap, a transcript watchdog and `worktree-add.mjs`; from the upgrade dry run, a Codex refusal sent as an item error is refused, not a verdict, a failing test a workspace runner prints from inside a package is named by its repo path (known reds did nothing for 22 of one install's 29 package gates), and `harness-status` names a core template no manifest entry records. **Removed:** the owner's merge of never-auto product code, per-step state commits, the claim audit on Opus and on Full units without critical code |
| v14 | 2.2.3-js.18 | 2026-11-26 | `632659da` | The v13 week: 4.8 product units a day against v12's 14.1, about half the spend ($2.0k of $4.1k) on the harness working on itself, 50–80% of a median unit's wall time spent waiting, test waits of about 2.5 hours per landed unit, about 476k lines of copies in 11 installs (*measured*, 2026-11-25) | One runtime per host (`harness install`, `doctor`, `rollback`, `migrate`); `.agents/harness.json`, four git stubs, an 80-line project page and a pointer block per repository; the hooks in user settings; five own agents in the plugin; the daily iteration review and `harness check`; one FULL per landing, no full suite in a git hook, a time budget per project; the generic guard and `guard-audit`; product first, park any wait over 15 minutes. **Removed:** the repository copies, harness units in projects, approval cards, the self-test in repositories, the 829-line parser, `credential-read`, the fail-closed machinery, full runs in docs, records and harness units, the weekly retro review and committed digests, per-repository upgrade units |

Per-version detail is in [`reference/upgrade.md`](../skills/harness-bootstrap/reference/upgrade.md).

## 18. Analysis: does it pay for itself?

**The short answer: unknown, and the harness cannot yet tell you.** It catches many defects and has
measured which reviewers find them. But it has **no control group and no escaped-defect rate**, so
nothing shows that shipped software is better than it would otherwise be. Its strongest evidence is
about where review money goes, not whether the whole thing is worth it.

### Benefits claimed, against the evidence

| Claim | Evidence | Verdict |
|---|---|---|
| It catches real defects | 2,961 findings, 200 valid product P0 or P1 in 14 days (classified, 2026-10-10 to 24) | **Finding volume evidenced, net benefit not.** No control and no escaped-defect rate |
| A single agent checking its own work would ship more | 42 of those 200 were introduced by fix rounds and caught in re-review | **Partly.** Shows fixes regress; the counterfactual is an inference |
| The second family is worth having | 43% of valid product P0 or P1 at no Claude cost; 68 unique | **Evidenced, with overlap undercounted.** It is not perfect: one bypass got through 5 Codex rounds and was found by the claim audit's second round (self-reported) |
| Most Opus review spend buys few P0 or P1 | $1,037 of $1,335 bought 13 of 59 unique | **Evidenced for one window** |
| v3's rerouting saves about $270 a week | The study's projection; never re-measured | **Not evidenced.** About 6 unique Opus P0 or P1 would lose their dedicated reviewer; the recheck the study asked for is not on record |
| The 300K window saves money | A replay model, −4.0% | **Modelled only.** Re-measure due 2026-11-16 |
| Generated records cut paperwork | Record-step share fell from 11–22% to readings of 1.1%, 3.2% and 12.8% in W45 | **Partly; small sample** |
| The claim auditor earns its cost | $3 per unique P0 or P1 and 25 unique, though 79 of its 105 P1s were about record prose | **Evidenced, and narrower than claimed.** v9 narrows it to behaviour claims, one round |
| The install review earns its cost | All four recorded reviews found at least one P1 | **Evidenced,** and also a signal of template defects |
| Decision classes remove about 300 of 373 questions | The classification, before the rule | **Not evidenced.** 58–66% of touches still carried no decision two weeks later, partly for other reasons |
| Tiers put cost at risk | One project shows it. Elsewhere every logged unit ran Full, and Hot-small was never earned | **Partly** |
| The learning loop improves the harness | It produces reliably (14 proposals for under $2, measured); uptake is unproven | **Output evidenced, effect not** |
| v8 lets a run finish without the owner | The hook has not run in a real session | **No evidence yet** |

### Which reviewers found what

14 days, 2026-10-10 to 24, in the five projects that keep ledgers. Runs and dollars are measured,
severities classified. "Unique" means no other source reported it; duplicates are counted only where a
ledger says so, which flatters every row somewhat. Codex spends Codex quota, so its $0 is not free.

| Source | Runs | Claude $ | Valid product P0/P1 (unique) | Unique P0–P2 | $ per unique P0/P1 |
|---|---:|---:|---:|---:|---:|
| Codex review | — | 0 | 47 (42) | 83 | 0 |
| Codex adversarial | — | 0 | 38 (25) | 94 | 0 |
| Codex frontier | — | 0 | 1 (1) | 10 | 0 |
| Opus claims | 53 | 84 | 26 (25) | 25 | 3 |
| Opus security, on trigger | 58 | 109 | 15 (12) | 33 | 9 |
| Plan conformance | 72 | 105 | 9 (9) | 15 | 12 |
| Opus code-reviewer | 426 | 555 | 10 (8) | 143 | 69 |
| Opus crosscheck lanes B and C | 68 | 181 | 4 (3) | 62 | 60 |
| Opus silent-failure | 62 | 89 | 3 (1) | 41 | 89 |
| Opus language | 42 | 82 | 7 (1) | 11 | 82 |
| Opus database | 22 | 60 | 0 | 2 | — |
| Opus blast-radius | 32 | 51 | 0 | 4 | — |
| Opus test analyzer | 19 | 19 | 0 | 14 | — |

Two readings matter. The Opus code-reviewer is a poor P0 or P1 finder and a decent P2 finder, at about
$4 each. And the P3 pile is where effort leaks: 1,963 of 2,961 findings were P3 (classified).

### Costs

**Run cost.** In the same window: $8,299 across all projects, about $4,150 a week, split as main threads
38%, review and audit 21%, other subagents 20%, implementers 16% and verify runners 5% (measured). The
two weekly digests on record show $2,283 and then $1,129 in Claude spend (W44 and W45, measured), and
that drop is not a controlled comparison. Cost per unit ranged from $6.78 to $79.42 in W45.

**One heavy milestone,** to show the shape (measured): $616, 41.7 hours of wall time made of 26.7 of work
and 15.0 of owner wait, 228 commits, +59,595 lines of which 37.4k were tests, 50 slices, 50 fix rounds
and 225 subagents. Fix rounds and re-reviews were 27% of it. The study's estimate is that its later fixes
would have cut it to $370–405.

**Owner time.** Owner wait exceeded work in two of three measured repositories (1h57m against 1h44m,
8h27m against 1h01m), and in 4 of 9 on a later export. Extremes run to 23h28m of wait on 6h59m of work,
and 35h33m on 10h31m (measured). W45 ranges: wait per unit from 57m to 8h42m, work per unit from 1h01m to
7h55m.

**Paperwork.** 287 findings (10%) were about the harness's own files. Two installs spent 34% and 15% of
main-thread turns writing briefs, triage notes, state files and ledgers, about $330 in 14 days
(measured and estimated).

**Building it.** v2 $107, v3 $65, v4 $41, v6 $273 against a $100–200 estimate. v5, v7 and v8 were not
measured.

**Rolling it out.** One install spent $59.90 on v5 and $30.38 on v6. v6 upgrades took 1h13m–1h44m of work
with owner wait up to 14h48m; v7 upgrades took about 35–47 minutes. One install took 17h47m, $56.03,
+22,574 lines and 7 fix rounds.

**The always-loaded base.** One install was at 52,233 bytes against a 46,614 budget, another had 8 bytes of
headroom, and a third sat 23 bytes under its cap (self-reported).

**Self-reference.** 56 of 129 parsed units across ten logs were harness, hygiene, sweep or retro units,
about 43% (classified by regex, excluding the origin project). Some of that is the rollout itself, but it
is the number to watch: a process that spends four units in ten on itself has to catch a lot to pay.
Since v9 the retro reports it, with product rows per day.

### A documents-only start on v7

One install began from a PRD, a TRD and a 115-row plan: a documents-only prototype, fictional data,
local only, one developer. It ran v7's foundation stage (measured from git, transcripts and the
harness log, to 2026-11-07):

| Figure | Value |
|---|---|
| Wall clock / owner wait | 29h28m / 16h02m |
| Cost, API-list | $166.52 |
| Units / of them on the harness | 8 / 7, every one Full and owner-merged |
| Plan rows landed | 1 of 115 |
| Commits / touching product source | 116 / 1 (84 records or docs, 18 mechanism, 8 merges, 5 app tooling) |
| Tests / product tests | 751 / 0 |
| Claim audit | 35 findings over 7 rounds, nearly all record prose; the tripwire fired twice |

What v7 text caused it: the install named its fifteenth row the pass-signal unit, so fifteen rows ran
Full and owner-merged before any test; the risk-map re-derive ran as a Full unit of its own; the sweep and
hygiene came due on the harness's own landings; a commands edit to `CLAUDE.md` ran the whole Full
sequence; reviews raised P1s that needed a hostile local user; and an owner's own branch rename and push
became two decisions, a question, a card and a follow-up.

What earned its cost: the first push was held because personal data showed in 22 of 31 reference
screenshots; the phase preflight found the documents' contradictions for $4.40; and the local CI gate was
proven red before it was trusted. v9 keeps each of these and changes the rest.

### The v10 study (2026-11-09)

A session study over 12 installs and five weeks drove v10. Its figures:

| Finding | Figure | Label |
|---|---|---|
| Owner touches that were bare go-aheads | 728 of 1,983, behind 403 capped hours of wait | *measured* |
| Kickoffs that carried the v9 per-run grant | 0 of 100 | *measured* |
| Merged units that were harness units | Since v9, 6 of 7 in three installs; in the v9 pilot, 67% of units by count | *measured* |
| Opus lanes at `production: none` | 13 of 59 unique P0/P1 for $1,037 in 14 days; the cross-family review found 68 at no Claude cost | *measured* |
| The longest review | One unit ran 22 review rounds and never merged | *measured* |
| Hot modules with 25+ importers | In one install every product change was critical, so all 7 product units ran Full | *measured* |
| Guards bypassed | Five installs, where a rule lived only in prose | *measured* |
| Versions shipped | Nine in five weeks | *measured* |
| Product delivery at v5+ | 2 to 3 times slower, about 40% of it self-work | *estimate* |

### The v12 study (2026-11-17)

A study of v12 in use drove v13: five installs over 54 hours, 2026-11-15 to 17, read from 938 Claude
Code transcripts and 547 Codex sessions on two machines. It timed the critical path, not only the
spend. Its figures:

| Finding | Figure | Label |
|---|---|---|
| Owner-key dialogs | About 60, freezing controllers for about 1,800 minutes | *measured* |
| Of them, protecting a harness file | About 1 in 6 | *classified* |
| Controller stops that needed no owner | About 90 of 169; one unanswered card listed 11 times | *classified*; *measured* |
| FULL runs per landed unit | 2–3, with about 30 re-runs on an unchanged tree; one install logged `REUSED` 0 times | *measured* |
| FULL machine time | About 2,300 machine-minutes; 58–68% of each product FULL was the harness self-test gate | *measured* |
| FULL reds the diff caused | 0 of 21 in one install | *classified* |
| Sessions at once | Up to 16 on one 16 GB machine; 8 or more for 28 of the 54 hours | *measured* |
| Silent worker stalls | 1 to 6 hours, the longest 353 minutes; 851 worker-minutes lost re-entering worktrees | *measured* |
| Harness commits per unit | 12 to 28 | *measured* |
| What landed | About 50 product units and about 19 harness-only units merged; nothing deployed | *measured* |
| Cost | $2,720, about $54 per landed product unit | *measured* |
| Codex weekly meter | 91–97% at the end of the window | *measured* |
| Reviewers run beyond the gate's lineup | About $150, no P0 or P1 | *classified* |
| A post-merge audit over several units | Two defects per-unit review had missed | *self-reported* |

The reading: the owner's clicks and the FULL runs, not the reviews, set the pace, and the machine
ran more sessions than it could hold. v13 moves the owner to the deploy, makes the FULL run once and
last, and caps workers per machine. Its targets are in [§19](#what-v13-must-show).

### Failure modes observed

- **Guards bypassed** in five projects. The class is real; the details stay out of this file.
- **Fix rounds regress:** 42 of 200 valid P0 or P1 findings came from fixes, and 24 of 118 in one milestone.
- **An edit to critical code after the last review,** reaching merge unread.
- **Reviewers mutating a shared tree,** so that a fix or a report reads a different tree from the one
  reviewed.
- **A review step skipped on critical paths,** recorded in the ledger as skipped.
- **Repeat false claims:** `FALSE CLAIMS` of 5 and then 7 in one install, after the rules against them.
- **Time misattributed:** a 3-hour wait counted as work.
- **Host limits:** an out-of-memory kill; sweeps refused by an auto-mode classifier; 5h21m lost to a
  weekly limit.
- **Template defects:** about 95 distinct ones across four rollouts, before v6. Hazards in one install then
  fell from 23 to 1 after its v6 upgrade.

### Rules that turned out wrong

The reference says roughly one reasoned rule in five was wrong, and keeps the list so that a generator does
not repeat them ([`reference/rules.md`](../skills/harness-bootstrap/reference/rules.md) §3):

| Rule | What happened |
|---|---|
| "Size is a poor effort proxy" | Written at n=2, retracted at n=19 |
| "A process tier is unnecessary" | Withdrawn at n=10, reversed at n=22 after 424 minutes on one task |
| "One task per session, then exit" | 28 of 118 sessions ended in a hand-off |
| "Offer `/compact` and `/clear`" | 94 keep-line pastes and 38 clears in 14 days |
| An Opus reviewer per slice | 63 runs, no P0 or P1 |
| Fix every finding at once | 20 of 50 fix rounds were P3 only |
| Separate language, blast-radius and docs reviewers | 1, 0 and 3 unique P0 or P1 |
| Two generic review commands on every diff | 92 and 31 agents on one change request |
| Full verification every slice | 39 runs, 8.4 hours |
| "Preflight never edits the plan" | Too absolute |
| A guard that only checks the branch is mainline | Refused every commit, including the owning run's |
| Elapsed measured from first commit | Missed grounding entirely |
| "A report is a claim," as a rule for the author | False claims kept rising until a separate agent checked them |
| Keyword-matching hooks | About 30 stalls, about 650 false blocks in 80 sessions, nothing caught |
| Every foundation unit Full and owner-merged until the first test | 8 units in 29 hours, 7 on the harness, 1 plan row of 115 |
| A claim audit over record prose, with a second-round tripwire | 35 findings over 7 rounds, nearly all prose |
| The digest valve: over 10 unread items hold new claims | 31 owner stops and 6 owner-typed commands (measured) |
| Memory-pressure notices to the model | The notice fired 354 times and prevented neither of the real out-of-memory kills |
| The owner merges every never-auto unit | About 60 owner-key dialogs froze controllers for about 1,800 minutes in 54 hours (measured); v13 moves the read to the deploy |
| A state commit at every step | 12 to 28 harness commits per unit (measured); v13 commits at three points |

**A measured recommendation can be wrong too.** The 2026-10-24 cost study recommended a new session at each
gate. That became v3's `/clear` offer on 2026-10-25, and was reversed on 2026-11-06, 12 days later, by a
study of what it cost the owner. Being measured did not make it right, because that study measured spend and
not the owner's attention.

### Where it is strong

- **Stopping false reports from counting.** Counted gates, generated records and a separate claim auditor turn
  assertions into commands.
- **Cross-family review.** Cheap against Claude quota, and it finds the most P0 and P1.
- **Survival.** State on disk means a crash or compaction loses at most a step.
- **Refusing work it cannot help,** through the preconditions and the readiness plan.
- **Knowing its own costs.** It can say what each reviewer bought, and it rerouted on that.

### Where it is weak

- **It cannot show net benefit,** as above.
- **Its most important stops are mostly unenforced.** Since v10 the landing rule is code, and a `GUARDS` diff
  reaches the owner through it; the never-by-the-grant stops, the deploy list's read and push rest on the
  model following instructions
  ([§4](#what-code-enforces-and-what-only-instructions-ask)).
- **It changes faster than it can be measured.** v4 ran nowhere. v8 shipped two days after v7 and eight days
  after v6, and installs sit across three versions, so most version claims have no before-and-after. v8 itself
  shipped with no second review after its fix round, against its own rule that a fix commit is new code.
  v9 shipped a day after v8, with v8 unpiloted, v10 two days after v9, and v11 three days after v10, so the pilot measures the four together.
  v12 followed v11 by a day, and v13 followed v12 by three, after 54 hours of v12 in five installs.
- **It is heavy.** About 445 KB of skill text, about 100 files, and an always-loaded base that keeps pressing its budget.
- **It depends on one owner's patterns.** All of the evidence comes from one owner's projects. Those habits are in
  the numbers, and the design may not transfer.
- **It is not validated outside Claude Code at the same depth.** ZCode transcripts are not read, and Kimi has no
  models row.

### When not to use it

Since v9, Phase A's fit check offers the last two the no-harness route: hard rules only.

- **No test that can fail,** except through the short foundation.
- **No owner who answers,** since then the gates are decoration.
- **Trivial work,** per Phase A row 3.
- **A one-off or throwaway repository.** The install alone costs more than such a project will recoup.
- **When speed matters more than a false-claim rate.** Plain Claude Code plus one cross-family review keeps the
  single largest source of P0 and P1 findings at a fraction of the process. That is an inference from the yield
  table and has not been tested.

### Recommendations

1. **Add the outcome metric first.** Count reverts, hotfixes and production defects per unit per week. Without it,
   every other number describes activity.
2. **Hold the next version until v8 to v11 have a measured pilot.** Run the checks in
   [§16](#install-state-2026-11-14), and re-run the session study over the pilot window. v9, v10 and v11
   broke this rule, v9 because a documents-only install showed the foundation stage stalling and v11
   because a review of v10's first three days found it asking the owner more than it had to. The owner
   chose no freeze (2026-11-13), so the rule now stands only as this assessment. v13 at least ships with
   targets and a tripwire to measure it against ([§19](#what-v13-must-show)).
3. **Re-measure the projected figures** on 2026-11-16 as planned: v3's saving and the 300K window.
4. **Decide what the gates are.** v10 enforces the landing check in code, and v11 turns an owner landing and a
   deploying push into one prompt. Either enforce the rest of Gate 2 and the other pushes in code, or say
   plainly that they are instructions and accept the risk.
5. **Target self-reference.** v9's retro reports the share and product rows per day, with no shipped
   target; the owner sets a stop-loss per pilot.
6. **Fix the disagreements below in one small round,** since they are cheap and a reader hits them first.

## 19. Open issues

Each item below was checked against the file named, at merge `50478698`; the v10 and v11 items were checked on branch
`slim/harness-js14`, the v12 items on `slim/harness-js15`, the v13 items on `slim/harness-js16` plus its two
worker branches, for the gates and the reviews, and the v14 items on `slim/harness-js18`. Line numbers will drift. Nothing here is fixed by this document: it records them as input
for the next round. Eight items and one stale line that v10 resolved are gone.

### Verified disagreements in the skills

**These can change what a run does.**

| Issue | Where | Suggested resolution |
|---|---|---|
| **Who commits a slice?** The main session owns "the commits"; the implementer is told to "commit the slice"; and `delegate-tasks` says "Executors never commit" | `reference/runner.md:33`, `reference/runner.md:507`, `skills/delegate-tasks/SKILL.md:276` | Pick one. The session committing fits the "commands decide" idea; implementer commits fit what installs do. Then fix all three |
| **Stop line between units.** With no row held, no file holds a kickoff's stop line, so it survives a compaction only in the summary. The grant itself now sits in `AGENTS.md`. v13 did not change it | `reference/scope-guard.md:185` holds it per unit | Persist it in the registry |
| **The generic guard fails open,** by design since v14, with the git side as the backstop; no rule refuses a plain push of a branch that is not protected | `reference/commit-guard.md` | Keep it, and read `guard-audit`'s weekly counts: a real mistake it let through becomes a git-side rule |
| **Cold fix rounds of 2 and later are read by nobody on Small.** `review-gate` says `skip`; the claim auditor covers those commits only on Full, and Small skips it; meanwhile a fix commit "is new code" | `templates/scripts/lib/review-gate-core.mjs:621` (the review branch), `reference/claim-auditor.md:118`, `reference/rules.md:127` | Decide whether regression tests are enough, then say so in the rule |

**These are wording or binding mismatches.**

| Issue | Where |
|---|---|
| "No Opus reviewer" on Small, while `review-gate` adds triggered specialists, which run on Opus | `reference/gate-design.md:175`, `templates/scripts/lib/review-gate-core.mjs:257` |
| "Dispatch exactly the reviewers it names," and v13's "nothing more", then a Small unit's adversarial pass when a reader sits outside the diff, and a frontier pass on a never-auto category, neither of which `review-gate` names | `reference/runner.md:476`, `:478`, `reference/cross-model.md:73`, `reference/gate-design.md` › Review lineup |
| An effort floor of `high`, while the `lane-a` route runs at `medium` | `reference/cross-model.md:260`, `templates/scripts/lib/codex-run-core.mjs` |
| `autoCompactWindow: 300000` is called a binding, but no Phase C row writes it | `reference/context.md:159` |
| The runner's builder line names `codex-run implement-cold`; a Codex host has the bounded model instead | `reference/runner.md:297`, `reference/gate-design.md:461` |
| Partly closed by v13: the state lines now name who waits, but none says "stopped at the stop line with work left", and a usage limit fits `BLOCKED` only by reading | `reference/runner.md:26`, `reference/rules.md:337` |
| The review workflow's default `quality` agent is an unprefixed `code-reviewer`, in a `[B]` block whose neighbours are `ecc:`-prefixed | `templates/workflows/review.workflow.js:26` |
| Kimi is a named host, with no row in the models file | `templates/harness-models.json` |
| A finding that "does not reproduce" is retracted, and an "unverifiable" P0 or P1 stays blocking. Nothing says which of the two a failed reproduction is | `reference/runner.md:372`, `skills/delegate-tasks/SKILL.md:219` |
| `delegate-tasks` says the review workflow "runs the same fan-out", while the workflow's header keeps the second family's passes outside it | `skills/delegate-tasks/SKILL.md:221`, `templates/workflows/review.workflow.js:17` |
| "Break the code and watch the suite stay green" names the failure, and the next sentence asks for a control seen failing, so the headline alone reads backwards | `reference/rules.md:29`, `templates/agents-rules.md:20` |

**Stale text:**

- `SKILL.md:16` and `reference/runner.md:3` say "21+" tasks for the origin, whose log now holds about 85 rows.
- `SKILL.md:77` says every rule followed a specific failure. Several in `reference/rules.md` §1 cite no incident,
  among them "an implementer may always raise a gate", "harness changes land between runs" and "one canonical owner".

### Numbers that do not agree

Both versions are shown here rather than one being picked.

| Number | Versions | Status |
|---|---|---|
| Total spend | $8,299 in 14 days (2026-10-10 to 24, all projects; main threads 38%, so about $3,150) against $6,777 in 21 days (2026-10-05 to 26, nine installs: main threads $2,774, subagents $4,003) | **Not reconciled.** The longer window is smaller, so scope or method must differ. Use each only within its own study |
| Valid product P0 or P1 | 200 headline; 170 summed by project; 173 by source | Sub-totals exclude some ledgers |
| P3-only fix rounds in one milestone | "20 of 50", against a trigger table that sums to 59 | Unreconciled |
| One milestone's state file | 337 KB, then 493 KB | Growth, not a conflict |
| Owner touches | 530 with 99 question-tool answers, while the retro KPI leaves those out; the kinds table sums to 523 | Definition differs |
| Finding artefacts | 2.4% rejected across 2,961 findings; about 6% in one project's log | Different populations |
| Open follow-ups, one project | 1,547 with 1,331 P3, against 1,568 with 1,320 | Cut dates differ |
| Codex runs in the window | 259, 273 and 321 | Unreconciled. Weekly meter readings ran to 72–78%, so "no Claude cost" is not free |
| Share of spend above 400K in `reference/context.md` | 60% and "about three quarters" | Unreconciled |
| Missed by harness | Defined as owner catches; rows also record later-lane catches | The KPI has drifted from its definition |

### Known gaps

- **Stop-line persistence,** above.
- **KPIs that do not exist:** escaped-defect rate, a control group, realised savings.
- **Not yet measured in a real session:** the session-resume hook, the queue run, parked gates, the standing grant,
  the landing check, the owner key, the reaper and admission; from v12, known reds, `refused`, the yield report and
  `coordinate-sessions` with two workers (its target: no owner relay, no merge conflict outside record docs); from
  v13, the deploy list and its batch audit, the host-wide lease, the `paths` gate mode, the flaky retry, parallel
  gates, `RE-REVIEW` from the base, the transcript watchdog and `worktree-add.mjs`; from v14, the runtime on each
  host, `harness migrate` on a real install, the daily note's alarms, `harness check`, the generic guard and the
  `pre-push` stub.
- **Found after the v14 release, by a check of the plan against the code (2026-11-28), for the next round:**
  - The daily review skips every registered repository with no `home`. The install kept existing entries with
    none, and the register step of `harness migrate` leaves an existing entry as it is
    (`runtime/install/registry.mjs:131`, `runtime/review/daily.mjs:172`). Until it is fixed, running
    `harness install --host <name>` after a host's migrations sets each home. The first daily run then backfills
    14 days.
  - The weekly review builds its host list from this host's `repos.json`, which drops entries homed elsewhere. It
    also reaches a host by its bare name over ssh (`runtime/review/week.mjs:151`), so it reads one host.
  - The no-product-claim alarm never fires. `harness due --json` prints `readyRows` as `{ready, ids}`, while the
    daily review takes only an integer (`runtime/commands/review.mjs:135`).
  - Not built:
    - a hooks-intact check at each landing;
    - the quality brake against v12 (no baseline and no stop);
    - honouring the `runtime` pin;
    - product rows for the slowest test files (migrate only prints the times);
    - `harness check` on a schedule and across hosts;
    - pre-created worktrees, which `reference/runner.md:339` says the runtime makes.
  - `.agents/harness.json` is always owner-guarded (`templates/scripts/lib/review-gate-core.mjs:112`). A bindings
    change therefore takes the owner key, where the plan had it land on the matrix and replay alone.
  - The rehearsed bindings files run 323 to 740 lines against a budget of 150, which is now a warning.
  - `harness doctor` reports `codex-hook-trust` as unknown even after the owner trusts the hooks.
- **`RECORDS` out of the gate cache key is wrong if a gate reads a state or steps file.** The template's gates
  do not; the v13 upgrade greps each install's gates before binding it.
- **The watchdog reads Claude Code's transcript layout.** A change to that layout makes it fail soft, to
  `NOTRANSCRIPT` and a `PING`, never to a false `PROMPT`. Codex workers always read as `NOTRANSCRIPT`.
- **The deploy list depends on the runbook.** It lists and prints; nothing runs it before a deploy but the deploy
  runbook's step, and nothing checks that its adversarial pass ran.
- **A known red is judged by the failing test's file only.** `run-gates.sh` prints `KNOWN` when the diff leaves that
  file alone, even when it changed the code the test covers; v11's runner text asked for both. Mapping a test to its
  subject is not done in code, so a branch that breaks a covered module on top of an old red reads `KNOWN`.
- **A known-red record serves only branches cut at or before its commit.** A record from before the merge base
  could hide a fix made since, so after each merge a red that persists needs one more `--snapshot` run at the new
  tip; a `REUSED` tip run refreshes nothing. Whether those runs cost less than the reruns `KNOWN` saves is measured
  in the rollout, not known.
- **Yield by step counts the second family only.** The kept verdicts are codex-run's; the Claude-side reviewers' and
  lanes' yield still comes from a transcript study.
- **Known reds turn off their path search in a nested repository or an in-tree worktree.** In a tree that holds an
  unignored worktree or a nested repository, `run-counted` no longer matches a test path printed relative to a
  package (other than vitest's, read against its root) to a repo path, so such a known red counts as a red. It fails
  closed: an extra red, never a missed one. To act on when an install with that layout reports false reds.
- **The upgrade does not read script paths inside `.mjs` templates.** `harness-status` adds what a kept template
  needs by its relative imports, and by the `scripts/…mjs` paths a shell template runs; a path an `.mjs` template
  hands to a child process is not read. Today those name only the optional lanes (codex-run, claude-run), which each
  install picks. The first core `.mjs` template that runs a script by path needs the closure to read them.
- **A repository on two machines had two registries; v14 closes it with `home`.** The bindings name the one
  host a repository lives on, `harness doctor` checks it (`registry-home`), and `harness install` keeps a
  `repos.json` entry only on its home host, so the daily note reads each repository once. The git hooks refuse a
  mainline commit, or a push of it, on any other host, and let the mainline move there only to what a remote
  mainline holds (`home-host`); `HARNESS_LANDING=owner` skips it, and a host with no name in `host.json` is not
  checked. The registry, the
  ledgers, the gate cache and the worktrees still stay where they were written: moving a home is still a handoff.
- **ZCode has no user agents.** A ZCode install keeps per-repository copies of the own agents, which
  `harness migrate` does not delete and which can drift as the copies did. Codex's user agents are its `.toml`
  files, written by `harness install`.
- **The Phase 0 interim rules sit outside the markers.** Installs given the hand-written `## Harness interim rules
  (v14, 2026-11-26)` block before the release carry it in `AGENTS.md` outside any `harness:begin` block, so
  neither `harness migrate` nor `harness-status.js` sees it; the checklist step removes it by hand.
- **`harness-status.js` reads the manifest only,** which `harness migrate` deletes. On a v14 repository Phase 0 is
  `harness migrate --check` and `harness bindings --check`.
- **No `harness` command registered a repository; v14 closes it with `harness migrate --apply`.** It adds the
  repository to `repos.json` on its home host (`MIGRATE register ADD <project>`), even when there is nothing else
  to migrate, and `harness doctor` warns about a harness repository the registry lacks (`repo-unregistered`).
  `retro-weekly.mjs --register` writes only schema 1 and refuses schema 2; on a host with no `repos.json` it
  still creates schema 1, and migrate's register then fails until `harness install` runs again.
- **Known limits of replay and run-gates (v14).** Found in review and kept, as none has a one-line fix:
  - Replay never compares a `[B]` const that is not exported, and masking hides it from the digest.
  - For `Number(process.env.X ?? v)` replay compares only the fallback `v`; an install's env value is not seen.
  - A `[B]` value nested 5000 or more brackets deep overflows the reader: replay exits 1 with no `REPLAY` line.
  - An old core that exists but cannot be read digests as the empty closure.
  - The old closure is read once before the cells half; a file swapped in meanwhile runs but is never digested.
  - A v13 install shows its masked digest only in `--json`; no refusal line names it.
  - A core whose `[B]` block holds more than values has no digest, so no accept file can name it.
  - The global names the `[B]` reader refuses come from the running node at load, so they vary with its version.
  - The reader refuses `<!--` and `-->` anywhere in a `[B]` region, inside a comment or a string too.
  - The reader's walk over hidden built-ins is a fixed list; a patch outside it passes. No shipped gate reads one.
  - On the mainline's tip the reflog shows that `HEAD^1` was the previous tip, not that it was gated (a reset
    then a fast-forward, or a product commit on the mainline then a `--no-ff` docs merge); both need a guard
    bypass.
  - A bound pattern that matches every real path (`.`, `^.`) passes the empty-path check.
  - pytest-split, pytest-shard and a playwright config's `shard` are still narrowed for the flaky retry.
  - A requeued run takes a new ticket at the back of the queue.
  - A queue ticket left by a killed run whose pid is reused blocks admission while a slot is free.
  - An admission left running by a KILL of run-gates keeps waiting, with no bound.
  - Migrate gives replay 600 s and then a KILL: a slow replay on a large repository is a `FAIL` and leaves its
    temp clone.
  - run-gates reads `core.hooksPath` once, at its start, and puts it back at exit. Two runs at once in worktrees
    of one repository can race: the second reads a value the first one's gate changed, and puts that back. A run
    killed with KILL runs no trap and puts nothing back.
- **Known limits of the runtime and migrate (v14).** Also found in review and kept:
  - The shim runs the caller's `node`. With none on PATH it asks the login shell, and `zsh -lc` reads `.zprofile`,
    not `.zshrc`. A login profile that blocks in the foreground blocks that lookup (`harness doctor` fails it
    after 10 s). A host with no `mktemp` gets no lookup (exit 127). A signal during the lookup, or a host with
    `mktemp` but no `rm`, can leave its temp file.
  - A dry run can say `MIGRATE READY` where `--apply` then blocks on a linked directory: only apply checks that
    it never writes through a link.
  - The doctor test that starts a background child runs doctor in-process, so the child's sleep is stopped by
    its pid only, not by its process group.
  - Migrate's scan of kept files reads no JSON-escaped slash (`scripts\/x.mjs`) or shell line join (a `\` at a
    line end), so a deleted copy named that way neither blocks nor reaches the checklist.
  - A gate path that is no file from the top or a literal `cd` matches a self-test as a suffix: a product gate
    naming a self-test-shaped path after a variable `cd` blocks (fails closed; a literal `cd` or `--dir` fixes it).
  - The command guard refuses every `core.hooksPath` write from a linked worktree of a repository whose git dir
    is kept outside the main checkout, since git cannot name the main checkout there: set it in the main checkout.
- **Least-validated component:** the segment runner, with 2 runs and one halt. It is not installed by default.

### What v13 must show

After two days of product work on v13, the v12 study's scripts re-run on the new window. The v12 figures
are measured; the targets are the plan's. The v13 week missed them: about 4.5 FULL runs and about $150 per
landed product unit (measured, 2026-11-25). v14's targets follow.

| KPI | v12 | v13 target |
|---|---|---|
| Owner-key dialogs per day / minutes a controller is frozen | About 27 / about 800 | 3 or fewer / 10 or fewer |
| Controller stops per landed product unit | About 3.4 | 1.5 or fewer |
| FULL runs per landed unit / minutes per FULL | 2–3 / 12–30 | 1.3 or fewer / 8 or fewer, 15 with heavy integration suites |
| FULL re-runs on an unchanged tree | About 30 | 0 |
| `REUSED` at the merge | About 0 | 80% or more |
| A worker quiet over 20 minutes with no controller action | Several per project | 0 |
| Harness commits per unit | 12–28 | 5 or fewer |
| $ per landed product unit | About $54 | $35 or less |
| Codex weekly meter at the end | 91–97% | Under 80% |

**The tripwire:** a P0 or P1 found after merge on a unit that took one of v13's lighter paths (no owner merge,
no per-slice review of a cold slice, the claim audit on Sonnet) reverts that cut for its class in v14. The
deploy list and its batch audit are the controls on the largest change, the never-auto merge.

### What v14 must show

The daily note measures each three days after the release reaches every repository, then twice a week.

| KPI | v13 week | v12 | v14 target |
|---|---|---|---|
| Product units landed per day, seven projects | 4.8 | 14.1 | 12 or more |
| $ per landed product unit | About $150 | About $60 | $70 or less |
| Test waits / FULL runs per landed product unit | About 2.5 h / about 4.5 | About 40 min / about 1.8 | 1 h or less / 2 or fewer |
| Harness share of a project's spend | 49% | About 10% | 15% or less, no harness units in projects |
| Owner prompts per landed product unit / approval cards for harness work | About 11 / many | About 7 | 3 or fewer / 0 |
| P0 or P1 escapes, reverts, fixes within 7 days on merged files | 0, low | 0, low | No worse than v12 |

**The stop rule:** product per day under 80% of v12's after a week, with the harness share under 15%, puts
the brake on the hosts or the owner queue, and the next round goes there, not into the harness.

### Candidates not in v13

From the weekly reviews, the v8 round and the v13 plan. None is decided.

- **Model routing, measured and not changed.** Opus implementers were the critical slices by the risk map;
  the v13 upgrade reports the share of product files each install's `CRITICAL` covers. Narrowing it is a
  later version's call, with that data.
- The stop classes v13 left, and anything that misses its target above.

- An external decision model in the decision path, deferred to its own later release: a candidate only after the
  pilot logs at least 100 grant decisions with outcomes.
- Mutation probing and Phase F's first pass, deferred until after the pilot.
- The landing check's limits ([§9](#the-landing-check)): a branch that edits the hook itself, and a remote
  mainline ref moved by hand. Hooks installed outside the working tree would close the first.
- Write-set overlap in code. The claim compares the Scope block's paths with every held or parked row's by
  reading; no script does it.
- Native cross-session messages in the runner, in place of the since-last-turn line that infers other sessions
  from the registry and the mainline's head. v12's `coordinate-sessions` uses them between a controller and its
  workers only.
- Template PASS: a project's pass of the template's own test, dropped from v11 because a project's bindings
  make a byte-for-byte match fail, and one owner key covers the guard files it would protect.
- Per-review worktrees, a padding check on state-file budgets, and write-once review returns.
- A machine-wait field, so that a long build is not counted as work.
- A nested-subagent coordinator, if the pilot shows the main thread's context staying high.

## Appendix A: the rules, one line each

[`reference/rules.md`](../skills/harness-bootstrap/reference/rules.md) §1 is canonical, and holds each rule's full
origin. Rules ship into each project's `AGENTS.md` from `templates/agents-rules.md`. The incident is in brackets.

**Proving things**

1. Break the code and watch the suite stay green: that is the failure to catch, because a control you have not watched fail is an assertion. [A guard inside `describe.skip`]
2. A control that goes red may be red for the wrong reason, so ask what made it red.
3. A validation that can report green having run nothing is not a validation. [11 skipped live cases]
4. No validation line passes by cache, skip or missing binary.
5. Never pipe a check through `tail`, `head` or `tee` inside an `&&` chain.
6. Ratchet the declaration a check reads, not only the check.
7. A guard's acceptance criterion points at the real schema or code the spec names.
8. Mutation runs: restore with `cp` and `cmp`; confirm the mutant applied; a mutant that removes a guard removes what
   it prevented; mutate operands too [18 survivors]; a kill belongs to the tree it was measured on.
9. Nothing merely asserted survives.
10. The record is written last, from the diff, with generated fields. [9 of 21 tasks]
11. A "done" report ends with the step ledger. [87 of 88]
12. Reproduce a finding before fixing it. [About 6% artefacts]
13. Trust a wrapper's exit code, never the agent CLI's own.
14. Verify that a command, agent or skill resolves before naming it.
15. A fix commit is new code.

**Gates**

1. Guard every commit: refuse, do not merely check. [588 lines of another session's work]
2. Gate 2 is not asked while a review is still running.
3. Silence is never consent: the standing grant is the consent, in writing; outside it an unanswered question parks.
4. An override covers the findings on the table when it was given.
5. A re-tier into a never-auto category invalidates the reviews already run.
6. A conformance verdict is not evidence of correctness.
7. An implementer may always raise a gate, never lower one.
8. Ask the owner only what only the owner can decide. [373 questions]
9. Taste is not a risk tier.
10. Never-auto product code merges when green and the owner reads it at deploy; the owner key is for `GUARDS` diffs
    and upgrades only. [About 60 dialogs, about 1,800 frozen minutes]
11. Decide the reversible; ask a card at most twice, then it is `OWED`. [About 90 of 169 stops; one card listed 11 times]

**Sizing and measurement**

1. Re-tier at both gates, not only at grounding.
2. Measure elapsed from the lock claim, not the first commit.
3. The log append must be idempotent, because a resumed run reaches that step twice.

**Cost**

1. P3s never start a fix round. [20 of 50]
2. A re-review reads the fix diff, by the reviewer whose finding was fixed.
3. Never leave a session or a dispatch at `max` effort.
4. One turn, many tool calls. [96% of turns made one call]
5. Split a milestone that will not fit one session.
6. Never re-run a gate on a tree it already passed, nor for a red the mainline shows too.
7. A FULL red after its retry is diagnosed from its log before any re-run; a flake never goes to a cold fix, and the
   owner is never asked whether to re-run. [About 30 re-runs on an unchanged tree]
8. The unit review runs exactly what `review-gate.mjs` names, nothing more. [About $150 beyond the lineup, no P0 or P1]
9. A blocking card goes out as text, never a question tool.
10. Wait on a completion notice, never a sleep loop or an unbounded background wait, and shrink a screenshot before reading it.
11. Only the session runs the FULL verify, once per unit, last; executors run `--since`. [128 of 324 FULL runs in subagents]

**Sessions and the working tree**

1. Hold edits until every reviewer has reported, and never stage with `git add -A`. [Six times, probe files swept into commits]
2. Every review dispatch gets its own scratch directory, inside the tree and gitignored. [Four reviewers overwrote each other]
3. Every subagent brief forbids host-level operations by default; the project's local dev stack is the agent's.
4. Chain an edit script to its commit with `&&`.
5. A check whose result a commit message asserts is a precondition of the commit.
6. Harness changes land between runs, never during one.
7. Never hand the context to the owner.
8. Start the next ready unit; never make the owner say what is next.
9. A run's turn ends on a state line that names who is waiting, and a worker never says "you". [Stalls up to 353 minutes]
10. Low memory is never an owner stop: an admission refusal re-queues the run. [6 stops, 189 minutes]
11. State is written at every step boundary and committed at Gate 1, before the FULL verify and at land. [12–28 harness commits per unit]
12. Search, then read once; one slice per agent.
13. Run the full verification once per unit, not once per slice. [39 runs, 8.4 hours]
14. Stop processes by the PID you recorded, never by name; give a script's shell its own process group and kill the group. [96 orphaned shells]
15. Asks are the run's last action, asked in chat, and product units go before harness units (`runner.md` › Shape).

**Documents**

1. One canonical owner per fact.
2. A decision's reasoning may outrun the decision, so check whether it was applied consistently.
3. Fix a fact in every document that repeats it.

## Appendix B: commands

**In the plugin:**

```bash
node <skill dir>/scripts/harness-status.js <repo> --text      # read-only status
node <skill dir>/scripts/retro-weekly.mjs --list              # registered repositories; --register <repo> writes schema 1 only
node <skill dir>/scripts/machine-sweep.mjs                    # report only; applies nothing
node <coordinate-sessions dir>/scripts/board-check.mjs --plan <board>   # write sets disjoint: exit 0
node <coordinate-sessions dir>/scripts/board-check.mjs <board>          # FENCE, OVERLAP and the other live lines
node <coordinate-sessions dir>/scripts/board-check.mjs <board> --transcripts   # adds PROMPT, IDLE, NOTRANSCRIPT
node <coordinate-sessions dir>/scripts/board-check.mjs --watch <board> --every 600   # the watchdog, in the background
node <coordinate-sessions dir>/scripts/board-check.mjs --host [--register <board> | --release <board>]   # the machine's worker cap
node <coordinate-sessions dir>/scripts/worktree-add.mjs --branch <b> --path <p> --base <ref> --board <board>   # WORKTREE READY or FAILED
```

**The `harness` command, on every host (v14).** `harness --help` lists the commands; one not built
yet exits 3 with `NOT BUILT`.

```bash
node <skill dir>/runtime/harness.mjs install [--host <name>] [--hosts claude,codex,zcode] [--from <skillDir>] [--dry-run]   # once per host: INSTALLED <v> current
harness doctor [--hosts claude,codex,zcode] [--no-probe] [--json]   # DOCTOR OK, or one DOCTOR FAIL <check> <why> per failure
harness version [--json]                                      # the runtime in use and where it lives
harness rollback [--to <v>] [--dry-run]                       # point current at the previous version
harness uninstall [--hosts claude,codex,zcode] [--purge-runtime] [--dry-run]   # unwire the host, remove the shim: UNINSTALLED
harness host [--json]                                         # this host's name and models, from host.json
harness migrate --dry-run | --apply | --check [--json] [--accept <file>]   # move a repository onto the runtime and register it: MIGRATE READY
harness bindings --check | --json | --sh <module> [NAME...]   # BINDINGS OK <source>, or BINDINGS FAIL <n>
harness run <script> [args...]                                # a template script at the repository top; --help lists them
harness hook <name> | harness git-hook <name>                 # an agent host's hook; what each .githooks stub runs
harness gates [--since <ref> | --snapshot] [--no-cache] | --list   # the repository's gates, run-gates.sh
harness review-gate | codex-run | claude-run [args...]        # the review gate and the two wrappers, as below
harness replay | harness tests time [--top 10]                # REPLAY SAME or REPLAY DIFF; the slowest test files
harness guard matrix | audit | check                          # the generic guard's matrix, weekly counts, one command
harness review daily [--date D] [--repo PATH] [--dry-run]     # the daily note; week, deep <project|all> [--yes], unit <id>, backfill, note, export
harness due [--claim <row>] [--owner] [--digest-read]         # what blocks a claim; at the end of a run, what is due and the ALARM lines
harness check [--week <YYYY-Www>] [--no-model] [--json]       # the weekly check: BUILD, KNOWN-LIMIT, EXPIRE or OPEN
```

**In a project:**

```bash
/task-runner                                                  # resume what is held, then the queue
/task-runner <unit>                                           # that unit, then the queue
/task-runner <unit> only                                      # that unit alone
harness run unit-step <unit> <step> start                     # step marker
harness review-gate --base <sha> --kind unit --tier full --writer main
harness review-gate --base <sha> --kind fix --max-fixed P1 --round 1 --writer second --state <state file>   # the round checked against the ledger
harness review-gate --landing <branch> --base <mainline>      # the landing check (the stubs pass the result)
harness run unit-record --state <state file> --trailer        # the land commit's Unit: and Never-auto: trailers
harness run deploy-list <live-sha> [<sha>]                    # never-auto lands since the live commit; - for no live
harness gates --list                                          # bound gates
harness gates --since <ref>                                   # scoped verify: what an executor runs
harness gates                                                 # full verify, the session's alone
RUN_GATES_ADMIT='' harness gates                              # RUN_GATES_ADMIT overrides ADMIT; empty turns admission off
RUN_GATES_GATE_TIMEOUT=900 harness gates                      # per-gate limit in seconds; 0 is none (default 3600)
HARNESS_ROLE=executor harness gates                           # exits 99: FULL is refused (the wrappers set it), a promoted --since run too
RUN_GATES_MAINLINE='' harness gates                           # overrides MAINLINE; empty records and prints no known reds
RUN_GATES_GATE_JOBS=2 RUN_GATES_SERIAL='db e2e' harness gates   # gates side by side, the named ones alone
RUN_GATES_PRODUCT_PATHS='^src/' harness gates                 # overrides PRODUCT_PATHS for the paths gate mode
RUN_GATES_RECORDS='' harness gates                            # overrides RECORDS; empty puts the state files back in the key
RUN_GATES_RETRY_FLAKY=0 harness gates                         # no retry of a flaky counted gate
RUN_GATES_HEARTBEAT_SECS=0 harness gates                      # no HEARTBEAT line (default every 300 s)
RUN_GATES_REQUEUE_SECS=60 harness gates                       # pause before admission runs again after a refusal (default 30; 0 is none)
RUN_GATES_LIGHT_PATHS='' harness gates                        # overrides LIGHT_PATHS; empty: never a light run
RUN_GATES_DOCS_ONLY='' harness gates                          # overrides DOCS_ONLY; empty: no docs-only reuse
RUN_GATES_BUDGET_FULL_MIN=20 RUN_GATES_BUDGET_SCOPED_MIN=5 harness gates   # minutes before the BUDGET line (defaults 15 and 3)
RUN_GATES_KEY_EXTRA='<cmd>' harness gates                     # overrides KEY_EXTRA, a command whose output joins the cache key
RUN_GATES_NO_CACHE=1 harness gates                            # as --no-cache: no reuse; a pass still refreshes the cache
RUN_GATES_LOCK_WAIT=600 RUN_GATES_LOCK_POLL=5 harness gates   # wait for another run's lock, in seconds (defaults 1800 and 5)
RUN_GATES_INSTANT_SECS=10 harness gates                       # a FAIL faster than this gets the instant note (default 10)
RUN_GATES_LOG_DIR=<dir> harness gates                         # the gates' logs (default .review-work/verify/<stamp>-<pid>)
RUN_GATES_CACHE_DIR=<dir> harness gates                       # the cache (default run-gates-cache in the git common dir)
RUN_GATES_SNAPSHOT_COPY='node_modules' harness gates --snapshot   # overrides SNAPSHOT_COPY
# run-gates sets RUN_GATES_MODE, RUN_GATES_SINCE, RUN_GATES_CHANGED_FILE (scoped) and RUN_GATES_TOP for each gate
HARNESS_LEASE_DIR=<dir> harness gates                         # where the host-wide FULL lease keeps its slots
HARNESS_LIVE_REF=<ref> harness due                            # overrides LIVE_REF for the lands-not-deployed line
harness run unit-cost --session <id> --by-step <steps file> --unit <unit>   # where the money went
harness run estimate --log docs/harness/log.md --tier full    # Gate 1's range
harness run check-agent-docs --base                           # lists the always-loaded base and its target
```

Up to v13 each of these ran from the repository's own copy, as `node scripts/<name>.mjs` or `bash
scripts/run-gates.sh`. The `--help` of each `.mjs` CLI under `templates/scripts/` is authoritative
(`tests/fork/harness-cli-help.test.js` holds this); `harness run <script> --help` prints it.
`harness run admission` runs the machine and host-lease check under `templates/scripts/lib/`, the one
library CLI it reaches, for a project script that waits for the machine as run-gates does.
`run-gates.sh --help` prints its one usage line and exits 0; its header comment has the detail.

**In this fork:**

```bash
npm test                                                      # the suite, hook allowlist off
npm run fork:bump                                             # any change that ships
npm run fork:apply                                            # regenerate derived files; run it last
node fork/bin/verify.js --drift --since origin/main           # before committing
```

## Appendix C: test map

This repository has 33 `tests/fork/harness-*.test.js` suites that test the runtime, the templates and the skill's
scripts, plus `tests/fork/harness-doc.test.js` for this file. `tests/fork/coordinate-sessions.test.js` covers that skill,
`board-check.mjs` with its host cap, transcript lines and watchdog, and `worktree-add.mjs`. The v14 suites marked
*landing* are on the builders' branches and not merged yet.

| Suite (`harness-…`) | Covers |
|---|---|
| `agent-docs`, `template-lint`, `skills`, `cli-help` | The docs check script; the templates passing a project's lint; skill structure, the shipped guard and the budget hook; `--help` on every script |
| `command-guard`, `guard-scope` | The command guard's rules, the owner key and its ask; the commit guard's checkout scope and Branch-cell matching |
| `run-gates`, `run-counted`, `project-tests` | The gate runner, its gate timeout, admission call and lease, executor refusal, known reds, the `paths` mode, `RECORDS`, the flaky retry and parallel gates; counted gates and their `FAILED` lines; an install with bindings, run at pinned suite counts |
| `review-gate`, `review-workflow` | Reviewer routing, the fix-round count and the golden matrix in the core's test; the workflow's fail-closed verifier |
| `unit-step`, `unit-record`, `unit-cost`, `unit-stack`, `estimate` | Step markers; record fields and trailers; cost; stack slots; ranges |
| `deploy-list` | The deploy list: the trailer, the range, a non-ancestor live commit, the stray-line warning |
| `due`, `retro`, `retro-weekly`, `machine-sweep` | Due-checks and their `ALARM` lines; digests; the old weekly job's export; the sweep |
| `context-budget`, `session-resume`, `leftover-processes` | The hooks, including the reaper and stuck watch against `ps` fixtures |
| `codex-run`, `claude-run`, `run-status`, `host` | The wrappers; run status; host detection |
| `docs-drift`, `intake`, `status` | Drift list; intake checks; `harness-status.js` |
| `runtime-contract`, `check` | The runtime frame: the command table, the bindings loader and schema, the commands still stubs; the weekly check's verdicts |
| `install`, `install-cli`, `install-core`, `install-doctor`, `wire`, `runtime-hooks`, `runtime-stubs` (*landing*) | Install, doctor and rollback; the hooks wired per agent host; the git stubs |
| `migrate-plan`, `migrate-extract`, `migrate-files`, `migrate-edits`, `migrate-apply` (*landing*) | The migration's lines, the values it carries, its file plan and edits, the apply with its snapshot |
| eleven `review-*` suites (*landing*) | The iteration review: its sources, measures, the daily note, the week and deep reviews, the schedule |

`harness-project-tests` installs the templates, binds the `[B]` values and runs six suites at pinned counts:
command-guard, edit-guard, harness-guard, context-budget, session-resume and run-gates. The counts are in the
suite; v13 moved several of them.

**Up to v13, in a project,** 24 test files ran through a counted `harness` gate at `full` level. Since v14 they run
in this repository only, and no product run carries the harness's self-test.

## Appendix D: reference-file map

Under `skills/harness-bootstrap/reference/`:

| File | Owns |
|---|---|
| `reference/policy-derivation.md` | The single test; never-auto policy, risk map, merge policy |
| `reference/foundation.md` | The documents-only route and the flip |
| `reference/upgrade.md` | `harness migrate` from v14; up to v13 the manifest, kinds, three-way merge; the version table and each version's upgrade |
| `reference/harness-targets.md` | What a v14 install holds; the per-host forms of every file up to v13 |
| `reference/runner.md` | The sequence, task types, tier matrix, due-checks, implementer brief |
| `reference/gate-design.md` | Decision classes, parking, the standing grant, stakes, gate table, merge policy, the deploy list, review lineup, fix rounds, models |
| `reference/scope-guard.md` | Scope classes, decision log, state file |
| `reference/commit-guard.md` | Guard behaviour, the generic guard, `SCOPE`, land order |
| `reference/cross-model.md` | The second family's points in the run; wrappers and kinds |
| `reference/conformance-auditor.md`, `reference/blast-radius-auditor.md`, `reference/claim-auditor.md` | Lanes A, B and C |
| `reference/context.md` | Context rules, hooks, measured levers, base budget |
| `reference/log-format.md` | Log columns and estimates |
| `reference/learning.md` | The iteration review and its schedule, the retro as a source, Phase F (`harness check`) |
| `reference/rules.md` | Rules, tripwires, disproved rules, observations |
| `reference/intake.md` | The Intake type and owner sheet |
| `reference/preflight.md`, `reference/sweep.md`, `reference/hygiene.md`, `reference/machine.md`, `reference/vendor-skill.md` | The maintenance jobs |
| `reference/segment.md` | The segment runner: not a default |

Under `skills/harness-bootstrap/runtime/`, since v14: `harness.mjs`, the command; `lib/`, its paths, bindings loader
and spawn helper; `commands/`, one file per command; `schema/harness.schema.json`, the bindings; `check/`, the
weekly check; `stubs/`, the git stubs; and `testing/`.

## Appendix E: sources

Every number here comes from one of these. The private ones are not in this repository, and project names are removed.

| Source | Window | Used for |
|---|---|---|
| A usage study (private) | 30 hours, and 2026-10-10 to 24 | Spend, reviewer yield, finding outcomes, one milestone's cost |
| A v4 question study (private; summarised in `reference/gate-design.md`) | 2026-10-10 to 25, three projects | 373 owner questions |
| A v5 context study (private; summarised in `reference/context.md`) | 2026-10-05 to 26, nine installs | Window replay, cache rewrites, base, subagents |
| A v8 session study (private; summarised in `reference/rules.md` §3) | 2026-10-23 to 11-06, 127 sessions, ten installs | Owner touches, clears, runs between touches |
| A v10 session study (private; summarised in `reference/gate-design.md`) | Five weeks, 12 installs | Bare go-aheads, grant use, harness share of units, Opus lane yield |
| A v12 study (private; summarised in `reference/gate-design.md` and `reference/runner.md`) | 2026-11-15 to 17, 54 hours, five installs on two machines, 938 Claude Code transcripts and 547 Codex sessions | Owner-key dialogs, controller stops, FULL runs and re-runs, sessions at once, worker stalls, harness commits, the v13 targets |
| Weekly digests (private) | W44 and W45, 2026 | KPIs, ranges, weekly review cost |
| Project harness logs and install reviews (private) | From 2026-09-06 | Origin failures, install-review findings, upgrade costs |
| [`reference/rules.md`](../skills/harness-bootstrap/reference/rules.md), [`reference/upgrade.md`](../skills/harness-bootstrap/reference/upgrade.md) | Public | Rule origins, version table |
| This repository's git history | Public | Merges, dates, file counts |
