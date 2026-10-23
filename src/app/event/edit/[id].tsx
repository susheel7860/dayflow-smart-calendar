import { router, useLocalSearchParams } from 'expo-router';

import { toDraft } from '@/data/event-repository';
import type { CalendarEvent } from '@/domain/types';
import { EventForm } from '@/features/event-form';
import { useQuery } from '@/state/app-store';
import { EmptyState, Loading, Screen } from '@/ui/components';

export default function EditEvent() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const event = useQuery((s) => s.events.get(id), [id], undefined as CalendarEvent | null | undefined);
  if (event === undefined) return <Loading />;
  if (!event) return <EmptyState icon="alert-circle-outline" title="Event not found" />;
  return (
    <Screen edges={['bottom']}>
      <EventForm key={`${event.id}:${event.version}`} initial={toDraft(event)} existing={event} onSaved={() => router.back()} />
    </Screen>
  );
}
