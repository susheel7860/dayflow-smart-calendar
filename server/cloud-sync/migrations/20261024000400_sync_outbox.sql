-- Durable spreadsheet synchronization (transactional outbox).
--
-- * A trigger on public.events writes/bumps one job per (event, target) in the
--   SAME transaction as the completion, so a committed completion always has a
--   job, and a rolled-back one never does.
-- * The job carries a snapshot `payload` and a monotonically increasing
--   `revision`. Workers report the revision they wrote; if the event changed
--   meanwhile the job goes back to pending instead of being marked synced.
-- * Workers claim jobs with FOR UPDATE SKIP LOCKED; jobs stuck in `syncing`
--   (worker crash / restart) are reclaimed after a lease timeout.
-- * Spreadsheet writes are idempotent upserts keyed by event id (see
--   supabase/functions/_shared/sheets-sync.ts), so retries never duplicate rows.

create table public.sync_jobs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  -- No FK: the job must survive event deletion so the sheet row can be marked deleted.
  event_id uuid not null,
  target text not null default 'google_sheets' check (target in ('google_sheets')),
  op text not null default 'upsert' check (op in ('upsert', 'mark_deleted')),
  payload jsonb not null,
  revision int not null default 1,
  synced_revision int,
  status public.sync_status not null default 'pending',
  attempts int not null default 0,
  max_attempts int not null default 8,
  next_attempt_at timestamptz not null default now(),
  locked_at timestamptz,
  locked_by text,
  last_error text,
  last_error_code text,
  sheet_row int,
  synced_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (event_id, target)
);
create index sync_jobs_claim on public.sync_jobs (next_attempt_at) where status in ('pending', 'syncing');
create index sync_jobs_user_status on public.sync_jobs (user_id, status);
create trigger sync_jobs_touch before update on public.sync_jobs
  for each row execute function private.touch_updated_at();

alter table public.sync_jobs enable row level security;
grant select on public.sync_jobs to authenticated;
grant all on public.sync_jobs to service_role;
create policy sync_jobs_select on public.sync_jobs for select to authenticated using (user_id = (select auth.uid()));

-- ---------------------------------------------------------------------------
-- Outbox trigger
-- ---------------------------------------------------------------------------
create or replace function private.sync_payload(e public.events, p_deleted boolean default false) returns jsonb
language sql stable as $$
  select jsonb_build_object(
    'eventId', e.id, 'seriesId', e.series_id, 'originalStart', private.iso(e.original_start),
    'title', e.title,
    'category', (select c.name from public.categories c where c.id = e.category_id),
    'scheduledStart', private.iso(e.start_at), 'scheduledEnd', private.iso(e.end_at),
    'completedAt', private.iso(e.completed_at),
    'plannedMinutes', (extract(epoch from e.end_at - e.start_at) / 60)::int,
    'actualMinutes', e.actual_duration_minutes,
    'status', case when p_deleted then 'deleted' else e.status::text end,
    'priority', e.priority, 'notes', e.completion_notes, 'source', e.source,
    'timeZone', e.time_zone, 'updatedAt', private.iso(now()))
$$;

create or replace function private.events_sync_outbox() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  has_job boolean;
begin
  if tg_op = 'DELETE' then
    update public.sync_jobs set op = 'mark_deleted', payload = private.sync_payload(old, true), revision = revision + 1,
      status = case when status = 'syncing' then 'syncing'::public.sync_status else 'pending' end,
      attempts = 0, next_attempt_at = now(), last_error = null
    where event_id = old.id;
    return old;
  end if;

  has_job := exists (select 1 from public.sync_jobs where event_id = new.id);
  if not (new.status = 'completed' or has_job) then return new; end if;
  if tg_op = 'UPDATE' and has_job and (old.title, old.category_id, old.start_at, old.end_at, old.completed_at,
      old.actual_duration_minutes, old.status, old.priority, old.completion_notes)
      is not distinct from (new.title, new.category_id, new.start_at, new.end_at, new.completed_at,
      new.actual_duration_minutes, new.status, new.priority, new.completion_notes) then
    return new;
  end if;

  insert into public.sync_jobs (user_id, event_id, payload)
    values (new.user_id, new.id, private.sync_payload(new))
  on conflict (event_id, target) do update set
    op = 'upsert', payload = excluded.payload, revision = public.sync_jobs.revision + 1,
    status = case when public.sync_jobs.status = 'syncing' then 'syncing'::public.sync_status else 'pending' end,
    attempts = 0, next_attempt_at = now(), last_error = null, last_error_code = null;
  return new;
end $$;

create trigger events_sync_outbox after insert or update or delete on public.events
  for each row execute function private.events_sync_outbox();

