import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AppWindow, CheckCircle2, ChevronRight, Download, HardDrive, Link, Loader2, PackageOpen, RefreshCw, Search, Server, ShieldAlert, Trash2, TriangleAlert, Upload, X } from 'lucide-react';
import { Badge, Button, Card, CommandBox, Drawer, EmptyState, Field, Meter, Skeleton, SubTabs } from '../components/ui';
import { api } from '../lib/api';
import { cn, formatBytes, isGuest, pickPrimaryNode } from '../lib/format';
import {
  describeTemplate, listChoices, matchesSearch, suggestName,
  type Deployment, type LibraryTemplate, type StoredTemplates, type TemplateChoice, type TemplateRights, type TemplateTask,
} from '../lib/templates';
import { cancelUpload, dismissTransfer, downloadTemplate, followTask, uploadTemplate, useTransfers, type Transfer } from '../lib/transfers';
import type { ConfirmOptions, OverviewResponse, ProxmoxResource } from '../types';
import { CreateContainer, type ContainerDraft } from './templates/CreateContainer';
import { JobPanel, jobStatus, rememberCommands } from './templates/JobPanel';

type Tab = TemplateChoice['group'];
const GROUPS: { id: Tab; label: string }[] = [
  { id: 'system', label: 'Systems' },
  { id: 'app', label: 'Apps' },
  { id: 'stored', label: 'On your server' },
];
const TASK_TEXT: Record<TemplateTask, string> = {
  templates: 'save templates on your server',
  create: 'make containers',
  commands: 'run commands in them',
  link: 'download from a link',
};
const ROWS_AT_FIRST = 20;

interface Creating {
  choice: TemplateChoice;
  name: string;
  draft?: ContainerDraft;
}
/** The answers given for each job, for a second try. */
const drafts = new Map<string, Creating>();

