import { describe, expect, it } from 'vitest';

import type { ThreadWords } from '../threads/thread-words';
import { redditThreads } from './reddit-view';

const thread = (id: string, score = 10, subreddit = 'litrpg') => ({ id, title: `Thread ${id}`, subreddit, score });
const words = (id: string, score: number, extra: Partial<ThreadWords> = {}): ThreadWords => ({ id, text: `Comment ${id}`, score, ...extra });

describe('redditThreads', () => {
  it('groups comments by thread, best thread and best comment first, with an address built from the ids', () => {
    const { threads, otherComments } = redditThreads([
      words('a', 1, { thread: thread('t1', 5), says: 'recommend' }),
      words('b', 9, { thread: thread('t2', 80, 'Fantasy'), says: 'recommend' }),
      words('c', 7, { thread: thread('t1', 5), says: 'recommend' }),
    ]);
    expect(otherComments).toEqual([]);
    expect(threads).toEqual([
      {
        id: 't2',
        title: 'Thread t2',
        subreddit: 'Fantasy',
        url: 'https://www.reddit.com/r/Fantasy/comments/t2/',
        score: 80,
        lean: 'recommend',
        comments: [{ id: 'b', text: 'Comment b', score: 9 }],
      },
      {
        id: 't1',
        title: 'Thread t1',
        subreddit: 'litrpg',
        url: 'https://www.reddit.com/r/litrpg/comments/t1/',
        score: 5,
        lean: 'recommend',
        comments: [
          { id: 'c', text: 'Comment c', score: 7 },
          { id: 'a', text: 'Comment a', score: 1 },
        ],
      },
    ]);
  });

  it('keeps mixed opinions neutral and retains the recommendation fallback for legacy comments', () => {
    const lean = (...says: ThreadWords['says'][]) =>
      redditThreads(says.map((said, index) => words(`c${index}`, 1, { thread: thread('t1'), says: said }))).threads[0].lean;
    expect(lean('warn', 'warn')).toBe('warn');
    expect(lean('warn', 'recommend')).toBe('recommend');
    expect(lean(null, null)).toBe('neutral');
    expect(lean(null, 'warn')).toBe('neutral');
    expect(lean(null, 'recommend')).toBe('recommend');
    expect(lean('warn', undefined)).toBe('recommend');
  });

  it('gives a comment saved before its thread was kept as another comment', () => {
    expect(redditThreads([words('old', 3)])).toEqual({ threads: [], otherComments: [{ id: 'old', text: 'Comment old', score: 3 }] });
  });

  it('builds no address from an id or subreddit that is not one', () => {
    const { threads, otherComments } = redditThreads([
      words('a', 1, { thread: { ...thread('x/../y') } }),
      words('b', 1, { thread: { ...thread('t1'), subreddit: 'evil.test/x' } }),
      words('c', 1, { thread: { ...thread('t1'), title: ' ' } }),
    ]);
    expect(threads).toEqual([]);
    expect(otherComments.map(({ id }) => id)).toEqual(['a', 'b', 'c']);
  });

  it('removes control characters and cuts long text', () => {
    const [comment] = redditThreads([words('a', 1, { text: `Good\u0007\u202e ${'x'.repeat(2_000)}` })]).otherComments;
    expect(comment.text).toHaveLength(1_000);
    expect(comment.text).toMatch(/^Good x+$/);
  });
});
