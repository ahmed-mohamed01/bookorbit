import { describe, expect, it } from 'vitest';

import { mergeCluster } from './cluster-merger';
import type { Observation, WorkCluster } from './observation.types';

function observation(source: Observation['source'], patch: Partial<Observation> = {}): Observation {
  return {
    source,
    id: `${source}:1`,
    canonicalId: null,
    title: 'Test Book',
    subtitle: null,
    hasDesc: false,
    description: null,
    cover: null,
    releaseDate: null,
    releaseYear: null,
    precision: null,
    seriesName: null,
    seriesIndex: null,
    seriesMemberships: [],
    popularity: 0,
    popularityKind: source === 'hardcover' ? 'users' : 'ratings',
    format: source === 'audible' ? 'audiobook' : 'unknown',
    language: source === 'audible' ? 'english' : null,
    role: null,
    isbn10: null,
    isbn13: null,
    asin: source === 'audible' ? 'ASIN1' : null,
    raw: source === 'hardcover' ? { id: 1, slug: 'test-book' } : source === 'goodreads' ? { bookId: '1' } : { asin: 'ASIN1' },
    ...patch,
  };
}

function cluster(...observations: Observation[]): WorkCluster {
  return { observations };
}

describe('mergeCluster', () => {
  it('stores the title without its marketing tail and keeps a real subtitle', () => {
    const merged = mergeCluster(
      cluster(observation('hardcover', { title: 'He Who Fights with Monsters 13: A LitRPG Adventure', subtitle: 'Book 13' })),
      '2026-10-08',
    );

    expect(merged.title).toBe('He Who Fights with Monsters 13');
    expect(merged.subtitle).toBe('Book 13');
  });

  it('drops a subtitle that only repeats the title with a marketing tail', () => {
    const merged = mergeCluster(
      cluster(observation('audible', { title: 'Upping the Ante', subtitle: 'Upping the Ante: A LitRPG Adventure' })),
      '2026-10-08',
    );

    expect(merged.title).toBe('Upping the Ante');
    expect(merged.subtitle).toBeNull();
  });

  it('keeps a published title and drops a subtitle that is only a marketing tail', () => {
    const merged = mergeCluster(
      cluster(
        observation('hardcover', {
          title: 'Azarinth Healer: Book Seven',
          subtitle: 'A LitRPG Adventure',
          seriesName: 'Azarinth Healer',
          seriesIndex: '7',
        }),
      ),
      '2026-10-08',
    );

    expect(merged.title).toBe('Azarinth Healer: Book Seven');
    expect(merged.subtitle).toBeNull();
  });

  it('leaves a title whose colon segment is part of the name alone', () => {
    const merged = mergeCluster(cluster(observation('hardcover', { title: '2001: A Space Odyssey', subtitle: 'A Space Odyssey' })), '2026-10-08');

    expect(merged.title).toBe('2001: A Space Odyssey');
    expect(merged.subtitle).toBe('A Space Odyssey');
  });

  it('keeps an unreleased Audible date as the audio date', () => {
    const work = mergeCluster(cluster(observation('audible', { releaseDate: '2027-04-12', releaseYear: 2027, precision: 'day' })), '2026-09-03');

    expect(work.audioReleaseDate).toBe('2027-04-12');
    expect(work.audioDateSource).toBe('audible');
  });

  it('keeps the Audible cover as the audiobook cover and the Hardcover one as the cover', () => {
    const work = mergeCluster(
      cluster(
        observation('hardcover', { cover: 'https://assets.hardcover.app/book.jpg' }),
        observation('audible', { cover: 'https://m.media-amazon.com/images/I/audio.jpg' }),
      ),
      '2026-11-26',
    );

    expect(work.cover).toBe('https://assets.hardcover.app/book.jpg');
    expect(work.audioCover).toBe('https://m.media-amazon.com/images/I/audio.jpg');
  });

  it('has no audiobook cover without an Audible one', () => {
    const work = mergeCluster(cluster(observation('hardcover', { cover: 'https://assets.hardcover.app/book.jpg' })), '2026-11-26');

    expect(work.audioCover).toBeNull();
  });

  it('keeps a released Hardcover date as the ebook date', () => {
    const work = mergeCluster(cluster(observation('hardcover', { releaseDate: '2024-05-12', releaseYear: 2024, precision: 'day' })), '2026-09-03');

    expect(work.ebookReleaseDate).toBe('2024-05-12');
    expect(work.ebookDateSource).toBe('hardcover');
  });

  it('does not let a Goodreads year override a Hardcover full date', () => {
    const work = mergeCluster(
      cluster(
        observation('hardcover', { releaseDate: '2024-05-12', releaseYear: 2024, precision: 'day' }),
        observation('goodreads', { id: 'gr:1', releaseYear: 2025, precision: 'year' }),
      ),
      '2026-09-03',
    );

    expect(work.ebookReleaseDate).toBe('2024-05-12');
    expect(work.ebookDatePrecision).toBe('day');
  });

  it('rejects a January 1 placeholder date and falls back to year precision', () => {
    const work = mergeCluster(
      cluster(
        observation('hardcover', { releaseDate: '2025-01-01', releaseYear: 2025, precision: 'day' }),
        observation('goodreads', { id: 'gr:1', releaseYear: 2025, precision: 'year' }),
      ),
      '2026-09-03',
    );

    expect(work.ebookReleaseDate).toBe('2025');
    expect(work.ebookDatePrecision).toBe('year');
  });

  it('does not re-admit a rejected outlier year through the fallback', () => {
    const work = mergeCluster(
      cluster(
        observation('hardcover', { id: 'hc:outlier', releaseDate: '2099-07-04', releaseYear: 2099, precision: 'day', popularity: 200 }),
        observation('hardcover', { id: 'hc:real', releaseYear: 2024, precision: 'year', popularity: 100 }),
        observation('goodreads', { id: 'gr:1', releaseYear: 2024, precision: 'year' }),
      ),
      '2026-09-03',
    );

    expect(work.ebookReleaseDate).toBe('2024');
    expect(work.ebookDatePrecision).toBe('year');
  });

  it('judges an audiobook date against the audio timeline, not the text consensus', () => {
    const work = mergeCluster(
      cluster(
        observation('hardcover', { releaseDate: '2019-04-04', releaseYear: 2019, precision: 'day' }),
        observation('goodreads', { id: 'gr:1', releaseDate: '2019-04-04', releaseYear: 2019, precision: 'day' }),
        observation('audible', { releaseDate: '2026-06-04', releaseYear: 2026, precision: 'day' }),
      ),
      '2026-09-03',
    );

    expect(work.ebookReleaseDate).toBe('2019-04-04');
    expect(work.audioReleaseDate).toBe('2026-06-04');
    expect(work.audioDatePrecision).toBe('day');
  });

  it('does not mark a long-released work unreleased over one far-future placeholder edition', () => {
    const work = mergeCluster(
      cluster(
        observation('hardcover', { id: 'hc:dominant', releaseDate: '2015-03-10', releaseYear: 2015, precision: 'day', popularity: 100 }),
        observation('hardcover', { id: 'hc:placeholder', releaseDate: '2099-01-02', releaseYear: 2099, precision: 'day', popularity: 1 }),
        observation('goodreads', { id: 'gr:1', releaseYear: 2015, precision: 'year' }),
      ),
      '2026-09-03',
    );

    expect(work.ebookReleaseDate).toBe('2015-03-10');
    expect(work.unreleased).toBe(false);
  });

  it('still marks a genuinely upcoming work unreleased', () => {
    const work = mergeCluster(cluster(observation('audible', { releaseDate: '2027-04-12', releaseYear: 2027, precision: 'day' })), '2026-09-03');

    expect(work.unreleased).toBe(true);
  });

  it('takes series memberships from Hardcover only', () => {
    const work = mergeCluster(
      cluster(
        observation('goodreads', {
          seriesMemberships: [
            { name: 'Secret Projects', index: '2' },
            { name: 'The Cosmere', index: '28' },
          ],
        }),
        observation('audible', {
          seriesMemberships: [
            { name: 'secret projects', index: '3' },
            { name: "Hoid's Travails", index: '1' },
          ],
        }),
        observation('hardcover', {
          seriesMemberships: [
            { name: 'Secret Projects', index: '1' },
            { name: 'The Cosmere', index: '29' },
          ],
        }),
      ),
      '2026-09-03',
    );

    expect(work.seriesMemberships).toEqual([
      { name: 'Secret Projects', index: '1' },
      { name: 'The Cosmere', index: '29' },
    ]);
  });

  it('produces identical output for every observation order', () => {
    const observations = [
      observation('hardcover', { id: 'hc:b', title: 'Less Popular', popularity: 10, releaseDate: '2024-06-01', releaseYear: 2024 }),
      observation('hardcover', { id: 'hc:a', title: 'Dominant', popularity: 20, releaseDate: '2024-05-01', releaseYear: 2024 }),
      observation('audible', { id: 'aud:b', title: 'Audio B', popularity: 5, releaseDate: '2024-07-01', releaseYear: 2024 }),
      observation('audible', { id: 'aud:a', title: 'Audio A', popularity: 5, releaseDate: '2024-08-01', releaseYear: 2024 }),
    ];
    const expected = mergeCluster(cluster(...observations), '2026-09-03');
    const permutations = [
      [...observations].reverse(),
      [observations[2], observations[0], observations[3], observations[1]],
      [observations[1], observations[3], observations[0], observations[2]],
    ];

    for (const permuted of permutations) expect(mergeCluster(cluster(...permuted), '2026-09-03')).toEqual(expected);
  });
});

