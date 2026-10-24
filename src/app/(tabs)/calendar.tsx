import { router, useLocalSearchParams } from 'expo-router';
import { DateTime } from 'luxon';
import { useEffect, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { AgendaList, MonthGrid, TimelineView, useSwipe } from '@/features/calendar-views';
import { EventCard } from '@/features/event-ui';
import { addMinutes, toUtcIso } from '@/domain/time';
import type { BusyBlock, CalendarEvent } from '@/domain/types';
import { deviceBusy } from '@/services/device-calendar';
import { useApp, useEvents, useQuery } from '@/state/app-store';
import { Chip, EmptyState, Field, IconButton, Segmented, Text } from '@/ui/components';
import { space, useTheme } from '@/ui/theme';

type Mode = 'day' | '3day' | 'week' | 'month' | 'agenda';

export default function CalendarScreen() {
  const { c } = useTheme();
  const prefs = useApp((s) => s.prefs)!;
  const categories = useApp((s) => s.categories);
  const zone = prefs.timeZone;
  const [mode, setMode] = useState<Mode>('3day');
  const [anchor, setAnchor] = useState<DateTime>(() => DateTime.now().setZone(zone).startOf('day'));
  // ?date=YYYY-MM-DD (from the Today week strip) jumps to that day, also when the tab is already open.
  const { date, at } = useLocalSearchParams<{ date?: string; at?: string }>();
  const request = date ? `${date}|${at ?? ''}` : undefined;
  const [seenRequest, setSeenRequest] = useState<string | undefined>(undefined);
  if (request !== seenRequest) {
    setSeenRequest(request);
    const d = date ? DateTime.fromISO(date, { zone }) : null;
    if (d?.isValid) {
      setAnchor(d.startOf('day'));
      setMode('day');
    }
  }
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState('');
  const [catFilter, setCatFilter] = useState<string | null>(null);

  const span = mode === 'day' ? 1 : mode === '3day' ? 3 : 7;
  const start = mode === 'week' ? anchor.startOf('week') : mode === 'month' ? anchor.startOf('month').startOf('week') : anchor;
  const range = mode === 'month' ? { start: toUtcIso(start), end: toUtcIso(start.plus({ days: 42 })) }
    : mode === 'agenda' ? { start: toUtcIso(anchor), end: toUtcIso(anchor.plus({ days: 30 })) }
    : { start: toUtcIso(start), end: toUtcIso(start.plus({ days: span })) };
  const { events } = useEvents(range);
  const shown = catFilter ? events.filter((e) => e.categoryId === catFilter) : events;

  const showExternal = prefs.checkDeviceCalendars && mode !== 'month' && mode !== 'agenda';
  const [externalAll, setExternal] = useState<BusyBlock[]>([]);
  useEffect(() => {
    let alive = true;
    if (showExternal) deviceBusy({ start: range.start, end: range.end }).then((b) => alive && setExternal(b));
    return () => {
      alive = false;
    };
  }, [showExternal, range.start, range.end]);
  const external = showExternal ? externalAll : [];

  const results = useQuery((s) => (query.trim().length >= 2 ? s.events.search(query.trim(), { categoryId: catFilter }) : Promise.resolve([] as CalendarEvent[])), [query, catFilter], [] as CalendarEvent[]);

  const step = (dir: 1 | -1) => setAnchor((a) => (mode === 'month' ? a.plus({ months: dir }) : mode === 'week' ? a.plus({ weeks: dir }) : mode === 'agenda' ? a.plus({ days: 30 * dir }) : a.plus({ days: span * dir })));
  const swipe = useSwipe(() => step(-1), () => step(1));
  const open = (e: CalendarEvent) => router.push({ pathname: '/event/[id]', params: { id: e.id } });
  const createAt = (iso: string) => router.push({ pathname: '/event/new', params: { start: iso } });

  const title = mode === 'month' ? anchor.toFormat('LLLL yyyy') : mode === 'agenda' ? 'Next 30 days' : start.hasSame(start.plus({ days: span - 1 }), 'month') ? start.toFormat('LLLL yyyy') : `${start.toFormat('LLL')} – ${start.plus({ days: span - 1 }).toFormat('LLL yyyy')}`;
  const dayEvents = mode === 'month' ? shown.filter((e) => DateTime.fromISO(e.startAt).setZone(zone).hasSame(anchor, 'day')) : [];

  return (
    <SafeAreaView edges={['top']} style={{ flex: 1, backgroundColor: c.bg }}>
      <View style={{ paddingHorizontal: space.lg, gap: space.md, paddingBottom: space.sm }}>
        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
          <Text variant="title2" accessibilityRole="header" style={{ flex: 1 }}>{title}</Text>
          <IconButton icon="search" label="Search events" onPress={() => setSearching((v) => !v)} />
          <IconButton icon="chevron-back" label="Previous" onPress={() => step(-1)} />
          <IconButton icon="today-outline" label="Go to today" onPress={() => setAnchor(DateTime.now().setZone(zone).startOf('day'))} />
          <IconButton icon="chevron-forward" label="Next" onPress={() => step(1)} />
          <IconButton icon="add" label="New event" filled onPress={() => router.push('/event/new')} />
        </View>
        <Segmented label="Calendar view" value={mode} onChange={setMode}
          options={[{ value: 'day', label: 'Day' }, { value: '3day', label: '3 Day' }, { value: 'week', label: 'Week' }, { value: 'month', label: 'Month' }, { value: 'agenda', label: 'Agenda' }]} />
        {searching ? <Field label="Search" value={query} onChangeText={setQuery} placeholder="Title, place or description" autoFocus /> : null}
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: space.sm }}>
          <Chip label="All" selected={!catFilter} onPress={() => setCatFilter(null)} />
          {categories.map((cat) => <Chip key={cat.id} label={cat.name} color={cat.color} selected={catFilter === cat.id} onPress={() => setCatFilter(catFilter === cat.id ? null : cat.id)} />)}
        </ScrollView>
      </View>

      {searching && query.trim().length >= 2 ? (
        <ScrollView contentContainerStyle={{ padding: space.lg, gap: space.sm }}>
          {results.length ? results.map((e) => (
            <View key={e.id} style={{ gap: 2 }}>
              <Text variant="caption" muted>{DateTime.fromISO(e.startAt).setZone(zone).toFormat('ccc d LLL yyyy')}</Text>
              <EventCard event={e} zone={zone} categories={categories} onPress={() => open(e)} />
            </View>
          )) : <EmptyState icon="search" title="No matches" message="Try a different word." />}
        </ScrollView>
      ) : (
        <View style={{ flex: 1 }} {...swipe.panHandlers}>
          {mode === 'month' ? (
            <ScrollView contentContainerStyle={{ paddingHorizontal: space.lg, gap: space.md, paddingBottom: space.xxl }}>
              <MonthGrid month={anchor} zone={zone} events={shown} categories={categories} selected={anchor} onSelect={setAnchor} />
              <Text variant="callout" style={{ fontWeight: '600' }}>{anchor.toFormat('cccc d LLLL')}</Text>
              {dayEvents.length ? dayEvents.map((e) => <EventCard key={e.id} event={e} zone={zone} categories={categories} onPress={() => open(e)} />)
                : <EmptyState icon="calendar-clear-outline" title="Nothing planned" action={{ label: 'Add event', onPress: () => createAt(toUtcIso(anchor.set({ hour: 9 }))) }} />}
            </ScrollView>
          ) : mode === 'agenda' ? (
            <ScrollView contentContainerStyle={{ padding: space.lg, paddingBottom: space.xxl }}>
              {shown.length ? <AgendaList events={shown} zone={zone} categories={categories} onOpen={open} /> : <EmptyState icon="list-outline" title="Nothing in the next 30 days" />}
            </ScrollView>
          ) : (
            <TimelineView start={start} days={span} zone={zone} events={shown} external={external} categories={categories} onOpen={open}
              onCreateAt={(iso) => createAt(iso < addMinutes(new Date().toISOString(), -60) ? toUtcIso(DateTime.now().setZone(zone).plus({ hours: 1 }).startOf('hour')) : iso)} />
          )}
        </View>
      )}
    </SafeAreaView>
  );
}
