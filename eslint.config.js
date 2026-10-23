// https://docs.expo.dev/guides/using-eslint/
const { defineConfig } = require('eslint/config');
const expoConfig = require('eslint-config-expo/flat');

module.exports = defineConfig([
  expoConfig,
  {
    // Deno Edge Functions have their own runtime and import style (npm: / .ts specifiers).
    ignores: ['dist/*', '.expo/**', 'supabase/functions/**', 'server/cloud-sync/functions/**'],
  },
  {
    // jest.mock factories must use require().
    files: ['tests/**', 'server/cloud-sync/tests/**'],
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
  {
    files: ['scripts/**/*.js', 'metro.config.js'],
    languageOptions: { globals: { __dirname: 'readonly', require: 'readonly', process: 'readonly', console: 'readonly', module: 'writable' } },
  },
]);
