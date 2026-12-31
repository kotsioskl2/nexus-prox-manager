import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PowerView } from '../views/PowerView';
import { DEFAULT_POWER_CONFIG, applyTariff, estimateCost, estimateWallWatts } from '../lib/power';
import type { OverviewResponse } from '../types';

const NOW = Date.now();
const history = (cpuPercent: number, days: number) => ({
  timeframe: 'x',
  samples: [NOW - days * 86400000, NOW].map((time) => ({ time, cpuPercent, memoryPercent: 40 })),
  summary: { cpuAvgPercent: cpuPercent, cpuPeakPercent: cpuPercent, memoryAvgPercent: 40 },
});
const { effectiveMonth, ...rates } = { ...DEFAULT_POWER_CONFIG, effectiveMonth: '2026-12' };
const tariff = { ...rates, effectiveMonth };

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
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  localStorage.clear();
  routes = { 'eac-rate': { source: 'remote', tariff }, 'timeframe=day': history(9, 1), 'timeframe=month': history(6, 30) };
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const key = Object.keys(routes).find((k) => String(input).includes(k));
    return key ? json(routes[key]) : new Response('{}', { status: 502 });
  });
});
afterEach(() => vi.restoreAllMocks());

const euro = (cpu: number) => `€${estimateCost(estimateWallWatts(cpu, DEFAULT_POWER_CONFIG), DEFAULT_POWER_CONFIG).monthlyEur.toFixed(2)}`;
const openDetails = () => fireEvent.click(screen.getByRole('button', { name: /Show ΑΗΚ bill details & extras/i }));

describe('Power & Cost page', () => {
  it('bills on the 30-day average, not on the CPU load of this second', async () => {
    render(<PowerView overview={overview} toast={() => {}} />);
    expect(await screen.findByText(euro(6))).toBeInTheDocument();
    expect(screen.queryByText(euro(44))).not.toBeInTheDocument();
    expect(screen.getByText(/the last 30 days/)).toBeInTheDocument();
    expect(screen.getByText(estimateWallWatts(44, DEFAULT_POWER_CONFIG).toFixed(1))).toBeInTheDocument(); // right now
  });

  it('falls back to the last day, and says so', async () => {
    delete routes['timeframe=month'];
    render(<PowerView overview={overview} toast={() => {}} />);
    expect(await screen.findByText(euro(9))).toBeInTheDocument();
    expect(screen.getByText(/the last 24 hours/)).toBeInTheDocument();
  });

  it('shows dashes instead of made-up numbers before Proxmox has answered', () => {
    render(<PowerView overview={null} toast={() => {}} />);
    expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(3);
  });

  it('ranks guests by real core use and accounts for the server itself', () => {
    render(<PowerView overview={overview} toast={() => {}} />);
    openDetails();
    const text = document.body.textContent || '';
    expect(text.indexOf('docker')).toBeLessThan(text.indexOf('windows'));
    expect(screen.getByText(/Server itself, even when idle/)).toBeInTheDocument();
  });

  it('lets typed rates win over the published ones', async () => {
    render(<PowerView overview={overview} toast={() => {}} />);
    openDetails();
    fireEvent.click(screen.getByRole('button', { name: '19%' }));
    // 0.31501 × 1.19 + 0.0050
    await waitFor(() => expect(screen.getAllByText(/€0\.3799 \/ kWh/).length).toBeGreaterThanOrEqual(1));
    expect(screen.getByText('Your own rates')).toBeInTheDocument();
  });

  it('warns when the rates are from an earlier month', async () => {
    routes['eac-rate'] = { source: 'remote', tariff: { ...tariff, effectiveMonth: '2025-01' } };
    render(<PowerView overview={overview} toast={() => {}} />);
    expect(await screen.findByText(/Still using Jan 2025 rates/)).toBeInTheDocument();
  });

  it('does not claim an update when it could not go online', async () => {
    routes['eac-rate'] = { source: 'bundled', tariff };
    const toast = vi.fn();
    render(<PowerView overview={overview} toast={toast} />);
    openDetails();
    fireEvent.click(await screen.findByRole('button', { name: 'Check now' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.stringMatching(/Could not go online/), 'info'));
  });
});

it('a synced tariff replaces every EAC line item', () => {
  const next = applyTariff(DEFAULT_POWER_CONFIG, { ...tariff, effectiveMonth: '2027-01', fuelAdjEur: 0.08, vatPct: 9 });
  expect(next).toMatchObject({ tariffMonth: '2027-01', fuelAdjEur: 0.08, vatPct: 9, idleWatts: DEFAULT_POWER_CONFIG.idleWatts });
});
