import fs from 'node:fs';
import https from 'node:https';
import { URLSearchParams } from 'node:url';
import { config } from './config.js';
import { connectionError } from './net.js';
import { averageBuckets } from './samples.js';

const MAX_PVE_RESPONSE_BYTES = 10 * 1024 * 1024;
const finiteOrNull = (v) => (v === null || v === undefined || v === '') ? null : (Number.isFinite(Number(v)) ? Number(v) : null);

let cachedCaPath = '';
let cachedCaMtimeMs = -1;
let cachedCaPem = null;
export function getCaCert() {
  if (!config.caFile) return null;
  const { mtimeMs } = fs.statSync(config.caFile);
  if (config.caFile !== cachedCaPath || mtimeMs !== cachedCaMtimeMs || !cachedCaPem) {
    cachedCaPem = fs.readFileSync(config.caFile);
    cachedCaPath = config.caFile;
    cachedCaMtimeMs = mtimeMs;
  }
  return cachedCaPem;
}

/** The parsed answer of Proxmox, or an error that says why it refused. */
export function readAnswer(response, raw) {
  const status = response.statusCode || 500;
  let parsed;
  try { parsed = raw ? JSON.parse(raw) : {}; }
  catch { throw new Error(`Proxmox returned non-JSON data (HTTP ${response.statusCode}).`); }
  if (status < 200 || status >= 300) {
    // Some Proxmox versions give the reason ("Permission check failed (…)") only in the HTTP status line.
    const detail = parsed?.errors ? JSON.stringify(parsed.errors) : (parsed?.message || `HTTP ${response.statusCode} ${response.statusMessage || ''}`.trim());
    throw new Error(`Proxmox API error: ${detail}`);
  }
  return parsed;
}

export function pveRequest(path, { method = 'GET', body = null, headers: extraHeaders = {}, includeEnvelope = false, timeoutMs = config.requestTimeoutMs } = {}) {
  return new Promise((resolve, reject) => {
    const target = new URL(`/api2/json${path}`, config.pveUrl);
    const headers = {
      Authorization: `PVEAPIToken=${config.tokenId}=${config.tokenSecret}`,
      Accept: 'application/json',
      ...extraHeaders,
    };
    let payload = null;
    if (body) {
      payload = new URLSearchParams(body).toString();
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
      headers['Content-Length'] = Buffer.byteLength(payload);
    }
    const options = {
      method,
      headers,
      timeout: timeoutMs,
      ...(config.caFile ? { ca: getCaCert() } : {}),
    };
    const request = https.request(target, options, (response) => {
      let raw = '';
      let rawBytes = 0;
      let exceeded = false;
      response.setEncoding('utf8');
      response.on('error', error => reject(connectionError(error, 'Proxmox'))); // without this, a cut-off answer never settles
      response.on('data', chunk => {
        if (exceeded) return;
        rawBytes += Buffer.byteLength(chunk);
        if (rawBytes > MAX_PVE_RESPONSE_BYTES) {
          exceeded = true;
          request.destroy(new Error('Proxmox API response exceeded the 10 MB safety limit.'));
          return;
        }
        raw += chunk;
      });
      response.on('end', () => {
        if (exceeded) return;
        try {
          const parsed = readAnswer(response, raw);
          resolve(includeEnvelope ? parsed : parsed.data);
        } catch (error) { reject(error); }
      });
    });
    request.on('timeout', () => request.destroy(new Error('Timed out connecting to Proxmox.')));
    request.on('error', error => reject(connectionError(error, 'Proxmox')));
    if (payload) request.write(payload);
    request.end();
  });
}

export function safeNodeName(value) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9._-]{1,64}$/.test(value)) {
    throw new Error('Invalid Proxmox node name.');
  }
  return encodeURIComponent(value);
}

function safeResourceType(value) {
  if (value !== 'qemu' && value !== 'lxc') throw new Error('Only QEMU VMs and LXC containers are supported.');
  return value;
}

export function safeVmid(value) {
  const id = Number(value);
  if (!Number.isInteger(id) || id < 100 || id > 999999999) throw new Error('Invalid VM/CT ID.');
  return id;
}

export async function getOverview() {
  const [resources, nodes] = await Promise.all([
    pveRequest('/cluster/resources'),
    pveRequest('/nodes'),
  ]);
  const nodeDetails = await Promise.all((nodes || []).map(async (node) => {
    try {
      const status = await pveRequest(`/nodes/${safeNodeName(node.node)}/status`);
      return { ...node, details: status };
    } catch (error) {
      return { ...node, details: null, statusError: error.message };
    }
  }));
  // Proxmox returns nodes in a random order on every request.
  nodeDetails.sort((a, b) => String(a.node).localeCompare(String(b.node)));
  let tasksError = '';
  const tasksByNode = await Promise.all(nodeDetails.map(async (node) => {
    try {
      const tasks = await pveRequest(`/nodes/${safeNodeName(node.node)}/tasks?limit=8&source=all&start=0`);
      return (tasks || []).map(task => ({ ...task, node: node.node }));
    } catch (error) { tasksError ||= error.message; return []; }
  }));
  const tasks = tasksByNode.flat().sort((a, b) => (b.starttime || 0) - (a.starttime || 0)).slice(0, 20);
  return {
    connected: true,
    version: await pveRequest('/version').catch(() => null),
    nodes: nodeDetails,
    resources: resources || [],
    tasks,
    tasksError: tasks.length ? '' : tasksError, // an empty list must not look like "nothing happened"
    fetchedAt: new Date().toISOString(),
  };
}

const ACTIONS = new Set(['start', 'shutdown', 'reboot', 'stop']);
export async function performPowerAction({ node, type, vmid, action }) {
  const safeType = safeResourceType(type);
  const safeNode = safeNodeName(node);
  const safeId = safeVmid(vmid);
  if (!ACTIONS.has(action)) throw new Error('Unsupported power action.');
  if (action === 'stop' && process.env.ALLOW_FORCE_STOP !== 'true') {
    throw new Error('Immediate stop is disabled. Set ALLOW_FORCE_STOP=true only if you understand it can interrupt guest workloads.');
  }
  const data = await pveRequest(`/nodes/${safeNode}/${safeType}/${safeId}/status/${action}`, { method: 'POST' });
  return { task: data, accepted: true };
}

export async function testConnection() {
  const version = await pveRequest('/version');
  const nodes = await pveRequest('/nodes');
  return { connected: true, version, nodes: (nodes || []).map(n => n.node) };
}

/** Normalize cluster membership, quorum and HA state using only a safe field allow-list. */
export function normalizeClusterHealth({ status, haStatus, haResources, errors = {} }) {
  const rows = Array.isArray(status) ? status : [];
  const clusterItem = rows.find(item => item?.type === 'cluster') || null;
  const boolOrNull = value => value === undefined || value === null ? null : value === true || value === 1 || value === '1';
  const nodes = rows.filter(item => item?.type === 'node').map(item => ({
    id: String(item.id || ''),
    name: String(item.name || item.node || 'unknown'),
    ip: String(item.ip || ''),
    nodeId: Number(item.nodeid) > 0 ? Number(item.nodeid) : null,
    online: boolOrNull(item.online),
    local: boolOrNull(item.local),
    level: String(item.level || ''),
  })).sort((a, b) => a.name.localeCompare(b.name));
  const safeHaStatus = (Array.isArray(haStatus) ? haStatus : []).filter(item => item && typeof item === 'object').map(item => ({
    id: String(item.id || item.sid || ''),
    type: String(item.type || ''),
    status: String(item.status || ''),
    state: String(item.state || ''),
    node: String(item.node || ''),
    crmState: String(item.crm_state || item.crmState || ''),
    lrmState: String(item.lrm_state || item.lrmState || ''),
  }));
  const safeHaResources = (Array.isArray(haResources) ? haResources : []).filter(item => item && typeof item === 'object').map(item => ({
    sid: String(item.sid || ''),
    type: String(item.type || ''),
    state: String(item.state || ''),
    node: String(item.node || ''),
    group: String(item.group || ''),
    comment: String(item.comment || ''),
  })).filter(item => item.sid).sort((a, b) => a.sid.localeCompare(b.sid));
  return {
    cluster: clusterItem ? {
      name: String(clusterItem.name || ''),
      quorate: boolOrNull(clusterItem.quorate),
      nodes: Number.isInteger(Number(clusterItem.nodes)) ? Number(clusterItem.nodes) : null,
      version: Number.isInteger(Number(clusterItem.version)) ? Number(clusterItem.version) : null,
    } : null,
    nodes,
    haStatus: safeHaStatus,
    haResources: safeHaResources,
    readOnly: true,
    errors: { status: errors.status || null, haStatus: errors.haStatus || null, haResources: errors.haResources || null },
    fetchedAt: new Date().toISOString(),
  };
}

