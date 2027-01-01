import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cancelUpload, dismissTransfer, downloadTemplate, uploadTemplate, useTransfers } from '../lib/transfers';
import { Failure, fakeApi } from './fakeApi';

/** The browser's side of an upload, moved along by the test. */
class FakeRequest {
  static sent: FakeRequest[] = [];
  upload: { onprogress?: (event: { loaded: number; total: number }) => void } = {};
  onload = () => {};
  onerror = () => {};
  onabort = () => {};
  onloadend = () => {};
  status = 0;
  responseText = '';
  url = '';
  open(_method: string, url: string) {
    this.url = url;
  }
  setRequestHeader() {}
  send() {
    FakeRequest.sent.push(this);
  }
  abort() {
    this.onabort();
    this.onloadend();
  }
  sentSoFar(loaded: number, total = 1000) {
    act(() => this.upload.onprogress!({ loaded, total }));
  }
  answer(status: number, body: unknown) {
    Object.assign(this, { status, responseText: typeof body === 'string' ? body : JSON.stringify(body) });
    this.onload();
    this.onloadend();
  }
}

const VOLID = 'local:vztmpl/mine.tar.gz';
const file = new File(['x'.repeat(1000)], 'mine.tar.gz');
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const rows = () => renderHook(useTransfers).result.current;
const [CHECK, DOWNLOAD, TASK] = ['/templates/check', '/templates/download', '/tasks/'];

/** Starts an upload and waits until the browser sends the file. */
async function start(confirmReplace = vi.fn(async () => true)) {
  const result = uploadTemplate({ node: 'pve', storage: 'local', file, confirmReplace });
  await wait(0);
  return { result, confirmReplace, request: FakeRequest.sent.at(-1)! };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('XMLHttpRequest', FakeRequest);
  FakeRequest.sent = [];
});
afterEach(() => {
  rows().forEach((row) => act(() => dismissTransfer(row.id)));
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('an upload', () => {
  it('shows how far it is, how long it still takes, and where the file ended up', async () => {
    fakeApi({ [CHECK]: { name: 'mine.tar.gz' }, [TASK]: { status: { status: 'stopped', exitstatus: 'OK' }, log: [] } });
    const { result, request } = await start();
    expect(request.url).toBe('/api/nodes/pve/templates/upload?storage=local&filename=mine.tar.gz');
    expect(rows()[0]).toMatchObject({ from: 'device', name: 'mine.tar.gz', state: 'moving', percent: 0, secondsLeft: null });
    await wait(10_000);
    request.sentSoFar(250);
    expect(rows()[0]).toMatchObject({ state: 'moving', percent: 25, secondsLeft: 30 });
    request.sentSoFar(1000);
    expect(rows()[0].state).toBe('saving');
    request.answer(202, { task: 'UPID:pve:imgcopy', volid: VOLID });
    await wait(1500);
    expect(await result).toBe(VOLID);
    expect(rows()[0]).toMatchObject({ state: 'done', volid: VOLID });
  });

  it('asks before it replaces a file', async () => {
    const api = fakeApi({
      [CHECK]: (_url: string, init: RequestInit) => (JSON.parse(String(init.body)).replace ? { name: 'mine.tar.gz' } : new Failure('mine.tar.gz is already on local.', 409, { exists: true })),
    });
    const no = await start(vi.fn(async () => false));
    expect(await no.result).toBeNull();
    expect(no.confirmReplace).toHaveBeenCalledWith('mine.tar.gz');
    expect(rows()).toEqual([]);
    expect(FakeRequest.sent).toEqual([]);

    const yes = await start();
    expect(yes.request.url).toMatch(/&replace=1$/);
    expect(api).toHaveBeenCalledTimes(3);
    yes.request.answer(202, { task: 'demo-template-task', volid: VOLID });
    expect(await yes.result).toBe(VOLID);
  });

  it('says what went wrong', async () => {
    fakeApi({ [CHECK]: { name: 'mine.tar.gz' } });
    const outcomes: [(request: FakeRequest) => void, RegExp][] = [
      [(request) => request.answer(400, { error: 'The storage is full.' }), /^The storage is full\.$/],
      [(request) => request.answer(413, '<html>413 Request Entity Too Large</html>'), /does not allow files this big.*client_max_body_size/],
      [(request) => request.answer(502, '<html>Bad gateway</html>'), /NEXUS did not answer \(HTTP 502\)/],
      [(request) => { request.onerror(); request.onloadend(); }, /The connection broke/],
    ];
    for (const [end, message] of outcomes) {
      const { result, request } = await start();
      end(request);
      expect(await result).toBeNull();
      expect(rows()[0]).toMatchObject({ state: 'failed', error: expect.stringMatching(message) });
    }
  });

  it('can be cancelled, and warns before the page is closed', async () => {
    fakeApi({ [CHECK]: { name: 'mine.tar.gz' } });
    const closing = () => {
      const event = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(closing()).toBe(false);
    const { result } = await start();
    expect(closing()).toBe(true);
    const [{ id }] = rows();
    act(() => cancelUpload(id));
    expect(await result).toBeNull();
    expect(rows()).toEqual([]);
    expect(closing()).toBe(false);
  });
});

describe('a download', () => {
  it('follows the Proxmox task to its end', async () => {
    let task: object = { status: { status: 'running' }, log: [{ t: '  32768K ........  4% 42M' }, { t: '  65536K ........  61% 40M' }] };
    fakeApi({ [DOWNLOAD]: { task: 'UPID:pve:download', volid: VOLID }, [TASK]: () => task });
    const result = downloadTemplate('pve', 'Debian 13', { storage: 'local', template: 'debian.tar.zst' });
    await wait(1500);
    expect(rows()[0]).toMatchObject({ from: 'internet', name: 'Debian 13', state: 'moving', percent: 61 });
    task = { status: { status: 'stopped', exitstatus: 'OK' }, log: [] };
    await wait(1500);
    expect(await result).toBe(VOLID);
  });

  it("gives Proxmox's reason when it fails, and gives up when nobody answers", async () => {
    let task: object = { status: { status: 'stopped', exitstatus: 'checksum mismatch' }, log: [] };
    fakeApi({ [DOWNLOAD]: { task: 'UPID:pve:download', volid: VOLID }, [TASK]: () => task });
    const source = { storage: 'local', template: 'debian.tar.zst' };
    const failed = downloadTemplate('pve', 'Debian 13', source);
    await wait(1500);
    expect(await failed).toBeNull();
    expect(rows()[0]).toMatchObject({ state: 'failed', error: 'checksum mismatch' });

    task = new Failure('Timed out connecting to Proxmox.');
    const unanswered = downloadTemplate('pve', 'Debian 13', source);
    await wait(4 * 1500);
    expect(rows()[0].state).toBe('moving');
    await wait(1500);
    expect(await unanswered).toBeNull();
    expect(rows()[0].error).toBe("Can't see how it went: Timed out connecting to Proxmox.");
  });
});
