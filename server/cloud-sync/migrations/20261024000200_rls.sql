-- Row-Level Security: every user table is isolated by auth.uid().
-- Scheduling tables are read-only to clients; all writes go through the
-- SECURITY DEFINER functions in the scheduling/sync migrations, which enforce
-- validation, conflict prevention and status transitions.

alter table public.profiles enable row level security;
alter table public.calendars enable row level security;
alter table public.categories enable row level security;
alter table public.event_series enable row level security;
alter table public.events enable row level security;
alter table public.event_reminders enable row level security;
alter table public.recurrence_exceptions enable row level security;
alter table public.completion_records enable row level security;
alter table public.client_mutations enable row level security;
alter table public.audit_log enable row level security;
alter table public.integrations enable row level security;
alter table private.integration_secrets enable row level security;
alter table private.oauth_states enable row level security;

-- Start from zero privileges, then grant precisely.
revoke all on all tables in schema public from anon, authenticated;
revoke all on all tables in schema private from anon, authenticated;
revoke all on all functions in schema private from public, anon, authenticated;
grant usage on schema public to anon, authenticated, service_role;
grant usage on schema private to service_role;
grant all on all tables in schema private to service_role;
grant all on all tables in schema public to service_role;

-- Profiles: read & update own row (id/created_at not updatable).
grant select on public.profiles to authenticated;
grant update (display_name, time_zone, buffer_minutes, default_duration_minutes, default_reminders,
              day_start, day_end, appearance, locale, onboarded_at) on public.profiles to authenticated;
create policy profiles_select on public.profiles for select to authenticated using (id = (select auth.uid()));
create policy profiles_update on public.profiles for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

-- Calendars & categories: full CRUD on own rows.
grant select, insert, update, delete on public.calendars, public.categories to authenticated;
create policy calendars_all on public.calendars for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy categories_all on public.categories for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

-- Read-only (writes only via functions).
grant select on public.event_series, public.events, public.event_reminders, public.recurrence_exceptions,
  public.completion_records, public.audit_log, public.integrations to authenticated;
create policy event_series_select on public.event_series for select to authenticated using (user_id = (select auth.uid()));
create policy events_select on public.events for select to authenticated using (user_id = (select auth.uid()));
create policy event_reminders_select on public.event_reminders for select to authenticated using (user_id = (select auth.uid()));
create policy recurrence_exceptions_select on public.recurrence_exceptions for select to authenticated using (user_id = (select auth.uid()));
create policy completion_records_select on public.completion_records for select to authenticated using (user_id = (select auth.uid()));
create policy audit_log_select on public.audit_log for select to authenticated using (user_id = (select auth.uid()));
create policy integrations_select on public.integrations for select to authenticated using (user_id = (select auth.uid()));
-- client_mutations, integration_secrets, oauth_states: no client policies at all (deny by default).
