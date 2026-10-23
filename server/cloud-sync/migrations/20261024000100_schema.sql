-- DayFlow core schema.
-- PostgreSQL is the source of truth. Timestamps are timestamptz (UTC instants);
-- `time_zone` columns keep the IANA zone that defines wall-clock intent.

create schema if not exists extensions;
create extension if not exists btree_gist with schema extensions;
create schema if not exists private;
revoke all on schema private from public;

-- ---------------------------------------------------------------------------
-- Enumerations
-- ---------------------------------------------------------------------------
create type public.event_status as enum ('planned', 'in_progress', 'completed', 'cancelled', 'missed');
create type public.event_priority as enum ('low', 'medium', 'high');
create type public.event_source as enum ('manual', 'voice', 'import');
create type public.recurrence_freq as enum ('daily', 'weekly', 'monthly');
create type public.sync_status as enum ('pending', 'syncing', 'synced', 'failed');
create type public.integration_status as enum ('connected', 'needs_reauth', 'disconnected', 'error');

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------
create or replace function private.touch_updated_at() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;

-- Cheap enough for check constraints on bulk occurrence inserts (pg_timezone_names is a slow view).
create or replace function private.is_valid_time_zone(tz text) returns boolean
language plpgsql immutable as $$
begin
  if tz is null or tz !~ '^[A-Za-z_]+(/[A-Za-z0-9_+-]+)*$' then return false; end if;
  perform '2000-01-01 00:00+00'::timestamptz at time zone tz;
  return true;
exception when others then
  return false;
end $$;

-- ---------------------------------------------------------------------------
-- Profiles & preferences (1:1 with auth.users)
-- ---------------------------------------------------------------------------
create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text check (char_length(display_name) <= 120),
  time_zone text not null default 'UTC' check (private.is_valid_time_zone(time_zone)),
  buffer_minutes int not null default 0 check (buffer_minutes between 0 and 240),
  default_duration_minutes int not null default 60 check (default_duration_minutes between 5 and 1440),
  default_reminders int[] not null default '{10}',
  day_start time not null default '08:00',
  day_end time not null default '21:00',
  appearance text not null default 'system' check (appearance in ('system', 'light', 'dark')),
  locale text not null default 'en' check (locale in ('en', 'hi')),
  onboarded_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (day_end > day_start)
);
create trigger profiles_touch before update on public.profiles
  for each row execute function private.touch_updated_at();

