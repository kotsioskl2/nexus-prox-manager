export function clampPercent(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(0, Math.min(100, n)) : 0;
}

export function pct(value: unknown, total: unknown): number {
  const v = Number(value || 0);
  const t = Number(total || 0);
  return t > 0 ? clampPercent((v / t) * 100) : 0;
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
  return (!s.status || s.status === 'available') && Number(s.maxdisk ?? s.total ?? 0) > 0;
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
 * Proxmox leaves out the time a server was off. Add empty points there, so a chart shows a gap
 * instead of a line drawn straight across it.
 */
export function withGaps<T extends { time: number }>(samples: T[]): (T | { time: number })[] {
  const steps = samples.slice(1).map((s, i) => s.time - samples[i].time).sort((a, b) => a - b);
  const step = steps[Math.floor(steps.length / 2)];
  if (!(step > 0)) return samples;
  return samples.flatMap((sample, i) => {
    const before = i ? samples[i - 1].time : sample.time;
    const missing = Math.round((sample.time - before) / step) - 1;
    if (missing < 2) return [sample]; // one late reading is not an outage
    return [...Array.from({ length: Math.min(missing, 1000) }, (_, k) => ({ time: before + (k + 1) * step })), sample];
  });
}
