import React, { useEffect, useState } from 'react';
import {
  Activity,
  Bell,
  Box,
  Check,
  Cpu,
  Grid2x2,
  HardDrive,
  LayoutDashboard,
  LogOut,
  Menu,
  PackagePlus,
  Palette,
  RefreshCw,
  Search,
  Settings,
  SlidersHorizontal,
  Unplug,
  X,
  Zap,
} from 'lucide-react';
import { cn, formatPercent } from '../lib/format';
import { ACCENTS, SURFACES, type AccentId, type DensityMode, type SurfaceTheme } from '../lib/theme';
import { BrandMark } from './LoginView';
import { Button } from './ui';
import type { StatusResponse, ViewId } from '../types';

export interface ShellAlert {
  id: string;
  title: string;
  detail?: string;
  severity?: 'warning' | 'critical' | 'info';
}

/** `lost` = the last refresh failed, so anything on screen is old. `paused` = you turned auto-refresh off. */
export type ConnectionState = 'online' | 'paused' | 'connecting' | 'offline' | 'lost';

export const CONNECTION_STYLE: Record<ConnectionState, { label: string; dot: string; ring: string }> = {
  online: { label: 'Online', dot: 'bg-emerald-400', ring: 'shadow-[0_0_0_4px_rgba(52,211,153,0.16)]' },
  paused: { label: 'Refresh paused', dot: 'bg-slate-400', ring: 'shadow-[0_0_0_4px_rgba(148,163,184,0.16)]' },
  connecting: { label: 'Connecting…', dot: 'bg-amber-400', ring: 'shadow-[0_0_0_4px_rgba(251,191,36,0.16)]' },
  offline: { label: 'Offline', dot: 'bg-rose-400', ring: 'shadow-[0_0_0_4px_rgba(251,113,133,0.16)]' },
  lost: { label: 'No live data', dot: 'bg-rose-400', ring: 'shadow-[0_0_0_4px_rgba(251,113,133,0.16)]' },
};

const NAV_ITEMS: { id: ViewId; label: string; short: string; icon: React.ComponentType<{ className?: string }>; section: 'main' | 'more' }[] = [
  { id: 'overview', label: 'Overview', short: 'Home', icon: LayoutDashboard, section: 'main' },
  { id: 'compute', label: 'VMs & Containers', short: 'Compute', icon: Cpu, section: 'main' },
  { id: 'templates', label: 'Templates', short: 'Templates', icon: PackagePlus, section: 'main' },
  { id: 'docker', label: 'Docker', short: 'Docker', icon: Box, section: 'main' },
  { id: 'storage', label: 'Storage', short: 'Storage', icon: HardDrive, section: 'main' },
  { id: 'power', label: 'Power & Cost', short: 'Power', icon: Zap, section: 'main' },
  { id: 'activity', label: 'Activity', short: 'Activity', icon: Activity, section: 'main' },
  { id: 'operations', label: 'Operations', short: 'Ops', icon: SlidersHorizontal, section: 'main' },
  { id: 'services', label: 'App Launcher', short: 'Apps', icon: Grid2x2, section: 'more' },
  { id: 'settings', label: 'Settings', short: 'Settings', icon: Settings, section: 'more' },
];

/** The phone shows these at the bottom and everything else behind "More". */
const BOTTOM_BAR: ViewId[] = ['overview', 'compute', 'docker', 'operations'];
const MORE_VIEWS = NAV_ITEMS.map((item) => item.id).filter((id) => !BOTTOM_BAR.includes(id));

