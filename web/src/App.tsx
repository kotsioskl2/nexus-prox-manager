import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api, setUnauthorizedHandler } from './lib/api';
import {
  applyTheme,
  loadAccent,
  loadDensity,
  loadSurface,
  type AccentId,
  type DensityMode,
  type SurfaceTheme,
} from './lib/theme';
import { AppShell } from './components/AppShell';
import { CommandPalette } from './components/CommandPalette';
import { LoginView } from './components/LoginView';
import { ConfirmDialog, ToastStack } from './components/ui';
import { OverviewView } from './views/OverviewView';
import { ComputeView } from './views/ComputeView';
import { DockerView } from './views/DockerView';
import { StorageView } from './views/StorageView';
import { PowerView } from './views/PowerView';
import { ActivityView } from './views/ActivityView';
import { OperationsView } from './views/OperationsView';
import { AppsView } from './views/AppsView';
import { SettingsView } from './views/SettingsView';
import type {
  AutomationResponse,
  Bookmark,
  ConfirmOptions,
  DockerContainer,
  HealthResponse,
  OpsTab,
  OverviewResponse,
  ProxmoxResource,
  StatusResponse,
  ToastItem,
  ViewId,
} from './types';

const VALID_VIEWS: ViewId[] = [
  'overview',
  'compute',
  'docker',
  'storage',
  'power',
  'activity',
  'operations',
  'services',
  'settings',
];

function initialView(): ViewId {
  const hash = window.location.hash.replace('#', '') as ViewId;
  return VALID_VIEWS.includes(hash) ? hash : 'overview';
}

