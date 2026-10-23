# Security & privacy

## Data inventory

| Data | Where it lives | Who can access it |
| --- | --- | --- |
| Email + password hash | Supabase Auth (server) | User; you as project owner |
| Session tokens | Device keychain or keystore (`expo-secure-store`, chunked) | App only |
| Events, notes, completions, preferences | On-device SQLite, one file per account | App only; included in OS device backups if enabled |
| Google OAuth tokens | Native Google SDK storage on the device | App only; never sent to DayFlow servers |
| Spreadsheet rows | User's own Google Drive | User |
| Voice audio | Not stored (`persist: false`); OS speech service processes it (on-device when supported) | Apple or Google speech service when not on-device |
| Phone calendar busy times | Read on demand, kept in memory only | App only |

## Controls

- **Least privilege:**
  - Google scope `drive.file`, so DayFlow sees only the spreadsheet it creates.
  - Calendar access is read-only; `WRITE_CALENDAR` is blocked in `app.config.ts`.
  - Unused Android permissions are blocked.
  - The microphone is used only while the user taps the mic.
- **No secrets in the app.** Only public identifiers (`EXPO_PUBLIC_*`): the Supabase anon key and OAuth client IDs. The service-role key exists only inside the Supabase Edge Function runtime.
- **Authorization on the server.** `delete-account` identifies the user from the verified JWT, never from the request body.
- **Transport:** HTTPS only (Supabase, Google APIs).
- **Input safety:**
  - All user and voice text is length-limited and stripped of control characters.
  - SQL uses bound parameters only.
  - LIKE patterns are escaped.
  - Sheets writes use `RAW`, which prevents formula injection.
  - Voice text is parsed into structured fields and never executed.
- **Destructive actions confirmed.** Delete, cancel by voice, sign-out with data removal, and account deletion all ask first. Ambiguous voice targets require the user to pick one.
- **Privacy-aware logging.** No analytics. Edge Function logs contain only user IDs and event names, never content.
- **Account separation.** Each account gets its own database file, so a shared phone doesn't mix data.
- **Data rights.** Export everything as JSON (Settings → Export my data). Account deletion revokes Google access, deletes the server account and wipes local data.

## Known limitations

- On-device data is protected by the OS sandbox and device encryption, not by an extra app-level encryption layer. SQLCipher is a possible later addition.
- Losing or resetting the phone without an OS backup loses calendar data. Completed activities synced to Google Sheets remain. Cross-device sync is not in v1.
- External calendars cannot be locked, so a clash can still be created from another app after DayFlow's check.
- Reminder delivery time depends on the OS (Doze, battery saving, the iOS 64-pending-notification limit; DayFlow keeps a rolling 14-day window).
