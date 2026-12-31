import test from 'node:test';
import assert from 'node:assert/strict';
import { buildUpstreamConsoleRequest, createMaskedBinaryFrame, websocketAccept } from '../src/console-proxy.js';

const sampleKey = 'dGhlIHNhbXBsZSBub25jZQ==';

test('WebSocket accept header follows the RFC handshake calculation', () => {
  assert.equal(websocketAccept(sampleKey), 's3pPLMBiTxaQ9kYGzzhZRbK+xOo=');
  assert.throws(() => websocketAccept('bad-key'), /Invalid WebSocket handshake key/);
});

test('client authentication frame is binary, masked, and decodes to the exact ticket line', () => {
  const payload = Buffer.from('nexus@pve!console:temporary-ticket\n');
  const mask = Buffer.from([1, 2, 3, 4]);
  const frame = createMaskedBinaryFrame(payload, mask);
  assert.equal(frame[0], 0x82);
  assert.equal(frame[1] & 0x80, 0x80);
  assert.equal(frame[1] & 0x7f, payload.length);
  assert.deepEqual(frame.subarray(2, 6), mask);
  const unmasked = Buffer.from(frame.subarray(6));
  for (let index = 0; index < unmasked.length; index++) unmasked[index] ^= mask[index % 4];
  assert.deepEqual(unmasked, payload);
});

test('upstream request is pinned to a validated guest path and keeps API auth server-side', () => {
  const built = buildUpstreamConsoleRequest({
    pveUrl: 'https://pve.example:8006', node: 'pve1', type: 'lxc', vmid: 201,
    port: 5901, ticket: 'ticket value/with?symbols', tokenId: 'nexus@pve!console',
    tokenSecret: 'server-only-secret', websocketKey: sampleKey,
  });
  assert.equal(built.host, 'pve.example');
  assert.equal(built.port, 8006);
  assert.match(built.path, /^\/api2\/json\/nodes\/pve1\/lxc\/201\/vncwebsocket\?port=5901&vncticket=/);
  assert.match(built.request, /Sec-WebSocket-Protocol: binary/);
  assert.match(built.request, /Authorization: PVEAPIToken=nexus@pve!console=server-only-secret/);
  assert.ok(!built.request.includes('ticket value/with?symbols'));
  assert.throws(() => buildUpstreamConsoleRequest({ pveUrl: 'http://pve.example:8006', node: 'pve1', type: 'lxc', vmid: 201, port: 5901, ticket: 't', tokenId: 'id', tokenSecret: 'secret' }), /HTTPS origin/);
  assert.throws(() => buildUpstreamConsoleRequest({ pveUrl: 'https://pve.example:8006', node: '../other', type: 'lxc', vmid: 201, port: 5901, ticket: 't', tokenId: 'id', tokenSecret: 'secret' }), /node name/);
  assert.throws(() => buildUpstreamConsoleRequest({ pveUrl: 'https://pve.example:8006', node: 'pve1', type: 'host', vmid: 201, port: 5901, ticket: 't', tokenId: 'id', tokenSecret: 'secret' }), /Only VM and LXC/);
});

test('masked binary frame supports extended WebSocket payload lengths', () => {
  const payload = Buffer.alloc(300, 65);
  const mask = Buffer.from([9, 8, 7, 6]);
  const frame = createMaskedBinaryFrame(payload, mask);
  assert.equal(frame[0], 0x82);
  assert.equal(frame[1] & 0x7f, 126);
  assert.equal(frame.readUInt16BE(2), payload.length);
  assert.deepEqual(frame.subarray(4, 8), mask);
  const decoded = Buffer.from(frame.subarray(8));
  for (let index = 0; index < decoded.length; index++) decoded[index] ^= mask[index % 4];
  assert.deepEqual(decoded, payload);
});

