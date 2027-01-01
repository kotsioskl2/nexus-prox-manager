import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@xterm/xterm', () => import('./fakeTerminal'));
vi.mock('@xterm/addon-fit', () => import('./fakeTerminal'));

import { dismissTransfer, useTransfers } from '../lib/transfers';
import type { Deployment, LibraryTemplate } from '../lib/templates';
import type { OverviewResponse } from '../types';
import { TemplatesView } from '../views/TemplatesView';
import { Failure, fakeApi } from './fakeApi';

const DEBIAN_12 = 'debian-12-standard_12.7-1_amd64.tar.zst';
const DEBIAN_13 = 'debian-13-standard_13.1-2_amd64.tar.zst';
const WORDPRESS = 'debian-12-turnkey-wordpress_18.2-1_amd64.tar.gz';
const offered = (template: string, more: Partial<LibraryTemplate> = {}): LibraryTemplate => ({
  template, package: template.split('_')[0], section: 'system', os: '', version: '', headline: '', description: '', infopage: '', ...more,
});
const file = (name: string) => ({ volid: `local:vztmpl/${name}`, name, storage: 'local', size: 126 * 1024 ** 2, addedAt: null });
const overview: OverviewResponse = {
  connected: true,
  nodes: [{ node: 'pve', status: 'online' }],
  resources: [{ id: 'lxc/101', type: 'lxc', node: 'pve', vmid: 101, name: 'debian', status: 'running' }],
  tasks: [],
  fetchedAt: '',
};
const ALL_RIGHTS = { missing: [], command: '', canDelete: true, version: '9.1.2', terminal: true };
const [LIST, LIBRARY, RIGHTS, PLACES, JOBS, JOB] = ['/templates', '/templates/library', '/templates/rights', '/provisioning', '/api/deployments', '/api/deployments/job-1'];

const finished: Deployment = {
  id: 'job-1', node: 'pve', vmid: 102, name: 'debian-2', template: DEBIAN_13, state: 'done', createdAt: '', finishedAt: new Date().toISOString(),
  steps: [{ id: 'create', state: 'done', percent: null }, { id: 'start', state: 'done', percent: null }], failedStep: '', error: '', address: '192.168.1.57',
};
const details = (job: Deployment) => ({
  ...job, log: [], result: null, canType: false, stopping: false, started: job.state === 'done',
  output: { run: 0, cols: 80, rows: 24, from: 0, to: 0, text: '' },
});

/** The page with a server behind it. `routes` may be changed while a test runs. */
function open(changes: Record<string, unknown> = {}) {
  const routes: Record<string, unknown> = {
    [LIST]: { templates: [file(DEBIAN_12)], storages: [{ storage: 'local', avail: 50e9, total: 60e9 }], enableCommand: '', errors: [] },
    [LIBRARY]: { items: [offered(DEBIAN_12), offered(DEBIAN_13), offered(WORDPRESS, { section: 'turnkeylinux', headline: 'TurnKey WordPress', description: 'Blog publishing platform' })] },
    [RIGHTS]: ALL_RIGHTS,
    [PLACES]: { storages: [{ storage: 'local', content: ['vztmpl'] }, { storage: 'local-lvm', content: ['rootdir', 'images'], avail: 40e9 }], bridges: ['vmbr0'] },
    [JOBS]: { deployments: [] },
    ...changes,
  };
  const api = fakeApi(routes);
  const props = { onRefresh: vi.fn(), onOpenGuest: vi.fn(), toast: vi.fn(), confirm: vi.fn(async () => true as const) };
  render(<TemplatesView overview={overview} {...props} />);
  /** What the page sent to a route, parsed. */
  const sent = (route: string) => api.mock.calls.filter(([url, init]) => String(url).endsWith(route) && init?.method === 'POST').map(([, init]) => JSON.parse(String(init!.body)));
  return { routes, sent, ...props };
}
const createFrom = async (title: string) => fireEvent.click(await screen.findByRole('button', { name: `Create a container from ${title}` }));
const Transfers = () => <>{useTransfers().map((row) => <button key={row.id} onClick={() => dismissTransfer(row.id)}>clear</button>)}</>;

afterEach(() => {
  render(<Transfers />);
  screen.queryAllByText('clear').forEach((button) => fireEvent.click(button));
});

