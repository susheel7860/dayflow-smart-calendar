/**
 * Google Sheets synchronization core. Runtime-agnostic (Deno Edge Functions and
 * Node tests): all I/O is injected. No third-party imports.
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

export interface ClaimedJob {
  job_id: string;
  user_id: string;
  event_id: string;
  op: 'upsert' | 'mark_deleted';
  payload: SyncPayload;
  revision: number;
  attempts: number;
  integration_id: string;
  spreadsheet_id: string;
  sheet_name: string;
  sheet_row: number | null;
}

export interface WorkerDb {
  claim(workerId: string, limit: number): Promise<ClaimedJob[]>;
  complete(jobId: string, revision: number, sheetRow: number | null): Promise<string>;
  fail(jobId: string, error: string, code: SyncErrorCode, retryable: boolean): Promise<string>;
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

export function rowFor(p: SyncPayload, op: ClaimedJob['op']): string[] {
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

export interface TokenProvider {
  /** Returns a valid access token; throws SyncError('auth') if the grant is revoked/expired. */
  accessToken(integrationId: string): Promise<string>;
}

export interface RunResult {
  claimed: number;
  synced: number;
  retried: number;
  failed: number;
}

/** One worker pass. Safe to run concurrently and to crash at any point. */
export async function runSyncPass(deps: {
  db: WorkerDb;
  tokens: TokenProvider;
  fetchFn: FetchLike;
  workerId: string;
  limit?: number;
  log?: (event: string, data: Record<string, unknown>) => void;
}): Promise<RunResult> {
  const log = deps.log ?? (() => {});
  const jobs = await deps.db.claim(deps.workerId, deps.limit ?? 25);
  const result: RunResult = { claimed: jobs.length, synced: 0, retried: 0, failed: 0 };
  const headerChecked = new Set<string>();
  const authFailed = new Set<string>();

  for (const job of jobs) {
    try {
      if (authFailed.has(job.integration_id)) throw new SyncError('Google authorization expired', 'auth', true);
      const token = await deps.tokens.accessToken(job.integration_id);
      const sheets = new SheetsClient(deps.fetchFn, token);
      const dest = `${job.spreadsheet_id}/${job.sheet_name}`;
      if (!headerChecked.has(dest)) {
        await sheets.ensureHeader(job.spreadsheet_id, job.sheet_name);
        headerChecked.add(dest);
      }
      const row = await sheets.upsertByKey(job.spreadsheet_id, job.sheet_name, job.event_id, rowFor(job.payload, job.op), job.sheet_row);
      const status = await deps.db.complete(job.job_id, job.revision, row > 0 ? row : null);
      result.synced += status === 'synced' ? 1 : 0;
      log('sync.ok', { job: job.job_id, row, status });
    } catch (e) {
      const err = e instanceof SyncError ? e : new SyncError((e as Error).message ?? 'Unknown error', 'transient', true);
      if (err.code === 'auth') authFailed.add(job.integration_id);
      const status = await deps.db.fail(job.job_id, err.message, err.code, err.retryable);
      if (status === 'failed') result.failed++;
      else result.retried++;
      // Never log payload contents (titles/notes are personal data).
      log('sync.error', { job: job.job_id, code: err.code, status });
    }
  }
  return result;
}

// ---------------------------------------------------------------------------
// Token encryption (AES-256-GCM via WebCrypto; key = 32 random bytes, base64)
// ---------------------------------------------------------------------------
const b64 = {
  enc: (u: Uint8Array) => btoa(String.fromCharCode(...u)),
  dec: (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0)),
};

async function importKey(base64Key: string) {
  const raw = b64.dec(base64Key);
  if (raw.length !== 32) throw new Error('TOKEN_ENCRYPTION_KEY must be 32 bytes (base64)');
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

export async function encryptSecret(plain: string, base64Key: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await importKey(base64Key), new TextEncoder().encode(plain)));
  return `v1.${b64.enc(iv)}.${b64.enc(ct)}`;
}

export async function decryptSecret(cipher: string, base64Key: string): Promise<string> {
  const [v, iv, ct] = cipher.split('.');
  if (v !== 'v1') throw new Error('Unknown secret format');
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64.dec(iv) }, await importKey(base64Key), b64.dec(ct));
  return new TextDecoder().decode(pt);
}
