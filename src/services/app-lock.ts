import * as LocalAuthentication from 'expo-local-authentication';
import { Platform } from 'react-native';

/** Re-lock after the app has been in the background this long. */
export const LOCK_AFTER_MS = 30_000;

/** App lock needs some screen lock on the phone (fingerprint, face, PIN, pattern or password). */
export async function canUseAppLock(): Promise<boolean> {
  if (Platform.OS === 'web') return false;
  try {
    return (await LocalAuthentication.getEnrolledLevelAsync()) !== LocalAuthentication.SecurityLevel.NONE;
  } catch {
    return false;
  }
}

export type UnlockResult = 'ok' | 'cancelled' | 'unavailable';

/**
 * Asks for fingerprint / face, falling back to the phone's PIN or passcode.
 * 'unavailable' means the phone no longer has any screen lock.
 */
export async function authenticate(reason: string): Promise<UnlockResult> {
  try {
    const r = await LocalAuthentication.authenticateAsync({ promptMessage: reason, cancelLabel: 'Cancel', disableDeviceFallback: false });
    if (r.success) return 'ok';
    return r.error === 'not_enrolled' || r.error === 'passcode_not_set' || r.error === 'not_available' ? 'unavailable' : 'cancelled';
  } catch {
    return 'cancelled';
  }
}
