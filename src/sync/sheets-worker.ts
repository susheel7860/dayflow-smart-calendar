import type { SyncJobRow } from '../data/event-repository';
import { Mutex, type SqlDb } from '../data/sql';
import { addMinutes, normalizeIso } from '../domain/time';
import { type FetchLike, rowFor, SheetsClient, SyncError, type SyncPayload } from './sheets';

/**
 * On-device processor for the Google Sheets outbox (sync_jobs).
 *
 * Reliability properties (mirroring the tested server design):
 *  - Jobs are durable rows written in the same SQLite transaction as the completion.
 *  - A job is leased (status 'syncing', locked_at). After a crash or app kill the
 *    lease expires and the job is retried; the upsert-by-event-id makes this safe.
 *  - If the event changes during a sync, its revision moves on and the job returns
 *    to pending instead of being marked synced with stale data.
 *  - Bounded exponential backoff; permanent errors fail fast; auth errors pause the
 *    queue (no attempts burned) until the user reconnects.
 */

export interface SheetsDestination {
  spreadsheetId: string;
  spreadsheetUrl: string;
  sheetName: string;
  accountEmail: string | null;
  status: 'connected' | 'needs_reauth';
  lastSyncedAt?: string | null;
  lastError?: string | null;
}

export interface WorkerDeps {
  db: SqlDb;
  fetchFn: FetchLike;
  /** Fresh OAuth access token from the native Google SDK; throws SyncError('auth') when access is gone. */
  accessToken: () => Promise<string>;
  destination: () => Promise<SheetsDestination | null>;
  onDestinationChange: (patch: Partial<SheetsDestination>) => Promise<void>;
  now?: () => Date;
  leaseMinutes?: number;
  random?: () => number;
}

export function backoffSeconds(attempts: number, random = Math.random): number {
  return Math.min(3600, 30 * 2 ** Math.max(attempts - 1, 0)) * (0.8 + random() * 0.4);
}

export interface PassResult {
  claimed: number;
  synced: number;
  retried: number;
  failed: number;
  paused: boolean;
}

export class SheetsSyncWorker {
  private mutex = new Mutex();

  constructor(private d: WorkerDeps) {}

  private now() {
    return normalizeIso((this.d.now?.() ?? new Date()).toISOString());
  }

  /** Process due jobs once. Re-entrant calls queue behind the running pass. */
  runOnce(limit = 25): Promise<PassResult> {
    return this.mutex.run(() => this.pass(limit));
  }

  private async pass(limit: number): Promise<PassResult> {
    const result: PassResult = { claimed: 0, synced: 0, retried: 0, failed: 0, paused: false };
    const dest = await this.d.destination();
    if (!dest || dest.status !== 'connected') return { ...result, paused: true };

    const now = this.now();
    const staleBefore = addMinutes(now, -(this.d.leaseMinutes ?? 5));
    const jobs = await this.d.db.all<SyncJobRow>(
      `SELECT * FROM sync_jobs WHERE (status = 'pending' AND next_attempt_at <= ?) OR (status = 'syncing' AND locked_at < ?)
       ORDER BY next_attempt_at LIMIT ?`, [now, staleBefore, limit]);
    if (!jobs.length) return result;
    for (const j of jobs) {
      await this.d.db.run(`UPDATE sync_jobs SET status = 'syncing', locked_at = ?, attempts = attempts + 1, updated_at = ? WHERE id = ?`, [now, now, j.id]);
    }
    result.claimed = jobs.length;

    let sheets: SheetsClient;
    try {
      sheets = new SheetsClient(this.d.fetchFn, await this.d.accessToken());
      await sheets.ensureHeader(dest.spreadsheetId, dest.sheetName);
    } catch (e) {
      const err = toSyncError(e);
      for (const j of jobs) {
        if ((await this.fail(j, err, j.attempts + 1)) === 'failed') result.failed++;
        else result.retried++;
      }
      if (err.code === 'auth') await this.pauseForAuth(err.message);
      return { ...result, paused: err.code === 'auth' };
    }

    for (const j of jobs) {
      try {
        const payload = JSON.parse(j.payload) as SyncPayload;
        const row = await sheets.upsertByKey(dest.spreadsheetId, dest.sheetName, j.event_id, rowFor(payload, j.op), j.sheet_row);
        const status = await this.complete(j, row > 0 ? row : null);
        if (status === 'synced') result.synced++;
      } catch (e) {
        const err = toSyncError(e);
        const status = await this.fail(j, err, j.attempts + 1);
        if (status === 'failed') result.failed++;
        else result.retried++;
        if (err.code === 'auth') {
          await this.pauseForAuth(err.message);
          result.paused = true;
          break;
        }
      }
    }
    // Release jobs that were claimed but not processed (auth pause).
    await this.d.db.run(`UPDATE sync_jobs SET status = 'pending', locked_at = NULL WHERE status = 'syncing' AND locked_at = ?`, [now]);
    if (result.synced) await this.d.onDestinationChange({ lastSyncedAt: this.now(), lastError: null });
    return result;
  }

