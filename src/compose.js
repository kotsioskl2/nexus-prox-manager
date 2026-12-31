import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { config } from './config.js';

const COMPOSE_FILES = ['compose.yaml', 'compose.yml', 'docker-compose.yaml', 'docker-compose.yml'];
const ACTIONS = new Set(['up', 'down', 'pull', 'update']);
const PROJECT_NAME = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,62}$/;
const activeProjects = new Set();
const dataDir = () => process.env.NEXUS_DATA_DIR || '/data';
const historyFile = () => path.join(dataDir(), 'compose-update-history.json');
let historyWriteQueue = Promise.resolve();

async function readHistory() {
  try {
    const parsed = JSON.parse(await fs.readFile(historyFile(), 'utf8'));
    return Array.isArray(parsed) ? parsed.filter(item => item && typeof item === 'object').slice(0, 100) : [];
  } catch (error) { if (error.code === 'ENOENT') return []; throw new Error('Compose update history is unreadable; refusing to overwrite it.'); }
}
function writeHistoryEntry(entry) {
  const operation = historyWriteQueue.then(async () => {
    const file = historyFile();
    await fs.mkdir(path.dirname(file), { recursive: true });
    const history = await readHistory();
    history.unshift(entry);
    const bounded = history.slice(0, 100);
    const temporary = `${file}.${process.pid}.tmp`;
    await fs.writeFile(temporary, JSON.stringify(bounded, null, 2), { mode: 0o600 });
    await fs.rename(temporary, file);
  });
  historyWriteQueue = operation.catch(() => {});
  return operation;
}
export async function listComposeUpdateHistory({ project = '', limit = 30 } = {}) {
  const history = await readHistory();
  return history.filter(item => !project || item.project === project).slice(0, Math.max(1, Math.min(100, Number(limit) || 30)));
}

function configuredRoot() {
  if (!config.composeProjectsRoot) throw new Error('Compose projects are not configured. Set COMPOSE_PROJECTS_ROOT and mount that folder read-only into NEXUS.');
  return config.composeProjectsRoot;
}
function validProjectName(name) {
  if (typeof name !== 'string' || !PROJECT_NAME.test(name)) throw new Error('Invalid Compose project name.');
  return name;
}
async function readProjectDirectory(root, name) {
  validProjectName(name);
  const rootReal = await fs.realpath(root);
  const candidate = path.join(rootReal, name);
  const stat = await fs.stat(candidate).catch(() => null);
  if (!stat?.isDirectory()) throw new Error('Compose project not found in the configured project root.');
  const directoryReal = await fs.realpath(candidate);
  if (!directoryReal.startsWith(`${rootReal}${path.sep}`)) throw new Error('Compose project path escapes the configured root.');
  for (const filename of COMPOSE_FILES) {
    const file = path.join(directoryReal, filename);
    const fileStat = await fs.stat(file).catch(() => null);
    if (fileStat?.isFile()) {
      const fileReal = await fs.realpath(file);
      if (!fileReal.startsWith(`${directoryReal}${path.sep}`)) throw new Error('Compose file path escapes its project directory.');
      return { name, directory: directoryReal, file: fileReal, fileName: filename, modifiedAt: fileStat.mtime.toISOString() };
    }
  }
  throw new Error('No supported Compose file found in this project folder.');
}

export async function listComposeProjects() {
  const root = configuredRoot();
  const rootReal = await fs.realpath(root);
  const entries = await fs.readdir(rootReal, { withFileTypes: true });
  const projects = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !PROJECT_NAME.test(entry.name)) continue;
    try { projects.push(await readProjectDirectory(rootReal, entry.name)); }
    catch (error) { if (!String(error.message).includes('No supported Compose file')) throw error; }
  }
  return projects.sort((a, b) => a.name.localeCompare(b.name));
}

