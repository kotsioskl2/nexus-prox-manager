import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    cols = 80;
    rows = 24;
    loadAddon() {}
    open(el: HTMLElement) {
      el.appendChild(document.createElement('div'));
    }
    onData() {}
    onResize() {}
    focus() {}
    write() {}
    writeln() {}
    dispose() {}
  },
}));
vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class {
    fit() {}
  },
}));

import { GuestTerminal } from '../components/GuestConsole';

describe('GuestTerminal', () => {
  it('opens WebSocket with binary subprotocol and survives disconnect without React removeChild errors', async () => {
    const wsInstances: { url: string; protocols: any; close: () => void; onclose: (() => void) | null }[] = [];
    class FakeWS {
      static OPEN = 1;
      readyState = 1;
      binaryType = 'arraybuffer';
      onopen: (() => void) | null = null;
      onmessage: (() => void) | null = null;
      onerror: (() => void) | null = null;
      onclose: (() => void) | null = null;
      url: string;
      protocols: any;
      constructor(url: string, protocols?: any) {
        this.url = url;
        this.protocols = protocols;
        wsInstances.push(this);
        queueMicrotask(() => this.onopen?.());
      }
      send() {}
      close() {
        this.readyState = 3;
        this.onclose?.();
      }
    }
    vi.stubGlobal('WebSocket', FakeWS as any);
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ wsPath: '/api/console/ws?session=abc' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    );

    render(<GuestTerminal node="pve" type="lxc" vmid={101} running serialPorts={[]} />);
    fireEvent.click(screen.getByRole('button', { name: /Connect/i }));

    await waitFor(() => expect(screen.getByText('connected')).toBeInTheDocument());
    expect(wsInstances[0].protocols).toBe('binary');

    fireEvent.click(screen.getByRole('button', { name: /Disconnect/i }));
    await waitFor(() => expect(screen.getByText('idle')).toBeInTheDocument());
    expect(screen.getByText(/Click Connect/)).toBeInTheDocument();
  });
});
