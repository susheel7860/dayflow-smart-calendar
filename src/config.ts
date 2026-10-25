/**
 * Public build-time configuration (EXPO_PUBLIC_* values are embedded in the app
 * bundle — never put secrets here). See .env.example.
 */
export const config = {
  googleWebClientId: process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID ?? '',
  googleIosClientId: process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID ?? '',
  privacyPolicyUrl: process.env.EXPO_PUBLIC_PRIVACY_POLICY_URL ?? '',
  // Sentry DSN: a public ingest address, not a secret. Empty = no crash reports.
  sentryDsn: process.env.EXPO_PUBLIC_SENTRY_DSN ?? '',
};

/** Without a Google client ID, only "Continue without an account" is offered and Sheets is unavailable. */
export const googleConfigured = Boolean(config.googleWebClientId);
