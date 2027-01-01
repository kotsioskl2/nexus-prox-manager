import test from 'node:test';
import assert from 'node:assert/strict';
import { buildGuestConsoleReferer, buildGuestTermproxyRequest, buildGuestVncProxyRequest, validateCloneInput, validateRestoreInput, parseProxmoxSize, estimateProvisionedGuestBytes, normalizeNetworkInventory, normalizeSdnInventory, normalizeClusterHealth, normalizeProvisioningCapacity, normalizeAptMaintenance, validateStorageCapacity, normalizeFirewallRules, normalizeFirewallScope, validatePbsRestoreInput } from '../src/proxmox.js';

test('clone validation accepts separate, well-formed guest IDs and a selected storage target', () => {
  const clone = validateCloneInput({ node: 'prodesk', type: 'qemu', vmid: 100, newVmid: 250, name: 'ubuntu-lab-copy', storage: 'local-lvm' });
  assert.equal(clone.vmid, 100);
  assert.equal(clone.newVmid, 250);
  assert.equal(clone.storage, 'local-lvm');
});

test('clone validation rejects source ID reuse, malformed names and unsafe storage IDs', () => {
  assert.throws(() => validateCloneInput({ node: 'prodesk', type: 'qemu', vmid: 100, newVmid: 100, name: 'copy' }), /different VM\/CT ID/);
  assert.throws(() => validateCloneInput({ node: 'prodesk', type: 'lxc', vmid: 100, newVmid: 250, name: '-bad-host' }), /host name/);
  assert.throws(() => validateCloneInput({ node: 'prodesk', type: 'qemu', vmid: 100, newVmid: 250, name: 'bad_name' }), /host name/);
  assert.throws(() => validateCloneInput({ node: 'prodesk', type: 'qemu', vmid: 100, newVmid: 250, name: 'copy', storage: '../../root' }), /storage identifier/);
});


test('backup restore validation accepts a matching archive and new target ID', () => {
  const restore = validateRestoreInput({ node: 'prodesk', type: 'qemu', archive: 'local:backup/vzdump-qemu-101-2026_12_29-02_00_00.vma.zst', newVmid: 250, storage: 'local-lvm' });
  assert.equal(restore.sourceVmid, 101);
  assert.equal(restore.newVmid, 250);
  assert.equal(restore.type, 'qemu');
});

test('backup restore validation rejects overwrites, mismatched types and unsafe archive paths', () => {
  const archive = 'local:backup/vzdump-qemu-101-2026_12_29-02_00_00.vma.zst';
  assert.throws(() => validateRestoreInput({ node: 'prodesk', type: 'qemu', archive, newVmid: 101 }), /new, unused guest ID/);
  assert.throws(() => validateRestoreInput({ node: 'prodesk', type: 'lxc', archive, newVmid: 250 }), /does not match/);
  assert.throws(() => validateRestoreInput({ node: 'prodesk', type: 'qemu', archive: 'local:backup/../../etc/passwd', newVmid: 250 }), /valid Proxmox/);
});


test('backup size estimates parse Proxmox units and skip installation media', () => {
  assert.equal(parseProxmoxSize('32G'), 32 * 1024 ** 3);
  assert.equal(parseProxmoxSize('512M'), 512 * 1024 ** 2);
  assert.equal(parseProxmoxSize('not-a-size'), 0);
  const estimate = estimateProvisionedGuestBytes('qemu', {
    scsi0: 'local-lvm:vm-101-disk-0,discard=on,size=32G',
    ide2: 'local:iso/debian.iso,media=cdrom',
    scsi1: 'local-lvm:vm-101-disk-1,size=8G',
  });
  assert.equal(estimate.bytes, 40 * 1024 ** 3);
  assert.deepEqual(estimate.disks.map(item => item.key), ['scsi0', 'scsi1']);
});


