// Shared Edge Function plumbing (Deno). Secrets come from `supabase secrets set`.
import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2';

import type { GoogleConfig } from './google.ts';
import type { ClaimedJob, FetchLike, WorkerDb } from './sheets-sync.ts';
import type { SecretStore } from './google.ts';

export const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
};

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
}

export function fail(code: string, message: string, status = 400): Response {
  return json({ ok: false, code, message }, status);
}

export function env(name: string, fallback?: string): string {
  const v = Deno.env.get(name) ?? fallback;
  if (v === undefined) throw new Error(`Missing environment variable ${name}`);
  return v;
}

export function adminClient(): SupabaseClient {
  return createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } });
}

/** Resolve the caller from their JWT. Never trust a user id sent in the body. */
export async function requireUser(req: Request): Promise<{ id: string; email?: string } | null> {
  const token = req.headers.get('Authorization')?.replace(/^Bearer\s+/i, '');
  if (!token) return null;
  const { data, error } = await adminClient().auth.getUser(token);
  if (error || !data.user) return null;
  return { id: data.user.id, email: data.user.email ?? undefined };
}

export function googleConfig(): GoogleConfig {
  return {
    clientId: env('GOOGLE_OAUTH_CLIENT_ID'),
    clientSecret: env('GOOGLE_OAUTH_CLIENT_SECRET'),
    redirectUri: env('GOOGLE_OAUTH_REDIRECT_URI'),
    allowExistingSheets: env('GOOGLE_ALLOW_EXISTING_SHEETS', 'false') === 'true',
  };
}

/** Only redirect back into our own app (prevents open redirects). */
export function isAllowedAppRedirect(url: string): boolean {
  const prefixes = env('APP_REDIRECT_PREFIXES', 'dayflow://').split(',').map((s) => s.trim()).filter(Boolean);
  return prefixes.some((p) => url.startsWith(p));
}

export const fetchFn: FetchLike = (url, init) => fetch(url, init);

export function log(event: string, data: Record<string, unknown> = {}) {
  // Structured, privacy-aware logs: ids and codes only, never tokens or event content.
  console.log(JSON.stringify({ ts: new Date().toISOString(), event, ...data }));
}

export function workerDb(db: SupabaseClient): WorkerDb {
  return {
    async claim(workerId, limit) {
      const { data, error } = await db.rpc('worker_claim_sync_jobs', { p_worker: workerId, p_limit: limit });
      if (error) throw error;
      return (data ?? []) as ClaimedJob[];
    },
    async complete(jobId, revision, sheetRow) {
      const { data, error } = await db.rpc('worker_complete_sync_job', { p_job_id: jobId, p_revision: revision, p_sheet_row: sheetRow });
      if (error) throw error;
      return data as string;
    },
    async fail(jobId, message, code, retryable) {
      const { data, error } = await db.rpc('worker_fail_sync_job', { p_job_id: jobId, p_error: message, p_code: code, p_retryable: retryable });
      if (error) throw error;
      return data as string;
    },
  };
}

export function secretStore(db: SupabaseClient): SecretStore {
  return {
    async get(integrationId) {
      const { data, error } = await db.rpc('worker_get_secret', { p_integration_id: integrationId });
      if (error) throw error;
      return (data?.[0] as Awaited<ReturnType<SecretStore['get']>>) ?? null;
    },
    async storeAccess(integrationId, cipher, expiresAt) {
      const { error } = await db.rpc('worker_store_access_token', { p_integration_id: integrationId, p_access_cipher: cipher, p_expires: expiresAt });
      if (error) throw error;
    },
  };
}
