import { GoogleSignin, isErrorWithCode, isSuccessResponse, statusCodes } from '@react-native-google-signin/google-signin';

import { config, googleConfigured } from '../config';
import { SyncError } from '../sync/sheets';

/**
 * Google access for Sheets, entirely on the device via the native Google SDK
 * (Credential Manager on Android, GoogleSignIn on iOS). The SDK stores and refreshes
 * tokens itself; nothing is sent to DayFlow servers.
 *
 * Scope: drive.file — DayFlow can only see spreadsheets it creates. It cannot read
 * any other file in the user's Drive.
 */
export const SHEETS_SCOPE = 'https://www.googleapis.com/auth/drive.file';

let configured = false;
/** Shared with sign-in. No scopes here: sign-in asks for name and email only. */
export function configureGoogle() {
  if (configured || !googleConfigured) return;
  GoogleSignin.configure({
    webClientId: config.googleWebClientId,
    iosClientId: config.googleIosClientId || undefined,
    offlineAccess: false,
  });
  configured = true;
}
const ensureConfigured = configureGoogle;

export async function connectGoogle(): Promise<{ email: string } | { error: string } | null> {
  if (!googleConfigured) return { error: 'Google integration is not configured in this build.' };
  ensureConfigured();
  try {
    await GoogleSignin.hasPlayServices({ showPlayServicesUpdateDialog: true });
    // Reuse the account the user signed in with; otherwise show the account picker.
    let res = GoogleSignin.getCurrentUser() ?? (await GoogleSignin.signInSilently().then((r) => (r.type === 'success' ? r.data : null)).catch(() => null));
    if (!res) {
      const picked = await GoogleSignin.signIn();
      if (!isSuccessResponse(picked)) return null; // user cancelled
      res = picked.data;
    }
    if (!res.scopes?.includes(SHEETS_SCOPE)) {
      const added = await GoogleSignin.addScopes({ scopes: [SHEETS_SCOPE] });
      if (!added || !isSuccessResponse(added)) return { error: 'Spreadsheet access was not granted.' };
    }
    return { email: res.user.email };
  } catch (e) {
    if (isErrorWithCode(e) && e.code === statusCodes.PLAY_SERVICES_NOT_AVAILABLE) return { error: 'Google Play services are unavailable on this device.' };
    if (isErrorWithCode(e) && e.code === statusCodes.IN_PROGRESS) return null;
    return { error: 'Could not connect to Google. Please try again.' };
  }
}

/** A fresh access token (the SDK refreshes as needed). Throws SyncError('auth') when access is gone. */
export async function googleAccessToken(): Promise<string> {
  ensureConfigured();
  try {
    if (!GoogleSignin.getCurrentUser()) {
      const silent = await GoogleSignin.signInSilently();
      if (silent.type !== 'success') throw new SyncError('Google account is disconnected. Reconnect Google Sheets.', 'auth', true);
    }
    const { accessToken } = await GoogleSignin.getTokens();
    return accessToken;
  } catch (e) {
    if (e instanceof SyncError) throw e;
    if (isErrorWithCode(e) && e.code === statusCodes.SIGN_IN_REQUIRED) {
      throw new SyncError('Google access expired. Reconnect Google Sheets.', 'auth', true);
    }
    throw new SyncError('Could not get Google access (network?)', 'transient', true);
  }
}

/** Revokes DayFlow's Google access and forgets the account on this device. */
export async function disconnectGoogle(): Promise<void> {
  ensureConfigured();
  try {
    await GoogleSignin.revokeAccess();
  } catch {
    // Already revoked or offline: still sign out locally.
  }
  await GoogleSignin.signOut().catch(() => undefined);
}
