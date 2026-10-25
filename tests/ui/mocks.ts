/**
 * Native-module mocks for UI tests. Everything else (repository, SQLite schema,
 * domain logic, sync worker) is real; SQLite runs in-memory via better-sqlite3.
 */
import { randomUUID } from 'node:crypto';

import { FakeGoogle } from '../helpers/fake-google';

export const fakeGoogle = new FakeGoogle();
export const speechListeners: Record<string, ((e: any) => void)[]> = {};
/** Options passed to each start(); set `installed` / `failOnDevice` to simulate a phone. */
export const speech = { starts: [] as any[], installed: ['en-US'] as string[], failOnDevice: false };
export const googleState = { signedIn: false, revoked: false, sheetsScope: false, signIns: 0, cancel: false };
export const secureValues: Record<string, string> = {};

jest.mock('expo-crypto', () => ({ randomUUID: () => require('node:crypto').randomUUID() }));
jest.mock('@expo/vector-icons/Ionicons', () => {
  const { Text } = require('react-native');
  const Icon = ({ name }: { name: string }) => require('react').createElement(Text, { accessibilityElementsHidden: true }, `[${name}]`);
  return { __esModule: true, default: Icon };
});
jest.mock('expo-haptics', () => ({ selectionAsync: async () => undefined, notificationAsync: async () => undefined, NotificationFeedbackType: { Success: 'success' } }));

/** App lock: tests set the next authentication result. */
export const biometrics = { level: 2, result: { success: true } as { success: boolean; error?: string }, prompts: 0 };
jest.mock('expo-local-authentication', () => ({
  SecurityLevel: { NONE: 0, SECRET: 1, BIOMETRIC_WEAK: 2, BIOMETRIC_STRONG: 3 },
  getEnrolledLevelAsync: async () => require('./mocks').biometrics.level,
  authenticateAsync: async () => {
    const b = require('./mocks').biometrics;
    b.prompts += 1;
    return b.result;
  },
}));
jest.mock('expo-app-intents', () => ({ isAvailable: () => false, useAppIntents: () => undefined, removePendingInvocationAsync: async () => undefined }));

jest.mock('@/data/expo-sqlite-db', () => ({
  openExpoDb: async () => {
    const { memoryDb } = require('../local-db/node-db');
    const db = await memoryDb();
    return { ...db, close: async () => undefined, deleteFile: async () => undefined };
  },
}));

jest.mock('expo-notifications', () => ({
  setNotificationHandler: jest.fn(),
  setNotificationChannelAsync: jest.fn(async () => null),
  getPermissionsAsync: jest.fn(async () => ({ status: 'granted', canAskAgain: true })),
  requestPermissionsAsync: jest.fn(async () => ({ status: 'granted' })),
  scheduleNotificationAsync: jest.fn(async () => `n-${Math.random()}`),
  cancelScheduledNotificationAsync: jest.fn(async () => undefined),
  cancelAllScheduledNotificationsAsync: jest.fn(async () => undefined),
  addNotificationResponseReceivedListener: jest.fn(() => ({ remove: jest.fn() })),
  AndroidImportance: { HIGH: 4 },
  SchedulableTriggerInputTypes: { DATE: 'date' },
}));

jest.mock('expo-calendar', () => ({
  getCalendarPermissions: async () => ({ granted: false }),
  requestCalendarPermissions: async () => ({ granted: false }),
  getCalendars: async () => [],
  listEvents: async () => [],
  EntityTypes: { EVENT: 'event' },
}));

jest.mock('@sentry/react-native', () => ({ init: () => undefined, close: async () => true, wrap: (c: unknown) => c }));