class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { hasError: boolean; message: string }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: Error) {
    return { hasError: true, message: error?.message || 'Unexpected UI error.' };
  }

  componentDidCatch(error: Error) {
    console.error('NEXUS UI error:', error);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen flex items-center justify-center p-6 bg-[var(--bg)] text-[var(--text)]">
          <div className="nexus-card p-6 max-w-md w-full space-y-3 border-[var(--border-strong)]">
            <h1 className="text-lg font-semibold">Something went wrong</h1>
            <p className="text-xs text-[var(--text-muted)] break-words">{this.state.message}</p>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="px-4 py-2 rounded-lg accent-btn font-semibold text-sm cursor-pointer"
            >
              Reload NEXUS
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

export default function App() {
  const [authNeeded, setAuthNeeded] = useState(false);
  const [booted, setBooted] = useState(false);
  const [version, setVersion] = useState('2.17.0');
  const [status, setStatus] = useState<StatusResponse | null>(null);
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [automation, setAutomation] = useState<AutomationResponse | null>(null);
  const [updateInfo, setUpdateInfo] = useState<{ updateAvailable?: boolean; latestVersion?: string } | null>(null);
  const [dockerContainers, setDockerContainers] = useState<DockerContainer[]>([]);
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([]);
  const [dockerCount, setDockerCount] = useState<number | null>(null);
  const [lastUpdated, setLastUpdated] = useState<number | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshIntervalMs, setRefreshIntervalMs] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem('nexus_refresh_ms'));
      return [0, 5000, 15000, 30000].includes(saved) && localStorage.getItem('nexus_refresh_ms') !== null
        ? saved
        : 15000;
    } catch {
      return 15000;
    }
  });

  const [view, setView] = useState<ViewId>(initialView);
  const [opsTab, setOpsTab] = useState<OpsTab>('backups');
  const [selectedGuest, setSelectedGuest] = useState<ProxmoxResource | null>(null);
  const [selectedGuestTab, setSelectedGuestTab] = useState<'summary' | 'perf' | 'console' | 'snapshots'>('summary');
  const [paletteOpen, setPaletteOpen] = useState(false);

  const [surface, setSurface] = useState<SurfaceTheme>(loadSurface);
  const [accent, setAccent] = useState<AccentId>(loadAccent);
  const [density, setDensity] = useState<DensityMode>(loadDensity);

  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [confirmOptions, setConfirmOptions] = useState<ConfirmOptions | null>(null);
  const confirmResolver = useRef<((val: string | boolean | null) => void) | null>(null);
  const refreshInFlightRef = useRef(false);
  const dockerConfiguredRef = useRef(false);

  useEffect(() => {
    dockerConfiguredRef.current = Boolean(status?.dockerConfigured);
  }, [status?.dockerConfigured]);

  useEffect(() => {
    applyTheme({ surface, accent, density });
  }, [surface, accent, density]);

  const toast = useCallback((message: string, tone: 'success' | 'error' | 'info' = 'success') => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setToasts((prev) => [...prev.slice(-3), { id, message, tone }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3800);
  }, []);

  const confirm = useCallback((options: ConfirmOptions): Promise<string | boolean | null> => {
    confirmResolver.current?.(null);
    return new Promise((resolve) => {
      confirmResolver.current = resolve;
      setConfirmOptions(options);
    });
  }, []);

  const handleConfirmClose = useCallback((result: string | boolean | null) => {
    setConfirmOptions(null);
    const resolver = confirmResolver.current;
    confirmResolver.current = null;
    resolver?.(result);
  }, []);

  const clearUserState = useCallback(() => {
    confirmResolver.current?.(null);
    confirmResolver.current = null;
    setConfirmOptions(null);
    setStatus(null);
    setOverview(null);
    setAutomation(null);
    setBookmarks([]);
    setDockerContainers([]);
    setDockerCount(null);
    setSelectedGuest(null);
    setLastUpdated(null);
    setToasts([]);
    setPaletteOpen(false);
    dockerConfiguredRef.current = false;
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      clearUserState();
      setAuthNeeded(true);
      setBooted(true);
    });
    return () => setUnauthorizedHandler(null);
  }, [clearUserState]);

  const loadAutomation = useCallback(async () => {
    try {
      const res = await api<AutomationResponse>('/api/automation?hours=24');
      setAutomation(res);
    } catch {
      // optional on first load
    }
  }, []);

  const loadBookmarks = useCallback(async () => {
    try {
      const res = await api<{ bookmarks: Bookmark[] }>('/api/bookmarks');
      setBookmarks(Array.isArray(res?.bookmarks) ? res.bookmarks : []);
    } catch {
      // optional
    }
  }, []);

  const changeRefreshInterval = useCallback((ms: number) => {
    setRefreshIntervalMs(ms);
    try {
      localStorage.setItem('nexus_refresh_ms', String(ms));
    } catch {
      // ignore
    }
    toast(ms === 0 ? 'Auto-refresh paused.' : `Auto-refresh set to ${ms / 1000}s.`, 'info');
  }, [toast]);

  const loadDockerSummary = useCallback(async () => {
    try {
      const r = await api<any>('/api/docker/containers');
      const list = Array.isArray(r?.containers) ? r.containers : [];
      setDockerContainers(list);
      setDockerCount(list.length);
    } catch {
      // optional summary refresh
    }
  }, []);

  const refreshData = useCallback(async (quiet = false) => {
    if (refreshInFlightRef.current) return;
    refreshInFlightRef.current = true;
    setRefreshing(true);
    try {
      const data = await api<OverviewResponse>('/api/overview');
      setOverview(data);
      setLastUpdated(Date.now());
      if (dockerConfiguredRef.current) {
        loadDockerSummary();
      }
    } catch (err: any) {
      if (!quiet) toast(err.message, 'error');
    } finally {
      refreshInFlightRef.current = false;
      setRefreshing(false);
    }
  }, [toast, loadDockerSummary]);

  const boot = useCallback(async () => {
    try {
      const health = await api<HealthResponse>('/api/health');
      if (health?.version) setVersion(health.version);
      const st = await api<StatusResponse>('/api/status');
      setStatus(st);
      dockerConfiguredRef.current = Boolean(st.dockerConfigured);
      setAuthNeeded(false);
      await refreshData(true);
      loadAutomation();
      loadBookmarks();
      api<any>('/api/update-check').then(setUpdateInfo).catch(() => {});
      if (st.dockerConfigured) {
        loadDockerSummary();
      }
    } catch {
      // 401 handler sets authNeeded=true
    } finally {
      setBooted(true);
    }
  }, [refreshData, loadAutomation, loadBookmarks, loadDockerSummary]);

  useEffect(() => {
    boot();
  }, [boot]);

  useEffect(() => {
    if (authNeeded || !status || refreshIntervalMs <= 0) return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') refreshData(true);
    }, refreshIntervalMs);
    return () => window.clearInterval(timer);
  }, [authNeeded, status, refreshData, refreshIntervalMs]);

  useEffect(() => {
    const onHash = () => setView(initialView());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const navigate = useCallback((next: ViewId) => {
    setView(next);
    window.location.hash = next;
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const openOps = useCallback(
    (tab: OpsTab) => {
      setOpsTab(tab);
      navigate('operations');
    },
    [navigate]
  );

  const openGuest = useCallback(
    (guest: ProxmoxResource, tab: 'summary' | 'perf' | 'console' | 'snapshots' = 'summary') => {
      setSelectedGuestTab(tab);
      setSelectedGuest(guest);
      navigate('compute');
    },
    [navigate]
  );

  const refreshStatus = useCallback(async () => {
    try {
      const st = await api<StatusResponse>('/api/status');
      setStatus(st);
    } catch {
      // ignore
    }
  }, []);

  const acknowledgeAlert = useCallback(async (id: string) => {
    try {
      await api(`/api/automation/alerts/${encodeURIComponent(id)}/acknowledge`, { method: 'POST', body: '{}' });
      toast('Alert acknowledged.');
      loadAutomation();
    } catch (err: any) {
      toast(err.message, 'error');
    }
  }, [toast, loadAutomation]);

  async function logout() {
    try {
      await api('/api/auth/logout', { method: 'POST', body: '{}' });
      clearUserState();
      setAuthNeeded(true);
    } catch (err: any) {
      toast(err.message, 'error');
    }
  }

  if (!booted) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[var(--bg)] text-sm text-[var(--text-muted)]">
        Loading NEXUS…
      </div>
    );
  }

  if (authNeeded) {
    return (
      <>
        <LoginView
          version={version}
          onSuccess={() => {
            setAuthNeeded(false);
            boot();
          }}
        />
        <ToastStack toasts={toasts} onDismiss={(id) => setToasts((p) => p.filter((t) => t.id !== id))} />
      </>
    );
  }

  const primaryNode = overview?.nodes?.[0];
  const nodeOnline = Boolean(
    primaryNode && (String(primaryNode.status || '').toLowerCase() === 'online' || primaryNode.details)
  );
  const nodeCpuPct =
    primaryNode?.details?.cpu !== undefined
      ? Math.min(100, Math.max(0, Number(primaryNode.details.cpu) * 100))
      : primaryNode?.cpu !== undefined
      ? Math.min(100, Math.max(0, Number(primaryNode.cpu) * 100))
      : 0;
  const nodeMemUsed = Number(primaryNode?.details?.memory?.used ?? primaryNode?.mem ?? 0);
  const nodeMemTotal = Number(primaryNode?.details?.memory?.total ?? primaryNode?.maxmem ?? 0);
  const nodeMemPct = nodeMemTotal > 0 ? Math.min(100, (nodeMemUsed / nodeMemTotal) * 100) : 0;
  const guestCount = (overview?.resources || []).filter((r) => r.type === 'qemu' || r.type === 'lxc').length;
  const shellAlerts = (automation?.alerts || [])
    .filter((a: any) => !a.resolvedAt && !a.acknowledgedAt)
    .map((a: any) => ({
      id: a.id,
      title: `${String(a.metric || 'Alert').toUpperCase()} high${a.node ? ` on ${a.node}` : ''}`,
      detail: a.message || (a.target ? `${a.target}: ${Math.round(Number(a.value || 0))}% (limit ${a.threshold}%)` : `${Math.round(Number(a.value || 0))}% (limit ${a.threshold}%)`),
      severity: 'warning' as const,
    }));

  return (
    <ErrorBoundary>
      <AppShell
        view={view}
        onNavigate={navigate}
        status={status}
        version={version}
        nodeName={primaryNode?.node || status?.host || 'Proxmox'}
        nodeOnline={Boolean(status?.demo || nodeOnline)}
        connecting={!overview && !status?.demo}
        guestCount={guestCount}
        dockerCount={dockerCount}
        refreshing={refreshing}
        refreshIntervalMs={refreshIntervalMs}
        onChangeRefreshInterval={changeRefreshInterval}
        onRefresh={() => {
          refreshData(false);
          loadAutomation();
          refreshStatus();
        }}
        onOpenPalette={() => setPaletteOpen(true)}
        onLogout={logout}
        surface={surface}
        accent={accent}
        density={density}
        cpuPct={nodeCpuPct}
        memPct={nodeMemPct}
        alerts={shellAlerts}
        updateAvailable={Boolean(updateInfo?.updateAvailable)}
        latestVersion={updateInfo?.latestVersion || ''}
        onAcknowledgeAlert={acknowledgeAlert}
        onChangeSurface={setSurface}
        onChangeAccent={setAccent}
        onChangeDensity={setDensity}
      >
        {view === 'overview' && (
          <OverviewView
            status={status}
            overview={overview}
            automation={automation}
            lastUpdated={lastUpdated}
            onNavigate={navigate}
            onOpenOps={openOps}
            onOpenGuest={openGuest}
          />
        )}
        {view === 'compute' && (
          <ComputeView
            status={status}
            overview={overview}
            selectedGuest={selectedGuest}
            selectedGuestTab={selectedGuestTab}
            onSelectGuest={(guest, tab = 'summary') => {
              setSelectedGuestTab(tab);
              setSelectedGuest(guest);
            }}
            onRefresh={() => refreshData(true)}
            toast={toast}
            confirm={confirm}
          />
        )}
        {view === 'docker' && (
          <DockerView onContainersCount={setDockerCount} toast={toast} confirm={confirm} />
        )}
        {view === 'storage' && <StorageView overview={overview} />}
        {view === 'power' && <PowerView overview={overview} automation={automation} toast={toast} />}
        {view === 'activity' && <ActivityView overview={overview} toast={toast} />}
        {view === 'operations' && (
          <OperationsView
            tab={opsTab}
            onTabChange={setOpsTab}
            status={status}
            overview={overview}
            automation={automation}
            onReloadAutomation={loadAutomation}
            onRefresh={() => {
              refreshData(true);
              loadAutomation();
            }}
            toast={toast}
            confirm={confirm}
          />
        )}
        {view === 'services' && (
          <AppsView
            status={status}
            bookmarks={bookmarks}
            dockerContainers={dockerContainers}
            onReloadBookmarks={loadBookmarks}
            toast={toast}
            confirm={confirm}
          />
        )}
        {view === 'settings' && (
          <SettingsView
            status={status}
            refreshIntervalMs={refreshIntervalMs}
            onChangeRefreshInterval={changeRefreshInterval}
            surface={surface}
            accent={accent}
            density={density}
            onChangeSurface={setSurface}
            onChangeAccent={setAccent}
            onChangeDensity={setDensity}
            onRefreshAll={() => {
              refreshStatus();
              loadBookmarks();
              loadAutomation();
            }}
            confirm={confirm}
            toast={toast}
          />
        )}
      </AppShell>

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        resources={overview?.resources || []}
        dockerContainers={dockerContainers}
        bookmarks={bookmarks}
        onNavigate={navigate}
        onOpenGuest={openGuest}
        onOpenOps={openOps}
        onRefresh={() => {
          refreshData(false);
          loadAutomation();
        }}
      />

      <ConfirmDialog options={confirmOptions} onClose={handleConfirmClose} />
      <ToastStack toasts={toasts} onDismiss={(id) => setToasts((p) => p.filter((t) => t.id !== id))} />
    </ErrorBoundary>
  );
}
