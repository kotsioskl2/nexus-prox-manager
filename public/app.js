const state = {
  status: null,
  overview: null,
  activeView: 'overview',
  filter: 'all',
  pendingAction: null,
  loading: false,
  operations: null,
  hostMaintenance: null,
  hostMaintenanceLoading: false,
  firewallInventory: null,
  firewallLoading: false,
  sdnInventory: null,
  sdnLoading: false,
  clusterHealth: null,
  clusterHealthLoading: false,
  pbsInventory: null,
  pbsLoading: false,
  audit: [],
  operationsLoading: false,
  backups: [],
  dockerStatus: null,
  dockerContainers: [],
  dockerLoading: false,
  dockerError: '',
  dockerProjects: [],
  composeHistory: [],
  dockerImages: [],
  dockerMaintenance: null,
  dockerImageUpdates: null,
  dockerUpdatesLoading: false,
  composeConfigured: false,
  provisioningCatalog: null,
  provisioningLoading: false,
  automation: { policies: [], maintenanceWindows: [], alerts: [], metrics: [], webhookConfigured: false },
  rrd: { node: '', timeframe: 'hour', samples: [], fetchedAt: 0, error: '' },
  storageRrd: { node: '', storage: '', timeframe: 'day', samples: [], fetchedAt: 0, error: '' },
  guestRrd: { key: '', timeframe: 'hour', samples: [], fetchedAt: 0, error: '' },
};

let storageRequestSequence = 0;
let guestTerminalConnection = null;
let guestVncConnection = null;
let pbsRestoreMonitorSequence = 0;

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

