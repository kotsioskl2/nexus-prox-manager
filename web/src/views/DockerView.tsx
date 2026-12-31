import React, { useEffect, useRef, useState } from 'react';
import {
  Box,
  Download,
  FileText,
  Layers,
  Play,
  Radio,
  RefreshCw,
  RotateCcw,
  Search,
  Settings2,
  ShieldAlert,
  Square,
  Wrench,
} from 'lucide-react';
import { api } from '../lib/api';
import { cn, formatBytes, formatClock, formatDateTime } from '../lib/format';
import { Badge, Button, Card, CardHeader, Drawer, EmptyState, Field, SubTabs } from '../components/ui';
import type { ComposeProject, ConfirmOptions, DockerContainer, DockerStatus, DockerTab } from '../types';

/** Same as Docker's own view: paused and restarting (crash-looping) containers are not stopped. */
const ACTIVE_STATES = ['running', 'paused', 'restarting'];

function containerBadge(c: DockerContainer): { tone: 'green' | 'cyan' | 'amber' | 'red' | 'slate'; label: string } {
  if (c.state === 'running') {
    if (c.health === 'unhealthy') return { tone: 'red', label: 'Unhealthy' };
    if (c.health === 'starting') return { tone: 'cyan', label: 'Starting' };
    return { tone: 'green', label: 'Running' };
  }
  if (c.state === 'restarting') return { tone: 'red', label: c.status || 'Restarting' };
  if (c.state === 'paused') return { tone: 'amber', label: 'Paused' };
  if (c.state === 'dead') return { tone: 'red', label: 'Dead' };
  // 130, 137 and 143 are what a normal "docker stop" leaves behind; any other non-zero code is the app failing.
  const exitCode = Number(c.status?.match(/^Exited \((\d+)\)/)?.[1] ?? 0);
  return { tone: [0, 130, 137, 143].includes(exitCode) ? 'slate' : 'red', label: c.status || c.state };
}

/** Docker reads 0 as "leave it as it is", so a limit that is already set can be changed but not taken off. */
const limitHint = (current?: number) => (current ? 'Docker can change this limit, but not remove it' : '0 = no limit');

/** null = loaded fine; otherwise why that list is missing. */
type DetailErrors = Record<'images' | 'projects' | 'history' | 'maintenance', string | null>;

