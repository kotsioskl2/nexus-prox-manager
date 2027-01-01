import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';

const socketPath = `/tmp/nexus-docker-test-${process.pid}.sock`;
process.env.DOCKER_SOCKET_PATH = socketPath;
const docker = await import('../src/docker.js?socket-test');

const sampleId = 'a'.repeat(64);
const container = {
  Id: sampleId,
  Names: ['/web'],
  Image: 'nginx:stable',
  ImageID: 'sha256:example',
  State: 'running',
  Status: 'Up 2 hours',
  Ports: [{ PrivatePort: 80, PublicPort: 8080, Type: 'tcp', IP: '0.0.0.0' }],
  Labels: { 'com.docker.compose.project': 'edge', 'com.docker.compose.service': 'web', 'example.secret': 'do-not-return' },
};

let actions = [];
let socketServer;

test('Docker container configuration accepts only bounded resource limits and restart policy values', () => {
  const valid = docker.validateDockerContainerConfiguration({ memoryLimitMb: 512, cpuLimit: 1.5, restartPolicy: 'on-failure', maxRestartRetries: 4 });
  assert.deepEqual(valid, { Memory: 512 * 1024 * 1024, NanoCpus: 1_500_000_000, RestartPolicy: { Name: 'on-failure', MaximumRetryCount: 4 } });
  assert.deepEqual(docker.validateDockerContainerConfiguration({ memoryLimitMb: 0, cpuLimit: 0, restartPolicy: 'unless-stopped', maxRestartRetries: 0 }), { Memory: 0, NanoCpus: 0, RestartPolicy: { Name: 'unless-stopped', MaximumRetryCount: 0 } });
  assert.throws(() => docker.validateDockerContainerConfiguration({ memoryLimitMb: -1, cpuLimit: 1, restartPolicy: 'always' }), /Memory limit/);
  assert.throws(() => docker.validateDockerContainerConfiguration({ memoryLimitMb: 512, cpuLimit: 0.15, restartPolicy: 'always' }), /CPU limit/);
  assert.throws(() => docker.validateDockerContainerConfiguration({ memoryLimitMb: 512, cpuLimit: 1, restartPolicy: 'restart-everything' }), /restart policy/);
  assert.throws(() => docker.validateDockerContainerConfiguration({ memoryLimitMb: 512, cpuLimit: 1, restartPolicy: 'always', maxRestartRetries: 2 }), /only be set/);
  assert.throws(() => docker.validateDockerContainerConfiguration({ memoryLimitMb: 512, cpuLimit: 1, restartPolicy: 'on-failure', maxRestartRetries: 99 }), /between 0 and 20/);
});

