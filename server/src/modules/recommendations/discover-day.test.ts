import { describe, expect, it } from 'vitest';

import { discoverDay } from './discover-day';

describe('discoverDay', () => {
  it("follows the server's local calendar day, not UTC", () => {
    expect(discoverDay(new Date(2026, 11, 20, 23, 30))).toBe('2026-12-20');
    expect(discoverDay(new Date(2026, 11, 21, 0, 15))).toBe('2026-12-21');
    expect(discoverDay(new Date(2026, 0, 5, 12))).toBe('2026-01-05');
  });
});
