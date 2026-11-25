# bun test: assertions, hangs, waitFor cost, output, timeouts, discovery

Measured on Bun 1.3.6 on macOS; the DOM traps with happy-dom 20.10.2 through
`@happy-dom/global-registrator` as a `--preload`, and React Testing Library's
`waitFor`. Each trap: the wrong belief, the fact, the proof, the fix.

## B1. `expect(x).resolves.toBe(y)` returns `undefined`, not a promise

- **Belief:** `await expect(p).rejects.toThrow()` awaits a thenable.
- **Fact:** the matcher returns `undefined`, so `@typescript-eslint/await-thenable`
  is technically right to flag every `await expect(...).resolves/.rejects`.
  But an un-awaited **wrong** assertion still fails its test, even against a
  promise that settles 20 ms later: the runner tracks pending assertions to the
  end of the test.
- **Proof:**
  `Object.prototype.toString.call(expect(Promise.resolve(1)).resolves.toBe(1))`
  is `"[object Undefined]"`; the lint rule fired on 23 sites in one suite.
- **Fix:** keep the awaits, so no assertion depends on the runner's
  bookkeeping. Turn `await-thenable` off for `**/*.test.ts` only, and keep
  `no-floating-promises` on in tests: that is the rule that catches a genuinely
  dropped `await`.

## B2. `await expect(p).rejects` on a promise that never settles hangs the whole file

- **Belief:** the per-test timeout bounds every test.
- **Fact:** while a test waits in `expect(p).rejects` on a promise that never
  settles, no per-test timeout fires: the file hangs instead of one test
  failing. A postgres.js query is lazy and is not a plain promise; handed to
  `expect(...).rejects` it never settles. The hang is silent: bun buffers
  output when stdout is not a TTY, so a killed run prints nothing, and the
  process spins.
- **Proof:** with a 500 ms per-test timeout the timeout never fired and
  `timeout 20` killed the file (exit 124). A postgres.js 3.4.9 insert expected
  to violate a constraint hung the same way, with both database connections
  `idle` in `ClientRead`.
- **Fix:** never hand `expect().rejects` a promise that may not settle. Settle
  it yourself and assert on the settled value; a plain `await` lets the
  per-test timeout fire:

  ```ts
  const outcome = (p: Promise<unknown>) => p.then(() => 'resolved', (err: unknown) => err)
  expect(await outcome(job())).toEqual(new Error('pass failed'))   // not: await expect(job()).rejects...
  ```

  For a database refusal, return the message so the assertion names the constraint:

  ```ts
  const refusalFor = async (period: string): Promise<string> => {
    try {
      await sql`insert into booking (period) values (${period}::tstzrange)`
    } catch (error) {
      return (error as Error).message
    }
    throw new Error(`the database accepted ${period}`)
  }
  expect(await refusalFor('[x,x)')).toContain('booking_period_bounded')
  ```

  When a live suite hangs, read `pg_stat_activity` first: every backend `idle`
  in `ClientRead` means the database is done and the hang is in JavaScript.
  Bisect with `-t "<name>"`; do not trust a piped run's silence.

## B3. A failing matcher on a DOM element inside `waitFor` costs seconds

- **Belief:** `waitFor(() => expect(screen.queryByTestId('x')).toBeNull())` is a cheap poll.
- **Fact:** every retry that fails makes bun format the **received element**
  into the error message, which Testing Library then throws away. The
  formatting is synchronous and scales with the element's subtree. Every
  matcher that fails on an element pays it.
- **Proof:** per failing poll, by subtree size:

  ```
  rows=0   toBeNull: 32.1 ms   boolean: 0.3 ms
  rows=10  toBeNull: 389.7 ms  boolean: 0.0 ms
  rows=50  toBeNull: 2515.2 ms boolean: 0.0 ms
  rows=200 toBeNull: 8396.4 ms boolean: 0.1 ms
  50 rows: toBeNull 1819.9 ms, toBeUndefined 1717.7 ms, toBe(null) 1893.1 ms
  ```

  One such wait took a test to 6.3 s under load, past bun's 5 s default.
