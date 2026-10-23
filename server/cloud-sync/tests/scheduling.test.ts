/**
 * Integration tests against real PostgreSQL with the actual migrations.
 * Requires `npm run db:up` (Docker). 2030-01-07 is a Monday; New York is UTC-5 in January.
 */
import { randomUUID } from 'node:crypto';

import { expandRecurrence } from '@/domain/recurrence';
import { asService, asUser, createUser, draft, pool, rpc } from './helpers';

afterAll(() => pool.end());

describe('authorization & RLS', () => {
  it('isolates users and blocks direct writes', async () => {
    const a = await createUser();
    const b = await createUser();
    const res = await rpc(a, 'create_event', { p_event: draft({ title: 'Private A' }) });
    expect(res.ok).toBe(true);

    const seenByB = await asUser(b, async (c) => (await c.query('select * from public.events')).rows);
    expect(seenByB).toHaveLength(0);
    const seenByA = await asUser(a, async (c) => (await c.query('select title from public.events')).rows);
    expect(seenByA.map((r) => r.title)).toEqual(['Private A']);

    // Clients cannot bypass the trusted functions.
    await expect(asUser(a, (c) => c.query(`insert into public.events (user_id, title, start_at, end_at, time_zone) values ($1, 'x', now(), now() + interval '1h', 'UTC')`, [a])))
      .rejects.toThrow(/permission denied/);
    await expect(asUser(a, (c) => c.query(`update public.events set title = 'hacked'`))).rejects.toThrow(/permission denied/);
    await expect(asUser(a, (c) => c.query('select * from private.integration_secrets'))).rejects.toThrow(/permission denied/);
    await expect(asUser(a, (c) => c.query('select * from public.client_mutations'))).rejects.toThrow(/permission denied/);
    await expect(asUser(a, (c) => c.query(`select public.worker_claim_sync_jobs('x')`))).rejects.toThrow(/permission denied/);

    // B cannot modify A's event through the API either.
    const id = res.event.id;
    expect((await rpc(b, 'update_event', { p_event_id: id, p_patch: { title: 'mine now' } })).code).toBe('NOT_FOUND');
    expect((await rpc(b, 'complete_event', { p_event_id: id })).code).toBe('NOT_FOUND');
    expect((await rpc(b, 'delete_event', { p_event_id: id })).deleted).toBe(0);
    expect((await asUser(a, async (c) => (await c.query('select count(*)::int n from public.events')).rows[0].n))).toBe(1);
  });

  it('rejects anonymous calls', async () => {
    await expect(asUser(null, (c) => c.query(`select public.create_event('{}'::jsonb)`), 'anon')).rejects.toThrow(/permission denied/);
    await expect(asUser(null, (c) => c.query(`select public.create_event('{}'::jsonb)`))).rejects.toThrow(/UNAUTHORIZED/);
  });

  it('bootstraps profile, default calendar and categories on sign-up', async () => {
    const u = await createUser('Asia/Kolkata');
    const prof = await asUser(u, async (c) => (await c.query('select time_zone from public.profiles')).rows[0]);
    expect(prof.time_zone).toBe('Asia/Kolkata');
    const cats = await asUser(u, async (c) => (await c.query('select key from public.categories order by key')).rows.map((r) => r.key));
    expect(cats).toEqual(['errands', 'health', 'personal', 'study', 'work']);
  });
});

