import fs from 'node:fs';
import http from 'node:http';
import { setTimeout as delay } from 'node:timers/promises';
import { config } from './config.js';
import { connectionError } from './net.js';

const CLIENT_MAX_API_VERSION = '1.57';
let negotiatedApiVersion = null;
let engineVersionInfo = null;
let negotiationPromise = null;

function compareApiVersion(a, b) {
  const left = String(a).split('.').map(Number), right = String(b).split('.').map(Number);
  return (left[0] - right[0]) || ((left[1] || 0) - (right[1] || 0));
}

async function negotiateApiVersion() {
  if (negotiatedApiVersion) return engineVersionInfo;
  if (!negotiationPromise) {
    negotiationPromise = (async () => {
      const info = await requestDocker('/version', { versioned: false });
      const maximum = info?.ApiVersion;
      const minimum = info?.MinAPIVersion || '1.24';
      if (typeof maximum !== 'string' || !/^\d+\.\d+$/.test(maximum) || !/^\d+\.\d+$/.test(minimum)) {
        throw new Error('Docker Engine returned an invalid API version response.');
      }
      const selected = compareApiVersion(maximum, CLIENT_MAX_API_VERSION) > 0 ? CLIENT_MAX_API_VERSION : maximum;
      if (compareApiVersion(selected, minimum) < 0 || compareApiVersion(selected, '1.24') < 0) {
        throw new Error(`Docker Engine minimum API ${minimum} is newer than the highest API version supported by this NEXUS adapter (${CLIENT_MAX_API_VERSION}).`);
      }
      negotiatedApiVersion = `v${selected}`;
      engineVersionInfo = info;
      return info;
    })().catch(error => { negotiationPromise = null; throw error; });
  }
  return negotiationPromise;
}

function socketPath() {
  const value = config.dockerSocketPath;
  if (!value) throw new Error('Docker integration is not configured. Set DOCKER_SOCKET_PATH and mount the Docker socket using docker-compose.docker.yml.');
  if (!pathIsSafe(value)) throw new Error('DOCKER_SOCKET_PATH must be an absolute Unix socket path.');
  if (!fs.existsSync(value)) throw new Error(`Docker socket not found at ${value}. Check the optional socket mount.`);
  return value;
}
function pathIsSafe(value) { return typeof value === 'string' && value.startsWith('/') && value.length < 240 && !value.includes('\0'); }
function safeContainerId(value) {
  if (typeof value !== 'string' || !/^[a-f0-9]{12,64}$|^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$/.test(value)) throw new Error('Invalid Docker container identifier.');
  return encodeURIComponent(value);
}
async function requestDocker(path, { method = 'GET', body = null, timeoutMs = 7000, raw = false, versioned = true, headers = {} } = {}) {
  let prefix = '';
  if (versioned) {
    const info = await negotiateApiVersion();
    prefix = `/${negotiatedApiVersion}`;
  }
  return new Promise((resolve, reject) => {
    let socket;
    try { socket = socketPath(); } catch (error) { reject(error); return; }
    const payload = body === null ? null : JSON.stringify(body);
    const req = http.request({ socketPath: socket, path: `${prefix}${path}`, method, timeout: timeoutMs, headers: { Accept: 'application/json', ...headers, ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) } : {}) } }, res => {
      const chunks = [];
      let size = 0;
      res.on('error', error => reject(connectionError(error, 'Docker'))); // without this, a cut-off answer never settles
      res.on('data', chunk => {
        size += chunk.length;
        if (size > 4 * 1024 * 1024) { req.destroy(new Error('Docker API response exceeded 4 MB.')); return; }
        chunks.push(chunk);
      });
      res.on('end', () => {
        const rawBuffer = Buffer.concat(chunks);
        const text = rawBuffer.toString('utf8');
        let data = raw ? rawBuffer : null;
        if (!raw && text) { try { data = JSON.parse(text); } catch { data = text; } }
        // 304: the container was already started or stopped, so there was nothing left to do.
        if (res.statusCode !== 304 && ((res.statusCode || 500) < 200 || (res.statusCode || 500) >= 300)) {
          const detail = typeof data === 'string' ? data : data?.message || `HTTP ${res.statusCode}`;
          const error = new Error(`Docker API error: ${detail}`);
          error.statusCode = res.statusCode || 500;
          reject(error);
        } else resolve(data);
      });
    });
    req.on('timeout', () => req.destroy(new Error('Timed out connecting to Docker.')));
    req.on('error', error => reject(connectionError(error, 'Docker')));
    if (payload) req.write(payload);
    req.end();
  });
}

