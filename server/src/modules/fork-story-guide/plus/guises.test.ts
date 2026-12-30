import { AiUnitSkipped } from '../../ai-jobs/ai-feature';
import { AiError } from '../../ai-jobs/ai-jobs.ports';
import { changedSteps } from '../../story-guides/story-guide.feature';
import { compareAnchors } from '../../story-guides/fixes/apply-fixes';
import { fakeStepContext, syntheticNames, syntheticText, type SyntheticEntry } from '../../story-guides/pipeline/step-context.testing';
import type { StoryGuideSubject } from '../../story-guides/pipeline/story-guide-subject';
import type { StoryTextSource } from '../../story-guides/pipeline/text-step';
import { renderCardDescription } from './bench/card-description';
import { replayCardPayload } from './bench/card-replay';
import { cardFocus } from './card/bench-focus';
import { applyCardChange, guardCards, replayCards, type CardRow, type CardUnitResult } from './card/card-state';
import { cardBookIndex } from './card/card-step';
import { peopleCardStep } from './card/people-step';
import { PERSONA_PORTRAIT_SYSTEM, PORTRAIT_SYSTEM, portraitRequest } from './card/portrait';
import { portraitDeeds } from './card/portrait-evidence';
import { createPlusStoryGuidePipeline, expandPlusVersionPrefix } from './create-plus-pipeline';
import { guiseCandidates, guisesStep, guiseVerdicts, type GuiseVerdict } from './guises';
import { mergePlusNames, plusMergeStep } from './plus-merge';
import { applyPlusReview } from './plus-review';
import { strandTimeline } from './strands';

const known = { visible: [], later: [{ text: 'Ivara', pattern: /\bIvara\b/gu }] };
const wearer: CardRow = { id: 0, name: 'Maren Vale', tier: 'full', kind: 'character' };
const identity = { id: 1, name: 'Nella Reed', names: ['Nella Reed', 'Nella'] };
const persona: CardRow = {
  ...identity,
  tier: 'full',
  kind: 'character',
  guise: { type: 'persona', starts: true, revealed: true, of: [{ id: 0, name: wearer.name, names: [wearer.name, 'Maren'] }] },
};
const verdict: GuiseVerdict = { names: ['nella reed', 'nella'], type: 'persona', of: ['maren vale'], from: 4 };

function scene(chapters: string[][], entries: Record<string, SyntheticEntry[]>, parts?: Record<number, number[]>) {
  const text = syntheticText(chapters, parts);
  const names = syntheticNames(text, entries);
  const raw = new Map<number, string>();
  for (const chapter of text.chapters) {
    const local = text.passages.filter(({ s }) => s === chapter.s);
    chapter.lines = local.map(({ start, text }) => ({ at: start, text }));
    raw.set(chapter.s, ' '.repeat(chapter.start) + local.map(({ text }) => text).join(''));
  }
  const sections = text.chapters.map(({ s, start, end }) => ({ s, title: null, chars: end - start, start, end, words: 1, h: 'hash' }));
  const read = vi.fn<StoryTextSource['read']>().mockResolvedValue({
    key: text.key,
    sections,
    book: { sections: [...raw].map(([index, text]) => ({ index, text })) },
  });
  const subject = { key: text.key, text: { language: 'en', sections } as StoryGuideSubject['text'] };
  const results = { text: { book: text }, names: Object.fromEntries(names) };
  return { text, names, results, subject, read, raw };
}

