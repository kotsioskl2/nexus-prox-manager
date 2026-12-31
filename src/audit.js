import fs from 'node:fs';
import path from 'node:path';

const dir = process.env.NEXUS_DATA_DIR || '/data';
const file = path.join(dir, 'audit.jsonl');
const memory = [];

export function recordAudit({ actor = 'admin', action, target = '', outcome = 'accepted', detail = '' }) {
  const event = { at: new Date().toISOString(), actor, action, target, outcome, detail: String(detail).slice(0, 300) };
  memory.unshift(event);
  if (memory.length > 500) memory.length = 500;
  try { fs.mkdirSync(dir, { recursive: true }); fs.appendFileSync(file, `${JSON.stringify(event)}\n`, { mode: 0o600 }); } catch { /* container may be in demo/read-only mode */ }
  return event;
}

export function getAudit(limit = 100) {
  let persisted = [];
  try {
    if (fs.existsSync(file)) persisted = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).slice(-500).reverse().map(line => JSON.parse(line));
  } catch { /* ignore a partial or unavailable audit file */ }
  const combined = [...persisted, ...memory];
  const seen = new Set();
  return combined.filter(item => { const key = `${item.at}|${item.action}|${item.target}`; if (seen.has(key)) return false; seen.add(key); return true; }).slice(0, Math.max(1, Math.min(250, Number(limit) || 100)));
}