-- ---------------------------------------------------------------------------
-- User API
-- ---------------------------------------------------------------------------
-- Manual retry of failed jobs (all, or a selection).
create or replace function public.retry_sync_jobs(p_job_ids uuid[] default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  uid uuid := private.require_uid();
  n int;
begin
  update public.sync_jobs set status = 'pending', attempts = 0, next_attempt_at = now(), last_error = null, last_error_code = null
  where user_id = uid and status = 'failed' and (p_job_ids is null or id = any (p_job_ids));
  get diagnostics n = row_count;
  return jsonb_build_object('ok', true, 'retried', n);
end $$;

create or replace function public.sync_overview()
returns jsonb language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'ok', true,
    'counts', coalesce((select jsonb_object_agg(status, n) from (
        select status, count(*) n from public.sync_jobs where user_id = private.require_uid() group by status) c), '{}'),
    'lastSyncedAt', (select private.iso(max(synced_at)) from public.sync_jobs where user_id = private.require_uid()),
    'lastError', (select last_error from public.sync_jobs where user_id = private.require_uid() and status = 'failed'
                  order by updated_at desc limit 1))
$$;

revoke all on function public.retry_sync_jobs(uuid[]) from public, anon;
revoke all on function public.sync_overview() from public, anon;
grant execute on function public.retry_sync_jobs(uuid[]) to authenticated;
grant execute on function public.sync_overview() to authenticated;

-- ---------------------------------------------------------------------------
-- Worker API (service_role only — called by the sheets-sync Edge Function)
-- ---------------------------------------------------------------------------
create or replace function public.worker_claim_sync_jobs(p_worker text, p_limit int default 20, p_lease interval default interval '5 minutes')
returns table (job_id uuid, user_id uuid, event_id uuid, op text, payload jsonb, revision int, attempts int,
               integration_id uuid, spreadsheet_id text, sheet_name text, sheet_row int)
language sql volatile security definer set search_path = '' as $$
  with picked as (
    select j.id from public.sync_jobs j
    join public.integrations i on i.user_id = j.user_id and i.provider = j.target
    where i.status = 'connected' and i.spreadsheet_id is not null
      and ((j.status = 'pending' and j.next_attempt_at <= now())
        or (j.status = 'syncing' and j.locked_at < now() - p_lease))
    order by j.next_attempt_at
    limit p_limit
    for update of j skip locked
  )
  update public.sync_jobs j set status = 'syncing', locked_at = now(), locked_by = p_worker, attempts = j.attempts + 1
  from picked, public.integrations i
  where j.id = picked.id and i.user_id = j.user_id and i.provider = j.target
  returning j.id, j.user_id, j.event_id, j.op, j.payload, j.revision, j.attempts, i.id, i.spreadsheet_id, i.sheet_name, j.sheet_row
$$;

create or replace function public.worker_complete_sync_job(p_job_id uuid, p_revision int, p_sheet_row int default null)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare st public.sync_status;
begin
  update public.sync_jobs set
    synced_revision = p_revision, sheet_row = coalesce(p_sheet_row, sheet_row), locked_at = null, locked_by = null,
    last_error = null, last_error_code = null,
    synced_at = case when revision = p_revision then now() else synced_at end,
    -- The event changed while we were writing: process the newer revision.
    status = case when revision = p_revision then 'synced'::public.sync_status else 'pending' end,
    attempts = case when revision = p_revision then attempts else 0 end,
    next_attempt_at = now()
  where id = p_job_id
  returning status into st;
  update public.integrations i set last_synced_at = now(), last_error = null
    from public.sync_jobs j where j.id = p_job_id and i.user_id = j.user_id and i.provider = j.target;
  return st;
end $$;

-- Bounded exponential backoff: 30s, 1m, 2m, 4m ... capped at 1h, with jitter.
create or replace function private.backoff(p_attempts int) returns interval
language sql volatile as $$
  select make_interval(secs => least(3600, 30 * power(2, greatest(p_attempts - 1, 0))) * (0.8 + random() * 0.4))
$$;

create or replace function public.worker_fail_sync_job(p_job_id uuid, p_error text, p_code text default 'transient', p_retryable boolean default true)
returns text language plpgsql volatile security definer set search_path = '' as $$
declare
  j public.sync_jobs;
begin
  select * into j from public.sync_jobs where id = p_job_id for update;
  if not found then return null; end if;
  if p_code = 'auth' then
    -- Credentials expired/revoked: pause (do not burn attempts) until the user reconnects.
    update public.integrations set status = 'needs_reauth', last_error = left(p_error, 500)
      where user_id = j.user_id and provider = j.target;
    update public.sync_jobs set status = 'pending', attempts = greatest(attempts - 1, 0), locked_at = null, locked_by = null,
      last_error = left(p_error, 500), last_error_code = p_code, next_attempt_at = now()
      where id = j.id;
    return 'pending';
  end if;
  update public.sync_jobs set
    status = case when p_retryable and j.attempts < j.max_attempts then 'pending'::public.sync_status else 'failed' end,
    next_attempt_at = now() + private.backoff(j.attempts),
    locked_at = null, locked_by = null, last_error = left(p_error, 500), last_error_code = p_code
  where id = j.id;
  update public.integrations set last_error = left(p_error, 500) where user_id = j.user_id and provider = j.target;
  return (select status::text from public.sync_jobs where id = j.id);
end $$;

