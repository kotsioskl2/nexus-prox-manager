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
import { formatBytes, formatDateTime, withGaps } from '../lib/format';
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

/** A true time scale, so every hour is equally wide even where Proxmox has fewer readings. */
export const timeAxis = (timeframe: string) => ({
  dataKey: 'time',
  type: 'number' as const,
  scale: 'time' as const,
  domain: ['dataMin', 'dataMax'],
  tickFormatter: (time: number) => formatTick(time, timeframe),
  tick: { fill: 'var(--chart-tick)', fontSize: 11 },
  axisLine: false,
  tickLine: false,
  minTickGap: 38,
});
export const timeLabel = (time: unknown) => formatDateTime(Number(time));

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

  const data = withGaps(samples.filter((s) => num(s.time) !== null)).map((s: Partial<RrdSample> & { time: number }) => {
    const cpuVal = num(s.cpuPercent);
    const memVal = num(s.memoryPercent);
    return {
      time: s.time,
      cpu: cpuVal !== null ? Number(cpuVal.toFixed(1)) : null,
      memory: memVal !== null ? Number(memVal.toFixed(1)) : null,
    };
  });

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
          <XAxis {...timeAxis(timeframe)} />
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
            labelFormatter={timeLabel}
            formatter={(value: any, name: any) => [`${value ?? '—'}%`, name === 'cpu' ? 'CPU' : 'Memory']}
          />
          <Area type="monotone" dataKey="cpu" stroke="var(--accent)" strokeWidth={1.9} strokeLinecap="round" fill={`url(#${cpuGradId})`} dot={false} />
          <Area type="monotone" dataKey="memory" stroke="var(--accent-2)" strokeWidth={1.9} strokeLinecap="round" fill={`url(#${memGradId})`} dot={false} />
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

  const data = withGaps(samples.filter((s) => num(s.time) !== null)).map((s: Partial<RrdSample> & { time: number }) => ({
    time: s.time,
    used: num(s.used),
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
            <linearGradient id={diskGradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--accent)" stopOpacity={0.18} />
              <stop offset="100%" stopColor="var(--accent)" stopOpacity={0} />
            </linearGradient>
          </defs>
          <CartesianGrid stroke="var(--chart-grid)" strokeDasharray="3 3" vertical={false} />
          <XAxis {...timeAxis(timeframe)} />
          <YAxis
            tick={{ fill: 'var(--chart-tick)', fontSize: 11 }}
            axisLine={false}
            tickLine={false}
            tickFormatter={(v) => formatBytes(v, 1)}
          />
          <Tooltip
            contentStyle={{
              backgroundColor: 'var(--panel)',
              border: '1px solid var(--border-strong)',
              borderRadius: '10px',
              color: 'var(--text)',
              fontSize: '12px',
            }}
            labelFormatter={timeLabel}
            formatter={(value: any) => [formatBytes(value), 'Used']}
          />
          <Area type="monotone" dataKey="used" stroke="var(--accent)" strokeWidth={1.9} strokeLinecap="round" fill={`url(#${diskGradId})`} dot={false} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}
