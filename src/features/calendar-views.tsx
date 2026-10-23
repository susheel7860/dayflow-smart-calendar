import { DateTime } from 'luxon';
import { useEffect, useMemo, useRef, useState } from 'react';
import { PanResponder, Pressable, ScrollView, View, type ScrollViewInstance } from 'react-native';

import { overlaps } from '../domain/conflicts';
import { clipToDay, formatTime, toUtcIso } from '../domain/time';
import type { BusyBlock, CalendarEvent, Category } from '../domain/types';
import { Text } from '../ui/components';
import { radius, space, useTheme } from '../ui/theme';
import { categoryOf, EventCard } from './event-ui';

const HOUR = 56;

/** Horizontal swipe → previous/next period. */
export function useSwipe(onPrev: () => void, onNext: () => void) {
  // Callbacks are memoized by the React Compiler, so this only rebuilds after the period changes.
  return useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponder: (_, g) => Math.abs(g.dx) > 24 && Math.abs(g.dx) > Math.abs(g.dy) * 2,
    onPanResponderRelease: (_, g) => {
      if (g.dx > 60) onPrev();
      else if (g.dx < -60) onNext();
    },
  }), [onPrev, onNext]);
}

function useNow(intervalMs = 60_000) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}

export function TimelineView({ start, days, zone, events, external, categories, onOpen, onCreateAt }: {
  start: DateTime; days: number; zone: string; events: CalendarEvent[]; external: BusyBlock[]; categories: Category[];
  onOpen: (e: CalendarEvent) => void; onCreateAt: (iso: string) => void;
}) {
  const { c } = useTheme();
  const now = useNow();
  const scroll = useRef<ScrollViewInstance>(null);
  const columns = useMemo(() => Array.from({ length: days }, (_, i) => start.plus({ days: i })), [start, days]);
  const blocking = events.filter((e) => e.status !== 'cancelled');

  useEffect(() => {
    const hour = DateTime.now().setZone(zone).hour;
    setTimeout(() => scroll.current?.scrollTo({ y: Math.max(0, (hour - 1.5) * HOUR), animated: false }), 0);
  }, [zone, start]);

  return (
    <View style={{ flex: 1 }}>
      <View style={{ flexDirection: 'row', paddingLeft: 48, borderBottomWidth: 1, borderColor: c.border }}>
        {columns.map((d) => {
          const today = d.hasSame(DateTime.now().setZone(zone), 'day');
          return (
            <View key={d.toISODate()} style={{ flex: 1, alignItems: 'center', paddingVertical: space.sm }}>
              <Text variant="caption" muted>{d.toFormat('ccc')}</Text>
              <View style={{ width: 30, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center', backgroundColor: today ? c.accent : 'transparent' }}>
                <Text variant="callout" color={today ? c.onAccent : c.text} style={{ fontWeight: '600' }}>{d.day}</Text>
              </View>
            </View>
          );
        })}
      </View>
      <ScrollView ref={scroll} contentContainerStyle={{ height: HOUR * 24 + space.lg }}>
        <View style={{ flexDirection: 'row', height: HOUR * 24 }}>
          <View style={{ width: 48 }}>
            {Array.from({ length: 24 }, (_, h) => (
              <Text key={h} variant="caption" muted style={{ position: 'absolute', top: h * HOUR - 7, right: 6 }}>
                {h === 0 ? '' : DateTime.fromObject({ hour: h }).toFormat('h a')}
              </Text>
            ))}
          </View>
          {columns.map((d) => {
            const dayStart = toUtcIso(d.startOf('day'));
            const isToday = d.hasSame(DateTime.now().setZone(zone), 'day');
            const nowMin = DateTime.fromJSDate(now).setZone(zone).diff(d.startOf('day'), 'minutes').minutes;
            return (
              <Pressable key={d.toISODate()} accessibilityLabel={`${d.toFormat('cccc d LLLL')}, tap an empty hour to add an event`}
                onPress={(e) => onCreateAt(toUtcIso(d.startOf('day').plus({ minutes: Math.floor(e.nativeEvent.locationY / HOUR) * 60 })))}
                style={{ flex: 1, borderLeftWidth: 1, borderColor: c.border }}>
                {Array.from({ length: 24 }, (_, h) => <View key={h} style={{ position: 'absolute', top: h * HOUR, left: 0, right: 0, height: 1, backgroundColor: c.border, opacity: 0.6 }} />)}
                {external.map((b) => {
                  const clip = clipToDay(b, dayStart, zone);
                  if (!clip) return null;
                  return (
                    <View key={b.id} accessibilityLabel={`Busy in phone calendar: ${b.title}`} style={{ position: 'absolute', left: 2, right: 2, top: (clip.startMin / 60) * HOUR, height: Math.max(14, ((clip.endMin - clip.startMin) / 60) * HOUR),
                      borderRadius: radius.sm, borderWidth: 1, borderStyle: 'dashed', borderColor: c.textMuted, backgroundColor: c.surfaceAlt, padding: 2 }}>
                      <Text variant="caption" muted numberOfLines={1}>{b.title}</Text>
                    </View>
                  );
                })}
                {events.map((e) => {
                  const clip = clipToDay({ start: e.startAt, end: e.endAt }, dayStart, zone);
                  if (!clip) return null;
                  const cat = categoryOf(categories, e.categoryId);
                  const clash = e.status !== 'cancelled' && (external.some((b) => overlaps({ start: e.startAt, end: e.endAt }, b)) || blocking.some((o) => o.id !== e.id && overlaps({ start: e.startAt, end: e.endAt }, { start: o.startAt, end: o.endAt })));
                  const height = Math.max(20, ((clip.endMin - clip.startMin) / 60) * HOUR - 2);
                  return (
                    <Pressable key={e.id} onPress={() => onOpen(e)} accessibilityRole="button"
                      accessibilityLabel={`${e.title}, ${formatTime(e.startAt, zone)} to ${formatTime(e.endAt, zone)}${clash ? ', overlaps another event' : ''}`}
                      style={{ position: 'absolute', left: 3, right: 3, top: (clip.startMin / 60) * HOUR + 1, height, borderRadius: radius.sm, padding: 4, overflow: 'hidden',
                        backgroundColor: (cat?.color ?? c.accent) + (e.status === 'completed' || e.status === 'cancelled' ? '33' : '26'),
                        borderLeftWidth: 3, borderLeftColor: cat?.color ?? c.accent, borderWidth: clash ? 1.5 : 0, borderColor: clash ? c.danger : 'transparent', opacity: e.status === 'cancelled' ? 0.5 : 1 }}>
                      <Text variant="caption" numberOfLines={height > 34 ? 2 : 1} style={{ fontWeight: '600', textDecorationLine: e.status === 'completed' ? 'line-through' : 'none' }}>{e.title}</Text>
                      {height > 40 && days < 7 ? <Text variant="caption" muted numberOfLines={1}>{formatTime(e.startAt, zone)}</Text> : null}
                    </Pressable>
                  );
                })}
                {isToday && nowMin >= 0 && nowMin <= 1440 ? (
                  <View accessibilityLabel="Current time" style={{ position: 'absolute', top: (nowMin / 60) * HOUR, left: -4, right: 0, flexDirection: 'row', alignItems: 'center' }}>
                    <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: c.nowLine }} />
                    <View style={{ flex: 1, height: 2, backgroundColor: c.nowLine }} />
                  </View>
                ) : null}
              </Pressable>
            );
          })}
        </View>
      </ScrollView>
    </View>
  );
}

