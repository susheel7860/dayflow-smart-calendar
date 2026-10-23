// Account data rights: export everything, or permanently delete the account.
import { revokeToken } from '../_shared/google.ts';
import { adminClient, corsHeaders, env, fail, fetchFn, json, log, requireUser, secretStore } from '../_shared/http.ts';
import { decryptSecret } from '../_shared/sheets-sync.ts';

const TABLES = ['profiles', 'calendars', 'categories', 'event_series', 'events', 'event_reminders', 'recurrence_exceptions',
  'completion_records', 'integrations', 'sync_jobs', 'audit_log'] as const;

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });
  const user = await requireUser(req);
  if (!user) return fail('UNAUTHORIZED', 'Sign in required', 401);
  const body = await req.json().catch(() => ({}));
  const db = adminClient();

  if (body.action === 'export') {
    const out: Record<string, unknown> = { exportedAt: new Date().toISOString(), userId: user.id };
    for (const t of TABLES) {
      const { data, error } = await db.from(t).select('*').eq(t === 'profiles' ? 'id' : 'user_id', user.id);
      if (error) return fail('UNKNOWN', 'Export failed', 500);
      out[t] = data;
    }
    return json({ ok: true, data: out });
  }

  if (body.action === 'delete') {
    if (body.confirm !== 'DELETE') return fail('VALIDATION', 'Confirmation required');
    const { data: integ } = await db.from('integrations').select('id').eq('user_id', user.id).maybeSingle();
    if (integ) {
      const s = await secretStore(db).get(integ.id);
      if (s) await revokeToken(fetchFn, await decryptSecret(s.refresh_token_cipher, env('TOKEN_ENCRYPTION_KEY')));
    }
    // Cascades to every user-owned row (FKs on auth.users ... on delete cascade).
    const { error } = await db.auth.admin.deleteUser(user.id);
    if (error) return fail('UNKNOWN', 'Deletion failed', 500);
    log('account.deleted', { user: user.id });
    return json({ ok: true });
  }

  return fail('VALIDATION', 'Unknown action');
});
