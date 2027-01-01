import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import { config } from '../src/config.js';
import { connectionError } from '../src/net.js';
import { getPbsInventory, getPbsTaskDetail, normalizePbsInventory, normalizePbsTaskDetail } from '../src/pbs.js';

const now = Math.floor(Date.now() / 1000);

test('PBS inventory normalizes datastore capacity and snapshot verification state', () => {
  const result = normalizePbsInventory({
    version: { version: '4.2.1' },
    nodeStatus: { uptime: 1000, loadavg: [0.1, 0.2, 0.3], rootfs: { used: 100 } },
    datastores: [{ store: 'main', path: '/mnt/pbs', comment: 'Primary', someSecret: 'not exposed' }, { store: 'archive', path: '/mnt/archive' }],
    datastoreDetails: [{
      store: 'main',
      status: { total: 1000, used: 650, avail: 350, 'deduplication-factor': 1.7, 'gc-status': { 'last-run': now, duration: 30 } },
      snapshots: [
        { 'backup-type': 'vm', 'backup-id': '100', 'backup-time': now, size: 600, verification: { state: 'ok', upid: 'verify-ok' }, owner: 'backup@pbs', protected: true, extra: 'omit' },
        { 'backup-type': 'ct', 'backup-id': '201', 'backup-time': now - 60, size: 200 },
        { 'backup-type': 'vm', 'backup-id': '102', 'backup-time': now - 120, size: 100, verification: { state: 'failed' } },
      ],
    }, {
      store: 'archive',
      status: { total: 2000, used: 1000, avail: 1000 },
      snapshots: [
        { 'backup-type': 'vm', 'backup-id': '100', 'backup-time': now - 86400, size: 550, verification: { state: 'failed' } },
      ],
    }],
    verifyJobs: [{ id: 'daily', store: 'main', schedule: 'daily', 'ignore-verified': true, 'outdated-after': 7, extra: 'omit' }],
    tasks: [
      { worker_type: 'verify', worker_id: 'main', status: 'OK', starttime: now, endtime: now + 30, user: 'root@pam', upid: 'task-1', token: 'omit' },
      { worker_type: 'aptupdate', worker_id: 'host', status: 'OK', starttime: now },
    ],
    errors: {},
  });
  assert.equal(result.version, '4.2.1');
  assert.equal(result.datastores[0].usagePercent, 65);
  assert.equal(result.datastores[0].avail, 350);
  assert.equal(result.datastores[0].deduplicationFactor, 1.7);
  assert.equal(result.snapshots[0].verification.state, 'verified');
  assert.equal(result.snapshots[1].verification.state, 'unverified');
  assert.equal(result.snapshots[2].verification.state, 'failed');
  assert.deepEqual(result.summary, { datastoreCount: 2, snapshotCount: 4, verified: 1, unverified: 1, failed: 2, guestCount: 3, olderThan24h: 0, olderThan72h: 0 });
  assert.equal(result.summary.guestCount, 3);
  assert.equal(result.latestBackups.length, 3);
  assert.equal(result.latestBackups.find(item => item.backupId === '100').verification.state, 'verified');
  assert.equal(result.latestBackups.find(item => item.backupId === '100').store, 'main', 'newest snapshot wins across datastores');
  assert.ok(['under-24h', '24-to-72h', 'over-72h'].includes(result.latestBackups[0].freshness));
  assert.equal(result.verifyJobs[0].ignoreVerified, true);
  assert.equal(result.verifyJobs[0].outdatedAfterDays, 7);
  assert.equal(result.tasks.length, 1);
  assert.equal(result.tasks[0].type, 'verify');
  assert.equal('someSecret' in result.datastores[0], false);
  assert.equal('extra' in result.snapshots[0], false);
  assert.equal('token' in result.tasks[0], false);
  assert.equal(result.readOnly, true);
});

test('PBS history keeps scheduled verification and garbage collection, under their real PBS task names', () => {
  const task = (worker_type, status, age) => ({ worker_type, worker_id: 'main', status, starttime: now - age, endtime: now - age + 10, upid: worker_type });
  const { tasks } = normalizePbsInventory({
    datastores: [],
    tasks: [
      task('verificationjob', 'verification failed - please check the log for details', 60),
      task('garbage_collection', 'OK', 120),
      task('prunejob', 'OK', 180),
      task('syncjob', 'OK', 240),
      task('logrotate', 'OK', 300),
    ],
  });
  assert.deepEqual(tasks.map(item => item.type), ['verificationjob', 'garbage_collection', 'prunejob', 'syncjob']);
  assert.match(tasks[0].status, /verification failed/);
});

