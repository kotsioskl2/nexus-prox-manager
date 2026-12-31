import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SettingsView } from '../views/SettingsView';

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
});
