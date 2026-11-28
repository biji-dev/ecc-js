/**
 * Tests for skills/harness-bootstrap/runtime/migrate (biji-dev/ecc-js): the [B] binding reader
 * (extract.mjs), the template history table (history.mjs, history.json) and its builder
 * (build-history.mjs). Fixture texts are inline; the history check rebuilds into a temp dir.
 */

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { pathToFileURL } = require('url');
const { test } = require('node:test');
const { isDeepStrictEqual } = require('node:util');

const ROOT = path.join(__dirname, '..', '..');
const SKILL = path.join(ROOT, 'skills', 'harness-bootstrap');
const MIGRATE = path.join(SKILL, 'runtime', 'migrate');

const load = (name) => import(pathToFileURL(path.join(MIGRATE, name)).href);
const sha256 = (text) => crypto.createHash('sha256').update(text.replace(/\r\n/g, '\n')).digest('hex');

function cleanEnv() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key];
  return env;
}

function git(...args) {
  const r = spawnSync('git', ['-C', ROOT, ...args], { env: cleanEnv(), encoding: 'utf8' });
  return r.status === 0 ? r.stdout : null;
}

// The builtFrom commit of history.json when this clone holds it; null, after a skip line, when the clone is
// shallow or lacks the commit. Tests that compare templates with history.json read them at this commit,
// never from the working tree: a branch may edit templates without rebuilding history.json.
function builtFromHere() {
  const { builtFrom } = JSON.parse(fs.readFileSync(path.join(MIGRATE, 'history.json'), 'utf8'));
  assert.match(builtFrom, /^[0-9a-f]{40}$/);
  if (git('rev-parse', '--is-shallow-repository')?.trim() !== 'false') {
    console.log('    (skipped: shallow clone)');
    return null;
  }
  if (git('cat-file', '-e', `${builtFrom}^{commit}`) === null) {
    console.log(`    (skipped: builtFrom ${builtFrom.slice(0, 12)} is not in this clone)`);
    return null;
  }
  return builtFrom;
}

// Every non-test template at `commit` whose text holds [B], with the kind it is read as (read-only git).
function templatesAt(commit, kindOf) {
  const prefix = 'skills/harness-bootstrap/';
  return git('ls-tree', '-r', '--name-only', commit, '--', `${prefix}templates`).split('\n').filter(Boolean)
    .filter((p) => !/\.test\./.test(path.posix.basename(p)))
    .map((p) => ({ rel: p.slice(prefix.length), text: git('show', `${commit}:${p}`) }))
    .filter((t) => t.text.includes('[B]'))
    .map((t) => ({ ...t, kind: kindOf(t.rel) }))
    .sort((a, b) => (a.rel < b.rel ? -1 : 1));
}

// Every non-test template under templates/ whose text holds [B], with the kind it is read as.
function currentTemplates(kindOf) {
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true })
    .flatMap((d) => (d.isDirectory() ? walk(path.join(dir, d.name)) : [path.join(dir, d.name)]));
  return walk(path.join(SKILL, 'templates'))
    .filter((f) => !/\.test\./.test(path.basename(f)))
    .map((f) => ({ rel: path.relative(SKILL, f).split(path.sep).join('/'), text: fs.readFileSync(f, 'utf8') }))
    .filter((t) => t.text.includes('[B]'))
    .map((t) => ({ ...t, kind: kindOf(t.rel) }))
    .sort((a, b) => (a.rel < b.rel ? -1 : 1));
}

// Templates the extractor does not read, with the reason.
const NOT_READ = {
  'templates/agents-rules.md': 'Markdown: generated whole per project, it has no [B] code regions',
};
// Values the extractor cannot evaluate by design, as 'templates/<path>:NAME' -> reason. None today.
const UNPARSED_BY_DESIGN = {};

test('JS form 1: a [B] block from the start marker to the end marker', async () => {
  const { extractBindings, findRegions } = await load('extract.mjs');
  const text = [
    '// [M] mechanism (ships as-is): everything below the [B] block. [B] binding: the block right below.',
    'import x from "y";',
    '',
    '// ---- [B] project bindings',
    "// [B] The shop's ledger file.",
    "export const LEDGER = 'docs/ledger.md';",
    'export const SLOTS = [1, 2,',
    '  3];',
    'const TOTAL = SLOTS.length * 2; // refers to an earlier binding',
    '// ---- end [B]',
    'const NOT_BOUND = 1;',
  ].join('\n');
  assert.deepStrictEqual(findRegions(text, 'js'), [{ start: 3, end: 9, form: 'block' }]);
  const x = extractBindings(text, { kind: 'js' });
  assert.deepStrictEqual(x.values, { LEDGER: 'docs/ledger.md', SLOTS: [1, 2, 3] });
  assert.deepStrictEqual(x.unparsed, [{ name: 'TOTAL', line: 9, source: 'const TOTAL = SLOTS.length * 2; // refers to an earlier binding', error: 'not a literal value', refused: true, rule: 'strictB' }],
    'an expression over an earlier binding is refused by strictB, never evaluated');
  assert.deepStrictEqual(x.stray, []);
  assert.strictEqual(x.gates, null);
});

test('JS form 1: a start marker with no end marker holds the one declaration after it', async () => {
  const { extractBindings, findRegions } = await load('extract.mjs');
  const text = [
    '// ---- [B] binding: re-derive per project ----',
    'export const CONFIG = {',
    "  budgets: { 'AGENTS.md': 4096, base: null },",
    "  rulesDir: '.claude/rules', // a comment",
    '};',
    '// ---- [M] mechanism: ship as-is ----',
    'export const OTHER = 2;',
  ].join('\n');
  assert.deepStrictEqual(findRegions(text, 'js'), [{ start: 0, end: 4, form: 'block-open' }]);
  const x = extractBindings(text, { kind: 'js' });
  assert.deepStrictEqual(x.values, { CONFIG: { budgets: { 'AGENTS.md': 4096, base: null }, rulesDir: '.claude/rules' } });
  assert.deepStrictEqual(x.stray, []);
});

test('JS form 2: one declaration line with a trailing [B] marker, env defaults read with an empty env', async () => {
  const { extractBindings, findRegions } = await load('extract.mjs');
  const text = [
    '// shop hook. [M] mechanism (ships as-is): everything except the lines marked [B]. [B] binding: the lines below.',
    "export const SHOP = 'shop'; // [B] the project",
    'const WARN = Number(process.env.SHOP_WARN ?? 220_000); // [B] past this it warns',
    'const KEEP = null; // [B] a regex or null',
    'const MACHINE = /^(qemu|emu)-/i; // [B] machine-wide',
    'const MECH = 3;',
  ].join('\n');
  assert.deepStrictEqual(findRegions(text, 'js').map((r) => r.form), ['line', 'line', 'line', 'line']);
  const x = extractBindings(text, { kind: 'js' });
  assert.deepStrictEqual(x.values, { SHOP: 'shop', WARN: 220000, KEEP: null, MACHINE: { re: '^(qemu|emu)-', flags: 'i' } });
  assert.deepStrictEqual(x.stray, [], 'header prose that mentions [B] mid-line is neither a region nor stray');
});

