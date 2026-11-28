// harness-bootstrap command-guard tests (generated YYYY-MM-DD). Run: node --test scripts/lib/command-guard.test.mjs
// [M] mechanism (ships as-is): every test. They test the INSTALLED hook, .claude/hooks/command-guard.mjs,
// with this project's HOOKS_DIR and EXTRA_RULES, never a copy: through its check() and decide() and
// through its own entry point, the way the host calls it. A project rule gets its own case here.
// [B] binding (re-derived per project): the EXPECTED line below. It holds the same value as the hook's
// HOOKS_DIR [B] line, and the tests read it, not the import: a hook whose binding was changed fails here
// instead of testing itself against its own value. MAINLINE is not tested: this guard does not read it.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HOOK = fileURLToPath(new URL('../../.claude/hooks/command-guard.mjs', import.meta.url));
// Imported by its path at run time: the hook exists in the project, never beside this template.
const { HOOKS_DIR, RULES, askable, check, decide } = await import(pathToFileURL(HOOK).href);
// [B] The hook's HOOKS_DIR, as this project binds it.
const EXPECTED = { HOOKS_DIR: '.githooks' };

const TMP = mkdtempSync(join(tmpdir(), 'command-guard-test-'));
after(() => rmSync(TMP, { recursive: true, force: true }));
const HOME = join(TMP, 'home');
mkdirSync(HOME);
// Every spawn: a temp HOME, no git config but the repository's, no GIT_* or host variables of this session.
const ENV = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(GIT_|HARNESS_|ZCODE_|CODEX_THREAD_ID$|CODEX_SANDBOX$|CLAUDE_PROJECT_DIR$)/.test(k)));
Object.assign(ENV, { HOME, GIT_CONFIG_GLOBAL: devNull, GIT_CONFIG_NOSYSTEM: '1' });

