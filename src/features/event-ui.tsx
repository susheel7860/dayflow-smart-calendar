import DateTimePicker, { type DateTimePickerEvent } from '@react-native-community/datetimepicker';
import Ionicons from '@expo/vector-icons/Ionicons';
import { DateTime } from 'luxon';
import { useState } from 'react';
import { Platform, Pressable, View } from 'react-native';

import type { SyncJobRow } from '../data/event-repository';
import { isOverdue, STATUS_LABEL } from '../domain/status';
import { formatDuration, formatRange, formatTime, minutesBetween, toUtcIso, toZoned } from '../domain/time';
import type { CalendarEvent, Category, ConflictInfo, TimeRange } from '../domain/types';
import { Chip, Text } from '../ui/components';
import { radius, space, useTheme } from '../ui/theme';

export function categoryOf(categories: Category[], id?: string | null) {
  return categories.find((c) => c.id === id) ?? null;
}

export function StatusBadge({ event }: { event: CalendarEvent }) {
  const { c } = useTheme();
  const overdue = isOverdue(event);
  const label = overdue ? 'Overdue' : STATUS_LABEL[event.status];
  const tone = overdue || event.status === 'missed' ? [c.warningSoft, c.warning] : event.status === 'completed' ? [c.successSoft, c.success] : event.status === 'cancelled' ? [c.surfaceAlt, c.textMuted] : event.status === 'in_progress' ? [c.accentSoft, c.accent] : null;
  if (!tone) return null;
  return (
    <View style={{ backgroundColor: tone[0], borderRadius: radius.pill, paddingHorizontal: 8, paddingVertical: 2 }}>
      <Text variant="caption" color={tone[1]} style={{ fontWeight: '600' }}>{label}</Text>
    </View>
  );
}

export function SyncBadge({ job }: { job?: SyncJobRow | null }) {
  const { c } = useTheme();
  if (!job) return null;
  const map = {
    synced: ['cloud-done-outline', c.success, 'In sheet'],
    pending: ['cloud-upload-outline', c.textMuted, 'Sheet pending'],
    syncing: ['sync-outline', c.accent, 'Syncing'],
    failed: ['cloud-offline-outline', c.danger, 'Sheet sync failed'],
  } as const;
  const [icon, color, label] = map[job.status];
  return (
    <View accessibilityLabel={label} style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
      <Ionicons name={icon} size={14} color={color} />
      <Text variant="caption" color={color}>{label}</Text>
    </View>
  );
}