describe('mergeSeriesMemberships alias collapse', () => {
  it('collapses a short alias that agrees on position', () => {
    const work = mergeCluster(
      cluster(
        observation('hardcover', {
          title: 'The Dark Talent',
          seriesMemberships: [
            { name: 'Alcatraz vs. the Evil Librarians', index: '3' },
            { name: 'Alcatraz vs. the Evil Librarians [Dramatized Adaptation]', index: '3' },
          ],
        }),
      ),
      '2026-09-07',
    );

    expect(work.seriesMemberships.map((membership) => membership.name)).toEqual(['Alcatraz vs. the Evil Librarians [Dramatized Adaptation]']);
  });

  it('keeps both when a shared name prefix hides two different series', () => {
    const work = mergeCluster(
      cluster(
        observation('hardcover', {
          title: 'The Alloy of Law',
          seriesMemberships: [
            { name: 'The Mistborn Saga', index: '4' },
            { name: 'The Mistborn Saga : Wax & Wayne', index: '1' },
          ],
        }),
      ),
      '2026-09-07',
    );

    expect(work.seriesMemberships.map((membership) => `${membership.name}#${membership.index}`).sort()).toEqual([
      'The Mistborn Saga : Wax & Wayne#1',
      'The Mistborn Saga#4',
    ]);
  });

  it('keeps a sub-series that shares the parent name and the same position', () => {
    const work = mergeCluster(
      cluster(
        observation('hardcover', {
          title: 'Mistborn: The Final Empire',
          seriesMemberships: [
            { name: 'The Mistborn Saga', index: '1' },
            { name: 'The Mistborn Saga: The Original Trilogy', index: '1' },
          ],
        }),
      ),
      '2026-09-07',
    );

    // The Saga runs to ten books and the Original Trilogy to three; both number this book #1, so an
    // index match alone must not collapse them or the parent slot is left for a junk row to claim.
    expect(work.seriesMemberships.map((membership) => `${membership.name}#${membership.index}`).sort()).toEqual([
      'The Mistborn Saga#1',
      'The Mistborn Saga: The Original Trilogy#1',
    ]);
  });

  it('keeps one rating per source from the most popular rated observation', () => {
    const merged = mergeCluster(
      cluster(
        observation('goodreads', { id: 'gr:1', popularity: 10, rating: { average: 3.9, count: 10 } }),
        observation('goodreads', { id: 'gr:2', popularity: 900, rating: { average: 4.4, count: 900 } }),
        observation('audible', { rating: null }),
      ),
      '2026-10-08',
    );

    expect(merged.ratings).toEqual({ goodreads: { average: 4.4, count: 900 } });
  });

  it('marks the work an Audible Original when an Audible edition in the cluster is one', () => {
    const original = mergeCluster(cluster(observation('hardcover'), observation('audible', { audioProgram: 'audible_original' })), '2026-12-09');
    const plain = mergeCluster(cluster(observation('hardcover'), observation('audible')), '2026-12-09');
    const notAudible = mergeCluster(cluster(observation('hardcover', { audioProgram: 'audible_original' })), '2026-12-09');

    expect(original.audioProgram).toBe('audible_original');
    expect(plain.audioProgram).toBeUndefined();
    expect(notAudible.audioProgram).toBeUndefined();
  });
});
