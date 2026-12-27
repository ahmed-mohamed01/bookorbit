import { describe, expect, it } from 'vitest';

import type { BrowseHeaderDraft } from '../browse/browse-header';
import { rawItem } from '../lists/list-ranking';
import type { StoredList } from '../lists/list-store.repository';
import { webConsensus } from './web-consensus';

function webList(url: string, titles: string[], lane: StoredList['lane'] = null): StoredList {
  return {
    listId: url,
    url,
    source: 'web',
    title: `${new URL(url).hostname}: Book picks`,
    lane,
    year: null,
    publishedAt: null,
    refreshedAt: new Date(),
    details: [],
    books: titles.map((title) => ({ title, authors: ['Author'], seriesName: null, seriesIndex: null })),
  };
}

function consensus(lists: StoredList[], weights?: Parameters<typeof webConsensus>[2]) {
  const rows: BrowseHeaderDraft[] = lists.map((list) => ({
    id: list.listId,
    kind: 'list',
    source: 'web',
    title: list.title,
    year: null,
    items: list.books.map((book, index) => rawItem(list, book, index)),
  }));
  return webConsensus(rows, new Map(lists.map((list) => [list.listId, list])), weights);
}

describe('webConsensus', () => {
  it('requires distinct hosts for the same work and ignores separate pages and www aliases at one site', () => {
    const first = webList('https://site.test/one', ['Shared', 'Exclusive']);
    const sameHost = webList('https://www.site.test/two', ['Shared']);
    const separateWork = webList('https://other.test/one', ['Unrelated']);
    expect(consensus([first, sameHost, separateWork])).toBeUndefined();

    const anotherHost = webList('https://other.test/two', ['Shared']);
    const result = consensus([first, sameHost, separateWork, anotherHost]);
    expect(result?.draft).toMatchObject({ id: 'web:consensus', kind: 'web_consensus', sourceName: 'From around the web' });
    expect(result?.row.items).toMatchObject([{ title: 'Shared', webSiteCount: 2 }]);
    expect(result?.draft.links?.map(({ url }) => url)).toEqual([first.url, anotherHost.url]);
  });

  it('returns at most ten HTTPS links and omits links when fewer than two are eligible', () => {
    const insecure = webList('http://old.test/list', ['Shared']);
    const secure = Array.from({ length: 12 }, (_, index) => webList(`https://site${index}.test/list`, ['Shared']));
    expect(consensus([insecure, secure[0]])?.draft).not.toHaveProperty('links');

    const result = consensus([insecure, ...secure]);
    expect(result?.row.items[0].webSiteCount).toBe(13);
    expect(result?.draft.links).toHaveLength(10);
    expect(result?.draft.links?.every(({ url }) => url.startsWith('https://'))).toBe(true);
  });

  it('orders by site count, then by the reader’s lane fit', () => {
    const lists = [
      webList('https://one.test/fantasy', ['Fantasy', 'Broad appeal'], 'fantasy'),
      webList('https://two.test/fantasy', ['Fantasy', 'Broad appeal'], 'fantasy'),
      webList('https://one.test/sf', ['Science fiction'], 'science_fiction'),
      webList('https://two.test/sf', ['Science fiction'], 'science_fiction'),
      webList('https://three.test/fantasy', ['Broad appeal'], 'fantasy'),
    ];
    expect(consensus(lists, { science_fiction: 10, fantasy: 1 })?.row.items.map(({ title }) => title)).toEqual([
      'Broad appeal',
      'Science fiction',
      'Fantasy',
    ]);
  });
});
