import { router, useLocalSearchParams } from 'expo-router';
import { DateTime } from 'luxon';
import { useMemo } from 'react';

import { EventForm } from '@/features/event-form';
import { addMinutes, normalizeIso, toUtcIso } from '@/domain/time';
import type { EventDraft } from '@/domain/types';
import { useApp } from '@/state/app-store';
import { Screen } from '@/ui/components';

/** New event. Optional params: start (ISO), duplicateOf (JSON draft from the detail screen). */
export default function NewEvent() {
  const prefs = useApp((s) => s.prefs)!;
  const { start, draft } = useLocalSearchParams<{ start?: string; draft?: string }>();
  const initial = useMemo<EventDraft>(() => {
    if (draft) return { ...(JSON.parse(draft) as EventDraft), source: 'manual' };
    const s = start ? normalizeIso(start) : toUtcIso(DateTime.now().setZone(prefs.timeZone).plus({ hours: 1 }).startOf('hour'));
    return {
      title: '', startAt: s, endAt: addMinutes(s, prefs.defaultDurationMinutes), timeZone: prefs.timeZone, priority: 'medium',
      reminders: prefs.defaultReminders, recurrence: null, source: 'manual', categoryId: null,
    };
  }, [start, draft, prefs]);
  return (
    <Screen edges={['bottom']}>
      <EventForm initial={initial} submitLabel="Add event" onSaved={(e) => router.replace({ pathname: '/event/[id]', params: { id: e.id } })} />
    </Screen>
  );
}