/** Read-only cluster quorum, member and HA inventory. */
export async function getClusterHealth() {
  const read = async path => {
    try { return await pveRequest(path); }
    catch (error) { return { _error: error.message }; }
  };
  const [status, haStatus, haResources] = await Promise.all([
    read('/cluster/status'),
    read('/cluster/ha/status/current'),
    read('/cluster/ha/resources'),
  ]);
  return normalizeClusterHealth({
    status: status?._error ? [] : status,
    haStatus: haStatus?._error ? [] : haStatus,
    haResources: haResources?._error ? [] : haResources,
    errors: { status: status?._error, haStatus: haStatus?._error, haResources: haResources?._error },
  });
}

const RRD_SECONDS = { hour: 3600, day: 86400, week: 604800, month: 2592000, year: 31536000 };
const MAX_RRD_POINTS = 480;
const finiteMetric = value => {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
};

/** Convert Proxmox RRD rows into a small, stable shape. Nodes report memused/memtotal, guests mem/maxmem; CPU is always a fraction. */
export function normalizeNodeRrd(rows) {
  if (!Array.isArray(rows)) return [];
  return rows.map(row => {
    const time = finiteMetric(row?.time);
    const cpu = finiteMetric(row?.cpu);
    const memoryUsed = finiteMetric(row?.memused ?? row?.mem);
    const memoryTotal = finiteMetric(row?.memtotal ?? row?.maxmem);
    return {
      time: time === null ? null : Math.round(time * 1000),
      cpuPercent: cpu === null ? null : Math.max(0, Math.min(100, cpu * 100)),
      memoryPercent: memoryTotal > 0 && memoryUsed !== null ? Math.max(0, Math.min(100, memoryUsed / memoryTotal * 100)) : null,
      networkIn: finiteMetric(row?.netin),
      networkOut: finiteMetric(row?.netout),
    };
  }).filter(point => point.time !== null && (point.cpuPercent !== null || point.memoryPercent !== null)).sort((a, b) => a.time - b.time);
}

/** RRD rows of exactly the period asked for: Proxmox 8 sends up to 45% more, so its "day" is 35 hours. */
async function readRrd(path, timeframe) {
  if (!Object.hasOwn(RRD_SECONDS, timeframe)) throw new Error('Unsupported RRD timeframe. Choose hour, day, week, month or year.');
  const rows = await pveRequest(`${path}/rrddata?timeframe=${timeframe}&cf=AVERAGE`);
  if (!Array.isArray(rows)) return [];
  const newest = rows.reduce((latest, row) => Math.max(latest, Number(row?.time) || 0), 0);
  return rows.filter(row => Number(row?.time) > newest - RRD_SECONDS[timeframe]);
}

/**
 * Averages and peak of the whole period, before the history is thinned for the chart. Each sample counts for the
 * time it stands for: after an upgrade to Proxmox 9, an old one covers 12 hours and a new one 30 minutes.
 */
function summarizeRrd(samples) {
  const weights = samples.map(({ time }, i) => {
    const step = Math.min(time - (samples[i - 1]?.time ?? -Infinity), (samples[i + 1]?.time ?? Infinity) - time);
    return Number.isFinite(step) ? step : 1;
  });
  const average = key => {
    let sum = 0; let total = 0;
    samples.forEach((sample, i) => {
      if (sample[key] === null) return;
      sum += sample[key] * weights[i];
      total += weights[i];
    });
    return total ? sum / total : null;
  };
  const cpu = samples.map(sample => sample.cpuPercent).filter(value => value !== null);
  return {
    cpuAvgPercent: average('cpuPercent'),
    cpuPeakPercent: cpu.length ? Math.max(...cpu) : null,
    memoryAvgPercent: average('memoryPercent'),
  };
}

export async function getNodeRrd({ node, timeframe = 'hour' }) {
  const safeNode = safeNodeName(node);
  const samples = normalizeNodeRrd(await readRrd(`/nodes/${safeNode}`, timeframe));
  return {
    node,
    timeframe,
    samples: averageBuckets(samples, MAX_RRD_POINTS),
    summary: summarizeRrd(samples),
    fetchedAt: new Date().toISOString(),
  };
}

/** Read historical CPU and memory data for an individual VM or LXC guest. */
/**
 * Proxmox detects xterm.js mode from the Referer query when creating a termproxy.
 * This is intentionally generated server-side; callers cannot inject a Referer.
 */
export function buildGuestConsoleReferer({ pveUrl, node, type, vmid, name = '' }) {
  const base = new URL(pveUrl);
  if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash || base.pathname !== '/') {
    throw new Error('Proxmox console requires a clean HTTPS origin.');
  }
  const safeNode = safeNodeName(node);
  const safeType = safeResourceType(type);
  const safeId = safeVmid(vmid);
  const vmName = String(name || safeId).replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 64) || String(safeId);
  const referer = new URL('/', base.origin);
  referer.searchParams.set('console', safeType === 'qemu' ? 'kvm' : 'lxc');
  referer.searchParams.set('xtermjs', '1');
  referer.searchParams.set('vmid', String(safeId));
  referer.searchParams.set('vmname', vmName);
  referer.searchParams.set('node', decodeURIComponent(safeNode));
  referer.searchParams.set('cmd', '');
  return referer.href;
}

/** Build a validated guest termproxy request without allowing caller-controlled headers. */
export function buildGuestTermproxyRequest({ pveUrl, node, type, vmid, name = '', serial = '' }) {
  const safeNode = safeNodeName(node);
  const safeType = safeResourceType(type);
  const safeId = safeVmid(vmid);
  const selectedSerial = String(serial || '');
  if (selectedSerial && (safeType !== 'qemu' || !/^serial[0-3]$/.test(selectedSerial))) {
    throw new Error('Choose a valid QEMU serial port (serial0–serial3).');
  }
  const referer = buildGuestConsoleReferer({ pveUrl, node, type: safeType, vmid: safeId, name });
  return {
    path: `/nodes/${safeNode}/${safeType}/${safeId}/termproxy`,
    options: {
      method: 'POST',
      headers: { Referer: referer },
      ...(selectedSerial ? { body: { serial: selectedSerial } } : {}),
    },
  };
}

/** Start a short-lived Proxmox terminal proxy for one explicitly selected guest. */
export async function createGuestTermproxy({ node, type, vmid, name = '', serial = '' }) {
  const safeNode = safeNodeName(node);
  const safeType = safeResourceType(type);
  const safeId = safeVmid(vmid);
  const request = buildGuestTermproxyRequest({ pveUrl: config.pveUrl, node: safeNode, type: safeType, vmid: safeId, name, serial });
  const data = await pveRequest(request.path, request.options);
  const port = Number(data?.port);
  const user = String(data?.user || '');
  const ticket = String(data?.ticket || '');
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !/^[A-Za-z0-9._@!+-]{1,128}$/.test(user) || !ticket || ticket.length > 2048) {
    throw new Error('Proxmox returned an incomplete guest terminal session.');
  }
  return { node: decodeURIComponent(safeNode), type: safeType, vmid: safeId, port, user, ticket };
}

/** Build and validate the Proxmox graphical VM VNC proxy request. */
export function buildGuestVncProxyRequest({ node, vmid }) {
  const safeNode = safeNodeName(node);
  const safeId = safeVmid(vmid);
  return { path: `/nodes/${safeNode}/qemu/${safeId}/vncproxy`, options: { method: 'POST', body: { websocket: 1 } } };
}

/** Start a short-lived graphical console proxy for one explicitly selected QEMU VM. */
export async function createGuestVncProxy({ node, vmid }) {
  const request = buildGuestVncProxyRequest({ node, vmid });
  const data = await pveRequest(request.path, request.options);
  const port = Number(data?.port);
  const ticket = String(data?.ticket || '');
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !ticket || ticket.length > 2048 || /[\r\n]/.test(ticket)) {
    throw new Error('Proxmox returned an incomplete graphical VM console session.');
  }
  return { node, type: 'qemu', vmid: safeVmid(vmid), port, ticket };
}

