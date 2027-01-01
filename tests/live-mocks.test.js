import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { randomBytes, scryptSync } from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';

const REPO_ROOT = path.resolve(new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const GIT_OPENSSL = 'C:\\Program Files\\Git\\usr\\bin\\openssl.exe';
const TEST_PASSWORD = 'correct-horse-battery-staple-99';
const TEST_PVE_TOKEN_ID = 'nexus@pve!testtoken';
const TEST_PVE_TOKEN_SECRET = 'pve-secret-value-do-not-export-12345';
const TEST_PBS_TOKEN_ID = 'nexus@pbs!testtoken';
const TEST_PBS_TOKEN_SECRET = 'pbs-secret-value-do-not-export-67890';
const TEST_SESSION_SECRET = 'super-long-session-secret-do-not-export-0123456789abcdef';

function makePasswordHash(password = TEST_PASSWORD) {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, 64);
  return `${salt.toString('hex')}:${hash.toString('hex')}`;
}

function findOpenSsl() {
  for (const candidate of ['openssl', GIT_OPENSSL]) {
    if (candidate !== 'openssl' && !fs.existsSync(candidate)) continue;
    const probe = spawnSync(candidate, ['version'], { encoding: 'utf8' });
    if (probe.status === 0) return candidate;
  }
  return null;
}

const OPENSSL_BIN = findOpenSsl();
const OPENSSL_SKIP = OPENSSL_BIN ? false : 'openssl unavailable';

function generateSelfSignedCert(opensslBin, dir) {
  const keyPath = path.join(dir, 'key.pem');
  const certPath = path.join(dir, 'cert.pem');
  const cfgPath = path.join(dir, 'openssl.cnf');
  fs.writeFileSync(
    cfgPath,
    [
      '[req]',
      'default_bits = 2048',
      'prompt = no',
      'default_md = sha256',
      'distinguished_name = dn',
      'x509_extensions = v3_ext',
      '[dn]',
      'CN = 127.0.0.1',
      '[v3_ext]',
      'basicConstraints = critical,CA:TRUE',
      'keyUsage = critical,keyCertSign,cRLSign,digitalSignature,keyEncipherment',
      'subjectAltName = IP:127.0.0.1,DNS:localhost',
      '',
    ].join('\n'),
    'utf8',
  );
  const res = spawnSync(
    opensslBin,
    ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', keyPath, '-out', certPath, '-days', '1', '-config', cfgPath],
    { encoding: 'utf8' },
  );
  if (res.status !== 0) {
    throw new Error(`OpenSSL cert generation failed: ${res.stderr || res.stdout}`);
  }
  return {
    keyPath,
    certPath,
    key: fs.readFileSync(keyPath),
    cert: fs.readFileSync(certPath),
  };
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close((err) => (err ? reject(err) : resolve(addr.port)));
    });
  });
}

function listenHttps(options, handler) {
  return new Promise((resolve, reject) => {
    const server = https.createServer(options, handler);
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, port: addr.port, url: `https://127.0.0.1:${addr.port}` });
    });
  });
}

function closeServer(server) {
  return new Promise((resolve) => {
    server.close(() => resolve());
    server.closeAllConnections?.();
  });
}

function readRawBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function cleanConfigEnv(overrides = {}) {
  return {
    ...process.env,
    APP_MODE: 'demo',
    PORT: '8091',
    HOST: '127.0.0.1',
    APP_USER: 'admin',
    APP_PASSWORD_HASH: '',
    SESSION_SECRET: '',
    COOKIE_SECURE: 'false',
    PVE_URL: '',
    PVE_TOKEN_ID: '',
    PVE_TOKEN_SECRET: '',
    PVE_CA_FILE: '',
    PVE_TIMEOUT_MS: '8000',
    PBS_URL: '',
    PBS_TOKEN_ID: '',
    PBS_TOKEN_SECRET: '',
    PBS_CA_FILE: '',
    GAME_MANAGER_URL: '',
    DOCKER_SOCKET_PATH: '',
    COMPOSE_PROJECTS_ROOT: '',
    DOCKER_CLI_PATH: '/usr/bin/docker',
    NEXUS_WEBHOOK_URL: '',
    NEXUS_WEBHOOK_FORMAT: 'auto',
    NEXUS_TELEGRAM_CHAT_ID: '',
    TRUST_PROXY: 'false',
    ALERT_CPU_THRESHOLD: '90',
    ALERT_MEMORY_THRESHOLD: '90',
    ALERT_STORAGE_THRESHOLD: '90',
    ALLOW_SNAPSHOT_ROLLBACK: 'false',
    ALLOW_FORCE_STOP: 'false',
    ...overrides,
  };
}

function runModuleAsync(script, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
      cwd: REPO_ROOT,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.once('error', reject);
    child.once('close', (code) => resolve({ status: code, stdout, stderr }));
  });
}

function httpRequest({ port, method = 'GET', path: reqPath = '/', headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const finalHeaders = { Host: `127.0.0.1:${port}`, ...headers };
    let payload = null;
    if (body !== null && body !== undefined) {
      payload = typeof body === 'string' ? body : JSON.stringify(body);
      if (!finalHeaders['Content-Type']) finalHeaders['Content-Type'] = 'application/json';
      finalHeaders['Content-Length'] = Buffer.byteLength(payload);
    }
    const req = http.request({ hostname: '127.0.0.1', port, method, path: reqPath, headers: finalHeaders }, (res) => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { raw += chunk; });
      res.on('end', () => {
        let json = null;
        try { json = raw ? JSON.parse(raw) : null; } catch { /* non-JSON body */ }
        resolve({ status: res.statusCode, headers: res.headers, raw, json });
      });
    });
    req.once('error', reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

function rawTcpExchange(port, rawRequest) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    let data = '';
    socket.setTimeout(5000);
    socket.once('connect', () => {
      socket.write(rawRequest);
    });
    socket.on('data', (chunk) => {
      data += chunk.toString('utf8');
      if (data.includes('\r\n\r\n')) {
        socket.end();
      }
    });
    socket.once('timeout', () => {
      socket.destroy();
      reject(new Error('Raw TCP request timed out'));
    });
    socket.once('error', (err) => {
      if (data.includes('\r\n')) resolve(data);
      else reject(err);
    });
    socket.once('end', () => resolve(data));
  });
}

function parseCookiePair(setCookieHeader) {
  const first = Array.isArray(setCookieHeader) ? setCookieHeader[0] : setCookieHeader;
  return String(first || '').split(';', 1)[0];
}

async function waitForServerHealth(port, child, getLogs) {
  const deadline = Date.now() + 10000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(`Server exited early with code ${child.exitCode}: ${getLogs()}`);
    }
    try {
      const res = await httpRequest({ port, method: 'GET', path: '/api/health' });
      if (res.status === 200) return;
    } catch { /* retry until listening */ }
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`Timed out waiting for server on port ${port}: ${getLogs()}`);
}

async function stopChild(child) {
  if (!child || child.exitCode !== null) return;
  const closed = new Promise((resolve) => child.once('close', resolve));
  child.kill('SIGTERM');
  const timer = setTimeout(() => {
    if (child.exitCode === null) child.kill('SIGKILL');
  }, 3000);
  await closed;
  clearTimeout(timer);
}

