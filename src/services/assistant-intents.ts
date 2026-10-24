import * as Device from 'expo-device';
import { isAvailable, removePendingInvocationAsync, useAppIntents, type AppIntentInvocation } from 'expo-app-intents';
import { router } from 'expo-router';
import { Platform } from 'react-native';

import { sanitizeAssistantText } from '../domain/assistant';

/** True on iPhones, where Siri and the Shortcuts app can call DayFlow (app-intents/*.swift). */
export const siriAvailable = isAvailable();

/** The assistants this phone is likely to have, for permission prompts and settings. */
export function assistantNames(): string {
  if (Platform.OS === 'ios') return 'Siri and the Shortcuts app';
  return /samsung/i.test(Device.manufacturer ?? '') ? 'Bixby, Gemini and other apps' : 'Gemini and other apps';
}

/** Where a Siri / Shortcuts invocation should take the user. Unknown intents are ignored. */
export function routeForIntent(inv: Pick<AppIntentInvocation, 'name' | 'params'>): { pathname: '/voice'; params?: { text: string } } | { pathname: '/' } | null {
  if (inv.name === 'showToday') return { pathname: '/' };
  if (inv.name !== 'addEvent') return null;
  const text = sanitizeAssistantText(inv.params?.text);
  return text ? { pathname: '/voice', params: { text } } : { pathname: '/voice' };
}

/**
 * Opens the screen for Siri requests. Mount only when the user is signed in and onboarded:
 * requests made earlier wait in the native queue until then. Only the newest request is
 * acted on, so a backlog cannot open a stack of screens.
 */
export function useAssistantIntents() {
  useAppIntents(async (pending, newIntent) => {
    const latest = newIntent ?? pending[pending.length - 1];
    for (const inv of pending) await removePendingInvocationAsync(inv.id).catch(() => undefined);
    if (newIntent) await removePendingInvocationAsync(newIntent.id).catch(() => undefined);
    const target = latest ? routeForIntent(latest) : null;
    // Defer one tick so the navigator has mounted on a cold start.
    if (target) setTimeout(() => router.navigate(target), 0);
  });
}
