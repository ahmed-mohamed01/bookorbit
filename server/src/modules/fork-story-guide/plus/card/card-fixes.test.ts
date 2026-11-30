import { AiUnitSkipped, type AiStepRequest } from '../../../ai-jobs/ai-feature';
import { AiError } from '../../../ai-jobs/ai-jobs.ports';
import { locateName } from '../../../story-guides/pipeline/name-text';
import { fakeStepContext, syntheticNames, syntheticText, type SyntheticEntry } from '../../../story-guides/pipeline/step-context.testing';
import type { ChapterStrand } from '../strands';
import { mergePlusNames } from '../plus-merge';
import { applyPlusReview } from '../plus-review';
import { CardReplay, namePattern, openCardUnit, replayCards, type CardReplayBook, type CardUnitResult } from './card-state';
import { priorCards } from './card-step';
import { nameLocator } from './card-timeline';
import { spellingPatterns } from './other-subject';
import { peopleCardStep } from './people-step';
import { worldCardStep } from './world-step';

const word = (prefix: string, i: number) => `${prefix}${String.fromCharCode(97 + Math.floor(i / 26))}${String.fromCharCode(97 + (i % 26))}o`;

function scene(people: number, places: number, groups = 0) {
  const cast = Array.from({ length: people }, (_, i) => word('Ka', i));
  const ports = Array.from({ length: places }, (_, i) => word('Po', i));
  const guilds = Array.from({ length: groups }, (_, i) => word('Gu', i));
  const sentence = `${[...cast, ...ports, ...guilds].join(', ')} gathered.`;
  const text = syntheticText([[sentence], [sentence], [sentence]]);
  for (const chapter of text.chapters) {
    chapter.lines = text.passages.filter((passage) => passage.chapter === chapter.number).map(({ start, text }) => ({ at: start, text }));
  }
  const entries: SyntheticEntry[] = [
    ...cast.map((name): SyntheticEntry => [name, [], 'character', `${name} is a sailor`]),
    ...ports.map((name): SyntheticEntry => [name, [], 'place', `${name} is a harbour`]),
    ...guilds.map((name): SyntheticEntry => [name, [], 'group', `${name} is a guild`]),
  ];
  const names = syntheticNames(text, { c1p1: entries, c2p1: entries, c3p1: entries });
  const merge = mergePlusNames(text.passages, names);
  const review = applyPlusReview([], merge, text);
  const id = (name: string) => merge.entities.find((entity) => entity.name === name)!.id;
  return { cast, ports, id, results: { text: { book: text }, names: Object.fromEntries(names), merge: { book: merge }, review: { cast: review } } };
}

const rowIds = (request: AiStepRequest) => [...request.user.matchAll(/^\[(\d+)\] /gmu)].map(([, id]) => Number(id));
const peopleReply = (request: AiStepRequest, events: unknown[] = []) =>
  JSON.stringify({ people: rowIds(request).map((id) => ({ id, line: 'A sailor of the fleet.' })), events });

