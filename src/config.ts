/**
 * Public build-time configuration (EXPO_PUBLIC_* values are embedded in the app
 * bundle — never put secrets here). See .env.example.
 */
export const config = {
  supabaseUrl: process.env.EXPO_PUBLIC_SUPABASE_URL ?? '',
  supabaseAnonKey: process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY ?? '',
  googleWebClientId: process.env.EXPO_PUBLIC_GOOGLE_WEB_CLIENT_ID ?? '',
  googleIosClientId: process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID ?? '',
  privacyPolicyUrl: process.env.EXPO_PUBLIC_PRIVACY_POLICY_URL ?? '',
};

/** Without Supabase settings the app runs in a clearly labelled local development mode (no sign-in). */
export const authConfigured = Boolean(config.supabaseUrl && config.supabaseAnonKey);
export const googleConfigured = Boolean(config.googleWebClientId);
