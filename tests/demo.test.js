import test from 'node:test';
import assert from 'node:assert/strict';
import { demoOverview } from '../src/demo.js';

test('demo reflects the current 16 GB test host', () => {
  const overview = demoOverview();
  assert.equal(overview.nodes[0].details.memory.total, 16 * 1024 ** 3);
  assert.equal(overview.nodes[0].details.cpus, 8);
});

test('demo does not pretend the planned 4 TB HDD is mounted', () => {
  const storage = demoOverview().resources.filter(item => item.type === 'storage');
  assert.equal(storage.length, 1);
  assert.equal(storage[0].storage, 'local-lvm');
  assert.match(storage[0].typeLabel, /SSD test/i);
  assert.doesNotMatch(storage.map(item => item.storage).join(' '), /IronWolf|4\s*TB|storage$/i);
});
