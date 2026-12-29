import { describe, expect, it } from 'vitest';

import type { ReaderList } from '../candidates/library-lists.service';
import { voteValue } from '../pipeline/pick-scoring';
import { likedSeedLists, listedBooks } from './library-candidates';
import { offered, ownWork } from './testing';

function readerList(title: string, verdict: number | null, keys: string[]): ReaderList {
  const volume = { ...ownWork(title), seriesIndex: null, language: null };
  return {
    unit: { key: title, volumes: [volume], verdict, read: true },
    from: offered(title),
    books: keys.map((key) => ({ key, place: 0 })),
  };
}

describe('books on the lists of liked books', () => {
  it('takes a vote from each liked book at the weight of its verdict', () => {
    const lists = [
      readerList('Loved', 1, ['x']),
      readerList('Begun', 0.3, ['y']),
      readerList('Cold', -0.5, ['x']),
      readerList('Silent', null, ['x']),
    ];
    const liked = likedSeedLists(lists, []);
    expect(liked.map(({ seedList: { seed } }) => [seed.title, seed.weight])).toEqual([
      ['Loved', 1],
      ['Begun', 0.3],
    ]);
    const [loved, begun] = listedBooks(lists, liked, []).map(({ votes }) => voteValue(votes[0]));
    expect(begun).toBeCloseTo(0.3 * loved, 8);
  });

  it('weighs the cut by the verdict, so two books barely begun do not beat one loved', () => {
    const lists = [readerList('First', 0.3, ['begun']), readerList('Second', 0.3, ['begun']), readerList('Loved', 1, ['loved'])];
    expect(listedBooks(lists, likedSeedLists(lists, []), []).map(({ key }) => key)).toEqual(['loved', 'begun']);
  });
});
