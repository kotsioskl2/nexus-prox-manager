import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import { HAS_TERMINAL, startFakeProxmox } from './fake-proxmox.js';
import { sleep, wait } from './start-nexus.js';

const SKIP = spawnSync('openssl', ['version']).status === 0 ? false : 'openssl unavailable';
const TOKEN = 'nexus@pve!testtoken';
const SECRET = 'pve-secret-value-do-not-export-12345';
const ROOT_PASSWORD = 'a long root password';

const pve = SKIP ? null : await startFakeProxmox({ idleMs: 400, tokenId: TOKEN });
Object.assign(process.env, {
  APP_MODE: 'live', PVE_URL: pve?.url || 'https://127.0.0.1', PVE_TOKEN_ID: TOKEN, PVE_TOKEN_SECRET: SECRET, PVE_CA_FILE: pve?.caFile || '',
  PVE_TIMEOUT_MS: '4000', NEXUS_DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-templates-')),
});
const { config } = await import('../src/config.js');
const templates = await import('../src/templates.js');
const proxmox = await import('../src/proxmox.js');
const { createDeployments, explainFailure, manualCommand, validateDeployment } = await import('../src/deployments.js');
const { cleanCommands, openGuestShell, runInGuestShell } = await import('../src/guest-shell.js');
test.after(() => pve?.close());

/** What the browser sends: a stream of chunks that knows when it was cut off. */
function phone(chunks) {
  const stream = new PassThrough();
  const closed = new Promise(resolve => { stream.once('close', resolve); });
  (async () => {
    for (const chunk of chunks) {
      if (typeof chunk === 'number') await sleep(chunk);
      else if (chunk === 'lost') return stream.destroy();
      else if (!stream.write(chunk)) await Promise.race([closed, new Promise(resolve => { stream.once('drain', resolve); })]);
    }
    stream.end();
  })();
  return stream;
}
const sha256 = data => createHash('sha256').update(data).digest('hex');
const pieces = (data, size = 64 * 1024) => Array.from({ length: Math.ceil(data.length / size) }, (_, i) => data.subarray(i * size, (i + 1) * size));

test('template file names come out the way Proxmox accepts them', () => {
  const names = {
    'debian-12-standard_12.7-1_amd64.tar.zst': 'debian-12-standard_12.7-1_amd64.tar.zst',
    'debian-12 (1).tar.zst': 'debian-12.tar.zst',
    'debian-12.tar (2).zst': 'debian-12.tar.zst',
    'C:\\Users\\me\\my template.TGZ': 'my_template.tar.gz',
    '../../etc/passwd/Alpine ημέρα.tar.XZ': 'Alpine_.tar.xz',
  };
  for (const [given, expected] of Object.entries(names)) assert.equal(templates.templateFileName(given), expected);
  for (const bad of ['photo.jpg', 'disk.iso', 'archive.zip', '.tar.gz', '', null, `${'a'.repeat(150)}.tar.gz`]) assert.throws(() => templates.templateFileName(bad), /template|too long/);
});

test('templates on the server and in the Proxmox library', { skip: SKIP }, async () => {
  const list = await templates.listTemplates('pve');
  assert.deepEqual(list.templates.map(item => [item.name, item.storage, item.size]), [['debian-12-standard_12.7-1_amd64.tar.zst', 'local', 126_000_000]]);
  assert.deepEqual(list.storages.map(item => item.storage), ['local']);
  assert.deepEqual([list.errors, list.enableCommand], [[], '']);
  const { items } = await templates.getTemplateLibrary('pve');
  assert.deepEqual(items.map(item => item.headline), ['Debian 13 Trixie (standard)', 'TurnKey WordPress']);

  const [local] = pve.state.storages;
  local.content = 'backup,iso';
  const none = await templates.listTemplates('pve');
  local.content = 'backup,iso,vztmpl';
  assert.deepEqual([none.storages, none.enableCommand], [[], 'pvesm set local --content backup,iso,vztmpl']);
});

