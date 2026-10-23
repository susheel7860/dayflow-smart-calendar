import type { CalendarEvent, EventStatus } from './types';

/**
 * Event lifecycle. Mirrors `dayflow.assert_status_transition` in SQL.
 *
 *   planned ──► in_progress ──► completed
 *     │  ▲          │               │
 *     │  └──────────┘ (pause)       └─► planned   (undo completion)
 *     ├──► cancelled ──► planned     (restore)
 *     └──► missed ──► completed | planned (reschedule) | cancelled
 */
export const TRANSITIONS: Record<EventStatus, EventStatus[]> = {
  planned: ['in_progress', 'completed', 'cancelled', 'missed'],
  in_progress: ['planned', 'completed', 'cancelled'],
  completed: ['planned'],
  cancelled: ['planned'],
  missed: ['planned', 'completed', 'cancelled'],
};

export function canTransition(from: EventStatus, to: EventStatus): boolean {
  return from === to || TRANSITIONS[from].includes(to);
}

/** Statuses that occupy time for conflict detection. Cancelled events free their slot. */
export const BLOCKING_STATUSES: EventStatus[] = ['planned', 'in_progress', 'completed', 'missed'];

export function isBlocking(status: EventStatus): boolean {
  return BLOCKING_STATUSES.includes(status);
}

/** A planned event whose end time has passed is shown as overdue until resolved. */
export function isOverdue(event: Pick<CalendarEvent, 'status' | 'endAt'>, now = new Date()): boolean {
  return (event.status === 'planned' || event.status === 'in_progress') && Date.parse(event.endAt) < now.getTime();
}

export const STATUS_LABEL: Record<EventStatus, string> = {
  planned: 'Planned',
  in_progress: 'In progress',
  completed: 'Completed',
  cancelled: 'Cancelled',
  missed: 'Missed',
};
