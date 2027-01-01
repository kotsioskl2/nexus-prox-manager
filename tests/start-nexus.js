import { spawn } from 'node:child_process';
import { randomBytes, scryptSync } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const PASSWORD = 'a long enough password';
export const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
/** Waits until check() gives something and returns that. */
export const wait = async (check, what, ms = 8000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(10)) { const value = await check(); if (value) return value; }
  throw new Error(`Timed out waiting for ${what}`);
};
const passwordHash = () => {
  const salt = randomBytes(16);
  return `${salt.toString('hex')}:${scryptSync(PASSWORD, salt, 64).toString('hex')}`;
};
const freePort = () => new Promise(resolve => {
  const probe = net.createServer().listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => resolve(port)); });
});

/** Starts NEXUS as its own process, the way people run it, with an empty data folder. */
export async function startNexus(env) {
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['src/server.js'], {
    cwd: new URL('..', import.meta.url),
    env: {
      PATH: process.env.PATH, HOST: '127.0.0.1', PORT: String(port), NEXUS_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-data-')),
      APP_USER: 'admin', APP_PASSWORD_HASH: passwordHash(), SESSION_SECRET: 'x'.repeat(48), COOKIE_SECURE: 'false', ...env,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { logs += chunk; });
  await wait(async () => (await fetch(`${origin}/api/health`).catch(() => null))?.ok, 'NEXUS to start');
  let cookie = '';
  const call = async (method, route, body, headers = {}) => {
    const response = await fetch(`${origin}/api${route}`, {
      method, body: body === undefined || Buffer.isBuffer(body) ? body : JSON.stringify(body),
      headers: { Cookie: cookie, Origin: origin, ...(body === undefined ? {} : { 'Content-Type': Buffer.isBuffer(body) ? 'application/octet-stream' : 'application/json' }), ...headers },
    });
    return { status: response.status, body: await response.json(), headers: response.headers };
  };
  return {
    origin, port, call, logs: () => logs,
    async login() {
      const { headers } = await call('POST', '/auth/login', { username: 'admin', password: PASSWORD });
      cookie = headers.get('set-cookie').split(';')[0];
      return cookie;
    },
    stop: () => new Promise(resolve => { child.once('close', resolve); child.kill('SIGTERM'); }),
  };
}
