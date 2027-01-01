import React, { useEffect, useRef, useState } from 'react';
import { Shield } from 'lucide-react';
import { api } from '../../lib/api';
import { formatBytes, formatDateTime, formatTimeAgo, pct, taskTone } from '../../lib/format';
import { Badge, Button, Card, CardHeader, Drawer, EmptyState, Field, Meter } from '../../components/ui';
import { TaskMonitor } from '../../components/TaskMonitor';
import type { ConfirmOptions, ProxmoxResource } from '../../types';

function snapshotId(s: any): string {
  return `${s.store}:${s.backupType}:${s.backupId}:${s.backupTime}`;
}

export function PbsTab({
  pbs,
  loading = false,
  error = '',
  nodes,
  primaryNode = '',
  storages,
  toast,
  confirm,
}: {
  pbs: any;
  loading?: boolean;
  error?: string;
  nodes: string[];
  primaryNode?: string;
  storages: ProxmoxResource[];
  toast: (msg: string, tone?: 'success' | 'error' | 'info') => void;
  confirm: (opts: ConfirmOptions) => Promise<string | boolean | null>;
}) {
  const [taskLog, setTaskLog] = useState<{ title: string; lines: string[]; status: string; loading?: boolean } | null>(null);
  const taskTokenRef = useRef(0);
  const [snapKey, setSnapKey] = useState('');
  const defaultNode = primaryNode || nodes[0] || '';
  const [destNode, setDestNode] = useState(defaultNode);
  const [newVmid, setNewVmid] = useState('');
  const [targetStorage, setTargetStorage] = useState('');
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [activeTask, setActiveTask] = useState<{ node: string; upid: string; title: string } | null>(null);

  useEffect(() => {
    if (!destNode && defaultNode) setDestNode(defaultNode);
  }, [destNode, defaultNode]);

  const snapshots: any[] = Array.isArray(pbs?.snapshots) ? pbs.snapshots : [];
  const tasks: any[] = Array.isArray(pbs?.tasks) ? pbs.tasks : [];
  const selectedSnap = snapshots.find((s) => snapshotId(s) === snapKey);

  const requiredContent = selectedSnap?.backupType === 'ct' ? 'rootdir' : selectedSnap?.backupType === 'vm' ? 'images' : null;
  const targetStorages = storages.filter((s) => {
    if (s.node !== (destNode || defaultNode)) return false; // a storage may exist on one node only
    if (!requiredContent || !s.content) return true;
    return s.content.split(',').map((v) => v.trim()).includes(requiredContent);
  });

  useEffect(() => {
    if (targetStorage && !targetStorages.some((s) => s.storage === targetStorage)) {
      setTargetStorage('');
    }
  }, [snapKey, targetStorage, targetStorages]);

  if (loading && !pbs) {
    return (
      <Card>
        <div className="py-8 text-center text-sm text-[var(--text-muted)]">Loading Proxmox Backup Server…</div>
      </Card>
    );
  }

  if (error) {
    return (
      <Card>
        <CardHeader eyebrow="Backup Server · Read Only" title="Proxmox Backup Server" />
        <EmptyState icon={<Shield className="w-6 h-6 text-rose-400" />} title="Unable to reach PBS" description={error} />
      </Card>
    );
  }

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

  async function openTask(upid: string) {
    const token = ++taskTokenRef.current;
    setTaskLog({ title: upid, lines: [], status: 'loading', loading: true });
    try {
      const res = await api<any>(`/api/pbs/tasks/${encodeURIComponent(upid)}`);
      if (token !== taskTokenRef.current) return;
      const lines: string[] = Array.isArray(res.lines)
        ? res.lines.map((l: any) => (typeof l === 'string' ? l : l?.text || ''))
        : Array.isArray(res.log)
        ? res.log
        : [];
      setTaskLog({
        title: upid,
        lines: res.errors?.log ? [`Could not load the log: ${res.errors.log}`] : lines,
        status: res.exitStatus || res.status || 'unknown',
        loading: false,
      });
    } catch (err: any) {
      if (token !== taskTokenRef.current) return;
      setTaskLog({ title: upid, lines: [err.message || 'Unable to load PBS task log.'], status: 'error', loading: false });
      toast(err.message, 'error');
    }
  }

  async function submitPbsRestore(e: React.FormEvent) {
    e.preventDefault();
    const snap = snapshots.find((s) => snapshotId(s) === snapKey);
    if (!snap || restoreBusy) return;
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
    setRestoreBusy(true);
    try {
      const restoreRes = await api<any>('/api/pbs/restore', {
        method: 'POST',
        body: JSON.stringify({
          node: destNode || defaultNode,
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
        setActiveTask({ node: restoreRes.node || destNode || defaultNode, upid: restoreRes.task, title: `PBS restore → guest ${id}` });
      }
      toast(`PBS restore task accepted for guest ${id}.`);
      setNewVmid('');
    } catch (err: any) {
      toast(err.message, 'error');
    } finally {
      setRestoreBusy(false);
    }
  }

  // PBS answers each part separately, and hides what the token may not see instead of failing.
  const datastores: any[] = Array.isArray(pbs.datastores) ? pbs.datastores : [];
  const snapshotErrors = [
    pbs.errors?.datastores,
    ...Object.entries(pbs.errors?.datastoreDetails || {}).map(([store, message]) => `${store}: ${message}`),
  ].filter(Boolean);
  const countState = (state: string) => snapshots.filter((s) => String(s.verification?.state || s.verification || 'unverified') === state).length;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {datastores.map((ds: any) => {
          const known = Number(ds.total) > 0 && ds.used !== null && ds.used !== undefined;
          const p = pct(ds.used, ds.total);
          return (
            <Card key={ds.store || ds.name}>
              <div className="flex items-center justify-between mb-2">
                <strong className="text-sm text-[var(--text)]">{ds.store || ds.name}</strong>
                <Badge tone={!known ? 'red' : p >= 85 ? 'red' : p >= 70 ? 'amber' : 'green'}>
                  {known ? `${Math.round(p)}%` : 'Unavailable'}
                </Badge>
              </div>
              {known && <Meter value={p} tone="cyan" />}
              <div className="text-xs text-[var(--text-muted)] mt-2 tabular-nums">
                {known ? `${formatBytes(ds.used)} / ${formatBytes(ds.total)}` : 'Capacity not reported'}
              </div>
              {ds.errors && <div className="text-xs text-rose-300 mt-1 break-words">{ds.errors}</div>}
            </Card>
          );
        })}
        {!datastores.length && (
          <Card className="md:col-span-2 lg:col-span-3">
            {pbs.errors?.datastores ? (
              <EmptyState icon={<Shield className="w-6 h-6 text-rose-400" />} title="Could not read datastores" description={pbs.errors.datastores} />
            ) : (
              <EmptyState title="No datastores visible" description="PBS listed none for this token: either none exist, or the token lacks the Datastore.Audit permission." />
            )}
          </Card>
        )}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card>
          <CardHeader
            eyebrow="Snapshots"
            title="Verification status"
            description={
              snapshots.length
                ? `Newest ${Math.min(25, snapshots.length)} listed. The counts cover up to 250 per datastore, root namespace only.`
                : undefined
            }
            action={
              snapshots.length ? (
                <>
                  <Badge tone="green">{countState('verified')} verified</Badge>
                  <Badge tone="amber">{countState('unverified')} unverified</Badge>
                  <Badge tone={countState('failed') ? 'red' : 'slate'}>{countState('failed')} failed</Badge>
                </>
              ) : undefined
            }
          />
          <div className="space-y-2 max-h-72 overflow-y-auto">
            {!snapshots.length &&
              (snapshotErrors.length ? (
                <EmptyState icon={<Shield className="w-6 h-6 text-rose-400" />} title="Could not read snapshots" description={snapshotErrors.join(' · ')} />
              ) : (
                <EmptyState title="No snapshots visible" description="PBS listed none in the root namespace of these datastores." />
              ))}
            {snapshots.slice(0, 25).map((s: any) => {
              const vState = String(s.verification?.state || s.verification || 'unverified');
              return (
                <div key={snapshotId(s)} className="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-[var(--panel-2)] border border-[var(--border)] text-xs">
                  <div className="min-w-0">
                    <div className="font-mono text-[var(--text)] truncate">{s.backupType}/{s.backupId}</div>
                    <div className="text-[var(--text-soft)]">{s.store} · {formatDateTime(s.backupTime)} · {formatTimeAgo(s.backupTime)}</div>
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
            {!tasks.length &&
              (pbs.errors?.tasks ? (
                <EmptyState icon={<Shield className="w-6 h-6 text-rose-400" />} title="Could not read PBS tasks" description={pbs.errors.tasks} />
              ) : (
                <EmptyState title="No backup or verify tasks visible" description="None among the latest 100 PBS tasks this token may see." />
              ))}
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
                <Badge tone={taskTone(t.status)}>{t.status || '—'}</Badge>
              </button>
            ))}
          </div>
        </Card>
      </div>

      <Card>
        <CardHeader eyebrow="Guarded Recovery" title="Restore PBS snapshot to a new guest ID" />
        <form onSubmit={submitPbsRestore} className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3 items-end">
          <Field label="Snapshot" className="lg:col-span-2">
            <select className="nexus-input" value={snapKey} onChange={(e) => setSnapKey(e.target.value)} required>
              <option value="">Select PBS snapshot</option>
              {snapshots.map((s: any) => {
                const vState = String(s.verification?.state || s.verification || 'unverified');
                const id = snapshotId(s);
                return (
                  <option key={id} value={id}>
                    {s.store}: {s.backupType}/{s.backupId} · {formatDateTime(s.backupTime)}, {formatTimeAgo(s.backupTime)} ({vState})
                  </option>
                );
              })}
            </select>
          </Field>
          <Field label="Node">
            <select className="nexus-input" value={destNode || defaultNode} onChange={(e) => setDestNode(e.target.value)}>
              {nodes.map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </Field>
          <Field label="New ID">
            <input className="nexus-input tabular-nums" type="number" min={100} placeholder="300" value={newVmid} onChange={(e) => setNewVmid(e.target.value)} required />
          </Field>
          <Field label="Target storage (optional)" className="lg:col-span-3">
            <select className="nexus-input" value={targetStorage} onChange={(e) => setTargetStorage(e.target.value)}>
              <option value="">Use Proxmox default</option>
              {targetStorages.map((s) => <option key={s.storage} value={s.storage}>{s.storage}</option>)}
            </select>
          </Field>
          <Button type="submit" variant="primary" disabled={!selectedSnap || !nodes.length || restoreBusy}>
            {restoreBusy ? 'Restoring…' : 'Restore'}
          </Button>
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

      <Drawer
        open={Boolean(taskLog)}
        onClose={() => {
          taskTokenRef.current += 1;
          setTaskLog(null);
        }}
        eyebrow="PBS Task Log"
        title={taskLog?.title || ''}
      >
        <div className="space-y-3">
          <Badge tone={taskLog?.loading ? 'cyan' : taskLog?.status === 'unknown' ? 'slate' : taskTone(taskLog?.status)}>
            {taskLog?.loading ? 'Loading…' : taskLog?.status}
          </Badge>
          <pre className="dark-surface p-4 rounded-xl bg-[#070a10] border border-[var(--border-strong)] text-xs font-mono text-slate-300 max-h-[65vh] overflow-auto whitespace-pre-wrap">
            {taskLog?.loading ? 'Loading task log…' : taskLog?.lines.join('\n') || 'No log output.'}
          </pre>
        </div>
      </Drawer>
    </div>
  );
}
