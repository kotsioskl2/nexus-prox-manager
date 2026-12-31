import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_POWER_CONFIG,
  PowerView,
  computeEffectiveRateEur,
  estimateWallWatts,
} from '../views/PowerView';

describe('PowerView Cyprus EAC calculations', () => {
  it('computes accurate 2026 Cyprus EAC Tariff 01 all-in rate with 5% VAT and VAT-exempt RES levy', () => {
    const rate = computeEffectiveRateEur(DEFAULT_POWER_CONFIG);
    // (0.1789 + 0.0393 + 0.0600 + 0.0005) * 1.05 + 0.0050 = 0.297635
    expect(rate.taxablePerKwh).toBeCloseTo(0.2787, 4);
    expect(rate.allInPerKwh).toBeCloseTo(0.297635, 5);
    expect(rate.fixedPerMonthEur).toBe(0);

    const withFixed = computeEffectiveRateEur({ ...DEFAULT_POWER_CONFIG, includeFixed: true });
    // (8.00 + 0.94) * 1.05 / 2 = 4.6935
    expect(withFixed.fixedPerMonthEur).toBeCloseTo(4.6935, 4);
  });

  it('estimates wall watts from CPU load + PSU efficiency and switches to smart plug reading', () => {
    const est = estimateWallWatts(50, {
      ...DEFAULT_POWER_CONFIG,
      idleWatts: 12,
      loadWatts: 44,
      extraWatts: 6,
      psuEfficiency: 85,
    });
    // (12 + 0.5*32 + 6) / 0.85 = 40W
    expect(est).toBeCloseTo(40, 2);
    expect(estimateWallWatts(90, { ...DEFAULT_POWER_CONFIG, mode: 'measured', measuredWatts: 23.5 })).toBe(23.5);
  });

  it('renders Power & Cost view and updates rate when VAT preset changes to 19%', () => {
    render(
      <PowerView
        overview={{
          connected: true,
          nodes: [{ node: 'pve', status: 'online', cpu: 0.2, details: { cpu: 0.2 } }],
          resources: [{ id: 'lxc/101', type: 'lxc', node: 'pve', vmid: 101, name: 'nexus', status: 'running', cpu: 0.1 }],
          tasks: [],
          fetchedAt: new Date().toISOString(),
        }}
        automation={{ policies: [], maintenanceWindows: [], alerts: [], metrics: [] }}
        toast={() => {}}
      />
    );

    expect(screen.getByRole('heading', { name: /Power & Cost/i })).toBeInTheDocument();
    expect(screen.getAllByText(/€0\.2976 \/ kWh/).length).toBeGreaterThanOrEqual(1);

    fireEvent.click(screen.getByRole('button', { name: '19%' }));
    // (0.2787 * 1.19) + 0.0050 = 0.336653
    expect(screen.getAllByText(/€0\.3367 \/ kWh/).length).toBeGreaterThanOrEqual(1);
  });
});
