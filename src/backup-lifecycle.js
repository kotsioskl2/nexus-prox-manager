import { validateRestoreInput } from './proxmox.js';

const DAY_SECONDS = 86400;
const finiteOrNull = (v) => (v === null || v === undefined || v === '') ? null : (Number.isFinite(Number(v)) ? Number(v) : null);

function archiveIdentity(volid = '') {
  const match = String(volid).match(/vzdump-(qemu|lxc)-(\d+)-([0-9_:-]+)\.(?:vma|tar)(?:\.(?:zst|lzo|gz))?$/);
  return match ? { type: match[1], vmid: Number(match[2]) } : { type: null, vmid: null };
}

export function normalizeBackupArchive(item, nowSeconds = Math.floor(Date.now() / 1000)) {
  const volid = typeof item?.volid === 'string' ? item.volid : '';
  const identity = archiveIdentity(volid);
  const ctime = Number(item?.ctime);
  const timestamp = Number.isFinite(ctime) && ctime > 0 ? Math.floor(ctime) : null;
  const size = Number(item?.size);
  const vmid = Number(item?.vmid) || identity.vmid;
  return {
    volid,
    fileName: volid.split('/').pop() || volid,
    vmid: Number.isInteger(vmid) && vmid > 0 ? vmid : null,
    archiveType: identity.type,
    ctime: timestamp,
    createdAt: timestamp ? new Date(timestamp * 1000).toISOString() : null,
    ageDays: timestamp ? Math.max(0, (nowSeconds - timestamp) / DAY_SECONDS) : null,
    size: Number.isFinite(size) && size > 0 ? Math.floor(size) : 0,
    format: typeof item?.format === 'string' ? item.format : '',
    integrity: 'not-verified',
  };
}

function boundedInteger(value, label, min, max) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) {
    throw new Error(`${label} must be a whole number between ${min} and ${max}.`);
  }
  return number;
}

/**
 * Produce a non-destructive retention review. No archive is deleted by this module.
 * Backups are grouped per VM/CT and archive type; the newest N are always protected.
 */
export function planBackupRetention(backups, { keepLast = 3, maxAgeDays = 30, now = new Date() } = {}) {
  const keep = boundedInteger(keepLast, 'Keep newest', 1, 100);
  const ageLimit = boundedInteger(maxAgeDays, 'Age limit', 1, 3650);
  const nowSeconds = Math.floor(now.getTime() / 1000);
  const normalized = (Array.isArray(backups) ? backups : []).map(item => normalizeBackupArchive(item, nowSeconds));
  const groups = new Map();
  for (const archive of normalized) {
    const groupKey = archive.vmid ? `${archive.archiveType || 'unknown'}:${archive.vmid}` : `unknown:${archive.volid}`;
    if (!groups.has(groupKey)) groups.set(groupKey, []);
    groups.get(groupKey).push(archive);
  }

  const reviewed = [];
  for (const [groupKey, items] of groups) {
    const known = items.filter(item => item.ctime !== null).sort((a, b) => b.ctime - a.ctime || a.volid.localeCompare(b.volid));
    const newest = new Set(known.slice(0, keep).map(item => item.volid));
    for (const item of items) {
      let retentionState, reason;
      if (item.ctime === null) {
        retentionState = 'date-unknown';
        reason = 'Creation date unavailable; review manually.';
      } else if (newest.has(item.volid)) {
        retentionState = 'keep-newest';
        reason = `One of the newest ${keep} archive(s) for this guest.`;
      } else if (item.ageDays <= ageLimit) {
        retentionState = 'keep-within-age';
        reason = `Within the ${ageLimit}-day retention window.`;
      } else {
        retentionState = 'review-older';
        reason = `Older than ${ageLimit} days and outside the newest ${keep}. Review before any manual deletion.`;
      }
      reviewed.push({ ...item, groupKey, retentionState, reason });
    }
  }

  reviewed.sort((a, b) => (b.ctime || 0) - (a.ctime || 0) || a.volid.localeCompare(b.volid));
  const candidates = reviewed.filter(item => item.retentionState === 'review-older');
  return {
    rules: { keepLast: keep, maxAgeDays: ageLimit },
    summary: {
      total: reviewed.length,
      protectedNewest: reviewed.filter(item => item.retentionState === 'keep-newest').length,
      protectedByAge: reviewed.filter(item => item.retentionState === 'keep-within-age').length,
      unknownDate: reviewed.filter(item => item.retentionState === 'date-unknown').length,
      reviewOlder: candidates.length,
      reviewOlderBytes: candidates.reduce((sum, item) => sum + item.size, 0),
      totalBytes: reviewed.reduce((sum, item) => sum + item.size, 0),
    },
    archives: reviewed,
    deletionEnabled: false,
    generatedAt: new Date(nowSeconds * 1000).toISOString(),
  };
}

