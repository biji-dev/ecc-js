// harness-bootstrap migrate: the dry-run report (C6). It turns the bindings plan (bindings-plan.mjs) and the
// files plan (files-plan.mjs, null until built) into `MIGRATE <step> OK|DIFF|FAIL|CARRY|LOCALFIX ...` lines, then
// `MIGRATE READY` or `MIGRATE BLOCKED <reason>`. Plain data in, plain data out: nothing here reads,
// writes or spawns.
import { oneLine as one } from './bindings-plan.mjs';
import { dropLine } from './files-plan.mjs';

// One line of text is oneLine: a line break or control character inside a value reads as its escape.
const json = (v) => one(JSON.stringify(v));
const at = (path, line) => (line ? `${path}:${line}` : path);
const list = (v) => (Array.isArray(v) ? v : []);

/**
 * {lines, ready, reason} for one dry run. `manifest` is the manifest object (or readManifest's result),
 * `bindings` planBindings' result, `files` planFiles' result or null when that half is not built.
 * `harnessJson` is truthy when the repository already holds `.agents/harness.json`.
 */
export function formatPlan({ manifest, bindings, files, harnessJson = null }) {
  const m = manifest && manifest.manifest && manifest.file ? manifest.manifest : manifest;
  if (!m) {
    if (harnessJson) return { lines: ['MIGRATE READY nothing to do'], ready: true, reason: null };
    const reason = 'no harness install found';
    return { lines: [`MIGRATE BLOCKED ${reason}`], ready: false, reason };
  }
  const b = bindings || {};
  const f = files || null;
  const lines = [];
  const entries = Array.isArray(m.entries) ? m.entries.length : 0;
  lines.push(`MIGRATE manifest OK ${entries} entries skill ${m.skillVersion === undefined ? '?' : m.skillVersion}`);

  for (const c of list(b.carried)) {
    if (c.kept) continue;
    lines.push(`MIGRATE bindings OK carry ${c.module}.${c.name} -> ${c.field}`);
  }
  // F-2: a carried gate that ran a copy migrate deletes runs the runtime's script
  for (const r of list(b.gateRewrites)) lines.push(`MIGRATE gates REWRITE ${one(r.gate)} ${one(r.from)} -> ${one(r.to)}`);
  // DEC-37 (T7): the harness's own self-tests leave the product's gates
  for (const d of list(b.gateDrops)) lines.push(dropLine(d));

  // DIFF lines: what the page must see
  const diff = (step, what) => lines.push(`MIGRATE ${step} DIFF ${one(what)}`);
  for (const c of list(b.carried)) {
    if (c.aliasSplit) diff('bindings', `${c.module}.${c.name} alias split: ${c.aliasSplit.field} takes ${json(c.aliasSplit.value)}, this value ${json(c.value)} goes to ${c.field}`);
  }
  for (const k of list(b.keptExisting)) diff('bindings', `${k.module}.${k.name} kept existing ${k.field} ${json(k.existing)}, the old install had ${json(k.value)}`);
  for (const x of list(b.conflicts)) {
    if (x.resolved) diff('bindings', `${x.module}.${x.name} conflict resolved by ${x.resolved}: ${x.values.map((v) => at(v.path, v.line)).join(', ')}`);
  }
  // DEC-66, DEC-67: a refused [B] binding is a local fix, never a DIFF line and never a blocker here
  const localfix = (what) => lines.push(`MIGRATE bindings LOCALFIX ${one(what)}`);
  for (const u of list(b.unparsed)) {
    if (u.name === null || u.name === undefined) continue; // a whole-file throw: its blocker says it
    if (u.resolved === 'page') continue; // its localLines entry says it, with the fix
    const unread = u.resolved === 'unread' ? `; v14 does not read ${u.module}.${u.name}` : '';
    // DEC-73: a [B] reader's refusal names its rule (token, scanner, strictB)
    const rule = u.rule ? `; refused by ${u.rule}` : '';
    localfix(`${u.path} ${u.name} (${u.error}${unread}${rule})`);
    if (u.resolved === 'existing') diff('bindings', `${u.key || `${u.module}.${u.name}`} unparsed at ${at(u.path, u.line)}, resolved by existing`);
  }
  for (const x of list(b.localLines)) localfix(`${x.path} line ${x.line} (${x.why})`);
  // DEC-78: harness.json over its line budget is a warning, and a checklist item to trim it
  for (const w of list(b.sizeWarnings)) lines.push(`MIGRATE bindings WARN ${one(w)}`);
  for (const x of list(b.unknownTemplates)) diff('bindings', `${x.path} unknown template ${x.template}: compared with the runtime default only`);
  for (const x of list(b.retired)) {
    const names = Object.keys(x.values || {});
    diff('bindings', `${x.path} template ${x.template} retired, nothing carried${names.length ? `: ${names.join(', ')}` : ''}`);
  }
  for (const x of list(b.retiredNames)) diff('bindings', `${x.module}.${x.name} retired from ${x.template}, not carried: ${json(x.value)}`);
  for (const x of list(b.models)) {
    if (!x.kept) diff('bindings', `models.${x.host}.${x.key} ${json(x.value)} -> carried to harness.json (host.json default ${json(x.runtime)})`);
  }
  for (const x of list(b.modelsRetired)) diff('bindings', `models.${x.host}.${x.key} retired, not carried: ${json(x.value)}`);
  for (const x of list(b.stray)) diff('bindings', `${at(x.path, x.line)} stray [B] marker`);
  for (const x of list(b.missing)) diff('bindings', `${x.path} missing`);
  // DEC-28: never a DIFF, never a blocker
  for (const d of list(b.dropped)) lines.push(`MIGRATE bindings OK ${d.module}.${d.name}.${d.key} dropped (DEC-28: retro digests are not committed)`);
  for (const x of list(b.localFixes)) diff('localfix', `${x.path} differs from ${x.template} outside its [B] regions`);
  for (const x of list(b.edited)) diff('files', `${x.path} edited after install`);
  if (f) {
    for (const p of list(f.missing)) diff('files', `${p} missing`);
    for (const h of list(f.ownHooks)) {
      for (const g of list(h.guardCalls)) diff('hooks', `${h.name} guard call at line ${g.line}: ${g.cmd}`);
    }
    // DEC-39 (c): a stub husky has no wrapper for is reported, never faked
    for (const n of list(f.husky?.notRun)) diff('husky', `${n} not run by husky (pre-existing)`);
  }

  if (!f) {
    lines.push('MIGRATE files SKIP not built');
  } else {
    // DEC-41 (F-33): a husky hook that replaces a copy is written over, not deleted
    const replaces = list(f.ownHooks).filter((h) => h.replacesCopy && list(f.provided).includes(h.path)).length;
    lines.push(`MIGRATE files OK delete ${list(f.provided).length - replaces + list(f.deletedTests).length} keep ${list(f.kept).length}`);
    // DEC-38: a listed test of a deleted copy goes with it
    for (const d of list(f.deletedTests)) lines.push(`MIGRATE files DELETE ${one(d.path)} (tests a deleted copy ${one(d.copy)})`);
    for (const h of list(f.ownHooks)) {
      const runs = h.stubCall ? `, runs ${h.stubCall.split(' ')[0]}` : '';
      // DEC-53: a move to .githooks/<name>.local and a carry from the git dir's hooks alike (CARRY counts as OK)
      if (h.movesTo) lines.push(`MIGRATE hooks CARRY ${h.name} ${h.path} -> ${h.movesTo}`);
      else if (h.replacesCopy) lines.push(`MIGRATE hooks OK ${h.name} replaces ${h.path} (a harness copy)${runs}`);
      else lines.push(`MIGRATE hooks OK ${h.name} ${h.create ? 'creates' : 'stays at'} ${h.path}${runs}`);
      for (const t of list(h.fullSuite)) lines.push(`MIGRATE hooks OK ${h.name} full suite at line ${t.line}: ${one(t.cmd)}`);
    }
    const s = f.settings || {};
    lines.push(`MIGRATE settings OK remove ${list(s.remove).length} keep ${list(s.keep).length}`);
    for (const g of list(f.grants)) lines.push(one(`MIGRATE grants ${g.action === 'REWRITE' ? 'REWRITE' : 'KEEP'} ${g.file}:${g.line}`));
    // a held row that locks this checkout refuses the migration commit (the scope check): the session sees it first
    for (const h of list(f.heldRows)) lines.push(one(`MIGRATE registry OK held ${h.unit} ${h.branch}: a run holds this row; while it locks this checkout the migration commit is refused`));
    const gi = f.gitignore || {};
    lines.push(gi.hasDaily ? 'MIGRATE gitignore OK present' : 'MIGRATE gitignore OK add .agents/harness/daily/');
    // a files plan from before the upstream notes field has no line for it
    const un = f.upstreamNotes;
    if (un && typeof un === 'object') lines.push(un.exists ? 'MIGRATE files OK upstream notes present' : `MIGRATE files OK create ${un.file}`);
  }

  const blockers = [
    ...list(b.blocked).map((why) => ['bindings', why]),
    // M, P (DEC-83, DEC-84): a gate line the runtime would fail on every run
    ...list(b.gateFails).map((why) => ['gates', why]),
    ...(f ? list(f.blocked).map((why) => ['files', why]) : []),
  ];
  for (const [step, why] of blockers) lines.push(`MIGRATE ${step} FAIL ${one(why)}`);
  const ready = blockers.length === 0;
  const reason = ready ? null : one(blockers[0][1]);
  lines.push(ready ? 'MIGRATE READY' : `MIGRATE BLOCKED ${reason}`);
  return { lines, ready, reason };
}
