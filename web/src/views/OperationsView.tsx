import React, { useEffect, useState } from 'react';
import {
  Bell,
  Calendar,
  Camera,
  Check,
  Clock,
  HardDrive,
  Moon,
  Pause,
  Play,
  RefreshCw,
  Shield,
  Trash2,
} from 'lucide-react';
import { api } from '../lib/api';
import { cn, formatBytes, formatDateTime, formatDays } from '../lib/format';
import { Badge, Button, Card, CardHeader, EmptyState, Field, SubTabs } from '../components/ui';
import type {
  AuditEvent,
  AutomationResponse,
  ConfirmOptions,
  OpsTab,
  OverviewResponse,
  StatusResponse,
} from '../types';

export function OperationsView({
  tab,
  onTabChange,
  status,
  overview,
  automation,
  onReloadAutomation,
  onRefresh,
  toast,
  confirm,
}: {
  tab: OpsTab;
  onTabChange: (tab: OpsTab) => void;
  status: StatusResponse | null;
  overview: OverviewResponse | null;
  automation: AutomationResponse | null;
  onReloadAutomation: () => void;
  onRefresh: () => void;
  toast: (msg: string, tone?: 'success' | 'error' | 'info') => void;
  confirm: (opts: ConfirmOptions) => Promise<string | boolean | null>;
}) {
  const guests = (overview?.resources || []).filter((r) => r.type === 'qemu' || r.type === 'lxc');
  const storages = (overview?.resources || []).filter((r) => r.type === 'storage');
  const nodes = (overview?.nodes || []).map((n) => n.node);
  const primaryNode = nodes[0] || '';

  const [audit, setAudit] = useState<AuditEvent[]>([]);
  const [inventory, setInventory] = useState<any>(null);
  const [cluster, setCluster] = useState<any>(null);
  const [firewall, setFirewall] = useState<any>(null);
  const [sdn, setSdn] = useState<any>(null);
  const [maintenance, setMaintenance] = useState<any>(null);
  const [pbs, setPbs] = useState<any>(null);
  const [backups, setBackups] = useState<any[]>([]);
  const [backupStorage, setBackupStorage] = useState('');

  // Snapshot form
  const [snapGuest, setSnapGuest] = useState('');
  const [snapName, setSnapName] = useState('');
  const [snapDesc, setSnapDesc] = useState('');

  // Manual backup form
  const [bkGuest, setBkGuest] = useState('');
  const [bkStorage, setBkStorage] = useState('');
  const [bkMode, setBkMode] = useState('snapshot');
  const [preflightText, setPreflightText] = useState('');

  // Restore form
  const [resArchive, setResArchive] = useState('');
  const [resType, setResType] = useState<'qemu' | 'lxc'>('qemu');
  const [resNewId, setResNewId] = useState('');

  // Automation form
  const [autoGuest, setAutoGuest] = useState('');
  const [autoStorage, setAutoStorage] = useState('');
  const [autoMode, setAutoMode] = useState('snapshot');
  const [autoTime, setAutoTime] = useState('02:00');
  const [autoLabel, setAutoLabel] = useState('Nightly backup');
  const [autoDays, setAutoDays] = useState<number[]>([0, 1, 2, 3, 4, 5, 6]);

  // Maintenance window form
  const [mwLabel, setMwLabel] = useState('');
  const [mwStart, setMwStart] = useState('');
  const [mwDuration, setMwDuration] = useState('60');
  const [mwNotes, setMwNotes] = useState('');

  const defaultGuestKey = guests[0] ? `${guests[0].type}:${guests[0].node}:${guests[0].vmid}` : '';
  const defaultStorage = storages.find((s) => s.storage === 'local')?.storage || storages[0]?.storage || '';

  useEffect(() => {
    if (!snapGuest && defaultGuestKey) setSnapGuest(defaultGuestKey);
    if (!bkGuest && defaultGuestKey) setBkGuest(defaultGuestKey);
    if (!autoGuest && defaultGuestKey) setAutoGuest(defaultGuestKey);
    if (!bkStorage && defaultStorage) setBkStorage(defaultStorage);
    if (!autoStorage && defaultStorage) setAutoStorage(defaultStorage);
    if (!backupStorage && defaultStorage) setBackupStorage(defaultStorage);
  }, [defaultGuestKey, defaultStorage]);

  useEffect(() => {
    if (tab === 'audit') {
      api<any>('/api/audit').then((r) => setAudit(r.events || r.items || [])).catch(() => {});
    }
    if (tab === 'system' && primaryNode) {
      api(`/api/nodes/${encodeURIComponent(primaryNode)}/inventory`).then(setInventory).catch(() => {});
      api('/api/cluster/health').then(setCluster).catch(() => {});
      api(`/api/nodes/${encodeURIComponent(primaryNode)}/firewall`).then(setFirewall).catch(() => {});
      api(`/api/nodes/${encodeURIComponent(primaryNode)}/sdn`).then(setSdn).catch(() => {});
      api(`/api/nodes/${encodeURIComponent(primaryNode)}/maintenance`).then(setMaintenance).catch(() => {});
    }
    if (tab === 'pbs') {
      api('/api/pbs').then(setPbs).catch(() => {});
    }
    if (tab === 'backups' && primaryNode && backupStorage) {
      api<any>(`/api/nodes/${encodeURIComponent(primaryNode)}/backups?storage=${encodeURIComponent(backupStorage)}`)
        .then((r) => setBackups(r.backups || r.archives || []))
        .catch(() => setBackups([]));
    }
  }, [tab, primaryNode, backupStorage]);

  function parseGuest(key: string) {
    const [type, node, vmid] = key.split(':');
    return { type: type as 'qemu' | 'lxc', node, vmid: Number(vmid) };
  }

  async function submitSnapshot(e: React.FormEvent) {
    e.preventDefault();
    const g = parseGuest(snapGuest);
    try {
      await api(`/api/resources/${encodeURIComponent(g.node)}/${g.type}/${g.vmid}/snapshots`, {
        method: 'POST',
        body: JSON.stringify({ name: snapName.trim(), description: snapDesc.trim() }),
      });
      toast('Snapshot task accepted by Proxmox.');
      setSnapName('');
      setSnapDesc('');
    } catch (err: any) {
      toast(err.message, 'error');
    }
  }

  async function checkBackupPreflight() {
    const g = parseGuest(bkGuest);
    try {
      const res = await api<any>(
        `/api/nodes/${encodeURIComponent(g.node)}/backup-preflight?type=${g.type}&vmid=${g.vmid}&storage=${encodeURIComponent(bkStorage)}`
      );
      setPreflightText(
        `Free: ${formatBytes(res.freeBytes || res.availableBytes)} · Est: ${formatBytes(res.estimatedBytes || res.referenceBytes)} (${res.status || 'advisory'})`
      );
    } catch (err: any) {
      setPreflightText(err.message);
    }
  }

  async function submitBackup(e: React.FormEvent) {
    e.preventDefault();
    const g = parseGuest(bkGuest);
    const ok = await confirm({
      title: `Back up guest ${g.vmid}?`,
      message: `Destination: ${bkStorage} · Mode: ${bkMode}${bkMode === 'stop' ? '\nWarning: stop mode powers off the guest.' : ''}`,
      confirmLabel: 'Start backup',
      tone: bkMode === 'stop' ? 'danger' : 'primary',
    });
    if (!ok) return;
    try {
      await api(`/api/nodes/${encodeURIComponent(g.node)}/backup`, {
        method: 'POST',
        body: JSON.stringify({ vmid: g.vmid, storage: bkStorage, mode: bkMode, compress: 'zstd' }),
      });
      toast('Backup task accepted by Proxmox.');
    } catch (err: any) {
      toast(err.message, 'error');
    }
  }

  async function submitRestore(e: React.FormEvent) {
    e.preventDefault();
    const newVmid = Number(resNewId);
    const phrase = `RESTORE ${newVmid}`;
    const res = await confirm({
      title: `Restore into new guest ${newVmid}?`,
      message: `Archive: ${resArchive}\nOverwriting existing guests is disabled.`,
      confirmLabel: 'Restore guest',
      tone: 'primary',
      expectedText: phrase,
    });
    if (res !== phrase) return;
    try {
      await api(`/api/nodes/${encodeURIComponent(primaryNode)}/restore`, {
        method: 'POST',
        body: JSON.stringify({ type: resType, archive: resArchive, newVmid, storage: backupStorage, confirmation: phrase }),
      });
      toast(`Restore task accepted for guest ${newVmid}.`);
      setResNewId('');
      onRefresh();
    } catch (err: any) {
      toast(err.message, 'error');
    }
  }

  function applyPreset(kind: 'nightly' | 'weekly') {
    if (kind === 'nightly') {
      setAutoTime('02:00');
      setAutoMode('snapshot');
      setAutoLabel('Nightly backup');
      setAutoDays([0, 1, 2, 3, 4, 5, 6]);
      toast('Nightly 02:00 preset loaded — choose guest & storage, then Save.', 'info');
    } else {
      setAutoTime('03:00');
      setAutoMode('snapshot');
      setAutoLabel('Weekly backup');
      setAutoDays([0]);
      toast('Weekly Sunday 03:00 preset loaded — choose guest & storage, then Save.', 'info');
    }
  }

  async function savePolicy(e: React.FormEvent) {
    e.preventDefault();
    const g = parseGuest(autoGuest);
    try {
      await api('/api/automation/backup-policies', {
        method: 'POST',
        body: JSON.stringify({
          node: g.node,
          type: g.type,
          vmid: g.vmid,
          storage: autoStorage,
          mode: autoMode,
          time: autoTime,
          days: autoDays,
          label: autoLabel.trim(),
        }),
      });
      toast('Backup schedule saved.');
      onReloadAutomation();
    } catch (err: any) {
      toast(err.message, 'error');
    }
  }

  async function togglePolicy(id: string, enabled: boolean) {
    try {
      await api(`/api/automation/backup-policies/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled: !enabled }),
      });
      onReloadAutomation();
    } catch (err: any) {
      toast(err.message, 'error');
    }
  }

  async function deletePolicy(id: string) {
    const ok = await confirm({
      title: 'Delete backup schedule?',
      message: 'Existing backup archives are NOT deleted.',
      confirmLabel: 'Delete schedule',
      tone: 'danger',
    });
    if (!ok) return;
    try {
      await api(`/api/automation/backup-policies/${encodeURIComponent(id)}`, { method: 'DELETE' });
      toast('Schedule deleted.');
      onReloadAutomation();
    } catch (err: any) {
      toast(err.message, 'error');
    }
  }

  async function ackAlert(id: string) {
    try {
      await api(`/api/automation/alerts/${encodeURIComponent(id)}/acknowledge`, { method: 'POST', body: '{}' });
      onReloadAutomation();
      toast('Alert acknowledged.');
    } catch (err: any) {
      toast(err.message, 'error');
    }
  }

  async function saveWindow(e: React.FormEvent) {
    e.preventDefault();
    try {
      await api('/api/automation/maintenance-windows', {
        method: 'POST',
        body: JSON.stringify({
          node: primaryNode,
          label: mwLabel.trim(),
          startAt: new Date(mwStart).toISOString(),
          durationMinutes: Number(mwDuration),
          notes: mwNotes.trim(),
        }),
      });
      toast('Maintenance window saved.');
      setMwLabel('');
      setMwNotes('');
      onReloadAutomation();
    } catch (err: any) {
      toast(err.message, 'error');
    }
  }

  const activeAlerts = (automation?.alerts || []).filter((a) => a.active && !a.acknowledged);

  return (
    <div className="space-y-6 animate-in">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <div className="font-mono text-[11px] uppercase tracking-[0.14em] text-cyan-400 mb-1">
            Infrastructure Control
          </div>
          <h1 className="text-3xl font-bold tracking-tight">
            Operations<span className="text-cyan-400">.</span>
          </h1>
          <p className="text-sm text-[var(--text-muted)] mt-1">
            Organized into clean tabs — zero endless scrolling.
          </p>
        </div>
        <Button variant="secondary" size="sm" onClick={onRefresh}>
          <RefreshCw className="w-3.5 h-3.5" /> Refresh
        </Button>
      </div>

      <SubTabs
        value={tab}
        onChange={onTabChange}
        tabs={[
          { id: 'backups', label: 'Backups' },
          { id: 'automation', label: 'Automation', badge: activeAlerts.length || automation?.policies?.length || undefined },
          { id: 'system', label: 'System & Network' },
          { id: 'pbs', label: 'Backup Server (PBS)' },
          { id: 'audit', label: 'Audit Log' },
        ]}
      />

      {/* BACKUPS TAB */}
      {tab === 'backups' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <Card>
              <CardHeader eyebrow="Recovery Point" title="Create snapshot" description="Take a quick restore point before updating a VM or container." />
              <form onSubmit={submitSnapshot} className="space-y-3">
                <Field label="Guest">
                  <select className="nexus-input" value={snapGuest} onChange={(e) => setSnapGuest(e.target.value)} required>
                    {guests.map((g) => (
                      <option key={g.id} value={`${g.type}:${g.node}:${g.vmid}`}>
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
                <Button type="submit" variant="primary" className="w-full">
                  <Camera className="w-4 h-4" /> Create snapshot
                </Button>
              </form>
            </Card>

            <Card>
              <CardHeader eyebrow="Backup Job" title="Run manual backup" description="Creates a vzdump archive on your chosen Proxmox storage." />
              <form onSubmit={submitBackup} className="space-y-3">
                <Field label="Guest">
                  <select className="nexus-input" value={bkGuest} onChange={(e) => setBkGuest(e.target.value)} required>
                    {guests.map((g) => (
                      <option key={g.id} value={`${g.type}:${g.node}:${g.vmid}`}>
                        {g.name || `${g.type.toUpperCase()} ${g.vmid}`} ({g.vmid})
                      </option>
                    ))}
                  </select>
                </Field>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Storage">
                    <select className="nexus-input" value={bkStorage} onChange={(e) => setBkStorage(e.target.value)} required>
                      {storages.map((s) => (
                        <option key={s.storage} value={s.storage}>{s.storage}</option>
                      ))}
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
                {preflightText && (
                  <div className="text-xs px-3 py-2 rounded-lg bg-cyan-400/10 border border-cyan-400/20 text-cyan-200">
                    {preflightText}
                  </div>
                )}
                <div className="grid grid-cols-2 gap-2.5">
                  <Button type="button" variant="secondary" onClick={checkBackupPreflight}>Check space</Button>
                  <Button type="submit" variant="primary"><HardDrive className="w-4 h-4" /> Start backup</Button>
                </div>
              </form>
            </Card>
          </div>

          <Card>
            <CardHeader eyebrow="Disaster Recovery" title="Restore archive to a new guest ID" description="NEXUS never overwrites an existing guest." />
            <form onSubmit={submitRestore} className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-3 items-end">
              <Field label="Storage">
                <select className="nexus-input" value={backupStorage} onChange={(e) => setBackupStorage(e.target.value)}>
                  {storages.map((s) => (
                    <option key={s.storage} value={s.storage}>{s.storage}</option>
                  ))}
                </select>
              </Field>
              <Field label="Archive" className="lg:col-span-2">
                <select
                  className="nexus-input"
                  value={resArchive}
                  onChange={(e) => {
                    const val = e.target.value;
                    setResArchive(val);
                    if (val.includes('vzdump-lxc-')) setResType('lxc');
                    else if (val.includes('vzdump-qemu-')) setResType('qemu');
                  }}
                  required
                >
                  <option value="">Choose archive ({backups.length} found)</option>
                  {backups.map((b: any) => (
                    <option key={b.volid || b.id} value={b.volid || b.id}>
                      {b.name || b.volid} ({formatBytes(b.size)})
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="New VM/CT ID">
                <input className="nexus-input" type="number" min={100} placeholder="e.g. 250" value={resNewId} onChange={(e) => setResNewId(e.target.value)} required />
              </Field>
              <Button type="submit" variant="primary">Restore</Button>
            </form>
          </Card>
        </div>
      )}

      {/* AUTOMATION TAB */}
      {tab === 'automation' && (
        <div className="space-y-4">
          <Card>
            <CardHeader
              eyebrow="Automation"
              title="Scheduled backups"
              description="Tap a preset to auto-fill the schedule — then pick your guest and save."
              action={
                status?.webhookConfigured ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    onClick={() =>
                      api('/api/automation/webhook-test', { method: 'POST', body: '{}' })
                        .then(() => toast('Test webhook sent.'))
                        .catch((e) => toast(e.message, 'error'))
                    }
                  >
                    <Bell className="w-3.5 h-3.5" /> Test webhook
                  </Button>
                ) : (
                  <Badge tone="slate">No webhook set</Badge>
                )
              }
            />
            <div className="flex flex-wrap gap-2 mb-4">
              <Button size="sm" variant="secondary" onClick={() => applyPreset('nightly')}>
                <Moon className="w-3.5 h-3.5 text-cyan-300" /> Nightly 02:00 (Daily)
              </Button>
              <Button size="sm" variant="secondary" onClick={() => applyPreset('weekly')}>
                <Calendar className="w-3.5 h-3.5 text-amber-300" /> Weekly Sun 03:00
              </Button>
            </div>
            <form onSubmit={savePolicy} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              <Field label="Guest">
                <select className="nexus-input" value={autoGuest} onChange={(e) => setAutoGuest(e.target.value)} required>
                  {guests.map((g) => (
                    <option key={g.id} value={`${g.type}:${g.node}:${g.vmid}`}>
                      {g.name || `${g.type.toUpperCase()} ${g.vmid}`} ({g.vmid})
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Storage">
                <select className="nexus-input" value={autoStorage} onChange={(e) => setAutoStorage(e.target.value)} required>
                  {storages.map((s) => (
                    <option key={s.storage} value={s.storage}>{s.storage}</option>
                  ))}
                </select>
              </Field>
              <Field label="Time (LXC local)">
                <input className="nexus-input" type="time" value={autoTime} onChange={(e) => setAutoTime(e.target.value)} required />
              </Field>
              <Field label="Label">
                <input className="nexus-input" value={autoLabel} onChange={(e) => setAutoLabel(e.target.value)} placeholder="Nightly backup" />
              </Field>
              <Field label="Mode">
                <select className="nexus-input" value={autoMode} onChange={(e) => setAutoMode(e.target.value)}>
                  <option value="snapshot">Snapshot</option>
                  <option value="suspend">Suspend</option>
                </select>
              </Field>
              <div className="flex items-end">
                <Button type="submit" variant="primary" className="w-full">
                  <Clock className="w-4 h-4" /> Save schedule
                </Button>
              </div>
            </form>

            <div className="mt-5 pt-4 border-t border-[var(--border)] space-y-2">
              {automation?.policies?.length ? (
                automation.policies.map((p) => (
                  <div key={p.id} className="flex flex-wrap items-center justify-between gap-3 p-3 rounded-xl bg-[var(--panel-2)] border border-[var(--border)]">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <strong className="text-sm text-[var(--text)]">{p.label || `Guest ${p.vmid}`}</strong>
                        <Badge tone={p.enabled ? 'green' : 'slate'}>{p.enabled ? 'Active' : 'Paused'}</Badge>
                      </div>
                      <div className="text-xs text-[var(--text-muted)] mt-0.5">
                        {p.type.toUpperCase()} {p.vmid} → {p.storage} · {p.time} · {formatDays(p.days)}
                      </div>
                    </div>
                    <div className="flex items-center gap-2">
                      <Button size="sm" variant="secondary" onClick={() => togglePolicy(p.id, p.enabled)}>
                        {p.enabled ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                        {p.enabled ? 'Pause' : 'Resume'}
                      </Button>
                      <Button size="sm" variant="danger" onClick={() => deletePolicy(p.id)}>
                        <Trash2 className="w-3.5 h-3.5" />
                      </Button>
                    </div>
                  </div>
                ))
              ) : (
                <p className="text-xs text-[var(--text-muted)]">No backup schedules yet — tap a preset above to get started.</p>
              )}
            </div>
          </Card>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <Card>
              <CardHeader eyebrow="Alert Centre" title="Threshold alerts" action={<Badge tone={activeAlerts.length ? 'red' : 'green'}>{activeAlerts.length} active</Badge>} />
              {automation?.alerts?.length ? (
                <div className="space-y-2 max-h-72 overflow-y-auto">
                  {automation.alerts.slice(0, 15).map((a) => (
                    <div key={a.id} className="flex items-start justify-between gap-2 p-3 rounded-xl bg-[var(--panel-2)] border border-[var(--border)] text-xs">
                      <div>
                        <div className="font-semibold text-[var(--text)]">{a.message}</div>
                        <div className="text-[var(--text-soft)] mt-0.5">{formatDateTime(a.createdAt)}</div>
                      </div>
                      {a.active && !a.acknowledged ? (
                        <Button size="sm" variant="secondary" onClick={() => ackAlert(a.id)}>
                          <Check className="w-3.5 h-3.5" /> Ack
                        </Button>
                      ) : (
                        <Badge tone="slate">{a.acknowledged ? 'Acked' : 'Resolved'}</Badge>
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <EmptyState title="All quiet" description="No threshold alerts triggered." />
              )}
            </Card>

            <Card>
              <CardHeader eyebrow="Planner" title="Maintenance windows" description="Reminders only — never shuts down your host automatically." />
              <form onSubmit={saveWindow} className="grid grid-cols-2 gap-2.5 mb-3">
                <input className="nexus-input col-span-2" placeholder="Window label (e.g. Host updates)" value={mwLabel} onChange={(e) => setMwLabel(e.target.value)} required />
                <input className="nexus-input" type="datetime-local" value={mwStart} onChange={(e) => setMwStart(e.target.value)} required />
                <select className="nexus-input" value={mwDuration} onChange={(e) => setMwDuration(e.target.value)}>
                  <option value="30">30 min</option>
                  <option value="60">1 hour</option>
                  <option value="120">2 hours</option>
                  <option value="240">4 hours</option>
                </select>
                <Button type="submit" variant="secondary" className="col-span-2">Plan window</Button>
              </form>
              <div className="space-y-2">
                {(automation?.maintenanceWindows || []).slice(0, 5).map((w) => (
                  <div key={w.id} className="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-[var(--panel-2)] border border-[var(--border)] text-xs">
                    <div className="min-w-0">
                      <div className="font-medium text-[var(--text)] truncate">{w.label}</div>
                      <div className="text-[var(--text-soft)]">{formatDateTime(w.startAt)} · {w.durationMinutes}m</div>
                    </div>
                    <Badge tone="cyan">{w.status}</Badge>
                  </div>
                ))}
              </div>
            </Card>
          </div>
        </div>
      )}

      {/* SYSTEM TAB */}
      {tab === 'system' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <Card>
            <CardHeader eyebrow="Cluster" title="Quorum & nodes" />
            <div className="space-y-2 text-xs">
              {(cluster?.nodes || []).map((n: any) => (
                <div key={n.name} className="flex items-center justify-between p-3 rounded-xl bg-[var(--panel-2)] border border-[var(--border)]">
                  <span className="font-semibold text-[var(--text)]">{n.name}</span>
                  <Badge tone={n.online ? 'green' : 'red'}>{n.online ? 'Online' : 'Offline'}</Badge>
                </div>
              ))}
              {!cluster?.nodes?.length && <p className="text-[var(--text-muted)]">Loading cluster state…</p>}
            </div>
          </Card>

          <Card>
            <CardHeader eyebrow="Firewall" title="Security posture (read-only)" />
            <div className="flex flex-wrap gap-2">
              <Badge tone={firewall?.cluster?.enabled ? 'green' : 'slate'}>
                Cluster FW: {firewall?.cluster?.enabled ? 'Enabled' : 'Off / Unknown'}
              </Badge>
              <Badge tone={firewall?.host?.enabled ? 'green' : 'slate'}>
                Node FW: {firewall?.host?.enabled ? 'Enabled' : 'Off / Unknown'}
              </Badge>
            </div>
          </Card>

          <Card>
            <CardHeader eyebrow="Network" title="Host interfaces" />
            <div className="space-y-2">
              {(inventory?.network || []).map((i: any) => (
                <div key={i.iface} className="flex items-center justify-between gap-2 p-3 rounded-xl bg-[var(--panel-2)] border border-[var(--border)] text-xs">
                  <div>
                    <div className="font-mono font-semibold text-[var(--text)]">{i.iface}</div>
                    <div className="text-[var(--text-soft)]">{i.type} · {i.address || i.method || '—'}</div>
                  </div>
                  <Badge tone={i.active === true ? 'green' : i.active === false ? 'red' : 'slate'}>
                    {i.active === true ? 'Active' : i.active === false ? 'Down' : 'Unknown'}
                  </Badge>
                </div>
              ))}
            </div>
          </Card>

          <Card>
            <CardHeader eyebrow="Physical Disks" title="Drives & SMART" />
            <div className="space-y-2">
              {(inventory?.disks || []).map((d: any) => (
                <div key={d.dev} className="flex items-center justify-between gap-2 p-3 rounded-xl bg-[var(--panel-2)] border border-[var(--border)] text-xs">
                  <div className="min-w-0">
                    <div className="font-mono font-semibold text-[var(--text)]">{d.dev}</div>
                    <div className="text-[var(--text-soft)] truncate">{d.model || d.type} · {formatBytes(d.size)}</div>
                  </div>
                  <Badge tone={d.health === 'PASSED' ? 'green' : 'slate'}>{d.health || 'unknown'}</Badge>
                </div>
              ))}
            </div>
          </Card>

          <Card>
            <CardHeader eyebrow="SDN" title="Zones & VNets (read-only)" />
            <div className="space-y-2 text-xs">
              {(sdn?.zones || []).map((z: any) => (
                <div key={z.zone || z.id} className="flex items-center justify-between p-2.5 rounded-xl bg-[var(--panel-2)] border border-[var(--border)]">
                  <span className="font-mono text-[var(--text)]">{z.zone || z.id}</span>
                  <Badge tone="cyan">{z.type || 'zone'}</Badge>
                </div>
              ))}
              {!sdn?.zones?.length && <p className="text-[var(--text-muted)]">No SDN zones reported.</p>}
            </div>
          </Card>

          <Card>
            <CardHeader eyebrow="Host Maintenance" title="Services & updates (read-only)" />
            <div className="flex flex-wrap gap-1.5 mb-3">
              {(inventory?.services || []).slice(0, 12).map((s: any) => (
                <Badge key={s.name} tone={s.state === 'running' ? 'green' : 'amber'}>
                  {s.name}: {s.state}
                </Badge>
              ))}
            </div>
            <div className="text-xs text-[var(--text-muted)]">
              Pending package updates: <strong className="text-[var(--text)]">{maintenance?.updates?.length ?? 'N/A'}</strong>
            </div>
          </Card>
        </div>
      )}

      {/* PBS TAB */}
      {tab === 'pbs' && (
        <Card>
          <CardHeader eyebrow="Backup Server · Read Only" title="Proxmox Backup Server" description="Optional separate PBS endpoint configured via PBS_URL / PBS_TOKEN_ID / PBS_TOKEN_SECRET." />
          {!pbs?.configured ? (
            <EmptyState
              icon={<Shield className="w-6 h-6" />}
              title="PBS not configured"
              description="Only needed if you run a separate Proxmox Backup Server (port 8007)."
            />
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              {(pbs.datastores || []).map((ds: any) => (
                <div key={ds.store || ds.name} className="p-4 rounded-xl bg-[var(--panel-2)] border border-[var(--border)] text-xs">
                  <div className="font-semibold text-sm text-[var(--text)]">{ds.store || ds.name}</div>
                  <div className="text-[var(--text-muted)] mt-1">
                    Used: {formatBytes(ds.used)} / {formatBytes(ds.total)}
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      )}

      {/* AUDIT TAB */}
      {tab === 'audit' && (
        <Card className="p-0 overflow-hidden">
          {audit.length ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[var(--border)] font-mono uppercase text-[var(--text-soft)] bg-white/[0.015]">
                  <tr>
                    <th className="px-5 py-3">Time</th>
                    <th className="px-4 py-3">Action</th>
                    <th className="px-4 py-3">Target</th>
                    <th className="px-5 py-3">Outcome</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {audit.slice(0, 60).map((e, i) => (
                    <tr key={i}>
                      <td className="px-5 py-3 text-[var(--text-soft)] whitespace-nowrap">{formatDateTime(e.time)}</td>
                      <td className="px-4 py-3 font-mono text-[var(--text)]">{e.action}</td>
                      <td className="px-4 py-3 font-mono text-[var(--text-muted)]">{e.target}</td>
                      <td className="px-5 py-3">
                        <Badge tone={e.outcome === 'accepted' || e.outcome === 'simulated' ? 'green' : 'amber'}>
                          {e.outcome}
                        </Badge>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="p-6">
              <EmptyState title="No audit events yet" description="Actions requested through NEXUS are logged here." />
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
