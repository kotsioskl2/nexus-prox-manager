import React from 'react';
import { formatBytes } from '../../lib/format';
import { Badge, Card, CardHeader } from '../../components/ui';

function RuleTable({ title, scope }: { title: string; scope: any }) {
  const rules: any[] = Array.isArray(scope?.rules) ? scope.rules : [];
  return (
    <div>
      <div className="flex items-center justify-between gap-2 mb-2">
        <span className="font-mono text-[11px] uppercase tracking-wider text-[var(--text-soft)]">{title}</span>
        <Badge tone={scope?.enabled ? 'green' : 'slate'}>
          {scope?.errors?.options || scope?.errors?.rules ? 'No permission' : scope?.enabled ? 'Enabled' : 'Disabled'}
        </Badge>
      </div>
      {rules.length ? (
        <div className="overflow-x-auto rounded-xl border border-[var(--border)]">
          <table className="w-full text-left text-xs">
            <thead className="bg-white/[0.02] border-b border-[var(--border)] font-mono uppercase text-[var(--text-soft)]">
              <tr>
                <th className="px-3 py-2">Dir</th>
                <th className="px-3 py-2">Action</th>
                <th className="px-3 py-2">Proto/Port</th>
                <th className="px-3 py-2">Source</th>
                <th className="px-3 py-2">Comment</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {rules.slice(0, 20).map((r, i) => (
                <tr key={i}>
                  <td className="px-3 py-2 font-mono">{r.type || '—'}</td>
                  <td className="px-3 py-2"><Badge tone={r.action === 'ACCEPT' ? 'green' : r.action === 'DROP' ? 'red' : 'amber'}>{r.action || '—'}</Badge></td>
                  <td className="px-3 py-2 font-mono text-[var(--text-muted)]">{r.protocol || 'any'}{r.destinationPort ? `:${r.destinationPort}` : ''}</td>
                  <td className="px-3 py-2 font-mono text-[var(--text-muted)]">{r.source || 'any'}</td>
                  <td className="px-3 py-2 text-[var(--text-soft)]">{r.comment || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="text-xs text-[var(--text-soft)]">{scope?.errors?.rules || scope?.errors?.options || 'No rules configured.'}</p>
      )}
    </div>
  );
}

export function SystemTab({
  cluster,
  inventory,
  firewall,
  sdn,
  maintenance,
}: {
  cluster: any;
  inventory: any;
  firewall: any;
  sdn: any;
  maintenance: any;
}) {
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card>
          <CardHeader eyebrow="Cluster" title="Quorum, nodes & HA" />
          <div className="space-y-2 text-xs">
            {(cluster?.nodes || []).map((n: any) => (
              <div key={n.name} className="flex items-center justify-between p-3 rounded-xl bg-[var(--panel-2)] border border-[var(--border)]">
                <div>
                  <span className="font-semibold text-[var(--text)]">{n.name}</span>
                  {n.ip && <span className="font-mono text-[var(--text-soft)] ml-2">{n.ip}</span>}
                </div>
                <Badge tone={n.online ? 'green' : 'red'}>{n.online ? 'Online' : 'Offline'}</Badge>
              </div>
            ))}
            {(cluster?.haResources || []).length > 0 && (
              <div className="pt-3 mt-2 border-t border-[var(--border)] space-y-1.5">
                <div className="font-mono text-[10px] uppercase text-[var(--text-soft)]">HA Resources</div>
                {cluster.haResources.map((h: any, i: number) => (
                  <div key={i} className="flex items-center justify-between p-2 rounded-lg bg-[var(--panel-2)] border border-[var(--border)]">
                    <span className="font-mono text-[var(--text)]">{h.sid || h.id}</span>
                    <Badge tone="cyan">{h.state || 'managed'}</Badge>
                  </div>
                ))}
              </div>
            )}
            {!cluster?.nodes?.length && <p className="text-[var(--text-muted)]">Loading cluster state…</p>}
          </div>
        </Card>

        <Card>
          <CardHeader eyebrow="Network" title="Host interfaces" />
          <div className="space-y-2">
            {(inventory?.network || []).map((i: any) => (
              <div key={i.iface} className="flex items-center justify-between gap-2 p-3 rounded-xl bg-[var(--panel-2)] border border-[var(--border)] text-xs">
                <div className="min-w-0">
                  <div className="font-mono font-semibold text-[var(--text)]">{i.iface} <span className="text-[var(--text-soft)] font-normal">({i.type})</span></div>
                  <div className="text-[var(--text-muted)] truncate mt-0.5">
                    {i.address || i.method || '—'}
                    {i.gateway ? ` · gw ${i.gateway}` : ''}
                    {i.bridgePorts?.length ? ` · ports ${i.bridgePorts.join(',')}` : ''}
                    {i.vlanAware ? ' · VLAN-aware' : ''}
                  </div>
                </div>
                <Badge tone={i.active === true ? 'green' : i.active === false ? 'red' : 'slate'}>
                  {i.active === true ? 'Active' : i.active === false ? 'Down' : 'Unknown'}
                </Badge>
              </div>
            ))}
          </div>
        </Card>

        <Card>
          <CardHeader eyebrow="Physical Disks" title="Drives & SMART" />
          <div className="space-y-2">
            {(inventory?.disks || []).map((d: any) => (
              <div key={d.dev} className="flex items-center justify-between gap-2 p-3 rounded-xl bg-[var(--panel-2)] border border-[var(--border)] text-xs">
                <div className="min-w-0">
                  <div className="font-mono font-semibold text-[var(--text)]">{d.dev}</div>
                  <div className="text-[var(--text-soft)] truncate">{d.model || d.type} · {formatBytes(d.size)}</div>
                </div>
                <Badge tone={d.health === 'PASSED' ? 'green' : 'slate'}>{d.health || 'unknown'}</Badge>
              </div>
            ))}
          </div>
        </Card>

        <Card>
          <CardHeader eyebrow="SDN · Read Only" title="Zones & virtual networks" />
          <div className="space-y-2 text-xs">
            {(sdn?.zones || []).map((z: any) => (
              <div key={z.zone || z.id} className="flex items-center justify-between p-2.5 rounded-xl bg-[var(--panel-2)] border border-[var(--border)]">
                <span className="font-mono text-[var(--text)]">{z.zone || z.id}</span>
                <Badge tone="cyan">{z.type || 'zone'}</Badge>
              </div>
            ))}
            {(sdn?.vnets || []).map((v: any) => (
              <div key={v.vnet || v.id} className="flex items-center justify-between p-2.5 rounded-xl bg-[var(--panel-2)] border border-[var(--border)]">
                <div>
                  <span className="font-mono text-[var(--text)]">{v.vnet || v.id}</span>
                  {v.zone && <span className="text-[var(--text-soft)] ml-2">zone {v.zone}</span>}
                </div>
                <Badge tone="slate">{v.tag ? `VLAN ${v.tag}` : 'VNet'}</Badge>
              </div>
            ))}
            {!(sdn?.zones?.length || sdn?.vnets?.length) && <p className="text-[var(--text-muted)]">No SDN zones or VNets reported.</p>}
          </div>
        </Card>
      </div>

      <Card>
        <CardHeader eyebrow="Security Posture · Read Only" title="Firewall rules" />
        <div className="space-y-5">
          <RuleTable title="Cluster firewall" scope={firewall?.cluster} />
          <RuleTable title="Node firewall" scope={firewall?.host} />
        </div>
      </Card>

      <Card>
        <CardHeader eyebrow="Host Maintenance · Read Only" title="Services, APT updates & repositories" />
        <div className="flex flex-wrap gap-1.5 mb-4">
          {(inventory?.services || []).slice(0, 16).map((s: any) => (
            <Badge key={s.name} tone={s.state === 'running' ? 'green' : 'amber'}>
              {s.name}: {s.state}
            </Badge>
          ))}
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
          <div>
            <div className="font-mono text-[11px] uppercase tracking-wider text-[var(--text-soft)] mb-2">
              Pending Updates ({maintenance?.updates?.length ?? 0})
            </div>
            {(maintenance?.updates || []).length ? (
              <div className="space-y-1.5 max-h-56 overflow-y-auto">
                {maintenance.updates.slice(0, 30).map((u: any, i: number) => (
                  <div key={u.Package || u.package || i} className="flex justify-between gap-2 p-2 rounded-lg bg-[var(--panel-2)] border border-[var(--border)] font-mono">
                    <span className="text-[var(--text)] truncate">{u.Package || u.package}</span>
                    <span className="text-[var(--text-soft)] shrink-0">{u.Version || u.version || ''}</span>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-[var(--text-soft)]">{maintenance?.errors?.updates || 'No pending updates visible (may require Sys.Modify privilege).'}</p>
            )}
          </div>
          <div>
            <div className="font-mono text-[11px] uppercase tracking-wider text-[var(--text-soft)] mb-2">
              APT Repositories ({maintenance?.repositories?.length ?? 0})
            </div>
            {(maintenance?.repositories || []).length ? (
              <div className="space-y-1.5 max-h-56 overflow-y-auto">
                {maintenance.repositories.slice(0, 20).map((r: any, i: number) => (
                  <div key={i} className="flex items-center justify-between gap-2 p-2 rounded-lg bg-[var(--panel-2)] border border-[var(--border)]">
                    <span className="font-mono text-[var(--text-muted)] truncate">{r.name || r.path || r.uri || JSON.stringify(r).slice(0, 50)}</span>
                    <Badge tone={r.enabled === false ? 'slate' : 'green'}>{r.enabled === false ? 'Off' : 'On'}</Badge>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-[var(--text-soft)]">{maintenance?.errors?.repositories || 'No repositories returned.'}</p>
            )}
          </div>
        </div>
      </Card>
    </div>
  );
}
