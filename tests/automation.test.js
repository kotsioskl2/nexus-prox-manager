import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-automation-'));
process.env.NEXUS_DATA_DIR = temp;
const automation = await import('../src/automation.js');

test('backup policy validation rejects invalid guest, day and time', () => {
  const valid = { node: 'pve', vmid: 101, storage: 'local', mode: 'snapshot', time: '02:30', days: [1, 3, 5] };
  assert.equal(automation.validateBackupPolicy(valid).time, '02:30');
  assert.throws(() => automation.validateBackupPolicy({ ...valid, vmid: 99 }), /Guest ID/);
  assert.throws(() => automation.validateBackupPolicy({ ...valid, time: '25:00' }), /HH:MM/);
  assert.throws(() => automation.validateBackupPolicy({ ...valid, days: [] }), /weekday/);
});

test('scheduled backup policy persists, can pause and delete', () => {
  const policy = automation.createBackupPolicy({ node: 'pve', vmid: 101, storage: 'local', time: '02:30', days: [1], label: 'Nightly' });
  assert.equal(automation.listBackupPolicies().length, 1);
  assert.equal(automation.updateBackupPolicy(policy.id, { enabled: false }).enabled, false);
  automation.deleteBackupPolicy(policy.id);
  assert.equal(automation.listBackupPolicies().length, 0);
});

test('due scheduled backup fires once per local minute and persists its result', async () => {
  const now = new Date(2026, 11, 30, 2, 30, 10); // Wednesday
  const policy = automation.createBackupPolicy({ node: 'pve', vmid: 102, storage: 'local', time: '02:30', days: [3] });
  let calls = 0;
  const runBackup = async () => { calls++; return { accepted: true }; };
  const first = await automation.runDueBackupPolicies({ now, runBackup });
  const second = await automation.runDueBackupPolicies({ now: new Date(now.getTime() + 20000), runBackup });
  assert.equal(first.length, 1);
  assert.equal(second.length, 0);
  assert.equal(calls, 1);
  assert.equal(automation.listBackupPolicies().find(item => item.id === policy.id).lastResult, 'accepted');
});

test('a backup in the hour the clocks skip or repeat still runs, and only once', async t => {
  const zone = process.env.TZ;
  process.env.TZ = 'Asia/Nicosia';
  t.after(() => { if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone; });
  const policy = automation.createBackupPolicy({ node: 'pve', vmid: 104, storage: 'local', time: '03:30', days: [0] });
  const startsBetween = async (from, to) => {
    const starts = [];
    for (let at = Date.parse(from); at < Date.parse(to); at += 30_000) {
      const results = await automation.runDueBackupPolicies({ now: new Date(at), runBackup: async () => ({ accepted: true }) });
      if (results.some(result => result.id === policy.id)) starts.push(new Date(at).toISOString());
    }
    return starts;
  };
  // 28 March 2027: 02:59 is followed by 04:00. 31 October 2027: 03:00 to 03:59 comes twice.
  assert.deepEqual(await startsBetween('2027-03-27T23:00:00Z', '2027-03-28T05:00:00Z'), ['2027-03-28T01:30:00.000Z']);
  assert.deepEqual(await startsBetween('2027-10-30T23:00:00Z', '2027-10-31T05:00:00Z'), ['2027-10-31T00:30:00.000Z']);
  automation.deleteBackupPolicy(policy.id);
});

