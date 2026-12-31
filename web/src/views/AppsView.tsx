import React from 'react';
import { ExternalLink, Gamepad2, HardDrive } from 'lucide-react';
import { Badge, Button, Card } from '../components/ui';
import type { StatusResponse } from '../types';

export function AppsView({ status }: { status: StatusResponse | null }) {
  const gmUrl = status?.gameManagerUrl || '';

  return (
    <div className="space-y-6 animate-in">
      <div>
        <div className="font-mono text-[11px] uppercase tracking-[0.14em] text-cyan-400 mb-1">
          Your Homelab Apps
        </div>
        <h1 className="text-3xl font-bold tracking-tight">
          App Launcher<span className="text-cyan-400">.</span>
        </h1>
        <p className="text-sm text-[var(--text-muted)] mt-1">
          Quick shortcuts to services running alongside Proxmox.
        </p>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <Card className="p-6 flex flex-col justify-between gap-6 border-cyan-400/25 bg-gradient-to-br from-cyan-400/[0.06] via-[var(--panel)] to-[var(--panel)]">
          <div>
            <div className="flex items-center justify-between mb-5">
              <div className="w-12 h-12 rounded-2xl bg-cyan-400/12 border border-cyan-400/25 flex items-center justify-center text-cyan-300">
                <Gamepad2 className="w-6 h-6" />
              </div>
              <Badge tone={gmUrl ? 'green' : 'amber'}>{gmUrl ? 'Connected' : 'URL not set'}</Badge>
            </div>
            <div className="font-mono text-[11px] uppercase tracking-wider text-[var(--text-soft)]">
              Existing Project
            </div>
            <h2 className="text-xl font-bold text-[var(--text)] mt-1">Game Manager</h2>
            <p className="text-sm text-[var(--text-muted)] mt-2 leading-relaxed">
              Completely separate container and data — this is just a convenient one-tap shortcut.
            </p>
          </div>
          {gmUrl ? (
            <a
              href={gmUrl}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center justify-center gap-2 min-h-[44px] px-5 rounded-xl bg-cyan-400 text-slate-950 font-semibold text-sm hover:bg-cyan-300 transition-colors"
            >
              Open Game Manager <ExternalLink className="w-4 h-4" />
            </a>
          ) : (
            <Button disabled>Set GAME_MANAGER_URL in .env</Button>
          )}
        </Card>

        <Card className="p-6 flex flex-col justify-between gap-6">
          <div>
            <div className="flex items-center justify-between mb-5">
              <div className="w-12 h-12 rounded-2xl bg-slate-500/10 border border-[var(--border-strong)] flex items-center justify-center text-[var(--text-muted)]">
                <HardDrive className="w-6 h-6" />
              </div>
              <Badge tone="slate">Optional</Badge>
            </div>
            <div className="font-mono text-[11px] uppercase tracking-wider text-[var(--text-soft)]">
              Future Integration
            </div>
            <h2 className="text-xl font-bold text-[var(--text)] mt-1">Media &amp; storage apps</h2>
            <p className="text-sm text-[var(--text-muted)] mt-2 leading-relaxed">
              Room to add shortcuts for your NAS, photo library, Jellyfin, or download tools later.
            </p>
          </div>
          <div className="text-xs text-[var(--text-soft)]">No URLs are assumed.</div>
        </Card>
      </div>
    </div>
  );
}
