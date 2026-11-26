// harness runtime: ZCode's user-level wiring, `<home>/.zcode/cli/config.json`, key `hooks` =
// `{enabled, events: {<Event>: [...]}}` (config-file hooks run only with `enabled: true`). `plugins` and
// every other key stay as they are. `enabled` is set true only when hooks are added. Unwire, with the
// wired.json record: `enabled` returns to `enabledBefore` (removed when it was absent and no other hook
// remains), and `hooks` goes only when the harness added the key and nothing else remains.
import { join } from 'node:path';
import { commitJson, hookRows, planHooks, readJsonObject } from './settings-merge.mjs';

export function zcodeConfigPath(home) {
  return join(home, '.zcode', 'cli', 'config.json');
}

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);

export function planZcode({ home, shim, unwire = false, record }) {
  const file = zcodeConfigPath(home);
  const { exists, value: current } = readJsonObject(file);
  const fail = what => {
    throw new Error(`refusing to wire ${file}: ${what}; nothing written`);
  };
  if (current.hooks !== undefined && !isObject(current.hooks)) fail('`hooks` is not an object');
  if (current.hooks?.events !== undefined && !isObject(current.hooks.events)) fail('`hooks.events` is not an object');
  const plan = planHooks(current.hooks?.events, unwire ? [] : hookRows('zcode'), { shim });
  const next = structuredClone(current);
  if (plan.added.length > 0) {
    if (next.hooks) {
      next.hooks.enabled = true;
      next.hooks.events = plan.next;
    } else {
      next.hooks = { enabled: true, events: plan.next };
    }
  } else if (plan.removed.length > 0) {
    next.hooks.events = plan.next;
  }
  if (unwire && record && next.hooks) {
    // Restore what the record says was there before the first wire; without a record, rows only.
    const others = Object.keys(next.hooks.events ?? {}).length > 0;
    if (record.enabledBefore !== null && record.enabledBefore !== undefined) next.hooks.enabled = record.enabledBefore;
    else if (!others) delete next.hooks.enabled;
    if (record.keyAdded === true && !others) {
      delete next.hooks.events;
      if (Object.keys(next.hooks).length === 0) delete next.hooks;
    }
  }
  const before = current.hooks && Object.prototype.hasOwnProperty.call(current.hooks, 'enabled') ? current.hooks.enabled : null;
  const recordPart = unwire ? null : { keyAdded: current.hooks === undefined && plan.added.length > 0, enabledBefore: before };
  return { host: 'zcode', file, exists, current, next, added: plan.added, removed: plan.removed, unchanged: plan.unchanged, notes: [], recordPart };
}

export function wireZcode({ home, shim, dryRun = false, now, unwire = false, record }) {
  const plan = planZcode({ home, shim, unwire, record });
  return { ...plan, ...commitJson({ ...plan, dryRun, now }) };
}

export function unwireZcode({ home, shim, dryRun = false, now, record }) {
  return wireZcode({ home, shim, dryRun, now, unwire: true, record });
}