it('finds connected name families, related standalone entries, and only accepts grounded verdicts', async () => {
  const { text, names, results } = scene([['Maren Vale, Vale, Nella Reed and Nella greeted Vesa Reed.'], ['Nella Reed and Vesa Reed took tea.']], {
    c1p1: [
      ['Maren Vale', ['Vale', 'Nella Reed', 'Nella'], 'character', 'A disguise with a new trade'],
      ['Vesa Reed', [], 'idea', 'A fabricated relation'],
    ],
    c2p1: [
      ['Nella Reed', ['Nella'], 'character', 'A merchant'],
      ['Vesa Reed', [], 'idea', 'A fabricated relation'],
    ],
  });
  const candidates = guiseCandidates(mergePlusNames(text.passages, names), text.passages, names);
  const family = candidates.find(({ wearer }) => wearer?.name === 'Maren Vale')!;
  expect(family.names.map(({ key }) => key).sort()).toEqual(['nella', 'nella reed']);
  expect(family).toMatchObject({ first: 1, firstCoEntry: 1, coEntries: 1, alone: 1, notes: ['A disguise with a new trade', 'A merchant'] });
  expect(family.snippets).toHaveLength(1);
  expect(candidates).toContainEqual(
    expect.objectContaining({ names: expect.arrayContaining([expect.objectContaining({ key: 'vesa reed' })]), coEntries: 0 }),
  );
  const n = 1 + candidates.indexOf(family);
  const invented = 1 + candidates.findIndex(({ names }) => names.some(({ key }) => key === 'vesa reed'));
  const step = guisesStep();
  const answer = (of: string) =>
    JSON.stringify({
      items: [
        { n, type: 'persona', of, from: 0 },
        { n: invented, type: 'invented', of: 'Nella Reed', from: 2 },
        { n: 999, type: 'role', from: 1 },
      ],
    });
  const ctx = fakeStepContext(results, () => answer('Vale'));
  expect(step.units(ctx)).toEqual([{ id: 'book' }]);
  expect(guiseVerdicts(new Map([['book', await step.run(ctx, { id: 'book' })]]))).toEqual([
    { ...verdict, names: family.names.map(({ key }) => key), from: 1 },
    { names: ['vesa reed'], type: 'invented', of: ['nella reed'], from: 2 },
  ]);
  expect(ctx.requests[0]).toMatchObject({ maxOutputTokens: 1500, effort: 'minimal' });
  const wrong = fakeStepContext(results, () => answer('Vesa Reed'));
  expect(guiseVerdicts(new Map([['book', await step.run(wrong, { id: 'book' })]]))).toEqual([]);
  const failed = fakeStepContext(results, () => new AiUnitSkipped('refused'));
  await expect(step.run(failed, { id: 'book' })).rejects.toMatchObject({ reason: 'refused' });
  const down = new AiError('provider-down', 'Provider unavailable');
  await expect(
    step.run(
      fakeStepContext(results, () => down),
      { id: 'book' },
    ),
  ).rejects.toBe(down);
  const badRequest = new AiError('bad-request', 'Invalid request');
  await expect(
    step.run(
      fakeStepContext(results, () => badRequest),
      { id: 'book' },
    ),
  ).rejects.toMatchObject({ reason: 'invalid-json' });
  expect(step.units(fakeStepContext({ ...results, text: { book: { ...text, mode: 'nonfiction' } } }))).toEqual([]);
  expect(step.units(fakeStepContext({ ...results, names: {} }))).toEqual([]);
});

it('keeps layered names as one persona and dates roles separately', async () => {
  const { text, names, results, read, subject } = scene(
    [['Maren Vale uses Nella Reed and Olen Flint in her dealings. She plays Liora Bird in a play.']],
    { c1p1: [['Maren Vale', ['Nella Reed', 'Olen Flint', 'Liora Bird']]] },
  );
  const step = guisesStep();
  const ctx = fakeStepContext(results, (request) => {
    const items = JSON.parse(request.user) as { n: number; names: string[] }[];
    return JSON.stringify({
      items: items.map(({ n, names }) =>
        names.includes('Liora Bird') ? { n, type: 'role', of: 'Maren Vale', from: 1 } : { n, type: 'persona', of: 'Maren Vale', from: 1, with: 7 },
      ),
    });
  });
  const saved = await step.run(ctx, { id: 'book' });
  const verdicts = guiseVerdicts(new Map([['book', saved]]));
  expect(verdicts.find(({ type }) => type === 'persona')?.names.sort()).toEqual(['nella reed', 'olen flint']);
  const merge = mergePlusNames(text.passages, names, undefined, false, verdicts);
  expect(merge.entities).toHaveLength(3);
  const review = applyPlusReview([], merge, text);
  const pipeline = createPlusStoryGuidePipeline({ read }, { cards: false });
  const assemble = fakeStepContext({ ...results, merge: { book: merge }, review: { cast: review } }, undefined, subject);
  const payload = await pipeline.assemble({ ...assemble, coverage: 1, format: 1 });
  const role = payload.entities.find(({ key }) => key === 'liora-bird')!;
  expect(role.guise?.type).toBe('role');
  expect(payload.ties.map(({ type }) => type).sort()).toEqual(['guise_of', 'part_in']);
  expect(renderCardDescription(role, role.card, [], () => true, [], payload.entities)).toBe('Role\nPlayed by Maren Vale');
});

