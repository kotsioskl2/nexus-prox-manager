import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { averageBuckets } from './samples.js';

const MAX_METRICS = 7500; // one sample a minute: 24 h for five nodes
const MAX_METRIC_FILE_BYTES = 2 * 1024 * 1024; // larger than MAX_METRICS lines, or every sample would rewrite the file
const dataDir = () => process.env.NEXUS_DATA_DIR || '/data';
const policyFile = () => path.join(dataDir(), 'backup-policies.json');
const metricFile = () => path.join(dataDir(), 'metrics.jsonl');
const alertStateFile = () => path.join(dataDir(), 'alert-state.json');
const alertHistoryFile = () => path.join(dataDir(), 'alerts.json');
const maintenanceWindowFile = () => path.join(dataDir(), 'maintenance-windows.json');
const memoryPolicies = [];
const memoryMetrics = [];
let memoryAlertState = {};
const memoryAlerts = [];
const memoryMaintenanceWindows = [];

function ensureDir() { fs.mkdirSync(dataDir(), { recursive: true, mode: 0o700 }); }
function atomicWriteJson(file, data) {
  ensureDir();
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}
function readPolicies() {
  try { const parsed = JSON.parse(fs.readFileSync(policyFile(), 'utf8')); return Array.isArray(parsed) ? parsed : []; }
  catch { return [...memoryPolicies]; }
}
function writePolicies(items) {
  memoryPolicies.splice(0, memoryPolicies.length, ...items);
  try { atomicWriteJson(policyFile(), items); } catch { /* in-memory fallback for demo/read-only runs */ }
}
function safeId(value) { return typeof value === 'string' && /^[a-f0-9-]{36}$/.test(value); }

function readMaintenanceWindows() {
  try { const parsed = JSON.parse(fs.readFileSync(maintenanceWindowFile(), 'utf8')); return Array.isArray(parsed) ? parsed : []; }
  catch { return [...memoryMaintenanceWindows]; }
}
function writeMaintenanceWindows(items) {
  memoryMaintenanceWindows.splice(0, memoryMaintenanceWindows.length, ...items);
  try { atomicWriteJson(maintenanceWindowFile(), items); }
  catch { /* in-memory fallback for demo/read-only runs */ }
}

export function validateMaintenanceWindow(input, now = Date.now()) {
  if (!input || typeof input !== 'object') throw new Error('A maintenance window object is required.');
  const node = String(input.node || '');
  if (!/^[a-zA-Z0-9._-]{1,64}$/.test(node)) throw new Error('Invalid Proxmox node name.');
  const label = String(input.label || '').trim().slice(0, 64);
  if (!label) throw new Error('Maintenance window name cannot be empty.');
  const start = Date.parse(input.startAt || '');
  if (!Number.isFinite(start)) throw new Error('Choose a valid maintenance date and time.');
  if (start < now - 5 * 60_000 || start > now + 366 * 24 * 60 * 60_000) throw new Error('Maintenance start must be within the next 12 months.');
  const durationMinutes = Number(input.durationMinutes ?? 60);
  if (!Number.isInteger(durationMinutes) || durationMinutes < 15 || durationMinutes > 1440) throw new Error('Duration must be between 15 minutes and 24 hours.');
  const notes = String(input.notes || '').trim().slice(0, 300);
  return { node, label, startAt: new Date(start).toISOString(), durationMinutes, notes };
}

export function listMaintenanceWindows() {
  return readMaintenanceWindows().sort((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt));
}

export function createMaintenanceWindow(input, now = Date.now()) {
  const clean = validateMaintenanceWindow(input, now);
  const items = readMaintenanceWindows();
  const window = { id: crypto.randomUUID(), ...clean, status: 'scheduled', createdAt: new Date(now).toISOString(), reminderSentAt: null };
  items.push(window);
  writeMaintenanceWindows(items);
  return window;
}

export function updateMaintenanceWindow(id, patch = {}) {
  if (!safeId(id)) throw new Error('Invalid maintenance window ID.');
  const items = readMaintenanceWindows();
  const index = items.findIndex(item => item.id === id);
  if (index < 0) throw new Error('Maintenance window not found.');
  const status = String(patch.status || '');
  if (!['scheduled', 'completed', 'cancelled'].includes(status)) throw new Error('Status must be scheduled, completed or cancelled.');
  items[index] = { ...items[index], status, ...(status === 'scheduled' ? { reminderSentAt: null } : {}) };
  writeMaintenanceWindows(items);
  return items[index];
}

