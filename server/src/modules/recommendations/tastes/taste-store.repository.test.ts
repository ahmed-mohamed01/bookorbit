import { drizzle } from 'drizzle-orm/node-postgres';
import { describe, expect, it, vi } from 'vitest';

import type { SavedTaste } from './taste-identity';
import { TasteStoreRepository, type StoredTastes } from './taste-store.repository';

const at = new Date('2026-12-28T12:00:00Z');
const taste = (id: string, hidden: boolean): SavedTaste => ({
  id,
  name: id,
  shares: '',
  strength: 1,
  core: [],
  also: [],
  hidden,
  namedFor: null,
});
const stored = (...tastes: SavedTaste[]): StoredTastes => ({ tastes, alone: [], unknown: [] });

function setup(saved?: StoredTastes) {
  const query = vi.fn((config: { text: string }, params: unknown[]) => {
    void params;
    return Promise.resolve({ rows: config.text?.startsWith('select') && saved ? [[7, saved, at.toISOString()]] : [] });
  });
  const sent = (start: string) =>
    query.mock.calls.filter(([config]) => config.text?.startsWith(start)).map(([{ text }, params]) => ({ text, params }));
  return { store: new TasteStoreRepository(drizzle({ client: { query } as never })), sent };
}

describe('TasteStoreRepository', () => {
  it('saves a build, keeping a taste hidden while it ran', async () => {
    const { store, sent } = setup(stored(taste('a', true), taste('gone', true)));
    const saved = await store.save(7, stored(taste('a', false), taste('b', false)), at);
    expect(saved.tastes.map(({ id, hidden }) => [id, hidden])).toEqual([
      ['a', true],
      ['b', false],
    ]);
    expect(sent('select')[0].text).toMatch(/"user_id" = \$1 for update$/);
    const [insert] = sent('insert');
    expect(insert.text).toContain('on conflict ("user_id") do update');
    expect(JSON.parse(insert.params[1] as string)).toEqual({ ...stored(taste('a', true), taste('b', false)), resting: [taste('gone', true)] });
  });

  it('rests a hidden taste a build did not find until one does', async () => {
    const { store } = setup({ ...stored(taste('a', false), taste('b', true)), resting: [taste('c', true), taste('d', true)] });
    const saved = await store.save(7, stored(taste('c', true)), at);
    expect(saved.tastes.map(({ id }) => id)).toEqual(['c']);
    expect(saved.resting!.map(({ id }) => id)).toEqual(['b', 'd']);
  });

  it('hides only a taste of this reader', async () => {
    const { store, sent } = setup(stored(taste('a', false)));
    expect(await store.setHidden(7, 'a', true)).toEqual(taste('a', true));
    expect(sent('update')).toHaveLength(1);
    expect(sent('update')[0].params).toContain(7);
    expect(await store.setHidden(7, 'other', true)).toBeNull();
    expect(sent('update')).toHaveLength(1);
    expect(await setup().store.setHidden(8, 'a', true)).toBeNull();
    expect(await setup().store.find(8)).toBeNull();
  });
});
