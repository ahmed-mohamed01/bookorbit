import type { DiscoverSection } from '@bookorbit/types';
import { drizzle } from 'drizzle-orm/node-postgres';
import { describe, expect, it, vi } from 'vitest';

import type { LibraryService } from '../library/library.service';
import { DiscoverLearningRepository } from './discover-learning.repository';

function setup() {
  const query = vi.fn<(config: { text: string }, params: unknown[]) => Promise<{ rows: unknown[] }>>().mockResolvedValue({ rows: [] });
  const repository = new DiscoverLearningRepository(drizzle({ client: { query } as never }), {} as LibraryService);
  return { query, repository };
}

const section = (kind: DiscoverSection['kind'], keys: string[]) =>
  ({ id: kind, kind, title: kind, items: keys.map((workKey) => ({ workKey })) }) as unknown as DiscoverSection;

describe('DiscoverLearningRepository', () => {
  it('upserts exposures in work key order, whatever the section order, so two requests lock rows alike', async () => {
    const { query, repository } = setup();
    const now = new Date('2026-12-13T12:00:00Z');
    await repository.recordServed(7, [section('list', ['c', 'a']), section('for_you', ['b', 'a'])], now);
    const [, params] = query.mock.calls[0];
    expect(params.filter((param) => typeof param === 'string' && /^[abc]$/.test(param))).toEqual(['a', 'b', 'c']);
  });

  it('tells finished books from others the reader knows, by library book and by title', async () => {
    const { query, repository } = setup();
    query.mockResolvedValueOnce({
      rows: [
        { id: 1, finished: false, title: null, authors: [] },
        { id: 1, finished: true, title: null, authors: [] },
        { id: 2, finished: false, title: null, authors: [] },
        { id: null, finished: true, title: 'read one', authors: ['A. Writer'] },
        { id: null, finished: false, title: 'read one', authors: ['B. Writer'] },
      ],
    });
    const known = await repository.knownWorks(7, [1, 2], ['Read One']);
    expect(known.ids).toEqual(
      new Map([
        [1, true],
        [2, false],
      ]),
    );
    expect(known.titles.get('read one')).toEqual([
      { title: 'read one', authors: ['A. Writer'], finished: true },
      { title: 'read one', authors: ['B. Writer'], finished: false },
    ]);
    const [{ text }] = query.mock.calls[0];
    expect(text).toContain("in ('read', 'rereading') as finished");
    expect(text).toContain('bool_or(known.finished)');
  });

  it('keys a rating skip by the book itself, not a bare id column the title subquery would bind to another table', async () => {
    const { query, repository } = setup();
    vi.spyOn(repository, 'visibleBookIds').mockResolvedValue(new Set([5]));
    await repository.skipRate({ id: 7 } as never, 5);
    const [{ text }, params] = query.mock.calls[0];
    expect(text).toMatch(/where bm\.book_id = \$3::int/);
    expect(text).not.toMatch(/book_id = "id"/);
    expect(params.slice(0, 3)).toEqual([5, 5, 5]);
  });

  it('writes nothing for an empty page', async () => {
    const { query, repository } = setup();
    await repository.recordServed(7, [], new Date());
    expect(query).not.toHaveBeenCalled();
  });
});