async function startLiveServer({ trustProxy = false, pveUrl = 'https://127.0.0.1:8006', pveCaFile = '', dataFiles = {}, extraEnv = {}, nodeArgs = [] } = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-live-srv-'));
  for (const [name, data] of Object.entries(dataFiles)) fs.writeFileSync(path.join(dataDir, name), JSON.stringify(data));
  const port = await getFreePort();
  const passwordHash = makePasswordHash(TEST_PASSWORD);
  const env = cleanConfigEnv({
    APP_MODE: 'live',
    HOST: '127.0.0.1',
    PORT: String(port),
    APP_USER: 'admin',
    APP_PASSWORD_HASH: passwordHash,
    SESSION_SECRET: TEST_SESSION_SECRET,
    COOKIE_SECURE: 'false',
    PVE_URL: pveUrl,
    PVE_TOKEN_ID: TEST_PVE_TOKEN_ID,
    PVE_TOKEN_SECRET: TEST_PVE_TOKEN_SECRET,
    PVE_CA_FILE: pveCaFile,
    TRUST_PROXY: String(trustProxy),
    NEXUS_DATA_DIR: dataDir,
    ...extraEnv,
  });
  const child = spawn(process.execPath, [...nodeArgs, path.join(REPO_ROOT, 'src', 'server.js')], {
    cwd: REPO_ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk) => { logs += chunk; });
  child.stderr.on('data', (chunk) => { logs += chunk; });
  try {
    await waitForServerHealth(port, child, () => logs);
  } catch (err) {
    await stopChild(child);
    fs.rmSync(dataDir, { recursive: true, force: true });
    throw err;
  }
  return {
    port,
    origin: `http://127.0.0.1:${port}`,
    dataDir,
    passwordHash,
    child,
    getLogs: () => logs,
    async stop() {
      await stopChild(child);
      fs.rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

test('mock Proxmox HTTPS server integration (src/proxmox.js)', { skip: OPENSSL_SKIP }, async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-pve-mock-'));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-pve-data-'));
  const certs = generateSelfSignedCert(OPENSSL_BIN, tempDir);
  const requests = [];
  const aptHistoryItems = Array.from({ length: 12 }, (_, idx) => ({
    starttime: 1700000000 + idx * 60,
    endtime: 1700000030 + idx * 60,
    commandline: `apt-get upgrade #${idx + 1}`,
    status: 'OK',
  }));
  let pbsStorages = [
    { storage: 'pbs-other', type: 'pbs', datastore: 'main-store', disable: 0, nodes: 'pve2,pve3' },
    { storage: 'pbs-pve1', type: 'pbs', datastore: 'main-store', disable: 0, nodes: 'pve1, pve3' },
  ];

  const mock = await listenHttps({ key: certs.key, cert: certs.cert }, async (req, res) => {
    const parsed = new URL(req.url || '/', 'https://127.0.0.1');
    const body = req.method === 'POST' || req.method === 'PUT' ? await readRawBody(req) : '';
    requests.push({ method: req.method, pathname: parsed.pathname, search: parsed.search, params: Object.fromEntries(parsed.searchParams), body });
    const reply = (status, data) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ data }));
    };

    const route = parsed.pathname;
    if (req.method === 'GET' && route === '/api2/json/version') return reply(200, { version: '8.4.1', release: '8.4' });
    if (req.method === 'GET' && route === '/api2/json/nodes') return reply(200, [{ node: 'pve1', status: 'online' }]);
    if (req.method === 'GET' && route === '/api2/json/nodes/pve1/status') return reply(200, { cpu: 0.12, memory: { used: 1024, total: 8192 }, cpuinfo: { cpus: 4 } });
    if (req.method === 'GET' && route === '/api2/json/nodes/pve1/tasks') {
      return reply(200, [{ upid: 'UPID:pve1:00000001:00000001:65000001:vzdump:100:root@pam:', starttime: 1700000100, type: 'vzdump' }]);
    }
    if (req.method === 'GET' && route === '/api2/json/cluster/resources') {
      return reply(200, parsed.searchParams.get('type') === 'vm' ? [] : [{ id: 'qemu/105', node: 'pve1', type: 'qemu', vmid: 105 }]);
    }
    if (req.method === 'GET' && route === '/api2/json/nodes/pve1/storage') {
      return reply(200, [{ storage: 'local-null', content: 'images,rootdir', active: 1, total: 100000, used: 0, avail: null }]);
    }
    if (req.method === 'GET' && route === '/api2/json/nodes/pve1/network') {
      return reply(200, [{ iface: 'vmbr0', type: 'bridge', active: 1 }]);
    }
    if (req.method === 'GET' && route === '/api2/json/nodes/pve1/services') return reply(200, [{ name: 'pveproxy', state: 'running' }]);
    if (req.method === 'GET' && route === '/api2/json/nodes/pve1/rrddata') return reply(200, []);
    if (req.method === 'GET' && route === '/api2/json/nodes/pve1/disks/list') {
      return reply(200, [{ devpath: '/dev/nvme0n1', model: 'Test NVMe', size: 512000000000 }]);
    }
    if (req.method === 'GET' && route === '/api2/json/nodes/pve1/disks/smart') {
      return reply(200, { health: 'PASSED', type: 'nvme' });
    }
    if (req.method === 'GET' && route === '/api2/json/nodes/pve1/apt/update') return reply(200, []);
    if (req.method === 'GET' && route === '/api2/json/nodes/pve1/apt/repositories') return reply(200, { files: [] });
    if (req.method === 'GET' && route === '/api2/json/nodes/pve1/apt/history') return reply(200, aptHistoryItems);
    if (req.method === 'GET' && route === '/api2/json/nodes/pve1/qemu/105/config') {
      return reply(200, {
        name: 'lab-vm',
        serial0: 'socket',
        scsi2: 'local-lvm:vm-105-disk-2,size=20G',
        onboot: 1,
        tags: 'prod;web',
        args: '-should-be-filtered',
      });
    }
    if (req.method === 'GET' && route === '/api2/json/nodes/pve1/qemu/105/status/current') return reply(200, { status: 'running' });
    if (req.method === 'GET' && route === '/api2/json/nodes/pve1/qemu/105/snapshot') return reply(200, []);
    if (req.method === 'GET' && route === '/api2/json/nodes/pve1/qemu/105/firewall/options') return reply(200, { enable: 1 });
    if (req.method === 'GET' && route === '/api2/json/nodes/pve1/qemu/105/firewall/rules') return reply(200, []);
    if (req.method === 'POST' && route === '/api2/json/nodes/pve1/vzdump') return reply(200, 'UPID:pve1:backup:1');
    if (req.method === 'GET' && route === '/api2/json/storage') return reply(200, pbsStorages);
    if (req.method === 'POST' && route === '/api2/json/nodes/pve1/qemu') return reply(200, 'UPID:pve1:restore:1');
    if (req.method === 'PUT' && route === '/api2/json/nodes/pve1/qemu/105/config') return reply(200, null);
    return reply(404, { message: `Unhandled mock route: ${req.method} ${route}` });
  });

  try {
    const script = `
      import * as pve from './src/proxmox.js';
      const overview = await pve.getOverview();
      const inventory = await pve.getNodeInventory('pve1');
      const maintenance = await pve.getNodeMaintenance('pve1');
      const details = await pve.getResourceDetails({ node: 'pve1', type: 'qemu', vmid: 105 });
      const backup = await pve.runNodeBackup({ node: 'pve1', vmid: 105, storage: 'local-null', mode: 'snapshot', compress: 'none' });
      const catalog = await pve.getProvisioningCatalog('pve1');
      const restore = await pve.restorePbsSnapshot({
        node: 'pve1',
        store: 'main-store',
        backupType: 'vm',
        backupId: '100',
        backupTime: 1700000000,
        newVmid: 205,
        verificationState: 'verified',
        confirmation: 'RESTORE PBS 205',
      });
      const updated = await pve.updateResourceSettings({
        node: 'pve1',
        type: 'qemu',
        vmid: 105,
        description: 'Updated via live mock test',
        tags: 'Prod, Web-01 prod',
        onboot: true,
      });
      const validationErrors = {};
      for (const [label, args] of [
        ['empty', {}],
        ['badTag', { tags: 'invalid tag!' }],
        ['badOnboot', { onboot: 'yes' }],
        ['longDesc', { description: 'x'.repeat(1001) }],
      ]) {
        try {
          pve.validateResourceSettings(args);
          validationErrors[label] = null;
        } catch (err) {
          validationErrors[label] = err.message;
        }
      }
      process.stdout.write(JSON.stringify({ overview, inventory, maintenance, details, backup, catalog, restore, updated, validationErrors }));
    `;
    const run = await runModuleAsync(script, cleanConfigEnv({
      APP_MODE: 'live',
      PVE_URL: mock.url,
      PVE_TOKEN_ID: TEST_PVE_TOKEN_ID,
      PVE_TOKEN_SECRET: TEST_PVE_TOKEN_SECRET,
      PVE_CA_FILE: certs.certPath,
      NEXUS_DATA_DIR: dataDir,
    }));
    assert.equal(run.status, 0, run.stderr);
    const out = JSON.parse(run.stdout);

    // 1. getOverview() calls /nodes/{node}/tasks WITHOUT order=desc
    const tasksReq = requests.find((r) => r.pathname === '/api2/json/nodes/pve1/tasks');
    assert.ok(tasksReq, 'Expected GET /nodes/pve1/tasks');
    assert.equal(tasksReq.params.order, undefined);
    assert.equal(tasksReq.search.includes('order=desc'), false);
    assert.equal(out.overview.tasks.length, 1);

    // 2. getNodeInventory() uses disk.devpath when disk.dev is absent
    const smartReq = requests.find((r) => r.pathname === '/api2/json/nodes/pve1/disks/smart');
    assert.ok(smartReq, 'Expected GET /nodes/pve1/disks/smart');
    assert.equal(smartReq.params.disk, '/dev/nvme0n1');
    assert.equal(out.inventory.disks[0].devpath, '/dev/nvme0n1');
    assert.deepEqual(out.inventory.disks[0].smart, { health: 'PASSED', type: 'nvme', temperature: null });

    // 3. getNodeMaintenance() calls /nodes/{node}/apt/history WITHOUT ?limit=8 and slices to 8 items
    const aptHistoryReq = requests.find((r) => r.pathname === '/api2/json/nodes/pve1/apt/history');
    assert.ok(aptHistoryReq, 'Expected GET /nodes/pve1/apt/history');
    assert.equal(aptHistoryReq.params.limit, undefined);
    assert.equal(out.maintenance.history.length, 8);
    assert.equal(out.maintenance.history[0].command, 'apt-get upgrade #1');
    assert.equal(out.maintenance.history[7].command, 'apt-get upgrade #8');

    // 4. getResourceDetails() preserves serial0, scsi2, onboot, tags
    assert.equal(out.details.config.serial0, 'socket');
    assert.equal(out.details.config.scsi2, 'local-lvm:vm-105-disk-2,size=20G');
    assert.equal(out.details.config.onboot, 1);
    assert.equal(out.details.config.tags, 'prod;web');
    assert.equal(out.details.config.args, undefined);

    // 5. runNodeBackup() sends compress: '0' when caller passes 'none'
    const backupReq = requests.find((r) => r.method === 'POST' && r.pathname === '/api2/json/nodes/pve1/vzdump');
    assert.ok(backupReq, 'Expected POST /nodes/pve1/vzdump');
    assert.equal(new URLSearchParams(backupReq.body).get('compress'), '0');
    assert.equal(out.backup.accepted, true);

    // 6. getProvisioningCatalog() keeps avail: null
    assert.equal(out.catalog.storages[0].storage, 'local-null');
    assert.equal(out.catalog.storages[0].avail, null);

    // 7. restorePbsSnapshot() honors PBS storage nodes restriction
    assert.equal(out.restore.pveStorage, 'pbs-pve1');
    const restoreReq = requests.find((r) => r.method === 'POST' && r.pathname === '/api2/json/nodes/pve1/qemu');
    assert.ok(restoreReq, 'Expected POST /nodes/pve1/qemu');
    assert.match(new URLSearchParams(restoreReq.body).get('archive') || '', /^pbs-pve1:backup\/vm\/100\//);

    // 8. updateResourceSettings() validates tags/description/onboot and sends PUT /config
    assert.match(out.validationErrors.empty, /at least one field/i);
    assert.match(out.validationErrors.badTag, /Invalid tag/i);
    assert.match(out.validationErrors.badOnboot, /onboot must be true or false/i);
    assert.match(out.validationErrors.longDesc, /1000 characters/i);
    const putReq = requests.find((r) => r.method === 'PUT' && r.pathname === '/api2/json/nodes/pve1/qemu/105/config');
    assert.ok(putReq, 'Expected PUT /nodes/pve1/qemu/105/config');
    const putBody = new URLSearchParams(putReq.body);
    assert.equal(putBody.get('description'), 'Updated via live mock test');
    assert.equal(putBody.get('tags'), 'prod;web-01');
    assert.equal(putBody.get('onboot'), '1');
    assert.equal(out.updated.accepted, true);

    // Extra check: restorePbsSnapshot() rejects when all PBS storages exclude target node
    pbsStorages = [{ storage: 'pbs-other', type: 'pbs', datastore: 'main-store', disable: 0, nodes: 'pve2,pve3' }];
    const blockedRestore = await runModuleAsync(
      `import { restorePbsSnapshot } from './src/proxmox.js';
       await restorePbsSnapshot({ node: 'pve1', store: 'main-store', backupType: 'vm', backupId: '100', backupTime: 1700000000, newVmid: 205, verificationState: 'verified', confirmation: 'RESTORE PBS 205' });`,
      cleanConfigEnv({
        APP_MODE: 'live',
        PVE_URL: mock.url,
        PVE_TOKEN_ID: TEST_PVE_TOKEN_ID,
        PVE_TOKEN_SECRET: TEST_PVE_TOKEN_SECRET,
        PVE_CA_FILE: certs.certPath,
        NEXUS_DATA_DIR: dataDir,
      }),
    );
    assert.notEqual(blockedRestore.status, 0);
    assert.match(blockedRestore.stderr, /No active Proxmox PBS storage/);
  } finally {
    await closeServer(mock.server);
    fs.rmSync(tempDir, { recursive: true, force: true });
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('Proxmox 9 payloads (src/proxmox.js)', { skip: OPENSSL_SKIP }, async (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-pve9-mock-'));
  const certs = generateSelfSignedCert(OPENSSL_BIN, tempDir);
  const GIB = 1024 ** 3;
  // One day is 1440 one-minute rows. This host was off from minute 600 to 720 and ran at full load in minute 100.
  const start = 1798600020;
  const dayRows = fields => Array.from({ length: 1440 }, (_, minute) => ({ time: start + minute * 60, ...(minute >= 600 && minute < 720 ? {} : fields(minute)) }));
  const cpu = minute => (minute === 100 ? 1.02 : minute < 600 ? 0.1 : 0.4);
  const smart = {
    '/dev/nvme0n1': { type: 'text', health: 'PASSED', text: '\nSMART/Health Information (NVMe Log 0x02)\nCritical Warning:                   0x00\nTemperature:                        41 Celsius\nAvailable Spare:                    100%\nTemperature Sensor 1:               52 Celsius\n' },
    '/dev/sda': { type: 'ata', health: 'PASSED', attributes: [{ id: '190', name: 'Airflow_Temperature_Cel', raw: '36 (Min/Max 22/41)' }, { id: '194', name: 'Temperature_Celsius', raw: '38 (Min/Max 20/45)' }] },
    '/dev/sdb': { type: 'ata', health: 'PASSED', attributes: [{ id: '  9', name: 'Power_On_Hours', raw: '21034' }, { id: '190', name: 'Airflow_Temperature_Cel', raw: '33' }] },
    '/dev/sdc': { type: 'text', health: 'OK', text: '\nCurrent Drive Temperature:     35 C\nDrive Trip Temperature:        60 C\n' },
    '/dev/sdd': { type: 'ata', health: 'PASSED', attributes: [{ id: '  9', name: 'Power_On_Hours', raw: '21034' }] },
  };
  // Proxmox 8 answers "day" with 35 hours. This host was only busy before the last 24.
  const pve8Day = Array.from({ length: 70 }, (_, i) => ({ time: start + i * 1800, cpu: i < 22 ? 0.95 : 0.05, memused: 4 * GIB, memtotal: 16 * GIB }));
  // Upgraded to Proxmox 9 three days ago: 27 days in steps of 12 hours at 10 %, then steps of 30 minutes at 60 %.
  const upgradedMonth = [
    ...Array.from({ length: 54 }, (_, i) => ({ time: start + i * 43200, cpu: 0.1, memused: 2 * GIB, memtotal: 16 * GIB })),
    ...Array.from({ length: 144 }, (_, i) => ({ time: start + 27 * 86400 + i * 1800, cpu: 0.6, memused: 4 * GIB, memtotal: 16 * GIB })),
  ];
  const upid = 'UPID:pve1:0000AAAA:00000001:00000001:vzdump::root@pam:';
  const logLines = Array.from({ length: 450 }, (_, i) => ({ n: i + 1, t: i === 449 ? 'TASK ERROR: job errors' : `line ${i + 1}` }));
  const mock = await listenHttps({ key: certs.key, cert: certs.cert }, (req, res) => {
    const { pathname, searchParams } = new URL(req.url || '/', 'https://127.0.0.1');
    if (/^\/api2\/json\/nodes\/pve\d\/tasks$/.test(pathname)) { res.writeHead(403, 'Permission check failed (/, Sys.Audit)'); return res.end('{"data":null}'); }
    if (pathname.endsWith('/log')) {
      const first = Number(searchParams.get('start') || 0);
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ data: logLines.slice(first, first + Number(searchParams.get('limit'))), total: logLines.length }));
    }
    const day = searchParams.get('timeframe') === 'day';
    const data = {
      '/nodes': [{ node: 'pve3', status: 'online' }, { node: 'pve1', status: 'online' }, { node: 'pve2', status: 'offline' }],
      '/nodes/pve1/rrddata': day ? dayRows(minute => ({ cpu: cpu(minute), maxcpu: 8, memused: 4 * GIB, memtotal: 16 * GIB })) : [],
      '/nodes/pve2/rrddata': day ? pve8Day : upgradedMonth,
      '/nodes/pve1/qemu/105/rrddata': dayRows(minute => ({ cpu: cpu(minute), maxcpu: 2, mem: 1 * GIB, maxmem: 2 * GIB })),
      '/nodes/pve1/storage/local/rrddata': dayRows(() => ({ used: 25 * GIB, total: 100 * GIB })),
      '/nodes/pve1/disks/list': Object.keys(smart).map(devpath => ({ devpath })),
      '/nodes/pve1/disks/smart': smart[searchParams.get('disk')],
    }[pathname.replace('/api2/json', '')];
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ data: data ?? [] }));
  });
  try {
    const run = await runModuleAsync(`
      import * as pve from './src/proxmox.js';
      const [overview, node, guest, storage, empty, inventory, task, pve8, upgraded] = await Promise.all([
        pve.getOverview(),
        pve.getNodeRrd({ node: 'pve1', timeframe: 'day' }),
        pve.getResourceRrd({ node: 'pve1', type: 'qemu', vmid: 105, timeframe: 'day' }),
        pve.getStorageRrd({ node: 'pve1', storage: 'local', timeframe: 'day' }),
        pve.getNodeRrd({ node: 'pve1', timeframe: 'hour' }),
        pve.getNodeInventory('pve1'),
        pve.getTaskDetails({ node: 'pve1', upid: '${upid}' }),
        pve.getNodeRrd({ node: 'pve2', timeframe: 'day' }),
        pve.getNodeRrd({ node: 'pve2', timeframe: 'month' }),
      ]);
      process.stdout.write(JSON.stringify({ overview, node, guest, storage, empty, inventory, task, pve8, upgraded }));
    `, cleanConfigEnv({ APP_MODE: 'live', PVE_URL: mock.url, PVE_TOKEN_ID: TEST_PVE_TOKEN_ID, PVE_TOKEN_SECRET: TEST_PVE_TOKEN_SECRET, PVE_CA_FILE: certs.certPath }));
    assert.equal(run.status, 0, run.stderr);
    const out = JSON.parse(run.stdout);

    await t.test('the overview sorts nodes by name', () => {
      assert.deepEqual(out.overview.nodes.map((n) => n.node), ['pve1', 'pve2', 'pve3']);
    });

    await t.test('a refused task list says so instead of looking empty', () => {
      assert.deepEqual(out.overview.tasks, []);
      assert.equal(out.overview.tasksError, 'Proxmox API error: HTTP 403 Permission check failed (/, Sys.Audit)');
    });

    await t.test('a long task log keeps its end, where the result is', () => {
      assert.equal(out.task.log.length, 201);
      assert.equal(out.task.log[0].t, '… 250 earlier lines are not shown');
      assert.equal(out.task.log.at(-1).t, 'TASK ERROR: job errors');
    });

    const minuteOf = (sample) => (sample.time / 1000 - start) / 60;
    for (const [name, { samples }] of Object.entries({ node: out.node, guest: out.guest, storage: out.storage })) {
      await t.test(`${name} history covers the whole day in at most 480 samples`, () => {
        assert.ok(minuteOf(samples[0]) < 5, `starts at minute ${minuteOf(samples[0])}`);
        assert.ok(minuteOf(samples.at(-1)) > 1434, `ends at minute ${minuteOf(samples.at(-1))}`);
        assert.ok(samples.length <= 480, `${samples.length} samples`);
        assert.ok(samples.every((sample) => minuteOf(sample) < 600 || minuteOf(sample) >= 720), 'no sample while the host was off');
      });
    }

    await t.test('history samples are averages of their bucket', () => {
      assert.equal(out.node.samples[0].cpuPercent, 10);
      assert.equal(out.node.samples[0].memoryPercent, 25);
      assert.equal(out.storage.samples[0].usagePercent, 25);
      assert.equal(Math.max(...out.node.samples.map((sample) => sample.cpuPercent)), 40, 'minutes 99 to 101 at 10, 100 and 10 %');
    });

    await t.test('the RRD summary covers every raw sample, peak included', () => {
      const average = (599 * 10 + 100 + 720 * 40) / 1320; // minutes at 10 %, at full load and at 40 %
      for (const [{ summary }, memory] of [[out.node, 25], [out.guest, 50]]) {
        assert.ok(Math.abs(summary.cpuAvgPercent - average) < 1e-6, `average ${summary.cpuAvgPercent}`);
        assert.equal(summary.cpuPeakPercent, 100);
        assert.equal(summary.memoryAvgPercent, memory);
      }
      assert.deepEqual(out.empty.summary, { cpuAvgPercent: null, cpuPeakPercent: null, memoryAvgPercent: null });
    });

    await t.test('"day" on Proxmox 8 is cut to the last 24 hours', () => {
      assert.equal(out.pve8.samples.length, 48);
      assert.equal(out.pve8.samples.at(-1).time, (start + 69 * 1800) * 1000);
      assert.ok(Math.abs(out.pve8.summary.cpuAvgPercent - 5) < 1e-6, `average ${out.pve8.summary.cpuAvgPercent}`);
      assert.equal(out.pve8.summary.cpuPeakPercent, 5);
    });

    await t.test('the month average after an upgrade counts days, not samples', () => {
      const { cpuAvgPercent, memoryAvgPercent } = out.upgraded.summary;
      assert.ok(Math.abs(cpuAvgPercent - (27 * 10 + 3 * 60) / 30) < 0.2, `average ${cpuAvgPercent}`);
      assert.ok(Math.abs(memoryAvgPercent - (27 * 12.5 + 3 * 25) / 30) < 0.1, `average ${memoryAvgPercent}`);
    });

    await t.test('SMART data carries the drive temperature of NVMe, SATA and SAS drives', () => {
      assert.deepEqual(Object.fromEntries(out.inventory.disks.map((disk) => [disk.devpath, disk.smart.temperature])), {
        '/dev/nvme0n1': 41,
        '/dev/sda': 38,
        '/dev/sdb': 33,
        '/dev/sdc': 35,
        '/dev/sdd': null,
      });
    });
  } finally {
    await closeServer(mock.server);
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('answers that are cut off, stall or start nothing (src/proxmox.js, src/pbs.js)', { skip: OPENSSL_SKIP }, async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-cut-mock-'));
  const certs = generateSelfSignedCert(OPENSSL_BIN, tempDir);
  const mock = await listenHttps({ key: certs.key, cert: certs.cert }, (req, res) => {
    const route = new URL(req.url || '/', 'https://127.0.0.1').pathname;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (route.endsWith('/vzdump')) return res.end('{"data":"OK"}');
    res.write('{"data":[');
    if (!route.includes('/stalled/')) setTimeout(() => res.socket.destroy(), 20);
  });
  try {
    // Before the fix a cut-off answer never settled, so the scheduler waited for it for ever.
    const run = await runModuleAsync(`
      import * as pve from './src/proxmox.js';
      import { getPbsInventory } from './src/pbs.js';
      const reason = promise => promise.then(() => 'no error', error => error.message);
      process.stdout.write(JSON.stringify(await Promise.all([
        reason(pve.getOverview()),
        reason(pve.getNodeRrd({ node: 'stalled' })),
        reason(getPbsInventory()),
        reason(pve.runNodeBackup({ node: 'pve1', vmid: 101, storage: 'nas' })),
      ])));
    `, cleanConfigEnv({
      APP_MODE: 'live', PVE_TIMEOUT_MS: '1000',
      PVE_URL: mock.url, PVE_TOKEN_ID: TEST_PVE_TOKEN_ID, PVE_TOKEN_SECRET: TEST_PVE_TOKEN_SECRET, PVE_CA_FILE: certs.certPath,
      PBS_URL: mock.url, PBS_TOKEN_ID: TEST_PBS_TOKEN_ID, PBS_TOKEN_SECRET: TEST_PBS_TOKEN_SECRET, PBS_CA_FILE: certs.certPath,
    }));
    assert.equal(run.status, 0, run.stderr || 'a request never settled');
    assert.deepEqual(JSON.parse(run.stdout), [
      'Proxmox closed the connection before its answer was complete.',
      'Timed out connecting to Proxmox.',
      'Proxmox Backup Server closed the connection before its answer was complete.',
      'Proxmox started no backup: guest 101 is not on node pve1.',
    ]);
  } finally {
    await closeServer(mock.server);
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('mock PBS HTTPS server integration (src/pbs.js)', { skip: OPENSSL_SKIP }, async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-pbs-mock-'));
  const certs = generateSelfSignedCert(OPENSSL_BIN, tempDir);
  const requests = [];
  const taskUpid = 'UPID:pbs:00000001:00000002:65000001:verify:main-store:root@pam:';
  // Deliberately place oldest snapshots first and newest snapshots at the end so slicing before sorting would fail.
  const snapshots = Array.from({ length: 275 }, (_, i) => ({
    'backup-type': 'vm',
    'backup-id': String(100 + (i % 5)),
    'backup-time': 1700000000 + i + 1,
    size: 1024 * (i + 1),
    owner: 'backup@pbs',
    verification: { state: 'ok' },
  }));

  const mock = await listenHttps({ key: certs.key, cert: certs.cert }, (req, res) => {
    const parsed = new URL(req.url || '/', 'https://127.0.0.1');
    requests.push({ pathname: parsed.pathname, search: parsed.search, params: Object.fromEntries(parsed.searchParams) });
    const reply = (status, payload) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(payload));
    };

    const route = parsed.pathname;
    if (route === '/api2/json/version') return reply(200, { data: { version: '3.2' } });
    if (route === '/api2/json/nodes/localhost/status') return reply(200, { data: { uptime: 12345, loadavg: [0.1, 0.2, 0.3] } });
    if (route === '/api2/json/config/datastore') return reply(200, { data: [{ store: 'main-store', path: '/mnt/pbs' }] });
    if (route === '/api2/json/config/verify') return reply(200, { data: [] });
    if (route === '/api2/json/nodes/localhost/tasks') return reply(200, { data: [] });
    if (route === '/api2/json/admin/datastore/main-store/status') return reply(200, { data: { total: 1000, used: 250, avail: 750 } });
    if (route === '/api2/json/admin/datastore/main-store/snapshots') return reply(200, { data: snapshots });
    if (route === `/api2/json/nodes/localhost/tasks/${encodeURIComponent(taskUpid)}/status`) {
      return reply(200, { data: { status: 'stopped', exitstatus: 'OK', starttime: 1700000000, endtime: 1700000060 } });
    }
    if (route === `/api2/json/nodes/localhost/tasks/${encodeURIComponent(taskUpid)}/log`) {
      const start = Number(parsed.searchParams.get('start') || 0);
      const limit = Number(parsed.searchParams.get('limit') || 200);
      const total = 350;
      const count = Math.max(0, Math.min(limit, total - start));
      const data = Array.from({ length: count }, (_, idx) => ({ n: start + idx + 1, t: `line ${start + idx + 1}` }));
      return reply(200, { total, active: false, data });
    }
    return reply(404, { message: `Unhandled PBS route: ${route}` });
  });

  try {
    const script = `
      import { getPbsInventory, getPbsTaskDetail } from './src/pbs.js';
      const inventory = await getPbsInventory();
      const taskDetail = await getPbsTaskDetail(${JSON.stringify(taskUpid)});
      process.stdout.write(JSON.stringify({ inventory, taskDetail }));
    `;
    const run = await runModuleAsync(script, cleanConfigEnv({
      APP_MODE: 'live',
      PBS_URL: mock.url,
      PBS_TOKEN_ID: TEST_PBS_TOKEN_ID,
      PBS_TOKEN_SECRET: TEST_PBS_TOKEN_SECRET,
      PBS_CA_FILE: certs.certPath,
    }));
    assert.equal(run.status, 0, run.stderr);
    const out = JSON.parse(run.stdout);

    // 1. getPbsInventory() sorts >250 snapshots descending by backup-time BEFORE slicing to 250
    assert.equal(out.inventory.snapshots.length, 250);
    assert.equal(out.inventory.snapshots[0].backupTime, 1700000275);
    assert.equal(out.inventory.snapshots[249].backupTime, 1700000026);
    for (let i = 1; i < out.inventory.snapshots.length; i++) {
      assert.ok(out.inventory.snapshots[i - 1].backupTime >= out.inventory.snapshots[i].backupTime);
    }

    // 2. getPbsTaskDetail() fetches tail window (start = total - 200) when total > 200
    const logReqs = requests.filter((r) => r.pathname.endsWith('/log'));
    assert.equal(logReqs.length, 2);
    assert.equal(logReqs[0].params.start, '0');
    assert.equal(logReqs[0].params.limit, '200');
    assert.equal(logReqs[1].params.start, '150');
    assert.equal(logReqs[1].params.limit, '200');
    assert.equal(out.taskDetail.totalLines, 350);
    assert.equal(out.taskDetail.lines.length, 200);
    assert.equal(out.taskDetail.lines[0].number, 151);
    assert.equal(out.taskDetail.lines[199].number, 350);
  } finally {
    await closeServer(mock.server);
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('src/config.js validateConfig() matrix', () => {
  const checkScript = `import { validateConfig, config } from './src/config.js'; validateConfig(); process.stdout.write(JSON.stringify({ trustProxy: config.trustProxy, mode: config.mode }));`;
  const runCfg = (overrides) => spawnSync(process.execPath, ['--input-type=module', '-e', checkScript], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
    env: cleanConfigEnv(overrides),
  });

  const baseLive = {
    APP_MODE: 'live',
    PVE_URL: 'https://127.0.0.1:8006',
    PVE_TOKEN_ID: TEST_PVE_TOKEN_ID,
    PVE_TOKEN_SECRET: TEST_PVE_TOKEN_SECRET,
    APP_PASSWORD_HASH: makePasswordHash(TEST_PASSWORD),
    SESSION_SECRET: TEST_SESSION_SECRET,
  };

  const rejections = [
    ['invalid APP_MODE', { APP_MODE: 'staging' }, /APP_MODE must be either/],
    ['PORT=99999', { PORT: '99999' }, /PORT must be an integer/],
    ['PVE_TIMEOUT_MS=abc', { PVE_TIMEOUT_MS: 'abc' }, /PVE_TIMEOUT_MS must be an integer/],
    ['COMPOSE_PROJECTS_ROOT=/', { COMPOSE_PROJECTS_ROOT: '/' }, /COMPOSE_PROJECTS_ROOT must be a non-root absolute path/],
    ['NEXUS_WEBHOOK_URL=http://...', { NEXUS_WEBHOOK_URL: 'http://hooks.example.com/notify' }, /NEXUS_WEBHOOK_URL must use HTTPS/],
    ['invalid NEXUS_WEBHOOK_FORMAT', { NEXUS_WEBHOOK_FORMAT: 'slack' }, /NEXUS_WEBHOOK_FORMAT must be one of/],
    ['auto-detected Telegram URL without chat ID', { NEXUS_WEBHOOK_URL: 'https://api.telegram.org/bot123/sendMessage', NEXUS_WEBHOOK_FORMAT: 'auto', NEXUS_TELEGRAM_CHAT_ID: '' }, /NEXUS_TELEGRAM_CHAT_ID is required/],
    ['ALERT_CPU_THRESHOLD=101', { ALERT_CPU_THRESHOLD: '101' }, /ALERT_CPU_THRESHOLD must be between 1 and 100/],
    ['PVE_URL with path /api2/json', { ...baseLive, PVE_URL: 'https://127.0.0.1:8006/api2/json' }, /PVE_URL must contain only the HTTPS origin/],
    ['invalid PVE_TOKEN_ID', { ...baseLive, PVE_TOKEN_ID: 'not-a-valid-token' }, /PVE_TOKEN_ID must look like user@realm!tokenname/],
  ];

  for (const [label, envOverrides, pattern] of rejections) {
    const result = runCfg(envOverrides);
    assert.notEqual(result.status, 0, `Expected rejection for ${label}`);
    assert.match(result.stderr, pattern, `Unexpected error for ${label}: ${result.stderr}`);
  }

  const acceptTrue = runCfg({ ...baseLive, TRUST_PROXY: 'true' });
  assert.equal(acceptTrue.status, 0, acceptTrue.stderr);
  assert.deepEqual(JSON.parse(acceptTrue.stdout), { trustProxy: true, mode: 'live' });

  const acceptIp = runCfg({ ...baseLive, TRUST_PROXY: '127.0.0.1' });
  assert.equal(acceptIp.status, 0, acceptIp.stderr);
  assert.deepEqual(JSON.parse(acceptIp.stdout), { trustProxy: ['127.0.0.1'], mode: 'live' });
});

test('live src/server.js HTTP/WS integration (TRUST_PROXY=false)', { skip: OPENSSL_SKIP }, async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-srv-cert-a-'));
  const certs = generateSelfSignedCert(OPENSSL_BIN, tempDir);
  const pveMock = await listenHttps({ key: certs.key, cert: certs.cert }, (_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ data: [] }));
  });
  let srv;
  try {
    srv = await startLiveServer({ trustProxy: false, pveUrl: pveMock.url, pveCaFile: certs.certPath });

    // Malformed Host header returns 400 without crashing the server
    const badHostResp = await rawTcpExchange(srv.port, 'GET /api/health HTTP/1.1\r\nHost: bad host:99999\r\nConnection: close\r\n\r\n');
    assert.match(badHostResp, /^HTTP\/1\.1 400 /);
    const afterBadHost = await httpRequest({ port: srv.port, path: '/api/health' });
    assert.equal(afterBadHost.status, 200);

    // TRUST_PROXY=false ignores X-Forwarded-For; 8 wrong logins trigger 429 with numeric Retry-After
    for (let i = 1; i <= 8; i++) {
      const fail = await httpRequest({
        port: srv.port,
        method: 'POST',
        path: '/api/auth/login',
        headers: { Origin: srv.origin, 'X-Forwarded-For': `198.51.100.${i}` },
        body: { username: 'admin', password: `wrong-password-${i}` },
      });
      assert.equal(fail.status, 401, `Attempt ${i} should return 401`);
    }
    const blocked = await httpRequest({
      port: srv.port,
      method: 'POST',
      path: '/api/auth/login',
      headers: { Origin: srv.origin, 'X-Forwarded-For': '198.51.100.99' },
      body: { username: 'admin', password: 'wrong-password-9' },
    });
    assert.equal(blocked.status, 429);
    assert.match(String(blocked.headers['retry-after'] || ''), /^\d+$/);
    assert.ok(Number(blocked.headers['retry-after']) >= 1);
  } finally {
    if (srv) await srv.stop();
    await closeServer(pveMock.server);
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('live src/server.js automation tick with missing readings', { skip: OPENSSL_SKIP }, async (t) => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-srv-cert-c-'));
  const certs = generateSelfSignedCert(OPENSSL_BIN, tempDir);
  const GIB = 1024 ** 3;
  const backupTask = 'UPID:pve3:0000AAAA:00000001:00000001:vzdump:101:root@pam:';
  const pveMock = await listenHttps({ key: certs.key, cert: certs.cert }, (req, res) => {
    const route = new URL(req.url || '/', 'https://127.0.0.1').pathname.replace('/api2/json', '');
    const data = {
      // pve1 refuses /status, pve2 is offline and pve3 answers everything.
      '/nodes': [
        { node: 'pve1', status: 'online', cpu: 0.375, maxcpu: 8, mem: 15 * GIB, maxmem: 16 * GIB, uptime: 3600 },
        { node: 'pve2', status: 'offline' },
        { node: 'pve3', status: 'online', cpu: 0.97, maxcpu: 8, mem: 4 * GIB, maxmem: 16 * GIB, uptime: 7200 },
      ],
      '/nodes/pve3/status': { cpu: 0.97, memory: { used: 4 * GIB, total: 16 * GIB }, uptime: 7200 },
      [`/nodes/pve3/tasks/${encodeURIComponent(backupTask)}/status`]: { status: 'stopped', exitstatus: 'job errors' },
      '/cluster/resources': [
        { id: 'storage/pve1/nas', type: 'storage', storage: 'nas', node: 'pve1', status: 'unknown' },
        { id: 'storage/pve1/local', type: 'storage', storage: 'local', node: 'pve1', status: 'available', disk: 10 * GIB, maxdisk: 100 * GIB },
      ],
    }[route];
    res.writeHead(data ? 200 : 403, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ data: data ?? null }));
  });
  const active = [['pve1', 'memory'], ['pve1', 'storage', 'nas'], ['pve1', 'storage', 'local'], ['pve2', 'cpu'], ['pve2', 'memory']];
  let srv;
  try {
    srv = await startLiveServer({
      pveUrl: pveMock.url,
      pveCaFile: certs.certPath,
      dataFiles: {
        'backup-policies.json': [{ id: '00000000-0000-4000-8000-000000000001', node: 'pve3', type: 'qemu', vmid: 101, storage: 'nas', mode: 'snapshot', time: '03:00', days: [0], label: 'Weekly', enabled: false, lastRunAt: new Date().toISOString(), lastResult: 'accepted', lastTask: backupTask }],
        'alert-state.json': Object.fromEntries(active.map((parts) => [parts.join(':'), true])),
        'alerts.json': active.map(([node, metric, target]) => ({ id: [node, metric, target].filter(Boolean).join(':'), type: 'threshold-exceeded', node, metric, ...(target ? { target } : {}), value: 95, threshold: 90, at: '2026-12-30T12:00:00.000Z', resolvedAt: null })),
      },
    });
    const read = (name) => fs.readFileSync(path.join(srv.dataDir, name), 'utf8');
    // The tick handles pve3 last, so its new CPU alert marks the end of the first tick.
    const deadline = Date.now() + 10000;
    let alerts = [];
    while (!alerts.some((alert) => alert.node === 'pve3')) {
      assert.ok(Date.now() < deadline, `No pve3 alert: ${srv.getLogs()}`);
      await new Promise((r) => setTimeout(r, 50));
      alerts = JSON.parse(read('alerts.json'));
    }
    await t.test('metrics fall back to the /nodes values and leave out offline nodes', () => {
      const metrics = read('metrics.jsonl').trim().split('\n').map((line) => JSON.parse(line));
      assert.deepEqual(metrics.map(({ node, cpu, memoryPercent, uptime }) => ({ node, cpu, memoryPercent, uptime })), [
        { node: 'pve1', cpu: 37.5, memoryPercent: 93.75, uptime: 3600 },
        { node: 'pve3', cpu: 97, memoryPercent: 25, uptime: 7200 },
      ]);
    });
    await t.test('only an alert with a real reading below its threshold is resolved', () => {
      assert.deepEqual(alerts.filter((alert) => alert.resolvedAt).map((alert) => alert.id), ['pve1:storage:local']);
    });
    await t.test('a scheduled backup that failed after it started is saved and logged as failed', () => {
      assert.equal(JSON.parse(read('backup-policies.json'))[0].lastOutcome, 'job errors');
      const [entry] = read('audit.jsonl').trim().split('\n').map((line) => JSON.parse(line));
      assert.deepEqual([entry.action, entry.target, entry.outcome, entry.detail], ['automation.backup.failed', 'pve3/101', 'failed', 'Weekly']);
    });
  } finally {
    if (srv) await srv.stop();
    await closeServer(pveMock.server);
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});

