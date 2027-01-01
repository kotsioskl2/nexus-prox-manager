import React, { useEffect, useState } from 'react';
import { Archive, Camera, CheckCircle2, HardDrive, ShieldAlert } from 'lucide-react';
import { api } from '../../lib/api';
import { cn, formatBytes, formatDateTime, formatTimeAgo, isTemplate } from '../../lib/format';
import { Badge, Button, Card, CardHeader, EmptyState, Field } from '../../components/ui';
import { TaskMonitor } from '../../components/TaskMonitor';
import type { ConfirmOptions, ProxmoxResource } from '../../types';

const guestKey = (g: ProxmoxResource) => `${g.type}:${g.node}:${g.vmid}`;

export function BackupsTab({
  guests,
  storages,
  primaryNode,
  refreshKey = 0,
  onRefresh,
  toast,
  confirm,
}: {
  guests: ProxmoxResource[];
  storages: ProxmoxResource[];
  primaryNode: string;
  refreshKey?: number;
  onRefresh: () => void;
  toast: (msg: string, tone?: 'success' | 'error' | 'info') => void;
  confirm: (opts: ConfirmOptions) => Promise<string | boolean | null>;
}) {
  const defaultGuest = guests.find((g) => !isTemplate(g)) || guests[0];
  const defaultGuestKey = defaultGuest ? guestKey(defaultGuest) : '';
  // Proxmox can back up a template but refuses to snapshot one.
  const snapshotGuests = guests.filter((g) => !isTemplate(g));
  const defaultSnapKey = snapshotGuests[0] ? guestKey(snapshotGuests[0]) : '';
  const hasContent = (s: ProxmoxResource, kind: string) => {
    if (!s.content) return true;
    return s.content.split(',').map((v) => v.trim()).includes(kind);
  };
  const backupStorages = storages.filter((s) => hasContent(s, 'backup'));
  const usableBackupStorages = backupStorages.length ? backupStorages : storages;
  // A storage may exist on one node only, so each form offers just what is on its own node.
  const storagesOn = (node: string) => usableBackupStorages.filter((s) => s.node === node);
  const firstChoice = (list: ProxmoxResource[]) => list.find((s) => s.storage === 'local')?.storage || list[0]?.storage || '';

  const [snapGuest, setSnapGuest] = useState(defaultSnapKey);
  const [snapName, setSnapName] = useState('');
  const [snapDesc, setSnapDesc] = useState('');
  const [snapBusy, setSnapBusy] = useState(false);

  const [bkGuest, setBkGuest] = useState(defaultGuestKey);
  const bkNode = parseGuest(bkGuest).node;
  const bkStorages = storagesOn(bkNode);
  const [bkStorage, setBkStorage] = useState(firstChoice(bkStorages));
  const [bkMode, setBkMode] = useState('snapshot');
  // Both checks remember what they were about: the answer may arrive after another choice was made.
  const spaceQuestion = `${bkGuest} ${bkStorage}`;
  const [preflight, setPreflight] = useState<{ about: string; tone: 'info' | 'amber' | 'red'; text: string } | null>(null);
  const [preflightBusy, setPreflightBusy] = useState(false);
  const [bkBusy, setBkBusy] = useState(false);

  const archiveStorages = storagesOn(primaryNode);
  const [backupStorage, setBackupStorage] = useState(firstChoice(archiveStorages));
  const [backups, setBackups] = useState<any[]>([]);
  // Kept apart from an empty list, so "failed" and "still loading" never read as "no backups".
  const [listLoading, setListLoading] = useState(true);
  const [backupsError, setBackupsError] = useState('');
  const [retentionError, setRetentionError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const [chosenArchive, setResArchive] = useState('');
  // The dropdown cannot show an archive that is not in the list, so the form must not use it either.
  const resArchive = backups.some((b) => (b.volid || b.id) === chosenArchive) ? chosenArchive : '';
  const [resType, setResType] = useState<'qemu' | 'lxc'>('qemu');
  const [resNewId, setResNewId] = useState('');
  const [resTargetStorage, setResTargetStorage] = useState('');
  const restoreQuestion = [primaryNode, resType, resArchive, resNewId, resTargetStorage].join(' ');
  const [restoreCheck, setRestoreCheck] = useState<{ about: string; ok: boolean; text: string } | null>(null);
  const [restoreCheckBusy, setRestoreCheckBusy] = useState(false);
  const [restoreBusy, setRestoreBusy] = useState(false);

  const [keepLast, setKeepLast] = useState('3');
  const [maxAgeDays, setMaxAgeDays] = useState('30');
  const [retention, setRetention] = useState<any>(null);
  const [activeTask, setActiveTask] = useState<{ node: string; upid: string; title: string } | null>(null);

  const requiredRestoreContent = resType === 'qemu' ? 'images' : 'rootdir';
  const restoreStorages = storages.filter((s) => s.node === primaryNode && hasContent(s, requiredRestoreContent));

  useEffect(() => {
    // A choice that is gone must be replaced too: the dropdown would show the first guest while the form still sent the old one.
    if (!snapshotGuests.some((g) => guestKey(g) === snapGuest)) setSnapGuest(defaultSnapKey);
    if (!guests.some((g) => guestKey(g) === bkGuest)) {
      setBkGuest(defaultGuestKey);
      setPreflight(null);
    }
    if (!bkStorages.some((s) => s.storage === bkStorage)) {
      setBkStorage(firstChoice(bkStorages));
      setPreflight(null);
    }
    if (!archiveStorages.some((s) => s.storage === backupStorage)) setBackupStorage(firstChoice(archiveStorages));
  }, [guests, storages, primaryNode, snapGuest, bkGuest, bkStorage, backupStorage]);

  useEffect(() => {
    if (resTargetStorage && !restoreStorages.some((s) => s.storage === resTargetStorage)) {
      setResTargetStorage('');
      setRestoreCheck(null);
    }
  }, [resType, resTargetStorage, restoreStorages]);

  useEffect(() => {
    // Never show one storage's archives under the name of another while the new list loads.
    setBackups([]);
    setBackupsError('');
    setRetention(null);
    setRetentionError('');
  }, [primaryNode, backupStorage]);

  useEffect(() => {
    if (!primaryNode || !backupStorage) return;
    let cancelled = false;
    const node = encodeURIComponent(primaryNode);
    const storage = encodeURIComponent(backupStorage);
    setListLoading(true);
    Promise.allSettled([
      api<any>(`/api/nodes/${node}/backups?storage=${storage}`),
      api<any>(`/api/nodes/${node}/backup-retention?storage=${storage}&keepLast=${keepLast}&maxAgeDays=${maxAgeDays}`),
    ]).then(([list, review]) => {
      if (cancelled) return;
      setBackups(list.status === 'fulfilled' ? list.value.backups || list.value.archives || [] : []);
      setBackupsError(list.status === 'rejected' ? list.reason?.message || 'Request failed.' : '');
      setRetention(review.status === 'fulfilled' ? review.value : null);
      setRetentionError(review.status === 'rejected' ? review.reason?.message || 'Request failed.' : '');
      setListLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [primaryNode, backupStorage, keepLast, maxAgeDays, refreshKey, reloadKey]);

  function parseGuest(key: string) {
    const [type, node, vmid] = key.split(':');
    return { type: type as 'qemu' | 'lxc', node, vmid: Number(vmid) };
  }

  async function submitSnapshot(e: React.FormEvent) {
    e.preventDefault();
    if (!snapGuest || snapBusy) return;
    const g = parseGuest(snapGuest);
    setSnapBusy(true);
    try {
      const res = await api<any>(`/api/resources/${encodeURIComponent(g.node)}/${g.type}/${g.vmid}/snapshots`, {
        method: 'POST',
        body: JSON.stringify({ name: snapName.trim(), description: snapDesc.trim() }),
      });
      if (res.task) setActiveTask({ node: g.node, upid: res.task, title: `Snapshot ${snapName.trim()} (${g.vmid})` });
      toast('Snapshot task accepted by Proxmox.');
      setSnapName('');
      setSnapDesc('');
    } catch (err: any) {
      toast(err.message, 'error');
    } finally {
      setSnapBusy(false);
    }
  }

  async function checkBackupPreflight() {
    if (!bkGuest || !bkStorage || preflightBusy) return;
    const g = parseGuest(bkGuest);
    setPreflightBusy(true);
    try {
      const res = await api<any>(
        `/api/nodes/${encodeURIComponent(g.node)}/backup-preflight?type=${g.type}&vmid=${g.vmid}&storage=${encodeURIComponent(bkStorage)}`
      );
      const avail = res.storage?.available ?? res.freeBytes ?? res.availableBytes;
      const est = res.estimate?.bytes ?? res.estimatedBytes ?? res.referenceBytes;
      const verdict = res.capacity?.enoughForEstimate === true
        ? 'looks sufficient (advisory)'
        : res.capacity?.enoughForEstimate === false
        ? 'low free space — check before starting'
        : 'advisory only';
      setPreflight({
        about: spaceQuestion,
        tone: res.capacity?.enoughForEstimate === false ? 'amber' : 'info',
        text: `Free: ${avail !== null && avail !== undefined ? formatBytes(avail) : 'Unknown'} · Est: ${est ? formatBytes(est) : 'Unknown'} — ${verdict}`,
      });
    } catch (err: any) {
      setPreflight({ about: spaceQuestion, tone: 'red', text: `Check failed: ${err.message}` });
    } finally {
      setPreflightBusy(false);
    }
  }

  async function submitBackup(e: React.FormEvent) {
    e.preventDefault();
    if (!bkGuest || !bkStorage || bkBusy) return;
    const g = parseGuest(bkGuest);
    const ok = await confirm({
      title: `Back up guest ${g.vmid}?`,
      message: `Destination: ${bkStorage} · Mode: ${bkMode}${bkMode === 'stop' ? '\nWarning: stop mode powers off the guest.' : ''}`,
      confirmLabel: 'Start backup',
      tone: bkMode === 'stop' ? 'danger' : 'primary',
    });
    if (!ok) return;
    setBkBusy(true);
    try {
      const res = await api<any>(`/api/nodes/${encodeURIComponent(g.node)}/backup`, {
        method: 'POST',
        body: JSON.stringify({ vmid: g.vmid, storage: bkStorage, mode: bkMode, compress: 'zstd' }),
      });
      if (res.task) setActiveTask({ node: g.node, upid: res.task, title: `Backup guest ${g.vmid} → ${bkStorage}` });
      toast('Backup task accepted by Proxmox.');
    } catch (err: any) {
      toast(err.message, 'error');
    } finally {
      setBkBusy(false);
    }
  }

  async function runRestorePreflight() {
    if (!resArchive || !resNewId) {
      toast('Choose an archive and enter a new guest ID first.', 'error');
      return;
    }
    if (restoreCheckBusy) return;
    setRestoreCheckBusy(true);
    try {
      const params = new URLSearchParams({
        type: resType,
        archive: resArchive,
        newVmid: resNewId,
      });
      if (resTargetStorage) params.set('storage', resTargetStorage);
      const res = await api<any>(`/api/nodes/${encodeURIComponent(primaryNode)}/restore-preflight?${params}`);
      const ok = Boolean(res.ready ?? res.ok ?? res.compatible);
      const target = res.target?.checked
        ? `${res.target.storage} accepts ${resType} disks`
        : 'no target storage was chosen, so none was checked';
      setRestoreCheck({
        about: restoreQuestion,
        ok,
        text: ok
          ? `Compatible — the archive is still listed, ID ${resNewId} is unused, ${target}. The backup contents were not verified.`
          : (res.errors || [res.message || 'Check failed']).join(' · '),
      });
    } catch (err: any) {
      setRestoreCheck({ about: restoreQuestion, ok: false, text: err.message });
    } finally {
      setRestoreCheckBusy(false);
    }
  }

  async function submitRestore(e: React.FormEvent) {
    e.preventDefault();
    if (!primaryNode || !resArchive || restoreBusy) return;
    const newVmid = Number(resNewId);
    const phrase = `RESTORE ${newVmid}`;
    const res = await confirm({
      title: `Restore into new guest ${newVmid}?`,
      message: `Node: ${primaryNode}\nArchive: ${resArchive}\nOverwriting existing guests is disabled.`,
      confirmLabel: 'Restore guest',
      tone: 'primary',
      expectedText: phrase,
    });
    if (res !== phrase) return;
    setRestoreBusy(true);
    try {
      const restoreRes = await api<any>(`/api/nodes/${encodeURIComponent(primaryNode)}/restore`, {
        method: 'POST',
        body: JSON.stringify({
          type: resType,
          archive: resArchive,
          newVmid,
          storage: resTargetStorage,
          confirmation: phrase,
        }),
      });
      if (restoreRes.task) setActiveTask({ node: primaryNode, upid: restoreRes.task, title: `Restore → guest ${newVmid}` });
      toast(`Restore task accepted for guest ${newVmid}.`);
      setResNewId('');
      setRestoreCheck(null);
      onRefresh();
    } catch (err: any) {
      toast(err.message, 'error');
    } finally {
      setRestoreBusy(false);
    }
  }

  const retentionItems: any[] = retention?.archives || retention?.items || [];

  return (
    <div className="space-y-4">
      {activeTask && (
        <TaskMonitor
          node={activeTask.node}
          upid={activeTask.upid}
          title={activeTask.title}
          onClose={() => {
            setActiveTask(null);
            setReloadKey((k) => k + 1);
          }}
        />
      )}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card>
          <CardHeader eyebrow="Recovery Point" title="Create snapshot" description="Take a quick restore point before updating a VM or container." />
          <form onSubmit={submitSnapshot} className="space-y-3">
            <Field label="Guest">
              <select className="nexus-input" value={snapGuest} onChange={(e) => setSnapGuest(e.target.value)} required>
                {snapshotGuests.map((g) => (
                  <option key={g.id || guestKey(g)} value={guestKey(g)}>
                    {g.name || `${g.type.toUpperCase()} ${g.vmid}`} ({g.vmid})
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Snapshot name">
              <input className="nexus-input" placeholder="before-update" pattern="[A-Za-z0-9][A-Za-z0-9_-]{0,39}" value={snapName} onChange={(e) => setSnapName(e.target.value)} required />
            </Field>
            <Field label="Notes (optional)">
              <input className="nexus-input" placeholder="What you are about to change" value={snapDesc} onChange={(e) => setSnapDesc(e.target.value)} />
            </Field>
            <Button type="submit" variant="primary" disabled={!snapshotGuests.length || snapBusy} className="w-full">
              <Camera className="w-4 h-4" /> {snapBusy ? 'Creating…' : 'Create snapshot'}
            </Button>
          </form>
        </Card>

        <Card>
          <CardHeader eyebrow="Backup Job" title="Run manual backup" description="Creates a vzdump archive on your chosen Proxmox storage." />
          <form onSubmit={submitBackup} className="space-y-3">
            <Field label="Guest">
              <select className="nexus-input" value={bkGuest} onChange={(e) => { setBkGuest(e.target.value); setPreflight(null); }} required>
                {guests.map((g) => (
                  <option key={g.id || guestKey(g)} value={guestKey(g)}>
                    {g.name || `${g.type.toUpperCase()} ${g.vmid}`} ({g.vmid}){isTemplate(g) ? ' · template' : ''}
                  </option>
                ))}
              </select>
            </Field>
            <div className="grid grid-cols-2 gap-3">
              <Field label="Storage">
                <select className="nexus-input" value={bkStorage} onChange={(e) => { setBkStorage(e.target.value); setPreflight(null); }} required>
                  {bkStorages.map((s) => (
                    <option key={s.storage} value={s.storage}>{s.storage}</option>
                  ))}
                  {!bkStorages.length && bkNode && <option value="">{`No backup storage visible on ${bkNode}`}</option>}
                </select>
              </Field>
              <Field label="Mode">
                <select className="nexus-input" value={bkMode} onChange={(e) => setBkMode(e.target.value)}>
                  <option value="snapshot">Snapshot (live)</option>
                  <option value="suspend">Suspend</option>
                  <option value="stop">Stop guest</option>
                </select>
              </Field>
            </div>
            {preflight?.about === spaceQuestion && (
              <div
                className={cn(
                  'text-xs px-3 py-2 rounded-lg border',
                  preflight.tone === 'red'
                    ? 'bg-rose-500/10 border-rose-400/30 text-rose-200'
                    : preflight.tone === 'amber'
                    ? 'bg-amber-400/10 border-amber-400/30 text-amber-200'
                    : 'bg-cyan-400/10 border-cyan-400/20 text-cyan-200'
                )}
              >
                {preflight.text}
              </div>
            )}
            <div className="grid grid-cols-2 gap-2.5">
              <Button type="button" variant="secondary" disabled={!guests.length || !bkStorage || preflightBusy} onClick={checkBackupPreflight}>
                {preflightBusy ? 'Checking…' : 'Check space'}
              </Button>
              <Button type="submit" variant="primary" disabled={!guests.length || !bkStorage || bkBusy}>
                <HardDrive className="w-4 h-4" /> {bkBusy ? 'Starting…' : 'Start backup'}
              </Button>
            </div>
          </form>
        </Card>
      </div>

      <Card>
        <CardHeader eyebrow="Disaster Recovery" title="Restore archive to a new guest ID" description={`${primaryNode ? `The new guest is created on node ${primaryNode}. ` : ''}Run compatibility check first. NEXUS never overwrites an existing guest.`} />
        <form onSubmit={submitRestore} className="space-y-3">
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
            <Field label="Backup storage">
              <select
                className="nexus-input"
                value={backupStorage}
                onChange={(e) => {
                  setBackupStorage(e.target.value);
                  setResArchive('');
                  setRestoreCheck(null);
                }}
              >
                {archiveStorages.map((s) => (
                  <option key={s.storage} value={s.storage}>{s.storage}</option>
                ))}
                {!archiveStorages.length && primaryNode && <option value="">{`No backup storage visible on ${primaryNode}`}</option>}
              </select>
            </Field>
            <Field label="Archive" className="lg:col-span-2">
              <select
                className="nexus-input"
                value={resArchive}
                onChange={(e) => {
                  const val = e.target.value;
                  setResArchive(val);
                  setRestoreCheck(null);
                  if (val.includes('vzdump-lxc-')) setResType('lxc');
                  else if (val.includes('vzdump-qemu-')) setResType('qemu');
                }}
                required
              >
                <option value="">
                  {!primaryNode || !backupStorage
                    ? 'No storage to read'
                    : backupsError
                    ? 'Could not list archives'
                    : listLoading && !backups.length
                    ? 'Loading archives…'
                    : `Choose archive (${backups.length} found)`}
                </option>
                {backups.map((b: any) => (
                  <option key={b.volid || b.id} value={b.volid || b.id}>
                    {b.name || b.volid} ({formatBytes(b.size)})
                  </option>
                ))}
              </select>
            </Field>
            <Field label="New VM / CT ID">
              <input className="nexus-input tabular-nums" type="number" min={100} placeholder="e.g. 250" value={resNewId} onChange={(e) => { setResNewId(e.target.value); setRestoreCheck(null); }} required />
            </Field>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-end">
            <Field label="Target disk storage (optional)">
              <select className="nexus-input" value={resTargetStorage} onChange={(e) => { setResTargetStorage(e.target.value); setRestoreCheck(null); }}>
                <option value="">Default / archive storage</option>
                {restoreStorages.map((s) => (
                  <option key={s.storage} value={s.storage}>{s.storage}</option>
                ))}
              </select>
            </Field>
            <Button type="button" variant="secondary" disabled={!primaryNode || !resArchive || !resNewId || restoreCheckBusy} onClick={runRestorePreflight}>
              {restoreCheckBusy ? 'Checking…' : 'Check compatibility'}
            </Button>
            <Button type="submit" variant="primary" disabled={!primaryNode || !resArchive || !resNewId || restoreBusy}>
              {restoreBusy ? 'Restoring…' : 'Restore as new guest'}
            </Button>
          </div>
          {restoreCheck?.about === restoreQuestion && (
            <div className={`flex items-start gap-2 text-xs px-3 py-2.5 rounded-xl border ${restoreCheck.ok ? 'bg-emerald-500/10 border-emerald-400/30 text-emerald-200' : 'bg-rose-500/10 border-rose-400/30 text-rose-200'}`}>
              {restoreCheck.ok ? <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" /> : <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />}
              <span>{restoreCheck.text}</span>
            </div>
          )}
        </form>
      </Card>

      <Card>
        <CardHeader
          eyebrow="Archive Catalogue · Review Only"
          title="Backup retention review"
          description="Never deletes old backups automatically — flags candidates for manual review."
          action={
            <div className="flex flex-wrap items-center gap-2">
              <select className="nexus-input !min-h-[34px] !py-1 !text-xs w-auto" value={keepLast} onChange={(e) => setKeepLast(e.target.value)}>
                {[1, 2, 3, 5, 7, 10].map((n) => <option key={n} value={n}>Keep newest {n}</option>)}
              </select>
              <select className="nexus-input !min-h-[34px] !py-1 !text-xs w-auto" value={maxAgeDays} onChange={(e) => setMaxAgeDays(e.target.value)}>
                {[7, 14, 30, 60, 90, 180].map((d) => <option key={d} value={d}>Keep &lt;{d}d</option>)}
              </select>
            </div>
          }
        />
        {retention?.summary && (
          <div className="flex flex-wrap gap-2 mb-3">
            <Badge tone="slate">{retention.summary.total ?? retentionItems.length} archives</Badge>
            <Badge tone="green">{(retention.summary.protectedNewest ?? 0) + (retention.summary.protectedByAge ?? 0)} to keep</Badge>
            <Badge tone="amber">{retention.summary.reviewOlder ?? 0} review</Badge>
            {retention.summary.unknownDate > 0 && <Badge tone="amber">{retention.summary.unknownDate} unknown date</Badge>}
          </div>
        )}
        {retentionItems.length ? (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[var(--border)] font-mono uppercase text-[var(--text-soft)]">
                <tr>
                  <th className="py-2 pr-4">Archive</th>
                  <th className="py-2 px-3">Guest</th>
                  <th className="py-2 px-3">Date</th>
                  <th className="py-2 px-3">Size</th>
                  <th className="py-2 pl-3 text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {retentionItems.slice(0, 30).map((a: any, i: number) => (
                  <tr key={a.volid || i}>
                    <td className="py-2.5 pr-4 font-mono text-[var(--text)] truncate max-w-[260px]">{a.fileName || a.filename || a.name || a.volid}</td>
                    <td className="py-2.5 px-3 text-[var(--text-muted)]">{(a.archiveType || a.type || '').toUpperCase()} {a.vmid}</td>
                    <td className="py-2.5 px-3 text-[var(--text-soft)] whitespace-nowrap">
                      {formatDateTime(a.createdAt || a.ctime)} · {formatTimeAgo(a.createdAt || a.ctime)}
                    </td>
                    <td className="py-2.5 px-3 font-mono tabular-nums text-[var(--text-muted)]">{formatBytes(a.size)}</td>
                    <td className="py-2.5 pl-3 text-right">
                      <Badge tone={a.retentionState === 'keep-newest' || a.retentionState === 'keep-within-age' ? 'green' : 'amber'}>
                        {a.retentionState === 'keep-newest' ? 'Keep (newest)' : a.retentionState === 'keep-within-age' ? 'Keep (age)' : a.retentionState === 'date-unknown' ? 'Unknown date' : 'Review'}
                      </Badge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {retentionItems.length > 30 && (
              <p className="text-xs text-[var(--text-muted)] mt-3">Showing the newest 30 of {retentionItems.length} archives.</p>
            )}
          </div>
        ) : !primaryNode || !backupStorage ? (
          <EmptyState icon={<Archive className="w-6 h-6" />} title="No storage to read" description="Proxmox has not reported a node and storage yet, so backups cannot be listed." />
        ) : retentionError ? (
          <EmptyState icon={<ShieldAlert className="w-6 h-6 text-rose-400" />} title={`Could not read backups on "${backupStorage}"`} description={retentionError} />
        ) : listLoading ? (
          <EmptyState icon={<Archive className="w-6 h-6" />} title="Loading backup archives…" />
        ) : (
          <EmptyState icon={<Archive className="w-6 h-6" />} title="No backup archives found" description={`No vzdump archives detected on "${backupStorage}" (${primaryNode}).`} />
        )}
      </Card>
    </div>
  );
}