function escapeHtml(value = '') {
  return String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
}
function clampPercent(value) { return Math.max(0, Math.min(100, Number.isFinite(value) ? value : 0)); }
function pct(value, total) { return total > 0 ? clampPercent(value / total * 100) : 0; }
function bytes(value, precision = 1) {
  const n = Number(value || 0);
  if (!n) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  const index = Math.min(Math.floor(Math.log(n) / Math.log(1024)), units.length - 1);
  return `${(n / (1024 ** index)).toFixed(precision)} ${units[index]}`;
}
function compactBytes(value) {
  const n = Number(value || 0);
  if (!n) return '0';
  const units = ['B', 'K', 'M', 'G', 'T', 'P'];
  const index = Math.min(Math.floor(Math.log(n) / Math.log(1024)), units.length - 1);
  return `${(n / (1024 ** index)).toFixed(index > 1 ? 1 : 0)}${units[index]}`;
}
function duration(seconds) {
  const s = Math.max(0, Math.floor(Number(seconds || 0)));
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60);
  if (d) return `${d}d ${String(h).padStart(2, '0')}h`;
  if (h) return `${h}h ${String(m).padStart(2, '0')}m`;
  return `${m}m`;
}
function timeAgo(seconds) {
  if (!seconds) return '—';
  const diff = Math.max(0, Date.now() / 1000 - Number(seconds));
  if (diff < 60) return 'Just now';
  if (diff < 3600) return `${Math.floor(diff / 60)} min ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)} hr ago`;
  return `${Math.floor(diff / 86400)} days ago`;
}
function formatClock(date) {
  if (!date) return 'Waiting for data';
  return `UPDATED ${new Date(date).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
}
function showToast(message, type = 'success') {
  const toast = document.createElement('div');
  toast.className = `toast ${type === 'error' ? 'error' : ''}`;
  toast.textContent = message;
  $('#toast-region').append(toast);
  setTimeout(() => toast.remove(), 3700);
}
async function api(path, options = {}) {
  const response = await fetch(path, {
    credentials: 'same-origin',
    headers: { ...(options.body ? { 'Content-Type': 'application/json' } : {}), ...(options.headers || {}) },
    ...options,
  });
  const data = await response.json().catch(() => ({}));
  if (response.status === 401) {
    showLogin();
    throw new Error('Please sign in to continue.');
  }
  if (!response.ok) throw new Error(data.error || `Request failed (${response.status}).`);
  return data;
}
function showLogin() {
  const userInput = $('#login-username');
  if (!userInput.value) {
    try { userInput.value = localStorage.getItem('nexus_last_user') || ''; } catch { /* ignore storage errors */ }
  }
  $('#login-screen').hidden = false;
  (userInput.value ? $('#login-password') : userInput).focus();
}
function hideLogin() {
  $('#login-screen').hidden = true;
  $('#login-error').textContent = '';
  const pwd = $('#login-password');
  pwd.value = '';
  pwd.type = 'password';
  const toggle = $('#login-password-toggle');
  if (toggle) { toggle.textContent = 'Show'; toggle.setAttribute('aria-pressed', 'false'); toggle.setAttribute('aria-label', 'Show password'); }
}
function setView(view) {
  state.activeView = view;
  $$('.page-view').forEach(section => section.classList.toggle('active', section.id === `view-${view}`));
  $$('.nav-item[data-view], .mobile-nav button[data-view]').forEach(button => button.classList.toggle('active', button.dataset.view === view));
  const title = ({ overview: 'Overview', compute: 'VMs & Containers', docker: 'Docker', storage: 'Storage', activity: 'Activity', operations: 'Operations', services: 'App launcher', settings: 'Settings' })[view] || 'Overview';
  $('#breadcrumb-current').textContent = title;
  window.location.hash = view;
  if (view === 'operations' || view === 'storage') loadOperations();
  if (view === 'storage') loadStorageHistory(state.storageRrd.timeframe || 'day');
  if (view === 'docker') loadDocker();
  if (view === 'compute') loadProvisioning();
}
function resources() { return state.overview?.resources || []; }
function computeResources() { return resources().filter(item => item.type === 'qemu' || item.type === 'lxc'); }
function storages() { return resources().filter(item => item.type === 'storage'); }
function nodes() { return state.overview?.nodes || []; }
function primaryNode() { return nodes()[0] || {}; }
function isRunning(item) { return String(item.status || '').toLowerCase() === 'running'; }
function nodeMemory(node) {
  const memory = node?.details?.memory || {};
  return { used: Number(memory.used || 0), total: Number(memory.total || 0) };
}
function storageCapacity(item) {
  const used = Number(item.used ?? item.disk ?? 0);
  const total = Number(item.total ?? item.maxdisk ?? 0);
  return { used, total, percent: pct(used, total) };
}
function activeResources() { return computeResources().filter(isRunning); }
function resourceGlyph(item) { return item.type === 'qemu' ? '▦' : '⬡'; }
function resourceLabel(item) { return item.type === 'qemu' ? 'Virtual machine' : 'LXC container'; }
function renderConnection() {
  const demo = !!state.status?.demo;
  const connected = state.overview?.connected;
  const pill = $('#connection-pill');
  const dot = $('.pulse-dot', pill);
  dot.classList.toggle('online', !!connected);
  dot.classList.toggle('offline', connected === false);
  const label = demo ? 'Preview environment' : connected === false ? 'Connection issue' : 'Proxmox connected';
  $('span:last-child', pill).textContent = label;
  $('#sidebar-dot').className = `pulse-dot ${connected ? 'online' : 'offline'}`;
  $('#sidebar-node-state').textContent = demo ? 'Demo data' : connected === false ? 'Connection issue' : 'Connected';
  $('#sidebar-node-name').textContent = primaryNode().node || 'Proxmox node';
  $('#demo-banner').hidden = !demo;
  $('#running-label').textContent = demo ? 'SAMPLE STATUS' : 'LIVE STATUS';
}
function renderMetrics() {
  const node = primaryNode();
  const status = node.details || {};
  const cpu = clampPercent(Number(status.cpu ?? node.cpu ?? 0) * 100);
  const memory = nodeMemory(node);
  const ram = pct(memory.used, memory.total);
  const storage = storages().find(item => item.storage === 'storage') || storages()[0];
  const disk = storage ? storageCapacity(storage) : { used: 0, total: 0, percent: 0 };
  $('#cpu-value').textContent = `${Math.round(cpu)}%`;
  $('#cpu-meter').style.width = `${cpu}%`;
  $('#cpu-detail').textContent = `${status.cpus || node.maxcpu || '—'} logical CPU threads`;
  $('#cpu-state').textContent = cpu > 80 ? 'HIGH LOAD' : 'NODE';
  $('#memory-value').textContent = memory.total ? bytes(memory.used) : '—';
  $('#memory-meter').style.width = `${ram}%`;
  $('#memory-detail').textContent = memory.total ? `${bytes(memory.used)} of ${bytes(memory.total)}` : 'Memory metrics unavailable';
  $('#storage-value').textContent = disk.total ? `${Math.round(disk.percent)}%` : '—';
  $('#storage-meter').style.width = `${disk.percent}%`;
  $('#storage-detail').textContent = storage ? `${bytes(disk.used)} of ${bytes(disk.total)} · ${storage.storage}` : 'No storage data';
  $('#uptime-value').textContent = status.uptime || node.uptime ? duration(status.uptime || node.uptime) : '—';
  $('#uptime-detail').textContent = `${nodes().length || 0} node${nodes().length === 1 ? '' : 's'} detected`;
  const all = computeResources();
  const vms = all.filter(item => item.type === 'qemu');
  const cts = all.filter(item => item.type === 'lxc');
  $('#vm-count').textContent = vms.length;
  $('#ct-count').textContent = cts.length;
  $('#vm-running').textContent = `${vms.filter(isRunning).length} running · ${vms.filter(x => !isRunning(x)).length} stopped`;
  $('#ct-running').textContent = `${cts.filter(isRunning).length} running · ${cts.filter(x => !isRunning(x)).length} stopped`;
  $('#nav-resource-count').textContent = all.length;
}
function renderNodeHealth() {
  const items = nodes();
  $('#node-health-count').textContent = `${items.length} node${items.length === 1 ? '' : 's'}`;
  $('#node-health-grid').innerHTML = items.length ? items.map(node => {
    const details = node.details || {};
    const memory = details.memory || {};
    const rawCpu = details.cpu ?? node.cpu;
    const cpu = rawCpu === undefined ? null : clampPercent(Number(rawCpu) * 100);
    const ram = Number(memory.total) > 0 ? pct(Number(memory.used || 0), Number(memory.total)) : null;
    const online = String(node.status || '').toLowerCase() === 'online' || Boolean(node.details);
    const status = online ? 'ONLINE' : 'OFFLINE';
    return `<article class="node-health-card"><div class="node-health-top"><div><strong>${escapeHtml(node.node || 'Unnamed node')}</strong><small>${escapeHtml(node.type || 'Proxmox node')}</small></div><span class="node-health-state ${online ? 'online' : 'offline'}"><i></i>${status}</span></div><div class="node-health-meters"><div><div class="node-meter-label"><span>CPU</span><strong>${cpu === null ? '—' : `${Math.round(cpu)}%`}</strong></div><div class="meter"><i style="width:${cpu === null ? 0 : cpu}%"></i></div></div><div><div class="node-meter-label"><span>MEMORY</span><strong>${ram === null ? '—' : `${Math.round(ram)}%`}</strong></div><div class="meter"><i style="width:${ram === null ? 0 : ram}%"></i></div></div></div><div class="node-health-foot"><span>${details.cpus || node.maxcpu || '—'} vCPU threads</span><span>${details.uptime || node.uptime ? duration(details.uptime || node.uptime) + ' uptime' : 'Uptime unavailable'}</span></div>${node.statusError ? `<small class="node-health-error">${escapeHtml(node.statusError)}</small>` : ''}</article>`;
  }).join('') : '<div class="empty-state">No Proxmox nodes were returned.</div>';
}
function chartPolyline(samples, key) {
  const valid = samples.filter(sample => Number.isFinite(Number(sample[key])));
  if (valid.length < 2) return '';
  const span = Math.max(1, valid.length - 1);
  return valid.map((sample, index) => {
    const x = 42 + (index / span) * 700;
    const y = 172 - (clampPercent(Number(sample[key])) / 100) * 142;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(' ');
}
function renderPerformanceHistory() {
  const nodeSelect = $('#performance-node');
  const availableNodes = nodes().map(node => node.node).filter(Boolean);
  const currentNode = availableNodes.includes(state.rrd.node) ? state.rrd.node : availableNodes[0];
  if (nodeSelect) {
    const previous = nodeSelect.value;
    nodeSelect.innerHTML = availableNodes.map(node => `<option value="${escapeHtml(node)}">${escapeHtml(node)}</option>`).join('');
    nodeSelect.value = availableNodes.includes(previous) ? previous : (currentNode || '');
    nodeSelect.disabled = availableNodes.length < 2;
  }
  $$('.performance-ranges [data-rrd-timeframe]').forEach(button => button.classList.toggle('selected', button.dataset.rrdTimeframe === state.rrd.timeframe));
  const chart = $('#performance-chart');
  const samples = state.rrd.samples || [];
  if (state.rrd.error) {
    chart.innerHTML = `<div class="empty-state">${escapeHtml(state.rrd.error)}</div>`;
    $('#performance-updated').textContent = 'History unavailable';
    $('#performance-summary').innerHTML = '';
    return;
  }
  if (samples.length < 2) {
    chart.innerHTML = '<div class="empty-state">Not enough Proxmox RRD samples are available yet.</div>';
    $('#performance-updated').textContent = samples.length ? '1 sample' : 'No samples returned';
    $('#performance-summary').innerHTML = '';
    return;
  }
  const cpu = chartPolyline(samples, 'cpuPercent');
  const memory = chartPolyline(samples, 'memoryPercent');
  const start = new Date(samples[0].time).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  const end = new Date(samples.at(-1).time).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  chart.innerHTML = `<svg class="rrd-svg" viewBox="0 0 760 210" role="img" aria-label="CPU and memory utilization history for ${escapeHtml(state.rrd.node)}"><g class="rrd-grid">${[30, 101, 172].map((y, index) => `<line x1="42" y1="${y}" x2="742" y2="${y}"/><text x="33" y="${y + 3}" text-anchor="end">${100 - index * 50}%</text>`).join('')}</g>${cpu ? `<polyline class="rrd-line rrd-cpu" points="${cpu}"/>` : ''}${memory ? `<polyline class="rrd-line rrd-memory" points="${memory}"/>` : ''}<text class="rrd-axis-label" x="42" y="198">${escapeHtml(start)}</text><text class="rrd-axis-label" x="742" y="198" text-anchor="end">${escapeHtml(end)}</text></svg>`;
  const avg = key => { const values = samples.map(sample => Number(sample[key])).filter(Number.isFinite); return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : null; };
  const peak = key => { const values = samples.map(sample => Number(sample[key])).filter(Number.isFinite); return values.length ? Math.max(...values) : null; };
  const averageCpu = avg('cpuPercent'), averageMemory = avg('memoryPercent'), peakCpu = peak('cpuPercent');
  $('#performance-updated').textContent = `${samples.length} points · ${state.rrd.fetchedAt ? formatClock(state.rrd.fetchedAt) : 'Proxmox RRD'}`;
  $('#performance-summary').innerHTML = `<span>AVG CPU <strong>${averageCpu === null ? '—' : `${averageCpu.toFixed(1)}%`}</strong></span><span>PEAK CPU <strong>${peakCpu === null ? '—' : `${peakCpu.toFixed(1)}%`}</strong></span><span>AVG MEMORY <strong>${averageMemory === null ? '—' : `${averageMemory.toFixed(1)}%`}</strong></span>`;
}
async function loadPerformanceHistory(timeframe = state.rrd.timeframe || 'hour', force = false) {
  const node = $('#performance-node')?.value || primaryNode().node;
  if (!node) return;
  const isFresh = state.rrd.node === node && state.rrd.timeframe === timeframe && Date.now() - state.rrd.fetchedAt < 60000;
  if (!force && isFresh) return;
  state.rrd = { ...state.rrd, node, timeframe, error: '' };
  $('#performance-chart').innerHTML = '<div class="empty-state">Loading Proxmox RRD history…</div>';
  try {
    const data = await api(`/api/nodes/${encodeURIComponent(node)}/rrd?timeframe=${encodeURIComponent(timeframe)}`);
    state.rrd = { node, timeframe, samples: data.samples || [], fetchedAt: Date.now(), error: '' };
  } catch (error) {
    state.rrd = { node, timeframe, samples: [], fetchedAt: Date.now(), error: error.message };
  }
  renderPerformanceHistory();
}
function resourceRow(item) {
  const usage = pct(item.mem || 0, item.maxmem || 0);
  const resourceName = escapeHtml(item.name || `${item.type.toUpperCase()} ${item.vmid}`);
  const status = isRunning(item);
  return `<div class="resource-row">
    <div class="resource-kind ${item.type}">${resourceGlyph(item)}</div>
    <div class="resource-meta"><strong>${resourceName}</strong><small>${item.type.toUpperCase()} · ID ${item.vmid} · ${escapeHtml(item.node || '—')}</small></div>
    <div class="resource-state"><i class="state-dot ${status ? 'running' : ''}"></i>${status ? 'Running' : 'Stopped'}</div>
    <div class="resource-usage"><div class="usage-label"><span>MEMORY</span><span>${status && item.maxmem ? Math.round(usage) + '%' : '—'}</span></div><div class="usage-bar"><i style="width:${status ? usage : 0}%"></i></div></div>
    <button class="row-action" data-open-resource="${item.type}:${item.vmid}" aria-label="Manage ${resourceName}" title="Manage resource">···</button>
  </div>`;
}
function renderOverviewResources() {
  const list = [...activeResources()].sort((a, b) => Number(a.vmid) - Number(b.vmid)).slice(0, 5);
  $('#overview-resources').innerHTML = list.length ? list.map(resourceRow).join('') : '<div class="empty-state">No running virtual machines or containers.</div>';
}
function renderCompute() {
  const all = computeResources().filter(item => state.filter === 'all' || item.type === state.filter).sort((a, b) => Number(a.vmid) - Number(b.vmid));
  $('#resource-total').textContent = `${all.length} resource${all.length === 1 ? '' : 's'}`;
  $('#all-resources').innerHTML = all.length ? all.map(item => {
    const running = isRunning(item);
    const memPct = pct(item.mem || 0, item.maxmem || 0);
    return `<article class="resource-card">
      <div class="resource-card-top"><div class="resource-kind ${item.type}">${resourceGlyph(item)}</div><div class="resource-card-name"><strong>${escapeHtml(item.name || `${item.type.toUpperCase()} ${item.vmid}`)}</strong><small>${item.type.toUpperCase()} / ${item.vmid} · ${escapeHtml(item.node || '—')}</small></div></div>
      <div class="resource-card-state"><i class="state-dot ${running ? 'running' : ''}"></i>${running ? 'Running' : 'Stopped'} <span style="color:#5d7186">·</span> ${resourceLabel(item)}</div>
      <div class="resource-stats"><div class="resource-stat"><span>Memory</span><strong>${running ? `${compactBytes(item.mem)} / ${compactBytes(item.maxmem)}` : `— / ${compactBytes(item.maxmem)}`}</strong></div><div class="resource-stat"><span>CPU allocation</span><strong>${item.maxcpu || '—'} vCPU</strong></div><div class="resource-stat"><span>Memory load</span><strong>${running && item.maxmem ? Math.round(memPct) + '%' : '—'}</strong></div><div class="resource-stat"><span>Uptime</span><strong>${running ? duration(item.uptime) : '—'}</strong></div></div>
      <div class="resource-card-actions"><button class="mini-action" data-open-resource="${item.type}:${item.vmid}">Details</button>${running ? `<button class="mini-action" data-action="shutdown" data-resource="${item.type}:${item.vmid}">Shutdown</button><button class="mini-action" data-action="reboot" data-resource="${item.type}:${item.vmid}">Reboot</button>` : `<button class="mini-action primary" data-action="start" data-resource="${item.type}:${item.vmid}">▶ Start resource</button>`}</div>
    </article>`;
  }).join('') : '<div class="empty-state">No resources match this filter.</div>';
  $('#compute-updated').textContent = formatClock(state.overview?.fetchedAt);
}
function renderStorageList() {
  const list = storages();
  $('#overview-storage').innerHTML = list.length ? list.slice(0, 4).map(item => {
    const cap = storageCapacity(item);
    return `<div class="storage-line"><div class="storage-line-top"><strong>${escapeHtml(item.storage || 'Storage')}</strong><span>${Math.round(cap.percent)}%</span></div><div class="meter"><i style="width:${cap.percent}%"></i></div><small>${bytes(cap.used)} used · ${bytes(Math.max(0, cap.total - cap.used))} free</small></div>`;
  }).join('') : '<div class="empty-state">No storage pools reported.</div>';
  $('#storage-grid').innerHTML = list.length ? list.map(item => {
    const cap = storageCapacity(item);
    const color = cap.percent >= 85 ? 'var(--red)' : cap.percent >= 70 ? 'var(--amber)' : 'var(--cyan)';
    return `<article class="storage-hero-card"><div class="storage-hero-top"><div class="storage-drive-icon">▤</div><span>${escapeHtml(item.node || 'NODE')}</span></div><h3>${escapeHtml(item.storage || 'Storage pool')}</h3><p>${escapeHtml(item.typeLabel || item.type || 'Proxmox storage')} · ${escapeHtml(item.status || 'available')}</p><div class="storage-big"><strong>${Math.round(cap.percent)}%</strong><span>utilised</span></div><div class="meter"><i style="width:${cap.percent}%;background:${color}"></i></div><div class="storage-hero-bottom"><span>${bytes(cap.used)} used</span><span>${bytes(Math.max(0, cap.total - cap.used))} free</span></div></article>`;
  }).join('') : '<div class="empty-state">No storage pools are available from the API.</div>';
  $('#storage-updated').textContent = formatClock(state.overview?.fetchedAt);
  renderStorageHistory();
}
function storageTargets() {
  const list = [...storages()];
  for (const item of state.operations?.storage || []) {
    list.push({ ...item, type: 'storage', node: state.operations.node || primaryNode().node });
  }
  const seen = new Set();
  return list.filter(item => {
    if (!item.storage || !item.node) return false;
    const key = `${item.node}|${item.storage}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
function storageTargetValue(item) { return `${item.node}|${item.storage}`; }
function selectedStorageTarget() {
  const select = $('#storage-target');
  const key = select?.value;
  return storageTargets().find(item => storageTargetValue(item) === key) || storageTargets()[0] || null;
}
function estimateStorageTrend(samples) {
  const values = (samples || []).filter(sample => Number.isFinite(Number(sample.time)) && Number.isFinite(Number(sample.used)) && Number.isFinite(Number(sample.total)) && Number(sample.total) > 0);
  if (values.length < 3) return null;
  const origin = Number(values[0].time);
  const xs = values.map(sample => (Number(sample.time) - origin) / 86400000);
  const ys = values.map(sample => Number(sample.used) / (1024 ** 3));
  const meanX = xs.reduce((sum, value) => sum + value, 0) / xs.length;
  const meanY = ys.reduce((sum, value) => sum + value, 0) / ys.length;
  const denominator = xs.reduce((sum, value) => sum + (value - meanX) ** 2, 0);
  if (denominator <= 0) return null;
  const slopeGbPerDay = xs.reduce((sum, value, index) => sum + (value - meanX) * (ys[index] - meanY), 0) / denominator;
  const latest = values.at(-1);
  const remainingGb = Math.max(0, (Number(latest.total) - Number(latest.used)) / (1024 ** 3));
  return { slopeGbPerDay, daysToFull: slopeGbPerDay > 0.001 ? remainingGb / slopeGbPerDay : null, latest };
}
function storageHistoryPolyline(samples) {
  if (samples.length < 2) return '';
  return samples.map((sample, index) => {
    const x = 42 + (index / (samples.length - 1)) * 700;
    const y = 172 - (clampPercent(Number(sample.usagePercent)) / 100) * 142;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  }).join(' ');
}
function renderStorageHistory() {
  const targets = storageTargets();
  const select = $('#storage-target');
  if (!select) return;
  const previous = select.value;
  select.innerHTML = targets.map(item => `<option value="${escapeHtml(storageTargetValue(item))}">${escapeHtml(item.storage)} · ${escapeHtml(item.node)}</option>`).join('');
  const target = targets.find(item => storageTargetValue(item) === previous) || targets.find(item => storageTargetValue(item) === `${state.storageRrd.node}|${state.storageRrd.storage}`) || targets[0];
  select.value = target ? storageTargetValue(target) : '';
  select.disabled = targets.length === 0;
  $$('#storage-ranges [data-storage-timeframe]').forEach(button => button.classList.toggle('selected', button.dataset.storageTimeframe === state.storageRrd.timeframe));
  const chart = $('#storage-history-chart');
  if (!targets.length) {
    chart.innerHTML = '<div class="empty-state">No storage pools were returned. Check that the Proxmox API token can view storage inventory.</div>';
    $('#storage-history-used').textContent = '—';
    $('#storage-history-free').textContent = '—';
    $('#storage-history-total').textContent = '—';
    $('#storage-history-runway').textContent = '—';
    $('#storage-history-rate').textContent = 'No storage selected';
    return;
  }
  if (state.storageRrd.node !== target.node || state.storageRrd.storage !== target.storage) {
    chart.innerHTML = '<div class="empty-state">Loading Proxmox storage history…</div>';
    return;
  }
  const samples = state.storageRrd.samples || [];
  if (state.storageRrd.error) {
    chart.innerHTML = `<div class="empty-state">${escapeHtml(state.storageRrd.error)}</div>`;
    $('#storage-history-updated').textContent = 'History unavailable';
    $('#storage-history-used').textContent = '—';
    $('#storage-history-used-pct').textContent = '—';
    $('#storage-history-free').textContent = '—';
    $('#storage-history-total').textContent = '—';
    $('#storage-history-runway').textContent = '—';
    $('#storage-history-rate').textContent = 'Trend unavailable';
    return;
  }
  if (!samples.length) {
    chart.innerHTML = state.storageRrd.fetchedAt ? '<div class="empty-state">Proxmox did not return storage RRD samples for this pool and time range.</div>' : '<div class="empty-state">Loading Proxmox storage history…</div>';
    $('#storage-history-updated').textContent = state.storageRrd.fetchedAt ? 'No history returned' : 'Loading history…';
    return;
  }
  const latest = samples.at(-1);
  const used = Number(latest.used);
  const total = Number(latest.total);
  const free = Math.max(0, total - used);
  $('#storage-history-used').textContent = bytes(used);
  $('#storage-history-used-pct').textContent = `${Number(latest.usagePercent).toFixed(1)}% utilised`;
  $('#storage-history-free').textContent = bytes(free);
  $('#storage-history-total').textContent = bytes(total);
  const trend = estimateStorageTrend(samples);
  if (trend && trend.daysToFull !== null && Number.isFinite(trend.daysToFull)) {
    const days = trend.daysToFull;
    $('#storage-history-runway').textContent = days > 3650 ? '>10 years' : days >= 365 ? `${(days / 365).toFixed(1)} years` : days >= 60 ? `${(days / 30).toFixed(1)} months` : `${Math.max(0, Math.round(days))} days`;
    $('#storage-history-rate').textContent = `+${trend.slopeGbPerDay.toFixed(2)} GB used / day`;
  } else if (trend && trend.slopeGbPerDay < -0.001) {
    $('#storage-history-runway').textContent = 'Not filling';
    $('#storage-history-rate').textContent = `${trend.slopeGbPerDay.toFixed(2)} GB used / day`;
  } else {
    $('#storage-history-runway').textContent = 'Not enough trend';
    $('#storage-history-rate').textContent = samples.length < 3 ? 'Need more samples' : 'Usage is stable';
  }
  const line = storageHistoryPolyline(samples);
  const start = new Date(samples[0].time).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  const end = new Date(latest.time).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  chart.innerHTML = `<svg class="rrd-svg" viewBox="0 0 760 210" role="img" aria-label="Storage capacity use history for ${escapeHtml(target.storage)}"><g class="rrd-grid">${[30, 101, 172].map((y, index) => `<line x1="42" y1="${y}" x2="742" y2="${y}"/><text x="33" y="${y + 3}" text-anchor="end">${100 - index * 50}%</text>`).join('')}</g><polyline class="rrd-line rrd-storage" points="${line}"/><text class="rrd-axis-label" x="42" y="198">${escapeHtml(start)}</text><text class="rrd-axis-label" x="742" y="198" text-anchor="end">${escapeHtml(end)}</text></svg>`;
  $('#storage-history-updated').textContent = `${samples.length} points · ${formatClock(state.storageRrd.fetchedAt)}`;
}
async function loadStorageHistory(timeframe = state.storageRrd.timeframe || 'day', force = false) {
  const target = selectedStorageTarget();
  if (!target) { renderStorageHistory(); return; }
  const isFresh = state.storageRrd.node === target.node && state.storageRrd.storage === target.storage && state.storageRrd.timeframe === timeframe && Date.now() - state.storageRrd.fetchedAt < 60000;
  if (!force && isFresh) { renderStorageHistory(); return; }
  const requestId = ++storageRequestSequence;
  state.storageRrd = { node: target.node, storage: target.storage, timeframe, samples: [], fetchedAt: 0, error: '' };
  renderStorageHistory();
  try {
    const data = await api(`/api/nodes/${encodeURIComponent(target.node)}/storage/${encodeURIComponent(target.storage)}/rrd?timeframe=${encodeURIComponent(timeframe)}`);
    if (requestId !== storageRequestSequence) return;
    state.storageRrd = { node: target.node, storage: target.storage, timeframe, samples: data.samples || [], fetchedAt: Date.now(), error: '' };
  } catch (error) {
    if (requestId !== storageRequestSequence) return;
    state.storageRrd = { node: target.node, storage: target.storage, timeframe, samples: [], fetchedAt: Date.now(), error: error.message };
  }
  renderStorageHistory();
}

function taskStatus(task) {
  const status = String(task.status || '').toLowerCase();
  if (status === 'ok') return '<span class="task-status">● OK</span>';
  if (task.endtime) return `<span style="color:var(--red)">${escapeHtml(task.status || 'ERROR')}</span>`;
  return '<span style="color:var(--amber)">RUNNING</span>';
}
function renderActivity() {
  const tasks = state.overview?.tasks || [];
  $('#overview-activity').innerHTML = tasks.length ? tasks.slice(0, 4).map(task => `<div class="activity-compact"><div class="activity-mark">↗</div><div><strong>${escapeHtml(task.type || 'Task')} <span style="color:#627991;font-weight:400">· ${escapeHtml(task.id || '')}</span></strong><small>${escapeHtml(task.node || 'node')} · ${timeAgo(task.starttime)}</small></div></div>`).join('') : '<div class="empty-state">No recent tasks reported.</div>';
  $('#activity-table').innerHTML = tasks.length ? `<table class="activity-table"><thead><tr><th>TASK</th><th>NODE</th><th>STARTED</th><th>USER</th><th>STATUS</th><th>LOG</th></tr></thead><tbody>${tasks.map(task => `<tr><td><div class="task-name"><span class="task-glyph">↗</span><span>${escapeHtml(task.type || 'Task')} <small style="display:block;color:#6b8196;margin-top:3px">${escapeHtml(task.id || '')}</small></span></div></td><td>${escapeHtml(task.node || '—')}</td><td>${timeAgo(task.starttime)}</td><td>${escapeHtml(task.user || '—')}</td><td>${taskStatus(task)}</td><td>${task.upid ? `<button class="text-button" data-task-node="${escapeHtml(task.node || '')}" data-task-upid="${escapeHtml(task.upid)}">View</button>` : '—'}</td></tr>`).join('')}</tbody></table>` : '<div class="empty-state">No task history returned by Proxmox.</div>';
  $('#task-count').textContent = `${tasks.length} records`;
  $('#activity-updated').textContent = formatClock(state.overview?.fetchedAt);
}
async function loadOperations() {
  if (state.operationsLoading || !nodes().length) return;
  state.operationsLoading = true;
  const node = primaryNode().node;
  try {
    const [inventory, audit, hostMaintenance, firewallInventory, sdnInventory, clusterHealth, pbsInventory] = await Promise.all([
      api(`/api/nodes/${encodeURIComponent(node)}/inventory`),
      api('/api/audit?limit=100'),
      api(`/api/nodes/${encodeURIComponent(node)}/maintenance`),
      api(`/api/nodes/${encodeURIComponent(node)}/firewall`),
      api(`/api/nodes/${encodeURIComponent(node)}/sdn`),
      api('/api/cluster/health'),
      api('/api/pbs').catch(() => null), // PBS being down must not empty the rest of the page
    ]);
    state.operations = inventory;
    state.hostMaintenance = hostMaintenance;
    state.firewallInventory = firewallInventory;
    state.sdnInventory = sdnInventory;
    state.clusterHealth = clusterHealth;
    state.pbsInventory = pbsInventory;
    state.audit = audit.events || [];
    renderOperations();
    renderHostMaintenance();
    renderFirewallPosture();
    renderSdnInventory();
    renderClusterHealth();
    renderPbsInventory();
    renderStorageHistory();
    await loadBackups();
    await loadAutomation();
  } catch (error) { showToast(`Operations inventory: ${error.message}`, 'error'); }
  finally { state.operationsLoading = false; }
}

function renderPbsInventory() {
  const data = state.pbsInventory;
  if (!data) return;
  $('#pbs-updated').textContent = data.fetchedAt ? formatClock(data.fetchedAt) : 'Not checked';
  if (!data.configured) {
    $('#pbs-summary').innerHTML = '<div class="empty-state">PBS is not connected. Add PBS_URL, PBS_TOKEN_ID and PBS_TOKEN_SECRET to the NEXUS environment to enable this panel. Proxmox VE and PBS use separate API endpoints and credentials.</div>';
    $('#pbs-datastore-list').innerHTML = '<div class="empty-state">No PBS connection configured.</div>';
    $('#pbs-verify-jobs').innerHTML = '<div class="empty-state">No PBS connection configured.</div>';
    $('#pbs-task-list').innerHTML = '<div class="empty-state">No PBS connection configured.</div>';
    $('#pbs-snapshot-list').innerHTML = '<div class="empty-state">No PBS connection configured.</div>';
    $('#pbs-guest-backups').innerHTML = '<div class="empty-state">No PBS connection configured.</div>';
    $('#pbs-coverage-list').innerHTML = '<div class="empty-state">No PBS connection configured.</div>'; 
    $('#pbs-note').textContent = 'Optional: set PBS_URL (HTTPS, normally port 8007), PBS_TOKEN_ID, PBS_TOKEN_SECRET and optionally PBS_CA_FILE. Use a separate least-privilege token with read/audit permissions. NEXUS never stores these secrets in browser code.';
    renderPbsRestoreForm();
    return;
  }
  const summary = data.summary || {};
  const version = data.version || 'Version unavailable';
  $('#pbs-summary').innerHTML = `
    <article><small>PBS VERSION</small><strong>${escapeHtml(version)}</strong><span>${escapeHtml(data.demo ? 'Illustrative demo data' : 'Connected over HTTPS')}</span></article>
    <article><small>DATASTORES</small><strong>${Number(summary.datastoreCount || 0)}</strong><span>Inventory visible to this token</span></article>
    <article><small>VERIFIED SNAPSHOTS</small><strong>${Number(summary.verified || 0)}</strong><span>Last recorded PBS verification state is OK</span></article>
    <article><small>NOT VERIFIED / FAILED</small><strong>${Number(summary.unverified || 0)} / ${Number(summary.failed || 0)}</strong><span>Needs verification or has a failed result</span></article>`;
  const datastores = data.datastores || [];
  $('#pbs-datastore-list').innerHTML = datastores.length ? datastores.map(store => {
    const percent = store.usagePercent == null ? null : Math.max(0, Math.min(100, Number(store.usagePercent)));
    return `<div class="ops-row pbs-store-row"><div><strong>${escapeHtml(store.store)}</strong><small>${escapeHtml(store.comment || store.path || 'PBS datastore')}${store.total != null ? ` · ${bytes(store.used || 0)} / ${bytes(store.total)} used · ${bytes(store.avail || 0)} free` : ''}${store.deduplicationFactor ? ` · ${Number(store.deduplicationFactor).toFixed(2)}× dedup` : ''}</small>${percent == null ? '' : `<div class="pbs-capacity-track"><i style="width:${percent}%"></i></div>`}${store.errors ? `<small class="pbs-error">${escapeHtml(store.errors)}</small>` : ''}</div><span class="ops-tag ${percent !== null && percent >= 90 ? 'off' : ''}">${percent === null ? 'NO STATUS' : `${percent.toFixed(0)}% USED`}</span></div>`;
  }).join('') : `<div class="empty-state">${escapeHtml(data.errors?.datastores || 'No datastores are visible to the configured PBS token.')}</div>`;
  const jobs = data.verifyJobs || [];
  $('#pbs-verify-jobs').innerHTML = jobs.length ? jobs.map(job => `<div class="ops-row"><div><strong>${escapeHtml(job.id || job.store)}</strong><small>${escapeHtml(job.store)} · ${escapeHtml(job.schedule || 'No schedule')}${job.namespace ? ` · namespace ${escapeHtml(job.namespace)}` : ''}${job.outdatedAfterDays != null ? ` · reverify after ${job.outdatedAfterDays} day(s)` : ''}</small></div><span class="ops-tag">SCHEDULED</span></div>`).join('') : `<div class="empty-state">${escapeHtml(data.errors?.verifyJobs || 'No verification schedules returned (or token lacks permission).')}</div>`;
  const latestBackups = data.latestBackups || [];
  $('#pbs-guest-backups').innerHTML = latestBackups.length ? latestBackups.slice(0, 20).map(item => {
    const freshness = item.freshness || 'unknown';
    const ageHours = Number.isFinite(Number(item.ageSeconds)) ? Number(item.ageSeconds) / 3600 : null;
    const ageLabel = ageHours == null ? 'Age unknown' : ageHours < 24 ? `${Math.floor(ageHours)}h ago` : `${Math.floor(ageHours / 24)}d ago`;
    const state = item.verification?.state || 'unverified';
    const stateLabel = state === 'verified' ? 'VERIFIED' : state === 'failed' ? 'VERIFY FAILED' : 'UNVERIFIED';
    const stale = freshness === 'over-72h';
    return `<div class="ops-row"><div><strong>${escapeHtml(String(item.backupType).toUpperCase())} · ${escapeHtml(item.backupId)}</strong><small>${escapeHtml(item.store)} · ${escapeHtml(ageLabel)} · ${stateLabel}${item.protected ? ' · PROTECTED' : ''}</small></div><span class="ops-tag ${stale || state === 'failed' ? 'off' : ''}">${stale ? '>72H' : freshness === '24-to-72h' ? '24–72H' : '<24H'}</span></div>`;
  }).join('') : '<div class="empty-state">No dated VM/LXC snapshots available.</div>';
  const pveGuests = (state.overview?.resources || []).filter(item => ['qemu', 'lxc'].includes(item.type) && item.vmid != null);
  const backupByGuest = new Map(latestBackups.map(item => [`${item.backupType === 'vm' ? 'qemu' : item.backupType === 'ct' ? 'lxc' : item.backupType}:${item.backupId}`, item]));
  const coverageRows = pveGuests.map(guest => ({ guest, backup: backupByGuest.get(`${guest.type}:${guest.vmid}`) || null }));
  const missingCount = coverageRows.filter(row => !row.backup).length;
  $('#pbs-coverage-list').innerHTML = coverageRows.length ? coverageRows.map(({ guest, backup }) => {
    if (!backup) return `<div class="ops-row"><div><strong>${escapeHtml(guest.type.toUpperCase())} · ${escapeHtml(guest.vmid)} · ${escapeHtml(guest.name || 'Unnamed guest')}</strong><small>No matching snapshot was found in the visible PBS datastores.</small></div><span class="ops-tag off">NOT FOUND</span></div>`;
    const age = Number.isFinite(Number(backup.ageSeconds)) ? (backup.ageSeconds < 86400 ? `${Math.floor(backup.ageSeconds / 3600)}h ago` : `${Math.floor(backup.ageSeconds / 86400)}d ago`) : 'Age unknown';
    const verify = backup.verification?.state === 'verified' ? 'VERIFIED' : backup.verification?.state === 'failed' ? 'VERIFY FAILED' : 'UNVERIFIED';
    return `<div class="ops-row"><div><strong>${escapeHtml(guest.type.toUpperCase())} · ${escapeHtml(guest.vmid)} · ${escapeHtml(guest.name || 'Unnamed guest')}</strong><small>${escapeHtml(backup.store)} · ${escapeHtml(age)} · ${verify}</small></div><span class="ops-tag ${backup.verification?.state === 'failed' ? 'off' : ''}">${backup.freshness === 'over-72h' ? '>72H' : backup.freshness === '24-to-72h' ? '24–72H' : '<24H'}</span></div>`;
  }).join('') + `<p class="setting-feedback">${coverageRows.length - missingCount} of ${coverageRows.length} Proxmox guests have a matching snapshot in visible PBS datastores. ${missingCount} have no matching record. This is not proof of backup-policy compliance.</p>` : '<div class="empty-state">No VM/LXC guests were returned by Proxmox.</div>';
  const tasks = data.tasks || [];
  $('#pbs-task-list').innerHTML = tasks.length ? tasks.slice(0, 12).map(task => {
    const status = String(task.status || 'unknown');
    const failed = /error|fail/i.test(status);
    const running = !task.endTime && !failed && !/^ok$/i.test(status);
    return `<div class="ops-row pbs-task-row"><div><strong>${escapeHtml(task.type.toUpperCase())} · ${escapeHtml(task.id || 'PBS task')}</strong><small>${escapeHtml(timeAgo(task.startTime))}${task.user ? ` · ${escapeHtml(task.user)}` : ''}${task.endTime ? ` · finished ${escapeHtml(timeAgo(task.endTime))}` : ''}</small></div><span class="ops-tag ${failed ? 'off' : ''}">${failed ? 'FAILED' : running ? 'RUNNING' : 'OK'}</span>${task.upid ? `<button type="button" class="text-button" data-pbs-task-upid="${escapeHtml(task.upid)}">View log</button>` : ''}</div>`;
  }).join('') : `<div class="empty-state">${escapeHtml(data.errors?.tasks || 'No recent backup, verify, prune, GC or sync tasks returned.')}</div>`;
  const snapshots = data.snapshots || [];
  $('#pbs-snapshot-list').innerHTML = snapshots.length ? snapshots.slice(0, 14).map(snapshot => {
    const stateName = snapshot.verification?.state || 'unverified';
    const failed = stateName === 'failed';
    const verified = stateName === 'verified';
    const label = verified ? 'VERIFIED' : failed ? 'FAILED' : 'UNVERIFIED';
    const date = snapshot.backupTime ? new Date(snapshot.backupTime * 1000).toLocaleString() : 'Date unknown';
    return `<div class="ops-row"><div><strong>${escapeHtml(snapshot.backupType.toUpperCase())} · ${escapeHtml(snapshot.backupId)}${snapshot.protected ? ' · PROTECTED' : ''}</strong><small>${escapeHtml(snapshot.store)} · ${escapeHtml(date)} · ${bytes(snapshot.size || 0)}</small></div><span class="ops-tag ${failed || !verified ? 'off' : ''}">${label}</span></div>`;
  }).join('') : '<div class="empty-state">No backup snapshots returned.</div>';
  const errors = Object.entries(data.errors || {}).filter(([, value]) => value);
  $('#pbs-note').textContent = `${data.demo ? 'Demo data only. ' : ''}Read-only PBS inventory. A verified state reflects the last verification result PBS reports for that snapshot; it is not a restore drill. ${errors.length ? `Some scopes are unavailable: ${errors.map(([key, value]) => `${key}: ${value}`).join(' · ')}` : 'No PBS settings or tasks are changed by NEXUS.'}`;
  renderPbsRestoreForm();
}


function renderPbsRestoreForm() {
  const snapshotSelect = $('#pbs-restore-snapshot');
  const nodeSelect = $('#pbs-restore-node');
  const storageSelect = $('#pbs-restore-storage');
  if (!snapshotSelect || !nodeSelect || !storageSelect) return;
  const snapshots = (state.pbsInventory?.snapshots || []).filter(item => ['vm', 'ct'].includes(item.backupType) && /^\d+$/.test(String(item.backupId)) && Number.isFinite(Number(item.backupTime)));
  const selectedSnapshot = snapshotSelect.value;
  snapshotSelect.innerHTML = '<option value="">Choose a PBS snapshot</option>' + snapshots.map((item, index) => {
    const date = new Date(Number(item.backupTime) * 1000).toLocaleString();
    const verification = item.verification?.state || 'unverified';
    return `<option value="${index}">${escapeHtml(item.backupType.toUpperCase())} ${escapeHtml(item.backupId)} · ${escapeHtml(item.store)} · ${escapeHtml(date)} · ${escapeHtml(verification)}</option>`;
  }).join('');
  if (selectedSnapshot && Number(selectedSnapshot) < snapshots.length) snapshotSelect.value = selectedSnapshot;
  const selectedNode = nodeSelect.value || primaryNode().node || '';
  nodeSelect.innerHTML = nodes().map(item => `<option value="${escapeHtml(item.node)}">${escapeHtml(item.node)}</option>`).join('') || '<option value="">No Proxmox node</option>';
  if (nodes().some(item => item.node === selectedNode)) nodeSelect.value = selectedNode;
  const type = snapshotSelect.value === '' ? '' : snapshots[Number(snapshotSelect.value)]?.backupType;
  const required = type === 'vm' ? 'images' : type === 'ct' ? 'rootdir' : '';
  const targetNode = nodeSelect.value;
  const targets = (state.operations?.storage || []).filter(item => item.active !== false && (!item.node || item.node === targetNode) && String(item.content || '').split(',').map(value => value.trim()).includes(required));
  const selectedStorage = storageSelect.value;
  storageSelect.innerHTML = '<option value="">Use Proxmox default</option>' + targets.map(item => `<option value="${escapeHtml(item.storage)}">${escapeHtml(item.storage)} · ${escapeHtml(item.type || 'storage')}</option>`).join('');
  if (targets.some(item => item.storage === selectedStorage)) storageSelect.value = selectedStorage;
  const feedback = $('#pbs-restore-feedback');
  const item = snapshotSelect.value === '' ? null : snapshots[Number(snapshotSelect.value)];
  if (item && feedback) {
    const verification = item.verification?.state || 'unverified';
    feedback.textContent = verification === 'failed'
      ? 'This snapshot has a failed verification result. NEXUS will block its restore.'
      : verification === 'unverified'
        ? 'This snapshot is unverified. It can only be restored with the exact phrase RESTORE UNVERIFIED PBS [new guest ID].'
        : 'Snapshot verification is OK. Restore will create a new guest and will never overwrite an existing ID.';
  }
}

async function submitPbsRestore(event) {
  event.preventDefault();
  const snapshots = (state.pbsInventory?.snapshots || []).filter(item => ['vm', 'ct'].includes(item.backupType) && /^\d+$/.test(String(item.backupId)) && Number.isFinite(Number(item.backupTime)));
  const snapshot = snapshots[Number($('#pbs-restore-snapshot').value)];
  const feedback = $('#pbs-restore-feedback');
  const button = $('#pbs-restore-submit');
  if (!snapshot) { if (feedback) feedback.textContent = 'Choose a PBS snapshot first.'; return; }
  const body = {
    node: $('#pbs-restore-node').value,
    store: snapshot.store,
    backupType: snapshot.backupType,
    backupId: String(snapshot.backupId),
    backupTime: Number(snapshot.backupTime),
    verificationState: snapshot.verification?.state || 'unverified',
    newVmid: Number($('#pbs-restore-vmid').value),
    targetStorage: $('#pbs-restore-storage').value,
    confirmation: $('#pbs-restore-confirmation').value,
  };
  button.disabled = true;
  if (feedback) feedback.textContent = 'Rechecking snapshot, cluster ID, PBS storage mapping and destination storage…';
  try {
    const result = await api('/api/pbs/restore', { method: 'POST', body: JSON.stringify(body) });
    if (feedback) feedback.textContent = result.demo ? `Demo restore simulated for new guest ${result.newVmid}. No changes were made.` : `Restore task accepted for new guest ${result.newVmid}. Live task monitoring is open below.`;
    showToast(result.demo ? 'Demo PBS restore simulated.' : `PBS restore started for guest ${result.newVmid}.`);
    $('#pbs-restore-confirmation').value = '';
    if (result.task && result.node) monitorPbsRestoreTask(result.node, result.task, result.newVmid, Boolean(result.demo));
    await refreshData(true);
    await refreshPbsInventory();
  } catch (error) {
    if (feedback) feedback.textContent = error.message;
    showToast(`PBS restore: ${error.message}`, 'error');
  } finally { button.disabled = false; }
}


async function monitorPbsRestoreTask(node, upid, newVmid, demo = false) {
  const sequence = ++pbsRestoreMonitorSequence;
  const panel = $('#pbs-restore-monitor');
  const title = $('#pbs-restore-monitor-title');
  const meta = $('#pbs-restore-monitor-meta');
  const badge = $('#pbs-restore-monitor-state');
  const log = $('#pbs-restore-monitor-log');
  panel.hidden = false;
  title.textContent = `Restoring guest ${newVmid}`;
  meta.textContent = `${node} · ${upid}`;
  badge.textContent = 'QUEUED';
  badge.className = 'ops-tag';
  log.textContent = 'Waiting for Proxmox task output…';
  panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  let attempts = 0;
  while (sequence === pbsRestoreMonitorSequence && attempts < 120) {
    attempts += 1;
    try {
      const data = demo
        ? await api(`/api/pbs/tasks/${encodeURIComponent(upid)}`)
        : await api(`/api/nodes/${encodeURIComponent(node)}/tasks/${encodeURIComponent(upid)}`);
      const status = demo ? { status: data.status, exitstatus: data.exitStatus } : (data.status || {});
      const lines = demo ? (data.lines || []).map(line => `${line.number ?? ''} ${line.text || ''}`) : (data.log || []).map(line => `${line.n ?? ''} ${line.t || ''}`);
      const finished = String(status.status || '').toLowerCase() === 'stopped';
      const failed = finished && !/^ok$/i.test(String(status.exitstatus || ''));
      badge.textContent = failed ? 'FAILED' : finished ? 'COMPLETED' : 'RUNNING';
      badge.className = `ops-tag${failed ? ' off' : ''}`;
      meta.textContent = `${node} · ${upid} · ${finished ? 'Finished' : 'Live status'}${status.exitstatus ? ` · ${status.exitstatus}` : ''}`;
      log.textContent = lines.slice(-100).join('\n') || 'No task output has been returned yet.';
      if (finished) {
        if (failed) showToast(`PBS restore for guest ${newVmid} failed: ${status.exitstatus}`, 'error');
        else showToast(`PBS restore for guest ${newVmid} completed.`);
        return;
      }
    } catch (error) {
      badge.textContent = 'STATUS ERROR';
      badge.className = 'ops-tag off';
      log.textContent = `Could not refresh task status: ${error.message}`;
      return;
    }
    await new Promise(resolve => setTimeout(resolve, 2500));
  }
  if (sequence === pbsRestoreMonitorSequence && attempts >= 120) {
    meta.textContent = `${node} · ${upid} · Monitoring paused after 5 minutes. Check Activity for the final status.`;
  }
}


async function openPbsTaskLog(upid) {
  const panel = $('#pbs-task-log');
  panel.hidden = false;
  panel.innerHTML = '<div class="empty-state">Loading PBS task log…</div>';
  try {
    const detail = await api(`/api/pbs/tasks/${encodeURIComponent(upid)}`);
    const failed = detail.exitStatus && !/^OK$/i.test(detail.exitStatus);
    const lines = detail.lines || [];
    panel.innerHTML = `<div class="pbs-task-log-heading"><div><strong>${failed ? 'Task reported an issue' : 'PBS task log'}</strong><small>${escapeHtml(detail.status)}${detail.exitStatus ? ` · ${escapeHtml(detail.exitStatus)}` : ''} · ${Number(detail.totalLines || lines.length)} line(s)</small></div><button type="button" class="text-button" data-pbs-task-log-close>Close</button></div>${Object.values(detail.errors || {}).some(Boolean) ? `<p class="pbs-error">${escapeHtml(Object.entries(detail.errors).filter(([, value]) => value).map(([key, value]) => `${key}: ${value}`).join(' · '))}</p>` : ''}<pre class="pbs-task-log-content">${lines.length ? lines.map(line => `${line.number == null ? '' : `${line.number}. `}${line.text}`).map(escapeHtml).join('\n') : 'No task log lines returned.'}</pre>`;
  } catch (error) {
    panel.innerHTML = `<div class="pbs-task-log-heading"><strong>Could not load PBS task log</strong><button type="button" class="text-button" data-pbs-task-log-close>Close</button></div><p class="pbs-error">${escapeHtml(error.message)}</p>`;
  }
}

async function refreshPbsInventory() {
  if (state.pbsLoading) return;
  state.pbsLoading = true;
  $('#pbs-refresh').disabled = true;
  try {
    state.pbsInventory = await api('/api/pbs');
    renderPbsInventory();
  } catch (error) { showToast(`PBS inventory: ${error.message}`, 'error'); }
  finally { state.pbsLoading = false; $('#pbs-refresh').disabled = false; }
}

function renderClusterHealth() {
  const data = state.clusterHealth;
  if (!data) return;
  const cluster = data.cluster || {};
  const nodes = data.nodes || [];
  const haResources = data.haResources || [];
  const haStatus = data.haStatus || [];
  const onlineCount = nodes.filter(node => node.online === true).length;
  const quorate = cluster.quorate === true ? 'QUORATE' : cluster.quorate === false ? 'NO QUORUM' : 'UNKNOWN';
  const errors = Object.entries(data.errors || {}).filter(([, value]) => value).map(([key, value]) => `${key}: ${value}`);
  $('#cluster-health-updated').textContent = data.fetchedAt ? formatClock(data.fetchedAt) : 'Not checked';
  $('#cluster-summary').innerHTML = `
    <article><small>CLUSTER</small><strong>${escapeHtml(cluster.name || 'Not reported')}</strong><span>${cluster.nodes ?? nodes.length} configured member(s)</span></article>
    <article><small>QUORUM</small><strong class="${cluster.quorate === false ? 'firewall-state-off' : ''}">${quorate}</strong><span>${cluster.version === null || cluster.version === undefined ? 'Corosync version unavailable' : `Corosync config version ${cluster.version}`}</span></article>
    <article><small>ONLINE NODES</small><strong>${onlineCount} / ${nodes.length}</strong><span>From cluster membership status</span></article>
    <article><small>HA RESOURCES</small><strong>${haResources.length}</strong><span>${haStatus.length} manager status record(s)</span></article>`;
  $('#cluster-node-list').innerHTML = nodes.length ? nodes.map(node => {
    const label = node.online === true ? 'ONLINE' : node.online === false ? 'OFFLINE' : 'UNKNOWN';
    return `<div class="ops-row"><div><strong>${escapeHtml(node.name)}</strong><small>${escapeHtml(node.ip || 'IP not reported')}${node.nodeId ? ` · Node ID ${node.nodeId}` : ''}${node.local ? ' · This node' : ''}</small></div><span class="ops-tag ${label === 'OFFLINE' ? 'off' : ''}">${label}</span></div>`;
  }).join('') : `<div class="empty-state">${escapeHtml(data.errors?.status || 'Cluster membership is unavailable. This may be a standalone node without cluster status access.')}</div>`;
  const haRows = haResources.map(resource => {
    const current = haStatus.find(item => item.id === resource.sid || item.id.endsWith(`/${resource.sid}`));
    return `<div class="ops-row"><div><strong>${escapeHtml(resource.sid)}</strong><small>${escapeHtml(resource.type || 'HA resource')} · configured ${escapeHtml(resource.state || 'unknown')}${resource.group ? ` · group ${escapeHtml(resource.group)}` : ''}${current?.node ? ` · current node ${escapeHtml(current.node)}` : ''}${current?.status ? ` · ${escapeHtml(current.status)}` : ''}</small></div><span class="ops-tag">HA</span></div>`;
  });
  $('#cluster-ha-list').innerHTML = haRows.length ? haRows.join('') : `<div class="empty-state">${escapeHtml(data.errors?.haResources || 'No HA-managed guests are configured.')}</div>`;
  if (errors.length) $('#cluster-health-note').textContent = `Some cluster details are unavailable: ${errors.map(escapeHtml).join(' · ')}`;
  else $('#cluster-health-note').textContent = 'Read-only cluster membership, quorum and HA inventory. NEXUS does not migrate guests, fence nodes or change HA state.';
}

async function refreshClusterHealth() {
  if (state.clusterHealthLoading) return;
  state.clusterHealthLoading = true;
  $('#cluster-health-refresh').disabled = true;
  try {
    state.clusterHealth = await api('/api/cluster/health');
    renderClusterHealth();
  } catch (error) { showToast(`Cluster health: ${error.message}`, 'error'); }
  finally { state.clusterHealthLoading = false; $('#cluster-health-refresh').disabled = false; }
}

function renderSdnInventory() {
  const data = state.sdnInventory;
  if (!data) return;
  const zones = data.zones || [];
  const vnets = data.vnets || [];
  const errors = Object.entries(data.errors || {}).filter(([, value]) => value).map(([key, value]) => `${key}: ${value}`);
  $('#sdn-updated').textContent = data.fetchedAt ? formatClock(data.fetchedAt) : 'Not checked';
  $('#sdn-summary').innerHTML = `
    <article><small>SDN ZONES</small><strong>${zones.length}</strong><span>Configured zones</span></article>
    <article><small>VNETS</small><strong>${vnets.length}</strong><span>Logical networks</span></article>
    <article><small>NODE</small><strong>${escapeHtml(data.node || '—')}</strong><span>Running status source</span></article>
    <article><small>ACCESS</small><strong>${errors.length ? 'PARTIAL' : 'READ ONLY'}</strong><span>${errors.length ? 'Some SDN details unavailable' : 'No SDN changes exposed'}</span></article>`;
  $('#sdn-zone-list').innerHTML = zones.length ? zones.map(zone => `<div class="ops-row"><div><strong>${escapeHtml(zone.zone)}</strong><small>${escapeHtml(zone.type.toUpperCase())}${zone.bridge ? ` · ${escapeHtml(zone.bridge)}` : ''}${zone.mtu ? ` · MTU ${zone.mtu}` : ''}${zone.ipam ? ` · IPAM ${escapeHtml(zone.ipam)}` : ''}</small></div><span class="ops-tag ${zone.pending ? 'off' : ''}">${zone.pending ? 'PENDING' : escapeHtml(zone.status || 'CONFIGURED').toUpperCase()}</span></div>`).join('') : `<div class="empty-state">${escapeHtml(data.errors?.zones || 'No SDN zones returned. SDN may not be configured on this cluster.')}</div>`;
  $('#sdn-vnet-list').innerHTML = vnets.length ? vnets.map(vnet => `<div class="ops-row"><div><strong>${escapeHtml(vnet.vnet)}${vnet.alias ? ` · ${escapeHtml(vnet.alias)}` : ''}</strong><small>${escapeHtml(vnet.zone || 'No zone')}${vnet.tag ? ` · Tag / VNI ${vnet.tag}` : ''}${vnet.vlanAware ? ' · VLAN-aware' : ''}${vnet.isolatePorts ? ' · Isolated ports' : ''}</small></div><span class="ops-tag">VNET</span></div>`).join('') : `<div class="empty-state">${escapeHtml(data.errors?.vnets || 'No VNets returned.')}</div>`;
  if (errors.length) $('#sdn-errors').textContent = `Some details could not be read: ${errors.map(escapeHtml).join(' · ')}`;
  else $('#sdn-errors').textContent = 'Configuration and node status only. No SDN settings are changed or applied.';
}

async function refreshSdnInventory() {
  if (state.sdnLoading) return;
  const node = primaryNode()?.node;
  if (!node) return;
  state.sdnLoading = true;
  $('#sdn-refresh').disabled = true;
  try {
    state.sdnInventory = await api(`/api/nodes/${encodeURIComponent(node)}/sdn`);
    renderSdnInventory();
  } catch (error) { showToast(`SDN inventory: ${error.message}`, 'error'); }
  finally { state.sdnLoading = false; $('#sdn-refresh').disabled = false; }
}
async function loadAutomation() {
  try {
    state.automation = await api('/api/automation?hours=24');
    renderAutomation();
    updateSetupGuide();
  } catch (error) { showToast(`Automation: ${error.message}`, 'error'); }
}
function renderAutomation() {
  const data = state.automation || { policies: [] };
  const days = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'];
  const list = $('#automation-policy-list');
  const metrics = data.metrics || [];
  const latest = metrics.at(-1);
  $('#automation-metrics').innerHTML = latest ? `<span>24-hour history · ${metrics.length} samples · latest ${escapeHtml(new Date(latest.at).toLocaleTimeString())}</span><strong>CPU ${Number(latest.cpu).toFixed(0)}% · RAM ${Number(latest.memoryPercent).toFixed(0)}%</strong><div class=\"automation-sparkline\" aria-label=\"CPU history\">${metrics.slice(-48).map(sample => `<i title=\"${escapeHtml(new Date(sample.at).toLocaleTimeString())}: CPU ${Number(sample.cpu).toFixed(0)}%\" style=\"height:${Math.max(3, Math.min(100, Number(sample.cpu) || 0))}%\"></i>`).join('')}</div>` : '<span>24-hour history</span><strong>Waiting for the first monitoring sample…</strong>';
  $('#automation-webhook-state').textContent = data.webhookConfigured ? 'Webhook configured' : 'Notifications not configured';
  $('#automation-webhook-state').classList.toggle('secure-badge', !!data.webhookConfigured);
  $('#automation-webhook-test').hidden = !data.webhookConfigured;
  const alerts = data.alerts || [];
  const activeAlerts = alerts.filter(alert => !alert.acknowledgedAt && !alert.resolvedAt);
  $('#automation-alert-count').textContent = `${activeAlerts.length} active`;
  $('#automation-alert-list').innerHTML = alerts.length ? alerts.map(alert => {
    const status = alert.resolvedAt ? 'RESOLVED' : alert.acknowledgedAt ? 'ACKNOWLEDGED' : 'ACTIVE';
    const severity = alert.severity === 'critical' ? 'critical' : 'warning';
    return `<div class="ops-row alert-row"><div><strong>${escapeHtml(alert.metric?.toUpperCase() || 'ALERT')} · ${escapeHtml(alert.node || 'node')}${alert.target ? ` · ${escapeHtml(alert.target)}` : ''} · ${Number(alert.value || 0).toFixed(0)}%</strong><small>${escapeHtml(new Date(alert.at).toLocaleString())} · threshold ${Number(alert.threshold || 0).toFixed(0)}%${alert.resolvedAt ? ` · resolved ${escapeHtml(new Date(alert.resolvedAt).toLocaleString())}` : ''}</small></div><span class="ops-tag alert-severity ${severity}">${severity.toUpperCase()}</span><span class="ops-tag ${status === 'ACTIVE' ? '' : 'off'}">${status}</span>${status === 'ACTIVE' ? `<button class="mini-action" data-alert-ack="${escapeHtml(alert.id)}">Acknowledge</button>` : ''}</div>`;
  }).join('') : '<div class="empty-state">No threshold alerts have been recorded.</div>';
  renderMaintenanceWindows(data.maintenanceWindows || []);
  if (!data.policies?.length) { list.innerHTML = '<div class="empty-state">No scheduled backups configured.</div>'; }
  else list.innerHTML = data.policies.map(policy => `<div class="ops-row automation-policy" data-policy-id="${escapeHtml(policy.id)}"><div class="automation-policy-copy"><strong>${escapeHtml(policy.label)}</strong><small>${escapeHtml(policy.node)} · guest ${policy.vmid} · ${escapeHtml(policy.storage)} · ${escapeHtml(policy.mode)} · ${escapeHtml(policy.time)} (${policy.days.map(day => days[day]).join(', ')})</small><small>Last run: ${escapeHtml(policy.lastRunAt ? new Date(policy.lastRunAt).toLocaleString() : 'Not run yet')} · ${escapeHtml(policy.lastResult || 'Pending')}</small></div><span class="ops-tag ${policy.enabled ? '' : 'off'}">${policy.enabled ? 'ENABLED' : 'PAUSED'}</span><button class="mini-action" data-policy-toggle="${escapeHtml(policy.id)}" data-enabled="${policy.enabled ? 'true' : 'false'}">${policy.enabled ? 'Pause' : 'Enable'}</button><button class="mini-action" data-policy-delete="${escapeHtml(policy.id)}">Delete</button></div>`).join('');
  const resource = $('#automation-resource');
  if (resource) {
    const current = resource.value;
    resource.innerHTML = computeResources().map(item => `<option value="${escapeHtml(item.type)}:${escapeHtml(item.node)}:${item.vmid}">${escapeHtml(item.name || `${item.type.toUpperCase()} ${item.vmid}`)} (${escapeHtml(item.node)})</option>`).join('');
    if ([...resource.options].some(option => option.value === current)) resource.value = current;
  }
  const storage = $('#automation-storage');
  if (storage) {
    const current = storage.value;
    storage.innerHTML = storages().filter(item => item.active && String(item.content || '').includes('backup')).map(item => `<option value="${escapeHtml(item.storage)}">${escapeHtml(item.storage)}</option>`).join('');
    if ([...storage.options].some(option => option.value === current)) storage.value = current;
  }
}

function renderMaintenanceWindows(windows) {
  const nodeSelect = $('#maintenance-node');
  const selectedNode = nodeSelect?.value;
  if (nodeSelect) {
    nodeSelect.innerHTML = nodes().map(node => `<option value="${escapeHtml(node.node)}">${escapeHtml(node.node)}</option>`).join('') || '<option value="">No Proxmox nodes</option>';
    if ([...nodeSelect.options].some(option => option.value === selectedNode)) nodeSelect.value = selectedNode;
  }
  const list = $('#maintenance-window-list');
  if (!list) return;
  const rows = [...windows].sort((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt));
  list.innerHTML = rows.length ? rows.map(window => {
    const status = window.status || 'scheduled';
    const date = new Date(window.startAt);
    const reminder = window.reminderSentAt ? ' · Reminder sent' : ' · Reminder pending';
    return `<div class="ops-row maintenance-window-row"><div><strong>${escapeHtml(window.label)} · ${escapeHtml(window.node)}</strong><small>${escapeHtml(date.toLocaleString())} · ${Number(window.durationMinutes)} min · ${escapeHtml(window.notes || 'No notes')}${status === 'scheduled' ? reminder : ''}</small></div><span class="ops-tag ${status !== 'scheduled' ? 'off' : ''}">${escapeHtml(status.toUpperCase())}</span>${status === 'scheduled' ? `<button class="mini-action" data-maintenance-status="completed" data-maintenance-id="${escapeHtml(window.id)}">Complete</button><button class="mini-action" data-maintenance-status="cancelled" data-maintenance-id="${escapeHtml(window.id)}">Cancel</button>` : ''}<button class="mini-action" data-maintenance-delete="${escapeHtml(window.id)}">Delete</button></div>`;
  }).join('') : '<div class="empty-state">No maintenance windows planned.</div>';
  $('#maintenance-window-notice').textContent = state.automation?.webhookConfigured
    ? 'NEXUS will send one HTTPS reminder 30 minutes before each scheduled window. It will not stop, reboot or modify guests automatically.'
    : 'Plans are saved locally. Configure NEXUS_WEBHOOK_URL to receive the 30-minute reminders; no host actions run automatically.';
}

async function submitMaintenanceWindow(event) {
  event.preventDefault();
  const startValue = $('#maintenance-start').value;
  const startAt = new Date(startValue);
  if (!startValue || !Number.isFinite(startAt.getTime())) { showToast('Choose a valid maintenance date and time.', 'error'); return; }
  const button = $('#maintenance-window-form button[type="submit"]');
  button.disabled = true;
  try {
    await api('/api/automation/maintenance-windows', { method: 'POST', body: JSON.stringify({
      node: $('#maintenance-node').value,
      label: $('#maintenance-label').value,
      startAt: startAt.toISOString(),
      durationMinutes: Number($('#maintenance-duration').value),
      notes: $('#maintenance-notes').value,
    }) });
    $('#maintenance-window-form').reset();
    await loadAutomation();
    showToast('Maintenance window saved.');
  } catch (error) { showToast(error.message, 'error'); }
  finally { button.disabled = false; }
}

async function handleMaintenanceWindowAction(event) {
  const statusButton = event.target.closest('[data-maintenance-status]');
  const deleteButton = event.target.closest('[data-maintenance-delete]');
  try {
    if (statusButton) {
      await api(`/api/automation/maintenance-windows/${encodeURIComponent(statusButton.dataset.maintenanceId)}`, { method: 'PATCH', body: JSON.stringify({ status: statusButton.dataset.maintenanceStatus }) });
    } else if (deleteButton) {
      await api(`/api/automation/maintenance-windows/${encodeURIComponent(deleteButton.dataset.maintenanceDelete)}`, { method: 'DELETE' });
    } else return;
    await loadAutomation();
  } catch (error) { showToast(error.message, 'error'); }
}
async function submitAutomationPolicy(event) {
  event.preventDefault();
  try {
    const guest = parseGuestSelection($('#automation-resource').value);
    const days = $$('#automation-form .automation-days input:checked').map(input => Number(input.value));
    if (!days.length) throw new Error('Choose at least one weekday.');
    const storage = $('#automation-storage').value;
    if (!storage) throw new Error('Choose a backup storage destination.');
    const policy = { ...guest, storage, mode: $('#automation-mode').value, time: $('#automation-time').value, label: $('#automation-label').value.trim() || `Guest ${guest.vmid}`, days };
    await api('/api/automation/backup-policies', { method: 'POST', body: JSON.stringify(policy) });
    showToast(state.status?.demo ? 'Demo backup schedule saved locally; no real backup will run.' : 'Scheduled backup saved.');
    await loadAutomation();
  } catch (error) { showToast(error.message, 'error'); }
}
async function handleAutomationAction(event) {
  const toggle = event.target.closest('[data-policy-toggle]');
  const remove = event.target.closest('[data-policy-delete]');
  if (toggle) {
    const policy = state.automation.policies.find(item => item.id === toggle.dataset.policyToggle);
    if (!policy) return;
    try { await api(`/api/automation/backup-policies/${encodeURIComponent(policy.id)}`, { method: 'PATCH', body: JSON.stringify({ enabled: !policy.enabled }) }); await loadAutomation(); }
    catch (error) { showToast(error.message, 'error'); }
  }
  if (remove) {
    const ok = await askConfirm({ title: 'Delete backup schedule?', message: 'This removes the recurring backup schedule. Existing backups are not deleted.', confirmLabel: 'Delete schedule', tone: 'danger' });
    if (!ok) return;
    try { await api(`/api/automation/backup-policies/${encodeURIComponent(remove.dataset.policyDelete)}`, { method: 'DELETE' }); await loadAutomation(); showToast('Backup schedule deleted.'); }
    catch (error) { showToast(error.message, 'error'); }
  }
}

async function handleAlertAction(event) {
  const button = event.target.closest('[data-alert-ack]');
  if (!button) return;
  button.disabled = true;
  try {
    await api(`/api/automation/alerts/${encodeURIComponent(button.dataset.alertAck)}/acknowledge`, { method: 'POST', body: '{}' });
    await loadAutomation();
    showToast('Alert acknowledged.');
  } catch (error) { showToast(error.message, 'error'); button.disabled = false; }
}

async function runBackupPreflight() {
  const result = $('#backup-preflight-result');
  try {
    const guest = parseGuestSelection($('#backup-resource').value);
    const storage = $('#backup-storage').value;
    if (!storage) throw new Error('Choose a backup destination.');
    result.textContent = 'Checking guest disks and destination capacity…';
    result.classList.remove('warning', 'good');
    const query = new URLSearchParams({ type: guest.type, vmid: String(guest.vmid), storage });
    const report = await api(`/api/nodes/${encodeURIComponent(guest.node)}/backup-preflight?${query}`);
    const estimate = report.estimate?.bytes ? bytes(report.estimate.bytes) : 'Unavailable';
    const free = report.storage?.available != null ? bytes(report.storage.available) : 'Unavailable';
    const total = report.storage?.total != null ? bytes(report.storage.total) : 'Unavailable';
    const stateLabel = report.capacity?.enoughForEstimate === true ? 'Reference estimate fits' : report.capacity?.enoughForEstimate === false ? 'Potential capacity shortfall' : 'Capacity not verified';
    result.innerHTML = `<strong>${escapeHtml(stateLabel)}</strong><span>Destination free: ${escapeHtml(free)} of ${escapeHtml(total)} · Reference size: ${escapeHtml(estimate)}</span><small>${(report.warnings || []).map(item => escapeHtml(item)).join(' ')}</small>`;
    result.classList.toggle('warning', report.capacity?.enoughForEstimate === false || report.capacity?.enoughForEstimate == null);
    result.classList.toggle('good', report.capacity?.enoughForEstimate === true);
    showToast(report.demo ? 'Demo capacity check complete; no live storage was queried.' : 'Backup capacity check complete.');
  } catch (error) {
    result.textContent = error.message;
    result.classList.add('warning');
    result.classList.remove('good');
    showToast(error.message, 'error');
  }
}

function networkInterfaceSummary(item) {
  const details = [item.address || item.cidr || item.method || 'No address reported'];
  if (item.gateway) details.push(`GW ${item.gateway}`);
  if (item.type === 'bridge' && item.bridgePorts?.length) details.push(`ports ${item.bridgePorts.join(', ')}`);
  if (item.vlanAware) details.push(`VLAN-aware${item.vlanIds ? ` · IDs ${item.vlanIds}` : ''}`);
  else if (item.vlanId) details.push(`VLAN ${item.vlanId}`);
  if (item.type === 'bond' && (item.bondMode || item.bondSlaves?.length)) details.push(`${item.bondMode || 'bond'}${item.bondSlaves?.length ? ` · ${item.bondSlaves.join(', ')}` : ''}`);
  if (item.mtu) details.push(`MTU ${item.mtu}`);
  if (item.autostart) details.push('autostart');
  if (item.comments) details.push(item.comments);
  return details.join(' · ');
}

function parseGuestNetworkConfig(value) {
  const allowed = new Set(['virtio', 'e1000', 'rtl8139', 'vmxnet3', 'name', 'bridge', 'firewall', 'tag', 'trunks', 'rate', 'mtu', 'hwaddr', 'ip', 'ip6', 'gw', 'gw6', 'type']);
  return String(value || '').split(',').map(part => part.split('=').map(piece => piece.trim())).filter(pair => pair.length === 2 && allowed.has(pair[0])).map(([key, val]) => [key, val]);
}

function renderHostMaintenance() {
  const data = state.hostMaintenance;
  if (!data) return;
  const updates = data.updates || [];
  const repos = data.repositories || [];
  const history = data.history || [];
  const errorCount = Object.values(data.errors || {}).filter(Boolean).length;
  $('#host-maintenance-updated').textContent = data.fetchedAt ? formatClock(data.fetchedAt) : 'Not checked';
  $('#host-maintenance-summary').innerHTML = `
    <article><small>AVAILABLE UPDATES</small><strong>${updates.length}</strong><span>${data.errors?.updates ? 'Package list unavailable' : updates.length ? 'Packages reported by APT' : 'No pending packages reported'}</span></article>
    <article><small>ENABLED REPOSITORIES</small><strong>${repos.filter(item => item.enabled).length} / ${repos.length}</strong><span>Across detected repository files</span></article>
    <article><small>RECENT TRANSACTIONS</small><strong>${history.length}</strong><span>${history.length ? 'Recent APT history entries' : 'No history returned'}</span></article>
    <article><small>DATA SOURCES</small><strong>${3 - errorCount} / 3</strong><span>${errorCount ? `${errorCount} endpoint permission/error issue(s)` : 'All read endpoints responded'}</span></article>`;
  $('#host-update-list').innerHTML = data.errors?.updates
    ? `<div class="empty-state">Package update list unavailable: ${escapeHtml(data.errors.updates)}<br><small>Proxmox may require Sys.Modify permission for this listing endpoint. NEXUS will not change your token permissions.</small></div>`
    : updates.length ? updates.map(item => `<div class="ops-row host-update-row"><div><strong>${escapeHtml(item.package)}</strong><small>${escapeHtml(item.title || item.section || item.architecture || 'Package')} · ${escapeHtml(item.currentVersion || 'not installed')} → ${escapeHtml(item.availableVersion || 'version not reported')}</small></div><span class="ops-tag">UPDATE</span></div>`).join('')
    : '<div class="empty-state">No pending package updates were reported by Proxmox.</div>';
  $('#host-repository-list').innerHTML = data.errors?.repositories
    ? `<div class="empty-state">Repository inventory unavailable: ${escapeHtml(data.errors.repositories)}</div>`
    : repos.length ? repos.map(item => `<div class="ops-row host-repository-row"><div><strong>${escapeHtml(item.uris.join(', ') || 'Repository URI unavailable')}</strong><small>${escapeHtml(item.path)} · ${escapeHtml(item.suites.join(', '))} · ${escapeHtml(item.components.join(', '))}</small></div><span class="ops-tag ${item.enabled ? '' : 'off'}">${item.enabled ? 'ENABLED' : 'DISABLED'}</span></div>`).join('')
    : '<div class="empty-state">No APT repositories were returned.</div>';
  $('#host-apt-history').innerHTML = data.errors?.history
    ? `<div class="empty-state">APT history unavailable: ${escapeHtml(data.errors.history)}</div>`
    : history.length ? history.map(item => `<div class="ops-row"><div><strong>${escapeHtml(item.command || 'APT transaction')}</strong><small>${item.startTime ? escapeHtml(new Date(item.startTime * 1000).toLocaleString()) : 'Time unavailable'}${item.status ? ` · ${escapeHtml(item.status)}` : ''}</small></div></div>`).join('')
    : '<div class="empty-state">No recent APT transactions were returned.</div>';
}
function firewallRuleMarkup(rule, scopeName) {
  const match = [rule.source && `from ${rule.source}`, rule.destination && `to ${rule.destination}`, rule.protocol, rule.destinationPort && `dport ${rule.destinationPort}`, rule.sourcePort && `sport ${rule.sourcePort}`, rule.interface && `via ${rule.interface}`, rule.macro].filter(Boolean).join(' · ');
  return `<div class="ops-row firewall-rule-row"><div><strong>#${rule.pos} · ${escapeHtml(rule.action)} · ${escapeHtml(rule.type.toUpperCase())}</strong><small>${escapeHtml(match || 'Any source / destination / protocol')}${rule.comment ? ` · ${escapeHtml(rule.comment)}` : ''}</small></div><span class="ops-tag ${rule.enabled ? '' : 'off'}">${rule.enabled ? 'ON' : 'OFF'}</span></div>`;
}
function renderFirewallPosture() {
  const data = state.firewallInventory;
  if (!data) return;
  const cluster = data.cluster || {};
  const host = data.host || {};
  const rules = [...(cluster.rules || []), ...(host.rules || [])];
  const stateLabel = value => value === null || value === undefined ? 'UNKNOWN' : value ? 'ENABLED' : 'DISABLED';
  const enabledCount = rules.filter(rule => rule.enabled).length;
  $('#firewall-updated').textContent = data.fetchedAt ? formatClock(data.fetchedAt) : 'Not checked';
  $('#firewall-summary').innerHTML = `
    <article><small>CLUSTER FIREWALL</small><strong class="${cluster.enabled === false ? 'firewall-state-off' : ''}">${stateLabel(cluster.enabled)}</strong><span>Input ${escapeHtml(cluster.policyIn || '—')} · Output ${escapeHtml(cluster.policyOut || '—')}</span></article>
    <article><small>NODE FIREWALL</small><strong class="${host.enabled === false ? 'firewall-state-off' : ''}">${stateLabel(host.enabled)}</strong><span>Input ${escapeHtml(host.policyIn || '—')} · Output ${escapeHtml(host.policyOut || '—')}</span></article>
    <article><small>CONFIGURED RULES</small><strong>${rules.length}</strong><span>Cluster ${cluster.rules?.length || 0} · Node ${host.rules?.length || 0}</span></article>
    <article><small>ENABLED RULES</small><strong>${enabledCount}</strong><span>${rules.length - enabledCount} disabled / total ${rules.length}</span></article>`;
  const renderScope = (scope, container) => {
    const errors = [scope.errors?.options, scope.errors?.rules].filter(Boolean);
    if (errors.length && !(scope.rules || []).length) {
      $(container).innerHTML = `<div class="empty-state">Firewall data unavailable: ${errors.map(escapeHtml).join(' · ')}</div>`;
      return;
    }
    const rows = (scope.rules || []).slice(0, 100).map(rule => firewallRuleMarkup(rule, ''));
    $(container).innerHTML = rows.length ? rows.join('') : '<div class="empty-state">No firewall rules returned for this scope.</div>';
    if (errors.length) $(container).insertAdjacentHTML('beforeend', `<div class="empty-state">Some details unavailable: ${errors.map(escapeHtml).join(' · ')}</div>`);
  };
  renderScope(cluster, '#cluster-firewall-rules');
  renderScope(host, '#node-firewall-rules');
}
async function refreshFirewallPosture() {
  if (state.firewallLoading) return;
  const node = primaryNode()?.node;
  if (!node) return;
  state.firewallLoading = true;
  $('#firewall-refresh').disabled = true;
  try {
    state.firewallInventory = await api(`/api/nodes/${encodeURIComponent(node)}/firewall`);
    renderFirewallPosture();
  } catch (error) { showToast(`Firewall inventory: ${error.message}`, 'error'); }
  finally { state.firewallLoading = false; $('#firewall-refresh').disabled = false; }
}

async function refreshHostMaintenance() {
  if (state.hostMaintenanceLoading) return;
  const node = primaryNode()?.node;
  if (!node) return;
  state.hostMaintenanceLoading = true;
  $('#host-maintenance-refresh').disabled = true;
  try {
    state.hostMaintenance = await api(`/api/nodes/${encodeURIComponent(node)}/maintenance`);
    renderHostMaintenance();
  } catch (error) { showToast(`Host maintenance: ${error.message}`, 'error'); }
  finally { state.hostMaintenanceLoading = false; $('#host-maintenance-refresh').disabled = false; }
}

function renderOperations() {
  const inv = state.operations || {};
  const network = inv.network || [];
  const services = inv.services || [];
  const disks = inv.disks || [];
  const expansionDisk = disks.find(disk => Number(disk.size || 0) >= 3.5e12);
  if ($('#planned-drive-title')) {
    $('#planned-drive-eyebrow').textContent = expansionDisk ? 'PHYSICAL DRIVE DETECTED' : 'PLANNED EXPANSION';
    $('#planned-drive-title').textContent = expansionDisk ? `${expansionDisk.model || 'Large-capacity disk'} · ${bytes(expansionDisk.size)}` : 'Seagate IronWolf Pro · 4 TB';
    $('#planned-drive-copy').textContent = expansionDisk ? 'Proxmox can see this physical drive. It is not automatically formatted or added as storage; configure it deliberately in Proxmox first. NEXUS will show it as a pool once Proxmox reports it as configured storage.' : 'Prepared for installation, but not assumed to be active or mounted. Once Proxmox detects the drive, NEXUS will show it in physical disk inventory; it appears as a storage pool after you configure it in Proxmox.';
    $('#planned-drive-status').textContent = expansionDisk ? 'Detected · not provisioned' : 'Awaiting detection';
  }
  $('#disk-count').textContent = `${disks.length} detected`;
  $('#physical-disks').innerHTML = disks.length ? disks.map(disk => {
    const health = String(disk.smart?.health || disk.smart?.text || disk.smart?.result || '').toLowerCase();
    const passed = /passed|healthy|\bok\b/.test(health);
    const failed = /failed|critical|bad/.test(health);
    const label = passed ? 'SMART OK' : failed ? 'SMART ALERT' : disk.smartError ? 'SMART UNKNOWN' : 'DETECTED';
    return `<div class="ops-row"><span class="activity-mark">▤</span><div><strong>${escapeHtml(disk.model || disk.dev || 'Disk')}</strong><small>${escapeHtml(disk.dev || 'Device')} · ${bytes(disk.size || 0)} · ${escapeHtml(disk.type || 'disk')}${disk.smart?.temperature ? ` · ${escapeHtml(disk.smart.temperature)}°C` : ''}</small></div><span class="ops-tag ${failed ? 'off' : ''}" title="${escapeHtml(disk.smartError || health || 'SMART status unavailable')}">${label}</span></div>`;
  }).join('') : `<div class="empty-state">${inv.errors?.disks ? `Disk inventory unavailable: ${escapeHtml(inv.errors.disks)}` : 'No physical disks reported by Proxmox.'}</div>`;
  $('#network-count').textContent = `${network.length} interfaces`;
  $('#service-count').textContent = `${services.length} services`;
  $('#network-list').innerHTML = network.length ? network.map(item => { const stateLabel = item.active === null || item.active === undefined ? 'UNKNOWN' : item.active === false || item.active === 0 ? 'DOWN' : 'ACTIVE'; return `<div class="ops-row"><span class="activity-mark">⌁</span><div><strong>${escapeHtml(item.iface || item.name || 'Interface')}</strong><small>${escapeHtml(item.type || 'network')} · ${escapeHtml(networkInterfaceSummary(item))}</small></div><span class="ops-tag ${stateLabel === 'DOWN' ? 'off' : ''}">${stateLabel}</span></div>`; }).join('') : `<div class="empty-state">${inv.errors?.network ? `Network inventory unavailable: ${escapeHtml(inv.errors.network)}` : 'No interfaces returned by Proxmox.'}</div>`;
  $('#host-services').innerHTML = services.length ? services.map(item => { const up = ['running','active'].includes(String(item.state || item.status || '').toLowerCase()); return `<div class="ops-row"><span class="activity-mark">⚙</span><div><strong>${escapeHtml(item.name || item.service || 'Service')}</strong><small>${escapeHtml(item.state || item.status || 'Unknown state')}</small></div><span class="ops-tag ${up ? '' : 'off'}">${up ? 'RUNNING' : 'CHECK'}</span></div>`; }).join('') : `<div class="empty-state">${inv.errors?.services ? `Service inventory unavailable: ${escapeHtml(inv.errors.services)}` : 'No service data returned.'}</div>`;
  const guestOptions = computeResources().map(item => `<option value="${escapeHtml(`${item.type}:${item.node}:${item.vmid}`)}">${escapeHtml(`${item.name || item.type.toUpperCase()} · ${item.vmid} · ${item.node}`)}</option>`).join('');
  $('#snapshot-resource').innerHTML = guestOptions || '<option value="">No guests found</option>';
  $('#backup-resource').innerHTML = guestOptions || '<option value="">No guests found</option>';
  const storageOptions = storages().filter(item => item.node === primaryNode().node).map(item => `<option value="${escapeHtml(item.storage)}">${escapeHtml(`${item.storage} · ${item.typeLabel || item.type || 'storage'}`)}</option>`).join('');
  const backupStorageOptions = (inv.storage || []).filter(item => String(item.content || '').split(',').includes('backup') && Number(item.active ?? 1) !== 0).map(item => `<option value="${escapeHtml(item.storage)}">${escapeHtml(`${item.storage} · backup capable`)}</option>`).join('');
  $('#backup-storage').innerHTML = backupStorageOptions || '<option value="">No active backup-capable storage</option>';
  $('#restore-backup-storage').innerHTML = backupStorageOptions || '<option value="">No active backup-capable storage</option>';
  $('#restore-target-storage').innerHTML = '<option value="">Use archive/default storage</option>' + storageOptions;
  const events = state.audit || [];
  $('#audit-count').textContent = `${events.length} events`;
  $('#audit-table').innerHTML = events.length ? `<table class="activity-table"><thead><tr><th>TIME</th><th>ACTION</th><th>TARGET</th><th>OUTCOME</th><th>DETAIL</th></tr></thead><tbody>${events.map(event => `<tr><td>${escapeHtml(new Date(event.at).toLocaleString())}</td><td>${escapeHtml(event.action)}</td><td>${escapeHtml(event.target)}</td><td>${escapeHtml(event.outcome)}</td><td>${escapeHtml(event.detail || '')}</td></tr>`).join('')}</tbody></table>` : '<div class="empty-state">No operations recorded yet.</div>';
}
async function loadBackups() {
  const node = primaryNode().node;
  const storage = $('#restore-backup-storage')?.value || storages().find(item => item.node === node)?.storage || '';
  const select = $('#restore-archive');
  if (!node || !storage || !select) { if (select) select.innerHTML = '<option value="">No backup storage selected</option>'; return; }
  select.innerHTML = '<option value="">Loading backup archives…</option>';
  try {
    const data = await api(`/api/nodes/${encodeURIComponent(node)}/backups?storage=${encodeURIComponent(storage)}`);
    state.backups = data.backups || [];
    select.innerHTML = state.backups.length ? '<option value="">Choose a backup archive</option>' + state.backups.map(item => `<option value="${escapeHtml(item.volid)}" data-type="${item.volid.includes('vzdump-qemu-') ? 'qemu' : 'lxc'}">${escapeHtml(item.volid.split('/').pop())} · ${item.vmid ? `Guest ${item.vmid}` : 'Guest unknown'} · ${bytes(item.size || 0)}</option>`).join('') : '<option value="">No backup archives found</option>';
    $('#restore-feedback').textContent = data.demo ? 'Demo archives are illustrative; restore requests are simulated.' : `${state.backups.length} backup archive(s) found on ${storage}. Restore only into a new unused guest ID.`;
    await loadBackupRetention(node, storage);
  } catch (error) {
    state.backups = [];
    select.innerHTML = '<option value="">Unable to load backups</option>';
    $('#restore-feedback').textContent = error.message;
  }
}
function renderBackupRetention(plan) {
  const summary = plan.summary || {};
  $('#backup-lifecycle-count').textContent = `${summary.total || 0} archives`;
  $('#backup-lifecycle-summary').innerHTML = `<div class="retention-stat"><span>ARCHIVES</span><strong>${summary.total || 0}</strong></div><div class="retention-stat"><span>PROTECTED</span><strong>${(summary.protectedNewest || 0) + (summary.protectedByAge || 0)}</strong></div><div class="retention-stat"><span>REVIEW OLDER</span><strong>${summary.reviewOlder || 0}</strong></div><div class="retention-stat"><span>REVIEW SIZE</span><strong>${bytes(summary.reviewOlderBytes || 0)}</strong></div>`;
  const rows = plan.archives || [];
  const labels = { 'keep-newest': ['KEEP · NEWEST', 'keep'], 'keep-within-age': ['KEEP · IN WINDOW', 'keep'], 'review-older': ['REVIEW · OLD', 'review'], 'date-unknown': ['REVIEW · DATE UNKNOWN', 'unknown'] };
  $('#backup-lifecycle-list').innerHTML = rows.length ? `<div class="backup-table-wrap"><table class="backup-lifecycle-table"><thead><tr><th>ARCHIVE</th><th>GUEST</th><th>CREATED</th><th>SIZE</th><th>RETENTION</th><th>INTEGRITY</th></tr></thead><tbody>${rows.slice(0, 100).map(item => {
    const [label, kind] = labels[item.retentionState] || ['REVIEW', 'unknown'];
    const created = item.ctime ? new Date(item.ctime * 1000).toLocaleString() : 'Unknown date';
    const typeLabel = item.archiveType ? item.archiveType.toUpperCase() : 'UNKNOWN';
    return `<tr><td><strong title="${escapeHtml(item.volid)}">${escapeHtml(item.fileName)}</strong><small>${escapeHtml(item.format || 'format unknown')}</small></td><td>${item.vmid ? `${typeLabel} · ${item.vmid}` : 'Unknown guest'}</td><td>${escapeHtml(created)}${item.ageDays !== null ? `<small>${Math.floor(item.ageDays)} days old</small>` : ''}</td><td>${bytes(item.size)}</td><td><span class="retention-state ${kind}">${label}</span><small>${escapeHtml(item.reason)}</small></td><td><span class="retention-state unverified">NOT VERIFIED</span></td></tr>`;
  }).join('')}</tbody></table></div>` : '<div class="empty-state">No backup archives found on this storage.</div>';
}
async function loadBackupRetention(node = primaryNode().node, storage = $('#restore-backup-storage')?.value || '') {
  if (!node || !storage) return;
  const keepLast = $('#retention-keep-last')?.value || '3';
  const maxAgeDays = $('#retention-age-days')?.value || '30';
  $('#backup-lifecycle-list').innerHTML = '<div class="empty-state">Calculating retention review…</div>';
  try {
    const query = new URLSearchParams({ storage, keepLast, maxAgeDays });
    const plan = await api(`/api/nodes/${encodeURIComponent(node)}/backup-retention?${query}`);
    renderBackupRetention(plan);
  } catch (error) {
    $('#backup-lifecycle-summary').innerHTML = '';
    $('#backup-lifecycle-list').innerHTML = `<div class="empty-state">Retention review unavailable: ${escapeHtml(error.message)}</div>`;
  }
}
async function runRestorePreflight() {
  const node = primaryNode().node;
  const archive = $('#restore-archive').value;
  const type = $('#restore-type').value;
  const newVmid = Number($('#restore-newid').value);
  const storage = $('#restore-target-storage').value;
  const result = $('#restore-preflight-result');
  result.classList.remove('good', 'warning');
  if (!archive || !Number.isInteger(newVmid) || newVmid < 100) {
    result.textContent = 'Choose a backup archive and enter a new guest ID before checking compatibility.';
    result.classList.add('warning');
    throw new Error('Choose a backup archive and enter a valid new guest ID before continuing.');
  }
  result.textContent = 'Checking archive availability, guest ID and target storage…';
  try {
    const query = new URLSearchParams({ type, archive, newVmid: String(newVmid), storage });
    const report = await api(`/api/nodes/${encodeURIComponent(node)}/restore-preflight?${query}`);
    result.innerHTML = `<strong>Restore checks passed · ${report.type.toUpperCase()} ${report.newVmid}</strong><span>Archive: ${escapeHtml(report.archive.fileName)} · ${bytes(report.archive.size)} · ${report.archive.ageDays === null ? 'age unknown' : `${Math.floor(report.archive.ageDays)} days old`}</span><span>Target: ${escapeHtml(report.target.storage || 'Proxmox default storage')} ${report.target.compatible === true ? '· compatible content type' : '· not explicitly checked'}</span>${(report.warnings || []).map(warning => `<small>• ${escapeHtml(warning)}</small>`).join('')}`;
    result.classList.add('good');
    return report;
  } catch (error) {
    result.textContent = error.message;
    result.classList.add('warning');
    throw error;
  }
}
async function submitRestore(event) {
  event.preventDefault();
  const node = primaryNode().node;
  const archive = $('#restore-archive').value;
  const type = $('#restore-type').value;
  const newVmid = Number($('#restore-newid').value);
  const storage = $('#restore-target-storage').value;
  if (!archive) return showToast('Choose a backup archive first.', 'error');
  if (!Number.isInteger(newVmid) || newVmid < 100 || newVmid > 999999999) return showToast('Enter a valid new guest ID.', 'error');
  const sourceType = archive.includes('vzdump-qemu-') ? 'qemu' : 'lxc';
  const sourceVmid = Number(archive.match(/vzdump-(?:qemu|lxc)-(\d+)-/)?.[1] || 0);
  if (sourceType !== type) return showToast('Restore type does not match the selected archive.', 'error');
  if (sourceVmid === newVmid) return showToast('Choose a different new guest ID; overwriting is disabled.', 'error');
  try { await runRestorePreflight(); }
  catch (error) { showToast(error.message, 'error'); return; }
  const phrase = `RESTORE ${newVmid}`;
  const confirmation = await askConfirm({ title: `Restore to new guest ${newVmid}?`, message: `Compatibility checks passed. This creates a NEW ${type.toUpperCase()} guest ${newVmid} from backup of guest ${sourceVmid}. It may use substantial storage.`, confirmLabel: 'Restore guest', tone: 'primary', expectedText: phrase });
  if (confirmation === null) return;
  try {
    await api(`/api/nodes/${encodeURIComponent(node)}/restore`, { method: 'POST', body: JSON.stringify({ type, archive, newVmid, storage, confirmation }) });
    showToast(state.status?.demo ? 'Demo restore simulated; no guest was created.' : `Restore task accepted for new guest ${newVmid}.`);
    $('#restore-form').reset();
    await refreshData(true);
    await loadOperations();
  } catch (error) { showToast(error.message, 'error'); }
}

async function openTaskDetails(node, upid) {
  const panel = $('#task-detail-panel');
  panel.hidden = false;
  $('#task-detail-title').textContent = `Task on ${node}`;
  $('#task-detail-status').innerHTML = '<span>Loading task status…</span>';
  $('#task-detail-log').textContent = 'Loading task log…';
  panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
  try {
    const data = await api(`/api/nodes/${encodeURIComponent(node)}/tasks/${encodeURIComponent(upid)}`);
    const status = data.status || {};
    $('#task-detail-status').innerHTML = [`Status: ${status.status || 'unknown'}`, `Exit: ${status.exitstatus || '—'}`, `Node: ${node}`].map(value => `<span>${escapeHtml(value)}</span>`).join('');
    $('#task-detail-log').textContent = (data.log || []).map(line => `${line.n ?? ''} ${line.t || ''}`.trim()).join('\n') || 'No task output was returned.';
  } catch (error) { $('#task-detail-status').innerHTML = '<span>Unable to load</span>'; $('#task-detail-log').textContent = error.message; }
}

async function loadDockerUpdates() {
  if (state.dockerUpdatesLoading) return;
  state.dockerUpdatesLoading = true;
  renderDocker();
  try {
    state.dockerImageUpdates = await api('/api/docker/image-updates');
    if (!state.dockerImageUpdates.demo && state.dockerImageUpdates.summary?.skipped) {
      showToast(`Checked ${state.dockerImageUpdates.summary.checked} image tags; ${state.dockerImageUpdates.summary.skipped} more were skipped by the safety limit.`);
    } else {
      showToast('Registry comparison complete. No images were changed.');
    }
  } catch (error) {
    state.dockerImageUpdates = { error: error.message, items: [] };
    showToast(`Image update check: ${error.message}`, 'error');
  } finally {
    state.dockerUpdatesLoading = false;
    renderDocker();
  }
}

async function loadDocker(silent = false) {
  if (state.dockerLoading) return;
  state.dockerLoading = true;
  try {
    state.dockerStatus = await api('/api/docker/status');
    if (state.dockerStatus.available || state.dockerStatus.demo) {
      const [data, projects, images, maintenance, composeHistory] = await Promise.all([
        api('/api/docker/containers'),
        api('/api/docker/compose/projects').catch(error => ({ configured: false, error: error.message, projects: [] })),
        api('/api/docker/images').catch(error => ({ error: error.message, images: [] })),
        api('/api/docker/maintenance').catch(error => ({ error: error.message })),
        api('/api/docker/compose/history').catch(error => ({ history: [] })),
      ]);
      state.dockerContainers = data.containers || [];
      state.dockerProjects = projects.projects || [];
      state.composeConfigured = Boolean(projects.configured || projects.demo);
      state.dockerImages = images.images || [];
      state.dockerMaintenance = maintenance;
      state.composeHistory = composeHistory.history || [];
      state.composeError = projects.error || '';
      state.dockerError = '';
    } else {
      state.dockerContainers = [];
      state.dockerMaintenance = null;
      state.dockerError = state.dockerStatus.message || 'Docker is not available.';
    }
    renderDocker();
    if (!silent && state.dockerStatus.available) showToast('Docker inventory refreshed.');
  } catch (error) {
    state.dockerError = error.message;
    state.dockerContainers = [];
    renderDocker();
    if (!silent) showToast(`Docker: ${error.message}`, 'error');
  } finally { state.dockerLoading = false; }
}
function renderDocker() {
  const status = state.dockerStatus || {};
  const containers = state.dockerContainers || [];
  const running = containers.filter(x => String(x.state).toLowerCase() === 'running').length;
  const projects = new Set(containers.map(x => x.composeProject).filter(Boolean));
  $('#docker-total').textContent = status.available || status.demo ? containers.length : '—';
  $('#docker-running').textContent = status.available || status.demo ? running : '—';
  $('#docker-stopped').textContent = status.available || status.demo ? containers.length - running : '—';
  $('#docker-projects').textContent = status.available || status.demo ? projects.size : '—';
  $('#nav-docker-count').textContent = status.available || status.demo ? containers.length : '—';
  $('#docker-updated').textContent = status.available || status.demo ? formatClock(new Date()) : 'Unavailable';
  const banner = $('#docker-status-banner');
  banner.classList.toggle('docker-status-error', !status.available && !status.demo);
  const headline = status.demo ? 'Demo Docker environment' : status.available ? `Connected to Docker · ${status.name || 'Docker Engine'}` : 'Docker integration is not connected';
  const sub = status.demo ? 'The listed containers are examples. Actions are simulated and cannot affect a real Docker host.' : status.available ? `Engine ${status.version || 'connected'} · ${status.running ?? running} running of ${status.containers ?? containers.length} containers.` : (state.dockerError || status.message || 'Set DOCKER_SOCKET_PATH and mount the socket using the optional Compose override.');
  banner.innerHTML = `<span class="demo-icon">◈</span><div><strong>${escapeHtml(headline)}</strong><span>${escapeHtml(sub)}</span></div>`;
  const projectsHost = $('#docker-compose-projects');
  $('#compose-project-count').textContent = state.dockerProjects.length;
  projectsHost.innerHTML = state.dockerProjects.length ? state.dockerProjects.map(project => {
    const runtime = project.runtime;
    const summary = project.runtimeError ? 'Runtime status unavailable' : runtime ? `${runtime.running}/${runtime.total} containers running` : (project.services?.length ? `${project.services.length} declared services` : 'Compose project');
    const serviceRows = runtime?.containers?.length ? `<div class="compose-service-list">${runtime.containers.map(item => `<span><i class="state-dot ${item.state === 'running' ? 'running' : ''}"></i><strong>${escapeHtml(item.service || item.name || 'service')}</strong><small>${escapeHtml(item.state)}${item.health ? ` · ${escapeHtml(item.health)}` : ''}${item.ports?.length ? ` · ${item.ports.map(port => `${port.publishedPort || port.targetPort}:${port.targetPort}/${escapeHtml(port.protocol)}`).join(', ')}` : ''}</small></span>`).join('')}</div>` : '';
    return `<div class="ops-row compose-project-row"><div class="compose-project-icon">▤</div><div><strong>${escapeHtml(project.name)}</strong><small>${escapeHtml(project.fileName || 'Compose file')} · ${escapeHtml(project.directory || '')} · ${escapeHtml(summary)}</small></div><span class="ops-tag">${escapeHtml(runtime ? `${runtime.total} containers` : project.services?.length ? `${project.services.length} services` : 'Compose')}</span>${serviceRows}<div class="compose-actions"><button class="mini-action" data-compose-action="pull" data-compose-project="${escapeHtml(project.name)}">Pull</button><button class="mini-action primary" data-compose-action="update" data-compose-project="${escapeHtml(project.name)}">Update stack</button><button class="mini-action" data-compose-action="up" data-compose-project="${escapeHtml(project.name)}">Up</button><button class="mini-action" data-compose-action="down" data-compose-project="${escapeHtml(project.name)}">Down</button></div></div>`;
  }).join('') : `<div class="empty-state">${escapeHtml(state.composeError || (state.composeConfigured ? 'No Compose project folders were found.' : 'Set COMPOSE_PROJECTS_ROOT and enable the Docker socket override to manage Compose projects.'))}</div>`;
  const historyHost = $('#docker-compose-history');
  if (historyHost) historyHost.innerHTML = state.composeHistory?.length ? state.composeHistory.slice(0, 8).map(item => `<div class="ops-row compose-history-row"><div><strong>${escapeHtml(item.project || 'Compose project')} · ${escapeHtml(item.outcome || 'unknown')}</strong><small>${escapeHtml(item.completedAt ? formatClock(item.completedAt) : item.startedAt ? formatClock(item.startedAt) : 'Time unavailable')} · ${escapeHtml(item.steps?.join(' → ') || 'Update')}</small></div><span class="ops-tag ${item.rollback?.prepared ? '' : 'off'}">${item.rollback?.prepared ? 'ROLLBACK REF' : 'NO SNAPSHOT'}</span></div>`).join('') : '<div class="empty-state">No Compose updates recorded yet.</div>';
  const imageHost = $('#docker-images');
  $('#docker-image-count').textContent = state.dockerImages.length;
  imageHost.innerHTML = state.dockerImages.length ? state.dockerImages.map(item => `<div class="ops-row docker-image-row"><div class="docker-image-icon">◈</div><div><strong>${escapeHtml(item.tags?.[0] || item.imageId || item.id || 'untagged image')}</strong><small>${escapeHtml(item.tags?.length > 1 ? `${item.tags.length} tags · ` : '')}${bytes(item.size)} · ${Number(item.containers) || 0} containers</small></div><span class="ops-tag">${item.containers ? 'In use' : 'Cached'}</span></div>`).join('') : '<div class="empty-state">No Docker images found.</div>';

  const maintenance = state.dockerMaintenance;
  $('#maintenance-updated').textContent = maintenance?.generatedAt ? formatClock(maintenance.generatedAt) : (maintenance?.error || 'Not available');
  const summary = maintenance?.summary;
  $('#maintenance-summary').innerHTML = summary ? [
    ['Unused images', summary.unusedImageCount], ['Dangling images', summary.danglingImageCount],
    ['Stopped containers', summary.stoppedContainerCount], ['Unhealthy containers', summary.unhealthyContainerCount],
    ['Potential image cache', bytes(summary.unusedImageBytes)],
  ].map(([label, value]) => `<div class="maintenance-stat"><small>${escapeHtml(label)}</small><strong>${escapeHtml(value)}</strong></div>`).join('') : `<div class="empty-state">${escapeHtml(maintenance?.error || 'Maintenance report unavailable.')}</div>`;
  $('#maintenance-recommendations').innerHTML = maintenance?.recommendations?.length ? maintenance.recommendations.map(item => `<div class="maintenance-recommendation ${escapeHtml(item.severity)}"><span>${escapeHtml(item.severity.toUpperCase())}</span><strong>${escapeHtml(item.message)}</strong></div>`).join('') : (summary ? '<div class="maintenance-clear">No housekeeping issues detected.</div>' : '');

  const updates = state.dockerImageUpdates;
  $('#image-update-checked').textContent = updates?.checkedAt ? formatClock(updates.checkedAt) : (updates?.error || 'Not checked');
  const updateSummary = updates?.summary;
  $('#image-update-summary').innerHTML = updateSummary ? [
    ['Updates found', updateSummary.updateAvailable], ['Manual review', updateSummary.review],
    ['Up to date', updateSummary.upToDate], ['Unresolved', updateSummary.unresolved],
  ].map(([label, value]) => `<div class="image-update-stat"><small>${escapeHtml(label)}</small><strong>${escapeHtml(value)}</strong></div>`).join('') : `<div class="empty-state">${escapeHtml(updates?.error || 'Check registries to compare local image digests with their published versions.')}</div>`;
  const updateStatusLabels = { 'update-available': 'UPDATE FOUND', review: 'REVIEW', 'up-to-date': 'CURRENT', 'authentication-required': 'AUTH REQUIRED', 'baseline-unavailable': 'NO BASELINE', 'not-found': 'NOT FOUND', unavailable: 'UNAVAILABLE', unknown: 'UNKNOWN' };
  $('#image-update-list').innerHTML = updates?.items?.length ? updates.items.map(item => `<div class="image-update-row"><div><strong>${escapeHtml(item.reference)}</strong><small>${escapeHtml(item.message)}</small></div><span class="image-update-state ${escapeHtml(item.status)}">${escapeHtml(updateStatusLabels[item.status] || 'UNKNOWN')}</span></div>`).join('') : (updateSummary ? '<div class="maintenance-clear">No tagged images were available for registry comparison.</div>' : '');
  const updateButton = $('#docker-image-updates-check');
  if (updateButton) { updateButton.disabled = !!state.dockerUpdatesLoading || (!status.available && !status.demo); updateButton.textContent = state.dockerUpdatesLoading ? 'Checking…' : 'Check registry ↗'; }

  if ((!status.available || state.dockerError) && !status.demo) {
    $('#docker-container-grid').innerHTML = `<div class="panel docker-unavailable"><div class="eyebrow">OPTIONAL INTEGRATION</div><h3>Connect the Docker Engine</h3><p>${escapeHtml(state.dockerError || status.message || 'Docker socket is not configured.')}</p><p>On your Docker LXC, review the socket security warning and enable Docker integration with <code>./run.sh docker</code> (which configures <code>DOCKER_SOCKET_PATH=/var/run/docker.sock</code> and the detected socket group ID automatically).</p><code>./run.sh docker</code></div>`;
    return;
  }
  $('#docker-container-grid').innerHTML = containers.length ? containers.map(item => {
    const isUp = String(item.state).toLowerCase() === 'running';
    const ports = (item.ports || []).slice(0, 3).map(port => port.publicPort ? `${port.publicPort}:${port.privatePort}/${port.type}` : `${port.privatePort}/${port.type}`).join(', ') || 'No published ports';
    const stack = item.composeProject || 'Standalone container';
    return `<article class="panel docker-container-card"><div class="docker-container-top"><span class="docker-container-icon">◈</span><div class="docker-container-name"><strong>${escapeHtml(item.name)}</strong><small>${escapeHtml(item.image)} · ${escapeHtml(item.shortId || item.id || '')}</small></div></div><div class="docker-state"><i class="state-dot ${isUp ? 'running' : ''}"></i>${escapeHtml(item.status || item.state)} <span style="color:#536b82">·</span> ${isUp ? 'Running' : 'Stopped'}</div><div class="docker-container-meta"><div><small>COMPOSE PROJECT</small><strong>${escapeHtml(stack)}</strong></div><div><small>PORTS</small><strong>${escapeHtml(ports)}</strong></div></div><div class="docker-actions">${isUp ? `<button class="mini-action" data-docker-action="restart" data-docker-id="${escapeHtml(item.id)}" data-docker-name="${escapeHtml(item.name)}">Restart</button><button class="mini-action" data-docker-action="stop" data-docker-id="${escapeHtml(item.id)}" data-docker-name="${escapeHtml(item.name)}">Stop</button>` : `<button class="mini-action primary" data-docker-action="start" data-docker-id="${escapeHtml(item.id)}" data-docker-name="${escapeHtml(item.name)}">Start</button>`}<button class="mini-action" data-docker-inspect="${escapeHtml(item.id)}" data-docker-name="${escapeHtml(item.name)}">Inspect / Configure</button><button class="mini-action" data-docker-logs="${escapeHtml(item.id)}" data-docker-name="${escapeHtml(item.name)}">Logs</button></div></article>`;
  }).join('') : '<div class="empty-state">No Docker containers found. Start a Compose project or create a container in your Docker LXC.</div>';
}
async function handleComposeAction(event) {
  const button = event.target.closest('[data-compose-action]');
  if (!button) return;
  const action = button.dataset.composeAction;
  const name = button.dataset.composeProject;
  let confirmation = '';
  if (action === 'down') {
    const phrase = `DOWN ${name}`;
    const result = await askConfirm({ title: `Stop Compose stack “${name}”?`, message: `This stops and removes the containers and default network for “${name}”. Named volumes and bind-mounted data are not removed.`, confirmLabel: 'Stop stack', tone: 'danger', expectedText: phrase });
    if (result === null) return;
    confirmation = result;
  } else if (action === 'update') {
    const ok = await askConfirm({ title: `Update Compose stack “${name}”?`, message: 'NEXUS will validate the Compose file, pull configured images, then recreate changed services. Volumes and orphan containers will not be removed.', confirmLabel: 'Update stack', tone: 'primary' });
    if (!ok) return;
  } else {
    const label = action === 'up' ? 'Deploy / up' : 'Pull images';
    const ok = await askConfirm({ title: `${action === 'up' ? 'Deploy or update' : 'Pull images for'} “${name}”?`, message: `Run Compose ${action} for project “${name}”.`, confirmLabel: label, tone: 'primary' });
    if (!ok) return;
  }
  button.disabled = true;
  try {
    const result = await api(`/api/docker/compose/projects/${encodeURIComponent(name)}/${action}`, { method: 'POST', body: JSON.stringify({ confirmation }) });
    showToast(result.demo ? `Demo: Compose ${action} simulated.` : action === 'update' ? `Compose stack ${name} updated.` : `Compose ${action} completed for ${name}.`);
    await loadDocker(true);
  } catch (error) { showToast(error.message, 'error'); }
  finally { button.disabled = false; }
}

function showDockerConfirm({ id, action, name }) {
  resetConfirmModal();
  state.pendingAction = { kind: 'docker', id, action, name };
  const words = { start: 'start', stop: 'gracefully stop', restart: 'restart' };
  $('#confirm-title').textContent = `${action[0].toUpperCase()}${action.slice(1)} ${name}?`;
  $('#confirm-message').textContent = `This will ${words[action]} the Docker container “${name}”. Docker will receive the request from NEXUS.`;
  $('#confirm-modal').hidden = false;
  $('#confirm-action').textContent = action[0].toUpperCase() + action.slice(1);
  $('#confirm-action').dataset.tone = action;
}
async function openDockerInspector(id, name, mode) {
  const panel = $('#docker-inspector');
  panel.hidden = false;
  $('#docker-inspector-title').textContent = `${name} · ${mode === 'logs' ? 'Recent logs' : 'Container details'}`;
  $('#docker-inspector-meta').innerHTML = '<span>Loading…</span>';
  $('#docker-resource-editor').hidden = true;
  $('#docker-resource-editor').innerHTML = '';
  $('#docker-logs-output').textContent = mode === 'logs' ? 'Loading container logs…' : 'Container metadata loaded below.';
  panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
  try {
    if (mode === 'logs') {
      const data = await api(`/api/docker/containers/${encodeURIComponent(id)}/logs?tail=100`);
      $('#docker-inspector-meta').innerHTML = `<span>LAST ${Number(data.tail) || 100} LINES</span>`;
      $('#docker-logs-output').textContent = data.logs || '(No recent output)';
    } else {
      const data = await api(`/api/docker/containers/${encodeURIComponent(id)}/details`);
      const stats = data.stats || {};
      const stateInfo = data.state || {};
      const values = [
        ['State', stateInfo.Status || 'unknown'], ['Image', data.image || '—'], ['Restart policy', data.config?.restartPolicy || '—'],
        ['Network mode', data.config?.networkMode || '—'], ['CPU', stats.cpuPercent === undefined ? '—' : `${stats.cpuPercent.toFixed(1)}%`],
        ['Memory', stats.memoryUsage ? `${bytes(stats.memoryUsage)} / ${bytes(stats.memoryLimit)}` : '—'],
        ['Networks', (data.networks || []).join(', ') || '—'], ['Mounts', (data.mounts || []).length],
      ];
      $('#docker-inspector-meta').innerHTML = values.map(([label, value]) => `<span>${escapeHtml(label)}: ${escapeHtml(value)}</span>`).join('');
      $('#docker-logs-output').textContent = (data.mounts || []).map(m => `${m.source || ''} → ${m.destination || ''} (${m.rw ? 'read/write' : 'read-only'})`).join('\n') || 'No mounts reported.';
      const config = data.config || {};
      const memoryMb = Math.round(Math.max(0, Number(config.memoryLimitBytes) || 0) / (1024 * 1024));
      const cpuLimit = Math.max(0, Number(config.cpuLimit) || 0);
      const policy = ['no', 'always', 'unless-stopped', 'on-failure'].includes(config.restartPolicy) ? config.restartPolicy : 'no';
      const containerName = String(data.name || name);
      $('#docker-resource-editor').innerHTML = `
        <div class="docker-editor-heading"><div><div class="eyebrow">LIVE CONTAINER SETTINGS</div><h4>Resources & restart policy</h4></div><span class="ops-tag">No recreation</span></div>
        <form id="docker-resource-form" class="docker-resource-form" data-container-id="${escapeHtml(id)}" data-container-name="${escapeHtml(containerName)}">
          <label>Memory limit <span>MB · 0 = unlimited</span><input name="memoryLimitMb" type="number" min="0" max="1048576" step="1" required value="${memoryMb}"></label>
          <label>CPU limit <span>cores · 0 = unlimited</span><input name="cpuLimit" type="number" min="0" max="128" step="0.1" required value="${cpuLimit ? cpuLimit.toFixed(1) : '0'}"></label>
          <label>Restart policy <select name="restartPolicy"><option value="no" ${policy === 'no' ? 'selected' : ''}>No automatic restart</option><option value="always" ${policy === 'always' ? 'selected' : ''}>Always</option><option value="unless-stopped" ${policy === 'unless-stopped' ? 'selected' : ''}>Unless stopped</option><option value="on-failure" ${policy === 'on-failure' ? 'selected' : ''}>On failure</option></select></label>
          <label>Maximum retries <span>0–20 · on-failure only</span><input name="maxRestartRetries" type="number" min="0" max="20" step="1" value="${policy === 'on-failure' ? Math.min(20, Number(config.restartMaximumRetryCount) || 0) : 0}" ${policy === 'on-failure' ? '' : 'disabled'}></label>
          <label class="docker-confirm-label">Confirm change <span>Type UPDATE ${escapeHtml(containerName)}</span><input name="confirmation" autocomplete="off" required placeholder="UPDATE ${escapeHtml(containerName)}"></label>
          <button class="mini-action primary" type="submit">Apply configuration</button>
          <p class="setting-feedback">Changes are applied through Docker Engine without recreating the container. Limits can affect application performance. Check the values against host capacity before applying.</p>
        </form>`;
      $('#docker-resource-editor').hidden = false;
    }
  } catch (error) { $('#docker-inspector-meta').innerHTML = '<span>Unable to load</span>'; $('#docker-logs-output').textContent = error.message; }
}
async function showResourceDetails(key) {
  closeGuestVnc(false);
  closeGuestTerminal(false);
  const item = resourceFromKey(key);
  if (!item) return;
  $('#resource-details-title').textContent = `${item.name || `${item.type.toUpperCase()} ${item.vmid}`} · ${item.vmid}`;
  $('#resource-details-content').innerHTML = '<div class="empty-state">Loading Proxmox configuration and snapshots…</div>';
  $('#resource-details-modal').hidden = false;
  try {
    const data = await api(`/api/resources/${encodeURIComponent(item.node)}/${item.type}/${item.vmid}/details`);
    const cfg = data.config || {};
    const status = data.status || {};
    const cells = [['Status', status.status || 'unknown'], ['Cores', cfg.cores ?? '—'], ['Memory', cfg.memory ? `${cfg.memory} MB` : '—'], ['CPU model', cfg.cpu || 'default'], ['Boot disk', cfg.scsi0 || cfg.virtio0 || cfg.rootfs || '—'], ['Description', cfg.description || '—']];
    const guestNics = Object.entries(cfg).filter(([key]) => /^net[0-9]{1,2}$/.test(key)).sort(([a],[b]) => Number(a.slice(3)) - Number(b.slice(3)));
    const nicMarkup = guestNics.length ? `<div class="guest-network-panel"><div class="eyebrow">VIRTUAL NETWORK ADAPTERS</div>${guestNics.map(([name, value]) => { const pairs = parseGuestNetworkConfig(value); const label = pairs.find(([key]) => ['virtio','e1000','rtl8139','vmxnet3','name','type'].includes(key))?.[1] || 'Network adapter'; const values = pairs.filter(([key]) => ['bridge','tag','trunks','firewall','hwaddr','rate','mtu','ip','ip6','gw','gw6'].includes(key)); return `<div class="guest-network-row"><strong>${escapeHtml(name)} · ${escapeHtml(label)}</strong><small>${values.map(([key,val]) => `${escapeHtml(key)}=${escapeHtml(val)}`).join(' · ') || 'No additional interface settings reported'}</small></div>`; }).join('')}</div>` : '<div class="guest-network-panel"><div class="eyebrow">VIRTUAL NETWORK ADAPTERS</div><div class="empty-state">No network adapter configuration was returned for this guest.</div></div>';
    const canRollback = !!state.status?.snapshotRollbackEnabled;
    const snapshots = data.snapshots || [];
    const guestFirewall = data.firewall || {};
    const guestFirewallState = guestFirewall.enabled === null || guestFirewall.enabled === undefined ? 'UNKNOWN' : guestFirewall.enabled ? 'ENABLED' : 'DISABLED';
    const guestFirewallMarkup = `<div class="guest-network-panel"><div class="eyebrow">GUEST FIREWALL · ${guestFirewallState}</div><small>${escapeHtml(`Input ${guestFirewall.policyIn || '—'} · Output ${guestFirewall.policyOut || '—'} · ${guestFirewall.enabledRules || 0}/${guestFirewall.rules?.length || 0} enabled rules`)}</small>${guestFirewall.errors?.options ? `<div class="empty-state">Options unavailable: ${escapeHtml(guestFirewall.errors.options)}</div>` : ''}${guestFirewall.errors?.rules ? `<div class="empty-state">Rules unavailable: ${escapeHtml(guestFirewall.errors.rules)}</div>` : ''}${(guestFirewall.rules || []).map(rule => firewallRuleMarkup(rule, 'guest')).join('') || (!guestFirewall.errors?.rules ? '<div class="empty-state">No guest firewall rules returned.</div>' : '')}</div>`;
    const serialPorts = item.type === 'qemu' ? Array.from({ length: 4 }, (_, index) => `serial${index}`).filter(port => (cfg[port] && cfg[port] !== 'none') || String(cfg.vga || '').startsWith(port)) : [];
    const isGuestRunning = String(status.status || '').toLowerCase() === 'running';
    const consoleCanOpen = isGuestRunning && (item.type === 'lxc' || serialPorts.length > 0);
    const serialSelector = item.type === 'qemu' && serialPorts.length > 1 ? `<label class="guest-console-serial-label">Serial port<select id="guest-console-serial">${serialPorts.map(port => `<option value="${port}">${port.toUpperCase()}</option>`).join('')}</select></label>` : item.type === 'qemu' && serialPorts.length === 1 ? `<input type="hidden" id="guest-console-serial" value="${serialPorts[0]}">` : '';
    const consoleExplanation = !isGuestRunning ? 'The guest must be running before a terminal can be opened.' : item.type === 'qemu' && !serialPorts.length ? 'This VM has no configured serial console. Add a serial port in Proxmox Hardware first. NEXUS will not change VM hardware automatically.' : 'Opens an authenticated LXC shell or QEMU serial console. The graphical VM display is available separately for QEMU guests.';
    const terminalMarkup = `<section class="guest-terminal-panel"><div class="panel-heading"><div><div class="eyebrow">GUEST ACCESS</div><h3>Guest terminal</h3></div><div class="guest-terminal-actions">${serialSelector}<button class="outline-button" type="button" data-guest-console-open ${consoleCanOpen ? '' : 'disabled'}>Open terminal</button></div></div><p class="setting-feedback">${escapeHtml(consoleExplanation)}</p><p class="setting-feedback">Requires the Proxmox VM.Console permission. API-token terminal tickets need a Proxmox release with guest token-ticket verification support.</p><div id="guest-console-area" class="guest-console-area" hidden><div class="guest-console-toolbar"><span id="guest-console-status">Connecting…</span><div><button class="mini-action" type="button" data-guest-console-interrupt>Ctrl+C</button><button class="mini-action" type="button" data-guest-console-clear>Clear</button><button class="mini-action" type="button" data-guest-console-close>Close</button></div></div><div id="guest-console-terminal" class="guest-console-terminal" aria-label="Interactive guest terminal"></div><pre id="guest-console-output" class="guest-console-output" aria-live="polite" tabindex="0" hidden></pre><form id="guest-console-form" class="guest-console-input-row"><span>›</span><input id="guest-console-input" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Enter a command and press Enter" aria-label="Guest terminal command" required><button class="primary-button" type="submit">Send</button></form></div></section>`;
    const vncMarkup = item.type === 'qemu' ? `<section class="guest-terminal-panel guest-vnc-panel"><div class="panel-heading"><div><div class="eyebrow">GRAPHICAL ACCESS</div><h3>VM display</h3></div><button class="outline-button" type="button" data-guest-vnc-open ${isGuestRunning ? '' : 'disabled'}>Open graphical console</button></div><p class="setting-feedback">Live noVNC display for this VM. Requires Proxmox VM.Console permission and a browser that can load the noVNC client.</p><div id="guest-vnc-area" class="guest-vnc-area" hidden><div class="guest-console-toolbar"><span id="guest-vnc-status">Connecting…</span><button class="mini-action" type="button" data-guest-vnc-close>Close console</button></div><div id="guest-vnc-screen" class="guest-vnc-screen" aria-label="Graphical virtual machine display"></div></div></section>` : '';
    $('#resource-details-content').innerHTML = `<div class="resource-detail-grid">${cells.map(([label,value]) => `<div class="resource-detail-cell"><small>${escapeHtml(label)}</small><strong>${escapeHtml(value)}</strong></div>`).join('')}</div>${nicMarkup}${guestFirewallMarkup}${terminalMarkup}${vncMarkup}<section class="guest-performance-panel"><div class="panel-heading"><div><div class="eyebrow">GUEST PERFORMANCE HISTORY</div><h3>CPU & memory</h3></div><div class="segmented performance-ranges" role="group" aria-label="Guest performance timeframe">${[['hour','1h'],['day','24h'],['week','7d'],['month','30d'],['year','1y']].map(([value,label]) => `<button type="button" data-guest-timeframe="${value}" class="${value === 'hour' ? 'selected' : ''}">${label}</button>`).join('')}</div></div><div class="performance-legend"><span><i class="legend-cpu"></i>CPU</span><span><i class="legend-memory"></i>Memory</span><small id="guest-rrd-updated">Loading history…</small></div><div id="guest-rrd-chart" class="performance-chart"><div class="empty-state">Loading guest performance history…</div></div><div id="guest-rrd-summary" class="performance-summary"></div><p class="setting-feedback">Historical averages reported by Proxmox RRD. Short peaks may be hidden by averaging; history may be unavailable when the API token lacks VM.Audit permission.</p></section><div class="panel-heading"><div><div class="eyebrow">RECOVERY POINTS</div><h3>Snapshots · ${snapshots.length}</h3></div></div><div class="snapshot-list">${snapshots.length ? snapshots.map(snap => `<div class="snapshot-line"><div><strong>${escapeHtml(snap.name || 'Unnamed snapshot')}</strong><small>${snap.snaptime ? new Date(Number(snap.snaptime)*1000).toLocaleString() : 'Time unavailable'}${snap.description ? ` · ${escapeHtml(snap.description)}` : ''}</small></div><button class="mini-action" data-rollback-snapshot="${escapeHtml(snap.name || '')}" ${canRollback ? '' : 'disabled'}>Rollback</button></div>`).join('') : '<div class="empty-state">No snapshots reported for this guest.</div>'}</div><p class="setting-feedback">Rolling back a snapshot replaces the guest’s current state with that recovery point. Take a fresh backup first. ${canRollback ? 'Rollback is enabled in the server configuration.' : 'Rollback is currently disabled by the server configuration.'}</p><div class="clone-workflow"><div class="eyebrow">PROVISIONING</div><h3>Clone this guest</h3><p class="setting-feedback">Creates a full, independent copy. The clone will use additional storage and VM resources.</p><form id="clone-form" class="ops-form"><label>New VM / CT ID<input id="clone-newid" type="number" min="100" max="999999999" step="1" placeholder="204" required></label><label>New name<input id="clone-newname" maxlength="63" pattern="[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?" placeholder="nas-fileserver-copy" required></label><button class="primary-button" type="submit">Create full clone <span>→</span></button></form></div>`;
    $('#resource-details-content').dataset.resource = key;
    $('#resource-details-content').dataset.node = item.node;
    $('#resource-details-content').dataset.type = item.type;
    $('#resource-details-content').dataset.vmid = String(item.vmid);
    loadGuestRrd(item, 'hour', true);
  } catch (error) { $('#resource-details-content').innerHTML = `<div class="empty-state">${escapeHtml(error.message)}</div>`; }
}
function guestRrdPolyline(samples, field) {
  const valid = samples.filter(sample => sample[field] !== null && sample[field] !== undefined && Number.isFinite(Number(sample[field])));
  if (valid.length < 2) return '';
  return valid.map((sample, index) => `${42 + (index / (valid.length - 1)) * 700},${172 - clampPercent(Number(sample[field])) * 1.42}`).join(' ');
}
function renderGuestRrd() {
  const panel = $('#guest-rrd-chart');
  if (!panel) return;
  const data = state.guestRrd;
  $$('#resource-details-content [data-guest-timeframe]').forEach(button => button.classList.toggle('selected', button.dataset.guestTimeframe === data.timeframe));
  if (data.error) {
    panel.innerHTML = `<div class="empty-state">${escapeHtml(data.error)}</div>`;
    $('#guest-rrd-updated').textContent = 'History unavailable';
    $('#guest-rrd-summary').innerHTML = '';
    return;
  }
  const samples = data.samples || [];
  if (!samples.length) {
    panel.innerHTML = data.fetchedAt ? '<div class="empty-state">Proxmox did not return samples for this guest and timeframe.</div>' : '<div class="empty-state">Loading guest performance history…</div>';
    $('#guest-rrd-updated').textContent = data.fetchedAt ? 'No history returned' : 'Loading…';
    $('#guest-rrd-summary').innerHTML = '';
    return;
  }
  const cpu = samples.filter(point => point.cpuPercent !== null && point.cpuPercent !== undefined && Number.isFinite(Number(point.cpuPercent))).map(point => Number(point.cpuPercent));
  const memory = samples.filter(point => point.memoryPercent !== null && point.memoryPercent !== undefined && Number.isFinite(Number(point.memoryPercent))).map(point => Number(point.memoryPercent));
  const lineCpu = guestRrdPolyline(samples, 'cpuPercent');
  const lineMemory = guestRrdPolyline(samples, 'memoryPercent');
  const first = new Date(samples[0].time).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  const last = new Date(samples.at(-1).time).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  panel.innerHTML = `<svg class="rrd-svg" viewBox="0 0 760 210" role="img" aria-label="Guest CPU and memory history"><g class="rrd-grid">${[30,101,172].map((y,index)=>`<line x1="42" y1="${y}" x2="742" y2="${y}"/><text x="33" y="${y+3}" text-anchor="end">${100-index*50}%</text>`).join('')}</g>${lineCpu ? `<polyline class="rrd-line rrd-cpu" points="${lineCpu}"/>` : ''}${lineMemory ? `<polyline class="rrd-line rrd-memory" points="${lineMemory}"/>` : ''}<text class="rrd-axis-label" x="42" y="198">${escapeHtml(first)}</text><text class="rrd-axis-label" x="742" y="198" text-anchor="end">${escapeHtml(last)}</text></svg>`;
  const avg = values => values.length ? `${(values.reduce((sum,value)=>sum+value,0)/values.length).toFixed(1)}%` : '—';
  $('#guest-rrd-summary').innerHTML = `<span>CPU average <strong>${avg(cpu)}</strong></span><span>CPU peak <strong>${cpu.length ? `${Math.max(...cpu).toFixed(1)}%` : '—'}</strong></span><span>Memory average <strong>${avg(memory)}</strong></span><span>Memory peak <strong>${memory.length ? `${Math.max(...memory).toFixed(1)}%` : '—'}</strong></span>`;
  $('#guest-rrd-updated').textContent = `${samples.length} points · ${formatClock(data.fetchedAt)}`;
}
async function loadGuestRrd(item, timeframe = state.guestRrd.timeframe || 'hour', force = false) {
  const targetKey = `${item.node}/${item.type}/${item.vmid}|${timeframe}`;
  if (!force && state.guestRrd.key === targetKey && Date.now() - state.guestRrd.fetchedAt < 60000) { renderGuestRrd(); return; }
  state.guestRrd = { key: targetKey, timeframe, samples: [], fetchedAt: 0, error: '' };
  renderGuestRrd();
  try {
    const data = await api(`/api/resources/${encodeURIComponent(item.node)}/${item.type}/${item.vmid}/rrd?timeframe=${encodeURIComponent(timeframe)}`);
    if (state.guestRrd.key !== targetKey || $('#resource-details-modal').hidden) return;
    state.guestRrd = { key: targetKey, timeframe, samples: data.samples || [], fetchedAt: Date.now(), error: '' };
  } catch (error) {
    if (state.guestRrd.key !== targetKey || $('#resource-details-modal').hidden) return;
    state.guestRrd = { key: targetKey, timeframe, samples: [], fetchedAt: Date.now(), error: error.message };
  }
  renderGuestRrd();
}

async function closeGuestVnc(showMessage = true) {
  const connection = guestVncConnection;
  guestVncConnection = null;
  if (connection?.rfb) { try { connection.rfb.disconnect(); } catch { /* already disconnected */ } }
  const area = $('#guest-vnc-area');
  const screen = $('#guest-vnc-screen');
  if (screen) screen.replaceChildren();
  if (area) area.hidden = true;
  if (showMessage && connection) showToast('Graphical VM console closed.');
}

async function openGuestVnc() {
  if (guestVncConnection) await closeGuestVnc(false);
  const content = $('#resource-details-content');
  const node = content.dataset.node, vmid = Number(content.dataset.vmid);
  if (content.dataset.type !== 'qemu' || !node || !Number.isInteger(vmid)) return;
  const area = $('#guest-vnc-area'), status = $('#guest-vnc-status'), button = $('[data-guest-vnc-open]', content);
  if (!area || !status) return;
  area.hidden = false;
  if (button) button.disabled = true;
  status.textContent = 'Opening Proxmox graphical proxy…';
  try {
    const { default: RFB } = await import('https://cdn.jsdelivr.net/npm/@novnc/novnc@1.6.0/core/rfb.js');
    const session = await api(`/api/resources/${encodeURIComponent(node)}/qemu/${vmid}/vnc-console`, { method: 'POST', body: JSON.stringify({}) });
    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const rfb = new RFB($('#guest-vnc-screen'), `${protocol}//${location.host}${session.wsPath}`, { credentials: { password: session.password } });
    rfb.scaleViewport = true;
    rfb.resizeSession = true;
    rfb.showDotCursor = true;
    guestVncConnection = { rfb, node, vmid };
    rfb.addEventListener('connect', () => { if (guestVncConnection?.rfb === rfb) status.textContent = 'Connected · graphical VM display'; });
    rfb.addEventListener('disconnect', event => { if (guestVncConnection?.rfb === rfb) { status.textContent = event.detail?.clean ? 'Disconnected' : 'Connection lost'; guestVncConnection = null; } });
    rfb.addEventListener('credentialsrequired', () => { status.textContent = 'Proxmox requested console credentials again.'; });
    status.textContent = 'Connecting to VM display…';
  } catch (error) {
    status.textContent = error.message || 'Could not open graphical console.';
    showToast(status.textContent, 'error');
  } finally { if (button) button.disabled = false; }
}

function terminalCleanText(value) {
  return String(value)
    .replace(/\x1b\][^\x07]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b[()][0-2A-B]/g, '')
    .replace(/\x1b./g, '')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '')
    .replace(/\r/g, '\n');
}
function appendGuestTerminalOutput(value) {
  const output = $('#guest-console-output');
  if (!output) return;
  output.textContent += terminalCleanText(value);
  if (output.textContent.length > 50000) output.textContent = output.textContent.slice(-40000);
  output.scrollTop = output.scrollHeight;
}
function sendGuestTerminalText(value) {
  const connection = guestTerminalConnection;
  if (!connection || connection.socket.readyState !== WebSocket.OPEN) throw new Error('Guest terminal is not connected.');
  const payload = new TextEncoder().encode(value);
  const frame = new TextEncoder().encode(`0:${payload.length}:${value}`);
  connection.socket.send(frame);
}
function resizeGuestTerminal() {
  const connection = guestTerminalConnection;
  if (!connection || connection.socket.readyState !== WebSocket.OPEN) return;
  if (connection.terminal) {
    try { connection.fitAddon?.fit(); } catch { /* The terminal may be hidden during a layout transition. */ }
    const cols = Math.max(20, Math.min(240, connection.terminal.cols || 80));
    const rows = Math.max(5, Math.min(100, connection.terminal.rows || 24));
    connection.socket.send(new TextEncoder().encode(`1:${cols}:${rows}:`));
    return;
  }
  const output = $('#guest-console-output');
  if (!output) return;
  const cols = Math.max(40, Math.min(180, Math.floor(output.clientWidth / 8)));
  const rows = Math.max(8, Math.min(60, Math.floor(output.clientHeight / 17)));
  connection.socket.send(new TextEncoder().encode(`1:${cols}:${rows}:`));
}
function closeGuestTerminal(showMessage = true) {
  const connection = guestTerminalConnection;
  guestTerminalConnection = null;
  if (connection?.heartbeat) clearInterval(connection.heartbeat);
  if (connection?.resizeObserver) connection.resizeObserver.disconnect();
  if (connection?.terminal) connection.terminal.dispose();
  if (connection?.socket && connection.socket.readyState < WebSocket.CLOSING) connection.socket.close(1000, 'User closed terminal');
  const area = $('#guest-console-area');
  if (area) area.hidden = true;
  if (showMessage) showToast('Guest terminal closed.');
}
function createGuestTerminalRenderer() {
  const host = $('#guest-console-terminal');
  const fallback = $('#guest-console-output');
  const form = $('#guest-console-form');
  const TerminalCtor = window.Terminal;
  const FitAddonCtor = window.FitAddon?.FitAddon;
  if (!host || typeof TerminalCtor !== 'function' || typeof FitAddonCtor !== 'function') {
    if (host) host.hidden = true;
    if (fallback) fallback.hidden = false;
    if (form) form.hidden = false;
    return null;
  }
  if (fallback) fallback.hidden = true;
  if (form) form.hidden = true;
  host.hidden = false;
  host.replaceChildren();
  const terminal = new TerminalCtor({
    cursorBlink: true,
    convertEol: false,
    scrollback: 5000,
    allowProposedApi: false,
    fontFamily: 'DM Mono, ui-monospace, SFMono-Regular, Consolas, monospace',
    fontSize: window.matchMedia('(max-width: 640px)').matches ? 11 : 12,
    lineHeight: 1.25,
    theme: { background: '#070c12', foreground: '#d4e2ef', cursor: '#69d8e8', selectionBackground: '#28516c' },
  });
  const fitAddon = new FitAddonCtor();
  terminal.loadAddon(fitAddon);
  terminal.open(host);
  requestAnimationFrame(() => { try { fitAddon.fit(); terminal.focus(); } catch { /* Host may not be laid out yet. */ } });
  return { terminal, fitAddon };
}
async function openGuestTerminal() {
  const content = $('#resource-details-content');
  const { node, type, vmid } = content.dataset;
  if (!node || !['qemu', 'lxc'].includes(type) || !/^\d+$/.test(vmid || '')) return;
  const area = $('#guest-console-area');
  const status = $('#guest-console-status');
  const button = $('[data-guest-console-open]', content);
  if (button) button.disabled = true;
  if (area) area.hidden = false;
  if (status) status.textContent = 'Requesting a short-lived Proxmox terminal…';
  $('#guest-console-output').textContent = '';
  const renderer = createGuestTerminalRenderer();
  try {
    const serial = $('#guest-console-serial')?.value || '';
    const session = await api(`/api/resources/${encodeURIComponent(node)}/${type}/${vmid}/console`, { method: 'POST', body: JSON.stringify(serial ? { serial } : {}) });
    if ($('#resource-details-modal').hidden || content.dataset.vmid !== vmid) { renderer?.terminal.dispose(); return; }
    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const socket = new WebSocket(`${protocol}//${location.host}${session.wsPath}`, 'binary');
    socket.binaryType = 'arraybuffer';
    guestTerminalConnection = { socket, node, type, vmid, heartbeat: null, history: [], historyIndex: 0, decoder: new TextDecoder(), terminal: renderer?.terminal || null, fitAddon: renderer?.fitAddon || null, resizeObserver: null };
    const connection = guestTerminalConnection;
    if (connection.terminal) {
      connection.terminal.onData(data => { if (guestTerminalConnection === connection) { try { sendGuestTerminalText(data); } catch (error) { if (status) status.textContent = error.message; } } });
      connection.terminal.onResize(({ cols, rows }) => {
        if (guestTerminalConnection === connection && socket.readyState === WebSocket.OPEN) socket.send(new TextEncoder().encode(`1:${Math.max(20, Math.min(240, cols))}:${Math.max(5, Math.min(100, rows))}:`));
      });
      if (typeof ResizeObserver === 'function') {
        connection.resizeObserver = new ResizeObserver(() => {
          if (guestTerminalConnection !== connection) return;
          try { connection.fitAddon.fit(); } catch { /* Ignore transient hidden layout. */ }
        });
        connection.resizeObserver.observe($('#guest-console-terminal'));
      }
    }
    socket.onopen = () => {
      if (guestTerminalConnection !== connection) return;
      if (status) status.textContent = `Connected · ${type.toUpperCase()} ${vmid}`;
      if (connection.terminal) {
        try { connection.fitAddon.fit(); connection.terminal.focus(); } catch { /* Terminal will fit on the next resize. */ }
      } else {
        resizeGuestTerminal();
        $('#guest-console-input')?.focus();
      }
      connection.heartbeat = setInterval(() => {
        if (socket.readyState === WebSocket.OPEN) socket.send(new TextEncoder().encode('2'));
      }, 30000);
    };
    socket.onmessage = event => {
      if (guestTerminalConnection !== connection) return;
      const output = event.data instanceof ArrayBuffer ? connection.decoder.decode(event.data, { stream: true }) : typeof event.data === 'string' ? event.data : '';
      if (output) {
        if (connection.terminal) connection.terminal.write(output);
        else appendGuestTerminalOutput(output);
      }
    };
    socket.onerror = () => {
      if (status) status.textContent = 'Connection error · check VM.Console permission and Proxmox support';
    };
    socket.onclose = event => {
      if (guestTerminalConnection !== connection) return;
      const remainingText = connection.decoder.decode();
      if (remainingText) {
        if (connection.terminal) connection.terminal.write(remainingText);
        else appendGuestTerminalOutput(remainingText);
      }
      if (connection.heartbeat) clearInterval(connection.heartbeat);
      if (connection.resizeObserver) connection.resizeObserver.disconnect();
      if (status) status.textContent = event.code === 1000 ? 'Disconnected' : `Disconnected · code ${event.code}`;
      guestTerminalConnection = null;
    };
  } catch (error) {
    renderer?.terminal.dispose();
    if (status) status.textContent = error.message;
    appendGuestTerminalOutput(`\n[${error.message}]\n`);
  } finally {
    if (button) button.disabled = false;
  }
}
function submitGuestTerminalCommand(event) {
  event.preventDefault();
  const input = $('#guest-console-input');
  const command = input?.value ?? '';
  if (!command.trim()) return;
  try {
    sendGuestTerminalText(`${command}\n`);
    if (guestTerminalConnection) {
      guestTerminalConnection.history.push(command);
      guestTerminalConnection.historyIndex = guestTerminalConnection.history.length;
    }
    input.value = '';
    input.focus();
  } catch (error) { showToast(error.message, 'error'); }
}

