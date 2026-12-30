import type { ForkStoryGuidePayload } from '@bookorbit/types';
import { gunzipSync } from 'node:zlib';
import { hashOf, upstreamDigest } from '../../../ai-jobs/ai-fingerprint';
import { fakeStepContext, syntheticNames, syntheticText } from '../../../story-guides/pipeline/step-context.testing';
import type { StoryGuideSubject } from '../../../story-guides/pipeline/story-guide-subject';
import type { StoryTextSource } from '../../../story-guides/pipeline/text-step';
import { createPlusStoryGuidePipeline } from '../create-plus-pipeline';
import { mergePlusNames } from '../plus-merge';
import { applyPlusReview } from '../plus-review';
import { rebaseCards, type CardUnitResult } from '../card/card-state';
import { PORTRAIT_CHECK_SYSTEM, PORTRAIT_SYSTEM } from '../card/portrait';
import type { SeriesIdentity } from './series-identity';
import { seedReplay } from './series-replay';
import type { ClosingState, MainVolume } from './series-state';
import type { StoredClosing } from './series-state.repository';

function fixture(
  key: string,
  volume?: StoryGuideSubject['volume'],
  seed?: ClosingState,
  custom?: {
    passages?: string[];
    names?: Parameters<typeof syntheticNames>[1];
    narrator?: Record<string, string>;
    cards?: boolean;
    reply?: Parameters<typeof fakeStepContext>[1];
  },
) {
  const passages = custom?.passages ?? ['Tavi Mora, called Tavi, steps aboard.', 'Tavi Mora checks her gear.', 'Tavi Mora weighs anchor.'];
  const text = { ...syntheticText(passages.map((passage) => [passage])), key };
  const raw = new Map<number, string>();
  for (const chapter of text.chapters) {
    const passage = text.passages.find(({ s }) => s === chapter.s)!;
    chapter.lines = [{ at: chapter.start, text: passage.text }];
    chapter.title = `Part ${chapter.number}`;
    raw.set(chapter.s, ' '.repeat(chapter.start) + passage.text);
  }
  const sections = text.chapters.map(({ s, title, start, end }) => ({ s, title, chars: end - start, start, end, words: 1, h: 'hash' }));
  const read = vi
    .fn<StoryTextSource['read']>()
    .mockResolvedValue({ key, sections, book: { sections: [...raw].map(([index, text]) => ({ index, text })) } });
  const names = syntheticNames(
    text,
    custom?.names ?? { c1p1: [['Tavi Mora', ['Tavi']]], c2p1: [['Tavi Mora']], c3p1: [['Tavi Mora']] },
    custom?.narrator,
  );
  const merge = mergePlusNames(text.passages, names);
  const review = applyPlusReview([], merge, text);
  const data: Record<string, Record<string, unknown>> = {
    text: { book: text },
    names: Object.fromEntries(names),
    merge: { book: merge },
    review: { cast: review },
    profiles: {},
  };
  const pipeline = createPlusStoryGuidePipeline({ read }, { cards: custom?.cards ?? false });
  const step = (id: string) => pipeline.steps.find((step) => step.id === id)!;
  const ctx = fakeStepContext(
    data,
    custom?.reply ??
      ((request) =>
        request.system.startsWith(PORTRAIT_SYSTEM)
          ? '{"defining":null,"points":[]}'
          : '{"people":[{"id":0,"reinforces":["N1"],"skills":["Weaving: master"],"looks":[{"text":"Red blister on right thumb","because":"P1"}]}],"events":[{"text":"Tavi finally untangled the rigging.","who":[0],"weight":3,"follows":"P1"}]}'),
    { key, volume, seed, text: { language: 'en', sections } as StoryGuideSubject['text'] },
  );
  return { text, merge, review, data, step, ctx, assemble: () => pipeline.assemble({ ...ctx, coverage: 1, format: 1 }) };
}

const volume = (position: number, prev: string | null = null): MainVolume => ({ seriesId: 7, index: String(position), role: 'main', position, prev });
const ropeEvent = "The rope burned Tavi's palm.";

function opening(): CardUnitResult {
  return {
    unit: 0,
    era: 'present',
    raw: [],
    dropped: {},
    changes: [
      {
        id: 0,
        tier: 'full',
        appeared: true,
        texts: { line: 'Tavi Mora is a sailor.', intro: 'She minds her own business. She avoids government officials.' },
        add: [
          { field: 'looks', text: 'Rope scar on left palm', era: 'present' },
          { field: 'nature', text: 'Distrusts city officials', era: 'present' },
          { field: 'skills', text: 'Weaving: novice', era: 'present' },
        ],
      },
    ],
    events: [{ n: 1, unit: 0, text: ropeEvent, who: [0], where: null, quote: null, weight: 3, era: 'present' }],
  };
}

async function closingSeed(book: ReturnType<typeof fixture>) {
  book.data.series = { book: await book.step('series').run(book.ctx, { id: 'book' }) };
  const stored = (await book.step('closing').run(book.ctx, { id: 'book' })) as StoredClosing;
  return JSON.parse(gunzipSync(Buffer.from(stored.compressed, 'base64')).toString()) as ClosingState;
}