test('uploads', { skip: SKIP }, async t => {
  const file = randomBytes(3 * 1024 * 1024 + 17);
  const send = (chunks, options = {}) => templates.sendTemplateFile({ node: 'pve', storage: 'local', name: 'mine.tar.gz', size: file.length, source: phone(chunks), ...options });

  await t.test('arrive at Proxmox byte for byte', async () => {
    for (const reserveBytes of [1024 * 1024, 16 * 1024 * 1024]) { // smaller and larger than the file
      const task = await send(pieces(file), { reserveBytes });
      assert.match(task, /^UPID:.*:imgcopy:/);
      const { params, bytes, sha256: hash } = pve.state.uploads.at(-1);
      assert.deepEqual([{ ...params }, bytes, hash], [{ content: 'vztmpl', filename: 'mine.tar.gz' }, file.length, sha256(file)]);
    }
  });

  await t.test('survive a phone that goes silent for longer than Proxmox waits', async () => {
    const half = pieces(file);
    const pausing = [...half.slice(0, 30), 1500, ...half.slice(30)];
    await send(pausing, { trickleMs: 50 });
    const arrived = pve.state.uploads.at(-1);
    assert.equal(arrived.sha256, sha256(file));
    assert.ok(arrived.longestSilence < 300, `Proxmox heard nothing for ${arrived.longestSilence} ms`);
    // Without anything held back, the same pause ends the upload.
    await assert.rejects(send(pausing, { reserveBytes: 0, trickleMs: 50 }), /ended the upload early/);
  });

  await t.test('that stop halfway leave nothing behind', async () => {
    await assert.rejects(send([...pieces(file).slice(0, 30), 'lost']), /cut off/);
    await wait(() => pve.state.uploads.at(-1).aborted, 'Proxmox to drop the upload');
    await assert.rejects(send(pieces(file).slice(0, 30)), /cut off before the whole file/);
    await assert.rejects(send([file.subarray(0, 1024), 3000], { silenceMs: 200 }), /no data arrived/);
  });

  await t.test('say why Proxmox refused them', async () => {
    await assert.rejects(send(pieces(file), { name: 'mine.iso' }), /wrong file extension/);
    delete pve.state.rights['/']['Datastore.AllocateTemplate'];
    await assert.rejects(send(pieces(file)), /AllocateTemplate|ended the upload early/);
    pve.state.rights['/']['Datastore.AllocateTemplate'] = 1;
  });

  await t.test('are checked before the phone sends them', async () => {
    const check = input => templates.checkTemplateUpload({ node: 'pve', storage: 'local', filename: 'new.tar.gz', size: 5, ...input });
    assert.deepEqual(await check({}), { storage: 'local', name: 'new.tar.gz', size: 5, exists: false, volid: 'local:vztmpl/new.tar.gz' });
    const taken = { filename: 'debian-12-standard_12.7-1_amd64.tar.zst' };
    await assert.rejects(check(taken), error => error.exists === true && /already on local/.test(error.message));
    assert.equal((await check({ ...taken, replace: true })).exists, true);
    await assert.rejects(check({ size: 90e9 }), /does not fit on local: it needs 83\.8 GB, and 55\.9 GB is free/);
    await assert.rejects(check({ size: 0 }), /empty/);
    await assert.rejects(check({ storage: 'local-lvm' }), /cannot hold container templates/);
    await assert.rejects(check({ filename: 'photo.jpg' }), /not a container template/);
  });
});