test('host network inventory normalizes bridge VLAN, ports, addresses, bonds and active state', () => {
  const items = normalizeNetworkInventory([
    { iface: 'vmbr0', type: 'bridge', active: 1, autostart: 1, cidr: '192.168.1.20/24', gateway: '192.168.1.1', bridge_ports: 'enp1s0 enp2s0', bridge_vlan_aware: 1, bridge_vids: '2-4094', mtu: 1500 },
    { iface: 'bond0', type: 'bond', active: 0, bond_mode: '802.3ad', slaves: 'enp3s0,enp4s0' },
    { iface: 'vmbr20', type: 'bridge', active: '0' },
  ]);
  assert.equal(items.length, 3);
  const bridge = items.find(item => item.iface === 'vmbr0');
  assert.equal(bridge.vlanAware, true);
  assert.deepEqual(bridge.bridgePorts, ['enp1s0', 'enp2s0']);
  assert.equal(bridge.vlanIds, '2-4094');
  assert.equal(bridge.gateway, '192.168.1.1');
  assert.equal(bridge.active, true);
  const bond = items.find(item => item.iface === 'bond0');
  assert.equal(bond.bondMode, '802.3ad');
  assert.deepEqual(bond.bondSlaves, ['enp3s0', 'enp4s0']);
  assert.equal(bond.active, false);
});


test('provisioning capacity summarizes physical resources and guest commitments for the selected node', () => {
  const capacity = normalizeProvisioningCapacity({
    cpuinfo: { cpus: 8 }, memory: { total: 16 * 1024 ** 3, used: 6 * 1024 ** 3 },
  }, [
    { type: 'qemu', node: 'prodesk', maxcpu: 2, maxmem: 2 * 1024 ** 3 },
    { type: 'lxc', node: 'prodesk', maxcpu: 1, maxmem: 512 * 1024 ** 2 },
    { type: 'qemu', node: 'other', maxcpu: 16, maxmem: 8 * 1024 ** 3 },
    { type: 'lxc', node: 'prodesk', maxcpu: 4, maxmem: 4 * 1024 ** 3 },
  ], 'prodesk');
  assert.equal(capacity.cpuThreads, 8);
  assert.equal(capacity.memoryFreeBytes, 10 * 1024 ** 3);
  assert.equal(capacity.allocatedVcpu, 7);
  assert.equal(capacity.allocatedMemoryBytes, 6.5 * 1024 ** 3);
  assert.equal(capacity.configuredGuests, 3);
});

test('provisioning capacity leaves out templates, which never use CPU or memory', () => {
  const capacity = normalizeProvisioningCapacity({ cpuinfo: { cpus: 8 }, memory: { total: 16 * 1024 ** 3, used: 6 * 1024 ** 3 } }, [
    { type: 'qemu', node: 'prodesk', template: 0, maxcpu: 2, maxmem: 2 * 1024 ** 3 },
    { type: 'qemu', node: 'prodesk', template: 1, maxcpu: 4, maxmem: 8 * 1024 ** 3 },
  ], 'prodesk');
  assert.equal(capacity.allocatedVcpu, 2);
  assert.equal(capacity.allocatedMemoryBytes, 2 * 1024 ** 3);
  assert.equal(capacity.configuredGuests, 1);
});

test('network inventory reads the VLAN number from the vlan-id field Proxmox returns', () => {
  const [vlan, plain] = normalizeNetworkInventory([{ iface: 'eno1.20', type: 'vlan', 'vlan-id': '20', 'vlan-raw-device': 'eno1' }, { iface: 'vmbr0', type: 'bridge' }]);
  assert.equal(vlan.vlanId, 20);
  assert.equal(plain.vlanId, null);
});

test('network inventory preserves unknown active state instead of reporting a false DOWN status', () => {
  const [item] = normalizeNetworkInventory([{ iface: 'vmbr9', type: 'bridge' }]);
  assert.equal(item.active, null);
});

