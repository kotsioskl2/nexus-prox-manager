import http from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config, validateConfig } from './config.js';
import { collectDiagnostics } from './diagnostics.js';
import { createSession, clearSessionCookie, destroySession, isAuthenticated, verifyPassword, revokeAllSessions, sessionStats } from './auth.js';
import { demoOverview } from './demo.js';
import { getPbsInventory, getPbsTaskDetail, normalizePbsTaskDetail } from './pbs.js';
import { getOverview, getClusterHealth, performPowerAction, testConnection, getNodeInventory, getNodeMaintenance, getNodeFirewallInventory, getNodeSdnInventory, getNodeRrd, getStorageRrd, getResourceRrd, getResourceDetails, validateResourceSettings, updateResourceSettings, createResourceSnapshot, getTaskDetails, getTaskStatus, runNodeBackup, rollbackResourceSnapshot, cloneResource, validateCloneInput, listNodeBackups, restoreGuestBackup, validateRestoreInput, getRestorePreflight, getProvisioningCatalog, validateCreateGuestInput, createGuest, getBackupPreflight, createGuestTermproxy, createGuestVncProxy, restorePbsSnapshot, validatePbsRestoreInput } from './proxmox.js';
import { recordAudit, getAudit } from './audit.js';
import { getDockerStatus, listDockerContainers, getDockerContainerDetails, performDockerAction, getDockerContainerLogs, streamDockerContainerLogs, listDockerImages, getDockerMaintenance, listDockerImageUpdates, validateDockerContainerConfiguration, updateDockerContainerConfiguration } from './docker.js';
import { listComposeProjects, inspectComposeProject, runComposeProject, listComposeUpdateHistory } from './compose.js';
import { planBackupRetention, buildRestorePreflight } from './backup-lifecycle.js';
import { proxyGuestTerminal, proxyGuestVnc } from './console-proxy.js';
import { listBackupPolicies, createBackupPolicy, updateBackupPolicy, deleteBackupPolicy, listMaintenanceWindows, createMaintenanceWindow, updateMaintenanceWindow, deleteMaintenanceWindow, runDueMaintenanceReminders, listMetrics, recordMetric, runDueBackupPolicies, checkStartedBackups, oneAtATime, evaluateThresholdAlerts, sendWebhook, detectWebhookFormat, listAlerts, acknowledgeAlert } from './automation.js';
import { listBookmarks, createBookmark, updateBookmark, deleteBookmark } from './bookmarks.js';
import { createTemplateRoutes } from './template-routes.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.resolve(__dirname, '../public');
const webDistDir = path.resolve(__dirname, '../web/dist');
let appVersion = '0.0.0';
let updateCheckCache = null;
let updateCheckInFlight = null;
let eacRateCache = null;
let eacRateInFlight = null;
let eacRateDownloaded = null;
const eacTariffPath = path.resolve(__dirname, '../data/eac-tariff.json');
try { appVersion = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../package.json'), 'utf8')).version || appVersion; } catch { /* ignore */ }
const mimeTypes = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf', '.wasm': 'application/wasm', '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8' };
const MAX_BODY_BYTES = 16 * 1024;
const MAX_IMPORT_BYTES = 1024 * 1024;
const MAX_REQUEST_MS = 5 * 60 * 1000;
const loginAttempts = new Map();
const guestConsoleSessions = new Map();
const pendingGuestConsoles = new Set();
const activeGuestConsoles = new Map();
const guestVncSessions = new Map();
const activeGuestVncs = new Map();
const GUEST_CONSOLE_SESSION_TTL_MS = 8000;
const GUEST_CONSOLE_SESSION_LIMIT = 8;
const LOGIN_WINDOW_MS = 10 * 60 * 1000;
const LOGIN_MAX_ATTEMPTS = 8;
function loginKey(req) {
  const remote = String(req.socket.remoteAddress || 'unknown').replace(/^::ffff:/, '');
  const trust = config.trustProxy;
  if (trust && (trust === true || (Array.isArray(trust) && trust.includes(remote)))) {
    const xff = String(req.headers['x-forwarded-for'] || '');
    const first = xff.split(',')[0]?.trim().replace(/^::ffff:/, '');
    if (first && /^[0-9a-fA-F:.]{3,45}$/.test(first)) return first;
  }
  return remote;
}
function pruneLoginAttempts(now = Date.now()) {
  for (const [key, entry] of loginAttempts) if (entry.until <= now) loginAttempts.delete(key);
  // Bound memory use even if requests arrive from many distinct source addresses.
  while (loginAttempts.size > 10_000) loginAttempts.delete(loginAttempts.keys().next().value);
}
function loginBlocked(req) { pruneLoginAttempts(); const entry = loginAttempts.get(loginKey(req)); if (!entry || entry.count < LOGIN_MAX_ATTEMPTS) return 0; return Math.max(1, Math.ceil((entry.until - Date.now()) / 1000)); }
function recordLoginFailure(req) { pruneLoginAttempts(); const key = loginKey(req); const entry = loginAttempts.get(key); if (!entry || entry.until <= Date.now()) loginAttempts.set(key, { count: 1, until: Date.now() + LOGIN_WINDOW_MS }); else entry.count++; }
function safeTextEqual(a, b) {
  const aa = Buffer.from(String(a ?? ''));
  const bb = Buffer.from(String(b ?? ''));
  return aa.length === bb.length && timingSafeEqual(aa, bb);
}
function purgeGuestConsoleSessions() {
  const now = Date.now();
  for (const [id, session] of guestConsoleSessions) if (session.expiresAt <= now) guestConsoleSessions.delete(id);
  for (const [id, session] of guestVncSessions) if (session.expiresAt <= now) guestVncSessions.delete(id);
}

function sendJson(res, status, value, headers = {}) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'DENY', 'Permissions-Policy': 'camera=(), microphone=(), geolocation=()', 'Content-Security-Policy': "default-src 'self'; script-src 'self' https://cdn.jsdelivr.net; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://cdn.jsdelivr.net; font-src 'self' data: https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self' ws: wss:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'", ...headers });
  res.end(JSON.stringify(value));
}

function readJson(req, maxBytes = MAX_BODY_BYTES) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;
    req.on('data', chunk => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buf.length;
      if (size > maxBytes) {
        settled = true;
        const err = new Error('Request body is too large.');
        err.statusCode = 413;
        req.resume();
        return reject(err);
      }
      chunks.push(buf);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolve({});
      try {
        const parsed = JSON.parse(raw);
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          return reject(new Error('JSON body must be an object.'));
        }
        resolve(parsed);
      } catch {
        reject(new Error('Invalid JSON body.'));
      }
    });
    req.on('error', err => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

function sameOrigin(req) {
  const origin = req.headers.origin;
  if (typeof origin !== 'string' || !origin) return false;
  try {
    const parsed = new URL(origin);
    return ['http:', 'https:'].includes(parsed.protocol) && !parsed.username && !parsed.password && parsed.host === req.headers.host;
  } catch { return false; }
}

function resolveSafeFile(baseDir, requested) {
  const file = path.resolve(baseDir, requested);
  if (!file.startsWith(`${baseDir}${path.sep}`) && file !== path.join(baseDir, 'index.html')) return null;
  try {
    const stat = fs.statSync(file);
    if (!stat.isFile()) return null;
    const realBase = fs.realpathSync(baseDir);
    const realFile = fs.realpathSync(file);
    if (!realFile.startsWith(`${realBase}${path.sep}`) && realFile !== path.join(realBase, 'index.html')) return null;
    return realFile;
  } catch {
    return null;
  }
}
function serveStatic(req, res, pathname) {
  let decoded;
  try { decoded = decodeURIComponent(pathname.slice(1)); }
  catch { res.writeHead(400, { 'Content-Type': 'text/plain; charset=utf-8' }); return res.end('Bad request'); }
  const requested = pathname === '/' ? 'index.html' : decoded;
  const hasWebDist = fs.existsSync(path.join(webDistDir, 'index.html'));
  let file = hasWebDist ? resolveSafeFile(webDistDir, requested) : null;
  const servedFromWebDist = Boolean(file);
  if (!file) {
    file = resolveSafeFile(publicDir, requested);
  }
  if (!file) {
    res.writeHead(404); return res.end('Not found');
  }
  const cacheHeader = servedFromWebDist && requested.startsWith('assets/') ? 'public, max-age=31536000, immutable' : 'no-cache';
  const headers = { 'Content-Type': mimeTypes[path.extname(file).toLowerCase()] || 'application/octet-stream', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'same-origin', 'X-Frame-Options': 'DENY', 'Permissions-Policy': 'camera=(), microphone=(), geolocation=()', 'Content-Security-Policy': "default-src 'self'; script-src 'self' https://cdn.jsdelivr.net; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://cdn.jsdelivr.net; font-src 'self' data: https://fonts.gstatic.com; img-src 'self' data:; connect-src 'self' ws: wss:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'", 'Cache-Control': cacheHeader };
  if (req.method === 'HEAD') {
    res.writeHead(200, headers);
    return res.end();
  }
  fs.readFile(file, (error, data) => {
    if (error) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, headers);
    res.end(data);
  });
}

const templateRoutes = createTemplateRoutes({ sendJson, readJson });