jest.mock('expo-speech-recognition', () => {
  const { speechListeners: l, speech: sp } = require('./mocks');
  const emit = (name: string, e: any) => (l[name] ?? []).forEach((f: any) => f(e));
  return {
    ExpoSpeechRecognitionModule: {
      requestPermissionsAsync: async () => ({ granted: true }),
      isRecognitionAvailable: () => true,
      supportsOnDeviceRecognition: () => true,
      getSupportedLocales: async () => ({ locales: ['en-US', 'hi-IN'], installedLocales: sp.installed }),
      start: (opts: any) => {
        sp.starts.push(opts);
        if (opts.requiresOnDeviceRecognition && sp.failOnDevice) {
          emit('error', { error: 'language-not-supported', message: 'not yet downloaded' });
          emit('end', {});
          return;
        }
        emit('start', {});
      },
      stop: () => undefined,
      abort: () => undefined,
    },
    useSpeechRecognitionEvent: (name: string, fn: (e: any) => void) => {
      const React = require('react');
      React.useEffect(() => {
        (l[name] ??= []).push(fn);
        return () => {
          l[name] = l[name].filter((x: any) => x !== fn);
        };
      });
    },
  };
});

jest.mock('@react-native-google-signin/google-signin', () => {
  const { googleState: g } = require('./mocks');
  const { Pressable, Text } = require('react-native');
  const React = require('react');
  const SCOPE = 'https://www.googleapis.com/auth/drive.file';
  // Sign-in grants name + email only; Sheets access is added later with addScopes.
  const user = () => ({ user: { id: '1234567890', email: 'me@example.com', name: 'Me' }, scopes: g.sheetsScope ? [SCOPE] : [] });
  const Button = ({ onPress, testID, disabled }: any) =>
    React.createElement(Pressable, { onPress, testID, disabled, accessibilityRole: 'button' }, React.createElement(Text, null, 'Sign in with Google'));
  Button.Size = { Icon: 2, Standard: 0, Wide: 1 };
  Button.Color = { Dark: 'dark', Light: 'light' };
  return {
    GoogleSigninButton: Button,
    GoogleSignin: {
      configure: jest.fn(),
      hasPlayServices: async () => true,
      signIn: async () => {
        g.signIns++;
        if (g.cancel) return { type: 'cancelled', data: null };
        g.signedIn = true; g.revoked = false; return { type: 'success', data: user() };
      },
      addScopes: async () => { g.sheetsScope = true; return { type: 'success', data: user() }; },
      signInSilently: async () => (g.signedIn && !g.revoked ? { type: 'success', data: user() } : { type: 'noSavedCredentialFound', data: null }),
      getCurrentUser: () => (g.signedIn && !g.revoked ? user() : null),
      getTokens: async () => { if (g.revoked) throw Object.assign(new Error('SIGN_IN_REQUIRED'), { code: 'SIGN_IN_REQUIRED' }); return { accessToken: 'token', idToken: null }; },
      revokeAccess: async () => { g.signedIn = false; g.sheetsScope = false; return null; },
      signOut: async () => { g.signedIn = false; return null; },
    },
    isSuccessResponse: (r: any) => r?.type === 'success',
    isErrorWithCode: (e: any) => !!e?.code,
    statusCodes: { SIGN_IN_REQUIRED: 'SIGN_IN_REQUIRED', IN_PROGRESS: 'IN_PROGRESS', PLAY_SERVICES_NOT_AVAILABLE: 'PLAY_SERVICES_NOT_AVAILABLE' },
  };
});

jest.mock('expo-secure-store', () => {
  const { secureValues: v } = require('./mocks');
  return {
    getItem: (k: string) => v[k] ?? null,
    setItem: (k: string, x: string) => void (v[k] = x),
    getItemAsync: async (k: string) => v[k] ?? null,
    setItemAsync: async (k: string, x: string) => void (v[k] = x),
    deleteItemAsync: async (k: string) => void delete v[k],
  };
});

jest.mock('expo-router', () => {
  const { router: r } = require('./router-mock');
  return { router: r, Stack: { Screen: () => null }, useLocalSearchParams: () => r.params, Link: () => null };
});

export const newId = randomUUID;
