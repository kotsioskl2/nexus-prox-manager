import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_POWER_CONFIG, estimateCost, estimateWallWatts } from '../lib/power';
import type { OverviewResponse, ProxmoxResource } from '../types';
import { OverviewView } from '../views/OverviewView';

const GB = 1024 ** 3;
const HOUR = 3600_000;

const pool = (storage: string, usedPct: number, extra: Partial<ProxmoxResource> = {}): ProxmoxResource => ({
  id: `storage/pve/${storage}`,
  type: 'storage',
  node: 'pve',
  storage,
  status: 'available',
  content: 'backup',
  disk: usedPct * GB,
  maxdisk: 100 * GB,
  ...extra,
});
const offline = { status: 'unknown', disk: 0, maxdisk: 0 };

const overview = (resources: ProxmoxResource[] = [pool('local-lvm', 42)]): OverviewResponse => ({
  connected: true,
  version: { version: '9.1' },
  nodes: [
    { node: 'dead', status: 'offline' },
    { node: 'pve', status: 'online', cpu: 0.44, maxcpu: 6, details: { cpu: 0.44 } },
  ],
  resources,
  tasks: [
    { upid: 'a', type: 'vzdump', status: 'job errors', starttime: 1 },
    { upid: 'b', type: 'vzstart', status: 'OK', starttime: 1 },
  ],
  fetchedAt: '',
});

/** 6% CPU over the month, 44% right now. */
const rrd = (cpuAvgPercent: number) => ({
  samples: [{ time: 0, cpuPercent: 20, memoryPercent: 40 }, { time: HOUR, cpuPercent: 30, memoryPercent: 40 }],
  summary: { cpuAvgPercent, cpuPeakPercent: 44, memoryAvgPercent: 40.2 },
});
function fakeNexus(routes: Record<string, { body: unknown; status?: number }> = {}) {
  const answers: typeof routes = {
    '/api/nodes/pve/inventory': { body: { disks: [{ smart: { health: 'PASSED', temperature: 38 } }, { smart: { health: 'PASSED', temperature: 41 } }] } },
    '/api/nodes/pve/maintenance': { body: { updates: [], errors: { updates: null } } },
    '/api/nodes/pve/rrd?timeframe=hour': { body: rrd(9.2) },
    '/api/nodes/pve/rrd?timeframe=day': { body: rrd(20) },
    '/api/nodes/pve/rrd?timeframe=month': { body: rrd(6) },
    ...routes,
  };
  return vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
    const { body, status = 200 } = answers[String(input)] ?? { body: {} };
    return new Response(JSON.stringify(body), { status });
  });
}

function view(props: Partial<React.ComponentProps<typeof OverviewView>> = {}) {
  return (
    <OverviewView
      status={null}
      overview={overview()}
      automation={null}
      connection="online"
      lastUpdated={1}
      onNavigate={() => {}}
      onOpenOps={() => {}}
      onOpenGuest={() => {}}
      {...props}
    />
  );
}

