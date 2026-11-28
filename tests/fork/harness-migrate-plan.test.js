/**
 * Tests for skills/harness-bootstrap/runtime/migrate (biji-dev/ecc-js): the manifest reader (manifest.mjs),
 * the bindings plan (bindings-plan.mjs) and the dry-run report (report.mjs). Each case builds a small
 * install in a temp dir from the v12 templates (`git show fd630910:...`, read-only), with a manifest whose
 * templateSha256 is each template text's sha256. Values bound here are far from any template default.
 */

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { pathToFileURL } = require('url');
const { test, after } = require('node:test');

const ROOT = path.join(__dirname, '..', '..');
const SKILL = path.join(ROOT, 'skills', 'harness-bootstrap');
const MIGRATE = path.join(SKILL, 'runtime', 'migrate');
const COMMIT = 'fd630910';

const load = (name) => import(pathToFileURL(path.join(MIGRATE, name)).href);
const sha256 = (text) => crypto.createHash('sha256').update(String(text).replace(/\r\n/g, '\n')).digest('hex');

// Where each template sits in the install.
const DEST = {
  'templates/session-resume.mjs': '.claude/hooks/session-resume.mjs',
  'templates/harness-guard.sh': '.githooks/pre-commit',
  'templates/run-gates.sh': 'scripts/run-gates.sh',
  'templates/scripts/lib/unit-step-core.mjs': 'scripts/lib/unit-step-core.mjs',
};
// Not in the base install; a case adds it as an extra copy.
const CMD_GUARD = 'templates/command-guard.mjs';
const DUE = 'templates/scripts/lib/harness-due-core.mjs';
const STACK = 'templates/unit-stack.sh';
const MODELS = 'templates/harness-models.json';
const ID_DEFAULT ="ID_PATTERN='[A-Z][A-Z0-9]*(-[A-Z][A-Z0-9]*)*-[0-9]+[A-Za-z]?'";

// DEC-12, the loader's aliases.
const LEDGER = { 'run-sources': 'dirs.codexLedger', 'codex-run': 'dirs.codexLedger', 'codex-run-core': 'dirs.codexLedger', 'claude-run': 'dirs.claudeLedger', 'claude-run-core': 'dirs.claudeLedger' };
const ALIAS = {
  MAIN: 'mainline', MAINLINE: 'mainline', REGISTRY: 'registry', ID_PATTERN: 'idPattern',
  STATE_DIR: 'dirs.state', STEPS_DIR: 'dirs.steps', PLANS_DIR: 'dirs.plans',
  LOG: 'log.file', FOLLOW_UPS: 'log.followUps', NOTES: 'log.notes',
  CRITICAL: 'paths.critical', RECORDS: 'paths.records', PRODUCT_PATHS: 'paths.product', SCOPED_PATHS: 'paths.scoped',
};
const aliasOf = (module, name) => (name === 'LEDGER_DIR' ? LEDGER[module] || null : ALIAS[name] || null);

function cleanEnv() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key];
  return env;
}

function git(...args) {
  const r = spawnSync('git', ['-C', ROOT, ...args], { env: cleanEnv(), encoding: 'utf8' });
  return r.status === 0 ? r.stdout : null;
}

// The four template texts at COMMIT, or null after one skip line (a shallow clone, or the commit missing).
let cached;
function templates() {
  if (cached !== undefined) return cached;
  if (git('rev-parse', '--is-shallow-repository')?.trim() !== 'false') {
    console.log('    (skipped: shallow clone)');
    cached = null;
    return cached;
  }
  if (git('cat-file', '-e', `${COMMIT}^{commit}`) === null) {
    console.log(`    (skipped: ${COMMIT} is not in this clone)`);
    cached = null;
    return cached;
  }
  cached = {};
  for (const t of [...Object.keys(DEST), CMD_GUARD, DUE, STACK]) cached[t] = git('show', `${COMMIT}:skills/harness-bootstrap/${t}`);
  return cached;
}

/** Replace `from` with `to`, refusing unless `from` occurs exactly once. */
function once(text, from, to) {
  assert.strictEqual(text.split(from).length - 1, 1, `one occurrence of ${from}`);
  return text.replace(from, () => to);
}

const dirs = [];
after(() => { for (const d of dirs) fs.rmSync(d, { recursive: true, force: true }); });

/**
 * An install in a new temp dir: each template at its DEST, edited by `edit[template]`, plus `extra` copies
 * ({path, template, edit}) and `files` ({path, template, text, sha256?}). `templateSha[template]` overrides
 * the manifest's templateSha256. Returns the install's top.
 */
function makeInstall(tpl, { edit = {}, extra = [], files = [], templateSha = {} } = {}) {
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-migrate-plan-'));
  dirs.push(top);
  const entries = [];
  const put = (p, text) => {
    fs.mkdirSync(path.dirname(path.join(top, p)), { recursive: true });
    fs.writeFileSync(path.join(top, p), text);
  };
  const stamp = (t) => t.replace(/generated YYYY-MM-DD/, 'generated 2026-11-08');
  const copies = [
    ...Object.keys(DEST).map((t) => ({ path: DEST[t], template: t, edit: edit[t] })),
    ...extra,
  ];
  for (const c of copies) {
    const text = (c.edit || ((x) => x))(stamp(tpl[c.template]));
    put(c.path, text);
    entries.push({ path: c.path, kind: 'generated', template: c.template, templateSha256: templateSha[c.template] || sha256(tpl[c.template]), sha256: sha256(text) });
  }
  for (const f of files) {
    put(f.path, f.text);
    entries.push({ path: f.path, kind: 'generated', template: f.template, templateSha256: sha256(f.text), sha256: f.sha256 || sha256(f.text) });
  }
  entries.push({ path: 'AGENTS.md', block: 'policy', kind: 'reviewed' });
  put('AGENTS.md', '# shop\n\n<!-- harness:begin policy -->\nStakes: none.\n<!-- harness:end policy -->\n');
  const manifest = { schema: 1, skill: 'harness-bootstrap', skillVersion: 12, generated: '2026-11-08', entries };
  put('.agents/harness-manifest.json', `${JSON.stringify(manifest, null, 2)}\n`);
  return top;
}

async function plan(top, opts = {}) {
  const { planBindings } = await load('bindings-plan.mjs');
  const { readManifest } = await load('manifest.mjs');
  const { loadHistory } = await load('history.mjs');
  return planBindings({
    top, manifest: readManifest(top).manifest, history: opts.history || loadHistory(), runtimeDir: SKILL, aliasOf,
    host: 'mac', project: 'shop', ...opts,
  });
}

const find = (list, module, name) => list.find((x) => x.module === module && x.name === name);

// A copy of history.json with `fn(entry)` applied to `template`'s entry for the COMMIT text.
async function historyWith(tpl, template, fn) {
  const { loadHistory } = await load('history.mjs');
  const h = JSON.parse(JSON.stringify(loadHistory()));
  const entry = h.templates[template] && h.templates[template][sha256(tpl[template])];
  assert.ok(entry, `history.json holds ${template} at ${COMMIT}`);
  fn(entry);
  return h;
}

test('manifest.mjs: readManifest, fileEntries sorted by path, moduleOf', async () => {
  const { readManifest, fileEntries, moduleOf } = await load('manifest.mjs');
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-migrate-plan-'));
  dirs.push(top);
  assert.strictEqual(readManifest(top), null);
  fs.mkdirSync(path.join(top, '.agents'));
  fs.writeFileSync(path.join(top, '.agents', 'harness-manifest.json'), '{ not json');
  assert.throws(() => readManifest(top), (e) => e.message.includes(path.join(top, '.agents', 'harness-manifest.json')));
  const m = { entries: [
    { path: 'z.sh', template: 'templates/run-gates.sh' }, { path: 'AGENTS.md', block: 'rules', template: 'templates/agents-rules.md' },
    { path: 'a.mjs', template: 'templates/a.mjs' }, { path: 'b.md', kind: 'scaffold' },
  ] };
  fs.writeFileSync(path.join(top, '.agents', 'harness-manifest.json'), JSON.stringify(m));
  assert.deepStrictEqual(readManifest(top).manifest, m);
  assert.deepStrictEqual(fileEntries(m).map((e) => e.path), ['a.mjs', 'z.sh']);
  assert.strictEqual(moduleOf('templates/scripts/lib/unit-step-core.mjs'), 'unit-step-core');
  assert.strictEqual(moduleOf('templates/harness-guard.sh'), 'harness-guard');
  assert.strictEqual(moduleOf('templates/workflows/review.workflow.js'), 'review.workflow');
});

test('a changed binding is carried, with its alias field', async () => {
  const tpl = templates();
  if (!tpl) return;
  const top = makeInstall(tpl, { edit: {
    'templates/harness-guard.sh': (t) => once(t, ID_DEFAULT, "ID_PATTERN='QZX-[0-9][0-9][0-9]'"),
    'templates/scripts/lib/unit-step-core.mjs': (t) => once(t, "export const STEPS_DIR = 'docs/plans';", "export const STEPS_DIR = 'qzx/unit-steps';"),
  } });
  const p = await plan(top);
  const id = find(p.carried, 'harness-guard', 'ID_PATTERN');
  assert.deepStrictEqual([id.value, id.field, id.path], ['QZX-[0-9][0-9][0-9]', 'idPattern', '.githooks/pre-commit']);
  assert.ok(fs.readFileSync(path.join(top, id.path), 'utf8').split('\n')[id.line - 1].startsWith('ID_PATTERN='));
  const steps = find(p.carried, 'unit-step-core', 'STEPS_DIR');
  assert.deepStrictEqual([steps.value, steps.field], ['qzx/unit-steps', 'dirs.steps']);
  assert.strictEqual(p.carried.length, 2, JSON.stringify(p.carried));
  assert.deepStrictEqual(p.harnessJson, { schema: 1, project: 'shop', home: 'mac', runtime: 'current', idPattern: 'QZX-[0-9][0-9][0-9]', dirs: { steps: 'qzx/unit-steps' } });
  assert.deepStrictEqual(p.blocked, []);
  assert.deepStrictEqual(p.localFixes, [], 'the generation date and a [B] edit are no local fix');
});

test('an untouched value is a default; an untouched install carries nothing', async () => {
  const tpl = templates();
  if (!tpl) return;
  const p = await plan(makeInstall(tpl));
  const reg = find(p.defaults, 'session-resume', 'REGISTRY');
  assert.deepStrictEqual([reg.value, reg.reason], ['.claude/registry.md', 'install-time default']);
  assert.deepStrictEqual(p.carried, []);
  assert.deepStrictEqual(p.harnessJson, { schema: 1, project: 'shop', home: 'mac', runtime: 'current' });
  for (const k of ['localFixes', 'unparsed', 'stray', 'conflicts', 'unknownTemplates', 'retired', 'retiredNames', 'edited', 'missing', 'keptExisting', 'blocked', 'handBound', 'unread', 'localLines']) {
    assert.deepStrictEqual(p[k], [], k);
  }
});

test('a value equal to the runtime default is not carried', async () => {
  const tpl = templates();
  if (!tpl) return;
  const { extractBindings } = await load('extract.mjs');
  const now = extractBindings(fs.readFileSync(path.join(SKILL, 'templates', 'harness-guard.sh'), 'utf8'), { kind: 'sh', module: 'harness-guard' });
  const runtimeScope = now.values.SCOPE;
  assert.strictEqual(typeof runtimeScope, 'string');
  assert.match(runtimeScope, /^[a-z]+$/);
  // the install-time default reads as something else, so only the runtime default can match
  const history = await historyWith(tpl, 'templates/harness-guard.sh', (e) => { e.defaults.SCOPE = 'qzx-never-a-default'; });
  const top = makeInstall(tpl, { edit: { 'templates/harness-guard.sh': (t) => once(t, 'SCOPE="repo"', `SCOPE="${runtimeScope}"`) } });
  const p = await plan(top, { history });
  const scope = find(p.defaults, 'harness-guard', 'SCOPE');
  assert.deepStrictEqual([scope.value, scope.reason], [runtimeScope, 'equals the runtime default']);
  assert.strictEqual(find(p.carried, 'harness-guard', 'SCOPE'), undefined);
});

test('a mechanism line edit is a local fix', async () => {
  const tpl = templates();
  if (!tpl) return;
  const top = makeInstall(tpl, { edit: { 'templates/scripts/lib/unit-step-core.mjs': (t) => once(t, 'export const MAX_ROUND = 99;', 'export const MAX_ROUND = 98; // a local fix') } });
  const p = await plan(top);
  assert.deepStrictEqual(p.localFixes, [{ path: 'scripts/lib/unit-step-core.mjs', template: 'templates/scripts/lib/unit-step-core.mjs' }]);
  assert.deepStrictEqual(p.carried, []);
  assert.deepStrictEqual(p.blocked, []);
});

const SR = '.claude/hooks/session-resume.mjs';
const REGISTRY_CWD = { 'templates/session-resume.mjs': (t) => once(t, "export const REGISTRY = '.claude/registry.md';", 'export const REGISTRY = process.cwd();') };
// The line of `top`'s `rel` that starts with `start`: [1-based line, its text].
const lineAt = (top, rel, start) => {
  const ls = fs.readFileSync(path.join(top, rel), 'utf8').split('\n');
  const i = ls.findIndex((l) => l.startsWith(start));
  assert.ok(i >= 0, `${rel}: no line starts with ${start}`);
  return [i + 1, ls[i]];
};
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');