export function deleteMaintenanceWindow(id) {
  if (!safeId(id)) throw new Error('Invalid maintenance window ID.');
  const items = readMaintenanceWindows();
  const next = items.filter(item => item.id !== id);
  if (next.length === items.length) throw new Error('Maintenance window not found.');
  writeMaintenanceWindows(next);
  return true;
}

export async function runDueMaintenanceReminders({ now = new Date(), leadMinutes = 30, notify = async () => {} } = {}) {
  const items = readMaintenanceWindows();
  const results = [];
  let changed = false;
  for (const window of items) {
    if (window.status !== 'scheduled' || window.reminderSentAt) continue;
    const delta = Date.parse(window.startAt) - now.getTime();
    const insideWindow = delta <= leadMinutes * 60_000 && delta >= -window.durationMinutes * 60_000;
    if (!insideWindow) continue;
    const event = {
      type: 'maintenance-window-upcoming',
      windowId: window.id,
      label: window.label,
      node: window.node,
      startAt: window.startAt,
      durationMinutes: window.durationMinutes,
      notes: window.notes,
      lateReminder: delta < 0,
      at: now.toISOString(),
    };
    try {
      await notify(event);
      window.reminderSentAt = now.toISOString();
      changed = true;
      results.push({ id: window.id, sent: true, late: delta < 0 });
    } catch (error) {
      results.push({ id: window.id, sent: false, error: String(error.message || error).slice(0, 180) });
    }
  }
  if (changed) writeMaintenanceWindows(items);
  return results;
}

export function validateBackupPolicy(input) {
  if (!input || typeof input !== 'object') throw new Error('A backup policy object is required.');
  const node = String(input.node || '');
  if (!/^[a-zA-Z0-9._-]{1,64}$/.test(node)) throw new Error('Invalid Proxmox node name.');
  const vmid = Number(input.vmid);
  if (!Number.isInteger(vmid) || vmid < 100 || vmid > 999999999) throw new Error('Guest ID must be an integer of at least 100.');
  const storage = String(input.storage || '');
  if (!/^[a-zA-Z0-9._-]{1,64}$/.test(storage)) throw new Error('Invalid backup storage identifier.');
  const mode = input.mode || 'snapshot';
  if (!['snapshot', 'suspend', 'stop'].includes(mode)) throw new Error('Invalid backup mode.');
  if (mode === 'stop' && input.allowStopMode !== true) throw new Error('Stop-mode scheduled backups require explicit allowStopMode=true.');
  const time = String(input.time || '');
  if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) throw new Error('Schedule time must use HH:MM (24-hour clock).');
  const days = [...new Set((Array.isArray(input.days) ? input.days : []).map(Number))].sort();
  if (!days.length || days.some(day => !Number.isInteger(day) || day < 0 || day > 6)) throw new Error('Choose at least one weekday (0=Sunday through 6=Saturday).');
  const type = input.type === undefined || input.type === null || input.type === ''
    ? 'qemu'
    : String(input.type);
  if (!['qemu', 'lxc'].includes(type)) throw new Error('Guest type must be qemu or lxc.');
  const label = String(input.label || `Guest ${vmid}`).trim().slice(0, 64);
  if (!label) throw new Error('Policy label cannot be empty.');
  return { node, type, vmid, storage, mode, ...(mode === 'stop' ? { allowStopMode: true } : {}), time, days, label, enabled: input.enabled !== false };
}
export function listBackupPolicies() { return readPolicies(); }
export function createBackupPolicy(input) {
  const clean = validateBackupPolicy(input);
  const items = readPolicies();
  const policy = { id: crypto.randomUUID(), ...clean, createdAt: new Date().toISOString(), lastRunKey: null, lastRunAt: null, lastResult: null };
  items.push(policy); writePolicies(items); return policy;
}
export function deleteBackupPolicy(id) {
  if (!safeId(id)) throw new Error('Invalid backup policy ID.');
  const items = readPolicies(); const next = items.filter(item => item.id !== id);
  if (next.length === items.length) throw new Error('Backup policy not found.');
  writePolicies(next); return true;
}
export function updateBackupPolicy(id, patch) {
  if (!safeId(id)) throw new Error('Invalid backup policy ID.');
  const items = readPolicies(); const index = items.findIndex(item => item.id === id);
  if (index < 0) throw new Error('Backup policy not found.');
  const clean = validateBackupPolicy({ ...items[index], ...patch });
  items[index] = { ...items[index], ...clean, id, lastRunKey: items[index].lastRunKey, lastRunAt: items[index].lastRunAt, lastResult: items[index].lastResult };
  writePolicies(items); return items[index];
}
export function recordMetric({ at = new Date().toISOString(), node, cpu, memoryPercent, memoryUsed, memoryTotal, uptime }) {
  const sample = { at, node: String(node || '').slice(0, 64), cpu: reading(cpu, 100), memoryPercent: reading(memoryPercent, 100), memoryUsed: reading(memoryUsed), memoryTotal: reading(memoryTotal), uptime: reading(uptime) };
  memoryMetrics.push(sample); if (memoryMetrics.length > MAX_METRICS) memoryMetrics.shift();
  try {
    ensureDir();
    const file = metricFile();
    fs.appendFileSync(file, `${JSON.stringify(sample)}\n`, { mode: 0o600 });
    if (fs.statSync(file).size > MAX_METRIC_FILE_BYTES) {
      const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).slice(-MAX_METRICS);
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, `${lines.join('\n')}\n`, { mode: 0o600 });
      fs.renameSync(tmp, file);
    }
  } catch { /* optional persistence */ }
  return sample;
}
function finite(value) { const n = Number(value); return Number.isFinite(n) && n >= 0 ? n : 0; }
function clamp(value) { return Math.max(0, Math.min(100, finite(value))); }
/** A measured value within 0–max, or null when it is missing: no reading is not the same as 0. */
function reading(value, max = Infinity) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return null;
  return Math.max(0, Math.min(max, Number(value)));
}
/**
 * Runs one job at a time. A job that hangs blocks the next ones for `maxMs` at most, so a single stuck
 * request can never stop every later backup and alert.
 */
