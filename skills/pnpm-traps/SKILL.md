---
name: pnpm-traps
description: "Use when a gate, hook, CI step or script trusts the exit code or output of pnpm -r --if-present run, pnpm --filter <name> run, pnpm -s -r run test, or a root package.json script that wraps them; when a check is green but ran nothing; when 'No projects matched the filters' appears in a log that ended in exit 0; or when a summary-line regex finds nothing in pnpm -s output although the tests pass by hand. Measured on pnpm 10.30.1: --if-present exits 0 with no script anywhere, a --filter that matches nothing exits 0, a missing test script exits 0 under --filter or -r even without --if-present, -s over two or more packages prints nothing, and --fail-if-no-match catches only the empty filter."
when_to_use: "Writing or reviewing a gate, hook or CI step that runs pnpm -r, pnpm --filter, --if-present, -s, or a root script that wraps them; or a gate stays green after its script, package or test was removed or renamed."
metadata:
  origin: ecc-js
  version: 1
  packages:
    - pnpm
  tested:
    pnpm: ["10.30.1"]
---

# pnpm-traps

pnpm's exit 0 does not mean anything ran. Every fact below was measured on
pnpm 10.30.1 (`pnpm --version`), Node v26.5.0, in a scratch workspace of three
packages installed with `pnpm install --offline`:

- `@lab/a`: `test` and `build` scripts, each a `node -e` echo; `test` prints `Tests  3 passed (3)`, indented six spaces.
- `@lab/b`: `test` only, printing `Tests  5 passed (5)`, indented the same way.
- `@lab/c`: no scripts.

Each command was followed by `echo $?`; the blocks show that output. Measure
again before trusting this on a pnpm other than 10.30.1.

## When to Use

- A gate, hook or CI step runs `pnpm -r`, `pnpm --filter`, `--if-present`,
  `-s`, or a root `package.json` script that wraps them.
- A gate is green after its script, package or test was removed or renamed.
- `No projects matched the filters` appears in a log that ended in exit 0.
- A counted gate fails with "no summary line" although the tests pass by hand.

## How It Works

Each trap: the wrong belief, the fact, the proof, the fix. The fix common to all
of them: give each gate **one named package and a count line it must print**,
and require exit 0 **and** a regex match that needs a non-zero count. Prove the
gate by renaming the script or misspelling the filter and watching it go red.

### Exit codes

#### 1. `-r --if-present` exits 0 when no package has the script

- **Belief:** `--if-present` skips the packages without the script and runs the rest.
- **Fact:** over `-r`, when no package has the script, nothing runs and the
  exit is 0. Without the flag pnpm refuses. A gate on
  `pnpm -r --if-present run build` stays green after the last `build` script is deleted.
- **Proof:**

  ```
  $ pnpm -r --if-present run nosuch
  Scope: 3 of 4 workspace projects
  exit 0
  $ pnpm -s -r --if-present run nosuch
  exit 0
  $ pnpm -r run nosuch
   ERR_PNPM_RECURSIVE_RUN_NO_SCRIPT  None of the selected packages has a "nosuch" script
  exit 1
  ```

- **Fix:** never read a recursive `--if-present` run's exit code as "it ran";
  use one package per gate with a count line.

#### 2. A `--filter` that matches nothing exits 0; `--fail-if-no-match` catches only the fully empty case

