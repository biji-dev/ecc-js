# Reference: which agents read what

The harness is generated **for the agents this project actually uses** — decided
from the project's files, never from the machine running the bootstrap. Claude
Code is the default target; the others are additive.

| Signal in the project | Means |
|---|---|
| `CLAUDE.md`, `.claude/` | Claude Code |
| `AGENTS.md` alone, `.codex/` | Codex |
| `.zcode/` | ZCode |
| `AGENTS.md` and a Kimi config the owner names | Kimi |
| nothing | ask; default to Claude Code plus `AGENTS.md`, so a second agent can join later |

## What a v14 install holds

`[M]` **The facts in the repository, the code on the host.** Since v14 the code, the
agents and the hooks live once per host under `$HARNESS_HOME` (default
`~/.agents/harness`), and every install holds the same four things, whichever agents
read it:

| Path | Holds |
|---|---|
| `.agents/harness.json` | the bindings: only the values that differ from the defaults; over 150 lines is a warning to trim, over 1000 an error |
| `.githooks/pre-commit`, `pre-merge-commit`, `reference-transaction`, `pre-push` | four stubs of at most 16 lines that hand each hook to `harness git-hook <name>`, with `core.hooksPath` set to `.githooks` (absolute); a project's own hook is `<name>.local` beside its stub. When the runtime or a node is missing, a commit, move or push of the mainline is refused, and `pre-commit`, `pre-merge-commit` and `pre-push` run only that `.local`. Under husky `core.hooksPath` stays at `.husky/_`, and each `.husky/<name>` calls its stub first |
| `.agents/skills/task-runner/SKILL.md` | the project page, at most 80 lines: the plan or change documents, the id shape, the product rules and one pointer to the runtime's runner |
| the pointer block in `AGENTS.md` | one block, `harness:begin pointer` to `harness:end pointer`, that sends every agent to the page and the runtime's runner; beside it only the `rules`, `policy`, `risk-map`, `merge` and `earned` blocks |

It holds no harness copy: no scripts from `templates/`, no `.claude/hooks/`, no
generated agent, no `process.md` and no manifest. Per agent host, `harness install`
does the rest once:

- **Claude Code:** the hooks go into `~/.claude/settings.json`, with a backup, and do
  nothing outside a harness repository; `EnterWorktree` goes into its
  `permissions.allow` (uninstall takes it out only if install added it). The agents are the plugin's:
  `ecc:claim-auditor`, `ecc:blast-radius-auditor`, `ecc:plan-conformance-auditor`,
  `ecc:implementer` and `ecc:crosscheck-auditor`.
- **Codex:** the hooks go into `~/.codex/hooks.json`, which Codex asks the owner to
  trust once. The agents are `~/.codex/agents/<name>.toml`, the same names without
  `ecc:`, each with its `model`, `model_reasoning_effort = "high"` and `sandbox_mode`
  (`read-only` for an auditor, `workspace-write` for the implementer); a file without
  the generated header is the owner's and stays.
- **ZCode:** the hooks go into `~/.zcode/cli/config.json`. ZCode has no user agents,
  so a ZCode install keeps its per-repository agent files; the project's
  `.zcode/config.json` keeps only its own entries.

`[M]` **The guards are the runtime's; a project adds data.** In
`.agents/harness.json`, `bindings.edit-guard.PROTECTED` adds path patterns
(`{re, flags?}`) to the edit guard's built-in ones, and
`bindings.command-guard.EXTRA_RULES` adds command rules
(`{name, re, flags?, reason, cite?, owner?}`), checked after the built-in ones; an
entry that is not usable is dropped and logged as a `guard-error`. `pre-push` alone
refuses a force push or delete of a protected branch: `bindings.command-guard.MAINLINE`
when bound, else the `mainline` field's names with `main` and `master`, the mainline
always among them. `harness guard matrix` runs the 76 rows of
`runtime/guard/matrix.json` with the default bindings. The guards' known limits, each
with its backstop, are in `runtime/guard/known-limits.md`.