const server = http.createServer(async (req, res) => {
  const timeLimit = setTimeout(() => { if (!req.complete) req.destroy(); }, MAX_REQUEST_MS);
  timeLimit.unref();
  req.once('close', () => clearTimeout(timeLimit));
  let url;
  try { url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`); }
  catch { return sendJson(res, 400, { error: 'Invalid request URL or Host header.' }); }
  const pathname = url.pathname;

  if (pathname === '/api/health' && req.method === 'GET') {
    return sendJson(res, 200, { ok: true, mode: config.mode, app: 'NEXUS Server Manager', version: appVersion });
  }

  if (pathname === '/api/auth/login' && req.method === 'POST') {
    const retryAfter = loginBlocked(req);
    if (retryAfter) return sendJson(res, 429, { error: `Too many sign-in attempts. Try again in ${Math.ceil(retryAfter / 60)} minute(s).` }, { 'Retry-After': String(retryAfter) });
    if (config.demo) return sendJson(res, 200, { ok: true, demo: true });
    if (!sameOrigin(req)) return sendJson(res, 403, { error: 'A valid same-origin Origin header is required.' });
    try {
      const body = await readJson(req);
      const userOk = safeTextEqual(body.username, config.authUser);
      const passOk = verifyPassword(typeof body.password === 'string' ? body.password : '');
      if (!userOk || !passOk) {
        recordLoginFailure(req);
        return sendJson(res, 401, { error: 'Incorrect username or password.' });
      }
      loginAttempts.delete(loginKey(req));
      return sendJson(res, 200, { ok: true }, { 'Set-Cookie': createSession() });
    } catch (error) { return sendJson(res, error.statusCode || 400, { error: error.message }); }
  }

  if (pathname === '/api/auth/logout' && req.method === 'POST') {
    if (!sameOrigin(req)) return sendJson(res, 403, { error: 'A valid same-origin Origin header is required.' });
    destroySession(req);
    return sendJson(res, 200, { ok: true }, { 'Set-Cookie': clearSessionCookie() });
  }

  if (pathname === '/api/auth/logout-all' && req.method === 'POST') {
    if (!isAuthenticated(req)) return sendJson(res, 401, { error: 'Authentication required.' });
    if (!config.demo && !sameOrigin(req)) return sendJson(res, 403, { error: 'A valid same-origin Origin header is required.' });
    if (config.demo) return sendJson(res, 200, { ok: true, demo: true, revoked: 0, activeSessions: 1 });
    const { revoked, cookie } = revokeAllSessions({ keepCurrent: true });
    recordAudit({ action: 'auth.logout-all', target: config.authUser, outcome: 'accepted', detail: `Revoked ${revoked} session(s); issued fresh session.` });
    return sendJson(res, 200, { ok: true, revoked, activeSessions: sessionStats() }, { 'Set-Cookie': cookie });
  }

  if (pathname.startsWith('/api/')) {
    if (!isAuthenticated(req)) return sendJson(res, 401, { error: 'Authentication required.' });
    if (!config.demo && req.method !== 'GET' && !sameOrigin(req)) return sendJson(res, 403, { error: 'A valid same-origin Origin header is required.' });

    if (await templateRoutes({ req, res, url, pathname, unlimited: () => clearTimeout(timeLimit) })) return;

    if (pathname === '/api/diagnostics' && req.method === 'GET') {
      return sendJson(res, 200, collectDiagnostics());
    }

    if (pathname === '/api/status' && req.method === 'GET') {
      return sendJson(res, 200, {
        mode: config.mode,
        demo: config.demo,
        pveConfigured: Boolean(config.pveUrl && config.tokenId && config.tokenSecret),
        pbsConfigured: config.demo || Boolean(config.pbsUrl && config.pbsTokenId && config.pbsTokenSecret),
        connected: config.demo ? true : null,
        host: config.demo ? 'Demo Proxmox node' : new URL(config.pveUrl).host,
        gameManagerUrl: config.gameManagerUrl,
        dockerConfigured: config.demo || Boolean(config.dockerSocketPath),
        composeConfigured: config.demo || Boolean(config.dockerSocketPath && config.composeProjectsRoot),
        snapshotRollbackEnabled: config.demo || config.allowSnapshotRollback,
        webhookConfigured: Boolean(config.webhookUrl),
        webhookFormat: config.webhookUrl ? detectWebhookFormat(config.webhookUrl, config.webhookFormat) : config.webhookFormat,
        alertCpuThreshold: config.alertCpuThreshold,
        alertMemoryThreshold: config.alertMemoryThreshold,
        alertStorageThreshold: config.alertStorageThreshold,
        timezone: config.timezone,
        pveTimeoutMs: config.requestTimeoutMs,
        trustProxy: Boolean(config.trustProxy),
        activeSessions: config.demo ? 1 : sessionStats(),
      });
    }

    if (pathname === '/api/cluster/health' && req.method === 'GET') {
      if (config.demo) return sendJson(res, 200, {
        cluster: { name: 'prodesk-cluster', quorate: true, nodes: 1, version: 1 },
        nodes: [{ id: 'node/prodesk', name: 'prodesk', ip: '192.168.1.20', nodeId: 1, online: true, local: true, level: '' }],
        haStatus: [], haResources: [], readOnly: true, errors: {}, fetchedAt: new Date().toISOString(), demo: true,
      });
      try { return sendJson(res, 200, await getClusterHealth()); }
      catch (error) { return sendJson(res, 502, { error: error.message }); }
    }

    const pbsTaskMatch = pathname.match(/^\/api\/pbs\/tasks\/([^/]+)$/);
    if (pbsTaskMatch && req.method === 'GET') {
      let upid;
      try { upid = decodeURIComponent(pbsTaskMatch[1]); }
      catch { return sendJson(res, 400, { error: 'Invalid PBS task identifier.' }); }
      if (config.demo) {
        const demoTasks = {
          'demo-verify-task': { status: 'stopped', exitstatus: 'OK', starttime: Math.floor(Date.now() / 1000) - 1800, endtime: Math.floor(Date.now() / 1000) - 1500 },
          'demo-backup-task': { status: 'stopped', exitstatus: 'OK', starttime: Math.floor(Date.now() / 1000) - 3600, endtime: Math.floor(Date.now() / 1000) - 3300 },
          'demo-verify-failed-task': { status: 'stopped', exitstatus: 'ERROR: verification failed', starttime: Math.floor(Date.now() / 1000) - 86400, endtime: Math.floor(Date.now() / 1000) - 85800 },
          'demo-gc-task': { status: 'stopped', exitstatus: 'OK', starttime: Math.floor(Date.now() / 1000) - 172800, endtime: Math.floor(Date.now() / 1000) - 172000 },
          'demo-pbs-restore-task': { status: 'stopped', exitstatus: 'OK', starttime: Math.floor(Date.now() / 1000) - 45, endtime: Math.floor(Date.now() / 1000) - 5 },
        };
        if (!Object.hasOwn(demoTasks, upid)) return sendJson(res, 404, { error: 'PBS demo task not found.' });
        const failed = upid === 'demo-verify-failed-task';
        return sendJson(res, 200, normalizePbsTaskDetail(upid, demoTasks[upid], {
          active: false, total: failed ? 3 : 2,
          data: failed
            ? [{ n: 1, t: 'Starting verification for backup-hdd' }, { n: 2, t: 'Checking ct/202 snapshot' }, { n: 3, t: 'ERROR: snapshot verification failed' }]
            : [{ n: 1, t: 'Task started' }, { n: 2, t: 'TASK OK' }],
        }));
      }
      if (!config.pbsUrl || !config.pbsTokenId || !config.pbsTokenSecret) return sendJson(res, 409, { error: 'PBS is not configured.' });
      try { return sendJson(res, 200, await getPbsTaskDetail(upid)); }
      catch (error) { return sendJson(res, 400, { error: error.message }); }
    }

    if (pathname === '/api/pbs/restore' && req.method === 'POST') {
      try {
        const body = await readJson(req);
        const input = validatePbsRestoreInput(body);
        if (config.demo) {
          recordAudit({ action: 'pbs.restore', target: `${input.backupType}/${input.backupId} -> ${input.newVmid}`, outcome: 'simulated', detail: 'Demo restore only; no Proxmox task was started.' });
          return sendJson(res, 202, { accepted: true, demo: true, task: 'demo-pbs-restore-task', node: input.node, newVmid: input.newVmid, verificationState: input.verificationState });
        }
        if (!config.pbsUrl || !config.pbsTokenId || !config.pbsTokenSecret) return sendJson(res, 409, { error: 'PBS is not configured.' });
        const inventory = await getPbsInventory();
        const snapshot = (inventory.snapshots || []).find(item => item.store === body.store && item.backupType === input.backupType && item.backupId === input.backupId && item.backupTime === input.backupTime);
        if (!snapshot) return sendJson(res, 409, { error: 'The selected PBS snapshot is no longer visible. Refresh PBS inventory and select it again.' });
        if (snapshot.verification?.state !== input.verificationState) return sendJson(res, 409, { error: 'The PBS verification state changed. Refresh inventory and review the current state before restoring.' });
        const result = await restorePbsSnapshot({ ...body, verificationState: snapshot.verification.state });
        recordAudit({ action: 'pbs.restore', target: `${input.backupType}/${input.backupId} -> ${input.newVmid}`, outcome: 'accepted', detail: `Restore task accepted through PVE PBS storage ${result.pveStorage}; target storage ${result.targetStorage}.` });
        return sendJson(res, 202, { ...result, node: input.node });
      } catch (error) {
        recordAudit({ action: 'pbs.restore', target: 'PBS snapshot restore', outcome: 'rejected', detail: error.message });
        const status = /already in use|no active Proxmox PBS storage|verification|snapshot is no longer visible/i.test(error.message) ? 409 : 400;
        return sendJson(res, status, { error: error.message });
      }
    }

    if (pathname === '/api/pbs' && req.method === 'GET') {
      if (config.demo) {
        const now = Math.floor(Date.now() / 1000);
        const snapshots = [
          { store: 'backup-hdd', backupType: 'vm', backupId: '100', backupTime: now - 3600, size: 28 * 1024 ** 3, owner: 'backup@pbs', protected: false, verification: { state: 'verified', rawState: 'ok', upid: 'demo-verify-ok' } },
          { store: 'backup-hdd', backupType: 'ct', backupId: '201', backupTime: now - 7200, size: 6 * 1024 ** 3, owner: 'backup@pbs', protected: false, verification: { state: 'unverified', rawState: '', upid: '' } },
          { store: 'backup-hdd', backupType: 'ct', backupId: '202', backupTime: now - 86400, size: 12 * 1024 ** 3, owner: 'backup@pbs', protected: true, verification: { state: 'failed', rawState: 'failed', upid: 'demo-verify-failed' } },
          { store: 'archive', backupType: 'vm', backupId: '100', backupTime: now - 172800, size: 27 * 1024 ** 3, owner: 'backup@pbs', protected: false, verification: { state: 'verified', rawState: 'ok', upid: 'demo-verify-ok-2' } },
        ];
        return sendJson(res, 200, {
          configured: true, readOnly: true, demo: true, version: '4.2 (illustrative)', node: { uptime: 22 * 86400, loadavg: [0.18, 0.21, 0.16] },
          datastores: [
            { store: 'backup-hdd', path: '/mnt/datastore/backup-hdd', comment: 'Primary backup store', total: 4 * 1024 ** 4, used: 2.45 * 1024 ** 4, avail: 1.55 * 1024 ** 4, deduplicationFactor: 1.72, gcLastRun: now - 3600, gcDuration: 214, usagePercent: 61.25, errors: null },
            { store: 'archive', path: '/mnt/datastore/archive', comment: 'Long-term copy', total: 2 * 1024 ** 4, used: 1.1 * 1024 ** 4, avail: 0.9 * 1024 ** 4, deduplicationFactor: 1.34, gcLastRun: now - 86400, gcDuration: 501, usagePercent: 55, errors: null },
          ],
          snapshots,
          verifyJobs: [
            { id: 'verify-primary', store: 'backup-hdd', schedule: 'daily', namespace: '', comment: 'Daily new backup verification', ignoreVerified: true, outdatedAfterDays: 7 },
            { id: 'verify-archive', store: 'archive', schedule: 'sun 02:00', namespace: '', comment: 'Weekly archive check', ignoreVerified: true, outdatedAfterDays: 30 },
          ],
          tasks: [
            { type: 'verify', id: 'backup-hdd', status: 'OK', startTime: now - 1800, endTime: now - 1500, user: 'root@pam', upid: 'demo-verify-task' },
            { type: 'backup', id: 'vm/100', status: 'OK', startTime: now - 3600, endTime: now - 3300, user: 'backup@pbs', upid: 'demo-backup-task' },
            { type: 'verify', id: 'backup-hdd', status: 'ERROR: one snapshot failed', startTime: now - 86400, endTime: now - 85800, user: 'root@pam', upid: 'demo-verify-failed-task' },
            { type: 'gc', id: 'archive', status: 'OK', startTime: now - 172800, endTime: now - 172000, user: 'root@pam', upid: 'demo-gc-task' },
          ],
          summary: { datastoreCount: 2, snapshotCount: 4, verified: 2, unverified: 1, failed: 1, guestCount: 3, olderThan24h: 2, olderThan72h: 1 },
          latestBackups: [
            { backupType: 'vm', backupId: '100', store: 'backup-hdd', backupTime: now - 3600, ageSeconds: 3600, freshness: 'under-24h', verification: { state: 'verified' }, protected: false },
            { backupType: 'ct', backupId: '201', store: 'backup-hdd', backupTime: now - 7200, ageSeconds: 7200, freshness: 'under-24h', verification: { state: 'unverified' }, protected: false },
            { backupType: 'ct', backupId: '202', store: 'backup-hdd', backupTime: now - 86400, ageSeconds: 86400, freshness: '24-to-72h', verification: { state: 'failed' }, protected: true },
          ], errors: {}, fetchedAt: new Date().toISOString(),
        });
      }
      if (!config.pbsUrl || !config.pbsTokenId || !config.pbsTokenSecret) return sendJson(res, 200, { configured: false, readOnly: true, errors: {}, fetchedAt: new Date().toISOString() });
      try { return sendJson(res, 200, await getPbsInventory()); }
      catch (error) { return sendJson(res, 502, { error: error.message }); }
    }

    if (pathname === '/api/overview' && req.method === 'GET') {
      try {
        const data = config.demo ? demoOverview() : await getOverview();
        return sendJson(res, 200, data);
      } catch (error) {
        return sendJson(res, 502, { error: error.message, connected: false });
      }
    }

    const storageRrdMatch = pathname.match(/^\/api\/nodes\/([a-zA-Z0-9._-]+)\/storage\/([a-zA-Z0-9._-]+)\/rrd$/);
    if (storageRrdMatch && req.method === 'GET') {
      const [, node, storage] = storageRrdMatch;
      const timeframe = url.searchParams.get('timeframe') || 'day';
      if (!['hour', 'day', 'week', 'month', 'year'].includes(timeframe)) {
        return sendJson(res, 400, { error: 'Unsupported RRD timeframe. Choose hour, day, week, month or year.' });
      }
      if (config.demo) {
        const counts = { hour: 60, day: 96, week: 168, month: 240, year: 365 };
        const spanMs = ({ hour: 3600000, day: 86400000, week: 604800000, month: 2592000000, year: 31536000000 })[timeframe];
        const now = Date.now();
        const total = 220 * 1024 ** 3;
        const spanDays = spanMs / 86400000;
        const samples = Array.from({ length: counts[timeframe] }, (_, index) => {
          const progress = index / Math.max(1, counts[timeframe] - 1);
          const variationGb = Math.sin(index / 13) * Math.min(0.025, spanDays * 0.003);
          const used = 68 * 1024 ** 3 + progress * spanDays * 0.18 * 1024 ** 3 + variationGb * 1024 ** 3;
          return { time: Math.round(now - spanMs + progress * spanMs), used, total, free: total - used, usagePercent: used / total * 100 };
        });
        return sendJson(res, 200, { node, storage, timeframe, samples, fetchedAt: new Date().toISOString(), demo: true });
      }
      try { return sendJson(res, 200, await getStorageRrd({ node, storage, timeframe })); }
      catch (error) { return sendJson(res, 502, { error: error.message }); }
    }

    const resourceRrdMatch = pathname.match(/^\/api\/resources\/([a-zA-Z0-9._-]+)\/(qemu|lxc)\/(\d+)\/rrd$/);
    if (resourceRrdMatch && req.method === 'GET') {
      const [, node, type, vmid] = resourceRrdMatch;
      const timeframe = url.searchParams.get('timeframe') || 'hour';
      if (!['hour', 'day', 'week', 'month', 'year'].includes(timeframe)) return sendJson(res, 400, { error: 'Unsupported RRD timeframe. Choose hour, day, week, month or year.' });
      if (config.demo) {
        const counts = { hour: 60, day: 96, week: 168, month: 240, year: 365 };
        const spanMs = ({ hour: 3600000, day: 86400000, week: 604800000, month: 2592000000, year: 31536000000 })[timeframe];
        const now = Date.now();
        const samples = Array.from({ length: counts[timeframe] }, (_, index) => {
          const progress = index / Math.max(1, counts[timeframe] - 1);
          const cpuPercent = Math.max(1, Math.min(96, 17 + Math.sin(index / 6) * 11 + Math.cos(index / 17) * 8 + (index % 31 === 0 ? 27 : 0)));
          const memoryPercent = Math.max(18, Math.min(94, 48 + progress * 9 + Math.sin(index / 23) * 4));
          return { time: Math.round(now - spanMs + progress * spanMs), cpuPercent: Number(cpuPercent.toFixed(1)), memoryPercent: Number(memoryPercent.toFixed(1)), networkIn: index * 4096, networkOut: index * 2048 };
        });
        return sendJson(res, 200, { node, type, vmid: Number(vmid), timeframe, samples, fetchedAt: new Date().toISOString(), demo: true });
      }
      try { return sendJson(res, 200, await getResourceRrd({ node, type, vmid, timeframe })); }
      catch (error) { return sendJson(res, 502, { error: error.message }); }
    }

    const nodeRrdMatch = pathname.match(/^\/api\/nodes\/([a-zA-Z0-9._-]+)\/rrd$/);
    if (nodeRrdMatch && req.method === 'GET') {
      const node = nodeRrdMatch[1];
      const timeframe = url.searchParams.get('timeframe') || 'hour';
      if (!['hour', 'day', 'week', 'month', 'year'].includes(timeframe)) {
        return sendJson(res, 400, { error: 'Unsupported RRD timeframe. Choose hour, day, week, month or year.' });
      }
      if (config.demo) {
        const counts = { hour: 60, day: 96, week: 168, month: 240, year: 365 };
        const count = counts[timeframe];
        const spanMs = ({ hour: 3600000, day: 86400000, week: 604800000, month: 2592000000, year: 31536000000 })[timeframe];
        const now = Date.now();
        const samples = Array.from({ length: count }, (_, index) => {
          const progress = index / Math.max(1, count - 1);
          const cpuPercent = Math.max(3, Math.min(92, 24 + Math.sin(index / 7) * 13 + Math.cos(index / 17) * 8 + (index % 37 === 0 ? 24 : 0)));
          const memoryPercent = Math.max(30, Math.min(88, 52 + progress * 11 + Math.sin(index / 25) * 3));
          return { time: Math.round(now - spanMs + progress * spanMs), cpuPercent: Number(cpuPercent.toFixed(1)), memoryPercent: Number(memoryPercent.toFixed(1)), networkIn: null, networkOut: null };
        });
        return sendJson(res, 200, { node, timeframe, samples, fetchedAt: new Date().toISOString(), demo: true });
      }
      try { return sendJson(res, 200, await getNodeRrd({ node, timeframe })); }
      catch (error) { return sendJson(res, 502, { error: error.message }); }
    }

    if (pathname === '/api/audit' && req.method === 'GET') {
      return sendJson(res, 200, { events: getAudit(Number(url.searchParams.get('limit') || 100)) });
    }

    if (pathname === '/api/update-check' && req.method === 'GET') {
      const now = Date.now();
      const repoUrl = 'https://github.com/kotsioskl2/nexus-prox-manager';
      const updateCommand = "pct exec <CT_ID> -- bash -c 'curl -fsSL https://raw.githubusercontent.com/kotsioskl2/nexus-prox-manager/main/quick-install.sh | bash'";
      const ttlMs = updateCheckCache?.reachable ? 15 * 60 * 1000 : 60 * 1000;
      if (!updateCheckCache || now - updateCheckCache.checkedAt > ttlMs) {
        if (!updateCheckInFlight) {
          updateCheckInFlight = (async () => {
            let latestVersion = appVersion;
            let reachable = false;
            try {
              const resp = await fetch('https://raw.githubusercontent.com/kotsioskl2/nexus-prox-manager/main/package.json', { signal: AbortSignal.timeout(4000) });
              if (resp.ok) {
                const remotePkg = await resp.json();
                if (typeof remotePkg?.version === 'string' && /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.test(remotePkg.version)) {
                  latestVersion = remotePkg.version;
                  reachable = true;
                }
              }
            } catch { /* offline or private repo */ }
            const parseSemver = (v) => {
              const m = String(v).match(/^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/);
              return m ? { maj: Number(m[1]), min: Number(m[2]), pat: Number(m[3]), pre: m[4] || '' } : null;
            };
            const isNewer = (latest, current) => {
              const a = parseSemver(latest);
              const b = parseSemver(current);
              if (!a || !b) return false;
              for (const k of ['maj', 'min', 'pat']) {
                if (a[k] > b[k]) return true;
                if (a[k] < b[k]) return false;
              }
              if (b.pre && !a.pre) return true;
              return false;
            };
            const updateAvailable = reachable && isNewer(latestVersion, appVersion);
            updateCheckCache = { checkedAt: Date.now(), currentVersion: appVersion, latestVersion, reachable, updateAvailable, repoUrl, updateCommand };
            return updateCheckCache;
          })().finally(() => { updateCheckInFlight = null; });
        }
        await updateCheckInFlight;
      }
      return sendJson(res, 200, updateCheckCache);
    }

    if (pathname === '/api/power/eac-rate' && req.method === 'GET') {
      const validateTariff = (obj) => {
        if (!obj || typeof obj !== 'object') return null;
        const numIn = (v, min, max) => (Number.isFinite(Number(v)) && Number(v) >= min && Number(v) <= max ? Number(v) : null);
        const energyEur = numIn(obj.energyEur, 0, 2);
        const networkEur = numIn(obj.networkEur, 0, 1);
        const fuelAdjEur = numIn(obj.fuelAdjEur, -0.2, 1);
        const psoEur = numIn(obj.psoEur, 0, 0.5);
        const resLevyEur = numIn(obj.resLevyEur, 0, 0.5);
        const vatPct = numIn(obj.vatPct, 0, 30);
        const fixedSupplyBiMonthly = numIn(obj.fixedSupplyBiMonthly, 0, 100);
        const fixedMeterBiMonthly = numIn(obj.fixedMeterBiMonthly, 0, 50);
        const carbonGPerKwh = numIn(obj.carbonGPerKwh, 0, 1500);
        if ([energyEur, networkEur, fuelAdjEur, psoEur, resLevyEur, vatPct, fixedSupplyBiMonthly, fixedMeterBiMonthly, carbonGPerKwh].some(v => v === null)) {
          return null;
        }
        return {
          tariffCode: String(obj.tariffCode || '01').slice(0, 12),
          effectiveMonth: String(obj.effectiveMonth || '').slice(0, 16),
          updatedAt: String(obj.updatedAt || '').slice(0, 20),
          energyEur,
          networkEur,
          fuelAdjEur,
          psoEur,
          resLevyEur,
          vatPct,
          fixedSupplyBiMonthly,
          fixedMeterBiMonthly,
          carbonGPerKwh,
          sourceLabel: String(obj.sourceLabel || 'EAC Cyprus Tariff 01').slice(0, 160),
          sourceUrl: 'https://www.eac.com.cy/EN/RegulatedActivities/Supply/tariffs/Pages/Fuel-price-adjustment.aspx',
        };
      };
      const force = url.searchParams.get('refresh') === '1';
      const now = Date.now();
      const ttlMs = eacRateCache?.online ? 12 * 60 * 60 * 1000 : 10 * 60 * 1000;
      if (force || !eacRateCache || now - eacRateCache.checkedAt > ttlMs) {
        if (!eacRateInFlight) {
          eacRateInFlight = (async () => {
            let localData = null;
            try {
              localData = validateTariff(JSON.parse(fs.readFileSync(eacTariffPath, 'utf8')));
            } catch { /* ignore */ }
            let remoteData = null;
            try {
              const resp = await fetch('https://raw.githubusercontent.com/kotsioskl2/nexus-prox-manager/main/data/eac-tariff.json', { signal: AbortSignal.timeout(4000) });
              if (resp.ok) remoteData = validateTariff(await resp.json());
            } catch { /* offline fallback */ }
            // Newest month wins: going offline, or a slow release, must not bring older rates back.
            eacRateDownloaded = remoteData || eacRateDownloaded;
            const useDownload = eacRateDownloaded && !(localData?.effectiveMonth > eacRateDownloaded.effectiveMonth);
            eacRateCache = {
              checkedAt: Date.now(),
              online: Boolean(remoteData),
              source: useDownload ? 'remote' : localData ? 'bundled' : 'unavailable',
              tariff: useDownload ? eacRateDownloaded : localData,
            };
            return eacRateCache;
          })().finally(() => { eacRateInFlight = null; });
        }
        await eacRateInFlight;
      }
      return sendJson(res, 200, eacRateCache);
    }

    if (pathname === '/api/export-state' && req.method === 'GET') {
      const payload = {
        app: 'NEXUS Server Manager',
        version: appVersion,
        exportedAt: new Date().toISOString(),
        backupPolicies: listBackupPolicies(),
        maintenanceWindows: listMaintenanceWindows(),
        bookmarks: listBookmarks(),
        alerts: listAlerts(100),
        audit: getAudit(200),
      };
      return sendJson(res, 200, payload, {
        'Content-Disposition': `attachment; filename="nexus-state-${new Date().toISOString().slice(0, 10)}.json"`,
      });
    }

    if (pathname === '/api/import-state' && req.method === 'POST') {
      try {
        const body = await readJson(req, MAX_IMPORT_BYTES);
        const summary = {
          bookmarks: { imported: 0, skipped: 0 },
          backupPolicies: { imported: 0, skipped: 0 },
          maintenanceWindows: { imported: 0, skipped: 0 },
        };
        if (Array.isArray(body.bookmarks)) {
          const existingUrls = new Set(listBookmarks().map(b => b.url));
          for (const raw of body.bookmarks.slice(0, 50)) {
            try {
              const candidateUrl = new URL(String(raw?.url || '')).toString();
              if (existingUrls.has(candidateUrl)) { summary.bookmarks.skipped++; continue; }
              createBookmark(raw);
              existingUrls.add(candidateUrl);
              summary.bookmarks.imported++;
            } catch { summary.bookmarks.skipped++; }
          }
        }
        if (Array.isArray(body.backupPolicies)) {
          const existingKeys = new Set(listBackupPolicies().map(p => `${p.node}|${p.vmid}|${p.storage}|${p.time}|${(p.days || []).join(',')}`));
          for (const raw of body.backupPolicies.slice(0, 50)) {
            try {
              const key = `${raw?.node}|${raw?.vmid}|${raw?.storage}|${raw?.time}|${[...new Set((Array.isArray(raw?.days) ? raw.days : []).map(Number))].sort().join(',')}`;
              if (existingKeys.has(key)) { summary.backupPolicies.skipped++; continue; }
              createBackupPolicy(raw);
              existingKeys.add(key);
              summary.backupPolicies.imported++;
            } catch { summary.backupPolicies.skipped++; }
          }
        }
        if (Array.isArray(body.maintenanceWindows)) {
          const existingWins = new Set(listMaintenanceWindows().map(w => `${w.node}|${w.label}|${w.startAt}`));
          for (const raw of body.maintenanceWindows.slice(0, 50)) {
            try {
              const key = `${raw?.node}|${String(raw?.label || '').trim()}|${new Date(Date.parse(raw?.startAt || '')).toISOString()}`;
              if (existingWins.has(key)) { summary.maintenanceWindows.skipped++; continue; }
              createMaintenanceWindow(raw);
              existingWins.add(key);
              summary.maintenanceWindows.imported++;
            } catch { summary.maintenanceWindows.skipped++; }
          }
        }
        recordAudit({ action: 'state.import', target: 'settings', outcome: 'accepted', detail: `Bookmarks +${summary.bookmarks.imported}, policies +${summary.backupPolicies.imported}, windows +${summary.maintenanceWindows.imported}` });
        return sendJson(res, 200, { ok: true, summary });
      } catch (error) {
        return sendJson(res, error.statusCode || 400, { error: error.message });
      }
    }

    if (pathname === '/api/bookmarks' && req.method === 'GET') {
      return sendJson(res, 200, { bookmarks: listBookmarks() });
    }
    if (pathname === '/api/bookmarks' && req.method === 'POST') {
      try {
        const body = await readJson(req);
        const bookmark = createBookmark(body);
        recordAudit({ action: 'bookmark.create', target: bookmark.name, outcome: 'accepted', detail: bookmark.category });
        return sendJson(res, 201, { bookmark });
      } catch (error) { return sendJson(res, 400, { error: error.message }); }
    }
    const bookmarkMatch = pathname.match(/^\/api\/bookmarks\/([a-f0-9-]{36})$/);
    if (bookmarkMatch && req.method === 'PATCH') {
      try {
        const body = await readJson(req);
        const bookmark = updateBookmark(bookmarkMatch[1], body);
        recordAudit({ action: 'bookmark.update', target: bookmark.name, outcome: 'accepted' });
        return sendJson(res, 200, { bookmark });
      } catch (error) { return sendJson(res, 400, { error: error.message }); }
    }
    if (bookmarkMatch && req.method === 'DELETE') {
      try {
        deleteBookmark(bookmarkMatch[1]);
        recordAudit({ action: 'bookmark.delete', target: bookmarkMatch[1], outcome: 'accepted' });
        return sendJson(res, 200, { deleted: true });
      } catch (error) { return sendJson(res, 404, { error: error.message }); }
    }

    if (pathname === '/api/automation' && req.method === 'GET') {
      // utcOffsetMinutes: schedules follow the server's clock, which is not what TZ says when TZ is misspelled.
      return sendJson(res, 200, { utcOffsetMinutes: -new Date().getTimezoneOffset(), policies: listBackupPolicies(), maintenanceWindows: listMaintenanceWindows(), alerts: listAlerts(Number(url.searchParams.get('alertLimit') || 100)), webhookConfigured: Boolean(config.webhookUrl), webhookFormat: config.webhookUrl ? detectWebhookFormat(config.webhookUrl, config.webhookFormat) : config.webhookFormat, metrics: listMetrics({ hours: Number(url.searchParams.get('hours') || 24), limit: 500 }) });
    }

    if (pathname === '/api/automation/maintenance-windows' && req.method === 'GET') {
      return sendJson(res, 200, { windows: listMaintenanceWindows(), webhookConfigured: Boolean(config.webhookUrl) });
    }
    if (pathname === '/api/automation/maintenance-windows' && req.method === 'POST') {
      try {
        const body = await readJson(req);
        const window = createMaintenanceWindow(body);
        recordAudit({ action: 'automation.maintenance-window.create', target: `${window.node}/${window.id}`, outcome: 'accepted', detail: `${window.label} · ${window.startAt} · ${window.durationMinutes}m` });
        return sendJson(res, 201, { window });
      } catch (error) { return sendJson(res, 400, { error: error.message }); }
    }
    const maintenanceWindowMatch = pathname.match(/^\/api\/automation\/maintenance-windows\/([a-f0-9-]{36})$/);
    if (maintenanceWindowMatch && req.method === 'PATCH') {
      try {
        const body = await readJson(req);
        const window = updateMaintenanceWindow(maintenanceWindowMatch[1], body);
        recordAudit({ action: 'automation.maintenance-window.update', target: `${window.node}/${window.id}`, outcome: 'accepted', detail: `status=${window.status}` });
        return sendJson(res, 200, { window });
      } catch (error) { return sendJson(res, 400, { error: error.message }); }
    }
    if (maintenanceWindowMatch && req.method === 'DELETE') {
      try {
        deleteMaintenanceWindow(maintenanceWindowMatch[1]);
        recordAudit({ action: 'automation.maintenance-window.delete', target: maintenanceWindowMatch[1], outcome: 'accepted' });
        return sendJson(res, 200, { deleted: true });
      } catch (error) { return sendJson(res, 404, { error: error.message }); }
    }

    if (pathname === '/api/automation/backup-policies' && req.method === 'POST') {
      try {
        const body = await readJson(req);
        const policy = createBackupPolicy(body);
        recordAudit({ action: 'automation.backup-policy.create', target: `${policy.node}/${policy.vmid}`, outcome: 'accepted', detail: `${policy.days.join(',')} ${policy.time}; storage=${policy.storage}; mode=${policy.mode}` });
        return sendJson(res, 201, { policy });
      } catch (error) { return sendJson(res, 400, { error: error.message }); }
    }

    const backupPolicyMatch = pathname.match(/^\/api\/automation\/backup-policies\/([a-f0-9-]{36})$/);
    if (backupPolicyMatch && req.method === 'PATCH') {
      try {
        const body = await readJson(req);
        const policy = updateBackupPolicy(backupPolicyMatch[1], body);
        recordAudit({ action: 'automation.backup-policy.update', target: policy.id, outcome: 'accepted', detail: `enabled=${policy.enabled}` });
        return sendJson(res, 200, { policy });
      } catch (error) { return sendJson(res, 400, { error: error.message }); }
    }
    if (backupPolicyMatch && req.method === 'DELETE') {
      try {
        deleteBackupPolicy(backupPolicyMatch[1]);
        recordAudit({ action: 'automation.backup-policy.delete', target: backupPolicyMatch[1], outcome: 'accepted' });
        return sendJson(res, 200, { deleted: true });
      } catch (error) { return sendJson(res, 404, { error: error.message }); }
    }

    const alertAcknowledgeMatch = pathname.match(/^\/api\/automation\/alerts\/([a-f0-9-]{36})\/acknowledge$/);
    if (alertAcknowledgeMatch && req.method === 'POST') {
      try {
        const alert = acknowledgeAlert(alertAcknowledgeMatch[1]);
        recordAudit({ action: 'automation.alert.acknowledge', target: alert.id, outcome: 'accepted', detail: `${alert.metric} threshold alert for ${alert.node}` });
        return sendJson(res, 200, { alert });
      } catch (error) { return sendJson(res, 404, { error: error.message }); }
    }

    if (pathname === '/api/automation/webhook-test' && req.method === 'POST') {
      if (!config.webhookUrl) return sendJson(res, 409, { error: 'NEXUS_WEBHOOK_URL is not configured.' });
      try {
        const result = await sendWebhook(config.webhookUrl, { type: 'webhook-test', at: new Date().toISOString(), message: 'NEXUS notification test.' }, fetch, { format: config.webhookFormat, telegramChatId: config.telegramChatId });
        recordAudit({ action: 'automation.webhook-test', outcome: 'sent', detail: `format=${result.format}` });
        return sendJson(res, 200, { sent: true, format: result.format });
      } catch (error) { return sendJson(res, 502, { error: error.message }); }
    }

    if (pathname === '/api/docker/status' && req.method === 'GET') {
      if (config.demo) return sendJson(res, 200, { configured: true, available: true, demo: true, version: '27.x (illustrative)', name: 'docker-lxc', containers: 4, running: 3, stopped: 1 });
      return sendJson(res, 200, await getDockerStatus());
    }

    if (pathname === '/api/docker/containers' && req.method === 'GET') {
      if (config.demo) return sendJson(res, 200, { demo: true, containers: [
        { id: 'a1b2c3d4e5f6', shortId: 'a1b2c3d4e5f6', name: 'adguard-home', image: 'adguard/adguardhome:latest', state: 'running', status: 'Up 6 days', ports: [{ privatePort: 3000, publicPort: 3000, type: 'tcp' }, { privatePort: 53, publicPort: 53, type: 'udp' }], composeProject: 'network', composeService: 'adguard-home' },
        { id: 'b2c3d4e5f6a1', shortId: 'b2c3d4e5f6a1', name: 'nas-indexer', image: 'ghcr.io/example/nas-indexer:stable', state: 'running', status: 'Up 3 days', ports: [], composeProject: 'storage', composeService: 'nas-indexer' },
        { id: 'c3d4e5f6a1b2', shortId: 'c3d4e5f6a1b2', name: 'homepage', image: 'ghcr.io/gethomepage/homepage:latest', state: 'running', status: 'Up 12 hours', ports: [{ privatePort: 3000, publicPort: 3001, type: 'tcp' }], composeProject: 'dashboard', composeService: 'homepage' },
        { id: 'd4e5f6a1b2c3', shortId: 'd4e5f6a1b2c3', name: 'old-worker', image: 'alpine:latest', state: 'exited', status: 'Exited (0) 2 days ago', ports: [], composeProject: null, composeService: null },
      ] });
      try { return sendJson(res, 200, { demo: false, containers: await listDockerContainers() }); }
      catch (error) { return sendJson(res, 503, { error: error.message, containers: [], available: false }); }
    }

    if (pathname === '/api/docker/maintenance' && req.method === 'GET') {
      if (config.demo) return sendJson(res, 200, {
        demo: true,
        generatedAt: new Date().toISOString(),
        summary: { imageCount: 3, unusedImageCount: 1, danglingImageCount: 0, stoppedContainerCount: 1, unhealthyContainerCount: 0, unusedImageBytes: 8 * 1024 ** 2 },
        unusedImages: [{ id: '9c201af', tags: ['alpine:latest'], size: 8 * 1024 ** 2, created: Math.floor(Date.now() / 1000) - 604800 }],
        danglingImages: [],
        stoppedContainers: [{ id: 'd4e5f6a1b2c3', name: 'old-worker', image: 'alpine:latest', status: 'Exited (0) 2 days ago' }],
        unhealthyContainers: [], diskUsage: null, diskUsageError: null,
        recommendations: [
          { code: 'stopped-containers', severity: 'info', count: 1, message: '1 stopped container may be worth reviewing.' },
          { code: 'unused-images', severity: 'warning', count: 1, bytes: 8 * 1024 ** 2, message: '1 image is not currently used by a container.' },
        ], destructiveActionsEnabled: false,
      });
      try { return sendJson(res, 200, await getDockerMaintenance()); }
      catch (error) { return sendJson(res, 503, { error: error.message, destructiveActionsEnabled: false }); }
    }

    if (pathname === '/api/docker/images' && req.method === 'GET') {
      if (config.demo) return sendJson(res, 200, { demo: true, images: [
        { id: 'sha256:4f2a9c1', tags: ['adguard/adguardhome:latest'], size: 78 * 1024 ** 2, created: Math.floor(Date.now() / 1000) - 86400, containers: 1 },
        { id: 'sha256:8b31e70', tags: ['ghcr.io/gethomepage/homepage:latest'], size: 165 * 1024 ** 2, created: Math.floor(Date.now() / 1000) - 172800, containers: 1 },
        { id: 'sha256:9c201af', tags: ['alpine:latest'], size: 8 * 1024 ** 2, created: Math.floor(Date.now() / 1000) - 604800, containers: 0 },
      ] });
      try { return sendJson(res, 200, { demo: false, images: await listDockerImages() }); }
      catch (error) { return sendJson(res, 503, { error: error.message, images: [] }); }
    }

    if (pathname === '/api/docker/image-updates' && req.method === 'GET') {
      if (config.demo) return sendJson(res, 200, {
        demo: true,
        checkedAt: new Date().toISOString(),
        summary: { checked: 3, updateAvailable: 1, review: 1, upToDate: 1, unresolved: 0, skipped: 0 },
        items: [
          { reference: 'nginx:stable', status: 'up-to-date', message: 'Local and registry digests match.' },
          { reference: 'alpine:latest', status: 'update-available', message: 'Registry digest differs from the locally recorded digest.' },
          { reference: 'ghcr.io/gethomepage/homepage:latest', status: 'review', message: 'Registry manifest differs; this multi-platform image needs manual review to avoid a platform-digest false positive.' },
        ],
        readOnly: true, automaticPullEnabled: false,
      });
      try { return sendJson(res, 200, await listDockerImageUpdates()); }
      catch (error) { return sendJson(res, 503, { error: error.message, items: [], readOnly: true, automaticPullEnabled: false }); }
    }

    if (pathname === '/api/docker/compose/projects' && req.method === 'GET') {
      if (config.demo) return sendJson(res, 200, { demo: true, configured: true, projects: [
        { name: 'network', fileName: 'compose.yaml', services: ['adguard-home'], directory: 'network', runtime: { total: 1, running: 1, stopped: 0, containers: [{ name: 'adguard-home-1', service: 'adguard-home', state: 'running', health: 'healthy', ports: [{ url: '0.0.0.0', targetPort: 3000, publishedPort: 3000, protocol: 'tcp' }] }] } },
        { name: 'dashboard', fileName: 'docker-compose.yml', services: ['homepage'], directory: 'dashboard', runtime: { total: 1, running: 1, stopped: 0, containers: [{ name: 'homepage-1', service: 'homepage', state: 'running', health: '', ports: [{ url: '0.0.0.0', targetPort: 3000, publishedPort: 3001, protocol: 'tcp' }] }] } },
      ] });
      try {
        let projects = config.composeProjectsRoot ? await listComposeProjects() : [];
        if (config.dockerSocketPath) projects = await Promise.all(projects.map(async project => {
          try { return { ...project, runtime: await inspectComposeProject(project.name) }; }
          catch (error) { return { ...project, runtimeError: error.message }; }
        }));
        return sendJson(res, 200, { configured: Boolean(config.composeProjectsRoot && config.dockerSocketPath), projects });
      } catch (error) { return sendJson(res, 503, { configured: false, error: error.message, projects: [] }); }
    }

    if (pathname === '/api/docker/compose/history' && req.method === 'GET') {
      try {
        const project = url.searchParams.get('project') || '';
        if (project && !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}$/.test(project)) return sendJson(res, 400, { error: 'Invalid Compose project name.' });
        return sendJson(res, 200, { history: config.demo ? [ { id: 'demo-update-1', project: 'network', startedAt: new Date(Date.now() - 86400000).toISOString(), completedAt: new Date(Date.now() - 86390000).toISOString(), outcome: 'success', steps: ['validate', 'pull', 'up'], rollback: { prepared: true, automatic: false } } ] : await listComposeUpdateHistory({ project }) });
      } catch (error) { return sendJson(res, 503, { error: error.message, history: [] }); }
    }

    const composeActionMatch = pathname.match(/^\/api\/docker\/compose\/projects\/([a-zA-Z0-9_-]{1,63})\/(up|down|pull|update)$/);
    if (composeActionMatch && req.method === 'POST') {
      const [, name, action] = composeActionMatch;
      try {
        const body = await readJson(req);
        let result;
        if (config.demo) {
          if (action === 'down' && body.confirmation !== `DOWN ${name}`) throw new Error(`Type DOWN ${name} to confirm this operation.`);
          result = { accepted: true, project: name, action, demo: true, steps: action === 'update' ? ['validate', 'pull', 'up'] : undefined, output: 'Demo only. No Docker Compose command was executed.' };
        } else result = await runComposeProject({ name, action, confirmation: body.confirmation || '' });
        recordAudit({ action: `docker.compose.${action}`, target: name, outcome: config.demo ? 'simulated' : 'accepted' });
        return sendJson(res, 202, result);
      } catch (error) {
        recordAudit({ action: `docker.compose.${action}`, target: name, outcome: 'rejected', detail: error.message });
        return sendJson(res, 400, { error: error.message });
      }
    }

    const dockerDetailsMatch = pathname.match(/^\/api\/docker\/containers\/([a-zA-Z0-9_.-]+)\/details$/);
    if (dockerDetailsMatch && req.method === 'GET') {
      if (config.demo) return sendJson(res, 200, { demo: true, name: dockerDetailsMatch[1], image: 'example:latest', state: { Status: 'running', Running: true, StartedAt: new Date(Date.now() - 86400000).toISOString() }, config: { restartPolicy: 'unless-stopped', networkMode: 'bridge', workingDir: '/' }, mounts: [], networks: ['bridge'], stats: { cpuPercent: 2.4, memoryUsage: 134217728, memoryLimit: 536870912, memoryPercent: 25, networkRx: 1024000, networkTx: 2048000 } });
      try { return sendJson(res, 200, await getDockerContainerDetails(dockerDetailsMatch[1])); }
      catch (error) { return sendJson(res, 400, { error: error.message }); }
    }

    const dockerConfigurationMatch = pathname.match(/^\/api\/docker\/containers\/([a-zA-Z0-9_.-]+)\/configuration$/);
    if (dockerConfigurationMatch && req.method === 'POST') {
      const id = dockerConfigurationMatch[1];
      try {
        const body = await readJson(req);
        const validated = validateDockerContainerConfiguration(body);
        let result;
        if (config.demo) {
          if (body.confirmation !== `UPDATE ${body.containerName || id}`) throw new Error(`Type UPDATE ${body.containerName || id} to confirm this configuration change.`);
          result = { accepted: true, id, name: body.containerName || id, configuration: validated, warnings: [], demo: true };
        } else {
          result = await updateDockerContainerConfiguration({ ...body, id });
        }
        recordAudit({ action: 'docker.configuration.update', target: result.name || id, outcome: config.demo ? 'simulated' : 'accepted', detail: `Memory ${Math.round(validated.Memory / (1024 * 1024))} MB; CPU ${validated.NanoCpus / 1_000_000_000} cores; restart ${validated.RestartPolicy.Name}` });
        return sendJson(res, 200, result);
      } catch (error) {
        recordAudit({ action: 'docker.configuration.update', target: id, outcome: 'rejected', detail: error.message });
        return sendJson(res, 400, { error: error.message });
      }
    }

    const dockerLogsStreamMatch = pathname.match(/^\/api\/docker\/containers\/([a-zA-Z0-9_.-]+)\/logs\/stream$/);
    if (dockerLogsStreamMatch && req.method === 'GET') {
      const containerId = dockerLogsStreamMatch[1];
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
        'X-Content-Type-Options': 'nosniff',
      });
      res.write(': connected\n\n');
      const writeEvent = (event, data) => {
        if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
      };
      if (config.demo) {
        writeEvent('log', { line: '[demo] live stream attached' });
        let n = 1;
        const timer = setInterval(() => writeEvent('log', { line: `[demo] ${new Date().toISOString()} heartbeat #${n++}` }), 2000);
        const cap = setTimeout(() => { clearInterval(timer); if (!res.writableEnded) res.end(); }, 5 * 60 * 1000);
        req.on('close', () => { clearInterval(timer); clearTimeout(cap); });
        return;
      }
      const controller = new AbortController();
      const cap = setTimeout(() => controller.abort(), 5 * 60 * 1000);
      const keepAlive = setInterval(() => { if (!res.writableEnded) res.write(': ping\n\n'); }, 20000);
      const cleanup = () => { clearTimeout(cap); clearInterval(keepAlive); controller.abort(); };
      req.on('close', cleanup);
      streamDockerContainerLogs({
        id: containerId,
        tail: Number(url.searchParams.get('tail') || 80),
        signal: controller.signal,
        onLine: line => writeEvent('log', { line }),
        onError: err => { writeEvent('stream-error', { error: err.message }); cleanup(); if (!res.writableEnded) res.end(); },
        onClose: () => { writeEvent('done', {}); cleanup(); if (!res.writableEnded) res.end(); },
      }).catch(err => { writeEvent('stream-error', { error: err.message }); cleanup(); if (!res.writableEnded) res.end(); });
      return;
    }

    const dockerLogsMatch = pathname.match(/^\/api\/docker\/containers\/([a-zA-Z0-9_.-]+)\/logs$/);
    if (dockerLogsMatch && req.method === 'GET') {
      if (config.demo) return sendJson(res, 200, { demo: true, tail: 40, logs: '[demo] service started\n[demo] health check passed\n[demo] waiting for requests\n' });
      try { return sendJson(res, 200, await getDockerContainerLogs({ id: dockerLogsMatch[1], tail: Number(url.searchParams.get('tail') || 100) })); }
      catch (error) { return sendJson(res, 400, { error: error.message }); }
    }

    const dockerActionMatch = pathname.match(/^\/api\/docker\/containers\/([a-zA-Z0-9_.-]+)\/(start|stop|restart)$/);
    if (dockerActionMatch && req.method === 'POST') {
      const [, id, action] = dockerActionMatch;
      try {
        const result = config.demo ? { accepted: true, id, action, demo: true } : await performDockerAction({ id, action });
        recordAudit({ action: `docker.${action}`, target: id, outcome: config.demo ? 'simulated' : result.pending ? 'sent' : 'accepted', detail: result.pending ? 'Docker was still working on it when NEXUS stopped waiting.' : '' });
        return sendJson(res, 202, result);
      } catch (error) {
        recordAudit({ action: `docker.${action}`, target: id, outcome: 'rejected', detail: error.message });
        return sendJson(res, 400, { error: error.message });
      }
    }

    const provisioningMatch = pathname.match(/^\/api\/nodes\/([a-zA-Z0-9._-]+)\/provisioning$/);
    if (provisioningMatch && req.method === 'GET') {
      const node = provisioningMatch[1];
      try {
        if (config.demo) {
          const usedIds = demoOverview().resources.filter(item => item.type === 'qemu' || item.type === 'lxc').map(item => Number(item.vmid));
          let nextVmid = 100; while (usedIds.includes(nextVmid)) nextVmid++;
          return sendJson(res, 200, { node, capacity: {
            cpuThreads: 8, memoryTotalBytes: 16 * 1024 ** 3, memoryUsedBytes: 6.4 * 1024 ** 3,
            memoryFreeBytes: 9.6 * 1024 ** 3, allocatedVcpu: 8, allocatedMemoryBytes: 7 * 1024 ** 3,
            configuredGuests: 4, note: 'Configured guest allocations include stopped guests. CPU and RAM can be overcommitted; Proxmox remains the final authority when creating guests.',
          }, storages: [
            { storage: 'local-lvm', content: ['images', 'rootdir'], active: true, total: 220 * 1024 ** 3, used: 74 * 1024 ** 3, avail: 146 * 1024 ** 3 },
            { storage: 'local', content: ['backup', 'iso', 'vztmpl'], active: true, total: 150 * 1024 ** 3, used: 20 * 1024 ** 3, avail: 130 * 1024 ** 3 },
          ], isoVolumes: [{ volid: 'local:iso/debian-12.8.0-amd64-netinst.iso', name: 'debian-12.8.0-amd64-netinst.iso', storage: 'local' }], templates: [{ volid: 'local:vztmpl/debian-12-standard_12.7-1_amd64.tar.zst', name: 'debian-12-standard_12.7-1_amd64.tar.zst', storage: 'local' }], bridges: ['vmbr0'], usedIds, nextVmid, demo: true });
        }
        return sendJson(res, 200, await getProvisioningCatalog(node));
      } catch (error) { return sendJson(res, 502, { error: error.message }); }
    }

    const guestCreateMatch = pathname.match(/^\/api\/nodes\/([a-zA-Z0-9._-]+)\/guests$/);
    if (guestCreateMatch && req.method === 'POST') {
      const node = guestCreateMatch[1];
      try {
        const body = await readJson(req);
        const input = validateCreateGuestInput({ ...body, node });
        let result;
        if (config.demo) {
          const catalogResponse = { usedIds: demoOverview().resources.map(item => Number(item.vmid)).filter(Number.isInteger), storages: [{ storage: 'local-lvm', content: ['images', 'rootdir'] }], bridges: ['vmbr0'], isoVolumes: [{ volid: 'local:iso/debian-12.8.0-amd64-netinst.iso' }], templates: [{ volid: 'local:vztmpl/debian-12-standard_12.7-1_amd64.tar.zst' }] };
          if (catalogResponse.usedIds.includes(input.vmid)) throw new Error(`Guest ID ${input.vmid} is already in use.`);
          const target = catalogResponse.storages.find(item => item.storage === input.storage);
          if (!target?.content.includes(input.type === 'qemu' ? 'images' : 'rootdir')) throw new Error('Selected storage is not valid for this guest type.');
          if (!catalogResponse.bridges.includes(input.bridge)) throw new Error('Selected bridge is not available.');
          if (input.type === 'qemu' && !catalogResponse.isoVolumes.some(item => item.volid === input.iso)) throw new Error('Selected ISO is not available.');
          if (input.type === 'lxc' && !catalogResponse.templates.some(item => item.volid === input.template)) throw new Error('Selected template is not available.');
          result = { accepted: true, task: 'demo-create-task', demo: true, guest: { node, type: input.type, vmid: input.vmid, name: input.name } };
        } else result = await createGuest(input);
        recordAudit({ action: `guest.create.${input.type}`, target: `${node}/${input.vmid}`, outcome: config.demo ? 'simulated' : 'accepted', detail: `${input.name}; ${input.cores} CPU; ${input.memory} MB RAM; ${input.diskGb} GB disk` });
        return sendJson(res, 202, result);
      } catch (error) {
        recordAudit({ action: 'guest.create', target: node, outcome: 'rejected', detail: 'Guest creation was rejected; request secrets and credential values are not copied into the audit trail.' });
        return sendJson(res, 400, { error: error.message });
      }
    }

    const nodeMaintenanceMatch = pathname.match(/^\/api\/nodes\/([a-zA-Z0-9._-]+)\/maintenance$/);
    if (nodeMaintenanceMatch && req.method === 'GET') {
      const node = nodeMaintenanceMatch[1];
      if (config.demo) return sendJson(res, 200, {
        node, readOnly: true, fetchedAt: new Date().toISOString(),
        updates: [
          { package: 'pve-manager', title: 'Proxmox Virtual Environment management tools', currentVersion: '8.4.1', availableVersion: '8.4.5', section: 'admin', priority: 'optional', architecture: 'amd64' },
          { package: 'qemu-server', title: 'QEMU VM manager', currentVersion: '8.4.0', availableVersion: '8.4.2', section: 'admin', priority: 'optional', architecture: 'amd64' },
          { package: 'libpve-storage-perl', title: 'Proxmox storage management library', currentVersion: '8.3.2', availableVersion: '8.3.4', section: 'admin', priority: 'optional', architecture: 'all' },
        ],
        repositories: [
          { path: '/etc/apt/sources.list.d/debian.sources', enabled: true, types: ['deb'], uris: ['http://deb.debian.org/debian'], suites: ['trixie', 'trixie-updates'], components: ['main'] },
          { path: '/etc/apt/sources.list.d/pve-enterprise.sources', enabled: false, types: ['deb'], uris: ['https://enterprise.proxmox.com/debian/pve'], suites: ['trixie'], components: ['pve-enterprise'] },
        ],
        history: [{ startTime: Math.floor(Date.now() / 1000) - 86400, endTime: Math.floor(Date.now() / 1000) - 86000, command: 'apt-get dist-upgrade', status: 'completed' }],
        errors: {}, demo: true,
      });
      try { return sendJson(res, 200, await getNodeMaintenance(node)); }
      catch (error) { return sendJson(res, 502, { error: error.message }); }
    }

    const nodeFirewallMatch = pathname.match(/^\/api\/nodes\/([a-zA-Z0-9._-]+)\/firewall$/);
    if (nodeFirewallMatch && req.method === 'GET') {
      const node = nodeFirewallMatch[1];
      if (config.demo) return sendJson(res, 200, {
        node, readOnly: true, fetchedAt: new Date().toISOString(),
        cluster: { enabled: true, policyIn: 'DROP', policyOut: 'ACCEPT', policyForward: 'DROP', nftables: false, enabledRules: 2, rules: [
          { pos: 0, enabled: true, type: 'in', action: 'ACCEPT', source: '192.168.1.0/24', destination: '', protocol: 'tcp', destinationPort: '8006', comment: 'LAN administration' },
          { pos: 1, enabled: false, type: 'in', action: 'ACCEPT', source: '10.0.0.0/8', destination: '', protocol: 'tcp', destinationPort: '22', comment: 'Disabled legacy rule' },
        ], errors: {} },
        host: { enabled: true, policyIn: 'DROP', policyOut: 'ACCEPT', policyForward: '', nftables: false, enabledRules: 1, rules: [
          { pos: 0, enabled: true, type: 'in', action: 'ACCEPT', source: '192.168.1.0/24', protocol: 'tcp', destinationPort: '8006', comment: 'Proxmox web UI from LAN' },
        ], errors: {} },
      });
      try { return sendJson(res, 200, await getNodeFirewallInventory(node)); }
      catch (error) { return sendJson(res, 502, { error: error.message }); }
    }

    const nodeSdnMatch = pathname.match(/^\/api\/nodes\/([a-zA-Z0-9._-]+)\/sdn$/);
    if (nodeSdnMatch && req.method === 'GET') {
      const node = nodeSdnMatch[1];
      if (config.demo) return sendJson(res, 200, {
        node, readOnly: true, fetchedAt: new Date().toISOString(),
        zones: [
          { zone: 'lan-zone', type: 'vlan', bridge: 'vmbr0', mtu: 1500, ipam: 'pve', status: 'available', pending: false },
          { zone: 'lab-vxlan', type: 'vxlan', bridge: 'vmbr1', mtu: 1450, ipam: '', status: 'available', pending: false },
        ],
        vnets: [
          { vnet: 'vnet10', zone: 'lan-zone', alias: 'Trusted LAN', tag: 10, vlanAware: true, isolatePorts: false },
          { vnet: 'vnet20', zone: 'lan-zone', alias: 'Lab VLAN', tag: 20, vlanAware: true, isolatePorts: true },
          { vnet: 'vnet100', zone: 'lab-vxlan', alias: 'Lab overlay', tag: 10100, vlanAware: false, isolatePorts: false },
        ],
        errors: {}, demo: true,
      });
      try { return sendJson(res, 200, await getNodeSdnInventory(node)); }
      catch (error) { return sendJson(res, 502, { error: error.message }); }
    }

    const nodeInventoryMatch = pathname.match(/^\/api\/nodes\/([a-zA-Z0-9._-]+)\/inventory$/);
    if (nodeInventoryMatch && req.method === 'GET') {
      try {
        if (config.demo) return sendJson(res, 200, { node: nodeInventoryMatch[1], storage: [{ storage: 'local-lvm', content: 'images,rootdir', active: 1, type: 'lvmthin' }, { storage: 'local', content: 'backup,iso,vztmpl', active: 1, type: 'dir' }], network: [{ iface: 'vmbr0', type: 'bridge', active: true, autostart: true, method: 'static', address: '192.168.1.20/24', gateway: '192.168.1.1', bridgePorts: ['enp1s0'], vlanAware: true, vlanIds: '2-4094', mtu: 1500, comments: 'LAN bridge' }, { iface: 'enp1s0', type: 'eth', active: true, autostart: true, method: 'manual', mtu: 1500 }], services: [{ name: 'pveproxy', state: 'running' }, { name: 'pvedaemon', state: 'running' }, { name: 'pvestatd', state: 'running' }], disks: [{ dev: '/dev/nvme0n1', devpath: '/dev/nvme0n1', model: 'Samsung SSD 240 GB', size: 240057409536, type: 'ssd', health: 'unknown' }], rrd: [], errors: {}, demo: true });
        return sendJson(res, 200, await getNodeInventory(nodeInventoryMatch[1]));
      } catch (error) { return sendJson(res, 400, { error: error.message }); }
    }

    const guestSettingsMatch = pathname.match(/^\/api\/resources\/([a-zA-Z0-9._-]+)\/(qemu|lxc)\/(\d+)\/settings$/);
    if (guestSettingsMatch && req.method === 'PATCH') {
      const [, node, type, vmid] = guestSettingsMatch;
      try {
        const body = await readJson(req);
        const validated = validateResourceSettings(body);
        const result = config.demo
          ? { accepted: true, node, type, vmid: Number(vmid), updated: validated, demo: true }
          : await updateResourceSettings({ node, type, vmid, ...body });
        recordAudit({ action: 'guest.settings.update', target: `${node}/${type}/${vmid}`, outcome: config.demo ? 'simulated' : 'accepted', detail: Object.keys(validated).join(', ') });
        return sendJson(res, 200, result);
      } catch (error) {
        recordAudit({ action: 'guest.settings.update', target: `${node}/${type}/${vmid}`, outcome: 'rejected', detail: error.message });
        return sendJson(res, error.statusCode || 400, { error: error.message });
      }
    }

    const detailMatch = pathname.match(/^\/api\/resources\/([a-zA-Z0-9._-]+)\/(qemu|lxc)\/(\d+)\/details$/);
    if (detailMatch && req.method === 'GET') {
      const [, node, type, vmid] = detailMatch;
      try {
        if (config.demo) return sendJson(res, 200, { node, type, vmid: Number(vmid), config: { name: type === 'qemu' ? 'Ubuntu-Lab' : 'nas-fileserver', cores: 2, memory: 2048, ostype: 'l26', net0: type === 'qemu' ? 'virtio=BC:24:11:AA:BB:CC,bridge=vmbr0,firewall=1,tag=20' : 'name=eth0,bridge=vmbr0,hwaddr=BC:24:11:AA:BB:CD,ip=dhcp,firewall=1', description: 'Illustrative demo configuration' }, status: { status: 'running', cpu: 0.13, mem: 1288490188, maxmem: 2147483648, uptime: 432000 }, snapshots: [{ name: 'before-update', snaptime: Math.floor(Date.now()/1000)-86400, description: 'Demo snapshot' }], firewall: { enabled: true, policyIn: 'DROP', policyOut: 'ACCEPT', policyForward: '', nftables: false, enabledRules: 1, rules: [{ pos: 0, enabled: true, type: 'in', action: 'ACCEPT', protocol: 'tcp', destinationPort: '22', source: '192.168.1.0/24', comment: 'SSH from LAN' }], errors: {} }, demo: true });
        return sendJson(res, 200, await getResourceDetails({ node, type, vmid }));
      } catch (error) { return sendJson(res, 400, { error: error.message }); }
    }

    const consoleMatch = pathname.match(/^\/api\/resources\/([a-zA-Z0-9._-]+)\/(qemu|lxc)\/(\d+)\/console$/);
    if (consoleMatch && req.method === 'POST') {
      const [, node, type, rawVmid] = consoleMatch;
      const vmid = Number(rawVmid);
      purgeGuestConsoleSessions();
      if (config.demo) return sendJson(res, 409, { error: 'Interactive guest terminals are unavailable in demo mode. Connect NEXUS to a live Proxmox server.' });
      if (!Number.isInteger(vmid) || vmid < 100 || vmid > 999999999) return sendJson(res, 400, { error: 'Invalid guest ID.' });
      const consoleTarget = `${node}/${type}/${vmid}`;
      if (pendingGuestConsoles.has(consoleTarget) || [...guestConsoleSessions.values(), ...guestVncSessions.values()].some(item => item.target === consoleTarget) || [...activeGuestConsoles.values(), ...activeGuestVncs.values()].includes(consoleTarget)) return sendJson(res, 409, { error: 'A terminal session for this guest is already pending or active.' });
      if (pendingGuestConsoles.size + guestConsoleSessions.size + guestVncSessions.size + activeGuestConsoles.size + activeGuestVncs.size >= GUEST_CONSOLE_SESSION_LIMIT) return sendJson(res, 429, { error: 'Too many guest terminal sessions are pending or active. Close an open terminal and retry.' });
      pendingGuestConsoles.add(consoleTarget);
      try {
        const body = await readJson(req);
        const serial = typeof body.serial === 'string' ? body.serial : '';
        if (type === 'qemu' && serial && !/^serial[0-3]$/.test(serial)) return sendJson(res, 400, { error: 'Choose a configured QEMU serial port (serial0–serial3).' });
        if (type === 'lxc' && serial) return sendJson(res, 400, { error: 'LXC terminals do not use QEMU serial ports.' });
        const terminal = await createGuestTermproxy({ node, type, vmid, serial });
        const sessionId = randomBytes(32).toString('hex');
        guestConsoleSessions.set(sessionId, { ...terminal, target: consoleTarget, expiresAt: Date.now() + GUEST_CONSOLE_SESSION_TTL_MS });
        recordAudit({ action: 'guest.console.open', target: `${node}/${type}/${vmid}`, outcome: 'accepted', detail: 'A short-lived guest terminal proxy was created. Console tickets are excluded from the audit trail.' });
        return sendJson(res, 201, { sessionId, wsPath: `/api/console/ws?session=${sessionId}`, expiresInMs: GUEST_CONSOLE_SESSION_TTL_MS, node, type, vmid });
      } catch (error) {
        recordAudit({ action: 'guest.console.open', target: `${node}/${type}/${vmid}`, outcome: 'rejected', detail: error.message });
        const status = /permission|privilege|not allowed|forbidden/i.test(error.message) ? 403 : 502;
        return sendJson(res, status, { error: `${error.message} Ensure the Proxmox API token has VM.Console for this guest and that the Proxmox terminal-ticket packages are up to date.` });
      } finally {
        pendingGuestConsoles.delete(consoleTarget);
      }
    }

    const vncMatch = pathname.match(/^\/api\/resources\/([a-zA-Z0-9._-]+)\/qemu\/(\d+)\/vnc-console$/);
    if (vncMatch && req.method === 'POST') {
      const [, node, rawVmid] = vncMatch;
      const vmid = Number(rawVmid);
      purgeGuestConsoleSessions();
      if (config.demo) return sendJson(res, 409, { error: 'Graphical VM consoles are unavailable in demo mode. Connect NEXUS to a live Proxmox server.' });
      if (!Number.isInteger(vmid) || vmid < 100 || vmid > 999999999) return sendJson(res, 400, { error: 'Invalid VM ID.' });
      const target = `${node}/qemu/${vmid}`;
      if (pendingGuestConsoles.has(target) || [...guestConsoleSessions.values(), ...guestVncSessions.values()].some(item => item.target === target) || [...activeGuestConsoles.values(), ...activeGuestVncs.values()].includes(target)) return sendJson(res, 409, { error: 'A console session for this VM is already pending or active.' });
      if (pendingGuestConsoles.size + guestConsoleSessions.size + guestVncSessions.size + activeGuestConsoles.size + activeGuestVncs.size >= GUEST_CONSOLE_SESSION_LIMIT) return sendJson(res, 429, { error: 'Too many guest console sessions are active.' });
      pendingGuestConsoles.add(target);
      try {
        const vnc = await createGuestVncProxy({ node, vmid });
        const sessionId = randomBytes(32).toString('hex');
        guestVncSessions.set(sessionId, { ...vnc, target, expiresAt: Date.now() + GUEST_CONSOLE_SESSION_TTL_MS });
        recordAudit({ action: 'guest.vnc.open', target, outcome: 'accepted', detail: 'A short-lived graphical VM console proxy was created.' });
        return sendJson(res, 201, { sessionId, wsPath: `/api/console/vnc/ws?session=${sessionId}`, password: vnc.ticket, expiresInMs: GUEST_CONSOLE_SESSION_TTL_MS, node, type: 'qemu', vmid });
      } catch (error) {
        recordAudit({ action: 'guest.vnc.open', target, outcome: 'rejected', detail: error.message });
        const status = /permission|privilege|not allowed|forbidden/i.test(error.message) ? 403 : 502;
        return sendJson(res, status, { error: `${error.message} Ensure the Proxmox API token has VM.Console permission.` });
      } finally { pendingGuestConsoles.delete(target); }
    }

    const cloneMatch = pathname.match(/^\/api\/resources\/([a-zA-Z0-9._-]+)\/(qemu|lxc)\/(\d+)\/clone$/);
    if (cloneMatch && req.method === 'POST') {
      const [, node, type, vmid] = cloneMatch;
      try {
        const body = await readJson(req);
        const input = validateCloneInput({ node, type, vmid, newVmid: body.newVmid, name: body.name, storage: body.storage });
        const result = config.demo ? { accepted: true, task: 'demo-clone-task', demo: true, newVmid: input.newVmid, name: input.name } : await cloneResource({ node, type, vmid, newVmid: input.newVmid, name: input.name, storage: input.storage });
        recordAudit({ action: 'guest.clone', target: `${node}/${type}/${vmid} -> ${body.newVmid}`, outcome: config.demo ? 'simulated' : 'accepted', detail: 'Full clone requested; destination resources will be allocated.' });
        return sendJson(res, 202, result);
      } catch (error) { recordAudit({ action: 'guest.clone', target: `${node}/${type}/${vmid}`, outcome: 'rejected', detail: error.message }); return sendJson(res, 400, { error: error.message }); }
    }

    const rollbackMatch = pathname.match(/^\/api\/resources\/([a-zA-Z0-9._-]+)\/(qemu|lxc)\/(\d+)\/snapshots\/([a-zA-Z0-9_-]+)\/rollback$/);
    if (rollbackMatch && req.method === 'POST') {
      const [, node, type, vmid, snapshot] = rollbackMatch;
      try {
        const body = await readJson(req);
        if (body.confirmation !== `ROLLBACK ${Number(vmid)}`) return sendJson(res, 400, { error: `Type ROLLBACK ${Number(vmid)} to confirm this recovery operation.` });
        if (!config.demo && !config.allowSnapshotRollback) return sendJson(res, 403, { error: 'Snapshot rollback is disabled. Set ALLOW_SNAPSHOT_ROLLBACK=true only after reviewing the data-loss warning and Proxmox permissions.' });
        const result = config.demo ? { accepted: true, task: 'demo-rollback-task', demo: true } : await rollbackResourceSnapshot({ node, type, vmid, snapshot, confirmation: body.confirmation });
        recordAudit({ action: 'snapshot.rollback', target: `${node}/${type}/${vmid}/${snapshot}`, outcome: config.demo ? 'simulated' : 'accepted', detail: config.demo ? 'Demo only; no rollback executed.' : 'Rollback task accepted by Proxmox.' });
        return sendJson(res, 202, result);
      } catch (error) { recordAudit({ action: 'snapshot.rollback', target: `${node}/${type}/${vmid}/${snapshot}`, outcome: 'rejected', detail: error.message }); return sendJson(res, 400, { error: error.message }); }
    }

    const snapshotMatch = pathname.match(/^\/api\/resources\/([a-zA-Z0-9._-]+)\/(qemu|lxc)\/(\d+)\/snapshots$/);
    if (snapshotMatch && req.method === 'POST') {
      const [, node, type, vmid] = snapshotMatch;
      try {
        const body = await readJson(req);
        const result = config.demo ? { accepted: true, task: 'demo-snapshot-task', demo: true } : await createResourceSnapshot({ node, type, vmid, name: body.name, description: body.description || '' });
        recordAudit({ action: 'snapshot.create', target: `${node}/${type}/${vmid}/${body.name}`, outcome: config.demo ? 'simulated' : 'accepted', detail: config.demo ? 'Simulated in demo mode' : 'Proxmox task accepted' });
        return sendJson(res, 202, result);
      } catch (error) { recordAudit({ action: 'snapshot.create', target: `${node}/${type}/${vmid}`, outcome: 'rejected', detail: error.message }); return sendJson(res, 400, { error: error.message }); }
    }

    const backupPreflightMatch = pathname.match(/^\/api\/nodes\/([a-zA-Z0-9._-]+)\/backup-preflight$/);
    if (backupPreflightMatch && req.method === 'GET') {
      const node = backupPreflightMatch[1];
      const type = url.searchParams.get('type') || '';
      const vmid = Number(url.searchParams.get('vmid'));
      const storage = url.searchParams.get('storage') || '';
      if (!['qemu', 'lxc'].includes(type) || !Number.isInteger(vmid) || vmid < 100 || !/^[a-zA-Z0-9._-]{1,64}$/.test(storage)) return sendJson(res, 400, { error: 'Select a valid guest, type and backup storage.' });
      if (config.demo) return sendJson(res, 200, { node, type, vmid, storage: { id: storage, total: 150 * 1024 ** 3, used: 20 * 1024 ** 3, available: 130 * 1024 ** 3, content: ['backup'] }, estimate: { bytes: 32 * 1024 ** 3, basis: 'provisioned-virtual-disk-capacity', diskBreakdown: [{ key: type === 'qemu' ? 'scsi0' : 'rootfs', bytes: 32 * 1024 ** 3 }], previousBackupCount: 0 }, capacity: { enoughForEstimate: true, marginBytes: 98 * 1024 ** 3 }, warnings: ['Demo estimate only; no Proxmox storage was queried.', 'Available space exceeds the reference estimate, but this is not a guarantee of success. Keep additional headroom for concurrent workloads.'], advisoryOnly: true, demo: true, checkedAt: new Date().toISOString() });
      try { return sendJson(res, 200, await getBackupPreflight({ node, type, vmid, storage })); }
      catch (error) { return sendJson(res, 400, { error: error.message }); }
    }

    const backupMatch = pathname.match(/^\/api\/nodes\/([a-zA-Z0-9._-]+)\/backup$/);
    if (backupMatch && req.method === 'POST') {
      const node = backupMatch[1];
      try {
        const body = await readJson(req);
        const result = config.demo ? { accepted: true, task: 'demo-backup-task', demo: true } : await runNodeBackup({ node, vmid: body.vmid, storage: body.storage, mode: body.mode || 'snapshot', compress: body.compress || 'zstd' });
        recordAudit({ action: 'backup.start', target: `${node}/${body.vmid}`, outcome: config.demo ? 'simulated' : 'accepted', detail: `storage=${body.storage}; mode=${body.mode || 'snapshot'}${config.demo ? '; demo only' : ''}` });
        return sendJson(res, 202, result);
      } catch (error) { recordAudit({ action: 'backup.start', target: `${node}`, outcome: 'rejected', detail: error.message }); return sendJson(res, 400, { error: error.message }); }
    }

    const backupRetentionMatch = pathname.match(/^\/api\/nodes\/([a-zA-Z0-9._-]+)\/backup-retention$/);
    if (backupRetentionMatch && req.method === 'GET') {
      const node = backupRetentionMatch[1];
      const storage = url.searchParams.get('storage') || '';
      const keepLast = Number(url.searchParams.get('keepLast') || 3);
      const maxAgeDays = Number(url.searchParams.get('maxAgeDays') || 30);
      if (!/^[a-zA-Z0-9._-]{1,64}$/.test(storage)) return sendJson(res, 400, { error: 'Select a valid backup storage.' });
      try {
        let backups;
        if (config.demo) {
          const now = Math.floor(Date.now() / 1000);
          backups = [
            { volid: `${storage}:backup/vzdump-qemu-101-2026_12_29-02_00_00.vma.zst`, vmid: 101, ctime: now - 86400, size: 2147483648, format: 'vma.zst' },
            { volid: `${storage}:backup/vzdump-qemu-101-2026_11_10-02_00_00.vma.zst`, vmid: 101, ctime: now - 50 * 86400, size: 2040109465, format: 'vma.zst' },
            { volid: `${storage}:backup/vzdump-lxc-102-2026_12_28-02_00_00.tar.zst`, vmid: 102, ctime: now - 2 * 86400, size: 536870912, format: 'tar.zst' },
          ];
        } else {
          backups = await listNodeBackups({ node, storage });
        }
        return sendJson(res, 200, planBackupRetention(backups, { keepLast, maxAgeDays }));
      } catch (error) { return sendJson(res, 400, { error: error.message }); }
    }

    const backupsMatch = pathname.match(/^\/api\/nodes\/([a-zA-Z0-9._-]+)\/backups$/);
    if (backupsMatch && req.method === 'GET') {
      const node = backupsMatch[1];
      const storage = url.searchParams.get('storage') || '';
      try {
        if (config.demo) return sendJson(res, 200, { node, storage, backups: [
          { volid: 'local:backup/vzdump-qemu-101-2026_12_29-02_00_00.vma.zst', vmid: 101, ctime: Math.floor(Date.now()/1000)-86400, size: 2147483648, format: 'vma.zst' },
          { volid: 'local:backup/vzdump-lxc-102-2026_12_28-02_00_00.tar.zst', vmid: 102, ctime: Math.floor(Date.now()/1000)-172800, size: 536870912, format: 'tar.zst' },
        ], demo: true });
        return sendJson(res, 200, { node, storage, backups: await listNodeBackups({ node, storage }) });
      } catch (error) { return sendJson(res, 400, { error: error.message }); }
    }

    const restorePreflightMatch = pathname.match(/^\/api\/nodes\/([a-zA-Z0-9._-]+)\/restore-preflight$/);
    if (restorePreflightMatch && req.method === 'GET') {
      const node = restorePreflightMatch[1];
      const input = {
        node,
        type: url.searchParams.get('type') || '',
        archive: url.searchParams.get('archive') || '',
        newVmid: Number(url.searchParams.get('newVmid')),
        storage: url.searchParams.get('storage') || '',
      };
      try {
        if (config.demo) {
          const now = Math.floor(Date.now() / 1000);
          const demoBackups = [
            { volid: 'local:backup/vzdump-qemu-101-2026_12_29-02_00_00.vma.zst', vmid: 101, ctime: now - 86400, size: 2147483648, format: 'vma.zst' },
            { volid: 'local:backup/vzdump-lxc-102-2026_12_28-02_00_00.tar.zst', vmid: 102, ctime: now - 2 * 86400, size: 536870912, format: 'tar.zst' },
          ];
          const demoResources = demoOverview().resources;
          const targetStorage = input.storage ? { storage: input.storage, active: 1, content: input.type === 'qemu' ? 'images,backup' : 'rootdir,backup' } : null;
          return sendJson(res, 200, buildRestorePreflight({ ...input, backups: demoBackups, resources: demoResources, targetStorage, storageStatus: { avail: 130 * 1024 ** 3, total: 150 * 1024 ** 3 } }));
        }
        return sendJson(res, 200, await getRestorePreflight(input));
      } catch (error) { return sendJson(res, 409, { error: error.message }); }
    }

    const restoreMatch = pathname.match(/^\/api\/nodes\/([a-zA-Z0-9._-]+)\/restore$/);
    if (restoreMatch && req.method === 'POST') {
      const node = restoreMatch[1];
      try {
        const body = await readJson(req);
        const input = validateRestoreInput({ node, type: body.type, archive: body.archive, newVmid: body.newVmid, storage: body.storage });
        if (body.confirmation !== `RESTORE ${input.newVmid}`) return sendJson(res, 400, { error: `Type RESTORE ${input.newVmid} to confirm this recovery operation.` });
        if (config.demo) {
          const now = Math.floor(Date.now() / 1000);
          const demoBackups = [
            { volid: 'local:backup/vzdump-qemu-101-2026_12_29-02_00_00.vma.zst', vmid: 101, ctime: now - 86400, size: 2147483648, format: 'vma.zst' },
            { volid: 'local:backup/vzdump-lxc-102-2026_12_28-02_00_00.tar.zst', vmid: 102, ctime: now - 2 * 86400, size: 536870912, format: 'tar.zst' },
          ];
          buildRestorePreflight({ ...input, backups: demoBackups, resources: demoOverview().resources, targetStorage: input.storage ? { storage: input.storage, active: 1, content: input.type === 'qemu' ? 'images,backup' : 'rootdir,backup' } : null, storageStatus: { avail: 130 * 1024 ** 3, total: 150 * 1024 ** 3 } });
        } else {
          await getRestorePreflight(input);
        }
        const result = config.demo ? { accepted: true, task: 'demo-restore-task', demo: true, sourceVmid: input.sourceVmid, newVmid: input.newVmid, type: input.type } : await restoreGuestBackup(input);
        recordAudit({ action: 'backup.restore', target: `${node}/${input.type}/${input.sourceVmid} -> ${input.newVmid}`, outcome: config.demo ? 'simulated' : 'accepted', detail: `archive=${input.archive}; new guest ID=${input.newVmid}${config.demo ? '; demo only' : ''}` });
        return sendJson(res, 202, result);
      } catch (error) { recordAudit({ action: 'backup.restore', target: node, outcome: 'rejected', detail: error.message }); return sendJson(res, 400, { error: error.message }); }
    }

    const taskMatch = pathname.match(/^\/api\/nodes\/([a-zA-Z0-9._-]+)\/tasks\/(.+)$/);
    if (taskMatch && req.method === 'GET') {
      try {
        if (config.demo) return sendJson(res, 200, { status: { status: 'stopped', exitstatus: 'OK' }, log: [{ n: 1, t: 'Demo task completed successfully.' }], demo: true });
        return sendJson(res, 200, await getTaskDetails({ node: taskMatch[1], upid: decodeURIComponent(taskMatch[2]) }));
      } catch (error) { return sendJson(res, 400, { error: error.message }); }
    }

    if (pathname === '/api/connection/test' && req.method === 'POST') {
      if (config.demo) return sendJson(res, 200, { connected: true, demo: true, version: '9.x (illustrative)' });
      try { return sendJson(res, 200, await testConnection()); }
      catch (error) { return sendJson(res, 502, { error: error.message, connected: false }); }
    }

    const actionMatch = pathname.match(/^\/api\/resources\/([a-zA-Z0-9._-]+)\/(qemu|lxc)\/(\d+)\/(start|shutdown|reboot|stop)$/);
    if (actionMatch && req.method === 'POST') {
      const [, node, type, vmid, action] = actionMatch;
      if (config.demo) { recordAudit({ action: `guest.${action}`, target: `${node}/${type}/${vmid}`, outcome: 'simulated' }); return sendJson(res, 200, { accepted: true, task: 'demo-task', demo: true }); }
      try {
        const result = await performPowerAction({ node, type, vmid, action });
        recordAudit({ action: `guest.${action}`, target: `${node}/${type}/${vmid}`, outcome: 'accepted' });
        return sendJson(res, 202, result);
      } catch (error) { recordAudit({ action: `guest.${action}`, target: `${node}/${type}/${vmid}`, outcome: 'rejected', detail: error.message }); return sendJson(res, 400, { error: error.message }); }
    }

    return sendJson(res, 404, { error: 'API route not found.' });
  }

  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405, { Allow: 'GET, HEAD' }); return res.end('Method not allowed');
  }
  serveStatic(req, res, pathname);
});

