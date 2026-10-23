/**
 * The on-device trusted layer: real SQLite schema (better-sqlite3), real repository.
 * 2030-01-07 is a Monday; New York is UTC-5 in January.
 */
import { randomUUID } from 'node:crypto';
import { DateTime } from 'luxon';

import { EventRepository } from '@/data/event-repository';
import { SettingsRepository } from '@/data/settings-repository';
import type { SqlDb } from '@/data/sql';
import { expandRecurrence } from '@/domain/recurrence';
import type { EventDraft } from '@/domain/types';
import { memoryDb } from './node-db';

const NOW = new Date('2029-12-20T12:00:00Z');

async function setup(now = NOW) {
  const db = await memoryDb();
  const settings = new SettingsRepository(db, randomUUID);
  await settings.updatePrefs({ timeZone: 'America/New_York' });
  const repo = new EventRepository(db, { newId: randomUUID, now: () => now, prefs: () => settings.prefs(), categories: () => settings.categories() });
  return { db, repo, settings };
}

const draft = (o: Partial<EventDraft> = {}): EventDraft => ({
  title: 'Event', startAt: '2030-01-07T19:00:00Z', endAt: '2030-01-07T20:00:00Z', timeZone: 'America/New_York',
  priority: 'medium', reminders: [10], source: 'manual', ...o,
});

async function count(db: SqlDb, table: string, where = '1=1') {
  return (await db.first<{ n: number }>(`SELECT COUNT(*) n FROM ${table} WHERE ${where}`))!.n;
}

