import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SettingsView } from '../views/SettingsView';
import type { StatusResponse } from '../types';
import { Failure, fakeApi } from './fakeApi';

describe('SettingsView', () => {
  it('renders Appearance Studio, runtime metadata, and Offline update badge when GitHub unreachable', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          currentVersion: '2.15.0',
          latestVersion: '2.15.0',
          reachable: false,
          updateAvailable: false,
          updateCommand: "pct exec <CT_ID> -- bash -c 'curl -fsSL https://example.test/quick-install.sh | bash'",
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    );

    render(
      <SettingsView
        status={{
          mode: 'live',
          demo: false,
          pveConfigured: true,
          pbsConfigured: false,
          connected: true,
          host: 'pve.lan:8006',
          dockerConfigured: true,
          composeConfigured: true,
          snapshotRollbackEnabled: false,
          webhookConfigured: false,
          alertCpuThreshold: 85,
          alertMemoryThreshold: 90,
          alertStorageThreshold: 88,
          timezone: 'Europe/Nicosia',
          trustProxy: false,
          activeSessions: 3,
        }}
        refreshIntervalMs={15000}
        onChangeRefreshInterval={() => {}}
        toast={() => {}}
      />
    );

    expect(screen.getByText('Colors, theme & density')).toBeInTheDocument();
    expect(screen.getByText('Europe/Nicosia')).toBeInTheDocument();
    expect(screen.getByText(/CPU 85% · RAM 90% · Disk 88%/)).toBeInTheDocument();
    expect(screen.getByText('3')).toBeInTheDocument();
    expect(await screen.findByText(/Offline · v2\.15\.0/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Import JSON/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Sign out others/i })).toBeInTheDocument();
  });

  function show(status: Partial<StatusResponse> | null, routes: Record<string, unknown>) {
    const toast = vi.fn();
    fakeApi({ '/api/update-check': { reachable: true, updateAvailable: false, currentVersion: '2.17.0', latestVersion: '2.17.0' }, ...routes });
    render(<SettingsView status={status as StatusResponse | null} refreshIntervalMs={15000} onChangeRefreshInterval={() => {}} toast={toast} />);
    return toast;
  }

  it('does not invent settings or keep "checking" when the server did not answer', async () => {
    show(null, { '/api/update-check': new Failure('offline') });
    expect(await screen.findByText('Check failed')).toBeInTheDocument();
    expect(screen.queryByText(/CPU 90%/)).not.toBeInTheDocument();
    expect(screen.queryByText('Not configured')).not.toBeInTheDocument();
    expect(screen.queryByText('Disabled')).not.toBeInTheDocument();
    expect(screen.queryByText('Missing')).not.toBeInTheDocument();
  });

  it('links to the source code, as the AGPL asks, and to all licenses', () => {
    show({}, {});
    const link = (name: RegExp) => screen.getByRole('link', { name }).getAttribute('href');
    expect(link(/source code/)).toBe('https://github.com/kotsioskl2/nexus-prox-manager');
    expect(link(/AGPL-3\.0/)).toBe('https://www.gnu.org/licenses/agpl-3.0.html');
    expect(link(/libraries/)).toBe('/third-party-licenses.txt');
  });

  it('reports diagnostics errors as errors', async () => {
    const toast = show({}, { '/api/diagnostics': { summary: { total: 1, passed: 0, warnings: 0, errors: 1 }, checks: [] } });
    fireEvent.click(screen.getByRole('button', { name: 'Run diagnostics' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Diagnostics found errors.', 'error'));
  });

  it.each([
    [1, 'No other sessions were signed in. This browser stays signed in.'],
    [3, 'Signed out 2 other sessions. This browser stays signed in.'],
  ])('does not count this browser among the other devices (%i revoked)', async (revoked, message) => {
    const toast = show({}, { '/api/auth/logout-all': { revoked } });
    fireEvent.click(screen.getByRole('button', { name: /Sign out others/ }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(message));
  });

  it('imports only what can be imported, not the alerts and history that make an export large', async () => {
    const toast = show({}, { '/api/import-state': { summary: { bookmarks: { imported: 1, skipped: 0 } } } });
    const settings = { bookmarks: [{ name: 'NAS' }], backupPolicies: [{ vmid: 101 }], maintenanceWindows: [{ label: 'Updates' }] };
    const file = new File([JSON.stringify({ app: 'NEXUS Server Manager', ...settings, alerts: [{ id: 'a' }], audit: [{ action: 'x' }] })], 'state.json');
    fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [file] } });
    await waitFor(() => expect(toast).toHaveBeenCalled());
    const [, init] = vi.mocked(globalThis.fetch).mock.calls.find(([url]) => url === '/api/import-state')!;
    expect(JSON.parse(String(init!.body))).toEqual(settings);
  });

  it('says when an import skipped entries', async () => {
    const toast = show({}, {
      '/api/import-state': { summary: { bookmarks: { imported: 0, skipped: 2 }, backupPolicies: { imported: 0, skipped: 1 }, maintenanceWindows: { imported: 0, skipped: 0 } } },
    });
    const file = new File(['{}'], 'state.json', { type: 'application/json' });
    fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [file] } });
    await waitFor(() =>
      expect(toast).toHaveBeenCalledWith('Imported 0 bookmarks, 0 policies, 0 windows. Skipped 3 (already here or not valid).', 'info')
    );
  });
});
