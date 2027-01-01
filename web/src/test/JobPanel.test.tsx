import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('@xterm/xterm', () => import('./fakeTerminal'));
vi.mock('@xterm/addon-fit', () => import('./fakeTerminal'));

import type { DeploymentDetails, TemplateRights } from '../lib/templates';
import { JobPanel, rememberCommands } from '../views/templates/JobPanel';
import { Failure, fakeApi } from './fakeApi';
import { Terminal } from './fakeTerminal';

const ready: DeploymentDetails = {
  id: 'job-1', node: 'pve', vmid: 102, name: 'web', template: 'debian-13-standard_13.1-2_amd64.tar.zst', state: 'done', createdAt: '', finishedAt: '',
  steps: [{ id: 'create', state: 'done', percent: null }, { id: 'start', state: 'done', percent: null }, { id: 'network', state: 'done', percent: null }],
  failedStep: '', error: '', address: '192.168.1.57', log: [], result: null, canType: false, stopping: false, started: true,
  output: { run: 0, cols: 80, rows: 24, from: 0, to: 0, text: '' },
};
const withCommands = (state: DeploymentDetails['steps'][number]['state'], more: Partial<DeploymentDetails> = {}): DeploymentDetails => ({
  ...ready, steps: [...ready.steps, { id: 'commands', state, percent: null }], ...more,
});
const rights: TemplateRights = { missing: [], command: '', canDelete: true, version: '9.1.2', terminal: true };
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

/** The panel, and a server whose answer about the job may change while the test runs. */
async function open(job: DeploymentDetails | Failure, props: Partial<React.ComponentProps<typeof JobPanel>> = {}) {
  const server = { job };
  const api = fakeApi({ '/job-1': () => server.job, '/job-1/commands': {}, '/job-1/type': {}, '/job-1/stop': {} });
  const onOpenGuest = vi.fn();
  render(<JobPanel id="job-1" title="Debian 13" rights={rights} onOpenGuest={onOpenGuest} {...props} />);
  await wait(0);
  const asked = () => api.mock.calls.filter(([, init]) => init?.method !== 'POST').map(([url]) => String(url).split('?')[1]);
  const sent = (action: string) => api.mock.calls.filter(([url]) => String(url).endsWith(action)).map(([, init]) => JSON.parse(String(init!.body)));
  return { server, asked, sent, onOpenGuest };
}
const button = (name: string | RegExp) => screen.getByRole('button', { name });

beforeEach(() => void vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it('follows the steps and shows what Proxmox writes until there is output', async () => {
  const { server } = await open({
    ...ready, state: 'running', started: false, vmid: null, address: '', log: ['32768K ........ 42%'],
    steps: [{ id: 'download', state: 'running', percent: 42 }, { id: 'create', state: 'waiting', percent: null }],
  });
  expect(screen.getByText('Downloading the template (42%)…')).toBeInTheDocument();
  expect(screen.getByText('32768K ........ 42%')).toBeInTheDocument();
  server.job = ready;
  await wait(1000);
  expect(screen.getByText('Find its address')).toBeInTheDocument();
  expect(screen.getByText('192.168.1.57')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
});

it('prints only what is new, and passes answers on to the commands', async () => {
  const output = (from: number, text: string) => ({ run: 1, cols: 48, rows: 24, from, to: from + text.length, text });
  const { server, asked, sent } = await open(withCommands('running', { state: 'running', canType: true, output: output(0, 'Continue? [Y/n] ') }));
  expect(Terminal.last).toMatchObject({ shown: 'Continue? [Y/n] ', cols: 48, rows: 24 });
  fireEvent.change(screen.getByLabelText('Type into the terminal'), { target: { value: 'y' } });
  fireEvent.click(button('Send'));
  expect(sent('/type')).toEqual([{ text: 'y\r' }]);

  server.job = withCommands('done', { output: output(16, 'y\r\ndone'), result: { started: true, code: 0, failedLines: [] } });
  await wait(1000);
  expect(asked()).toEqual(['run=0&after=0', 'run=1&after=16']);
  expect(Terminal.last.shown).toBe('Continue? [Y/n] y\r\ndone');
  expect(screen.queryByLabelText('Type into the terminal')).toBeNull();
  await wait(10_000);
  expect(asked()).toHaveLength(2); // it is over: nothing more to ask
});

it('can be stopped', async () => {
  const running = withCommands('running', { state: 'running', canType: true });
  const { server, sent } = await open(running);
  server.job = { ...running, stopping: true };
  fireEvent.click(button('Stop'));
  await wait(0);
  expect(sent('/stop')).toHaveLength(1);
  expect(button('Stopping…')).toBeDisabled();
});

it('points at the lines that failed and at a missing program, and runs the corrected commands', async () => {
  rememberCommands('job-1', 'echo start\r\ncurl example.com\r\n');
  const text = '/tmp/tmp.x/commands: line 2: curl: command not found\r\n';
  const { sent } = await open(withCommands('failed', {
    state: 'failed', failedStep: 'commands', error: 'Your commands ended with an error (code 127).',
    result: { started: true, code: 127, failedLines: [2] }, output: { run: 1, cols: 48, rows: 24, from: 0, to: text.length, text },
  }));
  expect(screen.getByRole('alert')).toHaveTextContent('Your commands ended with an error (code 127).');
  expect(screen.getByText(/Lines that reported a problem:/)).toHaveTextContent('2 (curl example.com)');
  expect(screen.getByText('apt install -y curl')).toBeInTheDocument();
  fireEvent.click(button('Change and run again'));
  expect(screen.getByLabelText('Commands')).toHaveValue('echo start\ncurl example.com');
  fireEvent.change(screen.getByLabelText('Commands'), { target: { value: 'apt install -y curl' } });
  fireEvent.click(button('Run'));
  await wait(0);
  expect(sent('/commands')).toEqual([{ commands: 'apt install -y curl', cols: 80 }]);
});

it('gives a line for the Proxmox shell where NEXUS cannot open a terminal', async () => {
  await open(
    withCommands('failed', { state: 'failed', failedStep: 'commands', error: 'The commands did not run.', result: { started: false, manual: "pct exec 102 -- bash -c 'ls'" } }),
    { rights: { ...rights, version: '8.4.1', terminal: false } }
  );
  expect(screen.getByText("pct exec 102 -- bash -c 'ls'")).toBeInTheDocument();
  expect(screen.getByText('pct enter 102')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /terminal|run again/i })).toBeNull();
});

