/**
 * Tests for the harness runtime's host wiring (skills/harness-bootstrap/runtime/wire/): the hook rows in
 * Claude Code, Codex and ZCode user settings, the owner's hooks kept, backups, refusal of invalid JSON,
 * the EnterWorktree allow entry, the Codex agent files, unwire, and isOurs.
 * Every case runs on a temp HOME under os.tmpdir(); none reads or writes the real home.
 */

const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, '..', '..');
const WIRE = path.join(ROOT, 'skills', 'harness-bootstrap', 'runtime', 'wire');
const load = name => import(pathToFileURL(path.join(WIRE, name)).href);

// Every temp dir this file makes, removed when the process exits.
const TEMP_DIRS = [];
process.on('exit', () => {
  for (const d of TEMP_DIRS) fs.rmSync(d, { recursive: true, force: true });
});

// A guard: anything that falls back to the process home lands in a temp dir, never the real one.
process.env.HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'harness-wire-guard-'));
TEMP_DIRS.push(process.env.HOME);

function tmpHome() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-wire-home-')));
  TEMP_DIRS.push(dir);
  return dir;
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

const sorted = a => [...a].sort();
const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8'));
const backupsOf = file => fs.readdirSync(path.dirname(file)).filter(f => f.startsWith(`${path.basename(file)}.harness-bak-`));

function layout(home) {
  const harnessHome = path.join(home, '.agents', 'harness');
  return { home, harnessHome, shim: path.join(harnessHome, 'bin', 'harness'), runtimeDir: path.join(harnessHome, 'runtime', 'current') };
}

const OWNER_PRE = { matcher: 'Bash', hooks: [{ type: 'command', command: '/usr/bin/python3 "$HOME/.claude/hooks/shop-guard.py"', timeout: 10 }] };
const OWNER_POST = { matcher: 'Bash', hooks: [{ type: 'command', command: '/usr/bin/python3 "$HOME/.claude/hooks/shop-redact.py"', timeout: 10 }] };

function ownerSettings(extraPre = []) {
  return {
    env: { SHOP_FLAG: 'on' },
    permissions: { allow: ['Bash(node ledger.mjs:*)'], defaultMode: 'auto' },
    model: 'opus',
    hooks: { PreToolUse: [OWNER_PRE, ...extraPre], PostToolUse: [OWNER_POST] },
    statusLine: { type: 'command', command: 'bash statusline.sh' },
  };
}

/** Every (event, matcher, command) of ours, as `Event|matcher|hook` strings, with counts. */
function oursIn(hooks, isOurs) {
  const out = [];
  for (const [event, groups] of Object.entries(hooks ?? {})) {
    for (const g of groups) {
      for (const h of g.hooks) {
        if (isOurs(h.command)) out.push(`${event}|${g.matcher ?? ''}|${h.command.split(' hook ')[1]}|${h.timeout}`);
      }
    }
  }
  return out.sort();
}

const CLAUDE_ROWS = [
  'PostToolUse||context-budget|10',
  'PreToolUse|Bash|command-guard|10',
  'PreToolUse|Edit|Write|MultiEdit|NotebookEdit|edit-guard|10',
  'SessionStart||leftover-processes|30',
  'SessionStart|startup|resume|clear|compact|session-resume|10',
  'Stop||leftover-processes|30',
  'UserPromptSubmit||context-budget|10',
  'UserPromptSubmit||leftover-processes|30',
  'UserPromptSubmit||session-resume|10',
];