describe('conflict prevention (local trusted layer)', () => {
  it('rejects 2:30–3:30 against 2:00–3:00, names the conflict and suggests valid slots', async () => {
    const { repo } = await setup();
    expect((await repo.create(draft({ title: 'Event A' }))).ok).toBe(true);
    const r = await repo.create(draft({ title: 'Event B', startAt: '2030-01-07T19:30:00Z', endAt: '2030-01-07T20:30:00Z' }));
    if (r.ok) throw new Error('expected conflict');
    expect(r.code).toBe('EVENT_CONFLICT');
    expect(r.message).toContain('Event A');
    expect(r.conflicts![0]).toMatchObject({ title: 'Event A', start: '2030-01-07T19:00:00Z' });
    expect(r.suggestions).toContainEqual({ start: '2030-01-07T20:00:00Z', end: '2030-01-07T21:00:00Z' });
    const pick = await repo.create(draft({ title: 'Event B', startAt: r.suggestions![0].start, endAt: r.suggestions![0].end }));
    expect(pick.ok).toBe(true);
  });

  it('allows back-to-back by default and enforces a configured buffer', async () => {
    const { repo, settings } = await setup();
    await repo.create(draft());
    expect((await repo.create(draft({ startAt: '2030-01-07T20:00:00Z', endAt: '2030-01-07T21:00:00Z' }))).ok).toBe(true);
    await settings.updatePrefs({ bufferMinutes: 10 });
    const r = await repo.create(draft({ startAt: '2030-01-07T21:00:00Z', endAt: '2030-01-07T22:00:00Z' }));
    expect(!r.ok && r.code).toBe('EVENT_CONFLICT');
  });

  it('serializes simultaneous requests: exactly one of ten overlapping creates wins', async () => {
    const { repo, db } = await setup();
    const results = await Promise.all(Array.from({ length: 10 }, (_, i) =>
      repo.create(draft({ title: `Race ${i}`, startAt: `2030-01-07T19:${String(i * 3).padStart(2, '0')}:00Z`, endAt: '2030-01-07T20:30:00Z' }))));
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(await count(db, 'events')).toBe(1);
  });

  it('SQLite triggers backstop overlaps and invalid transitions even for raw writes', async () => {
    const { repo, db } = await setup();
    const a = await repo.create(draft());
    await expect(db.run(`INSERT INTO events (id, title, start_at, end_at, time_zone, priority, status, source, created_at, updated_at)
      VALUES ('x', 'raw', '2030-01-07T19:30:00Z', '2030-01-07T19:45:00Z', 'UTC', 'low', 'planned', 'manual', 'n', 'n')`)).rejects.toThrow(/EVENT_CONFLICT/);
    if (!a.ok) throw new Error();
    await repo.setStatus(a.value.id, 'cancelled');
    await expect(db.run(`UPDATE events SET status = 'missed' WHERE id = ?`, [a.value.id])).rejects.toThrow(/INVALID_TRANSITION/);
  });

  it('checks device-calendar busy blocks, crossing midnight and multiple conflicts', async () => {
    const { repo } = await setup();
    await repo.create(draft({ title: 'Late', startAt: '2030-01-08T04:00:00Z', endAt: '2030-01-08T06:00:00Z' })); // 11 PM – 1 AM local
    const r = await repo.create(draft({ startAt: '2030-01-08T05:30:00Z', endAt: '2030-01-08T06:30:00Z' }), {
      externalBusy: [{ id: 'ext', title: 'Work calendar', start: '2030-01-08T06:00:00Z', end: '2030-01-08T06:15:00Z', origin: 'external' }],
    });
    if (r.ok) throw new Error();
    expect(r.conflicts!.map((c) => c.title)).toEqual(['Late', 'Work calendar']);
    expect(r.message).toContain('2 events');
  });

  it('checks conflicts when rescheduling, with optimistic versions', async () => {
    const { repo } = await setup();
    const a = await repo.create(draft({ title: 'A' }));
    const b = await repo.create(draft({ title: 'B', startAt: '2030-01-07T21:00:00Z', endAt: '2030-01-07T22:00:00Z' }));
    if (!a.ok || !b.ok) throw new Error();
    const bad = await repo.update(b.value.id, { startAt: '2030-01-07T19:30:00Z', endAt: '2030-01-07T20:30:00Z' });
    expect(!bad.ok && bad.code).toBe('EVENT_CONFLICT');
    const good = await repo.update(b.value.id, { startAt: '2030-01-07T20:00:00Z', endAt: '2030-01-07T21:00:00Z' }, { expectedVersion: b.value.version });
    if (!good.ok) throw new Error(good.message);
    expect(good.value.rescheduleCount).toBe(1);
    const stale = await repo.update(b.value.id, { title: 'stale' }, { expectedVersion: b.value.version });
    expect(!stale.ok && stale.code).toBe('VERSION_CONFLICT');
    expect((await repo.get(a.value.id))!.startAt).toBe('2030-01-07T19:00:00Z'); // never silently moved
  });

  it('re-checks availability when restoring a cancelled event', async () => {
    const { repo } = await setup();
    const a = await repo.create(draft({ title: 'A' }));
    if (!a.ok) throw new Error();
    await repo.setStatus(a.value.id, 'cancelled');
    expect((await repo.create(draft({ title: 'C' }))).ok).toBe(true);
    const r = await repo.setStatus(a.value.id, 'planned');
    expect(!r.ok && r.code).toBe('EVENT_CONFLICT');
  });
});

