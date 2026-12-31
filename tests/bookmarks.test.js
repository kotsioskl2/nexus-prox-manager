import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createBookmark, deleteBookmark, listBookmarks, updateBookmark, validateBookmarkInput } from '../src/bookmarks.js';
import { buildWebhookRequest, detectWebhookFormat } from '../src/automation.js';

test('bookmark validation allows safe HTTP/HTTPS links and rejects unsafe schemes', () => {
  const clean = validateBookmarkInput({
    name: 'Jellyfin',
    url: 'http://192.0.2.10:8096',
    category: 'Media',
    icon: 'film',
    description: 'Home media server',
  });
  assert.equal(clean.name, 'Jellyfin');
  assert.equal(clean.category, 'Media');
  assert.equal(clean.icon, 'film');
  assert.throws(() => validateBookmarkInput({ name: 'Bad', url: 'javascript:alert(1)' }), /HTTP or HTTPS/);
  assert.throws(() => validateBookmarkInput({ name: 'Bad', url: 'https://user:pass@example.com' }), /credentials/);
  assert.throws(() => validateBookmarkInput({ name: '', url: 'https://example.com' }), /Name/);
});

test('bookmark CRUD persists cleanly to NEXUS_DATA_DIR', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-bookmarks-'));
  const prev = process.env.NEXUS_DATA_DIR;
  process.env.NEXUS_DATA_DIR = dir;
  try {
    const created = createBookmark({ name: 'Pi-hole', url: 'http://192.0.2.2/admin', category: 'Network', icon: 'shield' });
    assert.equal(listBookmarks().length, 1);
    const updated = updateBookmark(created.id, { name: 'Pi-hole DNS' });
    assert.equal(updated.name, 'Pi-hole DNS');
    deleteBookmark(created.id);
    assert.equal(listBookmarks().length, 0);
  } finally {
    process.env.NEXUS_DATA_DIR = prev;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('webhook formatter auto-detects and formats Discord, ntfy, Telegram and generic payloads', () => {
  assert.equal(detectWebhookFormat('https://discord.com/api/webhooks/1/abc'), 'discord');
  assert.equal(detectWebhookFormat('https://ntfy.sh/my-homelab'), 'ntfy');
  assert.equal(detectWebhookFormat('https://api.telegram.org/bot123/sendMessage'), 'telegram');
  assert.equal(detectWebhookFormat('https://example.com/hook'), 'generic');
  assert.equal(detectWebhookFormat('https://example.com/hook', 'ntfy'), 'ntfy');

  const discord = buildWebhookRequest('https://discord.com/api/webhooks/1/abc', { type: 'threshold-exceeded', node: 'pve', metric: 'cpu', value: 94, threshold: 90, severity: 'warning' });
  assert.equal(discord.format, 'discord');
  assert.equal(JSON.parse(discord.body).embeds[0].color, 0xf43f5e);

  const ntfy = buildWebhookRequest('https://ntfy.sh/nexus', { type: 'threshold-resolved', node: 'pve', metric: 'cpu', value: 25, threshold: 90 });
  assert.equal(ntfy.format, 'ntfy');
  assert.equal(ntfy.headers.Tags, 'white_check_mark');

  const tg = buildWebhookRequest('https://api.telegram.org/bot1/sendMessage', { type: 'webhook-test', message: '<ok>' }, { telegramChatId: '42' });
  assert.equal(tg.format, 'telegram');
  assert.match(JSON.parse(tg.body).text, /&lt;ok&gt;/);
});