describe('card step failures stay inside their batch', () => {
  it('keeps the world families that answered when one family fails', async () => {
    for (const failure of [new AiUnitSkipped('invalid-json'), new AiError('too-long', 'cut short')]) {
      const { results } = scene(0, 1, 1);
      const ctx = fakeStepContext(results, (request) =>
        request.system.includes('Give each new place a line')
          ? JSON.stringify({ cards: rowIds(request).map((id) => ({ id, line: 'A harbour town' })) })
          : failure,
      );
      const step = worldCardStep();
      const [{ id }] = step.units(ctx);
      const result = await step.run(ctx, { id });
      expect(result.changes.some(({ texts }) => texts?.line === 'A harbour town')).toBe(true);
      expect(result.dropped).toMatchObject({ [`world-${failure instanceof AiUnitSkipped ? 'invalid-json' : 'too-long'}`]: 1 });
    }
  });

  it('counts a failed world family and keeps the unit', async () => {
    const { results, ports, id } = scene(0, 2);
    const ctx = fakeStepContext(results, () => new AiError('too-long', 'cut short'));
    const step = worldCardStep();
    const result = await step.run(ctx, { id: step.units(ctx)[0].id });
    expect(result.dropped).toMatchObject({ 'world-too-long': 1 });
    expect(result.changes.map(({ id }) => id).sort()).toEqual(ports.map(id).sort());
  });

  it('keeps the people answer when a portrait is cut short', async () => {
    const { results } = scene(1, 0);
    const ctx = fakeStepContext(results, (request) =>
      request.schema?.properties?.people
        ? JSON.stringify({ people: [{ id: 0, line: 'A sailor of the fleet.', looks: ['tall', 'scarred hands'], nature: ['stubborn'] }] })
        : new AiError('too-long', 'cut short'),
    );
    const result = await peopleCardStep().run(ctx, { id: 'c1' });
    expect(ctx.requests).toHaveLength(2);
    expect(result.changes[0].texts?.line).toBe('A sailor of the fleet.');
    expect(result.dropped).toMatchObject({ 'portrait-too-long': 1 });
  });

  it.each(['invalid-json', 'refused', 'filtered'] as const)('keeps other people batches when a batch is skipped as %s', async (reason) => {
    const { results } = scene(31, 0);
    const ctx = fakeStepContext(results, (request) => {
      if (!request.user.includes('People:')) return JSON.stringify({ summary: 'A sailor. She sails.' });
      if (rowIds(request).length === 30) return new AiUnitSkipped(reason);
      return peopleReply(request);
    });
    const result = (await peopleCardStep().run(ctx, { id: 'c1' })) as CardUnitResult;
    expect(ctx.requests.filter((request) => request.user.includes('People:')).map((request) => rowIds(request).length)).toEqual([30, 1]);
    expect(result.dropped).toEqual({ [`people-${reason}`]: 1 });
    expect(result.changes.filter(({ texts }) => texts?.line)).toHaveLength(1);
    expect(result.rawSkips).toEqual({ 'people:0': reason });
  });

  it('asks a cut-short people batch again in two halves under an 8000-token cap', async () => {
    const { results, cast, id } = scene(6, 0);
    let first = true;
    const ctx = fakeStepContext(results, (request) => {
      if (!request.schema?.properties?.people) return JSON.stringify({ summary: 'A sailor. She sails.' });
      if (first) {
        first = false;
        return new AiError('too-long', 'cut short');
      }
      return peopleReply(request);
    });
    const result = await peopleCardStep().run(ctx, { id: 'c1' });
    const people = ctx.requests.filter((request) => request.schema?.properties?.people);
    expect(people.map(rowIds).map((ids) => ids.length)).toEqual([6, 3, 3]);
    expect(people.every(({ maxOutputTokens }) => maxOutputTokens === 8000)).toBe(true);
    expect(people[1].system).toContain('"events"');
    expect(people[2].system).not.toContain('"events"');
    expect(result.dropped).not.toHaveProperty('people-too-long');
    expect(
      result.changes
        .filter(({ texts }) => texts?.line)
        .map(({ id }) => id)
        .sort(),
    ).toEqual(cast.map(id).sort());
    expect(result.rawKeys).toEqual(['people:0', 'people:0:0', 'people:0:1', ...result.rawKeys!.slice(3)]);
  });

  it('gives up only the rows whose half is cut short again', async () => {
    const { results } = scene(2, 0);
    const ctx = fakeStepContext(results, (request) => {
      if (!request.schema?.properties?.people) return JSON.stringify({ summary: 'A sailor. She sails.' });
      return rowIds(request).length === 1 && rowIds(request)[0] === 1 ? peopleReply(request) : new AiError('too-long', 'cut short');
    });
    const result = await peopleCardStep().run(ctx, { id: 'c1' });
    expect(result.dropped).toMatchObject({ 'people-too-long': 1 });
    expect(result.changes.map(({ id }) => id).sort()).toEqual([0, 1]);
    expect(result.changes.find(({ id }) => id === 1)?.texts?.line).toBe('A sailor of the fleet.');
  });
});

