#!/usr/bin/env node
// harness-bootstrap claude-run (generated YYYY-MM-DD). The one entry point for every Claude call from a
// host that is not Claude Code. [M] mechanism (ships as-is): everything below except LEDGER_DIR [B],
// which comes from .agents/harness.json through ./lib/bindings.mjs, the template default standing when
// unbound; the models and the dollar cap [B] live in scripts/lib/claude-run-core.mjs.
/**
 * The mirror of codex-run for Codex and ZCode hosts: `claude -p`, read-only (Read, Grep, Glob),
 * no settings, hooks or MCP servers, capped in dollars, with an HONEST exit code and one result line.
 *
 *   node scripts/claude-run.mjs <kind> [--prompt <file>] [--base <ref>] [--out <verdict.md>] [options]
 *
 * kinds: review (the diff against --base; --prompt adds a focus), adversarial, plan-blind,
 * investigate, lane-a (each from its --prompt brief). Writing is never a kind: the second family
 * reviews from here, and the host builds. adversarial takes an optional --base, a commit or a tree
 * its brief's diff starts from: recorded in the ledger, never passed to claude.
 *
 * options:
 *   --kind <kind>          the kind, as a flag
 *   --cwd <dir>            repo/worktree the run reads (default: cwd); the file tools stay inside it
 *   --out <file>           the verdict (default <cwd>/.review-work/claude-<kind>/verdict.md)
 *   --critical             the diff touches critical code (adversarial -> xhigh)
 *   --model <m> --effort <high|xhigh>  explicit override (max is the owner's word, not a flag)
 *   --budget-usd <n>       the dollar cap of this run (default BUDGET_USD)
 *   --timeout-min <n>      kill the run after n minutes (default 45; under 20 is raised to 20)
 *   --dry-run              print the route and the claude argv, run and write nothing
 *
 *   node scripts/claude-run.mjs --status [--out <file>] [--cwd <dir>] [--sample-ms <n>]
 *
 * --status says of each run in flight whether it is `running` (CPU time grew over --sample-ms,
 * default 5000), `quiet` (alive, no growth: reported, never acted on), `dead` (no pid alive: remove
 * the sidecar it names) or `done <outcome>` (its ledger row is in); with --out, only that run, from
 * the ledger once it finished. It runs on any host, exits 0, never kills and never deletes. A run in
 * flight is <ledger dir>/running/<startMs>-<pid>.json (scripts/lib/run-status.mjs); its ledger row
 * carries that stem as `run`, and every row carries the verdict's path as `out`.
 *
 * review writes `git diff --merge-base <base>` (the working tree against the merge base) beside
 * the verdict and has the reviewer Read it: commit or stage new files first, an untracked file is
 * not in the diff.
 *
 * exit: 0 ok (a non-empty verdict) | 1 failed | 2 usage, or the host is Claude Code (its second
 * family is Codex: codex-run.mjs) | 3 unavailable (no binary, not logged in, no network -- a
 * Codex sandbox has none -- a usage limit: take the fallback, ledger `unavailable`) | 4 reserved
 * by the owner's switch.
 *
 * env: CLAUDE_RUN=on|essential|off -- `essential` runs only review and adversarial; `off`
 * reserves every kind. CLAUDE_BIN overrides the claude binary (default `claude` on PATH).
 *
 * The model runs in a process group of its own (POSIX) with HARNESS_ROLE=executor in its env. A timeout
 * sends SIGTERM, then SIGKILL, to the whole group, so no shell or test runner it started outlives the
 * run; this wrapper's own SIGINT or SIGTERM passes SIGTERM to the group first.
 *
 * Every run but a dry run or a usage error appends a row to <main checkout>/<LEDGER_DIR>/ledger.jsonl.
 * A review or adversarial row also records `tree` (the git tree id of the tracked files at
 * dispatch), `branch` (the checked-out branch, null when detached) and `baseTree` (the tree its diff
 * starts from: review's merge base with --base, else the adversarial --base, else null), taken
 * before the model starts. Once the model exits the row adds `treeAfter`, the same snapshot again,
 * with `treeMoved: true` when it differs beyond RECORDS (a unit's state file and step ledger, which
 * the harness writes while a review runs). The landing check (review-gate.mjs --landing) follows each
 * critical file from the mainline through the reviewed `baseTree -> tree` changes. Each tree is null
 * when git fails.
 */
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import {
  EXIT,
  budgetDecision,
  claudeArgv,
  classify,
  framePrompt,
  hostCheck,
  movedBeyondRecords,
  networkCheck,
  parseArgs,
  resolveRoute,
  reviewPrompt,
} from './lib/claude-run-core.mjs';
import { b } from './lib/bindings.mjs';
import { baseTreeOf, currentBranch, rangeText, snapshotTree } from './lib/snapshot-tree.mjs';

