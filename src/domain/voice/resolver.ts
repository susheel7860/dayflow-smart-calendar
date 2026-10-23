import { DateTime } from 'luxon';

import { toUtcIso, weekdayOf } from '../time';
import type { CalendarEvent, EventDraft } from '../types';
import type { ClockTime, ParsedFields, TargetQuery } from './parser';

export interface DraftDefaults {
  zone: string;
  now: string;
  defaultDurationMinutes: number;
  defaultReminders: number[];
}

/**
 * Turn parsed fields into a concrete draft. Returns null when date or start time
 * is missing or still ambiguous — the caller must ask the user, never guess.
 */
export function buildDraft(f: ParsedFields, d: DraftDefaults): EventDraft | null {
  if (!f.title || !f.date || !f.start || !f.start.meridiemKnown) return null;
  if (f.end && !f.end.meridiemKnown) return null;
  const now = DateTime.fromISO(d.now, { zone: 'utc' }).setZone(d.zone);
  let start = at(f.date, f.start, d.zone);
  if (f.recurrence && start < now) {
    // A rule like "every Monday at 7" starting today after 7 AM begins with the next match.
    const days = f.recurrence.byWeekday;
    let next = start.plus({ days: 1 });
    while (days?.length && !days.includes(weekdayOf(next))) next = next.plus({ days: 1 });
    start = f.recurrence.freq === 'monthly' ? start.plus({ months: 1 }) : next;
  }
  let end: DateTime;
  if (f.end) {
    end = at(start.toISODate()!, f.end, d.zone);
    if (end <= start) end = end.plus({ days: 1 }); // crosses midnight: "11 PM to 1 AM"
  } else {
    end = start.plus({ minutes: f.durationMinutes ?? d.defaultDurationMinutes });
  }
  return {
    title: f.title,
    startAt: toUtcIso(start),
    endAt: toUtcIso(end),
    timeZone: d.zone,
    priority: 'medium',
    reminders: d.defaultReminders,
    recurrence: f.recurrence ?? null,
    source: 'voice',
    categoryId: null,
  };
}

function at(date: string, t: ClockTime, zone: string): DateTime {
  return DateTime.fromISO(date, { zone }).set({ hour: t.hour, minute: t.minute, second: 0, millisecond: 0 });
}

/** New time for a reschedule, keeping the event's duration and (if no date said) its local day. */
export function rescheduleTimes(event: CalendarEvent, f: ParsedFields, zone: string): { startAt: string; endAt: string } | null {
  if (f.start && !f.start.meridiemKnown) return null;
  const origStart = DateTime.fromISO(event.startAt, { zone: 'utc' }).setZone(zone);
  const duration = DateTime.fromISO(event.endAt).diff(DateTime.fromISO(event.startAt), 'minutes').minutes;
  const date = f.date ?? origStart.toISODate()!;
  const time = f.start ?? { hour: origStart.hour, minute: origStart.minute, meridiemKnown: true };
  if (!f.date && !f.start) return null;
  const start = at(date, time, zone);
  let end = f.end ? at(date, f.end, zone) : start.plus({ minutes: f.durationMinutes ?? duration });
  if (end <= start) end = end.plus({ days: 1 });
  return { startAt: toUtcIso(start), endAt: toUtcIso(end) };
}

export interface TargetMatch {
  event: CalendarEvent;
  score: number;
}

/**
 * Rank events against a spoken description. Callers must ask the user to pick
 * when more than one candidate remains — never act on an ambiguous match.
 */
export function matchTargets(
  q: TargetQuery,
  events: CalendarEvent[],
  opts: { zone: string; now: string; statuses: CalendarEvent['status'][] },
): TargetMatch[] {
  const now = DateTime.fromISO(opts.now, { zone: 'utc' }).setZone(opts.zone);
  const words = q.words.map(stem);
  const results: TargetMatch[] = [];
  for (const e of events) {
    if (!opts.statuses.includes(e.status)) continue;
    const local = DateTime.fromISO(e.startAt, { zone: 'utc' }).setZone(opts.zone);
    if (q.date && local.toISODate() !== q.date) continue;
    if (q.time) {
      if (!q.time.meridiemKnown) {
        if (local.hour % 12 !== q.time.hour % 12 || local.minute !== q.time.minute) continue;
      } else if (local.hour !== q.time.hour || local.minute !== q.time.minute) continue;
    }
    const titleWords = `${e.title} ${e.location ?? ''}`.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).map(stem);
    const hits = words.filter((w) => titleWords.some((t) => t === w || (w.length > 3 && t.startsWith(w)) || (t.length > 3 && w.startsWith(t)))).length;
    // Generic nouns like "appointment" may not be in the title; require at least one hit when words were given.
    const generic = words.filter((w) => GENERIC.has(w)).length;
    if (words.length && hits === 0 && !(q.time && words.length === generic)) continue;
    const proximityDays = Math.abs(local.diff(now, 'days').days);
    const score = hits * 10 + (q.time ? 5 : 0) + (q.date ? 5 : 0) - Math.min(proximityDays, 30) * 0.1;
    results.push({ event: e, score });
  }
  results.sort((a, b) => b.score - a.score);
  if (results.length < 2) return results;
  // Keep only the tied top tier, so a clear winner is returned alone.
  const top = results[0].score;
  return results.filter((r) => top - r.score < 3);
}

const GENERIC = new Set(['appointment', 'meeting', 'event', 'session', 'call', 'task'].map(stem));

function stem(w: string): string {
  return w.toLowerCase().replace(/(ing|es|s)$/, '');
}
