import React, { useEffect, useState } from 'react';
import { HardDrive, ShieldCheck } from 'lucide-react';
import { api } from '../lib/api';
import { cn, formatBytes, pct } from '../lib/format';
import { StorageAreaChart } from '../components/Charts';
import { Badge, Card, CardHeader, EmptyState, Meter } from '../components/ui';
import type { OverviewResponse, RrdSample } from '../types';

export function StorageView({ overview }: { overview: OverviewResponse | null }) {
  const pools = (overview?.resources || []).filter((r) => r.type === 'storage');
  const [selected, setSelected] = useState('');
  const [timeframe, setTimeframe] = useState('day');
  const [samples, setSamples] = useState<RrdSample[]>([]);
  const [summary, setSummary] = useState<any>(null);

  const active = pools.find((p) => `${p.node}:${p.storage}` === selected) || pools[0];

  useEffect(() => {
    if (!active?.node || !active?.storage) return;
    api(
      `/api/nodes/${encodeURIComponent(active.node)}/storage/${encodeURIComponent(active.storage)}/rrd?timeframe=${timeframe}`
    )
      .then((res) => {
        setSamples(Array.isArray(res.samples) ? res.samples : []);
        setSummary(res.summary || res);
      })
      .catch(() => {
        setSamples([]);
        setSummary(null);
      });
  }, [active?.node, active?.storage, timeframe]);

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
          Pool usage, available space, and cautious linear runway estimates.
        </p>
      </div>

      {pools.length ? (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {pools.map((p) => {
            const key = `${p.node}:${p.storage}`;
            const usedPct = pct(p.disk, p.maxdisk);
            const isSel = active && key === `${active.node}:${active.storage}`;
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
                  <Badge tone={usedPct >= 85 ? 'red' : usedPct >= 70 ? 'amber' : 'green'}>
                    {Math.round(usedPct)}%
                  </Badge>
                </div>
                <Meter value={usedPct} tone="amber" />
                <div className="flex justify-between text-xs text-[var(--text-muted)] mt-2.5 tabular-nums">
                  <span>Used: {formatBytes(p.disk)}</span>
                  <span>Total: {formatBytes(p.maxdisk)}</span>
                </div>
              </button>
            );
          })}
        </div>
      ) : (
        <EmptyState icon={<HardDrive className="w-6 h-6" />} title="No storage pools visible" />
      )}

      <Card>
        <CardHeader
          eyebrow="Capacity Intelligence"
          title={active ? `History · ${active.storage} (${active.node})` : 'Storage history'}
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
        <StorageAreaChart samples={samples} timeframe={timeframe} height={260} />
        {active && (
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-4 pt-4 border-t border-[var(--border)] text-xs tabular-nums">
            <div>
              <span className="text-[var(--text-soft)] block">Used</span>
              <strong className="text-sm text-[var(--text)]">{formatBytes(active.disk)}</strong>
            </div>
            <div>
              <span className="text-[var(--text-soft)] block">Free</span>
              <strong className="text-sm text-[var(--text)]">
                {formatBytes(Math.max(0, Number(active.maxdisk || 0) - Number(active.disk || 0)))}
              </strong>
            </div>
            <div>
              <span className="text-[var(--text-soft)] block">Total</span>
              <strong className="text-sm text-[var(--text)]">{formatBytes(active.maxdisk)}</strong>
            </div>
            <div>
              <span className="text-[var(--text-soft)] block">Runway</span>
              <strong className="text-sm text-[var(--text)]">
                {summary?.estimatedDaysToFull ? `~${summary.estimatedDaysToFull}d` : 'Stable / N/A'}
              </strong>
            </div>
          </div>
        )}
      </Card>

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