async function carriedPerson(reply?: Parameters<typeof fakeStepContext>[1], withWatch = false) {
  const first = fixture('first', volume(1));
  const prior = opening();
  prior.changes[0].add!.push({ field: 'identity', text: 'Reincarnated from a human navigator', era: 'present' });
  first.data.profiles.c1 = prior;
  const second = fixture('second', volume(2, 'first'), await closingSeed(first), {
    passages: [
      withWatch ? 'Tavi Mora and the Harbor Watch escape the fire.' : 'Tavi Mora, called Tavi, checks the rigging.',
      ...Array<string>(5).fill('Tavi Mora checks the sails.'),
    ],
    names: {
      c1p1: withWatch ? [['Tavi Mora'], ['Harbor Watch', [], 'group']] : [['Tavi Mora', ['Tavi']]],
      c2p1: [['Tavi Mora']],
      c3p1: [['Tavi Mora']],
      c4p1: [['Tavi Mora']],
      c5p1: [['Tavi Mora']],
      c6p1: [['Tavi Mora']],
    },
    reply,
  });
  second.data.series = { book: await second.step('series').run(second.ctx, { id: 'book' }) };
  return { ...second, prior: prior.changes[0].texts! };
}

it('shows the carried identity of a full character at their first present unit in book 2', async () => {
  const book = await carriedPerson();
  await book.step('profiles').run(book.ctx, { id: 'c1' });
  const request = book.ctx.requests[0];
  expect.soft(request.user).toContain('| full');
  expect.soft(request.user).toContain(`line [carried from Book 1]: ${book.prior.line}`);
  expect.soft(request.user).not.toContain('| check opening');
  expect(request.system).toContain('A carried line holds who this person is across the series');
});

it.each([
  ['is known from the start', true, false],
  ['is named late without a discovery', false, false],
  ['discovers their identity later', false, true],
] as const)('dates the returning first-person narrator’s carried card when the narrator %s', async (_case, knownFromStart, discovery) => {
  const first = fixture('narrated-first', volume(1), undefined, {
    passages: ['I answered when they called for Tavi Mora, or just Tavi. I checked my sails.'],
    names: { c1p1: [['Tavi Mora', ['Tavi']]] },
    narrator: { c1p1: 'Tavi Mora' },
  });
  first.data.identity = { book: await first.step('identity').run(first.ctx, { id: 'book' }) };
  const prior = opening();
  prior.changes[0].add!.push({ field: 'identity', text: 'Once a navigator for the island fleet', era: 'present' });
  first.data.profiles.c1 = prior;
  const second = fixture('narrated-second', volume(2, 'narrated-first'), await closingSeed(first), {
    passages: [
      'I checked the tide. I loaded my skiff.',
      'I gathered my gear. I shoved off.',
      'I answered to Tavi Mora when they called for Tavi. I found my crew.',
    ],
    names: { c3p1: [['Tavi Mora', ['Tavi']]] },
    narrator: { c3p1: 'Tavi Mora' },
    reply: () => '{"people":[]}',
  });
  second.data['pov-naming'] = { book: { knownFromStart, discovery, selfName: null, otherNames: ['Tavi Mora'] } };
  second.data.identity = { book: await second.step('identity').run(second.ctx, { id: 'book' }) };
  second.data.series = { book: await second.step('series').run(second.ctx, { id: 'book' }) };
  await second.step('profiles').run(second.ctx, { id: 'c1' });
  const request = second.ctx.requests.find(({ user }) => user.startsWith('<chapter>'))!.user;
  const carryFrom = discovery ? 2 : 0;
  expect.soft(second.data.series.book).toMatchObject({ keys: { 0: 'tavi-mora' }, carryFrom: { 0: carryFrom } });
  if (discovery) {
    expect.soft(request).toContain("'I' is the narrator, who is not named yet");
    expect.soft(request).not.toContain('Tavi Mora');
    expect.soft(request).not.toContain('Once a navigator for the island fleet');
  } else {
    expect.soft(request).toContain("'I' is Tavi Mora.");
    expect.soft(request).toContain('line [carried from Book 1]: Tavi Mora is a sailor.');
    expect.soft(request).toContain('Once a navigator for the island fleet [carried]');
  }
  const entry = (await second.assemble()).entities.find(({ key }) => key === 'tavi-mora');
  expect(entry?.card?.sections.find(({ id }) => id === 'identity')?.facts).toMatchObject([
    { text: 'Once a navigator for the island fleet', from: { s: carryFrom, end: true }, origin: { book: 1 } },
  ]);
});

