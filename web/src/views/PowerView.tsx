import React, { useEffect, useMemo, useState } from 'react';
import {
  BatteryCharging,
  Copy,
  Euro,
  Leaf,
  Plug,
  RotateCcw,
  Sparkles,
  Zap,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { cn } from '../lib/format';
import { Badge, Button, Card, CardHeader, Field, Meter } from '../components/ui';
import type { AutomationResponse, OverviewResponse } from '../types';

export interface PowerConfig {
  mode: 'estimate' | 'measured';
  preset: string;
  idleWatts: number;
  loadWatts: number;
  extraWatts: number;
  psuEfficiency: number;
  measuredWatts: number;
  hoursPerDay: number;
  tariffMode: 'eac' | 'flat';
  flatRateEur: number;
  energyEur: number;
  networkEur: number;
  fuelAdjEur: number;
  psoEur: number;
  resLevyEur: number;
  vatPct: number;
  includeFixed: boolean;
  fixedSupplyBiMonthly: number;
  fixedMeterBiMonthly: number;
  carbonGPerKwh: number;
  upsWh: number;
  upsEfficiency: number;
}

export const DEFAULT_POWER_CONFIG: PowerConfig = {
  mode: 'estimate',
  preset: 'prodesk',
  idleWatts: 12,
  loadWatts: 45,
  extraWatts: 0,
  psuEfficiency: 85,
  measuredWatts: 22,
  hoursPerDay: 24,
  tariffMode: 'eac',
  flatRateEur: 0.30,
  // EAC Cyprus Domestic Tariff Code 01 (2026 baseline, editable)
  energyEur: 0.1789,
  networkEur: 0.0393,
  fuelAdjEur: 0.06,
  psoEur: 0.0005,
  resLevyEur: 0.005, // VAT-exempt
  vatPct: 5, // Reduced residential electricity VAT in Cyprus (through Mar 31, 2027)
  includeFixed: false,
  fixedSupplyBiMonthly: 8.0,
  fixedMeterBiMonthly: 0.94,
  carbonGPerKwh: 505, // Cyprus grid 2025 avg gCO2e/kWh
  upsWh: 360, // ~600VA UPS usable estimate
  upsEfficiency: 85,
};

const HARDWARE_PRESETS = [
  { id: 'mini', label: 'Mini PC (N100)', idle: 6, load: 20, eff: 90 },
  { id: 'prodesk', label: 'HP ProDesk SFF', idle: 12, load: 45, eff: 85 },
  { id: 'desktop', label: 'Tower / Desktop', idle: 35, load: 160, eff: 88 },
  { id: 'rack', label: 'Rack Server', idle: 90, load: 260, eff: 90 },
];

const UPS_PRESETS = [
  { label: '600VA', wh: 300 },
  { label: '850VA', wh: 420 },
  { label: '1000VA', wh: 550 },
  { label: '1500VA', wh: 820 },
];

const STORAGE_KEY = 'nexus_power_cfg_v1';

export function computeEffectiveRateEur(cfg: PowerConfig): {
  allInPerKwh: number;
  taxablePerKwh: number;
  vatPerKwh: number;
  fixedPerMonthEur: number;
} {
  if (cfg.tariffMode === 'flat') {
    return {
      allInPerKwh: Math.max(0, Number(cfg.flatRateEur) || 0),
      taxablePerKwh: Math.max(0, Number(cfg.flatRateEur) || 0),
      vatPerKwh: 0,
      fixedPerMonthEur: 0,
    };
  }
  const taxablePerKwh =
    Math.max(0, Number(cfg.energyEur) || 0) +
    Math.max(0, Number(cfg.networkEur) || 0) +
    Math.max(0, Number(cfg.fuelAdjEur) || 0) +
    Math.max(0, Number(cfg.psoEur) || 0);
  const vatRate = Math.max(0, Number(cfg.vatPct) || 0) / 100;
  const vatPerKwh = taxablePerKwh * vatRate;
  const resLevy = Math.max(0, Number(cfg.resLevyEur) || 0);
  const allInPerKwh = taxablePerKwh + vatPerKwh + resLevy;
  const fixedBiMonthly =
    (Math.max(0, Number(cfg.fixedSupplyBiMonthly) || 0) +
      Math.max(0, Number(cfg.fixedMeterBiMonthly) || 0)) *
    (1 + vatRate);
  return {
    allInPerKwh,
    taxablePerKwh,
    vatPerKwh,
    fixedPerMonthEur: cfg.includeFixed ? fixedBiMonthly / 2 : 0,
  };
}

export function estimateWallWatts(cpuPct: number, cfg: PowerConfig): number {
  if (cfg.mode === 'measured') {
    return Math.max(0, Number(cfg.measuredWatts) || 0);
  }
  const idle = Math.max(0, Number(cfg.idleWatts) || 0);
  const peak = Math.max(idle, Number(cfg.loadWatts) || idle);
  const extra = Math.max(0, Number(cfg.extraWatts) || 0);
  const eff = Math.max(0.5, Math.min(1, (Number(cfg.psuEfficiency) || 85) / 100));
  const clampedLoad = Math.max(0, Math.min(100, Number.isFinite(cpuPct) ? cpuPct : 0)) / 100;
  const dcWatts = idle + clampedLoad * (peak - idle) + extra;
  return dcWatts / eff;
}

function loadConfig(): PowerConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_POWER_CONFIG;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return DEFAULT_POWER_CONFIG;
    return { ...DEFAULT_POWER_CONFIG, ...parsed };
  } catch {
    return DEFAULT_POWER_CONFIG;
  }
}

