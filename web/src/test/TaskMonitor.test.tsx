import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { TaskMonitor } from '../components/TaskMonitor';

describe('TaskMonitor', () => {
  it('renders simulated OK immediately for demo-* UPIDs', async () => {
    render(<TaskMonitor node="pve" upid="demo-clone-task" title="Clone 100" onClose={() => {}} />);
    expect(await screen.findByText('OK (demo)')).toBeInTheDocument();
    expect(screen.getByText(/Simulated task: demo-clone-task/)).toBeInTheDocument();
  });

  it('renders amber warning badge when exit status starts with WARNINGS:', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(
        JSON.stringify({
          status: { status: 'stopped', exitstatus: 'WARNINGS: 1' },
          log: [{ t: 'TASK WARNINGS: 1' }],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    );

    render(<TaskMonitor node="pve" upid="UPID:pve:0001:test:" title="Backup" onClose={() => {}} />);
    const badge = await screen.findByText('WARNINGS: 1');
    expect(badge.className).toContain('amber');
  });

  it('retries transient poll errors before failing permanently', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockRejectedValueOnce(new Error('temporary glitch'))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            status: { status: 'stopped', exitstatus: 'OK' },
            log: [{ t: 'TASK OK' }],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      );

    render(<TaskMonitor node="pve" upid="UPID:pve:0002:retry:" title="Snapshot" onClose={() => {}} />);
    await waitFor(() => expect(screen.getByText('OK')).toBeInTheDocument(), { timeout: 5000 });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });
});