it('appends new personas, moves all placements and hashes name-key verdicts', async () => {
  const { text, names, results } = scene(
    [['Maren Vale works alongside Esmi.'], ['Maren Vale uses Nella Reed to meet Esmi.'], ['Maren Vale acts as Nella Reed again.']],
    {
      c1p1: [['Maren Vale'], ['Esmi']],
      c2p1: [['Maren Vale', ['Nella Reed'], 'character', 'Her own plans'], ['Esmi']],
      c3p1: [['Maren Vale', ['Nella Reed']]],
    },
  );
  const before = mergePlusNames(text.passages, names);
  const step = plusMergeStep();
  const ctx = fakeStepContext({ ...results, guises: { book: { verdicts: [verdict] } } });
  const after = await step.run(ctx);
  expect(step.fingerprint(ctx)).not.toEqual(step.fingerprint(fakeStepContext(results)));
  expect(after.entities.slice(0, before.entities.length).map(({ id, name, passages }) => ({ id, name, passages }))).toEqual(
    before.entities.map(({ id, name, passages }) => ({ id, name, passages })),
  );
  const p = after.entities.at(-1)!;
  expect(p).toMatchObject({ id: before.entities.length, name: 'Nella Reed', what: [], passages: ['c2p1', 'c3p1'] });
  expect(after.entities[0].names.map(({ key }) => key)).not.toContain('nella reed');
  expect(after.placement.c2p1).toMatchObject({ 'maren vale': 0, 'nella reed': p.id, esmi: 1 });
  expect(applyPlusReview([], after, text).guiseLinks).toMatchObject([{ guise: p.id, of: 0, chapter: 2 }]);
});

it('partitions review groups and deterministically joins the stray name to the persona', () => {
  const { text, names } = scene([['Nella watched.'], ['Nella Reed opened a shop.'], ['Maren Vale met Esmi.'], ['Maren Vale was Nella Reed.']], {
    c1p1: [['Nella']],
    c2p1: [['Nella Reed']],
    c3p1: [['Maren Vale'], ['Esmi']],
    c4p1: [['Maren Vale', ['Nella Reed']]],
  });
  const baseline = mergePlusNames(text.passages, names);
  expect(guiseCandidates(baseline, text.passages, names)).toContainEqual(
    expect.objectContaining({
      wearer: expect.objectContaining({ name: 'Maren Vale' }),
      first: 2,
      firstCoEntry: 4,
      coEntries: 1,
      alone: 1,
    }),
  );
  const merge = mergePlusNames(text.passages, names, undefined, false, [{ ...verdict, names: ['nella reed'] }]);
  const p = merge.entities.find(({ name }) => name === 'Nella Reed')!.id;
  const stray = merge.entities.find(({ name }) => name === 'Nella')!.id;
  const m = merge.entities.find(({ name }) => name === 'Maren Vale')!.id;
  for (const groups of [[], [{ ids: [m, stray, p], from: 4, modelFrom: 4 }]]) {
    const review = applyPlusReview(groups, merge, text);
    expect(review.joins).toMatchObject([{ member: stray, into: p, reveal: false }]);
    expect(review.cast.find(({ id }) => id === m)?.members).toEqual([m]);
    expect(review.guiseLinks).toMatchObject([{ guise: p, of: m, chapter: 4 }]);
  }
});

