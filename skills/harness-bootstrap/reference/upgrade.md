# Reference: Phase 0 — detecting and upgrading an installed harness

A harness is regenerated as the reference improves, and the project edits it in
between. The upgrade must tell the three apart: a generated file nobody touched
(replace it), a generated file someone edited (show the diff, the owner decides),
and content the project earned or reviewed (keep it). **Evidence:** four installs
on one machine, none stamped consistently — one plan install with its guard as a
snippet in `CLAUDE.md`, one whose 118 KB `CLAUDE.md` had no `AGENTS.md`, two change
installs that predated this skill. From v14 a repository holds no harness copy:
`harness migrate` moves an install to the runtime (› Upgrading to v14), and Steps 1 to
3 serve an install with no manifest first.

**`[M]` mechanism · `[B]` binding**

## Step 1 — run the status script, read-only

```
node <skill dir>/scripts/harness-status.js <repo> --text
```

It never writes. It reports:

- **lineage** — from the manifest's `modes` when there is one; otherwise from
  fingerprints of a plan install (registry, task runner, conformance and claim
  auditors, a log with `Missed by harness` — v1 was plan-only) and of a change
  install (change-workflow, crosscheck and verify skills, a tier table), each with
  the file that matched; verdict `none`, `plan`, `change` or `both`;
- **entries** — every file and block in the manifest with its status, or, with no
  manifest, every fingerprinted file as `legacy` (including lineage-neutral harness
  files such as `codex-run.mjs`, `check-agent-docs.mjs`, `run-gates.sh`, the hooks,
  the decision log and the follow-ups doc);
- **template state** — on each entry generated from a template: `current`, `newer`
  (the skill changed the template since the entry was written), `gone` (the skill
  no longer ships it), `unrecorded` (no `templateSha256`) or `invalid`, counted on
  one line of the text report;
- **markers** — every `harness:begin` / `harness:end` pair in `AGENTS.md`,
  `CLAUDE.md` and the runner's `process.md`, and whether it balances;
- **sizes**, **id prefixes** in use (`DEC-`, `D-`, `D<n>`, `Q-`, counted outside
  harness blocks) and **held registry rows**;
- **hazards** — by id, with the file and line.

Run it without `--text` for JSON. `--hash <path>[#block]` prints the hash the
manifest records for a file or block. `--base <path>[#block]` prints the template
an entry was generated from, the version its `templateSha256` names, found in the
skill's git history: the base of Step 2's merge (for a block, its whole template). A
plugin cache is a shallow clone that holds one commit, so there pass
`--history <a full clone of the skill repository>`.

`[M]` Quote its output at the top of the sheet. A lineage judged by eye misses the
install that names its runner something else — and the script misses what it does
not fingerprint, so read the repo too.

## Step 2 — the decision sheet, before anything is written

`[M]` **One table, one owner round** (none where every row is a replace, a keep or a
clean merge: › Upgrading to v11):

```
| Path[#block] | Lineage | Status | Proposed | Default |
```

`Lineage` is the mode the row belongs to (`plan`, `change`, or `core` for both);
hazard rows carry `—`. `Default` is one of `replace · merge · keep · generate · ask ·
wait`.

| Status | Proposed | Default |
|---|---|---|
| `unchanged` or `edited`, template `newer` | the three-way merge below, listing the template's hunks | **merge** when clean; **ask** on a conflict, both sides shown |
| `unchanged` or `edited`, template `current` | nothing: the template has not changed since; say so | keep |
| `unchanged` or `edited`, template `unrecorded` or `invalid` | no base to merge from: the file against the current template with this project's bindings, section by section | ask |
| `unchanged` or `edited`, template `gone` | what the version row says took its place; the entry dropped once the owner agrees | ask |
| `unchanged` (generated from a reference, hash matches) | where a version row since the manifest's `skillVersion` names the reference: the block regenerated, and its diff against the file, in which a hunk the reference change does not explain is a project fix the hash folded in and stays; otherwise nothing, and say so | **replace** where the reference change explains every hunk, else **ask** |
| `edited` (generated from a reference, hash differs) | where a version row names the reference: the block regenerated, and its diff against the file, in which a hunk the reference change does not explain is a project edit and stays; otherwise the edit, section by section, against the block as the manifest's commit wrote it (`git show <that commit>:AGENTS.md`), since only a hash is stored | **ask** where a version row names the reference, else **keep** |
| `reviewed` (policy, risk map, earned rules) | nothing, or a section-level suggestion | keep |
| `scaffold` (registry, log, follow-ups, decision log) | nothing; add a column only if the newer format needs it | keep |
| `ignored` (a gitignored scaffold absent here, e.g. the registry in a fresh clone) | nothing | keep |
| `legacy` (no manifest) | section-level proposals only | **keep** |
| `missing` | the file, newly generated | generate — but **ask** for rows that depend on Phase B (policy, risk map, merge policy, `CODEOWNERS`) and route them there |

`[M]` **A file generated from a template is merged, never regenerated.** Its
`sha256` folds in every fix the project made before the manifest was written, so
`unchanged` does not mean "as the template wrote it", and a replace drops those
fixes. The merge is three-way: the file, its base (`--base`) and the current
template. Format the base and the current template as the project formats the file
first (prettier: `npx prettier --stdin-filepath <path>`), and give both the file's
own date in place of `generated YYYY-MM-DD`: a formatter that reflowed the file
would otherwise make every line an edit, and a stamped date conflicts with any
header line the template changed beside it:

```
node <skill dir>/scripts/harness-status.js <repo> --base <path> > base
cp <skill dir>/<template> theirs   # then format both as <path> is, and give both its date
git merge-file -p <path> base theirs > merged
```

Format only where the project does. Run the formatter over the base (prettier:
`npx prettier --stdin-filepath <path>`, which leaves a path its ignore file lists as
it is) and keep the formatted base only where it differs from the file in fewer
lines than the raw one (`git diff --no-index --numstat`); the template follows the
base, formatted or raw. A file the project formats stays nearer the formatted base
after an unformatted edit, and one it never formats stays nearer the raw base; a
formatter run where the project runs none makes every line it reflows read as a
project edit.

Exit 0 is a clean merge. A conflict marks both sides: where the template now carries
the project's own fix, take the template's side, and keep behaviour only this
project has as a binding or a rule. Where it marks a binding the project set, keep
the project's value and take the template's lines around it: git marks a change on
the line beside another change as a conflict.

A block entry merges on the block alone. `--base AGENTS.md#rules` prints the whole
template, so cut the block, its marker lines included, out of the file, the base and
the current template, merge the three cuts, and put the merged block back in place of
the file's. The text around the block is the project's and stays out of the merge:

```
node <skill dir>/scripts/harness-status.js <repo> --base AGENTS.md#rules > base
cp <skill dir>/templates/agents-rules.md theirs   # then format both as AGENTS.md is
for f in AGENTS.md base theirs; do sed -n '/<!-- harness:begin rules -->/,/<!-- harness:end rules -->/p' "$f" > "$f.block"; done
git merge-file -p AGENTS.md.block base.block theirs.block > merged.block
```

`[M]` **Without a manifest, build the `missing` rows yourself:** compare the repo
against the Phase C core table and the mode's set in `SKILL.md`. A component the
project already wrote its own way (its own lint, its own verify runner) is a
`legacy` keep row with a section-level proposal, not `missing`.

Every hazard gets a row too, with its fix as the proposal and `ask` as the
default. Anything that blocks applying — a held registry row, an open unit —
gets a `wait` row.

`[M]` **The base gets a row of its own.** Regenerated blocks and new rules add bytes
every session loads, and the agent-docs lint's `base` budget is a ratchet. Read the
base now (`node scripts/check-agent-docs.mjs --base`) and add what each regenerated
block adds. Where the total passes the budget, the row proposes moving text out of
the base (rationale to `docs/harness/rule-origins.md`, area rules to path-scoped
files: `harness-targets.md` › Keeping the instruction files small), or raising the
budget on the owner's word. A rule the project already states keeps its own words
and cites them in place of its why clause (`rules.md` §1). Never trim a shipped rule
to fit.

`[M]` **A legacy policy needs one owner confirmation** before it counts as
reviewed; then its status line reads `REVIEWED <date> (adopted)`. Nobody can know
whether an unstamped policy was ever read. Recognise one by what it governs, not
its heading: a never-auto section, a hot-modules or critical-code table that keys
review or merging, a locked-decisions list. Where it spans two files, the status
line goes above the copy in the harness file and the other links to it. Adopting it
in place wraps the legacy text in `policy` markers where it stands, and the
manifest records that block as `reviewed`; until it is wrapped, the status line is
its only record, and the sheet says so. No policy at all → Phase B, its rows `ask`.

`[M]` **Roles are kept by name.** The manifest maps each role to the project's
existing name; the upgrade edits that file, never installs a second one beside it.
Two files governing the same steps is the drift `rules.md` warns against. Role
keys: `runner`, `lane-a` (conformance), `lane-b` (blast radius), `lane-c` (claim
audit), `implementer`, `verify`, `rule-origins`, `log`, `follow-ups`,
`decision-log`. A legacy auditor that covers several lanes maps to each
(`"lane-b": "crosscheck-auditor", "lane-c": "crosscheck-auditor"`); when it holds
`Bash` only for lane C, propose splitting the read-only lane out.

`[M]` **The harness file is where the project keeps its process.** Generated blocks
default to `AGENTS.md`; where the project keeps process in `CLAUDE.md` on purpose —
another agent is its main runtime, or a test caps `AGENTS.md` — the blocks go there
and the sheet says so.

`[M]` **The owner's answer is the plan.** Write nothing the sheet did not approve.

## Step 3 — apply, then write the manifest

`[M]` **Only when no unit is in flight** — harness changes land between runs, never
during one (`rules.md` §1). With a registry: the status script's held rows read 0.
Without one: no linked worktree or open state file has uncommitted work; if any
does, ask.

`[M]` **Check the land order first.** A legacy runner that merges, flips a status
or writes its log row on the mainline before releasing its row is refused by the
guard the upgrade installs (`commit-guard.md` › Land order). Fix the runner in the
same upgrade, or do not install the hook yet.

`[M]` **Cores that import each other land together.** A core that imports another
(`import … from './<core>.mjs'`) is applied in the same change as that core: read
the imports of every core the sheet changes. Two sets do today: `unit-step-core`,
`unit-record-core`, `estimate-core`, `retro-core`, `retro-gather`,
`harness-due-core`, `unit-cost-core`, `run-sources`, `harness-host-core`,
`review-gate-core`, `claude-run-core` and `deploy-list-core`; and `admission` and `admission-core`. Applied one by one, a script run in
between fails on a name the newer core imports.

