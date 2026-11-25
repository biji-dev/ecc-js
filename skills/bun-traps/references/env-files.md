# Bun and `.env`: what loads it, what a child inherits, what cannot unset it

Measured on Bun 1.3.6. Each trap: the wrong belief, the fact, the proof, the
fix. The common thread: Bun reads `.env` from the current directory in more
places than you expect, and what one Bun process loaded reaches its children as
real environment variables.

## E1. A Bun parent hands its loaded `.env` to children, and `--env-file=/dev/null` cannot take it back

- **Belief:** `--env-file=/dev/null` on a child keeps `.env` out of it.
- **Fact:** `bun run <script>` merges `.env` into its own `process.env`.
  `Bun.spawnSync` with no `env` option passes that merged environment to the
  child as real OS variables. `--env-file=/dev/null` only stops the child
  reading a **file**; it cannot unset what it inherited. From a shell,
  `bun run x` does not leak `.env` to the command it runs, so the same script
  chain behaves differently depending on whether a Bun process is its parent.
- **Proof:** a test stage specified to run before the database exists, whose
  47 live probes must skip, reported 249 pass / 0 skip under a Bun-run pipeline
  and 202 pass / 47 skip by hand.
- **Fix:** pass an explicit `env` when a stage's whole point is what it cannot
  see, and assert the skip count rather than the exit code:

  ```ts
  Bun.spawnSync(['sh', '-c', command], { env: scrubbed, stdout: 'inherit', stderr: 'inherit' })
  ```

## E2. `env: { ...process.env, KEY: undefined }` does not unset `KEY`

- **Belief:** an `undefined` value removes the variable from the child.
- **Fact:** `Bun.spawnSync` drops the key, and a Bun child then loads `.env`
  from its own working directory, which sets it again.
- **Proof:**

  ```
  KEY: undefined -> child sees {"present":true,"value":"from-dotenv"}
  KEY: ""        -> child sees {"present":true,"value":""}
  KEY: "0"       -> child sees {"present":true,"value":"0"}
  no .env in the child's cwd, parent has KEY, override undefined -> {"present":false}
  ```

- **Fix:** pass an explicit string (`""` or `"0"`) when the child must not see
  the `.env` value; the key stays present with that value.

## E3. A bare `bun test` at the repository root loads the root `.env`

- **Belief:** tests see only the shell's environment.
- **Fact:** `bun test` reads `.env` from its working directory. Credentials or
  provider settings in a gitignored root `.env` reach every test run from the
  root, and none run from a directory without one.
- **Proof:** two variables set only in the root `.env` (none in the shell):
  both present for `bun test` at the root, both absent in a scratch directory.
  Presence only was checked, never values.
- **Fix:** run tests through a package script that pins safe values, or from
  the package directory with the values set explicitly
  (`cd <package> && PROVIDER=mock bun test`).

## E4. Bun's flags do not reach a binary started by name

- **Belief:** `bun --no-env-file vitest` runs vitest without `.env`.
- **Fact:** named by name (`bun --no-env-file vitest`, `bunx --bun vitest`), Bun
  starts the binary as a second process holding none of its flags. That process
  read the cwd's `.env` and ran a `bunfig.toml` `preload`, and `--bun` was
  inert. Named by path, Bun runs the file in its own process with the flags kept.
- **Proof:** a planted `.env` variable and a `preload` that writes a marker file
  were both seen when the binary was named by name, neither when named by path.
- **Fix:** `bun --no-env-file --config=/dev/null ./node_modules/.bin/vitest run`.
  The full vitest setup is in [vitest-on-bun.md](vitest-on-bun.md).

## E5. `BUN_OPTIONS` cannot carry `--no-env-file`

- **Belief:** setting `BUN_OPTIONS=--no-env-file ...` applies the flag to every Bun process.
- **Fact:** Bun 1.3.6 reads `--no-env-file` from `BUN_OPTIONS` as
  `"--no-env-file "`, trailing space included, when another option follows,
  and ignores it.
- **Fix:** pass the flag on the command line and check `process.execArgv` in
  every process that must hold it.