describe('the lists', () => {
  it('has systems, apps and the files on the server, and searches all of them', async () => {
    open();
    expect(await screen.findByText('Debian 13')).toBeInTheDocument();
    expect(screen.getAllByText('On your server')).toHaveLength(2); // the tab, and the mark on Debian 12
    expect(screen.queryByText('WordPress')).toBeNull();
    fireEvent.click(screen.getByRole('tab', { name: /Apps/ }));
    expect(screen.getByText('WordPress')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('tab', { name: /On your server/ }));
    expect(screen.getByText(`${DEBIAN_12} · 126 MB`)).toBeInTheDocument();

    const search = screen.getByLabelText('Search templates');
    fireEvent.change(search, { target: { value: 'blog' } });
    expect(screen.getByText('WordPress')).toBeInTheDocument();
    expect(screen.queryByText('Debian 12')).toBeNull();
    fireEvent.change(search, { target: { value: 'nothing like this' } });
    expect(screen.getByText('Nothing found')).toBeInTheDocument();
  });

  it('shows 20 rows first', async () => {
    open({ [LIBRARY]: { items: Array.from({ length: 30 }, (_, i) => offered(`debian-${i + 1}-standard_1_amd64.tar.zst`)) } });
    fireEvent.click(await screen.findByRole('button', { name: 'Show all 30' }));
    expect(screen.getAllByRole('button', { name: /^Create a container/ })).toHaveLength(30);
  });

  it('explains an empty list and a failed one', async () => {
    const { routes } = open({ [LIBRARY]: new Failure('Timed out connecting to Proxmox.') });
    expect(await screen.findByText("Can't load this list: Timed out connecting to Proxmox.")).toBeInTheDocument();
    routes[LIBRARY] = { items: [] };
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('pveam update')).toBeInTheDocument();
  });
});

describe('what Proxmox has to allow', () => {
  it('names what is missing, gives the command and checks again', async () => {
    const { routes } = open({
      [RIGHTS]: {
        ...ALL_RIGHTS, command: 'pveum role add NexusTemplates',
        missing: [{ task: 'create', right: 'VM.Allocate', path: '/vms/102' }, { task: 'create', right: 'SDN.Use', path: '/sdn' }, { task: 'link', right: 'Sys.AccessNetwork', path: '/nodes/pve' }],
      },
    });
    expect(await screen.findByText(/NEXUS may not make containers and download from a link yet\./)).toBeInTheDocument();
    expect(screen.getByText('pveum role add NexusTemplates')).toBeInTheDocument();
    routes[RIGHTS] = ALL_RIGHTS;
    fireEvent.click(screen.getByRole('button', { name: 'I did it, check again' }));
    await waitFor(() => expect(screen.queryByText('Proxmox has to allow this first')).toBeNull());
  });

  it('says how to let a storage hold templates', async () => {
    open({ [LIST]: { templates: [], storages: [], enableCommand: 'pvesm set local --content iso,vztmpl', errors: [] } });
    expect(await screen.findByText('pvesm set local --content iso,vztmpl')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Upload a file' })).toBeDisabled();
  });
});

describe('a new container', () => {
  it('needs only a template, a size and the commands', async () => {
    const { routes, sent, onRefresh } = open();
    await createFrom('Debian 13');
    expect(screen.getByLabelText('Name')).toHaveValue('debian-2'); // "debian" is taken
    fireEvent.click(screen.getByRole('button', { name: /^Small/ }));
    fireEvent.change(screen.getByLabelText('Commands'), { target: { value: 'echo hi' } });
    routes[JOBS] = (_url: string, init?: RequestInit) => (init?.method === 'POST' ? { ...finished, state: 'running' } : { deployments: [finished] });
    routes[JOB] = details(finished);
    fireEvent.click(await screen.findByRole('button', { name: 'Download and create' }));

    expect(await screen.findByText('192.168.1.57')).toBeInTheDocument();
    expect(sent(JOBS)).toEqual([{
      node: 'pve', download: { storage: 'local', template: DEBIAN_13 }, name: 'debian-2', cores: 1, memory: 512, diskGb: 8,
      storage: 'local-lvm', bridge: 'vmbr0', onboot: false, start: true, commands: 'echo hi', cols: 80,
    }]);
    await waitFor(() => expect(onRefresh).toHaveBeenCalledOnce()); // the other pages learn about the container
  });

  it('uses a template that is already on the server, and the other options', async () => {
    const { routes, sent } = open();
    routes[JOBS] = new Failure('Guest ID 101 is already in use.', 400);
    await createFrom('Debian 12');
    fireEvent.click(screen.getByRole('button', { name: 'More options' }));
    fireEvent.change(screen.getByLabelText('ID'), { target: { value: '101' } });
    fireEvent.change(screen.getByLabelText('Disk (GB)'), { target: { value: '64' } });
    expect(await screen.findByText(/local-lvm has only 37\.\d GB free/)).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText('Start it now'));
    expect(screen.queryByLabelText('Commands')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Create container' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Guest ID 101 is already in use.');
    expect(sent(JOBS)[0]).toMatchObject({ template: `local:vztmpl/${DEBIAN_12}`, vmid: 101, diskGb: 64, start: false, commands: '' });
    expect(sent(JOBS)[0]).not.toHaveProperty('download');
  });

  it('can be corrected after a failure, with the same answers', async () => {
    const failed: Deployment = { ...finished, vmid: null, state: 'failed', failedStep: 'create', error: 'The storage is full.', steps: [{ id: 'create', state: 'failed', percent: null }] };
    const { routes } = open();
    await createFrom('Debian 13');
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'my web' } });
    routes[JOBS] = (_url: string, init?: RequestInit) => (init?.method === 'POST' ? failed : { deployments: [failed] });
    routes[JOB] = details(failed);
    fireEvent.click(await screen.findByRole('button', { name: 'Download and create' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The storage is full.');
    fireEvent.click(screen.getByRole('button', { name: 'Change something and try again' }));
    expect(await screen.findByLabelText('Name')).toHaveValue('my-web');
  });

  it('warns early when this Proxmox cannot run the commands', async () => {
    open({ [RIGHTS]: { ...ALL_RIGHTS, version: '8.4.1', terminal: false } });
    await createFrom('Debian 13');
    expect(screen.getByText(/Proxmox 8\.4\.1 does not let NEXUS type into containers/)).toBeInTheDocument();
  });
});

