import React, { useEffect, useState } from 'react';
import { HardDrive, ShieldCheck } from 'lucide-react';
import { api } from '../lib/api';
import { cn, formatBytes, isStorageAvailable, pct } from '../lib/format';
import { StorageAreaChart } from '../components/Charts';
import { Badge, Card, CardHeader, EmptyState, Meter } from '../components/ui';
import type { OverviewResponse, RrdSample } from '../types';

const DAY_MS = 86_400_000;
const MIN_HISTORY_DAYS = 3;

type History = { samples: RrdSample[]; error?: string };

/** One pool's usage history; null while it is loading. */
function useStorageHistory(node: string | undefined, storage: string | undefined, timeframe: string): History | null {
  const [history, setHistory] = useState<History | null>(null);
  useEffect(() => {
    setHistory(null);
    if (!node || !storage) return;
    let cancelled = false;
    api(`/api/nodes/${encodeURIComponent(node)}/storage/${encodeURIComponent(storage)}/rrd?timeframe=${timeframe}`)
      .then((res) => {
        if (!cancelled) setHistory({ samples: Array.isArray(res.samples) ? res.samples : [] });
      })
      .catch((err) => {
        if (!cancelled) setHistory({ samples: [], error: err.message });
      });
    return () => {
      cancelled = true;
    };
  }, [node, storage, timeframe]);
  return history;
}

/** When the pool fills up if it keeps growing in a straight line, and what that is based on. */
function estimateFull(month: History | null, used: number, total: number): { value: string; note: string } {
  if (!month) return { value: '…', note: 'Loading the last month' };
  if (month.error) return { value: 'Unknown', note: 'History could not be loaded' };
  if (used >= total) return { value: 'Full now', note: 'No free space left' };
  const pts = month.samples
    .filter((s) => s.time != null && s.used != null)
    .map((s) => ({ day: Number(s.time) / DAY_MS, used: Number(s.used) }));
  const span = pts.length ? pts[pts.length - 1].day - pts[0].day : 0;
  if (span < MIN_HISTORY_DAYS) return { value: 'Too early to tell', note: `Needs ${MIN_HISTORY_DAYS} days of history` };
  const basis = `the last ${Math.round(span)} days`;

  // Least-squares line through every point, so one odd reading cannot swing the result. Each point counts for the
  // time it stands for: after an upgrade to Proxmox 9, an old one covers 12 hours and a new one 30 minutes.
  const weights = pts.map((p, i) => Math.min(p.day - (pts[i - 1]?.day ?? -Infinity), (pts[i + 1]?.day ?? Infinity) - p.day));
  const sum = (value: (p: { day: number; used: number }) => number) => pts.reduce((total, p, i) => total + value(p) * weights[i], 0);
  const meanDay = sum((p) => p.day) / sum(() => 1);
  const meanUsed = sum((p) => p.used) / sum(() => 1);
  const bytesPerDay = sum((p) => (p.day - meanDay) * (p.used - meanUsed)) / sum((p) => (p.day - meanDay) ** 2);
  if (bytesPerDay <= 0) return { value: 'Not filling up', note: `Based on ${basis}` };
  const daysLeft = (total - used) / bytesPerDay;
  return {
    value: daysLeft > 365 ? 'Over a year' : `~${Math.max(1, Math.round(daysLeft))} days`,
    note: `If it keeps growing like ${basis}`,
  };
}

