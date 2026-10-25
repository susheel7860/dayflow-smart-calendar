# iOS development guide

For a developer on a Mac who will build, test and ship the iPhone version of DayFlow.

DayFlow is one codebase for Android and iOS (Expo SDK 58, React Native 0.88, TypeScript). Android has been built and tested on an emulator. **iOS has not been built yet.** Your first job is to build it, run the checklist in §6, and fix or report what fails.

Read first: [ARCHITECTURE.md](ARCHITECTURE.md) (with diagrams) and [SECURITY_PRIVACY.md](SECURITY_PRIVACY.md). Do not change the overlap rule, the outbox, or the "outside requests need confirmation" rule without discussing it.

## 1. What you need

| Item | Notes |
| --- | --- |
| Mac with the current **Xcode** (27 or later) | SDK 58 is built for the iOS 27 SDK. Some Siri features need Xcode 27. Install from the App Store, then Xcode → Settings → Locations → pick the Command Line Tools. Xcode → Settings → Components → install an iOS Simulator. |
| **Node.js 22.13+** | `brew install nvm`, then `nvm install 22` (the repo's `.nvmrc` pins 22). Node 23 and 25 are not supported. |
| **CocoaPods** | Still the default for Expo SDK 58: `brew install cocoapods` |
| **Git** + access to the repo | The repo is private: <https://github.com/susheel7860/dayflow-smart-calendar>. Ask the owner to add you as a collaborator. |
| **Apple ID** | Enough for the simulator and your own iPhone (free signing expires after 7 days). |
| **Apple Developer Program** ($99/year) | Needed for TestFlight and the App Store. Ask the owner which team to use. |

Watchman is not needed for SDK 58.

## 2. Get the code running

```bash
git clone https://github.com/susheel7860/dayflow-smart-calendar.git
cd dayflow-smart-calendar
nvm use                 # Node 22
npm install
npm test                # 115 tests should pass before you change anything
npx tsc --noEmit && npx eslint .
```

Optional: `cp .env.example .env`. With no `.env`, the app runs in **development mode**: no sign-in, one local profile, and a yellow banner. That is fine for most testing.

### Simulator

```bash
npx expo run:ios        # or: ./run-ui.sh ios
```

The first build takes several minutes. It generates the `ios/` folder, installs pods, builds, opens the Simulator and starts the JavaScript dev server. After that, JavaScript changes reload instantly. Native or config changes need `npx expo run:ios` again.

### Your iPhone

1. On the phone: Settings → Privacy & Security → **Developer Mode** → on, then restart.
2. Find your Team ID: Xcode → Settings → Accounts → your team, or developer.apple.com → Membership.
3. In `.env`, set your team, and a bundle ID you can sign if `dev.susheel.dayflow` isn't registered to your team:
   ```bash
   APPLE_TEAM_ID=ABCDE12345
   APP_BUNDLE_ID=com.yourname.dayflow.dev
   ```
4. Connect the phone by USB and run:
   ```bash
   npx expo run:ios --device
   ```

## 3. Rules for this project

- **Never edit `ios/` (or `android/`) by hand.** They are generated (Continuous Native Generation) and git-ignored. Native settings live in `app.config.ts`, config plugins in `plugins/`, and Swift for Siri in `app-intents/`. Regenerate with `npx expo prebuild -p ios --clean`.
- **Install packages with `npx expo install <pkg>`**, not plain `npm install <pkg>`, so versions match SDK 58. Run `npx expo-doctor` afterwards; it should report 20/20.
- **Expo changes every SDK.** Check the SDK 58 docs (<https://docs.expo.dev/versions/v58.0.0/>) rather than memory or old blog posts.
- **Before every commit:** `npm test`, `npx tsc --noEmit` and `npx eslint . --max-warnings 0` must pass. CI runs the same checks.
- **Never commit secrets** (`.env`, certificates, provisioning profiles, `.p8` keys). `.gitignore` already covers them.

## 4. iOS-specific parts of the code

| What | Where | Notes |
| --- | --- | --- |
| Siri & Shortcuts | `app-intents/AddEventIntent.swift`, `AppShortcuts.swift`, `AppIntentsSetup.swift` | Uses `expo-app-intents` (**alpha**). Phrases: "Add an event in DayFlow", "Show my day in DayFlow". Swift dispatches to JS (`src/services/assistant-intents.ts`), which opens the voice review screen. |
| Link handling | `src/app/+native-intent.tsx`, `src/domain/assistant.ts` | `dayflow://` links can open only four screens; text is cleaned. Shared with Android. |
| Permission for assistants | `assistantAccess` pref; prompt in `src/app/voice.tsx` | The first Siri or other-app request shows Allow / Only this time / Don't allow. |
| Face ID app lock | `src/services/app-lock.ts`, `src/features/app-lock-gate.tsx` | Usage string set in `app.config.ts` (`expo-local-authentication` plugin). |
| Permission texts | `app.config.ts` plugins | Microphone, speech recognition, calendars, Face ID. Apple reviews these strings. |
| Google Sign-In (Sheets) | `EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID`, `EXPO_PUBLIC_GOOGLE_IOS_URL_SCHEME` | Needs an **iOS OAuth client** in Google Cloud for your bundle ID (SETUP.md §4). |
| Tabs | `src/app/(tabs)/_layout.tsx` | Native tabs (iOS tab bar). |
| iPad | `supportsTablet: false` | iPhone only for v1. |

## 5. If the first build fails

| Symptom | Try |
| --- | --- |
| Swift errors in `app-intents/` | `expo-app-intents` is alpha and its API may have moved. Compare with its current docs (<https://docs.expo.dev/versions/v58.0.0/sdk/app-intents/>) and with the examples in `node_modules/expo-app-intents/templates/examples/`. Fix in `app-intents/`, never in `ios/`. **To unblock everything else**, temporarily remove `'expo-app-intents'` and `inlineModules` from `app.config.ts`, then run `npx expo prebuild -p ios --clean`. The JS side already handles Siri being absent. Tell the owner if you do this. |
| Pod install errors | `npx expo prebuild -p ios --clean`, or `cd ios && pod install --repo-update` |
| Signing errors | Check `APPLE_TEAM_ID` and that the bundle ID is unique to your team. Or open `ios/DayFlow.xcworkspace` → Signing & Capabilities to see the exact problem (but put the fix in `.env` / `app.config.ts`). |
| "No bundle URL present" | The dev server isn't running: `npx expo start --dev-client`, then reopen the app. |
| Errors after switching branches | `rm -rf ios node_modules && npm install && npx expo run:ios` |

## 6. Test checklist (please report results for each)

Use a **real iPhone** for items marked 📱; the Simulator is fine for the rest.

**Basics**
- [ ] App builds and launches; onboarding → Today screen
- [ ] Today: week strip, "Next up" countdown, one-tap complete (with haptic 📱)
- [ ] Calendar: day / 3-day / week / month / agenda, swipe, search, category filter
- [ ] Create an event; then try an overlapping one → red panel with free slots; pick one → saved
- [ ] An event in the past shows the "already passed" warning and asks before saving
- [ ] Repeating event ("gym every Monday at 7 AM"); edit one occurrence vs the whole series
- [ ] Complete, undo, cancel, restore, delete; History and Insights update
- [ ] Dark mode, and very large text (Settings → Accessibility → Larger Text) stay readable

**Native features**
- [ ] 📱 Voice: microphone and speech permission prompts appear with our texts; "Schedule a project review tomorrow from 3 to 4 PM" fills the form correctly
- [ ] 📱 Reminders: permission prompt; a reminder 5 min ahead actually arrives; tapping it opens the event
- [ ] 📱 Phone calendars: turn on in Settings; busy times from the iOS Calendar block clashes
- [ ] 📱 Face ID: Settings → App lock on (asks Face ID) → leave the app 30+ s → reopen: locked, Face ID prompt; **cancel → no repeated prompts**; Unlock works; the app switcher shows the lock screen, not the calendar

**Siri & links**
- [ ] 📱 "Hey Siri, add an event in DayFlow" → Siri asks "What should I add?" → say "Lunch tomorrow at 1 PM" → DayFlow opens → **permission prompt** (first time) → Allow → review screen filled in → nothing is saved until Confirm
- [ ] 📱 "Hey Siri, show my day in DayFlow" → Today screen
- [ ] Shortcuts app lists DayFlow's "Add Event" and "Show Today" actions
- [ ] In Safari, open `dayflow://voice?text=Schedule%20gym%20tomorrow%20at%207%20AM` → review screen; `dayflow://settings` → Today (blocked on purpose)
- [ ] Back from a screen opened by a link goes to Today, not out of the app
- [ ] Settings → Assistants & shortcuts shows the Siri section, and the "Allow assistants" switch works

**Accounts** (only if the Google iOS client ID is set in `.env`)
- [ ] Continue with Google, sign out (keep / remove data), delete account; Continue without an account
- [ ] Connect Google → a sheet is created → completing an event adds a row; turn on airplane mode, complete, turn it off → row appears

For each failure, note the iOS version, device, steps and a screenshot. Open a GitHub issue or include it in your pull request.

## 7. Shipping to TestFlight and the App Store

EAS builds and signs in the cloud, and manages certificates and provisioning for you.

```bash
npx eas-cli@latest login
npx eas-cli@latest init                                  # once; puts EAS_PROJECT_ID in the config
npx eas-cli@latest build --platform ios --profile production
npx eas-cli@latest submit --platform ios --latest        # uploads to App Store Connect → TestFlight
```

- Set the `.env` values (Google iOS client, privacy policy URL, Sentry DSN) as **EAS environment variables** for the `production` environment, not only in your local `.env` (SETUP.md §5).
- Create the app in App Store Connect with the final bundle ID before the first submit. The bundle ID cannot change later.
- **App Privacy labels:**
  - Collected: email address, used for the account only, linked to the user, not for tracking.
  - Not collected: calendar contents and voice (they stay on the device; speech uses Apple's recognizer, and audio is not stored by DayFlow).
  - Diagnostics → Crash data and Performance data: collected only if `EXPO_PUBLIC_SENTRY_DSN` is set, **not linked** to the user, not used for tracking, purpose App Functionality.
  - No tracking, no analytics.
- **Sign in with Apple is required before App Store submission.** Apple's guideline 4.8 says an app that offers Google sign-in must also offer an equivalent privacy-focused login. Add it with `expo-apple-authentication` (iOS only), storing the Apple user ID as the account, the same way `src/services/auth.ts` stores the Google one. Android is not affected.
- **Review notes:**
  - Account deletion is in the app (Settings → Delete account), as Apple requires.
  - Google Sign-In is used only to connect the user's own Google Sheet, not to log in, so "Sign in with Apple" is not required for it.
  - Export compliance: `ITSAppUsesNonExemptEncryption` is already `false`.
- Give reviewers a test account, or explain the development-mode banner if you submit without sign-in.

## 8. Working together

- Branch from `main`, open a pull request, keep commits small, and describe what you tested on which device.
- Shared code (everything in `src/`) affects Android too. Run the tests, and mention any change outside iOS-only files.
- Put iOS-specific fixes in `app.config.ts`, `plugins/` or `app-intents/`, never in `ios/`.
- When something is verified on a real iPhone, update the "Verified" table in [STATUS.md](STATUS.md).
