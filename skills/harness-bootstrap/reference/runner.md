# Reference: the runner

The most-validated artifact here. Plan mode: 21+ runs in the origin project and 10
in a second, revised roughly twenty times between them. Change mode: a third
project's eleven-step workflow, about 120 sessions behind it. **One runner skill
serves both**: the front-ends differ until Gate 1, and the sequence after it is the
same.

**`[M]` = mechanism, ship it.  `[B]` = binding, re-derive from the project.**

## Shape

`[M]` **Stateless.** State lives on disk — the registry row and the unit's state
file (`scope-guard.md`) — so any session picks up cold and a crash or a compaction
loses nothing but the current step.

`[M]` **No hand-off: a queue run.** `/task-runner` resumes what is held, then the
queue; `/task-runner <unit>` runs that unit, then the queue; `/task-runner <unit>
only`, that unit alone. It runs under the standing grant (`gate-design.md` › The
standing grant); a kickoff only narrows it. After a land, announce the next unit in
one line and start it, **in queue order, never by instruction:** a unit that can land,
or a parked one whose wait cleared; then the owner's product asks (a request, a
follow-up the owner scheduled); then the next ready **product row**; only then a
harness item that passed `harness check`, inside the budget (› The harness lane).
At each teardown, and when intake queues a row, rewrite the registry's ready table
from the plan: the product rows ready to claim, in this order (`commit-guard.md` ›
The registry). Stop only on a command's word — all left waiting on the owner (`gate-design.md` ›
Parking a unit), a `Stop:` line, the host's own usage limit — or when nothing passes
the relevance test: then end on `DONE — <what landed>`, adding `owner: <n> open` when
something waits on the owner (the `OWED` lines go to the digest, › Due-checks). Never
invent work. **A wait never holds the lane:** past 15 minutes the unit parks
(`gate-design.md` › Parking a unit); an admission or disk refusal re-queues with no
owner message (`machine.md`); a second family past 90% of its meter is switched or
`degraded` in one line (`cross-model.md`); a refused pass reruns on Opus (`refused`).
> Origin: 28 of 118 sessions in the third project ended in a hand-off, about 90%
> forced by a "start a new session" budget rule; v7's offers drew 94 keep-lines, 38
> `/clear`s and 33 "what's next" prompts in 14 days (`rules.md` §3).
> Origin, the v13 week: "product first" was an instruction, and harness units still
> held three installs' product slot for 154 h, about 90 h and 26.5 h.

`[M]` **Asks are the run's last action.** A unit whose landing needs the owner key (a
`GUARDS` diff, `commit-guard.md`) parks with its merge ready and the run goes on.
Before asking, the session runs everything the merge hook will run — the landing
check and any merge-time suite — on a branch that already holds the mainline's tip.
The asks go out in the day's owner window (`gate-design.md` › Owner stops), one chat
line ("2 guard merges ready: … — merge?") with the open cards. **An owner-key merge
is one prompt:** on the yes the session runs each `HARNESS_LANDING=owner git merge
--no-ff <branch>` itself, one at a time, and never prints a command for the owner to
type. The end message adds one `Later (harness): …` line, the digest, the week's
visible result and, with the product queue dry, `cleanup available:` (`hygiene.md`).

`[M]` **Never silent.** A long step prints a heartbeat line every 5 minutes (`<unit>
s<step> · <what runs> · <elapsed>`) and a done notice. Silence over 20 minutes with
work in flight makes the controller check the task list and the wrappers' `--status`.
> Origin: about 18 h of silent stalls in the v13 week; "stuck?" asked 6 times.

`[M]` **Something users can see every week** — a deploy, a store release or a demo
(`gate-design.md` › The deploy list); when none is possible, the daily note says why.
> Origin: one install's 7 fixes landed and waited undeployed.

`[M]` **The relevance test.** Anything that is not a plan row or the owner's own
request — a unit, a fix round, a review lane, a card option, a follow-up — passes
one test, written in one line with its evidence, or it does not start. **Related:**
it changes or protects the "Done when" or the write set of the deliverable in
flight. **Critical:** a reproduced P0 or P1, a never-auto category, a blocker for
landing or verifying the work in flight, or a guard or gate broken now (not one
that "could be hardened"). Anything else is dropped or goes to the follow-ups doc's
30-day list (`scope-guard.md`): never a row, a unit or a recommendation.
> Origin, the v10 study: in v9 a due sweep, retro or hygiene became the next unit
> ahead of the next product row; since v9, 6 of 7 merged units in three installs
> were harness units, and in the v9 pilot harness work was 67% of units by count.

`[M]` **The main session coordinates and reviews.** It owns the tier, the gates,
the plan text, the slicing, every brief, the critique of every report, triage, the
scope guard, the decision log, the commits and the merge. Above Small it writes no
feature code and reads no file whole: it reads reports, `git diff --stat`, hunks
of critical files and gate result lines. Code reading goes to a search agent; a
generated or large file is never `Read` in the main session (`context.md`). **A
report is a claim** it checks against the plan, the diff and the Scope block before
acting on it.

`[M]` **This file is the runner** (`$HARNESS_HOME/runtime/current/reference/runner.md`).
A project keeps one page of at most 80 lines, `.agents/skills/task-runner/SKILL.md`
with its relative symlink at `.claude/skills/task-runner` (`harness-targets.md`): the
plan file, the ids, the product rules and a pointer here. Beside it, `process.md`
holds the run's blocks (`harness-targets.md` › The run's blocks), read before step 0
and on every resume.

`[M]` **Commands come from the runtime.** `harness run <script> …` runs what an
install before v14 ran as `node scripts/<script>.mjs …`; `harness due` is the
due-checks, and `harness gates …` passes its flags to the runtime's `run-gates.sh`;
this file writes `harness gates …`, which a v13 copy runs as `bash scripts/run-gates.sh …`.

## Task type first — before the tier

`[M]` Classify by **what will change** — `git status --porcelain -uall` (staged,
unstaged and untracked) or `git diff --name-only <base>` plus untracked files —
never by feel. Check in this order; unsure → the heavier type.

