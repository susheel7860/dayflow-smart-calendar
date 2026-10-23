# Optional: multi-device cloud sync backend (not used by DayFlow v1)

DayFlow v1 is local-first and stores no calendar data on a server. This folder keeps a fully designed and tested **server-side** implementation for a possible future, opt-in "sync across devices" feature.

| Piece | Location |
| --- | --- |
| Postgres schema, RLS, transactional RPCs | `migrations/` |
| Outbox trigger + worker RPCs | `migrations/20261024000400_sync_outbox.sql` |
| Edge Functions (server-side Google OAuth, Sheets worker, export/delete) | `functions/` |
| pg_cron schedules | `sql/schedule-jobs.sql` |
| Integration tests (real Postgres) | `tests/` |

Highlights:
- Row-Level Security on every table. Clients can only `SELECT`; all writes go through `SECURITY DEFINER` functions.
- Two layers of conflict protection: a per-user advisory lock with revalidation, plus an `EXCLUDE USING gist` constraint as a hard guarantee.
- Idempotency keys and optimistic versions, ready for an offline outbox.

Run the tests:

```bash
npm run db:up        # Docker: postgres:16-alpine with a Supabase auth shim + these migrations
npm run test:cloud   # 30 tests
npm run db:down
```

**Before enabling this:** it moves calendar content to your server. Update the privacy policy and the Play Data safety form, add a client sync engine, and move these migrations to `supabase/migrations/`. `functions/_shared/sheets-sync.ts` duplicates `src/sync/sheets.ts`; keep them in step.
