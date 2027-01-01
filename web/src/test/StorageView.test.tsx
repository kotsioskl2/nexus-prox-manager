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

const view = (resources: ProxmoxResource[]) => <StorageView overview={{ connected: true, nodes: [], resources, tasks: [], fetchedAt: '' }} />;

function renderView(resources: ProxmoxResource[], month: object[], other: object[] = []) {
  const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
    async (input) =>
      new Response(JSON.stringify({ samples: String(input).endsWith('timeframe=month') ? month : other }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
  );
  return Object.assign(fetchSpy, render(view(resources)));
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

  it('says a reachable storage reports no size, instead of offline, 0% used or full', () => {
    renderView([{ ...pool, storage: 'san', plugintype: 'iscsi', disk: 0, maxdisk: 0 }], []);
    expect(screen.getByText('Proxmox does not report a size for this storage.')).toBeInTheDocument();
    expect(screen.getByText('Available').className).toContain('emerald');
    expect(screen.getByText('No usage history for this storage')).toBeInTheDocument();
    for (const wrong of [/offline/i, '0%', /0 B/, 'Full now']) expect(screen.queryByText(wrong)).not.toBeInTheDocument();
  });

  it('keeps showing the same pool when Proxmox returns the list in another order', async () => {
    const nas: ProxmoxResource = { ...pool, id: 'storage/pve/nas', storage: 'nas' };
    const usb: ProxmoxResource = { ...pool, id: 'storage/pve2/a-usb', node: 'pve2', storage: 'a-usb' };
    const { rerender, mock } = renderView([nas, usb, pool], []);
    const order = () => screen.getAllByText(/^(local-lvm|nas|a-usb)$/).map((el) => el.textContent);
    expect(order()).toEqual(['local-lvm', 'nas', 'a-usb']);
    await screen.findByText(/Not enough storage/);
    const requests = mock.calls.length;

    rerender(view([usb, nas, pool]));
    expect(order()).toEqual(['local-lvm', 'nas', 'a-usb']);
    expect(screen.getByText('History · local-lvm (pve)')).toBeInTheDocument();
    expect(mock.calls).toHaveLength(requests);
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

  it('gives every day the same weight, however often Proxmox measured it', async () => {
    // Flat for 27 days, then 10 GB in 3 days. Before the upgrade to Proxmox 9 there was one reading every 12 hours, now one every 30 minutes.
    const at = (hour: number) => ({ time: hour * HOUR, used: (40 + (Math.max(0, hour - 27 * 24) * 10) / 72) * GB, total: 100 * GB });
    const upgraded = [...Array.from({ length: 54 }, (_, i) => at(i * 12)), ...Array.from({ length: 145 }, (_, i) => at(27 * 24 + i / 2))];
    const even = Array.from({ length: 1441 }, (_, i) => at(i / 2));
    const daysLeft = async (month: object[]) => {
      const { unmount } = renderView([{ ...pool, disk: 90 * GB }], month);
      const text = (await screen.findByText(/^~\d+ days$/)).textContent!;
      unmount();
      return Number(text.match(/\d+/)![0]);
    };
    expect(Math.abs((await daysLeft(upgraded)) - (await daysLeft(even)))).toBeLessThanOrEqual(1);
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