describe('OverviewView', () => {
  afterEach(() => vi.useRealTimers());

  it('shows the watts of this moment with a monthly cost from the long-run average', async () => {
    fakeNexus();
    render(view());
    const monthly = estimateCost(estimateWallWatts(6, DEFAULT_POWER_CONFIG), DEFAULT_POWER_CONFIG).monthlyEur;
    expect(await screen.findByText(`€${monthly.toFixed(2)}/mo`)).toBeInTheDocument();
    expect(screen.getByText('31.2 W now')).toBeInTheDocument();
  });

  it('gives no monthly cost while the average load is unknown', async () => {
    const failing = { body: { error: 'Timed out connecting to Proxmox.' }, status: 502 };
    fakeNexus({ '/api/nodes/pve/rrd?timeframe=month': failing, '/api/nodes/pve/rrd?timeframe=day': failing });
    render(view());
    await screen.findByText('Up to date');
    expect(screen.getByText('31.2 W now')).toBeInTheDocument();
    expect(screen.queryByText(/€/)).toBeNull();
  });

  it('names the month when the electricity rates are old', async () => {
    localStorage.setItem('nexus_power_cfg_v3', JSON.stringify({ ...DEFAULT_POWER_CONFIG, tariffMonth: '2025-01' }));
    fakeNexus();
    render(view());
    expect(screen.getByText('Est. power · Jan 2025 rates')).toBeInTheDocument();
    localStorage.clear();
    await screen.findByText('Up to date');
  });

  it("never shows one period's numbers under another", async () => {
    fakeNexus({ '/api/nodes/pve/rrd?timeframe=week': { body: { error: 'Timed out connecting to Proxmox.' }, status: 502 } });
    render(view());
    await screen.findByText('9.2%');
    fireEvent.click(screen.getByRole('button', { name: '7d' }));
    expect(screen.queryByText('9.2%')).toBeNull();
    expect(screen.getByText('Loading history…')).toBeInTheDocument();
    expect(await screen.findByText('History unavailable')).toBeInTheDocument();
    expect(screen.queryByText('9.2%')).toBeNull();
  });

  it('shows the processor, and the CPU of each guest', async () => {
    fakeNexus();
    const guest = (vmid: number, extra: Partial<ProxmoxResource>): ProxmoxResource => ({ id: `lxc/${vmid}`, type: 'lxc', node: 'pve', vmid, name: `ct${vmid}`, maxmem: 2 * GB, ...extra });
    const guests = [guest(100, { status: 'running', cpu: 0.0123, maxcpu: 2, mem: 0.5 * GB }), guest(101, { status: 'stopped', cpu: 0, maxcpu: 1 })];
    const cpuinfo = { model: 'Intel(R) Core(TM) i7-6700 CPU @ 3.40GHz', sockets: 1, cores: 4, cpus: 8 };
    render(view({ overview: { ...overview(guests), nodes: [{ node: 'pve', status: 'online', maxcpu: 8, details: { cpu: 0.0031, cpuinfo } }] } }));
    await screen.findByText('Up to date');
    expect(screen.getByText('Processor').closest('section')).toHaveTextContent('0.3%CPU4 cores · 8 threadsIntel Core i7-6700 @ 3.40GHz');
    expect(screen.getByText('CPU 1.2% of 2 cores')).toBeInTheDocument();
    expect(screen.getByText('RAM 25% of 2.0 GB')).toBeInTheDocument();
    expect(screen.getByText('CPU 1 core')).toBeInTheDocument();
    expect(screen.getByText('RAM 2.0 GB')).toBeInTheDocument();
    expect(screen.getByText('0 VMs · 1 LXC running')).toBeInTheDocument();
  });

  it.each([
    ['1 core', { sockets: 1, cores: 1, cpus: 1 }],
    ['1 core · 2 threads', { sockets: 1, cores: 1, cpus: 2 }],
    ['6 cores', { sockets: 1, cores: 6, cpus: 6 }],
    ['2 processors · 32 threads', { sockets: 2, cores: 8, cpus: 32 }],
    ['8 threads', undefined],
  ])('describes the processor as "%s"', async (text, cpuinfo) => {
    fakeNexus();
    render(view({ overview: { ...overview(), nodes: [{ node: 'pve', status: 'online', maxcpu: 8, details: { cpu: 0.1, cpuinfo } }] } }));
    await screen.findByText('Up to date');
    expect(screen.getByText('Processor').closest('section')).toHaveTextContent(new RegExp(`CPU${text}$`));
  });

  it('does not call a storage without a size offline or empty', async () => {
    fakeNexus();
    render(view({ overview: overview([pool('san', 0, { plugintype: 'iscsi', maxdisk: 0 })]) }));
    await screen.findByText('Up to date');
    expect(screen.getByText('Storage pools').closest('section')).toHaveTextContent('san—Size not reported');
    expect(screen.queryByText('Offline')).toBeNull();
  });

  it('names nodes that are offline', async () => {
    fakeNexus();
    render(view());
    expect(screen.getByText('dead is offline.')).toBeInTheDocument();
    await screen.findByText('Up to date');
  });

  it('uses the server summary for the history numbers', async () => {
    fakeNexus();
    render(view());
    expect(await screen.findByText('9.2%')).toBeInTheDocument();
    expect(screen.getByText('44.0%')).toBeInTheDocument();
    expect(screen.getByText('40.2%')).toBeInTheDocument();
  });

  it.each([
    ['Proxmox refuses the list', { body: { updates: [], errors: { updates: 'Proxmox API error: HTTP 403' } } }],
    ['the request fails', { body: { error: 'Proxmox API error: HTTP 403' }, status: 502 }],
  ])('says "Can\'t check" for host updates when %s', async (_name, maintenance) => {
    fakeNexus({ '/api/nodes/pve/maintenance': maintenance });
    render(view());
    const tile = (await screen.findByText("Can't check")).closest('button');
    expect(tile).toHaveTextContent('Host updates');
    expect(tile).toHaveAttribute('title', 'Proxmox API error: HTTP 403');
    expect(screen.queryByText('Up to date')).toBeNull();
  });

  it('reads disks and updates once an hour at most, however often the numbers refresh', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 10 * HOUR });
    const fetchMock = fakeNexus();
    const reads = () => fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/inventory')).length;
    const { rerender } = render(view());
    expect(await screen.findByText('2/2 healthy · 41°C')).toBeInTheDocument();
    expect(screen.getByText('Up to date')).toBeInTheDocument();

    vi.setSystemTime(10.9 * HOUR);
    rerender(view({ lastUpdated: 2 }));
    expect(reads()).toBe(1);
    vi.setSystemTime(11.1 * HOUR);
    rerender(view({ lastUpdated: 3 }));
    await waitFor(() => expect(reads()).toBe(2));
  });

  it('marks unreachable storage as offline and warns about another pool that is nearly full', async () => {
    fakeNexus();
    const { rerender } = render(
      view({ overview: overview([pool('local', 30), pool('nas-backup', 89), pool('old-nas', 0, offline), pool('tank', 20, { content: 'images' })]) })
    );
    await screen.findByText('nas-backup is 89% full');
    const tile = () => screen.getByText('Storage').closest('section');
    expect(tile()).toHaveTextContent('20%tank');
    expect(screen.getAllByText('Offline')).toHaveLength(1); // old-nas in the pool list
    expect(screen.queryByText('0%')).toBeNull();

    rerender(view({ overview: overview([pool('local', 30), pool('local-lvm', 0, offline)]) }));
    expect(tile()).toHaveTextContent('Offlinelocal-lvm');
  });

  it.each([
    [['PASSED', 'FAILED!'], '1 of 2 failing', 'text-rose-400'],
    [['PASSED', 'UNKNOWN'], '1 healthy · 1 unknown', 'text-emerald-400'],
    [['UNKNOWN'], '1 disk found', 'text-[var(--text-muted)]'],
  ])('describes disks reporting %s as "%s"', async (healths, text, colour) => {
    fakeNexus({ '/api/nodes/pve/inventory': { body: { disks: healths.map((health) => ({ health, smart: { health, temperature: null } })) } } });
    render(view());
    const tile = (await screen.findByText(text)).closest('button');
    expect(tile?.querySelector('svg')?.parentElement).toHaveClass(colour);
  });

  it('keeps the setup checklist closed once Proxmox and guests are there', () => {
    fakeNexus();
    const guest: ProxmoxResource = { id: 'lxc/200', type: 'lxc', node: 'pve', vmid: 200, name: 'web', status: 'running' };
    const connected = { status: { demo: false, pveConfigured: true } as any, overview: overview([guest]) };
    const { rerender } = render(view({ ...connected, overview: null, connection: 'connecting' }));
    rerender(view(connected));
    expect(screen.queryByText('Guests discovered')).toBeNull();
    rerender(view({ ...connected, overview: overview([]) }));
    expect(screen.getByText('Check token ACLs')).toBeInTheDocument();
  });

  it('shows no processor or power figures when Proxmox sends none', async () => {
    fakeNexus({ '/api/nodes/pve/rrd?timeframe=month': { body: {} }, '/api/nodes/pve/rrd?timeframe=day': { body: {} } });
    render(view({ overview: { ...overview(), nodes: [{ node: 'pve', status: 'online', details: null }] } }));
    await screen.findByText('Up to date');
    expect(screen.getByText('Processor').closest('section')).toHaveTextContent('—CPU');
    expect(screen.getByText(/^Est\. power/).closest('button')).toHaveTextContent(/—$/);
  });

  it('colours failed tasks red', async () => {
    fakeNexus();
    render(view());
    await screen.findByText('Up to date');
    expect(screen.getByTitle('job errors').querySelector('svg')).toHaveClass('text-rose-400');
    expect(screen.getByTitle('OK').querySelector('svg')).toHaveClass('text-emerald-400');
  });
});