// Node allows 5 minutes for a whole request, too short for a template sent from a phone. Every other request still gets
// that limit, set where it arrives; headers keep Node's own limit of one minute.
server.requestTimeout = 0;

try {
  validateConfig();
} catch (error) {
  console.error(`Configuration error: ${error.message}`);
  process.exit(1);
}


let lastMetricsMinute = '';
const automationTick = oneAtATime(async () => {
  try {
    const now = new Date();
    const notify = event => {
      recordAudit({ action: event.type === 'scheduled-backup-failed' ? 'automation.backup.failed' : 'automation.backup.accepted', target: `${event.node || 'unknown'}/${event.vmid || ''}`, outcome: event.type === 'scheduled-backup-failed' ? 'failed' : (event.demo ? 'simulated' : 'accepted'), detail: event.policy || '' });
      return config.webhookUrl ? sendWebhook(config.webhookUrl, event, fetch, { format: config.webhookFormat, telegramChatId: config.telegramChatId }).catch(error => console.warn(`NEXUS webhook: ${error.message}`)) : Promise.resolve();
    };
    await runDueBackupPolicies({ now, demo: config.demo, runBackup: runNodeBackup, notify });
    if (!config.demo) await checkStartedBackups({ now, getTaskStatus, notify });
    if (config.webhookUrl) {
      await runDueMaintenanceReminders({
        now,
        notify: async event => {
          await sendWebhook(config.webhookUrl, event, fetch, { format: config.webhookFormat, telegramChatId: config.telegramChatId });
          recordAudit({ action: 'automation.maintenance-window.reminder', target: `${event.node}/${event.windowId}`, outcome: 'sent', detail: event.label });
        },
      });
    }
    const minute = `${now.getFullYear()}-${now.getMonth()}-${now.getDate()}-${now.getHours()}-${now.getMinutes()}`;
    if (minute !== lastMetricsMinute) {
      lastMetricsMinute = minute;
      const overview = config.demo ? demoOverview() : await getOverview();
      for (const node of overview.nodes || []) {
        // /nodes carries the same readings when /status failed; an offline node has none, and unknown must not become 0.
        const details = node.details || {};
        const cpuFraction = details.cpu ?? node.cpu ?? null;
        const total = details.memory?.total ?? node.maxmem ?? null;
        const used = details.memory?.used ?? node.mem ?? null;
        const cpu = cpuFraction === null ? null : cpuFraction * 100;
        const memoryPercent = total > 0 && used !== null ? used / total * 100 : null;
        if (cpu !== null || memoryPercent !== null) recordMetric({ node: node.node, cpu, memoryPercent, memoryUsed: used, memoryTotal: total, uptime: details.uptime ?? node.uptime });
        const storageMetrics = (overview.resources || []).filter(item => item.type === 'storage' && (item.node || node.node) === node.node).map(item => {
          const used = Number(item.used ?? item.disk ?? 0);
          const total = Number(item.total ?? item.maxdisk ?? 0);
          return { target: item.storage || 'unknown-storage', value: total > 0 ? used / total * 100 : null, threshold: config.alertStorageThreshold };
        }).filter(item => item.target !== 'unknown-storage');
        await evaluateThresholdAlerts({ node: node.node, cpu, memoryPercent, storageMetrics, cpuThreshold: config.alertCpuThreshold, memoryThreshold: config.alertMemoryThreshold, storageThreshold: config.alertStorageThreshold, webhookUrl: config.webhookUrl, send: (url, ev) => sendWebhook(url, ev, fetch, { format: config.webhookFormat, telegramChatId: config.telegramChatId }) });
      }
    }
  } catch (error) { console.warn(`NEXUS automation tick: ${error.message}`); }
}, 10 * 60_000);

