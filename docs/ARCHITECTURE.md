# Architecture

## Diagrams

The editable source is [`architecture.drawio`](architecture.drawio): open it at [app.diagrams.net](https://app.diagrams.net) or with the Draw.io VS Code extension. It has six pages, also exported as PNG below. After editing a page, export it again (File → Export as → PNG, 150 % zoom) over the matching file in [`diagrams/`](diagrams/).

| Page | Shows |
| --- | --- |
| [1 · System context](diagrams/1-system-context.png) | What lives on the phone, the only two network destinations, and outside entry points |
| [2 · App layers](diagrams/2-app-layers.png) | Code layers in `src/` and who calls whom |
| [3 · Safe event write](diagrams/3-safe-event-write.png) | Mutex → transaction re-check → triggers; what happens on a clash |
| [4 · Assistants & links](diagrams/4-assistants-and-links.png) | Siri, shortcuts and links, with each security gate |
| [5 · Sheets outbox](diagrams/5-sheets-outbox.png) | `sync_jobs` states, retries, auth pause, crash recovery |
| [6 · Event status](diagrams/6-event-status.png) | Allowed status transitions |

![System context](diagrams/1-system-context.png)

![App layers](diagrams/2-app-layers.png)

![Safe event write](diagrams/3-safe-event-write.png)

![Assistants and links](diagrams/4-assistants-and-links.png)

![Sheets outbox](diagrams/5-sheets-outbox.png)

![Event status](diagrams/6-event-status.png)

## Principles

1. **Local-first, no server data.** The device is the source of truth for all calendar data. There is no DayFlow server: sign-in uses the phone's Google account (name and email kept on the phone) or no account at all. This keeps the privacy surface and the Play Store Data safety disclosure minimal, costs nothing per user, and keeps every feature working offline.
2. **One trusted write path.** Every mutation goes through `EventRepository` (`src/data/event-repository.ts`). Screens and the voice assistant never write SQL.
3. **Pure, tested domain logic.** Time, conflicts, recurrence, statuses and voice parsing live in `src/domain/` with no React Native dependencies.

```
 UI (Expo Router screens)        voice assistant
        │                               │  parseCommand → buildDraft / matchTargets
        ▼                               ▼
   state/app-store.ts  — actions: create / update / complete / setStatus / remove
        │   (adds phone-calendar busy blocks, then refreshes reminders and runs the sheet worker)
        ▼
   data/event-repository.ts  ── Mutex ── SQLite transaction ── triggers (backstop)
        │                                   │
        │   same transaction                ▼
        └──────────────► sync_jobs (outbox) ──► sync/sheets-worker.ts ──► Google Sheets API
                                                  (on-device, user's own OAuth token)
```

## Layers

| Layer | Files | Notes |
| --- | --- | --- |
| Screens | `src/app/**` | Expo Router; `Stack.Protected` gates sign-in → onboarding → app; `AppLockGate` covers the app when locked |
| State | `src/state/app-store.ts` | zustand; one SQLite database per signed-in account (`dayflow-<userId>.db`) |
| Persistence | `src/data/sql.ts`, `event-repository.ts`, `settings-repository.ts` | Schema migrations, triggers, repositories |
| Sync | `src/sync/sheets.ts`, `sheets-worker.ts` | Sheets REST client + outbox processor |
| Services | `src/services/*` | Auth, Google Sign-In, notifications, speech, device calendar, app lock, Siri bridge, export |
| Entry points | `src/app/+native-intent.tsx`, `app-intents/`, `plugins/` | Link allowlist, Siri intents (Swift), Android app shortcuts |
| Domain | `src/domain/*` | Pure TypeScript, Luxon for all date math |

## Conflict prevention

Rule (half-open intervals, so back-to-back events are allowed):

```
existing_start < new_end  AND  existing_end > new_start
```

With a user buffer `b`, the candidate is widened to `[start − b, end + b)` before comparing.

How a write is protected:

1. **Serialization.** `EventRepository` runs every write through an async `Mutex`, so simultaneous taps, voice commands and background refreshes cannot interleave.
2. **Revalidation inside the transaction.** Busy blocks are re-read inside the SQLite transaction immediately before the insert or update. Device-calendar busy blocks, if enabled, are fetched just before the call.
3. **Database backstop.** `BEFORE INSERT/UPDATE` triggers raise `EVENT_CONFLICT` if any non-cancelled events overlap. A separate trigger rejects invalid status transitions.
4. **Helpful failures.** A conflict returns the conflicting events (title and time, and for series which occurrence) plus up to 3 suggested free slots. Suggestions sit inside the working hours, respect the buffer, are never in the past, and come from the same local day first. Series get alternative times of day that are free for every occurrence.
5. **Never silent.** Existing events are never moved or deleted to make room.

Cancelled events do not occupy time. Restoring one re-runs the conflict check.

**External calendar limitation:** DayFlow reads busy times from the phone's other calendars (Google, Outlook, iCloud) through the OS calendar API. It cannot lock those calendars, so an event added elsewhere after DayFlow's check can still overlap. The app shows external busy blocks as dashed outlines and highlights overlaps.

## Recurrence model

- `series` holds the rule (`daily | weekly | monthly`, interval, weekdays, until or count), the first start and the time zone.
- Occurrences are **materialized** as rows in `events` (`series_id`, `original_start`), so every occurrence is covered by the overlap rule. Open-ended series materialize 365 days ahead, and `extendSeriesHorizons()` runs on app start to keep the window rolling. If a newly generated occurrence would clash, it is recorded in `recurrence_exceptions` (shown on the event screen) instead of being forced in.
- Occurrences keep their **local wall-clock time** across DST (7:00 AM stays 7:00 AM). Monthly rules on the 29th–31st skip months without that day (RFC 5545).
- **Edit one occurrence:** that row changes and becomes an exception (`is_exception = 1`).
- **Edit the series:** updates the rule and template, then deletes and regenerates future, untouched, not-completed occurrences. Exceptions, cancellations and history are kept; occurrences are matched by local date, so they survive a time-of-day change. If the new pattern would conflict, the whole edit rolls back.
- **Delete one occurrence:** leaves a cancelled tombstone so it is not regenerated.
- **Delete the series:** removes non-completed occurrences. Completed ones stay as standalone history.

## Event lifecycle

```
planned ─► in_progress ─► completed ─► planned (undo)
   │  ▲          │
   │  └──────────┘ (pause)
   ├─► cancelled ─► planned (restore; re-checks conflicts)
   └─► missed ─► completed | planned (reschedule) | cancelled
```

- `missed` is set automatically for planned events that ended more than 12 hours ago (on app start and foreground). Until then, past planned events show as **Overdue**.
- Completion stores `completed_at`, `actual_duration_minutes` and `completion_notes` separately from `start_at`/`end_at`; the schedule is never overwritten. History lives in `completion_records`, and undo sets `undone_at`.
- Completing an already-completed event is **idempotent**: no new history row, only changed details are reconciled.
- Rules are enforced in `domain/status.ts`, in the repository, and by a SQLite trigger.

## Spreadsheet sync (durable outbox)

1. User completes an event.
2. In the **same transaction**, `enqueueSync` inserts or bumps a `sync_jobs` row: one per event (occurrence) with a snapshot `payload` and an increasing `revision`.
3. The worker (`SheetsSyncWorker.runOnce`) runs after changes, on app start or foreground, on reconnect, and on demand.
   - It leases due jobs (`status = 'syncing'`, `locked_at`). Leases older than 5 minutes are reclaimed, which covers an app killed mid-sync.
   - It upserts the row **keyed by event ID in column A**: try the remembered row, then search column A, then append. A retry after a crash therefore updates instead of duplicating.
   - If the event changed during the sync (revision moved on), the job returns to `pending` rather than `synced`.
   - Transient errors (network, 429, 5xx) back off exponentially: 30 s, 1 m, 2 m … capped at 1 h with jitter, up to 8 attempts, then `failed`. Users can retry manually.
   - Permanent errors (sheet deleted, no permission) fail immediately.
   - Auth errors (revoked or expired Google access) pause the whole queue without using up attempts and show **Reconnect**.
4. Later edits, undo and deletion of a synced completion update the same row. Deletion marks it `deleted`; it does not remove the row.
5. The UI shows per-event badges (In sheet, Pending, Failed) and overall counts.

The spreadsheet is a **record**, never the database. Values are written with `valueInputOption=RAW`, so user text like `=HYPERLINK(...)` is never evaluated as a formula.

## Offline behaviour

Everything except Google Sheets works offline, because the data is local. Sheet records queue durably and flush when connectivity returns (`expo-network` listener) or on the next app start. There is no cross-device sync in v1, so there are no cross-device write conflicts; see `server/cloud-sync` for the designed multi-device path.

## Time handling

- Instants are stored as normalized UTC ISO strings (`YYYY-MM-DDTHH:MM:SSZ`), so string order equals time order in SQL.
- Each event stores its IANA `time_zone`. All wall-clock maths (relative dates, DST, midnight crossing, recurrence) uses Luxon with an explicit zone.
- Non-existent local times (spring-forward) shift forward. Durations are absolute.

## Voice pipeline

`useSpeech` (expo-speech-recognition, on-device recognition when supported, audio never saved) produces a transcript. `parseCommand` (rule-based; English plus early Hinglish lexicon) turns it into an intent with fields and **issues**.

- Missing or ambiguous items become questions with answer chips: no date, AM/PM unknown, "next Tuesday" said on a Monday, Hindi "kal".
- Create opens the normal editable form, which runs the same conflict check.
- Move, complete and cancel use `matchTargets`. Several candidates mean the user must pick. Cancel needs an explicit destructive confirmation.
- A typed-command fallback is always available.

## Assistants & shortcuts

All outside entry points end on an existing screen, so they reuse the same confirmation and conflict checks.

| Platform | Entry point | Implementation |
| --- | --- | --- |
| iOS | Siri phrases "Add an event in DayFlow", "Show my day in DayFlow"; Shortcuts app; Spotlight | `expo-app-intents` (alpha) with Swift intents in `app-intents/`. `useAssistantIntents` routes them in JS. |
| Android | Long-press app shortcuts: Add event, Voice, Today | `plugins/with-android-shortcuts.js` (static `shortcuts.xml`) |
| Android | Gemini / Bixby: "open DayFlow" | Standard app launch. Gemini's app integration (AppFunctions) is a private preview and Bixby capsules are discontinued, so neither can add events directly yet. |
| Any | `dayflow://voice?text=…` from Shortcuts, Tasker, Samsung Routines | `+native-intent.tsx` → `safeIncomingPath` allowlist |

See SECURITY_PRIVACY for how this input is treated.

## Data model (SQLite, `src/data/sql.ts`)

| Table | Purpose |
| --- | --- |
| `events` | Single events and materialized occurrences: schedule, status, completion fields, `version` |
| `series` | Recurrence rule and template data |
| `recurrence_exceptions` | Occurrences skipped because of conflicts |
| `completion_records` | Completion history (undo-aware) |
| `sync_jobs` | Sheets outbox |
| `categories` | Built-in (work, personal, health, study, errands) and custom |
| `kv` | Preferences, onboarding flag, Sheets destination metadata (no tokens) |
| `scheduled_notifications` | OS notification IDs per reminder (for cancel and reschedule) |
| `status_transitions` | Allowed transitions (used by the trigger) |

Deletion rules: deleting a category sets `category_id = NULL`. Deleting an event cascades its completion records. Deleting a series keeps completed occurrences (`series_id = NULL`).

## Optional: multi-device cloud sync (`server/cloud-sync`)

Kept for a future opt-in feature: Postgres migrations with RLS, transactional RPCs (advisory locks plus a `btree_gist` exclusion constraint), a server-side outbox and Edge Functions. It has 30 integration tests against real Postgres (`npm run db:up && npm run test:cloud`). **It is not deployed or used by the app.** Enabling it would mean storing calendar data on the server, which changes the privacy disclosures.