test('Docker adapter talks to an allow-listed mock Engine API over a Unix socket', async t => {
  try { fs.unlinkSync(socketPath); } catch {}
  socketServer = http.createServer((req, res) => {
    if (req.url === '/version') return res.end(JSON.stringify({ Version: '29.2', ApiVersion: '1.53', MinAPIVersion: '1.44' }));
    if (req.url === '/v1.53/info') return res.end(JSON.stringify({ Name: 'test-engine', Containers: 1, ContainersRunning: 1, ContainersStopped: 0 }));
    if (req.url === '/v1.53/containers/json?all=1') return res.end(JSON.stringify([container, { ...container, Id: 'b'.repeat(64), Names: ['/stopped-worker'], Image: 'alpine:latest', State: 'exited', Status: 'Exited (0) 2 days ago', Labels: {} }]));
    if (req.url === '/v1.53/images/json') return res.end(JSON.stringify([
      { Id: 'sha256:0123456789abcdef0123', RepoTags: ['nginx:stable', '<none>:<none>'], RepoDigests: ['docker.io/library/nginx@sha256:' + '1'.repeat(64)], Size: 1048576, VirtualSize: 1048576, Created: 123456, Containers: 1 },
      { Id: 'sha256:abcdef0123456789abcd', RepoTags: ['alpine:latest'], RepoDigests: ['docker.io/library/alpine@sha256:' + '2'.repeat(64)], Size: 2097152, VirtualSize: 2097152, Created: 123456, Containers: 0 },
      { Id: 'sha256:11111111111111111111', RepoTags: ['ghcr.io/acme/private:latest'], RepoDigests: ['ghcr.io/acme/private@sha256:' + '4'.repeat(64)], Size: 2097152, VirtualSize: 2097152, Created: 123456, Containers: 0 },
      { Id: 'sha256:22222222222222222222', RepoTags: ['multiarch:latest'], RepoDigests: ['docker.io/library/multiarch@sha256:' + '5'.repeat(64)], Size: 2097152, VirtualSize: 2097152, Created: 123456, Containers: 0 },
    ]));
    if (req.url === '/v1.53/system/df') return res.end(JSON.stringify({ LayersSize: 3145728, Images: [], Containers: [], Volumes: [], BuildCache: [] }));
    if (req.url === '/v1.53/distribution/docker.io/library/nginx:stable/json') { assert.equal(req.headers['x-registry-auth'], 'e30'); return res.end(JSON.stringify({ Descriptor: { Digest: 'sha256:' + '1'.repeat(64) }, Platforms: [{ OS: 'linux', Architecture: 'amd64' }] })); }
    if (req.url === '/v1.53/distribution/docker.io/library/alpine:latest/json') return res.end(JSON.stringify({ Descriptor: { Digest: 'sha256:' + '3'.repeat(64) }, Platforms: [{ OS: 'linux', Architecture: 'amd64' }] }));
    if (req.url === '/v1.53/distribution/ghcr.io/acme/private:latest/json') { res.writeHead(401); return res.end(JSON.stringify({ message: 'unauthorized' })); }
    if (req.url === '/v1.53/distribution/docker.io/library/multiarch:latest/json') return res.end(JSON.stringify({ Descriptor: { Digest: 'sha256:' + '6'.repeat(64) }, Platforms: [{ OS: 'linux', Architecture: 'amd64' }, { OS: 'linux', Architecture: 'arm64' }] }));
    if (req.url === `/v1.53/containers/${sampleId}/json`) return res.end(JSON.stringify({ Id: sampleId, Name: '/web', Config: { Image: 'nginx:stable', Hostname: 'web', Labels: { 'com.docker.compose.project': 'edge', 'sensitive': 'not-for-ui' } }, State: { Status: 'running' }, HostConfig: { RestartPolicy: { Name: 'unless-stopped', MaximumRetryCount: 0 }, Memory: 536870912, NanoCpus: 0, CpuQuota: 50000, CpuPeriod: 100000, NetworkMode: 'bridge' }, Mounts: [], NetworkSettings: { Networks: { bridge: {} }, Ports: {} } }));
    if (req.url === `/v1.53/containers/${sampleId}/update` && req.method === 'POST') {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        actions.push({ path: req.url, body: JSON.parse(body) });
        res.end(JSON.stringify({ Warnings: [] }));
      });
      return;
    }
    if (req.url === `/v1.53/containers/${sampleId}/stats?stream=false`) return res.end(JSON.stringify({ cpu_stats: { cpu_usage: { total_usage: 200 }, system_cpu_usage: 2000, online_cpus: 2 }, precpu_stats: { cpu_usage: { total_usage: 100 }, system_cpu_usage: 1000 }, memory_stats: { usage: 1000, limit: 4000, stats: { inactive_file: 100 } }, networks: { eth0: { rx_bytes: 10, tx_bytes: 20 } } }));
    if (req.url === `/v1.53/containers/${sampleId}/logs?stdout=1&stderr=1&timestamps=1&tail=100`) {
      const payload = Buffer.from('mock log line\n');
      const header = Buffer.alloc(8); header[0] = 1; header.writeUInt32BE(payload.length, 4);
      res.writeHead(200, { 'Content-Type': 'application/vnd.docker.raw-stream' });
      return res.end(Buffer.concat([header, payload]));
    }
    if (/^\/v1\.53\/containers\/[a-f0-9]{64}\/(start|stop\?t=10|restart)$/.test(req.url)) {
      actions.push(`${req.method} ${req.url}`);
      res.writeHead(204); return res.end();
    }
    res.writeHead(404); res.end(JSON.stringify({ message: `Unhandled mock path ${req.url}` }));
  });
  await new Promise((resolve, reject) => { socketServer.once('error', reject); socketServer.listen(socketPath, resolve); });
  t.after(async () => {
    await new Promise(resolve => socketServer.close(resolve));
    try { fs.unlinkSync(socketPath); } catch {}
  });

  const status = await docker.getDockerStatus();
  assert.equal(status.available, true, status.message || 'Docker unavailable');
  assert.equal(status.name, 'test-engine');
  assert.equal(status.apiVersion, 'v1.53', 'adapter negotiates with the Docker Engine API range');

  const inventory = await docker.listDockerContainers();
  assert.equal(inventory.length, 2);
  assert.equal(inventory.find(item => item.name === 'web').composeProject, 'edge');
  const images = await docker.listDockerImages();
  assert.equal(images.length, 4);
  assert.deepEqual(images[0].tags, ['nginx:stable']);
  assert.equal(images[0].size, 1048576);
  const imageUpdates = await docker.listDockerImageUpdates();
  assert.equal(imageUpdates.summary.checked, 4);
  assert.equal(imageUpdates.summary.upToDate, 1);
  assert.equal(imageUpdates.summary.updateAvailable, 1);
  assert.equal(imageUpdates.summary.review, 1);
  assert.equal(imageUpdates.summary.unresolved, 1);
  assert.equal(imageUpdates.automaticPullEnabled, false);
  assert.equal(imageUpdates.items.find(item => item.reference === 'docker.io/library/nginx:stable').status, 'up-to-date');
  assert.equal(imageUpdates.items.find(item => item.reference === 'docker.io/library/alpine:latest').status, 'update-available');
  assert.equal(imageUpdates.items.find(item => item.reference === 'docker.io/library/multiarch:latest').status, 'review');
  assert.equal(imageUpdates.items.find(item => item.reference === 'ghcr.io/acme/private:latest').status, 'authentication-required');
  const maintenance = await docker.getDockerMaintenance();
  assert.equal(maintenance.summary.unusedImageCount, 3);
  assert.equal(maintenance.summary.stoppedContainerCount, 1);
  assert.equal(maintenance.summary.unusedImageBytes, 6291456);
  assert.equal(maintenance.destructiveActionsEnabled, false);
  assert.ok(maintenance.recommendations.some(item => item.code === 'unused-images'));
  assert.equal(maintenance.diskUsage.LayersSize, 3145728);
  assert.equal('labels' in inventory[0], false, 'arbitrary Docker labels are not forwarded to the browser');

  const details = await docker.getDockerContainerDetails(sampleId);
  assert.equal(details.name, 'web');
  assert.equal(details.config.memoryLimitBytes, 536870912);
  assert.equal(details.config.cpuLimit, 0.5, 'legacy CFS quota and period settings are normalized as CPU cores');
  assert.equal(details.config.restartPolicy, 'unless-stopped');
  assert.equal(details.stats.memoryUsage, 900);
  assert.equal(details.stats.networkRx, 10);
  assert.equal('labels' in details.config, false);

  const logs = await docker.getDockerContainerLogs({ id: sampleId });
  assert.match(logs.logs, /mock log line/);

  await docker.performDockerAction({ id: sampleId, action: 'restart' });
  assert.ok(actions.includes(`POST /v1.53/containers/${sampleId}/restart`));
  const updated = await docker.updateDockerContainerConfiguration({ id: sampleId, memoryLimitMb: 768, cpuLimit: 2, restartPolicy: 'on-failure', maxRestartRetries: 5, confirmation: 'UPDATE web' });
  assert.equal(updated.accepted, true);
  assert.deepEqual(updated.configuration, { Memory: 768 * 1024 * 1024, NanoCpus: 2_000_000_000, RestartPolicy: { Name: 'on-failure', MaximumRetryCount: 5 } });
  const updateCall = actions.find(item => typeof item === 'object' && item.path === `/v1.53/containers/${sampleId}/update`);
  assert.deepEqual(updateCall.body, updated.configuration);
  await assert.rejects(docker.updateDockerContainerConfiguration({ id: sampleId, memoryLimitMb: 768, cpuLimit: 2, restartPolicy: 'always', confirmation: 'wrong' }), /Type UPDATE web/);
  assert.throws(() => docker.dockerInternals.safeContainerId('../etc/passwd'));
  assert.equal(docker.dockerInternals.canonicalTag('nginx'), 'docker.io/library/nginx:latest');
  assert.equal(docker.dockerInternals.canonicalTag('ghcr.io/acme/app:stable'), 'ghcr.io/acme/app:stable');
  assert.throws(() => docker.dockerInternals.canonicalTag('image name:latest'));
});