-- Re-send everything (used after the destination spreadsheet changes).
create or replace function public.worker_requeue_user(p_user_id uuid)
returns int language plpgsql volatile security definer set search_path = '' as $$
declare n int;
begin
  update public.sync_jobs set status = 'pending', revision = revision + 1, attempts = 0, next_attempt_at = now(),
    sheet_row = null, last_error = null, last_error_code = null
  where user_id = p_user_id;
  get diagnostics n = row_count;
  return n;
end $$;

-- OAuth state & integration persistence (Edge Functions only).
create or replace function public.worker_create_oauth_state(p_user_id uuid, p_mode text, p_app_redirect text)
returns text language plpgsql volatile security definer set search_path = '' as $$
-- 244 bits of CSPRNG output from two v4 UUIDs (gen_random_uuid is built in; no pgcrypto needed).
declare s text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
begin
  delete from private.oauth_states where expires_at < now();
  insert into private.oauth_states (state, user_id, provider, mode, app_redirect)
    values (s, p_user_id, 'google_sheets', p_mode, p_app_redirect);
  return s;
end $$;

create or replace function public.worker_consume_oauth_state(p_state text)
returns table (user_id uuid, mode text, app_redirect text)
language sql volatile security definer set search_path = '' as $$
  delete from private.oauth_states where state = p_state and expires_at > now()
  returning user_id, mode, app_redirect
$$;

create or replace function public.worker_save_integration(
  p_user_id uuid, p_email text, p_scope text, p_refresh_cipher text, p_access_cipher text, p_access_expires timestamptz)
returns uuid language plpgsql volatile security definer set search_path = '' as $$
declare iid uuid;
begin
  insert into public.integrations (user_id, provider, status, account_email, scope)
    values (p_user_id, 'google_sheets', 'connected', p_email, p_scope)
  on conflict (user_id, provider) do update set status = 'connected', account_email = excluded.account_email,
    scope = excluded.scope, last_error = null
  returning id into iid;
  insert into private.integration_secrets (integration_id, refresh_token_cipher, access_token_cipher, access_token_expires_at)
    values (iid, p_refresh_cipher, p_access_cipher, p_access_expires)
  on conflict (integration_id) do update set refresh_token_cipher = excluded.refresh_token_cipher,
    access_token_cipher = excluded.access_token_cipher, access_token_expires_at = excluded.access_token_expires_at, updated_at = now();
  perform private.audit(p_user_id, 'connect', 'integration', iid, jsonb_build_object('provider', 'google_sheets'));
  return iid;
end $$;

create or replace function public.worker_get_secret(p_integration_id uuid)
returns table (refresh_token_cipher text, access_token_cipher text, access_token_expires_at timestamptz)
language sql stable security definer set search_path = '' as $$
  select refresh_token_cipher, access_token_cipher, access_token_expires_at
  from private.integration_secrets where integration_id = p_integration_id
$$;

create or replace function public.worker_store_access_token(p_integration_id uuid, p_access_cipher text, p_expires timestamptz)
returns void language sql volatile security definer set search_path = '' as $$
  update private.integration_secrets set access_token_cipher = p_access_cipher, access_token_expires_at = p_expires, updated_at = now()
  where integration_id = p_integration_id
$$;

create or replace function public.worker_set_destination(p_user_id uuid, p_spreadsheet_id text, p_url text, p_sheet text)
returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  update public.integrations set spreadsheet_id = p_spreadsheet_id, spreadsheet_url = p_url, sheet_name = p_sheet
    where user_id = p_user_id and provider = 'google_sheets';
  perform public.worker_requeue_user(p_user_id);
end $$;

create or replace function public.worker_disconnect(p_user_id uuid)
returns void language plpgsql volatile security definer set search_path = '' as $$
declare iid uuid;
begin
  update public.integrations set status = 'disconnected', spreadsheet_id = null, spreadsheet_url = null, last_error = null
    where user_id = p_user_id and provider = 'google_sheets' returning id into iid;
  delete from private.integration_secrets where integration_id = iid;
  -- Jobs stay pending (completions are preserved) until a destination is connected again.
  update public.sync_jobs set status = 'pending', locked_at = null, locked_by = null where user_id = p_user_id and status = 'syncing';
  perform private.audit(p_user_id, 'disconnect', 'integration', iid, '{}');
end $$;

do $$
declare f text;
begin
  foreach f in array array[
    'public.worker_claim_sync_jobs(text, int, interval)', 'public.worker_complete_sync_job(uuid, int, int)',
    'public.worker_fail_sync_job(uuid, text, text, boolean)', 'public.worker_requeue_user(uuid)',
    'public.worker_create_oauth_state(uuid, text, text)', 'public.worker_consume_oauth_state(text)',
    'public.worker_save_integration(uuid, text, text, text, text, timestamptz)', 'public.worker_get_secret(uuid)',
    'public.worker_store_access_token(uuid, text, timestamptz)', 'public.worker_set_destination(uuid, text, text, text)',
    'public.worker_disconnect(uuid)'] loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