export function oneAtATime(job, maxMs, clock = Date.now) {
  let startedAt = null;
  return async () => {
    const now = clock();
    if (startedAt !== null && now - startedAt < maxMs) return;
    if (startedAt !== null) console.warn('NEXUS automation: the last check never finished. Starting a new one.');
    startedAt = now;
    try { await job(); } finally { if (startedAt === now) startedAt = null; }
  };
}

/** Metrics for the requested hours, averaged per node so that at most `limit` samples still cover the whole period. */
export function listMetrics({ hours = 24, limit = 500 } = {}) {
  const cutoff = Date.now() - Math.max(1, Math.min(168, Number(hours) || 24)) * 3600000;
  const max = Math.max(1, Math.min(2000, Number(limit) || 500));
  let disk = [];
  try {
    const file = metricFile();
    for (const line of fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)) {
      try { disk.push(JSON.parse(line)); } catch { /* skip corrupt line */ }
    }
  } catch { /* no persisted samples yet */ }
  const all = [...disk, ...memoryMetrics]; const seen = new Set();
  const recent = all.filter(item => { const key = `${item.at}|${item.node}`; if (seen.has(key)) return false; seen.add(key); return Date.parse(item.at) >= cutoff; });
  const byNode = Map.groupBy(recent.map(({ at, ...item }) => ({ time: Date.parse(at), ...item })).sort((a, b) => a.time - b.time), item => item.node);
  return [...byNode].flatMap(([node, items]) => averageBuckets(items, Math.max(1, Math.floor(max / byNode.size)))
    .map(({ time, ...item }) => ({ at: new Date(time).toISOString(), ...item, node })))
    .sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}
