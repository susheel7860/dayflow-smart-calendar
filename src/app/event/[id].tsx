import { Stack, router, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { View } from 'react-native';

import { toDraft } from '@/data/event-repository';
import { StatusBadge, SyncBadge, categoryOf } from '@/features/event-ui';
import { describeRule } from '@/domain/recurrence';
import { formatDuration, formatRange, minutesBetween, toZoned } from '@/domain/time';
import type { CalendarEvent } from '@/domain/types';
import { actions, useApp, useQuery } from '@/state/app-store';
import { Banner, Button, Card, Divider, EmptyState, Field, ListRow, Loading, Screen, Text } from '@/ui/components';
import { space, useTheme } from '@/ui/theme';
import { ask } from '@/ui/dialog';

export default function EventDetail() {
  const { c } = useTheme();
  const { id } = useLocalSearchParams<{ id: string }>();
  const zone = useApp((s) => s.prefs!.timeZone);
  const categories = useApp((s) => s.categories);
  const event = useQuery((s) => s.events.get(id), [id], undefined as CalendarEvent | null | undefined);
  const sync = useQuery((s) => s.events.syncStatusFor([id]).then((m) => m[id] ?? null), [id], null);
  const skipped = useQuery((s) => (event?.seriesId ? s.events.skippedOccurrences(event.seriesId) : Promise.resolve([])), [event?.seriesId], []);
  const [completing, setCompleting] = useState(false);
  const [actual, setActual] = useState('');
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<string | null>(null);

  if (event === undefined) return <Loading />;
  if (!event) return <EmptyState icon="alert-circle-outline" title="This event no longer exists" action={{ label: 'Go back', onPress: () => router.back() }} />;
  const cat = categoryOf(categories, event.categoryId);
  const s = event.status;

  async function run(p: Promise<{ ok: boolean; message?: string }>) {
    setError(null);
    const r = await p;
    if (!r.ok) setError((r as { message: string }).message);
    return r.ok;
  }

  async function complete() {
    const mins = actual.trim() ? Number(actual.replace(/\D/g, '')) : null;
    if (await run(actions.complete(event!.id, { actualDurationMinutes: mins, notes: notes.trim() || null }))) setCompleting(false);
  }

  function remove() {
    const doDelete = (scope: 'occurrence' | 'series') => run(actions.remove(event!.id, scope)).then((ok) => ok && router.back());
    if (event!.seriesId) {
      ask('Delete recurring event', 'Delete only this occurrence, or the whole series? Completed occurrences are kept in your history.', [
        { text: 'Cancel', style: 'cancel' },
        { text: 'This event', style: 'destructive', onPress: () => doDelete('occurrence') },
        { text: 'Whole series', style: 'destructive', onPress: () => doDelete('series') },
      ]);
    } else {
      ask(`Delete “${event!.title}”?`, 'This cannot be undone.', [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Delete', style: 'destructive', onPress: () => doDelete('occurrence') },
      ]);
    }
  }

  return (
    <Screen edges={['bottom']}>
      <Stack.Screen options={{ title: '', headerRight: () => (s !== 'cancelled' ? <Button kind="ghost" title="Edit" onPress={() => router.push({ pathname: '/event/edit/[id]', params: { id: event.id } })} /> : null) }} />
      <View style={{ gap: space.sm }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
          {cat ? <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: cat.color }} /> : null}
          <Text variant="footnote" muted>{cat?.name ?? 'No category'} · {event.priority} priority</Text>
        </View>
        <Text variant="title2" accessibilityRole="header">{event.title}</Text>
        <Text muted>{formatRange(event.startAt, event.endAt, zone)} · {formatDuration(minutesBetween(event.startAt, event.endAt))}</Text>
        {event.timeZone !== zone ? <Text variant="caption" muted>Scheduled in {event.timeZone}</Text> : null}
        <View style={{ flexDirection: 'row', gap: space.md, alignItems: 'center' }}>
          <StatusBadge event={event} />
          <SyncBadge job={sync} />
        </View>
      </View>

      {error ? <Banner tone="danger" title={error} /> : null}
      {sync?.status === 'failed' ? <Banner tone="danger" title="Spreadsheet sync failed" message={sync.last_error ?? undefined} action={{ label: 'Retry', onPress: () => actions.retrySync() }} /> : null}

      {s === 'completed' ? (
        <Card style={{ gap: 4 }}>
          <Text variant="callout" style={{ fontWeight: '600' }}>Completed {toZoned(event.completedAt!, zone).toFormat('ccc d LLL, h:mm a')}</Text>
          {event.actualDurationMinutes != null ? <Text variant="footnote" muted>Actual time: {formatDuration(event.actualDurationMinutes)}</Text> : null}
          {event.completionNotes ? <Text variant="footnote">{event.completionNotes}</Text> : null}
        </Card>
      ) : null}

      {completing ? (
        <Card style={{ gap: space.md }}>
          <Field label="Actual minutes (optional)" keyboardType="number-pad" value={actual} onChangeText={setActual} placeholder={String(minutesBetween(event.startAt, event.endAt))} />
          <Field label="Completion notes (optional)" value={notes} onChangeText={setNotes} multiline maxLength={4000} />
          <View style={{ flexDirection: 'row', gap: space.sm }}>
            <Button kind="ghost" title="Cancel" onPress={() => setCompleting(false)} style={{ flex: 1 }} />
            <Button title="Mark complete" icon="checkmark-done" onPress={complete} style={{ flex: 1 }} testID="confirm-complete" />
          </View>
        </Card>
      ) : (
        <View style={{ gap: space.sm }}>
          {s === 'planned' || s === 'in_progress' || s === 'missed' ? <Button title="Complete" icon="checkmark-done" onPress={() => setCompleting(true)} testID="complete" /> : null}
          {s === 'planned' ? <Button kind="secondary" title="Start now" icon="play" onPress={() => run(actions.setStatus(event.id, 'in_progress'))} /> : null}
          {s === 'in_progress' ? <Button kind="secondary" title="Pause (back to planned)" icon="pause" onPress={() => run(actions.setStatus(event.id, 'planned'))} /> : null}
          {s === 'completed' ? <Button kind="secondary" title="Undo completion" icon="arrow-undo" onPress={() => run(actions.setStatus(event.id, 'planned'))} /> : null}
          {s === 'cancelled' ? <Button kind="secondary" title="Restore" icon="refresh" onPress={() => run(actions.setStatus(event.id, 'planned'))} /> : null}
          {s === 'missed' ? <Button kind="secondary" title="Reschedule" icon="calendar" onPress={() => router.push({ pathname: '/event/edit/[id]', params: { id: event.id } })} /> : null}
        </View>
      )}

      <Card style={{ gap: space.xs }}>
        {event.recurrence ? <ListRow icon="repeat" title={describeRule(event.recurrence)} subtitle={event.isException ? 'This occurrence was changed individually' : undefined} /> : null}
        {event.location ? <ListRow icon="location-outline" title={event.location} /> : null}
        {event.reminders.length ? <ListRow icon="notifications-outline" title={event.reminders.map((m) => (m ? `${m} min before` : 'At start')).join(', ')} /> : null}
        {event.description ? <ListRow icon="document-text-outline" title={event.description} /> : null}
        {event.notes ? <ListRow icon="create-outline" title={event.notes} subtitle="Notes" /> : null}
        <ListRow icon="information-circle-outline" title={`Created ${event.source === 'voice' ? 'by voice' : event.source === 'import' ? 'by import' : 'manually'}`} subtitle={event.rescheduleCount ? `Rescheduled ${event.rescheduleCount}×` : undefined} />
      </Card>

      {skipped.length ? (
        <Banner tone="warning" title={`${skipped.length} future occurrence${skipped.length > 1 ? 's' : ''} skipped`} message={`Not added because of clashes: ${skipped.slice(0, 3).map((x) => toZoned(x.original_start, zone).toFormat('d LLL')).join(', ')}${skipped.length > 3 ? '…' : ''}`} />
      ) : null}

      <Divider />
      <View style={{ gap: space.sm }}>
        <Button kind="ghost" title="Duplicate" icon="copy-outline" onPress={() => router.push({ pathname: '/event/new', params: { draft: JSON.stringify({ ...toDraft(event), recurrence: null }) } })} />
        {s !== 'cancelled' && s !== 'completed' ? <Button kind="ghost" title="Cancel event" icon="close-circle-outline" onPress={() => run(actions.setStatus(event.id, 'cancelled'))} /> : null}
        <Button kind="danger" title="Delete" icon="trash-outline" onPress={remove} />
      </View>
      <Text variant="caption" muted style={{ color: c.textMuted }}>Scheduled time is kept separately from the actual completion time.</Text>
    </Screen>
  );
}
