import type { CalendarEvent } from '@/domain/types';
import { planReminders } from '@/services/notifications';

jest.mock('expo-notifications', () => ({ setNotificationHandler: jest.fn() }));

const ev = (id: string, startAt: string, reminders: number[], status: CalendarEvent['status'] = 'planned'): CalendarEvent => ({
  id, userId: 'u', title: id, startAt, endAt: new Date(Date.parse(startAt) + 3600000).toISOString(), timeZone: 'UTC',
  priority: 'medium', status, source: 'manual', reminders, rescheduleCount: 0, version: 1, createdAt: startAt, updatedAt: startAt,
});

describe('reminder planning', () => {
  const now = '2030-01-07T12:00:00Z';

  it('schedules future reminders only, for planned events, inside the window', () => {
    const plans = planReminders([
      ev('soon', '2030-01-07T12:30:00Z', [10, 60]), // 60-min reminder already passed
      ev('done', '2030-01-07T15:00:00Z', [10], 'completed'),
      ev('far', '2030-03-01T09:00:00Z', [10]), // beyond the 14-day window
      ev('tomorrow', '2030-01-08T09:00:00Z', [0]),
    ], now, 'UTC');
    expect(plans.map((p) => `${p.eventId}:${p.minutesBefore}`)).toEqual(['soon:10', 'tomorrow:0']);
    expect(plans[0].fireAt).toBe('2030-01-07T12:20:00Z');
    expect(plans[1].body).toContain('Starting now');
  });

  it('respects the iOS pending-notification cap', () => {
    const many = Array.from({ length: 100 }, (_, i) => ev(`e${i}`, new Date(Date.parse(now) + (i + 1) * 3600000).toISOString(), [5]));
    expect(planReminders(many, now, 'UTC')).toHaveLength(60);
  });
});
