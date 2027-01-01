import React, { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Copy, Info, X } from 'lucide-react';
import { copyText } from '../lib/clipboard';
import { cn } from '../lib/format';
import type { ConfirmOptions, ToastItem } from '../types';

export function Button({
  variant = 'secondary',
  size = 'md',
  className,
  ...props
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: 'primary' | 'secondary' | 'danger' | 'ghost' | 'amber';
  size?: 'sm' | 'md' | 'lg';
}) {
  const variants = {
    primary: 'accent-btn font-semibold',
    secondary:
      'bg-[var(--panel-2)] text-[var(--text)] border border-[var(--border-strong)] hover:border-[var(--accent-border)] hover:bg-[var(--accent-soft)]',
    danger:
      'bg-rose-500/90 text-white font-semibold hover:bg-rose-500 border border-rose-400/40',
    amber:
      'bg-amber-400/15 text-amber-300 font-semibold hover:bg-amber-400/25 border border-amber-400/35',
    ghost:
      'bg-transparent text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-slate-500/10 border border-transparent',
  };
  const sizes = {
    sm: 'min-h-[34px] px-3 py-1.5 text-xs rounded-lg gap-1.5',
    md: 'min-h-[40px] px-4 py-2 text-sm rounded-[10px] gap-2',
    lg: 'min-h-[44px] px-5 py-2.5 text-sm rounded-xl gap-2',
  };
  return (
    <button
      {...props}
      className={cn(
        'inline-flex items-center justify-center font-medium transition-all duration-150 cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed active:scale-[0.985] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-ring)] whitespace-nowrap',
        variants[variant],
        sizes[size],
        className
      )}
    />
  );
}

export function Badge({
  tone = 'slate',
  className,
  children,
}: {
  tone?: 'slate' | 'cyan' | 'green' | 'amber' | 'red';
  className?: string;
  children: React.ReactNode;
}) {
  const tones = {
    slate: 'bg-slate-500/12 text-[var(--text-muted)] border-slate-400/25',
    cyan: 'bg-cyan-500/12 text-[var(--badge-cyan)] border-cyan-500/30',
    green: 'bg-emerald-500/12 text-[var(--badge-green)] border-emerald-500/30',
    amber: 'bg-amber-500/12 text-[var(--badge-amber)] border-amber-500/30',
    red: 'bg-rose-500/12 text-[var(--badge-red)] border-rose-500/30',
  };
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-[11px] font-semibold border whitespace-nowrap',
        tones[tone],
        className
      )}
    >
      {children}
    </span>
  );
}

export function Card({
  className,
  children,
}: {
  className?: string;
  children: React.ReactNode;
}) {
  return <section className={cn('nexus-card p-5', className)}>{children}</section>;
}

export function CardHeader({
  eyebrow,
  title,
  description,
  action,
  className,
}: {
  eyebrow?: string;
  title: string;
  description?: string;
  action?: React.ReactNode;
  className?: string;
}) {
  return (
    <div className={cn('flex flex-wrap sm:flex-nowrap items-start justify-between gap-3 sm:gap-4 mb-4', className)}>
      <div className="min-w-0">
        {eyebrow && (
          <div className="font-mono text-[11px] font-medium uppercase tracking-[0.12em] accent-text mb-1">
            {eyebrow}
          </div>
        )}
        <h3 className="text-base font-semibold tracking-tight text-[var(--text)]">{title}</h3>
        {description && <p className="text-xs text-[var(--text-muted)] mt-1 leading-relaxed">{description}</p>}
      </div>
      {action && <div className="flex flex-wrap items-center gap-2 sm:shrink-0">{action}</div>}
    </div>
  );
}

export function Meter({
  value,
  tone = 'cyan',
  className,
}: {
  value: number;
  tone?: 'cyan' | 'green' | 'amber' | 'red' | 'slate';
  className?: string;
}) {
  const safe = Math.max(0, Math.min(100, Number.isFinite(value) ? value : 0));
  const resolved = tone === 'slate' ? 'slate' : safe >= 90 ? 'red' : safe >= 75 ? 'amber' : tone;
  const bar = {
    cyan: 'accent-bar',
    green: 'bg-emerald-500/80',
    amber: 'bg-amber-500/80',
    red: 'bg-rose-500/80',
    slate: 'bg-stone-500/60',
  }[resolved];
  return (
    <div className={cn('h-1 w-full rounded-full bg-stone-500/20 overflow-hidden', className)}>
      <div
        className={cn('h-full rounded-full transition-all duration-500', bar)}
        style={{ width: `${safe}%` }}
      />
    </div>
  );
}

