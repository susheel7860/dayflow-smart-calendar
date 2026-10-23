import Database from 'better-sqlite3';

import { migrate, type SqlDb } from '@/data/sql';

/** better-sqlite3 adapter with the same semantics as the expo-sqlite adapter. */
export async function memoryDb(): Promise<SqlDb> {
  const d = new Database(':memory:');
  const db: SqlDb = {
    exec: async (sql) => void d.exec(sql),
    run: async (sql, params = []) => ({ changes: d.prepare(sql).run(...params).changes }),
    all: async (sql, params = []) => d.prepare(sql).all(...params) as any[],
    first: async (sql, params = []) => (d.prepare(sql).get(...params) as any) ?? null,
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