describe('recurrence', () => {
  it('materializes series across DST and rejects a series with any conflicting occurrence', async () => {
    const { repo, db } = await setup();
    const rule = { freq: 'weekly' as const, interval: 1, byWeekday: ['MO' as const, 'WE' as const, 'FR' as const], count: 10 };
    const r = await repo.create(draft({ title: 'Gym', startAt: '2030-03-04T12:00:00Z', endAt: '2030-03-04T13:00:00Z', recurrence: rule }));
    expect(r.ok).toBe(true);
    const starts = (await db.all<{ start_at: string }>(`SELECT start_at FROM events ORDER BY start_at`)).map((x) => x.start_at);
    expect(starts).toEqual(expandRecurrence({ start: '2030-03-04T12:00:00Z', durationMinutes: 60, zone: 'America/New_York', rule }).map((o) => o.start));
    expect(starts).toContain('2030-03-11T11:00:00Z');

    const clash = await repo.create(draft({ title: 'Swim', startAt: '2030-03-06T12:30:00Z', endAt: '2030-03-06T13:30:00Z', recurrence: { freq: 'daily', interval: 1, count: 3 } }));
    if (clash.ok) throw new Error();
    expect(clash.conflicts![0]).toMatchObject({ title: 'Gym', occurrenceStart: '2030-03-06T12:30:00Z' });
    expect(clash.suggestions!.length).toBeGreaterThan(0);
    expect(await count(db, 'series')).toBe(1);
  });

  it('edits one occurrence vs the whole series and keeps exceptions', async () => {
    const { repo, db } = await setup();
    const r = await repo.create(draft({ title: 'Standup', startAt: '2030-01-07T14:00:00Z', endAt: '2030-01-07T14:15:00Z', recurrence: { freq: 'daily', interval: 1, count: 5 } }));
    if (!r.ok) throw new Error(r.message);
    const occ = await db.all<{ id: string }>(`SELECT id FROM events ORDER BY start_at`);
    const moved = await repo.update(occ[2].id, { startAt: '2030-01-09T16:00:00Z', endAt: '2030-01-09T16:15:00Z' });
    expect(moved.ok && moved.value.isException).toBe(true);
    await repo.remove(occ[3].id, 'occurrence');
    const s = await repo.update(occ[0].id, { title: 'Daily sync', startAt: '2030-01-07T15:00:00Z', endAt: '2030-01-07T15:15:00Z' }, { scope: 'series' });
    if (!s.ok) throw new Error(s.message);
    const rows = await db.all(`SELECT title, start_at, status, is_exception FROM events ORDER BY start_at`);
    expect(rows).toEqual([
      { title: 'Daily sync', start_at: '2030-01-07T15:00:00Z', status: 'planned', is_exception: 0 },
      { title: 'Daily sync', start_at: '2030-01-08T15:00:00Z', status: 'planned', is_exception: 0 },
      { title: 'Standup', start_at: '2030-01-09T16:00:00Z', status: 'planned', is_exception: 1 },
      { title: 'Standup', start_at: '2030-01-10T14:00:00Z', status: 'cancelled', is_exception: 1 },
      { title: 'Daily sync', start_at: '2030-01-11T15:00:00Z', status: 'planned', is_exception: 0 },
    ]);
  });

  it('a series edit that would conflict is rolled back entirely', async () => {
    const { repo, db } = await setup();
    const r = await repo.create(draft({ title: 'Standup', startAt: '2030-01-07T14:00:00Z', endAt: '2030-01-07T14:15:00Z', recurrence: { freq: 'daily', interval: 1, count: 3 } }));
    await repo.create(draft({ title: 'Blocker', startAt: '2030-01-08T15:00:00Z', endAt: '2030-01-08T16:00:00Z' }));
    if (!r.ok) throw new Error();
    const before = await db.all(`SELECT id, start_at FROM events ORDER BY start_at`);
    const s = await repo.update(r.value.id, { startAt: '2030-01-07T15:00:00Z', endAt: '2030-01-07T15:15:00Z' }, { scope: 'series' });
    expect(!s.ok && s.code).toBe('EVENT_CONFLICT');
    expect(await db.all(`SELECT id, start_at FROM events ORDER BY start_at`)).toEqual(before);
  });
});

