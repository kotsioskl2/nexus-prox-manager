import React, { useEffect, useMemo, useState } from 'react';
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
import { cn, formatBytes, formatClock, formatDuration, formatTimeAgo, isRunning, pct } from '../lib/format';
import { CpuMemoryChart } from '../components/Charts';
import { computeEffectiveRateEur, estimateWallWatts, loadPowerConfig } from './PowerView';
import { Badge, Button, Card, CardHeader, EmptyState, Meter } from '../components/ui';
import type {
  AutomationResponse,
  OpsTab,
  OverviewResponse,
  ProxmoxResource,
  RrdSample,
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

export function OverviewView({
  status,
  overview,
  automation,
  lastUpdated,
  onNavigate,
  onOpenOps,
  onOpenGuest,
}: {
  status: StatusResponse | null;
  overview: OverviewResponse | null;
  automation: AutomationResponse | null;
  lastUpdated: number | null;
  onNavigate: (view: ViewId) => void;
  onOpenOps: (tab: OpsTab) => void;
  onOpenGuest: (guest: ProxmoxResource, tab?: 'summary' | 'perf' | 'console' | 'snapshots') => void;
}) {
  const nodes = overview?.nodes || [];
  const primaryNode = nodes[0];
  const details = primaryNode?.details || {};
  const resources = overview?.resources || [];
  const guests = resources.filter((r) => r.type === 'qemu' || r.type === 'lxc');
  const storages = resources.filter((r) => r.type === 'storage');
  const vms = guests.filter((r) => r.type === 'qemu');
  const cts = guests.filter((r) => r.type === 'lxc');

  const cpuPct =
    details.cpu !== undefined
      ? Math.min(100, Math.max(0, Number(details.cpu) * 100))
      : primaryNode?.cpu !== undefined
      ? Math.min(100, Math.max(0, Number(primaryNode.cpu) * 100))
      : 0;
  const memUsed = Number(details.memory?.used ?? primaryNode?.mem ?? 0);
  const memTotal = Number(details.memory?.total ?? primaryNode?.maxmem ?? 0);
  const memPct = pct(memUsed, memTotal);
  const primaryStorage = storages.find((s) => s.storage === 'local-lvm') || storages[0];
  const diskUsed = Number(primaryStorage?.disk ?? primaryStorage?.used ?? details.rootfs?.used ?? 0);
  const diskTotal = Number(primaryStorage?.maxdisk ?? primaryStorage?.total ?? details.rootfs?.total ?? 0);
  const diskPct = pct(diskUsed, diskTotal);
  const uptimeSec = Number(details.uptime ?? primaryNode?.uptime ?? 0);

  const [rrdNode, setRrdNode] = useState('');
  const [timeframe, setTimeframe] = useState('hour');
  const [samples, setSamples] = useState<RrdSample[]>([]);
  const [rrdErr, setRrdErr] = useState('');
  const [guideOpen, setGuideOpen] = useState(false);
  const [healthSummary, setHealthSummary] = useState<{
    disksTotal: number;
    disksPassed: number;
    disksFailed: number;
    maxTempC: number | null;
    updatesCount: number | null;
  } | null>(null);

  const activeNode = rrdNode && nodes.some((n) => n.node === rrdNode) ? rrdNode : primaryNode?.node || '';

  useEffect(() => {
    if (!activeNode) return;
    let cancelled = false;
    setRrdErr('');
    api(`/api/nodes/${encodeURIComponent(activeNode)}/rrd?timeframe=${timeframe}`)
      .then((res) => {
        if (!cancelled) setSamples(Array.isArray(res.samples) ? res.samples : []);
      })
      .catch((err) => {
        if (!cancelled) setRrdErr(err.message);
      });
    return () => {
      cancelled = true;
    };
  }, [activeNode, timeframe, lastUpdated]);

  useEffect(() => {
    if (!primaryNode?.node) return;
    let cancelled = false;
    const nodeEnc = encodeURIComponent(primaryNode.node);
    Promise.allSettled([
      api<any>(`/api/nodes/${nodeEnc}/inventory`),
      api<any>(`/api/nodes/${nodeEnc}/maintenance`),
    ]).then(([invR, maintR]) => {
      if (cancelled) return;
      const disks = invR.status === 'fulfilled' && Array.isArray(invR.value?.disks) ? invR.value.disks : [];
      const healths = disks.map((d: any) =>
        String(d.smart?.health || d.smart?.text || d.smart?.result || d.health || '').toUpperCase()
      );
      const disksPassed = healths.filter((h: string) => h === 'PASSED' || h === 'OK').length;
      const disksFailed = healths.filter((h: string) => /FAIL|BAD|CRITICAL|ERROR/.test(h)).length;
      const temps = disks
        .map((d: any) => Number(d.smart?.temperature ?? d.temperature))
        .filter((t: number) => Number.isFinite(t) && t > 0 && t < 130);
      const updatesCount =
        maintR.status === 'fulfilled' && Array.isArray(maintR.value?.updates) ? maintR.value.updates.length : null;
      setHealthSummary({
        disksTotal: disks.length,
        disksPassed,
        disksFailed,
        maxTempC: temps.length ? Math.max(...temps) : null,
        updatesCount,
      });
    });
    return () => {
      cancelled = true;
    };
  }, [primaryNode?.node]);

  const powerEstimate = useMemo(() => {
    const cfg = loadPowerConfig();
    const rate = computeEffectiveRateEur(cfg);
    const watts = estimateWallWatts(cpuPct, cfg);
    const hours = Math.max(0, Math.min(24, Number(cfg.hoursPerDay) || 24));
    const monthEur = ((watts * hours * 30.4375) / 1000) * rate.allInPerKwh + rate.fixedPerMonthEur;
    return { watts, monthEur, measured: cfg.mode === 'measured' };
  }, [cpuPct]);

  const loadAvgStr = Array.isArray(details.loadavg) && details.loadavg.length
    ? details.loadavg.slice(0, 3).map((v: any) => Number(v).toFixed(2)).join(' · ')
    : '—';

  const pveOk = Boolean(overview?.connected && (status?.demo || status?.pveConfigured));
  const guestsOk = guests.length > 0;
  const dockerOk = Boolean(status?.dockerConfigured);
  const backupOk = (automation?.policies?.length || 0) > 0;
  const readyCount = [pveOk, guestsOk, dockerOk, backupOk].filter(Boolean).length;

  useEffect(() => {
    if (!pveOk || !guestsOk) setGuideOpen(true);
  }, [pveOk, guestsOk]);

  const avg = (key: 'cpuPercent' | 'memoryPercent') => {
    const vals = samples
      .map((s) => (s[key] != null && Number.isFinite(Number(s[key])) ? Number(s[key]) : null))
      .filter((v): v is number => v !== null);
    return vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
  };
  const peakCpu = (() => {
    const vals = samples
      .map((s) => (s.cpuPercent != null && Number.isFinite(Number(s.cpuPercent)) ? Number(s.cpuPercent) : null))
      .filter((v): v is number => v !== null);
    return vals.length ? Math.max(...vals) : null;
  })();

  return (
    <div className="space-y-6 animate-in">
      {/* Calm Header */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 pb-1">
        <div>
          <div className="inline-flex items-center gap-2 text-xs text-[var(--text-muted)] mb-1.5">
            <span className="w-2 h-2 rounded-full bg-emerald-400/90" />
            <span>
              {status?.demo ? 'Preview mode' : `Proxmox VE${overview?.version?.version ? ` ${overview.version.version}` : ''} · Online`}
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
              : `${vms.filter((v) => isRunning(v.status)).length} of ${vms.length} VMs · ${cts.filter((c) => isRunning(c.status)).length} of ${cts.length} containers running`}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-mono text-[11px] text-[var(--text-soft)] mr-1">
            {lastUpdated ? `Updated ${formatClock(lastUpdated)}` : 'Loading…'}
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
              {primaryNode ? `${Math.round(cpuPct)}%` : '—'}
            </span>
            <span className="text-xs text-[var(--text-muted)]">CPU</span>
          </div>
          <Meter value={cpuPct} tone="cyan" />
          <div className="text-xs text-[var(--text-soft)] mt-2.5 truncate">
            {details.cpus || primaryNode?.maxcpu || '—'} logical threads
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
              {diskTotal ? `${Math.round(diskPct)}%` : '—'}
            </span>
            <span className="text-xs text-[var(--text-muted)]">{primaryStorage?.storage || 'Primary'}</span>
          </div>
          <Meter value={diskPct} tone="amber" />
          <div className="text-xs text-[var(--text-soft)] mt-2.5 truncate tabular-nums">
            {diskTotal ? `${formatBytes(diskUsed)} / ${formatBytes(diskTotal)}` : 'No storage data'}
          </div>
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
          <div className="flex items-center gap-1.5 text-xs text-emerald-400 mt-4">
            <span className="w-2 h-2 rounded-full bg-emerald-400" />
            {vms.filter((v) => isRunning(v.status)).length} VMs · {cts.filter((c) => isRunning(c.status)).length} LXCs running
          </div>
        </Card>
      </div>

      {/* Compact Health & Power Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <button
          type="button"
          onClick={() => onNavigate('power')}
          className="nexus-card p-3.5 text-left flex items-center gap-3 hover:border-[var(--accent-border)] transition-colors cursor-pointer"
        >
          <div className="w-9 h-9 rounded-xl bg-[var(--accent-soft)] border border-[var(--accent-border)] flex items-center justify-center accent-text shrink-0">
            <Zap className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="text-[11px] text-[var(--text-soft)]">Est. power</div>
            <div className="text-sm font-semibold text-[var(--text)] tabular-nums truncate">
              {powerEstimate.watts.toFixed(1)} W · €{powerEstimate.monthEur.toFixed(2)}/mo
            </div>
          </div>
        </button>

        <div className="nexus-card p-3.5 flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-[var(--panel-2)] border border-[var(--border)] flex items-center justify-center text-[var(--text-muted)] shrink-0">
            <Gauge className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="text-[11px] text-[var(--text-soft)]">Host load (1·5·15m)</div>
            <div className="text-sm font-mono font-medium text-[var(--text)] tabular-nums truncate">
              {loadAvgStr}
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={() => onOpenOps('system')}
          className="nexus-card p-3.5 text-left flex items-center gap-3 hover:border-[var(--accent-border)] transition-colors cursor-pointer"
        >
          <div className="w-9 h-9 rounded-xl bg-[var(--panel-2)] border border-[var(--border)] flex items-center justify-center text-emerald-400 shrink-0">
            <HardDrive className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="text-[11px] text-[var(--text-soft)]">Disks &amp; SMART</div>
            <div className="text-sm font-semibold text-[var(--text)] tabular-nums truncate">
              {!healthSummary || !healthSummary.disksTotal
                ? 'Check health'
                : healthSummary.disksFailed > 0
                ? `${healthSummary.disksFailed} warning${healthSummary.disksFailed > 1 ? 's' : ''}`
                : healthSummary.disksPassed > 0
                ? `${healthSummary.disksPassed}/${healthSummary.disksTotal} healthy${healthSummary.maxTempC !== null ? ` · ${healthSummary.maxTempC}°C` : ''}`
                : `${healthSummary.disksTotal} disk${healthSummary.disksTotal > 1 ? 's' : ''} found`}
            </div>
          </div>
        </button>

        <button
          type="button"
          onClick={() => onOpenOps('system')}
          className="nexus-card p-3.5 text-left flex items-center gap-3 hover:border-[var(--accent-border)] transition-colors cursor-pointer"
        >
          <div className="w-9 h-9 rounded-xl bg-[var(--panel-2)] border border-[var(--border)] flex items-center justify-center text-amber-400 shrink-0">
            <PackageCheck className="w-4 h-4" />
          </div>
          <div className="min-w-0">
            <div className="text-[11px] text-[var(--text-soft)]">Host updates</div>
            <div className="text-sm font-semibold text-[var(--text)] tabular-nums truncate">
              {healthSummary?.updatesCount === null || healthSummary === null
                ? 'View status'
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
            <CpuMemoryChart samples={samples} timeframe={timeframe} />
          </>
        )}
        <div className="flex flex-wrap items-center justify-between gap-3 mt-4 pt-3 border-t border-[var(--border)] text-xs text-[var(--text-muted)]">
          <div className="flex items-center gap-4">
            <span className="inline-flex items-center gap-1.5"><i className="w-2.5 h-2.5 rounded-full accent-dot" /> CPU</span>
            <span className="inline-flex items-center gap-1.5"><i className="w-2.5 h-2.5 rounded-full" style={{ background: 'var(--accent-2)' }} /> Memory</span>
          </div>
          <div className="flex items-center gap-4 font-mono tabular-nums">
            <span>Avg CPU <strong className="text-[var(--text)]">{avg('cpuPercent') === null ? '—' : `${avg('cpuPercent')!.toFixed(1)}%`}</strong></span>
            <span>Peak <strong className="text-[var(--text)]">{peakCpu === null ? '—' : `${peakCpu.toFixed(1)}%`}</strong></span>
            <span>Avg RAM <strong className="text-[var(--text)]">{avg('memoryPercent') === null ? '—' : `${avg('memoryPercent')!.toFixed(1)}%`}</strong></span>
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
                const gCpu = Math.min(100, Math.round(Number(g.cpu || 0) * 100));
                const gRam = pct(g.mem, g.maxmem);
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
                        {g.type.toUpperCase()} {g.vmid} · {g.node} · CPU {gCpu}% · RAM {Math.round(gRam)}%
                      </div>
                      <Meter value={gRam} tone={running ? 'cyan' : 'slate'} />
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
              title="No guests discovered yet"
              description="Grant VM.Audit permission to your Proxmox API token or check Settings."
            />
          )}
        </Card>

        <div className="space-y-4">
          <Card>
            <CardHeader
              eyebrow="Capacity"
              title="Storage pools"
              action={
                <Button variant="ghost" size="sm" onClick={() => onNavigate('storage')}>
                  <ArrowRight className="w-3.5 h-3.5" />
                </Button>
              }
            />
            {storages.length ? (
              <div className="space-y-3">
                {storages.slice(0, 4).map((s) => {
                  const sUsed = s.disk ?? s.used;
                  const sTotal = s.maxdisk ?? s.total;
                  const p = pct(sUsed, sTotal);
                  return (
                    <div key={s.id || `${s.node}:${s.storage}`}>
                      <div className="flex items-center justify-between text-xs mb-1">
                        <span className="font-medium text-[var(--text)] truncate">{s.storage}</span>
                        <span className="font-mono text-[var(--text-muted)] tabular-nums">{Math.round(p)}%</span>
                      </div>
                      <Meter value={p} tone="amber" />
                      <div className="text-[11px] text-[var(--text-soft)] mt-1 tabular-nums">
                        {formatBytes(sUsed)} of {formatBytes(sTotal)}
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="text-xs text-[var(--text-muted)]">No storage pools reported.</div>
            )}
          </Card>

          <Card>
            <CardHeader
              eyebrow="Recent"
              title="Latest activity"
              action={
                <Button variant="ghost" size="sm" onClick={() => onNavigate('activity')}>
                  <ArrowRight className="w-3.5 h-3.5" />
                </Button>
              }
            />
            {overview?.tasks?.length ? (
              <div className="space-y-2.5">
                {overview.tasks.slice(0, 4).map((t) => {
                  const statusStr = String(t.status || '');
                  const iconCls = !statusStr
                    ? 'accent-text'
                    : statusStr === 'OK'
                    ? 'text-emerald-400'
                    : /^ERROR:/i.test(statusStr)
                    ? 'text-rose-400'
                    : 'text-amber-400';
                  return (
                    <div key={t.upid || `${t.node}-${t.type}-${t.starttime}`} className="flex items-center justify-between gap-2 text-xs">
                      <div className="flex items-center gap-2 min-w-0">
                        <Activity className={cn('w-3.5 h-3.5 shrink-0', iconCls)} />
                        <span className="font-medium text-[var(--text)] truncate">
                          {t.type} {t.id ? `· ${t.id}` : ''}
                        </span>
                      </div>
                      <span className="text-[var(--text-soft)] shrink-0">{formatTimeAgo(t.starttime)}</span>
                    </div>
                  );
                })}
              </div>
            ) : (
              <div className="text-xs text-[var(--text-muted)]">No recent tasks.</div>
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
              { ok: pveOk, label: 'Proxmox connected', hint: pveOk ? (status?.demo ? 'Demo active' : status?.host) : 'Check Settings', click: () => onNavigate('settings') },
              { ok: guestsOk, label: 'Guests discovered', hint: guestsOk ? `${guests.length} VM/LXC visible` : 'Check token ACLs', click: () => onNavigate('compute') },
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
