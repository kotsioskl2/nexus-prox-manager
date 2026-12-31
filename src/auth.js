import { createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { config } from './config.js';

const sessions = new Map();
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

function parseCookies(header = '') {
  const out = {};
  for (const item of header.split(';')) {
    const index = item.indexOf('=');
    if (index < 0) continue;
    const key = item.slice(0, index).trim();
    const value = item.slice(index + 1).trim();
    try { out[key] = decodeURIComponent(value); } catch { /* ignore malformed cookie */ }
  }
  return out;
}

function signature(id) {
  return createHmac('sha256', config.sessionSecret || 'nexus-demo-session-only').update(id).digest('hex');
}

function safeEqual(a, b) {
  const aa = Buffer.from(a);
  const bb = Buffer.from(b);
  return aa.length === bb.length && timingSafeEqual(aa, bb);
}

export function verifyPassword(password) {
  const [saltHex, hashHex] = config.authPasswordHash.split(':');
  if (!saltHex || !hashHex) return false;
  try {
    const expected = Buffer.from(hashHex, 'hex');
    const actual = scryptSync(password, Buffer.from(saltHex, 'hex'), expected.length);
    return safeEqual(actual, expected);
  } catch {
    return false;
  }
}

export function createSession() {
  const id = randomBytes(32).toString('hex');
  sessions.set(id, Date.now() + SESSION_TTL_MS);
  const value = `${id}.${signature(id)}`;
  const secure = config.cookieSecure ? '; Secure' : '';
  return `nexus_session=${encodeURIComponent(value)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${Math.floor(SESSION_TTL_MS / 1000)}${secure}`;
}

export function clearSessionCookie() {
  const secure = config.cookieSecure ? '; Secure' : '';
  return `nexus_session=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure}`;
}

export function isAuthenticated(req) {
  if (config.demo) return true;
  const raw = parseCookies(req.headers.cookie || '').nexus_session || '';
  const dot = raw.lastIndexOf('.');
  if (dot < 1) return false;
  const id = raw.slice(0, dot);
  const supplied = raw.slice(dot + 1);
  if (!safeEqual(signature(id), supplied)) return false;
  const expiresAt = sessions.get(id);
  if (!expiresAt || expiresAt < Date.now()) {
    sessions.delete(id);
    return false;
  }
  sessions.set(id, Date.now() + SESSION_TTL_MS);
  return true;
}

export function destroySession(req) {
  const raw = parseCookies(req.headers.cookie || '').nexus_session || '';
  const dot = raw.lastIndexOf('.');
  if (dot > 0) sessions.delete(raw.slice(0, dot));
}

export function sessionStats() {
  for (const [id, expiry] of sessions.entries()) if (expiry < Date.now()) sessions.delete(id);
  return sessions.size;
}
