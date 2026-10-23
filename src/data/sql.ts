/**
 * Storage abstraction over SQLite. The app uses expo-sqlite (see expo-sqlite-db.ts);
 * tests use better-sqlite3 with the exact same schema and SQL.
 *
 * All timestamps are stored as normalized UTC ISO strings ("YYYY-MM-DDTHH:MM:SSZ"),
 * so lexicographic comparison equals chronological comparison.
 */
export type SqlParam = string | number | null;

export interface SqlDb {
  exec(sql: string): Promise<void>;
  run(sql: string, params?: SqlParam[]): Promise<{ changes: number }>;
  all<T>(sql: string, params?: SqlParam[]): Promise<T[]>;
  first<T>(sql: string, params?: SqlParam[]): Promise<T | null>;
  /** Runs fn atomically. Callers serialize writers with a Mutex, so nothing interleaves. */
  transaction<T>(fn: () => Promise<T>): Promise<T>;
}

/** Simple async mutex: every write to the schedule goes through one of these. */
export class Mutex {
  private tail: Promise<unknown> = Promise.resolve();
  run<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.tail.then(fn, fn);
    this.tail = next.catch(() => undefined);
    return next;
  }
}

const TRANSITIONS: [string, string][] = [
  ['planned', 'in_progress'], ['planned', 'completed'], ['planned', 'cancelled'], ['planned', 'missed'],
  ['in_progress', 'planned'], ['in_progress', 'completed'], ['in_progress', 'cancelled'],
  ['completed', 'planned'], ['cancelled', 'planned'],
  ['missed', 'planned'], ['missed', 'completed'], ['missed', 'cancelled'],
];

/** Overlap rule (half-open): existing_start < new_end AND existing_end > new_start. */
const OVERLAP = `NEW.status <> 'cancelled' AND EXISTS (
  SELECT 1 FROM events e WHERE e.id <> NEW.id AND e.status <> 'cancelled'
    AND e.start_at < NEW.end_at AND e.end_at > NEW.start_at)`;

