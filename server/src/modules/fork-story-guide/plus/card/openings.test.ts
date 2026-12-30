import type { StoryGuideSubject } from '../../../story-guides/pipeline/story-guide-subject';
import {
  fakeStepContext,
  syntheticNames,
  syntheticText,
  type FakeStepContext,
  type SyntheticEntry,
} from '../../../story-guides/pipeline/step-context.testing';
import { createPlusStoryGuidePipeline } from '../create-plus-pipeline';
import type { GuiseVerdict } from '../guises';
import { plusOpeningsStep } from '../plus-profiles';
import { mergePlusNames } from '../plus-merge';
import { applyPlusReview } from '../plus-review';
import { strandTimeline } from '../strands';
import { composeFictionCards } from './assemble-cards';
import { applyCardChange, guardCards, type CardUnitResult } from './card-state';
import { peopleCardStep } from './people-step';
import { PORTRAIT_CHECK_SYSTEM, PORTRAIT_SYSTEM, portraitRequest } from './portrait';
import { portraitDeeds } from './portrait-evidence';

const allSupported = '{"unsupported":[]}';
const onePoint = (text: string, id: string) => JSON.stringify({ defining: null, points: [{ text, evidence: [id] }] });

function scene(chapters: string[], verdicts: GuiseVerdict[] = [], cast = ['Maren', 'Tobin'], entries: Record<string, SyntheticEntry[]> = {}) {
  const text = syntheticText(chapters.map((chapter) => [chapter]));
  for (const chapter of text.chapters) chapter.lines = [{ at: chapter.start, text: text.passages.find(({ s }) => s === chapter.s)!.text }];
  const found = chapters.map((chapter, index): [string, SyntheticEntry[]] => [
    `c${index + 1}p1`,
    cast.filter((name) => chapter.includes(name)).map((name) => [name]),
  ]);
  const names = syntheticNames(text, { ...Object.fromEntries(found), ...entries });
  const merge = mergePlusNames(text.passages, names, undefined, false, verdicts);
  const review = applyPlusReview([], merge, text);
  const id = (name: string) => merge.entities.find((entity) => entity.name === name)!.id;
  return {
    text,
    merge,
    review,
    id,
    results: { text: { book: text }, names: Object.fromEntries(names), merge: { book: merge }, review: { cast: review } },
  };
}

async function build(
  book: ReturnType<typeof scene>,
  extra: Record<string, Record<string, unknown>>,
  answer: (chapter: number, user: string) => object[],
  opening: (request: { nature: { id: string }[]; deeds: { id: string; chapter: number }[] }) => string,
  check: (user: string, call: number) => string = () => allSupported,
) {
  const profiles: Record<string, CardUnitResult> = {};
  const openings: Record<string, CardUnitResult> = {};
  const step = peopleCardStep();
  let checks = 0;
  const ctx = fakeStepContext({ ...book.results, ...extra, profiles, openings }, ({ system, user }) => {
    if (system === PORTRAIT_CHECK_SYSTEM) return check(user, ++checks);
    if (system === PORTRAIT_SYSTEM) return opening(JSON.parse(user));
    if (!user.includes('<chapter>')) return '{"summary":""}';
    const chapter = book.text.passages.findIndex(({ text }) => user.includes(`<chapter>\n${text}\n</chapter>`));
    return JSON.stringify({ people: answer(chapter + 1, user) });
  });
  for (const { number } of book.text.chapters) profiles[`c${number}`] = (await step.run(ctx, { id: `c${number}` })) as CardUnitResult;
  for (const { id } of step.openings.units(ctx)) openings[id] = (await step.openings.run(ctx, { id })) as CardUnitResult;
  const cards = composeFictionCards(
    book.text,
    book.merge,
    book.review,
    [...Object.values(profiles), ...Object.values(openings)],
    false,
    'en',
    strandTimeline()(ctx),
  );
  return { ctx, profiles, openings, cards, checks: () => checks };
}

const childThenAdult = {
  strands: {
    c1: { note: 'Childhood by the inlet.' },
    c2: { strand: 'new', when: 'after', than: 'A', note: 'Adults in the harbour.' },
    c3: { strand: 'B' },
    c4: { strand: 'B' },
  },
};

