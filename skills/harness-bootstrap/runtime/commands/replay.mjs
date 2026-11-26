// harness replay (harness v14, slice S3, contract C6). [M] mechanism (ships as-is).
/**
 *   harness replay --old <dir> [--last 20] [--json]
 *
 * compares an old copy of the harness (the install layout: <dir>/scripts/run-gates.sh and
 * <dir>/scripts/lib/review-gate-core.mjs) with the runtime under the repository's .agents/harness.json
 * (runtime/replay/replay.mjs). Migrate's apply (runtime/migrate/run.mjs, CHECKS) runs it from the
 * repository top, as a child of this runtime's CLI: `harness replay --old
 * <harnessHome>/migrate/<project>/<stamp>/old`, apply's snapshot of the files it touches, at their
 * top-relative paths, taken before it deletes them. Migrate reads the exit as 0 OK, 1 DIFF, anything
 * else FAIL; on a DIFF or a FAIL apply restores the snapshot. It compares the gate list, the gate selection of each of the last <n> first-parent merges, and the review-gate golden
 * cells and each side's own bound review-gate lists. It prints `REPLAY SKIP <half> (<path> not found)` for a half whose old file is missing
 * (gates, cells), then `REPLAY SKIP cells <decide|landing> (old core has no <names, comma-joined>)` for
 * a cell half the old core lacks the exports for (only that half is skipped), then
 * every `REPLAY DIFF <merge> <field> old=<..> new=<..> [INTENDED <rule>]` (gates list, merges oldest
 * first, cells by key, then `bindings <NAME>` and `bindings TRIGGERS:<reviewer>`), then `REPLAY SAME <n>`, n the comparisons that matched. --json prints one
 * object { same, diffs, skipped } instead, a skipped entry { half: 'gates' | 'cells', path } or
 * { half: 'cells decide' | 'cells landing', missing: [name] }. An --old dir that holds neither half
 * prints the two SKIP lines and `REPLAY SAME 0`, exit 0.
 *
 * exit: 1 when a DIFF has no INTENDED, else 0; 2 with one line on stderr outside a repository with
 * .agents/harness.json, and with the usage line for an unknown argument, no --old, a --last outside
 * 1..200, or an --old path that does not exist or is not a directory (`harness replay: <dir> is not a
 * directory`). A SIGTERM, SIGINT or SIGHUP ends it by that signal
 * after it kills its children and removes its temp dir (a SIGKILL cannot: send TERM first).
 */
import fs from 'node:fs';
import path from 'node:path';
import { diffLine, replay, skipLine } from '../replay/replay.mjs';

const USAGE = 'usage: harness replay --old <dir> [--last 20] [--json]';

function parse(argv) {
  const o = { old: null, last: 20, json: false, help: false };
  const seen = new Set();
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--help' || a === '-h') o.help = true;
    else if (a === '--json' || a === '--old' || a === '--last') {
      if (seen.has(a)) throw new Error(`${a} is given twice`);
      seen.add(a);
      if (a === '--json') o.json = true;
      else {
        const v = argv[i + 1];
        if (v === undefined || v === '' || v.startsWith('--')) throw new Error(`${a} needs a value`);
        i += 1;
        if (a === '--old') o.old = v;
        else {
          if (!/^[0-9]+$/.test(v) || Number(v) < 1 || Number(v) > 200) throw new Error(`--last must be an integer 1..200, not ${JSON.stringify(v)}`);
          o.last = Number(v);
        }
      }
    } else throw new Error(`unknown argument: ${a}`);
  }
  return o;
}

function isDirectory(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false; // missing or unreadable: not a directory here
  }
}

export async function run(argv, ctx) {
  let o;
  try {
    o = parse(argv);
  } catch (e) {
    process.stderr.write(`harness replay: ${e.message}\n${USAGE}\n`);
    return 2;
  }
  if (o.help) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  if (!ctx.top) {
    process.stderr.write('harness replay: not in a repository with .agents/harness.json\n');
    return 2;
  }
  if (!o.old) {
    process.stderr.write(`harness replay: --old <dir> is required\n${USAGE}\n`);
    return 2;
  }
  const oldDir = path.resolve(process.cwd(), o.old);
  if (!isDirectory(oldDir)) {
    process.stderr.write(`harness replay: ${oldDir} is not a directory\n${USAGE}\n`);
    return 2;
  }
  const r = await replay({ top: ctx.top, oldDir, last: o.last, runtimeDir: ctx.runtimeDir });
  if (o.json) process.stdout.write(`${JSON.stringify({ same: r.same, diffs: r.diffs, skipped: r.skipped })}\n`);
  else process.stdout.write([...r.skipped.map(skipLine), ...r.diffs.map(diffLine), `REPLAY SAME ${r.same}`].map((l) => `${l}\n`).join(''));
  return r.diffs.some((d) => !d.intended) ? 1 : 0;
}