export function StorageView({ overview }: { overview: OverviewResponse | null }) {
  // Sorted, because another order from Proxmox would move the cards and switch the history to another pool.
  const pools = (overview?.resources || [])
    .filter((r) => r.type === 'storage')
    .sort((a, b) => String(a.node).localeCompare(String(b.node)) || String(a.storage).localeCompare(String(b.storage)));
  const [selected, setSelected] = useState('');
  const [timeframe, setTimeframe] = useState('day');

  const active = pools.find((p) => (p.id || `${p.node}:${p.storage}`) === selected) || pools[0];
  const history = useStorageHistory(active?.node, active?.storage, timeframe);
  const month = useStorageHistory(active?.node, active?.storage, 'month');

  const online = active && isStorageAvailable(active);
  const activeUsed = Number(active?.disk ?? active?.used ?? 0);
  const activeTotal = Number(active?.maxdisk ?? active?.total ?? 0);
  const measured = online && activeTotal > 0;
  const full = measured
    ? estimateFull(month, activeUsed, activeTotal)
    : { value: '—', note: online ? 'Size is not reported' : 'Storage is offline' };

  return (
    <div className="space-y-6 animate-in">
      <div>
        <div className="font-mono text-[11px] uppercase tracking-[0.14em] text-cyan-400 mb-1">
          Capacity &amp; Disks
        </div>
        <h1 className="text-3xl font-bold tracking-tight">
          Storage<span className="text-cyan-400">.</span>
        </h1>
        <p className="text-sm text-[var(--text-muted)] mt-1">
          Pool usage, free space, and a rough estimate of when each pool fills up.
        </p>
      </div>

      {pools.length ? (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {pools.map((p) => {
            const key = p.id || `${p.node}:${p.storage}`;
            const pUsed = p.disk ?? p.used;
            const pTotal = p.maxdisk ?? p.total;
            const usedPct = pct(pUsed, pTotal);
            const pOnline = isStorageAvailable(p);
            const isSel = active && key === (active.id || `${active.node}:${active.storage}`);
            return (
              <button
                key={key}
                type="button"
                onClick={() => setSelected(key)}
                className={cn(
                  'nexus-card p-5 text-left transition-all cursor-pointer',
                  isSel ? 'border-cyan-400/50 bg-cyan-400/[0.04]' : 'hover:border-cyan-400/30'
                )}
              >
                <div className="flex items-center justify-between gap-2 mb-3">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <HardDrive className="w-5 h-5 text-amber-400 shrink-0" />
                    <div className="min-w-0">
                      <div className="text-base font-semibold text-[var(--text)] truncate">{p.storage}</div>
                      <div className="font-mono text-[11px] text-[var(--text-soft)]">
                        {p.node} · {p.plugintype || 'pool'}
                      </div>
                    </div>
                  </div>
                  <Badge tone={!pOnline || usedPct >= 85 ? 'red' : usedPct >= 70 ? 'amber' : 'green'}>
                    {!pOnline ? 'Offline' : pTotal ? `${Math.round(usedPct)}%` : 'Available'}
                  </Badge>
                </div>
                {pOnline && pTotal ? (
                  <>
                    <Meter value={usedPct} tone="amber" />
                    <div className="flex justify-between text-xs text-[var(--text-muted)] mt-2.5 tabular-nums">
                      <span>Used: {formatBytes(pUsed)}</span>
                      <span>Total: {formatBytes(pTotal)}</span>
                    </div>
                  </>
                ) : (
                  <p className="text-xs text-[var(--text-muted)]">
                    {pOnline ? 'Proxmox does not report a size for this storage.' : "Proxmox can't reach this storage right now."}
                  </p>
                )}
              </button>
            );
          })}
        </div>
      ) : (
        <EmptyState
          icon={<HardDrive className="w-6 h-6" />}
          title={overview ? 'No storage pools visible' : 'No data from Proxmox yet'}
        />
      )}

      {active && (
        <Card>
          <CardHeader
            eyebrow="Capacity Intelligence"
            title={`History · ${active.storage} (${active.node})`}
            action={
              <div className="flex items-center gap-1 p-0.5 rounded-lg bg-[var(--panel-2)] border border-[var(--border)]">
                {['hour', 'day', 'week', 'month', 'year'].map((tf) => (
                  <button
                    key={tf}
                    type="button"
                    onClick={() => setTimeframe(tf)}
                    className={cn(
                      'px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer',
                      timeframe === tf ? 'bg-amber-400 text-slate-950 font-semibold' : 'text-[var(--text-muted)]'
                    )}
                  >
                    {tf === 'hour' ? '1h' : tf === 'day' ? '24h' : tf === 'week' ? '7d' : tf === 'month' ? '30d' : '1y'}
                  </button>
                ))}
              </div>
            }
          />
          {online && !measured ? (
            <EmptyState title="No usage history for this storage" />
          ) : !history ? (
            <div className="flex items-center justify-center text-sm text-[var(--text-muted)]" style={{ height: 260 }}>
              Loading history…
            </div>
          ) : history.error ? (
            <EmptyState title="Unable to load history" description={history.error} />
          ) : (
            <StorageAreaChart samples={history.samples} timeframe={timeframe} height={260} />
          )}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-4 pt-4 border-t border-[var(--border)] text-xs tabular-nums">
            {[
              ['Used', measured ? formatBytes(activeUsed) : '—'],
              ['Free', measured ? formatBytes(Math.max(0, activeTotal - activeUsed)) : '—'],
              ['Total', measured ? formatBytes(activeTotal) : '—'],
              ['Full in (estimate)', full.value, full.note],
            ].map(([label, value, note]) => (
              <div key={label}>
                <span className="text-[var(--text-soft)] block">{label}</span>
                <strong className="text-sm text-[var(--text)]">{value}</strong>
                {note && <span className="text-[var(--text-soft)] block">{note}</span>}
              </div>
            ))}
          </div>
        </Card>
      )}

      <div className="nexus-card p-4 flex items-start gap-3 text-xs text-[var(--text-muted)]">
        <ShieldCheck className="w-5 h-5 text-emerald-400 shrink-0 mt-0.5" />
        <div>
          <strong className="text-[var(--text)] block text-sm">Read-only storage safety</strong>
          Disk formatting, wiping, resizing and mount changes are deliberately not exposed in NEXUS.
        </div>
      </div>
    </div>
  );
}