`[M]` **`harness migrate --check` is the test.** It passes when the page is at most 80
lines and names the plan file, the ids and the product rules, `AGENTS.md` holds the
pointer block, no harness copy is left, the stubs and `core.hooksPath` are current,
and each value migrate refused is still bound or named on the page (`upgrade.md` ›
Upgrading to v14). It fails while the old command guard's function rules are not
rewritten as `bindings.command-guard.EXTRA_RULES` (`MIGRATE check FAIL
command-guard.EXTRA_RULES: the old install's function rules (<names>) are not
rewritten: …`) and on a guard list entry that is not usable (`MIGRATE check FAIL
bindings bindings.<module>.<NAME>[<i>]: <why>; the guard drops it`). `harness doctor`
checks the host side:
the runtime, the shim and its PATH link, the node it finds (PATH, then the login shell; 18 or later), the host file, the registry (schema 2, each
entry homed here), each agent host's wiring, Claude Code's `EnterWorktree` allow entry,
Codex's agent files and a hook's no-op time outside a repository. Inside a harness
repository homed here that the registry lacks it prints `DOCTOR WARN repo-unregistered
<top>: harness migrate --apply`. It cannot read whether Codex trusts the hooks, so
`codex-hook-trust` is always a `WARN` naming how to approve them.

`[M]` **The sections below are the per-repository forms up to v13:** what
`harness-status.js` fingerprints, and what `harness migrate` reads, carries and
deletes. Their budgets, the symlink rule and the rules for the instruction files still
hold for `AGENTS.md`, `CLAUDE.md` and the page.

## The shared layout

`[M]` **One owner per fact, readable by every agent:**

| File | Holds | Read by |
|---|---|---|
| `AGENTS.md` | rules (one clause of origin + link), the stakes line and never-auto policy, risk map, merge policy, tripwire slots, commands, the pointer block (the `run` pointer up to v13) | every agent; Claude Code through `@AGENTS.md` |
| `.agents/skills/task-runner/process.md` | up to v13, the run's blocks: task types, tiers, gate table, stops, scope guard, context, triggers, models; a v14 install folds them into the page | the runner, before step 0 and on resume |
| `CLAUDE.md` | line 1 `@AGENTS.md`, then only Claude specifics: model map, agent names, skills, hooks | Claude Code |
| `.agents/skills/<name>/` | the real skill files | Codex, ZCode, Kimi |
| `.claude/skills/<name>` | a **committed relative symlink** to `../../.agents/skills/<name>` | Claude Code |
| `.claude/agents/*.md` | auditor and reviewer definitions, up to v13 and on ZCode; from v14 the plugin's agents | Claude Code; others receive them as briefs |

`[M]` **Propose the split; do not impose it.** A project that uses only Claude Code
and already keeps everything in `CLAUDE.md` may keep `CLAUDE.md` as the harness
file and `.claude/skills/` as the real store. Say what a second agent would then
miss, and let the owner choose.

`[M]` **Edit the real file, never through the link.** A new skill gets its link
in the same commit. On Windows without symlink support, or where the project
refuses committed symlinks, copy instead: `harness-status.js` compares the copy
with the real store file by file (`skill-link-drift`).

`[M]` **A plain file read does not expand `@AGENTS.md`.** Any agent told to read
the rules (the auditors especially) reads both files.

`[M]` Skill descriptions stay under 1024 characters — the strictest loader's
limit.

## Keeping the instruction files small

`[M]` **Every session re-reads them.** Budget them, and keep each fact in one place:

| File | Holds | Budget `[B]` |
|---|---|---|
| `AGENTS.md` | each rule as **rule + one clause of why + a link**; the policy; commands; the area-rules index | its current size, rounded up to the next 1,024 bytes — and under 32 KB where Codex reads it (its default project-doc cap truncates the rest silently) |
| `process.md` | the run's blocks (below) | its current size, rounded up to the next 1,024 bytes |
| `CLAUDE.md` | `@AGENTS.md`, then Claude specifics only | its current size, rounded up to the next 1,024 bytes |
| `.claude/rules/<area>.md` | rules that apply to one area, with `paths:` frontmatter so Claude Code loads them on reading a matching file | per file |
| `docs/harness/rule-origins.md` | the full origin of every shipped rule (`rules.md` §1), generated | none |
| the state file | one unit's state (`scope-guard.md`) | 8 KB |
| each `SKILL.md` | one skill | 500 lines |

