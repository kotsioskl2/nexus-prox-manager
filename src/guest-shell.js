import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import tls from 'node:tls';
import { buildUpstreamConsoleRequest, createMaskedBinaryFrame, extractFirstFrame, websocketAccept } from './console-proxy.js';

const MAX_HEADER_BYTES = 16 * 1024;
const MAX_FRAME_BYTES = 1024 * 1024;
const CONNECT_TIMEOUT_MS = 10_000;
export const MAX_COMMANDS_BYTES = 64 * 1024;

/** Proxmox refused the terminal itself, so the commands never ran. */
export class TerminalRefused extends Error {}

/**
 * Opens the same Proxmox terminal a browser would use, but for NEXUS itself.
 * Resolves once Proxmox has accepted the one-time ticket.
 */
export function openGuestShell({ session, config, cols = 100, rows = 24, onData, onClose = () => {}, tlsConnect = tls.connect }) {
  return new Promise((resolve, reject) => {
    const upgrade = buildUpstreamConsoleRequest({
      pveUrl: config.pveUrl, node: session.node, type: session.type, vmid: session.vmid, port: session.port,
      ticket: session.ticket, tokenId: config.tokenId, tokenSecret: config.tokenSecret,
    });
    const socket = tlsConnect({
      host: upgrade.host,
      port: upgrade.port,
      rejectUnauthorized: true,
      ...(config.caFile ? { ca: fs.readFileSync(config.caFile) } : {}),
      ...(net.isIP(upgrade.host) ? {} : { servername: upgrade.host }),
    });
    let received = Buffer.alloc(0);
    let phase = 'headers';
    const send = payload => { if (!socket.destroyed) socket.write(createMaskedBinaryFrame(payload)); };
    const keepAlive = setInterval(() => send('2'), 30_000);
    const timeout = setTimeout(() => socket.destroy(new TerminalRefused('The Proxmox terminal did not answer in time.')), CONNECT_TIMEOUT_MS);
    const shell = {
      write(text) {
        send(`0:${Buffer.byteLength(text)}:${text}`);
      },
      close() {
        socket.destroy();
      },
    };

    socket.once('secureConnect', () => socket.write(upgrade.request));
    socket.on('data', chunk => {
      try { read(chunk); }
      catch (error) { socket.destroy(error); }
    });
    socket.on('error', error => {
      if (phase !== 'open') reject(error);
    });
    socket.once('close', () => {
      clearInterval(keepAlive);
      clearTimeout(timeout);
      if (phase === 'open') onClose();
      else reject(new TerminalRefused('Proxmox closed the terminal before it was ready.'));
    });

    function read(chunk) {
      received = Buffer.concat([received, chunk]);
      if (phase === 'headers') {
        const end = received.indexOf('\r\n\r\n');
        if (end < 0) {
          if (received.length > MAX_HEADER_BYTES) throw new TerminalRefused('Proxmox sent an oversized answer to the terminal request.');
          return;
        }
        const headers = received.subarray(0, end).toString('latin1');
        received = received.subarray(end + 4);
        const status = headers.match(/^HTTP\/1\.[01] (\d{3})[^\r\n]*/);
        const accept = headers.match(/^Sec-WebSocket-Accept:\s*(.+)$/im)?.[1].trim();
        if (status?.[1] !== '101' || accept !== websocketAccept(upgrade.key)) {
          throw new TerminalRefused(`Proxmox refused the terminal (${status?.[0].replace(/^HTTP\/1\.[01] /, '') || 'no valid answer'}).`);
        }
        phase = 'ticket';
        send(`${session.user}:${session.ticket}\n`);
      }
      for (let frame; (frame = extractFirstFrame(received, MAX_FRAME_BYTES));) {
        received = received.subarray(frame.consumed);
        if (frame.opcode === 0x8) { socket.end(); return; }
        if (frame.opcode > 0x2) continue; // ping and pong carry no terminal output
        let output = frame.payload;
        if (phase === 'ticket') {
          if (output.subarray(0, 2).toString('latin1') !== 'OK') throw new TerminalRefused('Proxmox did not accept the terminal ticket.');
          output = output.subarray(2);
          phase = 'open';
          clearTimeout(timeout);
          send(`1:${cols}:${rows}:`);
          resolve(shell);
        }
        if (output.length) onData(output);
      }
    }
  });
}

