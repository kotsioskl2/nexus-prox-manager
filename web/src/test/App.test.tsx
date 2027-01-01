import React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../App';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const STATUS = {
  mode: 'live',
  demo: false,
  pveConfigured: true,
  pbsConfigured: false,
  connected: true,
  host: 'pve.lan',
  dockerConfigured: false,
  composeConfigured: false,
  snapshotRollbackEnabled: false,
  webhookConfigured: false,
  alertCpuThreshold: 90,
  alertMemoryThreshold: 90,
};
const OVERVIEW = {
  connected: true,
  version: { version: '9.1' },
  nodes: [{ node: 'pve', status: 'online', cpu: 0.44, maxcpu: 6, details: { cpu: 0.44, memory: { used: 4e9, total: 16e9 } } }],
  resources: [
    { id: 'qemu/100', type: 'qemu', vmid: 100, name: 'web', node: 'pve', status: 'running' },
    { id: 'qemu/900', type: 'qemu', vmid: 900, name: 'debian-template', node: 'pve', status: 'stopped', template: 1 },
  ],
  tasks: [],
  fetchedAt: new Date().toISOString(),
};
const PROXMOX_DOWN = () => json({ error: 'connect ECONNREFUSED 192.168.1.10:8006', connected: false }, 502);

/** A fake NEXUS. Change `routes` while a test runs to change its answers. */
type Route = (init?: RequestInit) => Response | Promise<Response>;
function fakeNexus(overrides: Record<string, Route> = {}) {
  const routes: Record<string, Route> = {
    '/api/health': () => json({ ok: true, mode: 'live', app: 'NEXUS', version: '2.17.0' }),
    '/api/status': () => json(STATUS),
    '/api/overview': () => json(OVERVIEW),
    '/api/bookmarks': () => json({ bookmarks: [] }),
    '/api/automation': () => json({ policies: [], maintenanceWindows: [], alerts: [] }),
    ...overrides,
  };
  const path = (input: unknown) => String(input).split('?')[0];
  const fetchMock = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation(async (input, init) => (routes[path(input)] ?? (() => json({ samples: [] })))(init));
  return { routes, calls: (route: string) => fetchMock.mock.calls.filter(([input]) => path(input) === route).length };
}
/** A server that takes the request and then says nothing. */
const SILENT: Route = (init) => new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal!.reason)));
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

