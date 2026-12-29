import { describe, expect, it } from 'vitest';
import type { DiscoverTitle } from '../providers/audible-similar.client';
import type { AnchorWork } from './anchors';
import { libraryBlurb, likedFirst, ownFeelBooks } from './own-feel-books';
import type { ReadingRow } from './seed-selection';
import type { PoolMember } from './taste-pool';
import { workKey } from './work-identity';

const baseRow: ReadingRow = {
  bookId: 1,
  groupKey: 'b1',
  title: '',
  authors: [],
  seriesName: null,
  seriesIndex: null,
  audibleId: null,
  status: 'read',
  rating: null,
  startedAt: null,
  finishedAt: null,
  statusChangedAt: null,
  ratedAt: null,
  firstSessionAt: null,
  lastSessionAt: null,
};
const baseTitle: DiscoverTitle = {
  asin: '',
  title: '',
  subtitle: null,
  authors: [],
  language: null,
  series: [],
  coverUrl: null,
  year: null,
  description: null,
  adult: false,
  deliveryType: null,
  ratingCount: 0,
  rating: null,
  genres: [],
};
const baseAnchor: AnchorWork = { title: '', authors: [], seriesName: null, audibleId: null, weight: 0, readingNow: false, activityAt: 0 };
const baseMember: PoolMember = { title: '', authors: [], seriesName: null, audibleId: null, verdict: 0, weight: 0 };

const work = (title: string, audibleId: string | null = null) => ({ title, authors: ['A. Writer'], audibleId });
const row = (title: string, over: Partial<ReadingRow> = {}): ReadingRow => ({ ...baseRow, title, authors: ['A. Writer'], ...over });

describe('own feel books', () => {
  it('removes markup from the library blurb and gives null for an empty one', () => {
    expect(libraryBlurb('<p>A farmer <b>cultivates</b>.</p>')).toBe('A farmer cultivates.');
    expect(libraryBlurb('<p> </p>')).toBeNull();
    expect(libraryBlurb(null)).toBeNull();
    expect(libraryBlurb('x'.repeat(9_000))).toHaveLength(6_000);
  });

  it('puts liked anchors and pool members before the rest', () => {
    const anchors = [
      { ...baseAnchor, title: 'A', weight: 0.9 },
      { ...baseAnchor, title: 'B', weight: -0.6 },
    ];
    const pool = [
      { ...baseMember, title: 'C', verdict: 0.8 },
      { ...baseMember, title: 'D', verdict: -0.8 },
    ];
    expect(likedFirst(anchors, pool).map(({ title }) => title)).toEqual(['A', 'C', 'B', 'D']);
  });

  it("marks every book as the reader's own and fills the blurb and genres from the library", () => {
    const [queued] = ownFeelBooks(
      [work('Beware of Chicken', 'B09XYZ1234')],
      [row('Beware of Chicken', { description: '<p>A farmer.</p>', genres: ['Fantasy'] })],
      new Map(),
    );
    expect(queued).toEqual({
      title: 'Beware of Chicken',
      authors: ['A. Writer'],
      description: 'A farmer.',
      genres: ['Fantasy'],
      audibleId: 'B09XYZ1234',
      own: true,
    });
  });

  it('lets the seed match win over the library row', () => {
    const match = { ...baseTitle, asin: 'B0MATCH123', description: 'From Audible.', genres: [['Sci-Fi']] };
    const [queued] = ownFeelBooks(
      [work('Dune', 'B0LIBRARY1')],
      [row('Dune', { description: 'From the library.', genres: ['Classics'] })],
      new Map([[workKey(work('Dune')), match]]),
    );
    expect(queued).toMatchObject({ description: 'From Audible.', genres: ['Sci-Fi'], audibleId: 'B0MATCH123', own: true });
  });

  it('queues a liked work with no library row with a null blurb', () => {
    expect(ownFeelBooks([work('Not Owned')], [], new Map())).toEqual([
      { title: 'Not Owned', authors: ['A. Writer'], description: null, genres: [], audibleId: null, own: true },
    ]);
  });

  it('carries the Goodreads ID of the first library row that has one', () => {
    const rows = [
      row('Dune', { description: 'First.', goodreadsId: null }),
      row('Dune', { description: 'Second.', goodreadsId: '234225' }),
      row('Dune', { goodreadsId: '9' }),
    ];
    expect(ownFeelBooks([work('Dune')], rows, new Map())).toMatchObject([{ description: 'First.', goodreadsId: '234225' }]);
    const blurbLater = [row('Dune', { goodreadsId: '234225' }), row('Dune', { description: 'Second.', goodreadsId: '9' })];
    expect(ownFeelBooks([work('Dune')], blurbLater, new Map())).toMatchObject([{ description: 'Second.', goodreadsId: '234225' }]);
    expect(ownFeelBooks([work('Dune')], [row('Dune')], new Map())[0]).not.toHaveProperty('goodreadsId');
  });

  it('takes the first row with a blurb when several rows are the same work', () => {
    const rows = [
      row('Dune', { description: '<p> </p>', genres: ['Empty'] }),
      row('Dune', { description: 'First.', genres: ['Classics'] }),
      row('Dune', { description: 'Second.', genres: ['Other'] }),
    ];
    expect(ownFeelBooks([work('Dune')], rows, new Map())).toMatchObject([{ description: 'First.', genres: ['Classics'] }]);
  });
});
