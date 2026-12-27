import { describe, expect, it } from 'vitest';

import { threadConsensus, type ThreadMention } from './thread-books';

const mention = (threadId: string, title: string, extra: Partial<ThreadMention> = {}): ThreadMention => ({
  threadId,
  title,
  author: 'Greg Egan',
  sentiment: 'recommend',
  score: 2,
  ...extra,
});

describe('threadConsensus', () => {
  it('keeps a book two threads recommend and drops one named once in passing', () => {
    const books = threadConsensus([mention('a', 'Diaspora'), mention('b', 'diaspora'), mention('a', 'Permutation City')]);
    expect(books).toEqual([{ title: 'Diaspora', author: 'Greg Egan', threads: 2, topScore: 2 }]);
  });

  it('keeps a book one upvoted comment recommends', () => {
    expect(threadConsensus([mention('a', 'Blindsight', { author: 'Peter Watts', score: 40 })])).toHaveLength(1);
  });

  it('merges title variants and prefers the spelling backed by more distinct threads', () => {
    const shorter = mention('a', 'Beneath the Dragoneye Moons', { author: 'Selkie', score: 12 });
    const longer = mention('b', 'Beneath the Dragon Eye Moon', { author: 'Selkie Myth', score: 15 });
    const books = threadConsensus([shorter, longer, longer, { ...shorter, threadId: 'c' }, { ...shorter, threadId: 'd' }]);
    expect(books).toEqual([{ title: shorter.title, author: shorter.author, threads: 4, topScore: 15 }]);
  });

  it('uses the longer author on a tie and accepts evidence with no author', () => {
    const longer = mention('b', 'Beneath the Dragon-Eye Moon', { author: 'Selkie Myth' });
    const books = threadConsensus([
      mention('a', 'Beneath the Dragoneye Moons', { author: 'SELKIE' }),
      longer,
      mention('c', 'Beneath the Dragon Eye Moon', { author: null }),
    ]);
    expect(books).toEqual([{ title: longer.title, author: longer.author, threads: 3, topScore: 2 }]);
  });

  it('keeps distinct titles by the same author and identical titles by unrelated authors', () => {
    const books = threadConsensus([
      mention('a', 'Diaspora', { score: 12 }),
      mention('b', 'Permutation City', { score: 12 }),
      mention('c', 'Diaspora', { author: 'Greg Eganson', score: 12 }),
      mention('d', 'Diaspora', { author: null }),
    ]);
    expect(books).toEqual([
      { title: 'Diaspora', author: 'Greg Egan', threads: 1, topScore: 12 },
      { title: 'Permutation City', author: 'Greg Egan', threads: 1, topScore: 12 },
      { title: 'Diaspora', author: 'Greg Eganson', threads: 1, topScore: 12 },
    ]);
  });

  it('drops a book as many threads warn against, and one with no author', () => {
    const books = threadConsensus([
      mention('a', 'Seveneves', { author: 'Neal Stephenson' }),
      mention('b', 'Seveneves', { author: 'Neal Stephenson' }),
      mention('c', 'Seveneves', { author: 'Neal Stephenson', sentiment: 'warn' }),
      mention('d', 'Seveneves', { author: 'Neal Stephenson', sentiment: 'warn' }),
      mention('a', 'Unknown Book', { author: null, score: 50 }),
    ]);
    expect(books).toEqual([]);
  });
});
