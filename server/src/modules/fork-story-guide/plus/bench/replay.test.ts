import { gzipSync } from 'node:zlib';
import { AiUnitSkipped, type AiStepRequest } from '../../../ai-jobs/ai-feature';
import type { StoryGuideSubject } from '../../../story-guides/pipeline/story-guide-subject';
import { fakeStepContext, syntheticNames, syntheticText, type SyntheticEntry } from '../../../story-guides/pipeline/step-context.testing';
import type { StoryTextSource } from '../../../story-guides/pipeline/text-step';
import { composeFictionCards } from '../card/assemble-cards';
import type { CardUnitResult } from '../card/card-state';
import { peopleCardStep } from '../card/people-step';
import { PORTRAIT_CHECK_SYSTEM, PORTRAIT_SYSTEM } from '../card/portrait';
import { worldCardStep } from '../card/world-step';
import { createPlusStoryGuidePipeline } from '../create-plus-pipeline';
import type { PlusStoryGuidePayload } from '../passage-count';
import { mergePlusNames } from '../plus-merge';
import { storyGuidePlusConfig } from '../plus.config';
import { applyPlusReview } from '../plus-review';
import type { ClosingState, MainVolume } from '../series/series-state';
import { replayCardPayload, replaySeed, type StoredStep } from './card-replay';

it.each([
  { benchFocus: [], skipCheck: false },
  { benchFocus: ['maren-vale', 'salt quay'], skipCheck: true },
])('replays stored people, world cards, portraits and events with focus $benchFocus', async ({ benchFocus, skipCheck }) => {
  const { read, sections, results } = fixture();
  const pipeline = createPlusStoryGuidePipeline({ read }, { benchFocus });
  const subject = { key: results.text.book.key, text: { language: 'en', sections } as StoryGuideSubject['text'] };
  const { id: maren } = results.merge.book.entities.find(({ name }) => name === 'Maren Vale')!;
  const { id: quay } = results.merge.book.entities.find(({ name }) => name === 'Salt Quay')!;
  const reply = (request: AiStepRequest) => {
    if (request.system === PORTRAIT_SYSTEM) return '{"defining":null,"points":[{"text":"She takes responsibility for safety.","evidence":["d1"]}]}';
    if (request.system === PORTRAIT_CHECK_SYSTEM) return skipCheck ? new AiUnitSkipped('filtered') : '{"unsupported":[]}';
    if (request.user.includes('People:')) {
      return JSON.stringify({
        people: [{ id: maren, line: 'A river pilot', looks: ['silver hair'], nature: ['patient with new crew'], skills: ['reads the tides'] }],
        events: [{ who: [maren], where: quay, weight: 3, text: 'Maren Vale tests the lock.', quote: 'Maren Vale tests the lock.' }],
      });
    }
    return JSON.stringify({ cards: [{ id: quay, line: 'A harbour landing', looks: ['timber pilings'] }] });
  };
  const data: Record<string, Record<string, unknown>> = {
    ...results,
    strands: { c1: { note: 'A pilot on the river.' } },
    profiles: {},
    cards: {},
    openings: {},
  };
  const ctx = fakeStepContext(data, reply, subject);
  for (const id of ['profiles', 'cards', 'openings']) {
    const step = pipeline.steps.find((step) => step.id === id)!;
    for (const unit of step.units(ctx)) data[id][unit.id] = await step.run(ctx, unit);
  }
  const original = (await pipeline.assemble({ ...ctx, coverage: 1, format: 1 })) as PlusStoryGuidePayload;
  expect(original.entities.find(({ name }) => name === 'Maren Vale')?.card?.sections.some(({ id }) => id === 'intro')).toBe(!skipCheck);
  expect(original.entities.find(({ name }) => name === 'Salt Quay')?.card).toBeDefined();
  expect(original.events?.length).toBeGreaterThan(0);
  const raw = new Map((await read(ctx.subject.file)).book.sections.map(({ index, text }) => [index, text]));
  const stored = JSON.parse(
    JSON.stringify(
      Object.entries(data).flatMap(([step, units]) =>
        Object.entries(units).map(([unit, result]) => ({
          step,
          unit,
          result: ['profiles', 'cards', 'openings'].includes(step) ? { ...(result as CardUnitResult), changes: [], events: [] } : result,
        })),
      ),
    ),
  ) as StoredStep[];
  expect(stored.some(({ step }) => step === 'guises')).toBe(false);
  expect(original.strands).toEqual([{ id: 'A', earlier: [] }]);
  expect(original.entities.every(({ card, guise }) => !card?.stages && !guise)).toBe(true);
  const legacy = { ...original, pipeline: 'x1te3na6me4.st1.re5.li2.pr15.su1.ca11.p7' };
  expect(await replayCardPayload(stored, legacy, raw)).toEqual(legacy);
  if (!benchFocus.length) {
    for (const { step, result } of stored) {
      if (['profiles', 'cards', 'openings'].includes(step)) delete (result as CardUnitResult).rawKeys;
    }
    expect(await replayCardPayload(stored, original, raw)).toEqual(original);
  }
});

