import { Logger } from '@nestjs/common';
import type { ForkStoryGuideCard, ForkStoryGuideEvent, StoryGuideAnchor, StoryGuideEntityKind } from '@bookorbit/types';
import { compareAnchors } from '../../story-guides/fixes/apply-fixes';
import type { LineNames } from '../../story-guides/pipeline/lines-step';
import { splitWords } from '../../story-guides/pipeline/name-text';
import type { StoryGuideSubject } from '../../story-guides/pipeline/story-guide-subject';
import { fakeStepContext, syntheticNames, syntheticText, type SyntheticEntry } from '../../story-guides/pipeline/step-context.testing';
import type { StoryReviewResult } from '../../story-guides/pipeline/story-guide.types';
import type { StoryTextSource } from '../../story-guides/pipeline/text-step';
import { buildStoryGuideCut } from '../story-recap.core';
import { replayCardPayload } from './bench/card-replay';
import { matchingCardEvents, renderCardDescription } from './bench/card-description';
import { guardEvents, recordedEvents } from './card/card-events';
import { cardTier, LATELY_STALE_UNITS, type CardEra } from './card/card-fields';
import {
  applyCardChange,
  composeCard,
  contentWords,
  trimFactAtClause,
  guardCards,
  openingCheckDue,
  replayCards,
  type CardRow,
  type CardUnitResult,
} from './card/card-state';
import { cardRowPrompt } from './card/card-step';
import { guardPortrait, PORTRAIT_CHECK_SYSTEM, PORTRAIT_SYSTEM, portraitRequest, sentencesOf } from './card/portrait';
import { createPlusStoryGuidePipeline } from './create-plus-pipeline';
import { nonCharacterCardsStep } from './non-character-cards';
import { mergePlusNames } from './plus-merge';
import type { PlusStoryGuidePayload } from './passage-count';
import { peopleCardStep } from './card/people-step';
import { runPeopleWithOpenings } from './card/openings.testing';
import { plusProfilesStep } from './plus-profiles';
import { applyPlusReview, plusReviewStep, type PlusReviewResult } from './plus-review';

const checkedPortrait = '{"unsupported":[]}';
const portraitPoints = (text: string, evidence = ['d1']) =>
  JSON.stringify({ defining: null, points: sentencesOf(text).map((sentence) => ({ text: sentence.trim(), evidence })) });

const maren: CardRow = { id: 0, name: 'Maren', kind: 'character', tier: 'full' };
const known: LineNames = {
  visible: [{ text: 'Tobin', pattern: /\bTobin\b/gu }],
  later: [{ text: 'Ivara', pattern: /\bIvara\b/gu }],
};
function apply(unit: number, answer: unknown[], cards = replayCards([]).cards, era: CardEra = 'present', rows = [maren], exempt = new Set<number>()) {
  const dropped = {};
  const changes = guardCards(rows, answer, cards, era, known, exempt, dropped);
  const result: CardUnitResult = { unit, era, changes, events: [], dropped, raw: [[JSON.stringify(answer)]] };
  for (const change of changes) applyCardChange(cards, change, unit, era);
  return result;
}

function scene(chapters: string[][], entries: Record<string, SyntheticEntry[]>, parts?: Record<number, number[]>) {
  const text = syntheticText(chapters, parts);
  for (const chapter of text.chapters) {
    chapter.lines = text.passages.filter((passage) => passage.chapter === chapter.number).map(({ start, text }) => ({ at: start, text }));
  }
  const names = syntheticNames(text, entries);
  const merge = mergePlusNames(text.passages, names);
  const review = applyPlusReview([], merge, text);
  const sections = text.chapters.map(({ s, start, end }) => ({ s, title: null, chars: end - start, start, end, words: 1, h: 'hash' }));
  const read = vi.fn<StoryTextSource['read']>().mockResolvedValue({
    key: 'key',
    sections,
    book: {
      sections: text.chapters.map(({ s, start }) => ({
        index: s,
        text:
          ' '.repeat(start) +
          text.passages
            .filter((passage) => passage.s === s)
            .map(({ text }) => text)
            .join(''),
      })),
    },
  });
  return { read, sections, results: { text: { book: text }, names: Object.fromEntries(names), merge: { book: merge }, review: { cast: review } } };
}