  private async complete(j: SyncJobRow, row: number | null): Promise<string> {
    const now = this.now();
    const cur = await this.d.db.first<{ revision: number }>(`SELECT revision FROM sync_jobs WHERE id = ?`, [j.id]);
    const same = cur?.revision === j.revision;
    await this.d.db.run(
      `UPDATE sync_jobs SET synced_revision = ?, sheet_row = COALESCE(?, sheet_row), locked_at = NULL, last_error = NULL, last_error_code = NULL,
         status = ?, synced_at = CASE WHEN ? THEN ? ELSE synced_at END, attempts = CASE WHEN ? THEN attempts ELSE 0 END, next_attempt_at = ?, updated_at = ?
       WHERE id = ?`,
      [j.revision, row, same ? 'synced' : 'pending', same ? 1 : 0, now, same ? 1 : 0, now, now, j.id],
    );
    return same ? 'synced' : 'pending';
  }

  private async fail(j: SyncJobRow, err: SyncError, attempts: number): Promise<string> {
    const now = this.now();
    if (err.code === 'auth') {
      await this.d.db.run(`UPDATE sync_jobs SET status = 'pending', attempts = MAX(attempts - 1, 0), locked_at = NULL, last_error = ?, last_error_code = 'auth', next_attempt_at = ?, updated_at = ? WHERE id = ?`,
        [err.message.slice(0, 500), now, now, j.id]);
      return 'pending';
    }
    const status = err.retryable && attempts < j.max_attempts ? 'pending' : 'failed';
    const next = addMinutes(now, backoffSeconds(attempts, this.d.random) / 60);
    await this.d.db.run(`UPDATE sync_jobs SET status = ?, next_attempt_at = ?, locked_at = NULL, last_error = ?, last_error_code = ?, updated_at = ? WHERE id = ?`,
      [status, next, err.message.slice(0, 500), err.code, now, j.id]);
    await this.d.onDestinationChange({ lastError: err.message.slice(0, 200) });
    return status;
  }

  private async pauseForAuth(message: string) {
    await this.d.onDestinationChange({ status: 'needs_reauth', lastError: message });
  }

  /** Manual retry of failed jobs (all, or the given ids). */
  async retry(ids?: string[]): Promise<number> {
    const now = this.now();
    const where = ids?.length ? `AND id IN (${ids.map(() => '?').join(',')})` : '';
    const r = await this.d.db.run(`UPDATE sync_jobs SET status = 'pending', attempts = 0, next_attempt_at = ?, last_error = NULL, last_error_code = NULL, updated_at = ? WHERE status = 'failed' ${where}`,
      [now, now, ...(ids ?? [])]);
    return r.changes;
  }

  /** After choosing a new spreadsheet, send everything again. */
  async requeueAll(): Promise<number> {
    const now = this.now();
    const r = await this.d.db.run(`UPDATE sync_jobs SET status = 'pending', revision = revision + 1, attempts = 0, next_attempt_at = ?, sheet_row = NULL, last_error = NULL, updated_at = ?`, [now, now]);
    return r.changes;
  }

  async counts(): Promise<Record<SyncJobRow['status'], number>> {
    const rows = await this.d.db.all<{ status: SyncJobRow['status']; n: number }>(`SELECT status, COUNT(*) n FROM sync_jobs GROUP BY status`);
    const out = { pending: 0, syncing: 0, synced: 0, failed: 0 };
    for (const r of rows) out[r.status] = r.n;
    return out;
  }
}

function toSyncError(e: unknown): SyncError {
  return e instanceof SyncError ? e : new SyncError((e as Error)?.message ?? 'Unknown error', 'transient', true);
}
