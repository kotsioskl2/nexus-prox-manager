import React, { useEffect, useState } from 'react';
import {
  Activity,
  Box,
  Cpu,
  Grid2x2,
  HardDrive,
  LayoutDashboard,
  LogOut,
  Menu,
  Moon,
  RefreshCw,
  Search,
  Settings,
  SlidersHorizontal,
  Sun,
  X,
} from 'lucide-react';
import { cn } from '../lib/format';
import { BrandMark } from './LoginView';
import type { StatusResponse, ViewId } from '../types';

const NAV_ITEMS: { id: ViewId; label: string; short: string; icon: React.ComponentType<{ className?: string }>; section: 'main' | 'more' }[] = [
  { id: 'overview', label: 'Overview', short: 'Home', icon: LayoutDashboard, section: 'main' },
  { id: 'compute', label: 'VMs & Containers', short: 'Compute', icon: Cpu, section: 'main' },
  { id: 'docker', label: 'Docker', short: 'Docker', icon: Box, section: 'main' },
  { id: 'storage', label: 'Storage', short: 'Storage', icon: HardDrive, section: 'main' },
  { id: 'activity', label: 'Activity', short: 'Activity', icon: Activity, section: 'main' },
  { id: 'operations', label: 'Operations', short: 'Ops', icon: SlidersHorizontal, section: 'main' },
  { id: 'services', label: 'App Launcher', short: 'Apps', icon: Grid2x2, section: 'more' },
  { id: 'settings', label: 'Settings', short: 'Settings', icon: Settings, section: 'more' },
];

const VIEW_TITLES: Record<ViewId, string> = {
  overview: 'Overview',
  compute: 'VMs & Containers',
  docker: 'Docker',
  storage: 'Storage',
  activity: 'Activity',
  operations: 'Operations',
  services: 'App Launcher',
  settings: 'Settings',
};

