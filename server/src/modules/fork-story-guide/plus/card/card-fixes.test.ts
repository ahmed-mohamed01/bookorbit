import { Logger } from '@nestjs/common';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AiUnitSkipped, type AiStepRequest } from '../../../ai-jobs/ai-feature';
import { AiError } from '../../../ai-jobs/ai-jobs.ports';
import { linesUnits } from '../../../story-guides/pipeline/lines-step';
import { locateName } from '../../../story-guides/pipeline/name-text';
import { fakeStepContext, syntheticNames, syntheticText, type SyntheticEntry } from '../../../story-guides/pipeline/step-context.testing';
import { strandTimeline, type ChapterStrand } from '../strands';
import { mergePlusNames } from '../plus-merge';
import { applyPlusReview } from '../plus-review';
import { createPlusStoryGuidePipeline } from '../create-plus-pipeline';
import { storyGuidePlusConfig } from '../plus.config';
import { causeGuard } from '../series/series-prompts';
import { eventReference, type CardEvent } from './card-events';
import {
  applyCardChange,
  cardFactWindow,
  CardReplay,
  guardCards,
  namePattern,
  openCardUnit,
  replayCards,
  type CardRow,
  type CardState,
  type CardReplayBook,
  type CardUnitResult,
} from './card-state';
import { composeFictionCards } from './assemble-cards';
import { cardTimeline, priorCards } from './card-step';
import { nameLocator } from './card-timeline';
import { spellingPatterns } from './other-subject';
import { peoplePrompt } from './people-prompt';
import { runPeopleWithOpenings } from './openings.testing';
import { peopleCardStep } from './people-step';
import { PORTRAIT_CHECK_SYSTEM, PORTRAIT_SYSTEM } from './portrait';
import { WORLD_DESCRIPTION_SYSTEM } from './world-description';
import { worldPrompt } from './world-prompts';
import { worldCardStep } from './world-step';

const word = (prefix: string, i: number) => `${prefix}${String.fromCharCode(97 + Math.floor(i / 26))}${String.fromCharCode(97 + (i % 26))}o`;

