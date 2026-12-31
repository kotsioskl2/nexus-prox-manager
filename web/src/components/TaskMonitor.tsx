import React, { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Loader2, X, XCircle } from 'lucide-react';
import { api } from '../lib/api';
import { Badge, Button } from './ui';

export function TaskMonitor({
  node,
  upid,
  title = 'Proxmox task',
  onClose,
}: {
  node: string;
  upid: string | null;
  title?: string;
  onClose: () => void;
}) {
  const [status, setStatus] = useState<'running' | 'ok' | 'error'>('running');
  const [exitStatus, setExitStatus] = useState('');
  const [lines, setLines] = useState<string[]>([]);
  const logRef = useRef<HTMLPreElement | null>(null);

  useEffect(() => {
    if (!upid || !node) return;
    let cancelled = false;
    let timer: number | null = null;
    setStatus('running');
    setExitStatus('');
    setLines([]);

    if (String(upid).startsWith('demo-')) {
      setStatus('ok');
      setExitStatus('OK (demo)');
      setLines([`Simulated task: ${upid}`, 'No live Proxmox operation was executed.']);
      return;
    }

    async function poll() {
      try {
        const res = await api<any>(
          `/api/nodes/${encodeURIComponent(node)}/tasks/${encodeURIComponent(upid!)}`
        );
        if (cancelled) return;
        const rawLog = Array.isArray(res.log) ? res.log : [];
        const formatted = rawLog.map((l: any) => (typeof l === 'string' ? l : l?.t || l?.text || ''));
        setLines(formatted);
        const st = res.status?.status || '';
        const exit = res.status?.exitstatus || '';
        if (st === 'stopped') {
          setExitStatus(exit || 'stopped');
          setStatus(exit === 'OK' ? 'ok' : 'error');
          return;
        }
        timer = window.setTimeout(poll, 2000);
      } catch (err: any) {
        if (!cancelled) {
          setExitStatus(err.message || 'Unable to poll task');
          setStatus('error');
        }
      }
    }
    poll();
    return () => {
      cancelled = true;
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [node, upid]);

  useEffect(() => {
    if (logRef.current) {
      logRef.current.scrollTop = logRef.current.scrollHeight;
    }
  }, [lines]);

  if (!upid) return null;

  return (
    <div className="nexus-card p-4 border-cyan-400/25 bg-[var(--panel-2)] space-y-3 animate-in">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          {status === 'running' ? (
            <Loader2 className="w-4 h-4 text-cyan-400 animate-spin shrink-0" />
          ) : status === 'ok' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          ) : (
            <XCircle className="w-4 h-4 text-rose-400 shrink-0" />
          )}
          <span className="text-sm font-semibold text-[var(--text)] truncate">{title}</span>
          <Badge tone={status === 'ok' ? 'green' : status === 'error' ? 'red' : 'cyan'}>
            {status === 'running' ? 'Running…' : exitStatus || status}
          </Badge>
        </div>
        <Button size="sm" variant="ghost" onClick={onClose} aria-label="Close task monitor">
          <X className="w-4 h-4" />
        </Button>
      </div>
      <pre
        ref={logRef}
        className="p-3 rounded-xl bg-[#070a10] border border-[var(--border-strong)] text-xs font-mono text-slate-300 max-h-52 overflow-auto whitespace-pre-wrap break-words"
      >
        {lines.length ? lines.join('\n') : 'Waiting for Proxmox task output…'}
      </pre>
    </div>
  );
}
