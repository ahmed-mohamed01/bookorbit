import { expect, it, vi } from 'vitest';
import { nameKey, namesConflict } from '../../story-guides/pipeline/name-text';
import { syntheticNames, syntheticText, type SyntheticEntry } from '../../story-guides/pipeline/step-context.testing';
import { ENGLISH_STORY_LEXICON } from '../../story-guides/pipeline/story-lexicon';
import { mergePlusNames } from './plus-merge';
import { applyPlusReview, familyConflicts } from './plus-review';

it('keeps family candidate checks bounded along a chain with no shared surnames', () => {
  const count = 300;
  const names = Array.from({ length: count }, (_, i) => `Person${i}${i % 2 ? ` Surname${i}` : ''}`);
  const text = syntheticText([names.map((name) => `${name} arrived.`)]);
  const entries = Object.fromEntries(text.passages.map(({ id }, i) => [id, [[names[i]]] as SyntheticEntry[]]));
  const merge = mergePlusNames(text.passages, syntheticNames(text, entries), ENGLISH_STORY_LEXICON);
  expect(merge.entities).toHaveLength(count);
  merge.variants = Array.from({ length: count - 1 }, (_, i) => [i, i + 1]);

  const some = Array.prototype.some;
  let checks = 0;
  const spy = vi.spyOn(Array.prototype, 'some').mockImplementation(function (this: unknown[], ...args: Parameters<typeof some>) {
    checks++;
    return some.apply(this, args);
  });
  const review = (() => {
    try {
      return applyPlusReview([], merge, text);
    } finally {
      spy.mockRestore();
    }
  })();
  expect(review.cast).toHaveLength(1);
  expect(review.cast[0].members).toHaveLength(count);
  expect(checks).toBeLessThan(count * 10);
});

function reviewFixture(chapters: string[][], entries: Record<string, SyntheticEntry[]>) {
  const text = syntheticText(chapters);
  const merge = mergePlusNames(text.passages, syntheticNames(text, entries), ENGLISH_STORY_LEXICON);
  const id = (name: string) => merge.entities.find((entity) => entity.name === name)!.id;
  return { text, merge, id };
}

it.each([
  ['Ned Stark', 'Eddard Stark', 'Ned', 'Eddard', 'Ned Stark was really Eddard Stark'],
  ['Bob Hale', 'Robert Hale', 'Bob', 'Robert', 'Bob Hale, whose real name was Robert Hale'],
  ['Bill Hale', 'William Hale', 'Bill', 'William', 'Bill Hale and William Hale were one man'],
  ['Jack Hale', 'John Hale', 'Jack', 'John', 'Jack Hale, also known as John Hale'],
])('joins %s and %s at the direct identity reveal', (short, full, shortFirst, fullFirst, reveal) => {
  const { text, merge, id } = reviewFixture(
    [
      [`${short} arrived.`, `${full} stayed away.`],
      [`${short} was ${full}'s neighbor.`, `${reveal}.`],
    ],
    { c1p1: [[short, [shortFirst]]], c1p2: [[full, [fullFirst]]] },
  );
  const ids = [id(short), id(full)];
  const review = applyPlusReview([{ ids, from: 2, modelFrom: 2 }], merge, text);
  expect(review.cast).toHaveLength(1);
  expect(review.joins).toMatchObject([{ chapter: 2, reveal: true, at: { passage: 'c2p2', text: reveal } }]);
});

it('lets a dated alias naming the other endpoint through the family guard', () => {
  const { text, merge, id } = reviewFixture([['Ned Stark arrived.', 'Eddard Stark stayed away.'], ['They called him Ned Stark.']], {
    c1p1: [['Ned Stark', ['Ned']]],
    c1p2: [['Eddard Stark', ['Eddard']]],
  });
  const a = id('Eddard Stark');
  const b = id('Ned Stark');
  const alias = 'Ned Stark';
  merge.aliasEvidence[a] = [
    ...(merge.aliasEvidence[a] ?? merge.entities[a].names),
    { key: nameKey(alias), text: alias, at: { passage: 'c2p1', offset: 'They called him '.length, text: alias } },
  ];
  const review = applyPlusReview([{ ids: [a, b], from: 2, modelFrom: 2 }], merge, text);
  expect(review.cast).toHaveLength(1);
  expect(review.joins).toMatchObject([{ chapter: 2, reveal: true, at: { passage: 'c2p1' } }]);
});

it('lets an attested abbreviation through the family guard', () => {
  const { text, merge, id } = reviewFixture([['Robert Hale arrived.', 'Bob Hale signed as RH.'], ['Robert Hale (RH) signed.']], {
    c1p1: [['Robert Hale', ['Robert']]],
    c1p2: [['RH', ['Bob', 'Bob Hale']]],
    c2p1: [['Robert Hale'], ['RH']],
  });
  const abbreviation = id('RH');
  const expansion = id('Robert Hale');
  expect(merge.abbreviations).toMatchObject([{ abbreviation, expansion }]);
  const review = applyPlusReview([], merge, text);
  expect(review.cast).toMatchObject([{ id: expansion, members: [expansion, abbreviation] }]);
  expect(review.joins).toMatchObject([{ member: abbreviation, chapter: 2, reveal: true }]);
});

it('keeps Calo and Galdo split across surname and collective-term bridges and co-mentions', () => {
  const { text, merge, id } = reviewFixture(
    [['Calo Sanza arrived.', 'Galdo Sanza stayed away.', 'Sanza twins returned.', 'Sanza returned.'], ['Calo Sanza met Galdo Sanza.']],
    { c1p1: [['Calo Sanza', ['Calo']]], c1p2: [['Galdo Sanza', ['Galdo']]], c1p3: [['Sanza twins']], c1p4: [['Sanza']] },
  );
  const a = id('Calo Sanza');
  const b = id('Galdo Sanza');
  const twins = id('Sanza twins');
  const surname = id('Sanza');
  merge.variants = [
    [a, twins],
    [b, twins],
    [a, surname],
    [b, surname],
  ];
  const review = applyPlusReview([{ ids: [a, b], from: 2, modelFrom: 2 }], merge, text);
  const calo = review.cast.find(({ members }) => members.includes(a));
  expect(calo?.members).toContain(twins);
  expect(calo?.members).not.toContain(b);
});

it('matches an unindexed family check on mixed components', () => {
  const family = (names: [string, boolean][]) => {
    const indexed = new Map<string, { words: string[]; namedByFirst: boolean }[]>();
    for (const [name, namedByFirst] of names) {
      const words = name.split(' ');
      const surname = words.at(-1)!;
      indexed.set(surname, [...(indexed.get(surname) ?? []), { words, namedByFirst }]);
    }
    return indexed;
  };
  const components = [
    family([
      ['calo sanza', true],
      ['carl reed', false],
      ['mara reed', true],
    ]),
    family([
      ['galdo sanza', true],
      ['mara vale', true],
    ]),
    family([
      ['mara elin reed', false],
      ['cal sanza', false],
    ]),
    family([
      ['carl reed', false],
      ['sara vale', false],
    ]),
    family([
      ['ellen dale', false],
      ['ira vale', false],
    ]),
    family([]),
  ];
  const unindexed = (a: (typeof components)[number], b: (typeof components)[number]) =>
    [...a.values()]
      .flat()
      .some((x) =>
        [...b.values()]
          .flat()
          .some((y) => (x.namedByFirst || y.namedByFirst) && x.words.at(-1) === y.words.at(-1) && namesConflict(x.words, y.words)),
      );
  for (const a of components) for (const b of components) expect(familyConflicts(a, b)).toBe(unindexed(a, b));
});