test('Claude: wire adds every row once, keeps the owner, drops a stale entry, backs up once, allows EnterWorktree', async () => {
  const { wireAll, isOurs } = await load('index.mjs');
  const L = layout(tmpHome());
  const stale = { matcher: 'Bash', hooks: [{ type: 'command', command: '"/old/place/bin/harness" hook command-guard', timeout: 10 }] };
  const before = ownerSettings([stale]);
  const file = path.join(L.home, '.claude', 'settings.json');
  writeJson(file, before);

  const first = wireAll({ ...L, hosts: { claude: true } });
  const after = readJson(file);
  assert.deepStrictEqual(oursIn(after.hooks, isOurs), [...CLAUDE_ROWS].sort());
  assert.ok(!JSON.stringify(after).includes('/old/place/'), 'the stale shim entry is removed');
  assert.deepStrictEqual(after.hooks.PreToolUse[0], OWNER_PRE, 'owner PreToolUse hook kept, first');
  assert.deepStrictEqual(after.hooks.PostToolUse[0], OWNER_POST, 'owner PostToolUse hook kept, first');
  for (const key of ['env', 'model', 'statusLine']) assert.deepStrictEqual(after[key], before[key]);
  assert.deepStrictEqual(Object.keys(after), Object.keys(before));
  assert.deepStrictEqual(after.permissions, { allow: ['Bash(node ledger.mjs:*)', 'EnterWorktree'], defaultMode: 'auto' });
  assert.ok(after.hooks.PreToolUse[1].hooks[0].command.startsWith(`"${L.shim}" hook `));
  assert.strictEqual(backupsOf(file).length, 1);
  assert.deepStrictEqual(readJson(path.join(path.dirname(file), backupsOf(file)[0])), before);
  assert.strictEqual(first.backups.length, 1);
  assert.ok(first.lines.includes('WIRE claude added 9 removed 1 unchanged 0'), first.lines.join('\n'));

  const text = fs.readFileSync(file, 'utf8');
  const second = wireAll({ ...L, hosts: { claude: true } });
  assert.ok(second.lines.includes('WIRE claude added 0 removed 0 unchanged 9'), second.lines.join('\n'));
  assert.ok(second.lines.includes('WIRE claude allow EnterWorktree present'));
  assert.strictEqual(fs.readFileSync(file, 'utf8'), text);
  assert.strictEqual(backupsOf(file).length, 1, 'no new backup');
  assert.deepStrictEqual(second.backups, []);
});

test('planHooks is idempotent and never mutates its input', async () => {
  const { planHooks, hookRows } = await load('settings-merge.mjs');
  const current = { PreToolUse: [OWNER_PRE] };
  const copy = structuredClone(current);
  const shim = '/tmp/h/bin/harness';
  const a = planHooks(current, hookRows('claude'), { shim });
  assert.deepStrictEqual(current, copy);
  const b = planHooks(a.next, hookRows('claude'), { shim });
  assert.deepStrictEqual(b.next, a.next);
  assert.deepStrictEqual([b.added.length, b.removed.length, b.unchanged.length], [0, 0, 9]);
  // An owner group that also holds one of ours keeps its owner hook when ours goes.
  const mixed = { Stop: [{ hooks: [{ type: 'command', command: 'ledger-stop' }, { type: 'command', command: '/x/bin/harness hook session-resume' }] }] };
  const c = planHooks(mixed, [], { shim });
  assert.deepStrictEqual(c.next, { Stop: [{ hooks: [{ type: 'command', command: 'ledger-stop' }] }] });
  assert.deepStrictEqual(c.removed, ['Stop * session-resume']);
});

test('an invalid JSON settings file is refused and left untouched', async () => {
  const { wireAll } = await load('index.mjs');
  const L = layout(tmpHome());
  const file = path.join(L.home, '.claude', 'settings.json');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '{ "model": "opus", ');
  const zfile = path.join(L.home, '.zcode', 'cli', 'config.json');
  writeJson(zfile, { plugins: {} });
  assert.throws(() => wireAll({ ...L, hosts: { claude: true, zcode: true } }), err => err.message.includes(file));
  assert.strictEqual(fs.readFileSync(file, 'utf8'), '{ "model": "opus", ');
  assert.deepStrictEqual(backupsOf(file), []);
  assert.deepStrictEqual(readJson(zfile), { plugins: {} }, 'no host is written when one refuses');
});

