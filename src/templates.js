import { randomBytes } from 'node:crypto';
import https from 'node:https';
import { config } from './config.js';
import { connectionError } from './net.js';
import { getCaCert, pveRequest, readAnswer, safeNodeName, safeStorageId, safeVmid } from './proxmox.js';

const MAX_ANSWER_BYTES = 1024 * 1024;
const contentOf = storage => String(storage.content || '').split(',').map(value => value.trim()).filter(Boolean);
const isActive = storage => storage?.storage && storage.active !== 0 && storage.active !== false && storage.enabled !== 0;
const bytesOrNull = value => (value !== null && value !== undefined && Number.isFinite(Number(value)) ? Number(value) : null);

/** The name Proxmox will give the file. Browsers add " (1)" to a second download, and some name a .tar.gz file .tgz. */
export function templateFileName(value) {
  const name = String(value ?? '').split(/[\\/]/).pop()
    .replace(/\s*\(\d+\)(?=\.|$)/g, '')
    .replace(/\.(tgz|txz|tzst|tbz2?)$/i, (_, short) => ({ g: '.tar.gz', x: '.tar.xz', z: '.tar.zst', b: '.tar.bz2' })[short[1].toLowerCase()])
    .replace(/\.tar\.(gz|xz|zst|bz2)$/i, ending => ending.toLowerCase())
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^[._-]+/, '');
  if (!/^[a-zA-Z0-9].*\.tar\.(gz|xz|zst|bz2)$/.test(name)) {
    throw new Error('This is not a container template. Its name has to end in .tar.gz, .tar.xz, .tar.zst or .tar.bz2.');
  }
  if (name.length > 140) throw new Error('The file name is too long. Rename it to 140 characters or fewer.');
  return name;
}

/** Templates that are already on the server, and the storages that can take more. */
export async function listTemplates(node) {
  const safeNode = safeNodeName(node);
  const storages = ((await pveRequest(`/nodes/${safeNode}/storage`)) || []).filter(isActive);
  const holders = storages.filter(item => contentOf(item).includes('vztmpl'));
  const errors = [];
  const lists = await Promise.all(holders.map(async ({ storage }) => {
    try {
      const items = await pveRequest(`/nodes/${safeNode}/storage/${encodeURIComponent(storage)}/content?content=vztmpl`);
      return (items || []).filter(item => item?.volid && item.content === 'vztmpl').map(item => ({
        volid: item.volid, name: item.volid.split('/').pop(), storage, size: bytesOrNull(item.size), addedAt: bytesOrNull(item.ctime),
      }));
    } catch (error) {
      errors.push(`${storage}: ${error.message}`);
      return [];
    }
  }));
  const folder = storages.find(item => ['dir', 'btrfs', 'nfs', 'cifs', 'cephfs'].includes(item.type));
  return {
    node,
    templates: lists.flat().sort((a, b) => a.name.localeCompare(b.name)),
    storages: holders.map(item => ({ storage: item.storage, avail: bytesOrNull(item.avail), total: bytesOrNull(item.total) }))
      .sort((a, b) => (b.avail ?? 0) - (a.avail ?? 0)),
    // The command that lets an existing storage hold templates, for a server where none does.
    enableCommand: !holders.length && folder ? `pvesm set ${folder.storage} --content ${[...contentOf(folder), 'vztmpl'].join(',')}` : '',
    errors,
  };
}

/** Everything Proxmox offers for download. Proxmox refreshes this list itself once a day. */
export async function getTemplateLibrary(node) {
  const items = await pveRequest(`/nodes/${safeNodeName(node)}/aplinfo`);
  const text = value => (typeof value === 'string' ? value.trim() : '');
  return {
    node,
    items: (items || []).filter(item => /^[a-zA-Z0-9][a-zA-Z0-9._+=~-]{0,139}$/.test(item?.template || '')).map(item => ({
      template: item.template, package: text(item.package), section: text(item.section), os: text(item.os), version: text(item.version),
      headline: text(item.headline).slice(0, 200), description: text(item.description).slice(0, 600),
      infopage: /^https?:\/\//.test(item.infopage || '') ? item.infopage : '',
    })),
  };
}

