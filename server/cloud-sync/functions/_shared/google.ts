/**
 * Google OAuth (server-side web flow) helpers. Runtime-agnostic; fetch is injected.
 *
 * Scope: `drive.file` lets DayFlow create spreadsheets and access only files it
 * created (or the user explicitly opened with it) — the least-privilege option.
 * Linking an arbitrary existing spreadsheet by URL requires the broader
 * `spreadsheets` scope; it is only requested when GOOGLE_ALLOW_EXISTING_SHEETS=true.
 */
import { decryptSecret, encryptSecret, type FetchLike, SyncError, type TokenProvider } from './sheets-sync.ts';

export const SCOPE_DRIVE_FILE = 'https://www.googleapis.com/auth/drive.file';
export const SCOPE_SPREADSHEETS = 'https://www.googleapis.com/auth/spreadsheets';
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke';

export interface GoogleConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  allowExistingSheets: boolean;
}

export function scopesFor(cfg: GoogleConfig): string[] {
  return ['openid', 'email', cfg.allowExistingSheets ? SCOPE_SPREADSHEETS : SCOPE_DRIVE_FILE];
}

export function buildAuthUrl(cfg: GoogleConfig, state: string): string {
  const q = new URLSearchParams({
    client_id: cfg.clientId,
    redirect_uri: cfg.redirectUri,
    response_type: 'code',
    scope: scopesFor(cfg).join(' '),
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'false',
    state,
  });
  return `${AUTH_URL}?${q}`;
}

function form(body: Record<string, string>) {
  return { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body).toString() };
}

export interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  scope: string;
  id_token?: string;
}

export async function exchangeCode(fetchFn: FetchLike, cfg: GoogleConfig, code: string): Promise<TokenResponse> {
  const res = await fetchFn(TOKEN_URL, form({
    code, client_id: cfg.clientId, client_secret: cfg.clientSecret, redirect_uri: cfg.redirectUri, grant_type: 'authorization_code',
  }));
  if (!res.ok) throw new Error(`Token exchange failed (${res.status})`);
  return res.json();
}

export async function refreshAccessToken(fetchFn: FetchLike, cfg: Pick<GoogleConfig, 'clientId' | 'clientSecret'>, refreshToken: string) {
  let res;
  try {
    res = await fetchFn(TOKEN_URL, form({ client_id: cfg.clientId, client_secret: cfg.clientSecret, refresh_token: refreshToken, grant_type: 'refresh_token' }));
  } catch (e) {
    throw new SyncError(`Network error refreshing token: ${(e as Error).message}`, 'transient', true);
  }
  if (res.ok) return (await res.json()) as TokenResponse;
  const body = await res.json().catch(() => ({}));
  if (res.status === 400 && (body.error === 'invalid_grant' || body.error === 'unauthorized_client')) {
    throw new SyncError('Google access was revoked or expired. Reconnect Google Sheets.', 'auth', true);
  }
  throw new SyncError(`Token refresh failed (${res.status})`, 'transient', true);
}

export async function revokeToken(fetchFn: FetchLike, token: string): Promise<void> {
  await fetchFn(REVOKE_URL, form({ token })).catch(() => undefined);
}

/** Email from the id_token payload (already validated by TLS to Google's token endpoint). */
export function emailFromIdToken(idToken?: string): string | null {
  if (!idToken) return null;
  try {
    const payload = JSON.parse(atob(idToken.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    return typeof payload.email === 'string' ? payload.email : null;
  } catch {
    return null;
  }
}

export interface SecretStore {
  get(integrationId: string): Promise<{ refresh_token_cipher: string; access_token_cipher: string | null; access_token_expires_at: string | null } | null>;
  storeAccess(integrationId: string, cipher: string, expiresAt: string): Promise<void>;
}

/** Caches encrypted access tokens; refreshes 2 minutes before expiry. */
export class EncryptedTokenProvider implements TokenProvider {
  constructor(
    private store: SecretStore,
    private fetchFn: FetchLike,
    private cfg: Pick<GoogleConfig, 'clientId' | 'clientSecret'>,
    private key: string,
    private now: () => number = () => Date.now(),
  ) {}

  async accessToken(integrationId: string): Promise<string> {
    const s = await this.store.get(integrationId);
    if (!s) throw new SyncError('Google Sheets is not connected', 'auth', true);
    if (s.access_token_cipher && s.access_token_expires_at && Date.parse(s.access_token_expires_at) - 120_000 > this.now()) {
      return decryptSecret(s.access_token_cipher, this.key);
    }
    const refresh = await decryptSecret(s.refresh_token_cipher, this.key);
    const t = await refreshAccessToken(this.fetchFn, this.cfg, refresh);
    const expires = new Date(this.now() + t.expires_in * 1000).toISOString();
    await this.store.storeAccess(integrationId, await encryptSecret(t.access_token, this.key), expires);
    return t.access_token;
  }
}
