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
import type { Bookmark, ConfirmOptions, StatusResponse } from '../types';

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
  onReloadBookmarks,
  toast,
  confirm,
}: {
  status: StatusResponse | null;
  bookmarks: Bookmark[];
  onReloadBookmarks: () => void;
  toast: (msg: string, tone?: 'success' | 'error' | 'info') => void;
  confirm: (opts: ConfirmOptions) => Promise<string | boolean | null>;
}) {
  const gmUrl = status?.gameManagerUrl || '';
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
          <div className="font-mono text-[11px] uppercase tracking-[0.14em] text-cyan-400 mb-1">
            Your Homelab Apps
          </div>
          <h1 className="text-3xl font-bold tracking-tight">
            App Launcher<span className="text-cyan-400">.</span>
          </h1>
          <p className="text-sm text-[var(--text-muted)] mt-1">
            Add one-tap shortcuts for Jellyfin, Pi-hole, Home Assistant, NAS, or anything on your LAN.
          </p>
        </div>
        <Button variant="primary" onClick={openNew}>
          <Plus className="w-4 h-4" /> Add shortcut
        </Button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
        {/* Game Manager from env */}
        <Card className="p-5 flex flex-col justify-between gap-5 border-cyan-400/25 bg-gradient-to-br from-cyan-400/[0.06] via-[var(--panel)] to-[var(--panel)]">
          <div>
            <div className="flex items-center justify-between mb-4">
              <div className="w-11 h-11 rounded-2xl bg-cyan-400/12 border border-cyan-400/25 flex items-center justify-center text-cyan-300">
                <Gamepad2 className="w-5 h-5" />
              </div>
              <Badge tone={gmUrl ? 'green' : 'amber'}>{gmUrl ? 'Connected' : 'URL not set'}</Badge>
            </div>
            <div className="font-mono text-[10px] uppercase tracking-wider text-[var(--text-soft)]">Existing Project</div>
            <h2 className="text-lg font-bold text-[var(--text)] mt-0.5">Game Manager</h2>
            <p className="text-xs text-[var(--text-muted)] mt-1.5 leading-relaxed">
              Separate container and data — one-tap shortcut only.
            </p>
          </div>
          {gmUrl ? (
            <a
              href={gmUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center justify-center gap-2 min-h-[40px] px-4 rounded-xl bg-cyan-400 text-slate-950 font-semibold text-sm hover:bg-cyan-300 transition-colors"
            >
              Open <ExternalLink className="w-4 h-4" />
            </a>
          ) : (
            <Button disabled>Set GAME_MANAGER_URL in .env</Button>
          )}
        </Card>

        {bookmarks.map((b) => {
          const Icon = ICON_MAP[b.icon] || Globe;
          return (
            <Card key={b.id} className="p-5 flex flex-col justify-between gap-5 hover:border-cyan-400/35 transition-colors">
              <div>
                <div className="flex items-center justify-between mb-4">
                  <div className="w-11 h-11 rounded-2xl bg-white/[0.04] border border-[var(--border-strong)] flex items-center justify-center text-cyan-300">
                    <Icon className="w-5 h-5" />
                  </div>
                  <div className="flex items-center gap-1">
                    <Badge tone="slate">{b.category}</Badge>
                    <button
                      type="button"
                      onClick={() => openEdit(b)}
                      aria-label={`Edit ${b.name}`}
                      className="p-1.5 rounded-lg text-[var(--text-soft)] hover:text-cyan-300 hover:bg-white/5 cursor-pointer"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      onClick={() => remove(b)}
                      aria-label={`Remove ${b.name}`}
                      className="p-1.5 rounded-lg text-[var(--text-soft)] hover:text-rose-300 hover:bg-white/5 cursor-pointer"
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
                className="inline-flex items-center justify-center gap-2 min-h-[40px] px-4 rounded-xl bg-[var(--panel-2)] border border-[var(--border-strong)] text-[var(--text)] font-medium text-sm hover:border-cyan-400/40 hover:bg-cyan-400/5 transition-colors"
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
            <input className="nexus-input font-mono text-xs" placeholder="http://192.168.2.30:8096" value={url} onChange={(e) => setUrl(e.target.value)} required />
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
