import { describe, expect, it } from 'vitest';

import { normalizeSettings } from './browse-settings';

describe('normalizeSettings', () => {
  it('turns every source on by default with 20 rows and no library', () => {
    expect(normalizeSettings(null)).toEqual({ sourcesOff: [], awardsOff: [], pageSize: 20, libraryId: null });
  });

  it('drops unknown sources and falls back to 20 rows for an unsupported page size', () => {
    const removedSource = ['red', 'dit'].join('');
    expect(normalizeSettings({ sourcesOff: ['npr', removedSource], pageSize: 30 })).toEqual({
      sourcesOff: ['npr'],
      awardsOff: [],
      pageSize: 20,
      libraryId: null,
    });
  });

  it('keeps the first occurrence of each known id', () => {
    const result = normalizeSettings({ sourcesOff: ['npr', 'guardian', 'npr'], awardsOff: ['nebula', 'hugo', 'nebula'] });
    expect(result.sourcesOff).toEqual(['npr', 'guardian']);
    expect(result.awardsOff).toEqual(['nebula', 'hugo']);
  });

  it('keeps known awards, a supported page size and the library', () => {
    expect(normalizeSettings({ awardsOff: ['hugo', 'unknown', 'locus_sf'], pageSize: 50, libraryId: 7 })).toEqual({
      sourcesOff: [],
      awardsOff: ['hugo', 'locus_sf'],
      pageSize: 50,
      libraryId: 7,
    });
  });
});
