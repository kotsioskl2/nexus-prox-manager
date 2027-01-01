import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import http from 'node:http';
import test from 'node:test';
import { HAS_TERMINAL, startFakeProxmox } from './fake-proxmox.js';
import { sleep, startNexus, wait } from './start-nexus.js';

const SKIP = spawnSync('openssl', ['version']).status === 0 ? false : 'openssl unavailable';
const SECRET = 'pve-secret-value-do-not-export-12345';
const TOKEN = 'nexus@pve!testtoken';

test('the Templates page against a live server', { skip: SKIP }, async t => {
  const pve = await startFakeProxmox({ idleMs: 1500, tokenId: TOKEN });
  const nexus = await startNexus({ APP_MODE: 'live', PVE_URL: pve.url, PVE_TOKEN_ID: TOKEN, PVE_TOKEN_SECRET: SECRET, PVE_CA_FILE: pve.caFile });
  const base = '/nodes/pve/templates';
  const container = { node: 'pve', template: 'local:vztmpl/debian-12-standard_12.7-1_amd64.tar.zst', name: 'web', cores: 2, memory: 2048, diskGb: 16, storage: 'local-lvm', bridge: 'vmbr0', rootPassword: 'a long root password' };
  const audit = async () => (await nexus.call('GET', '/audit')).body;
  t.after(async () => { await nexus.stop(); await pve.close(); });

  await t.test('needs a login and the same origin', async () => {
    for (const [method, route] of [['GET', base], ['GET', `${base}/library`], ['GET', `${base}/rights`], ['POST', `${base}/upload?storage=local&filename=a.tar.gz`], ['POST', `${base}/delete`], ['GET', '/deployments'], ['POST', '/deployments']]) {
      assert.equal((await nexus.call(method, route, method === 'POST' ? {} : undefined)).status, 401, `${method} ${route}`);
    }
    await nexus.login();
    for (const route of [`${base}/upload?storage=local&filename=a.tar.gz`, `${base}/delete`, '/deployments']) {
      assert.equal((await nexus.call('POST', route, {}, { Origin: 'https://evil.example' })).status, 403, route);
    }
    assert.deepEqual(pve.state.requests.filter(request => /^(POST|DELETE)|aplinfo|content|permissions/.test(request)), [], 'Proxmox heard nothing of any of this');
  });

  await t.test('lists, library and rights', async () => {
    assert.equal((await nexus.call('GET', base)).body.templates.length, 1);
    assert.equal((await nexus.call('GET', `${base}/library`)).body.items.length, 2);
    assert.deepEqual((await nexus.call('GET', `${base}/rights`)).body.missing, []);
    assert.equal((await nexus.call('GET', `${base}/nonsense`)).status, 404);
  });

  await t.test('passes an upload on and refuses a second file with the same name', async () => {
    const file = randomBytes(2 * 1024 * 1024 + 5);
    const sent = await nexus.call('POST', `${base}/upload?storage=local&filename=${encodeURIComponent('my file (2).tgz')}`, file);
    assert.deepEqual([sent.status, sent.body.volid, sent.body.task.startsWith('UPID:')], [202, 'local:vztmpl/my_file.tar.gz', true]);
    assert.equal(pve.state.uploads.at(-1).sha256, createHash('sha256').update(file).digest('hex'));
    await wait(async () => (await nexus.call('GET', base)).body.templates.some(item => item.name === 'my_file.tar.gz'), 'the new template');
    const check = await nexus.call('POST', `${base}/check`, { storage: 'local', filename: 'my_file.tar.gz', size: 5 });
    assert.deepEqual([check.status, check.body], [409, { error: 'my_file.tar.gz is already on local.', exists: true }]);
    assert.equal((await nexus.call('POST', `${base}/upload?storage=local&filename=my_file.tar.gz`, file)).status, 409);
    assert.equal((await nexus.call('POST', `${base}/upload?storage=local&filename=my_file.tar.gz&replace=1`, file)).status, 202);
  });

  await t.test('says why an upload is refused while the browser is still sending', async () => {
    const cookie = await nexus.login();
    const begin = (filename, size) => {
      const request = http.request({ host: '127.0.0.1', port: nexus.port, method: 'POST', path: `/api${base}/upload?storage=local&filename=${filename}`, headers: { Cookie: cookie, Origin: nexus.origin, 'Content-Length': size } });
      request.on('error', () => {});
      const answer = new Promise(resolve => request.on('response', async response => { let raw = ''; for await (const chunk of response) raw += chunk; resolve({ status: response.statusCode, body: JSON.parse(raw) }); }));
      return { request, answer };
    };
    const refused = begin('photo.jpg', 50_000_000);
    refused.request.write(randomBytes(1_000_000));
    assert.match((await refused.answer).body.error, /not a container template/);
    refused.request.destroy();

    // A phone that loses its connection leaves nothing behind, and its place is free again.
    for (let round = 0; round < 3; round++) {
      const before = pve.state.uploads.length;
      const lost = begin(`lost${round}.tar.gz`, 50_000_000);
      lost.request.write(randomBytes(3_000_000));
      await wait(() => pve.state.uploads.length > before, 'the upload to reach Proxmox');
      lost.request.destroy();
      await wait(() => pve.state.uploads.at(-1).aborted, 'Proxmox to drop it');
    }
    const waiting = [1, 2].map(number => begin(`slow${number}.tar.gz`, 50_000_000));
    for (const { request } of waiting) request.write(randomBytes(1000));
    await sleep(200);
    const third = await nexus.call('POST', `${base}/upload?storage=local&filename=third.tar.gz`, Buffer.from('x'));
    assert.deepEqual([third.status, third.body.error], [429, 'Two uploads are already running. Wait for one to finish.']);
    for (const { request } of waiting) request.destroy();
    await wait(async () => (await nexus.call('POST', `${base}/upload?storage=local&filename=third.tar.gz`, Buffer.from('x'))).status === 202, 'a free place');
  });

  await t.test('makes a container and runs commands in it', { skip: !HAS_TERMINAL && 'no terminal tool' }, async () => {
    const started = await nexus.call('POST', '/deployments', { ...container, commands: 'echo "it works"', cols: 50 });
    assert.equal(started.status, 202);
    const read = async () => (await nexus.call('GET', `/deployments/${started.body.id}`)).body;
    const job = await wait(async () => { const now = await read(); return now.state !== 'running' && now; }, 'the container', 20_000);
    assert.deepEqual([job.state, job.error, job.address, job.output.text], ['done', '', '192.168.1.57', 'it works\r\n']);
    assert.equal((await nexus.call('GET', '/deployments')).body.deployments[0].id, job.id);
    assert.deepEqual([(await nexus.call('POST', `/deployments/${job.id}/type`, { text: 'y' })).status, (await nexus.call('POST', `/deployments/${job.id}/stop`, {})).status], [409, 200]);
    assert.equal((await nexus.call('GET', '/deployments/00000000-0000-0000-0000-000000000000')).status, 404);
    assert.match((await nexus.call('POST', '/deployments', { ...container, name: '' })).body.error, /name/i);
  });

  await t.test('keeps an audit trail without secrets', async () => {
    const trail = JSON.stringify(await audit());
    for (const action of ['template.upload', 'guest.create.lxc', 'container.setup']) assert.ok(trail.includes(action), action);
    for (const secret of [container.rootPassword, SECRET, 'it works', 'PVEVNC']) assert.ok(!trail.includes(secret) && !nexus.logs().includes(secret), secret);
  });

  await t.test('explains a missing right', async () => {
    delete pve.state.rights['/']['VM.Allocate'];
    const rights = (await nexus.call('GET', `${base}/rights`)).body;
    assert.deepEqual(rights.missing.map(item => item.right), ['VM.Allocate']);
    assert.match(rights.command, /^\{ pveum role add NexusTemplates/);
    const { body } = await nexus.call('POST', '/deployments', container);
    const job = await wait(async () => { const now = (await nexus.call('GET', `/deployments/${body.id}`)).body; return now.state !== 'running' && now; }, 'the refusal');
    assert.match(job.error, /^Proxmox does not let NEXUS do this yet: the right VM\.Allocate on \/vms\/\d+ is missing\.$/);
  });
});
