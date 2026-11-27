// The guard audit (harness v14, slice S4, W4 and DEC-42 G13). [M] mechanism (ships as-is).
/**
 *   citeFindings({ rules, cites, knownIds, check, cwd })   -> [{ rule, status: 'cited' | 'known' | 'finding', text }]
 *   refusalSection({ harnessHome, sinceMs, untilMs })      -> { lines, lookAt }
 *   installSection({ harnessHome, host, runtimeDir })      -> { lines, findings }
 *   auditPage({ harnessHome, runtimeDir, now, days, matrix, runMatrixFn }) -> { text, findings, lookAt }
 *
 * One page for the weekly round: does the guard still stop what matters, and what does it stop that it
 * should not. The matrix (matrix.mjs runMatrix); every command-guard rule against its cite (cites.json,
 * answered by the template's check() with the cwd an empty temp dir; a rule cited only by the matrix is
 * known when known-limits.md's `## Accepted findings` lists `cite-<rule>`); the window's guard-log
 * refusals by kind (review/scan/guard.mjs, the iteration review's classifier); and, for each install
 * repos.json gives this host, migrate/check.mjs guardChecks. findings = the failing matrix rows, the cite
 * findings and the installs with a FAIL line; a SKIP is never one. It never writes in a repository and
 * never reads the real HOME: it reads harnessHome, the runtime and the repositories repos.json lists, and
 * its only spawn per repository is guardChecks's `git config --get core.hooksPath`.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { readHost } from '../install/hostfile.mjs';
import { guardChecks } from '../migrate/check.mjs';
import { localDate, readRepos } from '../review/daily.mjs';
import { readGuardLog, refusalCounts } from '../review/scan/guard.mjs';
import { knownLimitIds, runMatrix } from './matrix.mjs';

const DAY_MS = 86400000;
const LOOK_MAX = 10;
const CMD_MAX = 120;
const PROJECT_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const NO_HOST = '- no host name: harness host set <name> names this host';

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const ascii = (v) => String(v ?? '').replace(/[^\x20-\x7e]/g, '?');
const byName = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** One rule against its cite (see citeFindings). */
function citeFinding(rule, cites, known, check, cwd) {
  const finding = (why) => ({ rule, status: 'finding', text: `FINDING ${why}` });
  const entry = isObj(cites) && Object.hasOwn(cites, rule) ? cites[rule] : null;
  if (!isObj(entry)) return finding('no cite');
  const hit = check(String(entry.cmd ?? ''), { ...(isObj(entry.opts) ? entry.opts : {}), cwd, top: null });
  const ask = entry.expect === 'ask';
  if (!hit || hit.rule !== rule || (hit.owner === true) !== ask) {
    const got = hit ? `${hit.rule}${hit.owner === true ? ' (owner)' : ''}` : 'none';
    return finding(`the cite no longer gets ${entry.expect}: got ${got}`);
  }
  if (entry.source === 'matrix') {
    if (known.has(`cite-${rule}`)) return { rule, status: 'known', text: `known (cite-${rule}): matrix only` };
    return finding('matrix only: no real command cites it');
  }
  return { rule, status: 'cited', text: `cited ${entry.date} (${entry.source})` };
}

/**
 * Each rule, in RULES order, against its cites.json entry: no entry is `FINDING no cite`; an entry check()
 * no longer answers with its expect (deny: a hit with that rule and no owner; ask: that rule as an owner
 * hit) is `FINDING the cite no longer gets <expect>: got <none | rule (owner)>`; an entry whose source is
 * the matrix is `known (cite-<rule>): matrix only` when knownIds has cite-<rule>, else `FINDING matrix only:
 * no real command cites it`; any other is `cited <date> (<source>)`. check runs with cwd `cwd`, an empty
 * temp dir the caller made; with none given one is made here and removed.
 */
export function citeFindings({ rules = [], cites = {}, knownIds = [], check, cwd = null } = {}) {
  const known = new Set(knownIds);
  const own = cwd ? null : fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-audit-cites-')));
  try {
    return rules.map((rule) => citeFinding(rule, cites, known, check, cwd ?? own));
  } finally {
    if (own) fs.rmSync(own, { recursive: true, force: true });
  }
}

