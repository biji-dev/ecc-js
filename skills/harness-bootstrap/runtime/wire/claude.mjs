// harness runtime: Claude Code's user-level wiring, `<home>/.claude/settings.json`: the hook rows under
// `hooks`, and `EnterWorktree` in `permissions.allow`. Every other key stays as it is.
import { join } from 'node:path';
import { commitJson, hookRows, planHooks, readJsonObject } from './settings-merge.mjs';

export const ALLOW = 'EnterWorktree';

export function claudeSettingsPath(home) {
  return join(home, '.claude', 'settings.json');
}

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);

/**
 * Plan the file without writing it. `unwire`: remove every hook of ours, and the allow entry only when
 * `record` (this host's part of wired.json) says the harness added it. A wire returns `recordPart`.
 */
export function planClaude({ home, shim, unwire = false, record }) {
  const file = claudeSettingsPath(home);
  const { exists, value: current } = readJsonObject(file);
  const fail = what => {
    throw new Error(`refusing to wire ${file}: ${what}; nothing written`);
  };
  if (current.hooks !== undefined && !isObject(current.hooks)) fail('`hooks` is not an object');
  const plan = planHooks(current.hooks, unwire ? [] : hookRows('claude'), { shim });
  const next = structuredClone(current);
  // An emptied `hooks` key goes only when the record says it was absent before the first wire.
  const emptied = Object.keys(current.hooks ?? {}).length > 0 && Object.keys(plan.next).length === 0;
  if (Object.keys(plan.next).length > 0 || current.hooks !== undefined) next.hooks = plan.next;
  if (emptied && unwire && record?.hooksKeyBefore === false) delete next.hooks;

  let allow = 'present';
  if (next.permissions !== undefined && !isObject(next.permissions)) fail('`permissions` is not an object');
  if (next.permissions?.allow !== undefined && !Array.isArray(next.permissions.allow)) fail('`permissions.allow` is not an array');
  if (!unwire) {
    if (!next.permissions?.allow?.includes(ALLOW)) {
      next.permissions ??= {};
      next.permissions.allow ??= [];
      next.permissions.allow.push(ALLOW);
      allow = 'added';
    }
  } else if (next.permissions?.allow?.includes(ALLOW) && record?.allowAdded !== true) {
    allow = 'kept';
  } else if (next.permissions?.allow?.includes(ALLOW)) {
    next.permissions.allow = next.permissions.allow.filter(x => x !== ALLOW);
    if (next.permissions.allow.length === 0) delete next.permissions.allow;
    if (Object.keys(next.permissions).length === 0) delete next.permissions;
    allow = 'removed';
  } else {
    allow = 'absent';
  }
  return { host: 'claude', file, exists, current, next, added: plan.added, removed: plan.removed, unchanged: plan.unchanged, notes: [`allow ${ALLOW} ${allow}`], recordPart: unwire ? null : { allowAdded: allow === 'added', hooksKeyBefore: current.hooks !== undefined } };
}

/** Plan and write. Returns the plan plus {changed, backup}. */
export function wireClaude({ home, shim, dryRun = false, now, unwire = false, record }) {
  const plan = planClaude({ home, shim, unwire, record });
  return { ...plan, ...commitJson({ ...plan, dryRun, now }) };
}

export function unwireClaude({ home, shim, dryRun = false, now, record }) {
  return wireClaude({ home, shim, dryRun, now, unwire: true, record });
}