test('a scheduled backup that fails after it started is reported once and remembered', async () => {
  const now = new Date(2026, 11, 30, 4, 0, 10); // Wednesday
  const create = vmid => automation.createBackupPolicy({ node: 'pve', vmid, storage: 'nas', time: '04:00', days: [3], label: `Backup ${vmid}` });
  const [bad, warned, slow] = [create(201), create(202), create(203)];
  const saved = ({ id }) => automation.listBackupPolicies().find(item => item.id === id);
  await automation.runDueBackupPolicies({ now, runBackup: async ({ vmid }) => ({ task: `UPID:pve:${vmid}:`, accepted: true }) });

  const answers = { 201: { status: 'stopped', exitstatus: 'job errors' }, 202: { status: 'stopped', exitstatus: 'WARNINGS: 1' }, 203: { status: 'running' } };
  const asked = [], events = [];
  const check = at => automation.checkStartedBackups({
    now: at,
    getTaskStatus: async ({ node, upid }) => { asked.push(`${node} ${upid}`); return answers[upid.split(':')[2]] ?? Promise.reject(new Error('Timed out connecting to Proxmox.')); },
    notify: async event => events.push(event),
  });
  await check(new Date(now.getTime() + 60_000));
  assert.deepEqual([bad, warned, slow].map(policy => saved(policy).lastOutcome), ['job errors', 'WARNINGS: 1', null]);
  assert.deepEqual(events, [{ type: 'scheduled-backup-failed', policy: 'Backup 201', node: 'pve', vmid: 201, storage: 'nas', error: 'job errors', demo: false }]);
  assert.match(automation.formatWebhookMessage(events[0]).body, /Error: job errors/);

  // Only the unfinished one is asked about again, also when Proxmox did not answer in between.
  asked.length = 0;
  delete answers[203];
  await check(new Date(now.getTime() + 120_000));
  assert.equal(saved(slow).lastOutcome, null);
  answers[203] = { status: 'stopped', exitstatus: 'OK' };
  await check(new Date(now.getTime() + 180_000));
  assert.equal(saved(slow).lastOutcome, 'OK');
  assert.deepEqual(asked, ['pve UPID:pve:203:', 'pve UPID:pve:203:']);
  assert.equal(events.length, 1);

  // The next run starts with a clean slate.
  await automation.runDueBackupPolicies({ now: new Date(2027, 0, 6, 4, 0, 10), runBackup: async () => ({ task: 'UPID:pve:204:', accepted: true }) });
  assert.equal(saved(bad).lastOutcome, null);
  for (const { id } of [bad, warned, slow]) automation.deleteBackupPolicy(id);
});

test('a failed backup is reported once even when the data folder cannot be written', async t => {
  const now = new Date(2026, 11, 30, 5, 0, 10);
  const policy = automation.createBackupPolicy({ node: 'pve', vmid: 205, storage: 'nas', time: '05:00', days: [3] });
  await automation.runDueBackupPolicies({ now, runBackup: async () => ({ task: 'UPID:pve:205:', accepted: true }) });
  const events = [];
  const disk = t.mock.method(fs, 'writeFileSync', () => { throw new Error('ENOSPC: no space left on device'); });
  for (let tick = 1; tick <= 3; tick++) {
    await automation.checkStartedBackups({ now: new Date(now.getTime() + tick * 30_000), getTaskStatus: async () => ({ exitstatus: 'job errors' }), notify: async event => events.push(event) });
  }
  disk.mock.restore();
  assert.equal(events.length, 1);
  automation.deleteBackupPolicy(policy.id);
});

test('a check that hangs does not stop the later ones for good', async t => {
  t.mock.method(console, 'warn', () => {});
  let now = 0, runs = 0, finish;
  const check = automation.oneAtATime(() => { runs++; return new Promise(resolve => { finish = resolve; }); }, 600_000, () => now);
  check();
  now = 599_999; await check();
  assert.equal(runs, 1, 'still busy');
  const stuck = finish;
  now = 600_000; check();
  assert.equal(runs, 2, 'given up on');
  stuck(); await null;
  now = 600_001; await check();
  assert.equal(runs, 2, 'the late end of the first check does not free the second');
  finish(); await new Promise(setImmediate);
  now = 600_002; check();
  assert.equal(runs, 3);
});

test('a schedule paused or deleted while its backup starts stays that way', async () => {
  const now = new Date(2026, 11, 30, 5, 0, 10); // Wednesday
  const create = vmid => automation.createBackupPolicy({ node: 'pve', vmid, storage: 'nas', time: '05:00', days: [3] });
  const [paused, deleted] = [create(301), create(302)];
  await automation.runDueBackupPolicies({
    now,
    runBackup: async ({ vmid }) => {
      if (vmid === 301) automation.updateBackupPolicy(paused.id, { enabled: false });
      else automation.deleteBackupPolicy(deleted.id);
      return { task: `UPID:pve:${vmid}:`, accepted: true };
    },
  });
  const left = automation.listBackupPolicies();
  assert.equal(left.some(item => item.id === deleted.id), false);
  assert.deepEqual(left.filter(item => item.id === paused.id).map(item => [item.enabled, item.lastResult]), [[false, 'accepted']]);
  automation.deleteBackupPolicy(paused.id);
});