`[M]` **Budgets ratchet from the current size.** Generation sets each to the file's
size today, rounded up to the next 1,024 bytes, and the lint fails only above it. A
118 KB `CLAUDE.md` must not fail on day one; it must not grow either.

`[M]` **The run's blocks.** Only a run needs the task types, tiers, gate table,
owner stops, scope guard, context rules, specialist triggers and model routing, so
they live in `.agents/skills/task-runner/process.md` under the same
`harness:begin <id>` markers, not in `AGENTS.md`; the manifest records each at that
path. `AGENTS.md` keeps a three-line `run` block: every change runs through
`task-runner`, and its process is in that file. `process.md` has a budget of its own
and is not in `--base`. A citation of a moved section names `process.md`.
> Origin: one install's base reached 51,192 of its 51,200 bytes, with `AGENTS.md`
> at 43.5 KB — past Codex's 32 KiB read — before its first product test; about
> 20 KB of it was these blocks, loaded by every Codex run that only reviews a diff.

`[M]` **Area rules are indexed in `AGENTS.md`**, one line each:
``- `<file>.md` — <what it covers> (`<first path glob>` …)``; a rule in a
subdirectory (Claude Code loads `.claude/rules/` at any depth) by its path under the
rules dir, `web/react.md`. Sub-agents and other
agents do not load path-scoped rules on their own, so **every brief names the ones
that apply** — `node scripts/check-agent-docs.mjs --rules-for <files>` lists them.

`[M]` **The agent-docs lint** — `templates/scripts/check-agent-docs.mjs`, installed
to `scripts/` and run as a verify gate. It checks the `@AGENTS.md` import, the
budgets, that every `paths:` glob matches a tracked file, that the index and the
rule files agree both ways, that links and backticked paths resolve, skill and
agent frontmatter (a "read-only" agent listing `Bash`, `Edit` or `Write` fails),
secret patterns (masked in its output), and the base: the bytes every session loads
from the repository, against a ratcheted target — `--base` lists the files
(`context.md` › The window, the gate wait and the base). Its test,
`templates/scripts/lib/check-agent-docs.test.mjs`, ships beside it. Its `CONFIG`
block is `[B]`.

