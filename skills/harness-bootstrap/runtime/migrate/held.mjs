// harness-bootstrap migrate: whether the runtime holds a template. The install copies the skill without its
// *.test.* files (C1, install/copy.mjs), so a templates/ test file counts as held when template-tests.json, the
// list the release ships beside this module, names it; any other template, when its file is there.
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export const TEMPLATE_TESTS = 'runtime/migrate/template-tests.json';

/** The templates/ test files the runtime at `runtimeDir` was built with ("templates/<path>"); empty when unread. */
export function templateTests(runtimeDir) {
  if (typeof runtimeDir !== 'string' || !runtimeDir) return new Set();
  try {
    const j = JSON.parse(readFileSync(join(runtimeDir, ...TEMPLATE_TESTS.split('/')), 'utf8'));
    return new Set(Array.isArray(j?.tests) ? j.tests.filter((t) => typeof t === 'string') : []);
  } catch {
    return new Set(); // no list: only the files that are there are held
  }
}

/** -> (template) => true when the runtime at `runtimeDir` holds `template` ("templates/<path>"). Reads the list once. */
export function holder(runtimeDir) {
  if (typeof runtimeDir !== 'string' || !runtimeDir) return () => false;
  const tests = templateTests(runtimeDir);
  return (template) => {
    if (typeof template !== 'string') return false;
    try {
      if (lstatSync(join(runtimeDir, ...template.split('/'))).isFile()) return true;
    } catch {
      // not there
    }
    return template.split('/').pop().includes('.test.') && tests.has(template);
  };
}
