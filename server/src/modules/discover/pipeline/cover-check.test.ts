import { describe, expect, it } from 'vitest';

import { GoogleCoverValidator } from '../../metadata-fetch/providers/google/google-cover-validator';

describe('DiscoverCoverCheck', () => {
  // DiscoverCoverCheck calls this private method, so an upstream rename must fail here and not in production.
  it('relies on a validator method that still exists', () => {
    expect(typeof (GoogleCoverValidator.prototype as unknown as { isUsable?: unknown }).isUsable).toBe('function');
  });
});
