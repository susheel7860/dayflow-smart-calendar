import { DateTime } from 'luxon';

import type { CalendarEvent } from '@/domain/types';
import { applyPatch, parseCommand } from '@/domain/voice/parser';
import { buildDraft, matchTargets, rescheduleTimes } from '@/domain/voice/resolver';

// Saturday 24 Oct 2026, 09:00 in New York.
const zone = 'America/New_York';
const now = '2026-10-24T13:00:00Z';
const ctx = { now, zone };
const defaults = { zone, now, defaultDurationMinutes: 60, defaultReminders: [10] };
const local = (iso: string) => DateTime.fromISO(iso).setZone(zone).toFormat('yyyy-MM-dd HH:mm');

describe('voice parser – repeating events never start in the past', () => {
  const first = (text: string) => {
    const cmd = parseCommand(text, ctx);
    if (cmd.intent !== 'create') throw new Error('expected create');
    return cmd.fields.date;
  };
  it('starts next week when today’s time has passed (Saturday 9 AM now)', () => {
    expect(first('Schedule yoga every Saturday at 7 AM')).toBe('2026-10-31');
  });
  it('starts today when the time is still ahead', () => {
    expect(first('Schedule yoga every Saturday at 6 PM')).toBe('2026-10-24');
  });
  it('daily: tomorrow if passed, today if ahead', () => {
    expect(first('Schedule standup every day at 8 AM')).toBe('2026-10-25');
    expect(first('Schedule standup every day at 10 AM')).toBe('2026-10-24');
  });
});

describe('voice parser – create', () => {
  it('Schedule a project review tomorrow from 3 to 4 PM', () => {
    const cmd = parseCommand('Schedule a project review tomorrow from 3 to 4 PM.', ctx);
    expect(cmd.intent).toBe('create');
    if (cmd.intent !== 'create') return;
    expect(cmd.issues).toEqual([]);
    expect(cmd.fields.title).toBe('Project review');
    const d = buildDraft(cmd.fields, defaults)!;
    expect(local(d.startAt)).toBe('2026-10-25 15:00');
    expect(local(d.endAt)).toBe('2026-10-25 16:00');
    expect(d.source).toBe('voice');
  });

  it('Add a dentist appointment next Tuesday at 11 AM (unambiguous from Saturday)', () => {
    const cmd = parseCommand('Add a dentist appointment next Tuesday at 11 AM', ctx);
    if (cmd.intent !== 'create') throw new Error(cmd.intent);
    expect(cmd.fields.title).toBe('Dentist appointment');
    expect(cmd.issues).toEqual([]);
    const d = buildDraft(cmd.fields, defaults)!;
    expect(local(d.startAt)).toBe('2026-10-27 11:00');
    expect(local(d.endAt)).toBe('2026-10-27 12:00');
  });

  it('asks which week when "next Tuesday" is said on a Monday', () => {
    const cmd = parseCommand('Add a dentist appointment next Tuesday at 11 AM', { now: '2026-10-26T13:00:00Z', zone });
    expect(cmd.issues[0].kind).toBe('date');
    expect(cmd.issues[0].options).toHaveLength(2);
  });

  it('Schedule gym every Monday, Wednesday, and Friday at 7 AM', () => {
    const cmd = parseCommand('Schedule gym every Monday, Wednesday, and Friday at 7 AM', ctx);
    if (cmd.intent !== 'create') throw new Error(cmd.intent);
    expect(cmd.fields.title).toBe('Gym');
    expect(cmd.fields.recurrence).toEqual({ freq: 'weekly', interval: 1, byWeekday: ['MO', 'WE', 'FR'] });
    expect(cmd.issues).toEqual([]);
    const d = buildDraft(cmd.fields, defaults)!;
    expect(local(d.startAt)).toBe('2026-10-26 07:00'); // first Monday
  });

  it('never invents a meridiem: "at 3" asks AM or PM', () => {
    const cmd = parseCommand('Schedule a call with Sam tomorrow at 3', ctx);
    if (cmd.intent !== 'create') throw new Error(cmd.intent);
    expect(buildDraft(cmd.fields, defaults)).toBeNull();
    const issue = cmd.issues.find((i) => i.kind === 'meridiem')!;
    const fixed = applyPatch(cmd, issue.options![1].patch);
    expect(local(buildDraft(fixed.fields, defaults)!.startAt)).toBe('2026-10-25 15:00');
  });

  it('never invents a date: missing day produces a question', () => {
    const cmd = parseCommand('Add standup at 9:30 am', ctx);
    if (cmd.intent !== 'create') throw new Error(cmd.intent);
    expect(cmd.issues.map((i) => i.kind)).toEqual(['date']);
    expect(buildDraft(cmd.fields, defaults)).toBeNull();
  });

  it('handles durations and ranges that cross midnight', () => {
    const a = parseCommand('Book deep work on november 3 at 2 pm for 90 minutes', ctx);
    if (a.intent !== 'create') throw new Error();
    const da = buildDraft(a.fields, defaults)!;
    expect(local(da.startAt)).toBe('2026-11-03 14:00');
    expect(local(da.endAt)).toBe('2026-11-03 15:30');
    const b = parseCommand('Schedule night shift tomorrow from 11 pm to 1 am', ctx);
    if (b.intent !== 'create') throw new Error();
    const db = buildDraft(b.fields, defaults)!;
    expect(local(db.endAt)).toBe('2026-10-26 01:00');
  });

  it('supports basic Hinglish', () => {
    const cmd = parseCommand('kal shaam 6 baje yoga schedule karo', ctx);
    if (cmd.intent !== 'create') throw new Error(cmd.intent);
    expect(cmd.fields.title?.toLowerCase()).toContain('yoga');
    expect(local(buildDraft(cmd.fields, defaults)!.startAt)).toBe('2026-10-25 18:00');
  });
});