describe('card batches are chunked', () => {
  it('splits people into batches of 30 and accepts events for people of every batch', async () => {
    const { results, cast, id } = scene(65, 0);
    const late = id(cast[64]);
    const ctx = fakeStepContext(results, (request) => {
      if (!request.schema?.properties?.people) return JSON.stringify({ summary: 'A sailor. She sails.' });
      const withEvents = Boolean(request.schema.properties.events);
      return peopleReply(request, withEvents ? [{ text: `${cast[64]} joined the fleet.`, who: [late], weight: 2 }] : []);
    });
    const result = await peopleCardStep().run(ctx, { id: 'c1' });
    const people = ctx.requests.filter((request) => request.schema?.properties?.people);
    expect(people.map((request) => rowIds(request).length)).toEqual([30, 30, 5]);
    expect(people[0].user).toContain(`${late} ${cast[64]} (character)`);
    expect(result.events.map(({ who }) => who)).toEqual([[late]]);
  });

  it('splits a world family into batches of 30 rows', async () => {
    const { results } = scene(0, 35);
    const ctx = fakeStepContext(results, () => '{"cards":[]}');
    const step = worldCardStep();
    const result = await step.run(ctx, { id: step.units(ctx)[0].id });
    expect(ctx.requests.map((request) => rowIds(request).length)).toEqual([30, 5]);
    expect(result.rawKeys).toEqual(['world:place', 'world:place:2']);
  });
});

const timeline = (rebaseAt: number): ChapterStrand[] =>
  [0, 1, 2, 3].map((unit) =>
    unit < rebaseAt
      ? { strand: unit === 0 ? 'A' : 'B', main: 'A', earlier: [], rebase: false }
      : { strand: 'B', main: 'B', earlier: ['A'], rebase: unit === rebaseAt },
  );
const book: CardReplayBook = { kinds: ['character', 'character'], marks: new Map([[1, { type: 'persona', from: 2 }]]) };
const results: CardUnitResult[] = [
  {
    unit: 0,
    era: 'present',
    changes: [
      {
        id: 0,
        tier: 'full',
        appeared: true,
        texts: { line: 'A pilot', intro: 'She pilots the fleet. She knows the reefs.' },
        add: [{ field: 'nature', text: 'stubborn', era: 'present' }],
      },
      { id: 1, tier: 'full', appeared: true, texts: { line: 'A clerk', lately: 'Counting crates.' } },
    ],
    events: [],
    raw: [],
    dropped: {},
  },
  {
    unit: 1,
    era: 'present',
    changes: [
      { id: 0, tier: 'full', appeared: true },
      { id: 1, tier: 'full', appeared: true, texts: { lately: 'Counting crates.' } },
    ],
    events: [],
    raw: [],
    dropped: {},
  },
];

describe('one card replay for the steps and the assembly', () => {
  it('retires a portrait intro at a rebase and a lately at a guise mark, as the assembly does', () => {
    const replayed = replayCards(results, timeline(2), 2, book);
    expect(replayed.rebased).toEqual(new Set([0]));
    expect(replayed.cards.get(0)?.texts.intro).toBeUndefined();
    expect(replayed.cards.get(0)?.texts.line.text).toBe('A pilot');
    expect(replayed.cards.get(1)?.texts.lately).toBeUndefined();
    const cards = replayCards(results, timeline(2), undefined, book).cards;
    expect(openCardUnit(cards, timeline(2), 2, book)).toEqual({
      changed: new Set([0]),
      closed: [
        { id: 0, field: 'intro' },
        { id: 1, field: 'lately' },
      ],
      marked: [1],
    });
  });

  it('applies each stored result once per run and matches a full replay', () => {
    const reads = new Map<CardUnitResult, number>();
    const counted = results.map((result) => {
      const copy = { ...result };
      Object.defineProperty(copy, 'changes', {
        get: () => {
          reads.set(copy, (reads.get(copy) ?? 0) + 1);
          return result.changes;
        },
      });
      return copy;
    });
    const replay = new CardReplay(timeline(2), book);
    for (let unit = 0; unit <= 3; unit++) {
      const state = replay.before(unit, counted);
      expect(replay.before(unit, counted)).toBe(state);
      expect(state).toEqual(
        replayCards(
          results.filter((result) => result.unit < unit),
          timeline(2),
          unit,
          book,
        ),
      );
    }
    expect([...reads.values()]).toEqual([1, 1]);
  });

  it('never lets a later unit change an earlier snapshot', () => {
    const replay = new CardReplay(undefined);
    const before = replay.before(1, results.slice(0, 1));
    const copy = structuredClone(before.cards);
    replay.before(2, results);
    expect(before.cards).toEqual(copy);
  });

  it('shares one replay between a unit fingerprint and its run', () => {
    const stored = new Map(results.map((result) => [`c${result.unit + 1}`, result]));
    const ctx = { ...fakeStepContext({}), results: () => stored };
    expect(priorCards(ctx, 'profiles', 2, undefined, book)).toBe(priorCards(ctx, 'profiles', 2, undefined, book));
  });
});