async function submitClone(event) {
  event.preventDefault();
  const content = $('#resource-details-content');
  const { node, type, vmid } = content.dataset;
  const newVmid = Number($('#clone-newid').value);
  const name = $('#clone-newname').value.trim();
  if (!node || !type || !vmid) return;
  if (!Number.isInteger(newVmid) || newVmid < 100 || newVmid > 999999999 || newVmid === Number(vmid)) { showToast('Choose a valid, different VM/CT ID.', 'error'); return; }
  if (!/^[a-zA-Z0-9](?:[a-zA-Z0-9-]*[a-zA-Z0-9])?$/.test(name) || name.length > 63) { showToast('Use a valid 1–63 character host name with letters, numbers and internal hyphens.', 'error'); return; }
  const ok = await askConfirm({ title: `Clone guest ${vmid}?`, message: `Create a full clone of guest ${vmid} as ${name} (ID ${newVmid}). This allocates additional disk storage and VM resources.`, confirmLabel: 'Create full clone', tone: 'primary' });
  if (!ok) return;
  const button = $('button[type="submit"]', event.currentTarget);
  button.disabled = true;
  try {
    await api(`/api/resources/${encodeURIComponent(node)}/${type}/${vmid}/clone`, { method: 'POST', body: JSON.stringify({ newVmid, name }) });
    $('#resource-details-modal').hidden = true;
    showToast(state.status?.demo ? 'Demo clone simulated. No guest was created.' : 'Full clone task accepted by Proxmox.');
    await refreshData(true);
  } catch (error) { showToast(error.message, 'error'); }
  finally { button.disabled = false; }
}