test('an unparsed value v14 reads blocks; existing binds it by hand (DEC-65)', async () => {
  const tpl = templates();
  if (!tpl) return;
  const { formatPlan } = await load('report.mjs');
  const { readManifest } = await load('manifest.mjs');
  const top = makeInstall(tpl, { edit: REGISTRY_CWD });
  const [line, source] = lineAt(top, SR, 'export const REGISTRY = ');
  const p = await plan(top);
  assert.deepStrictEqual(p.unparsed.map((u) => [u.module, u.name, u.path, u.line, u.resolved, u.refused, u.read]), [['session-resume', 'REGISTRY', SR, line, null, true, true]]);
  assert.strictEqual(p.blocked.length, 1);
  assert.match(p.blocked[0], /^bind session-resume\.REGISTRY by hand in \.agents\/harness\.json: the install's code was export const REGISTRY = process\.cwd\(\);/);
  assert.match(p.blocked[0], new RegExp(`^bind session-resume\\.REGISTRY by hand in \\.agents/harness\\.json: the install's code was ${esc(source)} at \\.claude/hooks/session-resume\\.mjs:${line} \\(refused by strictB\\)$`));
  const localfix = 'MIGRATE bindings LOCALFIX .claude/hooks/session-resume.mjs REGISTRY (not a literal value; refused by strictB)';
  const r = formatPlan({ manifest: readManifest(top), bindings: p, files: null });
  assert.strictEqual(r.ready, false);
  assert.ok(r.lines.includes(localfix), r.lines.join('\n'));
  assert.strictEqual(r.lines[r.lines.length - 2], `MIGRATE bindings FAIL ${p.blocked[0]}`);
  assert.strictEqual(r.lines[r.lines.length - 1], `MIGRATE BLOCKED ${p.blocked[0]}`);

  const byExisting = await plan(top, { existing: { registry: 'qzx/registry.md' } });
  assert.deepStrictEqual(byExisting.blocked, []);
  assert.strictEqual(byExisting.unparsed[0].resolved, 'existing');
  assert.strictEqual(byExisting.harnessJson.registry, 'qzx/registry.md');
  assert.deepStrictEqual(byExisting.handBound, [{ module: 'session-resume', name: 'REGISTRY', field: 'registry', default: '.claude/registry.md', path: SR, line, why: 'not a literal value', source }]);
  const ok = formatPlan({ manifest: readManifest(top), bindings: byExisting, files: null });
  assert.ok(ok.lines.includes(localfix), ok.lines.join('\n'));
  assert.ok(ok.lines.includes(`MIGRATE bindings DIFF session-resume.REGISTRY unparsed at .claude/hooks/session-resume.mjs:${line}, resolved by existing`), ok.lines.join('\n'));
  assert.strictEqual(ok.lines[ok.lines.length - 1], 'MIGRATE READY');
});

test('a function binding v14 reads blocks unless existing binds it by hand (DEC-57, DEC-65)', async () => {
  const tpl = templates();
  if (!tpl) return;
  const { formatPlan } = await load('report.mjs');
  const top = makeInstall(tpl, { edit: { 'templates/session-resume.mjs': (t) => once(t, 'export const MAX_BYTES = 4000;', 'export const MAX_BYTES = () => 987654;') } });
  const [line, source] = lineAt(top, SR, 'export const MAX_BYTES = ');
  const p = await plan(top);
  assert.deepStrictEqual(p.unparsed.map((u) => [u.name, u.error, u.read, u.resolved]), [['MAX_BYTES', 'holds a function', true, null]]);
  assert.deepStrictEqual(p.blocked, [`bind session-resume.MAX_BYTES by hand in .agents/harness.json: the install's code was ${source} at ${SR}:${line} (refused by strictB)`]);
  assert.strictEqual(find(p.carried, 'session-resume', 'MAX_BYTES'), undefined);
  assert.strictEqual(p.functions, undefined, 'no function list: no function binding comes out of extract');
  const bound = await plan(top, { existing: { bindings: { 'session-resume': { MAX_BYTES: 987654 } } } });
  assert.deepStrictEqual(bound.blocked, []);
  assert.deepStrictEqual(bound.handBound, [{ module: 'session-resume', name: 'MAX_BYTES', field: 'bindings.session-resume.MAX_BYTES', default: 4000, path: SR, line, why: 'holds a function', source }]);
  const r = formatPlan({ manifest: { entries: [], skillVersion: 12 }, bindings: bound, files: null });
  assert.ok(r.lines.includes(`MIGRATE bindings LOCALFIX ${SR} MAX_BYTES (holds a function; refused by strictB)`), r.lines.join('\n'));
  assert.ok(!r.lines.some((l) => l.endsWith(' function')), r.lines.join('\n'));
  assert.strictEqual(r.lines[r.lines.length - 1], 'MIGRATE READY');

  // command-guard's function rules, as an old install wrote them
  const rules = [
    'export const EXTRA_RULES = [',
    '  {',
    "    name: 'no-db-reset',",
    "    test: ({ argv }) => basename(argv[0] || '') === 'npx' && argv.includes('db-reset'),",
    "    reason: 'a database reset drops the shared dev data: ask the owner to run it',",
    '  },',
    '];',
  ].join('\n');
  const guard = makeInstall(tpl, { extra: [{ path: '.claude/hooks/command-guard.mjs', template: CMD_GUARD, edit: (t) => once(t, 'export const EXTRA_RULES = [];', rules) }] });
  const [gl] = lineAt(guard, '.claude/hooks/command-guard.mjs', 'export const EXTRA_RULES = ');
  const g = await plan(guard);
  assert.deepStrictEqual(g.blocked, [`bind command-guard.EXTRA_RULES by hand in .agents/harness.json: the install's code was ${rules.replace(/\n/g, '\\n').slice(0, 160)}... at .claude/hooks/command-guard.mjs:${gl} (refused by strictB)`]);
  const data = [{ name: 'no-db-reset', re: '(^|[\\s;&|])npx\\s+(\\S+\\s+)*db-reset(\\s|$)', reason: 'a database reset drops the shared dev data: ask the owner to run it' }];
  const gb = await plan(guard, { existing: { schema: 1, bindings: { 'command-guard': { EXTRA_RULES: data } } } });
  assert.deepStrictEqual(gb.blocked, []);
  assert.deepStrictEqual(gb.handBound.map((h) => [h.module, h.name, h.field, h.line, h.why, h.source]), [['command-guard', 'EXTRA_RULES', 'bindings.command-guard.EXTRA_RULES', gl, 'holds a function', rules]]);
  assert.deepStrictEqual(gb.harnessJson.bindings, { 'command-guard': { EXTRA_RULES: data } });
});

test('the rollout shape: an existing that holds only schema and bindings keeps every carried field (DEC-66)', async () => {
  const tpl = templates();
  if (!tpl) return;
  const others = {
    'templates/harness-guard.sh': (t) => once(t, ID_DEFAULT, "ID_PATTERN='QZX-[0-9][0-9][0-9]'"),
    'templates/scripts/lib/unit-step-core.mjs': (t) => once(t, "export const STEPS_DIR = 'docs/plans';", "export const STEPS_DIR = 'qzx/unit-steps';"),
  };
  const plain = await plan(makeInstall(tpl, { edit: others }));
  assert.deepStrictEqual(plain.blocked, []);
  const top = makeInstall(tpl, { edit: { ...others, ...REGISTRY_CWD } });
  const p = await plan(top, { existing: { schema: 1, bindings: { 'session-resume': { REGISTRY: 'x/registry.md' } } } });
  assert.deepStrictEqual(p.blocked, []);
  assert.deepStrictEqual(p.harnessJson, { ...plain.harnessJson, bindings: { 'session-resume': { REGISTRY: 'x/registry.md' } } });
  assert.deepStrictEqual(Object.keys(p.harnessJson).slice(0, 4), ['schema', 'project', 'home', 'runtime']);
  assert.deepStrictEqual(p.handBound.map((h) => [h.module, h.name, h.field]), [['session-resume', 'REGISTRY', 'bindings.session-resume.REGISTRY']]);
});

test('a refused binding v14 does not read never blocks: unread, a LOCALFIX line and a checklist item (DEC-67)', async () => {
  const tpl = templates();
  if (!tpl) return;
  const { formatPlan } = await load('report.mjs');
  const { checklist } = await load('checklist.mjs');
  const top = makeInstall(tpl, { edit: { 'templates/session-resume.mjs': (t) => once(t, "export const MAIN = 'main';", "export const OLD_HELPER = process.cwd(); // [B] an old helper\nexport const MAIN = 'main';") } });
  const [line, source] = lineAt(top, SR, 'export const OLD_HELPER = ');
  const p = await plan(top);
  assert.deepStrictEqual(p.blocked, []);
  assert.deepStrictEqual(p.unparsed.map((u) => [u.name, u.read, u.resolved]), [['OLD_HELPER', false, 'unread']]);
  assert.deepStrictEqual(p.unread, [{ module: 'session-resume', name: 'OLD_HELPER', path: SR, line, why: 'not a literal value', source }]);
  const r = formatPlan({ manifest: { entries: [], skillVersion: 12 }, bindings: p, files: null });
  assert.ok(r.lines.includes(`MIGRATE bindings LOCALFIX ${SR} OLD_HELPER (not a literal value; v14 does not read session-resume.OLD_HELPER; refused by strictB)`), r.lines.join('\n'));
  assert.ok(!r.lines.some((l) => l.includes('OLD_HELPER') && / (DIFF|FAIL) /.test(l)), r.lines.join('\n'));
  assert.strictEqual(r.lines[r.lines.length - 1], 'MIGRATE READY');
  const ls = checklist({ plan: { bindings: p, files: {} }, top, snapshotDir: '/snap', runtimeDir: '/rt' });
  assert.ok(ls.includes(`MIGRATE checklist unread session-resume.OLD_HELPER at ${SR}:${line} (not a literal value): v14 does not read it; re-create it as a project rule, or let v14 stand; name session-resume.OLD_HELPER on the project page`), ls.join('\n'));
  assert.strictEqual(JSON.parse(JSON.stringify(p)).unread[0].source, source, 'the full source survives into the plan as JSON');
});

// ---- E (DEC-80): a [B] function whose whole body is null is the value null; another PHASE_OF function is the page's ----
const DUE_COPY = 'scripts/lib/harness-due-core.mjs';
const PHASE_V12 = 'export const PHASE_OF = /^([A-Za-z]+-?\\d+)[-.]\\w/;';
const dueWith = (from, to) => ({ extra: [{ path: DUE_COPY, template: DUE, edit: (t) => once(t, from, to) }] });

test('E: nullFunction takes a function that returns null and nothing else', async () => {
  const { nullFunction } = await load('bindings-plan.mjs');
  for (const fn of ['() => null', '() => null; // no phases', 'id => (null)', '(a, b) => { return null }', 'function () { return null; }', 'function none(id) { /* off */ return null; };']) {
    assert.strictEqual(nullFunction(`export const PHASE_OF = ${fn}`, 'PHASE_OF'), true, fn);
  }
  for (const fn of ['async () => null', "() => 'null'", '() => null || x', 'function* () { return null; }', '(a = 1) => null', '() => { log(); return null; }', '() => /x/', '() => undefined']) {
    assert.strictEqual(nullFunction(`export const PHASE_OF = ${fn}`, 'PHASE_OF'), false, fn);
  }
  assert.strictEqual(nullFunction('export const OTHER = () => null', 'PHASE_OF'), false, 'another name');
});

test('E: a [B] function whose whole body is null is carried as null where v14 binds the name to null; a name that does not take null still blocks', async () => {
  const tpl = templates();
  if (!tpl) return;
  const { formatPlan } = await load('report.mjs');
  for (const fn of ['() => null; // no phases here', 'function () { return null; };']) {
    const p = await plan(makeInstall(tpl, dueWith(PHASE_V12, `export const PHASE_OF = ${fn}`)));
    assert.deepStrictEqual(p.blocked, [], fn);
    assert.deepStrictEqual(p.unparsed, [], fn);
    assert.strictEqual(p.harnessJson.bindings['harness-due-core'].PHASE_OF, null, fn);
    const r = formatPlan({ manifest: { entries: [], skillVersion: 12 }, bindings: p, files: null });
    assert.ok(r.lines.includes('MIGRATE bindings OK carry harness-due-core.PHASE_OF -> bindings.harness-due-core.PHASE_OF'), r.lines.join('\n'));
    assert.strictEqual(r.lines[r.lines.length - 1], 'MIGRATE READY');
  }
  // OWED_DAYS is a number in v14: null would not take effect, so the function is the hand binding it always was
  const top = makeInstall(tpl, dueWith('export const OWED_DAYS = 3;', 'export const OWED_DAYS = () => null;'));
  const [line, source] = lineAt(top, DUE_COPY, 'export const OWED_DAYS = ');
  const p = await plan(top);
  assert.deepStrictEqual(p.blocked, [`bind harness-due-core.OWED_DAYS by hand in .agents/harness.json: the install's code was ${source} at ${DUE_COPY}:${line} (refused by strictB)`]);
});

test('E: a PHASE_OF function that is not a null body is a page local fix: no blocker, one LOCALFIX line, a checklist item; a hand binding still wins', async () => {
  const tpl = templates();
  if (!tpl) return;
  const { formatPlan } = await load('report.mjs');
  const { checklist } = await load('checklist.mjs');
  const fn = 'export const PHASE_OF = (id) => { const m = /^([A-Z]+)-\\d+/.exec(id); return m ? `P-${m[1]}` : null; };';
  const top = makeInstall(tpl, dueWith(PHASE_V12, fn));
  const [line, source] = lineAt(top, DUE_COPY, 'export const PHASE_OF = ');
  const p = await plan(top);
  assert.deepStrictEqual(p.blocked, []);
  // the scanner's `m`, declared in the function's body, goes with it
  assert.deepStrictEqual(p.unparsed.map((u) => [u.name, u.resolved]), [['PHASE_OF', 'page']]);
  const why = "PHASE_OF holds a function, which v14 does not take (refused by strictB): bind harness-due-core.PHASE_OF in .agents/harness.json as a RegExp {re, flags}, null, or {match: {re, flags}, phase: 'P-$1'}, or let v14's default stand";
  assert.deepStrictEqual(p.localLines, [{ module: 'harness-due-core', path: DUE_COPY, line, source, why }]);
  assert.ok(!Object.hasOwn(p.harnessJson.bindings?.['harness-due-core'] ?? {}, 'PHASE_OF'), 'nothing carried');
  const r = formatPlan({ manifest: { entries: [], skillVersion: 12 }, bindings: p, files: null });
  assert.deepStrictEqual(r.lines.filter((l) => l.includes(' LOCALFIX ')), [`MIGRATE bindings LOCALFIX ${DUE_COPY} line ${line} (${why})`]);
  assert.strictEqual(r.lines[r.lines.length - 1], 'MIGRATE READY');
  const ls = checklist({ plan: { bindings: p, files: {} }, top, snapshotDir: '/snap', runtimeDir: '/rt' });
  const item = ls.find((l) => l.startsWith(`MIGRATE checklist localfix ${DUE_COPY}:${line} (${why}): `));
  assert.ok(item && item.endsWith(`; name ${DUE_COPY}:${line} on the project page`), ls.join('\n'));
  // the owner's binding in harness.json takes effect: bound by hand, nothing for the page
  const own = { match: { re: '^([A-Z]+)-\\d+' }, phase: 'P-$1' };
  const bound = await plan(top, { existing: { schema: 1, bindings: { 'harness-due-core': { PHASE_OF: own } } } });
  assert.deepStrictEqual(bound.blocked, []);
  assert.deepStrictEqual(bound.localLines, []);
  assert.deepStrictEqual(bound.handBound.map((h) => [h.module, h.name, h.field]), [['harness-due-core', 'PHASE_OF', 'bindings.harness-due-core.PHASE_OF']]);
});

// ---- DEC-64: a non-exported [B] const an install changed is carried like an exported one ----
const V13 = '796e7ff3';
const NON_EXPORTED = [
  { template: 'templates/leftover-processes.mjs', path: '.claude/hooks/leftover-processes.mjs', from: 'const REAP_MINUTES = 10;', to: 'const REAP_MINUTES = 20;', module: 'leftover-processes', name: 'REAP_MINUTES', value: 20 },
  { template: 'templates/context-budget.mjs', path: '.claude/hooks/context-budget.mjs', from: 'const MARGIN = 40_000;', to: 'const MARGIN = 60_000;', module: 'context-budget', name: 'MARGIN', value: 60000 },
];

test('DEC-64: a v13 install whose non-exported [B] consts changed carries them to bindings.<module>.<NAME>; unchanged, nothing', async () => {
  const tpl = templates();
  if (!tpl) return;
  if (git('cat-file', '-e', `${V13}^{commit}`) === null) {
    console.log(`    (skipped: ${V13} is not in this clone)`);
    return;
  }
  const { formatPlan } = await load('report.mjs');
  const v13 = { ...tpl };
  for (const c of NON_EXPORTED) v13[c.template] = git('show', `${V13}:skills/harness-bootstrap/${c.template}`);
  const install = (edited) => makeInstall(v13, { extra: NON_EXPORTED.map((c) => ({ path: c.path, template: c.template, edit: edited ? (t) => once(t, c.from, c.to) : undefined })) });
  const ours = (p) => p.carried.filter((c) => NON_EXPORTED.some((x) => x.module === c.module))
    .map((c) => [c.module, c.name, c.value, c.field]).sort((a, b) => (a[0] < b[0] ? -1 : 1));

  const p = await plan(install(true));
  assert.deepStrictEqual(p.blocked, []);
  assert.deepStrictEqual(ours(p), [
    ['context-budget', 'MARGIN', 60000, 'bindings.context-budget.MARGIN'],
    ['leftover-processes', 'REAP_MINUTES', 20, 'bindings.leftover-processes.REAP_MINUTES'],
  ]);
  assert.deepStrictEqual([p.unparsed, p.localFixes], [[], []]);
  assert.deepStrictEqual(p.harnessJson.bindings['leftover-processes'], { REAP_MINUTES: 20 });
  assert.deepStrictEqual(p.harnessJson.bindings['context-budget'], { MARGIN: 60000 });
  const r = formatPlan({ manifest: { entries: [], skillVersion: 13 }, bindings: p, files: null });
  for (const c of NON_EXPORTED) {
    assert.ok(r.lines.includes(`MIGRATE bindings OK carry ${c.module}.${c.name} -> bindings.${c.module}.${c.name}`), r.lines.join('\n'));
  }
  // the same copies as the template wrote them: the defaults, nothing carried
  const plain = await plan(install(false));
  assert.deepStrictEqual(ours(plain), []);
  for (const c of NON_EXPORTED) assert.ok(!Object.hasOwn(plain.harnessJson.bindings ?? {}, c.module), c.module);
});

// The v12 session-resume line that starts with `start`, replaced whole by `to`.
const srLine = (start, to) => ({ 'templates/session-resume.mjs': (t) => once(t, t.split('\n').find((l) => l.startsWith(start)), to) });
const inBlock = (...decl) => ['// ---- [B] project bindings', ...decl, '// ---- end [B]'].join('\n');

test('DEC-71: a REGISTRY joined to a helper function on its line blocks by its NAME; on its own line it is carried', async () => {
  const tpl = templates();
  if (!tpl) return;
  const joined = "function helper() { return 1 } export const REGISTRY = 'qzx/registry.md';";
  const top = makeInstall(tpl, { edit: srLine('export const REGISTRY = ', inBlock(joined)) });
  const [line, source] = lineAt(top, SR, 'function helper() ');
  assert.strictEqual(source, joined);
  const p = await plan(top);
  assert.deepStrictEqual(p.blocked, [`bind session-resume.REGISTRY by hand in .agents/harness.json: the install's code was ${joined} at ${SR}:${line} (refused by scanner)`]);
  assert.deepStrictEqual(p.localLines.map((l) => [l.line, l.source]), [[line, joined]], 'the nameless entry stays');
  const bound = await plan(top, { existing: { registry: 'qzx/registry.md' } });
  assert.deepStrictEqual(bound.blocked, []);
  assert.deepStrictEqual(bound.handBound, [{ module: 'session-resume', name: 'REGISTRY', field: 'registry', default: '.claude/registry.md', path: SR, line, why: 'joined to a function statement', source: joined }]);

  const own = await plan(makeInstall(tpl, { edit: srLine('export const REGISTRY = ', inBlock('function helper() {', '  return 1;', '}', "export const REGISTRY = 'qzx/registry.md';")) }));
  assert.deepStrictEqual(own.blocked, []);
  assert.deepStrictEqual(own.unparsed, []);
  const reg = find(own.carried, 'session-resume', 'REGISTRY');
  assert.deepStrictEqual([reg.value, reg.field], ['qzx/registry.md', 'registry']);
});

test('R1: a comment before b()\'s module argument still names that module, so the binding blocks (Codex B-1)', async () => {
  const tpl = templates();
  if (!tpl) return;
  const { regionText } = await load('bindings-plan.mjs');
  const existing = { schema: 1, bindings: { 'unit-step-core': { STEPS_DIR: 'docs/custom-units' } } };
  for (const call of ["b(/* use the step directory */ 'unit-step-core', 'STEPS_DIR', 'docs/plans')", "b('unit-step-core', 'STEPS_DIR', 'docs/plans')"]) {
    const top = makeInstall(tpl, { edit: { 'templates/session-resume.mjs': (t) => once(t, "export const STATE_DIR = 'docs/plans';", `export const STATE_DIR = ${call};`) } });
    const [line, source] = lineAt(top, SR, 'export const STATE_DIR = ');
    const p = await plan(top, { existing });
    assert.deepStrictEqual(p.unparsed.map((u) => [u.name, u.error, u.read, u.resolved]), [['STATE_DIR', 'b() names module unit-step-core, not session-resume', true, null]], call);
    assert.deepStrictEqual(p.blocked, [`bind session-resume.STATE_DIR by hand in .agents/harness.json: the install's code was ${regionText(source)} at ${SR}:${line} (refused by scanner)`], call);
    assert.strictEqual(find(p.defaults, 'session-resume', 'STATE_DIR'), undefined, call);
  }
});

test('R2: a lone CR, U+2028 or U+2029 in a refused source never reaches a report or checklist line raw (Codex B-2)', async () => {
  const tpl = templates();
  if (!tpl) return;
  const { formatPlan } = await load('report.mjs');
  const { checklist } = await load('checklist.mjs');
  const raw = /[\r\u2028\u2029]/;
  for (const [sep, shown] of [['\r', '\\r'], ['\u2028', '\\u2028'], ['\u2029', '\\u2029']]) {
    const decl = `export const REGISTRY = process.cwd(); /* owner note${sep}continued */`;
    const top = makeInstall(tpl, { edit: srLine('export const REGISTRY = ', inBlock(decl)) });
    const p = await plan(top);
    assert.strictEqual(p.blocked.length, 1, JSON.stringify(p.blocked));
    assert.ok(p.blocked[0].includes(`owner note${shown}continued`), p.blocked[0]);
    assert.ok(!raw.test(p.blocked[0]), JSON.stringify(p.blocked[0]));
    const r = formatPlan({ manifest: { entries: [], skillVersion: 12 }, bindings: p, files: null });
    assert.deepStrictEqual(r.lines.filter((l) => raw.test(l)), [], shown);
    assert.ok(r.lines.includes(`MIGRATE BLOCKED ${p.blocked[0]}`), r.lines.join('\n'));
    const bound = await plan(top, { existing: { registry: 'qzx/registry.md' } });
    assert.deepStrictEqual(bound.blocked, []);
    for (const q of [p, bound]) {
      const ls = checklist({ plan: { bindings: q, files: {} }, top, snapshotDir: '/snap', runtimeDir: '/rt' });
      assert.deepStrictEqual(ls.filter((l) => raw.test(l)), [], shown);
      assert.ok(ls.some((l) => l.includes(`owner note${shown}continued`)), ls.join('\n'));
    }
  }
});

test('R2: oneLine renders each line break and control character as an escape, TAB and the rest unchanged', async () => {
  const { oneLine } = await load('bindings-plan.mjs');
  assert.strictEqual(typeof oneLine, 'function');
  for (const [from, to] of [
    ['a\r\nb', 'a\\nb'], ['a\nb', 'a\\nb'], ['a\rb', 'a\\rb'], ['a\r\rb', 'a\\r\\rb'],
    ['\u2028', '\\u2028'], ['\u2029', '\\u2029'], ['\u0085', '\\u0085'],
    ['\u0000', '\\u0000'], ['\u0008', '\\u0008'], ['\u000b', '\\u000B'], ['\u000c', '\\u000C'], ['\u001b', '\\u001B'], ['\u001f', '\\u001F'], ['\u007f', '\\u007F'],
    ['a\tb', 'a\tb'], ['\u00e9 \u{1F6AB} ~', '\u00e9 \u{1F6AB} ~'], [7, '7'],
  ]) assert.strictEqual(oneLine(from), to, JSON.stringify(from));
});

test('R4: regionText cuts at 160 code units on whole pieces, never inside a surrogate pair or an escape', async () => {
  const { oneLine, regionText } = await load('bindings-plan.mjs');
  const x159 = 'x'.repeat(159);
  const lone = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;
  const emoji = regionText(`${x159}\u{1F6AB}${'y'.repeat(39)}`);
  assert.strictEqual(emoji, `${x159}...`);
  assert.ok(!lone.test(emoji.slice(0, -3)));
  const newline = regionText(`${x159}\n${'y'.repeat(40)}`);
  assert.strictEqual(newline, `${x159}...`);
  assert.ok(!/(^|[^\\])(\\\\)*\\$/.test(newline.slice(0, -3)), 'no lone backslash before ...');
  const x160 = 'x'.repeat(160);
  assert.strictEqual(regionText(x160), x160);
  assert.strictEqual(regionText('a\nb\r\u2028'), oneLine('a\nb\r\u2028'));
  assert.strictEqual(regionText(`${'x'.repeat(158)}\u{1F6AB}${'y'.repeat(40)}`), `${'x'.repeat(158)}\u{1F6AB}...`, 'a pair that fits is kept whole');
  assert.strictEqual(regionText(`a\ud800${'y'.repeat(200)}`), `a\\uD800${'y'.repeat(153)}...`, 'a lone surrogate is an escape');
});

test('two copies of one template with different values are a conflict; equal copies give one item', async () => {
  const tpl = templates();
  if (!tpl) return;
  const guard = 'templates/harness-guard.sh';
  const id = (v) => (t) => once(t, ID_DEFAULT, `ID_PATTERN='${v}'`);
  const top = makeInstall(tpl, {
    edit: { [guard]: id('QZX-[0-9]+') },
    extra: [{ path: '.githooks/pre-merge-commit', template: guard, edit: id('QZY-[0-9]+') }],
  });
  const p = await plan(top);
  const c = find(p.conflicts, 'harness-guard', 'ID_PATTERN');
  assert.deepStrictEqual(c.values.map((v) => [v.path, v.value]), [['.githooks/pre-commit', 'QZX-[0-9]+'], ['.githooks/pre-merge-commit', 'QZY-[0-9]+']]);
  assert.strictEqual(c.resolved, null);
  assert.strictEqual(find(p.carried, 'harness-guard', 'ID_PATTERN'), undefined);
  assert.ok(p.blocked.some((b) => b.startsWith('conflict harness-guard.ID_PATTERN: 2 values')), p.blocked.join('\n'));
  const resolved = await plan(top, { existing: { idPattern: 'QZW-[0-9]+' } });
  assert.deepStrictEqual(resolved.blocked, []);
  assert.strictEqual(resolved.harnessJson.idPattern, 'QZW-[0-9]+');

  const equal = await plan(makeInstall(tpl, {
    edit: { [guard]: id('QZX-[0-9]+') },
    extra: [{ path: '.githooks/pre-merge-commit', template: guard, edit: id('QZX-[0-9]+') }],
  }));
  assert.deepStrictEqual(equal.conflicts, []);
  const item = find(equal.carried, 'harness-guard', 'ID_PATTERN');
  assert.deepStrictEqual(item.paths, ['.githooks/pre-commit', '.githooks/pre-merge-commit']);
  assert.strictEqual(equal.carried.filter((x) => x.name === 'ID_PATTERN').length, 1);
});

test('an unknown templateSha256 falls back to the runtime default without losing the changed value', async () => {
  const tpl = templates();
  if (!tpl) return;
  const guard = 'templates/harness-guard.sh';
  const top = makeInstall(tpl, {
    edit: { [guard]: (t) => once(once(t, ID_DEFAULT, "ID_PATTERN='QZX-[0-9]+'"), 'LABEL="harness guard"', 'LABEL="harness guard (qzx)"') },
    templateSha: { [guard]: '0'.repeat(64) },
  });
  const p = await plan(top);
  assert.deepStrictEqual(p.unknownTemplates.map((u) => [u.path, u.template]), [['.githooks/pre-commit', guard]]);
  assert.strictEqual(find(p.carried, 'harness-guard', 'ID_PATTERN').value, 'QZX-[0-9]+');
  assert.deepStrictEqual(p.localFixes, [], 'no install-time text to tell a local fix by');
  assert.deepStrictEqual(p.blocked, []);

  // the same text with only a wrong templateSha256: one masked match at most identifies the template
  const { loadHistory, matchMasked } = await load('history.mjs');
  const { maskedSha } = await load('extract.mjs');
  const matches = matchMasked(loadHistory(), guard, maskedSha(tpl[guard], 'sh'));
  const byMask = await plan(makeInstall(tpl, { edit: { [guard]: (t) => once(t, ID_DEFAULT, "ID_PATTERN='QZX-[0-9]+'") }, templateSha: { [guard]: '0'.repeat(64) } }));
  const item = find(byMask.carried, 'harness-guard', 'ID_PATTERN');
  assert.strictEqual(item.value, 'QZX-[0-9]+');
  if (matches.length === 1) {
    assert.strictEqual(item.note, 'matched by masked text');
    assert.deepStrictEqual(byMask.unknownTemplates, []);
  } else {
    assert.strictEqual(byMask.unknownTemplates.length, 1);
  }
});

test('one alias field fed by modules with different values: the most frequent value takes it', async () => {
  const tpl = templates();
  if (!tpl) return;
  const { formatPlan } = await load('report.mjs');
  const main = {
    'templates/harness-guard.sh': (v) => (t) => once(t, 'MAINLINE="main"', `MAINLINE="${v}"`),
    'templates/session-resume.mjs': (v) => (t) => once(t, "export const MAIN = 'main';", `export const MAIN = '${v}';`),
    'templates/run-gates.sh': (v) => (t) => once(t, "\nMAINLINE='main'\n", `\nMAINLINE='${v}'\n`),
  };
  const p = await plan(makeInstall(tpl, { edit: {
    'templates/harness-guard.sh': main['templates/harness-guard.sh']('qzx-trunk'),
    'templates/session-resume.mjs': main['templates/session-resume.mjs']('qzx-trunk'),
    'templates/run-gates.sh': main['templates/run-gates.sh']('qzx-other'),
  } }));
  assert.strictEqual(p.harnessJson.mainline, 'qzx-trunk');
  assert.deepStrictEqual(p.harnessJson.bindings, { 'run-gates': { MAINLINE: 'qzx-other' } });
  const split = find(p.carried, 'run-gates', 'MAINLINE');
  assert.deepStrictEqual([split.field, split.aliasSplit], ['bindings.run-gates.MAINLINE', { field: 'mainline', value: 'qzx-trunk' }]);
  assert.strictEqual(find(p.carried, 'harness-guard', 'MAINLINE').field, 'mainline');
  const r = formatPlan({ manifest: { entries: [], skillVersion: 12 }, bindings: p, files: null });
  assert.ok(r.lines.some((l) => l.startsWith('MIGRATE bindings DIFF run-gates.MAINLINE alias split: mainline takes "qzx-trunk"')), r.lines.join('\n'));
  assert.ok(r.lines.includes('MIGRATE bindings OK carry run-gates.MAINLINE -> bindings.run-gates.MAINLINE'));

  // a tie goes to the first module in byte order
  const tie = await plan(makeInstall(tpl, { edit: {
    'templates/run-gates.sh': main['templates/run-gates.sh']('qzx-b'),
    'templates/harness-guard.sh': main['templates/harness-guard.sh']('qzx-a'),
  } }));
  assert.strictEqual(tie.harnessJson.mainline, 'qzx-a');
  assert.deepStrictEqual(tie.harnessJson.bindings, { 'run-gates': { MAINLINE: 'qzx-b' } });
});

test('mainline: a one-string array counts as that string; a longer array still splits', async () => {
  const tpl = templates();
  if (!tpl) return;
  const { formatPlan } = await load('report.mjs');
  const install = (arr) => makeInstall(tpl, {
    // two string modules, so the string wins over a longer array (a 1:1 tie would go to command-guard)
    edit: {
      'templates/harness-guard.sh': (t) => once(t, 'MAINLINE="main"', 'MAINLINE="qzx-trunk"'),
      'templates/session-resume.mjs': (t) => once(t, "export const MAIN = 'main';", "export const MAIN = 'qzx-trunk';"),
    },
    extra: [{ path: '.claude/hooks/command-guard.mjs', template: CMD_GUARD,
      edit: (t) => once(t, "export const MAINLINE = ['main', 'master'];", `export const MAINLINE = ${JSON.stringify(arr).replace(/"/g, "'")};`) }],
  });
  const one = await plan(install(['qzx-trunk']));
  assert.strictEqual(one.harnessJson.mainline, 'qzx-trunk');
  assert.strictEqual(one.harnessJson.bindings, undefined, JSON.stringify(one.harnessJson));
  const cg = find(one.carried, 'command-guard', 'MAINLINE');
  assert.deepStrictEqual([cg.value, cg.field, cg.aliasSplit], [['qzx-trunk'], 'mainline', undefined]);
  const r = formatPlan({ manifest: { entries: [], skillVersion: 12 }, bindings: one, files: null });
  assert.ok(!r.lines.some((l) => l.includes('alias split')), r.lines.join('\n'));
  const kept = await plan(install(['qzx-trunk']), { existing: { mainline: 'qzx-trunk' } });
  assert.deepStrictEqual(kept.keptExisting, [], 'the string and its one-string array are one value');

  const two = await plan(install(['qzx-trunk', 'main']));
  assert.strictEqual(two.harnessJson.mainline, 'qzx-trunk');
  assert.deepStrictEqual(two.harnessJson.bindings, { 'command-guard': { MAINLINE: ['qzx-trunk', 'main'] } });
  assert.deepStrictEqual(find(two.carried, 'command-guard', 'MAINLINE').aliasSplit, { field: 'mainline', value: 'qzx-trunk' });
});

test('mainline: a command-guard MAINLINE of two branches stays a module binding, its first a mainline carry (F-13)', async () => {
  const tpl = templates();
  if (!tpl) return;
  const { formatPlan } = await load('report.mjs');
  const { validateBindings } = await loader();
  const install = (arr) => makeInstall(tpl, {
    extra: [{ path: '.claude/hooks/command-guard.mjs', template: CMD_GUARD,
      edit: (t) => once(t, "export const MAINLINE = ['main', 'master'];", `export const MAINLINE = ${JSON.stringify(arr).replace(/"/g, "'")};`) }],
  });
  const release = await plan(install(['main', 'release']), { validate: validateBindings });
  assert.deepStrictEqual(release.blocked, []);
  assert.deepStrictEqual(release.harnessJson.bindings, { 'command-guard': { MAINLINE: ['main', 'release'] } });
  assert.strictEqual(release.harnessJson.mainline, undefined, JSON.stringify(release.harnessJson));
  assert.deepStrictEqual(validateBindings(release.harnessJson), []);
  const r = formatPlan({ manifest: { entries: [], skillVersion: 12 }, bindings: release, files: null });
  assert.ok(r.lines.includes('MIGRATE bindings OK carry command-guard.MAINLINE -> bindings.command-guard.MAINLINE'), r.lines.join('\n'));
  assert.strictEqual(r.lines[r.lines.length - 1], 'MIGRATE READY');

  const trunk = await plan(install(['trunk', 'release']), { validate: validateBindings });
  assert.deepStrictEqual(trunk.blocked, []);
  assert.strictEqual(trunk.harnessJson.mainline, 'trunk');
  assert.deepStrictEqual(trunk.harnessJson.bindings, { 'command-guard': { MAINLINE: ['trunk', 'release'] } });
  assert.deepStrictEqual(validateBindings(trunk.harnessJson), []);
  const t = formatPlan({ manifest: { entries: [], skillVersion: 12 }, bindings: trunk, files: null });
  for (const l of ['MIGRATE bindings OK carry command-guard.MAINLINE -> bindings.command-guard.MAINLINE', 'MIGRATE bindings OK carry command-guard.MAINLINE -> mainline']) {
    assert.ok(t.lines.includes(l), `${l}\n${t.lines.join('\n')}`);
  }
});

test('planGates: a provided runtime script in a gate becomes harness run; any other deleted file in a gate blocks (F-2)', async () => {
  const { planGates } = await load('files-plan.mjs');
  const provided = ['scripts/lib/run-counted-core.mjs', 'scripts/qzx-old.mjs', 'scripts/run-counted.mjs', 'scripts/unit-stack.sh'];
  const counted = '^COUNTED node [1-9][0-9]* passed';
  const gates = [
    { name: 'test', mode: 'full', cmd: 'node scripts/run-counted.mjs --kind node -- node --test test/sum.test.mjs', counted },
    { name: 'dot', mode: 'always', cmd: 'node ./scripts/run-counted.mjs --kind bun -- bun test' },
    { name: 'branch', mode: 'full', cmd: 'if [ -n "$CI" ]; then node scripts/run-counted.mjs --kind bun -- bun test; else node scripts/run-counted.mjs --kind bun -- bun test --bail; fi' },
    { name: 'stack', mode: 'always', cmd: 'bash scripts/unit-stack.sh up' },
    { name: 'old', mode: 'always', cmd: 'node scripts/qzx-old.mjs --all' },
    { name: 'core', mode: 'always', cmd: 'node scripts/lib/run-counted-core.mjs' },
    { name: 'own', mode: 'always', cmd: 'node scripts/own.mjs' },
  ];
  const before = JSON.stringify(gates);
  const g = planGates(gates, provided, SKILL);
  assert.strictEqual(JSON.stringify(gates), before, 'the input is not changed');
  assert.deepStrictEqual(g.gates, [
    { name: 'test', mode: 'full', cmd: 'harness run run-counted --kind node -- node --test test/sum.test.mjs', counted },
    { name: 'dot', mode: 'always', cmd: 'harness run run-counted --kind bun -- bun test' },
    { name: 'branch', mode: 'full', cmd: 'if [ -n "$CI" ]; then harness run run-counted --kind bun -- bun test; else harness run run-counted --kind bun -- bun test --bail; fi' },
    gates[3], gates[4], gates[5], gates[6],
  ]);
  assert.deepStrictEqual(g.rewrites, [
    { gate: 'test', from: 'node scripts/run-counted.mjs', to: 'harness run run-counted' },
    { gate: 'dot', from: 'node ./scripts/run-counted.mjs', to: 'harness run run-counted' },
    { gate: 'branch', from: 'node scripts/run-counted.mjs', to: 'harness run run-counted' },
  ]);
  assert.deepStrictEqual(g.blocked, [
    `gate stack runs scripts/unit-stack.sh, a harness file migrate deletes${DROP_FIX}`,
    `gate old runs scripts/qzx-old.mjs, a harness file migrate deletes${DROP_FIX}`,
    `gate core runs scripts/lib/run-counted-core.mjs, a harness file migrate deletes${DROP_FIX}`,
  ]);
  // nothing provided: nothing rewritten, nothing blocked
  assert.deepStrictEqual(planGates(gates, [], SKILL), { gates, rewrites: [], blocked: [], fails: [], drops: [] });
});

test('planGates (DEC-95): a test a gate runs under node --test that is not in the tree fails the gate; wrappers, assignments and options are read, a cd gate, globs and other tools are not', async () => {
  const { planGates, missingNodeTests } = await load('files-plan.mjs');
  const top = fs.mkdtempSync(path.join(os.tmpdir(), 'dec95-'));
  try {
    fs.mkdirSync(path.join(top, 'scripts', 'lib'), { recursive: true });
    fs.writeFileSync(path.join(top, 'scripts', 'lib', 'kept.test.mjs'), '');
    const gates = [
      { name: 'pair', mode: 'paths', cmd: 'harness run run-counted --kind node --min 9 -- node --test --test-reporter=tap scripts/lib/kept.test.mjs scripts/lib/gone.spec.mjs' },
      { name: 'env', mode: 'always', cmd: 'CI=1 node --test scripts/lib/gone.test.ts && echo done' },
      { name: 'ok', mode: 'always', cmd: 'node --test scripts/lib/kept.test.mjs' },
      { name: 'cd', mode: 'always', cmd: 'cd app && node --test x.test.mjs' },
      { name: 'glob', mode: 'always', cmd: 'node --test scripts/lib/*.test.mjs' },
      { name: 'tool', mode: 'always', cmd: 'pnpm exec vitest run scripts/lib/gone.test.ts' },
      { name: 'script', mode: 'always', cmd: 'node scripts/lib/gone.test.mjs' },
    ];
    const g = planGates(gates, [], SKILL, top);
    const fix = ', which is not in the tree: drop it from the gate\'s line (recount its --min) or drop the gate, in .agents/harness.json';
    assert.deepStrictEqual(g.fails, [
      `pair runs scripts/lib/gone.spec.mjs under node --test${fix}`,
      `env runs scripts/lib/gone.test.ts under node --test${fix}`,
    ]);
    assert.deepStrictEqual(g.blocked, []);
    assert.deepStrictEqual(g.gates, gates, 'no gate changed');
    assert.deepStrictEqual(missingNodeTests('node --test ../x.test.mjs /abs/y.test.mjs', top), [], 'only a plain relative path inside the tree');
    assert.deepStrictEqual(missingNodeTests(gates[0].cmd, null), [], 'no top, nothing read');
  } finally {
    fs.rmSync(top, { recursive: true, force: true });
  }
});

test('planGates: only a simple command that starts with node scripts/<x>.mjs is rewritten; data, options and absolute paths block (F-2, F-16)', async () => {
  const { planGates } = await load('files-plan.mjs');
  const real = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-migrate-plan-gates-')));
  dirs.push(real);
  const link = path.join(real, 'link');
  fs.mkdirSync(path.join(real, 'top'));
  fs.symlinkSync(path.join(real, 'top'), link);
  const gates = [
    { name: 'echo', mode: 'always', cmd: 'echo node scripts/run-counted.mjs' },
    { name: 'data', mode: 'always', cmd: 'printf "%s\\n" "prefix node scripts/run-counted.mjs suffix"' },
    { name: 'loader', mode: 'always', cmd: 'node --require ./scripts/owner-loader.cjs scripts/run-counted.mjs' },
    { name: 'abs', mode: 'always', cmd: `node "${path.join(real, 'top')}/scripts/run-counted.mjs" --kind bun -- bun test` },
    { name: 'link', mode: 'always', cmd: `node ${link}/scripts/run-counted.mjs --kind bun -- bun test` },
    { name: 'env', mode: 'always', cmd: 'CI=1 node scripts/run-counted.mjs --kind bun -- bun test' },
    { name: 'sub', mode: 'always', cmd: '(node ./scripts/run-counted.mjs --kind bun -- bun test)' },
  ];
  const g = planGates(gates, ['scripts/run-counted.mjs'], SKILL, link);
  assert.deepStrictEqual(g.gates.map((x) => x.cmd), [
    gates[0].cmd, gates[1].cmd, gates[2].cmd, gates[3].cmd, gates[4].cmd,
    'CI=1 harness run run-counted --kind bun -- bun test',
    '(harness run run-counted --kind bun -- bun test)',
  ]);
  assert.deepStrictEqual(g.rewrites, [
    { gate: 'env', from: 'node scripts/run-counted.mjs', to: 'harness run run-counted' },
    { gate: 'sub', from: 'node ./scripts/run-counted.mjs', to: 'harness run run-counted' },
  ]);
  assert.deepStrictEqual(g.blocked, ['echo', 'data', 'loader', 'abs', 'link'].map((n) => `gate ${n} runs scripts/run-counted.mjs, a harness file migrate deletes${RUN_FIX('run-counted')}`));

  // F-2 round 3: a redirection attached to the path neither hides the file from the rewrite nor from the block
  const r = planGates([
    { name: 'out', mode: 'always', cmd: 'node scripts/run-counted.mjs>owner-gate.log' },
    { name: 'in', mode: 'always', cmd: 'wc -l <scripts/run-counted.mjs' },
    { name: 'old', mode: 'always', cmd: 'node scripts/qzx-old.mjs>>owner-gate.log' },
  ], ['scripts/qzx-old.mjs', 'scripts/run-counted.mjs'], SKILL, link);
  assert.deepStrictEqual(r.gates.map((x) => x.cmd), ['harness run run-counted>owner-gate.log', 'wc -l <scripts/run-counted.mjs', 'node scripts/qzx-old.mjs>>owner-gate.log']);
  assert.deepStrictEqual(r.rewrites, [{ gate: 'out', from: 'node scripts/run-counted.mjs', to: 'harness run run-counted' }]);
  assert.deepStrictEqual(r.blocked, [
    `gate in runs scripts/run-counted.mjs, a harness file migrate deletes${RUN_FIX('run-counted')}`,
    `gate old runs scripts/qzx-old.mjs, a harness file migrate deletes${DROP_FIX}`,
  ]);
});

test('planGates: node scripts/<x>.mjs right after an unquoted -- word, the command a wrapper runs, is rewritten too; quoted, in $(...) or backticks, or after an option, it blocks', async () => {
  const { planGates } = await load('files-plan.mjs');
  const counted = '^COUNTED bun [1-9][0-9]* passed';
  const gates = [
    { name: 'scoped', mode: 'paths', cmd: 'node scripts/gate-scope.mjs apps/web -- node scripts/run-counted.mjs --kind bun --min 12 -- pnpm -s --filter web --fail-if-no-match test', counted },
    { name: 'dot', mode: 'always', cmd: 'node scripts/gate-scope.mjs packages/core -- node ./scripts/run-counted.mjs --kind node -- node --test' },
    { name: 'both', mode: 'full', cmd: 'node scripts/run-counted.mjs --kind bun -- node scripts/gate-scope.mjs x -- node scripts/run-counted.mjs --kind bun -- bun test' },
    { name: 'quoted', mode: 'always', cmd: 'node scripts/gate-scope.mjs x "-- node scripts/run-counted.mjs"' },
    { name: 'subst', mode: 'always', cmd: 'echo $(true -- node scripts/run-counted.mjs)' },
    { name: 'tick', mode: 'always', cmd: 'echo `true -- node scripts/run-counted.mjs x`' },
    { name: 'opt', mode: 'always', cmd: 'node scripts/gate-scope.mjs x -- node --require ./x.cjs scripts/run-counted.mjs' },
  ];
  const g = planGates(gates, ['scripts/run-counted.mjs'], SKILL);
  assert.deepStrictEqual(g.gates.map((x) => x.cmd), [
    'node scripts/gate-scope.mjs apps/web -- harness run run-counted --kind bun --min 12 -- pnpm -s --filter web --fail-if-no-match test',
    'node scripts/gate-scope.mjs packages/core -- harness run run-counted --kind node -- node --test',
    'harness run run-counted --kind bun -- node scripts/gate-scope.mjs x -- harness run run-counted --kind bun -- bun test',
    gates[3].cmd, gates[4].cmd, gates[5].cmd, gates[6].cmd,
  ]);
  assert.strictEqual(g.gates[0].counted, counted, 'the rest of the gate is kept');
  assert.deepStrictEqual(g.rewrites, [
    { gate: 'scoped', from: 'node scripts/run-counted.mjs', to: 'harness run run-counted' },
    { gate: 'dot', from: 'node ./scripts/run-counted.mjs', to: 'harness run run-counted' },
    { gate: 'both', from: 'node scripts/run-counted.mjs', to: 'harness run run-counted' },
  ]);
  assert.deepStrictEqual(g.blocked, ['quoted', 'subst', 'tick', 'opt'].map((n) => `gate ${n} runs scripts/run-counted.mjs, a harness file migrate deletes${RUN_FIX('run-counted')}`));
});

const PRODUCT_GATE = 'move those to a product gate with a recounted --min, then run harness migrate again (T7)';
// DEC-39: every block names the fix the install's own session applies
const RUN_FIX = (x) => `: rewrite it on harness run ${x} or drop it, then run harness migrate again`;
const DROP_FIX = ': drop it or rewrite it on a harness command, then run harness migrate again';
// DEC-41: a gate that names a harness self-test drops only in the one plain form; any other form blocks
const NOT_PLAIN = (n, names) => `gate ${n} names harness self-tests (${names}) outside the one form migrate drops (node --test <self-tests>, alone or after node scripts/run-counted.mjs --kind node --min <n> --): rewrite it to that form or move the self-tests out of it, then run harness migrate again (T7)`;

test('planGates (DEC-37, DEC-41): a gate that runs only harness self-tests in the plain form is dropped; a mixed one or another form blocks', async () => {
  const { planGates } = await load('files-plan.mjs');
  const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-migrate-plan-t7-')));
  dirs.push(top);
  const provided = ['scripts/lib/run-counted-core.mjs', 'scripts/lib/run-counted-core.test.mjs', 'scripts/lib/unit-step-core.test.mjs', 'scripts/run-counted.mjs'];
  for (const p of provided) {
    fs.mkdirSync(path.join(top, path.dirname(p)), { recursive: true });
    fs.writeFileSync(path.join(top, p), '// copy\n');
  }
  const counted = '^COUNTED node [1-9][0-9]* passed';
  const gates = [
    { name: 'harness', mode: 'paths', cmd: 'node scripts/run-counted.mjs --kind node --min 9 -- node --test --test-reporter=tap scripts/lib/*.test.mjs', counted },
    { name: 'core_test', mode: 'full', cmd: "node scripts/run-counted.mjs --kind node --min 3 -- node --test --test-reporter=tap './scripts/lib/run-counted-core.test.mjs'", counted },
    { name: 'teed', mode: 'full', cmd: 'node --test scripts/lib/unit-step-core.test.mjs | tee .review-work/self.log' },
    { name: 'mixed', mode: 'always', cmd: 'npm test && node --test scripts/lib/unit-step-core.test.mjs' },
    { name: 'mixed_rc', mode: 'full', cmd: 'node scripts/run-counted.mjs --kind vitest --min 5 -- npx vitest run && node scripts/run-counted.mjs --kind node -- node --test scripts/lib/*.test.mjs', counted: '^COUNTED vitest [1-9][0-9]* passed' },
    { name: 'semi', mode: 'always', cmd: 'npm test; node --test scripts/lib/unit-step-core.test.mjs' },
    { name: 'one', mode: 'always', cmd: 'node --test test/sum.test.mjs scripts/lib/unit-step-core.test.mjs' },
    { name: 'setup', mode: 'always', cmd: 'CI=1 && cd . && node --test scripts/lib/unit-step-core.test.mjs' },
    { name: 'product', mode: 'always', cmd: 'node --test test/sum.test.mjs' },
  ];
  const before = JSON.stringify(gates);
  const g = planGates(gates, provided, SKILL, top);
  assert.strictEqual(JSON.stringify(gates), before, 'the input is not changed');
  assert.deepStrictEqual(g.drops, [
    { gate: 'harness', part: null, files: 2, tests: 9 },
    { gate: 'core_test', part: null, files: 1, tests: 3 },
  ]);
  // DEC-41: a pipe, an && list, a ; list and shell setup are not the plain form: blocked, never split
  assert.deepStrictEqual(g.gates, gates.slice(2));
  assert.deepStrictEqual(g.rewrites, []);
  const unit = 'scripts/lib/unit-step-core.test.mjs';
  assert.deepStrictEqual(g.blocked, [
    NOT_PLAIN('teed', unit),
    NOT_PLAIN('mixed', unit),
    NOT_PLAIN('mixed_rc', 'scripts/lib/*.test.mjs'),
    NOT_PLAIN('semi', unit),
    `gate one runs harness self-tests and test files the manifest does not list in one command (test/sum.test.mjs): ${PRODUCT_GATE}`,
    NOT_PLAIN('setup', unit),
  ]);

  // a glob that also matches files the manifest does not list runs both, and a glob does not split: blocked, those files named
  for (const f of ['a', 'b', 'c', 'own-guard']) fs.writeFileSync(path.join(top, `scripts/lib/${f}.test.mjs`), '// the project\'s own test\n');
  const k = planGates([gates[0], gates[8]], provided, SKILL, top);
  assert.deepStrictEqual(k.drops, []);
  assert.deepStrictEqual(k.blocked, [`gate harness runs harness self-tests and test files the manifest does not list through one glob scripts/lib/*.test.mjs (scripts/lib/a.test.mjs, scripts/lib/b.test.mjs, scripts/lib/c.test.mjs, scripts/lib/own-guard.test.mjs): ${PRODUCT_GATE}`]);
  assert.deepStrictEqual(k.gates, [gates[0], gates[8]]);
  // a glob that matches no provided copy is the product's own: kept as it is
  const own = { name: 'own', mode: 'always', cmd: 'node --test scripts/lib/own-*.test.mjs' };
  assert.deepStrictEqual(planGates([own], provided, SKILL, top), { gates: [own], rewrites: [], blocked: [], fails: [], drops: [] });
  // nothing provided: nothing dropped
  assert.deepStrictEqual(planGates(gates, [], SKILL, top).drops, []);
});

test('planGates (DEC-38): a test file the manifest lists is a harness self-test too; DROP gives the files and the --min it ran', async () => {
  const { planGates, dropLine } = await load('files-plan.mjs');
  const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-migrate-plan-t7b-')));
  dirs.push(top);
  const provided = ['scripts/lib/run-counted-core.test.mjs', 'scripts/run-counted.mjs'];
  const selfTests = ['scripts/lib/command-guard.test.mjs', 'scripts/lib/run-counted-core.test.mjs'];
  for (const p of [...provided, 'scripts/lib/command-guard.test.mjs', 'scripts/lib/node-pins.test.mjs']) {
    fs.mkdirSync(path.join(top, path.dirname(p)), { recursive: true });
    fs.writeFileSync(path.join(top, p), '// a file\n');
  }
  const gates = [
    { name: 'cg', mode: 'full', cmd: 'node scripts/run-counted.mjs --kind node --min 1036 -- node --test --test-reporter=tap scripts/lib/command-guard.test.mjs' },
    { name: 'pair', mode: 'full', cmd: 'node --test scripts/lib/command-guard.test.mjs ./scripts/lib/run-counted-core.test.mjs' },
    { name: 'glob', mode: 'paths', cmd: 'node scripts/run-counted.mjs --kind node --min 900 -- node --test scripts/lib/*.test.mjs' },
    { name: 'readers', mode: 'full', cmd: 'node --test scripts/lib/node-pins.test.mjs scripts/lib/command-guard.test.mjs' },
    { name: 'mixed', mode: 'always', cmd: 'npm test && node scripts/run-counted.mjs --kind node --min=7 -- node --test scripts/lib/command-guard.test.mjs' },
  ];
  const g = planGates(gates, provided, SKILL, top, selfTests);
  assert.deepStrictEqual(g.drops, [
    { gate: 'cg', part: null, files: 1, tests: 1036 },
    { gate: 'pair', part: null, files: 2, tests: null },
  ]);
  assert.deepStrictEqual(g.drops.map(dropLine), [
    'MIGRATE gates DROP cg (harness self-test, T7): 1 test file, 1036 tests',
    'MIGRATE gates DROP pair (harness self-test, T7): 2 test files, tests not counted',
  ]);
  assert.deepStrictEqual(g.gates, [gates[2], gates[3], gates[4]]);
  assert.deepStrictEqual(g.blocked, [
    `gate glob runs harness self-tests and test files the manifest does not list through one glob scripts/lib/*.test.mjs (scripts/lib/node-pins.test.mjs): ${PRODUCT_GATE}`,
    `gate readers runs harness self-tests and test files the manifest does not list in one command (scripts/lib/node-pins.test.mjs): ${PRODUCT_GATE}`,
    NOT_PLAIN('mixed', 'scripts/lib/command-guard.test.mjs'),
  ]);
  // a part drop from a plan made before DEC-41 still reads
  assert.strictEqual(dropLine({ gate: 'm', part: 'node --test x.test.mjs', files: 1, tests: 7 }), 'MIGRATE gates DROP m part node --test x.test.mjs (harness self-test, T7): 1 test file, 7 tests');
  // the unlisted file gone, the glob runs self-tests only
  fs.rmSync(path.join(top, 'scripts/lib/node-pins.test.mjs'));
  assert.deepStrictEqual(planGates([gates[2]], provided, SKILL, top, selfTests).drops, [{ gate: 'glob', part: null, files: 2, tests: 900 }]);
  // without the listed tests only the provided copies count: the command-guard suite is the product's
  const p = planGates([gates[0]], provided, SKILL, top);
  assert.deepStrictEqual([p.drops, p.gates.map((x) => x.cmd)], [[], ['harness run run-counted --kind node --min 1036 -- node --test --test-reporter=tap scripts/lib/command-guard.test.mjs']]);
  // a drop from a plan made before the counts reads as before
  assert.strictEqual(dropLine({ gate: 'x', part: null }), 'MIGRATE gates DROP x (harness self-test, T7)');
});

test('planGates (DEC-38 round 1, DEC-41): a pipe, sh -c, a variable and a cd block; an extension glob and a directory are named; a quoted --min counts (F-22, F-23, F-24, F-30)', async () => {
  const { planGates } = await load('files-plan.mjs');
  const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-migrate-plan-r1-')));
  dirs.push(top);
  const selfTests = ['scripts/lib/self.test.mjs'];
  for (const p of ['scripts/lib/self.test.mjs', 'test/sum.test.mjs', 'product-runner.mjs', 'packages/app/scripts/lib/self.test.mjs', 'packages/app/scripts/lib/other.test.mjs', 'packages/app/extra.test.mjs']) {
    fs.mkdirSync(path.join(top, path.dirname(p)), { recursive: true });
    fs.writeFileSync(path.join(top, p), '// a file\n');
  }
  const S = 'node --test scripts/lib/self.test.mjs';
  const gates = [
    { name: 'pipe_product', mode: 'always', cmd: `node product-runner.mjs | ${S}` },
    { name: 'pipe_filter', mode: 'always', cmd: `${S} 2>&1 | tail -5` },
    { name: 'wrap_mixed', mode: 'always', cmd: `sh -c 'node product-runner.mjs; ${S}'` },
    { name: 'wrap_self', mode: 'always', cmd: `bash -c '${S}'` },
    { name: 'ext_glob', mode: 'always', cmd: `${S} test/*.test.*` },
    { name: 'dir', mode: 'always', cmd: `${S} test/` },
    { name: 'var', mode: 'always', cmd: `${S} "$EXTRA"` },
    { name: 'cd_app', mode: 'always', cmd: 'cd packages/app && node --test scripts/lib/*.test.mjs && node --test extra.test.mjs' },
    { name: 'cd_back', mode: 'always', cmd: 'cd packages/app && node --test ../../scripts/lib/self.test.mjs && pnpm test' },
    { name: 'cd_var', mode: 'always', cmd: `cd "$APP" && ${S}` },
    { name: 'quoted_min', mode: 'always', cmd: `node scripts/run-counted.mjs --kind node --min "3" -- ${S}` },
    { name: 'own_ext_glob', mode: 'always', cmd: 'node --test scripts/lib/*.test.*' },
  ];
  const g = planGates(gates, [], null, top, selfTests);
  assert.deepStrictEqual(g.drops, [
    { gate: 'quoted_min', part: null, files: 1, tests: 3 },
    { gate: 'own_ext_glob', part: null, files: 1, tests: null },
  ]);
  const one = (n, what) => `gate ${n} runs harness self-tests and test files the manifest does not list in one command (${what}): ${PRODUCT_GATE}`;
  const self = 'scripts/lib/self.test.mjs';
  assert.deepStrictEqual(g.blocked, [
    NOT_PLAIN('pipe_product', self),
    NOT_PLAIN('pipe_filter', self),
    NOT_PLAIN('wrap_mixed', self),
    NOT_PLAIN('wrap_self', self),
    one('ext_glob', 'test/*.test.*'),
    one('dir', 'test/'),
    NOT_PLAIN('var', self),
    NOT_PLAIN('cd_app', 'scripts/lib/*.test.mjs'),
    NOT_PLAIN('cd_back', '../../scripts/lib/self.test.mjs'),
    NOT_PLAIN('cd_var', self),
  ]);
  const by = Object.fromEntries(gates.map((x) => [x.name, x]));
  assert.deepStrictEqual(g.gates, gates.filter((x) => x.name !== 'quoted_min' && x.name !== 'own_ext_glob'));
  assert.strictEqual(by.dir.cmd, `${S} test/`);
  // an unlisted file the extension glob also matches blocks it
  fs.writeFileSync(path.join(top, 'scripts/lib/own.test.ts'), '// the project\'s own test\n');
  assert.deepStrictEqual(planGates([by.own_ext_glob], [], null, top, selfTests).blocked, [
    `gate own_ext_glob runs harness self-tests and test files the manifest does not list through one glob scripts/lib/*.test.* (scripts/lib/own.test.ts): ${PRODUCT_GATE}`,
  ]);
});

test('planGates (DEC-41): only the plain form drops; a cd through a symlink, a directory operand, a product script, env -C, a loader, a symlinked operand and a brace block (F-24, F-35, F-36, F-37)', async () => {
  const { planGates } = await load('files-plan.mjs');
  const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-migrate-plan-dec41-')));
  dirs.push(top);
  const selfTests = ['scripts/lib/self.test.mjs', 'scripts/lib/two.test.mjs'];
  for (const p of [...selfTests, 'scripts/run-counted.mjs', 'product-runner.mjs', 'setup.mjs', 'test/self.test.mjs', 'test/a.test.mjs', 'packages/app/scripts/lib/self.test.mjs']) {
    fs.mkdirSync(path.join(top, path.dirname(p)), { recursive: true });
    fs.writeFileSync(path.join(top, p), '// a file\n');
  }
  fs.symlinkSync('packages/app', path.join(top, 'app'));
  fs.mkdirSync(path.join(top, 'links'));
  fs.symlinkSync('../scripts/lib/self.test.mjs', path.join(top, 'links/self.test.mjs'));
  const S = 'scripts/lib/self.test.mjs';
  const gates = [
    { name: 'env_plain', mode: 'full', cmd: `CI=1 TZ=UTC node --test --test-reporter=tap --test-concurrency 1 ${S} ./scripts/lib/two.test.mjs` },
    { name: 'rc_eq', mode: 'full', cmd: "node ./scripts/run-counted.mjs --kind=node --min=12 -- node --test 'scripts/lib/*.test.mjs'" },
    { name: 'symlink_cd', mode: 'full', cmd: 'cd app && node --test ../scripts/lib/self.test.mjs' },
    { name: 'dir_arg', mode: 'full', cmd: `node --test ${S} test` },
    { name: 'product_script', mode: 'full', cmd: `node product-runner.mjs ${S}` },
    { name: 'env_c', mode: 'full', cmd: `env -C packages/app node --test ${S}` },
    { name: 'loader', mode: 'full', cmd: `node --import ./setup.mjs --test ${S}` },
    { name: 'rc_bun', mode: 'full', cmd: `node scripts/run-counted.mjs --kind bun --min 3 -- bun test ${S}` },
    { name: 'dir_glob', mode: 'full', cmd: 'node --test scripts/*/self.test.mjs' },
    { name: 'link_operand', mode: 'full', cmd: 'node --test links/self.test.mjs' },
    { name: 'brace', mode: 'full', cmd: 'node --test scripts/lib/{self,two}.test.mjs' },
    { name: 'same_name', mode: 'full', cmd: 'node --test test/self.test.mjs test/a.test.mjs' },
    { name: 'lint', mode: 'full', cmd: 'eslint scripts && npm test' },
  ];
  const g = planGates(gates, [], null, top, selfTests);
  assert.deepStrictEqual(g.drops, [
    { gate: 'env_plain', part: null, files: 2, tests: null },
    { gate: 'rc_eq', part: null, files: 2, tests: 12 },
  ]);
  assert.deepStrictEqual(g.blocked, [
    NOT_PLAIN('symlink_cd', '../scripts/lib/self.test.mjs'),
    `gate dir_arg runs harness self-tests and test files the manifest does not list in one command (test): ${PRODUCT_GATE}`,
    NOT_PLAIN('product_script', S),
    NOT_PLAIN('env_c', S),
    NOT_PLAIN('loader', S),
    NOT_PLAIN('rc_bun', S),
    NOT_PLAIN('dir_glob', 'scripts/*/self.test.mjs'),
    NOT_PLAIN('link_operand', 'links/self.test.mjs'),
    NOT_PLAIN('brace', 'scripts/lib/{self,two}.test.mjs'),
  ]);
  // a test file of the same name elsewhere, and a gate that names no self-test, stay as they are
  assert.deepStrictEqual(g.gates, gates.slice(2));
});

test('planGates (DEC-41 round 3): env assignments of the fixed names only; every file a glob matches is no symlink (F-40, F-41)', async () => {
  const { planGates } = await load('files-plan.mjs');
  const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-migrate-plan-r3-')));
  dirs.push(top);
  const selfTests = ['scripts/lib/self.test.mjs', 'scripts/lib/two.test.mjs'];
  for (const p of ['scripts/lib/self.test.mjs', 'product-setup.mjs', 'shared/suite.test.mjs']) {
    fs.mkdirSync(path.join(top, path.dirname(p)), { recursive: true });
    fs.writeFileSync(path.join(top, p), '// a file\n');
  }
  // a listed self-test replaced by a link to a product suite (F-41)
  fs.symlinkSync('../../shared/suite.test.mjs', path.join(top, 'scripts/lib/two.test.mjs'));
  const S = 'scripts/lib/self.test.mjs';
  const gates = [
    { name: 'safe_env', mode: 'full', cmd: `NO_COLOR=1 FORCE_COLOR=0 CI=true TZ=UTC LANG=C LC_ALL=C TERM=dumb node --test ${S}` },
    { name: 'node_options', mode: 'full', cmd: `NODE_OPTIONS=--import=./product-setup.mjs node scripts/run-counted.mjs --kind node --min 2 -- node --test --test-reporter=tap ${S}` },
    { name: 'node_path', mode: 'full', cmd: `NODE_PATH=shared node --test ${S}` },
    { name: 'path', mode: 'full', cmd: `PATH=./bin:/usr/bin node --test ${S}` },
    { name: 'other_env', mode: 'full', cmd: `DATABASE_URL=x node --test ${S}` },
    { name: 'linked_match', mode: 'full', cmd: 'node --test scripts/lib/*.test.mjs' },
  ];
  const g = planGates(gates, [], null, top, selfTests);
  assert.deepStrictEqual(g.drops, [{ gate: 'safe_env', part: null, files: 1, tests: null }]);
  assert.deepStrictEqual(g.blocked, [
    NOT_PLAIN('node_options', S),
    NOT_PLAIN('node_path', S),
    NOT_PLAIN('path', S),
    NOT_PLAIN('other_env', S),
    NOT_PLAIN('linked_match', 'scripts/lib/*.test.mjs'),
  ]);
  assert.deepStrictEqual(g.gates, gates.slice(1));
  // the link gone, the glob drops again
  fs.rmSync(path.join(top, 'scripts/lib/two.test.mjs'));
  fs.writeFileSync(path.join(top, 'scripts/lib/two.test.mjs'), '// a file\n');
  assert.deepStrictEqual(planGates([gates[5]], [], null, top, selfTests).drops, [{ gate: 'linked_match', part: null, files: 2, tests: null }]);
});

test('planGates (DEC-39): an env prefix with a quoted value or a variable still takes the harness run rewrite; a command substitution blocks', async () => {
  const { planGates } = await load('files-plan.mjs');
  const provided = ['scripts/run-counted.mjs'];
  const gates = [
    { name: 'test', mode: 'full', cmd: 'test -n "$X" || { echo "X is not set" >&2; exit 1; }; A="$X" B=1 node scripts/run-counted.mjs --kind vitest --min 603 -- pnpm -s test' },
    { name: 'single', mode: 'full', cmd: "A='x y' B=${Y} C=$Z node scripts/run-counted.mjs --kind node -- npm test" },
    { name: 'subst', mode: 'full', cmd: 'A="$(date)" node scripts/run-counted.mjs --kind node -- npm test' },
    { name: 'tick', mode: 'full', cmd: 'A=`date` node scripts/run-counted.mjs --kind node -- npm test' },
  ];
  const g = planGates(gates, provided, SKILL, null);
  assert.deepStrictEqual(g.gates.map((x) => x.cmd), [
    'test -n "$X" || { echo "X is not set" >&2; exit 1; }; A="$X" B=1 harness run run-counted --kind vitest --min 603 -- pnpm -s test',
    "A='x y' B=${Y} C=$Z harness run run-counted --kind node -- npm test",
    gates[2].cmd,
    gates[3].cmd,
  ]);
  assert.deepStrictEqual(g.rewrites, [
    { gate: 'test', from: 'node scripts/run-counted.mjs', to: 'harness run run-counted' },
    { gate: 'single', from: 'node scripts/run-counted.mjs', to: 'harness run run-counted' },
  ]);
  assert.deepStrictEqual(g.blocked, [
    `gate subst runs scripts/run-counted.mjs, a harness file migrate deletes${RUN_FIX('run-counted')}`,
    `gate tick runs scripts/run-counted.mjs, a harness file migrate deletes${RUN_FIX('run-counted')}`,
  ]);
});

// DEC-28: an install's REPORTS copy of harness-due-core, its retro and sweep lines bound as given.
const DROP_LINE = 'MIGRATE bindings OK harness-due-core.REPORTS.retro dropped (DEC-28: retro digests are not committed)';
function dueInstall(tpl, { retro, sweep }) {
  return makeInstall(tpl, { extra: [{ path: 'scripts/lib/harness-due-core.mjs', template: DUE, edit: (t) => {
    let out = t;
    if (retro) out = once(out, "  retro: 'docs/harness/reports/retro-<week>.md',", `  retro: '${retro}',`);
    if (sweep) out = once(out, "  sweep: 'docs/harness/reports/sweep-<date>.md',", `  sweep: '${sweep}',`);
    return out;
  } }] });
}
async function runtimeReports() {
  const { extractBindings } = await load('extract.mjs');
  const text = fs.readFileSync(path.join(SKILL, DUE), 'utf8');
  const r = extractBindings(text, { kind: 'js', module: 'harness-due-core' }).values.REPORTS;
  assert.ok(r && typeof r === 'object' && 'retro' in r, 'the runtime REPORTS has a retro key');
  return JSON.parse(JSON.stringify(r));
}

test('DEC-28: a carried REPORTS drops its retro path and keeps the custom sweep', async () => {
  const tpl = templates();
  if (!tpl) return;
  const { formatPlan } = await load('report.mjs');
  const { readManifest } = await load('manifest.mjs');
  const { extractBindings } = await load('extract.mjs');
  const old = extractBindings(tpl[DUE], { kind: 'js' }).values.REPORTS;
  const top = dueInstall(tpl, { retro: 'qzx/retro-<week>.md', sweep: 'qzx/sweep-<date>.md' });
  const p = await plan(top);
  assert.deepStrictEqual(p.dropped, [{ module: 'harness-due-core', name: 'REPORTS', key: 'retro', was: 'qzx/retro-<week>.md' }]);
  assert.deepStrictEqual(p.harnessJson.bindings['harness-due-core'].REPORTS, { ...old, sweep: 'qzx/sweep-<date>.md', retro: null });
  assert.strictEqual(find(p.carried, 'harness-due-core', 'REPORTS').value.retro, null);
  const r = formatPlan({ manifest: readManifest(top), bindings: p, files: null });
  assert.ok(r.lines.includes(DROP_LINE), r.lines.join('\n'));
  assert.ok(!r.lines.some((l) => l.includes('DIFF') && l.includes('REPORTS')), r.lines.join('\n'));
  assert.strictEqual(r.ready, true);
});

test('DEC-28: a REPORTS that differs only in retro is the runtime default after the drop, or carried with retro null', async () => {
  const tpl = templates();
  if (!tpl) return;
  const { formatPlan } = await load('report.mjs');
  const { readManifest } = await load('manifest.mjs');
  const runtime = await runtimeReports();
  const top = dueInstall(tpl, { retro: 'qzx/retro-<week>.md' });
  const p = await plan(top);
  assert.deepStrictEqual(p.dropped.map((d) => [d.module, d.name, d.key, d.was]), [['harness-due-core', 'REPORTS', 'retro', 'qzx/retro-<week>.md']]);
  const r = formatPlan({ manifest: readManifest(top), bindings: p, files: null });
  assert.ok(r.lines.includes(DROP_LINE), r.lines.join('\n'));
  const expected = { ...runtime, retro: null };
  const inJson = p.harnessJson.bindings && p.harnessJson.bindings['harness-due-core'] && p.harnessJson.bindings['harness-due-core'].REPORTS;
  if (JSON.stringify(expected) === JSON.stringify(runtime)) {
    assert.strictEqual(inJson, undefined, JSON.stringify(p.harnessJson));
    assert.strictEqual(find(p.defaults, 'harness-due-core', 'REPORTS').reason, 'equals the runtime default after DEC-28');
  } else {
    assert.deepStrictEqual(inJson, expected);
  }
});

test('the gates are carried whole when one gate line changed', async () => {
  const tpl = templates();
  if (!tpl) return;
  const a = { name: 'qzxlint', mode: 'always', cmd: 'qzx-lint --all' };
  const b = { name: 'qzxtest', mode: 'full', cmd: 'qzx-test --all', counted: '^COUNTED qzx [1-9][0-9]* passed' };
  const history = await historyWith(tpl, 'templates/run-gates.sh', (e) => { e.gates = [a, b]; });
  const withGates = (cmdB) => ({ 'templates/run-gates.sh': (t) => once(t, '\n# <<< harness:gates\n',
    `\ngate qzxlint always 'qzx-lint --all'\ngate_counted qzxtest full '${b.counted}' '${cmdB}'\n# <<< harness:gates\n`) });
  const same = await plan(makeInstall(tpl, { edit: withGates('qzx-test --all') }), { history });
  assert.strictEqual(find(same.defaults, 'run-gates', 'gates').reason, 'install-time default');
  assert.strictEqual(same.harnessJson.gates, undefined);
  const changed = await plan(makeInstall(tpl, { edit: withGates('qzx-test --all --bail') }), { history });
  const g = find(changed.carried, 'run-gates', 'gates');
  assert.strictEqual(g.field, 'gates');
  assert.deepStrictEqual(changed.harnessJson.gates, [a, { ...b, cmd: 'qzx-test --all --bail' }]);
  assert.deepStrictEqual(Object.keys(changed.harnessJson), ['schema', 'project', 'home', 'runtime', 'gates']);
});

test('existing wins field by field; a different carried value is listed', async () => {
  const tpl = templates();
  if (!tpl) return;
  const { formatPlan } = await load('report.mjs');
  const top = makeInstall(tpl, { edit: {
    'templates/harness-guard.sh': (t) => once(t, ID_DEFAULT, "ID_PATTERN='QZX-[0-9]+'"),
    'templates/scripts/lib/unit-step-core.mjs': (t) => once(t, "export const STEPS_DIR = 'docs/plans';", "export const STEPS_DIR = 'qzx/unit-steps';"),
  } });
  const existing = { schema: 1, project: 'shop', home: 'server', runtime: 'current', idPattern: 'QZE-[0-9]+', dirs: { plans: 'qze/plans' }, bindings: { 'context-budget': { WARN: 123457 } } };
  const p = await plan(top, { existing });
  assert.deepStrictEqual(p.keptExisting, [{ module: 'harness-guard', name: 'ID_PATTERN', field: 'idPattern', value: 'QZX-[0-9]+', existing: 'QZE-[0-9]+' }]);
  assert.deepStrictEqual(p.harnessJson, {
    schema: 1, project: 'shop', home: 'server', runtime: 'current', idPattern: 'QZE-[0-9]+',
    dirs: { steps: 'qzx/unit-steps', plans: 'qze/plans' }, bindings: { 'context-budget': { WARN: 123457 } },
  });
  const r = formatPlan({ manifest: { entries: [], skillVersion: 12 }, bindings: p, files: null });
  assert.ok(r.lines.includes('MIGRATE bindings DIFF harness-guard.ID_PATTERN kept existing idPattern "QZE-[0-9]+", the old install had "QZX-[0-9]+"'), r.lines.join('\n'));
  assert.ok(!r.lines.some((l) => l.includes('carry harness-guard.ID_PATTERN')));
  assert.ok(r.lines.includes('MIGRATE bindings OK carry unit-step-core.STEPS_DIR -> dirs.steps'));
});

test('harness.json over 150 lines pretty-printed warns and never blocks (DEC-78); validate errors block', async () => {
  const tpl = templates();
  if (!tpl) return;
  const many = Array.from({ length: 40 }, (_, i) => `gate qzx${i} always 'qzx-check ${i}'`).join('\n');
  const p = await plan(makeInstall(tpl, { edit: { 'templates/run-gates.sh': (t) => once(t, '\n# <<< harness:gates\n', `\n${many}\n# <<< harness:gates\n`) } }));
  assert.strictEqual(p.harnessJson.gates.length, 40);
  const n = JSON.stringify(p.harnessJson, null, 2).split('\n').length;
  assert.ok(n > 150);
  assert.deepStrictEqual(p.blocked, []);
  assert.deepStrictEqual(p.sizeWarnings, [`${n} lines, over the 150-line budget: drop values that restate a default or that the project no longer uses`]);
  const small = await plan(makeInstall(tpl), { validate: (obj) => (obj.schema === 1 ? ['qzx: rejected'] : []) });
  assert.deepStrictEqual(small.blocked, ['harness.json: qzx: rejected']);
});

test('a json template file edited after install, and a missing file, are listed', async () => {
  const tpl = templates();
  if (!tpl) return;
  const top = makeInstall(tpl, {
    files: [{ path: '.agents/harness-models.json', template: 'templates/harness-models.json', text: '{"hosts": {}, "qzx": 1}\n', sha256: sha256('{"hosts": {}, "qzx": 0}\n') }],
    extra: [{ path: '.githooks/pre-merge-commit', template: 'templates/harness-guard.sh' }],
  });
  fs.rmSync(path.join(top, '.githooks', 'pre-merge-commit'));
  const p = await plan(top);
  assert.deepStrictEqual(p.edited, [{ path: '.agents/harness-models.json', template: 'templates/harness-models.json' }]);
  assert.deepStrictEqual(p.missing, [{ path: '.githooks/pre-merge-commit', template: 'templates/harness-guard.sh' }]);
  assert.deepStrictEqual(p.blocked, []);
});

test('formatPlan: files null, a 05b-shaped files plan, and no manifest', async () => {
  const tpl = templates();
  if (!tpl) return;
  const { formatPlan } = await load('report.mjs');
  const { readManifest } = await load('manifest.mjs');
  const top = makeInstall(tpl, { edit: { 'templates/harness-guard.sh': (t) => once(t, ID_DEFAULT, "ID_PATTERN='QZX-[0-9]+'") } });
  const p = await plan(top);
  const man = readManifest(top);
  const head = ['MIGRATE manifest OK 5 entries skill 12', 'MIGRATE bindings OK carry harness-guard.ID_PATTERN -> idPattern'];
  const plain = formatPlan({ manifest: man, bindings: p, files: null });
  assert.deepStrictEqual(plain, { lines: [...head, 'MIGRATE files SKIP not built', 'MIGRATE READY'], ready: true, reason: null });

  const files = {
    hooksPath: '.githooks',
    provided: ['.githooks/pre-commit', 'scripts/run-gates.sh', 'scripts/lib/unit-step-core.mjs'],
    missing: ['scripts/lib/qzx-core.mjs'],
    kept: ['AGENTS.md', 'docs/units/QZX-1.state.md'],
    ownHooks: [{ name: 'commit-msg', path: '.githooks/commit-msg', stubPath: true, movesTo: '.githooks/commit-msg.local',
      fullSuite: [{ line: 20, cmd: 'bun test --bail' }], guardCalls: [{ line: 5, cmd: 'sh .githooks/harness-guard.sh' }] },
    { name: 'qzx-tool', path: '.githooks/qzx-tool', stubPath: false, movesTo: null, fullSuite: [], guardCalls: [] }],
    settings: { remove: [{ file: '.claude/settings.json', event: 'PreToolUse', command: 'a' }, { file: '.claude/settings.json', event: 'Stop', command: 'b' }], keep: [{ file: '.claude/settings.json', event: 'PostToolUse', command: 'c' }] },
    grants: [{ file: 'docs/units/QZX-1.state.md', line: 14, text: 'Grant: merge when green', action: 'REWRITE' }, { file: 'docs/units/QZX-2.state.md', line: 9, text: 'Grant: the owner merges', action: 'KEEP' }],
    heldRows: [{ unit: 'QZX-1', branch: 'task/qzx-1', stateFile: 'docs/units/QZX-1.state.md', grant: 'Grant: merge when green' }],
    gitignore: { file: '.gitignore', hasDaily: false },
    blocked: ['held row QZX-3 has no state file'],
  };
  const r = formatPlan({ manifest: man, bindings: p, files });
  assert.deepStrictEqual(r.lines, [
    ...head,
    'MIGRATE files DIFF scripts/lib/qzx-core.mjs missing',
    'MIGRATE hooks DIFF commit-msg guard call at line 5: sh .githooks/harness-guard.sh',
    'MIGRATE files OK delete 3 keep 2',
    'MIGRATE hooks CARRY commit-msg .githooks/commit-msg -> .githooks/commit-msg.local',
    'MIGRATE hooks OK commit-msg full suite at line 20: bun test --bail',
    'MIGRATE hooks OK qzx-tool stays at .githooks/qzx-tool',
    'MIGRATE settings OK remove 2 keep 1',
    'MIGRATE grants REWRITE docs/units/QZX-1.state.md:14',
    'MIGRATE grants KEEP docs/units/QZX-2.state.md:9',
    'MIGRATE registry OK held QZX-1 task/qzx-1: a run holds this row; while it locks this checkout the migration commit is refused',
    'MIGRATE gitignore OK add .agents/harness/daily/',
    'MIGRATE files FAIL held row QZX-3 has no state file',
    'MIGRATE BLOCKED held row QZX-3 has no state file',
  ]);
  assert.strictEqual(r.ready, false);
  assert.strictEqual(r.reason, 'held row QZX-3 has no state file');
  const ok = formatPlan({ manifest: man, bindings: p, files: { ...files, blocked: [], gitignore: { file: '.gitignore', hasDaily: true } } });
  assert.strictEqual(ok.lines[ok.lines.length - 2], 'MIGRATE gitignore OK present');
  assert.strictEqual(ok.lines[ok.lines.length - 1], 'MIGRATE READY');
  assert.doesNotThrow(() => JSON.parse(JSON.stringify({ lines: r.lines, ready: r.ready, plan: p })), 'plain data');

  assert.deepStrictEqual(formatPlan({ manifest: null, bindings: null, files: null, harnessJson: { schema: 1 } }), { lines: ['MIGRATE READY nothing to do'], ready: true, reason: null });
  assert.deepStrictEqual(formatPlan({ manifest: null, bindings: null, files: null }), { lines: ['MIGRATE BLOCKED no harness install found'], ready: false, reason: 'no harness install found' });
});

test('planBindings and formatPlan write nothing', async () => {
  const tpl = templates();
  if (!tpl) return;
  const { formatPlan } = await load('report.mjs');
  const { readManifest } = await load('manifest.mjs');
  const top = makeInstall(tpl, { edit: {
    'templates/harness-guard.sh': (t) => once(t, ID_DEFAULT, "ID_PATTERN='QZX-[0-9]+'"),
    'templates/session-resume.mjs': (t) => once(t, "export const REGISTRY = '.claude/registry.md';", 'export const REGISTRY = process.cwd();'),
  } });
  const snapshot = (dir) => {
    const out = [];
    const walk = (d) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
        const f = path.join(d, e.name);
        const st = fs.statSync(f);
        out.push([path.relative(dir, f), e.isDirectory() ? 'dir' : sha256(fs.readFileSync(f)), st.mtimeMs, st.mode]);
        if (e.isDirectory()) walk(f);
      }
    };
    walk(dir);
    return out;
  };
  const before = snapshot(top);
  const skillBefore = snapshot(path.join(SKILL, 'runtime', 'migrate'));
  const p = await plan(top, { existing: { registry: 'qzx/registry.md' } });
  formatPlan({ manifest: readManifest(top), bindings: p, files: null });
  assert.deepStrictEqual(snapshot(top), before);
  assert.deepStrictEqual(snapshot(path.join(SKILL, 'runtime', 'migrate')).filter(([f]) => !/files-plan|harness-migrate-files/.test(f)),
    skillBefore.filter(([f]) => !/files-plan|harness-migrate-files/.test(f)));
});