// [B] Where the ledger lives, relative to the main checkout (gitignore it).
const LEDGER_DIR = b('claude-run', 'LEDGER_DIR', '.claude-runs');

const CLAUDE = process.env.CLAUDE_BIN || 'claude';

const USAGE =
  'usage: node scripts/claude-run.mjs <kind> [--prompt <file>] [--base <ref>] [--out <file>] [options] | --status [--out <file>] (see the file header)';

// Loaded on first use: --help, a dry run, a usage error and a reserved run need only the core.
const runStatus = () => import('./lib/run-status.mjs');

function usage(msg) {
  process.stderr.write(`claude-run: ${msg}\n${USAGE}\n`);
  return EXIT.usage;
}

/** Main checkout root, so worktrees share one ledger. */
function ledgerPath(cwd) {
  try {
    const common = execFileSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    return path.join(path.dirname(common), LEDGER_DIR, 'ledger.jsonl');
  } catch {
    return path.join(cwd, LEDGER_DIR, 'ledger.jsonl');
  }
}

function appendLedger(file, row) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify(row)}\n`);
}

/** POSIX: the model leads a process group of its own, so a signal reaches whatever it started. */
const GROUP = process.platform !== 'win32';

/** SIGTERM alone can be ignored; escalation and settlement must not depend on `close`. */
export function runClaude(argv, { cwd, stdin, timeoutMin, spawnProcess = spawn, onSpawn }) {
  return new Promise((resolve) => {
    const child = spawnProcess(CLAUDE, argv, {
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, HARNESS_ROLE: 'executor' },
      detached: GROUP,
    });
    if (onSpawn && child.pid) onSpawn(child.pid);
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;
    let killTimer;
    let settleTimer;
    // The whole group, so a shell or test runner the model started stops with it; the child alone
    // when the group kill throws (no pid, already gone) and on Windows.
    const killTree = (sig) => {
      try {
        if (!GROUP || !child.pid) throw new Error('no process group');
        process.kill(-child.pid, sig);
      } catch {
        child.kill(sig);
      }
    };
    // A detached child no longer gets the terminal's signal: pass this wrapper's own stop on, then
    // let the close or the timeout settle the run as usual.
    const forward = () => killTree('SIGTERM');
    const finish = (code, spawnError) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(killTimer);
      clearTimeout(settleTimer);
      process.off('SIGINT', forward);
      process.off('SIGTERM', forward);
      resolve({ code, stdout, stderr, timedOut, spawnError });
    };
    const timer = setTimeout(() => {
      timedOut = true;
      killTimer = setTimeout(() => {
        settleTimer = setTimeout(() => finish(1), 1_000);
        killTree('SIGKILL');
      }, 20_000);
      killTree('SIGTERM');
    }, timeoutMin * 60_000);
    process.on('SIGINT', forward);
    process.on('SIGTERM', forward);
    child.stdout.on('data', (d) => (stdout += d));
    child.stderr.on('data', (d) => (stderr += d));
    child.on('error', (e) => finish(127, e.code));
    child.on('close', (code) => finish(code ?? 1));
    child.stdin.on('error', () => {});
    child.stdin.end(stdin);
  });
}

function formatDuration(ms) {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`;
}

/** The review's diff, or a usage error: a ref git cannot read, or nothing to review. */
function writeDiff(a, file) {
  let diff;
  try {
    diff = execFileSync('git', ['diff', '--merge-base', a.base], { cwd: a.cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 256 * 1024 * 1024 });
  } catch (e) {
    return `git diff --merge-base ${a.base} failed: ${String(e.stderr ?? e.message).trim().split('\n')[0]}`;
  }
  if (!diff.trim()) return `nothing to review: the working tree matches its merge base with ${a.base}`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, diff);
  return null;
}