test('a container that is slow to stop, or already started, is not a failure; a real Docker error is one', async t => {
  try { fs.unlinkSync(socketPath); } catch {}
  let hungUp = false;
  const engine = http.createServer((req, res) => {
    if (req.url === '/version') return res.end(JSON.stringify({ Version: '29.2', ApiVersion: '1.53', MinAPIVersion: '1.44' }));
    if (req.url === `/v1.53/containers/${sampleId}/stop?t=10`) return res.on('close', () => { hungUp = true; }); // Docker answers once it has stopped
    if (req.url.endsWith('/start')) { res.writeHead(304); return res.end(); }
    res.writeHead(500); return res.end(JSON.stringify({ message: 'no space left on device' }));
  });
  await new Promise((resolve, reject) => { engine.once('error', reject); engine.listen(socketPath, resolve); });
  t.after(async () => {
    engine.closeAllConnections();
    await new Promise(resolve => engine.close(resolve));
    try { fs.unlinkSync(socketPath); } catch {}
  });
  const adapter = await import('../src/docker.js?slow-stop');

  assert.deepEqual(await adapter.performDockerAction({ id: sampleId, action: 'stop', waitMs: 50 }), { accepted: true, id: sampleId, action: 'stop', pending: true });
  assert.equal(hungUp, false, 'the request stays open, because hanging up could cut the stop short');
  assert.deepEqual(await adapter.performDockerAction({ id: sampleId, action: 'start' }), { accepted: true, id: sampleId, action: 'start' });
  await assert.rejects(adapter.performDockerAction({ id: sampleId, action: 'restart' }), /no space left on device/);
});

