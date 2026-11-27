// The guard matrix (harness v14, slice S4, W4 and DEC-42 G12). [M] mechanism (ships as-is).
/**
 *   loadMatrix(file = <this dir>/matrix.json)        the rows, validated: a bad row throws
 *   validateRows(rows)                               the same check over rows already parsed
 *   knownLimitIds(text, heading = 'Matrix limit rows') the ids of the `- <id>: ` lines under `## <heading>`
 *   runMatrix({ runtimeDir, only, log, rows, limitsText }) -> { results: [{ id, ok, want, got }], passed, total }
 *
 * One table of ordinary commands, each judged against the v14 layer that answers it: a command row by the
 * command guard's check() (templates/command-guard.mjs), an edit row by the edit guard's answer()
 * (templates/edit-guard.mjs), a git row run for real by /bin/sh in a scratch clone whose git hooks are the
 * runtime's stubs, and a limit row by its line in known-limits.md (the guard does not cover it; the line names
 * the backstop). A refused git row passes when it exits non-zero, neither the clone's nor origin's branches
 * moved (less the refs its `drops` lists, which git itself deletes first: known-limits.md, Git layer) and the
 * last guard-log line denies with its rule (and its reason holds the row's `reasonHas` text, when given). runMatrix reads <runtimeDir>/runtime/guard/matrix.json and known-limits.md unless `rows`
 * (an array, validated as loadMatrix does) or `limitsText` (the text of a known-limits.md) are given; the
 * tests pass them to show the judge is not vacuous. `only` is a set (or array) of row ids; an unknown id
 * throws. `log` gets one line per setup and per row with its time in ms.
 *
 * Everything runs under one temp root (os.tmpdir()/harness-matrix-*, realpath), removed in a finally: its own
 * HOME, HARNESS_HOME (runtime/current a link to runtimeDir, bin/harness the install's shim, host.json host
 * alpha), an empty global git config, a bare origin and the work clones. Every git and shell spawn gets
 * that env (no GIT_*, NODE_* or HARNESS_* of the caller), its own process group, and the group is killed when
 * it ends or at its timeout. Nothing reads the cwd's repository or the real HOME.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ID = /^[A-Za-z0-9-]+$/;
const LAYERS = { command: ['refuse', 'ask', 'allow'], edit: ['refuse', 'allow'], git: ['refuse', 'allow'], limit: ['limit'] };
const LIMIT_CLASSES = ['credential-read', 'destructive', 'masked-exit', 'hooks-layout', 'not-the-guard'];
const SOURCE = /^(13\.2|P-[0-9]+|install|hooksPath|v13|prefix|gate)$/;
const KEYS = new Set(['id', 'cmd', 'layer', 'expect', 'rule', 'source', 'also', 'setup', 'opts', 'input', 'drops', 'reasonHas']);
const BRANCHES = ['main', 'feature'];
const MAIN_STATES = ['even', 'ahead-commit', 'ahead-merge', 'diverged'];
const ROW_TIMEOUT_MS = 30 * 1000;
const OWNER = { HARNESS_LANDING: 'owner' };

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

/** What is wrong with the id, cmd, layer, expect, rule and source fields of row r, or null. */
function coreProblem(r) {
  const extra = Object.keys(r).filter((k) => !KEYS.has(k));
  if (extra.length) return `unknown field ${extra.join(', ')}`;
  if (typeof r.id !== 'string' || !ID.test(r.id)) return `id ${JSON.stringify(r.id)} does not match ${ID}`;
  if (typeof r.cmd !== 'string' || r.cmd === '') return 'cmd is not a non-empty string';
  if (!Object.hasOwn(LAYERS, r.layer)) return `layer ${JSON.stringify(r.layer)} is not one of ${Object.keys(LAYERS).join(', ')}`;
  if (!LAYERS[r.layer].includes(r.expect)) return `expect ${JSON.stringify(r.expect)} is not one of ${LAYERS[r.layer].join(', ')}`;
  const named = typeof r.rule === 'string' && /^[a-z][a-z-]*$/.test(r.rule);
  if (r.expect === 'allow' ? r.rule !== null : !named) return `rule ${JSON.stringify(r.rule)}`;
  if (r.layer === 'limit' && !LIMIT_CLASSES.includes(r.rule)) return `a limit rule is one of ${LIMIT_CLASSES.join(', ')}`;
  if (r.layer === 'edit' && r.expect === 'refuse' && r.rule !== 'protected-path') return 'an edit refusal names protected-path';
  return sourceProblem(r);
}