it('selects earlier events using the places and groups actually listed under Also named', async () => {
  const prior = fixture('window-first', volume(1), undefined, {
    passages: ['Tavi Mora and Rian Vale reached Reed Quay with the Reed Guard, then took the Ash Guard to Ash Mill.'],
    names: {
      c1p1: [
        ['Tavi Mora'],
        ['Rian Vale'],
        ['Reed Quay', [], 'place'],
        ['Reed Guard', [], 'group'],
        ['Ash Mill', [], 'place'],
        ['Ash Guard', [], 'group'],
      ],
    },
  });
  const id = (name: string) => prior.merge.entities.find((entry) => entry.name === name)!.id;
  const start = opening();
  const base = start.events[0];
  start.events = [
    { ...base, n: 1, text: 'The guard raised the quay chain.', who: [id('Tavi Mora'), id('Reed Guard')], where: id('Reed Quay'), weight: 2 },
    { ...base, n: 2, text: 'The guard locked the mill gate.', who: [id('Tavi Mora'), id('Ash Guard')], where: id('Ash Mill'), weight: 2 },
    ...Array.from({ length: 6 }, (_, i) => ({ ...base, n: i + 3, who: [id('Tavi Mora'), id('Rian Vale')], weight: 2 as const })),
  ];
  prior.data.profiles.c1 = start;
  const second = fixture('window-second', volume(2, 'window-first'), await closingSeed(prior), {
    passages: [
      'Tavi Mora and Rian Vale meet the Reed Guard at Reed Quay.',
      'Tavi Mora and Rian Vale meet the Ash Guard at Ash Mill.',
      ...Array<string>(4).fill('Tavi Mora and Rian Vale check the sails.'),
    ],
    names: {
      c1p1: [['Tavi Mora'], ['Rian Vale'], ['Reed Quay', [], 'place'], ['Reed Guard', [], 'group']],
      c2p1: [['Tavi Mora'], ['Rian Vale'], ['Ash Mill', [], 'place'], ['Ash Guard', [], 'group']],
      ...Object.fromEntries([3, 4, 5, 6].map((chapter) => [`c${chapter}p1`, [['Tavi Mora'], ['Rian Vale']]])),
    },
    reply: ({ user }) => (user.startsWith('[') ? '{"same":[1,2,3,4,5,6]}' : '{"people":[]}'),
  });
  second.data.series = { book: await second.step('series').run(second.ctx, { id: 'book' }) };
  second.data.profiles.c1 = await second.step('profiles').run(second.ctx, { id: 'c1' });
  await second.step('profiles').run(second.ctx, { id: 'c2' });
  const [quay, mill] = second.ctx.requests.filter(({ user }) => user.startsWith('<chapter>')).map(({ user }) => user);
  expect.soft(quay).toMatch(/Also named:.*Reed Quay.*Reed Guard/);
  expect.soft(quay).toContain('The guard raised the quay chain.');
  expect.soft(quay).not.toContain('The guard locked the mill gate.');
  expect.soft(mill).toMatch(/Also named:.*Ash Guard.*Ash Mill|Also named:.*Ash Mill.*Ash Guard/);
  expect.soft(mill).toContain('The guard locked the mill gate.');
  expect(mill).not.toContain('The guard raised the quay chain.');
});

it('parses identity in book 1 and carries it through closing and seeded replay with its origin', async () => {
  const first = fixture('first', volume(1), undefined, {
    passages: ['Tavi Mora, called Tavi, once lived as a human navigator.', 'Tavi Mora checks her gear.', 'Tavi Mora weighs anchor.'],
    names: { c1p1: [['Tavi Mora', ['Tavi']]], c2p1: [['Tavi Mora']], c3p1: [['Tavi Mora']] },
    reply: () => '{"people":[{"id":0,"identity":["Reincarnated from a human navigator"]}]}',
  });
  first.data.profiles.c1 = await first.step('profiles').run(first.ctx, { id: 'c1' });
  expect.soft(first.ctx.requests[0].schema).toMatchObject({
    properties: { people: { items: { properties: { identity: { type: 'array', items: { type: 'string' } } } } } },
  });
  const seed = await closingSeed(first);
  const fact = { text: 'Reincarnated from a human navigator', from: -1, origin: { book: 1, chapter: 'Part 1', at: { s: 0, end: true } } };
  expect.soft(seed.cards['tavi-mora'].lists.identity).toMatchObject([fact]);
  const second = fixture('second', volume(2, 'first'), seed);
  const identity = (await second.step('series').run(second.ctx, { id: 'book' })) as SeriesIdentity;
  expect(seedReplay(seed, identity, [0]).seedOpenings?.get(0)?.get(0)?.lists.identity).toMatchObject([fact]);
});

it('keeps a carried identity fact when book 2 rewrites the line', async () => {
  const line = 'Tavi Mora is the captain of the island fleet.';
  const book = await carriedPerson(({ system }) =>
    system.startsWith(PORTRAIT_SYSTEM) ? '{"defining":null,"points":[]}' : JSON.stringify({ people: [{ id: 0, line }] }),
  );
  book.data.profiles.c1 = await book.step('profiles').run(book.ctx, { id: 'c1' });
  expect.soft(book.ctx.requests[0].user).toContain('identity: I1 Reincarnated from a human navigator [carried]');
  book.data.profiles.c2 = await book.step('profiles').run(book.ctx, { id: 'c2' });
  const [entry] = (await book.assemble()).entities;
  expect.soft(entry.lines.at(-1)?.text).toBe(line);
  expect(entry.card?.sections.find(({ id }) => id === 'identity')?.facts).toEqual([
    { text: 'Reincarnated from a human navigator', from: { s: 0, end: true }, origin: { book: 1, chapter: 'Part 1', at: { s: 0, end: true } } },
  ]);
});

it('does not force a portrait rewrite for a carried card with no new facts', async () => {
  const book = await carriedPerson(({ system }) => (system.startsWith(PORTRAIT_SYSTEM) ? '{"defining":null,"points":[]}' : '{"people":[]}'));
  const result = (await book.step('profiles').run(book.ctx, { id: 'c1' })) as CardUnitResult;
  expect.soft(book.ctx.requests.filter(({ system }) => system.startsWith(PORTRAIT_SYSTEM))).toHaveLength(0);
  expect(result.changes[0].clear ?? []).not.toContain('intro');
});

