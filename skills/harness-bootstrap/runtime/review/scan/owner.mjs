// The owner's touches in an iteration: the prompts the owner typed, the go-aheads among them, the
// question cards put to the owner, and the minutes a main session sat frozen on one owner wait longer
// than 15 min (a wait that long should have parked the unit). Pure: Session records (contract K1) in.

import { labelAll } from './time.mjs';

// A short go-ahead: ok, yes, go ahead, proceed, lgtm, ship it, as recommended, ... (one or more).
const APPROVAL = /^(\s*(ok(ay)?|oke|yes|yep|ya|iya|y|go( ahead| on)?|proceed|continue|lanjut(kan)?|approve[d]?|do it|sure|fine|agree[d]?|setuju|gas|next|lgtm|merge( it)?|push( it)?|ship it|all recommended|recommended|follow (your|the) recommendation[s]?|as recommended|yes,? (go|proceed|continue|do it)|good|great|nice|thanks?|done|commit|go for it)\b[\s.!,]*)+/i;
const FROZEN_MS = 15 * 60000;

/** 'interrupt' (an interrupted-request marker), 'command' (a slash command), 'approval' (a short go-ahead) or 'substantive'. */
export function classifyPrompt(text) {
  const s = String(text ?? '').trim();
  if (/^\[Request interrupted/.test(s)) return 'interrupt';
  if (/<command-name>\/?[^<]+<\/command-name>/.test(s) || /^\/[A-Za-z][\w:.-]*(?:\s|$)/.test(s)) return 'command';
  if (/recommend/i.test(s) && s.length < 160) return 'approval';
  if (s.length < 80 && APPROVAL.test(s)) return 'approval';
  return 'substantive';
}

const inWindow = (t, sinceMs, untilMs) => Number.isFinite(t) && !(t < sinceMs) && !(t >= untilMs);

/**
 * Over the main sessions, prompts and tools with t in the window: prompts (typed by the owner),
 * goAheads (those that are a go-ahead), cards (question tools) and frozenMin (minutes of owner-labelled
 * time in one owner wait longer than 15 min, rounded).
 */
export function ownerTouches(sessions, { sinceMs, untilMs, runs = [], waits = [] } = {}) {
  let prompts = 0;
  let goAheads = 0;
  let cards = 0;
  for (const s of sessions ?? []) {
    if (s?.kind !== 'main') continue;
    for (const p of s.prompts ?? []) {
      if (p?.initiator !== 'human' || !inWindow(p.t, sinceMs, untilMs)) continue;
      prompts++;
      if (classifyPrompt(p.text) === 'approval') goAheads++;
    }
    for (const tool of s.tools ?? []) if (tool?.waitKind === 'ask' && inWindow(tool.t, sinceMs, untilMs)) cards++;
  }
  let frozenMs = 0;
  for (const { spans } of labelAll(sessions, { runs, waits, sinceMs, untilMs })) {
    // labelSession merges touching spans of one bucket: each owner span is one wait
    for (const x of spans) if (x.bucket === 'owner' && x.end - x.start > FROZEN_MS) frozenMs += x.end - x.start;
  }
  return { prompts, goAheads, cards, frozenMin: Math.round(frozenMs / 60000) };
}
