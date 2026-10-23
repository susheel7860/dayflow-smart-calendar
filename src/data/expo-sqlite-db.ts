import * as SQLite from 'expo-sqlite';
import { Platform } from 'react-native';

import type { SqlDb, SqlParam } from './sql';

/**
 * The browser build is a UI preview only. It uses an in-memory database because
 * expo-sqlite's persistent web storage (OPFS) cannot be reopened reliably after a
 * page reload. Preview data therefore resets on reload; phones persist normally.
 */
export const IS_WEB_PREVIEW = Platform.OS === 'web';

/** expo-sqlite adapter. One database file per signed-in account keeps users separated on shared devices. */
export async function openExpoDb(name: string): Promise<SqlDb & { close(): Promise<void>; deleteFile(): Promise<void> }> {
  const db = await SQLite.openDatabaseAsync(IS_WEB_PREVIEW ? ':memory:' : name);
  if (!IS_WEB_PREVIEW) await db.execAsync('PRAGMA journal_mode = WAL;');
  return {
    exec: (sql) => db.execAsync(sql),
    run: async (sql, params: SqlParam[] = []) => {
      const r = await db.runAsync(sql, params);
      return { changes: r.changes };
    },
    all: (sql, params: SqlParam[] = []) => db.getAllAsync(sql, params),
    first: (sql, params: SqlParam[] = []) => db.getFirstAsync(sql, params),
    transaction: async (fn) => {
      let out!: Awaited<ReturnType<typeof fn>>;
      await db.withTransactionAsync(async () => {
        out = await fn();
      });
      return out;
    },
    close: () => db.closeAsync(),
    deleteFile: async () => {
      await db.closeAsync();
      if (!IS_WEB_PREVIEW) await SQLite.deleteDatabaseAsync(name);
    },
  };
}
