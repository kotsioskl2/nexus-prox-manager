import fs from 'node:fs';
import https from 'node:https';
import { config } from './config.js';
import { connectionError } from './net.js';

const MAX_DATASTORES = 25;
const MAX_SNAPSHOTS_PER_STORE = 250;
const MAX_TASKS = 60;
// PBS names scheduled verification "verificationjob" and GC "garbage_collection".
const BACKUP_TASK_TYPE = /verif|backup|restore|prune|garbage|gc|sync/i;

function pbsRequest(path, { includeEnvelope = false } = {}) {
  return new Promise((resolve, reject) => {
    const target = new URL(`/api2/json${path}`, config.pbsUrl);
    const headers = {
      Authorization: `PBSAPIToken=${config.pbsTokenId}:${config.pbsTokenSecret}`,
      Accept: 'application/json',
    };
    const options = {
      method: 'GET',
      headers,
      timeout: config.requestTimeoutMs,
      ...(config.pbsCaFile ? { ca: fs.readFileSync(config.pbsCaFile) } : {}),
    };
    const request = https.request(target, options, response => {
      let raw = '';
      response.setEncoding('utf8');
      response.on('error', error => reject(connectionError(error, 'Proxmox Backup Server')));
      response.on('data', chunk => {
        raw += chunk;
        if (Buffer.byteLength(raw) > 5 * 1024 * 1024) request.destroy(new Error('PBS API response exceeded the 5 MB safety limit.'));
      });
      response.on('end', () => {
        let parsed;
        try { parsed = raw ? JSON.parse(raw) : {}; }
        catch {
          // PBS sends its own errors ("permission check failed") as plain text; markup comes from a proxy in between.
          const reason = (response.statusCode || 500) >= 400 && !raw.trim().startsWith('<') ? raw.trim().slice(0, 300) : '';
          return reject(new Error(reason ? `PBS API error: ${reason}` : `PBS returned non-JSON data (HTTP ${response.statusCode}).`));
        }
        if ((response.statusCode || 500) < 200 || (response.statusCode || 500) >= 300) {
          return reject(new Error(`PBS API error: ${parsed?.message || `HTTP ${response.statusCode}`}`));
        }
        resolve(includeEnvelope ? { data: parsed.data, total: parsed.total, active: parsed.active } : parsed.data);
      });
    });
    request.on('timeout', () => request.destroy(new Error('Timed out connecting to Proxmox Backup Server.')));
    request.on('error', error => reject(connectionError(error, 'Proxmox Backup Server')));
    request.end();
  });
}

function safeStore(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(value)) throw new Error('PBS returned an invalid datastore identifier.');
  return encodeURIComponent(value);
}

function asArray(value) {
  if (Array.isArray(value)) return value;
  if (Array.isArray(value?.data)) return value.data;
  return [];
}

async function mapWithConcurrency(items, limit, mapper) {
  const results = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const index = next++;
      if (index >= items.length) return;
      results[index] = await mapper(items[index], index);
    }
  });
  await Promise.all(workers);
  return results;
}