/** Where the run writes, its route, its argv and its brief; throws when the --prompt file is unreadable. */
function planRun(a) {
  const outFile = a.out ? path.resolve(a.out) : path.join(a.cwd, '.review-work', `claude-${a.kind}`, 'verdict.md');
  const scratch = path.dirname(outFile);
  const diffFile = path.join(scratch, 'diff.patch');
  const rel = path.relative(a.cwd, scratch);
  // --restricted keeps the file tools inside the working directories: a scratch outside is added
  const inside = !rel.startsWith('..') && !path.isAbsolute(rel);
  const route = resolveRoute(a);
  const argv = claudeArgv(route, a, { addDirs: inside ? [] : [scratch] });
  let given;
  try {
    given = a.prompt ? fs.readFileSync(a.prompt, 'utf8') : '';
  } catch (e) {
    throw new Error(`--prompt ${a.prompt}: ${e.code ?? e.message}`);
  }
  const brief =
    a.kind === 'review'
      ? reviewPrompt({ diffRel: inside ? path.relative(a.cwd, diffFile) : diffFile, base: a.base, focus: given })
      : framePrompt(a.kind, given);
  return { outFile, scratch, diffFile, route, argv, brief };
}

/** The verdict (or the run's output, for a failure), the ledger row and the one result line. */
function record({ a, run, res, result, ms, ledger, base }) {
  if (result.outcome === 'ok') fs.writeFileSync(run.outFile, `${result.text}\n`);
  else fs.writeFileSync(`${run.outFile}.stderr.log`, `${res.stderr}${res.stdout}`);
  const ok = result.outcome === 'ok';
  appendLedger(ledger, {
    ...base,
    outcome: result.outcome,
    reason: result.reason,
    claudeExit: res.code,
    costUsd: result.costUsd ?? null,
    turns: result.turns ?? null,
    ms,
    verdict: ok ? run.outFile : null,
  });
  const cost = Number.isFinite(result.costUsd) ? `$${result.costUsd.toFixed(2)}` : '?';
  console.log(
    `claude-run: ${result.outcome} kind=${a.kind} model=${run.route.model} effort=${run.route.effort} cost=${cost} turns=${result.turns ?? '?'} ${formatDuration(ms)}${ok ? ` verdict=${run.outFile}` : ''}${result.reason ? ` — ${result.reason}` : ''}`,
  );
  return result.exit;
}

/** `--status`: each run in flight beside this checkout's ledger, or the ledger's word on --out. */
async function showStatus(a) {
  const { status } = await runStatus();
  const cwd = path.resolve(a.cwd ?? process.cwd());
  const { lines } = await status({ wrapper: 'claude-run', ledgerFile: ledgerPath(cwd), out: a.out ? path.resolve(a.out) : null, sampleMs: a.sampleMs });
  for (const line of lines) console.log(line);
  return EXIT.ok;
}