async function startedTask(path, options) {
  const task = await pveRequest(path, { ...options, timeoutMs: Math.max(30_000, config.requestTimeoutMs) });
  if (!String(task).startsWith('UPID:')) throw new Error('Proxmox did not start the task.');
  return task;
}

/** Let Proxmox download a template from its own library; Proxmox checks the file's checksum. */
export async function downloadTemplate({ node, storage, template }) {
  const safeStorage = safeStorageId(storage);
  if (typeof template !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._+=~-]{0,139}$/.test(template)) throw new Error('Choose a template from the library.');
  const task = await startedTask(`/nodes/${safeNodeName(node)}/aplinfo`, { method: 'POST', body: { storage: safeStorage, template } });
  return { accepted: true, task, volid: `${safeStorage}:vztmpl/${template}` };
}

/** Let Proxmox download a template from any web address. NEXUS itself never opens the link. */
export async function downloadTemplateFromLink({ node, storage, url, filename = '' }) {
  const safeStorage = safeStorageId(storage);
  let target;
  try { target = new URL(String(url || '').trim()); }
  catch { throw new Error('Paste a full link that starts with https://'); }
  if (!['http:', 'https:'].includes(target.protocol) || target.href.length > 2000) throw new Error('Paste a full link that starts with https://');
  let fromLink = target.pathname;
  try { fromLink = decodeURIComponent(fromLink); } catch { /* keep it as it is */ }
  const name = templateFileName(filename || fromLink);
  const task = await startedTask(`/nodes/${safeNodeName(node)}/storage/${encodeURIComponent(safeStorage)}/download-url`, {
    method: 'POST', body: { content: 'vztmpl', filename: name, url: target.href },
  });
  return { accepted: true, task, volid: `${safeStorage}:vztmpl/${name}` };
}

export async function deleteTemplate({ node, volid }) {
  const [, storage, name] = String(volid || '').match(/^([a-zA-Z0-9._-]{1,64}):vztmpl\/([^/\\\s\x00-\x1f]{1,200})$/) || [];
  if (!name || name.startsWith('.')) throw new Error('Choose a container template to delete.');
  const task = await pveRequest(`/nodes/${safeNodeName(node)}/storage/${encodeURIComponent(storage)}/content/${encodeURIComponent(volid)}`, { method: 'DELETE' });
  return { accepted: true, task: task || null };
}

/** Everything that would make an upload fail, checked before the phone sends hundreds of megabytes. */
export async function checkTemplateUpload({ node, storage, filename, size, replace = false }) {
  const name = templateFileName(filename);
  const bytes = Number(size);
  if (!Number.isSafeInteger(bytes) || bytes < 1) throw new Error('This file is empty.');
  const { templates, storages } = await listTemplates(node);
  const target = storages.find(item => item.storage === safeStorageId(storage));
  if (!target) throw new Error(`Storage ${storage} cannot hold container templates right now.`);
  if (target.avail !== null && bytes > target.avail) throw new Error(`The file does not fit on ${storage}: it needs ${gigabytes(bytes)}, and ${gigabytes(target.avail)} is free.`);
  const exists = templates.some(item => item.storage === storage && item.name === name);
  if (exists && !replace) throw Object.assign(new Error(`${name} is already on ${storage}.`), { exists: true });
  return { storage, name, size: bytes, exists, volid: `${storage}:vztmpl/${name}` };
}

const gigabytes = bytes => `${(bytes / 1024 ** 3).toFixed(1)} GB`;

/**
 * Passes an upload on to Proxmox as it arrives, without storing it here.
 * Proxmox drops an upload after 5 silent seconds, and a phone on Wi-Fi is often silent for longer.
 * So up to `reserveBytes` is held back and sent in small bits while nothing arrives.
 */