describe('App boot lifecycle', () => {
  it('transitions from loading to authenticated Overview without hook-order errors', async () => {
    fakeNexus({ '/api/status': () => json({ ...STATUS, mode: 'demo', demo: true, host: 'demo' }) });
    render(<App />);
    expect(await screen.findByRole('heading', { name: /Homelab overview/i })).toBeInTheDocument();
    expect(screen.getAllByText('Preview mode').length).toBeGreaterThan(0);
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('App menu', () => {
  it('opens Templates from "More" on a phone', async () => {
    fakeNexus({
      '/api/nodes/pve/templates': () => json({ templates: [], storages: [], enableCommand: '', errors: [] }),
      '/api/nodes/pve/templates/library': () => json({ items: [] }),
      '/api/nodes/pve/templates/rights': () => json({ missing: [], command: '', canDelete: false, version: '9.1', terminal: true }),
      '/api/deployments': () => json({ deployments: [] }),
    });
    render(<App />);
    const bar = within(await screen.findByRole('navigation', { name: 'Mobile navigation' }));
    expect(bar.getAllByRole('button').map((button) => button.textContent)).toEqual(['Home', 'Compute', 'Docker', 'Ops', 'More']);
    fireEvent.click(bar.getByRole('button', { name: 'More' }));
    const sheet = within(screen.getByRole('dialog', { name: 'More navigation' }));
    fireEvent.click(sheet.getByRole('button', { name: 'Templates' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Templates' })).toBeInTheDocument();
    expect(await screen.findByText('pveam update')).toBeInTheDocument();
    window.location.hash = '';
  });
});

describe('App live connection', () => {
  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers({ shouldAdvanceTime: true });
  });
  afterEach(() => vi.useRealTimers());

  it('says when Proxmox stops answering, keeps the last numbers and recovers by itself', async () => {
    const nexus = fakeNexus();
    render(<App />);
    expect(await screen.findByText('Live · pve.lan')).toBeInTheDocument();
    expect(screen.getByText('Proxmox VE 9.1 · Online')).toBeInTheDocument();

    nexus.routes['/api/overview'] = PROXMOX_DOWN;
    await wait(15_000);
    const banner = screen.getByRole('alert');
    expect(banner).toHaveTextContent("Can't reach Proxmox");
    expect(banner).toHaveTextContent(/The Proxmox numbers are from .*\d.*, not live\. Reason: connect ECONNREFUSED/);
    expect(screen.getAllByText('No live data')).toHaveLength(2); // sidebar and top bar
    expect(screen.getByText('Proxmox VE 9.1 · No live data')).toBeInTheDocument();
    expect(screen.queryByText(/Live|Online/)).toBeNull();
    expect(screen.getAllByText('44%').length).toBeGreaterThan(0);

    nexus.routes['/api/overview'] = () => json(OVERVIEW);
    await wait(15_000);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('Live · pve.lan')).toBeInTheDocument();
  });

  it('says that nothing has loaded yet, and Retry fixes it', async () => {
    const nexus = fakeNexus({ '/api/overview': PROXMOX_DOWN });
    render(<App />);
    expect(await screen.findByRole('alert')).toHaveTextContent("Can't reach ProxmoxNothing has loaded yet.");
    expect(screen.queryByText(/Online|W now|token ACLs/)).toBeNull();
    expect(screen.getByRole('button', { name: /VMs & Containers/ })).not.toHaveTextContent(/\d/); // not "0 guests"

    nexus.routes['/api/overview'] = () => json(OVERVIEW);
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Live · pve.lan')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it.each([
    ['no answer', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['an error page from a reverse proxy', () => new Response('<html><title>502 Bad Gateway</title></html>', { status: 502 })],
    ['an empty error from a reverse proxy', () => new Response('', { status: 502 })],
    ['a sign-in page in front of NEXUS', () => new Response('<html><title>Sign in</title></html>')],
  ])('blames NEXUS, not Proxmox, on %s', async (_name, answer) => {
    const nexus = fakeNexus();
    render(<App />);
    await screen.findByText('Live · pve.lan');
    nexus.routes['/api/overview'] = answer;
    await wait(15_000);
    expect(screen.getByRole('alert')).toHaveTextContent("Can't reach NEXUS");
    expect(screen.getByRole('alert')).not.toHaveTextContent(/Proxmox|html/);
  });

  it('says when Proxmox did answer, but with an error', async () => {
    const nexus = fakeNexus();
    render(<App />);
    await screen.findByText('Live · pve.lan');
    nexus.routes['/api/overview'] = () => json({ error: 'Proxmox API error: invalid token value!' }, 502);
    await wait(15_000);
    expect(screen.getByRole('alert')).toHaveTextContent('Proxmox answered with an error');
  });

  it('gives a slow Proxmox the time that was set for it', async () => {
    fakeNexus({ '/api/status': () => json({ ...STATUS, pveTimeoutMs: 20_000 }), '/api/overview': SILENT });
    render(<App />);
    await wait(80_000);
    expect(screen.queryByRole('alert')).toBeNull();
    await wait(5_000);
    expect(await screen.findByRole('alert')).toHaveTextContent("Can't reach NEXUS");
  });

  it('starts a new request when the phone wakes up, instead of waiting for a dead one', async () => {
    const nexus = fakeNexus();
    render(<App />);
    await screen.findByText('Live · pve.lan');
    nexus.routes['/api/overview'] = SILENT;
    await wait(16_000); // the request that dies
    nexus.routes['/api/overview'] = () => json({ ...OVERVIEW, nodes: [{ ...OVERVIEW.nodes[0], details: { cpu: 0.77 } }] });
    fireEvent(document, new Event('visibilitychange'));
    await wait(100);
    expect(screen.getAllByText('77%').length).toBeGreaterThan(0);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('never calls it calm when alerts could not be checked', async () => {
    const nexus = fakeNexus({ '/api/automation': () => json({ error: 'nope' }, 500) });
    render(<App />);
    await screen.findByText('Live · pve.lan');
    fireEvent.click(screen.getByRole('button', { name: 'Alerts and updates' }));
    expect(await screen.findByText("Can't check for alerts right now.")).toBeInTheDocument();
    expect(screen.queryByText(/calm/)).toBeNull();

    nexus.routes['/api/automation'] = () => json({ policies: [], maintenanceWindows: [], alerts: [] });
    await wait(60_000);
    expect(screen.getByText(/Everything looks calm/)).toBeInTheDocument();
    nexus.routes['/api/overview'] = PROXMOX_DOWN;
    await wait(15_000);
    expect(screen.queryByText(/calm/)).toBeNull();
  });

  it('starts over by itself when even the first call failed', async () => {
    const nexus = fakeNexus({ '/api/health': () => Promise.reject(new TypeError('Failed to fetch')) });
    render(<App />);
    expect(await screen.findByRole('alert')).toHaveTextContent("Can't reach NEXUSNothing has loaded yet.");
    nexus.routes['/api/health'] = () => json({ ok: true, mode: 'live', app: 'NEXUS' });
    await wait(15_000);
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('Live · pve.lan')).toBeInTheDocument();
  });

  it('picks up new alerts about once a minute, but not while paused', async () => {
    const nexus = fakeNexus();
    render(<App />);
    await screen.findByText('Live · pve.lan');
    expect(nexus.calls('/api/automation')).toBe(1);

    const alert = { id: 'a1', node: 'pve', metric: 'cpu', value: 97, threshold: 90 };
    nexus.routes['/api/automation'] = () => json({ policies: [], maintenanceWindows: [], alerts: [alert] });
    await wait(30_000);
    expect(nexus.calls('/api/automation')).toBe(1);
    await wait(30_000);
    expect(nexus.calls('/api/automation')).toBe(2);
    expect(screen.getByRole('button', { name: 'Alerts and updates' })).toHaveTextContent('1');

    fireEvent.change(screen.getByRole('combobox', { name: /refresh/i }), { target: { value: '0' } });
    await wait(180_000);
    expect(nexus.calls('/api/automation')).toBe(2);
  });

  it('does not call old numbers live while auto-refresh is paused', async () => {
    localStorage.setItem('nexus_refresh_ms', '0');
    fakeNexus();
    render(<App />);
    expect(await screen.findByText('Proxmox VE 9.1 · Refresh paused')).toBeInTheDocument();
    expect(screen.queryByText(/Live|Online|W now/)).toBeNull();
    fireEvent.change(screen.getByRole('combobox', { name: /refresh/i }), { target: { value: '15000' } });
    expect(screen.getByText('Live · pve.lan')).toBeInTheDocument();
  });

  it('does nothing in a hidden tab and catches up at once when it is shown again', async () => {
    const nexus = fakeNexus();
    render(<App />);
    await screen.findByText('Live · pve.lan');
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    const before = nexus.calls('/api/overview');
    await wait(120_000);
    expect(nexus.calls('/api/overview')).toBe(before);

    let answer = (_: Response) => {};
    nexus.routes['/api/overview'] = () => new Promise((resolve) => { answer = resolve; });
    visibility.mockReturnValue('visible');
    fireEvent(document, new Event('visibilitychange'));
    expect(nexus.calls('/api/overview')).toBe(before + 1);
    expect(screen.queryByText('Live · pve.lan')).toBeNull(); // two-minute-old numbers aren't live
    await act(async () => answer(json(OVERVIEW)));
    expect(await screen.findByText('Live · pve.lan')).toBeInTheDocument();
  });

  it('leaves templates out of the guest count', async () => {
    fakeNexus();
    render(<App />);
    expect(await screen.findByText('1 of 1 VMs · 0 of 0 containers running')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /VMs & Containers/ })).toHaveTextContent('1');
  });
});