test('live src/server.js says how a slow Docker stop stands and which clock schedules run on', async (t) => {
  const socketPath = path.join(os.tmpdir(), `nexus-docker-route-${process.pid}.sock`);
  const engine = http.createServer((req, res) => {
    if (req.url === '/version') return res.end(JSON.stringify({ ApiVersion: '1.53', MinAPIVersion: '1.44' }));
    if (req.url.includes('/stop')) return undefined; // Docker answers once the container has stopped
    res.writeHead(500);
    return res.end(JSON.stringify({ message: 'no space left on device' }));
  });
  await new Promise((resolve) => engine.listen(socketPath, resolve));
  t.after(async () => {
    await closeServer(engine);
    fs.rmSync(socketPath, { force: true });
  });
  // NEXUS waits 30 seconds for Docker; this makes them 0.3.
  const hurry = `import timers from 'node:timers/promises';
    import { syncBuiltinESMExports } from 'node:module';
    const wait = timers.setTimeout;
    timers.setTimeout = (ms, ...rest) => wait(ms / 100, ...rest);
    syncBuiltinESMExports();`;
  const srv = await startLiveServer({
    extraEnv: { DOCKER_SOCKET_PATH: socketPath, TZ: 'GMT+2' }, // read the POSIX way: two hours behind UTC
    nodeArgs: ['--import', `data:text/javascript,${encodeURIComponent(hurry)}`],
  });
  t.after(() => srv.stop());
  const login = await httpRequest({ port: srv.port, method: 'POST', path: '/api/auth/login', headers: { Origin: srv.origin }, body: { username: 'admin', password: TEST_PASSWORD } });
  const headers = { Origin: srv.origin, Cookie: parseCookiePair(login.headers['set-cookie']) };
  const act = (action) => httpRequest({ port: srv.port, method: 'POST', path: `/api/docker/containers/web/${action}`, headers, body: {} });

  const stop = await act('stop');
  assert.equal(stop.status, 202);
  assert.equal(stop.json.pending, true);
  const restart = await act('restart');
  assert.equal(restart.status, 400);
  assert.match(restart.json.error, /no space left on device/);
  const audit = await httpRequest({ port: srv.port, path: '/api/audit', headers });
  const outcome = (action) => audit.json.events.find((event) => event.action === action).outcome;
  assert.equal(outcome('docker.stop'), 'sent');
  assert.equal(outcome('docker.restart'), 'rejected');

  const automation = await httpRequest({ port: srv.port, path: '/api/automation', headers });
  assert.equal(automation.json.utcOffsetMinutes, -120);
});