export function PowerView({
  overview,
  automation,
  toast,
}: {
  overview: OverviewResponse | null;
  automation: AutomationResponse | null;
  toast: (msg: string, tone?: 'success' | 'error' | 'info') => void;
}) {
  const [cfg, setCfg] = useState<PowerConfig>(loadConfig);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
    } catch {
      // ignore storage errors
    }
  }, [cfg]);

  const update = <K extends keyof PowerConfig>(key: K, value: PowerConfig[K]) => {
    setCfg((prev) => ({ ...prev, [key]: value }));
  };

  const primaryNode = overview?.nodes?.[0];
  const liveCpuPct =
    primaryNode?.details?.cpu !== undefined
      ? Math.min(100, Math.max(0, Number(primaryNode.details.cpu) * 100))
      : primaryNode?.cpu !== undefined
      ? Math.min(100, Math.max(0, Number(primaryNode.cpu) * 100))
      : 0;

  const rate = useMemo(() => computeEffectiveRateEur(cfg), [cfg]);
  const liveWatts = useMemo(() => estimateWallWatts(liveCpuPct, cfg), [liveCpuPct, cfg]);

  const powerSeries = useMemo(() => {
    const metrics = Array.isArray(automation?.metrics) ? automation!.metrics : [];
    const nodeName = primaryNode?.node;
    return metrics
      .filter((m) => (!nodeName || !m.node || m.node === nodeName) && Number.isFinite(Number(m.cpu)))
      .map((m) => {
        const cpu = Math.max(0, Math.min(100, Number(m.cpu) || 0));
        const t = Date.parse(m.at);
        return {
          label: Number.isFinite(t)
            ? new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
            : '',
          watts: Number(estimateWallWatts(cpu, cfg).toFixed(1)),
          cpu: Number(cpu.toFixed(1)),
        };
      })
      .slice(-120);
  }, [automation?.metrics, primaryNode?.node, cfg]);

  const avgWatts = useMemo(() => {
    if (cfg.mode === 'measured') return liveWatts;
    if (!powerSeries.length) return liveWatts;
    return powerSeries.reduce((sum, p) => sum + p.watts, 0) / powerSeries.length;
  }, [cfg.mode, liveWatts, powerSeries]);

  const minWatts = powerSeries.length ? Math.min(...powerSeries.map((p) => p.watts)) : liveWatts;
  const maxWatts = powerSeries.length ? Math.max(...powerSeries.map((p) => p.watts)) : liveWatts;

  const hours = Math.max(0, Math.min(24, Number(cfg.hoursPerDay) || 24));
  const dailyKwh = (avgWatts * hours) / 1000;
  const monthlyKwh = dailyKwh * 30.4375;
  const biMonthlyKwh = monthlyKwh * 2;
  const yearlyKwh = dailyKwh * 365;

  const dailyEur = dailyKwh * rate.allInPerKwh + rate.fixedPerMonthEur / 30.4375;
  const monthlyEur = monthlyKwh * rate.allInPerKwh + rate.fixedPerMonthEur;
  const biMonthlyEur = biMonthlyKwh * rate.allInPerKwh + rate.fixedPerMonthEur * 2;
  const yearlyEur = yearlyKwh * rate.allInPerKwh + rate.fixedPerMonthEur * 12;

  const yearlyKgCo2 = (yearlyKwh * Math.max(0, Number(cfg.carbonGPerKwh) || 0)) / 1000;
  const treesNeeded = yearlyKgCo2 / 21; // rough ~21 kg CO2/year per mature tree

  const upsMinutes =
    liveWatts > 0
      ? Math.round(((Math.max(0, Number(cfg.upsWh) || 0) * (Math.max(50, Math.min(100, Number(cfg.upsEfficiency) || 85)) / 100)) / liveWatts) * 60)
      : 0;

  // Per-guest estimated share of active CPU wattage
  const guests = (overview?.resources || []).filter((r) => r.type === 'qemu' || r.type === 'lxc');
  const runningGuests = guests.filter((g) => String(g.status || '').toLowerCase() === 'running');
  const guestCpuTotal = runningGuests.reduce((sum, g) => sum + Math.max(0, Number(g.cpu || 0)), 0);
  const eff = Math.max(0.5, Math.min(1, (Number(cfg.psuEfficiency) || 85) / 100));
  const activeCpuWallWatts =
    cfg.mode === 'measured'
      ? liveWatts * 0.4
      : Math.max(0, (liveCpuPct / 100) * Math.max(0, (cfg.loadWatts - cfg.idleWatts))) / eff;
  const guestRows = runningGuests
    .map((g) => {
      const share = guestCpuTotal > 0 ? Math.max(0, Number(g.cpu || 0)) / guestCpuTotal : 1 / Math.max(1, runningGuests.length);
      const watts = activeCpuWallWatts * share;
      const monthEur = ((watts * hours * 30.4375) / 1000) * rate.allInPerKwh;
      return { g, share: share * 100, watts, monthEur };
    })
    .sort((a, b) => b.watts - a.watts);

  function copySummary() {
    const text = [
      `NEXUS Power Summary (${primaryNode?.node || 'Proxmox'})`,
      `Mode: ${cfg.mode === 'measured' ? 'Measured plug reading' : 'Estimated from CPU load'}`,
      `Current draw: ${liveWatts.toFixed(1)} W · 24h avg: ${avgWatts.toFixed(1)} W`,
      `Cyprus EAC rate: €${rate.allInPerKwh.toFixed(4)}/kWh (VAT ${cfg.tariffMode === 'eac' ? `${cfg.vatPct}%` : 'included'})`,
      `Daily: ${dailyKwh.toFixed(2)} kWh (€${dailyEur.toFixed(2)})`,
      `Monthly: ${monthlyKwh.toFixed(1)} kWh (€${monthlyEur.toFixed(2)})`,
      `Bi-monthly EAC bill: ${biMonthlyKwh.toFixed(1)} kWh (€${biMonthlyEur.toFixed(2)})`,
      `Yearly: ${yearlyKwh.toFixed(0)} kWh (€${yearlyEur.toFixed(2)}) · ${yearlyKgCo2.toFixed(1)} kg CO2e`,
      `Est. UPS runtime (${cfg.upsWh} Wh): ~${upsMinutes} min`,
    ].join('\n');
    navigator.clipboard
      ?.writeText(text)
      .then(() => toast('Power summary copied.'))
      .catch(() => toast('Could not copy automatically.', 'info'));
  }

  return (
    <div className="space-y-6 animate-in">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-1">
        <div>
          <div className="inline-flex items-center gap-2 text-xs text-[var(--text-muted)] mb-1.5">
            <Zap className="w-3.5 h-3.5 accent-text" />
            <span>
              Cyprus EAC Tariff 01 · {cfg.mode === 'measured' ? 'Measured plug override' : 'Estimated from CPU load'}
            </span>
          </div>
          <h1 className="text-3xl font-semibold tracking-tight text-[var(--text)]">
            Power &amp; Cost
          </h1>
          <p className="text-sm text-[var(--text-muted)] mt-1">
            Estimate wattage, bi-monthly Cyprus EAC electricity bills, CO₂ footprint, and UPS runtime.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" size="sm" onClick={copySummary}>
            <Copy className="w-3.5 h-3.5" /> Copy summary
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setCfg(DEFAULT_POWER_CONFIG);
              toast('Reset to Cyprus EAC 2026 defaults.', 'info');
            }}
          >
            <RotateCcw className="w-3.5 h-3.5" /> Reset defaults
          </Button>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 xl:grid-cols-4 gap-4">
        <Card className="p-5">
          <div className="flex items-center justify-between text-[var(--text-soft)] mb-3">
            <span className="font-mono text-[11px] uppercase tracking-[0.12em]">Draw now</span>
            <Zap className="w-4 h-4 accent-text" />
          </div>
          <div className="flex items-baseline gap-1.5 mb-2">
            <span className="text-3xl font-semibold tabular-nums text-[var(--text)]">{liveWatts.toFixed(1)}</span>
            <span className="text-sm text-[var(--text-muted)]">W</span>
          </div>
          <Meter value={Math.min(100, (liveWatts / Math.max(1, cfg.loadWatts / eff)) * 100)} tone="cyan" />
          <div className="text-xs text-[var(--text-soft)] mt-2.5 tabular-nums">
            24h avg {avgWatts.toFixed(1)} W · CPU {Math.round(liveCpuPct)}%
          </div>
        </Card>

        <Card className="p-5">
          <div className="flex items-center justify-between text-[var(--text-soft)] mb-3">
            <span className="font-mono text-[11px] uppercase tracking-[0.12em]">Bi-monthly bill</span>
            <Euro className="w-4 h-4 text-amber-400" />
          </div>
          <div className="flex items-baseline gap-1 mb-2">
            <span className="text-3xl font-semibold tabular-nums text-[var(--text)]">€{biMonthlyEur.toFixed(2)}</span>
          </div>
          <div className="text-xs text-[var(--text-muted)] tabular-nums">
            €{monthlyEur.toFixed(2)} / mo · €{dailyEur.toFixed(2)} / day
          </div>
          <div className="text-xs text-[var(--text-soft)] mt-1.5 tabular-nums">
            {biMonthlyKwh.toFixed(1)} kWh per 2-month EAC bill
          </div>
        </Card>

        <Card className="p-5">
          <div className="flex items-center justify-between text-[var(--text-soft)] mb-3">
            <span className="font-mono text-[11px] uppercase tracking-[0.12em]">Yearly cost</span>
            <Sparkles className="w-4 h-4 accent-text" />
          </div>
          <div className="flex items-baseline gap-1 mb-2">
            <span className="text-3xl font-semibold tabular-nums text-[var(--text)]">€{yearlyEur.toFixed(2)}</span>
          </div>
          <div className="text-xs text-[var(--text-muted)] tabular-nums">
            {yearlyKwh.toFixed(0)} kWh / year
          </div>
          <div className="text-xs text-[var(--text-soft)] mt-1.5 tabular-nums">
            All-in €{rate.allInPerKwh.toFixed(4)} / kWh
          </div>
        </Card>

        <Card className="p-5">
          <div className="flex items-center justify-between text-[var(--text-soft)] mb-3">
            <span className="font-mono text-[11px] uppercase tracking-[0.12em]">Carbon &amp; UPS</span>
            <Leaf className="w-4 h-4 text-emerald-400" />
          </div>
          <div className="flex items-baseline gap-1.5 mb-2">
            <span className="text-3xl font-semibold tabular-nums text-[var(--text)]">{yearlyKgCo2.toFixed(0)}</span>
            <span className="text-xs text-[var(--text-muted)]">kg CO₂/yr</span>
          </div>
          <div className="text-xs text-[var(--text-muted)] tabular-nums">
            ~{treesNeeded.toFixed(1)} trees to offset
          </div>
          <div className="text-xs text-[var(--text-soft)] mt-1.5 tabular-nums">
            UPS runtime ~{upsMinutes} min ({cfg.upsWh} Wh)
          </div>
        </Card>
      </div>

      {/* 24h Power Draw Chart */}
      <Card>
        <CardHeader
          eyebrow="24-hour curve"
          title="Estimated wall power draw"
          description="Computed from your server's real CPU samples in NEXUS (approximate unless using a smart plug reading)."
          action={
            <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
              <Badge tone="slate">Min {minWatts.toFixed(1)} W</Badge>
              <Badge tone="cyan">Avg {avgWatts.toFixed(1)} W</Badge>
              <Badge tone="amber">Max {maxWatts.toFixed(1)} W</Badge>
            </div>
          }
        />
        {powerSeries.length >= 2 ? (
          <div style={{ width: '100%', height: 220 }}>
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={powerSeries} margin={{ top: 10, right: 12, left: -12, bottom: 0 }}>
                <defs>
                  <linearGradient id="nxPowerGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--accent)" stopOpacity={0.22} />
                    <stop offset="100%" stopColor="var(--accent)" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid stroke="var(--chart-grid)" strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="label" tick={{ fill: 'var(--chart-tick)', fontSize: 11 }} axisLine={false} tickLine={false} minTickGap={40} />
                <YAxis tick={{ fill: 'var(--chart-tick)', fontSize: 11 }} axisLine={false} tickLine={false} tickFormatter={(v) => `${v}W`} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: 'var(--panel)',
                    border: '1px solid var(--border-strong)',
                    borderRadius: '10px',
                    color: 'var(--text)',
                    fontSize: '12px',
                  }}
                  formatter={(v: any, name: any) => [name === 'watts' ? `${v} W` : `${v}%`, name === 'watts' ? 'Wall draw' : 'CPU']}
                />
                <Area type="monotone" dataKey="watts" stroke="var(--accent)" strokeWidth={1.9} fill="url(#nxPowerGrad)" dot={false} />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        ) : (
          <div className="py-10 text-center text-sm text-[var(--text-muted)] rounded-xl border border-dashed border-[var(--border-strong)]">
            Waiting for a couple of CPU metric samples (recorded every minute) to plot your power curve.
          </div>
        )}
      </Card>

      {/* Calibration + EAC Tariff */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        {/* Hardware Calibration */}
        <Card>
          <CardHeader
            eyebrow="Hardware"
            title="Power draw calibration"
            description="Pick a preset, enter idle/peak watts, or override with a Tapo/Shelly/Kill-A-Watt reading."
            action={
              <div className="flex items-center p-0.5 rounded-lg bg-[var(--panel-2)] border border-[var(--border)]">
                {(['estimate', 'measured'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => update('mode', m)}
                    className={cn(
                      'px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer transition-colors',
                      cfg.mode === m ? 'accent-btn' : 'text-[var(--text-muted)] hover:text-[var(--text)]'
                    )}
                  >
                    {m === 'estimate' ? 'Estimate' : 'Smart plug'}
                  </button>
                ))}
              </div>
            }
          />
          {cfg.mode === 'estimate' ? (
            <div className="space-y-4">
              <div className="flex flex-wrap gap-2">
                {HARDWARE_PRESETS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => setCfg((prev) => ({ ...prev, preset: p.id, idleWatts: p.idle, loadWatts: p.load, psuEfficiency: p.eff }))}
                    className={cn(
                      'px-3 py-1.5 rounded-lg text-xs font-medium border cursor-pointer transition-colors',
                      cfg.preset === p.id ? 'accent-pill' : 'bg-[var(--panel-2)] border-[var(--border)] text-[var(--text-muted)] hover:text-[var(--text)]'
                    )}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
              <div className="grid grid-cols-2 gap-3 items-start">
                <Field label="Idle watts (DC)">
                  <input className="nexus-input tabular-nums" type="number" min={1} max={1000} step={1} value={cfg.idleWatts} onChange={(e) => setCfg((prev) => ({ ...prev, preset: 'custom', idleWatts: Number(e.target.value) }))} />
                </Field>
                <Field label="Full load watts (DC)">
                  <input className="nexus-input tabular-nums" type="number" min={1} max={2000} step={1} value={cfg.loadWatts} onChange={(e) => setCfg((prev) => ({ ...prev, preset: 'custom', loadWatts: Number(e.target.value) }))} />
                </Field>
                <Field label="Extra drives / USB (W)" hint="e.g. +6W per 3.5″ HDD">
                  <input className="nexus-input tabular-nums" type="number" min={0} max={500} step={0.5} value={cfg.extraWatts} onChange={(e) => update('extraWatts', Number(e.target.value))} />
                </Field>
                <Field label="PSU efficiency (%)" hint="Gold ≈ 90% · SFF ≈ 85%">
                  <input className="nexus-input tabular-nums" type="number" min={50} max={99} step={1} value={cfg.psuEfficiency} onChange={(e) => update('psuEfficiency', Number(e.target.value))} />
                </Field>
                <Field label="Hours running / day" className="col-span-2">
                  <div className="flex items-center gap-3">
                    <input className="flex-1 accent-[var(--accent)]" type="range" min={1} max={24} value={cfg.hoursPerDay} onChange={(e) => update('hoursPerDay', Number(e.target.value))} />
                    <span className="font-mono text-xs text-[var(--text)] w-12 text-right tabular-nums">{cfg.hoursPerDay}h/d</span>
                  </div>
                </Field>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="flex items-start gap-2.5 p-3 rounded-xl bg-[var(--panel-2)] border border-[var(--border)] text-xs text-[var(--text-muted)]">
                <Plug className="w-4 h-4 accent-text shrink-0 mt-0.5" />
                <span>Enter the real watts shown on your smart plug (e.g. Tapo P110, Shelly Plug, or Kill-A-Watt). PSU losses are already included in wall readings.</span>
              </div>
              <div className="grid grid-cols-2 gap-3 items-start">
                <Field label="Measured wall watts (W)">
                  <input className="nexus-input tabular-nums" type="number" min={0} max={3000} step={0.5} value={cfg.measuredWatts} onChange={(e) => update('measuredWatts', Number(e.target.value))} />
                </Field>
                <Field label="Hours running / day">
                  <input className="nexus-input tabular-nums" type="number" min={1} max={24} step={0.5} value={cfg.hoursPerDay} onChange={(e) => update('hoursPerDay', Number(e.target.value))} />
                </Field>
              </div>
            </div>
          )}
        </Card>

        {/* Cyprus EAC Tariff 01 */}
        <Card>
          <CardHeader
            eyebrow="Cyprus · ΑΗΚ"
            title="EAC Domestic Tariff 01"
            description="2026 baseline charges (editable to match your latest bill — fuel adjustment changes monthly)."
            action={
              <div className="flex items-center p-0.5 rounded-lg bg-[var(--panel-2)] border border-[var(--border)]">
                {(['eac', 'flat'] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => update('tariffMode', m)}
                    className={cn(
                      'px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer transition-colors',
                      cfg.tariffMode === m ? 'accent-btn' : 'text-[var(--text-muted)] hover:text-[var(--text)]'
                    )}
                  >
                    {m === 'eac' ? 'EAC Breakdown' : 'Flat €/kWh'}
                  </button>
                ))}
              </div>
            }
          />
          {cfg.tariffMode === 'eac' ? (
            <div className="space-y-4">
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 items-start">
                <Field label="Energy (€/kWh)">
                  <input className="nexus-input tabular-nums font-mono text-xs" type="number" step="0.0001" min={0} value={cfg.energyEur} onChange={(e) => update('energyEur', Number(e.target.value))} />
                </Field>
                <Field label="Network (€/kWh)">
                  <input className="nexus-input tabular-nums font-mono text-xs" type="number" step="0.0001" min={0} value={cfg.networkEur} onChange={(e) => update('networkEur', Number(e.target.value))} />
                </Field>
                <Field label="Fuel adj. (€/kWh)" hint="2026: ~0.024–0.097">
                  <input className="nexus-input tabular-nums font-mono text-xs" type="number" step="0.001" min={-0.1} max={0.5} value={cfg.fuelAdjEur} onChange={(e) => update('fuelAdjEur', Number(e.target.value))} />
                </Field>
                <Field label="PSO (€/kWh)">
                  <input className="nexus-input tabular-nums font-mono text-xs" type="number" step="0.0001" min={0} value={cfg.psoEur} onChange={(e) => update('psoEur', Number(e.target.value))} />
                </Field>
                <Field label="RES levy (€/kWh)" hint="VAT-exempt">
                  <input className="nexus-input tabular-nums font-mono text-xs" type="number" step="0.0001" min={0} value={cfg.resLevyEur} onChange={(e) => update('resLevyEur', Number(e.target.value))} />
                </Field>
                <Field label="Grid CO₂ (g/kWh)" hint="CY avg ≈ 505">
                  <input className="nexus-input tabular-nums font-mono text-xs" type="number" step="5" min={0} max={1200} value={cfg.carbonGPerKwh} onChange={(e) => update('carbonGPerKwh', Number(e.target.value))} />
                </Field>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[var(--border)]">
                <div className="flex items-center gap-1.5">
                  <span className="text-xs text-[var(--text-muted)] mr-1">VAT:</span>
                  {[5, 9, 19].map((v) => (
                    <button
                      key={v}
                      type="button"
                      onClick={() => update('vatPct', v)}
                      className={cn(
                        'px-2.5 py-1 rounded-lg text-xs font-mono border cursor-pointer',
                        cfg.vatPct === v ? 'accent-pill' : 'bg-[var(--panel-2)] border-[var(--border)] text-[var(--text-muted)]'
                      )}
                    >
                      {v}%
                    </button>
                  ))}
                </div>
                <label className="inline-flex items-center gap-2 text-xs text-[var(--text-muted)] cursor-pointer select-none">
                  <input type="checkbox" checked={cfg.includeFixed} onChange={(e) => update('includeFixed', e.target.checked)} className="accent-[var(--accent)]" />
                  Include fixed fees (€8.94 + VAT / 2 mo)
                </label>
              </div>
              <div className="flex items-center justify-between p-3 rounded-xl bg-[var(--panel-2)] border border-[var(--border)] text-xs">
                <span className="text-[var(--text-muted)]">Effective all-in rate</span>
                <strong className="font-mono text-sm accent-text tabular-nums">€{rate.allInPerKwh.toFixed(4)} / kWh</strong>
              </div>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-3">
              <Field label="Flat all-in rate (€/kWh)">
                <input className="nexus-input tabular-nums font-mono" type="number" step="0.005" min={0} value={cfg.flatRateEur} onChange={(e) => update('flatRateEur', Number(e.target.value))} />
              </Field>
              <Field label="Grid CO₂ (g/kWh)">
                <input className="nexus-input tabular-nums font-mono" type="number" step="5" min={0} value={cfg.carbonGPerKwh} onChange={(e) => update('carbonGPerKwh', Number(e.target.value))} />
              </Field>
            </div>
          )}
        </Card>
      </div>

      {/* Goodies Row */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Per-guest split */}
        <Card>
          <CardHeader eyebrow="Attribution" title="Active CPU share by guest" description="Splits active CPU watts above idle across running VMs & containers." />
          {guestRows.length ? (
            <div className="space-y-3">
              {guestRows.slice(0, 6).map(({ g, share, watts, monthEur }) => (
                <div key={g.id || `${g.type}:${g.node}:${g.vmid}`} className="space-y-1">
                  <div className="flex items-center justify-between text-xs gap-2">
                    <span className="font-medium text-[var(--text)] truncate">{g.name || `${g.type.toUpperCase()} ${g.vmid}`}</span>
                    <span className="font-mono text-[var(--text-muted)] tabular-nums shrink-0">
                      {watts.toFixed(1)}W · €{monthEur.toFixed(2)}/mo
                    </span>
                  </div>
                  <Meter value={share} tone="cyan" />
                </div>
              ))}
            </div>
          ) : (
            <p className="text-xs text-[var(--text-muted)]">No running guests reported.</p>
          )}
        </Card>

        {/* Savings what-if */}
        <Card>
          <CardHeader eyebrow="What-if" title="Power savings calculator" description="Yearly savings if you trim watts via C-states, powertop, or drive spindown." />
          <div className="divide-y divide-[var(--border)] text-xs">
            {[2, 5, 10, 15, 25].map((w) => {
              const savedKwh = (w * hours * 365) / 1000;
              const savedEur = savedKwh * rate.allInPerKwh;
              const savedKg = (savedKwh * Math.max(0, cfg.carbonGPerKwh)) / 1000;
              return (
                <div key={w} className="flex items-center justify-between py-2.5 tabular-nums">
                  <span className="text-[var(--text)] font-medium">Save {w} W</span>
                  <span className="font-mono text-emerald-400">
                    €{savedEur.toFixed(2)}/yr · {savedKg.toFixed(1)} kg CO₂
                  </span>
                </div>
              );
            })}
          </div>
        </Card>

        {/* UPS Runtime */}
        <Card>
          <CardHeader
            eyebrow="Outage buffer"
            title="UPS runtime estimator"
            description="Approximate battery runtime at current draw."
            action={<BatteryCharging className="w-4 h-4 accent-text" />}
          />
          <div className="space-y-3">
            <div className="flex flex-wrap gap-1.5">
              {UPS_PRESETS.map((p) => (
                <button
                  key={p.label}
                  type="button"
                  onClick={() => update('upsWh', p.wh)}
                  className={cn(
                    'px-2.5 py-1 rounded-lg text-xs border cursor-pointer',
                    cfg.upsWh === p.wh ? 'accent-pill' : 'bg-[var(--panel-2)] border-[var(--border)] text-[var(--text-muted)]'
                  )}
                >
                  {p.label}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Battery (Wh)">
                <input className="nexus-input tabular-nums text-xs" type="number" min={50} max={10000} value={cfg.upsWh} onChange={(e) => update('upsWh', Number(e.target.value))} />
              </Field>
              <Field label="Inverter eff. (%)">
                <input className="nexus-input tabular-nums text-xs" type="number" min={50} max={98} value={cfg.upsEfficiency} onChange={(e) => update('upsEfficiency', Number(e.target.value))} />
              </Field>
            </div>
            <div className="p-3.5 rounded-xl bg-[var(--panel-2)] border border-[var(--border)] text-center">
              <div className="font-mono text-[11px] uppercase text-[var(--text-soft)]">Estimated runtime</div>
              <div className="text-2xl font-semibold tabular-nums accent-text mt-1">
                {upsMinutes >= 60 ? `${Math.floor(upsMinutes / 60)}h ${upsMinutes % 60}m` : `~${upsMinutes} min`}
              </div>
              <div className="text-[11px] text-[var(--text-soft)] mt-0.5">at {liveWatts.toFixed(1)} W current draw</div>
            </div>
          </div>
        </Card>
      </div>

      {/* Footer note */}
      <div className="text-[11px] text-[var(--text-soft)] leading-relaxed px-1">
        Note: Cyprus EAC Domestic Tariff 01 defaults reflect 2026 baseline charges (5% temporary VAT through Mar 31, 2027; FAC fluctuates monthly). Carbon intensity defaults to 2025 annual avg (505 g CO₂e/kWh; use ~652 g for thermal evening peaks or ~320 g during sunny midday solar). All figures are saved locally in your browser and are estimates unless calibrated with a wall power meter.
      </div>
    </div>
  );
}
