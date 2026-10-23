import { useState } from 'react';
import { Linking, View } from 'react-native';

import { googleConfigured } from '@/config';
import { toZoned } from '@/domain/time';
import { connectGoogle, disconnectGoogle, googleAccessToken } from '@/services/google';
import { SheetsClient } from '@/sync/sheets';
import { actions, useApp, useQuery } from '@/state/app-store';
import { Banner, Button, Card, Divider, ListRow, Screen, Text } from '@/ui/components';
import { space } from '@/ui/theme';
import { ask } from '@/ui/dialog';

const SHEET = 'Completed';

export default function Integrations() {
  const sheets = useApp((s) => s.sheets);
  const counts = useApp((s) => s.syncCounts);
  const online = useApp((s) => s.online);
  const zone = useApp((s) => s.prefs!.timeZone);
  const failed = useQuery((s) => s.events.syncJobs().then((j) => j.filter((x) => x.status === 'failed').slice(0, 10)), [counts.failed], []);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ tone: 'success' | 'danger' | 'info'; text: string } | null>(null);

  async function withBusy(label: string, fn: () => Promise<void>) {
    setBusy(label);
    setMessage(null);
    try {
      await fn();
    } catch (e) {
      setMessage({ tone: 'danger', text: (e as Error).message || 'Something went wrong' });
    } finally {
      setBusy(null);
    }
  }

  async function createSpreadsheet(email: string | null) {
    const client = new SheetsClient((u, i) => fetch(u, i), await googleAccessToken());
    const created = await client.createSpreadsheet('DayFlow – Completed activities', SHEET);
    await client.ensureHeader(created.id, SHEET);
    const s = useApp.getState().services!;
    await s.settings.updateSheetsDestination({ spreadsheetId: created.id, spreadsheetUrl: created.url, sheetName: SHEET, accountEmail: email, status: 'connected', lastError: null });
    await s.worker.requeueAll();
    await useApp.getState().reloadMeta();
    await actions.syncNow();
  }

  const connect = () => withBusy('connect', async () => {
    const r = await connectGoogle();
    if (!r) return;
    if ('error' in r) return setMessage({ tone: 'danger', text: r.error });
    const s = useApp.getState().services!;
    if (sheets?.spreadsheetId) {
      // Reconnecting after expiry: keep the same spreadsheet and flush the backlog.
      await s.settings.updateSheetsDestination({ status: 'connected', accountEmail: r.email, lastError: null });
      await useApp.getState().reloadMeta();
      await actions.syncNow();
    } else {
      await createSpreadsheet(r.email);
    }
    setMessage({ tone: 'success', text: 'Connected. Completed activities will appear in your sheet.' });
  });

  const disconnect = () => ask('Disconnect Google Sheets?', 'DayFlow’s access to Google is revoked. Your spreadsheet stays in your Drive. Completions keep being recorded here and can be synced if you reconnect.', [
    { text: 'Cancel', style: 'cancel' },
    {
      text: 'Disconnect', style: 'destructive', onPress: () => withBusy('disconnect', async () => {
        await disconnectGoogle();
        await useApp.getState().services!.settings.updateSheetsDestination(null);
        await useApp.getState().reloadMeta();
      }),
    },
  ]);

  if (!googleConfigured) {
    return (
      <Screen edges={['bottom']}>
        <Banner tone="info" title="Not available in this build" message="Google Sheets needs a Google OAuth client ID (EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID). See docs/SETUP.md." />
      </Screen>
    );
  }

  return (
    <Screen edges={['bottom']}>
      {message ? <Banner tone={message.tone} title={message.text} /> : null}
      {!online ? <Banner tone="warning" title="You’re offline" message="Records are kept and sync when you’re back online." /> : null}

      {!sheets ? (
        <Card style={{ gap: space.md }}>
          <Text variant="title3">Track completions in Google Sheets</Text>
          <Text variant="footnote" muted>
            When you complete an activity, DayFlow adds a row (title, category, scheduled and actual times, durations, notes) to a spreadsheet in your own Google Drive.
          </Text>
          <Text variant="footnote" muted>
            DayFlow only gets access to the spreadsheet it creates — not to your other files. The connection is made directly from this phone; no DayFlow server sees your data or Google tokens.
          </Text>
          <Button title="Connect Google" icon="logo-google" onPress={connect} loading={busy === 'connect'} disabled={!online} />
        </Card>
      ) : (
        <>
          {sheets.status === 'needs_reauth' ? (
            <Banner tone="warning" title="Google access expired" message="Reconnect to resume. Nothing has been lost." action={{ label: 'Reconnect', onPress: connect }} />
          ) : null}
          <Card style={{ gap: space.xs }}>
            <ListRow icon="person-circle-outline" title={sheets.accountEmail ?? 'Google account'} subtitle={sheets.status === 'connected' ? 'Connected' : 'Needs reconnecting'} />
            <Divider />
            <ListRow icon="document-outline" title="Open spreadsheet" subtitle={`Sheet “${sheets.sheetName}”`} onPress={() => Linking.openURL(sheets.spreadsheetUrl)} />
            <Divider />
            <ListRow icon="pulse-outline" title="Sync health" subtitle={`${counts.synced} synced · ${counts.pending + counts.syncing} pending · ${counts.failed} failed`}
              value={sheets.lastSyncedAt ? toZoned(sheets.lastSyncedAt, zone).toFormat('d LLL, h:mm a') : 'Never'} />
          </Card>
          {sheets.lastError && sheets.status === 'connected' ? <Text variant="footnote" muted>Last error: {sheets.lastError}</Text> : null}

          <View style={{ gap: space.sm }}>
            <Button kind="secondary" title="Sync now" icon="sync" loading={busy === 'sync'} disabled={!online || sheets.status !== 'connected'}
              onPress={() => withBusy('sync', async () => {
                const r = await actions.syncNow();
                setMessage(r.paused ? { tone: 'danger', text: 'Google access needs reconnecting.' } : { tone: 'success', text: r.claimed ? `Synced ${r.synced}, retrying ${r.retried}, failed ${r.failed}.` : 'Everything is up to date.' });
              })} />
            {counts.failed ? <Button kind="secondary" title={`Retry ${counts.failed} failed`} icon="refresh" loading={busy === 'retry'} disabled={!online}
              onPress={() => withBusy('retry', async () => { await actions.retrySync(); })} /> : null}
            <Button kind="ghost" title="Use a new spreadsheet" icon="add-circle-outline" disabled={!online || sheets.status !== 'connected'}
              onPress={() => withBusy('new', () => createSpreadsheet(sheets.accountEmail))} />
            <Button kind="danger" title="Disconnect" icon="unlink" onPress={disconnect} loading={busy === 'disconnect'} />
          </View>

          {failed.length ? (
            <Card style={{ gap: space.sm }}>
              <Text variant="callout" style={{ fontWeight: '600' }}>Failed records</Text>
              {failed.map((j) => (
                <View key={j.id} style={{ gap: 2 }}>
                  <Text variant="footnote">{JSON.parse(j.payload).title}</Text>
                  <Text variant="caption" muted>{j.last_error}</Text>
                </View>
              ))}
            </Card>
          ) : null}
        </>
      )}
      <Text variant="caption" muted>
        Rows are matched by event ID, so edits update the same row and retries never create duplicates. Your calendar on this phone remains the source of truth.
      </Text>
    </Screen>
  );
}