it('keeps a hidden identity neutral for three units, then exposes the fields, tie and focus-paired events', async () => {
  const { text, names, results, subject, read, raw } = scene(
    [
      ['Nella Reed opened a shop with Maren Vale.'],
      ['Nella Reed met Maren Vale.'],
      ['Nella Reed told Maren Vale about Vesa Reed.'],
      ['Maren Vale was Nella Reed. Vesa Reed was fictional.'],
      ['Nella Reed inherited the orchard.'],
    ],
    {
      c1p1: [['Nella Reed'], ['Maren Vale']],
      c2p1: [['Nella Reed'], ['Maren Vale']],
      c3p1: [['Nella Reed'], ['Maren Vale'], ['Vesa Reed']],
      c4p1: [['Maren Vale', ['Nella Reed']], ['Vesa Reed']],
      c5p1: [['Nella Reed', []]],
    },
  );
  const verdicts: GuiseVerdict[] = [verdict, { names: ['vesa reed'], type: 'invented', of: ['nella reed'], from: 4 }];
  const merge = mergePlusNames(text.passages, names, undefined, false, verdicts);
  const review = applyPlusReview([], merge, text);
  const earlyInvented = mergePlusNames(text.passages, names, undefined, false, [verdict, { ...verdicts[1], from: 3 }]);
  expect(applyPlusReview([], earlyInvented, text).guiseLinks?.map(({ chapter }) => chapter)).toEqual([4, 4]);
  const p = merge.entities.find(({ name }) => name === 'Nella Reed')!.id;
  const m = merge.entities.find(({ name }) => name === 'Maren Vale')!.id;
  const v = merge.entities.find(({ name }) => name === 'Vesa Reed')!.id;
  const focus = ['maren-vale'];
  const index = cardBookIndex(text, merge, review);
  const selection = cardFocus(focus)(merge, review, index)!;
  expect(selection.ids.map(([id]) => id)).toEqual([p, m, v].sort((a, b) => a - b));
  expect(cardFocus(['nella reed'])(merge, review, index)?.people(m, 0)).toBe(true);
  const data = {
    ...results,
    merge: { book: merge },
    review: { cast: review },
    guises: { book: { verdicts } },
    profiles: {} as Record<string, CardUnitResult>,
    openings: {} as Record<string, CardUnitResult>,
  };
  const ctx = fakeStepContext(
    data,
    (request) => {
      if (request.system === PERSONA_PORTRAIT_SYSTEM)
        return '{"summary":"Dressed with care, she appears prosperous. She plays the part with quiet assurance."}';
      if (request.user.includes('revealed now'))
        return JSON.stringify({
          people: [
            { id: m, nature: ['genteel with clients'] },
            {
              id: p,
              line: 'Nella Reed is the identity Maren Vale uses to buy a charter.',
              part: 'A merchant seeking a charter.',
              story: ['Vesa Reed financed the shop'],
              nature: ['genteel with clients'],
              lately: 'Waiting for a client.',
            },
          ],
          events: [{ text: 'Maren Vale revealed her identity as Nella Reed.', who: [m, p, v], weight: 3 }],
        });
      if (request.user.includes('inherited the orchard'))
        return JSON.stringify({
          people: [],
          events: [{ text: 'Nella Reed inherited the orchard.', who: [p], weight: 3 }],
        });
      return JSON.stringify({
        people: [
          { id: p, line: 'Nella Reed sells imported cloth.', nature: ['patient with newcomers'], lately: 'At the shop.' },
          { id: m, line: 'Maren Vale is a pilot.' },
        ],
      });
    },
    subject,
  );
  const step = peopleCardStep(focus);
  for (const { id } of index.units) data.profiles[id] = await step.run(ctx, { id });
  for (const { id } of step.openings.units(ctx)) data.openings[id] = (await step.openings.run(ctx, { id })) as CardUnitResult;
  expect(ctx.requests.find(({ user }) => user.includes('opened a shop'))?.user).not.toContain('identity of');
  expect(ctx.requests.find(({ user }) => user.includes('revealed now'))?.user).toContain(`identities: [${p}] Nella Reed`);
  expect(data.profiles.c4.dropped).toMatchObject({ 'persona-trait': 1, era: 1 });
  expect(data.profiles.c4.events[0].who).toEqual([m, p]);
  expect(ctx.requests.some(({ system }) => system === PERSONA_PORTRAIT_SYSTEM)).toBe(true);

  const pipeline = createPlusStoryGuidePipeline({ read }, { cards: false, benchFocus: focus });
  const payload = await pipeline.assemble({ ...ctx, coverage: 1, format: 1 });
  const scope = (s: number) => (anchor: Parameters<typeof compareAnchors>[0]) => compareAnchors(anchor, { s, end: true }) <= 0;
  const find = (key: string) => payload.entities.find((entry) => entry.key === key)!;
  const render = (key: string, s: number) => renderCardDescription(find(key), find(key).card, payload.events!, scope(s), [], payload.entities);
  const nela = find('nella-reed');
  expect(nela.guise).toMatchObject({ type: 'persona', from: { s: 3 }, of: [{ key: 'maren-vale' }] });
  expect(payload.ties.filter(({ at }) => scope(2)(at))).toEqual([]);
  expect(payload.ties).toContainEqual(expect.objectContaining({ a: 'nella-reed', b: 'maren-vale', type: 'guise_of' }));
  expect(render('nella-reed', 2)).toContain('Personality: patient with newcomers');
  expect(render('nella-reed', 2)).not.toMatch(/Manner|Cover story|As this identity|Maren Vale/);
  expect(render('maren-vale', 2)).not.toContain('Nella');
  expect(render('nella-reed', 3)).toMatch(/Manner:.*patient with newcomers/);
  expect(render('nella-reed', 3)).toContain('As this identity: A merchant seeking a charter.');
  expect(render('nella-reed', 3)).toContain('Vesa Reed financed the shop');
  expect(render('nella-reed', 3)).not.toContain('Now');
  expect(render('maren-vale', 4)).toContain('Personas: Nella Reed');
  expect(render('maren-vale', 4)).toContain('As Nella Reed\n- Nella Reed inherited the orchard.');
  expect(find('maren-vale').profiles?.at(-1)?.text).toContain('Personas: Nella Reed.');
  expect(render('vesa-reed', 2)).not.toContain('Invented');
  expect(render('vesa-reed', 3)).toContain('Part of the cover story of Nella Reed');
  expect(find('vesa-reed').guise?.from).toEqual({ s: 3, end: true });
  const stored = Object.entries(data).flatMap(([step, units]) => Object.entries(units).map(([unit, result]) => ({ step, unit, result })));
  expect(await replayCardPayload(stored, payload, raw)).toEqual(payload);
  expect(await replayCardPayload(stored, payload, raw, true)).toEqual(payload);
});