`[M]` **A scaffold gains a column in place.** A column the newer format adds goes
into the project's own table, where `log-format.md` places it: the header, the
separator and an empty cell in every row already there, never a second table. Then
bind the readers to the header as it now reads: `LOG_COLUMNS` in
`unit-record-core.mjs` (its names, in order), `COLUMNS` in `estimate-core.mjs` and
`EXTRA_COLUMNS` in `retro-core.mjs` (each a prefix of its column's name). A header
the project renamed keeps its names, and the bindings follow it.

`[M]` **The ignored paths are checked too.** Each path Phase C ignores (`SKILL.md`,
the `.gitignore` row) must read as ignored: `git check-ignore -q <path>` exits 0 for
the registry, `.review-work/x` and the ledger directory of each wrapper the project
runs (`.codex-runs/x`, `.claude-runs/x`: a directory by a path inside it, since git
reads an absent directory's bare name as not ignored). One that does not is a
`missing` row: the next `git add -A` commits it.

`[M]` **A merged script runs before the manifest is written.** A clean merge is not
yet a working file: a function both sides added, the project in one place and the
template in another, merges twice without a conflict, and the second declaration
stops the file from loading. A guard that cannot load fails open: Claude Code reads
a hook's exit 1 as a non-blocking error and runs the command. So each merged script
passes `node --check <path>` (`bash -n <path>` for a shell script) and its own test
(`node --test scripts/lib/<name>.test.mjs`, merged in the same change). A duplicate
is a conflict git did not mark: where both copies do one job, the template has taken
the project's fix, so keep the template's copy; where they differ, ask. A project
test that pins what the template changed (a message, the rule that refuses a
command) fails as well: the owner keeps the project's value or takes the template's.

`[M]` After applying, write `.agents/harness-manifest.json` and commit it with the
change. From v14 it is a handover: `harness migrate` reads it, carries its values into
`.agents/harness.json` and deletes it with the copies (› Upgrading to v14):

```json
{ "schema": 1, "skill": "harness-bootstrap", "skillVersion": 14, "generated": "<date>",
  "modes": ["change"], "targets": ["claude", "codex"],
  "roles": { "runner": "task-runner" },
  "entries": [
    { "path": ".agents/skills/task-runner/process.md", "block": "gates", "kind": "generated", "sha256": "<hex>" },
    { "path": "AGENTS.md", "block": "policy", "kind": "reviewed" },
    { "path": ".githooks/pre-commit", "kind": "generated",
      "template": "templates/harness-guard.sh", "templateSha256": "<hex>", "sha256": "<hex>" },
    { "path": "docs/harness/log.md", "kind": "scaffold" } ] }
```

| `kind` | Means | An upgrade may |
|---|---|---|
| `generated` | written by this skill from a template or a reference | replace it while its hash matches |
| `scaffold` | created once, then the project's (registry, log, follow-ups, decision log) | add structure the newer format needs, never rows |
| `reviewed` | owner-approved, earned, or a kept legacy file (policy, risk map, merge policy, earned rules, the project's own runner) | nothing without the owner |

`[M]` A foundation-stage install (`foundation.md`) adds `"stage": "foundation"` and
`"flipAfter": "<the pass-signal unit's id>"`; the flip sets `"stage": "full"`. A
manifest with no `stage` is `full`.

`[M]` **Hash after the formatter.** Take each hash from `harness-status.js --hash`
**after** the project's formatter has run on the file, or the first formatting pass
reads every file as edited. Hashes are over LF-normalised text; a block's hash
covers the text strictly between its markers. `templateSha256` is the same command
run on the skill itself: `node <skill dir>/scripts/harness-status.js <skill dir>
--hash templates/<file>`.

`[M]` **A kept row keeps its old hashes.** A `keep` row's `sha256` and
`templateSha256` stay as the old manifest recorded them. Re-hashed, a kept edit
reads `unchanged` and the next upgrade regenerates over it; a `templateSha256` moved
to the current template makes the next merge read the template's changes as the
project's reverts, and keep them. A merged row records the template it merged in
(`templateSha256`) and the merged file (`sha256`); a replaced or generated row is
hashed fresh.

`[M]` **Entries no template covers.** A harness file the project wrote itself in
place of a template (its own agent-docs lint, its own runner) is a `reviewed` entry
with no `template`: an upgrade proposes section-level changes and never merges into
it. The entry names the templates it stands in for in `replaces` (one path or a
list, for example `"replaces": ["templates/scripts/check-agent-docs.mjs",
"templates/scripts/lib/check-agent-docs.test.mjs"]`), so `harness-status` does not
report them as not installed; it reads `replaces` only on such an entry. An entry whose file the project deleted reads `missing`: ask whether to generate
it again or drop the entry. A renamed file moves its entry, `template` and
`templateSha256` included, to the new path.

`[M]` **What is not an entry.** A symlink (record its real file); a shared JSON file
the project also edits, such as `.claude/settings.json` — record the hook entries
you added in the report, or the first permission change reads `edited`; the
`prepare` line in `package.json`.

## Markers in shared files

`[M]` In files the project also writes (`AGENTS.md`, `CLAUDE.md`), generated
sections sit between markers on their own lines, never nested:

```
<!-- harness:begin gates -->
...
<!-- harness:end gates -->
```

Ids: `rules`, `types`, `tiers`, `gates`, `policy`, `risk-map`, `merge`, `stops`,
`scope`, `context`, `triggers`, `do-not-adopt`, `commands`, `models`, `claude`, `run`,
and `earned` — the empty slots the log fills (Hot-small, tripwire numbers, the
milestone cap), always of kind `reviewed`. Everything outside the markers is the
project's, and an upgrade never touches it. **Wrap only blocks this skill writes**:
legacy text the project wrote stays outside markers until the owner adopts it, and
an adopted block is `reviewed`.

`[M]` Files the harness owns outright — the runner skill, the auditors, the guard,
the hooks, the scripts — are entries without a block; the runner's `process.md` holds
blocks, each an entry of its own. Never put a stamp comment in
a `SKILL.md`: frontmatter must be the first line.

## Hazards and their fixes

| Hazard | Fix to propose |
|---|---|
| `registry-no-markers` | add `<!-- harness:active -->` / `<!-- /harness:active -->` around the active table (`commit-guard.md` › Migrating a legacy registry) |
| `guard-missing`, `guard-snippet-only`, `lock-missing` | install the registry and the git hook; delete the snippet once the hook is tested |
| `merge-unguarded` | install the same guard as `pre-merge-commit` (`commit-guard.md`) |
| `ref-unguarded` | install the same guard as `reference-transaction`; with husky, the `prepare` step writes its stub (`commit-guard.md` › Installing) |
| `hooks-path-relative` | `git config core.hooksPath "$(cd "$(git rev-parse --git-common-dir)/.." && pwd -P)/<path>"` (the main checkout's, from any worktree, where the common git dir is a `.git`; else the main checkout's absolute path), and the same line in the setup or `prepare` step; with husky, after `husky` |
| `hooks-path-missing` | a moved clone: run the install line again |
| `id-pattern-truncates`, `id-pattern-invalid` | bind `ID_PATTERN` to the full id shape and run the self-test (`commit-guard.md`); until then the guard refuses the branches that own those rows |
| `skill-link-drift`, `skill-unlinked` | one real file under `.agents/skills/`, a committed relative symlink under `.claude/skills/` — unless the two copies are deliberate per-agent wrappers over one shared script (`harness-targets.md`); then keep both and say so. A directory becomes the symlink in two commits, the removal and then the link, where a pre-commit tool such as lint-staged stashes the tree; a copy serves where the project refuses committed symlinks |
| `agents-md-codex-truncation`, `claude-md-large` | move rationale to `docs/harness/rule-origins.md` and area rules to path-scoped files (`harness-targets.md`). The script reads a raised `project_doc_max_bytes` from the Codex config |
| `state-file-over-budget` | an open unit: move closed findings to the follow-ups doc (`scope-guard.md`); a closed unit: archive its state file (`docs/plans/archive/`) — the budget binds open units |
| `readonly-agent-has-write-tools` | drop `Bash`, `Edit`, `Write` from `tools:`, or drop the claim. An auditor that needs a diff gets it written into its brief, so it needs no `Bash` |
| `hook-undocumented-var` | rewrite the hook to read its stdin JSON — until then it acts on nothing |
| `secret-in-agent-files` | move the value into the project's secret store, and rotate it if the file was ever committed: history keeps it. The report masks it; never repeat it |
| `policy-no-status` | the one-time owner confirmation above |
| `keyword-commit-hook` | remove it: a hook that checks for tags the agent writes itself is keyword matching (`rules.md` §3) |
| `marker-unbalanced` | fix the pair before anything else; hashing depends on it |
| `manifest-invalid` | regenerate the manifest from the status report: every entry re-assessed, kind `reviewed` until the owner decides |
| `template-not-installed` | each template it names is a core one newer than the install's `skillVersion`, or an older or optional one that a new file, or one the install keeps, imports (or a kept shell template runs): install it (`SKILL.md` › Core, the row that names it), with its manifest entry; where a reviewed entry the line names is the project's own file in its place, name the template in that entry's `replaces` and install nothing |
| `template-never-installed` | each core template it names shipped at the install's own `skillVersion` or before, the install never took it, and nothing it keeps or this upgrade installs imports it: not this upgrade's work. Install nothing, add one follow-up row naming the files for the owner (install them as a unit of their own, or name them in `replaces` on the project's own file), and do not stop. A block the upgrade regenerates leaves out the steps that run them (for `intake.mjs`, the Intake type and its Gate 1 line) |
| `template-unrecorded` | an entry that is not `reviewed` holds the template's file and records no `template` (a rules block from before templates were recorded): record `template` on that entry, and `templateSha256` when the upgrade regenerates it from the current template; nothing to install |
| `agent-effort-unpinned` | add `effort: high` to the agent file's frontmatter: without it the agent inherits the session's level, and a session at `max` reaches every reviewer |
| `agent-model-unpinned` | add `model:` to the agent file's frontmatter (`opus` for judgment, `sonnet` for bounded work): one dispatch in ten names no model, and without a pin those run on the session's Opus |
| `effort-above-high` | lower it to `high` — an agent file at `xhigh` or `max`, or `CLAUDE_CODE_EFFORT_LEVEL` / `effortLevel` above `high` in the project's settings; raise effort per question, never per session (`gate-design.md`) |
| `host-models-missing` | write `.agents/harness-models.json` from `templates/harness-models.json`, with an entry for each host the project runs on (the hosts it lists), not for every manifest target (`gate-design.md` › Model and effort); step 0 reads it through `harness-host.mjs`, which flags the session's own host |
| `second-family-absent` | name the host's second family in the models file and install its wrapper — `codex-run.mjs`, or `claude-run.mjs` under a host other than Claude Code (`cross-model.md`); until then every cross-family pass on that host is `degraded`. A host the project never runs on is an entry to drop: the template lists every host |
| `preflight-missing` | run the phase preflight for the phase under way (`preflight.md`) and commit its report at `REPORTS.preflight` in `harness-due-core.mjs` (default `docs/harness/reports/preflight-<phase>.md`); its escalations go to the next Gate 1 |
| `sweep-overdue`, `retro-overdue`, `hygiene-overdue` | install `harness-due.mjs` where it is absent (steps 0 and 9 run it), commit each report at `REPORTS.<kind>` in `harness-due-core.mjs` (default `docs/harness/reports/<file>`) — never a gitignored directory — written in the background, never as a unit |
| `p3-queue-aging` | the upgrade unit marks the open P3 rows outside any diff `dropped — v10, P3 outside the diff` (`scope-guard.md` › Filing OUT). Follow-ups spread over many files are bound or merged into one doc first |
| `foundation-stage-has-tests` | the pass-signal unit landed and the flip did not run: claim the flip as a `harness/` unit (`foundation.md`) |
| `stakes-line-missing` | ask the owner for the `Stakes:` line and open the policy block with it (`policy-derivation.md`); until then every reviewer brief judges severity with no threat model |
| `block-in-base` | move the run's blocks to `.agents/skills/task-runner/process.md` (`harness-targets.md` › The run's blocks) and write the `run` block in their place |

## Version table

What each skill version changed, so an upgrade knows what is new since the
manifest's `skillVersion`. An install with no manifest is v1 or earlier.

`[M]` **A reference change takes a version.** Once an install holds a version, a
release that changes a reference an entry is generated from, or what an installed
script decides, takes the next version and a row here. The template state (Step 1)
reads templates only, so the row is the only record that a reference-generated
entry is stale, and the sheet's list of what the owner reviews again.

| Version | Shipped in | Changed |
|---|---|---|
| 0 | before this skill | change installs written by hand (a tiered change workflow, cross-check lanes, a verify runner): everything in v2 is new to them except what the fingerprints show |
| 1 | up to 2.2.1-js.4 | plan mode only: task runner, commit guard (repo-wide lock), two gates, conformance and claim auditors, registry, harness log, context-budget hook (Stop + UserPromptSubmit, recommended a new session), first-line stamps |
| 2 | 2.2.1-js.5 | change mode beside plan mode; task types; tiers Trivial · Small · Full (Standard became Small); risk map and merge policy in Phase B; scope guard, decision log and committed state file; lane B `blast-radius-auditor`; test honesty in the claim auditor; guard `SCOPE=repo\|checkout` with Branch-cell matching, case-insensitive ids and a `pre-merge-commit` hook; context-budget v2 (PostToolUse, no hand-off); `run-gates.sh` with counted gates, `check-agent-docs.mjs`, `codex-run.mjs`, `command-guard.mjs`, the review workflow; manifest and markers replace stamps |
| 3 | 2.2.3-js.3 | the cost study's lineup (`gate-design.md` › Review lineup): per-slice review by the second family, one Opus code-reviewer per unit, lane B inside the adversarial pass (the Opus auditor is the fallback), `database-reviewer` on migrations only, the language lens folded into the code-reviewer, `pr-test-analyzer` on Sonnet; fix rounds by `review-gate.mjs` — P3s to one sweep, re-reviews over the fix diff, at most two Opus rounds; `docs-drift.mjs` (8a) and `unit-record.mjs` (8b), claim audit on product claims; the state file's shape; `effort: high` and the Tool discipline section in every agent; `/clear` + resume at owner waits; the milestone split; six Cost rules; the log's *Yield by source*; hazards `agent-effort-unpinned` and `effort-above-high`. Generated blocks and agents from v2 are replaced or get section proposals |
| 4 | 2.2.3-js.4 | owner questions by class (`gate-design.md` › Who decides): P and C asked as decision cards, T decided and listed at Gate 2 as *Decided for you*, H turned into rules; the decision row's `Class` and `Reversal cost`; deliverables with `Demo:` lines, one per coordinator context; the second family as the first builder of cold work and fixes, `--writer` required on every `review-gate.mjs` kind (claude, codex, sonnet or mixed), the `executor:` override; the sandbox section (`cross-model.md`); `run-gates.sh` result reuse by tree, single-flight lock and instant-fail note; `unit-cost.mjs` and `estimate.mjs`; the log's Deliverable, Owner wait and Cost columns and a `unit-record.mjs` row that fits them; three rules (owner decides only the owner's, never re-run a passed tree, deliverables); hazard `agent-model-unpinned`. Generated blocks, agents and scripts from v3 are replaced or get section proposals; the policy and gate-table blocks are `reviewed`, so their rows are proposals the owner re-reviews |
| 5 | 2.2.3-js.5 | step markers (`unit-step.mjs`), `unit-cost.mjs --times` and `--by-step`, `unit-record.mjs --steps`; the learning loop: `retro.mjs` and `run-sources.mjs`, Phase E's weekly retro and Phase F, the skill's own `retro-weekly.mjs` (`learning.md`); the context defaults (`context.md`): the budget hook warns at 220K, sits 40K under the auto-compact window, says nothing after a compaction until the next reply, and past 150K sends an owner gate as text; `check-agent-docs.mjs`'s base and citations checks (its ninth and tenth); due-checks at steps 0 and 9 (`harness-due.mjs`), the P3 batch and the hygiene unit (`hygiene.md`); the machine sweep (`machine.md`, the skill's own script) and the optional leftover-processes hook; `run-counted.mjs` behind every counted gate, `run-gates.sh --snapshot` and its colour strip; the edit guard; the tests of the guards, the budget hook and `run-gates.sh`, shipped to `scripts/lib/` and run by the counted `harness` gate; `unit-stack.sh`, bound to the commit guard's registry path; a `Traps:` line in every brief; the Intake type (`intake.md`, `intake.mjs`: unit 1's Gate 1 automatic while the approved request and its Scope block are unchanged); per-host models (`.agents/harness-models.json`, `harness-host.mjs`), `claude-run.mjs` as the second family under another host, `.codex/agents/<name>.toml` where Codex is a target; `review-gate.mjs --writer` by role on any host (`main`, `bounded`, `second` or `mixed`; on Claude Code `claude`, `sonnet` and `codex` still name them) and `--host`, and its P3 decision `p3-batch` (was `sweep`); hazards `preflight-missing`, `sweep-overdue`, `retro-overdue`, `hygiene-overdue`, `p3-queue-aging`, `host-models-missing` and `second-family-absent`. Generated blocks, agents and scripts from v4 are replaced or get section proposals |
| 6 | 2.2.3-js.8 | the fixes from the v5 installs. The guards refuse what v5 let through: `push --no-verify`, a hook path set through the environment, `git` behind `command`, `exec` or `time`, a second-family run sent to the background with `&` (built-in rule `codex-background`), an indented patch header, every env-file form, and in either scope the merge of a branch that still holds a row; each hook file runs the guard first and passes its refusal on. The review gate reviews tests and the harness's instruction files (a unit of only those under a critical path at the full tier), and a P3 batch over critical code gets the Opus reviewer. `run-counted.mjs` fails a test file that registered no tests and forwards a stop signal; `run-gates.sh` keys reuse on `NODE_OPTIONS`; `unit-cost.mjs` counts a streamed message by its fullest copy and both run ledgers by the unit's worktree; the retro warns where a figure reads zero for a fixable reason, dates rows past re-indents and moves, and reads the follow-ups' columns as bound; step ids take one `/`; the FULL verify ends step 8a; `codex-run.mjs` keeps `max` behind `--allow-max`; each CLI in `scripts/` takes `--help`, and `check-agent-docs.mjs` refuses an argument it does not know; `harness-status.js` reports each entry's template state and prints its base (`--base`). Template-backed entries from v5 merge three-way (Step 2); the rest of an upgrade to v6 is in *Upgrading to v6* below |
| 7 | 2.2.3-js.10 | the owner's eight: **decision first** at the claim, each card fact with its source (`scope-guard.md` › The decision sheet); OUT **filed or dropped** (› Filing OUT), the close-out listing the new rows only; the Impact Analysis's `found by` and `proof` cells and Small's one-line IA; the plan's **Drawbacks** and one **plan critique** by the other family (`cross-model.md` › The plan critique); the **simplicity lens**, once per family (`gate-design.md` › Review lineup); Hot-small runnable once its cap is filled, the rule audit looking (`learning.md`); `unit-step.mjs` refuses a marker on the wrong checkout (exit 1), with `--check` and `--where`; the state file's `Worktree:` line and the resume command naming the unit; `codex-run.mjs` and `claude-run.mjs --status` over a run sidecar (`lib/run-status.mjs`), `machine-sweep.mjs --status`, and "is it still running" answered from those commands. The rest of an upgrade to v7 is in *Upgrading to v7* below |
| 8 | 2.2.3-js.11 | a run finishes without the owner: the owner never manages the context — the budget hook silent on `Stop`, no `/compact` or `/clear` offer anywhere, reading-heavy steps to subagents past the warning (`context.md` › No hand-off); the **session-resume hook** on `SessionStart` (held and parked units, their `## Next`, open `Q-n` cards, grant and stop lines); the **queue run** (`/task-runner` resumes, then the queue; `<unit> only` for one unit; it stops only on a command's word); gates **park** their unit and the run moves on (`gate-design.md` › Parking a unit: the registry's parked table, `harness-due.mjs`'s `INBOX` lines, answers in one message); the **run grant** (since v10 the standing grant, `gate-design.md` › The standing grant: merge clean Full, push after merge, the recommendation on reversible P cards; never what the section excludes); the state line that ends a run's turn; the retro's owner-touch figures (`learning.md`). The rest of an upgrade to v8 is in *Upgrading to v8* below |
| 9 | 2.2.3-js.12 | the process fits the stakes and reaches product code first: Phase A's **stakes line** and forecast; the **short foundation** (`foundation.md`: the skeleton is the pass-signal unit, the flip follows it at once, `Paths:` lines feed the re-derive, no other harness unit first); the **harness lane** (`runner.md`, `review-gate.mjs --tier harness` over `HARNESS` paths); cadences count product landings and none is due in foundation (`harness-due.mjs`); severity judged against the stakes line, critical entries citing a harm, the narrowed tier test and taste as a card (`gate-design.md`, `policy-derivation.md`); the claim audit over **behaviour claims**, one round, record prose quote-or-delete at 8b (`claim-auditor.md`); **batched rows** (`runner.md`, the state file's `Rows:`); an owner's own push as a fact; the plan check only when the approach is open; the run's blocks in `process.md` (`harness-targets.md`); `estimate.mjs --log` repeatable; the retro's self-reference share and product rows per day; hazards `stakes-line-missing` and `block-in-base`. The rest of an upgrade to v9 is in *Upgrading to v9* below |
| 10 | 2.2.3-js.13 | the run waits on the owner only where the owner must decide: the **standing grant** and the digest (`gate-design.md` › The standing grant), the decision rows' `By` and `Card kind`; **`production: none \| live`** on the stakes line; the **landing check** (`review-gate.mjs --landing`, `lib/snapshot-tree.mjs`, the guard's refusal, the guard also as `reference-transaction`); rounds 3 to 5 as adversarial, redesign and cut; the **relevance test** and the **harness freeze**, reports never units (`runner.md`); `harness-due.mjs`'s new lines; budgets that warn; an absolute `core.hooksPath`; a landing whose host names itself nowhere counts no review row; hazards `grant-line-missing`, `push-deploys-missing`, `production-missing`, `grant-without-machine-gates`, `ref-unguarded`, `hooks-path-relative` and `hooks-path-missing`. The rest is in *Upgrading to v10* below |
| 11 | 2.2.3-js.14 | the owner is asked last and once: the **owner key** (`commit-guard.md`; the command guard asks for `HARNESS_LANDING=owner git merge --no-ff` and a deploying push, refuses any other form, and adds `unbounded-wait` and `full-verify-executor`); **asks are the run's last action**; **task first** (`harness-due.mjs --claim` prints only `DUE preflight` and `WAIT`, the plain run once at the end of the run, reports only once the product queue is empty; the `HOLD` valve goes); unsure → the grant on reversible C cards; the local dev stack is the agent's; **act, don't warn** (the leftover hook reaps and reports on every Claude Code install, the memory notice goes; admission and a gate timeout in `run-gates.sh`, FULL only by the session; `DISK_MIN_GB` 10); known reds; session-resume on UserPromptSubmit; `.gitattributes` union merges for record docs; cleanup on the owner's word. The rest is in *Upgrading to v11* below |
| 12 | 2.2.3-js.15 | pay only for the steps that find: a round that fixed only P2s is **`defer`** on cold code and on critical code from round 3 (`gate-design.md` › the fix-round table); Small's lane A carries the **claim checklist** and the claim audit is Full only; the **Opus `code-reviewer`** reads what the second family wrote, a Sonnet one only when the second family is unavailable; lane B's Opus auditor only when a reader sits outside the diff; **known reds in code** (`run-gates.sh` prints `KNOWN`, run-counted prints the failing tests); codex-run's **`refused`** (exit 5, that pass on Opus) and **verdict copies**, the retro's *Yield by step*; session-resume names only this checkout's row, and an executor's run that would be FULL exits 99; the guard trusts a fetch into the mainline on git before 2.50; the own skill **coordinate-sessions**. The rest is in *Upgrading to v12* below |
| 13 | 2.2.3-js.16 | the owner at deploy, not at every merge: never-auto product code **merges when green** with a `Never-auto:` trailer and reaches the owner on the **deploy list** (`deploy-list.mjs`, `gate-design.md` › The deploy list); the **owner key for `GUARDS` only**, asked in chat first and raised by the session; `NONE` becomes **`RE-REVIEW`** where a critical path was never read; reversible kinds decided, a card asked at most twice then `OWED`; **state lines that name who waits**; **one FULL per unit, last** (8a docs, 8b record, 8c claims on Sonnet for critical code, 8d FULL verify), `RECORDS` reused at the land and the merge; the `paths` gate mode, `GATE_JOBS`, `RETRY_FLAKY`, the host-wide FULL lease; `SCOPE=checkout` by default; per-slice review only on critical slices and fix rounds counted and capped; `credential-read`; state committed at three points; regenerated from `runner.md`, `gate-design.md`, `context.md`, `scope-guard.md` and `claim-auditor.md` |
| 14 | 2.2.3-js.18 | one runtime per host instead of a copy per repository: the **`harness` CLI** under `~/.agents/harness/runtime/<v>` with a `current` link and a shim (`harness install`, `doctor`, `rollback`, `migrate`); the repository keeps **`.agents/harness.json`** (its values only, read by `templates/scripts/lib/bindings.mjs`, tested by `templates/scripts/lib/bindings.test.mjs`), four git stubs and a short project page; the hooks in user settings, silent outside a harness repository; the daily iteration review (`harness review`), test time (one FULL per landing, `harness tests time`), the generic guard (`harness guard matrix`) and the runner's queue and stop rules. The rest is in *Upgrading to v14* below |
| 2 · foundation | 2.2.1-js.11 | the foundation stage for repositories that are documents only (`foundation.md`): manifest `stage` and `flipAfter`, hazard `foundation-stage-has-tests`; the rules block copied from `templates/agents-rules.md`; Phase C fits the project's tooling, lets project rules tighten tiers, and ends with a fresh-agent review of the install. Additive — `skillVersion` stays 2 |

`[M]` **Skipping versions.** An install takes every row above its manifest's
`skillVersion` in one upgrade — a v13 install the v14 row, a v12 install the v13 and v14
rows, a v11 install the v12 to v14 rows, a v3 install the v4 to v14 rows, a v2 install the v3 row as well — on one sheet, never one upgrade per version. A component more than
one row changed gets one sheet row, proposed from the current template; its older
form is never installed on the way. What a skipped row changes in a block the
manifest records as `reviewed` (the policy; the gate table where the owner reviewed
it) reaches the owner as proposals; v4's log columns (Deliverable, Owner wait,
Cost) and decision-row columns (`Class`, `Reversal cost`) are structure the
scaffolds gain, in place (Step 3). An install
with no manifest starts from the fingerprints (Step 1): its entries are `legacy`,
and the current core table names what is `missing`. The upgrade ends as an install
did up to v13: `harness-due.mjs` and `harness-host.mjs` run once, and the manifest
written at `skillVersion` 14. `harness migrate` then moves it to the runtime, so every
upgrade ends at `harness migrate --check` (› Upgrading to v14).

