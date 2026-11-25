// harness-bootstrap iteration review: the notes export. This host's daily notes of the last N local days
// as compact JSON lines, one note each, sorted by project then date. It costs $0 and runs no model: the
// Mac's week run calls it on the other hosts over ssh (`harness review export --days <n> --json`).
// Reads only; never writes.

import fs from 'node:fs';
import path from 'node:path';
import { noteShapeErrors, readNotes } from './note.mjs';

const NOTE_FILE_RE = /^\d{4}-\d{2}-\d{2}\.json$/;
const DAY_MS = 86_400_000;

const pad2 = (n) => String(n).padStart(2, '0');
/** The local calendar date of `ms`, YYYY-MM-DD. */
export const localDate = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
};
/** A YYYY-MM-DD date moved by `days` calendar days. */
export const shiftDate = (s, days) => new Date(Date.parse(`${s}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);

/** The project directories under `<harnessHome>/daily/`, sorted; [] when there is none. */
export function projectDirs(harnessHome) {
  const daily = path.join(harnessHome, 'daily');
  try {
    return fs
      .readdirSync(daily, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort()
      .map((name) => ({ project: name, dir: path.join(daily, name) }));
  } catch {
    return [];
  }
}

/** Why the note file at `file`, dated `date`, is not a note readNotes keeps. */
function whyUnread(file, date) {
  let note;
  try {
    note = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    return err instanceof SyntaxError ? 'not JSON' : `unreadable (${err.code ?? err.message})`;
  }
  const errors = noteShapeErrors(note);
  if (errors.length) return errors.slice(0, 3).join('; ') + (errors.length > 3 ? `; ${errors.length - 3} more` : '');
  if (note.date !== date) return `date ${JSON.stringify(note.date)} is not the file's`;
  return 'skipped';
}

/**
 * Every note under `<harnessHome>/daily/<project>/` dated in the last `days` local days up to today,
 * one compact JSON line each, sorted by project then date. A note file in the window that does not
 * parse, fails noteShapeErrors or carries another date is an `unread` entry `<project>/<file>: <why>`.
 */
export function exportNotes({ harnessHome, days = 7, now = Date.now() } = {}) {
  if (typeof harnessHome !== 'string' || harnessHome === '') throw new TypeError('exportNotes: harnessHome must be a non-empty string');
  const n = Math.floor(Number(days));
  if (!(n >= 1)) throw new TypeError(`exportNotes: days must be a positive number, got ${JSON.stringify(days)}`);
  const today = localDate(now);
  const beforeDate = shiftDate(today, 1);
  const from = shiftDate(beforeDate, -n);
  const notes = [];
  const unread = [];
  for (const { project, dir } of projectDirs(harnessHome)) {
    const kept = readNotes(dir, { beforeDate, days: n });
    const keptDates = new Set(kept.map((x) => x.date));
    notes.push(...kept.map((note) => ({ project, note })));
    let names = [];
    try {
      names = fs.readdirSync(dir).filter((x) => NOTE_FILE_RE.test(x)).sort();
    } catch {
      // listed a moment ago; gone now
    }
    for (const name of names) {
      const date = name.slice(0, 10);
      if (date < from || date >= beforeDate || keptDates.has(date)) continue;
      unread.push(`${project}/${name}: ${whyUnread(path.join(dir, name), date)}`);
    }
  }
  const byText = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  notes.sort((a, b) => byText(a.project, b.project) || byText(a.note.date, b.note.date));
  return { lines: notes.map((x) => JSON.stringify(x.note)), unread };
}
