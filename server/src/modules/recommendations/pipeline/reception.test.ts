import { describe, expect, it } from 'vitest';

import { criticPart, receptionPart, settled, shareParts, type ReceptionRow } from './reception';

const row = (readersPositive: number | null, count = 1000, lane: ReceptionRow['lane'] = 'fantasy'): ReceptionRow => ({
  lane,
  count,
  sentiment: { readersPositive, critics: null },
});

describe('reception', () => {
  it('draws a value toward the typical one until enough people gave it', () => {
    expect(settled(100, 0, 80, 200)).toBe(80);
    expect(settled(100, 200, 80, 200)).toBe(90);
  });

  it('reads the Audible positive share against what is typical in its lane', () => {
    const rows = [row(80), row(80), row(80), row(80), row(80), row(89), row(71), row(null)];
    const [typical, , , , , good, poor, unknown] = shareParts(rows);
    expect(typical).toBeCloseTo(0.5);
    expect(good).toBeGreaterThan(0.85);
    expect(poor).toBeLessThan(0.15);
    expect(unknown).toBeUndefined();
  });

  it('trusts a share from few ratings less', () => {
    const lane = [row(80), row(80), row(80), row(80), row(80)];
    const [many] = shareParts([row(90, 2000), ...lane]);
    const [few] = shareParts([row(90, 20), ...lane]);
    expect(few!).toBeLessThan(many!);
    expect(few!).toBeGreaterThan(0.5);
  });

  it('averages the rating and the share, or takes the rating alone', () => {
    expect(receptionPart(0.6, 1)).toBeCloseTo(0.8);
    expect(receptionPart(0.6, undefined)).toBe(0.6);
  });

  it('counts critic tone halfway to neutral, and no review as neutral', () => {
    expect(criticPart('positive')).toBe(0.75);
    expect(criticPart('negative')).toBe(0.25);
    expect(criticPart(null)).toBe(0.5);
  });
});
