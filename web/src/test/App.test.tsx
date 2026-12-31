import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import App from '../App';

describe('App boot lifecycle', () => {
  it('transitions from loading to authenticated Overview without hook-order errors', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/api/health')) {
        return new Response(JSON.stringify({ ok: true, mode: 'demo', app: 'NEXUS', version: '2.15.1' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.includes('/api/status')) {
        return new Response(
          JSON.stringify({
            mode: 'demo',
            demo: true,
            pveConfigured: true,
            pbsConfigured: false,
            connected: true,
            host: 'demo',
            dockerConfigured: false,
            composeConfigured: false,
            snapshotRollbackEnabled: false,
            webhookConfigured: false,
            alertCpuThreshold: 90,
            alertMemoryThreshold: 90,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes('/api/overview')) {
        return new Response(
          JSON.stringify({
            connected: true,
            demo: true,
            version: { version: '9.x' },
            nodes: [{ node: 'prodesk', status: 'online', cpu: 0.12, maxcpu: 8, details: { cpu: 0.12, cpus: 8, memory: { used: 4e9, total: 16e9 } } }],
            resources: [],
            tasks: [],
            fetchedAt: new Date().toISOString(),
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      }
      if (url.includes('/api/bookmarks')) {
        return new Response(JSON.stringify({ bookmarks: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      if (url.includes('/api/automation')) {
        return new Response(JSON.stringify({ policies: [], maintenanceWindows: [], alerts: [], metrics: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response(JSON.stringify({ samples: [] }), { status: 200, headers: { 'content-type': 'application/json' } });
    });

    render(<App />);
    expect(await screen.findByRole('heading', { name: /Homelab overview/i })).toBeInTheDocument();
  });
});
