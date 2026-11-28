// Guard refusals of an iteration, sorted into classes: a real catch, a habit rule at work, a false
// alarm on a harmless command, the guard failing on itself, the owner's own key refused, a guard unit
// testing the live hook, and a rule this scanner does not know. Two sources: the refusals in the
// Session records (contract K1, `tools[].refusal`) and the guard log the guard and git hooks append
// to (`$HARNESS_HOME/guard-log/<YYYY-MM-DD>.jsonl`, one line per deny, ask or fail-open).
// Pure but for readGuardLog, which only reads.

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

export const CLASSES = ['real', 'habit', 'falseAlarm', 'selfFail', 'ownerKey', 'test', 'other'];

const HABIT = new Set(['unbounded-wait', 'full-verify-executor', 'codex-background']);
const SELF_FAIL = /^(guard-|unreadable-|unresolved-)/;
// The v13 guard's rules (still in older transcripts), then v14's: the git hooks' (runtime/git-hooks/)
// and the command guard's remote-change ask.
const KNOWN = new Set([
  'push-mainline-held', 'merge-ff-mainline', 'force-push-mainline', 'delete-mainline', 'push-deploys',
  'no-verify', 'protected-path', 'credential-read', 'hooks-path-override', 'landing-override', 'host-override',
  'home-host', 'precommit', 'scope', 'landing-check', 'outside-worktree', 'mainline-rewind', 'push-mainline',
  'remote-change',
]);
const MATCH_MS = 10_000;

// The programs that print or copy a file named on their command line (the command guard's list).
const READERS = new Set(['cat', 'tac', 'nl', 'head', 'tail', 'less', 'more', 'bat', 'sed', 'gsed', 'awk', 'gawk', 'mawk', 'nawk', 'grep', 'egrep', 'fgrep', 'rg', 'ag', 'strings', 'xxd', 'od', 'hexdump', 'base64', 'base32', 'jq', 'yq', 'diff', 'dd', 'cp', 'scp', 'rsync',
  'sort', 'uniq', 'cut', 'paste', 'rev', 'fold', 'column', 'pr', 'iconv', 'cmp', 'comm', 'source', '.', 'gzip', 'zcat', 'bzip2',
  'xz', 'zip', 'tar', 'ditto', 'install', 'openssl', 'curl', 'wget', 'vim', 'vi', 'ex', 'nano', 'emacs', 'view', 'php', 'deno']);
// Readers whose first operand is a pattern or a script, not a file, unless an option gave it.
const PATTERN_FIRST = new Set(['grep', 'egrep', 'fgrep', 'rg', 'ag', 'sed', 'gsed', 'awk', 'gawk', 'mawk', 'nawk', 'jq', 'yq']);
// Short options that take the next word: [pattern-giving (the value is not a file), file-giving, other].
const OPTION_VALUES = {
  grep: ['e', 'f', 'ABCmdD'], egrep: ['e', 'f', 'ABCmdD'], fgrep: ['e', 'f', 'ABCmdD'],
  rg: ['e', 'f', 'ABCmgtTjM'], ag: ['', '', 'ABCmG'],
  sed: ['e', 'f', ''], gsed: ['e', 'f', ''],
  awk: ['', 'f', 'Fv'], gawk: ['', 'f', 'Fv'], mawk: ['', 'f', 'Fv'], nawk: ['', 'f', 'Fv'],
  head: ['', '', 'nc'], tail: ['', '', 'nc'], cut: ['', '', 'dfcb'], sort: ['', '', 'tkoS'],
};
const LONG_PATTERN = /^--(?:regexp|expression)(?:=|$)/;
const LONG_FILE = /^--file(?:=|$)/;
// Words a wrapper puts before the real program.
const WRAPPERS = new Set(['sudo', 'command', 'env', 'nohup', 'time', 'exec', 'nice', 'xargs', 'builtin']);

/** Is `word` a path to a credential file (C9 list: ~/.ssh/* but keys' .pub and known_hosts, .env*, ...)? */
function isCredentialPath(word) {
  const w = String(word);
  if (!w || /[\\^()|+]/.test(w)) return false; // a regex, not a path
  const parts = w.split('/');
  const base = parts[parts.length - 1];
  if (!base) return false;
  if (parts.slice(0, -1).includes('.ssh')) return !base.endsWith('.pub') && !base.startsWith('known_hosts');
  if (base === '.env.example' || /^id_.*\.pub$/.test(base)) return false;
  return /^(?:\.env(?:\..+)?|\.npmrc|\.netrc|\.pgpass|.+\.pem|.+\.key|id_.+|credentials.*|.+\.p12)$/.test(base);
}

