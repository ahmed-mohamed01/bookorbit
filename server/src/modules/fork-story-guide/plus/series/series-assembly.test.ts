import { rekeySeries } from './series-rekey';

import { syntheticNames, syntheticText } from '../../../story-guides/pipeline/step-context.testing';
import { StoryAnchors } from '../../../story-guides/pipeline/anchors';
import { addFictionCards, composeFictionCards } from '../card/assemble-cards';
import { mergePlusNames } from '../plus-merge';
import { applyPlusReview } from '../plus-review';
import type { PlusStoryGuidePayload } from '../passage-count';
import type { CardEvent } from '../card/card-events';
import type { CardState, CardUnitResult } from '../card/card-state';

it('makes a carried scar and line visible at the first appearance with the original chapter', () => {
  const sentence = 'Tavi Mora arrives by boat.';
  const text = syntheticText([['The harbor is quiet.'], [sentence]]);
  for (const chapter of text.chapters)
    chapter.lines = text.passages.filter(({ s }) => s === chapter.s).map(({ start, text }) => ({ at: start, text }));
  const merge = mergePlusNames(text.passages, syntheticNames(text, { c2p1: [['Tavi Mora']] }));
  const review = applyPlusReview([], merge, text);
  const origin = { book: 2, chapter: 'The Rope', at: { s: 0, end: true as const } };
  const state: CardState = {
    tier: 'full',
    appearances: 3,
    seenPresent: true,
    carried: true,
    texts: { line: { text: 'Tavi Mora is a sailor.', from: -1, origin } },
    lists: { looks: [{ text: 'Rope scar on left palm', from: -1, era: 'present', origin }] },
  };
  const book = composeFictionCards(text, merge, review, [], true, 'en', undefined, [], {
    seedOpenings: new Map([[1, new Map([[0, state]])]]),
    position: 3,
  });
  const payload = {
    builtAt: 'fixture',
    entities: [
      {
        key: 'tavi-mora',
        name: 'Tavi Mora',
        kind: 'character',
        names: [],
        lines: [{ text: 'Tavi Mora is a sailor.', through: { s: 1, end: true } }],
        joins: [],
      },
    ],
    ties: [],
  } as unknown as PlusStoryGuidePayload;
  const anchors = new StoryAnchors(text, new Map(text.passages.map(({ s, text }) => [s, text])));
  const [entity] = addFictionCards(payload, book, merge, anchors).entities;
  expect(entity.card?.sections.find(({ id }) => id === 'looks')?.facts).toMatchObject([{ from: { s: 1, end: true }, origin }]);
  expect(entity.lines[0]).toMatchObject({ through: { s: 1, end: true }, origin });
});

it('gives a same-book cause its chapter, and the event quote as the landing when the quote was found', () => {
  const sentence = 'Tavi Mora arrives by boat.';
  const text = syntheticText([['The harbor is quiet.'], [sentence]]);
  for (const chapter of text.chapters)
    chapter.lines = text.passages.filter(({ s }) => s === chapter.s).map(({ start, text }) => ({ at: start, text }));
  const merge = mergePlusNames(text.passages, syntheticNames(text, { c2p1: [['Tavi Mora']] }));
  const review = applyPlusReview([], merge, text);
  const event = (n: number, quote: CardEvent['quote']): CardEvent => ({
    n,
    unit: 1,
    text: sentence,
    who: [0],
    where: null,
    quote,
    weight: 3,
    era: 'present',
  });
  const result: CardUnitResult = {
    unit: 1,
    era: 'present',
    changes: [],
    events: [event(1, { passage: 'c2p1', offset: 0, text: 'Tavi Mora arrives' }), event(2, null)],
    raw: [],
    dropped: {},
  };
  const state: CardState = {
    tier: 'full',
    appearances: 3,
    seenPresent: true,
    carried: true,
    texts: {},
    lists: {
      looks: [
        { text: 'Rope scar on left palm', from: -1, era: 'present', cause: { id: 1, text: sentence } },
        { text: 'Wet to the knees', from: -1, era: 'present', cause: { id: 2, text: sentence } },
      ],
    },
  };
  const book = composeFictionCards(text, merge, review, [result], true, 'en', undefined, [], {
    seedOpenings: new Map([[1, new Map([[0, state]])]]),
    position: 3,
  });
  const payload = {
    builtAt: 'fixture',
    entities: [{ key: 'tavi-mora', name: 'Tavi Mora', kind: 'character', names: [], lines: [], joins: [] }],
    ties: [],
  } as unknown as PlusStoryGuidePayload;
  const raw = text.passages.map((passage) => passage.text).join('');
  const anchors = new StoryAnchors(text, new Map(text.chapters.map(({ s }) => [s, raw])));
  const [entity] = addFictionCards(payload, book, merge, anchors).entities;
  const causes = entity.card?.sections.find(({ id }) => id === 'looks')?.facts?.map(({ cause }) => cause);
  const origin = { book: 3, chapter: 'ch. 2', at: { s: 1, end: true } };
  expect(causes).toEqual(
    expect.arrayContaining([
      { id: 1, text: sentence, book: 3, origin: { ...origin, open: { s: 1, o: 20, q: 'Tavi Mora arrives' } } },
      { id: 2, text: sentence, book: 3, origin },
    ]),
  );
});

it('rekeys all structured references to entities and joins without changing prose', () => {
  const at = { s: 0, end: true };
  const record = { about: [], timeline: [] };
  const entity = {
    key: 'pilot',
    name: 'Tavi Mora',
    joins: [{ key: 'sailor', name: 'Tavi' }],
    guise: { type: 'persona', from: at, of: [{ key: 'sailor', from: at }] },
    card: { v: 1, tier: 'full', sections: [{ id: 'bonds', type: 'facts', facts: [{ text: 'sailor: an ally', from: at }] }] },
  };
  const payload = {
    entities: [entity],
    ties: [{ key: 'pilot|protects|sailor', a: 'pilot', b: 'sailor', type: 'protects' }],
    events: [{ who: ['pilot', 'sailor'], where: 'sailor' }],
    links: [{ a: 'pilot', b: 'sailor' }],
    chronicle: { entities: { pilot: record, sailor: record }, joins: { sailor: at }, pairs: { 'pilot|sailor': [] } },
  } as unknown as PlusStoryGuidePayload;
  const next = rekeySeries(
    payload,
    new Map([
      ['pilot', { key: 'mora', since: 1 }],
      ['sailor', { key: 'tavi', since: 2 }],
    ]),
  );
  expect(next.entities[0]).toMatchObject({
    key: 'mora',
    since: 1,
    joins: [{ key: 'tavi', since: 2 }],
    guise: { of: [{ key: 'tavi' }] },
    card: entity.card,
  });
  expect(next.ties[0]).toMatchObject({ key: 'mora|protects|tavi', a: 'mora', b: 'tavi' });
  expect(next.events).toEqual([{ who: ['mora', 'tavi'], where: 'tavi' }]);
  expect(next.links).toEqual([{ a: 'mora', b: 'tavi' }]);
  expect(next.chronicle).toEqual({ entities: { mora: record, tavi: record }, joins: { tavi: at }, pairs: { 'mora|tavi': [] } });
});