export async function getResourceRrd({ node, type, vmid, timeframe = 'hour' }) {
  const safeNode = safeNodeName(node);
  const safeType = safeResourceType(type);
  const safeId = safeVmid(vmid);
  const samples = normalizeNodeRrd(await readRrd(`/nodes/${safeNode}/${safeType}/${safeId}`, timeframe));
  return { node, type: safeType, vmid: safeId, timeframe, samples: averageBuckets(samples, MAX_RRD_POINTS), summary: summarizeRrd(samples), fetchedAt: new Date().toISOString() };
}

/** Normalize Proxmox storage RRD data; all capacity values are bytes. */
export function normalizeStorageRrd(rows) {
  if (!Array.isArray(rows)) return [];
  return rows.map(row => {
    const time = finiteMetric(row?.time);
    const total = finiteMetric(row?.total ?? row?.size);
    const used = finiteMetric(row?.used);
    if (time === null || total === null || total <= 0 || used === null) return null;
    const safeUsed = Math.max(0, Math.min(total, used));
    return {
      time: Math.round(time * 1000),
      used: safeUsed,
      total,
      free: Math.max(0, total - safeUsed),
      usagePercent: Math.max(0, Math.min(100, safeUsed / total * 100)),
    };
  }).filter(Boolean).sort((a, b) => a.time - b.time);
}

export async function getStorageRrd({ node, storage, timeframe = 'day' }) {
  const safeNode = safeNodeName(node);
  if (typeof storage !== 'string' || !/^[a-zA-Z0-9._-]{1,64}$/.test(storage)) throw new Error('Invalid storage identifier.');
  const rows = await readRrd(`/nodes/${safeNode}/storage/${encodeURIComponent(storage)}`, timeframe);
  return { node, storage, timeframe, samples: averageBuckets(normalizeStorageRrd(rows), MAX_RRD_POINTS), fetchedAt: new Date().toISOString() };
}

/** Normalize host interface data into a stable, read-only network inventory. */
export function normalizeNetworkInventory(items) {
  if (!Array.isArray(items)) return [];
  return items.filter(item => item && typeof item === 'object').map(item => {
    const splitList = value => String(value || '').split(/[\s,;]+/).map(entry => entry.trim()).filter(Boolean);
    const vlanAwareValue = item.bridge_vlan_aware ?? item.vlan_aware ?? false;
    const vlanAware = vlanAwareValue === true || vlanAwareValue === 1 || vlanAwareValue === '1' || String(vlanAwareValue).toLowerCase() === 'yes';
    const vlanIds = String(item.bridge_vids || '').trim();
    const vlanId = Number(item['vlan-id'] ?? item.vlanid ?? item.tag);
    return {
      iface: String(item.iface || item.name || 'unknown'),
      type: String(item.type || 'unknown'),
      active: item.active === undefined || item.active === null
        ? null
        : item.active === true || item.active === 1 || item.active === '1',
      autostart: item.autostart === true || item.autostart === 1 || item.autostart === '1',
      method: String(item.method || ''),
      address: String(item.address || ''),
      cidr: String(item.cidr || ''),
      gateway: String(item.gateway || ''),
      gateway6: String(item.gateway6 || ''),
      mtu: Number(item.mtu) > 0 ? Number(item.mtu) : null,
      bridgePorts: splitList(item.bridge_ports),
      vlanAware,
      vlanIds,
      vlanId: Number.isInteger(vlanId) && vlanId > 0 ? vlanId : null,
      bondMode: String(item.bond_mode || item.mode || ''),
      bondSlaves: splitList(item.slaves || item.bond_slaves),
      comments: String(item.comments || item.comment || ''),
    };
  }).sort((a, b) => a.iface.localeCompare(b.iface));
}

/** Normalize Proxmox SDN configuration and node status without exposing write operations. */
export function normalizeSdnInventory({ zones, vnets, nodeStatus, errors = {} }, node) {
  const statuses = Array.isArray(nodeStatus) ? nodeStatus : [];
  const statusByZone = new Map(statuses.map(item => [String(item.zone || item.id || ''), item]));
  const normalizedZones = (Array.isArray(zones) ? zones : []).filter(item => item && typeof item === 'object').map(item => {
    const zone = String(item.zone || item.id || '');
    const status = statusByZone.get(zone) || {};
    return {
      zone,
      type: String(item.type || 'unknown'),
      bridge: String(item.bridge || ''),
      mtu: Number(item.mtu) > 0 ? Number(item.mtu) : null,
      ipam: String(item.ipam || ''),
      dns: String(item.dns || ''),
      status: String(status.status || status.state || status.plugin || ''),
      pending: item.pending === true || item.pending === 1 || item.pending === '1',
    };
  }).filter(item => item.zone).sort((a, b) => a.zone.localeCompare(b.zone));
  const normalizedVnets = (Array.isArray(vnets) ? vnets : []).filter(item => item && typeof item === 'object').map(item => ({
    vnet: String(item.vnet || ''),
    zone: String(item.zone || ''),
    alias: String(item.alias || ''),
    tag: Number.isInteger(Number(item.tag)) && Number(item.tag) > 0 ? Number(item.tag) : null,
    vlanAware: item.vlanaware === true || item.vlanaware === 1 || item.vlanaware === '1',
    isolatePorts: item['isolate-ports'] === true || item['isolate-ports'] === 1 || item['isolate-ports'] === '1',
  })).filter(item => item.vnet).sort((a, b) => a.vnet.localeCompare(b.vnet));
  return {
    node,
    readOnly: true,
    zones: normalizedZones,
    vnets: normalizedVnets,
    errors: { zones: errors.zones || null, vnets: errors.vnets || null, nodeStatus: errors.nodeStatus || null },
    fetchedAt: new Date().toISOString(),
  };
}

/** Read-only SDN view: cluster-level zones/VNets plus this node's running zone status. */
export async function getNodeSdnInventory(node) {
  const safeNode = safeNodeName(node);
  const read = async path => {
    try { return await pveRequest(path); }
    catch (error) { return { _error: error.message }; }
  };
  const [zones, vnets, nodeStatus] = await Promise.all([
    read('/cluster/sdn/zones'),
    read('/cluster/sdn/vnets'),
    read(`/nodes/${safeNode}/sdn/zones`),
  ]);
  return normalizeSdnInventory({
    zones: zones?._error ? [] : zones,
    vnets: vnets?._error ? [] : vnets,
    nodeStatus: nodeStatus?._error ? [] : nodeStatus,
    errors: { zones: zones?._error, vnets: vnets?._error, nodeStatus: nodeStatus?._error },
  }, node);
}

/** Proxmox capitalizes APT fields (Package, OldVersion, Enabled, URIs), so read them in lower case. */
const lowerCaseKeys = item => Object.fromEntries(Object.entries(item || {}).map(([key, value]) => [key.toLowerCase(), value]));

/** Normalize read-only package, repository and APT transaction information. */
export function normalizeAptMaintenance({ updates, repositories, history, errors = {} }, node) {
  const files = Array.isArray(repositories?.files) ? repositories.files : [];
  const normalizedRepositories = files.flatMap(file => (Array.isArray(file.repositories) ? file.repositories : []).map(lowerCaseKeys).map(repo => ({
    path: String(file.path || ''),
    enabled: repo.enabled === true || repo.enabled === 1 || repo.enabled === '1',
    types: Array.isArray(repo.types) ? repo.types.map(String) : [],
    uris: Array.isArray(repo.uris) ? repo.uris.map(String) : [],
    suites: Array.isArray(repo.suites) ? repo.suites.map(String) : [],
    components: Array.isArray(repo.components) ? repo.components.map(String) : [],
    comment: String(repo.comment || repo.description || ''),
  })));
  return {
    node,
    updates: (Array.isArray(updates) ? updates : []).map(lowerCaseKeys).map(item => ({
      package: String(item.package || item.name || 'Unknown package'),
      title: String(item.title || ''),
      currentVersion: String(item.oldversion || item['old-version'] || item.old_version || ''),
      availableVersion: String(item.version || ''),
      section: String(item.section || ''),
      priority: String(item.priority || ''),
      architecture: String(item.arch || item.architecture || ''),
    })),
    repositories: normalizedRepositories,
    history: (Array.isArray(history) ? history : []).map(item => ({
      startTime: Number(item.starttime ?? item.time) || null,
      endTime: Number(item.endtime) || null,
      command: String(item.commandline || item.command || ''),
      status: String(item.status || item.result || ''),
    })),
    errors: {
      updates: errors.updates || null,
      repositories: errors.repositories || null,
      history: errors.history || null,
    },
    fetchedAt: new Date().toISOString(),
    readOnly: true,
  };
}