test('a missing settings file is created; a missing .codex dir means Codex is not wired', async () => {
  const { wireAll, detectHosts, isOurs } = await load('index.mjs');
  const L = layout(tmpHome());
  fs.mkdirSync(path.join(L.home, '.claude'));
  assert.deepStrictEqual(detectHosts(L.home), { claude: true, codex: false, zcode: false });
  const res = wireAll(L);
  const file = path.join(L.home, '.claude', 'settings.json');
  const after = readJson(file);
  assert.deepStrictEqual(oursIn(after.hooks, isOurs), [...CLAUDE_ROWS].sort());
  assert.deepStrictEqual(after.permissions, { allow: ['EnterWorktree'] });
  assert.deepStrictEqual(res.backups, []);
  assert.ok(!fs.existsSync(path.join(L.home, '.codex')));
  assert.ok(res.lines.includes('WIRE codex SKIP not selected or not detected'));
});

test('dry run writes nothing and says what it would do', async () => {
  const { wireAll } = await load('index.mjs');
  const L = layout(tmpHome());
  const file = path.join(L.home, '.claude', 'settings.json');
  writeJson(file, ownerSettings());
  const text = fs.readFileSync(file, 'utf8');
  const res = wireAll({ ...L, hosts: { claude: true }, dryRun: true });
  assert.strictEqual(fs.readFileSync(file, 'utf8'), text);
  assert.deepStrictEqual(backupsOf(file), []);
  assert.ok(res.lines.includes('WIRE claude added 9 removed 0 unchanged 0 (dry run)'));
  assert.ok(res.lines.includes('WIRE claude would add PreToolUse Bash command-guard'));
});

test('ZCode keeps plugins and gets {enabled, events}; Codex gets its rows', async () => {
  const { wireAll, isOurs } = await load('index.mjs');
  const L = layout(tmpHome());
  const zfile = path.join(L.home, '.zcode', 'cli', 'config.json');
  const plugins = { enabledPlugins: { 'shop@market': true }, options: {} };
  writeJson(zfile, { plugins });
  fs.mkdirSync(path.join(L.home, '.codex'));
  const res = wireAll(L);
  const z = readJson(zfile);
  assert.deepStrictEqual(Object.keys(z), ['plugins', 'hooks']);
  assert.deepStrictEqual(z.plugins, plugins);
  assert.strictEqual(z.hooks.enabled, true);
  assert.deepStrictEqual(oursIn(z.hooks.events, isOurs), sorted([
    'PreToolUse|Bash|command-guard|10',
    'PreToolUse|Edit|Write|edit-guard|10',
    'SessionStart|startup|resume|clear|compact|session-resume|10',
    'UserPromptSubmit||leftover-processes|30',
    'UserPromptSubmit||session-resume|10',
  ]));
  const c = readJson(path.join(L.home, '.codex', 'hooks.json'));
  assert.deepStrictEqual(oursIn(c.hooks, isOurs), sorted([
    'PreToolUse|Bash|command-guard|10',
    'PreToolUse|apply_patch|Edit|Write|edit-guard|10',
    'SessionStart||leftover-processes|30',
    'SessionStart|startup|resume|clear|compact|session-resume|10',
    'Stop||leftover-processes|30',
    'UserPromptSubmit||leftover-processes|30',
    'UserPromptSubmit||session-resume|10',
  ]));
  assert.ok(res.lines.includes('WIRE zcode added 5 removed 0 unchanged 0'));
  assert.ok(res.lines.includes('WIRE codex added 7 removed 0 unchanged 0'));
  assert.ok(res.lines.includes('WIRE claude SKIP not selected or not detected'));
});

const AUDITOR_MD = [
  '---',
  'name: claim-auditor',
  'description: "Checks each claim of a shop report against the diff"',
  'tools: Read, Grep, Glob',
  'model: sonnet',
  '---',
  '',
  'You audit claims. A literal """ triple quote and a C:\\ledger path stay as written.',
  '',
].join('\n');
const IMPLEMENTER_MD = ['---', 'name: implementer', 'description: >', '  Builds one ledger slice', '  from its spec.', 'tools: Read, Edit, Bash', 'model: opus', '---', 'Build the slice.', ''].join('\n');
const MODELS = {
  claude: { main: { model: 'opus', effort: 'high' }, bounded: { model: 'sonnet', effort: 'high' }, second: 'codex' },
  codex: { main: { model: 'shop-main-model', effort: 'high' }, bounded: { model: 'shop-bounded-model', effort: 'high' }, second: 'claude' },
};

