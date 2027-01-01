import React, { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { api } from '../lib/api';
import { formatDateTime, pickPrimaryNode } from '../lib/format';
import { Badge, Button, Card, EmptyState, SubTabs } from '../components/ui';
import { BackupsTab } from './ops/BackupsTab';
import { AutomationTab } from './ops/AutomationTab';
import { SystemTab } from './ops/SystemTab';
import { PbsTab } from './ops/PbsTab';
import type {
  AuditEvent,
  AutomationResponse,
  ConfirmOptions,
  OpsTab,
  OverviewResponse,
  StatusResponse,
} from '../types';

export function OperationsView({
  tab,
  onTabChange,
  status,
  overview,
  automation,
  onReloadAutomation,
  onRefresh,
  toast,
  confirm,
}: {
  tab: OpsTab;
  onTabChange: (tab: OpsTab) => void;
  status: StatusResponse | null;
  overview: OverviewResponse | null;
  automation: AutomationResponse | null;
  onReloadAutomation: () => void;
  onRefresh: () => void;
  toast: (msg: string, tone?: 'success' | 'error' | 'info') => void;
  confirm: (opts: ConfirmOptions) => Promise<string | boolean | null>;
}) {
  const guests = (overview?.resources || []).filter((r) => r.type === 'qemu' || r.type === 'lxc');
  const storages = (overview?.resources || []).filter((r) => r.type === 'storage');
  const nodes = (overview?.nodes || []).map((n) => n.node);
  const primaryNode = pickPrimaryNode(overview?.nodes)?.node || '';
  // Refresh must also reload what the open tab fetched itself, not only the overview.
  const [refreshKey, setRefreshKey] = useState(0);

  const [audit, setAudit] = useState<AuditEvent[]>([]);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditError, setAuditError] = useState('');
  const [inventory, setInventory] = useState<any>(null);
  const [cluster, setCluster] = useState<any>(null);
  const [firewall, setFirewall] = useState<any>(null);
  const [sdn, setSdn] = useState<any>(null);
  const [maintenance, setMaintenance] = useState<any>(null);
  const [systemLoading, setSystemLoading] = useState(false);
  const [systemError, setSystemError] = useState('');
  const [pbs, setPbs] = useState<any>(null);
  const [pbsLoading, setPbsLoading] = useState(false);
  const [pbsError, setPbsError] = useState('');

  useEffect(() => {
    let cancelled = false;
    if (tab === 'audit') {
      setAuditLoading(true);
      setAuditError('');
      api<any>('/api/audit')
        .then((r) => {
          if (!cancelled) setAudit(r.events || r.items || []);
        })
        .catch((err) => {
          if (!cancelled) setAuditError(err.message || 'Unable to load audit log.');
        })
        .finally(() => {
          if (!cancelled) setAuditLoading(false);
        });
    }
    if (tab === 'system' && primaryNode) {
      setSystemLoading(true);
      setSystemError('');
      const nodeEnc = encodeURIComponent(primaryNode);
      Promise.allSettled([
        api(`/api/nodes/${nodeEnc}/inventory`),
        api('/api/cluster/health'),
        api(`/api/nodes/${nodeEnc}/firewall`),
        api(`/api/nodes/${nodeEnc}/sdn`),
        api(`/api/nodes/${nodeEnc}/maintenance`),
      ])
        .then(([invR, clR, fwR, sdnR, maintR]) => {
          if (cancelled) return;
          setInventory(invR.status === 'fulfilled' ? invR.value : null);
          setCluster(clR.status === 'fulfilled' ? clR.value : null);
          setFirewall(fwR.status === 'fulfilled' ? fwR.value : null);
          setSdn(sdnR.status === 'fulfilled' ? sdnR.value : null);
          setMaintenance(maintR.status === 'fulfilled' ? maintR.value : null);
          if (
            invR.status === 'rejected' &&
            clR.status === 'rejected' &&
            fwR.status === 'rejected' &&
            sdnR.status === 'rejected' &&
            maintR.status === 'rejected'
          ) {
            setSystemError(clR.reason?.message || 'Unable to load system diagnostics.');
          }
        })
        .finally(() => {
          if (!cancelled) setSystemLoading(false);
        });
    }
    if (tab === 'pbs') {
      setPbsLoading(true);
      setPbsError('');
      api('/api/pbs')
        .then((res) => {
          if (!cancelled) setPbs(res);
        })
        .catch((err) => {
          if (!cancelled) {
            setPbs(null);
            setPbsError(err.message || 'Unable to load PBS status.');
          }
        })
        .finally(() => {
          if (!cancelled) setPbsLoading(false);
        });
    }
    return () => {
      cancelled = true;
    };
  }, [tab, primaryNode, refreshKey]);

  const activeAlerts = (automation?.alerts || []).filter((a: any) => !a.resolvedAt && !a.acknowledgedAt);
  const showPbs = Boolean(status?.pbsConfigured || status?.demo || tab === 'pbs');

  return (
    <div className="space-y-6 animate-in">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <div className="font-mono text-[11px] uppercase tracking-[0.14em] accent-text mb-1">
            Infrastructure Control
          </div>
          <h1 className="text-3xl font-semibold tracking-tight">
            Operations
          </h1>
          <p className="text-sm text-[var(--text-muted)] mt-1">
            Backups, automatic schedules, server health, and activity history.
          </p>
        </div>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => {
            onRefresh();
            setRefreshKey((k) => k + 1);
          }}
        >
          <RefreshCw className="w-3.5 h-3.5" /> Refresh
        </Button>
      </div>

      <SubTabs
        value={tab}
        onChange={onTabChange}
        tabs={[
          { id: 'backups', label: 'Backups' },
          {
            id: 'automation',
            label: 'Schedules',
            badge: activeAlerts.length
              ? `${activeAlerts.length} alert${activeAlerts.length === 1 ? '' : 's'}`
              : automation?.policies?.length || undefined,
          },
          { id: 'system', label: 'Server Health' },
          ...(showPbs ? [{ id: 'pbs' as OpsTab, label: 'Backup Server' }] : []),
          { id: 'audit', label: 'History' },
        ]}
      />

      {tab === 'backups' && (
        <BackupsTab
          guests={guests}
          storages={storages}
          primaryNode={primaryNode}
          refreshKey={refreshKey}
          onRefresh={onRefresh}
          toast={toast}
          confirm={confirm}
        />
      )}

      {tab === 'automation' && (
        <AutomationTab
          status={status}
          automation={automation}
          guests={guests}
          storages={storages}
          primaryNode={primaryNode}
          refreshKey={refreshKey}
          onReload={onReloadAutomation}
          toast={toast}
          confirm={confirm}
        />
      )}

      {tab === 'system' && (
        <SystemTab
          cluster={cluster}
          inventory={inventory}
          firewall={firewall}
          sdn={sdn}
          maintenance={maintenance}
          loading={systemLoading}
          error={systemError}
        />
      )}

      {tab === 'pbs' && (
        <PbsTab
          pbs={pbs}
          loading={pbsLoading}
          error={pbsError}
          nodes={nodes}
          primaryNode={primaryNode}
          storages={storages}
          toast={toast}
          confirm={confirm}
        />
      )}

      {tab === 'audit' && (
        <Card className="p-0 overflow-hidden">
          {auditLoading && !audit.length ? (
            <div className="p-6 text-sm text-[var(--text-muted)] text-center">Loading audit log…</div>
          ) : auditError ? (
            <div className="p-6">
              <EmptyState title="Unable to load audit log" description={auditError} />
            </div>
          ) : audit.length ? (
            <div className="overflow-x-auto">
              <p className="px-5 py-3 text-xs text-[var(--text-muted)]">
                Up to the last 80 requests made through NEXUS. “accepted” means the request went through, not that the Proxmox job
                behind it succeeded: see Activity for results.
              </p>
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[var(--border)] font-mono uppercase text-[var(--text-soft)] bg-slate-500/[0.06]">
                  <tr>
                    <th className="px-5 py-3">Time</th>
                    <th className="px-4 py-3">Actor</th>
                    <th className="px-4 py-3">Action</th>
                    <th className="px-4 py-3">Target</th>
                    <th className="px-5 py-3">Outcome</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {audit.slice(0, 80).map((e, i) => (
                    <tr key={`${e.at || e.time || i}-${e.action}-${i}`}>
                      <td className="px-5 py-3 text-[var(--text-soft)] whitespace-nowrap">{formatDateTime(e.at || e.time)}</td>
                      <td className="px-4 py-3 font-mono text-[var(--text-muted)] whitespace-nowrap">{e.actor || '—'}</td>
                      <td className="px-4 py-3 font-mono text-[var(--text)]">
                        <div>{e.action}</div>
                        {e.detail && <div className="font-sans text-[11px] text-[var(--text-soft)] mt-0.5">{e.detail}</div>}
                      </td>
                      <td className="px-4 py-3 font-mono text-[var(--text-muted)]">{e.target || '—'}</td>
                      <td className="px-5 py-3">
                        <Badge tone={e.outcome === 'accepted' || e.outcome === 'simulated' || e.outcome === 'sent' ? 'green' : e.outcome === 'rejected' || e.outcome === 'failed' ? 'red' : 'amber'}>
                          {e.outcome || '—'}
                        </Badge>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="p-6">
              <EmptyState title="No audit events yet" description="Actions requested through NEXUS are logged here." />
            </div>
          )}
        </Card>
      )}
    </div>
  );
}
