import React from 'react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { formatBytes } from '../lib/format';
import type { RrdSample } from '../types';

function formatTick(time: number, timeframe: string): string {
  const d = new Date(time);
  if (timeframe === 'hour' || timeframe === 'day') {
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  return d.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

export function CpuMemoryChart({
  samples,
  timeframe,
  height = 240,
}: {
  samples: RrdSample[];
  timeframe: string;
  height?: number;
}) {
  const data = samples
    .filter((s) => Number.isFinite(Number(s.time)))
    .map((s) => ({
      time: Number(s.time),
      label: formatTick(Number(s.time), timeframe),
      cpu: Number.isFinite(Number(s.cpuPercent)) ? Number(Number(s.cpuPercent).toFixed(1)) : null,
      memory: Number.isFinite(Number(s.memoryPercent)) ? Number(Number(s.memoryPercent).toFixed(1)) : null,
    }));

  if (data.length < 2) {
    return (
      <div className="flex items-center justify-center rounded-xl border border-dashed border-[var(--border-strong)] text-sm text-[var(--text-muted)]" style={{ height }}>
        Not enough Proxmox RRD samples available yet.
      </div>
    );
  }

  return (
    <div style={{ width: '100%', height }}>
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 10, right: 12, left: -16, bottom: 0 }}>
          <defs>
            <linearGradient id="nxCpuGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#22d3ee" stopOpacity={0.28} />
              <stop offset="100%" stopColor="#22d3ee" stopOpacity={0} />
            </linearGradient>
            <linearGradient id="nxMemGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#10b981" stopOpacity={0.24} />
              <stop offset="100%" stopColor="#10b981" stopOpacity={0} />
            </linearGradient>
          </defs>
          <CartesianGrid stroke="var(--chart-grid)" strokeDasharray="3 3" vertical={false} />
          <XAxis
            dataKey="label"
            tick={{ fill: 'var(--chart-tick)', fontSize: 11 }}
            axisLine={false}
            tickLine={false}
            minTickGap={38}
          />
          <YAxis
            domain={[0, 100]}
            tick={{ fill: 'var(--chart-tick)', fontSize: 11 }}
            axisLine={false}
            tickLine={false}
            tickFormatter={(v) => `${v}%`}
          />
          <Tooltip
            contentStyle={{
              backgroundColor: 'var(--panel)',
              border: '1px solid var(--border-strong)',
              borderRadius: '10px',
              color: 'var(--text)',
              fontSize: '12px',
            }}
            formatter={(value: any, name: any) => [`${value ?? '—'}%`, name === 'cpu' ? 'CPU' : 'Memory']}
          />
          <Area type="monotone" dataKey="cpu" stroke="#22d3ee" strokeWidth={2} fill="url(#nxCpuGrad)" dot={false} connectNulls />
          <Area type="monotone" dataKey="memory" stroke="#10b981" strokeWidth={2} fill="url(#nxMemGrad)" dot={false} connectNulls />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

export function StorageAreaChart({
  samples,
  timeframe,
  height = 240,
}: {
  samples: RrdSample[];
  timeframe: string;
  height?: number;
}) {
  const data = samples
    .filter((s) => Number.isFinite(Number(s.time)))
    .map((s) => ({
      label: formatTick(Number(s.time), timeframe),
      used: Number.isFinite(Number(s.used)) ? Number(s.used) : null,
      total: Number.isFinite(Number(s.total)) ? Number(s.total) : null,
    }));

  if (data.length < 2) {
    return (
      <div className="flex items-center justify-center rounded-xl border border-dashed border-[var(--border-strong)] text-sm text-[var(--text-muted)]" style={{ height }}>
        Not enough storage RRD history available yet.
      </div>
    );
  }

  return (
    <div style={{ width: '100%', height }}>
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 10, right: 12, left: -4, bottom: 0 }}>
          <defs>
            <linearGradient id="nxDiskGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#f59e0b" stopOpacity={0.3} />
              <stop offset="100%" stopColor="#f59e0b" stopOpacity={0} />
            </linearGradient>
          </defs>
          <CartesianGrid stroke="var(--chart-grid)" strokeDasharray="3 3" vertical={false} />
          <XAxis
            dataKey="label"
            tick={{ fill: 'var(--chart-tick)', fontSize: 11 }}
            axisLine={false}
            tickLine={false}
            minTickGap={38}
          />
          <YAxis
            tick={{ fill: 'var(--chart-tick)', fontSize: 11 }}
            axisLine={false}
            tickLine={false}
            tickFormatter={(v) => formatBytes(v, 0)}
          />
          <Tooltip
            contentStyle={{
              backgroundColor: 'var(--panel)',
              border: '1px solid var(--border-strong)',
              borderRadius: '10px',
              color: 'var(--text)',
              fontSize: '12px',
            }}
            formatter={(value: any) => [formatBytes(value), 'Used']}
          />
          <Area type="monotone" dataKey="used" stroke="#f59e0b" strokeWidth={2} fill="url(#nxDiskGrad)" dot={false} connectNulls />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}
