import React, { useMemo, useState } from 'react';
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
import { cn, formatDateTime, formatPercent, pickPrimaryNode, withGaps } from '../lib/format';
import { copyText } from '../lib/clipboard';
import {
  DAYS_PER_MONTH,
  DEFAULT_POWER_CONFIG,
  HARDWARE_PRESETS,
  UPS_PRESETS,
  applyTariff,
  computeEffectiveRateEur,
  estimateCost,
  estimateWallWatts,
  formatRateEur,
  formatTariffMonth,
  hasCpuReading,
  isTariffOutdated,
  nodeCpuPercent,
  runningGuests,
  runningHours,
  splitGuestPower,
  upsRuntimeMinutes,
  type PowerConfig,
} from '../lib/power';
import { billedCpuPercent, useCpuHistory, useGuestAverages, usePowerConfig } from '../lib/usePower';
import type { ConnectionState } from '../components/AppShell';
import { timeAxis, timeLabel } from '../components/Charts';
import { Badge, Button, Card, CardHeader, Field, Meter } from '../components/ui';
import type { OverviewResponse, ProxmoxNode, ProxmoxResource } from '../types';

const EAC_URL = 'https://www.eac.com.cy/EN/RegulatedActivities/Supply/tariffs/Pages/Fuel-price-adjustment.aspx';

const FAC_PRESETS = [
  { label: 'Dec 2026 (9.63c)', val: 0.0963 },
  { label: 'Nov 2026 (9.73c)', val: 0.0973 },
  { label: 'May 2026 (2.38c)', val: 0.0238 },
];

/** What the cost figures are averaged over, in plain words. */
function describeAverage(measured: boolean, average: { days: number } | null): string {
  if (measured) return 'your smart-plug number';
  if (!average) return 'the current moment (no history yet)';
  const hours = Math.max(1, Math.round(average.days * 24));
  return hours >= 48 ? `the last ${Math.round(average.days)} days` : `the last ${hours} hours`;
}

/** One line per running guest, and one for the rest of the bill. */
function GuestPower({
  node,
  guests,
  cfg,
  avgCpuPct,
  liveWatts,
  monthlyEur,
}: {
  node: ProxmoxNode;
  guests: ProxmoxResource[];
  cfg: PowerConfig;
  avgCpuPct: number | null;
  liveWatts: number;
  monthlyEur: number | null;
}) {
  const rows = splitGuestPower(node, guests, cfg, avgCpuPct, useGuestAverages(guests));
  const euro = (value: number | null) => (value === null ? '€—' : `€${value.toFixed(2)}/mo`);
  const restWatts = rows.reduce((rest, r) => rest - r.watts, liveWatts);
  const restEur = rows.reduce<number | null>((rest, r) => (rest === null || r.monthEur === null ? null : rest - r.monthEur), monthlyEur);
  if (!rows.length) return <p className="text-xs text-[var(--text-muted)]">No running guests reported.</p>;
  return (
    <div className="space-y-3">
      {rows.map(({ guest: g, share, watts, monthEur }) => (
        <div key={g.id || `${g.type}:${g.node}:${g.vmid}`} className="space-y-1">
          <div className="flex items-center justify-between text-xs gap-2">
            <span className="font-medium text-[var(--text)] truncate">{g.name || `${g.type.toUpperCase()} ${g.vmid}`}</span>
            <span className="font-mono text-[var(--text-muted)] tabular-nums shrink-0">
              {watts.toFixed(1)}W · {euro(monthEur)}
            </span>
          </div>
          <Meter value={share} tone="cyan" />
        </div>
      ))}
      <div className="flex items-center justify-between text-xs gap-2 pt-2 border-t border-[var(--border)]">
        <span className="text-[var(--text-muted)]">Server itself and everything else</span>
        <span className="font-mono text-[var(--text-muted)] tabular-nums shrink-0">
          {Math.max(0, restWatts).toFixed(1)}W · {euro(restEur && Math.max(0, restEur))}
        </span>
      </div>
    </div>
  );
}