it('replays structured series facts and their events from a seeded export', async () => {
  const { read, sections, results } = fixture();
  const closing = previousVolume();
  const seed = replaySeed([{ step: 'closing', unit: 'book', result: { compressed: gzipSync(JSON.stringify(closing)).toString('base64') } }]);
  const volume = nextVolume(seed);
  const { id: maren } = results.merge.book.entities.find(({ name }) => name === 'Maren Vale')!;
  const fact = 'Injured left hand';
  const event = 'Maren Vale hurts her left hand testing the lock.';
  const data = { ...results, series: {} as Record<string, unknown>, profiles: {} as Record<string, unknown> };
  const ctx = fakeStepContext(
    data,
    ({ system }) =>
      system === PORTRAIT_SYSTEM
        ? '{"defining":null,"points":[]}'
        : JSON.stringify({
            people: [{ id: maren, line: 'A river pilot', looks: [{ text: fact, because: 'new 1' }] }],
            events: [{ who: [maren], text: event, weight: 3, follows: null }],
          }),
    { key: results.text.book.key, text: { language: 'en', sections } as StoryGuideSubject['text'], volume, seed },
  );
  const pipeline = createPlusStoryGuidePipeline({ read }, { cards: false, throughSection: sections.at(-1)!.s });
  data.series.book = await pipeline.steps.find(({ id }) => id === 'series')!.run(ctx, { id: 'book' });
  const profile = (await pipeline.steps.find(({ id }) => id === 'profiles')!.run(ctx, { id: 'c1' })) as CardUnitResult;
  data.profiles.c1 = profile;
  const payload = (await pipeline.assemble({ ...ctx, coverage: 1, format: 1 })) as PlusStoryGuidePayload;
  data.profiles.c1 = { ...profile, changes: [], events: [] };
  const stored = Object.entries(data).flatMap(([step, units]) => Object.entries(units).map(([unit, result]) => ({ step, unit, result })));
  const raw = new Map((await read(ctx.subject.file)).book.sections.map(({ index, text }) => [index, text]));
  const replayed = await replayCardPayload(stored, payload, raw, false, seed);
  const appearance = replayed.entities.find(({ name }) => name === 'Maren Vale')?.card?.sections.find(({ id }) => id === 'looks');
  expect(appearance?.facts).toContainEqual(expect.objectContaining({ text: fact, cause: expect.objectContaining({ text: event }) }));
  expect(replayed.events).toEqual(payload.events);
  expect(replayed.series).toEqual({ v: 1, position: volume.position, index: volume.index, role: volume.role, prev: volume.prev });
});

