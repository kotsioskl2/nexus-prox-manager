import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeBackupArchive, planBackupRetention, buildRestorePreflight } from '../src/backup-lifecycle.js';

const now = new Date('2026-12-30T12:00:00.000Z');
const nowSeconds = Math.floor(now.getTime() / 1000);
const qemu = (id, ageDays, suffix = '02_00_00') => ({
  volid: `local:backup/vzdump-qemu-${id}-2026_12_30-${suffix}.vma.zst`,
  vmid: id,
  ctime: nowSeconds - ageDays * 86400,
  size: 1024 * 1024 * 1024,
  format: 'vma.zst',
});

test('backup metadata normalizes archive identity, date, age, size and verification state', () => {
  const archive = normalizeBackupArchive(qemu(101, 2), nowSeconds);
  assert.equal(archive.vmid, 101);
  assert.equal(archive.archiveType, 'qemu');
  assert.equal(archive.ageDays, 2);
  assert.equal(archive.size, 1024 ** 3);
  assert.equal(archive.integrity, 'not-verified');
  assert.match(archive.fileName, /^vzdump-qemu-101-/);
});

test('retention review protects newest N and archives inside age window', () => {
  const plan = planBackupRetention([qemu(101, 2), qemu(101, 40, '01_00_00'), qemu(101, 80, '00_00_00')], { keepLast: 2, maxAgeDays: 30, now });
  assert.equal(plan.summary.total, 3);
  assert.equal(plan.summary.protectedNewest, 2);
  assert.equal(plan.summary.reviewOlder, 1);
  assert.equal(plan.summary.reviewOlderBytes, 1024 ** 3);
  assert.equal(plan.deletionEnabled, false);
  assert.ok(plan.archives.some(item => item.retentionState === 'review-older'));
});

test('retention review never recommends deleting unknown-date archives', () => {
  const missingDate = { ...qemu(101, 5), ctime: null };
  const plan = planBackupRetention([missingDate, qemu(101, 100, '00_00_00'), qemu(101, 2, '01_00_00')], { keepLast: 1, maxAgeDays: 30, now });
  assert.equal(plan.summary.unknownDate, 1);
  assert.equal(plan.archives.find(item => item.ctime === null).retentionState, 'date-unknown');
  assert.equal(plan.summary.reviewOlder, 1);
});

test('retention review rejects unsafe bounds', () => {
  assert.throws(() => planBackupRetention([], { keepLast: 0 }), /Keep newest/);
  assert.throws(() => planBackupRetention([], { maxAgeDays: 5000 }), /Age limit/);
});

test('restore preflight confirms archive, guest ID and target storage compatibility', () => {
  const backup = qemu(101, 3);
  backup.volid = 'local:backup/vzdump-qemu-101-2026_12_27-02_00_00.vma.zst';
  const result = buildRestorePreflight({
    node: 'prodesk', type: 'qemu', archive: backup.volid, newVmid: 250, storage: 'local-lvm',
    backups: [backup], resources: [{ type: 'lxc', vmid: 201, node: 'prodesk' }],
    targetStorage: { storage: 'local-lvm', active: 1, content: 'images,rootdir' },
    storageStatus: { avail: 100 * 1024 ** 3, total: 200 * 1024 ** 3 }, now,
  });
  assert.equal(result.ready, true);
  assert.equal(result.checks.archiveExists, true);
  assert.equal(result.checks.targetIdAvailable, true);
  assert.equal(result.target.compatible, true);
  assert.ok(result.warnings.some(item => item.includes('not an integrity test')));
});

test('restore preflight rejects absent archives, target ID collisions and incompatible storage', () => {
  const backup = qemu(101, 3);
  backup.volid = 'local:backup/vzdump-qemu-101-2026_12_27-02_00_00.vma.zst';
  const base = { node: 'prodesk', type: 'qemu', archive: backup.volid, newVmid: 250, backups: [backup], resources: [], now };
  assert.throws(() => buildRestorePreflight({ ...base, archive: 'local:backup/vzdump-qemu-101-2026_12_26-02_00_00.vma.zst' }), /no longer present/);
  assert.throws(() => buildRestorePreflight({ ...base, resources: [{ type: 'qemu', vmid: 250, node: 'other' }] }), /already in use/);
  assert.throws(() => buildRestorePreflight({ ...base, storage: 'ct-store', targetStorage: { storage: 'ct-store', active: 1, content: 'rootdir,backup' } }), /does not advertise images/);
});
