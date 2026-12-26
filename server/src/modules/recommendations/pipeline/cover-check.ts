import { Injectable } from '@nestjs/common';
import sharp from 'sharp';

import { ensureSafeUrl } from '../../../common/utils/ssrf.utils';
import { GoogleCoverValidator } from '../../metadata-fetch/providers/google/google-cover-validator';
import { looksLikeTextPage } from './text-page-cover';

const RETRY_MS = 24 * 60 * 60_000;
const FETCH_TIMEOUT_MS = 4_000;
// Google's front covers are full-size scans, often near 1750 x 2700 and up to a few MB as PNG: a
// tighter cap reads every one as indefinite, so none is ever judged.
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_IMAGE_PIXELS = 30_000_000;
const THUMB_SIZE = 64;
/** Narrower than this, a cover is a thumbnail that blurs at card size. */
export const MIN_COVER_WIDTH = 300;

async function readBounded(body: ReadableStream<Uint8Array>): Promise<Buffer | null> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_IMAGE_BYTES) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

/** The URLs the Google validator knows how to judge; saved before it ran in Discover, they may be the "image not available" picture. */
export function isGoogleBooksCover(url: string | null | undefined): url is string {
  if (!url) return false;
  try {
    const { protocol, hostname, pathname } = new URL(url);
    return protocol === 'https:' && hostname === 'books.google.com' && pathname === '/books/content';
  } catch {
    return false;
  }
}

/** Saved details carry this marker once their cover has been judged, so each is judged once. */
export interface CoverCheckState {
  /** 3 once judged with the size check too. `true` and 2 were judged with fewer checks and are judged again. */
  coverChecked?: true | 2 | 3;
  /** When an indefinite check may be tried again. Never sent. */
  coverRetryAt?: string;
  /** Set once a book saved without a cover has been looked up again, so that happens once. */
  coverSought?: true;
  /** Covers judged placeholders for this book, so none comes back from another entry or a new lookup. */
  rejectedCovers?: string[];
}

export function withRejectedCover({ rejectedCovers = [] }: CoverCheckState, coverUrl: string): string[] {
  return [...new Set([...rejectedCovers, coverUrl])];
}

/**
 * A saved book with no cover, or only Google's, that has not been looked up since every provider was asked:
 * Google's covers come last, so another provider's may replace one saved before.
 */
export function needsCoverSearch(
  coverUrl: string | null | undefined,
  { coverSought, retryAt }: CoverCheckState & { retryAt?: string | null },
  now: number,
): boolean {
  // A book with its own retry time waits for it, so a lookup that was partial does not come back at once.
  return (!coverUrl || isGoogleBooksCover(coverUrl)) && !coverSought && (!retryAt || Date.parse(retryAt) <= now);
}

export function coverJudged({ coverChecked }: CoverCheckState): boolean {
  return coverChecked === 3;
}

export function needsCoverCheck(coverUrl: string | null | undefined, state: CoverCheckState, now: number): boolean {
  const { coverRetryAt } = state;
  return !coverJudged(state) && !!coverUrl && (!coverRetryAt || Date.parse(coverRetryAt) <= now);
}

/** When the next check of a still-unchecked cover is due, or null when none is. */
export function nextCoverCheck(coverUrl: string | null | undefined, state: CoverCheckState, now: Date): string | null {
  const { coverRetryAt } = state;
  return !coverJudged(state) && coverUrl ? (coverRetryAt ?? now.toISOString()) : null;
}

/** Whether a lookup that ended with [coverUrl] asked every provider for a cover and need not ask again. */
export function coverSearched(coverUrl: string | null | undefined): boolean {
  return !coverUrl || isGoogleBooksCover(coverUrl);
}

export type CoverVerdict = 'real' | 'placeholder' | 'unknown';

export function retryCoverCheckAt(now: number): string {
  return new Date(now + RETRY_MS).toISOString();
}

@Injectable()
export class DiscoverCoverCheck {
  private readonly validator = new GoogleCoverValidator();

  /**
   * Whether the cover is a real picture, wide enough to show sharp on a card. A thumbnail counts as a
   * placeholder, so another provider's cover is used. An indefinite answer is "unknown", never "placeholder".
   */
  async verdict(url: string): Promise<CoverVerdict> {
    const google = isGoogleBooksCover(url);
    if (google) {
      // The validator's public method cannot tell an indefinite answer from a usable one.
      const usable = await (this.validator as unknown as { isUsable(url: string): Promise<boolean | null> }).isUsable(url);
      if (usable === null) return 'unknown';
      if (!usable) return 'placeholder';
    }
    const image = await this.inspect(url, google);
    if (!image) return 'unknown';
    return image.width < MIN_COVER_WIDTH || image.textPage ? 'placeholder' : 'real';
  }

  private async inspect(url: string, google: boolean): Promise<{ width: number; textPage: boolean } | null> {
    try {
      // Provider and list covers come from outside, so none may point the server at a private address.
      if (!google && (await ensureSafeUrl(url)).protocol !== 'https:') return null;
      const response = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      if (!response.ok || !response.body) return null;
      const bytes = await readBounded(response.body);
      if (!bytes) return null;
      const image = sharp(bytes, { limitInputPixels: MAX_IMAGE_PIXELS, failOn: 'error' });
      const { width } = await image.metadata();
      if (!width) return null;
      if (!google) return { width, textPage: false };
      // Google sometimes gives a scan of a text page when it has no cover.
      const { data, info } = await image
        .resize(THUMB_SIZE, THUMB_SIZE, { fit: 'inside' })
        .flatten({ background: '#ffffff' })
        .toColourspace('srgb')
        .raw()
        .toBuffer({ resolveWithObject: true });
      return { width, textPage: looksLikeTextPage(data, info.channels) };
    } catch {
      return null;
    }
  }
}
