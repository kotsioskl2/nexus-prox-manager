import { randomUUID } from 'node:crypto';
import { cleanCommands, runInGuestShell } from './guest-shell.js';
import { validateCreateGuestInput } from './proxmox.js';

const MAX_KEPT = 20;
const MAX_ACTIVE = 3;
const MAX_OUTPUT = 256 * 1024;
const LOG_LINES = 40;
/** The height of the terminal the commands run in. The browser shows it in the same size, so menus and dialogs fit. */
const ROWS = 24;
const ADDRESS_WAIT_MS = 40_000;

/** Checks a whole "new container" request at once, before anything happens on the server. */
export function validateDeployment(input) {
  const { download } = input;
  const template = download ? `${download.storage}:vztmpl/${download.template}` : input.template;
  const { node, vmid, ...guest } = validateCreateGuestInput({ ...input, type: 'lxc', template, rootShell: true, vmid: input.vmid || 100 });
  const commands = cleanCommands(input.commands);
  const start = input.start !== false;
  if (commands && !start) throw new Error('Commands can only run in a container that is started.');
  return { node, vmid: input.vmid ? vmid : null, guest, download: download ? { storage: download.storage, template: download.template } : null, start, commands, cols: safeCols(input.cols) };
}

const safeCols = value => Math.max(30, Math.min(200, Math.round(Number(value)) || 100));

/** Proxmox errors in words that say what to do; anything unknown stays as Proxmox put it. */
export function explainFailure(message) {
  const text = String(message || '').replace(/^Proxmox API error: /, '').trim();
  const [, path, right] = text.match(/Permission check failed \(([^,)]+), ([^)]+)\)/) || [];
  if (right) return `Proxmox does not let NEXUS do this yet: the right ${right} on ${path} is missing.`;
  if (/Permission check failed/i.test(text)) return 'Proxmox does not let NEXUS do this yet: a right is missing.';
  if (/no space left on device|out of data space|not enough free space/i.test(text)) return `The storage is full. Proxmox says: ${text}`;
  if (/unable to resolve host|temporary failure in name resolution|network is unreachable/i.test(text)) return `Your Proxmox server has no internet connection. Proxmox says: ${text}`;
  const [, refusal] = text.match(/^Proxmox refused the terminal \((401[^)]*)\)/) || [];
  if (refusal) return `Proxmox did not let NEXUS open the container's terminal. Older versions never do, so updating Proxmox may help. (${refusal})`;
  if (/unsupported .*(version|distribution)|unable to detect OS/i.test(text)) return `Proxmox does not support this system. Try another template. Proxmox says: ${text}`;
  return text || 'Proxmox gave no reason.';
}

