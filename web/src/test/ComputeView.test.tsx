import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ComputeView } from '../views/ComputeView';
import type { ProxmoxNode, ProxmoxResource } from '../types';

const GB = 1024 ** 3;
const vm: ProxmoxResource = {
  id: 'qemu/100', type: 'qemu', node: 'pve', vmid: 100, name: 'web', status: 'running',
  cpu: 0.13, maxcpu: 8, mem: 4 * GB, maxmem: 8 * GB, disk: 0, maxdisk: 32 * GB, uptime: 3600,
};
// Leftover readings on purpose: they must not be shown for a guest that is off.
const stoppedVm: ProxmoxResource = { ...vm, id: 'qemu/101', vmid: 101, name: 'lab', status: 'stopped', cpu: 0.4, maxdisk: 64 * GB };
const container: ProxmoxResource = {
  id: 'lxc/201', type: 'lxc', node: 'pve', vmid: 201, name: 'nas', status: 'running',
  cpu: 0.05, maxcpu: 2, mem: GB, maxmem: 2 * GB, disk: 4 * GB, maxdisk: 8 * GB, uptime: 3600,
};
const template: ProxmoxResource = { ...stoppedVm, id: 'qemu/900', vmid: 900, name: 'debian-base', template: 1, maxdisk: 10 * GB };

const noop = () => {}; // like the app's own toast it stays the same: a new one would reload the drawer

function view(resources: ProxmoxResource[], selected: ProxmoxResource | null = null, tab: 'summary' | 'snapshots' = 'summary', nodes: ProxmoxNode[] = []) {
  return (
    <ComputeView
      status={null}
      overview={{ connected: true, nodes, resources, tasks: [], fetchedAt: '' }}
      selectedGuest={selected}
      selectedGuestTab={tab}
      onSelectGuest={() => {}}
      onRefresh={() => {}}
      toast={noop}
      confirm={async () => null}
    />
  );
}
const renderView = (...args: Parameters<typeof view>) => render(view(...args));

function mockDetails(details: object) {
  return vi.spyOn(globalThis, 'fetch').mockImplementation(
    async () => new Response(JSON.stringify(details), { status: 200, headers: { 'content-type': 'application/json' } })
  );
}

const card = (name: string) => within(screen.getByText(name).closest('section')!);

describe('ComputeView guest list', () => {
  it('shows a VM disk as its size and a container disk as real usage', () => {
    renderView([vm, container]);
    expect(card('web').getByText('Disk 32.0 GB')).toBeInTheDocument();
    expect(card('nas').getByText('Disk 50%')).toBeInTheDocument();
    expect(screen.queryByText('Disk 0%')).not.toBeInTheDocument();
  });

  it('shows no CPU or RAM figures for a stopped guest', () => {
    renderView([vm, stoppedVm]);
    expect(card('web').getByText('CPU 13%')).toBeInTheDocument();
    expect(card('lab').getByText('CPU —')).toBeInTheDocument();
    expect(card('lab').getByText('RAM —')).toBeInTheDocument();
  });

  it('shows the CPU of a quiet guest with one decimal instead of 0%', () => {
    renderView([{ ...vm, cpu: 0.0031 }]);
    expect(card('web').getByText('CPU 0.3%')).toBeInTheDocument();
  });

  it('marks templates, leaves them out of the counts and never offers to start them', () => {
    renderView([vm, stoppedVm, container, template]);
    for (const name of ['All (4)', 'VMs (2)', 'LXCs (1)', 'Running (2)', 'Stopped (1)', 'Templates (1)']) {
      expect(screen.getByRole('button', { name })).toBeInTheDocument();
    }
    expect(card('debian-base').getByText('Template')).toBeInTheDocument();
    expect(card('debian-base').queryByRole('button', { name: /Start|Stop|Reboot/ })).not.toBeInTheDocument();
    expect(card('lab').getByRole('button', { name: /Start/ })).toBeInTheDocument();
  });
});