test('maintenance window validation constrains node, date and duration', () => {
  const now = Date.parse('2026-12-30T10:00:00.000Z');
  const valid = { node: 'pve', label: 'Host updates', startAt: '2026-12-30T11:00:00.000Z', durationMinutes: 60, notes: 'Check backups first' };
  assert.equal(automation.validateMaintenanceWindow(valid, now).durationMinutes, 60);
  assert.throws(() => automation.validateMaintenanceWindow({ ...valid, node: '../pve' }, now), /node name/);
  assert.throws(() => automation.validateMaintenanceWindow({ ...valid, startAt: 'not-a-date' }, now), /valid maintenance/);
  assert.throws(() => automation.validateMaintenanceWindow({ ...valid, startAt: '2026-12-29T10:00:00.000Z' }, now), /next 12 months/);
  assert.throws(() => automation.validateMaintenanceWindow({ ...valid, durationMinutes: 5 }, now), /15 minutes/);
});

test('maintenance windows persist, transition status and can be deleted', () => {
  const now = Date.parse('2026-12-30T10:00:00.000Z');
  const window = automation.createMaintenanceWindow({ node: 'pve', label: 'Router maintenance', startAt: '2026-12-30T12:00:00.000Z', durationMinutes: 120 }, now);
  assert.ok(automation.listMaintenanceWindows().some(item => item.id === window.id));
  assert.equal(automation.updateMaintenanceWindow(window.id, { status: 'completed' }).status, 'completed');
  assert.throws(() => automation.updateMaintenanceWindow(window.id, { status: 'running' }), /Status must be/);
  automation.deleteMaintenanceWindow(window.id);
  assert.equal(automation.listMaintenanceWindows().some(item => item.id === window.id), false);
});

test('maintenance reminder fires once in the 30-minute lead window', async () => {
  const now = new Date('2026-12-30T10:00:00.000Z');
  const window = automation.createMaintenanceWindow({ node: 'pve', label: 'Host updates', startAt: '2026-12-30T10:20:00.000Z', durationMinutes: 60 }, now.getTime());
  const sent = [];
  const first = await automation.runDueMaintenanceReminders({ now, notify: async event => sent.push(event) });
  const second = await automation.runDueMaintenanceReminders({ now: new Date(now.getTime() + 10_000), notify: async event => sent.push(event) });
  assert.equal(first.length, 1);
  assert.equal(first[0].sent, true);
  assert.equal(second.length, 0);
  assert.equal(sent[0].type, 'maintenance-window-upcoming');
  assert.ok(automation.listMaintenanceWindows().find(item => item.id === window.id).reminderSentAt);
});

test('webhook sender requires HTTPS and sends JSON payload', async () => {
  await assert.rejects(() => automation.sendWebhook('http://example.com/hook', {}), /HTTPS/);
  let request;
  const result = await automation.sendWebhook('https://example.com/hook', { type: 'test' }, async (url, options) => {
    request = { url: String(url), options };
    return { ok: true, status: 204 };
  });
  assert.equal(result.sent, true);
  assert.equal(request.options.method, 'POST');
  assert.equal(JSON.parse(request.options.body).type, 'test');
});

