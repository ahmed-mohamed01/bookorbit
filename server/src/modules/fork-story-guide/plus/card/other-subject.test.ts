import { describe, expect, it } from 'vitest';
import type { StoryMergeResult } from '../../../story-guides/pipeline/story-guide.types';
import type { CardRow, DropCounts } from './card-state';
import { dropOtherSubjects } from './other-subject';

const entity = (id: number, name: string, names: string[] = []) => ({ id, name, names: names.map((text) => ({ text })) });
const merge = {
  entities: [entity(0, 'Maren Voss', ['Maren']), entity(1, 'Orrin'), entity(2, 'Tobin Voss', ['Tobin']), entity(3, 'Saltmere')],
} as unknown as StoryMergeResult;
const row = (id: number, extra: Partial<CardRow> = {}) =>
  ({ id, name: merge.entities[id].name, kind: 'character', tier: 'full', ...extra }) as CardRow;
const run = (answer: unknown[], rows: CardRow[], route = (id: number) => id) => {
  const dropped: DropCounts = {};
  return { kept: dropOtherSubjects(answer, rows, merge, (id) => id !== 3, route, dropped), dropped };
};

describe('dropOtherSubjects', () => {
  it('drops an answer whose line opens with another person', () => {
    const { kept, dropped } = run([{ id: 0, line: 'orrin is the harbour master of Saltmere.', looks: ['grey beard'] }], [row(0)]);
    expect(kept).toEqual([{ id: 0 }]);
    expect(dropped).toEqual({ 'other-subject': 1 });
  });

  it('keeps lines that open with the row, an alias, a place or no name', () => {
    const answer = [
      { id: 0, line: 'Maren is a pilot and Orrin’s rival.' },
      { id: 2, intro: 'A quiet boy who mends nets with Maren.' },
    ];
    expect(run(answer, [row(0), row(2)]).kept).toEqual(answer);
    expect(run([{ id: 0, line: 'Saltmere pilot who crossed Orrin.' }], [row(0)]).kept).toHaveLength(1);
  });

  it('keeps a line that opens with another person in the possessive', () => {
    const answer = [{ id: 2, line: 'Maren’s younger brother who mends nets.', looks: ['freckled'] }];
    expect(run(answer, [row(2)]).kept).toEqual(answer);
    expect(run([{ id: 2, line: "Maren's younger brother." }], [row(2)]).kept[0]).toHaveProperty('line');
  });

  it('keeps a persona line that opens with its wearer and a joined member', () => {
    const persona = row(1, { guise: { type: 'persona', of: [{ id: 0, name: 'Maren Voss', names: [] }], revealed: false, starts: false } });
    expect(run([{ id: 1, line: 'Maren’s cover as a salt buyer.' }], [persona]).kept).toEqual([{ id: 1, line: 'Maren’s cover as a salt buyer.' }]);
    expect(run([{ id: 0, line: 'Tobin, now known as Maren.' }], [row(0)], (id) => (id === 2 ? 0 : id)).kept[0]).toHaveProperty('line');
  });
});