// Fix round 3: the models file, unit-stack's function names, the size block.
const modelsInstall = (tpl, text) => makeInstall(tpl, { files: [{ path: '.agents/harness-models.json', template: MODELS, text }] });
const runtimeModels = () => JSON.parse(fs.readFileSync(path.join(SKILL, MODELS), 'utf8')).hosts;
const loader = () => import(pathToFileURL(path.join(SKILL, 'templates', 'scripts', 'lib', 'bindings.mjs')).href);

test('models: a file equal to the runtime hosts carries nothing', async () => {
  const tpl = templates();
  if (!tpl) return;
  const { formatPlan } = await load('report.mjs');
  const { readManifest } = await load('manifest.mjs');
  const top = modelsInstall(tpl, fs.readFileSync(path.join(SKILL, MODELS), 'utf8'));
  const p = await plan(top);
  assert.deepStrictEqual([p.models, p.modelsRetired, p.unparsed, p.blocked, p.edited], [[], [], [], [], []]);
  assert.strictEqual(p.harnessJson.models, undefined);
  const r = formatPlan({ manifest: readManifest(top), bindings: p, files: null });
  assert.ok(!r.lines.some((l) => l.includes('models')), r.lines.join('\n'));
  assert.strictEqual(r.ready, true);
});

test('models: a changed choice is carried, an old key is retired, a missing host gives no line', async () => {
  const tpl = templates();
  if (!tpl) return;
  const { formatPlan } = await load('report.mjs');
  const { readManifest } = await load('manifest.mjs');
  const { validateBindings } = await loader();
  const main = { model: 'claude-opus-5-5', effort: 'high' };
  const runtime = runtimeModels();
  assert.notDeepStrictEqual(runtime.claude.main, main, 'the runtime claude.main differs');
  const top = modelsInstall(tpl, `${JSON.stringify({ schema: 1, hosts: { claude: { main, second_model: 'qzx-second' } } }, null, 2)}\n`);
  const p = await plan(top, { validate: validateBindings });
  assert.deepStrictEqual(p.harnessJson.models, { claude: { main } });
  assert.deepStrictEqual(p.models, [{ host: 'claude', key: 'main', value: main, runtime: runtime.claude.main }]);
  assert.deepStrictEqual(p.modelsRetired, [{ host: 'claude', key: 'second_model', value: 'qzx-second' }]);
  assert.deepStrictEqual(p.blocked, []);
  const r = formatPlan({ manifest: readManifest(top), bindings: p, files: null });
  assert.deepStrictEqual(r.lines.filter((l) => l.includes('models')), [
    `MIGRATE bindings DIFF models.claude.main ${JSON.stringify(main)} -> carried to harness.json (host.json default ${JSON.stringify(runtime.claude.main)})`,
    'MIGRATE bindings DIFF models.claude.second_model retired, not carried: "qzx-second"',
  ]);
  assert.strictEqual(r.lines[r.lines.length - 1], 'MIGRATE READY');
  assert.deepStrictEqual(Object.keys(p.harnessJson), ['schema', 'project', 'home', 'runtime', 'models']);
});

