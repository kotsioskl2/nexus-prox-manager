import React, { useState } from 'react';
import {
  Database,
  Download,
  ExternalLink,
  Film,
  Gamepad2,
  Globe,
  HardDrive,
  Home,
  Pencil,
  Plus,
  Server,
  Shield,
  Terminal,
  Trash2,
  Wifi,
  Wrench,
} from 'lucide-react';
import { api } from '../lib/api';
import { Badge, Button, Card, Drawer, EmptyState, Field } from '../components/ui';
import type { Bookmark, ConfirmOptions, DockerContainer, StatusResponse } from '../types';

const ICON_MAP: Record<string, React.ComponentType<{ className?: string }>> = {
  globe: Globe,
  gamepad: Gamepad2,
  harddrive: HardDrive,
  film: Film,
  shield: Shield,
  home: Home,
  server: Server,
  database: Database,
  download: Download,
  wifi: Wifi,
  terminal: Terminal,
  wrench: Wrench,
};

const CATEGORIES = ['Apps', 'Media', 'Network', 'Storage', 'Tools'];

export function AppsView({
  status,
  bookmarks,
  dockerContainers = [],
  onReloadBookmarks,
  toast,
  confirm,
}: {
  status: StatusResponse | null;
  bookmarks: Bookmark[];
  dockerContainers?: DockerContainer[];
  onReloadBookmarks: () => void;
  toast: (msg: string, tone?: 'success' | 'error' | 'info') => void;
  confirm: (opts: ConfirmOptions) => Promise<string | boolean | null>;
}) {
  const gmUrl = status?.gameManagerUrl || '';
  const lanHost = typeof window !== 'undefined' ? window.location.hostname : 'localhost';
  const existingUrls = new Set(bookmarks.map((b) => b.url.replace(/\/+$/, '').toLowerCase()));
  const suggestions = dockerContainers
    .filter((c) => String(c.state || '').toLowerCase() === 'running' && Array.isArray(c.ports))
    .flatMap((c) => {
      // A port bound to loopback only answers on the Docker host itself, so its link would never open from here.
      const tcpPorts = (c.ports || []).filter(
        (p: any) => p.publicPort && (!p.type || String(p.type).toLowerCase() === 'tcp') && !/^(127\.|::1$)/.test(String(p.ip || ''))
      );
      if (!tcpPorts.length) return [];
      const first = tcpPorts[0] as any;
      const suggestedUrl = `http://${lanHost}:${first.publicPort}`;
      if (existingUrls.has(suggestedUrl.toLowerCase())) return [];
      return [{ id: `${c.id}-${first.publicPort}`, name: c.name, url: suggestedUrl, port: first.publicPort }];
    })
    .slice(0, 6);

  function openSuggested(item: { name: string; url: string }) {
    setEditing(null);
    setName(item.name.slice(0, 40));
    setUrl(item.url);
    setDescription(`Docker container on port ${item.url.split(':').pop()}`);
    setCategory('Apps');
    setIcon('globe');
    setDrawerOpen(true);
  }
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [editing, setEditing] = useState<Bookmark | null>(null);
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [description, setDescription] = useState('');
  const [category, setCategory] = useState('Apps');
  const [icon, setIcon] = useState('globe');
  const [busy, setBusy] = useState(false);

  function openNew() {
    setEditing(null);
    setName('');
    setUrl('http://');
    setDescription('');
    setCategory('Apps');
    setIcon('globe');
    setDrawerOpen(true);
  }

  function openEdit(b: Bookmark) {
    setEditing(b);
    setName(b.name);
    setUrl(b.url);
    setDescription(b.description || '');
    setCategory(b.category || 'Apps');
    setIcon(b.icon || 'globe');
    setDrawerOpen(true);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const payload = { name: name.trim(), url: url.trim(), description: description.trim(), category, icon };
      if (editing) {
        await api(`/api/bookmarks/${encodeURIComponent(editing.id)}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        toast(`Updated "${name.trim()}".`);
      } else {
        await api('/api/bookmarks', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        toast(`Added "${name.trim()}".`);
      }
      setDrawerOpen(false);
      onReloadBookmarks();
    } catch (err: any) {
      toast(err.message, 'error');
    } finally {
      setBusy(false);
    }
  }

  async function remove(b: Bookmark) {
    const ok = await confirm({
      title: `Remove "${b.name}"?`,
      message: 'This only removes the shortcut from NEXUS. The service itself is untouched.',
      confirmLabel: 'Remove shortcut',
      tone: 'danger',
    });
    if (!ok) return;
    try {
      await api(`/api/bookmarks/${encodeURIComponent(b.id)}`, { method: 'DELETE' });
      toast(`Removed "${b.name}".`);
      onReloadBookmarks();
    } catch (err: any) {
      toast(err.message, 'error');
    }
  }

  return (
    <div className="space-y-6 animate-in">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <div className="font-mono text-[11px] uppercase tracking-[0.14em] accent-text mb-1">
            Your Homelab Apps
          </div>
          <h1 className="text-3xl font-semibold tracking-tight">
            App Launcher
          </h1>
          <p className="text-sm text-[var(--text-muted)] mt-1">
            Add one-tap shortcuts for Jellyfin, Pi-hole, Home Assistant, NAS, or anything on your LAN.
          </p>
        </div>
        <Button variant="primary" onClick={openNew}>
          <Plus className="w-4 h-4" /> Add shortcut
        </Button>
      </div>

      {suggestions.length > 0 && (
        <div className="nexus-card p-4 space-y-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-semibold text-[var(--text)]">Found running apps</span>
            <span className="text-[11px] text-[var(--text-soft)]">Click to add as a shortcut</span>
          </div>
          <div className="flex flex-wrap gap-2">
            {suggestions.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => openSuggested(item)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium bg-[var(--panel-2)] border border-[var(--border)] hover:border-[var(--accent-border)] text-[var(--text)] cursor-pointer transition-colors"
              >
                <Plus className="w-3 h-3 accent-text" />
                <span>{item.name}</span>
                <span className="font-mono text-[10px] text-[var(--text-soft)]">:{item.port}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
        {/* Game Manager from env */}
        {gmUrl && (
          <Card className="p-5 flex flex-col justify-between gap-5 border-[var(--accent-border)] bg-[var(--panel)]">
            <div>
              <div className="flex items-center justify-between mb-4">
                <div className="w-11 h-11 rounded-2xl bg-[var(--accent-soft)] border border-[var(--accent-border)] flex items-center justify-center accent-text">
                  <Gamepad2 className="w-5 h-5" />
                </div>
                <Badge tone="slate">Shortcut</Badge>
              </div>
              <div className="font-mono text-[10px] uppercase tracking-wider text-[var(--text-soft)]">Existing Project</div>
              <h2 className="text-lg font-bold text-[var(--text)] mt-0.5">Game Manager</h2>
              <p className="text-xs text-[var(--text-muted)] mt-1.5 leading-relaxed">
                Separate container and data — one-tap shortcut only.
              </p>
            </div>
            <a
              href={gmUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center justify-center gap-2 min-h-[40px] px-4 rounded-xl accent-btn font-semibold text-sm transition-colors"
            >
              Open <ExternalLink className="w-4 h-4" />
            </a>
          </Card>
        )}

        {bookmarks.map((b) => {
          const Icon = ICON_MAP[b.icon] || Globe;
          return (
            <Card key={b.id} className="p-5 flex flex-col justify-between gap-5 hover:border-[var(--accent-border)] transition-colors">
              <div>
                <div className="flex items-center justify-between mb-4">
                  <div className="w-11 h-11 rounded-2xl bg-slate-500/[0.08] border border-[var(--border-strong)] flex items-center justify-center accent-text">
                    <Icon className="w-5 h-5" />
                  </div>
                  <div className="flex items-center gap-1">
                    <Badge tone="slate">{b.category}</Badge>
                    <button
                      type="button"
                      onClick={() => openEdit(b)}
                      aria-label={`Edit ${b.name}`}
                      className="p-1.5 rounded-lg text-[var(--text-soft)] hover:text-[var(--accent-text)] hover:bg-slate-500/10 cursor-pointer"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => remove(b)}
                      aria-label={`Remove ${b.name}`}
                      className="p-1.5 rounded-lg text-[var(--text-soft)] hover:text-rose-300 hover:bg-slate-500/10 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
                <h2 className="text-lg font-bold text-[var(--text)] truncate">{b.name}</h2>
                <p className="text-xs text-[var(--text-muted)] mt-1 leading-relaxed line-clamp-2">
                  {b.description || b.url}
                </p>
              </div>
              <a
                href={b.url}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center justify-center gap-2 min-h-[40px] px-4 rounded-xl bg-[var(--panel-2)] border border-[var(--border-strong)] text-[var(--text)] font-medium text-sm hover:border-[var(--accent-border)] hover:bg-[var(--accent-soft)] transition-colors"
              >
                Open <ExternalLink className="w-3.5 h-3.5" />
              </a>
            </Card>
          );
        })}
      </div>

      {!bookmarks.length && (
        <EmptyState
          icon={<Globe className="w-6 h-6" />}
          title="No custom shortcuts yet"
          description="Click Add shortcut to save links to your router, NAS, Jellyfin, Home Assistant, or Pi-hole (stored safely in /data/bookmarks.json)."
          action={<Button variant="secondary" size="sm" onClick={openNew}><Plus className="w-3.5 h-3.5" /> Add first shortcut</Button>}
        />
      )}

      <Drawer
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        eyebrow="App Launcher"
        title={editing ? `Edit ${editing.name}` : 'Add app shortcut'}
        width="max-w-md"
      >
        <form onSubmit={submit} className="space-y-4">
          <Field label="Name">
            <input className="nexus-input" maxLength={40} placeholder="Jellyfin" value={name} onChange={(e) => setName(e.target.value)} required />
          </Field>
          <Field label="URL" hint="HTTP or HTTPS only.">
            <input className="nexus-input font-mono text-xs" placeholder="http://192.168.1.50:8096" value={url} onChange={(e) => setUrl(e.target.value)} required />
          </Field>
          <Field label="Description (optional)">
            <input className="nexus-input" maxLength={160} placeholder="Movies & TV streaming" value={description} onChange={(e) => setDescription(e.target.value)} />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Category">
              <select className="nexus-input" value={category} onChange={(e) => setCategory(e.target.value)}>
                {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </Field>
            <Field label="Icon">
              <select className="nexus-input" value={icon} onChange={(e) => setIcon(e.target.value)}>
                {Object.keys(ICON_MAP).map((k) => <option key={k} value={k}>{k}</option>)}
              </select>
            </Field>
          </div>
          <Button type="submit" variant="primary" size="lg" disabled={busy} className="w-full">
            {busy ? 'Saving…' : editing ? 'Save changes' : 'Add shortcut'}
          </Button>
        </form>
      </Drawer>
    </div>
  );
}
