import React, { useEffect, useRef, useState } from 'react';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { Monitor, Plug, Terminal, Unplug } from 'lucide-react';
import { api } from '../lib/api';
import { Badge, Button } from './ui';

export function GuestTerminal({
  node,
  type,
  vmid,
  running,
  serialPorts,
}: {
  node: string;
  type: 'qemu' | 'lxc';
  vmid: number;
  running: boolean;
  serialPorts: string[];
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<XTerm | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const observerRef = useRef<ResizeObserver | null>(null);
  const heartbeatRef = useRef<number | null>(null);
  const [status, setStatus] = useState<'idle' | 'connecting' | 'connected' | 'error'>('idle');
  const [message, setMessage] = useState('');
  const [serial, setSerial] = useState(serialPorts[0] || '');

  function disconnect() {
    if (heartbeatRef.current !== null) {
      window.clearInterval(heartbeatRef.current);
      heartbeatRef.current = null;
    }
    observerRef.current?.disconnect();
    observerRef.current = null;
    try {
      wsRef.current?.close();
    } catch {
      // ignore
    }
    wsRef.current = null;
    try {
      termRef.current?.dispose();
    } catch {
      // ignore
    }
    termRef.current = null;
    fitRef.current = null;
    setStatus('idle');
  }

  useEffect(() => () => disconnect(), []);

  async function connect() {
    if (!running) return;
    disconnect();
    setStatus('connecting');
    setMessage('');
    try {
      const body = type === 'qemu' && serial ? JSON.stringify({ serial }) : '{}';
      const session = await api(`/api/resources/${encodeURIComponent(node)}/${type}/${vmid}/console`, {
        method: 'POST',
        body,
      });
      if (session.demo) {
        setStatus('connected');
        const term = new XTerm({
          fontFamily: '"JetBrains Mono", ui-monospace, monospace',
          fontSize: 13,
          scrollback: 5000,
          theme: { background: '#070a10', foreground: '#e2e8f0', cursor: '#22d3ee' },
        });
        const fit = new FitAddon();
        term.loadAddon(fit);
        if (containerRef.current) {
          containerRef.current.innerHTML = '';
          term.open(containerRef.current);
          fit.fit();
        }
        term.writeln('\x1b[36mNEXUS demo terminal\x1b[0m — live shell requires APP_MODE=live and VM.Console.');
        termRef.current = term;
        fitRef.current = fit;
        return;
      }

      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${proto}//${window.location.host}${session.wsPath}`, 'binary');
      ws.binaryType = 'arraybuffer';
      wsRef.current = ws;

      const decoder = new TextDecoder('utf-8');
      const term = new XTerm({
        cursorBlink: true,
        convertEol: false,
        fontFamily: '"JetBrains Mono", ui-monospace, monospace',
        fontSize: 13,
        lineHeight: 1.25,
        scrollback: 5000,
        theme: { background: '#070a10', foreground: '#e2e8f0', cursor: '#22d3ee', selectionBackground: '#1e3a52' },
      });
      const fit = new FitAddon();
      term.loadAddon(fit);
      termRef.current = term;
      fitRef.current = fit;

      if (containerRef.current) {
        containerRef.current.innerHTML = '';
        term.open(containerRef.current);
        fit.fit();
      }

      const sendResize = () => {
        if (ws.readyState !== WebSocket.OPEN) return;
        const cols = Math.max(20, Math.min(240, term.cols || 80));
        const rows = Math.max(5, Math.min(100, term.rows || 24));
        ws.send(new TextEncoder().encode(`1:${cols}:${rows}:`));
      };

      term.onData((data) => {
        if (ws.readyState !== WebSocket.OPEN) return;
        const payload = new TextEncoder().encode(data);
        ws.send(new TextEncoder().encode(`0:${payload.length}:${data}`));
      });
      term.onResize(sendResize);

      const obs = new ResizeObserver(() => {
        try {
          fit.fit();
        } catch {
          // ignore
        }
      });
      if (containerRef.current) obs.observe(containerRef.current);
      observerRef.current = obs;

      ws.onopen = () => {
        setStatus('connected');
        try {
          fit.fit();
        } catch {
          // ignore
        }
        sendResize();
        term.focus();
        heartbeatRef.current = window.setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(new TextEncoder().encode('2'));
          }
        }, 30000);
      };
      ws.onmessage = (event) => {
        const output =
          event.data instanceof ArrayBuffer
            ? decoder.decode(event.data, { stream: true })
            : typeof event.data === 'string'
            ? event.data
            : '';
        if (output) term.write(output);
      };
      ws.onerror = () => {
        setMessage('Terminal connection failed. Verify VM.Console permission and PVE package versions.');
        setStatus('error');
      };
      ws.onclose = () => {
        if (heartbeatRef.current !== null) {
          window.clearInterval(heartbeatRef.current);
          heartbeatRef.current = null;
        }
        observerRef.current?.disconnect();
        observerRef.current = null;
        setStatus((prev) => (prev === 'error' ? 'error' : 'idle'));
      };
    } catch (err: any) {
      setMessage(err?.message || 'Unable to start guest terminal.');
      setStatus('error');
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Terminal className="w-4 h-4 text-cyan-400" />
          <span className="text-sm font-medium text-[var(--text)]">
            {type === 'lxc' ? 'Interactive LXC Shell' : 'QEMU Serial Console'}
          </span>
          <Badge tone={status === 'connected' ? 'green' : status === 'error' ? 'red' : 'slate'}>
            {status}
          </Badge>
        </div>
        <div className="flex items-center gap-2">
          {type === 'qemu' && serialPorts.length > 0 && (
            <select
              className="nexus-input !min-h-[34px] !py-1 !text-xs w-auto"
              value={serial}
              onChange={(e) => setSerial(e.target.value)}
            >
              {serialPorts.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
          )}
          {status === 'connected' ? (
            <Button size="sm" variant="danger" onClick={disconnect}>
              <Unplug className="w-3.5 h-3.5" /> Disconnect
            </Button>
          ) : (
            <Button size="sm" variant="primary" disabled={!running || status === 'connecting'} onClick={connect}>
              <Plug className="w-3.5 h-3.5" /> {status === 'connecting' ? 'Connecting…' : 'Connect'}
            </Button>
          )}
        </div>
      </div>

      {!running && (
        <div className="text-xs px-3 py-2.5 rounded-xl border border-amber-400/25 bg-amber-400/10 text-amber-200">
          Start this guest before opening its terminal.
        </div>
      )}
      {type === 'qemu' && !serialPorts.length && (
        <div className="text-xs px-3 py-2.5 rounded-xl border border-[var(--border-strong)] bg-white/[0.02] text-[var(--text-muted)]">
          No serial port detected on this VM. Use the Graphical Display (noVNC) option below or attach a serial socket in Proxmox.
        </div>
      )}
      {message && (
        <div className="text-xs px-3 py-2.5 rounded-xl border border-rose-400/30 bg-rose-500/10 text-rose-300">
          {message}
        </div>
      )}

      <div
        ref={containerRef}
        className="w-full h-[360px] rounded-xl border border-[var(--border-strong)] bg-[#070a10] overflow-hidden"
      >
        {status === 'idle' && (
          <div className="h-full flex flex-col items-center justify-center text-xs text-[var(--text-soft)] gap-2">
            <Terminal className="w-6 h-6 opacity-50" />
            Click Connect to open a self-hosted offline xterm.js session.
          </div>
        )}
      </div>
    </div>
  );
}