test('threshold notifications trigger only when crossing above the threshold', async () => {
  let sends = 0;
  const send = async () => { sends++; };
  const opts = { node: 'pve', cpu: 95, memoryPercent: 50, cpuThreshold: 90, memoryThreshold: 90, webhookUrl: 'https://example.com/hook', send };
  const first = await automation.evaluateThresholdAlerts(opts);
  assert.equal(first.length, 1);
  assert.equal((await automation.evaluateThresholdAlerts(opts)).length, 0);
  assert.equal(sends, 1);
  const active = automation.listAlerts().find(alert => alert.id === first[0].id);
  assert.ok(active);
  assert.equal(active.acknowledgedAt, null);
  assert.equal(active.severity, 'critical');
  assert.equal(active.resolvedAt, null);
  const acknowledged = automation.acknowledgeAlert(active.id, '2026-12-30T12:00:00.000Z');
  assert.equal(acknowledged.acknowledgedAt, '2026-12-30T12:00:00.000Z');
  assert.equal(automation.listAlerts().find(alert => alert.id === active.id).acknowledgedAt, acknowledged.acknowledgedAt);
});

test('threshold alerts resolve automatically when the metric falls below its threshold', async () => {
  const node = `resolve-${process.pid}`;
  const first = await automation.evaluateThresholdAlerts({ node, cpu: 96, memoryPercent: 40, cpuThreshold: 90, memoryThreshold: 90 });
  assert.equal(first.length, 1);
  assert.equal(first[0].severity, 'critical');
  await automation.evaluateThresholdAlerts({ node, cpu: 45, memoryPercent: 40, cpuThreshold: 90, memoryThreshold: 90 });
  const resolved = automation.listAlerts().find(alert => alert.id === first[0].id);
  assert.ok(resolved.resolvedAt);
  assert.equal(resolved.resolvedValue, 45);
  const nextCrossing = await automation.evaluateThresholdAlerts({ node, cpu: 92, memoryPercent: 40, cpuThreshold: 90, memoryThreshold: 90 });
  assert.equal(nextCrossing.length, 1);
  assert.equal(nextCrossing[0].severity, 'warning');
});


test('metrics are persisted and returned within the requested time window', () => {
  automation.recordMetric({ node: 'pve', cpu: 45, memoryPercent: 61, memoryUsed: 600, memoryTotal: 1000, uptime: 100 });
  const metrics = automation.listMetrics({ hours: 24, limit: 10 });
  assert.ok(metrics.some(item => item.node === 'pve' && item.cpu === 45 && item.memoryPercent === 61));
});


test('an unknown memory reading is stored as null instead of 0', () => {
  const sample = automation.recordMetric({ node: 'no-memory', cpu: 12, memoryPercent: null, memoryUsed: null, memoryTotal: null, uptime: 60 });
  assert.equal(sample.cpu, 12);
  assert.equal(sample.memoryPercent, null);
  assert.equal(automation.listMetrics().find(item => item.node === 'no-memory').memoryPercent, null);
});

const metricLine = (node, at, cpu) => JSON.stringify({ at: new Date(at).toISOString(), node, cpu, memoryPercent: 40.12345678901234, memoryUsed: 6871947673, memoryTotal: 17179869184, uptime: 777600 });

test('metric history covers the requested hours for each node within the sample limit', () => {
  const now = Date.now();
  const lines = Array.from({ length: 1440 }, (_, index) => now - (1440 - index) * 60_000)
    .flatMap(at => [metricLine('day-a', at, 10), metricLine('day-b', at, at < now - 12 * 3_600_000 ? 30 : 60)]);
  fs.writeFileSync(path.join(temp, 'metrics.jsonl'), `${lines.join('\n')}\n`);
  const metrics = automation.listMetrics({ hours: 24, limit: 500 });
  assert.ok(metrics.length <= 500);
  for (const node of ['day-a', 'day-b']) {
    const times = metrics.filter(item => item.node === node).map(item => Date.parse(item.at));
    assert.ok(times[0] < now - 23.5 * 3_600_000, `${node} starts at the beginning of the period`);
    assert.ok(times.at(-1) > now - 0.5 * 3_600_000, `${node} runs up to now`);
  }
  assert.ok(metrics.filter(item => item.node === 'day-a').every(item => item.cpu === 10), 'nodes are averaged separately');
  assert.equal(metrics.find(item => item.node === 'day-b').cpu, 30);
  assert.equal(metrics.findLast(item => item.node === 'day-b').cpu, 60);
});

