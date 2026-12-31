import React, { useId } from 'react';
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

const num = (v: unknown): number | null =>
  v != null && v !== '' && Number.isFinite(Number(v)) ? Number(v) : null;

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
  const uid = useId().replace(/:/g, '');
  const cpuGradId = `nxCpuGrad-${uid}`;
  const memGradId = `nxMemGrad-${uid}`;

  const data = samples
    .map((s) => {
      const t = num(s.time);
      if (t === null) return null;
      const cpuVal = num(s.cpuPercent);
      const memVal = num(s.memoryPercent);
      return {
        time: t,
        label: formatTick(t, timeframe),
        cpu: cpuVal !== null ? Number(cpuVal.toFixed(1)) : null,
        memory: memVal !== null ? Number(memVal.toFixed(1)) : null,
      };
    })
    .filter((d): d is NonNullable<typeof d> => d !== null);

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
            <linearGradient id={cpuGradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--accent)" stopOpacity={0.18} />
              <stop offset="100%" stopColor="var(--accent)" stopOpacity={0} />
            </linearGradient>
            <linearGradient id={memGradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--accent-2)" stopOpacity={0.16} />
              <stop offset="100%" stopColor="var(--accent-2)" stopOpacity={0} />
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
          <Area type="monotone" dataKey="cpu" stroke="var(--accent)" strokeWidth={1.9} fill={`url(#${cpuGradId})`} dot={false} connectNulls />
          <Area type="monotone" dataKey="memory" stroke="var(--accent-2)" strokeWidth={1.9} fill={`url(#${memGradId})`} dot={false} connectNulls />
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
  const uid = useId().replace(/:/g, '');
  const diskGradId = `nxDiskGrad-${uid}`;

  const data = samples
    .map((s) => {
      const t = num(s.time);
      if (t === null) return null;
      return {
        label: formatTick(t, timeframe),
        used: num(s.used),
        total: num(s.total),
      };
    })
    .filter((d): d is NonNullable<typeof d> => d !== null);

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
            <linearGradient id={diskGradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--accent)" stopOpacity={0.18} />
              <stop offset="100%" stopColor="var(--accent)" stopOpacity={0} />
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
          <Area type="monotone" dataKey="used" stroke="var(--accent)" strokeWidth={1.9} fill={`url(#${diskGradId})`} dot={false} connectNulls />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}
