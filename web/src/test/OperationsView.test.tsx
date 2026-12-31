import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { OperationsView } from '../views/OperationsView';
import type { OverviewResponse } from '../types';
import { fakeApi } from './fakeApi';

const overview = {
  connected: true,
  nodes: [
    { node: 'old', status: 'offline' },
    { node: 'pve', status: 'online' },
  ],
  resources: [],
  tasks: [],
  fetchedAt: '',
} as OverviewResponse;

function view(props: Partial<React.ComponentProps<typeof OperationsView>> = {}) {
  return (
    <OperationsView
      tab="audit"
      onTabChange={() => {}}
      status={null}
      overview={overview}
      automation={null}
      onReloadAutomation={() => {}}
      onRefresh={() => {}}
      toast={() => {}}
      confirm={async () => true}
      {...props}
    />
  );
}

describe('OperationsView', () => {
  it('reloads what the open tab shows when Refresh is pressed', async () => {
    let events = [{ at: '2026-12-30T10:00:00Z', action: 'guest.start', outcome: 'accepted' }];
    fakeApi({ '/api/audit': () => ({ events }) });
    const onRefresh = vi.fn();
    render(view({ onRefresh }));
    expect(await screen.findByText('guest.start')).toBeInTheDocument();
    expect(screen.getByText(/“accepted” means the request went through/)).toBeInTheDocument();

    events = [{ at: '2026-12-30T11:00:00Z', action: 'automation.backup.failed', outcome: 'failed' }, ...events];
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByText('automation.backup.failed')).toBeInTheDocument();
    expect(onRefresh).toHaveBeenCalledOnce();
  });

  it('describes the node that is online, not simply the first one', async () => {
    const fetchSpy = fakeApi({ '/api/': {} });
    render(view({ tab: 'system' }));
    await waitFor(() => expect(fetchSpy.mock.calls.map(([url]) => url)).toContain('/api/nodes/pve/inventory'));
    expect(fetchSpy.mock.calls.some(([url]) => String(url).includes('/nodes/old/'))).toBe(false);
  });

  it('does not present the number of alerts as the number of schedules', () => {
    fakeApi({ '/api/audit': { events: [] } });
    render(
      view({ automation: { policies: [{ id: 'p1' } as any], maintenanceWindows: [], alerts: [{ id: 'a1', message: '' }, { id: 'a2', message: '' }] } })
    );
    expect(screen.getByRole('tab', { name: /^Schedules\s*2 alerts$/ })).toBeInTheDocument();
  });
});