describe('conflict prevention', () => {
  it('rejects 2:30–3:30 against 2:00–3:00, shows the conflict and suggests free slots', async () => {
    const u = await createUser();
    expect((await rpc(u, 'create_event', { p_event: draft({ title: 'Event A' }) })).ok).toBe(true); // 2–3 PM EST
    const res = await rpc(u, 'create_event', { p_event: draft({ title: 'Event B', startAt: '2030-01-07T19:30:00Z', endAt: '2030-01-07T20:30:00Z' }) });
    expect(res.ok).toBe(false);
    expect(res.code).toBe('EVENT_CONFLICT');
    expect(res.conflicts).toEqual([expect.objectContaining({ title: 'Event A', start: '2030-01-07T19:00:00Z', end: '2030-01-07T20:00:00Z' })]);
    expect(res.suggestions.length).toBeGreaterThan(0);
    expect(res.suggestions).toContainEqual({ start: '2030-01-07T20:00:00Z', end: '2030-01-07T21:00:00Z' });
    // A suggested slot is actually accepted.
    const accepted = await rpc(u, 'create_event', { p_event: draft({ title: 'Event B', startAt: res.suggestions[0].start, endAt: res.suggestions[0].end }) });
    expect(accepted.ok).toBe(true);
  });

  it('allows back-to-back events, but not when a buffer is configured', async () => {
    const u = await createUser();
    await rpc(u, 'create_event', { p_event: draft() });
    expect((await rpc(u, 'create_event', { p_event: draft({ startAt: '2030-01-07T20:00:00Z', endAt: '2030-01-07T21:00:00Z' }) })).ok).toBe(true);
    await asUser(u, (c) => c.query('update public.profiles set buffer_minutes = 15 where id = $1', [u]));
    const r = await rpc(u, 'create_event', { p_event: draft({ startAt: '2030-01-07T21:00:00Z', endAt: '2030-01-07T22:00:00Z' }) });
    expect(r.code).toBe('EVENT_CONFLICT');
    expect((await rpc(u, 'create_event', { p_event: draft({ startAt: '2030-01-07T21:15:00Z', endAt: '2030-01-07T22:00:00Z' }) })).ok).toBe(true);
  });

  it('reports multiple overlapping events and events crossing midnight', async () => {
    const u = await createUser('UTC');
    await rpc(u, 'create_event', { p_event: draft({ title: 'Late', timeZone: 'UTC', startAt: '2030-01-07T23:00:00Z', endAt: '2030-01-08T01:00:00Z' }) });
    await rpc(u, 'create_event', { p_event: draft({ title: 'Early', timeZone: 'UTC', startAt: '2030-01-08T01:00:00Z', endAt: '2030-01-08T02:00:00Z' }) });
    const r = await rpc(u, 'create_event', { p_event: draft({ timeZone: 'UTC', startAt: '2030-01-08T00:30:00Z', endAt: '2030-01-08T01:30:00Z' }) });
    expect(r.conflicts.map((c: any) => c.title)).toEqual(['Late', 'Early']);
  });

  it('includes external (device calendar) busy blocks supplied by the client', async () => {
    const u = await createUser();
    const r = await rpc(u, 'create_event', {
      p_event: draft(),
      p_external_busy: [{ id: 'ext-1', title: 'Work calendar meeting', start: '2030-01-07T19:30:00Z', end: '2030-01-07T19:45:00Z' }],
    });
    expect(r.code).toBe('EVENT_CONFLICT');
    expect(r.conflicts[0]).toMatchObject({ origin: 'external', title: 'Work calendar meeting' });
  });

  it('serializes concurrent conflicting requests: exactly one wins', async () => {
    const u = await createUser();
    const attempts = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        rpc(u, 'create_event', { p_event: draft({ title: `Race ${i}`, startAt: `2030-01-07T19:${String(i * 3).padStart(2, '0')}:00Z`, endAt: '2030-01-07T20:30:00Z' }) }),
      ),
    );
    expect(attempts.filter((a) => a.ok)).toHaveLength(1);
    expect(attempts.filter((a) => a.code === 'EVENT_CONFLICT')).toHaveLength(9);
    const count = await asUser(u, async (c) => (await c.query('select count(*)::int n from public.events')).rows[0].n);
    expect(count).toBe(1);
  });

  it('the exclusion constraint is a hard backstop even for privileged writes', async () => {
    const u = await createUser();
    await rpc(u, 'create_event', { p_event: draft() });
    await expect(pool.query(`insert into public.events (user_id, title, start_at, end_at, time_zone) values ($1, 'raw', '2030-01-07T19:30:00Z', '2030-01-07T19:45:00Z', 'UTC')`, [u]))
      .rejects.toThrow(/events_no_overlap/);
  });

  it('checks conflicts on reschedule, frees cancelled slots, and re-checks on restore', async () => {
    const u = await createUser();
    const a = (await rpc(u, 'create_event', { p_event: draft({ title: 'A' }) })).event;
    const b = (await rpc(u, 'create_event', { p_event: draft({ title: 'B', startAt: '2030-01-07T21:00:00Z', endAt: '2030-01-07T22:00:00Z' }) })).event;
    const bad = await rpc(u, 'update_event', { p_event_id: b.id, p_patch: { startAt: '2030-01-07T19:30:00Z', endAt: '2030-01-07T20:30:00Z' } });
    expect(bad.code).toBe('EVENT_CONFLICT');
    const good = await rpc(u, 'update_event', { p_event_id: b.id, p_patch: { startAt: '2030-01-07T20:00:00Z', endAt: '2030-01-07T21:00:00Z' }, p_expected_version: b.version });
    expect(good.ok).toBe(true);
    expect(good.event.rescheduleCount).toBe(1);
    // Original event untouched.
    const aNow = await asUser(u, async (c) => (await c.query('select start_at from public.events where id = $1', [a.id])).rows[0]);
    expect(aNow.start_at.toISOString()).toBe('2030-01-07T19:00:00.000Z');

    expect((await rpc(u, 'set_event_status', { p_event_id: a.id, p_status: 'cancelled' })).ok).toBe(true);
    const c = await rpc(u, 'create_event', { p_event: draft({ title: 'C' }) });
    expect(c.ok).toBe(true);
    const restore = await rpc(u, 'set_event_status', { p_event_id: a.id, p_status: 'planned' });
    expect(restore.code).toBe('EVENT_CONFLICT');
  });

  it('validates input and returns field errors', async () => {
    const u = await createUser();
    const r = await rpc(u, 'create_event', { p_event: draft({ title: ' ', endAt: '2030-01-07T18:00:00Z', timeZone: 'Nope/Zone' }) });
    expect(r.code).toBe('VALIDATION');
    expect(Object.keys(r.fieldErrors).sort()).toEqual(['endAt', 'timeZone', 'title']);
  });
});