/** Read-only host package/repository status. This never runs apt-get or installs packages. */
export async function getNodeMaintenance(node) {
  const safeNode = safeNodeName(node);
  const read = async path => {
    try { return await pveRequest(path); }
    catch (error) { return { _error: error.message }; }
  };
  const [updates, repositories, history] = await Promise.all([
    read(`/nodes/${safeNode}/apt/update`),
    read(`/nodes/${safeNode}/apt/repositories`),
    read(`/nodes/${safeNode}/apt/history`),
  ]);
  return normalizeAptMaintenance({
    updates: Array.isArray(updates) ? updates : [],
    repositories: repositories && !repositories._error ? repositories : {},
    history: Array.isArray(history) ? history.slice(0, 8) : [],
    errors: { updates: updates?._error, repositories: repositories?._error, history: history?._error },
  }, node);
}

// Read-only operational inventory. Each optional subsystem is isolated so a
// missing Proxmox ACL does not take down the main dashboard.
export async function getNodeInventory(node) {
  const safeNode = safeNodeName(node);
  const read = async (path) => { try { return await pveRequest(path); } catch (error) { return { _error: error.message }; } };
  const [storage, network, services, rrd, disks] = await Promise.all([
    read(`/nodes/${safeNode}/storage`),
    read(`/nodes/${safeNode}/network`),
    read(`/nodes/${safeNode}/services`),
    read(`/nodes/${safeNode}/rrddata?timeframe=hour`),
    read(`/nodes/${safeNode}/disks/list`),
  ]);
  const diskList = Array.isArray(disks) ? disks : [];
  const disksWithSmart = await Promise.all(diskList.map(async disk => {
    const devPath = disk.devpath || disk.dev;
    if (!devPath) return { ...disk, devpath: null, smart: null, smartError: 'No device path supplied by Proxmox.' };
    try { return { ...disk, devpath: devPath, smart: await getDiskSmart({ node, disk: devPath }) }; }
    catch (error) { return { ...disk, devpath: devPath, smart: null, smartError: error.message }; }
  }));
  return { node, storage: Array.isArray(storage) ? storage : [], network: normalizeNetworkInventory(network), services: Array.isArray(services) ? services : [], rrd: Array.isArray(rrd) ? rrd : [], disks: disksWithSmart, errors: { storage: storage?._error || null, network: network?._error || null, services: services?._error || null, rrd: rrd?._error || null, disks: disks?._error || null }, fetchedAt: new Date().toISOString() };
}

export function normalizeFirewallRules(items) {
  if (!Array.isArray(items)) return [];
  return items.filter(item => item && typeof item === 'object').map((item, index) => ({
    pos: Number.isInteger(Number(item.pos)) ? Number(item.pos) : index + 1,
    enabled: (item.enable ?? item.enabled) === undefined || (item.enable ?? item.enabled) === null
      ? true
      : (item.enable ?? item.enabled) === true || (item.enable ?? item.enabled) === 1 || (item.enable ?? item.enabled) === '1',
    type: String(item.type || 'in'),
    action: String(item.action || item.group || '—').toUpperCase(),
    source: String(item.source || ''),
    destination: String(item.dest || ''),
    protocol: String(item.proto || ''),
    sourcePort: String(item.sport || ''),
    destinationPort: String(item.dport || ''),
    interface: String(item.iface || ''),
    macro: String(item.macro || ''),
    log: String(item.log || ''),
    comment: String(item.comment || ''),
  }));
}

export function normalizeFirewallScope(options, rules, errors = {}) {
  const enable = options?.enable;
  return {
    enabled: enable === undefined || enable === null ? null : enable === true || enable === 1 || enable === '1',
    policyIn: String(options?.policy_in || ''),
    policyOut: String(options?.policy_out || ''),
    policyForward: String(options?.policy_forward || ''),
    nftables: options?.nftables === true || options?.nftables === 1 || options?.nftables === '1',
    rules: normalizeFirewallRules(rules),
    enabledRules: normalizeFirewallRules(rules).filter(rule => rule.enabled).length,
    errors: { options: errors.options || null, rules: errors.rules || null },
  };
}

/** Read-only cluster and node firewall inventory. No rule or option writes are exposed. */
export async function getNodeFirewallInventory(node) {
  const safeNode = safeNodeName(node);
  const read = async path => {
    try { return await pveRequest(path); }
    catch (error) { return { _error: error.message }; }
  };
  const [clusterOptions, clusterRules, nodeOptions, nodeRules] = await Promise.all([
    read('/cluster/firewall/options'),
    read('/cluster/firewall/rules'),
    read(`/nodes/${safeNode}/firewall/options`),
    read(`/nodes/${safeNode}/firewall/rules`),
  ]);
  return {
    node,
    cluster: normalizeFirewallScope(clusterOptions?._error ? null : clusterOptions, clusterRules?._error ? [] : clusterRules, { options: clusterOptions?._error, rules: clusterRules?._error }),
    host: normalizeFirewallScope(nodeOptions?._error ? null : nodeOptions, nodeRules?._error ? [] : nodeRules, { options: nodeOptions?._error, rules: nodeRules?._error }),
    readOnly: true,
    fetchedAt: new Date().toISOString(),
  };
}

export async function getResourceDetails({ node, type, vmid }) {
  const safeNode = safeNodeName(node), safeType = safeResourceType(type), safeId = safeVmid(vmid);
  const base = `/nodes/${safeNode}/${safeType}/${safeId}`;
  const read = async (path) => { try { return await pveRequest(path); } catch (error) { return { _error: error.message }; } };
  const [config, status, snapshots, firewallOptions, firewallRules] = await Promise.all([
    read(`${base}/config`), read(`${base}/status/current`), read(`${base}/snapshot`),
    read(`${base}/firewall/options`), read(`${base}/firewall/rules`),
  ]);
  const safeFields = new Set(['name', 'hostname', 'cores', 'sockets', 'memory', 'swap', 'ostype', 'cpu', 'scsihw', 'scsi0', 'scsi1', 'virtio0', 'rootfs', 'boot', 'bootdisk', 'onboot', 'agent', 'tags', 'description', 'serial0', 'serial1', 'serial2', 'serial3', 'ipconfig0', 'ipconfig1', 'ipconfig2', 'ipconfig3', 'ipconfig4', 'ipconfig5', 'ipconfig6', 'ipconfig7', 'ipconfig8', 'ipconfig9']);
  const safeDiskKey = /^(?:scsi|virtio|sata|ide|mp)\d{1,2}$|^efidisk0$|^tpmstate0$/;
  const safeConfig = config && !config._error ? Object.fromEntries(Object.entries(config).filter(([key]) => safeFields.has(key) || /^net[0-9]{1,2}$/.test(key) || safeDiskKey.test(key))) : null;
  return {
    node, type: safeType, vmid: safeId, config: safeConfig,
    status: status?._error ? null : status,
    snapshots: Array.isArray(snapshots) ? snapshots : [],
    firewall: normalizeFirewallScope(firewallOptions?._error ? null : firewallOptions, firewallRules?._error ? [] : firewallRules, { options: firewallOptions?._error, rules: firewallRules?._error }),
    errors: { config: config?._error || null, status: status?._error || null, snapshots: snapshots?._error || null },
  };
}

export function validateResourceSettings({ description, tags, onboot } = {}) {
  const body = {};
  if (description !== undefined) {
    if (typeof description !== 'string' || description.length > 1000) throw new Error('Description must be text of 1000 characters or fewer.');
    body.description = description;
  }
  if (tags !== undefined) {
    if (typeof tags !== 'string' || tags.length > 200) throw new Error('Tags must be 200 characters or fewer.');
    const normalized = tags
      .split(/[;,\s]+/)
      .map(t => t.trim().toLowerCase())
      .filter(Boolean);
    if (normalized.length > 16) throw new Error('Use at most 16 tags.');
    for (const tag of normalized) {
      if (!/^[a-z0-9][a-z0-9._-]{0,31}$/.test(tag)) throw new Error(`Invalid tag "${tag}". Use letters, numbers, dot, underscore or hyphen.`);
    }
    body.tags = [...new Set(normalized)].join(';');
  }
  if (onboot !== undefined) {
    if (typeof onboot !== 'boolean' && onboot !== 0 && onboot !== 1) throw new Error('onboot must be true or false.');
    body.onboot = onboot === true || onboot === 1 ? 1 : 0;
  }
  if (!Object.keys(body).length) throw new Error('Provide at least one field to update (description, tags, or onboot).');
  return body;
}