describe('Story Guide Plus batch 5', () => {
  it('replays field deltas and keeps retired facts dated', () => {
    const cards = replayCards([]).cards;
    const first = apply(0, [{ id: 0, line: 'A river pilot', looks: ['rough silver hair'] }], cards);
    const second = apply(1, [{ id: 0, lately: 'Waiting for the tide.', gone: ['L1', 'L7'], looks: ['copper spectacles'] }], cards);
    expect(second.dropped).toEqual({ 'invalid-gone': 1 });
    expect(second.changes[0].texts).toEqual({ lately: 'Waiting for the tide.' });
    expect(replayCards(JSON.parse(JSON.stringify([second, first]))).cards).toEqual(cards);
    expect(cards.get(0)?.lists.looks).toEqual([
      { text: 'rough silver hair', from: 0, until: 1, era: 'present' },
      { text: 'copper spectacles', from: 1, era: 'present' },
    ]);
  });

  it('caps the bond window, replaces matching names, and protects present bonds in earlier units', () => {
    const cards = replayCards([]).cards;
    const initial = [
      'Tobin Voss: younger brother she raised',
      'Orrin Voss: younger brother she raised',
      'Nessa Pike: sworn rival',
      'Dain Reed: former mentor',
      'Sella Pine: old business partner',
      'Iven Buck: cousin',
    ];
    expect(
      apply(
        0,
        [
          {
            id: 0,
            bonds: [
              'Ivara: her sister',
              'Tobin',
              'Tobin:',
              'Perrin: a loyal cousin who also works as a guide for the harbour',
              ...initial,
              'Rell: uncle',
            ],
          },
        ],
        cards,
      ).dropped,
    ).toEqual({ 'names-later-entity': 1, 'invalid-bond': 2, 'too-long': 1 });
    expect(cards.get(0)?.lists.bonds.map(({ text }) => text)).toEqual([...initial, 'Rell: uncle']);

    const replacement = 'Tobin Voss: estranged younger brother';
    expect(apply(1, [{ id: 0, bonds: [replacement] }], cards).changes[0]).toMatchObject({
      add: [{ field: 'bonds', text: replacement }],
      retire: [{ field: 'bonds', index: 0 }],
    });
    const prompt = cardRowPrompt(maren, cards, false);
    expect(prompt).toContain('Tobin Voss: estranged younger brother');
    expect(prompt).toContain('Rell: uncle');
    expect(prompt.match(/\bB\d+ /g)).toHaveLength(6);
    const rell = prompt.match(/(B\d+) Rell: uncle/)![1];
    expect(apply(2, [{ id: 0, gone: [rell], bonds: [initial[0]] }], cards, 'earlier').dropped).toEqual({ era: 2 });
    const ended = apply(3, [{ id: 0, gone: [rell] }], cards);
    expect(ended.changes[0].retire).toEqual([{ field: 'bonds', index: 6 }]);
    expect(apply(4, [{ id: 0, bonds: ['Tev Mire: devoted childhood friend'] }], cards, 'earlier').changes[0].add).toEqual([
      { field: 'bonds', text: 'Tev Mire: devoted childhood friend', era: 'earlier' },
    ]);
  });

  it('guards cast names and 60% of words, exempts a turning point and ignores 90% similarity', () => {
    const line = 'Tobin guided lantern barges through northern channels, carrying winter grain and medicine.';
    const cards = replayCards([]).cards;
    apply(0, [{ id: 0, line }], cards);
    apply(1, [], cards);
    expect(apply(2, [{ id: 0, line: line.replace('Tobin', 'Maren') }], cards).dropped).toEqual({ 'lost-facts': 1 });
    expect(apply(3, [{ id: 0, line: 'Tobin inherited the charter and moved inland.' }], cards).dropped).toEqual({ 'lost-facts': 1 });
    expect(apply(4, [{ id: 0, line: line.replace('guided', 'steered') }], cards).dropped).toEqual({ similar: 1 });
    const changed = apply(5, [{ id: 0, line: 'Maren inherited the harbour charter.' }], cards, 'present', [maren], new Set([0]));
    expect(changed.changes[0].texts).toEqual({ line: 'Maren inherited the harbour charter.' });
  });

  describe('opening checks', () => {
    const line = 'Tobin guided lantern barges through northern channels, carrying winter grain and medicine.';
    const checked: CardRow = { ...maren, recheck: true };

    function opening() {
      const cards = replayCards([]).cards;
      apply(0, [{ id: 0, line }], cards);
      apply(1, [], cards);
      return cards;
    }

    it('replaces a locked line', () => {
      const cards = opening();
      const corrected = 'Maren Voss is a Saltmere harbour pilot.';
      const { changes, dropped } = apply(2, [{ id: 0, line: corrected }], cards, 'present', [checked]);
      expect.soft(dropped).toEqual({});
      expect.soft(changes[0].texts?.line).toBe(corrected);
      expect.soft(changes[0].rechecked).toBe(true);
      expect(cards.get(0)?.rechecked).toBe(true);
    });

    it('records agreement without changing the opening', () => {
      const cards = opening();
      const { changes, dropped } = apply(2, [{ id: 0, line: line.replace('guided', 'steered') }], cards, 'present', [checked]);
      expect(dropped).toEqual({ similar: 1 });
      expect(changes[0].texts).toBeUndefined();
      expect(changes[0].rechecked).toBe(true);
    });

    it('records an unanswered check and keeps the old text', () => {
      const cards = opening();
      const { changes } = apply(2, [], cards, 'present', [checked]);
      expect(changes[0].clear).toBeUndefined();
      expect(cards.get(0)?.texts.line).toEqual({ text: line, from: 0 });
      expect(changes[0].rechecked).toBe(true);
    });

    it('is due from the third appearance on a present card with an opening', () => {
      const card = opening().get(0)!;
      expect(openingCheckDue(undefined, 'present')).toBe(false);
      for (const appearances of [0, 1]) expect(openingCheckDue({ ...card, appearances }, 'present')).toBe(false);
      expect(openingCheckDue(card, 'present')).toBe(true);
      expect(openingCheckDue({ ...card, appearances: 3 }, 'present')).toBe(true);
      expect(openingCheckDue({ ...card, rechecked: true }, 'present')).toBe(false);
      expect(openingCheckDue(card, 'earlier')).toBe(false);
      expect(openingCheckDue({ ...card, seenPresent: false }, 'present')).toBe(false);
      expect(openingCheckDue({ ...card, texts: {} }, 'present')).toBe(false);
    });

    it('marks the row and hides its opening while showing its facts', () => {
      const cards = opening();
      const card = cards.get(0)!;
      card.texts.intro = { text: 'A pilot who knows the bar.', from: 0 };
      card.lists.bonds = [{ text: 'Tobin: former mentor', from: 0, era: 'present' }];
      const prompt = cardRowPrompt(checked, cards, false);
      expect.soft(prompt).toContain('| check opening');
      expect.soft(prompt).not.toContain('line: ');
      expect.soft(prompt).not.toContain('intro: ');
      expect(prompt).toContain('B1 Tobin: former mentor');
      expect(cardRowPrompt({ ...checked, tier: 'brief' }, cards, false)).not.toContain('intro: ');
    });

    it('replays the check flag and preserves the shape of older results', () => {
      const cards = replayCards([]).cards;
      const first = apply(0, [{ id: 0, line }], cards);
      const second = apply(1, [], cards);
      const oldResults = [first, second];
      expect(replayCards(oldResults).cards).toEqual(cards);
      expect(replayCards(oldResults).cards.get(0)).not.toHaveProperty('rechecked');
      const third: CardUnitResult = { ...second, unit: 2, changes: [{ ...second.changes[0], rechecked: true }] };
      expect(replayCards([...oldResults, third]).cards.get(0)?.rechecked).toBe(true);
    });
  });

  it('deduplicates facts across sections and versions keyed skills', () => {
    const cards = replayCards([]).cards;
    apply(
      0,
      [{ id: 0, looks: ['amber lenses silver binding wiring fastenings shoulder ribbons'], skills: ['Charts: reads estuary soundings'] }],
      cards,
    );
    const change = apply(
      1,
      [
        {
          id: 0,
          nature: ['amber lenses silver binding wiring fastenings shoulder lacquer buckles tassels'],
          skills: ['Charts: surveys the outer shoals'],
        },
      ],
      cards,
    );
    expect(change.dropped).toEqual({ 'duplicate-fact': 1 });
    expect(cards.get(0)?.lists.skills).toEqual([
      { text: 'Charts: reads estuary soundings', from: 0, until: 1, era: 'present' },
      { text: 'Charts: surveys the outer shoals', from: 1, era: 'present' },
    ]);
  });

  it('normalizes possessives, plurals and common words when comparing reworded facts across the lists', () => {
    const cards = replayCards([]).cards;
    apply(
      0,
      [
        {
          id: 0,
          looks: ['silver buttons on the pilot’s coat', 'carries coiled ropes'],
          nature: ['secret drinker of spiced milk'],
        },
      ],
      cards,
    );
    const result = apply(
      1,
      [
        {
          id: 0,
          skills: ['A coat with the pilot’s silver button', 'Caught drinking spiced milk at dawn', 'Ropes: carried under her belt', 'Bronze buttons'],
        },
      ],
      cards,
    );
    expect(result.dropped).toEqual({ 'duplicate-fact': 3 });
    expect(result.changes[0].add?.map(({ text }) => text)).toEqual(['Bronze buttons']);
  });

  it('drops conflicting count facts and uncertain rule or member counts on world cards', () => {
    const rows: CardRow[] = [maren, { id: 1, kind: 'group', tier: 'full', name: 'Pilots' }, { id: 2, kind: 'place', tier: 'full', name: 'Saltmere' }];
    const result = apply(
      0,
      [
        { id: 0, looks: ['two scars'] },
        {
          id: 1,
          members: ['One: treasurer', 'The guild has 32 members'],
          ways: ['Grants two licences', 'Grants 2 licences until winter', 'Awards three licences'],
        },
        { id: 2, looks: ['Four warehouses'], where: ['near eight warehouses'], rule: ['The council has twelve seats', 'The guild owns the harbour'] },
      ],
      undefined,
      'present',
      rows,
    );
    expect(result.dropped['numbered-fact']).toBe(4);
    expect(result.changes.map(({ add }) => add?.map(({ text }) => text))).toEqual([
      ['two scars'],
      ['One: treasurer', 'Grants two licences'],
      ['near eight warehouses', 'The guild owns the harbour'],
    ]);
  });

  it('uses gone to make room in full lists', () => {
    const cards = replayCards([]).cards;
    apply(0, [{ id: 0, looks: ['copper pince-nez', 'brown coat', 'shaved scalp', 'ragged stubble', 'cracked nails'] }], cards);
    expect(apply(1, [{ id: 0, looks: ['green scarf'] }], cards).dropped).toEqual({ full: 1 });
    expect(apply(2, [{ id: 0, looks: ['green scarf'], gone: ['L5'] }], cards).dropped).toEqual({});
    expect(cards.get(0)?.lists.looks.at(-1)?.text).toBe('green scarf');
  });

  it('strips echoed list tags before deduplication, keyed updates and length checks', () => {
    const saltmere: CardRow = { id: 1, name: 'Saltmere', kind: 'place', tier: 'full' };
    const cards = replayCards([]).cards;
    apply(0, [{ id: 0, skills: ['Navigation: reads currents'] }], cards);
    const result = apply(
      1,
      [
        {
          id: 0,
          looks: ['L2 She wears a green coat, with four polished copper buttons down the front'],
          skills: ['S7 Navigation: reads currents', 'S1 Navigation: charts the outer banks'],
          nature: ['N2 patient with apprentices', 'X4 is her racing number'],
        },
        { id: 1, rule: ['R3 The guild governs the harbour'], where: ['W2 on the river Vey'] },
      ],
      cards,
      'present',
      [maren, saltmere],
    );
    expect(result.dropped).toEqual({ 'duplicate-fact': 1 });
    expect(result.changes[0]).toMatchObject({
      retire: [{ field: 'skills', index: 0 }],
      add: [
        { field: 'looks', text: 'She wears a green coat' },
        { field: 'nature', text: 'patient with apprentices' },
        { field: 'nature', text: 'X4 is her racing number' },
        { field: 'skills', text: 'Navigation: charts the outer banks' },
      ],
    });
    expect(result.changes[1].add?.map(({ text }) => text)).toEqual(['on the river Vey', 'The guild governs the harbour']);
    expect(apply(2, [{ id: 0, gone: ['S1'] }], cards).changes[0].retire).toEqual([{ field: 'skills', index: 1 }]);
  });

  it('drops facts that are only an echoed tag', () => {
    const result = apply(0, [{ id: 0, nature: ['N1', 'N2 C3', 'patient with apprentices'], identity: ['I1'] }], replayCards([]).cards);
    expect(result.dropped).toEqual({ placeholder: 3 });
    expect(result.changes[0].add).toEqual([expect.objectContaining({ field: 'nature', text: 'patient with apprentices' })]);
  });

  it('rejects place intros and facts that refer to a chapter', () => {
    const saltmere: CardRow = { id: 1, name: 'Saltmere', kind: 'place', tier: 'full' };
    const result = apply(
      0,
      [
        {
          id: 1,
          intro: 'Saltmere is the port in the chapter.',
          looks: ['misty in THE chapter'],
          where: ['the part of the river described in this chapter', 'at the mouth of the Vey'],
          rule: ['R1 The guild governs the harbour under its charter'],
        },
      ],
      undefined,
      'present',
      [saltmere],
    );
    expect(result.dropped).toEqual({ 'chapter-reference': 3 });
    expect(result.changes[0].texts).toBeUndefined();
    expect(result.changes[0].add?.map(({ text }) => text)).toEqual(['at the mouth of the Vey', 'The guild governs the harbour under its charter']);
  });

  it('sets tiers and keeps only line and intro for brief cards', () => {
    expect([2, 3, 5, 6].map((count) => cardTier('character', count, 149))).toEqual(['line', 'brief', 'brief', 'full']);
    expect(cardTier('place', 3, 25)).toBe('full');
    expect(cardTier('object', 3, 149)).toBe('full');
    expect(cardTier('event', 3, 149)).toBe('full');
    const result = apply(
      0,
      [{ id: 0, line: 'A river pilot', intro: 'A pilot who knows the bar.', looks: ['blue eyes'], lately: 'On the quay.' }],
      undefined,
      'present',
      [{ ...maren, tier: 'brief' }],
    );
    expect(result).toMatchObject({
      dropped: { 'tier-or-field': 2 },
      changes: [{ texts: { line: 'A river pilot', intro: 'A pilot who knows the bar.' } }],
    });
    expect(result.changes[0].add).toBeUndefined();
  });

  it('writes place lines while leaving other one- or two-passage entries to extraction', async () => {
    const { results } = scene([['Maren visited Saltmere.'], ['Saltmere has a dock.']], {
      c1p1: [
        ['Maren', [], 'character', 'A river pilot'],
        ['Saltmere', [], 'place'],
      ],
      c2p1: [['Saltmere', [], 'place']],
    });
    const context = fakeStepContext(results);
    expect(await plusProfilesStep().run(context, { id: 'c1' })).toMatchObject({ changes: [], raw: [] });
    expect(nonCharacterCardsStep().units(context)).toEqual([{ id: 'c1' }, { id: 'c2' }]);
    expect(context.requests).toEqual([]);
  });

  it('applies both earlier-era rows and gives an earlier-born card a grace unit', () => {
    const cards = replayCards([]).cards;
    const born = apply(0, [{ id: 0, line: 'Apprentice pilot', looks: ['blue apprentice cap'], lately: 'Training.' }], cards, 'earlier');
    expect(born.dropped).toEqual({ era: 1 });
    apply(1, [{ id: 0, nature: ['stubborn'] }], cards, 'earlier');
    apply(2, [{ id: 0, skills: ['Charts: reads soundings'] }], cards, 'earlier');
    expect(cardRowPrompt(maren, cards, false)).not.toContain('blue apprentice cap');
    expect(cardRowPrompt(maren, cards, true)).toContain('L1 blue apprentice cap');
    expect(apply(3, [{ id: 0, line: 'Harbour master', gone: ['L1'] }], cards).dropped).toEqual({});
    const guarded = apply(
      4,
      [
        {
          id: 0,
          line: 'Scholar',
          intro: 'She commands the docks. As a child she learned carpentry.',
          looks: ['red cloak'],
          nature: ['patient with apprentices'],
          skills: ['Charts: reads maps', 'Rigging: repairs halyards'],
          gone: ['N1'],
          lately: 'Mending ropes.',
        },
      ],
      cards,
      'earlier',
      [maren],
      new Set([0]),
    );
    expect(guarded.dropped).toEqual({ era: 5, 'tier-or-field': 1 });
    expect(guarded.changes[0]).toMatchObject({
      add: [
        { field: 'nature', text: 'patient with apprentices' },
        { field: 'skills', text: 'Rigging: repairs halyards' },
      ],
    });
    expect(cards.get(0)?.texts.line.text).toBe('Harbour master');
    expect(guarded.changes[0].texts).toBeUndefined();
  });

  it('keeps the opening present and uses the chapter strand to date a flashback and its world cards', async () => {
    const peopleAndPlace: SyntheticEntry[] = [['Maren'], ['Saltmere', [], 'place']];
    const { results } = scene(
      [['Maren runs Saltmere harbour.'], ['In her youth Maren learned rigging in Saltmere.'], ['Maren returns to Saltmere.']],
      { c1p1: peopleAndPlace, c2p1: peopleAndPlace, c3p1: peopleAndPlace },
    );
    const strands = {
      c1: { note: 'Maren runs the harbour' },
      c2: { strand: 'new', when: 'before', than: 'A', note: 'Maren in her youth' },
      c3: { strand: 'A' },
    };
    const people = plusProfilesStep();
    const world = nonCharacterCardsStep();
    const opening = await people.run(
      fakeStepContext({ ...results, strands }, () => JSON.stringify({ people: [{ id: 0, lately: 'Running the harbour.' }] })),
      { id: 'c1' },
    );
    expect(opening).toMatchObject({ era: 'present', changes: [{ texts: { lately: 'Running the harbour.' } }] });
    const context = fakeStepContext({ ...results, strands, profiles: { c1: opening } }, () =>
      JSON.stringify({
        people: [{ id: 0, line: 'Apprentice', looks: ['blue cap'], lately: 'Learning rigging.', skills: ['Rigging: repairs halyards'] }],
        events: [{ text: 'Maren learned rigging.', who: [0], weight: 2 }],
      }),
    );
    const flashback = await people.run(context, { id: 'c2' });
    expect(context.requests[0].user).toContain('lately: Running the harbour.');
    expect(context.requests[0].schema?.properties).not.toHaveProperty('earlier');
    expect(context.requests[0].system).toContain('Write all facts, events and descriptions from this strand in past tense');
    expect(flashback).toMatchObject({
      era: 'earlier',
      changes: [{ add: [{ field: 'skills', text: 'Rigging: repairs halyards', era: 'earlier' }] }],
      dropped: { era: 3 },
      events: [{ era: 'earlier' }],
    });
    const worldContext = fakeStepContext({ ...results, strands, profiles: { c1: opening, c2: { ...flashback, era: 'present' } } }, () =>
      JSON.stringify({ cards: [{ id: 1, looks: ['warehouses on stilts'] }] }),
    );
    expect(world.dependsOn).not.toContain('strands');
    expect(world.dependsOn).not.toContain('profiles');
    expect(world.fingerprint(worldContext, { id: 'c2' })).not.toBe(
      world.fingerprint(fakeStepContext({ ...results, strands: { ...strands, c3: { strand: 'A', note: 'Later answer' } } }), { id: 'c2' }),
    );
    expect(await world.run(worldContext, { id: 'c2' })).toMatchObject({
      era: 'earlier',
      changes: [{ add: [{ field: 'looks', era: 'earlier' }] }],
    });
    expect(worldContext.requests[0].system).toContain('before the main story');
  });

  it('writes openings after every chapter in any order and refreshes a first one early', async () => {
    const { results } = scene([['Maren waits.'], ['Maren rows.'], ['Maren rests.'], ['Maren sings.']], {
      c1p1: [['Maren']],
      c2p1: [['Maren']],
      c3p1: [['Maren']],
      c4p1: [['Maren']],
    });
    const answers: Record<string, object> = {
      'Maren waits.': { line: 'Maren is a harbour pilot.', looks: ['grey hair', 'scarred hands'], nature: ['patient'] },
      'Maren rows.': { nature: ['blunt with merchants'] },
      'Maren rests.': { nature: ['hates idle talk'] },
      'Maren sings.': {},
    };
    const profiles: Record<string, CardUnitResult> = {};
    const people = plusProfilesStep();
    const ctx = fakeStepContext({ ...results, profiles }, ({ system, user }) => {
      if (system === PORTRAIT_CHECK_SYSTEM) return checkedPortrait;
      if (system === PORTRAIT_SYSTEM)
        return portraitPoints(`Shaped by ${JSON.parse(user).nature.length} habits.`, [`n${JSON.parse(user).nature.length}`]);
      const [, answer] = Object.entries(answers).find(([text]) => user.includes(text))!;
      return JSON.stringify({ people: [{ id: 0, ...answer }] });
    });
    for (const id of ['c1', 'c2', 'c3', 'c4']) profiles[id] = (await people.run(ctx, { id })) as CardUnitResult;
    expect(ctx.requests.some(({ system }) => system === PORTRAIT_SYSTEM)).toBe(false);
    const { openings } = peopleCardStep();
    const units = openings.units(ctx).map(({ id }) => id);
    expect(units).toEqual(['c1', 'c2']);
    const write = async (order: string[]) => {
      const written: Record<string, unknown> = {};
      for (const id of order) written[id] = await openings.run(ctx, { id });
      return units.map((id) => (written[id] as CardUnitResult).changes);
    };
    const forward = await write(units);
    expect(forward.map(([{ texts }]) => texts?.intro)).toEqual(['Shaped by 1 habits.', 'Shaped by 2 habits.']);
    expect(await write([...units].reverse())).toEqual(forward);
  });

  it('demotes the prologue from the first adult part and confirms traits only when the present restates them', async () => {
    const earlyCast: SyntheticEntry[] = [['Maren'], ['Tobin']];
    const { read, sections, results } = scene(
      [
        ['Maren learned knots with Tobin.', 'Maren and Tobin played by the inlet.', 'Tobin lent Maren a cap.'],
        ['Maren now commands the harbour and trains sailors at the outer quay.', 'Maren meets the merchant captains each morning at the quay.'],
        ['Maren repaired an old sail as a child.'],
        ['Maren patiently helps her crew and still trusts Tobin with the soundings. Maren ties every knot herself.'],
      ],
      { c1p1: earlyCast, c1p2: earlyCast, c1p3: earlyCast, c2p1: [['Maren']], c2p2: [['Maren']], c3p1: [['Maren']], c4p1: earlyCast },
      { 2: [1, 1] },
    );
    const strands = {
      c1: { note: 'Children by the inlet.' },
      c2: { strand: 'new', when: 'after', than: 'A', note: 'Adults in the harbour.' },
      c3: { strand: 'A' },
      c4: { strand: 'B' },
    };
    const marenId = results.merge.book.entities.find(({ name }) => name === 'Maren')!.id;
    const tobinId = results.merge.book.entities.find(({ name }) => name === 'Tobin')!.id;
    const profiles: Record<string, CardUnitResult> = {};
    const subject = { text: { sections, words: 80, language: 'en' } as StoryGuideSubject['text'] };
    const step = plusProfilesStep();
    const run = async (id: string, answer: object, summary = '') => {
      const ctx = fakeStepContext(
        { ...results, strands, profiles },
        ({ system }) =>
          system === PORTRAIT_SYSTEM ? portraitPoints(summary, ['d2']) : system === PORTRAIT_CHECK_SYSTEM ? checkedPortrait : JSON.stringify(answer),
        subject,
      );
      profiles[id] = await runPeopleWithOpenings(step, ctx, { id });
      return ctx;
    };
    await run(
      'c1',
      {
        people: [
          {
            id: marenId,
            line: 'Maren is a child at the inlet.',
            looks: ['a woollen cap', 'grey eyes'],
            nature: ['patient with beginners', 'boasts about her luck'],
            bonds: ['Tobin: trusted friend'],
            skills: ['Knots: ties sturdy hitches'],
            lately: 'Playing beside the inlet.',
          },
          { id: tobinId, line: 'Tobin is a child at the inlet.', lately: 'Playing beside the inlet.' },
        ],
        events: [{ text: 'Maren earned her first knot badge.', who: [marenId], weight: 3 }],
      },
      'She likes to boast about her luck. She is also patient.',
    );
    const adult = await run(
      'c2p1',
      {
        people: [
          {
            id: marenId,
            line: 'Maren commands the harbour.',
            note: 'Maren double-checks the cargo manifest before loading.',
            looks: ['grey eyes'],
            nature: ['careful with cargo'],
          },
        ],
      },
      'She takes care with cargo. She keeps a close watch.',
    );
    expect(adult.requests[0].user).toContain('first present chapter');
    expect(adult.requests[0].user).not.toContain('a woollen cap');
    expect(adult.requests[0].user).not.toContain('Playing beside the inlet.');
    expect(JSON.parse(adult.requests[1].user)).toMatchObject({
      deeds: [
        { id: 'd1', chapter: 1, text: 'Maren earned her first knot badge.', past: true },
        { id: 'd2', chapter: 2, text: 'Maren double-checks the cargo manifest before loading.' },
      ],
    });
    await run('c2p2', { people: [] });
    await run('c3', {
      people: [{ id: marenId, lately: 'Mending a torn sail.' }],
      events: [{ text: 'Maren replaced the torn sail.', who: [marenId], weight: 3 }],
    });
    expect(profiles.c3.era).toBe('earlier');
    expect(profiles.c3.changes[0].texts?.lately).toBeUndefined();
    const confirmation = await run(
      'c4',
      { people: [{ id: marenId, nature: ['patient with beginners'], bonds: ['Tobin: trusted friend'], skills: ['Knots: ties sturdy hitches'] }] },
      'She is patient with beginners. She trusts Tobin.',
    );
    expect(profiles.c4.changes[0].confirmed).toBe(true);
    const opening = JSON.parse(confirmation.requests[1].user);
    expect(opening.nature).toContainEqual({ id: 'n2', chapter: 1, text: 'patient with beginners' });
    expect(opening.bonds).toContainEqual({ id: 'b1', chapter: 1, text: 'Tobin: trusted friend' });
    expect(opening.deeds).toContainEqual({
      id: 'd3',
      chapter: 4,
      text: 'Maren replaced the torn sail.',
      past: true,
    });

    const ctx = fakeStepContext({ ...results, strands, profiles }, undefined, subject);
    const payload = await createPlusStoryGuidePipeline({ read }).assemble({ ...ctx, coverage: 1, format: 1 });
    const maren = payload.entities.find(({ name }) => name === 'Maren')!;
    const tobin = payload.entities.find(({ name }) => name === 'Tobin')!;
    const adultCut = maren.lines[1].through;
    const render = (entity: typeof maren, cut: StoryGuideAnchor) =>
      renderCardDescription(entity, entity.card!, payload.events!, (anchor) => compareAnchors(anchor, cut) <= 0, payload.strands);
    expect(payload.strands).toEqual([
      { id: 'A', earlier: [{ from: adultCut }] },
      { id: 'B', earlier: [] },
    ]);
    expect(payload.events).toMatchObject([{ strand: 'A' }, { strand: 'A', earlier: true }]);
    expect(payload.events![0]).not.toHaveProperty('earlier');
    const confirmedAt: StoryGuideAnchor = { s: 3, end: true };
    expect(maren.card?.sections.find(({ id }) => id === 'nature')?.facts?.filter(({ text }) => text === 'patient with beginners')).toEqual([
      { from: { s: 0, end: true }, until: confirmedAt, strand: 'A', text: 'patient with beginners' },
      { from: confirmedAt, strand: 'B', text: 'patient with beginners' },
    ]);
    expect(render(maren, maren.lines[0].through)).toContain('Appearance: a woollen cap; grey eyes');
    expect(render(maren, maren.lines[0].through)).not.toContain('Earlier');
    const after = render(maren, adultCut);
    expect(after).toContain('Maren commands the harbour. She takes care with cargo.');
    expect(after).toContain('Personality: careful with cargo');
    expect(after).toContain('Tobin: trusted friend');
    expect(after).toContain(
      'Personality: careful with cargo\nEarlier\n- patient with beginners\n- boasts about her luck\nBonds\nEarlier\n- Tobin: trusted friend\nAbilities\nEarlier\n- Knots: ties sturdy hitches',
    );
    expect(after).toContain('Key events\nEarlier\n- Maren earned her first knot badge.');
    expect(after).not.toMatch(/woollen cap|Now|She likes to boast/);
    expect(render(tobin, adultCut)).toMatch(/^Earlier:/);
    expect(render(tobin, adultCut)).not.toContain('Now');
    const last = render(maren, confirmedAt);
    expect(last).toContain('Personality: careful with cargo; patient with beginners');
    expect(last).toContain('Earlier\n- boasts about her luck');
    expect(last).toContain('Bonds: Tobin: trusted friend');
    expect(last).toContain('Abilities: Knots: ties sturdy hitches');
    expect(last).toContain('Maren replaced the torn sail.');
    expect(last).not.toMatch(/Now|Mending a torn sail/);
  });

  it('allows names missed by the names pass after their first appearance in the text', async () => {
    const { results } = scene([['Tobin lent Maren a boat.'], ['Maren returned the boat.'], ['Tobin and Ivara greeted Maren.']], {
      c1p1: [['Maren']],
      c2p1: [['Maren']],
      c3p1: [['Maren'], ['Tobin'], ['Ivara']],
    });
    const context = fakeStepContext(results, () =>
      JSON.stringify({
        people: [{ id: 0, line: 'Maren borrows from Tobin.', looks: ['wears a coat from Ivara'] }],
        events: [{ text: 'Maren repaid her debt to Tobin.', who: [0], weight: 2 }],
      }),
    );
    expect(await plusProfilesStep().run(context, { id: 'c2' })).toMatchObject({
      changes: [{ texts: { line: 'Maren borrows from Tobin.' } }],
      events: [{ text: 'Maren repaid her debt to Tobin.' }],
      dropped: { 'names-later-entity': 1 },
    });
  });

  it('caps events by weight, deduplicates at 60% and accepts dated corrections', () => {
    const allowed = new Map<number, StoryGuideEntityKind>([
      [0, 'character'],
      [1, 'group'],
      [2, 'place'],
    ]);
    const first = { who: [0], where: 2, weight: 2, text: 'Maren opened lantern stores beside winter roads.' };
    const major = { who: [0, 1], weight: 3, text: 'Tobin granted Maren the charter.', quote: 'granted Maren the charter' };
    const past = { who: [0], weight: 3, text: 'Tobin freed Maren from prison.', past: true };
    const claim = { who: [0], weight: 3, text: 'A trader accused Maren of smuggling.', claim: true, quote: 'missing words' };
    const passages = syntheticText([['Tobin granted Maren the charter.']]).passages;
    const dropped = {};
    const selected = guardEvents([first, major, past, claim], allowed, [], [], passages, 0, 'present', known, dropped);
    expect(selected).toHaveLength(3);
    expect(selected[0]).toMatchObject({ weight: 3, quote: { passage: 'c1p1', offset: 6 } });
    expect(selected[1].era).toBe('earlier');
    expect(selected[2]).toMatchObject({ claim: true, quote: null });
    expect(dropped).toEqual({ 'event-cap': 1 });
    const history = guardEvents([first], allowed, [], [], passages, 0, 'present', known, {});
    const repeat = { ...first, text: 'Maren opened lantern shops inland.' };
    const dedupe = {};
    const next = guardEvents(
      [repeat, { ...repeat, replaces: 1 }, { ...claim, who: [99] }, { ...claim, replaces: 99 }],
      allowed,
      history,
      recordedEvents(history, new Set([0])),
      passages,
      1,
      'earlier',
      known,
      dedupe,
    );
    expect(dedupe).toEqual({ 'duplicate-event': 1, 'event-ids': 1, 'invalid-replaces': 1 });
    expect(next).toEqual([expect.objectContaining({ n: 2, unit: 1, replaces: 1, era: 'earlier' })]);
    const claims = guardEvents([claim], allowed, [], [], passages, 0, 'present', known, {});
    const confirmation = { ...claim, claim: false, text: 'Maren admitted smuggling.' };
    expect(guardEvents([confirmation], allowed, claims, claims, passages, 1, 'present', known, {})).toMatchObject([
      { n: 2, text: confirmation.text },
    ]);
  });

  it('stores raw answers and exempts rewrites only for accepted fact events in a present unit', async () => {
    const { results } = scene([['Maren waits.'], ['Maren waits.'], ['Maren waits.'], ['Maren resigned.'], ['Ivara watched Maren.']], {
      c1p1: [['Maren']],
      c2p1: [['Maren']],
      c3p1: [['Maren']],
      c4p1: [['Maren']],
      c5p1: [['Maren'], ['Ivara']],
    });
    const prior = replayCards([]).cards;
    const first = apply(0, [{ id: 0, line: 'Maren guarded prison ships throughout winter.' }], prior);
    first.changes[0].texts!.intro = 'She takes her duties seriously.';
    const second = apply(1, [], prior);
    const third = apply(2, [], prior, 'present', [{ ...maren, recheck: true }]);
    const seeded = { ...results, profiles: { c1: first, c2: second, c3: third } };
    const profiles = plusProfilesStep();
    const event = { text: 'Maren resigned her post.', who: [0], weight: 3, quote: 'Maren resigned' };
    const answer = (entry: object) => JSON.stringify({ people: [{ id: 0, line: 'Maren opened a bakery.' }], events: [entry] });
    for (const entry of [
      { ...event, claim: true },
      { ...event, who: [9] },
      { ...event, text: 'Ivara accompanied Maren.' },
    ]) {
      expect(
        await profiles.run(
          fakeStepContext(seeded, () => answer(entry)),
          { id: 'c4' },
        ),
      ).toMatchObject({ dropped: { 'lost-facts': 1 }, raw: [[answer(entry)]] });
    }
    const emptyPortrait = '{"defining":null,"points":[]}';
    const ctx = fakeStepContext(seeded, ({ system }) => (system === PORTRAIT_SYSTEM ? emptyPortrait : answer(event)));
    const logger = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const finish = ctx.complete.bind(ctx);
    ctx.complete = async (request) => ({ ...(await finish(request)), usage: { input: 731, output: 42 } });
    try {
      expect(await runPeopleWithOpenings(profiles, ctx, { id: 'c4' })).toMatchObject({
        changes: [{ texts: { line: 'Maren opened a bakery.' } }],
        events: [{ weight: 3 }],
        raw: [[answer(event)], [emptyPortrait]],
      });
      expect(ctx.requests[0].schema).toMatchObject({
        properties: { people: { items: { required: ['id'] } }, events: { items: { required: ['text', 'who', 'weight'] } } },
      });
      expect(logger.mock.calls.some(([message]) => String(message).includes('inputTokens=731 outputTokens=42'))).toBe(true);
    } finally {
      logger.mockRestore();
    }
  });

  it.each([2, 3])('refreshes a stable opening only for a weight-3 event when it is the sole change (weight %i)', async (weight) => {
    const { results } = scene([['Maren waits.'], ['Maren resigned.'], ['Maren rests.']], {
      c1p1: [['Maren']],
      c2p1: [['Maren']],
      c3p1: [['Maren']],
    });
    const first = apply(0, [{ id: 0, line: 'Maren is a harbour pilot.' }]);
    first.changes[0].texts!.intro = 'She takes her duties seriously.';
    const event = { text: 'Maren resigned her post.', who: [0], weight, quote: 'Maren resigned' };
    const ctx = fakeStepContext({ ...results, profiles: { c1: first } }, ({ system }) => {
      if (system === PORTRAIT_SYSTEM) return '{"defining":null,"points":[]}';
      return JSON.stringify({ people: [], events: [event] });
    });
    const result = await runPeopleWithOpenings(plusProfilesStep(), ctx, { id: 'c2' });
    expect(result.events).toMatchObject([{ weight }]);
    expect(ctx.requests.some(({ system }) => system === PORTRAIT_SYSTEM)).toBe(weight === 3);
  });

  it('sends three parallel world requests with per-kind fields and no provider schema', async () => {
    const names: SyntheticEntry[] = [
      ['Saltmere', [], 'place'],
      ['Pilots', [], 'group'],
      ['Heron', [], 'object'],
      ['Tidemarking', [], 'idea'],
      ['Revolt', [], 'event'],
    ];
    const passage = 'Saltmere Pilots meet aboard Heron to discuss Tidemarking and the Revolt.';
    const { results } = scene([[passage, passage, passage]], { c1p1: names, c1p2: names, c1p3: names });
    const ctx = fakeStepContext(results);
    const pending: (() => void)[] = [];
    ctx.complete = (request) =>
      new Promise((resolve) => {
        ctx.requests.push(request);
        pending.push(() => resolve({ text: '{"cards":[]}', usage: { input: 14, output: 2 }, finish: 'stop', model: 'mock' }));
      });
    const step = nonCharacterCardsStep();
    expect(step.fingerprint(ctx, { id: 'c1' })).toBeTruthy();
    const result = step.run(ctx, { id: 'c1' });
    expect(pending).toHaveLength(3);
    pending.reverse().forEach((finish) => finish());
    expect(await result).toMatchObject({ raw: [['{"cards":[]}'], ['{"cards":[]}'], ['{"cards":[]}']] });
    expect(ctx.requests.map(({ schema }) => schema)).toEqual([undefined, undefined, undefined]);
    expect(ctx.requests[0].system).toContain('Kind: place');
    expect(ctx.requests[0].system).toContain('Return a separate role for every full or brief place');
    expect(ctx.requests[0].system).toContain('reread each place line and intro as an isolated search result');
    expect(ctx.requests[1].system).toContain('Kind: group');
    expect(ctx.requests[1].system).toContain('numbers that change during the story');
    expect(ctx.requests[2].system).toContain('Kind: event');
    expect(ctx.requests[2].user).toContain('kind: idea');
    expect(ctx.requests.every(({ user }) => !user.includes('<chapter>'))).toBe(true);
  });

  it('gives an idea only its own kind of evidence and the sentence with the anchored mention', async () => {
    const { results } = scene(
      [
        ['Tidemarking is a coastal town.'],
        ['The town has broad avenues. Tidemarking works at high tide. A nearby guild collects coins.'],
        ['Tidemarking requires a reed.'],
      ],
      {
        c1p1: [['Tidemarking', [], 'place', 'coastal town']],
        c2p1: [['Tidemarking', [], 'idea', 'magic used at high tide']],
        c3p1: [['Tidemarking', [], 'idea', 'magic that requires a reed']],
      },
    );
    const ctx = fakeStepContext(results, () => '{"cards":[]}');
    const step = nonCharacterCardsStep();
    expect(step.units(ctx)).toEqual([{ id: 'c2' }, { id: 'c3' }]);
    await step.run(ctx, { id: 'c2' });
    expect(ctx.requests[0].user).toContain('Tidemarking works at high tide.');
    expect(ctx.requests[0].user).not.toMatch(/avenues|collects coins/);
    expect(ctx.requests[0].system).toContain('directly explains how this idea works');
  });

  it('expires Now after four consecutive absences and accepts a later refresh without a blank version', async () => {
    const lately = 'Waiting for the tide.';
    const { read, sections, results } = scene(
      [
        ['Maren arrived.'],
        ['Maren watched.'],
        ...Array.from({ length: LATELY_STALE_UNITS }, () => ['The sea was still.']),
        ['Maren watched.'],
        ['Maren returned.'],
      ],
      { c1p1: [['Maren']], c2p1: [['Maren']], c7p1: [['Maren']], c8p1: [['Maren']] },
    );
    const first = apply(0, [{ id: 0, line: 'Maren is a pilot.', lately }]);
    const profileResults = { c1: first };
    const ctx = fakeStepContext({ ...results, profiles: profileResults }, () => JSON.stringify({ people: [{ id: 0, lately }] }), {
      text: { sections, words: 8, language: 'en' } as StoryGuideSubject['text'],
    });
    const resumed = await plusProfilesStep().run(ctx, { id: 'c8' });
    expect(ctx.requests[0].user).not.toContain(`lately: ${lately}`);
    expect(ctx.requests[0].system).toContain('when someone dies, is imprisoned for good or leaves the story');
    expect(ctx.requests[0].system).toContain('Put the person most changed first in who');
    expect(resumed).toMatchObject({ changes: [{ texts: { lately } }] });
    const build = fakeStepContext({ ...results, profiles: { ...profileResults, c8: resumed } }, undefined, ctx.subject);
    const payload = await createPlusStoryGuidePipeline({ read }).assemble({ ...build, coverage: 1, format: 1 });
    const entity = payload.entities[0];
    expect(payload).toMatchObject({ mode: 'fiction' });
    expect(payload.pipeline).toMatch(/\.p28$/u);
    expect(entity.card?.appearanceUnits).toEqual([0, 1, 6, 7].map((s) => ({ s, end: true })));
    expect(entity.card?.sections.find(({ id }) => id === 'lately')?.versions).toEqual([
      { through: { s: 0, end: true }, text: lately, until: { s: 5, end: true } },
      { through: { s: 7, end: true }, text: lately },
    ]);
    expect(entity.profiles?.map(({ text }) => text)).toEqual([
      `Maren is a pilot. Now: ${lately}`,
      'Maren is a pilot.',
      `Maren is a pilot. Now: ${lately}`,
    ]);
    expect(renderCardDescription(entity, entity.card!, [], ({ s }) => s <= 5)).toBe('Maren is a pilot.');
  });

  it('keeps structured facts visible while suppressing repeats in dated legacy prose', async () => {
    const { read, sections, results } = scene([['Maren docked.'], ['Maren went ashore.'], ['Maren returned.']], {
      c1p1: [['Maren']],
      c2p1: [['Maren']],
      c3p1: [['Maren']],
    });
    const cards = replayCards([]).cards;
    const first = apply(
      0,
      [
        {
          id: 0,
          line: 'Maren is a pilot.',
          looks: ['silver buttons', 'silver cloak', 'silver hair with braided copper clasps'],
          nature: ['cautious around strangers'],
          bonds: ['Tobin: younger brother she raised'],
        },
      ],
      cards,
    );
    first.changes[0].texts!.intro = 'She handles trouble quietly. Tobin trusts her advice.';
    first.changes[0].texts!.lately = 'Waiting on the pier for Tobin.';
    const second = apply(1, [], cards);
    second.changes[0].texts = { intro: 'She has silver buttons and wears her hair under copper pins. She handles trouble quietly.' };
    const third = apply(2, [], cards);
    third.changes[0].texts = { intro: 'She speaks softly around strangers. She takes her time with decisions.' };
    const ctx = fakeStepContext({ ...results, profiles: { c1: first, c2: second, c3: third } }, undefined, {
      text: { sections, words: 3 },
    });
    const payload = await createPlusStoryGuidePipeline({ read }).assemble({ ...ctx, coverage: 1, format: 1 });
    const entity = payload.entities[0];
    expect(entity.card?.sections.map(({ id, label }) => [id, label])).toEqual([
      ['intro', ''],
      ['looks', 'Appearance'],
      ['nature', 'Personality'],
      ['bonds', 'Bonds'],
      ['lately', 'Now'],
    ]);
    const [before, during, after] = entity.profiles!.map(({ text }) => text);
    expect(before).toContain('Appearance: silver buttons');
    expect(during).toContain('Appearance: silver cloak.');
    expect(during).not.toContain('copper clasps');
    expect(after).toContain('Appearance: silver buttons');
    const rendered = renderCardDescription(entity, entity.card!, [], ({ s }) => s <= 1);
    expect(rendered).toBe(
      [
        'Maren is a pilot. ' + second.changes[0].texts.intro,
        'Appearance: silver buttons; silver cloak; silver hair with braided copper clasps',
        'Personality: cautious around strangers',
        'Bonds: Tobin: younger brother she raised',
        'Now: Waiting on the pier for Tobin.',
      ].join('\n'),
    );
  });

  it('shows events for the first participant or for a name known when the event happened', () => {
    const through = { s: 1, end: true } as const;
    const entity = {
      name: 'Maren',
      kind: 'character' as const,
      key: 'maren',
      names: [
        { text: 'Maren', at: { s: 0, o: 2, q: 'Maren' } },
        { text: 'the Pilot', at: { s: 1, o: 2, q: 'the Pilot' } },
        { text: 'Reed', at: { s: 2, o: 2, q: 'Reed' } },
      ],
      joins: [],
      lines: [],
      fixed: false,
    };
    const events = [
      { text: 'Orrin took the charter.', who: ['orrin', 'maren'] },
      { text: 'A pilot lost her charter.', who: ['maren', 'orrin'] },
      { text: 'Orrin stripped The Pilot’s licence.', who: ['orrin', 'maren'] },
      { text: 'Orrin stripped Reed of her licence.', who: ['orrin', 'maren'] },
      { text: 'Orrin left Marenna.', who: ['orrin', 'maren'] },
    ].map((event, index) => ({ ...event, id: index + 1, through, weight: 2 as const }));
    expect(matchingCardEvents(events, entity, () => true).map(({ id }) => id)).toEqual([2, 3]);
    expect(events[0].who).toEqual(['orrin', 'maren']);
  });

  it('dates joined facts, event keys and corrections at the unit end rather than the quote', async () => {
    const { results, read, sections } = scene(
      [['Shade entered.'], ['Maren appeared.', 'Shade is Maren.'], ['Maren retired.']],
      { c1p1: [['Shade']], c2p1: [['Maren']], c2p2: [['Shade'], ['Maren']], c3p1: [['Maren']] },
      { 2: [1, 1] },
    );
    const review: StoryReviewResult = {
      ...results.review.cast,
      cast: [{ id: 1, name: 'Maren', kind: 'character', members: [1, 0] }],
      joins: [{ member: 0, into: 1, chapter: 2, at: { passage: 'c2p2', offset: 0, text: 'Shade is Maren' }, reveal: true }],
    };
    const cards = replayCards([]).cards;
    const first = apply(0, [{ id: 0, looks: ['threadbare coat'] }], cards);
    first.changes[0].texts = { intro: 'Shade carries the charter.' };
    first.events.push({
      n: 1,
      unit: 0,
      text: 'Shade took the charter.',
      who: [0],
      where: null,
      weight: 3,
      era: 'earlier',
      quote: { passage: 'c1p1', offset: 0, text: 'Shade entered' },
    });
    const head = { ...maren, id: 1 };
    const before = apply(1, [], cards, 'present', [head]);
    before.changes[0].texts = { intro: 'Maren works on the river.' };
    const join = apply(2, [], cards, 'present', [{ ...head, joined: [{ id: 0, name: 'Shade' }] }]);
    join.changes[0].texts = { intro: 'Maren works on the river and carries the charter.' };
    join.events.push({
      n: 2,
      unit: 2,
      text: 'Maren inherited the charter.',
      who: [0],
      where: null,
      weight: 3,
      era: 'present',
      replaces: 1,
      quote: { passage: 'c2p2', offset: 0, text: 'Shade is Maren' },
    });
    const last = apply(3, [{ id: 1, gone: ['L1'] }], cards, 'present', [head]);
    const ctx = fakeStepContext({ ...results, review: { cast: review }, profiles: { c1: first, c2p1: before, c2p2: join, c3: last } }, undefined, {
      text: { sections, words: 4, language: 'en' } as StoryGuideSubject['text'],
    });
    const payload = await createPlusStoryGuidePipeline({ read }).assemble({ ...ctx, coverage: 1, format: 1 });
    expect(read).toHaveBeenCalledTimes(1);
    const entity = payload.entities[0];
    expect(entity.joins[0].card?.sections[1].facts).toEqual([{ text: 'threadbare coat', from: { s: 0, end: true } }]);
    expect(entity.card?.sections[1].facts).toEqual([{ text: 'threadbare coat', from: { s: 1, end: true }, until: { s: 2, end: true } }]);
    expect(entity.card?.sections[0].versions).toMatchObject([
      { through: { s: 1, o: expect.any(Number) }, text: 'Maren works on the river.' },
      { through: { s: 1, end: true }, text: 'Maren works on the river and carries the charter.' },
    ]);
    expect(payload.events).toMatchObject([
      { who: [entity.joins[0].key], through: { s: 0, end: true }, at: { s: 0, o: 0 }, earlier: true },
      { who: [entity.key], through: { s: 1, end: true }, at: { s: 1, o: expect.any(Number) }, replaces: 1 },
    ]);
    const firstPart = entity.card!.sections[0].versions![0].through;
    const beforeReveal = 'o' in firstPart ? firstPart.o : -1;
    const visible =
      (s: number, end: boolean, offset = Infinity) =>
      (anchor: StoryGuideAnchor) =>
        anchor.s < s || (anchor.s === s && (end || ('o' in anchor && anchor.o <= offset)));
    expect(renderCardDescription(entity, entity.card!, payload.events!, visible(1, false, beforeReveal))).toBe('Maren works on the river.');
    expect(renderCardDescription(entity, entity.card!, payload.events!, visible(1, false))).toContain('Shade took the charter.');
    expect(renderCardDescription(entity, entity.card!, payload.events!, visible(1, false))).not.toContain('Maren inherited the charter.');
    expect(renderCardDescription(entity, entity.card!, payload.events!, visible(1, true))).toContain('Maren inherited the charter.');
    expect(renderCardDescription(entity, entity.card!, payload.events!, visible(2, true))).not.toContain('threadbare coat');
    const member = { ...entity, ...entity.joins[0], joins: [] };
    expect(renderCardDescription(member, member.card!, payload.events!, visible(1, false))).toContain('Shade took the charter.');
    expect(renderCardDescription(member, member.card!, payload.events!, visible(1, true))).not.toContain('Shade took the charter.');
  });

  it('places card-only cut anchors and keeps an event visibility quote separate from its jump', async () => {
    const { read, sections, results } = scene(
      [['Saltmere heard the bells.', 'The pilot came ashore.']],
      { c1p1: [['Saltmere', [], 'place']] },
      { 1: [1, 1] },
    );
    const ctx = fakeStepContext(results, undefined, { text: { sections, words: 2, language: 'en' } as StoryGuideSubject['text'] });
    const payload = await createPlusStoryGuidePipeline({ read }).assemble({ ...ctx, coverage: 1, format: 1 });
    const jump = { s: 0, o: 9, q: 'heard the bells' };
    const at = { s: 0, o: 29, q: 'pilot came ashore.' };
    const retired = { s: 0, o: 67, q: 'a later break' };
    payload.entities[0].card = {
      v: 1,
      tier: 'full',
      sections: [{ id: 'looks', label: 'Appearance', type: 'facts', facts: [{ from: at, until: retired, text: 'Warehouses on stilts' }] }],
    };
    payload.events = [{ id: 1, at: jump, through: at, text: 'The pilot took command.', where: payload.entities[0].key, who: [], weight: 2 }];
    const text = 'Saltmere heard the bells. The pilot came ashore. After mist fell, a later break followed.';
    expect(buildStoryGuideCut(payload, { chapterIndex: 0, offset: 24, text })?.placedQuotes).toEqual(['Saltmere', jump.q]);
    expect(buildStoryGuideCut(payload, { chapterIndex: 0, offset: 49, text })?.placedQuotes).toEqual([
      'Saltmere',
      at.q,
      jump.q,
      'Saltmere heard the bells.',
    ]);
    expect(buildStoryGuideCut(payload, { chapterIndex: 0, offset: text.length, text })?.placedQuotes).toEqual([
      'Saltmere',
      at.q,
      retired.q,
      jump.q,
      'Saltmere heard the bells.',
    ]);
  });

  it('shows a dated nonfiction entry as one unlabeled section', async () => {
    const { read, sections, results } = scene([['Brinework is a craft.'], ['Brinework supports the salt trade.']], {
      c1p1: [['Brinework', [], 'idea', 'Separates salt from water']],
      c2p1: [['Brinework', [], 'idea']],
    });
    const definition = 'A craft that separates salt from water.';
    const inBook = 'The book describes how it supports the salt trade.';
    const ctx = fakeStepContext(
      {
        ...results,
        text: { book: { ...results.text.book, mode: 'nonfiction' } },
        'keep-terms': { book: [0] },
        cards: {
          c1: { through: { chapter: 1, part: null }, profiles: [{ entity: 0, name: 'Brinework', text: definition }] },
          c2: { through: { chapter: 2, part: null }, profiles: [{ entity: 0, name: 'Brinework', text: `${definition} ${inBook}` }] },
        },
      },
      undefined,
      { text: { sections, words: 2, language: 'en' } as StoryGuideSubject['text'] },
    );
    const nonfiction = fakeStepContext({ ...results, text: { book: { ...results.text.book, mode: 'nonfiction' } } }, () => '{"cards":[]}');
    await nonCharacterCardsStep().run(nonfiction, { id: 'c1' });
    expect(JSON.parse(nonfiction.requests[0].user).entries[0].notes).toEqual(['Separates salt from water\nBrinework is a craft.']);
    expect(nonfiction.requests[0].user).not.toMatch(/(?:note|text): /u);
    const payload = await createPlusStoryGuidePipeline({ read }).assemble({ ...ctx, coverage: 1, format: 1 });
    expect(payload).toMatchObject({ mode: 'nonfiction' });
    expect(payload.entities[0]).toMatchObject({
      profiles: [{ text: definition }, { text: `${definition} ${inBook}` }],
      card: {
        v: 1,
        tier: 'full',
        sections: [
          {
            id: 'intro',
            label: '',
            versions: [
              { text: definition, through: { s: 0, end: true } },
              { text: `${definition} ${inBook}`, through: { s: 1, end: true } },
            ],
          },
        ],
      },
    });
    expect(ctx.requests).toEqual([]);
  });

  it('opens from a deed and refreshes after a changed line or three cumulative fact edits', () => {
    const cards = replayCards([]).cards;
    const identity = 'Maren Voss is a harbour pilot in Saltmere and the senior navigator of the guild that oversees the mouth of the river Vey.';
    apply(0, [{ id: 0, line: identity + ' She crossed the bar.', looks: ['grey hair'], nature: ['quiet'] }], cards);
    const card = cards.get(0)!;
    const deed = { id: 'd1', unit: 1, text: 'Maren taught a new sailor to read soundings.' };
    const request = (row = maren) =>
      portraitRequest(row, card, false, undefined, false, () => ({ unit: 7, deeds: [deed], scenes: () => [], others: [] }));
    expect(card.texts.line.text).toBe(identity);
    expect(portraitRequest(maren, card)).toBeUndefined();
    apply(1, [{ id: 0, skills: ['Charts: reads soundings'] }], cards);
    expect(request()).toBeDefined();
    expect(request({ ...maren, tier: 'brief' })).toBeUndefined();
    card.texts.intro = { from: 1, text: 'Quiet and able to read soundings.' };
    expect(request()).toBeUndefined();
    apply(2, [{ id: 0, gone: ['L1'], skills: ['Charts: surveys shoals'] }], cards);
    expect(request()?.user).toBe(
      JSON.stringify({
        name: 'Maren',
        line: identity,
        time: 'main story',
        nature: [{ id: 'n1', chapter: 1, text: 'quiet' }],
        bonds: [],
        deeds: [{ id: deed.id, chapter: 2, text: deed.text }],
        others: [],
      }),
    );
    card.texts.intro = { from: 2, text: 'Quiet and well versed in the shoals.' };
    apply(3, [{ id: 0, nature: ['patient with apprentices'] }], cards);
    expect(request()).toBeUndefined();
    apply(4, [{ id: 0, nature: ['stubborn'] }], cards);
    expect(request()).toBeUndefined();
    apply(5, [{ id: 0, nature: ['values loyalty'] }], cards);
    expect(request()).toBeDefined();
    card.texts.intro = { from: 5, text: 'Quiet, patient and stubborn.' };
    apply(6, [{ id: 0, line: 'Maren Voss is a retired harbour pilot.' }], cards, 'present', [maren], new Set([0]));
    expect(request()).toBeDefined();
    card.texts.intro = { from: 6, text: 'Quiet, patient and stubborn.' };
    apply(7, [{ id: 0, lately: 'Waiting for the tide.' }], cards);
    expect(request()).toBeUndefined();
  });

  it('leaves the entry name out of the narration overlap when asked', () => {
    const events = ['Tidemarking failed again.'].map(contentWords);
    const guard = (ignore?: ReadonlySet<string>) => guardPortrait('Tidemarking is a magic.', undefined, events, known, {}, { fewest: 1, ignore });
    expect(guard()).toBeUndefined();
    expect(guard(contentWords('Tidemarking'))).toBe('Tidemarking is a magic.');
  });

  it('cuts a narrated later sentence from a description, but fails one whose opening narrates', () => {
    const events = ['Anthony spent one Skill Point on Stealth.'].map(contentWords);
    const dropped = {};
    const guard = (text: string) => guardPortrait(text, undefined, events, known, dropped, { fewest: 1, ignore: contentWords('Stealth'), cut: true });
    expect(guard('Stealth is a skill for moving unseen. Anthony spent one Skill Point on it.')).toBe('Stealth is a skill for moving unseen.');
    expect(guard('Anthony spent one Skill Point on Stealth. It hides him.')).toBeUndefined();
    expect(dropped).toEqual({ 'narration-cut': 1, 'portrait-narration': 1 });
  });

  it('guards each portrait sentence against all recorded events and checks later names, length and similarity', () => {
    const events = ['Orrin stripped Maren of her licence.'].map(contentWords);
    const dropped = {};
    const guard = (text: string, previous?: string) => guardPortrait(text, previous, events, known, dropped);
    expect(guard('A patient teacher. Orrin stripped lacquered paneling.')).toBeUndefined();
    expect(guard('She is a patient teacher. Ivara trusts her.')).toBeUndefined();
    expect(guard('Unknown.')).toBeUndefined();
    expect(guard('She is patient and attentive. Loyalty drives her.', 'She is attentive and patient. Loyalty drives her.')).toBeUndefined();
    expect(guard('She is patient and attentive.')).toBeUndefined();
    expect(guard('She is patient. She is attentive. She is outspoken. She is careful. She is kind.')).toBeUndefined();
    const short = 'She is a patient teacher. Loyalty drives her.';
    expect(guard(short + ' Quiet ' + 'quiet '.repeat(120) + 'as a mouse.')).toBe(short);
    expect(dropped).toEqual({ 'portrait-narration': 1, 'names-later-entity': 1, placeholder: 1, similar: 1, 'portrait-sentences': 2 });
  });

  it('writes an earlier-unit portrait from recorded deeds and logs the check tokens', async () => {
    const { results } = scene([['Maren works.'], ['Maren returns.'], ['Maren learned rigging beside a red door.']], {
      c1p1: [['Maren']],
      c2p1: [['Maren']],
      c3p1: [['Maren']],
    });
    const first = apply(0, [{ id: 0, line: 'Maren is a harbour pilot.', looks: ['silver hair'], nature: ['quiet'], lately: 'At the bar.' }]);
    first.events.push({ n: 1, unit: 0, era: 'present', text: 'Maren took the helm.', who: [0], where: null, weight: 3, quote: null });
    const strands = {
      c1: { note: 'Maren runs the harbour' },
      c2: { strand: 'A' },
      c3: { strand: 'new', when: 'before', than: 'A', note: 'Maren in her youth' },
    };
    const summary = 'She can be trusted with responsibility.';
    const ctx = fakeStepContext({ ...results, strands, profiles: { c1: first } }, ({ system }) => {
      if (system === PORTRAIT_SYSTEM) return portraitPoints(summary);
      if (system === PORTRAIT_CHECK_SYSTEM) return checkedPortrait;
      return JSON.stringify({
        people: [
          {
            id: 0,
            intro: 'Maren had a long day.',
            looks: ['red cap'],
            bonds: ['Tobin: mentor she admires'],
            skills: ['Rigging: repairs halyards'],
          },
        ],
      });
    });
    const complete = ctx.complete.bind(ctx);
    ctx.complete = async (request) => ({ ...(await complete(request)), usage: { input: 200, output: 30 } });
    const logger = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    try {
      const result = await runPeopleWithOpenings(plusProfilesStep(), ctx, { id: 'c3' });
      expect(result).toMatchObject({ era: 'earlier', changes: [{ texts: { intro: summary } }], dropped: { era: 1, 'tier-or-field': 1 } });
      expect(ctx.requests).toHaveLength(3);
      expect(ctx.requests[1].user).toBe(
        JSON.stringify({
          name: 'Maren',
          line: 'Maren is a harbour pilot.',
          time: 'main story',
          nature: [{ id: 'n1', chapter: 1, text: 'quiet' }],
          bonds: [],
          deeds: [{ id: 'd1', chapter: 1, text: 'Maren took the helm.' }],
          others: [],
        }),
      );
      expect(ctx.requests[1].system).toBe(PORTRAIT_SYSTEM);
      expect(ctx.requests[1].user).not.toMatch(/red door|At the bar/);
      expect(logger.mock.calls.some(([message]) => String(message).includes('portraitCalls=2 portraitInputTokens=400 portraitOutputTokens=60'))).toBe(
        true,
      );
    } finally {
      logger.mockRestore();
    }
  });

  it('writes a grounded opening after a join and dates its deeds', async () => {
    const { results, read, sections } = scene([['Shade entered.'], ['Maren appeared.'], ['Shade is Maren.'], ['Maren returned.']], {
      c1p1: [['Shade']],
      c2p1: [['Maren']],
      c3p1: [['Shade'], ['Maren']],
      c4p1: [['Maren']],
    });
    const review: StoryReviewResult = {
      ...results.review.cast,
      cast: [{ id: 1, name: 'Maren', kind: 'character', members: [1, 0] }],
      joins: [{ member: 0, into: 1, chapter: 3, at: { passage: 'c3p1', offset: 0, text: 'Shade is Maren' }, reveal: true }],
    };
    const alias = apply(0, [{ id: 0, looks: ['threadbare coat'] }], undefined, 'present', [{ ...maren, name: 'Shade' }]);
    alias.changes[0].texts = { intro: 'Shade is hard to recognize.' };
    const head = apply(1, [{ id: 1, line: 'Maren is a harbour pilot.', nature: ['patient'] }], undefined, 'present', [{ ...maren, id: 1 }]);
    head.changes[0].texts!.intro = 'She has a patient manner.';
    const note = 'Shade waits while the sailors give their accounts.';
    const event = 'Shade convenes a hearing for the sailors.';
    alias.changes[0].note = note;
    alias.events.push({ n: 1, unit: 0, text: event, who: [0], quote: null, where: null, era: 'present', weight: 3 });
    const summary = 'She listens before judging.';
    const ctx = fakeStepContext(
      { ...results, review: { cast: review }, profiles: { c1: alias, c2: head } },
      ({ system }) =>
        system === PORTRAIT_SYSTEM ? portraitPoints(summary, ['d1', 'd2']) : system === PORTRAIT_CHECK_SYSTEM ? checkedPortrait : '{"people":[]}',
      { text: { sections, language: 'en' } as StoryGuideSubject['text'] },
    );
    const step = plusProfilesStep();
    const fingerprint = step.fingerprint(ctx, { id: 'c3' });
    const otherAlias = { ...alias, changes: [{ ...alias.changes[0], add: [{ field: 'looks', text: 'green cloak', era: 'present' }] }] };
    const other = fakeStepContext({ ...results, review: { cast: review }, profiles: { c1: otherAlias, c2: head } });
    expect(step.fingerprint(other, { id: 'c3' })).not.toBe(fingerprint);
    const result = await runPeopleWithOpenings(step, ctx, { id: 'c3' });
    expect(ctx.requests).toHaveLength(3);
    expect(ctx.requests[0].user).not.toContain('intro:');
    expect(JSON.parse(ctx.requests[1].user)).toEqual({
      name: 'Maren',
      line: 'Maren is a harbour pilot.',
      time: 'main story',
      nature: [{ id: 'n1', chapter: 2, text: 'patient' }],
      bonds: [],
      deeds: [
        { id: 'd1', chapter: 1, text: note },
        { id: 'd2', chapter: 1, text: event },
      ],
      others: [],
      scenes: ['Shade is Maren.'],
    });
    expect(result.changes).toMatchObject([{ id: 1, texts: { intro: summary }, points: [{ text: summary }] }]);
    result.changes[0].points![0].evidence.push({ unit: 3, text: 'A future reveal.' });
    const build = fakeStepContext({ ...results, review: { cast: review }, profiles: { c1: alias, c2: head, c3: result } }, undefined, ctx.subject);
    const payload = (await createPlusStoryGuidePipeline({ read }).assemble({ ...build, coverage: 1, format: 1 })) as PlusStoryGuidePayload;
    const entry = payload.entities.find(({ name }) => name === 'Maren')!;
    const versions = entry.card?.sections.find(({ id }) => id === 'intro')?.versions;
    const latest = versions?.at(-1);
    expect(latest).toBeDefined();
    expect(latest?.points).toEqual([
      {
        text: summary,
        evidence: [
          { through: { s: 0, end: true }, text: note },
          { through: { s: 0, end: true }, text: event },
        ],
      },
    ]);
    expect(latest?.text).toBe(latest?.points?.map(({ text }) => text).join(' '));
    expect(latest?.points?.every(({ evidence }) => evidence.every(({ through }) => compareAnchors(through, latest.through) <= 0))).toBe(true);
  });

  it('shows the newest three eligible events in the last four appearance units and avoids repeating major events in Key events', () => {
    const through = (s: number) => ({ s, end: true as const });
    const card: ForkStoryGuideCard = {
      v: 1 as const,
      tier: 'full' as const,
      appearanceUnits: [0, 2, 4, 6, 8, 10].map(through),
      sections: [
        { id: 'intro', label: 'Summary', type: 'text' as const, versions: [{ through: through(0), text: 'Quiet and patient.' }] },
        { id: 'looks', label: 'Appearance', type: 'facts' as const, facts: [{ from: through(0), text: 'Silver hair' }] },
        { id: 'lately', label: 'Now', type: 'text' as const, versions: [{ through: through(8), text: 'At the quay.' }] },
      ],
    };
    const entity = {
      name: 'Maren',
      key: 'maren',
      kind: 'character' as const,
      card,
      joins: [],
      names: [],
      fixed: false,
      lines: [{ through: through(0), text: 'Maren is a harbour pilot.' }],
    };
    const event = (id: number, unit: number, text: string, weight: 2 | 3 = 3): ForkStoryGuideEvent => ({
      id,
      through: through(unit),
      text,
      who: ['maren'],
      weight,
    });
    const events = [
      event(1, 0, 'Maren earned her licence.'),
      event(2, 2, 'Maren opened a chandlery.', 2),
      event(3, 4, 'Maren sold her skiff.'),
      event(4, 5, 'Maren lost her berth.'),
      event(5, 6, 'Maren bought a dinghy.', 2),
      { ...event(6, 8, 'Maren gained the charter.'), replaces: 3 },
      { ...event(7, 8, 'Orrin was imprisoned.'), who: ['orrin', 'maren'] },
      event(8, 8, 'Maren took an apprentice.', 2),
      event(9, 10, 'Maren resigned.'),
    ];
    expect(renderCardDescription(entity, card, events, ({ s }) => s <= 8)).toBe(
      [
        'Maren is a harbour pilot. Quiet and patient.',
        'Appearance: Silver hair',
        'Now: At the quay.',
        '- Maren bought a dinghy.',
        '- Maren gained the charter.',
        '- Maren took an apprentice.',
        'Key events',
        '- Maren earned her licence.',
        '- Maren lost her berth.',
      ].join('\n'),
    );
    expect(renderCardDescription(entity, card, events, ({ s }) => s <= 4)).toContain(
      'Now\n- Maren earned her licence.\n- Maren opened a chandlery.\n- Maren sold her skiff.',
    );
    expect(renderCardDescription(entity, card, events.slice(0, 2), ({ s }) => s <= 8)).toContain(
      'Appearance: Silver hair\nNow: At the quay.\n- Maren opened a chandlery.\nKey events\n- Maren earned her licence.',
    );
  });

  it('orders recent events in one chapter by where the book tells them', () => {
    const through = { s: 3, end: true as const };
    const card: ForkStoryGuideCard = { v: 1, tier: 'full', sections: [], appearanceUnits: [through] };
    const entity = { name: 'Maren', key: 'maren', kind: 'character' as const, joins: [], names: [], fixed: false, lines: [] };
    const told = (id: number, o: number, text: string): ForkStoryGuideEvent => ({
      id,
      through,
      at: { s: 3, o, q: text },
      text,
      who: ['maren'],
      weight: 3,
    });
    const events = [told(1, 900, 'Maren left the harbour.'), told(2, 100, 'Maren won the case.'), told(3, 500, 'Maren was paid.')];
    expect(renderCardDescription(entity, card, events, () => true)).toContain(
      'Now\n- Maren won the case.\n- Maren was paid.\n- Maren left the harbour.',
    );
  });

  it('shows the first and last three major events in story order and counts the hidden middle', () => {
    const through = (s: number) => ({ s, end: true as const });
    const card: ForkStoryGuideCard = { v: 1, tier: 'full', sections: [], appearanceUnits: [through(9)] };
    const entity = { name: 'Maren', key: 'maren', kind: 'character' as const, joins: [], names: [], fixed: false, lines: [] };
    const events: ForkStoryGuideEvent[] = [
      'Maren joined the guild.',
      'Maren earned her licence.',
      'Maren became a captain.',
      'Maren lost her berth.',
      'Maren settled inland.',
      'Tobin took Maren in.',
      'Maren swore to protect Tobin.',
      'Maren inherited the quay.',
      'Maren took on a partner.',
      'Maren retired.',
      'Maren left Saltmere.',
    ].map((text, id) => ({
      id,
      through: through(id),
      text,
      who: ['maren'],
      weight: id === 8 ? 2 : 3,
      ...(id === 5 || id === 6 ? { earlier: true } : {}),
    }));
    const render = (cut: number) => renderCardDescription(entity, card, events, ({ s }) => s <= cut);
    expect(render(9)).toBe(
      [
        'Now',
        '- Maren retired.',
        'Key events',
        'Earlier',
        '- Tobin took Maren in.',
        '- Maren swore to protect Tobin.',
        '- Maren joined the guild.',
        '- Maren lost her berth.',
        '- Maren settled inland.',
        '- Maren inherited the quay.',
        '2 more in the timeline',
      ].join('\n'),
    );
    expect(render(4).match(/^- /gmu)).toHaveLength(5);
    expect(render(4)).not.toContain('more in the timeline');
  });

  it('splits people overflow into a second request with no event block', async () => {
    const names: SyntheticEntry[] = Array.from({ length: 31 }, (_, id) => [`Sailor${String.fromCharCode(65 + (id % 26)).repeat(id < 26 ? 1 : 2)}`]);
    const passage = names.map(([name]) => name).join(', ') + ' watched the tide.';
    const { results } = scene([[passage, passage, passage]], { c1p1: names, c1p2: names, c1p3: names });
    const ctx = fakeStepContext(results, () => '{"people":[]}');
    await plusProfilesStep().run(ctx, { id: 'c1' });
    expect(ctx.requests).toHaveLength(2);
    expect(ctx.requests[0].user.match(/^\[\d+\]/gm)).toHaveLength(30);
    expect(ctx.requests[0].user).toContain('Recorded events:');
    expect(ctx.requests[1].user.match(/^\[\d+\]/gm)).toHaveLength(1);
    expect(ctx.requests[1].user).not.toContain('Recorded events:');
  });

  it('composes legacy prose with identity first, Now second and fewer than 110 words', () => {
    const cards = replayCards([]).cards;
    const intro = 'She knows the harbour like her own hand. '.repeat(4).trim();
    apply(
      0,
      [
        {
          id: 0,
          line: 'Maren is a harbour pilot.',
          lately: 'She is bringing the grain fleet toward the river mouth while the landing crew watches the tide for a chance to cross.',
          looks: ['silver spectacles with copper rims', 'a patched cloak with brass buttons'],
          nature: ['trusting with every local captain'],
          skills: ['Charts: knows the tidal shallows around the outer estuary'],
        },
      ],
      cards,
    );
    cards.get(0)!.texts.intro = { text: intro, from: 0 };
    const composed = composeCard('character', cards.get(0)!);
    expect(composed.startsWith('Maren is a harbour pilot. ' + intro + ' Now:')).toBe(true);
    expect(composed).toContain('Appearance:');
    expect(composed).not.toContain('Summary:');
    expect(splitWords(composed).length).toBeLessThan(110);
  });
});

