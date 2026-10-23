// Background worker: drains the sync outbox. Invoke on a schedule (pg_cron + pg_net,
// see docs/DEPLOYMENT.md) with `Authorization: Bearer <SYNC_WORKER_SECRET>`.
// Deployed with verify_jwt = false; the shared secret authenticates the scheduler.
import { EncryptedTokenProvider } from '../_shared/google.ts';
import { adminClient, env, fail, fetchFn, googleConfig, json, log, secretStore, workerDb } from '../_shared/http.ts';
import { runSyncPass } from '../_shared/sheets-sync.ts';

const BUDGET_MS = 40_000;

Deno.serve(async (req) => {
  const auth = req.headers.get('Authorization') ?? '';
  if (!timingSafeEqual(auth, `Bearer ${env('SYNC_WORKER_SECRET')}`)) return fail('UNAUTHORIZED', 'Bad worker secret', 401);

  const db = adminClient();
  const tokens = new EncryptedTokenProvider(secretStore(db), fetchFn, googleConfig(), env('TOKEN_ENCRYPTION_KEY'));
  const workerId = `cron:${crypto.randomUUID()}`;
  const started = Date.now();
  const total = { passes: 0, claimed: 0, synced: 0, retried: 0, failed: 0 };
  while (Date.now() - started < BUDGET_MS) {
    const r = await runSyncPass({ db: workerDb(db), tokens, fetchFn, workerId, limit: 25, log });
    total.passes++;
    total.claimed += r.claimed;
    total.synced += r.synced;
    total.retried += r.retried;
    total.failed += r.failed;
    if (r.claimed === 0) break;
  }
  log('worker.done', total);
  return json({ ok: true, ...total });
});

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
