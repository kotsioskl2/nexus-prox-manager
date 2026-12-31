import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { DockerView } from '../views/DockerView';
import { Failure, fakeApi } from './fakeApi';

const container = (name: string, state: string, status: string, extra: object = {}) => ({ id: name, name, image: 'demo:1', state, status, ports: [], ...extra });

/** A healthy engine; each test overrides only what it is about. */
const engine = {
  '/api/docker/status': { available: true },
  '/api/docker/containers': { containers: [container('web', 'running', 'Up 2 hours')] },
  '/api/docker/images': { images: [] },
  '/api/docker/compose/projects': { configured: true, projects: [] },
  '/api/docker/compose/history': { history: [] },
  '/api/docker/maintenance': { summary: { unusedImageCount: 1, stoppedContainerCount: 0, unusedImageBytes: 1024 }, recommendations: [] },
};

function show(routes: Record<string, unknown> = {}, toast: (msg: string, tone?: string) => void = () => {}) {
  const fetchSpy = fakeApi({ ...engine, ...routes });
  render(<DockerView onContainersCount={() => {}} toast={toast} confirm={async () => true} />);
  return fetchSpy;
}

const kpi = (label: string) => screen.getByText(label, { selector: '.font-mono' }).nextElementSibling?.textContent;

describe('DockerView', () => {
  it('does not show unhealthy, crash-looping or crashed containers as fine', async () => {
    show({
      '/api/docker/containers': {
        containers: [
          container('web', 'running', 'Up 2 hours (healthy)', { health: 'healthy' }),
          container('sick', 'running', 'Up 2 hours (unhealthy)', { health: 'unhealthy' }),
          container('booting', 'running', 'Up 5 seconds (health: starting)', { health: 'starting' }),
          container('loop', 'restarting', 'Restarting (1) 5 seconds ago'),
          container('crashed', 'exited', 'Exited (1) 3 minutes ago'),
          container('stopped', 'exited', 'Exited (143) 2 days ago'),
        ],
      },
    });
    expect((await screen.findByText('Unhealthy')).className).toContain('red');
    expect(screen.getByText('Starting').className).toContain('cyan');
    expect(screen.getByText('Restarting (1) 5 seconds ago').className).toContain('red');
    expect(screen.getByText('Exited (1) 3 minutes ago').className).toContain('red');
    expect(screen.getByText('Exited (143) 2 days ago').className).toContain('slate');
    expect(kpi('Containers')).toBe('6');
    expect(kpi('Stopped')).toBe('2');
    expect(screen.getByText('1 paused or restarting')).toBeInTheDocument();
  });

  it('shows failed requests as failed, not as zero or none', async () => {
    show({
      '/api/docker/containers': new Failure('Timed out connecting to Docker.', 503),
      '/api/docker/images': new Failure('images timed out', 503),
      '/api/docker/compose/projects': new Failure('EACCES: permission denied', 503),
      '/api/docker/compose/history': new Failure('Compose update history is unreadable', 503),
    });
    expect(await screen.findByText('Unable to load containers')).toBeInTheDocument();
    expect(kpi('Containers')).toBe('—');
    expect(kpi('Stopped')).toBe('—');

    fireEvent.click(screen.getByRole('tab', { name: 'Stacks & Images' }));
    expect(await screen.findByText('Unable to load Docker images')).toBeInTheDocument();
    expect(screen.getByText('Unable to load Compose projects')).toBeInTheDocument();
    expect(screen.getByText(/Unable to load update history: Compose update history is unreadable/)).toBeInTheDocument();
    expect(screen.queryByText(/0 images cached/)).not.toBeInTheDocument();
    expect(kpi('Compose Stacks')).toBe('—');
  });

  it('does not blame the Docker socket when NEXUS itself did not answer', async () => {
    let answer: unknown = new Failure('Too many requests.', 429);
    show({ '/api/docker/status': () => answer });
    expect(await screen.findByText('Could not load Docker status')).toBeInTheDocument();
    expect(screen.getByText('Too many requests.')).toBeInTheDocument();
    expect(screen.queryByText(/socket|run\.sh docker/)).not.toBeInTheDocument();

    answer = { available: false, message: 'Docker socket not found at /var/run/docker.sock.' };
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByText('Docker socket is not connected')).toBeInTheDocument();
  });

  const listRequests = (fetchSpy: ReturnType<typeof show>) => fetchSpy.mock.calls.filter(([url]) => url === '/api/docker/containers').length;

  it('says that Docker is still stopping a slow container, until the next refresh', async () => {
    const toast = vi.fn();
    const fetchSpy = show({ '/api/docker/containers/web/stop': { accepted: true, pending: true } }, toast);
    fireEvent.click(await screen.findByRole('button', { name: 'Stop' }));
    expect(await screen.findByText('Docker is still stopping this container. Press Refresh to check again.')).toBeInTheDocument();
    expect(toast).toHaveBeenCalledWith('Stop sent for web.');
    expect(listRequests(fetchSpy)).toBe(2);

    await waitFor(() => expect(screen.getByRole('button', { name: 'Refresh' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(screen.queryByText(/still stopping/)).not.toBeInTheDocument();
  });

  it('shows an action Docker refused as an error, and what the container does now', async () => {
    const toast = vi.fn();
    const fetchSpy = show({ '/api/docker/containers/web/restart': new Failure('Docker API error: no space left on device', 400) }, toast);
    fireEvent.click(await screen.findByRole('button', { name: 'Restart' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('Docker API error: no space left on device', 'error'));
    expect(screen.queryByText(/Docker is still/)).not.toBeInTheDocument();
    await waitFor(() => expect(listRequests(fetchSpy)).toBe(2));
  });

  it('tells "Compose is not set up" apart from "no stacks found"', async () => {
    show({ '/api/docker/compose/projects': { configured: false, projects: [] } });
    fireEvent.click(await screen.findByRole('tab', { name: 'Stacks & Images' }));
    expect(await screen.findByText('Compose projects are not configured')).toBeInTheDocument();
  });

  it('never offers made-up limits for saving when the current ones cannot be read', async () => {
    show({ '/api/docker/containers/web/details': new Failure('inspect failed', 400), '/api/docker/containers/web/logs': { logs: 'hello' } });
    fireEvent.click(await screen.findByRole('button', { name: 'Configure web' }));
    expect(await screen.findByText('Unable to read the current limits')).toBeInTheDocument();
    expect(screen.queryByLabelText(/Memory limit/)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Apply resource update' })).not.toBeInTheDocument();
  });

  it('passes on what Docker discarded instead of reporting a plain success', async () => {
    const toast = vi.fn();
    show(
      {
        '/api/docker/containers/web/details': { config: { memoryLimitBytes: 536870912, restartPolicy: 'always' }, stats: { memoryUsage: 1024, networkRx: null, networkTx: null } },
        '/api/docker/containers/web/logs': { logs: '' },
        '/api/docker/containers/web/configuration': { accepted: true, warnings: ['Memory limit discarded.'] },
      },
      toast
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Configure web' }));
    expect(await screen.findByLabelText(/Memory limit/)).toHaveValue(512);
    expect(screen.getByLabelText(/Memory limit/).parentElement).toHaveTextContent('Docker can change this limit, but not remove it');
    expect(screen.getByLabelText(/CPU limit/).parentElement).toHaveTextContent('0 = no limit');
    expect(screen.getByText('Not reported')).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText(/to confirm/), { target: { value: 'UPDATE web' } });
    fireEvent.click(screen.getByRole('button', { name: 'Apply resource update' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith('web: Memory limit discarded.', 'error'));
  });

  it('says how much an image update check left out', async () => {
    const toast = vi.fn();
    show(
      {
        '/api/docker/image-updates': {
          checkedAt: '2026-12-30T10:00:00Z',
          summary: { checked: 40, unresolved: 40, skipped: 12 },
          items: [{ reference: 'demo:1', status: 'unavailable', message: 'Registry could not be reached.' }],
        },
      },
      toast
    );
    fireEvent.click(await screen.findByRole('tab', { name: 'Updates & Health' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Check registry' }));
    expect(await screen.findByText(/40 could not be compared\. 12 more were not checked\./)).toBeInTheDocument();
    expect(toast).toHaveBeenCalledWith('40 of 40 image tags could not be compared.', 'info');
  });
});
