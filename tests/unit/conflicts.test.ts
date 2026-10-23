import { findConflicts, findSeriesConflicts, overlaps, suggestSeriesTimes, suggestSlots } from '@/domain/conflicts';
import { expandRecurrence } from '@/domain/recurrence';
import type { BusyBlock } from '@/domain/types';

const busy = (id: string, start: string, end: string): BusyBlock => ({ id, title: id, start, end, origin: 'dayflow' });

describe('overlap rule', () => {
  const a = { start: '2026-10-26T14:00:00Z', end: '2026-10-26T15:00:00Z' };

  it('rejects a partial overlap (2:00–3:00 vs 2:30–3:30)', () => {
    expect(overlaps({ start: '2026-10-26T14:30:00Z', end: '2026-10-26T15:30:00Z' }, a)).toBe(true);
  });

  it('allows back-to-back events with no buffer', () => {
    expect(overlaps({ start: '2026-10-26T15:00:00Z', end: '2026-10-26T16:00:00Z' }, a)).toBe(false);
    expect(overlaps({ start: '2026-10-26T13:00:00Z', end: '2026-10-26T14:00:00Z' }, a)).toBe(false);
  });

  it('rejects back-to-back events when a buffer is configured', () => {
    expect(overlaps({ start: '2026-10-26T15:00:00Z', end: '2026-10-26T16:00:00Z' }, a, 10)).toBe(true);
    expect(overlaps({ start: '2026-10-26T15:10:00Z', end: '2026-10-26T16:00:00Z' }, a, 10)).toBe(false);
  });

  it('detects containment in both directions', () => {
    expect(overlaps({ start: '2026-10-26T14:15:00Z', end: '2026-10-26T14:45:00Z' }, a)).toBe(true);
    expect(overlaps({ start: '2026-10-26T13:00:00Z', end: '2026-10-26T16:00:00Z' }, a)).toBe(true);
  });

  it('handles events crossing midnight', () => {
    const late = busy('late', '2026-10-26T23:00:00Z', '2026-10-27T01:00:00Z');
    expect(findConflicts({ start: '2026-10-27T00:30:00Z', end: '2026-10-27T01:30:00Z' }, [late])).toHaveLength(1);
    expect(findConflicts({ start: '2026-10-27T01:00:00Z', end: '2026-10-27T02:00:00Z' }, [late])).toHaveLength(0);
  });

  it('reports multiple overlapping events sorted by start and ignores the edited event', () => {
    const blocks = [busy('b', '2026-10-26T15:00:00Z', '2026-10-26T16:00:00Z'), busy('a', '2026-10-26T14:00:00Z', '2026-10-26T15:00:00Z')];
    const cand = { start: '2026-10-26T14:30:00Z', end: '2026-10-26T15:30:00Z' };
    expect(findConflicts(cand, blocks).map((c) => c.id)).toEqual(['a', 'b']);
    expect(findConflicts(cand, blocks, { ignoreIds: ['a'] }).map((c) => c.id)).toEqual(['b']);
  });
});

describe('slot suggestions', () => {
  const zone = 'America/New_York';
  const blocks = [busy('a', '2026-10-26T18:00:00Z', '2026-10-26T19:00:00Z')]; // 2–3 PM EDT

  it('suggests free same-day slots nearest the requested time', () => {
    const slots = suggestSlots(blocks, {
      durationMinutes: 60, around: '2026-10-26T18:30:00Z', zone, bufferMinutes: 0,
      dayStart: '08:00', dayEnd: '21:00', notBefore: '2026-10-26T12:00:00Z',
    });
    expect(slots).toHaveLength(3);
    for (const s of slots) expect(findConflicts(s, blocks)).toHaveLength(0);
    expect(slots.map((s) => s.start)).toContain('2026-10-26T19:00:00Z'); // 3 PM, right after
  });

  it('respects the buffer and never suggests the past', () => {
    const slots = suggestSlots(blocks, {
      durationMinutes: 60, around: '2026-10-26T18:30:00Z', zone, bufferMinutes: 15,
      dayStart: '08:00', dayEnd: '21:00', notBefore: '2026-10-26T17:00:00Z',
    });
    for (const s of slots) {
      expect(findConflicts(s, blocks, { bufferMinutes: 15 })).toHaveLength(0);
      expect(Date.parse(s.start)).toBeGreaterThanOrEqual(Date.parse('2026-10-26T17:00:00Z'));
    }
  });

  it('suggests a series time that is free for every occurrence', () => {
    const occ = expandRecurrence({ start: '2026-10-26T11:00:00Z', durationMinutes: 60, zone, rule: { freq: 'weekly', interval: 1, byWeekday: ['MO', 'WE'], count: 4 } });
    const clash = busy('standup', '2026-10-28T11:00:00Z', '2026-10-28T11:30:00Z');
    expect(findSeriesConflicts(occ, [clash])).toHaveLength(1);
    const alt = suggestSeriesTimes(occ, [clash], { zone, bufferMinutes: 0, dayStart: '06:00', dayEnd: '21:00' });
    expect(alt.length).toBeGreaterThan(0);
    expect(alt[0].start).not.toBe(occ[0].start);
  });
});