export function TemplatesView({
  overview,
  onRefresh,
  onOpenGuest,
  toast,
  confirm,
}: {
  overview: OverviewResponse | null;
  onRefresh: () => void;
  onOpenGuest: (guest: ProxmoxResource) => void;
  toast: (message: string, tone?: 'success' | 'error' | 'info') => void;
  confirm: (options: ConfirmOptions) => Promise<string | boolean | null>;
}) {
  const nodes = (overview?.nodes || []).filter((item) => item.status !== 'offline').map((item) => item.node);
  const [pickedNode, setPickedNode] = useState('');
  const node = nodes.includes(pickedNode) ? pickedNode : pickPrimaryNode(overview?.nodes)?.node || '';
  const base = `/api/nodes/${encodeURIComponent(node)}/templates`;

  const [stored, setStored] = useState<StoredTemplates | null>(null);
  const [library, setLibrary] = useState<LibraryTemplate[] | null>(null);
  const [rights, setRights] = useState<TemplateRights | null>(null);
  const [problems, setProblems] = useState({ stored: '', library: '' });
  const [pickedStorage, setPickedStorage] = useState('');
  const [jobs, setJobs] = useState<Deployment[]>([]);
  const [tab, setTab] = useState<Tab>('system');
  const [query, setQuery] = useState('');
  const [allRows, setAllRows] = useState(false);
  const [linkOpen, setLinkOpen] = useState(false);
  const [creating, setCreating] = useState<Creating | null>(null);
  const [openJob, setOpenJob] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const transfers = useTransfers();

  const loadStored = useCallback(async () => {
    try {
      const res = await api<StoredTemplates & { node: string }>(base);
      setStored(res);
      setProblems((current) => ({ ...current, stored: '' }));
      return res;
    } catch (error: any) {
      setProblems((current) => ({ ...current, stored: error.message }));
      return null;
    }
  }, [base]);
  const loadLibrary = useCallback(async () => {
    try {
      const { items } = await api<{ items: LibraryTemplate[] }>(`${base}/library`);
      setLibrary(items);
      setProblems((current) => ({ ...current, library: '' }));
    } catch (error: any) {
      setProblems((current) => ({ ...current, library: error.message }));
    }
  }, [base]);
  // Without an answer the page just doesn't warn; a missing right is then explained when something fails.
  const loadRights = useCallback(() => api<TemplateRights>(`${base}/rights`).then(setRights).catch(() => {}), [base]);

  useEffect(() => {
    if (!node) return;
    setStored(null);
    setLibrary(null);
    setRights(null);
    loadStored();
    loadLibrary();
    loadRights();
  }, [node, loadStored, loadLibrary, loadRights]);

  const working = jobs.some((job) => job.state === 'running');
  const loadJobs = useCallback(async () => {
    try {
      setJobs((await api<{ deployments: Deployment[] }>('/api/deployments')).deployments);
    } catch {
      // the next try is a few seconds away
    }
  }, []);
  useEffect(() => {
    loadJobs();
    if (!working) return;
    const timer = window.setInterval(loadJobs, 3000);
    return () => window.clearInterval(timer);
  }, [working, loadJobs]);
  const wasWorking = useRef(false);
  useEffect(() => {
    if (wasWorking.current && !working) {
      onRefresh(); // the other pages should know the new container
      loadStored();
    }
    wasWorking.current = working;
  }, [working, onRefresh, loadStored]);

  const choices = listChoices(stored?.templates || [], library || []);
  const searching = query.trim() !== '';
  const found = choices.filter((choice) => (searching ? matchesSearch(choice, query.trim()) : choice.group === tab));
  const storages = stored?.storages || [];
  const storage = storages.some((item) => item.storage === pickedStorage) ? pickedStorage : storages[0]?.storage || '';
  const guests = (overview?.resources || []).filter(isGuest);

  function create(choice: TemplateChoice) {
    setCreating({ choice, name: suggestName(choice.file, guests.map((guest) => guest.name || '')) });
  }
  /** Opens the form for a file that has just arrived on the server. */
  async function createFrom(volid: string) {
    const list = await loadStored();
    const item = list?.templates.find((template) => template.volid === volid);
    if (item) create({ file: item.name, group: 'stored', stored: item, ...describeTemplate(item.name, library || []) });
    else toast("The file isn't in Proxmox's list yet. Try again in a moment.", 'info');
  }

  async function upload(file: File | undefined) {
    if (!file) return;
    const volid = await uploadTemplate({
      node, storage, file,
      confirmReplace: async (name) => (await confirm({
        title: 'Replace the file on your server?',
        message: `Your server already has ${name}. Containers made from it keep working.`,
        confirmLabel: 'Replace',
        tone: 'amber',
      })) === true,
    });
    if (!volid) return;
    toast('Template uploaded.');
    loadStored();
  }

  async function download(name: string, source: Parameters<typeof downloadTemplate>[2]) {
    if (!(await downloadTemplate(node, name, source))) return;
    toast('Template downloaded.');
    loadStored();
  }

  async function remove(choice: TemplateChoice) {
    const ok = await confirm({
      title: `Delete ${choice.title} from your server?`,
      message: `This deletes the file ${choice.file}. Containers made from it keep working.`,
      confirmLabel: 'Delete',
      tone: 'danger',
    });
    if (!ok || !choice.stored) return;
    try {
      const { task } = await api(`${base}/delete`, { method: 'POST', body: JSON.stringify({ volid: choice.stored.volid }) });
      await followTask(node, task);
      toast('Template deleted.');
    } catch (error: any) {
      toast(error.message, 'error');
    }
    loadStored();
  }

  const recentJobs = jobs.filter((job) => job.state === 'running' || Date.now() - Date.parse(job.finishedAt || '') < 86_400_000).slice(0, 4);
  const shownJob = jobs.find((job) => job.id === openJob);
  const madeFrom = shownJob ? describeTemplate(shownJob.template, library || []).title : '';
  const retry = openJob ? drafts.get(openJob) : undefined;
  const loading = tab === 'stored' && !searching ? !stored && !problems.stored : !library && !problems.library;
  const problem = tab === 'stored' && !searching ? problems.stored : problems.library;
  const visible = searching || allRows ? found : found.slice(0, ROWS_AT_FIRST);

  return (
    <div className="space-y-5 animate-in">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <div className="font-mono text-[11px] uppercase tracking-[0.14em] accent-text mb-1">New containers</div>
          <h1 className="text-3xl font-semibold tracking-tight">Templates</h1>
          <p className="text-sm text-[var(--text-muted)] mt-1 max-w-2xl">
            Pick a system or an app, or upload your own file. NEXUS makes the container, starts it and runs your commands.
          </p>
        </div>
        {nodes.length > 1 && (
          <select aria-label="Server" className="nexus-input w-auto" value={node} onChange={(event) => setPickedNode(event.target.value)}>
            {nodes.map((name) => <option key={name}>{name}</option>)}
          </select>
        )}
      </div>

      {rights && rights.missing.length > 0 && <MissingRights node={node} rights={rights} onCheck={loadRights} />}
      {stored && !storages.length && (
        <Card className="space-y-3">
          <p className="text-sm text-[var(--text)]">
            {stored.enableCommand
              ? `No storage on ${node} may hold templates yet. Paste this line once in Proxmox: open ${node}, then Shell.`
              : `No storage on ${node} can hold templates, or NEXUS is not allowed to see it.`}
          </p>
          {stored.enableCommand && <CommandBox command={stored.enableCommand} />}
          <Button size="sm" onClick={loadStored}><RefreshCw className="w-3.5 h-3.5" /> Check again</Button>
        </Card>
      )}

      {(recentJobs.length > 0 || transfers.length > 0) && (
        <Card className="!p-0 divide-y divide-[var(--border)]">
          {transfers.map((item) => <TransferRow key={item.id} item={item} onCreate={createFrom} />)}
          {recentJobs.map((job) => (
            <JobRow key={job.id} job={job} onOpen={() => setOpenJob(job.id)} />
          ))}
        </Card>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <Button variant="primary" disabled={!storage} onClick={() => fileRef.current?.click()}>
          <Upload className="w-4 h-4" /> Upload a file
        </Button>
        {/* No file type filter: Android hides files whose type it does not know. */}
        <input
          ref={fileRef}
          type="file"
          hidden
          aria-label="Template file"
          onChange={(event) => {
            upload(event.target.files?.[0]);
            event.target.value = '';
          }}
        />
        <Button disabled={!storage} aria-expanded={linkOpen} onClick={() => setLinkOpen((open) => !open)}>
          <Link className="w-4 h-4" /> From a link
        </Button>
        {storages.length > 1 && (
          <label className="flex items-center gap-2 text-xs text-[var(--text-muted)]">
            Save to
            <select className="nexus-input w-auto" value={storage} onChange={(event) => setPickedStorage(event.target.value)}>
              {storages.map((item) => (
                <option key={item.storage} value={item.storage}>
                  {item.storage}{item.avail == null ? '' : ` (${formatBytes(item.avail, 0)} free)`}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {linkOpen && (
        <LinkForm
          onSubmit={(url, filename) => {
            setLinkOpen(false);
            download(filename, { storage, url, filename });
          }}
        />
      )}

      <div className="space-y-3">
        <div className="relative">
          <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--text-soft)]" />
          <input
            className="nexus-input !pl-10"
            type="search"
            aria-label="Search templates"
            placeholder="Search: ubuntu, wordpress, nextcloud…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
        {!searching && (
          <SubTabs
            value={tab}
            onChange={(next) => {
              setTab(next);
              setAllRows(false);
            }}
            tabs={GROUPS.map((group) => ({ ...group, badge: choices.filter((choice) => choice.group === group.id).length || undefined }))}
          />
        )}

        {problem && (
          <Card className="space-y-3">
            <p className="text-sm text-[var(--text)] break-words">Can't load this list: {problem}</p>
            <Button size="sm" onClick={tab === 'stored' && !searching ? loadStored : loadLibrary}><RefreshCw className="w-3.5 h-3.5" /> Try again</Button>
          </Card>
        )}
        {stored?.errors.map((error) => <p key={error} className="text-xs text-amber-300">{error}</p>)}
        {loading ? (
          <Skeleton className="h-64" />
        ) : visible.length ? (
          <Card className="!p-0 divide-y divide-[var(--border)]">
            {visible.map((choice) => (
              <TemplateRow
                key={`${choice.group}-${choice.stored?.volid || ''}-${choice.file}`}
                choice={choice}
                canDelete={Boolean(rights?.canDelete)}
                onCreate={() => create(choice)}
                onDownload={() => download(choice.title, { storage, template: choice.file })}
                onDelete={() => remove(choice)}
              />
            ))}
          </Card>
        ) : !problem && (
          searching ? (
            <EmptyState icon={<Search className="w-7 h-7" />} title="Nothing found" description="Try a shorter word, or upload the template from a file or a link." />
          ) : tab === 'stored' ? (
            <EmptyState icon={<HardDrive className="w-7 h-7" />} title="No templates on your server yet" description="Create a container from one of the lists, and its template is kept here. Or upload your own file." />
          ) : (
            <div className="space-y-3">
              <EmptyState icon={<PackageOpen className="w-7 h-7" />} title="Proxmox has not loaded its list yet" description={`It does that once a day. To do it now, paste this line in Proxmox: open ${node}, then Shell.`} />
              <CommandBox command="pveam update" />
            </div>
          )
        )}
        {tab === 'stored' && !searching && found.length > 0 && rights && !rights.canDelete && (
          <p className="text-xs text-[var(--text-soft)]">NEXUS may not delete these files. You can do that in Proxmox.</p>
        )}
        {visible.length < found.length && (
          <Button className="w-full" onClick={() => setAllRows(true)}>Show all {found.length}</Button>
        )}
      </div>

      <Drawer open={Boolean(creating)} onClose={() => setCreating(null)} eyebrow="New container" title={creating?.choice.title || ''} width="max-w-xl">
        {creating && (
          <CreateContainer
            key={creating.choice.file}
            node={node}
            choice={creating.choice}
            templateStorage={storage}
            suggestedName={creating.name}
            draft={creating.draft}
            rights={rights}
            onStarted={(job, draft) => {
              drafts.set(job.id, { ...creating, draft });
              rememberCommands(job.id, draft.commands);
              setJobs((current) => [job, ...current]);
              setCreating(null);
              setOpenJob(job.id);
            }}
          />
        )}
      </Drawer>
      <Drawer
        open={Boolean(openJob)}
        onClose={() => {
          setOpenJob(null);
          loadJobs();
        }}
        eyebrow={shownJob?.vmid ? `Container ${shownJob.vmid}` : 'New container'}
        title={shownJob?.name || ''}
        subtitle={madeFrom}
        width="max-w-2xl"
      >
        {openJob && (
          <JobPanel
            id={openJob}
            title={madeFrom}
            rights={rights}
            onRetry={retry && (() => {
              setOpenJob(null);
              setCreating(retry);
            })}
            onOpenGuest={(job) => {
              setOpenJob(null);
              onOpenGuest(
                guests.find((guest) => guest.vmid === job.vmid) ||
                { id: `lxc/${job.vmid}`, type: 'lxc', node: job.node, vmid: job.vmid!, name: job.name, status: 'running' }
              );
            }}
          />
        )}
      </Drawer>
    </div>
  );
}

function MissingRights({ node, rights, onCheck }: { node: string; rights: TemplateRights; onCheck: () => Promise<unknown> }) {
  const [checking, setChecking] = useState(false);
  const tasks = (Object.keys(TASK_TEXT) as TemplateTask[]).filter((task) => rights.missing.some((item) => item.task === task)).map((task) => TASK_TEXT[task]);
  const list = tasks.length > 1 ? `${tasks.slice(0, -1).join(', ')} and ${tasks.at(-1)}` : tasks[0];
  return (
    <Card className="space-y-3 !border-amber-400/35">
      <div className="flex items-start gap-3">
        <ShieldAlert className="w-5 h-5 shrink-0 text-amber-300 mt-0.5" />
        <div>
          <h2 className="text-sm font-semibold text-[var(--text)]">Proxmox has to allow this first</h2>
          <p className="text-sm text-[var(--text-muted)] mt-1">
            NEXUS may not {list} yet. Paste this line once in Proxmox: open {node}, then Shell. It gives NEXUS the rights this page needs, for the whole server.
          </p>
        </div>
      </div>
      <CommandBox command={rights.command} />
      <Button
        size="sm"
        disabled={checking}
        onClick={async () => {
          setChecking(true);
          await onCheck();
          setChecking(false);
        }}
      >
        <RefreshCw className={cn('w-3.5 h-3.5', checking && 'animate-spin')} /> I did it, check again
      </Button>
    </Card>
  );
}

const timeLeft = (seconds: number) => (seconds < 60 ? 'less than a minute left' : `about ${Math.round(seconds / 60)} min left`);

function TransferRow({ item, onCreate }: { item: Transfer; onCreate: (volid: string) => void }) {
  const active = ['checking', 'moving', 'saving'].includes(item.state);
  const uploading = item.from === 'device' && item.state === 'moving';
  const text = {
    checking: 'Checking…',
    moving: [
      item.from === 'device' ? 'Uploading' : 'Proxmox is downloading it',
      item.percent !== null && `${Math.floor(item.percent)}%`,
      item.secondsLeft !== null && timeLeft(item.secondsLeft),
    ].filter(Boolean).join(' · '),
    saving: 'Saving it on your server…',
    done: 'On your server now.',
    failed: item.error,
  }[item.state];
  return (
    <div className="p-4 space-y-2.5">
      <div className="flex items-start gap-3">
        {active ? <Loader2 className="w-4 h-4 mt-0.5 shrink-0 animate-spin accent-text" />
          : item.state === 'done' ? <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0 text-emerald-400" />
          : <TriangleAlert className="w-4 h-4 mt-0.5 shrink-0 text-rose-400" />}
        <div className="min-w-0 flex-1">
          <div className="text-sm font-medium text-[var(--text)] break-all">{item.name}</div>
          <div className={cn('text-xs mt-0.5 break-words', item.state === 'failed' ? 'text-rose-300' : 'text-[var(--text-muted)]')}>{text}</div>
        </div>
        {item.state === 'done' && <Button size="sm" variant="primary" onClick={() => onCreate(item.volid)}>Create</Button>}
        {(uploading || !active) && (
          <Button size="sm" variant="ghost" aria-label={uploading ? 'Cancel the upload' : 'Hide'} onClick={() => (uploading ? cancelUpload(item.id) : dismissTransfer(item.id))}>
            <X className="w-4 h-4" />
          </Button>
        )}
      </div>
      {item.state === 'moving' && item.percent !== null && <Meter value={item.percent} tone="slate" className="!h-1.5" />}
      {uploading && <p className="text-[11px] text-[var(--text-soft)]">Keep NEXUS open and the screen on until it is done.</p>}
    </div>
  );
}

function JobRow({ job, onOpen }: { job: Deployment; onOpen: () => void }) {
  const { text, tone } = jobStatus(job);
  const color = { cyan: 'text-[var(--text-muted)]', green: 'text-[var(--text-muted)]', red: 'text-rose-300', slate: 'text-[var(--text-muted)]' }[tone];
  return (
    <button type="button" onClick={onOpen} className="w-full p-4 flex items-start gap-3 text-left cursor-pointer hover:bg-slate-500/[0.06]">
      {tone === 'cyan' ? <Loader2 className="w-4 h-4 mt-0.5 shrink-0 animate-spin accent-text" />
        : tone === 'green' ? <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0 text-emerald-400" />
        : <TriangleAlert className={cn('w-4 h-4 mt-0.5 shrink-0', tone === 'red' ? 'text-rose-400' : 'text-[var(--text-soft)]')} />}
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium text-[var(--text)] truncate">{job.name}{job.vmid ? ` (${job.vmid})` : ''}</span>
        <span className={cn('block text-xs mt-0.5 line-clamp-2', color)}>{text}</span>
      </span>
      <ChevronRight className="w-4 h-4 mt-0.5 shrink-0 text-[var(--text-soft)]" />
    </button>
  );
}

function TemplateRow({ choice, canDelete, onCreate, onDownload, onDelete }: {
  choice: TemplateChoice;
  canDelete: boolean;
  onCreate: () => void;
  onDownload: () => void;
  onDelete: () => void;
}) {
  const Icon = choice.app ? AppWindow : Server;
  return (
    <div className="p-4 flex items-center gap-3">
      <Icon className="w-5 h-5 shrink-0 accent-text" />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-sm font-semibold text-[var(--text)] break-words">{choice.title}</span>
          {choice.stored && choice.group !== 'stored' && <Badge tone="green">On your server</Badge>}
        </div>
        {choice.group === 'stored' ? (
          <div className="text-[11px] text-[var(--text-soft)] mt-0.5 break-all">
            {choice.file}{choice.stored?.size ? ` · ${formatBytes(choice.stored.size, 0)}` : ''}
          </div>
        ) : choice.detail && (
          <div className="text-xs text-[var(--text-muted)] mt-0.5 line-clamp-2">{choice.detail}</div>
        )}
      </div>
      {choice.group === 'stored' ? (
        canDelete && (
          <Button size="sm" variant="ghost" aria-label={`Delete ${choice.title}`} onClick={onDelete}><Trash2 className="w-4 h-4" /></Button>
        )
      ) : !choice.stored && (
        <Button size="sm" variant="ghost" aria-label={`Only download ${choice.title}`} title="Only download" onClick={onDownload}><Download className="w-4 h-4" /></Button>
      )}
      <Button size="sm" variant="primary" aria-label={`Create a container from ${choice.title}`} onClick={onCreate}>Create</Button>
    </div>
  );
}

/** Proxmox needs the file's ending to know how it is packed. Many links end in something else. */
function LinkForm({ onSubmit }: { onSubmit: (url: string, filename: string) => void }) {
  const [url, setUrl] = useState('');
  const [name, setName] = useState('');
  let fromLink = '';
  try {
    fromLink = decodeURIComponent(new URL(url.trim()).pathname.split('/').pop() || '');
  } catch {
    // not a whole link yet
  }
  const isTemplateName = (value: string) => /\.(tar\.(gz|xz|zst|bz2)|tgz|txz|tzst|tbz2?)$/i.test(value);
  return (
    <Card>
      <form
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          onSubmit(url.trim(), name.trim() || fromLink);
        }}
      >
        <Field label="Link to a template" hint="Your server downloads it directly, so nothing goes through this device.">
          <input className="nexus-input" type="url" required placeholder="https://…/rootfs.tar.xz" value={url} onChange={(event) => setUrl(event.target.value)} />
        </Field>
        <Field label="Save it as" hint="The name has to end in .tar.gz, .tar.xz, .tar.zst or .tar.bz2, like the file itself.">
          <input
            className="nexus-input"
            autoCapitalize="off"
            spellCheck={false}
            required={!isTemplateName(fromLink)}
            placeholder={isTemplateName(fromLink) ? fromLink : 'my-template.tar.xz'}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </Field>
        <Button type="submit" variant="primary"><Download className="w-4 h-4" /> Download to the server</Button>
      </form>
    </Card>
  );
}
