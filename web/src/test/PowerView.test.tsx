import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PowerView } from '../views/PowerView';
import { DEFAULT_POWER_CONFIG, applyTariff, estimateCost, estimateWallWatts } from '../lib/power';
import { Failure, fakeApi } from './fakeApi';
import type { OverviewResponse } from '../types';

const NOW = Date.now();
const history = (cpuPercent: number, days: number) => ({
  timeframe: 'x',
  samples: [NOW - days * 86400000, NOW].map((time) => ({ time, cpuPercent, memoryPercent: 40 })),
  summary: { cpuAvgPercent: cpuPercent, cpuPeakPercent: cpuPercent, memoryAvgPercent: 40 },
});
const { effectiveMonth, ...rates } = { ...DEFAULT_POWER_CONFIG, effectiveMonth: '2026-12' };
const tariff = { ...rates, effectiveMonth };
const DOWN = new Failure('Timed out connecting to Proxmox.');

const overview: OverviewResponse = {
  connected: true,
  nodes: [{ node: 'pve', status: 'online', cpu: 0.44, maxcpu: 6, details: { cpu: 0.44 } }],
  resources: [
    { id: 'qemu/101', type: 'qemu', node: 'pve', vmid: 101, name: 'windows', status: 'running', cpu: 0.6, maxcpu: 1 },
    { id: 'lxc/201', type: 'lxc', node: 'pve', vmid: 201, name: 'docker', status: 'running', cpu: 0.3, maxcpu: 6 },
  ],
  tasks: [],
  fetchedAt: new Date(NOW).toISOString(),
};

let routes: Record<string, unknown>;
beforeEach(() => {
  localStorage.clear();
  routes = {
    'eac-rate': { online: true, tariff },
    'nodes/pve/rrd?timeframe=day': history(9, 1),
    'nodes/pve/rrd?timeframe=month': history(6, 30),
    'resources/pve/qemu/101/rrd?timeframe=month': history(30, 30),
    'resources/pve/lxc/201/rrd?timeframe=month': history(1, 30),
  };
  fakeApi(routes);
});

const power = (props: Partial<React.ComponentProps<typeof PowerView>> = {}) => (
  <PowerView overview={overview} connection="online" lastUpdated={NOW} toast={() => {}} {...props} />
);
const euro = (cpu: number, cfg = DEFAULT_POWER_CONFIG) => `€${estimateCost(estimateWallWatts(cpu, cfg), cfg).monthlyEur.toFixed(2)}`;
const openDetails = () => fireEvent.click(screen.getByRole('button', { name: /Show ΑΗΚ bill details & extras/i }));