/**
 * The guard log of [sinceMs, untilMs) by kind: the counts line, `By rule:` (the denies, by count, then
 * name), the falseAlarm and other items to look at (at most 10 shown; lookAt holds them all), and the
 * Unread line when readGuardLog could not read something. refusalCounts gets no sessions, so each counted
 * log line (deny, ask, failopen) is one of its items, in the same order.
 */
export function refusalSection({ harnessHome, sinceMs, untilMs } = {}) {
  const { lines: log, unread } = readGuardLog(harnessHome, { sinceMs, untilMs });
  const c = refusalCounts([], { sinceMs, untilMs, guardLog: log });
  const counted = log.filter((l) => ['deny', 'ask', 'failopen'].includes(l.decision));
  const paired = counted.length === c.items.length;
  const lookAt = c.items.map((item, i) => {
    const l = paired && counted[i].t === item.t && counted[i].rule === item.rule ? counted[i] : null;
    return { ...item, at: l ? l.at : new Date(item.t).toISOString(), project: l ? l.project : null };
  }).filter((x) => x.class === 'falseAlarm' || x.class === 'other');
  const byRule = Object.entries(c.byRule).sort((a, b) => b[1] - a[1] || byName(a[0], b[0]));
  const lines = [
    `real ${c.real} | habit ${c.habit} | falseAlarm ${c.falseAlarm} | selfFail ${c.selfFail} | ownerKey ${c.ownerKey} | other ${c.other} | asks ${c.asks} (false ${c.falseAsk}) | failopen ${c.failOpen}`,
    `By rule: ${byRule.length ? byRule.map(([rule, n]) => `${ascii(rule)} ${n}`).join(', ') : 'none'}`,
  ];
  if (lookAt.length) {
    lines.push(`To look at (falseAlarm and other, at most ${LOOK_MAX}):`);
    for (const x of lookAt.slice(0, LOOK_MAX)) {
      lines.push(`- ${ascii(x.at)} ${x.project ? ascii(x.project) : '-'} ${ascii(x.rule)} ${x.class}: ${ascii(String(x.cmd ?? '').slice(0, CMD_MAX))}`);
    }
  } else lines.push('To look at: none');
  if (unread.length) lines.push(`Unread: ${unread.map(ascii).join(', ')}`);
  return { lines, lookAt };
}

/** repos.json's schema 2 entries whose home is not `host` (readRepos leaves them out), for their SKIP lines; never throws. */
function otherHomes(harnessHome, host) {
  try {
    const r = JSON.parse(fs.readFileSync(path.join(String(harnessHome ?? ''), 'repos.json'), 'utf8'));
    if (!isObj(r) || r.schema !== 2 || !Array.isArray(r.repos)) return [];
    return r.repos.filter((x) => isObj(x) && typeof x.path === 'string' && path.isAbsolute(x.path)
      && typeof x.project === 'string' && PROJECT_RE.test(x.project) && x.home !== host)
      .map((x) => ({ project: x.project, home: typeof x.home === 'string' && x.home ? x.home : 'none' }));
  } catch {
    return [];
  }
}

