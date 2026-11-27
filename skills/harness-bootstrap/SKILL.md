---
name: harness-bootstrap
description: Use when setting up, adopting, auditing or upgrading a gated agent harness in any repository — documents only, new, or already in production — a plan-driven task runner (registry lock, commit guard, two human gates, conformance and claim auditors, harness log) or a tiered change workflow (task type, Trivial/Small/Full tiers, risk map, scope guard, cross-check lanes, step ledger). Also when asking whether a project is ready for one, or when a repository already carries an older harness (a registry, a task-runner or change-workflow skill, crosscheck lanes, an agent-workflow guide) that should be brought up to date without losing what it earned. Runs on any host — Claude Code, Codex, ZCode or Kimi — with that host's judgment and bounded models and another model family as the second (Opus, Sonnet and Codex on Claude Code). Not for tuning agent configuration (that is harness-audit).
when_to_use: Set up, audit, adopt, or upgrade a gated harness in a repository — task runner or change workflow, commit guard, gates, tiers, risk map, auditors, harness log. Also when asked whether a project is ready for one, or to bring an installed harness up to date.
metadata:
  origin: ecc-js
  version: 14
---

# Harness bootstrap

Six phases against a target repository (0, A–E), and a seventh across them (F).
The harness has **one core and two work-unit modes**:

- **Plan mode** — the unit is a plan task with a stable id. Born in a regulated
  rental platform (21+ logged tasks) and adopted by a multi-tenant agent platform
  (10).
- **Change mode** — the unit is a change, a change request or a milestone of one,
  in a repository that ships continuously. Grown independently in a production
  multi-tenant platform over about 120 sessions.

Both may coexist. **Phase A routes; it refuses only what no harness can serve.** A
harness installed on a project that cannot sustain it is ceremony: it gets
abandoned inside a fortnight, and it burns the idea.

## When to Use

- A repository — new, or years into production — wants gated, agent-driven
  delivery: two human gates, everything between them checked by fresh agents.
- A harness is already installed, from this skill or grown by hand, and should be
  upgraded without losing its earned rules (Phase 0).
- Someone asks whether a project is ready for this — Phase A answers it.

Not for tuning agent configuration (`harness-audit`), and not for dispatching one
batch of specs (`delegate-tasks`, which this harness uses as its engine).

## How It Works

Run it from inside the target repository, in the main session on the host's
**judgment model** (Opus on Claude Code; each host's in `gate-design.md` › Model and
effort) — every phase is judgment. `reference/` holds the pattern; read what each phase names
rather than working from memory of how another project did it. In Claude Code the
files are under `${CLAUDE_PLUGIN_ROOT}/skills/harness-bootstrap/`; in other agents,
use the folder this `SKILL.md` was read from.

| Phase | Read |
|---|---|
| 0 · detect, upgrade | run `scripts/harness-status.js`, and `harness migrate --dry-run` where the runtime is installed; `reference/upgrade.md` when either reports an install; then the reference each proposed row's fix names, and the Phase C core table (for `missing` rows) |
| A · assess, route | the table below; `harness-targets.md` (agents), `scope-guard.md` (id prefixes), `commit-guard.md` (`SCOPE`); `foundation.md` when nothing is built yet |
| B · policy, risk map, merge policy | `reference/policy-derivation.md`; the merge default in `gate-design.md`; the marker syntax in `upgrade.md` |
| C · install, bind | `runtime/schema/harness.schema.json`, `templates/agents-rules.md`, `rules.md`, `gate-design.md`, `runner.md`, `scope-guard.md`, `conformance-auditor.md`, `blast-radius-auditor.md`, `claim-auditor.md`, `commit-guard.md`, `log-format.md`, `context.md`, `harness-targets.md`, `hygiene.md`, `intake.md` |
| C · optional | `cross-model.md`, `preflight.md`, `sweep.md`, `segment.md`, `machine.md` |
| E · growth | `vendor-skill.md`, `learning.md` › The iteration review |
| F · across projects | `learning.md` › Phase F |

Every reference line is marked **`[M]` mechanism** — ship it — or **`[B]`
binding** — re-derive it from this project. Generating means writing files that
name **this** project's real paths, commands and column names inline, and stamps
each template's `generated YYYY-MM-DD` header with the day it ran (an upgrade's
merge keeps the stamp the install has). Since v14 the code is shared and the facts
are bindings, still named literally: never an adapter of the project's own.

### Who orchestrates