async function rollbackSnapshot(snapshot) {
  const content = $('#resource-details-content');
  const { node, type, vmid } = content.dataset;
  if (!node || !type || !vmid) return;
  const phrase = `ROLLBACK ${vmid}`;
  const confirmation = await askConfirm({ title: `Roll back guest ${vmid}?`, message: `Rolling back snapshot “${snapshot}” will replace the current state of guest ${vmid}.`, confirmLabel: 'Roll back', tone: 'danger', expectedText: phrase });
  if (confirmation === null) return;
  try {
    await api(`/api/resources/${encodeURIComponent(node)}/${type}/${vmid}/snapshots/${encodeURIComponent(snapshot)}/rollback`, { method: 'POST', body: JSON.stringify({ confirmation }) });
    showToast(state.status?.demo ? 'Demo rollback simulated; guest state was not changed.' : 'Snapshot rollback task accepted by Proxmox.');
    $('#resource-details-modal').hidden = true;
    await refreshData(true);
    await loadOperations();
  } catch (error) { showToast(error.message, 'error'); }
}

function parseGuestSelection(value) {
  const [type, node, vmid] = String(value || '').split(':');
  if (!['qemu','lxc'].includes(type) || !node || !/^\d+$/.test(vmid || '')) throw new Error('Choose a valid guest first.');
  return { type, node, vmid: Number(vmid) };
}
async function submitSnapshot(event) {
  event.preventDefault();
  try {
    const guest = parseGuestSelection($('#snapshot-resource').value);
    const name = $('#snapshot-name').value.trim();
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,39}$/.test(name)) throw new Error('Use 1–40 letters, numbers, _ or - for the snapshot name.');
    await api(`/api/resources/${encodeURIComponent(guest.node)}/${guest.type}/${guest.vmid}/snapshots`, { method: 'POST', body: JSON.stringify({ name, description: $('#snapshot-description').value.trim() }) });
    showToast(state.status?.demo ? 'Demo snapshot simulated; no change was made to Proxmox.' : 'Snapshot task accepted by Proxmox.');
    $('#snapshot-form').reset(); await loadOperations();
  } catch (error) { showToast(error.message, 'error'); }
}
async function submitBackup(event) {
  event.preventDefault();
  try {
    const guest = parseGuestSelection($('#backup-resource').value);
    const storage = $('#backup-storage').value;
    if (!storage) throw new Error('Choose a backup destination.');
    const mode = $('#backup-mode').value;
    if (mode === 'stop') {
      const stopOk = await askConfirm({ title: `Stop guest ${guest.vmid} for backup?`, message: 'Stop mode will power off the guest before backing it up. Continue?', confirmLabel: 'Use stop mode', tone: 'danger' });
      if (!stopOk) return;
    }
    const backupOk = await askConfirm({ title: `Start backup for guest ${guest.vmid}?`, message: `Back up guest ${guest.vmid} to ${storage} using ${mode} mode.`, confirmLabel: 'Start backup', tone: 'primary' });
    if (!backupOk) return;
    await api(`/api/nodes/${encodeURIComponent(guest.node)}/backup`, { method: 'POST', body: JSON.stringify({ vmid: guest.vmid, storage, mode, compress: 'zstd' }) });
    showToast(state.status?.demo ? 'Demo backup simulated; no change was made to Proxmox.' : 'Backup task accepted by Proxmox.');
    await loadOperations();
  } catch (error) { showToast(error.message, 'error'); }
}