function finite(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function normalizeVerification(value) {
  const state = String(value?.state || '').toLowerCase();
  if (state === 'ok' || state === 'verified') return { state: 'verified', rawState: state, upid: String(value?.upid || '') };
  if (/fail|error|bad|corrupt/i.test(state)) return { state: 'failed', rawState: state, upid: String(value?.upid || '') };
  return { state: 'unverified', rawState: '', upid: '' };
}

export function normalizePbsInventory({ version, nodeStatus, datastores, datastoreDetails = [], verifyJobs, tasks, errors = {} }) {
  const detailByStore = new Map(datastoreDetails.map(item => [item.store, item]));
  const normalizedDatastores = asArray(datastores).slice(0, MAX_DATASTORES).map(item => {
    const store = String(item?.store || item?.name || '');
    const detail = detailByStore.get(store) || {};
    const status = detail.status || {};
    const total = finite(status.total);
    const used = finite(status.used);
    const avail = finite(status.avail);
    const summary = {
      store,
      path: String(item?.path || ''),
      comment: String(item?.comment || ''),
      total,
      used: used === null || total === null ? used : Math.max(0, Math.min(total, used)),
      avail: avail === null || total === null ? avail : Math.max(0, Math.min(total, avail)),
      deduplicationFactor: finite(status['deduplication-factor'] ?? status.deduplication_factor),
      gcLastRun: finite(status['gc-status']?.['last-run'] ?? status.gc_status?.last_run),
      gcDuration: finite(status['gc-status']?.duration ?? status.gc_status?.duration),
      errors: detail.error ? String(detail.error) : null,
    };
    summary.usagePercent = summary.total > 0 && summary.used !== null ? Math.max(0, Math.min(100, summary.used / summary.total * 100)) : null;
    return summary;
  }).filter(item => item.store);

  const snapshots = datastoreDetails.flatMap(item => asArray(item.snapshots).map(snapshot => {
    const verification = normalizeVerification(snapshot?.verification);
    return {
      store: String(item.store || ''),
      backupType: String(snapshot?.['backup-type'] || snapshot?.backup_type || ''),
      backupId: String(snapshot?.['backup-id'] || snapshot?.backup_id || ''),
      backupTime: finite(snapshot?.['backup-time'] ?? snapshot?.backup_time),
      size: finite(snapshot?.size),
      owner: String(snapshot?.owner || ''),
      protected: snapshot?.protected === true || snapshot?.protected === 1,
      verification,
    };
  })).sort((a, b) => (b.backupTime || 0) - (a.backupTime || 0)).slice(0, MAX_SNAPSHOTS_PER_STORE * MAX_DATASTORES);

  const jobs = asArray(verifyJobs).map(job => ({
    id: String(job?.id || ''),
    store: String(job?.store || ''),
    schedule: String(job?.schedule || ''),
    namespace: String(job?.ns || ''),
    comment: String(job?.comment || ''),
    ignoreVerified: job?.['ignore-verified'] === true || job?.['ignore-verified'] === 1 || job?.ignore_verified === true,
    outdatedAfterDays: finite(job?.['outdated-after'] ?? job?.outdated_after),
  })).filter(job => job.id || job.store).slice(0, 100);

  const recentTasks = asArray(tasks).filter(task => BACKUP_TASK_TYPE.test(String(task?.worker_type || task?.type || ''))).map(task => ({
    type: String(task?.worker_type || task?.type || 'task'),
    id: String(task?.worker_id || task?.id || ''),
    status: String(task?.status || (task?.endtime ? 'finished' : 'running')),
    startTime: finite(task?.starttime),
    endTime: finite(task?.endtime),
    user: String(task?.user || ''),
    upid: String(task?.upid || ''),
  })).sort((a, b) => (b.startTime || 0) - (a.startTime || 0)).slice(0, MAX_TASKS);

  const verified = snapshots.filter(item => item.verification.state === 'verified').length;
  const failed = snapshots.filter(item => item.verification.state === 'failed').length;
  const unverified = snapshots.filter(item => item.verification.state === 'unverified').length;
  // Group by guest identity across datastores. This is a freshness view, not a
  // claim that a guest is covered by its configured backup policy.
  const latestByGuest = new Map();
  for (const snapshot of snapshots) {
    if (!['vm', 'ct'].includes(snapshot.backupType) || !snapshot.backupId || snapshot.backupTime === null) continue;
    const key = `${snapshot.backupType}/${snapshot.backupId}`;
    const current = latestByGuest.get(key);
    if (!current || snapshot.backupTime > current.backupTime) latestByGuest.set(key, snapshot);
  }
  const nowSeconds = Math.floor(Date.now() / 1000);
  const latestBackups = [...latestByGuest.values()].map(snapshot => {
    const ageSeconds = Math.max(0, nowSeconds - snapshot.backupTime);
    return {
      backupType: snapshot.backupType,
      backupId: snapshot.backupId,
      store: snapshot.store,
      backupTime: snapshot.backupTime,
      ageSeconds,
      verification: snapshot.verification,
      protected: snapshot.protected,
      freshness: ageSeconds < 86400 ? 'under-24h' : ageSeconds < 259200 ? '24-to-72h' : 'over-72h',
    };
  }).sort((a, b) => b.backupTime - a.backupTime).slice(0, 100);
  return {
    configured: true,
    readOnly: true,
    version: String(version?.version || version?.release || ''),
    node: {
      uptime: finite(nodeStatus?.uptime),
      loadavg: Array.isArray(nodeStatus?.loadavg) ? nodeStatus.loadavg.slice(0, 3).map(value => finite(value)) : [],
    },
    datastores: normalizedDatastores,
    snapshots,
    verifyJobs: jobs,
    tasks: recentTasks,
    summary: { datastoreCount: normalizedDatastores.length, snapshotCount: snapshots.length, verified, unverified, failed, guestCount: latestBackups.length, olderThan24h: latestBackups.filter(item => item.ageSeconds >= 86400).length, olderThan72h: latestBackups.filter(item => item.ageSeconds >= 259200).length },
    latestBackups,
    errors: {
      version: errors.version || null,
      nodeStatus: errors.nodeStatus || null,
      datastores: errors.datastores || null,
      verifyJobs: errors.verifyJobs || null,
      tasks: errors.tasks || null,
      datastoreDetails: Object.fromEntries(Object.entries(errors.datastoreDetails || {}).map(([key, value]) => [key, String(value)])),
    },
    fetchedAt: new Date().toISOString(),
  };
}

export async function getPbsInventory() {
  const read = async path => {
    try { return await pbsRequest(path); }
    catch (error) { return { _error: error.message }; }
  };
  const [version, nodeStatus, datastoresResponse, verifyJobsResponse, tasksResponse] = await Promise.all([
    read('/version'),
    read('/nodes/localhost/status'),
    read('/config/datastore'),
    read('/config/verify'),
    read('/nodes/localhost/tasks?limit=100&start=0'),
  ]);
  // PBS answered nothing at all (offline, wrong token): say so instead of returning an inventory that looks empty.
  if ([version, nodeStatus, datastoresResponse, verifyJobsResponse, tasksResponse].every(reply => reply?._error)) {
    throw new Error(version._error);
  }
  const datastores = asArray(datastoresResponse);
  const errors = {
    version: version?._error,
    nodeStatus: nodeStatus?._error,
    datastores: datastoresResponse?._error,
    verifyJobs: verifyJobsResponse?._error,
    tasks: tasksResponse?._error,
    datastoreDetails: {},
  };
  const details = await mapWithConcurrency(datastores.slice(0, MAX_DATASTORES), 4, async item => {
    const store = String(item?.store || item?.name || '');
    let encoded;
    try { encoded = safeStore(store); }
    catch (error) { errors.datastoreDetails[store || '(unknown)'] = error.message; return { store, snapshots: [], error: error.message }; }
    const [status, snapshots] = await Promise.all([
      read(`/admin/datastore/${encoded}/status`),
      read(`/admin/datastore/${encoded}/snapshots`),
    ]);
    const detailError = [...new Set([status?._error, snapshots?._error].filter(Boolean))].join(' · ');
    if (detailError) errors.datastoreDetails[store] = detailError;
    return {
      store,
      status: status?._error ? {} : (status || {}),
      snapshots: snapshots?._error ? [] : asArray(snapshots)
        .slice()
        .sort((a, b) => (b?.['backup-time'] ?? b?.backup_time ?? 0) - (a?.['backup-time'] ?? a?.backup_time ?? 0))
        .slice(0, MAX_SNAPSHOTS_PER_STORE),
      error: detailError,
    };
  });
  return normalizePbsInventory({
    version: version?._error ? null : version,
    nodeStatus: nodeStatus?._error ? null : nodeStatus,
    datastores,
    datastoreDetails: details,
    verifyJobs: verifyJobsResponse?._error ? [] : asArray(verifyJobsResponse),
    tasks: tasksResponse?._error ? [] : asArray(tasksResponse),
    errors,
  });
}


export function normalizePbsTaskDetail(upid, statusResponse, logResponse, errors = {}) {
  const log = logResponse && typeof logResponse === 'object' ? logResponse : {};
  const rawLines = Array.isArray(log.data) ? log.data : (Array.isArray(log) ? log : []);
  return {
    upid: String(upid),
    status: String(statusResponse?.status || 'unknown'),
    exitStatus: String(statusResponse?.exitstatus || ''),
    startTime: finite(statusResponse?.starttime),
    endTime: finite(statusResponse?.endtime),
    active: Boolean(log.active),
    totalLines: finite(log.total) ?? rawLines.length,
    lines: rawLines.slice(-200).map(line => ({
      number: finite(line?.n),
      text: String(line?.t ?? line?.text ?? '').slice(0, 1000),
    })),
    errors: { status: errors.status || null, log: errors.log || null },
    readOnly: true,
    fetchedAt: new Date().toISOString(),
  };
}

export async function getPbsTaskDetail(upid) {
  const value = String(upid || '');
  // PBS writes a ":" inside a job's name as "\x3a".
  if (!/^UPID:[A-Za-z0-9._:@!+~\\-]+:$/.test(value) || value.includes('..')) {
    throw new Error('Invalid PBS task identifier.');
  }
  const encoded = encodeURIComponent(value);
  const read = async (path, opts) => {
    try { return await pbsRequest(path, opts); }
    catch (error) { return { _error: error.message }; }
  };
  const [status, log] = await Promise.all([
    read(`/nodes/localhost/tasks/${encoded}/status`),
    read(`/nodes/localhost/tasks/${encoded}/log?start=0&limit=200`, { includeEnvelope: true }),
  ]);
  let finalLog = log;
  const total = !log?._error ? finite(log?.total ?? log?.data?.total) : null;
  const active = Boolean(log?.active ?? log?.data?.active);
  if (total !== null && total > 200) {
    const tailStart = Math.max(0, total - 200);
    const tailLog = await read(`/nodes/localhost/tasks/${encoded}/log?start=${tailStart}&limit=200`, { includeEnvelope: true });
    if (!tailLog?._error) {
      finalLog = {
        data: Array.isArray(tailLog?.data) ? tailLog.data : (tailLog?.data?.data || []),
        total: finite(tailLog?.total ?? tailLog?.data?.total) ?? total,
        active: Boolean(tailLog?.active ?? tailLog?.data?.active ?? active),
      };
    }
  }
  return normalizePbsTaskDetail(value,
    status?._error ? null : status,
    finalLog?._error ? null : finalLog,
    { status: status?._error, log: log?._error },
  );
}