describe('trimFactAtClause', () => {
  it('keeps whole clauses of a long fact', () => {
    expect(trimFactAtClause('tall and lean, with a scar across one cheek and a habit of humming old harbour songs', 10)).toBe('tall and lean');
  });

  it('drops a long fact with no clause break instead of cutting it mid-phrase', () => {
    expect(trimFactAtClause('wears a faded blue coat with brass buttons over a shirt of salt-stained linen', 10)).toBeNull();
  });

  it('leaves a short fact alone', () => {
    expect(trimFactAtClause('wiry and sun-browned', 10)).toBe('wiry and sun-browned');
  });
});

describe('earlier marker echo', () => {
  it('strips an echoed earlier marker from a fact', () => {
    const cards = replayCards([]).cards;
    const result = apply(0, [{ id: 0, nature: ['stubborn and proud (earlier)'] }], cards);
    expect(result.changes[0].add?.[0].text).toBe('stubborn and proud');
  });
});

it('asks for main-story facts in the people call and versions death prose at the unit that shows the death', async () => {
  const marenEntry: SyntheticEntry[] = [['Maren']];
  const { results, read, sections } = scene(
    [
      ['Maren guides the skiffs.'],
      ['Maren waits beside the signal tower.'],
      ['Maren dies saving a pilot.'],
      ['The pilots speak of Maren at dinner.'],
    ],
    { c1p1: marenEntry, c2p1: marenEntry, c3p1: marenEntry, c4p1: marenEntry },
  );
  const profiles: Record<string, CardUnitResult> = {};
  const strands = { c1: { note: 'The river pilots' }, c2: { strand: 'A' }, c3: { strand: 'A' }, c4: { strand: 'A' } };
  const step = plusProfilesStep();
  const run = async (id: string, person: object) => {
    const ctx = fakeStepContext(
      { ...results, profiles, strands },
      (request) => {
        if (request.system === PORTRAIT_CHECK_SYSTEM) return checkedPortrait;
        if (request.system !== PORTRAIT_SYSTEM) return JSON.stringify({ people: [{ id: 0, ...person }] });
        const { time } = JSON.parse(request.user) as { time: string };
        return portraitPoints(time === 'deceased' ? 'She valued fairness.' : 'She values fairness.');
      },
      { text: { sections, language: 'en' } as StoryGuideSubject['text'] },
    );
    profiles[id] = await runPeopleWithOpenings(step, ctx, { id });
    return ctx;
  };
  await run('c1', { line: 'Maren is the river pilot.', looks: ['grey hair'] });
  const alive = await run('c2', {
    note: 'Maren gives equal pay to each crew member.',
    nature: ['values fairness'],
    skills: ['Signals: guides skiffs by lantern'],
  });
  expect(alive.requests[0].user).toContain('needs main-story nature and bonds');
  expect(alive.requests[0].system).toContain('check the resulting card before answering');
  expect(alive.requests[0].user).not.toContain('deceased');
  expect(JSON.parse(alive.requests[1].user)).toMatchObject({ time: 'main story', deeds: [{ text: 'Maren gives equal pay to each crew member.' }] });
  const death = await run('c3', {
    died: true,
    line: 'Maren was the river pilot.',
    lately: 'Dead after rescuing a pilot.',
    restate: [{ tag: 'N1', text: 'valued fairness' }],
  });
  expect(JSON.parse(death.requests[1].user)).toMatchObject({ time: 'deceased', deeds: [{ text: 'Maren gives equal pay to each crew member.' }] });
  const later = await run('c4', {});
  expect(later.requests[0].user).toContain('| deceased');
  const payload = await createPlusStoryGuidePipeline({ read }).assemble({ ...later, coverage: 1, format: 1 });
  const entity = payload.entities.find(({ name }) => name === 'Maren')!;
  const render = (s: number) => renderCardDescription(entity, entity.card, [], (at) => at.s <= s, payload.strands);
  expect(render(1)).toContain('Maren is the river pilot. She values fairness.');
  expect(render(1)).not.toMatch(/was the river pilot|valued fairness|Dead after/);
  expect(render(2)).toContain('Maren was the river pilot. She valued fairness.');
  expect(render(2)).toContain('Dead after rescuing a pilot.');
});