async function loadProvisioning() {
  const nodes = (state.overview?.nodes || []).map(node => node.node).filter(Boolean);
  const nodeSelect = $('#create-node');
  if (!nodeSelect) return;
  if (!nodes.length) {
    $('#provisioning-feedback').textContent = 'No Proxmox node is available. Connect to Proxmox and refresh.';
    return;
  }
  const current = nodeSelect.value;
  nodeSelect.innerHTML = nodes.map(node => `<option value="${escapeHtml(node)}">${escapeHtml(node)}</option>`).join('');
  if (nodes.includes(current)) nodeSelect.value = current;
  await loadProvisioningCatalog(nodeSelect.value);
}
async function loadProvisioningCatalog(node) {
  if (!node || state.provisioningLoading) return;
  state.provisioningLoading = true;
  $('#provisioning-feedback').textContent = 'Loading node storage, bridges and install media…';
  try {
    state.provisioningCatalog = await api(`/api/nodes/${encodeURIComponent(node)}/provisioning`);
    const catalog = state.provisioningCatalog;
    $('#create-vmid').value = catalog.nextVmid || 100;
    const type = $('#create-type').value;
    populateProvisioningChoices(type);
    $('#provisioning-feedback').textContent = `${catalog.usedIds?.length || 0} guest IDs detected · ${catalog.storages?.length || 0} storage pools · ${catalog.bridges?.length || 0} network bridges. New guests are created stopped and do not auto-start.`;
    renderProvisioningCapacity();
  } catch (error) {
    state.provisioningCatalog = null;
    ['create-storage', 'create-bridge', 'create-iso', 'create-template'].forEach(id => { const el = $(`#${id}`); if (el) el.innerHTML = '<option value="">Unavailable</option>'; });
    $('#provisioning-feedback').textContent = error.message;
    renderProvisioningCapacity();
  } finally { state.provisioningLoading = false; }
}
function renderProvisioningCapacity() {
  const catalog = state.provisioningCatalog;
  const capacity = catalog?.capacity;
  const targetStorage = (catalog?.storages || []).find(item => item.storage === $('#create-storage').value);
  const cores = Math.max(0, Number($('#create-cores').value) || 0);
  const memoryBytes = Math.max(0, Number($('#create-memory').value) || 0) * 1024 ** 2;
  const diskBytes = Math.max(0, Number($('#create-disk').value) || 0) * 1024 ** 3;
  if (!capacity) {
    $('#provisioning-capacity-metrics').innerHTML = '<div><small>HOST RAM FREE</small><strong>Unavailable</strong><span>Node status permission may be missing</span></div><div><small>GUEST RAM COMMITMENTS</small><strong>Unavailable</strong><span>Refresh after connecting</span></div><div><small>VCPU COMMITMENTS</small><strong>Unavailable</strong><span>Refresh after connecting</span></div><div><small>STORAGE AFTER DISK</small><strong>Unavailable</strong><span>Select a compatible pool</span></div>';
    $('#provisioning-capacity-notes').textContent = catalog?.capacityError ? `Node capacity could not be read: ${catalog.capacityError}` : 'Connect to Proxmox and load the provisioning inventory to calculate capacity.';
    return;
  }
  const memoryFreeAfter = capacity.memoryFreeBytes == null ? null : capacity.memoryFreeBytes - memoryBytes;
  const committedMemoryAfter = capacity.memoryTotalBytes == null ? null : capacity.allocatedMemoryBytes + memoryBytes;
  const cpuAfter = capacity.allocatedVcpu + cores;
  const storageFreeAfter = targetStorage ? targetStorage.avail - diskBytes : null;
  const memoryLabel = capacity.memoryFreeBytes == null ? 'Unavailable' : `${bytes(capacity.memoryFreeBytes)} now`;
  const memoryAfterLabel = memoryFreeAfter == null ? 'Not measured' : `${memoryFreeAfter < 0 ? '−' : ''}${bytes(Math.abs(memoryFreeAfter))} after request`;
  const configuredMemoryLabel = capacity.memoryTotalBytes == null ? `${bytes(committedMemoryAfter)} committed` : `${bytes(committedMemoryAfter)} / ${bytes(capacity.memoryTotalBytes)}`;
  const cpuLabel = capacity.cpuThreads == null ? `${capacity.allocatedVcpu} + ${cores} vCPU` : `${cpuAfter} / ${capacity.cpuThreads} threads`;
  const storageLabel = storageFreeAfter == null ? 'Select storage' : `${storageFreeAfter < 0 ? '−' : ''}${bytes(Math.abs(storageFreeAfter))} free after`;
  $('#provisioning-capacity-metrics').innerHTML = `
    <div><small>HOST RAM FREE</small><strong>${escapeHtml(memoryLabel)}</strong><span>${escapeHtml(memoryAfterLabel)}</span></div>
    <div><small>GUEST RAM COMMITMENTS</small><strong>${escapeHtml(configuredMemoryLabel)}</strong><span>${bytes(capacity.allocatedMemoryBytes)} already configured · includes stopped guests</span></div>
    <div><small>VCPU COMMITMENTS</small><strong>${escapeHtml(cpuLabel)}</strong><span>${capacity.allocatedVcpu} configured + ${cores} requested</span></div>
    <div><small>STORAGE AFTER DISK</small><strong>${escapeHtml(storageLabel)}</strong><span>${targetStorage ? `${escapeHtml(targetStorage.storage)} · ${bytes(targetStorage.avail)} currently free` : 'Choose compatible storage'}</span></div>`;
  const notes = [];
  if (memoryFreeAfter != null && memoryFreeAfter < 0) notes.push('Requested RAM is greater than the host memory currently free.');
  if (committedMemoryAfter != null && capacity.memoryTotalBytes != null && committedMemoryAfter > capacity.memoryTotalBytes) notes.push('Configured guest RAM plus this request exceeds physical RAM.');
  if (capacity.cpuThreads != null && cpuAfter > capacity.cpuThreads) notes.push('Configured vCPU count will exceed physical threads; CPU overcommit is possible but may reduce performance.');
  if (storageFreeAfter != null && storageFreeAfter < 0) notes.push('The selected disk size exceeds the storage pool’s reported free space.');
  if (!notes.length) notes.push('No obvious capacity conflict detected from the current inventory. Proxmox will still perform the authoritative checks.');
  $('#provisioning-capacity-notes').textContent = `${notes.join(' ')} ${capacity.note || ''}`;
}
function populateProvisioningChoices(type) {
  const catalog = state.provisioningCatalog;
  if (!catalog) return;
  const content = type === 'qemu' ? 'images' : 'rootdir';
  const storages = (catalog.storages || []).filter(item => item.active && (item.content || []).includes(content));
  $('#create-storage').innerHTML = storages.length ? storages.map(item => `<option value="${escapeHtml(item.storage)}">${escapeHtml(item.storage)} · ${bytes(item.avail)} free</option>`).join('') : '<option value="">No compatible storage</option>';
  $('#create-bridge').innerHTML = (catalog.bridges || []).length ? catalog.bridges.map(bridge => `<option value="${escapeHtml(bridge)}">${escapeHtml(bridge)}</option>`).join('') : '<option value="">No bridge found</option>';
  const volumes = type === 'qemu' ? (catalog.isoVolumes || []) : (catalog.templates || []);
  const select = type === 'qemu' ? $('#create-iso') : $('#create-template');
  select.innerHTML = volumes.length ? volumes.map(item => `<option value="${escapeHtml(item.volid)}">${escapeHtml(item.name || item.volid)}</option>`).join('') : '<option value="">No installation media found</option>';
  const qemu = type === 'qemu';
  $$('[data-type-only="qemu"]').forEach(el => { el.hidden = !qemu; });
  $$('[data-type-only="lxc"]').forEach(el => { el.hidden = qemu; });
  $('#create-memory').min = qemu ? '512' : '128';
  $('#create-memory').value = qemu ? '2048' : '1024';
  $('#create-disk').min = qemu ? '8' : '2';
  $('#create-disk').value = qemu ? '32' : '8';
  renderProvisioningCapacity();
}
async function submitGuestCreate(event) {
  event.preventDefault();
  const catalog = state.provisioningCatalog;
  const type = $('#create-type').value;
  if (!catalog) return showToast('Load a Proxmox provisioning catalog first.', 'error');
  const input = {
    type, vmid: Number($('#create-vmid').value), name: $('#create-name').value.trim(),
    cores: Number($('#create-cores').value), memory: Number($('#create-memory').value),
    diskGb: Number($('#create-disk').value), storage: $('#create-storage').value, bridge: $('#create-bridge').value,
  };
  if (type === 'qemu') { input.iso = $('#create-iso').value; input.ostype = $('#create-ostype').value; }
  else { input.template = $('#create-template').value; input.swap = Number($('#create-swap').value); input.sshPublicKeys = $('#create-ssh-keys').value.trim(); input.rootPassword = $('#create-root-password').value; }
  if (catalog.usedIds?.includes(input.vmid)) return showToast(`Guest ID ${input.vmid} is already in use.`, 'error');
  const ok = await askConfirm({ title: `Create ${type === 'qemu' ? 'VM' : 'LXC'} ${input.name}?`, message: `ID ${input.vmid} on ${catalog.node}\n${input.cores} CPU · ${input.memory} MB RAM · ${input.diskGb} GB disk · ${input.storage} · ${input.bridge}\n\nThe new guest will be created stopped. This allocates storage and system resources.`, confirmLabel: `Create ${type === 'qemu' ? 'VM' : 'LXC'}`, tone: 'primary' });
  if (!ok) return;
  const button = $('button[type="submit"]', event.currentTarget);
  button.disabled = true;
  try {
    const result = await api(`/api/nodes/${encodeURIComponent(catalog.node)}/guests`, { method: 'POST', body: JSON.stringify(input) });
    showToast(result.demo ? 'Demo only: guest creation was simulated.' : `Creation task accepted for ${input.name} (${input.vmid}).`);
    $('#guest-create-form').reset();
    await refreshData(true);
    await loadProvisioningCatalog(catalog.node);
  } catch (error) { showToast(error.message, 'error'); $('#provisioning-feedback').textContent = error.message; }
  finally { button.disabled = false; }
}