| Type | Test | Runs |
|---|---|---|
| **Ops** | a deploy, migration run, production data fix or credential rotation, even with no repo change | its runbook, owner approval first; the runbook's mechanical steps on a Sonnet runner, judgment calls in the Opus session (`context.md`) |
| **Answer** | nothing changes — a question, an investigation, a review, a status, a plan only | no steps; the answer quotes its evidence. **A bug's cause, even with no fix, takes step 1's root-cause route** |
| **Intake** | new behaviour no request and no plan row covers, with an open P or C decision or more than one deliverable | `intake.md`: capture, ground, draft in the project's own shape, the second family's review, one owner sheet, register and queue — no code; unit 1's Gate 1 is then `intake.mjs --gate1`'s |
| **Docs-light** | every changed path is prose, and no test or script reads it | write, format, lint, commit; one ledger row |
| **Docs-heavy** | the same, but a rule file, a runbook, a change request, or ~200+ lines others act on | Docs-light + one review by the other model family + one fix pass |
| **Code** | anything else — docs mixed with code, a doc a test reads, a hook | the tiers (`gate-design.md`) and the sequence below |

`[B]` Which files are rule files; the line threshold for Docs-heavy; how to tell
that a test reads a doc. The harness's own files — `AGENTS.md`, `CLAUDE.md`, the
skills and agents — are read by the agent-docs lint, so a change to them is
**Code**, never Docs; a diff of harness paths alone runs the harness lane (below).

`[M]` **Under a controller, a Docs-light or records-only diff takes no FULL slot.**
It merges when its own checks pass: `run-gates.sh` prints `REUSED` for it through
`DOCS_ONLY` (prose no gate reads) or `RECORDS` (state and steps files), so the
mainline's check costs nothing. **A docs, records-only or harness-only diff never
runs FULL.** A FULL run without `--since` whose changes since the merge base each
match `LIGHT_PATHS` (harness files: `.agents/`, `.githooks/`, `.claude/`, `.codex/`,
`.zcode/`, `docs/harness/`, and the `.state.md` and `.steps.jsonl` records),
`RECORDS` or `DOCS_ONLY` runs light: the `always` gates only, `SKIP <name> (light:
…)` for the others, `SUMMARY … (light)`. A FULL record of the same key answers it
first (`REUSED`); a light record never answers a FULL run.
> Origin, the v12 study: one install spent four FULL starts on a change request's
> text edits.

`[M]` **Docs units still go through the lock and the merge policy.** They take no
Scope block, but they claim a registry row, branch and land like a Small change —
the guard refuses an unclaimed commit while a run holds the lock on this checkout, and where the
merge policy sends every tier to the owner, a docs change waits for the owner too.

## The sequence

```
0a resume      a held registry row or an existing unit branch = a stopped run; verify each step against evidence
0  claim       due-checks · type · tier · unit · overlap · branch (+ worktree) · lock · state file
1  ground      plan mode: sync both ways, follow the trace, read follow-ups owed
               change mode: investigate → plan + Impact Analysis + Scope block → plan check (Full)
                                                          ══ GATE 1 ══  one decision sheet
2  implement   slices with their tests; an executor per slice from the risk map
3  sync        re-sync the mainline before auditing
4  conform     lane A — the conformance auditor, against the plan and the Scope block
5  run live    start it, exercise it with real data
6  integrate   third parties: assert the downstream effect, not a 200
7  visual      UI only — structure before pixels
8  review      routed reviewers + the second family · lane B blast radius · adversarial (Full)
               · bounded fix rounds
8a docs        the doc sweep
8b record      from the diff, as fields
8c claims      lane C — the claim auditor (behaviour claims, Full with critical code)
8d verify      the FULL verify, once, over the tree that lands
                                                          ══ GATE 2 ══  merge when green
9  land        guard → landing check → land commit (records only) → release the lock → merge → push by the grant
10 teardown    stop what was started; close the state file; start the next ready unit
```

`[M]` 3 → 4 order matters: audit the merged reality, not the pre-sync diff.

`[B]` 5, 6 and 7 are conditional on what the unit delivers. No UI drops 7; no
third-party surface drops 6.

**Change installs that already number eleven steps** keep their numbers, and those
numbers are their step ids: in the markers, the dispatch tags and the ledger. The
correspondence is: investigate, plan, plan check → 1 · decision sheet → Gate 1 ·
implement and tests → 2 · diff review → 8 · cross-check A/B/C → 4, 8, 8c ·
regression → 5–8 · a tests step after regression → before the FULL verify · doc
sweep → 8a · the FULL verify → 8d, after cross-check C · ship → 9. Such an install
reads this file's step numbers through the correspondence: "step 9" is its ship
step.

`[M]` **One FULL per unit, last.** The closing steps run before the verify, so after
the FULL only the land commit follows, and it holds `RECORDS` paths alone (the state
and steps files; `RECORDS` in `run-gates.sh`). Those paths leave the gate cache's
key, so the land commit and the merge print `REUSED`. On the mainline's tip, a merge
commit is measured against its first parent when the mainline's reflog says that
parent was its previous tip (`refs/heads/<MAINLINE>@{1}`), so the merge of a branch
that ran FULL, paths-skipped or light prints `REUSED`; with no such reflog entry (a
fresh clone, CI) or after a fast-forward, every gate runs. Ledgers from before v13 keep
their ids: `8c` is still the claim audit.
> Origin, the v12 study: 2–3 FULL runs per landed unit and about 30 re-runs on an
> unchanged tree. The claim audit, comment fixes and doc sweeps changed the tree after
> the pass, and state and steps files sat in the cache key: one install logged
> `REUSED` 0 times.

## Step markers