`[M]` **Citations of `AGENTS.md` hold** (the lint's tenth check). An instruction
file or a code comment (`citeFiles`) that sends a reader to `` `AGENTS.md` › Name ``,
`` `AGENTS.md` (Name) `` or a quoted name or phrase fails once `AGENTS.md` loses it.
A name is the words up to the next punctuation, and holds while it is a heading or
a bold lead, begins one ("› Context" for "Context budget and reporting") or one
begins it ("› Gates apply"); a quoted name or phrase holds while `AGENTS.md` still
has those words. One project's audit counted about 35 comments that renamed headings had
orphaned before it wrote its own lint (2026-09-27), which this check generalises. In
eight installs (2026-10-26) it read 183 cited names and failed 6. Five sit on three
lines (each task-runner skill has a `.claude` and an `.agents` copy): `› Policy` in
one project names no section, a quote in another is not `AGENTS.md`'s words, and
a third's "› Reviewers maps each name to a dispatch" runs an abbreviation into prose
(`` (`AGENTS.md` › Reviewers) maps … `` holds). The sixth is the second one's own parser
test, whose citations are fixtures: such a file goes in `citeExempt`.

`[M]` **Thin per-agent skills, one shared script.** When a procedure is a command
sequence (verify, a wrapper), write it once as a script and let each agent's skill
call it; never maintain the same sequence in three skill files.

## Claude Code — the default

- **Models:** from the risk map (`gate-design.md`) — Opus for the main session,
  gates, critical code, the one unit code review on Full, the triggered specialists
  and the claim auditor's lane C; Sonnet for cold slices, delegated builders, the
  step 8c claim audit, the conformance auditor, `pr-test-analyzer`, doc rewrites and runners; the second family for
  per-slice review, Small review, fix re-reviews and the adversarial pass. Pass
  `model` and `effort` on every Agent dispatch, and pin `effort: high` in every
  agent file.
- **Agents:** `.claude/agents/*.md` with `model:`, `tools:`, `effort:` and
  `autoCompactWindow:` frontmatter — `tools` is enforced, so the conformance and
  blast-radius auditors' read-only bound is real; `autoCompactWindow` only lowers
  the window (`runner.md` › The implementer agent). Generated:
  `plan-conformance-auditor.md`, `blast-radius-auditor.md`, `claim-auditor.md`,
  `implementer.md`.
- **Hooks:** the commit guard is a git hook, not a Claude hook, so every agent
  and every human is guarded. The context-budget and session-resume hooks are
  Claude-only (`context.md`); session-resume runs on `SessionStart` and `UserPromptSubmit`.
- **The leftover hook** (`machine.md`), on every Claude Code install: one entry each
  on `SessionStart`, `Stop` and `UserPromptSubmit`, `node
  "$CLAUDE_PROJECT_DIR/.claude/hooks/leftover-processes.mjs"` with `"timeout": 30`.
  The user's settings allow the machine sweep in auto mode, scoped to its path:
  `"Bash(node ~/.agents/harness/machine-sweep/machine-sweep.mjs:*)"` in
  `permissions.allow` (the classifier blocked it 12 times in one install).
- **Hooks read their stdin JSON** (`tool_name`, `tool_input`, `cwd`, the transcript
  path). Never an environment variable the hook documentation does not list: an
  inline hook reading `$CLAUDE_FILE_PATHS` depends on something no release promises
  to set, and fails silently the day it stops.
- **The command guard** — up to v13 (since v14 the runtime's eight-rule text guard,
  `commit-guard.md` › The owner key), `templates/command-guard.mjs`, a `PreToolUse` hook on
  `Bash`, installed to `.claude/hooks/command-guard.mjs`. It parses the command
  (heredocs and quoted text removed, split on shell operators, wrappers such as
  `env`, `sudo`, `timeout`, `nice`, `xargs`, `command`, `exec`, `time` and `nohup`
  stripped with their options) and refuses
  `git commit --no-verify` or `-n`, `git push`, `git merge` or `git pull --no-verify`,
  and, on any git command, `HUSKY=0` (or a `HUSKY` it cannot resolve), a
  `core.hooksPath` override (`-c`, or an inline `GIT_CONFIG_*` such as
  `GIT_CONFIG_KEY_0=core.hooksPath`) or a `PATH` (its values composed in order)
  that adds a directory a node could be planted in (empty, relative, temporary,
  inside the repository, or unresolvable), since every ref move runs a hook; on a
  line that runs git, one of those names changed by a form it does not read
  (`read`, `printf -v`, `for`, a nameref, `${NAME:=…}`); `NAME+=` and `NAME[i]=`
  count as assignments;
  `NODE_OPTIONS` and `$HOME/…` entries pass, as the guard's node runs with every
  `NODE_*` unset (the shim moves each to `HARNESS_CALLER_NODE_*`; only `harness run`,
  `harness gates` and `harness tests time` give them back, to the product code they
  start, and a harness check never does); a
  `git config` write of `core.hooksPath` (setting it to husky's relative `[B]`
  `HOOKS_DIR`, to the main checkout's `<top>/<HOOKS_DIR>`, to
  `"$(cd "$(git rev-parse --git-common-dir)/.." && pwd -P)/<HOOKS_DIR>"` where the common git dir is a
  `.git`, or in the main checkout to `"$(git rev-parse --show-toplevel)/<HOOKS_DIR>"` stays allowed; in a
  linked worktree of a repository whose git dir is kept outside the main checkout every form is refused,
  and the refusal says to set it in the main checkout), a force-push or delete of the mainline,
  (`landing-override`) a line that sets `HARNESS_LANDING` in any form but the owner
  key, or a git line that names it other than to read it, its refusal naming the
  one-line form,
  (`host-override`) a git line that names a host variable other than to read it
  (`$NAME`), or clears it (`env -u`, `env -i`, `exec -c`)
  (`HARNESS_HOST`, `CLAUDECODE`, `CODEX_THREAD_ID`, `CODEX_SANDBOX`, `ZCODE_*`),
  (`merge-ff-mainline`) a `git merge` onto the mainline without `--no-ff` or a
  `git pull .` there, which the guard's ref check would refuse less cleanly, and
  (`codex-background`) a Codex or run-wrapper launch sent to the background
  with a shell `&`, (`unbounded-wait`) a background `while` or `until` loop, `tail -f`
  or `watch` that no `timeout` encloses, and (`full-verify-executor`) a `run-gates.sh`
  run without `--since` or `--list` inside a subagent (`agent_id` set), and
  (`credential-read`) a read of a credential file under a home directory: `~/.npmrc`,
  `~/.netrc`, everything under `~/.ssh` (public keys and `known_hosts` too: the rule
  reads names, not contents), `~/.aws/credentials`, `~/.config/gh/hosts.yml`,
  `~/.docker/config.json`, `~/.codex/auth.json` and `~/.claude/.credentials.json`, by
  a program that prints or copies it, a redirect, an inline script (`node -e`,
  `python -c` and kin) or a recursive read of a directory holding one. Its refusal
  says the values would land in the transcript and to check presence with
  `test -s <file>`; a project's own `.env` is out of its scope. It reads names in the
  line, so a subcommand that prints a secret (`gh auth token`, `aws configure get`,
  `npm config get`, a credential helper), a wrapper (`stdbuf`, `script`, `busybox`),
  a name built from pieces and a script file pass: its header lists the limits. `EXTRA_RULES`
  is `[B]`, and each rule gets the command's `env` and `background`. A commit message
  that *mentions* `--no-verify` passes. It exits 2 to block and 0 on any error. **The
  owner key** (`commit-guard.md`; a mainline push under `Push deploys: yes` goes this
  way, since `pre-push` refuses it otherwise, `push-deploys`) exits 0 with an `ask` that shows the landing verdict where the mode
  asks (`default`, `acceptEdits`, `auto`, `plan`); elsewhere, and on Codex, ZCode and
  Kimi, it refuses, ending `` The owner runs it: `! <the command>` ``. It stops an
  agent's own mistakes and the obvious retry, not a determined adversary — its header lists what it cannot see.
  It replaces a plugin's keyword hook: the harness depends on no plugin hook, since a
  machine may have them all disabled.

  ```json
  { "hooks": { "PreToolUse": [{ "matcher": "Bash", "hooks": [{ "type": "command", "command": "node \"$CLAUDE_PROJECT_DIR/.claude/hooks/command-guard.mjs\"", "timeout": 10 }] }] } }
  ```
- **The edit guard** — `templates/edit-guard.mjs`, a `PreToolUse` hook on `Edit`,
  `Write`, `MultiEdit` and `NotebookEdit`, installed to `.claude/hooks/edit-guard.mjs`.
  It reads the paths from stdin (`tool_input.file_path`, `notebook_path`) and refuses,
  with exit 2, an edit of a path its `PATTERNS` match: the `[B]` `BUILT_IN` patterns,
  env files that hold secrets (`.env`, `.envrc`, `*.env` and their suffixed forms
  such as `.env.local`) and installed packages, always, plus each entry of a
  `PROTECTED` binding, which can only add (since v14, where binding `BUILT_IN` does
  nothing; up to v13 `PROTECTED` was the whole list). A committed template such as
  `.env.example` or `.env.production.sample` stays editable. It tests the
  path as written and the path the write lands on, through symlinks, and matches
  without case (macOS and Windows volumes ignore it): `.ENV`, or `deps/` linked to
  `node_modules/`, is refused too. It replaces
  inline hooks on `$CLAUDE_FILE_PATHS`, which Claude Code does not set: one project's
  `.env` guard and formatter read it, so neither ever ran (the 2.1.308 binary holds no
  such name). A `PostToolUse` formatter imports its `editedPaths`.

  ```json
  { "hooks": { "PreToolUse": [{ "matcher": "Edit|Write|MultiEdit|NotebookEdit", "hooks": [{ "type": "command", "command": "node \"$CLAUDE_PROJECT_DIR/.claude/hooks/edit-guard.mjs\"", "timeout": 10 }] }] } }
  ```
- **Each hook ships with its test** (`templates/scripts/lib/command-guard.test.mjs`,
  `edit-guard.test.mjs`, `context-budget.test.mjs`, `session-resume.test.mjs`),
  installed to `scripts/lib/`. The test drives the installed hook with the payload
  the host sends, so the project's counted `harness` gate fails the day an edit
  breaks it.
- **The review workflow** (optional, Full tier) — `templates/workflows/review.workflow.js`,
  installed to `.claude/workflows/review.workflow.js` and run by name with the Workflow
  tool. Its `MODELS`, `AGENTS` and `TRIGGERS` block is `[B]`; it passes `model` and
  `effort` on every agent call and verifies every P0 and P1, failing closed. It
  cannot run commands or ask the owner, so the gates and triage stay with the
  session.
- **Exclude other projects' instruction files** with `claudeMdExcludes` in
  `.claude/settings.local.json` only — it is a per-machine setting.

## Codex

- **Instructions:** `AGENTS.md`. **Skills:** `.agents/skills/`.
- **Agents:** `.codex/agents/<name>.toml`, generated when Codex is a target, one per
  generated Claude agent: `name`, `description`, the agent file's brief as
  `developer_instructions`, and `model` and `model_reasoning_effort` from
  `.agents/harness-models.json` (`gate-design.md` › Model and effort). **A TOML bounds
  no sandbox:** "Other session settings, including `sandbox_mode`, `approval_policy`,
  `model_provider`, and `mcp_servers`, don't override the parent configuration when
  placed in a custom agent file", and its instructions "can ask an agent to avoid
  edits, but they don't create a separate read-only sandbox" (Codex's subagents
  documentation). The read-only bound the conformance and blast-radius auditors need
  is `codex exec -s read-only`: `codex-run.mjs`'s read-only kinds, `lane-a` for the
  conformance checklist.