function renderSettings() {
  const s = state.status || {};
  $('#setting-mode').textContent = s.demo ? 'Demo / preview' : 'Live';
  $('#setting-endpoint').textContent = s.demo ? 'Not connected' : (s.host || 'Configured');
  $('#setting-token').textContent = s.demo ? 'Not configured' : (s.pveConfigured ? 'Configured · secret hidden' : 'Missing');
  $('#setting-connected').textContent = s.demo ? 'Preview only' : state.overview?.connected ? 'Connected' : state.overview?.connected === false ? 'Unavailable' : 'Checking';
  $('#settings-connection-status').textContent = s.demo ? 'Preview mode' : state.overview?.connected ? 'Connected' : 'Live mode';
  $('#settings-connection-status').style.color = s.demo ? 'var(--amber)' : 'var(--green)';
  $('#connection-feedback').textContent = s.demo ? 'Preview mode is active. Set APP_MODE=live in your server environment to connect to Proxmox.' : 'Credentials are loaded by the backend from its protected environment.';
  const gameUrl = s.gameManagerUrl || '';
  const gameStatus = $('#game-manager-status');
  if (gameStatus) gameStatus.textContent = gameUrl ? 'Ready to open' : 'URL not configured';
  const launch = $('#launch-game-manager');
  if (launch) launch.disabled = !gameUrl;
  const shortcut = $('#game-manager-shortcut');
  if (shortcut) shortcut.title = gameUrl ? 'Open your Game Manager' : 'Set GAME_MANAGER_URL in the NEXUS environment';
}
function renderAll() {
  if (!state.overview) return;
  renderConnection();
  renderMetrics();
  renderNodeHealth();
  renderPerformanceHistory();
  renderOverviewResources();
  renderCompute();
  renderStorageList();
  renderActivity();
  renderSettings();
  $('#updated-at').textContent = formatClock(state.overview.fetchedAt);
}
async function refreshData(silent = false) {
  if (state.loading) return;
  state.loading = true;
  $('#refresh-button').style.opacity = '.45';
  try {
    state.overview = await api('/api/overview');
    renderAll();
    await loadPerformanceHistory(state.rrd.timeframe || 'hour');
    if (!silent) showToast('Homelab data refreshed.');
  } catch (error) {
    if (state.overview) {
      state.overview.connected = false;
      renderConnection();
    }
    if (!silent) showToast(error.message, 'error');
  } finally {
    state.loading = false;
    $('#refresh-button').style.opacity = '1';
  }
}
let confirmDialog = null;
function resetConfirmModal() {
  if (confirmDialog) {
    const { resolve, expectedText } = confirmDialog;
    confirmDialog = null;
    resolve(expectedText ? null : false);
  }
  const wrap = $('#confirm-input-wrap');
  const input = $('#confirm-input');
  const button = $('#confirm-action');
  wrap.hidden = true;
  input.value = '';
  input.classList.remove('is-match');
  button.disabled = false;
  delete button.dataset.tone;
}
function closeConfirmModal(accepted = false) {
  const modal = $('#confirm-modal');
  if (confirmDialog) {
    const { resolve, expectedText } = confirmDialog;
    const value = $('#confirm-input').value.trim();
    if (accepted && expectedText && value !== expectedText) return;
    confirmDialog = null;
    modal.hidden = true;
    $('#confirm-input-wrap').hidden = true;
    $('#confirm-input').value = '';
    $('#confirm-input').classList.remove('is-match');
    $('#confirm-action').disabled = false;
    resolve(expectedText ? (accepted ? value : null) : Boolean(accepted));
    return;
  }
  modal.hidden = true;
  state.pendingAction = null;
}
function askConfirm({ title, message, confirmLabel = 'Confirm', cancelLabel = 'Cancel', tone = 'danger', expectedText = '' }) {
  resetConfirmModal();
  state.pendingAction = null;
  $('#confirm-title').textContent = title;
  $('#confirm-message').textContent = message;
  $('#confirm-action').textContent = confirmLabel;
  $('#cancel-action').textContent = cancelLabel;
  $('#confirm-action').dataset.tone = tone;
  const wrap = $('#confirm-input-wrap');
  const input = $('#confirm-input');
  const button = $('#confirm-action');
  if (expectedText) {
    $('#confirm-input-label').textContent = `Type ${expectedText} to confirm`;
    input.placeholder = expectedText;
    input.value = '';
    input.classList.remove('is-match');
    wrap.hidden = false;
    button.disabled = true;
  } else {
    wrap.hidden = true;
    button.disabled = false;
  }
  $('#confirm-modal').hidden = false;
  setTimeout(() => (expectedText ? input : button).focus(), 0);
  return new Promise(resolve => {
    confirmDialog = { resolve, expectedText };
  });
}
function showConfirm({ node, type, vmid, action, name }) {
  resetConfirmModal();
  state.pendingAction = { node, type, vmid, action };
  const words = { start: 'start', shutdown: 'gracefully shut down', reboot: 'reboot' };
  $('#confirm-title').textContent = `${action[0].toUpperCase()}${action.slice(1)} ${name}?`;
  $('#confirm-message').textContent = `This will ${words[action] || action} ${name} (ID ${vmid}) on node ${node}. The request will be sent to Proxmox.`;
  $('#cancel-action').textContent = 'Cancel';
  $('#confirm-modal').hidden = false;
  $('#confirm-action').textContent = action === 'start' ? 'Start' : action === 'reboot' ? 'Reboot' : 'Shut down';
  $('#confirm-action').dataset.tone = action;
}
async function executePendingAction() {
  if (confirmDialog) return closeConfirmModal(true);
  if (!state.pendingAction) return;
  const item = state.pendingAction;
  const button = $('#confirm-action');
  button.disabled = true;
  try {
    if (item.kind === 'docker') {
      await api(`/api/docker/containers/${encodeURIComponent(item.id)}/${item.action}`, { method: 'POST', body: '{}' });
      $('#confirm-modal').hidden = true;
      state.pendingAction = null;
      showToast(state.status?.demo ? 'Demo Docker action simulated. No container was changed.' : `Docker container ${item.action} request accepted.`);
      await loadDocker(true);
      return;
    }
    await api(`/api/resources/${encodeURIComponent(item.node)}/${item.type}/${item.vmid}/${item.action}`, { method: 'POST', body: '{}' });
    $('#confirm-modal').hidden = true;
    state.pendingAction = null;
    showToast(state.status?.demo ? 'Demo action simulated. No Proxmox command was sent.' : 'Power action accepted by Proxmox.');
    await refreshData(true);
  } catch (error) {
    showToast(error.message, 'error');
  } finally { button.disabled = false; }
}
function resourceFromKey(key) {
  const [type, id] = String(key || '').split(':');
  return computeResources().find(item => item.type === type && String(item.vmid) === id);
}
function onActionClick(button) {
  const item = resourceFromKey(button.dataset.resource);
  if (!item) return;
  showConfirm({ node: item.node, type: item.type, vmid: item.vmid, action: button.dataset.action, name: item.name || `${item.type.toUpperCase()} ${item.vmid}` });
}