export function normaliseContainer(item) {
  const names = (item.Names || []).map(name => name.replace(/^\//, ''));
  const labels = item.Labels || {};
  const ports = (item.Ports || []).map(port => ({ privatePort: port.PrivatePort, publicPort: port.PublicPort || null, type: port.Type, ip: port.IP || null }));
  // Docker writes "(healthy)" and "(unhealthy)", but "(health: starting)".
  const healthMatch = String(item.Status || '').match(/\((?:health: )?(healthy|unhealthy|starting)\)/i);
  return {
    id: item.Id,
    shortId: String(item.Id || '').slice(0, 12),
    name: names[0] || item.Id?.slice(0, 12) || 'Unnamed container',
    names,
    image: item.Image || 'unknown',
    imageId: item.ImageID || null,
    state: item.State || 'unknown',
    status: item.Status || 'unknown',
    created: item.Created || null,
    ports,
    composeProject: labels['com.docker.compose.project'] || null,
    composeService: labels['com.docker.compose.service'] || null,
    health: healthMatch ? healthMatch[1].toLowerCase() : null,
  };
}

export async function getDockerStatus() {
  if (!config.dockerSocketPath) return { configured: false, available: false, message: 'Docker socket is not configured.' };
  try {
    const version = await negotiateApiVersion();
    const info = await requestDocker('/info');
    return { configured: true, available: true, version: version?.Version || null, apiVersion: negotiatedApiVersion, name: info?.Name || null, containers: info?.Containers ?? null, running: info?.ContainersRunning ?? null, paused: info?.ContainersPaused ?? null, stopped: info?.ContainersStopped ?? null };
  } catch (error) {
    return { configured: true, available: false, message: error.message };
  }
}

export async function listDockerContainers() {
  const data = await requestDocker('/containers/json?all=1');
  if (!Array.isArray(data)) throw new Error('Unexpected Docker container inventory response.');
  return data.map(normaliseContainer).sort((a, b) => a.name.localeCompare(b.name));
}

export async function listDockerImages() {
  // Without all=1: that also lists intermediate build layers, which are neither images nor dangling.
  const [data, containers] = await Promise.all([
    requestDocker('/images/json'),
    requestDocker('/containers/json?all=1').catch(() => null),
  ]);
  if (!Array.isArray(data)) throw new Error('Unexpected Docker image inventory response.');
  // Engines before API 1.51 always report Containers as -1 ("not calculated"), so count them here.
  const countContainers = item => {
    const reported = Number(item.Containers ?? -1);
    if (Number.isInteger(reported) && reported >= 0) return reported;
    return Array.isArray(containers) ? containers.filter(container => container.ImageID === item.Id).length : null;
  };
  return data.map(item => ({
    id: String(item.Id || '').replace(/^sha256:/, '').slice(0, 20),
    imageId: item.Id || '',
    tags: (item.RepoTags || []).filter(tag => tag && tag !== '<none>:<none>'),
    digests: item.RepoDigests || [],
    size: Number(item.Size) || 0,
    virtualSize: Number(item.VirtualSize) || 0,
    created: Number(item.Created) || 0,
    containers: countContainers(item),
  })).sort((a, b) => (b.created || 0) - (a.created || 0));
}

function canonicalRepository(reference) {
  const value = String(reference || '').trim().split('@', 1)[0];
  if (!value || value.length > 255 || !/^[a-zA-Z0-9._:/_-]+$/.test(value)) throw new Error('Invalid image reference.');
  const slash = value.lastIndexOf('/');
  const colon = value.lastIndexOf(':');
  const repository = colon > slash ? value.slice(0, colon) : value;
  const parts = repository.split('/');
  if (parts.some(part => part === '.' || part === '..')) throw new Error('Invalid image repository.');
  const first = parts[0];
  const hasRegistry = parts.length > 1 && (first.includes('.') || first.includes(':') || first === 'localhost');
  let registry = hasRegistry ? first.toLowerCase() : 'docker.io';
  let nameParts = hasRegistry ? parts.slice(1) : parts;
  if (!nameParts.length || nameParts.some(part => !part || part === '.' || part === '..')) throw new Error('Invalid image repository.');
  if (registry === 'index.docker.io') registry = 'docker.io';
  if (registry === 'docker.io' && nameParts.length === 1) nameParts = ['library', ...nameParts];
  return `${registry}/${nameParts.join('/')}`;
}

function canonicalTag(reference) {
  const value = String(reference || '').trim();
  if (!value || value.length > 255 || value.includes('@') || !/^[a-zA-Z0-9._:/_-]+$/.test(value)) throw new Error('Invalid image reference.');
  const slash = value.lastIndexOf('/');
  const colon = value.lastIndexOf(':');
  const tag = colon > slash ? value.slice(colon + 1) : 'latest';
  if (!tag || tag.length > 128 || tag === '.' || tag === '..') throw new Error('Invalid image tag.');
  return `${canonicalRepository(value)}:${tag}`;
}

function distributionPath(reference) {
  return `/distribution/${reference.split('/').map(part => encodeURIComponent(part).replace(/%3A/gi, ':')).join('/')}/json`;
}

async function mapWithConcurrency(items, limit, mapper) {
  const results = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const index = next++;
      if (index >= items.length) return;
      results[index] = await mapper(items[index]);
    }
  });
  await Promise.all(workers);
  return results;
}

