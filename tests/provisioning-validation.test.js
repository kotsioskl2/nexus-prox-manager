import test from 'node:test';
import assert from 'node:assert/strict';
import { validateCreateGuestInput } from '../src/proxmox.js';

const baseVm = {
  node: 'prodesk', type: 'qemu', vmid: 250, name: 'debian-lab', cores: 2,
  memory: 2048, diskGb: 32, storage: 'local-lvm', bridge: 'vmbr0',
  iso: 'local:iso/debian-12.8.0-amd64-netinst.iso', ostype: 'l26',
};

test('QEMU guest provisioning accepts a well-formed installation request', () => {
  const guest = validateCreateGuestInput(baseVm);
  assert.equal(guest.vmid, 250);
  assert.equal(guest.type, 'qemu');
  assert.equal(guest.diskGb, 32);
  assert.equal(guest.iso, baseVm.iso);
});

test('LXC provisioning accepts a validated template and bounded resources', () => {
  const guest = validateCreateGuestInput({
    node: 'prodesk', type: 'lxc', vmid: 251, name: 'dns-container', cores: 1,
    memory: 512, diskGb: 8, storage: 'local-lvm', bridge: 'vmbr0',
    template: 'local:vztmpl/debian-12-standard_12.7-1_amd64.tar.zst', swap: 256,
    sshPublicKeys: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIFJ4pK0z7Xy6Xn2m8rJ4v7n0m3v1q9w2s5a8b0c1d2e3 test-key',
  });
  assert.equal(guest.type, 'lxc');
  assert.equal(guest.swap, 256);
  assert.match(guest.sshPublicKeys, /^ssh-ed25519/);
});

test('guest provisioning rejects invalid IDs, names, resource sizes and unsafe volume identifiers', () => {
  assert.throws(() => validateCreateGuestInput({ ...baseVm, vmid: 99 }), /Invalid VM\/CT ID/);
  assert.throws(() => validateCreateGuestInput({ ...baseVm, name: '../bad' }), /Guest name/);
  assert.throws(() => validateCreateGuestInput({ ...baseVm, cores: 33 }), /CPU cores/);
  assert.throws(() => validateCreateGuestInput({ ...baseVm, diskGb: 0 }), /Disk size/);
  assert.throws(() => validateCreateGuestInput({ ...baseVm, iso: 'local:iso/../../root.iso' }), /valid Proxmox ISO/);
  assert.throws(() => validateCreateGuestInput({ ...baseVm, storage: '../../root' }), /storage identifier/);
  assert.throws(() => validateCreateGuestInput({ node: 'prodesk', type: 'lxc', vmid: 252, name: 'ct', cores: 1, memory: 512, diskGb: 8, storage: 'local-lvm', bridge: 'vmbr0', template: 'local:vztmpl/debian.tar.zst', sshPublicKeys: 'not-a-key' }), /valid OpenSSH public key/);
  assert.throws(() => validateCreateGuestInput({ node: 'prodesk', type: 'lxc', vmid: 252, name: 'ct', cores: 1, memory: 512, diskGb: 8, storage: 'local-lvm', bridge: 'vmbr0', template: 'local:vztmpl/debian.tar.zst' }), /Provide an SSH public key or an initial LXC root password/);
  assert.throws(() => validateCreateGuestInput({ node: 'prodesk', type: 'lxc', vmid: 252, name: 'ct', cores: 1, memory: 512, diskGb: 8, storage: 'local-lvm', bridge: 'vmbr0', template: 'local:vztmpl/debian.tar.zst', rootPassword: 'weak' }), /12–128/);
});
