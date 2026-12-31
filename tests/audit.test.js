import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('audit trail records a bounded, structured event', async () => {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-audit-'));
  const previousDataDir = process.env.NEXUS_DATA_DIR;
  process.env.NEXUS_DATA_DIR = tempDir;
  try {
    const { getAudit, recordAudit } = await import('../src/audit.js');
    const before = getAudit(250).length;
    const event = recordAudit({ action: 'test.event', target: 'prodesk/qemu/100', outcome: 'simulated' });
    assert.equal(event.action, 'test.event');
    assert.equal(event.target, 'prodesk/qemu/100');
    assert.ok(getAudit(250).length >= before);
    assert.ok(getAudit(250).some(item => item.at === event.at && item.action === 'test.event'));
  } finally {
    if (previousDataDir === undefined) delete process.env.NEXUS_DATA_DIR;
    else process.env.NEXUS_DATA_DIR = previousDataDir;
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
});
