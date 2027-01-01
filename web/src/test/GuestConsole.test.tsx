import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@xterm/xterm', () => import('./fakeTerminal'));
vi.mock('@xterm/addon-fit', () => import('./fakeTerminal'));

import { fakeApi } from './fakeApi';
import { Terminal } from './fakeTerminal';
import { GuestTerminal } from '../components/GuestConsole';

class FakeWS {
  static OPEN = 1;
  static last: FakeWS;
  readyState = 1;
  binaryType = 'arraybuffer';
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  sent: string[] = [];
  constructor(public url: string, public protocols?: unknown) {
    FakeWS.last = this;
    queueMicrotask(() => this.onopen?.());
  }
  send(data: Uint8Array) {
    this.sent.push(new TextDecoder().decode(data));
  }
  close() {
    this.readyState = 3;
    this.onclose?.();
  }
}

describe('GuestTerminal', () => {
  beforeEach(() => {
    vi.stubGlobal('WebSocket', FakeWS);
    fakeApi({ '/console': { wsPath: '/api/console/ws?session=abc' } });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('opens WebSocket with binary subprotocol and survives disconnect without React removeChild errors', async () => {
    render(<GuestTerminal node="pve" type="lxc" vmid={101} running serialPorts={[]} />);
    fireEvent.click(screen.getByRole('button', { name: /Connect/i }));

    expect(await screen.findByText('connected')).toBeInTheDocument();
    expect(FakeWS.last.protocols).toBe('binary');

    fireEvent.click(screen.getByRole('button', { name: /Disconnect/i }));
    expect(await screen.findByText('idle')).toBeInTheDocument();
    expect(screen.getByText(/Click Connect/)).toBeInTheDocument();
  });

  it("can connect by itself, hides Proxmox's OK and sends typed lines and keys", async () => {
    render(<GuestTerminal node="pve" type="lxc" vmid={101} running serialPorts={[]} autoConnect />);
    expect(await screen.findByText('connected')).toBeInTheDocument();
    for (const data of ['OK', 'root@nexus:~# ', 'OK is fine here']) act(() => FakeWS.last.onmessage?.({ data }));
    expect(Terminal.last.shown).toBe('root@nexus:~# OK is fine here');

    fireEvent.change(screen.getByLabelText('Type into the terminal'), { target: { value: 'echo é' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
    fireEvent.click(screen.getByRole('button', { name: 'Ctrl+C' }));
    Terminal.last.modes.applicationCursorKeysMode = true;
    fireEvent.click(screen.getByRole('button', { name: 'Up' }));
    expect(FakeWS.last.sent.slice(-3)).toEqual(['0:8:echo é\r', '0:1:\x03', '0:3:\x1bOA']); // the length counts bytes
  });
});