export async function updateResourceSettings({ node, type, vmid, description, tags, onboot }) {
  const safeNode = safeNodeName(node), safeType = safeResourceType(type), safeId = safeVmid(vmid);
  const body = validateResourceSettings({ description, tags, onboot });
  await pveRequest(`/nodes/${safeNode}/${safeType}/${safeId}/config`, { method: 'PUT', body });
  return { accepted: true, node, type: safeType, vmid: safeId, updated: body };
}

export async function createResourceSnapshot({ node, type, vmid, name, description = '' }) {
  const safeNode = safeNodeName(node), safeType = safeResourceType(type), safeId = safeVmid(vmid);
  if (typeof name !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,39}$/.test(name)) throw new Error('Snapshot name must be 1–40 characters using letters, numbers, _ or -; it must start with a letter or number.');
  if (typeof description !== 'string' || description.length > 200) throw new Error('Snapshot description must be 200 characters or fewer.');
  const data = await pveRequest(`/nodes/${safeNode}/${safeType}/${safeId}/snapshot`, { method: 'POST', body: { snapname: name, description } });
  return { task: data, accepted: true };
}

const TASK_LOG_LINES = 200;

function taskPath({ node, upid }) {
  const safeNode = safeNodeName(node);
  // A task that downloads a file carries the file's name, so any visible character may appear except a slash.
  if (typeof upid !== 'string' || !/^UPID:[\x21-\x2e\x30-\x7e]{8,512}$/.test(upid)) throw new Error('Invalid task identifier.');
  return `/nodes/${safeNode}/tasks/${encodeURIComponent(upid)}`;
}

export async function getTaskStatus(task) {
  return pveRequest(`${taskPath(task)}/status`);
}

export async function stopTask(task) {
  return pveRequest(taskPath(task), { method: 'DELETE' });
}

export async function getTaskDetails(task) {
  const readLog = start => pveRequest(`${taskPath(task)}/log?start=${start}&limit=${TASK_LOG_LINES}`, { includeEnvelope: true });
  const [status, head] = await Promise.all([getTaskStatus(task), readLog(0)]);
  // The end of a log says how the task went, so a long log loses its start instead.
  const skipped = Math.max(0, Number(head.total || 0) - TASK_LOG_LINES);
  const { data } = skipped ? await readLog(skipped) : head;
  const log = Array.isArray(data) ? data : [];
  return { status, log: skipped ? [{ n: 0, t: `… ${skipped} earlier lines are not shown` }, ...log] : log };
}

export async function runNodeBackup({ node, vmid, storage, mode = 'snapshot', compress = 'zstd' }) {
  const safeNode = safeNodeName(node), safeId = safeVmid(vmid);
  if (typeof storage !== 'string' || !/^[a-zA-Z0-9._-]{1,64}$/.test(storage)) throw new Error('Invalid backup storage identifier.');
  if (!['snapshot', 'suspend', 'stop'].includes(mode)) throw new Error('Invalid backup mode.');
  if (!['zstd', 'gzip', 'lzo', 'none', '0'].includes(compress)) throw new Error('Invalid backup compression.');
  const pveCompress = compress === 'none' ? '0' : compress;
  const data = await pveRequest(`/nodes/${safeNode}/vzdump`, { method: 'POST', body: { vmid: safeId, storage, mode, compress: pveCompress } });
  // Proxmox answers a plain "OK" and backs up nothing when the guest has moved to another node.
  if (!String(data).startsWith('UPID:')) throw new Error(`Proxmox started no backup: guest ${safeId} is not on node ${node}.`);
  return { task: data, accepted: true };
}

/** Drive temperature in °C: ATA attribute 194 (else 190), or the "Temperature:" line of NVMe and SAS drives. */
function smartTemperature(smart) {
  const attributes = Array.isArray(smart?.attributes) ? smart.attributes : [];
  const readings = [194, 190].map(id => attributes.find(item => Number(item?.id) === id)?.raw);
  readings.push(String(smart?.text || '').match(/^\s*(?:Current Drive )?Temperature:\s*(\d+)/mi)?.[1]);
  // A raw value can hold more than the temperature, such as "38 (Min/Max 20/45)".
  return readings.map(raw => Number.parseInt(raw, 10)).find(value => value > 0 && value < 130) ?? null;
}

export async function getDiskSmart({ node, disk }) {
  const safeNode = safeNodeName(node);
  if (typeof disk !== 'string' || !/^\/dev\/[a-zA-Z0-9._/-]{1,120}$/.test(disk) || disk.includes('..')) throw new Error('Invalid disk device path.');
  const data = await pveRequest(`/nodes/${safeNode}/disks/smart?disk=${encodeURIComponent(disk)}`);
  return { ...data, temperature: smartTemperature(data) };
}

export async function rollbackResourceSnapshot({ node, type, vmid, snapshot, confirmation }) {
  const safeNode = safeNodeName(node), safeType = safeResourceType(type), safeId = safeVmid(vmid);
  if (typeof snapshot !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,39}$/.test(snapshot)) throw new Error('Invalid snapshot name.');
  if (confirmation !== `ROLLBACK ${safeId}`) throw new Error(`Type ROLLBACK ${safeId} to confirm this recovery operation.`);
  const data = await pveRequest(`/nodes/${safeNode}/${safeType}/${safeId}/snapshot/${encodeURIComponent(snapshot)}/rollback`, { method: 'POST' });
  return { task: data, accepted: true };
}

