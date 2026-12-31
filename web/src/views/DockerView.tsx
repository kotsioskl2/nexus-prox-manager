import React, { useEffect, useState } from 'react';
import {
  Box,
  Download,
  FileText,
  Layers,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  Settings2,
  ShieldAlert,
  Square,
  Wrench,
} from 'lucide-react';
import { api } from '../lib/api';
import { cn, formatBytes, formatDateTime } from '../lib/format';
import { Badge, Button, Card, CardHeader, Drawer, EmptyState, Field, SubTabs } from '../components/ui';
import type { ComposeProject, ConfirmOptions, DockerContainer, DockerStatus, DockerTab } from '../types';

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
  const [query, setQuery] = useState('');
  const [inspectTarget, setInspectTarget] = useState<{ container: DockerContainer; mode: 'logs' | 'config' } | null>(null);

  async function loadAll() {
    setLoading(true);
    try {
      const [st, cont] = await Promise.all([
        api<DockerStatus>('/api/docker/status').catch((e) => ({ available: false, message: e.message })),
        api<any>('/api/docker/containers').catch(() => ({ containers: [] })),
      ]);
      setStatus(st);
      const list: DockerContainer[] = Array.isArray(cont?.containers) ? cont.containers : Array.isArray(cont) ? cont : [];
      setContainers(list);
      onContainersCount(st?.available ? list.length : null);

      if (st?.available) {
        const [imgRes, projRes, histRes, maintRes] = await Promise.all([
          api<any>('/api/docker/images').catch(() => ({ images: [] })),
          api<any>('/api/docker/compose/projects').catch(() => ({ projects: [] })),
          api<any>('/api/docker/compose/history').catch(() => ({ history: [] })),
          api<any>('/api/docker/maintenance').catch(() => null),
        ]);
        setImages(imgRes?.images || []);
        setProjects(projRes?.projects || []);
        setHistory(histRes?.history || histRes?.entries || []);
        setMaintenance(maintRes);
      }
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadAll();
  }, []);

  async function containerAction(c: DockerContainer, action: 'start' | 'stop' | 'restart') {
    const label = action[0].toUpperCase() + action.slice(1);
    const ok = await confirm({
      title: `${label} container "${c.name}"?`,
      message: `Send Docker ${action} request for ${c.name}.`,
      confirmLabel: label,
      tone: action === 'start' ? 'primary' : action === 'restart' ? 'amber' : 'danger',
    });
    if (!ok) return;
    try {
      await api(`/api/docker/containers/${encodeURIComponent(c.id)}/${action}`, { method: 'POST', body: '{}' });
      toast(`${label} sent for ${c.name}.`);
      loadAll();
    } catch (err: any) {
      toast(err.message, 'error');
    }
  }

  async function composeAction(project: ComposeProject, action: 'up' | 'down' | 'pull' | 'update') {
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
    try {
      await api(`/api/docker/compose/projects/${encodeURIComponent(project.name)}/${action}`, {
        method: 'POST',
        body: JSON.stringify({ confirmation }),
      });
      toast(`Compose ${action} completed for ${project.name}.`);
      loadAll();
    } catch (err: any) {
      toast(err.message, 'error');
    }
  }

  async function checkUpdates() {
    setUpdatesLoading(true);
    try {
      const res = await api('/api/docker/image-updates');
      setUpdates(res);
      toast('Registry digest comparison completed.');
    } catch (err: any) {
      toast(err.message, 'error');
    } finally {
      setUpdatesLoading(false);
    }
  }

  const runningCount = containers.filter((c) => c.state === 'running').length;
  const stoppedCount = containers.length - runningCount;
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
        <Button variant="secondary" size="sm" onClick={loadAll} disabled={loading}>
          <RefreshCw className={cn('w-3.5 h-3.5', loading && 'animate-spin')} /> Refresh
        </Button>
      </div>

      {!status?.available && status !== null && (
        <div className="nexus-card p-5 border-amber-400/30 bg-amber-400/[0.06] flex items-start gap-3">
          <ShieldAlert className="w-5 h-5 text-amber-300 shrink-0 mt-0.5" />
          <div className="text-sm">
            <strong className="text-amber-200 block">Docker socket is not connected</strong>
            <p className="text-xs text-[var(--text-muted)] mt-1 leading-relaxed">
              {status.message || 'Docker integration is optional and disabled by default.'} To enable it on your Docker LXC, run{' '}
              <code className="font-mono text-cyan-300 bg-white/5 px-1.5 py-0.5 rounded">./run.sh docker</code>.
            </p>
          </div>
        </div>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {[
          ['Containers', status?.available ? containers.length : '—', 'Discovered'],
          ['Running', status?.available ? runningCount : '—', 'Active'],
          ['Stopped', status?.available ? stoppedCount : '—', 'Inactive'],
          ['Compose Stacks', status?.available ? projects.length : '—', 'Managed'],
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
                const up = c.state === 'running';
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
                            up ? 'bg-emerald-400/10 border-emerald-400/25 text-emerald-300' : 'bg-slate-500/10 border-[var(--border)] text-[var(--text-soft)]'
                          )}
                        >
                          <Box className="w-4 h-4" />
                        </div>
                        <div className="min-w-0">
                          <div className="font-semibold text-[var(--text)] truncate">{c.name}</div>
                          <div className="text-[11px] font-mono text-[var(--text-soft)] truncate">{c.image}</div>
                        </div>
                      </div>
                      <Badge tone={up ? 'green' : 'slate'}>{up ? 'Running' : c.state}</Badge>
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

                    <div className="flex flex-wrap gap-2">
                      {up ? (
                        <>
                          <Button size="sm" variant="secondary" onClick={() => containerAction(c, 'restart')}>
                            <RotateCcw className="w-3.5 h-3.5" /> Restart
                          </Button>
                          <Button size="sm" variant="secondary" onClick={() => containerAction(c, 'stop')}>
                            <Square className="w-3.5 h-3.5" /> Stop
                          </Button>
                        </>
                      ) : (
                        <Button size="sm" variant="primary" onClick={() => containerAction(c, 'start')}>
                          <Play className="w-3.5 h-3.5" /> Start
                        </Button>
                      )}
                      <Button size="sm" variant="ghost" onClick={() => setInspectTarget({ container: c, mode: 'logs' })}>
                        <FileText className="w-3.5 h-3.5" /> Logs
                      </Button>
                      <Button size="sm" variant="ghost" onClick={() => setInspectTarget({ container: c, mode: 'config' })}>
                        <Settings2 className="w-3.5 h-3.5" />
                      </Button>
                    </div>
                  </Card>
                );
              })}
            </div>
          ) : (
            <EmptyState
              icon={<Box className="w-7 h-7" />}
              title={status?.available ? 'No containers found' : 'Docker unavailable'}
              description={status?.available ? 'Start a container or Compose stack to see it here.' : 'Enable Docker socket integration with ./run.sh docker.'}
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
                      <Badge tone="cyan">{p.composeFile || 'compose.yaml'}</Badge>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" variant="primary" onClick={() => composeAction(p, 'update')}>Update stack</Button>
                      <Button size="sm" variant="secondary" onClick={() => composeAction(p, 'pull')}>Pull</Button>
                      <Button size="sm" variant="secondary" onClick={() => composeAction(p, 'up')}>Up</Button>
                      <Button size="sm" variant="danger" onClick={() => composeAction(p, 'down')}>Down</Button>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <EmptyState title="No Compose projects" description="No folders with compose.yaml were found in COMPOSE_PROJECTS_ROOT." />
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
                        <span className="text-[var(--text-soft)] ml-2">{formatDateTime(h.finishedAt || h.startedAt)}</span>
                      </div>
                      <Badge tone={h.outcome === 'success' ? 'green' : 'red'}>{h.outcome || 'done'}</Badge>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-xs text-[var(--text-muted)]">No Compose updates recorded yet.</p>
              )}
            </div>
          </Card>

          <Card>
            <CardHeader eyebrow="Local Cache" title="Docker images" description={`${images.length} images cached locally.`} />
            {images.length ? (
              <div className="space-y-2 max-h-[520px] overflow-y-auto pr-1">
                {images.map((img: any) => (
                  <div key={img.id} className="flex items-center justify-between gap-3 p-3 rounded-xl bg-[var(--panel-2)] border border-[var(--border)] text-xs">
                    <div className="min-w-0">
                      <div className="font-mono text-[var(--text)] truncate">
                        {(img.tags && img.tags[0]) || img.id?.slice(0, 19)}
                      </div>
                      <div className="text-[var(--text-soft)] mt-0.5">
                        {img.containers ?? 0} container{img.containers === 1 ? '' : 's'}
                      </div>
                    </div>
                    <Badge tone="slate">{formatBytes(img.size)}</Badge>
                  </div>
                ))}
              </div>
            ) : (
              <EmptyState title="No Docker images" />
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
                    <div className="text-[11px] text-[var(--text-soft)]">Reclaimable</div>
                  </div>
                </div>
                {(maintenance.recommendations || []).map((r: any, i: number) => (
                  <div key={r.code || i} className="flex items-start gap-2.5 p-3 rounded-xl bg-[var(--panel-2)] border border-[var(--border)] text-xs">
                    <Wrench className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                    <div>
                      <div className="font-semibold text-[var(--text)]">{r.title || r.code}</div>
                      <div className="text-[var(--text-muted)] mt-0.5">{r.detail || r.message}</div>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <EmptyState title="Maintenance report unavailable" />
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
            {updates?.items?.length ? (
              <div className="space-y-2 max-h-[420px] overflow-y-auto pr-1">
                {updates.items.map((item: any) => (
                  <div key={item.reference} className="flex items-center justify-between gap-2 p-3 rounded-xl bg-[var(--panel-2)] border border-[var(--border)] text-xs">
                    <span className="font-mono text-[var(--text)] truncate">{item.reference}</span>
                    <Badge
                      tone={
                        item.status === 'up-to-date'
                          ? 'green'
                          : item.status === 'update-available'
                          ? 'amber'
                          : 'slate'
                      }
                    >
                      {item.status}
                    </Badge>
                  </div>
                ))}
              </div>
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
  const [details, setDetails] = useState<any>(null);
  const [memMb, setMemMb] = useState('0');
  const [cpu, setCpu] = useState('0');
  const [policy, setPolicy] = useState('unless-stopped');
  const [retries, setRetries] = useState('0');
  const [confirmation, setConfirmation] = useState('');

  useEffect(() => {
    if (!target) return;
    setMode(target.mode);
    setConfirmation('');
    api(`/api/docker/containers/${encodeURIComponent(target.container.id)}/logs`)
      .then((res) => setLogs(res.logs || ''))
      .catch((err) => setLogs(err.message));
    api(`/api/docker/containers/${encodeURIComponent(target.container.id)}/details`)
      .then((res) => {
        setDetails(res);
        setMemMb(String(res.config?.memoryLimitBytes ? Math.round(res.config.memoryLimitBytes / 1048576) : 0));
        setCpu(String(res.config?.cpuLimit || 0));
        setPolicy(res.config?.restartPolicy || 'unless-stopped');
        setRetries(String(res.config?.maxRestartRetries || 0));
      })
      .catch(() => setDetails(null));
  }, [target]);

  if (!target) return null;
  const expected = `UPDATE ${target.container.name}`;

  async function saveConfig(e: React.FormEvent) {
    e.preventDefault();
    if (!target) return;
    try {
      await api(`/api/docker/containers/${encodeURIComponent(target.container.id)}/configuration`, {
        method: 'POST',
        body: JSON.stringify({
          memoryLimitMb: Number(memMb),
          cpuLimit: Number(cpu),
          restartPolicy: policy,
          maxRestartRetries: policy === 'on-failure' ? Number(retries) : 0,
          confirmation,
        }),
      });
      toast(`Updated configuration for ${target.container.name}.`);
      setConfirmation('');
      onUpdated();
      onClose();
    } catch (err: any) {
      toast(err.message, 'error');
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
          <pre className="p-4 rounded-xl bg-[#070a10] border border-[var(--border-strong)] text-xs font-mono text-slate-300 max-h-[65vh] overflow-auto whitespace-pre-wrap break-words">
            {logs || 'No log output returned.'}
          </pre>
        ) : (
          <form onSubmit={saveConfig} className="space-y-4">
            {details?.stats && (
              <div className="grid grid-cols-2 gap-3 text-xs">
                <div className="p-3 rounded-xl bg-[var(--panel-2)] border border-[var(--border)]">
                  <span className="text-[var(--text-soft)] block">Memory Used</span>
                  <strong className="text-sm text-[var(--text)]">{formatBytes(details.stats.memoryUsage)}</strong>
                </div>
                <div className="p-3 rounded-xl bg-[var(--panel-2)] border border-[var(--border)]">
                  <span className="text-[var(--text-soft)] block">Network RX / TX</span>
                  <strong className="text-sm text-[var(--text)]">
                    {formatBytes(details.stats.networkRx)} / {formatBytes(details.stats.networkTx)}
                  </strong>
                </div>
              </div>
            )}
            <div className="grid grid-cols-2 gap-3">
              <Field label="Memory limit (MB)" hint="0 = unlimited">
                <input className="nexus-input" type="number" min={0} value={memMb} onChange={(e) => setMemMb(e.target.value)} />
              </Field>
              <Field label="CPU limit (cores)" hint="0 = unlimited">
                <input className="nexus-input" type="number" step="0.25" min={0} value={cpu} onChange={(e) => setCpu(e.target.value)} />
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
            <Button type="submit" variant="primary" disabled={confirmation !== expected} className="w-full">
              Apply resource update
            </Button>
          </form>
        )}
      </div>
    </Drawer>
  );
}