it('uses carried identity deeds in a refreshed portrait and keeps closing prose plain', async () => {
  const deed = 'Reincarnated from a human navigator';
  const point = 'She was once a human navigator.';
  const habit = 'Loose ends bother her.';
  const book = await carriedPerson(({ system, user }) => {
    if (system.startsWith(PORTRAIT_SYSTEM)) {
      const { deeds } = JSON.parse(user) as { deeds: { id: string; text: string }[] };
      const evidence = deeds.filter(({ text }) => text.includes('sails')).map(({ id }) => id);
      return JSON.stringify({ defining: { text: point, evidence: ['d1'] }, points: [{ text: habit, evidence }] });
    }
    if (system === PORTRAIT_CHECK_SYSTEM) return '{"unsupported":[]}';
    return '{"people":[{"id":0,"note":"Tavi checks the sails.","skills":["Weaving: master"],"looks":[{"text":"Red blister on right thumb","because":null}]}]}';
  });
  book.data.profiles.c1 = await book.step('profiles').run(book.ctx, { id: 'c1' });
  book.data.openings = { c1: await book.step('openings').run(book.ctx, { id: 'c1' }) };
  const portrait = book.ctx.requests.find(({ system }) => system.startsWith(PORTRAIT_SYSTEM));
  expect(JSON.parse(portrait!.user)).toMatchObject({
    line: book.prior.line,
    deeds: expect.arrayContaining([{ id: 'd1', earlierBook: true, text: deed, kind: 'identity', past: true }]),
  });
  const payload = (await book.assemble()) as ForkStoryGuidePayload;
  const versions = payload.entities[0].card?.sections.find(({ id }) => id === 'intro')?.versions ?? [];
  expect(versions[0]).toMatchObject({ text: book.prior.intro, origin: { book: 1 } });
  expect(versions[0]).not.toHaveProperty('points');
  expect(versions[1]).toMatchObject({
    through: { s: 0, end: true },
    text: `${point} ${habit}`,
    points: [
      { text: point, evidence: [{ through: { s: 0, end: true }, text: deed, origin: { book: 1, chapter: 'Part 1' } }] },
      { text: habit, evidence: [{ text: 'Tavi checks the sails.' }] },
    ],
  });
  const closing = await closingSeed(book);
  expect(closing.cards['tavi-mora'].texts.intro.text).toBe(`${point} ${habit}`);
  expect(closing.cards['tavi-mora'].texts.intro).not.toHaveProperty('points');
  expect(closing.cards['tavi-mora']).not.toHaveProperty('notes');
});

it('shows a carried world card’s line and intro without scheduling an opening check', async () => {
  const world = {
    passages: ['The crew reaches Reed Harbour, also called Reed.'],
    names: { c1p1: [['Reed Harbour', ['Reed'], 'place']] } satisfies Parameters<typeof syntheticNames>[1],
    cards: true,
    reply: () => '{"cards":[]}',
  };
  const first = fixture('first', volume(1), undefined, world);
  const texts = { line: 'a harbour founded by exiles', intro: 'Reed Harbour is the home port of the island fleet.' };
  first.data.cards = { c1: { ...opening(), changes: [{ id: 0, tier: 'brief', appeared: true, texts }], events: [] } };
  const second = fixture('second', volume(2, 'first'), await closingSeed(first), world);
  second.data.series = { book: await second.step('series').run(second.ctx, { id: 'book' }) };
  await second.step('cards').run(second.ctx, { id: 'c1' });
  const request = second.ctx.requests[0];
  expect.soft(request.user).toContain(`line [carried from Book 1]: ${texts.line}`);
  expect.soft(request.user).toContain(`intro [carried from Book 1]: ${texts.intro}`);
  expect.soft(request.user).not.toContain('| check opening');
  expect(request.system).toContain('A carried line or intro records what this entry is across the series');
});

it('adds identity even to standalone builds and preserves equivalence with unseeded side and main volumes', async () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date('2026-12-01T00:00:00Z'));
    const legacy = opening();
    const { texts, add } = legacy.changes[0];
    const reply: Parameters<typeof fakeStepContext>[1] = ({ system }) =>
      system.startsWith(PORTRAIT_SYSTEM)
        ? '{"defining":null,"points":[]}'
        : JSON.stringify({
            people: [
              {
                id: 0,
                line: texts!.line,
                identity: ['Reincarnated from a human navigator'],
                ...Object.fromEntries(add!.map(({ field, text }) => [field, [text]])),
              },
            ],
            events: legacy.events.map(({ text, who, weight }) => ({ text, who, weight })),
          });
    const standalone = fixture('same-text', undefined, undefined, { reply });
    const side = fixture('same-text', { ...volume(2.5), role: 'side' }, undefined, { reply });
    const initial = fixture('same-text', volume(10), undefined, { reply });
    for (const book of [standalone, side, initial]) book.data.profiles.c1 = await book.step('profiles').run(book.ctx, { id: 'c1' });
    expect(side.ctx.requests).toEqual(standalone.ctx.requests);
    expect(initial.ctx.requests).toEqual(standalone.ctx.requests);
    const [{ system, schema }] = standalone.ctx.requests;
    expect(hashOf(system, schema)).toBe('16454f479d2537f6941f55ed50129cd64642e7b66a1f5715262ea7de43f71fb5');
    expect(standalone.step('series').units(standalone.ctx)).toEqual([]);
    expect(side.step('series').units(side.ctx)).toEqual([]);
    expect(initial.step('series').units(initial.ctx)).toEqual([{ id: 'book' }]);
    initial.data.series = { book: await initial.step('series').run(initial.ctx, { id: 'book' }) };
    const before = await standalone.assemble();
    expect(await side.assemble()).toEqual(before);
    expect(await initial.assemble()).toEqual(before);
    expect(before.entities[0].card?.sections.find(({ id }) => id === 'looks')?.facts).toEqual([
      { text: 'Rope scar on left palm', from: { s: 0, end: true } },
    ]);
    expect(before).not.toHaveProperty('series');
    expect(before.entities[0].card?.sections.filter(({ type }) => type === 'facts').map(({ id }) => id)).toEqual([
      'identity',
      'looks',
      'nature',
      'skills',
    ]);
    expect(before.entities[0].card?.sections.find(({ id }) => id === 'identity')).toEqual({
      id: 'identity',
      type: 'facts',
      label: 'Identity',
      facts: [{ text: 'Reincarnated from a human navigator', from: { s: 0, end: true } }],
    });
  } finally {
    vi.useRealTimers();
  }
});