test('terminal bridge authenticates upstream and strips the short-lived ticket echo', async () => {
  const { EventEmitter } = await import('node:events');
  const { proxyGuestTerminal } = await import('../src/console-proxy.js');
  class FakeSocket extends EventEmitter {
    writes = [];
    destroyed = false;
    write(value) { this.writes.push(Buffer.isBuffer(value) ? Buffer.from(value) : Buffer.from(String(value))); return true; }
    end(value = '') { if (value) this.write(value); this.destroyed = true; this.emit('close'); }
    destroy() { if (this.destroyed) return; this.destroyed = true; this.emit('close'); }
  }
  const downstream = new FakeSocket();
  const upstream = new FakeSocket();
  const req = { method: 'GET', headers: { upgrade: 'websocket', connection: 'keep-alive, Upgrade', 'sec-websocket-version': '13', 'sec-websocket-key': sampleKey, 'sec-websocket-protocol': 'binary' } };
  const session = { node: 'pve1', type: 'lxc', vmid: 201, port: 5901, user: 'nexus@pve!console', ticket: 'short-lived-ticket' };
  let closeError = null;
  proxyGuestTerminal({
    req, socket: downstream, head: Buffer.alloc(0), session,
    config: { pveUrl: 'https://pve.example:8006', tokenId: 'nexus@pve!console', tokenSecret: 'backend-secret', caFile: '' },
    tlsConnect: () => upstream,
    onClose: error => { if (error) closeError = error; },
  });
  upstream.emit('secureConnect');
  const request = Buffer.concat(upstream.writes).toString();
  assert.match(request, /Authorization: PVEAPIToken=nexus@pve!console=backend-secret/);
  const upstreamKey = request.match(/Sec-WebSocket-Key: ([^\r\n]+)/)[1];
  const response = `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${websocketAccept(upstreamKey)}\r\nSec-WebSocket-Protocol: binary\r\n\r\n`;
  upstream.emit('data', Buffer.from(response));
  assert.match(Buffer.concat(downstream.writes).toString(), /HTTP\/1\.1 101 Switching Protocols/);
  const authenticationFrame = upstream.writes.at(-1);
  assert.equal(authenticationFrame[0], 0x82);
  assert.equal(authenticationFrame[1] & 0x80, 0x80);

  const makeServerFrame = payload => {
    const data = Buffer.from(payload);
    if (data.length >= 126) throw new Error('test frame unexpectedly large');
    return Buffer.concat([Buffer.from([0x82, data.length]), data]);
  };
  const echoedTicket = makeServerFrame(`${session.user}:${session.ticket}\n`);
  const prompt = makeServerFrame('guest-shell-ready\n$ ');
  upstream.emit('data', Buffer.concat([echoedTicket, prompt]));
  const clientOutput = Buffer.concat(downstream.writes).toString();
  assert.match(clientOutput, /guest-shell-ready/);
  assert.ok(!clientOutput.includes(session.ticket), 'the ticket echo must never reach the browser');
  downstream.emit('data', Buffer.from('masked-client-frame'));
  assert.ok(upstream.writes.some(value => value.toString() === 'masked-client-frame'));
  downstream.emit('close');
  assert.equal(upstream.destroyed, true);
  assert.equal(closeError, null);
});


test('terminal bridge rejects malformed upgrades before opening an upstream connection', async () => {
  const { EventEmitter } = await import('node:events');
  const { proxyGuestTerminal } = await import('../src/console-proxy.js');
  class FakeSocket extends EventEmitter {
    writes = [];
    destroyed = false;
    write(value) { this.writes.push(Buffer.from(String(value))); return true; }
    end(value = '') { if (value) this.write(value); this.destroyed = true; }
  }
  const socket = new FakeSocket();
  let upstreamCalls = 0;
  proxyGuestTerminal({
    req: { method: 'POST', headers: { 'sec-websocket-key': sampleKey, 'sec-websocket-protocol': 'binary' } },
    socket, head: Buffer.alloc(0), session: { node: 'pve1', type: 'lxc', vmid: 201, port: 5901, user: 'nexus@pve!console', ticket: 'ticket' },
    config: { pveUrl: 'https://pve.example:8006', tokenId: 'nexus@pve!console', tokenSecret: 'secret', caFile: '' },
    tlsConnect: () => { upstreamCalls++; throw new Error('must not connect'); },
  });
  assert.equal(upstreamCalls, 0);
  assert.match(Buffer.concat(socket.writes).toString(), /400 Bad Request/);
});

