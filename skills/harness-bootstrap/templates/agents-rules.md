<!-- harness-bootstrap rules block (generated YYYY-MM-DD).
[M] mechanism: copy the block between the markers into the harness file as-is. Every bold rule
is harness-bootstrap's reference/rules.md §1 verbatim; every why clause is condensed from that
rule's recorded origin. Never compose a why clause: a paraphrase that drifts from the incident
reads as invented.
[B] binding: the rule-origins path in the first paragraph, the upstream-notes path, and the project's names in the
parenthesised pointers (the runner, the claim auditor, the guard, the context section). A rule
the project already states in its own words stays in its words: keep the bold rule, and in place
of its why clause write `Stated in the project's words: <path> › <heading>`. No section is left
a bare heading.
Delete this comment after copying. -->
<!-- harness:begin rules -->
## Rules

Each rule was produced by a failure in another project; the incident behind each is in
`docs/harness/rule-origins.md`.

### Proving things

- **Break the code and watch the suite stay green.** A control never seen failing is an assertion: a guard once sat inside the skip it was built to detect.
- **A control that goes red is not automatically a control that works.** Ask what made it red; a probe once failed for a reason that never asked its question.
- **A validation command that can report green having run nothing is not a validation command.** A test script reported green while skipping all eleven live cases.
- **No validation line may pass by cache, skip or missing binary.** A build passed from a warm cache while the source no longer compiled.
- **Never pipe a check through `tail`, `head` or `tee` inside an `&&` chain.** The pipeline's status is its last command's: `typecheck | tail` swallowed a failure twice.
- **Ratchet the declaration a check reads, not only the check.** One word removed from a data list silenced an invariant check with every gate green.
- **A guard's acceptance criterion must point at the real schema or code the spec names** — a guard matched `_amount` suffixes while the spec named the column `amount`.
- **Mutation runs — the rules that cost a fix round each:**
  - **Commit first, then restore each mutant from a `cp` snapshot and confirm with `cmp`.** A `git checkout --` restore discarded a fix round's uncommitted edits.
  - **Confirm the mutant applied** before reading it as a survivor.
  - **A mutant that removes a guard removes what the guard prevented, too.** Point the run at something disposable.
  - **Mutate operands, anchors and call arguments, not only branches.** One pass over call arguments found 18 survivors the branch mutants missed.
  - **A kill belongs to the tree it was measured on.** Re-run the standing mutants after a change that reads the guarded value.
- **Nothing merely asserted survives.** Docstrings, reports, test titles and column names assert; none verify — five false ones in a single task.
- **The record is written last, from the diff — its fields generated, its behaviour claims audited at Full by someone who did not write it, its prose quote-or-delete.** 9 of the first 21 tasks shipped a false claim after the author-facing rule existed.
- **A "done" report ends with the step ledger; a step missing from it did not run.** A fresh cross-check contradicted 81 of 88 "done" reports.
- **Reproduce a finding before fixing it.** About 6% of claimed gaps were artefacts.
- **Trust a wrapper's exit code, never the agent CLI's own.** The CLI exited 0 on runs with no verdict and non-zero on a recovered retry.
- **Verify a command, agent or skill resolves before naming it.** One routing table named eleven agents; ten did not exist.
- **A fix commit is new code** — review rounds introduced new defects in their fix commits, money defects included.

### Gates

- **Guard every commit — refuse, do not merely check.** A git hook, not a habit: three times a concurrent session committed onto a running unit's branch.
- **Gate 2 is not asked while a review is still running.** An approval against an incomplete picture is not an approval.
- **Silence is never consent.** The standing grant in the merge block is the consent, in writing; outside it an unanswered question parks and carries. Silence was read as approval three times.
- **An override covers the findings on the table when it was given; new findings re-arm the stop.** One override over six findings preceded twelve it never saw.
- **A re-tier into a never-auto category invalidates the reviews already run.** A unit added an authorization layer mid-run and merged reviewed at the lower tier.
- **A conformance verdict is not evidence of correctness.** Conformance returned CLEAN on code with a CRITICAL nine tasks running.
- **An implementer may always raise a gate, never lower one.**
- **Ask the owner only what only the owner can decide.** 81% of 373 owner questions were process or technical; 89% took the recommendation. A controller invents no stop: only the skill's rules and the owner's apply; one refused to start product while a harness unit was open.
- **Taste is not a risk tier.** Copy, naming and visual identity are a `taste` card, decided by the grant unless `ASK` lists `taste`; never a reason for Full.
- **Never-auto product code merges when green; the owner reads it at deploy.** A diff to `GUARDS` merges when green too. About 60 owner-key dialogs froze controllers for about 1,800 minutes; about 1 in 6 protected a harness file.
- **Decide the reversible; ask a card at most twice.** About 90 of 169 controller stops needed no owner; one unanswered card was listed 11 times.

### Sizing and measurement

