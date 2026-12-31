import React, { useEffect, useState } from 'react';
import { Bell, Calendar, Check, CheckCircle2, Clock, Moon, Pause, Play, Trash2, X } from 'lucide-react';
import { api } from '../../lib/api';
import { cn, formatDateTime, formatDays, isTemplate, taskTone, type TaskTone } from '../../lib/format';
import { Badge, Button, Card, CardHeader, EmptyState, Field } from '../../components/ui';
import type { AutomationPolicy, AutomationResponse, ConfirmOptions, MaintenanceWindow, ProxmoxResource, StatusResponse } from '../../types';

const DAY_LABELS = [
  { d: 1, label: 'Mon' },
  { d: 2, label: 'Tue' },
  { d: 3, label: 'Wed' },
  { d: 4, label: 'Thu' },
  { d: 5, label: 'Fri' },
  { d: 6, label: 'Sat' },
  { d: 0, label: 'Sun' },
];

const guestKey = (g: ProxmoxResource) => `${g.type}:${g.node}:${g.vmid}`;

/** Wall-clock time in a timezone (this device's when omitted); '' when the name is not a real timezone. */
function clockIn(timeZone: string | undefined, at: number): string {
  try {
    return new Intl.DateTimeFormat([], { hour: '2-digit', minute: '2-digit', timeZone }).format(at);
  } catch {
    return '';
  }
}

/** "UTC", "UTC+3" or "UTC-3:30". */
function utcName(minutes: number): string {
  if (!minutes) return 'UTC';
  const rest = Math.abs(minutes) % 60;
  return `UTC${minutes > 0 ? '+' : '-'}${Math.floor(Math.abs(minutes) / 60)}${rest ? `:${String(rest).padStart(2, '0')}` : ''}`;
}

