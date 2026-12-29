import { describe, expect, it, vi } from 'vitest';

import type { CriticSwitches } from './critic-site';
import { criticSettings, saveCriticSite } from './critic-settings';

function setup(searchUrl: string | null = 'http://search.test') {
  let saved: CriticSwitches = { kirkus: false, bookmarks: false, offReason: { kirkus: 'blocked' } };
  const pages = {
    switches: vi.fn(() => Promise.resolve(saved)),
    setSwitch: vi.fn((site: 'kirkus' | 'bookmarks', on: boolean) => {
      saved = { ...saved, [site]: on, offReason: {} };
      return Promise.resolve();
    }),
  };
  return { pages, webLists: { settings: () => Promise.resolve({ searchUrl }) } };
}

describe('critic settings', () => {
  it('gives the switches, why one is off, and whether a search server is set', async () => {
    const { pages, webLists } = setup();
    expect(await criticSettings(pages, webLists)).toEqual({ kirkus: false, bookmarks: false, offReason: { kirkus: 'blocked' }, searchReady: true });
    expect(await criticSettings(pages, setup(null).webLists)).toMatchObject({ searchReady: false });
  });

  it('saves one switch and gives the new state', async () => {
    const { pages, webLists } = setup();
    expect(await saveCriticSite(pages, webLists, { site: 'kirkus', enabled: true })).toEqual({
      kirkus: true,
      bookmarks: false,
      offReason: {},
      searchReady: true,
    });
    expect(pages.setSwitch).toHaveBeenCalledExactlyOnceWith('kirkus', true);
  });
});
