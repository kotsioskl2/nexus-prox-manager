import React, { useState } from 'react';
import { Shield } from 'lucide-react';
import { api } from '../../lib/api';
import { formatBytes, formatDateTime, pct } from '../../lib/format';
import { Badge, Button, Card, CardHeader, Drawer, EmptyState, Field, Meter } from '../../components/ui';
import { TaskMonitor } from '../../components/TaskMonitor';
import type { ConfirmOptions, ProxmoxResource } from '../../types';

export function PbsTab({
  pbs,
  nodes,
  storages,
  toast,
  confirm,
}: {
  pbs: any;
  nodes: string[];
  storages: ProxmoxResource[];
  toast: (msg: string, tone?: 'success' | 'error' | 'info') => void;
  confirm: (opts: ConfirmOptions) => Promise<string | boolean | null>;
}) {
  const [taskLog, setTaskLog] = useState<{ title: string; lines: string[]; status: string } | null>(null);
  const [snapKey, setSnapKey] = useState('');
  const [destNode, setDestNode] = useState(nodes[0] || '');
  const [newVmid, setNewVmid] = useState('');
  const [targetStorage, setTargetStorage] = useState('');
  const [activeTask, setActiveTask] = useState<{ node: string; upid: string; title: string } | null>(null);

  if (!pbs?.configured) {
    return (
      <Card>
        <CardHeader eyebrow="Backup Server · Read Only" title="Proxmox Backup Server" description="Optional separate PBS endpoint configured via PBS_URL / PBS_TOKEN_ID / PBS_TOKEN_SECRET." />
        <EmptyState
          icon={<Shield className="w-6 h-6" />}
          title="PBS not configured"
          description="Only needed if you run a separate Proxmox Backup Server (port 8007)."
        />
      </Card>
    );
  }

  const snapshots: any[] = Array.isArray(pbs.snapshots) ? pbs.snapshots : [];
  const tasks: any[] = Array.isArray(pbs.tasks) ? pbs.tasks : [];

  async function openTask(upid: string) {
    try {
      const res = await api<any>(`/api/pbs/tasks/${encodeURIComponent(upid)}`);
      const lines: string[] = Array.isArray(res.lines)
        ? res.lines.map((l: any) => (typeof l === 'string' ? l : l?.text || ''))
        : Array.isArray(res.log)
        ? res.log
        : [];
      setTaskLog({
        title: upid,
        lines,
        status: res.exitStatus || res.status || 'unknown',
      });
    } catch (err: any) {
      toast(err.message, 'error');
    }
  }

  async function submitPbsRestore(e: React.FormEvent) {
    e.preventDefault();
    const snap = snapshots[Number(snapKey)];
    if (!snap) return;
    const vState = String(snap.verification?.state || snap.verification || 'unverified');
    if (vState === 'failed') {
      toast('Cannot restore a snapshot with failed verification.', 'error');
      return;
    }
    const id = Number(newVmid);
    const verified = vState === 'verified' || vState === 'ok';
    const normalizedVState = verified ? 'verified' : 'unverified';
    const phrase = verified ? `RESTORE PBS ${id}` : `RESTORE UNVERIFIED PBS ${id}`;
    const res = await confirm({
      title: `Restore PBS snapshot to ${id}?`,
      message: `Datastore: ${snap.store} · Source: ${snap.backupType}/${snap.backupId}\nVerification: ${normalizedVState}`,
      confirmLabel: 'Restore snapshot',
      tone: verified ? 'primary' : 'amber',
      expectedText: phrase,
    });
    if (res !== phrase) return;
    try {
      const restoreRes = await api<any>('/api/pbs/restore', {
        method: 'POST',
        body: JSON.stringify({
          node: destNode || nodes[0],
          store: snap.store,
          backupType: snap.backupType,
          backupId: snap.backupId,
          backupTime: snap.backupTime,
          newVmid: id,
          targetStorage: targetStorage || undefined,
          verificationState: normalizedVState,
          confirmation: phrase,
        }),
      });
      if (restoreRes.task) {
        setActiveTask({ node: restoreRes.node || destNode || nodes[0], upid: restoreRes.task, title: `PBS restore → guest ${id}` });
      }
      toast(`PBS restore task accepted for guest ${id}.`);
      setNewVmid('');
    } catch (err: any) {
      toast(err.message, 'error');
    }
  }

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {(pbs.datastores || []).map((ds: any) => {
          const p = pct(ds.used, ds.total);
          return (
            <Card key={ds.store || ds.name}>
              <div className="flex items-center justify-between mb-2">
                <strong className="text-sm text-[var(--text)]">{ds.store || ds.name}</strong>
                <Badge tone={p >= 85 ? 'red' : p >= 70 ? 'amber' : 'green'}>{Math.round(p)}%</Badge>
              </div>
              <Meter value={p} tone="cyan" />
              <div className="text-xs text-[var(--text-muted)] mt-2 tabular-nums">
                {formatBytes(ds.used)} / {formatBytes(ds.total)}
              </div>
            </Card>
          );
        })}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card>
          <CardHeader eyebrow="Snapshots" title="Verification status" />
          <div className="space-y-2 max-h-72 overflow-y-auto">
            {snapshots.slice(0, 25).map((s: any, i: number) => {
              const vState = String(s.verification?.state || s.verification || 'unverified');
              return (
                <div key={i} className="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-[var(--panel-2)] border border-[var(--border)] text-xs">
                  <div className="min-w-0">
                    <div className="font-mono text-[var(--text)] truncate">{s.backupType}/{s.backupId}</div>
                    <div className="text-[var(--text-soft)]">{s.store} · {formatDateTime(s.backupTime)}</div>
                  </div>
                  <Badge tone={vState === 'verified' || vState === 'ok' ? 'green' : vState === 'failed' ? 'red' : 'amber'}>
                    {vState}
                  </Badge>
                </div>
              );
            })}
          </div>
        </Card>

        <Card>
          <CardHeader eyebrow="Recent PBS Tasks" title="Backup & verify history" />
          <div className="space-y-2 max-h-72 overflow-y-auto">
            {tasks.slice(0, 20).map((t: any, i: number) => (
              <button
                key={t.upid || i}
                type="button"
                onClick={() => t.upid && openTask(t.upid)}
                className="w-full flex items-center justify-between gap-2 p-2.5 rounded-xl bg-[var(--panel-2)] border border-[var(--border)] hover:border-cyan-400/35 text-left text-xs cursor-pointer"
              >
                <div className="min-w-0">
                  <div className="font-medium text-[var(--text)] truncate">{t.workerType || t.type || 'task'}</div>
                  <div className="text-[var(--text-soft)]">{formatDateTime(t.startTime || t.starttime)}</div>
                </div>
                <Badge tone={t.status === 'OK' ? 'green' : 'amber'}>{t.status || '—'}</Badge>
              </button>
            ))}
          </div>
        </Card>
      </div>

      <Card>
        <CardHeader eyebrow="Guarded Recovery" title="Restore PBS snapshot to a new guest ID" />
        <form onSubmit={submitPbsRestore} className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-5 gap-3 items-end">
          <Field label="Snapshot" className="lg:col-span-2">
            <select className="nexus-input" value={snapKey} onChange={(e) => setSnapKey(e.target.value)} required>
              <option value="">Select PBS snapshot</option>
              {snapshots.map((s: any, i: number) => {
                const vState = String(s.verification?.state || s.verification || 'unverified');
                return (
                  <option key={i} value={String(i)}>
                    {s.store}: {s.backupType}/{s.backupId} ({vState})
                  </option>
                );
              })}
            </select>
          </Field>
          <Field label="Node">
            <select className="nexus-input" value={destNode || nodes[0] || ''} onChange={(e) => setDestNode(e.target.value)}>
              {nodes.map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </Field>
          <Field label="New ID">
            <input className="nexus-input tabular-nums" type="number" min={100} placeholder="300" value={newVmid} onChange={(e) => setNewVmid(e.target.value)} required />
          </Field>
          <Button type="submit" variant="primary">Restore</Button>
          <Field label="Target storage (optional)" className="lg:col-span-2">
            <select className="nexus-input" value={targetStorage} onChange={(e) => setTargetStorage(e.target.value)}>
              <option value="">Use Proxmox default</option>
              {storages.map((s) => <option key={s.storage} value={s.storage}>{s.storage}</option>)}
            </select>
          </Field>
        </form>
      </Card>

      {activeTask && (
        <TaskMonitor
          node={activeTask.node}
          upid={activeTask.upid}
          title={activeTask.title}
          onClose={() => setActiveTask(null)}
        />
      )}

      <Drawer open={Boolean(taskLog)} onClose={() => setTaskLog(null)} eyebrow="PBS Task Log" title={taskLog?.title || ''}>
        <div className="space-y-3">
          <Badge tone={taskLog?.status === 'OK' ? 'green' : 'amber'}>{taskLog?.status}</Badge>
          <pre className="p-4 rounded-xl bg-[#070a10] border border-[var(--border-strong)] text-xs font-mono text-slate-300 max-h-[65vh] overflow-auto whitespace-pre-wrap">
            {taskLog?.lines.join('\n') || 'No log output.'}
          </pre>
        </div>
      </Drawer>
    </div>
  );
}