test('models: an unparsable file blocks; existing models resolve it', async () => {
  const tpl = templates();
  if (!tpl) return;
  const { formatPlan } = await load('report.mjs');
  const { readManifest } = await load('manifest.mjs');
  const top = modelsInstall(tpl, '{ not json\n');
  const p = await plan(top);
  assert.deepStrictEqual(p.unparsed.map((u) => [u.path, u.resolved, u.read]), [['.agents/harness-models.json', null, true]]);
  assert.deepStrictEqual(p.blocked, ["bind harness-models.hosts by hand in .agents/harness.json: the install's code was { not json at .agents/harness-models.json"]);
  const r = formatPlan({ manifest: readManifest(top), bindings: p, files: null });
  assert.ok(r.lines.includes(`MIGRATE bindings FAIL ${p.blocked[0]}`), r.lines.join('\n'));
  assert.ok(r.lines.some((l) => l.startsWith('MIGRATE bindings LOCALFIX .agents/harness-models.json hosts (')), r.lines.join('\n'));
  assert.strictEqual(r.lines[r.lines.length - 1], `MIGRATE BLOCKED ${p.blocked[0]}`);
  const main = { model: 'qzx-model', effort: 'high' };
  const bound = await plan(top, { existing: { models: { claude: { main } } } });
  assert.deepStrictEqual(bound.blocked, []);
  assert.deepStrictEqual(bound.handBound.map((h) => [h.module, h.name, h.field, h.path, h.line]), [['harness-models', 'hosts', 'models', '.agents/harness-models.json', null]]);
  assert.deepStrictEqual(bound.harnessJson.models, { claude: { main } });
  const noHosts = await plan(modelsInstall(tpl, '{"schema": 1}\n'));
  assert.deepStrictEqual(noHosts.blocked, ['bind harness-models.hosts by hand in .agents/harness.json: the install\'s code was {"schema": 1} at .agents/harness-models.json']);
  const nr = formatPlan({ manifest: { entries: [], skillVersion: 12 }, bindings: noHosts, files: null });
  assert.ok(nr.lines.includes('MIGRATE bindings LOCALFIX .agents/harness-models.json hosts (no hosts object)'), nr.lines.join('\n'));
});

