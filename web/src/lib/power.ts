/** Power and cost maths shared by the Overview tile and the Power & Cost page, so both always agree. */
import type { ProxmoxNode, ProxmoxResource } from '../types';
import { isGuest, isRunning } from './format';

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
  /** Month ("YYYY-MM") the synced EAC rates belong to; empty once rates are typed by hand. */
  tariffMonth: string;
  includeFixed: boolean;
  fixedSupplyBiMonthly: number;
  fixedMeterBiMonthly: number;
  carbonGPerKwh: number;
  /** Battery label energy: volts × amp-hours. */
  upsWh: number;
  /** Share of the label energy a small UPS really delivers. */
  upsUsablePct: number;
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
  // EAC Domestic Tariff 01, Dec 2026. Reproduces EAC's published 800 kWh example bills to within 1 cent.
  energyEur: 0.1789,
  networkEur: 0.0393,
  fuelAdjEur: 0.0963,
  psoEur: 0.00051,
  resLevyEur: 0.005, // VAT-exempt
  vatPct: 5, // reduced residential rate, meter readings through 31 Mar 2027
  tariffMonth: '2026-12',
  includeFixed: false,
  fixedSupplyBiMonthly: 8.0,
  fixedMeterBiMonthly: 0.94,
  carbonGPerKwh: 505,
  upsWh: 84,
  upsUsablePct: 50,
  autoSyncEac: true,
};

export const HARDWARE_PRESETS = [
  { id: 'mini', label: 'Mini PC (N100)', idle: 6, load: 20, eff: 90 },
  { id: 'prodesk', label: 'HP ProDesk SFF', idle: 12, load: 45, eff: 85 },
  { id: 'desktop', label: 'Desktop / Tower', idle: 35, load: 160, eff: 88 },
  { id: 'rack', label: 'Rack Server', idle: 90, load: 260, eff: 90 },
];

/** Typical battery energy per UPS size (V × Ah). A UPS's VA or W rating is power, not stored energy. */
export const UPS_PRESETS = [
  { label: '600VA', wh: 84 }, // 12 V 7 Ah
  { label: '850VA', wh: 108 }, // 12 V 9 Ah
  { label: '1000VA', wh: 168 }, // 2 × 12 V 7 Ah
  { label: '1500VA', wh: 216 }, // 2 × 12 V 9 Ah
];
/** The UPS's own electronics; matters a lot at a homelab's 15–30 W. */
const UPS_OVERHEAD_WATTS = 5;

export const DAYS_PER_MONTH = 365.25 / 12;

export const POWER_STORAGE_KEY = 'nexus_power_cfg_v3';
const OLD_STORAGE_KEYS = ['nexus_power_cfg_v2', 'nexus_power_cfg_v1'];
/** v1/v2 stored the UPS watt rating as if it were battery energy. */
const OLD_UPS_WH: Record<number, number> = { 300: 84, 360: 84, 420: 108, 550: 168, 820: 216 };

const num = (value: unknown, fallback = 0) => {
  if (value === null || value === undefined || value === '') return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
};
const nonNeg = (value: unknown, fallback = 0) => Math.max(0, num(value, fallback));
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));

export function loadPowerConfig(): PowerConfig {
  try {
    const raw = localStorage.getItem(POWER_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') return { ...DEFAULT_POWER_CONFIG, ...parsed };
    }
    for (const key of OLD_STORAGE_KEYS) {
      const old = JSON.parse(localStorage.getItem(key) || 'null');
      if (!old || typeof old !== 'object') continue;
      const known = Object.fromEntries(
        Object.entries(old).filter(([k, v]) => k in DEFAULT_POWER_CONFIG && typeof v === typeof (DEFAULT_POWER_CONFIG as any)[k])
      );
      // v1 shipped mid-year tariff numbers; only v2 rates typed by hand are worth keeping.
      const keepRates = key === 'nexus_power_cfg_v2' && old.autoSyncEac === false;
      const rates = keepRates ? { tariffMonth: '' } : pickRates(DEFAULT_POWER_CONFIG);
      return {
        ...DEFAULT_POWER_CONFIG,
        ...known,
        ...rates,
        upsWh: OLD_UPS_WH[num(old.upsWh)] ?? num(old.upsWh, DEFAULT_POWER_CONFIG.upsWh),
      };
    }
  } catch {
    // unreadable or blocked storage: use defaults
  }
  return DEFAULT_POWER_CONFIG;
}

export function savePowerConfig(cfg: PowerConfig): void {
  try {
    localStorage.setItem(POWER_STORAGE_KEY, JSON.stringify(cfg));
  } catch {
    // ignore storage errors
  }
}

