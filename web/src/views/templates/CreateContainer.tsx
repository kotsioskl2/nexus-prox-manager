import React, { useEffect, useRef, useState } from 'react';
import { ChevronDown, Info } from 'lucide-react';
import { Button, Field, Skeleton } from '../../components/ui';
import { fittingColumns } from '../../components/OutputTerminal';
import { api } from '../../lib/api';
import { cn, formatBytes } from '../../lib/format';
import { SIZES, memoryText, updateExample, type Deployment, type TemplateChoice, type TemplateRights } from '../../lib/templates';
import { CommandsField } from './CommandsField';

/** What the form holds, so that a failed try can be corrected instead of typed again. */
export interface ContainerDraft {
  name: string;
  vmid: string;
  cores: string;
  memory: string;
  diskGb: string;
  storage: string;
  bridge: string;
  commands: string;
  sshPublicKeys: string;
  onboot: boolean;
  start: boolean;
}

interface Places {
  storages: { storage: string; avail: number | null }[];
  bridges: string[];
}

const [, MEDIUM] = SIZES;

export function CreateContainer({
  node,
  choice,
  templateStorage,
  suggestedName,
  draft,
  rights,
  onStarted,
}: {
  node: string;
  choice: TemplateChoice;
  /** Where a template goes that is not on the server yet. */
  templateStorage: string;
  suggestedName: string;
  draft?: ContainerDraft;
  rights: TemplateRights | null;
  onStarted: (job: Deployment, draft: ContainerDraft) => void;
}) {
  const [form, setForm] = useState<ContainerDraft>(
    draft || {
      name: suggestedName, vmid: '', cores: String(MEDIUM.cores), memory: String(MEDIUM.memory), diskGb: String(MEDIUM.diskGb),
      storage: '', bridge: '', commands: '', sshPublicKeys: '', onboot: false, start: true,
    }
  );
  const [password, setPassword] = useState('');
  const [places, setPlaces] = useState<Places | null>(null);
  const [problem, setProblem] = useState('');
  const [moreOpen, setMoreOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const formRef = useRef<HTMLFormElement | null>(null);
  const set = (change: Partial<ContainerDraft>) => setForm((current) => ({ ...current, ...change }));
  const text = (key: 'vmid' | 'cores' | 'memory' | 'diskGb' | 'sshPublicKeys') => ({
    value: form[key],
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => set({ [key]: event.target.value }),
  });

  useEffect(() => {
    let cancelled = false;
    api(`/api/nodes/${encodeURIComponent(node)}/provisioning`)
      .then((res) => {
        if (cancelled) return;
        const storages = (res.storages || [])
          .filter((item: any) => item.content?.includes('rootdir'))
          .sort((a: any, b: any) => (b.avail ?? 0) - (a.avail ?? 0));
        const bridges: string[] = res.bridges || [];
        setPlaces({ storages, bridges });
        setForm((current) => ({
          ...current,
          storage: storages.some((item: any) => item.storage === current.storage) ? current.storage : storages[0]?.storage || '',
          bridge: bridges.includes(current.bridge) ? current.bridge : bridges[0] || '',
        }));
        if (!storages.length) setProblem('This server has no storage for container disks that NEXUS can see.');
        else if (!bridges.length) setProblem('This server has no network bridge that NEXUS can see.');
      })
      .catch((error) => {
        if (!cancelled) setProblem(`Can't read the storages and networks: ${error.message}`);
      });
    return () => {
      cancelled = true;
    };
  }, [node]);

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    setProblem('');
    setBusy(true);
    try {
      const job = await api<Deployment>('/api/deployments', {
        method: 'POST',
        body: JSON.stringify({
          node,
          ...(choice.stored ? { template: choice.stored.volid } : { download: { storage: templateStorage, template: choice.file } }),
          name: form.name.trim(),
          vmid: form.vmid ? Number(form.vmid) : undefined,
          cores: Number(form.cores),
          memory: Number(form.memory),
          diskGb: Number(form.diskGb),
          storage: form.storage,
          bridge: form.bridge,
          rootPassword: password || undefined,
          sshPublicKeys: form.sshPublicKeys.trim() || undefined,
          onboot: form.onboot,
          start: form.start,
          commands: form.start ? form.commands : '',
          cols: fittingColumns(formRef.current?.clientWidth || 0),
        }),
      });
      onStarted(job, form);
    } catch (error: any) {
      setProblem(error.message);
      setBusy(false);
    }
  }

  const disk = places?.storages.find((item) => item.storage === form.storage);
  const tooBig = disk?.avail != null && Number(form.diskGb) * 1024 ** 3 > disk.avail;
  const canRunCommands = !rights || (rights.terminal && !rights.missing.some((item) => item.task === 'commands'));

  return (
    <form ref={formRef} onSubmit={submit} className="space-y-5">
      <Field label="Name">
        <input
          className="nexus-input"
          required
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          value={form.name}
          onChange={(event) => set({ name: event.target.value.replace(/\s+/g, '-') })}
        />
      </Field>

      <div className="space-y-1.5">
        <div className="text-xs font-medium text-[var(--text-muted)]">Size</div>
        <div className="grid grid-cols-3 gap-2">
          {SIZES.map((size) => {
            const active = form.cores === String(size.cores) && form.memory === String(size.memory) && form.diskGb === String(size.diskGb);
            return (
              <button
                key={size.id}
                type="button"
                aria-pressed={active}
                onClick={() => set({ cores: String(size.cores), memory: String(size.memory), diskGb: String(size.diskGb) })}
                className={cn(
                  'rounded-xl border px-2 py-2.5 text-center cursor-pointer transition-colors',
                  active ? 'border-cyan-400/40 bg-cyan-400/12' : 'border-[var(--border-strong)] bg-[var(--panel-2)]'
                )}
              >
                <div className={cn('text-sm font-semibold', active ? 'accent-text' : 'text-[var(--text)]')}>{size.label}</div>
                <div className="text-[11px] text-[var(--text-muted)] leading-snug mt-0.5">
                  {size.cores} CPU<br />{memoryText(size.memory)} RAM<br />{size.diskGb} GB disk
                </div>
              </button>
            );
          })}
        </div>
        {tooBig && (
          <p className="text-xs text-amber-300">
            {form.storage} has only {formatBytes(disk.avail)} free, less than this disk can grow to.
          </p>
        )}
      </div>

      {form.start && (
        <div className="space-y-1.5">
          <div className="text-xs font-medium text-[var(--text-muted)]">Commands to run when it is ready (optional)</div>
          <CommandsField value={form.commands} onChange={(commands) => set({ commands })} example={updateExample(choice.file)} />
          {!canRunCommands && (
            <p className="flex gap-2 text-xs text-amber-300">
              <Info className="w-4 h-4 shrink-0" />
              {rights?.terminal
                ? 'Proxmox does not let NEXUS type into containers yet. NEXUS makes the container and shows you one line to paste in the Proxmox shell.'
                : `Proxmox ${rights?.version} does not let NEXUS type into containers (that came with 9.1). NEXUS makes the container and shows you one line to paste in the Proxmox shell.`}
            </p>
          )}
        </div>
      )}

      {choice.app && (
        <p className="flex gap-2 text-xs text-[var(--text-muted)]">
          <Info className="w-4 h-4 shrink-0 accent-text" />
          This app asks a few questions before it works, such as its passwords. NEXUS shows you a button for that when the container is running.
        </p>
      )}

      <Field label="Root password (optional)" hint="For SSH, 12 characters or more. NEXUS opens the terminal without it.">
        <input className="nexus-input" type="password" autoComplete="new-password" value={password} onChange={(event) => setPassword(event.target.value)} />
      </Field>

      <label className="flex items-center gap-3 text-sm text-[var(--text)] cursor-pointer">
        <input type="checkbox" className="w-5 h-5 accent-[var(--accent)]" checked={form.onboot} onChange={(event) => set({ onboot: event.target.checked })} />
        Start it whenever the server starts
      </label>

      <div>
        <button
          type="button"
          aria-expanded={moreOpen}
          onClick={() => setMoreOpen((open) => !open)}
          className="inline-flex items-center gap-1.5 min-h-[36px] text-sm font-medium accent-text cursor-pointer"
        >
          <ChevronDown className={cn('w-4 h-4 transition-transform', moreOpen && 'rotate-180')} /> More options
        </button>
        {moreOpen && (
          <div className="grid grid-cols-2 gap-3 mt-3">
            <Field label="CPU cores">
              <input className="nexus-input" type="number" min={1} max={32} required {...text('cores')} />
            </Field>
            <Field label="Memory (MB)">
              <input className="nexus-input" type="number" min={128} required {...text('memory')} />
            </Field>
            <Field label="Disk (GB)">
              <input className="nexus-input" type="number" min={2} required {...text('diskGb')} />
            </Field>
            <Field label="ID">
              <input className="nexus-input" type="number" min={100} placeholder="automatic" {...text('vmid')} />
            </Field>
            <Field label="Storage">
              <select className="nexus-input" value={form.storage} onChange={(event) => set({ storage: event.target.value })}>
                {places?.storages.map((item) => (
                  <option key={item.storage} value={item.storage}>
                    {item.storage}{item.avail == null ? '' : ` (${formatBytes(item.avail, 0)} free)`}
                  </option>
                ))}
              </select>
            </Field>
            <Field label="Network">
              <select className="nexus-input" value={form.bridge} onChange={(event) => set({ bridge: event.target.value })}>
                {places?.bridges.map((bridge) => <option key={bridge}>{bridge}</option>)}
              </select>
            </Field>
            <Field label="SSH public key" className="col-span-2">
              <textarea className="nexus-input font-mono !text-xs !min-h-[64px]" spellCheck={false} placeholder="ssh-ed25519 …" {...text('sshPublicKeys')} />
            </Field>
            <label className="col-span-2 flex items-center gap-3 text-sm text-[var(--text)] cursor-pointer">
              <input type="checkbox" className="w-5 h-5 accent-[var(--accent)]" checked={form.start} onChange={(event) => set({ start: event.target.checked })} />
              Start it now
            </label>
          </div>
        )}
      </div>

      {problem && (
        <p role="alert" className="text-xs px-3 py-2.5 rounded-xl border border-rose-400/30 bg-rose-500/10 text-rose-300">{problem}</p>
      )}
      {!places && !problem ? (
        <Skeleton className="h-11" />
      ) : (
        <Button type="submit" variant="primary" size="lg" className="w-full" disabled={busy || !form.storage || !form.bridge}>
          {busy ? 'Starting…' : choice.stored ? 'Create container' : 'Download and create'}
        </Button>
      )}
    </form>
  );
}