/** The text with each heredoc body (terminated or not) replaced by a marker. */
function stripHeredocs(cmd) {
  return String(cmd ?? '')
    .replace(/(?<!<)<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*?\n[ \t]*\2(?=\s|$)/g, ' <<HEREDOC')
    .replace(/(?<!<)<<-?\s*(['"]?)(\w+)\1[^\n]*\n[\s\S]*$/, ' <<HEREDOC');
}

/** The text with heredoc bodies and quoted strings replaced: what the shell runs as words. */
function unquoted(cmd) {
  return stripHeredocs(cmd).replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, 'Q');
}

/**
 * A shell line (heredoc bodies stripped) -> its simple commands, each a list of words
 * `{ text, op }`: quotes removed from a word's text, a redirection an `op` word of its own.
 */
function lex(cmd) {
  const s = stripHeredocs(cmd);
  const segs = [];
  let words = [];
  let cur = null;
  const add = (t) => {
    cur ??= { text: '', op: false };
    cur.text += t;
  };
  const endWord = () => {
    if (cur !== null) words.push(cur);
    cur = null;
  };
  const endSeg = () => {
    endWord();
    if (words.length) segs.push(words);
    words = [];
  };
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '\\') {
      if (s[i + 1] !== '\n') add(s[i + 1] ?? '');
      i++;
    } else if (ch === "'") {
      const end = s.indexOf("'", i + 1) === -1 ? s.length : s.indexOf("'", i + 1);
      add(s.slice(i + 1, end));
      i = end;
    } else if (ch === '"') {
      let j = i + 1;
      let text = '';
      for (; j < s.length && s[j] !== '"'; j++) {
        if (s[j] === '\\' && j + 1 < s.length) j++;
        text += s[j];
      }
      add(text);
      i = j;
    } else if (ch === ' ' || ch === '\t') endWord();
    else if (ch === '$' && s[i + 1] === '(') {
      endSeg();
      i++;
    } else if ('\n;|&()`{}'.includes(ch)) endSeg();
    else if (ch === '<' || ch === '>') {
      if (cur && /^\d+$/.test(cur.text)) cur = null; // a file descriptor number
      endWord();
      let op = ch;
      while (i + 1 < s.length && '<>&|'.includes(s[i + 1])) op += s[++i];
      if (op.endsWith('&')) while (i + 1 < s.length && /[\d-]/.test(s[i + 1])) op += s[++i];
      words.push({ text: op, op: true });
    } else add(ch);
  }
  endSeg();
  return segs;
}

/** A simple command's program name (basename) and the words after it; null when there is none. */
function program(words) {
  let i = 0;
  while (i < words.length) {
    const w = words[i];
    if (w.op) {
      i += 2;
      continue;
    }
    if (/^[A-Za-z_]\w*=/.test(w.text)) {
      i++;
      continue;
    }
    const name = w.text.split('/').pop();
    if (name === 'timeout') {
      i++;
      while (i < words.length && words[i].text.startsWith('-')) i++;
      i++; // the duration
      continue;
    }
    if (WRAPPERS.has(name)) {
      i++;
      while (i < words.length && !words[i].op && words[i].text.startsWith('-')) i++;
      continue;
    }
    return { name, args: words.slice(i + 1) };
  }
  return null;
}

