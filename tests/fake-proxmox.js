import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import { createMaskedBinaryFrame, extractFirstFrame, websocketAccept } from '../src/console-proxy.js';

/** PVE::Storage: the file names Proxmox accepts as container templates. */
const TEMPLATE_NAME = /[^/]+\.tar\.(gz|xz|zst|bz2)$/i;
const NODE = 'pve';
const FULL_RIGHTS = Object.fromEntries([
  'Datastore.Allocate', 'Datastore.AllocateSpace', 'Datastore.AllocateTemplate', 'Datastore.Audit', 'SDN.Use', 'SDN.Audit', 'Sys.AccessNetwork', 'Sys.Audit', 'Sys.Modify',
  'VM.Allocate', 'VM.Audit', 'VM.Config.CPU', 'VM.Config.Disk', 'VM.Config.Memory', 'VM.Config.Network', 'VM.Config.Options', 'VM.Console', 'VM.PowerMgmt', 'VM.Snapshot',
].map(right => [right, 1]));

/** A server frame: like a client frame, but without the mask. */
function frame(payload) {
  const masked = createMaskedBinaryFrame(payload, Buffer.alloc(4)); // a mask of zeros changes nothing
  const headerLength = masked.length - payload.length - 4;
  const header = Buffer.from(masked.subarray(0, headerLength));
  header[1] &= 0x7f;
  return Buffer.concat([header, payload]);
}

/**
 * Stands in for the Proxmox routes behind the Templates page. Where it matters it follows Proxmox's source:
 * the upload parser of pve-http-server (fixed order of fields, 5 silent seconds end an upload), the permission
 * checks of pve-storage and pve-container, and a terminal with a real shell behind it.
 */
