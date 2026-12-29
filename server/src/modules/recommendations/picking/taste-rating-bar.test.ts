import { describe, expect, it } from 'vitest';

import { isLoved } from './taste-placing';
import { tasteRatingBars } from './taste-rating-bar';
import { offered, ownWork, savedTaste } from './testing';

describe('the listener rating bar for a taste', () => {
  const taste = savedTaste('small', ['Glass', 'Smoke'], { also: [ownWork('Rain'), ownWork('Sand'), ownWork('Frost')] });
  const rated = (title: string, rating: number, ratingCount: number) => offered(title, { rating, ratingCount });

  it('uses the observed lower quartile of counts and median of stars, including other members', () => {
    const [bar] = tasteRatingBars(
      [taste],
      [
        rated('Rain', 4.5, 800),
        rated('Glass', 4.1, 200),
        rated('Smoke', 4.7, 1_000),
        rated('Sand', 4.9, 6_000),
        rated('Frost', 4.2, 6_500),
        rated('Other', 5, 50_000),
      ],
    );
    expect(bar).toEqual({ rating: 4.5, ratingCount: 800 });
    expect(isLoved({ title: rated('Tin', 4.5, 800) }, bar)).toBe(true);
    expect(isLoved({ title: rated('Tin', 4.4, 800) }, bar)).toBe(false);
    expect(isLoved({ title: rated('Tin', 4.5, 799) }, bar)).toBe(false);
  });

  it('keeps the minimum count and stars for small tastes', () => {
    const [bar] = tasteRatingBars([taste], [rated('Glass', 4.1, 100), rated('Smoke', 4.2, 200), rated('Rain', 4.4, 300)]);
    expect(bar).toEqual({ rating: 4.3, ratingCount: 500 });
  });

  it('caps the popular taste count and still accepts the old bar', () => {
    const [bar] = tasteRatingBars([taste], [rated('Glass', 4.8, 10_000), rated('Smoke', 4.9, 20_000), rated('Rain', 5, 30_000)]);
    expect(bar).toEqual({ rating: 4.9, ratingCount: 5_000 });
    expect(isLoved({ title: rated('Tin', 4.3, 5_000) }, bar)).toBe(true);
    expect(isLoved({ title: rated('Tin', 4.9, 4_999) }, bar)).toBe(false);
  });

  it('uses only the old bar with too few known member ratings', () => {
    const [bar] = tasteRatingBars(
      [taste],
      [rated('Glass', 4.8, 500), rated('Glass', 4.9, 600), rated('Rain', 4.9, 700), rated('Sand', 4.9, 0), offered('Frost', { rating: null })],
    );
    expect(bar).toBeUndefined();
    expect(isLoved({ title: rated('Tin', 4.8, 600) }, bar)).toBe(false);
    expect(isLoved({ title: rated('Tin', 4.3, 5_000) }, bar)).toBe(true);
  });
});
