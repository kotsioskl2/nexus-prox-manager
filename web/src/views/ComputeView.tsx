import React, { useEffect, useState } from 'react';
import {
  Box,
  Copy,
  Camera,
  LayoutGrid,
  List,
  PackagePlus,
  Play,
  Plus,
  Power,
  RotateCcw,
  Search,
  Server,
  Terminal,
} from 'lucide-react';
import { api } from '../lib/api';
import { clampPercent, cn, formatBytes, formatDuration, formatPercent, isRunning, isTemplate, pct, pickPrimaryNode } from '../lib/format';
import { CpuMemoryChart } from '../components/Charts';
import { GuestTerminal, QemuVncConsole } from '../components/GuestConsole';
import { TaskMonitor } from '../components/TaskMonitor';
import { Badge, Button, Card, Drawer, EmptyState, Field, Meter, SubTabs } from '../components/ui';
import type { ConfirmOptions, OverviewResponse, ProxmoxResource, RrdSample, StatusResponse } from '../types';

type GuestFilter = 'all' | 'qemu' | 'lxc' | 'running' | 'stopped' | 'template';

/** Templates only match "all" and their own filter: they are blueprints, not guests that can run. */
function matchesFilter(g: ProxmoxResource, filter: GuestFilter): boolean {
  if (filter === 'all') return true;
  if (filter === 'template' || isTemplate(g)) return filter === 'template' && isTemplate(g);
  if (filter === 'running') return isRunning(g.status);
  if (filter === 'stopped') return g.status === 'stopped';
  return g.type === filter;
}

// Readings in percent, or null when there is nothing to measure.
const cpuPercent = (g: ProxmoxResource) =>
  isRunning(g.status) && g.cpu != null ? clampPercent(g.cpu * 100) : null;
const ramPercent = (g: ProxmoxResource) => (isRunning(g.status) && g.maxmem ? pct(g.mem, g.maxmem) : null);
/** Proxmox cannot see inside a VM's disk and always sends 0, so only a container has a real figure. */
const diskPercent = (g: ProxmoxResource) =>
  g.type === 'lxc' && Number(g.disk) > 0 ? pct(g.disk, g.maxdisk) : null;
const percentText = (value: number | null) => (value === null ? '—' : formatPercent(value));

function Reading({
  label,
  percent,
  text = percentText(percent),
  tone,
}: {
  label: string;
  percent: number | null;
  text?: string;
  tone: 'cyan' | 'green' | 'amber';
}) {
  return (
    <div>
      <div className="text-[var(--text-soft)] mb-1">{label} {text}</div>
      {percent !== null && <Meter value={percent} tone={tone} />}
    </div>
  );
}

function GuestBadge({ guest }: { guest: ProxmoxResource }) {
  if (isTemplate(guest)) return <Badge tone="cyan">Template</Badge>;
  const running = isRunning(guest.status);
  return <Badge tone={running ? 'green' : 'slate'}>{running ? 'Running' : guest.status || 'Unknown'}</Badge>;
}

