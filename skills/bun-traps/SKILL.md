---
name: bun-traps
description: "Use when a project runs on Bun or tests with bun test, and: setup-bun or engines.bun installs a newer Bun than meant, process.version disagrees with node --version, bun audit exits 1 or has no GHSA field, bun install --frozen-lockfile passes with stale workspace versions in bun.lock, bunx runs a newer tool than the workspace pin, a .env value reaches a child or test that should not see it, a bun test file hangs on expect(p).rejects or is slow inside waitFor, FORCE_COLOR or CLAUDECODE changes bun test output, a test in a gitignored folder runs, vitest is run under Bun (bunx --bun vitest, import { z } from 'zod' undefined), or a Bun-run node:http server's close() never calls back, an Upgrade hangs, a pool 'error' is silent, or a TLS ca does not pin. Measured on Bun 1.3.6 against Node 22 to 26.5."
when_to_use: "Writing or reviewing CI that pins Bun or Node, a runtime-version or dependency-audit check, a workspace version bump, bunx installs, child-process env handling, bun test assertions, waits and output parsing, vitest configured to run under Bun, or a graceful shutdown, Upgrade refusal, TLS option or timer test in a service that runs on Bun."
metadata:
  origin: ecc-js
  version: 1
  packages:
    - bun
    - "@types/bun"
    - bun-types
    - vitest
    - "@happy-dom/global-registrator"
  tested:
    bun: ["1.3.6"]
    vitest: ["3.2.7"]
    "@happy-dom/global-registrator": ["20.10.2"]
---

# bun-traps

Bun as toolchain, package manager, test runner and runtime: where a command
succeeds while doing something other than what its documentation says, and
where Bun and Node diverge under the same Node API. Measured on Bun 1.3.6 on
macOS, against Node 22 to 26.5 where the two are compared, with
`oven-sh/setup-bun` v2.2.0, vitest 3.2.7 and happy-dom 20.10.2. Re-measure on a
Bun upgrade: a release can fix any of these, and an unversioned trap becomes a
false claim.

## When to Use

- Writing CI that pins Bun or Node, or a check that reads a runtime version.
- Parsing `bun audit`, or building an allowlist on it.
- Bumping a workspace package's version in a Bun monorepo.
- Installing a tool's binaries or browsers with `bunx`.
- Spawning a child with `Bun.spawnSync`, or any stage whose point is what it cannot see in the environment.
- A `bun test` file hangs, is slow inside `waitFor`, or its output is parsed by a test or gate.
- Running vitest under Bun, or a service that ships on Bun while its tests run on Node.
- A graceful shutdown, Upgrade refusal, TLS client or timer test in a Bun-run service.

## How It Works

Each trap gives the wrong belief, the fact, the one-line proof and the fix, in
the reference for its sub-topic. The tables index every trap by its fact; open
only the file you need.

### Toolchain, CI pins and bunx: [references/toolchain.md](references/toolchain.md)

| # | Fact |
|---|------|
| T1 | `setup-bun` with `bun-version-file: package.json` resolves a range in `engines.bun` to the newest matching release; only an exact `packageManager: "bun@x.y.z"`, read first, pins. |
| T2 | `process.version` under Bun is Bun's emulated Node (v24.3.0 while the host ran v26.5.0); ask `node --version`. |
| T3 | `bun audit --json` has no `ghsa` field (it is inside `url`), exits 1 on any advisory, and prints JSON to stdout with notices on stderr. |
| T4 | `bun install` and `--frozen-lockfile` exit 0 while `bun.lock` keeps a workspace package's old `version`; `--force` does not fix it. |
| T5 | `bunx playwright install` resolves the newest Playwright, not the pin, and installs the wrong browser build. |

### `.env` and child environments: [references/env-files.md](references/env-files.md)

| # | Fact |
|---|------|
| E1 | A Bun parent passes its loaded `.env` to `Bun.spawnSync` children as real variables; `--env-file=/dev/null` cannot unset them. |
| E2 | `env: { KEY: undefined }` drops the key, and a Bun child then loads it from `.env` in its cwd; pass `""` or `"0"`. |
| E3 | A bare `bun test` at the repository root loads the root `.env`. |
| E4 | `bun --no-env-file vitest` (named by name) starts a second process without the flags; name the binary by path. |
| E5 | `BUN_OPTIONS` reads `--no-env-file` with a trailing space when another option follows, and ignores it. |

