// harness replay (harness v14, slice S3, contract C6). [M] mechanism (ships as-is).
/**
 *   harness replay --old <dir> [--last 20] [--release <k>] [--accept <file>] [--json]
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
 * a cell half the old core lacks the exports for (only that half is skipped; inside the parentheses
 * `; core = shipped v<k>` (or every version that shipped those bytes, as runs: `v6..v8`, `v3..v4, v9`), `; core differs from every shipped release: read migrate's localfix line` or
 * `; core unchecked: no release table`, from the old core's sha256 against releases.json `cores`), then,
 * for a release claim (the manifest's or --release) the old core's code does not back (its closure with
 * the [B] regions masked is no closure release k shipped), `REPLAY SKIP releases (release-v<k>
 * <manifest|flag> not in force: the old core's code is not v<k>'s: <scripts/lib/<file>[ missing], ...>;
 * <it is shipped v<runs>|it differs from every shipped release>; core <64 hex>)` (the old closure's
 * masked digest, the one an --accept file names), `REPLAY SKIP releases (release-v<k> <manifest|flag>
 * not in force: the old core's closure has a linked file: scripts/lib/<file>, ...)` (a symlinked core,
 * module or directory: node would run files replay never masked) or `REPLAY SKIP releases (release-v<k>
 * <manifest|flag> not in force: the old core's [B] block holds more than values: scripts/lib/<file>, ...)`
 * (anything in [B] outside const declarations of literal plain data, runtime/replay/strict-b.mjs),
 * and release-v<k> is not in force, then `REPLAY SKIP accept (<why>)` for an --accept file not in force
 * (`unreadable`, `release v<k> does not match the manifest/flag` or `core differs from the accepted
 * one`; the run is then the run without it), then
 * every `REPLAY DIFF <merge> <field> old=<..> new=<..> [INTENDED <rule>| ACCEPTED]` (gates list, merges oldest
 * first, cells by key, then `bindings <NAME>` (the lists, then FIX_LINES and NOTES) and `bindings TRIGGERS:<reviewer>`), then, when the per-release
 * rule is in force, `REPLAY RELEASE v<k> <manifest|best-match|flag>` (or `REPLAY RELEASE v<k> accepted
 * <first 12 hex of the core>`), then `REPLAY SAME <n>`, n the
 * comparisons that matched. A release table (runtime/replay/releases.json) that does not read prints
 * `REPLAY SKIP releases (<why>)` first, and neither table rule fires; the runtime's
 * templates/scripts/lib/review-gate.golden.json that does not read prints `REPLAY SKIP releases
 * (review-gate.golden.json <does not read|does not parse|is not a golden matrix>)`, and release-v<k>
 * (which needs the new cell to be the golden's stock outcome) is not in force. --release <k> (an integer 1..999)
 * names the old copy's release instead of its manifest's skillVersion or the best match: a claim, which the
 * old core's code must back as a manifest's must (else the SKIP releases refusal above). --accept <file>
 * (a path from the cwd; DEC-60) is a reviewed exception for one old core: a JSON object with exactly
 * schema 1, release `v<k>`, core (64 lowercase hex), diffs (REPLAY DIFF lines as printed, none with
 * INTENDED or ending ACCEPTED) and why (non-empty). It is in force only when it reads, k is the claim
 * (--release, else the manifest's skillVersion) and core is the old closure's masked digest; then
 * release-v<k> is in force by it (source accepted; the rule's other bounds stand) and each DIFF with no
 * INTENDED whose line it lists prints with ` ACCEPTED`. --json prints one
 * object { same, diffs, skipped, release, closure } instead, a skipped entry { half: 'releases', why },
 * { half: 'accept', why }, { half: 'gates' | 'cells', path } or { half: 'cells decide' | 'cells landing', missing: [name], core }
 * (core 'shipped v<k>[..v<j>][, ...]' | 'differs' | 'unchecked'), release { version, source[, core] } or
 * null, an accepted diff `accepted: true`, closure the old closure's masked digest (64 hex) or null. An --old dir
 * that holds neither half prints the two SKIP lines and `REPLAY SAME 0`, exit 0.
 *
 * exit: 1 when a DIFF has neither INTENDED nor ACCEPTED, else 0; 2 with one line on stderr outside a repository with
 * .agents/harness.json, and with the usage line for an unknown argument, a flag given twice or without its value, no --old, a --last outside
 * 1..200, a --release outside 1..999, or an --old path that does not exist or is not a directory (`harness replay: <dir> is not a
 * directory`). A SIGTERM, SIGINT or SIGHUP ends it by that signal
 * after it kills its children and removes its temp dir (a SIGKILL cannot: send TERM first).
 */
import fs from 'node:fs';
import path from 'node:path';
import { diffLine, releaseLine, replay, skipLine } from '../replay/replay.mjs';

const USAGE = 'usage: harness replay --old <dir> [--last 20] [--release <k>] [--accept <file>] [--json]';

/** An integer flag's value in 1..max, or a throw naming the flag. */
function intIn(flag, v, max) {
  if (!/^[0-9]+$/.test(v) || Number(v) < 1 || Number(v) > max) throw new Error(`${flag} must be an integer 1..${max}, not ${JSON.stringify(v)}`);
  return Number(v);
}

function parse(argv) {
  const o = { old: null, last: 20, release: null, accept: null, json: false, help: false };
  const seen = new Set();
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--help' || a === '-h') o.help = true;
    else if (a === '--json' || a === '--old' || a === '--last' || a === '--release' || a === '--accept') {
      if (seen.has(a)) throw new Error(`${a} is given twice`);
      seen.add(a);
      if (a === '--json') o.json = true;
      else {
        const v = argv[i + 1];
        if (v === undefined || v === '' || v.startsWith('--')) throw new Error(`${a} needs a value`);
        i += 1;
        if (a === '--old') o.old = v;
        else if (a === '--release') o.release = intIn(a, v, 999);
        else if (a === '--accept') o.accept = v;
        else o.last = intIn(a, v, 200);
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
  const accept = o.accept === null ? null : path.resolve(process.cwd(), o.accept);
  const r = await replay({ top: ctx.top, oldDir, last: o.last, runtimeDir: ctx.runtimeDir, release: o.release, accept });
  if (o.json) process.stdout.write(`${JSON.stringify({ same: r.same, diffs: r.diffs, skipped: r.skipped, release: r.release, closure: r.closure })}\n`);
  else process.stdout.write([...r.skipped.map(skipLine), ...r.diffs.map(diffLine), ...(r.release ? [releaseLine(r.release)] : []), `REPLAY SAME ${r.same}`].map((l) => `${l}\n`).join(''));
  return r.diffs.some((d) => !d.intended && !d.accepted) ? 1 : 0;
}
