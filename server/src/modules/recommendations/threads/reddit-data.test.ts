import { describe, expect, it } from 'vitest';

import { readRedditComments, redditPreview } from './reddit-data';

describe('Reddit thread previews', () => {
  it.each(['reddit.com', 'www.reddit.com', 'old.reddit.com'])('takes a thread ID, title and snippet from %s results', (host) => {
    const result = redditPreview({ url: `https://${host}/r/printSF/comments/abc123/books/def9/?sort=top`, title: 'Books', snippet: 'Read Dune.' });
    expect(result).toMatchObject({ id: 'abc123', subreddit: 'printSF', title: 'Books', body: 'Read Dune.' });
  });

  it.each([
    'https://reddit.com.example.org/r/books/comments/abc9',
    'https://www.reddit.com/r/books/',
    'https://www.reddit.com/r/books/search/?q=abc9',
    'https://www.reddit.com/r/books/comments/',
    'https://www.reddit.com/r/books/comments/bad%2Fid',
    'https://www.reddit.com/r/bad-name/comments/abc9',
    'https://reddit.com@other.example/r/books/comments/abc9',
    'ftp://www.reddit.com/r/books/comments/abc9',
  ])('rejects %s', (url) => {
    expect(redditPreview({ url, title: 'Books' })).toBeNull();
  });
});

describe('Reddit comment bounds', () => {
  it('keeps comments with the 13-character ids Reddit now gives', () => {
    expect(readRedditComments([{ kind: 't1', data: { id: 'o7k2m9x4p1q8z', body: 'Book', score: 1 } }], 10)).toHaveLength(1);
  });

  it('reads at most 100 comments and returns only the requested top scores', () => {
    const comments = Array.from({ length: 150 }, (_, i) => ({ kind: 't1', data: { id: `a${i}`, body: 'Book', score: i } }));
    expect(readRedditComments(comments, 1000)).toHaveLength(100);
    expect(readRedditComments(comments, 1)).toEqual([{ id: 'a99', body: 'Book', score: 99 }]);
  });

  it('bounds nesting and visited nodes independently of how many comments are usable', () => {
    let children: unknown[] = [];
    for (let i = 9; i >= 0; i--) {
      children = [{ kind: 't1', data: { id: `a${i}`, body: 'Book', replies: { kind: 'Listing', data: { children } } } }];
    }
    expect(readRedditComments(children, 100).map(({ id }) => id)).toEqual(['a0', 'a1', 'a2', 'a3', 'a4']);
    expect(readRedditComments([...Array<unknown>(500).fill(null), ...children], 100)).toEqual([]);
  });
});
