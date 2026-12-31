import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  Clock,
  Cpu,
  Gauge,
  HardDrive,
  MemoryStick,
  PackageCheck,
  Server,
  ShieldCheck,
  Sparkles,
  Terminal,
  Zap,
} from 'lucide-react';
import { api } from '../lib/api';
import {
  cn,
  formatBytes,
  formatClock,
  formatCpuModel,
  formatDuration,
  formatPercent,
  formatTimeAgo,
  isGuest,
  isRunning,
  isStorageAvailable,
  pct,
  pickPrimaryNode,
  plural,
  taskTone,
} from '../lib/format';
import { hasCpuReading, nodeCpuPercent } from '../lib/power';
import { usePowerEstimate } from '../lib/usePower';
import { CONNECTION_STYLE, type ConnectionState } from '../components/AppShell';
import { CpuMemoryChart } from '../components/Charts';
import { Badge, Button, Card, CardHeader, EmptyState, Meter } from '../components/ui';
import type {
  AutomationResponse,
  NodeDetails,
  OpsTab,
  OverviewResponse,
  ProxmoxResource,
  RrdResponse,
  StatusResponse,
  ViewId,
} from '../types';

const TIMEFRAMES = [
  { id: 'hour', label: '1h' },
  { id: 'day', label: '24h' },
  { id: 'week', label: '7d' },
  { id: 'month', label: '30d' },
  { id: 'year', label: '1y' },
];

/** Reading SMART data can wake sleeping disks, so don't do it often. */
const HEALTH_REFRESH_MS = 60 * 60 * 1000;
const NEARLY_FULL_PCT = 85;

const TASK_ICON = { cyan: 'accent-text', green: 'text-emerald-400', amber: 'text-amber-400', red: 'text-rose-400' };

function describeDisks({ disksTotal, disksPassed, disksFailed, maxTempC }: { disksTotal: number; disksPassed: number; disksFailed: number; maxTempC: number | null }): string {
  if (disksFailed) return `${disksFailed} of ${disksTotal} failing`;
  if (!disksPassed) return `${disksTotal} disk${disksTotal > 1 ? 's' : ''} found`;
  const healthy = disksPassed === disksTotal ? `${disksPassed}/${disksTotal} healthy` : `${disksPassed} healthy · ${disksTotal - disksPassed} unknown`;
  return maxTempC === null ? healthy : `${healthy} · ${maxTempC}°C`;
}

/** "4 cores · 8 threads", "6 cores", or "2 processors · 32 threads". */
function describeCores(cpuinfo: NodeDetails['cpuinfo'], maxcpu?: number): string {
  const [sockets, cores, threads] = [cpuinfo?.sockets, cpuinfo?.cores, cpuinfo?.cpus ?? maxcpu].map((n) => Number(n) || 0);
  if (!threads) return '';
  if (sockets > 1) return `${sockets} processors · ${threads} threads`;
  if (!cores) return plural(threads, 'thread');
  return cores < threads ? `${plural(cores, 'core')} · ${threads} threads` : plural(cores, 'core');
}

const storageSize = (s: ProxmoxResource) => Number(s.maxdisk ?? s.total) || 0;
const storagePct = (s: ProxmoxResource) => pct(s.disk ?? s.used, storageSize(s));

/** The pool guests live on: the usual Proxmox names first, even while offline, so a dead disk isn't hidden. */
function pickMainPool(pools: ProxmoxResource[]): ProxmoxResource | undefined {
  const available = pools.filter((s) => isStorageAvailable(s) && storageSize(s) > 0);
  return (
    pools.find((s) => s.storage === 'local-lvm') ||
    pools.find((s) => s.storage === 'local-zfs') ||
    available.find((s) => /\b(images|rootdir)\b/.test(String(s.content || ''))) ||
    available[0] ||
    pools[0]
  );
}

