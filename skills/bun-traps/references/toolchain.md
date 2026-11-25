# Bun toolchain: CI pins, runtime version, bun audit, the lockfile, bunx

Measured on Bun 1.3.6, `oven-sh/setup-bun` v2.2.0 and host Node v26.5.0. Each
trap: the wrong belief, the fact, the proof, the fix. What they share: the
command **succeeds** while measuring something other than what you meant, so
there is no error to search for.

## T1. `bun-version-file: package.json` installs the newest match, not a pin

- **Belief:** pointing setup-bun at `package.json` pins the Bun that CI runs.
- **Fact:** setup-bun reads the part of `packageManager` after `bun@` first,
  then `engines.bun`, and resolves the value against the release tags with
  `satisfies`, taking the newest match. `engines.bun: ">=1.3.0"` is a moving
  dependency with no file changing: CI installs whichever release is newest
  that morning. The input's own description says only "The version of Bun to
  install from file."
- **Proof:** setup-bun v2.2.0 `src/download-url.ts`:

  ```ts
  const matchedTag = version === "latest" || !version
    ? tags.at(-1)
    : tags.filter((t) => satisfies(t, version)).at(-1);   // newest match
  ```

- **Fix:** declare an exact `packageManager`, which setup-bun reads first, and
  keep the range in `engines`:

  ```jsonc
  { "engines": { "bun": ">=1.3.0" }, "packageManager": "bun@1.3.6" }
  ```

  Then assert in a test that the pin is exact and inside the range, or it
  silently rots back into a range.

## T2. `process.version` under Bun is Bun's Node-compat version, not the host's Node

- **Belief:** a Node-version check that reads `process.version` checks Node.
- **Fact:** under Bun it reports the Node version Bun emulates. A check run
  under Bun passes on a host that violates `engines.node`, and says nothing
  about the Node that will run `node dist/server.js` in the container.
- **Proof:**

  ```
  $ node --version
  v26.5.0
  $ bun -e 'console.log(process.version)'
  v24.3.0
  ```

- **Fix:** ask the runtime itself:

  ```ts
  const probe = Bun.spawnSync(['node', '--version'], { stdout: 'pipe' })
  const nodeOnPath = probe.success ? probe.stdout.toString().trim() : null
  ```

  Also check `.nvmrc` against `engines.node` separately: `actions/setup-node`
  installs from `.nvmrc`, so comparing only the runtime against `engines` lets
  the pin drift to a version CI never runs while everything reports green.

## T3. `bun audit`: the exit code is not the verdict, and the GHSA id is only in a URL

- **Belief:** `bun audit --json` gives a `ghsa` field, and exit 1 means "something to fix".
- **Fact:** none of this is in `bun audit --help`:
  - The JSON is `{ [packageName]: Advisory[] }`; an advisory has a numeric
    `id`, `url`, `title`, `severity` and `vulnerable_versions`. **There is no
    `ghsa` field**: the GHSA id appears only inside `url`.
  - Exit 1 whenever **any** advisory exists, accepted or not.
  - JSON on stdout; the banner and the `.env` notice on stderr. A clean tree is
    exit 0 with empty stdout.
- **Proof:**

  ```jsonc
  { "esbuild": [ { "id": 1102341,
    "url": "https://github.com/advisories/GHSA-67mh-4wv8-2f99",
    "title": "...", "severity": "moderate", "vulnerable_versions": "<=0.24.2" } ] }
  ```

- **Fix:** parse the GHSA id out of `url`; if you allowlist anything, your
  wrapper owns the exit code; and refuse output you do not recognise, because a
  parser that returns `[]` on an unfamiliar shape looks exactly like a clean tree:

  ```ts
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('bun audit --json shape changed; update this parser rather than trusting it.')
  }
  ```

## T4. `bun install --frozen-lockfile` passes while `bun.lock` holds stale workspace versions

- **Belief:** `--frozen-lockfile` fails when `bun.lock` disagrees with the manifests.
- **Fact:** it compares the **dependency graph**. A workspace package's own
  `version` is not part of that graph: dependents pin `workspace:*`, which
  resolves the same before and after a bump. After bumping a workspace
  package's version, `bun install` and `bun install --frozen-lockfile` both
  report no changes and exit 0, and `bun.lock` keeps the old version.
  `--force` does not refresh it either; no install flag does.
- **Proof:** measured three times on Bun 1.3.6:

  ```
  $ bun install --frozen-lockfile      # after bumping packages/ui 0.1.1 -> 0.2.0
  Checked 265 installs across 358 packages (no changes)
  $ echo $?
  0
  $ bun install --force                # another bump, another run
  476 packages installed [817.00ms]
  $ grep -A2 '"packages/db"' bun.lock
      "name": "@acme/db",
      "version": "0.9.1",     // package.json says 0.10.0
  ```

- **Fix:** after a version bump, edit the `version` in `bun.lock`'s
  `packages/<name>` entry by hand and assert it reads back
  (`grep -A2 '"packages/ui": {' bun.lock`). Do not read `--frozen-lockfile`'s
  exit code as evidence the lockfile is current.

## T5. `bunx <tool>` runs the newest published release, not the workspace's pin

- **Belief:** `bunx playwright install` from the repository root uses the
  Playwright the workspace depends on.
- **Fact:** bunx resolved the newest published Playwright, which installed a
  different browser build from the one the pinned version wants. Under Bun's
  isolated install layout the root `node_modules/.bin` does not have a
  package's binaries; the per-package `node_modules/.bin` does.
- **Proof:** with `playwright@1.63.0` pinned (it wants Chromium headless shell
  build 1243), `bunx playwright install chromium-headless-shell` downloaded
  build 1208, and the tests kept failing with
  `Executable doesn't exist at .../chromium_headless_shell-1243/...`.
- **Fix:** run the workspace's own binary from the package that declares it:

  ```bash
  cd packages/web && ./node_modules/.bin/playwright install chromium-headless-shell
  ```

  Before blaming code, list Playwright's browser cache (the `ms-playwright`
  folder in the OS cache directory): a wiped cache gives the same
  "Executable doesn't exist" error, which no rebuild fixes.
