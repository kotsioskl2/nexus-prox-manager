import React, { useEffect, useMemo, useState } from 'react';
import {
  BatteryCharging,
  ChevronDown,
  ChevronUp,
  Copy,
  Cpu,
  Euro,
  ExternalLink,
  Leaf,
  Plug,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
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
import { api } from '../lib/api';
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
  autoSyncEac: boolean;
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
  flatRateEur: 0.34,
  // EAC Cyprus Domestic Tariff Code 01 (Dec 2026 baseline, editable & auto-synced)
  energyEur: 0.1789,
  networkEur: 0.0393,
  fuelAdjEur: 0.0963, // Dec 2026: 9.63 c/kWh (Nov 2026: 9.73 c/kWh)
  psoEur: 0.0005,
  resLevyEur: 0.005, // VAT-exempt
  vatPct: 5, // Reduced residential electricity VAT in Cyprus (through Mar 31, 2027)
  includeFixed: false,
  fixedSupplyBiMonthly: 8.0,
  fixedMeterBiMonthly: 0.94,
  carbonGPerKwh: 505, // Cyprus grid 2025 avg gCO2e/kWh
  upsWh: 360, // ~600VA UPS usable estimate
  upsEfficiency: 85,
  autoSyncEac: true,
};

const FAC_PRESETS = [
  { label: 'Dec 2026 (9.63c)', val: 0.0963 },
  { label: 'Nov 2026 (9.73c)', val: 0.0973 },
  { label: '2026 avg (6.00c)', val: 0.06 },
  { label: '2026 low (2.38c)', val: 0.0238 },
];

const HARDWARE_PRESETS = [
  { id: 'mini', label: 'Mini PC (N100)', idle: 6, load: 20, eff: 90 },
  { id: 'prodesk', label: 'HP ProDesk SFF', idle: 12, load: 45, eff: 85 },
  { id: 'desktop', label: 'Desktop / Tower', idle: 35, load: 160, eff: 88 },
  { id: 'rack', label: 'Rack Server', idle: 90, load: 260, eff: 90 },
];

const UPS_PRESETS = [
  { label: '600VA', wh: 300 },
  { label: '850VA', wh: 420 },
  { label: '1000VA', wh: 550 },
  { label: '1500VA', wh: 820 },
];

const STORAGE_KEY = 'nexus_power_cfg_v2';
const LEGACY_STORAGE_KEY = 'nexus_power_cfg_v1';

export function formatRateEur(value: number): string {
  return (Math.round(((Number(value) || 0) + 1e-12) * 10000) / 10000).toFixed(4);
}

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

