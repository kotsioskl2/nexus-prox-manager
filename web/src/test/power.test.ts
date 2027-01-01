import { beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_POWER_CONFIG as DEFAULTS,
  UPS_PRESETS,
  activeWallWatts,
  applyTariff,
  computeEffectiveRateEur,
  estimateCost,
  estimateWallWatts,
  formatTariffMonth,
  isTariffOutdated,
  loadPowerConfig,
  runningGuests,
  splitGuestPower,
  upsRuntimeMinutes,
} from '../lib/power';
import type { ProxmoxResource } from '../types';

describe('EAC tariff', () => {
  it.each([
    ['May 2026', 0.0238, 217.1],
    ['December 2026', 0.0963, 278.01],
  ])('matches the 800 kWh bill EAC published for %s', (_month, fuelAdjEur, published) => {
    const rate = computeEffectiveRateEur({ ...DEFAULTS, fuelAdjEur, includeFixed: true });
    expect(Math.abs(800 * rate.allInPerKwh + rate.fixedPerMonthEur * 2 - published)).toBeLessThan(0.02);
  });

  it('charges no VAT on the RES levy and leaves fixed fees out by default', () => {
    const rate = computeEffectiveRateEur({ ...DEFAULTS, vatPct: 0 });
    expect(rate.allInPerKwh - rate.taxablePerKwh).toBeCloseTo(0.005, 6);
    expect(rate.fixedPerMonthEur).toBe(0);
  });

  it('treats a negative fuel adjustment as a credit', () => {
    const base = computeEffectiveRateEur({ ...DEFAULTS, fuelAdjEur: 0 }).allInPerKwh;
    expect(computeEffectiveRateEur({ ...DEFAULTS, fuelAdjEur: -0.02 }).allInPerKwh).toBeCloseTo(base - 0.021, 6);
  });

  it('knows when the rates belong to an earlier month in Cyprus', () => {
    expect(formatTariffMonth('2026-12')).toBe('Dec 2026');
    expect(isTariffOutdated(DEFAULTS, new Date('2026-12-31T21:59:00Z'))).toBe(false);
    expect(isTariffOutdated(DEFAULTS, new Date('2026-12-31T22:01:00Z'))).toBe(true); // already January in Nicosia
    expect(isTariffOutdated({ ...DEFAULTS, tariffMonth: '' }, new Date('2027-06-01'))).toBe(false);
  });
});

describe('synced rates', () => {
  const tariff = { ...DEFAULTS, effectiveMonth: '2027-01', fuelAdjEur: 0.08 };

  it('never go back to an older month, but do replace typed ones', () => {
    const january = applyTariff(DEFAULTS, tariff);
    expect(january).toMatchObject({ tariffMonth: '2027-01', fuelAdjEur: 0.08 });
    expect(applyTariff(january, { ...tariff, effectiveMonth: '2026-12', fuelAdjEur: 0.0963 })).toBe(january);
    expect(applyTariff({ ...january, tariffMonth: '' }, { ...tariff, effectiveMonth: '2026-12' }).tariffMonth).toBe('2026-12');
  });

  it('leave a typed CO₂ figure alone', () => {
    expect(applyTariff({ ...DEFAULTS, carbonGPerKwh: 30 }, tariff).carbonGPerKwh).toBe(30);
  });
});

describe('watts and cost', () => {
  it('scales from idle to full load at the wall, or uses the smart plug', () => {
    const cfg = { ...DEFAULTS, idleWatts: 12, loadWatts: 44, extraWatts: 6, psuEfficiency: 85 };
    expect(estimateWallWatts(50, cfg)).toBeCloseTo(40, 6);
    expect(estimateWallWatts(90, { ...cfg, mode: 'measured', measuredWatts: 23.5 })).toBe(23.5);
  });

  it('keeps day, month, 2-month and year figures consistent', () => {
    const cost = estimateCost(20, { ...DEFAULTS, tariffMode: 'flat', flatRateEur: 0.3 });
    expect(cost.yearlyKwh).toBeCloseTo((20 * 24 * 365.25) / 1000, 6);
    expect(cost.monthlyEur * 12).toBeCloseTo(cost.yearlyEur, 6);
    expect(cost.dailyEur).toBeCloseTo(0.144, 6);
  });
});