it('passes the visible chapter split to place generation and asks for standalone lines at every tier', async () => {
  const place: SyntheticEntry = ['Saltmere', [], 'place'];
  const quay: SyntheticEntry = ['Spar Quay', [], 'place'];
  const { results } = scene(
    [
      ['Maren and Tobin land in Saltmere and pass Spar Quay.'],
      ['Years earlier, Saltmere was a small river town.', 'Tobin visited Saltmere on a training voyage.'],
      ['Maren returns to Saltmere with the river fleet.'],
    ],
    { c1p1: [place, quay], c2p1: [place], c2p2: [place], c3p1: [place] },
    { 2: [1, 1] },
  );
  const strands = {
    c1: { note: 'The river fleet' },
    c2: { strand: 'new', than: 'A', when: 'before', note: 'Training voyages', label: 'Early training voyages' },
    c3: { strand: 'A' },
  };
  const ctx = fakeStepContext({ ...results, strands }, () => '{"cards":[]}');
  const step = nonCharacterCardsStep();
  await step.run(ctx, { id: 'c1' });
  await step.run(ctx, { id: 'c2p2' });
  await step.run(ctx, { id: 'c3' });
  expect(ctx.requests[0].user).toContain('Spar Quay | line');
  expect(ctx.requests[0].system).toContain('including for brief and line-only cards');
  expect(ctx.requests[0].system).toContain('isolated search result');
  expect(ctx.requests[0].user).not.toContain('Early training voyages');
  expect(ctx.requests[1].system).toContain('facts from it in the past tense');
  expect(ctx.requests[1].user).toContain('mentioned in main story 1 chapters; earlier time "Early training voyages" 1 chapters');
  expect(ctx.requests[2].user).toContain('mentioned in main story 2 chapters; earlier time "Early training voyages" 1 chapters');
});