test('SDN inventory normalizes zones, VNET tags and per-node status without exposing unknown fields', () => {
  const data = normalizeSdnInventory({
    zones: [
      { zone: 'lan-zone', type: 'vlan', bridge: 'vmbr0', mtu: 1500, ipam: 'pve', password: 'must-not-leak' },
      { zone: 'overlay', type: 'vxlan', bridge: 'vmbr1' },
    ],
    vnets: [
      { vnet: 'vnet20', zone: 'lan-zone', tag: 20, alias: 'Lab', vlanaware: 1, 'isolate-ports': 1, secret: 'must-not-leak' },
      { vnet: 'vnet100', zone: 'overlay', tag: '10100' },
    ],
    nodeStatus: [{ zone: 'lan-zone', status: 'available' }],
  }, 'prodesk');
  assert.equal(data.readOnly, true);
  assert.equal(data.zones[0].status, 'available');
  assert.equal(data.zones[1].status, '');
  const labVnet = data.vnets.find(item => item.vnet === 'vnet20');
  assert.equal(labVnet.tag, 20);
  assert.equal(labVnet.vlanAware, true);
  assert.equal(labVnet.isolatePorts, true);
  assert.equal(Object.hasOwn(data.zones.find(item => item.zone === 'lan-zone'), 'password'), false);
  assert.equal(Object.hasOwn(labVnet, 'secret'), false);
});

test('cluster health distinguishes quorum, offline nodes and HA resources with a safe field allow-list', () => {
  const data = normalizeClusterHealth({
    status: [
      { type: 'cluster', id: 'cluster', name: 'lab', nodes: 2, quorate: 1, version: 7 },
      { type: 'node', id: 'node/pve1', name: 'pve1', ip: '192.0.2.1', nodeid: 1, online: 1, local: 1 },
      { type: 'node', id: 'node/pve2', name: 'pve2', ip: '192.0.2.2', nodeid: 2, online: 0, local: 0 },
    ],
    haStatus: [{ id: 'vm:100', status: 'started', node: 'pve1', crm_state: 'master', privateToken: 'must-not-leak' }],
    haResources: [{ sid: 'vm:100', type: 'vm', state: 'started', node: 'pve1', group: 'preferred', secret: 'must-not-leak' }],
  });
  assert.equal(data.readOnly, true);
  assert.equal(data.cluster.quorate, true);
  assert.equal(data.nodes.length, 2);
  assert.equal(data.nodes.find(node => node.name === 'pve2').online, false);
  assert.equal(data.haResources[0].sid, 'vm:100');
  assert.equal(data.haStatus[0].crmState, 'master');
  assert.equal(Object.hasOwn(data.haStatus[0], 'privateToken'), false);
  assert.equal(Object.hasOwn(data.haResources[0], 'secret'), false);
});


test('APT maintenance normalizer produces read-only package, repository and transaction summaries', () => {
  const data = normalizeAptMaintenance({
    updates: [{ package: 'pve-manager', 'old-version': '8.4.1', version: '8.4.5', section: 'admin', arch: 'amd64' }],
    repositories: { files: [{ path: '/etc/apt/sources.list', repositories: [{ enabled: 1, types: ['deb'], uris: ['https://download.example/debian'], suites: ['trixie'], components: ['main'] }] }] },
    history: [{ starttime: 1700000000, endtime: 1700000060, commandline: 'apt-get upgrade', status: 'completed' }],
    errors: { updates: null, repositories: null, history: null },
  }, 'prodesk');
  assert.equal(data.node, 'prodesk');
  assert.equal(data.readOnly, true);
  assert.equal(data.updates[0].availableVersion, '8.4.5');
  assert.equal(data.repositories[0].enabled, true);
  assert.equal(data.repositories[0].path, '/etc/apt/sources.list');
  assert.equal(data.history[0].command, 'apt-get upgrade');
});


