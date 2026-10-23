-- Scheduling: trusted, transactional event operations.
--
-- Conflict prevention has two layers:
--  1. Every mutating function takes a per-user transaction-scoped advisory lock,
--     then re-checks availability (including the user's buffer and any external
--     busy blocks the client supplied) immediately before writing. Concurrent
--     requests for the same user are therefore serialized.
--  2. The `events_no_overlap` exclusion constraint guarantees no overlapping
--     non-cancelled events can ever be committed, even by a code path that
--     forgot the lock. Violations are translated into EVENT_CONFLICT results.
--
-- All functions return a jsonb envelope:
--   { "ok": true,  ...payload }
--   { "ok": false, "code": "EVENT_CONFLICT"|"VALIDATION"|..., "message": ..., ... }

-- ---------------------------------------------------------------------------
-- Small helpers
-- ---------------------------------------------------------------------------
create or replace function private.iso(ts timestamptz) returns text
language sql immutable as $$
  select to_char(ts at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
$$;

create or replace function private.require_uid() returns uuid
language plpgsql stable as $$
declare uid uuid := auth.uid();
begin
  if uid is null then
    raise exception 'UNAUTHORIZED' using errcode = '28000';
  end if;
  return uid;
end $$;

create or replace function private.fail(p_code text, p_message text, p_extra jsonb default '{}')
returns jsonb language sql immutable as $$
  select jsonb_build_object('ok', false, 'code', p_code, 'message', p_message) || coalesce(p_extra, '{}')
$$;

create or replace function private.lock_schedule(p_uid uuid) returns void
language sql as $$
  select pg_advisory_xact_lock(hashtextextended('dayflow.schedule:' || p_uid::text, 0))
$$;

-- Idempotency: return the stored result of a previously applied client mutation.
create or replace function private.replay(p_uid uuid, p_mid uuid) returns jsonb
language sql stable as $$
  select result || jsonb_build_object('replayed', true)
  from public.client_mutations where user_id = p_uid and id = p_mid
$$;

create or replace function private.remember(p_uid uuid, p_mid uuid, p_op text, p_result jsonb) returns jsonb
language plpgsql as $$
begin
  if p_mid is not null then
    insert into public.client_mutations (user_id, id, operation, result)
      values (p_uid, p_mid, p_op, p_result) on conflict do nothing;
  end if;
  return p_result;
end $$;

create or replace function private.audit(p_uid uuid, p_action text, p_entity text, p_id uuid, p_details jsonb default '{}')
returns void language sql as $$
  insert into public.audit_log (user_id, action, entity, entity_id, details) values (p_uid, p_action, p_entity, p_id, p_details)
$$;

-- ---------------------------------------------------------------------------
-- Status lifecycle (mirrors src/domain/status.ts)
-- ---------------------------------------------------------------------------
create or replace function private.can_transition(p_from public.event_status, p_to public.event_status)
returns boolean language sql immutable as $$
  select p_from = p_to or case p_from
    when 'planned' then p_to in ('in_progress', 'completed', 'cancelled', 'missed')
    when 'in_progress' then p_to in ('planned', 'completed', 'cancelled')
    when 'completed' then p_to = 'planned'
    when 'cancelled' then p_to = 'planned'
    when 'missed' then p_to in ('planned', 'completed', 'cancelled')
  end
$$;

create or replace function private.events_before_update() returns trigger
language plpgsql as $$
begin
  if not private.can_transition(old.status, new.status) then
    raise exception 'INVALID_TRANSITION: % -> %', old.status, new.status using errcode = 'P0001';
  end if;
  new.version := old.version + 1;
  new.updated_at := now();
  return new;
end $$;
create trigger events_before_update before update on public.events
  for each row execute function private.events_before_update();

-- ---------------------------------------------------------------------------
-- Serialization to the API contract (camelCase, matches src/domain/types.ts)
-- ---------------------------------------------------------------------------
create or replace function private.recurrence_json(s public.event_series) returns jsonb
language sql stable as $$
  select case when s.id is null then null else jsonb_strip_nulls(jsonb_build_object(
    'freq', s.freq, 'interval', s.interval_count, 'byWeekday', to_jsonb(s.by_weekday),
    'until', s.until_date, 'count', s.max_count)) end
$$;

create or replace function private.event_json(e public.events) returns jsonb
language sql stable as $$
  select jsonb_build_object(
    'id', e.id, 'userId', e.user_id, 'calendarId', e.calendar_id, 'seriesId', e.series_id,
    'originalStart', private.iso(e.original_start), 'isException', e.is_exception,
    'title', e.title, 'description', e.description, 'notes', e.notes, 'location', e.location,
    'startAt', private.iso(e.start_at), 'endAt', private.iso(e.end_at), 'timeZone', e.time_zone,
    'categoryId', e.category_id, 'priority', e.priority, 'status', e.status, 'source', e.source,
    'reminders', coalesce((select jsonb_agg(r.minutes_before order by r.minutes_before)
                            from public.event_reminders r where r.event_id = e.id), '[]'),
    'recurrence', (select private.recurrence_json(s) from public.event_series s where s.id = e.series_id),
    'completedAt', private.iso(e.completed_at), 'actualDurationMinutes', e.actual_duration_minutes,
    'completionNotes', e.completion_notes, 'rescheduleCount', e.reschedule_count, 'version', e.version,
    'createdAt', private.iso(e.created_at), 'updatedAt', private.iso(e.updated_at))
$$;

-- ---------------------------------------------------------------------------
-- Recurrence expansion (mirrors src/domain/recurrence.ts). Wall-clock time is
-- preserved in p_tz across DST; durations are absolute.
-- ---------------------------------------------------------------------------
create or replace function private.expand_series(
  p_dtstart timestamptz, p_tz text, p_duration int, p_freq public.recurrence_freq, p_interval int,
  p_by_weekday text[], p_until date, p_count int, p_horizon_end timestamptz)
returns table (occ_start timestamptz, occ_end timestamptz)
language sql stable as $$
  with p as (
    select (p_dtstart at time zone p_tz)::date as first_date,
           (p_dtstart at time zone p_tz)::time as t,
           coalesce(nullif(p_by_weekday, '{}'),
                    array[(array['MO','TU','WE','TH','FR','SA','SU'])[extract(isodow from (p_dtstart at time zone p_tz))::int]]) as wd
  ), days as (
    select g::date as d, p.* from p,
      generate_series(p.first_date::timestamp,
                      least(coalesce(p_until, 'infinity'::date), (p_horizon_end at time zone p_tz)::date)::timestamp,
                      interval '1 day') g
  )
  select (d + t) at time zone p_tz, ((d + t) at time zone p_tz) + make_interval(mins => p_duration)
  from days
  where case p_freq
      when 'daily' then (d - first_date) % greatest(p_interval, 1) = 0
      when 'weekly' then (array['MO','TU','WE','TH','FR','SA','SU'])[extract(isodow from d)::int] = any (wd)
        and ((date_trunc('week', d)::date - date_trunc('week', first_date)::date) / 7) % greatest(p_interval, 1) = 0
      when 'monthly' then extract(day from d) = extract(day from first_date)
        and ((extract(year from d) * 12 + extract(month from d)) - (extract(year from first_date) * 12 + extract(month from first_date)))::int % greatest(p_interval, 1) = 0
    end
    and ((d + t) at time zone p_tz) <= p_horizon_end
  order by d
  limit least(coalesce(p_count, 730), 730)
$$;

create or replace function private.series_horizon(p_dtstart timestamptz, p_tz text, p_until date, p_count int)
returns timestamptz language sql stable as $$
  select case
    when p_until is not null then least(((p_until + 1)::timestamp at time zone p_tz), p_dtstart + interval '5 years')
    when p_count is not null then p_dtstart + interval '5 years'
    else p_dtstart + interval '365 days'
  end
$$;

-- ---------------------------------------------------------------------------
-- Conflict detection & slot suggestions
-- ---------------------------------------------------------------------------
-- Overlap rule: existing_start < new_end AND existing_end > new_start (half-open),
-- with the candidate widened by the buffer on both sides.
create or replace function private.find_conflicts(
  p_uid uuid, p_ranges tstzrange[], p_buffer int, p_exclude uuid[], p_external jsonb)
returns jsonb language sql stable as $$
  select coalesce(jsonb_agg(c order by c ->> 'start'), '[]'::jsonb) from (
    select * from (
      select jsonb_build_object('id', e.id, 'title', e.title, 'start', private.iso(e.start_at),
               'end', private.iso(e.end_at), 'origin', 'dayflow', 'occurrenceStart', private.iso(lower(r))) as c
      from unnest(p_ranges) r
      join public.events e
        on e.user_id = p_uid and e.status <> 'cancelled'
       and tstzrange(e.start_at, e.end_at, '[)') &&
           tstzrange(lower(r) - make_interval(mins => p_buffer), upper(r) + make_interval(mins => p_buffer), '[)')
       and not (e.id = any (coalesce(p_exclude, '{}')))
      union all
      select jsonb_build_object('id', coalesce(x ->> 'id', md5(x::text)), 'title', left(coalesce(x ->> 'title', 'Busy'), 200),
               'start', private.iso((x ->> 'start')::timestamptz), 'end', private.iso((x ->> 'end')::timestamptz),
               'origin', 'external', 'occurrenceStart', private.iso(lower(r)))
      from unnest(p_ranges) r
      cross join jsonb_array_elements(coalesce(p_external, '[]'::jsonb)) x
      where (x ->> 'start')::timestamptz < upper(r) + make_interval(mins => p_buffer)
        and (x ->> 'end')::timestamptz > lower(r) - make_interval(mins => p_buffer)
    ) all_conflicts limit 25
  ) s
$$;

create or replace function private.suggest_slots(
  p_uid uuid, p_duration int, p_around timestamptz, p_tz text, p_buffer int,
  p_day_start time, p_day_end time, p_exclude uuid[], p_external jsonb, p_limit int default 3)
returns jsonb language plpgsql stable as $$
declare
  base_date date := (p_around at time zone p_tz)::date;
  dur interval := make_interval(mins => p_duration);
  found jsonb := '[]';
  d int;
  s timestamptz;
  window_end timestamptz;
begin
  for d in 0..6 loop
    s := ((base_date + d) + p_day_start) at time zone p_tz;
    window_end := ((base_date + d) + p_day_end) at time zone p_tz;
    while s + dur <= window_end loop
      if s >= now() and private.find_conflicts(p_uid, array[tstzrange(s, s + dur, '[)')], p_buffer, p_exclude, p_external) = '[]'::jsonb then
        found := found || jsonb_build_object('start', private.iso(s), 'end', private.iso(s + dur),
                   'score', d * 100000 + abs(extract(epoch from s - p_around) / 60));
      end if;
      s := s + interval '15 minutes';
    end loop;
    exit when jsonb_array_length(found) >= p_limit;
  end loop;
  return coalesce((
    select jsonb_agg(jsonb_build_object('start', x ->> 'start', 'end', x ->> 'end') order by x ->> 'start')
    from (select x from jsonb_array_elements(found) x order by (x ->> 'score')::numeric limit p_limit) top
  ), '[]'::jsonb);
end $$;

-- Alternative times-of-day for a whole series: same dates, free for every occurrence.
create or replace function private.suggest_series_times(
  p_uid uuid, p_ranges tstzrange[], p_tz text, p_buffer int, p_day_start time, p_day_end time,
  p_exclude uuid[], p_external jsonb, p_limit int default 3)
returns jsonb language plpgsql stable as $$
declare
  first_local timestamp := lower(p_ranges[1]) at time zone p_tz;
  dur interval := upper(p_ranges[1]) - lower(p_ranges[1]);
  requested int := extract(hour from first_local)::int * 60 + extract(minute from first_local)::int;
  m int;
  shifted tstzrange[];
  found jsonb := '[]';
begin
  m := extract(hour from p_day_start)::int * 60 + extract(minute from p_day_start)::int;
  while make_interval(mins => m) + dur <= p_day_end - time '00:00' loop
    if m <> requested then
      select array_agg(tstzrange(((lower(r) at time zone p_tz) + make_interval(mins => m - requested)) at time zone p_tz,
                                 ((lower(r) at time zone p_tz) + make_interval(mins => m - requested)) at time zone p_tz + dur, '[)'))
        into shifted from unnest(p_ranges) r;
      if private.find_conflicts(p_uid, shifted, p_buffer, p_exclude, p_external) = '[]'::jsonb then
        found := found || jsonb_build_object('start', private.iso(lower(shifted[1])), 'end', private.iso(upper(shifted[1])), 'score', abs(m - requested));
      end if;
    end if;
    m := m + 15;
  end loop;
  return coalesce((
    select jsonb_agg(jsonb_build_object('start', x ->> 'start', 'end', x ->> 'end') order by x ->> 'start')
    from (select x from jsonb_array_elements(found) x order by (x ->> 'score')::int limit p_limit) top
  ), '[]'::jsonb);
end $$;

-- ---------------------------------------------------------------------------
-- Input validation
-- ---------------------------------------------------------------------------
create or replace function private.validate_event_input(p_uid uuid, p jsonb, p_partial boolean default false)
returns jsonb language plpgsql stable as $$
declare
  errs jsonb := '{}';
  s timestamptz;
  e timestamptz;
  r jsonb := p -> 'recurrence';
  tz text := p ->> 'timeZone';
  reminder jsonb;
begin
  if not p_partial or p ? 'title' then
    if coalesce(btrim(p ->> 'title'), '') = '' then errs := errs || '{"title":"Title is required"}';
    elsif char_length(btrim(p ->> 'title')) > 200 then errs := errs || '{"title":"Title is too long"}'; end if;
  end if;
  begin
    s := (p ->> 'startAt')::timestamptz;
    e := (p ->> 'endAt')::timestamptz;
  exception when others then
    return jsonb_build_object('startAt', 'Invalid date');
  end;
  if not p_partial and s is null then errs := errs || '{"startAt":"Start time is required"}'; end if;
  if not p_partial and e is null then errs := errs || '{"endAt":"End time is required"}'; end if;
  if s is not null and e is not null then
    if e <= s then errs := errs || '{"endAt":"End time must be after the start time"}';
    elsif e - s > interval '14 days' then errs := errs || '{"endAt":"Events can last at most 14 days"}'; end if;
  end if;
  if (not p_partial or p ? 'timeZone') and not private.is_valid_time_zone(tz) then
    errs := errs || '{"timeZone":"Unknown time zone"}';
  end if;
  if char_length(p ->> 'description') > 4000 then errs := errs || '{"description":"Description is too long"}'; end if;
  if char_length(p ->> 'location') > 300 then errs := errs || '{"location":"Location is too long"}'; end if;
  if p ? 'priority' and (p ->> 'priority') not in ('low', 'medium', 'high') then errs := errs || '{"priority":"Invalid priority"}'; end if;
  if p ? 'reminders' then
    if jsonb_typeof(p -> 'reminders') <> 'array' or jsonb_array_length(p -> 'reminders') > 5 then
      errs := errs || '{"reminders":"At most 5 reminders"}';
    else
      for reminder in select * from jsonb_array_elements(p -> 'reminders') loop
        if jsonb_typeof(reminder) <> 'number' or reminder::int < 0 or reminder::int > 40320 then
          errs := errs || '{"reminders":"Reminders must be between 0 minutes and 4 weeks"}';
        end if;
      end loop;
    end if;
  end if;
  if nullif(p ->> 'categoryId', '') is not null and not exists (
    select 1 from public.categories where id = (p ->> 'categoryId')::uuid and user_id = p_uid) then
    errs := errs || '{"categoryId":"Unknown category"}';
  end if;
  if r is not null and jsonb_typeof(r) = 'object' then
    if (r ->> 'freq') not in ('daily', 'weekly', 'monthly') then errs := errs || '{"recurrence":"Invalid repeat frequency"}';
    elsif coalesce((r ->> 'interval')::int, 1) not between 1 and 99 then errs := errs || '{"recurrence":"Repeat interval must be 1-99"}';
    elsif (r ->> 'count') is not null and (r ->> 'count')::int not between 1 and 730 then errs := errs || '{"recurrence":"Repeat count must be 1-730"}';
    elsif r ? 'byWeekday' and jsonb_typeof(r -> 'byWeekday') = 'array' and exists (
      select 1 from jsonb_array_elements_text(r -> 'byWeekday') w where w not in ('MO','TU','WE','TH','FR','SA','SU')) then
      errs := errs || '{"recurrence":"Invalid weekday"}';
    end if;
  end if;
  return errs;
end $$;

create or replace function private.weekday_array(r jsonb) returns text[]
language sql immutable as $$
  select case when r ? 'byWeekday' and jsonb_typeof(r -> 'byWeekday') = 'array'
    then array(select jsonb_array_elements_text(r -> 'byWeekday')) else null end
$$;

create or replace function private.set_reminders(p_uid uuid, p_event uuid, p_reminders jsonb) returns void
language sql as $$
  delete from public.event_reminders where event_id = p_event;
  insert into public.event_reminders (event_id, user_id, minutes_before)
    select distinct p_event, p_uid, v::int from jsonb_array_elements_text(coalesce(p_reminders, '[]')) v;
$$;

create or replace function private.conflict_failure(p_conflicts jsonb, p_suggestions jsonb) returns jsonb
language sql immutable as $$
  select private.fail('EVENT_CONFLICT',
    case when jsonb_array_length(p_conflicts) = 1
      then 'This time overlaps with "' || (p_conflicts -> 0 ->> 'title') || '".'
      else 'This time overlaps with ' || jsonb_array_length(p_conflicts) || ' events.' end,
    jsonb_build_object('conflicts', p_conflicts, 'suggestions', p_suggestions))
$$;

-- ---------------------------------------------------------------------------
-- Public API: availability
-- ---------------------------------------------------------------------------
create or replace function public.check_availability(
  p_start timestamptz, p_end timestamptz, p_exclude_event_id uuid default null,
  p_external_busy jsonb default '[]', p_recurrence jsonb default null, p_time_zone text default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  uid uuid := private.require_uid();
  prof public.profiles;
  tz text;
  ranges tstzrange[];
  conflicts jsonb;
begin
  select * into prof from public.profiles where id = uid;
  tz := coalesce(p_time_zone, prof.time_zone);
  if p_end <= p_start or not private.is_valid_time_zone(tz) then
    return private.fail('VALIDATION', 'Invalid time range');
  end if;
  if p_recurrence is null then
    ranges := array[tstzrange(p_start, p_end, '[)')];
  else
    select array_agg(tstzrange(occ_start, occ_end, '[)')) into ranges
    from private.expand_series(p_start, tz, (extract(epoch from p_end - p_start) / 60)::int,
      (p_recurrence ->> 'freq')::public.recurrence_freq, coalesce((p_recurrence ->> 'interval')::int, 1),
      private.weekday_array(p_recurrence), (p_recurrence ->> 'until')::date, (p_recurrence ->> 'count')::int,
      private.series_horizon(p_start, tz, (p_recurrence ->> 'until')::date, (p_recurrence ->> 'count')::int));
  end if;
  conflicts := private.find_conflicts(uid, ranges, prof.buffer_minutes, array_remove(array[p_exclude_event_id], null), p_external_busy);
  return jsonb_build_object('ok', true, 'available', conflicts = '[]'::jsonb, 'conflicts', conflicts,
    'suggestions', case when conflicts = '[]'::jsonb then '[]'::jsonb
      when p_recurrence is null then private.suggest_slots(uid, (extract(epoch from p_end - p_start) / 60)::int, p_start, tz,
        prof.buffer_minutes, prof.day_start, prof.day_end, array_remove(array[p_exclude_event_id], null), p_external_busy)
      else private.suggest_series_times(uid, ranges, tz, prof.buffer_minutes, prof.day_start, prof.day_end,
        array_remove(array[p_exclude_event_id], null), p_external_busy) end);
end $$;

-- ---------------------------------------------------------------------------
-- Public API: create
-- ---------------------------------------------------------------------------
create or replace function public.create_event(
  p_event jsonb, p_client_mutation_id uuid default null, p_external_busy jsonb default '[]')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  uid uuid := private.require_uid();
  prof public.profiles;
  errs jsonb;
  cached jsonb;
  s timestamptz := (p_event ->> 'startAt')::timestamptz;
  e timestamptz := (p_event ->> 'endAt')::timestamptz;
  tz text := p_event ->> 'timeZone';
  r jsonb := nullif(p_event -> 'recurrence', 'null'::jsonb);
  cal uuid;
  ranges tstzrange[];
  conflicts jsonb;
  series_id uuid;
  horizon timestamptz;
  ev public.events;
  occ record;
  first_id uuid;
  n int := 0;
begin
  if p_client_mutation_id is not null then
    cached := private.replay(uid, p_client_mutation_id);
    if cached is not null then return cached; end if;
  end if;

  errs := private.validate_event_input(uid, p_event);
  if errs <> '{}' then
    return private.fail('VALIDATION', 'Please fix the highlighted fields.', jsonb_build_object('fieldErrors', errs));
  end if;

  perform private.lock_schedule(uid);
  select * into prof from public.profiles where id = uid;
  cal := coalesce(nullif(p_event ->> 'calendarId', '')::uuid,
                  (select id from public.calendars where user_id = uid and is_default));
  if not exists (select 1 from public.calendars where id = cal and user_id = uid) then
    cal := (select id from public.calendars where user_id = uid and is_default);
  end if;

  if r is null then
    ranges := array[tstzrange(s, e, '[)')];
  else
    horizon := private.series_horizon(s, tz, (r ->> 'until')::date, (r ->> 'count')::int);
    select array_agg(tstzrange(occ_start, occ_end, '[)') order by occ_start) into ranges
    from private.expand_series(s, tz, (extract(epoch from e - s) / 60)::int, (r ->> 'freq')::public.recurrence_freq,
      coalesce((r ->> 'interval')::int, 1), private.weekday_array(r), (r ->> 'until')::date, (r ->> 'count')::int, horizon);
    if ranges is null then
      return private.fail('VALIDATION', 'The repeat rule produces no occurrences.', '{"fieldErrors":{"recurrence":"No occurrences"}}');
    end if;
    -- Occurrences of one series must not overlap each other.
    if exists (select 1 from unnest(ranges) a, unnest(ranges) b where lower(a) < lower(b) and a && b) then
      return private.fail('VALIDATION', 'Occurrences of this series would overlap each other.', '{"fieldErrors":{"endAt":"Too long for this repeat rule"}}');
    end if;
  end if;

  -- Revalidate availability inside the locked transaction.
  conflicts := private.find_conflicts(uid, ranges, prof.buffer_minutes, '{}', p_external_busy);
  if conflicts <> '[]'::jsonb then
    return private.remember(uid, p_client_mutation_id, 'create_event', private.conflict_failure(conflicts,
      case when r is null
        then private.suggest_slots(uid, (extract(epoch from e - s) / 60)::int, s, tz, prof.buffer_minutes, prof.day_start, prof.day_end, '{}', p_external_busy)
        else private.suggest_series_times(uid, ranges, tz, prof.buffer_minutes, prof.day_start, prof.day_end, '{}', p_external_busy) end));
  end if;

  begin
    if r is not null then
      insert into public.event_series (user_id, calendar_id, freq, interval_count, by_weekday, until_date, max_count, dtstart,
        duration_minutes, time_zone, title, description, location, category_id, priority, reminders, source, horizon_end)
      values (uid, cal, (r ->> 'freq')::public.recurrence_freq, coalesce((r ->> 'interval')::int, 1), private.weekday_array(r),
        (r ->> 'until')::date, (r ->> 'count')::int, s, (extract(epoch from e - s) / 60)::int, tz, btrim(p_event ->> 'title'),
        p_event ->> 'description', p_event ->> 'location', nullif(p_event ->> 'categoryId', '')::uuid,
        coalesce(p_event ->> 'priority', 'medium')::public.event_priority,
        coalesce(array(select jsonb_array_elements_text(p_event -> 'reminders')::int), '{}'),
        coalesce(p_event ->> 'source', 'manual')::public.event_source, horizon)
      returning id into series_id;
    end if;

    for occ in select lower(x) as os, upper(x) as oe from unnest(ranges) x order by lower(x) loop
      -- Single events may carry a client-generated id (offline creation keeps a stable id).
      insert into public.events (id, user_id, calendar_id, series_id, original_start, title, description, notes, location,
        start_at, end_at, time_zone, category_id, priority, source)
      values (case when series_id is null then coalesce(nullif(p_event ->> 'id', '')::uuid, gen_random_uuid()) else gen_random_uuid() end,
        uid, cal, series_id, case when series_id is null then null else occ.os end, btrim(p_event ->> 'title'),
        p_event ->> 'description', p_event ->> 'notes', p_event ->> 'location', occ.os, occ.oe, tz,
        nullif(p_event ->> 'categoryId', '')::uuid, coalesce(p_event ->> 'priority', 'medium')::public.event_priority,
        coalesce(p_event ->> 'source', 'manual')::public.event_source)
      returning * into ev;
      perform private.set_reminders(uid, ev.id, p_event -> 'reminders');
      first_id := coalesce(first_id, ev.id);
      n := n + 1;
    end loop;
  exception when exclusion_violation then
    -- Backstop: the constraint caught an overlap the check did not (should not happen under the lock).
    return private.conflict_failure(private.find_conflicts(uid, ranges, 0, '{}', '[]'), '[]');
  end;

  perform private.audit(uid, 'create', 'event', first_id, jsonb_build_object('occurrences', n, 'seriesId', series_id));
  select * into ev from public.events where id = first_id;
  return private.remember(uid, p_client_mutation_id, 'create_event',
    jsonb_build_object('ok', true, 'event', private.event_json(ev), 'seriesId', series_id, 'occurrences', n));
end $$;

-- ---------------------------------------------------------------------------
-- Public API: update / reschedule
--   p_scope = 'occurrence' edits one event (marks a series occurrence as an exception)
--   p_scope = 'series'     edits the series template and regenerates its future,
--                          non-completed, non-exception occurrences.
-- ---------------------------------------------------------------------------
create or replace function public.update_event(
  p_event_id uuid, p_patch jsonb, p_expected_version int default null, p_scope text default 'occurrence',
  p_client_mutation_id uuid default null, p_external_busy jsonb default '[]')
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  uid uuid := private.require_uid();
  prof public.profiles;
  cached jsonb;
  cur public.events;
  ser public.event_series;
  merged jsonb;
  errs jsonb;
  ns timestamptz;
  ne timestamptz;
  times_changed boolean;
  conflicts jsonb;
  ranges tstzrange[];
  r jsonb;
  new_dtstart timestamptz;
  horizon timestamptz;
  regen_from timestamptz;
  failure jsonb;
  occ record;
  ev public.events;
begin
  if p_client_mutation_id is not null then
    cached := private.replay(uid, p_client_mutation_id);
    if cached is not null then return cached; end if;
  end if;
  if p_scope not in ('occurrence', 'series') then
    return private.fail('VALIDATION', 'Unknown edit scope');
  end if;

  perform private.lock_schedule(uid);
  select * into cur from public.events where id = p_event_id and user_id = uid for update;
  if not found then return private.fail('NOT_FOUND', 'Event not found'); end if;
  if p_expected_version is not null and cur.version <> p_expected_version then
    return private.remember(uid, p_client_mutation_id, 'update_event', private.fail('VERSION_CONFLICT',
      'This event was changed on another device.', jsonb_build_object('current', private.event_json(cur))));
  end if;
  select * into prof from public.profiles where id = uid;

  merged := private.event_json(cur) || (p_patch - 'id' - 'userId' - 'status' - 'completedAt' - 'version' - 'seriesId');
  errs := private.validate_event_input(uid, merged);
  if errs <> '{}' then
    return private.fail('VALIDATION', 'Please fix the highlighted fields.', jsonb_build_object('fieldErrors', errs));
  end if;
  ns := (merged ->> 'startAt')::timestamptz;
  ne := (merged ->> 'endAt')::timestamptz;
  times_changed := ns <> cur.start_at or ne <> cur.end_at;

  if p_scope = 'occurrence' or cur.series_id is null then
    if times_changed and cur.status <> 'cancelled' then
      conflicts := private.find_conflicts(uid, array[tstzrange(ns, ne, '[)')], prof.buffer_minutes, array[cur.id], p_external_busy);
      if conflicts <> '[]'::jsonb then
        return private.remember(uid, p_client_mutation_id, 'update_event', private.conflict_failure(conflicts,
          private.suggest_slots(uid, (extract(epoch from ne - ns) / 60)::int, ns, merged ->> 'timeZone', prof.buffer_minutes,
            prof.day_start, prof.day_end, array[cur.id], p_external_busy)));
      end if;
    end if;
    begin
      update public.events set
        title = btrim(merged ->> 'title'), description = merged ->> 'description', notes = merged ->> 'notes',
        location = merged ->> 'location', start_at = ns, end_at = ne, time_zone = merged ->> 'timeZone',
        category_id = nullif(merged ->> 'categoryId', '')::uuid, priority = (merged ->> 'priority')::public.event_priority,
        completion_notes = case when p_patch ? 'completionNotes' then p_patch ->> 'completionNotes' else completion_notes end,
        actual_duration_minutes = case when p_patch ? 'actualDurationMinutes' then (p_patch ->> 'actualDurationMinutes')::int else actual_duration_minutes end,
        is_exception = is_exception or series_id is not null,
        reschedule_count = reschedule_count + case when times_changed then 1 else 0 end,
        -- A missed event moved into the future is planned again.
        status = case when times_changed and status = 'missed' and ne > now() then 'planned' else status end
      where id = cur.id returning * into ev;
    exception when exclusion_violation then
      return private.conflict_failure(private.find_conflicts(uid, array[tstzrange(ns, ne, '[)')], 0, array[cur.id], '[]'), '[]');
    end;
    if p_patch ? 'reminders' then perform private.set_reminders(uid, ev.id, p_patch -> 'reminders'); end if;
    perform private.audit(uid, case when times_changed then 'reschedule' else 'update' end, 'event', ev.id,
      jsonb_build_object('from', private.iso(cur.start_at), 'to', private.iso(ns)));
    select * into ev from public.events where id = ev.id;
    return private.remember(uid, p_client_mutation_id, 'update_event', jsonb_build_object('ok', true, 'event', private.event_json(ev)));
  end if;

  -- Series scope -----------------------------------------------------------
  select * into ser from public.event_series where id = cur.series_id for update;
  r := coalesce(nullif(p_patch -> 'recurrence', 'null'::jsonb), private.recurrence_json(ser));
  -- Apply the wall-clock shift of the edited occurrence to the series start.
  new_dtstart := ((ser.dtstart at time zone ser.time_zone)::date + (ns at time zone (merged ->> 'timeZone'))::time)
                 at time zone (merged ->> 'timeZone');
  horizon := greatest(ser.horizon_end, private.series_horizon(new_dtstart, merged ->> 'timeZone', (r ->> 'until')::date, (r ->> 'count')::int));
  if (r ->> 'until') is not null or (r ->> 'count') is not null then
    horizon := private.series_horizon(new_dtstart, merged ->> 'timeZone', (r ->> 'until')::date, (r ->> 'count')::int);
  end if;
  -- Past occurrences are history and are never rewritten by a series edit.
  regen_from := now();

  begin
    -- Remove the occurrences that will be regenerated (future, untouched, not completed).
    delete from public.events
     where series_id = ser.id and start_at >= regen_from and not is_exception and status in ('planned', 'missed');

    update public.event_series set
      freq = (r ->> 'freq')::public.recurrence_freq, interval_count = coalesce((r ->> 'interval')::int, 1),
      by_weekday = private.weekday_array(r), until_date = (r ->> 'until')::date, max_count = (r ->> 'count')::int,
      dtstart = new_dtstart, duration_minutes = (extract(epoch from ne - ns) / 60)::int, time_zone = merged ->> 'timeZone',
      title = btrim(merged ->> 'title'), description = merged ->> 'description', location = merged ->> 'location',
      category_id = nullif(merged ->> 'categoryId', '')::uuid, priority = (merged ->> 'priority')::public.event_priority,
      reminders = case when p_patch ? 'reminders' then array(select jsonb_array_elements_text(p_patch -> 'reminders')::int) else reminders end,
      horizon_end = horizon
    where id = ser.id returning * into ser;

    -- Keep non-time edits consistent on remaining editable occurrences (completed history untouched).
    update public.events set title = ser.title, description = ser.description, location = ser.location,
      category_id = ser.category_id, priority = ser.priority
    where series_id = ser.id and not is_exception and status in ('planned', 'in_progress', 'missed');

    select array_agg(tstzrange(x.occ_start, x.occ_end, '[)') order by x.occ_start) into ranges
    from private.expand_series(ser.dtstart, ser.time_zone, ser.duration_minutes, ser.freq, ser.interval_count, ser.by_weekday,
                               ser.until_date, ser.max_count, ser.horizon_end) x
    where x.occ_start >= regen_from
      -- Occurrences are keyed by local date (rules are at most daily), so exceptions,
      -- cancellations and completed occurrences survive a change of time-of-day.
      and not exists (select 1 from public.events o where o.series_id = ser.id
                        and (o.original_start at time zone ser.time_zone)::date = (x.occ_start at time zone ser.time_zone)::date);

    if ranges is not null then
      conflicts := private.find_conflicts(uid, ranges, prof.buffer_minutes,
        array(select id from public.events where series_id = ser.id), p_external_busy);
      if conflicts <> '[]'::jsonb then
        failure := private.conflict_failure(conflicts, private.suggest_series_times(uid, ranges, ser.time_zone, prof.buffer_minutes,
          prof.day_start, prof.day_end, array(select id from public.events where series_id = ser.id), p_external_busy));
        raise exception 'DF_ROLLBACK' using errcode = 'P0001', detail = failure::text;
      end if;
      for occ in select lower(x) as os, upper(x) as oe from unnest(ranges) x loop
        insert into public.events (user_id, calendar_id, series_id, original_start, title, description, location,
          start_at, end_at, time_zone, category_id, priority, source)
        values (uid, ser.calendar_id, ser.id, occ.os, ser.title, ser.description, ser.location, occ.os, occ.oe,
          ser.time_zone, ser.category_id, ser.priority, ser.source)
        returning * into ev;
        perform private.set_reminders(uid, ev.id, to_jsonb(ser.reminders));
      end loop;
    end if;
  exception
    when exclusion_violation then
      return private.conflict_failure(private.find_conflicts(uid, ranges, 0, '{}', '[]'), '[]');
    when sqlstate 'P0001' then
      if sqlerrm = 'DF_ROLLBACK' then
        declare d text;
        begin
          get stacked diagnostics d = pg_exception_detail;
          return private.remember(uid, p_client_mutation_id, 'update_event', d::jsonb);
        end;
      end if;
      raise;
  end;

  perform private.audit(uid, 'update_series', 'event_series', ser.id, '{}');
  select * into ev from public.events where series_id = ser.id and start_at >= regen_from order by start_at limit 1;
  if not found then select * into ev from public.events where id = cur.id; end if;
  return private.remember(uid, p_client_mutation_id, 'update_event', jsonb_build_object('ok', true, 'event', private.event_json(ev), 'seriesId', ser.id));
end $$;

-- ---------------------------------------------------------------------------
-- Public API: completion (idempotent)
-- ---------------------------------------------------------------------------
create or replace function public.complete_event(
  p_event_id uuid, p_completed_at timestamptz default null, p_actual_duration_minutes int default null,
  p_notes text default null, p_client_mutation_id uuid default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  uid uuid := private.require_uid();
  cached jsonb;
  cur public.events;
  ev public.events;
  at_ts timestamptz := coalesce(p_completed_at, now());
begin
  if p_client_mutation_id is not null then
    cached := private.replay(uid, p_client_mutation_id);
    if cached is not null then return cached; end if;
  end if;
  if at_ts > now() + interval '5 minutes' then
    return private.fail('VALIDATION', 'Completion time cannot be in the future.');
  end if;
  if p_actual_duration_minutes is not null and p_actual_duration_minutes not between 0 and 20160 then
    return private.fail('VALIDATION', 'Actual duration is out of range.');
  end if;

  select * into cur from public.events where id = p_event_id and user_id = uid for update;
  if not found then return private.fail('NOT_FOUND', 'Event not found'); end if;

  if cur.status = 'completed' then
    -- Repeated completion: no new history row; only reconcile changed details.
    if (p_actual_duration_minutes is not null and p_actual_duration_minutes is distinct from cur.actual_duration_minutes)
       or (p_notes is not null and p_notes is distinct from cur.completion_notes) then
      update public.events set
        actual_duration_minutes = coalesce(p_actual_duration_minutes, actual_duration_minutes),
        completion_notes = coalesce(p_notes, completion_notes)
      where id = cur.id returning * into ev;
      update public.completion_records set actual_duration_minutes = ev.actual_duration_minutes, notes = ev.completion_notes
        where event_id = ev.id and undone_at is null;
    else
      ev := cur;
    end if;
    return private.remember(uid, p_client_mutation_id, 'complete_event',
      jsonb_build_object('ok', true, 'event', private.event_json(ev), 'alreadyCompleted', true));
  end if;

  if not private.can_transition(cur.status, 'completed') then
    return private.fail('INVALID_TRANSITION', 'A ' || cur.status || ' event cannot be completed.');
  end if;

  update public.events set status = 'completed', completed_at = at_ts,
    actual_duration_minutes = p_actual_duration_minutes, completion_notes = left(p_notes, 4000)
  where id = cur.id returning * into ev;
  insert into public.completion_records (user_id, event_id, scheduled_start, scheduled_end, completed_at, actual_duration_minutes, notes)
    values (uid, ev.id, ev.start_at, ev.end_at, ev.completed_at, ev.actual_duration_minutes, ev.completion_notes);
  perform private.audit(uid, 'complete', 'event', ev.id, '{}');
  return private.remember(uid, p_client_mutation_id, 'complete_event', jsonb_build_object('ok', true, 'event', private.event_json(ev)));
end $$;

-- ---------------------------------------------------------------------------
-- Public API: other status changes (start, cancel, restore, undo completion, missed)
-- ---------------------------------------------------------------------------
create or replace function public.set_event_status(
  p_event_id uuid, p_status public.event_status, p_expected_version int default null, p_client_mutation_id uuid default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  uid uuid := private.require_uid();
  prof public.profiles;
  cached jsonb;
  cur public.events;
  ev public.events;
  conflicts jsonb;
begin
  if p_client_mutation_id is not null then
    cached := private.replay(uid, p_client_mutation_id);
    if cached is not null then return cached; end if;
  end if;
  if p_status = 'completed' then
    return private.fail('VALIDATION', 'Use complete_event to complete an event.');
  end if;
  perform private.lock_schedule(uid);
  select * into cur from public.events where id = p_event_id and user_id = uid for update;
  if not found then return private.fail('NOT_FOUND', 'Event not found'); end if;
  if p_expected_version is not null and cur.version <> p_expected_version then
    return private.remember(uid, p_client_mutation_id, 'set_event_status', private.fail('VERSION_CONFLICT',
      'This event was changed on another device.', jsonb_build_object('current', private.event_json(cur))));
  end if;
  if cur.status = p_status then
    return jsonb_build_object('ok', true, 'event', private.event_json(cur));
  end if;
  if not private.can_transition(cur.status, p_status) then
    return private.fail('INVALID_TRANSITION', 'Cannot change a ' || cur.status || ' event to ' || p_status || '.');
  end if;
  -- Restoring a cancelled event re-occupies its slot, so it must be free again.
  if cur.status = 'cancelled' then
    select * into prof from public.profiles where id = uid;
    conflicts := private.find_conflicts(uid, array[tstzrange(cur.start_at, cur.end_at, '[)')], prof.buffer_minutes, array[cur.id], '[]');
    if conflicts <> '[]'::jsonb then
      return private.conflict_failure(conflicts, private.suggest_slots(uid, (extract(epoch from cur.end_at - cur.start_at) / 60)::int,
        cur.start_at, cur.time_zone, prof.buffer_minutes, prof.day_start, prof.day_end, array[cur.id], '[]'));
    end if;
  end if;
  begin
    update public.events set status = p_status,
      completed_at = case when cur.status = 'completed' then null else completed_at end,
      is_exception = is_exception or (series_id is not null and p_status = 'cancelled')
    where id = cur.id returning * into ev;
  exception when exclusion_violation then
    return private.conflict_failure(private.find_conflicts(uid, array[tstzrange(cur.start_at, cur.end_at, '[)')], 0, array[cur.id], '[]'), '[]');
  end;
  if cur.status = 'completed' then
    update public.completion_records set undone_at = now() where event_id = cur.id and undone_at is null;
  end if;
  perform private.audit(uid, 'status:' || p_status, 'event', ev.id, jsonb_build_object('from', cur.status));
  return private.remember(uid, p_client_mutation_id, 'set_event_status', jsonb_build_object('ok', true, 'event', private.event_json(ev)));
end $$;

-- ---------------------------------------------------------------------------
-- Public API: delete
-- ---------------------------------------------------------------------------
create or replace function public.delete_event(
  p_event_id uuid, p_scope text default 'occurrence', p_client_mutation_id uuid default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  uid uuid := private.require_uid();
  cached jsonb;
  cur public.events;
  n int;
begin
  if p_client_mutation_id is not null then
    cached := private.replay(uid, p_client_mutation_id);
    if cached is not null then return cached; end if;
  end if;
  select * into cur from public.events where id = p_event_id and user_id = uid for update;
  if not found then
    -- Deleting something already gone is a success (idempotent retries).
    return private.remember(uid, p_client_mutation_id, 'delete_event', jsonb_build_object('ok', true, 'deleted', 0));
  end if;
  if cur.series_id is not null and p_scope = 'series' then
    delete from public.events where series_id = cur.series_id and status <> 'completed';
    get diagnostics n = row_count;
    delete from public.event_series where id = cur.series_id;
    perform private.audit(uid, 'delete_series', 'event_series', cur.series_id, jsonb_build_object('occurrences', n));
  elsif cur.series_id is not null then
    -- Keep a cancelled tombstone so the occurrence is not regenerated.
    update public.events set status = 'cancelled', is_exception = true where id = cur.id and status <> 'cancelled';
    n := 1;
    perform private.audit(uid, 'delete_occurrence', 'event', cur.id, '{}');
  else
    delete from public.events where id = cur.id;
    n := 1;
    perform private.audit(uid, 'delete', 'event', cur.id, jsonb_build_object('title', cur.title));
  end if;
  return private.remember(uid, p_client_mutation_id, 'delete_event', jsonb_build_object('ok', true, 'deleted', n));
end $$;

-- ---------------------------------------------------------------------------
-- Public API: insights
-- ---------------------------------------------------------------------------
create or replace function public.get_insights(p_from timestamptz, p_to timestamptz)
returns jsonb language sql stable security definer set search_path = '' as $$
  with e as (
    select * from public.events where user_id = private.require_uid() and start_at >= p_from and start_at < p_to
  )
  select jsonb_build_object(
    'ok', true,
    'scheduled', (select count(*) from e where status <> 'cancelled'),
    'completed', (select count(*) from e where status = 'completed'),
    'missed', (select count(*) from e where status = 'missed'),
    'overdue', (select count(*) from e where status in ('planned', 'in_progress') and end_at < now()),
    'rescheduled', (select count(*) from e where reschedule_count > 0),
    'byCategory', coalesce((select jsonb_agg(jsonb_build_object('categoryId', category_id, 'minutes', minutes))
      from (select category_id, sum(coalesce(actual_duration_minutes, extract(epoch from end_at - start_at) / 60))::int as minutes
            from e where status <> 'cancelled' group by category_id) c), '[]'))
$$;

-- ---------------------------------------------------------------------------
-- Maintenance (service role / pg_cron)
-- ---------------------------------------------------------------------------
create or replace function private.mark_missed_events(p_grace interval default interval '12 hours')
returns int language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  update public.events set status = 'missed' where status = 'planned' and end_at < now() - p_grace;
  get diagnostics n = row_count;
  return n;
end $$;

-- Materialize the next window of unbounded series. Occurrences that would now
-- collide with another event are recorded in recurrence_exceptions (never forced).
create or replace function private.extend_series_horizons() returns int
language plpgsql security definer set search_path = '' as $$
declare
  ser public.event_series;
  prof public.profiles;
  occ record;
  conflicts jsonb;
  ev public.events;
  n int := 0;
  new_horizon timestamptz := now() + interval '365 days';
begin
  for ser in select * from public.event_series
             where until_date is null and max_count is null and horizon_end < now() + interval '335 days' for update skip locked loop
    perform private.lock_schedule(ser.user_id);
    select * into prof from public.profiles where id = ser.user_id;
    for occ in select * from private.expand_series(ser.dtstart, ser.time_zone, ser.duration_minutes, ser.freq, ser.interval_count,
                 ser.by_weekday, null, null, new_horizon) x where x.occ_start > ser.horizon_end loop
      conflicts := private.find_conflicts(ser.user_id, array[tstzrange(occ.occ_start, occ.occ_end, '[)')], prof.buffer_minutes, '{}', '[]');
      if conflicts <> '[]'::jsonb then
        insert into public.recurrence_exceptions (series_id, user_id, original_start, reason, conflicting_event_id)
          values (ser.id, ser.user_id, occ.occ_start, 'skipped_conflict', (conflicts -> 0 ->> 'id')::uuid) on conflict do nothing;
        continue;
      end if;
      insert into public.events (user_id, calendar_id, series_id, original_start, title, description, location, start_at, end_at,
        time_zone, category_id, priority, source)
      values (ser.user_id, ser.calendar_id, ser.id, occ.occ_start, ser.title, ser.description, ser.location, occ.occ_start, occ.occ_end,
        ser.time_zone, ser.category_id, ser.priority, ser.source)
      on conflict (series_id, original_start) do nothing
      returning * into ev;
      if ev.id is not null then perform private.set_reminders(ser.user_id, ev.id, to_jsonb(ser.reminders)); n := n + 1; end if;
    end loop;
    update public.event_series set horizon_end = new_horizon where id = ser.id;
  end loop;
  return n;
end $$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
revoke all on function public.check_availability(timestamptz, timestamptz, uuid, jsonb, jsonb, text) from public, anon;
revoke all on function public.create_event(jsonb, uuid, jsonb) from public, anon;
revoke all on function public.update_event(uuid, jsonb, int, text, uuid, jsonb) from public, anon;
revoke all on function public.complete_event(uuid, timestamptz, int, text, uuid) from public, anon;
revoke all on function public.set_event_status(uuid, public.event_status, int, uuid) from public, anon;
revoke all on function public.delete_event(uuid, text, uuid) from public, anon;
revoke all on function public.get_insights(timestamptz, timestamptz) from public, anon;
grant execute on function public.check_availability(timestamptz, timestamptz, uuid, jsonb, jsonb, text) to authenticated;
grant execute on function public.create_event(jsonb, uuid, jsonb) to authenticated;
grant execute on function public.update_event(uuid, jsonb, int, text, uuid, jsonb) to authenticated;
grant execute on function public.complete_event(uuid, timestamptz, int, text, uuid) to authenticated;
grant execute on function public.set_event_status(uuid, public.event_status, int, uuid) to authenticated;
grant execute on function public.delete_event(uuid, text, uuid) to authenticated;
grant execute on function public.get_insights(timestamptz, timestamptz) to authenticated;
grant execute on function private.mark_missed_events(interval), private.extend_series_horizons() to service_role;
