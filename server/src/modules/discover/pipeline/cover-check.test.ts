import { randomBytes } from 'node:crypto';

import sharp from 'sharp';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { GoogleCoverValidator } from '../../metadata-fetch/providers/google/google-cover-validator';
import { DiscoverCoverCheck } from './cover-check';

const GOOGLE = 'https://books.google.com/books/content?id=abc&printsec=frontcover&img=1&zoom=1';

/** Serves [image] for every request, HEAD included, as Google does for a front cover. */
function serve(image: Buffer, type: string) {
  vi.stubGlobal(
    'fetch',
    vi.fn((_url: string, init?: RequestInit) =>
      Promise.resolve(
        new Response(init?.method === 'HEAD' ? null : new Uint8Array(image), {
          status: 200,
          headers: { 'content-type': type, 'content-length': String(image.length) },
        }),
      ),
    ),
  );
}

const plain = (width: number, height: number, background: { r: number; g: number; b: number }) =>
  sharp({ create: { width, height, channels: 3, background } });

describe('DiscoverCoverCheck', () => {
  afterEach(() => vi.unstubAllGlobals());

  // DiscoverCoverCheck calls this private method, so an upstream rename must fail here and not in production.
  it('relies on a validator method that still exists', () => {
    expect(typeof (GoogleCoverValidator.prototype as unknown as { isUsable?: unknown }).isUsable).toBe('function');
  });

  it('judges a full-size Google scan instead of putting it off', async () => {
    serve(await plain(1744, 2700, { r: 40, g: 60, b: 120 }).jpeg().toBuffer(), 'image/jpeg');
    expect(await new DiscoverCoverCheck().verdict(GOOGLE)).toBe('real');
  });

  it('finds a text page in a full-size PNG scan over a megabyte', async () => {
    // A pale, grainy scan of a page: it compresses about as badly as a real one.
    const width = 1200;
    const height = 1800;
    const grain = randomBytes(width * height * 3).map((byte) => 220 + (byte % 31));
    const page = await sharp(grain, { raw: { width, height, channels: 3 } })
      .png()
      .toBuffer();
    expect(page.length).toBeGreaterThan(1024 * 1024);
    serve(page, 'image/png');
    expect(await new DiscoverCoverCheck().verdict(GOOGLE)).toBe('placeholder');
  });
});