test('APT maintenance normalizer reads the capitalized field names Proxmox returns', () => {
  const data = normalizeAptMaintenance({
    updates: [{ Package: 'pve-manager', Title: 'Proxmox Virtual Environment Management Tools', OldVersion: '9.1.1', Version: '9.1.4', Section: 'admin', Priority: 'optional', Arch: 'all', Origin: 'Proxmox' }],
    repositories: { files: [{ path: '/etc/apt/sources.list.d/proxmox.sources', 'file-type': 'sources', repositories: [
      { Enabled: 1, FileType: 'sources', Types: ['deb'], URIs: ['http://download.proxmox.com/debian/pve'], Suites: ['trixie'], Components: ['pve-no-subscription'] },
      { Enabled: 0, FileType: 'sources', Types: ['deb'], URIs: ['https://enterprise.proxmox.com/debian/pve'], Suites: ['trixie'], Components: ['pve-enterprise'] },
    ] }] },
  }, 'prodesk');
  assert.equal(data.updates[0].package, 'pve-manager');
  assert.equal(data.updates[0].currentVersion, '9.1.1');
  assert.equal(data.updates[0].availableVersion, '9.1.4');
  assert.equal(data.updates[0].architecture, 'all');
  assert.deepEqual(data.repositories.map(item => item.enabled), [true, false]);
  assert.deepEqual(data.repositories[0].uris, ['http://download.proxmox.com/debian/pve']);
  assert.deepEqual(data.repositories[0].components, ['pve-no-subscription']);
});


test('guest disk capacity preflight compares requested bytes with reported free storage', () => {
  const enough = validateStorageCapacity({ availableBytes: 40 * 1024 ** 3, diskGb: 32 });
  assert.equal(enough.known, true);
  assert.equal(enough.enough, true);
  const insufficient = validateStorageCapacity({ availableBytes: 8 * 1024 ** 3, diskGb: 32 });
  assert.equal(insufficient.enough, false);
  assert.equal(validateStorageCapacity({ availableBytes: null, diskGb: 32 }).known, false);
  assert.throws(() => validateStorageCapacity({ availableBytes: -1, diskGb: 32 }), /invalid free-space/);
});


test('firewall normalizers preserve rule direction, matching fields and enabled state', () => {
  const rules = normalizeFirewallRules([
    { pos: 0, enable: 1, type: 'in', action: 'ACCEPT', source: '192.168.1.0/24', proto: 'tcp', dport: '8006', comment: 'LAN access' },
    { pos: 1, enable: 0, type: 'in', action: 'DROP', source: '0.0.0.0/0', proto: 'tcp', dport: '22' },
  ]);
  assert.equal(rules[0].enabled, true);
  assert.equal(rules[0].destinationPort, '8006');
  assert.equal(rules[1].enabled, false);
  const scope = normalizeFirewallScope({ enable: 1, policy_in: 'DROP', policy_out: 'ACCEPT' }, rules);
  assert.equal(scope.enabled, true);
  assert.equal(scope.policyIn, 'DROP');
  assert.equal(scope.enabledRules, 1);
});


test('guest terminal referer explicitly selects Proxmox xterm.js mode with validated guest identity', () => {
  const url = new URL(buildGuestConsoleReferer({ pveUrl: 'https://pve.example:8006', node: 'pve-1', type: 'qemu', vmid: 101, name: 'Ubuntu Lab' }));
  assert.equal(url.origin, 'https://pve.example:8006');
  assert.equal(url.searchParams.get('console'), 'kvm');
  assert.equal(url.searchParams.get('xtermjs'), '1');
  assert.equal(url.searchParams.get('vmid'), '101');
  assert.equal(url.searchParams.get('vmname'), 'Ubuntu-Lab');
  assert.equal(url.searchParams.get('node'), 'pve-1');
  assert.equal(url.searchParams.get('cmd'), '');
  const lxc = new URL(buildGuestConsoleReferer({ pveUrl: 'https://pve.example:8006', node: 'pve-1', type: 'lxc', vmid: 201 }));
  assert.equal(lxc.searchParams.get('console'), 'lxc');
  assert.throws(() => buildGuestConsoleReferer({ pveUrl: 'http://pve.example:8006', node: 'pve-1', type: 'lxc', vmid: 201 }), /HTTPS origin/);
  assert.throws(() => buildGuestConsoleReferer({ pveUrl: 'https://pve.example:8006/base', node: 'pve-1', type: 'lxc', vmid: 201 }), /HTTPS origin/);
});


