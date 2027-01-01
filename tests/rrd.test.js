import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeNodeRrd, normalizeStorageRrd } from '../src/proxmox.js';

const GIB = 1024 ** 3;

test('RRD normalization converts node CPU fractions and memused/memtotal to percentages', () => {
  const nodeRow = { maxcpu: 8, iowait: 0.002, loadavg: 0.41, memtotal: 16 * GIB, swaptotal: 8 * GIB, swapused: 0, roottotal: 94 * GIB, rootused: 9 * GIB, netin: 100, netout: 50 };
  const result = normalizeNodeRrd([
    { ...nodeRow, time: 1798631000, cpu: 0.25, memused: 8 * GIB },
    { ...nodeRow, time: 1798631060, cpu: 0.0075, memused: 12 * GIB },
  ]);
  assert.equal(result.length, 2);
  assert.equal(result[0].cpuPercent, 25);
  assert.equal(result[0].memoryPercent, 50);
  assert.equal(result[1].cpuPercent, 0.75);
  assert.equal(result[1].memoryPercent, 75);
  assert.equal(result[0].networkIn, 100);
});

test('RRD normalization reads the mem/maxmem fields of guests', () => {
  const [sample] = normalizeNodeRrd([{ time: 1798631000, cpu: 0.5, maxcpu: 2, mem: 1 * GIB, maxmem: 4 * GIB, disk: 0, maxdisk: 32 * GIB, netin: 10, netout: 5, diskread: 0, diskwrite: 0 }]);
  assert.equal(sample.cpuPercent, 50);
  assert.equal(sample.memoryPercent, 25);
});

test('RRD normalization drops invalid timestamps and unusable rows', () => {
  const result = normalizeNodeRrd([
    { time: 'not-a-time', cpu: 0.2, mem: 4, maxmem: 8 },
    { time: 1798631000, cpu: null, mem: null, maxmem: 0 },
    { time: 1798631060, cpu: 0.1, mem: 1, maxmem: 4 },
  ]);
  assert.equal(result.length, 1);
  assert.equal(result[0].memoryPercent, 25);
});

test('RRD normalization clamps a busy guest just above one full CPU to 100 %', () => {
  const [sample] = normalizeNodeRrd([{ time: 1798631000, cpu: 1.04, mem: 12, maxmem: 8 }]);
  assert.equal(sample.cpuPercent, 100);
  assert.equal(sample.memoryPercent, 100);
});


test('storage RRD normalization converts byte capacity and clamps used values', () => {
  const result = normalizeStorageRrd([
    { time: 1798631000, total: 1000, used: 250 },
    { time: 1798631060, size: 2000, used: 2500 },
    { time: 1798631120, total: 1000, used: 500 },
  ]);
  assert.equal(result.length, 3);
  assert.equal(result[0].usagePercent, 25);
  assert.equal(result[0].free, 750);
  assert.equal(result[1].used, 2000);
  assert.equal(result[1].usagePercent, 100);
  assert.equal(result[2].usagePercent, 50);
});

test('storage RRD normalization drops incomplete and invalid samples', () => {
  const result = normalizeStorageRrd([
    { time: 'invalid', total: 100, used: 20 },
    { time: 1798631000, total: 0, used: 20 },
    { time: 1798631060, total: 100, used: null },
    { time: 1798631120, total: 100, used: 50 },
  ]);
  assert.equal(result.length, 1);
  assert.equal(result[0].usagePercent, 50);
});
