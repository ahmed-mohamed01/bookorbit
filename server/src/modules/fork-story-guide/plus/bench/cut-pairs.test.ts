import type { StoryGuideEntity, StoryGuideLine } from '@bookorbit/types';
import type { PlusStoryGuidePayload } from '../passage-count';
import { buildCutPairs } from './cut-pairs';

function entity(name: string, s: number, o: number, extra: Partial<StoryGuideEntity> & { passageCount?: number } = {}) {
  return {
    key: name,
    name,
    kind: 'character' as const,
    fixed: false,
    joins: [],
    names: [{ text: name, at: { s, o, q: name } }],
    lines: [],
    ...extra,
  };
}

function payload(entities: PlusStoryGuidePayload['entities']): PlusStoryGuidePayload {
  return {
    entities,
    format: 1,
    textKey: 'key',
    pipeline: 'test',
    builtAt: '',
    language: 'en',
    models: {},
    coverage: 1,
    fixesRevision: 0,
    sections: [],
    ties: [],
  };
}

describe('cut pairs', () => {
  it('matches visible aliases, ranks by passage count, and blinds dated cards deterministically', () => {
    const through = { s: 1, o: 10, q: 'Ada' };
    const profiles: StoryGuideLine[] = [
      { through: { s: 0, end: true }, text: 'Early profile' },
      { through, text: 'At cut' },
      { through: { s: 1, end: true }, text: 'Later profile' },
    ];
    const a = payload([
      entity('Cara', 1, 0, { passageCount: 10 }),
      entity('Ada', 0, 0, { passageCount: 4, profiles }),
      entity('Future', 1, 11, { passageCount: 20 }),
    ]);
    const b = payload([
      entity('Ada Vale', 0, 0, {
        names: [
          { text: 'Ada Vale', at: { s: 0, o: 0, q: 'Ada Vale' } },
          { text: 'Ada', at: through },
        ],
        lines: [
          { through: { s: 0, end: true }, text: 'Early line' },
          { through: { s: 1, end: true }, text: 'Later line' },
        ],
      }),
      entity('Cara', 1, 0),
      entity('Future', 1, 0),
    ]);
    const cut = { s: 1, o: 10 };
    const result = buildCutPairs(a, b, cut, 1, 'seed', 'Book');
    expect(result).toEqual(buildCutPairs(a, b, cut, 1, 'seed', 'Book'));
    expect(result).toMatchObject({ visibleA: 2, visibleB: 3, pairs: [{ id: 'Book:Ada', book: 'Book', name: 'Ada', kind: 'character' }] });
    const sides = result.key['Book:Ada'];
    expect(result.pairs[0].X.description).toBe(sides.X === 'a' ? 'At cut' : 'Early line');
    expect(result.pairs[0].Y.description).toBe(sides.Y === 'a' ? 'At cut' : 'Early line');
    const later = buildCutPairs(a, b, { s: 2, o: 0 }, 3, 'seed', 'Book');
    expect(later.pairs).toHaveLength(1);
    expect(later.pairs.find(({ id }) => id === 'Book:Ada')?.[sides.X === 'a' ? 'X' : 'Y'].description).toBe('Later profile');
  });
});
