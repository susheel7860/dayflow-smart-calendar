import { DateTime } from 'luxon';

import { minutesBetween, toUtcIso, toZoned } from './time';
import type { CalendarEvent, Category } from './types';

/** Planned duration from the schedule. */
export function plannedMinutes(e: Pick<CalendarEvent, 'startAt' | 'endAt'>): number {
  return minutesBetween(e.startAt, e.endAt);
}

/** Actual duration, if known. Never guessed from the completion timestamp alone. */
export function actualMinutes(e: Pick<CalendarEvent, 'actualDurationMinutes'>): number | null {
  return e.actualDurationMinutes ?? null;
}

/** Positive = completed after the scheduled end. */
export function completionDelayMinutes(e: Pick<CalendarEvent, 'endAt' | 'completedAt'>): number | null {
  return e.completedAt ? minutesBetween(e.endAt, e.completedAt) : null;
}

export interface CompletionStats {
  scheduled: number;
  completed: number;
  rate: number; // 0..1
}

/** Cancelled events are excluded from the denominator: they were deliberately removed from the plan. */
export function completionStats(events: CalendarEvent[]): CompletionStats {
  const relevant = events.filter((e) => e.status !== 'cancelled');
  const completed = relevant.filter((e) => e.status === 'completed').length;
  return { scheduled: relevant.length, completed, rate: relevant.length ? completed / relevant.length : 0 };
}

export interface DailyPoint {
  date: string;
  planned: number;
  completed: number;
}

export function dailySeries(events: CalendarEvent[], zone: string, endDate: string, days = 7): DailyPoint[] {
  const end = DateTime.fromISO(endDate, { zone }).startOf('day');
  const points: DailyPoint[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const day = end.minus({ days: i });
    const s = Date.parse(toUtcIso(day));
    const e = Date.parse(toUtcIso(day.plus({ days: 1 })));
    const inDay = events.filter((ev) => {
      const t = Date.parse(ev.startAt);
      return t >= s && t < e && ev.status !== 'cancelled';
    });
    points.push({
      date: day.toISODate()!,
      planned: inDay.length,
      completed: inDay.filter((ev) => ev.status === 'completed').length,
    });
  }
  return points;
}

export interface CategoryShare {
  categoryId: string | null;
  name: string;
  color: string;
  minutes: number;
  share: number;
}

export function timeByCategory(events: CalendarEvent[], categories: Category[]): CategoryShare[] {
  const byId = new Map(categories.map((c) => [c.id, c]));
  const totals = new Map<string | null, number>();
  for (const e of events) {
    if (e.status === 'cancelled') continue;
    const key = e.categoryId && byId.has(e.categoryId) ? e.categoryId : null;
    totals.set(key, (totals.get(key) ?? 0) + (e.actualDurationMinutes ?? plannedMinutes(e)));
  }
  const sum = [...totals.values()].reduce((a, b) => a + b, 0);
  return [...totals.entries()]
    .map(([id, minutes]) => {
      const c = id ? byId.get(id)! : null;
      return {
        categoryId: id,
        name: c?.name ?? 'Uncategorized',
        color: c?.color ?? '#868E96',
        minutes,
        share: sum ? minutes / sum : 0,
      };
    })
    .sort((a, b) => b.minutes - a.minutes);
}

export function weekKey(iso: string, zone: string): string {
  return toZoned(iso, zone).toFormat("kkkk-'W'WW");
}
