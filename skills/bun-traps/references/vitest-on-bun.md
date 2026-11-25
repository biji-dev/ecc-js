# vitest on Bun: getting the suite to really run on the runtime you ship

Measured on vitest 3.2.7 with Bun 1.3.6 and Node 22 to 26.5. A service that
ships on Bun may never have run its tests there. Each trap: the wrong belief,
the fact, the proof, the fix.

## V1. `bunx vitest run` runs on Node

- **Belief:** launching vitest through Bun runs the tests on Bun.
- **Fact:** vitest's binary has a `node` shebang, so `bunx vitest` starts Node.
  Named by name with flags (`bun --no-env-file vitest`, `bunx --bun vitest`),
  Bun starts the binary as a second process holding none of its flags: it read
  the cwd's `.env`, ran a `bunfig.toml` `preload`, and `--bun` was inert.
- **Proof:** a planted `.env` variable and a marker-writing `preload` were seen
  whenever the binary was named by name.
- **Fix:** name the binary by its path, so Bun runs it in its own process with
  the flags kept:

  ```bash
  bun --no-env-file --config=/dev/null ./node_modules/.bin/vitest run
  ```

## V2. vitest passes a forked worker none of its own flags

- **Belief:** flags on the vitest process reach the workers that run the tests.
- **Fact:** a forked worker gets none of them. Only the `forks` pool runs on
  Bun 1.3.6.
- **Proof:** measured with vitest 3.2.7 on Bun 1.3.6; the test under "Prove it"
  checks a worker separately from the main process for this reason.
- **Fix:** set `poolOptions.forks.execArgv` to the same flags (config below).

## V3. `deps.interopDefault` breaks named imports under Bun

- **Belief:** vitest's default interop is harmless on either runtime.
- **Fact:** with `interopDefault` on, vitest replaces every module namespace
  that answers `__esModule` with its default export, and under Bun every
  namespace answers it.
- **Proof:** `import { z } from 'zod'` was `undefined` in eight of nine test files.
- **Fix:** `deps: { interopDefault: !onBun }`.

## V4. A runtime check made only in the main process passes a worker on the wrong runtime

- **Belief:** asserting the runtime once in the vitest config is enough.
- **Fact:** a worker handed no flags passes a check made only in the main process.
- **Fix:** refuse the wrong runtime in every process: as the config loads, and
  again in a `setupFiles` entry. Read which arm was asked for from
  `npm_lifecycle_event` (which `bun run` sets and every worker inherits) and the
  flags from `process.execArgv`. `BUN_OPTIONS` is no way round it
  ([env-files.md](env-files.md), E5).

## V5. A SIGKILLed worker skips teardown on both runtimes

- **Belief:** `globalSetup` teardown and `process.on('exit')` always run.
- **Fact:** when a worker is `SIGKILL`ed, vitest's main process exits on the
  closed channel. On Node and Bun alike it usually skips the `globalSetup`
  teardown and an `'exit'` listener added with `on`. One added with
  `process.prependListener('exit', ...)` in the global setup still runs.
- **Proof:** measured on both runtimes with vitest 3.2.7.
- **Fix:** end a test's child processes from a prepended `'exit'` listener.
  Signal a recorded pid only while `ps` still shows the command you recorded,
  because a pid is reused.

## Config sketch

```js
// vitest.config.js
import { defineConfig } from 'vitest/config'
const onBun = process.versions.bun !== undefined
const FLAGS = ['--no-env-file', '--config=/dev/null']
export default defineConfig({
  test: {
    deps: { interopDefault: !onBun },
    ...(onBun ? { pool: 'forks', poolOptions: { forks: { execArgv: FLAGS } } } : {}),
    setupFiles: ['./vitest.arm.js'], // the runtime check, again in each worker
  },
})
```

Prove it: plant a `.env` that sets a variable and a bunfig `preload` that writes
a marker file; assert that neither vitest's main process nor a worker sees
either; then name the binary by name and watch the test fail. Run the suite on
both runtimes in CI, and bound every wait (the `bun test` and runtime traps
show what an unbounded wait does).