export function ComputeView({
  status,
  overview,
  selectedGuest,
  selectedGuestTab = 'summary',
  onSelectGuest,
  onRefresh,
  toast,
  confirm,
}: {
  status: StatusResponse | null;
  overview: OverviewResponse | null;
  selectedGuest: ProxmoxResource | null;
  selectedGuestTab?: 'summary' | 'perf' | 'console' | 'snapshots';
  onSelectGuest: (guest: ProxmoxResource | null, tab?: 'summary' | 'perf' | 'console' | 'snapshots') => void;
  onRefresh: () => void;
  toast: (msg: string, tone?: 'success' | 'error' | 'info') => void;
  confirm: (opts: ConfirmOptions) => Promise<string | boolean | null>;
}) {
  const [filter, setFilter] = useState<GuestFilter>('all');
  const [sortBy, setSortBy] = useState<'vmid' | 'name' | 'cpu' | 'ram' | 'status'>('vmid');
  const [layout, setLayout] = useState<'cards' | 'table'>(() => {
    try {
      return localStorage.getItem('nexus_compute_layout') === 'table' ? 'table' : 'cards';
    } catch {
      return 'cards';
    }
  });
  const [query, setQuery] = useState('');
  const changeLayout = (next: 'cards' | 'table') => {
    setLayout(next);
    try { localStorage.setItem('nexus_compute_layout', next); } catch { /* ignore */ }
  };
  const [createOpen, setCreateOpen] = useState(false);
  const [createNode, setCreateNode] = useState('');
  const onlineNode = pickPrimaryNode(overview?.nodes)?.node || '';
  const [activeTask, setActiveTask] = useState<{ node: string; upid: string; title: string } | null>(null);
  const [busyGuestKey, setBusyGuestKey] = useState<string | null>(null);

  const allGuests = (overview?.resources || []).filter((r) => r.type === 'qemu' || r.type === 'lxc');
  const countOf = (f: GuestFilter) => allGuests.filter((g) => matchesFilter(g, f)).length;
  const filtered = allGuests
    .filter((g) => {
      if (!matchesFilter(g, filter)) return false;
      const q = query.trim().toLowerCase();
      if (!q) return true;
      return (
        String(g.name || '').toLowerCase().includes(q) ||
        String(g.vmid || '').includes(q) ||
        String(g.node || '').toLowerCase().includes(q) ||
        String((g as any).tags || '').toLowerCase().includes(q)
      );
    })
    .sort((a, b) => {
      if (sortBy === 'name') return String(a.name || '').localeCompare(String(b.name || ''));
      if (sortBy === 'cpu') return (cpuPercent(b) ?? -1) - (cpuPercent(a) ?? -1);
      if (sortBy === 'ram') return (ramPercent(b) ?? -1) - (ramPercent(a) ?? -1);
      if (sortBy === 'status') return Number(isRunning(b.status)) - Number(isRunning(a.status));
      return Number(a.vmid || 0) - Number(b.vmid || 0);
    });

  async function powerAction(guest: ProxmoxResource, action: 'start' | 'shutdown' | 'reboot') {
    const label = action === 'start' ? 'Start' : action === 'reboot' ? 'Reboot' : 'Shut down';
    const name = guest.name || `${guest.type.toUpperCase()} ${guest.vmid}`;
    const ok = await confirm({
      title: `${label} ${name}?`,
      message: `Send a ${action} request for ${guest.type.toUpperCase()} ${guest.vmid} on node ${guest.node}.`,
      confirmLabel: label,
      tone: action === 'start' ? 'primary' : action === 'reboot' ? 'amber' : 'danger',
    });
    if (!ok) return;
    const gKey = guest.id || `${guest.type}:${guest.node}:${guest.vmid}`;
    setBusyGuestKey(gKey);
    try {
      const res = await api(
        `/api/resources/${encodeURIComponent(guest.node)}/${guest.type}/${guest.vmid}/${action}`,
        { method: 'POST', body: '{}' }
      );
      toast(res.demo ? `Demo: ${action} simulated.` : `${label} accepted by Proxmox.`);
      onRefresh();
    } catch (err: any) {
      toast(err.message, 'error');
    } finally {
      setBusyGuestKey((prev) => (prev === gKey ? null : prev));
    }
  }

  return (
    <div className="space-y-6 animate-in">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <div className="font-mono text-[11px] uppercase tracking-[0.14em] accent-text mb-1">
            Virtualization
          </div>
          <h1 className="text-3xl font-semibold tracking-tight">
            VMs &amp; Containers
          </h1>
          <p className="text-sm text-[var(--text-muted)] mt-1">
            Click any guest to inspect its configuration, charts, console and snapshots, or to clone it.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => { window.location.hash = 'templates'; }}>
            <PackagePlus className="w-4 h-4" /> From a template
          </Button>
          <Button variant="primary" onClick={() => { setCreateNode(onlineNode); setCreateOpen(true); }}>
            <Plus className="w-4 h-4" /> Create guest
          </Button>
        </div>
      </div>

      {/* Filters & Search */}
      {activeTask && (
        <TaskMonitor
          node={activeTask.node}
          upid={activeTask.upid}
          title={activeTask.title}
          onClose={() => setActiveTask(null)}
        />
      )}
      <div className="flex flex-col md:flex-row gap-3 md:items-center justify-between">
        <div className="flex items-center gap-1.5 overflow-x-auto pb-1 md:pb-0">
          {(
            [
              ['all', 'All'],
              ['qemu', 'VMs'],
              ['lxc', 'LXCs'],
              ['running', 'Running'],
              ['stopped', 'Stopped'],
              ['template', 'Templates'],
            ] as const
          ).filter(([id]) => id !== 'template' || filter === id || countOf(id) > 0).map(([id, label]) => (
            <button
              key={id}
              type="button"
              onClick={() => setFilter(id)}
              className={cn(
                'shrink-0 px-3.5 py-2 rounded-xl text-xs font-medium border transition-colors cursor-pointer',
                filter === id
                  ? 'accent-pill'
                  : 'bg-[var(--panel)] border-[var(--border)] text-[var(--text-muted)] hover:text-[var(--text)]'
              )}
            >
              {overview ? `${label} (${countOf(id)})` : label}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-2">
          <div className="inline-flex p-0.5 rounded-xl bg-[var(--panel)] border border-[var(--border)] shrink-0">
            <button
              type="button"
              onClick={() => changeLayout('cards')}
              aria-label="Card view"
              title="Card view"
              className={cn('p-2 rounded-lg cursor-pointer transition-colors', layout === 'cards' ? 'accent-btn' : 'text-[var(--text-muted)] hover:text-[var(--text)]')}
            >
              <LayoutGrid className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => changeLayout('table')}
              aria-label="Table view"
              title="Table view"
              className={cn('p-2 rounded-lg cursor-pointer transition-colors', layout === 'table' ? 'accent-btn' : 'text-[var(--text-muted)] hover:text-[var(--text)]')}
            >
              <List className="w-3.5 h-3.5" />
            </button>
          </div>
          <select
            aria-label="Sort guests"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as any)}
            className="nexus-input !min-h-[38px] !py-1 !text-xs !w-auto shrink-0"
          >
            <option value="vmid">Sort: ID</option>
            <option value="name">Sort: Name</option>
            <option value="cpu">Sort: CPU %</option>
            <option value="ram">Sort: RAM %</option>
            <option value="status">Sort: Running</option>
          </select>
          <div className="relative md:w-64 flex-1">
            <Search className="w-4 h-4 text-[var(--text-soft)] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search name, ID, tag…"
              className="nexus-input !pl-9 !min-h-[38px]"
            />
          </div>
        </div>
      </div>

      {/* Guest Grid or Compact Table */}
      {filtered.length ? (
        layout === 'table' ? (
          <Card className="p-0 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[var(--border)] font-mono uppercase text-[var(--text-soft)] bg-slate-500/[0.06]">
                  <tr>
                    <th className="px-4 py-3">Guest</th>
                    <th className="px-3 py-3">Status</th>
                    <th className="px-3 py-3">CPU</th>
                    <th className="px-3 py-3">RAM</th>
                    <th className="px-4 py-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {filtered.map((g) => {
                    const running = isRunning(g.status);
                    const gKey = g.id || `${g.type}:${g.node}:${g.vmid}`;
                    const isBusy = busyGuestKey === gKey;
                    return (
                      <tr key={gKey} className="hover:bg-slate-500/[0.04]">
                        <td className="px-4 py-3">
                          <button type="button" onClick={() => onSelectGuest(g)} className="text-left flex items-center gap-2.5 cursor-pointer">
                            {g.type === 'qemu' ? <Server className={cn('w-4 h-4 shrink-0', running ? 'accent-text' : 'text-[var(--text-soft)]')} /> : <Box className={cn('w-4 h-4 shrink-0', running ? 'accent-text' : 'text-[var(--text-soft)]')} />}
                            <div>
                              <div className="font-semibold text-[var(--text)]">{g.name || `${g.type.toUpperCase()} ${g.vmid}`}</div>
                              <div className="font-mono text-[10px] text-[var(--text-soft)]">{g.type.toUpperCase()} {g.vmid} · {g.node}</div>
                            </div>
                          </button>
                        </td>
                        <td className="px-3 py-3">
                          <GuestBadge guest={g} />
                        </td>
                        <td className="px-3 py-3 font-mono tabular-nums text-[var(--text-muted)]">{percentText(cpuPercent(g))}</td>
                        <td className="px-3 py-3 font-mono tabular-nums text-[var(--text-muted)]">{percentText(ramPercent(g))}</td>
                        <td className="px-4 py-3">
                          <div className="flex items-center justify-end gap-1.5">
                            {isTemplate(g) ? (
                              <Button size="sm" variant="secondary" onClick={() => onSelectGuest(g, 'snapshots')}>
                                <Copy className="w-3.5 h-3.5" /> Clone
                              </Button>
                            ) : (
                              <>
                                {running ? (
                                  <>
                                    <Button size="sm" variant="secondary" disabled={isBusy} onClick={() => powerAction(g, 'reboot')} title="Reboot">
                                      <RotateCcw className="w-3.5 h-3.5" />
                                    </Button>
                                    <Button size="sm" variant="secondary" disabled={isBusy} onClick={() => powerAction(g, 'shutdown')} title="Stop">
                                      <Power className="w-3.5 h-3.5" />
                                    </Button>
                                  </>
                                ) : (
                                  <Button size="sm" variant="primary" disabled={isBusy} onClick={() => powerAction(g, 'start')}>
                                    <Play className="w-3.5 h-3.5" /> Start
                                  </Button>
                                )}
                                <Button size="sm" variant="secondary" onClick={() => onSelectGuest(g, 'snapshots')} title="Snapshots">
                                  <Camera className="w-3.5 h-3.5" />
                                </Button>
                                <Button size="sm" variant="secondary" onClick={() => onSelectGuest(g, 'console')} title={g.type === 'lxc' ? 'Open shell' : 'Open console'}>
                                  <Terminal className="w-3.5 h-3.5 accent-text" />
                                </Button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Card>
        ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {filtered.map((g) => {
            const running = isRunning(g.status);
            const disk = diskPercent(g);
            const gKey = g.id || `${g.type}:${g.node}:${g.vmid}`;
            const isBusy = busyGuestKey === gKey;
            return (
              <Card key={gKey} className="flex flex-col gap-4 hover:border-[var(--accent-border)] transition-all">
                <button
                  type="button"
                  onClick={() => onSelectGuest(g)}
                  className="text-left flex items-start justify-between gap-3 cursor-pointer"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div
                      className={cn(
                        'w-10 h-10 rounded-xl flex items-center justify-center border shrink-0',
                        running
                          ? 'bg-[var(--accent-soft)] border-[var(--accent-border)] accent-text'
                          : 'bg-slate-500/10 border-[var(--border)] text-[var(--text-soft)]'
                      )}
                    >
                      {g.type === 'qemu' ? <Server className="w-5 h-5" /> : <Box className="w-5 h-5" />}
                    </div>
                    <div className="min-w-0">
                      <div className="text-base font-semibold text-[var(--text)] truncate">
                        {g.name || `${g.type.toUpperCase()} ${g.vmid}`}
                      </div>
                      <div className="font-mono text-[11px] text-[var(--text-soft)]">
                        {g.type.toUpperCase()} {g.vmid} · {g.node}
                        {running && g.uptime ? ` · ${formatDuration(g.uptime)}` : ''}
                      </div>
                    </div>
                  </div>
                  <GuestBadge guest={g} />
                </button>

                {String((g as any).tags || '').trim() && (
                  <div className="flex flex-wrap gap-1.5 -mt-1">
                    {String((g as any).tags)
                      .split(/[;,\s]+/)
                      .filter(Boolean)
                      .slice(0, 4)
                      .map((tag) => (
                        <span
                          key={tag}
                          className="text-[10px] font-mono px-2 py-0.5 rounded-full accent-pill"
                        >
                          {tag}
                        </span>
                      ))}
                  </div>
                )}

                <div className="grid grid-cols-3 gap-3 text-xs tabular-nums">
                  <Reading label="CPU" percent={cpuPercent(g)} tone="cyan" />
                  <Reading label="RAM" percent={ramPercent(g)} tone="green" />
                  <Reading
                    label="Disk"
                    percent={disk}
                    text={disk === null && g.maxdisk ? formatBytes(g.maxdisk) : percentText(disk)}
                    tone="amber"
                  />
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-3 border-t border-[var(--border)]">
                  {isTemplate(g) ? (
                    <Button size="sm" variant="secondary" className="flex-1" onClick={() => onSelectGuest(g, 'snapshots')}>
                      <Copy className="w-3.5 h-3.5" /> Clone
                    </Button>
                  ) : (
                    <>
                      {running ? (
                        <>
                          <Button size="sm" variant="secondary" className="flex-1" disabled={isBusy} onClick={() => powerAction(g, 'reboot')}>
                            <RotateCcw className="w-3.5 h-3.5" /> Reboot
                          </Button>
                          <Button size="sm" variant="secondary" className="flex-1" disabled={isBusy} onClick={() => powerAction(g, 'shutdown')}>
                            <Power className="w-3.5 h-3.5" /> Stop
                          </Button>
                        </>
                      ) : (
                        <Button size="sm" variant="primary" className="flex-1" disabled={isBusy} onClick={() => powerAction(g, 'start')}>
                          <Play className="w-3.5 h-3.5" /> Start
                        </Button>
                      )}
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => onSelectGuest(g, 'snapshots')}
                        title="View or create snapshots"
                        aria-label={`Snapshots for ${g.name || g.vmid}`}
                      >
                        <Camera className="w-3.5 h-3.5" />
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        onClick={() => onSelectGuest(g, 'console')}
                        title={g.type === 'lxc' ? 'Open interactive LXC shell' : 'Open VM console'}
                      >
                        <Terminal className="w-4 h-4 accent-text" /> {g.type === 'lxc' ? 'Shell' : 'Console'}
                      </Button>
                    </>
                  )}
                </div>
              </Card>
            );
          })}
        </div>
        )
      ) : (
        <EmptyState
          icon={<Server className="w-7 h-7" />}
          title={overview ? 'No matching guests' : 'No data from Proxmox yet'}
          description={
            overview
              ? 'Try clearing the search or filter, or create a new VM or LXC container.'
              : 'Your guests appear here as soon as Proxmox answers.'
          }
        />
      )}

      {/* Guest Detail Drawer */}
      <GuestDetailDrawer
        key={selectedGuest?.id} // a late answer for one guest must never fill in another's drawer
        guest={selectedGuest}
        live={allGuests.find((g) => g.type === selectedGuest?.type && g.vmid === selectedGuest?.vmid)}
        initialTab={selectedGuestTab}
        snapshotRollbackEnabled={Boolean(status?.snapshotRollbackEnabled)}
        onClose={() => onSelectGuest(null)}
        onRefresh={onRefresh}
        toast={toast}
        confirm={confirm}
      />

      {/* Create Guest Drawer */}
      <CreateGuestDrawer
        open={createOpen}
        nodes={(overview?.nodes || []).map((n) => n.node)}
        defaultNode={createNode || onlineNode} // settled on opening: it must not move while the form is being filled in
        onClose={() => setCreateOpen(false)}
        onCreated={(taskInfo) => {
          if (taskInfo) setActiveTask(taskInfo);
          setCreateOpen(false);
          onRefresh();
        }}
        toast={toast}
        confirm={confirm}
      />
    </div>
  );
}

/** A VM's "cores" setting is per socket, so the guest gets cores × sockets. */
function coresText(cfg: any, guest: ProxmoxResource): string {
  const cores = Number(cfg.cores) || 0;
  const sockets = guest.type === 'qemu' ? Number(cfg.sockets) || 1 : 1;
  if (!cores) return String(guest.maxcpu ?? '—');
  return sockets > 1 ? `${cores * sockets} (${sockets} sockets × ${cores})` : String(cores);
}

/** The setting is in MB, written as "8192" or "current=8192". */
function memoryText(cfg: any, guest: ProxmoxResource): string {
  const mb = Number(/\d+/.exec(String(cfg.memory ?? ''))?.[0] ?? 0);
  const bytes = mb ? mb * 1024 ** 2 : guest.maxmem;
  return bytes ? formatBytes(bytes) : '—';
}

function GuestDetailDrawer({
  guest,
  live,
  initialTab = 'summary',
  snapshotRollbackEnabled,
  onClose,
  onRefresh,
  toast,
  confirm,
}: {
  guest: ProxmoxResource | null;
  /** The same guest in the list behind the drawer, which keeps refreshing. */
  live?: ProxmoxResource;
  initialTab?: 'summary' | 'perf' | 'console' | 'snapshots';
  snapshotRollbackEnabled: boolean;
  onClose: () => void;
  onRefresh: () => void;
  toast: (msg: string, tone?: 'success' | 'error' | 'info') => void;
  confirm: (opts: ConfirmOptions) => Promise<string | boolean | null>;
}) {
  const [tab, setTab] = useState<'summary' | 'perf' | 'console' | 'snapshots'>(initialTab);
  const [detail, setDetail] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [rrdTf, setRrdTf] = useState('hour');
  const [history, setHistory] = useState<{ samples: RrdSample[]; error?: string } | null>(null);
  const [snapName, setSnapName] = useState('');
  const [snapDesc, setSnapDesc] = useState('');
  const [cloneId, setCloneId] = useState('');
  const [cloneName, setCloneName] = useState('');
  const [snapBusy, setSnapBusy] = useState(false);
  const [cloneBusy, setCloneBusy] = useState(false);
  const [rollbackBusy, setRollbackBusy] = useState<string | null>(null);
  const [drawerTask, setDrawerTask] = useState<{ node: string; upid: string; title: string } | null>(null);
  const [editDesc, setEditDesc] = useState('');
  const [editTags, setEditTags] = useState('');
  const [editOnboot, setEditOnboot] = useState(false);
  const [settingsBusy, setSettingsBusy] = useState(false);

  useEffect(() => {
    if (!guest) return;
    let cancelled = false;
    setTab(initialTab);
    setDrawerTask(null);
    setLoading(true);
    setDetail(null);
    api(`/api/resources/${encodeURIComponent(guest.node)}/${guest.type}/${guest.vmid}/details`)
      .then((res) => {
        if (!cancelled) {
          setDetail(res);
          setEditDesc(String(res?.config?.description || ''));
          setEditTags(String(res?.config?.tags || ''));
          setEditOnboot(res?.config?.onboot === 1 || res?.config?.onboot === true || res?.config?.onboot === '1');
        }
      })
      .catch((err) => {
        if (!cancelled) toast(err.message, 'error');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [guest, initialTab, toast]);

  useEffect(() => {
    // The details are read once, so a change the list reports later is newer than their status.
    setDetail((d: any) => d && { ...d, status: null });
  }, [live?.status]);

  useEffect(() => {
    if (!guest || tab !== 'perf') return;
    let cancelled = false;
    setHistory(null);
    api(`/api/resources/${encodeURIComponent(guest.node)}/${guest.type}/${guest.vmid}/rrd?timeframe=${rrdTf}`)
      .then((res) => {
        if (!cancelled) setHistory({ samples: Array.isArray(res.samples) ? res.samples : [] });
      })
      .catch((err) => {
        if (!cancelled) setHistory({ samples: [], error: err.message });
      });
    return () => {
      cancelled = true;
    };
  }, [guest, tab, rrdTf]);

  if (!guest) return null;
  const guestStatus = detail?.status?.status || live?.status || 'Unknown';
  const running = isRunning(guestStatus);
  // A VM's process can be running while the VM itself is paused or halted by a disk error.
  const runState = detail?.status?.qmpstatus || guestStatus;
  const statusText = isTemplate(guest) ? 'Template' : isRunning(runState) ? 'Running' : runState;
  const uptime = live?.uptime || detail?.status?.uptime;
  const cfg = detail?.config || {};
  const serialPorts = Object.keys(cfg).filter((k) => /^serial[0-3]$/.test(k));
  const netKeys = Object.keys(cfg).filter((k) => /^net\d+$/.test(k));
  const snapshots: any[] = Array.isArray(detail?.snapshots)
    ? detail.snapshots.filter((s: any) => s.name && s.name !== 'current')
    : [];
  const snapshotsError = detail ? detail.errors?.snapshots : 'Guest details could not be loaded.';

  async function saveGuestSettings(e: React.FormEvent) {
    e.preventDefault();
    if (!guest || settingsBusy) return;
    setSettingsBusy(true);
    try {
      await api(`/api/resources/${encodeURIComponent(guest.node)}/${guest.type}/${guest.vmid}/settings`, {
        method: 'PATCH',
        body: JSON.stringify({
          description: editDesc,
          tags: editTags,
          onboot: editOnboot,
        }),
      });
      toast('Guest settings updated.');
      const refreshed = await api(`/api/resources/${encodeURIComponent(guest.node)}/${guest.type}/${guest.vmid}/details`);
      setDetail(refreshed);
      setEditDesc(String(refreshed?.config?.description || ''));
      setEditTags(String(refreshed?.config?.tags || ''));
      setEditOnboot(refreshed?.config?.onboot === 1 || refreshed?.config?.onboot === true || refreshed?.config?.onboot === '1');
      onRefresh();
    } catch (err: any) {
      toast(err.message, 'error');
    } finally {
      setSettingsBusy(false);
    }
  }

  async function reloadDetail() {
    if (!guest) return;
    try {
      setDetail(await api(`/api/resources/${encodeURIComponent(guest.node)}/${guest.type}/${guest.vmid}/details`));
    } catch (err: any) {
      toast(err.message, 'error');
    }
  }

  async function createSnap(e: React.FormEvent) {
    e.preventDefault();
    if (!guest || snapBusy) return;
    setSnapBusy(true);
    try {
      const res = await api(`/api/resources/${encodeURIComponent(guest.node)}/${guest.type}/${guest.vmid}/snapshots`, {
        method: 'POST',
        body: JSON.stringify({ name: snapName.trim(), description: snapDesc.trim() }),
      });
      if (res?.task) setDrawerTask({ node: guest.node, upid: res.task, title: `Snapshot ${snapName.trim()} (${guest.vmid})` });
      toast('Snapshot task accepted.');
      setSnapName('');
      setSnapDesc('');
      if (!res?.task) await reloadDetail();
    } catch (err: any) {
      toast(err.message, 'error');
    } finally {
      setSnapBusy(false);
    }
  }

  async function rollback(name: string) {
    if (!guest || rollbackBusy) return;
    const phrase = `ROLLBACK ${guest.vmid}`;
    const res = await confirm({
      title: `Roll back ${guest.name || guest.vmid}?`,
      message: `This replaces the current state of guest ${guest.vmid} with snapshot "${name}".`,
      confirmLabel: 'Roll back',
      tone: 'danger',
      expectedText: phrase,
    });
    if (res !== phrase) return;
    setRollbackBusy(name);
    try {
      const rbRes = await api(
        `/api/resources/${encodeURIComponent(guest.node)}/${guest.type}/${guest.vmid}/snapshots/${encodeURIComponent(name)}/rollback`,
        { method: 'POST', body: JSON.stringify({ confirmation: phrase }) }
      );
      if (rbRes?.task) {
        setDrawerTask({ node: guest.node, upid: rbRes.task, title: `Rollback ${guest.vmid} → ${name}` });
      }
      toast('Rollback task accepted.');
      onRefresh();
    } catch (err: any) {
      toast(err.message, 'error');
    } finally {
      setRollbackBusy(null);
    }
  }

  async function clone(e: React.FormEvent) {
    e.preventDefault();
    if (!guest || cloneBusy) return;
    const newVmid = Number(cloneId);
    const ok = await confirm({
      title: `Full clone guest ${guest.vmid}?`,
      message: `Clone into new ID ${newVmid} (${cloneName.trim()}). This allocates full disk storage.`,
      confirmLabel: 'Create clone',
      tone: 'primary',
    });
    if (!ok) return;
    setCloneBusy(true);
    try {
      const res = await api(`/api/resources/${encodeURIComponent(guest.node)}/${guest.type}/${guest.vmid}/clone`, {
        method: 'POST',
        body: JSON.stringify({ newVmid, name: cloneName.trim() }),
      });
      if (res?.task) setDrawerTask({ node: guest.node, upid: res.task, title: `Clone ${guest.vmid} → ${newVmid} (${cloneName.trim()})` });
      toast('Clone task accepted by Proxmox.');
      setCloneId('');
      setCloneName('');
      onRefresh();
    } catch (err: any) {
      toast(err.message, 'error');
    } finally {
      setCloneBusy(false);
    }
  }

  return (
    <Drawer
      open={Boolean(guest)}
      onClose={onClose}
      eyebrow={`${guest.type.toUpperCase()} ${guest.vmid} · ${guest.node}`}
      title={guest.name || `${guest.type.toUpperCase()} ${guest.vmid}`}
      subtitle={statusText}
    >
      <div className="space-y-5">
        <SubTabs
          value={tab}
          onChange={setTab}
          tabs={[
            { id: 'summary', label: 'Summary' },
            { id: 'perf', label: 'Charts' },
            { id: 'console', label: 'Console' },
            { id: 'snapshots', label: 'Snapshots & Clone', badge: snapshotsError ? undefined : snapshots.length },
          ]}
        />

        {loading ? (
          <div className="text-sm text-[var(--text-muted)] py-8 text-center">Loading guest details…</div>
        ) : tab === 'summary' ? (
          <div className="space-y-5">
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
              {[
                ['Status', statusText],
                ['Cores', coresText(cfg, guest)],
                ['Memory', memoryText(cfg, guest)],
                ['OS Type', cfg.ostype || '—'],
                ['Node', guest.node],
                ['Uptime', running && uptime ? formatDuration(uptime) : '—'],
              ].map(([k, v]) => (
                <div key={String(k)} className="p-3.5 rounded-xl bg-[var(--panel-2)] border border-[var(--border)]">
                  <div className="text-[11px] font-mono uppercase text-[var(--text-soft)]">{k}</div>
                  <div className="text-sm font-semibold text-[var(--text)] mt-1">{String(v)}</div>
                </div>
              ))}
            </div>

            {netKeys.length > 0 && (
              <div>
                <h4 className="font-mono text-[11px] uppercase tracking-[0.12em] text-cyan-400 mb-2">
                  Network Interfaces
                </h4>
                <div className="space-y-2">
                  {netKeys.map((k) => (
                    <div key={k} className="p-3 rounded-xl bg-[var(--panel-2)] border border-[var(--border)] text-xs font-mono break-all text-[var(--text-muted)]">
                      <span className="text-[var(--text)] font-semibold mr-2">{k}</span>
                      {String(cfg[k])}
                    </div>
                  ))}
                </div>
              </div>
            )}

            {detail?.config ? (
              <form onSubmit={saveGuestSettings} className="space-y-3 p-4 rounded-xl bg-[var(--panel-2)] border border-[var(--border)]">
                <div className="flex items-center justify-between gap-2">
                  <h4 className="font-mono text-[11px] uppercase tracking-[0.12em] accent-text">
                    Guest settings
                  </h4>
                  <label className="inline-flex items-center gap-2 text-xs text-[var(--text)] cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={editOnboot}
                      onChange={(e) => setEditOnboot(e.target.checked)}
                      className="rounded accent-[var(--accent)]"
                    />
                    Start at boot
                  </label>
                </div>
                <Field label="Tags" hint="Separate with semicolons, commas, or spaces (letters, numbers, ., _, -).">
                  <input
                    className="nexus-input !text-xs font-mono"
                    placeholder="homelab;production;docker"
                    value={editTags}
                    onChange={(e) => setEditTags(e.target.value)}
                  />
                </Field>
                <Field label="Notes / description">
                  <textarea
                    className="nexus-input min-h-[76px] text-xs"
                    placeholder="Add notes about what runs on this guest…"
                    maxLength={1000}
                    value={editDesc}
                    onChange={(e) => setEditDesc(e.target.value)}
                  />
                </Field>
                <Button type="submit" size="sm" variant="primary" disabled={settingsBusy}>
                  {settingsBusy ? 'Saving…' : 'Save settings'}
                </Button>
              </form>
            ) : (
              // An empty form here would wipe the real notes and tags when saved.
              <p className="text-xs text-[var(--text-muted)]">
                Settings can't be edited because they could not be loaded. {detail?.errors?.config}
              </p>
            )}
          </div>
        ) : tab === 'perf' ? (
          <div className="space-y-4">
            <div className="flex items-center gap-1.5">
              {['hour', 'day', 'week', 'month', 'year'].map((tf) => (
                <button
                  key={tf}
                  type="button"
                  onClick={() => setRrdTf(tf)}
                  className={cn(
                    'px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer border',
                    rrdTf === tf
                      ? 'bg-cyan-400 text-slate-950 border-cyan-300 font-semibold'
                      : 'border-[var(--border)] text-[var(--text-muted)]'
                  )}
                >
                  {tf === 'hour' ? '1h' : tf === 'day' ? '24h' : tf === 'week' ? '7d' : tf === 'month' ? '30d' : '1y'}
                </button>
              ))}
            </div>
            {!history ? (
              <div className="flex items-center justify-center text-sm text-[var(--text-muted)]" style={{ height: 280 }}>
                Loading history…
              </div>
            ) : history.error ? (
              <EmptyState title="Unable to load history" description={history.error} />
            ) : (
              <CpuMemoryChart samples={history.samples} timeframe={rrdTf} height={280} />
            )}
          </div>
        ) : tab === 'console' ? (
          <div>
            <GuestTerminal
              key={`${guest.node}:${guest.type}:${guest.vmid}`}
              node={guest.node}
              type={guest.type as 'qemu' | 'lxc'}
              vmid={Number(guest.vmid)}
              running={running}
              serialPorts={serialPorts}
            />
            {guest.type === 'qemu' && (
              <QemuVncConsole
                key={`vnc:${guest.node}:${guest.vmid}`}
                node={guest.node}
                vmid={Number(guest.vmid)}
                running={running}
              />
            )}
          </div>
        ) : (
          <div className="space-y-6">
            {drawerTask && (
              <TaskMonitor
                node={drawerTask.node}
                upid={drawerTask.upid}
                title={drawerTask.title}
                onClose={() => setDrawerTask(null)}
                onDone={reloadDetail}
              />
            )}
            <div>
              <h4 className="text-sm font-semibold text-[var(--text)] mb-3 flex items-center gap-2">
                <Camera className="w-4 h-4 text-cyan-400" /> Snapshots{snapshotsError ? '' : ` (${snapshots.length})`}
              </h4>
              {snapshots.length ? (
                <div className="space-y-2 mb-4">
                  {snapshots.map((s) => (
                    <div
                      key={s.name}
                      className="flex items-center justify-between gap-3 p-3 rounded-xl bg-[var(--panel-2)] border border-[var(--border)]"
                    >
                      <div className="min-w-0">
                        <div className="text-sm font-medium text-[var(--text)] truncate">{s.name}</div>
                        <div className="text-xs text-[var(--text-soft)] truncate">
                          {s.description || 'No description'}
                        </div>
                      </div>
                      {snapshotRollbackEnabled && (
                        <Button size="sm" variant="danger" disabled={rollbackBusy !== null} onClick={() => rollback(s.name)}>
                          {rollbackBusy === s.name ? 'Rolling back…' : 'Roll back'}
                        </Button>
                      )}
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-[var(--text-muted)] mb-4">{snapshotsError || 'No snapshots yet.'}</p>
              )}
              <form onSubmit={createSnap} className="grid sm:grid-cols-3 gap-2.5">
                <input
                  className="nexus-input"
                  placeholder="snapshot-name"
                  pattern="[A-Za-z0-9][A-Za-z0-9_-]{0,39}"
                  value={snapName}
                  onChange={(e) => setSnapName(e.target.value)}
                  required
                />
                <input
                  className="nexus-input"
                  placeholder="Optional note"
                  value={snapDesc}
                  onChange={(e) => setSnapDesc(e.target.value)}
                />
                <Button type="submit" variant="primary" disabled={snapBusy}>
                  {snapBusy ? 'Creating…' : 'Create snapshot'}
                </Button>
              </form>
            </div>

            <div className="pt-5 border-t border-[var(--border)]">
              <h4 className="text-sm font-semibold text-[var(--text)] mb-3 flex items-center gap-2">
                <Copy className="w-4 h-4 text-cyan-400" /> Full clone
              </h4>
              <form onSubmit={clone} className="grid sm:grid-cols-3 gap-2.5">
                <input
                  className="nexus-input"
                  type="number"
                  min={100}
                  max={999999999}
                  placeholder="New ID (e.g. 205)"
                  value={cloneId}
                  onChange={(e) => setCloneId(e.target.value)}
                  required
                />
                <input
                  className="nexus-input"
                  placeholder="new-hostname"
                  value={cloneName}
                  onChange={(e) => setCloneName(e.target.value)}
                  required
                />
                <Button type="submit" variant="secondary" disabled={cloneBusy}>
                  {cloneBusy ? 'Cloning…' : 'Clone guest'}
                </Button>
              </form>
            </div>
          </div>
        )}
      </div>
    </Drawer>
  );
}

function CreateGuestDrawer({
  open,
  nodes,
  defaultNode,
  onClose,
  onCreated,
  toast,
  confirm,
}: {
  open: boolean;
  nodes: string[];
  defaultNode: string;
  onClose: () => void;
  onCreated: (taskInfo?: { node: string; upid: string; title: string }) => void;
  toast: (msg: string, tone?: 'success' | 'error' | 'info') => void;
  confirm: (opts: ConfirmOptions) => Promise<string | boolean | null>;
}) {
  const [node, setNode] = useState(''); // empty until someone picks one
  const [catalog, setCatalog] = useState<any>(null);
  const [type, setType] = useState<'qemu' | 'lxc'>('lxc');
  const [vmid, setVmid] = useState('');
  const [name, setName] = useState('');
  const [cores, setCores] = useState('2');
  const [memory, setMemory] = useState('2048');
  const [diskGb, setDiskGb] = useState('16');
  const [storage, setStorage] = useState('');
  const [bridge, setBridge] = useState('');
  const [iso, setIso] = useState('');
  const [template, setTemplate] = useState('');
  const [rootPassword, setRootPassword] = useState('');
  const [sshPublicKeys, setSshPublicKeys] = useState('');
  const [busy, setBusy] = useState(false);

  const activeNode = nodes.includes(node) ? node : defaultNode;
  const requiredContent = type === 'qemu' ? 'images' : 'rootdir';
  const filteredStorages = (catalog?.storages || []).filter((s: any) => {
    if (!s?.content) return true;
    const parts = Array.isArray(s.content)
      ? s.content.map(String)
      : String(s.content).split(',').map((v) => v.trim());
    return parts.includes(requiredContent);
  });

  useEffect(() => {
    if (!open || !activeNode) return;
    let cancelled = false;
    api(`/api/nodes/${encodeURIComponent(activeNode)}/provisioning`)
      .then((res) => {
        if (cancelled) return;
        setCatalog(res);
        setVmid(String(res.nextVmid || ''));
        setBridge(res.bridges?.[0] || '');
        setIso(res.isoVolumes?.[0]?.volid || '');
        setTemplate(res.templates?.[0]?.volid || '');
      })
      .catch((err) => {
        if (!cancelled) toast(err.message, 'error');
      });
    return () => {
      cancelled = true;
    };
  }, [open, activeNode, toast]);

  useEffect(() => {
    if (!filteredStorages.length) {
      setStorage('');
      return;
    }
    if (!filteredStorages.some((s: any) => s.storage === storage)) {
      setStorage(filteredStorages[0].storage || '');
    }
  }, [type, catalog, storage, filteredStorages]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!activeNode) return;
    const ok = await confirm({
      title: `Create ${type.toUpperCase()} "${name.trim()}"?`,
      message: `ID ${vmid} on ${activeNode}\n${cores} CPU · ${memory} MB RAM · ${diskGb} GB disk\nStorage: ${storage} · Bridge: ${bridge}\nCreated stopped by default.`,
      confirmLabel: `Create ${type.toUpperCase()}`,
      tone: 'primary',
    });
    if (!ok) return;
    setBusy(true);
    try {
      const payload: any = {
        type,
        vmid: Number(vmid),
        name: name.trim(),
        cores: Number(cores),
        memory: Number(memory),
        diskGb: Number(diskGb),
        storage,
        bridge,
      };
      if (type === 'qemu') {
        payload.iso = iso;
        payload.ostype = 'l26';
      } else {
        payload.template = template;
        payload.swap = 512;
        if (rootPassword) payload.rootPassword = rootPassword;
        if (sshPublicKeys.trim()) payload.sshPublicKeys = sshPublicKeys.trim();
      }
      const res = await api(`/api/nodes/${encodeURIComponent(activeNode)}/guests`, {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      const createdName = name.trim();
      toast(`Creation task accepted for ${createdName} (${vmid}).`);
      setName('');
      setRootPassword('');
      setSshPublicKeys('');
      onCreated(
        res?.task
          ? { node: activeNode, upid: res.task, title: `Create ${type.toUpperCase()} ${createdName} (${vmid})` }
          : undefined
      );
    } catch (err: any) {
      toast(err.message, 'error');
    } finally {
      setBusy(false);
    }
  }

  return (
    <Drawer
      open={open}
      onClose={onClose}
      eyebrow="Provisioning"
      title="Create VM or LXC container"
      subtitle="Validated against Proxmox inventory; created stopped by default."
      width="max-w-xl"
    >
      <form onSubmit={submit} className="space-y-4">
        <div className="grid grid-cols-2 gap-3">
          <Field label="Node">
            <select className="nexus-input" value={activeNode} onChange={(e) => setNode(e.target.value)}>
              {nodes.map((n) => (
                <option key={n} value={n}>{n}</option>
              ))}
            </select>
          </Field>
          <Field label="Type">
            <select className="nexus-input" value={type} onChange={(e) => setType(e.target.value as 'qemu' | 'lxc')}>
              <option value="lxc">LXC Container</option>
              <option value="qemu">QEMU VM</option>
            </select>
          </Field>
          <Field label="VM / CT ID">
            <input className="nexus-input tabular-nums" type="number" min={100} value={vmid} onChange={(e) => setVmid(e.target.value)} required />
          </Field>
          <Field label="Hostname">
            <input className="nexus-input" placeholder="my-server" value={name} onChange={(e) => setName(e.target.value)} required />
          </Field>
          <Field label="CPU cores">
            <input className="nexus-input tabular-nums" type="number" min={1} max={32} value={cores} onChange={(e) => setCores(e.target.value)} required />
          </Field>
          <Field label="Memory (MB)">
            <input className="nexus-input tabular-nums" type="number" min={type === 'qemu' ? 512 : 128} value={memory} onChange={(e) => setMemory(e.target.value)} required />
          </Field>
          <Field label="Disk (GB)">
            <input className="nexus-input tabular-nums" type="number" min={type === 'qemu' ? 8 : 2} value={diskGb} onChange={(e) => setDiskGb(e.target.value)} required />
          </Field>
          <Field label="Storage">
            <select className="nexus-input" value={storage} onChange={(e) => setStorage(e.target.value)} required>
              {filteredStorages.map((s: any) => (
                <option key={s.storage} value={s.storage}>{s.storage}</option>
              ))}
            </select>
          </Field>
        </div>

        <Field label="Network bridge">
          <select className="nexus-input" value={bridge} onChange={(e) => setBridge(e.target.value)} required>
            {(catalog?.bridges || []).map((b: string) => (
              <option key={b} value={b}>{b}</option>
            ))}
          </select>
        </Field>

        {type === 'qemu' ? (
          <Field label="Installation ISO">
            <select className="nexus-input" value={iso} onChange={(e) => setIso(e.target.value)} required>
              {(catalog?.isoVolumes || []).map((v: any) => (
                <option key={v.volid} value={v.volid}>{v.name || v.volid}</option>
              ))}
            </select>
          </Field>
        ) : (
          <>
            <Field label="Container template">
              <select className="nexus-input" value={template} onChange={(e) => setTemplate(e.target.value)} required>
                {(catalog?.templates || []).map((v: any) => (
                  <option key={v.volid} value={v.volid}>{v.name || v.volid}</option>
                ))}
              </select>
            </Field>
            <p className="text-xs text-[var(--text-muted)]">
              Need another one? <a href="#templates" className="accent-text underline">Find or upload a template</a>
            </p>
            <Field label="Initial root password (12+ chars)" hint="Provide a password or an SSH public key below.">
              <input className="nexus-input" type="password" value={rootPassword} onChange={(e) => setRootPassword(e.target.value)} />
            </Field>
            <Field label="SSH public keys (optional)">
              <textarea className="nexus-input min-h-[76px] font-mono text-xs" value={sshPublicKeys} onChange={(e) => setSshPublicKeys(e.target.value)} />
            </Field>
          </>
        )}

        <Button type="submit" variant="primary" size="lg" disabled={busy} className="w-full">
          {busy ? 'Creating…' : `Create ${type.toUpperCase()}`}
        </Button>
      </form>
    </Drawer>
  );
}
