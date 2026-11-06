# DayFlow

A private, local-first calendar for iOS and Android with voice scheduling, guaranteed no double-booking, and automatic logging of completed activities to the user's own Google Sheet.

- **Your calendar stays on your phone.** Events live in an on-device SQLite database. There is no DayFlow server: sign-in is "Continue with Google" on the phone, or no account at all.
- **No overlaps, ever.** Every write is serialized, re-validated inside a transaction (with an optional buffer and the phone's other calendars), and backstopped by database triggers. Conflicts come with suggested free slots.
- **Voice-first.** "Schedule gym every Monday, Wednesday and Friday at 7 AM." The parser never guesses a missing date or AM/PM; it asks.
- **Works with your phone's assistant.** Siri and the Shortcuts app on iPhone; app shortcuts and safe links on Android for Gemini, Bixby and automation apps. Outside requests only pre-fill a review screen; nothing changes until you confirm.
- **Optional app lock** with fingerprint, face or phone PIN.
- **Completion tracking.** Completing an event writes a durable outbox record in the same transaction; a worker upserts it to Google Sheets (idempotent, retried with backoff, recoverable after crashes).

Built with Expo SDK 58 (React Native 0.88, TypeScript, Expo Router).

![DayFlow system context](docs/diagrams/1-system-context.png)

## See the UI

```bash
./run-ui.sh            # browser preview → http://localhost:8090 (no phone or emulator needed)
./run-ui.sh android    # real app on an Android phone/emulator (needs Android Studio / SDK)
./run-ui.sh apk        # standalone release APK → ./DayFlow.apk (needs Android SDK + JDK 17)
./run-ui.sh ios        # iOS simulator (macOS + Xcode)
```

In the browser, press F12 → Ctrl+Shift+M for a phone-sized view. The preview is for looking at screens: data resets on reload, and voice, Google Sheets, reminders and phone-calendar checks only work in the mobile app.

## Quick start

```bash
nvm use            # Node 22 (see .nvmrc) — required by Expo SDK 58
npm install
cp .env.example .env   # optional: add a Google client ID for Google sign-in and Sheets
npm test               # unit + on-device database + UI tests
npx expo run:android   # development build (voice, Google Sign-In and calendar need native modules)
```

Without a Google OAuth client ID the app offers only **Continue without an account**, and everything except Google sign-in and Sheets works. See [docs/SETUP.md](docs/SETUP.md).

> Expo Go is not enough: speech recognition, Google Sign-In and device calendars are native modules. Use a development build (`npx expo run:android` / `run:ios`, or `eas build --profile development`).

## Scripts

| Command | What it does |
| --- | --- |
| `npm test` | Unit, local-database (real SQLite schema) and UI flow tests |
| `npm run typecheck` | TypeScript (strict) |
| `npx eslint .` | Lint (includes React Compiler rules) |
| `npm run db:up` / `npm run test:cloud` | Optional cloud module: start Postgres in Docker and run its tests |
| `npx expo export --platform android` | Bundle check |

## Project layout

```
src/
  app/            Screens (Expo Router): tabs, event create/edit/detail, voice, integrations, settings
  domain/         Pure logic: time zones, conflicts, recurrence, statuses, insights, voice parser
  data/           SQLite schema + repositories (the trusted persistence layer)
  sync/           Google Sheets client + durable outbox worker
  services/       Sign-in (Google, on the phone), Google Sheets access, notifications, speech, device calendars, export
  state/          App store and actions
  ui/, features/  Design system and screen building blocks
app-intents/      Siri & Shortcuts intents (Swift, iOS)
plugins/          Expo config plugins (Android app shortcuts)
server/cloud-sync Optional future multi-device backend (Postgres, RLS, outbox) — not used by v1
tests/            unit/, local-db/, ui/
docs/             Architecture, API, setup, deployment, security & privacy, status
```

## Documentation

- [Architecture](docs/ARCHITECTURE.md): how conflict prevention, recurrence, completion and sync work, with [diagrams](docs/architecture.drawio) (draw.io, also as PNG)
- [API & contracts](docs/API.md): repository operations, error codes, spreadsheet format
- [Setup](docs/SETUP.md): environment, Google Cloud, development builds
- [Mac guide](docs/MACOS_APP.md): build on a Mac and ship the same app to iPhone and Apple silicon Macs
- [iOS development guide](docs/IOS_DEVELOPMENT.md): for the Mac developer building and shipping the iPhone app
- [Deployment](docs/DEPLOYMENT.md): EAS builds, Google Play release checklist, Data safety answers
- [Google Play listing and Console answers](docs/PLAY_STORE.md)
- [Security & privacy](docs/SECURITY_PRIVACY.md), plus the public [privacy policy and account deletion pages](site/)
- [Status](docs/STATUS.md): what is done, what is tested, known limitations, and what needs credentials
