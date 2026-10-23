import * as Calendar from 'expo-calendar';

import { normalizeIso } from '../domain/time';
import type { BusyBlock, TimeRange } from '../domain/types';

/**
 * Read-only access to the phone's calendars so DayFlow can avoid double-booking
 * against Google/Outlook/iCloud events. Limitation: DayFlow cannot lock external
 * calendars, so an event added elsewhere after our check can still overlap.
 * Busy data is only read on demand and never stored or uploaded.
 */
export async function calendarPermission(request: boolean): Promise<boolean> {
  try {
    const cur = await Calendar.getCalendarPermissions();
    if (cur.granted || !request) return cur.granted;
    return (await Calendar.requestCalendarPermissions()).granted;
  } catch {
    return false;
  }
}

export async function deviceBusy(range: TimeRange): Promise<BusyBlock[]> {
  try {
    if (!(await Calendar.getCalendarPermissions()).granted) return [];
    const calendars = await Calendar.getCalendars(Calendar.EntityTypes.EVENT);
    if (!calendars.length) return [];
    const events = await Calendar.listEvents(calendars, new Date(range.start), new Date(range.end));
    return events
      .filter((e) => !e.allDay && e.availability !== 'free' && e.status !== 'canceled')
      .map((e) => ({
        id: `device:${e.id}`,
        title: e.title || 'Busy',
        start: normalizeIso(new Date(e.startDate).toISOString()),
        end: normalizeIso(new Date(e.endDate).toISOString()),
        origin: 'external' as const,
      }))
      .filter((b) => b.end > b.start);
  } catch {
    return [];
  }
}
