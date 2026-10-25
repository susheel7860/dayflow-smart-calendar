# Google Play: listing text and Console answers

Copy these into Play Console. They match the current build: package `dev.susheel.dayflow`, Google sign-in on the phone (no DayFlow server), optional Google Sheets, and optional Sentry crash reports. If you add an SDK or a feature that sends data, update the Data safety answers and [site/privacy.html](../site/privacy.html) together.

Build and upload steps are in [DEPLOYMENT.md](DEPLOYMENT.md).

## 1. Store listing (Grow users → Store presence → Main store listing)

**App name** (max 30): `DayFlow: Smart Calendar`

**Short description** (max 80):
```
A calendar that never double-books you. Plan by voice, stay on time.
```

**Full description** (max 4000):
```
DayFlow is a calendar that keeps your day realistic. It never lets two events overlap, it suggests free times when a slot is taken, and it understands what you say.

NEVER DOUBLE-BOOKED
• DayFlow checks every new or moved event against your schedule, including busy times from your phone's other calendars if you allow it.
• When a time is taken, it shows the clash and offers the nearest free slots. One tap picks one.
• Optional buffer time between events.

PLAN BY VOICE
• "Schedule a project review tomorrow from 3 to 4 PM"
• "Move my dentist appointment to Friday at 10"
• "Gym every Monday at 7 AM"
• "What's on today?"
DayFlow shows what it understood and saves nothing until you confirm. You can also type commands.

A CLEAR VIEW OF YOUR DAY
• Today screen with what's next, a countdown, and progress for the day.
• Day, 3-day, week, month and agenda views, with colour categories and search.
• Mark events done with one tap. See your history and insights: planned versus actual time.
• Reminders before each event.

WORKS WITH YOUR PHONE
• Home-screen shortcuts: add an event, speak a command, or open today.
• Ask Gemini, Bixby or Google to open DayFlow.
• Requests from other apps only fill in details for you to review, and DayFlow asks your permission first.
• Optional app lock with fingerprint, face or PIN.

YOUR DATA STAYS YOURS
• Your calendar is stored only on your phone, never on our servers.
• Optional: log completed activities to a Google Sheet in your own Google Drive.
• Export everything at any time. No ads, no tracking.
```

**App category:** Productivity. **Tags:** Calendar, Planner, Productivity.

**Contact details:** email `[CONTACT EMAIL]` (required, shown publicly). Website: the hosted `site/index.html` (optional).

**Privacy policy URL:** the hosted `site/privacy.html`.

**Graphics:**

| Asset | Size | Source |
| --- | --- | --- |
| App icon | 512×512 PNG, 32-bit | `assets/images/icon.png`, scaled |
| Feature graphic | 1024×500 PNG/JPG | To make: icon + "Never double-booked" on the brand blue `#3B5BDB` |
| Phone screenshots | 2–8, 16:9 or 9:16, min 1080 px | Today, Calendar week, clash with suggested slots, voice review, History/Insights, Settings privacy |

## 2. App content (Policy and programs → App content)

| Section | Answer |
| --- | --- |
| **Privacy policy** | Hosted `site/privacy.html` URL |
| **Ads** | No, the app contains no ads |
| **App access** | All functionality is available without special access. Optional instructions: "Tap Continue without an account, or Continue with Google. Voice: tap the mic on the Voice tab, or type a command. Google Sheets is optional (Settings → Google Sheets)." |
| **Content rating** | Category: Utility, Productivity, Communication, or Other. Answer **No** to violence, sexuality, language, controlled substances, gambling, user-generated content shared with others, location sharing and purchases. Expected rating: Everyone / PEGI 3 |
| **Target audience** | 13–15, 16–17, 18+ (not under 13). Not designed for children |
| **News app** | No |
| **COVID-19 tracing / status** | No |
| **Data safety** | See §3 |
| **Government app** | No |
| **Financial features** | None |
| **Health apps** | No |
| **Account deletion** | Yes, users can sign in with Google. Deletion URL: hosted `site/delete-account.html` (in-app: Settings → Delete account) |

## 3. Data safety

**Does your app collect or share any of the required user data types?** Yes, crash data only (if a Sentry DSN is set). Without Sentry: **No**, and the rest of the form is skipped.
**Is all of the user data collected by your app encrypted in transit?** Yes.
**Do you provide a way for users to request that their data is deleted?** Yes.

| Data type | Collected | Shared | Optional? | Purposes |
| --- | --- | --- | --- | --- |
| Personal info → Name, Email address | **No.** Google sign-in keeps them on the phone | No | – | – |
| App info and performance → **Crash logs** | Yes (only if a Sentry DSN is set in the build) | No | Optional (Settings → Send crash reports) | App functionality, Analytics |
| App info and performance → **Diagnostics** | Yes (same) | No | Optional | App functionality, Analytics |
| Device or other IDs | Yes (same: Sentry's random installation ID) | No | Optional | App functionality, Analytics |
| Calendar events | **No.** Stored only on the phone | No | – | – |
| Audio → Voice or sound recordings | **No.** Turned into text by the phone's speech service; DayFlow keeps no audio | No | – | – |
| App activity, Location, Contacts, Photos, Financial info | No | No | – | – |

Notes for the reviewer questions:
- Sentry is a **service provider** processing crash data for us, which Play does not count as "sharing".
- Google sign-in happens on the phone; the name and email never leave it, so they are **not collected** in Play's sense (collected = sent off the device).
- Rows written to Google Sheets go from the user's phone to **the user's own Google account**, at their request. That is not collection by the developer.
- If you ship **without** a Sentry DSN, remove the three crash/diagnostics/ID rows and the crash-report paragraph from the privacy policy.

## 4. Sensitive permissions

Play may ask why the app uses these. Final list from the release APK (`aapt2 dump permissions`):

| Permission | Why |
| --- | --- |
| `RECORD_AUDIO` | Voice commands, only while the user taps the microphone |
| `READ_CALENDAR` | Optional: busy times from other calendars to prevent clashes; asked only when the user turns it on |
| `POST_NOTIFICATIONS` | Event reminders |
| `USE_BIOMETRIC` | Optional app lock |
| `RECEIVE_BOOT_COMPLETED` | Keep scheduled reminders after a restart |

No exact-alarm, location, contacts, storage, overlay or calendar-write permissions are requested.

## 5. Google OAuth (Sheets) before production

- Google Cloud → OAuth consent screen → **Publish app** ("In production"). The scopes are `openid`, `email`, `profile` (sign-in) and `drive.file` (Sheets), all non-sensitive, so no security assessment is needed, but Google may verify the app name, logo, home page (`site/index.html`) and privacy policy URL. Use the same app name as on Play.
- Add the **Play App Signing** SHA-1 (Play Console → Test and release → App integrity) to the Android OAuth client, alongside the EAS upload key's SHA-1.

## 6. Release notes (first release)

```
First release of DayFlow: a calendar that never double-books you, with voice commands, reminders, home-screen shortcuts and an optional app lock.
```

## 7. Closed test (personal developer accounts)

Google has required new personal accounts to run a closed test with **at least 12 testers opted in for 14 days in a row** before applying for production; check the current rule in your Play Console. Testers join through the opt-in link from Play Console → Test and release → Closed testing. Ask them to open the app on several days and to send feedback; Google asks about this in the production application.
