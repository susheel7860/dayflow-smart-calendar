import { randomUUID } from 'node:crypto';
import { Pool, type PoolClient } from 'pg';

export const pool = new Pool({
  connectionString: process.env.TEST_DATABASE_URL ?? 'postgres://postgres:postgres@127.0.0.1:54329/dayflow_test',
  max: 20,
});

export async function createUser(timeZone = 'America/New_York'): Promise<string> {
  const id = randomUUID();
  await pool.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, $3)`, [
    id, `${id}@test.local`, { time_zone: timeZone },
  ]);
  return id;
}

/** Run statements exactly like PostgREST would for a signed-in user. */
export async function asUser<T>(uid: string | null, fn: (c: PoolClient) => Promise<T>, role = 'authenticated'): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query(`set local role ${role}`);
    if (uid) await c.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify({ sub: uid, role })]);
    const out = await fn(c);
    await c.query('commit');
    return out;
  } catch (e) {
    await c.query('rollback');
    throw e;
  } finally {
    c.release();
  }
}

export async function rpc<T = any>(uid: string, fn: string, args: Record<string, unknown>): Promise<T> {
  const names = Object.keys(args);
  const sql = `select public.${fn}(${names.map((n, i) => `${n} => $${i + 1}`).join(', ')}) as r`;
  return asUser(uid, async (c) => (await c.query(sql, names.map((n) => toParam(args[n])))).rows[0].r);
}

export async function asService<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  return asUser(null, fn, 'service_role');
}

function toParam(v: unknown) {
  return v !== null && typeof v === 'object' && !(v instanceof Date) && !Array.isArray(v) ? JSON.stringify(v) : Array.isArray(v) && v.some((x) => typeof x === 'object') ? JSON.stringify(v) : v;
}

export function draft(over: Record<string, unknown> = {}) {
  return {
    title: 'Event', startAt: '2030-01-07T19:00:00Z', endAt: '2030-01-07T20:00:00Z', timeZone: 'America/New_York',
    priority: 'medium', reminders: [10], source: 'manual', ...over,
  };
}