describe('openings that outlive a flashback', () => {
  it('settles an earlier line once, and keeps the line and opening when later chapters add nothing', async () => {
    const book = scene([
      'Maren learned knots as a child by the inlet.',
      'Maren now commands the harbour and trains sailors at the outer quay each long day.',
      'Maren walks on the outer quay with the merchants and trades.',
      'Maren rows to the island and stays there for one week.',
    ]);
    const maren = book.id('Maren');
    const line = 'Maren is a pilot from Saltmere.';
    const { ctx, profiles, openings, cards } = await build(
      book,
      childThenAdult,
      (chapter) => [
        chapter === 1
          ? { id: maren, line, nature: ['patient', 'boastful'], note: 'Maren learned knots.' }
          : chapter === 2
            ? { id: maren, line, nature: ['careful with cargo'], note: 'Maren trains the sailors.' }
            : { id: maren, note: `Maren trades in chapter ${chapter}.`, ...(chapter === 3 && { nature: ['sharp in trade', 'quick to laugh'] }) },
      ],
      ({ deeds }) => onePoint(deeds.some(({ chapter }) => chapter === 3) ? 'She drives a hard bargain.' : 'She minds her crew.', 'n1'),
      (user) => (user.includes('hard bargain') ? '{"unsupported":[{"id":1,"claim":"x"}]}' : allSupported),
    );
    const people = ctx.requests.filter(({ user }) => user.includes('People:')).map(({ user }) => user.includes('first present chapter'));
    expect(people).toEqual([false, true, false, false]);
    expect(Object.values(profiles).flatMap(({ changes }) => changes.flatMap(({ clear }) => clear ?? []))).toEqual([]);
    expect(openings.c3.dropped).toMatchObject({ 'point-unsupported': 1 });
    expect(ctx.requests.find(({ user }) => user.includes('Maren rows') && user.includes('People:'))?.user).toContain(`line: ${line}`);
    expect(cards.versions.get(maren)?.intro.at(-1)).toMatchObject({ unit: 1, text: 'She minds her crew.' });
    expect(cards.versions.get(maren)?.intro.at(-1)?.until).toBeUndefined();
  });

  it('keeps a flashback opening while the main story has shown nothing a point could rest on', async () => {
    const book = scene([
      'Maren learned knots as a child by the inlet.',
      'Tobin now commands the harbour and remembers how Maren once taught him the ropes of the trade there each long day.',
      'Tobin walks on the outer quay with the merchants and trades.',
      'Maren rows to the island and stays there for one week.',
    ]);
    const maren = book.id('Maren');
    const { profiles, cards } = await build(
      book,
      childThenAdult,
      (chapter) =>
        chapter === 1
          ? [{ id: maren, line: 'Maren is a pilot from Saltmere.', nature: ['patient', 'boastful'], note: 'Maren learned knots.' }]
          : chapter === 2
            ? [{ id: maren, line: 'Maren is a pilot from Saltmere.' }]
            : chapter === 4
              ? [{ id: maren, nature: ['restless on land'] }]
              : [],
      ({ nature }) => onePoint(nature.length === 1 ? 'Dry land never suits her.' : 'She is quick to brag.', nature.length === 1 ? 'n1' : 'n2'),
    );
    expect(profiles.c2.changes.find(({ id }) => id === maren)).not.toHaveProperty('opening');
    expect(cards.versions.get(maren)?.intro.map(({ unit, text, until }) => ({ unit, text, until }))).toEqual([
      { unit: 0, text: 'She is quick to brag.', until: undefined },
      { unit: 3, text: 'Dry land never suits her.', until: undefined },
    ]);
  });
});