/** "accepted" only means Proxmox queued the backup, so ask Proxmox how that task really ended. */
function LastRun({ policy, refreshKey }: { policy: AutomationPolicy; refreshKey: number }) {
  const { node, lastTask, lastResult, lastRunAt, lastOutcome } = policy;
  const [answer, setAnswer] = useState('');
  const outcome = lastOutcome || answer;

  useEffect(() => {
    setAnswer('');
    if (lastResult !== 'accepted' || !lastTask || lastOutcome) return;
    let cancelled = false;
    let timer: number | undefined;
    const check = () => {
      api<any>(`/api/nodes/${encodeURIComponent(node)}/tasks/${encodeURIComponent(lastTask)}`)
        .then((res) => {
          if (cancelled) return;
          const running = res.status?.status === 'running';
          setAnswer(running ? 'running' : String(res.status?.exitstatus || 'unknown'));
          if (running) timer = window.setTimeout(check, 10000);
        })
        .catch(() => {
          if (!cancelled) setAnswer('unknown');
        });
    };
    check();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [node, lastTask, lastResult, lastOutcome, refreshKey]);

  if (!lastResult) return null;
  let tone: 'slate' | TaskTone = 'slate';
  let label = lastResult;
  let detail = '';
  if (lastResult.startsWith('failed')) {
    tone = 'red';
    label = 'Failed to start';
    detail = lastResult.replace(/^failed:\s*/, '');
  } else if (lastResult === 'running') {
    tone = 'cyan';
    label = 'Starting';
  } else if (lastResult === 'accepted') {
    if (!lastTask || outcome === 'unknown') {
      label = 'Result unknown';
      detail = 'the backup was started, but Proxmox did not return its result';
    } else if (!outcome) {
      label = 'Checking result…';
    } else {
      tone = taskTone(outcome);
      label = tone === 'cyan' ? 'Running' : tone === 'green' ? 'OK' : tone === 'amber' ? 'Finished with warnings' : 'Failed';
      detail = tone === 'amber' || tone === 'red' ? outcome : '';
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs text-[var(--text-soft)] mt-1.5">
      <Badge tone={tone}>{label}</Badge>
      <span>
        Last run {formatDateTime(lastRunAt)}
        {detail && ` · ${detail}`}
      </span>
    </div>
  );
}

/** A window keeps the status "scheduled" until someone ticks it off, even long after its time. */
function windowState({ status, startAt, durationMinutes }: MaintenanceWindow): string {
  const sinceStart = Date.now() - Date.parse(startAt);
  if (status !== 'scheduled' || !(sinceStart >= 0)) return status;
  return sinceStart < durationMinutes * 60_000 ? 'now' : 'ended';
}

export function AutomationTab({
  status,
  automation,
  guests,
  storages,
  primaryNode,
  refreshKey = 0,
  onReload,
  toast,
  confirm,
}: {
  status: StatusResponse | null;
  automation: AutomationResponse | null;
  guests: ProxmoxResource[];
  storages: ProxmoxResource[];
  primaryNode: string;
  refreshKey?: number;
  onReload: () => void;
  toast: (msg: string, tone?: 'success' | 'error' | 'info') => void;
  confirm: (opts: ConfirmOptions) => Promise<string | boolean | null>;
}) {
  const defaultGuest = guests.find((g) => !isTemplate(g)) || guests[0];
  const defaultGuestKey = defaultGuest ? guestKey(defaultGuest) : '';
  // A schedule on storage that cannot hold backups would be saved fine and then fail every night.
  const markedForBackup = storages.filter((s) => !s.content || s.content.split(',').some((v) => v.trim() === 'backup'));
  // Same fallback as the manual backup form.
  const backupStorages = markedForBackup.length ? markedForBackup : storages;
  const timezone = status?.timezone || '';
  const now = Date.now();
  const namedClock = timezone && clockIn(timezone, now);
  // An older server does not send its offset, but Node falls back to UTC when TZ is not a real timezone name.
  const offset = automation?.utcOffsetMinutes ?? (timezone && !namedClock ? 0 : null);
  const zoneClock = offset === null ? namedClock : clockIn('UTC', now + offset * 60_000);
  // Only use the name when it agrees with the server's clock: Node also ignores a name in the wrong upper or lower case.
  const zone = offset === null || zoneClock === namedClock ? timezone : utcName(offset);
  const deviceClock = clockIn(undefined, now);

  const [autoGuest, setAutoGuest] = useState(defaultGuestKey);
  // A storage may exist on one node only, and a schedule on another node's storage would fail every night too.
  const guestNode = autoGuest.split(':')[1] || '';
  const guestStorages = backupStorages.filter((s) => s.node === guestNode);
  const defaultStorage = guestStorages.find((s) => s.storage === 'local')?.storage || guestStorages[0]?.storage || '';
  const [autoStorage, setAutoStorage] = useState(defaultStorage);
  const [autoMode, setAutoMode] = useState('snapshot');
  const [autoTime, setAutoTime] = useState('02:00');
  const [autoLabel, setAutoLabel] = useState('Nightly backup');
  const [autoDays, setAutoDays] = useState<number[]>([0, 1, 2, 3, 4, 5, 6]);

  const [mwLabel, setMwLabel] = useState('');
  const [mwStart, setMwStart] = useState('');
  const [mwDuration, setMwDuration] = useState('60');
  const [mwNotes, setMwNotes] = useState('');

  useEffect(() => {
    // A choice that is gone must be replaced too: the dropdown would show the first guest while the form still sent the old one.
    if (!guests.some((g) => guestKey(g) === autoGuest)) setAutoGuest(defaultGuestKey);
    if (!guestStorages.some((s) => s.storage === autoStorage)) setAutoStorage(defaultStorage);
  }, [guests, storages, autoGuest, autoStorage]);

  function toggleDay(day: number) {
    setAutoDays((prev) => (prev.includes(day) ? prev.filter((d) => d !== day) : [...prev, day]));
  }

  function applyPreset(kind: 'nightly' | 'weekly') {
    if (kind === 'nightly') {
      setAutoTime('02:00');
      setAutoMode('snapshot');
      setAutoLabel('Nightly backup');
      setAutoDays([0, 1, 2, 3, 4, 5, 6]);
      toast('Nightly 02:00 preset loaded — choose guest & storage, then Save.', 'info');
    } else {
      setAutoTime('03:00');
      setAutoMode('snapshot');
      setAutoLabel('Weekly backup');
      setAutoDays([0]);
      toast('Weekly Sunday 03:00 preset loaded — choose guest & storage, then Save.', 'info');
    }
  }

  async function savePolicy(e: React.FormEvent) {
    e.preventDefault();
    if (!autoGuest || !autoStorage) return;
    if (!autoDays.length) {
      toast('Pick at least one weekday.', 'error');
      return;
    }
    const [type, node, vmid] = autoGuest.split(':');
    try {
      await api('/api/automation/backup-policies', {
        method: 'POST',
        body: JSON.stringify({
          node,
          type,
          vmid: Number(vmid),
          storage: autoStorage,
          mode: autoMode,
          time: autoTime,
          days: autoDays,
          label: autoLabel.trim(),
        }),
      });
      toast('Backup schedule saved.');
      onReload();
    } catch (err: any) {
      toast(err.message, 'error');
    }
  }

  async function togglePolicy(id: string, enabled: boolean) {
    try {
      await api(`/api/automation/backup-policies/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled: !enabled }),
      });
      onReload();
    } catch (err: any) {
      toast(err.message, 'error');
    }
  }

  async function deletePolicy(id: string) {
    const ok = await confirm({
      title: 'Delete backup schedule?',
      message: 'Existing backup archives are NOT deleted.',
      confirmLabel: 'Delete schedule',
      tone: 'danger',
    });
    if (!ok) return;
    try {
      await api(`/api/automation/backup-policies/${encodeURIComponent(id)}`, { method: 'DELETE' });
      toast('Schedule deleted.');
      onReload();
    } catch (err: any) {
      toast(err.message, 'error');
    }
  }

  async function ackAlert(id: string) {
    try {
      await api(`/api/automation/alerts/${encodeURIComponent(id)}/acknowledge`, { method: 'POST', body: '{}' });
      onReload();
      toast('Alert acknowledged.');
    } catch (err: any) {
      toast(err.message, 'error');
    }
  }

  async function saveWindow(e: React.FormEvent) {
    e.preventDefault();
    if (!primaryNode) return;
    try {
      await api('/api/automation/maintenance-windows', {
        method: 'POST',
        body: JSON.stringify({
          node: primaryNode,
          label: mwLabel.trim(),
          startAt: new Date(mwStart).toISOString(),
          durationMinutes: Number(mwDuration),
          notes: mwNotes.trim(),
        }),
      });
      toast('Maintenance window saved.');
      setMwLabel('');
      setMwNotes('');
      onReload();
    } catch (err: any) {
      toast(err.message, 'error');
    }
  }

  async function updateWindow(id: string, nextStatus: 'completed' | 'cancelled') {
    try {
      await api(`/api/automation/maintenance-windows/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus }),
      });
      onReload();
    } catch (err: any) {
      toast(err.message, 'error');
    }
  }

  async function deleteWindow(id: string) {
    const ok = await confirm({
      title: 'Delete maintenance window?',
      message: 'Remove this planned reminder.',
      confirmLabel: 'Delete',
      tone: 'danger',
    });
    if (!ok) return;
    try {
      await api(`/api/automation/maintenance-windows/${encodeURIComponent(id)}`, { method: 'DELETE' });
      onReload();
    } catch (err: any) {
      toast(err.message, 'error');
    }
  }

  const activeAlerts = (automation?.alerts || []).filter((a) => !a.resolvedAt && !a.acknowledgedAt);
  const webhookFmt = automation?.webhookFormat || status?.webhookFormat || 'auto';

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader
          eyebrow="Scheduled Backups"
          title="Automatic backup policies"
          description={
            zone
              ? `Schedules run in ${zone} time, where it is ${zoneClock} now${zoneClock === deviceClock ? '' : ` (this device: ${deviceClock})`}. ${
                  !timezone || zone === timezone
                    ? 'Set by TZ in the NEXUS .env file.'
                    : `TZ in the NEXUS .env file is "${timezone}", ${namedClock ? 'but the server does not follow it. Check its spelling and capital letters.' : 'which is not a valid timezone.'}`
                }`
              : 'Schedules follow TZ in the NEXUS .env file, which may differ from this device.'
          }
          action={
            status?.webhookConfigured ? (
              <div className="flex items-center gap-2">
                <Badge tone="green">Webhook: {webhookFmt}</Badge>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() =>
                    api('/api/automation/webhook-test', { method: 'POST', body: '{}' })
                      .then((r: any) => toast(`Test sent (${r.format || 'generic'}).`))
                      .catch((e) => toast(e.message, 'error'))
                  }
                >
                  <Bell className="w-3.5 h-3.5" /> Test
                </Button>
              </div>
            ) : (
              <Badge tone="slate">No webhook set</Badge>
            )
          }
        />

        <div className="flex flex-wrap gap-2 mb-4">
          <Button size="sm" variant="secondary" onClick={() => applyPreset('nightly')}>
            <Moon className="w-3.5 h-3.5 text-cyan-300" /> Nightly 02:00 (Daily)
          </Button>
          <Button size="sm" variant="secondary" onClick={() => applyPreset('weekly')}>
            <Calendar className="w-3.5 h-3.5 text-amber-300" /> Weekly Sun 03:00
          </Button>
        </div>

        <form onSubmit={savePolicy} className="space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            <Field label="Guest">
              <select className="nexus-input" value={autoGuest} onChange={(e) => setAutoGuest(e.target.value)} required>
                {guests.map((g) => (
                  <option key={g.id || guestKey(g)} value={guestKey(g)}>
                    {g.name || `${g.type.toUpperCase()} ${g.vmid}`} ({g.vmid}){isTemplate(g) ? ' · template' : ''}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Storage">
              <select className="nexus-input" value={autoStorage} onChange={(e) => setAutoStorage(e.target.value)} required>
                {guestStorages.map((s) => (
                  <option key={s.storage} value={s.storage}>{s.storage}</option>
                ))}
                {!guestStorages.length && guestNode && <option value="">{`No backup storage visible on ${guestNode}`}</option>}
              </select>
            </Field>
            <Field label={`Time (${zone || 'NEXUS server'})`}>
              <input className="nexus-input" type="time" value={autoTime} onChange={(e) => setAutoTime(e.target.value)} required />
            </Field>
            <Field label="Label">
              <input className="nexus-input" value={autoLabel} onChange={(e) => setAutoLabel(e.target.value)} placeholder="Nightly backup" />
            </Field>
            <Field label="Mode">
              <select className="nexus-input" value={autoMode} onChange={(e) => setAutoMode(e.target.value)}>
                <option value="snapshot">Snapshot</option>
                <option value="suspend">Suspend</option>
              </select>
            </Field>
            <div className="flex items-end">
              <Button type="submit" variant="primary" disabled={!autoGuest || !autoStorage} className="w-full">
                <Clock className="w-4 h-4" /> Save schedule
              </Button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 pt-1">
            <span className="text-xs text-[var(--text-soft)] mr-1">Days:</span>
            {DAY_LABELS.map(({ d, label }) => {
              const on = autoDays.includes(d);
              return (
                <button
                  key={d}
                  type="button"
                  onClick={() => toggleDay(d)}
                  className={cn(
                    'px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer',
                    on
                      ? 'bg-cyan-400/15 border-cyan-400/40 text-cyan-200'
                      : 'bg-[var(--panel-2)] border-[var(--border)] text-[var(--text-soft)]'
                  )}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </form>

        <div className="mt-5 pt-4 border-t border-[var(--border)] space-y-2">
          {automation?.policies?.length ? (
            automation.policies.map((p) => (
              <div key={p.id} className="flex flex-wrap items-center justify-between gap-3 p-3 rounded-xl bg-[var(--panel-2)] border border-[var(--border)]">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <strong className="text-sm text-[var(--text)]">{p.label || `Guest ${p.vmid}`}</strong>
                    <Badge tone={p.enabled ? 'green' : 'slate'}>{p.enabled ? 'Active' : 'Paused'}</Badge>
                  </div>
                  <div className="text-xs text-[var(--text-muted)] mt-0.5">
                    {(p.type || 'qemu').toUpperCase()} {p.vmid} → {p.storage} · {p.time} {zone} · {formatDays(p.days)}
                  </div>
                  <LastRun policy={p} refreshKey={refreshKey} />
                </div>
                <div className="flex items-center gap-2">
                  <Button size="sm" variant="secondary" onClick={() => togglePolicy(p.id, p.enabled)}>
                    {p.enabled ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                    {p.enabled ? 'Pause' : 'Resume'}
                  </Button>
                  <Button size="sm" variant="danger" onClick={() => deletePolicy(p.id)}>
                    <Trash2 className="w-3.5 h-3.5" />
                  </Button>
                </div>
              </div>
            ))
          ) : (
            <p className="text-xs text-[var(--text-muted)]">
              {automation
                ? 'No backup schedules yet — tap a preset above to get started.'
                : 'Saved schedules have not loaded. Press Refresh to try again.'}
            </p>
          )}
        </div>
      </Card>

      {!status?.webhookConfigured && (
        <Card className="border-cyan-400/20 bg-cyan-400/[0.04]">
          <CardHeader eyebrow="Phone Alerts (Optional)" title="Built-in Discord, ntfy & Telegram support" description="Set NEXUS_WEBHOOK_URL in /opt/nexus/.env (auto-detected by domain!)." />
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
            <div className="p-3 rounded-xl bg-[var(--panel-2)] border border-[var(--border)]">
              <strong className="text-[var(--text)] block mb-1">ntfy.sh (easiest, free)</strong>
              <code className="font-mono text-[11px] text-cyan-300 break-all">NEXUS_WEBHOOK_URL=https://ntfy.sh/your-secret-topic</code>
            </div>
            <div className="p-3 rounded-xl bg-[var(--panel-2)] border border-[var(--border)]">
              <strong className="text-[var(--text)] block mb-1">Discord</strong>
              <code className="font-mono text-[11px] text-cyan-300 break-all">NEXUS_WEBHOOK_URL=https://discord.com/api/webhooks/...</code>
            </div>
            <div className="p-3 rounded-xl bg-[var(--panel-2)] border border-[var(--border)]">
              <strong className="text-[var(--text)] block mb-1">Telegram</strong>
              <code className="font-mono text-[11px] text-cyan-300 break-all">NEXUS_WEBHOOK_URL=https://api.telegram.org/bot.../sendMessage</code>
              <span className="block text-[var(--text-soft)] mt-1">+ NEXUS_TELEGRAM_CHAT_ID=...</span>
            </div>
          </div>
        </Card>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card>
          <CardHeader eyebrow="Alert Centre" title="Threshold alerts" action={automation && <Badge tone={activeAlerts.length ? 'red' : 'green'}>{activeAlerts.length} active</Badge>} />
          {automation?.alerts?.length ? (
            <div className="space-y-2 max-h-80 overflow-y-auto">
              {automation.alerts.slice(0, 20).map((a: any) => (
                <div key={a.id} className="flex items-start justify-between gap-2 p-3 rounded-xl bg-[var(--panel-2)] border border-[var(--border)] text-xs">
                  <div>
                    <div className="font-semibold text-[var(--text)]">
                      {a.message || `${String(a.metric || '').toUpperCase()} ${a.value ?? ''}% ≥ ${a.threshold ?? ''}% (${a.node || ''}${a.target ? ` · ${a.target}` : ''})`}
                    </div>
                    <div className="text-[var(--text-soft)] mt-0.5">{formatDateTime(a.at || a.createdAt)}</div>
                  </div>
                  {!a.resolvedAt && !a.acknowledgedAt ? (
                    <Button size="sm" variant="secondary" onClick={() => ackAlert(a.id)}>
                      <Check className="w-3.5 h-3.5" /> Ack
                    </Button>
                  ) : (
                    <Badge tone={a.resolvedAt ? 'green' : 'slate'}>{a.resolvedAt ? 'Resolved' : 'Acked'}</Badge>
                  )}
                </div>
              ))}
            </div>
          ) : automation ? (
            <EmptyState title="All quiet" description="No threshold alerts triggered." />
          ) : (
            <EmptyState title="Alerts have not loaded" description="Press Refresh to try again." />
          )}
        </Card>

        <Card>
          <CardHeader
            eyebrow="Planner"
            title="Maintenance windows"
            description={
              status?.webhookConfigured
                ? 'Reminders only — never shuts down your host automatically.'
                : 'Notes only — no reminder is sent until a webhook is set, and your host is never shut down automatically.'
            }
          />
          <form onSubmit={saveWindow} className="grid grid-cols-2 gap-2.5 mb-3">
            <input className="nexus-input col-span-2" placeholder="Window label (e.g. Host updates)" value={mwLabel} onChange={(e) => setMwLabel(e.target.value)} required />
            <input className="nexus-input" type="datetime-local" value={mwStart} onChange={(e) => setMwStart(e.target.value)} required />
            <select className="nexus-input" value={mwDuration} onChange={(e) => setMwDuration(e.target.value)}>
              <option value="30">30 min</option>
              <option value="60">1 hour</option>
              <option value="120">2 hours</option>
              <option value="240">4 hours</option>
              <option value="480">8 hours</option>
            </select>
            <input className="nexus-input col-span-2" placeholder="Optional notes" value={mwNotes} onChange={(e) => setMwNotes(e.target.value)} />
            <Button type="submit" variant="secondary" disabled={!primaryNode} className="col-span-2">Plan window</Button>
          </form>
          <div className="space-y-2 max-h-64 overflow-y-auto">
            {(automation?.maintenanceWindows || []).map((w) => (
              <div key={w.id} className="flex items-center justify-between gap-2 p-2.5 rounded-xl bg-[var(--panel-2)] border border-[var(--border)] text-xs">
                <div className="min-w-0">
                  <div className="font-medium text-[var(--text)] truncate">{w.label}</div>
                  <div className="text-[var(--text-soft)]">{formatDateTime(w.startAt)} · {w.durationMinutes}m</div>
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  <Badge tone={w.status === 'completed' ? 'green' : ['cancelled', 'ended'].includes(windowState(w)) ? 'slate' : 'cyan'}>{windowState(w)}</Badge>
                  {w.status === 'scheduled' && (
                    <>
                      <button type="button" onClick={() => updateWindow(w.id, 'completed')} title="Mark completed" className="p-1.5 rounded-lg hover:bg-slate-500/15 text-emerald-300 cursor-pointer"><CheckCircle2 className="w-3.5 h-3.5" /></button>
                      <button type="button" onClick={() => updateWindow(w.id, 'cancelled')} title="Cancel window" className="p-1.5 rounded-lg hover:bg-slate-500/15 text-amber-300 cursor-pointer"><X className="w-3.5 h-3.5" /></button>
                    </>
                  )}
                  <button type="button" onClick={() => deleteWindow(w.id)} title="Delete window" className="p-1.5 rounded-lg hover:bg-slate-500/15 text-rose-300 cursor-pointer"><Trash2 className="w-3.5 h-3.5" /></button>
                </div>
              </div>
            ))}
          </div>
        </Card>
      </div>
    </div>
  );
}
