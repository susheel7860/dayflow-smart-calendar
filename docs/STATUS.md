# Status (2026-10-24)

## Implemented

| Area | Status |
| --- | --- |
| Screens | Sign-in, onboarding (time zone, permissions on opt-in), Today dashboard, Calendar (day, 3-day, week, month, agenda; swipe; current-time line; category colors; device-calendar busy overlay; clash highlight; search and category filter), create/edit/detail, voice assistant, completed history (filters, scheduled vs actual, sync badges, paging), insights, Google Sheets, settings, categories |
| Event lifecycle | Create, view, edit, delete, complete (actual time and notes), undo, start/pause, cancel/restore, reschedule, duplicate, search, filter |
| Recurrence | Daily, weekly (weekdays), monthly, interval, until or count; single-occurrence vs series edits and deletes; rolling 12-month horizon |
| Conflict prevention | Mutex + transactional revalidation + SQLite trigger backstop; buffer; device calendars; series; suggestions |
| Voice | Real speech recognition (expo-speech-recognition), typed fallback, create, move, complete, cancel and query; clarification questions; ambiguity picker; destructive confirmation |
| Sheets | On-device Google Sign-In (`drive.file`), spreadsheet creation, durable outbox, idempotent upsert, backoff, retry, crash recovery, reauth pause, disconnect and reconnect |
| Reminders | Local notifications, default reminders, reschedule and cancel on change, permission handling, rolling window |
| Assistants | Siri & Shortcuts (iOS, expo-app-intents), Android app shortcuts, safe `dayflow://` links for Gemini/Bixby/automation apps, in-app guide per platform; **asks the user's permission** (Allow / Only this time / Don't allow) before the first outside request is used, also offered in onboarding and Settings |
| Past times | Creating or moving an event to a time that has passed shows a warning and asks before saving; repeating events start at the next upcoming occurrence |
| Security | Optional app lock (fingerprint / face / PIN, re-lock after 30 s, hidden in app switcher); outside links limited to four screens; outside text cleaned and always confirmed |
| Account & privacy | Continue with Google (name + email, kept on the phone; no server) or without an account; per-account local database; Sheets reuses the Google account and asks for Drive access only then; JSON export; sign-out (keep or wipe); delete account (wipes the phone's data and revokes Google access) |
| Design | Light/dark tokens, accessible labels and roles, font scaling (capped at 1.8×), 44–48 pt touch targets, empty and error states |

## Verified on this machine

| Check | Result |
| --- | --- |
| `npx eslint . --max-warnings 0` | Pass |
| `npx tsc --noEmit` (strict) | Pass |
| Unit tests (date parsing, DST, midnight, conflicts, recurrence, statuses, completion maths, voice parser, reminders, outside-link and text sanitizing, repeating events never start in the past, crash-report scrubbing and opt-out) | 56/56 |
| Local database tests (real SQLite schema: conflicts, 10-way concurrency, triggers, series edits, idempotent completion, outbox, crash recovery, backoff, expired credentials, recurring rows) | 21/21 |
| UI flow tests (create; overlap rejection and suggestion; reschedule; complete; voice with mocked speech; AM/PM clarification; ambiguous target; Sheets connect, disconnect and reconnect; failed-sync recovery; expired access; assistant pre-fill needs confirmation; app lock cancel/unlock/no-loop/re-lock/enable rules; one-tap complete; week strip; Siri routing; assistant permission allow / once / deny; past-time warning; speech starts online when the offline language pack is missing; Google sign-in session, cancel, no-account, Sheets reuses the account, sign-out, delete, tampered session) | 38/38 |
| Optional cloud module on PostgreSQL 16 (RLS, concurrency, exclusion constraint, outbox) | 30/30 |
| `expo export` Android and iOS bundles | Pass |
| `expo-doctor` | 20/20 |
| `expo prebuild` (Android) with permission audit | Pass |
| Android release APK on emulator (Android 15, x86_64): onboarding, notification permission, Today, native tabs, Calendar | Pass |
| Emulator: `dayflow://voice?text=…` pre-fills review and saves only on Confirm; blocked links (`event/edit`, `settings`) land on Today; Back from a linked screen returns to Today; link before onboarding shows onboarding; 3 app shortcuts registered | Pass |
| Emulator: outside request shows the permission prompt first; Allow is remembered (next request goes straight to review); past start shows a warning banner and a "Save anyway?" dialog | Pass |
| Emulator: sign-in without a Google client ID offers only "Continue without an account"; the session survives an app restart; onboarding → Today without the old development banner; Settings → Delete all data erases and returns to sign-in | Pass |
| Emulator: release APK with the Sentry SDK and no DSN starts normally; crash reporting stays off and its Settings switch is hidden | Pass |
| Emulator: microphone starts listening when the phone's offline English pack is not downloaded (previously failed with "language not supported", Android error 13); stopping with silence shows "I didn't hear anything" | Pass |
| Emulator: App lock on with PIN, re-locks after 35 s in background, stays locked after cancel without re-prompting, unlocks with PIN; one-tap complete; week strip opens the day | Pass |
| Browser preview walkthrough (headless Chrome: onboarding, add event, overlap rejection and suggested slot, voice command, all tabs) | Pass |

## Not verified here

- **Siri (iOS).** The Swift intents in `app-intents/` and `expo-app-intents` (alpha) have not been compiled or run, because iOS cannot be built on Linux. Build with `eas build --platform ios` and test "Add an event in DayFlow" before release.
- **A real phone, and iOS.** The release APK was launched on an Android emulator only. iOS cannot be built on Linux (needs macOS + Xcode, or `eas build --platform ios`). Speech, reminders firing and Google Sign-In still need a manual smoke test on real devices.
- **Sentry crash reports with a real DSN.** Scrubbing is unit-tested; send one test crash from a preview build and check the report before release (SETUP.md).
- **Live Google sign-in and Sheets.** No Google client ID was available. Sheets is tested against a faithful fake of the REST endpoints it uses.
- **Performance baselines** (cold start, calendar scroll FPS) have not been measured. Measure them on a mid-range Android device before release.

## Needs your accounts or configuration

1. Google Cloud OAuth clients (web, Android with debug, upload and **Play signing** SHA-1s; iOS optional) and a published consent screen (SETUP §4).
2. `APP_BUNDLE_ID`, chosen permanently before the first Play upload. The default is `dev.susheel.dayflow` (Susheel's developer ID); change it before the first upload if the app moves to another owner.
3. A hosted privacy policy and a web account-deletion page (DEPLOYMENT).
4. A license for the repository (none is included; that means all rights reserved).

## Known limitations & future work

- No cross-device sync in v1, by design (local-first). `server/cloud-sync` holds a tested backend if you want it later, but it changes the privacy disclosures.
- External calendars are checked but cannot be locked (see ARCHITECTURE).
- Hindi/Hinglish: lexicon architecture and basic phrases only. English is the supported language.
- Sheets sync runs while the app is open (after changes, on start and foreground, on reconnect). Background sync (expo-background-task) is not added yet.
- Linking an existing spreadsheet would need the broader `spreadsheets` scope; v1 creates its own sheet.
- Microsoft Excel (Graph) integration is not started.
- No app-level database encryption (relies on OS device encryption).
- No "this and following" series edit. Series edits apply to all future occurrences.
