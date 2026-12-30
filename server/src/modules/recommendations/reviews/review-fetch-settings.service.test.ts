import { BadRequestException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';

import { ReviewFetchSettingsService } from './review-fetch-settings.service';

const defaults = { goodreadsReviews: false, redditReadsPerMonth: null, redditBooksPerDay: 25 };

function setup(row?: unknown) {
  const get = vi.fn().mockResolvedValue(row);
  const set = vi.fn().mockResolvedValue(undefined);
  return { get, set, settings: new ReviewFetchSettingsService({ get, set } as never) };
}

describe('ReviewFetchSettingsService', () => {
  it('has defaults on a new install and reads from the review-fetching row', async () => {
    const { settings, get } = setup();
    expect(await settings.read()).toEqual(defaults);
    expect(get).toHaveBeenCalledWith('feel', 'settings', 'review-fetching');
  });

  it('defaults damaged fields independently and preserves a saved zero', async () => {
    const { settings } = setup({ goodreadsReviews: 'true', redditReadsPerMonth: 0, redditBooksPerDay: 501 });
    expect(await settings.read()).toEqual({ ...defaults, redditReadsPerMonth: 0 });
    expect(await setup('broken row').settings.read()).toEqual(defaults);
  });

  it('defaults the unattended fill to off for settings saved without the switch', async () => {
    const { settings } = setup({ redditReadsPerMonth: 100, redditBooksPerDay: 5 });
    expect(await settings.read()).toEqual({ goodreadsReviews: false, redditReadsPerMonth: 100, redditBooksPerDay: 5 });
    expect(await setup({ goodreadsReviews: true }).settings.read()).toEqual({ ...defaults, goodreadsReviews: true });
  });

  it('accepts inclusive boundaries and clears the monthly override without losing other fields', async () => {
    const { settings, set } = setup({ goodreadsReviews: false, redditReadsPerMonth: 100, redditBooksPerDay: 500 });
    const next = { goodreadsReviews: false, redditReadsPerMonth: null, redditBooksPerDay: 500 };
    expect(await settings.set({ redditReadsPerMonth: null })).toEqual(next);
    expect(set).toHaveBeenCalledWith('feel', 'settings', 'review-fetching', next);
    const upper = { goodreadsReviews: true, redditReadsPerMonth: 2_147_483_647, redditBooksPerDay: 0 };
    expect(await settings.set(upper)).toEqual(upper);
  });

  it.each([
    { goodreadsReviews: 'false' },
    { goodreadsReviews: null },
    { redditReadsPerMonth: -1 },
    { redditReadsPerMonth: 2_147_483_648 },
    { redditBooksPerDay: 1.5 },
    { redditBooksPerDay: -1 },
    { redditBooksPerDay: 501 },
  ])('rejects an out-of-range change %j', async (change) => {
    const { settings, set } = setup();
    await expect(settings.set(change as never)).rejects.toThrow(BadRequestException);
    expect(set).not.toHaveBeenCalled();
  });

  it('propagates a failed read and leaves the saved row alone', async () => {
    const { settings, get, set } = setup();
    get.mockRejectedValue(new Error('store unavailable'));
    await expect(settings.read()).rejects.toThrow('store unavailable');
    await expect(settings.set({ redditBooksPerDay: 0 })).rejects.toThrow('store unavailable');
    expect(set).not.toHaveBeenCalled();
  });
});
