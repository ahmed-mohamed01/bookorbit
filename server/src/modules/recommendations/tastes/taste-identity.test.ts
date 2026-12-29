import { describe, expect, it } from 'vitest';

import { MAX_TASTES } from './taste-constants';
import { keepIdentity, withinLimit, type FreshTaste, type SavedTaste } from './taste-identity';

const works = (keys: string) =>
  keys.split('').map((key) => ({ key, title: `Title ${key}`, authors: ['A Writer'], seriesName: null, audibleId: null, nearness: 1 }));
const fresh = (keys: string, before: SavedTaste | null = null): FreshTaste => ({ strength: 1, core: works(keys), also: [], before });
const old = (id: string, keys: string, change: Partial<SavedTaste> = {}): SavedTaste => ({
  strength: 1,
  core: works(keys),
  also: [],
  id,
  name: `Name ${id}`,
  shares: `Shares ${id}`,
  hidden: false,
  namedFor: keys.split(''),
  ...change,
});

describe('taste identity', () => {
  it('keeps the id, name and hidden mark of the taste it carries on', () => {
    const [kept, made] = keepIdentity([fresh('abcx', old('1', 'abcd', { hidden: true })), fresh('pq')]);
    expect(kept).toMatchObject({ id: '1', name: 'Name 1', shares: 'Shares 1', hidden: true, namedFor: ['a', 'b', 'c', 'd'] });
    expect(kept.core.map(({ key }) => key)).toEqual(['a', 'b', 'c', 'x']);
    expect(kept).not.toHaveProperty('before');
    expect(made).toMatchObject({ name: '', hidden: false, namedFor: null });
    expect(made.id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('keeps the twelve strongest beside every hidden one', () => {
    const tastes = Array.from({ length: 30 }, (_, i) => old(String(i), 'ab', { hidden: i % 2 === 0 }));
    const kept = withinLimit(tastes);
    expect(kept.filter(({ hidden }) => hidden)).toHaveLength(15);
    expect(kept.filter(({ hidden }) => !hidden).map(({ id }) => id)).toEqual(Array.from({ length: MAX_TASTES }, (_, i) => String(i * 2 + 1)));
  });

  it('asks for a new name once over half the books it was named for are gone', () => {
    const named = { namedFor: ['a', 'b', 'c', 'd'] };
    expect(keepIdentity([fresh('abxy', old('1', 'abxy', named))])[0].namedFor).toEqual(named.namedFor);
    expect(keepIdentity([fresh('awxy', old('1', 'awxy', named))])[0]).toMatchObject({ id: '1', namedFor: null });
  });
});
