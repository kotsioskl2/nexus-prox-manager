import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('sessions persist across reloads using SHA-256 hashed session IDs only', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-sessions-'));
  const prevDir = process.env.NEXUS_DATA_DIR;
  const prevMode = process.env.APP_MODE;
  const prevSecret = process.env.SESSION_SECRET;
  process.env.NEXUS_DATA_DIR = dir;
  process.env.APP_MODE = 'live';
  process.env.SESSION_SECRET = 'a'.repeat(40);
  try {
    const auth = await import(`../src/auth.js?persist-test=${Date.now()}`);
    const setCookie = auth.createSession();
    const cookieValue = setCookie.split(';', 1)[0];
    const rawId = decodeURIComponent(cookieValue.split('=')[1]).split('.')[0];

    const fileContent = fs.readFileSync(path.join(dir, 'sessions.json'), 'utf8');
    assert.equal(fileContent.includes(rawId), false, 'raw session ID must never be persisted');

    // Simulate process restart by resetting in-memory cache
    auth.resetSessionCacheForTests();
    assert.equal(auth.isAuthenticated({ headers: { cookie: cookieValue } }), true);

    auth.destroySession({ headers: { cookie: cookieValue } });
    auth.resetSessionCacheForTests();
    assert.equal(auth.isAuthenticated({ headers: { cookie: cookieValue } }), false);
  } finally {
    process.env.NEXUS_DATA_DIR = prevDir;
    process.env.APP_MODE = prevMode;
    process.env.SESSION_SECRET = prevSecret;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