/**
 * Read-only remote digest comparison. NEXUS never pulls or restarts images here.
 * Registry authentication is not collected or persisted; private registries are
 * reported as requiring credentials rather than silently treated as current.
 */
export async function listDockerImageUpdates({ maxImages = 40 } = {}) {
  const images = await listDockerImages();
  const candidates = [];
  const seen = new Set();
  for (const image of images) {
    for (const rawTag of image.tags) {
      try {
        const reference = canonicalTag(rawTag);
        if (seen.has(reference)) continue;
        seen.add(reference);
        const repository = canonicalRepository(reference);
        const localDigests = image.digests
          .map(value => String(value).split('@'))
          .filter(parts => {
            if (parts.length !== 2) return false;
            try { return canonicalRepository(parts[0]) === repository; }
            catch { return false; }
          })
          .map(parts => parts[1]);
        candidates.push({ reference, repository, localDigests });
      } catch {
        // Ignore invalid or unusual daemon-provided tag strings; never use them in a request.
      }
    }
  }
  const selected = candidates.slice(0, Math.max(1, Math.min(100, Number(maxImages) || 40)));
  const authHeader = Buffer.from('{}').toString('base64url');
  const items = await mapWithConcurrency(selected, 4, async candidate => {
    try {
      const remote = await requestDocker(distributionPath(candidate.reference), {
        timeoutMs: 12000,
        headers: { 'X-Registry-Auth': authHeader },
      });
      const remoteDigest = String(remote?.Descriptor?.Digest || '');
      if (!/^sha256:[a-f0-9]{64}$/i.test(remoteDigest)) {
        return { reference: candidate.reference, status: 'unknown', message: 'Registry returned no valid SHA-256 digest.' };
      }
      if (!candidate.localDigests.length) {
        return { reference: candidate.reference, status: 'baseline-unavailable', remoteDigest, message: 'No local repository digest is recorded; update status cannot be compared safely.' };
      }
      if (candidate.localDigests.includes(remoteDigest)) {
        return { reference: candidate.reference, status: 'up-to-date', localDigest: candidate.localDigests[0], remoteDigest, platforms: remote.Platforms?.length || 0, message: 'Local and registry digests match.' };
      }
      const platforms = Array.isArray(remote.Platforms) ? remote.Platforms.length : 0;
      if (platforms > 1) {
        return { reference: candidate.reference, status: 'review', localDigest: candidate.localDigests[0], remoteDigest, platforms, message: 'Registry manifest differs; this multi-platform image needs manual review to avoid a platform-digest false positive.' };
      }
      return { reference: candidate.reference, status: 'update-available', localDigest: candidate.localDigests[0], remoteDigest, platforms, message: 'Registry digest differs from the locally recorded digest.' };
    } catch (error) {
      const code = error.statusCode === 401 || error.statusCode === 403 ? 'authentication-required'
        : error.statusCode === 404 ? 'not-found'
          : 'unavailable';
      const message = code === 'authentication-required' ? 'Registry authentication is required; credentials are not configured in NEXUS.'
        : code === 'not-found' ? 'The tag was not found in the registry.'
          : String(error.message || 'Registry could not be reached.').slice(0, 180);
      return { reference: candidate.reference, status: code, message };
    }
  });
  const summary = {
    checked: items.length,
    updateAvailable: items.filter(item => item.status === 'update-available').length,
    review: items.filter(item => item.status === 'review').length,
    upToDate: items.filter(item => item.status === 'up-to-date').length,
    unresolved: items.filter(item => !['update-available', 'review', 'up-to-date'].includes(item.status)).length,
    skipped: Math.max(0, candidates.length - selected.length),
  };
  return { checkedAt: new Date().toISOString(), summary, items, readOnly: true, automaticPullEnabled: false };
}

