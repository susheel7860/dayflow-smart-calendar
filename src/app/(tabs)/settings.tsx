import Constants from 'expo-constants';
import { router } from 'expo-router';
import { useState } from 'react';
import { Linking, Platform, View } from 'react-native';

import { authConfigured, config } from '@/config';
import { isValidTimeZone } from '@/domain/time';
import { deleteAccount, signOut } from '@/services/auth';
import { authenticate, canUseAppLock } from '@/services/app-lock';
import { crashReportsConfigured, crashReportsEnabled, setCrashReports } from '@/services/crash-reports';
import { calendarPermission } from '@/services/device-calendar';
import { disconnectGoogle } from '@/services/google';
import { shareExport } from '@/services/export';
import { notificationPermission } from '@/services/notifications';
import { actions, useApp } from '@/state/app-store';
import { Banner, Card, Chip, Divider, Field, ListRow, Screen, Segmented, Text, ToggleRow } from '@/ui/components';
import { space } from '@/ui/theme';
import { ask } from '@/ui/dialog';

const BUFFERS = [0, 5, 10, 15, 30];
const DURATIONS = [15, 30, 45, 60, 90];
const REMINDERS = [0, 5, 10, 15, 30, 60];

export default function Settings() {
  const prefs = useApp((s) => s.prefs)!;
  const user = useApp((s) => s.user);
  const [zone, setZone] = useState(prefs.timeZone);
  const [hours, setHours] = useState({ start: prefs.dayStart, end: prefs.dayEnd });
  const [crashOn, setCrashOn] = useState(crashReportsEnabled);
  const [error, setError] = useState<string | null>(null);

  async function save(patch: Parameters<typeof actions.updatePrefs>[0]) {
    setError(null);
    try {
      await actions.updatePrefs(patch);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  async function toggleNotifications(on: boolean) {
    if (on && (await notificationPermission(true)) !== 'granted') {
      ask('Notifications are off', 'Allow notifications for DayFlow in system settings to get reminders.', [
        { text: 'Not now', style: 'cancel' }, { text: 'Open settings', onPress: () => Linking.openSettings() },
      ]);
      return;
    }
    await save({ notificationsEnabled: on });
  }

  async function toggleCalendars(on: boolean) {
    if (on && !(await calendarPermission(true))) {
      ask('Calendar access is off', 'Allow calendar access in system settings so DayFlow can avoid clashes.', [
        { text: 'Not now', style: 'cancel' }, { text: 'Open settings', onPress: () => Linking.openSettings() },
      ]);
      return;
    }
    await save({ checkDeviceCalendars: on });
  }

  async function toggleAppLock(on: boolean) {
    if (on && !(await canUseAppLock())) {
      ask('Set up a screen lock first', 'App lock uses your phone’s fingerprint, face or PIN. Add one in system settings, then try again.');
      return;
    }
    // Confirm it's the owner both when turning the lock on (proves it works) and off.
    if ((await authenticate(on ? 'Turn on App lock' : 'Turn off App lock')) === 'cancelled') return;
    await save({ appLock: on });
  }

  function confirmSignOut() {
    ask('Sign out', 'Keep this account’s calendar on this phone for next time?', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Remove from phone', style: 'destructive', onPress: async () => { await useApp.getState().close({ wipe: true }); await signOut(); } },
      { text: 'Keep', onPress: async () => { await signOut(); } },
    ]);
  }

  function confirmDelete() {
    ask('Delete account permanently?', 'This deletes your DayFlow account and all calendar data on this phone. Rows already in your Google Sheet stay in your Drive. This cannot be undone.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete', style: 'destructive', onPress: async () => {
          const err = await deleteAccount();
          if (err) return ask('Not deleted', err);
          await disconnectGoogle();
          await useApp.getState().close({ wipe: true });
          await signOut();
        },
      },
    ]);
  }

  return (
    <Screen>
      <Text variant="title1" accessibilityRole="header">Settings</Text>
      {error ? <Banner tone="danger" title={error} /> : null}

      <Card style={{ gap: space.md }}>
        <Text variant="callout" style={{ fontWeight: '600' }}>Appearance</Text>
        <Segmented label="Appearance" value={prefs.appearance} onChange={(appearance) => save({ appearance })}
          options={[{ value: 'system', label: 'System' }, { value: 'light', label: 'Light' }, { value: 'dark', label: 'Dark' }]} />
      </Card>

      <Card style={{ gap: space.md }}>
        <Text variant="callout" style={{ fontWeight: '600' }}>Scheduling</Text>
        <Field label="Time zone" value={zone} onChangeText={setZone} autoCapitalize="none"
          onEndEditing={() => (isValidTimeZone(zone) ? save({ timeZone: zone }) : setError('Unknown time zone. Use a name like Asia/Kolkata.'))}
          hint="IANA name, e.g. Asia/Kolkata. Events keep their own zone." />
        <Text variant="footnote" muted>Gap between events</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
          {BUFFERS.map((b) => <Chip key={b} label={b ? `${b} min` : 'None'} selected={prefs.bufferMinutes === b} onPress={() => save({ bufferMinutes: b })} />)}
        </View>
        <Text variant="footnote" muted>Default length</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
          {DURATIONS.map((d) => <Chip key={d} label={`${d} min`} selected={prefs.defaultDurationMinutes === d} onPress={() => save({ defaultDurationMinutes: d })} />)}
        </View>
        <Text variant="footnote" muted>Default reminder</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: space.sm }}>
          {REMINDERS.map((m) => {
            const on = prefs.defaultReminders.includes(m);
            return <Chip key={m} label={m ? `${m} min` : 'At start'} selected={on} onPress={() => save({ defaultReminders: on ? prefs.defaultReminders.filter((x) => x !== m) : [...prefs.defaultReminders, m] })} />;
          })}
        </View>
        <View style={{ flexDirection: 'row', gap: space.md }}>
          <View style={{ flex: 1 }}><Field label="Day starts" value={hours.start} onChangeText={(start) => setHours((h) => ({ ...h, start }))} onEndEditing={() => /^\d{2}:\d{2}$/.test(hours.start) && save({ dayStart: hours.start })} hint="HH:MM, for suggestions" /></View>
          <View style={{ flex: 1 }}><Field label="Day ends" value={hours.end} onChangeText={(end) => setHours((h) => ({ ...h, end }))} onEndEditing={() => /^\d{2}:\d{2}$/.test(hours.end) && save({ dayEnd: hours.end })} /></View>
        </View>
      </Card>

      <Card style={{ gap: space.xs }}>
        <ToggleRow title="Reminders" subtitle="Delivery timing is controlled by your phone and can be delayed by battery saving." value={prefs.notificationsEnabled} onChange={toggleNotifications} />
        <Divider />
        <ToggleRow title="Check phone calendars for clashes" subtitle="Read-only. Busy times are never stored or uploaded." value={prefs.checkDeviceCalendars} onChange={toggleCalendars} />
        <Divider />
        <ListRow icon="pricetags-outline" title="Categories & colors" onPress={() => router.push('/categories')} />
        <Divider />
        <ListRow icon="grid-outline" title="Google Sheets" subtitle="Log completed activities to your Drive" onPress={() => router.push('/integrations')} />
      </Card>

      <Card style={{ gap: space.xs }}>
        <Text variant="callout" style={{ fontWeight: '600' }}>Security & assistants</Text>
        <ToggleRow title="App lock" subtitle="Ask for fingerprint, face or phone PIN when opening DayFlow." value={prefs.appLock} onChange={toggleAppLock} />
        <Divider />
        <ListRow icon="mic-circle-outline" title="Assistants & shortcuts" subtitle={Platform.OS === 'ios' ? 'Siri and the Shortcuts app' : 'Gemini, Bixby and home-screen shortcuts'} onPress={() => router.push('/assistants')} />
      </Card>

      <Card style={{ gap: space.xs }}>
        <Text variant="callout" style={{ fontWeight: '600' }}>Your data</Text>
        <Text variant="footnote" muted>Your calendar is stored only on this phone. {authConfigured ? `Signed in as ${user?.email ?? 'unknown'} — the server keeps only your sign-in email.` : 'Development mode: no account.'}</Text>
        {crashReportsConfigured ? (
          <ToggleRow title="Send crash reports" subtitle="Error details and phone model only, never your events." value={crashOn} onChange={(on) => { setCrashOn(on); setCrashReports(on).catch(() => undefined); }} />
        ) : null}
        <ListRow icon="download-outline" title="Export my data (JSON)" onPress={() => shareExport(useApp.getState().services!.db).catch(() => ask('Export failed'))} />
        {config.privacyPolicyUrl ? <ListRow icon="document-text-outline" title="Privacy policy" onPress={() => Linking.openURL(config.privacyPolicyUrl)} /> : null}
        {authConfigured ? (
          <>
            <Divider />
            <ListRow icon="log-out-outline" title="Sign out" onPress={confirmSignOut} />
            <ListRow icon="trash-outline" title="Delete account" danger onPress={confirmDelete} />
          </>
        ) : null}
      </Card>
      <Text variant="caption" muted style={{ textAlign: 'center' }}>DayFlow {Constants.expoConfig?.version ?? ''}</Text>
    </Screen>
  );
}
