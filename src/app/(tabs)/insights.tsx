import { DateTime } from 'luxon';
import { useState } from 'react';
import { View } from 'react-native';

import { completionStats, dailySeries, timeByCategory } from '@/domain/insights';
import { isOverdue } from '@/domain/status';
import { formatDuration, toUtcIso } from '@/domain/time';
import { useApp, useEvents } from '@/state/app-store';
import { Card, EmptyState, Screen, Segmented, Text } from '@/ui/components';
import { radius, space, useTheme } from '@/ui/theme';

export default function Insights() {
  const { c } = useTheme();
  const zone = useApp((s) => s.prefs!.timeZone);
  const categories = useApp((s) => s.categories);
  const [period, setPeriod] = useState<'week' | 'month'>('week');
  const today = DateTime.now().setZone(zone).startOf('day');
  const days = period === 'week' ? 7 : 30;
  const range = { start: toUtcIso(today.minus({ days: days - 1 })), end: toUtcIso(today.plus({ days: 1 })) };
  const { events } = useEvents(range);
  const all = events.filter((e) => e.startAt >= range.start);

  const stats = completionStats(all);
  const todayStats = completionStats(all.filter((e) => DateTime.fromISO(e.startAt).setZone(zone).hasSame(today, 'day')));
  const series = dailySeries(all, zone, today.toISODate()!, 7);
  const shares = timeByCategory(all, categories);
  const max = Math.max(1, ...series.map((p) => p.planned));
  const overdue = all.filter((e) => isOverdue(e)).length;
  const missed = all.filter((e) => e.status === 'missed').length;
  const rescheduled = all.filter((e) => e.rescheduleCount > 0).length;

  return (
    <Screen>
      <Text variant="title1" accessibilityRole="header">Insights</Text>
      <Segmented label="Period" value={period} onChange={setPeriod} options={[{ value: 'week', label: 'Last 7 days' }, { value: 'month', label: 'Last 30 days' }]} />
      {!all.length ? <EmptyState icon="bar-chart-outline" title="No activity yet" message="Insights appear once you have planned events." /> : (
        <>
          <View style={{ flexDirection: 'row', gap: space.md }}>
            <Stat label="Completion rate" value={`${Math.round(stats.rate * 100)}%`} sub={`${stats.completed} of ${stats.scheduled}`} />
            <Stat label="Today" value={`${Math.round(todayStats.rate * 100)}%`} sub={`${todayStats.completed} of ${todayStats.scheduled}`} />
          </View>
          <View style={{ flexDirection: 'row', gap: space.md }}>
            <Stat label="Overdue" value={String(overdue)} tone={overdue ? c.warning : undefined} />
            <Stat label="Missed" value={String(missed)} tone={missed ? c.danger : undefined} />
            <Stat label="Rescheduled" value={String(rescheduled)} />
          </View>

          <Card style={{ gap: space.md }}>
            <Text variant="callout" style={{ fontWeight: '600' }}>Planned vs completed · last 7 days</Text>
            <View style={{ flexDirection: 'row', alignItems: 'flex-end', height: 140, gap: space.sm }}
              accessible accessibilityLabel={series.map((p) => `${DateTime.fromISO(p.date).toFormat('cccc')}: ${p.completed} of ${p.planned} completed`).join('. ')}>
              {series.map((p) => (
                <View key={p.date} style={{ flex: 1, alignItems: 'center', gap: 4 }}>
                  <View style={{ width: '100%', height: 110, justifyContent: 'flex-end' }}>
                    <View style={{ height: (p.planned / max) * 110, backgroundColor: c.surfaceAlt, borderRadius: radius.sm, justifyContent: 'flex-end', overflow: 'hidden' }}>
                      <View style={{ height: p.planned ? `${(p.completed / p.planned) * 100}%` : 0, backgroundColor: c.success }} />
                    </View>
                  </View>
                  <Text variant="caption" muted>{DateTime.fromISO(p.date).toFormat('ccccc')}</Text>
                </View>
              ))}
            </View>
            <View style={{ flexDirection: 'row', gap: space.lg }}>
              <Legend color={c.success} label="Completed" />
              <Legend color={c.surfaceAlt} label="Planned" />
            </View>
          </Card>

          <Card style={{ gap: space.md }}>
            <Text variant="callout" style={{ fontWeight: '600' }}>Time by category</Text>
            {shares.map((s) => (
              <View key={s.categoryId ?? 'none'} style={{ gap: 4 }} accessible accessibilityLabel={`${s.name}: ${formatDuration(s.minutes)}, ${Math.round(s.share * 100)} percent`}>
                <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
                  <Text variant="footnote">{s.name}</Text>
                  <Text variant="footnote" muted>{formatDuration(s.minutes)} · {Math.round(s.share * 100)}%</Text>
                </View>
                <View style={{ height: 8, borderRadius: 4, backgroundColor: c.surfaceAlt }}>
                  <View style={{ width: `${s.share * 100}%`, height: 8, borderRadius: 4, backgroundColor: s.color }} />
                </View>
              </View>
            ))}
          </Card>
        </>
      )}
    </Screen>
  );
}

function Stat({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: string }) {
  return (
    <Card style={{ flex: 1, gap: 2, padding: space.md }}>
      <Text variant="caption" muted>{label}</Text>
      <Text variant="title2" color={tone}>{value}</Text>
      {sub ? <Text variant="caption" muted>{sub}</Text> : null}
    </Card>
  );
}

function Legend({ color, label }: { color: string; label: string }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
      <View style={{ width: 10, height: 10, borderRadius: 3, backgroundColor: color }} />
      <Text variant="caption" muted>{label}</Text>
    </View>
  );
}