/** Paused and restarting (crash-looping) containers are not stopped. */
const ACTIVE_CONTAINER_STATES = new Set(['running', 'paused', 'restarting']);

/** Read-only Docker maintenance report. No prune/delete operations are exposed. */
export async function getDockerMaintenance() {
  const [images, containers, diskUsage] = await Promise.all([
    listDockerImages(),
    listDockerContainers(),
    requestDocker('/system/df').catch(error => ({ unavailable: true, error: error.message })),
  ]);
  const unusedImages = images.filter(image => image.containers === 0);
  const danglingImages = images.filter(image => !image.tags.length);
  const stoppedContainers = containers.filter(container => !ACTIVE_CONTAINER_STATES.has(String(container.state).toLowerCase()));
  const unhealthyContainers = containers.filter(container => /unhealthy/i.test(String(container.status || '')) || String(container.health || '').toLowerCase() === 'unhealthy');
  const unusedImageBytes = unusedImages.reduce((sum, image) => sum + Math.max(0, image.size), 0);
  const recommendations = [];
  if (stoppedContainers.length) recommendations.push({ code: 'stopped-containers', severity: 'info', count: stoppedContainers.length, message: `${stoppedContainers.length} stopped container(s) may be worth reviewing.` });
  if (unusedImages.length) recommendations.push({ code: 'unused-images', severity: 'warning', count: unusedImages.length, bytes: unusedImageBytes, message: `${unusedImages.length} image(s) are not currently used by a container.` });
  if (danglingImages.length) recommendations.push({ code: 'dangling-images', severity: 'warning', count: danglingImages.length, message: `${danglingImages.length} dangling image(s) have no repository tag.` });
  if (unhealthyContainers.length) recommendations.push({ code: 'unhealthy-containers', severity: 'critical', count: unhealthyContainers.length, message: `${unhealthyContainers.length} container(s) report an unhealthy state.` });
  return {
    generatedAt: new Date().toISOString(),
    summary: { imageCount: images.length, unusedImageCount: unusedImages.length, danglingImageCount: danglingImages.length, stoppedContainerCount: stoppedContainers.length, unhealthyContainerCount: unhealthyContainers.length, unusedImageBytes },
    unusedImages: unusedImages.map(({ id, tags, size, created }) => ({ id, tags, size, created })),
    danglingImages: danglingImages.map(({ id, size, created }) => ({ id, size, created })),
    stoppedContainers: stoppedContainers.map(({ id, name, image, status }) => ({ id, name, image, status })),
    unhealthyContainers: unhealthyContainers.map(({ id, name, image, status }) => ({ id, name, image, status })),
    diskUsage: diskUsage?.unavailable ? null : diskUsage,
    diskUsageError: diskUsage?.unavailable ? diskUsage.error : null,
    recommendations,
    destructiveActionsEnabled: false,
  };
}