`[M]` **Every step's start is a command, never prose:** `harness run unit-step <unit>
<step> start`, chained onto the step's first command (`harness run unit-step EP-7 8
start && harness run review-gate …`) so a marker costs no turn of its own. A start
closes the step before it, so `done` (`harness run unit-step <unit> <step> done`) is
needed only after the last step and before a stop.
Step ids are the sequence's own (`0a`, `0`, `1` … `8a`, `8b`, `8c`, `8d`, `9`, `10`), `g1` and
`g2` for the gates; a step's second round passes `--round 2`. review-gate counts fix
rounds, not step rounds, so its `--round 1` runs inside step 8's round 2. The steps file
sits beside the state file (`scope-guard.md`); `--list` prints what it holds. Small and
Full; Trivial needs none.

`[M]` **A marker refuses the wrong checkout** — exit 1, the unit's `cd` printed:
outside `MAIN_CHECKOUT_STEPS` (`0a`, `0`, `10`) the branch carries the unit id or is
the state file's `Branch:`, and git checks a branch out in one worktree only.
`--check <unit>` is the check alone, chained before the gates and each dispatch.
> Origin: resumed sessions ran on `main`, or in another lane's worktree.

`[M]` **Every dispatch's description starts with the tag `[<unit> s<step> r<n>]`** —
`[EP-7 s8 r2] codex review` — so `unit-cost.mjs --by-step` puts each subagent's cost on its
step. An untagged dispatch goes by when it started.

`[M]` **Step 8b reads them:** `unit-record.mjs --steps` puts each step's time in the
record, and `unit-cost.mjs --times --by-step <steps file>` gives the wall, owner-wait and
work time and the dollars per step (`log-format.md`).
> Origin: one unit's record step took 19% of its $78.41, found only by rebuilding its
> steps from the transcripts by hand.

## Due-checks

`[M]` **Step 0 starts with `harness due --claim <row id>`**, which prints only what
blocks the claim: `DUE preflight`, `WAIT` and `BUDGET`. **The plain `harness due` runs
once, at the end of the run**, never after each land (› Shape). It reads the log, the
follow-ups doc, the reports, git, the free disk and the newest daily note, prints a
line per thing owed, the digest capped at `DIGEST_LINES` (5), and never asks. An
install not yet on v14 runs `node scripts/harness-due.mjs` the same way:
> Origin: due items printed 190 times, 77 of them while a product unit was held; the
> valve was 31 owner stops and 6 owner-typed commands.

| Line | The runner |
|---|---|
| `OWED <id> since <date> — <what>`: an owner input older than 3 days (`Owner supplies:`, `Owner decides:`), or a card asked twice (`gate-design.md` › Who decides) | goes in the digest, once a day; the end line carries only `owner: <n> open` |
| `INBOX <unit> <gate> since <time> · <cards>`: a parked unit (`gate-design.md` › Parking a unit) | runs on with the next ready unit; once answered (its Cards cell), it is the next unit claimed |
| `WAIT <unit> — …`, exit 1 with `--claim`: a harness unit while a product unit is held or parked, or while a product row is ready | **stops the claim**; the product goes first (› The harness lane). `--owner` skips it, on the owner's word only |
| `BUDGET <unit> — harness spend <n>% of the week's spend, over 15%`, exit 1 with `--claim` | **stops the claim** until the week's harness share is back under the budget (› The harness lane). `--owner` skips it |
| `ALARM <measure> <value> — <cause>`: a fixed alarm in the newest daily note (no product claim in 24 h while rows are ready, a harness share over 15%, a stall over 20 minutes, …) | goes in the end message once. **Never a stop and never a unit:** an alarm about product claims or the harness share makes the next claim a product row |
| `SPLIT <unit> — …`: a held branch past the deliverable's line cap | lands the green slices, flag-off where unfinished; the rest is the next unit. No question |
| `DUE preflight <phase>`, exit 1: the claimed row opens a phase with no report | **stops the claim** and runs the phase preflight (`preflight.md`); its escalations become Gate 1 cards. A phase already under way is named, never stopped |
| `REPORT sweep\|retro\|hygiene — <why> — <command>` | runs the command in the background only once the product queue is empty, or on the owner's word; the report rides in the next land commit. **Never a unit, never mid-unit, never the reason to pause one.** Cadences count product landings only; before the flip they print `HELD …` |
| `ASK <kinds> — <why>` | the card kinds that ask the owner (`gate-design.md` › The standing grant) |
| `<n> lands not deployed (oldest <d> days)`: the mainline's merges past `LIVE_REF` (what production runs), printed only when it is bound and behind | goes in the end message; the owner's deploy reads them (`gate-design.md` › The deploy list). Never a stop |
| `DIGEST …` | goes to the owner in the end message; `--digest-read` only marks it read. `DIGEST disk` starts the approved machine-sweep categories (`machine.md`); `DIGEST worktrees` removes each one no row names and no process runs in (`git worktree remove`, never `--force`) |

`[M]` **No queue is stored.** The checks re-read the files each time, so a report
that is due stays due until it is committed. Reports are committed at
`REPORTS.<kind>` in `harness-due-core.mjs` (default `docs/harness/reports/<file>`),
never in a gitignored directory: a report nobody can count does not exist for the
next check.
> Origin: 13 preflights and sweeps in two projects caught real problems, each one
> because someone asked; two ran overdue, and one "sweep due" note lived in a
> session's memory only.

`[B]` `harness-due-core.mjs`'s, set in `.agents/harness.json`: `MAIN`, `LOG`,
`FOLLOW_UPS`, `REPORTS` (`null` for a kind the project does not run), `STATE_DIR`,
`PHASE_OF`, `CADENCE`, `OWED_DAYS`, `DIGEST_LINES`, `SPLIT_LINES`, `DISK_MIN_GB`,
`WORKTREE_IDLE_HOURS`, `COMMANDS`, `HARNESS_SHARE_MAX` (0.15).

## Which steps each tier runs

| Step | Trivial | Small | Full |
|---|---|---|---|
| 0 claim | type + tier in the claim line | + Scope block, frozen when stated | + Scope block for Gate 1 |
| 1 ground | — | light: cause or reuse noted in the plan | full: root cause, Impact Analysis, plan check |
| Gate 1 | — | **auto** unless the risk map or the policy is hit | the grant (the gate table) — unit 1 of an approved intake: `intake.mjs --gate1` |
| 2 implement | the session | the session or one executor | one executor per slice |
| 2 per-slice review | — | — | `review-gate.mjs --kind slice`: the second family on a critical slice; a cold slice is `defer` |
| 4 conform | — | against the Scope block, carrying the claim checklist | against plan + Scope block, once; a scoped re-audit only when a fix touches a plan item |
| 5–7 live | if it changes behaviour | **yes — never dropped** | yes |
| 8 review | — | `review-gate.mjs --kind unit --tier small`: the second family's review | `--kind unit --tier full`: one Opus code-reviewer + the adversarial pass (lane B) + triggered specialists + `pr-test-analyzer` (Sonnet) |
| 8 fix rounds | — | `review-gate.mjs --kind fix`; P3s ride along | the same (`gate-design.md`) |
| 8a docs | in the same commit | `docs-drift.mjs`, in the same commit | `docs-drift.mjs`, then a separate sweep |
| 8b record | ledger line | `unit-record.mjs` | `unit-record.mjs` + the deviations |
| 8c claims | — | **skipped; the record is generated**, lane A carries the checklist | with critical code: blocking, the "Done when" **behaviour claims**, Sonnet, one round; without, skipped as Small |
| 8d verify | scoped | FULL once before merge | FULL once before merge |
| Gate 2 | merge when green | merge when green | merge when green, the landing check passed |

