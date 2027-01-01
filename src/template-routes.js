import { recordAudit } from './audit.js';
import { config } from './config.js';
import { demoDeploymentActions, demoTemplates } from './demo-templates.js';
import { createDeployments, explainFailure, validateDeployment } from './deployments.js';
import { openGuestShell } from './guest-shell.js';
import { createContainer, createGuestTermproxy, getTaskDetails, performPowerAction, stopTask } from './proxmox.js';
import { checkTemplateUpload, deleteTemplate, downloadTemplate, downloadTemplateFromLink, getContainerAddresses, getTemplateLibrary, getTemplateRights, listTemplates, sendTemplateFile, templateFileName } from './templates.js';

const MAX_UPLOADS = 2;
/** Commands may be 64 KB, and JSON escapes make them longer. */
const MAX_DEPLOYMENT_BYTES = 256 * 1024;
const TEMPLATE_PATH = /^\/api\/nodes\/([a-zA-Z0-9._-]+)\/templates(?:\/([a-z-]+))?$/;

const proxmoxActions = {
  hasTemplate: async ({ node, volid }) => (await listTemplates(node)).templates.some(item => item.volid === volid),
  download: async options => (await downloadTemplate(options)).task,
  task: getTaskDetails,
  stopTask,
  create: createContainer,
  start: async ({ node, vmid }) => (await performPowerAction({ node, type: 'lxc', vmid, action: 'start' })).task,
  addresses: getContainerAddresses,
  openShell: async ({ node, vmid, ...options }) => openGuestShell({ session: await createGuestTermproxy({ node, type: 'lxc', vmid }), config, ...options }),
};

/** Templates, and containers made from them. Returns a handler that answers true when a request was its own. */
export function createTemplateRoutes({ sendJson, readJson }) {
  const deployments = createDeployments({ actions: config.demo ? demoDeploymentActions : proxmoxActions, audit: recordAudit });
  const outcome = config.demo ? 'simulated' : 'accepted';
  let uploads = 0;

  /** Runs one change, writes it to the audit trail and turns a refusal into an answer the page can show. */
  async function change(res, { action, target }, work) {
    try {
      const result = await work();
      recordAudit({ action, target: result.volid || target, outcome });
      sendJson(res, 202, result);
    } catch (error) {
      const reason = explainFailure(error.message);
      recordAudit({ action, target, outcome: 'rejected', detail: reason });
      sendJson(res, error.exists ? 409 : error.statusCode || 400, { error: reason, ...(error.exists ? { exists: true } : {}) });
    }
  }

  async function upload({ req, res, url, node, unlimited }) {
    unlimited();
    res.setHeader('Connection', 'close');
    const target = { storage: url.searchParams.get('storage') || '', filename: url.searchParams.get('filename') || '', replace: url.searchParams.get('replace') === '1', size: Number(req.headers['content-length']) };
    uploads += 1;
    await change(res, { action: 'template.upload', target: `${node}/${target.storage}` }, async () => {
      if (uploads > MAX_UPLOADS) throw Object.assign(new Error('Two uploads are already running. Wait for one to finish.'), { statusCode: 429 });
      if (!config.demo) {
        const file = await checkTemplateUpload({ node, ...target });
        return { accepted: true, task: await sendTemplateFile({ node, ...file, source: req }), volid: file.volid };
      }
      const { name, size } = demoTemplates.check(target);
      for await (const chunk of req) void chunk;
      return demoTemplates.add(name, size);
    });
    uploads -= 1;
    if (!req.complete) {
      // Refused while the browser was still sending. It reads the answer only once it cannot send any more.
      req.resume();
      setTimeout(() => req.destroy(), 1000).unref();
    }
  }

  /** `unlimited()` lifts the time limit for receiving this request. */
  return async function handle({ req, res, url, pathname, unlimited }) {
    const [, node, part = ''] = pathname.match(TEMPLATE_PATH) || [];
    if (node) {
      const route = `${req.method} ${part}`;
      if (['GET ', 'GET library', 'GET rights'].includes(route)) {
        try {
          const [live, demo] = { '': [listTemplates, demoTemplates.list], library: [getTemplateLibrary, demoTemplates.library], rights: [getTemplateRights, demoTemplates.rights] }[part];
          sendJson(res, 200, await (config.demo ? demo : live)(node));
        } catch (error) { sendJson(res, 502, { error: explainFailure(error.message) }); }
        return true;
      }
      if (route === 'POST upload') { await upload({ req, res, url, node, unlimited }); return true; }
      if (!['POST download', 'POST link', 'POST check', 'POST delete'].includes(route)) return false;
      let body;
      try { body = await readJson(req); }
      catch (error) { sendJson(res, error.statusCode || 400, { error: error.message }); return true; }
      if (part === 'check') {
        try { sendJson(res, 200, await (config.demo ? demoTemplates.check(body) : checkTemplateUpload({ ...body, node }))); }
        catch (error) { sendJson(res, error.exists ? 409 : 400, { error: explainFailure(error.message), ...(error.exists ? { exists: true } : {}) }); }
        return true;
      }
      const storage = String(body.storage || '');
      if (part === 'download') {
        await change(res, { action: 'template.download', target: `${node}/${storage}` }, async () => (config.demo ? demoTemplates.add(templateFileName(body.template)) : downloadTemplate({ node, storage, template: body.template })));
      } else if (part === 'link') {
        await change(res, { action: 'template.download-link', target: `${node}/${storage}` }, async () => (config.demo ? demoTemplates.add(templateFileName(body.filename || body.url)) : downloadTemplateFromLink({ node, storage, url: body.url, filename: body.filename })));
      } else {
        await change(res, { action: 'template.delete', target: String(body.volid || '').slice(0, 220) }, async () => (config.demo ? demoTemplates.remove(body.volid) : deleteTemplate({ node, volid: body.volid })));
      }
      return true;
    }

    const [, id, verb = ''] = pathname.match(/^\/api\/deployments(?:\/([a-f0-9-]{36})(?:\/(commands|type|stop))?)?$/) || [];
    if (!id && pathname !== '/api/deployments') return false;
    const route = `${req.method} ${id ? verb || 'one' : 'all'}`;
    try {
      if (route === 'GET all') sendJson(res, 200, { deployments: deployments.list() });
      else if (route === 'GET one') sendJson(res, 200, deployments.get(id, { run: Number(url.searchParams.get('run')), after: Number(url.searchParams.get('after')) }));
      else if (route === 'POST all') {
        const request = validateDeployment(await readJson(req, MAX_DEPLOYMENT_BYTES));
        const job = deployments.start(request);
        recordAudit({ action: 'guest.create.lxc', target: `${request.node}/${request.vmid ?? 'next free ID'}`, outcome, detail: `${request.guest.name}; ${request.guest.cores} CPU; ${request.guest.memory} MB RAM; ${request.guest.diskGb} GB disk; ${job.template}` });
        sendJson(res, 202, job);
      } else if (route === 'POST commands') sendJson(res, 202, deployments.runCommands(id, await readJson(req, MAX_DEPLOYMENT_BYTES)));
      else if (route === 'POST type') sendJson(res, 200, deployments.type(id, (await readJson(req)).text));
      else if (route === 'POST stop') sendJson(res, 200, await deployments.stop(id));
      else return false;
    } catch (error) { sendJson(res, error.statusCode || 400, { error: explainFailure(error.message) }); }
    return true;
  };
}