test('unit-stack: a stack_* body is bound as UPPER_SNAKE and the loader takes it', async () => {
  const tpl = templates();
  if (!tpl) return;
  const { formatPlan } = await load('report.mjs');
  const { readManifest } = await load('manifest.mjs');
  const { validateBindings } = await loader();
  const body = '  qzx-stack up --slot "$UNIT_SLOT"';
  const top = makeInstall(tpl, { extra: [{ path: 'scripts/unit-stack.sh', template: STACK, edit: (t) => once(t,
    '  echo "unit-stack: stack_up is not bound - edit the [B] block of scripts/unit-stack.sh" >&2\n  return 1\n}\n# Remove',
    `${body}\n}\n# Remove`) }] });
  const p = await plan(top, { validate: validateBindings });
  assert.deepStrictEqual(p.harnessJson.bindings, { 'unit-stack': { STACK_UP: body } });
  assert.deepStrictEqual(validateBindings(p.harnessJson), []);
  assert.deepStrictEqual(p.blocked, []);
  const keys = [];
  const walk = (v) => { if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { keys.push(k); walk(x); } };
  walk(p.harnessJson);
  assert.ok(!keys.some((k) => /^(slot_vars|stack_up|stack_down|stack_healthy|slot_env|stack_serves)$/.test(k)), keys.join(' '));
  const up = find(p.carried, 'unit-stack', 'STACK_UP');
  assert.deepStrictEqual([up.field, up.value], ['bindings.unit-stack.STACK_UP', body]);
  assert.ok(fs.readFileSync(path.join(top, up.path), 'utf8').split('\n')[up.line - 1].startsWith('stack_up()'));
  assert.ok(find(p.defaults, 'unit-stack', 'STACK_DOWN'));
  assert.ok(!p.defaults.some((d) => d.module === 'unit-stack' && /^[a-z]/.test(d.name)), JSON.stringify(p.defaults));
  const r = formatPlan({ manifest: readManifest(top), bindings: p, files: null });
  assert.ok(r.lines.includes('MIGRATE bindings OK carry unit-stack.STACK_UP -> bindings.unit-stack.STACK_UP'), r.lines.join('\n'));
  assert.strictEqual(r.lines[r.lines.length - 1], 'MIGRATE READY');
});

