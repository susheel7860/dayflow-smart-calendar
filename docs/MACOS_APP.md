# DayFlow on Mac: build, test and release guide

For whoever builds DayFlow on a Mac: the iPhone app, and the same app running on Macs. Follow it top to bottom. Each part ends with a check, so you know it worked before moving on.

## 0. How DayFlow runs on a Mac (read first)

DayFlow is built with Expo SDK 58. **SDK 58 cannot build a native macOS app**: Expo dropped macOS support in SDK 58 until `react-native-macos` catches up with React Native 0.88 ([SDK 58 changelog](https://expo.dev/changelog/sdk-58)).

So the Mac version is **the iPhone app itself**. Apple lets iPhone and iPad apps run unchanged on **Macs with Apple silicon** (M1 or newer) and sell them on the Mac App Store. That means:

| | |
| --- | --- |
| **Same version** | One build, one version number (`1.0.0`), one bundle ID (`dev.susheel.dayflow`) for iPhone and Mac. |
| **Same code** | No Mac-specific code. Fixes ship to both at once. |
| **Works on** | Apple silicon Macs only. **Intel Macs cannot run it.** |
| **Window** | The app is iPhone-only (`supportsTablet: false`), so on a Mac it opens in a phone-sized window. See §7 for a bigger window later. |
| **Cost** | Apple Developer Program, $99/year (also needed for the iPhone app). |

A fully native Mac app (its own menus, resizable desktop layout) becomes possible when Expo restores macOS support. See §11.

## 1. What you need

| Item | How |
| --- | --- |
| A **Mac with Apple silicon** (M1 or newer) | Apple menu → About This Mac → "Chip" must say Apple M… |
| **macOS**, up to date | System Settings → General → Software Update. Xcode 27 needs a recent macOS. |
| **Xcode 27** or later | App Store → Xcode. Open it once and accept the licence. Then Xcode → Settings → Components: install the **iOS 27 Simulator**. |
| **Command Line Tools** | Xcode → Settings → Locations → Command Line Tools: choose Xcode 27. |
| **Homebrew** | <https://brew.sh> (one command in Terminal) |
| **Node.js 22** | `brew install nvm`, follow the printed instructions, then `nvm install 22` |
| **CocoaPods** | `brew install cocoapods` |
| **Apple ID in Xcode** | Xcode → Settings → Accounts → **+** → Apple ID. Your team then appears. |
| **Apple Developer Program** | <https://developer.apple.com/programs/> ($99/year). Needed for TestFlight and the App Store; a free Apple ID is enough for steps 2–5. |

**Check:** `xcodebuild -version` prints Xcode 27, `node -v` prints v22, `pod --version` prints a version.

## 2. Get the code ready

```bash
cd dayflow-smart-calendar        # the folder you cloned
git pull                         # make sure you have the latest main
nvm use                          # switches to Node 22 (.nvmrc)
npm install
npm test                         # all tests must pass before you change anything
npx tsc --noEmit && npx eslint . --max-warnings 0
```

**Check:** `npm test` ends with `Tests: … passed`, with no failures.

## 3. Settings (`.env`)

```bash
cp .env.example .env
open -e .env                      # opens it in TextEdit
```

Fill in:

| Key | Value |
| --- | --- |
| `APP_BUNDLE_ID` | `dev.susheel.dayflow` (keep it; Android uses the same ID) |
| `APPLE_TEAM_ID` | Your 10-character Team ID: developer.apple.com → Account → Membership details, or Xcode → Settings → Accounts → your team |
| `EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID` | The Web client ID from Google Cloud (the owner has it) |
| `EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID` | An **iOS** OAuth client: Google Cloud → Clients → Create client → **iOS**, bundle ID `dev.susheel.dayflow`. Copy its client ID. |
| `EXPO_PUBLIC_GOOGLE_IOS_URL_SCHEME` | The same client's **iOS URL scheme** (looks like `com.googleusercontent.apps.123…`) |
| `EXPO_PUBLIC_PRIVACY_POLICY_URL` | The hosted privacy page (the owner has it) |
| `EXPO_PUBLIC_SENTRY_DSN` | Optional, for crash reports |

The Google values are needed only for "Continue with Google" and Sheets. Without them the app still works with "Continue without an account".

**Never commit `.env`.** It is already in `.gitignore`.

## 4. Run on the iPhone Simulator (first build)

```bash
npx expo run:ios
```

This creates the `ios/` folder, installs pods, builds, opens the Simulator and starts the JavaScript server. The first run takes 5–15 minutes.

**Check:** DayFlow opens in the Simulator and shows the sign-in screen. Tap **Continue without an account**, go through setup, and reach Today.

If it fails, see [IOS_DEVELOPMENT.md §5](IOS_DEVELOPMENT.md#5-if-the-first-build-fails). The most likely problem is the Siri module (`expo-app-intents`, alpha); that section shows how to switch it off temporarily.

## 5. Run on your Mac

1. Open the project in Xcode:
   ```bash
   xed ios                      # opens ios/DayFlow.xcworkspace
   ```
2. In Xcode, click the **DayFlow** target → **Signing & Capabilities**: tick *Automatically manage signing* and pick your **Team**. Xcode registers your Mac as a test device by itself.
3. At the top of the window, click the device menu and choose **My Mac (Designed for iPhone)**.
4. Keep the JavaScript server running in Terminal: `npx expo start --dev-client`. If it stopped, run that in the project folder.
5. Press **▶ Run** (⌘R).

**Check:** DayFlow opens in a window on your Mac and works like on the phone.

To try a **release build** without the JavaScript server: Product → Scheme → Edit Scheme → Run → Build Configuration **Release**, then ⌘R.

> Native settings live in `app.config.ts`, `plugins/` and `app-intents/`. **Never edit files in `ios/`**: they are regenerated by `npx expo prebuild -p ios --clean`, and your changes would be lost. Signing chosen in Xcode is fine to change, since `APPLE_TEAM_ID` sets it again on the next prebuild.

## 6. Permissions on the Mac

The app asks for the same permissions on a Mac, using the same texts (set in `app.config.ts`, which Apple reviews):

| Permission | When it is asked | Text the user sees |
| --- | --- | --- |
| **Microphone** | First tap on the mic | "DayFlow uses the microphone only while you hold a voice command, to create or update events." |
| **Speech recognition** | First tap on the mic | "DayFlow converts your voice command to text to schedule events. Audio is not saved." |
| **Calendars** | Settings → Check phone calendars for clashes | "DayFlow reads busy times from your calendars to avoid double-booking. Nothing is uploaded." On a Mac this reads the **Calendar app's** calendars. |
| **Notifications** | During setup | System prompt (no custom text) |
| **Touch ID** (app lock) | Settings → App lock | "DayFlow uses Face ID or Touch ID to unlock your calendar when App lock is on." Macs use **Touch ID**, or the Mac password if there is no Touch ID. |

To test the prompts again, reset them in Terminal:

```bash
tccutil reset Microphone dev.susheel.dayflow
tccutil reset SpeechRecognition dev.susheel.dayflow
tccutil reset Calendar dev.susheel.dayflow
```

Notifications: System Settings → Notifications → DayFlow. All permissions: System Settings → Privacy & Security.

## 7. Window size: iPhone-only or iPad too

| | iPhone-only (now) | Add iPad (`supportsTablet: true`) |
| --- | --- | --- |
| Mac window | Phone-sized | Larger, iPad-sized |
| Extra work | None | Test every screen on iPad; add iPad screenshots to App Store Connect |
| Can change later | Yes, iPad can be **added** in a later update | Apple does **not** allow removing iPad support once released |

**Recommendation:** ship v1 iPhone-only, and add iPad in a later version once the layouts are checked on an iPad.

## 8. Test checklist on the Mac

Run everything in the [iPhone checklist (IOS_DEVELOPMENT.md §6)](IOS_DEVELOPMENT.md#6-test-checklist-please-report-results-for-each) on an iPhone, then these on the Mac:

- [ ] App opens; sign-in → setup → Today
- [ ] Continue with Google works (needs §3 Google values), and Settings → Google Sheets connects and adds a row when you complete an event
- [ ] Create, move, complete, cancel and delete events; overlapping event is blocked with free-slot suggestions
- [ ] Voice: mic and speech prompts appear with our texts; "Schedule a project review tomorrow from 3 to 4 PM" fills the form
- [ ] Reminder notification appears on the Mac and opens the event when clicked
- [ ] Calendar clash check reads events from the Mac Calendar app
- [ ] App lock: turns on with Touch ID (or Mac password); after the window is hidden or minimised for 30+ s, DayFlow is locked again
- [ ] Keyboard: typing in fields, Return submits, ⌘V paste works
- [ ] Dark mode (System Settings → Appearance) and larger text stay readable
- [ ] In Safari, `dayflow://voice?text=Lunch%20tomorrow%20at%201%20PM` opens DayFlow's review screen; nothing is saved until Confirm
- [ ] Shortcuts app on the Mac: see whether DayFlow's "Add Event" and "Show Today" actions appear (Siri support for iPhone apps on Mac is limited, so record what happens)
- [ ] Quit (⌘Q) and reopen: events are still there

Note the macOS version, Mac model, steps and a screenshot for every failure.

## 9. Release: TestFlight, then App Store (iPhone and Mac together)

### 9.1 Once only
1. **App Store Connect** (<https://appstoreconnect.apple.com>) → Apps → **+** → New App: platform iOS, name **DayFlow**, bundle ID `dev.susheel.dayflow`, SKU `dayflow`.
2. **Expo account** (free): <https://expo.dev/signup>. Then in the project folder:
   ```bash
   npx eas-cli@latest login
   npx eas-cli@latest init          # links the project; put the printed ID in .env as EAS_PROJECT_ID
   ```
3. Copy the `.env` values (except `APPLE_TEAM_ID`) into **EAS environment variables** for the `production` environment: expo.dev → your project → Environment variables. A secret like `SENTRY_AUTH_TOKEN` must use *Secret* visibility.

### 9.2 Every release
```bash
npx eas-cli@latest build --platform ios --profile production   # builds and signs in the cloud
npx eas-cli@latest submit --platform ios --latest              # uploads to App Store Connect
```
EAS asks for your Apple ID the first time and creates the certificates itself. The build number goes up automatically.

### 9.3 Make it available on Mac
App Store Connect → your app → **Pricing and Availability** → **iPhone and iPad Apps on Apple Silicon Macs** → choose **Make this app available**. That is the only extra step: the same build goes to the Mac App Store.

### 9.4 TestFlight
App Store Connect → TestFlight → add testers. Testers install the **TestFlight** app on their iPhone **and** their Mac, and can test both from the same build.

### 9.5 App Store review
- Fill in **App Privacy** and **review notes** as in [IOS_DEVELOPMENT.md §7](IOS_DEVELOPMENT.md#7-shipping-to-testflight-and-the-app-store).
- Screenshots: iPhone 6.9" required. Mac uses the iPhone screenshots.
- **Required before submitting:** add **Sign in with Apple** (Apple guideline 4.8, because the app offers Google sign-in). See the note in IOS_DEVELOPMENT.md §7. The owner must agree on this change first.
- Submit for review. Review usually takes 1–3 days.

## 10. Keeping iPhone, Mac and Android the same version

- `version` in `app.config.ts` (now `1.0.0`) is the version users see on all platforms. Change it once for each release.
- Build numbers are managed by EAS (`autoIncrement` in `eas.json`), separately for Android and iOS.
- Shared code lives in `src/`. A change there affects Android too, so run `npm test` and tell the owner.
- Work on a branch, open a pull request, and list what you tested on which device.

## 11. A native Mac app later

When Expo releases macOS support again (watch the Expo changelog for "macOS" and `react-native-macos` reaching React Native 0.88), check each native module DayFlow uses: SQLite, speech recognition, notifications, calendar, secure store, local authentication and Google Sign-In. Each needs macOS support before a native build is possible. Until then, the iPhone app on Apple silicon Macs is the supported way.

## Quick reference

| Task | Command |
| --- | --- |
| Install | `nvm use && npm install` |
| Tests | `npm test && npx tsc --noEmit && npx eslint . --max-warnings 0` |
| Simulator | `npx expo run:ios` |
| Open in Xcode (to run on Mac) | `xed ios` → destination **My Mac (Designed for iPhone)** → ⌘R |
| JavaScript server | `npx expo start --dev-client` |
| Clean rebuild | `npx expo prebuild -p ios --clean` |
| Store build | `npx eas-cli@latest build -p ios --profile production` |
| Upload | `npx eas-cli@latest submit -p ios --latest` |