it('keeps the old line on a failed identity rewrite and strips suffixes after trimming, joining and replay', () => {
  const cards = replayCards([]).cards;
  applyCardChange(
    cards,
    {
      id: 1,
      tier: 'full',
      appeared: true,
      texts: { line: 'Nella tends a shop.' },
      add: [{ field: 'nature', text: 'patient with customers (earlier)', era: 'present' }],
    },
    0,
    'present',
  );
  expect(cards.get(1)?.lists.nature[0].text).toBe('patient with customers');
  const dropped = {};
  const changes = guardCards(
    [persona, { ...wearer, identities: [identity] }],
    [
      {
        id: 1,
        line: 'A quiet merchant.',
        looks: ['wears a finely stitched travelling cloak (earlier), with a very large number of decorative buttons'],
      },
      { id: 0, nature: ['patient with customers'] },
    ],
    cards,
    'present',
    known,
    new Set(),
    dropped,
  );
  expect(dropped).toMatchObject({ 'persona-line': 1, 'persona-trait': 1 });
  expect(changes[0].texts?.line).toBeUndefined();
  expect(changes[0].add?.[0].text).toBe('wears a finely stitched travelling cloak');
  const [merged] = guardCards([{ ...wearer, joined: [{ id: 1, name: 'Nella' }] }], [], cards, 'present', known, new Set(), {});
  expect(merged.add?.[0].text).toBe('patient with customers');
});