export function sendTemplateFile({ node, storage, name, size, source, reserveBytes = 1024 * 1024, trickleMs = 1000, silenceMs = 5 * 60_000 }) {
  return new Promise((resolve, reject) => {
    const boundary = `nexus${randomBytes(16).toString('hex')}`;
    const part = `--${boundary}\r\nContent-Disposition: form-data; name=`;
    const head = Buffer.from(`${part}"content"\r\n\r\nvztmpl\r\n${part}"filename"; filename="${name}"\r\nContent-Type: application/octet-stream\r\n\r\n`);
    const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
    const queue = [];
    let queued = 0;
    let received = 0;
    let complete = false;
    let blocked = false;
    let ended = false;
    let request = null;
    let settled = false;
    let lastSent = Date.now();
    let lastReceived = Date.now();

    const settle = (error, value) => {
      if (settled) return;
      settled = true;
      clearInterval(timer);
      if (!error) return resolve(value);
      request?.destroy();
      source.resume(); // whatever still arrives is thrown away
      reject(error);
    };
    const send = chunk => {
      blocked = !request.write(chunk);
      lastSent = Date.now();
    };
    const take = bytes => {
      const chunk = queue[0];
      const sent = chunk.subarray(0, bytes);
      if (sent.length === chunk.length) queue.shift(); else queue[0] = chunk.subarray(bytes);
      queued -= sent.length;
      return sent;
    };
    const forward = () => {
      if (settled) return;
      if (!request) {
        if (!complete && queued < reserveBytes) return;
        open();
      }
      while (!blocked && queued > (complete ? 0 : reserveBytes)) send(take(Infinity));
      if (complete && !queued && !ended) {
        ended = true;
        request.end(tail);
      } else if (queued > 2 * reserveBytes) source.pause();
      else if (source.isPaused()) {
        lastReceived = Date.now();
        source.resume();
      }
    };
    const open = () => {
      request = https.request(new URL(`/api2/json/nodes/${safeNodeName(node)}/storage/${encodeURIComponent(safeStorageId(storage))}/upload`, config.pveUrl), {
        method: 'POST',
        agent: false,
        headers: {
          Authorization: `PVEAPIToken=${config.tokenId}=${config.tokenSecret}`,
          Accept: 'application/json',
          'Content-Type': `multipart/form-data; boundary=${boundary}`,
          'Content-Length': head.length + size + tail.length,
        },
        ...(config.caFile ? { ca: getCaCert() } : {}),
      }, response => {
        let raw = '';
        response.setEncoding('utf8');
        response.on('data', chunk => { if (raw.length < MAX_ANSWER_BYTES) raw += chunk; });
        response.on('error', error => settle(connectionError(error, 'Proxmox')));
        response.on('end', () => {
          try {
            const { data } = readAnswer(response, raw);
            if (!String(data).startsWith('UPID:')) throw new Error('Proxmox did not save the file.');
            settle(null, data);
          } catch (error) { settle(error); }
        });
      });
      request.on('drain', () => { blocked = false; forward(); });
      // Proxmox may answer and hang up while the file is still on its way; give that answer a moment to arrive.
      request.on('error', error => setTimeout(() => settle(new Error(`Proxmox ended the upload early (${connectionError(error, 'Proxmox').message}).`)), 300));
      send(head);
    };
    const timer = setInterval(() => {
      const now = Date.now();
      if (!complete && now - lastReceived > silenceMs && !source.isPaused()) return settle(new Error('The upload stopped: no data arrived for a few minutes.'));
      if (request && (blocked || ended) && now - lastSent > silenceMs) return settle(new Error('Proxmox stopped answering during the upload.'));
      if (request && !complete && !blocked && queued && now - lastSent >= trickleMs) send(take(256));
    }, Math.min(trickleMs, 1000));

    if (source.destroyed) return settle(new Error('The upload was cut off.'));
    source.on('data', chunk => {
      if (settled) return;
      lastReceived = Date.now();
      received += chunk.length;
      queue.push(chunk);
      queued += chunk.length;
      forward();
    });
    source.once('end', () => {
      if (received !== size) return settle(new Error('The upload was cut off before the whole file arrived.'));
      complete = true;
      forward();
    });
    source.once('error', () => settle(new Error('The upload was cut off.')));
    source.once('close', () => { if (!complete) settle(new Error('The upload was cut off.')); });
  });
}

