// harness runtime: Codex's user-level wiring, `<home>/.codex/hooks.json` (`{hooks: {<Event>: [...]}}`, the
// same shape as a project's `.codex/hooks.json`). Codex 0.169 reads hooks.json beside each config layer and
// supports PreToolUse, PostToolUse, UserPromptSubmit, SessionStart (startup|resume|clear|compact) and Stop.
// File edits report as `apply_patch` (the Edit and Write matchers alias it). Unwire deletes a file left
// empty only when wired.json says the harness created it; an owner's file stays.
import { join } from 'node:path';
import { commitJson, hookRows, planHooks, readJsonObject } from './settings-merge.mjs';

export function codexHooksPath(home) {
  return join(home, '.codex', 'hooks.json');
}

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);

export function planCodex({ home, shim, unwire = false, record }) {
  const file = codexHooksPath(home);
  const { exists, value: current } = readJsonObject(file);
  if (current.hooks !== undefined && !isObject(current.hooks)) {
    throw new Error(`refusing to wire ${file}: \`hooks\` is not an object; nothing written`);
  }
  const plan = planHooks(current.hooks, unwire ? [] : hookRows('codex'), { shim });
  const next = structuredClone(current);
  // An emptied `hooks` key goes only when the record says it was absent before the first wire.
  const emptied = Object.keys(current.hooks ?? {}).length > 0 && Object.keys(plan.next).length === 0;
  if (Object.keys(plan.next).length > 0 || current.hooks !== undefined) next.hooks = plan.next;
  if (emptied && unwire && record?.hooksKeyBefore === false) delete next.hooks;
  return { host: 'codex', file, exists, current, next, added: plan.added, removed: plan.removed, unchanged: plan.unchanged, notes: [],
    removeWhenEmpty: unwire && record?.fileCreated === true, recordPart: unwire ? null : { fileCreated: !exists, hooksKeyBefore: current.hooks !== undefined } };
}

export function wireCodex({ home, shim, dryRun = false, now, unwire = false, record }) {
  const plan = planCodex({ home, shim, unwire, record });
  return { ...plan, ...commitJson({ ...plan, dryRun, now }) };
}

export function unwireCodex({ home, shim, dryRun = false, now, record }) {
  return wireCodex({ home, shim, dryRun, now, unwire: true, record });
}