describe('Power & Cost page', () => {
  afterEach(() => vi.useRealTimers());

  it('bills on the 30-day average, not on the CPU load of this second', async () => {
    render(power());
    expect(await screen.findByText(euro(6))).toBeInTheDocument();
    expect(screen.queryByText(euro(44))).not.toBeInTheDocument();
    expect(screen.getByText(/the last 30 days/)).toBeInTheDocument();
    expect(screen.getByText(estimateWallWatts(44, DEFAULT_POWER_CONFIG).toFixed(1))).toBeInTheDocument(); // right now
  });

  it('falls back to the last day, and says so', async () => {
    routes['nodes/pve/rrd?timeframe=month'] = DOWN;
    render(power());
    expect(await screen.findByText(euro(9))).toBeInTheDocument();
    expect(screen.getByText(/the last 24 hours/)).toBeInTheDocument();
  });

  it('gives no cost until the history is there, and keeps trying', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    routes['nodes/pve/rrd?timeframe=day'] = routes['nodes/pve/rrd?timeframe=month'] = DOWN;
    render(power());
    expect(screen.getAllByText(/Loading your CPU history…/).length).toBeGreaterThan(0);
    expect((await screen.findAllByText(/Couldn't load your CPU history/)).length).toBeGreaterThan(0);
    expect(screen.getByText("Couldn't load the last 24 hours. Trying again…")).toBeInTheDocument();
    expect(screen.queryByText(euro(44))).toBeNull();
    expect(screen.getByRole('button', { name: /Copy summary/ })).toBeDisabled();

    routes['nodes/pve/rrd?timeframe=day'] = history(9, 1);
    routes['nodes/pve/rrd?timeframe=month'] = history(6, 30);
    await act(() => vi.advanceTimersByTimeAsync(31_000));
    expect(screen.getByText(euro(6))).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Copy summary/ })).toBeEnabled();

    // Later failures keep the last good average.
    routes['nodes/pve/rrd?timeframe=month'] = DOWN;
    await act(() => vi.advanceTimersByTimeAsync(5 * 60_000));
    expect(screen.getByText(euro(6))).toBeInTheDocument();
  });

  it('uses the load of this moment only when Proxmox really has no history yet', async () => {
    routes['nodes/pve/rrd?timeframe=day'] = routes['nodes/pve/rrd?timeframe=month'] = { samples: [], summary: { cpuAvgPercent: null } };
    render(power());
    expect(await screen.findByText(euro(44))).toBeInTheDocument();
    expect(screen.getByText(/no history yet/)).toBeInTheDocument();
  });

  it("never shows one server's cost under another", async () => {
    const { rerender } = render(power());
    await screen.findByText(euro(6));
    routes['nodes/pve2/rrd'] = DOWN;
    rerender(power({ overview: { ...overview, nodes: [{ ...overview.nodes[0], node: 'pve2' }] } }));
    expect(screen.queryByText(euro(6))).toBeNull();
    expect((await screen.findAllByText(/Couldn't load your CPU history/)).length).toBeGreaterThan(0);
    expect(screen.queryByText(euro(6))).toBeNull();
  });

  it('shows dashes instead of made-up numbers before Proxmox has answered', () => {
    render(power({ overview: null, lastUpdated: null, connection: 'lost' }));
    expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(3);
    expect(screen.queryByText(/right now|Loading/)).toBeNull();
  });

  it('does not say "right now" about old numbers', async () => {
    render(power({ connection: 'paused', lastUpdated: new Date(2026, 0, 5, 14, 5).getTime() }));
    await screen.findByText(euro(6));
    expect(screen.queryByText(/right now/)).toBeNull();
    expect(screen.getByText(/^Power at .*5.*05/)).toBeInTheDocument();
  });

  it('splits the monthly cost by what each guest used over the month', async () => {
    render(power());
    openDetails();
    await waitFor(() => expect(screen.queryByText(/€—/)).toBeNull());
    const text = document.body.textContent || '';
    // "docker" is the busier one right now, "windows" was over the month: 0.3 cores against 0.06.
    expect(text.indexOf('windows')).toBeLessThan(text.indexOf('docker'));
    const row = (name: string) => Number(/€([\d.]+)\/mo/.exec(screen.getByText(name).parentElement!.textContent!)![1]);
    const parts = row('windows') + row('docker') + row('Server itself and everything else');
    expect(parts).toBeCloseTo(estimateCost(estimateWallWatts(6, DEFAULT_POWER_CONFIG), DEFAULT_POWER_CONFIG).monthlyEur, 1);
  });

  it('does not list guests at 0 W when Proxmox sends no CPU figures', async () => {
    render(power({ overview: { ...overview, nodes: [{ node: 'pve', status: 'online', details: null }] } }));
    openDetails();
    expect(screen.getByText(/can't be split between guests/)).toBeInTheDocument();
    expect(screen.queryByText(/0\.0W/)).toBeNull();
    await screen.findByText(euro(6)); // the history is still good enough for the cost
  });

  it('lets typed rates win over the published ones', async () => {
    render(power());
    openDetails();
    fireEvent.click(screen.getByRole('button', { name: '19%' }));
    // 0.31501 × 1.19 + 0.0050
    await waitFor(() => expect(screen.getAllByText(/€0\.3799 \/ kWh/).length).toBeGreaterThanOrEqual(1));
    expect(screen.getByText('Your own rates')).toBeInTheDocument();
  });

  it('warns when the rates are from an earlier month', async () => {
    localStorage.setItem('nexus_power_cfg_v3', JSON.stringify({ ...DEFAULT_POWER_CONFIG, tariffMonth: '2025-01', autoSyncEac: false }));
    render(power());
    expect(screen.getByText(/Still using Jan 2025 rates/)).toBeInTheDocument();
    await screen.findByText(euro(6));
  });

  it('keeps newer saved rates, and does not claim an update, when it could not go online', async () => {
    localStorage.setItem('nexus_power_cfg_v3', JSON.stringify({ ...DEFAULT_POWER_CONFIG, tariffMonth: '2099-01', fuelAdjEur: 0.05 }));
    routes['eac-rate'] = { online: false, tariff };
    const toast = vi.fn();
    render(power({ toast }));
    openDetails();
    fireEvent.click(await screen.findByRole('button', { name: 'Check now' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Could not go online, so this uses the Jan 2099 rates.', 'info'));
    expect(screen.getByText('Jan 2099 rates')).toBeInTheDocument();
    expect(JSON.parse(localStorage.getItem('nexus_power_cfg_v3')!)).toMatchObject({ tariffMonth: '2099-01', fuelAdjEur: 0.05 });
  });

  it('follows settings changed in another tab', async () => {
    render(power());
    await screen.findByText(euro(6));
    const cfg = { ...DEFAULT_POWER_CONFIG, idleWatts: 60, loadWatts: 90 };
    localStorage.setItem('nexus_power_cfg_v3', JSON.stringify(cfg));
    fireEvent(window, new StorageEvent('storage', { key: 'nexus_power_cfg_v3' }));
    expect(screen.getByText(euro(6, cfg))).toBeInTheDocument();
  });

  it('says so when the fixed fees are part of the bill', async () => {
    render(power());
    await screen.findByText(euro(6));
    expect(screen.getByText('Adds to 2-month ΑΗΚ bill')).toBeInTheDocument();
    openDetails();
    fireEvent.click(screen.getByRole('checkbox', { name: /Include fixed fees/ }));
    expect(screen.getByText('2-month ΑΗΚ bill, fixed fees included')).toBeInTheDocument();
  });
});

it('a synced tariff replaces every EAC line item', () => {
  const next = applyTariff(DEFAULT_POWER_CONFIG, { ...tariff, effectiveMonth: '2027-01', fuelAdjEur: 0.08, vatPct: 9 });
  expect(next).toMatchObject({ tariffMonth: '2027-01', fuelAdjEur: 0.08, vatPct: 9, idleWatts: DEFAULT_POWER_CONFIG.idleWatts });
});
