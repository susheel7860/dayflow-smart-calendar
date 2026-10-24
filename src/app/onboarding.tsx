import * as Localization from 'expo-localization';
import { useState } from 'react';
import { View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';

import { isValidTimeZone } from '@/domain/time';
import { assistantNames } from '@/services/assistant-intents';
import { calendarPermission } from '@/services/device-calendar';
import { notificationPermission } from '@/services/notifications';
import { actions, useApp } from '@/state/app-store';
import { Banner, Button, Card, Field, Screen, Text, ToggleRow, type IconName } from '@/ui/components';
import { space, useTheme } from '@/ui/theme';

const FEATURES: [IconName, string, string][] = [
  ['calendar-outline', 'Plan without clashes', 'DayFlow never double-books you, and suggests free times when a slot is taken.'],
  ['mic-outline', 'Schedule by voice', '“Add a dentist appointment next Tuesday at 11 AM.” Review the details, then confirm.'],
  ['grid-outline', 'Automatic tracking', 'Completed activities can be logged to a Google Sheet in your own Drive.'],
  ['lock-closed-outline', 'Private by design', 'Your calendar is stored on this phone, not on our servers.'],
];

export default function Onboarding() {
  const { c } = useTheme();
  const [step, setStep] = useState(0);
  const deviceZone = Localization.getCalendars()[0]?.timeZone ?? 'UTC';
  const [zone, setZone] = useState(deviceZone);
  const [notify, setNotify] = useState(true);
  const [deviceCal, setDeviceCal] = useState(false);
  const [assistants, setAssistants] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  async function finish() {
    if (!isValidTimeZone(zone)) return setNote('Unknown time zone. Use a name like Asia/Kolkata or America/New_York.');
    // Permissions are requested here only because the user just switched these features on.
    const notifStatus = notify ? await notificationPermission(true) : 'denied';
    const calOk = deviceCal ? await calendarPermission(true) : false;
    await actions.updatePrefs({ timeZone: zone, notificationsEnabled: notify && notifStatus === 'granted', checkDeviceCalendars: calOk, assistantAccess: assistants ? 'allowed' : 'ask' });
    await useApp.getState().services!.settings.setOnboarded();
    await useApp.getState().reloadMeta();
  }

  return (
    <Screen edges={['top', 'bottom']}>
      {step === 0 ? (
        <>
          <Text variant="title1" accessibilityRole="header" style={{ marginTop: space.xl }}>Welcome to DayFlow</Text>
          {FEATURES.map(([icon, title, body]) => (
            <View key={title} style={{ flexDirection: 'row', gap: space.md }}>
              <View style={{ width: 40, height: 40, borderRadius: 12, backgroundColor: c.accentSoft, alignItems: 'center', justifyContent: 'center' }}>
                <Ionicons name={icon} size={20} color={c.accent} />
              </View>
              <View style={{ flex: 1, gap: 2 }}>
                <Text variant="callout" style={{ fontWeight: '600' }}>{title}</Text>
                <Text variant="footnote" muted>{body}</Text>
              </View>
            </View>
          ))}
          <Button title="Continue" onPress={() => setStep(1)} />
        </>
      ) : (
        <>
          <Text variant="title2" accessibilityRole="header" style={{ marginTop: space.xl }}>Your preferences</Text>
          <Card style={{ gap: space.md }}>
            <Field label="Time zone" value={zone} onChangeText={setZone} autoCapitalize="none" hint={`Detected: ${deviceZone}`} />
            <ToggleRow title="Event reminders" subtitle="We’ll ask for notification permission" value={notify} onChange={setNotify} />
            <ToggleRow title="Avoid clashes with phone calendars" subtitle="Reads busy times from Google/Outlook/iCloud calendars on this phone. Nothing is uploaded." value={deviceCal} onChange={setDeviceCal} />
            <ToggleRow title="Allow voice assistants" subtitle={`${assistantNames()} can fill in requests for you to confirm. If off, DayFlow asks the first time.`} value={assistants} onChange={setAssistants} />
          </Card>
          {note ? <Banner tone="warning" title={note} /> : null}
          <Text variant="footnote" muted>You can change all of this later in Settings.</Text>
          <Button title="Start planning" onPress={finish} />
          <Button kind="ghost" title="Back" onPress={() => setStep(0)} />
        </>
      )}
    </Screen>
  );
}
