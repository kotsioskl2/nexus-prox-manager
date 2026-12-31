import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const app = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const server = fs.readFileSync(new URL('../src/server.js', import.meta.url), 'utf8');
const readme = fs.readFileSync(new URL('../README.md', import.meta.url), 'utf8');

test('guest terminal loads pinned xterm.js and fit addon before the application', () => {
  const xterm = html.indexOf('@xterm/xterm@5.5.0/lib/xterm.js');
  const fit = html.indexOf('@xterm/addon-fit@0.10.0/lib/addon-fit.js');
  const appScript = html.indexOf('/app.js');
  assert.ok(xterm >= 0 && fit > xterm && appScript > fit);
  assert.match(server, /script-src 'self' https:\/\/cdn\.jsdelivr\.net/);
});

test('guest terminal creates an ANSI-capable xterm renderer with a fallback', () => {
  assert.match(app, /new TerminalCtor\(/);
  assert.match(app, /scrollback:\s*5000/);
  assert.match(app, /terminal\.write\(output\)/);
  assert.match(app, /fallback\.hidden = false/);
  assert.match(app, /guest-console-terminal/);
});

test('guest terminal propagates interactive input and resize through the existing binary protocol', () => {
  assert.match(app, /connection\.terminal\.onData\(data =>/);
  assert.match(app, /connection\.terminal\.onResize\(\(\{ cols, rows \}\)/);
  assert.match(app, /`1:\$\{Math\.max\(20, Math\.min\(240, cols\)\)\}:\$\{Math\.max\(5, Math\.min\(100, rows\)\)\}:`/);
  assert.match(app, /`0:\$\{payload\.length\}:\$\{value\}`/);
});

test('guest terminal cleans up the renderer and resize observer when closed', () => {
  assert.match(app, /connection\?\.resizeObserver\) connection\.resizeObserver\.disconnect\(\)/);
  assert.match(app, /connection\?\.terminal\) connection\.terminal\.dispose\(\)/);
  assert.match(readme, /basic command fallback remains available/i);
});