function readAlertState() {
  try {
    const parsed = JSON.parse(fs.readFileSync(alertStateFile(), 'utf8'));
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
  } catch { /* fallback to in-memory copy */ }
  return { ...memoryAlertState };
}
function writeAlertState(state) {
  memoryAlertState = { ...state };
  try { atomicWriteJson(alertStateFile(), state); } catch { /* keep memoryAlertState to avoid duplicate alert storms */ }
}
function readAlertHistory() {
  try { const parsed = JSON.parse(fs.readFileSync(alertHistoryFile(), 'utf8')); return Array.isArray(parsed) ? parsed : []; }
  catch { return [...memoryAlerts]; }
}
/** Keeps the newest 500, and older ones that are still going on. */
function writeAlertHistory(alerts) {
  const kept = alerts.filter((item, i) => i >= alerts.length - 500 || !item.resolvedAt);
  memoryAlerts.splice(0, memoryAlerts.length, ...kept);
  try { atomicWriteJson(alertHistoryFile(), kept); } catch { /* in-memory fallback for demo/read-only runs */ }
}
/** The newest alerts, plus every older one that is still going on. */
export function listAlerts(limit = 100) {
  const max = Math.max(1, Math.min(500, Number(limit) || 100));
  const disk = readAlertHistory();
  const seen = new Set();
  return [...disk, ...memoryAlerts].filter(item => {
    if (!item?.id || seen.has(item.id)) return false;
    seen.add(item.id); return true;
  }).sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).filter((item, i) => i < max || !item.resolvedAt);
}
export function acknowledgeAlert(id, at = new Date().toISOString()) {
  if (!safeId(id)) throw new Error('Invalid alert ID.');
  const alerts = readAlertHistory();
  const index = alerts.findIndex(item => item.id === id);
  if (index < 0) throw new Error('Alert not found.');
  if (!alerts[index].acknowledgedAt) alerts[index] = { ...alerts[index], acknowledgedAt: at };
  writeAlertHistory(alerts);
  return alerts[index];
}
export function detectWebhookFormat(url, configuredFormat = 'auto') {
  const explicit = String(configuredFormat || 'auto').toLowerCase();
  if (explicit !== 'auto') return explicit;
  try {
    const host = new URL(url).hostname.toLowerCase();
    if (host === 'discord.com' || host.endsWith('.discord.com') || host === 'discordapp.com') return 'discord';
    if (host === 'ntfy.sh' || host.startsWith('ntfy.')) return 'ntfy';
    if (host === 'api.telegram.org') return 'telegram';
  } catch { /* fallback */ }
  return 'generic';
}

function escapeHtmlBasic(value) {
  return String(value ?? '').replace(/[&<>]/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[ch]));
}

function headerSafe(value) {
  return String(value ?? '').replace(/[\r\n]+/g, ' ').replace(/[^\x20-\x7E]/g, '').trim().slice(0, 120) || 'NEXUS Notification';
}

export function formatWebhookMessage(event = {}) {
  const type = String(event.type || 'notification');
  const titleMap = {
    'threshold-exceeded': `NEXUS Alert: ${String(event.metric || '').toUpperCase()} threshold exceeded`,
    'threshold-resolved': `NEXUS Resolved: ${String(event.metric || '').toUpperCase()} back to normal`,
    'scheduled-backup-accepted': `NEXUS Backup started: ${event.policy || `Guest ${event.vmid || ''}`}`,
    'scheduled-backup-failed': `NEXUS Backup failed: ${event.policy || `Guest ${event.vmid || ''}`}`,
    'maintenance-reminder': `NEXUS Maintenance reminder: ${event.label || event.node || ''}`,
    'maintenance-window-upcoming': `NEXUS Maintenance reminder: ${event.label || event.node || ''}`,
    'webhook-test': 'NEXUS Test Notification',
  };
  const title = titleMap[type] || `NEXUS Notification (${type})`;
  const lines = [];
  if (event.node) lines.push(`Node: ${event.node}`);
  if (event.target) lines.push(`Target: ${event.target}`);
  if (event.vmid !== undefined) lines.push(`Guest ID: ${event.vmid}`);
  if (event.storage) lines.push(`Storage: ${event.storage}`);
  if (event.startAt) lines.push(`Starts: ${event.startAt}`);
  if (event.durationMinutes !== undefined) lines.push(`Duration: ${event.durationMinutes} min`);
  if (event.lateReminder) lines.push('Status: Window already started (late reminder)');
  if (event.notes) lines.push(`Notes: ${event.notes}`);
  if (event.value !== undefined && event.threshold !== undefined) lines.push(`Value: ${event.value}% (threshold ${event.threshold}%)`);
  if (event.severity) lines.push(`Severity: ${String(event.severity).toUpperCase()}`);
  if (event.error) lines.push(`Error: ${event.error}`);
  if (event.message) lines.push(String(event.message));
  const body = lines.length ? lines.join('\n') : JSON.stringify(event);
  return { title, body, isError: type.includes('exceeded') || type.includes('failed'), isResolved: type.includes('resolved') };
}

