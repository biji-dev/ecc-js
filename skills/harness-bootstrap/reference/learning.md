# Reference: learning — the iteration review, the retro as a source, and promotion across projects

**Evidence: built 2026-10-26 from 21 days of transcripts across nine installs; first
real runs on four of them the same day; rebuilt for v14 on 2026-11-26.** Until then
every harness round started because the owner asked, and the learning loop was the
owner's memory: transcripts expire after 21 days, an observer that kept 209 MB of
observations produced no instinct, and a template change reached the other
projects only when someone carried it by hand.

**`[M]` mechanism · `[B]` binding**

## Three steps, each on a cadence

| Step | Where it runs | Writes | Cadence |
|---|---|---|---|
| the iteration review | each host, `harness review daily`; the macOS host, `harness review week` | `$HARNESS_HOME/daily/<project>/<date>.{json,md}` and the repository's gitignored `.agents/harness/daily/` copy; `$HARNESS_HOME/weekly/<YYYY-Www>-{mon,mid}.md` | daily; Monday and Wednesday (› Schedule) |
| the retro | by hand, `harness run retro --dry-run` | the digest on stdout (`--dry-run`), or its data under `--export <dir>`; never again into retro-core's `REPORTS_DIR` (default `docs/harness/reports/`), which keeps the digests committed up to v13 and which a run with neither flag still writes | by hand, a source |
| Phase F | this skill's own repository, `harness check` | the next release | weekly |

`[M]` **Nothing here asks the owner a question.** No step writes a tracked file in a
product repository; what it finds goes to work that already has a gate (below).

## The iteration review

`[M]` **The daily note costs \$0.** `harness review daily` scores each repository
registered on the host from what is already recorded — transcripts, Codex rollouts,
the ZCode database, the run ledgers, gate runs, the steps, state, log, follow-ups and
upstream notes, first-parent history, deploy records — by script, read-only, at most
2 minutes per repository; the JSON at most 2 KB, the markdown 40 lines. It measures
product delivered, where each unit's wall time went (work, the owner, the host,
tests, hooks, quota, permission prompts, silence, parked), test time, the harness
share, the guard, spend, quality and the owner's touches. A value it cannot measure
is `null`, never 0. `harness migrate --apply` registers a repository in
`$HARNESS_HOME/repos.json` on its home host (`MIGRATE register ADD <project>`); run
inside one the registry lacks, `harness doctor` prints `DOCTOR WARN
repo-unregistered <top>: harness migrate --apply`.

`[M]` **Is it normal?** A value outside the repository's p25–p75 band of its last 14
days by 1.5× is flagged, beside the same value in the other repositories. Fixed
alarms: a harness share over 15% (the week review too); no product claim in 24 h
while rows are ready; a harness unit in a project, two starting within an hour of
each other, or one over $60; a full run over its budget; test waits over 1 h per
product unit; follow-ups growing two weeks running; a stall over 20 minutes; a
repository guard copy over 200 lines on the mainline; a new repository skill that
names only a library.
`harness due` prints each as an `ALARM` line. Every flag carries its evidence (the
unit, the session, the timestamps, the command), marked measured or estimated. The
first run backfills the last 14 days, so a repository has a baseline on day one.

`[M]` **The week review** (`harness review week`) runs on the macOS host, gathers
the other hosts' notes over ssh (each host's `harness review export`), read-only, and runs one analyst per
host, then a synthesis: brakes ranked by product hours lost, normal or not, the
harness share, test time, the guard counts, quality, and the items `harness check`
scored (› Phase F). **`harness review deep <project or all>`** runs by hand: without
`--yes` it prints its plan and runs nothing; with it, one analyst per project writes
`$HARNESS_HOME/deep/<until>-<target>.md`. **`harness review unit <id>`**, and
`/iteration-review` in a session, say why the unit in flight is slow.

`[M]` **It never writes in a product repository** beyond the ignored daily copy,
never opens a unit, and its candidates go only through `harness check`. It flags a
new repository skill that names only a library (`vendor-skill.md`).
> Origin, the v13 week: the retro review produced 7 machinery proposals and no product
> alarm while one install's harness units rose from 32% to 52% of its units, and
> product per day across seven projects fell from 14.1 to 4.8.

## Schedule

