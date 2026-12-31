import React, { useState } from 'react';
import { CheckCircle2, ExternalLink, RefreshCw, ShieldCheck, Stethoscope } from 'lucide-react';
import { api } from '../lib/api';
import { Badge, Button, Card, CardHeader } from '../components/ui';
import type { DiagnosticsResponse, StatusResponse } from '../types';

export function SettingsView({
  status,
  toast,
}: {
  status: StatusResponse | null;
  toast: (msg: string, tone?: 'success' | 'error' | 'info') => void;
}) {
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState('');
  const [diagLoading, setDiagLoading] = useState(false);
  const [diag, setDiag] = useState<DiagnosticsResponse | null>(null);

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
          Connection status, read-only diagnostics, and security posture.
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
              ['Webhook Alerts', status?.webhookConfigured ? 'Configured' : 'Not configured'],
              ['Snapshot Rollback', status?.snapshotRollbackEnabled ? 'Enabled' : 'Disabled'],
            ].map(([k, v]) => (
              <div key={String(k)} className="flex items-center justify-between py-2.5 gap-3">
                <span className="text-[var(--text-muted)]">{k}</span>
                <strong className="font-mono text-xs text-[var(--text)]">{v}</strong>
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
