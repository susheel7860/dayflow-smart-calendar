# Setup

## 1. Tooling

- **Node 22.13+** (`nvm use`; `.nvmrc` pins 22). Expo SDK 58 / React Native 0.88 do not support Node 20.
- Android: Android Studio with an emulator or a device, for `npx expo run:android`. Or build in the cloud with EAS.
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

Then, in the app: **Settings → Google Sheets → Connect Google**. DayFlow creates a "DayFlow – Completed activities" spreadsheet in the user's Drive.

## 5. EAS environment variables

For cloud builds, store the same values as EAS environment variables (`eas env:create`) for `development`, `preview` and `production`, plus `APP_BUNDLE_ID` and `EAS_PROJECT_ID`.

## 6. Tests

| Command | Scope |
| --- | --- |
| `npm test` | 42 unit, 21 local-database (real SQLite schema via better-sqlite3), 10 UI flow tests |
| `npm run db:up && npm run test:cloud` | 30 Postgres integration tests for the optional cloud module (Docker) |
