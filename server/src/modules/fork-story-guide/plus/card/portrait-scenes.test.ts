import { describe, expect, it } from 'vitest';

import { applyCardChange, contentWords, type CardState } from './card-state';
import type { CardEvent } from './card-events';
import { portraitDeeds, portraitEvents } from './portrait-evidence';
import { isStrictCompatible, strictSchema } from '../../../ai/adapters/ai-adapter-common';
import { validateJson } from '../../../ai/ai-json';
import { storyLexicon } from '../../../story-guides/pipeline/story-lexicon';
import { guardPortraitPoints, PORTRAIT_SYSTEM, portraitRequest, portraitScenes, shownPoints } from './portrait';

const lexicon = storyLexicon('en');
const shown = (...args: Parameters<typeof guardPortraitPoints>) => shownPoints(guardPortraitPoints(...args), new Set());

describe('portraitScenes', () => {
  it('keeps sentences naming the person with the sentence after, in reading order', () => {
    const passages = [
      { text: 'The hall was quiet. Joshen stepped forward first. "Those are our orders," he said. Nobody moved.' },
      { text: 'Morrelia laughed. Tribune Aurelis frowned at her.' },
    ];
    expect(portraitScenes(passages, ['Joshen', 'Tribune Aurelis'])).toEqual([
      'Joshen stepped forward first. "Those are our orders," he said.',
      'Tribune Aurelis frowned at her.',
    ]);
  });

  it('matches whole names only', () => {
    expect(portraitScenes([{ text: 'Joshenwood burned. Nothing else.' }], ['Joshen'])).toEqual([]);
  });

  it('keeps an abbreviated title with the name in a character scene', () => {
    const text = 'She greets Dr. Orveth at the quay. He waves back.';
    expect(portraitScenes([{ text }], ['Orveth'], lexicon.honorifics)).toEqual([text]);
  });

  it('keeps to the word budget and skips a pair that does not fit', () => {
    const pair = (words: number) => `Ana ${'walks '.repeat(words - 2)}far. Rain falls.`;
    const scenes = portraitScenes([{ text: [pair(250), pair(100), pair(100), pair(100), 'Ana waves. Done.'].join(' ') }], ['Ana']);
    expect(scenes.map((scene) => scene.split(' ').length)).toEqual([102, 102, 3]);
  });

  it('keeps at most six pairs', () => {
    expect(portraitScenes([{ text: 'Ana waves. Done. '.repeat(10) }], ['Ana'])).toHaveLength(6);
  });
});