function isDir(p) {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/**
 * One line per install of `host` (readRepos): `- <project>: SKIP missing <top>` when its top is no
 * directory, else guardChecks: `- <project>: OK` or `- <project>: FAIL <each FAIL what, joined by "; ">`;
 * then `- <project>: SKIP home <home>` for each schema 2 entry of another host, and readRepos's own lines
 * as `- note: <line>`. findings: the FAIL lines (without the dash). No host: the one no-host line.
 */
export function installSection({ harnessHome, host, runtimeDir = null } = {}) {
  if (!host) return { lines: [NO_HOST], findings: [] };
  const { repos, lines: notes } = readRepos(harnessHome, host);
  const lines = [];
  const findings = [];
  for (const { top, project } of repos) {
    if (!isDir(top)) {
      lines.push(`- ${project}: SKIP missing ${top}`);
      continue;
    }
    const fails = guardChecks({ top, runtimeDir }).items.filter((x) => x.status === 'FAIL').map((x) => x.what);
    if (!fails.length) {
      lines.push(`- ${project}: OK`);
      continue;
    }
    const line = `${project}: FAIL ${fails.join('; ')}`;
    lines.push(`- ${line}`);
    findings.push(line);
  }
  for (const x of otherHomes(harnessHome, host)) lines.push(`- ${x.project}: SKIP home ${x.home}`);
  for (const n of notes) lines.push(`- note: ${n}`);
  return { lines: lines.map(ascii), findings: findings.map(ascii) };
}

/** host.json's host under harnessHome, or null (no file, not JSON, or no name). */
function hostName(harnessHome) {
  try {
    const h = readHost(harnessHome);
    return isObj(h) && typeof h.host === 'string' && h.host ? h.host : null;
  } catch {
    return null;
  }
}

/** The command guard of runtimeDir, imported with the cwd at `cwd` and no bindings variable: no repository binds it. */
async function importGuard(runtimeDir, cwd) {
  const was = process.cwd();
  const saved = {};
  for (const k of ['HARNESS_BINDINGS', 'HARNESS_BINDINGS_REF']) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
  try {
    process.chdir(cwd);
    return await import(pathToFileURL(path.join(runtimeDir, 'templates', 'command-guard.mjs')).href);
  } finally {
    process.chdir(was);
    for (const [k, v] of Object.entries(saved)) if (v !== undefined) process.env[k] = v;
  }
}

/** The page (see the header); `now` dates it and ends the window of `days` days. */
export async function auditPage({ harnessHome, runtimeDir, now = Date.now(), days = 7, matrix = true, runMatrixFn = runMatrix } = {}) {
  const host = hostName(harnessHome);
  const guardDir = path.join(runtimeDir, 'runtime', 'guard');
  const cites = JSON.parse(fs.readFileSync(path.join(guardDir, 'cites.json'), 'utf8'));
  const knownIds = knownLimitIds(fs.readFileSync(path.join(guardDir, 'known-limits.md'), 'utf8'), 'Accepted findings');
  const scratch = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'harness-audit-')));
  let cited;
  try {
    const guard = await importGuard(runtimeDir, scratch);
    cited = citeFindings({ rules: guard.RULES, cites, knownIds, check: guard.check, cwd: scratch });
  } finally {
    fs.rmSync(scratch, { recursive: true, force: true });
  }
  const findings = [];
  const page = [`# Guard audit: ${host ?? 'no host'} ${localDate(now)}`, '', '## Matrix'];
  if (matrix) {
    const r = await runMatrixFn({ runtimeDir });
    page.push(`MATRIX ${r.passed}/${r.total}`);
    for (const x of r.results.filter((y) => !y.ok)) {
      page.push(`- FAIL ${x.id} want ${x.want} got ${x.got}`);
      findings.push(`matrix ${x.id} want ${x.want} got ${x.got}`);
    }
  } else page.push('matrix: not run (--no-matrix)');
  page.push('', '## Rules and cites');
  for (const f of cited) {
    page.push(`- ${f.rule}: ${f.text}`);
    if (f.status === 'finding') findings.push(`${f.rule}: ${f.text}`);
  }
  const sinceMs = now - days * DAY_MS;
  const refusals = refusalSection({ harnessHome, sinceMs, untilMs: now });
  page.push('', `## Refusals ${localDate(sinceMs)} to ${localDate(now)} (guard log)`, ...refusals.lines);
  const installs = installSection({ harnessHome, host, runtimeDir });
  findings.push(...installs.findings);
  page.push('', `## Installs on ${host ?? 'no host'}`, ...installs.lines, '', `Findings: ${findings.length}`);
  return { text: `${page.map(ascii).join('\n')}\n`, findings: findings.map(ascii), lookAt: refusals.lookAt };
}
