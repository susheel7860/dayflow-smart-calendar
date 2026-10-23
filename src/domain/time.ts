import { DateTime, Interval } from 'luxon';

import type { TimeRange, Weekday } from './types';

/** All wall-clock math goes through Luxon with an explicit IANA zone (DST-safe). */

export const WEEKDAYS: Weekday[] = ['MO', 'TU', 'WE', 'TH', 'FR', 'SA', 'SU'];

export function isValidTimeZone(zone: string): boolean {
  return DateTime.local().setZone(zone).isValid;
}

export function toZoned(iso: string, zone: string): DateTime {
  return DateTime.fromISO(iso, { zone: 'utc' }).setZone(zone);
}

export function toUtcIso(dt: DateTime): string {
  return dt.toUTC().toISO({ suppressMilliseconds: true })!;
}

/** Canonical storage format "YYYY-MM-DDTHH:MM:SSZ" (lexicographic order = chronological order). */
export function normalizeIso(iso: string): string {
  const dt = DateTime.fromISO(iso, { zone: 'utc' });
  if (!dt.isValid) throw new Error(`Invalid timestamp: ${iso}`);
  return toUtcIso(dt.set({ millisecond: 0 }));
}

/** Build a UTC instant from a local date + "HH:mm" in a zone. Non-existent DST times shift forward. */
export function localToUtc(date: string, time: string, zone: string): string {
  const [hour, minute] = time.split(':').map(Number);
  const dt = DateTime.fromISO(date, { zone }).set({ hour, minute, second: 0, millisecond: 0 });
  if (!dt.isValid) throw new Error(`Invalid local date/time ${date} ${time} in ${zone}`);
  return toUtcIso(dt);
}

export function minutesBetween(startIso: string, endIso: string): number {
  return Math.round(
    DateTime.fromISO(endIso).diff(DateTime.fromISO(startIso), 'minutes').minutes,
  );
}

export function addMinutes(iso: string, minutes: number): string {
  return toUtcIso(DateTime.fromISO(iso, { zone: 'utc' }).plus({ minutes }));
}

/** Local calendar day [start, end) of the given instant, as UTC ISO strings. */
export function dayBounds(iso: string, zone: string): TimeRange {
  const local = toZoned(iso, zone).startOf('day');
  return { start: toUtcIso(local), end: toUtcIso(local.plus({ days: 1 })) };
}

export function rangeForDays(anchorLocalDate: string, days: number, zone: string): TimeRange {
  const start = DateTime.fromISO(anchorLocalDate, { zone }).startOf('day');
  return { start: toUtcIso(start), end: toUtcIso(start.plus({ days })) };
}

export function localDateKey(iso: string, zone: string): string {
  return toZoned(iso, zone).toISODate()!;
}

export function weekdayOf(dt: DateTime): Weekday {
  return WEEKDAYS[dt.weekday - 1];
}

export function formatTime(iso: string, zone: string): string {
  return toZoned(iso, zone).toFormat('h:mm a');
}

export function formatRange(startIso: string, endIso: string, zone: string): string {
  const s = toZoned(startIso, zone);
  const e = toZoned(endIso, zone);
  const sameDay = s.hasSame(e, 'day');
  return sameDay
    ? `${s.toFormat('ccc d LLL, h:mm a')} – ${e.toFormat('h:mm a')}`
    : `${s.toFormat('ccc d LLL, h:mm a')} – ${e.toFormat('ccc d LLL, h:mm a')}`;
}

export function formatDuration(minutes: number): string {
  if (minutes < 60) return `${minutes} min`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

/** Clip a range to a day and return the minutes-from-midnight span (for timeline layout). */
export function clipToDay(range: TimeRange, dayStartIso: string, zone: string) {
  const day = Interval.fromDateTimes(
    toZoned(dayStartIso, zone),
    toZoned(dayStartIso, zone).plus({ days: 1 }),
  );
  const ev = Interval.fromDateTimes(toZoned(range.start, zone), toZoned(range.end, zone));
  const clipped = day.intersection(ev);
  if (!clipped || !clipped.start || !clipped.end) return null;
  const dayStart = day.start!;
  return {
    startMin: clipped.start.diff(dayStart, 'minutes').minutes,
    endMin: clipped.end.diff(dayStart, 'minutes').minutes,
  };
}
