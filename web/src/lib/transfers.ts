import { useSyncExternalStore } from 'react';
import { ApiError, api, triggerUnauthorized } from './api';

/** A template on its way to the server, from this device or from the internet. */
export interface Transfer {
  id: number;
  from: 'device' | 'internet';
  name: string;
  state: 'checking' | 'moving' | 'saving' | 'done' | 'failed';
  percent: number | null;
  /** Only while this device sends a file. */
  secondsLeft: number | null;
  error: string;
  /** Where the finished file is, as Proxmox names it. */
  volid: string;
}

// Kept outside the page, so that looking at another page does not stop an upload.
let transfers: Transfer[] = [];
let lastId = 0;
const listeners = new Set<() => void>();
const requests = new Map<number, XMLHttpRequest>();

function publish(next: Transfer[]) {
  transfers = next;
  listeners.forEach((listener) => listener());
}
const update = (id: number, change: Partial<Transfer>) =>
  publish(transfers.map((item) => (item.id === id ? { ...item, ...change } : item)));
function begin(from: Transfer['from'], name: string, state: Transfer['state']): number {
  const id = ++lastId;
  publish([{ id, from, name, state, percent: null, secondsLeft: null, error: '', volid: '' }, ...transfers]);
  return id;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
export const useTransfers = (): Transfer[] => useSyncExternalStore(subscribe, () => transfers);

export const dismissTransfer = (id: number) => publish(transfers.filter((item) => item.id !== id));

/** Stops an upload. Proxmox throws away what it already received. */
export function cancelUpload(id: number) {
  requests.get(id)?.abort();
  dismissTransfer(id);
}

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Waits for a Proxmox task and throws when it fails. */
export async function followTask(node: string, upid: string | null, onPercent: (percent: number) => void = () => {}) {
  if (!upid || upid.startsWith('demo-')) return;
  for (let unanswered = 0; ; ) {
    await pause(1500);
    let task: any;
    try {
      task = await api(`/api/nodes/${encodeURIComponent(node)}/tasks/${encodeURIComponent(upid)}`);
      unanswered = 0;
    } catch (error: any) {
      if (++unanswered >= 5) throw new Error(`Can't see how it went: ${error.message}`);
      continue;
    }
    const lines: string[] = (task.log || []).map((line: any) => String(line?.t ?? line ?? ''));
    const percent = lines.join('\n').match(/\b\d{1,3}(?=%)/g)?.at(-1);
    if (percent) onPercent(Number(percent));
    if (task.status?.status !== 'stopped') continue;
    const result = String(task.status.exitstatus || '');
    if (/^(OK|WARNINGS)/.test(result)) return;
    throw new Error(result || 'Proxmox gave no result.');
  }
}

/** Lets Proxmox download a template by itself. Resolves with its place on the server, or null. */
export async function downloadTemplate(node: string, name: string, source: { storage: string; template: string } | { storage: string; url: string; filename: string }): Promise<string | null> {
  const id = begin('internet', name, 'moving');
  try {
    const route = 'url' in source ? 'link' : 'download';
    const { task, volid } = await api(`/api/nodes/${encodeURIComponent(node)}/templates/${route}`, { method: 'POST', body: JSON.stringify(source) });
    await followTask(node, task, (percent) => update(id, { percent }));
    update(id, { state: 'done', volid });
    return volid;
  } catch (error: any) {
    update(id, { state: 'failed', error: error.message });
    return null;
  }
}

/** Sends a file from this device. Resolves with its place on the server, or null. */
export async function uploadTemplate({ node, storage, file, confirmReplace }: {
  node: string;
  storage: string;
  file: File;
  /** Asked when the server already has a file with this name. */
  confirmReplace: (name: string) => Promise<boolean>;
}): Promise<string | null> {
  const id = begin('device', file.name, 'checking');
  const base = `/api/nodes/${encodeURIComponent(node)}/templates`;
  const check = (replace: boolean) =>
    api<{ name: string }>(`${base}/check`, { method: 'POST', body: JSON.stringify({ storage, filename: file.name, size: file.size, replace }) });
  let replace = false;
  try {
    const checked = await check(false).catch(async (error) => {
      if (!(error instanceof ApiError) || !error.data?.exists) throw error;
      if (!(await confirmReplace(file.name))) return null;
      replace = true;
      return check(true);
    });
    if (!checked) {
      dismissTransfer(id);
      return null;
    }
    update(id, { state: 'moving', percent: 0, name: checked.name });
    const { task, volid } = await send(id, `${base}/upload?storage=${encodeURIComponent(storage)}&filename=${encodeURIComponent(file.name)}${replace ? '&replace=1' : ''}`, file);
    update(id, { state: 'saving', percent: null, secondsLeft: null });
    await followTask(node, task);
    update(id, { state: 'done', volid });
    return volid;
  } catch (error: any) {
    update(id, { state: 'failed', error: error.message });
    return null;
  }
}

/** fetch() cannot report how much of a file has been sent, so this uses the older XMLHttpRequest. */
function send(id: number, url: string, file: File): Promise<{ task: string; volid: string }> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    const startedAt = Date.now();
    requests.set(id, request);
    request.open('POST', url);
    request.setRequestHeader('Content-Type', 'application/octet-stream');
    request.upload.onprogress = ({ loaded, total }) => {
      const seconds = (Date.now() - startedAt) / 1000;
      update(id, {
        percent: total ? (loaded / total) * 100 : null,
        // The first moments say nothing about the speed.
        secondsLeft: seconds > 3 && loaded ? Math.round(((total - loaded) * seconds) / loaded) : null,
        ...(loaded >= total ? { state: 'saving' as const } : {}),
      });
    };
    request.onload = () => {
      let data: any = null;
      try {
        data = JSON.parse(request.responseText);
      } catch {
        // not an answer from NEXUS
      }
      if (request.status === 401) triggerUnauthorized();
      if (request.status < 300 && data) resolve(data);
      else if (data) reject(new ApiError(data, request.status));
      else if (request.status === 413) reject(new Error('The web server in front of NEXUS does not allow files this big. Open NEXUS by its own address, or raise the limit there (client_max_body_size in nginx).'));
      else reject(new Error(`NEXUS did not answer (HTTP ${request.status}).`));
    };
    request.onabort = () => reject(new Error('Cancelled.'));
    request.onerror = () => reject(new Error('The connection broke. Check that this device is still on the network and try again.'));
    request.onloadend = () => {
      requests.delete(id);
      stayAwake();
    };
    request.send(file);
    stayAwake();
  });
}

let screenLock: { release: () => Promise<void> } | null = null;
/** A phone that turns its screen off pauses the upload. Browsers allow this only on https; elsewhere the page asks the person. */
async function stayAwake() {
  try {
    if (!requests.size) {
      await screenLock?.release();
      screenLock = null;
    } else if (document.visibilityState === 'visible') {
      screenLock = (await (navigator as any).wakeLock?.request('screen')) ?? null;
    }
  } catch {
    // The phone may say no, for example when its battery is low.
  }
}

if (typeof window !== 'undefined') {
  document.addEventListener('visibilitychange', () => void stayAwake()); // the lock ends when the page is hidden
  window.addEventListener('beforeunload', (event) => {
    if (requests.size) event.preventDefault(); // "Leave site? Changes may not be saved."
  });
}