test('downloads and deletions', { skip: SKIP }, async () => {
  const has = async name => (await templates.listTemplates('pve')).templates.some(item => item.name === name);
  const finish = upid => wait(async () => (await proxmox.getTaskStatus({ node: 'pve', upid })).status === 'stopped', 'the task');

  const fromLibrary = await templates.downloadTemplate({ node: 'pve', storage: 'local', template: 'debian-13-standard_13.1-2_amd64.tar.zst' });
  await finish(fromLibrary.task);
  assert.ok(await has('debian-13-standard_13.1-2_amd64.tar.zst'));

  const fromLink = await templates.downloadTemplateFromLink({ node: 'pve', storage: 'local', url: 'https://images.example.com/alpine/rootfs%20v3.tar.xz?x=1' });
  await finish(fromLink.task);
  assert.equal(fromLink.volid, 'local:vztmpl/rootfs_v3.tar.xz');
  assert.ok(await has('rootfs_v3.tar.xz'));

  const { task } = await templates.deleteTemplate({ node: 'pve', volid: fromLink.volid });
  await finish(task);
  assert.equal(await has('rootfs_v3.tar.xz'), false);

  for (const url of ['', 'ftp://x/y.tar.gz', 'file:///etc/passwd', 'not a link', 'https://example.com/page']) {
    await assert.rejects(templates.downloadTemplateFromLink({ node: 'pve', storage: 'local', url }), /full link|not a container template/, url);
  }
  // Nothing but templates can be deleted here.
  for (const volid of ['local-lvm:vm-100-disk-0', 'local:backup/vzdump-lxc-100.tar.zst', 'local:iso/debian.iso', 'local:vztmpl/../backup/x.tar.zst', 'local:vztmpl/', null]) {
    await assert.rejects(templates.deleteTemplate({ node: 'pve', volid }), /Choose a container template/, String(volid));
  }
});