describe('series fact updates', () => {
  const row: CardRow = { id: 0, name: 'Nera Vale', kind: 'character', tier: 'full' };
  const origin = { book: 1, chapter: 'The Crossing', at: { s: 0, end: true as const } };
  const priorText = 'Titanic ancient croc, oldest and most powerful monster';
  const updatedText = 'Titanic ancient croc, oldest and most powerful dungeon monster';
  const twoScars = 'Two broad scars across her left cheek';
  const threeScars = 'Three broad scars across her left cheek';
  const cardWith = (lists: CardState['lists']): CardState => ({ tier: 'full', lists, texts: {}, appearances: 1, seenPresent: true });
  const guard = (card: CardState, answer: Record<string, unknown>, dropped = {}, series?: ReturnType<typeof causeGuard>) =>
    guardCards(
      [row],
      [{ id: row.id, ...answer }],
      new Map([[row.id, card]]),
      'present',
      { visible: [], later: [] },
      new Set(),
      dropped,
      undefined,
      series,
    )[0];
  const newEvent: CardEvent = {
    n: 8,
    unit: 1,
    text: 'Nera Vale cuts her cheek on the lantern.',
    who: [row.id],
    where: null,
    quote: null,
    weight: 3,
    era: 'present',
  };
  const verifiedCause = causeGuard([newEvent], (id) => id);

  it('reinforces a live identity restated with one extra content word', () => {
    const card = cardWith({ identity: [{ text: priorText, from: -1, era: 'present', origin }] });
    const dropped = {};
    const change = guard(card, { identity: [updatedText] }, dropped);

    expect(change.reinforces).toEqual([{ field: 'identity', index: 0 }]);
    expect(change.add).toBeUndefined();
    expect(change.retire).toBeUndefined();
    expect(dropped).toEqual({ 'duplicate-fact': 1 });
  });

  it('gives identity facts the line already tells no slot, up to twice the cap', () => {
    const guardOne = (line: string, identity: string[], added: string[]) => {
      const dropped = {};
      const card = cardWith({ identity: identity.map((text) => ({ text, from: 0, era: 'present' })) });
      card.texts.line = { text: line, from: 0 };
      const [change] = guardCards(
        [row],
        [{ id: row.id, identity: added }],
        new Map([[row.id, card]]),
        'present',
        { visible: [], later: [] },
        new Set(),
        dropped,
      );
      return { added: change.add?.map(({ text }) => text) ?? [], dropped };
    };
    const told = ['Commands the river ferries', 'Trained as a surgeon', 'Born in Saltmere'];
    const line = 'Nera Vale, a trained surgeon born in Saltmere, commands the river ferries.';
    const late = 'Sank the Heron with everyone aboard';
    expect(guardOne(line, told, [late])).toEqual({ added: [late], dropped: {} });
    expect(guardOne('Nera Vale is a harbour pilot.', told, ['Harbour pilot'])).toEqual({ added: ['Harbour pilot'], dropped: {} });
    expect(guardOne('Nera Vale is a sailor.', told, [late])).toEqual({ added: [], dropped: { full: 1 } });
    const more = ['Once ferried grain upriver', 'Widowed during the siege', 'Holds a forged pilot licence'];
    expect(guardOne(`${line} ${more.join('. ')}.`, [...told, ...more], [late])).toEqual({ added: [], dropped: { full: 1 } });
  });

  it('preserves the provenance of a restated identity retired through gone', () => {
    const seen = { count: 0, units: [] };
    const eraLabel = 'Before the crossing';
    const cause = { id: 7, text: 'The croc claims the crossing.', book: 1, origin };
    const card = cardWith({ identity: [{ text: priorText, from: -1, era: 'present', origin, seen, eraLabel, cause }] });
    const change = guard(card, { gone: ['I1'], identity: [updatedText] });

    expect(change.retire).toEqual([{ field: 'identity', index: 0 }]);
    expect(change.add).toEqual([{ text: updatedText, field: 'identity', era: 'present', origin, seen, eraLabel, cause }]);
  });

  it('prefers a verified new cause while preserving the origin of a retired restatement', () => {
    const cause = { id: 7, text: 'Nera Vale cut her cheek in the crossing.', book: 1, origin };
    const card = cardWith({ looks: [{ text: 'Broad scars across her left cheek', from: -1, era: 'present', origin, cause }] });
    const change = guard(card, { gone: ['L1'], looks: [{ text: twoScars, because: 'E8' }] }, {}, verifiedCause);

    expect(change.retire).toEqual([{ field: 'looks', index: 0 }]);
    expect(change.add).toEqual([{ text: twoScars, field: 'looks', era: 'present', origin, cause: eventReference(newEvent) }]);
  });

  it('drops a changed scar count as a duplicate without reinforcing the live fact', () => {
    const card = cardWith({ looks: [{ text: twoScars, from: -1, era: 'present', origin }] });
    const dropped = {};
    const change = guard(card, { looks: [threeScars] }, dropped);

    expect(change.retire).toBeUndefined();
    expect(change.add).toBeUndefined();
    expect(change.reinforces).toBeUndefined();
    expect(dropped).toEqual({ 'duplicate-fact': 1 });
  });

  it('keeps the new cause and starts fresh provenance when gone retires a changed scar count', () => {
    const cause = { id: 7, text: 'Nera Vale cut her cheek in the crossing.', book: 1, origin };
    const card = cardWith({ looks: [{ text: twoScars, from: -1, era: 'present', origin, cause }] });
    const change = guard(card, { gone: ['L1'], looks: [{ text: threeScars, because: 'E8' }] }, {}, verifiedCause);

    expect(change.retire).toEqual([{ field: 'looks', index: 0 }]);
    expect(change.add).toEqual([{ text: threeScars, field: 'looks', era: 'present', cause: eventReference(newEvent) }]);
  });

  it('drops a partially overlapping duplicate without retiring the live fact', () => {
    const card = cardWith({ looks: [{ text: 'Scar on left hand', from: 0, era: 'present' }] });
    const dropped = {};
    const change = guard(card, { looks: ['Scar on right hand'] }, dropped);

    expect(change.retire).toBeUndefined();
    expect(change.add).toBeUndefined();
    expect(change.reinforces).toBeUndefined();
    expect(dropped).toEqual({ 'duplicate-fact': 1 });
  });

  it('adds a distinct fact with partial overlap without retiring the live fact', () => {
    const card = cardWith({ looks: [{ text: 'Scar on left hand', from: 0, era: 'present' }] });
    const dropped = {};
    const change = guard(card, { looks: ['Scar above right eyebrow'] }, dropped);

    expect(change.retire).toBeUndefined();
    expect(change.add).toEqual([{ field: 'looks', text: 'Scar above right eyebrow', era: 'present' }]);
    expect(dropped).toEqual({});
  });

  it.each([
    [
      'closes a pre-alias rope scar at the opening unit and keeps the carried fact',
      'Deep rope scar across her left wrist',
      'Rope scar across her left wrist',
      2,
    ],
    ['keeps an in-book scar count live beside a different carried count at a late opening', threeScars, twoScars, undefined],
  ] as const)('%s', (_description, currentText, carriedText, until) => {
    const current = { text: currentText, from: 0, era: 'present' as const };
    const carried = { ...current, text: carriedText, from: -1, origin };
    const result: CardUnitResult = {
      unit: 0,
      era: 'present',
      changes: [{ id: row.id, tier: 'full', add: [{ field: 'looks', text: current.text, era: 'present' }] }],
      events: [],
      raw: [],
      dropped: {},
    };
    const book: CardReplayBook = {
      kinds: ['character'],
      marks: new Map(),
      seedOpenings: new Map([[2, new Map([[row.id, cardWith({ looks: [carried] })]])]]),
    };
    const replay = new CardReplay(undefined, book);
    const before = replay.before(1, [result]).cards.get(row.id)!;
    const opened = replay.before(2, [result]).cards.get(row.id)!;

    expect(before.lists.looks).toEqual([current]);
    expect(opened.lists.looks).toEqual([until === undefined ? current : { ...current, until }, carried]);
  });

  it('keeps in-book keyed facts when a late seed carries the same keys', () => {
    const card = cardWith({
      bonds: [{ text: 'Ivo: Trusts him with the lantern', from: 0, era: 'present' }],
      skills: [{ text: 'Ropework: Can splice an anchor line', from: 0, era: 'present' }],
    });
    const seed = cardWith({
      bonds: [{ text: 'Ivo: Childhood friend', from: -1, era: 'earlier', origin }],
      skills: [{ text: 'Ropework: Ties sailing knots', from: -1, era: 'present', origin }],
    });
    const cards = new Map([[row.id, card]]);
    const existing = structuredClone(card.lists);
    openCardUnit(cards, undefined, 2, { kinds: ['character'], marks: new Map(), seedOpenings: new Map([[2, new Map([[row.id, seed]])]]) });

    expect(cards.get(row.id)?.lists).toEqual(existing);
  });

  it.each(['looks', 'nature'])('shows all eight %s facts, then ranks only five when there are eleven', (field) => {
    const card = cardWith({ [field]: [] });
    const cards = new Map([[row.id, card]]);
    for (let unit = 0; unit < 11; unit++) {
      applyCardChange(cards, { id: row.id, tier: 'full', add: [{ field, text: word('fact', unit), era: 'present' }] }, unit, 'present');
      if (unit === 7) expect.soft(cardFactWindow(row, card, false, true)).toHaveLength(8);
    }
    expect(cardFactWindow(row, card, false, true).map(({ from }) => from)).toEqual([10, 9, 8, 7, 6]);
  });
});