test('guest terminal request sends the selected QEMU serial port and safe xterm.js referrer', () => {
  const request = buildGuestTermproxyRequest({ pveUrl: 'https://pve.example:8006', node: 'pve-1', type: 'qemu', vmid: 101, name: 'Ubuntu Lab', serial: 'serial2' });
  assert.equal(request.path, '/nodes/pve-1/qemu/101/termproxy');
  assert.equal(request.options.method, 'POST');
  assert.deepEqual(request.options.body, { serial: 'serial2' });
  assert.equal(new URL(request.options.headers.Referer).searchParams.get('xtermjs'), '1');
  const lxc = buildGuestTermproxyRequest({ pveUrl: 'https://pve.example:8006', node: 'pve-1', type: 'lxc', vmid: 201 });
  assert.equal(lxc.path, '/nodes/pve-1/lxc/201/termproxy');
  assert.equal('body' in lxc.options, false);
  assert.throws(() => buildGuestTermproxyRequest({ pveUrl: 'https://pve.example:8006', node: 'pve-1', type: 'lxc', vmid: 201, serial: 'serial0' }), /valid QEMU serial port/);
  assert.throws(() => buildGuestTermproxyRequest({ pveUrl: 'https://pve.example:8006', node: 'pve-1', type: 'qemu', vmid: 101, serial: 'serial4' }), /valid QEMU serial port/);
});


test('PBS restore requires a valid snapshot identity, new guest ID and typed confirmation', () => {
  const base = { node: 'prodesk', store: 'backup-hdd', backupType: 'vm', backupId: '100', backupTime: 1798500000, newVmid: 300, verificationState: 'verified', confirmation: 'RESTORE PBS 300' };
  const result = validatePbsRestoreInput(base);
  assert.equal(result.type, 'qemu');
  assert.equal(result.store, 'backup-hdd');
  assert.equal(result.newVmid, 300);
  assert.equal(result.requiredConfirmation, 'RESTORE PBS 300');
  assert.throws(() => validatePbsRestoreInput({ ...base, confirmation: 'yes' }), /Type RESTORE PBS 300/);
  assert.throws(() => validatePbsRestoreInput({ ...base, verificationState: 'unverified', confirmation: 'RESTORE PBS 300' }), /RESTORE UNVERIFIED PBS 300/);
  assert.throws(() => validatePbsRestoreInput({ ...base, verificationState: 'failed' }), /failed verification/);
  assert.throws(() => validatePbsRestoreInput({ ...base, backupType: 'other' }), /VM and container/);
  assert.throws(() => validatePbsRestoreInput({ ...base, store: '../etc' }), /datastore identifier/);
  assert.throws(() => validatePbsRestoreInput({ ...base, backupId: '../100' }), /backup ID/);
  assert.throws(() => validatePbsRestoreInput({ ...base, newVmid: 100, confirmation: 'RESTORE PBS 100' }), /different, new guest ID/);
});


test('graphical VM console proxy is pinned to a validated QEMU guest path', () => {
  const request = buildGuestVncProxyRequest({ node: 'pve-1', vmid: 101 });
  assert.equal(request.path, '/nodes/pve-1/qemu/101/vncproxy');
  assert.equal(request.options.method, 'POST');
  assert.deepEqual(request.options.body, { websocket: 1 });
  assert.throws(() => buildGuestVncProxyRequest({ node: '../other', vmid: 101 }), /node name/);
  assert.throws(() => buildGuestVncProxyRequest({ node: 'pve-1', vmid: 99 }), /VM\/CT ID/);
});