- **Re-tier at both gates, not only at grounding.** Scope grows during review rounds, which grounding cannot see.
- **Measure elapsed from the lock claim, not the first commit**, with `git log --format=%cI`, and record owner-wait separately.
- **The log append must be idempotent.** A resumed run reaches that step twice; duplicate rows doubled one unit's weight in every median.

### Cost

- **P3s never start a fix round.** In one milestone 20 of 50 fix rounds were opened by P3s alone, each re-reviewed by Opus.
- **A re-review reads the fix diff, by the reviewer whose finding was fixed** — one round 2 re-ran four reviewers over the full scope.
- **Never leave a session or a dispatch at `max` effort.** Subagents inherit it; the same reviewers cost 5–8× their `high` runs.
- **One turn, many tool calls.** 96% of agent turns made one tool call, each re-reading the whole context.
- **Split a milestone that will not fit one session.** 50 slices in one session: 20 compactions, a 493 KB state file.
- **Never re-run a gate on a tree it already passed.** 33 full-suite runs repeated on an unchanged tree in 14 days.
- **A FULL red after its retry is diagnosed from its log before any re-run.** A re-run on the same tree names its changed cause in one line; a flake never goes to `fix-cold`; never ask the owner whether to re-run. About 30 re-runs on an unchanged tree; in one install 0 of 21 reds came from a diff.
- **The unit review runs exactly what `review-gate.mjs` names.** About $150 of reviewers beyond its lineup found no P0/P1.
- **A blocking card goes out as text, never a question tool.** An open question is never idle-compacted; rewrites after hour-long waits cost 9.6% of spend.
- **Wait on a completion notice, never a sleep loop; shrink a screenshot before reading it.** Each poll re-read about 200K of context.

### Sessions and the working tree

- **Hold edits until every reviewer has reported**, and never stage with `git add -A`: reviewer probe files were swept into commits six times.
- **Every review dispatch gets its own scratch directory, inside the tree and gitignored** — four reviewers once overwrote each other's files.
- **Every subagent brief forbids host-level operations by default** — no image pulls, daemon commands, global installs, shared-service restarts or repository-wide suite runs. The local dev stack is the agent's: `docker compose` up and down on the project's own compose file, migrations and seeds against a local database, and package installs in the project run without asking; remote hosts, production, other projects' containers, deleting volumes and global installs stay the owner's. One install's day had 12 dev-stack commands typed by the owner. A dev server or worker that must keep running starts with the host's own background option (Claude Code: the Bash tool's `run_in_background`), never a shell `&`: once its shell has ended, the leftover hook reaps an `&` job 10 minutes old unless something in it listens, and a listening one at 6 hours or once its directory is gone.
- **Chain an edit script to its commit with `&&`** — a half-applied script was committed under a message describing the whole change.
- **A check whose result a commit message asserts is a precondition of the commit, not something remembered.** Lint failed, and the next commit said "eslint clean".
- **Harness changes land between runs, never during one.** A harness problem found in a run is one line in `docs/harness/upstream-notes.md`, then back to product, never a unit or a card: in one week about half the spend went to harness work, and one install landed no product in 6.4 days.
- **Never hand the context to the owner: no new session, hand-off, `/compact` or `/clear`.** 94 keep-lines and 38 clears in 14 days.
- **Start the next ready unit; never make the owner say what is next.** In queue order: a unit that can land, the owner's product asks, the next ready product row, and only then a harness item inside its budget; a wait over 15 minutes (an owner card, host admission, a quota, a lock) parks the unit and the next ready product row starts. Harness units held one install's product slot for 154 h; a median unit spent 50–80% of its time waiting.
- **A run's turn ends on a state line that names who is waiting.** `RUNNING — <what> (<task id>)`, `WAITING ON OWNER — <question>`, `WAITING ON CONTROLLER <name> — <what>`, `DONE — <what landed>`, `BLOCKED — <cause>; <who acts>`; a worker never says "you". The owner asked "what's next" 33 times.
- **Low memory is never an owner stop.** "Wait for the owner's go" after low memory cost one install 6 stops and 189 minutes.
- **State is written at every step boundary and committed at Gate 1, before the FULL verify and at land.** Units made 12–28 harness commits each.
- **Search, then read once; one slice per agent.** About 4,500 small `sed -n` reads each re-read the whole context.
- **Run the full verification once per unit, not once per slice.** One change request ran the full suite 39 times: 8.4 hours.
- **Stop processes by the PID you recorded, never by name** — a kill by pattern reaches every session's processes on the machine.

### Documents

- **One canonical owner per fact.** Two files carrying the same rule drift, and then neither is trustworthy.
- **A decision's reasoning may outrun the decision — check whether it was applied consistently.** A hash's own decision argued for covering a field the hash then left out.
- **Fix a fact in every document that repeats it.** Five round-one fixes were never copied to a sibling document.
<!-- harness:end rules -->