test('PBS inventory safely handles permission failures and malformed capacity', () => {
  const result = normalizePbsInventory({
    datastores: [{ store: 'locked' }, { store: 'broken' }],
    datastoreDetails: [
      { store: 'locked', error: '403 permission denied', status: {}, snapshots: [] },
      { store: 'broken', status: { total: 0, used: 'bad', avail: null }, snapshots: [] },
    ],
    errors: { verifyJobs: '403 permission denied' },
  });
  assert.equal(result.datastores[0].errors, '403 permission denied');
  assert.equal(result.datastores[1].usagePercent, null);
  assert.equal(result.errors.verifyJobs, '403 permission denied');
  assert.equal(result.summary.snapshotCount, 0);
});


test('PBS task detail only returns bounded, allow-listed log content and status', () => {
  const lines = Array.from({ length: 250 }, (_, index) => ({ n: index + 1, t: `Line ${index + 1}`, secret: 'omit' }));
  const result = normalizePbsTaskDetail('UPID:pbs:0001:abcd:001:verify:main:root@pam:',
    { status: 'stopped', exitstatus: 'ERROR: verification failed', starttime: now - 60, endtime: now, token: 'omit' },
    { active: false, total: 250, data: lines, private: 'omit' },
  );
  assert.equal(result.status, 'stopped');
  assert.match(result.exitStatus, /verification failed/);
  assert.equal(result.totalLines, 250);
  assert.equal(result.lines.length, 200);
  assert.equal(result.lines[0].number, 51);
  assert.equal(result.lines.at(-1).text, 'Line 250');
  assert.equal('secret' in result.lines[0], false);
  assert.equal('token' in result, false);
  assert.equal(result.readOnly, true);
});

test('PBS task log lookup rejects malformed identifiers before making a request', async () => {
  await assert.rejects(() => getPbsTaskDetail('../../etc/passwd'), /Invalid PBS task identifier/);
  await assert.rejects(() => getPbsTaskDetail('UPID:pbs:bad value:'), /Invalid PBS task identifier/);
});

test('PBS task logs open for jobs whose name PBS escapes', async () => {
  // "main:vm-100" as PBS writes it. Without a configured PBS the request itself still fails.
  const task = await getPbsTaskDetail('UPID:pbs:000002A9:00000B37:00000000:695575A0:verificationjob:main\\x3avm\\x2d100:root@pam:');
  assert.ok(task.errors.status);
});

test('a failed connection always comes with a reason', () => {
  // What Node gives when a host name has an IPv4 and an IPv6 address and both refuse.
  const refused = Object.assign(new AggregateError([new Error('::1'), new Error('127.0.0.1')]), { code: 'ECONNREFUSED' });
  assert.equal(refused.message, '');
  assert.equal(connectionError(refused, 'Proxmox').message, 'Could not connect to Proxmox (ECONNREFUSED).');
});

test('an unreachable PBS is reported as an error, not as an empty inventory', async () => {
  const previous = { ...config };
  // Port 1 on loopback refuses connections.
  Object.assign(config, { pbsUrl: 'https://127.0.0.1:1', pbsTokenId: 'nexus@pbs!test', pbsTokenSecret: 'unused' });
  try { await assert.rejects(getPbsInventory(), /ECONNREFUSED/); }
  finally { Object.assign(config, previous); }
});

test('the reason PBS gives for refusing a request reaches the operator', async t => {
  // PBS answers errors with a plain-text body, unlike its JSON data.
  const answers = {
    '/api2/json/version': [200, '{"data":{"version":"4.1"}}'],
    '/api2/json/config/datastore': [403, 'permission check failed'],
    '/api2/json/config/verify': [502, '<html>Bad Gateway</html>'],
  };
  const server = http.createServer((req, res) => {
    const [status, body] = answers[req.url] || [200, '{"data":[]}'];
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(body);
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const previous = { ...config };
  t.after(() => { Object.assign(config, previous); server.close(); });
  Object.assign(config, { pbsUrl: 'https://pbs.invalid:8007', pbsTokenId: 'nexus@pbs!test', pbsTokenSecret: 'unused' });
  t.mock.method(https, 'request', (target, options, onResponse) =>
    http.request({ ...options, host: '127.0.0.1', port: server.address().port, path: target.pathname + target.search }, onResponse));

  const { errors } = await getPbsInventory();
  assert.equal(errors.datastores, 'PBS API error: permission check failed');
  assert.equal(errors.verifyJobs, 'PBS returned non-JSON data (HTTP 502).');
});
