import React from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { BackupsTab } from '../views/ops/BackupsTab';
import type { ProxmoxResource } from '../types';
import { Failure, fakeApi } from './fakeApi';

const web: ProxmoxResource = { id: 'qemu/101', type: 'qemu', node: 'pve', vmid: 101, name: 'web' };
const db: ProxmoxResource = { id: 'lxc/102', type: 'lxc', node: 'pve', vmid: 102, name: 'db' };
const template: ProxmoxResource = { id: 'qemu/9000', type: 'qemu', node: 'pve', vmid: 9000, name: 'debian-base', template: 1 };
const nas: ProxmoxResource = { id: 'storage/pve/nas', type: 'storage', node: 'pve', storage: 'nas', content: 'backup' };
const archive = { volid: 'nas:backup/vzdump-qemu-101-2026_12_30-02_00_00.vma.zst', size: 1024 };
const emptyReview = { summary: { total: 0 }, archives: [] };

function tab(props: Partial<React.ComponentProps<typeof BackupsTab>> = {}) {
  return (
    <BackupsTab guests={[web, db]} storages={[nas]} primaryNode="pve" onRefresh={() => {}} toast={() => {}} confirm={async () => true} {...props} />
  );
}

describe('BackupsTab', () => {
  it('says why archives could not be read instead of "no backups"', async () => {
    fakeApi({
      '/backups?': new Failure("storage 'nas' is not online", 400),
      '/backup-retention?': new Failure("storage 'nas' is not online", 400),
    });
    render(tab());

    expect(screen.getByText('Loading backup archives…')).toBeInTheDocument();
    expect(await screen.findByText('Could not read backups on "nas"')).toBeInTheDocument();
    expect(screen.getByText("storage 'nas' is not online")).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Could not list archives' })).toBeInTheDocument();
    expect(screen.queryByText('No backup archives found')).not.toBeInTheDocument();
  });

  it('still says there are none when Proxmox really returned an empty list, and reloads on refresh', async () => {
    let backups: object[] = [];
    fakeApi({ '/backups?': () => ({ backups }), '/backup-retention?': emptyReview });
    const { rerender } = render(tab({ refreshKey: 0 }));
    expect(await screen.findByText('No backup archives found')).toBeInTheDocument();
    expect(screen.getByRole('option', { name: 'Choose archive (0 found)' })).toBeInTheDocument();

    backups = [archive];
    rerender(tab({ refreshKey: 1 }));
    expect(await screen.findByRole('option', { name: 'Choose archive (1 found)' })).toBeInTheDocument();
  });

  it('says there is no storage to read instead of loading forever', async () => {
    const fetchSpy = fakeApi({});
    render(tab({ storages: [] }));
    expect(screen.getByRole('option', { name: 'No storage to read' })).toBeInTheDocument();
    expect(screen.queryByText(/^Loading/)).not.toBeInTheDocument();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('offers only storage on the node of the chosen guest, and says when there is none', async () => {
    const fetchSpy = fakeApi({ '/backups?': { backups: [] }, '/backup-retention?': emptyReview, '/nodes/pve/backup': { accepted: true } });
    const on = (node: string, storage: string, content = 'backup'): ProxmoxResource => ({ ...nas, id: `storage/${node}/${storage}`, node, storage, content });
    const guest = (node: string, vmid: number): ProxmoxResource => ({ ...web, id: `qemu/${vmid}`, node, vmid });
    render(tab({ guests: [guest('pve', 101), guest('pve2', 201), guest('pve3', 301)], storages: [on('pve2', 'usb'), on('pve2', 'nas'), on('pve', 'nas'), on('pve', 'ssd', 'images'), on('pve2', 'hdd', 'images')] }));
    await screen.findByText('No backup archives found');
    const choose = (key: string) => fireEvent.change(screen.getAllByLabelText('Guest')[1], { target: { value: key } });
    const offered = (label: string) => within(screen.getByLabelText(label)).getAllByRole('option').map((option) => option.textContent);
    expect(offered('Storage')).toEqual(['nas']);
    // Archives are read, and restored, on the first online node.
    expect(offered('Backup storage')).toEqual(['nas']);
    expect(offered('Target disk storage (optional)')).toEqual(['Default / archive storage', 'ssd']);

    choose('qemu:pve2:201');
    expect(offered('Storage')).toEqual(['usb', 'nas']);
    expect(screen.getByLabelText('Storage')).toHaveValue('nas');
    fireEvent.change(screen.getByLabelText('Storage'), { target: { value: 'usb' } });
    choose('qemu:pve:101');
    fireEvent.click(screen.getByRole('button', { name: 'Start backup' }));
    await waitFor(() => expect(fetchSpy.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(true));
    const [url, init] = fetchSpy.mock.calls.find(([, options]) => options?.method === 'POST')!;
    expect([url, JSON.parse(String(init!.body)).storage]).toEqual(['/api/nodes/pve/backup', 'nas']);

    choose('qemu:pve3:301');
    expect(offered('Storage')).toEqual(['No backup storage visible on pve3']);
    expect(screen.getByRole('button', { name: 'Start backup' })).toBeDisabled();
  });

  /** Chooses the archive and an unused ID in the restore form. */
  async function fillRestore() {
    await screen.findByRole('option', { name: /vzdump-qemu-101/ });
    fireEvent.change(screen.getByLabelText('Archive'), { target: { value: archive.volid } });
    fireEvent.change(screen.getByLabelText('New VM / CT ID'), { target: { value: '250' } });
  }

  it('names the node a guest is restored on, in the form and when asking to confirm', async () => {
    fakeApi({ '/backups?': { backups: [archive] }, '/backup-retention?': emptyReview });
    const confirm = vi.fn(async () => null);
    render(tab({ confirm }));
    expect(screen.getByText(/The new guest is created on node pve\./)).toBeInTheDocument();
    await fillRestore();
    fireEvent.click(screen.getByRole('button', { name: 'Restore as new guest' }));
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('Node: pve\n') }));
  });

  it('forgets a chosen archive that is no longer in the list', async () => {
    let backups = [archive];
    fakeApi({ '/backups?': () => ({ backups }), '/backup-retention?': emptyReview, '/restore-preflight?': { ready: true } });
    const { rerender } = render(tab({ refreshKey: 0 }));
    await fillRestore();
    fireEvent.click(screen.getByRole('button', { name: 'Check compatibility' }));
    await screen.findByText(/^Compatible/);

    backups = [];
    rerender(tab({ refreshKey: 1 }));
    await screen.findByRole('option', { name: 'Choose archive (0 found)' });
    expect(screen.queryByText(/^Compatible/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Check compatibility' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Restore as new guest' })).toBeDisabled();
  });

  it('drops the answer to a check when the choice has changed in the meantime', async () => {
    let answer: (value: object) => void = () => {};
    const later = () => new Promise<object>((resolve) => { answer = resolve; });
    fakeApi({ '/backups?': { backups: [archive] }, '/backup-retention?': emptyReview, '/backup-preflight?': later, '/restore-preflight?': later });
    render(tab());
    await fillRestore();

    fireEvent.click(screen.getByRole('button', { name: 'Check space' }));
    fireEvent.change(screen.getAllByLabelText('Guest')[1], { target: { value: 'lxc:pve:102' } });
    await act(async () => answer({ storage: { available: 4096 }, estimate: { bytes: 1024 }, capacity: { enoughForEstimate: true } }));
    expect(await screen.findByRole('button', { name: 'Check space' })).toBeEnabled();
    expect(screen.queryByText(/looks sufficient/)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Check compatibility' }));
    fireEvent.change(screen.getByLabelText('New VM / CT ID'), { target: { value: '251' } });
    await act(async () => answer({ ready: true }));
    expect(await screen.findByRole('button', { name: 'Check compatibility' })).toBeEnabled();
    expect(screen.queryByText(/^Compatible/)).not.toBeInTheDocument();
  });

  it('does not claim a storage check that was never made', async () => {
    fakeApi({
      '/backups?': { backups: [archive] },
      '/backup-retention?': emptyReview,
      '/restore-preflight?': { ready: true, target: { storage: null, checked: false } },
    });
    render(tab());
    await screen.findByRole('option', { name: /vzdump-qemu-101/ });
    fireEvent.change(screen.getByLabelText('Archive'), { target: { value: archive.volid } });
    fireEvent.change(screen.getByLabelText('New VM / CT ID'), { target: { value: '250' } });
    fireEvent.click(screen.getByRole('button', { name: 'Check compatibility' }));

    const result = await screen.findByText(/^Compatible/);
    expect(result).toHaveTextContent('no target storage was chosen, so none was checked');
    expect(result).toHaveTextContent('backup contents were not verified');
  });

  it.each([
    ['a failed space check', new Failure('Selected backup storage is unavailable', 400), /Check failed: Selected backup storage/, 'rose'],
    ['low space', { storage: { available: 1024 }, estimate: { bytes: 4096 }, capacity: { enoughForEstimate: false } }, /low free space/, 'amber'],
  ])('makes %s look different from a passed check', async (_name, answer, text, colour) => {
    fakeApi({ '/backups?': { backups: [] }, '/backup-retention?': emptyReview, '/backup-preflight?': answer });
    render(tab());
    fireEvent.click(await screen.findByRole('button', { name: 'Check space' }));
    expect((await screen.findByText(text)).className).toContain(colour);
  });

  it('offers a template for backup but not for a snapshot, which Proxmox refuses', async () => {
    fakeApi({ '/backups?': { backups: [] }, '/backup-retention?': emptyReview });
    render(tab({ guests: [template, web] }));
    await screen.findByText('No backup archives found');
    const [snapshotGuest, backupGuest] = screen.getAllByLabelText('Guest');
    expect(within(snapshotGuest).queryByText(/debian-base/)).not.toBeInTheDocument();
    expect(snapshotGuest).toHaveValue('qemu:pve:101');
    expect(within(backupGuest).getByText('debian-base (9000) · template')).toBeInTheDocument();
    expect(backupGuest).toHaveValue('qemu:pve:101');
  });

  it('backs up the guest the dropdown shows after the chosen one disappears', async () => {
    const fetchSpy = fakeApi({
      '/backups?': { backups: [] },
      '/backup-retention?': emptyReview,
      '/nodes/pve/backup': { accepted: true },
    });
    const confirm = vi.fn(async () => true);
    const { rerender } = render(tab({ confirm }));
    await screen.findByText('No backup archives found');
    fireEvent.change(screen.getAllByLabelText('Guest')[1], { target: { value: 'lxc:pve:102' } });

    rerender(tab({ confirm, guests: [web] }));
    expect(screen.getAllByLabelText('Guest')[1]).toHaveDisplayValue('web (101)');
    fireEvent.click(screen.getByRole('button', { name: 'Start backup' }));
    await waitFor(() => expect(fetchSpy.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(true));
    const [, init] = fetchSpy.mock.calls.find(([, options]) => options?.method === 'POST')!;
    expect(JSON.parse(String(init!.body)).vmid).toBe(101);
  });
});