test('live src/server.js HTTP/WS integration (TRUST_PROXY=true, CRUD, state import/export, logout-all, WS)', { skip: OPENSSL_SKIP }, async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-srv-cert-b-'));
  const certs = generateSelfSignedCert(OPENSSL_BIN, tempDir);
  const pveMock = await listenHttps({ key: certs.key, cert: certs.cert }, (_req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ data: [] }));
  });
  let srv;
  try {
    srv = await startLiveServer({ trustProxy: true, pveUrl: pveMock.url, pveCaFile: certs.certPath });

    // TRUST_PROXY=true separates rate-limit buckets by X-Forwarded-For
    for (let i = 1; i <= 8; i++) {
      const fail = await httpRequest({
        port: srv.port,
        method: 'POST',
        path: '/api/auth/login',
        headers: { Origin: srv.origin, 'X-Forwarded-For': '203.0.113.10' },
        body: { username: 'admin', password: 'wrong-password' },
      });
      assert.equal(fail.status, 401);
    }
    const rateLimited = await httpRequest({
      port: srv.port,
      method: 'POST',
      path: '/api/auth/login',
      headers: { Origin: srv.origin, 'X-Forwarded-For': '203.0.113.10' },
      body: { username: 'admin', password: 'wrong-password' },
    });
    assert.equal(rateLimited.status, 429);
    assert.match(String(rateLimited.headers['retry-after'] || ''), /^\d+$/);

    const otherIpFail = await httpRequest({
      port: srv.port,
      method: 'POST',
      path: '/api/auth/login',
      headers: { Origin: srv.origin, 'X-Forwarded-For': '203.0.113.11' },
      body: { username: 'admin', password: 'wrong-password' },
    });
    assert.equal(otherIpFail.status, 401);

    // Valid login
    const login = await httpRequest({
      port: srv.port,
      method: 'POST',
      path: '/api/auth/login',
      headers: { Origin: srv.origin, 'X-Forwarded-For': '203.0.113.12' },
      body: { username: 'admin', password: TEST_PASSWORD },
    });
    assert.equal(login.status, 200);
    const cookie = parseCookiePair(login.headers['set-cookie']);
    assert.match(cookie, /^nexus_session=.+/);

    // /api/bookmarks POST -> GET -> PATCH -> DELETE
    const createdBm = await httpRequest({
      port: srv.port,
      method: 'POST',
      path: '/api/bookmarks',
      headers: { Origin: srv.origin, Cookie: cookie },
      body: { name: 'Grafana', url: 'https://grafana.local', description: 'Metrics UI', category: 'Tools', icon: 'server' },
    });
    assert.equal(createdBm.status, 201);
    const bmId = createdBm.json.bookmark.id;
    assert.ok(bmId);

    const listedBm = await httpRequest({ port: srv.port, path: '/api/bookmarks', headers: { Cookie: cookie } });
    assert.equal(listedBm.status, 200);
    assert.equal(listedBm.json.bookmarks.some((b) => b.id === bmId), true);

    const patchedBm = await httpRequest({
      port: srv.port,
      method: 'PATCH',
      path: `/api/bookmarks/${bmId}`,
      headers: { Origin: srv.origin, Cookie: cookie },
      body: { name: 'Grafana Prod', category: 'Apps' },
    });
    assert.equal(patchedBm.status, 200);
    assert.equal(patchedBm.json.bookmark.name, 'Grafana Prod');
    assert.equal(patchedBm.json.bookmark.category, 'Apps');

    const deletedBm = await httpRequest({
      port: srv.port,
      method: 'DELETE',
      path: `/api/bookmarks/${bmId}`,
      headers: { Origin: srv.origin, Cookie: cookie },
    });
    assert.equal(deletedBm.status, 200);
    assert.equal(deletedBm.json.deleted, true);

    const afterDeleteBm = await httpRequest({ port: srv.port, path: '/api/bookmarks', headers: { Cookie: cookie } });
    assert.equal(afterDeleteBm.status, 200);
    assert.equal(afterDeleteBm.json.bookmarks.some((b) => b.id === bmId), false);

    // Seed one bookmark, backup policy, and maintenance window for export/import verification
    const existingStartAt = new Date(Date.now() + 2 * 3600_000).toISOString();
    const newStartAt = new Date(Date.now() + 4 * 3600_000).toISOString();
    assert.equal((await httpRequest({
      port: srv.port,
      method: 'POST',
      path: '/api/bookmarks',
      headers: { Origin: srv.origin, Cookie: cookie },
      body: { name: 'Existing App', url: 'https://existing.local', category: 'Apps', icon: 'globe' },
    })).status, 201);
    assert.equal((await httpRequest({
      port: srv.port,
      method: 'POST',
      path: '/api/automation/backup-policies',
      headers: { Origin: srv.origin, Cookie: cookie },
      body: { node: 'pve1', type: 'qemu', vmid: 101, storage: 'local', mode: 'snapshot', time: '02:30', days: [1, 3], label: 'Existing Policy' },
    })).status, 201);
    assert.equal((await httpRequest({
      port: srv.port,
      method: 'POST',
      path: '/api/automation/maintenance-windows',
      headers: { Origin: srv.origin, Cookie: cookie },
      body: { node: 'pve1', label: 'Existing Window', startAt: existingStartAt, durationMinutes: 60, notes: 'Patch host' },
    })).status, 201);

    // /api/export-state contains no secrets
    const exported = await httpRequest({ port: srv.port, path: '/api/export-state', headers: { Cookie: cookie } });
    assert.equal(exported.status, 200);
    assert.equal(exported.raw.includes('SESSION_SECRET'), false);
    assert.equal(exported.raw.includes('PVE_TOKEN_SECRET'), false);
    assert.equal(exported.raw.includes(TEST_SESSION_SECRET), false);
    assert.equal(exported.raw.includes(TEST_PVE_TOKEN_SECRET), false);
    assert.equal(exported.raw.includes(srv.passwordHash), false);
    assert.equal(exported.json.bookmarks.length, 1);
    assert.equal(exported.json.backupPolicies.length, 1);
    assert.equal(exported.json.maintenanceWindows.length, 1);

    // /api/import-state imports new items and skips duplicates
    const imported = await httpRequest({
      port: srv.port,
      method: 'POST',
      path: '/api/import-state',
      headers: { Origin: srv.origin, Cookie: cookie },
      body: {
        bookmarks: [
          { name: 'Existing App Dup', url: 'https://existing.local/', category: 'Apps', icon: 'globe' },
          { name: 'New App', url: 'https://new.local', category: 'Tools', icon: 'wrench' },
        ],
        backupPolicies: [
          { node: 'pve1', type: 'qemu', vmid: 101, storage: 'local', mode: 'snapshot', time: '02:30', days: [3, 1], label: 'Dup Policy' },
          { node: 'pve1', type: 'lxc', vmid: 202, storage: 'local', mode: 'snapshot', time: '04:00', days: [0], label: 'New Policy' },
        ],
        maintenanceWindows: [
          { node: 'pve1', label: 'Existing Window', startAt: existingStartAt, durationMinutes: 60, notes: 'Duplicate' },
          { node: 'pve1', label: 'New Window', startAt: newStartAt, durationMinutes: 30, notes: 'Reboot' },
        ],
      },
    });
    assert.equal(imported.status, 200);
    assert.deepEqual(imported.json.summary, {
      bookmarks: { imported: 1, skipped: 1 },
      backupPolicies: { imported: 1, skipped: 1 },
      maintenanceWindows: { imported: 1, skipped: 1 },
    });

    const afterImport = await httpRequest({ port: srv.port, path: '/api/export-state', headers: { Cookie: cookie } });
    assert.equal(afterImport.json.bookmarks.length, 2);
    assert.equal(afterImport.json.backupPolicies.length, 2);
    assert.equal(afterImport.json.maintenanceWindows.length, 2);

    // An export carries its history along and outgrows the normal limit, which stays in place for everything else
    const post = (reqPath, body) => httpRequest({ port: srv.port, method: 'POST', path: reqPath, headers: { Origin: srv.origin, Cookie: cookie }, body });
    const history = 'x'.repeat(100 * 1024);
    assert.equal((await post('/api/import-state', { ...afterImport.json, audit: [{ detail: history }] })).status, 200);
    const oversized = await post('/api/bookmarks', { name: 'Big', url: 'https://big.local', description: history });
    assert.match(oversized.json.error, /too large/);
    assert.equal((await post('/api/import-state', { audit: [{ detail: 'x'.repeat(1024 * 1024) }] })).status, 413);

    // Raw WebSocket upgrade rejections on /api/console/ws
    const wsKey = randomBytes(16).toString('base64');
    const buildWsUpgrade = (qs = '', extraHeaders = []) => [
      `GET /api/console/ws${qs} HTTP/1.1`,
      `Host: 127.0.0.1:${srv.port}`,
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Key: ${wsKey}`,
      'Sec-WebSocket-Version: 13',
      ...extraHeaders,
      '',
      '',
    ].join('\r\n');

    const wsUnauth = await rawTcpExchange(srv.port, buildWsUpgrade(`?session=${'a'.repeat(64)}`, [`Origin: ${srv.origin}`]));
    assert.match(wsUnauth, /^HTTP\/1\.1 401 /);

    const wsBadOrigin = await rawTcpExchange(srv.port, buildWsUpgrade(`?session=${'a'.repeat(64)}`, [`Cookie: ${cookie}`, 'Origin: https://evil.example']));
    assert.match(wsBadOrigin, /^HTTP\/1\.1 403 /);

    const wsBadSessionId = await rawTcpExchange(srv.port, buildWsUpgrade('?session=not-hex', [`Cookie: ${cookie}`, `Origin: ${srv.origin}`]));
    assert.match(wsBadSessionId, /^HTTP\/1\.1 400 /);

    const wsUnknownSession = await rawTcpExchange(srv.port, buildWsUpgrade(`?session=${'a'.repeat(64)}`, [`Cookie: ${cookie}`, `Origin: ${srv.origin}`]));
    assert.match(wsUnknownSession, /^HTTP\/1\.1 410 /);

    // /api/auth/logout-all issues a new valid cookie and invalidates the old cookie
    const logoutAll = await httpRequest({
      port: srv.port,
      method: 'POST',
      path: '/api/auth/logout-all',
      headers: { Origin: srv.origin, Cookie: cookie },
    });
    assert.equal(logoutAll.status, 200);
    assert.equal(logoutAll.json.ok, true);
    assert.ok(logoutAll.json.revoked >= 1);
    assert.equal(logoutAll.json.activeSessions, 1);
    const newCookie = parseCookiePair(logoutAll.headers['set-cookie']);
    assert.match(newCookie, /^nexus_session=.+/);
    assert.notEqual(newCookie, cookie);

    const oldStatus = await httpRequest({ port: srv.port, path: '/api/status', headers: { Cookie: cookie } });
    assert.equal(oldStatus.status, 401);
    const newStatus = await httpRequest({ port: srv.port, path: '/api/status', headers: { Cookie: newCookie } });
    assert.equal(newStatus.status, 200);
    assert.equal(newStatus.json.pveTimeoutMs, 8000);
  } finally {
    if (srv) await srv.stop();
    await closeServer(pveMock.server);
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
