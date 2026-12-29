import { describe, expect, it } from 'vitest';

import { indexAwardMentions } from '../awards/award-mentions.service';
import { communityListSources, highlyRecommended } from '../browse/highly-recommended';
import { indexLists } from '../lists/list-ranking';
import type { StoredList } from '../lists/list-store.repository';
import { otherListCounter } from '../lists/other-lists';
import { workKey } from '../pipeline/work-identity';
import { retryEntry } from './web-article';

describe('unmatched web books', () => {
  it('keeps article-only entries out of list votes, candidate indexes, and other list counts', () => {
    const known = { title: 'A Known Work', authors: ['A Writer'], seriesName: null, seriesIndex: null };
    const unknown = { title: 'An Unmatched Title', authors: ['A Writer'] };
    const now = new Date('2026-12-01T00:00:00Z');
    const stored: StoredList = {
      listId: 'web:split',
      source: 'web',
      title: 'A List',
      lane: null,
      url: '',
      year: null,
      publishedAt: null,
      refreshedAt: now,
      books: [known],
      details: [],
      webArticle: {
        count: 2,
        entries: [
          { title: known.title, author: 'A Writer', series: null, key: workKey(known) },
          retryEntry({ title: unknown.title, author: 'A Writer', series: null }, now),
        ],
      },
    };
    const lists = [stored, { ...stored, listId: 'web:another' }];
    const { candidates, mentions } = indexLists(lists);
    expect(candidates.map(({ item }) => item?.workKey)).toEqual([workKey(known)]);
    expect(mentions(known)).toHaveLength(2);
    expect(mentions(unknown)).toEqual([]);
    expect(communityListSources(lists)([known])).toBe(2);
    expect(communityListSources(lists)([unknown])).toBe(0);
    expect(highlyRecommended(lists, indexAwardMentions([])).items).toEqual([]);
    expect(otherListCounter(lists)(known, new Set())).toBe(2);
    expect(otherListCounter(lists)(unknown, new Set())).toBe(0);
  });

  it('gives failed or deferred lookups a day without spending an attempt, and backs definitive misses off to 30 days', () => {
    const now = new Date('2026-12-01T00:00:00Z');
    const book = { title: 'Platform Decay', author: '', series: 'Murderbot' };
    const first = retryEntry(book, now, undefined, true);
    const failed = retryEntry(book, now, first);
    const second = retryEntry(book, now, failed, true);
    const third = retryEntry(book, now, second, true);
    const fourth = retryEntry(book, now, third, true);
    expect(first).toMatchObject({ misses: 1, retryAt: '2026-12-08T00:00:00.000Z' });
    expect(failed).toMatchObject({ misses: 1, retryAt: '2026-12-02T00:00:00.000Z' });
    expect(second).toMatchObject({ misses: 2, retryAt: '2026-12-15T00:00:00.000Z' });
    expect(third).toMatchObject({ misses: 3, retryAt: '2026-12-29T00:00:00.000Z' });
    expect(fourth).toMatchObject({ misses: 4, retryAt: '2026-12-31T00:00:00.000Z' });
  });
});