test('JS form 3: a comment that starts with [B], more comments, one declaration that may span lines; one that holds a function is refused', async () => {
  const { extractBindings, findRegions } = await load('extract.mjs');
  const text = [
    "import { basename } from 'node:path';",
    '',
    '// [B] Branches that must never be force-pushed.',
    "export const MAINLINE = ['main', 'ledger'];",
    '',
    '// [B] Project rules: { name, test, reason }.',
    '// Example:',
    "//   { name: 'x', test: () => true, reason: 'y' },",
    'export const EXTRA_RULES = [',
    '  {',
    "    name: 'ledger-dev',",
    "    test: ({ argv }) => argv[0] === 'pnpm' && argv.includes('dev'),",
    "    reason: 'start only what the check needs',",
    '  },',
    '];',
    'const AFTER = 1;',
  ].join('\n');
  assert.deepStrictEqual(findRegions(text, 'js'), [{ start: 2, end: 3, form: 'comment' }, { start: 5, end: 14, form: 'comment' }]);
  const x = extractBindings(text, { kind: 'js' });
  assert.deepStrictEqual(x.values, { MAINLINE: ['main', 'ledger'] });
  assert.ok(!('EXTRA_RULES' in x.values), 'a value holding a function never lands in values');
  assert.deepStrictEqual(x.functions, {}, 'strictB refuses a function: no function binding comes out');
  assert.deepStrictEqual(x.unparsed.map((u) => [u.name, u.line, u.error, u.refused]), [['EXTRA_RULES', 9, 'holds a function', true]]);
  assert.strictEqual(x.unparsed[0].source, text.split('\n').slice(8, 15).join('\n'), 'the whole declaration text, never cut');
  assert.deepStrictEqual(x.lines, []);
});

test('JS v14 form: b(module, NAME, default) and Number(process.env.X ?? b(...)) read the default', async () => {
  const { extractBindings, findRegions } = await load('extract.mjs');
  const text = [
    "import { b } from './bindings.mjs';",
    "export const LEDGER_DIR = b('shop', 'LEDGER_DIR', '.ledger-runs');",
    "const WARN = Number(process.env.SHOP_WARN ?? b('shop', 'WARN', 1000));",
    "export const RULES = b('shop', 'RULES', [/\\.sql$/g]);",
  ].join('\n');
  assert.deepStrictEqual(findRegions(text, 'js').map((r) => r.form), ['b', 'b', 'b']);
  const x = extractBindings(text, { kind: 'js', module: 'shop' });
  assert.deepStrictEqual(x.values, { LEDGER_DIR: '.ledger-runs', WARN: 1000, RULES: [{ re: '\\.sql$', flags: 'g' }] });
  const other = extractBindings(text, { kind: 'js', module: 'ledger' });
  assert.deepStrictEqual(other.unparsed.map((u) => u.name), ['LEDGER_DIR', 'WARN', 'RULES'], 'another module name is unparsed');
});

test('JS: a value strictB refuses goes to unparsed, a statement with no name to lines; stray markers are listed', async () => {
  const { extractBindings } = await load('extract.mjs');
  const text = [
    '// ---- [B] project bindings',
    'export const FROM_IMPORT = HOSTS.map((h) => h.name);',
    'export const LOOP = (() => { for (;;); })();',
    'export function notADeclaration(text) {',
    '  const inner = text.trim();',
    '  return inner;',
    '}',
    'export const AFTER = 2;',
    '// ---- end [B]',
    '',
    '// [B] a marker followed by no const declaration',
    'let shop = 1;',
    "  'ledger', // [B] a trailing marker inside a literal",
    '// ---- end [B]',
  ].join('\n');
  const x = extractBindings(text, { kind: 'js' });
  assert.deepStrictEqual(x.values, { AFTER: 2 });
  // Q (DEC-85): `inner`, a const in the function's body, is no binding (it was refused by name under DEC-71)
  assert.deepStrictEqual(x.unparsed.map((u) => [u.name, u.line, u.refused]), [['FROM_IMPORT', 2, true], ['LOOP', 3, true]]);
  assert.strictEqual(x.unparsed[0].error, 'holds a function');
  assert.strictEqual(x.unparsed[1].error, 'holds a function');
  assert.deepStrictEqual(x.lines, [{ line: 4, source: text.split('\n').slice(3, 7).join('\n'), why: 'not a const declaration' }],
    'a function in a block is one entry');
  assert.deepStrictEqual(x.stray, [11, 13, 14]);
});

// DEC-57: the routes by which an install's [B] text reached the reading process's Function.
const RE_CORE = '[/^src\\/core\\//]';
const ESCAPES = [
  ['b-ctor-caught', 'b.constructor', true],
  ['b-ctor', 'b.constructor', false],
  ['process-ctor-caught', 'process.constructor.constructor', true],
  ['process-env-ctor-caught', 'process.env.constructor.constructor', true],
  ['b-proto-ctor-caught', 'Object.getPrototypeOf(b).constructor', true],
  ['array-ctor-caught', '[].constructor.constructor', true],
];
const block = (...decl) => ['// ---- [B] project bindings', ...decl, '// ---- end [B]', 'export const MECH = 1;'].join('\n');

test('DEC-57: no escape route in a [B] region runs host code; each is refused', async () => {
  const { extractBindings } = await load('extract.mjs');
  const ran = [];
  const notRefused = [];
  for (const [id, route, caught] of ESCAPES) {
    const marker = `__fx4a_ran_${id.replace(/-/g, '_')}`;
    const code = `${route}('globalThis.${marker} = 1')()`;
    const line = caught
      ? `export const CRITICAL = (() => { try { ${code}; } catch (e) { e; } return ${RE_CORE}; })();`
      : `export const CRITICAL = (${code}, ${RE_CORE});`;
    delete globalThis[marker];
    let x = null;
    try {
      x = extractBindings(block(line), { kind: 'js', module: 'review-gate-core' });
    } catch {
      // a throw is no host run; the refusal check below names it
    }
    if (globalThis[marker]) ran.push(id);
    delete globalThis[marker];
    const refused = x !== null && isDeepStrictEqual(x.values, {})
      && isDeepStrictEqual(x.unparsed.map((u) => [u.name, u.line, u.source, u.refused]), [['CRITICAL', 2, line, true]]);
    if (!refused) notRefused.push(id);
  }
  assert.deepStrictEqual(ran, [], 'routes whose code ran in this process');
  assert.deepStrictEqual(notRefused, [], 'routes not refused');
});

test('DEC-66: a b() call that names another module is refused', async () => {
  const { extractBindings } = await load('extract.mjs');
  const x = extractBindings(block("export const X = b('other', 'X', 1);"), { kind: 'js', module: 'mine' });
  assert.deepStrictEqual(x.values, {});
  assert.deepStrictEqual(x.unparsed, [{ name: 'X', line: 2, source: "export const X = b('other', 'X', 1);", error: 'b() names module other, not mine', refused: true, rule: 'scanner' }]);
  assert.deepStrictEqual(extractBindings(block("export const X = b('mine', 'X', 1);"), { kind: 'js', module: 'mine' }).values, { X: 1 });
});

test('a function statement and a stray expression in a region land in lines, not unparsed', async () => {
  const { extractBindings } = await load('extract.mjs');
  const text = block('run();', 'export function helper() {', '  return 1;', '}', "export const KEPT = 'kept';");
  const x = extractBindings(text, { kind: 'js', module: 'shop' });
  assert.deepStrictEqual(x.values, { KEPT: 'kept' });
  assert.deepStrictEqual(x.unparsed, []);
  assert.deepStrictEqual(x.lines, [
    { line: 2, source: 'run();', why: 'not a const declaration' },
    { line: 3, source: 'export function helper() {\n  return 1;\n}', why: 'not a const declaration' },
  ]);
});