/** CPU limit in cores, 0 when there is none. Older containers use a CFS quota instead of NanoCpus. */
function cpuLimitOf(hostConfig) {
  const nanoCpus = Math.max(0, Number(hostConfig?.NanoCpus) || 0);
  const cpuQuota = Math.max(0, Number(hostConfig?.CpuQuota) || 0);
  const cpuPeriod = Math.max(0, Number(hostConfig?.CpuPeriod) || 0);
  return nanoCpus > 0 ? nanoCpus / 1_000_000_000 : (cpuQuota > 0 && cpuPeriod > 0 ? cpuQuota / cpuPeriod : 0);
}

export async function getDockerContainerDetails(id) {
  const safeId = safeContainerId(id);
  const [inspect, stats] = await Promise.all([
    requestDocker(`/containers/${safeId}/json`),
    requestDocker(`/containers/${safeId}/stats?stream=false`, { timeoutMs: 5000 }).catch(() => null),
  ]);
  const cpuDelta = Number(stats?.cpu_stats?.cpu_usage?.total_usage || 0) - Number(stats?.precpu_stats?.cpu_usage?.total_usage || 0);
  const systemDelta = Number(stats?.cpu_stats?.system_cpu_usage || 0) - Number(stats?.precpu_stats?.system_cpu_usage || 0);
  const cpuCount = Number(stats?.cpu_stats?.online_cpus || stats?.cpu_stats?.cpu_usage?.percpu_usage?.length || 1);
  const cache = Number(stats?.memory_stats?.stats?.inactive_file || stats?.memory_stats?.stats?.cache || 0);
  const memoryUsage = Math.max(0, Number(stats?.memory_stats?.usage || 0) - cache);
  const memoryLimit = Number(stats?.memory_stats?.limit || 0);
  // Host-network containers have no counters of their own: that is "not reported", not zero traffic.
  const interfaces = Object.values(stats?.networks || {});
  const network = interfaces.length
    ? interfaces.reduce((acc, item) => ({ rx: acc.rx + Number(item.rx_bytes || 0), tx: acc.tx + Number(item.tx_bytes || 0) }), { rx: 0, tx: 0 })
    : { rx: null, tx: null };
  const restart = inspect.HostConfig?.RestartPolicy || {};
  return {
    id: inspect.Id,
    name: String(inspect.Name || '').replace(/^\//, ''),
    image: inspect.Config?.Image || 'unknown',
    state: inspect.State || {},
    config: {
      hostname: inspect.Config?.Hostname,
      workingDir: inspect.Config?.WorkingDir,
      restartPolicy: restart.Name || 'no',
      restartMaximumRetryCount: Math.max(0, Number(restart.MaximumRetryCount) || 0),
      memoryLimitBytes: Math.max(0, Number(inspect.HostConfig?.Memory) || 0),
      cpuLimit: cpuLimitOf(inspect.HostConfig),
      networkMode: inspect.HostConfig?.NetworkMode || 'default',
      composeProject: inspect.Config?.Labels?.['com.docker.compose.project'] || null,
      composeService: inspect.Config?.Labels?.['com.docker.compose.service'] || null,
    },
    mounts: (inspect.Mounts || []).map(m => ({ type: m.Type, source: m.Source, destination: m.Destination, mode: m.Mode, rw: m.RW })),
    ports: inspect.NetworkSettings?.Ports || {},
    networks: Object.keys(inspect.NetworkSettings?.Networks || {}),
    stats: stats ? { cpuPercent: systemDelta > 0 ? Math.max(0, cpuDelta / systemDelta * cpuCount * 100) : 0, memoryUsage: stats.memory_stats?.usage === undefined ? null : memoryUsage, memoryLimit, memoryPercent: memoryLimit > 0 ? memoryUsage / memoryLimit * 100 : 0, networkRx: network.rx, networkTx: network.tx } : null,
  };
}

export async function performDockerAction({ id, action, waitMs = 30_000 }) {
  const safeId = safeContainerId(id);
  const actions = new Set(['start', 'stop', 'restart']);
  if (!actions.has(action)) throw new Error('Unsupported Docker action.');
  const suffix = action === 'stop' ? '?t=10' : '';
  // Docker only answers when it is done: after 10 seconds for a container that ignores the stop signal, or later if it is allowed
  // more time. No answer yet is therefore not a failure. The request stays open, because hanging up could cut the stop short.
  const request = requestDocker(`/containers/${safeId}/${action}${suffix}`, { method: 'POST', timeoutMs: 10 * 60_000 });
  const pending = await Promise.race([request.then(() => false), delay(waitMs, true, { ref: false })]);
  return { accepted: true, id, action, ...(pending ? { pending: true } : {}) };
}


const RESTART_POLICIES = new Set(['no', 'always', 'unless-stopped', 'on-failure']);

export function validateDockerContainerConfiguration({ memoryLimitMb, cpuLimit, restartPolicy, maxRestartRetries = 0 }) {
  const memory = Number(memoryLimitMb);
  const cpu = Number(cpuLimit);
  const retries = Number(maxRestartRetries);
  if (!Number.isInteger(memory) || memory < 0 || memory > 1_048_576) {
    throw new Error('Memory limit must be a whole number between 0 and 1,048,576 MB (0 means unlimited).');
  }
  if (!Number.isFinite(cpu) || cpu < 0 || cpu > 128 || (cpu > 0 && Math.abs(cpu * 10 - Math.round(cpu * 10)) > 1e-8)) {
    throw new Error('CPU limit must be 0 (unlimited) or between 0.1 and 128 cores in 0.1-core steps.');
  }
  if (!RESTART_POLICIES.has(restartPolicy)) throw new Error('Unsupported Docker restart policy.');
  if (!Number.isInteger(retries) || retries < 0 || retries > 20) throw new Error('Maximum restart retries must be a whole number between 0 and 20.');
  if (restartPolicy !== 'on-failure' && retries !== 0) throw new Error('Maximum restart retries can only be set for the on-failure policy.');
  return {
    Memory: memory * 1024 * 1024,
    NanoCpus: Math.round(cpu * 1_000_000_000),
    RestartPolicy: { Name: restartPolicy, MaximumRetryCount: restartPolicy === 'on-failure' ? retries : 0 },
  };
}

/**
 * Apply only the small, validated runtime configuration surface exposed by NEXUS.
 * The operator must type the current container name; arbitrary HostConfig fields
 * and Docker exec are intentionally not exposed.
 */
export async function updateDockerContainerConfiguration({ id, memoryLimitMb, cpuLimit, restartPolicy, maxRestartRetries = 0, confirmation = '' }) {
  const safeId = safeContainerId(id);
  const current = await requestDocker(`/containers/${safeId}/json`);
  const name = String(current.Name || '').replace(/^\//, '');
  if (!name || confirmation !== `UPDATE ${name}`) throw new Error(`Type UPDATE ${name || 'the container name'} to confirm this configuration change.`);
  const update = validateDockerContainerConfiguration({ memoryLimitMb, cpuLimit, restartPolicy, maxRestartRetries });
  const currentMemorySwap = Number(current.HostConfig?.MemorySwap);
  if (currentMemorySwap > 0 && update.Memory > currentMemorySwap) {
    const swapMb = Math.round(currentMemorySwap / (1024 * 1024));
    throw new Error(`New memory limit (${memoryLimitMb} MB) exceeds the container's current MemorySwap limit (${swapMb} MB). Raise MemorySwap or set it to unlimited (-1) in Docker before increasing the memory limit.`);
  }
  const result = await requestDocker(`/containers/${safeId}/update`, { method: 'POST', body: update, timeoutMs: 15000 });
  const warnings = Array.isArray(result?.Warnings) ? result.Warnings.slice(0, 10).map(value => String(value).slice(0, 300)) : [];
  // Docker can accept an update and still keep an old limit, so report what is in effect instead of what was asked for.
  const applied = await requestDocker(`/containers/${safeId}/json`).catch(() => null);
  if (applied?.HostConfig) {
    const memoryMb = Math.round((Number(applied.HostConfig.Memory) || 0) / (1024 * 1024));
    const cpus = cpuLimitOf(applied.HostConfig);
    if (memoryMb !== Number(memoryLimitMb)) warnings.push(`Memory limit not changed: it is still ${memoryMb ? `${memoryMb} MB` : 'unlimited'}.`);
    if (Math.abs(cpus - Number(cpuLimit)) > 0.001) warnings.push(`CPU limit not changed: it is still ${cpus ? `${cpus} core${cpus === 1 ? '' : 's'}` : 'unlimited'}.`);
  }
  return { accepted: true, id: current.Id, name, configuration: update, warnings };
}

export async function getDockerContainerLogs({ id, tail = 100 }) {
  const safeId = safeContainerId(id);
  const safeTail = Math.max(1, Math.min(200, Number(tail) || 100));
  const raw = await requestDocker(`/containers/${safeId}/logs?stdout=1&stderr=1&timestamps=1&tail=${safeTail}`, { raw: true });
  // Docker multiplexed logs use an 8-byte frame header; retain the raw bytes while parsing.
  const buffer = Buffer.isBuffer(raw) ? raw : Buffer.from(String(raw ?? ''), 'utf8');
  let text = buffer.toString('utf8');
  const frames = [];
  let offset = 0;
  let multiplexed = buffer.length >= 8 && [0, 1, 2].includes(buffer[0]) && buffer[1] === 0 && buffer[2] === 0 && buffer[3] === 0;
  if (multiplexed) {
    while (offset + 8 <= buffer.length) {
      const length = buffer.readUInt32BE(offset + 4);
      if (length < 0 || offset + 8 + length > buffer.length) break;
      frames.push(buffer.subarray(offset + 8, offset + 8 + length).toString('utf8'));
      offset += 8 + length;
    }
    text = frames.length ? frames.join('') : buffer.toString('utf8');
  }
  return { logs: text.slice(-200000), tail: safeTail };
}

export async function streamDockerContainerLogs({ id, tail = 100, onLine, onError, onClose, signal }) {
  const safeId = safeContainerId(id);
  const safeTail = Math.max(1, Math.min(200, Number(tail) || 100));
  await negotiateApiVersion();
  const socket = socketPath();
  const fail = error => { if (!signal?.aborted) onError?.(connectionError(error, 'Docker')); };
  const req = http.request({
    socketPath: socket,
    path: `/${negotiatedApiVersion}/containers/${safeId}/logs?stdout=1&stderr=1&follow=1&timestamps=1&tail=${safeTail}`,
    method: 'GET',
    headers: { Accept: 'application/octet-stream' },
  }, res => {
    res.on('error', fail);
    if ((res.statusCode || 500) < 200 || (res.statusCode || 500) >= 300) {
      let msg = '';
      res.on('data', chunk => { if (msg.length < 1024) msg += chunk.toString('utf8'); });
      res.on('end', () => onError?.(new Error(`Docker log stream error: ${msg.trim() || `HTTP ${res.statusCode}`}`)));
      return;
    }
    let pending = Buffer.alloc(0);
    let mode = null; // 'mux' | 'plain'
    res.on('data', chunk => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      pending = Buffer.concat([pending, buf]);
      if (mode === null && pending.length >= 8) {
        mode = [0, 1, 2].includes(pending[0]) && pending[1] === 0 && pending[2] === 0 && pending[3] === 0 ? 'mux' : 'plain';
      }
      if (mode === 'mux') {
        while (pending.length >= 8) {
          const len = pending.readUInt32BE(4);
          if (pending.length < 8 + len) break;
          const text = pending.subarray(8, 8 + len).toString('utf8');
          pending = pending.subarray(8 + len);
          for (const line of text.split(/\r?\n/)) {
            if (line) onLine?.(line.slice(0, 4000));
          }
        }
      } else if (mode === 'plain' || pending.length > 0) {
        const text = pending.toString('utf8');
        const parts = text.split(/\r?\n/);
        pending = Buffer.from(parts.pop() || '', 'utf8');
        for (const line of parts) {
          if (line) onLine?.(line.slice(0, 4000));
        }
      }
    });
    res.on('end', () => {
      if (mode === 'plain' && pending.length) {
        const rem = pending.toString('utf8').trim();
        if (rem) onLine?.(rem.slice(0, 4000));
      }
      onClose?.();
    });
  });
  req.on('error', fail);
  if (signal) {
    const abort = () => { req.destroy(); };
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
  }
  req.end();
  return () => req.destroy();
}

export const dockerInternals = { safeContainerId, canonicalRepository, canonicalTag, distributionPath };
