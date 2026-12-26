import { describe, expect, it } from 'vitest';

import { looksLikeTextPage } from './text-page-cover';

const SIZE = 64 * 64;

function image(pixel: (index: number) => [number, number, number], channels = 3): Uint8Array {
  const out = new Uint8Array(SIZE * channels);
  for (let i = 0; i < SIZE; i++) {
    const [r, g, b] = pixel(i);
    if (channels === 1) out[i] = r;
    else out.set([r, g, b], i * channels);
  }
  return out;
}

describe('looksLikeTextPage', () => {
  it('rejects a white page with a little text', () => {
    const page = image((i) => (i % 17 === 0 ? [40, 40, 40] : [250, 250, 248]));
    expect(looksLikeTextPage(page, 3)).toBe(true);
  });

  it('rejects an aged grey-cream scan, in grey too', () => {
    expect(
      looksLikeTextPage(
        image(() => [225, 215, 195]),
        3,
      ),
    ).toBe(true);
    expect(
      looksLikeTextPage(
        image(() => [200, 0, 0], 1),
        1,
      ),
    ).toBe(true);
  });

  it('keeps a colourful cover', () => {
    expect(
      looksLikeTextPage(
        image((i) => (i % 2 ? [200, 30, 40] : [30, 90, 200])),
        3,
      ),
    ).toBe(false);
  });

  it('keeps a mostly dark cover', () => {
    expect(
      looksLikeTextPage(
        image((i) => (i % 10 === 0 ? [240, 240, 240] : [15, 15, 25])),
        3,
      ),
    ).toBe(false);
  });

  it('keeps a pale cover that is tinted', () => {
    expect(
      looksLikeTextPage(
        image(() => [250, 200, 200]),
        3,
      ),
    ).toBe(false);
  });

  it('ignores an empty or unsupported buffer', () => {
    expect(looksLikeTextPage(new Uint8Array(), 3)).toBe(false);
    expect(looksLikeTextPage(new Uint8Array(8), 2)).toBe(false);
  });
});