/** Text copied from web pages and Windows often carries characters that no shell understands. */
export function cleanCommands(value) {
  const text = String(value ?? '').replace(/\r\n?/g, '\n').replace(/\u00a0/g, ' ').replace(/[\u200b\u2060\ufeff]/g, '').trim();
  if (Buffer.byteLength(text) > MAX_COMMANDS_BYTES) throw new Error(`The commands are too long (at most ${MAX_COMMANDS_BYTES / 1024} KB).`);
  if (text.includes('\0')) throw new Error('The commands contain a character that is not text.');
  return text;
}

/**
 * The script that runs inside the container. It waits for the network, runs the commands the way
 * `bash file` would, and reports the exit code and every line that failed.
 */
function buildRunner(commands, nonce) {
  return `rm -f "$0"
stty echo
trap : INT
export HOME="\${HOME:-/root}" LANG="\${LANG:-C.UTF-8}" DEBIAN_FRONTEND=noninteractive NEEDRESTART_MODE=a
export PATH="\${PATH:-/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin}"
case \${TERM:-dumb} in dumb|unknown) TERM=xterm-256color ;; esac
export TERM
cd "$HOME" 2>/dev/null || cd /
online() { while read -r _ to _; do case $to in 00000000) return 0 ;; esac; done </proc/net/route; return 1; }
n=0
until online 2>/dev/null || [ $n -ge 20 ]; do n=$((n+1)); sleep 1; done
d=$(mktemp -d) && mkdir "$d/bin" || exit 1
base64 -d >"$d/commands" <<'END'
${base64Lines(commands.endsWith('\n') ? commands : `${commands}\n`).join('\n')}
END
if ! command -v sudo >/dev/null 2>&1; then
  cat >"$d/bin/sudo" <<'END'
#!/bin/sh
# These commands already run as root, and small containers have no sudo.
user=
while [ $# -gt 0 ]; do
  case $1 in
    -u) user=$2; shift 2 ;;
    --) shift; break ;;
    -*) shift ;;
    *=*) export "$1"; shift ;;
    *) break ;;
  esac
done
[ $# -gt 0 ] || exit 0
case $user in ''|root) exec "$@" ;; *) exec runuser -u "$user" -- "$@" ;; esac
END
  chmod +x "$d/bin/sudo"
  PATH=$PATH:$d/bin
fi
first=
IFS= read -r first <"$d/commands"
run=bash
case $first in '#!'*bash*) ;; '#!'*/sh*|'#!'*' sh'*) run=sh ;; '#!'*) run= ;; esac
command -v bash >/dev/null 2>&1 || [ -z "$run" ] || run=sh
chmod 700 "$d/commands"
printf '\\n%s\\n' 'NEXUS-START-${nonce}'
if [ "$run" = bash ]; then
  cat >"$d/setup" <<'END'
unset BASH_ENV
trap 'echo $LINENO >>"$NEXUS_FAILED_LINES"' ERR
END
  NEXUS_FAILED_LINES="$d/failed" BASH_ENV="$d/setup" bash "$d/commands"
elif [ "$run" = sh ]; then
  sh "$d/commands"
else
  "$d/commands"
fi
code=$?
failed=
[ -f "$d/failed" ] && failed=$(sort -un "$d/failed" | head -n 20 | tr '\\n' ',')
rm -rf "$d" 2>/dev/null
stty sane 2>/dev/null
printf '\\n%s:%s:%s\\n' 'NEXUS-END-${nonce}' "$code" "$failed"
`;
}

function base64Lines(text) {
  return Buffer.from(text).toString('base64').match(/.{1,76}/g) || [];
}

/**
 * Typing a script into a terminal is fragile: a program that reads input swallows the lines after it.
 * So one short line makes the shell read the whole script first (base64, echo off, checksum compared) and then run it.
 */
export function buildShellRun(commands, nonce = randomBytes(8).toString('hex')) {
  const runner = buildRunner(commands, nonce);
  const hash = createHash('sha256').update(runner).digest('hex');
  // The quotes keep the markers in the echo of this line different from the markers it prints.
  const loader = [
    'f=$(mktemp)&&stty -echo&&echo NEXUS-"READY"-' + nonce,
    'while read -r l;do case $l in .)break;;esac;echo "$l";done|base64 -d>"$f"',
    `case $(sha256sum<"$f") in ${hash}*)exec sh "$f";;esac`,
    'stty echo;rm -f "$f";echo NEXUS-"BAD"-' + nonce,
  ].join(';');
  return {
    line: `sh -c '${loader}'\r`,
    payload: [...base64Lines(runner), '.'].map(text => `${text}\n`),
    ready: `NEXUS-READY-${nonce}`,
    bad: `NEXUS-BAD-${nonce}`,
    start: `NEXUS-START-${nonce}`,
    end: `NEXUS-END-${nonce}:`,
  };
}