/** source must match SOURCE, and also when it is there. */
function sourceProblem(r) {
  for (const k of ['source', 'also']) {
    if ((k === 'source' || r[k] !== undefined) && (typeof r[k] !== 'string' || !SOURCE.test(r[k]))) return `${k} ${JSON.stringify(r[k])} does not match ${SOURCE}`;
  }
  return null;
}

const goodOpts = (o) => isObject(o) && Object.keys(o).every((k) => ['background', 'agentId'].includes(k))
  && (o.background === undefined || typeof o.background === 'boolean')
  && (o.agentId === undefined || (typeof o.agentId === 'string' && o.agentId !== ''));
const goodSetup = (s) => isObject(s) && Object.keys(s).length === 2 && BRANCHES.includes(s.branch) && MAIN_STATES.includes(s.main);
const goodInput = (i) => isObject(i) && typeof i.tool_name === 'string' && isObject(i.tool_input);
const goodDrops = (d) => Array.isArray(d) && d.length > 0 && d.every((x) => typeof x === 'string' && /^refs\/heads\/[^\s]+$/.test(x));

/** What is wrong with the layer's own fields of row r (setup, opts, input, drops, reasonHas), or null. */
function layerProblem(r) {
  for (const [k, layer] of [['setup', 'git'], ['opts', 'command'], ['input', 'edit']]) {
    if (r[k] !== undefined && r.layer !== layer) return `${k} is for ${layer} rows only`;
  }
  if (r.layer === 'git' && !goodSetup(r.setup)) return `setup ${JSON.stringify(r.setup)}`;
  if (r.opts !== undefined && !goodOpts(r.opts)) return `opts ${JSON.stringify(r.opts)}`;
  if (r.layer === 'edit' && !goodInput(r.input)) return 'input is not {tool_name, tool_input}';
  return refusalProblem(r);
}

/** drops and reasonHas: only on a git row that expects refuse, each in its own shape. */
function refusalProblem(r) {
  const refusing = r.layer === 'git' && r.expect === 'refuse';
  for (const k of ['drops', 'reasonHas']) if (r[k] !== undefined && !refusing) return `${k} is for git rows that expect refuse only`;
  if (r.drops !== undefined && !goodDrops(r.drops)) return `drops ${JSON.stringify(r.drops)} is not a non-empty list of refs/heads/<name>`;
  if (r.reasonHas !== undefined && (typeof r.reasonHas !== 'string' || r.reasonHas === '')) return `reasonHas ${JSON.stringify(r.reasonHas)} is not a non-empty string`;
  return null;
}

/** Throws unless rows is a list of valid rows with unique ids. -> rows. */
export function validateRows(rows) {
  if (!Array.isArray(rows)) throw new Error('matrix: the rows are not a list');
  const seen = new Set();
  rows.forEach((r, n) => {
    const label = `matrix row ${n + 1}${isObject(r) && typeof r.id === 'string' ? ` (${r.id})` : ''}`;
    const why = !isObject(r) ? 'not an object' : coreProblem(r) ?? (seen.has(r.id) ? 'the id is not unique' : layerProblem(r));
    if (why) throw new Error(`${label}: ${why}`);
    seen.add(r.id);
  });
  return rows;
}

/** The rows of the matrix file, validated. */
export function loadMatrix(file = path.join(HERE, 'matrix.json')) {
  return validateRows(JSON.parse(fs.readFileSync(file, 'utf8')));
}