export function MonthGrid({ month, zone, events, categories, selected, onSelect }: {
  month: DateTime; zone: string; events: CalendarEvent[]; categories: Category[]; selected: DateTime; onSelect: (d: DateTime) => void;
}) {
  const { c } = useTheme();
  const first = month.startOf('month').startOf('week');
  const cells = Array.from({ length: 42 }, (_, i) => first.plus({ days: i }));
  const byDay = useMemo(() => {
    const m = new Map<string, CalendarEvent[]>();
    for (const e of events) {
      if (e.status === 'cancelled') continue;
      const k = DateTime.fromISO(e.startAt).setZone(zone).toISODate()!;
      m.set(k, [...(m.get(k) ?? []), e]);
    }
    return m;
  }, [events, zone]);
  const today = DateTime.now().setZone(zone);
  return (
    <View>
      <View style={{ flexDirection: 'row' }}>
        {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => (
          <Text key={d} variant="caption" muted style={{ flex: 1, textAlign: 'center', paddingVertical: 6 }}>{d}</Text>
        ))}
      </View>
      {Array.from({ length: 6 }, (_, w) => (
        <View key={w} style={{ flexDirection: 'row' }}>
          {cells.slice(w * 7, w * 7 + 7).map((d) => {
            const list = byDay.get(d.toISODate()!) ?? [];
            const inMonth = d.month === month.month;
            const isSel = d.hasSame(selected, 'day');
            const isToday = d.hasSame(today, 'day');
            return (
              <Pressable key={d.toISODate()} onPress={() => onSelect(d)} accessibilityRole="button" accessibilityState={{ selected: isSel }}
                accessibilityLabel={`${d.toFormat('cccc d LLLL')}, ${list.length} events`}
                style={{ flex: 1, height: 56, alignItems: 'center', paddingTop: 6, gap: 4 }}>
                <View style={{ width: 30, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center', backgroundColor: isSel ? c.accent : isToday ? c.accentSoft : 'transparent' }}>
                  <Text variant="footnote" color={isSel ? c.onAccent : inMonth ? c.text : c.textMuted} style={{ fontWeight: isToday ? '700' : '400' }}>{d.day}</Text>
                </View>
                <View style={{ flexDirection: 'row', gap: 2 }}>
                  {list.slice(0, 4).map((e) => <View key={e.id} style={{ width: 5, height: 5, borderRadius: 3, backgroundColor: categoryOf(categories, e.categoryId)?.color ?? c.accent }} />)}
                </View>
              </Pressable>
            );
          })}
        </View>
      ))}
    </View>
  );
}

export function AgendaList({ events, zone, categories, onOpen }: { events: CalendarEvent[]; zone: string; categories: Category[]; onOpen: (e: CalendarEvent) => void }) {
  const groups = useMemo(() => {
    const m = new Map<string, CalendarEvent[]>();
    for (const e of events) {
      const k = DateTime.fromISO(e.startAt).setZone(zone).toISODate()!;
      m.set(k, [...(m.get(k) ?? []), e]);
    }
    return [...m.entries()];
  }, [events, zone]);
  return (
    <View style={{ gap: space.lg }}>
      {groups.map(([day, list]) => (
        <View key={day} style={{ gap: space.sm }}>
          <Text variant="footnote" muted accessibilityRole="header" style={{ fontWeight: '600' }}>{DateTime.fromISO(day, { zone }).toFormat('cccc, d LLLL')}</Text>
          {list.map((e) => <EventCard key={e.id} event={e} zone={zone} categories={categories} onPress={() => onOpen(e)} />)}
        </View>
      ))}
    </View>
  );
}