/** The same commands as one line for the Proxmox shell, for servers where NEXUS cannot open a terminal. */
export function manualCommand({ vmid, template, commands }) {
  const shell = /alpine/i.test(template) ? 'sh' : 'bash';
  return `pct exec ${vmid} -- ${shell} -c '${commands.replaceAll("'", `'\\''`)}'`;
}

/**
 * Makes containers from start to finish on the server: get the template, create, start, wait for the
 * network, run commands. The browser only watches, so a phone that goes to sleep stops nothing.
 */
export function createDeployments({ actions, audit = () => {}, pause = ms => new Promise(resolve => setTimeout(resolve, ms)), pollMs = 1500 }) {
  const jobs = new Map();

  const find = id => {
    const job = jobs.get(id);
    if (!job) throw Object.assign(new Error('NEXUS no longer knows this job. It forgets them when it restarts.'), { statusCode: 404 });
    return job;
  };
  const active = () => [...jobs.values()].filter(job => job.state === 'running');
  const summary = ({ id, node, vmid, name, template, state, createdAt, finishedAt, steps, failedStep, error, address }) => (
    { id, node, vmid, name, template, state, createdAt, finishedAt, steps, failedStep, error, address }
  );
  const print = (job, text) => {
    job.output += text;
    const excess = job.output.length - MAX_OUTPUT;
    if (excess > 0) {
      job.output = job.output.slice(excess);
      job.outputFrom += excess;
    }
  };

  /** Waits for a Proxmox task, keeping its progress and last lines for the browser. */
  async function follow(job, step, task) {
    step.task = task;
    for (let unanswered = 0; ;) {
      await pause(pollMs);
      let details;
      try {
        details = await actions.task({ node: job.node, upid: task });
        unanswered = 0;
      } catch (error) {
        if (++unanswered >= 10) throw new Error(`NEXUS lost track of the Proxmox task: ${error.message}`);
        continue;
      }
      const lines = (details.log || []).map(line => String(line?.t ?? line ?? '')).filter(line => line && line !== 'no content');
      job.log = lines.slice(-LOG_LINES);
      step.percent = Number(lines.findLast(line => /\b\d{1,3}%/.test(line))?.match(/\b(\d{1,3})%(?!.*\b\d{1,3}%)/)?.[1] ?? NaN);
      if (details.status?.status !== 'stopped') continue;
      const result = String(details.status.exitstatus || '');
      if (result === 'OK' || result.startsWith('WARNINGS')) return;
      throw new Error(result || 'The Proxmox task ended without a result.');
    }
  }

  async function findAddress(job) {
    let tries = Math.ceil(ADDRESS_WAIT_MS / pollMs);
    for (let fallback = ''; tries > 0 && !job.stopping; tries--) {
      const addresses = await actions.addresses({ node: job.node, vmid: job.vmid }).catch(() => []);
      fallback = addresses[0] || fallback;
      // IPv6 is often there first; the IPv4 address people type follows a moment later.
      if (fallback && (!fallback.includes(':') || tries < ADDRESS_WAIT_MS / pollMs - 8)) return fallback;
      await pause(pollMs);
    }
    return '';
  }

  async function runCommands(job, step, { commands, cols }) {
    job.output = '';
    job.outputFrom = 0;
    job.run += 1;
    job.cols = cols;
    job.result = null;
    let result;
    try {
      result = await runInGuestShell({
        commands,
        connect: handlers => actions.openShell({ node: job.node, vmid: job.vmid, cols, rows: ROWS, ...handlers }),
        cancelled: () => job.stopping,
        onReady: shell => { job.shell = shell; interrupt(job); }, // "Stop" may have come while the commands were on their way
        onOutput: text => print(job, text),
      });
    } catch (error) {
      if (job.stopping) { step.state = 'stopped'; return; }
      // They never started, so pasting them somewhere else cannot run them twice.
      job.result = { started: false, manual: manualCommand({ vmid: job.vmid, template: job.template, commands }) };
      throw new Error(`The commands did not run. ${explainFailure(error.message)}`);
    } finally {
      job.shell = null;
    }
    job.result = { started: true, ...result };
    if (result.code === 0) return;
    if (job.stopping) { step.state = 'stopped'; return; }
    if (result.code !== null) throw new Error(`Your commands ended with an error (code ${result.code}).`);
    throw new Error(result.closed
      ? 'The terminal closed before your commands finished. That is normal if they restart the container.'
      : 'Your commands are still running after 2 hours, so NEXUS stopped watching. They go on in the container.');
  }

  const work = {
    async download(job, step, { download }) {
      if (await actions.hasTemplate({ node: job.node, volid: job.volid })) { step.state = 'skipped'; return; }
      await follow(job, step, await actions.download({ node: job.node, ...download }));
    },
    async create(job, step, request) {
      const { task, vmid } = await actions.create({ node: job.node, vmid: request.vmid, ...request.guest });
      request.guest = null; // it holds the password
      job.vmid = vmid;
      await follow(job, step, task);
      job.created = true;
    },
    async start(job, step) {
      await follow(job, step, await actions.start({ node: job.node, vmid: job.vmid }));
      job.started = true;
    },
    async network(job, step) {
      job.address = await findAddress(job);
      if (!job.address) step.state = 'skipped';
    },
    commands: runCommands,
  };

  async function run(job, request) {
    for (const step of job.steps) {
      if (step.state !== 'waiting') continue;
      if (job.stopping) { step.state = 'stopped'; continue; }
      step.state = 'running';
      job.log = [];
      try {
        await work[step.id](job, step, request);
        if (step.state === 'running') step.state = 'done';
      } catch (error) {
        step.state = job.stopping ? 'stopped' : 'failed';
        if (!job.stopping) {
          job.failedStep = step.id;
          job.error = step.id === 'commands' ? error.message : explainFailure(error.message);
          break;
        }
      }
    }
    job.state = job.failedStep ? 'failed' : job.steps.some(step => step.state === 'stopped') ? 'stopped' : 'done';
    job.stopping = false;
    job.finishedAt = new Date().toISOString();
    audit({ action: 'container.setup', target: `${job.node}/${job.vmid ?? job.name}`, outcome: job.state === 'done' ? 'completed' : job.state, detail: job.failedStep ? `Step "${job.failedStep}" failed.` : job.steps.map(step => step.id).join(', ') });
  }

  const begin = (job, request) => {
    job.state = 'running';
    job.failedStep = '';
    job.error = '';
    job.finishedAt = null;
    job.done = run(job, request).catch(error => { // never let one job take NEXUS down
      Object.assign(job, { state: 'failed', error: error.message, finishedAt: new Date().toISOString(), shell: null });
    });
    return summary(job);
  };
  /** One Ctrl+C ends one program, and the script then goes on with its next line. So press it until the script is gone. */
  async function interrupt(job) {
    for (let presses = 0; job.stopping && job.shell && presses < 30; presses++) {
      job.shell.write('\x03');
      await pause(500);
    }
    if (job.shell) job.stopping = false; // this program ignores Ctrl+C, so let the person try again or wait
  }
  const assertRoom = () => {
    if (active().length >= MAX_ACTIVE) throw Object.assign(new Error('NEXUS is already setting up 3 containers. Wait for one to finish.'), { statusCode: 429 });
  };

  return {
    start(request) {
      assertRoom();
      const job = {
        id: randomUUID(), node: request.node, vmid: request.vmid, name: request.guest.name, volid: request.guest.template, template: request.guest.template.split('/').pop(),
        createdAt: new Date().toISOString(), address: '', log: [], output: '', outputFrom: 0, run: 0, cols: 100, result: null, shell: null, stopping: false, created: false, started: false,
        steps: [request.download && 'download', 'create', request.start && 'start', request.start && 'network', request.commands && 'commands'].filter(Boolean).map(id => ({ id, state: 'waiting', percent: null, task: null })),
      };
      jobs.set(job.id, job);
      for (const old of jobs.values()) {
        if (jobs.size <= MAX_KEPT) break;
        if (old.state !== 'running') jobs.delete(old.id);
      }
      return begin(job, request);
    },

    /** Runs commands in a container this page made; also the way to try again after a mistake. */
    runCommands(id, { commands: text, cols }) {
      const job = find(id);
      const commands = cleanCommands(text);
      if (!commands) throw new Error('Type at least one command.');
      if (job.state === 'running') throw Object.assign(new Error('This container is still being set up.'), { statusCode: 409 });
      if (!job.started) throw new Error('This container was never started.');
      assertRoom();
      job.steps = [...job.steps.filter(step => step.id !== 'commands'), { id: 'commands', state: 'waiting', percent: null, task: null }];
      audit({ action: 'guest.commands.run', target: `${job.node}/lxc/${job.vmid}`, detail: 'The commands themselves are not copied into the audit trail.' });
      return begin(job, { commands, cols: safeCols(cols) });
    },

    list: () => [...jobs.values()].reverse().map(summary),

    get(id, { run = 0, after = 0 } = {}) {
      const job = find(id);
      const from = Math.max(job.outputFrom, run === job.run ? Math.max(0, Number(after) || 0) : 0);
      return {
        ...summary(job), log: job.log, result: job.result, canType: Boolean(job.shell), stopping: job.stopping, started: job.started,
        output: { run: job.run, cols: job.cols, rows: ROWS, from, to: job.outputFrom + job.output.length, text: job.output.slice(from - job.outputFrom) },
      };
    },

    /** Passes an answer to the running commands, for example "y" and Enter. */
    type(id, text) {
      const job = find(id);
      if (typeof text !== 'string' || !text || text.length > 4096) throw new Error('Type something first.');
      if (!job.shell) throw Object.assign(new Error('No commands are running right now.'), { statusCode: 409 });
      job.shell.write(text);
      return { ok: true };
    },

    /** Stops a download or the running commands at once; creating and starting finish first, so nothing is left half made. */
    async stop(id) {
      const job = find(id);
      if (job.state !== 'running') return summary(job);
      job.stopping = true;
      interrupt(job);
      const step = job.steps.find(item => item.state === 'running');
      if (step?.id === 'download' && step.task) await actions.stopTask({ node: job.node, upid: step.task });
      return summary(job);
    },

    /** Resolves when the job has ended; used by tests. */
    finished: id => find(id).done,
  };
}