`[M]` **Schedule.** `harness install` schedules both runs, idempotently: a
LaunchAgent on macOS, one marked crontab block on Linux, printed `schtasks` lines on
Windows, entered by hand. The daily note runs at 06:00 on every host (`nice -n 19`),
the week review on Monday and Wednesday at 09:00 on the macOS host. A Mac asleep runs
at the next wake; a missed cron run does not catch up. Each job carries PATH with the
claude and codex directories, `HARNESS_HOME`, and a set `CLAUDE_CONFIG_DIR` and
`CODEX_HOME`. The same install removes the old Monday retro job; the export stays
one release, by hand (› The weekly job), with `--config-dir` and `--codex-home` for
directories other than the environment's. The scheduler is the account's, so both
happen only in the account's own home; any other home prints `SKIP <home> is not the
account home` and touches nothing.

## The retro

`[M]` **A source, run by hand, never scheduled and never due.** `harness run retro`
(v13: `scripts/retro.mjs`) reads what is on disk — the log (each row dated by the
commit that last changed it, › How a row gets its date), the follow-ups doc, the
state and steps files, earlier digests, the repository's Claude Code transcripts, a
Codex host's threads (`$CODEX_HOME/sessions` and `archived_sessions`, `CODEX_HOME`
defaulting to `~/.codex`) and the two run ledgers — and builds one digest of at most
8 KB. The daily note reuses its measures:

- **KPIs** against the four weeks before: units landed, median work, owner wait and
  cost per unit, P0/P1 found, Missed by harness, Claude spend (main thread and
  subagents), questions, compactions, cache rewrites, both ledgers' runs, and a Codex
  host's tokens and share of the weekly quota.
- **Owner touches** per unit landed: prompts typed (`unit-cost-core.mjs`'s
  `isOwnerPrompt`; `/clear` and `/compact` among them) and the median agent run
  between prompts, counted from the transcripts' structure, never their words.
  > Origin, the v8 session study: 530 owner touches in 14 days, 58% of them carrying
  > no decision, and a median of 8 minutes of agent work between them.
- **Self-reference and product pace**: harness units' share of the units landed, by
  count and by cost, and product plan rows landed per day. Reported, never gated.
  > Origin: one documents-only install spent 7 of its first 8 units on the harness
  > and landed 1 plan row of 115 in 29 hours.
- **Outcomes**: original plan rows landed, owner wait per landed row, the oldest
  `OWED` item, the `By: grant` decisions and their reversal rate, and the
  **escaped-defect proxy** — reverts, and fix commits within 7 days of a merge that
  touch its files. What `production: none` gives up shows here first.
- **Decisions by card kind** (`gate-design.md` › The standing grant): each kind
  demoted (over 10% of its last 20 grant decisions reversed) or to promote
  (`Promote?`: 90% of its last 20 owner answers took the recommendation;
  `never-auto` never), and the **defect-linked decisions** — a grant decision whose
  unit's files a revert or a 7-day fix touched, which the owner judges.
- **Outliers** (a unit at `OUTLIER_X` times its tier's median cost or work, a step at
  `OUTLIER_X` times its median share, only in a cohort of `MIN_COHORT`, a step under
  `MIN_SHARE` never), **money and yield by step** (`runner.md` › Step markers; the
  P0/P1 lines in the verdicts codex-run kept, `cross-model.md` › The wrapper),
  **friction**, **Missed by harness**, the **queue**, at most five candidates, and a
  `retro-data` block: the next digest's baseline.

`[M]` **The window** runs from `--since` (default: the end of the newest digest of
another week, else seven days back) to `--until`, default now.

`[M]` **The digest stays out of the repository (v14).** `REPORTS.retro` in
`harness-due-core` defaults to `null`, so it is never due, and `harness migrate`
drops an install's binding. Run it with `--dry-run` (the digest on stdout), `--json`
(its data) or `--export <dir>` (the data, outside the tree); each writes nothing in
the repository. The digests committed up to v13 stay where they are, as earlier weeks.

`[M]` **How a row gets its date.** `git blame -w`: a formatter's re-pad of a table
keeps its rows' dates. Blame looks past the commits listed in the repository's
`.git-blame-ignore-revs` (a commit that repairs the log's columns), and only those:
`--no-ignore-revs-file` clears whatever `blame.ignoreRevsFile` a machine's git config
names, since a named file that is missing stops blame and would undate every row. A
state file moved with `git mv` keeps the time of its last change. With `FILED_AT`
bound (off by default), a follow-up is aged from the filing date in its own cells,
not from its line's commit; the weekly job, which reads no project binding, dates
by line.

`[M]` **Data it cannot see, said in the digest's Read line rather than guessed:**

- A log row that is not committed has no date; it is counted as undated and left
  out, with a `Warn:` line under Read and the same line on stderr.
- A turn held by the step intervals of two units goes to the unit whose step started
  last (planning the next unit while this one waits on Gate 2 is the next unit's
  work); a dispatch goes to the unit its tag or description names, all of it, though
  it outlives the unit's last marker or runs in another session.
- A Codex host is counted in tokens and quota, not dollars: its quota is the weekly
  meter's growth inside each turn. The meter is account-wide, so other work on the
  account in the same turn counts too; a `codex exec` run is codex-run's, never the
  host's.
- The retro reads no ZCode transcripts: a ZCode project's digest comes from its log,
  steps and state files and its ledgers. The daily note reads the ZCode database.

`[B]` `REPORTS_DIR`, `LOG`, `FOLLOW_UPS`, `PLANS_DIR`, `FILED_AT` (`null`), the log columns
(`EXTRA_COLUMNS`, and estimate-core's), `OUTLIER_X` 2, `MIN_COHORT` 3, `MIN_SHARE`
5, `REWRITE_ALERT_PERCENT` 5, `QUEUE_ALERT_DAYS` 14, and the `STEP_WORDS` that map
an untagged dispatch to its step.

> Origin: on one project's first digest, step 8b (the record) took 21.9% of EP-27.04's
> subagent dollars. That is 1.6× its median share of 13.9% (n=5), under the rule,
> so it is not an outlier: the record costs 11–22% of every unit, which is the
> finding — and the reason step 8b's record is generated, not written by hand.

## The retro review

`[M]` **Retired in v14,** for the week review (› The iteration review) and
`harness check` (› Phase F): what a proposal carried is now one line in the
project's `docs/harness/upstream-notes.md`, routed by `where:`.

`[M]` **The rule audit stays in the project.** Once a quarter — or when the week
review flags it — a fresh agent in the project audits every rule against the log:
which fired, which never did, which the log contradicts (SKILL.md › Phase E). It runs
in idle capacity, inside the harness budget (› Phase F), never as a unit.

`[M]` **The rule audit checks an empty Hot-small slot** (`gate-design.md` › Tiers):
the Full units whose diff touched critical code (the risk map), their size by `git
diff --numstat` (tests excluded), and whether their *Yield by source* holds a P0 or
P1 that only the plan check, lane A or the doc sweep found.
Five or more small units with none make one upstream-notes line for the cap at their
size (`where: bindings`). It loosens a check, so the weekly digest lists it first, and
the owner fills the cap, project by project. With fewer, nothing is proposed.

## The weekly job

`[M]` **The export, scripts only, by hand for one more release.** This skill's
`scripts/retro-weekly.mjs --run` writes, for every repository in
`$HARNESS_HOME/repos.json` (schema 2: each registered on its one home host),
`retro-<YYYY-Www>.json` and the digest into `$HARNESS_HOME/retro/<project>/` with
this skill's own retro core. No repository code runs, and the exports outlive the
transcripts: a source for `harness review deep`. Its review step is retired and its
schedule goes (› Schedule). `--register <repo>` writes only a schema 1 registry and
refuses schema 2, the form `harness install` upgrades it to; on a v14 host `harness
migrate --apply` registers the repository, creating a schema 2 registry where none
is. On a host with no registry, `--register` creates schema 1, and migrate's
register then fails until `harness install` runs again.
A repository's files come from its registry entry, else the manifest's
`roles`, else the first usual path it tracks (a log whose unit column says Task is
read by that column); `--list` and `--dry-run` say which source each value came from.

`[M]` **A failure costs one week, never the rest.** A failed export is logged in
`$HARNESS_HOME/retro/weekly-log.jsonl`, the others still run, and the run exits 1.
> Origin: the first export of four repositories took 27 s and wrote digests of
> 1.3–6.3 KB.

`[B]` The usual paths, in `scripts/lib/retro-weekly-core.mjs`'s settings block. Its
tests, `scripts/lib/retro-weekly-core.test.mjs`, run with `node --test`.

## Phase F — across projects

`[M]` **The weekly harness round runs in this skill's own repository, with no owner
approval.** `harness check` reads, read-only, each registered repository's
`docs/harness/upstream-notes.md` at its mainline, one item per line:

```
- YYYY-MM-DD | <unit id or none> | <what happened, one sentence> | evidence: <path[:line] or transcript:<session id or file>:<line>> | cost: <n>h or $<n> or none | where: template or bindings
```

and the last 7 days' daily notes, each measured alarm. Five questions: **Real** (a
transcript, log or run shows it happened), **Plain** (an ordinary agent command
reaches it), **Costs product** (it blocked, slowed or broke a product unit or the
mainline, by a measured amount), **Where** (template code here, bindings in the
project), **Small** (at most $60, 2 rounds and 1 day, or split). Each item gets one
verdict: `BUILD` (Real and Small, and Plain or Costs product), `KNOWN-LIMIT`
(crafted: not Plain and no product cost), `EXPIRE` (any other failure, 14 days after
first seen) or `OPEN` (an answer still unknown), in
`$HARNESS_HOME/check/<YYYY-Www>.{md,json}`.

- **Build what passes, removal first.** A release goes out when this repository's
  tests, the guard matrix and the golden replay pass.
- **Promote mechanism, never thresholds.** A pattern found in two or more projects,
  or a template logic error found once, becomes a change to this skill. A project's
  `[B]` values stay that project's; a fix to them runs in its idle capacity.
- **The budget:** at most 15% of a project's spend over the last 7 days and one
  Small item in flight, never while a product row is ready (`harness due --claim`
  prints `WAIT` or `BUDGET`).
- **Cite the evidence.** Each item names the notes and flags it rests on, so the next
  week can measure it.
- **The owner gets a weekly digest, not a card.** Anything that loosens a check on
  the mainline or on deploys is listed first.

> Origin: before v5, `review-gate` went from one project to a template by hand, and the
> four vendor skills promoted user-global from another's sessions were never read again
> (0 calls). A promotion with no evidence behind it has nothing to measure it by.
> Origin, the v13 week: about half the spend ($2.0k of $4.1k) went to harness work,
> and one install landed no product in 6.4 days.