it('publishes a real closing replay and applies it through people prompts and assembly in the next volume', async () => {
  const first = fixture('first', volume(1));
  first.data.profiles.c1 = opening();
  first.data.series = { book: await first.step('series').run(first.ctx, { id: 'book' }) };
  const stored = (await first.step('closing').run(first.ctx, { id: 'book' })) as StoredClosing;
  const json = gunzipSync(Buffer.from(stored.compressed, 'base64'));
  expect(json.length).toBe(stored.size);
  const seed = JSON.parse(json.toString()) as ClosingState;
  const second = fixture('second', { ...volume(3, 'first'), gaps: [2] }, seed);
  second.data.series = { book: await second.step('series').run(second.ctx, { id: 'book' }) };
  expect(second.ctx.requests).toEqual([]);
  second.data.profiles.c1 = await second.step('profiles').run(second.ctx, { id: 'c1' });
  expect(second.ctx.requests[0].user).toContain('Rope scar on left palm');
  expect(second.ctx.requests[0].user).toContain(`Recorded events:\nnone\n\nEarlier books:\nP1 (Book 1) ${ropeEvent}`);
  const payload = await second.assemble();
  const [entity] = payload.entities;
  const facts = (key: string) => entity.card?.sections.find(({ id }) => id === key)?.facts;
  expect(payload.series).toEqual({ v: 1, position: 3, index: '3', role: 'main', prev: 'first', gaps: [2] });
  expect(entity).toMatchObject({ key: 'tavi-mora', since: 1, lines: [{ origin: { book: 1, chapter: 'Part 1' } }] });
  expect(facts('looks')).toMatchObject([{ origin: { book: 1, chapter: 'Part 1' } }, { cause: { id: 1, book: 1 } }]);
  expect(facts('nature')).toMatchObject([
    { text: 'Distrusts city officials', seen: { count: 0, first: { book: 1 }, latest: [], current: [{ book: 3, at: { s: 0, end: true } }] } },
  ]);
  expect(facts('skills')).toMatchObject([{ until: { s: 0, end: true } }, { text: 'Weaving: master' }]);
  expect(payload.events).toMatchObject([{ id: 1, follows: { id: 1, book: 1, origin: { chapter: 'Part 1' } } }]);
  const end = (await second.step('closing').run(second.ctx, { id: 'book' })) as StoredClosing;
  const closing = JSON.parse(gunzipSync(Buffer.from(end.compressed, 'base64')).toString()) as ClosingState;
  expect(closing).toMatchObject({ lineage: ['first', 'second'] });
  expect(closing.cards['tavi-mora'].lists.nature[0].seen?.previous).toMatchObject({ count: 1, latest: [{ book: 3 }] });
  expect(closing.events.map(({ origin }) => origin.book)).toEqual([1, 3]);
  expect(closing.cards['tavi-mora'].lists.skills).toMatchObject([{ text: 'Weaving: master', origin: { book: 3 } }]);
});

it.each([
  ['earlier-book', 'P1', 1, ropeEvent],
  ['current-book', 1, 2, 'Tavi finally untangled the rigging.'],
] as const)('stores an identity cause from a shown %s event in the change, payload and closing state', async (_case, because, book, text) => {
  const fact = 'Became a licensed rigger';
  const second = await carriedPerson(({ system, user }) =>
    system.startsWith(PORTRAIT_SYSTEM)
      ? '{"defining":null,"points":[]}'
      : because === 1 && user.includes('Recorded events:\nnone')
        ? JSON.stringify({ people: [], events: [{ text, who: [0], weight: 3, follows: null }] })
        : JSON.stringify({
            people: [{ id: 0, identity: [{ text: fact, because }], looks: [{ text: 'Missing left hand', because: 'new 1' }] }],
            events: [{ text: 'Tavi loses her left hand in a storm.', who: [0], weight: 3, follows: null }],
          }),
  );
  const profiles = second.step('profiles');
  if (because === 1) second.data.profiles.c1 = await profiles.run(second.ctx, { id: 'c1' });
  const unit = because === 1 ? 'c2' : 'c1';
  const change = (await profiles.run(second.ctx, { id: unit })) as CardUnitResult;
  second.data.profiles[unit] = change;
  const cause = { id: 1, book, text };
  expect
    .soft(change.changes[0].add ?? [])
    .toContainEqual(expect.objectContaining({ field: 'identity', text: fact, cause: expect.objectContaining({ id: 1, text }) }));
  expect
    .soft(change.changes[0].add)
    .toContainEqual(expect.objectContaining({ field: 'looks', cause: { id: change.events[0].n, text: change.events[0].text } }));
  const payload = await second.assemble();
  expect
    .soft(payload.entities[0].card?.sections.find(({ id }) => id === 'identity')?.facts)
    .toContainEqual(expect.objectContaining({ text: fact, cause: expect.objectContaining(cause) }));
  const stored = (await second.step('closing').run(second.ctx, { id: 'book' })) as StoredClosing;
  const closing = JSON.parse(gunzipSync(Buffer.from(stored.compressed, 'base64')).toString()) as ClosingState;
  expect(closing.cards['tavi-mora'].lists.identity).toContainEqual(expect.objectContaining({ text: fact, cause: expect.objectContaining(cause) }));
});