test('the two fx6 variants a closure trusted are refused on the strict side, with no value', async () => {
  const { extractBindings } = await load('extract.mjs');
  for (const line of [
    'export const CRITICAL = ({ import: [/^src\\/core\\//] }).import;',
    "export const CRITICAL = (typeof process.versions === 'undefined' ? [/^src\\/core\\//] : []);",
  ]) {
    const x = extractBindings(block(line), { kind: 'js', module: 'review-gate-core' });
    assert.ok(!('CRITICAL' in x.values), `${line}: a value`);
    assert.deepStrictEqual(x.unparsed, [{ name: 'CRITICAL', line: 2, source: line, error: 'not a literal value', refused: true, rule: 'strictB' }], line);
  }
});

// DEC-71: a const strictB joins into a nameless statement is refused by its own NAME.
const FN = 'joined to a function statement';
const STMT = 'joined to a statement';
const SWALLOWED = [
  ['after a function on its line', ['function f() {} export const CRITICAL = [/^src\\/core\\//];'], 2, FN],
  ['after a function with a body on its line', ['function f() { return 1 } export const CRITICAL = [/a/];'], 2, FN],
  ['after a class on its line', ['class K {} export const CRITICAL = [/a/];'], 2, STMT],
  ['inside an if block', ['if (a) {', 'export const CRITICAL = [/a/];', '}'], 3, STMT],
  ['inside an unclosed function', ['function f() {', 'export const CRITICAL = [/a/];', '}'], 3, FN],
  ['after a private name, a lexical error', ['function f(o) { return #x in o; }', 'export const CRITICAL = [/a/];'], 3, FN],
];

test('DEC-71: a const swallowed into a nameless statement is refused by its NAME; the nameless entry stays in lines', async () => {
  const { extractBindings } = await load('extract.mjs');
  for (const [shape, decl, line, error] of SWALLOWED) {
    const x = extractBindings(block(...decl), { kind: 'js', module: 'review-gate-core' });
    assert.ok(!('CRITICAL' in x.values), `${shape}: a value`);
    assert.ok(x.lines.length >= 1 && x.lines[0].line === 2 && x.lines[0].source.includes('export const CRITICAL'), `${shape}: lines ${JSON.stringify(x.lines)}`);
    assert.deepStrictEqual(x.unparsed.filter((u) => u.name === 'CRITICAL'), [{ name: 'CRITICAL', line, source: x.lines[0].source, error, refused: true, rule: 'scanner' }], shape);
  }
});

test('DEC-71: two consts after a function on one line: the swallowed one is refused, the one strictB names is not added twice', async () => {
  const { extractBindings } = await load('extract.mjs');
  const text = block("function f() {} export const CRITICAL = [/a/]; export const MAINLINE = ['main'];");
  const x = extractBindings(text, { kind: 'js', module: 'review-gate-core' });
  assert.deepStrictEqual(x.values, { MAINLINE: ['main'] });
  assert.deepStrictEqual(x.unparsed.map((u) => [u.name, u.line, u.error, u.refused]), [['CRITICAL', 2, FN, true]]);
  assert.strictEqual(x.lines.length, 1);
});

test('Q (DEC-85, was DEC-71): a const inside a function body is no binding; one inside an if block is still refused by its NAME', async () => {
  const { extractBindings } = await load('extract.mjs');
  const text = block('function helper() {', '  const CRITICAL = [/x/];', '  return CRITICAL;', '}', 'export const OTHER = 1;');
  const x = extractBindings(text, { kind: 'js', module: 'review-gate-core' });
  assert.deepStrictEqual(x.values, { OTHER: 1 });
  assert.deepStrictEqual(x.unparsed, []);
  assert.deepStrictEqual(x.lines.map((l) => l.line), [2]);
  const inIf = extractBindings(block('if (a) {', '  const CRITICAL = [/x/];', '}'), { kind: 'js', module: 'review-gate-core' });
  assert.deepStrictEqual(inIf.unparsed.map((u) => [u.name, u.line, u.error, u.refused]), [['CRITICAL', 3, STMT, true]]);
});

test('DEC-71: every declarator of a const is named, split or swallowed, across a comma at a line end, once per file', async () => {
  const { extractBindings } = await load('extract.mjs');
  const { strictB } = await import(pathToFileURL(path.join(SKILL, 'runtime', 'replay', 'strict-b.mjs')).href);
  const read = (...decl) => {
    const text = block(...decl);
    const x = extractBindings(text, { kind: 'js', module: 'shop' });
    return { x, first: strictB(text, x.regions).find((e) => e.name === 'A') };
  };
  const same = 'declared in the same const as A';

  const split = read("export const A = [1, 2], B = { x: 1, y: 2 }, C = 'a,b';");
  assert.deepStrictEqual(split.x.values, {});
  assert.deepStrictEqual(split.x.unparsed.map((u) => [u.name, u.line, u.error, u.refused]), [['A', 2, split.first.why, true], ['B', 2, same, true], ['C', 2, same, true]]);

  const swallowed = read('function f() {} export const A = 1, B = [/a/];');
  assert.deepStrictEqual(swallowed.x.values, {});
  assert.deepStrictEqual(swallowed.x.unparsed.map((u) => [u.name, u.line, u.error, u.refused]), [['A', 2, FN, true], ['B', 2, FN, true]]);

  for (const first of ['export const A = 1,', 'export const A = 1, // the first']) {
    const atEnd = read(first, '  B = 2;');
    assert.deepStrictEqual(atEnd.x.values, {}, first);
    assert.deepStrictEqual(atEnd.x.unparsed.map((u) => [u.name, u.line, u.error, u.refused]), [['A', 2, atEnd.first.why, true], ['B', 3, same, true]], first);
  }

  const k = extractBindings(block('function f(o) { return #x in o; }', 'export const CRITICAL = [/a/];'), { kind: 'js', module: 'shop' });
  assert.strictEqual(k.lines.length, 2, 'strictB gives two nameless entries on the function line');
  assert.strictEqual(k.unparsed.filter((u) => u.name === 'CRITICAL').length, 1, 'a NAME is added once per file');
});

