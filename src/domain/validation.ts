import { DateTime } from 'luxon';

import { isValidTimeZone } from './time';
import type { EventDraft } from './types';

export const LIMITS = {
  title: 200,
  description: 4000,
  location: 300,
  maxDurationMinutes: 24 * 60 * 14,
  maxReminderMinutes: 60 * 24 * 28,
  maxReminders: 5,
};

/** Returns a map of field → message. Empty map means the draft is valid. */
export function validateDraft(d: EventDraft): Record<string, string> {
  const errors: Record<string, string> = {};
  const title = d.title?.trim() ?? '';
  if (!title) errors.title = 'Title is required';
  else if (title.length > LIMITS.title) errors.title = `Title must be under ${LIMITS.title} characters`;
  if ((d.description?.length ?? 0) > LIMITS.description) errors.description = 'Description is too long';
  if ((d.location?.length ?? 0) > LIMITS.location) errors.location = 'Location is too long';

  const start = DateTime.fromISO(d.startAt ?? '');
  const end = DateTime.fromISO(d.endAt ?? '');
  if (!start.isValid) errors.startAt = 'Start time is required';
  if (!end.isValid) errors.endAt = 'End time is required';
  if (start.isValid && end.isValid) {
    const minutes = end.diff(start, 'minutes').minutes;
    if (minutes <= 0) errors.endAt = 'End time must be after the start time';
    else if (minutes > LIMITS.maxDurationMinutes) errors.endAt = 'Events can last at most 14 days';
  }
  if (!d.timeZone || !isValidTimeZone(d.timeZone)) errors.timeZone = 'Unknown time zone';

  if (d.reminders.length > LIMITS.maxReminders) errors.reminders = `At most ${LIMITS.maxReminders} reminders`;
  if (d.reminders.some((r) => !Number.isInteger(r) || r < 0 || r > LIMITS.maxReminderMinutes)) {
    errors.reminders = 'Reminders must be between 0 minutes and 4 weeks before';
  }

  const r = d.recurrence;
  if (r) {
    if (!Number.isInteger(r.interval) || r.interval < 1 || r.interval > 99) errors.recurrence = 'Repeat interval must be 1–99';
    if (r.count != null && (!Number.isInteger(r.count) || r.count < 1 || r.count > 730)) errors.recurrence = 'Repeat count must be 1–730';
    if (r.until && start.isValid && DateTime.fromISO(r.until) < start.startOf('day')) {
      errors.recurrence = 'Repeat end date is before the first occurrence';
    }
  }
  return errors;
}

/** Strip control characters from user/voice supplied text before storing or displaying it. */
export function sanitizeText(input: string | null | undefined, max = LIMITS.description): string | null {
  if (input == null) return null;
  const cleaned = input.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '').trim();
  return cleaned ? cleaned.slice(0, max) : null;
}