it('resolves answer positions to recorded numbers and carries the event text through assembly and the next volume', async () => {
  const text = 'Tavi loses her left hand in a storm.';
  const fact = 'Missing left hand';
  const second = await carriedPerson(({ system, user }) =>
    system.startsWith(PORTRAIT_SYSTEM)
      ? '{"defining":null,"points":[]}'
      : user.includes('Recorded events:\nnone')
        ? JSON.stringify({ people: [], events: [{ text: 'Tavi signs on with a new crew.', who: [0], weight: 2, follows: null }] })
        : JSON.stringify({
            people: [{ id: 0, looks: [{ text: fact, because: 'new 1' }] }],
            events: [
              { text, who: [0], weight: 2, follows: null },
              { text: 'Tavi becomes the captain.', who: [0], weight: 3, follows: null },
            ],
          }),
  );
  const profiles = second.step('profiles');
  second.data.profiles.c1 = await profiles.run(second.ctx, { id: 'c1' });
  const change = (await profiles.run(second.ctx, { id: 'c2' })) as CardUnitResult;
  second.data.profiles.c2 = change;
  expect.soft(change.events.map(({ n, text }) => [n, text])).toEqual([
    [2, 'Tavi becomes the captain.'],
    [3, text],
  ]);
  expect.soft(change.changes[0].add).toContainEqual(expect.objectContaining({ text: fact, cause: { id: 3, text } }));
  const cause = expect.objectContaining({ id: 3, book: 2, text });
  const payload = await second.assemble();
  expect
    .soft(payload.entities[0].card?.sections.find(({ id }) => id === 'looks')?.facts)
    .toContainEqual(expect.objectContaining({ text: fact, cause }));
  const closing = await closingSeed(second);
  expect.soft(closing.cards['tavi-mora'].lists.looks).toContainEqual(expect.objectContaining({ text: fact, cause }));
  const third = fixture('third', volume(3, 'second'), closing);
  third.data.series = { book: await third.step('series').run(third.ctx, { id: 'book' }) };
  await third.step('profiles').run(third.ctx, { id: 'c1' });
  expect(third.ctx.requests[0].user).toContain(`(Book 2) ${text}`);
});

it.each([
  ['a dropped event', [99], false],
  ['an event without this person', [1], true],
] as const)('keeps the fact without a cause when it cites %s', async (_case, who, survives) => {
  const text = 'A fire leaves a burn on Tavi’s cheek.';
  const second = await carriedPerson(
    ({ system }) =>
      system.startsWith(PORTRAIT_SYSTEM)
        ? '{"defining":null,"points":[]}'
        : JSON.stringify({
            people: [{ id: 0, looks: [{ text: 'Burn on cheek', because: 'new 2' }], nature: [{ text: 'Fears darkness', because: 'new 1' }] }],
            events: [
              { text: 'A lamp goes out in the tunnel.', who, weight: 3, follows: null },
              { text, who: [0], weight: 3, follows: null },
            ],
          }),
    true,
  );
  const change = (await second.step('profiles').run(second.ctx, { id: 'c1' })) as CardUnitResult;
  expect.soft(change.events).toHaveLength(survives ? 2 : 1);
  const facts = change.changes.find(({ id }) => id === 0)?.add;
  expect.soft(facts?.find(({ field }) => field === 'nature')).toEqual({ field: 'nature', text: 'Fears darkness', era: 'present' });
  expect(facts).toContainEqual(expect.objectContaining({ field: 'looks', cause: { id: survives ? 2 : 1, text } }));
});

it('drops the earlier volume’s Now and strand IDs before a strand rebase', async () => {
  const first = fixture('first', volume(1));
  first.data.profiles.c1 = opening();
  first.data.series = { book: await first.step('series').run(first.ctx, { id: 'book' }) };
  const stored = (await first.step('closing').run(first.ctx, { id: 'book' })) as StoredClosing;
  const seed = JSON.parse(gunzipSync(Buffer.from(stored.compressed, 'base64')).toString()) as ClosingState;
  const prior = seed.cards['tavi-mora'];
  prior.texts.lately = { text: 'Stale text', from: -1 };
  prior.lists.looks[0].strand = 'previous';
  prior.lists.looks[0].era = 'earlier';
  prior.lists.looks[0].eraLabel = 'Her sailing apprenticeship';
  const second = fixture('second', volume(2, 'first'), seed);
  const identity = (await second.step('series').run(second.ctx, { id: 'book' })) as SeriesIdentity;
  const projection = seedReplay(seed, identity, [0]);
  const seeded = projection.seedOpenings?.get(0)?.get(0);
  expect(seeded?.texts).not.toHaveProperty('lately');
  expect(seeded?.lists.looks[0]).not.toHaveProperty('strand');
  const chapter = { strand: 'A', main: 'A', earlier: ['previous'], rebase: true };
  expect(() => rebaseCards(new Map(projection.seedOpenings?.get(0)), [chapter], 0)).not.toThrow();
  expect(seeded?.lists.looks[0]).toMatchObject({ era: 'earlier', eraLabel: 'Her sailing apprenticeship' });
});