describe('completion & outbox', () => {
  it('stores actual completion separately, is idempotent, and writes the sync job atomically', async () => {
    const { repo, db } = await setup(new Date('2030-01-07T21:00:00Z'));
    const e = await repo.create(draft({ title: 'Database migration' }));
    if (!e.ok) throw new Error();
    expect(await count(db, 'sync_jobs')).toBe(0);
    const c1 = await repo.complete(e.value.id, { actualDurationMinutes: 75, notes: 'went fine' });
    const c2 = await repo.complete(e.value.id); // repeated
    if (!c1.ok || !c2.ok) throw new Error();
    expect(c1.value.startAt).toBe('2030-01-07T19:00:00Z');
    expect(c1.value.completedAt).toBe('2030-01-07T21:00:00Z');
    expect(await count(db, 'completion_records')).toBe(1);
    expect(await db.first(`SELECT revision, status, op FROM sync_jobs`)).toEqual({ revision: 1, status: 'pending', op: 'upsert' });
    await repo.complete(e.value.id, { notes: 'edited later' });
    expect((await db.first<{ revision: number }>(`SELECT revision FROM sync_jobs`))!.revision).toBe(2);
    // Undo, then delete → job keeps reconciling the sheet row.
    await repo.setStatus(e.value.id, 'planned');
    await repo.remove(e.value.id);
    expect(await db.first(`SELECT op, revision FROM sync_jobs`)).toEqual({ op: 'mark_deleted', revision: 4 });
    expect(await count(db, 'completion_records')).toBe(0); // cascaded with the deleted event
  });

  it('refuses to complete a cancelled event and to complete in the future', async () => {
    const { repo } = await setup();
    const e = await repo.create(draft());
    if (!e.ok) throw new Error();
    expect(await repo.complete(e.value.id, { completedAt: '2031-01-01T00:00:00Z' })).toMatchObject({ code: 'VALIDATION' });
    await repo.setStatus(e.value.id, 'cancelled');
    expect(await repo.complete(e.value.id)).toMatchObject({ code: 'INVALID_TRANSITION' });
  });

  it('marks long-overdue planned events missed and lets them be rescheduled', async () => {
    const { repo } = await setup(new Date('2030-01-09T12:00:00Z'));
    const e = await repo.create(draft());
    if (!e.ok) throw new Error();
    expect(await repo.markMissed()).toBe(1);
    const moved = await repo.update(e.value.id, { startAt: '2030-01-10T19:00:00Z', endAt: '2030-01-10T20:00:00Z' });
    expect(moved.ok && moved.value.status).toBe('planned');
  });

  it('searches and filters completed history', async () => {
    const { repo } = await setup(new Date('2030-01-08T12:00:00Z'));
    const a = await repo.create(draft({ title: 'Write report', categoryId: 'cat-work' }));
    const b = await repo.create(draft({ title: 'Run', categoryId: 'cat-health', startAt: '2030-01-07T21:00:00Z', endAt: '2030-01-07T21:30:00Z' }));
    if (!a.ok || !b.ok) throw new Error();
    await repo.complete(a.value.id);
    await repo.complete(b.value.id);
    expect((await repo.listCompleted({ categoryId: 'cat-health' })).map((x) => x.title)).toEqual(['Run']);
    expect((await repo.listCompleted({ minMinutes: 45 })).map((x) => x.title)).toEqual(['Write report']);
    expect((await repo.search('repo')).map((x) => x.title)).toEqual(['Write report']);
    expect(await repo.search('100%_')).toEqual([]);
  });
});

describe('local time handling', () => {
  it('keeps occurrences at the same local hour across the US fall-back DST change', async () => {
    const { repo, db } = await setup(new Date('2030-10-25T00:00:00Z'));
    await repo.create(draft({ title: 'Walk', startAt: '2030-11-01T11:00:00Z', endAt: '2030-11-01T11:30:00Z', recurrence: { freq: 'daily', interval: 1, count: 4 } }));
    const hours = (await db.all<{ start_at: string }>(`SELECT start_at FROM events ORDER BY start_at`)).map((r) => DateTime.fromISO(r.start_at).setZone('America/New_York').hour);
    expect(hours).toEqual([7, 7, 7, 7]);
  });
});