- **Belief:** a misspelled filter fails the command.
- **Fact:** a filter that matches no project prints a notice and exits 0.
  `--fail-if-no-match` ("If no projects are matched by the command, exit with
  exit code 1") works only when **no** selector matches; one good selector
  beside a bad one exits 0.
- **Proof:**

  ```
  $ pnpm -s --filter @lab/nope run test
  No projects matched the filters in "<lab>"
  exit 0
  $ pnpm -s --filter @lab/nope --fail-if-no-match run test
  No projects matched the filters in "<lab>"
  exit 1
  $ pnpm -s --filter @lab/a --filter @lab/nope --fail-if-no-match run test
  No projects matched the filters "@lab/nope" in "<lab>"
        Tests  3 passed (3)
  exit 0
  ```

- **Fix:** add `--fail-if-no-match`, and keep the count regex: the flag does not
  catch a missing script (trap 3).

#### 3. A missing `test` script exits 0 under `--filter` or `-r`, even without `--if-present`

- **Belief:** without `--if-present`, a missing script fails.
- **Fact:** `test` is treated differently from other script names. In the
  package's own directory a missing `test` fails; selected through `--filter`
  or `-r` it exits 0 silently. `build` and `lint` fail as expected.
- **Proof:**

  ```
  $ pnpm --filter @lab/c run test
  exit 0
  $ pnpm -s --filter @lab/c --fail-if-no-match run test
  exit 0
  $ pnpm --filter @lab/c run lint
   ERR_PNPM_RECURSIVE_RUN_NO_SCRIPT  None of the selected packages has a "lint" script
  exit 1
  $ cd packages/c && pnpm run test
   ERR_PNPM_NO_SCRIPT  Missing script: test
  exit 1
  ```

  With the `test` scripts removed from every package, `pnpm -r run test` exits
  0 while `pnpm -r run lint` exits 1 with `ERR_PNPM_RECURSIVE_RUN_NO_SCRIPT`.
- **Fix:** only the count line catches it: `pnpm -s --filter @lab/c test`
  prints nothing, so a counted gate fails.

### Output

#### 4. `-s` over two or more packages prints nothing at all

- **Belief:** `-s` hides pnpm's own lines and keeps the scripts' output.
- **Fact:** with one selected package the script's output passes through. With
  two or more (`-r`, two `--filter`s, or a root script that runs `pnpm -r`)
  every line of the children's output is gone, the count line with it. The
  exit code still carries a failure. `-s`, `--silent` and `--reporter=silent`
  behave identically.
- **Proof:**

  ```
  $ pnpm -s --filter @lab/a test
        Tests  3 passed (3)
  exit 0
  $ pnpm -s -r run test
  exit 0
  $ pnpm -s --filter @lab/a --filter @lab/b run test
  exit 0
  $ pnpm -s test            # root script: pnpm -r --if-present run test
  exit 0
  ```

  With `@lab/b`'s test made to fail, `pnpm -s -r run test` printed nothing and exited 1.
- **Fix:** one package per counted gate under `-s`. If a recursive run must be
  read, the **last** reporter flag wins: `pnpm -s -r --reporter=append-only run test`
  printed both packages' count lines (exit 0), while
  `pnpm --reporter=append-only -s -r run test` printed nothing. A regex over a
  recursive run still passes when only one of two packages prints its count
  line, so one package per gate is safer.

## Examples

A counted gate for one package. It runs the command, reads **every** vitest
`Tests` summary line (a package's `test` script may run vitest more than once,
unit then integration), and fails on a failure, a skip or a todo in any of
them, on no summary line, or when the passes summed over all of them fall
below the floor. Each reporter prints its own `RUN` banner and its own summary,
so a run with two reporters (`--reporter=default --reporter=verbose`, or two in
the config's `reporters`) prints the same summary twice; the gate refuses any
summary that does not follow exactly one `RUN` banner, rather than count those
tests twice. A regex for "some tests passed" alone accepts
`Tests  3 passed | 2 skipped` and `Tests  1 passed`, and reading only the last
summary misses a skip in an earlier run:

```bash
FLOOR=12   # the passes this package has today; raise it as the suite grows
out=$(pnpm -s --filter @acme/contract --fail-if-no-match test 2>&1); code=$?
printf '%s\n' "$out"
[ "$code" -eq 0 ] || exit "$code"
printf '%s\n' "$out" | grep -qE '^ *Tests +[0-9]' || { echo "FAIL: no vitest summary line"; exit 1; }
lines=$(printf '%s\n' "$out" | grep -E '^ *RUN +v[0-9]|^ *Tests +[0-9]')
total=0 banners=0
while IFS= read -r line; do   # every run: a package may run vitest more than once
  case "$line" in *RUN*) banners=$((banners + 1)); continue ;; esac
  # each reporter prints a RUN banner and a summary: two reporters in one run count its tests twice
  [ "$banners" -eq 1 ] || { echo "FAIL: $banners RUN banners before: $line"; exit 1; }
  banners=0
  case "$line" in *failed*|*skipped*|*todo*) echo "FAIL: $line"; exit 1 ;; esac
  passed=$(printf '%s\n' "$line" | sed -E 's/^ *Tests +([0-9]+) passed \([0-9]+\)$/\1/')
  case "$passed" in ''|*[!0-9]*) echo "FAIL: unreadable summary: $line"; exit 1 ;; esac
  total=$((total + passed))
done <<EOF
$lines
EOF
[ "$total" -ge "$FLOOR" ] || { echo "FAIL: $total passed, floor $FLOOR"; exit 1; }
```

The summary format is vitest 3.2.7's (`getStateString`: `N failed | N passed |
N skipped | N todo (total)`, colour off when not a TTY); a coloured or
different runner's line fails closed as unreadable. The banner is printed by
every reporter built on `BaseReporter` in its `onInit`, so a run's banners all
come before its summaries. Run with pnpm 10.30.1 in a scratch workspace whose
`test` scripts print a `RUN  v3.2.7` banner and a summary in that format, floor
12:

| Package's summary line | Gate |
|---|---|
| `Tests  12 passed (12)` | exit 0 |
| `Tests  10 passed \| 2 skipped (12)` | exit 1, `FAIL:` the line |
| `Tests  12 passed \| 1 todo (13)` | exit 1, `FAIL:` the line |
| `Tests  1 passed (1)` | exit 1, `FAIL: 1 passed, floor 12` |
| no `test` script | exit 1, `FAIL: no vitest summary line` |
| `Tests  1 failed \| 11 passed (12)`, script exits 1 | exit 1 |
| misspelled filter | exit 1 (`--fail-if-no-match`) |
| two runs: `10 passed \| 2 skipped (12)`, then `12 passed (12)` | exit 1, `FAIL:` the first line |
| two runs: `6 passed (6)`, then `6 passed (6)` | exit 0 |
| two runs: `5 passed (5)`, then `6 passed (6)` | exit 1, `FAIL: 11 passed, floor 12` |
| one run, two reporters: two banners, then `6 passed (6)` twice | exit 1, `FAIL: 2 RUN banners before:` the line |

All four multi-summary rows were also run against real vitest 3.2.7, with the
same exits and messages. The two-run rows ran a `test` script of
`vitest run unit && vitest run integration`. The two-reporter row ran
`vitest run unit --reporter=default --reporter=verbose` over 6 tests. The same
two reporters set in the config's `reporters` gave the same exit and message.
So did both flags over 12 tests, which would pass on a single summary.
`--reporter=verbose` alone and the default reporter alone over 12 tests
exited 0. The gate that read only the last summary exited 0 on the
skip-then-clean pair. The gate that summed without the banner check exited 0
on the two-reporter run (12 counted from 6 tests).

Red proofs to keep for that gate: the rows above, and a root script that runs
`pnpm -r` over two or more packages in its place, where `-s` swallows the
summary (trap 4) and the gate reported `FAIL: no vitest summary line`. Over a
single package `-s` lets the line through and the gate passed.
