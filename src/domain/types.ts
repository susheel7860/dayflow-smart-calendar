/**
 * Core domain types shared by the app, the local store and the backend contracts.
 * Timestamps are ISO-8601 UTC strings; `timeZone` is an IANA identifier that
 * preserves the wall-clock intent of the event (needed for recurrence & DST).
 */

export type EventStatus = 'planned' | 'in_progress' | 'completed' | 'cancelled' | 'missed';
export type Priority = 'low' | 'medium' | 'high';
export type EventSource = 'manual' | 'voice' | 'import';
export type Weekday = 'MO' | 'TU' | 'WE' | 'TH' | 'FR' | 'SA' | 'SU';
export type SyncState = 'pending' | 'syncing' | 'synced' | 'failed';

export interface Category {
  id: string;
  name: string;
  color: string;
  /** Built-in keys: work, personal, health, study, errands. Custom categories have none. */
  key?: string | null;
}

export interface RecurrenceRule {
  freq: 'daily' | 'weekly' | 'monthly';
  /** Every N days/weeks/months. Defaults to 1. */
  interval: number;
  /** Weekly only: which weekdays. Empty = weekday of the first occurrence. */
  byWeekday?: Weekday[];
  /** Inclusive end date (local, yyyy-MM-dd). */
  until?: string | null;
  /** Maximum number of occurrences. */
  count?: number | null;
}

export interface CalendarEvent {
  id: string;
  userId: string;
  calendarId?: string | null;
  seriesId?: string | null;
  /** Original scheduled start of a recurring occurrence (stable occurrence key). */
  originalStart?: string | null;
  isException?: boolean;
  title: string;
  description?: string | null;
  notes?: string | null;
  location?: string | null;
  startAt: string;
  endAt: string;
  timeZone: string;
  categoryId?: string | null;
  priority: Priority;
  status: EventStatus;
  source: EventSource;
  /** Minutes before start. */
  reminders: number[];
  recurrence?: RecurrenceRule | null;
  /** Actual completion instant – never overwrites startAt/endAt. */
  completedAt?: string | null;
  actualDurationMinutes?: number | null;
  completionNotes?: string | null;
  rescheduleCount: number;
  version: number;
  createdAt: string;
  updatedAt: string;
}

export interface TimeRange {
  start: string;
  end: string;
}

export interface BusyBlock extends TimeRange {
  id: string;
  title: string;
  /** 'dayflow' for own events, 'external' for device-calendar events. */
  origin: 'dayflow' | 'external';
}

export interface UserPreferences {
  timeZone: string;
  bufferMinutes: number;
  defaultDurationMinutes: number;
  defaultReminders: number[];
  /** Local working window used for slot suggestions, "HH:mm". */
  dayStart: string;
  dayEnd: string;
  appearance: 'system' | 'light' | 'dark';
  notificationsEnabled: boolean;
  checkDeviceCalendars: boolean;
  /** Require fingerprint / face / device PIN to open the app. */
  appLock: boolean;
  /** May assistants (Siri, Bixby, Gemini…) and other apps pre-fill requests? 'ask' = ask on the first one. */
  assistantAccess: 'ask' | 'allowed' | 'blocked';
  locale: 'en' | 'hi';
}

export const DEFAULT_PREFERENCES: UserPreferences = {
  timeZone: 'UTC',
  bufferMinutes: 0,
  defaultDurationMinutes: 60,
  defaultReminders: [10],
  dayStart: '08:00',
  dayEnd: '21:00',
  appearance: 'system',
  notificationsEnabled: true,
  checkDeviceCalendars: false,
  appLock: false,
  assistantAccess: 'ask',
  locale: 'en',
};

export const DEFAULT_CATEGORIES: Category[] = [
  { id: 'cat-work', key: 'work', name: 'Work', color: '#4C6EF5' },
  { id: 'cat-personal', key: 'personal', name: 'Personal', color: '#AE3EC9' },
  { id: 'cat-health', key: 'health', name: 'Health', color: '#2F9E44' },
  { id: 'cat-study', key: 'study', name: 'Study', color: '#F08C00' },
  { id: 'cat-errands', key: 'errands', name: 'Errands', color: '#0C8599' },
];

/** Draft used by forms and voice before an event is persisted. */
export interface EventDraft {
  title: string;
  description?: string | null;
  notes?: string | null;
  location?: string | null;
  startAt: string;
  endAt: string;
  timeZone: string;
  categoryId?: string | null;
  priority: Priority;
  reminders: number[];
  recurrence?: RecurrenceRule | null;
  source: EventSource;
}

export type DomainErrorCode =
  | 'VALIDATION'
  | 'EVENT_CONFLICT'
  | 'VERSION_CONFLICT'
  | 'INVALID_TRANSITION'
  | 'NOT_FOUND'
  | 'UNAUTHORIZED'
  | 'NETWORK'
  | 'UNKNOWN';

export interface ConflictInfo {
  id: string;
  title: string;
  start: string;
  end: string;
  origin: 'dayflow' | 'external';
  /** For series: which candidate occurrence collided. */
  occurrenceStart?: string;
}

export interface MutationFailure {
  ok: false;
  code: DomainErrorCode;
  message: string;
  conflicts?: ConflictInfo[];
  suggestions?: TimeRange[];
  fieldErrors?: Record<string, string>;
  current?: CalendarEvent;
}

export type MutationResult<T> = { ok: true; value: T } | MutationFailure;
