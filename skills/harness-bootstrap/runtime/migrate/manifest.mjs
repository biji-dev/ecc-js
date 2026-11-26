// harness-bootstrap migrate: the old install's manifest (.agents/harness-manifest.json, schema 1).
// It lists each harness file and block an install wrote: {path, block?, kind, template?, templateSha256?, sha256}.
// Nothing here writes or spawns.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/** {file, manifest} for `<top>/.agents/harness-manifest.json`, or null when absent; invalid JSON throws with the path. */
export function readManifest(top) {
  const file = join(top, '.agents', 'harness-manifest.json');
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch (error) {
    if (error && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return null;
    throw error;
  }
  try {
    return { file, manifest: JSON.parse(text) };
  } catch (error) {
    throw new Error(`${file}: invalid JSON: ${error.message}`);
  }
}

/** The manifest's whole-file entries backed by a template (a `template`, no `block`), sorted by path. */
export function fileEntries(manifest) {
  const entries = (manifest && Array.isArray(manifest.entries)) ? manifest.entries : [];
  return entries
    .filter((e) => e && typeof e.path === 'string' && typeof e.template === 'string' && (e.block === undefined || e.block === null))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

/** The module name of a template: its basename without the extension (templates/scripts/lib/unit-step-core.mjs -> unit-step-core). */
export function moduleOf(templatePath) {
  const base = String(templatePath).split('/').pop();
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(0, dot) : base;
}