/** The words a simple command reads as files: a reader's operands and every `<` redirection. */
function readWords(words) {
  const out = [];
  for (let i = 0; i < words.length; i++) if (words[i].op && words[i].text === '<' && words[i + 1]) out.push(words[i + 1].text);
  const p = program(words);
  if (!p || !READERS.has(p.name)) return out;
  const [patOpts, fileOpts, valueOpts] = OPTION_VALUES[p.name] ?? ['', '', ''];
  const operands = [];
  let patternGiven = false;
  let rest = false;
  for (let i = 0; i < p.args.length; i++) {
    const w = p.args[i];
    if (w.op) {
      i++;
      continue;
    }
    const t = w.text;
    if (rest || t === '-' || !t.startsWith('-')) {
      if (t !== '') operands.push(t);
    } else if (t === '--') rest = true;
    else if (t.startsWith('--')) {
      if (LONG_PATTERN.test(t)) {
        patternGiven = true;
        if (!t.includes('=')) i++;
      } else if (LONG_FILE.test(t)) {
        patternGiven = true;
        if (t.includes('=')) out.push(t.slice(t.indexOf('=') + 1));
        else if (p.args[i + 1]) out.push(p.args[++i].text);
      }
    } else {
      // a cluster of short options: the first that takes a value takes the rest of the word or the next word
      for (let k = 1; k < t.length; k++) {
        const o = t[k];
        if (!patOpts.includes(o) && !fileOpts.includes(o) && !valueOpts.includes(o)) continue;
        const value = k + 1 < t.length ? t.slice(k + 1) : p.args[++i]?.text ?? '';
        if (patOpts.includes(o)) patternGiven = true;
        if (fileOpts.includes(o)) {
          patternGiven = true;
          out.push(value);
        }
        break;
      }
    }
  }
  if (PATTERN_FIRST.has(p.name) && !patternGiven) operands.shift();
  return out.concat(operands);
}