const VIEW_TITLES: Record<ViewId, string> = {
  overview: 'Overview',
  compute: 'VMs & Containers',
  templates: 'Templates',
  docker: 'Docker',
  storage: 'Storage',
  power: 'Power & Cost',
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
  connection,
  connectionProblem,
  guestCount,
  dockerCount,
  refreshing,
  refreshIntervalMs,
  onChangeRefreshInterval,
  onRefresh,
  onOpenPalette,
  onLogout,
  surface,
  accent,
  density,
  cpuPct = null,
  memPct = 0,
  alerts = [],
  alertsNote = '',
  updateAvailable = false,
  latestVersion = '',
  onAcknowledgeAlert,
  onChangeSurface,
  onChangeAccent,
  onChangeDensity,
  children,
}: {
  view: ViewId;
  onNavigate: (view: ViewId) => void;
  status: StatusResponse | null;
  version: string;
  nodeName: string;
  connection: ConnectionState;
  connectionProblem?: { title: string; detail: string } | null;
  guestCount: number | null;
  dockerCount: number | null;
  refreshing: boolean;
  refreshIntervalMs: number;
  onChangeRefreshInterval: (ms: number) => void;
  onRefresh: () => void;
  onOpenPalette: () => void;
  onLogout: () => void;
  surface: SurfaceTheme;
  accent: AccentId;
  density: DensityMode;
  cpuPct?: number | null;
  memPct?: number;
  alerts?: ShellAlert[];
  /** Why the alert list may be incomplete; empty when it is up to date. */
  alertsNote?: string;
  updateAvailable?: boolean;
  latestVersion?: string;
  onAcknowledgeAlert?: (id: string) => void;
  onChangeSurface: (s: SurfaceTheme) => void;
  onChangeAccent: (a: AccentId) => void;
  onChangeDensity: (d: DensityMode) => void;
  children: React.ReactNode;
}) {
  const [moreOpen, setMoreOpen] = useState(false);
  const [paletteMenuOpen, setPaletteMenuOpen] = useState(false);
  const [alertsOpen, setAlertsOpen] = useState(false);

  const badgeCount = alerts.length + (updateAvailable ? 1 : 0);
  const conn = CONNECTION_STYLE[connection];

  useEffect(() => {
    if (!moreOpen && !paletteMenuOpen && !alertsOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMoreOpen(false);
        setPaletteMenuOpen(false);
        setAlertsOpen(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [moreOpen, paletteMenuOpen, alertsOpen]);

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
          className="mx-4 mb-5 flex items-center gap-2.5 px-3 py-2 rounded-xl border border-[var(--border)] bg-[var(--panel-2)] text-[var(--text-muted)] text-xs hover:border-[var(--accent-border)] hover:text-[var(--text)] transition-colors cursor-pointer"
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
                        ? 'accent-nav-active'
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
                        ? 'accent-nav-active'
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
          <div className="px-3 py-2.5 rounded-xl bg-[var(--panel-2)] border border-[var(--border)] space-y-2.5">
            <div className="flex items-center gap-2.5">
              <span className={cn('w-2 h-2 rounded-full shrink-0', conn.dot, conn.ring)} />
              <div className="min-w-0 flex-1">
                <div className="text-xs font-semibold text-[var(--text)] truncate">{nodeName || 'Proxmox'}</div>
                <div className="text-[11px] text-[var(--text-soft)] truncate">
                  {connection !== 'online' ? conn.label : status?.demo ? 'Demo mode' : 'Live & online'}
                </div>
              </div>
            </div>
            {cpuPct !== null && (
              <div
                className={cn(
                  'grid grid-cols-2 gap-2 pt-1.5 border-t border-[var(--border)] font-mono text-[10px] text-[var(--text-soft)] tabular-nums',
                  connection === 'lost' && 'opacity-50'
                )}
              >
                <div>
                  <div className="flex justify-between mb-1"><span>CPU</span><span>{formatPercent(cpuPct)}</span></div>
                  <div className="h-1 rounded-full bg-slate-500/20 overflow-hidden">
                    <div className="h-full accent-bar transition-all duration-500" style={{ width: `${Math.min(100, Math.max(0, cpuPct))}%` }} />
                  </div>
                </div>
                <div>
                  <div className="flex justify-between mb-1"><span>RAM</span><span>{Math.round(memPct)}%</span></div>
                  <div className="h-1 rounded-full bg-slate-500/20 overflow-hidden">
                    <div className="h-full bg-emerald-400 transition-all duration-500" style={{ width: `${Math.min(100, Math.max(0, memPct))}%` }} />
                  </div>
                </div>
              </div>
            )}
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
              <span className={cn('w-2 h-2 rounded-full', connection === 'online' && status?.demo ? 'bg-amber-400' : conn.dot)} />
              {connection !== 'online' ? conn.label : status?.demo ? 'Preview mode' : `Live · ${status?.host || 'Proxmox'}`}
            </span>
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setAlertsOpen((v) => !v);
                  setPaletteMenuOpen(false);
                }}
                title="Alerts & updates"
                aria-label="Alerts and updates"
                className="relative w-9 h-9 rounded-xl border border-[var(--border)] bg-[var(--panel)] text-[var(--text-muted)] hover:text-[var(--accent-text)] hover:border-[var(--accent-border)] flex items-center justify-center transition-colors cursor-pointer"
              >
                <Bell className="w-4 h-4" />
                {badgeCount > 0 && (
                  <span className="absolute -top-1 -right-1 min-w-[17px] h-[17px] px-1 rounded-full bg-amber-400 text-slate-950 font-mono text-[10px] font-bold flex items-center justify-center">
                    {badgeCount > 9 ? '9+' : badgeCount}
                  </span>
                )}
              </button>
              {alertsOpen && (
                <>
                  <div className="fixed inset-0 z-30" onClick={() => setAlertsOpen(false)} />
                  <div
                    role="dialog"
                    aria-label="Alerts and updates"
                    className="absolute right-0 mt-2 w-80 max-w-[calc(100vw-2rem)] nexus-card p-3.5 z-40 shadow-2xl border-[var(--border-strong)] space-y-2.5 animate-in"
                  >
                    <div className="flex items-center justify-between pb-2 border-b border-[var(--border)]">
                      <span className="font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--text-soft)]">
                        Alerts &amp; updates
                      </span>
                      <span className="text-[11px] text-[var(--text-muted)]">
                        {badgeCount ? `${badgeCount} item${badgeCount === 1 ? '' : 's'}` : alertsNote ? '' : 'All calm'}
                      </span>
                    </div>
                    {updateAvailable && (
                      <button
                        type="button"
                        onClick={() => {
                          setAlertsOpen(false);
                          onNavigate('settings');
                        }}
                        className="w-full text-left p-2.5 rounded-xl bg-[var(--accent-soft)] border border-[var(--accent-border)] hover:brightness-105 cursor-pointer"
                      >
                        <div className="text-xs font-semibold text-[var(--text)]">
                          NEXUS v{latestVersion || 'new'} is available
                        </div>
                        <div className="text-[11px] text-[var(--text-muted)] mt-0.5">
                          Open Settings for the 1-line update command.
                        </div>
                      </button>
                    )}
                    {alerts.length > 0 && (
                      <div className="space-y-2 max-h-64 overflow-y-auto">
                        {alerts.slice(0, 8).map((a) => (
                          <div
                            key={a.id}
                            className="p-2.5 rounded-xl bg-[var(--panel-2)] border border-[var(--border)] flex items-start justify-between gap-2"
                          >
                            <div className="min-w-0">
                              <div className="text-xs font-semibold text-[var(--text)] truncate">{a.title}</div>
                              {a.detail && <div className="text-[11px] text-[var(--text-muted)] mt-0.5 break-words">{a.detail}</div>}
                            </div>
                            {onAcknowledgeAlert && (
                              <button
                                type="button"
                                onClick={() => onAcknowledgeAlert(a.id)}
                                title="Acknowledge alert"
                                aria-label={`Acknowledge ${a.title}`}
                                className="shrink-0 w-7 h-7 rounded-lg border border-[var(--border)] text-[var(--text-muted)] hover:text-emerald-400 hover:border-emerald-400/40 flex items-center justify-center cursor-pointer"
                              >
                                <Check className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                    {(alertsNote || badgeCount === 0) && (
                      <div className="py-5 text-center text-xs text-[var(--text-muted)]">
                        {alertsNote || 'Everything looks calm — no active alerts.'}
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setPaletteMenuOpen((v) => !v);
                  setAlertsOpen(false);
                }}
                title="Colors & appearance"
                aria-label="Colors and appearance"
                className="w-9 h-9 rounded-xl border border-[var(--border)] bg-[var(--panel)] text-[var(--text-muted)] hover:text-[var(--accent-text)] hover:border-[var(--accent-border)] flex items-center justify-center transition-colors cursor-pointer"
              >
                <Palette className="w-4 h-4" />
              </button>
              {paletteMenuOpen && (
                <>
                  <div className="fixed inset-0 z-30" onClick={() => setPaletteMenuOpen(false)} />
                  <div
                    role="dialog"
                    aria-label="Theme and colors"
                    className="absolute right-0 mt-2 w-64 nexus-card p-3.5 z-40 shadow-2xl border-[var(--border-strong)] space-y-3 animate-in"
                  >
                    <div>
                      <div className="font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--text-soft)] mb-2">
                        Surface
                      </div>
                      <div className="grid grid-cols-3 gap-1.5">
                        {SURFACES.map((s) => (
                          <button
                            key={s.id}
                            type="button"
                            onClick={() => onChangeSurface(s.id)}
                            className={cn(
                              'px-2 py-1.5 rounded-lg text-[11px] font-medium border cursor-pointer flex flex-col items-center gap-1',
                              surface === s.id
                                ? 'accent-pill'
                                : 'bg-[var(--panel-2)] border-[var(--border)] text-[var(--text-muted)] hover:text-[var(--text)]'
                            )}
                          >
                            <span
                              className="w-4 h-4 rounded-full border border-white/20"
                              style={{ background: s.preview }}
                            />
                            {s.id === 'oled' ? 'Carbon' : s.id === 'dark' ? 'Dark' : 'Paper'}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div>
                      <div className="font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--text-soft)] mb-2">
                        Accent color
                      </div>
                      <div className="grid grid-cols-6 gap-1.5">
                        {ACCENTS.map((a) => (
                          <button
                            key={a.id}
                            type="button"
                            title={a.label}
                            aria-label={`${a.label} accent`}
                            onClick={() => onChangeAccent(a.id)}
                            className={cn(
                              'w-8 h-8 rounded-lg flex items-center justify-center border cursor-pointer transition-transform hover:scale-105',
                              accent === a.id
                                ? 'border-[var(--text)] ring-2 ring-[var(--accent-ring)]'
                                : 'border-transparent'
                            )}
                            style={{ background: `linear-gradient(135deg, ${a.swatch}, ${a.secondary})` }}
                          />
                        ))}
                      </div>
                    </div>
                    <div>
                      <div className="font-mono text-[10px] uppercase tracking-[0.12em] text-[var(--text-soft)] mb-1.5">
                        Density
                      </div>
                      <div className="grid grid-cols-2 gap-1.5">
                        {(['comfortable', 'compact'] as DensityMode[]).map((d) => (
                          <button
                            key={d}
                            type="button"
                            onClick={() => onChangeDensity(d)}
                            className={cn(
                              'py-1.5 rounded-lg text-[11px] font-medium border cursor-pointer capitalize',
                              density === d
                                ? 'accent-pill'
                                : 'bg-[var(--panel-2)] border-[var(--border)] text-[var(--text-muted)]'
                            )}
                          >
                            {d}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                </>
              )}
            </div>
            <select
              aria-label="Auto-refresh interval"
              title="Auto-refresh interval"
              value={String(refreshIntervalMs)}
              onChange={(e) => onChangeRefreshInterval(Number(e.target.value))}
              className="hidden md:block h-9 px-2.5 rounded-xl border border-[var(--border)] bg-[var(--panel)] text-[var(--text-muted)] text-xs font-mono cursor-pointer hover:border-[var(--accent-border)] focus:outline-none"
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
              className="w-9 h-9 rounded-xl border border-[var(--border)] bg-[var(--panel)] text-[var(--text-muted)] hover:text-[var(--accent-text)] hover:border-[var(--accent-border)] flex items-center justify-center transition-colors cursor-pointer"
            >
              <RefreshCw className={cn('w-4 h-4', refreshing && 'animate-spin accent-text')} />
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
          {connectionProblem && (
            <div
              role="alert"
              className="p-4 mb-6 rounded-2xl border border-rose-400/30 bg-rose-500/[0.07] flex flex-wrap items-center justify-between gap-3"
            >
              <div className="flex items-center gap-3 min-w-0 flex-1">
                <Unplug className="w-5 h-5 text-[var(--badge-red)] shrink-0" />
                <div className="min-w-0">
                  <div className="text-sm font-semibold text-[var(--text)]">{connectionProblem.title}</div>
                  <div className="text-xs text-[var(--text-muted)] break-words mt-0.5">{connectionProblem.detail}</div>
                </div>
              </div>
              <Button size="sm" disabled={refreshing} onClick={onRefresh}>
                <RefreshCw className={cn('w-3.5 h-3.5', refreshing && 'animate-spin')} /> Retry
              </Button>
            </div>
          )}
          {children}
        </main>
      </div>

      {/* Mobile Bottom Nav (5 clean thumb targets) */}
      <nav
        aria-label="Mobile navigation"
        className="lg:hidden fixed bottom-0 inset-x-0 z-30 border-t border-[var(--border)] bg-[var(--panel)]/95 backdrop-blur-lg pb-safe"
      >
        <div className="grid grid-cols-5 h-[62px] px-1">
          {BOTTOM_BAR.map((id) => {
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
              moreOpen || MORE_VIEWS.includes(view)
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
              {MORE_VIEWS.map((id) => {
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
