import { DateTime } from 'luxon';

import { toUtcIso, toZoned, weekdayOf, WEEKDAYS } from './time';
import type { RecurrenceRule, TimeRange } from './types';

/** Occurrences are materialized up to this many days ahead for unbounded series (mirrors SQL). */
export const SERIES_HORIZON_DAYS = 365;
export const MAX_OCCURRENCES = 730;

export interface ExpandOptions {
  /** First occurrence start (UTC ISO). Defines the wall-clock time-of-day. */
  start: string;
  durationMinutes: number;
  zone: string;
  rule: RecurrenceRule;
  /** Stop generating after this instant (defaults to start + horizon). */
  horizonEnd?: string;
}

/**
 * Expand a recurrence rule into concrete occurrences. Each occurrence keeps the
 * same local wall-clock start time in `zone`, so a 7:00 AM gym session stays at
 * 7:00 AM across DST changes (its UTC offset changes instead).
 * Monthly rules on the 29th–31st skip months that lack that day (RFC 5545 behaviour).
 */
export function expandRecurrence(o: ExpandOptions): TimeRange[] {
  const first = toZoned(o.start, o.zone);
  const interval = Math.max(1, o.rule.interval || 1);
  const horizon = o.horizonEnd
    ? DateTime.fromISO(o.horizonEnd, { zone: 'utc' })
    : first.plus({ days: SERIES_HORIZON_DAYS });
  const until = o.rule.until
    ? DateTime.fromISO(o.rule.until, { zone: o.zone }).endOf('day')
    : null;
  const limit = Math.min(o.rule.count ?? MAX_OCCURRENCES, MAX_OCCURRENCES);
  const out: TimeRange[] = [];
  const time = { hour: first.hour, minute: first.minute, second: 0, millisecond: 0 };

  const push = (local: DateTime): boolean => {
    if (until && local > until) return false;
    if (local.toUTC() > horizon) return false;
    if (out.length >= limit) return false;
    out.push({ start: toUtcIso(local), end: toUtcIso(local.plus({ minutes: o.durationMinutes })) });
    return true;
  };

  if (o.rule.freq === 'daily') {
    for (let i = 0; ; i += interval) {
      if (!push(first.startOf('day').plus({ days: i }).set(time))) break;
    }
  } else if (o.rule.freq === 'weekly') {
    const days = (o.rule.byWeekday?.length ? o.rule.byWeekday : [weekdayOf(first)])
      .map((d) => WEEKDAYS.indexOf(d))
      .sort((a, b) => a - b);
    const weekStart = first.startOf('week'); // ISO weeks start Monday
    outer: for (let w = 0; ; w += interval) {
      for (const idx of days) {
        const local = weekStart.plus({ weeks: w, days: idx }).set(time);
        if (local < first) continue;
        if (!push(local)) break outer;
      }
    }
  } else {
    const dom = first.day;
    for (let m = 0; m < MAX_OCCURRENCES * interval; m += interval) {
      const month = first.startOf('month').plus({ months: m });
      if (dom > month.daysInMonth!) {
        if (month.toUTC() > horizon || (until && month > until)) break;
        continue;
      }
      if (!push(month.set({ day: dom, ...time }))) break;
    }
  }
  return out;
}

export function describeRule(rule: RecurrenceRule): string {
  const every = rule.interval > 1 ? `Every ${rule.interval} ` : 'Every ';
  const unit = { daily: 'day', weekly: 'week', monthly: 'month' }[rule.freq];
  let text = rule.interval > 1 ? `${every}${unit}s` : `${every}${unit}`;
  if (rule.freq === 'weekly' && rule.byWeekday?.length) {
    const names: Record<string, string> = { MO: 'Mon', TU: 'Tue', WE: 'Wed', TH: 'Thu', FR: 'Fri', SA: 'Sat', SU: 'Sun' };
    text += ` on ${rule.byWeekday.map((d) => names[d]).join(', ')}`;
  }
  if (rule.until) text += ` until ${rule.until}`;
  if (rule.count) text += `, ${rule.count} times`;
  return text;
}
