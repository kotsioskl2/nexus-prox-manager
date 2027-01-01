import { demoGuests, demoOverview } from './demo.js';
import { templateFileName } from './templates.js';

const MB = 1024 ** 2;
const MAX_DEMO_ITEMS = 30;

const system = (os, name, template, headline, description) => ({
  template, package: name, section: 'system', os, version: template.split('_')[1] || '', headline, description, infopage: 'https://www.proxmox.com',
});
const app = (name, title, description, version = '18.2-1') => ({
  template: `debian-12-turnkey-${name}_${version}_amd64.tar.gz`, package: `turnkey-${name}`, section: 'turnkeylinux', os: 'debian-12', version,
  headline: `TurnKey ${title}`, description, infopage: `https://www.turnkeylinux.org/${name}`,
});
const LIBRARY = [
  system('debian-13', 'debian-13-standard', 'debian-13-standard_13.1-2_amd64.tar.zst', 'Debian 13 Trixie (standard)', 'A small Debian Trixie system including all standard packages.'),
  system('debian-12', 'debian-12-standard', 'debian-12-standard_12.7-1_amd64.tar.zst', 'Debian 12 Bookworm (standard)', 'A small Debian Bookworm system including all standard packages.'),
  system('ubuntu-24.04', 'ubuntu-24.04-standard', 'ubuntu-24.04-standard_24.04-2_amd64.tar.zst', 'Ubuntu 24.04 Noble (standard)', 'A small Ubuntu 24.04 Noble Numbat system including all standard packages.'),
  system('ubuntu-22.04', 'ubuntu-22.04-standard', 'ubuntu-22.04-standard_22.04-1_amd64.tar.zst', 'Ubuntu 22.04 Jammy (standard)', 'A small Ubuntu 22.04 Jammy Jellyfish system including all standard packages.'),
  system('alpine', 'alpine-3.22-default', 'alpine-3.22-default_20250617_amd64.tar.xz', 'LXC default image for alpine 3.22 (20250617)', ''),
  system('archlinux', 'archlinux-base', 'archlinux-base_20240911-1_amd64.tar.zst', 'ArchLinux base image.', 'ArchLinux template with the base group and the openssh package installed.'),
  system('fedora', 'fedora-42-default', 'fedora-42-default_20250428_amd64.tar.xz', 'LXC default image for fedora 42 (20250428)', ''),
  system('rockylinux', 'rockylinux-9-default', 'rockylinux-9-default_20240912_amd64.tar.xz', 'LXC default image for rockylinux 9 (20240912)', ''),
  app('wordpress', 'WordPress', 'Blog publishing platform with a large library of plugins and themes.'),
  app('nextcloud', 'Nextcloud', 'Store your files, folders, contacts, photo galleries and calendars on a server of your own.'),
  app('fileserver', 'File Server', 'Simple network attached storage with a web file manager.'),
  app('mediaserver', 'Media Server', 'Jellyfin media server with a web file manager.'),
  app('gitea', 'Gitea', 'Lightweight self-hosted Git service.'),
  { template: 'proxmox-mail-gateway-9.0-standard_9.0-1_amd64.tar.zst', package: 'proxmox-mail-gateway-9.0-standard', section: 'mail', os: 'debian-13', version: '9.0-1', headline: 'Proxmox Mail Gateway 9.0', description: 'A full featured mail proxy for spam filtering and virus scanning.', infopage: 'https://www.proxmox.com' },
];

const stored = [{ name: 'debian-12-standard_12.7-1_amd64.tar.zst', size: 126 * MB, addedAt: 1_750_000_000 }];
const volid = name => `local:vztmpl/${name}`;
const store = (name, size = 130 * MB) => {
  if (!stored.some(item => item.name === name)) stored.push({ name, size, addedAt: Math.floor(Date.now() / 1000) });
  if (stored.length > MAX_DEMO_ITEMS) stored.splice(1, 1);
};

export const demoTemplates = {
  list: node => ({
    node, demo: true, enableCommand: '', errors: [],
    templates: stored.map(item => ({ volid: volid(item.name), storage: 'local', ...item })).sort((a, b) => a.name.localeCompare(b.name)),
    storages: [{ storage: 'local', avail: 130 * 1024 * MB, total: 150 * 1024 * MB }],
  }),
  library: node => ({ node, demo: true, items: LIBRARY }),
  rights: node => ({ node, demo: true, missing: [], command: '', canDelete: true, version: '9.1.2', terminal: true }),
  check({ filename, size, replace = false }) {
    const name = templateFileName(filename);
    const exists = stored.some(item => item.name === name);
    if (exists && !replace) throw Object.assign(new Error(`${name} is already on local.`), { exists: true });
    return { storage: 'local', name, size: Number(size), exists, volid: volid(name) };
  },
  add(name, size) {
    store(name, size);
    return { accepted: true, demo: true, task: 'demo-template-task', volid: volid(name) };
  },
  remove(id) {
    const index = stored.findIndex(item => volid(item.name) === id);
    if (index >= 0) stored.splice(index, 1);
    return { accepted: true, demo: true, task: 'demo-template-task' };
  },
};