export function DockerView({
  onContainersCount,
  toast,
  confirm,
}: {
  onContainersCount: (count: number | null) => void;
  toast: (msg: string, tone?: 'success' | 'error' | 'info') => void;
  confirm: (opts: ConfirmOptions) => Promise<string | boolean | null>;
}) {
  const [tab, setTab] = useState<DockerTab>('containers');
  const [status, setStatus] = useState<DockerStatus | null>(null);
  const [containers, setContainers] = useState<DockerContainer[]>([]);
  const [images, setImages] = useState<any[]>([]);
  const [projects, setProjects] = useState<ComposeProject[]>([]);
  const [history, setHistory] = useState<any[]>([]);
  const [maintenance, setMaintenance] = useState<any>(null);
  const [updates, setUpdates] = useState<any>(null);
  const [loading, setLoading] = useState(false);
  const [updatesLoading, setUpdatesLoading] = useState(false);
  const [containersError, setContainersError] = useState('');
  // null until the first answer: "not loaded yet" and "failed" must not read as "none".
  const [detailErrors, setDetailErrors] = useState<DetailErrors | null>(null);
  const [composeConfigured, setComposeConfigured] = useState(true);
  const [loadedAt, setLoadedAt] = useState<number | null>(null);
  const [containerBusy, setContainerBusy] = useState<string | null>(null);
  // The container Docker was still working on when NEXUS stopped waiting; gone with the next reload.
  const [unfinished, setUnfinished] = useState<{ id: string; text: string } | null>(null);
  const [composeBusy, setComposeBusy] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [inspectTarget, setInspectTarget] = useState<{ container: DockerContainer; mode: 'logs' | 'config' } | null>(null);

  async function loadAll() {
    setLoading(true);
    setContainersError('');
    setUnfinished(null);
    try {
      const [st, contResult] = await Promise.all([
        api<DockerStatus>('/api/docker/status').catch((e) => ({ available: false, failed: true, message: e.message })),
        api<any>('/api/docker/containers')
          .then((r) => ({ ok: true as const, data: r }))
          .catch((e) => ({ ok: false as const, error: e.message })),
      ]);
      setStatus(st);
      if (contResult.ok) {
        const cont = contResult.data;
        const list: DockerContainer[] = Array.isArray(cont?.containers) ? cont.containers : Array.isArray(cont) ? cont : [];
        setContainers(list);
        onContainersCount(st?.available ? list.length : null);
      } else {
        setContainers([]);
        setContainersError(contResult.error || 'Failed to load Docker containers.');
        onContainersCount(null);
      }

      setLoadedAt(Date.now());

      const read = (path: string): Promise<{ data: any; error: string | null }> =>
        st?.available
          ? api<any>(path)
              .then((data) => ({ data, error: null }))
              .catch((e) => ({ data: null, error: e.message || 'Request failed.' }))
          : Promise.resolve({ data: null, error: st?.message || 'Docker is not available.' });
      const [imgRes, projRes, histRes, maintRes] = await Promise.all([
        read('/api/docker/images'),
        read('/api/docker/compose/projects'),
        read('/api/docker/compose/history'),
        read('/api/docker/maintenance'),
      ]);
      setImages(imgRes.data?.images || []);
      setProjects(projRes.data?.projects || []);
      setComposeConfigured(projRes.data?.configured !== false);
      setHistory(histRes.data?.history || histRes.data?.entries || []);
      setMaintenance(maintRes.data);
      setDetailErrors({ images: imgRes.error, projects: projRes.error, history: histRes.error, maintenance: maintRes.error });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadAll();
  }, []);

  async function containerAction(c: DockerContainer, action: 'start' | 'stop' | 'restart') {
    if (containerBusy) return;
    const label = action[0].toUpperCase() + action.slice(1);
    const ok = await confirm({
      title: `${label} container "${c.name}"?`,
      message: `Send Docker ${action} request for ${c.name}.`,
      confirmLabel: label,
      tone: action === 'start' ? 'primary' : action === 'restart' ? 'amber' : 'danger',
    });
    if (!ok) return;
    setContainerBusy(c.id);
    let pending = false;
    try {
      const res = await api(`/api/docker/containers/${encodeURIComponent(c.id)}/${action}`, { method: 'POST', body: '{}' });
      pending = Boolean(res.pending);
      toast(`${label} sent for ${c.name}.`);
    } catch (err: any) {
      toast(err.message, 'error');
    } finally {
      setContainerBusy(null);
    }
    loadAll();
    if (pending) {
      const doing = { start: 'starting', stop: 'stopping', restart: 'restarting' }[action];
      setUnfinished({ id: c.id, text: `Docker is still ${doing} this container. Press Refresh to check again.` });
    }
  }

  async function composeAction(project: ComposeProject, action: 'up' | 'down' | 'pull' | 'update') {
    if (composeBusy) return;
    let confirmation = '';
    if (action === 'down') {
      const phrase = `DOWN ${project.name}`;
      const res = await confirm({
        title: `Stop stack "${project.name}"?`,
        message: 'Stops and removes project containers and default network. Named volumes and bind mounts are kept.',
        confirmLabel: 'Stop stack',
        tone: 'danger',
        expectedText: phrase,
      });
      if (res !== phrase) return;
      confirmation = phrase;
    } else {
      const ok = await confirm({
        title: `Run "${action}" on "${project.name}"?`,
        message:
          action === 'update'
            ? 'Validates Compose file, pulls images, and recreates changed services without removing volumes.'
            : `Executes docker compose ${action} for ${project.name}.`,
        confirmLabel: action === 'update' ? 'Update stack' : action[0].toUpperCase() + action.slice(1),
        tone: 'primary',
      });
      if (!ok) return;
    }
    setComposeBusy(`${project.name}:${action}`);
    try {
      const res = await api<any>(`/api/docker/compose/projects/${encodeURIComponent(project.name)}/${action}`, {
        method: 'POST',
        body: JSON.stringify({ confirmation }),
      });
      toast(`Compose ${action} completed for ${project.name}.`);
      if (res?.historyWarning) toast(res.historyWarning, 'error');
      // The images may have changed, so an earlier registry comparison no longer holds.
      if (action === 'update' || action === 'pull') setUpdates(null);
      loadAll();
    } catch (err: any) {
      toast(err.message, 'error');
    } finally {
      setComposeBusy(null);
    }
  }

  async function checkUpdates() {
    setUpdatesLoading(true);
    try {
      const res = await api<any>('/api/docker/image-updates');
      setUpdates(res);
      const unresolved = Number(res?.summary?.unresolved || 0);
      if (unresolved) toast(`${unresolved} of ${res.summary.checked} image tags could not be compared.`, 'info');
      else toast('Registry digest comparison completed.');
    } catch (err: any) {
      toast(err.message, 'error');
    } finally {
      setUpdatesLoading(false);
    }
  }

  const runningCount = containers.filter((c) => c.state === 'running').length;
  const stoppedCount = containers.filter((c) => !ACTIVE_STATES.includes(c.state)).length;
  const otherCount = containers.length - runningCount - stoppedCount;
  const countsKnown = Boolean(status?.available && !containersError);

  /** Shown when a list is empty; only says "none" once Docker really answered. */
  function emptyList(key: keyof DetailErrors, what: string, title: string, description?: string) {
    if (!detailErrors) return <EmptyState title={`Loading ${what}…`} />;
    const error = detailErrors[key];
    if (error) {
      return <EmptyState icon={<ShieldAlert className="w-7 h-7 text-rose-400" />} title={`Unable to load ${what}`} description={error} />;
    }
    return <EmptyState title={title} description={description} />;
  }
  const filtered = containers.filter((c) => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return (
      c.name.toLowerCase().includes(q) ||
      c.image.toLowerCase().includes(q) ||
      String(c.composeProject || '').toLowerCase().includes(q)
    );
  });

  return (
    <div className="space-y-6 animate-in">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <div className="font-mono text-[11px] uppercase tracking-[0.14em] text-cyan-400 mb-1">
            Container Operations
          </div>
          <h1 className="text-3xl font-bold tracking-tight">
            Docker<span className="text-cyan-400">.</span>
          </h1>
          <p className="text-sm text-[var(--text-muted)] mt-1">
            Containers, Compose stacks, logs, resource limits and read-only update checks.
          </p>
        </div>
        <div className="flex items-center gap-3">
          {/* This page is not part of the automatic refresh. */}
          {loadedAt && <span className="text-xs text-[var(--text-soft)] tabular-nums">As of {formatClock(loadedAt)}</span>}
          <Button variant="secondary" size="sm" onClick={loadAll} disabled={loading}>
            <RefreshCw className={cn('w-3.5 h-3.5', loading && 'animate-spin')} /> Refresh
          </Button>
        </div>
      </div>

      {status?.failed && (
        <EmptyState
          icon={<ShieldAlert className="w-7 h-7 text-rose-400" />}
          title="Could not load Docker status"
          description={status.message}
          action={<Button size="sm" variant="secondary" onClick={loadAll}>Retry</Button>}
        />
      )}

      {status && !status.available && !status.failed && (
        <div className="nexus-card p-5 border-amber-400/30 bg-amber-400/[0.06] flex items-start gap-3">
          <ShieldAlert className="w-5 h-5 text-amber-300 shrink-0 mt-0.5" />
          <div className="text-sm">
            <strong className="text-amber-200 block">Docker socket is not connected</strong>
            <p className="text-xs text-[var(--text-muted)] mt-1 leading-relaxed">
              {status.message || 'Docker integration is optional and disabled by default.'} To enable it on your Docker LXC, run{' '}
              <code className="font-mono text-cyan-300 bg-slate-500/15 px-1.5 py-0.5 rounded">./run.sh docker</code>.
            </p>
          </div>
        </div>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {[
          ['Containers', countsKnown ? containers.length : '—', countsKnown && otherCount ? `${otherCount} paused or restarting` : 'Discovered'],
          ['Running', countsKnown ? runningCount : '—', 'Active'],
          ['Stopped', countsKnown ? stoppedCount : '—', 'Inactive'],
          ['Compose Stacks', detailErrors && !detailErrors.projects && composeConfigured ? projects.length : '—', 'Managed'],
        ].map(([label, val, hint]) => (
          <Card key={String(label)} className="p-4">
            <div className="font-mono text-[11px] uppercase tracking-wider text-[var(--text-soft)]">{label}</div>
            <div className="text-2xl font-bold tabular-nums text-[var(--text)] mt-1.5">{val}</div>
            <div className="text-xs text-[var(--text-soft)] mt-0.5">{hint}</div>
          </Card>
        ))}
      </div>

      <SubTabs
        value={tab}
        onChange={setTab}
        tabs={[
          { id: 'containers', label: 'Containers', badge: containers.length || undefined },
          { id: 'stacks', label: 'Stacks & Images', badge: projects.length || undefined },
          { id: 'updates', label: 'Updates & Health' },
        ]}
      />

      {tab === 'containers' && (
        <div className="space-y-4">
          <div className="relative max-w-sm">
            <Search className="w-4 h-4 text-[var(--text-soft)] absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search containers or images…"
              className="nexus-input !pl-9 !min-h-[38px]"
            />
          </div>

          {filtered.length ? (
            <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
              {filtered.map((c) => {
                const up = c.state === 'running' || c.state === 'restarting';
                const badge = containerBadge(c);
                const portsText = Array.isArray(c.ports) && c.ports.length
                  ? c.ports
                      .map((p: any) =>
                        typeof p === 'string'
                          ? p
                          : p.display || (p.publicPort ? `${p.publicPort}→${p.privatePort}/${p.type || 'tcp'}` : `${p.privatePort}`)
                      )
                      .slice(0, 3)
                      .join(', ')
                  : 'Internal';
                return (
                  <Card key={c.id} className="flex flex-col gap-3.5 hover:border-cyan-400/35 transition-all">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div
                          className={cn(
                            'w-9 h-9 rounded-xl flex items-center justify-center border shrink-0',
                            badge.tone === 'green' ? 'bg-emerald-400/10 border-emerald-400/25 text-emerald-300' : 'bg-slate-500/10 border-[var(--border)] text-[var(--text-soft)]'
                          )}
                        >
                          <Box className="w-4 h-4" />
                        </div>
                        <div className="min-w-0">
                          <div className="font-semibold text-[var(--text)] truncate">{c.name}</div>
                          <div className="text-[11px] font-mono text-[var(--text-soft)] truncate">{c.image}</div>
                        </div>
                      </div>
                      <Badge tone={badge.tone}>{badge.label}</Badge>
                    </div>

                    <div className="grid grid-cols-2 gap-2 text-xs py-2.5 border-y border-[var(--border)]">
                      <div className="min-w-0">
                        <span className="text-[var(--text-soft)] block text-[11px]">Project</span>
                        <span className="text-[var(--text)] font-medium truncate block">{c.composeProject || 'Standalone'}</span>
                      </div>
                      <div className="min-w-0">
                        <span className="text-[var(--text-soft)] block text-[11px]">Ports</span>
                        <span className="text-[var(--text)] font-mono truncate block text-[11px]">{portsText}</span>
                      </div>
                    </div>

                    {unfinished?.id === c.id && (
                      <p className="text-xs px-3 py-2 rounded-lg border bg-amber-400/10 border-amber-400/30 text-amber-200">{unfinished.text}</p>
                    )}

                    <div className="flex flex-wrap gap-2">
                      {up ? (
                        <>
                          <Button size="sm" variant="secondary" disabled={containerBusy !== null} onClick={() => containerAction(c, 'restart')}>
                            <RotateCcw className="w-3.5 h-3.5" /> Restart
                          </Button>
                          <Button size="sm" variant="secondary" disabled={containerBusy !== null} onClick={() => containerAction(c, 'stop')}>
                            <Square className="w-3.5 h-3.5" /> Stop
                          </Button>
                        </>
                      ) : (
                        <Button size="sm" variant="primary" disabled={containerBusy !== null} onClick={() => containerAction(c, 'start')}>
                          <Play className="w-3.5 h-3.5" /> Start
                        </Button>
                      )}
                      <Button size="sm" variant="ghost" onClick={() => setInspectTarget({ container: c, mode: 'logs' })}>
                        <FileText className="w-3.5 h-3.5" /> Logs
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`Configure ${c.name}`}
                        title="Limits & restart policy"
                        onClick={() => setInspectTarget({ container: c, mode: 'config' })}
                      >
                        <Settings2 className="w-3.5 h-3.5" />
                      </Button>
                    </div>
                  </Card>
                );
              })}
            </div>
          ) : containersError ? (
            <EmptyState
              icon={<ShieldAlert className="w-7 h-7 text-rose-400" />}
              title="Unable to load containers"
              description={containersError}
              action={<Button size="sm" variant="secondary" onClick={loadAll}>Retry</Button>}
            />
          ) : !status ? (
            <EmptyState icon={<Box className="w-7 h-7" />} title="Loading containers…" />
          ) : containers.length ? (
            <EmptyState icon={<Search className="w-7 h-7" />} title="No match" description={`None of the ${containers.length} containers match “${query.trim()}”.`} />
          ) : (
            <EmptyState
              icon={<Box className="w-7 h-7" />}
              title={status.available || status.failed ? 'No containers found' : 'Docker unavailable'}
              description={status.available || status.failed ? 'Start a container or Compose stack to see it here.' : 'Enable Docker socket integration with ./run.sh docker.'}
            />
          )}
        </div>
      )}

      {tab === 'stacks' && (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
          <Card>
            <CardHeader eyebrow="Stack Control" title="Compose projects" description="Place each stack under /opt/compose-projects/<name>/compose.yaml." />
            {projects.length ? (
              <div className="space-y-3">
                {projects.map((p) => (
                  <div key={p.name} className="p-3.5 rounded-xl bg-[var(--panel-2)] border border-[var(--border)] space-y-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <Layers className="w-4 h-4 text-cyan-400 shrink-0" />
                        <strong className="text-sm text-[var(--text)] truncate">{p.name}</strong>
                      </div>
                      <Badge tone="cyan">{p.fileName || p.composeFile || 'compose.yaml'}</Badge>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" variant="primary" disabled={composeBusy !== null} onClick={() => composeAction(p, 'update')}>
                        {composeBusy === `${p.name}:update` ? 'Updating…' : 'Update stack'}
                      </Button>
                      <Button size="sm" variant="secondary" disabled={composeBusy !== null} onClick={() => composeAction(p, 'pull')}>
                        {composeBusy === `${p.name}:pull` ? 'Pulling…' : 'Pull'}
                      </Button>
                      <Button size="sm" variant="secondary" disabled={composeBusy !== null} onClick={() => composeAction(p, 'up')}>
                        {composeBusy === `${p.name}:up` ? 'Starting…' : 'Up'}
                      </Button>
                      <Button size="sm" variant="danger" disabled={composeBusy !== null} onClick={() => composeAction(p, 'down')}>
                        {composeBusy === `${p.name}:down` ? 'Stopping…' : 'Down'}
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            ) : composeConfigured ? (
              emptyList('projects', 'Compose projects', 'No Compose projects', 'No folders with compose.yaml were found in COMPOSE_PROJECTS_ROOT.')
            ) : (
              emptyList('projects', 'Compose projects', 'Compose projects are not configured', 'Set COMPOSE_PROJECTS_ROOT and mount that folder into NEXUS to see your stacks.')
            )}

            <div className="mt-5 pt-4 border-t border-[var(--border)]">
              <div className="font-mono text-[11px] uppercase tracking-wider text-[var(--text-soft)] mb-2">
                Recent Update History
              </div>
              {history.length ? (
                <div className="space-y-2">
                  {history.slice(0, 8).map((h: any, i: number) => (
                    <div key={h.id || i} className="flex items-center justify-between text-xs p-2.5 rounded-lg bg-[var(--panel-2)] border border-[var(--border)]">
                      <div>
                        <span className="font-medium text-[var(--text)]">{h.project || h.name}</span>
                        <span className="text-[var(--text-soft)] ml-2">{formatDateTime(h.completedAt || h.startedAt)}</span>
                      </div>
                      <Badge tone={h.outcome === 'success' ? 'green' : 'red'}>{h.outcome || 'done'}</Badge>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-[var(--text-muted)]">
                  {!detailErrors
                    ? 'Loading update history…'
                    : detailErrors.history
                    ? `Unable to load update history: ${detailErrors.history}`
                    : 'No Compose updates recorded yet.'}
                </p>
              )}
            </div>
          </Card>

          <Card>
            <CardHeader
              eyebrow="Local Cache"
              title="Docker images"
              description={detailErrors && !detailErrors.images ? `${images.length} images cached locally.` : undefined}
            />
            {images.length ? (
              <div className="space-y-2 max-h-[520px] overflow-y-auto pr-1">
                {images.map((img: any) => (
                  <div key={img.id} className="flex items-center justify-between gap-3 p-3 rounded-xl bg-[var(--panel-2)] border border-[var(--border)] text-xs">
                    <div className="min-w-0">
                      <div className="font-mono text-[var(--text)] truncate">
                        {(img.tags && img.tags[0]) || img.id?.slice(0, 19)}
                      </div>
                      <div className="text-[var(--text-soft)] mt-0.5">
                        {img.containers === null || img.containers === undefined
                          ? 'Usage unknown'
                          : `${img.containers} container${img.containers === 1 ? '' : 's'}`}
                      </div>
                    </div>
                    <Badge tone="slate">{formatBytes(img.size)}</Badge>
                  </div>
                ))}
              </div>
            ) : (
              emptyList('images', 'Docker images', 'No Docker images')
            )}
          </Card>
        </div>
      )}

      {tab === 'updates' && (
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
          <Card>
            <CardHeader eyebrow="Read-only Housekeeping" title="Maintenance centre" description="Recommendations only — NEXUS never prunes automatically." />
            {maintenance?.summary ? (
              <div className="space-y-4">
                <div className="grid grid-cols-3 gap-2.5 text-center">
                  <div className="p-3 rounded-xl bg-[var(--panel-2)] border border-[var(--border)]">
                    <div className="text-xl font-bold text-[var(--text)]">{maintenance.summary.unusedImageCount ?? 0}</div>
                    <div className="text-[11px] text-[var(--text-soft)]">Unused images</div>
                  </div>
                  <div className="p-3 rounded-xl bg-[var(--panel-2)] border border-[var(--border)]">
                    <div className="text-xl font-bold text-[var(--text)]">{maintenance.summary.stoppedContainerCount ?? 0}</div>
                    <div className="text-[11px] text-[var(--text-soft)]">Stopped</div>
                  </div>
                  <div className="p-3 rounded-xl bg-[var(--panel-2)] border border-[var(--border)]">
                    <div className="text-xl font-bold text-[var(--text)]">{formatBytes(maintenance.summary.unusedImageBytes || 0, 0)}</div>
                    {/* Image sizes include layers shared with images still in use, so this is an upper limit. */}
                    <div className="text-[11px] text-[var(--text-soft)]">Reclaimable at most</div>
                  </div>
                </div>
                {(maintenance.recommendations || []).map((r: any, i: number) => {
                  const titleMap: Record<string, string> = {
                    'stopped-containers': 'Stopped containers',
                    'unused-images': 'Unused images',
                    'dangling-images': 'Dangling images',
                    'unhealthy-containers': 'Unhealthy containers',
                  };
                  const label = r.title || titleMap[r.code] || String(r.code || 'Recommendation').replace(/-/g, ' ');
                  return (
                    <div key={r.code || i} className="flex items-start gap-2.5 p-3 rounded-xl bg-[var(--panel-2)] border border-[var(--border)] text-xs">
                      <Wrench className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                      <div>
                        <div className="font-semibold text-[var(--text)]">{label}</div>
                        <div className="text-[var(--text-muted)] mt-0.5">{r.message || r.detail}</div>
                      </div>
                    </div>
                  );
                })}
              </div>
            ) : (
              emptyList('maintenance', 'the maintenance report', 'Maintenance report unavailable')
            )}
          </Card>

          <Card>
            <CardHeader
              eyebrow="Registry Comparison · Read Only"
              title="Image update check"
              action={
                <Button size="sm" variant="primary" onClick={checkUpdates} disabled={!status?.available || updatesLoading}>
                  <Download className="w-3.5 h-3.5" /> {updatesLoading ? 'Checking…' : 'Check registry'}
                </Button>
              }
            />
            {updates?.summary && (
              <p className="text-xs text-[var(--text-muted)] mb-3">
                Checked {updates.summary.checked} image tag{updates.summary.checked === 1 ? '' : 's'} on {formatDateTime(updates.checkedAt)}.
                {updates.summary.unresolved > 0 && ` ${updates.summary.unresolved} could not be compared.`}
                {updates.summary.skipped > 0 && ` ${updates.summary.skipped} more were not checked.`}
              </p>
            )}
            {updates?.items?.length ? (
              <div className="space-y-2 max-h-[420px] overflow-y-auto pr-1">
                {updates.items.map((item: any) => (
                  <div key={item.reference} className="p-3 rounded-xl bg-[var(--panel-2)] border border-[var(--border)] text-xs space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-[var(--text)] truncate">{item.reference}</span>
                      <Badge
                        tone={
                          item.status === 'up-to-date'
                            ? 'green'
                            : item.status === 'update-available' || item.status === 'review'
                            ? 'amber'
                            : 'slate'
                        }
                      >
                        {item.status}
                      </Badge>
                    </div>
                    {item.message && <div className="text-[var(--text-muted)]">{item.message}</div>}
                  </div>
                ))}
              </div>
            ) : updates ? (
              <EmptyState title="Nothing to compare" description="No local image has a repository tag." />
            ) : (
              <EmptyState title="Not checked yet" description="Compare local image digests against registries without pulling anything." />
            )}
          </Card>
        </div>
      )}

      <DockerInspectorDrawer
        target={inspectTarget}
        onClose={() => setInspectTarget(null)}
        onUpdated={loadAll}
        toast={toast}
      />
    </div>
  );
}

function DockerInspectorDrawer({
  target,
  onClose,
  onUpdated,
  toast,
}: {
  target: { container: DockerContainer; mode: 'logs' | 'config' } | null;
  onClose: () => void;
  onUpdated: () => void;
  toast: (msg: string, tone?: 'success' | 'error' | 'info') => void;
}) {
  const [mode, setMode] = useState<'logs' | 'config'>('logs');
  const [logs, setLogs] = useState('');
  const [logsLoading, setLogsLoading] = useState(false);
  const [streaming, setStreaming] = useState(false);
  const [streamError, setStreamError] = useState('');
  const logRef = useRef<HTMLPreElement | null>(null);
  const esRef = useRef<EventSource | null>(null);
  const [details, setDetails] = useState<any>(null);
  const [detailsError, setDetailsError] = useState('');
  const [memMb, setMemMb] = useState('0');
  const [cpu, setCpu] = useState('0');
  const [policy, setPolicy] = useState('unless-stopped');
  const [retries, setRetries] = useState('0');
  const [confirmation, setConfirmation] = useState('');
  const [saving, setSaving] = useState(false);

  const stopStream = () => {
    esRef.current?.close();
    esRef.current = null;
    setStreaming(false);
  };

  useEffect(() => {
    stopStream();
    setStreamError('');
    if (!target) return;
    let cancelled = false;
    setMode(target.mode);
    setConfirmation('');
    setLogs('');
    setLogsLoading(true);
    setDetails(null);
    setDetailsError('');
    setMemMb('0');
    setCpu('0');
    setPolicy('unless-stopped');
    setRetries('0');
    api(`/api/docker/containers/${encodeURIComponent(target.container.id)}/logs`)
      .then((res) => {
        if (!cancelled) setLogs(res.logs || '');
      })
      .catch((err) => {
        if (!cancelled) setStreamError(err.message);
      })
      .finally(() => {
        if (!cancelled) setLogsLoading(false);
      });
    api(`/api/docker/containers/${encodeURIComponent(target.container.id)}/details`)
      .then((res) => {
        if (cancelled) return;
        setDetails(res);
        setMemMb(String(res.config?.memoryLimitBytes ? Math.round(res.config.memoryLimitBytes / 1048576) : 0));
        setCpu(String(res.config?.cpuLimit || 0));
        setPolicy(res.config?.restartPolicy || 'unless-stopped');
        setRetries(String(res.config?.restartMaximumRetryCount ?? 0));
      })
      .catch((err) => {
        if (!cancelled) setDetailsError(err.message || 'Request failed.');
      });
    return () => {
      cancelled = true;
      stopStream();
    };
  }, [target]);

  useEffect(() => {
    if (streaming && logRef.current) {
      logRef.current.scrollTop = logRef.current.scrollHeight;
    }
  }, [logs, streaming]);

  function toggleStream() {
    if (!target) return;
    if (streaming) {
      stopStream();
      return;
    }
    setStreamError('');
    setLogs('');
    const url = `/api/docker/containers/${encodeURIComponent(target.container.id)}/logs/stream?tail=80`;
    const es = new EventSource(url, { withCredentials: true });
    esRef.current = es;
    setStreaming(true);
    const lines: string[] = [];
    es.addEventListener('log', (evt: MessageEvent) => {
      try {
        const parsed = JSON.parse(evt.data);
        lines.push(String(parsed.line ?? ''));
        if (lines.length > 400) lines.splice(0, lines.length - 400);
        setLogs(lines.join('\n'));
      } catch {
        // ignore malformed frame
      }
    });
    es.addEventListener('stream-error', (evt: MessageEvent) => {
      try {
        const parsed = JSON.parse(evt.data);
        setStreamError(String(parsed.error || 'Log stream error.'));
      } catch {
        setStreamError('Log stream interrupted.');
      }
      stopStream();
    });
    es.addEventListener('done', () => stopStream());
    es.onerror = () => {
      setStreamError('Live stream disconnected.');
      stopStream();
    };
  }

  if (!target) return null;
  const expected = `UPDATE ${target.container.name}`;

  async function saveConfig(e: React.FormEvent) {
    e.preventDefault();
    if (!target || saving) return;
    setSaving(true);
    try {
      const res = await api<any>(`/api/docker/containers/${encodeURIComponent(target.container.id)}/configuration`, {
        method: 'POST',
        body: JSON.stringify({
          containerName: target.container.name,
          memoryLimitMb: Number(memMb),
          cpuLimit: Number(cpu),
          restartPolicy: policy,
          maxRestartRetries: policy === 'on-failure' ? Number(retries) : 0,
          confirmation,
        }),
      });
      // Docker can accept the update and still discard part of it, e.g. a memory limit the kernel does not support.
      if (res?.warnings?.length) toast(`${target.container.name}: ${res.warnings.join(' ')}`, 'error');
      else toast(`Updated configuration for ${target.container.name}.`);
      setConfirmation('');
      onUpdated();
      onClose();
    } catch (err: any) {
      toast(err.message, 'error');
    } finally {
      setSaving(false);
    }
  }

  return (
    <Drawer
      open={Boolean(target)}
      onClose={onClose}
      eyebrow="Docker Container"
      title={target.container.name}
      subtitle={target.container.image}
    >
      <div className="space-y-4">
        <SubTabs
          value={mode}
          onChange={setMode}
          tabs={[
            { id: 'logs', label: 'Recent Logs' },
            { id: 'config', label: 'Limits & Restart Policy' },
          ]}
        />
        {mode === 'logs' ? (
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                {streaming ? (
                  <Badge tone="green">
                    <Radio className="w-3 h-3 animate-pulse" /> Live
                  </Badge>
                ) : (
                  <Badge tone="slate">Snapshot</Badge>
                )}
                {streamError && <span className="text-xs text-rose-300">{streamError}</span>}
              </div>
              <div className="flex items-center gap-2">
                {!streaming && (
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() =>
                      api(`/api/docker/containers/${encodeURIComponent(target.container.id)}/logs`)
                        .then((res) => {
                          setLogs(res.logs || '');
                          setStreamError('');
                        })
                        .catch((err) => toast(err.message, 'error'))
                    }
                  >
                    <RefreshCw className="w-3.5 h-3.5" /> Refresh
                  </Button>
                )}
                <Button size="sm" variant={streaming ? 'danger' : 'primary'} onClick={toggleStream}>
                  <Radio className="w-3.5 h-3.5" /> {streaming ? 'Stop stream' : 'Live stream'}
                </Button>
              </div>
            </div>
            <pre
              ref={logRef}
              className="dark-surface p-4 rounded-xl bg-[#070a10] border border-[var(--border-strong)] text-xs font-mono text-slate-300 max-h-[60vh] overflow-auto whitespace-pre-wrap break-words"
            >
              {logs ||
                (streaming
                  ? 'Waiting for live log lines…'
                  : logsLoading
                  ? 'Loading logs…'
                  : streamError
                  ? 'Logs are not available.'
                  : 'No log output returned.')}
            </pre>
          </div>
        ) : !details ? (
          // Without the current values this form would show made-up limits, and saving would apply them.
          detailsError ? (
            <EmptyState icon={<ShieldAlert className="w-7 h-7 text-rose-400" />} title="Unable to read the current limits" description={detailsError} />
          ) : (
            <EmptyState title="Loading current limits…" />
          )
        ) : (
          <form onSubmit={saveConfig} className="space-y-4">
            {details?.stats && (
              <div className="grid grid-cols-2 gap-3 text-xs">
                <div className="p-3 rounded-xl bg-[var(--panel-2)] border border-[var(--border)]">
                  <span className="text-[var(--text-soft)] block">Memory Used</span>
                  <strong className="text-sm text-[var(--text)]">
                    {details.stats.memoryUsage === null ? 'Not reported' : formatBytes(details.stats.memoryUsage)}
                  </strong>
                </div>
                <div className="p-3 rounded-xl bg-[var(--panel-2)] border border-[var(--border)]">
                  <span className="text-[var(--text-soft)] block">Network RX / TX</span>
                  <strong className="text-sm text-[var(--text)]">
                    {details.stats.networkRx === null
                      ? 'Not reported'
                      : `${formatBytes(details.stats.networkRx)} / ${formatBytes(details.stats.networkTx)}`}
                  </strong>
                </div>
              </div>
            )}
            <div className="grid grid-cols-2 gap-3">
              <Field label="Memory limit (MB)" hint={limitHint(details.config?.memoryLimitBytes)}>
                <input className="nexus-input" type="number" min={0} value={memMb} onChange={(e) => setMemMb(e.target.value)} />
              </Field>
              <Field label="CPU limit (cores)" hint={limitHint(details.config?.cpuLimit)}>
                <input className="nexus-input" type="number" step="0.1" min={0} max={128} value={cpu} onChange={(e) => setCpu(e.target.value)} />
              </Field>
            </div>
            <Field label="Restart policy">
              <select className="nexus-input" value={policy} onChange={(e) => setPolicy(e.target.value)}>
                <option value="no">no</option>
                <option value="always">always</option>
                <option value="unless-stopped">unless-stopped</option>
                <option value="on-failure">on-failure</option>
              </select>
            </Field>
            {policy === 'on-failure' && (
              <Field label="Max restart retries (0–20)">
                <input className="nexus-input" type="number" min={0} max={20} value={retries} onChange={(e) => setRetries(e.target.value)} />
              </Field>
            )}
            <Field label={`Type "${expected}" to confirm`}>
              <input className="nexus-input font-mono" value={confirmation} onChange={(e) => setConfirmation(e.target.value)} placeholder={expected} required />
            </Field>
            <Button type="submit" variant="primary" disabled={confirmation !== expected || saving} className="w-full">
              {saving ? 'Applying…' : 'Apply resource update'}
            </Button>
          </form>
        )}
      </div>
    </Drawer>
  );
}