export function EventCard({ event, categories, zone, onPress, onComplete, sync, compact }: {
  event: CalendarEvent; categories: Category[]; zone: string; onPress?: () => void; sync?: SyncJobRow | null; compact?: boolean;
  /** Shows a one-tap complete button for events that can still be completed. */
  onComplete?: () => void;
}) {
  const { c } = useTheme();
  const cat = categoryOf(categories, event.categoryId);
  const done = event.status === 'completed';
  const color = cat?.color ?? c.accent;
  const start = toZoned(event.startAt, zone);
  const completable = !!onComplete && (event.status === 'planned' || event.status === 'in_progress' || event.status === 'missed');
  return (
    <Pressable onPress={onPress} accessibilityRole="button"
      accessibilityLabel={`${event.title}, ${formatRange(event.startAt, event.endAt, zone)}, ${STATUS_LABEL[event.status]}${cat ? `, ${cat.name}` : ''}`}
      style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: space.md, backgroundColor: c.surface, borderRadius: radius.lg, borderWidth: 1, borderColor: c.border, paddingVertical: space.md, paddingLeft: space.md, paddingRight: completable ? space.sm : space.md, opacity: pressed ? 0.8 : event.status === 'cancelled' ? 0.55 : 1 })}>
      <View style={{ width: 54, alignItems: 'flex-start' }}>
        <Text variant="callout" numberOfLines={1} style={{ fontWeight: '700', fontVariant: ['tabular-nums'] }}>{start.toFormat('h:mm')}</Text>
        <Text variant="caption" muted>{start.toFormat('a')}</Text>
      </View>
      <View style={{ width: 4, alignSelf: 'stretch', borderRadius: 2, backgroundColor: done ? c.success : color, opacity: event.status === 'planned' || event.status === 'in_progress' ? 1 : 0.5 }} />
      <View style={{ flex: 1, gap: 2 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
          <Text variant="callout" numberOfLines={1} style={{ flex: 1, fontWeight: '600', textDecorationLine: done || event.status === 'cancelled' ? 'line-through' : 'none' }}>{event.title}</Text>
          {event.priority === 'high' ? <Ionicons name="flag" size={14} color={c.danger} accessibilityLabel="High priority" /> : null}
          {event.recurrence ? <Ionicons name="repeat" size={14} color={c.textMuted} accessibilityLabel="Repeats" /> : null}
        </View>
        <Text variant="footnote" muted numberOfLines={1}>
          until {formatTime(event.endAt, zone)} · {formatDuration(minutesBetween(event.startAt, event.endAt))}{cat ? ` · ${cat.name}` : ''}{!compact && event.location ? ` · ${event.location}` : ''}
        </Text>
        <View style={{ flexDirection: 'row', gap: space.sm, alignItems: 'center', marginTop: 2 }}>
          <StatusBadge event={event} />
          <SyncBadge job={sync} />
        </View>
      </View>
      {completable ? (
        <Pressable onPress={onComplete} hitSlop={8} accessibilityRole="button" accessibilityLabel={`Mark ${event.title} as completed`}
          style={({ pressed }) => ({ width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: pressed ? c.successSoft : 'transparent' })}>
          <View style={{ width: 26, height: 26, borderRadius: 13, borderWidth: 2, borderColor: color, alignItems: 'center', justifyContent: 'center' }}>
            <Ionicons name="checkmark" size={16} color={color} style={{ opacity: 0.35 }} />
          </View>
        </Pressable>
      ) : done ? <Ionicons name="checkmark-circle" size={26} color={c.success} style={{ marginRight: space.sm }} accessibilityLabel="Completed" /> : null}
    </Pressable>
  );
}

export function ConflictPanel({ conflicts, suggestions, zone, onPick, message }: {
  conflicts: ConflictInfo[]; suggestions: TimeRange[]; zone: string; onPick: (slot: TimeRange) => void; message?: string;
}) {
  const { c } = useTheme();
  const unique = [...new Map(conflicts.map((x) => [`${x.id}|${x.occurrenceStart ?? ''}`, x])).values()].slice(0, 5);
  return (
    <View accessibilityRole="alert" accessibilityLiveRegion="assertive" style={{ backgroundColor: c.dangerSoft, borderRadius: radius.md, padding: space.md, gap: space.sm }}>
      <View style={{ flexDirection: 'row', gap: space.sm, alignItems: 'center' }}>
        <Ionicons name="alert-circle" size={20} color={c.danger} />
        <Text variant="callout" style={{ fontWeight: '600', flex: 1 }}>{message ?? 'This time is already taken'}</Text>
      </View>
      {unique.map((x) => (
        <Text key={`${x.id}${x.occurrenceStart ?? ''}`} variant="footnote">
          • {x.title} — {formatRange(x.start, x.end, zone)}{x.origin === 'external' ? ' (phone calendar)' : ''}
        </Text>
      ))}
      {conflicts.length > unique.length ? <Text variant="footnote" muted>…and more</Text> : null}
      {suggestions.length ? (
        <>
          <Text variant="footnote" muted>Free times nearby:</Text>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
            {suggestions.map((s) => (
              <Chip key={s.start} icon="time-outline" label={formatRange(s.start, s.end, zone)} onPress={() => onPick(s)} />
            ))}
          </View>
        </>
      ) : <Text variant="footnote" muted>No free slot found nearby. Try another day or shorten the event.</Text>}
    </View>
  );
}

