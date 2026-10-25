# Security & privacy

## Data inventory

| Data | Where it lives | Who can access it |
| --- | --- | --- |
| Sign-in session (Google account ID, name, email, or "no account") | Device keychain or keystore (`dayflow.session`) | App only; there is no DayFlow server |
| Events, notes, completions, preferences | On-device SQLite, one file per account | App only; included in OS device backups if enabled |
| Google OAuth tokens | Native Google SDK storage on the device | App only; never sent to DayFlow servers |
| Spreadsheet rows | User's own Google Drive | User |
| Voice audio | Not stored (`persist: false`); OS speech service processes it (on-device when supported) | Apple or Google speech service when not on-device |
| Phone calendar busy times | Read on demand, kept in memory only | App only |
| Crash reports (only if `EXPO_PUBLIC_SENTRY_DSN` is set; user can turn off) | Sentry, deleted within 90 days | You as project owner |
| Crash-report choice | Device keystore (`crash_reports`), device-wide | App only |

## Controls

- **Sign-in scope.** Google sign-in asks for name and email only. Drive access (`drive.file`) is requested separately, only when the user connects Sheets. The session only selects which on-device calendar opens; with no server data behind it, there is nothing for a stolen session to reach. Use App lock to protect the phone's calendar.

- **Least privilege:**
  - Google scope `drive.file`, so DayFlow sees only the spreadsheet it creates.
  - Calendar access is read-only; `WRITE_CALENDAR` is blocked in `app.config.ts`.
  - Unused Android permissions are blocked.
  - The microphone is used only while the user taps the mic.
- **No secrets in the app.** Only public identifiers (`EXPO_PUBLIC_*`): OAuth client IDs and the Sentry DSN. There are no server keys, because there is no DayFlow server.
- **Transport:** HTTPS only (Google APIs, Sentry).
- **Input safety:**
  - All user and voice text is length-limited and stripped of control characters.
  - SQL uses bound parameters only.
  - LIKE patterns are escaped.
  - Sheets writes use `RAW`, which prevents formula injection.
  - Voice text is parsed into structured fields and never executed.
- **Outside requests are untrusted** (Siri, app shortcuts, `dayflow://` links from any other app):
  - Every link passes through `src/app/+native-intent.tsx`. Only Today, the calendar, a new event and the voice screen can be opened from outside; settings, event edit/delete, integrations and account screens cannot.
  - Text from outside is cleaned by `sanitizeAssistantText` (control, zero-width and bidi-override characters removed, 300-character cap) and only pre-fills the voice review screen, which is labelled "Request from outside DayFlow".
  - **Permission first.** The first request that carries text (Siri, Bixby/Gemini routines, other apps) shows "Allow requests from assistants?" with Allow / Only this time / Don't allow. The choice is stored per account (`assistantAccess`) and can be changed in onboarding or Settings → Assistants & shortcuts. Blocked requests are dropped and the user is told. Opening a screen (shortcuts) needs no permission because it carries no content.
  - Nothing is created, moved, completed or cancelled without the user tapping Confirm. Siri requests wait in the native queue until the user is signed in and unlocked; only the newest one is acted on.
- **App lock (optional).** Settings → App lock asks for fingerprint, face or the phone's PIN on open and after 30 seconds in the background, and hides content in the app switcher. Turning it on or off requires authenticating. It needs a phone screen lock; if that is later removed, the app opens (there is nothing stronger to check against).
- **Destructive actions confirmed.** Delete, cancel by voice, sign-out with data removal, and account deletion all ask first. Ambiguous voice targets require the user to pick one.
- **Crash reports without content.** `src/services/crash-reports.ts` sends no user id, screenshots, view hierarchy, request bodies or extras. It drops console, touch and navigation breadcrumbs (they can contain event titles or voice text), keeps only the host of network requests, and blanks dates and times in error messages. Native crashes are not filtered by this JS code; they contain stack traces and device details. Turn on *Prevent storing of IP addresses* in the Sentry project.
- **Privacy-aware logging.** No analytics.
- **Account separation.** Each account gets its own database file, so a shared phone doesn't mix data.
- **Data rights.** Export everything as JSON (Settings → Export my data). Account deletion revokes Google access, deletes the server account and wipes local data.

## Known limitations

- On-device data is protected by the OS sandbox and device encryption, not by an extra app-level encryption layer. SQLCipher is a possible later addition.
- Losing or resetting the phone without an OS backup loses calendar data. Completed activities synced to Google Sheets remain. Cross-device sync is not in v1.
- External calendars cannot be locked, so a clash can still be created from another app after DayFlow's check.
- Reminder delivery time depends on the OS (Doze, battery saving, the iOS 64-pending-notification limit; DayFlow keeps a rolling 14-day window).