it('retypes fiction ideas the review names as characters or groups', async () => {
  const goddess: SyntheticEntry = ['Mother Brine', [], 'idea'];
  const people: SyntheticEntry = ['Hollin', [], 'idea'];
  const custom: SyntheticEntry = ['Tide Oath', [], 'idea'];
  const { results } = scene([['Maren prays to Mother Brine, swears the Tide Oath and trades with the Hollin.']], {
    c1p1: [['Maren', [], 'character'], goddess, people, custom],
  });
  const id = (name: string) => results.merge.book.entities.find((entity) => entity.name === name)!.id;
  const review = (await plusReviewStep().run(
    fakeStepContext(results, (request) => {
      expect(request.system).toContain('characterIds');
      expect(request.system).toContain('a people or nationality');
      return JSON.stringify({ groups: [], groupIds: [id('Hollin')], characterIds: [id('Mother Brine'), id('Hollin'), 999] });
    }),
    { id: 'cast' },
  )) as PlusReviewResult;
  const kind = (name: string) => review.cast.find((entry) => entry.id === id(name))!.kind;
  expect(kind('Hollin')).toBe('group');
  expect(kind('Mother Brine')).toBe('character');
  expect(kind('Tide Oath')).toBe('idea');
  expect(review.characterIds).toEqual([id('Mother Brine')]);
});