it('dates labels at chapter end, guards stage phrases and renders each earlier strand in story order', async () => {
  const { text, names, results, subject, read } = scene(
    [
      [`Maren Vale lives at the quay. ${'Later life. '.repeat(60).trimEnd()}`],
      ['Maren Vale studies.', 'Maren Vale repairs a sail.'],
      ['Maren Vale learned knots.'],
      ['Ivara arrives.'],
    ],
    { c1p1: [['Maren Vale']], c2p1: [['Maren Vale']], c2p2: [['Maren Vale']], c3p1: [['Maren Vale']], c4p1: [['Ivara']] },
    { 2: [1, 1] },
  );
  const merge = mergePlusNames(text.passages, names);
  const strands = {
    c1: { note: 'Adult life at the quay.', label: 'Ivara and Maren' },
    c2: { strand: 'new', when: 'before', than: 'A', note: 'Apprentice years.', label: 'Apprentice years on the northern coast in winter' },
    c3: { strand: 'new', when: 'before', than: 'B', note: 'A child inland.', label: 'Childhood inland' },
  };
  const review = applyPlusReview([], merge, text);
  const seed = { ...results, merge: { book: merge }, review: { cast: review }, strands };
  const timeline = strandTimeline()(fakeStepContext(seed))!;
  expect(timeline.strands.map(({ label }) => label)).toEqual(['Childhood inland', 'Apprentice years on the', undefined]);
  const dropped = {};
  expect(guardCards([wearer], [{ id: 0, then: 'Ivara and Maren' }], new Map(), 'earlier', known, new Set(), dropped)[0].then).toBeUndefined();
  expect(guardCards([wearer], [{ id: 0, then: 'As a child' }], new Map(), 'present', known, new Set(), dropped)[0].then).toBeUndefined();
  expect(dropped).toMatchObject({ 'names-later-entity': 1, era: 1 });
  const data = { ...seed, profiles: {} as Record<string, CardUnitResult> };
  const ctx = fakeStepContext(
    data,
    (request) => {
      if (request.system === PORTRAIT_SYSTEM) return '{"defining":null,"points":[]}';
      if (request.user.includes('repairs a sail'))
        return '{"people":[{"id":0,"note":"Maren repairs the sail.","then":"As an apprentice on the northern coast then","skills":["Rigging: mends torn sails","Knots: ties anchor bends"]}]}';
      if (request.user.includes('studies')) return '{"people":[{"id":0,"nature":["studious about navigation"]}]}';
      if (request.user.includes('learned knots')) return '{"people":[{"id":0,"nature":["inventive with knots"]}]}';
      return '{"people":[{"id":0,"line":"Maren Vale is a pilot."}]}';
    },
    subject,
  );
  const step = peopleCardStep();
  for (const { id } of cardBookIndex(text, merge, review).units) data.profiles[id] = await step.run(ctx, { id });
  const pipeline = createPlusStoryGuidePipeline({ read }, { cards: false });
  const payload = await pipeline.assemble({ ...ctx, coverage: 1, format: 1 });
  expect(payload.strands?.[1]).toMatchObject({ labelFrom: { s: 1, end: true } });
  const entity = payload.entities.find(({ key }) => key === 'maren-vale')!;
  expect(entity.card?.stages).toEqual([{ strand: 'B', from: { s: 1, end: true }, text: 'As an apprentice on' }]);
  const render = (cut: Parameters<typeof compareAnchors>[0]) =>
    renderCardDescription(entity, entity.card, [], (anchor) => compareAnchors(anchor, cut) <= 0, payload.strands);
  expect(render({ s: 1, o: Number.MAX_SAFE_INTEGER, q: '' })).toContain('Personality\nEarlier\n- studious about navigation');
  const complete = render({ s: 3, end: true });
  expect(complete).toContain(
    'Personality\nChildhood inland\n- inventive with knots\nAs an apprentice on\n- studious about navigation\nAbilities\nAs an apprentice on\n- Rigging: mends torn sails\n- Knots: ties anchor bends',
  );
  const card = replayCards(
    Object.values(data.profiles),
    cardBookIndex(text, merge, review).units.map(({ through }) => timeline.chapters.get(through.chapter)!),
  ).cards.get(0)!;
  const chapters = cardBookIndex(text, merge, review).units.map(({ through }) => timeline.chapters.get(through.chapter)!);
  const deeds = portraitDeeds(card, [], [], chapters.length - 1, chapters);
  const request = portraitRequest(wearer, card, true, undefined, false, () => ({ unit: chapters.length - 1, deeds, others: [], scenes: () => [] }))!;
  expect(JSON.parse(request.user).deeds).toEqual([{ id: 'd1', chapter: 3, text: 'Maren repairs the sail.', past: true }]);
});