it.each([{ throughSection: 0 }, { benchFocus: ['maren-vale'] }])(
  'runs series identity without closing for a seeded $throughSection$benchFocus build',
  (options) => {
    const { read, sections, results } = fixture();
    const seed = previousVolume();
    const ctx = fakeStepContext({ ...results, series: { book: { keys: {}, ledger: [], joins: [], carryFrom: {} } } }, undefined, {
      text: { language: 'en', sections } as StoryGuideSubject['text'],
      seed,
      volume: nextVolume(seed),
    });
    const pipeline = createPlusStoryGuidePipeline({ read }, options);
    expect(pipeline.steps.find(({ id }) => id === 'series')!.units(ctx)).toEqual([{ id: 'book' }]);
    expect(pipeline.steps.find(({ id }) => id === 'closing')!.units(ctx)).toEqual([]);
  },
);

function previousVolume(): ClosingState {
  return {
    v: 1,
    volume: { seriesId: 7, position: 1, index: '1', role: 'main', prev: null },
    lineage: ['first-volume'],
    ledger: [],
    cards: {},
    events: [],
  };
}

function nextVolume(seed: ClosingState): MainVolume {
  return { ...seed.volume, position: 2, index: '2', prev: 'first-volume' };
}

it('replays a filtered people batch without asking for missing halves', async () => {
  const { read, sections, results } = fixture();
  const subject = { key: results.text.book.key, text: { language: 'en', sections } as StoryGuideSubject['text'] };
  const profiles = {};
  const data = { ...results, profiles };
  const ctx = fakeStepContext(data, () => new AiUnitSkipped('filtered'), subject);
  Object.assign(profiles, { c1: await peopleCardStep().run(ctx, { id: 'c1' }) });
  const original = (await createPlusStoryGuidePipeline({ read }, { cards: false }).assemble({
    ...ctx,
    coverage: 1,
    format: 1,
  })) as PlusStoryGuidePayload;
  const raw = new Map((await read(ctx.subject.file)).book.sections.map(({ index, text }) => [index, text]));
  const stored = Object.entries(data).flatMap(([step, units]) => Object.entries(units).map(([unit, result]) => ({ step, unit, result })));
  expect(await replayCardPayload(stored, original, raw)).toEqual(original);
});

it('filters people and world rows, includes incoming joins, and fingerprints the focus setting', async () => {
  const { results } = fixture();
  const merge = results.merge.book;
  const id = (name: string) => merge.entities.find((entity) => entity.name === name)!.id;
  const maren = id('Maren Vale');
  const rook = id('Rook');
  const cast = results.review.cast;
  cast.cast.find(({ id }) => id === maren)!.members.push(rook);
  cast.cast = cast.cast.filter(({ id }) => id !== rook);
  cast.joins.push({ member: rook, into: maren, chapter: 4, at: merge.entities[maren].names[0].at, reveal: false, endOfChapter: true });
  vi.stubEnv('STORY_GUIDE_BENCH_FOCUS', ' Maren-VALE, , Salt Quay, maren-vale');
  let focus: readonly string[];
  try {
    focus = storyGuidePlusConfig().benchFocus ?? [];
  } finally {
    vi.unstubAllEnvs();
  }
  expect(focus).toEqual(['maren-vale', 'salt quay']);
  const ctx = fakeStepContext(results, (request) => {
    if (request.system === PORTRAIT_SYSTEM) return '{"defining":null,"points":[]}';
    if (request.user.includes('People:'))
      return JSON.stringify({
        people: [maren, rook].map((id) => ({
          id,
          line: 'A river pilot',
          looks: ['silver hair'],
          nature: ['patient with new crew'],
          note: 'She checks the mooring with each new sailor.',
          skills: ['reads the tides'],
        })),
      });
    return '{"cards":[]}';
  });
  const people = peopleCardStep(focus);
  const world = worldCardStep(focus);
  const unit = { id: 'c1' };
  expect(people.fingerprint(ctx, unit)).not.toEqual(peopleCardStep().fingerprint(ctx, unit));
  expect(people.fingerprint(ctx, unit)).not.toEqual(peopleCardStep([...focus, 'unused']).fingerprint(ctx, unit));
  expect(world.fingerprint(ctx, unit)).not.toEqual(worldCardStep([...focus, 'unused']).fingerprint(ctx, unit));
  const chapter = { ...ctx, results: (step: string) => (step === 'profiles' ? new Map([[unit.id, ran]]) : ctx.results(step)) } as typeof ctx;
  const ran = await people.run(ctx, unit);
  await people.openings.run(chapter, unit);
  await world.run(ctx, unit);
  const peoplePrompt = ctx.requests.find(({ user }) => user.includes('People:'))!.user;
  expect(peoplePrompt).toContain(`[${maren}] Maren Vale`);
  expect(peoplePrompt).toContain(`[${rook}] Rook`);
  expect(peoplePrompt).not.toContain(`[${id('Tobin')}] Tobin`);
  expect(ctx.requests.filter(({ system }) => system === PORTRAIT_SYSTEM).map(({ user }) => JSON.parse(user).name)).toEqual(['Maren Vale']);
  const worldPrompt = ctx.requests.at(-1)!.user;
  expect(worldPrompt).toContain(`[${id('Salt Quay')}] Salt Quay`);
  expect(worldPrompt).not.toContain(`[${id('Copper Hall')}] Copper Hall`);

  const namedLater = peopleCardStep(['pilot vale']);
  ctx.requests.length = 0;
  await namedLater.run(ctx, unit);
  expect(ctx.requests).toHaveLength(0);
  await namedLater.run(ctx, { id: 'c2' });
  expect(ctx.requests[0].user).toContain(`[${maren}] Maren Vale`);

  const chapters = results.text.book;
  const book = composeFictionCards(chapters, merge, cast, [], true, 'en', undefined, focus);
  const lines = [...book.lines.values()].flatMap(({ lines }) => lines);
  expect(lines.map(({ name }) => name)).toEqual(expect.arrayContaining(['Tobin', 'Copper Hall']));
});

