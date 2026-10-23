import { findSeriesConflicts, suggestSeriesTimes, suggestSlots } from '../domain/conflicts';
import { expandRecurrence, SERIES_HORIZON_DAYS } from '../domain/recurrence';
import { canTransition } from '../domain/status';
import { addMinutes, minutesBetween, normalizeIso, toUtcIso, toZoned } from '../domain/time';
import type {
  BusyBlock, CalendarEvent, Category, ConflictInfo, EventDraft, EventStatus, MutationFailure, MutationResult,
  RecurrenceRule, TimeRange, UserPreferences,
} from '../domain/types';
import { sanitizeText, validateDraft } from '../domain/validation';
import { Mutex, type SqlDb } from './sql';

/**
 * The trusted persistence layer for the local-first app. Every write:
 *  1. is serialized through a Mutex (no two writes interleave — simultaneous taps,
 *     voice commands and background tasks cannot race each other),
 *  2. re-reads the schedule inside a transaction and re-validates availability
 *     (with the user's buffer and any device-calendar busy blocks) right before
 *     committing, and
 *  3. is backstopped by SQLite triggers that reject overlaps and invalid status
 *     transitions even if a code path forgot to check.
 */

interface EventRow {
  id: string;
  series_id: string | null;
  original_start: string | null;
  is_exception: number;
  title: string;
  description: string | null;
  notes: string | null;
  location: string | null;
  start_at: string;
  end_at: string;
  time_zone: string;
  category_id: string | null;
  priority: CalendarEvent['priority'];
  status: EventStatus;
  source: CalendarEvent['source'];
  reminders: string;
  completed_at: string | null;
  actual_duration_minutes: number | null;
  completion_notes: string | null;
  reschedule_count: number;
  version: number;
  created_at: string;
  updated_at: string;
  rule?: string | null;
}

const SELECT = `SELECT e.*, s.rule FROM events e LEFT JOIN series s ON s.id = e.series_id`;

function toEvent(r: EventRow): CalendarEvent {
  return {
    id: r.id, userId: 'local', seriesId: r.series_id, originalStart: r.original_start, isException: !!r.is_exception,
    title: r.title, description: r.description, notes: r.notes, location: r.location, startAt: r.start_at, endAt: r.end_at,
    timeZone: r.time_zone, categoryId: r.category_id, priority: r.priority, status: r.status, source: r.source,
    reminders: JSON.parse(r.reminders), recurrence: r.rule ? (JSON.parse(r.rule) as RecurrenceRule) : null,
    completedAt: r.completed_at, actualDurationMinutes: r.actual_duration_minutes, completionNotes: r.completion_notes,
    rescheduleCount: r.reschedule_count, version: r.version, createdAt: r.created_at, updatedAt: r.updated_at,
  };
}

export interface WriteOptions {
  /** Busy time from device calendars (read at call time; see device-calendar.ts). */
  externalBusy?: BusyBlock[];
  expectedVersion?: number;
}

export type EditScope = 'occurrence' | 'series';

export interface CompletionInput {
  completedAt?: string;
  actualDurationMinutes?: number | null;
  notes?: string | null;
}

export interface CompletedQuery {
  categoryId?: string | null;
  minMinutes?: number;
  maxMinutes?: number;
  limit?: number;
  offset?: number;
}

export interface SyncJobRow {
  id: string;
  event_id: string;
  op: 'upsert' | 'mark_deleted';
  payload: string;
  revision: number;
  synced_revision: number | null;
  status: 'pending' | 'syncing' | 'synced' | 'failed';
  attempts: number;
  max_attempts: number;
  next_attempt_at: string;
  locked_at: string | null;
  last_error: string | null;
  last_error_code: string | null;
  sheet_row: number | null;
  synced_at: string | null;
}

export class EventRepository {
  private mutex = new Mutex();

  constructor(
    private db: SqlDb,
    private deps: {
      newId: () => string;
      now?: () => Date;
      prefs: () => Promise<UserPreferences>;
      categories: () => Promise<Category[]>;
    },
  ) {}

  private now(): string {
    return toUtcIso(toZoned((this.deps.now?.() ?? new Date()).toISOString(), 'utc'));
  }

  // -------------------------------------------------------------------------
  // Queries
  // -------------------------------------------------------------------------
  async get(id: string): Promise<CalendarEvent | null> {
    const r = await this.db.first<EventRow>(`${SELECT} WHERE e.id = ?`, [id]);
    return r ? toEvent(r) : null;
  }

