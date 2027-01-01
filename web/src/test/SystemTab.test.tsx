import React from 'react';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { SystemTab } from '../views/ops/SystemTab';

const renderTab = (props: Partial<React.ComponentProps<typeof SystemTab>>) =>
  render(<SystemTab cluster={null} inventory={null} firewall={null} sdn={null} maintenance={null} {...props} />);

const badge = (text: string) => screen.getByText(text).className;

describe('SystemTab', () => {
  it('shows a failing disk in red, with its temperature when known', () => {
    renderTab({
      inventory: {
        disks: [
          { devpath: '/dev/sda', model: 'Old HDD', size: 1024 ** 4, smart: { health: 'FAILED!', temperature: 51 } },
          { devpath: '/dev/sdb', model: 'Good SSD', size: 1024 ** 4, smart: { health: 'PASSED', temperature: null } },
          { devpath: '/dev/sdc', model: 'USB', size: 1024 ** 4, smart: null, smartError: 'not supported' },
        ],
      },
    });
    expect(badge('FAILED!')).toContain('rose');
    expect(badge('PASSED')).toContain('emerald');
    expect(badge('unknown')).toContain('slate');
    expect(screen.getAllByText(/°C/)).toHaveLength(1);
    expect(screen.getByText(/Old HDD.*51 °C/)).toBeInTheDocument();
  });

  it('gives the reason instead of "(0)" when the update list is refused', () => {
    renderTab({ maintenance: { updates: [], repositories: [], errors: { updates: 'Permission check failed' } } });
    expect(screen.getByText('Pending Updates')).toBeInTheDocument();
    expect(screen.getByText('Permission check failed')).toBeInTheDocument();
    expect(screen.getByText('APT Repositories (0)')).toBeInTheDocument();
  });

  it('never reads a failed request as "nothing there"', () => {
    renderTab({});
    expect(screen.getAllByText('Could not be loaded from Proxmox.').length).toBeGreaterThan(5);
    expect(screen.queryByText(/\(0\)|Disabled|No .*(rules|zones|repositories|updates|services)/)).not.toBeInTheDocument();
  });

  it('only calls a node firewall enabled when the cluster firewall is on', () => {
    const scope = (enabled: boolean | null, errors = {}) => ({ enabled, rules: [], errors });
    const { rerender } = renderTab({ firewall: { cluster: scope(null), host: scope(true) } });
    expect(screen.getByText('Disabled')).toBeInTheDocument();
    expect(screen.getByText('Off (cluster firewall is disabled)')).toBeInTheDocument();

    const show = (firewall: object) =>
      rerender(<SystemTab cluster={null} inventory={null} firewall={firewall} sdn={null} maintenance={null} />);
    show({ cluster: scope(true), host: scope(null) });
    expect(screen.getAllByText('Enabled')).toHaveLength(2);
    show({ cluster: scope(null, { options: 'Permission check failed' }), host: scope(true) });
    expect(screen.queryByText(/Enabled|Disabled/)).not.toBeInTheDocument();
  });

  it('shows switched-off firewall rules and what a macro really allows', () => {
    renderTab({
      firewall: {
        cluster: { enabled: true, errors: {}, rules: [{ type: 'in', action: 'ACCEPT', enabled: false, macro: 'SSH' }] },
        host: { enabled: true, errors: {}, rules: [] },
      },
    });
    expect(badge('ACCEPT (off)')).toContain('slate');
    expect(screen.getByText('SSH')).toBeInTheDocument();
  });

  it('shows HA, SDN and service faults in red', () => {
    renderTab({
      cluster: {
        nodes: [{ name: 'pve', online: null }],
        haResources: [{ sid: 'vm:100', state: 'started' }],
        haStatus: [{ id: 'service:vm:100', type: 'service', state: 'error' }],
        errors: {},
      },
      sdn: { zones: [{ zone: 'lab', type: 'vxlan', status: 'pending' }], vnets: [], errors: {} },
      inventory: {
        services: [
          { name: 'pvestatd', state: 'failed', 'active-state': 'failed', 'unit-state': 'enabled' },
          { name: 'postfix', state: 'exited', 'active-state': 'active', 'unit-state': 'enabled' },
          { name: 'syslog', state: 'dead', 'active-state': 'inactive', 'unit-state': 'not-found' },
        ],
      },
    });
    expect(badge('error')).toContain('rose');
    expect(badge('pending')).toContain('amber');
    expect(badge('pvestatd: failed')).toContain('rose');
    expect(badge('postfix: exited')).toContain('emerald');
    expect(badge('syslog: not installed')).toContain('slate');
    expect(screen.queryByText('Offline')).not.toBeInTheDocument();
  });
});
