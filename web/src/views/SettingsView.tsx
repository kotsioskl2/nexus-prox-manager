import React, { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  KeyRound,
  LogOut,
  Palette,
  RefreshCw,
  ShieldCheck,
  Stethoscope,
  Upload,
} from 'lucide-react';
import { api, triggerUnauthorized } from '../lib/api';
import { cn } from '../lib/format';
import { copyText } from '../lib/clipboard';
import { ACCENTS, SURFACES, type AccentId, type DensityMode, type SurfaceTheme } from '../lib/theme';
import { Badge, Button, Card, CardHeader } from '../components/ui';
import type { ConfirmOptions, DiagnosticsResponse, StatusResponse } from '../types';

const RESET_PW_CMD = `read -r -s -p "New NEXUS password (12+ chars): " P && echo && test "\${#P}" -ge 12 && H="$(printf '%s' "$P" | pct exec <CT_ID> -- docker exec -i nexus-server-manager node --input-type=module -e "import { randomBytes, scryptSync } from 'node:crypto'; let p=''; process.stdin.setEncoding('utf8'); process.stdin.on('data',c=>p+=c); process.stdin.on('end',()=>{const s=randomBytes(16); console.log(s.toString('hex')+':'+scryptSync(p,s,64).toString('hex'))})")" && unset P && pct exec <CT_ID> -- bash -euo pipefail -c "cd /opt/nexus; grep -v '^APP_PASSWORD_HASH=' .env > .env.tmp; printf 'APP_PASSWORD_HASH=%s\\n' '$H' >> .env.tmp; mv .env.tmp .env; chmod 600 .env; ./run.sh start" && unset H && echo "DONE"`;