`[M]` **At `production: none`** critical code runs Small's column plus the adversarial
pass (`gate-design.md` › Stakes). **A P0 or P1 from review promotes Small to Full**
— the unit then runs the plan check, lane A against a written plan, lane C and the
adversarial pass.
**Hot-small**, once its cap is filled (`gate-design.md`), runs Full's column
without the plan check, lane A and the separate doc sweep; step 8 is `--tier full`.

## The harness lane

`[M]` **A diff of harness paths alone** (`HARNESS` in `review-gate-core.mjs`: the
bindings `.agents/harness.json`, the stubs, the project page; a doc changes no
tier's review) runs Small's column with these changes: step 1 is an impact note; 4
and 8c do not run; 5–7 are `harness bindings --check` and the agent-docs lint, never
FULL; step 8 is `--tier harness`: one cross-family review, the adversarial pass on
round 2, and round 3 drops the change. Gate 1 is the claim line and Gate 2 merge
when green, except that the owner takes both for a diff to a guard (the commit
guard, its hooks, the command guard) or a gate (the `gates` block), a reviewed block
or the rules block — the landing check says `NONE` on those paths (`GUARDS`). A
diff Trivial fits stays Trivial unless it edits one.
> Origin: seven of one install's first eight units were its own harness, each Full.

`[M]` **The harness freeze: no harness unit inside a project**, not even an
upgrade: an upgrade is a host update plus `harness migrate` (`upgrade.md`). The one
exception is a guard or gate broken now: it is fixed inside the product unit it
blocks, as product work. The flip (`foundation.md`) is the foundation stage's own
step. **A harness problem is one line, then back to product:** the project agent
appends `- YYYY-MM-DD | <unit id or none> | <what happened, one sentence> | evidence: <path[:line] or transcript:<session id or file>:<line>> | cost: <n>h or $<n> or none | where: template or bindings`
to `docs/harness/upstream-notes.md`, never a unit, never a card. That file is not a
queue: the weekly harness round runs `harness check` in the skill's own repository,
which builds what passes. No harness self-test and no records-only unit in a
product repository.
> Origin, the v13 week: about half the spend was harness work on the harness.

`[M]` **A fix to the project's own bindings** runs only in idle capacity, inside the
budget: 15% of the spend over the last 7 days' daily notes (`HARNESS_SHARE_MAX`),
one Small item in flight, never a worker lane, never while a product row is ready;
`harness due --claim`'s `WAIT` and `BUDGET` check it. An owner's request runs when asked.

## Batched rows

`[M]` **One unit may carry two or three consecutive Small rows of one phase**,
their dependencies landed or in the batch, none never-auto, critical or behind an
open P or C card; the owner may raise the cap, the runner may not (`segment.md`).
One registry row, branch `<first id>-<last id>-<slug>`, unit id the first row's,
every row on the `Rows:` line and in the Scope block. One slice per row, one step-8
review over the combined diff, one fix round; 8a checks every row's "Done when";
the record's Deliverable cell starts `rows <id>, <id>, <id> —`; Gate 2 shows one
`Demo:` per row. **A row promoted to Full splits the batch:** the rows before it
finish as a smaller batch from their last slice, their `Rows:` line cut to them, and
the promoted row and the rows after it go back to the queue, it as a Full unit of its
own (`segment.md` › Halting).

## Per-step notes

**Step 0a — resume.** `[M]` A held row, an answered parked one (moved back to the
active table first) or an existing unit branch means resume, not start. **The checkout first:** `harness run unit-step --where [<unit>]`; one
candidate, `cd` there; several, ask — never pick by plan file. Read the state file;
the row's `Step` says where the run *thought* it got to — **verify, do not trust the marker.** Restart from the earliest step you cannot
evidence; redoing a step is cheap and never wrong. Commit uncommitted work first,
as its own commit. Never reclaim a row you do not own.

**Step 0 — claim.**
- `[M]` **The due-checks first** (› Due-checks): a missing preflight for the phase
  this row opens, or a `WAIT` or `BUDGET` line, stops the claim before anything is held.
- `[M]` **The host, once a session:** `harness run harness-host`. Its first line
  gives each role's model on this host for the claim line and the switch line, and
  each `HAZARD` line goes to the owner (`gate-design.md` › Model and effort).
- `[M]` **No permission stop, no false ask.** The runtime pre-creates the worktree,
  so a claim never waits on a permission prompt; never ask what a rule here decides.
  > Origin: two installs waited 10 h and 12.9 h on permission prompts in one week.
- `[M]` **State the claim line:** unit, type, tier, whether it touches the risk map's
  critical code or a never-auto category, both gate decisions, the model for each
  role, and on Small the Scope block. The state file's `Never-auto:` line copies the
  categories (`none` when there are none); the land commit's trailer is read from it.
- `[M]` **Decision first.** A change that hangs on a P or C decision nobody has taken
  (an `Owner decides:` follow-up row, an open card) asks it as one card, before
  any step 1 work that depends on it. Until it is answered the claim carries the
  stricter tier; after it, re-tier for what remains. An answer on record is reused.
  > Origin: a one-line guard edit ran Full; the line only applied an owner's choice.
- `[M]` **The lock is also the concurrency guard.** One row per active unit, held
  for the whole run, its `Step` updated at every boundary. The commit guard reads
  it (`commit-guard.md`); in `SCOPE=checkout` the row names its worktree.
- `[M]` **The registry is also a resource lock** where units share machines —
  ports, isolated stacks, migration slots in the same row; `scripts/unit-stack.sh`
  holds live stacks side by side (`commit-guard.md` › The registry).
- `[M]` **The write set is the paths the Scope block names**; compare them against
  every other held or parked row's. Overlap means sequence, not parallelise: the
  claim waits or narrows its paths, or takes the next ready unit instead.
- `[M]` **One unit in flight per session**, plus hotfixes; a parked unit is not in flight.
  Two or more units, each too big for a subagent, with disjoint write sets and ready
  now: suggest worker sessions (`coordinate-sessions`) as one card. Under its
  controller a worker runs its unit to the land commit and stops there; the
  controller runs FULL and the merge.
- `[B]` Branch naming (carrying the task id, or matched by the Branch cell) ·
  worktree convention. **Every kind of unit has a branch form:** plan items carry
  their id; the code half of an approved change request carries the request's id (or runs on
  `change/<slug>`, matched by the Branch cell, when requests carry none);
  a bindings fix and follow-ups no unit owns run on `harness/<slug>`, matched by
  the Branch cell, and that branch is the unit's id in the registry, the log row
  and the merge subject: the cadences and the budget tell harness work from
  product work by it (an older install's `harness-<slug>` ids count as harness work too). Write the generated paths with
  `<unit>` (the id or the slug), never the plan's id shape alone.
- `[M]` **In the foundation stage** (`foundation.md`) the skeleton is the one
  product unit, Full and owner-merged; the flip follows it.
- `[M]` **An owner's own push, rename or commit is a fact:** one decision-log line,
  never a finding, a follow-up or a card. Where a rule binds pushes, this claim
  carries one check row over the pushed range.

**Step 1 — ground, plan mode.**
- `[M]` **Sync both directions.** Behind: pull before branching. **Ahead:** another
  session left unpushed work, and this push would publish it — ask first.
  > Origin: the local mainline was four commits ahead, and no step looked.
- `[M]` Read the follow-ups doc: rows the owner scheduled for this unit are part
  of its requirement. Verify the dependency list before presenting it.
- `[M]` The IA, and the plan check where it runs, as in change mode, in the plan
  document.

**Step 1 — ground, change mode.**
- `[M]` **Investigate.** A bug: no fix without the root cause, decided by Opus or the
  second family's `investigate`, **never by a search agent**, which returns
  locations and quoted evidence only. A feature: read the touched modules, list the
  invariants, reuse patterns. A third-party surface: current vendor docs first;
  measurements in the repo still win.
- `[M]` **Plan + Impact Analysis** (Full): files, functions, data flow, edge cases,
  tests; for every caller, invariant and dependent flow, how it is preserved, with
  function names and line ranges, **found by** (the search that listed them; required
  on an "every" or "no other" claim) and **proof** (its test, or `none`: lane B's
  targets). Small writes `IA: <surface> · readers: <search result>` or `IA: none — no
  shared surface`. The plan opens with the **Scope block**.
- `[M]` **Plan check** (Full, when the approach is open — the row's design
  section or the request names none, or the preflight raised a card on it): the
  blind dual plan (`cross-model.md`), then a plan comparison the session merges. **A
  failed plan is revised, never carried on.** Then its **Drawbacks** and one **plan
  critique** by the other family (`cross-model.md` › The plan critique). An approach
  the documents already fix gets the Impact Analysis only.
- `[M]` **Nobody reads the plan whole.** Grep the section; paste the slice verbatim
  into its brief.

**Gate 1 — one decision sheet.** `[M]` In this order (`scope-guard.md`,
`gate-design.md` › Who decides):

1. **The deliverables**, each with its `Demo:` line — what the owner will be able to
   open, do and see. **A table past the cap splits here** (`gate-design.md` ›
   Milestone size).
2. **The P and C decision cards** — nothing else is asked.
3. **The estimate**: `harness run estimate --log <harness log> --tier <tier>`
   — per unit, p25–p75 for work time, owner wait, Claude % and Codex %, with
   its cohort size, or "no history" — and the second family's weekly meter from its
   ledger. A range from this project's log, never a single number.
4. **Decided** — the T decisions taken, one line each with its reversal cost.
5. **The slicing table**: slice · files · executor · order · gate · expected counts
   · risk · deliverable. Every acceptance criterion maps to a slice, or the table is
   incomplete. Cold slices name the second family's `implement-cold` (or a Sonnet
   builder where the task needs a browser, a service or steering) — never the Opus
   implementer. The owner may change any executor cell in the reply (› Executor
   override).

