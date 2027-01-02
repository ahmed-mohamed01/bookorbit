import { describe, expect, it, vi } from 'vitest';

import type { CriticSwitches } from './critic-site';
import { criticSettings, saveCriticSite } from './critic-settings';

function setup(searchUrl: string | null = 'http://search.test') {
  let saved: CriticSwitches = { kirkus: false, bookmarks: false, offReason: { kirkus: 'blocked' } };
  const pages = {
    switches: vi.fn(() => Promise.resolve(saved)),
    failingSince: vi.fn(() => Promise.resolve({ bookmarks: '2026-12-28T10:00:00.000Z' })),
    setSwitch: vi.fn((site: 'kirkus' | 'bookmarks', on: boolean) => {
      saved = { ...saved, [site]: on, offReason: {} };
      return Promise.resolve();
    }),
  };
  return { pages, webLists: { settings: () => Promise.resolve({ searchUrl }) } };
}

describe('critic settings', () => {
  it('gives the switches, why one is off, since when one fails, and whether a search server is set', async () => {
    const { pages, webLists } = setup();
    expect(await criticSettings(pages, webLists)).toEqual({
      kirkus: false,
      bookmarks: false,
      offReason: { kirkus: 'blocked' },
      failingSince: { bookmarks: '2026-12-28T10:00:00.000Z' },
      searchReady: true,
    });
    expect(await criticSettings(pages, setup(null).webLists)).toMatchObject({ searchReady: false });
  });

  it('saves one switch and gives the new state', async () => {
    const { pages, webLists } = setup();
    expect(await saveCriticSite(pages, webLists, { site: 'kirkus', enabled: true })).toEqual({
      kirkus: true,
      bookmarks: false,
      offReason: {},
      failingSince: { bookmarks: '2026-12-28T10:00:00.000Z' },
      searchReady: true,
    });
    expect(pages.setSwitch).toHaveBeenCalledExactlyOnceWith('kirkus', true);
  });
});
