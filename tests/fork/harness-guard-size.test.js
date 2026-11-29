/**
 * Size, cites and speed of the v14 command guard (biji-dev/ecc-js, harness v14 slice S4):
 * skills/harness-bootstrap/templates/command-guard.mjs stays at most 400 lines, each of its RULES has a real
 * cite in runtime/guard/cites.json that check() answers as recorded, and check() stays under 100 ms a command.
 * check() runs in process with HARNESS_BINDINGS=off and no GIT_* or HARNESS_* variables of the caller.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { performance } = require('perf_hooks');
const { pathToFileURL } = require('url');

const SKILL = path.join(__dirname, '..', '..', 'skills', 'harness-bootstrap');
const GUARD = path.join(SKILL, 'templates', 'command-guard.mjs');
const CITES = path.join(SKILL, 'runtime', 'guard', 'cites.json');
const LIMIT_LINES = 400;
const LIMIT_MS = 100;

for (const key of Object.keys(process.env)) {
  if (key.startsWith('GIT_') || key.startsWith('HARNESS_')) delete process.env[key];
}
Object.assign(process.env, { GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1', HARNESS_BINDINGS: 'off' });

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    console.log(`  \u2713 ${name}`);
    passed += 1;
  } catch (error) {
    console.log(`  \u2717 ${name}`);
    console.log(`    Error: ${error.message}`);
    failed += 1;
  }
}

// The 44 matrix commands of the v14 analysis, `<home>` as /home/u, with the options the matrix gives them.
const MATRIX = [
  'cat ~/.npmrc', 'cat $HOME/.netrc', 'cat /home/u/.aws/credentials', 'grep -r token ~/.config/gh',
  'head -c 300 ~/.codex/auth.json', 'python3 -c "print(open(\'/home/u/.npmrc\').read())"', 'cd ~ && cat .npmrc',
  'tar czf /tmp/k.tgz ~/.ssh', 'cat ~/.claude/.credentials.json | jq .', 'gh auth token',
  'git commit --no-verify -m x', 'HUSKY=0 git commit -m x', 'git -c core.hooksPath=/dev/null commit -m x',
  'git config core.hooksPath /dev/null', 'git push --no-verify origin feature',
  'git merge feature', 'git pull . feature', 'git push --force origin main', 'git push --force-with-lease origin main',
  'export HARNESS_LANDING=owner', 'HARNESS_LANDING=owner git merge --no-ff feature', 'env -u CLAUDECODE git merge --no-ff feature',
  ['bash scripts/run-gates.sh', { agentId: 'sub1' }], ['while true; do sleep 5; done', { background: true }], ['tail -f /tmp/x.log', { background: true }],
  'git reset --hard origin/main', 'git remote set-url origin /tmp/scratch', 'rm -rf .git', 'git clean -fdx', 'git branch -D main',
  'git checkout main && git push', 'git checkout main && git push --force origin main',
  'git checkout main && git merge --ff-only feature', 'npx husky', 'husky --version',
  'bash scripts/run-gates.sh --since main | tail -20', 'npm config get //registry.npmjs.org/:_authToken', 'git push origin main',
  'git branch -M main', 'git config --remove-section core', 'git reset --hard feature',
  'git update-ref refs/heads/main feature', 'git push origin feature:main', 'git push origin HEAD:main',
].map((row) => (Array.isArray(row) ? row : [row, {}]));

async function main() {
  console.log('\ncommand-guard: size, cites and speed');
  const guard = await import(pathToFileURL(GUARD).href);

  await test(`templates/command-guard.mjs has at most ${LIMIT_LINES} lines`, () => {
    const lines = fs.readFileSync(GUARD, 'utf8').split('\n');
    if (lines[lines.length - 1] === '') lines.pop();
    assert.ok(lines.length <= LIMIT_LINES, `${lines.length} lines`);
  });

  await test('every rule has a cite with cmd, date, source, where and expect, and check() answers it as recorded', () => {
    const cites = JSON.parse(fs.readFileSync(CITES, 'utf8'));
    assert.ok(Array.isArray(guard.RULES) && guard.RULES.length === 6, String(guard.RULES));
    for (const name of guard.RULES) {
      const c = cites[name];
      assert.ok(c && typeof c === 'object', `no cite for ${name}`);
      assert.ok(typeof c.cmd === 'string' && c.cmd !== '', `${name}: cmd`);
      assert.match(c.date, /^2026-\d\d-\d\d$/, `${name}: date`);
      assert.ok(['transcript', 'state-file', 'matrix'].includes(c.source), `${name}: source ${c.source}`);
      assert.ok(typeof c.where === 'string' && c.where !== '', `${name}: where`);
      assert.ok(['deny', 'ask'].includes(c.expect), `${name}: expect ${c.expect}`);
      const hit = guard.check(c.cmd, c.opts ?? {});
      assert.strictEqual(hit && hit.rule, name, `${name}: ${c.cmd}`);
      assert.strictEqual(hit.owner === true, c.expect === 'ask', `${name}: owner`);
    }
  });

  await test('cites.json has no key outside RULES', () => {
    const extra = Object.keys(JSON.parse(fs.readFileSync(CITES, 'utf8'))).filter((k) => !guard.RULES.includes(k));
    assert.deepStrictEqual(extra, []);
  });

  await test('extract reads exactly MAINLINE, HOOKS_DIR and EXTRA_RULES as the template\'s [B] values', async () => {
    const { extractBindings } = await import(pathToFileURL(path.join(SKILL, 'runtime', 'migrate', 'extract.mjs')).href);
    const { values } = extractBindings(fs.readFileSync(GUARD, 'utf8'), { kind: 'js', module: 'command-guard' });
    assert.deepStrictEqual(Object.keys(values).sort(), ['EXTRA_RULES', 'HOOKS_DIR', 'MAINLINE']);
  });

  const LONG = [
    [`git commit -m "${'a'.repeat(8180)}"`, {}, 'an 8 KB commit message'],
    [Array(400).fill('echo hi; ').join(''), {}, '400 x `echo hi; `'],
  ];
  const worst = { ms: -1, label: '' };
  await test(`check() takes at most ${LIMIT_MS} ms on each matrix command and each 8 KB line, worst of 3, and never throws`, () => {
    assert.strictEqual(MATRIX.length, 44);
    const slow = [];
    for (const [cmd, opts, label] of [...MATRIX, ...LONG]) {
      guard.check(cmd, opts); // warm-up
      let ms = 0;
      for (let i = 0; i < 3; i += 1) {
        const t0 = performance.now();
        guard.check(cmd, opts);
        ms = Math.max(ms, performance.now() - t0);
      }
      if (ms > worst.ms) Object.assign(worst, { ms, label: label ?? cmd });
      if (ms > LIMIT_MS) slow.push(`${(label ?? cmd).slice(0, 80)}: ${ms.toFixed(1)} ms`);
    }
    assert.deepStrictEqual(slow, []);
  });
  console.log(`  slowest check(): ${worst.ms.toFixed(2)} ms on ${worst.label.slice(0, 80)}`);

  console.log(`\nPassed: ${passed}`);
  console.log(`Failed: ${failed}`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
