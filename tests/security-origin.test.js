import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes, scryptSync } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';

const port = 18192;

test('live mode rejects state-changing requests without an exact same-origin Origin header', async () => {
  const salt = randomBytes(16);
  const password = 'nexus-security-test-password';
  const hash = scryptSync(password, salt, 64);
  const child = spawn(process.execPath, ['src/server.js'], {
    env: {
      ...process.env,
      APP_MODE: 'live', PORT: String(port), HOST: '127.0.0.1',
      PVE_URL: 'https://pve.example:8006', PVE_TOKEN_ID: 'nexus@pve!test', PVE_TOKEN_SECRET: 'test-secret',
      APP_USER: 'admin', APP_PASSWORD_HASH: `${salt.toString('hex')}:${hash.toString('hex')}`,
      SESSION_SECRET: randomBytes(32).toString('hex'), COOKIE_SECURE: 'false',
      PBS_URL: '', PBS_TOKEN_ID: '', PBS_TOKEN_SECRET: '',
    },
    stdio: 'ignore',
  });
  const base = `http://127.0.0.1:${port}`;
  try {
    let ready = false;
    for (let i = 0; i < 50; i++) {
      try { if ((await fetch(`${base}/api/health`)).ok) { ready = true; break; } } catch {}
      await delay(100);
    }
    assert.ok(ready, 'live-mode server did not start');

    const missingOrigin = await fetch(`${base}/api/auth/login`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password }),
    });
    assert.equal(missingOrigin.status, 403);

    const origin = base;
    const login = await fetch(`${base}/api/auth/login`, {
      method: 'POST', headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password }),
    });
    assert.equal(login.status, 200);
    const cookie = login.headers.get('set-cookie').split(';')[0];

    const blockedMutation = await fetch(`${base}/api/automation/webhook-test`, {
      method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: '{}',
    });
    assert.equal(blockedMutation.status, 403);

    const sameOriginMutation = await fetch(`${base}/api/automation/webhook-test`, {
      method: 'POST', headers: { cookie, origin, 'content-type': 'application/json' }, body: '{}',
    });
    assert.equal(sameOriginMutation.status, 409, 'same-origin request should pass CSRF check and reach the route');

    const blockedLogout = await fetch(`${base}/api/auth/logout`, { method: 'POST', headers: { cookie } });
    assert.equal(blockedLogout.status, 403);
  } finally {
    child.kill('SIGTERM');
    await new Promise(resolve => child.once('exit', resolve));
  }
});
