// harness-bootstrap migrate: the judgment-half checklist (DEC-3) `harness migrate --apply` prints after a
// clean apply. Each line is `MIGRATE checklist <item>`: what the session itself still has to read, fold or
// shrink by hand. It only reads files under top.
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { OWN_AGENTS } from '../install/copy.mjs';
import { oneLine as one, regionText } from './bindings-plan.mjs';
import { lineList } from './files-plan.mjs';

export const PAGE = '.agents/skills/task-runner/SKILL.md';
export const PROCESS = '.agents/skills/task-runner/process.md';
export const PAGE_MAX_LINES = 80;
const RUNNER_REF = '$HARNESS_HOME/runtime/current/reference/runner.md';
const BEGIN = /<!--\s*harness:begin\s+(\S+)\s*-->/;
// The AGENTS.md blocks v14 keeps (R1); every other `harness:begin` block gives way to the pointer block.
export const AGENTS_KEEP = ['rules', 'policy', 'risk-map', 'merge', 'pointer', 'earned'];
// The pointer block (R2, PROPOSED): its markers, and the paths the text between them names.
export const POINTER_BLOCK = {
  id: 'pointer',
  begin: '<!-- harness:begin pointer -->',
  end: '<!-- harness:end pointer -->',
  names: [PAGE, 'reference/runner.md'],
};

const list = (v) => (Array.isArray(v) ? v : []);
const at = (path, line) => (line ? `${path}:${line}` : path);

function readText(file) {
  try {
    return readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  } catch {
    return null;
  }
}

function isFile(file) {
  try {
    return lstatSync(file).isFile();
  } catch {
    return false;
  }
}

/** The number of lines of a text: a final newline ends the last line, it does not start one. */
export const lineCount = (text) => (text === '' ? 0 : text.replace(/\n$/, '').split('\n').length);

/**
 * The checklist lines for the session's judgment half, in DEC-3's order. `plan` is the apply plan
 * ({bindings, files, ...}), `snapshotDir` the snapshot (holding `old/`), `runtimeDir` the runtime copy,
 * `accepted` the REPLAY DIFF lines an --accept file in force accepted (DEC-60), without ` ACCEPTED`.
 */
export function checklist({ plan, top, snapshotDir, runtimeDir, accepted = [] } = {}) {
  const b = (plan && plan.bindings) || {};
  const lines = [];
  const item = (text) => lines.push(`MIGRATE checklist ${one(text)}`);
  const old = (path) => join(snapshotDir, 'old', ...String(path).split('/'));

  // the project page (DEC-26)
  const page = readText(join(top, PAGE));
  const content = `the plan file, the ids, the product rules (with the names the lines below say to name on the page) and one pointer to ${RUNNER_REF}`;
  if (page === null) item(`page ${PAGE} missing: write it, at most ${PAGE_MAX_LINES} lines: ${content}`);
  else item(`page ${PAGE} ${lineCount(page)} lines: shrink it in place to at most ${PAGE_MAX_LINES} lines: ${content}`);

  if (isFile(join(top, PROCESS))) item(`${PROCESS}: fold it into the page`);

  const agents = readText(join(top, 'AGENTS.md'));
  let pointer = false;
  if (agents !== null) {
    agents.split('\n').forEach((l, i) => {
      const m = BEGIN.exec(l);
      if (!m) return;
      if (m[1] === POINTER_BLOCK.id) pointer = true;
      if (!AGENTS_KEEP.includes(m[1])) item(`AGENTS.md:${i + 1} harness:begin ${m[1]}: replace the harness blocks with the one pointer block`);
    });
  }
  if (!pointer) item(`AGENTS.md: add the pointer block ${POINTER_BLOCK.begin} naming ${PAGE} and ${RUNNER_REF}`);

  // an own hook outside a stub path keeps its text, so a line in it that ran a deleted harness file is the owner's
  for (const h of list(plan && plan.files && plan.files.ownHooks)) {
    if (h.stubPath) continue;
    for (const g of list(h.guardCalls)) {
      item(`${h.path}:${g.line} runs ${g.cmd}, a harness file migrate deleted: drop the line; the stubs run the guard now`);
    }
  }
  // K: a kept doc or lint config that names a deleted harness file by its path (one that runs it blocked apply)
  for (const x of list(plan && plan.files && plan.files.mentions)) {
    const paths = list(x.paths);
    item(`${x.file}:${lineList(list(x.lines))} names ${paths.join(', ')}, ${paths.length === 1 ? 'a harness file' : 'harness files'} migrate deleted: point it at the runtime (harness gates, harness run <x>) or drop it`);
  }

  for (const x of list(b.localFixes)) {
    item(`localfix diff ${old(x.path)} ${join(runtimeDir, ...String(x.template).split('/'))}`);
  }

  // DEC-65 to DEC-67: what migrate refused to read in the old [B] regions
  for (const x of list(b.handBound)) {
    item(`hand-bound ${x.module}.${x.name} in .agents/harness.json (${x.field}): the install's code was ${regionText(x.source)} at ${at(x.path, x.line)}`);
  }
  for (const x of list(b.unread)) {
    item(`unread ${x.module}.${x.name} at ${at(x.path, x.line)} (${x.why}): v14 does not read it; re-create it as a project rule, or let v14 stand; name ${x.module}.${x.name} on the project page`);
  }
  for (const x of list(b.localLines)) {
    item(`localfix ${at(x.path, x.line)} (${x.why}): ${regionText(x.source)}; name ${at(x.path, x.line)} on the project page`);
  }
  // DEC-78: never trimmed by migrate; the owner's session drops what restates a default or is unused
  for (const w of list(b.sizeWarnings)) {
    const big = list(b.largest).map(([n, k]) => `${n} ${k} lines`).join(', ');
    item(`trim .agents/harness.json: ${w}${big ? `; largest: ${big}` : ''}; drop a whole key only where it equals the default, never part of an object binding (b() takes it whole) and never a hand-bound name; the gates, paths and project data stay`);
  }
  // a held row that locks this checkout refuses a commit on any other branch (the scope check), the migration's too
  for (const r of list(plan && plan.files && plan.files.heldRows)) {
    item(`held ${r.unit} on ${r.branch}: a run holds its row; while a held row locks this checkout the scope check refuses the migration commit: finish or park the unit first, or ask the owner to drop it`);
  }
  for (const x of list(b.edited)) {
    item(`edited ${x.path}: its edit after install is gone with the copy; the old copy is ${old(x.path)}`);
  }
  for (const x of list(b.retiredNames)) {
    item(`retired ${x.module}.${x.name} from ${x.template}: not carried: ${JSON.stringify(x.value)}`);
  }
  for (const x of list(b.retired)) {
    const names = Object.keys(x.values || {});
    item(`retired ${x.path} template ${x.template}: nothing carried${names.length ? `: ${names.join(', ')}` : ''}`);
  }
  for (const d of list(accepted)) {
    item(`accepted ${d}: re-create it as a binding or project rule, or let v14 stand; say which on the project page`);
  }

  if (existsSync(join(top, '.zcode', 'config.json'))) {
    item('.zcode/config.json: its hooks are now user-level; keep only the project\'s own entries');
  }

  for (const name of OWN_AGENTS) {
    const rel = `.claude/agents/${name}.md`;
    if (isFile(join(top, '.claude', 'agents', `${name}.md`))) {
      item(`${rel}: a per-repo copy of an own agent, a plugin agent now (DEC-5): delete it once its project facts are in the page`);
    }
  }

  item('run harness migrate --check');
  return lines;
}