- **Models:** the session's own effort is `config.toml`'s `model_reasoning_effort` —
  the project's `.codex/config.toml` first, in a trusted repository — and
  `harness-host.mjs` flags one above `high`: start the session with
  `-c model_reasoning_effort=high`. A profile is a file, not a `[profiles]` table:
  `codex -p <name>` layers `$CODEX_HOME/<name>.config.toml` on the user config
  (`--help`, 0.163).
- **As the second family for Claude Code:** through the `codex-run.mjs` wrapper
  (`cross-model.md`).
- **As the host:** its second family is Claude, through `claude-run.mjs`
  (`cross-model.md` › When the host is not Claude Code). The `workspace-write`
  sandbox has no network and cannot write `~/.claude`, so `claude-run` runs outside
  it, on the approval Codex asks for.
- **Hooks:** the command and edit guards run under Codex unchanged, from
  `.codex/hooks.json`, which Codex loads only once the project's `.codex/` layer is
  trusted. Its stdin carries `tool_name`, `tool_input` and `cwd`; "`Bash` and
  `apply_patch` use `tool_input.command`". Every file edit reports as `apply_patch`
  (the `Edit` and `Write` matchers alias it), and the edit guard reads the patch's
  `*** Add File:`, `*** Update File:`, `*** Delete File:` and `*** Move to:` lines
  against `cwd`, indented too where a file section may start (inside an Update hunk
  a space-led line is context). Exit 2 blocks, as on Claude Code. Set `timeout`:
  Codex's default is 600 seconds.

  ```json
  { "hooks": { "PreToolUse": [
    { "matcher": "apply_patch|Edit|Write", "hooks": [{ "type": "command", "command": "node \"$(git rev-parse --show-toplevel)/.claude/hooks/edit-guard.mjs\"", "timeout": 10 }] },
    { "matcher": "Bash", "hooks": [{ "type": "command", "command": "node \"$(git rev-parse --show-toplevel)/.claude/hooks/command-guard.mjs\"", "timeout": 10 }] }
  ] } }
  ```