export function PowerView({
  overview,
  connection,
  lastUpdated,
  toast,
}: {
  overview: OverviewResponse | null;
  connection: ConnectionState;
  lastUpdated: number | null;
  toast: (msg: string, tone?: 'success' | 'error' | 'info') => void;
}) {
  const { cfg, setCfg, syncing, syncTariff, sourceUrl } = usePowerConfig();
  const [showDetails, setShowDetails] = useState(false);

  const update = <K extends keyof PowerConfig>(key: K, value: PowerConfig[K]) => {
    setCfg((prev) => ({ ...prev, [key]: value }));
  };
  const typeRate = (patch: Partial<PowerConfig>) => {
    setCfg((prev) => ({ ...prev, ...patch, autoSyncEac: false, tariffMonth: '' }));
  };

  async function syncNow() {
    try {
      const { online, tariff } = await syncTariff(true);
      const month = formatTariffMonth(applyTariff(cfg, tariff).tariffMonth);
      if (online) toast(`Newest published rates loaded (${month}).`);
      else toast(`Could not go online, so this uses the ${month} rates.`, 'info');
    } catch (err: any) {
      toast(err?.message || 'Could not update ΑΗΚ rate.', 'error');
    }
  }

  const node = pickPrimaryNode(overview?.nodes);
  const history = useCpuHistory(node?.node);
  const { day } = history;
  const measured = cfg.mode === 'measured';
  const wattsKnown = measured || hasCpuReading(node);
  const showWatts = (text: string) => (wattsKnown ? text : '—');

  const liveCpuPct = nodeCpuPercent(node);
  const avgCpuPct = billedCpuPercent(history, node);
  // The cost needs a long-run average. This second's load says little about a month, so never pass it off as one.
  const costKnown = measured || avgCpuPct !== null;
  const showCost = (text: string) => (costKnown ? text : '—');
  const costNote = costKnown
    ? ''
    : !node
    ? 'Nothing loaded yet.'
    : history.state === 'loading'
    ? 'Loading your CPU history…'
    : history.state === 'failed'
    ? "Couldn't load your CPU history. Trying again…"
    : "Proxmox isn't reporting CPU use.";
  const liveWatts = estimateWallWatts(liveCpuPct, cfg);
  const avgWatts = estimateWallWatts(avgCpuPct ?? 0, cfg);
  const averageLabel = describeAverage(measured, history.average);
  const wattsWhen = connection === 'online' ? 'right now' : lastUpdated ? `at ${formatDateTime(lastUpdated)}` : '';
  const rate = computeEffectiveRateEur(cfg);
  const cost = estimateCost(avgWatts, cfg);
  const hours = runningHours(cfg);
  const outdated = isTariffOutdated(cfg);
  const fixedFees = cfg.fixedSupplyBiMonthly + cfg.fixedMeterBiMonthly;

  const powerSeries = useMemo(
    () =>
      withGaps((day || []).filter((s) => s.cpuPercent != null)).map((s) => ({
        time: s.time,
        watts: 'cpuPercent' in s ? estimateWallWatts(Number(s.cpuPercent), cfg) : null,
      })),
    [day, cfg]
  );
  const dayWatts = powerSeries.map((p) => p.watts).filter((w) => w !== null);

  const yearlyKgCo2 = (cost.yearlyKwh * Math.max(0, Number(cfg.carbonGPerKwh) || 0)) / 1000;
  const upsMinutes = upsRuntimeMinutes(liveWatts, cfg);

  function copySummary() {
    const text = [
      `NEXUS Power Summary (${node?.node || 'Proxmox'})`,
      `Mode: ${measured ? 'Smart plug (fixed watts)' : 'Estimated from CPU load'}`,
      `Power draw: ${liveWatts.toFixed(1)} W ${wattsWhen} · ${avgWatts.toFixed(1)} W average (${averageLabel})`,
      cfg.tariffMode === 'flat'
        ? `Flat rate: €${formatRateEur(rate.allInPerKwh)}/kWh`
        : `Cyprus ΑΗΚ rate: €${formatRateEur(rate.allInPerKwh)}/kWh${cfg.tariffMonth ? ` (${formatTariffMonth(cfg.tariffMonth)})` : ''}`,
      `Cost: €${cost.monthlyEur.toFixed(2)}/month · €${cost.biMonthlyEur.toFixed(2)} per 2-month bill · €${cost.yearlyEur.toFixed(2)}/year`,
      `Usage: ${cost.monthlyKwh.toFixed(1)} kWh/month · ${cost.biMonthlyKwh.toFixed(1)} kWh per 2 months`,
    ].join('\n');
    copyText(text).then((copied) => toast(copied ? 'Power summary copied.' : 'Could not copy automatically.', copied ? 'success' : 'info'));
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
            {cfg.tariffMode === 'eac' && (
              <Badge tone={outdated ? 'amber' : 'slate'}>
                {cfg.tariffMonth ? `${formatTariffMonth(cfg.tariffMonth)} rates` : 'Your own rates'}
              </Badge>
            )}
          </div>
          <h1 className="text-3xl font-semibold tracking-tight text-[var(--text)]">
            Power &amp; Cost
          </h1>
          <p className="text-sm text-[var(--text-muted)] mt-1">
            A simple estimate of how much electricity your server uses and costs.
          </p>
          {outdated && (
            <p className="text-xs text-[var(--badge-amber)] mt-1.5">
              Still using {formatTariffMonth(cfg.tariffMonth)} rates. ΑΗΚ changes the fuel charge every month, so check it
              against your latest bill.
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="secondary" size="sm" disabled={!wattsKnown || !costKnown} onClick={copySummary}>
            <Copy className="w-3.5 h-3.5" /> Copy summary
          </Button>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              setCfg(DEFAULT_POWER_CONFIG);
              syncTariff().catch(() => {});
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
            <span className="text-4xl font-semibold tabular-nums text-[var(--text)]">{showCost(`€${cost.monthlyEur.toFixed(2)}`)}</span>
          </div>
          <div className="text-xs text-[var(--text-muted)] tabular-nums">
            {costNote || `€${cost.dailyEur.toFixed(2)} / day · €${cost.yearlyEur.toFixed(2)} / year`}
          </div>
        </Card>

        <Card className="p-5">
          <div className="flex items-center justify-between text-[var(--text-soft)] mb-3">
            <span className="font-mono text-[11px] uppercase tracking-[0.12em]">
              {rate.fixedPerMonthEur > 0 ? '2-month ΑΗΚ bill, fixed fees included' : 'Adds to 2-month ΑΗΚ bill'}
            </span>
            <Euro className="w-4 h-4 accent-text" />
          </div>
          <div className="flex items-baseline gap-1 mb-2">
            <span className="text-4xl font-semibold tabular-nums text-[var(--text)]">{showCost(`€${cost.biMonthlyEur.toFixed(2)}`)}</span>
          </div>
          <div className="text-xs text-[var(--text-muted)] tabular-nums">
            {costKnown && `${cost.biMonthlyKwh.toFixed(1)} kWh · `}€{formatRateEur(rate.allInPerKwh)} / kWh
          </div>
        </Card>

        <Card className="p-5">
          <div className="flex items-center justify-between text-[var(--text-soft)] mb-3">
            <span className="font-mono text-[11px] uppercase tracking-[0.12em]">Power {wattsWhen}</span>
            <Zap className="w-4 h-4 accent-text" />
          </div>
          <div className="flex items-baseline gap-1.5 mb-2">
            <span className="text-4xl font-semibold tabular-nums text-[var(--text)]">{showWatts(liveWatts.toFixed(1))}</span>
            <span className="text-sm text-[var(--text-muted)]">W</span>
          </div>
          <Meter
            value={wattsKnown ? (liveWatts / Math.max(1, measured ? Math.max(liveWatts, 100) : estimateWallWatts(100, cfg))) * 100 : 0}
            tone="cyan"
          />
          <div className="text-xs text-[var(--text-soft)] mt-2.5 tabular-nums">
            {measured ? 'Fixed smart-plug number' : showWatts(`CPU ${formatPercent(liveCpuPct)}${costKnown ? ` · average ${avgWatts.toFixed(1)} W` : ''}`)}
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
              {cfg.extraWatts > 0 ? ` (+${cfg.extraWatts} W for extra drives)` : ''}, before power-supply losses.{' '}
              {costNote || (
                <>
                  Costs use the average over {averageLabel}: <strong>{avgWatts.toFixed(1)} W</strong> running {hours}h/day, or{' '}
                  <strong>{cost.monthlyKwh.toFixed(1)} kWh/month</strong>.
                </>
              )}{' '}
              This is worked out from CPU load, not
              measured; a smart plug is the only way to know exactly.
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
              Type the watts from your wall meter (e.g. Tapo P110 or Shelly Plug). A day&apos;s average is more accurate
              than one glance: kWh per day × 41.7 = average watts. At <strong>{avgWatts.toFixed(1)} W</strong> running{' '}
              {hours}h/day, that&apos;s <strong>{cost.monthlyKwh.toFixed(1)} kWh/month</strong>.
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
            measured
              ? 'Flat line because you entered a fixed smart-plug number. Switch to "No, estimate for me" to follow CPU.'
              : 'Moves up and down automatically with your server CPU.'
          }
          action={
            dayWatts.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 font-mono text-[11px] text-[var(--text-muted)] tabular-nums">
              <Badge tone="slate">Min {Math.min(...dayWatts).toFixed(1)} W</Badge>
              <Badge tone="cyan">Avg {(dayWatts.reduce((a, b) => a + b, 0) / dayWatts.length).toFixed(1)} W</Badge>
              <Badge tone="amber">Max {Math.max(...dayWatts).toFixed(1)} W</Badge>
            </div>
            )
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
                <XAxis {...timeAxis('day')} />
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
                  labelFormatter={timeLabel}
                  formatter={(v: any) => [`${Number(v).toFixed(1)} W`, 'Power']}
                />
                <Area
                  type="monotone"
                  dataKey="watts"
                  stroke="var(--accent)"
                  strokeWidth={1.9}
                  strokeLinecap="round"
                  fill="url(#nxPowerGrad)"
                  dot={false}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        ) : (
          <div className="py-10 text-center text-sm text-[var(--text-muted)] rounded-xl border border-dashed border-[var(--border-strong)]">
            {day
              ? 'Proxmox has no CPU history for the last 24 hours yet.'
              : !node
              ? 'Nothing loaded yet.'
              : history.state === 'loading'
              ? 'Loading the last 24 hours…'
              : "Couldn't load the last 24 hours. Trying again…"}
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
                  description="Line items from your ΑΗΚ bill."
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
                        Use the newest rates published with NEXUS
                      </label>
                      <div className="flex items-center gap-2">
                        <Button size="sm" variant="ghost" disabled={syncing} onClick={syncNow}>
                          <RefreshCw className={cn('w-3.5 h-3.5', syncing && 'animate-spin')} />
                          {syncing ? 'Checking…' : 'Check now'}
                        </Button>
                        <a
                          href={sourceUrl || EAC_URL}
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
                          onClick={() => typeRate({ fuelAdjEur: p.val })}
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
                          onChange={(e) => typeRate({ energyEur: Number(e.target.value) })}
                        />
                      </Field>
                      <Field label="Network (€/kWh)">
                        <input
                          className="nexus-input tabular-nums font-mono text-xs"
                          type="number"
                          step="0.0001"
                          min={0}
                          value={cfg.networkEur}
                          onChange={(e) => typeRate({ networkEur: Number(e.target.value) })}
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
                          onChange={(e) => typeRate({ fuelAdjEur: Number(e.target.value) })}
                        />
                      </Field>
                      <Field label="PSO (€/kWh)">
                        <input
                          className="nexus-input tabular-nums font-mono text-xs"
                          type="number"
                          step="0.0001"
                          min={0}
                          value={cfg.psoEur}
                          onChange={(e) => typeRate({ psoEur: Number(e.target.value) })}
                        />
                      </Field>
                      <Field label="RES levy (€/kWh)" hint="VAT-exempt">
                        <input
                          className="nexus-input tabular-nums font-mono text-xs"
                          type="number"
                          step="0.0001"
                          min={0}
                          value={cfg.resLevyEur}
                          onChange={(e) => typeRate({ resLevyEur: Number(e.target.value) })}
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
                            onClick={() => typeRate({ vatPct: v })}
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
                        Include fixed fees (€{fixedFees.toFixed(2)} + VAT / 2 mo). You pay these with or without the server.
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
                  description={`Watts from CPU work ${wattsWhen}. The cost uses each guest's own average of the last 30 days.`}
                />
                {node && hasCpuReading(node) ? (
                  <GuestPower
                    node={node}
                    guests={runningGuests(node, overview?.resources || [])}
                    cfg={cfg}
                    avgCpuPct={avgCpuPct}
                    liveWatts={liveWatts}
                    monthlyEur={costKnown ? cost.monthlyEur : null}
                  />
                ) : (
                  <p className="text-xs text-[var(--text-muted)]">
                    {node ? "Proxmox isn't reporting CPU use, so the power can't be split between guests." : 'Nothing loaded yet.'}
                  </p>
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
                    const savedKwh = (w * hours * DAYS_PER_MONTH * 12) / 1000;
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
                  description="Rough runtime for this server alone during a power cut."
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
                    <Field label="Battery (Wh)" hint="Battery label: volts × Ah">
                      <input
                        className="nexus-input tabular-nums text-xs"
                        type="number"
                        min={10}
                        max={10000}
                        value={cfg.upsWh}
                        onChange={(e) => update('upsWh', Number(e.target.value))}
                      />
                    </Field>
                    <Field label="Usable share (%)" hint="Small UPS ≈ 50%">
                      <input
                        className="nexus-input tabular-nums text-xs"
                        type="number"
                        min={10}
                        max={100}
                        value={cfg.upsUsablePct}
                        onChange={(e) => update('upsUsablePct', Number(e.target.value))}
                      />
                    </Field>
                  </div>
                  <div className="p-3 rounded-xl bg-[var(--panel-2)] border border-[var(--border)] text-center">
                    <div className="font-mono text-[11px] uppercase text-[var(--text-soft)]">Est. runtime</div>
                    <div className="text-xl font-semibold tabular-nums accent-text mt-1">
                      {showWatts(upsMinutes >= 60 ? `~${Math.floor(upsMinutes / 60)}h ${upsMinutes % 60}m` : `~${upsMinutes} min`)}
                    </div>
                    <div className="text-[11px] text-[var(--text-soft)] mt-0.5">at {showWatts(liveWatts.toFixed(1))} W</div>
                  </div>
                </div>
              </Card>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--text-soft)] leading-relaxed px-1">
              <Leaf className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
              <span>
                Est. carbon footprint: <strong>{showCost(`${yearlyKgCo2.toFixed(0)} kg CO₂/yr`)}</strong>
                {costKnown && ` (~${(yearlyKgCo2 / 21).toFixed(1)} trees)`}. The 5% VAT rate runs until 31 Mar 2027. These settings are
                saved in this browser only.
              </span>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
