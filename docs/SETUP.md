# Setup

## 1. Tooling

- **Node 22.13+** (`nvm use`; `.nvmrc` pins 22). Expo SDK 58 / React Native 0.88 do not support Node 20.
- Android: the Android SDK (Android Studio or just the command-line tools, see below) with an emulator or a device. Or build in the cloud with EAS.
- iOS: a Mac with Xcode for local builds, or EAS Build.
- Docker: only for the optional `server/cloud-sync` tests.

```bash
npm install
npm test
```

## 2. Run the app (development build)

The app uses native modules (speech recognition, Google Sign-In, device calendars), so **Expo Go cannot run it**.

```bash
npx expo run:android          # builds and installs a dev client locally
# or
npx eas-cli@latest build --profile development --platform android
npx expo start --dev-client
```

With no `.env` the app starts in **development mode**: no sign-in, one local profile, and a banner says so.

### Building locally on Linux (no Android Studio needed)

`./run-ui.sh apk` builds a standalone release APK (`./DayFlow.apk`, signed with the debug key, for testing only). It needs:

- **Android SDK** at `~/Android/Sdk` (or `ANDROID_HOME`), with the command-line tools and:
  ```bash
  sdkmanager "platform-tools" "platforms;android-37.0" "build-tools;37.0.0" "ndk;27.1.12297006" "cmake;3.22.1"
  ```
- **A full JDK 17** (with `javac`; a JRE is not enough). `run-ui.sh` picks up `~/.jdks/jdk-17*` or `/usr/lib/jvm/java-17-openjdk-*`.
- For `./run-ui.sh android` (dev server): a higher file-watcher limit, once:
  ```bash
  echo fs.inotify.max_user_watches=524288 | sudo tee /etc/sysctl.d/60-inotify.conf && sudo sysctl --system
  ```

Install on an emulator or a USB-connected phone with `adb install -r DayFlow.apk`. iOS builds need macOS with Xcode, or `eas build --platform ios`.

### Trying the assistant entry points

```bash
adb shell am start -a android.intent.action.VIEW -d "'dayflow://voice?text=Schedule%20gym%20tomorrow%20at%207%20AM'"
```

Long-press the app icon for the Add event / Voice / Today shortcuts. Siri phrases ("Add an event in DayFlow") work on an iOS build; see Settings → Assistants & shortcuts in the app.

## 3. Sign-in (Supabase Auth only)

1. Create a project at supabase.com (free tier is fine).
2. Go to **Authentication → Providers → Email**: enable it, keep "Confirm email" on, and set the minimum password length to 8.
3. Go to **Authentication → URL configuration**: add `dayflow://**` as a redirect URL.
4. Copy the Project URL and the **anon public** key into `.env`:
   ```
   EXPO_PUBLIC_SUPABASE_URL=https://<ref>.supabase.co
   EXPO_PUBLIC_SUPABASE_ANON_KEY=<anon key>
   ```
5. Deploy the account-deletion function (Play requires in-app account deletion):
   ```bash
   npx supabase login
   npx supabase link --project-ref <ref>
   npx supabase functions deploy delete-account
   ```
   `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` are injected into Edge Functions by Supabase automatically. **Never** put the service-role key in the app or in `.env`.

No database tables or migrations are needed. DayFlow stores nothing else on the server.

## 4. Google Sheets (on-device Google Sign-In)

In [Google Cloud Console](https://console.cloud.google.com/):

1. Create a project and enable the **Google Sheets API**. The **Google Drive API** is not required.
2. **OAuth consent screen:** External, app name "DayFlow", support email, privacy policy URL. Add the scope `.../auth/drive.file`, which is a non-sensitive scope with no security assessment.
3. **Credentials → Create OAuth client ID:**
   - **Web application.** Copy its client ID into `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID`. The native SDK uses it on both platforms.
   - **Android:** package = `APP_BUNDLE_ID`, plus the SHA-1 of every signing key: the debug keystore (`cd android && ./gradlew signingReport` after prebuild), the EAS upload key (`eas credentials`), **and the Google Play App Signing key** (Play Console → Test and release → App integrity). Missing the Play key SHA-1 is the most common cause of `DEVELOPER_ERROR` in production.
   - **iOS** (if shipping iOS): bundle ID = `APP_BUNDLE_ID`. Put its client ID in `EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID` and the reversed client ID (`com.googleusercontent.apps.…`) in `EXPO_PUBLIC_GOOGLE_IOS_URL_SCHEME`.
4. While the consent screen is in "Testing", add tester accounts. Publish it before public release.
5. Put the client ID in `.env`, then **rebuild** the app (`./run-ui.sh apk`). `EXPO_PUBLIC_*` values are built into the app, so an APK built without them shows "Not available in this build" on the Google Sheets screen.

APKs built on this machine with `./run-ui.sh apk` are signed with the shared React Native debug key. Its SHA-1 is `5E:8F:16:06:2E:A3:CD:2C:4A:0D:54:78:76:BA:A6:F3:8C:AB:F6:25`. Add it to an Android OAuth client to test Sheets with such an APK. Never use that key for a Play Store build.

Then, in the app: **Settings → Google Sheets → Connect Google**. DayFlow creates a "DayFlow – Completed activities" spreadsheet in the user's Drive.

### Crash reports (Sentry, optional)

1. Create a free account at sentry.io, then a **React Native** project.
2. Project settings → **Security & Privacy**: turn on *Prevent storing of IP addresses* and *Data scrubber*. Set data retention to 90 days or less.
3. Project settings → Client keys: copy the **DSN** into `EXPO_PUBLIC_SENTRY_DSN`. It is a public ingest address, not a secret.
4. For readable stack traces in EAS builds, set `SENTRY_ORG`, `SENTRY_PROJECT` and `SENTRY_AUTH_TOKEN` as EAS environment variables. `SENTRY_AUTH_TOKEN` **is a secret**: use *secret* visibility and never put it in `.env` or commit it. Without the token, builds still work; stack traces just show minified code.
5. Check it once: install a preview build, make it crash (a temporary button that throws), and look at the report in Sentry. Confirm it has no event titles, voice text or email.

Without a DSN, crash reporting is completely off and the Settings switch is hidden.

## 5. EAS environment variables

For cloud builds, store the same values as EAS environment variables (`eas env:create`) for `development`, `preview` and `production`, plus `APP_BUNDLE_ID` and `EAS_PROJECT_ID`.

## 6. Tests

| Command | Scope |
| --- | --- |
| `npm test` | 42 unit, 21 local-database (real SQLite schema via better-sqlite3), 10 UI flow tests |
| `npm run db:up && npm run test:cloud` | 30 Postgres integration tests for the optional cloud module (Docker) |
