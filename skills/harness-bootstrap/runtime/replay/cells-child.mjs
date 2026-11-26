// harness replay: one side's golden cells, in a child process (harness v14, slice S3, C6). [M] mechanism (ships as-is).
/**
 *   node cells-child.mjs <review-gate-core.mjs>
 *
 * imports the given core (its bindings as HARNESS_BINDINGS names them: a core reads them at import, so
 * one core per process) and prints one JSON object on stdout:
 *   { cells: { "decide <key>" | "landing <key>": <outcome id, or the round ids space-joined> },
 *     outcomes: { <id>: <text> },
 *     bound: { <NAME>: [entry], TRIGGERS?: { <reviewer>: [entry] } },
 *     missing: { decide: [name], landing: [name] } }
 * `bound` is the core's own bound values (matrix.mjs boundLists), read after the import and before
 * goldenMatrix runs the cells under the injected ones. `missing` is goldenMatrix's: the exports each
 * half needs and the core lacks (a half with a non-empty list has no cells here); it is not a failure.
 * A core that does not import, or a matrix that throws (a present landing or isLandingCritical that
 * throws), exits non-zero with the message on stderr.
 */
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { boundLists, goldenMatrix } from './matrix.mjs';

const [corePath] = process.argv.slice(2);
if (!corePath) {
  process.stderr.write('usage: node cells-child.mjs <review-gate-core.mjs>\n');
  process.exit(2);
}
const core = await import(pathToFileURL(path.resolve(corePath)).href);
const bound = boundLists(core);
const m = goldenMatrix(core);
const cells = {};
for (const [k, v] of Object.entries(m.decide)) cells[`decide ${k}`] = v;
for (const [k, v] of Object.entries(m.landing)) cells[`landing ${k}`] = v;
process.stdout.write(`${JSON.stringify({ cells, outcomes: m.outcomes, bound, missing: m.missing })}\n`);
