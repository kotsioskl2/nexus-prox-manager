import test from 'node:test';
import assert from 'node:assert/strict';
import { getAudit, recordAudit } from '../src/audit.js';

test('audit trail records a bounded, structured event', () => {
  const before = getAudit(250).length;
  const event = recordAudit({ action: 'test.event', target: 'prodesk/qemu/100', outcome: 'simulated' });
  assert.equal(event.action, 'test.event');
  assert.equal(event.target, 'prodesk/qemu/100');
  assert.ok(getAudit(250).length >= before);
  assert.ok(getAudit(250).some(item => item.at === event.at && item.action === 'test.event'));
});