// C (v14 dry run): three [B] shapes the installs hold ended strictB's reading, and every const after them was
// refused as joined to them. Each value after the shape is carried now; the function PHASE_OF stays refused.
test('C: a regex after && in a helper, a function PHASE_OF with a template, a CRITICAL with a template and a commented regex: the values after them are carried', async () => {
  const { extractBindings } = await load('extract.mjs');
  const of = (module, ...decl) => {
    const x = extractBindings(block(...decl), { kind: 'js', module });
    return [x.values, x.unparsed.map((u) => [u.name, u.line, u.error, u.rule])];
  };
  assert.deepStrictEqual(of('harness-due-core',
    'function rowId(line) {',
    '  const m = line && /^\\|\\s*`?(T-[A-Z0-9]+-[0-9]+[A-Za-z]?)`?\\s*\\|/i.exec(line);',
    '  return m ? m[1] : null;',
    '}',
    'export const CADENCE = 7;',
    "export const STATE_DIR = 'docs/state';",
  ), [{ CADENCE: 7, STATE_DIR: 'docs/state' }, []]); // Q (DEC-85): `m` is in the function's body
  assert.deepStrictEqual(of('harness-due-core',
    'export const PHASE_OF = (id) => { const m = /^T(\\d+)\\.\\d{2}$/.exec(id); return m ? `P-${m[1]}` : null; };',
    'export const OWED_DAYS = 3;',
    'export const DIGEST_LINES = 40;',
  ), [{ OWED_DAYS: 3, DIGEST_LINES: 40 }, [['PHASE_OF', 2, 'holds a function', 'strictB']]]); // Q (DEC-85): `m` is in the arrow's body
  assert.deepStrictEqual(of('review-gate-core',
    "export const ADVISORY = ['a', 'b'].join('|');",
    'export const CRITICAL = [',
    '  /^apps\\//, // hot paths',
    '  new RegExp(`^\\\\.claude\\\\/(?!(?:${ADVISORY})\\\\.mjs$)`),',
    '];',
    'export const TESTS = [/\\.test\\.mjs$/];',
    'export const FIX_LINES = 40;',
  ), [{ TESTS: [{ re: '\\.test\\.mjs$', flags: '' }], FIX_LINES: 40 }, [['ADVISORY', 2, 'not a literal value', 'strictB'], ['CRITICAL', 3, 'not a literal value', 'strictB']]]);
  // a substitution that holds a `}` no longer ends the reading: the function ends where JS ends it
  assert.deepStrictEqual(of('review-gate-core', 'function f() { return `${"}"}`; }', 'export const CRITICAL = [/a/];'), [{ CRITICAL: [{ re: 'a', flags: '' }] }, []]);
});

test('R1: every b() call counts, with a comment before its first argument; a module it cannot read is refused', async () => {
  const { extractBindings } = await load('extract.mjs');
  const other = 'b() names module unit-step-core, not session-resume';
  for (const [decl, error] of [
    [["export const STATE_DIR = b(/* use the step directory */ 'unit-step-core', 'STEPS_DIR', 'docs/plans');"], other],
    [['export const STATE_DIR = b(// why', " 'unit-step-core', 'STEPS_DIR', 'docs/plans');"], other],
    [["export const STATE_DIR = b /* c */ ('unit-step-core', 'STEPS_DIR', 'docs/plans');"], other],
    [["export const STATE_DIR = b('session\\x2dresume', 'STATE_DIR', 'docs/plans');"], 'b() names a module this cannot read'],
    [["export const STATE_DIR = b(`session-resume`, 'STATE_DIR', 'docs/plans');"], null],
  ]) {
    const x = extractBindings(block(...decl), { kind: 'js', module: 'session-resume' });
    assert.ok(!('STATE_DIR' in x.values), `${decl.join('\n')}: a value`);
    assert.deepStrictEqual(x.unparsed.map((u) => [u.name, u.line, u.source, u.refused]), [['STATE_DIR', 2, decl.join('\n'), true]], decl.join('\n'));
    if (error !== null) assert.strictEqual(x.unparsed[0].error, error, decl.join('\n'));
  }
  const own = extractBindings(block("export const STATE_DIR = b(/* c */ 'session-resume', 'STATE_DIR', 'docs/plans');"), { kind: 'js', module: 'session-resume' });
  assert.deepStrictEqual([own.values, own.unparsed], [{ STATE_DIR: 'docs/plans' }, []], 'the own module with a comment is carried');
});

test('R3: a nameless shell statement and a refused gates statement keep every line they continue over', async () => {
  const { extractBindings } = await load('extract.mjs');
  const stack = extractBindings(['# >>> unit-stack [B] - the slot range', 'source \\', '  scripts/project-stack.env', '# <<< unit-stack'].join('\n'), { kind: 'sh' });
  assert.deepStrictEqual(stack.lines, [{ line: 2, source: 'source \\\n  scripts/project-stack.env', why: 'not an assignment or a function' }]);
  const gates = extractBindings(['# >>> harness:gates [B]', 'gate env always \\', '  "run $LOCAL"', '# <<< harness:gates'].join('\n'), { kind: 'sh' });
  assert.deepStrictEqual(gates.unparsed, [{ name: 'gates', line: 2, source: 'gate env always \\\n  "run $LOCAL"', error: 'a gate line with an expansion outside single quotes', rule: 'scanner' }]);
});

test('B-3: an entry drops only a whole comment-only tail; a line with code after a comment stays', async () => {
  const { extractBindings } = await load('extract.mjs');
  const comma = ['export const marker = 1', " /* owner note */ , REGISTRY = 'docs/custom-registry.md';"];
  const x = extractBindings(block(...comma), { kind: 'js', module: 'session-resume' });
  const marker = x.unparsed.find((u) => u.name === 'marker');
  assert.strictEqual(marker.source, comma.join('\n'), 'the marker source holds both lines');
  assert.deepStrictEqual(x.unparsed.filter((u) => u.name === 'REGISTRY').map((u) => [u.line, u.error, u.rule]), [[3, 'declared in the same const as marker', 'scanner']]);

  const tpl = ['function helper(o) { return #x in o; }', "/* owner note */ export const REGISTRY = 'docs/custom-registry.md';"];
  const t = extractBindings(block(...tpl), { kind: 'js', module: 'session-resume' });
  assert.ok(t.lines.length >= 1, JSON.stringify(t.lines));
  for (const l of t.lines) assert.strictEqual(l.source, tpl.join('\n'), 'the nameless source keeps both lines');
  assert.deepStrictEqual(t.unparsed.map((u) => [u.name, u.line, u.error]), [['REGISTRY', 3, 'joined to a function statement']]);

  const decl = "export const REGISTRY = 'docs/custom-registry.md';";
  const c = extractBindings(block(decl, '/**', ' * an owner note', ' */', '// and a line comment', ''), { kind: 'js', module: 'session-resume' });
  assert.deepStrictEqual([c.values, c.unparsed, c.lines], [{ REGISTRY: 'docs/custom-registry.md' }, [], []]);
  assert.deepStrictEqual(c.tokens.accepted, [{ name: 'REGISTRY', line: 2, source: decl }], 'a whole block comment after an entry is dropped');
});

test('DEC-72, DEC-73: the token facts of one text: counts over the token text, and the escape test', async () => {
  const { extractBindings, countName } = await load('extract.mjs');
  const BS = String.fromCharCode(92);
  const E = String.fromCharCode(0xe9);
  const text = [
    '// [M] mechanism. [B] binding: SHOP_DIR below, the header prose is no token text.',
    "export const MECH_ONLY = 'SHOP_DIR outside every region';",
    '// ---- [B] project bindings',
    `export const SHOP_DIR = 'caf${BS}u00e9/shop'; // the SHOP_DIR`,
    'export const lower = SHOP_DIR;',
    '// ---- end [B]',
    "const KEEP = 1; // [B] keep $x_1 KEEP",
  ].join('\n');
  const x = extractBindings(text, { kind: 'js' });
  assert.deepStrictEqual(x.values, { SHOP_DIR: `caf${E}/shop`, lower: `caf${E}/shop`, KEEP: 1 });
  assert.deepStrictEqual(x.tokens.lines.map((l) => l.line), [3, 4, 5, 6, 7]);
  assert.deepStrictEqual(x.tokens.counts, { B: 3, KEEP: 2, SHOP_DIR: 3, lower: 1 }, 'UPPER_SNAKE runs and the text\'s own names; never `x_1` or a header word');
  assert.deepStrictEqual(Object.keys(x.tokens.counts), ['B', 'KEEP', 'SHOP_DIR', 'lower'], 'byte order');
  assert.strictEqual(x.tokens.escape, false, 'an escape inside an accepted entry is no identifier escape');
  assert.strictEqual(x.tokens.escapeAt, null);
  assert.strictEqual(countName('SHOP_DIR', x.tokens.lines.map((l) => l.text).join('\n')), 3);
  assert.strictEqual(countName('$x', 'a$x $x b$x $x1 $x'), 2);

  const esc = extractBindings(text.replace('// ---- end [B]', `// see ${BS}x41\n// ---- end [B]`), { kind: 'js' });
  assert.strictEqual(esc.tokens.escape, true);
  assert.deepStrictEqual(esc.tokens.escapeAt, { line: 6, text: `// see ${BS}x41` });
  assert.strictEqual(extractBindings(`X='${BS}u0041' # [B] x\n`, { kind: 'sh' }).tokens.escape, false, 'escape is a js test');
});