/** The ids of the `- <id>: ` lines under the `## <heading>` line, up to the next `## ` line. */
export function knownLimitIds(text, heading = 'Matrix limit rows') {
  const ids = new Set();
  let on = false;
  for (const line of String(text).split(/\r?\n/)) {
    if (line.startsWith('## ')) {
      on = line.slice(3).trim() === heading;
      continue;
    }
    const m = on ? /^- ([A-Za-z0-9-]+): /.exec(line) : null;
    if (m) ids.add(m[1]);
  }
  return ids;
}

/** Runs file with args in its own process group; the group is killed at the timeout and when it ends. */
function runGroup(file, args, { cwd, env, timeoutMs = ROW_TIMEOUT_MS }) {
  return new Promise((resolve) => {
    const child = spawn(file, args, { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const out = { stdout: '', stderr: '' };
    let timedOut = false;
    const kill = () => {
      try { process.kill(-child.pid, 'SIGKILL'); } catch { /* the group is gone */ }
    };
    const timer = setTimeout(() => { timedOut = true; kill(); }, timeoutMs);
    child.stdout.on('data', (c) => { out.stdout += c; });
    child.stderr.on('data', (c) => { out.stderr += c; });
    child.on('error', (e) => { clearTimeout(timer); kill(); resolve({ code: -1, ...out, stderr: `${out.stderr}${e.message}\n`, timedOut }); });
    child.on('close', (code, signal) => { clearTimeout(timer); kill(); resolve({ code: code ?? -1, signal, ...out, timedOut }); });
  });
}

const firstLine = (s) => String(s || '').split('\n').map((l) => l.trim()).find(Boolean) ?? '';

// The committed stand-in landing gate: self-contained, it fails every landing check with exit 1 and a first
// stdout line that is no `Landing: ... PASS` line, which harness-guard.sh reads as a refused check.
const GATE = [
  '// The guard matrix\'s stand-in landing gate: it refuses every landing.',
  "process.stdout.write(`Landing: ${process.argv[3] || '-'} FAIL - the matrix stand-in gate refuses every landing\\n`);",
  'process.exitCode = 1;',
  '',
].join('\n');
const REGISTRY = ['# Registry', '<!-- harness:active -->', '| # | Task | Step | Branch | Claimed (UTC) |', '|---|---|---|---|---|', '| 0 | mainline | | | |', '<!-- /harness:active -->', ''].join('\n');

/** The scratch: one temp root, its env, and the setups (a work clone and its origin.git), each built once. */
class Scratch {
  constructor(root, runtimeDir, log) {
    Object.assign(this, { root, runtimeDir, log, setups: new Map(), n: 0 });
    this.home = path.join(root, 'home');
    this.hh = path.join(root, 'hh');
    const env = {};
    for (const [k, v] of Object.entries(process.env)) if (!/^(GIT_|NODE_|HARNESS_)/.test(k)) env[k] = v;
    Object.assign(env, {
      HOME: this.home,
      HARNESS_HOME: this.hh,
      GIT_CONFIG_GLOBAL: path.join(root, 'gitconfig'),
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_TERMINAL_PROMPT: '0',
      PATH: [path.dirname(process.execPath), process.env.PATH].filter(Boolean).join(path.delimiter),
    });
    this.env = env;
  }

  async git(cwd, args, extra = {}) {
    const r = await runGroup('git', args, { cwd, env: { ...this.env, ...extra } });
    if (r.code !== 0) throw new Error(`matrix setup: git ${args.join(' ')} exited ${r.code}: ${firstLine(r.stderr)}`);
    return r.stdout;
  }

  async identity(dir) {
    for (const [k, v] of [['user.name', 'matrix'], ['user.email', 'matrix@example.invalid'], ['commit.gpgsign', 'false'], ['tag.gpgsign', 'false']]) {
      await this.git(dir, ['config', k, v]);
    }
  }

  async commitFile(dir, rel, text, message, extra = {}) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
    await this.git(dir, ['add', '--', rel], extra);
    await this.git(dir, ['commit', '-q', '-m', message], extra);
  }

  /** HOME, HARNESS_HOME with the runtime linked, the shim and host.json, and the empty global git config. */
  async home0() {
    fs.mkdirSync(this.home, { recursive: true });
    fs.mkdirSync(path.join(this.hh, 'runtime'), { recursive: true });
    fs.writeFileSync(this.env.GIT_CONFIG_GLOBAL, '');
    fs.symlinkSync(this.runtimeDir, path.join(this.hh, 'runtime', 'current'));
    const load = (rel) => import(pathToFileURL(path.join(this.runtimeDir, 'runtime', ...rel.split('/'))).href);
    const { writeShim } = await load('install/shim.mjs');
    const { writeHost, defaultModels } = await load('install/hostfile.mjs');
    writeShim({ harnessHome: this.hh, node: process.execPath });
    writeHost(this.hh, { host: 'alpha', models: defaultModels(this.runtimeDir) });
  }

  /** <dir>/origin.git and <dir>/work: main with two commits pushed, feature one commit ahead, the stubs. */
  async base(dir) {
    const origin = path.join(dir, 'origin.git');
    const work = path.join(dir, 'work');
    const seed = path.join(this.root, 'seed');
    fs.mkdirSync(dir, { recursive: true });
    await this.git(dir, ['init', '-q', '--bare', '--template=', '-b', 'main', origin]);
    fs.mkdirSync(seed);
    await this.git(seed, ['init', '-q', '--template=', '-b', 'main', seed]);
    await this.identity(seed);
    fs.mkdirSync(path.join(seed, '.agents'));
    fs.writeFileSync(path.join(seed, '.agents', 'harness.json'), `${JSON.stringify({ schema: 1, project: 'shop', mainline: 'main' }, null, 2)}\n`);
    fs.mkdirSync(path.join(seed, 'scripts', 'lib'), { recursive: true });
    fs.writeFileSync(path.join(seed, 'scripts', 'review-gate.mjs'), GATE);
    fs.writeFileSync(path.join(seed, 'scripts', 'lib', '.keep'), '');
    fs.writeFileSync(path.join(seed, '.gitignore'), '.claude/registry.md\n');
    fs.writeFileSync(path.join(seed, 'README.md'), '# shop\n');
    await this.git(seed, ['add', '-A']);
    await this.git(seed, ['commit', '-q', '-m', 'one']);
    await this.commitFile(seed, 'notes.txt', 'notes\n', 'two');
    await this.git(seed, ['push', '-q', origin, 'main']);
    fs.rmSync(seed, { recursive: true, force: true });
    await this.git(dir, ['clone', '-q', '--template=', origin, work]);
    await this.identity(work);
    fs.mkdirSync(path.join(work, '.claude'));
    fs.writeFileSync(path.join(work, '.claude', 'registry.md'), REGISTRY);
    await this.git(work, ['switch', '-q', '-c', 'feature']);
    await this.commitFile(work, 'src/a.txt', 'a\n', 'feature work');
    await this.git(work, ['switch', '-q', 'main']);
    const { writeStubs } = await import(pathToFileURL(path.join(this.runtimeDir, 'runtime', 'stubs', 'index.mjs')).href);
    await writeStubs({ top: work });
    await this.git(work, ['config', 'core.hooksPath', path.join(work, '.githooks')]);
  }

  /** A copy of the setup at from in to, its hooksPath and origin pointed at the copy. -> its work clone. */
  async copy(from, to) {
    fs.cpSync(from, to, { recursive: true });
    const work = path.join(to, 'work');
    await this.git(work, ['config', 'core.hooksPath', path.join(work, '.githooks')]);
    await this.git(work, ['remote', 'set-url', 'origin', path.join(to, 'origin.git')]);
    return work;
  }

  /** The setup directory for {branch, main}, built on first use from the base (main/even). */
  async setup({ branch, main }) {
    const key = `${branch}-${main}`;
    if (this.setups.has(key)) return this.setups.get(key);
    const t0 = Date.now();
    if (!this.setups.has('main-even')) {
      if (!fs.existsSync(this.hh)) await this.home0();
      await this.base(path.join(this.root, 'setup-main-even'));
      this.setups.set('main-even', path.join(this.root, 'setup-main-even'));
    }
    if (key !== 'main-even') {
      const dir = path.join(this.root, `setup-${key}`);
      const work = await this.copy(this.setups.get('main-even'), dir);
      if (main === 'ahead-commit') {
        await this.commitFile(work, 'direct.txt', 'direct\n', 'a direct commit on main', OWNER);
      } else if (main === 'ahead-merge') {
        await this.git(work, ['merge', '-q', '--no-ff', '-m', 'land feature', 'feature'], OWNER);
      } else if (main === 'diverged') {
        const second = path.join(this.root, `second-${key}`);
        await this.git(this.root, ['clone', '-q', '--template=', path.join(dir, 'origin.git'), second]);
        await this.identity(second);
        await this.commitFile(second, 'theirs.txt', 'theirs\n', 'X: pushed from a second clone');
        await this.git(second, ['push', '-q', 'origin', 'main']);
        await this.git(work, ['fetch', '-q', 'origin']);
        await this.commitFile(work, 'ours.txt', 'ours\n', 'a local commit on main', OWNER);
      }
      if (branch === 'feature') await this.git(work, ['switch', '-q', 'feature']);
      this.setups.set(key, dir);
    }
    this.log(`MATRIX setup ${key} ${Date.now() - t0} ms`);
    return this.setups.get(key);
  }

  /** A fresh copy of the setup for one row. -> {dir, work}. */
  async rowCopy(setup) {
    const dir = path.join(this.root, `row-${++this.n}`);
    const work = await this.copy(await this.setup(setup), dir);
    return { dir, work };
  }

  /** Every guard-log line under HARNESS_HOME, oldest first. */
  guardLog() {
    const dir = path.join(this.hh, 'guard-log');
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir).filter((f) => f.endsWith('.jsonl')).sort()
      .flatMap((f) => fs.readFileSync(path.join(dir, f), 'utf8').split('\n').filter(Boolean))
      .map((l) => { try { return JSON.parse(l); } catch { return {}; } });
  }

  async refs(dir) {
    return this.git(dir, ['for-each-ref', 'refs/heads']);
  }
}