/** True when `cmd` holds a segment that starts (after env assignments) with the owner form. */
function ownerForm(cmd) {
  const s = unquoted(String(cmd ?? '').replace(/HARNESS_LANDING=(['"])owner\1/g, 'HARNESS_LANDING=owner'));
  return s
    .split(/&&|\|\||;|\||\n|&|\(|\)|`|\$\(/)
    .some((seg) => /^\s*(?:[A-Za-z_]\w*=\S*\s+)*HARNESS_LANDING=owner\s+git\s+(?:-[Cc]\s+\S+\s+)*merge\b/.test(seg));
}

/** `name` is in the command's text but only inside quoted text or a heredoc body. */
const onlyQuoted = (cmd, name) => String(cmd ?? '').includes(name) && !unquoted(cmd).includes(name);

/**
 * The class of one refusal. 'test' comes from the session (see refusalCounts), and from 'precommit': the
 * project's staged check went red or did not start, a test result and not a guard catch.
 */
export function classifyRefusal({ rule, reason: _reason = '', cmd = '' } = {}) {
  const r = String(rule ?? '');
  const c = String(cmd ?? '');
  if (HABIT.has(r)) return 'habit';
  if (SELF_FAIL.test(r)) return 'selfFail';
  if (!KNOWN.has(r)) return 'other';
  if (r === 'precommit') return 'test';
  if (r === 'landing-override') {
    if (ownerForm(c)) return 'ownerKey';
    return onlyQuoted(c, 'HARNESS_LANDING') ? 'falseAlarm' : 'real';
  }
  if (r === 'credential-read') return lex(c).some((words) => readWords(words).some(isCredentialPath)) ? 'real' : 'falseAlarm';
  if (r === 'hooks-path-override') return /core\.hookspath/i.test(c) ? 'real' : 'falseAlarm';
  if (r === 'host-override') return onlyQuoted(c, 'HARNESS_HOST') ? 'falseAlarm' : 'real';
  return 'real';
}

const pad = (n) => String(n).padStart(2, '0');
const localDate = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const MAX_DAYS = 400;

/**
 * The guard log's lines in [sinceMs, untilMs), from `<harnessHome>/guard-log/<local date>.jsonl` for
 * every local date of the window; with `top` or `project`, only the lines of that repository (either
 * matching keeps a line). Read-only; never throws: a bad line or an unreadable file is in `unread`.
 */
export function readGuardLog(harnessHome, { sinceMs, untilMs, top = null, project = null } = {}) {
  const lines = [];
  const unread = new Set();
  if (!harnessHome || !Number.isFinite(sinceMs) || !Number.isFinite(untilMs) || untilMs <= sinceMs) return { lines, unread: [] };
  const first = new Date(sinceMs);
  const day = new Date(first.getFullYear(), first.getMonth(), first.getDate());
  for (let n = 0; n < MAX_DAYS && day.getTime() < untilMs; n++, day.setDate(day.getDate() + 1)) {
    let text;
    try {
      text = readFileSync(join(harnessHome, 'guard-log', `${localDate(day)}.jsonl`), 'utf8');
    } catch (error) {
      if (error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR') unread.add('guard-log io');
      continue;
    }
    for (const raw of text.split('\n')) {
      if (!raw.trim()) continue;
      let o;
      try {
        o = JSON.parse(raw);
      } catch {
        unread.add('guard-log line');
        continue;
      }
      const t = o && typeof o === 'object' ? Date.parse(o.at) : NaN;
      if (!Number.isFinite(t)) {
        unread.add('guard-log line');
        continue;
      }
      if (t < sinceMs || t >= untilMs) continue;
      const filtered = top !== null || project !== null;
      if (filtered && !((top !== null && o.top === top) || (project !== null && o.project === project))) continue;
      lines.push({
        at: o.at, t, project: o.project ?? null, top: o.top ?? null, session: o.session ?? null, host: o.host ?? null,
        decision: o.decision, rule: String(o.rule ?? ''), reason: String(o.reason ?? ''), cmd: String(o.cmd ?? ''),
      });
    }
  }
  lines.sort((a, b) => a.t - b.t);
  return { lines, unread: [...unread] };
}

const inWindow = (t, sinceMs, untilMs) => Number.isFinite(t) && !(t < sinceMs) && !(t >= untilMs);
const clip = (s, n) => String(s ?? '').slice(0, n);

/**
 * Refusal counts by class over the sessions' transcript refusals and the guard log's lines in the
 * window: a log deny that is a transcript refusal (same session or none, same rule, within 10 s) is
 * counted once; asks and fail-opens come from the log only, a fail-open also counted as selfFail.
 */
export function refusalCounts(sessions, { sinceMs, untilMs, isTestSession = () => false, guardLog = [] } = {}) {
  const out = { real: 0, habit: 0, falseAlarm: 0, selfFail: 0, ownerKey: 0, test: 0, other: 0, asks: 0, falseAsk: 0, failOpen: 0, byRule: {}, items: [] };
  const byId = new Map();
  const denies = [];
  const deny = (sessionId, t, rule, cls, cmd, source) => {
    out[cls]++;
    out.byRule[rule] = (out.byRule[rule] ?? 0) + 1;
    const item = { sessionId, t, rule, class: cls, cmd: clip(cmd, 200), source, decision: 'deny' };
    out.items.push(item);
    return item;
  };
  for (const s of sessions ?? []) {
    byId.set(s.id, s);
    const test = Boolean(isTestSession(s));
    for (const tool of s.tools ?? []) {
      if (!tool?.refusal || !inWindow(tool.t, sinceMs, untilMs)) continue;
      const { rule, reason } = tool.refusal;
      const cls = test ? 'test' : classifyRefusal({ rule, reason, cmd: tool.cmd ?? '' });
      denies.push({ item: deny(s.id, tool.t, rule, cls, tool.cmd, 'transcript'), matched: false });
    }
  }
  for (const line of guardLog ?? []) {
    const t = Number.isFinite(line?.t) ? line.t : Date.parse(line?.at);
    if (!inWindow(t, sinceMs, untilMs)) continue;
    const sessionId = line.session ?? null;
    if (line.decision === 'ask') {
      out.asks++;
      const cls = classifyRefusal(line);
      if (cls === 'falseAlarm') out.falseAsk++;
      out.items.push({ sessionId, t, rule: line.rule, class: cls, cmd: clip(line.cmd, 200), source: 'log', decision: 'ask' });
    } else if (line.decision === 'failopen') {
      out.failOpen++;
      out.selfFail++;
      out.items.push({ sessionId, t, rule: line.rule, class: 'selfFail', cmd: clip(line.cmd, 200), source: 'log', decision: 'failopen' });
    } else if (line.decision === 'deny') {
      let twin = null;
      for (const d of denies) {
        if (d.matched || d.item.rule !== line.rule || Math.abs(d.item.t - t) > MATCH_MS) continue;
        if (sessionId !== null && d.item.sessionId !== sessionId) continue;
        if (!twin || Math.abs(d.item.t - t) < Math.abs(twin.item.t - t)) twin = d;
      }
      if (twin) {
        twin.matched = true;
        continue;
      }
      const s = sessionId === null ? null : byId.get(sessionId);
      const cls = s && isTestSession(s) ? 'test' : classifyRefusal(line);
      deny(sessionId, t, line.rule, cls, line.cmd, 'log');
    }
  }
  out.items.sort((a, b) => a.t - b.t);
  return out;
}