const RATE_KEYS = [
  'energyEur', 'networkEur', 'fuelAdjEur', 'psoEur', 'resLevyEur', 'vatPct', 'fixedSupplyBiMonthly', 'fixedMeterBiMonthly',
] as const;
function pickRates(source: any): Partial<PowerConfig> {
  return Object.fromEntries([...RATE_KEYS, 'tariffMonth'].map((k) => [k, source[k]]));
}

export interface EacTariff {
  effectiveMonth: string;
  energyEur: number;
  networkEur: number;
  fuelAdjEur: number;
  psoEur: number;
  resLevyEur: number;
  vatPct: number;
  fixedSupplyBiMonthly: number;
  fixedMeterBiMonthly: number;
  sourceUrl?: string;
}

/** Newer saved rates are kept: without internet, NEXUS can only offer the older ones it came with. */
export function applyTariff(cfg: PowerConfig, tariff: EacTariff): PowerConfig {
  const tariffMonth = tariff.effectiveMonth || '';
  return tariffMonth < cfg.tariffMonth ? cfg : { ...cfg, ...pickRates({ ...tariff, tariffMonth }) };
}

/** Current month in Cyprus as "YYYY-MM". */
export function currentTariffMonth(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Nicosia', year: 'numeric', month: '2-digit' }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)?.value || '';
  return `${get('year')}-${get('month')}`;
}

/** EAC changes the fuel charge monthly, so rates from an earlier month are only approximate. */
export function isTariffOutdated(cfg: Pick<PowerConfig, 'tariffMode' | 'tariffMonth'>, now: Date = new Date()): boolean {
  return cfg.tariffMode === 'eac' && /^\d{4}-\d{2}$/.test(cfg.tariffMonth) && cfg.tariffMonth < currentTariffMonth(now);
}

/** "2026-12" → "Dec 2026". */
export function formatTariffMonth(month: string): string {
  const m = /^(\d{4})-(\d{2})$/.exec(month || '');
  if (!m) return month || '';
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, 1)).toLocaleDateString('en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' });
}

export function formatRateEur(value: number): string {
  return (Math.round((num(value) + 1e-12) * 10000) / 10000).toFixed(4);
}

export interface EffectiveRate {
  allInPerKwh: number;
  taxablePerKwh: number;
  vatPerKwh: number;
  fixedPerMonthEur: number;
}

export function computeEffectiveRateEur(cfg: PowerConfig): EffectiveRate {
  if (cfg.tariffMode === 'flat') {
    const flat = nonNeg(cfg.flatRateEur);
    return { allInPerKwh: flat, taxablePerKwh: flat, vatPerKwh: 0, fixedPerMonthEur: 0 };
  }
  // The fuel adjustment is a credit (negative) when fuel is cheaper than EAC's base price.
  const taxablePerKwh = Math.max(0, nonNeg(cfg.energyEur) + nonNeg(cfg.networkEur) + num(cfg.fuelAdjEur) + nonNeg(cfg.psoEur));
  const vatRate = nonNeg(cfg.vatPct) / 100;
  const vatPerKwh = taxablePerKwh * vatRate;
  const fixedBiMonthly = (nonNeg(cfg.fixedSupplyBiMonthly) + nonNeg(cfg.fixedMeterBiMonthly)) * (1 + vatRate);
  return {
    allInPerKwh: taxablePerKwh + vatPerKwh + nonNeg(cfg.resLevyEur),
    taxablePerKwh,
    vatPerKwh,
    fixedPerMonthEur: cfg.includeFixed ? fixedBiMonthly / 2 : 0,
  };
}

function modelWatts(cpuPct: number, cfg: PowerConfig): { total: number; active: number } {
  const idle = nonNeg(cfg.idleWatts);
  const peak = Math.max(idle, num(cfg.loadWatts, idle));
  const eff = clamp(num(cfg.psuEfficiency, 85) / 100, 0.5, 1);
  const load = clamp(num(cpuPct), 0, 100) / 100;
  const active = (load * (peak - idle)) / eff;
  return { active, total: (idle + nonNeg(cfg.extraWatts)) / eff + active };
}

/** Watts at the wall for a CPU load, or the fixed smart-plug number. */
export function estimateWallWatts(cpuPct: number, cfg: PowerConfig): number {
  return cfg.mode === 'measured' ? nonNeg(cfg.measuredWatts) : modelWatts(cpuPct, cfg).total;
}

/** The part of the wall watts caused by CPU work (the rest is spent just being switched on). */
export function activeWallWatts(cpuPct: number, cfg: PowerConfig): number {
  const model = modelWatts(cpuPct, cfg);
  if (cfg.mode !== 'measured') return model.active;
  return model.total > 0 ? nonNeg(cfg.measuredWatts) * (model.active / model.total) : 0;
}

