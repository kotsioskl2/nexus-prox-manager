import React, { useEffect, useRef, useState } from 'react';
import { Terminal as XTerm } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { Monitor, Plug, Terminal, Unplug } from 'lucide-react';
import { api } from '../lib/api';
import { TerminalInput } from './TerminalInput';
import { Badge, Button } from './ui';

export function GuestTerminal({
  node,
  type,
  vmid,
  running,
  serialPorts,
  autoConnect = false,
}: {
  node: string;
  type: 'qemu' | 'lxc';
  vmid: number;
  running: boolean;
  serialPorts: string[];
  autoConnect?: boolean;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<XTerm | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const observerRef = useRef<ResizeObserver | null>(null);
  const heartbeatRef = useRef<number | null>(null);
  const connectTokenRef = useRef(0);
  const [status, setStatus] = useState<'idle' | 'connecting' | 'connected' | 'error'>('idle');
  const [message, setMessage] = useState('');
  const [serial, setSerial] = useState(serialPorts[0] || '');

  useEffect(() => {
    setSerial((prev) => (prev && serialPorts.includes(prev) ? prev : serialPorts[0] || ''));
  }, [serialPorts]);

  function disconnect() {
    connectTokenRef.current += 1;
    if (heartbeatRef.current !== null) {
      window.clearInterval(heartbeatRef.current);
      heartbeatRef.current = null;
    }
    observerRef.current?.disconnect();
    observerRef.current = null;
    const ws = wsRef.current;
    wsRef.current = null;
    try {
      ws?.close();
    } catch {
      // ignore
    }
    const term = termRef.current;
    termRef.current = null;
    fitRef.current = null;
    try {
      term?.dispose();
    } catch {
      // ignore
    }
    setStatus('idle');
  }

  useEffect(() => {
    setMessage('');
    if (autoConnect) connect();
    return () => disconnect();
  }, [node, type, vmid]);

  function send(text: string) {
    const ws = wsRef.current;
    if (ws?.readyState !== WebSocket.OPEN) return;
    const encoder = new TextEncoder();
    ws.send(encoder.encode(`0:${encoder.encode(text).length}:${text}`));
  }

  async function connect() {
    if (!running) return;
    disconnect();
    const token = connectTokenRef.current;
    setStatus('connecting');
    setMessage('');
    try {
      const body = type === 'qemu' && serial ? JSON.stringify({ serial }) : '{}';
      const session = await api(`/api/resources/${encodeURIComponent(node)}/${type}/${vmid}/console`, {
        method: 'POST',
        body,
      });
      if (token !== connectTokenRef.current) return;
      if (session.demo) {
        setMessage('Interactive guest terminals are unavailable in demo mode.');
        setStatus('error');
        return;
      }
      const mountEl = containerRef.current;
      if (!mountEl) {
        setMessage('Terminal container is unavailable.');
        setStatus('error');
        return;
      }

      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const ws = new WebSocket(`${proto}//${window.location.host}${session.wsPath}`, 'binary');
      ws.binaryType = 'arraybuffer';
      wsRef.current = ws;

      const decoder = new TextDecoder('utf-8');
      let accepted = false;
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

      term.open(mountEl);
      fit.fit();

      const sendResize = () => {
        if (ws.readyState !== WebSocket.OPEN) return;
        const cols = Math.max(20, Math.min(240, term.cols || 80));
        const rows = Math.max(5, Math.min(100, term.rows || 24));
        ws.send(new TextEncoder().encode(`1:${cols}:${rows}:`));
      };

      term.onData(send);
      term.onResize(sendResize);

      const obs = new ResizeObserver(() => {
        try {
          fit.fit();
        } catch {
          // ignore
        }
      });
      obs.observe(mountEl);
      observerRef.current = obs;

      ws.onopen = () => {
        if (token !== connectTokenRef.current || wsRef.current !== ws) return;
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
        if (token !== connectTokenRef.current || wsRef.current !== ws) return;
        const output =
          event.data instanceof ArrayBuffer
            ? decoder.decode(event.data, { stream: true })
            : typeof event.data === 'string'
            ? event.data
            : '';
        if (!output) return;
        // Proxmox says OK once it has accepted the terminal; the shell's own output comes after that.
        term.write(accepted ? output : output.replace(/^OK/, ''));
        accepted = true;
      };
      ws.onerror = () => {
        if (token !== connectTokenRef.current || wsRef.current !== ws) return;
        setMessage('Terminal connection failed. Verify VM.Console permission and PVE package versions.');
        setStatus('error');
      };
      ws.onclose = () => {
        if (token !== connectTokenRef.current || wsRef.current !== ws) return;
        if (heartbeatRef.current !== null) {
          window.clearInterval(heartbeatRef.current);
          heartbeatRef.current = null;
        }
        observerRef.current?.disconnect();
        observerRef.current = null;
        setStatus((prev) => (prev === 'error' ? 'error' : 'idle'));
      };
    } catch (err: any) {
      if (token !== connectTokenRef.current) return;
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
        <div className="text-xs px-3 py-2.5 rounded-xl border border-[var(--border-strong)] bg-slate-500/[0.05] text-[var(--text-muted)]">
          No serial port detected on this VM. Use the Graphical Display (noVNC) option below or attach a serial socket in Proxmox.
        </div>
      )}
      {message && (
        <div className="text-xs px-3 py-2.5 rounded-xl border border-rose-400/30 bg-rose-500/10 text-rose-300">
          {message}
        </div>
      )}

      <div className="relative dark-surface w-full h-[360px] rounded-xl border border-[var(--border-strong)] bg-[#070a10] overflow-hidden">
        <div ref={containerRef} className="w-full h-full" />
        {status === 'idle' && (
          <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-xs text-slate-400 gap-2">
            <Terminal className="w-6 h-6 opacity-50" />
            Click Connect to open a self-hosted offline xterm.js session.
          </div>
        )}
      </div>
      {status === 'connected' && (
        <TerminalInput
          className="lg:hidden"
          onSend={send}
          arrow={(letter) => (termRef.current?.modes.applicationCursorKeysMode ? `\x1bO${letter}` : `\x1b[${letter}`)}
        />
      )}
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
  const connectTokenRef = useRef(0);
  const [status, setStatus] = useState<'idle' | 'connecting' | 'connected' | 'error'>('idle');
  const [message, setMessage] = useState('');

  function disconnect() {
    connectTokenRef.current += 1;
    const rfb = rfbRef.current;
    rfbRef.current = null;
    try {
      rfb?.disconnect();
    } catch {
      // ignore
    }
    setStatus('idle');
  }

  useEffect(() => {
    setMessage('');
    return () => disconnect();
  }, [node, vmid]);

  async function connect() {
    if (!running) return;
    disconnect();
    const token = connectTokenRef.current;
    setStatus('connecting');
    setMessage('');
    try {
      const session = await api(`/api/resources/${encodeURIComponent(node)}/qemu/${vmid}/vnc-console`, {
        method: 'POST',
        body: '{}',
      });
      if (token !== connectTokenRef.current) return;
      if (session.demo) {
        setStatus('error');
        setMessage('Graphical VM console is unavailable in demo mode.');
        return;
      }
      const { default: RFB } = await import('@novnc/novnc');
      if (token !== connectTokenRef.current) return;
      const mountEl = screenRef.current;
      if (!mountEl) {
        setStatus('error');
        setMessage('Display container is unavailable.');
        return;
      }
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const rfb = new RFB(mountEl, `${proto}//${window.location.host}${session.wsPath}`, {
        credentials: { password: session.password },
      });
      rfbRef.current = rfb;
      rfb.scaleViewport = true;
      rfb.resizeSession = true;
      rfb.showDotCursor = true;
      rfb.addEventListener('connect', () => {
        if (token !== connectTokenRef.current || rfbRef.current !== rfb) return;
        setStatus('connected');
      });
      rfb.addEventListener('disconnect', () => {
        if (token !== connectTokenRef.current || rfbRef.current !== rfb) return;
        rfbRef.current = null;
        setStatus((prev) => (prev === 'error' ? 'error' : 'idle'));
      });
      rfb.addEventListener('credentialsrequired', () => {
        if (token !== connectTokenRef.current || rfbRef.current !== rfb) return;
        setMessage('Proxmox requested console credentials again.');
        setStatus('error');
      });
      rfb.addEventListener('securityfailure', (e: any) => {
        if (token !== connectTokenRef.current || rfbRef.current !== rfb) return;
        setMessage(e?.detail?.reason ? `VNC security failure: ${e.detail.reason}` : 'VNC security handshake failed.');
        setStatus('error');
      });
    } catch (err: any) {
      if (token !== connectTokenRef.current) return;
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
      {!running && (
        <div className="text-xs px-3 py-2.5 rounded-xl border border-amber-400/25 bg-amber-400/10 text-amber-200">
          Start this VM before opening its graphical display.
        </div>
      )}
      {message && (
        <div className="text-xs px-3 py-2.5 rounded-xl border border-rose-400/30 bg-rose-500/10 text-rose-300">
          {message}
        </div>
      )}
      <div className="relative dark-surface w-full h-[380px] rounded-xl border border-[var(--border-strong)] bg-[#05080d] overflow-hidden">
        <div ref={screenRef} className="w-full h-full flex items-center justify-center" />
        {status === 'idle' && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-xs text-slate-400 px-4 text-center">
            Click Open Display to connect via Proxmox VNC proxy.
          </div>
        )}
      </div>
    </div>
  );
}
