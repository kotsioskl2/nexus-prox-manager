import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

test('verifyPassword rejects malformed non-hex APP_PASSWORD_HASH (no empty-buffer bypass)', async () => {
  const prevHash = process.env.APP_PASSWORD_HASH;
  process.env.APP_PASSWORD_HASH = 'abcd:zzzzzzzz';
  try {
    const auth = await import(`../src/auth.js?malformed-hash=${Date.now()}`);
    assert.equal(auth.verifyPassword('anything'), false);
    assert.equal(auth.verifyPassword(''), false);
  } finally {
    if (prevHash === undefined) delete process.env.APP_PASSWORD_HASH;
    else process.env.APP_PASSWORD_HASH = prevHash;
  }
});

test('backup policy preserves guest type and allows pausing stop-mode policies', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-policy-'));
  const prevDir = process.env.NEXUS_DATA_DIR;
  process.env.NEXUS_DATA_DIR = dir;
  try {
    const auto = await import(`../src/automation.js?policy-test=${Date.now()}`);
    const created = auto.createBackupPolicy({
      node: 'pve',
      type: 'lxc',
      vmid: 101,
      storage: 'local',
      mode: 'stop',
      allowStopMode: true,
      time: '03:00',
      days: [0, 3],
      label: 'Nightly Stop',
    });
    assert.equal(created.type, 'lxc');
    assert.equal(created.allowStopMode, true);
    const paused = auto.updateBackupPolicy(created.id, { enabled: false });
    assert.equal(paused.enabled, false);
    assert.equal(paused.type, 'lxc');
  } finally {
    if (prevDir === undefined) delete process.env.NEXUS_DATA_DIR;
    else process.env.NEXUS_DATA_DIR = prevDir;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('maintenance reminder webhook formatting and ntfy header sanitization', async () => {
  const auto = await import(`../src/automation.js?webhook-test=${Date.now()}`);
  const formatted = auto.formatWebhookMessage({
    type: 'maintenance-window-upcoming',
    label: 'Kernel update \r\n🚀',
    node: 'pve',
    startAt: '2026-12-31T23:00:00.000Z',
    durationMinutes: 45,
    notes: 'Reboot host',
    lateReminder: true,
  });
  assert.match(formatted.title, /Maintenance reminder/);
  assert.match(formatted.body, /Starts: 2026-12-31T23:00:00.000Z/);
  assert.match(formatted.body, /Duration: 45 min/);
  assert.match(formatted.body, /late reminder/i);
  assert.match(formatted.body, /Reboot host/);

  const req = auto.buildWebhookRequest('https://ntfy.sh/nexus-test', {
    type: 'maintenance-window-upcoming',
    label: 'Κενό\r\n🔥',
    node: 'pve',
  });
  assert.equal(req.format, 'ntfy');
  assert.equal(/[\r\n]/.test(req.headers.Title), false);
  assert.doesNotThrow(() => new Headers(req.headers));

  let capturedOpts = null;
  await auto.sendWebhook('https://ntfy.sh/nexus-test', { type: 'webhook-test', message: 'hi' }, async (_url, opts) => {
    capturedOpts = opts;
    return { ok: true, status: 200 };
  });
  assert.equal(capturedOpts.redirect, 'error');
});

test('audit reader skips a corrupt JSONL line without losing valid events', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-audit-'));
  const prevDir = process.env.NEXUS_DATA_DIR;
  process.env.NEXUS_DATA_DIR = dir;
  try {
    fs.writeFileSync(
      path.join(dir, 'audit.jsonl'),
      `${JSON.stringify({ at: '2026-12-31T00:00:00.000Z', actor: 'admin', action: 'test.ok', target: 'pve', outcome: 'accepted', detail: 'good' })}\n{corrupt-json\n`,
      'utf8'
    );
    const audit = await import(`../src/audit.js?corrupt-test=${Date.now()}`);
    const events = audit.getAudit(10);
    assert.equal(events.some((e) => e.action === 'test.ok'), true);
  } finally {
    if (prevDir === undefined) delete process.env.NEXUS_DATA_DIR;
    else process.env.NEXUS_DATA_DIR = prevDir;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('demoOverview uses live-compatible storage/guest/task fields', async () => {
  const { demoOverview } = await import(`../src/demo.js?schema=${Date.now()}`);
  const overview = demoOverview();
  const storage = overview.resources.find((r) => r.type === 'storage');
  assert.ok(storage.id);
  assert.ok(storage.disk > 0);
  assert.ok(storage.maxdisk > 0);
  assert.ok(storage.plugintype);
  for (const guest of overview.resources.filter((r) => r.type === 'qemu' || r.type === 'lxc')) {
    assert.ok(guest.id);
    assert.equal(typeof guest.disk, 'number');
  }
  for (const task of overview.tasks) {
    assert.ok(task.upid);
    assert.equal(task.type.trim(), task.type);
  }
});

test('diagnostics includes mode and warns instead of erroring when Compose root is set without Docker', async () => {
  const prevDocker = process.env.DOCKER_SOCKET_PATH;
  const prevCompose = process.env.COMPOSE_PROJECTS_ROOT;
  delete process.env.DOCKER_SOCKET_PATH;
  process.env.COMPOSE_PROJECTS_ROOT = '/opt/compose-projects';
  try {
    const diag = await import(`../src/diagnostics.js?compose-warn=${Date.now()}`);
    const res = diag.collectDiagnostics({ dataDir: os.tmpdir() });
    assert.equal(res.mode, 'demo');
    const composeCheck = res.checks.find((c) => c.id === 'compose');
    assert.equal(composeCheck.status, 'warning');
  } finally {
    if (prevDocker === undefined) delete process.env.DOCKER_SOCKET_PATH;
    else process.env.DOCKER_SOCKET_PATH = prevDocker;
    if (prevCompose === undefined) delete process.env.COMPOSE_PROJECTS_ROOT;
    else process.env.COMPOSE_PROJECTS_ROOT = prevCompose;
  }
});