export function loadPowerConfig(): PowerConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') return { ...DEFAULT_POWER_CONFIG, ...parsed };
    }
    const legacyRaw = localStorage.getItem(LEGACY_STORAGE_KEY);
    if (legacyRaw) {
      const legacy = JSON.parse(legacyRaw);
      if (legacy && typeof legacy === 'object') {
        return {
          ...DEFAULT_POWER_CONFIG,
          mode: legacy.mode === 'measured' ? 'measured' : 'estimate',
          preset: typeof legacy.preset === 'string' ? legacy.preset : DEFAULT_POWER_CONFIG.preset,
          idleWatts: Number(legacy.idleWatts) || DEFAULT_POWER_CONFIG.idleWatts,
          loadWatts: Number(legacy.loadWatts) || DEFAULT_POWER_CONFIG.loadWatts,
          extraWatts: Number(legacy.extraWatts) || 0,
          psuEfficiency: Number(legacy.psuEfficiency) || DEFAULT_POWER_CONFIG.psuEfficiency,
          measuredWatts: Number(legacy.measuredWatts) || DEFAULT_POWER_CONFIG.measuredWatts,
          hoursPerDay: Number(legacy.hoursPerDay) || 24,
          includeFixed: Boolean(legacy.includeFixed),
          upsWh: Number(legacy.upsWh) || DEFAULT_POWER_CONFIG.upsWh,
          upsEfficiency: Number(legacy.upsEfficiency) || DEFAULT_POWER_CONFIG.upsEfficiency,
        };
      }
    }
  } catch {
    // ignore storage errors
  }
  return DEFAULT_POWER_CONFIG;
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
  const [cfg, setCfg] = useState<PowerConfig>(loadPowerConfig);
  const [syncing, setSyncing] = useState(false);
  const [showDetails, setShowDetails] = useState(false);
  const [syncMeta, setSyncMeta] = useState<{ source: string; month: string; sourceUrl?: string } | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(cfg));
    } catch {
      // ignore storage errors
    }
  }, [cfg]);

  async function syncEacRate(force = false) {
    setSyncing(true);
    try {
      const res = await api<any>(`/api/power/eac-rate${force ? '?refresh=1' : ''}`);
      const t = res?.tariff;
      if (!t) throw new Error('No EAC tariff data available.');
      setCfg((prev) => ({
        ...prev,
        energyEur: t.energyEur,
        networkEur: t.networkEur,
        fuelAdjEur: t.fuelAdjEur,
        psoEur: t.psoEur,
        resLevyEur: t.resLevyEur,
        vatPct: t.vatPct,
        fixedSupplyBiMonthly: t.fixedSupplyBiMonthly,
        fixedMeterBiMonthly: t.fixedMeterBiMonthly,
        carbonGPerKwh: t.carbonGPerKwh,
      }));
      setSyncMeta({ source: res.source || 'bundled', month: t.effectiveMonth || '', sourceUrl: t.sourceUrl });
      if (force) {
        const syncedRate =
          (t.energyEur + t.networkEur + t.fuelAdjEur + t.psoEur) * (1 + t.vatPct / 100) +
          t.resLevyEur;
        toast(`Updated ΑΗΚ rate (${t.effectiveMonth || 'latest'} · €${formatRateEur(syncedRate)}/kWh).`);
      }
    } catch (err: any) {
      if (force) toast(err?.message || 'Could not update ΑΗΚ rate.', 'error');
    } finally {
      setSyncing(false);
    }
  }

  useEffect(() => {
    if (!cfg.autoSyncEac) return;
    syncEacRate(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cfg.autoSyncEac]);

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
  const treesNeeded = yearlyKgCo2 / 21;

  const upsMinutes =
    liveWatts > 0
      ? Math.round(
          ((Math.max(0, Number(cfg.upsWh) || 0) *
            (Math.max(50, Math.min(100, Number(cfg.upsEfficiency) || 85)) / 100)) /
            liveWatts) *
            60
        )
      : 0;

  const guests = (overview?.resources || []).filter((r) => r.type === 'qemu' || r.type === 'lxc');
  const runningGuests = guests.filter((g) => String(g.status || '').toLowerCase() === 'running');
  const guestCpuTotal = runningGuests.reduce((sum, g) => sum + Math.max(0, Number(g.cpu || 0)), 0);
  const eff = Math.max(0.5, Math.min(1, (Number(cfg.psuEfficiency) || 85) / 100));
  const activeCpuWallWatts =
    cfg.mode === 'measured'
      ? liveWatts * 0.4
      : Math.max(0, (liveCpuPct / 100) * Math.max(0, cfg.loadWatts - cfg.idleWatts)) / eff;
  const guestRows = runningGuests
    .map((g) => {
      const share =
        guestCpuTotal > 0 ? Math.max(0, Number(g.cpu || 0)) / guestCpuTotal : 1 / Math.max(1, runningGuests.length);
      const watts = activeCpuWallWatts * share;
      const monthEur = ((watts * hours * 30.4375) / 1000) * rate.allInPerKwh;
      return { g, share: share * 100, watts, monthEur };
    })
    .sort((a, b) => b.watts - a.watts);

  function copySummary() {
    const text = [
      `NEXUS Power Summary (${primaryNode?.node || 'Proxmox'})`,
      `Mode: ${cfg.mode === 'measured' ? 'Smart plug (fixed watts)' : 'Estimated from CPU load'}`,
      `Power draw: ${liveWatts.toFixed(1)} W (24h avg ${avgWatts.toFixed(1)} W)`,
      `Cyprus ΑΗΚ rate: €${formatRateEur(rate.allInPerKwh)}/kWh`,
      `Cost: €${monthlyEur.toFixed(2)}/month · €${biMonthlyEur.toFixed(2)} per 2-month bill · €${yearlyEur.toFixed(2)}/year`,
      `Usage: ${monthlyKwh.toFixed(1)} kWh/month · ${biMonthlyKwh.toFixed(1)} kWh per 2 months`,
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
          <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-muted)] mb-1.5">
            <span className="inline-flex items-center gap-1.5">
              <Zap className="w-3.5 h-3.5 accent-text" />
              Cyprus electricity (ΑΗΚ)
            </span>
            {syncMeta && (
              <Badge tone={syncMeta.source === 'remote' ? 'green' : 'slate'}>
                {syncMeta.source === 'remote' ? 'Synced' : 'Bundled'}
                {syncMeta.month ? ` · ${syncMeta.month}` : ''}
              </Badge>
            )}
          </div>
          <h1 className="text-3xl font-semibold tracking-tight text-[var(--text)]">
            Power &amp; Cost
          </h1>
          <p className="text-sm text-[var(--text-muted)] mt-1">
            A simple estimate of how much electricity your server uses and costs.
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
              toast('Reset to default estimate.', 'info');
            }}
          >
            <RotateCcw className="w-3.5 h-3.5" /> Reset
          </Button>
        </div>
      </div>

      {/* 3 Simple Hero Numbers */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <Card className="p-5">
          <div className="flex items-center justify-between text-[var(--text-soft)] mb-3">
            <span className="font-mono text-[11px] uppercase tracking-[0.12em]">Per month</span>
            <Euro className="w-4 h-4 text-amber-400" />
          </div>
          <div className="flex items-baseline gap-1 mb-2">
            <span className="text-4xl font-semibold tabular-nums text-[var(--text)]">€{monthlyEur.toFixed(2)}</span>
          </div>
          <div className="text-xs text-[var(--text-muted)] tabular-nums">
            €{dailyEur.toFixed(2)} / day · €{yearlyEur.toFixed(2)} / year
          </div>
        </Card>

        <Card className="p-5">
          <div className="flex items-center justify-between text-[var(--text-soft)] mb-3">
            <span className="font-mono text-[11px] uppercase tracking-[0.12em]">2-month ΑΗΚ bill</span>
            <Euro className="w-4 h-4 accent-text" />
          </div>
          <div className="flex items-baseline gap-1 mb-2">
            <span className="text-4xl font-semibold tabular-nums text-[var(--text)]">€{biMonthlyEur.toFixed(2)}</span>
          </div>
          <div className="text-xs text-[var(--text-muted)] tabular-nums">
            {biMonthlyKwh.toFixed(1)} kWh · €{formatRateEur(rate.allInPerKwh)} / kWh
          </div>
        </Card>

        <Card className="p-5">
          <div className="flex items-center justify-between text-[var(--text-soft)] mb-3">
            <span className="font-mono text-[11px] uppercase tracking-[0.12em]">Power right now</span>
            <Zap className="w-4 h-4 accent-text" />
          </div>
          <div className="flex items-baseline gap-1.5 mb-2">
            <span className="text-4xl font-semibold tabular-nums text-[var(--text)]">{liveWatts.toFixed(1)}</span>
            <span className="text-sm text-[var(--text-muted)]">W</span>
          </div>
          <Meter
            value={Math.min(100, (liveWatts / Math.max(1, cfg.mode === 'measured' ? Math.max(liveWatts, 100) : cfg.loadWatts / eff)) * 100)}
            tone="cyan"
          />
          <div className="text-xs text-[var(--text-soft)] mt-2.5 tabular-nums">
            {cfg.mode === 'measured'
              ? 'Fixed smart-plug number'
              : `24h avg ${avgWatts.toFixed(1)} W · CPU ${Math.round(liveCpuPct)}%`}
          </div>
        </Card>
      </div>

      {/* One Simple Question */}
      <Card>
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-4">
          <div>
            <h2 className="text-base font-semibold text-[var(--text)]">Do you have a smart plug?</h2>
            <p className="text-xs text-[var(--text-muted)] mt-0.5">
              Choose how NEXUS should figure out your server&apos;s watts.
            </p>
          </div>
          <div className="inline-flex p-1 rounded-xl bg-[var(--panel-2)] border border-[var(--border)] self-start">
            <button
              type="button"
              onClick={() => update('mode', 'estimate')}
              className={cn(
                'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer transition-colors',
                cfg.mode === 'estimate' ? 'accent-btn' : 'text-[var(--text-muted)] hover:text-[var(--text)]'
              )}
            >
              <Cpu className="w-3.5 h-3.5" /> No, estimate for me
            </button>
            <button
              type="button"
              onClick={() => update('mode', 'measured')}
              className={cn(
                'inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer transition-colors',
                cfg.mode === 'measured' ? 'accent-btn' : 'text-[var(--text-muted)] hover:text-[var(--text)]'
              )}
            >
              <Plug className="w-3.5 h-3.5" /> Yes, enter watts
            </button>
          </div>
        </div>

        {cfg.mode === 'estimate' ? (
          <div className="space-y-3">
            <div className="flex flex-wrap gap-2">
              {HARDWARE_PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  onClick={() =>
                    setCfg((prev) => ({
                      ...prev,
                      preset: p.id,
                      idleWatts: p.idle,
                      loadWatts: p.load,
                      psuEfficiency: p.eff,
                    }))
                  }
                  className={cn(
                    'px-3 py-1.5 rounded-lg text-xs font-medium border cursor-pointer transition-colors',
                    cfg.preset === p.id
                      ? 'accent-pill'
                      : 'bg-[var(--panel-2)] border-[var(--border)] text-[var(--text-muted)] hover:text-[var(--text)]'
                  )}
                >
                  {p.label}
                </button>
              ))}
            </div>
            <p className="text-xs text-[var(--text-muted)] leading-relaxed">
              Assumes <strong>{cfg.idleWatts} W</strong> when idle up to <strong>{cfg.loadWatts} W</strong> at full CPU
              {cfg.extraWatts > 0 ? ` (+${cfg.extraWatts} W for extra drives)` : ''}. At{' '}
              <strong>{avgWatts.toFixed(1)} W</strong> average running {hours}h/day, that&apos;s{' '}
              <strong>{monthlyKwh.toFixed(1)} kWh/month</strong> ({biMonthlyKwh.toFixed(1)} kWh per 2-month ΑΗΚ bill).
            </p>
          </div>
        ) : (
          <div className="flex flex-col sm:flex-row sm:items-end gap-4">
            <div className="w-full sm:w-52">
              <Field label="Watts on your plug (W)">
                <input
                  className="nexus-input tabular-nums text-sm"
                  type="number"
                  min={0}
                  max={3000}
                  step={0.5}
                  value={cfg.measuredWatts}
                  onChange={(e) => update('measuredWatts', Number(e.target.value))}
                />
              </Field>
            </div>
            <p className="text-xs text-[var(--text-muted)] leading-relaxed pb-1.5">
              Type the watts shown on your wall meter (e.g. Tapo P110 or Shelly Plug). At{' '}
              <strong>{avgWatts.toFixed(1)} W</strong> running {hours}h/day, that&apos;s{' '}
              <strong>{monthlyKwh.toFixed(1)} kWh/month</strong> ({biMonthlyKwh.toFixed(1)} kWh per 2-month ΑΗΚ bill).
            </p>
          </div>
        )}
      </Card>

      {/* 24h Power Graph */}
      <Card>
        <CardHeader
          eyebrow="Last 24 hours"
          title="Power used"
          description={
            cfg.mode === 'measured'
              ? 'Flat line because you entered a fixed smart-plug number. Switch to "No, estimate for me" to follow CPU.'
              : 'Moves up and down automatically with your server CPU.'
          }
          action={
            <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
              <Badge tone="slate">Min {minWatts.toFixed(1)} W</Badge>
              <Badge tone="cyan">Avg {avgWatts.toFixed(1)} W</Badge>
              <Badge tone="amber">Max {maxWatts.toFixed(1)} W</Badge>
            </div>
          }
        />
        {powerSeries.length >= 2 ? (
          <div style={{ width: '100%', height: 210 }}>
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={powerSeries} margin={{ top: 10, right: 12, left: -12, bottom: 0 }}>
                <defs>
                  <linearGradient id="nxPowerGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor="var(--accent)" stopOpacity={0.22} />
                    <stop offset="100%" stopColor="var(--accent)" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid stroke="var(--chart-grid)" strokeDasharray="3 3" vertical={false} />
                <XAxis
                  dataKey="label"
                  tick={{ fill: 'var(--chart-tick)', fontSize: 11 }}
                  axisLine={false}
                  tickLine={false}
                  minTickGap={40}
                />
                <YAxis
                  tick={{ fill: 'var(--chart-tick)', fontSize: 11 }}
                  axisLine={false}
                  tickLine={false}
                  tickFormatter={(v) => `${v}W`}
                />
                <Tooltip
                  contentStyle={{
                    backgroundColor: 'var(--panel)',
                    border: '1px solid var(--border-strong)',
                    borderRadius: '10px',
                    color: 'var(--text)',
                    fontSize: '12px',
                  }}
                  formatter={(v: any, name: any) => [
                    name === 'watts' ? `${v} W` : `${v}%`,
                    name === 'watts' ? 'Power' : 'CPU',
                  ]}
                />
                <Area
                  type="monotone"
                  dataKey="watts"
                  stroke="var(--accent)"
                  strokeWidth={1.9}
                  fill="url(#nxPowerGrad)"
                  dot={false}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        ) : (
          <div className="py-10 text-center text-sm text-[var(--text-muted)] rounded-xl border border-dashed border-[var(--border-strong)]">
            Waiting for a couple of CPU samples (saved every minute) to draw the chart.
          </div>
        )}
      </Card>

      {/* Collapsible Advanced Drawer */}
      <div>
        <button
          type="button"
          onClick={() => setShowDetails((v) => !v)}
          aria-expanded={showDetails}
          className="w-full flex items-center justify-between gap-3 px-4 py-3 rounded-xl bg-[var(--panel)] border border-[var(--border)] hover:border-[var(--border-strong)] text-sm font-medium text-[var(--text)] cursor-pointer transition-colors"
        >
          <span className="inline-flex items-center gap-2">
            <SlidersHorizontal className="w-4 h-4 accent-text" />
            {showDetails ? 'Hide ΑΗΚ bill details & extras' : 'Show ΑΗΚ bill details & extras'}
          </span>
          <span className="inline-flex items-center gap-2 text-xs font-normal text-[var(--text-muted)]">
            Rates, extra drives, CO₂, UPS
            {showDetails ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
          </span>
        </button>

        {showDetails && (
          <div className="space-y-4 mt-4 animate-in">
            {/* Tariff + Fine-tune */}
            <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
              <Card>
                <CardHeader
                  eyebrow="Cyprus · ΑΗΚ"
                  title="EAC Domestic Tariff 01"
                  description="Line items from your ΑΗΚ bill (auto-updated when synced)."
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
                    <div className="flex flex-wrap items-center justify-between gap-2 pb-2 border-b border-[var(--border)]">
                      <label className="inline-flex items-center gap-2 text-xs text-[var(--text)] cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={cfg.autoSyncEac}
                          onChange={(e) => update('autoSyncEac', e.target.checked)}
                          className="accent-[var(--accent)]"
                        />
                        Auto-sync EAC tariff
                      </label>
                      <div className="flex items-center gap-2">
                        <Button size="sm" variant="ghost" disabled={syncing} onClick={() => syncEacRate(true)}>
                          <RefreshCw className={cn('w-3.5 h-3.5', syncing && 'animate-spin')} />
                          {syncing ? 'Syncing…' : 'Sync now'}
                        </Button>
                        <a
                          href={
                            syncMeta?.sourceUrl ||
                            'https://www.eac.com.cy/EN/RegulatedActivities/Supply/tariffs/Pages/Fuel-price-adjustment.aspx'
                          }
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 text-[11px] accent-text hover:underline"
                        >
                          EAC <ExternalLink className="w-3 h-3" />
                        </a>
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {FAC_PRESETS.map((p) => (
                        <button
                          key={p.label}
                          type="button"
                          onClick={() => setCfg((prev) => ({ ...prev, autoSyncEac: false, fuelAdjEur: p.val }))}
                          className={cn(
                            'px-2 py-1 rounded-lg text-[11px] font-mono border cursor-pointer',
                            Math.abs(cfg.fuelAdjEur - p.val) < 0.0002
                              ? 'accent-pill'
                              : 'bg-[var(--panel-2)] border-[var(--border)] text-[var(--text-muted)]'
                          )}
                        >
                          {p.label}
                        </button>
                      ))}
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 items-start">
                      <Field label="Energy (€/kWh)">
                        <input
                          className="nexus-input tabular-nums font-mono text-xs"
                          type="number"
                          step="0.0001"
                          min={0}
                          value={cfg.energyEur}
                          onChange={(e) => setCfg((prev) => ({ ...prev, autoSyncEac: false, energyEur: Number(e.target.value) }))}
                        />
                      </Field>
                      <Field label="Network (€/kWh)">
                        <input
                          className="nexus-input tabular-nums font-mono text-xs"
                          type="number"
                          step="0.0001"
                          min={0}
                          value={cfg.networkEur}
                          onChange={(e) => setCfg((prev) => ({ ...prev, autoSyncEac: false, networkEur: Number(e.target.value) }))}
                        />
                      </Field>
                      <Field label="Fuel adj. (€/kWh)" hint="2026: ~0.024–0.097">
                        <input
                          className="nexus-input tabular-nums font-mono text-xs"
                          type="number"
                          step="0.001"
                          min={-0.1}
                          max={0.5}
                          value={cfg.fuelAdjEur}
                          onChange={(e) => setCfg((prev) => ({ ...prev, autoSyncEac: false, fuelAdjEur: Number(e.target.value) }))}
                        />
                      </Field>
                      <Field label="PSO (€/kWh)">
                        <input
                          className="nexus-input tabular-nums font-mono text-xs"
                          type="number"
                          step="0.0001"
                          min={0}
                          value={cfg.psoEur}
                          onChange={(e) => setCfg((prev) => ({ ...prev, autoSyncEac: false, psoEur: Number(e.target.value) }))}
                        />
                      </Field>
                      <Field label="RES levy (€/kWh)" hint="VAT-exempt">
                        <input
                          className="nexus-input tabular-nums font-mono text-xs"
                          type="number"
                          step="0.0001"
                          min={0}
                          value={cfg.resLevyEur}
                          onChange={(e) => setCfg((prev) => ({ ...prev, autoSyncEac: false, resLevyEur: Number(e.target.value) }))}
                        />
                      </Field>
                      <Field label="Grid CO₂ (g/kWh)" hint="CY avg ≈ 505">
                        <input
                          className="nexus-input tabular-nums font-mono text-xs"
                          type="number"
                          step="5"
                          min={0}
                          max={1200}
                          value={cfg.carbonGPerKwh}
                          onChange={(e) => update('carbonGPerKwh', Number(e.target.value))}
                        />
                      </Field>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[var(--border)]">
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs text-[var(--text-muted)] mr-1">VAT:</span>
                        {[5, 9, 19].map((v) => (
                          <button
                            key={v}
                            type="button"
                            onClick={() => setCfg((prev) => ({ ...prev, autoSyncEac: false, vatPct: v }))}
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
                        <input
                          type="checkbox"
                          checked={cfg.includeFixed}
                          onChange={(e) => update('includeFixed', e.target.checked)}
                          className="accent-[var(--accent)]"
                        />
                        Include fixed fees (€8.94 + VAT / 2 mo)
                      </label>
                    </div>
                    <div className="flex items-center justify-between p-3 rounded-xl bg-[var(--panel-2)] border border-[var(--border)] text-xs">
                      <span className="text-[var(--text-muted)]">Effective all-in rate</span>
                      <strong className="font-mono text-sm accent-text tabular-nums">€{formatRateEur(rate.allInPerKwh)} / kWh</strong>
                    </div>
                  </div>
                ) : (
                  <div className="grid grid-cols-2 gap-3">
                    <Field label="Flat all-in rate (€/kWh)">
                      <input
                        className="nexus-input tabular-nums font-mono"
                        type="number"
                        step="0.005"
                        min={0}
                        value={cfg.flatRateEur}
                        onChange={(e) => update('flatRateEur', Number(e.target.value))}
                      />
                    </Field>
                    <Field label="Grid CO₂ (g/kWh)">
                      <input
                        className="nexus-input tabular-nums font-mono"
                        type="number"
                        step="5"
                        min={0}
                        value={cfg.carbonGPerKwh}
                        onChange={(e) => update('carbonGPerKwh', Number(e.target.value))}
                      />
                    </Field>
                  </div>
                )}
              </Card>

              <Card>
                <CardHeader
                  eyebrow="Fine-tune"
                  title="Hardware & schedule"
                  description="Only needed if your server has extra spinning drives or doesn't run 24/7."
                />
                <div className="grid grid-cols-2 gap-3 items-start">
                  <Field label="Idle watts (DC)">
                    <input
                      className="nexus-input tabular-nums"
                      type="number"
                      min={1}
                      max={1000}
                      step={1}
                      value={cfg.idleWatts}
                      onChange={(e) => setCfg((prev) => ({ ...prev, preset: 'custom', idleWatts: Number(e.target.value) }))}
                    />
                  </Field>
                  <Field label="Full load watts (DC)">
                    <input
                      className="nexus-input tabular-nums"
                      type="number"
                      min={1}
                      max={2000}
                      step={1}
                      value={cfg.loadWatts}
                      onChange={(e) => setCfg((prev) => ({ ...prev, preset: 'custom', loadWatts: Number(e.target.value) }))}
                    />
                  </Field>
                  <Field label="Extra drives / USB (W)" hint="e.g. +6W per 3.5″ HDD">
                    <input
                      className="nexus-input tabular-nums"
                      type="number"
                      min={0}
                      max={500}
                      step={0.5}
                      value={cfg.extraWatts}
                      onChange={(e) => update('extraWatts', Number(e.target.value))}
                    />
                  </Field>
                  <Field label="PSU efficiency (%)" hint="Gold ≈ 90% · SFF ≈ 85%">
                    <input
                      className="nexus-input tabular-nums"
                      type="number"
                      min={50}
                      max={99}
                      step={1}
                      value={cfg.psuEfficiency}
                      onChange={(e) => update('psuEfficiency', Number(e.target.value))}
                    />
                  </Field>
                  <Field label="Hours running / day" className="col-span-2">
                    <div className="flex items-center gap-3">
                      <input
                        className="flex-1 accent-[var(--accent)]"
                        type="range"
                        min={1}
                        max={24}
                        value={cfg.hoursPerDay}
                        onChange={(e) => update('hoursPerDay', Number(e.target.value))}
                      />
                      <span className="font-mono text-xs text-[var(--text)] w-12 text-right tabular-nums">{cfg.hoursPerDay}h/d</span>
                    </div>
                  </Field>
                </div>
              </Card>
            </div>

            {/* Extras Grid */}
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
              <Card>
                <CardHeader
                  eyebrow="Guests"
                  title="Which uses more power?"
                  description="Splits active CPU watts across running VMs & containers."
                />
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

              <Card>
                <CardHeader
                  eyebrow="Savings"
                  title="What if you used less?"
                  description="Yearly savings per extra watt trimmed."
                />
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

              <Card>
                <CardHeader
                  eyebrow="Battery backup"
                  title="UPS runtime"
                  description="Rough runtime during a power cut."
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
                      <input
                        className="nexus-input tabular-nums text-xs"
                        type="number"
                        min={50}
                        max={10000}
                        value={cfg.upsWh}
                        onChange={(e) => update('upsWh', Number(e.target.value))}
                      />
                    </Field>
                    <Field label="Inverter eff. (%)">
                      <input
                        className="nexus-input tabular-nums text-xs"
                        type="number"
                        min={50}
                        max={98}
                        value={cfg.upsEfficiency}
                        onChange={(e) => update('upsEfficiency', Number(e.target.value))}
                      />
                    </Field>
                  </div>
                  <div className="p-3 rounded-xl bg-[var(--panel-2)] border border-[var(--border)] text-center">
                    <div className="font-mono text-[11px] uppercase text-[var(--text-soft)]">Est. runtime</div>
                    <div className="text-xl font-semibold tabular-nums accent-text mt-1">
                      {upsMinutes >= 60 ? `${Math.floor(upsMinutes / 60)}h ${upsMinutes % 60}m` : `~${upsMinutes} min`}
                    </div>
                    <div className="text-[11px] text-[var(--text-soft)] mt-0.5">at {liveWatts.toFixed(1)} W</div>
                  </div>
                </div>
              </Card>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--text-soft)] leading-relaxed px-1">
              <Leaf className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              <span>
                Est. carbon footprint: <strong>{yearlyKgCo2.toFixed(0)} kg CO₂/yr</strong> (~{treesNeeded.toFixed(1)} trees). Cyprus ΑΗΚ defaults use 2026 baseline rates (5% VAT through Mar 31, 2027). Saved locally in your browser.
              </span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