export function SettingsView({
  status,
  refreshIntervalMs,
  onChangeRefreshInterval,
  surface = 'dark',
  accent = 'sage',
  density = 'comfortable',
  onChangeSurface = () => {},
  onChangeAccent = () => {},
  onChangeDensity = () => {},
  onRefreshAll = () => {},
  confirm,
  toast,
}: {
  status: StatusResponse | null;
  refreshIntervalMs: number;
  onChangeRefreshInterval: (ms: number) => void;
  surface?: SurfaceTheme;
  accent?: AccentId;
  density?: DensityMode;
  onChangeSurface?: (s: SurfaceTheme) => void;
  onChangeAccent?: (a: AccentId) => void;
  onChangeDensity?: (d: DensityMode) => void;
  onRefreshAll?: () => void;
  confirm?: (opts: ConfirmOptions) => Promise<string | boolean | null>;
  toast: (msg: string, tone?: 'success' | 'error' | 'info') => void;
}) {
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState('');
  const [diagLoading, setDiagLoading] = useState(false);
  const [diag, setDiag] = useState<DiagnosticsResponse | null>(null);
  const [exporting, setExporting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [updateInfo, setUpdateInfo] = useState<{ currentVersion: string; latestVersion: string; updateAvailable: boolean; reachable: boolean; updateCommand: string } | null>(null);
  const [updateCheckFailed, setUpdateCheckFailed] = useState(false);

  useEffect(() => {
    api<any>('/api/update-check').then(setUpdateInfo).catch(() => setUpdateCheckFailed(true));
  }, []);

  async function testConn() {
    setTesting(true);
    setTestResult('Testing live connection…');
    try {
      const res = await api<any>('/api/connection/test', { method: 'POST', body: '{}' });
      const msg = res.demo
        ? 'Demo response received.'
        : `Connected to Proxmox ${res.version?.version || ''} · Nodes: ${(res.nodes || []).join(', ')}`;
      setTestResult(msg);
      toast(msg);
    } catch (err: any) {
      setTestResult(err.message);
      toast(err.message, 'error');
    } finally {
      setTesting(false);
    }
  }

  async function runDiag() {
    setDiagLoading(true);
    try {
      const res = await api<DiagnosticsResponse>('/api/diagnostics');
      setDiag(res);
      if (res.summary.errors) toast('Diagnostics found errors.', 'error');
      else toast('Diagnostics completed.');
    } catch (err: any) {
      toast(err.message, 'error');
    } finally {
      setDiagLoading(false);
    }
  }

  async function exportState() {
    setExporting(true);
    try {
      const res = await fetch('/api/export-state', { credentials: 'same-origin' });
      if (res.status === 401) {
        triggerUnauthorized();
        throw new Error('Please sign in to continue.');
      }
      if (!res.ok) throw new Error(`Export failed (${res.status}).`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `nexus-state-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast('Exported schedules, bookmarks, alerts, and audit log (no secrets).');
    } catch (err: any) {
      toast(err.message, 'error');
    } finally {
      setExporting(false);
    }
  }

  async function handleImportFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setImporting(true);
    try {
      const text = await file.text();
      // An export also holds the alerts and the history. They cannot be imported and only make the request too large.
      const { bookmarks, backupPolicies, maintenanceWindows } = JSON.parse(text);
      const res = await api<any>('/api/import-state', {
        method: 'POST',
        body: JSON.stringify({ bookmarks, backupPolicies, maintenanceWindows }),
      });
      const s = res?.summary || {};
      const parts = [s.bookmarks, s.backupPolicies, s.maintenanceWindows];
      const imported = parts.reduce((sum, part) => sum + (part?.imported || 0), 0);
      const skipped = parts.reduce((sum, part) => sum + (part?.skipped || 0), 0);
      toast(
        `Imported ${s.bookmarks?.imported || 0} bookmarks, ${s.backupPolicies?.imported || 0} policies, ${s.maintenanceWindows?.imported || 0} windows.` +
          (skipped ? ` Skipped ${skipped} (already here or not valid).` : ''),
        imported ? 'success' : 'info'
      );
      onRefreshAll();
    } catch (err: any) {
      toast(err?.message || 'Import failed. Check JSON file format.', 'error');
    } finally {
      setImporting(false);
    }
  }

  async function revokeOtherSessions() {
    if (confirm) {
      const ok = await confirm({
        title: 'Sign out other devices?',
        message: 'Revoke all existing sessions across phones and browsers. Your current browser will stay signed in with a fresh session.',
        confirmLabel: 'Sign out others',
        tone: 'amber',
      });
      if (!ok) return;
    }
    setRevoking(true);
    try {
      const res = await api<any>('/api/auth/logout-all', { method: 'POST', body: '{}' });
      // The server's count includes this browser's own old session, which it replaces with a fresh one.
      const others = Math.max(0, Number(res.revoked || 0) - 1);
      toast(
        res.demo
          ? 'Demo: session revocation simulated.'
          : `${others ? `Signed out ${others} other session${others === 1 ? '' : 's'}.` : 'No other sessions were signed in.'} This browser stays signed in.`
      );
      onRefreshAll();
    } catch (err: any) {
      toast(err.message, 'error');
    } finally {
      setRevoking(false);
    }
  }

  function copyResetCmd() {
    copyText(RESET_PW_CMD).then((copied) =>
      copied
        ? toast('Password reset command copied — run it in Proxmox host shell.')
        : toast('Could not copy automatically — select the command below.', 'info')
    );
  }

  const updateCmd =
    updateInfo?.updateCommand ||
    "pct exec <CT_ID> -- bash -c 'curl -fsSL https://raw.githubusercontent.com/kotsioskl2/nexus-prox-manager/main/quick-install.sh | bash'";

  return (
    <div className="space-y-6 animate-in">
      <div>
        <div className="font-mono text-[11px] uppercase tracking-[0.14em] accent-text mb-1">
          Configuration
        </div>
        <h1 className="text-3xl font-bold tracking-tight">
          Settings<span className="accent-text">.</span>
        </h1>
        <p className="text-sm text-[var(--text-muted)] mt-1">
          Appearance, connection health, data backup/import, sessions, diagnostics, and security posture.
        </p>
      </div>

      {/* Appearance Studio */}
      <Card>
        <CardHeader
          eyebrow="Appearance Studio"
          title="Colors, theme & density"
          description="Personalize NEXUS immediately — saved per browser with zero reloads."
          action={<Palette className="w-4 h-4 accent-text" />}
        />
        <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
          <div>
            <div className="text-xs font-medium text-[var(--text-muted)] mb-2.5">Surface theme</div>
            <div className="grid grid-cols-3 gap-2">
              {SURFACES.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => onChangeSurface(s.id)}
                  className={cn(
                    'flex flex-col items-center gap-2 p-2.5 rounded-xl border text-xs font-medium cursor-pointer transition-all',
                    surface === s.id
                      ? 'accent-pill'
                      : 'bg-[var(--panel-2)] border-[var(--border)] text-[var(--text-muted)] hover:text-[var(--text)]'
                  )}
                >
                  <span
                    className="w-7 h-7 rounded-full border border-white/20 shadow-inner"
                    style={{ background: s.preview }}
                  />
                  {s.id === 'oled' ? 'Carbon' : s.id === 'dark' ? 'Dark' : 'Paper'}
                </button>
              ))}
            </div>
          </div>

          <div>
            <div className="text-xs font-medium text-[var(--text-muted)] mb-2.5">Accent palette</div>
            <div className="grid grid-cols-3 gap-2">
              {ACCENTS.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  onClick={() => onChangeAccent(a.id)}
                  className={cn(
                    'flex items-center gap-2 px-2.5 py-2 rounded-xl border text-xs font-medium cursor-pointer transition-all',
                    accent === a.id
                      ? 'accent-pill'
                      : 'bg-[var(--panel-2)] border-[var(--border)] text-[var(--text-muted)] hover:text-[var(--text)]'
                  )}
                >
                  <span
                    className="w-4 h-4 rounded-full shrink-0"
                    style={{ background: `linear-gradient(135deg, ${a.swatch}, ${a.secondary})` }}
                  />
                  <span className="truncate">{a.label}</span>
                </button>
              ))}
            </div>
          </div>

          <div>
            <div className="text-xs font-medium text-[var(--text-muted)] mb-2.5">Layout density</div>
            <div className="grid grid-cols-2 gap-2">
              {(['comfortable', 'compact'] as DensityMode[]).map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => onChangeDensity(d)}
                  className={cn(
                    'min-h-[44px] rounded-xl border text-xs font-semibold capitalize cursor-pointer transition-all',
                    density === d
                      ? 'accent-btn'
                      : 'bg-[var(--panel-2)] border-[var(--border)] text-[var(--text-muted)] hover:text-[var(--text)]'
                  )}
                >
                  {d}
                </button>
              ))}
            </div>
            <p className="text-[11px] text-[var(--text-soft)] mt-2">
              Tip: click the palette icon in the top bar to switch colors from any screen.
            </p>
          </div>
        </div>
      </Card>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card>
          <CardHeader
            eyebrow="Connection"
            title="Proxmox VE & runtime"
            action={
              <Badge tone={!status ? 'slate' : status.demo ? 'amber' : status.pveConfigured ? 'green' : 'red'}>
                {!status ? 'Unknown' : status.demo ? 'Demo' : status.pveConfigured ? 'Configured' : 'Missing'}
              </Badge>
            }
          />
          <div className="divide-y divide-[var(--border)] text-sm mb-4">
            {[
              ['Mode', status?.mode || '—'],
              ['Proxmox Host', status?.host || '—'],
              ['Timezone (TZ)', status?.timezone || '—'],
              ['Alert Thresholds', status && `CPU ${status.alertCpuThreshold}% · RAM ${status.alertMemoryThreshold}% · Disk ${status.alertStorageThreshold ?? '—'}%`],
              ['Active Sessions', status?.activeSessions !== undefined ? String(status.activeSessions) : '—'],
              ['Docker Integration', status && (status.dockerConfigured ? 'Enabled' : 'Disabled')],
              ['Backup Server (PBS)', status && (status.pbsConfigured ? 'Configured' : 'Not configured')],
              ['Alert Webhook', status && (status.webhookConfigured ? `Configured (${status.webhookFormat || 'auto'})` : 'Not configured')],
              ['Snapshot Rollback', status && (status.snapshotRollbackEnabled ? 'Enabled' : 'Disabled')],
              ['Reverse Proxy Trust', status && (status.trustProxy ? 'Enabled' : 'Disabled')],
            ].map(([k, v]) => (
              <div key={String(k)} className="flex items-center justify-between py-2.5 gap-3 min-w-0">
                <span className="text-[var(--text-muted)] shrink-0">{k}</span>
                <strong className="font-mono text-xs text-[var(--text)] truncate max-w-[60%] text-right break-all">{v ?? '—'}</strong>
              </div>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="secondary" className="flex-1" onClick={testConn} disabled={testing}>
              <RefreshCw className={testing ? 'w-4 h-4 animate-spin' : 'w-4 h-4'} />
              Test Proxmox connection
            </Button>
            {!status?.demo && (
              <Button variant="amber" onClick={revokeOtherSessions} disabled={revoking}>
                <LogOut className="w-4 h-4" />
                {revoking ? 'Signing out…' : 'Sign out others'}
              </Button>
            )}
          </div>
          {testResult && <p className="text-xs text-[var(--text-muted)] mt-3">{testResult}</p>}
        </Card>

        <Card>
          <CardHeader eyebrow="Access Control" title="Security model" />
          <div className="space-y-3">
            {[
              ['Backend-only API tokens', 'Proxmox and PBS secrets never leave the server.'],
              ['Protected actions', 'Destructive commands require typed confirmation; forced stop is disabled by default.'],
              ['Private LAN / VPN', 'Keep port 8091 private and use HTTPS + COOKIE_SECURE=true for remote access.'],
              ['Hardened container', 'Non-root user, read-only root filesystem, dropped Linux capabilities.'],
            ].map(([t, d]) => (
              <div key={t} className="flex items-start gap-2.5 p-3 rounded-xl bg-[var(--panel-2)] border border-[var(--border)]">
                <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0 mt-0.5" />
                <div>
                  <div className="text-sm font-medium text-[var(--text)]">{t}</div>
                  <div className="text-xs text-[var(--text-muted)] mt-0.5">{d}</div>
                </div>
              </div>
            ))}
          </div>
          <a
            href="/setup.html"
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 text-xs font-medium accent-text hover:underline mt-4"
          >
            Open setup guide <ExternalLink className="w-3.5 h-3.5" />
          </a>
        </Card>

        <Card>
          <CardHeader
            eyebrow="Preferences"
            title="Live auto-refresh & backup/import"
            description="Export/import bookmarks, backup policies, and maintenance windows (zero secrets)."
          />
          <div className="space-y-4">
            <div>
              <div className="text-xs font-medium text-[var(--text-muted)] mb-2">Refresh interval</div>
              <div className="grid grid-cols-4 gap-2">
                {[
                  { ms: 5000, label: '5s' },
                  { ms: 15000, label: '15s' },
                  { ms: 30000, label: '30s' },
                  { ms: 0, label: 'Paused' },
                ].map((opt) => (
                  <button
                    key={opt.ms}
                    type="button"
                    onClick={() => onChangeRefreshInterval(opt.ms)}
                    className={cn(
                      'min-h-[38px] rounded-xl text-xs font-semibold border transition-colors cursor-pointer',
                      refreshIntervalMs === opt.ms
                        ? 'accent-btn'
                        : 'bg-[var(--panel-2)] border-[var(--border)] text-[var(--text-muted)] hover:text-[var(--text)]'
                    )}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <Button variant="secondary" onClick={exportState} disabled={exporting}>
                <Download className="w-4 h-4" /> {exporting ? 'Exporting…' : 'Export JSON'}
              </Button>
              <Button variant="secondary" onClick={() => fileInputRef.current?.click()} disabled={importing}>
                <Upload className="w-4 h-4" /> {importing ? 'Importing…' : 'Import JSON'}
              </Button>
              <input
                ref={fileInputRef}
                type="file"
                accept="application/json,.json"
                className="hidden"
                onChange={handleImportFile}
              />
            </div>
          </div>
        </Card>

        <Card>
          <CardHeader
            eyebrow="Updates"
            title="Version & 1-line updater"
            description="Checks GitHub for newer releases (cached 15 min, works safely offline). Replace <CT_ID> with your LXC ID."
            action={
              <Badge
                tone={
                  !updateInfo
                    ? 'slate'
                    : updateInfo.updateAvailable
                    ? 'amber'
                    : updateInfo.reachable
                    ? 'green'
                    : 'slate'
                }
              >
                {!updateInfo
                  ? updateCheckFailed
                    ? 'Check failed'
                    : 'Checking…'
                  : updateInfo.updateAvailable
                  ? `Update: v${updateInfo.latestVersion}`
                  : updateInfo.reachable
                  ? `Up to date · v${updateInfo.currentVersion}`
                  : `Offline · v${updateInfo.currentVersion}`}
              </Badge>
            }
          />
          <div className="space-y-3">
            <pre className="dark-surface p-3 rounded-xl bg-[#10110f] border border-[var(--border-strong)] text-[11px] font-mono text-[#c9d6cb] overflow-x-auto whitespace-pre-wrap break-all">
              {updateCmd}
            </pre>
            <Button
              size="sm"
              variant="secondary"
              onClick={() =>
                copyText(updateCmd).then((copied) =>
                  copied ? toast('Update command copied.') : toast('Copy the command above manually.', 'info')
                )
              }
            >
              <Copy className="w-3.5 h-3.5" /> Copy update command
            </Button>
          </div>
        </Card>

        <Card className="lg:col-span-2">
          <CardHeader
            eyebrow="Account"
            title="Change NEXUS password"
            description="Because NEXUS runs read-only and never mounts .env writable, change passwords from your Proxmox host shell. Adjust <CT_ID> to your Docker LXC ID."
            action={
              <Button size="sm" variant="secondary" onClick={copyResetCmd}>
                <Copy className="w-3.5 h-3.5" /> Copy
              </Button>
            }
          />
          <pre className="dark-surface p-3 rounded-xl bg-[#10110f] border border-[var(--border-strong)] text-[11px] font-mono text-[#c9d6cb] overflow-x-auto whitespace-pre-wrap break-all">
            {RESET_PW_CMD}
          </pre>
          <div className="flex items-center gap-2 text-[11px] text-[var(--text-soft)] mt-2.5">
            <KeyRound className="w-3.5 h-3.5 shrink-0" />
            Prompts silently (`read -s`) so the password never appears in shell history or logs.
          </div>
        </Card>
      </div>

      <Card>
        <CardHeader
          eyebrow="System Check"
          title="Deployment diagnostics"
          description="Read-only inspection of config, TLS, mounts, and persistent /data access — never exposes secret values."
          action={
            <Button variant="primary" size="sm" onClick={runDiag} disabled={diagLoading}>
              <Stethoscope className="w-3.5 h-3.5" /> {diagLoading ? 'Checking…' : 'Run diagnostics'}
            </Button>
          }
        />
        {diag ? (
          <div className="space-y-3">
            <div className="flex flex-wrap gap-2">
              <Badge tone="green">{diag.summary.passed} passed</Badge>
              <Badge tone="amber">{diag.summary.warnings} warnings</Badge>
              <Badge tone={diag.summary.errors ? 'red' : 'slate'}>{diag.summary.errors} errors</Badge>
            </div>
            <div className="divide-y divide-[var(--border)] rounded-xl border border-[var(--border)] overflow-hidden">
              {diag.checks.map((c) => (
                <div key={c.id} className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-4 py-3 bg-[var(--panel-2)] text-xs">
                  <span className="font-medium text-[var(--text)]">{c.label}</span>
                  <div className="flex items-center gap-2 sm:text-right">
                    <span className="text-[var(--text-muted)]">{c.detail}</span>
                    <Badge tone={c.status === 'ok' ? 'green' : c.status === 'warning' ? 'amber' : 'red'}>
                      {c.status}
                    </Badge>
                  </div>
                </div>
              ))}
            </div>
          </div>
        ) : (
          <div className="flex items-center gap-2 text-xs text-[var(--text-muted)] py-4">
            <ShieldCheck className="w-4 h-4 accent-text" />
            Click Run diagnostics to inspect this live deployment.
          </div>
        )}
      </Card>

      <p className="text-xs text-[var(--text-soft)]">
        © 2026–2027 kotsioskl2. NEXUS is free software under the{' '}
        <a className="accent-text underline" href="https://www.gnu.org/licenses/agpl-3.0.html" target="_blank" rel="noreferrer">AGPL-3.0 license</a>
        {' '}and comes without any warranty. See its{' '}
        <a className="accent-text underline" href="https://github.com/kotsioskl2/nexus-prox-manager" target="_blank" rel="noreferrer">source code</a>
        {' '}and the{' '}
        <a className="accent-text underline" href="/third-party-licenses.txt" target="_blank">licenses of the libraries it uses</a>.
      </p>
    </div>
  );
}
