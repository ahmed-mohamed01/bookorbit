import { describe, expect, it } from 'vitest';

import { fitCurve, laneRating, MIN_CALIBRATION_BOOKS, tasteRatingParts, tasteRatingScale, type CalibrationPoint } from './taste-rating';

const point = (rating: number, verdict: number): CalibrationPoint => ({ rating, verdict, weight: 1 });

describe('fitCurve', () => {
  it('never falls as the site rating rises', () => {
    const curve = fitCurve([point(3.8, -0.5), point(4.0, 0.6), point(4.1, 0.2), point(4.4, 1)]);
    const values = [3.8, 3.95, 4.05, 4.1, 4.3, 4.4].map(curve);
    for (let at = 1; at < values.length; at++) expect(values[at]).toBeGreaterThanOrEqual(values[at - 1]);
    expect(curve(3)).toBeCloseTo(-0.5);
    expect(curve(5)).toBeCloseTo(1);
  });
});

describe('tasteRatingScale', () => {
  // A reader who loves what Hardcover rates 4.3 and up and drops what sits near 4.0.
  const points = Array.from({ length: 20 }, (_, at) => (at < 10 ? point(3.9 + at * 0.02, -0.5) : point(4.3 + (at - 10) * 0.02, 1)));

  it("puts a rating on the reader's own scale", () => {
    const scale = tasteRatingScale(points)!;
    expect(scale(4.0)).toBeLessThan(0.2);
    expect(scale(4.45)).toBeGreaterThan(0.8);
  });

  it("waits for enough of the reader's books", () => {
    expect(tasteRatingScale(points.slice(0, MIN_CALIBRATION_BOOKS - 1))).toBeUndefined();
  });
});

describe('tasteRatingParts', () => {
  it('draws thinly rated picks toward the typical part and leaves unknown ones for the Audible stars', () => {
    const [thin, full, low, , unknown] = tasteRatingParts([
      { part: 1, count: 10 },
      { part: 1, count: 10_000 },
      { part: 0, count: 10_000 },
      { part: 0, count: 10_000 },
      undefined,
    ])!;
    expect(full).toBeGreaterThan(0.95);
    expect(low).toBeLessThan(0.05);
    expect(thin).toBeLessThan(full!);
    expect(thin).toBeGreaterThan(0.5);
    expect(unknown).toBeUndefined();
  });
});

describe('laneRating', () => {
  it("reads a rating against the reader's books nearest it", () => {
    const litrpg = [4.0, 4.1, 3.9, 4.0, 4.2, 3.8, 4.0, 4.1, 3.9, 4.0];
    expect(laneRating(3.9, litrpg, 4.3)).toBeCloseTo(4.2);
    expect(laneRating(3.9, litrpg.slice(0, 4), 4.3)).toBe(3.9);
  });
});