function scene(people: number, places: number, groups = 0, actions = ['gathered.', 'gathered.', 'gathered.']) {
  const cast = Array.from({ length: people }, (_, i) => word('Ka', i));
  const ports = Array.from({ length: places }, (_, i) => word('Po', i));
  const guilds = Array.from({ length: groups }, (_, i) => word('Gu', i));
  const subjects = [...cast, ...ports, ...guilds].join(', ');
  const text = syntheticText(actions.map((action) => [`${subjects} ${action}`]));
  for (const chapter of text.chapters) {
    chapter.lines = text.passages.filter((passage) => passage.chapter === chapter.number).map(({ start, text }) => ({ at: start, text }));
  }
  const entries: SyntheticEntry[] = [
    ...cast.map((name): SyntheticEntry => [name, [], 'character', `${name} is a sailor`]),
    ...ports.map((name): SyntheticEntry => [name, [], 'place', `${name} is a harbour`]),
    ...guilds.map((name): SyntheticEntry => [name, [], 'group', `${name} is a guild`]),
  ];
  const names = syntheticNames(text, Object.fromEntries(text.passages.map(({ id }) => [id, entries])));
  const merge = mergePlusNames(text.passages, names);
  const review = applyPlusReview([], merge, text);
  const id = (name: string) => merge.entities.find((entity) => entity.name === name)!.id;
  return { cast, ports, id, results: { text: { book: text }, names: Object.fromEntries(names), merge: { book: merge }, review: { cast: review } } };
}

const rowIds = (request: AiStepRequest) => [...request.user.matchAll(/^\[(\d+)\] /gmu)].map(([, id]) => Number(id));
const peopleReply = (request: AiStepRequest, events: unknown[] = []) =>
  JSON.stringify({ people: rowIds(request).map((id) => ({ id, line: 'A sailor of the fleet.' })), events });

const checked = '{"unsupported":[]}';
const portraitReply = (text: string, evidence = ['d1']) => JSON.stringify({ defining: null, points: [{ text, evidence }] });

const dumpedRequest = ({ system, user, schema }: AiStepRequest) =>
  expect.objectContaining({ system, user, ...(schema && { schema }), maxOutputTokens: expect.any(Number) });

it('reads an absolute bench dump directory and rejects a relative directory', () => {
  const dir = join(tmpdir(), 'sg-plus-dump');
  try {
    vi.stubEnv('STORY_GUIDE_BENCH_DUMP_DIR', dir);
    expect.soft(storyGuidePlusConfig()).toHaveProperty('benchDumpDir', dir);
    vi.stubEnv('STORY_GUIDE_BENCH_DUMP_DIR', './dumps');
    expect(() => storyGuidePlusConfig()).toThrow('STORY_GUIDE_BENCH_DUMP_DIR must be an absolute path');
  } finally {
    vi.unstubAllEnvs();
  }
});

