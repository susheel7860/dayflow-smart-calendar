-- Run once per environment in the Supabase SQL editor after deploying functions
-- (requires the pg_cron and pg_net extensions, available on Supabase).
-- Replace <PROJECT_REF> and store the worker secret in Vault first:
--   select vault.create_secret('<SYNC_WORKER_SECRET>', 'sync_worker_secret');

create extension if not exists pg_cron;
create extension if not exists pg_net;

-- Drain the spreadsheet outbox every minute.
select cron.schedule('dayflow-sheets-sync', '* * * * *', $$
  select net.http_post(
    url := 'https://<PROJECT_REF>.supabase.co/functions/v1/sheets-sync-worker',
    headers := jsonb_build_object('Authorization', 'Bearer ' ||
      (select decrypted_secret from vault.decrypted_secrets where name = 'sync_worker_secret'))
  )
$$);

-- Mark planned events that ended more than 12 hours ago as missed.
select cron.schedule('dayflow-mark-missed', '*/15 * * * *', $$ select private.mark_missed_events() $$);

-- Keep 12 months of occurrences materialized for open-ended series.
select cron.schedule('dayflow-extend-series', '17 3 * * *', $$ select private.extend_series_horizons() $$);
