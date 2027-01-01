export interface StoredTemplate {
  volid: string;
  name: string;
  storage: string;
  size: number | null;
  addedAt: number | null;
}

export interface StoredTemplates {
  templates: StoredTemplate[];
  /** Storages that can hold templates, the one with the most free space first. */
  storages: { storage: string; avail: number | null; total: number | null }[];
  /** Proxmox command that lets a storage hold templates, when none does. */
  enableCommand: string;
  errors: string[];
}

/** A template Proxmox offers for download. */
export interface LibraryTemplate {
  template: string;
  package: string;
  section: string;
  os: string;
  version: string;
  headline: string;
  description: string;
  infopage: string;
}

export type TemplateTask = 'templates' | 'create' | 'commands' | 'link';

export interface TemplateRights {
  missing: { task: TemplateTask; right: string; path: string }[];
  command: string;
  canDelete: boolean;
  version: string;
  /** False when this Proxmox version cannot open terminals for NEXUS. */
  terminal: boolean;
}

export type StepId = 'download' | 'create' | 'start' | 'network' | 'commands';

/** A container being made, or one that was made since NEXUS started. */
export interface Deployment {
  id: string;
  node: string;
  vmid: number | null;
  name: string;
  template: string;
  state: 'running' | 'done' | 'failed' | 'stopped';
  createdAt: string;
  finishedAt: string | null;
  steps: {
    id: StepId;
    state: 'waiting' | 'running' | 'done' | 'skipped' | 'failed' | 'stopped';
    percent: number | null;
  }[];
  failedStep: string;
  error: string;
  address: string;
}

export interface DeploymentDetails extends Deployment {
  log: string[];
  result: { started: boolean; code?: number | null; failedLines?: number[]; manual?: string } | null;
  canType: boolean;
  stopping: boolean;
  started: boolean;
  output: { run: number; cols: number; rows: number; from: number; to: number; text: string };
}

/** One row on the page: a file on the server, or one that Proxmox can download. */
export interface TemplateChoice {
  file: string;
  title: string;
  detail: string;
  group: 'stored' | 'system' | 'app';
  /** A TurnKey app, which needs a few answers before it works. */
  app: boolean;
  stored: StoredTemplate | null;
  infopage: string;
}

const APT = { update: 'apt update\napt upgrade -y', install: 'apt install -y' };
const DNF = { update: 'dnf upgrade -y', install: 'dnf install -y' };
/** Common systems in the order they are listed, and how each one updates itself and installs programs. */
const SYSTEMS: Record<string, { name: string; note?: string; update: string; install: string }> = {
  debian: { name: 'Debian', note: 'Stable and widely used. A good first choice.', ...APT },
  ubuntu: { name: 'Ubuntu', note: 'Popular, with plenty of guides online.', ...APT },
  alpine: { name: 'Alpine', note: 'Tiny and quick. Installs programs with apk instead of apt.', update: 'apk update\napk upgrade', install: 'apk add' },
  fedora: { name: 'Fedora', ...DNF },
  rockylinux: { name: 'Rocky Linux', ...DNF },
  almalinux: { name: 'AlmaLinux', ...DNF },
  centos: { name: 'CentOS', ...DNF },
  opensuse: { name: 'openSUSE', update: 'zypper --non-interactive update', install: 'zypper --non-interactive install' },
  archlinux: { name: 'Arch Linux', update: 'pacman -Syu --noconfirm', install: 'pacman -S --noconfirm' },
  devuan: { name: 'Devuan', ...APT },
  openeuler: { name: 'openEuler', ...DNF },
  gentoo: { name: 'Gentoo', update: 'emerge --sync', install: 'emerge' },
};

const withoutEnding = (file: string) => file.replace(/\.tar\.\w+$/i, '');
/** Proxmox calls its files name_version_architecture.tar.xx. In any other file the name promises nothing. */
const isOfficial = (file: string) => /^[^_]+_[^_]+_(amd64|arm64|i386|armhf|all)\.tar\./i.test(file);
/** "debian-12-turnkey-wordpress_18.2-1_amd64.tar.gz" → "wordpress" */
const appName = (file: string) => /(?:^|-)turnkey-([a-z0-9-]+)/i.exec(file)?.[1].toLowerCase() || '';
function systemOf(file: string) {
  const [, id = '', version = ''] = /^([a-z]+)(?:-leap)?(?:-(\d+(?:\.\d+)*))?(?=[-_.]|$)/i.exec(file) || [];
  const system = SYSTEMS[id.toLowerCase()];
  return system && { ...system, id: id.toLowerCase(), version, stream: /^centos-\d+-stream/i.test(file) };
}

