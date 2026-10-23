#!/usr/bin/env node
/**
 * Browser preview of the DayFlow UI (no phone or emulator needed).
 *
 *   node scripts/preview-web.js            # build, then serve at http://localhost:8090
 *   node scripts/preview-web.js --no-build # serve the last build
 *   PORT=9000 node scripts/preview-web.js
 *
 * Serves the static web export with the cross-origin isolation headers that
 * expo-sqlite needs on web (SharedArrayBuffer). Voice input, Google Sign-In,
 * phone calendars and notifications are native features and are inactive here.
 */
const { execSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const dist = path.join(root, 'dist');
const port = Number(process.env.PORT || 8090);

if (!process.argv.includes('--no-build')) {
  console.log('Building web preview (first build takes ~1 minute)...');
  execSync('npx expo export --platform web --output-dir dist', { cwd: root, stdio: 'inherit' });
}

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css',
  '.json': 'application/json', '.wasm': 'application/wasm', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.ttf': 'font/ttf', '.woff': 'font/woff', '.woff2': 'font/woff2',
};

http
  .createServer((req, res) => {
    const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
    let file = path.normalize(path.join(dist, urlPath));
    if (!file.startsWith(dist)) {
      res.writeHead(403).end();
      return;
    }
    // Single-page app: unknown routes fall back to index.html.
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(dist, 'index.html');
    res.writeHead(200, {
      'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'credentialless',
      'Cache-Control': 'no-cache',
    });
    fs.createReadStream(file).pipe(res);
  })
  .listen(port, () => {
    console.log(`\nDayFlow preview: http://localhost:${port}`);
    console.log('Tip: open DevTools and switch to a phone-sized viewport (Ctrl+Shift+M). Press Ctrl+C to stop.');
  });