export function validateCloneInput({ node, type, vmid, newVmid, name, storage }) {
  const safeNode = safeNodeName(node), safeType = safeResourceType(type), safeSourceId = safeVmid(vmid);
  const targetId = safeVmid(newVmid);
  if (targetId === safeSourceId) throw new Error('The clone must use a different VM/CT ID.');
  if (typeof name !== 'string' || name.length > 63 || !/^[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?$/.test(name)) throw new Error('Name must be a valid 1–63 character host name using letters, numbers and internal hyphens.');
  if (storage !== undefined && storage !== '' && (typeof storage !== 'string' || !/^[a-zA-Z0-9._-]{1,64}$/.test(storage))) throw new Error('Invalid target storage identifier.');
  return { node: safeNode, type: safeType, vmid: safeSourceId, newVmid: targetId, name, storage: storage || '' };
}

export async function cloneResource(args) {
  const input = validateCloneInput(args);
  const body = { newid: input.newVmid, full: 1 };
  if (input.type === 'qemu') body.name = input.name;
  else body.hostname = input.name;
  if (input.storage) body.storage = input.storage;
  const data = await pveRequest(`/nodes/${input.node}/${input.type}/${input.vmid}/clone`, { method: 'POST', body });
  return { task: data, accepted: true, source: input.vmid, newVmid: input.newVmid, name: input.name };
}

export async function listNodeBackups({ node, storage }) {
  const safeNode = safeNodeName(node);
  if (typeof storage !== 'string' || !/^[a-zA-Z0-9._-]{1,64}$/.test(storage)) throw new Error('Invalid backup storage identifier.');
  const items = await pveRequest(`/nodes/${safeNode}/storage/${encodeURIComponent(storage)}/content?content=backup`);
  return (Array.isArray(items) ? items : []).filter(item => item.content === 'backup' && typeof item.volid === 'string').map(item => ({
    volid: item.volid,
    vmid: Number(item.vmid) || null,
    ctime: Number(item.ctime) || null,
    size: Number(item.size) || 0,
    format: item.format || '',
  }));
}

export function parseProxmoxSize(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return 0;
  const match = String(value).trim().match(/^(\d+(?:\.\d+)?)([KMGTPE]?)(?:B)?$/i);
  if (!match) return 0;
  const units = { '': 1, K: 1024, M: 1024 ** 2, G: 1024 ** 3, T: 1024 ** 4, P: 1024 ** 5, E: 1024 ** 6 };
  return Math.floor(Number(match[1]) * units[match[2].toUpperCase()]);
}

export function estimateProvisionedGuestBytes(type, guestConfig) {
  const safeType = safeResourceType(type);
  if (!guestConfig || typeof guestConfig !== 'object') return { bytes: 0, disks: [] };
  const disks = [];
  for (const [key, value] of Object.entries(guestConfig)) {
    const diskKey = safeType === 'qemu' ? /^(?:scsi|virtio|sata|ide)\d+$/ : /^(?:rootfs|mp\d+)$/;
    if (!diskKey.test(key) || typeof value !== 'string' || /(?:^|,)media=cdrom(?:,|$)/.test(value)) continue;
    const size = value.split(',').map(part => part.trim()).find(part => part.startsWith('size='))?.slice(5) || '';
    const bytes = parseProxmoxSize(size);
    if (bytes > 0) disks.push({ key, bytes });
  }
  return { bytes: disks.reduce((sum, item) => sum + item.bytes, 0), disks };
}

export async function getBackupPreflight({ node, type, vmid, storage }) {
  const safeNode = safeNodeName(node), safeType = safeResourceType(type), safeId = safeVmid(vmid);
  if (typeof storage !== 'string' || !/^[a-zA-Z0-9._-]{1,64}$/.test(storage)) throw new Error('Invalid backup storage identifier.');
  const [storageOptions, storageStatus, guestConfig, backups] = await Promise.all([
    pveRequest(`/nodes/${safeNode}/storage?storage=${encodeURIComponent(storage)}`),
    pveRequest(`/nodes/${safeNode}/storage/${encodeURIComponent(storage)}/status`),
    pveRequest(`/nodes/${safeNode}/${safeType}/${safeId}/config`),
    listNodeBackups({ node: safeNode, storage }).catch(() => []),
  ]);
  const target = (Array.isArray(storageOptions) ? storageOptions : []).find(item => item.storage === storage);
  const content = String(target?.content || '').split(',').map(value => value.trim()).filter(Boolean);
  if (!target || target.active === 0 || target.active === false) throw new Error('Selected backup storage is unavailable or inactive on this node.');
  if (!content.includes('backup')) throw new Error('Selected storage does not advertise backup content support.');
  const diskEstimate = estimateProvisionedGuestBytes(safeType, guestConfig);
  const ownBackups = backups.filter(item => item.vmid === safeId && item.size > 0);
  const previousBytes = ownBackups.reduce((max, item) => Math.max(max, item.size), 0);
  const available = finiteOrNull(storageStatus?.avail);
  const total = finiteOrNull(storageStatus?.total);
  const used = finiteOrNull(storageStatus?.used);
  const estimateBytes = previousBytes || diskEstimate.bytes;
  const estimateBasis = previousBytes ? 'largest-existing-backup' : diskEstimate.bytes ? 'provisioned-virtual-disk-capacity' : 'unknown';
  const enoughForEstimate = available !== null && available >= 0 && estimateBytes > 0 ? available >= estimateBytes : null;
  const warnings = [];
  if (estimateBasis === 'largest-existing-backup') warnings.push('Estimate uses the largest existing backup for this guest. Compression and guest data may change the next backup size.');
  else if (estimateBasis === 'provisioned-virtual-disk-capacity') warnings.push('No previous backup was found. The estimate uses configured virtual disk sizes as a conservative reference; thin provisioning, sparse blocks and compression can make actual backup size different.');
  else warnings.push('NEXUS could not derive a reliable size estimate from the guest configuration or existing archives. Check capacity manually.');
  if (enoughForEstimate === false) warnings.push('Available capacity is below the reference estimate. Do not start until you have checked the destination and freed space or selected another storage.');
  if (enoughForEstimate === true) warnings.push('Available space exceeds the reference estimate, but this is not a guarantee of success. Keep additional headroom for concurrent workloads.');
  if (available === null) warnings.push('Proxmox did not return available storage capacity.');
  return {
    node: safeNode, type: safeType, vmid: safeId,
    storage: { id: storage, total, used, available, content },
    estimate: { bytes: estimateBytes, basis: estimateBasis, diskBreakdown: diskEstimate.disks, previousBackupCount: ownBackups.length },
    capacity: { enoughForEstimate, marginBytes: available !== null && estimateBytes > 0 ? available - estimateBytes : null },
    warnings,
    advisoryOnly: true,
    checkedAt: new Date().toISOString(),
  };
}

export function validateRestoreInput({ node, type, archive, newVmid, storage }) {
  const safeNode = safeNodeName(node);
  const safeType = safeResourceType(type);
  const targetId = safeVmid(newVmid);
  if (typeof archive !== 'string' || archive.length > 255 || !/^[a-zA-Z0-9._-]+:backup\/vzdump-(?:qemu|lxc)-[0-9]+-[0-9_-]+\.(?:vma|tar)(?:\.(?:zst|lzo|gz))?$/.test(archive)) {
    throw new Error('Select a valid Proxmox vzdump backup archive.');
  }
  const archiveType = archive.includes(':backup/vzdump-qemu-') ? 'qemu' : 'lxc';
  if (archiveType !== safeType) throw new Error('The selected backup archive type does not match the restore target type.');
  const sourceId = Number(archive.match(/vzdump-(?:qemu|lxc)-(\d+)-/)[1]);
  if (sourceId === targetId) throw new Error('Restore to a new, unused guest ID. Overwriting an existing guest is not supported in this workflow.');
  if (storage !== undefined && storage !== '' && (typeof storage !== 'string' || !/^[a-zA-Z0-9._-]{1,64}$/.test(storage))) throw new Error('Invalid target storage identifier.');
  return { node: safeNode, type: safeType, archive, newVmid: targetId, sourceVmid: sourceId, storage: storage || '' };
}

export async function restoreGuestBackup(args) {
  const input = validateRestoreInput(args);
  const body = input.type === 'qemu'
    ? { vmid: input.newVmid, archive: input.archive, ...(input.storage ? { storage: input.storage } : {}) }
    : { vmid: input.newVmid, ostemplate: input.archive, restore: 1, ...(input.storage ? { storage: input.storage } : {}) };
  const data = await pveRequest(`/nodes/${input.node}/${input.type}`, { method: 'POST', body });
  return { task: data, accepted: true, sourceVmid: input.sourceVmid, newVmid: input.newVmid, type: input.type };
}

export async function getRestorePreflight(args) {
  const input = validateRestoreInput(args);
  const sourceStorage = input.archive.split(':', 1)[0];
  const [backups, resources, storageList, storageStatus] = await Promise.all([
    listNodeBackups({ node: input.node, storage: sourceStorage }),
    pveRequest('/cluster/resources?type=vm'),
    input.storage ? pveRequest(`/nodes/${safeNodeName(input.node)}/storage?storage=${encodeURIComponent(input.storage)}`) : Promise.resolve([]),
    input.storage ? pveRequest(`/nodes/${safeNodeName(input.node)}/storage/${encodeURIComponent(input.storage)}/status`) : Promise.resolve(null),
  ]);
  const targetStorage = input.storage
    ? (Array.isArray(storageList) ? storageList : []).find(item => item.storage === input.storage) || null
    : null;
  const { buildRestorePreflight } = await import('./backup-lifecycle.js');
  return buildRestorePreflight({
    ...input,
    backups,
    resources: Array.isArray(resources) ? resources : [],
    targetStorage,
    storageStatus,
  });
}


export function validatePbsRestoreInput({ node, store, backupType, backupId, backupTime, newVmid, targetStorage = '', verificationState = 'unverified', confirmation = '' }) {
  const safeNode = safeNodeName(node);
  const type = backupType === 'vm' ? 'qemu' : backupType === 'ct' ? 'lxc' : '';
  if (!type) throw new Error('Only PBS VM and container snapshots can be restored.');
  if (typeof backupId !== 'string' || !/^\d{1,9}$/.test(backupId)) throw new Error('Invalid PBS backup ID.');
  if (typeof store !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(store)) throw new Error('Invalid PBS datastore identifier.')
  const timestamp = Number(backupTime);
  if (!Number.isInteger(timestamp) || timestamp < 1 || timestamp > Math.floor(Date.now() / 1000) + 300) throw new Error('Invalid PBS snapshot timestamp.');
  const targetId = safeVmid(newVmid);
  if (targetId === Number(backupId)) throw new Error('Restore to a different, new guest ID; restoring over the original ID is not supported.');
  if (targetStorage && (typeof targetStorage !== 'string' || !/^[a-zA-Z0-9._-]{1,64}$/.test(targetStorage))) throw new Error('Invalid target storage identifier.');
  if (!['verified', 'unverified', 'failed'].includes(verificationState)) throw new Error('Invalid PBS verification state.');
  if (verificationState === 'failed') throw new Error('This PBS snapshot has a failed verification result. Restore is blocked to avoid relying on a known-bad recovery point.');
  const requiredConfirmation = verificationState === 'unverified' ? `RESTORE UNVERIFIED PBS ${targetId}` : `RESTORE PBS ${targetId}`;
  if (confirmation !== requiredConfirmation) throw new Error(`Type ${requiredConfirmation} to confirm this restore.`);
  return { node: safeNode, store, type, backupType, backupId, backupTime: timestamp, newVmid: targetId, targetStorage, verificationState, requiredConfirmation };
}

/** Restore one exact PBS snapshot through a PBS datastore already configured in PVE. */
export async function restorePbsSnapshot(args) {
  const input = validatePbsRestoreInput(args);
  const [resources, storages] = await Promise.all([
    pveRequest('/cluster/resources?type=vm'),
    pveRequest('/storage'),
  ]);
  const collision = (Array.isArray(resources) ? resources : []).some(item => Number(item.vmid) === input.newVmid);
  if (collision) throw new Error(`Guest ID ${input.newVmid} is already in use somewhere in the cluster. Choose another ID.`);
  const targetNode = decodeURIComponent(input.node);
  const sourceStore = (Array.isArray(storages) ? storages : []).find(item =>
    item.type === 'pbs' && item.datastore === args.store && item.disable !== 1 && item.disable !== true &&
    (!item.nodes || String(item.nodes).split(',').map((s) => s.trim()).includes(targetNode))
  );
  if (!sourceStore?.storage) throw new Error(`No active Proxmox PBS storage is configured for datastore ${args.store}. Add that datastore under Datacenter → Storage first.`);
  const pveStorageId = String(sourceStore.storage);
  if (!/^[a-zA-Z0-9._-]{1,64}$/.test(pveStorageId)) throw new Error('Proxmox returned an invalid PBS storage ID.');
  let targetStorage = '';
  if (input.targetStorage) {
    const [available, status] = await Promise.all([
      pveRequest(`/nodes/${input.node}/storage?storage=${encodeURIComponent(input.targetStorage)}`),
      pveRequest(`/nodes/${input.node}/storage/${encodeURIComponent(input.targetStorage)}/status`),
    ]);
    targetStorage = (Array.isArray(available) ? available : []).find(item => item.storage === input.targetStorage && item.active !== 0 && item.active !== false);
    if (!targetStorage) throw new Error('The selected target storage is not active on the destination node.');
    const required = input.type === 'qemu' ? 'images' : 'rootdir';
    if (!String(targetStorage.content || '').split(',').map(value => value.trim()).includes(required)) throw new Error(`Target storage ${input.targetStorage} does not support ${required}.`);
    const availableBytes = finiteOrNull(status?.avail);
    if (availableBytes !== null && availableBytes <= 0) throw new Error('The selected target storage reports no free space.');
  }
  const timestamp = new Date(input.backupTime * 1000).toISOString().replace('.000Z', 'Z');
  const archive = `${pveStorageId}:backup/${input.backupType}/${input.backupId}/${timestamp}`;
  const body = input.type === 'qemu'
    ? { vmid: input.newVmid, archive, ...(input.targetStorage ? { storage: input.targetStorage } : {}) }
    : { vmid: input.newVmid, ostemplate: archive, restore: 1, ...(input.targetStorage ? { storage: input.targetStorage } : {}) };
  const task = await pveRequest(`/nodes/${input.node}/${input.type}`, { method: 'POST', body });
  return { accepted: true, task, type: input.type, sourceVmid: Number(input.backupId), newVmid: input.newVmid, pveStorage: pveStorageId, targetStorage: input.targetStorage || 'Proxmox default', verificationState: input.verificationState };
}


function safeGuestName(value) {
  if (typeof value !== 'string' || value.length < 1 || value.length > 63 || !/^[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?$/.test(value)) {
    throw new Error('Guest name must be 1–63 characters using letters, numbers and internal hyphens.');
  }
  return value;
}
function safePositiveInt(value, label, min, max) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) throw new Error(`${label} must be a whole number between ${min} and ${max}.`);
  return number;
}
export function safeStorageId(value) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9._-]{1,64}$/.test(value)) throw new Error('Invalid storage identifier.');
  return value;
}
function safeBridge(value) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9._-]{1,32}$/.test(value)) throw new Error('Invalid network bridge.');
  return value;
}