/** Decode a TOML multi-line basic string body enough for the escapes agents.mjs writes. */
function tomlMultilineValue(text, key) {
  const start = text.indexOf(`${key} = """\n`);
  assert.ok(start >= 0, `${key} present`);
  const from = start + key.length + 7;
  const end = text.indexOf('\n"""', from);
  const raw = text.slice(from, end + 1);
  return raw.replace(/\\(u[0-9a-f]{4}|.)/g, (_, c) => (c[0] === 'u' ? String.fromCharCode(parseInt(c.slice(1), 16)) : c));
}

function agentSources(L) {
  const dir = path.join(L.runtimeDir, 'agents');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'claim-auditor.md'), AUDITOR_MD);
  fs.writeFileSync(path.join(dir, 'implementer.md'), IMPLEMENTER_MD);
}

test('Codex agents: generated from the agent files, a foreign toml kept, unwire removes ours only', async () => {
  const { wireAll, unwireAll } = await load('index.mjs');
  const { GENERATED } = await load('agents.mjs');

  const A = layout(tmpHome());
  fs.mkdirSync(path.join(A.home, '.codex'));
  agentSources(A);
  const res = wireAll({ ...A, models: MODELS });
  assert.ok(res.lines.includes('WIRE agents written 2 kept-foreign 0'), res.lines.join('\n'));
  const auditor = fs.readFileSync(path.join(A.home, '.codex', 'agents', 'claim-auditor.toml'), 'utf8');
  const implementer = fs.readFileSync(path.join(A.home, '.codex', 'agents', 'implementer.toml'), 'utf8');
  assert.ok(auditor.startsWith(`${GENERATED}claim-auditor.md; edits are overwritten\n`));
  assert.match(auditor, /^name = "claim-auditor"$/m);
  assert.match(auditor, /^model = "shop-bounded-model"$/m);
  assert.match(auditor, /^model_reasoning_effort = "high"$/m);
  assert.match(auditor, /^sandbox_mode = "read-only"$/m);
  assert.match(auditor, /^description = "Checks each claim of a shop report against the diff"$/m);
  assert.strictEqual(tomlMultilineValue(auditor, 'developer_instructions'), 'You audit claims. A literal """ triple quote and a C:\\ledger path stay as written.\n');
  assert.ok(!auditor.includes('literal """'), 'the triple quote is escaped');
  assert.match(implementer, /^model = "shop-main-model"$/m);
  assert.match(implementer, /^sandbox_mode = "workspace-write"$/m);
  assert.match(implementer, /^description = "Builds one ledger slice from its spec\."$/m);
  assert.strictEqual(tomlMultilineValue(implementer, 'developer_instructions'), 'Build the slice.\n');
  const again = wireAll({ ...A, models: MODELS });
  assert.ok(again.lines.includes('WIRE agents written 0 kept-foreign 0'));

  const B = layout(tmpHome());
  agentSources(B);
  const foreign = path.join(B.home, '.codex', 'agents', 'implementer.toml');
  fs.mkdirSync(path.dirname(foreign), { recursive: true });
  fs.writeFileSync(foreign, 'name = "implementer"\ndeveloper_instructions = "the owner\'s own"\n');
  const resB = wireAll({ ...B, models: MODELS });
  assert.ok(resB.lines.includes('WIRE agents written 1 kept-foreign 1'), resB.lines.join('\n'));
  assert.ok(resB.lines.includes(`WIRE agents kept-foreign ${foreign}`));
  assert.strictEqual(fs.readFileSync(foreign, 'utf8'), 'name = "implementer"\ndeveloper_instructions = "the owner\'s own"\n');
  const un = unwireAll({ home: B.home, shim: B.shim });
  assert.ok(un.lines.includes('WIRE agents removed 1 kept-foreign 1'), un.lines.join('\n'));
  assert.ok(!fs.existsSync(path.join(B.home, '.codex', 'agents', 'claim-auditor.toml')));
  assert.ok(fs.existsSync(foreign));
});

