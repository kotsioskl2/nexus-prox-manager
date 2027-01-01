import React, { useEffect, useRef, useState } from 'react';
import { Check, CircleDashed, ExternalLink, Loader2, Minus, Play, RotateCcw, Square, Terminal, TriangleAlert, Wrench } from 'lucide-react';
import { GuestTerminal } from '../../components/GuestConsole';
import { OutputTerminal, fittingColumns, type OutputHandle } from '../../components/OutputTerminal';
import { TerminalInput } from '../../components/TerminalInput';
import { Button, CommandBox, CopyButton, Skeleton } from '../../components/ui';
import { ApiError, api } from '../../lib/api';
import { cn } from '../../lib/format';
import { describeTemplate, missingProgram, updateExample, type Deployment, type DeploymentDetails, type StepId, type TemplateRights } from '../../lib/templates';
import { CommandsField } from './CommandsField';

const STEP_TEXT: Record<StepId, { todo: string; doing: string; skipped?: string }> = {
  download: { todo: 'Download the template', doing: 'Downloading the template', skipped: 'The template was already on your server' },
  create: { todo: 'Create the container', doing: 'Creating the container' },
  start: { todo: 'Start it', doing: 'Starting it' },
  network: { todo: 'Find its address', doing: 'Waiting for its address', skipped: 'No address yet. Your router may still give it one.' },
  commands: { todo: 'Run your commands', doing: 'Running your commands' },
};

function StepIcon({ state }: { state: Deployment['steps'][number]['state'] }) {
  if (state === 'running') return <Loader2 className="w-4 h-4 animate-spin accent-text" />;
  if (state === 'done') return <Check className="w-4 h-4 text-emerald-400" />;
  if (state === 'failed') return <TriangleAlert className="w-4 h-4 text-rose-400" />;
  if (state === 'waiting') return <CircleDashed className="w-4 h-4 text-[var(--text-soft)]" />;
  return <Minus className="w-4 h-4 text-[var(--text-soft)]" />;
}

/** One sentence about how a job is doing, also for the list on the page. */
export function jobStatus(job: Deployment): { text: string; tone: 'cyan' | 'green' | 'red' | 'slate' } {
  const step = job.steps.find((item) => item.state === 'running');
  if (job.state === 'running') {
    return { text: step ? `${STEP_TEXT[step.id].doing}${step.percent ? ` (${step.percent}%)` : ''}…` : 'Working…', tone: 'cyan' };
  }
  if (job.state === 'failed') return { text: job.error, tone: 'red' };
  if (job.state === 'stopped') return { text: 'Stopped.', tone: 'slate' };
  return { text: job.steps.some((item) => item.id === 'start') ? 'Ready and running.' : 'Created. It is not started yet.', tone: 'green' };
}

/** Commands may contain passwords, so they stay in this browser's memory and go when the page is closed. */
const lastCommands = new Map<string, string>();
export const rememberCommands = (id: string, commands: string) => void lastCommands.set(id, commands.replace(/\r\n?/g, '\n').trim());

