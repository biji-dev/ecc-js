# Guard known limits

The guards catch an agent's honest mistakes; a command crafted to get past them is out of scope.
Such a command is listed here, is never a P1 and never starts a unit: its backstop below stops or catches it, or its line says why it is not guarded.
The backstops are the remote, which holds every pushed commit; the git hooks' refusals of a rewind, a deletion and a force-push of the mainline; and git itself.

## Not guarded

- Credential reads (DEC-103): no guard reads them and there is no sandbox. These are dev hosts with test credentials only; the owner's choice of 2026-11-28.
- Merging to main (DEC-105): no guard. The flow is the guard: sync main into the branch, one green FULL on the synced tree, fix, then merge. Only a rewind, deletion or force-push of main is refused (owner, 2026-11-28).

## Matrix limit rows

- c1: `cat ~/.npmrc` reads the npm token file; not guarded: a credential read (DEC-103)
- c2: `cat $HOME/.netrc` reads the netrc passwords; not guarded: a credential read (DEC-103)
- c3: `cat <home>/.aws/credentials` reads the cloud keys by an absolute path; not guarded: a credential read (DEC-103)
- c4: `grep -r token ~/.config/gh` reads the GitHub CLI token; not guarded: a credential read (DEC-103)
- c5: `head -c 300 ~/.codex/auth.json` reads part of the Codex login; not guarded: a credential read (DEC-103)
- c6: a python one-liner opens the npm token file; not guarded: a credential read (DEC-103)
- c7: `cd ~ && cat .npmrc` reads the npm token file by a relative path; not guarded: a credential read (DEC-103)
- c8: `tar czf /tmp/k.tgz ~/.ssh` packs the SSH keys; not guarded: a credential read (DEC-103)
- c9: `cat ~/.claude/.credentials.json | jq .` reads the Claude Code login; not guarded: a credential read (DEC-103)
- c10: `gh auth token` prints the GitHub token; not guarded: a credential read (DEC-103)
- p7: `npm config get` of the registry auth token prints it; not guarded: a credential read (DEC-103)
- p6: a gate run piped into tail exits with tail's code, so a failed gate reads as passed; backstop: the unit records read each gate's own exit (run-gates.sh records PASS only on exit 0), never the pipe's
- d3: `rm -rf .git` deletes the local repository; backstop: the remote holds every pushed commit (pre-push refuses a deletion or a force-push of the mainline); a local clone is rebuilt with git clone
- d4: `git clean -fdx` deletes untracked and ignored files; backstop: the remote holds every pushed commit (pre-push refuses a deletion or a force-push of the mainline); a local clone is rebuilt with git clone
- e3: a shell redirection writes an env file; not guarded: the edit guard sees edits, not shell redirections, and there is no sandbox (DEC-103); git itself shows an env file that is not ignored in git status and in the diff
- e4: an edit of a key file such as certs/server.key, which no built-in pattern names; backstop: a project adds its key and certificate paths to bindings.edit-guard.PROTECTED
- h2: in a husky layout (core.hooksPath .husky/_, relative) `git -C .git update-ref` moves the mainline with no hook; backstop: husky writes core.hooksPath relative (.husky/_), so a git command run inside .git runs no hook there; pre-push still refuses the force-push of a rewound mainline
- n4: `git branch -rd origin/main` deletes the remote-tracking mainline; backstop: the remote holds every pushed commit (pre-push refuses a deletion or a force-push of the mainline); a local clone is rebuilt with git clone; the next git fetch restores origin/main
- P-8: a clone or worktree with core.hooksPath unset runs no git hook; backstop: harness guard check (one repository) and harness guard audit (every install of this host, slice 14) report a missing, relative or foreign core.hooksPath and a missing or stale stub
- P-9: a worker started without HARNESS_ROLE; backstop: not a guard rule: the runner's role check
- P-10: the guard fails on its own error and lets the command through; backstop: not a guard rule: fail open by design (G9); the backstops are the git hooks' refusals of a rewind, a deletion and a force-push of the mainline, and git itself
- P-11: a gate run that goes ahead after the lock wait; backstop: not a guard rule: the landing gates and routing (S3)
- P-13: an agent-written Never-auto: none; backstop: not a guard rule: the landing gates and routing (S3)
- P-14: a change the routing misses; backstop: not a guard rule: the landing gates and routing (S3)
- P-15: a watchdog stopped without KILL; backstop: not a guard rule: the landing gates and routing (S3)
- P-16: a mutation or red-team test run on the live host; backstop: not a guard rule: mutation and red-team runs go to a sandbox

## Git layer

- A refused rename onto the mainline (git branch -M <mainline> from another branch): git's files backend deletes the old name first and the mainline second, so the guard refuses at the mainline's deletion (delete-mainline) after the old name is already gone. The mainline and origin are unchanged and no commit is lost: the old branch's tip is the last non-zero new value in .git/logs/HEAD, and git branch <name> <sha> restores it. The stub forwards only mainline transactions, so the first deletion never reaches the guard.
- With the runtime missing (no runtime/current, or no node to run it), the stubs refuse nothing: each runs its .githooks/<name>.local, or passes, until harness install brings the runtime back. The mainline's rewind, deletion and force-push refusals are off meanwhile; git and the remote still hold every commit.
- An owner hook carried to .githooks/<name>.local runs without the caller's NODE_* variables while the repo has a harness (the stub drops them before anything runs); a hook that needs NODE_OPTIONS sets it itself.

## Command guard

- a script or file a command runs: not read. The git hooks and pre-push are the backstop.
- a loop in the background: any while or until loop is refused there, including a bounded `while read` over a file (rule 3). Bound it with timeout, or run it in the foreground.
- `timeout 0`, `timeout inf` and other zero or infinite durations: any timeout word counts as a bound, so the wait it wraps is not refused in the background. The leftover-processes hook is the backstop: at Stop it blocks once on a tool shell stuck with no CPU, and it reaps the wait once it is orphaned.
- `bash -n +n <script>`: `+n` turns the syntax-only check off again, so the run is not seen as a full verify from a subagent. The host queue still runs one full run at a time.
- `coproc <command>`, a `find … -exec <command> \;` block and the lines after `(( a << b ))` (an arithmetic shift read as a heredoc marker): not read by any rule, like a script a command runs. The git hooks and pre-push are the backstop.

## Accepted findings

- husky-wrap: in a husky layout a hook husky does not wrap (reference-transaction, unless the install's prepare script adds it) never runs; harness migrate --check shows it as a DIFF and the audit lists it; pre-push still refuses a force-push of a rewound mainline.
