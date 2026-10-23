import { useState } from 'react';
import { KeyboardAvoidingView, Linking, Platform, View } from 'react-native';

import { config } from '@/config';
import { resetPassword, signIn, signUp } from '@/services/auth';
import { Banner, Button, Field, Screen, Segmented, Text } from '@/ui/components';
import { space, useTheme } from '@/ui/theme';

export default function SignInScreen() {
  const { c } = useTheme();
  const [mode, setMode] = useState<'in' | 'up'>('in');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const validEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());

  async function submit() {
    setError(null);
    setInfo(null);
    if (!validEmail) return setError('Enter a valid email address.');
    setBusy(true);
    try {
      if (mode === 'in') {
        const e = await signIn(email, password);
        if (e) setError(e);
      } else {
        const r = await signUp(email, password);
        if (r.error) setError(r.error);
        else if (r.needsConfirmation) setInfo('Check your inbox to confirm your email, then sign in.');
      }
    } finally {
      setBusy(false);
    }
  }

  async function forgot() {
    if (!validEmail) return setError('Enter your email first.');
    const e = await resetPassword(email);
    if (e) setError(e);
    else setInfo('If an account exists, a reset link is on its way.');
  }

  return (
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1, backgroundColor: c.bg }}>
      <Screen edges={['top', 'bottom']}>
        <View style={{ gap: space.sm, marginTop: space.xxl }}>
          <Text variant="title1" accessibilityRole="header">DayFlow</Text>
          <Text muted>Plan your day, speak to schedule, and keep a record of what you finished.</Text>
        </View>
        <Segmented label="Account" value={mode} onChange={setMode} options={[{ value: 'in', label: 'Sign in' }, { value: 'up', label: 'Create account' }]} />
        <Field label="Email" value={email} onChangeText={setEmail} autoCapitalize="none" autoComplete="email" keyboardType="email-address" textContentType="emailAddress" />
        <Field label="Password" value={password} onChangeText={setPassword} secureTextEntry autoComplete={mode === 'in' ? 'current-password' : 'new-password'}
          textContentType={mode === 'in' ? 'password' : 'newPassword'} hint={mode === 'up' ? 'At least 8 characters' : undefined} />
        {error ? <Banner tone="danger" title={error} /> : null}
        {info ? <Banner tone="success" title={info} /> : null}
        <Button title={mode === 'in' ? 'Sign in' : 'Create account'} onPress={submit} loading={busy} disabled={!email || !password} />
        {mode === 'in' ? <Button kind="ghost" title="Forgot password?" onPress={forgot} /> : null}
        <View style={{ gap: space.xs }}>
          <Text variant="footnote" muted>
            Your account only stores your email for sign-in. Your calendar stays on this phone; spreadsheet sync goes directly to your own Google Drive.
          </Text>
          {config.privacyPolicyUrl ? <Button kind="ghost" title="Privacy policy" onPress={() => Linking.openURL(config.privacyPolicyUrl)} /> : null}
        </View>
      </Screen>
    </KeyboardAvoidingView>
  );
}