/** Follows one container from the first step to its running commands. The server does the work; this only watches. */
export function JobPanel({
  id,
  title,
  rights,
  onRetry,
  onOpenGuest,
}: {
  id: string;
  /** What the container is made from, for example "WordPress". */
  title: string;
  rights: TemplateRights | null;
  /** Opens the form again with the same answers, if this browser still has them. */
  onRetry?: () => void;
  onOpenGuest: (job: Deployment) => void;
}) {
  const [job, setJob] = useState<DeploymentDetails | null>(null);
  const [problem, setProblem] = useState('');
  const [round, setRound] = useState(0);
  const [commands, setCommands] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [terminalOpen, setTerminalOpen] = useState(false);
  /** The last part of what the commands printed. */
  const [outputEnd, setOutputEnd] = useState('');
  const outputRef = useRef<OutputHandle | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const shown = useRef({ run: 0, to: 0 });

  useEffect(() => {
    let cancelled = false;
    let timer = 0;
    async function poll() {
      let wait = 1000;
      try {
        const next = await api<DeploymentDetails>(`/api/deployments/${id}?run=${shown.current.run}&after=${shown.current.to}`);
        if (cancelled) return;
        const continues = next.output.run === shown.current.run;
        setOutputEnd((end) => `${continues ? end : ''}${next.output.text}`.slice(-20_000));
        setJob(next);
        setProblem('');
        if (next.state !== 'running') return;
      } catch (error: any) {
        if (cancelled) return;
        setProblem(error.message);
        if (error instanceof ApiError) return; // NEXUS answered: asking again changes nothing
        wait = 3000;
      }
      timer = window.setTimeout(poll, wait);
    }
    poll();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [id, round]);

  const output = job?.output;
  const hasOutput = Boolean(output?.run && (output.to || job?.state === 'running'));
  // After the first output the terminal exists only once this render is on the page, so printing waits for that.
  useEffect(() => {
    if (!output?.run || !outputRef.current) return;
    const again = output.run !== shown.current.run;
    if (again) outputRef.current.reset(output.cols, output.rows);
    if (again || output.to > shown.current.to) {
      outputRef.current.print(output.text);
      shown.current = { run: output.run, to: output.to };
    }
    if (job?.state !== 'running') outputRef.current.shrink();
  }, [output, job?.state]);

  async function act(work: () => Promise<unknown>) {
    setBusy(true);
    setProblem('');
    try {
      await work();
      setRound((value) => value + 1);
    } catch (error: any) {
      setProblem(error.message);
    } finally {
      setBusy(false);
    }
  }
  const post = (path: string, body: object = {}) => api(`/api/deployments/${id}/${path}`, { method: 'POST', body: JSON.stringify(body) });
  const run = (text: string, minCols = 0) =>
    act(async () => {
      await post('commands', { commands: text, cols: Math.max(minCols, fittingColumns(panelRef.current?.clientWidth || 0)) });
      rememberCommands(id, text);
      setCommands(null);
      setTerminalOpen(false);
    });

  if (!job) {
    return problem ? <p role="alert" className="text-sm text-rose-300">{problem}</p> : <Skeleton className="h-40" />;
  }

  const running = job.state === 'running';
  const { app } = describeTemplate(job.template);
  const commandsStep = job.steps.find((step) => step.id === 'commands')?.state;
  const created = job.steps.some((step) => step.id === 'create' && step.state === 'done');
  const canUseTerminal = job.started && !running && rights?.terminal !== false;
  const ran = lastCommands.get(id)?.split('\n') || [];
  const failedLines = (job.result?.failedLines || []).map((line) => ({ line, text: ran[line - 1]?.trim() }));
  const missing = job.result?.started && (job.result.code || failedLines.length) ? missingProgram(outputEnd, job.template) : null;
  // With no output to show, the last lines from Proxmox explain best what went wrong.
  const showLog = job.log.length > 0 && !hasOutput && (running || job.failedStep);

  return (
    <div ref={panelRef} className="space-y-5">
      <ol className="space-y-2.5">
        {job.steps.map((step) => (
          <li key={step.id} className="flex items-center gap-3 text-sm">
            <StepIcon state={step.state} />
            <span className={cn(step.state === 'waiting' || step.state === 'stopped' ? 'text-[var(--text-soft)]' : 'text-[var(--text)]')}>
              {step.state === 'running'
                ? `${STEP_TEXT[step.id].doing}${step.percent ? ` (${step.percent}%)` : ''}…`
                : (step.state === 'skipped' && STEP_TEXT[step.id].skipped) || STEP_TEXT[step.id].todo}
            </span>
          </li>
        ))}
      </ol>

      {job.error && (
        <p role="alert" className="text-sm px-3.5 py-3 rounded-xl border border-rose-400/30 bg-rose-500/10 text-rose-300 break-words">{job.error}</p>
      )}
      {failedLines.length > 0 && (
        <p className="text-xs text-[var(--text-muted)] break-words">
          {job.result?.code === 0 ? 'Everything ran, but these lines reported a problem: ' : 'Lines that reported a problem: '}
          {failedLines.map(({ line, text }, index) => (
            <React.Fragment key={line}>
              {index > 0 && ', '}
              {line}{text && <> (<code className="font-mono">{text.slice(0, 80)}</code>)</>}
            </React.Fragment>
          ))}
        </p>
      )}
      {missing && (
        <p className="text-sm text-[var(--text)]">
          <code className="font-mono">{missing.name}</code> is not installed in this container. Add a line before it, for example{' '}
          <code className="font-mono">{missing.fix}</code>.
        </p>
      )}
      {job.result?.manual && (
        <div className="space-y-2">
          <p className="text-xs text-[var(--text-muted)]">
            The container itself is ready. To run the commands, paste this line in Proxmox: open {job.node}, then Shell.
          </p>
          <CommandBox command={job.result.manual} />
        </div>
      )}

      {showLog && (
        <pre className="dark-surface p-3 rounded-xl bg-[#070a10] border border-[var(--border-strong)] text-[11px] font-mono text-slate-300 max-h-40 overflow-auto whitespace-pre-wrap break-words">
          {job.log.slice(job.failedStep ? -12 : -4).join('\n')}
        </pre>
      )}

      {hasOutput && (
        <div className="space-y-2.5">
          <OutputTerminal ref={outputRef} />
          {job.canType && (
            <TerminalInput
              arrow={(letter) => outputRef.current?.arrow(letter) ?? `\x1b[${letter}`}
              onSend={(text) => post('type', { text }).catch((error) => setProblem(error.message))}
            />
          )}
        </div>
      )}
      {(running || hasOutput) && (
        <div className="flex flex-wrap gap-2">
          {running && (
            <Button size="sm" disabled={busy || job.stopping} onClick={() => act(() => post('stop'))}>
              <Square className="w-3.5 h-3.5" /> {job.stopping ? 'Stopping…' : 'Stop'}
            </Button>
          )}
          {hasOutput && <CopyButton label="Copy the output" text={() => outputRef.current?.text() || ''} />}
        </div>
      )}

      {problem && <p role="alert" className="text-xs text-rose-300 break-words">{problem}</p>}

      {job.address && (
        <div className="flex flex-wrap items-center gap-2 text-sm text-[var(--text)]">
          Address: <code className="font-mono">{job.address}</code>
          <CopyButton text={job.address} />
        </div>
      )}

      {!running && !created && onRetry && (
        <Button variant="primary" onClick={onRetry}>
          <RotateCcw className="w-4 h-4" /> Change something and try again
        </Button>
      )}
      {job.started && !running && rights?.terminal === false && (
        <div className="space-y-2">
          <p className="text-xs text-[var(--text-muted)]">
            To open its terminal, paste this line in Proxmox: open {job.node}, then Shell.
            {app && <> Then type <code className="font-mono">turnkey-init</code> and answer its questions, so that {title} starts to work.</>}
          </p>
          <CommandBox command={`pct enter ${job.vmid}`} />
        </div>
      )}

      {app && canUseTerminal && (
        <div className="rounded-xl border border-[var(--border-strong)] p-4 space-y-3">
          <p className="text-sm text-[var(--text)]">
            {title} asks a few questions before it works, such as its passwords. Until then its web page stays blocked.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" disabled={busy} onClick={() => run('turnkey-init', 80)}>
              <Wrench className="w-4 h-4" /> Finish the set-up
            </Button>
            {job.address && (
              <a
                className="inline-flex items-center gap-2 min-h-[40px] px-4 text-sm font-medium accent-text"
                href={`http://${job.address.includes(':') ? `[${job.address}]` : job.address}`}
                target="_blank"
                rel="noopener noreferrer"
              >
                <ExternalLink className="w-4 h-4" /> Open the app
              </a>
            )}
          </div>
        </div>
      )}

      {!running && created && (
        <div className="space-y-4 pt-4 border-t border-[var(--border)]">
          {commands !== null ? (
            <div className="space-y-3">
              <CommandsField value={commands} onChange={setCommands} example={updateExample(job.template)} />
              <div className="flex gap-2">
                <Button variant="primary" disabled={busy || !commands.trim()} onClick={() => run(commands)}>
                  <Play className="w-4 h-4" /> Run
                </Button>
                <Button variant="ghost" onClick={() => setCommands(null)}>Cancel</Button>
              </div>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              {canUseTerminal && (
                <>
                  <Button variant={app ? 'secondary' : 'primary'} onClick={() => setCommands(commandsStep === 'failed' || commandsStep === 'stopped' ? ran.join('\n') : '')}>
                    <Play className="w-4 h-4" /> {commandsStep === 'failed' ? 'Change and run again' : commandsStep ? 'Run more commands' : 'Run commands'}
                  </Button>
                  <Button onClick={() => setTerminalOpen((open) => !open)}>
                    <Terminal className="w-4 h-4" /> {terminalOpen ? 'Close the terminal' : 'Open a terminal'}
                  </Button>
                </>
              )}
              <Button onClick={() => onOpenGuest(job)}>
                <ExternalLink className="w-4 h-4" /> Container page
              </Button>
            </div>
          )}
          {terminalOpen && job.vmid && <GuestTerminal node={job.node} type="lxc" vmid={job.vmid} running serialPorts={[]} autoConnect />}
        </div>
      )}
    </div>
  );
}
