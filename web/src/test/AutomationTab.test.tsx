import React from 'react';
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { AutomationTab } from '../views/ops/AutomationTab';
import type { AutomationPolicy, ProxmoxResource, StatusResponse } from '../types';
import { Failure, fakeApi } from './fakeApi';

const guest: ProxmoxResource = { id: 'qemu/101', type: 'qemu', node: 'pve', vmid: 101, name: 'web' };
const policy: AutomationPolicy = {
  id: 'p1',
  label: 'Nightly backup',
  node: 'pve',
  type: 'qemu',
  vmid: 101,
  storage: 'nas',
  mode: 'snapshot',
  time: '02:00',
  days: [0, 1, 2, 3, 4, 5, 6],
  enabled: true,
  lastResult: 'accepted',
  lastTask: 'UPID:pve:0001:vzdump:101:',
  lastRunAt: '2026-12-30T00:00:00.000Z',
};

function tab(props: Partial<React.ComponentProps<typeof AutomationTab>> = {}, status: Partial<StatusResponse> = {}) {
  return (
    <AutomationTab
      status={{ timezone: 'UTC', webhookConfigured: false, ...status } as StatusResponse}
      automation={{ policies: [policy], maintenanceWindows: [], alerts: [] }}
      guests={[guest]}
      storages={[]}
      primaryNode="pve"
      onReload={() => {}}
      toast={() => {}}
      confirm={async () => true}
      {...props}
    />
  );
}

describe('AutomationTab', () => {
  it.each([
    ['job errors', 'Failed', 'red'],
    ['WARNINGS: 1', 'Finished with warnings', 'amber'],
    ['OK', 'OK', 'green'],
  ])('shows how the backup really ended (%s), not that Proxmox accepted it', async (exitstatus, label, colour) => {
    const fetchSpy = fakeApi({ '/tasks/': { status: { status: 'stopped', exitstatus } } });
    render(tab());
    expect((await screen.findByText(label)).className).toContain(colour);
    expect(screen.queryByText('accepted')).not.toBeInTheDocument();
    expect(String(fetchSpy.mock.calls[0][0])).toBe('/api/nodes/pve/tasks/UPID%3Apve%3A0001%3Avzdump%3A101%3A');
  });

  it('uses the result NEXUS saved, also after Proxmox has removed the task', () => {
    const fetchSpy = fakeApi({});
    render(tab({ automation: { policies: [{ ...policy, lastOutcome: 'job errors' }], maintenanceWindows: [], alerts: [] } }));
    expect(screen.getByText('Failed').className).toContain('red');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('does not call a maintenance window scheduled when its time has come or gone', () => {
    const hours = (n: number) => new Date(Date.now() + n * 3_600_000).toISOString();
    const maintenanceWindow = (label: string, startsIn: number, status = 'scheduled') => ({ id: label, node: 'pve', label, startAt: hours(startsIn), durationMinutes: 60, status });
    render(tab({
      automation: {
        policies: [],
        maintenanceWindows: [maintenanceWindow('Next', 5), maintenanceWindow('Open', -0.5), maintenanceWindow('Old', -30), maintenanceWindow('Done', -40, 'completed')],
        alerts: [],
      },
    }));
    const shown = ['Next', 'Open', 'Old', 'Done'].map((label) => within(screen.getByText(label).parentElement!.parentElement!).getByText(/^(scheduled|now|ended|completed)$/).textContent);
    expect(shown).toEqual(['scheduled', 'now', 'ended', 'completed']);
  });

  it('admits it when Proxmox does not return the result, and asks again on refresh', async () => {
    let answer: unknown = new Failure('no such task', 400);
    fakeApi({ '/tasks/': () => answer });
    const { rerender } = render(tab({ refreshKey: 0 }));
    expect((await screen.findByText('Result unknown')).className).not.toContain('emerald');

    answer = { status: { status: 'stopped', exitstatus: 'OK' } };
    rerender(tab({ refreshKey: 1 }));
    expect((await screen.findByText('OK')).className).toContain('green');
  });

  it('shows why a schedule could not start, with the time of the attempt', () => {
    render(tab({ automation: { policies: [{ ...policy, lastTask: null, lastResult: 'failed: storage is offline' }], maintenanceWindows: [], alerts: [] } }));
    expect(screen.getByText('Failed to start').className).toContain('red');
    expect(screen.getByText(/^Last run .* · storage is offline$/)).toBeInTheDocument();
  });

  it('names the timezone the schedule really uses', () => {
    fakeApi({ '/tasks/': { status: { status: 'stopped', exitstatus: 'OK' } } });
    const { rerender } = render(tab());
    expect(screen.getByLabelText('Time (UTC)')).toBeInTheDocument();
    expect(screen.getByText(/^Schedules run in UTC time, where it is/)).toBeInTheDocument();
    expect(screen.getByText(/· 02:00 UTC ·/)).toBeInTheDocument();

    // Node runs on UTC when TZ is misspelled.
    rerender(tab({}, { timezone: 'Nicosia' }));
    expect(screen.getByText(/^Schedules run in UTC time.*"Nicosia", which is not a valid timezone/)).toBeInTheDocument();
  });

  it('does not report "none" or "all quiet" when nothing was loaded', () => {
    render(tab({ automation: null }));
    expect(screen.getByText(/Saved schedules have not loaded/)).toBeInTheDocument();
    expect(screen.getByText('Alerts have not loaded')).toBeInTheDocument();
    expect(screen.queryByText('All quiet')).not.toBeInTheDocument();
    expect(screen.queryByText('0 active')).not.toBeInTheDocument();
  });

  it('only offers storage that can hold backups, and promises no reminder without a webhook', () => {
    const storage = (name: string, content: string): ProxmoxResource => ({ id: name, type: 'storage', node: 'pve', storage: name, content });
    const automation = { policies: [], maintenanceWindows: [], alerts: [] };
    const offered = () => within(screen.getByLabelText('Storage')).getAllByRole('option').map((option) => option.textContent);
    const { rerender } = render(tab({ automation, storages: [storage('local-lvm', 'images,rootdir'), storage('nas', 'iso,backup')] }));
    expect(offered()).toEqual(['nas']);
    expect(screen.getByText(/no reminder is sent until a webhook is set/)).toBeInTheDocument();

    // With none marked for backups the form must stay usable, like the manual backup form.
    rerender(tab({ automation, storages: [storage('local-lvm', 'images,rootdir')] }));
    expect(offered()).toEqual(['local-lvm']);
    expect(screen.getByRole('button', { name: 'Save schedule' })).toBeEnabled();
  });
});