it('dumps every card attempt, including retries, portraits and errors, without changing pipeline results', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sg-plus-dump-'));
  try {
    const { results, cast, id } = scene(1, 1);
    const source = { read: vi.fn() };
    const unit = { id: 'c1' };
    const people = JSON.stringify({
      people: [
        {
          id: id(cast[0]),
          line: 'A sailor',
          note: 'She gives new sailors time to finish their work.',
          looks: ['green cap'],
          nature: ['patient'],
          skills: ['reads tides'],
        },
      ],
    });
    const portrait = portraitReply('She is a patient teacher.');
    const filtered = new AiUnitSkipped('filtered');
    const run = async (benchDumpDir?: string) => {
      const pipeline = createPlusStoryGuidePipeline(source, { benchDumpDir });
      const profiles = pipeline.steps.find(({ id }) => id === 'profiles')!;
      const openings = pipeline.steps.find(({ id }) => id === 'openings')!;
      const cards = pipeline.steps.find(({ id }) => id === 'cards')!;
      const profileResults: Record<string, unknown> = {};
      const profileCtx = fakeStepContext({ ...results, profiles: profileResults }, (request, index) => {
        if (index === 0) return 'retry me';
        return request.system === PORTRAIT_SYSTEM ? portrait : request.system === PORTRAIT_CHECK_SYSTEM ? checked : people;
      });
      const cardCtx = fakeStepContext(results, () => filtered);
      const fingerprints = [profiles.fingerprint(profileCtx, unit), cards.fingerprint(cardCtx, unit)];
      profileResults.c1 = await profiles.run(profileCtx, unit);
      const output = [profileResults.c1, await openings.run(profileCtx, unit), await cards.run(cardCtx, unit)];
      return { name: pipeline.name, fingerprints, output, profiles: profileCtx.requests, cards: cardCtx.requests };
    };
    vi.stubEnv('STORY_GUIDE_BENCH_DUMP_DIR', undefined);
    const disabled = await run(storyGuidePlusConfig().benchDumpDir);
    expect(disabled).toEqual(await run());
    expect(await readdir(dir)).toEqual([]);
    expect(await run(dir)).toEqual(disabled);

    const steps = await readdir(dir);
    expect(steps.sort()).toEqual(['cards', 'openings', 'profiles']);
    const entries = async (step: string) => {
      const files = (await readdir(join(dir, step))).sort();
      const records = await Promise.all(files.map(async (file) => JSON.parse(await readFile(join(dir, step, file), 'utf8'))));
      return { files, records };
    };
    const profiles = await entries('profiles');
    const portraitKey = `portrait:${id(cast[0])}`;
    const openings = await entries('openings');
    expect(profiles.files).toEqual(['c1-people:0-1.json', 'c1-people:0-2.json']);
    expect(openings.files).toEqual([`c1-${portraitKey}-1.json`, 'c1-portrait:check-1.json']);
    expect(disabled.profiles[0].schema).toBeDefined();
    expect([...profiles.records, ...openings.records]).toEqual(
      ['retry me', people, portrait, checked].map((reply, index) => ({
        step: index < 2 ? 'profiles' : 'openings',
        unit: 'c1',
        key: index === 3 ? 'portrait:check' : index === 2 ? portraitKey : 'people:0',
        request: dumpedRequest(disabled.profiles[index]),
        reply,
      })),
    );
    const cards = await entries('cards');
    expect(cards.files).toEqual(['c1-world:place-1.json']);
    expect(cards.records).toEqual([
      { step: 'cards', unit: 'c1', key: 'world:place', request: dumpedRequest(disabled.cards[0]), errorClass: filtered.name },
    ]);
  } finally {
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  }
});

it('logs dump write failures and returns the same card result', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sg-plus-dump-'));
  const warn = vi.spyOn(Logger.prototype, 'warn');
  try {
    const blocked = join(dir, 'blocked');
    await writeFile(blocked, '');
    const { results } = scene(0, 1);
    const unit = { id: 'c1' };
    const context = () => fakeStepContext(results, () => '{"cards":[]}', { bookId: 1 });
    const expected = await worldCardStep().run(context(), unit);
    expect(await worldCardStep([], blocked).run(context(), unit)).toEqual(expected);
    expect(warn).toHaveBeenCalledWith(
      expect.stringMatching(/\[story_guide\.bench_dump\] \[fail\] jobId=job bookId=1 step=cards unit=c1 .* error=".*"/),
    );
  } finally {
    warn.mockRestore();
    await rm(dir, { recursive: true, force: true });
  }
});

