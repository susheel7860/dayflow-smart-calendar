import Ionicons from '@expo/vector-icons/Ionicons';
import * as Device from 'expo-device';
import { Linking, Platform, View } from 'react-native';

import { assistantNames, siriAvailable } from '@/services/assistant-intents';
import { actions, useApp } from '@/state/app-store';
import { Banner, Button, Card, Screen, Text, ToggleRow, type IconName } from '@/ui/components';
import { radius, space, useTheme } from '@/ui/theme';

const EXAMPLE = 'Schedule lunch tomorrow at 1 PM';
const EXAMPLE_LINK = `dayflow://voice?text=${encodeURIComponent(EXAMPLE)}`;

/** How to reach DayFlow from the phone's own assistant. Content depends on the platform and maker. */
export default function Assistants() {
  const samsung = Platform.OS === 'android' && /samsung/i.test(Device.manufacturer ?? '');
  const access = useApp((s) => s.prefs!.assistantAccess);
  return (
    <Screen edges={['bottom']}>
      <Card style={{ gap: space.xs }}>
        <ToggleRow title="Allow assistants & other apps" value={access === 'allowed'}
          subtitle={access === 'ask'
            ? `Off for now. DayFlow will ask the first time ${assistantNames()} send a request.`
            : `${assistantNames()} can fill in requests for you to confirm.`}
          onChange={(on) => void actions.updatePrefs({ assistantAccess: on ? 'allowed' : 'blocked' })} />
      </Card>
      <Banner tone="info" icon="shield-checkmark" title="You stay in control"
        message="Assistants and links can only open DayFlow and fill in a request. Nothing is added, moved or deleted until you tap Confirm. Opening a screen (Today, Calendar, Add event) needs no permission." />

      {Platform.OS === 'ios' ? (
        <Section icon="mic-circle" title="Siri" subtitle={siriAvailable ? 'Works out of the box. Just say:' : 'Needs iOS 16.4 or later.'}>
          <Phrase text="Add an event in DayFlow" note="Siri asks what to add, then opens DayFlow to confirm." />
          <Phrase text="Show my day in DayFlow" />
          <Text variant="footnote" muted>These actions also appear in the Shortcuts app, so you can add them to your own shortcuts, the Action button or Spotlight.</Text>
        </Section>
      ) : (
        <>
          <Section icon="apps" title="App shortcuts" subtitle="Long-press the DayFlow icon:">
            <Phrase text="Add event · Voice · Today" note="Drag one to your home screen for one-tap access." />
          </Section>
          <Section icon="sparkles" title="Gemini" subtitle="Say:">
            <Phrase text="Hey Google, open DayFlow" />
            <Text variant="footnote" muted>Google doesn’t yet let apps add events through Gemini directly. Open DayFlow, then tap Voice.</Text>
          </Section>
          {samsung ? (
            <Section icon="chatbubble-ellipses" title="Bixby" subtitle="Say:">
              <Phrase text="Hi Bixby, open DayFlow" />
              <Text variant="footnote" muted>In Modes and Routines you can add “Open an app → DayFlow” to any routine.</Text>
            </Section>
          ) : null}
        </>
      )}

      <Section icon="link" title="Automation apps" subtitle={Platform.OS === 'ios' ? 'Shortcuts can also open a DayFlow link:' : 'Tasker, Samsung Routines and similar apps can open a DayFlow link:'}>
        <Text variant="footnote" selectable style={{ fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }) }}>{EXAMPLE_LINK}</Text>
        <Text variant="footnote" muted>Links can open Today, the calendar, a new event or the voice screen. They cannot open settings or change your data.</Text>
        <Button kind="secondary" title="Try this link" icon="open-outline" onPress={() => void Linking.openURL(EXAMPLE_LINK)} />
      </Section>
    </Screen>
  );
}

function Section({ icon, title, subtitle, children }: { icon: IconName; title: string; subtitle: string; children: React.ReactNode }) {
  const { c } = useTheme();
  return (
    <Card style={{ gap: space.md }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: space.md }}>
        <View style={{ width: 40, height: 40, borderRadius: radius.md, backgroundColor: c.accentSoft, alignItems: 'center', justifyContent: 'center' }}>
          <Ionicons name={icon} size={22} color={c.accent} />
        </View>
        <View style={{ flex: 1 }}>
          <Text variant="title3" accessibilityRole="header">{title}</Text>
          <Text variant="footnote" muted>{subtitle}</Text>
        </View>
      </View>
      {children}
    </Card>
  );
}

function Phrase({ text, note }: { text: string; note?: string }) {
  const { c } = useTheme();
  return (
    <View style={{ gap: 4 }}>
      <View style={{ backgroundColor: c.surfaceAlt, borderRadius: radius.md, paddingHorizontal: space.md, paddingVertical: space.sm }}>
        <Text variant="callout" style={{ fontWeight: '600' }}>“{text}”</Text>
      </View>
      {note ? <Text variant="footnote" muted>{note}</Text> : null}
    </View>
  );
}