export function QemuVncConsole({
  node,
  vmid,
  running,
}: {
  node: string;
  vmid: number;
  running: boolean;
}) {
  const screenRef = useRef<HTMLDivElement | null>(null);
  const rfbRef = useRef<any>(null);
  const [status, setStatus] = useState<'idle' | 'connecting' | 'connected' | 'error'>('idle');
  const [message, setMessage] = useState('');

  function disconnect() {
    try {
      rfbRef.current?.disconnect();
    } catch {
      // ignore
    }
    rfbRef.current = null;
    if (screenRef.current) screenRef.current.innerHTML = '';
    setStatus('idle');
  }

  useEffect(() => () => disconnect(), []);

  async function connect() {
    if (!running) return;
    disconnect();
    setStatus('connecting');
    setMessage('');
    try {
      const session = await api(`/api/resources/${encodeURIComponent(node)}/qemu/${vmid}/vnc-console`, {
        method: 'POST',
        body: '{}',
      });
      if (session.demo) {
        setStatus('error');
        setMessage('Graphical VM console is simulated only in live mode.');
        return;
      }
      const noVncUrl = 'https://cdn.jsdelivr.net/npm/@novnc/novnc@1.6.0/core/rfb.js';
      const mod: any = await import(/* @vite-ignore */ noVncUrl);
      const RFB = mod.default;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const rfb = new RFB(screenRef.current, `${proto}//${window.location.host}${session.wsPath}`, {
        credentials: { password: session.password },
      });
      rfb.scaleViewport = true;
      rfb.resizeSession = true;
      rfb.showDotCursor = true;
      rfb.addEventListener('connect', () => setStatus('connected'));
      rfb.addEventListener('disconnect', () => setStatus('idle'));
      rfb.addEventListener('credentialsrequired', () => {
        setMessage('Proxmox requested console credentials again.');
        setStatus('error');
      });
      rfbRef.current = rfb;
    } catch (err: any) {
      setMessage(err?.message || 'Unable to start graphical VM console.');
      setStatus('error');
    }
  }

  return (
    <div className="space-y-3 mt-6 pt-5 border-t border-[var(--border)]">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Monitor className="w-4 h-4 text-cyan-400" />
          <span className="text-sm font-medium text-[var(--text)]">Graphical VM Display (noVNC)</span>
          <Badge tone={status === 'connected' ? 'green' : status === 'error' ? 'red' : 'slate'}>
            {status}
          </Badge>
        </div>
        {status === 'connected' ? (
          <Button size="sm" variant="danger" onClick={disconnect}>
            Disconnect
          </Button>
        ) : (
          <Button size="sm" variant="secondary" disabled={!running || status === 'connecting'} onClick={connect}>
            {status === 'connecting' ? 'Connecting…' : 'Open Display'}
          </Button>
        )}
      </div>
      {message && (
        <div className="text-xs px-3 py-2.5 rounded-xl border border-rose-400/30 bg-rose-500/10 text-rose-300">
          {message}
        </div>
      )}
      <div
        ref={screenRef}
        className="w-full h-[380px] rounded-xl border border-[var(--border-strong)] bg-[#05080d] flex items-center justify-center overflow-hidden text-xs text-[var(--text-soft)]"
      >
        {status === 'idle' && 'Click Open Display to connect via Proxmox VNC proxy.'}
      </div>
    </div>
  );
}