it('dumps nonfiction profile and card requests through the same bench switch', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'sg-plus-dump-'));
  try {
    const { results } = scene(1, 1);
    const data = {
      ...results,
      text: { book: { ...results.text.book, mode: 'nonfiction' } },
      'keep-terms': { book: results.review.cast.cast.map(({ id }) => id) },
    };
    const pipeline = createPlusStoryGuidePipeline({ read: vi.fn() }, { benchDumpDir: dir });
    for (const [step, key, reply] of [
      ['profiles', 'people:0', '{"profiles":[]}'],
      ['cards', 'world:0', '{"cards":[]}'],
    ]) {
      const ctx = fakeStepContext(data, () => reply);
      await pipeline.steps.find(({ id }) => id === step)!.run(ctx, { id: 'c1' });
      expect(ctx.requests).toHaveLength(1);
      expect(await readdir(join(dir, step))).toEqual([`c1-${key}-1.json`]);
      const file = await readFile(join(dir, step, `c1-${key}-1.json`), 'utf8');
      expect(JSON.parse(file)).toEqual({ step, unit: 'c1', key, request: dumpedRequest(ctx.requests[0]), reply });
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

it('keeps a world fact but ignores a supplied cause even if the event involved that entry', async () => {
  const { results, ports, id } = scene(0, 1);
  const place = id(ports[0]);
  const step = worldCardStep();
  const origin = { book: 1, chapter: 'ch. 7', at: { s: 0, end: true as const } };
  const ctx = fakeStepContext(
    {
      ...results,
      series: { book: { keys: { [place]: 'harbour' }, carryFrom: { [place]: 0 }, joins: [] } },
    },
    () => JSON.stringify({ cards: [{ id: place, looks: [{ text: 'Walls of green stone', because: -10 }] }] }),
    {
      seed: {
        v: 1,
        lineage: [],
        volume: { seriesId: 1, index: '1', position: 1, role: 'main', prev: null },
        ledger: [],
        cards: { harbour: { tier: 'full', appearances: 3, seenPresent: true, texts: {}, lists: {} } },
        events: [{ id: 1, who: ['harbour'], text: 'The harbour walls changed.', weight: 3, era: 'present', origin }],
      },
    },
  );
  const result = await step.run(ctx, { id: 'c1' });
  expect.soft(ctx.requests[0].user).not.toContain('The harbour walls changed.');
  expect(result.changes[0].add).toEqual([{ field: 'looks', text: 'Walls of green stone', era: 'present' }]);
});

it('counts an unknown cause label and keeps the fact without a cause', async () => {
  const { results, cast, id } = scene(1, 0, 0, ['gathered.', 'gathered.', 'gathered.', 'gathered.']);
  const person = id(cast[0]);
  const ctx = fakeStepContext(
    { ...results, series: { book: { keys: { [person]: 'sailor' }, carryFrom: {}, joins: [] } } },
    () => JSON.stringify({ people: [{ id: person, looks: [{ text: 'Burn scar on left cheek', because: 'E7' }] }], events: [] }),
    {
      seed: {
        v: 1,
        lineage: [],
        volume: { seriesId: 1, index: '1', position: 1, role: 'main', prev: null },
        ledger: [],
        cards: {},
        events: [],
      },
    },
  );
  const result = await peopleCardStep().run(ctx, { id: 'c1' });

  expect(result.dropped['unknown-cause']).toBe(1);
  expect(result.changes[0].add).toEqual([{ field: 'looks', text: 'Burn scar on left cheek', era: 'present' }]);
});

describe('card opening checks', () => {
  it('requires a missing full-card line until accepted, then requests the portrait', async () => {
    const { results, cast, id } = scene(1, 0, 0, Array<string>(4).fill('gathered.'));
    const person = id(cast[0]);
    const step = peopleCardStep();
    const profiles: Record<string, CardUnitResult> = {};
    const line = 'A sailor of the fleet.';
    const portrait = 'She stands her ground.';
    const context = (chapter: string) =>
      fakeStepContext({ ...results, profiles }, (request) => {
        if (request.system === PORTRAIT_SYSTEM) return portraitReply(portrait);
        if (request.system === PORTRAIT_CHECK_SYSTEM) return checked;
        const fields = {
          note: 'She refuses to take down the signal under pressure.',
          looks: ['green cap', 'scarred hands'],
          nature: ['stubborn'],
          lately: 'Waiting by the quay.',
        };
        return JSON.stringify({ people: [{ id: person, ...(chapter === 'c1' ? fields : chapter === 'c3' ? { line } : {}) }] });
      });
    for (const chapter of ['c1', 'c2', 'c3', 'c4']) {
      const ctx = context(chapter);
      profiles[chapter] = await runPeopleWithOpenings(step, ctx, { id: chapter });
      expect.soft(ctx.requests[0].user.includes('Line required')).toBe(chapter !== 'c4');
      expect.soft(ctx.requests.some(({ system }) => system === PORTRAIT_SYSTEM)).toBe(chapter === 'c3');
    }
    const book = composeFictionCards(results.text.book, results.merge.book, results.review.cast, Object.values(profiles), false, 'en');
    expect.soft(book.profiles.has('c1')).toBe(false);
    expect.soft(book.profiles.has('c2')).toBe(false);
    expect(book.profiles.get('c3')?.profiles[0].text).toContain(line + ' ' + portrait);
  });

  it('checks a person once and requests a new portrait when the line changes', async () => {
    const { results, cast, id } = scene(1, 0, 0, Array<string>(4).fill('gathered.'));
    const [person] = cast;
    const step = peopleCardStep();
    const line = `${person} is a deckhand sworn to the harbour guild.`;
    const profiles: Record<string, CardUnitResult> = {};
    const context = (chapter: string) =>
      fakeStepContext({ ...results, profiles }, (request) => {
        if (request.system === PORTRAIT_SYSTEM) {
          if (chapter === 'c3') return JSON.stringify({ defining: { text: 'She is sworn to the harbour guild.', evidence: ['d1'] }, points: [] });
          return portraitReply('She stands her ground.');
        }
        if (request.system === PORTRAIT_CHECK_SYSTEM) return checked;
        if (chapter === 'c1')
          return JSON.stringify({
            people: [
              {
                id: id(person),
                line: 'A sailor of the fleet.',
                note: 'She refuses to lower the warning signal under pressure.',
                looks: ['green cap', 'scarred hands'],
                nature: ['stubborn'],
              },
            ],
          });
        if (chapter === 'c3') return JSON.stringify({ people: [{ id: id(person), line }] });
        return peopleReply(request);
      });
    for (const chapter of ['c1', 'c2']) {
      const ctx = context(chapter);
      profiles[chapter] = await runPeopleWithOpenings(step, ctx, { id: chapter });
      expect(ctx.requests[0].user).not.toContain('| check opening');
    }
    expect(profiles.c1.changes[0].texts?.intro).toBeDefined();
    const third = context('c3');
    profiles.c3 = await runPeopleWithOpenings(step, third, { id: 'c3' });
    expect.soft(third.requests[0].user).toContain('| check opening');
    expect.soft(third.requests[0].user).not.toContain('line: A sailor of the fleet.');
    expect.soft(profiles.c3.changes[0]).toMatchObject({ texts: { line }, rechecked: true });
    expect.soft(profiles.c3.dropped).toMatchObject({ 'point-repeats-line': 1 });
    expect.soft(third.requests.some(({ system, user }) => system === PORTRAIT_SYSTEM && JSON.parse(user).line === line)).toBe(true);
    const fourth = context('c4');
    await step.run(fourth, { id: 'c4' });
    expect(fourth.requests[0].user).not.toContain('| check opening');
  });

  it.each(['passes', 'rejects', 'filters', 'skips'] as const)('stores points when the unit evidence check %s', async (check) => {
    const { results, cast, id } = scene(2, 0);
    const person = id(cast[0]);
    const other = id(cast[1]);
    const nature = 'patient with novices';
    const bond = `${cast[1]}: trusts their judgment`;
    const text = check === 'skips' ? `She leaves hard choices to ${cast[1]}.` : 'She gives beginners time to learn.';
    const note = 'She is patient with novices, even after a deckhand drops a line.';
    const evidence = check === 'skips' ? [bond] : [nature];
    const ctx = fakeStepContext(results, (request) => {
      if (request.system === PORTRAIT_CHECK_SYSTEM) {
        expect(JSON.parse(request.user)).toEqual([{ id: 1, person: cast[0], point: text, evidence }]);
        if (check === 'skips') return new AiUnitSkipped('filtered');
        return check === 'rejects' ? '{"unsupported":[{"id":1,"claim":"x"}]}' : checked;
      }
      if (request.system === PORTRAIT_SYSTEM) return portraitReply(text, [check === 'filters' ? 'd99' : check === 'skips' ? 'b1' : 'n1']);
      return JSON.stringify({
        people: [
          { id: person, line: 'A fleet sailor.', note, nature: [nature], bonds: [bond] },
          { id: other, line: 'A harbour trader.', nature: ['values caution'] },
        ],
      });
    });
    const result = await runPeopleWithOpenings(peopleCardStep(), ctx, { id: 'c1' });
    const change = result.changes.find(({ id }) => id === person)!;
    expect(JSON.parse(ctx.requests.find(({ system }) => system === PORTRAIT_SYSTEM)!.user)).toMatchObject({
      deeds: [{ id: 'd1', chapter: 1, text: note }],
      nature: [{ id: 'n1', chapter: 1, text: nature }],
      bonds: [{ id: 'b1', chapter: 1, text: bond }],
      others: [{ name: cast[1], nature: ['values caution'] }],
    });
    if (check !== 'passes') {
      expect(change.texts?.intro).toBeUndefined();
      expect(change.points).toBeUndefined();
      expect(result.dropped).toMatchObject(
        check === 'filters' ? { 'point-no-evidence': 1 } : check === 'skips' ? { 'point-check-filtered': 1 } : { 'point-unsupported': 1 },
      );
      if (check === 'skips') expect(result.rawSkips).toEqual({ 'portrait:check': 'filtered' });
    } else {
      expect(change.texts?.intro).toBe(text);
      expect(change.points).toEqual([{ text, evidence: evidence.map((text) => ({ unit: 0, text })) }]);
    }
    expect(result.rawKeys).toHaveLength(result.raw.length);
    expect(result.rawKeys?.includes('portrait:check')).toBe(check !== 'filters');
  });

  it('numbers a busy unit across evidence check batches of 40', async () => {
    const { results } = scene(12, 0);
    const ctx = fakeStepContext(results, (request) => {
      if (request.system === PORTRAIT_CHECK_SYSTEM) return checked;
      if (request.system === PORTRAIT_SYSTEM)
        return JSON.stringify({
          defining: { text: 'She once worked without a licence.', evidence: ['d1'] },
          points: [
            { text: 'She stands with new sailors.', evidence: ['d2'] },
            { text: 'Veterans trust her judgment.', evidence: ['d3'] },
            { text: 'She values a fair hearing.', evidence: ['d4'] },
          ],
        });
      return JSON.stringify({
        people: rowIds(request).map((id) => ({
          id,
          line: 'A fleet sailor.',
          identity: [
            'Learned seamanship without formal training',
            'Former instructor for apprentices',
            'Chosen by retired captains to arbitrate disputes',
          ],
          note: 'The sailor hears both crews out before committing to a verdict.',
        })),
      });
    });
    const result = await runPeopleWithOpenings(peopleCardStep(), ctx, { id: 'c1' });
    const batches = ctx.requests.filter(({ system }) => system === PORTRAIT_CHECK_SYSTEM).map(({ user }) => JSON.parse(user) as { id: number }[]);
    expect(batches.map(({ length }) => length)).toEqual([40, 8]);
    expect(batches.flat().map(({ id }) => id)).toEqual(Array.from({ length: 48 }, (_, index) => index + 1));
    expect(result.rawKeys?.slice(-2)).toEqual(['portrait:check', 'portrait:check:1']);
    expect(ctx.requests.filter(({ system }) => system === PORTRAIT_SYSTEM).every(({ user }) => JSON.parse(user).others.length === 8)).toBe(true);
  });

  it('checks a world entry once with labelled evidence through the current unit', async () => {
    const actions = ['shelters the fleet.', 'collects harbour dues.', 'stands inland.', 'held a moonstone fair.'];
    const { results, ports, id } = scene(0, 1, 0, actions);
    const [place] = ports;
    const step = worldCardStep();
    const old = { line: 'A port town', intro: `${place} is a port town with a walled quay.`, role: 'part of the main story' };
    const intro = 'An inland refuge stands beneath crumbling cliffs.';
    const cards: Record<string, CardUnitResult> = {};
    const context = (chapter: string) =>
      fakeStepContext({ ...results, cards }, (request) => {
        const answer = chapter === 'c3' ? { intro } : old;
        if (request.system.startsWith(WORLD_DESCRIPTION_SYSTEM)) return JSON.stringify({ description: answer.intro });
        return JSON.stringify({ cards: [{ id: id(place), ...answer }] });
      });
    for (const chapter of ['c1', 'c2']) {
      const ctx = context(chapter);
      cards[chapter] = await step.run(ctx, { id: chapter });
      expect(ctx.requests[0].user).not.toContain('| check opening');
    }
    expect(cards.c1.changes[0].texts?.intro).toBe(old.intro);
    const third = context('c3');
    cards.c3 = await step.run(third, { id: 'c3' });
    const prompt = third.requests[0].user;
    expect.soft(prompt).toContain('| check opening');
    expect
      .soft(prompt)
      .toContain(
        `Earlier mentions:\nnote: ${place} is a harbour\ntext: ${place} ${actions[0]}\nnote: ${place} is a harbour\ntext: ${place} ${actions[1]}`,
      );
    expect.soft(prompt).toContain(`text: ${place} ${actions[2]}`);
    expect.soft(prompt).not.toContain('intro: ');
    expect.soft(prompt).not.toContain('moonstone');
    expect.soft(cards.c3.dropped).toEqual({});
    expect.soft(cards.c3.changes[0]).toMatchObject({ texts: { intro }, rechecked: true });
    const fourth = context('c4');
    await step.run(fourth, { id: 'c4' });
    expect(fourth.requests[0].user).not.toContain('| check opening');
  });

  it('replaces the world card draft with its description and keeps the draft when the description is rejected', async () => {
    const { results, ports, id } = scene(0, 1, 0, ['shelters the fleet.', 'collects harbour dues.', 'stands inland.', 'held a fair.']);
    const [place] = ports;
    const draft = { line: 'A port town', intro: `${place} is a port town with a walled quay.`, role: 'part of the main story' };
    const run = async (description: string) => {
      const ctx = fakeStepContext({ ...results, cards: {} }, (request) =>
        request.system.startsWith(WORLD_DESCRIPTION_SYSTEM)
          ? JSON.stringify({ description })
          : JSON.stringify({ cards: [{ id: id(place), ...draft }] }),
      );
      const result = await worldCardStep().run(ctx, { id: 'c1' });
      return { intro: result.changes[0].texts?.intro, described: ctx.requests.filter(({ system }) => system.startsWith(WORLD_DESCRIPTION_SYSTEM)) };
    };
    const written = `${place} is a walled harbour town on the coast.`;
    const accepted = await run(written);
    expect(accepted.intro).toBe(written);
    expect(JSON.parse(accepted.described[0].user)).toMatchObject({ name: place, line: 'A port town', draft: draft.intro });
    expect((await run('One. Two. Three. Four. Five.')).intro).toBe(draft.intro);
    expect((await run(`${place} shelters the fleet.`)).intro).toBe(draft.intro);
  });

  it('does not ask again for a description it rejected while its input is unchanged', async () => {
    const { results, ports, id } = scene(0, 1, 0, ['shelters the fleet.', 'collects harbour dues.', 'stands inland.', 'held a fair.']);
    const [place] = ports;
    const cards: Record<string, CardUnitResult> = {};
    const context = () =>
      fakeStepContext({ ...results, cards }, (request) =>
        request.system.startsWith(WORLD_DESCRIPTION_SYSTEM)
          ? JSON.stringify({ description: 'One. Two. Three. Four. Five.' })
          : JSON.stringify({ cards: [{ id: id(place), line: 'A port town', role: 'part of the main story' }] }),
      );
    const described = (ctx: ReturnType<typeof context>) => ctx.requests.filter(({ system }) => system.startsWith(WORLD_DESCRIPTION_SYSTEM)).length;
    const first = context();
    cards.c1 = await worldCardStep().run(first, { id: 'c1' });
    expect(described(first)).toBe(1);
    expect(cards.c1.changes[0].rejectedPortrait).toBeDefined();
    const second = context();
    cards.c2 = await worldCardStep().run(second, { id: 'c2' });
    expect(described(second)).toBe(0);
  });

  it('includes the opening, kinship and definition instructions in the prompts', () => {
    const people = peoplePrompt('', 'present', false).system;
    for (const phrase of ['check opening', 'was never true', 'that is membership, not kinship']) expect.soft(people).toContain(phrase);
    const world = worldPrompt(['place'], '', false).system;
    for (const phrase of ['check opening', 'Trust the text over the note', 'never say what another entry is or does'])
      expect.soft(world).toContain(phrase);
  });
});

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
        ? JSON.stringify({
            people: [
              {
                id: 0,
                line: 'A sailor of the fleet.',
                note: 'She refuses to surrender the warning signal.',
                looks: ['tall', 'scarred hands'],
                nature: ['stubborn'],
              },
            ],
          })
        : new AiError('too-long', 'cut short'),
    );
    const result = await runPeopleWithOpenings(peopleCardStep(), ctx, { id: 'c1' });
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

  it('asks a cut-short people batch again in two halves with the same answer budget', async () => {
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
    expect(people.every(({ maxOutputTokens }) => maxOutputTokens === 4000)).toBe(true);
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
  it('keeps a portrait intro through a rebase and retires a lately at a guise mark, as the assembly does', () => {
    const replayed = replayCards(results, timeline(2), 2, book);
    expect(replayed.rebased).toEqual(new Set([0]));
    expect(replayed.cards.get(0)?.texts.intro).toBeDefined();
    expect(replayed.cards.get(0)?.opened).toBeUndefined();
    expect(replayed.cards.get(0)?.texts.line.text).toBe('A pilot');
    expect(replayed.cards.get(1)?.texts.lately).toBeUndefined();
    const cards = replayCards(results, timeline(2), undefined, book).cards;
    expect(openCardUnit(cards, timeline(2), 2, book)).toEqual({
      changed: new Set([0]),
      closed: [{ id: 1, field: 'lately' }],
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

  it('adopts growing timelines without reapplying cards and rebuilds if a used chapter changes', () => {
    const text = syntheticText([['a '.repeat(90)], ['b '.repeat(15)], ['b '.repeat(15)]]);
    const index = linesUnits(text);
    const base = fakeStepContext({ text: { book: text } });
    const stored = new Map<string, CardUnitResult>();
    const all = new Map<string, unknown>([
      ['c1', { note: 'At the school.' }],
      ['c2', { strand: 'new', gap: 'years_after', than: 'A', note: 'At the harbour.' }],
      ['c3', { strand: 'B' }],
    ]);
    const answers = new Map([...all].slice(0, 1));
    const ctx = {
      ...base,
      results: (step: string) => (step === 'strands' ? answers : step === 'profiles' ? stored : base.results(step)),
    };
    const read = strandTimeline();
    const final = cardTimeline(index, strandTimeline()({ ...ctx, results: (step) => (step === 'strands' ? all : ctx.results(step)) }));
    const reads = vi.fn();
    for (const result of results) {
      stored.set(String(result.unit), {
        ...result,
        get changes() {
          reads(result.unit);
          return result.changes;
        },
      });
      const unit = result.unit + 1;
      const id = `c${unit + 1}`;
      answers.set(id, all.get(id));
      const growing = cardTimeline(index, read(ctx));
      expect(priorCards(ctx, 'profiles', unit, growing, book)).toEqual(new CardReplay(final, book).before(unit, results));
    }
    expect(reads.mock.calls).toEqual([[0], [1]]);

    answers.set('c2', { strand: 'A' });
    const changed = cardTimeline(index, read(ctx));
    expect(priorCards(ctx, 'profiles', 2, changed, book)).toEqual(new CardReplay(changed, book).before(2, results));
    expect(reads.mock.calls).toEqual([[0], [1], [0], [1]]);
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
        people: [
          {
            id: 0,
            line: 'A sailor of the fleet.',
            note: 'She refuses to surrender the warning signal.',
            looks: ['tall', 'scarred hands'],
            nature: ['stubborn'],
          },
        ],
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