test('DEC-72: build-history stores what extract gives as counts and escape', async () => {
  const { buildHistory } = await load('build-history.mjs');
  const { extractBindings, kindOf } = await load('extract.mjs');
  const builtFrom = builtFromHere();
  if (!builtFrom) return;
  const { history, texts } = buildHistory({ repo: ROOT, from: builtFrom });
  const [key, text] = [...texts].find(([k]) => k.startsWith('templates/session-resume.mjs\0'));
  const [rel, sha] = key.split('\0');
  const x = extractBindings(text, { kind: kindOf(rel) });
  assert.deepStrictEqual(history.templates[rel][sha].counts, x.tokens.counts);
  assert.strictEqual(history.templates[rel][sha].escape, x.tokens.escape);
  assert.ok(Object.keys(x.tokens.counts).includes('REGISTRY'), JSON.stringify(x.tokens.counts));
});

test('toCarried: RegExp -> {re, flags}, deep; other values as they are', async () => {
  const { toCarried } = await load('extract.mjs');
  assert.deepStrictEqual(toCarried(/a\/b/gi), { re: 'a\\/b', flags: 'gi' });
  assert.deepStrictEqual(toCarried({ shop: [/x/, { y: /z/m }], n: 1, s: 's', none: null }),
    { shop: [{ re: 'x', flags: '' }, { y: { re: 'z', flags: 'm' } }], n: 1, s: 's', none: null });
});

test('shell form 1 and 2: NAME=value with a trailing [B], and a # [B] comment run then NAME=value', async () => {
  const { extractBindings, findRegions } = await load('extract.mjs');
  const text = [
    '#!/bin/sh',
    '# shop guard. [M] the logic below. [B] REGISTRY and MAINLINE: re-derive them.',
    '# [B] binding, re-derived per project: header prose, not a region',
    '',
    'REGISTRY=".claude/registry.md"   # [B] the lock file',
    "ID_PATTERN='[A-Z]+-[0-9]+'  # [B] the id shape",
    'MAINLINE=main # [B] the mainline',
    'ESCAPED="a \\"b\\" \\$c" # [B] escapes resolved',
    'EMPTY= # [B] empty',
    '',
    '# [B] the ledger directory',
    '# (more prose)',
    "LEDGER='docs/it'\\''s ledger'",
    '# [B] an expansion is unparsed',
    'HOME_DIR="$HOME/shop"',
    'PLAIN=1',
  ].join('\n');
  assert.deepStrictEqual(findRegions(text, 'sh').map((r) => [r.start, r.end, r.form]),
    [[4, 4, 'line'], [5, 5, 'line'], [6, 6, 'line'], [7, 7, 'line'], [8, 8, 'line'], [10, 12, 'comment'], [13, 14, 'comment']]);
  const x = extractBindings(text, { kind: 'sh' });
  assert.deepStrictEqual(x.values, {
    REGISTRY: '.claude/registry.md', ID_PATTERN: '[A-Z]+-[0-9]+', MAINLINE: 'main', ESCAPED: 'a "b" $c', EMPTY: '', LEDGER: "docs/it's ledger",
  });
  assert.deepStrictEqual(x.unparsed.map((u) => [u.name, u.line]), [['HOME_DIR', 15]]);
  assert.deepStrictEqual(x.stray, []);
});

test('shell: a quoted value or a gate line may span lines; a backslash-newline joins them', async () => {
  const { extractBindings } = await load('extract.mjs');
  const text = [
    '# [B] extra cache-key input, over two lines',
    "KEY_EXTRA='shop --version",
    "cat ledger.lock'",
    'NEXT=1',
    '# >>> harness:gates [B]',
    "gate build full 'npm run build &&",
    "  npm run check'",
    "gate lint always \\",
    "  'npm run lint'",
    'LOCAL=x',
    "gate env always \"run $LOCAL\"",
    '# <<< harness:gates',
  ].join('\n');
  const x = extractBindings(text, { kind: 'sh' });
  assert.deepStrictEqual(x.regions.map((r) => [r.start, r.end, r.form]), [[0, 2, 'comment'], [4, 11, 'gates']]);
  assert.deepStrictEqual(x.values, { KEY_EXTRA: 'shop --version\ncat ledger.lock' });
  assert.deepStrictEqual(x.gates, [
    { name: 'build', mode: 'full', cmd: 'npm run build &&\n  npm run check' },
    { name: 'lint', mode: 'always', cmd: 'npm run lint' },
  ]);
  assert.deepStrictEqual(x.unparsed.map((u) => [u.name, u.line, u.error]), [
    ['gates', 10, 'an assignment inside the gates block'],
    ['gates', 11, 'a gate line with an expansion outside single quotes'],
  ]);
});

test('shell form 3: the gate lines between the harness:gates markers, in order, with shell quoting', async () => {
  const { extractBindings } = await load('extract.mjs');
  const text = [
    "# >>> harness:gates [B] - one line per gate: gate <name> <always|full|paths> '<command>'",
    "# gate lint always 'npm run lint'",
    "gate typecheck always 'npm run -s typecheck'",
    'gate build full "npm run build \\"--prod\\""',
    "gate_counted test always '^COUNTED vitest [1-9][0-9]* passed' 'node scripts/run-counted.mjs -- npx vitest run'",
    "gate quoted paths 'echo '\\''shop'\\'' ledger' # a trailing comment",
    'gate bad always',
    '# <<< harness:gates',
  ].join('\n');
  const x = extractBindings(text, { kind: 'sh' });
  assert.deepStrictEqual(x.gates, [
    { name: 'typecheck', mode: 'always', cmd: 'npm run -s typecheck' },
    { name: 'build', mode: 'full', cmd: 'npm run build "--prod"' },
    { name: 'test', mode: 'always', cmd: 'node scripts/run-counted.mjs -- npx vitest run', counted: '^COUNTED vitest [1-9][0-9]* passed' },
    { name: 'quoted', mode: 'paths', cmd: "echo 'shop' ledger" },
  ]);
  assert.deepStrictEqual(x.unparsed.map((u) => [u.name, u.line]), [['gates', 7]]);
  assert.deepStrictEqual(extractBindings('# >>> harness:gates [B]\n# gate x always \'y\'\n# <<< harness:gates\n', { kind: 'sh' }).gates, []);
  assert.strictEqual(extractBindings('X=1\n', { kind: 'sh' }).gates, null);
});

