# Deployment & Google Play release

## Build

```bash
npx eas-cli@latest login
npx eas-cli@latest init                      # sets EAS_PROJECT_ID
npx eas-cli@latest build -p android --profile production   # .aab (app bundle)
npx eas-cli@latest submit -p android --profile production  # uploads to the Internal testing track (draft)
```

`eas.json` profiles:

| Profile | Output |
| --- | --- |
| `development` | Dev client |
| `preview` | Installable APK for testers |
| `production` | AAB with an auto-incremented `versionCode` |

The first Play upload must be done manually in Play Console. After that, `eas submit` works with a service-account key, which you keep outside the repo.

## Play Console checklist

- [ ] **Application ID:** set `APP_BUNDLE_ID` before the first upload. It can never change afterwards.
- [ ] **App signing:** let Play manage the key, then add the Play signing SHA-1 to the Android OAuth client (see SETUP §4).
- [ ] **Privacy policy and deletion page:** fill in the placeholders in [site/](../site/) and host it (see [site/README.md](../site/README.md)). Put the privacy URL in the listing and in `EXPO_PUBLIC_PRIVACY_POLICY_URL`.
- [ ] **Account deletion:** in-app at Settings → Delete account. Play also requires a **web link**: the hosted `site/delete-account.html`.
- [ ] **App access:** all functionality is available without special access: reviewers can tap **Continue without an account** (or use their own Google account).
- [ ] **Content rating** questionnaire: productivity app, no user-generated public content.
- [ ] **Target audience:** 13+ (not designed for children).
- [ ] **Permissions declared:**
  - `RECORD_AUDIO`: voice commands, only while the user taps the mic.
  - `READ_CALENDAR`: optional clash checking.
  - `POST_NOTIFICATIONS`: reminders.
  - `USE_BIOMETRIC`: optional app lock.
  - No exact-alarm permission; reminders are best-effort.
- [ ] **Store listing and App content forms:** texts and answers in [PLAY_STORE.md](PLAY_STORE.md).
- [ ] **Release:** Internal testing, then Closed testing. New personal developer accounts must run a closed test with at least 12 testers for 14 days before production. Then Production.

## Data safety form

See [PLAY_STORE.md §3](PLAY_STORE.md#3-data-safety). Re-check it whenever you add an SDK.

## Server

None. Sign-in is Google on the phone, Sheets talks to Google directly from the phone, and crash reports go to Sentry. There is nothing to host, back up or scale per user.

## iOS (optional)

`npx eas-cli build -p ios --profile production`, then App Store Connect. The App Store needs the same privacy answers (App Privacy: Contact Info → Email, linked to the user, used for App Functionality) and in-app account deletion, which is already implemented.

## Maintenance

- Upgrade the Expo SDK with `npx expo install expo@latest --fix`, then run `npx expo-doctor`, `npm test` and a device smoke test.
- Schema changes: append a new entry to `MIGRATIONS` in `src/data/sql.ts`. Never edit a shipped migration; existing installs migrate on next launch.
- CI (`.github/workflows/ci.yml`) runs lint, typecheck, all test suites and an Android bundle check on every push.
