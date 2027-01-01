import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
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

  it('shows the clock the server really runs on, whatever TZ says', () => {
    vi.useFakeTimers({ now: new Date('2026-07-01T10:00:00Z') });
    try {
      for (const [timezone, utcOffsetMinutes, zone, clockAt, note] of [
        ['asia/nicosia', 0, 'UTC', '10:00', /"asia\/nicosia", but the server does not follow it/], // a browser accepts it, the server does not
        ['GMT+2', -120, 'UTC-2', '08:00', /"GMT\+2", which is not a valid timezone/],
        ['Asia/Kolkata', 330, 'Asia/Kolkata', '15:30', /Set by TZ/],
        ['', 345, 'UTC+5:45', '15:45', /Set by TZ/],
      ] as const) {
        const clock = new Date(`2026-07-01T${clockAt}:00`).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        const { unmount } = render(tab({ automation: { policies: [{ ...policy, lastResult: null }], maintenanceWindows: [], alerts: [], utcOffsetMinutes } }, { timezone }));
        const description = screen.getByText(/^Schedules run in/);
        expect(description).toHaveTextContent(`Schedules run in ${zone} time, where it is ${clock} now`);
        expect(description).toHaveTextContent(note);
        expect(screen.getByLabelText(`Time (${zone})`)).toBeInTheDocument();
        expect(screen.getByText(new RegExp(`· 02:00 ${zone.replace('+', '\\+')} ·`))).toBeInTheDocument();
        unmount();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('offers only storage on the node of the chosen guest, and says when there is none', async () => {
    const fetchSpy = fakeApi({ '/backup-policies': { policy: {} } });
    const on = (node: string, storage: string): ProxmoxResource => ({ id: `storage/${node}/${storage}`, type: 'storage', node, storage, content: 'backup' });
    const elsewhere: ProxmoxResource = { ...guest, id: 'qemu/201', node: 'pve2', vmid: 201 };
    const nowhere: ProxmoxResource = { ...guest, id: 'qemu/301', node: 'pve3', vmid: 301 };
    render(tab({
      automation: { policies: [], maintenanceWindows: [], alerts: [] },
      guests: [guest, elsewhere, nowhere],
      storages: [on('pve2', 'usb'), on('pve2', 'nas'), on('pve', 'nas')],
    }));
    const choose = (key: string) => fireEvent.change(screen.getByLabelText('Guest'), { target: { value: key } });
    const offered = () => within(screen.getByLabelText('Storage')).getAllByRole('option').map((option) => option.textContent);
    expect(offered()).toEqual(['nas']);
    choose('qemu:pve2:201');
    expect(offered()).toEqual(['usb', 'nas']);
    fireEvent.change(screen.getByLabelText('Storage'), { target: { value: 'usb' } });
    choose('qemu:pve:101');
    fireEvent.click(screen.getByRole('button', { name: 'Save schedule' }));
    await waitFor(() => expect(fetchSpy).toHaveBeenCalled());
    // What is sent, not what is shown: a dropdown shows its first option when its real value is missing.
    expect(JSON.parse(String(fetchSpy.mock.calls[0][1]!.body))).toMatchObject({ node: 'pve', vmid: 101, storage: 'nas' });
    choose('qemu:pve3:301');
    expect(offered()).toEqual(['No backup storage visible on pve3']);
    expect(screen.getByRole('button', { name: 'Save schedule' })).toBeDisabled();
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