test('a Docker answer that breaks off is an error, not an endless wait', async t => {
  try { fs.unlinkSync(socketPath); } catch {}
  const engine = http.createServer((req, res) => {
    if (req.url === '/version') return res.end(JSON.stringify({ ApiVersion: '1.53', MinAPIVersion: '1.44' }));
    res.writeHead(req.url.includes('/logs') && !req.url.includes(sampleId) ? 404 : 200, { 'content-length': 9000 });
    res.write('[');
    return setTimeout(() => res.socket.destroy(), 20); // Docker restarts
  });
  await new Promise((resolve, reject) => { engine.once('error', reject); engine.listen(socketPath, resolve); });
  t.after(async () => {
    await new Promise(resolve => engine.close(resolve));
    try { fs.unlinkSync(socketPath); } catch {}
  });
  const adapter = await import('../src/docker.js?cut-off');
  const reason = 'Docker closed the connection before its answer was complete.';

  await assert.rejects(adapter.listDockerContainers(), { message: reason });
  for (const id of [sampleId, 'gone']) {
    const error = await new Promise(resolve => adapter.streamDockerContainerLogs({ id, onError: resolve }));
    assert.equal(error.message, reason);
  }
});

test('container health is read from the wording Docker uses', () => {
  const health = Status => docker.normaliseContainer({ ...container, Status }).health;
  assert.equal(health('Up 2 hours (healthy)'), 'healthy');
  assert.equal(health('Up 2 hours (unhealthy)'), 'unhealthy');
  assert.equal(health('Up 5 seconds (health: starting)'), 'starting');
  assert.equal(health('Up 2 hours'), null);
});

test('a limits update reports a limit Docker kept, and stays quiet when everything was applied', async t => {
  try { fs.unlinkSync(socketPath); } catch {}
  const hostConfig = { Memory: 512 * 1024 * 1024, NanoCpus: 1_500_000_000, RestartPolicy: { Name: 'always' } };
  const engine = http.createServer((req, res) => {
    if (req.url === '/version') return res.end(JSON.stringify({ Version: '29.2', ApiVersion: '1.53', MinAPIVersion: '1.44' }));
    if (req.url === `/v1.53/containers/${sampleId}/json`) return res.end(JSON.stringify({ Id: sampleId, Name: '/web', HostConfig: hostConfig }));
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      // An engine that takes 0 as "leave as it is": it answers with success and without a warning.
      for (const [key, value] of Object.entries(JSON.parse(body))) if (value) hostConfig[key] = value;
      res.end(JSON.stringify({ Warnings: [] }));
    });
  });
  await new Promise((resolve, reject) => { engine.once('error', reject); engine.listen(socketPath, resolve); });
  t.after(async () => {
    await new Promise(resolve => engine.close(resolve));
    try { fs.unlinkSync(socketPath); } catch {}
  });
  const adapter = await import('../src/docker.js?limits-read-back');
  const apply = limits => adapter.updateDockerContainerConfiguration({ id: sampleId, restartPolicy: 'always', confirmation: 'UPDATE web', ...limits });

  assert.deepEqual((await apply({ memoryLimitMb: 768, cpuLimit: 2 })).warnings, []);
  assert.deepEqual((await apply({ memoryLimitMb: 0, cpuLimit: 0 })).warnings, [
    'Memory limit not changed: it is still 768 MB.',
    'CPU limit not changed: it is still 2 cores.',
  ]);
});