const started = new Map();
const demoTask = (kind, seconds) => {
  const upid = `UPID:demo:${kind}:${Date.now()}`;
  started.set(upid, { kind, seconds, at: Date.now() });
  if (started.size > MAX_DEMO_ITEMS) started.delete(started.keys().next().value);
  return upid;
};

/** Plays the other end of the terminal: takes the commands the way a container would, but runs none of them. */
function demoShell({ onData }) {
  const say = (text, ms = 60) => setTimeout(() => onData(Buffer.from(text)), ms);
  let nonce = '';
  let typed = '';
  let running = null;
  say('root@demo:~# ');
  return {
    write(text) {
      if (running) {
        if (text !== '\x03') return;
        running.forEach(clearTimeout);
        say(`^C\r\nNEXUS-END-${nonce}:130:\r\n`);
        return;
      }
      typed += text;
      if (!nonce && typed.includes('\r')) {
        nonce = typed.match(/NEXUS-"READY"-([a-f0-9]+)/)?.[1] || '';
        typed = '';
        if (nonce) say(`NEXUS-READY-${nonce}\r\n`);
      } else if (typed.endsWith('\n.\n')) {
        const runner = Buffer.from(typed.slice(0, -3), 'base64').toString();
        const commands = Buffer.from(runner.match(/commands" <<'END'\n([\s\S]*?)\nEND\n/)?.[1] || '', 'base64').toString();
        const lines = commands.split('\n').filter(line => line.trim());
        say(`\r\nNEXUS-START-${nonce}\r\n`);
        running = [
          ...lines.map((line, index) => say(`\x1b[36m$ ${line}\x1b[0m\r\n`, 400 * (index + 1))),
          say(`\r\nDemo mode: these commands were only shown, not run.\r\n\r\nNEXUS-END-${nonce}:0:\r\n`, 400 * (lines.length + 2)),
        ];
      }
    },
    close() {},
  };
}

/** Stand-ins for the Proxmox steps of a new container, so the whole flow can be tried without a server. */
export const demoDeploymentActions = {
  hasTemplate: async ({ volid: id }) => stored.some(item => volid(item.name) === id),
  async download({ template }) {
    store(template);
    return demoTask('download', 4);
  },
  async task({ upid }) {
    const { kind, seconds, at } = started.get(upid) || { kind: 'task', seconds: 0, at: 0 };
    const share = Math.min(1, (Date.now() - at) / (seconds * 1000 || 1));
    const log = kind === 'download' ? [{ n: 1, t: 'Demo download, nothing is fetched' }, { n: 2, t: `  32768K ........ ........ ${Math.round(share * 100)}% 42M` }] : [{ n: 1, t: `Demo ${kind}, nothing is changed` }];
    return { status: share < 1 ? { status: 'running' } : { status: 'stopped', exitstatus: 'OK' }, log };
  },
  async stopTask() {},
  async create({ node, vmid, name, cores, memory, diskGb }) {
    const used = new Set(demoOverview().resources.map(item => item.vmid));
    if (used.has(vmid)) throw new Error(`Guest ID ${vmid} is already in use.`);
    let id = vmid ?? 204;
    while (used.has(id)) id++;
    demoGuests.push({ id: `lxc/${id}`, type: 'lxc', vmid: id, name, node, status: 'stopped', template: 0, cpu: 0, maxcpu: cores, mem: 0, maxmem: memory * MB, disk: 0.6 * 1024 * MB, maxdisk: diskGb * 1024 * MB, uptime: 0 });
    if (demoGuests.length > MAX_DEMO_ITEMS) demoGuests.shift();
    return { task: demoTask('create', 3), vmid: id };
  },
  async start({ vmid }) {
    const guest = demoGuests.find(item => item.vmid === vmid);
    if (guest) Object.assign(guest, { status: 'running', cpu: 0.02, mem: 48 * MB, uptime: 60 });
    return demoTask('start', 1);
  },
  addresses: async ({ vmid }) => [`192.168.1.${vmid % 250}`],
  openShell: async options => demoShell(options),
};