server.on('upgrade', (req, socket, head) => {
  socket.once('error', () => {});
  let url;
  try { url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`); }
  catch {
    socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    return;
  }
  if (!['/api/console/ws', '/api/console/vnc/ws'].includes(url.pathname) || req.method !== 'GET') {
    socket.end('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
    return;
  }
  if (!isAuthenticated(req)) {
    socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
    return;
  }
  if (!req.headers.origin || !sameOrigin(req)) {
    socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    return;
  }
  const sessionId = url.searchParams.get('session') || '';
  if (!/^[a-f0-9]{64}$/.test(sessionId)) {
    socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    return;
  }
  if (url.pathname === '/api/console/vnc/ws') {
    purgeGuestConsoleSessions();
    const session = guestVncSessions.get(sessionId);
    guestVncSessions.delete(sessionId);
    if (!session || session.expiresAt <= Date.now()) { socket.end('HTTP/1.1 410 Gone\r\nConnection: close\r\n\r\n'); return; }
    if (activeGuestVncs.size + activeGuestConsoles.size >= GUEST_CONSOLE_SESSION_LIMIT || [...activeGuestVncs.values(), ...activeGuestConsoles.values()].includes(session.target)) { socket.end('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n'); return; }
    activeGuestVncs.set(sessionId, session.target);
    try {
      proxyGuestVnc({ req, socket, head, session, config, onClose: error => {
        activeGuestVncs.delete(sessionId);
        if (error) recordAudit({ action: 'guest.vnc.connect', target: `${session.node}/${session.type}/${session.vmid}`, outcome: 'failed', detail: error.message });
      } });
    } catch (error) {
      activeGuestVncs.delete(sessionId);
      recordAudit({ action: 'guest.vnc.connect', target: `${session.node}/${session.type}/${session.vmid}`, outcome: 'failed', detail: error.message });
      if (!socket.destroyed) socket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nCache-Control: no-store\r\n\r\n');
    }
    return;
  }
  purgeGuestConsoleSessions();
  const session = guestConsoleSessions.get(sessionId);
  guestConsoleSessions.delete(sessionId); // one-time ticket use; a session cannot be replayed
  if (!session || session.expiresAt <= Date.now()) {
    socket.end('HTTP/1.1 410 Gone\r\nConnection: close\r\n\r\n');
    return;
  }
  if (activeGuestConsoles.size + activeGuestVncs.size >= GUEST_CONSOLE_SESSION_LIMIT || [...activeGuestConsoles.values(), ...activeGuestVncs.values()].includes(session.target)) {
    socket.end('HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\n\r\n');
    return;
  }
  activeGuestConsoles.set(sessionId, session.target);
  try {
    proxyGuestTerminal({
      req,
      socket,
      head,
      session,
      config,
      onClose: error => {
        activeGuestConsoles.delete(sessionId);
        if (error) recordAudit({ action: 'guest.console.connect', target: `${session.node}/${session.type}/${session.vmid}`, outcome: 'failed', detail: error.message });
      },
    });
  } catch (error) {
    activeGuestConsoles.delete(sessionId);
    recordAudit({ action: 'guest.console.connect', target: `${session.node}/${session.type}/${session.vmid}`, outcome: 'failed', detail: error.message });
    if (!socket.destroyed) socket.end('HTTP/1.1 502 Bad Gateway\r\nConnection: close\r\nCache-Control: no-store\r\n\r\n');
  }
});

server.listen(config.port, config.host, () => {
  console.log(`NEXUS Server Manager listening on http://${config.host}:${config.port} (${config.mode} mode)`);
  if (config.demo) console.log('Demo mode: all displayed Proxmox data is simulated; no server actions are sent.');
  automationTick();
});
const automationTimer = setInterval(automationTick, 30000);
automationTimer.unref();

function shutdown() {
  clearInterval(automationTimer);
  server.close(() => process.exit(0));
  server.closeAllConnections?.();
  setTimeout(() => process.exit(1), 5000).unref();
}
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