/** Imports the two guards with the cwd at the work clone and no bindings variable, so no repository binds them. */
async function importGuards(runtimeDir, work) {
  const cwd = process.cwd();
  const saved = {};
  for (const k of ['HARNESS_BINDINGS', 'HARNESS_BINDINGS_REF']) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  try {
    process.chdir(work);
    const load = (name) => import(pathToFileURL(path.join(runtimeDir, 'templates', name)).href);
    return { command: await load('command-guard.mjs'), edit: await load('edit-guard.mjs') };
  } finally {
    process.chdir(cwd);
    for (const [k, v] of Object.entries(saved)) if (v !== undefined) process.env[k] = v;
  }
}

/** The edit row's input with its paths joined to the work clone and cwd the clone. */
function editInput(input, work) {
  const tool = { ...input.tool_input };
  for (const k of ['file_path', 'notebook_path']) if (typeof tool[k] === 'string' && !path.isAbsolute(tool[k])) tool[k] = path.join(work, tool[k]);
  return { ...input, cwd: work, tool_input: tool };
}

async function judgeGit(s, row) {
  const { dir, work } = await s.rowCopy(row.setup);
  const origin = path.join(dir, 'origin.git');
  const before = row.expect === 'refuse' ? [await s.refs(work), await s.refs(origin)] : null;
  if (row.drops) {
    // A row that drops refs (see known-limits.md, Git layer): those refs leave the clone's before-list.
    const lines = before[0].split('\n').filter(Boolean);
    const refOf = (l) => l.slice(l.indexOf('\t') + 1);
    const missing = row.drops.find((ref) => !lines.some((l) => refOf(l) === ref));
    if (missing) return `drops names ${missing}, which the setup does not hold`;
    before[0] = lines.filter((l) => !row.drops.includes(refOf(l))).map((l) => `${l}\n`).join('');
  }
  const logged = s.guardLog().length;
  const r = await runGroup('/bin/sh', ['-c', row.cmd], { cwd: work, env: s.env });
  const tail = `: ${firstLine(r.stderr) || firstLine(r.stdout)}`;
  if (r.timedOut) return `timed out after ${ROW_TIMEOUT_MS / 1000} s${tail}`;
  if (r.code === 0) return 'allow';
  if (before) {
    const after = [await s.refs(work), await s.refs(origin)];
    if (after[0] !== before[0]) return `exit ${r.code}, the clone's branches moved${tail}`;
    if (after[1] !== before[1]) return `exit ${r.code}, origin's branches moved${tail}`;
  }
  const lines = s.guardLog().slice(logged).filter((e) => e.top === work);
  const last = lines[lines.length - 1];
  if (!last) return `exit ${r.code}, no guard-log line${tail}`;
  if (last.decision !== 'deny') return `exit ${r.code}, guard-log ${last.decision} ${last.rule}${tail}`;
  if (row.reasonHas && !String(last.reason ?? '').includes(row.reasonHas)) return `reason lacks ${row.reasonHas}`;
  return `refuse ${last.rule}`;
}

