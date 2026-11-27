// harness guard (harness v14, slice S4, W4). [M] mechanism (ships as-is).
/**
 *   harness guard matrix [--only <id,id,...>]
 *   harness guard audit [--days <n>] [--no-matrix]
 *   harness guard check [<dir>]
 *
 * matrix runs the guard matrix with this runtime (runtime/guard/matrix.mjs runMatrix, runtimeDir ctx.runtimeDir):
 * every row of runtime/guard/matrix.json, or the rows --only names. It prints one
 * `MATRIX FAIL <id> want <expect> <rule> got <what>` line per failing row (an allow row's want is `allow`),
 * then `MATRIX <passed>/<total>`, and exits 0 when every row passes, else 1. An unknown id throws (exit 1).
 * The matrix builds its own scratch HOME, HARNESS_HOME and repositories and reads nothing from the cwd.
 *
 * audit prints the guard audit page (runtime/guard/audit.mjs auditPage over ctx.home and ctx.runtimeDir; --days
 * the window, an integer 1-90, default 7; --no-matrix leaves the matrix out), writes the same text to
 * <home>/guard-audit/<local YYYY-MM-DD>.md (a temp file renamed into place), and ends with `AUDIT OK <path>`
 * (exit 0) or `AUDIT FINDINGS <n> <path>` (exit 1). A bad --days: the usage line on stderr, exit 2.
 *
 * check runs migrate/check.mjs guardChecks on the repository up from <dir> (default the cwd): one
 * `GUARD check <status> <what>` line per item, then `GUARD CHECK OK` (exit 0) or `GUARD CHECK FAIL <n FAIL items>`
 * (exit 1); with no .agents/harness.json up from <dir>: `GUARD CHECK FAIL no .agents/harness.json up from <dir>`, exit 1.
 *
 * No subcommand, another one or another argument: one usage line on stderr, exit 1.
 */
import fs from 'node:fs';
import path from 'node:path';
import { findTop } from '../lib/bindings.mjs';
import { runMatrix } from '../guard/matrix.mjs';

const USAGE = 'harness guard: usage: harness guard matrix [--only <id,id,...>] | audit [--days <n>] [--no-matrix] | check [<dir>]';

function usage(code = 1) {
  process.stderr.write(`${USAGE}\n`);
  return code;
}

const idsOf = (v) => String(v).split(',').map((s) => s.trim()).filter(Boolean);

async function matrix(rest, ctx) {
  let only = null;
  for (let i = 0; i < rest.length; i += 1) {
    const a = rest[i];
    if (a === '--only' && i + 1 < rest.length) only = idsOf(rest[(i += 1)]);
    else if (a.startsWith('--only=')) only = idsOf(a.slice('--only='.length));
    else return usage();
  }
  const r = await runMatrix({ runtimeDir: ctx.runtimeDir, only });
  const lines = r.results.filter((x) => !x.ok).map((x) => `MATRIX FAIL ${x.id} want ${x.want} got ${x.got}`);
  lines.push(`MATRIX ${r.passed}/${r.total}`);
  process.stdout.write(`${lines.join('\n')}\n`);
  return r.passed === r.total ? 0 : 1;
}

async function audit(rest, ctx) {
  let days = 7;
  let withMatrix = true;
  for (let i = 0; i < rest.length; i += 1) {
    const a = rest[i];
    if (a === '--no-matrix') withMatrix = false;
    else if (a === '--days' || a.startsWith('--days=')) {
      const v = a === '--days' ? rest[(i += 1)] : a.slice('--days='.length);
      if (typeof v !== 'string' || !/^[0-9]{1,2}$/.test(v) || Number(v) < 1 || Number(v) > 90) return usage(2);
      days = Number(v);
    } else return usage();
  }
  const { auditPage } = await import('../guard/audit.mjs');
  const { localDate } = await import('../review/daily.mjs');
  const now = Date.now();
  const page = await auditPage({ harnessHome: ctx.home, runtimeDir: ctx.runtimeDir, now, days, matrix: withMatrix });
  process.stdout.write(page.text);
  const file = path.join(ctx.home, 'guard-audit', `${localDate(now)}.md`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  try {
    fs.writeFileSync(tmp, page.text);
    fs.renameSync(tmp, file);
  } catch (error) {
    fs.rmSync(tmp, { force: true });
    throw error;
  }
  const n = page.findings.length;
  process.stdout.write(`${n ? `AUDIT FINDINGS ${n}` : 'AUDIT OK'} ${file}\n`);
  return n ? 1 : 0;
}

async function check(rest, ctx) {
  if (rest.length > 1 || (rest.length === 1 && rest[0].startsWith('-'))) return usage();
  const dir = path.resolve(rest[0] ?? process.cwd());
  const top = findTop(dir);
  if (!top) {
    process.stdout.write(`GUARD CHECK FAIL no .agents/harness.json up from ${dir}\n`);
    return 1;
  }
  const { guardChecks } = await import('../migrate/check.mjs');
  const r = guardChecks({ top, runtimeDir: ctx.runtimeDir });
  const fails = r.items.filter((x) => x.status === 'FAIL').length;
  const lines = r.items.map((x) => `GUARD check ${x.status} ${x.what}`);
  lines.push(fails ? `GUARD CHECK FAIL ${fails}` : 'GUARD CHECK OK');
  process.stdout.write(`${lines.join('\n')}\n`);
  return fails ? 1 : 0;
}

const SUBS = { matrix, audit, check };

export async function run(argv, ctx) {
  const [sub, ...rest] = argv;
  if (!Object.hasOwn(SUBS, sub ?? '')) return usage();
  return SUBS[sub](rest, ctx);
}