it('ranks a place role by chapters set there, not chapters that mention it', async () => {
  const harbour: SyntheticEntry = ['Saltmere', [], 'place'];
  const city: SyntheticEntry = ['Kestrel', [], 'place'];
  const { results } = scene(
    [['In Kestrel, Maren remembers Saltmere.'], ['Years earlier, Tobin ran along the Saltmere quay.'], ['In Kestrel, Maren writes to Saltmere.']],
    { c1p1: [city, harbour], c2p1: [harbour], c3p1: [city, harbour] },
    { 2: [1, 1] },
  );
  const strands = {
    c1: { note: 'The river fleet', setting: 'Kestrel' },
    c2: { strand: 'new', than: 'A', when: 'before', note: 'Childhood', label: 'Childhood at the harbour', setting: 'Saltmere' },
    c3: { strand: 'A', setting: 'Kestrel' },
  };
  const ctx = fakeStepContext({ ...results, strands }, () => '{"cards":[]}');
  const step = nonCharacterCardsStep();
  for (const { id } of step.units(ctx)) await step.run(ctx, { id });
  const last = ctx.requests.at(-1)!.user;
  const saltmere = last.slice(last.indexOf('Saltmere |'));
  expect(saltmere).toContain('set here in main story 0 chapters; earlier time "Childhood at the harbour" 1 chapters');
  expect(saltmere).toContain('mentioned in main story 2 chapters');
  expect(saltmere).toContain('mostly set here in: earlier time "Childhood at the harbour"');
  expect(last).toContain('set here in main story 2 chapters');
  expect(ctx.requests[0].system).toContain('only name it');
  expect(ctx.requests[0].system).not.toMatch(/\bstrand\b[^s]*Maren/);
});

