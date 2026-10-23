# API & contracts

DayFlow v1 has no data API on a server. Its "API" is the typed on-device persistence layer, plus one Edge Function and the Google Sheets format.

## Result envelope

Every mutation returns `MutationResult<T>` (`src/domain/types.ts`):

```ts
type MutationResult<T> =
  | { ok: true; value: T }
  | { ok: false; code: DomainErrorCode; message: string;
      conflicts?: ConflictInfo[];          // EVENT_CONFLICT
      suggestions?: TimeRange[];           // EVENT_CONFLICT
      fieldErrors?: Record<string, string>;// VALIDATION
      current?: CalendarEvent };           // VERSION_CONFLICT
```

| Code | Meaning | UI behaviour |
| --- | --- | --- |
| `VALIDATION` | Bad input (empty title, end ≤ start, > 14 days, bad zone, bad reminders or rule) | Field errors |
| `EVENT_CONFLICT` | Overlaps existing or external busy time (including buffer) | Conflict panel and tappable suggestions |
| `VERSION_CONFLICT` | Event changed since it was opened (`expectedVersion` mismatch) | Ask to reopen; nothing overwritten |
| `INVALID_TRANSITION` | e.g. completing a cancelled event | Message |
| `NOT_FOUND` | Missing event | Message |
| `UNKNOWN` | Unexpected storage error | Generic message |

## `EventRepository` (`src/data/event-repository.ts`)

| Method | Description |
| --- | --- |
| `listRange({start,end}, {includeCancelled?})` | Events overlapping the range, ordered by start |
| `get(id)` | One event |
| `search(text, {categoryId?, status?, limit?})` | Title, location or description search (LIKE, escaped) |
| `listCompleted({categoryId?, minMinutes?, maxMinutes?, limit?, offset?})` | Completion history, paginated |
| `checkAvailability(range, {excludeIds?, recurrence?, timeZone, externalBusy?})` | Read-only `{conflicts, suggestions}` for live form feedback |
| `create(draft, {externalBusy?, id?})` | Single event or series. Validates, then checks conflicts inside a transaction |
| `update(id, patch, {scope: 'occurrence' \| 'series', expectedVersion?, externalBusy?})` | Edit or reschedule. Time changes increase `rescheduleCount`; a missed event moved to the future becomes planned |
| `complete(id, {completedAt?, actualDurationMinutes?, notes?})` | Idempotent completion; writes history and the sheet outbox job |
| `setStatus(id, 'planned' \| 'in_progress' \| 'cancelled' \| 'missed', {expectedVersion?})` | Start, pause, cancel, restore (re-checks conflicts), undo completion |
| `remove(id, scope)` | Delete an event, one occurrence (tombstone) or the series (keeps completed) |
| `markMissed(graceHours = 12)` | Planned and long past → `missed` |
| `extendSeriesHorizons()` | Rolling 12-month materialization for open-ended series |
| `syncJobs()`, `syncStatusFor(ids)` | Outbox state for the UI |

`EventDraft` fields: `title, description?, notes?, location?, startAt, endAt, timeZone, categoryId?, priority, reminders (minutes before, ≤ 5), recurrence?, source ('manual' | 'voice' | 'import')`.

`app-store.ts` `actions` wrap these calls. They add phone-calendar busy blocks when that setting is on, then refresh reminders and run the sheet worker.

## `SheetsSyncWorker` (`src/sync/sheets-worker.ts`)

| Method | Description |
| --- | --- |
| `runOnce(limit = 25)` | Lease and process due jobs. Returns `{claimed, synced, retried, failed, paused}` |
| `retry(ids?)` | Failed → pending (attempts reset) |
| `requeueAll()` | Re-send everything (after choosing a new spreadsheet) |
| `counts()` | `{pending, syncing, synced, failed}` |

## Google Sheets row format

Sheet `Completed`, header row written automatically:

| Column | Value |
| --- | --- |
| A Event ID | Occurrence ID (stable upsert key) |
| B Title | |
| C Category | |
| D Scheduled start / E Scheduled end | `yyyy-MM-dd HH:mm` in the event's zone |
| F Actual completion | same format |
| G Planned duration (min) / H Actual duration (min) | H is blank unless entered |
| I Status | `completed`, `planned` (reopened), `deleted` |
| J Priority, K Completion notes, L Source | |
| M Last updated | |
| N Sync status | `synced` / `reopened in DayFlow` / `removed in DayFlow` |
| O Time zone | IANA zone for columns D to F and M |

## Edge Function: `delete-account`

`POST /functions/v1/delete-account` with the user's Supabase JWT and body `{"confirm":"DELETE"}`.

- `200 {"ok":true}`: auth user deleted.
- `401`: missing or invalid JWT.
- `400`: no confirmation.

The caller is identified from the JWT only. Local data is wiped by the app.
