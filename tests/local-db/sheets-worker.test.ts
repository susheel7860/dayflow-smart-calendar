import { randomUUID } from 'node:crypto';

import { EventRepository } from '@/data/event-repository';
import { SettingsRepository } from '@/data/settings-repository';
import { SHEET_COLUMNS, SyncError } from '@/sync/sheets';
import { backoffSeconds, SheetsSyncWorker } from '@/sync/sheets-worker';
import { FakeGoogle } from '../helpers/fake-google';
import { memoryDb } from './node-db';

let clock = new Date('2030-01-08T12:00:00Z');

async function setup() {
  clock = new Date('2030-01-08T12:00:00Z');
  const db = await memoryDb();
  const settings = new SettingsRepository(db, randomUUID);
  const repo = new EventRepository(db, { newId: randomUUID, now: () => clock, prefs: () => settings.prefs(), categories: () => settings.categories() });
  const g = new FakeGoogle();
  let tokenError: SyncError | null = null;
  await settings.updateSheetsDestination({ spreadsheetId: 'S1', spreadsheetUrl: 'https://x', sheetName: 'Completed', accountEmail: 'me@x', status: 'connected' });
  const worker = new SheetsSyncWorker({
    db, fetchFn: g.fetch, now: () => clock, random: () => 0.5,
    accessToken: async () => { if (tokenError) throw tokenError; return 'token'; },
    destination: () => settings.sheetsDestination(),
    onDestinationChange: (p) => settings.updateSheetsDestination(p),
  });
  const completed = async (title: string, startAt = '2030-01-07T15:00:00Z', endAt = '2030-01-07T16:00:00Z') => {
    const e = await repo.create({ title, startAt, endAt, timeZone: 'UTC', priority: 'high', reminders: [], source: 'voice', categoryId: 'cat-work' });
    if (!e.ok) throw new Error(e.message);
    await repo.complete(e.value.id, { actualDurationMinutes: 55 });
    return e.value.id;
  };
  return { db, repo, settings, g, worker, completed, setTokenError: (e: SyncError | null) => (tokenError = e) };
}

const later = (minutes: number) => (clock = new Date(clock.getTime() + minutes * 60000));

describe('on-device Sheets worker', () => {
  it('writes a header and one RAW row per completion, then updates it in place', async () => {
    const { g, worker, completed, repo } = await setup();
    const id = await completed('=cmd|calc');
    expect(await worker.runOnce()).toMatchObject({ claimed: 1, synced: 1 });
    const rows = g.rows('S1');
    expect(rows[0]).toEqual([...SHEET_COLUMNS]);
    expect(rows[1].slice(0, 3)).toEqual([id, '=cmd|calc', 'Work']);
    expect(rows[1][3]).toBe('2030-01-07 15:00');
    expect(rows[1][7]).toBe('55');
    expect(g.calls.filter((c) => c.startsWith('PUT') || c.startsWith('POST')).every((c) => c.includes('valueInputOption=RAW'))).toBe(true);

    await repo.complete(id, { notes: 'later note' });
    await worker.runOnce();
    expect(g.rows('S1')).toHaveLength(2);
    expect(g.rows('S1')[1][10]).toBe('later note');
  });

  it('separate rows for recurring occurrences', async () => {
    const { g, worker, repo, db } = await setup();
    await repo.create({ title: 'Workout', startAt: '2030-01-05T07:00:00Z', endAt: '2030-01-05T08:00:00Z', timeZone: 'UTC', priority: 'low', reminders: [], source: 'manual', recurrence: { freq: 'daily', interval: 1, count: 3 } });
    const occ = await db.all<{ id: string }>('SELECT id FROM events ORDER BY start_at');
    await repo.complete(occ[0].id);
    await repo.complete(occ[1].id);
    await worker.runOnce();
    expect(g.rows('S1').slice(1).map((r) => r[0]).sort()).toEqual([occ[0].id, occ[1].id].sort());
  });

  it('survives an app kill mid-sync without duplicating rows', async () => {
    const { g, worker, completed, db } = await setup();
    await completed('Report');
    // Simulate: row appended, then the app was killed before the job was marked synced.
    await worker.runOnce();
    await db.run(`UPDATE sync_jobs SET status = 'syncing', locked_at = ?, sheet_row = NULL`, ['2030-01-08T12:00:00Z']);
    expect((await worker.runOnce()).claimed).toBe(0); // lease still valid
    later(6);
    expect((await worker.runOnce()).synced).toBe(1);
    expect(g.rows('S1')).toHaveLength(2);
  });

  it('backs off on outages, fails after max attempts, and recovers with manual retry', async () => {
    const { g, worker, completed, db } = await setup();
    await completed('Report');
    g.failNext = { status: 503, times: 100 };
    expect((await worker.runOnce()).retried).toBe(1);
    expect((await worker.runOnce()).claimed).toBe(0); // backoff
    await db.run(`UPDATE sync_jobs SET max_attempts = 2`);
    later(2);
    await worker.runOnce();
    expect((await worker.counts()).failed).toBe(1);
    g.failNext = null;
    expect(await worker.retry()).toBe(1);
    expect((await worker.runOnce()).synced).toBe(1);
    expect(backoffSeconds(1, () => 0.5)).toBe(30);
    expect(backoffSeconds(20, () => 0.5)).toBe(3600);
  });

  it('pauses on revoked Google access and resumes after reconnecting', async () => {
    const { worker, completed, settings, setTokenError, db, g } = await setup();
    await completed('Report');
    setTokenError(new SyncError('revoked', 'auth', true));
    expect((await worker.runOnce()).paused).toBe(true);
    expect((await settings.sheetsDestination())!.status).toBe('needs_reauth');
    expect(await db.first(`SELECT status, attempts FROM sync_jobs`)).toEqual({ status: 'pending', attempts: 0 });
    expect((await worker.runOnce()).claimed).toBe(0);
    setTokenError(null);
    await settings.updateSheetsDestination({ status: 'connected' });
    expect((await worker.runOnce()).synced).toBe(1);
    expect(g.rows('S1')).toHaveLength(2);
  });

  it('fails fast on a deleted spreadsheet (permanent error) and requeues after choosing a new one', async () => {
    const { worker, completed, g, settings } = await setup();
    await completed('Report');
    g.failNext = { status: 404, times: 1 };
    expect((await worker.runOnce()).failed).toBe(1);
    await settings.updateSheetsDestination({ spreadsheetId: 'S2' });
    expect(await worker.requeueAll()).toBe(1);
    await worker.runOnce();
    expect(g.rows('S2')).toHaveLength(2);
  });
});
