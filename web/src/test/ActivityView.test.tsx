import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { ActivityView } from '../views/ActivityView';
import type { ProxmoxTask } from '../types';

function renderTask(task: Partial<ProxmoxTask>) {
  const tasks = [{ upid: 'UPID:pve:1', node: 'pve', type: 'vzdump', starttime: 1000, ...task }];
  render(<ActivityView overview={{ connected: true, nodes: [], resources: [], tasks, fetchedAt: '' }} toast={() => {}} />);
}

describe('ActivityView', () => {
  it.each([
    ['job errors', 'rose'],
    ["command 'apt-get update' failed: exit code 255", 'rose'],
    ['interrupted by signal', 'rose'],
    ['WARNINGS: 2', 'amber'],
    ['OK', 'emerald'],
  ])('colours a task that ended with "%s"', (status, colour) => {
    renderTask({ status, endtime: 2000 });
    expect(screen.getByText(status).className).toContain(colour);
  });

  it('only calls a task running while it has not ended', () => {
    renderTask({});
    expect(screen.getByText('Running')).toBeInTheDocument();
  });

  it('calls a task that ended without a result unknown', () => {
    renderTask({ endtime: 2000 });
    expect(screen.getByText('Unknown').className).toContain('amber');
    expect(screen.queryByText('Running')).not.toBeInTheDocument();
  });

  it('says why the task list is empty when Proxmox refuses it', () => {
    render(
      <ActivityView
        overview={{ connected: true, nodes: [], resources: [], tasks: [], tasksError: 'Proxmox API error: HTTP 403', fetchedAt: '' }}
        toast={() => {}}
      />
    );
    expect(screen.getByText("Can't read the task list")).toBeInTheDocument();
    expect(screen.getByText('Proxmox API error: HTTP 403')).toBeInTheDocument();
  });

  it('does not claim there are no tasks before Proxmox has answered', () => {
    render(<ActivityView overview={null} toast={() => {}} />);
    expect(screen.queryByText('No tasks recorded')).not.toBeInTheDocument();
  });
});
