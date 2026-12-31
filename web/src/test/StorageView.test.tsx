import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { StorageView } from '../views/StorageView';
import type { ProxmoxResource } from '../types';

const GB = 1024 ** 3;
const HOUR = 3_600_000;
const pool: ProxmoxResource = {
  id: 'storage/pve/local-lvm', type: 'storage', node: 'pve', storage: 'local-lvm', status: 'available', disk: 50 * GB, maxdisk: 100 * GB,
};

/** Usage that ends at 50 GB and grew by `perStep` GB every `stepHours` hours. */
const growth = (points: number, stepHours: number, perStep: number) =>
  Array.from({ length: points }, (_, i) => ({ time: i * stepHours * HOUR, used: (50 - (points - 1 - i) * perStep) * GB, total: 100 * GB }));

function renderView(resources: ProxmoxResource[], month: object[], other: object[] = []) {
  const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
    async (input) =>
      new Response(JSON.stringify({ samples: String(input).endsWith('timeframe=month') ? month : other }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
  );
  render(<StorageView overview={{ connected: true, nodes: [], resources, tasks: [], fetchedAt: '' }} />);
  return fetchSpy;
}

describe('StorageView', () => {
  it('calls unreachable storage offline instead of 0% used', async () => {
    renderView([{ ...pool, status: 'unknown', disk: 0, maxdisk: 0 }], []);
    expect(screen.getByText('Offline').className).toContain('rose');
    expect(screen.getByText('Storage is offline')).toBeInTheDocument();
    expect(screen.queryByText('0%')).not.toBeInTheDocument();
    expect(screen.queryByText(/0 B/)).not.toBeInTheDocument();
    await screen.findByText(/Not enough storage/);
  });

  it('estimates from the month history whatever range the chart shows', async () => {
    // One GB a day over the month, but a burst of one GB a minute within the last hour.
    const fetchSpy = renderView([pool], growth(31, 24, 1), growth(30, 1 / 60, 1));
    expect(await screen.findByText('~50 days')).toBeInTheDocument();
    expect(screen.getByText('If it keeps growing like the last 30 days')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '1h' }));
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledWith(expect.stringContaining('timeframe=hour'), expect.anything()));
    expect(screen.getByText('~50 days')).toBeInTheDocument();
  });

  it.each([
    ['Too early to tell', growth(48, 1, 1)],
    ['Not filling up', growth(31, 24, 0)],
    ['Over a year', growth(31, 24, 0.01)],
  ])('says "%s" when that is all the history supports', async (text, month) => {
    renderView([pool], month);
    expect(await screen.findByText(text)).toBeInTheDocument();
  });
});
