import { DateTime } from 'luxon';

import { addMinutes, toUtcIso, toZoned } from './time';
import type { BusyBlock, ConflictInfo, TimeRange } from './types';

/**
 * The canonical overlap rule (half-open ranges, so back-to-back events are allowed):
 *   existing_start < new_end AND existing_end > new_start
 * A buffer widens the candidate on both sides before comparing.
 * The same rule is enforced transactionally in Postgres (see server/cloud-sync/migrations).
 */
export function overlaps(a: TimeRange, b: TimeRange, bufferMinutes = 0): boolean {
  const aStart = Date.parse(addMinutes(a.start, -bufferMinutes));
  const aEnd = Date.parse(addMinutes(a.end, bufferMinutes));
  return Date.parse(b.start) < aEnd && Date.parse(b.end) > aStart;
}

export function findConflicts(
  candidate: TimeRange,
  busy: BusyBlock[],
  opts: { bufferMinutes?: number; ignoreIds?: string[] } = {},
): ConflictInfo[] {
  const ignore = new Set(opts.ignoreIds ?? []);
  return busy
    .filter((b) => !ignore.has(b.id) && overlaps(candidate, b, opts.bufferMinutes ?? 0))
    .sort((x, y) => Date.parse(x.start) - Date.parse(y.start))
    .map((b) => ({ id: b.id, title: b.title, start: b.start, end: b.end, origin: b.origin }));
}

/** Check each occurrence of a series; returns the colliding busy blocks tagged with the occurrence. */
export function findSeriesConflicts(
  occurrences: TimeRange[],
  busy: BusyBlock[],
  opts: { bufferMinutes?: number; ignoreIds?: string[] } = {},
): ConflictInfo[] {
  return occurrences.flatMap((occ) =>
    findConflicts(occ, busy, opts).map((c) => ({ ...c, occurrenceStart: occ.start })),
  );
}

export interface SlotSearchOptions {
  durationMinutes: number;
  /** Requested start; suggestions are ordered by distance from it. */
  around: string;
  zone: string;
  bufferMinutes: number;
  dayStart: string; // "HH:mm"
  dayEnd: string; // "HH:mm"
  stepMinutes?: number;
  searchDays?: number;
  limit?: number;
  /** Never suggest slots that start before this instant (defaults to now). */
  notBefore?: string;
}

/**
 * Suggest free slots near the requested time inside the user's working window.
 * Candidates are aligned to `stepMinutes` and ranked by distance from `around`,
 * preferring the same local day.
 */
export function suggestSlots(busy: BusyBlock[], o: SlotSearchOptions): TimeRange[] {
  const step = o.stepMinutes ?? 15;
  const days = o.searchDays ?? 7;
  const limit = o.limit ?? 3;
  const notBefore = Date.parse(o.notBefore ?? new Date().toISOString());
  const around = toZoned(o.around, o.zone);
  const [sh, sm] = o.dayStart.split(':').map(Number);
  const [eh, em] = o.dayEnd.split(':').map(Number);

  const candidates: { range: TimeRange; score: number }[] = [];
  for (let d = 0; d < days; d++) {
    const day = around.startOf('day').plus({ days: d });
    let cursor = day.set({ hour: sh, minute: sm });
    const windowEnd = day.set({ hour: eh, minute: em });
    while (cursor.plus({ minutes: o.durationMinutes }) <= windowEnd) {
      const range = { start: toUtcIso(cursor), end: toUtcIso(cursor.plus({ minutes: o.durationMinutes })) };
      if (Date.parse(range.start) >= notBefore && findConflicts(range, busy, { bufferMinutes: o.bufferMinutes }).length === 0) {
        const distance = Math.abs(cursor.diff(around, 'minutes').minutes);
        // Same-day suggestions first, then by closeness.
        candidates.push({ range, score: d * 100000 + distance });
      }
      cursor = cursor.plus({ minutes: step });
    }
    if (candidates.filter((c) => c.score < (d + 1) * 100000).length >= limit) break;
  }
  return candidates
    .sort((a, b) => a.score - b.score)
    .slice(0, limit)
    .map((c) => c.range)
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
}

/**
 * For a recurring series: suggest alternative times-of-day on the same dates
 * that are free for every occurrence.
 */
export function suggestSeriesTimes(
  occurrences: TimeRange[],
  busy: BusyBlock[],
  o: Omit<SlotSearchOptions, 'around' | 'searchDays' | 'notBefore' | 'durationMinutes'> & { ignoreIds?: string[] },
): TimeRange[] {
  if (occurrences.length === 0) return [];
  const step = o.stepMinutes ?? 15;
  const limit = o.limit ?? 3;
  const first = toZoned(occurrences[0].start, o.zone);
  const duration = DateTime.fromISO(occurrences[0].end).diff(DateTime.fromISO(occurrences[0].start), 'minutes').minutes;
  const [sh, sm] = o.dayStart.split(':').map(Number);
  const [eh, em] = o.dayEnd.split(':').map(Number);
  const requestedMinute = first.hour * 60 + first.minute;
  const options: { offset: number; distance: number }[] = [];
  for (let minute = sh * 60 + sm; minute + duration <= eh * 60 + em; minute += step) {
    const offset = minute - requestedMinute;
    if (offset === 0) continue;
    const shifted = occurrences.map((occ) => shiftLocal(occ, offset, o.zone));
    if (findSeriesConflicts(shifted, busy, { bufferMinutes: o.bufferMinutes, ignoreIds: o.ignoreIds }).length === 0) {
      options.push({ offset, distance: Math.abs(offset) });
    }
  }
  return options
    .sort((a, b) => a.distance - b.distance)
    .slice(0, limit)
    .map((opt) => shiftLocal(occurrences[0], opt.offset, o.zone))
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
}

function shiftLocal(range: TimeRange, minutes: number, zone: string): TimeRange {
  // Shift in wall-clock time so DST does not drift the time-of-day.
  const s = toZoned(range.start, zone).plus({ minutes });
  const e = toZoned(range.end, zone).plus({ minutes });
  return { start: toUtcIso(s), end: toUtcIso(e) };
}