it("starts a TurnKey app's own set-up", async () => {
  const { sent, onOpenGuest } = await open({ ...ready, template: 'debian-12-turnkey-wordpress_18.2-1_amd64.tar.gz' }, { title: 'WordPress' });
  expect(screen.getByText(/^WordPress asks a few questions before it works/)).toBeInTheDocument();
  expect(screen.getByRole('link', { name: 'Open the app' })).toHaveAttribute('href', 'http://192.168.1.57');
  fireEvent.click(button('Container page'));
  expect(onOpenGuest).toHaveBeenCalledWith(expect.objectContaining({ vmid: 102 }));
  fireEvent.click(button('Finish the set-up'));
  await wait(0);
  expect(sent('/commands')).toEqual([{ commands: 'turnkey-init', cols: 80 }]);
});

it('offers a second try only while there is no container yet', async () => {
  const onRetry = vi.fn();
  const failed: DeploymentDetails = { ...ready, state: 'failed', failedStep: 'create', error: 'The storage is full.', started: false, address: '', log: ['extracting archive'], steps: [{ id: 'create', state: 'failed', percent: null }] };
  await open(failed, { onRetry });
  expect(screen.getByText('extracting archive')).toBeInTheDocument();
  fireEvent.click(button('Change something and try again'));
  expect(onRetry).toHaveBeenCalledOnce();
  cleanup();
  await open(withCommands('failed', { state: 'failed', failedStep: 'commands', error: 'Your commands ended with an error (code 1).' }), { onRetry });
  expect(screen.queryByRole('button', { name: /try again/ })).toBeNull();
});

it('keeps asking while NEXUS is unreachable, but not once NEXUS has forgotten the job', async () => {
  const { server, asked } = await open(withCommands('running', { state: 'running' }));
  const answer = vi.mocked(globalThis.fetch).getMockImplementation()!;
  vi.mocked(globalThis.fetch).mockRejectedValue(new TypeError('Failed to fetch'));
  await wait(1000);
  expect(screen.getByRole('alert')).toHaveTextContent('Failed to fetch');
  vi.mocked(globalThis.fetch).mockImplementation(answer);
  server.job = new Failure('NEXUS no longer knows this job. It forgets them when it restarts.', 404);
  await wait(3000);
  expect(screen.getByRole('alert')).toHaveTextContent('NEXUS no longer knows this job.');
  const before = asked().length;
  await wait(10_000);
  expect(asked()).toHaveLength(before);
});
