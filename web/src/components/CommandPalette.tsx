import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  Box,
  Cpu,
  HardDrive,
  LayoutDashboard,
  PackagePlus,
  RefreshCw,
  Search,
  Server,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Grid2x2,
  Clock,
  Terminal,
  X,
  Zap,
} from 'lucide-react';
import { cn, isRunning, isTemplate } from '../lib/format';
import type { Bookmark, DockerContainer, OpsTab, ProxmoxResource, ViewId } from '../types';

interface PaletteItem {
  id: string;
  group: string;
  label: string;
  hint?: string;
  icon: React.ReactNode;
  run: () => void;
}

export function CommandPalette({
  open,
  onClose,
  resources,
  dockerContainers,
  bookmarks,
  onNavigate,
  onOpenGuest,
  onOpenOps,
  onRefresh,
}: {
  open: boolean;
  onClose: () => void;
  resources: ProxmoxResource[];
  dockerContainers: DockerContainer[];
  bookmarks: Bookmark[];
  onNavigate: (view: ViewId) => void;
  onOpenGuest: (guest: ProxmoxResource, tab?: 'summary' | 'perf' | 'console' | 'snapshots') => void;
  onOpenOps: (tab: OpsTab) => void;
  onRefresh: () => void;
}) {
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (open) {
      setQuery('');
      setIndex(0);
    }
  }, [open]);

  const items = useMemo<PaletteItem[]>(() => {
    const base: PaletteItem[] = [
      { id: 'v-overview', group: 'Pages', label: 'Overview', hint: 'Dashboard', icon: <LayoutDashboard className="w-4 h-4" />, run: () => onNavigate('overview') },
      { id: 'v-compute', group: 'Pages', label: 'VMs & Containers', hint: 'Compute', icon: <Cpu className="w-4 h-4" />, run: () => onNavigate('compute') },
      { id: 'v-templates', group: 'Pages', label: 'Templates', hint: 'Create a container · upload a template', icon: <PackagePlus className="w-4 h-4" />, run: () => onNavigate('templates') },
      { id: 'v-docker', group: 'Pages', label: 'Docker', hint: 'Containers & stacks', icon: <Box className="w-4 h-4" />, run: () => onNavigate('docker') },
      { id: 'v-storage', group: 'Pages', label: 'Storage', hint: 'Pools & runway', icon: <HardDrive className="w-4 h-4" />, run: () => onNavigate('storage') },
      { id: 'v-power', group: 'Pages', label: 'Power & Cost', hint: 'Cyprus EAC bill & UPS', icon: <Zap className="w-4 h-4" />, run: () => onNavigate('power') },
      { id: 'v-activity', group: 'Pages', label: 'Activity', hint: 'Proxmox tasks', icon: <Activity className="w-4 h-4" />, run: () => onNavigate('activity') },
      { id: 'v-ops', group: 'Pages', label: 'Operations', hint: 'Backups & automation', icon: <SlidersHorizontal className="w-4 h-4" />, run: () => onNavigate('operations') },
      { id: 'v-apps', group: 'Pages', label: 'App Launcher', hint: 'Game Manager & apps', icon: <Grid2x2 className="w-4 h-4" />, run: () => onNavigate('services') },
      { id: 'v-settings', group: 'Pages', label: 'Settings', hint: 'Connection & diagnostics', icon: <Settings className="w-4 h-4" />, run: () => onNavigate('settings') },
      { id: 'o-backups', group: 'Quick Actions', label: 'Snapshots & Backups', hint: 'Operations', icon: <ShieldCheck className="w-4 h-4" />, run: () => onOpenOps('backups') },
      { id: 'o-auto', group: 'Quick Actions', label: 'Scheduled Backups & Alerts', hint: 'Automation', icon: <Clock className="w-4 h-4" />, run: () => onOpenOps('automation') },
      { id: 'o-sys', group: 'Quick Actions', label: 'System, Network & Firewall', hint: 'Read-only', icon: <Server className="w-4 h-4" />, run: () => onOpenOps('system') },
      { id: 'a-refresh', group: 'Quick Actions', label: 'Refresh live data', hint: 'Sync Proxmox', icon: <RefreshCw className="w-4 h-4" />, run: onRefresh },
    ];
    const guests: PaletteItem[] = resources
      .filter((r) => r.type === 'qemu' || r.type === 'lxc')
      .map((r) => ({
        id: `g-${r.type}-${r.vmid}`,
        group: 'Proxmox Guests',
        label: r.name || `${r.type.toUpperCase()} ${r.vmid}`,
        hint: `${r.type.toUpperCase()} ${r.vmid} · ${isTemplate(r) ? 'template' : r.status || 'unknown'}`,
        icon: <Server className="w-4 h-4" />,
        run: () => onOpenGuest(r, 'summary'),
      }));
    const shells: PaletteItem[] = resources
      .filter((r) => (r.type === 'qemu' || r.type === 'lxc') && isRunning(r.status))
      .map((r) => ({
        id: `sh-${r.type}-${r.vmid}`,
        group: 'Shell & Console',
        label: `${r.type === 'lxc' ? 'Shell' : 'Console'}: ${r.name || r.vmid}`,
        hint: `${r.type.toUpperCase()} ${r.vmid}`,
        icon: <Terminal className="w-4 h-4" />,
        run: () => onOpenGuest(r, 'console'),
      }));
    // The first 20 keep the unfiltered list short; a search has to cover every container.
    const containers: PaletteItem[] = (query.trim() ? dockerContainers : dockerContainers.slice(0, 20)).map((c) => ({
      id: `d-${c.id}`,
      group: 'Docker Containers',
      label: c.name,
      hint: `${c.image} · ${c.state}`,
      icon: <Box className="w-4 h-4" />,
      run: () => onNavigate('docker'),
    }));
    const links: PaletteItem[] = bookmarks.map((b) => ({
      id: `b-${b.id}`,
      group: 'Apps',
      label: b.name,
      hint: b.category,
      icon: <Grid2x2 className="w-4 h-4" />,
      run: () => window.open(b.url, '_blank', 'noopener,noreferrer'),
    }));
    const all = [...base, ...shells, ...guests, ...containers, ...links];
    const q = query.trim().toLowerCase();
    if (!q) return all;
    return all.filter(
      (item) =>
        item.label.toLowerCase().includes(q) ||
        (item.hint || '').toLowerCase().includes(q) ||
        item.group.toLowerCase().includes(q)
    );
  }, [query, resources, dockerContainers, bookmarks, onNavigate, onOpenGuest, onOpenOps, onRefresh]);

  useEffect(() => {
    setIndex(0);
  }, [query]);

  useEffect(() => {
    if (!open || !listRef.current) return;
    const activeEl = listRef.current.querySelector<HTMLElement>('[data-palette-active="true"]');
    activeEl?.scrollIntoView({ block: 'nearest' });
  }, [open, index, items.length]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        setIndex((i) => Math.min(items.length - 1, i + 1));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setIndex((i) => Math.max(0, i - 1));
      } else if (e.key === 'Enter' && items[index]) {
        e.preventDefault();
        items[index].run();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, items, index, onClose]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[75] flex items-start justify-center pt-[12vh] px-4">
      <div className="fixed inset-0 bg-black/70 backdrop-blur-sm" onClick={onClose} />
      <div className="relative z-10 w-full max-w-xl nexus-card overflow-hidden border-[var(--border-strong)] shadow-2xl animate-in">
        <div className="flex items-center gap-3 px-4 py-3.5 border-b border-[var(--border)]">
          <Search className="w-4 h-4 text-[var(--text-soft)] shrink-0" />
          <input
            autoFocus
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Jump to a page, VM, container, or action…"
            className="flex-1 bg-transparent text-sm text-[var(--text)] placeholder:text-[var(--text-soft)] focus:outline-none"
          />
          <kbd className="hidden sm:inline font-mono text-[10px] px-1.5 py-0.5 rounded border border-[var(--border-strong)] text-[var(--text-soft)]">
            ESC
          </kbd>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close search"
            className="sm:hidden p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-slate-500/10 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <div ref={listRef} className="max-h-[55vh] overflow-y-auto p-2">
          {!items.length && (
            <div className="text-center py-8 text-sm text-[var(--text-muted)]">No matching items.</div>
          )}
          {items.map((item, i) => (
            <button
              key={item.id}
              type="button"
              data-palette-active={i === index ? 'true' : undefined}
              onMouseEnter={() => setIndex(i)}
              onClick={() => {
                item.run();
                onClose();
              }}
              className={cn(
                'w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-left transition-colors cursor-pointer',
                i === index
                  ? 'bg-cyan-400/12 text-[var(--text)] border border-cyan-400/25'
                  : 'border border-transparent text-[var(--text-muted)] hover:bg-slate-500/10'
              )}
            >
              <span className={cn('shrink-0', i === index ? 'text-cyan-300' : 'text-[var(--text-soft)]')}>
                {item.icon}
              </span>
              <span className="flex-1 min-w-0 truncate text-sm font-medium">{item.label}</span>
              <span className="text-[11px] font-mono text-[var(--text-soft)] shrink-0 hidden sm:inline">
                {item.hint || item.group}
              </span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
