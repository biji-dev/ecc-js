// harness replay: one side's golden cells, in a child process (harness v14, slice S3, C6). [M] mechanism (ships as-is).
/**
 *   node cells-child.mjs <review-gate-core.mjs>
 *   node cells-child.mjs --release <review-gate-core.mjs>
 *
 * --release is releases-gen.mjs's mode for a release commit's core: HARNESS_BINDINGS is set to off
 * (and HARNESS_BINDINGS_REF dropped) before the core is imported, whatever the caller's env, so its
 * bound lists are its shipped defaults; the cells run under the matrix's injected bindings as the
 * replay's old side runs them, and the object is printed as { bound, cells, outcomes, missing }.
 *
 * imports the given core (its bindings as HARNESS_BINDINGS names them: a core reads them at import, so
 * one core per process) and prints one JSON object on stdout:
 *   { cells: { "decide <key>" | "landing <key>": <outcome id, or the round ids space-joined> },
 *     outcomes: { <id>: <text> },
 *     bound: { <NAME>: [entry], TRIGGERS?: { <reviewer>: [entry] } },
 *     missing: { decide: [name], landing: [name] } }
 * `bound` is the core's own bound values (matrix.mjs boundLists: each array of ARRAY_NAMES, each scalar
 * of SCALAR_NAMES (FIX_LINES, NOTES) as a one-entry list, each TRIGGERS key), read after the import and
 * before goldenMatrix runs the cells under the injected ones. `missing` is goldenMatrix's: the exports each
 * half needs and the core lacks (a half with a non-empty list has no cells here); it is not a failure.
 * A core that does not import, or a matrix that throws (a present landing or isLandingCritical that
 * throws), exits non-zero with the message on stderr.
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { boundLists, goldenMatrix } from './matrix.mjs';

const args = process.argv.slice(2);
const release = args[0] === '--release';
const [corePath] = release ? args.slice(1) : args;
if (!corePath) {
  process.stderr.write('usage: node cells-child.mjs [--release] <review-gate-core.mjs>\n');
  process.exit(2);
}
if (release) {
  delete process.env.HARNESS_BINDINGS_REF;
  process.env.HARNESS_BINDINGS = 'off';
}
const core = await import(pathToFileURL(path.resolve(corePath)).href);
const bound = boundLists(core);
const m = goldenMatrix(core);
const cells = {};
for (const [k, v] of Object.entries(m.decide)) cells[`decide ${k}`] = v;
for (const [k, v] of Object.entries(m.landing)) cells[`landing ${k}`] = v;
const out = release ? { bound, cells, outcomes: m.outcomes, missing: m.missing } : { cells, outcomes: m.outcomes, bound, missing: m.missing };
process.stdout.write(`${JSON.stringify(out)}\n`);