test('terminal bridge converts synchronous TLS setup errors into a safe gateway response', async () => {
  const { EventEmitter } = await import('node:events');
  const { proxyGuestTerminal } = await import('../src/console-proxy.js');
  class FakeSocket extends EventEmitter {
    writes = [];
    destroyed = false;
    write(value) { this.writes.push(Buffer.isBuffer(value) ? Buffer.from(value) : Buffer.from(String(value))); return true; }
    end(value = '') { if (value) this.write(value); this.destroyed = true; }
  }
  const socket = new FakeSocket();
  let closeError = null;
  proxyGuestTerminal({
    req: { method: 'GET', headers: { upgrade: 'websocket', connection: 'Upgrade', 'sec-websocket-version': '13', 'sec-websocket-key': sampleKey, 'sec-websocket-protocol': 'binary' } },
    socket, head: Buffer.alloc(0), session: { node: 'pve1', type: 'lxc', vmid: 201, port: 5901, user: 'nexus@pve!console', ticket: 'ticket' },
    config: { pveUrl: 'https://pve.example:8006', tokenId: 'nexus@pve!console', tokenSecret: 'secret', caFile: '' },
    tlsConnect: () => { throw new Error('certificate configuration failed'); },
    onClose: error => { closeError = error; },
  });
  assert.match(Buffer.concat(socket.writes).toString(), /502 Bad Gateway/);
  assert.match(closeError.message, /certificate configuration failed/);
});


test('terminal bridge applies stream backpressure in both directions', async () => {
  const { EventEmitter } = await import('node:events');
  const { writeWithBackpressure } = await import('../src/console-proxy.js');
  class Peer extends EventEmitter {
    destroyed = false;
    paused = 0;
    resumed = 0;
    pause() { this.paused += 1; }
    resume() { this.resumed += 1; }
  }
  class Destination extends EventEmitter {
    write() { return false; }
  }
  const source = new Peer();
  const destination = new Destination();
  assert.equal(writeWithBackpressure(destination, source, Buffer.from('data')), false);
  assert.equal(source.paused, 1);
  destination.emit('drain');
  assert.equal(source.resumed, 1);
});


test('noVNC bridge upgrades a graphical QEMU websocket without injecting terminal protocol data', async () => {
  const { EventEmitter } = await import('node:events');
  const { proxyGuestVnc } = await import('../src/console-proxy.js');
  class FakeSocket extends EventEmitter {
    writes = []; destroyed = false;
    write(value) { this.writes.push(Buffer.isBuffer(value) ? Buffer.from(value) : Buffer.from(String(value))); return true; }
    end(value = '') { if (value) this.write(value); this.destroyed = true; this.emit('close'); }
    destroy() { if (this.destroyed) return; this.destroyed = true; this.emit('close'); }
  }
  const downstream = new FakeSocket(), upstream = new FakeSocket();
  const req = { method: 'GET', headers: { upgrade: 'websocket', connection: 'Upgrade', 'sec-websocket-version': '13', 'sec-websocket-key': sampleKey, 'sec-websocket-protocol': 'binary' } };
  let closeError = null;
  proxyGuestVnc({ req, socket: downstream, head: Buffer.alloc(0), session: { node: 'pve1', type: 'qemu', vmid: 101, port: 5901, ticket: 'short-vnc-ticket' }, config: { pveUrl: 'https://pve.example:8006', tokenId: 'nexus@pve!console', tokenSecret: 'backend-secret', caFile: '' }, tlsConnect: () => upstream, onClose: error => { closeError = error; } });
  upstream.emit('secureConnect');
  const request = Buffer.concat(upstream.writes).toString();
  assert.match(request, /vncwebsocket\?port=5901&vncticket=/);
  assert.match(request, /Authorization: PVEAPIToken=nexus@pve!console=backend-secret/);
  const upstreamKey = request.match(/Sec-WebSocket-Key: ([^\r\n]+)/)[1];
  upstream.emit('data', Buffer.from(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${websocketAccept(upstreamKey)}\r\nSec-WebSocket-Protocol: binary\r\n\r\n`));
  assert.match(Buffer.concat(downstream.writes).toString(), /HTTP\/1\.1 101 Switching Protocols/);
  assert.equal(upstream.writes.length, 1, 'no terminal ticket-auth frame is injected into RFB');
  const rfbData = Buffer.from([0x82, 0x03, 0x52, 0x46, 0x42]);
  downstream.emit('data', rfbData);
  assert.deepEqual(upstream.writes.at(-1), rfbData);
  downstream.emit('close');
  assert.equal(upstream.destroyed, true);
  assert.equal(closeError, undefined);
});
