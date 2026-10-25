import { GoogleSignin, isErrorWithCode, isSuccessResponse, statusCodes } from '@react-native-google-signin/google-signin';
import * as SecureStore from 'expo-secure-store';

import { googleConfigured } from '../config';
import { configureGoogle } from './google';

/**
 * Sign-in without a DayFlow server. "Continue with Google" uses the phone's Google account
 * (name and email only; Drive access is asked for later, only if the user connects Sheets).
 * "Continue without an account" uses one local profile. Either way the session is kept in
 * the OS keystore and nothing is sent to us. The account only chooses which on-device
 * calendar to open; there is no server data for it to protect.
 */
export type AuthUser = { id: string; email: string | null; name?: string | null; kind: 'google' | 'local' };

/** Same id as the old development profile, so existing local calendars open unchanged. */
export const LOCAL_USER: AuthUser = { id: 'local-dev', email: null, kind: 'local' };

const KEY = 'dayflow.session';
type Listener = (u: AuthUser | null) => void;
const listeners = new Set<Listener>();

export function onAuthChange(fn: Listener): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

async function setSession(u: AuthUser | null) {
  if (u) await SecureStore.setItemAsync(KEY, JSON.stringify(u));
  else await SecureStore.deleteItemAsync(KEY);
  listeners.forEach((fn) => fn(u));
}

export async function currentUser(): Promise<AuthUser | null> {
  try {
    const raw = await SecureStore.getItemAsync(KEY);
    if (!raw) return null;
    const u = JSON.parse(raw) as Partial<AuthUser>;
    if (typeof u.id !== 'string' || (u.kind !== 'google' && u.kind !== 'local')) return null;
    return { id: u.id, email: u.email ?? null, name: u.name ?? null, kind: u.kind };
  } catch {
    return null;
  }
}

/** null = the user closed the account picker. */
export async function signInWithGoogle(): Promise<AuthUser | { error: string } | null> {
  if (!googleConfigured) return { error: 'Google sign-in is not set up in this build.' };
  configureGoogle();
  try {
    await GoogleSignin.hasPlayServices({ showPlayServicesUpdateDialog: true });
    const res = await GoogleSignin.signIn();
    if (!isSuccessResponse(res)) return null;
    const g = res.data.user;
    // Prefix keeps Google profiles apart from the local profile's database file.
    const user: AuthUser = { id: `g-${g.id}`, email: g.email, name: g.name ?? null, kind: 'google' };
    await setSession(user);
    return user;
  } catch (e) {
    if (isErrorWithCode(e) && e.code === statusCodes.IN_PROGRESS) return null;
    if (isErrorWithCode(e) && e.code === statusCodes.PLAY_SERVICES_NOT_AVAILABLE) {
      return { error: 'Google Play services are not available on this phone. Continue without an account instead.' };
    }
    return { error: 'Could not sign in with Google. Check your connection and try again.' };
  }
}

export async function continueWithoutAccount(): Promise<AuthUser> {
  await setSession(LOCAL_USER);
  return LOCAL_USER;
}

/** Leaves the Google account connected to the phone; the next sign-in is one tap. */
export async function signOut(): Promise<void> {
  if (googleConfigured) {
    configureGoogle();
    await GoogleSignin.signOut().catch(() => undefined);
  }
  await setSession(null);
}

/**
 * "Delete account": there is no server account, so this removes DayFlow's access to the
 * Google account and ends the session. The caller wipes the on-device calendar.
 */
export async function deleteAccount(): Promise<void> {
  if (googleConfigured) {
    configureGoogle();
    await GoogleSignin.revokeAccess().catch(() => undefined);
    await GoogleSignin.signOut().catch(() => undefined);
  }
  await setSession(null);
}
