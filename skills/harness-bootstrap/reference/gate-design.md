# Reference: designing the gates, the tiers and the models

**`[M]` mechanism · `[B]` binding**

## The two gates

`[M]` **Gate 1 — approve the plan**, as one decision sheet (`scope-guard.md`),
before implementation.
`[M]` **Gate 2 — approve the merge**, after every review round returns and the
claim audit has run.

`[M]` Everything between them flows without stopping. **Under the standing grant
(› The standing grant) both gates are the run's:** Gate 1 goes ahead on its
recorded recommendation, its sheet posted to the digest; Gate 2 is merge when
green. The owner is asked only for a blocking card.

`[M]` **Outside the grant, an unanswered question is park-and-carry, never
consent.** Record it in the registry `Step` and the state file, and pick it up
when the owner answers.

## Who decides — four classes, one owner question format

`[M]` **Ask the owner only what only the owner can decide.** Every decision the run
meets gets exactly one class, written in its decision row (`scope-guard.md`):

| Class | What it is | What happens |
|---|---|---|
| **P** — product | scope, behaviour a user sees, copy, naming, price, visual identity, what ships when | a decision card; the grant takes a reversible one's recommendation |
| **C** — confirmation | a one-way door (data that cannot be restored, a store build, a durable public name, a production write), a contradiction of the specification, a framework, vendor or platform choice, a never-auto decision, spend above the Gate 1 estimate | a decision card; the one-way doors and never-auto items always ask |
| **T** — technical | recoverable and product-neutral: a timeout, a limit, an index, a test layout, an internal name, a retry window, which model runs a slice | **the session decides**, writes the row (`By: agent`, why, rejected alternative, reversal cost), and lists it in the Gate 2 brief under **Decided for you** — the owner may reverse any of them there |
| **H** — process | approve a step, another review round, a tripwire that a rule already answers, "summary now or later", "did the harness miss anything" | **never a question** — the rule decides (Owner stops, below) and the ledger records it |

`[M]` **The test is recoverability and product-neutrality, not "is it technical".**
A technical choice whose reversal is a migration, a re-issued credential or a
customer-visible change is **C**, and its card says so. Unsure between T and C →
**C**; a reversible C card is the grant's (recommendation taken, `By: grant`, reversal
cost written), and only a one-way door, a never-auto item or an `owner-fact` asks.

`[M]` **Never a card: decided, and logged as `DEC … By: grant` in the digest.** Copy
and labels within the glossary; UI preferences inside the design system; ordering and
internal names; demo-data defaults; deleting a merged branch; re-running a flaky gate;
which reviewer runs; read-only queries against a dev database. **Still asks:** money
policy, production, a security residual, anything irreversible, a fact only the owner
knows, and scope. A project rule that sends one of the reversible kinds to the owner
holds only where a decision row of the owner's names it.

`[M]` **A card is asked at most twice.** Left unanswered after the second ask, it is
`OWED`: its unit stays parked, the digest carries it once a day (`harness due`'s
`INBOX` and `OWED` lines), and the end line stops re-listing it.
> Origin, the v12 study (5 installs, 54 h): about 90 of 169 controller stops were
> questions the agent could have answered itself, and one unanswered card was listed
> 11 times.

`[M]` **A decision card** — one per P or C decision, never a bare question:

```
<id> · <class> · <card kind> · <one-line question>
Recommend: <option> — <why, one line>
  A <option> — pros · cons · reversal cost · data (a count, a measured number, a cited line)
  B <option> — …
Adds process: none | <round, unit, lane or follow-up> — closes <P0/P1 id or never-auto item>
Default if unanswered: <option> (park-and-carry: work that depends on it waits)
```

`[M]` **The card kind** is the session's, from a fixed list: `code` (tier, scope,
design or landing, decided from the repo and the specs), `taste` (names, copy,
colours), `owner-fact` (needs what only the owner holds: a host, an account, a
date, a business rule, a plan), `never-auto` (› The standing grant).

`[M]` **What `Recommend:` may be:** the option that lands the deliverable soonest
among those that leave no P0 or P1 open. An option that adds process is the
recommendation only when its `Adds process:` line names the P0, the P1 or the
never-auto item it closes; otherwise it is listed, never recommended.

> Origin, the v4 usage study (10–25 Oct, three projects): 373 owner questions —
> 51% process, 30% technical, 10% product, 9% genuine confirmation; the owner took
> the recommended option 89% of the time and overrode 2 defaults in total; 121 hours
> of owner wait. A sheet nobody reads is not a review.
> Origin, the v10 study (12 installs, five weeks): 728 of 1,983 owner touches were
> bare go-aheads, behind 403 capped hours of wait; one recommended answer declined
> the grant, and "one more round" was recommended three times on one unit.

`[M]` **Measure on real data before recommending.** A card that proposes a validation
rule or a data constraint counts it against real data (a fixture sample, or a read-only
dev or copy database) and quotes the count in its options' data cells.
> Origin, the v12 study: a reference rail approved on its recommendation refused 22 of
> 39 real references.

`[M]` **A blocking card goes out as text in the day's owner window** (› Owner
stops), with a `PushNotification` where the host has one, and its unit parks (›
Parking a unit): each open card becomes a `Q-n` row in the state file's decision
log, the answer comes back as text, and the `Q-n` rows become `DEC` rows. Never
with a `/clear` offer (`context.md` › No hand-off).

## Parking a unit — the gate inbox

`[M]` **A wait over 15 minutes parks its unit, and the run claims the next ready
product row.** The wait is a blocking or `owner-fact` card, a gate the grant does
not cover, host admission, a quota, a lock another unit holds, or a tripwire that
tripped again with a never-auto way forward:

1. write the brief and any open cards to the state file — the cards as `Q-n` rows
   in the decision log, the header line `Parked: <gate or wait> <ISO time>` — and
   commit it on the unit branch;
2. stop what the unit started (`runner.md` › Step 10), since a parked row holds no
   `Resources` slot, and move its row from the registry's active table to its
   parked table, below.
   A held row would block every other unit's merge under `SCOPE=repo`
   (`commit-guard.md` › Land order); the guard reads the active table only;
3. post an owner gate as text with its cards in full, and a `PushNotification`
   where the host has one;
