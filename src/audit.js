import fs from 'node:fs';
import path from 'node:path';

const MAX_AUDIT_BYTES = 2 * 1024 * 1024;
const memory = [];

function auditDir() { return process.env.NEXUS_DATA_DIR || '/data'; }
function auditFile() { return path.join(auditDir(), 'audit.jsonl'); }

export function recordAudit({ actor = 'admin', action, target = '', outcome = 'accepted', detail = '' }) {
  const event = { at: new Date().toISOString(), actor, action, target, outcome, detail: String(detail).slice(0, 300) };
  memory.unshift(event);
  if (memory.length > 500) memory.length = 500;
  try {
    const dir = auditDir();
    const file = auditFile();
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    fs.appendFileSync(file, `${JSON.stringify(event)}\n`, { mode: 0o600 });
    if (fs.statSync(file).size > MAX_AUDIT_BYTES) {
      const kept = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).slice(-1000);
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, `${kept.join('\n')}\n`, { mode: 0o600 });
      fs.renameSync(tmp, file);
    }
  } catch (err) {
    if (process.env.APP_MODE === 'live') console.warn(`NEXUS audit: write failed (${err.code || err.message})`);
  }
  return event;
}

export function getAudit(limit = 100) {
  let persisted = [];
  try {
    const file = auditFile();
    if (fs.existsSync(file)) {
      const lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).slice(-500).reverse();
      for (const line of lines) {
        try {
          const parsed = JSON.parse(line);
          if (parsed && typeof parsed === 'object') persisted.push(parsed);
        } catch { /* skip single corrupt line without dropping valid history */ }
      }
    }
  } catch { /* ignore unavailable audit file */ }
  const combined = [...persisted, ...memory];
  const seen = new Set();
  return combined.filter(item => { const key = `${item.at}|${item.action}|${item.target}`; if (seen.has(key)) return false; seen.add(key); return true; }).slice(0, Math.max(1, Math.min(250, Number(limit) || 100)));
}
