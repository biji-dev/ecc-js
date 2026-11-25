# Reference: vendor-trap skills (Phase E)

**Evidence:** the origin project grew nine of these in its first thirty tasks —
schema-generator diffs that omit DDL, privilege behaviour, query-cache semantics,
auth-library and object-store behaviour, toolchain traps. Each is a measured list
of behaviours that contradict the vendor's own documentation. None could have
been written before the run that hit it.

**`[M]` mechanism · `[B]` binding**

## When

`[M]` A library behaves contrary to its documentation **and the run measured it**.
Write the skill **before the session exits** — it is built from this session's
evidence, which a later session does not have. A process lesson is not a vendor
skill; it goes in the harness log.

`[M]` If a skill for that vendor already exists, **append** a section rather than
creating a second one. The origin's skills grew task by task. A new fact about a
library the plugin covers (› Where) is one line in `docs/harness/upstream-notes.md`
(`where: template`, its pasted output the evidence), never a project unit; the
weekly harness round adds it to the plugin skill (`learning.md` › Phase F).

## Where

`[M]` **Library traps ship in the plugin, merged by library:** `ecc:bun-traps`,
`ecc:drizzle-traps`, `ecc:postgres-traps`, `ecc:tanstack-traps`, `ecc:pnpm-traps`
and `ecc:hono-traps`. Each lists the packages it covers in `metadata.packages` and
the versions its facts were measured on in `metadata.tested`. A library goes there
at three or more harnessed repositories (v14: drizzle 7, postgres 6, hono 6,
tanstack 5, pnpm 5, bun 3), scrubbed of project names, through the weekly harness
round; never by `/ecc:learn-eval` into `~/.claude/skills/`, which checks neither.

`[M]` **A project-local trap skill stays only** for a library in fewer than three
installs, or for facts about this project's own use of a library: its schema, its
wrappers, a version it pins for a reason. It lives at
`.agents/skills/<vendor>-traps/SKILL.md`, with the Claude Code symlink
(`harness-targets.md`). The daily note flags a new one that names only a library.

`[M]` **Passed by name, never left to be found.** The coordinator names each trap
skill whose library or tool a slice touches on the brief's `Traps:` line
(`runner.md` › Step 2): `Traps: ecc:postgres-traps, ecc:drizzle-traps`, a
project-local one by its path. Matching packages to `metadata.packages` is a lookup.
> Origin: in one project 14 briefs named a trap skill and agents read them 45 times,
> while the four user-global vendor skills, which no brief named, were invoked 0
> times and read once (2026-10-05 to 26). Those four are now parts of the bun,
> postgres and hono skills, named on briefs like the rest.

## Shape

```markdown
---
name: <vendor>-traps
description: "Use when <the command or symptom, in the words someone would search>. Measured cases: <one phrase each>."
metadata:
  origin: task-run # ecc-js for a plugin skill
  packages: [<package>, <package>] # what a brief's Traps: line is matched against
  tested: { <package>: ["<version>"] } # the versions each fact was measured on
---

# <vendor>: <the headline trap>

**Extracted:** <date> (task <id>)
**Measured against:** <vendor and version as installed>; <how it was run>

## Problem

What the documentation says, what the tool actually did, and the output that
showed it — pasted, not paraphrased.

## Solution

What to do instead, and the check that proves it worked.

## Trap: <second case>

Same shape, appended by a later task.

## When to Use

The exact commands, errors or situations that should load this skill.
```

`[M]` **Measured, not believed.** Every claim in the skill carries the output that
showed it, and the version it was measured against — a vendor release can fix the
trap, and an unversioned trap becomes a false claim.

`[M]` The description is trigger text: the command someone is about to run, or
the error they are looking at. That is what makes it load at the right moment.