4. start the next ready product row whose write set overlaps no held or parked
   unit's (`runner.md` › Shape). **The parked unit resumes when its wait clears.**
   With no other row ready, one product card asks the owner for scope; then end the
   turn on `WAITING ON OWNER —` and the inbox.
> Origin, the v13 week: a median product unit spent 50–80% of its wall time waiting
> in place.

A landing the check sends to the owner parks with its merge line ready for the
owner window (› Owner stops); a push the grant does not cover waits in the state
line (`WAITING ON OWNER — push <mainline>, <n> commits`).

```markdown
<!-- harness:parked -->
| Unit | Gate | Parked (UTC) | Branch | Worktree | Cards |
|---|---|---|---|---|---|
<!-- /harness:parked -->
```

`[M]` **The inbox is a command's output, never memory:** `harness due` prints
one `INBOX` line per parked row, and the session-resume hook puts them into every new
or compacted context (`context.md`).

`[M]` **Answers come in one message, for any number of units.** Each answer goes
into its unit's Cards cell (`answered: Q-1 <answer> · …`; the registry is
untracked, so no commit). The unit stays parked while another is in flight — one
unit in flight — and is the next one claimed (`runner.md` › Shape): back to the
active table, its `Q-n` rows become `DEC` rows, the span from its `Parked:` line to
the answer is added to `Owner wait:`, the `Parked:` line goes, and it resumes
through step 0a. A card left unanswered keeps its unit parked: park-and-carry, never
consent.
> Origin, the v8 session study (2026-10-23 to 11-06, 127 sessions, 10 installs):
> owner wait per unit exceeded work per unit in two of three measured repositories
> (1h57m against 1h44m, 8h27m against 1h01m), because a Full gate stopped the whole
> run; at least 9 `/clear`s re-opened a unit only to hand it one answer.

## The intake sheet — Gate 1 ahead of time

`[M]` **An idea with no request is drafted into one first** (`intake.md`), and the
owner answers it on one sheet before unit 1 is claimed: the deliverables with their
`Demo:` lines, every P and C card, the never-auto and risk-map hits with the tier
they set, the estimate, unit 1's Scope block, the queue, and *Decided*. It goes out
as text.

`[M]` **That sheet is unit 1's Gate 1.** The `Approved:` line it leaves in the
request names the unit, the tier, and the shas of the Scope block and of the whole
request the owner saw; at unit 1's Gate 1, `harness run intake --gate1`
compares them with the claim. Unchanged → auto, its line in the ledger. Anything else — another unit, a re-tier,
an edited Scope block, a request edited after its approval, a default in place of
the owner's answer — re-opens Gate 1 as an ordinary sheet. Later units' Gate 1s run
as usual; the cards the intake answered are decision rows, never asked again.

## Tiers — decided at claim, after the task type

`[M]` For a Code unit (`runner.md` › Task type first), state the tier in the claim
line, naming the Full condition it meets. **Unsure whether a named Full condition
holds → Full at `production: live`, Small plus the adversarial pass at `none`; no
condition named → Small.**

| Tier | Test |
|---|---|
| **Trivial** | a typo, a comment, a one-line config value, a rename with no semantic change; **a dependency bump** — a manifest and lockfile version change, no code — which keeps its `Never-auto:` trailer for the deploy list |
| **Small** | a local change outside critical code, no never-auto category, no new dependency, no shared contract |
| **Full** | critical code, a never-auto category, critical code in more than one module, a new external dependency the specs do not name or that is not exact-pinned with a lockfile, a shared contract or schema, a migration, or, at `production: live`, a path no gate covers yet (the coverage map, SKILL.md Phase A) |
| **Harness** | a diff of harness paths only (`HARNESS` in `review-gate-core.mjs`): the harness lane (`runner.md`) |
| *Hot-small* | `[B]` **empty slot, earned** — see below |

> Origin, the v13 week: one dependency bump wrote 3,528 record lines.

`[M]` **`--tier trivial` gives `skip` only for two diffs:** (a) a non-empty list of
`TRIVIAL` manifests and lockfiles, each adding at least one line, none critical, a
guard or binary (a dependency bump), or (b) one production file of at most 2 changed
lines that adds one and is not a test, critical, a guard, an instruction file, a
harness path or binary. Anything else is reviewed as small and names why (`not trivial
(<path>): reviewed as small; …`, or `not trivial (no reviewed path): …` for an empty
list); a fix or a docs-only change at tier trivial routes exactly as small. A pure
deletion is never trivial.

`[M]` **Tier by diff, not by path.** A diff that only adds tests or docs under a
critical path, with no line of a test deleted or edited, is Small;
`review-gate.mjs` reads the numstat and routes it as cold. A test edit that
weakens a control stays critical. A large row splits; size alone never makes it Full.

`[M]` **Taste is a card, not a tier.** Copy, naming and visual identity are a P card
at Gate 1 and the owner's demo at Gate 2; they do not make a unit Full.
> Origin: a documents-only prototype with fictional data classified about half of
> its 115 rows Full on "more than one module", "taste" and "unsure", though every
> error in them could be corrected forward (classified).

`[M]` **One scale for both modes.** Plan mode's former Standard track is Small; its
Full track is Full. The steps each tier runs are in `runner.md`.

> Origin: over 22 tasks the origin harness found 9 CRITICAL and ~75 HIGH, and
> conformance came back CLEAN on CRITICAL-bearing code nine consecutive times — the
> case *for* the machinery. But elapsed rose from 22–32 minutes to 424 on a medium
> task returning one HIGH, because every task ran the same pipeline. Tiers put the
> cost where the risk is. **Small is not unreviewed** — it drops duplication, not
> checks.

`[M]` **Hot-small** is a tier one project earned for small changes inside critical
code: a line cap measured with `git diff --numstat` (tests excluded), one module,
no schema or auth. It keeps the Opus writer and reviewer, the second family's
review, lanes B and C and the adversarial pass, and drops the plan check, lane A and
the separate doc sweep. A P1 promotes it to Full. **Ship it empty:** the line cap
is a number that project earned. Fill the slot when the log shows the case — five
or more critical-code units under some size that ran Full and found nothing the
cheaper path would have missed; the rule audit looks (`learning.md`). Once
filled, it runs as written: the runner's Full column without those three steps,
step 8 as `review-gate.mjs --tier full`.