test('Docker usage figures stay truthful on engines that do not calculate them', async t => {
  const usedId = 'sha256:' + 'a'.repeat(64);
  const unusedId = 'sha256:' + 'b'.repeat(64);
  const digest = char => 'docker.io/library/nginx@sha256:' + char.repeat(64);
  const crashingId = 'c'.repeat(64);
  try { fs.unlinkSync(socketPath); } catch {}
  const engine = http.createServer((req, res) => {
    const reply = value => res.end(JSON.stringify(value));
    // API 1.47 (Docker 27): Containers is always -1, meaning "not calculated".
    if (req.url === '/version') return reply({ Version: '27.5', ApiVersion: '1.47', MinAPIVersion: '1.24' });
    if (req.url === '/v1.47/containers/json?all=1') return reply([
      { ...container, ImageID: usedId },
      { ...container, Id: crashingId, Names: ['/crash-loop'], ImageID: usedId, State: 'restarting', Status: 'Restarting (1) 5 seconds ago' },
      { ...container, Id: 'd'.repeat(64), Names: ['/frozen'], ImageID: usedId, State: 'paused', Status: 'Up 2 hours (Paused)' },
      { ...container, Id: 'e'.repeat(64), Names: ['/done'], ImageID: usedId, State: 'exited', Status: 'Exited (0) 2 days ago' },
    ]);
    if (req.url === '/v1.47/images/json') return reply([
      { Id: usedId, RepoTags: ['nginx:stable'], RepoDigests: ['1', '2', '3', '4'].map(digest), Size: 100, Created: 2, Containers: -1 },
      { Id: unusedId, RepoTags: ['alpine:latest'], RepoDigests: [], Size: 50, Created: 1, Containers: -1 },
    ]);
    if (req.url === '/v1.47/system/df') return reply({});
    if (req.url === '/v1.47/distribution/docker.io/library/nginx:stable/json') return reply({ Descriptor: { Digest: 'sha256:' + '4'.repeat(64) }, Platforms: [{ OS: 'linux' }] });
    if (req.url === '/v1.47/distribution/docker.io/library/alpine:latest/json') return reply({ Descriptor: { Digest: 'sha256:' + '9'.repeat(64) } });
    if (req.url === `/v1.47/containers/${sampleId}/json`) return reply({ Id: sampleId, Name: '/web', HostConfig: { NetworkMode: 'host' } });
    // Docker sends no per-container counters for host networking.
    if (req.url === `/v1.47/containers/${sampleId}/stats?stream=false`) return reply({ cpu_stats: {}, precpu_stats: {}, memory_stats: {} });
    res.writeHead(404); return reply({ message: `Unhandled mock path ${req.url}` });
  });
  await new Promise((resolve, reject) => { engine.once('error', reject); engine.listen(socketPath, resolve); });
  t.after(async () => {
    await new Promise(resolve => engine.close(resolve));
    try { fs.unlinkSync(socketPath); } catch {}
  });
  const old = await import('../src/docker.js?engine-api-1.47');

  const images = await old.listDockerImages();
  assert.deepEqual(images.map(image => image.containers), [4, 0], 'counted from the container list, never -1');

  const { summary } = await old.getDockerMaintenance();
  assert.equal(summary.unusedImageCount, 1);
  assert.equal(summary.unusedImageBytes, 50);
  assert.equal(summary.stoppedContainerCount, 1, 'paused and restarting containers are not stopped');

  const updates = await old.listDockerImageUpdates();
  assert.equal(updates.items.find(item => item.reference === 'docker.io/library/nginx:stable').status, 'up-to-date', 'every recorded digest is compared, not only the first three');

  const { stats } = await old.getDockerContainerDetails(sampleId);
  assert.equal(stats.networkRx, null);
  assert.equal(stats.networkTx, null);
  assert.equal(stats.memoryUsage, null);
});
