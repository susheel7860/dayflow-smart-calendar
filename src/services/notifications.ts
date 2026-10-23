import * as Notifications from 'expo-notifications';
import { AndroidImportance } from 'expo-notifications';
import { Platform } from 'react-native';

import type { SqlDb } from '../data/sql';
import { addMinutes, formatTime, normalizeIso } from '../domain/time';
import type { CalendarEvent } from '../domain/types';

/**
 * Local reminder scheduling. Delivery time is best-effort: Android may delay
 * inexact alarms (Doze) and iOS caps pending notifications at 64, so we keep a
 * rolling window of the next reminders and reconcile on every change/app start.
 */
const CHANNEL = 'reminders';
const WINDOW_DAYS = 14;
const MAX_PENDING = 60;

Notifications.setNotificationHandler({
  handleNotification: async () => ({ shouldShowBanner: true, shouldShowList: true, shouldPlaySound: true, shouldSetBadge: false }),
});

export async function ensureChannel() {
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync(CHANNEL, { name: 'Event reminders', importance: AndroidImportance.HIGH });
  }
}

export async function notificationPermission(request: boolean): Promise<'granted' | 'denied' | 'undetermined'> {
  await ensureChannel();
  const cur = await Notifications.getPermissionsAsync();
  if (cur.status === 'granted' || !request || !cur.canAskAgain) return cur.status;
  return (await Notifications.requestPermissionsAsync()).status;
}

export interface ReminderPlan {
  eventId: string;
  minutesBefore: number;
  fireAt: string;
  title: string;
  body: string;
}

/** Pure planning step (unit-tested): which reminders should be pending right now. */
export function planReminders(events: CalendarEvent[], now: string, zone: string): ReminderPlan[] {
  const horizon = addMinutes(now, WINDOW_DAYS * 24 * 60);
  const plans: ReminderPlan[] = [];
  for (const e of events) {
    if (e.status !== 'planned') continue;
    for (const m of e.reminders) {
      const fireAt = addMinutes(e.startAt, -m);
      if (fireAt <= now || fireAt > horizon) continue;
      plans.push({
        eventId: e.id, minutesBefore: m, fireAt, title: e.title,
        body: m === 0 ? `Starting now · ${formatTime(e.startAt, zone)}` : `In ${m >= 60 && m % 60 === 0 ? `${m / 60} h` : `${m} min`} · ${formatTime(e.startAt, zone)}${e.location ? ` · ${e.location}` : ''}`,
      });
    }
  }
  return plans.sort((a, b) => a.fireAt.localeCompare(b.fireAt)).slice(0, MAX_PENDING);
}

/** Reconcile OS-scheduled notifications with the plan (cancels stale, schedules missing). */
export async function syncReminders(db: SqlDb, events: CalendarEvent[], zone: string, enabled: boolean): Promise<void> {
  const now = normalizeIso(new Date().toISOString());
  const desired = enabled ? planReminders(events, now, zone) : [];
  const existing = await db.all<{ event_id: string; minutes_before: number; fire_at: string; notification_id: string }>('SELECT * FROM scheduled_notifications');
  const key = (e: string, m: number, f: string) => `${e}|${m}|${f}`;
  const want = new Map(desired.map((p) => [key(p.eventId, p.minutesBefore, p.fireAt), p]));
  const have = new Map(existing.map((r) => [key(r.event_id, r.minutes_before, r.fire_at), r]));

  for (const [k, row] of have) {
    if (!want.has(k)) {
      await Notifications.cancelScheduledNotificationAsync(row.notification_id).catch(() => undefined);
      await db.run('DELETE FROM scheduled_notifications WHERE event_id = ? AND minutes_before = ?', [row.event_id, row.minutes_before]);
    }
  }
  if (!enabled || (await Notifications.getPermissionsAsync()).status !== 'granted') return;
  for (const [k, p] of want) {
    if (have.has(k)) continue;
    const id = await Notifications.scheduleNotificationAsync({
      content: { title: p.title, body: p.body, data: { eventId: p.eventId } },
      trigger: { type: Notifications.SchedulableTriggerInputTypes.DATE, date: new Date(p.fireAt), channelId: CHANNEL },
    });
    await db.run('INSERT OR REPLACE INTO scheduled_notifications (event_id, minutes_before, fire_at, notification_id) VALUES (?, ?, ?, ?)', [p.eventId, p.minutesBefore, p.fireAt, id]);
  }
}

export async function cancelAllReminders(db: SqlDb) {
  await Notifications.cancelAllScheduledNotificationsAsync();
  await db.run('DELETE FROM scheduled_notifications');
}