### bun test: [references/bun-test.md](references/bun-test.md)

| # | Fact |
|---|------|
| B1 | `expect(x).resolves.toBe(y)` returns `undefined`; keep the awaits and scope `await-thenable` off in tests. |
| B2 | `await expect(p).rejects` on a promise that never settles (a postgres.js query among them) hangs the whole file; no per-test timeout fires. |
| B3 | A failing matcher on a DOM element inside `waitFor` formats the element every poll: seconds per wait; assert a boolean. |
| B4 | `FORCE_COLOR=1` puts ANSI codes into summary lines and breaks anchored regexes. |
| B5 | With `CLAUDECODE` set, `bun test` prints no per-test `(pass)` lines. |
| B6 | A per-test timeout does kill a child blocked in `Bun.spawnSync`. |
| B7 | Test discovery runs a `*.test.ts` inside a gitignored folder; eslint lints it; turbo's cache ignores it. |

### Bun versus Node under node:http, tls, events and timers: [references/runtime-divergences.md](references/runtime-divergences.md)

| # | Fact |
|---|------|
| D1 | On Bun `server.close(cb)` can never call back, and `Connection: close` leaves the socket open; bound a stop with your own timers and `closeAllConnections()`. |
| D2 | The `'upgrade'` socket: Node crashes on a reset client's `EPIPE`, Bun swallows it and drops your `400`; with no listener Bun never answers. |
| D3 | A throw inside a socket's `'data'` handler (a pg pool's unlistened `'error'`) is uncaught on Node and handed to the socket's `'error'` listener on Bun; a Bun-run probe reports "silent". Elsewhere an unlistened `'error'` exits 1 on both. |
| D4 | `timer.hasRef()` is `false` on Bun after the timer fired. |
| D5 | A TLS `ca` is added to Bun's roots and the env-named stores, so it does not pin. |
| D6 | `tls.connect` with no `servername` checks no name on Bun and `localhost` on Node. |

### vitest under Bun: [references/vitest-on-bun.md](references/vitest-on-bun.md)

| # | Fact |
|---|------|
| V1 | `bunx vitest` runs on Node (the bin's shebang); `bunx --bun vitest` drops Bun's flags. |
| V2 | Forked workers get none of vitest's flags: set `poolOptions.forks.execArgv`; only `forks` runs on Bun. |
| V3 | `deps.interopDefault` under Bun turns `import { z } from 'zod'` into `undefined`. |
| V4 | A runtime check in the main process alone passes a worker on the wrong runtime. |
| V5 | A SIGKILLed worker skips `globalSetup` teardown on both runtimes; a prepended `'exit'` listener still runs. |

## Examples

Pin Bun exactly while keeping the range (T1):

```jsonc
{ "engines": { "bun": ">=1.3.0" }, "packageManager": "bun@1.3.6" }
```

Keep a `.env` value out of a child (E1, E2):

```ts
const env = { ...process.env, DATABASE_URL: '' }   // a string, never undefined
Bun.spawnSync(['bun', 'test'], { cwd, env, stdout: 'pipe', stderr: 'pipe' })
```

Assert a rejection without risking a hung file (B2):

```ts
const outcome = (p: Promise<unknown>) => p.then(() => 'resolved', (err: unknown) => err)
expect(await outcome(job())).toEqual(new Error('pass failed'))
```

Parse `bun test` output safely in a gate (B4, B5):

```ts
const run = Bun.spawnSync(['bun', 'test'], { env: { ...process.env, FORCE_COLOR: '0' }, stdout: 'pipe', stderr: 'pipe' })
const out = run.stdout.toString() + run.stderr.toString()   // read both streams
const passed = Number(/^ *(\d+) pass$/m.exec(out)?.[1] ?? 0)
```

Run vitest on Bun with Bun's flags kept (V1):

```bash
bun --no-env-file --config=/dev/null ./node_modules/.bin/vitest run
```
