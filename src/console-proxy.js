import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import tls from 'node:tls';

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_HANDSHAKE_BYTES = 16 * 1024;
const MAX_FIRST_FRAME_BYTES = 64 * 1024;

export function websocketAccept(key) {
  if (typeof key !== 'string' || !/^[A-Za-z0-9+/]{22}==$/.test(key)) {
    throw new Error('Invalid WebSocket handshake key.');
  }
  return crypto.createHash('sha1').update(`${key}${WS_GUID}`).digest('base64');
}


const waitingForDrain = new WeakMap();

/** Pause the producing socket when its peer cannot accept more data. */
export function writeWithBackpressure(destination, source, data) {
  const accepted = destination.write(data);
  if (!accepted && source && !source.destroyed && typeof source.pause === 'function') {
    let sources = waitingForDrain.get(destination);
    if (!sources) {
      sources = new WeakSet();
      waitingForDrain.set(destination, sources);
    }
    if (!sources.has(source)) {
      sources.add(source);
      source.pause();
      destination.once('drain', () => {
        sources.delete(source);
        if (!source.destroyed && typeof source.resume === 'function') source.resume();
      });
    }
  }
  return accepted;
}

export function createMaskedBinaryFrame(payload, mask = crypto.randomBytes(4)) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  if (!Buffer.isBuffer(mask) || mask.length !== 4) throw new Error('WebSocket mask must contain four bytes.');
  let header;
  if (data.length < 126) {
    header = Buffer.from([0x82, 0x80 | data.length]);
  } else if (data.length <= 0xffff) {
    header = Buffer.alloc(4);
    header[0] = 0x82;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(data.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x82;
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(data.length), 2);
  }
  const masked = Buffer.allocUnsafe(data.length);
  for (let index = 0; index < data.length; index++) masked[index] = data[index] ^ mask[index % 4];
  return Buffer.concat([header, mask, masked]);
}

export function buildUpstreamConsoleRequest({ pveUrl, node, type, vmid, port, ticket, tokenId, tokenSecret, websocketKey }) {
  const base = new URL(pveUrl);
  if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash || base.pathname !== '/') {
    throw new Error('Proxmox console proxy requires a clean HTTPS origin.');
  }
  if (!/^[A-Za-z0-9._-]{1,64}$/.test(String(node))) throw new Error('Invalid Proxmox node name.');
  if (!['qemu', 'lxc'].includes(type)) throw new Error('Only VM and LXC guest terminals are supported.');
  const id = Number(vmid);
  if (!Number.isInteger(id) || id < 100 || id > 999999999) throw new Error('Invalid guest ID.');
  const proxyPort = Number(port);
  if (!Number.isInteger(proxyPort) || proxyPort < 1 || proxyPort > 65535) throw new Error('Invalid Proxmox terminal proxy port.');
  if (typeof ticket !== 'string' || !ticket || ticket.length > 2048 || /[\r\n]/.test(ticket)) throw new Error('Invalid Proxmox terminal ticket.');
  if (typeof tokenId !== 'string' || !/^[A-Za-z0-9._-]+@[A-Za-z0-9._-]+![A-Za-z0-9._-]+$/.test(tokenId) || typeof tokenSecret !== 'string' || !tokenSecret || tokenSecret.length > 512 || /[\r\n]/.test(tokenSecret)) {
    throw new Error('Proxmox API token is not configured or has an invalid format.');
  }
  const key = websocketKey || crypto.randomBytes(16).toString('base64');
  const path = `/api2/json/nodes/${encodeURIComponent(node)}/${type}/${id}/vncwebsocket?port=${proxyPort}&vncticket=${encodeURIComponent(ticket)}`;
  const portNumber = Number(base.port || 443);
  const hostHeader = base.port ? `${base.hostname}:${portNumber}` : base.hostname;
  const host = base.hostname.replace(/^\[|\]$/g, '');
  const request = [
    `GET ${path} HTTP/1.1`,
    `Host: ${hostHeader}`,
    'Connection: Upgrade',
    'Upgrade: websocket',
    `Sec-WebSocket-Key: ${key}`,
    'Sec-WebSocket-Version: 13',
    'Sec-WebSocket-Protocol: binary',
    `Origin: ${base.origin}`,
    `Authorization: PVEAPIToken=${tokenId}=${tokenSecret}`,
    '\r\n',
  ].join('\r\n');
  return { host, port: portNumber, path, key, request };
}