/** Addresses of a running container that other devices can use, IPv4 first. */
export async function getContainerAddresses({ node, vmid }) {
  const interfaces = await pveRequest(`/nodes/${safeNodeName(node)}/lxc/${safeVmid(vmid)}/interfaces`);
  const addresses = (interfaces || []).filter(item => item?.name !== 'lo').flatMap(item => (
    Array.isArray(item['ip-addresses']) ? item['ip-addresses'].map(entry => entry['ip-address']) : [item.inet, item.inet6]
  )).filter(Boolean).map(value => String(value).split('/')[0]);
  const usable = addresses.filter(value => !/^(127\.|169\.254\.|::1$|fe80:)/i.test(value));
  return [...new Set(usable)].sort((a, b) => a.includes(':') - b.includes(':'));
}

const CONTAINER_RIGHTS = ['VM.Allocate', 'VM.Audit', 'VM.Config.CPU', 'VM.Config.Disk', 'VM.Config.Memory', 'VM.Config.Network', 'VM.Config.Options', 'VM.PowerMgmt'];
/** Every right this page can use. Roles may only name rights that the Proxmox version knows. */
const ALL_RIGHTS = ['Datastore.AllocateSpace', 'Datastore.AllocateTemplate', 'Datastore.Audit', 'SDN.Use', 'Sys.AccessNetwork', 'Sys.Audit', ...CONTAINER_RIGHTS, 'VM.Console'];
const ROLE = 'NexusTemplates';

/** "/vms/102" → ["/vms", "/vms/102"] */
const levelsOf = path => path.split('/').slice(1).map((_, index, parts) => `/${parts.slice(0, index + 1).join('/')}`);

/**
 * Where a role has to be given so that it counts for `paths`. Normally "/" is enough, but in Proxmox
 * a permission on a deeper path replaces everything that would come from above it.
 */
export function grantLevels(listing, paths) {
  const levels = ['/'];
  for (const path of paths) {
    let inherited = listing['/'] || {};
    for (const level of levelsOf(path)) {
      const here = listing[level];
      if (!here) continue;
      const passedOn = Object.keys(inherited).filter(right => inherited[right]);
      const own = Object.keys(here);
      if (own.length !== passedOn.length || own.some(right => !passedOn.includes(right))) levels.push(level);
      inherited = here;
    }
  }
  return [...new Set(levels)];
}

/** One line for the Proxmox shell that gives the NEXUS token the rights it lacks and lets it keep the ones it has. */
export function rightsCommand({ tokenId, paths, listing = {}, userListing = null, known = null }) {
  const user = tokenId.split('!')[0];
  const tokenLevels = grantLevels(listing, paths);
  // A new entry on a deeper path replaces what the token had there, so the role also carries those rights.
  const kept = tokenLevels.slice(1).flatMap(level => Object.keys(listing[level])).filter(right => /^(VM|Datastore|SDN)\./.test(right));
  const rights = [...new Set([...ALL_RIGHTS, ...kept])].filter(right => !known || known.has(right)).sort();
  const quoted = `"${rights.join(' ')}"`;
  const grant = (level, who) => `pveum acl modify ${level} ${who} --roles ${ROLE}`;
  return [
    `{ pveum role add ${ROLE} --privs ${quoted} 2>/dev/null || pveum role modify ${ROLE} --privs ${quoted}; }`,
    ...(user === 'root@pam' ? [] : (userListing ? grantLevels(userListing, paths) : ['/']).map(level => grant(level, `--users '${user}'`))),
    ...tokenLevels.map(level => grant(level, `--tokens '${tokenId}'`)),
  ].join(' && ');
}