`[M]` **Re-tier at both gates.** A re-tier into a never-auto category asks (› Who
decides) and discards the reviews already run.

## Stakes — process scaled to what is live

`[B]` The policy block's `Stakes:` line carries **`production: none | live`**,
with its evidence: a deploy that ran, a production environment in use, real users,
real data. `live` means a real user or real data can reach the code; a staging
server holding real data is `live`. Changing the value is a C card, never-auto.
`review-gate.mjs` reads it from `AGENTS.md`; unbound, it routes as `live` and says so.

| | `production: none` | `production: live` |
|---|---|---|
| Critical code | the Small lineup plus the second family's adversarial pass (`--critical`) | the Full lineup |
| Opus `code-reviewer` | — | once per unit, critical code only |
| Claim audit | — | behaviour claims, one round |
| Specialists | `security-reviewer` on its trigger; `database-reviewer` on a migration | the same, plus `silent-failure-hunter` on money, webhooks and notifications |

> Origin, the v10 study: at `none` the Opus lanes found 13 of 59 unique P0/P1 for
> $1,037 in 14 days, while the cross-family review found 68 at no Claude cost. The
> escaped-defect proxy (`learning.md`) watches what `none` gives up.

## Review lineup — what each tier runs

`[M]` The review is **risk-proportional**: scripts first, the second family where it
finds the most for the least, Opus once per unit where a miss cannot be corrected
forward. `review-gate.mjs` names the reviewers for each review point; the session
dispatches what it names, with `model` and `effort` passed. The agents are plugin
agents, `ecc:implementer`, `ecc:plan-conformance-auditor` (lane A),
`ecc:blast-radius-auditor` (B), `ecc:claim-auditor` (C) and `ecc:crosscheck-auditor`
(Codex: no `ecc:`); no install writes its own agent file.

| Layer | When | Reviews |
|---|---|---|
| **0 · Scripts** (no model) | every change | the commit guard, the gates (`run-gates.sh`), `review-gate.mjs`, `docs-drift.mjs` (step 8a), `unit-record.mjs` (step 8b) |
| **Small** | cold or standard code, most units | the **second family's review** over the unit diff — no Opus reviewer. Lane B's change surface rides in an `adversarial` pass when a reader sits outside the diff (`blast-radius-auditor.md`). A Small unit the second family wrote gets the Opus `code-reviewer` instead, as critical code it wrote does per slice (`review-gate.mjs`). Lane A against the Scope block, carrying the claim checklist (`conformance-auditor.md`); no claim audit. |
| **Full** | critical code, a never-auto category, a contract, a migration | **per slice, critical slices only:** the second family's review; a cold slice is `defer`, read by the unit review. **Step 8, once over the unit diff:** one Opus `code-reviewer` (the language and simplicity lenses are in its brief) · the second family's **adversarial pass**, carrying lane B's change surface · each **triggered specialist** (below) · `pr-test-analyzer` on Sonnet when tests changed. Then lane A once, and the claim audit over **behaviour claims**. At `production: none`, the column of › Stakes instead |
| **Harness lane** | harness paths only | one cross-family review over the diff (`--tier harness`); no lane A, no claim audit |
| **Fix rounds** | after any fix | `review-gate.mjs --kind fix` (above) |

> Origin, the cost study (14 days, 1,094 review runs, 2,961 ledger findings): the
> second family found 43% of all valid P0/P1 at no Claude cost; the per-slice Opus
> code-reviewer found none in a 50-slice milestone; a generic language reviewer, a
> separate blast-radius auditor and an Opus docs lane found 1, 0 and 3 unique P0/P1
> between them. Security (on its trigger), claim audits and plan conformance were the
> cheapest per unique P0/P1 and stay. **Track it:** the log's *Yield by source*
> (`log-format.md`) says which source to drop or restore next.

`[M]` **The simplicity lens, once per family, Full only.** The plan critique asks
the second family for the simplest plan that meets "Done when" (`cross-model.md`);
the Opus `code-reviewer`'s brief asks the same of the diff. Each names a component
"Done when" does not need: an abstraction with one caller, an option nobody sets, a
generic layer, a new dependency, a helper that already exists (cited). A `simpler`
finding is P2 when the excess adds a public surface, a dependency or a config key,
else P3; its fix deletes or inlines. **One shape is always `simpler`:** a heuristic
that must list every form it catches, such as a text-search wiring detector or a
regex reader of config files; the fix is a hand list plus a duty on the unit that
changes what it lists. At fix-round triage, findings that only teach such a
heuristic one more form wait on that question; they are not fixed one by one. At
the plan merge, at equal merit, the smaller plan wins. Hot-small runs no plan
check, so only its step 8 `code-reviewer` carries the lens. Small and Trivial run
none: the second family's `review` takes no brief, and a session checking its own
diff is self-evaluation (› Do not adopt).
> Origin: a unit meant to make a one-line change cheaper built 563 lines, 427 of
> them a text-search detector's test; its plan check added 9 required changes and
> its review 12 IN findings, most of them one more form for the detector.

`[M]` **What `review-gate.mjs` names, and what the session dispatches.** The names
and the words of its reasons are Claude Code's: on another host, Opus is that host's
main model, Sonnet its bounded model, and the second family its own (› Model and
effort). `second-family-review` → the second family's wrapper with `review`:
`codex-run.mjs` on Claude Code and ZCode (`claude-run.mjs` on ZCode when Codex is
out), `claude-run.mjs` on Codex; `second-family-adversarial` → the same wrapper with
`adversarial --prompt <brief>` (`--critical` on critical code);
`opus-code-reviewer` → the `code-reviewer` agent on the main model (the gate never
names a bounded-model reviewer: that one runs only as the fallback below); `opus-adversarial` → the `blast-radius-auditor` on the main
model with the adversarial brief (over a fix the second family wrote); every
other name → the agent of that name (`pr-test-analyzer` on the
bounded model). Each dispatch passes `model` and `effort: "high"`. Its decisions
`adversarial`, `cut` and `drop` are in › Fix rounds; none asks the owner.