it('dates shipped ties from all evidence, expires replaced ties and supplements Known members at their anchor', async () => {
  const marenEntry: SyntheticEntry = ['Maren'];
  const alder: SyntheticEntry = ['Alder Hall', [], 'place'];
  const rook: SyntheticEntry = ['Rook House', [], 'place'];
  const beacons: SyntheticEntry = ['Seven Beacons', [], 'idea', 'A pantheon of river gods'];
  const verna: SyntheticEntry = ['Verna', [], 'character', 'A river god'];
  const chapters = [
    ['Maren pilots barges near Alder Hall, the harbour office at the mouth of the river.'],
    [
      'Maren lived at Alder Hall and worked for Alder Hall.',
      'Maren lived at Alder Hall in her youth.',
      'Maren lived at Alder Hall during training.',
      'Maren lived at Alder Hall before her first voyage.',
    ],
    ['Maren still lives at Alder Hall. Verna belongs to the Seven Beacons.'],
    ['Maren now lives at Rook House and works for Rook House as its pilot.'],
  ];
  const { results, read, sections } = scene(chapters, {
    c1p1: [marenEntry, alder],
    c2p1: [marenEntry, alder],
    c2p2: [marenEntry, alder],
    c2p3: [marenEntry, alder],
    c2p4: [marenEntry, alder],
    c3p1: [marenEntry, alder, verna, beacons],
    c4p1: [marenEntry, rook],
  });
  const review = await plusReviewStep().run(
    fakeStepContext(results, (request) => {
      expect(request.system).toContain('A pantheon (the Seven Lanterns, individually named gods)');
      return JSON.stringify({ groups: [], groupIds: [results.merge.book.entities.find(({ name }) => name === 'Seven Beacons')!.id] });
    }),
    { id: 'cast' },
  );
  const reads = Object.fromEntries(
    Object.entries(results.names).map(([passage, result]) => {
      const quote = results.text.book.passages.find(({ id }) => id === passage)!.text.split('. ')[0];
      const to = passage === 'c4p1' ? 'Rook House' : 'Alder Hall';
      const relations = passage === 'c1p1' ? [] : [{ a: 'Maren', b: to, type: 'lives_at', quote }];
      if (passage === 'c2p1' || passage === 'c4p1') relations.push({ a: 'Maren', b: to, type: 'works_for', quote });
      if (passage === 'c3p1') relations.push({ a: 'Verna', b: 'Seven Beacons', type: 'member_of', quote: 'Verna belongs to the Seven Beacons.' });
      return [passage, { ...result, relations }];
    }),
  );
  const strands = {
    c1: { note: 'The main river voyages' },
    c2: { strand: 'new', than: 'A', when: 'before', note: 'Pilot training' },
    c3: { strand: 'A' },
    c4: { strand: 'A' },
  };
  const groupId = results.merge.book.entities.find(({ name }) => name === 'Seven Beacons')!.id;
  const data = {
    ...results,
    names: reads,
    review: { cast: review },
    strands,
    cards: {
      c4: {
        unit: 3,
        era: 'present',
        events: [],
        dropped: {},
        raw: [],
        changes: [{ id: groupId, tier: 'full', add: [{ field: 'members', text: 'Verna: river god', era: 'present' }] }],
      },
    },
  };
  const ctx = fakeStepContext(data, undefined, { text: { sections, language: 'en' } as StoryGuideSubject['text'] });
  const payload = await createPlusStoryGuidePipeline({ read }).assemble({ ...ctx, coverage: 1, format: 1 });
  const findTie = (type: string, b: string) => payload.ties.find((tie) => tie.a === 'maren' && tie.type === type && tie.b === b)!;
  const lives = findTie('lives_at', 'alder-hall');
  const works = findTie('works_for', 'alder-hall');
  expect(lives.count).toBe(5);
  expect(lives.quotes).toHaveLength(3);
  expect(lives).not.toHaveProperty('earlier');
  expect(works).toMatchObject({ earlier: true, until: findTie('works_for', 'rook-house').at });
  expect(lives.until).toEqual(findTie('lives_at', 'rook-house').at);
  expect(findTie('lives_at', 'rook-house')).not.toHaveProperty('until');

  const group = payload.entities.find(({ name }) => name === 'Seven Beacons')!;
  const maren = payload.entities.find(({ name }) => name === 'Maren')!;
  const render = (entity: typeof group, cut: number, ties: typeof payload.ties = []) =>
    renderCardDescription(
      entity,
      entity.card,
      [],
      ({ s }) => s <= cut,
      payload.strands,
      payload.entities,
      ties,
      () => 'The new harbour',
    );
  expect(group.kind).toBe('group');
  expect(render(group, 1)).not.toContain('Verna');
  expect(render(group, 2)).toContain('Known members: Verna');
  expect(render(group, 3)).toContain('Known members: Verna: river god');
  expect(render(group, 3)).not.toContain('river god; Verna');
  expect(render(maren, 2, payload.ties)).toContain('works for Alder Hall (earlier)');
  expect(render(maren, 2, payload.ties)).not.toContain('until');
  expect(render(maren, 3, payload.ties)).toContain('works for Alder Hall (earlier, until The new harbour)');
  const lateStrand = payload.ties.map((tie) => (tie === works ? { ...tie, earlier: true as const, strands: ['late'] } : tie));
  const renderLate = (cut: number) =>
    renderCardDescription(
      maren,
      maren.card,
      [],
      ({ s }) => s <= cut,
      [...(payload.strands ?? []), { id: 'late', earlier: [{ from: { s: 3, end: true } }] }],
      payload.entities,
      lateStrand,
      () => 'The new harbour',
    );
  expect(renderLate(2)).toContain('works for Alder Hall');
  expect(renderLate(2)).not.toContain('works for Alder Hall (earlier');
  expect(renderLate(3)).toContain('works for Alder Hall (earlier, until The new harbour)');
  const legacyTies = payload.ties.map((tie) => {
    const legacy = { ...tie };
    delete legacy.earlier;
    delete legacy.until;
    return legacy;
  });
  const replayData = { ...data, text: { book: { ...data.text.book, key: payload.textKey } }, cards: {} };
  const stored = Object.entries(replayData).flatMap(([step, units]) => Object.entries(units).map(([unit, result]) => ({ step, unit, result })));
  const raw = new Map((await read(ctx.subject.file)).book.sections.map(({ index, text }) => [index, text]));
  const replayed = await replayCardPayload(stored, { ...payload, ties: legacyTies }, raw);
  expect(replayed.ties).toEqual(legacyTies);
});