export function OverviewView({
  status,
  overview,
  automation,
  connection,
  lastUpdated,
  onNavigate,
  onOpenOps,
  onOpenGuest,
}: {
  status: StatusResponse | null;
  overview: OverviewResponse | null;
  automation: AutomationResponse | null;
  connection: ConnectionState;
  lastUpdated: number | null;
  onNavigate: (view: ViewId) => void;
  onOpenOps: (tab: OpsTab) => void;
  onOpenGuest: (guest: ProxmoxResource, tab?: 'summary' | 'perf' | 'console' | 'snapshots') => void;
}) {
  const nodes = overview?.nodes || [];
  const primaryNode = pickPrimaryNode(nodes);
  const details = primaryNode?.details || {};
  const resources = overview?.resources || [];
  const guests = resources.filter(isGuest);
  const storages = resources.filter((r) => r.type === 'storage');
  const vms = guests.filter((r) => r.type === 'qemu');
  const cts = guests.filter((r) => r.type === 'lxc');

  const vmsRunning = vms.filter((v) => isRunning(v.status)).length;
  const ctsRunning = cts.filter((c) => isRunning(c.status)).length;
  const conn = CONNECTION_STYLE[connection];
  const offlineNodes = nodes.filter((n) => n !== primaryNode && n.status === 'offline').map((n) => n.node);

  const cpuKnown = hasCpuReading(primaryNode);
  const cpuPct = nodeCpuPercent(primaryNode);
  const memUsed = Number(details.memory?.used ?? primaryNode?.mem ?? 0);
  const memTotal = Number(details.memory?.total ?? primaryNode?.maxmem ?? 0);
  const memPct = pct(memUsed, memTotal);
  const mainPool = pickMainPool(storages.filter((s) => !s.node || s.node === primaryNode?.node));
  const mainPoolOffline = Boolean(mainPool && !isStorageAvailable(mainPool));
  // Without storage permission the host's own root disk is still visible.
  const diskUsed = Number(mainPool ? mainPool.disk ?? mainPool.used : details.rootfs?.used) || 0;
  const diskTotal = Number(mainPool ? mainPool.maxdisk ?? mainPool.total : details.rootfs?.total) || 0;
  const diskPct = mainPoolOffline ? 0 : pct(diskUsed, diskTotal);
  const nearlyFull = storages
    .filter((s) => s !== mainPool && isStorageAvailable(s) && storagePct(s) >= NEARLY_FULL_PCT)
    .sort((a, b) => storagePct(b) - storagePct(a))[0];
  const uptimeSec = Number(details.uptime ?? primaryNode?.uptime ?? 0);

  const [rrdNode, setRrdNode] = useState('');
  const [timeframe, setTimeframe] = useState('hour');
  const [history, setHistory] = useState<Pick<RrdResponse, 'samples' | 'summary'> & { of: string; error: string }>({ of: '', samples: [], error: '' });
  const [guideOpen, setGuideOpen] = useState(false);
  const [healthSummary, setHealthSummary] = useState<{
    disksTotal: number;
    disksPassed: number;
    disksFailed: number;
    maxTempC: number | null;
    updatesCount: number | null;
    updatesError: string;
  } | null>(null);

  const activeNode = rrdNode && nodes.some((n) => n.node === rrdNode) ? rrdNode : primaryNode?.node || '';

  /** Which node and period the history belongs to: another one's numbers must never show here. */
  const historyOf = `${activeNode} ${timeframe}`;

  useEffect(() => {
    if (!activeNode) return;
    let cancelled = false;
    api<RrdResponse>(`/api/nodes/${encodeURIComponent(activeNode)}/rrd?timeframe=${timeframe}`)
      .then((res) => {
        if (!cancelled) setHistory({ of: historyOf, samples: Array.isArray(res.samples) ? res.samples : [], summary: res.summary, error: '' });
      })
      .catch((err) => {
        if (!cancelled) setHistory((prev) => ({ ...(prev.of === historyOf ? prev : { of: historyOf, samples: [] }), error: err.message }));
      });
    return () => {
      cancelled = true;
    };
  }, [activeNode, timeframe, historyOf, lastUpdated]);

  const nodeName = primaryNode?.node || '';
  const healthCheckRef = useRef({ node: '', at: 0 });
  useEffect(() => {
    // `lastUpdated` only moves on a good refresh, so a hidden or paused page leaves the disks alone.
    const last = healthCheckRef.current;
    if (!nodeName || (last.node === nodeName && Date.now() - last.at < HEALTH_REFRESH_MS)) return;
    const check = { node: nodeName, at: Date.now() };
    healthCheckRef.current = check;
    const base = `/api/nodes/${encodeURIComponent(nodeName)}`;
    Promise.allSettled([api<any>(`${base}/inventory`), api<any>(`${base}/maintenance`)]).then(([invR, maintR]) => {
      if (healthCheckRef.current !== check) return;
      // Nothing answered: try again after the next good refresh instead of in an hour.
      if (invR.status === 'rejected' && maintR.status === 'rejected') check.at = 0;
      const disks: any[] = invR.status === 'fulfilled' && Array.isArray(invR.value?.disks) ? invR.value.disks : [];
      const healths = disks.map((d) => String(d.smart?.health || d.health || '').toUpperCase());
      const temps = disks.map((d) => Number(d.smart?.temperature)).filter((t) => t > 0);
      const updatesError =
        maintR.status === 'rejected' ? String(maintR.reason?.message || 'Request failed.') : maintR.value?.errors?.updates || '';
      setHealthSummary({
        disksTotal: disks.length,
        disksPassed: healths.filter((h) => h === 'PASSED' || h === 'OK').length,
        disksFailed: healths.filter((h) => /FAIL|BAD|CRITICAL|ERROR/.test(h)).length,
        maxTempC: temps.length ? Math.max(...temps) : null,
        updatesCount: maintR.status === 'fulfilled' && !updatesError ? (maintR.value?.updates || []).length : null,
        updatesError,
      });
    });
  }, [nodeName, lastUpdated]);

  const power = usePowerEstimate(primaryNode);

  const loadAvg = Array.isArray(details.loadavg) && details.loadavg.length
    ? details.loadavg.slice(0, 3).map((v: any) => Number(v).toFixed(2)).join(' ')
    : '—';

  const pveOk = Boolean(overview?.connected && (status?.demo || status?.pveConfigured));
  const guestsOk = guests.length > 0;
  const dockerOk = Boolean(status?.dockerConfigured);
  const backupOk = (automation?.policies?.length || 0) > 0;
  const pveLive = pveOk && connection !== 'lost';
  const readyCount = [pveLive, guestsOk, dockerOk, backupOk].filter(Boolean).length;

  // Before the first answer nothing looks connected, so wait for it.
  const needsSetup = overview ? !pveOk || !guestsOk : connection === 'lost';
  useEffect(() => {
    if (needsSetup) setGuideOpen(true);
  }, [needsSetup]);

  const historyLoaded = history.of === historyOf;
  const { samples, summary, error: rrdErr } = historyLoaded ? history : { samples: [], summary: undefined, error: '' };
  const values = (key: 'cpuPercent' | 'memoryPercent') =>
    samples.filter((p) => p[key] != null && Number.isFinite(Number(p[key]))).map((p) => Number(p[key]));
  const mean = (list: number[]) => (list.length ? list.reduce((a, b) => a + b, 0) / list.length : null);
  const cpuValues = values('cpuPercent');
  // The server's summary covers every Proxmox sample; the chart samples are thinned out.
  const stats = {
    avgCpu: summary?.cpuAvgPercent ?? mean(cpuValues),
    peakCpu: summary?.cpuPeakPercent ?? (cpuValues.length ? Math.max(...cpuValues) : null),
    avgRam: summary?.memoryAvgPercent ?? mean(values('memoryPercent')),
  };
  const showPct = (v: number | null) => (v === null ? '—' : `${v.toFixed(1)}%`);

  return (
    <div className="space-y-6 animate-in">
      {/* Calm Header */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 pb-1">
        <div>
          <div className="inline-flex items-center gap-2 text-xs text-[var(--text-muted)] mb-1.5">
            <span className={cn('w-2 h-2 rounded-full', conn.dot)} />
            <span>
              {status?.demo && connection === 'online'
                ? 'Preview mode'
                : `Proxmox VE${overview?.version?.version ? ` ${overview.version.version}` : ''} · ${conn.label}`}
            </span>
            {primaryNode?.node && (
              <>
                <span className="opacity-40">·</span>
                <span className="font-mono text-[11px]">{primaryNode.node}</span>
              </>
            )}
          </div>
          <h1 className="text-3xl font-semibold tracking-tight text-[var(--text)]">
            Homelab overview
          </h1>
          <p className="text-sm text-[var(--text-muted)] mt-1">
            {status?.demo
              ? 'Sample homelab metrics shown — connect your API token for live control.'
              : overview
              ? `${vmsRunning} of ${vms.length} VMs · ${ctsRunning} of ${cts.length} containers running`
              : 'Waiting for the first numbers from Proxmox.'}
          </p>
          {offlineNodes.length > 0 && connection !== 'lost' && (
            <p className="text-xs text-[var(--badge-amber)] mt-1.5">
              {offlineNodes.join(', ')} {offlineNodes.length === 1 ? 'is' : 'are'} offline.
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-[11px] text-[var(--text-soft)] mr-1">
            {lastUpdated ? `Updated ${formatClock(lastUpdated)}` : connection === 'connecting' ? 'Loading…' : ''}
          </span>
          <Button variant="secondary" size="sm" onClick={() => onOpenOps('backups')}>
            <ShieldCheck className="w-3.5 h-3.5" /> Backups
          </Button>
          <Button variant="primary" size="sm" onClick={() => onNavigate('compute')}>
            Manage guests <ArrowRight className="w-3.5 h-3.5" />
          </Button>
        </div>
      </div>

      {/* Preview banner */}
      {status?.demo && (
        <div className="nexus-card p-4 border-amber-400/25 bg-amber-400/[0.06] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <Sparkles className="w-5 h-5 text-amber-300 shrink-0" />
            <div>
              <div className="text-sm font-semibold text-amber-200">Preview mode active</div>
              <div className="text-xs text-[var(--text-muted)]">Connect your Proxmox API token to monitor real machines.</div>
            </div>
          </div>
          <Button variant="amber" size="sm" onClick={() => onNavigate('settings')}>
            Configure <ArrowRight className="w-3.5 h-3.5" />
          </Button>
        </div>
      )}

      {/* KPI Cards */}
      <div className="grid grid-cols-2 xl:grid-cols-4 gap-4">
        <Card className="p-5 hover:border-[var(--accent-border)] transition-colors">
          <div className="flex items-center justify-between text-[var(--text-soft)] mb-3">
            <span className="font-mono text-[11px] uppercase tracking-[0.12em]">Processor</span>
            <Cpu className="w-4 h-4 accent-text" />
          </div>
          <div className="flex items-baseline gap-2 mb-3">
            <span className="text-3xl font-semibold tracking-tight tabular-nums text-[var(--text)]">
              {cpuKnown ? formatPercent(cpuPct) : '—'}
            </span>
            <span className="text-xs text-[var(--text-muted)]">CPU</span>
          </div>
          <Meter value={cpuPct} tone="cyan" />
          <div className="text-xs text-[var(--text-soft)] mt-2.5">
            {describeCores(details.cpuinfo, primaryNode?.maxcpu)}
            <div className="mt-0.5">{formatCpuModel(details.cpuinfo?.model)}</div>
          </div>
        </Card>

        <Card className="p-5 hover:border-[var(--accent-border)] transition-colors">
          <div className="flex items-center justify-between text-[var(--text-soft)] mb-3">
            <span className="font-mono text-[11px] uppercase tracking-[0.12em]">Memory</span>
            <MemoryStick className="w-4 h-4 text-emerald-400" />
          </div>
          <div className="flex items-baseline gap-2 mb-3">
            <span className="text-3xl font-semibold tracking-tight tabular-nums text-[var(--text)]">
              {memTotal ? `${Math.round(memPct)}%` : '—'}
            </span>
            <span className="text-xs text-[var(--text-muted)]">RAM</span>
          </div>
          <Meter value={memPct} tone="green" />
          <div className="text-xs text-[var(--text-soft)] mt-2.5 truncate tabular-nums">
            {memTotal ? `${formatBytes(memUsed)} / ${formatBytes(memTotal)}` : 'Unavailable'}
          </div>
        </Card>

        <Card className="p-5 hover:border-[var(--accent-border)] transition-colors">
          <div className="flex items-center justify-between text-[var(--text-soft)] mb-3">
            <span className="font-mono text-[11px] uppercase tracking-[0.12em]">Storage</span>
            <HardDrive className="w-4 h-4 text-amber-400" />
          </div>
          <div className="flex items-baseline gap-2 mb-3">
            <span className="text-3xl font-semibold tracking-tight tabular-nums text-[var(--text)]">
              {mainPoolOffline ? 'Offline' : diskTotal ? `${Math.round(diskPct)}%` : '—'}
            </span>
            <span className="text-xs text-[var(--text-muted)] truncate">{mainPool?.storage || (diskTotal ? 'Root disk' : '')}</span>
          </div>
          <Meter value={diskPct} tone="amber" />
          <div className="text-xs text-[var(--text-soft)] mt-2.5 truncate tabular-nums">
            {mainPoolOffline ? "Proxmox can't reach it" : diskTotal ? `${formatBytes(diskUsed)} / ${formatBytes(diskTotal)}` : mainPool ? 'Size not reported' : 'No storage data'}
          </div>
          {nearlyFull && (
            <div className="text-xs text-[var(--badge-amber)] mt-1 truncate">
              {nearlyFull.storage} is {Math.round(storagePct(nearlyFull))}% full
            </div>
          )}
        </Card>

        <Card className="p-5 hover:border-[var(--accent-border)] transition-colors">
          <div className="flex items-center justify-between text-[var(--text-soft)] mb-3">
            <span className="font-mono text-[11px] uppercase tracking-[0.12em]">Uptime</span>
            <Clock className="w-4 h-4 accent-text" />
          </div>
          <div className="flex items-baseline gap-2 mb-3">
            <span className="text-3xl font-semibold tracking-tight tabular-nums text-[var(--text)]">
              {uptimeSec ? formatDuration(uptimeSec) : '—'}
            </span>
          </div>
          <div className={cn('flex items-center gap-1.5 text-xs mt-4', connection === 'online' ? 'text-emerald-400' : 'text-[var(--text-soft)]')}>
            <span className={cn('w-2 h-2 rounded-full', conn.dot)} />
            {overview ? `${plural(vmsRunning, 'VM')} · ${plural(ctsRunning, 'LXC')} running` : 'No data yet'}
          </div>
        </Card>
      </div>

      {/* Compact Health & Power Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <button
          type="button"
          onClick={() => onNavigate('power')}
          title={power.measured ? undefined : 'The monthly cost uses your average load, not this moment.'}
          className="nexus-card p-3.5 text-left flex items-center gap-3 hover:border-[var(--accent-border)] transition-colors cursor-pointer"
        >
          <div className="w-9 h-9 rounded-xl bg-[var(--accent-soft)] border border-[var(--accent-border)] flex items-center justify-center accent-text shrink-0">
            <Zap className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="text-[11px] text-[var(--text-soft)]">
              {power.measured ? 'Power (smart plug)' : 'Est. power'}
              {power.oldRates && ` · ${power.oldRates} rates`}
            </div>
            {/* Two parts, so a narrow phone breaks the line between them and not inside one. */}
            <div className="flex flex-wrap gap-x-2 text-sm font-semibold text-[var(--text)] tabular-nums">
              {cpuKnown || power.measured ? (
                <>
                  <span>{power.watts.toFixed(1)} W{power.measured || connection !== 'online' ? '' : ' now'}</span>
                  {power.monthlyEur !== null && <span>€{power.monthlyEur.toFixed(2)}/mo</span>}
                </>
              ) : (
                '—'
              )}
            </div>
          </div>
        </button>

        <div className="nexus-card p-3.5 flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-[var(--panel-2)] border border-[var(--border)] flex items-center justify-center text-[var(--text-muted)] shrink-0">
            <Gauge className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="text-[11px] text-[var(--text-soft)]">Host load (1·5·15m)</div>
            <div className="text-sm font-semibold text-[var(--text)] tabular-nums">{loadAvg}</div>
          </div>
        </div>

        <button
          type="button"
          onClick={() => onOpenOps('system')}
          className="nexus-card p-3.5 text-left flex items-center gap-3 hover:border-[var(--accent-border)] transition-colors cursor-pointer"
        >
          <div
            className={cn(
              'w-9 h-9 rounded-xl bg-[var(--panel-2)] border border-[var(--border)] flex items-center justify-center shrink-0',
              healthSummary?.disksFailed ? 'text-rose-400' : healthSummary?.disksPassed ? 'text-emerald-400' : 'text-[var(--text-muted)]'
            )}
          >
            <HardDrive className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="text-[11px] text-[var(--text-soft)]">Disks &amp; SMART</div>
            <div className="text-sm font-semibold text-[var(--text)] tabular-nums">
              {healthSummary?.disksTotal ? describeDisks(healthSummary) : 'Check health'}
            </div>
          </div>
        </button>

        <button
          type="button"
          onClick={() => onOpenOps('system')}
          title={healthSummary?.updatesError || undefined}
          className="nexus-card p-3.5 text-left flex items-center gap-3 hover:border-[var(--accent-border)] transition-colors cursor-pointer"
        >
          <div
            className={cn(
              'w-9 h-9 rounded-xl bg-[var(--panel-2)] border border-[var(--border)] flex items-center justify-center shrink-0',
              healthSummary?.updatesCount ? 'text-amber-400' : healthSummary?.updatesCount === 0 ? 'text-emerald-400' : 'text-[var(--text-muted)]'
            )}
          >
            <PackageCheck className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="text-[11px] text-[var(--text-soft)]">Host updates</div>
            <div className="text-sm font-semibold text-[var(--text)] tabular-nums truncate">
              {!healthSummary
                ? 'View status'
                : healthSummary.updatesCount === null
                ? "Can't check"
                : healthSummary.updatesCount === 0
                ? 'Up to date'
                : `${healthSummary.updatesCount} pending`}
            </div>
          </div>
        </button>
      </div>

      {/* Performance History */}
      <Card>
        <CardHeader
          eyebrow="Historical Monitoring"
          title="Performance history"
          action={
            <div className="flex flex-wrap items-center gap-2">
              {nodes.length > 1 && (
                <select
                  value={activeNode}
                  onChange={(e) => setRrdNode(e.target.value)}
                  className="nexus-input !min-h-[34px] !py-1 !text-xs w-auto"
                >
                  {nodes.map((n) => (
                    <option key={n.node} value={n.node}>
                      {n.node}
                    </option>
                  ))}
                </select>
              )}
              <div className="flex items-center p-0.5 rounded-lg bg-[var(--panel-2)] border border-[var(--border)]">
                {TIMEFRAMES.map((tf) => (
                  <button
                    key={tf.id}
                    type="button"
                    onClick={() => setTimeframe(tf.id)}
                    className={cn(
                      'px-2.5 py-1 rounded-md text-xs font-medium transition-colors cursor-pointer',
                      timeframe === tf.id
                        ? 'accent-btn font-semibold'
                        : 'text-[var(--text-muted)] hover:text-[var(--text)]'
                    )}
                  >
                    {tf.label}
                  </button>
                ))}
              </div>
            </div>
          }
        />
        {rrdErr && samples.length < 2 ? (
          <EmptyState title="History unavailable" description={rrdErr} />
        ) : (
          <>
            {rrdErr && (
              <div className="text-xs px-3 py-2 mb-3 rounded-lg border border-amber-400/25 bg-amber-400/10 text-amber-200">
                Refresh failed ({rrdErr}) — showing last valid samples.
              </div>
            )}
            {historyLoaded ? (
              <CpuMemoryChart samples={samples} timeframe={timeframe} />
            ) : (
              <div className="h-60 flex items-center justify-center text-sm text-[var(--text-muted)]">{activeNode ? 'Loading history…' : 'Nothing loaded yet.'}</div>
            )}
          </>
        )}
        <div className="flex flex-wrap items-center justify-between gap-3 mt-4 pt-3 border-t border-[var(--border)] text-xs text-[var(--text-muted)]">
          <div className="flex items-center gap-4">
            <span className="inline-flex items-center gap-1.5"><i className="w-2.5 h-2.5 rounded-full accent-dot" /> CPU</span>
            <span className="inline-flex items-center gap-1.5"><i className="w-2.5 h-2.5 rounded-full" style={{ background: 'var(--accent-2)' }} /> Memory</span>
          </div>
          <div className="flex items-center gap-4 font-mono tabular-nums">
            <span>Avg CPU <strong className="text-[var(--text)]">{showPct(stats.avgCpu)}</strong></span>
            <span>Peak <strong className="text-[var(--text)]">{showPct(stats.peakCpu)}</strong></span>
            <span>Avg RAM <strong className="text-[var(--text)]">{showPct(stats.avgRam)}</strong></span>
          </div>
        </div>
      </Card>

      {/* Running Guests + Storage & Activity */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
        <Card className="xl:col-span-2">
          <CardHeader
            eyebrow="Quick Access"
            title="Virtual machines & containers"
            action={
              <Button variant="ghost" size="sm" onClick={() => onNavigate('compute')}>
                View all <ArrowRight className="w-3.5 h-3.5" />
              </Button>
            }
          />
          {guests.length ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {guests.slice(0, 6).map((g) => {
                const running = isRunning(g.status);
                const gCpu = Math.min(100, Number(g.cpu || 0) * 100);
                const gRam = pct(g.mem, g.maxmem);
                const gCores = g.maxcpu ? plural(g.maxcpu, 'core') : '';
                return (
                  <div
                    key={g.id || `${g.type}:${g.node}:${g.vmid}`}
                    className="p-3.5 rounded-xl bg-[var(--panel-2)] border border-[var(--border)] hover:border-[var(--accent-border)] transition-all"
                  >
                    <button
                      type="button"
                      onClick={() => onOpenGuest(g, 'summary')}
                      className="w-full text-left cursor-pointer"
                    >
                      <div className="flex items-center justify-between gap-2 mb-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <Server className={cn('w-4 h-4 shrink-0', running ? 'accent-text' : 'text-[var(--text-soft)]')} />
                          <span className="text-sm font-semibold text-[var(--text)] truncate">
                            {g.name || `${g.type.toUpperCase()} ${g.vmid}`}
                          </span>
                        </div>
                        <Badge tone={running ? 'green' : 'slate'}>{running ? 'Running' : g.status || 'Stopped'}</Badge>
                      </div>
                      <div className="text-[11px] font-mono text-[var(--text-soft)] mb-2.5">
                        {g.type.toUpperCase()} {g.vmid} · {g.node}
                      </div>
                      <div className="grid grid-cols-2 gap-3 text-[11px] text-[var(--text-soft)] tabular-nums">
                        <div>
                          <div className="mb-1">CPU {running ? `${formatPercent(gCpu)}${gCores && ` of ${gCores}`}` : gCores}</div>
                          <Meter value={running ? gCpu : 0} tone="cyan" />
                        </div>
                        <div>
                          <div className="mb-1">RAM {running ? `${Math.round(gRam)}% of ` : ''}{formatBytes(g.maxmem)}</div>
                          <Meter value={running ? gRam : 0} tone="green" />
                        </div>
                      </div>
                    </button>
                    {running && (
                      <div className="flex justify-end mt-2.5">
                        <button
                          type="button"
                          onClick={() => onOpenGuest(g, 'console')}
                          className="inline-flex items-center gap-1.5 text-[11px] font-medium px-2.5 py-1 rounded-lg accent-pill hover:brightness-110 cursor-pointer"
                        >
                          <Terminal className="w-3 h-3" /> {g.type === 'lxc' ? 'Open Shell' : 'Open Console'}
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <EmptyState
              icon={<Server className="w-6 h-6" />}
              title={overview ? 'No guests discovered yet' : 'Nothing loaded yet'}
              description={
                overview
                  ? 'Grant VM.Audit permission to your Proxmox API token or check Settings.'
                  : 'Your VMs and containers show up here once Proxmox answers.'
              }
            />
          )}
        </Card>

        <div className="space-y-4">
          <Card>
            <CardHeader
              eyebrow="Capacity"
              title="Storage pools"
              action={
                <Button variant="ghost" size="sm" aria-label="Open Storage" onClick={() => onNavigate('storage')}>
                  <ArrowRight className="w-3.5 h-3.5" />
                </Button>
              }
            />
            {storages.length ? (
              <div className="space-y-3">
                {storages.slice(0, 4).map((s) => {
                  const online = isStorageAvailable(s);
                  const sized = storageSize(s) > 0;
                  const p = storagePct(s);
                  return (
                    <div key={s.id || `${s.node}:${s.storage}`}>
                      <div className="flex items-center justify-between text-xs mb-1">
                        <span className="font-medium text-[var(--text)] truncate">{s.storage}</span>
                        <span className="font-mono text-[var(--text-muted)] tabular-nums">{!online ? 'Offline' : sized ? `${Math.round(p)}%` : '—'}</span>
                      </div>
                      <Meter value={online ? p : 0} tone="amber" />
                      {online && (
                        <div className="text-[11px] text-[var(--text-soft)] mt-1 tabular-nums">
                          {sized ? `${formatBytes(s.disk ?? s.used)} of ${formatBytes(storageSize(s))}` : 'Size not reported'}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="text-xs text-[var(--text-muted)]">{overview ? 'No storage pools reported.' : 'Nothing loaded yet.'}</div>
            )}
          </Card>

          <Card>
            <CardHeader
              eyebrow="Recent"
              title="Latest activity"
              action={
                <Button variant="ghost" size="sm" aria-label="Open Activity" onClick={() => onNavigate('activity')}>
                  <ArrowRight className="w-3.5 h-3.5" />
                </Button>
              }
            />
            {overview?.tasks?.length ? (
              <div className="space-y-2.5">
                {overview.tasks.slice(0, 4).map((t) => (
                  <div
                    key={t.upid || `${t.node}-${t.type}-${t.starttime}`}
                    title={t.status || 'Running'}
                    className="flex items-center justify-between gap-2 text-xs"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <Activity className={cn('w-3.5 h-3.5 shrink-0', TASK_ICON[taskTone(t.status)])} />
                      <span className="font-medium text-[var(--text)] truncate">
                        {t.type} {t.id ? `· ${t.id}` : ''}
                      </span>
                    </div>
                    <span className="text-[var(--text-soft)] shrink-0">{formatTimeAgo(t.starttime)}</span>
                  </div>
                ))}
              </div>
            ) : (
              <div className="text-xs text-[var(--text-muted)]">{!overview ? 'Nothing loaded yet.' : overview.tasksError ? `Can't read the task list: ${overview.tasksError}` : 'No recent tasks.'}</div>
            )}
          </Card>
        </div>
      </div>

      {/* Collapsible Setup Checklist */}
      <Card className="p-4 sm:p-5">
        <button
          type="button"
          onClick={() => setGuideOpen((v) => !v)}
          className="w-full flex items-center justify-between gap-3 cursor-pointer"
        >
          <div className="flex items-center gap-3 text-left">
            <CheckCircle2 className={cn('w-5 h-5', readyCount === 4 ? 'text-emerald-400' : 'accent-text')} />
            <div>
              <div className="text-sm font-semibold text-[var(--text)]">Setup checklist</div>
              <div className="text-xs text-[var(--text-muted)]">Optional integrations and quick links.</div>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <Badge tone={readyCount === 4 ? 'green' : 'slate'}>{readyCount} / 4 ready</Badge>
            <ChevronDown className={cn('w-4 h-4 text-[var(--text-soft)] transition-transform', guideOpen && 'rotate-180')} />
          </div>
        </button>
        {guideOpen && (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 mt-4 pt-4 border-t border-[var(--border)]">
            {[
              { ok: pveLive, label: 'Proxmox connected', hint: connection === 'lost' ? conn.label : pveOk ? (status?.demo ? 'Demo active' : status?.host) : 'Check Settings', click: () => onNavigate('settings') },
              { ok: guestsOk, label: 'Guests discovered', hint: guestsOk ? `${guests.length} VM/LXC visible` : overview ? 'Check token ACLs' : 'Nothing loaded yet', click: () => onNavigate('compute') },
              { ok: dockerOk, label: 'Docker monitoring', hint: dockerOk ? 'Socket connected' : 'Optional — disabled', click: () => onNavigate('docker') },
              { ok: backupOk, label: 'Auto backup schedule', hint: backupOk ? `${automation?.policies.length} active` : 'Pick nightly preset', click: () => onOpenOps('automation') },
            ].map((step) => (
              <button
                key={step.label}
                type="button"
                onClick={step.click}
                className="flex items-start gap-2.5 p-3 rounded-xl bg-[var(--panel-2)] border border-[var(--border)] hover:border-[var(--accent-border)] text-left transition-colors cursor-pointer"
              >
                <span className={cn('w-2.5 h-2.5 rounded-full mt-1 shrink-0', step.ok ? 'bg-emerald-400' : 'bg-amber-400/80')} />
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-[var(--text)]">{step.label}</div>
                  <div className="text-[11px] text-[var(--text-muted)] truncate mt-0.5">{step.hint}</div>
                </div>
              </button>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}
