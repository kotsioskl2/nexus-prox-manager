import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';

const bundled = JSON.parse(fs.readFileSync(new URL('../data/eac-tariff.json', import.meta.url), 'utf8'));

test('the newest electricity rates win, also when GitHub is unreachable or behind', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nexus-tariff-'));
  const published = path.join(dir, 'published.json'); // no file = GitHub unreachable
  const fakeGitHub = `import fs from 'node:fs'; globalThis.fetch = async () => new Response(fs.readFileSync(${JSON.stringify(published)}));`;
  const child = spawn(process.execPath, [`--import=data:text/javascript,${encodeURIComponent(fakeGitHub)}`, 'src/server.js'], {
    env: { ...process.env, APP_MODE: 'demo', PORT: '18193', HOST: '127.0.0.1', NEXUS_DATA_DIR: dir },
    stdio: 'ignore',
  });
  t.after(async () => {
    child.kill();
    if (child.exitCode === null) await once(child, 'exit');
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const rates = async publishedMonth => {
    if (publishedMonth) fs.writeFileSync(published, JSON.stringify({ ...bundled, effectiveMonth: publishedMonth }));
    else fs.rmSync(published, { force: true });
    const { online, source, tariff } = await (await fetch('http://127.0.0.1:18193/api/power/eac-rate?refresh=1')).json();
    return [online, source, tariff.effectiveMonth];
  };
  for (let i = 0; ; i++) {
    try { await fetch('http://127.0.0.1:18193/api/health'); break; }
    catch (error) { if (i === 50) throw error; await delay(100); }
  }
  assert.deepEqual(await rates(null), [false, 'bundled', bundled.effectiveMonth]);
  assert.deepEqual(await rates('2020-01'), [true, 'bundled', bundled.effectiveMonth]);
  assert.deepEqual(await rates('2099-01'), [true, 'remote', '2099-01']);
  assert.deepEqual(await rates(null), [false, 'remote', '2099-01'], 'the last download is kept');
});
