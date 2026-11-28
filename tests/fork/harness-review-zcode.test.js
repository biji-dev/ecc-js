/**
 * Tests for the iteration review's ZCode source (biji-dev/ecc-js): a synthetic ZCode database read
 * into Session records — usage by family, turns, tools with marks, refusals and waits, prompts by
 * initiator, subagents by parent_id or task link, the root and window filters, a node without
 * node:sqlite or a missing database (an unread entry, never a throw), and the database left untouched.
 */

const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');

const ROOT = path.join(__dirname, '..', '..');
const REVIEW = path.join(ROOT, 'skills', 'harness-bootstrap', 'runtime', 'review');
const READER = path.join(REVIEW, 'sources', 'zcode.mjs');
const FIXTURE = path.join(REVIEW, 'fixture-zcode.test.mjs');

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    console.log(`  ✓ ${name}`);
    passed += 1;
  } catch (error) {
    console.log(`  ✗ ${name}`);
    console.log(`    Error: ${error.message}`);
    failed += 1;
  }
}

const cleanup = [];
function tmp(prefix) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
  cleanup.push(dir);
  return dir;
}

const T0 = Date.UTC(2026, 10, 20, 9, 0, 0);
const MIN = 60_000;
const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

(async () => {
  console.log('\nharness-bootstrap review: ZCode source');
  const { DatabaseSync } = await import('node:sqlite');
  const reader = await import(pathToFileURL(READER).href);
  const z = await import(pathToFileURL(FIXTURE).href);

  const base = tmp('review-zcode-');
  const shop = path.join(base, 'Projects', 'shop');
  const shopTwo = path.join(base, 'Projects', 'shop-two');
  const dbFile = path.join(base, 'db.sqlite');
  const S = 's-main';

  z.writeZcodeDb(
    dbFile,
    {
      sessions: [
        z.zSession({ id: S, directory: shop, created: T0, updated: T0 + 60 * MIN }),
        z.zSession({ id: 's-child', directory: shop, created: T0 + 10 * MIN, updated: T0 + 20 * MIN, parent: S }),
        z.zSession({ id: 's-linked', directory: path.join(shop, 'packages', 'web'), created: T0 + 12 * MIN, updated: T0 + 22 * MIN }),
        z.zSession({ id: 's-two', directory: shopTwo, created: T0, updated: T0 + 30 * MIN }),
        z.zSession({ id: 's-old', directory: shop, created: T0 - 3 * 24 * 60 * MIN, updated: T0 - 2 * 24 * 60 * MIN }),
        z.zSession({ id: 's-wait', directory: shop, created: T0 + 30 * MIN, updated: T0 + 40 * MIN }),
      ],
      message: [
        z.zUserMessage({ id: 'm1', session: S, t: T0 + MIN }),
        z.zUserMessage({ id: 'm2', session: S, t: T0 + 2 * MIN, synthetic: true }),
        z.zUserMessage({ id: 'm3', session: S, t: T0 + 30 * MIN }),
        z.zUserMessage({ id: 'm4', session: S, t: T0 + 40 * MIN }),
      ],
      part: [
        z.zTextPart({ id: 'p1', message: 'm1', session: S, t: T0 + MIN, text: 'add a cart to the shop' }),
        z.zTextPart({ id: 'p2', message: 'm2', session: S, t: T0 + 2 * MIN, text: 'injected environment text' }),
        z.zTextPart({ id: 'p3', message: 'm3', session: S, t: T0 + 30 * MIN, text: '<task-notification>build done</task-notification>' }),
        z.zTextPart({ id: 'p4', message: 'm4', session: S, t: T0 + 40 * MIN, text: '<cross-session-message from="ledger">ready</cross-session-message>' }),
        z.zToolPart({ id: 'p5', message: 'a1', session: S, t: T0 + 5 * MIN, callID: 'c-test', input: { command: 'npm test', description: 'run the tests' }, output: 'running\nSUMMARY 2 pass\nnoise line\n' }),
        z.zToolPart({ id: 'p6', message: 'a1', session: S, t: T0 + 6 * MIN, callID: 'c-key', input: { command: 'cat ~/.ssh/id_rsa' }, error: 'BLOCKED (credential-read): reading a private key is not allowed' }),
        z.zToolPart({ id: 'p7', message: 'a2', session: 's-wait', t: T0 + 31 * MIN, callID: 'c-ask', tool: 'AskUserQuestion', input: { questions: [] }, output: 'answered' }),
        z.zToolPart({ id: 'p8', message: 'a2', session: 's-wait', t: T0 + 32 * MIN, callID: 'c-perm', input: { command: 'git push' }, output: 'done' }),
      ],
      input_history: [z.zInput({ id: 'h1', session: S, text: 'add a cart to the shop', t: T0 + MIN })],
      session_task_link: [z.zTaskLink({ parent: S, child: 's-linked', t: T0 + 12 * MIN })],
      model_usage: [
        z.zModelUsage({ session: S, model: 'GLM-5.4', start: T0 + 2 * MIN, input: 1000, output: 200, cacheRead: 300 }),
        z.zModelUsage({ session: S, model: 'claude-opus-5-5', start: T0 + 3 * MIN, input: 1_000_000, output: 100_000, cacheWrite: 10 }),
        z.zModelUsage({ session: S, model: 'GLM-5.4', start: T0 + 4 * MIN, status: 'error', errorType: 'rate_limited' }),
        z.zModelUsage({ session: S, model: 'GLM-5.4', start: T0 + 7 * MIN, status: 'error', errorType: 'server_error' }),
      ],
      turn_usage: [
        z.zTurnUsage({ session: S, turn: 't1', start: T0 + MIN, end: T0 + 10 * MIN }),
        z.zTurnUsage({ session: S, turn: 't2', start: T0 + 30 * MIN, end: T0 + 35 * MIN }),
      ],
      tool_usage: [
        z.zToolUsage({ session: S, callID: 'c-test', start: T0 + 5 * MIN }),
        z.zToolUsage({ session: S, callID: 'c-key', start: T0 + 6 * MIN, status: 'error', exitCode: null }),
        z.zToolUsage({ session: 's-wait', callID: 'c-ask', tool: 'AskUserQuestion', start: T0 + 31 * MIN, end: T0 + 33 * MIN }),
        z.zToolUsage({ session: 's-wait', callID: 'c-perm', start: T0 + 32 * MIN, approval: 'asked' }),
      ],
    },
    DatabaseSync,
  );

  const read = (extra = {}) => reader.zcodeSessions({ dbFile, roots: [shop], sinceMs: T0 - 60 * MIN, untilMs: T0 + 24 * 60 * MIN, host: 'mac', ...extra });
  const byId = (r, id) => r.sessions.find((s) => s.id === id);

  await test('a main session: usage by family, two turns, marks, a refusal, prompts by initiator, quota and API errors', async () => {
    const r = await read();
    assert.deepStrictEqual(r.unread, []);
    const s = byId(r, S);
    assert.ok(s, 'the main session is missing');
    assert.strictEqual(s.tool, 'zcode');
    assert.strictEqual(s.kind, 'main');
    assert.strictEqual(s.parentId, null);
    assert.strictEqual(s.cwd, shop);
    assert.strictEqual(s.file, `zcode:${S}`);
    assert.strictEqual(s.host, 'mac');
    assert.strictEqual(s.startMs, T0);
    assert.strictEqual(s.endMs, T0 + 60 * MIN);
    assert.strictEqual(s.usage.byFamily.glm, 0, 'GLM is 0 usd under glm');
    assert.ok(s.usage.byFamily.opus > 0, 'the Claude row is priced');
    assert.ok(Math.abs(s.usage.usd - s.usage.byFamily.opus) < 1e-9);
    assert.deepStrictEqual(s.usage.tokens, { input: 1_001_000, output: 100_200, cacheRead: 300, cacheWrite: 10 });
    assert.deepStrictEqual(s.meters, {});
    assert.deepStrictEqual(s.turns, [{ start: T0 + MIN, end: T0 + 10 * MIN }, { start: T0 + 30 * MIN, end: T0 + 35 * MIN }]);
    const [bash, key] = s.tools;
    assert.strictEqual(bash.name, 'Bash');
    assert.strictEqual(bash.cmd, 'npm test');
    assert.strictEqual(bash.ok, true);
    assert.deepStrictEqual(bash.marks, ['SUMMARY 2 pass']);
    assert.strictEqual(bash.refusal, null);
    assert.strictEqual(bash.waitKind, null);
    assert.strictEqual(bash.bg, false);
    assert.strictEqual(bash.t, T0 + 5 * MIN);
    assert.strictEqual(bash.endMs, T0 + 5 * MIN + 1000);
    assert.strictEqual(key.ok, false);
    assert.deepStrictEqual(key.refusal, { rule: 'credential-read', reason: 'reading a private key is not allowed', hook: '' });
    assert.deepStrictEqual(
      s.prompts.map((p) => [p.initiator, p.text]),
      [
        ['human', 'add a cart to the shop'],
        ['task', '<task-notification>build done</task-notification>'],
        ['peer', '<cross-session-message from="ledger">ready</cross-session-message>'],
      ],
      'the typed prompt once, the synthetic message left out',
    );
    assert.deepStrictEqual(s.peers, { in: 1, out: 0 });
    assert.deepStrictEqual(s.system.map((e) => [e.t, e.subtype]), [[T0 + 4 * MIN, 'quota'], [T0 + 7 * MIN, 'api_error']]);
    assert.deepStrictEqual(s.unread, []);
    assert.doesNotThrow(() => JSON.stringify(s));
  });

  await test('a child session by parent_id, or by a task link, is a subagent with its parent', async () => {
    const r = await read();
    const child = byId(r, 's-child');
    assert.strictEqual(child.kind, 'subagent');
    assert.strictEqual(child.parentId, S);
    const linked = byId(r, 's-linked');
    assert.strictEqual(linked.kind, 'subagent', 'a session inside the root, linked as a child');
    assert.strictEqual(linked.parentId, S);
  });

  await test('a session in a sibling directory that only shares the prefix is not the root\'s', async () => {
    const r = await read();
    assert.strictEqual(byId(r, 's-two'), undefined);
    const both = await read({ roots: [shop, `${shopTwo}/`] });
    assert.ok(byId(both, 's-two'), 'control: its own root (a trailing slash) takes it');
  });

  await test('window: a session last updated before sinceMs, or created at untilMs, is not returned', async () => {
    const r = await read();
    assert.strictEqual(byId(r, 's-old'), undefined);
    assert.ok(byId(await read({ sinceMs: T0 - 4 * 24 * 60 * MIN }), 's-old'), 'control: a wider window takes it');
    assert.strictEqual(byId(await read({ untilMs: T0 + 30 * MIN }), 's-wait'), undefined, 'the window end is open');
    assert.deepStrictEqual(
      (await read()).sessions.map((s) => s.id),
      [S, 's-child', 's-linked', 's-wait'],
      'in time order',
    );
  });

  await test('no node:sqlite beside a database, or a database that will not open, is an unread entry; a missing database is none; never a throw', async () => {
    assert.deepStrictEqual(await read({ sqlite: null }), { sessions: [], unread: ['zcode no sqlite'] });
    assert.deepStrictEqual(await read({ dbFile: path.join(base, 'missing.sqlite') }), { sessions: [], unread: [] }, 'absent is not unreadable');
    assert.deepStrictEqual(await read({ dbFile: path.join(base, 'missing.sqlite'), sqlite: null }), { sessions: [], unread: [] }, 'the file is looked for before sqlite');
    assert.ok(!fs.existsSync(path.join(base, 'missing.sqlite')), 'the missing database was created');
    const notDb = path.join(base, 'not-a-db.sqlite');
    fs.writeFileSync(notDb, 'plain text, not a database');
    assert.deepStrictEqual(await read({ dbFile: notDb }), { sessions: [], unread: ['zcode io'] });
    const dirDb = tmp('review-zcode-dir-');
    assert.deepStrictEqual(await read({ dbFile: dirDb }), { sessions: [], unread: ['zcode io'] }, 'a directory where the database should be');
    assert.deepStrictEqual(await read({ dbFile: undefined }), { sessions: [], unread: [] });
  });

  await test('a session whose directory reaches a root through a symlink belongs to it; a sibling that only shares the prefix does not', async () => {
    const dir = tmp('review-zcode-link-');
    const real = path.join(dir, 'shop');
    const alias = path.join(dir, 'alias');
    const sib = path.join(dir, 'shop2');
    const sibAlias = path.join(dir, 'alias2');
    fs.mkdirSync(path.join(real, 'web'), { recursive: true });
    fs.mkdirSync(sib);
    fs.symlinkSync(real, alias);
    fs.symlinkSync(sib, sibAlias);
    const file = path.join(dir, 'db.sqlite');
    z.writeZcodeDb(
      file,
      {
        sessions: [
          z.zSession({ id: 'k-link', directory: path.join(alias, 'web'), created: T0, updated: T0 + MIN }),
          z.zSession({ id: 'k-real', directory: real, created: T0 + MIN, updated: T0 + 2 * MIN }),
          z.zSession({ id: 'k-sib', directory: sibAlias, created: T0 + 2 * MIN, updated: T0 + 3 * MIN }),
          z.zSession({ id: 'k-gone', directory: path.join(dir, 'gone'), created: T0 + 3 * MIN, updated: T0 + 4 * MIN }),
        ],
      },
      DatabaseSync,
    );
    const ids = async (roots) => (await reader.zcodeSessions({ dbFile: file, roots, sinceMs: T0 - MIN, untilMs: T0 + 60 * MIN })).sessions.map((s) => s.id);
    assert.deepStrictEqual(await ids([real]), ['k-link', 'k-real']);
    assert.deepStrictEqual(await ids([alias]), ['k-link', 'k-real'], 'a root given through the link');
    assert.deepStrictEqual(await ids([sib]), ['k-sib']);
  });

  await test('a read leaves the database byte-identical, its mtime unchanged, and no file beside it', async () => {
    const before = { hash: sha(dbFile), mtime: fs.statSync(dbFile).mtimeMs, files: fs.readdirSync(base).sort() };
    const r = await read();
    assert.ok(r.sessions.length > 0);
    assert.strictEqual(sha(dbFile), before.hash);
    assert.strictEqual(fs.statSync(dbFile).mtimeMs, before.mtime);
    assert.deepStrictEqual(fs.readdirSync(base).sort(), before.files);
  });

  await test('a tool whose approval_status is not none waits on a permission; a question tool waits on the owner', async () => {
    const s = byId(await read(), 's-wait');
    const ask = s.tools.find((t) => t.id === 'c-ask');
    const perm = s.tools.find((t) => t.id === 'c-perm');
    assert.strictEqual(perm.waitKind, 'permission');
    assert.strictEqual(perm.cmd, 'git push');
    assert.strictEqual(ask.waitKind, 'ask');
    assert.strictEqual(ask.cmd, null, 'only a shell tool has a command');
    assert.strictEqual(ask.endMs, T0 + 33 * MIN);
    assert.deepStrictEqual(s.turns, [], 'no turn_usage and no model_usage rows');
  });

  await test('without turn_usage rows, the turns are the model_usage spans; a torn data row is unread once', async () => {
    const dir = tmp('review-zcode-b-');
    const file = path.join(dir, 'db.sqlite');
    const root = path.join(dir, 'Projects', 'ledger');
    z.writeZcodeDb(
      file,
      {
        sessions: [z.zSession({ id: 'l1', directory: root, created: T0, updated: T0 + 10 * MIN, project: 'ledger' })],
        message: [z.zUserMessage({ id: 'lm', session: 'l1', t: T0 })],
        part: [
          { id: 'bad1', message_id: 'lm', session_id: 'l1', time_created: T0, sequence: 0, data: '{"type":"text","text":' },
          { id: 'bad2', message_id: 'lm', session_id: 'l1', time_created: T0, sequence: 1, data: '{"type":"tool",' },
        ],
        model_usage: [z.zModelUsage({ session: 'l1', model: 'some-model', start: T0 + MIN, end: T0 + 3 * MIN, input: 5 })],
      },
      DatabaseSync,
    );
    const r = await reader.zcodeSessions({ dbFile: file, roots: [root], sinceMs: T0, untilMs: T0 + 60 * MIN });
    assert.deepStrictEqual(r.unread, []);
    const [s] = r.sessions;
    assert.deepStrictEqual(s.turns, [{ start: T0 + MIN, end: T0 + 3 * MIN }]);
    assert.deepStrictEqual(s.usage.byFamily, { other: 0 });
    assert.strictEqual(s.usage.usd, 0);
    assert.deepStrictEqual(s.unread, ['line']);
    assert.strictEqual(s.host, null);
  });

  await test('the reader loads on a node without node:sqlite: no static import of it', () => {
    const src = fs.readFileSync(READER, 'utf8');
    assert.ok(!/^import [^;]*['"]node:sqlite['"]/m.test(src), 'a static node:sqlite import');
    assert.ok(/await import\('node:sqlite'\)/.test(src));
    assert.ok(/readOnly: true/.test(src));
  });

  for (const dir of cleanup.reverse()) fs.rmSync(dir, { recursive: true, force: true });
  console.log(`\nPassed: ${passed}`);
  console.log(`Failed: ${failed}`);
  process.exit(failed > 0 ? 1 : 0);
})();
