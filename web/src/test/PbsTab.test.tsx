import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { ProxmoxResource } from '../types';
import { PbsTab } from '../views/ops/PbsTab';

const now = Math.floor(Date.now() / 1000);
const snapshot = (backupTime: number, state: string) => ({ store: 'main', backupType: 'vm', backupId: '100', backupTime, verification: { state } });

function tab(pbs: object, storages: ProxmoxResource[] = []) {
  return (
    <PbsTab
      pbs={{ configured: true, datastores: [], snapshots: [], tasks: [], errors: {}, ...pbs }}
      nodes={['old', 'pve']}
      primaryNode="pve"
      storages={storages}
      toast={() => {}}
      confirm={async () => true}
    />
  );
}

describe('PbsTab', () => {
  it('shows an unreadable datastore as unavailable, not as 0% used', () => {
    render(tab({ datastores: [{ store: 'main', total: null, used: null, errors: 'PBS API error: permission check failed' }] }));
    expect(screen.getByText('Unavailable').className).toContain('red');
    expect(screen.getByText('PBS API error: permission check failed')).toBeInTheDocument();
    expect(screen.queryByText('0%')).not.toBeInTheDocument();
    expect(screen.queryByText('0 B / 0 B')).not.toBeInTheDocument();
  });

  it('explains empty sections: a failed request, or nothing visible to this token', () => {
    const { rerender } = render(tab({ errors: { datastores: 'timed out', tasks: 'permission check failed' } }));
    expect(screen.getByText('Could not read datastores')).toBeInTheDocument();
    expect(screen.getByText('Could not read snapshots')).toBeInTheDocument();
    expect(screen.getByText('Could not read PBS tasks')).toBeInTheDocument();
    expect(screen.getByText('permission check failed')).toBeInTheDocument();

    rerender(tab({}));
    expect(screen.getByText(/lacks the Datastore\.Audit permission/)).toBeInTheDocument();
    expect(screen.getByText('No snapshots visible')).toBeInTheDocument();
    expect(screen.getByText('No backup or verify tasks visible')).toBeInTheDocument();
  });

  it('offers only storage of the node the guest is restored on', () => {
    const on = (node: string, storage: string, content = 'images'): ProxmoxResource => ({ id: `storage/${node}/${storage}`, type: 'storage', node, storage, content });
    render(tab({ snapshots: [snapshot(now, 'ok')] }, [on('old', 'usb'), on('old', 'nas'), on('pve', 'nas'), on('pve', 'iso-only', 'iso')]));
    fireEvent.change(screen.getByLabelText('Snapshot'), { target: { value: screen.getByRole<HTMLOptionElement>('option', { name: /^main: vm\/100/ }).value } });
    const offered = () => within(screen.getByLabelText('Target storage (optional)')).getAllByRole('option').map((option) => option.textContent);
    expect(offered()).toEqual(['Use Proxmox default', 'nas']);
    fireEvent.change(screen.getByLabelText('Node'), { target: { value: 'old' } });
    expect(offered()).toEqual(['Use Proxmox default', 'usb', 'nas']);
  });

  it('colours failed tasks red and running ones as running', () => {
    render(
      tab({
        tasks: [
          { upid: 'a', type: 'verificationjob', status: 'verification failed - please check the log for details', startTime: now },
          { upid: 'b', type: 'garbage_collection', status: 'running', startTime: now },
          { upid: 'c', type: 'backup', status: 'WARNINGS: 1', startTime: now },
          { upid: 'd', type: 'backup', status: 'OK', startTime: now },
        ],
      })
    );
    expect(screen.getByText(/^verification failed/).className).toContain('red');
    expect(screen.getByText('running').className).toContain('cyan');
    expect(screen.getByText('WARNINGS: 1').className).toContain('amber');
    expect(screen.getByText('OK').className).toContain('green');
  });

  it('counts failed verifications beyond the 25 listed and tells snapshots of one guest apart', () => {
    const many = Array.from({ length: 30 }, (_, i) => snapshot(now - i * 86400, i === 29 ? 'failed' : 'verified'));
    render(tab({ snapshots: many }));
    expect(screen.getByText('1 failed').className).toContain('red');
    expect(screen.getByText('29 verified')).toBeInTheDocument();
    const labels = screen.getAllByRole('option', { name: /^main: vm\/100/ }).map((option) => option.textContent);
    expect(new Set(labels).size).toBe(30);
    expect(screen.getByLabelText('Node')).toHaveValue('pve');
  });
});
