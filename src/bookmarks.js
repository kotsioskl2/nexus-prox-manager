import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const dataDir = () => process.env.NEXUS_DATA_DIR || '/data';
const bookmarksFile = () => path.join(dataDir(), 'bookmarks.json');
const MAX_BOOKMARKS = 50;
const ALLOWED_ICONS = new Set([
  'globe',
  'gamepad',
  'harddrive',
  'film',
  'shield',
  'home',
  'server',
  'database',
  'download',
  'wifi',
  'terminal',
  'wrench',
]);
const ALLOWED_CATEGORIES = new Set(['Apps', 'Media', 'Network', 'Storage', 'Tools']);
const memoryBookmarks = [];
let dirtyInMemory = false;
let dirtyInMemoryDir = '';

function ensureDir() {
  fs.mkdirSync(dataDir(), { recursive: true, mode: 0o700 });
}

function safeId(id) {
  return typeof id === 'string' && /^[a-f0-9-]{36}$/.test(id);
}

function readBookmarks() {
  const dir = dataDir();
  if (dirtyInMemory && dirtyInMemoryDir === dir) return [...memoryBookmarks];
  try {
    const file = bookmarksFile();
    if (!fs.existsSync(file)) return [...memoryBookmarks];
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [...memoryBookmarks];
  }
}

function writeBookmarks(items) {
  memoryBookmarks.splice(0, memoryBookmarks.length, ...items);
  try {
    ensureDir();
    const file = bookmarksFile();
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(items, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, file);
    dirtyInMemory = false;
    dirtyInMemoryDir = '';
  } catch {
    dirtyInMemory = true;
    dirtyInMemoryDir = dataDir();
  }
}

export function validateBookmarkInput(input = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Bookmark details must be an object.');
  }
  const name = String(input.name || '').trim();
  if (!name || name.length > 40) throw new Error('Name must be between 1 and 40 characters.');

  const rawUrl = String(input.url || '').trim();
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('URL must be a valid HTTP or HTTPS address.');
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new Error('URL must use HTTP or HTTPS and must not contain embedded credentials.');
  }

  const description = String(input.description || '').trim().slice(0, 160);
  const category = ALLOWED_CATEGORIES.has(input.category) ? input.category : 'Apps';
  const icon = ALLOWED_ICONS.has(input.icon) ? input.icon : 'globe';

  return { name, url: parsed.toString(), description, category, icon };
}

export function listBookmarks() {
  return readBookmarks().slice(0, MAX_BOOKMARKS);
}

export function createBookmark(input) {
  const items = readBookmarks();
  if (items.length >= MAX_BOOKMARKS) {
    throw new Error(`Maximum of ${MAX_BOOKMARKS} bookmarks reached.`);
  }
  const clean = validateBookmarkInput(input);
  const now = new Date().toISOString();
  const item = { id: crypto.randomUUID(), ...clean, createdAt: now, updatedAt: now };
  items.push(item);
  writeBookmarks(items);
  return item;
}

export function updateBookmark(id, input) {
  if (!safeId(id)) throw new Error('Invalid bookmark ID.');
  const items = readBookmarks();
  const index = items.findIndex((b) => b.id === id);
  if (index < 0) throw new Error('Bookmark not found.');
  const existing = items[index];
  const clean = validateBookmarkInput({
    name: input.name ?? existing.name,
    url: input.url ?? existing.url,
    description: input.description ?? existing.description,
    category: input.category ?? existing.category,
    icon: input.icon ?? existing.icon,
  });
  const updated = { ...existing, ...clean, updatedAt: new Date().toISOString() };
  items[index] = updated;
  writeBookmarks(items);
  return updated;
}

export function deleteBookmark(id) {
  if (!safeId(id)) throw new Error('Invalid bookmark ID.');
  const items = readBookmarks();
  const next = items.filter((b) => b.id !== id);
  if (next.length === items.length) throw new Error('Bookmark not found.');
  writeBookmarks(next);
  return true;
}