describe('the evidence check', () => {
  const facts = (book: ReturnType<typeof scene>) => (chapter: number) =>
    chapter === 1 ? [{ id: book.id('Maren'), line: 'Maren is a pilot.', nature: ['patient', 'kind to strangers', 'stubborn'] }] : [];

  it.each([
    ['is cut short', '{"unsupported":["1"'],
    ['names a point that was not asked about', '{"unsupported":[{"id":2,"claim":"x"}]}'],
  ])('is asked again when the reply %s', async (_case, broken) => {
    const book = scene(['Maren waits with Tobin.', 'Maren and Tobin row.', 'Tobin and Maren rest.']);
    const once = await build(
      book,
      {},
      facts(book),
      () => onePoint('She minds her crew.', 'n1'),
      (_user, call) => (call === 1 ? broken : allSupported),
    );
    expect(once.checks()).toBe(2);
    expect(once.openings.c1.changes).toMatchObject([{ texts: { intro: 'She minds her crew.' } }]);
    const twice = await build(
      book,
      {},
      facts(book),
      () => onePoint('She minds her crew.', 'n1'),
      () => broken,
    );
    expect(twice.openings.c1).toMatchObject({ changes: [], dropped: { 'point-check-invalid-json': 1 } });
  });

  it('lets a background sentence on its own open a card but not replace a fuller opening', () => {
    const change = (unit: number, intro: string, thinOpening?: true) =>
      [{ id: 0, tier: 'full' as const, texts: { intro }, ...(thinOpening && { thinOpening }) }, unit, 'present' as const] as const;
    const empty = new Map();
    expect(applyCardChange(empty, ...change(0, 'She grew up at sea.', true)).texts.intro.text).toBe('She grew up at sea.');
    expect(applyCardChange(empty, ...change(1, 'She minds her crew.')).texts.intro.text).toBe('She minds her crew.');
    expect(applyCardChange(empty, ...change(2, 'She grew up at sea.', true)).texts.intro).toMatchObject({ text: 'She minds her crew.', from: 1 });
  });

  it('puts a spare point in the place of a rejected one and shows three at most', async () => {
    const book = scene(['Maren waits with Tobin.', 'Maren and Tobin row.', 'Tobin and Maren rest.']);
    const nature = ['patient', 'kind to strangers', 'stubborn', 'fond of maps', 'wary of storms'];
    const points = ['She minds her crew.', 'Strangers find a friend.', 'Nobody moves her.', 'Charts delight her.', 'Clouds worry her.'];
    const { openings } = await build(
      book,
      {},
      (chapter) => (chapter === 1 ? [{ id: book.id('Maren'), line: 'Maren is a pilot.', nature }] : []),
      () => JSON.stringify({ defining: null, points: points.map((text, index) => ({ text, evidence: [`n${index + 1}`] })) }),
      () => '{"unsupported":[{"id":2,"claim":"x"}]}',
    );
    expect(openings.c1.changes[0].points?.map(({ text }) => text)).toEqual([points[0], points[2], points[3]]);
  });

  it('keeps a fuller opening in the guide when the refresh has only background left', async () => {
    const book = scene(['Maren waits with Tobin.', 'Maren and Tobin row.', 'Tobin and Maren rest.']);
    const maren = book.id('Maren');
    const { openings, cards } = await build(
      book,
      {},
      (chapter) => [
        {
          id: maren,
          ...(chapter === 1 && { line: 'Maren is a pilot.', identity: ['wrecked the Heron on purpose'], nature: ['patient', 'stubborn'] }),
          ...(chapter === 2 && { nature: ['kind to strangers', 'fond of maps', 'wary of storms'] }),
        },
      ],
      ({ nature, deeds }) =>
        JSON.stringify({
          defining: { text: 'She once wrecked the Heron.', evidence: deeds.map(({ id }) => id) },
          points: [{ text: nature.length > 2 ? 'She hums at dawn.' : 'She minds her crew.', evidence: ['n1'] }],
        }),
      (user) => {
        const hums = (JSON.parse(user) as { id: number; point: string }[]).filter(({ point }) => point.includes('hums'));
        return JSON.stringify({ unsupported: hums.map(({ id }) => ({ id, claim: 'x' })) });
      },
    );
    expect(openings.c2.changes).toMatchObject([{ texts: { intro: 'She once wrecked the Heron.' }, thinOpening: true }]);
    expect(cards.versions.get(maren)?.intro.map(({ text }) => text)).toEqual(['She once wrecked the Heron. She minds her crew.']);
  });
});

it('counts an identity fact once towards a first opening', () => {
  const card = applyCardChange(
    new Map(),
    {
      id: 0,
      tier: 'full',
      texts: { line: 'Maren is a pilot.' },
      note: 'Maren waits.',
      add: [{ field: 'identity', text: 'Raised in exile', era: 'present' }],
    },
    0,
    'present',
  );
  const ask = () =>
    portraitRequest({ id: 0, name: 'Maren', kind: 'character', tier: 'full' }, card, false, undefined, false, () => ({
      unit: 0,
      deeds: portraitDeeds(card, [], [], 0),
      others: [],
      scenes: () => [],
    }));
  expect(ask()).toBeUndefined();
  card.lists.nature = [{ text: 'patient', from: 0, era: 'present' }];
  expect(ask()).toBeDefined();
});