test('shell form 4: the unit-stack block, its assignments and each function body as a string', async () => {
  const { extractBindings } = await load('extract.mjs');
  const text = [
    'STATE=.unit-stack.env',
    '# >>> unit-stack [B] - the slot range',
    'REGISTRY=.claude/registry.md # the registry',
    'SLOTS="1 2 3"',
    'slot_vars() {',
    '  UNIT_SLOT=$1',
    '  UNIT_PROJECT="shop-u$1"',
    '}',
    '# start the stack',
    'stack_up() {',
    '  docker compose -p "$UNIT_PROJECT" up -d',
    '}',
    'stack_serves() { :; }',
    '# <<< unit-stack',
  ].join('\n');
  const x = extractBindings(text, { kind: 'sh' });
  assert.deepStrictEqual(x.regions, [{ start: 1, end: 13, form: 'unit-stack' }]);
  assert.deepStrictEqual(x.values, {
    REGISTRY: '.claude/registry.md',
    SLOTS: '1 2 3',
    slot_vars: '  UNIT_SLOT=$1\n  UNIT_PROJECT="shop-u$1"',
    stack_up: '  docker compose -p "$UNIT_PROJECT" up -d',
    stack_serves: ':;',
  });
  assert.deepStrictEqual(x.functions, {}, 'a shell function is a carried string, not a function binding');
  assert.deepStrictEqual(x.unparsed, []);
});

test('maskedText and maskedSha: equal when only [B] regions differ, different when a mechanism line changes', async () => {
  const { maskedSha, maskedText } = await load('extract.mjs');
  const a = "const A = 1;\n// ---- [B] project bindings\nexport const SHOP = 'shop';\n// ---- end [B]\nexport const X = 'x'; // [B] x\nrun();\n";
  const b = "const A = 1;\r\n// ---- [B] project bindings\r\nexport const SHOP = 'ledger';\r\nexport const MORE = 2;\r\n// ---- end [B]\r\nexport const X = 'y'; // [B] x\r\nrun();\r\n";
  assert.strictEqual(maskedText(a, 'js'), 'const A = 1;\n@@B@@\n@@B@@\nrun();\n');
  assert.strictEqual(maskedSha(a, 'js'), maskedSha(b, 'js'));
  assert.notStrictEqual(maskedSha(a, 'js'), maskedSha(a.replace('run();', 'run(1);'), 'js'));
  const s1 = "X=1 # [B] x\n# >>> harness:gates [B]\ngate a always 'b'\n# <<< harness:gates\nmain\n";
  const s2 = "X=2 # [B] x\n# >>> harness:gates [B]\ngate c full 'd'\ngate e full 'f'\n# <<< harness:gates\nmain\n";
  assert.strictEqual(maskedSha(s1, 'sh'), maskedSha(s2, 'sh'));
  assert.notStrictEqual(maskedSha(s1, 'sh'), maskedSha(s1.replace('main', 'mainline'), 'sh'));
});

test('maskedSha: the install-time generation date stamp reads as the template placeholder', async () => {
  const { maskedSha, maskedText } = await load('extract.mjs');
  const template = "// harness-bootstrap shop hook (generated YYYY-MM-DD). [M] mechanism.\nconst A = 1; // [B] a\nrun();\n";
  const install = "// harness-bootstrap shop hook (generated 2026-11-20). [M] mechanism.\nconst A = 2; // [B] a\nrun();\n";
  assert.strictEqual(maskedSha(install, 'js'), maskedSha(template, 'js'));
  assert.strictEqual(maskedText(install, 'js').split('\n')[0], '// harness-bootstrap shop hook (generated YYYY-MM-DD). [M] mechanism.');
  assert.notStrictEqual(maskedSha(install.replace('run();', 'run(2);'), 'js'), maskedSha(template, 'js'));
  const sh = '#!/bin/sh\n# harness-bootstrap ledger guard (generated 2026-01-02).\nX=1 # [B] x\n';
  assert.strictEqual(maskedSha(sh, 'sh'), maskedSha(sh.replace('2026-01-02', 'YYYY-MM-DD'), 'sh'));
});

test('every current template with [B] extracts with no stray marker and nothing unparsed', async () => {
  const { extractBindings, kindOf } = await load('extract.mjs');
  const templates = currentTemplates(kindOf);
  assert.ok(templates.length >= 30, `found ${templates.length} templates`);
  let regions = 0;
  for (const t of templates) {
    if (!t.kind) {
      assert.ok(NOT_READ[t.rel], `${t.rel} is neither read nor listed in NOT_READ`);
      continue;
    }
    const x = extractBindings(t.text, { kind: t.kind });
    assert.deepStrictEqual(x.stray, [], `${t.rel}: stray [B] markers`);
    const unexpected = x.unparsed.filter((u) => !UNPARSED_BY_DESIGN[`${t.rel}:${u.name}`]);
    assert.deepStrictEqual(unexpected, [], `${t.rel}: unparsed`);
    regions += x.regions.length;
  }
  assert.ok(regions >= 60, `only ${regions} regions found`);
  const guard = extractBindings(fs.readFileSync(path.join(SKILL, 'templates', 'command-guard.mjs'), 'utf8'), { kind: 'js' });
  assert.deepStrictEqual(guard.values.EXTRA_RULES, [], 'an empty rule list is a value');
  const due = extractBindings(fs.readFileSync(path.join(SKILL, 'templates', 'scripts', 'lib', 'harness-due-core.mjs'), 'utf8'), { kind: 'js' });
  assert.strictEqual(typeof due.values.PHASE_OF.re, 'string', 'a regex lands as {re, flags}');
  const docs = extractBindings(fs.readFileSync(path.join(SKILL, 'templates', 'scripts', 'check-agent-docs.mjs'), 'utf8'), { kind: 'js' });
  assert.deepStrictEqual(docs.regions.map((r) => r.form), ['block-open']);
  assert.strictEqual(docs.values.CONFIG.rulesDir, '.claude/rules');
});

test('strictB refuses nothing in any [B] region the runtime ships (runtime/ and templates/, test files left out)', async () => {
  const { findRegions } = await load('extract.mjs');
  const { strictB } = await import(pathToFileURL(path.join(SKILL, 'runtime', 'replay', 'strict-b.mjs')).href);
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true })
    .flatMap((d) => (d.name === 'node_modules' ? [] : d.isDirectory() ? walk(path.join(dir, d.name)) : [path.join(dir, d.name)]));
  const files = ['runtime', 'templates'].flatMap((d) => walk(path.join(SKILL, d)))
    .filter((f) => /\.(mjs|cjs|js)$/.test(f) && !/\.test\./.test(path.basename(f)))
    .map((f) => ({ rel: path.relative(SKILL, f).split(path.sep).join('/'), text: fs.readFileSync(f, 'utf8') }))
    .filter((t) => t.text.includes('[B]'))
    .sort((a, b) => (a.rel < b.rel ? -1 : 1));
  let entries = 0;
  const refused = [];
  for (const t of files) {
    const read = strictB(t.text, findRegions(t.text, 'js'));
    entries += read.length;
    for (const e of read) if (!e.ok) refused.push(`${t.rel}:${e.line} ${e.name} ${e.why}`);
  }
  assert.deepStrictEqual(refused, [], 'a [B] value migrate reads through strictB would read as nothing');
  assert.ok(files.length >= 40, `only ${files.length} files with [B] read`);
  assert.ok(entries >= 110, `only ${entries} entries read`);
});

