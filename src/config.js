import fs from 'node:fs';

const mode = (process.env.APP_MODE || 'demo').toLowerCase();
const pveUrl = (process.env.PVE_URL || '').trim().replace(/\/$/, '');
const pbsUrl = (process.env.PBS_URL || '').trim().replace(/\/$/, '');
const pbsTokenId = (process.env.PBS_TOKEN_ID || '').trim();
const pbsTokenSecret = (process.env.PBS_TOKEN_SECRET || '').trim();
const pbsCaFile = (process.env.PBS_CA_FILE || '').trim();
const tokenId = (process.env.PVE_TOKEN_ID || '').trim();
const tokenSecret = (process.env.PVE_TOKEN_SECRET || '').trim();
const caFile = (process.env.PVE_CA_FILE || '').trim();
const gameManagerUrl = (process.env.GAME_MANAGER_URL || '').trim();
const dockerSocketPath = (process.env.DOCKER_SOCKET_PATH || '').trim();
const composeProjectsRoot = (process.env.COMPOSE_PROJECTS_ROOT || '').trim();
const dockerComposePath = (process.env.DOCKER_CLI_PATH || '/usr/bin/docker').trim();
const webhookUrl = (process.env.NEXUS_WEBHOOK_URL || '').trim();
const webhookFormat = (process.env.NEXUS_WEBHOOK_FORMAT || 'auto').trim().toLowerCase();
const telegramChatId = (process.env.NEXUS_TELEGRAM_CHAT_ID || '').trim();
const trustProxyRaw = (process.env.TRUST_PROXY || '').trim();
const trustProxy = trustProxyRaw.toLowerCase() === 'true'
  ? true
  : trustProxyRaw && trustProxyRaw.toLowerCase() !== 'false'
    ? trustProxyRaw.split(',').map(item => item.trim()).filter(Boolean)
    : false;

