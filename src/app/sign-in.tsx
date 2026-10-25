import { GoogleSigninButton } from '@react-native-google-signin/google-signin';
import { useState } from 'react';
import { Linking, View } from 'react-native';

import { config, googleConfigured } from '@/config';
import { continueWithoutAccount, signInWithGoogle } from '@/services/auth';
import { Banner, Button, Screen, Text } from '@/ui/components';
import { space, useTheme } from '@/ui/theme';

export default function SignInScreen() {
  const { dark } = useTheme();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function google() {
    setError(null);
    setBusy(true);
    try {
      const r = await signInWithGoogle();
      if (r && 'error' in r) setError(r.error);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen edges={['top', 'bottom']}>
      <View style={{ gap: space.sm, marginTop: space.xxl }}>
        <Text variant="title1" accessibilityRole="header">DayFlow</Text>
        <Text muted>Plan your day, speak to schedule, and keep a record of what you finished.</Text>
      </View>
      {error ? <Banner tone="danger" title={error} /> : null}
      <View style={{ gap: space.md, marginTop: space.lg }}>
        {googleConfigured ? (
          <GoogleSigninButton testID="google-sign-in" style={{ alignSelf: 'stretch', height: 52 }} size={GoogleSigninButton.Size.Wide}
            color={dark ? 'dark' : 'light'} disabled={busy} onPress={google} />
        ) : null}
        <Button testID="no-account" kind={googleConfigured ? 'ghost' : 'primary'} title="Continue without an account" disabled={busy}
          onPress={() => { void continueWithoutAccount(); }} />
      </View>
      <View style={{ gap: space.xs }}>
        <Text variant="footnote" muted>
          {googleConfigured
            ? 'Google sign-in shares only your name and email with DayFlow on this phone. Nothing is sent to us. Your calendar stays on this phone.'
            : 'Your calendar stays on this phone. Nothing is sent to us.'}
        </Text>
        {config.privacyPolicyUrl ? <Button kind="ghost" title="Privacy policy" onPress={() => Linking.openURL(config.privacyPolicyUrl)} /> : null}
      </View>
    </Screen>
  );
}