`[M]` **The unit review runs exactly what `review-gate.mjs` names, nothing more.** An
agent whose description says "MUST BE USED" (a language reviewer, a code reviewer)
never adds a reviewer; the blind second plan (`plan-blind`) runs on Full only, never
on Small; lanes A and C never run on a test-only diff; and bookkeeping never triggers
a landing re-review: a change to a `RECORDS` path (the state and steps files) leaves
every review row standing (`run-gates.sh`, `codex-run-core.mjs`).
> Origin, the v12 study: the reviewer fan-out beyond the gate's lineup, `plan-blind`
> on small units, lanes A and C and the landing re-reviews found about 0 P0/P1; one
> install's 5 landing re-reviews came from state commits, a missing `--base` and 3
> test lines.

`[M]` **What the gate reviews.** Production files, tests, and the harness's
instruction files (`INSTRUCTIONS` in the core's `[B]` block); only a diff of docs
alone is skipped. A test or an instruction file under a critical path is critical,
so a unit that changes one is reviewed at Full whatever `--tier` says: a weakened
test is a weakened control. Tests only added, nothing deleted, route as cold (›
Tiers). `--tier harness` over harness paths only: one cross-family review, the
adversarial pass on round 2, and round 3 drops the change.

`[M]` **When the second family is unavailable** (quota, login, outage — never block
the unit, `cross-model.md`): per-slice review becomes a Sonnet `code-reviewer` on
cold code and an Opus one on critical code, the one place a Sonnet reviewer runs;
the adversarial pass becomes an Opus adversarial brief, plus the Opus
`blast-radius-auditor` only when the Impact Analysis lists a reader outside the
diff; every row is `degraded`.
> Origin, the v12 study of 14 installs: the Sonnet reviewer, the database reviewer
> and the Opus blast-radius auditor found 0, 0 and 2 P0/P1 in 67 runs between them;
> the Opus reviewer found 22 in 205.

## Milestone size — deliverables, split before they outgrow a context

`[M]` **Gate 1 cuts a unit into deliverables** — each one something the owner can
open, use or run, with a **`Demo:` line**: what to open, what to do, what to expect
(`Demo: /settings/plans as a Gratis tenant → staff 3 shows "paused" → resume after
upgrade`). A deliverable holds one or more slices; **inside it the slices stay
technical** — disjoint file sets, contract first, twins in parallel. A unit too small
to split is one deliverable.

`[M]` **One deliverable at a time.** Each has its own slicing table,
its own step 8 over its own diff, its own Gate 2 with the demo evidence (a
screenshot, the named tests, the live-walk transcript); the state file keeps only
the current deliverable, and closed ones move to the decision log and the follow-ups
doc. The next deliverable starts from the state file, not the chat: past the warning
figure its reading goes to subagents (`context.md`).
> Origin, the v4 usage study: slices already ran in fresh sub-agents; the
> coordinator was the polluted context (207K tokens on average, 78 full rebuilds),
> and slices were cut by layer — contract, mock, shell, labels — so the owner saw
> nothing until the unit's Gate 2.
> Origin, the cost study: one milestone of 59.6k lines and 50 slices ran in one main
> session — 20 compactions, a 211K average context and a 493 KB state file.

`[B]` The cap per deliverable — **start at 15 slices or 10k changed production
lines** (tests excluded, `git diff --numstat`), whichever comes first, and let the
log move it. It goes in the `earned` block with the other slots, and
`harness-due.mjs` binds the line cap: past it, it prints `SPLIT <unit>`. The green
slices merge, flag-off where unfinished, and the rest is the next unit.
> Origin, the v10 study: one unit ran 22 review rounds and never merged; another
> ran 5 fix rounds with 6 owner questions.

## The gate table

`[B]` Rows key on the **risk map** and the **never-auto policy** from Phase B
(`policy-derivation.md`), plus whatever per-task risk signal a plan already has.
Never impose a column the project does not have.

`[M]` Rows that are mechanism regardless of project:

| Condition | Gate 1 | Gate 2 |
|---|---|---|
| Never by the grant (› The standing grant: production, credentials, unrestorable data, spend, a public name, a contradiction) | ask | ask, **never auto** |
| Never-auto product category (money, a stored-data format, a dependency, a shared contract, a migration) | ask only with an open P, C or `owner-fact` card; with none, the grant, its plan to the digest | merge when green, the landing check passed; its `Never-auto:` trailer puts it on the deploy list (› The deploy list) |
| Critical code (risk map) | the grant — the claim line, the sheet to the digest | merge when green, the landing check passed |
| Small, nothing else hit | auto — the Scope block, stated in the claim line | by the merge policy |
| Conformance reports a blocking gap | — | never auto |
| An unresolved P0 or P1 | — | never auto |
| Claim auditor reports `FALSE CLAIMS` (Full), a failed claim not yet fixed or deleted with its re-run pasted | — | never auto |
| Any invariant or contract check failing | — | **stop.** Never modify the check to pass |
| Fix rounds spent, or a tripwire (`rules.md` §2) | — | the cut (› Fix rounds), or the tripwire's one redesign; park only when it trips again with a never-auto way forward |
| **Owner taste** — identity, copy, naming | a `taste` card, by the grant unless `ASK` lists `taste` | the demo goes to the digest |
| A re-tier during the run | a T row; into a never-auto category, as its row | at the new tier |
| The foundation stage (`foundation.md`) — the skeleton, then the flip | the grant | ask, **never auto**: no gate counts a product test yet |
| Harness lane: a diff to a guard, a gate, a reviewed block or the rules block | ask | ask, **never auto**: the landing check says `NONE` (`GUARDS`) |
| Harness lane, nothing else hit | auto — the claim line | by the merge policy |
| `grant-without-machine-gates` (`harness-status.js`) | the grant | Small only; the first unit recommended adds the gate |
| A batch of rows (`runner.md` › Batched rows) | auto — the claim line and every row's Done when | by the merge policy, one `Demo:` per row |
| **Unit 1 of an approved intake**, `intake.mjs --gate1` saying `auto` | auto — its sheet asked ahead of time: its `Never-auto:` and `Risk map:` lines and its cards answer the Gate 1 ask of every row above they cover | by the merge policy; every row above still applies |

`[M]` **The project's own rules tighten these rows, never loosen them.** A document
that requires every change reviewed by another agent puts a reviewer on Trivial too;
one that requires a human on every merge removes the Small auto-merge.

`[M]` **A gate that reads another gate's output runs that gate first, on the same
line** — a schema test reading an emitted file runs the emit before it, or a failed
emit leaves it passing on a stale file.

`[M]` **An ambiguous gate row resolves to `ask`** — and the ask carries only the
unit's P and C cards, its deliverables and its estimate (`runner.md` › Gate 1);
T decisions ride along as a list, never as questions. Auto-approval requires a clean **reviewer**
result, not only a clean conformance verdict. **An override is scoped:** write in
one line what it covers; new findings re-arm the stop.

## The merge policy

`[B]` Derived in Phase B with the policy, behind the same `DRAFT` line. The
generated default is one rule for every tier, **merge when green**: a unit merges
locally on its own when

- this round's FULL verify shows every gate PASS or `KNOWN` (`runner.md` › Step 8d),
  every step the tier requires is `ran` in the ledger, and the run re-verified if the
  mainline moved since;
- no P0 or P1 is open, conformance has no blocking gap, and every behaviour claim
  the audit failed is fixed or deleted, its re-run pasted (`claim-auditor.md`);
- **the landing check passed** (`review-gate.mjs --landing`, `runner.md` › Step 9):
  on `RE-REVIEW` the delta it names gets the second family's adversarial pass, with
  the `--base <from>` the line names so its row records what it read from, and the
  check runs again; on `NONE` the owner merges, with the owner key. The merge hook
  re-runs it on the merge's result (`commit-guard.md`);
- at `production: live`, nothing is `degraded` and the diff touches no path the
  coverage map leaves uncovered.

**The owner merges** a diff to a guard, a gate, a reviewed block or the rules block:
`GUARDS` (review-gate-core's binding in `.agents/harness.json`) names their paths, and
the landing check says `NONE` on them, so no agent judges its own edit.
`review-gate.mjs --landing` judges with every binding as the base commit binds it
(`CRITICAL`, `GUARDS`, `NON_PRODUCTION`, `TESTS`, `INSTRUCTIONS` and the rest), never
the branch's or the caller's (`HARNESS_BINDINGS` and `HARNESS_BINDINGS_REF` are ignored
for a landing); it reads the base's `.agents/harness.json` through its own git, with
replace refs and grafts off, and `.agents/harness.json` itself is always a guard, so a
branch never loosens its own gate. A base with no bindings file (a v13 install) takes
every template default; a file at the base it cannot read (a symlink, a directory, a
submodule, a git failure, bindings that do not parse) is exit 2, never the defaults. **A critical path no review read
is `RE-REVIEW`, never `NONE`:** the second family's adversarial pass reads it where
the owner's click used to stand in, from the latest review row's tree that holds
reviewed content for it, else from the base. `NONE` is left for a guard path, an
unknown host (it counts no review rows) and a path the check cannot look up. A
guard's `NONE` beside critical paths no review read names them, and the owner merges
after the second family's adversarial pass over them. The merge is asked in chat first
(`commit-guard.md` › The owner key). **A never-auto product category merges by this
policy on PASS:** its land commit carries a `Never-auto: <category>` trailer
(`unit-record.mjs --trailer`), and the owner reads it at the deploy (› The deploy
list). **Push** follows the grant; where `Push deploys: yes`, the push is the
owner's Ops step, one owner key.

> Origin, the v10 study: the one real gap the harness reported in itself was an edit
> to critical code after its last review reaching the mainline unread; guards had
> been bypassed in five installs where the rule lived only in prose.
> Origin, the v12 study: about 60 owner-key dialogs froze controllers for about 1,800
> minutes; about 1 in 6 protected a harness file, and every Gate 1 answer in the
> window took the recommendation.

## The deploy list — the owner's checkpoint

`[M]` **The owner reads never-auto product code once per deploy, not once per
merge.** `harness run deploy-list <live-sha> [<sha>]` lists every land commit in
`<live>..<sha>` carrying a `Never-auto:` trailer, on the merge or on the unit
branch's own commits (the land commit sits there): the unit, the category, the
landing line, its review rows (kind, reviewer, P0/P1 count) and whether a post-merge
audit read it. `-` as `<live>` (no production yet) lists everything since the root;
a `<live>` that is not an ancestor of `<sha>` exits 2. What it cannot read cleanly is
a `WARN` line, never a silent miss: a `Never-auto:` line outside a trailer block (a
bullet, bold or quote prefix too), a value that names no category, a log record that
did not parse, and a land that is not a merge (its critical paths then cover that
commit only). A unit's categories are the union over its commits; a squash message's
indented trailers are read, and commits already in `<live>` are left out. The deploy runbook runs it before the deploy approval. A
list that is not empty gets one second-family adversarial pass over the combined
diff of its critical paths (`<live>..<sha>`), and the owner approves the deploy with
both in front of them.
> Origin, the v12 study: a post-merge audit over several units found two defects
> that per-unit review had missed.

`[M]` **Something users can see every week:** a deploy, a store release or a demo
(`runner.md` › Shape). When none is possible, the daily note says why.

## The standing grant

`[B]` **Phase B writes the grant once, in the `merge` block, on by default:**

```
Grant: merge when green · push after merge · recommendation on reversible cards · Gate 1 on its recommendation
Push deploys: no
Owner merges: GUARDS
Owner at deploy: <the never-auto product categories>
```

`Push deploys:` comes from the workflows: `yes` when a push to the mainline runs a
deploy. `Owner merges:` names what only the owner key merges (`GUARDS`, landing
`NONE`); `Owner at deploy:` lists the policy's never-auto product categories, which
merge by the grant and reach the owner on the deploy list. A kickoff may only narrow the grant (`Grant: none`, or a `Stop:` line
such as `until 18:00` or `3 units`), copied into the state file (`scope-guard.md`)
and quoted in the ledger's Gate 2 row. The session-resume hook reads the block, so
the grant survives a compaction.

- **merge when green** — › The merge policy.
- **push after merge** — behind the pre-push gates; with `Push deploys: yes`, the
  push is the owner's Ops step, one owner key.
- **recommendation on reversible cards** — a P or C card whose reversal is a revert
  or a forward fix takes its recommendation, logged `By: grant`, unless its kind
  asks (below).
- **Gate 1 on its recommendation** — Gate 1 goes ahead on the sheet's recorded
  recommendation; only a card the grant never covers, or an asking kind, parks it.
  > Origin, the v13 week: one install's Gate 1 waited 27–29 h.

`[M]` **What the grant never covers, at any step:** a production write, deploy or
Ops step; credentials; production data that cannot be restored; spend past the
estimate's upper bound; a durable public name or a store build; a specification
contradiction that changes a deliverable; an edit to `GUARDS` (a guard, a gate, a
reviewed block or the rules block). Each parks its unit, and the run goes on with
the next ready unit.

`[M]` **What the grant merges and the owner reads at deploy — the never-auto product
categories:** money, stored-data formats, dependency changes, shared contracts and
schemas, and migrations (a migration runs at deploy, an Ops step). Every review the
tier runs still runs, and the landing check passes first; the land commit's
`Never-auto:` trailer puts the unit on the deploy list (› The deploy list). Gate 1 of
such a unit asks only when it carries an open P, C or `owner-fact` card; with none
open it goes by the grant, and its plan is listed in the digest and on the deploy
list. A real money decision (a chargeback policy, a live provider) is a card, and
still asks.

`[M]` `grant-without-machine-gates` narrows the grant to
Small until the counted product test gate exists. The runner applies that narrowing
from the status line; no script refuses a grant merge of a Full unit meanwhile.

`[M]` **Which kinds ask.** `code` and `taste` are decided by the grant;
`owner-fact` and `never-auto` ask, an `owner-fact` card without blocking: its unit
parks. `harness due` prints the `ASK` line from every state file's decision
log; a kind whose reversals pass 10% of its last 20 grant decisions joins it on its
own. **Widening is the owner's word**: when an asking kind's last 20 answers took
the recommendation 90% of the time, the week review proposes it, and the owner's word is a
`KIND-<kind>` decision row. `never-auto` is never promoted.

`[M]` **The digest is how the owner reads the grant.** `harness due` prints
every `By: grant` and `By: default` decision, with its reversal cost, and every
merge since the owner last read it. A sheet, a brief, a demo or a T row reaches it
as a `By: grant` decision row that names the file. The owner answers "ok"
(`harness due --digest-read`) or with a reversal row, stating the fact it adds
("servers are Ubuntu"); the next card of that kind cites it. `--digest-read` only
marks the digest read: an unread digest holds nothing.

`[M]` **Silence is never consent.** The standing grant is the consent, given in
writing; outside it, an unanswered question parks.
> Origin, the v10 study: 0 of 100 kickoffs carried the v9 per-run grant. The owner
> took the recommendation on 93% of ordinary questions and on 68% of ops,
> production and money ones, where most departures supplied a fact the card lacked.
> Agreement is not correctness, so each grant decision is linked to later fixes
> (`learning.md`).

## Owner stops — and what is not one

`[M]` **Stop for the owner only at:**

1. a card on the never-by-the-grant list or of the `never-auto` kind (› The
   standing grant), or of a kind the `ASK` line lists;
2. a divergence from the approved plan that changes a deliverable or its `Demo:`
   (a divergence inside one deliverable's technique is T: decide, log, list it);
3. a gate the grant does not cover — the table says ask, the kickoff narrowed it,
   or the landing check said `NONE`;
4. an Ops step, a push that deploys included — the runbook is approved once, for
   the SHA and the rollback it names.

Each stop parks its unit (› Parking a unit) and the run goes on with what else is
ready. **One owner window a day** carries the open cards, the digest and the
owner-key merges in one message; an owner-key merge is one prompt (`runner.md` ›
Shape); a deploying push runs last.

`[M]` **Not a stop:** finishing a step, a full context (persist and keep working;
auto-compaction is the reset, `context.md`), the second family being unavailable (degraded, recorded),
findings arriving (triage is the session's), a red gate that can be attributed, a
T decision (decide, log, list it at Gate 2), a non-blocking P or C question (its
default goes in a `default` row, batched), a fix round or the cut, a `SPLIT`,
a due report, a reversible kind (› Who decides: never a card), a flaky gate's
re-run, an admission or disk refusal (re-queued, `machine.md`), a
never-auto product merge (› The merge policy), and "what next?" — announce the next step in one line and start it.

`[M]` **What were H questions, as rules:**

- **Another review round** — `review-gate.mjs` decides; none of its decisions is a
  stop, and Gate 2's only recommendation with nothing open is "merge, and file the
  rest".
- **A tripwire a rule already answers** proceeds by that rule and is logged; it
  stops only when its answer is P or C. Record prose is never a claim-audit round:
  the session's quote-or-delete at 8b settles it (`claim-auditor.md`).
- **Summaries and records** are written at the step that owns them, never asked.
- **★ Missed by harness** is filled from what the owner volunteered at Gate 2;
  nothing volunteered → `—`, not a question.
- **Merge** goes by merge when green; **push** by the grant.

## Severity — one scale

`[M]` **P0–P3 everywhere** — reviewers, auditors, the second family, the log.

| | Means | Fix round |
|---|---|---|
| **P0** | data loss, a security or isolation breach, wrong money, an outage | always |
| **P1** | a correctness defect the unit introduces, or a blocker for its "Done when" | always |
| **P2** | a robustness gap, an edge case, a missing test for a real path | if IN scope at `production: live`; at `none` it rides along |
| **P3** | a nit, a style point | **never opens one** — rides along on a line the round already changes; at `live` the unit's P3 batch |

`[M]` **Severity is judged against the stakes line.** Every reviewer brief carries
the policy block's `Stakes:` line — the second family's briefless `review` reads it in
`AGENTS.md`, which every run of it loads — and a P0 or P1 must be reachable under it. A
finding that needs a condition the line rules out — a hostile local user on a
one-developer local app, real records in a fictional-data prototype — is P3, or
OUT when this diff does not make it reachable; the finding names the condition.
> Origin: adversarial passes on a local prototype with fictional data kept
> returning P1s that needed an attacker the project did not have.

`[M]` Agents that report CRITICAL / HIGH / MEDIUM / LOW map to P0 / P1 / P2 / P3.
A three-level scale (critical, then important or warning, then nice-to-have or
suggestion) maps to P1 / P2 / P3; a finding that meets the P0 row is P0 whatever
its label. Severity decides whether a finding enters a fix round; the scope class
decides whether it belongs on this branch (`scope-guard.md`).

## Fix rounds — bounded by severity and by what the fix touches

`[M]` **`scripts/review-gate.mjs` decides, from facts** — the paths and production
lines the round changed, whether they are critical (the risk map, bound in its `[B]`
block), the highest severity the round fixed and the round number. Run it once per
round over `<sha-before-the-fixes>..`, after the last fix group, and quote its result
line in the ledger. Its rules:

| Round fixed | Cold code | Critical code |
|---|---|---|
| P3 only | **no fix round** — `p3-batch` | **no fix round** — `p3-batch`; a batch not written by Opus gets the Opus `code-reviewer` |
| P2 only | **`defer`** — no re-review of its own: the unit review reads it when one is still to come, its regression tests otherwise | rounds 1 and 2: the second family re-reviews; from round 3 **`defer`** — no ladder, the landing check re-reads what it changed (`RE-REVIEW`) |
| P1 or P0 | round 1: the second family re-reviews; later rounds: the regression tests prove it | the second family; **plus Opus** when the fix is larger than the gate's `FIX_LINES` (never at `production: none`) |
| round 3 or later | `cut`: the open area goes behind a flag or out of the diff, the unit lands what is green, and the unfixed part becomes the next ready row | the same `cut` |
| **written by the second family** | round 1 of a P1 or P0: an Opus `code-reviewer`; later rounds: the regression tests | an Opus `code-reviewer` instead of the second family's re-review (at `none` too: it is the cross-family reviewer) |
| **the harness lane** (`--tier harness`) | round 1: the other family re-reviews; round 2: the adversarial pass; round 3: `drop` the change, one line in `docs/harness/upstream-notes.md` | — |

`[M]` **P2s go in one batch round,** the round that fixes the P1s or one of their
own, and never open a re-review loop: a round that closed only P2s is `defer` on
cold code, and on critical code from round 3 — the landing check
(`review-gate.mjs --landing`) re-reads every critical path it changed beyond
reviewed content, so nothing critical lands unread. A specialist whose trigger the
fix hits still re-reads it.
> Origin, the v12 study: fix re-reviews found a defect in 5% of 281 runs, while fix
> rounds averaged 1.8 a unit on task-runner installs and 3.1 on change-workflow
> installs, up to 14.

`[M]` **`--writer` names who wrote the fix**, not the unit: whatever one family
writes, the other re-reads — fix rounds included. It is required and names the
writer's role on this host — `main | bounded | second | mixed` (on Claude Code
also `claude | sonnet | codex`), each role's model per host in › Model and effort
below; a round whose executors include the second family beside another is `mixed`
and routes as `second`, a round Opus and Sonnet wrote together is `bounded`, and
critical code that Sonnet wrote gets the Opus reviewer as the second family's does.

`[M]` **P3s never open a fix round.** They wait for **the P3 batch, one per slice
set** — a Sonnet fixer (the second family's `fix-cold` where it runs) over every
P3 still IN scope, with no re-review — except a batch over critical code that Opus
did not write, which the Opus `code-reviewer` reads (`review-gate.mjs --kind fix
--max-fixed P3` names it); a P3 on a line the round already changes rides along
in that round. At `production: none` there is no batch: a P3 outside the diff is
dropped.
> Origin: in one 50-slice milestone, 20 of 50 fix rounds were opened by P3s alone,
> each re-reviewed by Opus (`rules.md` §1 › Cost).

`[M]` **A re-review reads the fix diff, by the reviewer whose finding was fixed** —
never the whole lineup again over the whole unit. The specialist whose trigger the
fix hits joins it. **A product unit gets 2 fix rounds,** then the cut, never asked,
plus one landing-fix loop: a red landing check or FULL verify gets one fix and one
re-run, and a second red cuts that part too.
**Rounds are counted from the ledger** (`--state`): a `--round` below the highest
the state file records exits 2, so a ladder cannot restart at 1. The `8 fix rN` row
is written when round N opens, so the live round equals the recorded one and passes;
a state file with no `## Ledger` section exits 2. **A new P2 a
re-review finds is a follow-up**, never another round.
> Origin, the v12 study: one unit's fix rounds reached round 10, and nothing stopped
> a round being numbered 1 again. The v13 week: one unit still ran 6 rounds.
> Origin, the third project: review-fix commits on critical code kept introducing
> defects, and the later rounds caught real money defects — which is why critical
> fixes are still re-reviewed. Origin, the cost study: re-reviews were 50 of 174
> review spawns, and one round 2 re-ran four reviewers over the full scope; 42 of
> 200 valid P0/P1 came from fix rounds, so re-reviews are scoped, never skipped.

`[M]` **One fix brief per area, not per finding.** Fix groups whose files do not
overlap go to one executor in one brief; groups that share files run in sequence.
Fix groups on critical code go to Opus; the rest to the second family's `fix-cold`
where it has quota, else Sonnet — and the review gate then runs with the role
that wrote the round: `--writer second` for the second family alone, `mixed` with
Opus groups beside it, `bounded` where Sonnet took the rest beside Opus.

`[M]` **A P0 or P1 introduced by the fix itself trips the tripwire** (`rules.md`
§2): stop fixing, redesign once. A pre-existing finding seen for the first time does not.

## Model and effort

`[M]` Key models on the **same** signals as the gates — the risk map and the
policy. The split is by **recoverability**: a wrong number can be corrected; data
that left the building cannot. Every host has a judgment model, a bounded model and a
second family, and the roles are the same on each.

| Role | Claude Code | Codex | ZCode |
|---|---|---|---|
| Main session — Phase B, both gates, the plan, diagnosis, triage | **Opus**, `high` | **gpt-6.1-sol**, `high` | **GLM-5.3** |
| Implementer of critical code and its fixes · the one unit code review on Full · the triggered specialists · the reviewer of anything the second family wrote | **Opus** | **gpt-6.1-sol** | **GLM-5.3** |
| **First builder** for cold slices, fixes outside critical code, tests for cold code and doc rewrites, while its weekly budget allows (`implement-cold`, `fix-cold`, `docs`) | Codex (`codex-run`) | the bounded model below: `claude-run` has no write kind | Codex (`codex-run`) |
| Per-slice review · the review of a Small unit · re-reviews of fixes the host's family wrote · the adversarial pass (carrying lane B) | Codex (`codex-run`) | Claude (`claude-run`) | Codex (`codex-run`); Claude (`claude-run`) when Codex is out |
| The same cold work when the second family is reserved or the task needs a browser, a service or steering · delegated builders · the P3 batch · the conformance auditor · the step 8c claim audit (`model: "sonnet"`, over the agent file's `opus`) · `pr-test-analyzer` · a run-and-report runner · release runbooks · the code reviewer when the second family is unavailable (`degraded`) | **Sonnet** | `[B]` the smaller Codex model, **gpt-6-luna** | **GLM-5.3-Flash** (reads images) |
| The blast-radius auditor (lane B), only when the second family is unavailable (`degraded`) and the Impact Analysis lists a reader outside the diff | **Opus** | **gpt-6.1-sol** | **GLM-5.3** |

`[M]` **The cross-family rule is unchanged** (`cross-model.md`): whatever one family
writes, the other reviews. `[B]` `.agents/harness-models.json` holds this table's
models for the hosts the project runs (`templates/harness-models.json`, re-derived
from each host's CLI). `harness run harness-host` names the host and reads it; its
first line, `host codex · main gpt-6.1-sol high · second family claude`, is what the
switch line's Model and Effort quote (`context.md`), and its `HAZARD` lines name an
effort above `high`, a second family that cannot run, and a host with no models.
> Origin, the v5 study: this table named Claude Code's models only, and nothing
> detected the host. Measured on one machine: Codex started every session at `xhigh`
> from its `config.toml`, and a Codex run started from a Claude Code shell still
> carried `CLAUDECODE`, so that one variable names the wrong host.

`[M]` **An `executor:` override beats this table** (`runner.md` › Executor
override) — owner first, then the risk routing above, then the default — with one
guard: an override that hands critical or never-auto code to the second family or
Sonnet is a **C** decision, only the owner's, and its slices run with `--writer`
set to the role that wrote them (`second` or `bounded`) so the review gate names
an Opus reviewer.
> Origin, the v4 usage study: the second family wrote code 7 times in 14 days
> against 502 Opus implementer spawns, while its weekly meter sat at 5–30% most days.
> Its write runs cost 0.5–2% of its week each, so at that plan it can carry about a
> fifth of the implementation — measure, do not assume more.

`[M]` **Pass the model explicitly on every dispatch.** Agent files often pin their
own model, which beats the session's — without an override, the highest-risk unit
silently gets the cheapest reviewer.

`[M]` **Every plugin agent pins `effort: high` in its frontmatter.** An agent
file's `effort:` beats the session's level; without it, a session raised to `max`
reaches every reviewer. **Never leave the main session at `xhigh` or `max`**: raise it
for one hard question, then lower it (`rules.md` §1 › Cost).
On Codex the agent TOML's `model_reasoning_effort` is that pin, and the session's
own level comes from `config.toml`; on ZCode only a workflow's `subagent_model` pins
a builder (`harness-targets.md`).

`[M]` **Effort floor `high`** on every dispatch and the main session; never `low` or
`medium` on the Claude side. **`xhigh` only with the reason in the brief** — an
inherited `xhigh` was measured at 1.6–2.8× the cost per reviewer, and in the third
project `xhigh` agents averaged 28.9 minutes against 9.5 at `high`. **`max` only on
the owner's word.** The escalation ladder for a hard problem is in
`cross-model.md`. An agent file's `effort:` frontmatter overrides the session level,
and a `CLAUDE_CODE_EFFORT_LEVEL` environment variable overrides both — check for it
before trusting what a dispatch asked for.

`[M]` The log records which model **actually ran** each role. A tier that cannot be
dispatched on this platform is a finding to record, not a tier to pretend.

## Specialist triggers

`[B]` Which reviewer for which path or change — derived from the risk map and the
agents that actually resolve here. **Verify an agent or command exists before naming
it**: one project's first routing table named eleven, and ten did not exist. Plugin
agents resolve under the plugin's prefix (`ecc:code-reviewer`), project agents
under their bare name; name each as it resolves on the machines the project uses,
and give the fallback when it does not — a fresh `general-purpose` agent with that
reviewer's lens in its brief, recorded `degraded`. A shape that has worked, with
ECC's agents where the plugin is installed:

| Trigger in the diff | Add |
|---|---|
| Full, once over the unit diff | a correctness reviewer — `code-reviewer`, with the language lens (types, async correctness, unsafe casts, error handling) and the simplicity lens (› Review lineup) in its brief |
| money, settlement, webhooks, notifications, a discarded result | `silent-failure-hunter` |
| auth, sessions, tenancy, permissions, a public route | `security-reviewer` |
| **a migration or schema file changed** | `database-reviewer` — not for a query edit alone |
| tests added or changed, Full tier | `pr-test-analyzer`, on **Sonnet** |
| React components carry the change, with no repo invariant | `react-reviewer` only when the owner opts in; a separate generic `typescript-reviewer` found 1 unique P0/P1 in 14 days and is folded into the code-reviewer's brief |
| another language carries the change | that language's reviewer if one resolves; else the correctness reviewer with that lens in its brief, `degraded` |

`[B]` The same triggers, as path patterns, are the `TRIGGERS` block of
`review-gate.mjs` — one canonical list; the table here names the agents.

`[M]` On Full, the project's review workflow (`templates/workflows/review.workflow.js`,
`delegate-tasks` check mode) may run this fan-out deterministically, with a verifier
on every P0 and P1 that fails closed.

## Do not adopt

`[M]` Generate this list into the harness file with its reasons, so nobody wires them
in later:

- pipelines that orchestrate implement-and-review without cross-checks or a doc
  sweep (ECC's `orch-*`), or whose entry command does not resolve;
- reviewers that edit inside a review, and self-evaluation in place of a fresh
  agent;
- multi-model wrappers pinned to an older CLI than the one installed, and any loop
  that pushes on its own;
- hooks that match words rather than effects (`rules.md` §3), and any hook the
  machine has disabled — the harness depends on git hooks and its own project-local
  hooks only;
- verification loops whose pipes hide exit codes;
- generators that write into hand-curated instruction files.
