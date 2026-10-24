// Metro config: Sentry debug IDs (readable crash stack traces) and what expo-sqlite
// needs on web (browser preview). https://docs.expo.dev/versions/latest/sdk/sqlite/#web-setup
const { getSentryExpoConfig } = require('@sentry/react-native/metro');

const config = getSentryExpoConfig(__dirname);

config.resolver.assetExts.push('wasm');

// SharedArrayBuffer (used by SQLite's web worker) requires cross-origin isolation.
config.server.enhanceMiddleware = (middleware) => (req, res, next) => {
  res.setHeader('Cross-Origin-Embedder-Policy', 'credentialless');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  return middleware(req, res, next);
};

module.exports = config;