function safeLxcPassword(value) {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value !== 'string' || value.length < 12 || value.length > 128 || !/\S/.test(value)) throw new Error('LXC root password must contain 12–128 characters.');
  return value;
}

function safeSshPublicKeys(value) {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value !== 'string' || value.length > 8192) throw new Error('SSH public keys must be 8 KB or fewer.');
  const lines = value.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (lines.length > 8) throw new Error('Enter no more than 8 SSH public keys.');
  const valid = lines.every(line => /^(?:ssh-ed25519|ssh-rsa|ecdsa-sha2-nistp256|ecdsa-sha2-nistp384|ecdsa-sha2-nistp521)\s+[A-Za-z0-9+/]{20,}={0,3}(?:\s+[^\r\n]{0,128})?$/.test(line));
  if (!valid) throw new Error('Each SSH key must be a valid OpenSSH public key (ed25519, RSA or NIST ECDSA).');
  return lines.join('\n');
}

function safeVolumeId(value, kind) {
  const prefix = kind === 'iso' ? 'iso' : 'vztmpl';
  if (typeof value !== 'string' || value.length > 220 || !new RegExp(`^[a-zA-Z0-9._-]{1,64}:${prefix}/[a-zA-Z0-9._+=~()-]{1,140}$`).test(value)) {
    throw new Error(`Select a valid Proxmox ${kind === 'iso' ? 'ISO image' : 'container template'}.`);
  }
  return value;
}

export function normalizeProvisioningCapacity(status, resources, node) {
  const numberOrNull = value => Number.isFinite(Number(value)) && Number(value) >= 0 ? Number(value) : null;
  const cpuThreads = numberOrNull(status?.cpuinfo?.cpus ?? status?.cpuinfo?.cores);
  const memoryTotalBytes = numberOrNull(status?.memory?.total);
  const memoryUsedBytes = numberOrNull(status?.memory?.used);
  const guests = (Array.isArray(resources) ? resources : []).filter(item =>
    item && item.node === node && ['qemu', 'lxc'].includes(item.type) && !Number(item.template), // a template never runs
  );
  const allocatedVcpu = guests.reduce((sum, item) => sum + (numberOrNull(item.maxcpu) || 0), 0);
  const allocatedMemoryBytes = guests.reduce((sum, item) => sum + (numberOrNull(item.maxmem) || 0), 0);
  return {
    cpuThreads,
    memoryTotalBytes,
    memoryUsedBytes,
    memoryFreeBytes: memoryTotalBytes !== null && memoryUsedBytes !== null ? Math.max(0, memoryTotalBytes - memoryUsedBytes) : null,
    allocatedVcpu,
    allocatedMemoryBytes,
    configuredGuests: guests.length,
    note: 'Configured guest allocations include stopped guests. CPU and RAM can be overcommitted; Proxmox remains the final authority when creating guests.',
  };
}