describe('the files', () => {
  beforeEach(() => void vi.useFakeTimers({ shouldAdvanceTime: true }));
  afterEach(() => vi.useRealTimers());

  it('can come from a link and be used right away', async () => {
    const volid = 'local:vztmpl/rootfs.tar.xz';
    const { routes, sent, toast } = open({ '/templates/link': { task: 'UPID:pve:download', volid }, '/tasks/': { status: { status: 'stopped', exitstatus: 'OK' }, log: [] } });
    await screen.findByText('Debian 13');
    fireEvent.click(screen.getByRole('button', { name: 'From a link' }));
    const link = screen.getByLabelText(/Link to a template/);
    const name = screen.getByLabelText(/Save it as/);
    fireEvent.change(link, { target: { value: 'https://example.com/download?id=7' } });
    expect(name).toBeRequired(); // the link does not say what the file is
    fireEvent.change(link, { target: { value: 'https://example.com/images/rootfs.tar.xz' } });
    expect(name).not.toBeRequired();
    fireEvent.click(screen.getByRole('button', { name: 'Download to the server' }));
    routes[LIST] = { templates: [file('rootfs.tar.xz')], storages: [{ storage: 'local', avail: 50e9, total: 60e9 }], enableCommand: '', errors: [] };
    await act(() => vi.advanceTimersByTimeAsync(1500));
    expect(sent('/templates/link')).toEqual([{ storage: 'local', url: 'https://example.com/images/rootfs.tar.xz', filename: 'rootfs.tar.xz' }]);
    expect(toast).toHaveBeenCalledWith('Template downloaded.');
    fireEvent.click(within(screen.getByText('On your server now.').closest('section')!).getByRole('button', { name: 'Create' }));
    expect(await screen.findByLabelText('Name')).toHaveValue('rootfs');
  });

  it('can be deleted after a question, if Proxmox allows it', async () => {
    const { sent, confirm, toast } = open({ '/templates/delete': { task: 'demo-template-task' } });
    fireEvent.click(await screen.findByRole('tab', { name: /On your server/ }));
    fireEvent.click(await screen.findByRole('button', { name: 'Delete Debian 12' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Template deleted.'));
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Delete Debian 12 from your server?' }));
    expect(sent('/templates/delete')).toEqual([{ volid: `local:vztmpl/${DEBIAN_12}` }]);
  });

  it('cannot be deleted without that right', async () => {
    open({ [RIGHTS]: { ...ALL_RIGHTS, canDelete: false } });
    fireEvent.click(await screen.findByRole('tab', { name: /On your server/ }));
    expect(await screen.findByText(/NEXUS may not delete these files/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Delete/ })).toBeNull();
  });
});