export const config = {
  mode,
  port: Number(process.env.PORT || 8091),
  host: process.env.HOST || '0.0.0.0',
  authUser: process.env.APP_USER || 'admin',
  authPasswordHash: process.env.APP_PASSWORD_HASH || '',
  sessionSecret: process.env.SESSION_SECRET || '',
  cookieSecure: process.env.COOKIE_SECURE === 'true',
  pveUrl,
  pbsUrl,
  pbsTokenId,
  pbsTokenSecret,
  pbsCaFile,
  tokenId,
  tokenSecret,
  caFile,
  gameManagerUrl,
  dockerSocketPath,
  composeProjectsRoot,
  dockerComposePath,
  webhookUrl,
  webhookFormat,
  telegramChatId,
  trustProxy,
  timezone: (process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC').trim(),
  alertCpuThreshold: Number(process.env.ALERT_CPU_THRESHOLD || 90),
  alertMemoryThreshold: Number(process.env.ALERT_MEMORY_THRESHOLD || 90),
  alertStorageThreshold: Number(process.env.ALERT_STORAGE_THRESHOLD || 90),
  allowSnapshotRollback: process.env.ALLOW_SNAPSHOT_ROLLBACK === 'true',
  requestTimeoutMs: Number(process.env.PVE_TIMEOUT_MS || 8000),
  demo: mode !== 'live',
};

export function validateConfig() {
  if (!['demo', 'live'].includes(config.mode)) {
    throw new Error('APP_MODE must be either "demo" or "live".');
  }
  if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535) {
    throw new Error('PORT must be an integer between 1 and 65535.');
  }
  if (!Number.isInteger(config.requestTimeoutMs) || config.requestTimeoutMs < 1000 || config.requestTimeoutMs > 120000) {
    throw new Error('PVE_TIMEOUT_MS must be an integer between 1000 and 120000.');
  }
  if (config.composeProjectsRoot) {
    const segments = config.composeProjectsRoot.split('/').filter(Boolean);
    if (!config.composeProjectsRoot.startsWith('/') || config.composeProjectsRoot === '/' || !/^[A-Za-z0-9._/-]+$/.test(config.composeProjectsRoot) || segments.some(segment => segment === '.' || segment === '..')) {
      throw new Error('COMPOSE_PROJECTS_ROOT must be a non-root absolute path using only letters, numbers, dot, underscore, slash or hyphen.');
    }
  }
  if (config.dockerComposePath && (!config.dockerComposePath.startsWith('/') || config.dockerComposePath.includes('\0'))) {
    throw new Error('DOCKER_CLI_PATH must be an absolute executable path.');
  }
  if (config.dockerSocketPath && (!config.dockerSocketPath.startsWith('/') || config.dockerSocketPath.includes('\0'))) {
    throw new Error('DOCKER_SOCKET_PATH must be an absolute Unix socket path.');
  }
  if (config.webhookUrl) {
    let target;
    try { target = new URL(config.webhookUrl); } catch { throw new Error('NEXUS_WEBHOOK_URL must be a valid HTTPS URL.'); }
    if (target.protocol !== 'https:' || target.username || target.password) throw new Error('NEXUS_WEBHOOK_URL must use HTTPS and must not contain embedded credentials.');
  }
  if (!['auto', 'generic', 'discord', 'ntfy', 'telegram'].includes(config.webhookFormat)) {
    throw new Error('NEXUS_WEBHOOK_FORMAT must be one of: auto, generic, discord, ntfy, telegram.');
  }
  let webhookIsTelegram = config.webhookFormat === 'telegram';
  if (!webhookIsTelegram && config.webhookFormat === 'auto' && config.webhookUrl) {
    try { webhookIsTelegram = new URL(config.webhookUrl).hostname.toLowerCase() === 'api.telegram.org'; } catch { /* validated above */ }
  }
  if (webhookIsTelegram && config.webhookUrl && !config.telegramChatId) {
    throw new Error('NEXUS_TELEGRAM_CHAT_ID is required for Telegram webhook notifications.');
  }
  for (const [name, value] of [['ALERT_CPU_THRESHOLD', config.alertCpuThreshold], ['ALERT_MEMORY_THRESHOLD', config.alertMemoryThreshold], ['ALERT_STORAGE_THRESHOLD', config.alertStorageThreshold]]) {
    if (!Number.isFinite(value) || value < 1 || value > 100) throw new Error(`${name} must be between 1 and 100.`);
  }
  if (config.gameManagerUrl) {
    let target;
    try { target = new URL(config.gameManagerUrl); }
    catch { throw new Error('GAME_MANAGER_URL must be a valid HTTP or HTTPS URL.'); }
    if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) {
      throw new Error('GAME_MANAGER_URL must use HTTP or HTTPS and must not contain embedded credentials.');
    }
  }
  const pbsFieldsSet = Boolean(config.pbsUrl || config.pbsTokenId || config.pbsTokenSecret || config.pbsCaFile);
  if (pbsFieldsSet) {
    if (!config.pbsUrl || !config.pbsTokenId || !config.pbsTokenSecret) throw new Error('PBS_URL, PBS_TOKEN_ID and PBS_TOKEN_SECRET must be configured together.');
    const pbsTokenPattern = /^[A-Za-z0-9._-]+@[A-Za-z0-9._-]+![A-Za-z0-9._-]+$/;
    if (!pbsTokenPattern.test(config.pbsTokenId)) throw new Error('PBS_TOKEN_ID must look like user@realm!tokenname.');
    let pbsParsed;
    try { pbsParsed = new URL(config.pbsUrl); } catch { throw new Error('PBS_URL must be a valid HTTPS origin.'); }
    if (pbsParsed.protocol !== 'https:' || pbsParsed.username || pbsParsed.password || pbsParsed.search || pbsParsed.hash || pbsParsed.pathname !== '/') throw new Error('PBS_URL must be an HTTPS origin only (include port 8007; no path, credentials, query or fragment).');
    if (config.pbsCaFile && !fs.existsSync(config.pbsCaFile)) throw new Error(`PBS_CA_FILE does not exist: ${config.pbsCaFile}`);
  }
  if (config.mode === 'live') {
    const missing = [];
    if (!config.pveUrl) missing.push('PVE_URL');
    if (!config.tokenId) missing.push('PVE_TOKEN_ID');
    if (!config.tokenSecret) missing.push('PVE_TOKEN_SECRET');
    if (!config.authPasswordHash) missing.push('APP_PASSWORD_HASH');
    if (!config.sessionSecret || config.sessionSecret.length < 32) missing.push('SESSION_SECRET (at least 32 characters)');
    if (missing.length) throw new Error(`Live mode is missing required configuration: ${missing.join(', ')}`);
    const tokenPattern = /^[A-Za-z0-9._-]+@[A-Za-z0-9._-]+![A-Za-z0-9._-]+$/;
    if (!tokenPattern.test(config.tokenId)) throw new Error('PVE_TOKEN_ID must look like user@realm!tokenname.');
    let parsed;
    try { parsed = new URL(config.pveUrl); } catch { throw new Error('PVE_URL must be a valid HTTPS origin.'); }
    if (parsed.protocol !== 'https:') throw new Error('PVE_URL must use HTTPS.');
    if (parsed.username || parsed.password || parsed.search || parsed.hash || parsed.pathname !== '/') {
      throw new Error('PVE_URL must contain only the HTTPS origin (no path, credentials, query, or fragment).');
    }
    if (config.caFile && !fs.existsSync(config.caFile)) {
      throw new Error(`PVE_CA_FILE does not exist: ${config.caFile}`);
    }
  }
}