create table public.calendars (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  color text not null default '#4C6EF5' check (color ~ '^#[0-9A-Fa-f]{6}$'),
  is_default boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index calendars_one_default on public.calendars (user_id) where is_default;
create index calendars_user on public.calendars (user_id);
create trigger calendars_touch before update on public.calendars
  for each row execute function private.touch_updated_at();

create table public.categories (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  key text check (key in ('work', 'personal', 'health', 'study', 'errands')),
  name text not null check (char_length(name) between 1 and 40),
  color text not null check (color ~ '^#[0-9A-Fa-f]{6}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, name)
);
create index categories_user on public.categories (user_id);
create trigger categories_touch before update on public.categories
  for each row execute function private.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Recurring series. Occurrences are materialized into public.events up to
-- `horizon_end` so that every occurrence is covered by the overlap constraint.
-- ---------------------------------------------------------------------------
create table public.event_series (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  calendar_id uuid references public.calendars (id) on delete set null,
  freq public.recurrence_freq not null,
  interval_count int not null default 1 check (interval_count between 1 and 99),
  by_weekday text[] check (by_weekday <@ array['MO','TU','WE','TH','FR','SA','SU']),
  until_date date,
  max_count int check (max_count between 1 and 730),
  dtstart timestamptz not null,
  duration_minutes int not null check (duration_minutes between 1 and 20160),
  time_zone text not null check (private.is_valid_time_zone(time_zone)),
  title text not null check (char_length(title) between 1 and 200),
  description text check (char_length(description) <= 4000),
  location text check (char_length(location) <= 300),
  category_id uuid references public.categories (id) on delete set null,
  priority public.event_priority not null default 'medium',
  reminders int[] not null default '{}',
  source public.event_source not null default 'manual',
  horizon_end timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index event_series_user on public.event_series (user_id);
create index event_series_horizon on public.event_series (horizon_end) where until_date is null and max_count is null;
create trigger event_series_touch before update on public.event_series
  for each row execute function private.touch_updated_at();

-- ---------------------------------------------------------------------------
-- Events (single events and materialized occurrences)
-- ---------------------------------------------------------------------------
create table public.events (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  calendar_id uuid references public.calendars (id) on delete set null,
  -- Deleting a series keeps completed occurrences as standalone history.
  series_id uuid references public.event_series (id) on delete set null,
  original_start timestamptz,
  is_exception boolean not null default false,
  title text not null check (char_length(title) between 1 and 200),
  description text check (char_length(description) <= 4000),
  notes text check (char_length(notes) <= 4000),
  location text check (char_length(location) <= 300),
  start_at timestamptz not null,
  end_at timestamptz not null,
  time_zone text not null check (private.is_valid_time_zone(time_zone)),
  category_id uuid references public.categories (id) on delete set null,
  priority public.event_priority not null default 'medium',
  status public.event_status not null default 'planned',
  source public.event_source not null default 'manual',
  -- Actual completion data is separate from the schedule and never overwrites it.
  completed_at timestamptz,
  actual_duration_minutes int check (actual_duration_minutes between 0 and 20160),
  completion_notes text check (char_length(completion_notes) <= 4000),
  reschedule_count int not null default 0,
  version int not null default 1,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint events_time_order check (end_at > start_at),
  constraint events_max_length check (end_at - start_at <= interval '14 days'),
  constraint events_completion_consistency check ((status = 'completed') = (completed_at is not null)),
  constraint events_occurrence_key unique (series_id, original_start),
  -- Hard guarantee: no two non-cancelled events of a user overlap, even under
  -- concurrent transactions. Half-open ranges allow back-to-back events.
  constraint events_no_overlap exclude using gist (
    user_id with =,
    tstzrange(start_at, end_at, '[)') with &&
  ) where (status <> 'cancelled')
);
create index events_user_start on public.events (user_id, start_at);
create index events_user_status on public.events (user_id, status, end_at);
create index events_series on public.events (series_id, original_start);
create index events_user_completed on public.events (user_id, completed_at desc) where status = 'completed';
create index events_user_updated on public.events (user_id, updated_at);

create table public.event_reminders (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.events (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  minutes_before int not null check (minutes_before between 0 and 40320),
  created_at timestamptz not null default now(),
  unique (event_id, minutes_before)
);
create index event_reminders_user on public.event_reminders (user_id);

-- Occurrences that were not materialized (e.g. a horizon extension hit a conflict).
create table public.recurrence_exceptions (
  id uuid primary key default gen_random_uuid(),
  series_id uuid not null references public.event_series (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  original_start timestamptz not null,
  reason text not null check (reason in ('skipped_conflict')),
  conflicting_event_id uuid,
  created_at timestamptz not null default now(),
  unique (series_id, original_start)
);
create index recurrence_exceptions_user on public.recurrence_exceptions (user_id);

-- Completion history (append-only; undo sets undone_at).
create table public.completion_records (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  event_id uuid not null references public.events (id) on delete cascade,
  scheduled_start timestamptz not null,
  scheduled_end timestamptz not null,
  completed_at timestamptz not null,
  actual_duration_minutes int,
  notes text,
  undone_at timestamptz,
  created_at timestamptz not null default now()
);
create index completion_records_user on public.completion_records (user_id, completed_at desc);
create index completion_records_event on public.completion_records (event_id);
create unique index completion_records_one_active on public.completion_records (event_id) where undone_at is null;

-- Idempotency ledger for offline / retried client mutations.
create table public.client_mutations (
  user_id uuid not null references auth.users (id) on delete cascade,
  id uuid not null,
  operation text not null,
  result jsonb not null,
  created_at timestamptz not null default now(),
  primary key (user_id, id)
);

create table public.audit_log (
  id bigint generated always as identity primary key,
  user_id uuid references auth.users (id) on delete cascade,
  action text not null,
  entity text not null,
  entity_id uuid,
  details jsonb not null default '{}',
  created_at timestamptz not null default now()
);
create index audit_log_user on public.audit_log (user_id, created_at desc);

-- ---------------------------------------------------------------------------
-- Integrations (non-secret metadata) and secrets (private schema, no API access)
-- ---------------------------------------------------------------------------
create table public.integrations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  provider text not null check (provider in ('google_sheets')),
  status public.integration_status not null default 'connected',
  account_email text,
  scope text,
  spreadsheet_id text,
  spreadsheet_url text,
  sheet_name text default 'Completed',
  last_synced_at timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, provider)
);
create trigger integrations_touch before update on public.integrations
  for each row execute function private.touch_updated_at();

create table private.integration_secrets (
  integration_id uuid primary key references public.integrations (id) on delete cascade,
  -- AES-GCM ciphertexts produced by the Edge Function (key lives only in function secrets).
  refresh_token_cipher text not null,
  access_token_cipher text,
  access_token_expires_at timestamptz,
  updated_at timestamptz not null default now()
);

create table private.oauth_states (
  state text primary key,
  user_id uuid not null references auth.users (id) on delete cascade,
  provider text not null,
  mode text not null default 'create',
  app_redirect text not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '10 minutes'
);

-- ---------------------------------------------------------------------------
-- New-user bootstrap
-- ---------------------------------------------------------------------------
create or replace function private.handle_new_user() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  tz text := coalesce(new.raw_user_meta_data ->> 'time_zone', 'UTC');
begin
  if not private.is_valid_time_zone(tz) then tz := 'UTC'; end if;
  insert into public.profiles (id, time_zone, display_name)
    values (new.id, tz, left(new.raw_user_meta_data ->> 'display_name', 120));
  insert into public.calendars (user_id, name, is_default) values (new.id, 'DayFlow', true);
  insert into public.categories (user_id, key, name, color) values
    (new.id, 'work', 'Work', '#4C6EF5'),
    (new.id, 'personal', 'Personal', '#AE3EC9'),
    (new.id, 'health', 'Health', '#2F9E44'),
    (new.id, 'study', 'Study', '#F08C00'),
    (new.id, 'errands', 'Errands', '#0C8599');
  return new;
end $$;

create trigger on_auth_user_created after insert on auth.users
  for each row execute function private.handle_new_user();
