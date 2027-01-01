export function clampPercent(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : 0;
}

export function pct(value: unknown, total: unknown): number {
  const v = Number(value || 0);
  const t = Number(total || 0);
  return t > 0 ? clampPercent((v / t) * 100) : 0;
}

/** One decimal while it matters: a quiet server uses 0.3% CPU, not 0%. */
export function formatPercent(value: number): string {
  if (value > 0 && value < 0.05) return '<0.1%';
  return `${value > 0 && value < 9.95 ? value.toFixed(1) : Math.round(value)}%`;
}

/** "1 core", "4 cores". */
export const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** "Intel(R) Core(TM) i7-6700 CPU @ 3.40GHz" → "Intel Core i7-6700 @ 3.40GHz". */
export function formatCpuModel(model?: string): string {
  if (!model || model === 'unknown') return '';
  return model.replace(/\((R|TM)\)/gi, '').replace(/\bCPU\b/, '').replace(/\s+/g, ' ').trim();
}

export function formatBytes(value: unknown, precision = 1): string {
  const n = Number(value || 0);
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  const idx = Math.min(Math.floor(Math.log(n) / Math.log(1024)), units.length - 1);
  return `${(n / 1024 ** idx).toFixed(idx === 0 ? 0 : precision)} ${units[idx]}`;
}

export function formatDuration(seconds: unknown): string {
  const s = Math.max(0, Math.floor(Number(seconds || 0)));
  if (!s) return '0m';
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d) return `${d}d ${String(h).padStart(2, '0')}h`;
  if (h) return `${h}h ${String(m).padStart(2, '0')}m`;
  return `${m}m`;
}

export function formatTimeAgo(unixOrIso: unknown): string {
  if (!unixOrIso) return '—';
  const ms =
    typeof unixOrIso === 'number'
      ? unixOrIso > 1e12
        ? unixOrIso
        : unixOrIso * 1000
      : Date.parse(String(unixOrIso));
  if (!Number.isFinite(ms)) return '—';
  const diff = Math.max(0, (Date.now() - ms) / 1000);
  if (diff < 60) return 'Just now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

export function formatDateTime(unixOrIso: unknown): string {
  if (!unixOrIso) return '—';
  const ms =
    typeof unixOrIso === 'number'
      ? unixOrIso > 1e12
        ? unixOrIso
        : unixOrIso * 1000
      : Date.parse(String(unixOrIso));
  if (!Number.isFinite(ms)) return '—';
  const date = new Date(ms);
  return date.toLocaleString([], {
    year: date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatClock(ms: number | null | undefined): string {
  if (!ms) return 'Waiting for data';
  return new Date(ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function formatDays(days: number[]): string {
  const labels = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  if (!Array.isArray(days) || !days.length) return 'Never';
  if (days.length === 7) return 'Every day';
  return days
    .slice()
    .sort((a, b) => a - b)
    .map((d) => labels[d] ?? String(d))
    .join(', ');
}

export function isRunning(status: unknown): boolean {
  return String(status || '').toLowerCase() === 'running';
}

type GuestLike = { type?: string; template?: number | string };
export function isTemplate(resource: GuestLike): boolean {
  return Number(resource.template) === 1;
}

/** VMs and containers that can actually run; templates are only blueprints. */
export function isGuest(resource: GuestLike): boolean {
  return (resource.type === 'qemu' || resource.type === 'lxc') && !isTemplate(resource);
}

/** The node the dashboard describes: the first one that is online. */
export function pickPrimaryNode<T extends { status?: string }>(nodes: T[] | null | undefined): T | undefined {
  return nodes?.find((n) => String(n.status || '').toLowerCase() === 'online') || nodes?.[0];
}

/** False for storage Proxmox cannot reach right now (e.g. a NAS that is switched off). */
export function isStorageAvailable(s: { status?: string; maxdisk?: number; total?: number }): boolean {
  // A size of 0 does not mean offline: Proxmox has no size for an iSCSI target.
  return s.status ? s.status === 'available' : Number(s.maxdisk ?? s.total ?? 0) > 0;
}

export type TaskTone = 'cyan' | 'green' | 'amber' | 'red';
/** Same rule as Proxmox's own UI: a finished task is OK, "WARNINGS: n", or failed. */
export function taskTone(status: unknown): TaskTone {
  const s = String(status || '').trim();
  if (!s || /^running$/i.test(s)) return 'cyan';
  if (s === 'OK') return 'green';
  return /^WARNINGS/i.test(s) ? 'amber' : 'red';
}

export function cn(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ');
}

/**
 * Proxmox leaves out the time a server was off. Put an empty point there, so a chart breaks its line
 * instead of drawing it straight across. The usual step is taken from the readings on either side:
 * after an upgrade to Proxmox 9, older history has a much coarser step than new history.
 */
export function withGaps<T extends { time: number }>(samples: T[]): (T | { time: number })[] {
  const steps = samples.slice(1).map((s, i) => s.time - samples[i].time);
  const usual = (from: number, to: number) => {
    const near = steps.slice(Math.max(0, from), to).sort((a, b) => a - b);
    return near[Math.floor(near.length / 2)] ?? 0;
  };
  return samples.flatMap((sample, i) => {
    const gap = i ? steps[i - 1] : 0;
    const step = i ? Math.max(usual(i - 4, i - 1), usual(i, i + 3)) : 0;
    // One late reading is not an outage.
    return step > 0 && gap >= 2.5 * step ? [{ time: sample.time - gap / 2 }, sample] : [sample];
  });
}