describe('versioning & idempotency', () => {
  it('detects stale writes from another device', async () => {
    const u = await createUser();
    const e = (await rpc(u, 'create_event', { p_event: draft() })).event;
    expect((await rpc(u, 'update_event', { p_event_id: e.id, p_patch: { title: 'Phone edit' }, p_expected_version: e.version })).ok).toBe(true);
    const stale = await rpc(u, 'update_event', { p_event_id: e.id, p_patch: { title: 'Tablet edit' }, p_expected_version: e.version });
    expect(stale.code).toBe('VERSION_CONFLICT');
    expect(stale.current.title).toBe('Phone edit');
  });

  it('replays a retried client mutation instead of applying it twice', async () => {
    const u = await createUser();
    const mid = randomUUID();
    const first = await rpc(u, 'create_event', { p_event: draft(), p_client_mutation_id: mid });
    const again = await rpc(u, 'create_event', { p_event: draft(), p_client_mutation_id: mid });
    expect(again.replayed).toBe(true);
    expect(again.event.id).toBe(first.event.id);
    expect(await asUser(u, async (c) => (await c.query('select count(*)::int n from public.events')).rows[0].n)).toBe(1);
  });
});

describe('recurrence', () => {
  it('materializes occurrences identical to the TypeScript expansion (across DST)', async () => {
    const u = await createUser();
    // Mon/Wed/Fri 7 AM New York, 10 times, spanning the March 2030 DST change.
    const start = '2030-03-04T12:00:00Z';
    const rule = { freq: 'weekly', interval: 1, byWeekday: ['MO', 'WE', 'FR'], count: 10 } as const;
    const r = await rpc(u, 'create_event', { p_event: draft({ title: 'Gym', startAt: start, endAt: '2030-03-04T13:00:00Z', recurrence: rule }) });
    expect(r.ok).toBe(true);
    expect(r.occurrences).toBe(10);
    const rows = await asUser(u, async (c) => (await c.query(`select private.iso(start_at) s from public.events order by start_at`)).rows.map((x) => x.s));
    const ts = expandRecurrence({ start, durationMinutes: 60, zone: 'America/New_York', rule: { ...rule, byWeekday: [...rule.byWeekday] } }).map((o) => o.start);
    expect(rows).toEqual(ts);
    expect(rows).toContain('2030-03-11T11:00:00Z'); // 7 AM EDT after DST
  });

  it('rejects a series when any occurrence conflicts and suggests another time of day', async () => {
    const u = await createUser();
    await rpc(u, 'create_event', { p_event: draft({ title: 'Wednesday review', startAt: '2030-01-16T12:00:00Z', endAt: '2030-01-16T12:30:00Z' }) });
    const r = await rpc(u, 'create_event', {
      p_event: draft({ title: 'Gym', startAt: '2030-01-07T12:00:00Z', endAt: '2030-01-07T13:00:00Z', recurrence: { freq: 'weekly', interval: 1, byWeekday: ['MO', 'WE', 'FR'], count: 6 } }),
    });
    expect(r.code).toBe('EVENT_CONFLICT');
    expect(r.conflicts[0]).toMatchObject({ title: 'Wednesday review', occurrenceStart: '2030-01-16T12:00:00Z' });
    expect(r.suggestions.length).toBeGreaterThan(0);
    expect(await asUser(u, async (c) => (await c.query('select count(*)::int n from public.event_series')).rows[0].n)).toBe(0);
  });

  it('edits a single occurrence as an exception and the series without touching exceptions or history', async () => {
    const u = await createUser();
    const r = await rpc(u, 'create_event', {
      p_event: draft({ title: 'Standup', startAt: '2030-01-07T14:00:00Z', endAt: '2030-01-07T14:15:00Z', recurrence: { freq: 'daily', interval: 1, count: 5 } }),
    });
    const occ = await asUser(u, async (c) => (await c.query('select id, version from public.events order by start_at')).rows);
    // Move Wednesday's occurrence only.
    const moved = await rpc(u, 'update_event', { p_event_id: occ[2].id, p_patch: { startAt: '2030-01-09T16:00:00Z', endAt: '2030-01-09T16:15:00Z' }, p_scope: 'occurrence' });
    expect(moved.event.isException).toBe(true);
    // Delete Thursday's occurrence only.
    expect((await rpc(u, 'delete_event', { p_event_id: occ[3].id, p_scope: 'occurrence' })).ok).toBe(true);
    // Rename + move the whole series to 10 AM.
    const s = await rpc(u, 'update_event', { p_event_id: occ[0].id, p_patch: { title: 'Daily sync', startAt: '2030-01-07T15:00:00Z', endAt: '2030-01-07T15:15:00Z' }, p_scope: 'series' });
    expect(s.ok).toBe(true);
    const rows = await asUser(u, async (c) => (await c.query(`select title, private.iso(start_at) s, status, is_exception from public.events where series_id = $1 order by original_start`, [r.seriesId])).rows);
    expect(rows).toEqual([
      { title: 'Daily sync', s: '2030-01-07T15:00:00Z', status: 'planned', is_exception: false },
      { title: 'Daily sync', s: '2030-01-08T15:00:00Z', status: 'planned', is_exception: false },
      { title: 'Standup', s: '2030-01-09T16:00:00Z', status: 'planned', is_exception: true },
      { title: 'Standup', s: '2030-01-10T14:00:00Z', status: 'cancelled', is_exception: true },
      { title: 'Daily sync', s: '2030-01-11T15:00:00Z', status: 'planned', is_exception: false },
    ]);
  });

  it('deleting a series keeps completed occurrences as history', async () => {
    const u = await createUser();
    const now = new Date();
    const past = new Date(now.getTime() - 3 * 86400000);
    past.setUTCHours(10, 0, 0, 0);
    const r = await rpc(u, 'create_event', {
      p_event: draft({ title: 'Walk', timeZone: 'UTC', startAt: past.toISOString(), endAt: new Date(past.getTime() + 1800000).toISOString(), recurrence: { freq: 'daily', interval: 1, count: 6 } }),
    });
    const first = await asUser(u, async (c) => (await c.query('select id from public.events order by start_at limit 1')).rows[0].id);
    expect((await rpc(u, 'complete_event', { p_event_id: first })).ok).toBe(true);
    await rpc(u, 'delete_event', { p_event_id: first, p_scope: 'series' });
    const left = await asUser(u, async (c) => (await c.query('select id, series_id, status from public.events')).rows);
    expect(left).toEqual([{ id: first, series_id: null, status: 'completed' }]);
    expect(r.ok).toBe(true);
  });
});

