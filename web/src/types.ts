export type ViewId =
  | 'overview'
  | 'compute'
  | 'templates'
  | 'docker'
  | 'storage'
  | 'power'
  | 'activity'
  | 'operations'
  | 'services'
  | 'settings';

export type OpsTab = 'backups' | 'automation' | 'system' | 'pbs' | 'audit';
export type DockerTab = 'containers' | 'stacks' | 'updates';

export interface HealthResponse {
  ok: boolean;
  mode: 'demo' | 'live';
  app: string;
  version?: string;
}

export interface StatusResponse {
  mode: 'demo' | 'live';
  demo: boolean;
  pveConfigured: boolean;
  pbsConfigured: boolean;
  connected: boolean | null;
  host: string;
  gameManagerUrl?: string;
  dockerConfigured: boolean;
  composeConfigured: boolean;
  snapshotRollbackEnabled: boolean;
  webhookConfigured: boolean;
  webhookFormat?: string;
  alertCpuThreshold: number;
  alertMemoryThreshold: number;
  alertStorageThreshold?: number;
  timezone?: string;
  pveTimeoutMs?: number;
  trustProxy?: boolean;
  activeSessions?: number;
}

export interface NodeDetails {
  cpu?: number;
  cpuinfo?: { model?: string; cpus?: number; cores?: number; sockets?: number };
  memory?: { used?: number; total?: number; free?: number };
  swap?: { used?: number; total?: number };
  rootfs?: { used?: number; total?: number; free?: number };
  uptime?: number;
  loadavg?: (number | string)[];
  pveversion?: string;
  kversion?: string;
}

export interface ProxmoxNode {
  node: string;
  type?: string;
  status?: string;
  cpu?: number;
  maxcpu?: number;
  mem?: number;
  maxmem?: number;
  uptime?: number;
  details?: NodeDetails | null;
  statusError?: string;
}

export interface ProxmoxResource {
  id: string;
  type: 'qemu' | 'lxc' | 'storage' | 'node' | string;
  node: string;
  vmid?: number;
  name?: string;
  status?: string;
  storage?: string;
  plugintype?: string;
  content?: string;
  cpu?: number;
  maxcpu?: number;
  mem?: number;
  maxmem?: number;
  disk?: number;
  maxdisk?: number;
  used?: number;
  total?: number;
  uptime?: number;
  netin?: number;
  netout?: number;
  template?: number;
}

export interface ProxmoxTask {
  upid: string;
  node?: string;
  type?: string;
  id?: string;
  user?: string;
  status?: string;
  starttime?: number;
  endtime?: number;
}

export interface OverviewResponse {
  connected: boolean;
  version?: { version?: string; release?: string; repoid?: string } | null;
  nodes: ProxmoxNode[];
  resources: ProxmoxResource[];
  tasks: ProxmoxTask[];
  /** Why the task list is empty, when Proxmox refused it. */
  tasksError?: string;
  fetchedAt: string;
  demo?: boolean;
}

export interface RrdSample {
  time: number;
  cpuPercent?: number | null;
  memoryPercent?: number | null;
  used?: number | null;
  total?: number | null;
  usedPercent?: number | null;
}

/** Computed by the server from every raw Proxmox sample, before thinning them out for the chart. */
export interface RrdSummary {
  cpuAvgPercent: number | null;
  cpuPeakPercent: number | null;
  memoryAvgPercent: number | null;
}

export interface RrdResponse {
  timeframe: string;
  samples: RrdSample[];
  summary?: RrdSummary;
}

export interface DiagnosticsCheck {
  id: string;
  label: string;
  status: 'ok' | 'warning' | 'error';
  detail: string;
}

export interface DiagnosticsResponse {
  mode?: string;
  summary: { total: number; passed: number; warnings: number; errors: number };
  checks: DiagnosticsCheck[];
}

export interface ToastItem {
  id: string;
  message: string;
  tone: 'success' | 'error' | 'info';
}

export interface ConfirmOptions {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'danger' | 'primary' | 'amber';
  expectedText?: string;
}

export interface AutomationPolicy {
  id: string;
  label?: string;
  node: string;
  type?: 'qemu' | 'lxc';
  vmid: number;
  storage: string;
  mode: string;
  time: string;
  days: number[];
  enabled: boolean;
  allowStopMode?: boolean;
  lastRunKey?: string | null;
  lastResult?: string | null;
  lastTask?: string | null;
  /** How Proxmox says the backup task ended; empty while it runs. */
  lastOutcome?: string | null;
  lastMessage?: string;
  lastRunAt?: string | null;
}

export interface MaintenanceWindow {
  id: string;
  node: string;
  label: string;
  startAt: string;
  durationMinutes: number;
  notes?: string;
  status: 'scheduled' | 'completed' | 'cancelled' | string;
}

export interface ThresholdAlert {
  id: string;
  key?: string;
  metric?: string;
  severity?: 'warning' | 'critical' | string;
  message: string;
  value?: number;
  threshold?: number;
  node?: string;
  pool?: string;
  active?: boolean;
  acknowledged?: boolean;
  acknowledgedAt?: string;
  resolvedAt?: string;
  createdAt?: string;
}

export interface AutomationResponse {
  /** How far the server's clock is ahead of UTC; an older server does not say. */
  utcOffsetMinutes?: number;
  policies: AutomationPolicy[];
  maintenanceWindows: MaintenanceWindow[];
  alerts: ThresholdAlert[];
  metrics?: { at: string; node?: string; cpu?: number; memoryPercent?: number }[];
  webhookConfigured?: boolean;
  webhookFormat?: string;
  thresholds?: { cpu?: number; memory?: number; storage?: number };
}

export interface Bookmark {
  id: string;
  name: string;
  url: string;
  description?: string;
  category: 'Apps' | 'Media' | 'Network' | 'Storage' | 'Tools' | string;
  icon: string;
  createdAt?: string;
  updatedAt?: string;
}

export interface AuditEvent {
  at: string;
  time?: string;
  actor?: string;
  action: string;
  target?: string;
  outcome?: string;
  detail?: string;
}

export interface DockerContainer {
  id: string;
  shortId?: string;
  name: string;
  image: string;
  state: string;
  status?: string;
  health?: string | null;
  composeProject?: string;
  ports?: { privatePort?: number; publicPort?: number; type?: string; ip?: string; display?: string }[] | string[];
}

export interface DockerStatus {
  available: boolean;
  /** NEXUS did not answer, so nothing is known about Docker. */
  failed?: boolean;
  name?: string;
  version?: string;
  apiVersion?: string;
  containers?: number;
  running?: number;
  stopped?: number;
  message?: string;
  demo?: boolean;
}

export interface ComposeProject {
  name: string;
  path?: string;
  fileName?: string;
  composeFile?: string;
  services?: { name?: string; service?: string; state?: string; health?: string; exitCode?: number; ports?: string[] }[];
  runningCount?: number;
  containerCount?: number;
}
