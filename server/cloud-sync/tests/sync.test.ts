/**
 * Durable spreadsheet sync: real Postgres outbox + worker functions, with an
 * in-memory fake of the Google Sheets REST API (no network, no credentials).
 */
import { randomBytes, randomUUID } from 'node:crypto';

import { EncryptedTokenProvider, type SecretStore } from '../functions/_shared/google';
import {
  type ClaimedJob, decryptSecret, encryptSecret, runSyncPass, SHEET_COLUMNS, type WorkerDb,
} from '../functions/_shared/sheets-sync';
import { FakeGoogle } from '../../../tests/helpers/fake-google';
import { asService, asUser, createUser, draft, pool, rpc } from './helpers';

afterAll(() => pool.end());
// The worker legitimately claims jobs of every user; isolate tests from each other's leftovers.
beforeEach(() => pool.query(`update public.integrations set status = 'disconnected'`));

const KEY = randomBytes(32).toString('base64');

const db: WorkerDb = {
  claim: (w, limit) => asService(async (c) => (await c.query<ClaimedJob>(`select * from public.worker_claim_sync_jobs($1, $2)`, [w, limit])).rows),
  complete: (id, rev, row) => asService(async (c) => (await c.query(`select public.worker_complete_sync_job($1, $2, $3) s`, [id, rev, row])).rows[0].s),
  fail: (id, err, code, retryable) => asService(async (c) => (await c.query(`select public.worker_fail_sync_job($1, $2, $3, $4) s`, [id, err, code, retryable])).rows[0].s),
};

const secrets: SecretStore = {
  get: (iid) => asService(async (c) => (await c.query(`select * from public.worker_get_secret($1)`, [iid])).rows[0] ?? null),
  storeAccess: (iid, cipher, exp) => asService(async (c) => { await c.query(`select public.worker_store_access_token($1, $2, $3)`, [iid, cipher, exp]); }),
};

async function connect(uid: string, spreadsheet = `sheet-${randomUUID()}`) {
  await asService(async (c) => {
    await c.query(`select public.worker_save_integration($1, 'me@example.com', 'drive.file', $2, null, null)`, [uid, await encryptSecret('refresh-token', KEY)]);
    await c.query(`select public.worker_set_destination($1, $2, 'https://docs.google.com/x', 'Completed')`, [uid, spreadsheet]);
  });
  return spreadsheet;
}

async function pass(g: FakeGoogle, worker = 'w1') {
  return runSyncPass({ db, fetchFn: g.fetch, workerId: worker, tokens: new EncryptedTokenProvider(secrets, g.fetch, { clientId: 'c', clientSecret: 's' }, KEY) });
}

async function jobsOf(uid: string) {
  return asUser(uid, async (c) => (await c.query(`select * from public.sync_jobs order by created_at`)).rows);
}

/** Make pending jobs immediately due (skip backoff) for deterministic tests. */
async function due(uid: string) {
  await pool.query(`update public.sync_jobs set next_attempt_at = now() where user_id = $1`, [uid]);
}

function pastSlot(daysAgo: number, hour = 10) {
  const s = new Date(Date.now() - daysAgo * 86400000);
  s.setUTCHours(hour, 0, 0, 0);
  return { timeZone: 'UTC', startAt: s.toISOString(), endAt: new Date(s.getTime() + 3600000).toISOString() };
}

describe('transactional outbox', () => {
  it('creates exactly one job in the same transaction as the completion', async () => {
    const u = await createUser('UTC');
    const e = (await rpc(u, 'create_event', { p_event: draft({ title: 'Migration', ...pastSlot(1) }) })).event;
    expect(await jobsOf(u)).toHaveLength(0); // planned events are not synced

    // Rolled-back completion leaves no job behind.
    const c = await pool.connect();
    await c.query('begin');
    await c.query(`set local role authenticated`);
    await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: u })]);
    await c.query(`select public.complete_event($1)`, [e.id]);
    await c.query('rollback');
    c.release();
    expect(await jobsOf(u)).toHaveLength(0);

    await rpc(u, 'complete_event', { p_event_id: e.id, p_notes: 'done' });
    await rpc(u, 'complete_event', { p_event_id: e.id }); // repeated completion
    const jobs = await jobsOf(u);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ status: 'pending', revision: 1, op: 'upsert' });
    const history = await asUser(u, async (cl) => (await cl.query('select * from public.completion_records')).rows);
    expect(history).toHaveLength(1);
    // Schedule preserved, completion stored separately.
    const row = await asUser(u, async (cl) => (await cl.query('select start_at, completed_at from public.events')).rows[0]);
    expect(row.start_at.toISOString()).toBe(e.startAt.replace('Z', '.000Z'));
    expect(row.completed_at).not.toBeNull();
  });
});

