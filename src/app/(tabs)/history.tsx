import { router } from 'expo-router';
import { useState } from 'react';
import { ScrollView, View } from 'react-native';

import { SyncBadge, categoryOf } from '@/features/event-ui';
import { completionDelayMinutes, plannedMinutes } from '@/domain/insights';
import { formatDuration, formatRange, toZoned } from '@/domain/time';
import { useApp, useQuery } from '@/state/app-store';
import { Banner, Button, Card, Chip, EmptyState, Screen, Segmented, Text } from '@/ui/components';
import { space, useTheme } from '@/ui/theme';

type Dur = 'any' | 'short' | 'medium' | 'long';
const DUR: Record<Dur, { minMinutes?: number; maxMinutes?: number }> = { any: {}, short: { maxMinutes: 30 }, medium: { minMinutes: 30, maxMinutes: 90 }, long: { minMinutes: 90 } };
const PAGE = 30;

export default function History() {
  const { c } = useTheme();
  const zone = useApp((s) => s.prefs!.timeZone);
  const categories = useApp((s) => s.categories);
  const sheets = useApp((s) => s.sheets);
  const counts = useApp((s) => s.syncCounts);
  const [cat, setCat] = useState<string | null>(null);
  const [dur, setDur] = useState<Dur>('any');
  const [limit, setLimit] = useState(PAGE);
  const items = useQuery((s) => s.events.listCompleted({ categoryId: cat, ...DUR[dur], limit }), [cat, dur, limit], []);
  const ids = items.map((e) => e.id).join(',');
  const sync = useQuery((s) => s.events.syncStatusFor(ids ? ids.split(',') : []), [ids], {});

  return (
    <Screen>
      <Text variant="title1" accessibilityRole="header">Done</Text>
      {sheets ? (
        <Card onPress={() => router.push('/integrations')} accessibilityLabel="Spreadsheet sync status" style={{ gap: 4 }}>
          <Text variant="callout" style={{ fontWeight: '600' }}>Google Sheets · {sheets.status === 'connected' ? 'Connected' : 'Needs reconnecting'}</Text>
          <Text variant="footnote" muted>{counts.synced} synced · {counts.pending + counts.syncing} pending · {counts.failed} failed</Text>
        </Card>
      ) : (
        <Banner tone="info" title="Log completions to a spreadsheet" message="Connect Google Sheets to keep a running record in your own Drive." action={{ label: 'Set up', onPress: () => router.push('/integrations') }} />
      )}
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: space.sm }}>
        <Chip label="All categories" selected={!cat} onPress={() => setCat(null)} />
        {categories.map((x) => <Chip key={x.id} label={x.name} color={x.color} selected={cat === x.id} onPress={() => setCat(cat === x.id ? null : x.id)} />)}
      </ScrollView>
      <Segmented label="Duration filter" value={dur} onChange={setDur}
        options={[{ value: 'any', label: 'Any' }, { value: 'short', label: '≤30m' }, { value: 'medium', label: '30–90m' }, { value: 'long', label: '90m+' }]} />

      {!items.length ? <EmptyState icon="checkmark-done-outline" title="Nothing completed yet" message="Finished activities will appear here." /> : null}
      {items.map((e) => {
        const delay = completionDelayMinutes(e) ?? 0;
        const catx = categoryOf(categories, e.categoryId);
        return (
          <Card key={e.id} onPress={() => router.push({ pathname: '/event/[id]', params: { id: e.id } })} accessibilityLabel={`${e.title}, completed`} style={{ gap: 6 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.sm }}>
              {catx ? <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: catx.color }} /> : null}
              <Text variant="callout" style={{ fontWeight: '600', flex: 1 }} numberOfLines={1}>{e.title}</Text>
              <SyncBadge job={sync[e.id]} />
            </View>
            <Text variant="footnote" muted>Scheduled {formatRange(e.startAt, e.endAt, zone)}</Text>
            <Text variant="footnote">
              Completed {toZoned(e.completedAt!, zone).toFormat('ccc d LLL, h:mm a')}
              {Math.abs(delay) >= 5 ? <Text variant="footnote" color={delay > 0 ? c.warning : c.success}> ({formatDuration(Math.abs(delay))} {delay > 0 ? 'late' : 'early'})</Text> : null}
            </Text>
            <Text variant="caption" muted>Planned {formatDuration(plannedMinutes(e))}{e.actualDurationMinutes != null ? ` · Actual ${formatDuration(e.actualDurationMinutes)}` : ''}</Text>
            {e.completionNotes ? <Text variant="footnote" muted numberOfLines={3}>“{e.completionNotes}”</Text> : null}
            {sync[e.id]?.status === 'failed' ? <Text variant="caption" color={c.danger}>{sync[e.id].last_error}</Text> : null}
          </Card>
        );
      })}
      {items.length >= limit ? <Button kind="ghost" title="Load more" onPress={() => setLimit((l) => l + PAGE)} /> : null}
    </Screen>
  );
}