describe('card steps leave the shared replay untouched', () => {
  it('runs a people unit twice on one replay with the same answer', async () => {
    const { results } = scene(1, 0);
    const stored = new Map<string, Map<string, unknown>>(Object.entries(results).map(([step, units]) => [step, new Map(Object.entries(units))]));
    stored.set('profiles', new Map());
    const reply = () =>
      JSON.stringify({
        people: [{ id: 0, line: 'A sailor of the fleet.', looks: ['tall', 'scarred hands'], nature: ['stubborn'] }],
        summary: 'A tall sailor. She is stubborn.',
      });
    const ctx = { ...fakeStepContext({}, reply), results: (step: string) => stored.get(step) ?? new Map() };
    const step = peopleCardStep();
    stored.get('profiles')!.set('c1', await step.run(ctx, { id: 'c1' }));
    const before = vi.spyOn(CardReplay.prototype, 'before');
    const first = await step.run(ctx, { id: 'c2' });
    const shared = before.mock.results[0].value as ReturnType<CardReplay['before']>;
    const copy = structuredClone(shared);
    expect(await step.run(ctx, { id: 'c2' })).toEqual(first);
    expect(shared).toEqual(copy);
    expect(ctx.requests.length).toBeGreaterThan(2);
    before.mockRestore();
  });

  it('closes a stale lately without touching the shared replay', async () => {
    const chapters = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => [n <= 3 ? 'Kaalo and Tobb sailed.' : 'Tobb sailed.']);
    const text = syntheticText(chapters);
    for (const chapter of text.chapters) {
      chapter.lines = text.passages.filter((passage) => passage.chapter === chapter.number).map(({ start, text }) => ({ at: start, text }));
    }
    const entries = Object.fromEntries(
      chapters.map((_, index): [string, SyntheticEntry[]] => [`c${index + 1}p1`, index < 3 ? [['Kaalo'], ['Tobb']] : [['Tobb']]]),
    );
    const names = syntheticNames(text, entries);
    const merge = mergePlusNames(text.passages, names);
    const stored = new Map<string, Map<string, unknown>>([
      ['text', new Map([['book', text]])],
      ['names', new Map(names)],
      ['merge', new Map([['book', merge]])],
      ['review', new Map([['cast', applyPlusReview([], merge, text)]])],
      ['profiles', new Map()],
    ]);
    const ctx = {
      ...fakeStepContext({}, () => JSON.stringify({ people: [{ id: 0, lately: 'Mending the sails.' }] })),
      results: (step: string) => stored.get(step) ?? new Map(),
    };
    const step = peopleCardStep();
    stored.get('profiles')!.set('c1', await step.run(ctx, { id: 'c1' }));
    const before = vi.spyOn(CardReplay.prototype, 'before');
    await step.run(ctx, { id: 'c9' });
    const shared = before.mock.results[0].value as ReturnType<CardReplay['before']>;
    expect(shared.cards.get(0)?.texts.lately?.text).toBe('Mending the sails.');
    before.mockRestore();
  });
});

describe('name patterns are compiled once per book', () => {
  it('reuses compiled spellings and locates names like upstream', () => {
    const { results } = scene(2, 0);
    expect(spellingPatterns(results.merge.book)).toBe(spellingPatterns(results.merge.book));
    expect(namePattern('^maren')).toBe(namePattern('^maren'));
    const locate = nameLocator();
    for (const [text, name] of [
      ['Old Maren’s boat met Maren.', 'Maren'],
      ['the Marenhold quay', 'Maren'],
      ['nobody', 'Maren'],
    ])
      expect(locate(text, name)).toEqual(locateName(text, name));
  });
});