describe('guest split', () => {
  const guest = (vmid: number, cpu: number, maxcpu: number, extra = {}): ProxmoxResource => ({
    id: `lxc/${vmid}`, type: 'lxc', node: 'pve', vmid, status: 'running', cpu, maxcpu, ...extra,
  });
  const node = { node: 'pve', status: 'online', cpu: 0.5, maxcpu: 6 };

  const noAverages = new Map<string, number>();

  it('weighs guests by the cores they really use and leaves the rest to the host', () => {
    const rows = splitGuestPower(node, [guest(101, 0.6, 1), guest(201, 0.3, 6)], DEFAULTS, 50, noAverages);
    expect(rows.map((r) => r.guest.vmid)).toEqual([201, 101]); // 1.8 cores beats 0.6
    expect(rows[0].share).toBeCloseTo(60, 6); // 1.8 of the 3 busy cores
    expect(rows[1].share).toBeCloseTo(20, 6);
    expect(rows[0].watts).toBeCloseTo(activeWallWatts(50, DEFAULTS) * 0.6, 6);
  });

  it('ignores other nodes, stopped guests and templates', () => {
    const guests = [guest(1, 0.5, 2, { node: 'other' }), guest(2, 0.5, 2, { status: 'stopped' }), guest(3, 0.5, 2, { template: 1 }), guest(4, 0.1, 1)];
    expect(runningGuests(node, guests).map((g) => g.vmid)).toEqual([4]);
  });

  it("bases each guest's cost on its own average, not on this second", () => {
    // Guest 1 rests right now, but over the month it used 1.2 of the 3 busy cores.
    const averages = new Map([['pve/lxc/1', 60], ['pve/lxc/2', 10]]);
    const rows = splitGuestPower(node, [guest(1, 0, 2), guest(2, 0.5, 6)], DEFAULTS, 50, averages);
    expect(rows.map((r) => r.guest.vmid)).toEqual([1, 2]);
    expect(rows[0].watts).toBe(0);
    const activeEur = estimateCost(activeWallWatts(50, DEFAULTS), DEFAULTS).monthlyEur;
    expect(rows[0].monthEur).toBeCloseTo(activeEur * (1.2 / 3), 6);
    expect(rows[1].monthEur).toBeCloseTo(activeEur * (0.6 / 3), 6);
  });

  it('gives no cost while an average is unknown', () => {
    const guests = [guest(1, 0.2, 2), guest(2, 0.2, 2)];
    expect(splitGuestPower(node, guests, DEFAULTS, 50, new Map([['pve/lxc/1', 60]])).map((r) => r.monthEur === null)).toEqual([false, true]);
    expect(splitGuestPower(node, guests, DEFAULTS, null, new Map([['pve/lxc/1', 60]])).map((r) => r.monthEur)).toEqual([null, null]);
  });
});

describe('UPS runtime', () => {
  // APC's published runtimes at a 100 W load: BE600M1, BR1000MS, BX1500M.
  it.each([
    ['600VA', 23],
    ['1000VA', 42],
    ['1500VA', 68],
  ])('%s is close to the manufacturer figure at 100 W', (label, published) => {
    const upsWh = UPS_PRESETS.find((p) => p.label === label)!.wh;
    const minutes = upsRuntimeMinutes(100, { ...DEFAULTS, upsWh });
    expect(Math.abs(minutes - published) / published).toBeLessThan(0.2);
  });
});

describe('saved settings', () => {
  beforeEach(() => localStorage.clear());

  it('repairs the UPS battery size saved by older versions and keeps the rest', () => {
    localStorage.setItem('nexus_power_cfg_v2', JSON.stringify({ mode: 'measured', measuredWatts: 19, upsWh: 360, upsEfficiency: 85, autoSyncEac: true, fuelAdjEur: 0.06 }));
    const cfg = loadPowerConfig();
    expect(cfg).toMatchObject({ mode: 'measured', measuredWatts: 19, upsWh: 84, upsUsablePct: 50, fuelAdjEur: DEFAULTS.fuelAdjEur });
    expect(cfg).not.toHaveProperty('upsEfficiency');
  });

  it('keeps hand-typed rates and battery size', () => {
    localStorage.setItem('nexus_power_cfg_v2', JSON.stringify({ autoSyncEac: false, fuelAdjEur: 0.05, upsWh: 95 }));
    expect(loadPowerConfig()).toMatchObject({ autoSyncEac: false, fuelAdjEur: 0.05, upsWh: 95, tariffMonth: '' });
  });
});