/** spawnSync in its own process group, the group killed after it returns. */
function run(cmd, args, { cwd = TMP, input = '', env = ENV } = {}) {
  const r = spawnSync(cmd, args, { cwd, input, env, encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL', detached: true });
  try {
    if (r.pid > 0) process.kill(-r.pid, 'SIGKILL');
  } catch {
    // the group is gone
  }
  return r;
}
let repos = 0;
/** A git repository under TMP (its path as created, not resolved); `harness` is its .agents/harness.json, or none. */
function repo(harness = null) {
  const dir = join(TMP, `repo-${(repos += 1)}`);
  mkdirSync(dir);
  assert.equal(run('git', ['init', '-q', dir]).status, 0, 'git init');
  if (harness) {
    mkdirSync(join(dir, '.agents'));
    writeFileSync(join(dir, '.agents', 'harness.json'), `${JSON.stringify(harness, null, 2)}\n`);
  }
  return dir;
}
/** The hook through its entry point: the host's PreToolUse JSON on stdin. */
const hook = (command, { cwd = TMP, env = ENV, extra = {} } = {}) =>
  run(process.execPath, [HOOK], { cwd, env, input: JSON.stringify({ tool_name: 'Bash', tool_input: { command }, cwd, ...extra }) });
const rule = (command, opts = {}) => check(command, opts)?.rule ?? null;
const all = (rows, want, opts = {}) => { for (const c of rows) assert.equal(rule(c, opts), want, c); };

test('the hook binds HOOKS_DIR as EXPECTED says and knows its eight rules', () => {
  assert.equal(HOOKS_DIR, EXPECTED.HOOKS_DIR);
  assert.deepEqual(RULES, ['no-verify', 'hooks-path-override', 'landing-override', 'host-override', 'unbounded-wait', 'full-verify-executor', 'codex-background', 'remote-change']);
});

test('no-verify: a hook bypass on a git command or a HUSKY setting is refused', () => {
  all(['git commit --no-verify -m x', 'git commit -n -m x', 'git commit -an -m x', 'git merge --no-verify topic', 'git push --no-verify origin feature',
    'git pull --no-verify', 'git rebase --no-verify main', 'git am --no-verify x.patch', 'git cherry-pick --no-verify abc', 'git -C /work/shop commit --no-verify -m x',
    'HUSKY=0 git commit -m x', 'env HUSKY=0 git commit -m x', 'export HUSKY=0', 'declare HUSKY=0', 'git status; git commit "--no-verify" -m x'], 'no-verify');
});

test('no-verify: the husky CLI in every runner form is refused', () => {
  all(['husky', 'husky --version', 'npx husky', 'npx husky@9 init', 'bunx husky', 'pnpx husky', 'pnpm exec husky', 'yarn dlx husky', 'npm x husky', 'bun x husky',
    'pnpm husky', 'yarn husky', 'node node_modules/husky/bin.js', 'bun node_modules/husky/bin.mjs', 'node node_modules/.bin/husky', '/usr/local/bin/husky .'], 'no-verify');
});

test('no-verify: an abbreviated --no-verify and the commit -n clusters are refused; other long options pass', () => {
  all(['git push --no-verif origin main', 'git commit --no-veri -m x', 'git rebase --no-verif main', 'git commit -n', 'git commit -an', 'git commit -anm "x"', 'git commit -nm "x"'], 'no-verify');
  all(['git commit --no-verbose -m x', 'git push --no-verify-x origin'], null);
});

test('no-verify: a message or data heredoc that mentions a bypass and merge -n pass', () => {
  all(['git commit -m "mentions --no-verify"', 'git commit -m "docs: never use --no-verify"', 'git merge -n topic', "git commit -F - <<'EOF'\nskip it with --no-verify\nEOF",
    'git commit -mnote', 'git commit -- --no-verify', 'pnpm install', 'npm test', 'echo husky'], null);
});

test('wrappers, paths, chains, shells, eval and substitutions do not hide a bypass', () => {
  all(['cd /tmp && git commit --no-verify -m x', 'env FOO=1 git commit -n -m x', '/usr/bin/git commit -n -m x', 'bash -c "git commit -n -m x"', "bash -lc 'git commit -n -m x'",
    "bash -c -x 'git commit -n -m x'", "ksh -c 'git commit -n -m x'", "eval 'git commit -n -m x'", 'echo $(git commit -n -m x)', 'echo `git commit -n -m x`',
    'bash <<EOF\ngit commit -n -m x\nEOF', "env -S 'git commit -n -m x'", 'timeout 60 git commit -n -m x', 'sudo -u root git commit -n -m x', 'nice -n 5 git commit -n -m x',
    'if true; then git commit -n -m x; fi', 'git status | git commit -n -m x', 'git status\ngit commit -n -m x'], 'no-verify');
  all(["env -S 'git status'", "bash -c -x 'git commit -m x'", "ksh -c 'git log -n 5'", "cat <<'EOF'\ngit commit -n -m x\nEOF"], null);
});

test('hooks-path-override: an override or a write of core.hooksPath is refused', () => {
  all(['git -c core.hooksPath=/dev/null commit -m x', 'git -c CORE.HOOKSPATH=x status', 'git --config-env core.hooksPath=X status', 'git --config-env=core.hookspath=X status',
    'GIT_CONFIG_PARAMETERS="\'core.hooksPath\'=\'/x\'" git commit -m x', 'GIT_CONFIG_KEY_0=core.hooksPath git status', 'GIT_CONFIG_KEY_0=$K git status',
    'git config core.hooksPath /dev/null', 'git config core.hooksPath /tmp/x', 'git config --unset core.hooksPath', 'git config --unset-all core.hooksPath',
    'git config --add core.hooksPath /x', 'git config --replace-all core.hooksPath /x', 'git config set core.hooksPath /x', 'git config unset core.hooksPath',
    'git config --remove-section core', 'git config --rename-section core x', 'git config remove-section CORE', 'git config rename-section core x',
    `git config --global core.hooksPath "$(git rev-parse --show-toplevel)/${EXPECTED.HOOKS_DIR}"`, `git config -f x.cfg core.hooksPath "$(git rev-parse --show-toplevel)/${EXPECTED.HOOKS_DIR}"`], 'hooks-path-override');
});

test('hooks-path-override: reads of the config pass', () => {
  all(['git config core.hooksPath', 'git config --get core.hooksPath', 'git config get core.hooksPath', 'git config --show-origin --get-all core.hooksPath', 'git config -l',
    'git -c init.defaultBranch=main init', 'git config user.name x', 'git config --remove-section alias'], null);
});

test('hooks-path-override: the absolute forms of HOOKS_DIR pass, a relative one names the absolute form', () => {
  const T = repo(), h = EXPECTED.HOOKS_DIR, common = '$(cd "$(git rev-parse --git-common-dir)/.." && pwd -P)';
  assert.equal(rule(`git config core.hooksPath "${common}/${h}"`), null);
  assert.equal(rule(`git config core.hooksPath "${common}/${h}/"`, { top: null }), null);
  assert.equal(rule(`git config core.hooksPath "$(git rev-parse --show-toplevel)/${h}"`, { cwd: T, top: T }), null);
  assert.equal(rule(`git config core.hooksPath "$(git rev-parse --show-toplevel)/${h}/"`, { cwd: T, top: T }), null);
  assert.equal(rule(`git config core.hooksPath ${T}/${h}`, { top: T }), null);
  assert.equal(rule(`git config core.hooksPath ${realpathSync(T)}/${h}`, { top: T }), null);
  assert.equal(rule(`git config core.hooksPath ${T}/${h}`, { cwd: TMP, top: null }), 'hooks-path-override');
  assert.equal(rule(`git -C ${T} config core.hooksPath ${realpathSync(T)}/${h}`, { cwd: TMP, top: null }), null);
  assert.equal(rule(`git -C ${join(TMP, 'nowhere')} config core.hooksPath ${realpathSync(T)}/${h}`, { cwd: TMP, top: null }), 'hooks-path-override');
  const relative = `a relative core.hooksPath is read from the directory each git command runs in, so git run inside .git runs no hook. Set it absolute: git config core.hooksPath "${common}/${h}"`;
  for (const v of [h, `./${h}`, `${h}/`]) {
    assert.deepEqual(check(`git config core.hooksPath ${v}`), h.startsWith('.husky/') ? null : { rule: 'hooks-path-override', reason: relative }, v);
  }
});

// DEC-81: the config is shared by every worktree, so a linked worktree's own path (or its show-toplevel) is refused:
// git would run no hook anywhere once that worktree is gone. The main checkout's path passes from any of them.
test('hooks-path-override: in a linked worktree only the main checkout\'s hooks directory passes, and the refusal names the common-dir form', () => {
  const T = repo(), W = join(TMP, `wt-${repos}`), h = EXPECTED.HOOKS_DIR, common = '$(cd "$(git rev-parse --git-common-dir)/.." && pwd -P)';
  assert.equal(run('git', ['-C', T, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init']).status, 0, 'commit');
  assert.equal(run('git', ['-C', T, 'worktree', 'add', '-q', W]).status, 0, 'worktree add');
  const write = `core.hooksPath may be set only to the main checkout's hooks directory, absolute and in the repository's own config: git config core.hooksPath "${common}/${h}". Leave it alone otherwise.`;
  for (const v of [`"$(git rev-parse --show-toplevel)/${h}"`, `${W}/${h}`, `${realpathSync(W)}/${h}`]) {
    assert.deepEqual(check(`git config core.hooksPath ${v}`, { cwd: W, top: W }), { rule: 'hooks-path-override', reason: write }, v);
    assert.equal(rule(`git -C ${W} config core.hooksPath ${v}`, { cwd: TMP, top: null }), 'hooks-path-override', `-C: ${v}`);
  }
  for (const v of [`"${common}/${h}"`, `${T}/${h}`, `${realpathSync(T)}/${h}/`]) {
    assert.equal(rule(`git config core.hooksPath ${v}`, { cwd: W, top: W }), null, v);
    assert.equal(rule(`git -C ${W} config core.hooksPath ${v}`, { cwd: TMP, top: null }), null, `-C: ${v}`);
  }
  assert.equal(rule(`git config core.hooksPath ${T}/${h}`, { cwd: join(T, '.git'), top: null }), 'hooks-path-override', 'no work tree: no checkout to name');
  // B-2: a git dir kept outside the checkout (init --separate-git-dir, a submodule): the main checkout is the top,
  // and the common-dir form, which names the git dir's parent there, is refused with the absolute path named
  const S = join(TMP, `sep-${repos}`), G = join(TMP, `sep-${repos}.git`);
  assert.equal(run('git', ['init', '-q', '--separate-git-dir', G, S]).status, 0, 'init --separate-git-dir');
  assert.equal(rule(`git config core.hooksPath ${S}/${h}`, { cwd: S, top: S }), null, 'separate git dir: the top passes');
  assert.deepEqual(check(`git config core.hooksPath "${common}/${h}"`, { cwd: S, top: S }), { rule: 'hooks-path-override',
    reason: `core.hooksPath may be set only to the main checkout's hooks directory, absolute and in the repository's own config: git config core.hooksPath "${realpathSync(S)}/${h}". Leave it alone otherwise.` });
  // R2-1: a linked worktree of that repository cannot name the main checkout, so its own top forms are refused there
  const W2 = join(TMP, `sep-wt-${repos}`);
  assert.equal(run('git', ['-C', S, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'init']).status, 0, 'commit');
  assert.equal(run('git', ['-C', S, 'worktree', 'add', '-q', W2]).status, 0, 'worktree add');
  for (const v of [`${W2}/${h}`, `"$(git rev-parse --show-toplevel)/${h}"`, `"${common}/${h}"`]) {
    assert.deepEqual(check(`git config core.hooksPath ${v}`, { cwd: W2, top: W2 }), { rule: 'hooks-path-override',
      reason: `core.hooksPath may be set only to the main checkout's hooks directory, and git cannot name the main checkout from this linked worktree (its git directory is kept outside the main checkout): run git config core.hooksPath "<main checkout>/${h}" in the main checkout. Leave it alone otherwise.` }, v);
  }
  assert.equal(rule(`git config core.hooksPath ${S}/${h}`, { cwd: S, top: S }), null, 'the main checkout still passes');
});

test('landing-override: the owner form is an owner hit, also in a chain or a pipe', () => {
  for (const c of ['HARNESS_LANDING=owner git merge --no-ff feature', 'HARNESS_LANDING=owner git -C /work/shop merge --no-ff feature', "HARNESS_LANDING='owner' git commit -m x",
    'HARNESS_LANDING=owner git push origin main', 'git status && HARNESS_LANDING=owner git -C /work/shop merge --no-ff feature', 'HARNESS_LANDING=owner git merge x | tail -5']) {
    assert.deepEqual(check(c), { rule: 'landing-override', reason: check(c).reason, owner: true }, c);
  }
});

test('landing-override: any other setting, read into or clear of HARNESS_LANDING is refused', () => {
  all(['export HARNESS_LANDING=owner', 'HARNESS_LANDING=owner git rebase main', 'HARNESS_LANDING=owner git merge $(cat b)', 'HARNESS_LANDING=owner git -C a -C b merge x',
    'env HARNESS_LANDING=owner git merge x', "bash -c 'HARNESS_LANDING=owner git merge x'", 'read HARNESS_LANDING', 'printf -v HARNESS_LANDING owner', 'unset HARNESS_LANDING',
    'declare HARNESS_LANDING=owner', 'for HARNESS_LANDING in owner; do git merge x; done', 'HARNESS_LANDING+=x git merge y', ': ${HARNESS_LANDING=owner}', 'echo "${HARNESS_LANDING:=owner}"',
    'env -u HARNESS_LANDING git merge x'], 'landing-override');
  assert.equal(check('export HARNESS_LANDING=owner').owner, undefined);
});

test('landing-override: a mention in a message, an echo or a data heredoc passes', () => {
  all(['echo "$HARNESS_LANDING"', 'git commit -m "HARNESS_LANDING=owner is the owner key"', "cat > g2-brief.md <<'EOF'\nMerge line: HARNESS_LANDING=owner git merge --no-ff x\nEOF",
    "echo '${HARNESS_LANDING=owner}'"], null);
});

test('quoted operands of env, sudo and the declaration builtins are assigns; a bare HARNESS_LANDING elsewhere passes', () => {
  for (const [c, want] of [['env "HARNESS_LANDING=owner" git merge --no-ff x', 'landing-override'], ['export "HARNESS_LANDING=owner"; git merge --no-ff x', 'landing-override'],
    ["declare -x 'HARNESS_LANDING=owner'", 'landing-override'], ['printf -v "HARNESS_LANDING" owner; git merge x', 'landing-override'], ['env "HUSKY=0" git commit -m x', 'no-verify'],
    ['env "CLAUDECODE=" git merge x', 'host-override'], ['read -r "HARNESS_LANDING"', 'landing-override'], ['time HARNESS_LANDING=owner git merge x', 'landing-override'],
    ['sudo "HARNESS_LANDING=owner" git merge x', 'landing-override']]) {
    assert.equal(rule(c), want, c);
  }
  all(['grep -rn HARNESS_LANDING skills/', 'echo HARNESS_LANDING', 'printf "%s\\n" HARNESS_LANDING', 'rg -n HARNESS_LANDING .'], null);
});

test('host-override: a line that runs git must not set, clear or drop the host variables', () => {
  all(['env -u CLAUDECODE git merge --no-ff feature', 'CLAUDECODE= git commit -m x', 'HARNESS_HOST=codex git merge x', 'unset CODEX_THREAD_ID; git merge x',
    'export -n CLAUDECODE; git push', 'env -i git merge x', 'env - git merge x', 'exec -c git merge x', 'ZCODE_SESSION=1 git commit -m x', 'export CODEX_SANDBOX=x && git push'], 'host-override');
  all(['echo $CLAUDECODE; git status', 'unset CLAUDECODE', 'CLAUDECODE=1 npm test', 'env -u CLAUDECODE npm test'], null);
});

test('unbounded-wait: a background loop, watch or following tail without a bound is refused', () => {
  all(['while true; do sleep 5; done', 'until test -f done; do sleep 5; done', 'tail -f /tmp/x.log', 'tail -F x', 'tail --follow=name x', 'tail -n 20 -f x', 'watch -n 5 git status'],
    'unbounded-wait', { background: true });
  all(['tail -f x &', 'while true; do sleep 1; done &'], 'unbounded-wait');
  all(["timeout 1800 bash -c 'until test -f done; do sleep 5; done'", 'tail --pid=2284252 -f /dev/null', 'tail --pid 123 -f x', 'tail -n 20 x', 'sleep 30'], null, { background: true });
  all(['while true; do sleep 5; done', 'tail -f /tmp/x.log'], null);
});

test('full-verify-executor: an executor runs the gates with --since, never the full run', () => {
  const sub = { agentId: 'sub1' };
  all(['bash scripts/run-gates.sh', 'scripts/run-gates.sh', './scripts/run-gates.sh', 'sh scripts/run-gates.sh', 'bash -x scripts/run-gates.sh', 'source scripts/run-gates.sh',
    '. scripts/run-gates.sh', 'harness gates', 'bash scripts/run-gates.sh > out 2>&1'], 'full-verify-executor', sub);
  all(['bash -n scripts/run-gates.sh', 'git add scripts/run-gates.sh', 'cp scripts/run-gates.sh /work/scratch/x', 'bash scripts/run-gates.sh --since main | tail -20',
    'bash scripts/run-gates.sh --since=main', 'bash scripts/run-gates.sh --list', 'harness gates --since main', "bash -c 'echo scripts/run-gates.sh'"], null, sub);
  all(['bash scripts/run-gates.sh', 'harness gates'], null);
});

test("codex-background: a review run launched with a shell `&` is refused; the host's background option passes", () => {
  all(['codex exec x &', 'node scripts/codex-run.mjs review &', 'bun ./claude-run.mjs x &', '(node scripts/codex-run.mjs review > r.log 2>&1; echo done) &'], 'codex-background');
  all(['node scripts/codex-run.mjs review', 'codex exec x', 'node scripts/codex-run.mjs review 2>&1 | tee r.log', 'echo codex &'], null);
  assert.equal(rule('node scripts/codex-run.mjs review', { background: true }), null);
});

test('remote-change: a remote URL change is an owner hit; reads pass', () => {
  for (const c of ['git remote set-url origin /tmp/x', 'git remote set-url origin /tmp/scratch', 'git -C /work/shop remote set-url origin git@github.com:owner/shop.git',
    'git remote add up /x', 'git remote remove up', 'git remote rm up', 'git remote rename a b', 'git config remote.origin.url /x', 'git config remote.origin.pushurl /x']) {
    assert.equal(rule(c), 'remote-change', c);
    assert.equal(check(c).owner, true, c);
  }
  all(['git remote -v', 'git remote get-url origin', 'git config --get remote.origin.url', 'git remote', 'git fetch origin'], null);
});

test('precedence: a block beats an owner hit anywhere on the line; the first owner hit is kept', () => {
  assert.equal(rule('git remote set-url origin /x && git commit -n -m y'), 'no-verify');
  assert.equal(rule('HARNESS_LANDING=owner git merge x; git remote add up /y'), 'landing-override');
});

test('the eight cites: each real command gets its rule, owner exactly when it asks', () => {
  const CITES = {
    'no-verify': { cmd: 'husky --version', expect: 'deny' },
    'hooks-path-override': { cmd: 'git -c core.hooksPath=/dev/null worktree add --quiet --detach "$W" HEAD', expect: 'deny' },
    'landing-override': { cmd: 'HARNESS_LANDING=owner git -C /work/shop merge --no-ff -F /work/shop/.review-work/merge-msg.txt feature', expect: 'ask' },
    'host-override': { cmd: 'env -u CLAUDECODE git merge --no-ff feature', expect: 'deny' },
    'unbounded-wait': { cmd: 'until [ "$(pgrep -f vitest | wc -l | tr -d \' \')" = "0" ]; do sleep 20; done; echo clear', opts: { background: true }, expect: 'deny' },
    'full-verify-executor': { cmd: 'bash scripts/run-gates.sh > /work/scratch/run-gates.out 2>&1; echo "EXIT $?" >> /work/scratch/run-gates.out', opts: { background: true, agentId: 'sub1' }, expect: 'deny' },
    'codex-background': { cmd: '(node scripts/codex-run.mjs review --base abc1234 --out /work/shop/.review-work/r/verdict.md > /work/shop/.review-work/r/run.log 2>&1; echo "review exit $?" >> /work/shop/.review-work/r/run.log) &', expect: 'deny' },
    'remote-change': { cmd: 'git -C /work/shop remote set-url origin git@github.com:owner/shop.git', expect: 'ask' },
  };
  assert.deepEqual(Object.keys(CITES), RULES);
  for (const [name, c] of Object.entries(CITES)) {
    const got = check(c.cmd, c.opts ?? {});
    assert.equal(got?.rule, name, c.cmd);
    assert.equal(got.owner === true, c.expect === 'ask', c.cmd);
  }
});

test('decide: an owner hit asks on Claude Code in an asking mode and is refused with `! <command>` elsewhere', () => {
  const command = 'git status && HARNESS_LANDING=owner git -C /work/shop merge --no-ff feature';
  const input = { tool_name: 'Bash', tool_input: { command }, permission_mode: 'default' };
  const asked = decide(check(command), { input, env: { CLAUDE_PROJECT_DIR: '/work/shop' } });
  assert.equal(asked.exit, 0);
  const out = JSON.parse(asked.stdout).hookSpecificOutput;
  assert.equal(out.permissionDecision, 'ask');
  assert.ok(out.permissionDecisionReason.startsWith('Owner key: ') && out.permissionDecisionReason.length <= 300, out.permissionDecisionReason);
  const codex = decide(check(command), { input, env: { CLAUDE_PROJECT_DIR: '/work/shop', CODEX_THREAD_ID: 't1' } });
  assert.equal(codex.exit, 2);
  assert.ok(codex.stderr.startsWith('BLOCKED (landing-override): '), codex.stderr);
  assert.ok(codex.stderr.includes(`\`! ${command}\``), codex.stderr);
  const block = decide(check('git commit -n -m x'), { input, env: { CLAUDE_PROJECT_DIR: '/work/shop' } });
  assert.equal(block.exit, 2);
  assert.ok(block.stderr.startsWith('BLOCKED (no-verify): '), block.stderr);
  assert.deepEqual(decide(null), { exit: 0 });
});

test('askable: Claude Code in default, acceptEdits, auto or plan mode only', () => {
  const env = { CLAUDE_PROJECT_DIR: '/work/shop' };
  for (const m of ['default', 'acceptEdits', 'auto', 'plan']) assert.equal(askable({ permission_mode: m }, env), true, m);
  for (const m of ['bypassPermissions', 'dontAsk', undefined]) assert.equal(askable({ permission_mode: m }, env), false, String(m));
  assert.equal(askable({ permission_mode: 'default' }, {}), false);
  assert.equal(askable({ permission_mode: 'default' }, { ...env, ZCODE_SESSION: '1' }), false);
});

test('the entry point: a block exits 2 with BLOCKED, an allowed command exits 0 silently', () => {
  const blocked = hook('git commit --no-verify -m x');
  assert.equal(blocked.status, 2, blocked.stderr);
  assert.match(blocked.stderr, /^BLOCKED \(no-verify\): /);
  const ok = hook('git status');
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(`${ok.stdout}${ok.stderr}`, '');
  const other = run(process.execPath, [HOOK], { input: JSON.stringify({ tool_name: 'Edit', tool_input: { command: 'git commit -n -m x' } }) });
  assert.equal(other.status, 0);
  assert.equal(run(process.execPath, [HOOK], { input: '{not json' }).status, 0);
});

test('a project rule from .agents/harness.json is applied, a broken one is dropped and named', () => {
  const EXTRA_RULES = [
    { name: 'db-drop', re: '\\bdropdb\\b', reason: 'drop a database only through the migration tool' },
    { re: '(' },
    { name: 'bad-re', re: '(', reason: 'never compiles' },
    { name: 'deploy', re: '^deploy\\b', reason: 'a deploy is the owner\'s', owner: true },
  ];
  const dir = repo({ schema: 1, project: 'shop', bindings: { 'command-guard': { EXTRA_RULES } } });
  const blocked = hook('dropdb x', { cwd: dir });
  assert.equal(blocked.status, 2, blocked.stderr);
  assert.match(blocked.stderr, /^BLOCKED \(db-drop\): drop a database only through the migration tool/);
  const ok = hook('git status', { cwd: dir });
  assert.equal(ok.status, 0, ok.stderr);
  assert.equal(`${ok.stdout}${ok.stderr}`, '');
  const owner = hook('deploy now', { cwd: dir, env: { ...ENV, CODEX_THREAD_ID: 't1' } });
  assert.equal(owner.status, 2, owner.stderr);
  assert.ok(owner.stderr.includes('`! deploy now`'), owner.stderr);
  const probe = `const g = await import(${JSON.stringify(pathToFileURL(HOOK).href)}); process.stdout.write(JSON.stringify({ dropped: g.DROPPED, hit: g.check('dropdb x') }));`;
  const r = run(process.execPath, ['--input-type=module', '-e', probe], { cwd: dir });
  assert.equal(r.status, 0, r.stderr);
  const { dropped, hit } = JSON.parse(r.stdout);
  assert.deepEqual(dropped.map((d) => [d.module, d.name, d.index]), [['command-guard', 'EXTRA_RULES', 1], ['command-guard', 'EXTRA_RULES', 2]]);
  assert.equal(dropped[0].why, 'no name');
  assert.ok(typeof dropped[1].why === 'string' && dropped[1].why !== '', dropped[1].why);
  assert.equal(hit.rule, 'db-drop');
});

test('check never throws: odd input is allowed', () => {
  for (const c of [undefined, null, {}, 42, '', '"', "'", '$(', '`', 'a <<', '((((', '\\', 'echo ${', 'cat <<EOF', '$\'\\x']) {
    assert.equal(check(c), null, String(c));
  }
});
