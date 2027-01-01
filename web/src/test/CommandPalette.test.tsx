import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeAll, describe, expect, it } from 'vitest';
import { CommandPalette } from '../components/CommandPalette';
import type { DockerContainer, ProxmoxResource } from '../types';

beforeAll(() => {
  // jsdom has no layout, so it does not implement scrollIntoView.
  Element.prototype.scrollIntoView = () => {};
});

describe('CommandPalette', () => {
  it('finds every container, and labels templates as templates', () => {
    const containers = Array.from({ length: 25 }, (_, i): DockerContainer => ({ id: `c${i}`, name: `app-${i}`, image: 'demo', state: 'running' }));
    const template: ProxmoxResource = { id: 'qemu/9000', type: 'qemu', node: 'pve', vmid: 9000, name: 'debian-base', status: 'stopped', template: 1 };
    const noop = () => {};
    render(
      <CommandPalette
        open
        onClose={noop}
        resources={[template]}
        dockerContainers={containers}
        bookmarks={[]}
        onNavigate={noop}
        onOpenGuest={noop}
        onOpenOps={noop}
        onRefresh={noop}
      />
    );
    expect(screen.getByText('QEMU 9000 · template')).toBeInTheDocument();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'app-24' } });
    expect(screen.getByText('app-24')).toBeInTheDocument();
  });
});
