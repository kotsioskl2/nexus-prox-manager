import { describe, expect, it } from 'vitest';
import { formatCpuModel, formatDateTime, formatPercent, isStorageAvailable, withGaps } from '../lib/format';

const MINUTE = 60_000;
const at = (...minutes: number[]) => minutes.map((m) => ({ time: m * MINUTE, cpu: 5 }));

describe('formatDateTime', () => {
  it('names the year only when it is not this year', () => {
    const thisYear = new Date().getFullYear();
    expect(formatDateTime(new Date(thisYear, 0, 2, 3, 4).toISOString())).not.toContain(String(thisYear));
    expect(formatDateTime(new Date(thisYear - 1, 11, 30, 22, 0).getTime() / 1000)).toContain(String(thisYear - 1));
  });
});

describe('CPU texts', () => {
  it.each([[0, '0%'], [0.02, '<0.1%'], [0.31, '0.3%'], [2.94, '2.9%'], [9.97, '10%'], [44.4, '44%'], [100, '100%']])('writes %s as %s', (value, text) => {
    expect(formatPercent(value)).toBe(text);
  });

  it.each([
    ['Intel(R) Core(TM) i7-6700 CPU @ 3.40GHz', 'Intel Core i7-6700 @ 3.40GHz'],
    ['AMD Ryzen 5 5600G with Radeon Graphics', 'AMD Ryzen 5 5600G with Radeon Graphics'],
    ['unknown', ''],
    [undefined, ''],
  ])('shortens the processor name %s', (model, text) => {
    expect(formatCpuModel(model)).toBe(text);
  });
});

describe('isStorageAvailable', () => {
  it('goes by the status, because Proxmox has no size for an iSCSI target', () => {
    expect(isStorageAvailable({ status: 'available', maxdisk: 0 })).toBe(true);
    expect(isStorageAvailable({ status: 'unknown', maxdisk: 100 })).toBe(false);
    expect(isStorageAvailable({ maxdisk: 100 })).toBe(true);
    expect(isStorageAvailable({ maxdisk: 0 })).toBe(false);
  });
});

describe('withGaps', () => {
  const breaks = (...minutes: number[]) => withGaps(at(...minutes)).filter((p) => !('cpu' in p)).map((p) => p.time / MINUTE);

  it('breaks the line where a server was off', () => {
    expect(withGaps(at(0, 1, 2, 3, 63, 64, 65, 66)).map((p) => p.time / MINUTE)).toEqual([0, 1, 2, 3, 33, 63, 64, 65, 66]);
    expect(breaks(0, 1, 2, 3, 63, 64, 65, 66)).toEqual([33]);
  });

  it('sees both outages around a single reading', () => {
    expect(breaks(0, 1, 2, 3, 13, 33, 34, 35, 36)).toEqual([8, 23]);
  });

  it('keeps the coarse history from before a Proxmox 9 upgrade, and still finds an outage on either side', () => {
    const old = [0, 720, 1440, 2160, 2880, 3600];
    const recent = [3630, 3660, 3690, 3720, 3750];
    expect(breaks(...old, ...recent)).toEqual([]);
    expect(breaks(0, 720, 1440, 2160, 5040, 5760, 6480, 6510, 6540, 6570, 6600, 6900, 6930, 6960)).toEqual([3600, 6750]);
  });

  it('leaves a history with one late or missing reading alone', () => {
    const samples = at(0, 1, 2, 4, 5, 6.4, 7);
    expect(withGaps(samples)).toEqual(samples);
  });

  it('copes with short histories', () => {
    expect(withGaps([])).toEqual([]);
    expect(withGaps(at(3))).toEqual(at(3));
  });
});
