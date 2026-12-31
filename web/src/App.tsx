import React, { useCallback, useEffect, useRef, useState } from 'react';
import { api, setUnauthorizedHandler } from './lib/api';
import { AppShell } from './components/AppShell';
import { CommandPalette } from './components/CommandPalette';
import { LoginView } from './components/LoginView';
import { ConfirmDialog, ToastStack } from './components/ui';
import { OverviewView } from './views/OverviewView';
import { ComputeView } from './views/ComputeView';
import { DockerView } from './views/DockerView';
import { StorageView } from './views/StorageView';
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
  'activity',
  'operations',
  'services',
  'settings',
];

function initialView(): ViewId {
  const hash = window.location.hash.replace('#', '') as ViewId;
  return VALID_VIEWS.includes(hash) ? hash : 'overview';
}

export default function App() {
  const [authNeeded, setAuthNeeded] = useState(false);
  const [booted, setBooted] = useState(false);
  const [version, setVersion] = useState('2.14.0');
  const [status, setStatus] = useState<StatusResponse | null>(null);
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [automation, setAutomation] = useState<AutomationResponse | null>(null);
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

  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    try {
      return localStorage.getItem('nexus_theme') === 'light' ? 'light' : 'dark';
    } catch {
      return 'dark';
    }
  });

  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const [confirmOptions, setConfirmOptions] = useState<ConfirmOptions | null>(null);
  const confirmResolver = useRef<((val: string | boolean | null) => void) | null>(null);

  useEffect(() => {
    document.documentElement.classList.toggle('light', theme === 'light');
    document.documentElement.classList.toggle('dark', theme !== 'light');
    try {
      localStorage.setItem('nexus_theme', theme);
    } catch {
      // ignore
    }
  }, [theme]);

  const toast = useCallback((message: string, tone: 'success' | 'error' | 'info' = 'success') => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    setToasts((prev) => [...prev.slice(-3), { id, message, tone }]);
    window.setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3800);
  }, []);

  const confirm = useCallback((options: ConfirmOptions): Promise<string | boolean | null> => {
    return new Promise((resolve) => {
      confirmResolver.current = resolve;
      setConfirmOptions(options);
    });
  }, []);

  const handleConfirmClose = useCallback((result: string | boolean | null) => {
    setConfirmOptions(null);
    confirmResolver.current?.(result);
    confirmResolver.current = null;
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setAuthNeeded(true);
      setBooted(true);
    });
    return () => setUnauthorizedHandler(null);
  }, []);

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

  const refreshData = useCallback(async (quiet = false) => {
    setRefreshing(true);
    try {
      const data = await api<OverviewResponse>('/api/overview');
      setOverview(data);
      setLastUpdated(Date.now());
    } catch (err: any) {
      if (!quiet) toast(err.message, 'error');
    } finally {
      setRefreshing(false);
    }
  }, [toast]);

  const boot = useCallback(async () => {
    try {
      const health = await api<HealthResponse>('/api/health');
      if (health?.version) setVersion(health.version);
      const st = await api<StatusResponse>('/api/status');
      setStatus(st);
      setAuthNeeded(false);
      await refreshData(true);
      loadAutomation();
      loadBookmarks();
      if (st.dockerConfigured) {
        api<any>('/api/docker/containers')
          .then((r) => {
            const list = Array.isArray(r?.containers) ? r.containers : [];
            setDockerContainers(list);
            setDockerCount(list.length);
          })
          .catch(() => {});
      }
    } catch {
      // 401 handler sets authNeeded=true
    } finally {
      setBooted(true);
    }
  }, [refreshData, loadAutomation, loadBookmarks]);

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

  async function logout() {
    try {
      await api('/api/auth/logout', { method: 'POST', body: '{}' });
      setStatus(null);
      setOverview(null);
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
  const guestCount = (overview?.resources || []).filter((r) => r.type === 'qemu' || r.type === 'lxc').length;

  return (
    <>
      <AppShell
        view={view}
        onNavigate={navigate}
        status={status}
        version={version}
        nodeName={primaryNode?.node || status?.host || 'Proxmox'}
        nodeOnline={Boolean(status?.demo || nodeOnline)}
        guestCount={guestCount}
        dockerCount={dockerCount}
        refreshing={refreshing}
        refreshIntervalMs={refreshIntervalMs}
        onChangeRefreshInterval={changeRefreshInterval}
        onRefresh={() => {
          refreshData(false);
          loadAutomation();
        }}
        onOpenPalette={() => setPaletteOpen(true)}
        onLogout={logout}
        theme={theme}
        onToggleTheme={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}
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
        onRefresh={() => refreshData(false)}
      />

      <ConfirmDialog options={confirmOptions} onClose={handleConfirmClose} />
      <ToastStack toasts={toasts} onDismiss={(id) => setToasts((p) => p.filter((t) => t.id !== id))} />
    </>
  );
}