## ZCode

- **Instructions:** `AGENTS.md` only — put a pointer to anything Claude-only.
  **Skills:** `.zcode/skills/` or `.agents/skills/` (it reads both).
- **No project agent registry.** The runner dispatches a general-purpose agent
  with the agent file's full text as its brief; `tools:` is not enforced, so the
  orchestrator spot-checks the auditor's citations (`conformance-auditor.md`).
- **Model pinning** exists only on dynamic workflows (`subagent_model`); ad-hoc
  dispatches run on the session model. When the split matters, batch the bounded
  work into a workflow (the `delegate-tasks` skill describes one).
- **The second family** is Codex, through `codex-run.mjs`; Claude, through
  `claude-run.mjs`, when Codex is out. ZCode sets `CLAUDE_*` variables too, so
  `harness-host.mjs` reads any `ZCODE_*` variable first. ZCode's shells carry its
  own (`ZCODE_APP_VERSION`, `ZCODE_ENV`), so the script names it without help;
  `HARNESS_HOST` stays the owner's override, set in the environment ZCode gives its
  shells, never in a shell profile the other hosts read too.
- Check whether the session model reads images before planning a visual step.
- **Hooks:** the command and edit guards run under ZCode unchanged, from the
  workspace's `.zcode/config.json` (the user's own is `~/.zcode/cli/config.json`)
  under its top-level `hooks` key. They are off by default: set `hooks.enabled:
  true` (the runner also starts when a plugin brings a hook of its own; a harness
  does not rely on that). Workspace hooks have no trust step. A hook gets
  `ZCODE_SESSION_ID` and `ZCODE_PROJECT_DIR`, plus `CLAUDE_PROJECT_DIR` and
  `CLAUDE_SESSION_ID`, never `CLAUDECODE`. Its stdin carries Claude Code's keys:
  `hook_event_name`, `session_id`, `tool_name`, `tool_input` and the event's own
  fields (a `cwd` where the session has one; both guards fall back when it is
  absent). `Bash`'s input is `{ command, ... }`; `Edit` and `Write` send
  `file_path`. The matcher is a case-sensitive regex on the tool name, and ZCode
  maps `ApplyPatch` onto `Write` and `Edit` (no ApplyPatch tool ships, so the
  guard sees `Edit` and `Write`). Exit 2 blocks, with stderr as the reason.
  `timeout` is in seconds (default 60). ZCode expands `${ZCODE_PROJECT_DIR}` in
  the command itself.

  ```json
  { "hooks": { "enabled": true, "events": { "PreToolUse": [
    { "matcher": "Edit|Write", "hooks": [{ "type": "command", "command": "node \"${ZCODE_PROJECT_DIR}/.claude/hooks/edit-guard.mjs\"", "timeout": 10 }] },
    { "matcher": "Bash", "hooks": [{ "type": "command", "command": "node \"${ZCODE_PROJECT_DIR}/.claude/hooks/command-guard.mjs\"", "timeout": 10 }] }
  ] } } }
  ```

  Hook stdout is JSON: `hookSpecificOutput.additionalContext` reaches the model on
  `UserPromptSubmit`; a top-level `systemMessage` is used only when a `Stop` hook
  blocks. So the leftover-processes hook is wired on `UserPromptSubmit` only, with
  `"timeout": 30`. The context-budget hook stays Claude Code's: the
  transcript file ZCode hands a hook holds at most the last message (none on
  `PreToolUse`), so it cannot measure there.
- **When ZCode is the main runtime,** "pass `model` and `effort` on every
  dispatch" cannot hold outside a workflow. The commit guard, a git hook, protects
  every runtime. Say in the harness file which protections and which model pins
  apply to which runtime, and which roles fall back to the session model.

## Kimi

- **Instructions:** `AGENTS.md`. **Skills:** `.agents/skills/`. Treat agent
  files as briefs, as for ZCode.

## Detection, in the report

`[M]` State which agents you generated for and the evidence for each. Generating
for an agent the project does not use is clutter; missing one it does use leaves
that agent unguarded by everything except the git hook.

`[M]` **At run time, `scripts/harness-host.mjs` names the host:** `HARNESS_HOST`,
then any `ZCODE_*` variable, then `CODEX_THREAD_ID` or `CODEX_SANDBOX`, then
`CLAUDECODE`. A host started from another inherits its variables — a Codex run
started from a Claude Code shell carries `CLAUDECODE` — so the inner host's own
variables go first; `HARNESS_HOST` settles anything else. Kimi sets none: it needs
`HARNESS_HOST=kimi`. ZCode's shells carry `ZCODE_APP_VERSION`, so it needs no help
(ZCode, above).