export function describeTemplate(file: string, library: LibraryTemplate[] = []): Pick<TemplateChoice, 'title' | 'detail' | 'app' | 'infopage'> {
  const app = appName(file);
  // An older version on the server still has the same package name as the current one in the list.
  const item = library.find((i) => i.template === file) || library.find((i) => i.package && file.startsWith(`${i.package}_`)) || (app ? library.find((i) => appName(i.template) === app) : undefined);
  const infopage = item?.infopage || '';
  const headline = (item?.headline || '').replace(/^TurnKey\s+/i, '');
  // Proxmox repeats the headline as the first line of some descriptions.
  const text = (item?.description || '').replace(/\s*\n\s*\.?\s*/g, ' ').trim();
  if (app) return { title: headline || app.charAt(0).toUpperCase() + app.slice(1), detail: text, app: true, infopage };
  const system = isOfficial(file) ? systemOf(file) : undefined;
  if (system) {
    return {
      title: [system.name, system.version, system.stream && 'Stream'].filter(Boolean).join(' '),
      detail: system.note || text,
      app: false,
      infopage,
    };
  }
  return { title: headline || withoutEnding(file), detail: text, app: false, infopage };
}

const isLongTermUbuntu = (version: string) => /^\d?[02468]\.04$/.test(version);

/** Every row for the page, in the order it is shown. */
export function listChoices(stored: StoredTemplate[], library: LibraryTemplate[]): TemplateChoice[] {
  const onServer = new Map(stored.map((item) => [item.name, item]));
  const mine = stored.map((item) => ({ file: item.name, group: 'stored' as const, stored: item, ...describeTemplate(item.name, library) }));
  const offered = library.map((item) => ({
    file: item.template,
    group: item.section === 'turnkeylinux' ? ('app' as const) : ('system' as const),
    stored: onServer.get(item.template) || null,
    ...describeTemplate(item.template, library),
  }));
  const order = Object.keys(SYSTEMS);
  const rank = (choice: TemplateChoice) => {
    const system = systemOf(choice.file);
    return { family: system ? order.indexOf(system.id) : order.length, settled: system?.id === 'ubuntu' && !isLongTermUbuntu(system.version) ? 1 : 0 };
  };
  const byName = (a: TemplateChoice, b: TemplateChoice) => a.title.localeCompare(b.title, undefined, { numeric: true });
  const bySystem = (a: TemplateChoice, b: TemplateChoice) => {
    const [x, y] = [rank(a), rank(b)];
    return x.family - y.family || x.settled - y.settled || byName(b, a); // newest version first
  };
  return [
    ...mine.sort(byName),
    ...offered.filter((choice) => choice.group === 'system').sort(bySystem),
    ...offered.filter((choice) => choice.group === 'app').sort(byName),
  ];
}

export function matchesSearch(choice: TemplateChoice, query: string): boolean {
  const text = `${choice.title} ${choice.file} ${choice.detail}`.toLowerCase();
  return query.toLowerCase().split(/\s+/).every((word) => text.includes(word));
}

export const updateExample = (file: string) => (systemOf(file) || APT).update;

/** Small systems lack many programs that guides take for granted. Finds the one the output complains about. */
export function missingProgram(output: string, file: string): { name: string; fix: string } | null {
  const name = /: ([\w.+-]+): (?:command )?not found/.exec(output)?.[1];
  return name ? { name, fix: `${(systemOf(file) || APT).install} ${name}` } : null;
}

/** A short name for the new container that no other guest has. */
export function suggestName(file: string, taken: string[]): string {
  const base = (appName(file) || (isOfficial(file) && systemOf(file)?.id) || withoutEnding(file))
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
    .replace(/-+$/, '') || 'container';
  const used = new Set(taken.map((name) => name.toLowerCase()));
  let name = base;
  for (let n = 2; used.has(name); n++) name = `${base}-${n}`;
  return name;
}

export const SIZES = [
  { id: 'small', label: 'Small', cores: 1, memory: 512, diskGb: 8 },
  { id: 'medium', label: 'Medium', cores: 2, memory: 2048, diskGb: 16 },
  { id: 'large', label: 'Large', cores: 4, memory: 4096, diskGb: 32 },
] as const;

/** "512 MB", "2 GB" */
export const memoryText = (mb: number) => (mb >= 1024 && mb % 256 === 0 ? `${mb / 1024} GB` : `${mb} MB`);