/** What a person would see, without colours, titles and cursor movement. */
export function plainText(text) {
  return text
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '')
    .replace(/\x1b[ -/]*[0-~]/g, '')
    .replace(/[\x00-\x08\x0b-\x1a\x1c-\x1f]/g, '');
}

const lastLine = text => plainText(text).split('\n').filter(line => line.trim()).at(-1) || '';

/** Length of the longest end of `text` that could be the beginning of `marker`. */
function partialMarker(text, marker) {
  for (let length = Math.min(text.length, marker.length - 1); length > 0; length--) {
    if (marker.startsWith(text.slice(-length))) return length;
  }
  return 0;
}

/**
 * Runs commands as root in a container and streams what they print.
 * `connect({ onData, onClose })` opens the terminal; `onReady(shell)` gets it as soon as the commands run.
 */
export async function runInGuestShell({ commands, connect, onOutput = () => {}, onReady = () => {}, cancelled = () => false, maxMs = 2 * 60 * 60_000, answerMs = 15_000 }) {
  const run = buildShellRun(commands);
  const decoder = new TextDecoder();
  let seen = '';
  let closed = false;
  let wake = () => {};
  const shell = await connect({
    onData(chunk) { seen += decoder.decode(chunk, { stream: true }); wake(); },
    onClose() { closed = true; wake(); },
  });
  /** Waits until check() gives a result; null when nothing came in time or the terminal closed. */
  const until = async (check, ms) => {
    const deadline = Date.now() + ms;
    for (;;) {
      const result = check();
      if (result || closed) return result || null;
      const left = deadline - Date.now();
      if (left <= 0) return null;
      let timer;
      await new Promise(resolve => { wake = resolve; timer = setTimeout(resolve, left); });
      clearTimeout(timer);
    }
  };
  const atPrompt = () => /[#$%>]\s*$/.test(lastLine(seen));
  const atLogin = () => /(login|password):\s*$/i.test(lastLine(seen));

  try {
    // A new terminal prints a prompt by itself; one that is already open shows it again after Enter.
    for (let attempt = 0; attempt < 3 && !closed && !atPrompt() && !atLogin(); attempt++) {
      if (attempt) shell.write('\r');
      await until(() => atPrompt() || atLogin(), answerMs / 5);
    }
    if (atLogin()) await until(atPrompt, 500); // it may be the start of "Last login: …"
    if (atLogin()) throw new TerminalRefused("The container's terminal asks for a login.");
    if (!atPrompt()) throw new TerminalRefused(closed ? 'The terminal closed before the commands could start.' : "The container's terminal shows no command prompt.");

    if (cancelled()) throw new Error('Stopped before the commands started.');
    shell.write(run.line);
    if (!await until(() => seen.includes(run.ready), answerMs)) throw new TerminalRefused("The container's terminal did not take the commands.");
    for (let index = 0; index < run.payload.length; index += 12) shell.write(run.payload.slice(index, index + 12).join(''));
    const begun = await until(() => (seen.includes(run.start) ? 'start' : seen.includes(run.bad) ? 'bad' : ''), answerMs + 25_000);
    if (begun !== 'start') throw new TerminalRefused('The commands did not arrive in the container complete, so none of them ran.');

    seen = seen.slice(seen.indexOf(run.start) + run.start.length).replace(/^\r?\n/, '');
    onReady(shell);
    const finish = `\r\n${run.end}`;
    const result = await until(() => {
      const end = seen.indexOf(run.end);
      if (end >= 0) {
        const match = seen.slice(end + run.end.length).match(/^(\d+):([\d,]*)\r?\n/);
        if (!match) return null;
        const output = seen.slice(0, end).replace(/\r?\n$/, '');
        if (output) onOutput(output);
        return { code: Number(match[1]), failedLines: match[2].split(',').filter(Boolean).map(Number) };
      }
      const ready = seen.length - partialMarker(seen, finish);
      if (ready > 0) {
        onOutput(seen.slice(0, ready));
        seen = seen.slice(ready);
      }
      return null;
    }, maxMs);
    if (!result && seen) onOutput(seen);
    return result || { code: null, failedLines: [], closed };
  } finally {
    shell.close();
  }
}