describe('portrait evidence', () => {
  it('maps valid IDs, keeps past deeds for defining, and drops unsupported and narrated candidates', () => {
    const origin = { book: 1, chapter: 'The quay', at: { s: 0, end: true as const } };
    const defining = 'She learned navigation in exile.';
    const point = 'She puts apprentices first.';
    const event = 'Avera repairs a red schooner.';
    const dropped = {};
    const points = shown(
      {
        defining: { text: defining, evidence: ['d2', 'd1'] },
        points: [
          { text: point, evidence: ['unknown', 'd2', 'd2'] },
          { text: 'She repairs a red schooner.', evidence: ['d3'] },
          { text: 'She pushes others away.', evidence: ['unknown', 'd1'] },
        ],
      },
      [
        { id: 'd1', unit: -1, text: 'Learned navigation in exile', origin, past: true },
        { id: 'd2', unit: 2, text: 'Gave a berth to a new apprentice' },
        { id: 'd3', unit: 2, text: event },
      ],
      { visible: [], later: [] },
      dropped,
      contentWords('Avera'),
      'Avera is a sailor.',
    );
    expect(points).toEqual([
      { text: defining, evidence: [{ unit: -1, text: 'Learned navigation in exile', origin }] },
      { text: point, evidence: [{ unit: 2, text: 'Gave a berth to a new apprentice' }] },
    ]);
    expect(dropped).toEqual({ 'portrait-narration': 1, 'point-no-evidence': 1 });
  });

  it('drops defining when its citations contain only a current deed, trait and bond', () => {
    const dropped = {};
    const points = shown(
      { defining: { text: 'She repaired the red schooner.', evidence: ['d1', 'n1', 'b1'] }, points: [] },
      [
        { id: 'd1', unit: 1, text: 'Avera repairs the red schooner.' },
        { id: 'n1', unit: 1, text: 'Skilled at repairs', kind: 'nature' },
        { id: 'b1', unit: 1, text: 'Orveth: repairs ships with him', kind: 'bonds' },
      ],
      { visible: [], later: [] },
      dropped,
      contentWords('Avera'),
      'Avera is a sailor.',
    );
    expect(points).toEqual([]);
    expect(dropped).toEqual({ 'defining-not-background': 1 });
  });

  it('drops a point that only says a listed trait again and keeps one that says what it comes to', () => {
    const dropped = {};
    const points = shown(
      {
        defining: null,
        points: [
          { text: 'She is protective of her apprentices.', evidence: ['n1'] },
          { text: 'An apprentice in trouble gets her out of bed.', evidence: ['n1'] },
        ],
      },
      [{ id: 'n1', unit: 1, text: 'Protective of her apprentices', kind: 'nature' }],
      { visible: [], later: [] },
      dropped,
      contentWords('Avera'),
      'Avera is a sailor.',
    );
    expect(points.map(({ text }) => text)).toEqual(['An apprentice in trouble gets her out of bed.']);
    expect(dropped).toEqual({ 'point-restates-list': 1 });
  });

  it('drops a point that retells a cited note without using up its citation', () => {
    const text = 'She puts safety first.';
    const note = 'Avera mends the torn sails before setting out.';
    const dropped = {};
    const points = shown(
      {
        defining: null,
        points: [
          { text: 'She mends the torn sails before leaving.', evidence: ['d1'] },
          { text, evidence: ['d1'] },
        ],
      },
      [
        { id: 'd1', unit: 1, text: note },
        { id: 'd2', unit: 2, text },
      ],
      { visible: [], later: [] },
      dropped,
      contentWords('Avera'),
      'Avera is a sailor.',
    );
    expect(points).toEqual([{ text, evidence: [{ unit: 1, text: note }] }]);
    expect(dropped).toEqual({ 'portrait-narration': 1 });
  });

  it('keeps a close paraphrase of a trait with a supporting deed and rejects reuse of the trait alone', () => {
    const text = 'She is patient with novices.';
    const trait = 'Patient with novices';
    const deed = 'Avera gives a deckhand another turn at the helm.';
    const dropped = {};
    const points = shown(
      {
        defining: null,
        points: [
          { text, evidence: ['n1', 'd1'] },
          { text: 'She gives beginners time to learn.', evidence: ['n1'] },
        ],
      },
      [
        { id: 'n1', unit: 0, text: trait, kind: 'nature' },
        { id: 'd1', unit: 1, text: deed },
      ],
      { visible: [], later: [] },
      dropped,
      contentWords('Avera'),
      'Avera is a sailor.',
    );
    expect(points).toEqual([
      {
        text,
        evidence: [
          { unit: 0, text: trait },
          { unit: 1, text: deed },
        ],
      },
    ]);
    expect(dropped).toEqual({ 'point-same-evidence': 1 });
  });

  it('requires a fresh citation beyond defining and earlier kept points', () => {
    const defining = 'She grew up in exile.';
    const first = 'She takes novices seriously.';
    const dropped = {};
    const points = shown(
      {
        defining: { text: defining, evidence: ['d1'] },
        points: [
          { text: 'She is at home among outsiders.', evidence: ['d1'] },
          { text: first, evidence: ['d1', 'd2'] },
          { text: 'She makes room for beginners.', evidence: ['d2'] },
        ],
      },
      [
        { id: 'd1', unit: 1, text: 'Grew up in exile', kind: 'identity' },
        { id: 'd2', unit: 2, text: 'Gave a berth to a new apprentice' },
      ],
      { visible: [], later: [] },
      dropped,
      contentWords('Avera'),
      'Avera is a sailor.',
    );
    expect(points.map(({ text }) => text)).toEqual([defining, first]);
    expect(points[1].evidence).toHaveLength(2);
    expect(dropped).toEqual({ 'point-same-evidence': 2 });
  });

  it('accepts a title in a single sentence and rejects a second sentence', () => {
    const text = 'She is the one person Dr. Orveth trusts.';
    const evidence = ['d1'];
    const deed = { id: 'd1', unit: 1, text: 'Orveth tells Avera a secret he keeps from everyone else.' };
    const dropped = {};
    const points = shown(
      {
        defining: null,
        points: [
          { text, evidence },
          { text: `${text} He tells her everything.`, evidence },
        ],
      },
      [deed],
      { visible: [], later: [], lexicon },
      dropped,
      contentWords('Avera'),
      'Avera is a sailor.',
    );
    expect(points.map(({ text }) => text)).toEqual([text]);
    expect(dropped).toEqual({ 'portrait-sentences': 1 });
  });

  it('drops defining and ordinary points that repeat the line while ignoring the person’s names', () => {
    const evidence = ['d1'];
    const dropped = {};
    const points = shown(
      {
        defining: { text: 'She once studied navigation under Orveth.', evidence },
        points: [
          { text: 'Avera teaches navigation with Orveth.', evidence },
          { text: 'Avera is generous with beginners.', evidence },
        ],
      },
      [{ id: 'd1', unit: 1, text: 'Orveth lets Avera teach novices at the navigation school.' }],
      { visible: [], later: [] },
      dropped,
      contentWords('Avera'),
      'She studied navigation under Orveth.',
    );
    expect(points.map(({ text }) => text)).toEqual(['Avera is generous with beginners.']);
    expect(dropped).toEqual({ 'point-repeats-line': 2 });
  });

  it('does not count the capital of an opening pronoun as a word the line lacks', () => {
    const dropped = {};
    const points = shown(
      { defining: { text: 'She was a Chinese astronaut.', evidence: ['i1'] }, points: [] },
      [{ id: 'i1', unit: 1, text: 'Chinese astronaut', kind: 'identity' }],
      { visible: [], later: [] },
      dropped,
      contentWords('Yao'),
      'Yao was the commander of the crew and a Chinese astronaut.',
    );
    expect(points).toEqual([]);
    expect(dropped).toEqual({ 'point-repeats-line': 1 });
  });

  it('keeps one citation for overlapping deeds from the same chapter', () => {
    const text = 'She takes beginners seriously.';
    const note = 'Avera teaches navigation to inexperienced deckhands.';
    const event = 'Avera teaches inexperienced deckhands navigation in heavy weather.';
    const points = shown(
      { defining: null, points: [{ text, evidence: ['d1', 'd2', 'd3'] }] },
      [
        { id: 'd1', unit: 1, text: note },
        { id: 'd2', unit: 1, text: event },
        { id: 'd3', unit: 2, text: event },
      ],
      { visible: [], later: [] },
      {},
      contentWords('Avera'),
      'Avera is a sailor.',
    );
    expect(points).toEqual([
      {
        text,
        evidence: [
          { unit: 1, text: note },
          { unit: 2, text: event },
        ],
      },
    ]);
  });

  it('omits live identity facts already covered by the valid line', () => {
    const card = applyCardChange(
      new Map(),
      {
        id: 0,
        tier: 'full',
        texts: { line: 'Avera is a navigator aboard the Sarneth.' },
        add: [
          { field: 'identity', text: 'Navigator aboard the Sarneth', era: 'present' },
          { field: 'identity', text: 'Raised in exile', era: 'present' },
        ],
      },
      1,
      'present',
    );
    expect(portraitDeeds(card, [], [], 1).map(({ text }) => text)).toEqual(['Raised in exile']);
  });

  it('requires three facts and deeds for the first opening and dates and cites only visible live nature and bonds', () => {
    const row = { id: 0, name: 'Avera', kind: 'character', tier: 'full' } as const;
    const card: CardState = {
      tier: 'full',
      appearances: 2,
      seenPresent: true,
      texts: { line: { text: 'Avera is a sailor.', from: 0 } },
      lists: {},
    };
    const deeds = [{ id: 'd1', unit: 0, text: 'Avera learned navigation in exile.' }];
    const request = (series = false) => portraitRequest(row, card, true, undefined, series, () => ({ unit: 2, deeds, others: [], scenes: () => [] }));
    expect(request()).toBeUndefined();
    card.lists.nature = [{ text: 'patient with novices', from: 1, recordedAt: 0, era: 'present' }];
    expect(request()).toBeUndefined();
    card.lists.bonds = [{ text: 'Orveth: trusts his judgment', from: 1, era: 'present' }];
    card.lists.nature.push(
      { text: 'quick to argue', from: 0, era: 'earlier' },
      { text: 'restless', from: 0, until: 1, era: 'present' },
      { text: 'values caution', from: 3, era: 'present' },
    );
    card.lists.bonds.push(
      { text: 'Orveth: takes his lessons', from: 0, era: 'earlier' },
      { text: 'Sarneth: trades charts', from: 0, era: 'earlier' },
    );
    for (const series of [false, true]) {
      const opening = request(series)!;
      expect(opening.system).toBe(PORTRAIT_SYSTEM);
      expect(JSON.parse(opening.user)).toEqual({
        name: 'Avera',
        line: 'Avera is a sailor.',
        time: 'main story',
        nature: [{ id: 'n1', chapter: 1, text: 'patient with novices' }],
        bonds: [{ id: 'b1', chapter: 2, text: 'Orveth: trusts his judgment' }],
        deeds: [{ id: 'd1', chapter: 1, text: deeds[0].text }],
        others: [],
      });
    }
    card.seenPresent = false;
    const origin = { book: 1, chapter: 'The quay', at: { s: 3, end: true as const } };
    card.lists.nature[1].origin = origin;
    card.lists.nature[1].from = -1;
    card.lists.bonds[2].origin = origin;
    card.lists.bonds[2].from = -1;
    const carriedDeed = { id: 'd2', unit: -1, text: 'Avera charted the bay in exile.', origin, past: true as const };
    const opening = portraitRequest(row, card, true, undefined, true, () => ({
      unit: 2,
      deeds: [...deeds, carriedDeed],
      others: [],
      scenes: () => [],
    }))!;
    expect(opening.system).toBe(`${PORTRAIT_SYSTEM}\n\nAn item marked earlierBook is older than every numbered chapter.`);
    const { nature, bonds, deeds: promptDeeds } = JSON.parse(opening.user);
    expect({ nature, bonds, deeds: promptDeeds }).toEqual({
      nature: [
        { id: 'n1', chapter: 1, text: 'patient with novices' },
        { id: 'n2', earlierBook: true, text: 'quick to argue' },
      ],
      bonds: [
        { id: 'b1', chapter: 2, text: 'Orveth: trusts his judgment' },
        { id: 'b2', earlierBook: true, text: 'Sarneth: trades charts' },
      ],
      deeds: [
        { id: 'd1', chapter: 1, text: deeds[0].text },
        { id: 'd2', earlierBook: true, text: carriedDeed.text, past: true },
      ],
    });
    expect(opening.evidence).toContainEqual({ id: 'b2', kind: 'bonds', unit: -1, text: 'Sarneth: trades charts', origin });
  });

  it('refreshes at three combined changes after deed dedupe, or after a new major event', () => {
    const row = { id: 0, name: 'Avera', kind: 'character', tier: 'full' } as const;
    const card: CardState = {
      tier: 'full',
      appearances: 3,
      seenPresent: true,
      texts: { line: { text: 'Avera is a sailor.', from: 0 }, intro: { text: 'She values patience.', from: 1 } },
      lists: {},
      notes: [
        { unit: 1, text: 'Avera listens to new deckhands.', era: 'present' },
        { unit: 2, text: 'Avera teaches a deckhand to navigate.', era: 'present' },
        { unit: 3, text: 'Avera teaches a deckhand to navigate.', era: 'present' },
        { unit: 4, text: 'Avera gives up her berth for an apprentice.', era: 'present' },
      ],
    };
    const request = (newMajorEvent = false) =>
      portraitRequest(row, card, false, undefined, false, () => ({
        unit: 5,
        deeds: portraitDeeds(card, [], [], 5),
        others: [],
        scenes: () => [],
        newMajorEvent,
      }));
    expect(request()).toBeUndefined();
    expect(request(true)).toBeDefined();
    card.lists.nature = [{ from: 4, text: 'patient with novices', era: 'present' }];
    expect(request()).toBeDefined();
    delete card.lists.nature;
    card.notes!.push({ unit: 5, text: 'Avera takes a novice on watch.', era: 'present' });
    expect(request()).toBeDefined();
  });

  it('uses a closed schema that accepts either a defining point or null', () => {
    const row = { id: 0, name: 'Avera', kind: 'character', tier: 'full' } as const;
    const card = applyCardChange(new Map(), { ...row, texts: { line: 'Avera is a sailor.' } }, 0, 'present');
    const deed = { id: 'd1', unit: 0, text: 'Avera was raised in exile.' };
    const { schema } = portraitRequest(row, card, false, undefined, false, () => ({
      unit: 0,
      deeds: [deed, { id: 'd2', unit: 0, text: 'Avera takes the helm in fog.' }, { id: 'd3', unit: 0, text: 'Avera repairs the rigging.' }],
      others: [],
      scenes: () => [],
    }))!;
    expect(isStrictCompatible(schema!)).toBe(true);
    for (const defining of [null, { text: 'She was raised in exile.', evidence: ['d1'] }]) {
      const answer = { defining, points: [] };
      expect(validateJson(answer, schema!)).toBeNull();
      expect(validateJson(answer, strictSchema(schema!))).toBeNull();
    }
  });

  it('caps deeds in priority order, then numbers them in story order', () => {
    const cards = new Map<number, CardState>();
    for (let unit = 0; unit < 50; unit++) {
      applyCardChange(cards, { id: 0, tier: 'full', note: `Note ${unit}` }, unit, 'present');
    }
    const alias = applyCardChange(cards, { id: 1, tier: 'full', note: 'Note 0' }, 0, 'earlier');
    const card = applyCardChange(
      cards,
      {
        id: 0,
        tier: 'full',
        add: [{ field: 'identity', text: 'Note 31', era: 'present' }],
      },
      52,
      'present',
    );
    expect(card.notes).toHaveLength(25);
    const events: CardEvent[] = Array.from({ length: 50 }, (_, unit) => ({
      n: unit + 1,
      unit,
      text: `Event ${unit}`,
      who: [0, 1],
      weight: unit === 0 ? 3 : 2,
      where: null,
      quote: null,
      era: 'present',
    }));
    events.push({ ...events[4], n: 51, unit: 50, text: 'A claim', claim: true });
    events.push({ ...events[4], n: 52, unit: 51, text: 'Revised deed', replaces: 5, who: [1] });
    events.push({ ...events[4], n: 53, unit: 53, text: 'Future deed' });
    const byPerson = portraitEvents(events, 52, () => 0);
    expect(byPerson.get(0)?.map(({ text }) => text)).not.toContain('Event 4');
    expect(byPerson.get(0)?.map(({ text }) => text)).not.toContain('A claim');
    const deeds = portraitDeeds(card, [alias], byPerson.get(0)!, 52);
    const texts = deeds.map(({ text }) => text);
    expect(deeds).toHaveLength(40);
    expect(deeds.map(({ id }) => id)).toEqual(Array.from({ length: 40 }, (_, index) => `d${index + 1}`));
    expect(deeds.map(({ unit }) => unit)).toEqual(deeds.map(({ unit }) => unit).sort((a, b) => a - b));
    expect(texts.slice(0, 3)).toEqual(['Note 0', 'Event 0', 'Note 1']);
    expect(texts).toContain('Note 4');
    expect(texts).not.toContain('Note 5');
    expect(texts).toContain('Note 49');
    expect(texts).not.toContain('Note 29');
    expect(texts).toContain('Revised deed');
    expect(texts).not.toContain('Future deed');
    expect(deeds.at(-1)).toMatchObject({ kind: 'identity', text: 'Note 31' });
    expect(new Set(texts).size).toBe(40);
  });
});
