-- Final privilege hardening for the private schema.
-- Check constraints and non-definer triggers run as the calling role, so the
-- `authenticated` role needs USAGE on `private` and EXECUTE on a few pure helpers.
-- Everything else in `private` (maintenance and internal functions) is locked
-- down explicitly, because functions are executable by PUBLIC by default.
-- `private` is never exposed through the Data API.

grant usage on schema private to authenticated;
revoke execute on all functions in schema private from public, anon, authenticated;
grant execute on function private.is_valid_time_zone(text) to authenticated;
grant execute on function private.touch_updated_at() to authenticated;
grant execute on function private.iso(timestamptz) to authenticated;
grant execute on all functions in schema private to service_role;
alter default privileges in schema private revoke execute on functions from public;
