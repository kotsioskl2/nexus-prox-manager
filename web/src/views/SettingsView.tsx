import React, { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  KeyRound,
  RefreshCw,
  ShieldCheck,
  Stethoscope,
} from 'lucide-react';
import { api, triggerUnauthorized } from '../lib/api';
import { Badge, Button, Card, CardHeader } from '../components/ui';
import type { DiagnosticsResponse, StatusResponse } from '../types';

const RESET_PW_CMD = `read -r -s -p "New NEXUS password (12+ chars): " P && echo && test "\${#P}" -ge 12 && H="$(printf '%s' "$P" | pct exec <CT_ID> -- docker exec -i nexus-server-manager node --input-type=module -e "import { randomBytes, scryptSync } from 'node:crypto'; let p=''; process.stdin.setEncoding('utf8'); process.stdin.on('data',c=>p+=c); process.stdin.on('end',()=>{const s=randomBytes(16); console.log(s.toString('hex')+':'+scryptSync(p,s,64).toString('hex'))})")" && unset P && pct exec <CT_ID> -- bash -euo pipefail -c "cd /opt/nexus; grep -v '^APP_PASSWORD_HASH=' .env > .env.tmp; printf 'APP_PASSWORD_HASH=%s\\n' '$H' >> .env.tmp; mv .env.tmp .env; chmod 600 .env; ./run.sh start" && unset H && echo "DONE"`;

export function SettingsView({
  status,
  refreshIntervalMs,
  onChangeRefreshInterval,
  toast,
}: {
  status: StatusResponse | null;
  refreshIntervalMs: number;
  onChangeRefreshInterval: (ms: number) => void;
  toast: (msg: string, tone?: 'success' | 'error' | 'info') => void;
}) {
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState('');
  const [diagLoading, setDiagLoading] = useState(false);
  const [diag, setDiag] = useState<DiagnosticsResponse | null>(null);
  const [exporting, setExporting] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<{ currentVersion: string; latestVersion: string; updateAvailable: boolean; reachable: boolean; updateCommand: string } | null>(null);

  useEffect(() => {
    api<any>('/api/update-check').then(setUpdateInfo).catch(() => {});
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
      toast(res.summary.errors ? 'Diagnostics found errors.' : 'Diagnostics completed.');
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

  function copyResetCmd() {
    navigator.clipboard?.writeText(RESET_PW_CMD)
      .then(() => toast('Password reset command copied — run it in Proxmox host shell.'))
      .catch(() => toast('Could not copy automatically — select the command below.', 'info'));
  }

  return (
    <div className="space-y-6 animate-in">
      <div>
        <div className="font-mono text-[11px] uppercase tracking-[0.14em] text-cyan-400 mb-1">
          Configuration
        </div>
        <h1 className="text-3xl font-bold tracking-tight">
          Settings<span className="text-cyan-400">.</span>
        </h1>
        <p className="text-sm text-[var(--text-muted)] mt-1">
          Connection status, refresh speed, data backup, diagnostics, and security posture.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card>
          <CardHeader
            eyebrow="Connection"
            title="Proxmox VE"
            action={
              <Badge tone={status?.demo ? 'amber' : status?.pveConfigured ? 'green' : 'red'}>
                {status?.demo ? 'Demo' : status?.pveConfigured ? 'Configured' : 'Missing'}
              </Badge>
            }
          />
          <div className="divide-y divide-[var(--border)] text-sm mb-4">
            {[
              ['Mode', status?.mode || '—'],
              ['Proxmox Host', status?.host || '—'],
              ['Docker Integration', status?.dockerConfigured ? 'Enabled' : 'Disabled'],
              ['Backup Server (PBS)', status?.pbsConfigured ? 'Configured' : 'Not configured'],
              ['Alert Webhook', status?.webhookConfigured ? `Configured (${status.webhookFormat || 'auto'})` : 'Not configured'],
              ['Snapshot Rollback', status?.snapshotRollbackEnabled ? 'Enabled' : 'Disabled'],
            ].map(([k, v]) => (
              <div key={String(k)} className="flex items-center justify-between py-2.5 gap-3 min-w-0">
                <span className="text-[var(--text-muted)] shrink-0">{k}</span>
                <strong className="font-mono text-xs text-[var(--text)] truncate max-w-[60%] text-right break-all">{v}</strong>
              </div>
            ))}
          </div>
          <Button variant="secondary" className="w-full" onClick={testConn} disabled={testing}>
            <RefreshCw className={testing ? 'w-4 h-4 animate-spin' : 'w-4 h-4'} />
            Test Proxmox connection
          </Button>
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
            className="inline-flex items-center gap-1.5 text-xs font-medium text-cyan-300 hover:text-cyan-200 mt-4"
          >
            Open setup guide <ExternalLink className="w-3.5 h-3.5" />
          </a>
        </Card>

        <Card>
          <CardHeader
            eyebrow="Preferences"
            title="Live auto-refresh & data export"
            description="Export downloads schedules, bookmarks, alerts, and audit logs (zero secrets)."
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
                    className={`min-h-[38px] rounded-xl text-xs font-semibold border transition-colors cursor-pointer ${
                      refreshIntervalMs === opt.ms
                        ? 'bg-cyan-400 text-slate-950 border-cyan-300'
                        : 'bg-[var(--panel-2)] border-[var(--border)] text-[var(--text-muted)] hover:text-[var(--text)]'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
            <Button variant="secondary" className="w-full" onClick={exportState} disabled={exporting}>
              <Download className="w-4 h-4" /> {exporting ? 'Exporting…' : 'Export NEXUS data backup (.json)'}
            </Button>
          </div>
        </Card>

        <Card>
          <CardHeader
            eyebrow="Updates"
            title="Version & 1-line updater"
            description="Checks GitHub for newer releases (cached 15 min, works safely offline). Adjust 101 if your LXC ID differs."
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
                  ? 'Checking…'
                  : updateInfo.updateAvailable
                  ? `Update: v${updateInfo.latestVersion}`
                  : updateInfo.reachable
                  ? `Up to date · v${updateInfo.currentVersion}`
                  : `Offline · v${updateInfo.currentVersion}`}
              </Badge>
            }
          />
          <div className="space-y-3">
            <pre className="dark-surface p-3 rounded-xl bg-[#070a10] border border-[var(--border-strong)] text-[11px] font-mono text-cyan-200 overflow-x-auto whitespace-pre-wrap break-all">
              {updateInfo?.updateCommand || "pct exec 101 -- bash -c 'curl -fsSL https://raw.githubusercontent.com/kotsioskl2/nexus-prox-manager/main/quick-install.sh | bash'"}
            </pre>
            <Button
              size="sm"
              variant="secondary"
              onClick={() =>
                navigator.clipboard
                  ?.writeText(updateInfo?.updateCommand || "pct exec 101 -- bash -c 'curl -fsSL https://raw.githubusercontent.com/kotsioskl2/nexus-prox-manager/main/quick-install.sh | bash'")
                  .then(() => toast('Update command copied.'))
                  .catch(() => toast('Copy the command above manually.', 'info'))
              }
            >
              <Copy className="w-3.5 h-3.5" /> Copy update command
            </Button>
          </div>
        </Card>

        <Card>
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
          <pre className="dark-surface p-3 rounded-xl bg-[#070a10] border border-[var(--border-strong)] text-[11px] font-mono text-cyan-200 overflow-x-auto whitespace-pre-wrap break-all">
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
            <ShieldCheck className="w-4 h-4 text-cyan-400" />
            Click Run diagnostics to inspect this live deployment.
          </div>
        )}
      </Card>
    </div>
  );
}