/** Date + time selector bound to a UTC ISO value interpreted in `zone`. */
export function DateTimeField({ label, value, zone, onChange, mode = 'datetime', error }: {
  label: string; value: string; zone: string; onChange: (iso: string) => void; mode?: 'datetime' | 'date' | 'time'; error?: string;
}) {
  const { c, dark } = useTheme();
  const [open, setOpen] = useState<null | 'date' | 'time'>(null);
  const local = toZoned(value, zone);
  // The picker works in device-local time; convert through wall-clock fields to stay in `zone`.
  const asDeviceDate = new Date(local.year, local.month - 1, local.day, local.hour, local.minute);
  const handle = (e: DateTimePickerEvent, d?: Date) => {
    if (Platform.OS === 'android') setOpen(null);
    if (e.type !== 'set' || !d) return;
    const next = DateTime.fromObject(
      open === 'date'
        ? { year: d.getFullYear(), month: d.getMonth() + 1, day: d.getDate(), hour: local.hour, minute: local.minute }
        : { year: local.year, month: local.month, day: local.day, hour: d.getHours(), minute: d.getMinutes() },
      { zone },
    );
    onChange(toUtcIso(next));
  };
  const box = { minHeight: 48, flex: 1, borderRadius: radius.md, borderWidth: 1, borderColor: error ? c.danger : c.border, backgroundColor: c.surface, paddingHorizontal: space.md, justifyContent: 'center' as const };
  if (Platform.OS === 'web') {
    // Browser preview: the native picker has no web implementation, so use HTML inputs.
    const setPart = (part: 'date' | 'time', v: string) => {
      if (!v) return;
      const [a, b, d] = v.split(/[-:]/).map(Number);
      const next = part === 'date' ? local.set({ year: a, month: b, day: d }) : local.set({ hour: a, minute: b });
      if (next.isValid) onChange(toUtcIso(next));
    };
    const inputStyle = { flex: 1, minHeight: 48, borderRadius: radius.md, border: `1px solid ${error ? c.danger : c.border}`, background: c.surface, color: c.text, padding: '0 12px', fontSize: 16, colorScheme: dark ? 'dark' : 'light' };
    return (
      <View style={{ gap: 6 }}>
        <Text variant="footnote" muted>{label}</Text>
        <View style={{ flexDirection: 'row', gap: space.sm }}>
          {mode !== 'time' ? <input aria-label={`${label} date`} type="date" value={local.toISODate()!} onChange={(e) => setPart('date', e.target.value)} style={inputStyle} /> : null}
          {mode !== 'date' ? <input aria-label={`${label} time`} type="time" step={300} value={local.toFormat('HH:mm')} onChange={(e) => setPart('time', e.target.value)} style={inputStyle} /> : null}
        </View>
        {error ? <Text variant="caption" color={c.danger}>{error}</Text> : null}
      </View>
    );
  }
  return (
    <View style={{ gap: 6 }}>
      <Text variant="footnote" muted>{label}</Text>
      <View style={{ flexDirection: 'row', gap: space.sm }}>
        {mode !== 'time' ? (
          <Pressable style={box} onPress={() => setOpen(open === 'date' ? null : 'date')} accessibilityRole="button" accessibilityLabel={`${label} date, ${local.toFormat('cccc d LLLL yyyy')}`}>
            <Text>{local.toFormat('ccc d LLL yyyy')}</Text>
          </Pressable>
        ) : null}
        {mode !== 'date' ? (
          <Pressable style={[box, { flex: 0.7 }]} onPress={() => setOpen(open === 'time' ? null : 'time')} accessibilityRole="button" accessibilityLabel={`${label} time, ${local.toFormat('h:mm a')}`}>
            <Text>{local.toFormat('h:mm a')}</Text>
          </Pressable>
        ) : null}
      </View>
      {error ? <Text variant="caption" color={c.danger}>{error}</Text> : null}
      {open ? (
        <DateTimePicker value={asDeviceDate} mode={open} display={Platform.OS === 'ios' ? (open === 'date' ? 'inline' : 'spinner') : 'default'}
          minuteInterval={5} onChange={handle} themeVariant={dark ? 'dark' : 'light'} />
      ) : null}
    </View>
  );
}