export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon?: React.ReactNode;
  title: string;
  description?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center text-center py-8 px-4 rounded-xl border border-dashed border-[var(--border-strong)] bg-slate-500/[0.04]">
      {icon && <div className="text-[var(--text-soft)] mb-2.5">{icon}</div>}
      <p className="text-sm font-medium text-[var(--text)]">{title}</p>
      {description && <p className="text-xs text-[var(--text-muted)] mt-1 max-w-md leading-relaxed">{description}</p>}
      {action && <div className="mt-3.5">{action}</div>}
    </div>
  );
}

export function SubTabs<T extends string>({
  tabs,
  value,
  onChange,
}: {
  tabs: { id: T; label: string; badge?: number | string }[];
  value: T;
  onChange: (id: T) => void;
}) {
  return (
    <div
      role="tablist"
      className="flex items-center gap-1.5 p-1.5 rounded-xl bg-[var(--panel)] border border-[var(--border)] overflow-x-auto"
    >
      {tabs.map((tab) => {
        const active = tab.id === value;
        return (
          <button
            key={tab.id}
            role="tab"
            type="button"
            aria-selected={active}
            onClick={() => onChange(tab.id)}
            className={cn(
              'shrink-0 inline-flex items-center gap-2 min-h-[38px] px-4 rounded-lg text-sm font-medium transition-all cursor-pointer whitespace-nowrap',
              active
                ? 'accent-btn font-semibold'
                : 'text-[var(--text-muted)] hover:text-[var(--text)] hover:bg-slate-500/10'
            )}
          >
            {tab.label}
            {tab.badge !== undefined && tab.badge !== '' && (
              <span
                className={cn(
                  'text-[11px] font-mono px-1.5 py-0.5 rounded-full',
                  active ? 'bg-black/15 text-current' : 'bg-slate-500/15 text-[var(--text-muted)]'
                )}
              >
                {tab.badge}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

export function Field({
  label,
  hint,
  children,
  className,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <label className={cn('grid gap-1.5 text-xs font-medium text-[var(--text-muted)]', className)}>
      <span>{label}</span>
      {children}
      {hint && <span className="text-[11px] font-normal text-[var(--text-soft)]">{hint}</span>}
    </label>
  );
}

/** A button that copies text and says whether it worked. */
export function CopyButton({ text, label = 'Copy' }: { text: string | (() => string); label?: string }) {
  const [note, setNote] = useState('');
  useEffect(() => {
    if (!note) return;
    const timer = window.setTimeout(() => setNote(''), 2500);
    return () => window.clearTimeout(timer);
  }, [note]);
  return (
    <Button
      size="sm"
      onClick={async () => setNote((await copyText(typeof text === 'string' ? text : text())) ? 'Copied' : 'Press and hold the text to copy it')}
    >
      {note === 'Copied' ? <CheckCircle2 className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />} {note || label}
    </Button>
  );
}

/** A command for the Proxmox shell, ready to copy. */
export function CommandBox({ command }: { command: string }) {
  return (
    <div className="space-y-2">
      <pre className="dark-surface p-3 rounded-xl bg-[#10110f] border border-[var(--border-strong)] text-[11px] font-mono text-[#c9d6cb] whitespace-pre-wrap break-all max-h-52 overflow-y-auto">
        {command}
      </pre>
      <CopyButton text={command} label="Copy command" />
    </div>
  );
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={cn('animate-pulse rounded-xl bg-slate-500/12', className)} />;
}

export function Drawer({
  open,
  onClose,
  title,
  eyebrow,
  subtitle,
  width = 'max-w-3xl',
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  eyebrow?: string;
  subtitle?: string;
  width?: string;
  children: React.ReactNode;
}) {
  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('[data-confirm-dialog="true"]')) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('keydown', onKey);
    };
  }, [open, onClose]);

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div className="fixed inset-0 bg-black/65 backdrop-blur-sm" onClick={onClose} />
      <aside
        role="dialog"
        aria-modal="true"
        className={cn(
          'relative z-10 flex flex-col w-full h-full bg-[var(--panel)] border-l border-[var(--border-strong)] shadow-2xl animate-in',
          width
        )}
      >
        <div className="flex items-start justify-between gap-4 px-5 py-4 border-b border-[var(--border)]">
          <div className="min-w-0">
            {eyebrow && (
              <div className="font-mono text-[11px] uppercase tracking-[0.12em] text-cyan-400 mb-0.5">
                {eyebrow}
              </div>
            )}
            <h2 className="text-lg font-semibold text-[var(--text)] truncate">{title}</h2>
            {subtitle && <p className="text-xs text-[var(--text-muted)] mt-0.5 truncate">{subtitle}</p>}
          </div>
          <Button variant="ghost" size="sm" onClick={onClose} aria-label="Close panel">
            <X className="w-4 h-4" />
          </Button>
        </div>
        <div className="flex-1 overflow-y-auto p-5">{children}</div>
      </aside>
    </div>
  );
}

export function ConfirmDialog({
  options,
  onClose,
}: {
  options: ConfirmOptions | null;
  onClose: (result: string | boolean | null) => void;
}) {
  const [typed, setTyped] = useState('');

  useEffect(() => {
    setTyped('');
  }, [options]);

  useEffect(() => {
    if (!options) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose(options.expectedText ? null : false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [options, onClose]);

  if (!options) return null;
  const needsMatch = Boolean(options.expectedText);
  const matched = !needsMatch || typed.trim() === options.expectedText;
  const tone = options.tone || 'danger';

  return (
    <div data-confirm-dialog="true" className="fixed inset-0 z-[70] flex items-center justify-center p-4">
      <div className="fixed inset-0 bg-black/70 backdrop-blur-sm" onClick={() => onClose(needsMatch ? null : false)} />
      <div
        role="dialog"
        aria-modal="true"
        className="relative z-10 w-full max-w-md nexus-card p-6 border-[var(--border-strong)] shadow-2xl animate-in"
      >
        <div
          className={cn(
            'w-10 h-10 rounded-xl flex items-center justify-center mb-4 border',
            tone === 'danger'
              ? 'bg-rose-500/12 border-rose-400/25 text-rose-300'
              : tone === 'amber'
              ? 'bg-amber-400/12 border-amber-400/25 text-amber-300'
              : 'bg-cyan-400/12 border-cyan-400/25 text-cyan-300'
          )}
        >
          <AlertTriangle className="w-5 h-5" />
        </div>
        <h3 className="text-lg font-semibold text-[var(--text)]">{options.title}</h3>
        <p className="text-sm text-[var(--text-muted)] mt-2 whitespace-pre-line leading-relaxed">{options.message}</p>

        {needsMatch && (
          <div className="mt-4">
            <label className="block text-xs font-medium text-[var(--text-muted)] mb-1.5">
              Type <code className="font-mono text-cyan-300 bg-cyan-400/10 px-1.5 py-0.5 rounded">{options.expectedText}</code> to confirm
            </label>
            <input
              autoFocus
              className={cn('nexus-input font-mono', matched && typed ? '!border-emerald-400' : '')}
              placeholder={options.expectedText}
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && matched) onClose(typed.trim());
              }}
            />
          </div>
        )}

        <div className="grid grid-cols-2 gap-2.5 mt-6">
          <Button variant="secondary" onClick={() => onClose(needsMatch ? null : false)}>
            {options.cancelLabel || 'Cancel'}
          </Button>
          <Button
            variant={tone === 'danger' ? 'danger' : tone === 'amber' ? 'amber' : 'primary'}
            disabled={!matched}
            onClick={() => onClose(needsMatch ? typed.trim() : true)}
          >
            {options.confirmLabel || 'Confirm'}
          </Button>
        </div>
      </div>
    </div>
  );
}

export function ToastStack({
  toasts,
  onDismiss,
}: {
  toasts: ToastItem[];
  onDismiss: (id: string) => void;
}) {
  if (!toasts.length) return null;
  return (
    <div className="fixed bottom-20 md:bottom-5 right-4 z-[80] flex flex-col gap-2 max-w-sm w-[calc(100vw-2rem)] pointer-events-none">
      {toasts.map((t) => (
        <div
          key={t.id}
          className={cn(
            'dark-surface pointer-events-auto flex items-start gap-2.5 px-3.5 py-3 rounded-xl border shadow-xl backdrop-blur-md animate-in text-sm',
            t.tone === 'error'
              ? 'bg-rose-950/90 border-rose-400/35 text-rose-100'
              : t.tone === 'info'
              ? 'bg-slate-900/95 border-cyan-400/30 text-slate-100'
              : 'bg-emerald-950/90 border-emerald-400/30 text-emerald-100'
          )}
        >
          {t.tone === 'error' ? (
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-rose-300" />
          ) : t.tone === 'info' ? (
            <Info className="w-4 h-4 shrink-0 mt-0.5 text-cyan-300" />
          ) : (
            <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-300" />
          )}
          <span className="flex-1 leading-snug">{t.message}</span>
          <button
            type="button"
            onClick={() => onDismiss(t.id)}
            className="opacity-70 hover:opacity-100 cursor-pointer"
            aria-label="Dismiss notification"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      ))}
    </div>
  );
}
