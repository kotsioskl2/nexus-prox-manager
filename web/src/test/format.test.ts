import { describe, expect, it } from 'vitest';
import { formatDateTime, withGaps } from '../lib/format';

const MINUTE = 60_000;
const at = (...minutes: number[]) => minutes.map((m) => ({ time: m * MINUTE, cpu: 5 }));

describe('formatDateTime', () => {
  it('names the year only when it is not this year', () => {
    const thisYear = new Date().getFullYear();
    expect(formatDateTime(new Date(thisYear, 0, 2, 3, 4).toISOString())).not.toContain(String(thisYear));
    expect(formatDateTime(new Date(thisYear - 1, 11, 30, 22, 0).getTime() / 1000)).toContain(String(thisYear - 1));
  });
});

describe('withGaps', () => {
  it('adds empty points for the time a server was off, spaced like the real ones', () => {
    const points = withGaps(at(0, 1, 2, 3, 63, 64, 65, 66));
    expect(points).toHaveLength(67);
    expect(points.map((p) => p.time / MINUTE)).toEqual(Array.from({ length: 67 }, (_, i) => i));
    expect(points.filter((p) => 'cpu' in p)).toHaveLength(8);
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