async function boot() {
  try {
    const health = await api('/api/health');
    if (health?.version) {
      const footVer = $('.sidebar-foot span');
      if (footVer) footVer.textContent = `v${health.version}`;
      const loginVer = $('#login-version');
      if (loginVer) loginVer.textContent = `v${health.version}`;
    }
    state.status = await api('/api/status');
    hideLogin();
    await refreshData(true);
    updateSetupGuide();
    api('/api/automation?hours=24').then(data => { state.automation = data; updateSetupGuide(); }).catch(() => {});
    const hashView = window.location.hash.slice(1);
    if (['overview', 'compute', 'docker', 'storage', 'activity', 'operations', 'services', 'settings'].includes(hashView)) setView(hashView);
  } catch (error) {
    if (!$('#login-screen').hidden) return;
    showToast(error.message, 'error');
  }
}

const OPS_TAB_GUIDES = {
  backups: 'Take a snapshot before updating a guest, run a manual backup, or restore an archive into a new guest ID.',
  automation: 'Pick a 1-tap preset to fill out a nightly or weekly backup schedule, plan maintenance windows, or review threshold alerts.',
  system: 'Read-only health view of your cluster, network interfaces, physical disks, services, updates, firewall, and SDN.',
  pbs: 'Optional Proxmox Backup Server monitoring and guarded snapshot restore (only needed if you run a separate PBS host).',
  audit: 'History of every action requested through NEXUS, including timestamps and outcomes.',
  all: 'Showing every Operations section on one page. Switch to a tab above to keep it simple.',
};
const DOCKER_TAB_GUIDES = {
  containers: 'Start, stop, restart, inspect settings, or view recent logs for any container in CT 101.',
  stacks: 'Manage Compose projects, view update history, and browse cached Docker images.',
  updates: 'Read-only housekeeping report and registry digest check (never pulls or deletes automatically).',
  all: 'Showing every Docker section on one page. Switch to a tab above to keep it simple.',
};
function setOpsTab(tab = 'backups') {
  const chosen = OPS_TAB_GUIDES[tab] ? tab : 'backups';
  $$('[data-ops-tab]').forEach(btn => {
    const active = btn.dataset.opsTab === chosen;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  $$('[data-ops-panel]').forEach(panel => {
    panel.hidden = chosen !== 'all' && panel.dataset.opsPanel !== chosen;
  });
  const guide = $('#ops-tab-guide');
  if (guide) guide.textContent = OPS_TAB_GUIDES[chosen];
}
function setDockerTab(tab = 'containers') {
  const chosen = DOCKER_TAB_GUIDES[tab] ? tab : 'containers';
  $$('[data-docker-tab]').forEach(btn => {
    const active = btn.dataset.dockerTab === chosen;
    btn.classList.toggle('active', active);
    btn.setAttribute('aria-selected', String(active));
  });
  $$('[data-docker-panel]').forEach(panel => {
    panel.hidden = chosen !== 'all' && panel.dataset.dockerPanel !== chosen;
  });
  const guide = $('#docker-tab-guide');
  if (guide) guide.textContent = DOCKER_TAB_GUIDES[chosen];
}
function updateSetupGuide() {
  const card = $('#setup-guide-card');
  if (!card) return;
  const pveOk = Boolean(state.overview?.connected && (state.status?.demo || state.status?.pveConfigured));
  const guestsCount = computeResources().length;
  const guestsOk = guestsCount > 0;
  const dockerOk = Boolean(state.status?.dockerConfigured);
  const policyCount = state.automation?.policies?.length || 0;
  const backupOk = policyCount > 0;
  const setStep = (key, ok, warn, text) => {
    const dot = $(`#guide-dot-${key}`);
    const label = $(`#guide-text-${key}`);
    if (dot) { dot.classList.toggle('ok', ok); dot.classList.toggle('warn', !ok && warn); }
    if (label) label.textContent = text;
  };
  setStep('pve', pveOk, !pveOk, pveOk ? (state.status?.demo ? 'Demo preview active' : `Connected (${state.status?.host || 'Proxmox'})`) : 'Open Settings to test connection');
  setStep('guests', guestsOk, pveOk && !guestsOk, guestsOk ? `${guestsCount} guest${guestsCount === 1 ? '' : 's'} discovered` : 'No VMs/LXCs visible yet');
  setStep('docker', dockerOk, false, dockerOk ? 'Docker socket connected' : 'Optional — disabled by default');
  setStep('backup', backupOk, false, backupOk ? `${policyCount} schedule${policyCount === 1 ? '' : 's'} active` : 'Tap to pick a nightly preset');
  const done = [pveOk, guestsOk, dockerOk, backupOk].filter(Boolean).length;
  const progress = $('#setup-guide-progress');
  if (progress) progress.textContent = `${done} / 4 ready`;
  if (done === 4) card.open = false;
}
function applyBackupPreset(preset) {
  const form = $('#automation-form');
  if (!form) return;
  const isNightly = preset === 'nightly';
  $('#automation-time').value = isNightly ? '02:00' : '03:00';
  $('#automation-mode').value = 'snapshot';
  $('#automation-label').value = isNightly ? 'Nightly backup' : 'Weekly backup';
  $$('.automation-days input[type="checkbox"]').forEach(box => {
    box.checked = isNightly ? true : box.value === '0';
  });
  showToast(isNightly ? 'Nightly 02:00 preset filled — pick guest & storage, then Save.' : 'Weekly Sunday 03:00 preset filled — pick guest & storage, then Save.');
  const submit = $('button[type="submit"]', form);
  if (submit) submit.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

$$('[data-view]').forEach(button => button.addEventListener('click', () => setView(button.dataset.view)));
$$('[data-jump-ops]').forEach(button => button.addEventListener('click', () => {
  setView('operations');
  setOpsTab(button.dataset.jumpOps);
}));
$$('[data-ops-tab]').forEach(button => button.addEventListener('click', () => setOpsTab(button.dataset.opsTab)));
$$('[data-docker-tab]').forEach(button => button.addEventListener('click', () => setDockerTab(button.dataset.dockerTab)));
$$('[data-backup-preset]').forEach(button => button.addEventListener('click', () => applyBackupPreset(button.dataset.backupPreset)));
setOpsTab('backups');
setDockerTab('containers');
$('#refresh-button').addEventListener('click', () => refreshData());
$('#performance-node').addEventListener('change', () => loadPerformanceHistory(state.rrd.timeframe, true));
$('#storage-target').addEventListener('change', () => loadStorageHistory(state.storageRrd.timeframe, true));
$('#storage-ranges').addEventListener('click', event => {
  const button = event.target.closest('[data-storage-timeframe]');
  if (!button) return;
  loadStorageHistory(button.dataset.storageTimeframe, true);
});
$('.performance-ranges').addEventListener('click', event => {
  const button = event.target.closest('[data-rrd-timeframe]');
  if (!button) return;
  loadPerformanceHistory(button.dataset.rrdTimeframe, true);
});
$('#docker-refresh').addEventListener('click', () => loadDocker());
$('#docker-image-updates-check').addEventListener('click', () => loadDockerUpdates());
$('#docker-compose-projects').addEventListener('click', handleComposeAction);
$('#docker-container-grid').addEventListener('click', event => {
  const action = event.target.closest('[data-docker-action]');
  if (action) return showDockerConfirm({ id: action.dataset.dockerId, action: action.dataset.dockerAction, name: action.dataset.dockerName || action.dataset.dockerId });
  const logs = event.target.closest('[data-docker-logs]');
  if (logs) return openDockerInspector(logs.dataset.dockerLogs, logs.dataset.dockerName || logs.dataset.dockerLogs, 'logs');
  const inspect = event.target.closest('[data-docker-inspect]');
  if (inspect) return openDockerInspector(inspect.dataset.dockerInspect, inspect.dataset.dockerName || inspect.dataset.dockerInspect, 'details');
});
$('#docker-inspector-close').addEventListener('click', () => { $('#docker-inspector').hidden = true; });
$('#docker-inspector').addEventListener('change', event => {
  if (event.target.name === 'restartPolicy') {
    const retries = $('#docker-resource-form [name="maxRestartRetries"]');
    if (retries) {
      retries.disabled = event.target.value !== 'on-failure';
      if (retries.disabled) retries.value = '0';
    }
  }
});
$('#docker-inspector').addEventListener('submit', async event => {
  const form = event.target.closest('#docker-resource-form');
  if (!form) return;
  event.preventDefault();
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  const body = {
    containerName: form.dataset.containerName,
    memoryLimitMb: Number(form.elements.memoryLimitMb.value),
    cpuLimit: Number(form.elements.cpuLimit.value),
    restartPolicy: form.elements.restartPolicy.value,
    maxRestartRetries: Number(form.elements.maxRestartRetries.value),
    confirmation: form.elements.confirmation.value.trim(),
  };
  try {
    const result = await api(`/api/docker/containers/${encodeURIComponent(form.dataset.containerId)}/configuration`, { method: 'POST', body: JSON.stringify(body) });
    const warning = result.warnings?.length ? ` Warnings: ${result.warnings.join(' · ')}` : '';
    showToast(state.status?.demo ? 'Demo configuration simulated; no Docker container was changed.' : `Docker configuration updated.${warning}`);
    await openDockerInspector(form.dataset.containerId, form.dataset.containerName, 'details');
    await loadDocker(true);
  } catch (error) {
    showToast(error.message, 'error');
    button.disabled = false;
  }
});
$('#resource-details-close').addEventListener('click', () => { closeGuestVnc(false); closeGuestTerminal(false); $('#resource-details-modal').hidden = true; });
$('#resource-details-modal').addEventListener('click', event => { if (event.target === $('#resource-details-modal')) { closeGuestVnc(false); closeGuestTerminal(false); $('#resource-details-modal').hidden = true; } });
$('#resource-details-content').addEventListener('click', event => {
  const timeframeButton = event.target.closest('[data-guest-timeframe]');
  if (timeframeButton) {
    const content = $('#resource-details-content');
    loadGuestRrd({ node: content.dataset.node, type: content.dataset.type, vmid: Number(content.dataset.vmid) }, timeframeButton.dataset.guestTimeframe, true);
    return;
  }
  const vncOpen = event.target.closest('[data-guest-vnc-open]');
  if (vncOpen) return openGuestVnc();
  const vncClose = event.target.closest('[data-guest-vnc-close]');
  if (vncClose) return closeGuestVnc();
  const terminalOpen = event.target.closest('[data-guest-console-open]');
  if (terminalOpen) return openGuestTerminal();
  const terminalClose = event.target.closest('[data-guest-console-close]');
  if (terminalClose) return closeGuestTerminal();
  const terminalInterrupt = event.target.closest('[data-guest-console-interrupt]');
  if (terminalInterrupt) { try { sendGuestTerminalText('\x03'); } catch (error) { showToast(error.message, 'error'); } return; }
  const terminalClear = event.target.closest('[data-guest-console-clear]');
  if (terminalClear) { if (guestTerminalConnection?.terminal) guestTerminalConnection.terminal.clear(); else { const output = $('#guest-console-output'); if (output) output.textContent = ''; } return; }
  const button = event.target.closest('[data-rollback-snapshot]');
  if (button && !button.disabled) rollbackSnapshot(button.dataset.rollbackSnapshot);
});
$('#resource-details-content').addEventListener('submit', event => { if (event.target.id === 'clone-form') submitClone(event); if (event.target.id === 'guest-console-form') submitGuestTerminalCommand(event); });
$('#resource-details-content').addEventListener('keydown', event => {
  if (event.target.id !== 'guest-console-input' || !guestTerminalConnection) return;
  const history = guestTerminalConnection.history;
  if (event.key === 'ArrowUp' && history.length) { event.preventDefault(); guestTerminalConnection.historyIndex = Math.max(0, guestTerminalConnection.historyIndex - 1); event.target.value = history[guestTerminalConnection.historyIndex] || ''; }
  if (event.key === 'ArrowDown' && history.length) { event.preventDefault(); guestTerminalConnection.historyIndex = Math.min(history.length, guestTerminalConnection.historyIndex + 1); event.target.value = history[guestTerminalConnection.historyIndex] || ''; }
});

function openGameManager() {
  const target = state.status?.gameManagerUrl;
  if (!target) { showToast('Set GAME_MANAGER_URL in the NEXUS environment to add your existing Game Manager.'); return; }
  try {
    const parsed = new URL(target);
    if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('Unsupported URL scheme.');
    window.open(parsed.href, '_blank', 'noopener,noreferrer');
  } catch { showToast('GAME_MANAGER_URL must be a valid HTTP or HTTPS URL.', 'error'); }
}
$('#game-manager-shortcut').addEventListener('click', openGameManager);
$('#launch-game-manager').addEventListener('click', openGameManager);
$('#compute-refresh').addEventListener('click', () => refreshData());
$('#create-node').addEventListener('change', () => loadProvisioningCatalog($('#create-node').value));
$('#create-type').addEventListener('change', () => populateProvisioningChoices($('#create-type').value));
['create-cores', 'create-memory', 'create-disk', 'create-storage'].forEach(id => {
  const element = $(`#${id}`);
  element?.addEventListener('input', renderProvisioningCapacity);
  element?.addEventListener('change', renderProvisioningCapacity);
});
$('#guest-create-form').addEventListener('submit', submitGuestCreate);
$('#operations-refresh').addEventListener('click', async () => { await refreshData(true); await loadOperations(); });
$('#host-maintenance-refresh').addEventListener('click', refreshHostMaintenance);
$('#firewall-refresh').addEventListener('click', refreshFirewallPosture);
$('#sdn-refresh').addEventListener('click', refreshSdnInventory);
$('#cluster-health-refresh').addEventListener('click', refreshClusterHealth);
$('#pbs-refresh').addEventListener('click', refreshPbsInventory);
$('#pbs-restore-form').addEventListener('submit', submitPbsRestore);
$('#pbs-restore-snapshot').addEventListener('change', renderPbsRestoreForm);
$('#pbs-restore-node').addEventListener('change', renderPbsRestoreForm);
$('#pbs-task-list').addEventListener('click', event => {
  const button = event.target.closest('[data-pbs-task-upid]');
  if (button) openPbsTaskLog(button.dataset.pbsTaskUpid);
});
$('#pbs-task-log').addEventListener('click', event => {
  if (event.target.closest('[data-pbs-task-log-close]')) $('#pbs-task-log').hidden = true;
});
$('#activity-table').addEventListener('click', event => { const button = event.target.closest('[data-task-upid]'); if (button) openTaskDetails(button.dataset.taskNode, button.dataset.taskUpid); });
$('#task-detail-close').addEventListener('click', () => { $('#task-detail-panel').hidden = true; });
$('#snapshot-form').addEventListener('submit', submitSnapshot);
$('#backup-form').addEventListener('submit', submitBackup);
$('#backup-preflight').addEventListener('click', runBackupPreflight);
$('#backup-resource').addEventListener('change', () => { $('#backup-preflight-result').textContent = 'Guest changed. Run the capacity check again.'; $('#backup-preflight-result').classList.remove('good', 'warning'); });
$('#backup-storage').addEventListener('change', () => { $('#backup-preflight-result').textContent = 'Destination changed. Run the capacity check again.'; $('#backup-preflight-result').classList.remove('good', 'warning'); });
$('#restore-form').addEventListener('submit', submitRestore);
$('#restore-preflight').addEventListener('click', () => runRestorePreflight().catch(() => {}));
$('#restore-newid').addEventListener('input', () => { $('#restore-preflight-result').textContent = 'Guest ID changed. Run the compatibility check again.'; $('#restore-preflight-result').classList.remove('good', 'warning'); });
$('#restore-type').addEventListener('change', () => { $('#restore-preflight-result').textContent = 'Restore type changed. Run the compatibility check again.'; $('#restore-preflight-result').classList.remove('good', 'warning'); });
$('#restore-target-storage').addEventListener('change', () => { $('#restore-preflight-result').textContent = 'Target storage changed. Run the compatibility check again.'; $('#restore-preflight-result').classList.remove('good', 'warning'); });
$('#retention-refresh').addEventListener('click', () => loadBackups());
$('#retention-keep-last').addEventListener('change', () => loadBackupRetention());
$('#retention-age-days').addEventListener('change', () => loadBackupRetention());
$('#automation-form').addEventListener('submit', submitAutomationPolicy);
$('#maintenance-window-form').addEventListener('submit', submitMaintenanceWindow);
$('#maintenance-window-list').addEventListener('click', handleMaintenanceWindowAction);
$('#automation-webhook-test').addEventListener('click', async () => { try { await api('/api/automation/webhook-test', { method: 'POST', body: '{}' }); showToast('Test notification sent.'); } catch (error) { showToast(error.message, 'error'); } });
$('#automation-policy-list').addEventListener('click', handleAutomationAction);
$('#automation-alert-list').addEventListener('click', handleAlertAction);
$('#restore-backup-storage').addEventListener('change', loadBackups);
$('#restore-archive').addEventListener('change', () => { const selected = $('#restore-archive').selectedOptions[0]; if (selected?.dataset.type) $('#restore-type').value = selected.dataset.type; });
$('#confirm-action').addEventListener('click', executePendingAction);
$('#cancel-action').addEventListener('click', () => closeConfirmModal(false));
$('#confirm-modal').addEventListener('click', event => { if (event.target === $('#confirm-modal')) closeConfirmModal(false); });
$('#confirm-input').addEventListener('input', event => {
  if (!confirmDialog?.expectedText) return;
  const matched = event.target.value.trim() === confirmDialog.expectedText;
  event.target.classList.toggle('is-match', matched);
  $('#confirm-action').disabled = !matched;
});
$('#confirm-input').addEventListener('keydown', event => {
  if (event.key === 'Enter' && confirmDialog?.expectedText && !$('#confirm-action').disabled) {
    event.preventDefault();
    closeConfirmModal(true);
  }
});
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  if (!$('#confirm-modal').hidden) { closeConfirmModal(false); return; }
  const detailsModal = $('#resource-details-modal');
  if (detailsModal && !detailsModal.hidden) detailsModal.hidden = true;
});
$('#login-password-toggle').addEventListener('click', () => {
  const input = $('#login-password');
  const toggle = $('#login-password-toggle');
  const show = input.type === 'password';
  input.type = show ? 'text' : 'password';
  toggle.textContent = show ? 'Hide' : 'Show';
  toggle.setAttribute('aria-pressed', String(show));
  toggle.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
  input.focus();
});
$('#all-resources').addEventListener('click', event => {
  const open = event.target.closest('[data-open-resource]');
  if (open) return showResourceDetails(open.dataset.openResource);
  const button = event.target.closest('[data-action]');
  if (button) onActionClick(button);
});
$('#overview-resources').addEventListener('click', event => {
  const button = event.target.closest('[data-open-resource]');
  if (button) showResourceDetails(button.dataset.openResource);
});
$$('.segmented button').forEach(button => button.addEventListener('click', () => {
  state.filter = button.dataset.filter;
  $$('.segmented button').forEach(b => b.classList.toggle('selected', b === button));
  renderCompute();
}));
$('#run-diagnostics').addEventListener('click', async event => {
  const button = event.currentTarget;
  const output = $('#diagnostics-result');
  button.disabled = true;
  button.textContent = 'Checking…';
  output.innerHTML = '<div><span>Report</span><strong>Running read-only checks…</strong></div>';
  try {
    const report = await api('/api/diagnostics');
    const summary = report.summary;
    output.innerHTML = `<div><span>Summary</span><strong>${summary.passed} passed · ${summary.warnings} warnings · ${summary.errors} errors</strong></div>` + report.checks.map(item => `<div><span>${escapeHtml(item.label)}</span><strong class="diagnostic-${escapeHtml(item.status)}">${escapeHtml(item.status.toUpperCase())} · ${escapeHtml(item.detail)}</strong></div>`).join('');
    showToast(summary.errors ? 'Diagnostics found configuration errors.' : 'Diagnostics completed.');
  } catch (error) {
    output.innerHTML = `<div><span>Report</span><strong>${escapeHtml(error.message)}</strong></div>`;
    showToast(error.message, 'error');
  } finally { button.disabled = false; button.textContent = '↻ Run diagnostics'; }
});

$('#test-connection').addEventListener('click', async () => {
  const feedback = $('#connection-feedback');
  feedback.textContent = 'Testing connection…';
  try {
    const result = await api('/api/connection/test', { method: 'POST', body: '{}' });
    feedback.textContent = result.demo ? 'Demo response received. No live Proxmox connection was attempted.' : `Connected to Proxmox ${result.version?.version || ''}. Nodes: ${(result.nodes || []).join(', ')}.`;
    showToast(result.demo ? 'Demo connection check completed.' : 'Proxmox connection successful.');
  } catch (error) { feedback.textContent = error.message; showToast(error.message, 'error'); }
});
$('#user-avatar').addEventListener('click', async () => {
  if (state.status?.demo) { showToast('Demo mode has no sign-in session.'); return; }
  try { await api('/api/auth/logout', { method: 'POST', body: '{}' }); window.location.reload(); } catch (error) { showToast(error.message, 'error'); }
});
$('#login-form').addEventListener('submit', async event => {
  event.preventDefault();
  const button = $('button[type="submit"]', event.currentTarget);
  button.disabled = true;
  $('#login-error').textContent = '';
  try {
    const username = $('#login-username').value.trim();
    await api('/api/auth/login', { method: 'POST', body: JSON.stringify({ username, password: $('#login-password').value }) });
    try { localStorage.setItem('nexus_last_user', username); } catch { /* ignore storage errors */ }
    hideLogin();
    await boot();
  } catch (error) { $('#login-error').textContent = error.message; }
  finally { button.disabled = false; }
});

boot();
setInterval(() => { if (document.visibilityState === 'visible' && state.status && $('#login-screen').hidden) { refreshData(true); if (state.activeView === 'docker') loadDocker(true); if (state.activeView === 'storage') loadStorageHistory(state.storageRrd.timeframe || 'day'); } }, 15000);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && state.status && $('#login-screen').hidden) refreshData(true); });
