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

  it('checks ratings, attempts and manual status changes in one SQL round trip', async () => {
    const { query, repository } = setup();
    const since = new Date('2026-12-13T12:00:00Z');
    query.mockResolvedValueOnce({ rows: [{ changed: false }] });
    await expect(repository.opinionsChangedSince(7, since)).resolves.toBe(false);
    expect(query).toHaveBeenCalledOnce();
    const [[queryConfig, params]] = query.mock.calls;
    const text = queryConfig.text.replace(/\s+/g, ' ');
    const [ratings, attempts, status] = text.split('exists (').slice(1);
    expect(ratings).toMatch(/from "user_book_ratings".*"user_id" = \$1.*"updated_at" > \$2::timestamptz/);
    expect(attempts).toMatch(/from "reading_attempts".*"user_id" = \$3.*"created_at" > \$4::timestamptz or .*"updated_at" > \$5::timestamptz/);
    expect(status).toMatch(/from "user_book_status".*"user_id" = \$6.*"source" = \$7.*"updated_at" > \$8::timestamptz/);
    expect(status).not.toMatch(/"status" in|"finished_at"|"started_at"/);
    const at = since.toISOString();
    expect(params).toEqual([7, at, 7, at, at, 7, 'manual', at]);
    query.mockClear().mockResolvedValueOnce({ rows: [{ changed: true }] });
    await expect(repository.opinionsChangedSince(7, since)).resolves.toBe(true);
    expect(query).toHaveBeenCalledOnce();
  });

  it('counts only four cards in personal rows as shown and never starts a rest', async () => {
    const { query, repository } = setup();
    const now = new Date('2026-12-13T12:00:00Z');
    await repository.recordServed(7, [section('for_you', ['a', 'b', 'c', 'd', 'e']), section('award', ['f']), section('list', ['g'])], now);
    const [{ text }, params] = query.mock.calls[0];
    const shown = ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((key) => params[params.indexOf(key) + 1]);
    expect(shown).toEqual([1, 1, 1, 1, 0, 0, 0]);
    expect(text.split('do update')[1]).not.toContain('rest_until');
    expect(text).toContain('"discover_exposures"."shown_days" + 1');
  });

  it('keeps a long-shown book in rotation and recovers sooner for stronger matches', async () => {
    const { query, repository } = setup();
    const shown = '2026-12-13';
    query.mockResolvedValue({ rows: [['a', shown]] });
    const factorOn = (day: number) => repository.exposures(7, new Date(`2026-12-${day}T12:00:00Z`), ['a']);
    const first = await factorOn(13);
    expect(first('a', 1)).toBe(1);
    expect(first('unseen', 1)).toBe(1);
    const nextDay = await factorOn(14);
    expect(nextDay('a', 1)).toBeGreaterThan(0);
    expect(nextDay('a', 1)).toBeLessThan(1);
    const twoDaysLater = await factorOn(15);
    expect(twoDaysLater('a', 1)).toBe(1);
    expect(twoDaysLater('a', 0)).toBeLessThan(1);
    expect((await factorOn(19))('a', 0)).toBe(1);
    const [{ text }, params] = query.mock.calls[0];
    expect(text).not.toMatch(/rest_until|shown_days/);
    expect(params).toEqual([7, 'a']);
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
