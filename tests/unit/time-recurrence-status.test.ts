import { DateTime } from 'luxon';

import { completionDelayMinutes, completionStats, dailySeries, plannedMinutes, timeByCategory } from '@/domain/insights';
import { expandRecurrence } from '@/domain/recurrence';
import { canTransition, isOverdue } from '@/domain/status';
import { clipToDay, dayBounds, localToUtc } from '@/domain/time';
import { DEFAULT_CATEGORIES, type CalendarEvent } from '@/domain/types';
import { validateDraft, sanitizeText } from '@/domain/validation';

describe('time zones & DST', () => {
  it('converts local wall-clock to UTC across the US DST change (Nov 1 2026)', () => {
    expect(localToUtc('2026-10-31', '09:00', 'America/New_York')).toBe('2026-10-31T13:00:00Z'); // EDT
    expect(localToUtc('2026-11-02', '09:00', 'America/New_York')).toBe('2026-11-02T14:00:00Z'); // EST
  });

  it('a 25-hour local day is handled by dayBounds', () => {
    const b = dayBounds('2026-11-01T12:00:00Z', 'America/New_York');
    expect(DateTime.fromISO(b.end).diff(DateTime.fromISO(b.start), 'hours').hours).toBe(25);
  });

  it('non-existent spring-forward time is shifted forward, not dropped', () => {
    expect(localToUtc('2027-03-14', '02:30', 'America/New_York')).toBe('2027-03-14T07:30:00Z'); // 3:30 EDT
  });

  it('clips events that cross midnight to each day', () => {
    const day1 = dayBounds('2026-10-26T12:00:00Z', 'UTC').start;
    const clip = clipToDay({ start: '2026-10-26T23:00:00Z', end: '2026-10-27T01:00:00Z' }, day1, 'UTC');
    expect(clip).toEqual({ startMin: 1380, endMin: 1440 });
  });
});

describe('recurrence', () => {
  const zone = 'America/New_York';

  it('keeps the local time-of-day across DST', () => {
    const occ = expandRecurrence({ start: '2026-10-30T11:00:00Z', durationMinutes: 60, zone, rule: { freq: 'daily', interval: 1, count: 4 } });
    const localHours = occ.map((o) => DateTime.fromISO(o.start).setZone(zone).hour);
    expect(localHours).toEqual([7, 7, 7, 7]);
    expect(occ[3].start).toBe('2026-11-02T12:00:00Z');
  });

  it('expands Mon/Wed/Fri weekly rules', () => {
    // 2026-10-26 is a Monday.
    const occ = expandRecurrence({ start: '2026-10-26T11:00:00Z', durationMinutes: 60, zone, rule: { freq: 'weekly', interval: 1, byWeekday: ['MO', 'WE', 'FR'], count: 6 } });
    expect(occ.map((o) => DateTime.fromISO(o.start).setZone(zone).toFormat('ccc d'))).toEqual(['Mon 26', 'Wed 28', 'Fri 30', 'Mon 2', 'Wed 4', 'Fri 6']);
  });

  it('honours interval, until and skips short months for monthly rules', () => {
    const biweekly = expandRecurrence({ start: '2026-10-26T15:00:00Z', durationMinutes: 30, zone: 'UTC', rule: { freq: 'weekly', interval: 2, until: '2026-11-30' } });
    expect(biweekly.map((o) => o.start.slice(0, 10))).toEqual(['2026-10-26', '2026-11-09', '2026-11-23']);
    const monthly = expandRecurrence({ start: '2027-01-31T10:00:00Z', durationMinutes: 30, zone: 'UTC', rule: { freq: 'monthly', interval: 1, count: 3 } });
    expect(monthly.map((o) => o.start.slice(0, 10))).toEqual(['2027-01-31', '2027-03-31', '2027-05-31']);
  });

  it('bounds unbounded series by the horizon', () => {
    const occ = expandRecurrence({ start: '2026-10-26T15:00:00Z', durationMinutes: 30, zone: 'UTC', rule: { freq: 'daily', interval: 1 }, horizonEnd: '2026-11-04T00:00:00Z' });
    expect(occ).toHaveLength(9);
  });
});

describe('status transitions', () => {
  it('allows the documented lifecycle and blocks invalid moves', () => {
    expect(canTransition('planned', 'completed')).toBe(true);
    expect(canTransition('missed', 'completed')).toBe(true);
    expect(canTransition('completed', 'planned')).toBe(true);
    expect(canTransition('completed', 'cancelled')).toBe(false);
    expect(canTransition('cancelled', 'completed')).toBe(false);
  });

  it('marks planned events past their end as overdue', () => {
    expect(isOverdue({ status: 'planned', endAt: '2026-10-24T10:00:00Z' }, new Date('2026-10-24T11:00:00Z'))).toBe(true);
    expect(isOverdue({ status: 'completed', endAt: '2026-10-24T10:00:00Z' }, new Date('2026-10-24T11:00:00Z'))).toBe(false);
  });
});

const ev = (p: Partial<CalendarEvent>): CalendarEvent => ({
  id: Math.random().toString(36), userId: 'u', title: 't', startAt: '2026-10-24T10:00:00Z', endAt: '2026-10-24T11:00:00Z',
  timeZone: 'UTC', priority: 'medium', status: 'planned', source: 'manual', reminders: [], rescheduleCount: 0, version: 1,
  createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z', ...p,
});

describe('completion calculations', () => {
  it('computes durations, delay and rates without counting cancelled events', () => {
    const done = ev({ status: 'completed', completedAt: '2026-10-24T11:20:00Z', actualDurationMinutes: 80, categoryId: 'cat-work' });
    expect(plannedMinutes(done)).toBe(60);
    expect(completionDelayMinutes(done)).toBe(20);
    const stats = completionStats([done, ev({}), ev({ status: 'cancelled' })]);
    expect(stats).toEqual({ scheduled: 2, completed: 1, rate: 0.5 });
    const shares = timeByCategory([done, ev({ categoryId: null })], DEFAULT_CATEGORIES);
    expect(shares[0]).toMatchObject({ name: 'Work', minutes: 80 });
    expect(dailySeries([done], 'UTC', '2026-10-24', 2)).toEqual([
      { date: '2026-10-23', planned: 0, completed: 0 },
      { date: '2026-10-24', planned: 1, completed: 1 },
    ]);
  });
});

describe('validation', () => {
  const base = { title: 'Review', startAt: '2026-10-26T14:00:00Z', endAt: '2026-10-26T15:00:00Z', timeZone: 'UTC', priority: 'medium' as const, reminders: [10], source: 'manual' as const };
  it('accepts a valid draft and rejects bad ones', () => {
    expect(validateDraft(base)).toEqual({});
    expect(validateDraft({ ...base, title: '  ' }).title).toBeDefined();
    expect(validateDraft({ ...base, endAt: base.startAt }).endAt).toBeDefined();
    expect(validateDraft({ ...base, timeZone: 'Mars/Base' }).timeZone).toBeDefined();
    expect(validateDraft({ ...base, reminders: [-5] }).reminders).toBeDefined();
  });
  it('strips control characters', () => {
    expect(sanitizeText('  hi\u0000 there\u0007 ')).toBe('hi there');
  });
});
