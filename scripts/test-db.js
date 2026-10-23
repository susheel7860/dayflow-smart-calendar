#!/usr/bin/env node
/**
 * Disposable PostgreSQL for integration tests.
 *   node scripts/test-db.js up    # start container, apply shim + migrations
 *   node scripts/test-db.js down  # remove container
 * Connection: postgres://postgres:postgres@127.0.0.1:54329/dayflow_test (override with TEST_DATABASE_URL).
 */
const { execSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const NAME = 'dayflow-test-db';
const PORT = process.env.TEST_DB_PORT || '54329';
const root = path.resolve(__dirname, '..');

function sh(cmd, opts = {}) {
  return execSync(cmd, { stdio: [opts.input ? 'pipe' : 'ignore', 'pipe', 'pipe'], encoding: 'utf8', ...opts });
}

function psql(sql) {
  return sh(`docker exec -i ${NAME} psql -v ON_ERROR_STOP=1 -q -U postgres -d dayflow_test`, { input: sql });
}

async function up() {
  try { sh(`docker rm -f ${NAME}`); } catch {}
  sh(`docker run -d --name ${NAME} -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=dayflow_test -p 127.0.0.1:${PORT}:5432 postgres:16-alpine`);
  // The entrypoint runs a temporary init server first; wait for the real one.
  for (let i = 0; i < 120; i++) {
    const logs = sh(`docker logs ${NAME} 2>&1`);
    if (logs.includes('PostgreSQL init process complete')) {
      try { sh(`docker exec ${NAME} pg_isready -U postgres -d dayflow_test -h 127.0.0.1`); break; } catch {}
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  psql(fs.readFileSync(path.join(root, 'server/cloud-sync/tests/supabase-shim.sql'), 'utf8'));
  const dir = path.join(root, 'server/cloud-sync/migrations');
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    try {
      psql(fs.readFileSync(path.join(dir, file), 'utf8'));
    } catch (e) {
      console.error(`Migration failed: ${file}\n${e.stderr || e.message}`);
      process.exit(1);
    }
    console.log(`applied ${file}`);
  }
  console.log(`ready on postgres://postgres:postgres@127.0.0.1:${PORT}/dayflow_test`);
}

function down() {
  try { sh(`docker rm -f ${NAME}`); } catch {}
}

const cmd = process.argv[2];
if (cmd === 'up') up();
else if (cmd === 'down') down();
else { console.error('usage: test-db.js up|down'); process.exit(1); }