test('over budget (DEC-78): a WARN line and a checklist item name the largest items; nothing is trimmed and nothing blocks', async () => {
  const tpl = templates();
  if (!tpl) return;
  const { formatPlan } = await load('report.mjs');
  const { readManifest } = await load('manifest.mjs');
  const { checklist } = await load('checklist.mjs');
  const many = Array.from({ length: 40 }, (_, i) => `gate qzx${i} always 'qzx-check ${i}'`).join('\n');
  const top = makeInstall(tpl, {
    edit: {
      'templates/run-gates.sh': (t) => once(t, '\n# <<< harness:gates\n', `\n${many}\n# <<< harness:gates\n`),
      'templates/harness-guard.sh': (t) => once(t, ID_DEFAULT, "ID_PATTERN='QZX-[0-9]+'"),
    },
    extra: [{ path: 'scripts/lib/harness-due-core.mjs', template: DUE,
      edit: (t) => once(t, "  sweep: 'docs/harness/reports/sweep-<date>.md',", "  sweep: 'qzx/sweep-<date>.md',") }],
  });
  const p = await plan(top);
  const lines = (v) => JSON.stringify(v, null, 2).split('\n').length;
  const n = lines(p.harnessJson);
  assert.ok(n > 150);
  assert.strictEqual(p.harnessJson.gates.length, 40, 'not trimmed');
  assert.strictEqual(p.harnessJson.idPattern, 'QZX-[0-9]+');
  const reports = p.harnessJson.bindings['harness-due-core'].REPORTS;
  const warn = `${n} lines, over the 150-line budget: drop values that restate a default or that the project no longer uses`;
  const largest = `largest: gates ${lines(p.harnessJson.gates)} lines, bindings.harness-due-core.REPORTS ${lines(reports)} lines, home 1 lines`;
  assert.deepStrictEqual(p.blocked, []);
  assert.deepStrictEqual(p.sizeWarnings, [warn]);
  const r = formatPlan({ manifest: readManifest(top), bindings: p, files: null });
  assert.ok(r.lines.includes(`MIGRATE bindings WARN ${warn}`), r.lines.join('\n'));
  assert.strictEqual(r.lines[r.lines.length - 1], 'MIGRATE READY');
  assert.strictEqual(r.reason, null);
  const ls = checklist({ plan: { bindings: p, files: {} }, top, snapshotDir: '/snap', runtimeDir: '/rt' });
  assert.ok(ls.includes(`MIGRATE checklist trim .agents/harness.json: ${warn}; ${largest}; drop a whole key only where it equals the default, never part of an object binding (b() takes it whole) and never a hand-bound name; the gates, paths and project data stay`), ls.join('\n'));
  // a held row is a checklist line: its lock refuses the migration commit (the scope check)
  const held = checklist({ plan: { bindings: {}, files: { heldRows: [{ unit: 'QZX-1', branch: 'task/qzx-1' }] } }, top, snapshotDir: '/snap', runtimeDir: '/rt' });
  assert.ok(held.includes('MIGRATE checklist held QZX-1 on task/qzx-1: a run holds its row; while a held row locks this checkout the scope check refuses the migration commit: finish or park the unit first, or ask the owner to drop it'), held.join('\n'));
  // within budget: no WARN line and no trim item
  const small = await plan(makeInstall(tpl));
  assert.deepStrictEqual([small.sizeWarnings, small.largest], [[], []]);
  assert.ok(!formatPlan({ manifest: readManifest(top), bindings: small, files: null }).lines.some((l) => l.startsWith('MIGRATE bindings WARN ')));
});

// ---- fx4a2 r2 (B-2, B-5): a hand binding counts only when it takes effect; every line is one line -------

test('fx4a2 r2 (B-2): bindingTaken is true exactly when the binding takes effect', async () => {
  const { bindingTaken } = await load('bindings-plan.mjs');
  assert.strictEqual(typeof bindingTaken, 'function', 'bindings-plan.mjs exports bindingTaken');
  const own = 'bindings.session-resume.REGISTRY';
  const sr = (v) => ({ schema: 1, bindings: { 'session-resume': { REGISTRY: v } } });
  const taken = (data, module, name, fallback, field) => bindingTaken(data, module, name, fallback, field);
  assert.strictEqual(taken(sr('qzx/registry.md'), 'session-resume', 'REGISTRY', '.claude/registry.md', own), true, 'a bound string');
  assert.strictEqual(taken(sr(null), 'session-resume', 'REGISTRY', '.claude/registry.md', own), false, 'null');
  assert.strictEqual(taken(sr(7), 'session-resume', 'REGISTRY', '.claude/registry.md', own), false, 'a wrong kind');
  assert.strictEqual(taken(sr({ re: '(' }), 'session-resume', 'REGISTRY', /x/, own), false, 'a non-guard {re} that does not compile');
  assert.strictEqual(taken({ schema: 1, bindings: { 'edit-guard': { PROTECTED: 'x/' } } }, 'edit-guard', 'PROTECTED', [], 'bindings.edit-guard.PROTECTED'), false, 'a guard list that is not an array');
  assert.strictEqual(taken({ schema: 1 }, 'session-resume', 'REGISTRY', '.claude/registry.md', own), false, 'nothing bound');
  assert.strictEqual(taken({ schema: 1, bindings: { 'session-resume': {} } }, 'session-resume', 'REGISTRY', '.claude/registry.md', 'registry'), false, 'nothing bound, alias field');
  assert.strictEqual(taken(null, 'session-resume', 'REGISTRY', '.claude/registry.md', own), false, 'no data');
  // DEC-44: a guard list with one entry that does not compile takes effect; usableEntries drops the entry
  assert.strictEqual(taken({ schema: 1, bindings: { 'edit-guard': { PROTECTED: [{ re: '(' }] } } }, 'edit-guard', 'PROTECTED', [], 'bindings.edit-guard.PROTECTED'), true, 'a guard list with a bad entry');
  assert.strictEqual(taken({ schema: 1, registry: 'qzx/registry.md' }, 'session-resume', 'REGISTRY', '.claude/registry.md', 'registry'), true, 'an alias field');
  assert.strictEqual(taken({ schema: 1, registry: 7 }, 'session-resume', 'REGISTRY', '.claude/registry.md', 'registry'), false, 'an alias field of a wrong kind');
  assert.strictEqual(taken({ schema: 1, bindings: { 'run-gates': { QZX: 5 } } }, 'run-gates', 'QZX', null, 'bindings.run-gates.QZX'), true, 'a null fallback with a value bound');
  assert.strictEqual(taken({ schema: 1, bindings: { 'run-gates': { QZX: 5 } } }, 'run-gates', 'QZX', undefined, 'bindings.run-gates.QZX'), true, 'an undefined fallback with a value bound');
  // the fields bindingFrom never reads: present, and validateBindings names no problem there
  const models = { claude: { main: { model: 'qzx-model', effort: 'high' } } };
  assert.strictEqual(taken({ schema: 1, models }, 'harness-models', 'hosts', null, 'models'), true, 'a models object');
  assert.strictEqual(taken({ schema: 1, models: null }, 'harness-models', 'hosts', null, 'models'), false, 'models null');
  assert.strictEqual(taken({ schema: 1 }, 'harness-models', 'hosts', null, 'models'), false, 'no models');
  const gate = { name: 'qzx', mode: 'always', cmd: 'qzx-check' };
  assert.strictEqual(taken({ schema: 1, gates: [gate] }, 'run-gates', 'gates', null, 'gates'), true, 'a gates array');
  assert.strictEqual(taken({ schema: 1, gates: null }, 'run-gates', 'gates', null, 'gates'), false, 'gates null');
  assert.strictEqual(taken({ schema: 1, gates: [{ ...gate, mode: 'qzx' }] }, 'run-gates', 'gates', null, 'gates'), false, 'an invalid gate entry');
  // a problem elsewhere in the file is not a problem at the field
  assert.strictEqual(taken({ schema: 2, gates: [gate] }, 'run-gates', 'gates', null, 'gates'), true, 'a problem at another field');
});

test('fx4a2 r2 (B-2): a hand binding in existing that does not take effect blocks; one that does is handBound with v14\'s default', async () => {
  const tpl = templates();
  if (!tpl) return;
  const { extractBindings } = await load('extract.mjs');
  const v14 = extractBindings(fs.readFileSync(path.join(SKILL, 'templates', 'session-resume.mjs'), 'utf8'), { kind: 'js', module: 'session-resume' }).values.REGISTRY;
  assert.strictEqual(typeof v14, 'string');
  const top = makeInstall(tpl, { edit: REGISTRY_CWD });
  const [line, source] = lineAt(top, SR, 'export const REGISTRY = ');
  for (const bad of [null, 7]) {
    const p = await plan(top, { existing: { schema: 1, bindings: { 'session-resume': { REGISTRY: bad } } } });
    assert.deepStrictEqual(p.blocked, [`bind session-resume.REGISTRY by hand in .agents/harness.json: the install's code was ${source} at ${SR}:${line} (refused by strictB); bindings.session-resume.REGISTRY in .agents/harness.json does not take effect`], String(bad));
    assert.ok(p.blocked[0].endsWith('does not take effect'));
    assert.deepStrictEqual(p.handBound, [], String(bad));
    assert.strictEqual(p.unparsed[0].resolved, null);
  }
  const alias = await plan(top, { existing: { schema: 1, registry: 7 } });
  assert.deepStrictEqual(alias.blocked, [`bind session-resume.REGISTRY by hand in .agents/harness.json: the install's code was ${source} at ${SR}:${line} (refused by strictB); registry in .agents/harness.json does not take effect`]);
  const good = await plan(top, { existing: { schema: 1, bindings: { 'session-resume': { REGISTRY: 'qzx/registry.md' } } } });
  assert.deepStrictEqual(good.blocked, []);
  assert.deepStrictEqual(good.handBound.map((h) => [h.module, h.name, h.field, h.default]), [['session-resume', 'REGISTRY', 'bindings.session-resume.REGISTRY', v14]]);
  assert.strictEqual(good.unparsed[0].resolved, 'existing');
});

test('fx4a2 r2 (B-5): a gates DROP line escapes every line separator in a gate label', async () => {
  const { formatPlan } = await load('report.mjs');
  const { dropLine } = await load('files-plan.mjs');
  const BS = String.fromCharCode(92);
  const raw = new RegExp(`[${[0x0d, 0x0a, 0x2028, 0x2029, 0x85].map((c) => String.fromCharCode(c)).join('')}]`);
  for (const [code, text] of [[0x2028, 'u2028'], [0x2029, 'u2029'], [0x85, 'u0085'], [0x0d, 'r'], [0x0a, 'n']]) {
    const gate = `self${String.fromCharCode(code)}tests`;
    const r = formatPlan({ manifest: { entries: [], skillVersion: 12 }, bindings: { gateDrops: [{ gate, part: null, files: 1, tests: 3 }] }, files: null });
    const drop = r.lines.filter((l) => l.startsWith('MIGRATE gates DROP '));
    assert.deepStrictEqual(drop, [`MIGRATE gates DROP self${BS}${text}tests (harness self-test, T7): 1 test file, 3 tests`], text);
    assert.ok(!r.lines.some((l) => raw.test(l)), text);
    assert.ok(!raw.test(dropLine({ gate: 'm', part: `node --test a${String.fromCharCode(code)}b.test.mjs`, files: null, tests: null })), text);
  }
});

// ---- fx4a3 r3: the token rule (DEC-72, DEC-73) and the rule tag

const SR_T = 'templates/session-resume.mjs';
const HG = '.githooks/pre-commit';
// t(N) with V: the matched v12 version's own count of N in history.json
async function v12Count(tpl, template, name) {
  const { loadHistory } = await load('history.mjs');
  const e = loadHistory().templates[template][sha256(tpl[template])];
  assert.ok(e && e.counts, `history.json holds counts for ${template} at ${COMMIT}`);
  return e.counts[name] || 0;
}
const tokenOf = (p) => p.unparsed.filter((u) => u.rule === 'token').map((u) => [u.name, u.error]);
const blockFor = (p, key) => p.blocked.filter((b) => b.startsWith(`bind ${key} by hand in .agents/harness.json: `));
async function planLines(top, p) {
  const { formatPlan } = await load('report.mjs');
  const { readManifest } = await load('manifest.mjs');
  return formatPlan({ manifest: readManifest(top), bindings: p, files: null }).lines;
}

test('DEC-72 (B-1): a REGISTRY behind a regex literal in a joined const is refused by the token rule and blocks', async () => {
  const tpl = templates();
  if (!tpl) return;
  const t = await v12Count(tpl, SR_T, 'REGISTRY');
  assert.strictEqual(t, 2, 'the v12 REGISTRY line names REGISTRY twice');
  const decl = "export const delimiter = /;/, REGISTRY = 'docs/custom-registry.md';";
  const top = makeInstall(tpl, { edit: srLine('export const REGISTRY = ', inBlock(decl)) });
  const [line] = lineAt(top, SR, 'export const delimiter = ');
  const p = await plan(top);
  const error = `named 1 times, the template ${t}, in no entry migrate reads`;
  console.log(`    B-1 REGISTRY: ${error}`);
  const reg = p.unparsed.find((u) => u.name === 'REGISTRY');
  assert.deepStrictEqual([reg.line, reg.source, reg.error, reg.refused, reg.rule, reg.read, reg.resolved], [line, decl, error, true, 'token', true, null]);
  assert.ok(reg.error.startsWith('named '));
  assert.strictEqual(find(p.carried, 'session-resume', 'REGISTRY'), undefined);
  assert.strictEqual(find(p.defaults, 'session-resume', 'REGISTRY'), undefined);
  assert.deepStrictEqual(blockFor(p, 'session-resume.REGISTRY'), [`bind session-resume.REGISTRY by hand in .agents/harness.json: the install's code was ${decl} at ${SR}:${line} (refused by token)`]);
  const ls = await planLines(top, p);
  assert.ok(ls.includes(`MIGRATE bindings LOCALFIX ${SR} REGISTRY (${error}; refused by token)`), ls.join('\n'));
  const bound = await plan(top, { existing: { registry: 'docs/custom-registry.md' } });
  assert.deepStrictEqual(bound.blocked, []);
  assert.deepStrictEqual(bound.handBound, [{ module: 'session-resume', name: 'REGISTRY', field: 'registry', default: '.claude/registry.md', path: SR, line, why: error, source: decl }]);
});