async function main() {
  if (process.argv.slice(2).some((arg) => arg === '--help' || arg === '-h')) {
    process.stdout.write(`${USAGE}\n`);
    process.exit(0);
  }
  let a;
  let run;
  try {
    a = parseArgs(process.argv.slice(2), process.env);
  } catch (e) {
    return usage(e.message);
  }
  if (a.status) return showStatus(a);
  if (a.timeoutRaisedFrom !== undefined)
    process.stderr.write(`claude-run: --timeout-min ${a.timeoutRaisedFrom} raised to ${a.timeoutMin}: a run keeps its time; launch it with the host's own background option (Claude Code: the Bash tool's run_in_background) instead of shortening it\n`);
  try {
    const host = hostCheck(process.env);
    if (!host.ok) throw new Error(host.why);
    a.cwd = path.resolve(a.cwd ?? process.cwd());
    run = planRun(a);
  } catch (e) {
    return usage(e.message);
  }
  const network = networkCheck(process.env);
  const budget = budgetDecision(a.kind, a.mode);

  if (a.dryRun) {
    const diff = a.kind === 'review' ? { diff: `git diff --merge-base ${a.base} > ${run.diffFile}` } : {};
    const shown = { kind: a.kind, route: run.route, budget, network, ...diff, argv: [CLAUDE, ...run.argv], promptBytes: Buffer.byteLength(run.brief) };
    console.log(JSON.stringify(shown, null, 2));
    return EXIT.ok;
  }

  const ledger = ledgerPath(a.cwd);
  // Every row carries the verdict's path, so `--status --out` finds a run that stopped before the model.
  const reviewed = a.kind === 'review' || a.kind === 'adversarial';
  // review diffs from its merge base with --base (`git diff --merge-base`); adversarial from its optional --base.
  const baseTree = () => (a.kind === 'review' ? baseTreeOf(a.cwd, a.base, { mergeBase: true }) : a.base ? baseTreeOf(a.cwd, a.base) : null);
  const snapshot = reviewed ? { tree: snapshotTree(a.cwd), branch: currentBranch(a.cwd), baseTree: baseTree() } : {};
  const base = { at: new Date().toISOString(), kind: a.kind, model: run.route.model, effort: run.route.effort, budgetUsd: a.budgetUsd, cwd: a.cwd, out: run.outFile, ...snapshot };
  const stop = !budget.run ? ['reserved', budget.reason] : !network.ok ? ['unavailable', network.why] : null;
  if (stop) {
    appendLedger(ledger, { ...base, outcome: stop[0], reason: stop[1] });
    console.log(`claude-run: ${stop[0]} kind=${a.kind} — ${stop[1]}`);
    return EXIT[stop[0]];
  }
  if (a.kind === 'review') {
    const problem = writeDiff(a, run.diffFile);
    if (problem) return usage(problem);
  }

  fs.mkdirSync(run.scratch, { recursive: true });
  fs.rmSync(run.outFile, { force: true });
  const startedAt = Date.now();
  // The run's sidecar says it is in flight (--status); the finally removes it once the ledger row, with its run, is in.
  const { openSidecar } = await runStatus();
  const sidecar = openSidecar(ledger, { at: base.at, kind: a.kind, cwd: a.cwd, out: run.outFile, log: null, wrapperPid: process.pid, wrapperStart: new Date(performance.timeOrigin).toISOString(), childPid: null, childStart: null });
  try {
    const onSpawn = (pid) => sidecar.update({ childPid: pid, childStart: new Date().toISOString() });
    // An adversarial pass with a base reads all of its range: the landing check certifies the whole of it.
    const ranged = a.kind === 'adversarial' && snapshot.baseTree && snapshot.tree;
    const stdin = run.brief + (ranged ? rangeText(a.cwd, snapshot.baseTree, snapshot.tree) : '');
    const res = await runClaude(run.argv, { cwd: a.cwd, stdin, timeoutMin: a.timeoutMin, onSpawn });
    // The reviewer read the live working tree: an edit during the run detaches the row from `tree`,
    // unless it touched only RECORDS.
    const moved = reviewed ? treeAfterRun(a.cwd, snapshot.tree) : {};
    const result = classify({
      exitCode: res.code,
      stdout: res.stdout,
      spawnError: res.spawnError,
      timedOut: res.timedOut,
      timeoutMin: a.timeoutMin,
      budgetUsd: a.budgetUsd,
      binary: CLAUDE,
    });
    return record({ a, run, res, result, ms: Date.now() - startedAt, ledger, base: { ...base, run: sidecar.record.run, ...moved } });
  } finally {
    sidecar.remove();
  }
}

/** `treeAfter`, and `treeMoved: true` when the tree changed beyond RECORDS during the run. */
function treeAfterRun(cwd, tree) {
  const treeAfter = snapshotTree(cwd);
  if (treeAfter === tree) return { treeAfter };
  const changed = tree && treeAfter ? treeDiff(cwd, tree, treeAfter) : null;
  return movedBeyondRecords(changed) ? { treeAfter, treeMoved: true } : { treeAfter };
}

/** The paths that differ between two trees, or null when git cannot list them. */
function treeDiff(cwd, from, to) {
  try {
    const out = execFileSync('git', ['diff-tree', '-r', '-z', '--name-only', '--no-renames', from, to], {
      cwd,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return out.split('\0').filter(Boolean);
  } catch {
    return null;
  }
}

// Run only as the entry script (the tests may import runClaude). Compare REAL paths: macOS /tmp
// is a symlink, and a mismatch would skip main() and exit 0 with no verdict.
function isEntry() {
  try {
    return Boolean(process.argv[1]) && fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntry())
  main().then(
    (code) => process.exit(code),
    (e) => {
      process.stderr.write(`claude-run: ${e.stack ?? e}\n`);
      process.exit(EXIT.failed);
    },
  );
