import Ionicons from '@expo/vector-icons/Ionicons';
import * as Haptics from 'expo-haptics';
import { router } from 'expo-router';
import { DateTime } from 'luxon';
import { useEffect, useState } from 'react';
import { Pressable, View } from 'react-native';

import { authConfigured } from '@/config';
import { IS_WEB_PREVIEW } from '@/data/expo-sqlite-db';
import { categoryOf, EventCard } from '@/features/event-ui';
import { completionStats } from '@/domain/insights';
import { isOverdue } from '@/domain/status';
import { dayBounds, formatRange, toUtcIso } from '@/domain/time';
import type { CalendarEvent } from '@/domain/types';
import { actions, useApp, useEvents, useQuery } from '@/state/app-store';
import { Banner, Button, EmptyState, ProgressBar, Screen, SectionHeader, Text } from '@/ui/components';
import { radius, shadow, space, useTheme } from '@/ui/theme';
import { ask } from '@/ui/dialog';

/** Re-renders every minute so countdowns and "happening now" stay current. */
function useMinuteClock(zone: string) {
  const [now, setNow] = useState(() => DateTime.now().setZone(zone));
  useEffect(() => {
    const t = setInterval(() => setNow(DateTime.now().setZone(zone)), 60_000);
    return () => clearInterval(t);
  }, [zone]);
  return now.setZone(zone);
}

export default function Home() {
  const prefs = useApp((s) => s.prefs)!;
  const categories = useApp((s) => s.categories);
  const sheets = useApp((s) => s.sheets);
  const syncCounts = useApp((s) => s.syncCounts);
  const zone = prefs.timeZone;
  const now = useMinuteClock(zone);
  const nowIso = toUtcIso(now);
  const today = dayBounds(now.toUTC().toISO()!, zone);
  const week = now.startOf('week');
  const range = {
    start: toUtcIso(DateTime.min(now.startOf('day').minus({ days: 7 }), week)),
    end: toUtcIso(DateTime.max(now.startOf('day').plus({ days: 4 }), week.plus({ days: 7 }))),
  };
  const { events, loading } = useEvents(range);
  const ids = events.map((e) => e.id).join(',');
  const syncByEvent = useQuery((s) => s.events.syncStatusFor(ids ? ids.split(',') : []), [ids], {});

  const todays = events.filter((e) => e.startAt < today.end && e.endAt > today.start);
  // Leftovers from earlier days; today's late events stay in the Today list with an Overdue badge.
  const overdue = events.filter((e) => isOverdue(e) && e.endAt <= today.start);
  const next = events.find((e) => (e.status === 'planned' || e.status === 'in_progress') && e.endAt > nowIso);
  const upcoming = events.filter((e) => e.startAt >= today.end && e.status === 'planned').slice(0, 5);
  const stats = completionStats(todays);
  const open = (id: string) => router.push({ pathname: '/event/[id]', params: { id } });

  async function complete(id: string) {
    const r = await actions.complete(id);
    if (r.ok) void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => undefined);
    else ask('Could not complete', r.message);
  }

  return (
    <Screen>
      <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: space.md }}>
        <View style={{ flex: 1, gap: 2 }}>
          <Text variant="footnote" muted>{now.toFormat('cccc, d LLLL')}</Text>
          <Text variant="title1" accessibilityRole="header">{now.hour < 12 ? 'Good morning' : now.hour < 18 ? 'Good afternoon' : 'Good evening'}</Text>
        </View>
        {stats.scheduled ? (
          <View accessible accessibilityLabel={`${stats.completed} of ${stats.scheduled} done today`} style={{ alignItems: 'flex-end', gap: 4, minWidth: 84 }}>
            <Text variant="callout" style={{ fontWeight: '700' }}>{stats.completed}/{stats.scheduled} <Text variant="footnote" muted>done</Text></Text>
            <View style={{ alignSelf: 'stretch' }}><ProgressBar value={stats.rate} label="Today’s progress" /></View>
          </View>
        ) : null}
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

      <WeekStrip week={week} today={now} events={events} zone={zone} />

      {next ? <NextUp event={next} now={now} zone={zone} color={categoryOf(categories, next.categoryId)?.color} onOpen={() => open(next.id)} onComplete={() => complete(next.id)} /> : null}

      <View style={{ flexDirection: 'row', gap: space.md }}>
        <Button title="Quick add" icon="add" style={{ flex: 1 }} onPress={() => router.push('/event/new')} testID="quick-add" />
        <Button title="Voice" icon="mic" kind="secondary" style={{ flex: 1 }} onPress={() => router.push('/voice')} accessibilityHint="Opens the voice assistant" />
      </View>

      {overdue.length ? (
        <View style={{ gap: space.sm }}>
          <SectionHeader title="Overdue" />
          {overdue.slice(0, 5).map((e) => (
            <View key={e.id} style={{ gap: space.xs }}>
              <EventCard event={e} zone={zone} categories={categories} onPress={() => open(e.id)} onComplete={() => complete(e.id)} sync={syncByEvent[e.id]} />
              <Button kind="ghost" title="Reschedule" icon="calendar" onPress={() => router.push({ pathname: '/event/edit/[id]', params: { id: e.id } })} />
            </View>
          ))}
        </View>
      ) : null}

      <View style={{ gap: space.sm }}>
        <SectionHeader title="Today" action={{ label: 'Calendar', onPress: () => router.push('/calendar') }} />
        {!loading && !todays.length ? (
          <EmptyState icon="sunny-outline" title="A clear day" message="Nothing scheduled today. Add something or just enjoy it." action={{ label: 'Add event', onPress: () => router.push('/event/new') }} />
        ) : todays.map((e) => <EventCard key={e.id} event={e} zone={zone} categories={categories} onPress={() => open(e.id)} onComplete={() => complete(e.id)} sync={syncByEvent[e.id]} />)}
      </View>

      {upcoming.length ? (
        <View style={{ gap: space.sm }}>
          <SectionHeader title="Coming up" />
          {upcoming.map((e) => (
            <View key={e.id} style={{ gap: 4 }}>
              <Text variant="caption" muted style={{ fontWeight: '600', textTransform: 'uppercase', letterSpacing: 0.5 }}>{DateTime.fromISO(e.startAt).setZone(zone).toFormat('cccc d LLL')}</Text>
              <EventCard event={e} zone={zone} categories={categories} onPress={() => open(e.id)} compact />
            </View>
          ))}
        </View>
      ) : null}
    </Screen>
  );
}

