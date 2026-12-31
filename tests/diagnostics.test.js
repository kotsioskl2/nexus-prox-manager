import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { collectDiagnostics } from '../src/diagnostics.js';

test('diagnostics report is structured and does not expose credential values', () => {
  const directory = mkdtempSync(join(tmpdir(), 'nexus-diagnostics-'));
  try {
    const report = collectDiagnostics({ dataDir: directory });
    assert.equal(report.summary.total, report.checks.length);
    assert.ok(report.checks.some(item => item.id === 'data' && item.status === 'ok'));
    assert.equal(JSON.stringify(report).includes(process.env.PVE_TOKEN_SECRET || 'never-print-secret'), false);
    assert.ok(report.checks.every(item => ['ok', 'warning', 'error'].includes(item.status)));
  } finally { rmSync(directory, { recursive: true, force: true }); }
});

test('diagnostics mark a missing persistent data directory as a warning', () => {
  const report = collectDiagnostics({ dataDir: join(tmpdir(), 'nexus-directory-that-does-not-exist') });
  assert.equal(report.checks.find(item => item.id === 'data').status, 'warning');
});