test('unwireAll after wireAll restores each file to its pre-wire value', async () => {
  const { wireAll, unwireAll } = await load('index.mjs');
  const L = layout(tmpHome());
  const cfile = path.join(L.home, '.claude', 'settings.json');
  const zfile = path.join(L.home, '.zcode', 'cli', 'config.json');
  const kfile = path.join(L.home, '.codex', 'hooks.json');
  const claudeBefore = ownerSettings();
  const zBefore = { plugins: { enabledPlugins: { 'ledger@market': true } } };
  writeJson(cfile, claudeBefore);
  writeJson(zfile, zBefore);
  fs.mkdirSync(path.join(L.home, '.codex'));
  agentSources(L);

  wireAll({ ...L, models: MODELS });
  assert.ok(fs.existsSync(kfile));
  const res = unwireAll({ home: L.home, shim: L.shim });
  assert.deepStrictEqual(readJson(cfile), claudeBefore);
  assert.deepStrictEqual(readJson(zfile), zBefore);
  assert.ok(!fs.existsSync(kfile), 'the hooks.json the harness made is gone');
  assert.ok(!fs.existsSync(path.join(L.home, '.codex', 'agents')));
  assert.ok(res.lines.includes('WIRE claude added 0 removed 9 unchanged 0'), res.lines.join('\n'));
  assert.ok(res.lines.includes('WIRE claude allow EnterWorktree removed'));
  assert.ok(res.lines.includes('WIRE zcode added 0 removed 5 unchanged 0'));
  assert.ok(res.lines.includes('WIRE codex added 0 removed 7 unchanged 0'));
  assert.ok(!fs.existsSync(path.join(L.harnessHome, 'wired.json')), 'the record goes with the unwire');
  const twice = unwireAll({ home: L.home, shim: L.shim });
  assert.ok(twice.lines.includes('WIRE claude added 0 removed 0 unchanged 0'));
  assert.deepStrictEqual(twice.backups, []);
});

test('wire records what it added; a dry run writes no record', async () => {
  const { wireAll } = await load('index.mjs');
  const L = layout(tmpHome());
  writeJson(path.join(L.home, '.claude', 'settings.json'), ownerSettings());
  fs.mkdirSync(path.join(L.home, '.codex'));
  writeJson(path.join(L.home, '.zcode', 'cli', 'config.json'), { plugins: {} });
  const record = path.join(L.harnessHome, 'wired.json');
  wireAll({ ...L, dryRun: true });
  assert.ok(!fs.existsSync(record));
  wireAll(L);
  assert.deepStrictEqual(readJson(record), {
    schema: 1,
    claude: { allowAdded: true, hooksKeyBefore: true },
    codex: { fileCreated: true, hooksKeyBefore: false },
    zcode: { keyAdded: true, enabledBefore: null },
  });
});

test('(a) an EnterWorktree the owner already had stays through wire and unwire', async () => {
  const { wireAll, unwireAll } = await load('index.mjs');
  const L = layout(tmpHome());
  const file = path.join(L.home, '.claude', 'settings.json');
  const before = ownerSettings();
  before.permissions.allow.push('EnterWorktree');
  writeJson(file, before);
  const w = wireAll({ ...L, hosts: { claude: true } });
  assert.ok(w.lines.includes('WIRE claude allow EnterWorktree present'));
  const u = unwireAll({ home: L.home, shim: L.shim, hosts: { claude: true } });
  assert.ok(u.lines.includes('WIRE claude allow EnterWorktree kept'), u.lines.join('\n'));
  assert.deepStrictEqual(readJson(file), before);
});

test('(b) an owner\'s empty Codex hooks.json stays in place through wire and unwire', async () => {
  const { wireAll, unwireAll } = await load('index.mjs');
  const L = layout(tmpHome());
  const file = path.join(L.home, '.codex', 'hooks.json');
  writeJson(file, {});
  wireAll({ ...L, hosts: { codex: true } });
  assert.strictEqual(readJson(file).hooks.PreToolUse.length, 2);
  unwireAll({ home: L.home, shim: L.shim, hosts: { codex: true } });
  assert.ok(fs.existsSync(file), 'the owner\'s file is kept');
  assert.deepStrictEqual(readJson(file), {});
});