The **runner** (the runtime's `runner.md` with the project page) holds the sequence,
and the **main session** (the judgment model) coordinates it: tier, gates, plan,
slicing, briefs, triage, scope guard, commits.
It hands every bounded segment — slices, fixes, review and audit fan-outs,
countable inventories — to the **`delegate-tasks`** skill, whose gates are commands,
never claims. On Full, the review fan-out may run as the project's **review
workflow** (Claude Code's Workflow tool, `templates/workflows/review.workflow.js`).
No single engine runs all of it: the gates need the owner, and a workflow can
neither ask the owner nor run a command.

### What ships as rules, and what does not

Every rule in `reference/rules.md` §1 was produced by a specific failure and has
held since. Ship each into `AGENTS.md` as **the rule + one clause of why + a link** —
**copied from `templates/agents-rules.md`, never composed**: a why clause written from
memory drifts from its incident and reads as invented — and its full origin into the
generated `docs/harness/rule-origins.md` — a rule
without its incident reads as pedantry and is deleted just before it is needed. To
orient:

- **Guard every commit — refuse, do not merely check.** A hook, not a habit.
- **Break the code and watch the suite stay green.** A control never seen failing
  is an assertion.
- **A "done" report ends with the step ledger; a step missing from it did not
  run.**
- **The record is written last, from the diff — fields generated, behaviour claims audited at Full by someone else, prose quote-or-delete.**
- **Reproduce a finding before fixing it.**
- **Whatever one model family writes, the other reviews.**
- **Never hand the context to the owner: no new session, hand-off, `/compact` or
  `/clear`.** Start the next ready unit; never make the owner say what is next.
- **An implementer may always raise a gate, never lower one.**
- **P3s never start a fix round; a re-review reads the fix diff.** Review cost goes
  where the risk is (`gate-design.md` › Review lineup).
- **Ask the owner only what only the owner can decide.** The standing grant decides
  the rest, logged, and the owner reads it in the digest (`gate-design.md` › The
  standing grant).
- **One deliverable at a time, each with a `Demo:` line** the owner
  can open and check (`gate-design.md` › Milestone size).
- **Never re-run a gate on a tree it already passed** (`run-gates.sh` reuses it).

**Left deliberately empty, to be earned:** the never-auto categories and the risk
map (Phase B derives them), the importer threshold, the Hot-small tier, tripwire
numbers, medians. The milestone cap **starts** at 15 slices or 10k changed production
lines (`gate-design.md` › Milestone size) and the log moves it. Budgets on
instruction files **ratchet from their current size**. Importing another project's numbers hands a team rules whose
reasons they have not lived. The **model split** is the exception — the judgment model (Opus) where a
miss cannot be corrected forward, the bounded one (Sonnet) for work bounded by an exit condition, the second family where it finds the
most for the least and as the first builder of cold work (`gate-design.md`) — because it is mechanism, not a threshold.
Any slice's executor can be overridden (`runner.md` › Executor override).

**Project-specific skills are not generated.** They are the residue of a vendor
behaving against its own documentation. Phase C wires the trigger — a line in the
runner's teardown step — and Phase E grows them.

### Phase 0 — Detect, and upgrade what is there

Run the status script first. It is read-only:

```
node <skill dir>/scripts/harness-status.js <repo> --text
```

It reports the lineage installed (plan, change, both or none, with the files that
matched), every manifest entry's status (`unchanged`, `edited`, `reviewed`,
`scaffold`, `missing`, or `legacy` with no manifest), markers, sizes, id prefixes
in use, held registry rows, the policy status line, and hazards by id. **Quote it at the top of the
decision sheet** — or of the Phase A assessment when nothing is installed.

- **Nothing installed** → Phase A.
- **Lineage `none`, no manifest, and a policy line** → a Phase B draft from an earlier
  session: `DRAFT` → stop for the owner's review; `REVIEWED` → Phase C.
- **Anything installed → stop for one decision sheet** before writing anything:
  `Path[#block] | Lineage | Status | Proposed | Default`. Unchanged generated
  files default to replace; edited, reviewed, scaffold and legacy entries default
  to **keep**, with section-level proposals; every hazard gets a row.
  `reference/upgrade.md` has the table, the manifest and the version history.
- **Without a manifest the script lists only what it fingerprints.** Build the
  `missing` rows by comparing the repo against the Phase C core table and the
  mode's set, and read what each row's fix names before proposing it.
- **Check the existing runner's land order** against `commit-guard.md` › Land
  order. A runner that merges or flips status on the mainline before releasing its
  row is refused by the guard the upgrade installs — that row is not optional.
- The sheet also carries the three Phase A facts — agents used, id prefixes taken,
  main checkout or worktrees — since the upgrade binds them.
- **Never install alongside.** An existing runner keeps its name through the
  manifest's `roles`; two files governing the same steps is the drift the rules
  warn about. A log with rows in it is the strongest signal to preserve.
- Apply only what the sheet approved, **only while no registry row is held or parked**,
  then write `.agents/harness-manifest.json`. **A version whose rows are all a
  replace, a keep or a clean merge has no owner card**: it lands by the grant between
  units, its merge one owner key once v11 is on the mainline (`upgrade.md`).

### Phase A — Assess, route, and be willing to refuse

| # | Precondition | Look for | If absent |
|---|---|---|---|
| 1 | A **pass signal** that can fail | test scripts or CI config — **run it once**, read its count, and **see it red once** (break one assertion, run, restore) | **stop** — "done" is unfalsifiable |
| 2 | A reachable **owner** who answers gates | the person asking, code owners, recent commits | **stop** — gates with nobody behind them are decoration |
| 3 | **Non-trivial work** | `git log --since=90.days --numstat` against the paths a policy would plainly cover (money, auth, schema, deploy, data deletion); or the plan's tasks; or the owner's stated scope | **stop** if every change was a typo, a config value or docs — the harness would cost more than it catches |
| 4 | A **unit of work** | a plan with stable ids → **plan mode**, its order from a dependency column or else from the plan's phases and checkpoints (say which); code change requests, issues, milestones, a change stream, or nothing yet → **change mode** | route, never stop |
| 5 | A **risk signal** | a per-task size or risk column, the paths of critical code, or the areas a document says need the owner's approval | present: evidence for Phase B · absent: **Phase B** — the risk map |
| 6 | A **written** never-auto-merge policy | a security section, locked decisions, a risk register, a protected-areas list | present: Phase B confirms it · absent: **Phase B** — the usual gap |
| 7 | The **stakes** | the documents' data, users and deployment sections; a deploy that ran, a production environment, real users or data | `Stakes: <data> · <exposure> · <who runs it> · <what cannot be corrected forward> · production: none\|live` in the owner's words (`policy-derivation.md`; `live` when a real user or real data can reach the code) · absent: **ask** — it scales every review |

**Fit and forecast, before any install.** Under the table, weigh the stakes line
against what the harness costs: a one-off or throwaway repository, or work where
speed matters more than a false-claim rate, is the **no harness** route — hard rules
in `AGENTS.md` only. Then forecast: the plan's rows by tier on the tier test
(`gate-design.md` › Tiers), the gates the owner will see, and a cost range per tier
from the owner's other harness logs (`node <skill dir>/templates/scripts/estimate.mjs
--log <a> --log <b> --tier <tier>`), or "no history". Label it *estimate*, never a
threshold.

**Specify properties, not columns.** Never prescribe a plan shape; check the
property. **A pass signal is at least one real test that runs and was seen red.**
Lint, a type check and a format check can fail but test no behaviour: they are
gates, not the signal. A command that runs nothing is not one either — `exit 0`, no
matching files, a workspace runner that finds no package with tests
(`pnpm -r --if-present run test`), zero tests, every test skipped. A weak suite
passes row 1 but goes into the report as a gap. Plan mode also needs an exit
condition per task; where the plan has none, each unit's Scope block supplies its
"Done when" at claim (`scope-guard.md`). **Change requests against the
specification** are the owner's to decide: a unit may *draft* a new one when it finds
a gap (in the shape the project already uses), never edit the specification or an
existing request, and stops if the gap blocks it. The **code half of an approved
request** is a unit with the request's own id — a request with no id runs on
`change/<slug>`, matched by the `Branch` cell — so `ID_PATTERN` covers every id shape
that names a unit, and never a prefix the documents use for something else.

**Coverage, per path.** Row 1 holds for the repository; the gates hold for paths.
List each gate with the paths it exercises, and the paths nothing exercises yet —
a backend whose tests need a service no runner has, a package with no tests. The
generated gate table carries this map: at `production: live` a unit that touches an
uncovered path is **Full** until a gate covers it (`gate-design.md` › Tiers).

**The assessment is a table, not prose:** `Precondition | Evidence (file, path or
line) | Verdict (pass · route · Phase B · ask · stop)`, then the coverage map, then
one closing line: the mode when eligible, the foundation stage when nothing is
built yet, the readiness plan when refused, or no harness when the fit check says so. A pass without cited evidence was not
assessed. **Never install a harness that can merge on its own without a pass
signal.**

**A refusal is a readiness plan.** If 1, 2 or 3 fail, write — in the report, not
the repository — the smallest units that make each failed row pass. Take them from
the project's own plan where it has one (its foundation stories), else name them.
Each unit gets a "Done when" that is the row's own test (`pnpm test runs at least
one test and was seen red once`), what it needs from the owner, and its order. The
last line is always *rerun Phase A*. The owner runs the units as ordinary work —
`delegate-tasks` can carry them — and the skill does not install until the rerun
passes.

**A new repository — documents only.** Row 3 has no history: judge it from the plan
or the owner's stated scope and say so; with neither, **ask** the owner for the
scope, and stop if there is none. When row 1 fails only because nothing is built yet
and rows 2 and 3 pass, route to the **short foundation** (`reference/foundation.md`)
— the default, offered beside the readiness plan and no harness: Phase B runs from
the documents, the install ships everything that needs no pass signal, and the
skeleton — Full, owner-merged, its "Done when" one counted product test — is followed
at once by the flip that binds the test gates. Refusal stays for untested product code, a broken suite, no
owner and trivial scope. The risk map can name only **planned** paths
(`policy-derivation.md`).
Install **between units**: a branch already in flight carries an id the new guard
finds no row for, so it lands first or is claimed in the registry at install.

Also list here:

- the id prefixes already taken (the status script's `ids`, plus a search of the
  plan's own ids — `scope-guard.md`) and the plan's id **shape**, which binds
  `ID_PATTERN` (`EP-27.01` needs the dot);
- the agents the project uses (a search; none found → ask, default Claude Code plus
  `AGENTS.md` — `harness-targets.md`);
- the **roles and working rules the project's documents already define** — an
  agent table, review-by-another-agent, protected areas, "never edit the spec".
  Phase C maps the harness onto them, by their names, instead of adding competing
  ones;
- a **governed document set** (a register, versioned specifications): ask where the
  harness's docs live — default `harness/` at the root, outside the set, unless the
  owner registers them;
- whether units run in the main checkout or in worktrees (`git worktree list`; no
  units yet → the main checkout, unless the owner says worktrees). The guard is bound
  `SCOPE=checkout` either way (`commit-guard.md` › Two scopes).

### Phase B — Derive the policy, the risk map and the merge policy

**Read `reference/policy-derivation.md`.** It holds the single test — *if this is
wrong and ships, can it be corrected forward?* — the output rules, two worked
examples whose right answers differed, and how the same test yields the **risk
map** (hot modules, critical code, cold modules, each entry citing its evidence)
and the **merge policy** (the generated default: merge when green, and the
**standing grant** in the `merge` block, with `Push deploys:` read from the
workflows and two lines, `Owner merges: GUARDS` and `Owner at deploy: <the
never-auto product categories>` — `gate-design.md` › The standing grant).
This is the piece that cannot be templated.

The policy block opens with Phase A's `Stakes:` line, and every critical entry cites
a harm under it or a never-auto category. Write all three into the **harness file**
— the instruction file every agent reads,
`AGENTS.md` by default, created now if the project has only `CLAUDE.md`
(`harness-targets.md`) — under one status line, placed directly above
the `policy` block and outside its markers (so flipping it never edits a block):

```
Never-auto policy: DRAFT — owner has not reviewed
```

**Do not commit it**, and stop. The owner reads it and changes the line to
`REVIEWED <YYYY-MM-DD>`. A policy adopted without being read is not a policy.

### Phase C — Install the runtime, write the bindings

**Refuse while the policy line says `DRAFT`.** Then read the Phase C references and
write what the first core table names, naming every path in the report. Defaults
are for Claude Code; `harness-targets.md` gives the Codex, ZCode and Kimi forms.

**The runtime, once per host.** Since v14 the harness's code lives once per host, in user
scope. `node <skill dir>/runtime/harness.mjs install` copies this skill without its tests
to `$HARNESS_HOME/runtime/<version>/` (default `~/.agents/harness`), points `current` at
it, writes the `harness` shim on PATH, the host file (each role's model) and the registry
of repositories, wires the hooks into each agent host's user settings (Claude Code also
allows `EnterWorktree`), writes Codex's agent files, schedules the iteration review and
removes the old weekly retro job, both only in the account's own home (any other prints
`SKIP`): `INSTALLED <version> current`. `harness doctor` ends `DOCTOR OK` or one `DOCTOR
FAIL <check> <why>` line per failure; `harness rollback` points `current` back. A host that
passes doctor skips this. The repository calls `harness <command>` at its top, and a template script as `harness run <script>`.

**Core — what every install writes:**

| File | From | Notes |
|---|---|---|
| `.agents/harness.json`, the bindings | `runtime/schema/harness.schema.json`, Phases A and B, `harness-targets.md` | only the values that differ from the defaults, a 150-line budget (over it, a warning to trim), at most 1000 lines and the guard's part 50: `project`, `home` (the one host the repository lives on), `mainline`, `registry`, `idPattern`, `gates`, `precommit` (a command under 2 minutes, never the full suite), `budgets` (`fullMin` 15 and `scopedMin` 3 by default), `paths` (`critical` from the risk map, `product`, `records`, `scoped`), `dirs`, `log`, `guard`, `models` only where the repository must differ from the host, and `bindings` for any other `[B]` name, by module. `harness bindings --check` prints `BINDINGS OK <source>` or `BINDINGS FAIL <n>` |
| `AGENTS.md` — generated sections between `harness:begin`/`harness:end` markers (block ids in `upgrade.md`) | `templates/agents-rules.md` (the rules block, copied), `harness-targets.md`, Phase B | rules (rule + why + link) · the stakes line, policy, risk map and the `merge` block (the merge policy and the standing grant) · the pointer block, to the project page and the runtime's runner · the "do not adopt" list · the project's commands. The earned slots — Hot-small and tripwire numbers empty, the milestone cap at its starting figure — go in their own `earned` block of kind `reviewed`, so filling one never marks a generated block edited |
| `docs/harness/rule-origins.md` | `rules.md` §1 | every shipped rule's full origin |
| `CLAUDE.md` | `harness-targets.md` | line 1 `@AGENTS.md`, then only Claude specifics: model map, the plugin agents' names, skills. An existing `CLAUDE.md` keeps its project text; moving it to `AGENTS.md` is a proposal to the owner, never part of the install |
| `.agents/skills/task-runner/SKILL.md`, the project page, with a committed relative symlink at `.claude/skills/task-runner` (a copy where the project refuses committed symlinks, `harness-targets.md`) | `runner.md` | at most 80 lines: the plan or change documents, the id shape, the product rules, and one pointer to the runtime's runner (`$HARNESS_HOME/runtime/current/reference/runner.md`), which holds the sequence. `harness migrate --check` measures it. Edit the real file, never through the link |
| `.githooks/pre-commit`, `.githooks/pre-merge-commit`, `.githooks/reference-transaction` **and** `.githooks/pre-push`, with `core.hooksPath` naming `.githooks` | `commit-guard.md`, `templates/harness-guard.sh`, `templates/scripts/lib/harness-guard.test.mjs` | four stubs of a few lines that hand each hook to `harness git-hook <name>`; a project's own hook goes beside its stub as `<name>.local`. On a host without the runtime a stub passes on a branch, and refuses a commit or move of the mainline with `install the harness runtime: harness install`; the owner form still passes. The guard's code, its tests and the landing check are the runtime's |
| `.claude/registry.md` | `commit-guard.md` | the lock, with markers and a header row; gitignored; a `Worktree` column under `SCOPE=checkout`. Exclude it from the formatter |
| the harness log, `docs/harness/log.md` | `log-format.md` | **the engine** — headers only, no seeded medians |
| the follow-ups doc and the decision log | `scope-guard.md` | scaffolds at their default paths |
| `docs/harness/upstream-notes.md` | `learning.md` › Phase F | one line per harness finding, in the line format there; the weekly `harness check` reads it, and it is never a queue |
| `.gitignore` entries | `runner.md`, `commit-guard.md` | `.claude/registry.md`, `.review-work/`, and `.codex-runs/` or `.claude-runs/` with each wrapper, and `.agents/harness/daily/` for the daily note's copy |
| `.gitattributes` entries | `commit-guard.md` › Record docs merge by union | `<LOG> merge=union` for the harness log and each other append-only log (`[B]` the paths), never the follow-ups doc or a plan |
| `CODEOWNERS` + branch protection, where the platform supports it | Phase B | never-auto categories as required-review paths |

**Core — what the runtime provides.** Each of these was a copy in the repository up
to v13; now the host holds it and the bindings feed it:

| File | From | Notes |
|---|---|---|
| `.agents/skills/task-runner/process.md` — the run's blocks | `gate-design.md`, `scope-guard.md`, `context.md` (`harness-targets.md` › The run's blocks) | the runner's now; their project values are bindings and the page. A new install writes none, and an upgrade folds an old one into the page |
| `.claude/agents/plan-conformance-auditor.md`, `blast-radius-auditor.md`, `claim-auditor.md`, `implementer.md`, and every generated agent file | `conformance-auditor.md`, `blast-radius-auditor.md`, `claim-auditor.md`, `runner.md`, `context.md` | plugin agents, with no per-install copy: `ecc:plan-conformance-auditor` (lane A, Sonnet), `ecc:blast-radius-auditor` (lane B's fallback, Opus), `ecc:claim-auditor` (lane C on Opus; the step 8c audit is dispatched on Sonnet, Full with critical code only; behaviour claims only, one round; it states that it sabotages only in a worktree of its own and restores), `ecc:implementer` (Opus by default, Sonnet passed for cold slices, `autoCompactWindow: 250000`) and `ecc:crosscheck-auditor` (lanes B and C in one, for a change install). Each pins `effort: high`, carries the **Tool discipline** section and reads the project's facts from the bindings, `AGENTS.md` and the page. ZCode has no user agents, so a ZCode install keeps per-repository copies |
| `.codex/agents/<name>.toml` for each agent, where Codex is a target | `harness-targets.md` › Codex | `harness install` writes `~/.codex/agents/<name>.toml` for each own agent: `name`, `description`, the agent's brief as `developer_instructions`, `model` and `model_reasoning_effort` from the host file, `sandbox_mode` `read-only` for an auditor and `workspace-write` for the implementer, and no `ecc:` in the name |
| `scripts/review-gate.mjs` + `scripts/lib/review-gate-core.mjs` + its test and golden matrix | `templates/scripts/review-gate.mjs`, `templates/scripts/lib/review-gate-core.mjs`, `templates/scripts/lib/review-gate-core.test.mjs`, `templates/scripts/lib/review-gate.golden.json` | `harness review-gate`: the reviewers at each review point (`gate-design.md` › Review lineup, Fix rounds) and the landing check. Bind `CRITICAL` (`paths.critical`) and `TRIGGERS` from the risk map, `HARNESS` to the harness's own paths and records, and `GUARDS` to the paths only the owner merges; unbound, it says so in every result line |
| `scripts/docs-drift.mjs`, `unit-step.mjs`, `unit-record.mjs`, `unit-cost.mjs`, `estimate.mjs`, `intake.mjs`, `deploy-list.mjs` and `check-agent-docs.mjs`, each with its core and test | `gate-design.md` › The deploy list, `templates/scripts/docs-drift.mjs`, `templates/scripts/lib/docs-drift-core.mjs`, `templates/scripts/lib/docs-drift-core.test.mjs`, `templates/scripts/unit-step.mjs`, `templates/scripts/lib/unit-step-core.mjs`, `templates/scripts/lib/unit-step-core.test.mjs`, `templates/scripts/unit-record.mjs`, `templates/scripts/lib/unit-record-core.mjs`, `templates/scripts/lib/unit-record-core.test.mjs`, `templates/scripts/unit-cost.mjs`, `templates/scripts/lib/unit-cost-core.mjs`, `templates/scripts/lib/unit-cost-core.test.mjs`, `templates/scripts/estimate.mjs`, `templates/scripts/lib/estimate-core.mjs`, `templates/scripts/lib/estimate-core.test.mjs`, `templates/scripts/intake.mjs`, `templates/scripts/lib/intake-core.mjs`, `templates/scripts/lib/intake-core.test.mjs`, `templates/scripts/deploy-list.mjs`, `templates/scripts/lib/deploy-list-core.mjs`, `templates/scripts/lib/deploy-list-core.test.mjs`, `templates/scripts/check-agent-docs.mjs`, `templates/scripts/lib/check-agent-docs.test.mjs` | `harness run <script>`. Bind in `bindings.<module>` what each names: `DOC_GLOBS`; `STEPS_DIR` (`dirs.steps`) and `MAIN_CHECKOUT_STEPS`; the log's column names; the price table and the dollars-per-percent calibration; `STRAY`; the agent-docs budgets, ratcheted from today's sizes, run as a `full`-level gate. The deploy list is still the owner's deploy checkpoint (`gate-design.md` › The deploy list) |
| `scripts/retro.mjs` + `scripts/lib/retro-core.mjs` + `scripts/lib/retro-gather.mjs` + its test | `templates/scripts/retro.mjs`, `templates/scripts/lib/retro-core.mjs`, `templates/scripts/lib/retro-gather.mjs`, `templates/scripts/lib/retro-core.test.mjs` | `harness run retro --dry-run`, by hand, a source: the digest on stdout, never again committed under retro-core's `REPORTS_DIR` (default `docs/harness/reports/`) as up to v13, which a run without `--dry-run` or `--export` still writes (`learning.md` › The retro). The daily note and the week review replace it (Phase E) |
| `scripts/harness-due.mjs` + `scripts/lib/harness-due-core.mjs` + its test | `templates/scripts/harness-due.mjs`, `templates/scripts/lib/harness-due-core.mjs`, `templates/scripts/lib/harness-due-core.test.mjs` | `harness due`, the due-checks (`runner.md` › Due-checks): at step 0, `--claim` prints only what blocks the claim (`DUE preflight`, `WAIT`; `--owner` on the owner's word); once, at the end of the run, `OWED`, `INBOX`, `SPLIT`, `REPORT`, `ASK`, `DIGEST` and the daily note's `ALARM` lines; bind `MAIN`, `REGISTRY`, `STATE_DIR`, the paths, `REPORTS`, `PHASE_OF`, `COMMANDS`, `CADENCE` and the limits |
| `scripts/lib/run-sources.mjs` | `templates/scripts/lib/run-sources.mjs` | where a run's transcripts, a Codex host's threads and the two run ledgers are; bind `dirs.codexLedger` and `dirs.claudeLedger` |
| `scripts/harness-host.mjs` + `scripts/lib/harness-host-core.mjs` + its test, and `.agents/harness-models.json` | `gate-design.md` › Model and effort, `templates/scripts/harness-host.mjs`, `templates/scripts/lib/harness-host-core.mjs`, `templates/scripts/lib/harness-host-core.test.mjs`, `templates/harness-models.json` | `harness host`, from the host file, `$HARNESS_HOME/host.json`, that `harness install` writes: each role's model, re-derived from that host's CLI; `HAZARD` lines as before (`runner.md` › Step 0) |
| `.claude/hooks/command-guard.mjs`, `edit-guard.mjs` and `leftover-processes.mjs`, their settings entries and tests, and `.codex/hooks.json` | `harness-targets.md`, `machine.md`, `templates/command-guard.mjs`, `templates/edit-guard.mjs`, `templates/leftover-processes.mjs`, `templates/scripts/lib/command-guard.test.mjs`, `templates/scripts/lib/edit-guard.test.mjs` | `harness hook <name>`, wired once per host into the user settings by `harness install`, and a no-op outside a harness repository. The command guard is the generic guard (`commit-guard.md`): the hooks-off words, the habit rules, the owner form and one ask for a remote change; it fails open and logs. A project's own values go in `guard` |
| `.agents/harness-manifest.json` | `upgrade.md` | none from v14: the bindings file is the record, and `harness migrate --apply` deletes an older install's manifest once its copies are gone |

**Per mode:** plan mode binds the page to the plan's path, columns and id pattern
(`idPattern`, checked against the plan's real ids). Change mode binds it to the
change-request and milestone documents — the project's own home for them, else
`docs/changes/<unit>.md` — puts each unit's plan and state file at
`docs/plans/<unit>.md` and `docs/plans/<unit>.state.md`, matches registry rows by
the `Branch` cell with `idPattern` empty (unless changes carry ids), and takes
`SCOPE=checkout`, the default in both modes.

**Optional — ask first, each where the project earns it.** The default is the
answer when the owner just accepts. Since v14 each is the runtime's: `harness
install` wires the two session hooks (context-budget on Claude Code only),
`run-gates.sh` runs as `harness gates` with the gate commands in `gates`, and the
wrappers as `harness codex-run` and `harness claude-run`. Asking decides whether the
project binds and uses each:

| Component | From | Needs | Default |
|---|---|---|---|
| `.claude/hooks/context-budget.mjs` + settings entry + `scripts/lib/context-budget.test.mjs` | `context.md`, `templates/context-budget.mjs`, `templates/scripts/lib/context-budget.test.mjs` | gives the model the context figure; past the warning, reading goes to subagents and nobody is offered `/compact` | yes, on Claude Code |
| `.claude/hooks/session-resume.mjs` + settings entry + `scripts/lib/session-resume.test.mjs` | `context.md` › The session-resume hook, `templates/session-resume.mjs`, `templates/scripts/lib/session-resume.test.mjs` | on SessionStart, puts the held and parked units and their state files into every new or compacted context, so nobody pastes a keep-line; on UserPromptSubmit, what other sessions did since this one's last turn; bind `MAIN` | yes, on Claude Code, on both events |
| `templates/run-gates.sh`, run as `harness gates` (a v13 copy: `bash scripts/run-gates.sh`), + `scripts/lib/run-gates.test.mjs` + `scripts/run-counted.mjs` + `scripts/lib/run-counted-core.mjs` + its test | `context.md`, `machine.md` › admission, `templates/run-gates.sh`, `templates/scripts/lib/run-gates.test.mjs`, `templates/scripts/run-counted.mjs`, `templates/scripts/lib/run-counted-core.mjs`, `templates/scripts/lib/run-counted-core.test.mjs`, `templates/scripts/lib/admission.mjs`, `templates/scripts/lib/admission-core.mjs`, `templates/scripts/lib/admission-core.test.mjs` | `scripts/lib/admission.mjs` + `admission-core.mjs` + its test ship with it; no existing runner that reports every gate and never bails; test gates bound through run-counted, so a skip, a filter that matched nothing or zero tests is a FAIL (the runner's test holds every counted gate to it; `UNCOUNTED` names the exceptions); `SNAPSHOT_COPY` bound where untracked files would reach the FULL verify | yes, unless such a runner exists |
| `scripts/codex-run.mjs` + `scripts/lib/codex-run-core.mjs` + its test + `scripts/lib/run-status.mjs` + `scripts/lib/snapshot-tree.mjs` + their tests | `cross-model.md`, `templates/scripts/codex-run.mjs`, `templates/scripts/lib/codex-run-core.mjs`, `templates/scripts/lib/codex-run-core.test.mjs`, `templates/scripts/lib/run-status.mjs`, `templates/scripts/lib/run-status.test.mjs`, `templates/scripts/lib/snapshot-tree.mjs`, `templates/scripts/lib/snapshot-tree.test.mjs` | a second model family's CLI installed and logged in | yes when it is; else skip and record cross-model passes `degraded` |
| `scripts/claude-run.mjs` + `scripts/lib/claude-run-core.mjs` + its test + `scripts/lib/run-status.mjs` + `scripts/lib/snapshot-tree.mjs` + their tests | `cross-model.md` › When the host is not Claude Code, `templates/scripts/claude-run.mjs`, `templates/scripts/lib/claude-run-core.mjs`, `templates/scripts/lib/claude-run-core.test.mjs`, `templates/scripts/lib/run-status.mjs`, `templates/scripts/lib/run-status.test.mjs`, `templates/scripts/lib/snapshot-tree.mjs`, `templates/scripts/lib/snapshot-tree.test.mjs` | a host other than Claude Code (Codex; ZCode, for when Codex is out), with Claude Code installed and logged in | yes when it is; else record its passes `degraded` |
| `scripts/unit-stack.sh`, run as `bash scripts/unit-stack.sh`; `.unit-stack.env` gitignored | `runner.md` › Step 0, `templates/unit-stack.sh` | units that run a live stack (a server, a database, containers) side by side; bind the registry's path (the commit guard's `REGISTRY`), the slot range, the disk floor and what a slot owns | yes, where units run live stacks in parallel |
| `.claude/workflows/review.workflow.js` | `harness-targets.md`, `templates/workflows/review.workflow.js` | Full-tier review fan-outs often enough to want them deterministic | no, until the log shows them |
| phase preflight · workstream sweep | `preflight.md`, `sweep.md` | phases in the plan (preflight); a question register, non-code work that gates code, or a follow-ups doc in change mode (sweep). 5 and 8 runs | yes, wherever they have a home; the due-checks run them, and their `COMMANDS` cite these references (bind `COMMANDS` to the project's own skill where it generates one) |
| segment runner | `segment.md` | several independent low-risk tasks; 2 runs | no |

**The project's own model wins on names.** Where its documents define agent roles
and working rules, the page, the bindings and the gate table use those names and
cite those rules; a harness role with no counterpart is added and said so. The
harness's docs (`docs/harness/`, `docs/plans/`) move wherever Phase A agreed when
`docs/` is a governed set.

**Fit the project's tooling.** Run the project's own lint, format and type check over
what the install writes, and bind every other check its CI runs as a gate for
`run-gates.sh`, now `harness gates` (one project's structural check turned the
mainline red on the new scripts). The harness's scripts left the repository, so an
install from v13 drops its lint block for them (a strict TypeScript lint with no Node
globals, or `tseslint.configs.disableTypeChecked` scoped to their paths). Add `.review-work/`,
`.codex-runs/` and `.claude-runs/` to the linter's ignores. Bind the commit-message
style from `git log`, never a default. Add the `prepare` (or equivalent) line that
sets `core.hooksPath` to the main checkout's hooks directory (`commit-guard.md` ›
Installing: never `--show-toplevel`, which names a linked worktree or a snapshot),
and say in the commands block that a fresh clone is unguarded
until it runs, and a host without the runtime until `harness install`.

**Project rules tighten the defaults, never loosen them.** Where the project's
documents require more than a tier's default steps — every change reviewed by
another agent, every merge by a human, the owner's review of one kind of change
(that kind is Full, its Gate 2 the owner's) — the page and the bindings carry the
stricter rule, Trivial included. Units that are not plan items (vendor-trap skills,
follow-ups no unit owns, a fix to the project's own bindings) run on
`harness/<slug>` branches matched by the registry's `Branch` cell; write paths with
`<unit>`, never the plan's id shape alone. The harness's own paths go on the risk
map as critical (`policy-derivation.md` › The harness's own paths: the one list);
their code's tests run in this skill's repository, never inside a product run.

**Review the install before committing it.** A fresh agent that did not write it
(the judgment model, read-only) checks that every path, command, flag, agent and section reference
resolves; that `AGENTS.md`, the page, the bindings and the stubs agree with one
another; that no line contradicts the project's own rules or the reviewed policy; and
that `harness bindings --check` and `harness migrate --check` pass. One fix round, one
re-review, both in the install report; on its first run this review found five P1
defects the generator could not see. The install lands on its own `harness/<slug>`
branch, `--no-ff` on the owner's word, with a log row. Then `harness migrate --apply`
on its home host registers it in `$HARNESS_HOME/repos.json`, `MIGRATE register ADD
<project>` (`learning.md` › The iteration review). Once per machine, offer the owner
the machine sweep: `node <skill dir>/scripts/machine-sweep.mjs` reports and changes
nothing, the owner approves the categories they want with `--approve <ids>`, and from
then on `DIGEST disk` starts them (`machine.md`).

**Facts in the project, code in user scope.** The page, the bindings and the project's
own skills live in the repository, where they name its facts and grow from its runs.
The code, the agents and the hooks are the host's; a project never edits them, and a
defect is one line in `docs/harness/upstream-notes.md`, fixed upstream (Phase F).

### Phase D — Calibrate, and let the project write its own rules

Run one unit — the lowest-risk one whose "Done when" is fully specified. Read the
log row and the ledger. **The first failure writes the first rule.** Have a fresh
agent review the generated harness against `rules.md` (ECC's `loop-design-check`,
where installed) before the second unit.

Medians, tripwire numbers, the Hot-small cap and the importer threshold come from
the log once rows exist, never before. After about five units, read `Missed by
harness`: empty across five is evidence to loosen a gate; non-empty is the reason
not to.

**Expect to be wrong.** The origin harness was corrected about fifteen times in its
first 21 tasks, and about one in five of its reasoned-from-first-principles rules
was disproved by a log (`rules.md` §3) — including two of this skill's own first
version.

### Phase E — Growth

**Vendor surprises.** When a library behaves contrary to its documentation, write a
named skill **before the session moves on** — it analyses that session. Format in
`reference/vendor-skill.md`. These are the highest-value artifacts the harness
makes, and none could have been generated up front.

**Rules from the log.** Each incident that produces a rule adds it to `AGENTS.md`
(rule + why + link) and its story to `docs/harness/rule-origins.md`. Over time earned rules
outnumber generated ones — which is the point. Once a quarter, or when the week
review flags it, a fresh agent audits every rule against the log: which fired, which
never did, which the log contradicts.

**The iteration review, daily.** `harness review daily` writes each registered
repository's note at 06:00 on its home host, by script and at $0: product delivered,
where each unit's time went, test time, the harness share, the guard, spend, quality
and the owner's touches, each against the repository's own last 14 days.
`harness review week` reads every host's notes on Monday and Wednesday, and
`harness install` schedules both (`learning.md` › Schedule). It never writes a
tracked file or opens a unit: its alarms print in `harness due`, and its candidates
go only to `harness check` (`learning.md` › The iteration review).

### Phase F — Across projects

Weekly, in this skill's own repository, with no owner approval: `harness check`
reads each registered repository's `docs/harness/upstream-notes.md` and the daily
notes' alarms, and gives each item one verdict, `BUILD`, `KNOWN-LIMIT`, `EXPIRE`
or `OPEN`. What passes is built, removal first, inside 15% of the spend over the last 7 days:
mechanism, never one project's thresholds. The owner reads a weekly digest, not a
card (`learning.md` › Phase F).

## Examples

**Refusal.** A repository with a README and no tests:

```
| Precondition | Evidence | Verdict |
|---|---|---|
| 1 pass signal | no test script, no CI config | stop |
| 2 owner | the requester answers gates | pass |
| 3 non-trivial work | 41 commits in 90 days, 12 touch src/billing | pass |
| 4 unit of work | issues, no plan ids | route: change mode |
| 5 risk signal | none written | Phase B |
| 6 never-auto policy | none | Phase B |
Outcome: refused. Add a test command that fails when the billing code is broken, then rerun.
```

**New repository, documents only.** A specification and a build plan with story
ids, no code. Row 1 fails because nothing is built; rows 2 and 3 pass from the plan
and its named owner; row 6 is whatever the documents say needs the owner's approval.
The closing line offers the **foundation stage** (default) beside the readiness
plan. The owner takes it: Phase B derives the never-auto categories and a risk map
of planned paths from the documents, and asks which story is the pass-signal unit;
Phase C writes the stubs, the page and bindings with the plan's own id shape and
the agent-docs lint, the only gate that exists yet. The plan's foundation stories run as Full units merged by the owner, up to the
pass-signal unit — "done when the test command runs at least one test and was seen
red once". A `harness/` unit then flips the stage: counted test gates, the first
covered rows, Small unlocked.

**Change-mode install.** A production repository with CI, change requests and no
plan: Phase A routes to change mode with `SCOPE=checkout` (units run in worktrees);
Phase B drafts four never-auto categories, a risk map of nine hot modules and the
default merge policy; the owner flips the line; Phase C writes the core set and binds
`harness gates` and `harness codex-run`; Phase D runs one Small change end to end.

**Upgrade.** A v13 install: `harness migrate --dry-run` lists each binding it carries
into `.agents/harness.json` and each copy it deletes, `--apply` does it and prints
the checklist that builds the page, and `--check` ends `MIGRATE READY`. An install
with no manifest takes the sheet first (`upgrade.md` › Step 1).

## Constraints

- Refusing is a valid outcome. Say so plainly and name what to write.
- Never install a harness that can merge on its own without a pass signal, and never
  install alongside an existing one. The foundation stage is not partial: it merges
  nothing on its own.
- Never copy a threshold, a tier boundary, a risk-map entry or a policy category
  from another project.
- Never commit the derived policy, and never generate, while its line says `DRAFT`.
- Never write during Phase 0 before the owner answers the decision sheet.
- Pass `model` and `effort` explicitly on every subagent dispatch — an agent file's
  pinned model otherwise wins, and the riskiest unit silently gets the cheapest
  reviewer. Every generated agent pins `effort: high`; never leave a session at
  `max` (`rules.md` §1 › Cost).
- Never ask the owner to open a new session, paste a hand-off, `/compact` or `/clear`.