- **Fix:** assert a boolean, so a failing poll formats `false`, not a DOM tree:

  ```ts
  await waitFor(() => expect(screen.queryByTestId('banner') === null).toBe(true))
  ```

  It is equally strict: with the behaviour broken it still fails
  (`Expected: true` / `Received: false`), and the test above dropped to
  34-83 ms. Raising the test timeout only hides the cost. A failing `getBy...`
  inside `waitFor` throws from Testing Library instead; that path was not measured.

## B4. `FORCE_COLOR=1` puts ANSI codes into the summary lines

- **Belief:** a regex over `bun test` output reads the same lines everywhere.
- **Fact:** with colour forced, the summary, skip and per-test lines carry
  escape codes, and per-test lines show coloured marks instead of `(pass)` and
  `(skip)`.
- **Proof:**

  ```
  FORCE_COLOR=1: /^ *1 pass$/m matches=false  line="\u001b[0m\u001b[32m 1 pass\u001b[0m"
  FORCE_COLOR=0: /^ *1 pass$/m matches=true   line=" 1 pass"
  ```

- **Fix:** set `FORCE_COLOR: "0"` in the env of any `bun test` whose output a
  test or gate parses. An unanchored `[1-9][0-9]* pass` still matches either way.

## B5. With `CLAUDECODE` set, `bun test` prints only the summary

- **Belief:** `(pass) <title>` lines are always there to grep.
- **Fact:** in agent mode (the `CLAUDECODE` variable is set, as in a Claude
  Code session's shell) bun omits the per-test lines. A runner that does not
  pass the variable on (turbo did not) gets the full output.
- **Proof:** `CLAUDECODE` set: 0 per-test `(pass)` lines; unset: 1. In one run
  from an agent shell, a turbo-run test log had 483 `(pass)` lines and a direct
  `bun test` log had 0.
- **Fix:** grep the summary lines (`N pass`, `N fail`, after leading spaces),
  not `(pass) <title>`.
  For per-test timings run `env -u CLAUDECODE bun test`.

## B6. A test timeout kills a child blocked in `Bun.spawnSync`

- **Belief:** a test blocked in a synchronous spawn hangs past its timeout.
- **Fact:** the per-test timeout still fires; bun kills the child and fails the test.
- **Proof:** a 2 s test timeout around a spawned 20 s `bun test`:

  ```
  killed 1 dangling process
  spawned bun test returned after 2002 ms
  (fail) a 2 s test timeout around a spawned 20 s bun test [2002.31ms]
    ^ this test timed out after 2000ms.
  ```

- **Fix:** a per-test timeout is a real bound on a spawned `bun test`. Passing
  `timeout` to `spawnSync` and asserting `exitedDueToTimeout` gives a clearer
  failure; that form was not probed.

## B7. `bun test` runs a `*.test.ts` inside a gitignored directory

- **Belief:** gitignored scratch files are outside the suite.
- **Fact:** test discovery does not read `.gitignore`. Nor does eslint (flat
  config), so a scratch `.ts` under a gitignored path is linted unless the
  config ignores the path. And turbo's cache key is built from git-tracked
  inputs, so a gitignored file that breaks typecheck does not invalidate a
  cached green; the failure surfaces only when a tracked file changes.
- **Proof:** a `probe.test.ts` dropped into a gitignored fixtures folder ran
  (`1 pass`, `Ran 1 test across 1 file`) while invisible to `git ls-files`; the
  same day a gitignored scratch `.ts` failed the lint stage.
- **Fix:** give scratch helpers under gitignored paths non-test names
  (`shot.ts`, never `shot.test.ts`) and write them lint-clean, or ignore the
  path in the eslint config. Do not trust a cached turbo green after editing an
  untracked file.