it('uses the careful slot once for ambiguous names and reserves every ledger key on a split', async () => {
  const initial = fixture('first', volume(1));
  const result = (await initial.step('series').run(initial.ctx, { id: 'book' })) as SeriesIdentity;
  const original = result.ledger[0];
  const seed: ClosingState = {
    v: 1,
    lineage: ['first'],
    volume: volume(1),
    events: [],
    cards: {},
    ledger: [original, { ...original, key: 'tavi-mora-2', name: 'Tavi', names: ['tavi'] }],
  };
  const later = fixture('second', volume(2, 'first'), seed);
  const step = later.step('series');
  expect(step.slot).toBe('careful');
  const reconciled = (await step.run(later.ctx, { id: 'book' })) as SeriesIdentity;
  expect(later.ctx.requests).toHaveLength(1);
  expect(reconciled.keys[0]).toBe('tavi-mora-3');
  expect(reconciled.ledger.map(({ key }) => key)).toEqual(['tavi-mora', 'tavi-mora-2', 'tavi-mora-3']);
});

it('keeps every recorded event in closing state and reduces oversized brief cards to their lines', async () => {
  const initial = fixture('first', volume(1));
  const result = (await initial.step('series').run(initial.ctx, { id: 'book' })) as SeriesIdentity;
  const origin = { book: 1, chapter: 'Part 1', at: { s: 0, end: true as const } };
  const seed: ClosingState = {
    v: 1,
    lineage: ['first'],
    volume: volume(1),
    events: Array.from({ length: 18 }, (_, index) => ({
      id: index + 1,
      origin,
      text: 'Tavi boarded at low tide.',
      who: ['tavi-mora'],
      weight: 3,
      era: 'present',
    })),
    ledger: [
      ...result.ledger,
      {
        key: 'bena',
        name: 'Bena',
        names: ['bena'],
        kind: 'character',
        tier: 'brief',
        first: 1,
        last: 1,
        positions: [1],
        joins: [],
      },
    ],
    cards: {
      bena: {
        tier: 'brief',
        seenPresent: true,
        appearances: 1,
        lists: {},
        texts: {
          line: { text: 'Bena is a sailor.', origin, from: -1 },
          intro: { text: 'x'.repeat(8 * 1024 * 1024), origin, from: -1 },
        },
      },
    },
  };
  const later = fixture('second', volume(2, 'first'), seed);
  later.data.series = { book: await later.step('series').run(later.ctx, { id: 'book' }) };
  const saved = (await later.step('closing').run(later.ctx, { id: 'book' })) as StoredClosing;
  const closing = JSON.parse(gunzipSync(Buffer.from(saved.compressed, 'base64')).toString()) as ClosingState;
  expect(closing.cards.bena).toMatchObject({ tier: 'line', texts: { line: { text: 'Bena is a sailor.' } } });
  expect(closing.cards.bena.texts).not.toHaveProperty('intro');
  expect(closing.events).toHaveLength(18);
  expect(seed.cards.bena.texts.intro.text).toHaveLength(8 * 1024 * 1024);
});

it('keeps Ada Vale’s carried card out of the masked Pilot’s opening and dates it at the reveal', async () => {
  const first = fixture('ada-first', volume(1), undefined, {
    passages: ['Ada Vale, called Ada, steps aboard.'],
    names: { c1p1: [['Ada Vale', ['Ada']]] },
  });
  const start = opening();
  start.changes[0].texts!.line = 'Ada Vale is a sailor.';
  first.data.profiles.c1 = start;
  first.data.series = { book: await first.step('series').run(first.ctx, { id: 'book' }) };
  const stored = (await first.step('closing').run(first.ctx, { id: 'book' })) as StoredClosing;
  const seed = JSON.parse(gunzipSync(Buffer.from(stored.compressed, 'base64')).toString()) as ClosingState;
  const second = fixture('ada-second', volume(2, 'ada-first'), seed, {
    passages: ['The masked Pilot arrived.', ...Array<string>(6).fill('The deck was quiet.'), 'Pilot was really Ada Vale, also called Ada.'],
    names: { c1p1: [['Pilot']], c8p1: [['Ada Vale', ['Ada']]] },
  });
  const ids = ['Pilot', 'Ada Vale'].map((name) => second.merge.entities.find((entity) => entity.name === name)!.id);
  second.data.review.cast = applyPlusReview([{ ids, from: 8, modelFrom: 8 }], second.merge, second.text);
  expect(second.data.review.cast).toMatchObject({ joins: [{ member: ids[1], into: ids[0], chapter: 8 }] });
  second.data.series = { book: await second.step('series').run(second.ctx, { id: 'book' }) };
  const payload = await second.assemble();
  const [pilot] = payload.entities;
  expect(pilot.lines.find(({ text }) => text === 'Ada Vale is a sailor.')).toMatchObject({ through: { s: 7, end: true } });
  expect(pilot.card?.sections.find(({ id }) => id === 'looks')?.facts).toMatchObject([{ from: { s: 7, end: true } }]);
  expect(pilot.card?.sections.find(({ id }) => id === 'intro')?.versions).toMatchObject([{ through: { s: 7, end: true } }]);
  await second.step('profiles').run(second.ctx, { id: 'c1' });
  const openingRequests = JSON.stringify(second.ctx.requests);
  expect(openingRequests).not.toContain('Rope scar on left palm');
  expect(openingRequests).not.toContain(ropeEvent);
});

