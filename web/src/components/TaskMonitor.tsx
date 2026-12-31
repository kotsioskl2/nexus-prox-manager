import React, { useEffect, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Loader2, X, XCircle } from 'lucide-react';
import { api } from '../lib/api';
import { taskTone, type TaskTone } from '../lib/format';
import { Badge, Button } from './ui';

const RUNNING: { tone: TaskTone; label: string } = { tone: 'cyan', label: 'Running…' };

export function TaskMonitor({
  node,
  upid,
  title = 'Proxmox task',
  onClose,
  onDone,
}: {
  node: string;
  upid: string | null;
  title?: string;
  onClose: () => void;
  /** Called once when Proxmox reports that the task has ended, whatever the result. */
  onDone?: () => void;
}) {
  const [{ tone, label }, setResult] = useState(RUNNING);
  const [lines, setLines] = useState<string[]>([]);
  const logRef = useRef<HTMLPreElement | null>(null);

  useEffect(() => {
    if (!upid || !node) return;
    let cancelled = false;
    let timer: number | null = null;
    let errorCount = 0;
    setResult(RUNNING);
    setLines([]);

    if (String(upid).startsWith('demo-')) {
      setResult({ tone: 'green', label: 'OK (demo)' });
      setLines([`Simulated task: ${upid}`, 'No live Proxmox operation was executed.']);
      return;
    }

    async function poll() {
      try {
        const res = await api<any>(
          `/api/nodes/${encodeURIComponent(node)}/tasks/${encodeURIComponent(upid!)}`
        );
        if (cancelled) return;
        errorCount = 0;
        const rawLog = Array.isArray(res.log) ? res.log : [];
        const formatted = rawLog.map((l: any) => (typeof l === 'string' ? l : l?.t || l?.text || ''));
        setLines(formatted);
        if (res.status?.status === 'stopped') {
          const exit = String(res.status.exitstatus || '').trim();
          setResult(exit ? { tone: taskTone(exit), label: exit } : { tone: 'amber', label: 'Ended, result unknown' });
          onDone?.();
          return;
        }
        timer = window.setTimeout(poll, 2000);
      } catch (err: any) {
        if (cancelled) return;
        errorCount += 1;
        if (errorCount <= 3) {
          timer = window.setTimeout(poll, errorCount * 2000);
          return;
        }
        // Only reading the status failed; the task itself may be fine.
        setResult({ tone: 'amber', label: 'Status unknown' });
        setLines((prev) => [
          ...prev,
          `Could not read the task status: ${err.message}`,
          'The task may still be running. Check it in Proxmox.',
        ]);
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
          {tone === 'cyan' ? (
            <Loader2 className="w-4 h-4 text-cyan-400 animate-spin shrink-0" />
          ) : tone === 'green' ? (
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
          ) : tone === 'amber' ? (
            <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
          ) : (
            <XCircle className="w-4 h-4 text-rose-400 shrink-0" />
          )}
          <span className="text-sm font-semibold text-[var(--text)] truncate">{title}</span>
          <Badge tone={tone}>{label}</Badge>
        </div>
        <Button size="sm" variant="ghost" onClick={onClose} aria-label="Close task monitor">
          <X className="w-4 h-4" />
        </Button>
      </div>
      <pre
        ref={logRef}
        className="dark-surface p-3 rounded-xl bg-[#070a10] border border-[var(--border-strong)] text-xs font-mono text-slate-300 max-h-52 overflow-auto whitespace-pre-wrap break-words"
      >
        {lines.length ? lines.join('\n') : 'Waiting for Proxmox task output…'}
      </pre>
    </div>
  );
}