/** Monday–Sunday of the current week; dots mark days with plans. Tapping a day opens it in the calendar. */
function WeekStrip({ week, today, events, zone }: { week: DateTime; today: DateTime; events: CalendarEvent[]; zone: string }) {
  const { c } = useTheme();
  const days = Array.from({ length: 7 }, (_, i) => week.plus({ days: i }));
  const busy = new Set(events.filter((e) => e.status !== 'cancelled').map((e) => DateTime.fromISO(e.startAt).setZone(zone).toISODate()));
  return (
    <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
      {days.map((d) => {
        const isToday = d.hasSame(today, 'day');
        const has = busy.has(d.toISODate());
        return (
          <Pressable key={d.toISODate()} onPress={() => router.push({ pathname: '/calendar', params: { date: d.toISODate()!, at: String(Date.now()) } })}
            accessibilityRole="button" accessibilityLabel={`${d.toFormat('cccc d LLLL')}${isToday ? ', today' : ''}${has ? ', has events' : ''}`}
            style={({ pressed }) => ({ width: 44, paddingVertical: space.sm, borderRadius: radius.lg, alignItems: 'center', gap: 4, backgroundColor: isToday ? c.accent : pressed ? c.surfaceAlt : 'transparent' })}>
            <Text variant="caption" color={isToday ? c.onAccent : c.textMuted} style={{ fontWeight: '600' }}>{d.toFormat('ccccc')}</Text>
            <Text variant="callout" color={isToday ? c.onAccent : d < today.startOf('day') ? c.textMuted : c.text} style={{ fontWeight: '700' }}>{d.day}</Text>
            <View style={{ width: 5, height: 5, borderRadius: 3, backgroundColor: has ? (isToday ? c.onAccent : c.accent) : 'transparent' }} />
          </Pressable>
        );
      })}
    </View>
  );
}

function NextUp({ event, now, zone, color, onOpen, onComplete }: { event: CalendarEvent; now: DateTime; zone: string; color?: string; onOpen: () => void; onComplete: () => void }) {
  const { c } = useTheme();
  const start = DateTime.fromISO(event.startAt);
  const end = DateTime.fromISO(event.endAt);
  const live = start <= now;
  const mins = Math.max(0, Math.round((live ? end : start).diff(now, 'minutes').minutes));
  const span = mins >= 60 * 24 ? `${Math.round(mins / 1440)} d` : mins >= 60 ? `${Math.floor(mins / 60)} h${mins % 60 ? ` ${mins % 60} min` : ''}` : `${mins} min`;
  const countdown = live ? `ends in ${span}` : mins === 0 ? 'starting now' : `in ${span}`;
  const elapsed = live ? Math.min(1, now.diff(start).as('milliseconds') / Math.max(1, end.diff(start).as('milliseconds'))) : 0;
  const tint = color ?? c.accent;
  return (
    <Pressable onPress={onOpen} accessibilityRole="button" accessibilityLabel={`${live ? 'Happening now' : 'Next up'}: ${event.title}, ${countdown}`}
      style={({ pressed }) => [{ borderRadius: radius.xl, padding: space.lg, gap: space.sm, backgroundColor: c.surface, borderWidth: 1, borderColor: c.border, overflow: 'hidden', opacity: pressed ? 0.9 : 1 }, shadow(c)]}>
      <View style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: 6, backgroundColor: tint }} />
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: live ? c.successSoft : c.accentSoft, borderRadius: radius.pill, paddingHorizontal: 10, paddingVertical: 4 }}>
          {live ? <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: c.success }} /> : <Ionicons name="time-outline" size={13} color={c.accent} />}
          <Text variant="caption" color={live ? c.success : c.accent} style={{ fontWeight: '700', letterSpacing: 0.4 }}>{live ? 'HAPPENING NOW' : 'NEXT UP'}</Text>
        </View>
        <Text variant="footnote" muted style={{ marginLeft: 'auto', fontWeight: '600' }}>{countdown}</Text>
      </View>
      <Text variant="title2" numberOfLines={2}>{event.title}</Text>
      <Text variant="footnote" muted>{formatRange(event.startAt, event.endAt, zone)}{event.location ? ` · ${event.location}` : ''}</Text>
      {live ? <ProgressBar value={elapsed} label={`${Math.round(elapsed * 100)}% of the time has passed`} /> : null}
      <View style={{ flexDirection: 'row', gap: space.sm, marginTop: space.xs }}>
        {live && event.status === 'planned' ? <Button kind="secondary" title="Start" icon="play" onPress={() => actions.setStatus(event.id, 'in_progress')} style={{ flex: 1 }} /> : null}
        <Button kind={live ? 'primary' : 'secondary'} title="Complete" icon="checkmark-done" onPress={onComplete} style={{ flex: 1 }} />
      </View>
    </Pressable>
  );
}
