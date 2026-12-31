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
    if (req.url === '/v1.53/images/json?all=1') return res.end(JSON.stringify([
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