export function buildRestorePreflight({ node, type, archive, newVmid, storage = '', backups = [], resources = [], targetStorage = null, storageStatus = null, now = new Date() }) {
  const input = validateRestoreInput({ node, type, archive, newVmid, storage });
  const match = (Array.isArray(backups) ? backups : []).find(item => item.volid === input.archive);
  if (!match) throw new Error('The selected backup archive is no longer present on its source storage. Refresh the backup list and select it again.');

  const identity = archiveIdentity(match.volid);
  if (identity.type !== input.type || (Number(match.vmid) > 0 && Number(match.vmid) !== input.sourceVmid)) {
    throw new Error('Backup metadata does not match the selected archive type or source guest ID.');
  }

  const conflict = (Array.isArray(resources) ? resources : []).find(item =>
    ['qemu', 'lxc'].includes(item.type) && Number(item.vmid) === input.newVmid
  );
  if (conflict) throw new Error(`Guest ID ${input.newVmid} is already in use by ${String(conflict.type).toUpperCase()} on node ${conflict.node || 'the cluster'}. Choose another ID.`);

  let target = { storage: input.storage || null, checked: false, compatible: null, available: null, total: null, content: [] };
  const warnings = [
    'Archive listing metadata is not an integrity test. NEXUS has not read or checksum-verified the backup contents.',
    'A successful restore task is the practical recovery test. Restore to a disposable new guest and verify it before relying on the backup.',
  ];
  if (input.storage) {
    if (!targetStorage || targetStorage.storage !== input.storage || targetStorage.active === 0 || targetStorage.active === false || targetStorage.active === '0') {
      throw new Error('The selected target storage is not available on this node.');
    }
    const content = Array.isArray(targetStorage.content)
      ? targetStorage.content
      : String(targetStorage.content || '').split(',').map(value => value.trim()).filter(Boolean);
    const requiredContent = input.type === 'qemu' ? 'images' : 'rootdir';
    if (!content.includes(requiredContent)) {
      throw new Error(`Target storage ${input.storage} does not advertise ${requiredContent} content required for this restore.`);
    }
    const available = finiteOrNull(storageStatus?.avail);
    const total = finiteOrNull(storageStatus?.total);
    target = {
      storage: input.storage,
      checked: true,
      compatible: true,
      requiredContent,
      content,
      available,
      total,
    };
    warnings.push('The backup file size is not a safe estimate of restored virtual-disk capacity. Check the target storage headroom against the guest disks before restoring.');
  } else {
    warnings.push('No target storage was selected; Proxmox will choose its default restore destination.');
  }

  const normalized = normalizeBackupArchive(match, Math.floor(now.getTime() / 1000));
  if (normalized.ageDays !== null && normalized.ageDays > 30) warnings.push(`This archive is approximately ${Math.floor(normalized.ageDays)} days old. Confirm that it is the intended recovery point.`);
  return {
    node: input.node,
    type: input.type,
    sourceVmid: input.sourceVmid,
    newVmid: input.newVmid,
    archive: normalized,
    target,
    checks: { archiveExists: true, archiveTypeMatches: true, targetIdAvailable: true, targetStorageCompatible: input.storage ? true : null },
    warnings,
    ready: true,
    checkedAt: now.toISOString(),
  };
}
