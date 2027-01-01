import assert from 'node:assert/strict';
import test from 'node:test';
import { startNexus, wait } from './start-nexus.js';

test('the Templates page in demo mode', async t => {
  const nexus = await startNexus({ APP_MODE: 'demo' });
  t.after(() => nexus.stop());
  const base = '/nodes/prodesk/templates';
  const list = async () => (await nexus.call('GET', base)).body.templates.map(item => item.name);

  assert.ok((await nexus.call('GET', `${base}/library`)).body.items.some(item => item.section === 'turnkeylinux'));
  assert.deepEqual((await nexus.call('GET', `${base}/rights`)).body.missing, []);
  const uploaded = await nexus.call('POST', `${base}/upload?storage=local&filename=mine.tar.gz`, Buffer.alloc(3_000_000));
  assert.deepEqual([uploaded.status, uploaded.body.task], [202, 'demo-template-task']);
  assert.ok((await list()).includes('mine.tar.gz'));
  assert.equal((await nexus.call('POST', `${base}/check`, { storage: 'local', filename: 'mine.tar.gz', size: 3 })).body.exists, true);
  assert.equal((await nexus.call('POST', `${base}/delete`, { volid: uploaded.body.volid })).status, 202);
  assert.ok(!(await list()).includes('mine.tar.gz'));

  const before = (await nexus.call('GET', '/overview')).body.resources.length;
  const { body: job } = await nexus.call('POST', '/deployments', { node: 'prodesk', template: 'local:vztmpl/debian-12-standard_12.7-1_amd64.tar.zst', name: 'web', cores: 1, memory: 512, diskGb: 8, storage: 'local-lvm', bridge: 'vmbr0', commands: 'apt update' });
  const done = await wait(async () => { const now = (await nexus.call('GET', `/deployments/${job.id}`)).body; return now.state !== 'running' && now; }, 'the sample container', 20_000);
  assert.deepEqual([done.state, done.error, done.result.code], ['done', '', 0]);
  assert.match(done.output.text, /\$ apt update[\s\S]*only shown, not run/);
  const { resources } = (await nexus.call('GET', '/overview')).body;
  assert.equal(resources.length, before + 1);
  assert.ok(resources.some(item => item.name === 'web' && item.status === 'running'));

  await nexus.call('POST', `/deployments/${job.id}/commands`, { commands: 'sleep 1\n'.repeat(50) });
  await wait(async () => (await nexus.call('GET', `/deployments/${job.id}`)).body.output.text.includes('sleep'), 'the next commands');
  await nexus.call('POST', `/deployments/${job.id}/stop`, {});
  await wait(async () => (await nexus.call('GET', `/deployments/${job.id}`)).body.state === 'stopped', 'the commands to stop');
});