describe('status lifecycle', () => {
  it('enforces transitions in the database', async () => {
    const u = await createUser();
    const e = (await rpc(u, 'create_event', { p_event: draft() })).event;
    expect((await rpc(u, 'set_event_status', { p_event_id: e.id, p_status: 'cancelled' })).ok).toBe(true);
    const r = await rpc(u, 'complete_event', { p_event_id: e.id });
    expect(r.code).toBe('INVALID_TRANSITION');
    await expect(pool.query(`update public.events set status = 'missed' where id = $1`, [e.id])).rejects.toThrow(/INVALID_TRANSITION/);
  });

  it('marks overdue planned events as missed', async () => {
    const u = await createUser('UTC');
    const start = new Date(Date.now() - 2 * 86400000);
    await rpc(u, 'create_event', { p_event: draft({ timeZone: 'UTC', startAt: start.toISOString(), endAt: new Date(start.getTime() + 3600000).toISOString() }) });
    await pool.query('select private.mark_missed_events()');
    const st = await asUser(u, async (c) => (await c.query('select status from public.events')).rows[0].status);
    expect(st).toBe('missed');
  });
});

describe('insights', () => {
  it('summarizes planned vs completed', async () => {
    const u = await createUser('UTC');
    const s = new Date(Date.now() - 86400000);
    s.setUTCMinutes(0, 0, 0);
    const e1 = (await rpc(u, 'create_event', { p_event: draft({ timeZone: 'UTC', startAt: s.toISOString(), endAt: new Date(s.getTime() + 3600000).toISOString() }) })).event;
    await rpc(u, 'create_event', { p_event: draft({ timeZone: 'UTC', startAt: new Date(s.getTime() + 7200000).toISOString(), endAt: new Date(s.getTime() + 10800000).toISOString() }) });
    await rpc(u, 'complete_event', { p_event_id: e1.id, p_actual_duration_minutes: 45 });
    const r = await rpc(u, 'get_insights', { p_from: new Date(s.getTime() - 86400000).toISOString(), p_to: new Date(Date.now() + 86400000).toISOString() });
    expect(r).toMatchObject({ ok: true, scheduled: 2, completed: 1 });
    await asService(async (c) => c.query('select 1'));
  });
});