/**
 * Asks Proxmox which rights the NEXUS token has, so a missing one is explained before anything fails.
 * A right counts as missing only when Proxmox says so; an unanswered question is not a "no".
 */
export async function getTemplateRights(node) {
  const safeNode = safeNodeName(node);
  const ask = (path, fallback = null) => pveRequest(path).catch(() => fallback);
  const rightsOn = async path => {
    const answer = await ask(`/access/permissions?path=${encodeURIComponent(path)}`);
    return answer && new Set(Object.keys(answer[path] || {}));
  };
  const [storages, networks, nextId, listing, roles, version] = await Promise.all([
    ask(`/nodes/${safeNode}/storage`, []), ask(`/nodes/${safeNode}/network`, []), ask('/cluster/nextid', 999999999),
    ask('/access/permissions', {}), ask('/access/roles', []), ask('/version', {}),
  ]);
  const roomiest = kind => storages.filter(item => isActive(item) && contentOf(item).includes(kind))
    .sort((a, b) => (Number(b.avail) || 0) - (Number(a.avail) || 0))[0]?.storage;
  const bridge = networks.find(item => item.type === 'bridge' && item.iface)?.iface;
  const templatePath = ['/storage', roomiest('vztmpl')].filter(Boolean).join('/');
  const diskPath = ['/storage', roomiest('rootdir')].filter(Boolean).join('/');
  const guestPath = `/vms/${safeVmid(nextId)}`;
  const [major = 0, minor = 0] = String(version?.version || '').split(/[.-]/).map(Number);
  const needs = [
    { task: 'templates', path: templatePath, rights: ['Datastore.AllocateTemplate', 'Datastore.Audit'] },
    { task: 'create', path: diskPath, rights: ['Datastore.AllocateSpace'] },
    { task: 'create', path: guestPath, rights: CONTAINER_RIGHTS },
    ...(bridge && !(major < 8 && major) ? [{ task: 'create', path: `/sdn/zones/localnetwork/${bridge}`, rights: ['SDN.Use'] }] : []),
    { task: 'commands', path: guestPath, rights: ['VM.Console'] },
    { task: 'link', path: `/nodes/${safeNode}`, rights: ['Sys.AccessNetwork'] },
  ];
  const administrator = (roles || []).find(role => role?.roleid === 'Administrator');
  const known = administrator ? new Set(String(administrator.privs || '').split(/[,\s]+/).filter(Boolean)) : null;
  const held = new Map(await Promise.all([...new Set(needs.map(need => need.path))].map(async path => [path, await rightsOn(path)])));
  const root = listing?.['/'] || {};
  const missing = needs.flatMap(({ task, path, rights }) => rights
    .filter(right => held.get(path) && !held.get(path).has(right) && (!known || known.has(right)))
    // Two rights have a substitute that Proxmox accepts as well.
    .filter(right => !(right === 'Datastore.Audit' && held.get(path).has('Datastore.AllocateSpace')))
    .filter(right => !(right === 'Sys.AccessNetwork' && 'Sys.Audit' in root && 'Sys.Modify' in root))
    .map(right => ({ task, right, path })));
  const user = config.tokenId.split('!')[0];
  const userListing = missing.length && user !== 'root@pam' ? await ask(`/access/permissions?userid=${encodeURIComponent(user)}`) : null;
  return {
    node,
    missing,
    command: missing.length ? rightsCommand({ tokenId: config.tokenId, paths: [...new Set(missing.map(item => item.path))], listing: listing || {}, userListing, known }) : '',
    canDelete: Boolean(held.get(templatePath)?.has('Datastore.Allocate')),
    version: String(version?.version || ''),
    // API tokens can open terminals only since Proxmox 9.1; without a version number, just try.
    terminal: !major || major > 9 || (major === 9 && minor >= 1),
  };
}
