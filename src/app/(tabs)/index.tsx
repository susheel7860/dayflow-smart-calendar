import { router } from 'expo-router';
import { DateTime } from 'luxon';
import { View } from 'react-native';

import { authConfigured } from '@/config';
import { IS_WEB_PREVIEW } from '@/data/expo-sqlite-db';
import { EventCard } from '@/features/event-ui';
import { completionStats } from '@/domain/insights';
import { isOverdue } from '@/domain/status';
import { dayBounds, formatRange, toUtcIso } from '@/domain/time';
import { actions, useApp, useEvents, useQuery } from '@/state/app-store';
import { Banner, Button, Card, EmptyState, ProgressBar, Screen, SectionHeader, Text } from '@/ui/components';
import { space, useTheme } from '@/ui/theme';
import { ask } from '@/ui/dialog';

export default function Home() {
  const { c } = useTheme();
  const prefs = useApp((s) => s.prefs)!;
  const categories = useApp((s) => s.categories);
  const sheets = useApp((s) => s.sheets);
  const syncCounts = useApp((s) => s.syncCounts);
  const zone = prefs.timeZone;
  const now = DateTime.now().setZone(zone);
  const today = dayBounds(now.toUTC().toISO()!, zone);
  const range = { start: toUtcIso(now.startOf('day').minus({ days: 7 })), end: toUtcIso(now.startOf('day').plus({ days: 4 })) };
  const { events, loading } = useEvents(range);
  const ids = events.map((e) => e.id).join(',');
  const syncByEvent = useQuery((s) => s.events.syncStatusFor(ids ? ids.split(',') : []), [ids], {});

  const todays = events.filter((e) => e.startAt < today.end && e.endAt > today.start);
  const overdue = events.filter((e) => isOverdue(e) && e.endAt < toUtcIso(now));
  const next = events.find((e) => e.status === 'planned' && e.endAt > toUtcIso(now));
  const upcoming = events.filter((e) => e.startAt >= today.end && e.status === 'planned').slice(0, 5);
  const stats = completionStats(todays);
  const open = (id: string) => router.push({ pathname: '/event/[id]', params: { id } });

  async function complete(id: string) {
    const r = await actions.complete(id);
    if (!r.ok) ask('Could not complete', r.message);
  }

  return (
    <Screen>
      <View style={{ gap: 2 }}>
        <Text variant="footnote" muted>{now.toFormat('cccc, d LLLL')}</Text>
        <Text variant="title1" accessibilityRole="header">{now.hour < 12 ? 'Good morning' : now.hour < 18 ? 'Good afternoon' : 'Good evening'}</Text>
      </View>

      {IS_WEB_PREVIEW ? (
        <Banner tone="warning" title="Browser preview" message="For looking at the UI. Data resets when you reload; voice, Google Sheets, reminders and phone calendars work in the mobile app." />
      ) : !authConfigured ? (
        <Banner tone="warning" title="Development mode" message="Sign-in is not configured in this build. Data stays in a local development profile." />
      ) : null}
      {sheets?.status === 'needs_reauth' ? (
        <Banner tone="warning" title="Google Sheets needs reconnecting" message="Completed activities are saved and will sync once you reconnect." action={{ label: 'Reconnect', onPress: () => router.push('/integrations') }} />
      ) : syncCounts.failed ? (
        <Banner tone="danger" title={`${syncCounts.failed} record${syncCounts.failed > 1 ? 's' : ''} failed to sync`} action={{ label: 'Review', onPress: () => router.push('/integrations') }} />
      ) : null}

      <View style={{ flexDirection: 'row', gap: space.md }}>
        <Button title="Quick add" icon="add" style={{ flex: 1 }} onPress={() => router.push('/event/new')} testID="quick-add" />
        <Button title="Voice" icon="mic" kind="secondary" style={{ flex: 1 }} onPress={() => router.push('/voice')} accessibilityHint="Opens the voice assistant" />
      </View>

      {next ? (
        <Card style={{ gap: space.sm }} onPress={() => open(next.id)} accessibilityLabel={`Next up: ${next.title}`}>
          <Text variant="footnote" color={c.accent} style={{ fontWeight: '600' }}>{next.startAt <= toUtcIso(now) ? 'HAPPENING NOW' : 'NEXT UP'}</Text>
          <Text variant="title3">{next.title}</Text>
          <Text variant="footnote" muted>{formatRange(next.startAt, next.endAt, zone)}{next.location ? ` · ${next.location}` : ''}</Text>
          <View style={{ flexDirection: 'row', gap: space.sm, marginTop: space.xs }}>
            {next.startAt <= toUtcIso(now) ? <Button kind="secondary" title="Start" icon="play" onPress={() => actions.setStatus(next.id, 'in_progress')} style={{ flex: 1 }} /> : null}
            <Button kind="secondary" title="Complete" icon="checkmark-done" onPress={() => complete(next.id)} style={{ flex: 1 }} />
          </View>
        </Card>
      ) : null}

      <Card style={{ gap: space.sm }}>
        <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
          <Text variant="callout" style={{ fontWeight: '600' }}>Today’s progress</Text>
          <Text variant="callout" muted>{stats.completed} of {stats.scheduled}</Text>
        </View>
        <ProgressBar value={stats.rate} label={`${stats.completed} of ${stats.scheduled} completed today`} />
      </Card>

      {overdue.length ? (
        <View style={{ gap: space.sm }}>
          <SectionHeader title="Overdue" />
          {overdue.slice(0, 5).map((e) => (
            <View key={e.id} style={{ gap: space.xs }}>
              <EventCard event={e} zone={zone} categories={categories} onPress={() => open(e.id)} sync={syncByEvent[e.id]} />
              <View style={{ flexDirection: 'row', gap: space.sm }}>
                <Button kind="ghost" title="Mark done" icon="checkmark" onPress={() => complete(e.id)} style={{ flex: 1 }} />
                <Button kind="ghost" title="Reschedule" icon="calendar" onPress={() => router.push({ pathname: '/event/edit/[id]', params: { id: e.id } })} style={{ flex: 1 }} />
              </View>
            </View>
          ))}
        </View>
      ) : null}

      <View style={{ gap: space.sm }}>
        <SectionHeader title="Today" action={{ label: 'Calendar', onPress: () => router.push('/calendar') }} />
        {!loading && !todays.length ? (
          <EmptyState icon="sunny-outline" title="A clear day" message="Nothing scheduled today. Add something or just enjoy it." action={{ label: 'Add event', onPress: () => router.push('/event/new') }} />
        ) : todays.map((e) => <EventCard key={e.id} event={e} zone={zone} categories={categories} onPress={() => open(e.id)} sync={syncByEvent[e.id]} />)}
      </View>

      {upcoming.length ? (
        <View style={{ gap: space.sm }}>
          <SectionHeader title="Coming up" />
          {upcoming.map((e) => (
            <View key={e.id} style={{ gap: 2 }}>
              <Text variant="caption" muted>{DateTime.fromISO(e.startAt).setZone(zone).toFormat('cccc d LLL')}</Text>
              <EventCard event={e} zone={zone} categories={categories} onPress={() => open(e.id)} compact />
            </View>
          ))}
        </View>
      ) : null}
    </Screen>
  );
}