it('requires roles in full and brief place openings and re-asks when the main strand changes without another sighting', async () => {
  const saltmere: SyntheticEntry = ['Saltmere', [], 'place'];
  const alder: SyntheticEntry = ['Alder', [], 'place'];
  const { results, read, sections } = scene(
    [
      ['Saltmere overlooks Alder. Saltmere has a walled quay.', 'Saltmere borders Alder.', 'Saltmere trades with Alder.', 'Saltmere has a river.'],
      ['Maren sails to distant waters. '.repeat(25), ...Array.from({ length: 71 }, () => 'The wind blew.')],
    ],
    { c1p1: [saltmere, alder], c1p2: [saltmere, alder], c1p3: [saltmere, alder], c1p4: [saltmere], c2p1: [['Maren']] },
  );
  const strands = {
    c1: { note: 'Maren as a child', label: 'Childhood at the harbour' },
    c2: { strand: 'new', than: 'A', when: 'after', note: 'Maren at sea' },
  };
  const place = results.merge.book.entities.find(({ name }) => name === 'Saltmere')!.id;
  const second = results.merge.book.entities.find(({ name }) => name === 'Alder')!.id;
  const intro = 'Saltmere is a port town. Its quay is walled.';
  const world = nonCharacterCardsStep();
  const seed = { ...results, strands };
  const missing = fakeStepContext(seed, () =>
    JSON.stringify({
      cards: [
        { id: place, intro },
        { id: second, intro: 'Alder is a village.' },
      ],
    }),
  );
  const rejected = (await world.run(missing, { id: 'c1' })) as CardUnitResult;
  expect(missing.requests[0].user).toMatch(/Saltmere \| full/u);
  expect(missing.requests[0].user).toMatch(/Alder \| brief/u);
  expect(rejected.dropped['missing-role']).toBe(2);
  expect(rejected.changes.every(({ texts }) => !texts?.intro)).toBe(true);

  const first = fakeStepContext(seed, () => JSON.stringify({ cards: [{ id: place, intro, role: 'where the main story takes place' }] }));
  const opening = (await world.run(first, { id: 'c1' })) as CardUnitResult;
  const rebase = fakeStepContext({ ...seed, cards: { c1: opening } }, () =>
    JSON.stringify({ cards: [{ id: place, role: 'setting of Maren’s childhood flashbacks' }] }),
  );
  expect(world.units(rebase)).toContainEqual({ id: 'c2' });
  const update = (await world.run(rebase, { id: 'c2' })) as CardUnitResult;
  expect(rebase.requests[0].user).toContain('Timeline role changed\nRole required');
  expect(rebase.requests[0].user).toContain('earlier time "Childhood at the harbour" 1 chapters');
  expect(update.changes).toContainEqual(expect.objectContaining({ id: place, texts: { role: 'setting of Maren’s childhood flashbacks' } }));

  const build = fakeStepContext({ ...seed, cards: { c1: opening, c2: update } }, undefined, {
    text: { sections, language: 'en' } as StoryGuideSubject['text'],
  });
  const payload = await createPlusStoryGuidePipeline({ read }).assemble({ ...build, coverage: 1, format: 1 });
  const saltmereCard = payload.entities.find(({ name }) => name === 'Saltmere')!;
  const render = (cut: number) => renderCardDescription(saltmereCard, saltmereCard.card, [], ({ s }) => s <= cut, payload.strands);
  expect(render(0)).toBe('Saltmere is a port town, where the main story takes place. Its quay is walled.');
  expect(render(1)).toBe('Saltmere is a port town, setting of Maren’s childhood flashbacks. Its quay is walled.');
});

it('keeps the previous line and intro when a stored later update contains blank versions', async () => {
  const place: SyntheticEntry = ['Saltmere', [], 'place'];
  const { results, read, sections } = scene(
    [['Saltmere has a walled quay.', 'Saltmere trades in grain.', 'Saltmere holds a fair.'], ['Saltmere watches the tide.']],
    { c1p1: [place], c1p2: [place], c1p3: [place], c2p1: [place] },
  );
  const line = 'A port town with a walled quay';
  const intro = 'Saltmere is a port town.';
  const first: CardUnitResult = {
    unit: 0,
    era: 'present',
    raw: [],
    events: [],
    dropped: {},
    changes: [{ id: 0, tier: 'full', texts: { line, intro } }],
  };
  const blank: CardUnitResult = {
    ...first,
    unit: 1,
    changes: [{ id: 0, tier: 'full', texts: { line: ' ', intro: '\n\t' } }],
  };
  expect(replayCards([first, blank]).cards.get(0)?.texts).toEqual({ line: { from: 0, text: line }, intro: { from: 0, text: intro } });
  const build = fakeStepContext({ ...results, cards: { c1: first, c2: blank } }, undefined, {
    text: { sections, language: 'en' } as StoryGuideSubject['text'],
  });
  const payload = await createPlusStoryGuidePipeline({ read }).assemble({ ...build, coverage: 1, format: 1 });
  const saltmere = payload.entities[0];
  expect(saltmere.lines.map(({ text }) => text)).toEqual([line]);
  expect(saltmere.card?.sections.find(({ id }) => id === 'intro')?.versions?.map(({ text }) => text)).toEqual([intro]);
});

it('asks a one-passage set for named members and merges them with ties by entity', async () => {
  const quote = 'Mira Vale, Oren and Tavi are three of the Seven Winds';
  const { results, read, sections } = scene([[`${quote}. Mira steers the river ships.`]], {
    c1p1: [['Mira Vale', ['Mira']], ['Oren'], ['Tavi'], ['Seven Winds', [], 'idea', 'Gods who steer ships']],
  });
  const groupId = results.merge.book.entities.find(({ name }) => name === 'Seven Winds')!.id;
  const review = applyPlusReview([], results.merge.book, results.text.book, undefined, new Set([groupId]));
  const names = {
    ...results.names,
    c1p1: {
      ...results.names.c1p1,
      relations: [
        { a: 'Mira Vale', b: 'Seven Winds', type: 'member_of', quote },
        { a: 'Tavi', b: 'Seven Winds', type: 'member_of', quote },
      ],
    },
  };
  const seed = { ...results, names, review: { cast: review }, strands: { c1: { note: 'Life at the harbour' } } };
  const world = nonCharacterCardsStep(['mira-vale']);
  const ctx = fakeStepContext(seed, () =>
    JSON.stringify({
      cards: [
        {
          id: groupId,
          intro: 'The Seven Winds are gods who steer ships.',
          role: 'part of the main story',
          members: ['Mira: steers river ships', 'Oren'],
        },
      ],
    }),
  );
  expect(world.units(ctx)).toEqual([{ id: 'c1' }]);
  const update = (await world.run(ctx, { id: 'c1' })) as CardUnitResult;
  expect(ctx.requests[0].user).toContain('Seven Winds | brief');
  expect(ctx.requests[0].system).toContain('including named beings in a set');
  expect(update.changes[0].add?.map(({ text }) => text)).toEqual(['Mira: steers river ships', 'Oren']);
  const build = fakeStepContext({ ...seed, cards: { c1: update } }, undefined, { text: { sections, language: 'en' } as StoryGuideSubject['text'] });
  const payload = await createPlusStoryGuidePipeline({ read }, { benchFocus: ['mira-vale'] }).assemble({ ...build, coverage: 1, format: 1 });
  expect(payload.ties).toContainEqual(expect.objectContaining({ a: 'mira-vale', b: 'seven-winds', type: 'member_of' }));
  const group = payload.entities.find(({ key }) => key === 'seven-winds')!;
  const members = group.card?.sections.find(({ id }) => id === 'members')?.facts;
  expect(members?.filter(({ until }) => !until).map(({ text }) => text)).toEqual(['Mira: steers river ships', 'Oren', 'Tavi']);
  expect(members?.find(({ text }) => text === 'Mira Vale')?.until).toEqual({ s: 0, end: true });
});

describe('card text order in prompts', () => {
  it('prints texts in one order whatever order they were stored in', () => {
    const line = { text: 'harbour pilot on the north quay', from: 0 };
    const lately = { text: 'searching the reef for a lost boat', from: 0 };
    const first = replayCards([]).cards;
    const second = replayCards([]).cards;
    apply(0, [{ id: 0, line: line.text }], first);
    apply(0, [{ id: 0, line: line.text }], second);
    first.get(0)!.texts = { lately, line };
    second.get(0)!.texts = { line, lately };
    const prompt = cardRowPrompt(maren, first, false);
    expect(cardRowPrompt(maren, second, false)).toBe(prompt);
    expect(prompt.indexOf('line: ')).toBeLessThan(prompt.indexOf('lately: '));
  });
});
