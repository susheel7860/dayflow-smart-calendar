// Google Sheets integration management (called by the app with the user's JWT).
// Actions: start | create_spreadsheet | link_spreadsheet | disconnect | sync_now
import { buildAuthUrl, EncryptedTokenProvider, revokeToken } from '../_shared/google.ts';
import {
  adminClient, corsHeaders, env, fail, fetchFn, googleConfig, isAllowedAppRedirect, json, log, requireUser, secretStore, workerDb,
} from '../_shared/http.ts';
import { decryptSecret, runSyncPass, SheetsClient, SyncError } from '../_shared/sheets-sync.ts';

const SHEET = 'Completed';

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  if (req.method !== 'POST') return fail('METHOD', 'POST only', 405);
  const user = await requireUser(req);
  if (!user) return fail('UNAUTHORIZED', 'Sign in required', 401);
  const body = await req.json().catch(() => ({}));
  const db = adminClient();

  try {
    switch (body.action) {
      case 'start': {
        const appRedirect = String(body.appRedirect ?? '');
        if (!isAllowedAppRedirect(appRedirect)) return fail('VALIDATION', 'Redirect not allowed');
        const mode = body.mode === 'link' ? 'link' : 'create';
        const { data: state, error } = await db.rpc('worker_create_oauth_state', { p_user_id: user.id, p_mode: mode, p_app_redirect: appRedirect });
        if (error) throw error;
        return json({ ok: true, authUrl: buildAuthUrl(googleConfig(), state as string), allowExisting: googleConfig().allowExistingSheets });
      }

      case 'create_spreadsheet':
      case 'link_spreadsheet': {
        const integ = await integration(db, user.id);
        if (!integ || integ.status !== 'connected') return fail('NOT_CONNECTED', 'Connect Google first');
        const token = await tokens(db).accessToken(integ.id);
        const sheets = new SheetsClient(fetchFn, token);
        let id: string;
        let url: string;
        if (body.action === 'create_spreadsheet') {
          ({ id, url } = await sheets.createSpreadsheet(String(body.title ?? 'DayFlow – Completed activities').slice(0, 100), SHEET));
        } else {
          if (!googleConfig().allowExistingSheets) return fail('UNSUPPORTED', 'Linking existing spreadsheets is disabled on this server.');
          const match = /\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/.exec(String(body.url ?? '')) ?? /^([a-zA-Z0-9-_]{20,})$/.exec(String(body.url ?? ''));
          if (!match) return fail('VALIDATION', 'Paste a Google Sheets link');
          id = match[1];
          const meta = await sheets.getSpreadsheet(id);
          url = meta.url;
          if (!meta.sheets.includes(SHEET)) await sheets.addSheet(id, SHEET);
        }
        await sheets.ensureHeader(id, SHEET);
        const { error } = await db.rpc('worker_set_destination', { p_user_id: user.id, p_spreadsheet_id: id, p_url: url, p_sheet: SHEET });
        if (error) throw error;
        log('sheets.destination', { user: user.id });
        return json({ ok: true, spreadsheetId: id, spreadsheetUrl: url });
      }

      case 'disconnect': {
        const integ = await integration(db, user.id);
        if (integ) {
          const secret = await secretStore(db).get(integ.id);
          if (secret) await revokeToken(fetchFn, await decryptSecret(secret.refresh_token_cipher, env('TOKEN_ENCRYPTION_KEY')));
          const { error } = await db.rpc('worker_disconnect', { p_user_id: user.id });
          if (error) throw error;
        }
        return json({ ok: true });
      }

      case 'sync_now': {
        const result = await runSyncPass({ db: workerDb(db), tokens: tokens(db), fetchFn, workerId: `on-demand:${crypto.randomUUID()}`, limit: 25, log });
        return json({ ok: true, ...result });
      }

      default:
        return fail('VALIDATION', 'Unknown action');
    }
  } catch (e) {
    if (e instanceof SyncError) return fail(e.code === 'auth' ? 'NEEDS_REAUTH' : 'SHEETS_ERROR', e.message, e.code === 'auth' ? 401 : 502);
    log('sheets.error', { message: (e as Error).message });
    return fail('UNKNOWN', 'Something went wrong', 500);
  }
});

async function integration(db: ReturnType<typeof adminClient>, userId: string) {
  const { data } = await db.from('integrations').select('id, status').eq('user_id', userId).eq('provider', 'google_sheets').maybeSingle();
  return data as { id: string; status: string } | null;
}

function tokens(db: ReturnType<typeof adminClient>) {
  const cfg = googleConfig();
  return new EncryptedTokenProvider(secretStore(db), fetchFn, cfg, env('TOKEN_ENCRYPTION_KEY'));
}
