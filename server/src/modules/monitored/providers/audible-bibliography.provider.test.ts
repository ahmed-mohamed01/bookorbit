import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ProviderConfigurations } from '@bookorbit/types';
import { AudibleBibliographyProvider, mapAudibleObservations } from './audible-bibliography.provider';

vi.mock('../../metadata-fetch/providers/provider-utils', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../metadata-fetch/providers/provider-utils')>()),
  sleep: vi.fn(() => Promise.resolve()),
}));

const AUTHOR = 'Brandon Sanderson';

function product(index: number): Record<string, unknown> {
  return { asin: `ASIN${index}`, title: `Book ${index}`, authors: [{ name: AUTHOR }] };
}

function providerConfig(): ProviderConfigurations {
  return { audible: { enabled: true, domain: 'com' } } as ProviderConfigurations;
}

/** One fetch stub serving `total` products in pages of 50, recording the pages it was asked for. */
function stubCatalog(total: number, reportedTotal: number | null = total): { pages: number[] } {
  const pages: number[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url: string) => {
      const page = Number(new URL(url).searchParams.get('page'));
      pages.push(page);
      const slice = Array.from({ length: Math.max(0, Math.min(50, total - page * 50)) }, (_, offset) => product(page * 50 + offset));
      return Promise.resolve({
        ok: true,
        status: 200,
        headers: new Headers(),
        body: new Response(JSON.stringify(reportedTotal == null ? { products: slice } : { products: slice, total_results: reportedTotal })).body,
      } as unknown as Response);
    }),
  );
  return { pages };
}

describe('AudibleBibliographyProvider pagination', () => {
  let provider: AudibleBibliographyProvider;

  beforeEach(() => {
    vi.unstubAllGlobals();
    provider = new AudibleBibliographyProvider();
  });

  it('pages past the old three-page cap up to the provider-reported total', async () => {
    const catalog = stubCatalog(201);
    const author = await provider.resolveAuthor(AUTHOR, providerConfig());

    expect(author?.bookCount).toBe(201);
    expect(catalog.pages).toEqual([0, 1, 2, 3, 4]);
  });

  it('stops on the empty page after an exact multiple of the page size', async () => {
    const catalog = stubCatalog(100);
    const author = await provider.resolveAuthor(AUTHOR, providerConfig());

    expect(author?.bookCount).toBe(100);
    expect(catalog.pages).toEqual([0, 1, 2]);
  });

  it('keeps paging past an understated total_results rather than truncating the catalog', async () => {
    const catalog = stubCatalog(201, 60);
    const author = await provider.resolveAuthor(AUTHOR, providerConfig());

    expect(author?.bookCount).toBe(201);
    expect(catalog.pages).toEqual([0, 1, 2, 3, 4]);
  });

  it('stops on a short page when the provider reports no total', async () => {
    const catalog = stubCatalog(70, null);
    const author = await provider.resolveAuthor(AUTHOR, providerConfig());

    expect(author?.bookCount).toBe(70);
    expect(catalog.pages).toEqual([0, 1]);
  });

  it('caps at ten pages and warns when the author has more than the cap holds', async () => {
    const catalog = stubCatalog(900);
    const warn = vi.spyOn(provider['logger'], 'warn').mockImplementation(() => {});
    const author = await provider.resolveAuthor(AUTHOR, providerConfig());

    expect(author?.bookCount).toBe(500);
    expect(catalog.pages).toHaveLength(10);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('capped=true'));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('fetched=500 total=900'));
  });
});

describe('mapAudibleObservations', () => {
  it('rejects invalid release dates and uses the upstream summary and cover precedence', () => {
    const [observation] = mapAudibleObservations([
      {
        asin: 'ASIN1',
        title: 'Book',
        release_date: '0000-00-00',
        publisher_summary: '<p>Publisher</p>',
        merchandising_summary: '<p>Merchandising</p>',
        product_images: { 500: 'small', 1024: 'large' },
      },
    ]);

    expect(observation).toMatchObject({ releaseDate: null, releaseYear: null, description: 'Publisher', cover: 'large' });
  });

  it('records every unique series membership with normalized indices', () => {
    const [observation] = mapAudibleObservations([
      {
        asin: 'ASIN1',
        title: 'Book',
        series: [
          { title: 'First', sequence: ' 2.5 ' },
          { title: 'Second', sequence: 'volume 3' },
          { title: 'first', sequence: '9' },
        ],
      },
    ]);

    expect(observation).toMatchObject({
      seriesName: 'First',
      seriesIndex: '2.5',
      seriesMemberships: [
        { name: 'First', index: '2.5' },
        { name: 'Second', index: null },
      ],
    });
  });
});

describe('mapAudibleObservations Audible Originals', () => {
  it('marks an Original by its program participation or its OR_ORIG_ sku', () => {
    const [byProgram, bySku] = mapAudibleObservations([
      { asin: 'B0EXOPLAN1', title: 'Exoplanet', program_participation: 'Audible Original', format_type: 'original_recording' },
      { asin: 'B0EXTENT01', title: 'The Infinite Extent', sku: 'OR_ORIG_002347' },
    ]);

    expect(byProgram?.audioProgram).toBe('audible_original');
    expect(bySku?.audioProgram).toBe('audible_original');
  });

  it('does not take an original recording or a publisher audiobook for an Original', () => {
    const [lecture, lastRide] = mapAudibleObservations([
      { asin: 'B0LECTURE1', title: 'The Search for Exoplanets', sku: 'BK_TCCO_000418', format_type: 'original_recording' },
      { asin: 'B0LASTRIDE', title: 'Last Ride', sku: 'BK_PODM_012345', format_type: 'unabridged' },
    ]);

    expect(lecture).not.toHaveProperty('audioProgram');
    expect(lastRide).not.toHaveProperty('audioProgram');
  });
});

describe('mapAudibleObservations ratings', () => {
  it('keeps the overall average and rating count', () => {
    const [mapped] = mapAudibleObservations([
      { ...product(1), rating: { overall_distribution: { display_average_rating: '4.6', average_rating: 4.63, num_ratings: 8123 } } },
    ]);

    expect(mapped.rating).toEqual({ average: 4.63, count: 8123 });
  });

  it('falls back to the display average and tolerates a missing count', () => {
    const [mapped] = mapAudibleObservations([{ ...product(2), rating: { overall_distribution: { display_average_rating: '4.1' } } }]);

    expect(mapped.rating).toEqual({ average: 4.1, count: null });
  });

  it('reports no rating when the product has none', () => {
    const [mapped] = mapAudibleObservations([{ ...product(3), rating: { overall_distribution: { average_rating: 0, num_ratings: 0 } } }]);

    expect(mapped.rating).toBeNull();
  });
});
