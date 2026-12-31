import fs from 'node:fs';
import { config } from './config.js';

function check(id, label, status, detail) { return { id, label, status, detail }; }

export function collectDiagnostics({ dataDir = process.env.NEXUS_DATA_DIR || '/data' } = {}) {
  const checks = [];
  checks.push(check('mode', 'Application mode', config.demo ? 'warning' : 'ok', config.demo ? 'Demo mode is active; Proxmox changes are simulated.' : 'Live mode is active.'));
  const pveComplete = Boolean(config.pveUrl && config.tokenId && config.tokenSecret);
  checks.push(check('proxmox', 'Proxmox credentials', pveComplete ? 'ok' : config.demo ? 'warning' : 'error', pveComplete ? 'Endpoint and API token are configured; secrets remain server-side.' : 'Proxmox endpoint or API token is incomplete.'));
  const authReady = Boolean(config.authPasswordHash && config.sessionSecret.length >= 32);
  checks.push(check('auth', 'Application authentication', authReady ? 'ok' : config.demo ? 'warning' : 'error', authReady ? 'Password hash and session secret are configured.' : config.demo ? 'Demo mode does not enforce live sign-in; configure both before switching to live mode.' : 'Set APP_PASSWORD_HASH and a SESSION_SECRET of at least 32 characters.'));
  checks.push(check('tls', 'Proxmox transport', config.demo ? 'warning' : config.pveUrl.startsWith('https://') ? 'ok' : 'error', config.demo ? 'Live transport is not active in demo mode.' : config.pveUrl.startsWith('https://') ? 'Proxmox endpoint uses HTTPS.' : 'Proxmox endpoint must use HTTPS.'));
  const pbsAny = Boolean(config.pbsUrl || config.pbsTokenId || config.pbsTokenSecret);
  const pbsComplete = Boolean(config.pbsUrl && config.pbsTokenId && config.pbsTokenSecret);
  checks.push(check('pbs', 'Proxmox Backup Server', pbsComplete ? 'ok' : pbsAny ? 'error' : 'warning', pbsComplete ? 'PBS endpoint and token are configured.' : pbsAny ? 'PBS configuration is incomplete.' : 'PBS integration is not configured.'));
  const dockerConfigured = Boolean(config.dockerSocketPath);
  const dockerExists = dockerConfigured && fs.existsSync(config.dockerSocketPath);
  checks.push(check('docker', 'Docker integration', !dockerConfigured ? 'warning' : dockerExists ? 'ok' : 'error', !dockerConfigured ? 'Docker socket integration is disabled.' : dockerExists ? 'Configured Docker socket path exists.' : 'Docker socket is configured but not present in the NEXUS container.'));
  const composeConfigured = Boolean(config.composeProjectsRoot);
  const composeExists = composeConfigured && fs.existsSync(config.composeProjectsRoot);
  checks.push(check('compose', 'Compose project directory', !composeConfigured ? 'warning' : composeExists ? 'ok' : 'error', !composeConfigured ? 'Compose project directory is not configured.' : composeExists ? 'Configured project directory exists.' : 'Configured project directory does not exist in the NEXUS container.'));
  let dataStatus = 'warning', dataDetail = `Persistent data directory ${dataDir} does not exist.`;
  try {
    const stat = fs.statSync(dataDir);
    if (!stat.isDirectory()) { dataStatus = 'error'; dataDetail = 'Persistent data path exists but is not a directory.'; }
    else { fs.accessSync(dataDir, fs.constants.R_OK | fs.constants.W_OK); dataStatus = 'ok'; dataDetail = 'Persistent data directory is readable and writable.'; }
  } catch (error) {
    if (error.code !== 'ENOENT') { dataStatus = 'error'; dataDetail = 'Persistent data directory is not readable and writable by the NEXUS process.'; }
  }
  checks.push(check('data', 'Persistent data storage', dataStatus, dataDetail));
  checks.push(check('webhook', 'Alert webhook', config.webhookUrl ? 'ok' : 'warning', config.webhookUrl ? 'HTTPS webhook is configured.' : 'No alert webhook is configured; alerts remain available in the dashboard.'));
  const errors = checks.filter(item => item.status === 'error').length;
  const warnings = checks.filter(item => item.status === 'warning').length;
  return { checks, summary: { total: checks.length, passed: checks.filter(item => item.status === 'ok').length, warnings, errors }, generatedAt: new Date().toISOString() };
}