function writeUpgradeFailure(socket, status, message) {
  if (socket.destroyed) return;
  if (typeof socket.listenerCount === 'function' && socket.listenerCount('error') === 0 && typeof socket.once === 'function') {
    socket.once('error', () => {});
  }
  const body = Buffer.from(`${message}\n`);
  socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: ${body.length}\r\nCache-Control: no-store\r\n\r\n${body}`);
}

/** The first complete WebSocket frame in the buffer, or null while more bytes are needed. */
export function extractFirstFrame(buffer, maxBytes = MAX_FIRST_FRAME_BYTES) {
  if (buffer.length < 2) return null;
  const first = buffer[0];
  const masked = (buffer[1] & 0x80) !== 0;
  let length = buffer[1] & 0x7f;
  let offset = 2;
  if (length === 126) {
    if (buffer.length < offset + 2) return null;
    length = buffer.readUInt16BE(offset);
    offset += 2;
  } else if (length === 127) {
    if (buffer.length < offset + 8) return null;
    const wide = buffer.readBigUInt64BE(offset);
    if (wide > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Proxmox terminal frame is too large.');
    length = Number(wide);
    offset += 8;
  }
  if (length > maxBytes) throw new Error('A Proxmox terminal frame exceeded the safety limit.');
  let mask;
  if (masked) {
    if (buffer.length < offset + 4) return null;
    mask = buffer.subarray(offset, offset + 4);
    offset += 4;
  }
  if (buffer.length < offset + length) return null;
  const payload = Buffer.from(buffer.subarray(offset, offset + length));
  if (masked) for (let index = 0; index < payload.length; index++) payload[index] ^= mask[index % 4];
  return { opcode: first & 0x0f, payload, consumed: offset + length };
}

function includesHeaderToken(value, token) {
  return String(value || '').split(',').some(item => item.trim().toLowerCase() === token);
}

/**
 * Relays one authenticated browser WebSocket to a Proxmox termproxy. The API
 * token and VNC ticket remain on the server; the browser receives neither.
 */
export function proxyGuestTerminal({ req, socket, head, session, config, onClose = () => {}, tlsConnect = tls.connect }) {
  const clientKey = req.headers['sec-websocket-key'];
  const protocols = String(req.headers['sec-websocket-protocol'] || '').split(',').map(value => value.trim());
  if (req.method !== 'GET' || String(req.headers.upgrade || '').toLowerCase() !== 'websocket' || !includesHeaderToken(req.headers.connection, 'upgrade') || req.headers['sec-websocket-version'] !== '13') {
    const error = new Error('Invalid WebSocket upgrade request.');
    writeUpgradeFailure(socket, '400 Bad Request', error.message);
    onClose(error);
    return;
  }
  if (!protocols.includes('binary')) {
    const error = new Error('This terminal requires the binary WebSocket protocol.');
    writeUpgradeFailure(socket, '426 Upgrade Required', error.message);
    onClose(error);
    return;
  }

  let upstreamRequest;
  let expectedClientAccept;
  let tlsOptions;
  try {
    upstreamRequest = buildUpstreamConsoleRequest({
      pveUrl: config.pveUrl,
      node: session.node,
      type: session.type,
      vmid: session.vmid,
      port: session.port,
      ticket: session.ticket,
      tokenId: config.tokenId,
      tokenSecret: config.tokenSecret,
    });
    expectedClientAccept = websocketAccept(clientKey);
    tlsOptions = {
      host: upstreamRequest.host,
      port: upstreamRequest.port,
      rejectUnauthorized: true,
      ...(config.caFile ? { ca: fs.readFileSync(config.caFile) } : {}),
      ...(!net.isIP(upstreamRequest.host) ? { servername: upstreamRequest.host } : {}),
    };
  } catch (error) {
    writeUpgradeFailure(socket, '400 Bad Request', error.message);
    onClose(error);
    return;
  }

  let upstream;
  try { upstream = tlsConnect(tlsOptions); }
  catch (error) {
    writeUpgradeFailure(socket, '502 Bad Gateway', 'Could not establish a verified TLS connection to Proxmox. Check the Proxmox CA configuration.');
    onClose(error);
    return;
  }

  let handshakeComplete = false;
  let finished = false;
  let notified = false;
  let headersBuffer = Buffer.alloc(0);
  let filterAuthEcho = true;
  let authFramesChecked = 0;
  let maxAuthFrames = 2;
  let heldChunks = [];
  let heldPayload = Buffer.alloc(0);
  let upstreamBuffered = Buffer.alloc(0);
  const ticketBytes = Buffer.from(session.ticket);
  const authLine = Buffer.from(`${session.user}:${session.ticket}\n`);
  const endsWithTicketPrefix = payload => {
    const limit = Math.min(payload.length, ticketBytes.length - 1);
    for (let len = limit; len >= 1; len--) {
      if (payload.subarray(payload.length - len).equals(ticketBytes.subarray(0, len))) return true;
    }
    return false;
  };
  const isOkFrame = payload => payload.length <= 4 && /^OK\r?\n?$/.test(payload.toString('latin1'));
  const notify = error => {
    if (notified) return;
    notified = true;
    onClose(error);
  };
  const timeout = setTimeout(() => fail(new Error('Timed out opening the Proxmox guest terminal.')), 8000);
  timeout.unref?.();
  const fail = error => {
    if (handshakeComplete || finished) return;
    finished = true;
    clearTimeout(timeout);
    if (upstream && !upstream.destroyed) upstream.destroy();
    writeUpgradeFailure(socket, '502 Bad Gateway', 'Proxmox did not accept the guest terminal connection. Check VM.Console permission and Proxmox terminal-ticket support.');
    notify(error);
  };
  const finishRelay = error => {
    if (finished) return;
    finished = true;
    clearTimeout(timeout);
    notify(error);
  };
  const abortRelay = error => {
    if (upstream && !upstream.destroyed) upstream.destroy();
    if (!socket.destroyed) socket.destroy();
    finishRelay(error);
  };

  socket.once('close', () => {
    if (upstream && !upstream.destroyed) upstream.destroy();
    finishRelay();
  });
  socket.once('error', error => {
    if (upstream && !upstream.destroyed) upstream.destroy();
    finishRelay(error);
  });
  upstream.once('close', () => {
    if (!handshakeComplete && !finished) fail(new Error('Proxmox closed the guest terminal before the WebSocket was ready.'));
    else if (!socket.destroyed) socket.destroy();
    finishRelay();
  });
  upstream.once('error', error => {
    if (!handshakeComplete) fail(error);
    else abortRelay(error);
  });
  upstream.once('secureConnect', () => {
    if (finished) return;
    upstream.write(upstreamRequest.request);
  });

  const onUpstreamData = chunk => {
    if (filterAuthEcho) {
      upstreamBuffered = Buffer.concat([upstreamBuffered, chunk]);
      while (filterAuthEcho) {
        let frame;
        try { frame = extractFirstFrame(upstreamBuffered); }
        catch (error) { abortRelay(error); return; }
        if (!frame) {
          if (upstreamBuffered.length > MAX_FIRST_FRAME_BYTES + 14) abortRelay(new Error('Proxmox terminal authentication response exceeded the safety limit.'));
          return;
        }
        const rawFrame = upstreamBuffered.subarray(0, frame.consumed);
        upstreamBuffered = upstreamBuffered.subarray(frame.consumed);
        authFramesChecked += 1;

        const combinedPayload = heldPayload.length ? Buffer.concat([heldPayload, frame.payload]) : frame.payload;
        // Proxmox may echo its one-time authentication line (single frame, split after "OK", or split across 2 frames).
        if (combinedPayload.includes(ticketBytes)) {
          heldChunks = [];
          heldPayload = Buffer.alloc(0);
          if (authFramesChecked >= maxAuthFrames) filterAuthEcho = false;
          continue;
        }
        if (authFramesChecked === 1 && !heldChunks.length && isOkFrame(frame.payload)) {
          if (!socket.destroyed) writeWithBackpressure(socket, upstream, rawFrame);
          maxAuthFrames = 3;
          continue;
        }
        if (authFramesChecked < maxAuthFrames && endsWithTicketPrefix(combinedPayload)) {
          heldChunks.push(Buffer.from(rawFrame));
          heldPayload = combinedPayload;
          continue;
        }
        if (!socket.destroyed) {
          for (const held of heldChunks) writeWithBackpressure(socket, upstream, held);
          writeWithBackpressure(socket, upstream, rawFrame);
        }
        heldChunks = [];
        heldPayload = Buffer.alloc(0);
        filterAuthEcho = false;
      }
      const remainder = upstreamBuffered;
      upstreamBuffered = Buffer.alloc(0);
      if (remainder.length && !socket.destroyed) writeWithBackpressure(socket, upstream, remainder);
      upstream.removeListener('data', onUpstreamData);
      upstream.on('data', data => { if (!socket.destroyed) writeWithBackpressure(socket, upstream, data); });
      return;
    }
    if (!socket.destroyed) writeWithBackpressure(socket, upstream, chunk);
  };

  const onHandshakeData = chunk => {
    if (handshakeComplete || finished) return;
    headersBuffer = Buffer.concat([headersBuffer, chunk]);
    const boundary = headersBuffer.indexOf('\r\n\r\n');
    if (boundary < 0) {
      if (headersBuffer.length > MAX_HANDSHAKE_BYTES) fail(new Error('Proxmox WebSocket response headers were too large.'));
      return;
    }
    const headerBytes = headersBuffer.subarray(0, boundary + 4);
    const remainder = headersBuffer.subarray(boundary + 4);
    const headerText = headerBytes.toString('latin1');
    const statusLine = headerText.split('\r\n', 1)[0] || '';
    const accept = headerText.match(/^Sec-WebSocket-Accept:\s*(.+)$/im)?.[1]?.trim();
    const protocol = headerText.match(/^Sec-WebSocket-Protocol:\s*(.+)$/im)?.[1]?.trim();
    let expectedAccept;
    try { expectedAccept = websocketAccept(upstreamRequest.key); } catch { expectedAccept = ''; }
    if (!/^HTTP\/1\.[01] 101\b/.test(statusLine) || accept !== expectedAccept || (protocol && protocol !== 'binary')) {
      const status = statusLine.match(/^HTTP\/1\.[01] (\d{3})/)?.[1] || '502';
      fail(new Error(`Proxmox WebSocket upgrade rejected (HTTP ${status}).`));
      return;
    }

    handshakeComplete = true;
    clearTimeout(timeout);
    socket.setNoDelay?.(true);
    upstream.setNoDelay?.(true);
    socket.write([
      'HTTP/1.1 101 Switching Protocols',
      'Upgrade: websocket',
      'Connection: Upgrade',
      `Sec-WebSocket-Accept: ${expectedClientAccept}`,
      'Sec-WebSocket-Protocol: binary',
      '\r\n',
    ].join('\r\n'));

    // Authenticate upstream directly. The ephemeral ticket is never sent to the browser.
    upstream.write(createMaskedBinaryFrame(authLine));
    upstream.removeListener('data', onHandshakeData);
    upstream.on('data', onUpstreamData);
    if (remainder.length) onUpstreamData(remainder);
    if (head?.length) writeWithBackpressure(upstream, socket, head);
    socket.on('data', data => {
      if (!upstream.destroyed) writeWithBackpressure(upstream, socket, data);
    });
  };

  upstream.on('data', onHandshakeData);
}


/** Relay a noVNC binary WebSocket to a Proxmox graphical QEMU console. */
export function proxyGuestVnc({ req, socket, head, session, config, onClose = () => {}, tlsConnect = tls.connect }) {
  const clientKey = req.headers['sec-websocket-key'];
  const protocols = String(req.headers['sec-websocket-protocol'] || '').split(',').map(value => value.trim());
  if (req.method !== 'GET' || String(req.headers.upgrade || '').toLowerCase() !== 'websocket' || !includesHeaderToken(req.headers.connection, 'upgrade') || req.headers['sec-websocket-version'] !== '13' || !protocols.includes('binary')) {
    const error = new Error('Invalid noVNC WebSocket upgrade request.');
    writeUpgradeFailure(socket, '400 Bad Request', error.message); onClose(error); return;
  }
  let upstreamRequest, expectedClientAccept, tlsOptions;
  try {
    if (session.type !== 'qemu') throw new Error('Graphical consoles are only available for QEMU virtual machines.');
    upstreamRequest = buildUpstreamConsoleRequest({ pveUrl: config.pveUrl, node: session.node, type: 'qemu', vmid: session.vmid, port: session.port, ticket: session.ticket, tokenId: config.tokenId, tokenSecret: config.tokenSecret });
    expectedClientAccept = websocketAccept(clientKey);
    tlsOptions = { host: upstreamRequest.host, port: upstreamRequest.port, rejectUnauthorized: true, ...(config.caFile ? { ca: fs.readFileSync(config.caFile) } : {}), ...(!net.isIP(upstreamRequest.host) ? { servername: upstreamRequest.host } : {}) };
  } catch (error) { writeUpgradeFailure(socket, '400 Bad Request', error.message); onClose(error); return; }
  let upstream;
  try { upstream = tlsConnect(tlsOptions); }
  catch (error) { writeUpgradeFailure(socket, '502 Bad Gateway', 'Could not establish a verified TLS connection to Proxmox.'); onClose(error); return; }
  let headersBuffer = Buffer.alloc(0), handshakeComplete = false, finished = false, notified = false;
  const notify = error => { if (!notified) { notified = true; onClose(error); } };
  const timeout = setTimeout(() => fail(new Error('Timed out opening the graphical VM console.')), 8000); timeout.unref?.();
  const fail = error => { if (handshakeComplete || finished) return; finished = true; clearTimeout(timeout); if (upstream && !upstream.destroyed) upstream.destroy(); writeUpgradeFailure(socket, '502 Bad Gateway', 'Proxmox rejected the graphical VM console. Check VM.Console permission and VNC proxy support.'); notify(error); };
  const finish = error => { if (finished) return; finished = true; clearTimeout(timeout); notify(error); };
  const abort = error => { if (upstream && !upstream.destroyed) upstream.destroy(); if (!socket.destroyed) socket.destroy(); finish(error); };
  socket.once('close', () => { if (upstream && !upstream.destroyed) upstream.destroy(); finish(); });
  socket.once('error', error => { if (upstream && !upstream.destroyed) upstream.destroy(); finish(error); });
  upstream.once('close', () => { if (!handshakeComplete && !finished) fail(new Error('Proxmox closed the graphical console before WebSocket upgrade.')); else if (!socket.destroyed) socket.destroy(); finish(); });
  upstream.once('error', error => { if (!handshakeComplete) fail(error); else abort(error); });
  upstream.once('secureConnect', () => { if (!finished) upstream.write(upstreamRequest.request); });
  const onData = chunk => {
    if (handshakeComplete) { if (!socket.destroyed) writeWithBackpressure(socket, upstream, chunk); return; }
    headersBuffer = Buffer.concat([headersBuffer, chunk]);
    const boundary = headersBuffer.indexOf('\r\n\r\n');
    if (boundary < 0) { if (headersBuffer.length > MAX_HANDSHAKE_BYTES) fail(new Error('Proxmox VNC WebSocket headers exceeded the safety limit.')); return; }
    const headerBytes = headersBuffer.subarray(0, boundary + 4), remainder = headersBuffer.subarray(boundary + 4);
    const headerText = headerBytes.toString('latin1'), statusLine = headerText.split('\r\n', 1)[0] || '';
    const accept = headerText.match(/^Sec-WebSocket-Accept:\s*(.+)$/im)?.[1]?.trim();
    const protocol = headerText.match(/^Sec-WebSocket-Protocol:\s*(.+)$/im)?.[1]?.trim();
    const expected = websocketAccept(upstreamRequest.key);
    if (!/^HTTP\/1\.[01] 101\b/.test(statusLine) || accept !== expected || (protocol && protocol !== 'binary')) { const status = statusLine.match(/^HTTP\/1\.[01] (\d{3})/)?.[1] || '502'; fail(new Error(`Proxmox VNC WebSocket upgrade rejected (HTTP ${status}).`)); return; }
    handshakeComplete = true; clearTimeout(timeout); socket.setNoDelay?.(true); upstream.setNoDelay?.(true);
    socket.write(['HTTP/1.1 101 Switching Protocols','Upgrade: websocket','Connection: Upgrade',`Sec-WebSocket-Accept: ${expectedClientAccept}`,'Sec-WebSocket-Protocol: binary','\r\n'].join('\r\n'));
    upstream.removeListener('data', onData); upstream.on('data', data => { if (!socket.destroyed) writeWithBackpressure(socket, upstream, data); });
    if (remainder.length) writeWithBackpressure(socket, upstream, remainder);
    if (head?.length) writeWithBackpressure(upstream, socket, head);
    socket.on('data', data => { if (!upstream.destroyed) writeWithBackpressure(upstream, socket, data); });
  };
  upstream.on('data', onData);
}
