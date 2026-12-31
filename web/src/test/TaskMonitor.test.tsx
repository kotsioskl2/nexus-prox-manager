import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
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

  it.each([
    ['job errors', 'job errors', 'rose'],
    ['interrupted by signal', 'interrupted by signal', 'rose'],
    [undefined, 'Ended, result unknown', 'amber'],
  ])('never shows a task that ended with "%s" as a success', async (exitstatus, label, colour) => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ status: { status: 'stopped', exitstatus }, log: [] }), { status: 200 })
    );
    const onDone = vi.fn();
    render(<TaskMonitor node="pve" upid="UPID:pve:0003:fail:" onClose={() => {}} onDone={onDone} />);
    expect((await screen.findByText(label)).className).toContain(colour);
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it('says the status is unknown, not failed, when it cannot be read', async () => {
    vi.useFakeTimers();
    try {
      vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('offline'));
      render(<TaskMonitor node="pve" upid="UPID:pve:0004:lost:" onClose={() => {}} />);
      await act(() => vi.advanceTimersByTimeAsync(15_000));
      expect(screen.getByText('Status unknown').className).toContain('amber');
      expect(screen.getByText(/offline[^]*may still be running/)).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});
