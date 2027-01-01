import React from 'react';
import { formatBytes } from '../../lib/format';
import { Badge, Card, CardHeader } from '../../components/ui';

type Tone = 'slate' | 'cyan' | 'green' | 'amber' | 'red';

/** Says why a list is empty or incomplete, so a failed read never looks like "nothing there". */
function Note({
  data,
  loading,
  error,
  empty,
}: {
  data: unknown;
  loading: boolean;
  error?: string | null;
  empty: string | false;
}) {
  const text = data ? error || empty : loading ? 'Loading…' : 'Could not be loaded from Proxmox.';
  return text ? <p className="text-xs text-[var(--text-muted)]">{text}</p> : null;
}

/** " (3)", or nothing when the list could not be read. */
const countText = (list: unknown, error: unknown) => (Array.isArray(list) && !error ? ` (${list.length})` : '');

function smartTone(health: string): Tone {
  if (/^(passed|ok)$/i.test(health)) return 'green';
  return /fail/i.test(health) ? 'red' : 'slate';
}

/** Proxmox also lists services that are not installed or switched off on purpose; those are not a problem. */
function serviceTone(s: any): Tone {
  if (s.state === 'failed' || s['active-state'] === 'failed') return 'red';
  if (s.state === 'running' || s['active-state'] === 'active') return 'green';
  return /^(not-found|masked|disabled)$/.test(s['unit-state']) ? 'slate' : 'amber';
}

/**
 * A switch Proxmox does not mention has its default: off for the cluster, on for a node.
 * A node's firewall does nothing until the cluster firewall is on.
 */
function firewallState(scope: any, cluster: any): [Tone, string] {
  if (!scope || !cluster) return ['slate', 'Unknown'];
  if (scope.errors?.options || cluster.errors?.options) return ['amber', 'Unknown'];
  if (!cluster.enabled) return ['slate', scope === cluster ? 'Disabled' : 'Off (cluster firewall is disabled)'];
  if (scope.enabled === false) return ['slate', 'Disabled'];
  return scope.errors?.rules ? ['amber', 'Enabled (rules not readable)'] : ['green', 'Enabled'];
}

