import { useEffect, useMemo, useState } from 'react';
import { View } from 'react-native';

import { formatRange, minutesBetween, toZoned } from '../domain/time';
import { describeRule } from '../domain/recurrence';
import type { CalendarEvent, ConflictInfo, EventDraft, MutationResult, RecurrenceRule, TimeRange, Weekday } from '../domain/types';
import { validateDraft } from '../domain/validation';
import { actions, useApp } from '../state/app-store';
import { Banner, Button, Card, Chip, Field, Segmented, Text } from '../ui/components';
import { space, useTheme } from '../ui/theme';
import { ConflictPanel, DateTimeField } from './event-ui';
import { ask } from '@/ui/dialog';

const REMINDER_OPTIONS = [0, 5, 10, 15, 30, 60, 1440];
const WEEKDAY_LABELS: [Weekday, string][] = [['MO', 'M'], ['TU', 'T'], ['WE', 'W'], ['TH', 'T'], ['FR', 'F'], ['SA', 'S'], ['SU', 'S']];

function reminderLabel(m: number) {
  if (m === 0) return 'At start';
  if (m === 1440) return '1 day';
  return m >= 60 ? `${m / 60} h` : `${m} min`;
}

export function EventForm({ initial, existing, onSaved, submitLabel = 'Save' }: {
  initial: EventDraft; existing?: CalendarEvent; onSaved: (e: CalendarEvent) => void; submitLabel?: string;
}) {
  const { c } = useTheme();
  const categories = useApp((s) => s.categories);
  const [d, setD] = useState<EventDraft>(initial);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [conflict, setConflict] = useState<{ conflicts: ConflictInfo[]; suggestions: TimeRange[]; message?: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [generalError, setGeneralError] = useState<string | null>(null);
  const zone = d.timeZone;
  const set = (patch: Partial<EventDraft>) => {
    setD((cur) => ({ ...cur, ...patch }));
    setGeneralError(null);
  };

  // Keep duration when the start moves.
  const setStart = (iso: string) => {
    const dur = Math.max(5, minutesBetween(d.startAt, d.endAt));
    set({ startAt: iso, endAt: new Date(Date.parse(iso) + dur * 60000).toISOString() });
  };

  // Live availability preview (debounced). The authoritative check runs again on save.
  const key = `${d.startAt}|${d.endAt}|${JSON.stringify(d.recurrence ?? null)}`;
  useEffect(() => {
    if (Date.parse(d.endAt) <= Date.parse(d.startAt)) return;
    let alive = true;
    const t = setTimeout(async () => {
      const r = await actions.checkAvailability({ start: d.startAt, end: d.endAt }, {
        excludeIds: existing ? [existing.id] : [], recurrence: existing ? null : d.recurrence, timeZone: zone,
      });
      if (alive) setConflict(r.conflicts.length ? { conflicts: r.conflicts, suggestions: r.suggestions } : null);
    }, 350);
    return () => {
      alive = false;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  // A start in the past is allowed (e.g. logging something already done), but never silently.
  const [openedAt] = useState(() => Date.now());
  const startsInPast = (at: number) => Date.parse(d.startAt) < at - 60_000 && (!existing || d.startAt !== existing.startAt);

  const rule = d.recurrence ?? null;
  const freq = rule?.freq ?? 'none';
  const setRule = (patch: Partial<RecurrenceRule> | null) => set({ recurrence: patch === null ? null : { ...(rule ?? { freq: 'weekly', interval: 1 }), ...patch } as RecurrenceRule });
  const endMode = rule?.until ? 'until' : rule?.count ? 'count' : 'never';

  async function save() {
    const v = validateDraft(d);
    setErrors(v);
    if (Object.keys(v).length) return;
    if (startsInPast(Date.now())) {
      const ok = await new Promise<boolean>((resolve) =>
        ask('This time has already passed', `${formatRange(d.startAt, d.endAt, zone)} is in the past. Save it anyway?`, [
          { text: 'Change time', style: 'cancel', onPress: () => resolve(false) },
          { text: 'Save anyway', onPress: () => resolve(true) },
        ]));
      if (!ok) return;
    }
    setSaving(true);
    try {
      let scope: 'occurrence' | 'series' = 'occurrence';
      if (existing?.seriesId) {
        const choice = await new Promise<'occurrence' | 'series' | null>((resolve) =>
          ask('Edit recurring event', 'Apply changes to this event only, or to the whole series? Past and completed occurrences are never changed.', [
            { text: 'Cancel', style: 'cancel', onPress: () => resolve(null) },
            { text: 'This event', onPress: () => resolve('occurrence') },
            { text: 'All events', onPress: () => resolve('series') },
          ]));
        if (!choice) return;
        scope = choice;
      }
      const r: MutationResult<CalendarEvent> = existing
        ? await actions.update(existing.id, { ...d, recurrence: scope === 'series' ? d.recurrence : undefined }, scope, existing.version)
        : await actions.create(d);
      if (r.ok) return onSaved(r.value);
      if (r.code === 'EVENT_CONFLICT') setConflict({ conflicts: r.conflicts ?? [], suggestions: r.suggestions ?? [], message: r.message });
      else if (r.code === 'VALIDATION') setErrors(r.fieldErrors ?? {});
      if (r.code !== 'EVENT_CONFLICT') setGeneralError(r.code === 'VERSION_CONFLICT' ? 'This event changed while you were editing. Go back and open it again.' : r.message);
    } finally {
      setSaving(false);
    }
  }

  const durationText = useMemo(() => {
    const m = minutesBetween(d.startAt, d.endAt);
    return m > 0 ? `${Math.floor(m / 60) ? `${Math.floor(m / 60)} h ` : ''}${m % 60 ? `${m % 60} min` : ''}`.trim() : '';
  }, [d.startAt, d.endAt]);

  return (
    <View style={{ gap: space.lg }}>
      <Field label="Title" value={d.title} onChangeText={(title) => set({ title })} placeholder="What's happening?" error={errors.title} autoFocus={!existing} returnKeyType="done" maxLength={200} testID="event-title" />

      <Card style={{ gap: space.md }}>
        <DateTimeField label="Starts" value={d.startAt} zone={zone} onChange={setStart} error={errors.startAt} />
        <DateTimeField label="Ends" value={d.endAt} zone={zone} onChange={(endAt) => set({ endAt })} error={errors.endAt} />
        <Text variant="caption" muted>{durationText ? `${durationText} · ` : ''}{zone}</Text>
      </Card>

      {startsInPast(openedAt) ? (
        <Banner tone="warning" title="This time has already passed" message="Change the start, or save it only if you are logging something you already did." />
      ) : null}

      {conflict ? (
        <ConflictPanel conflicts={conflict.conflicts} suggestions={conflict.suggestions} zone={zone} message={conflict.message}
          onPick={(s) => {
            if (rule && !existing) {
              // Series suggestion = a new time of day for every occurrence.
              const local = toZoned(s.start, zone);
              const first = toZoned(d.startAt, zone).set({ hour: local.hour, minute: local.minute });
              const dur = minutesBetween(d.startAt, d.endAt);
              set({ startAt: first.toUTC().toISO()!, endAt: first.plus({ minutes: dur }).toUTC().toISO()! });
            } else set({ startAt: s.start, endAt: s.end });
          }} />
      ) : null}

      <View style={{ gap: space.sm }}>
        <Text variant="footnote" muted>Category</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
          <Chip label="None" selected={!d.categoryId} onPress={() => set({ categoryId: null })} />
          {categories.map((cat) => <Chip key={cat.id} label={cat.name} color={cat.color} selected={d.categoryId === cat.id} onPress={() => set({ categoryId: cat.id })} />)}
        </View>
      </View>

      <View style={{ gap: space.sm }}>
        <Text variant="footnote" muted>Priority</Text>
        <Segmented label="Priority" value={d.priority} onChange={(priority) => set({ priority })}
          options={[{ value: 'low', label: 'Low' }, { value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }]} />
      </View>

      <View style={{ gap: space.sm }}>
        <Text variant="footnote" muted>Reminders</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
          {REMINDER_OPTIONS.map((m) => {
            const on = d.reminders.includes(m);
            return <Chip key={m} label={reminderLabel(m)} selected={on} onPress={() => set({ reminders: on ? d.reminders.filter((x) => x !== m) : [...d.reminders, m].slice(-5) })} />;
          })}
        </View>
        {errors.reminders ? <Text variant="caption" color={c.danger}>{errors.reminders}</Text> : null}
      </View>

      {!existing || existing.seriesId ? (
        <Card style={{ gap: space.md }}>
          <Text variant="footnote" muted>Repeat</Text>
          <Segmented label="Repeat" value={freq} onChange={(f) => setRule(f === 'none' ? null : { freq: f })}
            options={[{ value: 'none', label: 'Never' }, { value: 'daily', label: 'Daily' }, { value: 'weekly', label: 'Weekly' }, { value: 'monthly', label: 'Monthly' }]} />
          {rule ? (
            <>
              {rule.freq === 'weekly' ? (
                <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                  {WEEKDAY_LABELS.map(([wd, l]) => {
                    const on = rule.byWeekday?.includes(wd) ?? false;
                    return <Chip key={wd} label={l} selected={on} onPress={() => setRule({ byWeekday: on ? rule.byWeekday!.filter((x) => x !== wd) : [...(rule.byWeekday ?? []), wd] })} />;
                  })}
                </View>
              ) : null}
              <Field label={`Every how many ${rule.freq === 'daily' ? 'days' : rule.freq === 'weekly' ? 'weeks' : 'months'}`} keyboardType="number-pad"
                value={String(rule.interval)} onChangeText={(t) => setRule({ interval: Math.max(1, Math.min(99, Number(t.replace(/\D/g, '')) || 1)) })} />
              <Segmented label="Ends" value={endMode} onChange={(m) => setRule({ until: m === 'until' ? toZoned(d.startAt, zone).plus({ months: 1 }).toISODate() : null, count: m === 'count' ? 10 : null })}
                options={[{ value: 'never', label: 'No end' }, { value: 'until', label: 'On date' }, { value: 'count', label: 'After N' }]} />
              {endMode === 'until' ? (
                <DateTimeField label="Last date" mode="date" zone={zone} value={toZoned(d.startAt, zone).set({ year: Number(rule.until!.slice(0, 4)), month: Number(rule.until!.slice(5, 7)), day: Number(rule.until!.slice(8, 10)) }).toUTC().toISO()!}
                  onChange={(iso) => setRule({ until: toZoned(iso, zone).toISODate() })} />
              ) : null}
              {endMode === 'count' ? (
                <Field label="Number of times" keyboardType="number-pad" value={String(rule.count ?? '')} onChangeText={(t) => setRule({ count: Math.max(1, Math.min(730, Number(t.replace(/\D/g, '')) || 1)) })} />
              ) : null}
              <Text variant="caption" muted>{describeRule(rule)}{!rule.until && !rule.count ? ' · next 12 months scheduled, extended automatically' : ''}</Text>
              {errors.recurrence ? <Text variant="caption" color={c.danger}>{errors.recurrence}</Text> : null}
            </>
          ) : null}
        </Card>
      ) : null}

      <Field label="Location" value={d.location ?? ''} onChangeText={(location) => set({ location })} placeholder="Optional" error={errors.location} maxLength={300} />
      <Field label="Description" value={d.description ?? ''} onChangeText={(description) => set({ description })} placeholder="Optional" multiline error={errors.description} maxLength={4000} />
      <Field label="Notes" value={d.notes ?? ''} onChangeText={(notes) => set({ notes })} placeholder="Private notes" multiline maxLength={4000} />

      {generalError ? <Text variant="footnote" color={c.danger} accessibilityRole="alert">{generalError}</Text> : null}
      <Button title={submitLabel} icon="checkmark" onPress={save} loading={saving} testID="save-event"
        accessibilityHint="Checks for conflicts and saves the event" />
    </View>
  );
}