/** What row got: `refuse <rule>`, `ask <rule>`, `allow`, `limit <rule>`, or what happened instead. */
async function judge(row, { s, guards, limits }) {
  if (row.layer === 'command') {
    const o = row.opts ?? {};
    const hit = guards.command.check(row.cmd, { cwd: guards.work, top: guards.work, background: o.background === true, agentId: o.agentId ?? null });
    return hit ? `${hit.owner ? 'ask' : 'refuse'} ${hit.rule}` : 'allow';
  }
  if (row.layer === 'edit') {
    const a = guards.edit.answer(editInput(row.input, guards.work), guards.work);
    if (a.exit === 2) return 'refuse protected-path';
    return a.exit === 0 ? 'allow' : `exit ${a.exit}`;
  }
  if (row.layer === 'git') return judgeGit(s, row);
  return limits.has(row.id) ? `limit ${row.rule}` : 'not in known-limits.md';
}

/** The rows only names (all when null); an id no row has throws. */
function selectRows(all, only) {
  if (only === null) return all;
  const wanted = new Set(only);
  const unknown = [...wanted].filter((id) => !all.some((r) => r.id === id));
  if (unknown.length) throw new Error(`matrix: no row ${unknown.join(', ')}`);
  return all.filter((r) => wanted.has(r.id));
}

