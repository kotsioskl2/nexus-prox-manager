import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

const sessions = new Map();
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
const MAX_SESSIONS = 100;
let loadedFromDir = '';

function dataDir() {
  return process.env.NEXUS_DATA_DIR || '/data';
}

function sessionsFile() {
  return path.join(dataDir(), 'sessions.json');
}

function hashSessionId(id) {
  return createHash('sha256').update(String(id)).digest('hex');
}

function loadSessions() {
  const dir = dataDir();
  if (loadedFromDir === dir) return;
  loadedFromDir = dir;
  sessions.clear();
  try {
    const file = sessionsFile();
    if (!fs.existsSync(file)) return;
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!raw || typeof raw !== 'object') return;
    const now = Date.now();
    for (const [idHash, expiry] of Object.entries(raw)) {
      if (/^[a-f0-9]{64}$/.test(idHash) && Number.isFinite(Number(expiry)) && Number(expiry) > now) {
        sessions.set(idHash, Number(expiry));
      }
    }
  } catch {
    // Keep empty in-memory map if unreadable.
  }
}

function persistSessions() {
  try {
    const now = Date.now();
    for (const [idHash, expiry] of sessions.entries()) {
      if (expiry < now) sessions.delete(idHash);
    }
    while (sessions.size > MAX_SESSIONS) {
      const oldest = sessions.keys().next().value;
      sessions.delete(oldest);
    }
    const dir = dataDir();
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const file = sessionsFile();
    const tmp = `${file}.${process.pid}.tmp`;
    const obj = Object.fromEntries(sessions.entries());
    fs.writeFileSync(tmp, JSON.stringify(obj), { mode: 0o600 });
    fs.renameSync(tmp, file);
  } catch (err) {
    console.warn(`NEXUS sessions: could not persist sessions (${err.code || err.message}); using in-memory fallback.`);
  }
}

function parseCookies(header = '') {
  const out = Object.create(null);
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
  if (typeof password !== 'string') return false;
  const parts = String(config.authPasswordHash || '').split(':');
  if (parts.length !== 2) return false;
  const [saltHex, hashHex] = parts;
  if (!/^[a-f0-9]{16,}$/i.test(saltHex) || !/^[a-f0-9]{64,}$/i.test(hashHex) || saltHex.length % 2 || hashHex.length % 2) return false;
  try {
    const expected = Buffer.from(hashHex, 'hex');
    if (expected.length < 32) return false;
    const actual = scryptSync(password, Buffer.from(saltHex, 'hex'), expected.length);
    return safeEqual(actual, expected);
  } catch {
    return false;
  }
}

export function createSession() {
  loadSessions();
  const id = randomBytes(32).toString('hex');
  const idHash = hashSessionId(id);
  sessions.set(idHash, Date.now() + SESSION_TTL_MS);
  persistSessions();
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
  loadSessions();
  const raw = parseCookies(req.headers.cookie || '').nexus_session || '';
  const dot = raw.lastIndexOf('.');
  if (dot < 1) return false;
  const id = raw.slice(0, dot);
  const supplied = raw.slice(dot + 1);
  if (!safeEqual(signature(id), supplied)) return false;
  const idHash = hashSessionId(id);
  const expiresAt = sessions.get(idHash);
  if (!expiresAt || expiresAt < Date.now()) {
    sessions.delete(idHash);
    persistSessions();
    return false;
  }
  const nextExpiry = Date.now() + SESSION_TTL_MS;
  // Refresh expiry in memory and on disk only when >5 min elapsed to avoid excessive writes.
  if (nextExpiry - expiresAt > 5 * 60 * 1000) {
    sessions.delete(idHash);
    sessions.set(idHash, nextExpiry);
    persistSessions();
  }
  return true;
}

export function destroySession(req) {
  loadSessions();
  const raw = parseCookies(req.headers.cookie || '').nexus_session || '';
  const dot = raw.lastIndexOf('.');
  if (dot > 0) {
    const id = raw.slice(0, dot);
    const supplied = raw.slice(dot + 1);
    if (!safeEqual(signature(id), supplied)) return;
    sessions.delete(hashSessionId(id));
    persistSessions();
  }
}

export function revokeAllSessions({ keepCurrent = true } = {}) {
  loadSessions();
  const revoked = sessions.size;
  sessions.clear();
  if (keepCurrent) {
    const cookie = createSession();
    return { revoked, cookie };
  }
  persistSessions();
  return { revoked, cookie: clearSessionCookie() };
}

export function sessionStats() {
  loadSessions();
  for (const [idHash, expiry] of sessions.entries()) {
    if (expiry < Date.now()) sessions.delete(idHash);
  }
  return sessions.size;
}

export function resetSessionCacheForTests() {
  loadedFromDir = '';
  sessions.clear();
}