  /** Events overlapping [from, to). */
  async listRange(range: TimeRange, opts: { includeCancelled?: boolean } = {}): Promise<CalendarEvent[]> {
    const rows = await this.db.all<EventRow>(
      `${SELECT} WHERE e.start_at < ? AND e.end_at > ? ${opts.includeCancelled ? '' : "AND e.status <> 'cancelled'"} ORDER BY e.start_at`,
      [normalizeIso(range.end), normalizeIso(range.start)],
    );
    return rows.map(toEvent);
  }

  async search(text: string, opts: { categoryId?: string | null; status?: EventStatus; limit?: number } = {}): Promise<CalendarEvent[]> {
    const where = ['(e.title LIKE ? ESCAPE \'\\\' OR e.location LIKE ? ESCAPE \'\\\' OR e.description LIKE ? ESCAPE \'\\\')'];
    const like = `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const params: (string | number)[] = [like, like, like];
    if (opts.categoryId) { where.push('e.category_id = ?'); params.push(opts.categoryId); }
    if (opts.status) { where.push('e.status = ?'); params.push(opts.status); }
    params.push(opts.limit ?? 50);
    const rows = await this.db.all<EventRow>(`${SELECT} WHERE ${where.join(' AND ')} ORDER BY e.start_at DESC LIMIT ?`, params);
    return rows.map(toEvent);
  }

  async listCompleted(q: CompletedQuery = {}): Promise<CalendarEvent[]> {
    const where = [`e.status = 'completed'`];
    const params: (string | number)[] = [];
    if (q.categoryId) { where.push('e.category_id = ?'); params.push(q.categoryId); }
    const dur = `COALESCE(e.actual_duration_minutes, (julianday(e.end_at) - julianday(e.start_at)) * 1440)`;
    if (q.minMinutes != null) { where.push(`${dur} >= ?`); params.push(q.minMinutes); }
    if (q.maxMinutes != null) { where.push(`${dur} <= ?`); params.push(q.maxMinutes); }
    params.push(q.limit ?? 50, q.offset ?? 0);
    const rows = await this.db.all<EventRow>(`${SELECT} WHERE ${where.join(' AND ')} ORDER BY e.completed_at DESC LIMIT ? OFFSET ?`, params);
    return rows.map(toEvent);
  }

  async listAll(): Promise<CalendarEvent[]> {
    return (await this.db.all<EventRow>(`${SELECT} ORDER BY e.start_at`)).map(toEvent);
  }

  private async busyIn(ranges: TimeRange[], buffer: number, external: BusyBlock[] = []): Promise<BusyBlock[]> {
    if (!ranges.length) return external;
    const from = addMinutes(ranges.reduce((m, r) => (r.start < m ? r.start : m), ranges[0].start), -buffer - 24 * 60 * 14);
    const to = addMinutes(ranges.reduce((m, r) => (r.end > m ? r.end : m), ranges[0].end), buffer + 24 * 60 * 7);
    const rows = await this.db.all<{ id: string; title: string; start_at: string; end_at: string }>(
      `SELECT id, title, start_at, end_at FROM events WHERE status <> 'cancelled' AND start_at < ? AND end_at > ?`, [to, from],
    );
    return [...rows.map((r) => ({ id: r.id, title: r.title, start: r.start_at, end: r.end_at, origin: 'dayflow' as const })), ...external];
  }

  /** Read-only availability check used by the form while the user edits. */
  async checkAvailability(range: TimeRange, opts: { excludeIds?: string[]; recurrence?: RecurrenceRule | null; timeZone: string; externalBusy?: BusyBlock[] }) {
    const prefs = await this.deps.prefs();
    const ranges = opts.recurrence
      ? expandRecurrence({ start: range.start, durationMinutes: minutesBetween(range.start, range.end), zone: opts.timeZone, rule: opts.recurrence, horizonEnd: horizonFor(range.start, opts.recurrence) })
      : [range];
    const busy = await this.busyIn(ranges, prefs.bufferMinutes, opts.externalBusy);
    const conflicts = findSeriesConflicts(ranges, busy, { bufferMinutes: prefs.bufferMinutes, ignoreIds: opts.excludeIds });
    return {
      conflicts,
      suggestions: conflicts.length ? await this.suggestions(ranges, busy, prefs, opts.timeZone, opts.excludeIds ?? [], !!opts.recurrence) : [],
    };
  }

  private async suggestions(ranges: TimeRange[], busy: BusyBlock[], prefs: UserPreferences, zone: string, ignore: string[], series: boolean) {
    const filtered = busy.filter((b) => !ignore.includes(b.id));
    if (series) return suggestSeriesTimes(ranges, filtered, { zone, bufferMinutes: prefs.bufferMinutes, dayStart: prefs.dayStart, dayEnd: prefs.dayEnd });
    // Look across the next week from the requested time.
    const wide = await this.busyIn([{ start: ranges[0].start, end: addMinutes(ranges[0].end, 7 * 24 * 60) }], prefs.bufferMinutes);
    const external = busy.filter((b) => b.origin === 'external');
    return suggestSlots([...wide.filter((b) => !ignore.includes(b.id)), ...external], {
      durationMinutes: minutesBetween(ranges[0].start, ranges[0].end), around: ranges[0].start, zone,
      bufferMinutes: prefs.bufferMinutes, dayStart: prefs.dayStart, dayEnd: prefs.dayEnd, notBefore: this.now(),
    });
  }

  // -------------------------------------------------------------------------
  // Mutations
  // -------------------------------------------------------------------------
  create(draft: EventDraft, opts: WriteOptions & { id?: string } = {}): Promise<MutationResult<CalendarEvent>> {
    return this.mutex.run(async () => {
      const d = clean(draft);
      const fieldErrors = validateDraft(d);
      if (d.categoryId && !(await this.deps.categories()).some((c) => c.id === d.categoryId)) fieldErrors.categoryId = 'Unknown category';
      if (Object.keys(fieldErrors).length) return failure('VALIDATION', 'Please fix the highlighted fields.', { fieldErrors });

      const prefs = await this.deps.prefs();
      const duration = minutesBetween(d.startAt, d.endAt);
      const ranges = d.recurrence
        ? expandRecurrence({ start: d.startAt, durationMinutes: duration, zone: d.timeZone, rule: d.recurrence, horizonEnd: horizonFor(d.startAt, d.recurrence) })
        : [{ start: d.startAt, end: d.endAt }];
      if (!ranges.length) return failure('VALIDATION', 'The repeat rule produces no occurrences.', { fieldErrors: { recurrence: 'No occurrences' } });
      for (let i = 1; i < ranges.length; i++) {
        if (ranges[i].start < ranges[i - 1].end) {
          return failure('VALIDATION', 'Occurrences of this series would overlap each other.', { fieldErrors: { endAt: 'Too long for this repeat rule' } });
        }
      }

      try {
        return await this.db.transaction(async () => {
          // Revalidate inside the transaction, immediately before writing.
          const busy = await this.busyIn(ranges, prefs.bufferMinutes, opts.externalBusy);
          const conflicts = findSeriesConflicts(ranges, busy, { bufferMinutes: prefs.bufferMinutes });
          if (conflicts.length) {
            return conflictFailure(conflicts, await this.suggestions(ranges, busy, prefs, d.timeZone, [], !!d.recurrence));
          }
          const now = this.now();
          let seriesId: string | null = null;
          if (d.recurrence) {
            seriesId = this.deps.newId();
            await this.db.run(
              `INSERT INTO series (id, rule, dtstart, duration_minutes, time_zone, horizon_end, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
              [seriesId, JSON.stringify(d.recurrence), d.startAt, duration, d.timeZone, horizonFor(d.startAt, d.recurrence), now, now],
            );
          }
          let firstId: string | null = null;
          for (const r of ranges) {
            const id = !seriesId && opts.id ? opts.id : this.deps.newId();
            await this.insertEvent(id, d, r, seriesId, now);
            firstId ??= id;
          }
          return { ok: true as const, value: (await this.get(firstId!))! };
        });
      } catch (e) {
        return mapDbError(e);
      }
    });
  }

  private async insertEvent(id: string, d: EventDraft, r: TimeRange, seriesId: string | null, now: string) {
    await this.db.run(
      `INSERT INTO events (id, series_id, original_start, title, description, notes, location, start_at, end_at, time_zone,
         category_id, priority, status, source, reminders, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'planned', ?, ?, ?, ?)`,
      [id, seriesId, seriesId ? r.start : null, d.title, d.description ?? null, d.notes ?? null, d.location ?? null, r.start, r.end,
        d.timeZone, d.categoryId ?? null, d.priority, d.source, JSON.stringify(d.reminders), now, now],
    );
  }

  /**
   * Edit or reschedule. scope 'occurrence' edits one event (and marks a series
   * occurrence as an exception); 'series' updates the rule/template and regenerates
   * future, untouched occurrences. Past occurrences and exceptions are never rewritten.
   */
  update(id: string, patch: Partial<EventDraft>, opts: WriteOptions & { scope?: EditScope } = {}): Promise<MutationResult<CalendarEvent>> {
    return this.mutex.run(async () => {
      const cur = await this.get(id);
      if (!cur) return failure('NOT_FOUND', 'Event not found');
      if (opts.expectedVersion != null && cur.version !== opts.expectedVersion) {
        return failure('VERSION_CONFLICT', 'This event changed since you opened it.', { current: cur });
      }
      const merged = clean({ ...toDraft(cur), ...patch, source: cur.source });
      const fieldErrors = validateDraft(merged);
      if (merged.categoryId && !(await this.deps.categories()).some((c) => c.id === merged.categoryId)) fieldErrors.categoryId = 'Unknown category';
      if (Object.keys(fieldErrors).length) return failure('VALIDATION', 'Please fix the highlighted fields.', { fieldErrors });
      const prefs = await this.deps.prefs();
      const timesChanged = merged.startAt !== cur.startAt || merged.endAt !== cur.endAt;

      try {
        if (opts.scope !== 'series' || !cur.seriesId) {
          return await this.db.transaction(async () => {
            if (timesChanged && cur.status !== 'cancelled') {
              const range = [{ start: merged.startAt, end: merged.endAt }];
              const busy = await this.busyIn(range, prefs.bufferMinutes, opts.externalBusy);
              const conflicts = findSeriesConflicts(range, busy, { bufferMinutes: prefs.bufferMinutes, ignoreIds: [cur.id] });
              if (conflicts.length) return conflictFailure(conflicts, await this.suggestions(range, busy, prefs, merged.timeZone, [cur.id], false));
            }
            const revived = timesChanged && cur.status === 'missed' && merged.endAt > this.now();
            await this.db.run(
              `UPDATE events SET title = ?, description = ?, notes = ?, location = ?, start_at = ?, end_at = ?, time_zone = ?,
                 category_id = ?, priority = ?, reminders = ?, is_exception = (is_exception OR series_id IS NOT NULL),
                 reschedule_count = reschedule_count + ?, status = ?, version = version + 1, updated_at = ? WHERE id = ?`,
              [merged.title, merged.description ?? null, merged.notes ?? null, merged.location ?? null, merged.startAt, merged.endAt,
                merged.timeZone, merged.categoryId ?? null, merged.priority, JSON.stringify(merged.reminders), timesChanged ? 1 : 0,
                revived ? 'planned' : cur.status, this.now(), cur.id],
            );
            const ev = (await this.get(cur.id))!;
            await this.enqueueSync(ev, cur);
            return { ok: true as const, value: ev };
          });
        }
        return await this.updateSeries(cur, merged, patch, prefs, opts.externalBusy);
      } catch (e) {
        return mapDbError(e);
      }
    });
  }

  private async updateSeries(cur: CalendarEvent, merged: EventDraft, patch: Partial<EventDraft>, prefs: UserPreferences, external?: BusyBlock[]) {
    const ser = await this.db.first<{ id: string; rule: string; dtstart: string; time_zone: string; horizon_end: string }>(`SELECT * FROM series WHERE id = ?`, [cur.seriesId!]);
    if (!ser) return failure('NOT_FOUND', 'Series not found');
    const rule: RecurrenceRule = (patch.recurrence as RecurrenceRule | undefined) ?? JSON.parse(ser.rule);
    const zone = merged.timeZone;
    // Apply the edited occurrence's new wall-clock time to the series start date.
    const newLocal = toZoned(merged.startAt, zone);
    const dtstart = toUtcIso(toZoned(ser.dtstart, ser.time_zone).setZone(zone, { keepLocalTime: false }).set({ hour: newLocal.hour, minute: newLocal.minute }));
    const duration = minutesBetween(merged.startAt, merged.endAt);
    const now = this.now();
    const horizon = horizonFor(dtstart, rule);

    // Rolled back as a whole on conflict (transaction throws a sentinel).
    const ROLLBACK = Symbol('rollback');
    let result: MutationResult<CalendarEvent> | null = null;
    try {
      await this.db.transaction(async () => {
        const remaining = await this.db.all<{ id: string; original_start: string }>(
          `SELECT id, original_start FROM events WHERE series_id = ? AND NOT (start_at >= ? AND is_exception = 0 AND status IN ('planned', 'missed'))`,
          [ser.id, now],
        );
        await this.db.run(`DELETE FROM events WHERE series_id = ? AND start_at >= ? AND is_exception = 0 AND status IN ('planned', 'missed')`, [ser.id, now]);
        await this.db.run(`UPDATE series SET rule = ?, dtstart = ?, duration_minutes = ?, time_zone = ?, horizon_end = ?, updated_at = ? WHERE id = ?`,
          [JSON.stringify(rule), dtstart, duration, zone, horizon, now, ser.id]);
        await this.db.run(
          `UPDATE events SET title = ?, description = ?, location = ?, category_id = ?, priority = ?, reminders = ?, version = version + 1, updated_at = ?
           WHERE series_id = ? AND is_exception = 0 AND status IN ('planned', 'in_progress', 'missed')`,
          [merged.title, merged.description ?? null, merged.location ?? null, merged.categoryId ?? null, merged.priority, JSON.stringify(merged.reminders), now, ser.id],
        );
        // Occurrences are keyed by local date, so exceptions survive a time-of-day change.
        const taken = new Set(remaining.map((r) => toZoned(r.original_start, zone).toISODate()));
        const ranges = expandRecurrence({ start: dtstart, durationMinutes: duration, zone, rule, horizonEnd: horizon })
          .filter((r) => r.start >= now && !taken.has(toZoned(r.start, zone).toISODate()));
        const busy = await this.busyIn(ranges, prefs.bufferMinutes, external);
        const seriesIds = remaining.map((r) => r.id);
        const conflicts = findSeriesConflicts(ranges, busy, { bufferMinutes: prefs.bufferMinutes, ignoreIds: seriesIds });
        if (conflicts.length) {
          result = conflictFailure(conflicts, suggestSeriesTimes(ranges, busy.filter((b) => !seriesIds.includes(b.id)), { zone, bufferMinutes: prefs.bufferMinutes, dayStart: prefs.dayStart, dayEnd: prefs.dayEnd }));
          throw ROLLBACK;
        }
        let first: string | null = null;
        for (const r of ranges) {
          const id = this.deps.newId();
          await this.insertEvent(id, { ...merged, source: cur.source }, r, ser.id, now);
          first ??= id;
        }
        const ev = (await this.get(first ?? cur.id)) ?? (await this.db.first<EventRow>(`${SELECT} WHERE e.series_id = ? ORDER BY e.start_at LIMIT 1`, [ser.id]).then((r) => (r ? toEvent(r) : null)));
        result = { ok: true, value: ev! };
      });
    } catch (e) {
      if (e !== ROLLBACK) throw e;
    }
    return result!;
  }

  /** Idempotent: completing an already-completed event only reconciles changed details. */
  complete(id: string, input: CompletionInput = {}): Promise<MutationResult<CalendarEvent>> {
    return this.mutex.run(async () => {
      const cur = await this.get(id);
      if (!cur) return failure('NOT_FOUND', 'Event not found');
      const now = this.now();
      const at = input.completedAt ? normalizeIso(input.completedAt) : now;
      if (at > addMinutes(now, 5)) return failure('VALIDATION', 'Completion time cannot be in the future.');
      if (input.actualDurationMinutes != null && (input.actualDurationMinutes < 0 || input.actualDurationMinutes > 20160)) {
        return failure('VALIDATION', 'Actual duration is out of range.');
      }
      const notes = sanitizeText(input.notes ?? null);
      return this.db.transaction(async () => {
        if (cur.status === 'completed') {
          const changed = (input.actualDurationMinutes != null && input.actualDurationMinutes !== cur.actualDurationMinutes) || (notes != null && notes !== cur.completionNotes);
          if (changed) {
            await this.db.run(`UPDATE events SET actual_duration_minutes = COALESCE(?, actual_duration_minutes), completion_notes = COALESCE(?, completion_notes), version = version + 1, updated_at = ? WHERE id = ?`,
              [input.actualDurationMinutes ?? null, notes, now, id]);
            await this.db.run(`UPDATE completion_records SET actual_duration_minutes = COALESCE(?, actual_duration_minutes), notes = COALESCE(?, notes) WHERE event_id = ? AND undone_at IS NULL`,
              [input.actualDurationMinutes ?? null, notes, id]);
          }
          const ev = (await this.get(id))!;
          if (changed) await this.enqueueSync(ev, cur);
          return { ok: true as const, value: ev };
        }
        if (!canTransition(cur.status, 'completed')) return failure('INVALID_TRANSITION', `A ${cur.status} event cannot be completed.`);
        await this.db.run(`UPDATE events SET status = 'completed', completed_at = ?, actual_duration_minutes = ?, completion_notes = ?, version = version + 1, updated_at = ? WHERE id = ?`,
          [at, input.actualDurationMinutes ?? null, notes, now, id]);
        await this.db.run(`INSERT INTO completion_records (id, event_id, scheduled_start, scheduled_end, completed_at, actual_duration_minutes, notes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [this.deps.newId(), id, cur.startAt, cur.endAt, at, input.actualDurationMinutes ?? null, notes, now]);
        const ev = (await this.get(id))!;
        await this.enqueueSync(ev, cur);
        return { ok: true as const, value: ev };
      });
    });
  }

  /** Start, cancel, restore, undo completion, mark missed. */
  setStatus(id: string, status: Exclude<EventStatus, 'completed'>, opts: WriteOptions = {}): Promise<MutationResult<CalendarEvent>> {
    return this.mutex.run(async () => {
      const cur = await this.get(id);
      if (!cur) return failure('NOT_FOUND', 'Event not found');
      if (opts.expectedVersion != null && cur.version !== opts.expectedVersion) {
        return failure('VERSION_CONFLICT', 'This event changed since you opened it.', { current: cur });
      }
      if (cur.status === status) return { ok: true, value: cur };
      if (!canTransition(cur.status, status)) return failure('INVALID_TRANSITION', `Cannot change a ${cur.status} event to ${status}.`);
      const prefs = await this.deps.prefs();
      try {
        return await this.db.transaction(async () => {
          if (cur.status === 'cancelled') {
            // Restoring re-occupies the slot, which must be free again.
            const range = [{ start: cur.startAt, end: cur.endAt }];
            const busy = await this.busyIn(range, prefs.bufferMinutes, opts.externalBusy);
            const conflicts = findSeriesConflicts(range, busy, { bufferMinutes: prefs.bufferMinutes, ignoreIds: [cur.id] });
            if (conflicts.length) return conflictFailure(conflicts, await this.suggestions(range, busy, prefs, cur.timeZone, [cur.id], false));
          }
          const now = this.now();
          await this.db.run(
            `UPDATE events SET status = ?, completed_at = CASE WHEN ? = 'completed' THEN NULL ELSE completed_at END,
               is_exception = (is_exception OR (series_id IS NOT NULL AND ? = 'cancelled')), version = version + 1, updated_at = ? WHERE id = ?`,
            [status, cur.status, status, now, id],
          );
          if (cur.status === 'completed') await this.db.run(`UPDATE completion_records SET undone_at = ? WHERE event_id = ? AND undone_at IS NULL`, [now, id]);
          const ev = (await this.get(id))!;
          await this.enqueueSync(ev, cur);
          return { ok: true as const, value: ev };
        });
      } catch (e) {
        return mapDbError(e);
      }
    });
  }

  remove(id: string, scope: EditScope = 'occurrence'): Promise<MutationResult<{ deleted: number }>> {
    return this.mutex.run(async () => {
      const cur = await this.get(id);
      if (!cur) return { ok: true, value: { deleted: 0 } };
      return this.db.transaction(async () => {
        const now = this.now();
        if (cur.seriesId && scope === 'series') {
          const doomed = await this.db.all<EventRow>(`${SELECT} WHERE e.series_id = ? AND e.status <> 'completed'`, [cur.seriesId]);
          for (const r of doomed) await this.markSyncDeleted(toEvent(r));
          await this.db.run(`DELETE FROM events WHERE series_id = ? AND status <> 'completed'`, [cur.seriesId]);
          await this.db.run(`DELETE FROM series WHERE id = ?`, [cur.seriesId]); // completed occurrences keep history (series_id -> NULL)
          return { ok: true as const, value: { deleted: doomed.length } };
        }
        if (cur.seriesId) {
          // Tombstone keeps the occurrence from being regenerated.
          await this.db.run(`UPDATE events SET status = 'cancelled', is_exception = 1, completed_at = NULL, version = version + 1, updated_at = ? WHERE id = ? AND status <> 'cancelled'`, [now, id]).catch(async () => {
            // Completed occurrences cannot be cancelled directly: undo the completion first, then cancel.
            await this.db.run(`UPDATE events SET status = 'planned', completed_at = NULL WHERE id = ?`, [id]);
            await this.db.run(`UPDATE completion_records SET undone_at = ? WHERE event_id = ? AND undone_at IS NULL`, [now, id]);
            await this.db.run(`UPDATE events SET status = 'cancelled', is_exception = 1, version = version + 1, updated_at = ? WHERE id = ?`, [now, id]);
          });
          await this.markSyncDeleted(cur);
          return { ok: true as const, value: { deleted: 1 } };
        }
        await this.markSyncDeleted(cur);
        await this.db.run(`DELETE FROM events WHERE id = ?`, [id]);
        return { ok: true as const, value: { deleted: 1 } };
      });
    });
  }

  /** Planned events that ended more than `graceHours` ago become missed. */
  markMissed(graceHours = 12): Promise<number> {
    return this.mutex.run(async () => {
      const cutoff = addMinutes(this.now(), -graceHours * 60);
      const r = await this.db.run(`UPDATE events SET status = 'missed', version = version + 1, updated_at = ? WHERE status = 'planned' AND end_at < ?`, [this.now(), cutoff]);
      return r.changes;
    });
  }

  /** Materialize the next window of open-ended series; conflicting occurrences are recorded, never forced. */
  extendSeriesHorizons(): Promise<number> {
    return this.mutex.run(async () => {
      const now = this.now();
      const target = addMinutes(now, SERIES_HORIZON_DAYS * 24 * 60);
      const series = await this.db.all<{ id: string; rule: string; dtstart: string; duration_minutes: number; time_zone: string; horizon_end: string }>(
        `SELECT * FROM series WHERE horizon_end < ?`, [addMinutes(now, (SERIES_HORIZON_DAYS - 30) * 24 * 60)]);
      const prefs = await this.deps.prefs();
      let added = 0;
      for (const s of series) {
        const rule = JSON.parse(s.rule) as RecurrenceRule;
        if (rule.until || rule.count) continue;
        const tmpl = await this.db.first<EventRow>(`${SELECT} WHERE e.series_id = ? ORDER BY e.start_at DESC LIMIT 1`, [s.id]);
        if (!tmpl) continue;
        const ranges = expandRecurrence({ start: s.dtstart, durationMinutes: s.duration_minutes, zone: s.time_zone, rule, horizonEnd: target }).filter((r) => r.start > s.horizon_end);
        await this.db.transaction(async () => {
          for (const r of ranges) {
            const busy = await this.busyIn([r], prefs.bufferMinutes);
            const c = findSeriesConflicts([r], busy, { bufferMinutes: prefs.bufferMinutes });
            if (c.length) {
              await this.db.run(`INSERT OR IGNORE INTO recurrence_exceptions (series_id, original_start, reason, conflicting_event_id) VALUES (?, ?, 'skipped_conflict', ?)`, [s.id, r.start, c[0].id]);
              continue;
            }
            await this.insertEvent(this.deps.newId(), toDraft(toEvent(tmpl)), r, s.id, now);
            added++;
          }
          await this.db.run(`UPDATE series SET horizon_end = ? WHERE id = ?`, [target, s.id]);
        });
      }
      return added;
    });
  }

  async skippedOccurrences(seriesId: string) {
    return this.db.all<{ original_start: string; reason: string }>(`SELECT original_start, reason FROM recurrence_exceptions WHERE series_id = ? ORDER BY original_start`, [seriesId]);
  }

  // -------------------------------------------------------------------------
  // Spreadsheet outbox (written in the same transaction as the event change)
  // -------------------------------------------------------------------------
  private async enqueueSync(ev: CalendarEvent, before: CalendarEvent) {
    const existing = await this.db.first<{ id: string; status: string }>(`SELECT id, status FROM sync_jobs WHERE event_id = ?`, [ev.id]);
    if (ev.status !== 'completed' && !existing) return;
    const fields = (e: CalendarEvent) => [e.title, e.categoryId, e.startAt, e.endAt, e.completedAt, e.actualDurationMinutes, e.status, e.priority, e.completionNotes].join('\u0001');
    if (existing && fields(ev) === fields(before)) return;
    await this.upsertJob(ev, 'upsert', existing);
  }

  private async markSyncDeleted(ev: CalendarEvent) {
    const existing = await this.db.first<{ id: string; status: string }>(`SELECT id, status FROM sync_jobs WHERE event_id = ?`, [ev.id]);
    if (existing) await this.upsertJob(ev, 'mark_deleted', existing);
  }

  private async upsertJob(ev: CalendarEvent, op: 'upsert' | 'mark_deleted', existing: { id: string; status: string } | null) {
    const cats = await this.deps.categories();
    const now = this.now();
    const payload = JSON.stringify({
      eventId: ev.id, title: ev.title, category: cats.find((c) => c.id === ev.categoryId)?.name ?? null,
      scheduledStart: ev.startAt, scheduledEnd: ev.endAt, completedAt: ev.completedAt, plannedMinutes: minutesBetween(ev.startAt, ev.endAt),
      actualMinutes: ev.actualDurationMinutes ?? null, status: ev.status, priority: ev.priority, notes: ev.completionNotes ?? null,
      source: ev.source, timeZone: ev.timeZone, updatedAt: now,
    });
    if (existing) {
      await this.db.run(
        `UPDATE sync_jobs SET op = ?, payload = ?, revision = revision + 1, status = CASE WHEN status = 'syncing' THEN 'syncing' ELSE 'pending' END,
           attempts = 0, next_attempt_at = ?, last_error = NULL, last_error_code = NULL, updated_at = ? WHERE id = ?`,
        [op, payload, now, now, existing.id],
      );
    } else {
      await this.db.run(
        `INSERT INTO sync_jobs (id, event_id, op, payload, status, next_attempt_at, created_at, updated_at) VALUES (?, ?, ?, ?, 'pending', ?, ?, ?)`,
        [this.deps.newId(), ev.id, op, payload, now, now, now],
      );
    }
  }

  async syncJobs(): Promise<SyncJobRow[]> {
    return this.db.all<SyncJobRow>(`SELECT * FROM sync_jobs ORDER BY updated_at DESC`);
  }

  async syncStatusFor(eventIds: string[]): Promise<Record<string, SyncJobRow>> {
    if (!eventIds.length) return {};
    const rows = await this.db.all<SyncJobRow>(`SELECT * FROM sync_jobs WHERE event_id IN (${eventIds.map(() => '?').join(',')})`, eventIds);
    return Object.fromEntries(rows.map((r) => [r.event_id, r]));
  }
}

// ---------------------------------------------------------------------------
function horizonFor(start: string, rule: RecurrenceRule): string {
  return addMinutes(start, (rule.until || rule.count ? 5 * 365 : SERIES_HORIZON_DAYS) * 24 * 60);
}

function clean(d: EventDraft): EventDraft {
  return {
    ...d,
    title: sanitizeText(d.title, 200) ?? '',
    description: sanitizeText(d.description),
    notes: sanitizeText(d.notes),
    location: sanitizeText(d.location, 300),
    startAt: d.startAt ? normalizeIso(d.startAt) : d.startAt,
    endAt: d.endAt ? normalizeIso(d.endAt) : d.endAt,
    reminders: [...new Set(d.reminders ?? [])].sort((a, b) => a - b),
  };
}

export function toDraft(e: CalendarEvent): EventDraft {
  return {
    title: e.title, description: e.description, notes: e.notes, location: e.location, startAt: e.startAt, endAt: e.endAt,
    timeZone: e.timeZone, categoryId: e.categoryId, priority: e.priority, reminders: e.reminders, recurrence: e.recurrence, source: e.source,
  };
}

function failure(code: MutationFailure['code'], message: string, extra: Partial<MutationFailure> = {}): MutationFailure {
  return { ok: false, code, message, ...extra };
}

function conflictFailure(conflicts: ConflictInfo[], suggestions: TimeRange[]): MutationFailure {
  const unique = [...new Map(conflicts.map((c) => [c.id, c])).values()];
  return failure('EVENT_CONFLICT',
    unique.length === 1 ? `This time overlaps with "${unique[0].title}".` : `This time overlaps with ${unique.length} events.`,
    { conflicts, suggestions });
}

function mapDbError(e: unknown): MutationFailure {
  const msg = String((e as Error)?.message ?? e);
  if (msg.includes('EVENT_CONFLICT')) return failure('EVENT_CONFLICT', 'This time overlaps with another event.', { conflicts: [], suggestions: [] });
  if (msg.includes('INVALID_TRANSITION')) return failure('INVALID_TRANSITION', 'That status change is not allowed.');
  return failure('UNKNOWN', 'Could not save the change.');
}
