import type { ConfigContext, ExpoConfig } from 'expo/config';

/**
 * App configuration. Store identifiers come from the environment so forks can
 * publish under their own IDs (see .env.example and docs/DEPLOYMENT.md).
 */
const APP_ID = process.env.APP_BUNDLE_ID ?? 'dev.susheel.dayflow';
const GOOGLE_IOS_URL_SCHEME = process.env.EXPO_PUBLIC_GOOGLE_IOS_URL_SCHEME; // com.googleusercontent.apps.<id>

export default ({ config }: ConfigContext): ExpoConfig => ({
  ...config,
  name: 'DayFlow',
  slug: 'dayflow',
  version: '1.0.0',
  orientation: 'portrait',
  icon: './assets/images/icon.png',
  scheme: 'dayflow',
  userInterfaceStyle: 'automatic',
  ios: {
    bundleIdentifier: APP_ID,
    // Signing team for local device builds (Xcode → Settings → Accounts). EAS Build manages its own.
    ...(process.env.APPLE_TEAM_ID ? { appleTeamId: process.env.APPLE_TEAM_ID } : {}),
    supportsTablet: false,
    infoPlist: {
      ITSAppUsesNonExemptEncryption: false,
    },
  },
  android: {
    package: APP_ID,
    versionCode: 1,
    adaptiveIcon: {
      backgroundColor: '#3B5BDB',
      foregroundImage: './assets/images/android-icon-foreground.png',
      backgroundImage: './assets/images/android-icon-background.png',
      monochromeImage: './assets/images/android-icon-monochrome.png',
    },
    predictiveBackGestureEnabled: false,
    // Keep the permission list minimal for Play review and user trust.
    blockedPermissions: [
      'android.permission.WRITE_CALENDAR',
      'android.permission.READ_EXTERNAL_STORAGE',
      'android.permission.WRITE_EXTERNAL_STORAGE',
      'android.permission.SYSTEM_ALERT_WINDOW',
      'android.permission.READ_MEDIA_IMAGES',
      'android.permission.READ_MEDIA_VIDEO',
      'android.permission.READ_MEDIA_AUDIO',
      'android.permission.USE_FINGERPRINT', // deprecated; USE_BIOMETRIC covers the app lock
    ],
  },
  // Web is a UI preview only (voice, Google Sign-In and phone calendars are native features).
  web: { output: 'single', favicon: './assets/images/favicon.png' },
  plugins: [
    ['expo-router', { headers: { 'Cross-Origin-Embedder-Policy': 'credentialless', 'Cross-Origin-Opener-Policy': 'same-origin' } }],
    ['expo-splash-screen', { backgroundColor: '#F6F6F3', image: './assets/images/splash-icon.png', imageWidth: 96, dark: { backgroundColor: '#0F1115' } }],
    'expo-sqlite',
    'expo-secure-store',
    ['expo-speech-recognition', {
      microphonePermission: 'DayFlow uses the microphone only while you hold a voice command, to create or update events.',
      speechRecognitionPermission: 'DayFlow converts your voice command to text to schedule events. Audio is not saved.',
      androidSpeechServicePackages: ['com.google.android.googlequicksearchbox'],
    }],
    ['expo-notifications', { color: '#3B5BDB' }],
    ['expo-calendar', { calendarPermission: 'DayFlow reads busy times from your calendars to avoid double-booking. Nothing is uploaded.' }],
    'expo-sharing',
    'expo-localization',
    '@react-native-community/datetimepicker',
    ['expo-local-authentication', { faceIDPermission: 'DayFlow uses Face ID or Touch ID to unlock your calendar when App lock is on.' }],
    // Siri & Shortcuts (Swift in app-intents/). iOS only; Android uses app shortcuts below.
    'expo-app-intents',
    './plugins/with-android-shortcuts',
    // Crash reports. Source maps upload only when SENTRY_AUTH_TOKEN is set (EAS secret).
    ['@sentry/react-native', {
      organization: process.env.SENTRY_ORG,
      project: process.env.SENTRY_PROJECT,
      disableAutoUpload: !process.env.SENTRY_AUTH_TOKEN,
    }],
    GOOGLE_IOS_URL_SCHEME
      ? ['@react-native-google-signin/google-signin', { iosUrlScheme: GOOGLE_IOS_URL_SCHEME }]
      : '@react-native-google-signin/google-signin',
  ],
  experiments: { typedRoutes: true, reactCompiler: true, inlineModules: { watchedDirectories: ['app-intents'] } },
  extra: { eas: { projectId: process.env.EAS_PROJECT_ID } },
});
