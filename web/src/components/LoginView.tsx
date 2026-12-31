import React, { useEffect, useState } from 'react';
import { ArrowRight, Eye, EyeOff, Lock } from 'lucide-react';
import { api } from '../lib/api';
import { Button } from './ui';

export function BrandMark({ size = 34 }: { size?: number }) {
  return (
    <div
      style={{
        width: size,
        height: size,
        background: 'linear-gradient(135deg, var(--accent), var(--accent-2))',
        boxShadow: 'var(--accent-shadow)',
      }}
      className="shrink-0 rounded-[11px] flex items-center justify-center gap-[3px] -rotate-3"
    >
      <span className="w-[3px] h-[13px] rounded-full bg-white/95 -skew-y-12" />
      <span className="w-[3px] h-[17px] rounded-full bg-white/80 -skew-y-12" />
      <span className="w-[3px] h-[9px] rounded-full bg-white/60 -skew-y-12" />
    </div>
  );
}

export function LoginView({
  version,
  onSuccess,
}: {
  version: string;
  onSuccess: () => void;
}) {
  const [username, setUsername] = useState(() => {
    try {
      return localStorage.getItem('nexus_last_user') || '';
    } catch {
      return '';
    }
  });
  const [password, setPassword] = useState('');
  const [showPwd, setShowPwd] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    setError('');
  }, [username, password]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const user = username.trim();
      await api('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ username: user, password }),
      });
      try {
        localStorage.setItem('nexus_last_user', user);
      } catch {
        // ignore storage errors
      }
      setPassword('');
      onSuccess();
    } catch (err: any) {
      setError(err?.message || 'Sign in failed.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center p-4 sm:p-6 bg-[var(--bg)] relative overflow-hidden">
      <div
        className="pointer-events-none fixed inset-0"
        style={{
          background:
            'radial-gradient(760px 440px at 50% 10%, var(--glow-1), transparent 65%), radial-gradient(520px 360px at 80% 90%, var(--glow-2), transparent 65%)',
        }}
      />
      <form
        onSubmit={submit}
        className="relative z-10 w-full max-w-[420px] nexus-card p-7 sm:p-8 border-[var(--border-strong)] shadow-[0_32px_96px_rgba(0,0,0,0.55)] animate-in"
      >
        <div className="flex items-center justify-between mb-6">
          <div className="flex items-center gap-3">
            <BrandMark size={38} />
            <div>
              <div className="font-bold tracking-[0.2em] text-sm text-[var(--text)]">NEXUS</div>
              <div className="font-mono text-[10px] tracking-[0.16em] text-[var(--text-soft)]">
                SERVER MANAGER
              </div>
            </div>
          </div>
          <span className="font-mono text-[11px] px-2.5 py-1 rounded-full border border-[var(--border-strong)] text-[var(--text-muted)] bg-slate-500/[0.08]">
            v{version}
          </span>
        </div>

        <div className="font-mono text-[11px] uppercase tracking-[0.14em] text-cyan-400 mb-1.5 flex items-center gap-1.5">
          <Lock className="w-3 h-3" /> Private homelab access
        </div>
        <h1 className="text-2xl font-bold tracking-tight text-[var(--text)]">
          Welcome back<span className="text-cyan-400">.</span>
        </h1>
        <p className="text-sm text-[var(--text-muted)] mt-1.5 mb-6">
          Sign in to manage your Proxmox VE host and containers.
        </p>

        <div className="grid gap-4">
          <label className="grid gap-1.5 text-xs font-medium text-[var(--text-muted)]">
            Username
            <input
              autoFocus={!username}
              className="nexus-input min-h-[44px]"
              autoComplete="username"
              placeholder="Enter username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              required
            />
          </label>

          <label className="grid gap-1.5 text-xs font-medium text-[var(--text-muted)]">
            Password
            <div className="relative flex items-center">
              <input
                autoFocus={Boolean(username)}
                type={showPwd ? 'text' : 'password'}
                className="nexus-input min-h-[44px] pr-11"
                autoComplete="current-password"
                placeholder="Enter password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
              <button
                type="button"
                onClick={() => setShowPwd((v) => !v)}
                aria-label={showPwd ? 'Hide password' : 'Show password'}
                className="absolute right-2 p-2 rounded-lg text-[var(--text-muted)] hover:text-cyan-300 hover:bg-slate-500/10 cursor-pointer"
              >
                {showPwd ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </label>

          {error && (
            <div
              role="alert"
              className="text-xs px-3 py-2.5 rounded-xl border border-rose-400/35 bg-rose-500/10 text-rose-300"
            >
              {error}
            </div>
          )}

          <Button type="submit" variant="primary" size="lg" disabled={busy} className="w-full mt-1">
            {busy ? 'Signing in…' : 'Sign in'}
            {!busy && <ArrowRight className="w-4 h-4" />}
          </Button>
        </div>
      </form>
    </div>
  );
}
