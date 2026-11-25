// harness check (harness v14, slice S5, W6). [M] mechanism (ships as-is).
/**
 *   harness check [--week <YYYY-Www>] [--repos <file>] [--no-model] [--json] [--now <ISO>]
 *
 * The weekly candidate check. It reads, never writes, this host's repositories (repos.json under the
 * harness home, or --repos): each one's docs/harness/upstream-notes.md at its mainline (the entry's
 * `mainline`, else origin/HEAD's branch, else the committed .agents/harness.json's, else main), and the
 * measured alarms of the project's last 7 daily notes. Each line and alarm is an item with five answers (Real,
 * Plain, Costs product, Where, Small: runtime/check/core.mjs), a model pass for the open ones unless
 * --no-model (runtime/check/model.mjs), and a verdict: BUILD, KNOWN-LIMIT, EXPIRE or OPEN.
 *
 * Writes <harness home>/check/<YYYY-Www>.md (at most 80 lines) and .json, and check/seen.json (each
 * item's first-seen date, keyed by sha256 of project and line). The last line printed is
 *   CHECK <build>/<known-limit>/<expire>/<open> <path of the .md>
 * --json prints the report's JSON on one line before it. Exit 0; 1 on a bad argument or an unreadable
 * repos.json (a missing default one is no repositories).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { checkFile, hostFile, reposFile } from '../lib/paths.mjs';
import {
  ageDays, alarmItems, checkLine, counts, formatReport, isoWeek, loosens, markFirstSeen, notesItems,
  orderItems, parseCheckArgs, questions, seenKey, verdictOf, weekEnd, windowDates,
} from '../check/core.mjs';
import { dailyNotes, mainlineOf, notesAt, readRepos, resolverAt, templateNames } from '../check/inputs.mjs';
import { modelOf, modelPass } from '../check/model.mjs';

const USAGE = 'usage: harness check [--week <YYYY-Www>] [--repos <file>] [--no-model] [--json] [--now <ISO>]';

const readJson = (file) => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
};

function writeFile(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}

export async function run(argv, ctx) {
  let args;
  try {
    args = parseCheckArgs(argv);
  } catch (e) {
    process.stderr.write(`harness check: ${e.message}\n${USAGE}\n`);
    return 1;
  }
  if (args.help) {
    process.stdout.write(`${USAGE}\n`);
    return 0;
  }
  const home = ctx.home;
  const now = args.now === null ? Date.now() : Date.parse(args.now);
  const week = args.week ?? isoWeek(now);
  const today = new Date(now).toISOString().slice(0, 10);
  const end = args.week === null ? today : [weekEnd(week), today].sort()[0];

  let repos;
  try {
    repos = readRepos(args.repos === null ? reposFile(home) : path.resolve(args.repos), ctx.host, { missingOk: args.repos === null }).repos;
  } catch (e) {
    process.stderr.write(`harness check: ${e.message}\n`);
    return 1;
  }

  const names = templateNames(ctx.runtimeDir);
  const items = [];
  for (const repo of repos) {
    const mainline = mainlineOf(repo.path, repo.mainline);
    const notes = notesAt(repo.path, mainline);
    if (notes.text === null && notes.why !== 'no upstream notes at the mainline') {
      process.stderr.write(`harness check: ${repo.project}: ${notes.why}\n`);
    }
    const resolves = resolverAt(repo.path, mainline, { home, userHome: process.env.HOME || os.homedir() });
    const found = [...notesItems(notes.text ?? ''), ...alarmItems(dailyNotes(home, repo.project, windowDates(end)), repo.project)];
    for (const item of found) {
      item.project = repo.project;
      item.answers = questions(item, { resolves, templateNames: names });
      item.loosens = loosens(item);
      items.push(item);
    }
  }

  const model = args.model ? modelOf(readJson(hostFile(home))) : null;
  const pass = model === null ? { calls: 0, failed: 0, skipped: 0 } : modelPass(items, { cmd: process.env.HARNESS_CHECK_MODEL_CMD || 'claude', model });
  if (pass.failed) process.stderr.write(`harness check: ${pass.failed} of ${pass.calls} model calls failed or answered no JSON; their answers stay unknown\n`);

  const seenFile = path.join(home, 'check', 'seen.json');
  const keys = items.map((i) => seenKey(i.project, i.text));
  const seen = markFirstSeen(readJson(seenFile), keys, today);
  items.forEach((i, n) => {
    i.firstSeen = seen[keys[n]];
    i.verdict = verdictOf(i.answers, ageDays(i.firstSeen, now));
  });

  const ordered = orderItems(items);
  const md = checkFile(home, week);
  const jsonFile = md.replace(/\.md$/, '.json');
  const report = {
    schema: 1,
    week,
    now: new Date(now).toISOString(),
    host: ctx.host ?? null,
    model,
    calls: pass.calls,
    counts: counts(ordered),
    items: ordered.map((i) => ({
      project: i.project, parse: i.parse, alarm: Boolean(i.alarm), loosens: i.loosens, verdict: i.verdict,
      date: i.date ?? null, unit: i.unit ?? null, what: i.what ?? null, text: i.text, firstSeen: i.firstSeen, answers: i.answers,
    })),
  };
  writeFile(md, formatReport({ week, items: ordered, repos, model, calls: pass.calls, skipped: pass.skipped, json: path.basename(jsonFile) }));
  writeFile(jsonFile, `${JSON.stringify(report, null, 2)}\n`);
  writeFile(seenFile, `${JSON.stringify(seen, null, 2)}\n`);
  if (args.json) process.stdout.write(`${JSON.stringify(report)}\n`);
  process.stdout.write(`${checkLine(report.counts, md)}\n`);
  return 0;
}