export function AppShell({
  view,
  onNavigate,
  status,
  version,
  nodeName,
  nodeOnline,
  connecting = false,
  guestCount,
  dockerCount,
  refreshing,
  refreshIntervalMs,
  onChangeRefreshInterval,
  onRefresh,
  onOpenPalette,
  onLogout,
  theme,
  onToggleTheme,
  children,
}: {
  view: ViewId;
  onNavigate: (view: ViewId) => void;
  status: StatusResponse | null;
  version: string;
  nodeName: string;
  nodeOnline: boolean;
  connecting?: boolean;
  guestCount: number;
  dockerCount: number | null;
  refreshing: boolean;
  refreshIntervalMs: number;
  onChangeRefreshInterval: (ms: number) => void;
  onRefresh: () => void;
  onOpenPalette: () => void;
  onLogout: () => void;
  theme: 'dark' | 'light';
  onToggleTheme: () => void;
  children: React.ReactNode;
}) {
  const [moreOpen, setMoreOpen] = useState(false);

  useEffect(() => {
    if (!moreOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMoreOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [moreOpen]);

  const countFor = (id: ViewId) => {
    if (id === 'compute') return guestCount;
    if (id === 'docker' && dockerCount !== null) return dockerCount;
    return null;
  };

  return (
    <div className="min-h-screen flex bg-transparent">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex flex-col fixed inset-y-0 left-0 w-[252px] border-r border-[var(--border)] bg-[var(--panel)]/95 backdrop-blur-md z-30">
        <div className="flex items-center gap-3 px-5 pt-6 pb-5">
          <BrandMark size={34} />
          <div className="min-w-0">
            <div className="font-bold tracking-[0.2em] text-[15px] text-[var(--text)] leading-none">
              NEXUS
            </div>
            <div className="font-mono text-[10px] tracking-[0.14em] text-[var(--text-soft)] mt-1">
              SERVER MANAGER
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={onOpenPalette}
          className="mx-4 mb-5 flex items-center gap-2.5 px-3 py-2 rounded-xl border border-[var(--border)] bg-[var(--panel-2)] text-[var(--text-muted)] text-xs hover:border-cyan-400/35 hover:text-[var(--text)] transition-colors cursor-pointer"
        >
          <Search className="w-3.5 h-3.5 shrink-0" />
          <span className="flex-1 text-left">Search…</span>
          <kbd className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-slate-500/10 border border-[var(--border)]">
            Ctrl K
          </kbd>
        </button>

        <nav className="flex-1 overflow-y-auto px-3 space-y-6">
          <div>
            <div className="px-3 mb-2 font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--text-soft)]">
              Workspace
            </div>
            <div className="space-y-0.5">
              {NAV_ITEMS.filter((i) => i.section === 'main').map((item) => {
                const Icon = item.icon;
                const active = view === item.id;
                const count = countFor(item.id);
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onNavigate(item.id)}
                    className={cn(
                      'w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-[13.5px] font-medium transition-all cursor-pointer',
                      active
                        ? 'bg-cyan-400/12 text-cyan-300 shadow-[inset_2px_0_0_#22d3ee]'
                        : 'text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-slate-500/[0.08]'
                    )}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="flex-1 text-left truncate">{item.label}</span>
                    {count !== null && (
                      <span className="font-mono text-[11px] px-2 py-0.5 rounded-full bg-slate-500/12 text-[var(--text-muted)]">
                        {count}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          <div>
            <div className="px-3 mb-2 font-mono text-[10px] uppercase tracking-[0.14em] text-[var(--text-soft)]">
              System
            </div>
            <div className="space-y-0.5">
              {NAV_ITEMS.filter((i) => i.section === 'more').map((item) => {
                const Icon = item.icon;
                const active = view === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => onNavigate(item.id)}
                    className={cn(
                      'w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-[13.5px] font-medium transition-all cursor-pointer',
                      active
                        ? 'bg-cyan-400/12 text-cyan-300 shadow-[inset_2px_0_0_#22d3ee]'
                        : 'text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-slate-500/[0.08]'
                    )}
                  >
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="flex-1 text-left truncate">{item.label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </nav>

        <div className="p-3 border-t border-[var(--border)] space-y-2">
          <div className="flex items-center gap-2.5 px-3 py-2.5 rounded-xl bg-[var(--panel-2)] border border-[var(--border)]">
            <span
              className={cn(
                'w-2 h-2 rounded-full shrink-0',
                nodeOnline
                  ? 'bg-emerald-400 shadow-[0_0_0_4px_rgba(52,211,153,0.16)]'
                  : 'bg-amber-400 shadow-[0_0_0_4px_rgba(251,191,36,0.16)]'
              )}
            />
            <div className="min-w-0 flex-1">
              <div className="text-xs font-semibold text-[var(--text)] truncate">{nodeName || 'Proxmox'}</div>
              <div className="text-[11px] text-[var(--text-soft)] truncate">
                {status?.demo ? 'Demo mode' : nodeOnline ? 'Live & online' : connecting ? 'Connecting…' : 'Offline'}
              </div>
            </div>
          </div>
          <div className="flex items-center justify-between px-3 py-1 font-mono text-[11px] text-[var(--text-soft)]">
            <span>NEXUS</span>
            <span>v{version}</span>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex-1 min-w-0 lg:pl-[252px] flex flex-col">
        <header className="sticky top-0 z-20 h-16 px-4 sm:px-6 lg:px-8 border-b border-[var(--border)] bg-[var(--bg)]/80 backdrop-blur-md flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="lg:hidden flex items-center gap-2">
              <BrandMark size={28} />
              <span className="font-bold tracking-[0.16em] text-sm">NEXUS</span>
            </div>
            <div className="hidden lg:flex items-center gap-2 text-sm">
              <span className="text-[var(--text-soft)]">Workspace</span>
              <span className="text-[var(--text-soft)]">/</span>
              <span className="font-semibold text-[var(--text)]">{VIEW_TITLES[view]}</span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onOpenPalette}
              className="lg:hidden p-2 rounded-xl border border-[var(--border)] bg-[var(--panel)] text-[var(--text-muted)] cursor-pointer"
              aria-label="Search"
            >
              <Search className="w-4 h-4" />
            </button>
            <span className="hidden sm:inline-flex items-center gap-2 px-3 py-1.5 rounded-full border border-[var(--border)] bg-[var(--panel)] text-xs text-[var(--text-muted)]">
              <span
                className={cn(
                  'w-2 h-2 rounded-full',
                  status?.demo
                    ? 'bg-amber-400'
                    : nodeOnline
                    ? 'bg-emerald-400'
                    : connecting
                    ? 'bg-amber-400'
                    : 'bg-rose-400'
                )}
              />
              {status?.demo
                ? 'Preview mode'
                : nodeOnline
                ? `Live · ${status?.host || 'Proxmox'}`
                : connecting
                ? 'Connecting…'
                : 'Offline'}
            </span>
            <button
              type="button"
              onClick={onToggleTheme}
              title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
              aria-label="Toggle theme"
              className="w-9 h-9 rounded-xl border border-[var(--border)] bg-[var(--panel)] text-[var(--text-muted)] hover:text-cyan-300 hover:border-cyan-400/35 flex items-center justify-center transition-colors cursor-pointer"
            >
              {theme === 'dark' ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
            <select
              aria-label="Auto-refresh interval"
              title="Auto-refresh interval"
              value={String(refreshIntervalMs)}
              onChange={(e) => onChangeRefreshInterval(Number(e.target.value))}
              className="hidden md:block h-9 px-2.5 rounded-xl border border-[var(--border)] bg-[var(--panel)] text-[var(--text-muted)] text-xs font-mono cursor-pointer hover:border-cyan-400/35 focus:outline-none"
            >
              <option value="5000">5s</option>
              <option value="15000">15s</option>
              <option value="30000">30s</option>
              <option value="0">Paused</option>
            </select>
            <button
              type="button"
              onClick={onRefresh}
              title="Refresh data"
              aria-label="Refresh data"
              className="w-9 h-9 rounded-xl border border-[var(--border)] bg-[var(--panel)] text-[var(--text-muted)] hover:text-cyan-300 hover:border-cyan-400/35 flex items-center justify-center transition-colors cursor-pointer"
            >
              <RefreshCw className={cn('w-4 h-4', refreshing && 'animate-spin text-cyan-300')} />
            </button>
            {!status?.demo && (
              <button
                type="button"
                onClick={onLogout}
                title="Sign out"
                aria-label="Sign out"
                className="w-9 h-9 rounded-xl border border-[var(--border)] bg-[var(--panel)] text-[var(--text-muted)] hover:text-rose-300 hover:border-rose-400/35 flex items-center justify-center transition-colors cursor-pointer"
              >
                <LogOut className="w-4 h-4" />
              </button>
            )}
          </div>
        </header>

        <main className="flex-1 w-full max-w-[1480px] mx-auto px-4 sm:px-6 lg:px-8 pt-6 pb-28 lg:pb-12">
          {children}
        </main>
      </div>

      {/* Mobile Bottom Nav (5 clean thumb targets) */}
      <nav
        aria-label="Mobile navigation"
        className="lg:hidden fixed bottom-0 inset-x-0 z-30 border-t border-[var(--border)] bg-[var(--panel)]/95 backdrop-blur-lg pb-safe"
      >
        <div className="grid grid-cols-5 h-[62px] px-1">
          {(['overview', 'compute', 'docker', 'operations'] as ViewId[]).map((id) => {
            const item = NAV_ITEMS.find((i) => i.id === id)!;
            const Icon = item.icon;
            const active = view === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => {
                  onNavigate(id);
                  setMoreOpen(false);
                }}
                className={cn(
                  'flex flex-col items-center justify-center gap-1 rounded-xl mx-0.5 my-1 text-[11px] font-medium transition-colors cursor-pointer',
                  active ? 'text-cyan-300 bg-cyan-400/10' : 'text-[var(--text-muted)]'
                )}
              >
                <Icon className="w-5 h-5" />
                <span>{item.short}</span>
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => setMoreOpen((v) => !v)}
            className={cn(
              'flex flex-col items-center justify-center gap-1 rounded-xl mx-0.5 my-1 text-[11px] font-medium transition-colors cursor-pointer',
              moreOpen || ['storage', 'activity', 'services', 'settings'].includes(view)
                ? 'text-cyan-300 bg-cyan-400/10'
                : 'text-[var(--text-muted)]'
            )}
          >
            {moreOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
            <span>More</span>
          </button>
        </div>
      </nav>

      {/* Mobile More Sheet */}
      {moreOpen && (
        <div className="lg:hidden fixed inset-0 z-40 flex items-end">
          <div className="fixed inset-0 bg-black/60 backdrop-blur-sm" onClick={() => setMoreOpen(false)} />
          <div
            role="dialog"
            aria-modal="true"
            aria-label="More navigation"
            className="relative z-10 w-full nexus-card rounded-b-none p-4 pb-8 animate-in"
          >
            <div className="w-10 h-1 rounded-full bg-slate-500/35 mx-auto mb-4" />
            <div className="grid grid-cols-2 gap-2.5">
              {(['storage', 'activity', 'services', 'settings'] as ViewId[]).map((id) => {
                const item = NAV_ITEMS.find((i) => i.id === id)!;
                const Icon = item.icon;
                const active = view === id;
                return (
                  <button
                    key={id}
                    type="button"
                    onClick={() => {
                      onNavigate(id);
                      setMoreOpen(false);
                    }}
                    className={cn(
                      'flex items-center gap-3 px-4 py-3.5 rounded-xl border text-sm font-medium cursor-pointer',
                      active
                        ? 'border-cyan-400/40 bg-cyan-400/12 text-cyan-300'
                        : 'border-[var(--border)] bg-[var(--panel-2)] text-[var(--text)]'
                    )}
                  >
                    <Icon className="w-4 h-4" />
                    {item.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