describe('worker', () => {
  it('waits while not connected, then writes header + row once connected', async () => {
    const g = new FakeGoogle();
    const u = await createUser('UTC');
    const e = (await rpc(u, 'create_event', { p_event: draft({ title: '=HYPERLINK("http://x")', ...pastSlot(1) }) })).event;
    await rpc(u, 'complete_event', { p_event_id: e.id, p_actual_duration_minutes: 50 });
    expect((await pass(g)).claimed).toBe(0); // no destination yet: job stays pending, nothing lost
    expect((await jobsOf(u))[0].status).toBe('pending');

    const sheet = await connect(u);
    const r = await pass(g);
    expect(r.synced).toBe(1);
    const rows = g.rows(sheet);
    expect(rows[0]).toEqual([...SHEET_COLUMNS]);
    expect(rows).toHaveLength(2);
    expect(rows[1][0]).toBe(e.id);
    expect(rows[1][1]).toBe('=HYPERLINK("http://x")');
    expect(rows[1][7]).toBe('50');
    expect(g.calls.filter((x) => /values/.test(x) && !x.startsWith('GET')).every((x) => x.includes('valueInputOption=RAW'))).toBe(true);
    const [job] = await jobsOf(u);
    expect(job).toMatchObject({ status: 'synced', synced_revision: job.revision, sheet_row: 2 });
    const integ = await asUser(u, async (c) => (await c.query('select last_synced_at from public.integrations')).rows[0]);
    expect(integ.last_synced_at).not.toBeNull();
  });

  it('reconciles later edits into the same row (no duplicates) and marks deletions', async () => {
    const g = new FakeGoogle();
    const u = await createUser('UTC');
    const sheet = await connect(u);
    const e = (await rpc(u, 'create_event', { p_event: draft({ title: 'Report', ...pastSlot(1) }) })).event;
    await rpc(u, 'complete_event', { p_event_id: e.id });
    await pass(g);
    await rpc(u, 'complete_event', { p_event_id: e.id, p_notes: 'Shipped v2' });
    expect((await jobsOf(u))[0]).toMatchObject({ status: 'pending', revision: 2 });
    await pass(g);
    expect(g.rows(sheet)).toHaveLength(2);
    expect(g.rows(sheet)[1][10]).toBe('Shipped v2');

    // Undo completion → row shows reopened.
    await rpc(u, 'set_event_status', { p_event_id: e.id, p_status: 'planned' });
    await pass(g);
    expect(g.rows(sheet)[1][8]).toBe('planned');
    await rpc(u, 'complete_event', { p_event_id: e.id });
    await pass(g);
    await rpc(u, 'delete_event', { p_event_id: e.id });
    await pass(g);
    expect(g.rows(sheet)).toHaveLength(2);
    expect(g.rows(sheet)[1][8]).toBe('deleted');
  });

  it('recovers after a crash between the sheet write and the DB update without duplicating', async () => {
    const g = new FakeGoogle();
    const u = await createUser('UTC');
    const sheet = await connect(u);
    const e = (await rpc(u, 'create_event', { p_event: draft({ ...pastSlot(2) }) })).event;
    await rpc(u, 'complete_event', { p_event_id: e.id });

    // Worker 1 claims and writes, then "crashes" before reporting.
    const crashed = { ...db, complete: async () => { throw new Error('process killed'); }, fail: async () => 'pending' };
    await runSyncPass({ db: crashed, fetchFn: g.fetch, workerId: 'w-crash', tokens: new EncryptedTokenProvider(secrets, g.fetch, { clientId: 'c', clientSecret: 's' }, KEY) }).catch(() => undefined);
    expect(g.rows(sheet)).toHaveLength(2);
    // Simulate the crash leaving the job in `syncing` (the fail() above was a no-op).
    await pool.query(`update public.sync_jobs set status = 'syncing', locked_at = now() where user_id = $1`, [u]);
    expect((await pass(g)).claimed).toBe(0); // lease still held

    await pool.query(`update public.sync_jobs set locked_at = now() - interval '10 minutes' where user_id = $1`, [u]);
    expect((await pass(g, 'w2')).synced).toBe(1);
    expect(g.rows(sheet)).toHaveLength(2); // updated in place, not appended again
  });

  it('keeps the newer revision pending when the event changes during a sync', async () => {
    const u = await createUser('UTC');
    await connect(u);
    const e = (await rpc(u, 'create_event', { p_event: draft({ ...pastSlot(1) }) })).event;
    await rpc(u, 'complete_event', { p_event_id: e.id });
    const [claimed] = await db.claim('w', 10);
    await rpc(u, 'complete_event', { p_event_id: e.id, p_notes: 'edited mid-sync' });
    expect((await jobsOf(u))[0]).toMatchObject({ status: 'syncing', revision: 2 });
    expect(await db.complete(claimed.job_id, claimed.revision, 2)).toBe('pending');
  });

  it('retries transient failures with backoff, gives up after max attempts, and supports manual retry', async () => {
    const g = new FakeGoogle();
    const u = await createUser('UTC');
    const sheet = await connect(u);
    const e = (await rpc(u, 'create_event', { p_event: draft({ ...pastSlot(1) }) })).event;
    await rpc(u, 'complete_event', { p_event_id: e.id });

    g.failNext = { status: 503, times: 1 };
    const r1 = await pass(g);
    expect(r1.retried).toBe(1);
    let [job] = await jobsOf(u);
    expect(job.status).toBe('pending');
    expect(job.attempts).toBe(1);
    expect(new Date(job.next_attempt_at).getTime()).toBeGreaterThan(Date.now() + 15_000);
    expect((await pass(g)).claimed).toBe(0); // backoff respected

    await pool.query(`update public.sync_jobs set max_attempts = 2 where user_id = $1`, [u]);
    await due(u);
    g.failNext = { status: 500, times: 5 };
    expect((await pass(g)).failed).toBe(1);
    [job] = await jobsOf(u);
    expect(job.status).toBe('failed');
    expect(job.last_error).toMatch(/temporarily unavailable/);

    // Network outage over: the user retries manually.
    g.failNext = null;
    expect((await rpc(u, 'retry_sync_jobs', {})).retried).toBe(1);
    expect((await pass(g)).synced).toBe(1);
    expect(g.rows(sheet)).toHaveLength(2);
    const overview = await rpc(u, 'sync_overview', {});
    expect(overview.counts).toEqual({ synced: 1 });
  });

  it('pauses on expired/revoked OAuth credentials without losing records', async () => {
    const g = new FakeGoogle();
    const u = await createUser('UTC');
    const sheet = await connect(u);
    const e = (await rpc(u, 'create_event', { p_event: draft({ ...pastSlot(1) }) })).event;
    await rpc(u, 'complete_event', { p_event_id: e.id });

    g.tokenError = 'invalid_grant';
    await pass(g);
    const integ = await asUser(u, async (c) => (await c.query('select status from public.integrations')).rows[0]);
    expect(integ.status).toBe('needs_reauth');
    const [job] = await jobsOf(u);
    expect(job).toMatchObject({ status: 'pending', attempts: 0, last_error_code: 'auth' });
    expect((await pass(g)).claimed).toBe(0); // not retried until reconnected

    // User reconnects (new grant) → the backlog flushes.
    g.tokenError = null;
    await asService((c) => c.query(`select public.worker_save_integration($1, 'me@example.com', 'drive.file', 'v1.x.y', null, null)`, [u]).then(async () =>
      c.query(`update private.integration_secrets set refresh_token_cipher = $2 where integration_id = (select id from public.integrations where user_id = $1)`, [u, await encryptSecret('new-refresh', KEY)])));
    expect((await pass(g)).synced).toBe(1);
    expect(g.rows(sheet)).toHaveLength(2);
  });

  it('writes one row per recurring occurrence', async () => {
    const g = new FakeGoogle();
    const u = await createUser('UTC');
    const sheet = await connect(u);
    const r = await rpc(u, 'create_event', { p_event: draft({ title: 'Workout', ...pastSlot(3, 6), recurrence: { freq: 'daily', interval: 1, count: 3 } }) });
    expect(r.ok).toBe(true);
    const occ = await asUser(u, async (c) => (await c.query('select id from public.events order by start_at')).rows);
    for (const o of occ.slice(0, 2)) await rpc(u, 'complete_event', { p_event_id: o.id });
    await pass(g);
    expect(g.rows(sheet).slice(1).map((x) => x[0]).sort()).toEqual([occ[0].id, occ[1].id].sort());
  });

  it('disconnect keeps completions pending; parallel workers never double-claim', async () => {
    const g = new FakeGoogle();
    const u = await createUser('UTC');
    const sheet = await connect(u);
    for (let i = 1; i <= 6; i++) {
      const e = (await rpc(u, 'create_event', { p_event: draft({ ...pastSlot(i) }) })).event;
      await rpc(u, 'complete_event', { p_event_id: e.id });
    }
    const [a, b] = await Promise.all([db.claim('wa', 3), db.claim('wb', 3)]);
    expect(new Set([...a, ...b].map((j) => j.job_id)).size).toBe(a.length + b.length);
    await asService((c) => c.query(`select public.worker_disconnect($1)`, [u]));
    expect((await jobsOf(u)).every((j) => j.status === 'pending')).toBe(true);
    expect(await secrets.get((await asUser(u, async (c) => (await c.query('select id from public.integrations')).rows[0].id)))).toBeNull();
    expect((await pass(g)).claimed).toBe(0);
    expect(g.rows(sheet)).toHaveLength(0);
  });
});

describe('token encryption', () => {
  it('round-trips and rejects tampering', async () => {
    const c = await encryptSecret('ya29.secret', KEY);
    expect(c).not.toContain('ya29');
    expect(await decryptSecret(c, KEY)).toBe('ya29.secret');
    const tampered = c.slice(0, -4) + (c.endsWith('AAAA') ? 'BBBB' : 'AAAA');
    await expect(decryptSecret(tampered, KEY)).rejects.toThrow();
  });
});