it('keeps two events apart when all they share is the thing they happened to', () => {
  const add = (held: string, text: string) => {
    const card = applyCardChange(
      new Map(),
      { id: 0, tier: 'full', appeared: true, texts: { line: 'Unit is a guard.' }, add: [{ field: 'identity', text: held, era: 'present' }] },
      0,
      'present',
    );
    const row = { id: 0, name: 'Unit', kind: 'character' as const, tier: 'full' as const };
    return guardCards([row], [{ id: 0, identity: [text] }], new Map([[0, card]]), 'present', { visible: [], later: [] }, new Set(), {})[0].add;
  };
  const accident = 'Killed fifty-seven miners when its governor module malfunctioned';
  expect(add('Hacked its own governor module', accident)).toMatchObject([{ text: accident }]);
  expect(add('Hacked its own governor module', 'Has hacked its governor module')).toBeUndefined();
});

it('shows evidence on a later disguise as on anyone else, so its absence gives nothing away', async () => {
  const cast = ['Nella Reed', 'Maren Vale'];
  const verdict: GuiseVerdict = { names: ['nella reed'], type: 'persona', of: ['maren vale'], from: 4 };
  const book = scene(
    [
      'Nella Reed opened a shop with Maren Vale.',
      'Nella Reed met Maren Vale.',
      'Nella Reed told Maren Vale.',
      'Maren Vale was Nella Reed.',
      'Nella Reed sat with Maren Vale.',
    ],
    [verdict],
    cast,
    { c4p1: [['Maren Vale', ['Nella Reed']]] },
  );
  const { ctx } = await build(
    book,
    { guises: { book: { verdicts: [verdict] } } },
    () => cast.map((name) => ({ id: book.id(name), line: `${name} is a harbour pilot.`, nature: ['patient', 'kind to strangers', 'stubborn'] })),
    () => onePoint('She minds her crew.', 'n1'),
  );
  const sections = book.text.chapters.map(({ s, start, end }) => ({ s, title: null, chars: end - start, start, end, words: 1, h: 'h' }));
  const raw = book.text.chapters.map(({ s, start }) => ({
    index: s,
    text: ' '.repeat(start) + book.text.passages.find((item) => item.s === s)!.text,
  }));
  const pipeline = createPlusStoryGuidePipeline({ read: () => Promise.resolve({ key: 'synthetic', sections, book: { sections: raw } }) } as never, {
    cards: false,
  });
  const payload = await pipeline.assemble({
    ...ctx,
    subject: { ...ctx.subject, key: 'synthetic', text: { language: 'en', sections } },
    coverage: 1,
    format: 1,
  } as never);
  const first = payload.entities.map(
    ({ name, card }) => [name, card?.sections.find(({ id }) => id === 'intro')?.versions?.[0].points?.length] as const,
  );
  expect(Object.fromEntries(first)).toEqual({ 'Nella Reed': 1, 'Maren Vale': 1 });
});

it('keeps an opening when only a later chapter changes, and asks again when its own facts or language do', () => {
  const book = scene(['Maren waits.', 'Maren rows.', 'Maren rests.']);
  const unit = (index: number, nature: string): CardUnitResult => ({
    unit: index,
    era: 'present',
    changes: [{ id: 0, tier: 'full', appeared: true, opening: true, add: [{ field: 'nature', text: nature, era: 'present' }] }],
    events: [],
    raw: [],
    dropped: {},
  });
  const print = (profiles: Record<string, CardUnitResult>, language = 'en') => {
    const subject = { text: { sections: [], words: 1, language } as unknown as StoryGuideSubject['text'] };
    const ctx: FakeStepContext = fakeStepContext({ ...book.results, profiles }, () => '{}', subject);
    return peopleCardStep().openings.fingerprint(ctx, { id: 'c2' });
  };
  const facts = { c1: unit(0, 'patient'), c2: unit(1, 'blunt'), c3: unit(2, 'tired') };
  expect(print({ ...facts, c3: unit(2, 'rested') })).toBe(print(facts));
  expect(print({ ...facts, c2: { ...facts.c2, raw: [['another reply']] } })).toBe(print(facts));
  expect(print({ ...facts, c1: unit(0, 'hasty') })).not.toBe(print(facts));
  expect(print(facts, 'es')).not.toBe(print(facts));
  expect(plusOpeningsStep(peopleCardStep()).dependsOn).not.toContain('profiles');
});
