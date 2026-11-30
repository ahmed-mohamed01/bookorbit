import type { ForkStoryGuideTie, StoryGuideAnchor } from '@bookorbit/types';
import type { StoryAnchors } from '../../../story-guides/pipeline/anchors';
import type { PlusEntityTie } from '../plus-ties';
import { dateTies } from './tie-time';

const anchorOf = (passage: string): StoryGuideAnchor => ({ s: Number(passage.slice(1)), o: 0 });
const anchors = { span: ({ passage }: { passage: string }) => anchorOf(passage) } as unknown as StoryAnchors;
const keys = new Map([
  [1, 'maren'],
  [2, 'alder'],
  [3, 'rook'],
]);

function book(strands: string[]) {
  const timeline = strands.map((strand) => ({ strand, main: 'A', earlier: ['B'], rebase: false }));
  return {
    index: { joinOf: new Map(), unitOf: new Map(strands.map((_, unit) => [`p${unit}`, unit])) },
    timeline,
    strands: { strands: [{ id: 'B' }, { id: 'A' }] },
    order: new Map(),
  } as unknown as Parameters<typeof dateTies>[2];
}

function tie(b: string, passages: string[]): ForkStoryGuideTie {
  const at = anchorOf(passages[0]);
  return {
    key: `maren|works_for|${b}`,
    a: 'maren',
    type: 'works_for',
    b,
    label: 'works for',
    at,
    quotes: [at],
    count: passages.length,
    fixed: false,
  };
}

const kept = (bEntity: number, passages: string[]): PlusEntityTie[] =>
  passages.map((passage) => ({ type: 'works_for', aEntity: 1, bEntity, quote: { passage, offset: 0, text: '' } }));

describe('Story Guide Plus tie dates', () => {
  it('ends an earlier job only at a later reading position and ships the evidence strands', () => {
    const ties = [tie('rook', ['p1']), tie('alder', ['p3'])];
    const dated = dateTies(ties, [{ kept: [...kept(3, ['p1']), ...kept(2, ['p3'])] }], book(['A', 'A', 'B', 'B']), keys, anchors);
    const alder = dated.find(({ b }) => b === 'alder')!;
    expect(alder).toMatchObject({ earlier: true, strands: ['B'] });
    expect(alder).not.toHaveProperty('until');
    expect(dated.find(({ b }) => b === 'rook')).toEqual({ ...ties[0], strands: ['A'] });
  });

  it('keeps the successor as until when it is read after the earlier job', () => {
    const ties = [tie('alder', ['p1']), tie('rook', ['p3'])];
    const dated = dateTies(ties, [{ kept: [...kept(2, ['p1']), ...kept(3, ['p3'])] }], book(['A', 'B', 'A', 'A']), keys, anchors);
    expect(dated.find(({ b }) => b === 'alder')).toMatchObject({ earlier: true, strands: ['B'], until: anchorOf('p3') });
  });

  it('lists every strand when the evidence spans strands', () => {
    const ties = [tie('alder', ['p1', 'p2'])];
    const [dated] = dateTies(ties, [{ kept: kept(2, ['p1', 'p2']) }], book(['A', 'B', 'A']), keys, anchors);
    expect(dated.strands).toEqual(['A', 'B']);
    expect(dated).not.toHaveProperty('earlier');
  });
});
