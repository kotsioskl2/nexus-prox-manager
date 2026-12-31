import fs from 'node:fs';
import { config } from './config.js';
import { detectWebhookFormat } from './automation.js';

function check(id, label, status, detail) { return { id, label, status, detail }; }

function checkReadableFile(filePath, label, id) {
  try {
    fs.accessSync(filePath, fs.constants.R_OK);
    return check(id, label, 'ok', 'CA certificate file is readable.');
  } catch (error) {
    return check(id, label, 'error', error.code === 'ENOENT' ? 'Configured CA certificate file does not exist.' : 'Configured CA certificate file is not readable by the NEXUS process (use mode 0644 for public CA certs).');
  }
}

export function collectDiagnostics({ dataDir = process.env.NEXUS_DATA_DIR || '/data' } = {}) {
  const checks = [];
  checks.push(check('mode', 'Application mode', config.demo ? 'warning' : 'ok', config.demo ? 'Demo mode is active; Proxmox changes are simulated.' : 'Live mode is active.'));
  const pveComplete = Boolean(config.pveUrl && config.tokenId && config.tokenSecret);
  checks.push(check('proxmox', 'Proxmox credentials', pveComplete ? 'ok' : config.demo ? 'warning' : 'error', pveComplete ? 'Endpoint and API token are configured; secrets remain server-side.' : 'Proxmox endpoint or API token is incomplete.'));
  const authReady = Boolean(config.authPasswordHash && config.sessionSecret.length >= 32);
  checks.push(check('auth', 'Application authentication', authReady ? 'ok' : config.demo ? 'warning' : 'error', authReady ? 'Password hash and session secret are configured.' : config.demo ? 'Demo mode does not enforce live sign-in; configure both before switching to live mode.' : 'Set APP_PASSWORD_HASH and a SESSION_SECRET of at least 32 characters.'));
  checks.push(check('tls', 'Proxmox transport', config.demo ? 'warning' : config.pveUrl.startsWith('https://') ? 'ok' : 'error', config.demo ? 'Live transport is not active in demo mode.' : config.pveUrl.startsWith('https://') ? 'Proxmox endpoint uses HTTPS.' : 'Proxmox endpoint must use HTTPS.'));
  if (config.caFile) checks.push(checkReadableFile(config.caFile, 'Proxmox CA certificate', 'pve-ca'));
  const pbsAny = Boolean(config.pbsUrl || config.pbsTokenId || config.pbsTokenSecret);
  const pbsComplete = Boolean(config.pbsUrl && config.pbsTokenId && config.pbsTokenSecret);
  checks.push(check('pbs', 'Proxmox Backup Server', pbsComplete ? 'ok' : pbsAny ? 'error' : 'warning', pbsComplete ? 'PBS endpoint and token are configured.' : pbsAny ? 'PBS configuration is incomplete.' : 'PBS integration is not configured.'));
  if (config.pbsCaFile) checks.push(checkReadableFile(config.pbsCaFile, 'PBS CA certificate', 'pbs-ca'));
  const dockerConfigured = Boolean(config.dockerSocketPath);
  let dockerStatus = 'warning', dockerDetail = 'Docker socket integration is disabled.';
  if (dockerConfigured) {
    try {
      const st = fs.statSync(config.dockerSocketPath);
      if (!st.isSocket()) { dockerStatus = 'error'; dockerDetail = 'Configured DOCKER_SOCKET_PATH exists but is not a Unix socket.'; }
      else { fs.accessSync(config.dockerSocketPath, fs.constants.R_OK | fs.constants.W_OK); dockerStatus = 'ok'; dockerDetail = 'Docker socket is present and accessible.'; }
    } catch (error) {
      dockerStatus = 'error';
      dockerDetail = error.code === 'ENOENT' ? 'Docker socket is configured but not present in the NEXUS container.' : 'Docker socket exists but is not accessible by the NEXUS process (check DOCKER_GID).';
    }
  }
  checks.push(check('docker', 'Docker integration', dockerStatus, dockerDetail));
  const composeConfigured = Boolean(config.composeProjectsRoot);
  let composeStatus = 'warning', composeDetail = 'Compose project directory is not configured.';
  if (composeConfigured) {
    if (!dockerConfigured) {
      composeStatus = 'warning';
      composeDetail = 'COMPOSE_PROJECTS_ROOT is set while Docker integration is disabled.';
    } else {
      try {
        const st = fs.statSync(config.composeProjectsRoot);
        if (!st.isDirectory()) { composeStatus = 'error'; composeDetail = 'Configured Compose project path is not a directory.'; }
        else { fs.accessSync(config.composeProjectsRoot, fs.constants.R_OK); composeStatus = 'ok'; composeDetail = 'Configured project directory is readable.'; }
      } catch (error) {
        composeStatus = 'error';
        composeDetail = error.code === 'ENOENT' ? 'Configured project directory does not exist in the NEXUS container.' : 'Configured project directory is not readable by the NEXUS process (check permissions, e.g. mode 0755).';
      }
    }
  }
  checks.push(check('compose', 'Compose project directory', composeStatus, composeDetail));
  let dataStatus = 'warning', dataDetail = `Persistent data directory ${dataDir} does not exist.`;
  try {
    const stat = fs.statSync(dataDir);
    if (!stat.isDirectory()) { dataStatus = 'error'; dataDetail = 'Persistent data path exists but is not a directory.'; }
    else { fs.accessSync(dataDir, fs.constants.R_OK | fs.constants.W_OK); dataStatus = 'ok'; dataDetail = 'Persistent data directory is readable and writable.'; }
  } catch (error) {
    if (error.code !== 'ENOENT') { dataStatus = 'error'; dataDetail = 'Persistent data directory is not readable and writable by the NEXUS process.'; }
  }
  checks.push(check('data', 'Persistent data storage', dataStatus, dataDetail));
  const webhookFmt = config.webhookUrl ? detectWebhookFormat(config.webhookUrl, config.webhookFormat) : config.webhookFormat;
  const webhookMissingChat = Boolean(config.webhookUrl && webhookFmt === 'telegram' && !config.telegramChatId);
  checks.push(check('webhook', 'Alert webhook', webhookMissingChat ? 'error' : config.webhookUrl ? 'ok' : 'warning', webhookMissingChat ? 'Telegram webhook requires NEXUS_TELEGRAM_CHAT_ID.' : config.webhookUrl ? `HTTPS webhook is configured (${webhookFmt}).` : 'No alert webhook is configured; alerts remain available in the dashboard.'));
  const errors = checks.filter(item => item.status === 'error').length;
  const warnings = checks.filter(item => item.status === 'warning').length;
  return { mode: config.mode, checks, summary: { total: checks.length, passed: checks.filter(item => item.status === 'ok').length, warnings, errors }, generatedAt: new Date().toISOString() };
}
