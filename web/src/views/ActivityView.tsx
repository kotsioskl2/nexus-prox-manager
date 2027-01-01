import React, { useRef, useState } from 'react';
import { Activity, Search } from 'lucide-react';
import { api } from '../lib/api';
import { formatDateTime, taskTone } from '../lib/format';
import { Badge, Card, Drawer, EmptyState } from '../components/ui';
import type { OverviewResponse, ProxmoxTask } from '../types';

function TaskBadge({ status, ended }: { status?: string; ended: boolean }) {
  // Proxmox sometimes has no result for a task that is over: that is neither running nor a success.
  if (ended && !status) return <Badge tone="amber">Unknown</Badge>;
  const tone = taskTone(status);
  return <Badge tone={tone}>{tone === 'cyan' ? 'Running' : status}</Badge>;
}

export function ActivityView({
  overview,
  toast,
}: {
  overview: OverviewResponse | null;
  toast: (msg: string, tone?: 'success' | 'error' | 'info') => void;
}) {
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<ProxmoxTask | null>(null);
  const [detail, setDetail] = useState<any>(null);
  const [detailError, setDetailError] = useState('');
  const requestTokenRef = useRef(0);

  const tasks = (overview?.tasks || []).filter((t) => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return (
      String(t.type || '').toLowerCase().includes(q) ||
      String(t.id || '').toLowerCase().includes(q) ||
      String(t.node || '').toLowerCase().includes(q) ||
      String(t.status || '').toLowerCase().includes(q)
    );
  });

  async function openTask(task: ProxmoxTask) {
    const token = ++requestTokenRef.current;
    setSelected(task);
    setDetail(null);
    setDetailError('');
    try {
      const node = task.node || overview?.nodes?.[0]?.node || '';
      const res = await api(`/api/nodes/${encodeURIComponent(node)}/tasks/${encodeURIComponent(task.upid)}`);
      if (token === requestTokenRef.current) setDetail(res);
    } catch (err: any) {
      if (token === requestTokenRef.current) {
        setDetailError(err.message || 'Unable to load task log.');
        toast(err.message, 'error');
      }
    }
  }

  return (
    <div className="space-y-6 animate-in">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <div className="font-mono text-[11px] uppercase tracking-[0.14em] text-cyan-400 mb-1">
            Task History
          </div>
          <h1 className="text-3xl font-bold tracking-tight">
            Activity<span className="text-cyan-400">.</span>
          </h1>
          <p className="text-sm text-[var(--text-muted)] mt-1">
            The most recent Proxmox tasks. Click a row to see its status and log.
          </p>
        </div>
        <div className="relative sm:w-72">
          <Search className="w-4 h-4 text-[var(--text-soft)] absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter tasks…"
            className="nexus-input !pl-9 !min-h-[38px]"
          />
        </div>
      </div>

      <Card className="p-0 overflow-hidden">
        {tasks.length ? (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-[var(--border)] text-[11px] font-mono uppercase tracking-wider text-[var(--text-soft)] bg-slate-500/[0.05]">
                <tr>
                  <th className="px-5 py-3">Task</th>
                  <th className="px-4 py-3">Node</th>
                  <th className="px-4 py-3">Target</th>
                  <th className="px-4 py-3">Status</th>
                  <th className="px-5 py-3 text-right">Started</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {tasks.map((t) => (
                  <tr
                    key={t.upid || `${t.node}-${t.type}-${t.starttime}`}
                    onClick={() => openTask(t)}
                    className="hover:bg-slate-500/[0.08] cursor-pointer transition-colors"
                  >
                    <td className="px-5 py-3.5 font-medium text-[var(--text)]">{t.type || 'task'}</td>
                    <td className="px-4 py-3.5 font-mono text-xs text-[var(--text-muted)]">{t.node || '—'}</td>
                    <td className="px-4 py-3.5 font-mono text-xs text-[var(--text-muted)]">{t.id || '—'}</td>
                    <td className="px-4 py-3.5">
                      <TaskBadge status={t.status} ended={Boolean(t.endtime)} />
                    </td>
                    <td className="px-5 py-3.5 text-right text-xs text-[var(--text-soft)] whitespace-nowrap">
                      {formatDateTime(t.starttime)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="p-6">
            <EmptyState
              icon={<Activity className="w-6 h-6" />}
              title={
                !overview
                  ? 'No data from Proxmox yet'
                  : overview.tasksError
                  ? "Can't read the task list"
                  : query.trim()
                  ? 'No matching tasks'
                  : 'No tasks recorded'
              }
              description={overview?.tasksError}
            />
          </div>
        )}
      </Card>

      <Drawer
        open={Boolean(selected)}
        onClose={() => {
          requestTokenRef.current += 1;
          setSelected(null);
        }}
        eyebrow={`Task on ${selected?.node || ''}`}
        title={selected?.type || 'Task details'}
        subtitle={selected?.upid}
      >
        {detailError ? (
          <EmptyState title="Unable to load task log" description={detailError} />
        ) : detail ? (
          <div className="space-y-4">
            <div className="flex flex-wrap gap-2">
              <TaskBadge status={detail.status?.exitstatus} ended={detail.status?.status !== 'running'} />
              {detail.status?.user && <Badge tone="slate">{detail.status.user}</Badge>}
            </div>
            <pre className="dark-surface p-4 rounded-xl bg-[#070a10] border border-[var(--border-strong)] text-xs font-mono text-slate-300 overflow-x-auto max-h-[60vh] whitespace-pre-wrap">
              {(Array.isArray(detail.log) ? detail.log : [])
                .map((line: any) => (typeof line === 'string' ? line : line?.t || ''))
                .join('\n') || 'No log lines returned.'}
            </pre>
          </div>
        ) : (
          <div className="text-sm text-[var(--text-muted)] py-8 text-center">Loading task log…</div>
        )}
      </Drawer>
    </div>
  );
}