describe('voice parser – other intents', () => {
  it('Move my project meeting to 4 PM', () => {
    const cmd = parseCommand('Move my project meeting to 4 PM', ctx);
    if (cmd.intent !== 'reschedule') throw new Error(cmd.intent);
    expect(cmd.target.words).toEqual(['project', 'meeting']);
    expect(cmd.fields.start).toEqual({ hour: 16, minute: 0, meridiemKnown: true });
  });

  it('Mark my workout as completed / I finished the database migration', () => {
    const a = parseCommand('Mark my workout as completed', ctx);
    if (a.intent !== 'complete') throw new Error(a.intent);
    expect(a.target.words).toEqual(['workout']);
    const b = parseCommand('I finished the database migration', ctx);
    if (b.intent !== 'complete') throw new Error(b.intent);
    expect(b.target.words).toEqual(['database', 'migration']);
  });

  it('What events do I have tomorrow?', () => {
    const cmd = parseCommand('What events do I have tomorrow?', ctx);
    if (cmd.intent !== 'query') throw new Error(cmd.intent);
    expect(cmd.range.label).toBe('tomorrow');
    expect(cmd.range.from).toBe('2026-10-25T04:00:00.000Z');
  });

  it('Cancel my 2 PM appointment', () => {
    const cmd = parseCommand('Cancel my 2 PM appointment', ctx);
    if (cmd.intent !== 'cancel') throw new Error(cmd.intent);
    expect(cmd.target.time).toEqual({ hour: 14, minute: 0, meridiemKnown: true });
    expect(cmd.target.words).toEqual(['appointment']);
  });

  it('returns unknown for unrelated text', () => {
    expect(parseCommand('hello there', ctx).intent).toBe('unknown');
  });
});

const ev = (id: string, title: string, startAt: string, status: CalendarEvent['status'] = 'planned'): CalendarEvent => ({
  id, userId: 'u', title, startAt, endAt: DateTime.fromISO(startAt).plus({ hours: 1 }).toUTC().toISO()!, timeZone: zone,
  priority: 'medium', status, source: 'manual', reminders: [], rescheduleCount: 0, version: 1, createdAt: now, updatedAt: now,
});

describe('target matching', () => {
  const events = [
    ev('1', 'Project meeting', '2026-10-24T14:00:00Z'),
    ev('2', 'Workout', '2026-10-24T11:00:00Z'),
    ev('3', 'Workout', '2026-10-25T11:00:00Z'),
    ev('4', 'Dentist', '2026-10-24T18:00:00Z'),
  ];
  const opts = { zone, now, statuses: ['planned', 'in_progress', 'missed'] as CalendarEvent['status'][] };

  it('finds a unique match', () => {
    expect(matchTargets({ words: ['project', 'meeting'] }, events, opts).map((m) => m.event.id)).toEqual(['1']);
  });

  it('returns several candidates when ambiguous so the user must choose', () => {
    expect(matchTargets({ words: ['workout'] }, events, opts)).toHaveLength(2);
  });

  it('matches by time with a generic noun ("my 2 PM appointment")', () => {
    expect(matchTargets({ words: ['appointment'], time: { hour: 14, minute: 0, meridiemKnown: true } }, events, opts).map((m) => m.event.id)).toEqual(['4']);
  });

  it('keeps duration and day when rescheduling to a new time', () => {
    const r = rescheduleTimes(events[0], { start: { hour: 16, minute: 0, meridiemKnown: true } }, zone)!;
    expect(local(r.startAt)).toBe('2026-10-24 16:00');
    expect(local(r.endAt)).toBe('2026-10-24 17:00');
  });

  it('ignores completed events for completion commands', () => {
    expect(matchTargets({ words: ['dentist'] }, [ev('x', 'Dentist', '2026-10-24T18:00:00Z', 'completed')], opts)).toHaveLength(0);
  });
});
