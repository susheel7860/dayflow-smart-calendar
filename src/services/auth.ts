import 'react-native-url-polyfill/auto';

import { createClient, type Session, type SupabaseClient } from '@supabase/supabase-js';
import * as SecureStore from 'expo-secure-store';
import { AppState } from 'react-native';

import { authConfigured, config } from '../config';

/**
 * Supabase is used ONLY for account sign-in. No calendar data is sent to the server.
 * Sessions are kept in the OS keychain/keystore (SecureStore), chunked because some
 * platforms reject large values.
 */
const CHUNK = 1800;

const secureStorage = {
  async getItem(key: string) {
    const n = await SecureStore.getItemAsync(`${key}.n`);
    if (!n) return null;
    const parts: string[] = [];
    for (let i = 0; i < Number(n); i++) parts.push((await SecureStore.getItemAsync(`${key}.${i}`)) ?? '');
    return parts.join('');
  },
  async setItem(key: string, value: string) {
    await this.removeItem(key);
    const n = Math.ceil(value.length / CHUNK);
    for (let i = 0; i < n; i++) await SecureStore.setItemAsync(`${key}.${i}`, value.slice(i * CHUNK, (i + 1) * CHUNK));
    await SecureStore.setItemAsync(`${key}.n`, String(n));
  },
  async removeItem(key: string) {
    const n = Number((await SecureStore.getItemAsync(`${key}.n`)) ?? 0);
    for (let i = 0; i < n; i++) await SecureStore.deleteItemAsync(`${key}.${i}`);
    await SecureStore.deleteItemAsync(`${key}.n`);
  },
};

export const supabase: SupabaseClient | null = authConfigured
  ? createClient(config.supabaseUrl, config.supabaseAnonKey, {
      auth: { storage: secureStorage, storageKey: 'dayflow.auth', autoRefreshToken: true, persistSession: true, detectSessionInUrl: false },
    })
  : null;

if (supabase) {
  // Refresh tokens only while the app is in the foreground (Supabase RN guidance).
  AppState.addEventListener('change', (state) => {
    if (state === 'active') supabase.auth.startAutoRefresh();
    else supabase.auth.stopAutoRefresh();
  });
}

export type AuthUser = { id: string; email: string | null };

/** Stable local identity used when sign-in is not configured (development builds). */
export const LOCAL_DEV_USER: AuthUser = { id: 'local-dev', email: null };

export function userFromSession(s: Session | null): AuthUser | null {
  return s?.user ? { id: s.user.id, email: s.user.email ?? null } : null;
}

function friendly(message: string): string {
  if (/invalid login credentials/i.test(message)) return 'Email or password is incorrect.';
  if (/email not confirmed/i.test(message)) return 'Please confirm your email first — check your inbox.';
  if (/network|fetch/i.test(message)) return 'No connection. Check your internet and try again.';
  if (/rate limit/i.test(message)) return 'Too many attempts. Please wait a minute.';
  return message;
}

export async function signIn(email: string, password: string): Promise<string | null> {
  if (!supabase) return 'Sign-in is not configured.';
  const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
  return error ? friendly(error.message) : null;
}

export async function signUp(email: string, password: string): Promise<{ error: string | null; needsConfirmation: boolean }> {
  if (!supabase) return { error: 'Sign-in is not configured.', needsConfirmation: false };
  if (password.length < 8) return { error: 'Use at least 8 characters.', needsConfirmation: false };
  const { data, error } = await supabase.auth.signUp({ email: email.trim(), password });
  return { error: error ? friendly(error.message) : null, needsConfirmation: !error && !data.session };
}

export async function resetPassword(email: string): Promise<string | null> {
  if (!supabase) return 'Sign-in is not configured.';
  const { error } = await supabase.auth.resetPasswordForEmail(email.trim());
  return error ? friendly(error.message) : null;
}

export async function signOut(): Promise<void> {
  await supabase?.auth.signOut();
}

/** Permanently deletes the account on the server (Edge Function `delete-account`). Local data is wiped by the caller. */
export async function deleteAccount(): Promise<string | null> {
  if (!supabase) return null;
  const { error } = await supabase.functions.invoke('delete-account', { body: { confirm: 'DELETE' } });
  return error ? 'Could not delete the account. Check your connection and try again.' : null;
}
