import { File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';

import type { SqlDb } from '../data/sql';

const TABLES = ['categories', 'series', 'events', 'completion_records', 'recurrence_exceptions', 'sync_jobs', 'kv'];

/** Export every DayFlow table on this device as JSON (data portability). */
export async function buildExport(db: SqlDb): Promise<Record<string, unknown>> {
  const out: Record<string, unknown> = { app: 'DayFlow', exportedAt: new Date().toISOString(), schema: 1 };
  for (const t of TABLES) out[t] = await db.all(`SELECT * FROM ${t}`);
  return out;
}

export async function shareExport(db: SqlDb): Promise<void> {
  const file = new File(Paths.cache, `dayflow-export-${new Date().toISOString().slice(0, 10)}.json`);
  file.create({ overwrite: true });
  file.write(JSON.stringify(await buildExport(db), null, 2));
  if (await Sharing.isAvailableAsync()) {
    await Sharing.shareAsync(file.uri, { mimeType: 'application/json', UTI: 'public.json', dialogTitle: 'Export DayFlow data' });
  }
}