export function runningHours(cfg: PowerConfig): number {
  return clamp(num(cfg.hoursPerDay, 24) || 24, 1, 24);
}

export interface CostEstimate {
  monthlyKwh: number;
  biMonthlyKwh: number;
  yearlyKwh: number;
  dailyEur: number;
  monthlyEur: number;
  biMonthlyEur: number;
  yearlyEur: number;
}

/** Cost of running at `avgWatts`. Pass a long-run average, never the reading of this second. */
export function estimateCost(avgWatts: number, cfg: PowerConfig): CostEstimate {
  const rate = computeEffectiveRateEur(cfg);
  const monthlyKwh = (nonNeg(avgWatts) * runningHours(cfg) * DAYS_PER_MONTH) / 1000;
  const monthlyEur = monthlyKwh * rate.allInPerKwh + rate.fixedPerMonthEur;
  return {
    monthlyKwh,
    biMonthlyKwh: monthlyKwh * 2,
    yearlyKwh: monthlyKwh * 12,
    dailyEur: monthlyEur / DAYS_PER_MONTH,
    monthlyEur,
    biMonthlyEur: monthlyEur * 2,
    yearlyEur: monthlyEur * 12,
  };
}

export function upsRuntimeMinutes(watts: number, cfg: PowerConfig): number {
  if (!(watts > 0)) return 0;
  const usableWh = nonNeg(cfg.upsWh) * (clamp(num(cfg.upsUsablePct, 50), 10, 100) / 100);
  return Math.round((usableWh / (watts + UPS_OVERHEAD_WATTS)) * 60);
}

/** Proxmox sends no CPU figure for an offline node, or when the API token may not read it. */
export function hasCpuReading(node?: ProxmoxNode | null): boolean {
  return (node?.details?.cpu ?? node?.cpu) != null;
}

export function nodeCpuPercent(node?: ProxmoxNode | null): number {
  const value = node?.details?.cpu ?? node?.cpu;
  return clamp(num(value) * 100, 0, 100);
}

export const guestPath = (g: ProxmoxResource) => `${g.node}/${g.type}/${g.vmid}`;

export function runningGuests(node: ProxmoxNode | undefined, resources: ProxmoxResource[]): ProxmoxResource[] {
  return resources.filter((r) => isGuest(r) && isRunning(r.status) && (!node?.node || r.node === node.node));
}

/**
 * Each guest's part (0–1) of the CPU work on this node. Proxmox reports guest CPU relative to the guest's own
 * cores, so weigh it by core count. Whatever the guests don't account for is the Proxmox host itself.
 */
function cpuShares(node: ProxmoxNode | undefined, guests: ProxmoxResource[], hostCpuPct: number, cpuOf: (g: ProxmoxResource) => unknown): number[] {
  const cores = guests.map((g) => nonNeg(cpuOf(g)) * Math.max(1, num(g.maxcpu, 1)));
  const hostCores = (hostCpuPct / 100) * num(node?.maxcpu ?? node?.details?.cpuinfo?.cpus);
  const total = Math.max(hostCores, cores.reduce((sum, c) => sum + c, 0));
  return cores.map((c) => (total > 0 ? c / total : 0));
}

export interface GuestPowerRow {
  guest: ProxmoxResource;
  /** Share of the CPU work right now, in %. */
  share: number;
  watts: number;
  /** Null while the guest's own average isn't known. */
  monthEur: number | null;
}

/**
 * Split the CPU-driven part of the power between running guests: watts by what each one does right now,
 * the monthly cost by its own long-run average, so a quiet second doesn't make a busy guest look free.
 */
export function splitGuestPower(
  node: ProxmoxNode | undefined,
  guests: ProxmoxResource[],
  cfg: PowerConfig,
  avgCpuPct: number | null,
  guestAverages: Map<string, number>
): GuestPowerRow[] {
  const liveCpu = nodeCpuPercent(node);
  const now = cpuShares(node, guests, liveCpu, (g) => g.cpu);
  const average = cpuShares(node, guests, avgCpuPct ?? 0, (g) => (guestAverages.get(guestPath(g)) ?? 0) / 100);
  const activeKwh = (activeWallWatts(avgCpuPct ?? 0, cfg) * runningHours(cfg) * DAYS_PER_MONTH) / 1000;
  const activeEur = activeKwh * computeEffectiveRateEur(cfg).allInPerKwh;
  return guests
    .map((guest, i) => ({
      guest,
      share: now[i] * 100,
      watts: activeWallWatts(liveCpu, cfg) * now[i],
      monthEur: avgCpuPct !== null && guestAverages.has(guestPath(guest)) ? activeEur * average[i] : null,
    }))
    .sort((a, b) => (b.monthEur ?? 0) - (a.monthEur ?? 0) || b.watts - a.watts);
}