Under the standing grant Gate 1 goes ahead on its recorded recommendation: the sheet
goes to the digest and the unit goes on. Only a card the grant never covers parks it
(`gate-design.md` › Parking a unit).

`[M]` **Unit 1 of an approved intake runs `harness run intake --gate1 <request>
--state <state file>` first.** `Gate 1: auto — …` skips the sheet, quoted in the
ledger's Gate 1 row; `Gate 1: owner — …` opens the sheet with that line
(`intake.md` › Unit 1's Gate 1).

**Step 2 — implement.**
- `[M]` **An executor per slice, from the risk map** (`gate-design.md`): critical
  slices to the Opus `ecc:implementer` agent, serially, never in parallel; cold slices
  **to the second family first** (`codex-run implement-cold`) while its budget guard
  allows, else to Sonnet builders through `delegate-tasks`; the session may
  implement Small itself. Never-auto, migration and auth slices are Opus only unless
  the owner's override says otherwise (below).
- `[M]` **Executor override.** One field, `executor: codex | opus | sonnet | auto`,
  on a slicing-table row, unit-wide as `executor-default:` in the plan or state
  header, or in the owner's Gate 1 reply (`S3: codex`). Precedence: the owner's
  word, then the risk routing, then the default. Lowering the writer on critical or
  never-auto code is a **C** decision, the owner's only, recorded as a decision row;
  such a slice runs `review-gate.mjs --writer second` (`bounded` for a Sonnet
  override) so an Opus reviewer reads it.
  An override to the second family while its budget guard reserves write kinds
  (`codex-run` exit 4) falls back to Sonnet and says so in the ledger.
- `[M]` **One slice per agent.** A fix round is split by area into several.
  > Origin: one agent handed a whole fix round ran 309 calls, to 368K of context.
- `[M]` **Every brief has a `Traps:` line**: each trap skill whose library or tool
  the slice touches, by name (`Traps: ecc:postgres-traps, ecc:drizzle-traps`; a
  project-local one by path, `vendor-skill.md`; a gate or script slice counts the
  package manager), or `Traps: none`. `--rules-for` finds
  rule files by their `paths:` globs, never a trap skill, and one no brief names
  goes unused.
  > Origin: in one project agents read the trap skills its briefs named 45 times, and
  > the four no brief named once (2026-10-05 to 26).
- `[M]` **After each slice:** read its report and `git diff --stat`, run the drift
  check, then `harness run review-gate --base <slice base> --kind slice
  --writer <role>` (the role that wrote it) and dispatch what it names — for a
  slice under a critical path, the **second family's review** over that slice's
  diff before the next slice builds on it (`codex-run review`); a cold slice,
  whoever wrote it, is `defer`: the unit review covers it. **Never an Opus
  code-reviewer per slice.**
  > Origin, the v12 study: per-slice review found its P1s in stateful money and
  > data-store slices, which are critical, and was mostly clean elsewhere — UI code
  > among it. The review runs in the background while the next
  independent slice starts. A follow-up goes to the same agent while its context is
  small. Update the state file.
- `[M]` **Independent twins run in parallel** — a web and a mobile screen over a
  contract that has already landed, for example — each a cold slice of its own.
- `[M]` **Tests land with their slice**: a bug's regression test fails without the
  fix; a feature's golden path and Impact Analysis edge cases. Prove each with a
  control (`delegate-tasks` control specs): break the protection, paste the red line,
  restore, paste the green line.
- `[M]` A slice runs its targeted tests only — **once per batch of edits**, the
  related tests of every file it touched in one command, not one run per file.
  Executors and reviewers run `harness gates --since <slice base>`, never
  FULL: the command guard refuses it in a subagent (`full-verify-executor`) and
  `run-gates.sh` under `HARNESS_ROLE=executor`, which the wrappers set. The
  session runs a scoped verify after a slice that crossed packages, and the FULL
  verify once, at step 8d — **never once per slice**. Tests a later step adds (a
  doc-sweep test, a parity test) land **before** that FULL run, not after it.
  > Origin: one change request ran the full suite 39 times, 8.4 hours; implementers
  > ran 3,758 single-file test runs (18.6 h) in 14 days (the v4 usage study).
- `[M]` Commit at every meaningful step, naming paths, never `git add -A`.
- `[M]` Mutation runs follow `rules.md` §1.

**Step 4 — conform.** `[M]` Dispatch `ecc:plan-conformance-auditor` with
`model: "sonnet"`, `effort: "high"`. A fix round that introduces a new blocking
finding trips the tripwire (`rules.md` §2). A scoped re-audit only after a fix round that
touches a plan item. Tell it which columns are written at land.

**Steps 5–7.** `[M]` Every validation line follows `rules.md` §1. Live pass: drive
the real surface, including refusal and empty states, and follow one figure across
every surface that states it. Visual: assert against the accessibility tree or a
DOM snapshot; send screenshots to a model that reads images. **The local dev stack
is the agent's** — the project's own `docker compose`, local migrations and seeds,
package installs in the project — and the rest of the host the owner's (the rules block).
A dev server, watcher or worker starts with the host's own background option (Claude Code:
the Bash tool's `run_in_background`), never a shell `&`: once its shell has ended, the leftover
hook reaps an `&` job 10 minutes old unless something in it listens (`npm run dev &` is npm,
whose server is its child) or its command line matches the hook's `KEEP` binding, and a
listening one at 6 hours or once its directory is gone.

**Step 8 — review.**
- `[M]` Run `harness run review-gate --base <merge base> --kind unit --tier
  <tier> --writer <role>` (the role that wrote it; `mixed` when the second family
  wrote part of it, `bounded` when Opus and Sonnet wrote it together) and dispatch
  exactly the reviewers it names, independent ones in **one message**, with `model`
  and `effort` passed on each (`gate-design.md` › Review lineup; lane B's brief in
  `blast-radius-auditor.md`). On Small the adversarial pass with lane B's brief joins
  when the Impact Analysis lists a reader outside the diff. The second family
  unavailable → the fallbacks in `gate-design.md`, `degraded`; a pass it refused
  (`codex-run` exit 5) → that pass on Opus, `refused`.
- `[M]` **Each dispatch gets its own scratch directory**, `.review-work/<name>/`.
  Briefs forbid host-level operations and repository-wide suite runs. A reviewer
  that mutates code to prove a test does it in a worktree of its own, never the
  shared tree (`claim-auditor.md`).
- `[M]` **Hold edits until every reviewer has reported.**
- `[M]` **Reproduce before fixing.** Read the cited line, run the single test or
  probe the endpoint. A finding that does not reproduce is **retracted**, never
  "fixed".
  > Origin: about 6% of claimed gaps in the third project were artefacts, such as
  > another worktree's test run.
- `[M]` **Triage by scope class, then severity**: OUT → filed by the relevance test
  or dropped (`scope-guard.md`) whatever its severity; P3 → rides along on a line
  this round already changes, never a fix round.
- `[M]` **Fix rounds** are bounded by `gate-design.md`, and each fix gets a
  regression test proven to fail without it. One brief per area; fix groups on
  critical code go to Opus; the rest to the second family's `fix-cold` while its
  budget allows, else Sonnet. After the round, `review-gate.mjs --kind fix
  --max-fixed <P> --round <n> --writer <role>` names the re-review, which reads the
  fix diff only; `--writer` is the role that wrote the fix, as for the unit. With
  `--state <the state file>` it reads the ledger's `8 fix rN` rows and refuses a
  `--round` below the highest (exit 2): rounds count on, never restart. Write the
  `8 fix rN` row when round N opens; a state file with no `## Ledger` exits 2. **A
  product unit gets 2 fix rounds;** round 3 is the cut, the unfixed part the next
  ready row, plus one landing-fix loop (`gate-design.md` › Fix rounds); none asks.
  P2s go in one batch round: a round that closed only P2s is `defer`, no
  re-review of its own, on cold code and on critical code from round 3 (the landing
  check reads it). **A new P2 a re-review finds is a follow-up, never a round.**
- `[M]` **The P3 batch**, at `production: live` only, runs once per slice set after
  the fix rounds: one Sonnet fixer (or the second family's `fix-cold`) over every P3
  still IN scope, its targeted tests, no re-review (`review-gate.mjs` says
  `p3-batch`) — except a batch over critical code that Opus did not write, which the
  Opus `code-reviewer` reads. A P3 is never deferred to a later batch.

**Step 8a — docs.**
- `[M]` **The doc sweep**, only when the diff changes a public behaviour, a named
  invariant, a module description or user-visible output. List stale docs with
  `harness run docs-drift --since <merge base>` — a script, not an Opus lane —
  and hand the candidates to a Sonnet runner or the second family's `docs` kind to
  rewrite the stale sections, never append. A change to a rule file updates every
  document that repeats the rule (`rules.md` §1).

**Step 8b — write the record, from the diff.** `[M]` Now — not during the run and
not from memory, and before the FULL verify, so the verify reads the record that
lands. **Generate the fields:** `harness run unit-record --state
<state file> --steps <steps file> --gates <the last scoped verify's output> --cost "$(harness run unit-cost
--line --session <every session id since the start, comma-separated> --since <start>)"` prints commits, diffstat, the gate
SUMMARY line, finding counts by severity and by source, elapsed, each step's time, the ledger and the
draft log row from git, the state file and the steps file, never retyped. `<start>` is the state
file's `Deliverable started:`, else the claim: the row's own window, as for Elapsed
(`log-format.md`). On a Codex host the session ids are its thread ids
(`$CODEX_THREAD_ID`). The git-derived fields
are true by construction; the ledger and findings rows are copied as the session
wrote them.
The session writes only what no command knows: the deviations, the controls
evidence, the `<fill: …>` cells of the log row. **Quote-or-delete** every prose
claim in the record, the state file and the commit messages: it inlines its
evidence or goes; nothing re-audits it. **The record has a byte budget** like the
state file (`scope-guard.md`). The record, the log row and the plan row's status are
committed here, before the verify: the land commit after it holds `RECORDS` paths
only.
> Origin: two tasks took three and five claim-audit rounds; every false claim was
> in the record or a commit message, not the code.

**Step 8c — claim audit.** `[M]` **Full units with critical code only**, before the
FULL verify. Dispatch `ecc:claim-auditor` on the bounded model (`model: "sonnet"`,
`effort: "high"`, `claim-auditor.md`) over the **behaviour claims** of each "Done
when" line — its evidence, the test titles and counts that back it, the `Demo:`
line, the controls. Blocking, **one round**: a `FALSE CLAIMS` is fixed and that
claim's command re-run. A Full unit with no critical code skips it, as Small does.
> Origin, the cost study: 79 of the claim auditor's 105 P1s were about record
> prose, not product code; one install's audits then ran 7 rounds for 35 findings.
> The v11 study: 170 claim-audit runs, 23.5 h, 1 P1; in the v12 window it found 1
> real defect, and a comment fix it asked for after the FULL turned a mainline red.

**Step 8d — the FULL verify.** It runs after 8b and 8c, so the one run reads
what lands.
- `[M]` The **FULL verify** (`context.md`), after the sweep's edits, the record, the
  claim fixes and every test a step added: every gate, one line each, each red
  attributed against the merge base, working tree included. Only the session runs it,
  here and in step 9's re-verify. Admission holds it until the machine has room
  (`machine.md`), and a refusal requeues inside run-gates (97 is not used), so the
  session never re-queues it by hand, with no owner message; a gate past `GATE_TIMEOUT`
  (3600 s) is `FAIL <name> … (timeout after <n>s)`. A FULL red is diagnosed from its
  log before any re-run, and a re-run on the same tree names its changed cause in one
  line. Where the project bound
  `SNAPSHOT_COPY`, it is `harness gates --snapshot` once the unit's work
  is committed: the gates read what lands, and no scratch file or note reaches them.
  `run-gates.sh` reuses an
  all-PASS result for the same tree (`REUSED <tree>`) — and for a tree that differs
  only in docs when the project bound `RUN_GATES_DOCS_ONLY`, which it does only if
  no gate reads those paths; a second agent that starts the same run waits for the
  first. Quote the `REUSED` line as the evidence — never re-run to have a fresh
  one. The key is the working tree's tracked and untracked files plus what
  `RUN_GATES_KEY_EXTRA` names and `NODE_OPTIONS`; ignored inputs (`node_modules`, `.env`) and refs are
  not in it unless named, and worktrees of one repository share the cache.
- `[M]` **Known reds.** `run-gates.sh` keeps, per gate, the failing tests of the
  last FULL run at the mainline's tip (`MAINLINE`, `[B]`) from a clean tree — the
  `run-counted: FAILED <file> :: <test>` lines run-counted prints after its verdict
  — with the commit it ran on; a mainline pass clears them, and a run whose tree
  moved before its last gate records nothing. On a branch whose merge base is that
  commit or older (a record from before the branch point could hide a fix made
  since), a gate whose command is one run-counted call and that exits non-zero
  naming only tests in that record, each in a file the merge base has, the diff and
  the untracked files leave alone and that spells the test's title, prints `KNOWN`
  instead of `FAIL`: it counts as no failure, is never a fix round,
  never a reason to re-run FULL and never cached. Quote the `KNOWN` line in the
  state file; each gets one follow-up row. A failure it cannot name (`FAILED ?`, a
  timeout, a missing count line) stays `FAIL`. **A flake retries once** (`[B]
  RETRY_FLAKY=1`): a gate that failed by its exit status (not a timeout, an instant
  exit or a missing count line), whose command is one run-counted call and whose
  every failing test sits in a file the merge base has, the diff leaves alone and
  that spells its title, runs again, only the failing tests' files when run-counted
  can narrow the command (`run-counted: narrowed to <n> file(s)`), else the whole
  command; a vitest or playwright command with `--shard` is never narrowed. A pass prints `PASS <name> … (flaky: <ids>,
  retried)`, is cached, and appends a line to the flakes register
  (`<git common dir>/run-gates-cache/flakes.jsonl`, shared by the worktrees); a second
  failure is `FAIL`. The daily note turns a test that flaked 3 times in 7 days into one
  follow-up line, never a unit. A FULL red after its retry is diagnosed from its log
  before any re-run, and a flake never goes to `fix-cold`. **No record yet:** when a FULL gate
  fails only on tests in files the diff left alone and nothing printed `KNOWN`, run
  `harness gates --snapshot` once in a checkout at the mainline's tip
  (detached is fine), then the branch's FULL again; branches cut at or before that
  commit reuse the record, and after the next merge a red that persists needs one
  more such run.
  > Origin: 324 FULL runs, 37 hours, for 102 merges; known reds re-run each time.
  > The v12 study: 28 of 179 FULL reds were pre-existing or flaky, and v11's rule,
  > text the session applied by hand, caught few of them.

**Gate 2.** `[M]` Brief: **the deliverable's demo evidence** — its `Demo:` line,
the screenshot, the named tests or the live-walk transcript that shows it ·
**Decided for you** — every T decision row, one line each with its reversal cost ·
the P and C cards still open · verdicts · unresolved findings · diffstat · **cost
against the Gate 1 estimate**: the deliverable's window (the record's Cost line) and the
unit's total since the claim (`unit-cost.mjs`; `--by-step` for where it went) · what is still running · **the step
ledger and its lists** (`context.md`). Never presented while a
review round is outstanding. Decided by merge when green (`gate-design.md`): the
brief goes to the digest; one that waits on the owner parks the unit.

**Step 9 — land.**
- `[M]` **Order:** run the guard → `harness run review-gate --landing <branch>
  --base <mainline>`, its `PASS` line copied into the state file's `Landing:` line →
  land commit **on the unit branch**: the closed state file and the FULL's SUMMARY
  line, `RECORDS` paths only, its message holding the `Landing:` line and the
  trailers `harness run unit-record --state <state file> --trailer` prints
  (`Unit:`, and `Never-auto:` for a never-auto product category; a state file with no
  `Never-auto:` line, or one that names no category, exits 2, so a claim that skipped it
  cannot land silently; the deploy
  list reads them, `gate-design.md` › The deploy list) → release the row → merge with `--no-ff`
  → push by the grant. Releasing after the
  merge cannot work under `SCOPE=repo`: the guard refuses a mainline commit while
  any row is held. The merge hook re-runs the landing check on the merge's result
  (`commit-guard.md`).
- `[M]` **Re-verify if the mainline moved** since step 8d's verify, before an
  auto-merge, on the merged tree: when the mainline's delta touches none of the
  unit's changed paths, `harness gates --since <the unit's verified
  commit>`, which runs every `always` gate and promotes itself to FULL when a delta
  path lies outside `SCOPED_PATHS` (the lockfile, the manifests, the build and test
  config); otherwise FULL. `run-gates.sh` reuses the step 8d result when the tree is
  unchanged but for `RECORDS`, so an unmoved mainline costs nothing. Never re-run
  after a merge whose tree equals the verified tip. A merge-time suite in the merge
  hook calls `run-gates.sh`, which prints `REUSED`; **CI never blocks the next local
  merge**, and a CI red becomes a fix unit.
- `[M]` **A Missed that comes after the land** — the merge policy merged, and the
  owner spoke later — goes in a commit of its own that edits that row: on the
  mainline where the guard allows it, else on the branch of the unit in flight
  (under `SCOPE=repo` the guard refuses a mainline commit while any row is held).
  Until it is committed the row has no date, and the daily note says so
  (`learning.md`).
- `[M]` **Every action idempotent.** A resumed run reaches land twice.
- `[M]` Write the merge message to a file, its subject `Merge <branch>: <title>`;
  `git merge` does not read stdin.
- `[M]` **A `NONE` landing parks the unit** (a `GUARDS` diff, an unknown host, or a
  path the check cannot look up),
  its merge asked in chat at the end of the run (› Shape: asks are the run's last
  action); the close announces the next unit in the runner's order. A guard's `NONE`
  that names critical paths no review read runs the second family's adversarial pass
  over them first, with the `--base` the line names, so the owner's merge follows a read.

**Step 10 — teardown.** `[M]` Long commands ran in the background, awaited by
their completion notice, never a sleep loop, each recorded at its start — also with
`node ~/.agents/harness/machine-sweep/machine-sweep.mjs --record <pid>` where the
machine sweep is installed (`machine.md`).
**What is still running comes from commands, never memory:** the host's task list,
`harness run codex-run --status` (or `claude-run`), `machine-sweep.mjs --status`; a live
run is never relaunched, a dead one's partial writes are checked first.
Stop everything started, by recorded PID only (a unit stack with
`bash scripts/unit-stack.sh down`), and
confirm nothing still listens on the claimed ports. A browser session the unit
opened (the browser automation tool's session or daemon) is closed the same way.
A library that behaved contrary to its documentation is one upstream note
(`vendor-skill.md`). Close out the follow-ups doc (`scope-guard.md`), then the
no-hand-off close above.

`[B]` Validation commands · reviewer routing · plan path and column names · the
version or release step · where artifacts live.

## The implementer agent

`[M]` **A plugin agent, `ecc:implementer`** (Codex: `implementer`; the auditors in
`gate-design.md` › Review lineup). No install writes its own agent file; the agent
reads the project's facts from `.agents/harness.json`, `AGENTS.md` and the project
page. Frontmatter: `model: opus`, `effort: high`, `tools: Read, Edit, Write, Grep, Glob,
Bash`, `autoCompactWindow: 250000` — a backstop; the slice keeps it small
(`context.md` › The window, the gate wait and the base). The frontmatter window only
lowers: it applies when 250000 is below the window the subagent inherits; it needs
Claude Code v2.1.296 or later and a plain integer (`250000`, not `250k`).
Dispatched with `model` and `effort` passed explicitly — `"sonnet"` for a cold
slice. It carries the **Tool discipline** section verbatim (`context.md`) and says:

- work only in the worktree the brief names, by absolute path;
- read `AGENTS.md`, every rule file the brief lists (`--rules-for`) and every trap
  skill on its `Traps:` line;
- **follow the slice literally**; on divergence from what the slice assumes, stop,
  change nothing further, and report it;
- run only the targeted tests and the type check of what it touched, once per batch
  of edits; never the whole suite; never weaken a failing test;
- commit the slice in the project's own message style (read from `git log`, `[B]`);
  never push, merge, rebase or touch another branch; start no servers or watchers;
- a defect outside the slice is reported with a proposed scope class, never fixed;
- write the report to the path the brief gives — commits, files, each command with
  its result line quoted, deviations, divergence, open questions — and return a
  summary of at most fifteen lines.

`[M]` **Never a general-purpose agent for implement or fix work** — its cold prefix
was measured at about twice the implementer's.

## Working from a change request

`[M]` **A change request or milestone document is the plan — never regenerate
it.** Re-verify it against the mainline first (citations, linked follow-ups, what
already shipped): requests go stale both ways. Its impact section is step 1's
Impact Analysis — verify and extend it, never derive a parallel list.

`[M]` **The steps run per milestone**, not per request. A risky milestone lands
alone; split pure moves from interface changes. `[B]` A milestone cap — it
starts at 15 slices or 10k changed production lines and the log moves it
(`gate-design.md` › Milestone size).

`[M]` Close out in the document itself: the milestone row marked shipped with scope
corrections, wrong claims struck through in place.

`[M]` **No request yet → the Intake type** (`intake.md`): the request is drafted in the
project's own shape with every P and C decision on one owner sheet, before unit 1.

`[M]` **A request against the specification** — documents the owner decides — is
the owner's. A unit that finds a gap may *draft* a new request in the shape the
project already uses and commit it on its branch; it never edits the specification
or an existing request, and it stops if the gap blocks it. Once the owner approves
one, its code half runs as a unit with the request's id, or on `change/<slug>` when
requests carry none.

## What is *not* in the sequence, deliberately

`[M]` No step decides whether the work is *right* — only whether it matches the
plan, runs, survives review, reaches its readers, and says only true things about
itself. Product judgment stays at the gates.

`[M]` **No invented stop:** a controller stops only where this skill's rules or the
owner's say so.
> Origin: on 2026-11-23 a controller would not start product while harness work was open.
