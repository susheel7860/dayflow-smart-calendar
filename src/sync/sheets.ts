/**
 * Google Sheets client used on the device (the user's own Google account; no server).
 * A copy of this logic also lives in server/cloud-sync/functions/_shared/sheets-sync.ts
 * for the optional cloud backend — keep them in step.
 *
 * Idempotency: each row is keyed by the DayFlow event (occurrence) id in column A.
 * An upsert first checks the remembered row, then searches column A, and only
 * appends when the key is absent, so a retry after a crash (append succeeded but
 * the job was not marked synced) updates the existing row instead of duplicating it.
 */

export const SHEET_COLUMNS = [
  'Event ID', 'Title', 'Category', 'Scheduled start', 'Scheduled end', 'Actual completion',
  'Planned duration (min)', 'Actual duration (min)', 'Status', 'Priority', 'Completion notes',
  'Source', 'Last updated', 'Sync status', 'Time zone',
] as const;

export interface SyncPayload {
  eventId: string;
  title: string;
  category: string | null;
  scheduledStart: string;
  scheduledEnd: string;
  completedAt: string | null;
  plannedMinutes: number;
  actualMinutes: number | null;
  status: string;
  priority: string;
  notes: string | null;
  source: string;
  timeZone: string;
  updatedAt: string;
}

export type SyncErrorCode = 'auth' | 'transient' | 'destination' | 'invalid';

export class SyncError extends Error {
  constructor(message: string, public code: SyncErrorCode, public retryable: boolean) {
    super(message);
  }
}

/** Format an instant in the event's zone as "yyyy-MM-dd HH:mm" (sheet friendly, unambiguous with the zone column). */
export function formatLocal(iso: string | null, zone: string): string {
  if (!iso) return '';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(iso));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}`;
}

export function rowFor(p: SyncPayload, op: 'upsert' | 'mark_deleted'): string[] {
  return [
    p.eventId, p.title, p.category ?? '', formatLocal(p.scheduledStart, p.timeZone), formatLocal(p.scheduledEnd, p.timeZone),
    formatLocal(p.completedAt, p.timeZone), String(p.plannedMinutes), p.actualMinutes == null ? '' : String(p.actualMinutes),
    op === 'mark_deleted' ? 'deleted' : p.status, p.priority, p.notes ?? '', p.source, formatLocal(p.updatedAt, p.timeZone),
    op === 'mark_deleted' ? 'removed in DayFlow' : p.status === 'completed' ? 'synced' : 'reopened in DayFlow', p.timeZone,
  ];
}

export type FetchLike = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{
  ok: boolean;
  status: number;
  json(): Promise<any>;
  text(): Promise<string>;
}>;

const SHEETS = 'https://sheets.googleapis.com/v4/spreadsheets';

function a1(sheet: string, range: string) {
  return `'${sheet.replace(/'/g, "''")}'!${range}`;
}

export class SheetsClient {
  constructor(private fetchFn: FetchLike, private accessToken: string) {}

  private async call(url: string, init: { method?: string; body?: unknown } = {}) {
    let res;
    try {
      res = await this.fetchFn(url, {
        method: init.method ?? 'GET',
        headers: { Authorization: `Bearer ${this.accessToken}`, 'Content-Type': 'application/json' },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
      });
    } catch (e) {
      throw new SyncError(`Network error: ${(e as Error).message}`, 'transient', true);
    }
    if (res.ok) return res.json();
    const text = await res.text().catch(() => '');
    if (res.status === 401) throw new SyncError('Google rejected the access token', 'auth', true);
    if (res.status === 403 && /insufficient|PERMISSION_DENIED/i.test(text)) throw new SyncError('No permission for the destination spreadsheet', 'destination', false);
    if (res.status === 404) throw new SyncError('Destination spreadsheet or sheet not found', 'destination', false);
    if (res.status === 429 || res.status >= 500) throw new SyncError(`Google Sheets temporarily unavailable (${res.status})`, 'transient', true);
    throw new SyncError(`Google Sheets error ${res.status}: ${text.slice(0, 200)}`, 'invalid', false);
  }

  async createSpreadsheet(title: string, sheet: string): Promise<{ id: string; url: string }> {
    const r = await this.call(SHEETS, { method: 'POST', body: { properties: { title }, sheets: [{ properties: { title: sheet } }] } });
    return { id: r.spreadsheetId, url: r.spreadsheetUrl };
  }

  async getSpreadsheet(id: string): Promise<{ title: string; url: string; sheets: string[] }> {
    const r = await this.call(`${SHEETS}/${encodeURIComponent(id)}?fields=properties.title,spreadsheetUrl,sheets.properties.title`);
    return { title: r.properties.title, url: r.spreadsheetUrl, sheets: (r.sheets ?? []).map((s: any) => s.properties.title) };
  }

  async addSheet(id: string, sheet: string): Promise<void> {
    await this.call(`${SHEETS}/${encodeURIComponent(id)}:batchUpdate`, { method: 'POST', body: { requests: [{ addSheet: { properties: { title: sheet } } }] } });
  }

  async getValues(id: string, range: string): Promise<string[][]> {
    const r = await this.call(`${SHEETS}/${encodeURIComponent(id)}/values/${encodeURIComponent(range)}?majorDimension=ROWS`);
    return r.values ?? [];
  }

  /** RAW input: user text such as "=HYPERLINK(...)" is stored as text, never evaluated as a formula. */
  async updateRow(id: string, sheet: string, row: number, values: string[]): Promise<void> {
    const range = a1(sheet, `A${row}`);
    await this.call(`${SHEETS}/${encodeURIComponent(id)}/values/${encodeURIComponent(range)}?valueInputOption=RAW`, {
      method: 'PUT', body: { range, majorDimension: 'ROWS', values: [values] },
    });
  }

  async appendRow(id: string, sheet: string, values: string[]): Promise<number> {
    const range = a1(sheet, 'A1');
    const r = await this.call(`${SHEETS}/${encodeURIComponent(id)}/values/${encodeURIComponent(range)}:append?valueInputOption=RAW&insertDataOption=INSERT_ROWS`, {
      method: 'POST', body: { majorDimension: 'ROWS', values: [values] },
    });
    const m = /![A-Z]+(\d+)/.exec(r.updates?.updatedRange ?? '');
    return m ? Number(m[1]) : -1;
  }

  async ensureHeader(id: string, sheet: string): Promise<void> {
    const first = await this.getValues(id, a1(sheet, 'A1:O1'));
    if (!first.length || first[0][0] !== SHEET_COLUMNS[0]) await this.updateRow(id, sheet, 1, [...SHEET_COLUMNS]);
  }

  /** Idempotent upsert keyed by column A. Returns the row number written. */
  async upsertByKey(id: string, sheet: string, key: string, values: string[], hintRow: number | null): Promise<number> {
    if (hintRow && hintRow > 1) {
      const cell = await this.getValues(id, a1(sheet, `A${hintRow}`));
      if (cell[0]?.[0] === key) {
        await this.updateRow(id, sheet, hintRow, values);
        return hintRow;
      }
    }
    const col = await this.getValues(id, a1(sheet, 'A:A'));
    const idx = col.findIndex((r) => r[0] === key);
    if (idx >= 0) {
      await this.updateRow(id, sheet, idx + 1, values);
      return idx + 1;
    }
    return this.appendRow(id, sheet, values);
  }
}
