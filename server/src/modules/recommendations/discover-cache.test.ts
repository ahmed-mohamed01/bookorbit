import { describe, expect, it } from 'vitest';

import { cacheTtlMs } from './discover-cache';
import { DISCOVER_EMPTY_CACHE_TTL_MS, DISCOVER_READER_TITLE_TTL_MS } from './discover.constants';

describe('Goodreads list cache TTL', () => {
  it.each(['goodreads-lists', 'goodreads-list'] as const)('expires an empty %s answer sooner than a populated one', (kind) => {
    expect(cacheTtlMs(kind, [])).toBe(DISCOVER_EMPTY_CACHE_TTL_MS);
    expect(cacheTtlMs(kind, [{ id: '123' }])).toBe(DISCOVER_READER_TITLE_TTL_MS);
  });
});