test('DEC-72 (B-2, destructuring): each shape that hides REGISTRY from the scanner is refused and blocks', async () => {
  const tpl = templates();
  if (!tpl) return;
  const t = await v12Count(tpl, SR_T, 'REGISTRY');
  for (const decl of [
    "function helper() {} export const /* owner note */ REGISTRY = 'docs/custom-registry.md';",
    "function helper() {} export const REGISTRY /* c */ = 'docs/custom-registry.md';",
    "export const marker = f(), /* c */ REGISTRY /* c */ = 'x';",
    "export const { registry: REGISTRY } = { registry: 'docs/custom-registry.md' };",
    "export const marker = 1, { registry: REGISTRY } = { registry: 'x' };",
  ]) {
    const top = makeInstall(tpl, { edit: srLine('export const REGISTRY = ', inBlock(decl)) });
    const [line] = lineAt(top, SR, decl);
    const p = await plan(top);
    console.log(`    ${decl}: ${JSON.stringify(tokenOf(p))}`);
    assert.deepStrictEqual(tokenOf(p), [['REGISTRY', `named 1 times, the template ${t}, in no entry migrate reads`]], decl);
    assert.strictEqual(find(p.carried, 'session-resume', 'REGISTRY'), undefined, decl);
    assert.deepStrictEqual(blockFor(p, 'session-resume.REGISTRY'), [`bind session-resume.REGISTRY by hand in .agents/harness.json: the install's code was ${decl} at ${SR}:${line} (refused by token)`], decl);
  }
});

test('DEC-72 (B-4): a b() that reads another NAME refuses both NAMEs; both bound by hand are handBound', async () => {
  const tpl = templates();
  if (!tpl) return;
  const t = await v12Count(tpl, SR_T, 'REGISTRY');
  const decl = "export const STATE_DIR = b('session-resume', 'REGISTRY', 'docs/plans');";
  const top = makeInstall(tpl, { edit: srLine('export const STATE_DIR = ', decl) });
  const [rl, rs] = lineAt(top, SR, 'export const REGISTRY = ');
  const [sl] = lineAt(top, SR, 'export const STATE_DIR = ');
  const p = await plan(top);
  const regError = `named ${t + 1} times, the template ${t}`;
  console.log(`    B-4: ${JSON.stringify(tokenOf(p))}`);
  assert.deepStrictEqual(tokenOf(p), [['REGISTRY', regError], ['STATE_DIR', 'its value names session-resume.REGISTRY']]);
  assert.deepStrictEqual(p.unparsed.map((u) => [u.name, u.line, u.rule]), [['REGISTRY', rl, 'token'], ['STATE_DIR', sl, 'token']]);
  assert.deepStrictEqual(p.blocked, [
    `bind session-resume.REGISTRY by hand in .agents/harness.json: the install's code was ${rs} at ${SR}:${rl} (refused by token)`,
    `bind session-resume.STATE_DIR by hand in .agents/harness.json: the install's code was ${decl} at ${SR}:${sl} (refused by token)`,
  ]);
  const ls = await planLines(top, p);
  assert.ok(ls.includes(`MIGRATE bindings LOCALFIX ${SR} REGISTRY (${regError}; refused by token)`), ls.join('\n'));
  assert.ok(ls.includes(`MIGRATE bindings LOCALFIX ${SR} STATE_DIR (its value names session-resume.REGISTRY; refused by token)`), ls.join('\n'));
  const bound = await plan(top, { existing: { schema: 1, bindings: { 'session-resume': { REGISTRY: 'docs/custom-registry.md', STATE_DIR: 'docs/custom-plans' } } } });
  assert.deepStrictEqual(bound.blocked, []);
  assert.deepStrictEqual(bound.handBound.map((h) => [h.name, h.field, h.line, h.why]), [
    ['REGISTRY', 'bindings.session-resume.REGISTRY', rl, regError],
    ['STATE_DIR', 'bindings.session-resume.STATE_DIR', sl, 'its value names session-resume.REGISTRY'],
  ]);
});

test('DEC-72 rule 5: an identifier escape outside every accepted entry refuses the NAME it hides; one in a string value does not', async () => {
  const tpl = templates();
  if (!tpl) return;
  const BS = String.fromCharCode(92);
  const decl = `export const ${BS}u0052EGISTRY = 'docs/custom-registry.md';`;
  const top = makeInstall(tpl, { edit: srLine('export const REGISTRY = ', inBlock(decl)) });
  const [line] = lineAt(top, SR, decl);
  const p = await plan(top);
  console.log(`    escape: ${JSON.stringify(tokenOf(p))}`);
  assert.deepStrictEqual(tokenOf(p), [['REGISTRY', 'identifier escape']]);
  const reg = p.unparsed.find((u) => u.name === 'REGISTRY');
  assert.deepStrictEqual([reg.line, reg.source, reg.refused, reg.rule], [line, decl, true, 'token']);
  assert.deepStrictEqual(blockFor(p, 'session-resume.REGISTRY'), [`bind session-resume.REGISTRY by hand in .agents/harness.json: the install's code was ${decl} at ${SR}:${line} (refused by token)`]);
  const ls = await planLines(top, p);
  assert.ok(ls.includes(`MIGRATE bindings LOCALFIX ${SR} REGISTRY (identifier escape; refused by token)`), ls.join('\n'));

  const ctl = makeInstall(tpl, { edit: srLine('export const REGISTRY = ', inBlock(`export const REGISTRY = 'docs/caf${BS}u00e9-registry.md';`)) });
  const c = await plan(ctl);
  assert.deepStrictEqual([tokenOf(c), c.blocked], [[], []]);
  assert.strictEqual(find(c.carried, 'session-resume', 'REGISTRY').value, `docs/caf${String.fromCharCode(0xe9)}-registry.md`);
});

test('DEC-72 (sh): an export line the sh reader leaves as a stray marker refuses ID_PATTERN by rule 2', async () => {
  const tpl = templates();
  if (!tpl) return;
  const decl = "export ID_PATTERN='QZX-[0-9]+'  # [B] the task-id shape";
  const top = makeInstall(tpl, { edit: { 'templates/harness-guard.sh': (t) => once(t, t.split('\n').find((l) => l.startsWith('ID_PATTERN=')), decl) } });
  const [line] = lineAt(top, HG, 'export ID_PATTERN=');
  const p = await plan(top);
  const t = await v12Count(tpl, 'templates/harness-guard.sh', 'ID_PATTERN');
  console.log(`    sh ID_PATTERN: ${JSON.stringify(tokenOf(p))}`);
  assert.deepStrictEqual(tokenOf(p), [['ID_PATTERN', `named 1 times, the template ${t}, in no entry migrate reads`]]);
  assert.strictEqual(find(p.carried, 'harness-guard', 'ID_PATTERN'), undefined);
  assert.deepStrictEqual(blockFor(p, 'harness-guard.ID_PATTERN'), [`bind harness-guard.ID_PATTERN by hand in .agents/harness.json: the install's code was ${decl} at ${HG}:${line} (refused by token)`]);
});

test('DEC-72, DEC-73 pins: an owner comment naming REGISTRY fails closed; with no V the baseline is the busiest version, at least 1', async () => {
  const tpl = templates();
  if (!tpl) return;
  const { loadHistory } = await load('history.mjs');
  const t = await v12Count(tpl, SR_T, 'REGISTRY');
  const see = srLine('export const MAX_BYTES = ', inBlock('// see REGISTRY', 'export const MAX_BYTES = 4000;'));
  const withV = await plan(makeInstall(tpl, { edit: see }));
  assert.deepStrictEqual(tokenOf(withV), [['REGISTRY', `named ${t + 1} times, the template ${t}`]], 'rule 4a with V');
  assert.strictEqual(blockFor(withV, 'session-resume.REGISTRY').length, 1);

  // no V: a wrong templateSha256 and a mechanism edit, so neither the manifest nor the masked text finds a version
  const noV = { templateSha: { [SR_T]: '0'.repeat(64) } };
  const fix = (t0) => `${t0}// a local fix\n`;
  const counts = Object.values(loadHistory().templates[SR_T]).map((e) => e.counts.REGISTRY || 0);
  const tmax = Math.max(1, ...counts);
  assert.ok(tmax >= 2, `the busiest version names REGISTRY ${tmax} times`);
  const plain = await plan(makeInstall(tpl, { ...noV, edit: { [SR_T]: fix } }));
  assert.deepStrictEqual([tokenOf(plain), plain.blocked], [[], []], 'named as often as the busiest version, and every other NAME once: nothing refused');
  const more = await plan(makeInstall(tpl, { ...noV, edit: { [SR_T]: (t0) => fix(see[SR_T](t0)) } }));
  console.log(`    no V, ${tmax + 1} mentions: ${JSON.stringify(tokenOf(more))}`);
  assert.deepStrictEqual(tokenOf(more), [['REGISTRY', `named ${tmax + 1} times, the template ${tmax}`]]);
  const h = JSON.parse(JSON.stringify(loadHistory()));
  delete h.templates[SR_T];
  const none = await plan(makeInstall(tpl, { ...noV, edit: { [SR_T]: fix } }), { history: h });
  console.log(`    no history: ${JSON.stringify(tokenOf(none))}`);
  assert.deepStrictEqual(tokenOf(none), [['REGISTRY', 'named 2 times, the template 1']]);
});

test('DEC-73: every [B] reader refusal names its rule in LOCALFIX and BLOCKED; harness-models lines carry no tag', async () => {
  const tpl = templates();
  if (!tpl) return;
  const fn = makeInstall(tpl, { edit: { [SR_T]: (t) => once(t, 'export const MAX_BYTES = 4000;', 'export const MAX_BYTES = () => 987654;') } });
  const [fl, fsrc] = lineAt(fn, SR, 'export const MAX_BYTES = ');
  const f = await plan(fn);
  assert.deepStrictEqual(f.unparsed.map((u) => [u.name, u.rule]), [['MAX_BYTES', 'strictB']]);
  assert.deepStrictEqual(f.blocked, [`bind session-resume.MAX_BYTES by hand in .agents/harness.json: the install's code was ${fsrc} at ${SR}:${fl} (refused by strictB)`]);
  assert.ok((await planLines(fn, f)).includes(`MIGRATE bindings LOCALFIX ${SR} MAX_BYTES (holds a function; refused by strictB)`));

  const joined = "function helper() { return 1 } export const REGISTRY = 'qzx/registry.md';";
  const jt = makeInstall(tpl, { edit: srLine('export const REGISTRY = ', inBlock(joined)) });
  const [jl] = lineAt(jt, SR, 'function helper() ');
  const j = await plan(jt);
  assert.deepStrictEqual(j.unparsed.map((u) => [u.name, u.rule]), [['REGISTRY', 'scanner']]);
  assert.deepStrictEqual(j.blocked, [`bind session-resume.REGISTRY by hand in .agents/harness.json: the install's code was ${joined} at ${SR}:${jl} (refused by scanner)`]);
  assert.ok((await planLines(jt, j)).includes(`MIGRATE bindings LOCALFIX ${SR} REGISTRY (joined to a function statement; refused by scanner)`));

  const models = modelsInstall(tpl, '{ not json\n');
  const m = await plan(models);
  assert.deepStrictEqual(m.unparsed.map((u) => [u.path, 'rule' in u]), [['.agents/harness-models.json', false]]);
  assert.deepStrictEqual(m.blocked, ["bind harness-models.hosts by hand in .agents/harness.json: the install's code was { not json at .agents/harness-models.json"]);
  assert.ok(!(await planLines(models, m)).some((l) => l.includes('refused by')));

  const decl = "export const delimiter = /;/, REGISTRY = 'docs/custom-registry.md';";
  const top = makeInstall(tpl, { edit: srLine('export const REGISTRY = ', inBlock(decl)) });
  const [line] = lineAt(top, SR, 'export const delimiter = ');
  const nul = await plan(top, { existing: { schema: 1, registry: null } });
  assert.deepStrictEqual(blockFor(nul, 'session-resume.REGISTRY'), [`bind session-resume.REGISTRY by hand in .agents/harness.json: the install's code was ${decl} at ${SR}:${line} (refused by token); registry in .agents/harness.json does not take effect`]);
  assert.deepStrictEqual(nul.handBound, []);
  const tokenLines = (await planLines(top, await plan(top))).filter((l) => l.startsWith('MIGRATE bindings LOCALFIX ') && l.includes('refused by token'));
  assert.strictEqual(tokenLines.length, 1, 'a dry run counts its token refusals by LOCALFIX line');
});

test('DEC-74: with no V, v14\'s own b() self-argument goes uncounted; a nested self-reference still counts', async () => {
  const tpl = templates();
  if (!tpl) return;
  const v14 = fs.readFileSync(path.join(SKILL, SR_T), 'utf8');
  const mainLine = v14.split('\n').find((l) => l.startsWith('export const MAIN = '));
  assert.ok(mainLine.startsWith("export const MAIN = b('session-resume', 'MAIN', 'main');"), mainLine);
  // v14's own text in a v12 install with a wrong templateSha256: no V, and every history version names MAIN once
  const noV = (text) => makeInstall(tpl, { templateSha: { [SR_T]: '0'.repeat(64) }, edit: { [SR_T]: () => text } });
  const { loadHistory } = await load('history.mjs');
  assert.strictEqual(Math.max(1, ...Object.values(loadHistory().templates[SR_T]).map((e) => e.counts.MAIN || 0)), 1, 't(MAIN) = 1');

  const plain = await plan(noV(v14));
  assert.deepStrictEqual([tokenOf(plain), plain.blocked], [[], []], 'the plain v14 line carries MAIN');
  assert.strictEqual(plain.unparsed.find((u) => u.name === 'MAIN'), undefined);

  const nested = "export const MAIN = b('session-resume', 'MAIN', b('session-resume', 'MAIN', 'main'));";
  const top = noV(v14.replace(mainLine, () => `${nested} // [B] the mainline branch`));
  const [line] = lineAt(top, SR, 'export const MAIN = ');
  const p = await plan(top);
  const main = p.unparsed.find((u) => u.name === 'MAIN');
  console.log(`    DEC-74 nested: ${JSON.stringify(main && [main.error, main.rule])}`);
  assert.deepStrictEqual([main.error, main.rule, main.line, main.read], ['named 2 times, the template 1', 'token', line, true]);
  assert.deepStrictEqual(blockFor(p, 'session-resume.MAIN'), [`bind session-resume.MAIN by hand in .agents/harness.json: the install's code was ${nested} // [B] the mainline branch at ${SR}:${line} (refused by token)`]);
});

test('DEC-74 (B-6, B-7): only the real b() call heading N\'s own value goes uncounted', async () => {
  const tpl = templates();
  if (!tpl) return;
  const v14 = fs.readFileSync(path.join(SKILL, SR_T), 'utf8');
  const mainLine = v14.split('\n').find((l) => l.startsWith('export const MAIN = '));
  const noV = (text) => makeInstall(tpl, { templateSha: { [SR_T]: '0'.repeat(64) }, edit: { [SR_T]: () => text } });
  const { loadHistory } = await load('history.mjs');
  assert.strictEqual(Math.max(1, ...Object.values(loadHistory().templates[SR_T]).map((e) => e.counts.MAIN || 0)), 1, 't(MAIN) = 1');
  // each shape replaces v14's MAIN line with a trailing marker, or (block) inside a block region
  const shape = async (decl, block = false) => {
    const text = block ? `// ---- [B] mainline bindings\n${decl}\n// ---- end [B]` : `${decl} // [B] the mainline branch`;
    const top = noV(v14.replace(mainLine, () => text));
    const [line] = lineAt(top, SR, block ? "export const MAIN = 'main'; /*" : 'export const MAIN = ');
    return { p: await plan(top), line };
  };
  // B-6: a later declaration, a comment or a string that holds the self-call is no exemption; the comment shape
  // ends in no `;` before a trailing marker, so it sits in a block region
  for (const [decl, region] of [
    ["export const MAIN = 'main'; const LOCAL_MAIN = b('session-resume', 'MAIN', 'trunk');", false],
    ["export const MAIN = 'main'; /* next release: b('session-resume', 'MAIN', 'trunk') */", true],
    ["export const MAIN = \"b('session-resume', 'MAIN', 'trunk')\";", false],
  ]) {
    const { p, line } = await shape(decl, region);
    const main = p.unparsed.find((u) => u.name === 'MAIN');
    console.log(`    refused ${decl}: ${JSON.stringify(main && [main.error, main.rule])}`);
    assert.deepStrictEqual(main && [main.error, main.rule, main.line], ['named 2 times, the template 1', 'token', line], decl);
    const block = blockFor(p, 'session-resume.MAIN');
    assert.strictEqual(block.length, 1, decl);
    assert.ok(block[0].endsWith(' (refused by token)'), block[0]);
  }
  // B-7 and controls: whitespace and comments between the tokens, a multi-line call, a parenthesized call
  for (const decl of [
    "export const MAIN = b ('session-resume', 'MAIN', 'main');",
    "export const MAIN = b(/* owner */ 'session-resume', /* owner */ 'MAIN' , 'main');",
    "export const MAIN = b(\n  'session-resume',\n  'MAIN',\n  'main'\n);",
    "export const MAIN = (b('session-resume', 'MAIN', 'main'));",
  ]) {
    const { p } = await shape(decl);
    console.log(`    carried ${JSON.stringify(decl)}: ${JSON.stringify(tokenOf(p))}`);
    assert.deepStrictEqual(tokenOf(p).filter(([n]) => n === 'MAIN'), [], decl);
    assert.deepStrictEqual(p.blocked, [], decl);
    assert.strictEqual(p.unparsed.find((u) => u.name === 'MAIN'), undefined, decl);
  }
});

test('P3: formatPlan escapes a line break in a grant path, so a direct caller gets one physical line', async () => {
  const { formatPlan } = await load('report.mjs');
  const BS = String.fromCharCode(92);
  const raw = new RegExp(`[${[0x0d, 0x0a, 0x2028, 0x2029, 0x85].map((c) => String.fromCharCode(c)).join('')}]`);
  for (const [code, text] of [[0x0d, 'r'], [0x2028, 'u2028']]) {
    const file = `docs/owner${String.fromCharCode(code)}.md`;
    const r = formatPlan({ manifest: { entries: [], skillVersion: 12 }, bindings: {}, files: { grants: [{ file, line: 4, action: 'REWRITE' }] } });
    assert.deepStrictEqual(r.lines.filter((l) => raw.test(l)), [], text);
    assert.ok(r.lines.includes(`MIGRATE grants REWRITE docs/owner${BS}${text}.md:4`), r.lines.join('\n'));
  }
});

// ---- J-P (DEC-83, DEC-84): self-test words, shell-reader kinds, run-counted options, kept runners, emptied paths

