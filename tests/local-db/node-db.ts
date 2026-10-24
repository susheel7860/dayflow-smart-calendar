import Database from 'better-sqlite3';

import { migrate, type SqlDb } from '@/data/sql';

/**
 * Jest loads native addons once per worker, so SqliteError can come from another test
 * file's realm and fail `instanceof Error` here. Rethrow as an Error from this realm.
 */
function local<T>(f: () => T): T {
  try {
    return f();
  } catch (e) {
    const err = new Error((e as Error).message);
    (err as Error & { code?: string }).code = (e as { code?: string }).code;
    throw err;
  }
}

/** better-sqlite3 adapter with the same semantics as the expo-sqlite adapter. */
export async function memoryDb(): Promise<SqlDb> {
  const d = new Database(':memory:');
  const db: SqlDb = {
    exec: async (sql) => local(() => void d.exec(sql)),
    run: async (sql, params = []) => local(() => ({ changes: d.prepare(sql).run(...params).changes })),
    all: async (sql, params = []) => local(() => d.prepare(sql).all(...params) as any[]),
    first: async (sql, params = []) => local(() => (d.prepare(sql).get(...params) as any) ?? null),
    transaction: async (fn) => {
      d.exec('BEGIN IMMEDIATE');
      try {
        const out = await fn();
        d.exec('COMMIT');
        return out;
      } catch (e) {
        d.exec('ROLLBACK');
        throw e;
      }
    },
  };
  await migrate(db);
  return db;
}