function fixture() {
  const excerpts = [
    'Maren Vale tests the lock. Rook and Tobin wait at Salt Quay across from Copper Hall.',
    'Maren Vale, called Pilot Vale, meets Rook and Tobin at Salt Quay across from Copper Hall.',
    'Maren Vale, Rook and Tobin wait at Salt Quay across from Copper Hall.',
    'Maren Vale meets Tobin at Salt Quay.',
  ];
  const text = syntheticText(excerpts.map((line) => [line]));
  for (const chapter of text.chapters) chapter.lines = [{ at: chapter.start, text: excerpts[chapter.s] }];
  const names = syntheticNames(
    text,
    Object.fromEntries(
      excerpts.map((line, index) => [
        `c${index + 1}p1`,
        [
          ['Maren Vale', index === 1 ? ['Pilot Vale'] : [], 'character', 'A river pilot'],
          ['Rook', [], 'character', 'A quiet merchant'],
          ['Tobin', [], 'character', 'A dock worker'],
          ['Salt Quay', [], 'place', 'A harbour landing'],
          ['Copper Hall', [], 'place', 'A guild meeting house'],
        ].filter(([name]) => line.includes(name)) as SyntheticEntry[],
      ]),
    ),
  );
  const merge = mergePlusNames(text.passages, names);
  const review = applyPlusReview([], merge, text);
  const sections = text.chapters.map(({ s, start, end }) => ({ s, title: null, chars: end, start, end, words: 1, h: 'hash' }));
  // eslint-disable-next-line @typescript-eslint/require-await
  const read: StoryTextSource['read'] = async () => ({
    key: text.key,
    sections,
    book: {
      kind: 'epub',
      languages: ['en'],
      sections: text.chapters.map(({ s, start }) => ({
        index: s,
        text: ' '.repeat(start) + excerpts[s],
        linear: true,
        titles: [],
        blocks: [start],
        hash: 'hash',
        error: null,
      })),
    },
  });
  return {
    read,
    sections,
    results: { text: { book: text }, names: Object.fromEntries(names), merge: { book: merge }, review: { cast: review } },
  };
}