test('(b) an owner\'s empty `hooks` key comes back, for Claude Code and Codex', async () => {
  const { wireAll, unwireAll } = await load('index.mjs');
  for (const [host, rel, extra] of [
    ['claude', ['.claude', 'settings.json'], { model: 'opus' }],
    ['codex', ['.codex', 'hooks.json'], {}],
  ]) {
    const L = layout(tmpHome());
    const file = path.join(L.home, ...rel);
    const before = { ...extra, hooks: {} };
    writeJson(file, before);
    wireAll({ ...L, hosts: { [host]: true } });
    assert.strictEqual(readJson(path.join(L.harnessHome, 'wired.json'))[host].hooksKeyBefore, true);
    unwireAll({ home: L.home, shim: L.shim, hosts: { [host]: true } });
    assert.deepStrictEqual(readJson(file), before, host);
    // With no record, an emptied `hooks` key stays even where the key was absent before.
    const M = layout(tmpHome());
    const mfile = path.join(M.home, ...rel);
    writeJson(mfile, { ...extra });
    wireAll({ ...M, hosts: { [host]: true } });
    fs.unlinkSync(path.join(M.harnessHome, 'wired.json'));
    unwireAll({ home: M.home, shim: M.shim, hosts: { [host]: true } });
    assert.deepStrictEqual(readJson(mfile).hooks, {}, `${host} without a record`);
  }
});

test('(c) with no record, unwire removes only our rows and agents', async () => {
  const { wireAll, unwireAll, isOurs } = await load('index.mjs');
  const L = layout(tmpHome());
  const cfile = path.join(L.home, '.claude', 'settings.json');
  const zfile = path.join(L.home, '.zcode', 'cli', 'config.json');
  const kfile = path.join(L.home, '.codex', 'hooks.json');
  writeJson(cfile, ownerSettings());
  writeJson(zfile, { plugins: {} });
  fs.mkdirSync(path.join(L.home, '.codex'));
  agentSources(L);
  wireAll({ ...L, models: MODELS });
  fs.unlinkSync(path.join(L.harnessHome, 'wired.json'));
  const res = unwireAll({ home: L.home, shim: L.shim });
  assert.ok(res.lines.includes('WIRE record none: kept allow, files, zcode enabled'), res.lines.join('\n'));
  assert.ok(res.lines.includes('WIRE claude allow EnterWorktree kept'));
  const c = readJson(cfile);
  assert.deepStrictEqual(oursIn(c.hooks, isOurs), []);
  assert.deepStrictEqual(c.hooks, ownerSettings().hooks);
  assert.deepStrictEqual(c.permissions.allow, ['Bash(node ledger.mjs:*)', 'EnterWorktree']);
  assert.ok(fs.existsSync(kfile), 'hooks.json kept without a record');
  assert.deepStrictEqual(oursIn(readJson(kfile).hooks, isOurs), []);
  assert.deepStrictEqual(readJson(zfile), { plugins: {}, hooks: { enabled: true, events: {} } });
  assert.ok(!fs.existsSync(path.join(L.home, '.codex', 'agents')));
});

test('(d) the record is sticky: wire, wire again, unwire restores the original', async () => {
  const { wireAll, unwireAll } = await load('index.mjs');
  const L = layout(tmpHome());
  const cfile = path.join(L.home, '.claude', 'settings.json');
  const zfile = path.join(L.home, '.zcode', 'cli', 'config.json');
  const kfile = path.join(L.home, '.codex', 'hooks.json');
  const claudeBefore = ownerSettings();
  const zBefore = { plugins: { options: {} } };
  writeJson(cfile, claudeBefore);
  writeJson(zfile, zBefore);
  fs.mkdirSync(path.join(L.home, '.codex'));
  wireAll(L);
  const first = readJson(path.join(L.harnessHome, 'wired.json'));
  wireAll(L);
  assert.deepStrictEqual(readJson(path.join(L.harnessHome, 'wired.json')), first);
  unwireAll({ home: L.home, shim: L.shim });
  assert.deepStrictEqual(readJson(cfile), claudeBefore);
  assert.deepStrictEqual(readJson(zfile), zBefore);
  assert.ok(!fs.existsSync(kfile));
});

