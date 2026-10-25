import { DarkTheme, DefaultTheme, Stack, ThemeProvider, router } from 'expo-router';
import * as Network from 'expo-network';
import * as Notifications from 'expo-notifications';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import { useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';

import { AppLockGate } from '@/features/app-lock-gate';
import { useAssistantIntents } from '@/services/assistant-intents';
import { initCrashReports, wrapRoot } from '@/services/crash-reports';
import { currentUser, onAuthChange, type AuthUser } from '@/services/auth';
import { actions, useApp } from '@/state/app-store';
import { Loading } from '@/ui/components';
import { useTheme } from '@/ui/theme';

initCrashReports();
SplashScreen.preventAutoHideAsync().catch(() => undefined);

// Screens opened from a link, shortcut or Siri get Today underneath, so Back stays in the app.
export const unstable_settings = { anchor: '(tabs)' };

function RootLayout() {
  const [booted, setBooted] = useState(false);
  const signedIn = useApp((s) => !!s.services);
  const onboarded = useApp((s) => s.onboarded);
  const { c, dark } = useTheme();

  // Session (kept on the phone) → per-account local database.
  useEffect(() => {
    let cancelled = false;
    let queue = Promise.resolve();
    // Serialised so a quick sign-out → sign-in cannot open two databases at once.
    const open = (user: AuthUser | null) => {
      queue = queue.then(async () => {
        if (user) await useApp.getState().openForUser(user);
        else await useApp.getState().close();
        if (!cancelled) setBooted(true);
      }).catch(() => {
        if (!cancelled) setBooted(true);
      });
    };
    const off = onAuthChange(open);
    void currentUser().then(open);
    return () => {
      cancelled = true;
      off();
    };
  }, []);

  useEffect(() => {
    if (booted) SplashScreen.hideAsync().catch(() => undefined);
  }, [booted]);

  // Connectivity & foreground refresh (mark missed, reminders, pending sheet rows).
  useEffect(() => {
    Network.getNetworkStateAsync().then((s) => useApp.getState().setOnline(s.isInternetReachable ?? s.isConnected ?? true)).catch(() => undefined);
    const net = Network.addNetworkStateListener((s) => useApp.getState().setOnline(s.isInternetReachable ?? s.isConnected ?? true));
    const app = AppState.addEventListener('change', (st) => {
      if (st === 'active' && useApp.getState().services) void actions.refresh();
    });
    const tap = Notifications.addNotificationResponseReceivedListener((r) => {
      const id = r.notification.request.content.data?.eventId;
      if (typeof id === 'string') router.push({ pathname: '/event/[id]', params: { id } });
    });
    return () => {
      net.remove();
      app.remove();
      tap.remove();
    };
  }, []);

  const navTheme = dark ? DarkTheme : DefaultTheme;
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <SafeAreaProvider>
        <ThemeProvider value={{ ...navTheme, colors: { ...navTheme.colors, background: c.bg, card: c.surface, text: c.text, border: c.border, primary: c.accent } }}>
          <StatusBar style={dark ? 'light' : 'dark'} />
          {!booted ? <Loading /> : (
            <AppLockGate>
              <Stack screenOptions={{ headerShadowVisible: false, headerStyle: { backgroundColor: c.bg }, headerTintColor: c.accent, headerTitleStyle: { color: c.text }, contentStyle: { backgroundColor: c.bg } }}>
                <Stack.Protected guard={!signedIn}>
                  <Stack.Screen name="sign-in" options={{ headerShown: false }} />
                </Stack.Protected>
                <Stack.Protected guard={signedIn && !onboarded}>
                  <Stack.Screen name="onboarding" options={{ headerShown: false }} />
                </Stack.Protected>
                <Stack.Protected guard={signedIn && onboarded}>
                  <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
                  <Stack.Screen name="event/new" options={{ presentation: 'modal', title: 'New event' }} />
                  <Stack.Screen name="event/[id]" options={{ title: '' }} />
                  <Stack.Screen name="event/edit/[id]" options={{ presentation: 'modal', title: 'Edit event' }} />
                  <Stack.Screen name="voice" options={{ presentation: 'modal', title: 'Voice assistant' }} />
                  <Stack.Screen name="integrations" options={{ title: 'Google Sheets' }} />
                  <Stack.Screen name="categories" options={{ title: 'Categories' }} />
                  <Stack.Screen name="assistants" options={{ title: 'Assistants & shortcuts' }} />
                </Stack.Protected>
              </Stack>
              {signedIn && onboarded ? <AssistantBridge /> : null}
            </AppLockGate>
          )}
        </ThemeProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}

export default wrapRoot(RootLayout);

/** Siri / Shortcuts requests (iOS). Mounted only once the user can see their calendar. */
function AssistantBridge() {
  useAssistantIntents();
  return null;
}