async function runCommand(executable, args, { cwd, timeoutMs = 120000 } = {}) {
  await fs.mkdir('/tmp/nexus-docker-config', { recursive: true });
  return new Promise((resolve, reject) => {
    const safeEnv = {
      PATH: process.env.PATH || '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin',
      HOME: '/tmp', USER: 'node', NO_COLOR: '1',
      DOCKER_CONFIG: '/tmp/nexus-docker-config',
      ...(config.dockerSocketPath ? { DOCKER_HOST: `unix://${config.dockerSocketPath}` } : {}),
    };
    const child = spawn(executable, args, { cwd, env: safeEnv, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '', settled = false, timedOut = false, killTimer = null;
    const clearTimers = () => {
      clearTimeout(timer);
      if (killTimer) {
        clearTimeout(killTimer);
        killTimer = null;
      }
    };
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    const append = (current, chunk) => `${current}${chunk}`.slice(-80000);
    child.stdout.on('data', chunk => { stdout = append(stdout, chunk); });
    child.stderr.on('data', chunk => { stderr = append(stderr, chunk); });
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      killTimer = setTimeout(() => {
        if (!settled) {
          try { child.kill('SIGKILL'); } catch { /* Process may have already exited. */ }
        }
      }, 5000);
      killTimer.unref?.();
    }, timeoutMs);
    timer.unref?.();
    child.once('exit', () => {
      if (killTimer) {
        clearTimeout(killTimer);
        killTimer = null;
      }
    });
    child.on('error', error => { if (!settled) { settled = true; clearTimers(); reject(new Error(`Unable to start Docker Compose CLI: ${error.message}`)); } });
    child.on('close', (code, signal) => {
      if (settled) return;
      settled = true; clearTimers();
      if (timedOut) return reject(new Error(`Docker Compose timed out after ${Math.round(timeoutMs / 1000)} seconds.`));
      if (code !== 0) return reject(new Error((stderr.trim() || stdout.trim() || `Docker Compose exited with ${signal || code}.`).slice(-3000)));
      resolve({ stdout: stdout.trim(), stderr: stderr.trim(), exitCode: code });
    });
  });
}

export async function inspectComposeProject(name) {
  validProjectName(name);
  if (!config.dockerSocketPath) throw new Error('Docker socket integration must be enabled before inspecting Compose runtime state.');
  const project = await readProjectDirectory(configuredRoot(), name);
  const baseArgs = ['compose', '--project-directory', project.directory, '--project-name', project.name, '--file', project.file];
  const result = await runCommand(config.dockerComposePath, [...baseArgs, 'ps', '--all', '--format', 'json', '--orphans=false'], { cwd: project.directory, timeoutMs: 20000 });
  const trimmed = result.stdout.trim();
  let parsedItems = [];
  let parsedAsArray = false;
  if (trimmed.startsWith('[')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) {
        parsedItems = parsed;
        parsedAsArray = true;
      }
    } catch { /* Fall back to NDJSON parsing below. */ }
  }
  if (!parsedAsArray && trimmed) {
    const rows = trimmed.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    for (const row of rows) {
      try { parsedItems.push(JSON.parse(row)); } catch { continue; }
    }
  }
  const containers = [];
  for (const item of parsedItems) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const publishers = Array.isArray(item.Publishers) ? item.Publishers.slice(0, 12).map(port => {
      const target = Number(port.TargetPort), published = Number(port.PublishedPort);
      const protocol = String(port.Protocol || '').toLowerCase();
      return {
        url: String(port.URL || '').slice(0, 80),
        targetPort: Number.isInteger(target) && target >= 1 && target <= 65535 ? target : null,
        publishedPort: Number.isInteger(published) && published >= 1 && published <= 65535 ? published : null,
        protocol: ['tcp', 'udp'].includes(protocol) ? protocol : '',
      };
    }) : [];
    containers.push({
      name: String(item.Name || '').slice(0, 128),
      containerId: String(item.ID || item.Id || '').slice(0, 64),
      image: String(item.Image || '').slice(0, 255),
      service: String(item.Service || '').slice(0, 63),
      state: String(item.State || 'unknown').slice(0, 32).toLowerCase(),
      health: String(item.Health || '').slice(0, 32),
      exitCode: Number.isInteger(Number(item.ExitCode)) ? Number(item.ExitCode) : null,
      ports: publishers,
    });
  }
  const running = containers.filter(item => item.state === 'running').length;
  return { name: project.name, total: containers.length, running, stopped: containers.length - running, containers };
}

