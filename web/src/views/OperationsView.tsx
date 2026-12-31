import React, { useEffect, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { api } from '../lib/api';
import { formatDateTime } from '../lib/format';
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
  const primaryNode = nodes[0] || '';

  const [audit, setAudit] = useState<AuditEvent[]>([]);
  const [inventory, setInventory] = useState<any>(null);
  const [cluster, setCluster] = useState<any>(null);
  const [firewall, setFirewall] = useState<any>(null);
  const [sdn, setSdn] = useState<any>(null);
  const [maintenance, setMaintenance] = useState<any>(null);
  const [pbs, setPbs] = useState<any>(null);

  useEffect(() => {
    if (tab === 'audit') {
      api<any>('/api/audit').then((r) => setAudit(r.events || r.items || [])).catch(() => {});
    }
    if (tab === 'system' && primaryNode) {
      api(`/api/nodes/${encodeURIComponent(primaryNode)}/inventory`).then(setInventory).catch(() => {});
      api('/api/cluster/health').then(setCluster).catch(() => {});
      api(`/api/nodes/${encodeURIComponent(primaryNode)}/firewall`).then(setFirewall).catch(() => {});
      api(`/api/nodes/${encodeURIComponent(primaryNode)}/sdn`).then(setSdn).catch(() => {});
      api(`/api/nodes/${encodeURIComponent(primaryNode)}/maintenance`).then(setMaintenance).catch(() => {});
    }
    if (tab === 'pbs') {
      api('/api/pbs').then(setPbs).catch(() => {});
    }
  }, [tab, primaryNode]);

  const activeAlerts = (automation?.alerts || []).filter((a: any) => !a.resolvedAt && !a.acknowledgedAt);

  return (
    <div className="space-y-6 animate-in">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <div className="font-mono text-[11px] uppercase tracking-[0.14em] text-cyan-400 mb-1">
            Infrastructure Control
          </div>
          <h1 className="text-3xl font-bold tracking-tight">
            Operations<span className="text-cyan-400">.</span>
          </h1>
          <p className="text-sm text-[var(--text-muted)] mt-1">
            Snapshots, backups, retention review, automation, firewall, SDN, PBS, and audit logs.
          </p>
        </div>
        <Button variant="secondary" size="sm" onClick={onRefresh}>
          <RefreshCw className="w-3.5 h-3.5" /> Refresh
        </Button>
      </div>

      <SubTabs
        value={tab}
        onChange={onTabChange}
        tabs={[
          { id: 'backups', label: 'Backups' },
          { id: 'automation', label: 'Automation', badge: activeAlerts.length || automation?.policies?.length || undefined },
          { id: 'system', label: 'System & Network' },
          { id: 'pbs', label: 'Backup Server (PBS)' },
          { id: 'audit', label: 'Audit Log' },
        ]}
      />

      {tab === 'backups' && (
        <BackupsTab
          guests={guests}
          storages={storages}
          primaryNode={primaryNode}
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
        />
      )}

      {tab === 'pbs' && (
        <PbsTab
          pbs={pbs}
          nodes={nodes}
          storages={storages}
          toast={toast}
          confirm={confirm}
        />
      )}

      {tab === 'audit' && (
        <Card className="p-0 overflow-hidden">
          {audit.length ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[var(--border)] font-mono uppercase text-[var(--text-soft)] bg-white/[0.015]">
                  <tr>
                    <th className="px-5 py-3">Time</th>
                    <th className="px-4 py-3">Action</th>
                    <th className="px-4 py-3">Target</th>
                    <th className="px-5 py-3">Outcome</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {audit.slice(0, 80).map((e, i) => (
                    <tr key={i}>
                      <td className="px-5 py-3 text-[var(--text-soft)] whitespace-nowrap">{formatDateTime(e.time)}</td>
                      <td className="px-4 py-3 font-mono text-[var(--text)]">{e.action}</td>
                      <td className="px-4 py-3 font-mono text-[var(--text-muted)]">{e.target}</td>
                      <td className="px-5 py-3">
                        <Badge tone={e.outcome === 'accepted' || e.outcome === 'simulated' || e.outcome === 'sent' ? 'green' : 'amber'}>
                          {e.outcome}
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