it('asks the careful slot when two current entities share the same ledger names', async () => {
  const initial = fixture('first', volume(1));
  const result = (await initial.step('series').run(initial.ctx, { id: 'book' })) as SeriesIdentity;
  const seed: ClosingState = { v: 1, lineage: ['first'], volume: volume(1), ledger: result.ledger, cards: {}, events: [] };
  const next = fixture('second', volume(2, 'first'), seed, {
    passages: ['Tavi Mora, called Tavi, arrives.', 'Mara Vale arrives.'],
    names: { c1p1: [['Tavi Mora', ['Tavi']]], c2p1: [['Mara Vale']] },
  });
  next.merge.entities[1].names.push(...next.merge.entities[0].names);
  const identity = (await next.step('series').run(next.ctx, { id: 'book' })) as SeriesIdentity;
  expect(next.ctx.requests).toHaveLength(1);
  expect(identity.joins).toEqual([]);
  expect(Object.values(identity.keys)).not.toContain(result.ledger[0].key);
});

it('carries a death as dated history without marking the new row deceased', async () => {
  const first = fixture('first', volume(1));
  const start = opening();
  start.changes[0].died = true;
  first.data.profiles.c1 = start;
  const second = fixture('second', volume(2, 'first'), await closingSeed(first), {
    reply: ({ system }) => (system.startsWith(PORTRAIT_SYSTEM) ? '{"defining":null,"points":[]}' : '{"people":[{"id":0,"died":true}]}'),
  });
  second.data.series = { book: await second.step('series').run(second.ctx, { id: 'book' }) };
  const result = (await second.step('profiles').run(second.ctx, { id: 'c1' })) as CardUnitResult;
  expect.soft(second.ctx.requests[0].user).not.toContain('| deceased');
  expect.soft(second.ctx.requests[0].user).toContain('Died in Book 1');
  expect.soft(result.changes[0].died).toBe(true);
  const payload = await second.assemble();
  expect(payload.entities[0].card?.sections.flatMap(({ facts }) => facts ?? [])).toContainEqual(
    expect.objectContaining({
      text: 'Died in Book 1',
      origin: { book: 1, chapter: 'Part 1', at: { s: 0, end: true } },
    }),
  );
});

it('holds the carried line at the first appearance and allows a lasting rewrite from the next present unit', async () => {
  const line = 'Tavi Mora commands the island fleet.';
  const book = await carriedPerson(({ system }) =>
    system.startsWith(PORTRAIT_SYSTEM) ? '{"defining":null,"points":[]}' : JSON.stringify({ people: [{ id: 0, line }] }),
  );
  const step = book.step('profiles');
  for (const id of ['c1', 'c2', 'c3', 'c4']) {
    book.data.profiles[id] = await step.run(book.ctx, { id });
  }
  expect.soft((book.data.profiles.c1 as CardUnitResult).changes[0].texts?.line).toBeUndefined();
  expect((book.data.profiles.c2 as CardUnitResult).changes[0].texts?.line).toBe(line);
});

it('keeps world fingerprints stable when only people results change', () => {
  const book = fixture('first', volume(1), undefined, {
    cards: true,
    passages: ['Tavi Mora, called Tavi, reaches Reed Harbour.', 'Tavi Mora returns to Reed Harbour.'],
    names: {
      c1p1: [
        ['Tavi Mora', ['Tavi']],
        ['Reed Harbour', [], 'place'],
      ],
      c2p1: [['Tavi Mora'], ['Reed Harbour', [], 'place']],
    },
  });
  const step = book.step('cards');
  const fingerprint = () => {
    const upstream = upstreamDigest(
      step.dependsOn.map((id) => ({
        id,
        data: { results: new Map(Object.entries(book.data[id] ?? {})), skipped: new Map() },
      })),
    );
    return step.units(book.ctx).map((unit) => hashOf(step.fingerprint(book.ctx, unit), upstream));
  };
  const before = fingerprint();
  expect(before.length).toBeGreaterThan(0);
  book.data.profiles.c1 = opening();
  expect(fingerprint()).toEqual(before);
});

it('backs off a rejected carried portrait and checks a new point when a deed changes', async () => {
  const summary = 'She makes time for beginners.';
  const note = 'Tavi teaches inexperienced sailors to rig the boat.';
  let attempts = 0;
  let peopleCalls = 0;
  const book = await carriedPerson(({ system, user }) => {
    if (system === PORTRAIT_CHECK_SYSTEM) return '{"unsupported":[]}';
    if (system.startsWith(PORTRAIT_SYSTEM)) {
      attempts++;
      const deed = JSON.parse(user).deeds.find(({ text }: { text: string }) => text === note);
      return JSON.stringify({ defining: null, points: [{ text: summary, evidence: [deed?.id ?? 'd99'] }] });
    }
    peopleCalls++;
    if (peopleCalls === 2) return '{"people":[]}';
    if (peopleCalls === 3) return JSON.stringify({ people: [{ id: 0, note, nature: [{ text: 'Patient with apprentices', because: null }] }] });
    return JSON.stringify({
      people: [
        { id: 0, note: 'Tavi raises the sails.', skills: ['Weaving: master'], looks: [{ text: 'Red blister on right thumb', because: null }] },
      ],
    });
  });
  const profiles = book.step('profiles');
  const openings = book.step('openings');
  for (const id of ['c1', 'c2', 'c3']) book.data.profiles[id] = await profiles.run(book.ctx, { id });
  expect.soft(openings.units(book.ctx).map(({ id }) => id)).toEqual(['c1', 'c3']);
  expect.soft(attempts).toBe(0);
  const first = (await openings.run(book.ctx, { id: 'c1' })) as CardUnitResult;
  expect.soft(first.dropped).toMatchObject({ 'point-no-evidence': 1 });
  const third = (await openings.run(book.ctx, { id: 'c3' })) as CardUnitResult;
  expect.soft(attempts).toBe(2);
  expect(third.changes[0].texts?.intro).toBe(summary);
});