test('trimming the metric file keeps at least a day of samples for five nodes', () => {
  const now = Date.now();
  const nodes = ['trim-a', 'trim-b', 'trim-c', 'trim-d', 'trim-e'];
  const lines = Array.from({ length: 2880 }, (_, index) => now - (2880 - index) * 60_000).flatMap(at => nodes.map(node => metricLine(node, at, 18.123456789012345)));
  const file = path.join(temp, 'metrics.jsonl');
  fs.writeFileSync(file, `${lines.join('\n')}\n`);
  automation.recordMetric({ node: 'trim-a', cpu: 20, memoryPercent: 40, memoryUsed: 400, memoryTotal: 1000, uptime: 60 });
  const kept = fs.readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.ok(kept.length < lines.length, 'the oversized file is trimmed');
  for (const node of nodes) assert.ok(Date.parse(kept.find(item => item.node === node).at) <= now - 24 * 3_600_000, `${node} keeps 24 h`);
});

test('a missing reading neither raises nor resolves an alert', async () => {
  const node = `missing-${process.pid}`;
  const above = { node, cpu: 96, memoryPercent: 97, storageMetrics: [{ target: 'nas', value: 95 }] };
  assert.equal((await automation.evaluateThresholdAlerts(above)).length, 3);
  await automation.evaluateThresholdAlerts({ node, cpu: null, memoryPercent: undefined, storageMetrics: [{ target: 'nas', value: null }] });
  const alerts = automation.listAlerts().filter(alert => alert.node === node);
  assert.deepEqual(alerts.map(alert => alert.resolvedAt), [null, null, null]);
  assert.equal((await automation.evaluateThresholdAlerts(above)).length, 0, 'an alert that never ended is not raised twice');
});


test('an alert that is still going on is never crowded out by newer ones', async () => {
  const file = path.join(temp, 'alerts.json');
  const saved = fs.readFileSync(file, 'utf8');
  const alert = (id, minute, resolvedAt) => ({ id, node: 'crowd', metric: 'cpu', value: 95, threshold: 90, at: new Date(1798600000000 + minute * 60_000).toISOString(), acknowledgedAt: null, resolvedAt });
  fs.writeFileSync(file, JSON.stringify([alert('still-hot', 0, null), alert('long-gone', 1, 'x'), ...Array.from({ length: 499 }, (_, i) => alert(`old-${i}`, i + 2, 'x'))]));
  assert.ok(automation.listAlerts(100).some(item => item.id === 'still-hot'));
  assert.equal(automation.listAlerts(100).some(item => item.id === 'long-gone'), false);

  await automation.evaluateThresholdAlerts({ node: `crowd-${process.pid}`, cpu: 95, memoryPercent: 10 });
  const kept = JSON.parse(fs.readFileSync(file, 'utf8')).map(item => item.id);
  assert.ok(kept.includes('still-hot'));
  assert.equal(kept.includes('long-gone'), false);
  assert.equal(kept.length, 501);
  fs.writeFileSync(file, saved);
});

test('storage threshold alerts are isolated per pool and resolve automatically', async () => {
  const node = `storage-${process.pid}`;
  const metrics = [{ target: 'local-lvm', value: 94, threshold: 90 }, { target: 'local', value: 42, threshold: 90 }];
  const first = await automation.evaluateThresholdAlerts({ node, cpu: 20, memoryPercent: 40, storageMetrics: metrics });
  assert.equal(first.length, 1);
  assert.equal(first[0].metric, 'storage');
  assert.equal(first[0].target, 'local-lvm');
  assert.equal(first[0].severity, 'warning');
  const repeated = await automation.evaluateThresholdAlerts({ node, cpu: 20, memoryPercent: 40, storageMetrics: metrics });
  assert.equal(repeated.length, 0);
  await automation.evaluateThresholdAlerts({ node, cpu: 20, memoryPercent: 40, storageMetrics: [{ target: 'local-lvm', value: 52, threshold: 90 }] });
  const resolved = automation.listAlerts().find(alert => alert.id === first[0].id);
  assert.ok(resolved.resolvedAt);
  assert.equal(resolved.resolvedValue, 52);
});