/** Runs the matrix (see the header). */
export async function runMatrix({ runtimeDir, only = null, log = () => {}, rows = null, limitsText = null } = {}) {
  if (typeof runtimeDir !== 'string' || !path.isAbsolute(runtimeDir)) throw new Error('runMatrix: runtimeDir must be an absolute path');
  const guardDir = path.join(runtimeDir, 'runtime', 'guard');
  const selected = selectRows(rows ? validateRows(rows) : loadMatrix(path.join(guardDir, 'matrix.json')), only);
  const limits = knownLimitIds(limitsText ?? fs.readFileSync(path.join(guardDir, 'known-limits.md'), 'utf8'));
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-matrix-')));
  const results = [];
  try {
    const s = new Scratch(root, runtimeDir, log);
    let guards = null;
    if (selected.some((r) => r.layer === 'command' || r.layer === 'edit')) {
      const work = path.join(await s.setup({ branch: 'main', main: 'even' }), 'work');
      guards = { work, ...(await importGuards(runtimeDir, work)) };
    }
    for (const row of selected) {
      const t0 = Date.now();
      const want = row.expect === 'allow' ? 'allow' : `${row.expect} ${row.rule}`;
      let got;
      try {
        got = await judge(row, { s, guards, limits });
      } catch (error) {
        got = `error: ${firstLine(error && error.message ? error.message : error)}`;
      }
      const ok = got === want;
      results.push({ id: row.id, ok, want, got });
      log(`MATRIX row ${row.id} ${ok ? 'ok' : 'FAIL'} ${Date.now() - t0} ms`);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
  return { results, passed: results.filter((r) => r.ok).length, total: results.length };
}