describe('ComputeView create guest', () => {
  it('starts on a node that is online and stays there while the form is open', async () => {
    const fetchSpy = mockDetails({ storages: [], bridges: ['vmbr0'] });
    const nodes = (a: string) => [{ node: 'a', status: a }, { node: 'b', status: 'online' }];
    const { rerender } = renderView([], null, 'summary', nodes('offline'));
    fireEvent.click(screen.getByRole('button', { name: 'Create guest' }));
    await screen.findByRole('option', { name: 'vmbr0' });
    rerender(view([], null, 'summary', nodes('online')));
    expect(screen.getByLabelText('Node')).toHaveValue('b');
    expect(fetchSpy.mock.calls.map(([url]) => url)).toEqual(['/api/nodes/b/provisioning']);
  });
});

describe('ComputeView guest details', () => {
  it('follows the guest while the drawer is open and keeps what is being typed', async () => {
    mockDetails({ config: { description: 'old note' }, status: { status: 'running', uptime: 60 }, snapshots: [], errors: {} });
    const justStarted: ProxmoxResource = { ...vm, status: 'stopped', uptime: 0 }; // the list is a few seconds behind the details
    const { rerender } = renderView([justStarted], justStarted);
    const drawer = within(screen.getByRole('dialog'));
    fireEvent.change(await drawer.findByLabelText('Notes / description'), { target: { value: 'half typed' } });
    expect(drawer.getAllByText('Running')).toHaveLength(2);

    rerender(view([vm], justStarted));
    expect(drawer.getByText('1h 00m')).toBeInTheDocument();

    rerender(view([{ ...vm, status: 'stopped', uptime: 0 }], justStarted));
    expect(drawer.getAllByText('stopped')).toHaveLength(2);
    expect(drawer.queryByText('Running')).not.toBeInTheDocument();
    expect(drawer.queryByText(/^1/)).not.toBeInTheDocument();
    expect(drawer.getByLabelText('Notes / description')).toHaveValue('half typed');
  });

  it('counts sockets in the cores and shows memory in GB', async () => {
    mockDetails({ config: { cores: 4, sockets: 2, memory: '8192' }, status: { status: 'running' }, snapshots: [], errors: {} });
    renderView([vm], vm);
    expect(await screen.findByText('8 (2 sockets × 4)')).toBeInTheDocument();
    expect(screen.getByText('8.0 GB')).toBeInTheDocument();
  });

  it('does not call a VM running when a disk error has halted it', async () => {
    mockDetails({ config: {}, status: { status: 'running', qmpstatus: 'io-error' }, snapshots: [], errors: {} });
    renderView([vm], vm);
    expect((await screen.findAllByText('io-error')).length).toBeGreaterThan(0);
    expect(within(screen.getByRole('dialog')).queryByText('Running')).not.toBeInTheDocument();
  });

  it('does not offer an empty settings form when the settings could not be read', async () => {
    mockDetails({ config: null, status: { status: 'running' }, snapshots: [], errors: { config: 'Permission check failed' } });
    renderView([vm], vm);
    expect(await screen.findByText(/could not be loaded.*Permission check failed/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Save settings' })).not.toBeInTheDocument();
  });

  it('says why snapshots are missing instead of claiming there are none', async () => {
    mockDetails({ config: {}, status: { status: 'running' }, snapshots: [], errors: { snapshots: 'Permission check failed' } });
    renderView([vm], vm, 'snapshots');
    expect(await screen.findByText('Permission check failed')).toBeInTheDocument();
    expect(screen.queryByText('No snapshots yet.')).not.toBeInTheDocument();
  });

  it('lists a new snapshot as soon as its task has finished', async () => {
    let finished = false;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.includes('/tasks/')) finished = true;
      const body = url.includes('/tasks/')
        ? { status: { status: 'stopped', exitstatus: 'OK' }, log: [] }
        : init?.method === 'POST'
        ? { task: 'UPID:pve:0001:qmsnapshot:100:' }
        : { config: {}, status: { status: 'running' }, snapshots: finished ? [{ name: 'before-upgrade' }] : [], errors: {} };
      return new Response(JSON.stringify(body), { status: 200 });
    });
    renderView([vm], vm, 'snapshots');
    expect(await screen.findByText('No snapshots yet.')).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText('snapshot-name'), { target: { value: 'before-upgrade' } });
    fireEvent.click(screen.getByRole('button', { name: 'Create snapshot' }));
    expect(await screen.findByText('before-upgrade')).toBeInTheDocument();
    expect(screen.queryByText('No snapshots yet.')).not.toBeInTheDocument();
  });
});