export async function runComposeProject({ name, action, confirmation = '' }) {
  validProjectName(name);
  if (!ACTIONS.has(action)) throw new Error('Unsupported Compose operation.');
  if (!config.dockerSocketPath) throw new Error('Docker socket integration must be enabled before running Compose operations.');
  if (action === 'down' && confirmation !== `DOWN ${name}`) throw new Error(`Type DOWN ${name} to confirm stopping and removing this Compose project’s containers and network.`);
  if (activeProjects.has(name)) throw new Error(`Compose project ${name} already has an operation in progress.`);
  activeProjects.add(name);
  try {
    const project = await readProjectDirectory(configuredRoot(), name);
    const baseArgs = ['compose', '--project-directory', project.directory, '--project-name', project.name, '--file', project.file];
    if (action === 'update') {
      const startedAt = new Date().toISOString();
      const composeText = await fs.readFile(project.file, 'utf8');
      const configSha256 = crypto.createHash('sha256').update(composeText).digest('hex');
      let before = null;
      try { before = await inspectComposeProject(project.name); } catch { /* Runtime snapshot is best-effort; update still validates its own config. */ }
      try {
        // Validate the effective Compose model before pulling or recreating anything.
        const validation = await runCommand(config.dockerComposePath, [...baseArgs, 'config', '--quiet'], { cwd: project.directory, timeoutMs: 30000 });
        const pulled = await runCommand(config.dockerComposePath, [...baseArgs, 'pull'], { cwd: project.directory, timeoutMs: 10 * 60 * 1000 });
        const deployed = await runCommand(config.dockerComposePath, [...baseArgs, 'up', '--detach'], { cwd: project.directory, timeoutMs: 10 * 60 * 1000 });
        let after = null;
        try { after = await inspectComposeProject(project.name); } catch { /* Record unavailable post-state explicitly. */ }
        const output = [validation.stdout, validation.stderr, pulled.stdout, pulled.stderr, deployed.stdout, deployed.stderr].filter(Boolean).join('\n');
        const entry = { id: crypto.randomUUID(), project: project.name, startedAt, completedAt: new Date().toISOString(), outcome: 'success', configSha256, steps: ['validate', 'pull', 'up'], before, after, rollback: { prepared: Boolean(before), method: 'Review the recorded pre-update container image references and restore the prior image tags in the Compose file before running Update again.', automatic: false } };
        let historyWarning = '';
        try { await writeHistoryEntry(entry); } catch (historyError) { historyWarning = `Update completed, but history could not be saved: ${historyError.message}`; }
        return { accepted: true, project: project.name, action, historyId: historyWarning ? null : entry.id, historyWarning, steps: entry.steps, output: output.slice(-6000), note: 'Compose recreated services whose image or configuration changed. Volumes were not removed; orphan containers were not removed. A pre-update runtime reference was recorded when available; rollback is a manual operation.' };
      } catch (error) {
        try { await writeHistoryEntry({ id: crypto.randomUUID(), project: project.name, startedAt, completedAt: new Date().toISOString(), outcome: 'failed', configSha256, steps: ['validate', 'pull', 'up'], before, after: null, error: String(error.message).slice(0, 500), rollback: { prepared: Boolean(before), automatic: false } }); } catch { /* Preserve the original Compose failure. */ }
        throw error;
      }
    }
    const actionArgs = action === 'up' ? ['up', '--detach'] : action === 'down' ? ['down'] : ['pull'];
    const result = await runCommand(config.dockerComposePath, [...baseArgs, ...actionArgs], { cwd: project.directory });
    return { accepted: true, project: project.name, action, output: [result.stdout, result.stderr].filter(Boolean).join('\n').slice(-4000) };
  } finally { activeProjects.delete(name); }
}

export const composeInternals = { validProjectName, readProjectDirectory, runCommand };