const tmpTop = (tag) => {
  const top = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `harness-migrate-plan-${tag}-`)));
  dirs.push(top);
  return top;
};
const putIn = (top, rel, text = '// a file\n') => {
  fs.mkdirSync(path.dirname(path.join(top, rel)), { recursive: true });
  fs.writeFileSync(path.join(top, rel), text);
};
const gitIn = (top, ...args) => {
  const r = spawnSync('git', ['-C', top, ...args], { env: { ...cleanEnv(), GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }, encoding: 'utf8' });
  assert.strictEqual(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
};
const GATE_FIX = ": drop it from the gate's line in .agents/harness.json";

test('planGates J (DEC-83): a word with a slash names a self-test as a whole path; a bare word only with a literal name', async () => {
  const { planGates } = await load('files-plan.mjs');
  const top = tmpTop('j');
  const selfTests = ['scripts/lib/run-gates.test.mjs'];
  for (const p of [...selfTests, 'src/app.test.ts', 'apps/web/page.test.ts', 'packages/ui/button.test.ts']) putIn(top, p);
  const blockedFor = (w) => planGates([{ name: 'g', mode: 'always', cmd: `npx vitest run ${w}` }], [], null, top, selfTests).blocked;
  for (const w of ['src/*', 'apps/web/*', 'packages/ui/*', '*', '*[!0-9]*', 'v22.*', '*)']) assert.deepStrictEqual(blockedFor(w), [], w);
  for (const w of ['scripts/lib/*.test.mjs', 'scripts/lib/run-gates.test.mjs', 'run-gates.test.mjs', '*.test.mjs', 'run-*.mjs']) {
    assert.deepStrictEqual(blockedFor(w), [NOT_PLAIN('g', w)], w);
  }
  // the v13 node pin gate: a case pattern names nothing
  const pin = { name: 'node22', mode: 'always', cmd: 'v=$(node --version); case "$v" in v22.*) ;; *) exit 1 ;; esac' };
  assert.deepStrictEqual(planGates([pin], [], null, top, selfTests), { gates: [pin], rewrites: [], blocked: [], fails: [], drops: [] });
});

test('bindingTaken L (DEC-83): a shell reader NAME bound to a number or a boolean where the default is a string is taken', async () => {
  const { bindingTaken } = await load('bindings-plan.mjs');
  const rg = (v) => ({ schema: 1, bindings: { 'run-gates': { GATE_JOBS: v } } });
  const field = 'bindings.run-gates.GATE_JOBS';
  assert.strictEqual(bindingTaken(rg(1), 'run-gates', 'GATE_JOBS', '1', field), true, 'a number');
  assert.strictEqual(bindingTaken(rg(true), 'run-gates', 'GATE_JOBS', '1', field), true, 'a boolean');
  assert.strictEqual(bindingTaken({ schema: 1, bindings: { 'unit-stack': { MIN_FREE_GB: 10 } } }, 'unit-stack', 'MIN_FREE_GB', '5', 'bindings.unit-stack.MIN_FREE_GB'), true, 'unit-stack reads through the shell too');
  assert.strictEqual(bindingTaken(rg([1]), 'run-gates', 'GATE_JOBS', '1', field), false, 'an array is no shell value');
  assert.strictEqual(bindingTaken(rg(null), 'run-gates', 'GATE_JOBS', '1', field), false, 'null');
  // a JS reader keeps the type check
  assert.strictEqual(bindingTaken({ schema: 1, bindings: { 'session-resume': { REGISTRY: 7 } } }, 'session-resume', 'REGISTRY', '.claude/registry.md', 'bindings.session-resume.REGISTRY'), false, 'a JS reader');
});

test('planBindings L (DEC-83): {"bindings":{"run-gates":{"GATE_JOBS":1}}} binds a refused GATE_JOBS by hand and does not block', async () => {
  const tplText = fs.readFileSync(path.join(SKILL, 'templates', 'run-gates.sh'), 'utf8');
  const text = once(tplText, '\nGATE_JOBS=1\n', '\nGATE_JOBS=2 # GATE_JOBS, two at a time\n');
  const top = tmpTop('l');
  putIn(top, 'scripts/run-gates.sh', text);
  const manifest = { schema: 1, entries: [{ path: 'scripts/run-gates.sh', kind: 'generated', template: 'templates/run-gates.sh', templateSha256: sha256(tplText), sha256: sha256(text) }] };
  const { planBindings } = await load('bindings-plan.mjs');
  const { loadHistory } = await load('history.mjs');
  const run = (existing) => planBindings({ top, manifest, history: loadHistory(), runtimeDir: SKILL, aliasOf, host: 'mac', project: 'shop', existing });
  const refused = run(null);
  assert.strictEqual(refused.blocked.length, 1, refused.blocked.join('\n'));
  assert.match(refused.blocked[0], /^bind run-gates\.GATE_JOBS by hand in \.agents\/harness\.json: .* \(refused by token\)$/);
  for (const v of [1, true]) {
    const p = run({ schema: 1, bindings: { 'run-gates': { GATE_JOBS: v } } });
    assert.deepStrictEqual(p.blocked, [], String(v));
    assert.deepStrictEqual(p.handBound.map((h) => [h.module, h.name]), [['run-gates', 'GATE_JOBS']], String(v));
  }
});

test('planGates M (DEC-83): a run-counted call the runtime refuses fails the gate, rewritten or bound by hand', async () => {
  const { planGates } = await load('files-plan.mjs');
  const { formatPlan } = await load('report.mjs');
  const { parseArgs } = await import(pathToFileURL(path.join(SKILL, 'templates', 'scripts', 'lib', 'run-counted-core.mjs')).href);
  const usage = (argv) => {
    try {
      parseArgs(argv);
      return null;
    } catch (error) {
      return error.message;
    }
  };
  const top = tmpTop('m');
  putIn(top, 'scripts/run-counted.mjs');
  const gates = [
    { name: 'kind', mode: 'always', cmd: 'node scripts/run-counted.mjs --kind jest --min 3 -- npx jest' },
    { name: 'option', mode: 'always', cmd: 'npm run -s lint && harness run run-counted --kind vitest --min 3 --floor 2 -- npx vitest run' },
    { name: 'valid', mode: 'always', cmd: 'harness run run-counted --kind vitest --min 3 -- npx vitest run' },
    { name: 'unread', mode: 'always', cmd: 'harness run run-counted --kind "$KIND" --min 3 -- npx vitest run' },
  ];
  const g = planGates(gates, ['scripts/run-counted.mjs'], SKILL, top);
  const kindWhy = usage(['--kind', 'jest', '--min', '3', '--', 'npx', 'jest']);
  const optionWhy = usage(['--kind', 'vitest', '--min', '3', '--floor', '2', '--', 'npx', 'vitest', 'run']);
  assert.match(kindWhy, /--kind must be one of/);
  assert.match(optionWhy, /unknown option: --floor/);
  assert.strictEqual(usage(['--kind', 'vitest', '--min', '3', '--', 'npx', 'vitest', 'run']), null);
  const fix = ": change the gate's line in .agents/harness.json";
  assert.deepStrictEqual(g.fails, [
    `kind runs run-counted with options the runtime refuses: ${kindWhy}${fix}`,
    `option runs run-counted with options the runtime refuses: ${optionWhy}${fix}`,
  ]);
  assert.deepStrictEqual(g.rewrites, [{ gate: 'kind', from: 'node scripts/run-counted.mjs', to: 'harness run run-counted' }]);
  assert.deepStrictEqual(g.blocked, []);
  const r = formatPlan({ manifest: { entries: [], skillVersion: 13 }, bindings: { gateFails: g.fails }, files: null });
  assert.ok(r.lines.includes(`MIGRATE gates FAIL ${g.fails[0]}`), r.lines.join('\n'));
  assert.strictEqual(r.lines[r.lines.length - 1], `MIGRATE BLOCKED ${g.fails[0]}`);
  assert.strictEqual(r.ready, false);
});

test('planGates P (DEC-84): a gate word naming a deleted test or a directory migrate empties fails; a directory that keeps a file passes', async () => {
  const { planGates } = await load('files-plan.mjs');
  const top = tmpTop('p');
  for (const p of ['tools/harness/a.mjs', 'tools/harness/b.mjs', 'scripts/lib/admission.mjs', 'scripts/lib/keep.mjs', 'tests/harness/old.test.mjs', 'src/app.ts']) putIn(top, p);
  gitIn(top, 'init', '-q');
  gitIn(top, 'add', '-A');
  const provided = ['scripts/lib/admission.mjs', 'tools/harness/a.mjs', 'tools/harness/b.mjs'];
  const gates = [
    { name: 'emptied', mode: 'always', cmd: 'npx eslint tools/harness' },
    { name: 'slash', mode: 'always', cmd: 'npx eslint ./tools/harness/ src' },
    { name: 'kept', mode: 'always', cmd: 'npx eslint scripts/lib src' },
    { name: 'test_dir', mode: 'always', cmd: 'npx vitest run tests/harness' },
    { name: 'test_file', mode: 'always', cmd: 'npx vitest run tests/harness/old.test.mjs' },
  ];
  const g = planGates(gates, provided, SKILL, top, [], ['tests/harness/old.test.mjs']);
  assert.deepStrictEqual(g.fails, [
    `emptied names tools/harness, which migrate empties${GATE_FIX}`,
    `slash names tools/harness, which migrate empties${GATE_FIX}`,
    `test_dir names tests/harness, which migrate empties${GATE_FIX}`,
    `test_file names tests/harness/old.test.mjs, which migrate deletes${GATE_FIX}`,
  ]);
  // a provided copy a gate names is the existing block, not a fail
  const f = planGates([{ name: 'file', mode: 'always', cmd: 'npx eslint scripts/lib/admission.mjs' }], provided, SKILL, top, [], []);
  assert.deepStrictEqual(f.fails, []);
  assert.deepStrictEqual(f.blocked, ['gate file runs scripts/lib/admission.mjs, a harness file migrate deletes: drop it or rewrite it on a harness command, then run harness migrate again']);
  // nothing deleted: nothing fails
  assert.deepStrictEqual(planGates(gates, [], SKILL, top, [], []).fails, []);
});

test('planBindings N (DEC-84): a reviewed runner at its own path is read as the run-gates source; one migrate cannot read blocks', async () => {
  const tplText = fs.readFileSync(path.join(SKILL, 'templates', 'run-gates.sh'), 'utf8');
  const RUNNER = '.agents/skills/verify/run-gates.sh';
  let text = once(tplText, "# gate lint always 'npm run -s lint'", "gate lint always 'npm run -s lint'");
  text = once(text, "# gate test always 'npm test'", "gate_counted test always '^COUNTED vitest [1-9][0-9]* passed' 'harness run run-counted --kind vitest --min 3 -- npx vitest run'");
  text = once(text, "\nKEY_EXTRA=''\n", "\nKEY_EXTRA='node --version'\n");
  const { planBindings } = await load('bindings-plan.mjs');
  const { loadHistory } = await load('history.mjs');
  const run = (body) => {
    const top = tmpTop('n');
    putIn(top, RUNNER, body);
    return planBindings({ top, manifest: { schema: 1, entries: [{ path: RUNNER, kind: 'reviewed' }] }, history: loadHistory(), runtimeDir: SKILL, aliasOf, host: 'mac', project: 'shop' });
  };
  const p = run(text);
  assert.deepStrictEqual(p.harnessJson.gates, [
    { name: 'lint', mode: 'always', cmd: 'npm run -s lint' },
    { name: 'test', mode: 'always', cmd: 'harness run run-counted --kind vitest --min 3 -- npx vitest run', counted: '^COUNTED vitest [1-9][0-9]* passed' },
  ]);
  assert.deepStrictEqual(p.harnessJson.bindings, { 'run-gates': { KEY_EXTRA: 'node --version' } });
  assert.deepStrictEqual(p.gatesRegistered, [{ path: RUNNER, count: 2 }]);
  assert.deepStrictEqual([p.blocked, p.localFixes], [[], []]);
  // a gates block migrate cannot read: never READY with no gates
  const open = run(text.replace(/^# <<< harness:gates.*$/m, ''));
  assert.strictEqual(open.harnessJson.gates, undefined);
  assert.deepStrictEqual(open.blocked, [`bind gates by hand in .agents/harness.json: ${RUNNER}, the runner the manifest keeps, registers gates outside a block migrate reads`]);
  // a reviewed shell file with neither the block nor a runner NAME is not read
  const other = run('#!/bin/sh\necho hello\n');
  assert.deepStrictEqual([other.gatesRegistered, other.blocked, other.harnessJson.gates], [[], [], undefined]);
  // with a template entry for the runner, the reviewed file is not read
  const top = tmpTop('n-both');
  putIn(top, RUNNER, text);
  putIn(top, 'scripts/run-gates.sh', tplText);
  const both = planBindings({
    top, history: loadHistory(), runtimeDir: SKILL, aliasOf, host: 'mac', project: 'shop',
    manifest: { schema: 1, entries: [{ path: RUNNER, kind: 'reviewed' }, { path: 'scripts/run-gates.sh', kind: 'generated', template: 'templates/run-gates.sh', templateSha256: sha256(tplText), sha256: sha256(tplText) }] },
  });
  assert.deepStrictEqual([both.harnessJson.gates, both.gatesRegistered], [undefined, []]);
});

test('planBindings R, Q (DEC-85): EXTRA_RULES under its [B] comment after helper code is read and blocks; a const in a rule body is no binding', async () => {
  const tpl = templates();
  if (!tpl) return;
  const helper = [
    "const H = new Set(['db-reset']);",
    'function h(argv) { return H.has(argv[1]); }',
    "export const EXTRA_RULES = [{ name: 'r', test: ({ argv }) => { const at = argv.indexOf('-f'); return h(argv) && at > 0; }, reason: 'x' }];",
  ].join('\n');
  const top = makeInstall(tpl, { extra: [{ path: '.claude/hooks/command-guard.mjs', template: CMD_GUARD, edit: (t) => once(t, 'export const EXTRA_RULES = [];', helper) }] });
  const [gl] = lineAt(top, '.claude/hooks/command-guard.mjs', 'export const EXTRA_RULES = ');
  const g = await plan(top);
  assert.strictEqual(g.blocked.length, 1, g.blocked.join('\n'));
  assert.ok(g.blocked[0].startsWith('bind command-guard.EXTRA_RULES by hand in .agents/harness.json: '), g.blocked[0]);
  assert.ok(g.blocked[0].endsWith(` at .claude/hooks/command-guard.mjs:${gl} (refused by strictB)`), g.blocked[0]);
  const names = g.unparsed.filter((u) => u.module === 'command-guard').map((u) => u.name);
  assert.ok(!names.includes('H') && !names.includes('at'), names.join(' '));
  assert.deepStrictEqual(g.stray, []);
});

test('planBindings T (DEC-85): a verbatim copy that differs from its template is edited whatever the manifest sha256 says; the date stamp is no edit', async () => {
  const tpl = templates();
  if (!tpl) return;
  const CORE = 'templates/scripts/lib/run-counted-core.mjs';
  const template = '// generated YYYY-MM-DD\nexport const x = 1;\n';
  const top = makeInstall(tpl, {
    files: [
      { path: 'scripts/lib/run-counted-core.mjs', template: CORE, text: '// generated 2026-11-08\nexport const x = 2;\n' },
      { path: 'scripts/lib/qzx-copy-core.mjs', template: CORE, text: '// generated 2026-11-08\nexport const x = 1;\n' },
    ],
  });
  // the install re-recorded sha256 for both (makeInstall's default); templateSha256 names the template
  const mp = path.join(top, '.agents', 'harness-manifest.json');
  const m = JSON.parse(fs.readFileSync(mp, 'utf8'));
  for (const e of m.entries) if (e.template === CORE) e.templateSha256 = sha256(template);
  fs.writeFileSync(mp, `${JSON.stringify(m, null, 2)}\n`);
  const p = await plan(top);
  assert.deepStrictEqual(p.edited, [{ path: 'scripts/lib/run-counted-core.mjs', template: CORE }]);
});

test('planBindings N (DEC-85 review A-2): a runner gate line outside the harness:gates block blocks with its line; the none-left guard counts it', async () => {
  const tplText = fs.readFileSync(path.join(SKILL, 'templates', 'run-gates.sh'), 'utf8');
  const RUNNER = 'tools/verify/run-gates.sh';
  const { planBindings } = await load('bindings-plan.mjs');
  const { loadHistory } = await load('history.mjs');
  const run = (body, existing = null) => {
    const top = tmpTop('n-out');
    putIn(top, RUNNER, body);
    return planBindings({ top, manifest: { schema: 1, entries: [{ path: RUNNER, kind: 'reviewed' }] }, history: loadHistory(), runtimeDir: SKILL, aliasOf, host: 'mac', project: 'shop', existing });
  };
  const outside = (lines) => `bind gates by hand in .agents/harness.json: ${RUNNER} registers gates outside the harness:gates block migrate reads (line ${lines})`;
  // no block at all: the [B] value is carried, the gates are not, and the plan blocks once
  const bare = run("#!/bin/bash\nGATE_JOBS=2 # [B]\ngate lint always 'npm run -s lint'\n  gate_counted test always '^ok' 'npm test'\n# gate off always 'true'\n");
  assert.deepStrictEqual(bare.blocked, [outside('3, 4')]);
  assert.deepStrictEqual(bare.gatesRegistered, [{ path: RUNNER, count: 2 }]);
  assert.strictEqual(bare.harnessJson.gates, undefined);
  // one gate in the block and one after it: the block's gate is carried, the other blocks
  const inBlock = once(tplText, "# gate lint always 'npm run -s lint'", "gate lint always 'npm run -s lint'");
  const mixedText = inBlock.replace(/^(# <<< harness:gates.*)$/m, "$1\ngate test always 'npm test'");
  const at = mixedText.split('\n').indexOf("gate test always 'npm test'") + 1;
  const mixed = run(mixedText);
  assert.deepStrictEqual(mixed.harnessJson.gates, [{ name: 'lint', mode: 'always', cmd: 'npm run -s lint' }]);
  assert.deepStrictEqual(mixed.blocked, [outside(String(at))]);
  assert.deepStrictEqual(mixed.gatesRegistered, [{ path: RUNNER, count: 2 }]);
  // the template itself registers no gate outside its block
  assert.deepStrictEqual(run(inBlock).blocked, []);
  // A2-1: gates bound by hand in harness.json replace the runner's, so the block is gone; an empty list binds none
  const hand = [{ name: 'unit', mode: 'fast', cmd: 'npm test' }];
  const bound = run(mixedText, { gates: hand });
  assert.deepStrictEqual([bound.blocked, bound.harnessJson.gates], [[], hand]);
  assert.deepStrictEqual(run(mixedText, { gates: [] }).blocked, [outside(String(at))]);
});

test('planGates J (DEC-85 review B-1): a self-test named against a directory the gate moves to, or a literal path that is no file, still blocks; a product path does not', async () => {
  const { planGates } = await load('files-plan.mjs');
  const top = tmpTop('j-cd');
  const self = ['scripts/lib/self.test.mjs', 'scripts/lib/two.test.mjs'];
  for (const p of [...self, 'src/lib/self.test.mjs']) putIn(top, p);
  const of = (cmd) => planGates([{ name: 'g', mode: 'full', cmd }], self, SKILL, top, self, []);
  for (const [cmd, names] of [
    ['cd scripts && node --test lib/self.test.mjs', 'lib/self.test.mjs'],
    ['cd scripts && node --test lib/*.test.mjs', 'lib/*.test.mjs'],
    ['cd ./scripts/ && node --test lib/two.test.mjs', 'lib/two.test.mjs'],
    ['npx vitest run --dir scripts lib/self.test.mjs', 'lib/self.test.mjs'],
    ['npx vitest run --dir=scripts lib/self.test.mjs', 'lib/self.test.mjs'],
    ['pushd scripts; npx vitest run lib/self.test.mjs', 'lib/self.test.mjs'],
  ]) {
    assert.deepStrictEqual(of(cmd).blocked, [NOT_PLAIN('g', names)], cmd);
  }
  for (const cmd of ['node --test src/lib/self.test.mjs', 'cd src && node --test lib/self.test.mjs', 'npx vitest run --dir src lib/self.test.mjs', 'cd "$DIR" && node --test lib/other.test.mjs']) {
    const g = of(cmd);
    assert.deepStrictEqual([g.blocked, g.fails, g.gates.length], [[], [], 1], cmd);
  }
});

test('planGates M (DEC-85 review B-5): a run-counted call with nothing after its -- fails with the runtime own message; a quoted command is not read as none', async () => {
  const { planGates } = await load('files-plan.mjs');
  const { parseArgs } = await import(pathToFileURL(path.join(SKILL, 'templates', 'scripts', 'lib', 'run-counted-core.mjs')).href);
  let why = null;
  try {
    parseArgs(['--kind', 'node', '--min', '1', '--']);
  } catch (error) {
    why = error.message;
  }
  assert.ok(why, 'the runtime refuses an empty command');
  const g = planGates([
    { name: 'empty', mode: 'always', cmd: 'harness run run-counted --kind node --min 1 --' },
    { name: 'quoted', mode: 'always', cmd: 'harness run run-counted --kind node --min 1 -- "$RUNNER"' },
  ], [], SKILL, tmpTop('m-empty'));
  assert.deepStrictEqual(g.fails, [`empty runs run-counted with options the runtime refuses: ${why}: change the gate's line in .agents/harness.json`]);
});