export function buildWebhookRequest(url, event, { format = 'auto', telegramChatId = '' } = {}) {
  const resolved = detectWebhookFormat(url, format);
  const { title, body, isError, isResolved } = formatWebhookMessage(event);
  if (resolved === 'discord') {
    const color = isError ? 0xf43f5e : isResolved ? 0x10b981 : 0x22d3ee;
    return {
      format: 'discord',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        username: 'NEXUS',
        embeds: [{ title, description: body, color, timestamp: event.at || new Date().toISOString() }],
      }),
    };
  }
  if (resolved === 'ntfy') {
    return {
      format: 'ntfy',
      headers: {
        'content-type': 'text/plain; charset=utf-8',
        Title: headerSafe(title),
        Priority: isError ? 'high' : 'default',
        Tags: isError ? 'warning' : isResolved ? 'white_check_mark' : 'bell',
      },
      body,
    };
  }
  if (resolved === 'telegram') {
    return {
      format: 'telegram',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        chat_id: telegramChatId,
        parse_mode: 'HTML',
        text: `<b>${escapeHtmlBasic(title)}</b>\n${escapeHtmlBasic(body)}`,
      }),
    };
  }
  return {
    format: 'generic',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ source: 'NEXUS', ...event }),
  };
}

export async function sendWebhook(url, event, fetchImpl = fetch, options = {}) {
  if (!url) return { sent: false, reason: 'Webhook URL is not configured.' };
  let parsed; try { parsed = new URL(url); } catch { throw new Error('Webhook URL is invalid.'); }
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) throw new Error('Webhook URL must use HTTPS and must not contain embedded credentials.');
  const req = buildWebhookRequest(url, event, {
    format: options.format || process.env.NEXUS_WEBHOOK_FORMAT || 'auto',
    telegramChatId: options.telegramChatId || process.env.NEXUS_TELEGRAM_CHAT_ID || '',
  });
  const response = await fetchImpl(parsed, { method: 'POST', headers: req.headers, body: req.body, redirect: 'error', signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error(`Webhook returned HTTP ${response.status}.`);
  return { sent: true, format: req.format };
}
export async function evaluateThresholdAlerts({ node, cpu, memoryPercent, cpuThreshold = 90, memoryThreshold = 90, storageMetrics = [], storageThreshold = 90, webhookUrl = '', send = sendWebhook }) {
  const state = readAlertState(); const events = [];
  const checks = [
    { metric: 'cpu', value: reading(cpu, 100), threshold: clamp(cpuThreshold), target: '' },
    { metric: 'memory', value: reading(memoryPercent, 100), threshold: clamp(memoryThreshold), target: '' },
  ];
  for (const item of Array.isArray(storageMetrics) ? storageMetrics : []) {
    const target = String(item?.target || '').trim().slice(0, 96);
    if (target) checks.push({ metric: 'storage', value: reading(item.value, 100), threshold: clamp(item.threshold ?? storageThreshold), target });
  }
  for (const check of checks) {
    const { metric, value, threshold, target } = check;
    if (value === null) continue; // no reading: neither raise nor resolve an alert
    const key = target ? `${node}:${metric}:${target}` : `${node}:${metric}`;
    const above = value >= threshold; const wasAbove = Boolean(state[key]);
    if (above && !wasAbove) {
      const event = { id: crypto.randomUUID(), type: 'threshold-exceeded', node, metric, ...(target ? { target } : {}), value, threshold, severity: value >= 95 ? 'critical' : 'warning', at: new Date().toISOString(), acknowledgedAt: null, resolvedAt: null };
      events.push(event);
      const history = readAlertHistory();
      history.push(event);
      writeAlertHistory(history);
      if (webhookUrl) await send(webhookUrl, { ...event, acknowledgedAt: undefined }).catch(err => console.warn(`NEXUS webhook: ${err.message}`));
    } else if (!above && wasAbove) {
      const history = readAlertHistory();
      const active = [...history].reverse().find(item => item.node === node && item.metric === metric && String(item.target || '') === target && !item.resolvedAt);
      if (active) {
        const index = history.findIndex(item => item.id === active.id);
        if (index >= 0) {
          history[index] = { ...history[index], resolvedAt: new Date().toISOString(), resolvedValue: value };
          writeAlertHistory(history);
          if (webhookUrl) await send(webhookUrl, { type: 'threshold-resolved', node, metric, ...(target ? { target } : {}), value, threshold, alertId: active.id, at: history[index].resolvedAt }).catch(err => console.warn(`NEXUS webhook: ${err.message}`));
        }
      }
    }
    state[key] = above;
  }
  writeAlertState(state); return events;
}

/** When a policy runs on the day of `now`. In spring the clocks skip an hour: a time in it moves forward with them instead of never coming. */
function scheduledFor(policy, now) {
  const [hours, minutes] = policy.time.split(':').map(Number);
  return new Date(now.getFullYear(), now.getMonth(), now.getDate(), hours, minutes);
}
/** Reads the file again before saving, so a change made on the page while Proxmox was answering is kept. */
function recordRun(id, run) {
  const items = readPolicies(); const policy = items.find(item => item.id === id);
  if (policy) { Object.assign(policy, run); writePolicies(items); }
}

export async function runDueBackupPolicies({ now = new Date(), runBackup, demo = false, notify = async () => {} } = {}) {
  const day = now.getDay(); const minute = date => Math.floor(date.getTime() / 60_000);
  const runKey = `${now.getFullYear()}-${String(now.getMonth()+1).padStart(2,'0')}-${String(now.getDate()).padStart(2,'0')} ${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  const results = [];
  for (const policy of readPolicies()) {
    if (!policy.enabled || !policy.days.includes(day) || minute(scheduledFor(policy, now)) !== minute(now) || policy.lastRunKey === runKey) continue;
    recordRun(policy.id, { lastRunKey: runKey, lastRunAt: now.toISOString(), lastResult: 'running', lastTask: null, lastOutcome: null });
    try {
      const result = demo ? { accepted: true, demo: true } : await runBackup({ node: policy.node, vmid: policy.vmid, storage: policy.storage, mode: policy.mode, compress: 'zstd' });
      const lastResult = demo ? 'simulated' : 'accepted';
      recordRun(policy.id, { lastResult, lastTask: result?.task || null });
      results.push({ id: policy.id, status: lastResult, result });
      try { await notify({ type: 'scheduled-backup-accepted', policy: policy.label, node: policy.node, vmid: policy.vmid, storage: policy.storage, demo }); }
      catch (notifyErr) { console.warn(`NEXUS backup notify: ${notifyErr.message}`); }
    } catch (error) {
      const lastResult = `failed: ${String(error.message || error).slice(0, 180)}`;
      recordRun(policy.id, { lastResult });
      results.push({ id: policy.id, status: 'failed', error: lastResult });
      try { await notify({ type: 'scheduled-backup-failed', policy: policy.label, node: policy.node, vmid: policy.vmid, error: lastResult, demo: false }); }
      catch (notifyErr) { console.warn(`NEXUS backup notify: ${notifyErr.message}`); }
    }
  }
  return results;
}

const MAX_BACKUP_MS = 48 * 3_600_000; // stop asking about a task that Proxmox no longer knows
const finishedTasks = new Set(); // report each failure once, even if the data folder can't be written

/** "accepted" only means that a backup started. Ask Proxmox how it ended, keep the answer, and report a failure. */
export async function checkStartedBackups({ now = new Date(), getTaskStatus, notify = async () => {} } = {}) {
  const started = readPolicies().filter(policy => policy.lastResult === 'accepted' && policy.lastTask && !policy.lastOutcome && !finishedTasks.has(policy.lastTask) && now - Date.parse(policy.lastRunAt) < MAX_BACKUP_MS);
  await Promise.all(started.map(async policy => {
    const task = await getTaskStatus({ node: policy.node, upid: policy.lastTask }).catch(() => null); // asked again on the next tick
    if (!task?.exitstatus) return;
    const lastOutcome = String(task.exitstatus).slice(0, 180);
    finishedTasks.add(policy.lastTask);
    recordRun(policy.id, { lastOutcome });
    if (lastOutcome === 'OK' || lastOutcome.startsWith('WARNINGS')) return;
    try { await notify({ type: 'scheduled-backup-failed', policy: policy.label, node: policy.node, vmid: policy.vmid, storage: policy.storage, error: lastOutcome, demo: false }); }
    catch (notifyErr) { console.warn(`NEXUS backup notify: ${notifyErr.message}`); }
  }));
}