it('expands old and new pipeline names for update estimates', () => {
  const source = { read: vi.fn<StoryTextSource['read']>() };
  const pipeline = createPlusStoryGuidePipeline(source);
  const expanded = expandPlusVersionPrefix(pipeline.name);
  expect(pipeline.name.length).toBeLessThanOrEqual(40);
  expect(expanded.split('.')).toEqual(expect.arrayContaining(pipeline.steps.map(({ id, version }) => `${id.slice(0, 2)}${version}`)));
  const old = 'x1te4na6me4.st1.re5.li2.pr15.su1.ca11.p7';
  const changes = changedSteps(pipeline.steps, expandPlusVersionPrefix(old), pipeline.name);
  expect(changes).toContain('guises');
  expect(changes).toContain('strands');
  expect(changes).toContain('names');
  expect(changes).not.toContain('text');
  const previous = expandPlusVersionPrefix('x1te4na7gu1me5.st2.re7li2pr20su1.ca13.p9');
  expect(previous).toBe('x1.te4.na7.gu1.me5.st2.re7.li2.pr20.su1.ca13.p9');
  expect(pipeline.steps.filter(({ id, version }) => !previous.split('.').includes(`${id.slice(0, 2)}${version}`)).map(({ id }) => id)).toEqual([
    'names',
    'guises',
    'merge',
    'review',
    'pov-naming',
    'identity',
    'series',
    'keep-terms',
    'nf-links',
    'lines',
    'strands',
    'profiles',
    'summaries',
    'cards',
    'openings',
    'closing',
  ]);
  expect(changedSteps(pipeline.steps, previous, pipeline.name)).not.toContain('text');
});

it('merges bond targets across visible guises, joined names and repeated names', () => {
  const { text, names } = scene(
    [['Tobin trained with Nella Reed, Maren Vale and Sparrow.'], ['Maren Vale was Nella Reed. Sparrow was Maren Vale’s childhood name.']],
    { c1p1: [['Tobin'], ['Nella Reed'], ['Maren Vale'], ['Sparrow']], c2p1: [['Maren Vale', ['Nella Reed']], ['Sparrow']] },
  );
  const merge = mergePlusNames(text.passages, names, undefined, false, [{ ...verdict, from: 2 }]);
  const review = applyPlusReview([], merge, text);
  const id = (name: string) => merge.entities.find((entry) => entry.name === name)!.id;
  const head = review.cast.find((entry) => entry.id === id('Maren Vale'))!;
  const member = id('Sparrow');
  head.members.push(member);
  review.cast = review.cast.filter((entry) => entry.id !== member);
  review.joins.push({
    into: head.id,
    member,
    chapter: 2,
    reveal: true,
    at: merge.entities[member].names[0].at,
    endOfChapter: true,
  });
  const index = cardBookIndex(text, merge, review);
  const tobin = { ...wearer, id: id('Tobin'), name: 'Tobin' };
  const answer = [
    {
      id: tobin.id,
      bonds: ['Sparrow: childhood friend', 'Nella Reed: fellow trainee', 'Nella Reed: business partner', 'Maren Vale: old friend'],
    },
  ];
  const guard = (unit: number) => guardCards([tobin], answer, new Map(), 'present', known, new Set(), {}, index.bondKey(unit))[0];
  expect(guard(0).add?.map(({ text }) => text)).toEqual(['Sparrow: childhood friend', 'Nella Reed: business partner', 'Maren Vale: old friend']);
  expect(guard(1).add?.map(({ text }) => text)).toEqual(['Maren Vale: old friend']);
});

it('splits a cut-short guises batch once and classifies the candidates in both halves', async () => {
  const { results } = scene([['Maren Vale used Nella Reed. Tobin Gray used Vesa Flint.']], {
    c1p1: [
      ['Maren Vale', ['Nella Reed']],
      ['Tobin Gray', ['Vesa Flint']],
    ],
  });
  const ctx = fakeStepContext(results, (request, attempt) => {
    if (!attempt) return new AiError('too-long', 'The reply was cut short even with twice the output allowance');
    const candidates = JSON.parse(request.user) as { n: number; wearer: string[] }[];
    return JSON.stringify({ items: candidates.map(({ n, wearer }) => ({ n, type: 'persona', of: wearer[0], from: 1 })) });
  });
  const saved = await guisesStep().run(ctx, { id: 'book' });
  expect(ctx.requests.map(({ user }) => JSON.parse(user).length)).toEqual([2, 1, 1]);
  expect(
    guiseVerdicts(new Map([['book', saved]]))
      .flatMap(({ names }) => names)
      .sort(),
  ).toEqual(['nella reed', 'vesa flint']);
});