`[M]` **The upgrade cadence.** An install upgrades only between units, and only
when a defect in its version costs product work or the owner asks; a new version
alone is not a reason. A version with an owner card is piloted on two installs
before any other; one without goes to every install the owner names (v11 went to
all of them). There is no fixed pace, so each version is built to cost an install
nothing.
> Origin, the v10 study: nine versions shipped in five weeks, and in three installs
> 6 of 7 merged units were harness units, the upgrades among them.

### Upgrading to v6

`[M]` **What regenerates.** An entry generated from a reference v6 changed is
regenerated and diffed (Step 2): `docs/harness/rule-origins.md` (`rules.md` §1; it
opens with a line saying a bare `<name>.md` it cites is this skill's reference), the
`context` block (`context.md`; its Tool discipline section is unchanged, so the
agents' copies stand), the `scope` block (`scope-guard.md`), the blocks Phase C
writes from `gate-design.md`, the runner skill and the implementer agent
(`runner.md`), the claim auditor (`claim-auditor.md`), `CLAUDE.md`
(`harness-targets.md`), and a preflight, sweep or hygiene skill the project
generated (`preflight.md`, `sweep.md`, `hygiene.md`). The `rules` block comes from
a template (`templates/agents-rules.md`, 8 bytes longer): where the manifest records
that `template`, the block reads `template newer` and merges as Step 2 merges a
block; where it records none, the block is regenerated and diffed with the rest.
Where Codex is a target, each regenerated agent's
`.codex/agents/<name>.toml` takes the new brief as `developer_instructions`, with
`model` and `model_reasoning_effort` still from the models file
(`harness-targets.md` › Codex). The lane A and lane B auditors stand, and their
Codex files with them. The risk map is `reviewed`, so the one list of the harness's
own critical paths (`policy-derivation.md`) reaches the owner as a proposal. On a
ZCode host the command and edit guards wire into `.zcode/config.json`, with
`hooks.enabled: true` (`harness-targets.md` › ZCode): a `missing` row where the
project has not wired them. The registry keeps its columns: the guard finds
`Branch` and `Worktree` by name, so a `Task` column stays.

`[M]` **New bindings, each defaulting to v5's behaviour but two.** `MAINLINE` in the
commit guard (`main`); `CODEX_CANDIDATES` in `codex-run-core.mjs` (`.local/bin/codex`
under the home directory, tried before `codex` on `PATH`; `CODEX_BIN` still comes
first); `TIER_WORDS` in `estimate-core.mjs` (`trivial`, `hot-small`, `small`, `full`,
`docs`); `STATUS_COLUMNS`, `STATUS_WORDS`, `SEVERITY_COLUMNS` and `FILED_AT` (`null`,
off) in `retro-core.mjs`; `INSTRUCTIONS` in `review-gate-core.mjs` (`AGENTS.md`,
`CLAUDE.md`, `.claude/`, `.agents/`, `.codex/` and `.zcode/`, reviewed as code
whatever `NON_PRODUCTION` says); `LOG_COLUMNS` in `unit-record-core.mjs` (the header
in `log-format.md`). The two: v5 ran `codex` from `PATH` (bind `CODEX_CANDIDATES` to
`[]` to keep that), and v5 skipped the instruction files as docs, which v6 reviews
(*What the owner reviews again*). `FOLLOW_UPS` may now be a list, `PHASE_OF` a
function from a row id to its phase or `null`, and a project rule in the command
guard reads `env` and `background` too. Bind each where the project differs:
`MAINLINE` to its mainline, `LOG_COLUMNS` to its log's header.

`[M]` **The shipped tests bind their own values.** The tests of the command guard,
the budget hook, the commit guard, the due-checks, the review gate and the records
hold a `[B]` block of the values the file they test is bound to (`EXPECTED`,
`HOOK_FILES`, `EXPECTED_CRITICAL` and the like), and the estimate and retro tests
build their fixtures from the core's bindings. A test the project edited only to
re-pin its bound values takes the template's test, its `[B]` block bound to the
same values; those re-pins are where its merge conflicts.

`[M]` **Where else the merge conflicts.** Where the project set the binding: the
commit guard's `SCOPE` (`MAINLINE` follows it) and its test's `MERGE_GUARD`
(`HOOK_FILES` follows it); the edit guard's `PROTECTED` (its env pattern changed:
keep the project's entries, take the pattern; since v14 the guard checks `PATTERNS`,
the `BUILT_IN` patterns always and then the usable entries of a `PROTECTED` binding,
which holds only the project's own and can only add);
`check-agent-docs.mjs`'s `budgets`, `statePattern` and `pathPrefixes`; `docs-drift-core.mjs`'s
`IGNORE_TOKENS` (`bun.lock`) and `GENERIC` (`decide`); `estimate-core.mjs`'s
`TIERS`; `harness-due-core.mjs`'s `MAIN`, `PHASE_OF` and `COMMANDS` (whose defaults
now name the reference that holds each procedure); `harness-host-core.mjs`'s
`MODELS_FILE`; `retro-core.mjs`'s `REPORTS_DIR` and `PLANS_DIR`;
`review-gate-core.mjs`'s `TESTS`; `unit-record-core.mjs`'s `MAX_COMMITS`. Every
budget key is present after the merge, a number or `null` (off): a `CONFIG` from
before v5 has no `base`, so set it or make it `null`.

`[M]` **What the owner reviews again.** A unit of only tests or instruction files is
reviewed, no longer skipped, and at the full tier under a critical path;
`--writer bounded` covers Opus and Sonnet together, and `mixed` means the second
family wrote part of it. The commit guard refuses, in either scope, the merge of a
branch that still holds a row: the runner releases first (`commit-guard.md` › Land
order). The edit guard refuses `.envrc`, `prod.env` and the other env-file forms. A
second-family run goes to the background by the host's own option, never `&`.
`run-counted.mjs` fails a test file that registered no tests, which it used to count
as a pass. A run under another `NODE_OPTIONS` is not reused. Cost with subagent work
reads higher, since a streamed message counts by its fullest copy, and both run
ledgers count the unit's worktree only. `codex-run.mjs` runs `max` as `xhigh` unless
`--allow-max` is given. `check-agent-docs.mjs` exits 2 on an argument it does not
know, so a gate that passes one fails until it goes. The FULL verify ends step 8a,
so its time moves from step 8 to 8a in the by-step figures: compare the two steps
together across the upgrade. Once per machine, run `retro-weekly.mjs --install`
again (`learning.md` › The weekly job), so the job carries `CODEX_HOME`. From v14
`harness install` removes that job and schedules the iteration review instead
(`learning.md` › Schedule).

### Upgrading to v7

`[M]` **What regenerates.** The `scope` block (`scope-guard.md`: OUT filed or
dropped), the runner skill and the implementer agent (`runner.md`: decision first,
the checkout first at step 0a, the marker refusal, the Impact Analysis cells, the
Drawbacks and plan critique, step 10's still-running line), the blocks Phase C
writes from `gate-design.md` (the simplicity lens in the code-reviewer's brief,
Hot-small), and the `context` block (`context.md`: the resume command names the
unit). Each regenerated block is written no longer than the one it replaces, so a
base at its budget stays there: check it with `check-agent-docs.mjs --base`. A
project that wrote decision first itself, as a step 0 item of its own, ends with
one copy: the three-way merge takes v7's where the two say the same. The `gates`
and `risk-map` blocks are `reviewed`: what v7 changes there reaches the owner as
proposals. The foundation stage is unchanged: every unit is still Full.

`[M]` **New files and bindings.** `scripts/lib/run-status.mjs` and its test, with
whichever wrapper the project has: both wrappers import it, so a wrapper copied
without it fails every run. `MAIN_CHECKOUT_STEPS` in `unit-step-core.mjs` (`0a`,
`0` and `10`): an install whose step ids differ, such as an eleven-step runner that
lands at `11`, binds its resume, claim and teardown steps there. Both ledgers' rows
gain `out` and `run` fields, and their `running/` directories sit inside the ignored
ledger directories. Where the review workflow is installed, its new template gives
the Full quality reviewer the simplicity lens. Once per machine, run
`machine-sweep.mjs --approve <ids>` again with the categories already approved: it
refreshes the installed copy (`machine.md`), which gains `--status`.

`[M]` **What the owner reviews again.** `unit-step.mjs` exits 1 on a marker outside
`MAIN_CHECKOUT_STEPS` when the branch carries neither the unit id nor the one the
state file's `Branch:` names, where it used to exit 0 or 2; a marker outside a git
checkout warns. A unit in flight from v6 already has its `Branch:` line, so its own
checkout passes and only a wrong one is refused. Follow-up rows are filed only as
Filing OUT says, so the follow-ups doc grows slower; the upgrade drops nothing
already filed. **Land it between runs**, so that no step meets the new refusal
halfway.

### Upgrading to v8

`[M]` **What regenerates.** The rules block (`templates/agents-rules.md`: the hand-off
rule now names `/compact` and `/clear`, plus the next-ready-unit rule and the state
line; the block is 31 bytes shorter than v7's), the runner skill (`runner.md`: the
queue run in Shape, parking at Gate 1 and Gate 2, step 0a for an answered parked
unit, the write-set check against parked rows, step 10's next ready unit), the
`context` block (`context.md` › No hand-off: no keep-line, no `/clear` offer), the
`scope` block's state-file lines (`Grant:`, `Stop:`, `Parked:`) and the blocks Phase
C writes from `gate-design.md` (how the cards reach the owner, parking, the run
grant). A `/clear` or `/compact` offer in the project's own words is removed
as well. Each regenerated block is written no longer than the one it replaces:
check it with `check-agent-docs.mjs --base`. The `gates` block is `reviewed`: the
merge policy's push line and the run grant reach the owner as proposals.

`[M]` **New files and bindings.** The context-budget hook and its test: `Stop` is
silent now, so a v7 settings entry on `Stop` runs and says nothing, and the upgrade
removes it. The session-resume hook, its test and its settings entry, optional and
default yes on Claude Code (`context.md` › The session-resume hook), its `REGISTRY`
bound with the guard's and `STATE_DIR` with `unit-step-core.mjs`'s `STEPS_DIR`. The
registry gains the parked section after the active one (`gate-design.md` › Parking a
unit), added while no row is held. `harness-due-core.mjs` gains `REGISTRY` and the
`INBOX` line. The retro scripts and their test regenerate: the digest gains three
owner rows (`learning.md` › The retro).

`[M]` **What the owner reviews again.** Push stays the owner's unless a kickoff's
`Grant:` line covers it, for that run only (since v10 the standing grant, `gate-design.md` › The standing
grant). After a
land the runner starts the next ready unit itself; `/task-runner <unit> only` keeps
v7's one-unit run. A gate parks its unit and the run goes on, so the answers come
in one message. **Land it between runs**, with no row held or parked.

### Upgrading to v9

`[M]` **What moves.** The `types`, `tiers`, `gates`, `stops`, `scope`, `context`,
`triggers` and `models` blocks move to `.agents/skills/task-runner/process.md`
(`harness-targets.md` › The run's blocks), each under its own markers, and the
manifest entry takes the new `path`. A block whose hash matches moves unchanged; an
edited block moves with its edits, shown to the owner as a diff; a block of kind
`reviewed` moves unchanged too, its words the owner's and only its file new, and the
diff shows the move. Where the blocks live in `CLAUDE.md` (› Step 2), they move from
there. The `run` block, kind `generated`, takes their place, and each citation of a
moved section is repointed to `process.md`. Then `check-agent-docs.mjs --base` reads
the smaller base: the `AGENTS.md` and `base` budgets come down to the new sizes rounded
up to the next 1,024 bytes, and the new `process.md` budget is set the same way.

`[M]` **What regenerates.** The rules block (`templates/agents-rules.md`: the record
rule), the runner skill and the implementer agent (`runner.md`:
the harness lane, batched rows, the owner's own push, the plan check), the claim
auditor (`claim-auditor.md`: behaviour claims, one round), the `scope` block's
`Rows:` and `Paths:` lines, the blocks written from `gate-design.md` (the tier test,
the severity paragraph, the lane's rows; proposals where the block is `reviewed`), and
the scripts with their tests:
`review-gate-core.mjs` (`HARNESS`, `--tier harness`), `harness-due-core.mjs` and
`harness-due.mjs` (product landings, the foundation stage), `estimate.mjs`,
`retro-core.mjs`, `unit-record-core.mjs` (`Rows:`), `check-agent-docs.mjs`
(`process.md`) and the session-resume hook (it names `process.md` after a
compaction).

`[M]` **New bindings.** `HARNESS` in `review-gate-core.mjs`, the instruction files
and the harness's own scripts and records; a path the project keeps them under is
added there. In `check-agent-docs.mjs`, `processFile` and the `process.md` budget
key, set to the moved file's size rounded up to the next 1,024 bytes (the template's
24576 is a placeholder). `EXTRA_COLUMNS` in `retro-core.mjs` gains `deliverable`,
which the product-rows figure reads. Before the upgrade, `harness-status.js` lists a
block still in `AGENTS.md` under `upgrade proposals`, not as a hazard.

`[M]` **What the owner reviews again.** The `Stakes:` line, a C card, since the
policy block is `reviewed`. Each critical entry that cites no harm and no never-auto
category, with a proposed demotion to standard. In an install still at stage
`foundation`, the **pass-signal re-point**, a card: **A** the plan's own test row,
claimed next, when its dependencies have landed; **B** the next product row, its
"Done when" gaining one counted test. The flip follows either one, and the
manifest's `flipAfter` names it. A harness follow-up already filed waits for the
flip (`foundation.md`). **Land it between runs**, with no row held or parked.

### Upgrading to v10

`[M]` **One unit, owner-merged.** The upgrade is the harness unit the freeze allows
(`runner.md` › The harness freeze). It rewrites the rules block and the `merge`
block, so the landing check says `NONE` (`GUARDS`) and the owner merges it once
its own gates pass: the shipped tests, `check-agent-docs.mjs`, and the status
script with no hazard but `grant-without-machine-gates` (card 3). The new hook
refuses that merge, since the mainline's committed `review-gate.mjs` has no
`--landing` yet: the owner merges it with `HARNESS_LANDING=owner`. The sheet holds
three cards and the reviewed blocks' proposals, nothing else:

1. **The `Grant:` line**, the default recommended (`gate-design.md` › The standing
   grant), with `Push deploys:` read from the workflows. It is the install's
   consent, in writing. The sheet never recommends a narrower grant without citing an
   incident (`policy-derivation.md` › The merge policy).
2. **`production: none | live`** on the stakes line, with its evidence: a deploy
   that ran, a production env in use, real users, real data. A C card, and its later
   change a never-auto one.
3. **The critical entries to demote** under the narrowed rule (`policy-derivation.md`:
   an importer count makes a module hot, never critical), and **the gates to add**:
   where the status script proposes `grant-without-machine-gates`, the grant covers
   Small units only until the counted product test gate exists, and the first unit
   recommended is the one that adds it.

`[M]` **What regenerates.** The rules block, the runner skill and the implementer
agent, the `context` and `scope` blocks, the blocks written from `gate-design.md`
(proposals where `reviewed`), a sweep or hygiene skill the project generated (each
now writes a report), and every script v10 changed, with its test. The wrappers
import the new `lib/snapshot-tree.mjs`, so it ships with them. The guard is installed
a third time, as `reference-transaction` (`commit-guard.md` › Installing), and
`core.hooksPath` is set to an absolute path; the status script says `ref-unguarded`
and `hooks-path-relative` until they are. Open P3 rows outside any diff are marked
`dropped — v10, P3 outside the diff`.

`[M]` **New bindings.** `STAKES`, `LANDING_KINDS` and `GUARDS` in
`review-gate-core.mjs`: the stakes line is read from `AGENTS.md` at the base, so a
branch cannot lower its own review, and an install without `production:` routes as
`live`. In `harness-due-core.mjs`: `OWED_DAYS`, `STATE_DIR` (with `unit-step-core.mjs`'s
`STEPS_DIR`), `DIGEST_LINES`, `VALVE_ITEMS`, `VALVE_DAYS` and `SPLIT_LINES`; `P3_AGE_DAYS`
goes. In `check-agent-docs.mjs`: `hardLimits` (the `AGENTS.md` read limit of a Codex
target), and every other budget now warns. The commit guard needs nothing bound: it
runs the mainline's committed `scripts/review-gate.mjs` where the file exists.

`[M]` **What the owner reviews again.** A clean merge no longer waits for the owner,
and neither does a third or fourth fix round. The guard refuses a merge into the
mainline whose critical content no cross-family review read (`commit-guard.md` ›
The landing refusal, with its limits). A review row written before the upgrade has
no `baseTree`, so a unit in flight across it lands on a fresh review of its
critical files. The owner reads the digest (`harness-due.mjs --digest-read`) instead
of each gate. **From v7 or older**, rows 8, 9 and 10 go together, and only after the
pilot. **Land it between runs**, with no row held or parked.

### Upgrading to v11

`[M]` **Lands by the grant, between units.** Every v11 row is a replace, a keep or a
clean merge, so there is no owner card. The guard files it replaces
(`command-guard.mjs`, `leftover-processes.mjs`, `session-resume.mjs`, `run-gates.sh`)
make the landing check say `NONE`. The session asks in chat first
(`commit-guard.md` › The owner key). This once the owner's yes is the owner typing
the one line the session gives: the command guard that reads the line is still the
mainline's older one, which has no owner key (from v9 or older it does not refuse
the override either, so the agent never sets it). From v11 on, such a merge is
asked in chat and run by the session, one owner key on Claude Code. An
install upgrades only between units, never pausing one. **A
version whose rows are all replace, keep or clean merge has no owner card**, in this
upgrade and every later one (`SKILL.md` › Phase 0).

`[M]` **What regenerates.** The scripts and hooks v11 changed, with their tests
(`admission.mjs` and `admission-core.mjs` ship with `run-gates.sh`); the settings
entries, the leftover hook on three events and session-resume on two
(`harness-targets.md`); `.gitattributes`; the rules block's dev-stack line.
**Removed bindings:** `VALVE_ITEMS`, `VALVE_DAYS` (`harness-due`), `NOTICE_MINUTES`
(the leftover hook). **New bindings:** `GATE_TIMEOUT` and `ADMIT` (`run-gates.sh`),
the admission floors, `REAP_MINUTES`, `LISTEN_HOURS`, `STUCK_MINUTES`, `DISK_NOTICE_GB`,
`WORKTREES` and `KEEP` (the leftover hook; `KEEP` is empty unless the owner names a
job the agent leaves running that listens on nothing or must outlive `LISTEN_HOURS`),
`MAIN` (session-resume).
`codex-run` and `claude-run` raise a `--timeout-min` under 20 to 20: a session that
carries a rule to run them in the foreground with a short limit drops that rule.

`[M]` **Local additions v11 subsumes.** An install's own admission or machine-load
module is replaced by the template's when it does the same job; its floors carry
over as bindings. **A local landing binding that answers `NONE` for paths no
risk-map entry covers** is reverted to the template's rule: such a path is cold
code. An install's feedback goes to its `docs/harness/upstream-notes.md`, never a unit.

### Upgrading to v12

`[M]` **Lands by the grant, between units, with the owner key.** Every v12 row is a
replace, a keep or a clean merge, so there is no owner card. The files it replaces
include guards (`run-gates.sh`, `run-counted.mjs`, `codex-run.mjs`, the review-gate
core, the commit guard's hooks), so the landing check says `NONE` and the merge is
the owner's, asked in chat first and run by the session on the yes: one owner key on
Claude Code (`commit-guard.md` › The owner key).

`[M]` **What regenerates.** `run-gates.sh`, `run-counted.mjs` and its core,
`codex-run.mjs` and its core, `claude-run.mjs`, `lib/snapshot-tree.mjs`, the review-gate core, `retro-core.mjs` and
`retro-gather.mjs`, `session-resume.mjs` and the guard's hook copies, each with its
test. **New binding:** `MAINLINE` in `run-gates.sh`, the branch whose clean FULL runs
record the known reds (default `main`; `RUN_GATES_MAINLINE` overrides it, and empty
turns the record off). A gate whose command is one `run-counted.mjs` call gets known
reds as it is. A gate that runs tests another way prints no `FAILED` lines, and one
that wraps the call (`cd <dir> && …`, a scoped/full `if`) gets none either: both stay `FAIL`.

`[M]` **Local rules v12 removes.** A session rule or runbook line that sends a diff
the second family wrote to a Sonnet reviewer goes: `review-gate.mjs` names the Opus
`code-reviewer`. A `database-reviewer` trigger wider than migrations and schema files
(a whole `db/` or repository folder) narrows to the template's (`\.sql$`, the
migrations folder, the schema file). A runbook that retries a `failed` Codex pass
reads the outcome first: `refused` reruns on Opus, never on Codex.

### Upgrading to v13

`[M]` **One merge, asked in chat first.** Every v13 row is a replace, a keep or a clean
merge, plus the bindings below, so there is no owner card. The files it replaces
include guards (`run-gates.sh`, `run-counted.mjs`, `admission.mjs` and its core, the
review-gate core, `codex-run.mjs` and its core, the command guard, `session-resume.mjs`, the commit
guard's hooks), so the landing check says `NONE`: the session runs the merge hook's
checks first, and the branch's own `node scripts/review-gate.mjs --landing <branch>
--base <mainline>` too, since
the merge hook still runs the old copy: the v13 line names the critical paths no review
read, and their adversarial pass runs before the ask. It asks in one chat line and, on
the yes, runs the owner-key merge itself (`commit-guard.md` › The owner key). **From v11**, the v12 rows and the v13 rows go
together, as one upgrade and one merge.

`[M]` **What regenerates.** `run-gates.sh` and its test (the `paths` gate mode,
`RECORDS`, `RETRY_FLAKY`, `GATE_JOBS` and `SERIAL`, the lease), `admission.mjs` and
its core (the host-wide lease), the review-gate core and its golden matrix
(`review-gate.golden.json`), `review-gate.mjs`, `codex-run.mjs` and its core (a refusal
sent as an item error is refused), `run-counted.mjs` and its core (a test path a workspace
runner prints from inside a package names the repo's file: vitest's by the root its
`RUN` line names, another by the one listed file it is the tail of), the command guard (`credential-read`), `session-resume.mjs`, `harness-guard.sh` and its
hook copies, `unit-record.mjs` and its core (`--trailer`), `harness-due.mjs` and its
core (the undeployed line), `retro-core.mjs` (the flake line), the new
`deploy-list.mjs` and its core, each with its test; the rules block (`templates/agents-rules.md`).
The blocks generated from the references row 13 names regenerate too: the runner skill
and its process blocks (tiers, gates, scope, context) and the claim auditor.
`harness-status` reads them `unchanged` or `edited`, never `newer`, so they regenerate
by the row (Step 2's table), not by its count of templates. The golden matrix is the
template's file as it is: no binding changes it (the notes path is `<notes>`).
`harness-status` names each core template the manifest records nowhere and the install's
version did not ship (`template-not-installed`): from v11 or v12 that is `deploy-list.mjs`,
its core and test, and the golden matrix, the new files of this upgrade, with any older or
optional template that they or a file the install keeps import and the install lacks. A core template the install's own version
shipped, that it never took and that nothing it keeps or installs imports, is
`template-never-installed`: a follow-up row, not an install or a stop. An entry that is not
`reviewed` and holds a template's file with no `template` recorded is `template-unrecorded`:
a manifest edit. A known-red record written before v13
names a package's failing tests by the package's own path, so it matches nothing until the
first FULL at the mainline's tip after the merge writes it again; until then those reds
fail, as they did.

`[M]` **Bindings, each read from the install.** A binding a shipped test pins changes
with its pin: `EXPECTED_SCOPE` (the guard's test), `EXPECTED_CRITICAL` (the review-gate
core's), `LEASE_SLOTS` and the admission floors (`MEM_RESERVE_GB`, `DISK_FLOOR_GB`,
`LOAD_PER_CPU`, `WAIT_S`, `POLL_S`, `FREE_COMMAND`, and the `FLOORS` object built from
them: admission-core's bindings tests and its `parseArgs` defaults) and `RECORDS` (codex-run-core's and
claude-run-core's). The run-gates test runs every binding at the template's value, or
off for `DOCS_ONLY`, `KEY_EXTRA`, `SNAPSHOT_COPY` and `ADMIT`.
- `SCOPE="checkout"` in `harness-guard.sh`, in every install, and the same value in
  its test's `EXPECTED_SCOPE`: with one checkout it behaves as `repo` did, and with
  worktrees each holds its own lock. The registry's active table gains a `Worktree`
  column where it has none (`main` on every row the main checkout holds), and a cell
  that does not name a checkout `git worktree list` shows (a placeholder such as
  `TBD`, a gone worktree, the worktrees' parent directory) is fixed first: the v13
  guard refuses every commit over it.
- `WORKTREES` (`leftover-processes.mjs`): where coordinate-sessions' worktree script puts the lane
  worktrees, when that is not the default.
- `PRODUCT_PATHS` (`run-gates.sh`): the fail-closed allowlist of product paths whose
  change alone skips a `paths` gate in FULL. Bound from the install's layout, and it
  never holds a path a harness test reads: grep the shipped tests for every path
  first. Empty keeps the gate `full`. The example harness gate becomes
  `gate_counted harness paths …`. A `paths` gate also runs in a scoped run when a
  change falls outside `PRODUCT_PATHS`, which a `full` gate never did. `grep -E` has
  no lookahead, so a file type is left out by naming the directories that hold
  product code; check the value with `git ls-files | grep -cE '<value>'`, and with
  the test files alone, before binding it.
- `RECORDS` (`run-gates.sh`, and the same pattern in `codex-run-core.mjs` and
  `claude-run-core.mjs`, as a JavaScript regex literal with `\/` for `/`): widened to
  the install's ledger files when no gate reads them.
- `GATE_JOBS` and `SERIAL` (`run-gates.sh`): 2 where admission's memory reserve fits
  two gates at once, else 1; `SERIAL` names the gates that share a database or a port,
  and stays empty at 1, where every gate already runs alone.
- `LEASE_SLOTS` (admission): the template default, `max(1, min(2, memory GB ÷ 8))`,
  unless the host's FULL peak says otherwise; the same value in every install on the
  host, since they share its lease directory.
- `RETRY_FLAKY=1` (`run-gates.sh`).
- `DOCS_ONLY` (`run-gates.sh`), only where no gate reads the matched `.md` files.
- **The scoped commands:** each gate's scoped line made scoped in fact — a workspace
  loop over `RUN_GATES_CHANGED_FILE` that tests each changed package once, `vitest
  related` — with the file-reading guard tests, repository-wide scanners and a
  whole-repository typecheck in an `always` gate of their own. A turbo
  `--filter=...[<since>]` misses uncommitted edits, so it suits a snapshot run only. A
  loop that prints more than one test summary is not counted, so known reds do not
  apply to it. Target: a one-file scoped run under 3 minutes, measured during the
  upgrade and quoted on the sheet; where scoped runs are already under it, change only
  a line that runs a package the change did not touch.
- **A merge-time suite** (a merge hook that runs the tests) points at `run-gates.sh`,
  which prints `REUSED` for a tree the unit verified.
- **The merge block's** never-auto line becomes two, `Owner merges: GUARDS` and
  `Owner at deploy: <the never-auto product categories>` (`gate-design.md` › The
  standing grant), the categories copied from the reviewed policy. A policy sentence or
  bullet that still has the owner merge never-auto product code is a proposal on the
  sheet, since the block is reviewed.
- **`LIVE_REF`** (`harness-due-core.mjs`): the ref or tag of what is deployed, where
  the install has one; null keeps the undeployed line off. `deploy-list.mjs -` means
  nothing is live: where production is live with no ref, the owner names the deployed
  commit and the list runs from it.
- **`NOTES`** (the review-gate core): the install's upstream-notes file, where it is
  not `docs/harness/upstream-notes.md`.

`[M]` **Local rules v13 removes.**
- A line that sends a reversible kind to the owner (copy, UI inside the design
  system, ordering, internal names, demo data, a branch deletion, a flaky re-run,
  which reviewer runs) goes, unless a decision row of the owner's names it.
- "Wait for the owner's go" after low memory goes: an admission refusal re-queues.
- A foreground wait on a FULL goes: the FULL runs in the background and its notice
  wakes the session.
- A local `GUARDS` entry that is product code (a contract or adapter file, not a
  guard, a gate, a hook or a reviewed-block file) moves to `CRITICAL`, unless a
  decision row of the owner's put it there.
- A local per-step state commit goes: the state file is committed at Gate 1, before
  the FULL verify and at land.

`[M]` **Local builds v13 subsumes.** An install's own `SCOPE=checkout` fix, its own
lean `paths` lane for the harness tests, and its own parallel-gate, flake-retry or
FULL-lease work are replaced by the template's when they do the same job; their
values carry over as bindings, and a branch still open for one closes as superseded.
The owner's own decision rows stay local policy.

`[M]` **The budgets.** Read `check-agent-docs.mjs --base` before and after the rules
block and the merge lines: a file pushed past its budget goes in the one list as a move
or a raise.

`[M]` **What the sheet reports.** The share of product files the install's
`CRITICAL` covers (the tracked production files it matches over all tracked production
files), measured, with no change proposed: narrowing it is a later
version's call, with data. The one-file scoped run's time, before and after. The FULL
verify moves from step 8a to 8d, so compare steps 8a to 8d together across the
upgrade in the by-step figures.

### Upgrading to v14

`[M]` **The runtime first, once per host.** `node <skill dir>/runtime/harness.mjs
install`, then `harness doctor` until it ends `DOCTOR OK` (SKILL.md › Phase C). The
same install removes the old Monday retro job, the launchd label
`local.harness.retro-weekly` or its crontab line, and keeps a copy under
`$HARNESS_HOME/backup/`; neither `harness rollback` nor `harness uninstall` puts it
back. It does this, and schedules the review, only in the account's own home; any
other home prints `INSTALL legacy-retro SKIP <home> is not the account home`. It also
moves `$HARNESS_HOME/repos.json` to schema 2 and keeps only the entries homed on this host
(`REGISTRY KEEP|DROP|UNKNOWN <path>`, after a `repos.json.bak-<stamp>` copy). No
repository runs `retro-weekly.mjs --install` again.

`[M]` **Which installs it takes.** An install with a manifest goes straight to
`harness migrate`: no sheet, no owner card and no upgrade unit. Migrate checks no
version: v6 is the oldest layout it is tested on, not a floor. An install with no
manifest takes Steps 1 to 3 first, and migrate reads the manifest they write.
`MIGRATE BLOCKED no harness install found` means there is neither a manifest nor a
bindings file; `MIGRATE READY nothing to do` means the bindings file is already there
(`--apply` still rewrites any stub that is not current and registers the repository).
Run it in the main checkout: a linked worktree blocks before anything is read, `MIGRATE
BLOCKED a linked worktree of <main>: run harness migrate in that checkout; this
worktree takes the migration when it merges <mainline>`.

`[M]` **The script half.** In the repository, between units:

- `harness migrate --dry-run` writes nothing. It prints one line per step,
  `MIGRATE <step> OK|DIFF|FAIL|SKIP …`, and ends `MIGRATE READY` or `MIGRATE BLOCKED
  <reason>`: each `[B]` value it carries (`MIGRATE bindings OK carry <module>.<NAME> ->
  <field>`), the copies it deletes and keeps (`MIGRATE files OK delete <n> keep <n>`),
  each project hook that moves, and each permission grant it rewrites or keeps
  (`MIGRATE grants REWRITE|KEEP <file>:<line>`), and each held row (`MIGRATE registry
  OK held <unit> <branch>`, a checklist line too): a held row that locks this checkout
  refuses the migration commit (the scope check), so finish or park that unit first,
  or ask the owner to drop it. A gate that runs a test under `node --test` that is not
  in the tree is `MIGRATE gates FAIL <gate> runs <file> under node --test, which is
  not in the tree` and blocks: a pre-step that deletes a test drops it from each gate
  that runs it (recounting the gate's `--min`), or drops the gate. Its last line before the end is
  `MIGRATE register OK|ADD <project>|SKIP <why>`; a schema 1 registry is `MIGRATE
  register FAIL … run harness install`, then `MIGRATE BLOCKED register`.
- **How a `[B]` value is read.** Migrate reads each old copy as text and never
  imports or runs it: a JS value is what `runtime/replay/strict-b.mjs` (strictB) reads
  as a literal, by the grammar under "Holds more than values" below, so a function, a
  call or an import is refused, never evaluated. A value is carried only when strictB
  accepts exactly one entry for its NAME, that value names no other NAME v14 reads
  that the install names more often than the template, and the **token rule**
  passes: the whole-word count of the NAME in the install's `[B]` region, code,
  comments and strings alike, is not above the template's. The
  template is the version the manifest records for that file, else the version whose
  text matches exactly, else the highest count over every shipped version (at least
  1). The NAME as the second argument of its own `b('<module>', '<NAME>', …)` is not
  counted. A `\u` or `\x` escape outside an accepted entry, where the template has
  none, refuses every NAME v14 reads there that has no accepted entry. Each refusal
  names its rule: `token` (`named <n> times, the template <m>`, `its value names
  <module>.<X>`, `identifier escape`), `scanner` (`joined to a function statement`,
  `joined to a statement`, `declared in the same const as <NAME>`, `declared outside a
  [B] block`) or `strictB`. `grep 'refused by token'` over an install's dry run lists
  its token refusals. A `const` in a function or arrow body is no binding; one in an
  `if` or a bare block, and any `export const`, still is (fails closed). A `[B]`
  comment above helper code is read at the first later `const` of a NAME v14 reads, by
  depth-0 tokens (never one in a comment, a template or a body) before the next
  marker, unless the marker's first `const` is a binding some shipped version
  declared: a retired binding keeps its marker. A NAME v14 reads that a shipped
  version had in `[B]`, declared at the top level outside every `[B]` block, is refused.
- **A refused value that v14 reads blocks.** It prints `MIGRATE bindings LOCALFIX
  <file> <NAME> (<why>; refused by <rule>)`, and the plan ends `MIGRATE BLOCKED bind
  <module>.<NAME> by hand in .agents/harness.json: the install's code was <region
  text> at <file>:<line> (refused by <rule>)`, so the template default never runs in
  its place. Bind it in `.agents/harness.json` by hand, on `harness/v14` before
  `--apply` (migrate merges into the file), and run the dry run again: an explicit
  binding is the acknowledgement, even when it equals the default, and the plan then
  prints `MIGRATE bindings DIFF <module>.<NAME> unparsed at <file>:<line>, resolved by
  existing`. A binding there that does not take effect still blocks, the reason
  ending `; <field> in .agents/harness.json does not take effect` (a `run-gates` or
  `unit-stack` NAME bound to a number or a boolean, where the default is a string,
  takes effect). Write that file uncommitted, with `mainline` whenever it is not
  `main`, and commit it only with migrate's own output. Nothing else silences a
  refused value: migrate has no key form of `--accept`.
- **A refused value v14 does not read** never blocks: `MIGRATE bindings LOCALFIX
  <file> <NAME> (<why>; v14 does not read <module>.<NAME>; refused by <rule>)`. Nor
  does a line in a region that belongs to no NAME, a function statement or a stray
  expression: `MIGRATE bindings LOCALFIX <file> line <n> (<why>)`. Both reach the
  checklist, and `--check` fails until the project page names each one. A file whose
  regions cannot be read at all blocks: `unparsed <module> at <file>[:<line>]: <why>`.
- **A function value.** strictB refuses every function, with two exceptions. A
  function whose whole body is `null` (`() => null`, `function () { return null; }`)
  carries as `null` when v14 reads that NAME and a `null` binding takes effect there.
  A `harness-due-core.PHASE_OF` function never blocks: it is a page line, `MIGRATE
  bindings LOCALFIX <file> line <n> (PHASE_OF holds a function, which v14 does not
  take …)`. Its fix is to bind `harness-due-core.PHASE_OF` as a RegExp `{re, flags}`
  (the first group is the phase), `null` (no phases) or `{match: {re, flags}, phase:
  'P-$1'}`, or to let v14's default stand.
- **The size budget.** Migrate never trims `.agents/harness.json`. A file over 150
  lines pretty-printed is `MIGRATE bindings WARN <n> lines, over the 150-line budget:
  drop values that restate a default or that the project no longer uses`, plus a
  checklist item, `trim .agents/harness.json: … ; largest: <name> <k> lines, …`, which
  drops a whole key only where it equals the default: never part of an object binding
  (`b()` takes it whole, so a missing key is gone) and never a hand-bound name. It
  never blocks. Over 1000 lines, or a guard part over 50, is a validation error and
  blocks. `harness-status.js` reads 151 to 1000 lines as its `bindings-large`
  proposal, in the same words, and over 1000 as `bindings-invalid`.
- **A one-branch `command-guard.MAINLINE`** from v13 becomes the `mainline` field
  (`MIGRATE bindings OK carry command-guard.MAINLINE -> mainline`; one that another
  module's mainline outvotes stays `bindings.command-guard.MAINLINE`), so v14's
  `pre-push` protects that branch plus `main` and `master`. To protect only that
  branch, bind `bindings.command-guard.MAINLINE` in `.agents/harness.json`. A list of
  two or more branches stays that binding.
- **`--accept <file>`** is replay's accept file (below), given at most once and passed
  on as an absolute path; a value that is not a regular file is exit 2, `harness
  migrate: --accept <value>: not a file`. Only `--apply` runs the replay, so
  `--dry-run` and `--check` print `MIGRATE accept SKIP replay runs only at --apply`
  just before their last line. At `--apply` a file the replay holds in force is copied
  byte for byte to `.agents/harness/migrate-accept.json`, `MIGRATE accept OK copied
  <file> to .agents/harness/migrate-accept.json (<n> accepted)`; one that is not prints
  `MIGRATE accept SKIP not in force (<why>)`.
- **Gates.** A gate that runs `node scripts/<x>.mjs` for a script the runtime holds
  runs `harness run <x>`, a `NAME=value` prefix kept (`MIGRATE gates REWRITE <gate>
  <from> -> <to>`); an `env -u …` prefix is not rewritten and blocks, naming `harness
  run <x>`. So does a script after a node wrapper's unquoted `--` (`node
  scripts/gate-scope.mjs <dir> -- node scripts/run-counted.mjs …`), wrapper after
  wrapper. The wrapper then finds `harness` on PATH, where `harness gates` puts
  `$HARNESS_HOME/bin` first. Run outside `harness gates`, it needs `~/.local/bin` on
  PATH (`harness install` prints `INSTALL path NOTE` when it is not), as does any gate
  that begins with `harness run`. A script quoted, in `$(…)` or backticks, after an
  option, or after the `--` of a command that is not node, still blocks. `harness run`
  starts its script at the repository top and passes the gate's own directory as
  `HARNESS_RUN_CWD`, where run-counted runs its command, so a gate that ran `cd <dir> &&
  node ../../scripts/run-counted.mjs … -- <cmd>` keeps its `cd` and still counts the
  tests of `<dir>`. The runtime's run-counted takes `--kind turbo-vitest` and
  `--max-skipped <n>`, and fails a vitest run whose `Test Files` line counts a skipped
  or todo file unless `--max-skipped` is above 0, so a copy kept only for those can go.
- **A gate the runtime would fail on every run** is `MIGRATE gates FAIL`. Each
  `harness run run-counted` call, at a command's start or after a wrapper's `--`, goes
  through the runtime's own option parser: a usage error, or nothing after its `--`, is
  `MIGRATE gates FAIL <gate> runs run-counted with options the runtime refuses: <why>:
  change the gate's line in .agents/harness.json`. So is a gate word naming a deleted
  listed test or a directory migrate empties, `MIGRATE gates FAIL <gate> names <path>,
  which migrate deletes|empties: drop it from the gate's line in .agents/harness.json`.
- **Where the gates come from.** The runner's `harness:gates` block, or a reviewed
  runner's at its own path when no entry has the runner's template. A `gate` line
  outside the markers blocks, `bind gates by hand in .agents/harness.json: <runner>
  registers gates outside the harness:gates block …`, as does a runner none of whose
  gates carried; a non-empty `gates` list bound by hand clears both, an empty one does
  not. With every registered gate dropped by T7: `MIGRATE gates FAIL none left: …`.
- **Self-tests (T7).** A harness self-test is a test the manifest lists whose template
  the runtime holds and that is not `reviewed`, or a listed test deleted with its copy.
  The install copies no test file, so the runtime holds a test template when its
  `runtime/migrate/template-tests.json` names it.
  A gate whose whole command is `node --test` over self-tests only, alone or after
  `node scripts/run-counted.mjs --kind node --min <n> --`, is dropped: `MIGRATE gates
  DROP <name> (harness self-test, T7): <k> test files, <N> tests` (`tests not counted`
  without a `--min`). A test of a deleted copy goes with it: `MIGRATE files DELETE <f>
  (tests a deleted copy <p>)`. A gate that names self-tests in any other form, or
  beside product tests in one command or one glob, blocks: move the product files to a
  product gate with a recounted `--min`, or rewrite it to the plain form, then run
  migrate again. A word with a slash names a self-test only as its whole repository
  path or a glob over whole paths, through symlinks too, and a bare word only as its
  file name or a glob with a literal part besides `.` (`*.test.mjs`; never `*` or a
  case pattern's `*)`), each read from the top and from each literal directory after
  `cd`, `pushd`, `--dir`, `--root`, `--cwd`, `--prefix` or `-C`. A path behind a
  variable or `..`, or a literal path that is no file from any of those, names each
  self-test it is a whole-part suffix of, which fails closed.
- **Blocks name their fix.** A kept file that imports a deleted copy blocks: for
  `scripts/<x>.mjs` or `scripts/lib/admission.mjs` the fix is `harness run <x>` in
  place of the import, when the runtime ships that script; for any other, copy the
  library to `scripts/lib/<name>.mjs` under a name the manifest does not list. So does
  a kept link to one, and a kept tracked file that runs code (a CI workflow,
  `package.json`, a Makefile, a script or a module) and names one by its path outside
  a comment line, bare, after `./` or `../` (from the file's own directory), a
  variable, a `$(…)` or the top, or as `path.join` segments: `kept <f>:12,40 runs or
  reads <p>, a harness file migrate deletes: …`, one per file and copy. Code after a
  block comment closed on its line counts, and a file the manifest lists with no block
  (a reviewed test or runner) is read. A Markdown file, an eslint, prettier or knip
  config, or a quoted bare base name is a checklist item instead (`<f>:<lines> names
  <p>, …`). A `package.json` script that sets `core.hooksPath` from
  `git rev-parse --show-toplevel` without the main-worktree test blocks: run in a linked
  worktree it points every checkout's hooks at that worktree, and once the worktree is
  gone git runs no hook at all. Write
  `git config core.hooksPath "$(cd "$(git rev-parse --git-common-dir)/.." && pwd -P)/<dir>"`,
  or begin the script with the guard line from `commit-guard.md` › Installing, the
  only fix offered where the common git dir is not `.git` (a separate one, a submodule).
- **Every `core.hooksPath` fix names the main checkout's absolute `.githooks`**, since
  the one value is shared by every worktree; `--dry-run` and `--apply` refuse a linked
  worktree, so `<top>` in their lines below is the main checkout. A value outside the repository
  blocks with the hooks to copy there, and one whose directory is gone says `git runs
  no hook at all, so nothing is guarded`.
- **Husky.** With `core.hooksPath` at husky's `.husky/_`, migrate keeps it, reads the
  project's hooks from `.husky/`, writes the stubs to `.githooks/`, rewrites the
  documented guard line (`sh .githooks/harness-guard.sh "$@" || exit 1`) to
  `.githooks/<name> "$@" || exit 1`, and creates `.husky/<name>` for a stub hook husky
  wraps and the project lacks; a harness copy there is replaced by the stub call, never
  edited (`MIGRATE hooks OK <name> replaces <path> (a harness copy), runs
  .githooks/<name>`). A hook husky does not wrap is `MIGRATE husky DIFF <name> not run
  by husky (pre-existing)`; any other guard call blocks, naming the fix, and so do a
  `.husky/<name>` that is a symlink, a wrapped stub hook that does not call the harness
  (``add `.githooks/<name> "$@" || exit 1` as its first command``) and a project file
  at a stub path in `.githooks`, which husky never runs.
- `harness migrate --apply` refuses on uncommitted tracked changes (`MIGRATE BLOCKED
  uncommitted changes to tracked files: <first>`), and when `core.hooksPath` is set to
  anything but `.githooks` (absolute or relative) or husky's `.husky/_`, or changed
  since the plan (`MIGRATE BLOCKED core.hooksPath changed since the plan: run harness
  migrate --dry-run`). It never writes through a link: a `.agents` or `.githooks`
  that is not a directory, or a parent of any path it writes, deletes or prunes that
  is not one, blocks before the snapshot, `MIGRATE BLOCKED <path> is not a directory:
  migrate writes below it and never through a link`, and a restore leaves such a path
  as it is, `MIGRATE restore FAIL <file> <path> is not a directory: not restored
  through a link`. It snapshots every file it
  touches outside the repository, and the old review-gate core with every file it
  imports, so the replay loads it from there. Then it writes `.agents/harness.json` with the values
  that differ from the defaults; runs the golden replay and the guard matrix against
  the old copy, before anything is deleted; deletes the copies the runtime provides and
  the manifest; writes the four stubs (`MIGRATE stubs OK <name>
  written|updated|unchanged`), moves the project's own hook at a stub path to
  `.githooks/<name>.local` (`MIGRATE hooks CARRY <name> <path> -> .githooks/<name>.local`,
  `, <n> lines neutralized` when it took a full test run or a guard call out) and,
  with `core.hooksPath` unset, gives each hook git ran from the git dir's hooks a
  forwarder at `.githooks/<name>.local` (`.githooks/<name>` for a hook with no stub),
  `MIGRATE hooks CARRY <name> <path> -> <forwarder>`, never over an existing file; a
  `reference-transaction` hook there blocks, since its stub runs the `.local` only for
  a mainline change. An unset `core.hooksPath` is set absolute, `MIGRATE hooks OK
  core.hooksPath <top>/.githooks`, and a relative `.githooks` is rewritten,
  `MIGRATE hooks REWRITE core.hooksPath -> <top>/.githooks`; an absolute one and
  husky's stay as written, and a restore puts the old value back. It times the tests; adds
  `.agents/harness/daily/` to `.gitignore`; creates `docs/harness/upstream-notes.md`
  where it is missing; and rewrites a grant that named a deleted script to the
  `harness` command. A `FAIL` or `DIFF` before the delete, or any failure up to the
  grants, restores the snapshot; the test timing only reports. The
  retro's `REPORTS.retro` is dropped, since the digest is no longer committed.
- **The replay's summary.** The replay check prints one of four lines, then at most 20
  of replay's own lines, each as `MIGRATE replay <status> <line>`:
  - `MIGRATE replay OK SAME <n> INTENDED <m>[ ACCEPTED <a>][ SKIP <s>][ RELEASE v<k>
    <how>]`;
  - `MIGRATE replay SKIP <first reason>[ RELEASE …]` when nothing was compared and
    replay named a skip, which does not block;
  - `MIGRATE replay DIFF SAME <n> INTENDED <m> DIFF <k>[ ACCEPTED <a>][ RELEASE …]`
    when a DIFF is neither INTENDED nor ACCEPTED, or replay exits 1;
  - `MIGRATE replay FAIL compared nothing and named no skip`, then replay's last
    stderr line.

  `ACCEPTED <a>` is there only with `--accept`; `SKIP <s>` counts the SKIP lines but
  `REPLAY SKIP accept (…)`; `<how>` is `manifest`, `best-match`, `flag` or `accepted
  <12 hex>`. A run with no `REPLAY SAME` line, an exit other than 0 or 1, or over 600 s
  is a FAIL too (a runtime with no replay built: `MIGRATE replay SKIP not built in this
  runtime`). A DIFF or a FAIL restores the snapshot and ends `MIGRATE BLOCKED replay`.
- Beside the snapshot, outside the repository, it writes
  `<snapshot>/bindings-refused.json`: each NAME bound by hand (with v14's default),
  each NAME v14 does not read, and each nameless `<file>:<line>`. `--check` reads it;
  a failed write is `MIGRATE apply DIFF refused-bindings record not written: <why>`
  and never undoes the apply.
- It ends with the checklist, then `MIGRATE READY`.

`[M]` **The golden replay.** `--apply` runs it against the old copy; it also runs alone:

- `harness replay --old <dir> [--last 20] [--release <k>] [--accept <file>] [--json]`.
  A missing `--old` dir, or one that is not a directory, exits 2; so does a flag given
  twice or with no value.
- **Two halves.** Gates: the old copy's `run-gates.sh` and the runtime's, each run with
  the gates stubbed, compared per gate; a run is ok only when it exits 0 and prints a
  SUMMARY, else a `run` DIFF that carries what each side printed. The old gate list is
  its `harness:gates` block read as plain words; a block with an assignment or an
  expansion is run alone in bash, `gate` and `gate_counted` printing each call, and read
  as the old script registers it; when that fails too, each line that does not read is
  `REPLAY DIFF gates parse`. Cells: the old
  review-gate core and the runtime's over the golden matrix, plus each side's own bound
  values compared per name: the lists as sets, and the scalars `FIX_LINES` and `NOTES`
  as values (`REPLAY DIFF bindings <name> old=<sha8> new=<sha8>`, `ABSENT` for a name
  the runtime no longer exports; a name only the runtime has is not compared).
- An existing dir with neither half prints a SKIP line for each and `REPLAY SAME 0`,
  exit 0. An old core lacking a half's exports skips only that half: `REPLAY SKIP cells
  <decide|landing> (old core has no <names>; core = shipped v<k>)` (or a range,
  `shipped v6..v8`, when several releases shipped the same bytes), or `…; core differs
  from every shipped release: read migrate's localfix line)`, or with no readable
  release table `…; core unchecked: no release table)`.
- **A DIFF that a rule names** prints `INTENDED <rule>` and does not fail the replay.
  Rules: `fix-round-cap`, `trivial-tier`, `guard-bindings`, `gate-rewrite` (each
  `node scripts/<x>.mjs` of a script the runtime ships written `harness run <x>`, and
  `bash scripts/run-gates.sh` written `harness gates`),
  `light-run`, `t7-self-test` (the closed self-test command shape only),
  `guard-additions` (`GUARDS` gaining v14's two entries), `template-default` (an old
  list that was a shipped template default, and a new one that is the current default,
  from the generated `runtime/replay/releases.json`), and `release-v<k>` (a cell whose
  old outcome is what release k shipped and whose new outcome is the template's stock
  one; k is `--release <k>` when given, else the old dir's
  `.agents/harness-manifest.json` skillVersion, else the best-matching release among
  those whose code the old core has, ties to the newer; only for k below the previous
  release; and only when the old core's code, the core and every module it imports
  with their `[B]` blocks masked, is what release k shipped, so an install whose only
  edits are its inline `[B]` values keeps the rule and any other edit loses it). When
  `release-v<k>` is in force, `REPLAY RELEASE v<k> manifest|best-match|flag` comes just
  before `REPLAY SAME <n>`.
- A `--release` or manifest k the code does not back prints `REPLAY SKIP releases
  (release-v<k> <flag|manifest> not in force: the old core's code is not v<k>'s:
  <files>; it is shipped v<runs> | it differs from every shipped release; core
  <sha256>)`: `<files>` are the install paths whose code differs
  (`scripts/lib/review-gate-core.mjs`; `<path> missing` for a file v<k> shipped that the
  old copy lacks; when every file is one v<k> shipped but no single v<k> commit shipped
  them together, all of them and then `(no v<k> commit shipped them together)`), and
  `<sha256>` is the old closure's masked digest, the one an `--accept` file names. Or
  `…: the old core's closure has a linked file: <files>` (a symlinked core, module or
  directory between: node would run files replay never masked), or `…: the old core's
  [B] block holds more than values: <files>`. The cells it would have covered stay
  DIFFs, so the dry run shows where the edit sits before the localfix diff is opened.
- **"Holds more than values"** means a `[B]` region holds anything but comments and
  `[export] const NAME = <literal value>` declarations: strings, templates without a
  `${`, numbers, regexes, arrays and object literals of them, `Object.freeze(…)` and
  `b('<module>', '<NAME>', …)` over them, an earlier ok NAME, or
  `Number(process.env.<ENV> ?? <value>)` as the whole initializer (its value the
  fallback); a NAME that is a language or node global (`Object`, `setTimeout`,
  `fetch`, …), `b` or `process`, or declared twice; a value that is not plain data; or
  a lone CR, U+2028, U+2029, `<!--` or `-->`. No call, operator (but `-` on a number),
  member access, function or import passes. The one reader is
  `runtime/replay/strict-b.mjs`. A release table or golden that does not read prints
  `REPLAY SKIP releases (<why>)`, and neither table rule fires.
- **`--accept <file>`** is a reviewed exception for one old core: a JSON object with
  exactly `schema` 1, `release` "v<k>", `core` (the 64-hex masked digest from the
  refusal line or `--json`'s `closure`), `diffs` (REPLAY DIFF lines exactly as printed,
  without INTENDED or ACCEPTED) and `why` (not empty). A line for a comparison that
  never ran (`cells old|new`, `gates parse`, `<merge> checkout|run`, `merges
  clone|rev-list`) cannot be accepted: listing one makes the file unreadable. It is in
  force only when it reads, its release is the claim (`--release`, else the manifest's
  skillVersion) and its core is the old closure's digest: then `release-v<k>` is in
  force per cell (`REPLAY RELEASE v<k> accepted <first 12 hex>`; the rule's other
  bounds stand, so a v13 or v6 claim gets no RELEASE line) and each listed DIFF that no
  rule names ends with `ACCEPTED` and does not fail; a listed gate one side lacks
  (`gates <name> old=ABSENT new=<mode>`, or the reverse) also accepts each merge's line
  for that gate with `ABSENT` on the same side. Otherwise `REPLAY SKIP accept
  (unreadable | release v<k> does not match the manifest/flag | core differs from the
  accepted one)` after the other SKIP lines, and the run is the run without it. Any
  edit to the core's code after the file was written changes the digest, so the file
  stops counting. `--json` gains `closure` (64 hex or null), `accepted: true` on an
  accepted diff and `core` on an accepted release.
- Accept files are written only by the controller that runs the release's dry runs,
  after reading that install's local-fix diff and its DIFF lines; an install's own
  session never writes one. Migrate passes one on with `harness migrate --apply
  --accept <file>`, copies a file that was in force to
  `.agents/harness/migrate-accept.json`, and the judgment checklist lists each ACCEPTED
  line (`accepted <line>: …`): re-create it as a binding or a project rule, or let v14
  stand, and say which on the project page.
- An accept file covers replay's DIFF lines only. A refused named `[B]` binding is
  never carried and is never accepted: migrate blocks on one v14 reads until
  `.agents/harness.json` binds it, and `--check` fails while one v14 does not read,
  or a refused nameless line, is missing from the project page (the script half
  above).
- **Exit** 0 when every DIFF is INTENDED or ACCEPTED, 1 when one is neither (a side
  that fails to run is such a DIFF: `run`, or `cells old|new` error), 2 for a usage
  error (unknown argument, a flag twice or without its value, no `--old`, `--last`
  outside 1..200, `--release` outside 1..999), an `--old` path that is missing or not a
  directory, or outside a repository with `.agents/harness.json`. A SIGTERM, SIGINT or
  SIGHUP kills its children, removes its temp dir and ends it by that signal.

`[M]` **The judgment half: the checklist.** Each `MIGRATE checklist <item>` line is
the session's, in the same change:

- **The page.** Write `.agents/skills/task-runner/SKILL.md`, or shrink the old runner
  in place, to at most 80 lines under three headings, `## Plan` (the plan or change
  documents), `## Ids` (the id shape) and `## Product rules`, with one pointer to
  `$HARNESS_HOME/runtime/current/reference/runner.md`.
  The sequence, the tiers and the gates are the runtime's and leave the page.
- **`process.md`** folds into the page; only what is this project's stays.
- **`AGENTS.md`.** Each `harness:begin` block the checklist names gives way to one
  pointer block, `<!-- harness:begin pointer -->` to `<!-- harness:end pointer -->`,
  naming the page and the runtime's runner. The `rules`, `policy` (with the stakes
  line), `risk-map`, `merge` and `earned` blocks stay. What a removed block held that
  is this project's moves to the page, `.agents/harness.json` or an upstream-notes
  line; nothing earned is dropped.
- **A local fix** (`localfix diff <old> <new>`): read both. A fix the runtime lacks is
  one line in `docs/harness/upstream-notes.md`, never a local edit.
- **What was not carried.** `hand-bound <module>.<NAME> in .agents/harness.json
  (<field>): the install's code was <region text> at <file>:<line>` is a reminder: keep
  that binding, since `--check` fails when it is gone or no longer takes effect.
  `unread <module>.<NAME> at <file>:<line> (<why>): v14 does not read it; re-create it
  as a project rule, or let v14 stand; name <module>.<NAME> on the project page` and
  `localfix <file>:<line> (<why>): <region text>; name <file>:<line> on the project
  page` are acknowledged on the page, by that exact token. `edited <file>` (its edit
  after install is gone with the copy), `retired <module>.<NAME> from <template>` and
  `retired <file> template <template>` name what stops with the old copy, which the
  snapshot holds; a value the project still needs becomes a binding or an
  upstream-notes line. A verbatim copy (a test, or a template with no `[B]`) that
  differs from its `templateSha256` as is, with LF line ends and with the generated-date
  stamp put back is `MIGRATE files DIFF <file> edited after install`, whatever the
  manifest's `sha256` says: an install may re-record that after an edit.
- **The command guard's own rules.** v13's `EXTRA_RULES` were functions, which
  strictB refuses, and v14 reads `command-guard.EXTRA_RULES`, so the dry run blocks,
  `MIGRATE BLOCKED bind command-guard.EXTRA_RULES by hand in .agents/harness.json: …
  (refused by strictB)`, until `.agents/harness.json` binds it. Rewrite each rule worth
  keeping as data in `bindings.command-guard.EXTRA_RULES`, `{name, re, flags?, reason,
  cite?, owner?}`, matched against each command of a chain after the built-in rules;
  keep only a rule with a real catch in this repository's transcripts and cite it.
  Leave out a rule for a push, force push, delete or rewind of the mainline, which the
  git hooks now refuse (a push that ships under `Push deploys: yes` too, `push-deploys`:
  it goes only as the owner form); an empty list retires them all. An entry that does not compile
  is dropped at run time and logged as a `guard-error`.
- **`.zcode/config.json`:** keep only the project's own entries, since the hooks are
  the host's.
- **A per-repository copy of an own agent** (`.claude/agents/<name>.md`): delete it
  once its project facts are in the page. On ZCode, which has no user agents, it stays.
- **Interim rules.** A hand-written `## Harness interim rules` block outside the
  markers in `AGENTS.md` goes once each of its rules is in the runtime or the page.

`[M]` **`harness migrate --check` is the test.** It only reads, prints one `MIGRATE
check OK|DIFF|FAIL|SKIP <what>` line per check, and ends `MIGRATE READY`, or `MIGRATE
BLOCKED <the first FAIL>`; a DIFF or a SKIP never blocks. It passes when
`.agents/harness.json` validates; the newest snapshot's old command guard had no
function rules or `bindings.command-guard.EXTRA_RULES` is bound (`MIGRATE check FAIL
command-guard.EXTRA_RULES: the old install's function rules (<names>) are not
rewritten: …`); every `<snapshot>/bindings-refused.json` of this repository on this host
is met, so a later apply never retires an earlier one: each hand-bound NAME is
still bound and takes effect (`… now gone from .agents/harness.json: bind it again`,
`… does not take effect: bind it again`), and the page names each unread
`<module>.<NAME>` and each nameless `<file>:<line>` as a whole token (`MIGRATE check OK
refused-bindings: <h> hand-bound, <u> unread and <l> lines acknowledged`; with no
record on this host, from another host or a cleaned `$HARNESS_HOME`, `MIGRATE check
SKIP refused-bindings (no migrate record on this host)`, exit unchanged); the manifest
is gone; the four stubs are current; `core.hooksPath` is the absolute `.githooks`
(`MIGRATE check FAIL core.hooksPath is .githooks, a relative path: …: git config
core.hooksPath <main>/.githooks`, `<main>` the main checkout even when the check runs
in a linked worktree, `MIGRATE check FAIL core.hooksPath is unset, not
.githooks`), or husky's with each hook husky runs calling its stub (`MIGRATE check FAIL
husky .husky/<name> does not run .githooks/<name>`); every own hook carried from the
git dir's hooks still runs through its forwarder; no harness copy, hook entry of ours,
or own hook or gate that runs a harness file that is gone is left; the page is at most
80 lines and names the plan file, the ids and the product rules; `AGENTS.md` holds the
pointer block; `.gitignore` has the daily line; and the upstream notes file is there.
An own agent's per-repository copy left is a DIFF. `harness bindings --check` prints
`BINDINGS OK <source>`. The change lands on its own `harness/<slug>`
branch, and the owner reads it in the weekly review.

`[M]` **Where the git hooks read the bindings.** From `.agents/harness.json` on the
committed mainline (`refs/heads/<mainline>`, the name baked into the stub), else in
`HEAD`, else in the working tree, which counts only when neither commit holds the file
(a first install). So an edit takes effect from the commit after it lands on the
mainline. Until the migration lands the mainline holds no bindings file: the
migration branch runs under its working tree's file, then, once one of its commits
holds it, under `HEAD`'s.

`[M]` **Land it next, with the owner key.** From `--apply` on, the repository's hooks
are the stubs, and every worktree of it shares them, so the migration lands before
any other unit. Until it lands, the landing check runs the review gate the mainline
still commits. An older gate with no `--landing` option (the v6 layout's) refuses
every landing with `review-gate: unknown option --landing`. That is the check failing
closed, not a fault: the migration lands with the owner key, and the runtime's gate
takes over once the old copy is gone from the mainline.

`[M]` **Later releases.** A release is a host update: `harness install` from the new
skill, then `harness doctor`. A repository that pins `runtime` to a version keeps it
until it moves the pin. In a repository nothing regenerates; `harness bindings
--check` is all it runs.