test('missing rights are found before anything fails', { skip: SKIP }, async t => {
  const full = pve.state.rights;
  const auditor = { 'Datastore.Audit': 1, 'SDN.Audit': 1, 'Sys.Audit': 1, 'VM.Audit': 1 };
  const check = async rights => { pve.state.rights = rights; try { return await templates.getTemplateRights('pve'); } finally { pve.state.rights = full; } };
  const grants = command => command.split(' && ').slice(1);

  await t.test('a token with every right needs nothing', async () => {
    const rights = await check(full);
    assert.deepEqual([rights.missing, rights.command, rights.canDelete, rights.terminal], [[], '', true, true]);
  });

  await t.test('a read-only token gets one command', async () => {
    const { missing, command, canDelete } = await check({ '/': auditor });
    assert.deepEqual([...new Set(missing.map(item => item.task))], ['templates', 'create', 'commands', 'link']);
    assert.ok(missing.some(item => item.right === 'Datastore.AllocateTemplate' && item.path === '/storage/local'));
    assert.ok(missing.some(item => item.right === 'VM.Allocate' && item.path === '/vms/102'));
    assert.equal(canDelete, false);
    assert.match(command, /^\{ pveum role add NexusTemplates --privs "Datastore\.AllocateSpace [^"]*VM\.PowerMgmt" 2>\/dev\/null \|\| pveum role modify NexusTemplates --privs "[^"]+"; \} && /);
    assert.deepEqual(grants(command), ["pveum acl modify / --users 'nexus@pve' --roles NexusTemplates", "pveum acl modify / --tokens 'nexus@pve!testtoken' --roles NexusTemplates"]);
    assert.doesNotMatch(command, /Datastore\.Allocate[ "]|Sys\.Modify|secret/); // no more than it needs
  });

  await t.test('a permission on a deeper path hides the one above it', async () => {
    const { command } = await check({ '/': auditor, '/vms': { 'VM.Audit': 1, 'VM.PowerMgmt': 1, 'VM.Snapshot': 1 } });
    assert.ok(grants(command).includes("pveum acl modify /vms --tokens 'nexus@pve!testtoken' --roles NexusTemplates"));
    assert.ok(!grants(command).some(grant => grant.startsWith('pveum acl modify /vms --users')), 'the user keeps what comes from above');
    assert.match(command, /VM\.Snapshot/, 'the token keeps what it had on that path');
  });

  await t.test('following the command gives the token every right', async () => {
    for (const start of [{ '/': auditor }, { '/': auditor, '/vms': { 'VM.Audit': 1 } }, { '/vms': { 'VM.Audit': 1 }, '/storage': { 'Datastore.Audit': 1 } }, { '/': auditor, '/storage/local': { 'Datastore.Audit': 1 } }, {}]) {
      const { command } = await check(start);
      const role = Object.fromEntries(command.match(/--privs "([^"]+)"/)[1].split(' ').map(right => [right, 1]));
      const after = structuredClone(start);
      for (const [, level] of command.matchAll(/acl modify (\S+) --tokens/g)) after[level] = { ...after[level], ...role };
      assert.deepEqual((await check(after)).missing, [], JSON.stringify(start));
    }
  });

  await t.test('old versions of Proxmox', async () => {
    pve.state.version = '8.4.1';
    assert.equal((await check(full)).terminal, false);
    pve.state.version = '9.1.2';
  });
});

const guestInput = { node: 'pve', template: 'local:vztmpl/debian-12-standard_12.7-1_amd64.tar.zst', name: 'web', cores: 2, memory: 2048, diskGb: 16, storage: 'local-lvm', bridge: 'vmbr0', rootPassword: ROOT_PASSWORD };

test('a whole container request is checked before anything happens', () => {
  const ready = validateDeployment({ ...guestInput, commands: ' apt update\r\n', cols: 9999 });
  assert.deepEqual([ready.vmid, ready.commands, ready.cols, ready.start, ready.guest.nesting, ready.guest.onboot, ready.guest.rootShell], [null, 'apt update', 200, true, true, false, true]);
  assert.equal(validateDeployment({ ...guestInput, rootPassword: '', vmid: 150 }).vmid, 150, 'no password is fine: the terminal opens as root');
  assert.equal(validateDeployment({ ...guestInput, template: undefined, download: { storage: 'local', template: 'alpine.tar.xz' } }).guest.template, 'local:vztmpl/alpine.tar.xz');
  assert.throws(() => validateDeployment({ ...guestInput, name: 'bad name!' }), /name/i);
  assert.throws(() => validateDeployment({ ...guestInput, template: 'local:backup/x.tar.zst' }), /template/);
  assert.throws(() => validateDeployment({ ...guestInput, commands: 'ls', start: false }), /started/);
  assert.throws(() => validateDeployment({ ...guestInput, commands: 'x'.repeat(70_000) }), /too long/);
});

test('commands copied from elsewhere are cleaned up', () => {
  assert.equal(cleanCommands('apt\u00a0update\r\n\ufeffapt install -y nginx\r\n\r\n'), 'apt update\napt install -y nginx');
  assert.equal(manualCommand({ vmid: 102, template: 'debian-12.tar.zst', commands: "echo 'hi'\nls" }), `pct exec 102 -- bash -c 'echo '\\''hi'\\''\nls'`);
  assert.match(manualCommand({ vmid: 102, template: 'alpine-3.22.tar.xz', commands: 'ls' }), /-- sh -c 'ls'$/);
});

test('Proxmox errors in plain words', () => {
  assert.equal(explainFailure('Proxmox API error: HTTP 403 Permission check failed (/vms/102, VM.Console)'), 'Proxmox does not let NEXUS do this yet: the right VM.Console on /vms/102 is missing.');
  assert.match(explainFailure("command 'cp' failed: No space left on device"), /^The storage is full/);
  assert.equal(explainFailure('something new'), 'something new');
});

test('from a template to a running container', { skip: SKIP }, async t => {
  const audit = [];
  let onTyped = () => {};
  const deployments = createDeployments({
    pollMs: 5,
    pause: ms => sleep(Math.min(ms, 20)),
    audit: event => audit.push(event),
    actions: {
      hasTemplate: async ({ node, volid }) => (await templates.listTemplates(node)).templates.some(item => item.volid === volid),
      download: async options => (await templates.downloadTemplate(options)).task,
      task: proxmox.getTaskDetails,
      stopTask: proxmox.stopTask,
      create: proxmox.createContainer,
      start: async ({ node, vmid }) => (await proxmox.performPowerAction({ node, type: 'lxc', vmid, action: 'start' })).task,
      addresses: templates.getContainerAddresses,
      openShell: async ({ node, vmid, ...options }) => {
        const shell = await openGuestShell({ session: await proxmox.createGuestTermproxy({ node, type: 'lxc', vmid }), config, ...options });
        return { ...shell, write(text) { shell.write(text); onTyped(text); } };
      },
    },
  });
  const make = async (changes = {}) => {
    const { id } = deployments.start(validateDeployment({ ...guestInput, ...changes }));
    await deployments.finished(id);
    return deployments.get(id);
  };
  const states = job => job.steps.map(step => `${step.id} ${step.state}`).join(', ');

  await t.test('downloads, creates, starts, finds the address and runs the commands', { skip: !HAS_TERMINAL && 'no terminal tool' }, async () => {
    pve.state.templates = pve.state.templates.filter(item => !item.volid.includes('debian-13'));
    const job = await make({ template: undefined, download: { storage: 'local', template: 'debian-13-standard_13.1-2_amd64.tar.zst' }, commands: 'echo "hello from $((40 + 2))"\nfalse\necho bye', cols: 48, onboot: true });
    assert.deepEqual([job.state, job.error, states(job)], ['done', '', 'download done, create done, start done, network done, commands done']);
    assert.deepEqual([job.vmid, job.address], [102, '192.168.1.57']);
    assert.equal(job.output.text, 'hello from 42\r\nbye\r\n');
    assert.deepEqual(job.result, { started: true, code: 0, failedLines: [2] });
    assert.deepEqual(pve.state.size, [48, 24], 'the terminal is as wide as the screen that watches');
    const { password, ...body } = pve.state.created.at(-1);
    assert.equal(password, ROOT_PASSWORD);
    assert.deepEqual(body, {
      vmid: '102', hostname: 'web', ostemplate: 'local:vztmpl/debian-13-standard_13.1-2_amd64.tar.zst', cores: '2', memory: '2048', swap: '512', rootfs: 'local-lvm:16',
      net0: 'name=eth0,bridge=vmbr0,ip=dhcp', unprivileged: '1', onboot: '1', start: '0', features: 'nesting=1', cmode: 'shell',
    });
    assert.doesNotMatch(JSON.stringify([deployments.list(), job, audit]), new RegExp(`${ROOT_PASSWORD}|${SECRET}|PVEVNC`));
    assert.doesNotMatch(JSON.stringify(audit), /hello/);

    // The same page can run more commands, and a mistake can be corrected.
    deployments.runCommands(job.id, { commands: 'exit 7', cols: 48 });
    await deployments.finished(job.id);
    const failed = deployments.get(job.id);
    assert.deepEqual([failed.state, failed.failedStep, failed.error, failed.result.code], ['failed', 'commands', 'Your commands ended with an error (code 7).', 7]);
    deployments.runCommands(job.id, { commands: 'echo fixed', cols: 48 });
    await deployments.finished(job.id);
    const fixed = deployments.get(job.id, { run: failed.output.run, after: 9999 });
    assert.deepEqual([fixed.state, fixed.error, fixed.output.text], ['done', '', 'fixed\r\n'], 'a new run starts its output from the beginning');
    assert.equal(deployments.get(job.id, { run: fixed.output.run, after: 3 }).output.text, 'ed\r\n');
  });

  await t.test('a template that is already there is not downloaded again', async () => {
    const before = pve.state.requests.length;
    const job = await make({ template: undefined, download: { storage: 'local', template: 'debian-12-standard_12.7-1_amd64.tar.zst' } });
    assert.equal(states(job), 'download skipped, create done, start done, network done');
    assert.ok(!pve.state.requests.slice(before).includes('POST /nodes/pve/aplinfo'));
    assert.equal(states(await make({ start: false })), 'create done');
  });

  await t.test('an ID that was taken in the meantime is replaced by the next one', async () => {
    const taken = [...pve.state.guests.keys()].at(-1) + 1;
    pve.state.takenOnce = new Set([taken]);
    assert.equal((await make()).state, 'done');
    const job = await make({ vmid: 100 });
    assert.deepEqual([job.failedStep, job.error], ['create', 'Guest ID 100 is already in use.'], 'an ID the person chose is not replaced');
  });

  await t.test('a failed step stops there and says why', async () => {
    pve.state.results = { vzcreate: "command 'tar' failed: No space left on device" };
    const full = await make({ commands: 'echo never' });
    assert.equal(states(full), 'create failed, start waiting, network waiting, commands waiting');
    assert.match(full.error, /^The storage is full/);
    assert.ok(full.log.includes('extracting archive …'));
    assert.throws(() => deployments.runCommands(full.id, { commands: 'ls' }), /never started/);
    pve.state.results = { vzstart: 'startup for container failed' };
    assert.equal(states(await make()), 'create done, start failed, network waiting');
    pve.state.results = { vzcreate: 'WARNINGS: 1' };
    assert.equal((await make()).state, 'done', 'a warning is not a failure');
    pve.state.results = {};
  });

  await t.test('without a terminal the container is still ready, with a line to paste', async () => {
    for (const [terminal, reason] of [['refused', /updating Proxmox may help\. \(401 .*invalid PVEVNC ticket\)$/], ['bad ticket', /closed the terminal/], ['login', /asks for a login/]]) {
      pve.state.terminal = terminal;
      const job = await make({ commands: 'echo hi' });
      assert.equal(states(job), 'create done, start done, network done, commands failed', terminal);
      assert.match(job.error, /^The commands did not run\. /);
      assert.match(job.error, reason);
      assert.deepEqual(job.result, { started: false, manual: `pct exec ${job.vmid} -- bash -c 'echo hi'` });
    }
    pve.state.terminal = 'works';
  });

  await t.test('running commands can be answered and stopped', { skip: !HAS_TERMINAL && 'no terminal tool' }, async () => {
    const begin = commands => deployments.start(validateDeployment({ ...guestInput, commands })).id;
    const asking = begin('printf "Continue? [Y/n] "; read a; echo "you said $a"');
    await wait(() => deployments.get(asking).output.text.includes('Continue? [Y/n] '), 'the question');
    assert.equal(deployments.get(asking).canType, true);
    deployments.type(asking, 'y\r');
    await deployments.finished(asking);
    assert.match(deployments.get(asking).output.text, /you said y/);
    assert.throws(() => deployments.type(asking, 'y'), /No commands are running/);

    // A program that survives Ctrl+C would let the script go on with the next line.
    const stubborn = begin('echo begin\nbash -c \'trap "exit 0" INT; sleep 30 & wait\'\nsleep 30\necho never');
    await wait(() => deployments.get(stubborn).output.text.includes('begin'), 'the commands');
    await deployments.stop(stubborn);
    await deployments.finished(stubborn);
    const job = deployments.get(stubborn);
    assert.deepEqual([job.state, job.error], ['stopped', '']);
    assert.doesNotMatch(job.output.text, /never/);

    // "Stop" can come while the commands are still on their way into the container.
    onTyped = text => { if (text.includes('NEXUS-')) deployments.stop(early); };
    const early = begin('sleep 30');
    await deployments.finished(early);
    onTyped = () => {};
    assert.equal(deployments.get(early).state, 'stopped');

    // Nothing stops a program that ignores Ctrl+C, so the button must not wait for it forever.
    const deaf = begin("trap '' INT\necho begin\nsleep 2\necho end");
    await wait(() => deployments.get(deaf).output.text.includes('begin'), 'the commands');
    await deployments.stop(deaf);
    assert.equal(deployments.get(deaf).stopping, true);
    await wait(() => !deployments.get(deaf).stopping, 'NEXUS to give up');
    assert.equal(deployments.get(deaf).state, 'running');
    await deployments.finished(deaf);
    assert.match(deployments.get(deaf).output.text, /end/);
  });

  await t.test('stopping a download creates nothing', async () => {
    pve.state.taskMs = 60_000;
    pve.state.templates = pve.state.templates.filter(item => !item.volid.includes('debian-13'));
    const created = pve.state.created.length;
    const { id } = deployments.start(validateDeployment({ ...guestInput, template: undefined, download: { storage: 'local', template: 'debian-13-standard_13.1-2_amd64.tar.zst' } }));
    await wait(() => deployments.get(id).steps[0].percent === 64, 'the progress of the download');
    await deployments.stop(id);
    await deployments.finished(id);
    pve.state.taskMs = 20;
    assert.deepEqual([states(deployments.get(id)), deployments.get(id).state], ['download stopped, create stopped, start stopped, network stopped', 'stopped']);
    assert.equal(pve.state.created.length, created);
  });

  await t.test('at most three at once, and unknown jobs are refused', async () => {
    pve.state.taskMs = 150;
    const ids = [1, 2, 3].map(() => deployments.start(validateDeployment(guestInput)).id);
    assert.throws(() => deployments.start(validateDeployment(guestInput)), error => error.statusCode === 429);
    await Promise.all(ids.map(deployments.finished));
    pve.state.taskMs = 20;
    assert.throws(() => deployments.get('nope'), error => error.statusCode === 404);
  });
});

test('commands run the same way in every shell', { skip: !HAS_TERMINAL && 'no terminal tool' }, async t => {
  const { spawn } = await import('node:child_process');
  const run = async (commands, { shell = 'bash --norc -i', PATH = process.env.PATH, type = [], dieAfter = '' } = {}) => {
    let output = '';
    let child;
    const result = await runInGuestShell({
      commands,
      onOutput(text) {
        output += text;
        if (!dieAfter || !output.includes(dieAfter)) return;
        dieAfter = '';
        process.kill(-child.pid, 'SIGKILL');
      },
      onReady: terminal => type.forEach((text, index) => setTimeout(() => terminal.write(text), 200 * (index + 1))),
      async connect({ onData, onClose }) {
        child = spawn('script', ['-qf', '-E', 'always', '-c', shell, '/dev/null'], { stdio: ['pipe', 'pipe', 'ignore'], detached: true, env: { PATH, SHELL: '/bin/sh' } });
        child.stdout.on('data', onData);
        child.on('close', onClose);
        return { write: text => child.stdin.write(text), close() { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ } } };
      },
    });
    return { ...result, output };
  };
  const shells = ['bash --norc -i', 'sh -i'];

  for (const shell of shells) {
    await t.test(shell, async () => {
      assert.deepEqual(await run('head -n 1 >/dev/null\necho "still here"', { shell, type: ['eaten\r'] }), { code: 0, failedLines: [], output: 'eaten\r\nstill here\r\n' }, 'a program that reads input does not swallow the next line');
      assert.equal((await run('echo "Καλημέρα ✓"', { shell })).output, 'Καλημέρα ✓\r\n');
      assert.equal((await run(`${': padding that makes the script long\n'.repeat(1500)}echo end`, { shell })).output, 'end\r\n');
      assert.deepEqual(await run('echo begin\nsleep 30\necho never', { shell, type: ['\x03'] }), { code: 130, failedLines: [], output: 'begin\r\n^C' });
    });
  }
  await t.test('scripts with their own rules', async () => {
    assert.deepEqual(await run('#!/usr/bin/env bash\nset -euo pipefail\nmain() { echo ran; }\n[[ "${BASH_SOURCE[0]}" == "$0" ]] && main'), { code: 0, failedLines: [], output: 'ran\r\n' });
    assert.equal((await run('#!/bin/sh\necho "bash: ${BASH_VERSION:-no}"')).output, 'bash: no\r\n');
    assert.equal((await run("#!/usr/bin/env node\nconsole.log('node', process.argv.length); process.exit(4)")).code, 4);
  });
  await t.test('sudo works where it is not installed', async () => {
    const bin = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-bin-'));
    for (const tool of ['bash', 'sh', 'cat', 'mktemp', 'stty', 'sha256sum', 'base64', 'mkdir', 'chmod', 'sort', 'head', 'tr', 'script']) {
      const found = spawnSync('sh', ['-c', `command -v ${tool}`], { encoding: 'utf8' }).stdout.trim();
      fs.symlinkSync(found, path.join(bin, tool));
    }
    const { output, code } = await run(`sudo -E FOO=bar sh -c 'echo $FOO'\necho "echo piped" | sudo -E bash -\nsudo -u root -H sh -c 'echo plain'`, { PATH: bin });
    assert.deepEqual([code, output], [0, 'bar\r\npiped\r\nplain\r\n']);
  });
  await t.test('a terminal that disappears is not a success', async () => {
    assert.deepEqual(await run('echo going\nsleep 30', { dieAfter: 'going' }), { code: null, failedLines: [], closed: true, output: 'going\r\n' });
  });
});
