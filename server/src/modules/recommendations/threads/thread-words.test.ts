import { describe, expect, it, vi } from 'vitest';

import { MemoryDiscoverCache } from '../discover-cache';
import { workKey } from '../pipeline/work-identity';
import { addThreadWords, savedThreadWords, savedThreadWordsOf, type NamedComment } from './thread-words';

const key = workKey({ title: 'Azarinth Healer', authors: ['Rhaegar'] });
const comment = (id: string, score: number, body = `Comment ${id}`): NamedComment => ({ id, body, score });

async function savedAfter(...reads: ReturnType<typeof comment>[][]) {
  const cache = new MemoryDiscoverCache();
  for (const comments of reads) await addThreadWords(cache, new Map([[key, comments]]));
  return savedThreadWords(cache, key);
}

describe('thread words', () => {
  it('serializes overlapping saves from two servers sharing the thread words', async () => {
    const cache = new MemoryDiscoverCache();
    let held = false;
    const claimLease = vi.fn(() => {
      if (held) return Promise.resolve(false);
      held = true;
      return Promise.resolve(true);
    });
    const releaseLease = vi.fn(() => {
      held = false;
      return Promise.resolve();
    });
    const writer = () => ({ getMany: cache.getMany.bind(cache), setMany: cache.setMany.bind(cache), claimLease, releaseLease });
    await Promise.all([addThreadWords(writer(), new Map([[key, [comment('a', 2)]]])), addThreadWords(writer(), new Map([[key, [comment('b', 1)]]]))]);
    expect((await savedThreadWords(cache, key)).map(({ id }) => id)).toEqual(['a', 'b']);
    expect(releaseLease).toHaveBeenCalledTimes(2);
  });

  it('adds the comments of a later thread, keeping the best 6 by score', async () => {
    const saved = await savedAfter(
      [comment('a', 1), comment('b', 9), comment('c', 3), comment('d', 4)],
      [comment('e', 7), comment('f', 2), comment('g', 5)],
    );
    expect(saved.map(({ id }) => id)).toEqual(['b', 'e', 'g', 'd', 'c', 'f']);
  });

  it('keeps a comment once, as it was last read', async () => {
    expect(await savedAfter([comment('a', 9, 'First wording'), comment('b', 5)], [comment('a', 2, 'New wording')])).toEqual([
      { id: 'b', text: 'Comment b', score: 5 },
      { id: 'a', text: 'New wording', score: 2 },
    ]);
  });

  it('saves plain text cut to 1,000 characters, never through the middle of a character', async () => {
    const [long] = await savedAfter([comment('a', 1, `${'x'.repeat(999)}😀 more`)]);
    expect(long.text).toBe('x'.repeat(999));
    const [halved] = await savedAfter([comment('a', 1, `Loved it ${'😀'.slice(0, 1)}`)]);
    expect(halved.text).toBe('Loved it');
    const [inner] = await savedAfter([comment('a', 1, 'Loved \uD83D it\uDE00 \0all')]);
    expect(inner.text).toBe('Loved  it all');
    const [markup] = await savedAfter([comment('a', 1, '<b>Loved</b>\n\nit &amp; more')]);
    expect(markup.text).toBe('Loved it & more');
  });

  it.each(['Slow start. >!She dies!< Then great.', 'Slow start. &gt;!She dies!&lt; Then great.'])('leaves out spoilers in %s', async (body) => {
    expect((await savedAfter([comment('a', 1, body)]))[0].text).toBe('Slow start. Then great.');
  });

  it('leaves out the rest after a spoiler whose end was cut off, and a comment with nothing left', async () => {
    expect(await savedAfter([comment('a', 1, 'Good. >!She dies and'), comment('b', 2, '>!All of it!<')])).toEqual([
      { id: 'a', text: 'Good.', score: 1 },
    ]);
  });

  const thread = { id: 't1', title: 'Books like Cradle?', subreddit: 'litrpg', score: 40 };

  it('keeps the thread of a comment and what it says about the book', async () => {
    const [saved] = await savedAfter([{ ...comment('a', 3), thread: { ...thread, title: '<b>Books</b>\n like \0Cradle?' }, says: 'warn' }]);
    expect(saved).toEqual({ id: 'a', text: 'Comment a', score: 3, thread, says: 'warn' });
  });

  it('adds the thread to a comment saved without one, and never loses it to a read without one', async () => {
    const full = { ...comment('a', 5), thread, says: 'recommend' as const };
    expect(await savedAfter([comment('a', 3)], [full])).toEqual([{ id: 'a', text: 'Comment a', score: 5, thread, says: 'recommend' }]);
    expect(await savedAfter([full], [comment('a', 7)])).toEqual([{ id: 'a', text: 'Comment a', score: 7, thread, says: 'recommend' }]);
  });

  it('clears a previous recommendation when the same comment is labeled mixed', async () => {
    const original = { ...comment('a', 5), thread, says: 'recommend' as const };
    const [saved] = await savedAfter([original], [{ ...original, says: null }]);
    expect(saved).toEqual({ id: 'a', text: 'Comment a', score: 5, thread, says: null });
    expect(await savedAfter([original], [{ ...original, says: null }], [comment('a', 7)])).toEqual([
      { id: 'a', text: 'Comment a', score: 7, thread, says: null },
    ]);
  });

  it('gives nothing for a book no thread named', async () => {
    const cache = new MemoryDiscoverCache();
    expect(await savedThreadWords(cache, key)).toEqual([]);
    expect(await savedThreadWordsOf(cache, [key])).toEqual(new Map());
  });
});

it('takes turns across both writers and keeps up to six comments from one thread and fifteen overall', async () => {
  const group = (id: string, count: number, score: number) =>
    Array.from({ length: count }, (_, index) => ({
      ...comment(`${id}${index}`, score - index),
      ...(id === 'legacy' ? {} : { thread: { id, title: 'The Brass Quay', subreddit: 'fantasy', score } }),
    }));
  const saved = await savedAfter(
    [...group('busy', 12, 100), ...group('legacy', 8, 50)],
    [...group('small', 2, 20), ...group('third', 5, 10), ...group('fourth', 1, 4)],
  );
  expect(saved.map(({ id }) => id)).toEqual([
    'busy0',
    'legacy0',
    'small0',
    'third0',
    'fourth0',
    'busy1',
    'legacy1',
    'small1',
    'third1',
    'busy2',
    'legacy2',
    'third2',
    'busy3',
    'legacy3',
    'third3',
  ]);
  expect((await savedAfter(group('busy', 12, 100))).map(({ id }) => id)).toEqual(['busy0', 'busy1', 'busy2', 'busy3', 'busy4', 'busy5']);
});