function RuleTable({ title, scope, cluster, loading }: { title: string; scope: any; cluster: any; loading: boolean }) {
  const rules: any[] = Array.isArray(scope?.rules) ? scope.rules : [];
  const [badgeTone, badgeLabel] = firewallState(scope, cluster);
  return (
    <div>
      <div className="flex items-center justify-between gap-2 mb-2">
        <span className="font-mono text-[11px] uppercase tracking-wider text-[var(--text-soft)]">{title}</span>
        <Badge tone={badgeTone}>{badgeLabel}</Badge>
      </div>
      {rules.length > 0 && (
        <div className="max-h-96 overflow-auto rounded-xl border border-[var(--border)]">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-500/[0.06] border-b border-[var(--border)] font-mono uppercase text-[var(--text-soft)]">
              <tr>
                <th className="px-3 py-2">Dir</th>
                <th className="px-3 py-2">Action</th>
                <th className="px-3 py-2">Proto/Port</th>
                <th className="px-3 py-2">Source</th>
                <th className="px-3 py-2">Comment</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[var(--border)]">
              {rules.map((r, i) => (
                <tr key={i}>
                  <td className="px-3 py-2 font-mono">{r.type || '—'}{r.interface ? ` (${r.interface})` : ''}</td>
                  <td className="px-3 py-2">
                    <Badge tone={r.enabled === false ? 'slate' : r.action === 'ACCEPT' ? 'green' : r.action === 'DROP' ? 'red' : 'amber'}>
                      {r.action || '—'}{r.enabled === false ? ' (off)' : ''}
                    </Badge>
                  </td>
                  <td className="px-3 py-2 font-mono text-[var(--text-muted)]">{r.macro || r.protocol || 'any'}{r.destinationPort ? `:${r.destinationPort}` : ''}</td>
                  <td className="px-3 py-2 font-mono text-[var(--text-muted)]">{r.source || 'any'}{r.destination ? ` → ${r.destination}` : ''}</td>
                  <td className="px-3 py-2 text-[var(--text-soft)]">{r.comment || '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <Note
        data={scope}
        loading={loading}
        error={scope?.errors?.options || scope?.errors?.rules}
        empty={!rules.length && 'No rules configured.'}
      />
    </div>
  );
}

export function SystemTab({
  cluster,
  inventory,
  firewall,
  sdn,
  maintenance,
  loading = false,
  error = '',
}: {
  cluster: any;
  inventory: any;
  firewall: any;
  sdn: any;
  maintenance: any;
  loading?: boolean;
  error?: string;
}) {
  const clusterMeta = cluster?.cluster;
  const haError = cluster?.errors?.haResources || cluster?.errors?.haStatus;
  return (
    <div className="space-y-4">
      {error && (
        <div className="text-xs px-3.5 py-2.5 rounded-xl border border-rose-400/30 bg-rose-500/10 text-rose-300">
          {error}
        </div>
      )}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card>
          <CardHeader
            eyebrow="Cluster"
            title="Quorum, nodes & HA"
            action={
              clusterMeta?.name || typeof clusterMeta?.quorate === 'boolean' ? (
                <div className="flex items-center gap-2">
                  {clusterMeta?.name && <Badge tone="slate">{clusterMeta.name}</Badge>}
                  {typeof clusterMeta?.quorate === 'boolean' && (
                    <Badge tone={clusterMeta.quorate ? 'green' : 'red'}>
                      {clusterMeta.quorate ? 'Quorate' : 'No quorum'}
                    </Badge>
                  )}
                </div>
              ) : undefined
            }
          />
          <div className="space-y-2 text-xs">
            {(cluster?.nodes || []).map((n: any) => (
              <div key={n.name} className="flex items-center justify-between p-3 rounded-xl bg-[var(--panel-2)] border border-[var(--border)]">
                <div>
                  <span className="font-semibold text-[var(--text)]">{n.name}</span>
                  {n.ip && <span className="font-mono text-[var(--text-soft)] ml-2">{n.ip}</span>}
                </div>
                <Badge tone={n.online ? 'green' : n.online === false ? 'red' : 'slate'}>
                  {n.online ? 'Online' : n.online === false ? 'Offline' : 'Unknown'}
                </Badge>
              </div>
            ))}
            {(cluster?.haResources || []).length > 0 && (
              <div className="pt-3 mt-2 border-t border-[var(--border)] space-y-1.5">
                <div className="font-mono text-[10px] uppercase text-[var(--text-soft)]">HA Resources</div>
                {cluster.haResources.map((h: any) => {
                  // The resource only holds the requested state; what the guest is doing now is in the HA status.
                  const state = cluster.haStatus?.find((s: any) => s.id === `service:${h.sid}`)?.state;
                  return (
                    <div key={h.sid} className="flex items-center justify-between p-2 rounded-lg bg-[var(--panel-2)] border border-[var(--border)]">
                      <span className="font-mono text-[var(--text)]">{h.sid}</span>
                      <Badge tone={!state ? 'slate' : /error|fence|recovery/.test(state) ? 'red' : state === 'started' ? 'green' : 'cyan'}>
                        {state || `Unknown (requested: ${h.state || 'started'})`}
                      </Badge>
                    </div>
                  );
                })}
              </div>
            )}
            <Note
              data={cluster}
              loading={loading}
              error={cluster?.errors?.status || (haError && `High availability: ${haError}`)}
              empty={!cluster?.nodes?.length && 'No cluster membership data available.'}
            />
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
            <Note
              data={inventory}
              loading={loading}
              error={inventory?.errors?.network}
              empty={!inventory?.network?.length && 'No network interfaces reported.'}
            />
          </div>
        </Card>

        <Card>
          <CardHeader eyebrow="Physical Disks" title="Drives & SMART" />
          <div className="space-y-2">
            {(inventory?.disks || []).map((d: any, i: number) => {
              const devPath = d.devpath || d.dev || `disk-${i}`;
              const health = String(d.smart?.health || d.health || 'unknown');
              return (
                <div key={devPath} className="flex items-center justify-between gap-2 p-3 rounded-xl bg-[var(--panel-2)] border border-[var(--border)] text-xs">
                  <div className="min-w-0">
                    <div className="font-mono font-semibold text-[var(--text)]">{devPath}</div>
                    <div className="text-[var(--text-soft)] truncate">
                      {d.model || d.type || 'disk'} · {formatBytes(d.size)}
                      {typeof d.smart?.temperature === 'number' && ` · ${d.smart.temperature} °C`}
                    </div>
                    {d.smartError && <div className="text-[var(--text-soft)] truncate">SMART not readable: {d.smartError}</div>}
                  </div>
                  <Badge tone={smartTone(health)}>{health}</Badge>
                </div>
              );
            })}
            <Note
              data={inventory}
              loading={loading}
              error={inventory?.errors?.disks}
              empty={!inventory?.disks?.length && 'No physical disks reported.'}
            />
          </div>
        </Card>

        <Card>
          <CardHeader eyebrow="SDN · Read Only" title="Zones & virtual networks" />
          <div className="space-y-2 text-xs">
            {(sdn?.zones || []).map((z: any) => (
              <div key={z.zone || z.id} className="flex items-center justify-between p-2.5 rounded-xl bg-[var(--panel-2)] border border-[var(--border)]">
                <span className="font-mono text-[var(--text)]">{z.zone || z.id} <span className="text-[var(--text-soft)]">({z.type || 'zone'})</span></span>
                <Badge tone={z.status === 'available' ? 'green' : z.status === 'error' ? 'red' : z.status ? 'amber' : 'slate'}>
                  {z.status || 'Unknown'}
                </Badge>
              </div>
            ))}
            {(sdn?.vnets || []).map((v: any) => (
              <div key={v.vnet || v.id} className="flex items-center justify-between p-2.5 rounded-xl bg-[var(--panel-2)] border border-[var(--border)]">
                <div>
                  <span className="font-mono text-[var(--text)]">{v.vnet || v.id}</span>
                  {v.zone && <span className="text-[var(--text-soft)] ml-2">zone {v.zone}</span>}
                </div>
                <Badge tone="slate">{v.tag ? `Tag ${v.tag}` : 'VNet'}</Badge>
              </div>
            ))}
            <Note
              data={sdn}
              loading={loading}
              error={sdn?.errors?.zones || sdn?.errors?.vnets || sdn?.errors?.nodeStatus}
              empty={!(sdn?.zones?.length || sdn?.vnets?.length) && 'No SDN zones or VNets reported.'}
            />
          </div>
        </Card>
      </div>

      <Card>
        <CardHeader eyebrow="Security Posture · Read Only" title="Firewall rules" />
        <div className="space-y-5">
          <RuleTable title="Cluster firewall" scope={firewall?.cluster} cluster={firewall?.cluster} loading={loading} />
          <RuleTable title="Node firewall" scope={firewall?.host} cluster={firewall?.cluster} loading={loading} />
        </div>
      </Card>

      <Card>
        <CardHeader eyebrow="Host Maintenance · Read Only" title="Services, APT updates & repositories" />
        <div className="flex flex-wrap gap-1.5 mb-4">
          {(inventory?.services || []).map((s: any) => (
            <Badge key={s.name} tone={serviceTone(s)}>
              {s.name}: {s['unit-state'] === 'not-found' ? 'not installed' : s.state || 'unknown'}
            </Badge>
          ))}
          <Note
            data={inventory}
            loading={loading}
            error={inventory?.errors?.services}
            empty={!inventory?.services?.length && 'No services reported.'}
          />
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
          <div>
            <div className="font-mono text-[11px] uppercase tracking-wider text-[var(--text-soft)] mb-2">
              Pending Updates{countText(maintenance?.updates, maintenance?.errors?.updates)}
            </div>
            {maintenance?.updates?.length > 0 && (
              <div className="space-y-1.5 max-h-56 overflow-y-auto">
                {maintenance.updates.map((u: any, i: number) => {
                  const versionText =
                    u.currentVersion && u.availableVersion
                      ? `${u.currentVersion} → ${u.availableVersion}`
                      : u.availableVersion || u.Version || u.version || '';
                  return (
                    <div key={i} className="flex justify-between gap-2 p-2 rounded-lg bg-[var(--panel-2)] border border-[var(--border)] font-mono">
                      <span className="text-[var(--text)] truncate">{u.Package || u.package}</span>
                      <span className="text-[var(--text-soft)] shrink-0">{versionText}</span>
                    </div>
                  );
                })}
              </div>
            )}
            <Note
              data={maintenance}
              loading={loading}
              error={maintenance?.errors?.updates}
              empty={!maintenance?.updates?.length && 'No pending updates in the current package list.'}
            />
          </div>
          <div>
            <div className="font-mono text-[11px] uppercase tracking-wider text-[var(--text-soft)] mb-2">
              APT Repositories{countText(maintenance?.repositories, maintenance?.errors?.repositories)}
            </div>
            {maintenance?.repositories?.length > 0 && (
              <div className="space-y-1.5 max-h-56 overflow-y-auto">
                {maintenance.repositories.map((r: any, i: number) => {
                  const parts = [
                    ...(Array.isArray(r.uris) ? r.uris : []),
                    ...(Array.isArray(r.suites) ? r.suites : []),
                    ...(Array.isArray(r.components) ? r.components : []),
                  ]
                    .filter(Boolean)
                    .join(' ');
                  const label = parts || r.name || r.path || r.uri || JSON.stringify(r).slice(0, 60);
                  return (
                    <div key={i} className="flex items-center justify-between gap-2 p-2 rounded-lg bg-[var(--panel-2)] border border-[var(--border)]">
                      <span className="font-mono text-[var(--text-muted)] truncate">{label}</span>
                      <Badge tone={r.enabled === false ? 'slate' : 'green'}>{r.enabled === false ? 'Off' : 'On'}</Badge>
                    </div>
                  );
                })}
              </div>
            )}
            <Note
              data={maintenance}
              loading={loading}
              error={maintenance?.errors?.repositories}
              empty={!maintenance?.repositories?.length && 'No repositories returned.'}
            />
          </div>
        </div>
      </Card>
    </div>
  );
}
