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
- [ ] **Privacy policy:** host `docs/PRIVACY_POLICY_TEMPLATE.md` (edited) at a public URL; set it in the listing and in `EXPO_PUBLIC_PRIVACY_POLICY_URL`.
- [ ] **Account deletion:** in-app at Settings → Delete account. Play also requires a **web link** where users can request deletion; a simple page or form that triggers `delete-account` for the user is enough.
- [ ] **App access:** give reviewers a test account (email/password) with a confirmed email.
- [ ] **Content rating** questionnaire: productivity app, no user-generated public content.
- [ ] **Target audience:** 13+ (not designed for children).
- [ ] **Permissions declared:**
  - `RECORD_AUDIO`: voice commands, only while the user taps the mic.
  - `READ_CALENDAR`: optional clash checking.
  - `POST_NOTIFICATIONS`: reminders.
  - No exact-alarm permission; reminders are best-effort.
- [ ] **Store listing:** screenshots (phone), 512×512 icon (`assets/images/icon.png` scaled), feature graphic 1024×500.
- [ ] **Release:** Internal testing, then Closed testing. New personal developer accounts must run a closed test with at least 12 testers for 14 days before production. Then Production.

## Data safety form (suggested answers for this architecture)

Verify these against your final build and any SDKs you add.

| Question | Answer |
| --- | --- |
| Does your app collect or share user data? | **Yes** (email for account) |
| Personal info → Email address | Collected; **not shared**; required; purpose: Account management |
| Calendar events | **Not collected.** Stored only on the device, never sent to the developer |
| Audio (voice) | **Not collected by the developer.** Processed by the OS speech service (on-device when supported) and not stored by DayFlow |
| App activity / analytics | Not collected (no analytics SDK) |
| Data encrypted in transit | Yes (HTTPS to Supabase and Google) |
| Users can request data deletion | Yes (in-app and web link) |

Data sent to Google Sheets goes from the user's device to **the user's own Google account**, at the user's request. It is not collected by the developer.

## Server

Only Supabase Auth and the `delete-account` Edge Function. There is no database to migrate or back up, and nothing to scale per user.

## iOS (optional)

`npx eas-cli build -p ios --profile production`, then App Store Connect. The App Store needs the same privacy answers (App Privacy: Contact Info → Email, linked to the user, used for App Functionality) and in-app account deletion, which is already implemented.

## Maintenance

- Upgrade the Expo SDK with `npx expo install expo@latest --fix`, then run `npx expo-doctor`, `npm test` and a device smoke test.
- Schema changes: append a new entry to `MIGRATIONS` in `src/data/sql.ts`. Never edit a shipped migration; existing installs migrate on next launch.
- CI (`.github/workflows/ci.yml`) runs lint, typecheck, all test suites and an Android bundle check on every push.
