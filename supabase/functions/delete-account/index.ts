// The only server-side code DayFlow needs: permanent account deletion (required by
// Google Play and the App Store). Calendar data lives on the device and is wiped there.
// Deploy: supabase functions deploy delete-account
import { createClient } from 'npm:@supabase/supabase-js@2';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ ok: false, code: 'METHOD' }, 405);

  const token = req.headers.get('Authorization')?.replace(/^Bearer\s+/i, '');
  if (!token) return json({ ok: false, code: 'UNAUTHORIZED' }, 401);
  const body = await req.json().catch(() => ({}));
  if (body.confirm !== 'DELETE') return json({ ok: false, code: 'VALIDATION', message: 'Confirmation required' }, 400);

  const admin = createClient(Deno.env.get('SUPABASE_URL')!, Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!, { auth: { persistSession: false } });
  // Identify the caller from their JWT — never from the request body.
  const { data, error } = await admin.auth.getUser(token);
  if (error || !data.user) return json({ ok: false, code: 'UNAUTHORIZED' }, 401);

  const { error: delError } = await admin.auth.admin.deleteUser(data.user.id);
  if (delError) {
    console.log(JSON.stringify({ event: 'account.delete_failed', user: data.user.id }));
    return json({ ok: false, code: 'UNKNOWN' }, 500);
  }
  console.log(JSON.stringify({ event: 'account.deleted', user: data.user.id }));
  return json({ ok: true });
});
