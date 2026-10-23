// OAuth redirect target registered in Google Cloud. Deployed with verify_jwt = false
// (Google calls it from the browser); the one-time `state` binds the request to a user.
import { emailFromIdToken, exchangeCode } from '../_shared/google.ts';
import { adminClient, env, fetchFn, googleConfig, log } from '../_shared/http.ts';
import { encryptSecret, SheetsClient } from '../_shared/sheets-sync.ts';

Deno.serve(async (req) => {
  const url = new URL(req.url);
  const state = url.searchParams.get('state') ?? '';
  const code = url.searchParams.get('code');
  const db = adminClient();

  const { data: rows } = await db.rpc('worker_consume_oauth_state', { p_state: state });
  const st = rows?.[0] as { user_id: string; mode: string; app_redirect: string } | undefined;
  if (!st) return page('This sign-in link expired. Return to DayFlow and try again.', 400);

  const back = (status: string, extra: Record<string, string> = {}) => {
    const target = new URL(st.app_redirect);
    target.searchParams.set('status', status);
    for (const [k, v] of Object.entries(extra)) target.searchParams.set(k, v);
    return Response.redirect(target.toString(), 302);
  };

  if (!code) return back('cancelled');
  try {
    const cfg = googleConfig();
    const t = await exchangeCode(fetchFn, cfg, code);
    if (!t.refresh_token) return back('error', { reason: 'no_refresh_token' });
    const key = env('TOKEN_ENCRYPTION_KEY');
    const expires = new Date(Date.now() + t.expires_in * 1000).toISOString();
    const { error } = await db.rpc('worker_save_integration', {
      p_user_id: st.user_id, p_email: emailFromIdToken(t.id_token), p_scope: t.scope,
      p_refresh_cipher: await encryptSecret(t.refresh_token, key), p_access_cipher: await encryptSecret(t.access_token, key), p_access_expires: expires,
    });
    if (error) throw error;

    if (st.mode === 'create') {
      const { data: existing } = await db.from('integrations').select('spreadsheet_id').eq('user_id', st.user_id).eq('provider', 'google_sheets').single();
      if (!existing?.spreadsheet_id) {
        const sheets = new SheetsClient(fetchFn, t.access_token);
        const created = await sheets.createSpreadsheet('DayFlow – Completed activities', 'Completed');
        await sheets.ensureHeader(created.id, 'Completed');
        await db.rpc('worker_set_destination', { p_user_id: st.user_id, p_spreadsheet_id: created.id, p_url: created.url, p_sheet: 'Completed' });
      }
    }
    log('oauth.connected', { user: st.user_id });
    return back('connected');
  } catch (e) {
    log('oauth.error', { user: st.user_id, message: (e as Error).message });
    return back('error');
  }
});

function page(message: string, status: number) {
  const safe = message.replace(/[<>&]/g, '');
  return new Response(`<!doctype html><meta name="viewport" content="width=device-width"><title>DayFlow</title><p style="font-family:system-ui;padding:24px">${safe}</p>`, {
    status, headers: { 'Content-Type': 'text/html; charset=utf-8' },
  });
}
