import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';

const moduleCheck = `import { validateConfig, config } from './src/config.js'; validateConfig(); process.stdout.write(JSON.stringify({ pbsUrl: config.pbsUrl, pbsTokenId: config.pbsTokenId }));`;
function runConfig(extra = {}) {
  return spawnSync(process.execPath, ['--input-type=module', '-e', moduleCheck], {
    cwd: new URL('..', import.meta.url),
    encoding: 'utf8',
    env: { ...process.env, APP_MODE: 'demo', PBS_URL: '', PBS_TOKEN_ID: '', PBS_TOKEN_SECRET: '', PBS_CA_FILE: '', ...extra },
  });
}

test('PBS credentials must be configured together', () => {
  const result = runConfig({ PBS_URL: 'https://pbs.example:8007', PBS_TOKEN_ID: 'nexus@pbs!readonly' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /must be configured together/);
});

test('PBS URL must use HTTPS and a token ID must have a valid token shape', () => {
  const insecure = runConfig({ PBS_URL: 'http://pbs.example:8007', PBS_TOKEN_ID: 'nexus@pbs!readonly', PBS_TOKEN_SECRET: 'secret' });
  assert.notEqual(insecure.status, 0);
  assert.match(insecure.stderr, /HTTPS origin/);
  const invalidToken = runConfig({ PBS_URL: 'https://pbs.example:8007', PBS_TOKEN_ID: 'not-a-token', PBS_TOKEN_SECRET: 'secret' });
  assert.notEqual(invalidToken.status, 0);
  assert.match(invalidToken.stderr, /user@realm!tokenname/);
});

test('valid independent PBS token configuration passes validation', () => {
  const result = runConfig({ PBS_URL: 'https://pbs.example:8007', PBS_TOKEN_ID: 'nexus-audit@pbs!readonly', PBS_TOKEN_SECRET: 'secret' });
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), { pbsUrl: 'https://pbs.example:8007', pbsTokenId: 'nexus-audit@pbs!readonly' });
});

test('PBS custom CA cannot be configured without the PBS connection', () => {
  const result = runConfig({ PBS_CA_FILE: '/tmp/pbs-ca.pem' });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /must be configured together/);
});