export function createFakeProxmox({ idleMs = 5000, version = '9.1.2', tokenId = 'nexus@pve!testtoken', shell = 'bash --norc -i' } = {}) {
  const state = {
    version,
    /** Effective rights by path, as GET /access/permissions lists them for the token. */
    rights: { '/': { ...FULL_RIGHTS } },
    storages: [
      { storage: 'local', type: 'dir', content: 'backup,iso,vztmpl', active: 1, enabled: 1, total: 68e9, used: 7e9, avail: 60e9 },
      { storage: 'local-lvm', type: 'lvmthin', content: 'images,rootdir', active: 1, enabled: 1, total: 141e9, used: 100e9, avail: 41e9 },
    ],
    templates: [{ volid: 'local:vztmpl/debian-12-standard_12.7-1_amd64.tar.zst', content: 'vztmpl', size: 126_000_000, ctime: 1_750_000_000 }],
    library: [
      { template: 'debian-13-standard_13.1-2_amd64.tar.zst', package: 'debian-13-standard', section: 'system', os: 'debian-13', version: '13.1-2', type: 'lxc', headline: 'Debian 13 Trixie (standard)', description: 'A small Debian Trixie system including all standard packages.', infopage: 'https://pve.proxmox.com/wiki/Linux_Container', architecture: 'amd64' },
      { template: 'debian-12-turnkey-wordpress_18.2-1_amd64.tar.gz', package: 'turnkey-wordpress', section: 'turnkeylinux', os: 'debian-12', version: '18.2-1', type: 'lxc', headline: 'TurnKey WordPress', description: 'Blog publishing platform.', infopage: 'https://www.turnkeylinux.org/wordpress', architecture: 'amd64' },
    ],
    guests: new Map([[100, { name: 'files', status: 'running' }], [101, { name: 'media', status: 'running' }]]),
    /** What each task will say when it ends; anything else ends with "OK". */
    results: {},
    taskMs: 20,
    addresses: [{ name: 'lo', inet: '127.0.0.1/8' }, { name: 'eth0', 'hardware-address': 'bc:24:11:00:00:01', 'ip-addresses': [{ 'ip-address': 'fe80::1', 'ip-address-type': 'inet6', prefix: 64 }, { 'ip-address': '192.168.1.57', 'ip-address-type': 'inet', prefix: 24 }] }],
    requests: [],
    uploads: [],
    created: [],
    terminal: 'works',
    tasks: new Map(),
    shells: new Set(),
  };
  const tickets = new Map();

  const rightsAt = where => {
    const levels = where === '/' ? ['/'] : ['/', ...where.split('/').slice(1).map((_, i, parts) => `/${parts.slice(0, i + 1).join('/')}`)];
    return levels.reduce((rights, level) => state.rights[level] || (level === '/' ? {} : Object.fromEntries(Object.entries(rights).filter(([, passesOn]) => passesOn))), {});
  };
  const task = (kind, id, log = []) => {
    const number = (4096 + state.tasks.size).toString(16).padStart(8, '0').toUpperCase();
    const upid = `UPID:${NODE}:${number}:00C4D5E6:${Math.floor(Date.now() / 1000).toString(16).toUpperCase()}:${kind}:${id}:${tokenId}:`;
    state.tasks.set(upid, { kind, endsAt: Date.now() + state.taskMs, log, result: '' });
    return upid;
  };
  const refuse = (status, message) => Object.assign(new Error(message), { status });
  const need = (where, ...rights) => {
    const held = rightsAt(where);
    for (const right of rights) if (!(right in held)) throw refuse(403, `Permission check failed (${where}, ${right})`);
  };

  function answer(method, route, query, body) {
    let match;
    if (route === '/version') return { version: state.version, release: '9.1' };
    if (route === '/cluster/nextid') { let id = 100; while (state.guests.has(id)) id++; return String(id); }
    if (route === '/access/roles') return [{ roleid: 'Administrator', privs: Object.keys(FULL_RIGHTS).join(','), special: 1 }, { roleid: 'PVEAuditor', privs: 'Sys.Audit,VM.Audit' }];
    if (route === '/access/permissions') {
      const other = query.get('userid');
      if (other && other !== tokenId) { need('/access', 'Sys.Audit'); return state.userRights || { '/': FULL_RIGHTS }; }
      const one = query.get('path');
      if (one) return Object.keys(rightsAt(one)).length ? { [one]: rightsAt(one) } : {};
      return Object.fromEntries([...new Set(['/', '/access', '/nodes', '/sdn', '/storage', '/vms', ...Object.keys(state.rights)])].map(level => [level, rightsAt(level)]).filter(([, rights]) => Object.keys(rights).length));
    }
    if (route === '/cluster/resources') return [...state.guests].filter(([id]) => 'VM.Audit' in rightsAt(`/vms/${id}`)).map(([vmid, guest]) => ({ id: `lxc/${vmid}`, type: 'lxc', node: NODE, vmid, template: 0, maxcpu: 2, maxmem: 2 ** 31, ...guest }));
    if (route === `/nodes/${NODE}/storage`) return state.storages.filter(({ storage }) => ['Datastore.Audit', 'Datastore.AllocateSpace'].some(right => right in rightsAt(`/storage/${storage}`)));
    if (route === `/nodes/${NODE}/network`) return [{ iface: 'vmbr0', type: 'bridge', active: 1 }, { iface: 'enp1s0', type: 'eth', active: 1 }];
    if (route === `/nodes/${NODE}/status`) return { cpuinfo: { cpus: 8 }, memory: { total: 16e9, used: 6e9 } };
    if (route === `/nodes/${NODE}/aplinfo` && method === 'GET') return state.library;
    if (route === `/nodes/${NODE}/aplinfo`) {
      need(`/storage/${body.storage}`, 'Datastore.AllocateTemplate');
      if (!state.library.some(item => item.template === body.template)) throw refuse(400, 'no such template');
      task('download', '', ['downloading', ' 32768K ........ ........ 26% 93.2M 1s', ' 65536K ........ ........ 64% 93.2M 1s']);
      return finishWith(() => add(body.storage, body.template, 130_000_000));
    }
    if ((match = route.match(/^\/nodes\/pve\/storage\/([^/]+)\/content$/))) {
      need(`/storage/${match[1]}`, 'Datastore.Audit');
      return state.templates.filter(item => item.volid.startsWith(`${match[1]}:`) && (!query.get('content') || query.get('content') === item.content));
    }
    if ((match = route.match(/^\/nodes\/pve\/storage\/([^/]+)\/content\/(.+)$/)) && method === 'DELETE') {
      need(`/storage/${match[1]}`, 'Datastore.Allocate');
      const index = state.templates.findIndex(item => item.volid === match[2]);
      if (index < 0) throw refuse(500, `volume '${match[2]}' does not exist`);
      state.templates.splice(index, 1);
      return task('imgdel', match[1]);
    }
    if ((match = route.match(/^\/nodes\/pve\/storage\/([^/]+)\/download-url$/))) {
      need(`/storage/${match[1]}`, 'Datastore.AllocateTemplate');
      need(`/nodes/${NODE}`, 'Sys.AccessNetwork');
      if (body.content !== 'vztmpl' || !/^https?:\/\/.*/.test(body.url) || !TEMPLATE_NAME.test(body.filename)) throw refuse(400, 'wrong file extension');
      task('download', body.filename, [`downloading ${body.url}`, ' 32768K ........ 50% 93.2M 1s']);
      return finishWith(() => add(match[1], body.filename, 5_000_000));
    }
    if (route === `/nodes/${NODE}/lxc` && method === 'POST') {
      const id = Number(body.vmid);
      need(`/vms/${id}`, 'VM.Allocate', 'VM.Config.CPU', 'VM.Config.Disk', 'VM.Config.Memory', 'VM.Config.Network', 'VM.Config.Options');
      need(`/storage/${body.rootfs.split(':')[0]}`, 'Datastore.AllocateSpace');
      need(`/sdn/zones/localnetwork/${body.net0.match(/bridge=([^,]+)/)[1]}`, 'SDN.Use');
      if (body.password !== undefined && body.password.length < 5) throw refuse(400, 'Parameter verification failed.');
      if (state.guests.has(id) || state.takenOnce?.delete(id)) throw refuse(500, `unable to create CT ${id} - CT ${id} already exists on node '${NODE}'`);
      if (!state.templates.some(item => item.volid === body.ostemplate)) throw refuse(500, `volume '${body.ostemplate}' does not exist`);
      state.created.push(body);
      task('vzcreate', id, ['extracting archive …', 'Detected container architecture: amd64']);
      return finishWith(() => state.guests.set(id, { name: body.hostname, status: 'stopped' }));
    }
    if ((match = route.match(/^\/nodes\/pve\/lxc\/(\d+)\/(status\/start|interfaces|termproxy)$/))) {
      const id = Number(match[1]);
      const guest = state.guests.get(id);
      if (!guest) throw refuse(500, `Configuration file 'nodes/${NODE}/lxc/${id}.conf' does not exist`);
      if (match[2] === 'status/start') {
        need(`/vms/${id}`, 'VM.PowerMgmt');
        task('vzstart', id);
        return finishWith(() => { guest.status = 'running'; });
      }
      if (match[2] === 'interfaces') { need(`/vms/${id}`, 'VM.Audit'); return state.addresses; }
      need(`/vms/${id}`, 'VM.Console');
      const ticket = `PVEVNC:${randomBytes(12).toString('hex')}::${randomBytes(40).toString('base64')}`;
      const port = 5900 + tickets.size;
      tickets.set(ticket, { port, id });
      return { port, ticket, user: tokenId, upid: task('vncproxy', id) };
    }
    if ((match = route.match(/^\/nodes\/pve\/tasks\/([^/]+)(\/status|\/log)?$/))) {
      const entry = state.tasks.get(match[1]);
      if (!entry) throw refuse(500, 'unable to parse worker upid');
      if (method === 'DELETE') { entry.result ||= 'interrupted by signal'; return null; }
      if (match[2] === '/log') return entry.log.map((t, n) => ({ n: n + 1, t }));
      if (!entry.result && Date.now() < entry.endsAt) return { status: 'running' };
      return { status: 'stopped', exitstatus: endTask(entry) };
    }
    return undefined;
  }
  const add = (storage, name, size) => {
    const volid = `${storage}:vztmpl/${name}`;
    state.templates = [...state.templates.filter(item => item.volid !== volid), { volid, content: 'vztmpl', size, ctime: Math.floor(Date.now() / 1000) }];
  };
  const endTask = entry => {
    if (!entry.result) {
      entry.result = state.results[entry.kind] || 'OK';
      if (/^(OK|WARNINGS)/.test(entry.result)) entry.finish?.();
    }
    return entry.result;
  };
  /** Gives the newest task something to do when it ends well, whether or not anybody asks about it. */
  const finishWith = finish => {
    const [upid, entry] = [...state.tasks].at(-1);
    entry.finish = finish;
    setTimeout(() => endTask(entry), state.taskMs).unref();
    return upid;
  };

  const reply = (res, status, value, message = '') => {
    res.writeHead(status, message.slice(0, 200), { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(value));
  };

  /** file_upload_multipart() of pve-http-server, step by step. */
  function receiveUpload(req, res, storage) {
    const { socket } = req;
    const boundary = req.headers['content-type']?.match(/^multipart\/form-data;\s*boundary=(\S+)$/)?.[1];
    const size = Number(req.headers['content-length']);
    if (req.headers['transfer-encoding'] || !boundary || !size) return reply(res, 501, { message: 'upload without content length header not supported' }, 'Not Implemented');
    try { need(`/storage/${storage}`, 'Datastore.AllocateTemplate'); }
    catch (error) { reply(res, error.status, { data: null }, error.message); socket.end(); return undefined; }
    const delimiter = `--${boundary}\r\n`;
    const params = {};
    const hash = createHash('sha256');
    let buffer = Buffer.alloc(0);
    let phase = 1;
    let bytes = 0;
    let longestSilence = 0;
    let last = Date.now();
    socket.setTimeout(idleMs, () => socket.destroy());
    const entry = { storage, params, aborted: false };
    state.uploads.push(entry);
    req.on('data', chunk => {
      longestSilence = Math.max(longestSilence, Date.now() - last);
      last = Date.now();
      buffer = Buffer.concat([buffer, chunk]);
      if (phase === 1) {
        let text = buffer.toString('latin1');
        for (const name of ['content', 'checksum-algorithm', 'checksum']) {
          const field = text.match(new RegExp(`^${delimiter}Content-Disposition: form-data; name="${name}"\\r\\n\\r\\n([\\s\\S]*?)\\r\\n(?=${delimiter})`));
          if (!field) continue;
          params[name] = field[1];
          text = text.slice(field[0].length);
        }
        const file = text.match(new RegExp(`^${delimiter}Content-Disposition: (.*?); name="(.*?)"; filename="([^"]+)"[\\s\\S]*?\\r\\n\\r\\n`));
        if (!file) return;
        if (file[2] !== 'filename') return reply(res, 500, { data: null }, `wrong field name '${file[2]}' for file upload, expected 'filename'`);
        params.filename = file[3];
        buffer = Buffer.from(text.slice(file[0].length), 'latin1');
        phase = 2;
      }
      const end = buffer.indexOf(`\r\n--${boundary}--`);
      const data = buffer.subarray(0, end >= 0 ? end : Math.max(0, buffer.length - boundary.length - 8));
      hash.update(data);
      bytes += data.length;
      buffer = buffer.subarray(data.length);
      if (end < 0 || phase !== 2) return;
      phase = 3;
      socket.setTimeout(0);
      Object.assign(entry, { bytes, sha256: hash.digest('hex'), longestSilence });
      if (params.content !== 'vztmpl' || !TEMPLATE_NAME.test(params.filename)) return reply(res, 400, { errors: { filename: 'wrong file extension' } }, 'Parameter verification failed.');
      task('imgcopy', '');
      reply(res, 200, { data: finishWith(() => add(storage, params.filename, bytes)) });
    });
    req.on('close', () => { if (phase !== 3) entry.aborted = true; });
    return undefined;
  }

  /** Answers the request and returns true, or returns false for a route that only the caller knows. */
  async function handle(req, res) {
    const url = new URL(req.url, 'https://pve');
    const route = decodeURIComponent(url.pathname.replace(/^\/api2\/json/, ''));
    state.requests.push(`${req.method} ${route}`);
    const upload = route.match(/^\/nodes\/pve\/storage\/([^/]+)\/upload$/);
    if (upload) { receiveUpload(req, res, upload[1]); return true; }
    let raw = '';
    for await (const chunk of req) raw += chunk;
    try {
      const data = answer(req.method, route, url.searchParams, Object.fromEntries(new URLSearchParams(raw)));
      if (data === undefined) return false;
      reply(res, 200, { data });
    } catch (error) { reply(res, error.status || 500, { data: null }, error.message); }
    return true;
  }

  /** The terminal: one-time ticket, "OK", then a real shell in a real terminal. */
  function handleUpgrade(req, socket) {
    const url = new URL(req.url, 'https://pve');
    const entry = tickets.get(url.searchParams.get('vncticket'));
    socket.on('error', () => {});
    if (state.terminal === 'refused' || !entry || entry.port !== Number(url.searchParams.get('port'))) return socket.end('HTTP/1.1 401 permission denied - invalid PVEVNC ticket\r\nConnection: close\r\n\r\n');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${websocketAccept(req.headers['sec-websocket-key'])}\r\nSec-WebSocket-Protocol: binary\r\n\r\n`);
    let received = Buffer.alloc(0);
    let input = Buffer.alloc(0);
    let child = null;
    const send = data => { if (!socket.destroyed) socket.write(frame(data)); };
    socket.on('data', chunk => {
      received = Buffer.concat([received, chunk]);
      for (let next; (next = extractFirstFrame(received, 1024 * 1024));) {
        received = received.subarray(next.consumed);
        if (!child) {
          if (state.terminal === 'bad ticket' || next.payload.toString() !== `${tokenId}:${url.searchParams.get('vncticket')}\n`) return socket.destroy();
          send(Buffer.from('OK'));
          if (state.terminal === 'login') { child = { stdin: { write() {} }, kill() {} }; send(Buffer.from('\r\nDebian GNU/Linux 12 web tty1\r\n\r\nweb login: ')); continue; }
          child = spawn('script', ['-qf', '-E', 'always', '-c', shell, '/dev/null'], { stdio: ['pipe', 'pipe', 'ignore'], detached: true, env: { PATH: process.env.PATH, container: 'lxc', SHELL: '/bin/sh' } });
          state.shells.add(child);
          child.stdout.on('data', send);
          child.on('close', () => { state.shells.delete(child); socket.end(); });
          continue;
        }
        input = Buffer.concat([input, next.payload]);
        // termproxy: "0:LENGTH:text" is input, "1:COLUMNS:ROWS:" a new size, "2" a sign of life.
        for (;;) {
          const size = input.toString('latin1').match(/^1:(\d+):(\d+):/);
          const text = input.toString('latin1').match(/^0:(\d+):/);
          if (input[0] === 0x32) { input = input.subarray(1); continue; }
          if (size) { entry.size = [Number(size[1]), Number(size[2])]; state.size = entry.size; input = input.subarray(size[0].length); continue; }
          if (!text || input.length < text[0].length + Number(text[1])) break;
          child.stdin.write(input.subarray(text[0].length, text[0].length + Number(text[1])));
          input = input.subarray(text[0].length + Number(text[1]));
        }
      }
      return undefined;
    });
    socket.on('close', () => { if (child?.pid) { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* already gone */ } } });
    return undefined;
  }

  return { state, handle, handleUpgrade };
}

/** Real terminals need the `script` tool of util-linux, which every Linux has; macOS has a different one. */
export const HAS_TERMINAL = spawnSync('script', ['-qf', '-E', 'always', '-c', 'true', '/dev/null'], { stdio: 'ignore' }).status === 0;

/** Starts the stand-in on its own HTTPS address, with a fresh certificate that NEXUS has to check. */
export async function startFakeProxmox(options) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-fake-pve-'));
  const file = name => path.join(folder, name);
  fs.writeFileSync(file('openssl.cnf'), '[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\nCN=127.0.0.1\n[ext]\nbasicConstraints=critical,CA:TRUE\nsubjectAltName=IP:127.0.0.1\n');
  const made = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', file('key.pem'), '-out', file('cert.pem'), '-days', '1', '-config', file('openssl.cnf')], { encoding: 'utf8' });
  if (made.status !== 0) throw new Error(`openssl could not make a certificate: ${made.stderr || made.error?.message}`);
  const fake = createFakeProxmox(options);
  const server = https.createServer({ key: fs.readFileSync(file('key.pem')), cert: fs.readFileSync(file('cert.pem')) }, async (req, res) => {
    if (!await fake.handle(req, res)) { res.writeHead(501, 'Not implemented'); res.end('{"data":null}'); }
  });
  server.on('upgrade', fake.handleUpgrade);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return {
    ...fake,
    url: `https://127.0.0.1:${server.address().port}`,
    caFile: file('cert.pem'),
    close: () => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }),
  };
}