export async function getProvisioningCatalog(node) {
  const safeNode = safeNodeName(node);
  const [storageItems, networkItems, resources, nodeStatus, freeVmid] = await Promise.all([
    pveRequest(`/nodes/${safeNode}/storage`),
    pveRequest(`/nodes/${safeNode}/network`),
    pveRequest('/cluster/resources?type=vm'),
    pveRequest(`/nodes/${safeNode}/status`).catch(error => ({ _error: error.message })),
    pveRequest('/cluster/nextid').catch(() => null), // also knows the guests this token may not see
  ]);
  const storage = (storageItems || []).filter(item => item && item.storage && item.active !== 0 && item.active !== false);
  const isoVolumes = [], templates = [];
  await Promise.all(storage.map(async item => {
    const id = safeStorageId(item.storage);
    const content = String(item.content || '').split(',').map(value => value.trim());
    const jobs = [];
    if (content.includes('iso')) {
      jobs.push(pveRequest(`/nodes/${safeNode}/storage/${encodeURIComponent(id)}/content?content=iso`)
        .then(items => { isoVolumes.push(...(items || []).filter(entry => entry.volid && entry.content === 'iso').map(entry => ({ volid: entry.volid, name: entry.volid.split('/').pop(), storage: id }))); })
        .catch(() => {}));
    }
    if (content.includes('vztmpl')) {
      jobs.push(pveRequest(`/nodes/${safeNode}/storage/${encodeURIComponent(id)}/content?content=vztmpl`)
        .then(items => { templates.push(...(items || []).filter(entry => entry.volid && entry.content === 'vztmpl').map(entry => ({ volid: entry.volid, name: entry.volid.split('/').pop(), storage: id }))); })
        .catch(() => {}));
    }
    await Promise.all(jobs);
  }));
  const bridges = (networkItems || []).filter(item => item.type === 'bridge' && item.iface && item.active !== 0).map(item => item.iface).filter(value => /^[a-zA-Z0-9._-]{1,32}$/.test(value));
  const usedIds = (resources || []).filter(item => item.vmid !== undefined).map(item => Number(item.vmid)).filter(Number.isInteger);
  const used = new Set(usedIds);
  let nextVmid = Number(freeVmid) || 100;
  while (used.has(nextVmid) && nextVmid < 999999999) nextVmid++;
  return {
    node,
    capacity: normalizeProvisioningCapacity(nodeStatus, resources, safeNode),
    capacityError: nodeStatus?._error || null,
    storages: storage.map(item => ({ storage: item.storage, content: String(item.content || '').split(',').map(value => value.trim()), active: Boolean(item.active), total: Number(item.total) || 0, used: Number(item.used) || 0, avail: finiteOrNull(item.avail) })),
    isoVolumes: isoVolumes.sort((a, b) => a.name.localeCompare(b.name)),
    templates: templates.sort((a, b) => a.name.localeCompare(b.name)),
    bridges: [...new Set(bridges)].sort(),
    usedIds,
    nextVmid,
  };
}

export function validateCreateGuestInput(input) {
  const node = safeNodeName(input.node);
  const type = safeResourceType(input.type);
  const vmid = safeVmid(input.vmid);
  const name = safeGuestName(input.name);
  const cores = safePositiveInt(input.cores, 'CPU cores', 1, 32);
  const memory = safePositiveInt(input.memory, 'Memory (MB)', type === 'qemu' ? 512 : 128, 131072);
  const diskGb = safePositiveInt(input.diskGb, 'Disk size (GB)', type === 'qemu' ? 8 : 2, 4096);
  const storage = safeStorageId(input.storage);
  const bridge = safeBridge(input.bridge);
  if (type === 'qemu') {
    const iso = safeVolumeId(input.iso, 'iso');
    const ostype = ['l26', 'win10', 'win11', 'other'].includes(input.ostype) ? input.ostype : 'l26';
    return { node, type, vmid, name, cores, memory, diskGb, storage, bridge, iso, ostype };
  }
  const template = safeVolumeId(input.template, 'vztmpl');
  const sshPublicKeys = safeSshPublicKeys(input.sshPublicKeys);
  const rootPassword = safeLxcPassword(input.rootPassword);
  const rootShell = input.rootShell === true; // its terminal opens as root, so there is always a way in
  if (!rootShell && !sshPublicKeys && !rootPassword) throw new Error('Provide an SSH public key or an initial LXC root password.');
  return {
    node, type, vmid, name, cores, memory, diskGb, storage, bridge, template, sshPublicKeys, rootPassword, rootShell,
    swap: safePositiveInt(input.swap ?? 512, 'Swap (MB)', 0, 16384), nesting: input.nesting !== false, onboot: input.onboot === true,
  };
}

export function validateStorageCapacity({ availableBytes, diskGb }) {
  const requiredBytes = safePositiveInt(diskGb, 'Disk size (GB)', 1, 4096) * 1024 ** 3;
  const available = availableBytes === undefined || availableBytes === null ? null : Number(availableBytes);
  if (available !== null && (!Number.isFinite(available) || available < 0)) throw new Error('Storage capacity returned an invalid free-space value.');
  return { known: available !== null, requiredBytes, availableBytes: available, enough: available === null || requiredBytes <= available };
}

export async function createGuest(input) {
  const guest = validateCreateGuestInput(input);
  const catalog = await getProvisioningCatalog(guest.node);
  if (catalog.usedIds.includes(guest.vmid)) throw new Error(`Guest ID ${guest.vmid} is already in use.`);
  const targetStorage = catalog.storages.find(item => item.storage === guest.storage);
  const requiredContent = guest.type === 'qemu' ? 'images' : 'rootdir';
  if (!targetStorage?.content.includes(requiredContent)) throw new Error(`Storage ${guest.storage} is not available for ${guest.type === 'qemu' ? 'VM disk images' : 'LXC root filesystems'}.`);
  const capacityCheck = validateStorageCapacity({ availableBytes: targetStorage.avail, diskGb: guest.diskGb });
  if (!capacityCheck.enough) {
    throw new Error(`Insufficient reported free space on ${guest.storage}: ${guest.diskGb} GB requested, ${(capacityCheck.availableBytes / 1024 ** 3).toFixed(1)} GB available. Refresh capacity and choose a smaller disk or another storage pool.`);
  }
  if (!catalog.bridges.includes(guest.bridge)) throw new Error(`Network bridge ${guest.bridge} is not available on node ${guest.node}.`);
  if (guest.type === 'qemu') {
    if (!catalog.isoVolumes.some(item => item.volid === guest.iso)) throw new Error('The selected ISO is no longer available on this node. Refresh the provisioning form.');
    const body = {
      vmid: guest.vmid, name: guest.name, cores: guest.cores, sockets: 1, memory: guest.memory,
      ostype: guest.ostype, scsihw: 'virtio-scsi-single', scsi0: `${guest.storage}:${guest.diskGb},discard=on,iothread=1`,
      ide2: `${guest.iso},media=cdrom`, net0: `virtio,bridge=${guest.bridge}`, boot: 'order=scsi0;ide2',
      agent: 1, onboot: 0, start: 0,
    };
    const task = await pveRequest(`/nodes/${guest.node}/qemu`, { method: 'POST', body });
    return { accepted: true, task, guest: { node: guest.node, type: guest.type, vmid: guest.vmid, name: guest.name } };
  }
  if (!catalog.templates.some(item => item.volid === guest.template)) throw new Error('The selected container template is no longer available on this node. Refresh the provisioning form.');
  const body = {
    vmid: guest.vmid, hostname: guest.name, ostemplate: guest.template, cores: guest.cores,
    memory: guest.memory, swap: guest.swap, rootfs: `${guest.storage}:${guest.diskGb}`,
    net0: `name=eth0,bridge=${guest.bridge},ip=dhcp`, unprivileged: 1, onboot: guest.onboot ? 1 : 0, start: 0,
    ...(guest.nesting ? { features: 'nesting=1' } : {}), // Proxmox's own default for new containers; systemd needs it
    ...(guest.rootShell ? { cmode: 'shell' } : {}),
    ...(guest.sshPublicKeys ? { 'ssh-public-keys': guest.sshPublicKeys } : {}),
    ...(guest.rootPassword ? { password: guest.rootPassword } : {}),
  };
  const task = await pveRequest(`/nodes/${guest.node}/lxc`, { method: 'POST', body, timeoutMs: Math.max(30_000, config.requestTimeoutMs) });
  return { accepted: true, task, guest: { node: guest.node, type: guest.type, vmid: guest.vmid, name: guest.name } };
}

/** Creates a container with the next free ID, or with the given one. */
export async function createContainer({ vmid = null, ...guest }) {
  for (let attempt = 1; ; attempt++) {
    const id = vmid ?? Number(await pveRequest('/cluster/nextid'));
    try {
      const { task } = await createGuest({ ...guest, vmid: id });
      return { task, vmid: id };
    } catch (error) {
      // Someone else can take the free ID between asking and creating.
      if (vmid || attempt >= 3 || !/already (exists|in use)/i.test(error.message)) throw error;
    }
  }
}