// DEC-93: the vm timeout is wall-clock. On a loaded server host 100 ms fired on plain strings, so one run
// refused a value another read, and migrate blocked on a different name each run. The grammar admits no loop.
test('DEC-93: strictB evaluates under a backstop a loaded host cannot reach, and a plain value reads', async () => {
  const { findRegions } = await load('extract.mjs');
  const { EVAL_MS, strictB } = await import(pathToFileURL(path.join(SKILL, 'runtime', 'replay', 'strict-b.mjs')).href);
  assert.ok(EVAL_MS >= 5000, `EVAL_MS ${EVAL_MS}: a host stall must not refuse a literal`);
  const big = `[${Array.from({ length: 20000 }, (_, i) => `'p${i}'`).join(', ')}]`;
  const text = `// ---- [B] project bindings\nexport const FOLLOW_UPS = 'docs/follow-ups.md';\nexport const BIG = ${big};\n// ---- end [B]\n`;
  const read = strictB(text, findRegions(text, 'js'));
  assert.deepStrictEqual(read.map((e) => [e.name, e.ok, e.why || null]), [['FOLLOW_UPS', true, null], ['BIG', true, null]]);
});

test('history.json is current: a rebuild from its builtFrom gives the same bytes, and builtFrom is in HEAD', async () => {
  const builtFrom = builtFromHere();
  if (!builtFrom) return;
  assert.notStrictEqual(git('merge-base', '--is-ancestor', builtFrom, 'HEAD'), null, `builtFrom ${builtFrom} is not an ancestor of HEAD`);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-migrate-history-'));
  try {
    const out = path.join(dir, 'history.json');
    const r = spawnSync(process.execPath, [path.join(MIGRATE, 'build-history.mjs'), '--out', out], {
      env: cleanEnv(), encoding: 'utf8', timeout: 120000,
    });
    assert.strictEqual(r.status, 0, r.stderr);
    assert.ok(fs.readFileSync(out).equals(fs.readFileSync(path.join(MIGRATE, 'history.json'))), `history.json differs from a rebuild from ${builtFrom.slice(0, 12)}: run node skills/harness-bootstrap/runtime/migrate/build-history.mjs`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('history.json: ASCII, under 300 KB, no template text, a sha256 per function binding', () => {
  const bytes = fs.readFileSync(path.join(MIGRATE, 'history.json'));
  assert.ok(bytes.length < 300 * 1024, `${bytes.length} bytes`);
  assert.ok(!bytes.some((b) => b > 0x7f), 'non-ASCII byte');
  const history = JSON.parse(bytes.toString('utf8'));
  assert.strictEqual(history.schema, 1);
  assert.deepStrictEqual(Object.keys(history), ['schema', 'builtFrom', 'grants', 'templates']);
  assert.match(history.builtFrom, /^[0-9a-f]{40}$/);
  const shas = bytes.toString('utf8').replace(/"[0-9a-f]{64}"/g, '').match(/\b[0-9a-f]{40}\b/g) || [];
  assert.deepStrictEqual(shas, [history.builtFrom], 'builtFrom is the one commit sha in history.json');
  for (const byPath of Object.values(history.templates)) {
    for (const e of Object.values(byPath)) {
      assert.deepStrictEqual(Object.keys(e), ['defaults', 'functions', 'gates', 'maskedSha', 'unparsed', 'first', 'counts', 'escape']);
      assert.ok(e.counts !== null && typeof e.counts === 'object' && !Array.isArray(e.counts), 'counts is an object');
      const keys = Object.keys(e.counts);
      assert.deepStrictEqual(keys, [...keys].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)), 'counts keys in byte order');
      for (const k of keys) assert.ok(Number.isInteger(e.counts[k]) && e.counts[k] > 0, `counts.${k} ${e.counts[k]}`);
      assert.strictEqual(typeof e.escape, 'boolean');
      for (const h of Object.values(e.functions)) assert.match(h, /^[0-9a-f]{64}$/);
      assert.match(e.maskedSha, /^[0-9a-f]{64}$/);
      assert.ok(Number.isInteger(e.first) && e.first >= 1, `first ${e.first}`);
    }
  }
  assert.ok(Object.values(history.templates['templates/command-guard.mjs']).some((e) => e.defaults.EXTRA_RULES), 'a rule list default is kept');
});

test('lookup finds each template at builtFrom by its own sha256, with its masked sha and defaults', async () => {
  const { extractBindings, kindOf, maskedSha } = await load('extract.mjs');
  const { loadHistory, lookup } = await load('history.mjs');
  const history = loadHistory();
  const builtFrom = builtFromHere();
  if (!builtFrom) return;
  const templates = templatesAt(builtFrom, kindOf);
  assert.ok(templates.length >= 30, `${templates.length} templates with [B] at builtFrom`);
  for (const t of templates) {
    if (!t.kind) {
      assert.strictEqual(lookup(history, t.rel, sha256(t.text)), null);
      continue;
    }
    const entry = lookup(history, t.rel, sha256(t.text));
    assert.ok(entry, `${t.rel}: no history entry for its sha256`);
    assert.strictEqual(entry.maskedSha, maskedSha(t.text, t.kind), t.rel);
    assert.deepStrictEqual(entry.defaults, JSON.parse(JSON.stringify(extractBindings(t.text, { kind: t.kind }).values)), t.rel);
  }
  assert.strictEqual(lookup(history, 'templates/run-gates.sh', '0'.repeat(64)), null);
  assert.strictEqual(lookup(history, 'templates/none.mjs', '0'.repeat(64)), null);
});

test('normalizeGrant and grantOf: one form for a grant line; prose and placeholders are no grant', async () => {
  const { normalizeGrant, grantOf, loadHistory } = await load('history.mjs');
  const dot = String.fromCharCode(0xb7);
  assert.strictEqual(normalizeGrant(`Grant: merge when green ${dot} push after merge;  recommendation,ledger`),
    'Grant: merge when green . push after merge . recommendation . ledger');
  assert.strictEqual(normalizeGrant(`\`Grant: merge clean Full ${dot} push after merge\`.`), 'Grant: merge clean Full . push after merge');
  assert.strictEqual(grantOf('Grant: <a kickoff narrowing of the standing grant>'), null);
  assert.strictEqual(grantOf('`Grant:` line covers it, for that run only'), null);
  assert.strictEqual(grantOf('its `Grant:` and `Stop:` lines'), null);
  assert.strictEqual(grantOf(`  Grant: merge when green ${dot} push after merge`), 'Grant: merge when green . push after merge');
  const history = loadHistory();
  const texts = history.grants.map((g) => g.text);
  for (const g of history.grants) {
    assert.deepStrictEqual(Object.keys(g), ['text', 'first', 'removed']);
    assert.ok(/^Grant: [ -~]+$/.test(g.text), g.text);
  }
  const standing = 'Grant: merge when green . push after merge . recommendation on reversible cards';
  const kickoff = 'Grant: merge clean Full . push after merge . recommendation on reversible P cards';
  assert.deepStrictEqual(history.grants.find((g) => g.text === standing), { text: standing, first: 10, removed: null }, texts.join('\n'));
  assert.deepStrictEqual(history.grants.find((g) => g.text === kickoff), { text: kickoff, first: 8, removed: 10 }, texts.join('\n'));
});

test('grantsPresentIn: a grant is present in [first, removed - 1]', async () => {
  const { grantsPresentIn, loadHistory } = await load('history.mjs');
  const h = { grants: [{ text: 'a', first: 8, removed: 10 }, { text: 'b', first: 10, removed: null }, { text: 'c', first: 3, removed: 4 }] };
  assert.deepStrictEqual(grantsPresentIn(h, 10, 13), ['b']);
  assert.deepStrictEqual(grantsPresentIn(h, 8, 9), ['a']);
  assert.deepStrictEqual(grantsPresentIn(h, 9, 10), ['a', 'b']);
  assert.deepStrictEqual(grantsPresentIn(h, 3, 3), ['c']);
  assert.deepStrictEqual(grantsPresentIn(h, 4, 7), []);
  assert.deepStrictEqual(grantsPresentIn(h, 99, 120), ['b']);
  const real = grantsPresentIn(loadHistory(), 10, 13);
  assert.ok(real.includes('Grant: merge when green . push after merge . recommendation on reversible cards'), real.join('\n'));
  assert.ok(!real.some((t) => t.includes('reversible P cards')), 'the v8/v9 kickoff example is never rewritten');
});

test('matchMasked: the entries of a template whose masked text has the given sha', async () => {
  const { maskedSha } = await load('extract.mjs');
  const { loadHistory, matchMasked } = await load('history.mjs');
  const h = { templates: { 'templates/x.mjs': { s1: { maskedSha: 'm' }, s2: { maskedSha: 'n' }, s0: { maskedSha: 'm' } } } };
  assert.deepStrictEqual(matchMasked(h, 'templates/x.mjs', 'm'), ['s0', 's1']);
  assert.deepStrictEqual(matchMasked(h, 'templates/x.mjs', 'z'), []);
  assert.deepStrictEqual(matchMasked(h, 'templates/none.mjs', 'm'), []);
  const history = loadHistory();
  const builtFrom = builtFromHere();
  if (!builtFrom) return;
  const text = git('show', `${builtFrom}:skills/harness-bootstrap/templates/context-budget.mjs`);
  const install = text.replace(/generated YYYY-MM-DD/, 'generated 2026-11-20').replace(/220_000\); \/\/ \[B\]/, '180_000); // [B]');
  assert.notStrictEqual(install, text);
  assert.ok(matchMasked(history, 'templates/context-budget.mjs', maskedSha(install, 'js')).includes(sha256(text)),
    'an install with its own binding and date matches its template by the masked text');
});

test('extractBindings Q (DEC-85): a const inside a function or arrow body of a [B] entry is no binding; a further top-level declarator still is', async () => {
  const { extractBindings } = await load('extract.mjs');
  const body = [
    '// [B] rules',
    "export const EXTRA_RULES = [{ name: 'x', test: ({ argv }) => { const at = argv.indexOf('-f'); return at > 0; }, reason: 'y' }];",
    '',
  ].join('\n');
  const q = extractBindings(body, { kind: 'js', module: 'command-guard' });
  assert.deepStrictEqual(q.unparsed.map((u) => [u.name, u.error, u.rule]), [['EXTRA_RULES', 'holds a function', 'strictB']]);
  const joined = ['// [B] a', 'export const A = 1, B = [(x) => { const C = 2; return C + x; }], D = f();', ''].join('\n');
  const j = extractBindings(joined, { kind: 'js', module: 'm' });
  assert.deepStrictEqual(j.unparsed.map((u) => [u.name, u.error, u.rule]), [
    ['A', 'holds a function', 'strictB'],
    ['B', 'declared in the same const as A', 'scanner'],
    ['D', 'declared in the same const as A', 'scanner'],
  ]);
});

test('extractBindings R (DEC-85): a [B] comment above helper code is read at the declaration of a NAME in `known`, unless its first declaration is in `keep`', async () => {
  const { extractBindings } = await load('extract.mjs');
  const text = [
    '// header',
    '',
    '// [B] Project rules',
    "const H = new Set(['x']);",
    'function h(a) { return H.has(a[0]); }',
    "export const EXTRA_RULES = [{ name: 'r', test: ({ argv }) => h(argv), reason: 'x' }];",
    '',
  ].join('\n');
  const known = new Set(['EXTRA_RULES']);
  const before = extractBindings(text, { kind: 'js', module: 'command-guard' });
  assert.deepStrictEqual(before.unparsed.map((u) => u.name), ['H'], 'without known: the helper is read as the binding');
  const r = extractBindings(text, { kind: 'js', module: 'command-guard', known });
  assert.deepStrictEqual(r.regions, [{ start: 5, end: 5, form: 'comment', marker: 2 }]);
  assert.deepStrictEqual(r.unparsed.map((u) => [u.name, u.line, u.error]), [['EXTRA_RULES', 6, 'holds a function']]);
  assert.deepStrictEqual(r.stray, []);
  // a binding some version declared (retired in v14) keeps its marker
  const kept = extractBindings(text, { kind: 'js', module: 'command-guard', known, keep: new Set(['H']) });
  assert.deepStrictEqual(kept.unparsed.map((u) => u.name), ['H']);
  // the search stops at the next marker: a NAME under its own marker is that marker's
  const two = text.replace('export const EXTRA_RULES', '// [B] more\nexport const EXTRA_RULES');
  const t = extractBindings(two, { kind: 'js', module: 'command-guard', known });
  assert.deepStrictEqual(t.regions.map((x) => [x.start, x.form, x.marker]), [[2, 'comment', undefined], [5, 'comment', undefined]]);
});

test('extractBindings R (DEC-85 review A-1): the declaration search reads tokens, so a NAME in a comment, a template or a nested body is no binding; one declared outside every [B] block is refused', async () => {
  const { extractBindings } = await load('extract.mjs');
  const known = new Set(['EXTRA_RULES', 'MAINLINE']);
  const real = "export const EXTRA_RULES = [{ name: 'r', test: ({ argv }) => h(argv), reason: 'x' }];";
  const shapes = {
    blockComment: ['// head', '', '// [B] Project rules', "const H = new Set(['x']);", '/*', 'const EXTRA_RULES = [];', '*/', 'function h(a) { return H.has(a[0]); }', real, ''],
    template: ['// head', '', '// [B] Project rules', 'const HELP = `', 'const EXTRA_RULES = [];', '`;', 'function h(a) { return a; }', real, ''],
    nested: ['// head', '', '// [B] Project rules', 'const H = 1;', 'function h(a) {', 'const EXTRA_RULES = [];', 'return a;', '}', real, ''],
  };
  for (const [k, lines] of Object.entries(shapes)) {
    const r = extractBindings(lines.join('\n'), { kind: 'js', module: 'command-guard', known, keep: new Set() });
    assert.deepStrictEqual(r.unparsed.map((u) => [u.name, u.line, u.error]), [['EXTRA_RULES', lines.indexOf(real) + 1, 'holds a function']], k);
  }
  // a kept NAME declared at the top level outside every [B] block: refused, never carried or defaulted
  const out = ['// head', "const MAINLINE = 'trunk';", 'function f() { const EXTRA_RULES = []; return EXTRA_RULES; }', ''].join('\n');
  const o = extractBindings(out, { kind: 'js', module: 'command-guard', known, keep: new Set(['MAINLINE', 'EXTRA_RULES']) });
  assert.deepStrictEqual(o.values, {});
  assert.deepStrictEqual(o.unparsed.map((u) => [u.name, u.line, u.error, u.refused]), [['MAINLINE', 2, 'declared outside a [B] block', true]]);
  // a NAME no version kept is not read there
  const free = extractBindings(out, { kind: 'js', module: 'command-guard', known, keep: new Set() });
  assert.deepStrictEqual(free.unparsed, []);
});