export const MIGRATIONS: string[] = [
  `
  CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL);

  CREATE TABLE categories (
    id TEXT PRIMARY KEY NOT NULL,
    key TEXT,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE CHECK (length(name) BETWEEN 1 AND 40),
    color TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE series (
    id TEXT PRIMARY KEY NOT NULL,
    rule TEXT NOT NULL,              -- RecurrenceRule JSON
    dtstart TEXT NOT NULL,
    duration_minutes INTEGER NOT NULL,
    time_zone TEXT NOT NULL,
    horizon_end TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE events (
    id TEXT PRIMARY KEY NOT NULL,
    series_id TEXT REFERENCES series (id) ON DELETE SET NULL,
    original_start TEXT,
    is_exception INTEGER NOT NULL DEFAULT 0,
    title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
    description TEXT,
    notes TEXT,
    location TEXT,
    start_at TEXT NOT NULL,
    end_at TEXT NOT NULL,
    time_zone TEXT NOT NULL,
    category_id TEXT REFERENCES categories (id) ON DELETE SET NULL,
    priority TEXT NOT NULL CHECK (priority IN ('low', 'medium', 'high')),
    status TEXT NOT NULL CHECK (status IN ('planned', 'in_progress', 'completed', 'cancelled', 'missed')),
    source TEXT NOT NULL CHECK (source IN ('manual', 'voice', 'import')),
    reminders TEXT NOT NULL DEFAULT '[]',
    completed_at TEXT,
    actual_duration_minutes INTEGER,
    completion_notes TEXT,
    reschedule_count INTEGER NOT NULL DEFAULT 0,
    version INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    CHECK (end_at > start_at),
    CHECK ((status = 'completed') = (completed_at IS NOT NULL)),
    UNIQUE (series_id, original_start)
  );
  CREATE INDEX events_start ON events (start_at);
  CREATE INDEX events_end ON events (end_at);
  CREATE INDEX events_completed ON events (completed_at) WHERE status = 'completed';
  CREATE INDEX events_series ON events (series_id);

  -- Database-level backstop for the no-overlap rule (the repository checks first,
  -- with the user's buffer, and returns friendly conflicts + suggestions).
  CREATE TRIGGER events_no_overlap_insert BEFORE INSERT ON events WHEN ${OVERLAP}
  BEGIN SELECT RAISE(ABORT, 'EVENT_CONFLICT'); END;
  CREATE TRIGGER events_no_overlap_update BEFORE UPDATE OF start_at, end_at, status ON events WHEN ${OVERLAP}
  BEGIN SELECT RAISE(ABORT, 'EVENT_CONFLICT'); END;

  CREATE TABLE status_transitions (from_status TEXT NOT NULL, to_status TEXT NOT NULL, PRIMARY KEY (from_status, to_status));
  INSERT INTO status_transitions VALUES ${TRANSITIONS.map(([a, b]) => `('${a}', '${b}')`).join(', ')};
  CREATE TRIGGER events_status_guard BEFORE UPDATE OF status ON events
    WHEN OLD.status <> NEW.status AND NOT EXISTS (
      SELECT 1 FROM status_transitions WHERE from_status = OLD.status AND to_status = NEW.status)
  BEGIN SELECT RAISE(ABORT, 'INVALID_TRANSITION'); END;

  CREATE TABLE completion_records (
    id TEXT PRIMARY KEY NOT NULL,
    event_id TEXT NOT NULL REFERENCES events (id) ON DELETE CASCADE,
    scheduled_start TEXT NOT NULL,
    scheduled_end TEXT NOT NULL,
    completed_at TEXT NOT NULL,
    actual_duration_minutes INTEGER,
    notes TEXT,
    undone_at TEXT,
    created_at TEXT NOT NULL
  );
  CREATE UNIQUE INDEX completion_one_active ON completion_records (event_id) WHERE undone_at IS NULL;

  CREATE TABLE recurrence_exceptions (
    series_id TEXT NOT NULL REFERENCES series (id) ON DELETE CASCADE,
    original_start TEXT NOT NULL,
    reason TEXT NOT NULL,
    conflicting_event_id TEXT,
    PRIMARY KEY (series_id, original_start)
  );

  -- Durable outbox for Google Sheets: one row per event, revisioned.
  CREATE TABLE sync_jobs (
    id TEXT PRIMARY KEY NOT NULL,
    event_id TEXT NOT NULL UNIQUE,
    op TEXT NOT NULL CHECK (op IN ('upsert', 'mark_deleted')),
    payload TEXT NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1,
    synced_revision INTEGER,
    status TEXT NOT NULL CHECK (status IN ('pending', 'syncing', 'synced', 'failed')),
    attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 8,
    next_attempt_at TEXT NOT NULL,
    locked_at TEXT,
    last_error TEXT,
    last_error_code TEXT,
    sheet_row INTEGER,
    synced_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX sync_jobs_due ON sync_jobs (status, next_attempt_at);

  -- OS notification ids scheduled for each reminder (so they can be cancelled).
  CREATE TABLE scheduled_notifications (
    event_id TEXT NOT NULL,
    minutes_before INTEGER NOT NULL,
    fire_at TEXT NOT NULL,
    notification_id TEXT NOT NULL,
    PRIMARY KEY (event_id, minutes_before)
  );
  `,
];

export async function migrate(db: SqlDb): Promise<void> {
  await db.exec('PRAGMA foreign_keys = ON;');
  await db.exec('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL);');
  if (!(await db.first('SELECT version FROM schema_version'))) await db.run('INSERT INTO schema_version (version) VALUES (0)');
  const { version } = (await db.first<{ version: number }>('SELECT version FROM schema_version'))!;
  for (let v = version; v < MIGRATIONS.length; v++) {
    await db.transaction(async () => {
      await db.exec(MIGRATIONS[v]);
      await db.run('UPDATE schema_version SET version = ?', [v + 1]);
    });
  }
}