test('(e) ZCode enabled false before the wire returns to false on unwire', async () => {
  const { wireAll, unwireAll } = await load('index.mjs');
  const L = layout(tmpHome());
  const zfile = path.join(L.home, '.zcode', 'cli', 'config.json');
  const owner = { matcher: 'Bash', hooks: [{ type: 'command', command: 'ledger-check', timeout: 5 }] };
  const before = { plugins: {}, hooks: { enabled: false, events: { PreToolUse: [owner] } } };
  writeJson(zfile, before);
  wireAll({ ...L, hosts: { zcode: true } });
  assert.strictEqual(readJson(zfile).hooks.enabled, true);
  wireAll({ ...L, hosts: { zcode: true } });
  assert.deepStrictEqual(readJson(path.join(L.harnessHome, 'wired.json')).zcode, { keyAdded: false, enabledBefore: false });
  unwireAll({ home: L.home, shim: L.shim, hosts: { zcode: true } });
  assert.deepStrictEqual(readJson(zfile), before);
});

test('isOurs: quoted and unquoted shim paths are ours; lookalikes are not', async () => {
  const { isOurs } = await load('index.mjs');
  const table = [
    ['"/home/shop/.agents/harness/bin/harness" hook command-guard', true],
    ['/home/shop/.agents/harness/bin/harness hook edit-guard', true],
    ['"/opt/ledger/bin/harness" hook context-budget', true],
    ['/opt/ledger/bin/harness hook leftover-processes', true],
    ['"/opt/ledger/bin/harness" hook session-resume', true],
    ['"/opt/ledger/bin/harness" hook retired-hook', false],
    ['"/opt/ledger/bin/harness" hook command-guard --verbose', false],
    ['/opt/ledger/bin/harness-x hook command-guard', false],
    ['node "$CLAUDE_PROJECT_DIR/.claude/hooks/command-guard.mjs"', false],
    ['/usr/bin/python3 "$HOME/.claude/hooks/shop-guard.py"', false],
    ['harness hook command-guard', false],
    [undefined, false],
  ];
  for (const [command, want] of table) assert.strictEqual(isOurs(command), want, String(command));
});

test('an owner command that only mentions a shim hook call is the owner\'s: wire keeps it byte for byte', async () => {
  const { wireAll, isOurs } = await load('index.mjs');
  const L = layout(tmpHome());
  const file = path.join(L.home, '.claude', 'settings.json');
  const ownerStop = { hooks: [{ type: 'command', command: 'echo /owner/bin/harness hook session-resume' }] };
  writeJson(file, { hooks: { Stop: [ownerStop] } });
  const res = wireAll({ ...L, hosts: { claude: true } });
  assert.ok(res.lines.includes('WIRE claude added 9 removed 0 unchanged 0'), res.lines.join('\n'));
  const after = readJson(file);
  assert.strictEqual(JSON.stringify(after.hooks.Stop[0]), JSON.stringify(ownerStop), 'the owner Stop entry changed');
  assert.ok(fs.readFileSync(file, 'utf8').includes('"command": "echo /owner/bin/harness hook session-resume"'));
  assert.strictEqual(isOurs('echo /owner/bin/harness hook session-resume'), false);
  assert.strictEqual(isOurs('cd /tmp && /owner/bin/harness hook session-resume'), false);
  assert.strictEqual(isOurs('"/owner/x" "/owner/bin/harness" hook session-resume'), false);
  assert.strictEqual(isOurs(`"${L.shim}" hook session-resume`), true);
  assert.strictEqual(isOurs(`${L.shim} hook session-resume`), true);
});

test('hookRows: per-host tables', async () => {
  const { hookRows } = await load('index.mjs');
  assert.strictEqual(hookRows('claude').length, 9);
  assert.strictEqual(hookRows('codex').length, 7);
  assert.strictEqual(hookRows('zcode').length, 5);
  assert.ok(!hookRows('zcode').some(r => r.hook === 'context-budget'));
  assert.ok(!hookRows('codex').some(r => r.hook === 'context-budget'));
  assert.throws(() => hookRows('shop'), /unknown host/);
});
