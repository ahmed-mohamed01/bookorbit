import { namedLater } from '../../story-guides/pipeline/lines-step';
import { locateName } from '../../story-guides/pipeline/name-text';
import { storyLexicon } from '../../story-guides/pipeline/story-lexicon';
import type { StoryGuideSubject } from '../../story-guides/pipeline/story-guide-subject';
import { fakeStepContext, syntheticNames, syntheticText, type SyntheticEntry } from '../../story-guides/pipeline/step-context.testing';
import type { StoryReviewGroup } from '../../story-guides/pipeline/story-guide.types';
import type { StoryTextSource } from '../../story-guides/pipeline/text-step';
import { cardBookIndex } from './card/card-step';
import { dropOtherSubjects } from './card/other-subject';
import type { CardUnitResult } from './card/card-state';
import { createPlusStoryGuidePipeline } from './create-plus-pipeline';
import {
  applyNarration,
  narrationIndex,
  narratorVotes,
  rawNarration,
  resolveNarration,
  type NarratorNames,
  type NarratorVerdict,
} from './narrator-ledger';
import { AiOutsideHours } from '../../ai-jobs/ai-job-runner.service';
import { narratedView, narratorStep } from './narrator-step';
import { placePassageTies } from './passage-read';
import { mergePlusNames, splitMisreadNarrator } from './plus-merge';
import { applyPlusReview } from './plus-review';

const known: NarratorVerdict = { knownFromStart: true, discovery: false, selfName: 'Cinderwake', otherNames: ['Warden'] };
const discovery: NarratorVerdict = { knownFromStart: false, discovery: true, selfName: null, otherNames: ['Orriven'] };
const anthony: NarratorVerdict = {
  knownFromStart: false,
  discovery: false,
  selfName: 'Anthony',
  selfNameShared: true,
  otherNames: ['Eldest', 'Paragon'],
};

function book(
  chapters: string[][],
  entries: Record<string, SyntheticEntry[]>,
  narrator: Record<string, string>,
  groups: StoryReviewGroup[] = [],
  selfNames: Record<string, string> = {},
) {
  const text = syntheticText(chapters);
  text.key = 'key';
  for (const chapter of text.chapters) {
    chapter.lines = text.passages.filter(({ s }) => s === chapter.s).map(({ start, text }) => ({ at: start, text }));
  }
  const sections = text.chapters.map(({ s, start, end }) => ({ s, title: null, chars: end - start, start, end, words: 10, h: 'hash' }));
  const read = vi.fn<StoryTextSource['read']>().mockResolvedValue({
    key: 'key',
    sections,
    book: {
      sections: text.chapters.map(({ s, start }) => ({
        index: s,
        text: ' '.repeat(start) + chapters[s].join(''),
      })),
    },
  });
  const names: Map<string, NarratorNames> = syntheticNames(text, entries, narrator);
  for (const [passage, name] of Object.entries(selfNames)) names.get(passage)!.narratorSelfName = name;
  const merge = mergePlusNames(text.passages, names);
  const review = applyPlusReview(groups, merge, text);
  const results: Record<string, Record<string, unknown>> = {
    text: { book: text },
    names: Object.fromEntries(names),
    merge: { book: merge },
    review: { cast: review },
  };
  const subject = { text: { sections, words: 10 * sections.length, language: 'en' } as StoryGuideSubject['text'] };
  const pipeline = createPlusStoryGuidePipeline({ read });
  const step = (id: string) => pipeline.steps.find((step) => step.id === id)!;
  const context = (answer?: Parameters<typeof fakeStepContext>[1]) => fakeStepContext(results, answer, subject);
  return { text, names, merge, review, pipeline, step, context, results, read };
}

function selfNamed(opening = 'I crossed the Ravelwater quay. I tightened my coat.') {
  return book(
    [
      [opening],
      ['I answered to Warden when they called me. I worked near Ravelwater.'],
      ['I called myself Cinderwake in secret. I told nobody.'],
      ['I watched Northgate Warden leave. I signed Warden and kept my name Cinderwake secret.'],
    ],
    {
      c1p1: [['Ravelwater', [], 'place', 'A river and its harbour where Warden keeps watch.']],
      c2p1: [['Warden'], ['Ravelwater', [], 'place', 'Harbour with a busy quay.']],
      c3p1: [['Cinderwake']],
      c4p1: [['Northgate Warden'], ['Warden', ['Cinderwake']]],
    },
    { c2p1: 'Warden', c3p1: 'Cinderwake' },
    [{ ids: [1, 2], from: 3, modelFrom: 3 }],
  );
}

async function decide(fixture: ReturnType<typeof book>, verdict: NarratorVerdict | string) {
  const ctx = fixture.context(() => (typeof verdict === 'string' ? verdict : JSON.stringify(verdict)));
  const step = fixture.step('pov-naming');
  expect(step.units(ctx)).toEqual([{ id: 'book' }]);
  fixture.results['pov-naming'] = { book: await step.run(ctx, { id: 'book' }) };
  fixture.results.identity = { book: await fixture.step('identity').run(ctx, { id: 'book' }) };
  return ctx;
}

function voices(names: string[], groups: StoryReviewGroup[] = []) {
  const chapters = names.map((name) => [`I answered to ${name}. I took my lantern.`]);
  const entries = Object.fromEntries(names.map((name, i) => [`c${i + 1}p1`, [[name]] as SyntheticEntry[]]));
  const narrators = Object.fromEntries(names.map((name, i) => [`c${i + 1}p1`, name]));
  return book(chapters, entries, narrators, groups);
}

const splitNarrator = () => voices(['Rook', 'Rook', 'Tavin', 'Tavin', 'Rook', 'Tavin', 'Tavin']);

it('leaves the narrator undecided for the next allowed hours instead of storing no answer', async () => {
  const fixture = splitNarrator();
  const ctx = fixture.context(() => {
    throw new AiOutsideHours();
  });
  await expect(fixture.step('pov-naming').run(ctx, { id: 'book' })).rejects.toBeInstanceOf(AiOutsideHours);
});

it('asks once which split narrator names are one person and joins them at the opening', async () => {
  const fixture = splitNarrator();
  expect(fixture.review.cast).toHaveLength(2);
  const ctx = await decide(fixture, '{"same":[["Rook","Tavin"]]}');
  expect(ctx.requests).toHaveLength(1);
  expect(ctx.requests[0].system).not.toContain('selfName');
  expect(JSON.parse(ctx.requests[0].user)).toEqual({
    names: [
      { name: 'Tavin', readings: 4, excerpts: ['I answered to Tavin.', 'I answered to Tavin.', 'I answered to Tavin.'] },
      { name: 'Rook', readings: 3, excerpts: ['I answered to Rook.', 'I answered to Rook.', 'I answered to Rook.'] },
    ],
  });
  const view = narratedView()(ctx);
  expect(view.results('review').get('cast')).toMatchObject({
    cast: [{ id: 0, members: [0, 1] }],
    joins: [{ member: 1, into: 0, reveal: false, at: { passage: 'c1p1', offset: 0 } }],
    narration: { decisions: Array.from({ length: 7 }, () => expect.objectContaining({ entity: 0 })) },
  });
  const ledger = ctx.results('identity').get('book') as ReturnType<typeof resolveNarration>;
  expect(ledger.identity?.title).toBe('Rook');
});

it.each(['{"same":[]}', '{"same":[["Rook"]]}', '{"identity":"same"}', '{}', ''])(
  'preserves rival readings when the split answer is %j',
  async (answer) => {
    const fixture = splitNarrator();
    const ctx = await decide(fixture, answer);
    expect(ctx.requests).toHaveLength(1);
    expect(ctx.results('identity').get('book')).toEqual(resolveNarration(fixture.text, fixture.merge, fixture.review, undefined, 'en'));
  },
);

it('joins only the group the answer names and keeps the other narrator separate', async () => {
  const fixture = voices(['Rook', 'Tavin', 'Vossa', 'Rook', 'Tavin', 'Vossa', 'Rook', 'Tavin', 'Vossa']);
  const ctx = await decide(fixture, '{"same":[["Rook","Tavin"]]}');
  expect(narratedView()(ctx).results('review').get('cast')).toMatchObject({
    cast: [
      { name: 'Rook', members: [0, 1] },
      { name: 'Vossa', members: [2] },
    ],
    narration: { decisions: [0, 0, 2, 0, 0, 2, 0, 0, 2].map((entity) => expect.objectContaining({ entity })) },
  });
});

it('caps the split question at four heads and keeps an unassessed speaker separate', async () => {
  const speakers = ['Rook', 'Tavin', 'Vossa', 'Merith', 'Belven'];
  const fixture = voices([...speakers, ...speakers, ...speakers]);
  const ctx = await decide(fixture, JSON.stringify({ same: [speakers] }));
  expect(JSON.parse(ctx.requests[0].user).names.map(({ name }: { name: string }) => name)).toEqual(speakers.slice(0, 4));
  expect(narratedView()(ctx).results('review').get('cast')).toMatchObject({
    cast: [
      { name: 'Rook', members: [0, 1, 2, 3] },
      { name: 'Belven', members: [4] },
    ],
  });
});

it('leaves a narrator of two interlude chapters out of the question and out of the main identity', () => {
  const fixture = voices(['Rook', 'Rook', 'Tolly', 'Rook', 'Tolly', 'Rook']);
  expect(fixture.step('pov-naming').units(fixture.context())).toEqual([]);
  const ledger = resolveNarration(fixture.text, fixture.merge, fixture.review, undefined, 'en');
  expect(ledger.identity).toMatchObject({ head: 0, title: 'Rook', members: [0] });
  expect(ledger.decisions.map(({ entity }) => entity)).toEqual([0, 0, 1, 0, 1, 0]);
});

it('titles the narrator with the most-read name already known at the naming', () => {
  const fixture = book(
    [
      ['I was Senior to the colony, though the elders called me Eldest. I took my lantern.'],
      ['I answered to Eldest. I took my lantern.'],
      ['I answered to Eldest. I held my gate.'],
      ['I answered to Eldest. I tied my boat.'],
    ],
    {
      c1p1: [['Senior', ['Eldest']]],
      c2p1: [['Eldest']],
      c3p1: [['Eldest']],
      c4p1: [['Eldest']],
    },
    { c1p1: 'Senior', c2p1: 'Eldest', c3p1: 'Eldest', c4p1: 'Eldest' },
  );
  const ledger = resolveNarration(fixture.text, fixture.merge, fixture.review, undefined, 'en');
  expect(ledger.identity).toMatchObject({ title: 'Eldest' });
});

it('does not ask about split first-person readings in a predominantly third-person book', () => {
  const fixture = book(
    [['I answered to Rook. I took my lantern.', 'I am Tavin. I tied my boat.', ...Array<string>(3).fill('The vessel pulled out of the harbour.')]],
    { c1p1: [['Rook']], c1p2: [['Tavin']] },
    { c1p1: 'Rook', c1p2: 'Tavin' },
  );
  expect(fixture.step('pov-naming').units(fixture.context())).toEqual([]);
});

function sharedNarrator() {
  return book(
    [
      ['I heard Mara call for Anthony near the gate. I kept my pace.'],
      ['I called myself Anthony. I waited for Mara by my gate.'],
      ['I answered to Eldest and Paragon. I turned toward Mara and my colony.'],
    ],
    {
      c1p1: [['Mara'], ['Anthony']],
      c2p1: [['Anthony'], ['Mara']],
      c3p1: [['Eldest', ['Paragon']], ['Mara']],
    },
    { c2p1: 'Anthony', c3p1: 'Eldest' },
    [{ ids: [1, 2], from: 2, modelFrom: 2 }],
  );
}

function rivalNarrator({ secondReading = false, plainEntry = true } = {}) {
  return book(
    [
      ['I waited for the gate to open, and I held my lantern.'],
      ['I signed Anthony, and I closed my book.'],
      ['I was called Anthony, and I waved my hand.'],
      ['I answered to Anthony, and I took my lantern.'],
      ['I wrote Anthony on my map, and I folded it.', 'I heard Victor call me Eldest, and I turned my head.'],
      ['I signed Victor, and I put away my pen.'],
      ['Victor closed the gate.'],
    ],
    {
      c2p1: [['Anthony']],
      c3p1: [['Anthony']],
      c4p1: [['Anthony']],
      c5p1: [['Anthony']],
      c5p2: [['Victor', ['Eldest'], 'character', 'The narrator']],
      ...(secondReading && { c6p1: [['Victor']] }),
      ...(plainEntry && { c7p1: [['Victor']] }),
    },
    { c2p1: 'Anthony', c3p1: 'Anthony', c4p1: 'Anthony', c5p1: 'Anthony', c5p2: 'Victor', ...(secondReading && { c6p1: 'Victor' }) },
  );
}

it('clears the misread narrator and separates the grounded names before merge', () => {
  const { text, names, merge, review, step, context, results } = rivalNarrator();
  const passage = 'c5p2';
  const misread = names.get(passage)!;
  const [original] = misread.entries;
  expect(merge.rawNarration!.passages.find((reading) => reading.passage === passage)).toEqual({ passage, chapter: 5, firstPerson: true });
  expect(merge.rawNarration!.candidates.map(({ name }) => name)).toEqual(['Anthony']);
  expect(splitMisreadNarrator(misread)).toMatchObject({
    narrator: null,
    entries: ['Victor', 'Eldest'].map((name) => ({ name, kind: 'character', what: '', aliases: [], at: { [name]: original.at[name] } })),
  });
  expect(misread.narrator).toBe('Victor');
  const { anthony, victor, eldest } = merge.placement[passage];
  const narrator = merge.placement.c5p1.anthony;
  expect(anthony).toBeUndefined();
  expect(victor).not.toBe(eldest);
  expect(victor).toBe(merge.placement.c7p1.victor);
  expect(merge.entities[victor].narrated).toBeUndefined();
  expect(review.cast.find(({ id }) => id === victor)?.members).toEqual([victor]);
  expect(merge.entities[eldest].names).toEqual([{ key: 'eldest', text: 'Eldest', at: original.at.Eldest }]);
  expect(narratorVotes(merge.rawNarration!, merge, review).single).toBe(narrator);
  expect(step('pov-naming').units(context())).toEqual([{ id: 'book' }]);
  const ledger = resolveNarration(text, merge, review, undefined);
  expect(ledger.decisions).toContainEqual(expect.objectContaining({ passage, reason: 'run-fill', entity: narrator }));
  results.identity = { book: ledger };
  expect(placePassageTies(narratedView()(context())).get(passage)?.narrator).toBe('Anthony');
});

it('requires 80 percent of named first-person readings before correcting a rival', () => {
  const { text, names, merge, review } = rivalNarrator({ secondReading: true });
  expect(merge.rawNarration).toEqual(rawNarration(text.passages, names, storyLexicon('en')));
  expect(merge.placement.c5p2.eldest).toBe(merge.placement.c5p2.victor);
  expect(narratorVotes(merge.rawNarration!, merge, review).single).toBeUndefined();
  const control = rivalNarrator().merge;
  expect(control.placement.c5p2.eldest).not.toBe(control.placement.c5p2.victor);
});

it('keeps a one-off narrator who never appears as a plain entry', () => {
  const { text, names, merge } = rivalNarrator({ plainEntry: false });
  expect(merge.rawNarration).toEqual(rawNarration(text.passages, names, storyLexicon('en')));
  expect(merge.placement.c5p2.eldest).toBe(merge.placement.c5p2.victor);
  expect(merge.entities[merge.placement.c5p2.victor].narrated).toBe(1);
  const control = rivalNarrator().merge;
  expect(control.placement.c5p2.eldest).not.toBe(control.placement.c5p2.victor);
});

function joinedNarrator(readings: string[], privatePassage?: string) {
  const narrator = Object.fromEntries(readings.map((name, index) => [`c${index + 2}p1`, name]));
  return book(
    [['I waited by the gate. I held my coat.'], ...readings.map((name) => [`I answered to ${name}. I turned toward my gate.`])],
    Object.fromEntries(Object.entries(narrator).map(([passage, name]) => [passage, [[name]]])),
    narrator,
    [{ ids: [0, 1], from: 2, modelFrom: 2 }],
    privatePassage ? { [privatePassage]: 'Anthony' } : undefined,
  );
}

it.each(['passage', 'verdict'] as const)('uses the dominant narrator name when the %s flags it as a self-name', (source) => {
  const { text, merge, review } = joinedNarrator(['Anthony', 'Eldest', 'Anthony', 'Anthony', 'Anthony'], source === 'passage' ? 'c6p1' : undefined);
  const verdict = { ...anthony, selfName: source === 'verdict' ? 'Anthony' : null, selfNameShared: false };
  const { anthony: head } = merge.placement.c2p1;
  const { eldest } = merge.placement.c3p1;
  expect(merge.rawNarration?.candidates[0].privateAt?.passage).toBe(source === 'passage' ? 'c6p1' : undefined);
  const ledger = resolveNarration(text, merge, review, verdict);
  expect(ledger.identity).toMatchObject({ head, title: 'Anthony', naming: { passage: 'c2p1' } });
  expect(ledger.selfNames).toBeUndefined();
  const effective = applyNarration(merge, review, ledger, text);
  const cast = effective.review.cast.find(({ id }) => id === head)!;
  expect(cast.members).toContain(eldest);
  expect(cast.members.flatMap((id) => effective.merge.entities[id].names.map(({ text }) => text))).toEqual(['Anthony', 'Eldest']);
});

it('keeps a dominant self-name private when another name opens a discovery plot', () => {
  const { text, merge, review } = joinedNarrator(['Eldest', 'Anthony', 'Anthony', 'Anthony', 'Anthony', 'Anthony'], 'c3p1');
  const { eldest } = merge.placement.c2p1;
  const ledger = resolveNarration(text, merge, review, { ...anthony, knownFromStart: false, discovery: true, selfName: null, selfNameShared: false });
  expect(ledger.identity).toMatchObject({ head: eldest, title: 'Eldest' });
  expect(ledger.selfNames).toEqual([expect.objectContaining({ entity: eldest, name: 'Anthony', at: expect.objectContaining({ passage: 'c3p1' }) })]);
});

it('keeps the dated self-name below the dominance threshold', () => {
  const { text, merge, review } = joinedNarrator(['Anthony', 'Eldest', 'Anthony', 'Eldest', 'Anthony'], 'c6p1');
  const { eldest } = merge.placement.c3p1;
  const verdict = { ...anthony, discovery: true, selfNameShared: false };
  expect(resolveNarration(text, merge, review, verdict)).toMatchObject({
    identity: { head: eldest, title: 'Eldest' },
    selfNames: [{ entity: eldest, name: 'Anthony', at: { passage: 'c6p1' } }],
    discovery: true,
  });
  expect(resolveNarration(text, merge, review, { ...verdict, selfNameShared: true }).selfNames?.[0]).toMatchObject({ shared: true });

  const control = joinedNarrator(['Anthony', 'Eldest', 'Anthony', 'Anthony', 'Anthony'], 'c6p1');
  expect(resolveNarration(control.text, control.merge, control.review, verdict).selfNames).toBeUndefined();
});

it('uses shared Anthony as the dated narrator title and waits for Eldest to be revealed before combining the names', async () => {
  const fixture = sharedNarrator();
  const context = await decide(fixture, anthony);
  expect(context.requests[0].system).toContain('Others may also use it.');
  expect(context.requests[0].system).toContain('"selfNameShared":false');
  const ledger = fixture.results.identity.book as ReturnType<typeof resolveNarration>;
  expect(ledger.identity).toMatchObject({ head: 2, title: 'Eldest' });
  expect(ledger.selfNames).toEqual([{ entity: 2, name: 'Anthony', at: expect.objectContaining({ passage: 'c2p1' }), shared: true }]);
  const { merge, review } = applyNarration(fixture.merge, fixture.review, ledger, fixture.text);
  const index = narrationIndex(fixture.text, merge, review);
  expect(index.title(2)).toBe('Eldest');
  expect(index.selfName(2, 0)).toBeUndefined();
  expect(index.selfName(2, 1)).toBe('Anthony');

  const line = 'Mara calls for Anthony near the gate.';
  const people = fixture.context(() => JSON.stringify({ people: [{ id: 0, line }] }));
  const early = await fixture.step('profiles').run(people, { id: 'c1' });
  expect(early.changes).toContainEqual(expect.objectContaining({ id: 0, texts: { line } }));
  const laterLine = 'Anthony, whom the colony calls Eldest, waits by the gate.';
  const later = fixture.context(() => JSON.stringify({ people: [{ id: 2, line: laterLine }] }));
  expect(await fixture.step('profiles').run(later, { id: 'c2' })).toMatchObject({ dropped: { 'other-subject': 1 } });
  const revealed = (await fixture.step('profiles').run(later, { id: 'c3' })) as CardUnitResult;
  expect(revealed.changes).toContainEqual(expect.objectContaining({ id: 2, texts: { line: laterLine } }));
  const payload = await fixture.pipeline.assemble({ ...fixture.context(), coverage: 1, format: 1 });
  expect(payload.entities).toContainEqual(expect.objectContaining({ key: 'eldest', name: 'Anthony' }));
});

it('gates an unshared self-name on other cards and defaults a missing shared flag to false', async () => {
  const fixture = sharedNarrator();
  await decide(fixture, { ...anthony, selfNameShared: undefined });
  expect(fixture.results['pov-naming'].book).toMatchObject({ selfName: 'Anthony', selfNameShared: false });
  const line = 'Mara calls for Anthony near the gate.';
  const people = fixture.context(() => JSON.stringify({ people: [{ id: 0, line }] }));
  const early = await fixture.step('profiles').run(people, { id: 'c1' });
  expect(early.dropped).toMatchObject({ 'names-later-entity': 1 });
});

it('anchors the self-name to the identity head when its first mention has no local vote', async () => {
  const fixture = sharedNarrator();
  const candidate = fixture.merge.rawNarration!.candidates.find(({ name }) => name === 'Anthony')!;
  candidate.at = { passage: 'c1p1', ...locateName(fixture.text.passages[0].text, 'Anthony')! };
  await decide(fixture, anthony);
  expect(fixture.results.identity.book).toMatchObject({
    identity: { head: 2 },
    selfNames: [{ entity: 2, name: 'Anthony', at: { passage: 'c1p1' }, shared: true }],
  });
});

it.each([
  ['Anthony', 'Anthony'],
  ['Anth', 'Anthony'],
  ['Anthony', 'Anth'],
  ['Harry', 'Harry Dresden'],
  ['Harry Dresden', 'Captain Dresden'],
])('rejects self-name %s when the other name is %s', async (selfName, otherName) => {
  const aliases = selfName === otherName ? [] : [otherName];
  const fixture = book(
    [['I waited by the gate. I held my coat.'], [`I am ${selfName}. I heard them say ${otherName} from my window.`]],
    { c2p1: [[selfName, aliases]] },
    { c2p1: selfName },
  );
  await decide(fixture, { ...anthony, selfName, otherNames: [otherName, otherName] });
  expect(fixture.results['pov-naming'].book).toMatchObject({ selfName: null, selfNameShared: false, otherNames: aliases });
});

it.each([false, true])('keeps a twist narrator join at the original reveal (discovery: %s)', (discovery) => {
  const fixture = book(
    [
      ['I was called Kid by the crew. I mopped my deck.'],
      ['I heard the cook speak of Aren, the lost prince. I kept my mop.'],
      ['I listened as they cursed Aren. I held my tongue.'],
      ['I saw the seal and knew the truth. I was Aren, and Kid was only my mask.'],
      ['I was hailed as Aren by my court. I wore my crown.'],
      ['I ruled as Aren for my years. I kept my word.'],
    ],
    { c1p1: [['Kid']], c2p1: [['Aren']], c3p1: [['Aren']], c4p1: [['Aren'], ['Kid']], c5p1: [['Aren']], c6p1: [['Aren']] },
    { c1p1: 'Kid', c4p1: 'Aren', c5p1: 'Aren', c6p1: 'Aren' },
    [{ ids: [0, 1], from: 3, modelFrom: 3 }],
  );
  const { text, merge, review } = fixture;
  const verdict = { knownFromStart: false, discovery, selfName: null, otherNames: ['Kid', 'Aren'] };
  const ledger = resolveNarration(text, merge, review, verdict);
  const [priorJoin] = review.joins;
  expect(merge.entities[priorJoin.into].name).toBe('Aren');
  expect(priorJoin).toMatchObject({ at: { passage: 'c4p1' }, reveal: true });
  const effective = applyNarration(merge, review, ledger, text);
  expect(effective.review.joins).toEqual([{ ...priorJoin, member: priorJoin.into, into: priorJoin.member }]);
});

it('only exempts later narrator names from the guard when their joins are visible', () => {
  const { text, merge, review } = book(
    [
      ['I was called Kid by the crew. I mopped my deck.'],
      ['I saw the seal. I was Aren, and Kid was only my mask.'],
      ['I ruled as Aren for my years.'],
    ],
    { c1p1: [['Kid']], c2p1: [['Aren'], ['Kid']], c3p1: [['Aren']] },
    { c1p1: 'Kid', c2p1: 'Aren', c3p1: 'Aren' },
    [{ ids: [0, 1], from: 1, modelFrom: 1 }],
  );
  for (const knownFromStart of [false, true]) {
    const verdict = { knownFromStart, discovery: false, selfName: null, otherNames: ['Kid', 'Aren'] };
    const ledger = resolveNarration(text, merge, review, verdict);
    const effective = applyNarration(merge, review, ledger, text);
    const index = narrationIndex(text, effective.merge, effective.review);
    expect(namedLater('Aren mops the deck.', index.names(0))).toEqual(knownFromStart ? [] : ['Aren']);
    expect(namedLater('Aren holds the seal.', index.names(1))).toEqual([]);
  }
});

it('unifies public and private narrator names from the opening and keeps the unrelated short-name match separate', async () => {
  const fixture = selfNamed();
  expect(fixture.merge.variants).toContainEqual([1, 3]);
  expect(fixture.review.joins).toContainEqual(expect.objectContaining({ member: 2, at: expect.objectContaining({ passage: 'c4p1' }) }));
  expect(fixture.review.cast.find(({ id }) => id === 3)?.members).toEqual([3]);
  const decision = await decide(fixture, known);
  expect(decision.requests).toHaveLength(1);
  expect(JSON.parse(decision.requests[0].user)).toMatchObject({
    opening: expect.stringContaining('I crossed the Ravelwater quay.'),
    names: [
      { name: 'Warden', sentence: 'I answered to Warden when they called me.' },
      { name: 'Cinderwake', sentence: 'I called myself Cinderwake in secret.' },
    ],
  });
  const ledger = resolveNarration(fixture.text, fixture.merge, fixture.review, known);
  expect(ledger.decisions.map(({ entity, reason }) => [entity, reason])).toEqual([
    [1, 'known-from-start'],
    [1, 'named-here'],
    [1, 'named-here'],
    [1, 'forward-fill'],
  ]);
  const effective = applyNarration(fixture.merge, fixture.review, ledger, fixture.text);
  expect(effective.review.joins).toContainEqual(
    expect.objectContaining({
      member: 2,
      into: 1,
      reveal: false,
      at: expect.objectContaining({ passage: 'c1p1' }),
    }),
  );
  const index = cardBookIndex(fixture.text, effective.merge, effective.review);
  expect(index.named[0]).toEqual(new Set([0, 1]));
  expect(index.tiers[1]).toBe('full');
  const lexicon = storyLexicon('en');
  expect(namedLater('Warden crossed the quay.', index.narration.names(0, lexicon))).toEqual([]);
  expect(namedLater('Cinderwake crossed the quay.', index.narration.names(0, lexicon))).toEqual(['Cinderwake']);

  const row = { id: 1, name: 'Warden', kind: 'character', tier: 'full' } as const;
  const person = (id: number) => index.kinds[id] === 'character';
  const dropped = {};
  const aliasLine = { id: 1, line: 'Cinderwake keeps watch.' };
  expect(dropOtherSubjects([aliasLine], [row], effective.merge, person, (id) => index.route(id, 2), dropped)).toEqual([aliasLine]);
  expect(dropped).toEqual({});

  const people = fixture.context(() => JSON.stringify({ people: [{ id: 1, line: 'Warden keeps watch at Ravelwater.' }] }));
  const opening = (await fixture.step('profiles').run(people, { id: 'c1' })) as CardUnitResult;
  expect(opening.changes).toContainEqual(expect.objectContaining({ id: 1, appeared: true, texts: { line: 'Warden keeps watch at Ravelwater.' } }));
  expect(people.requests[0].user).not.toContain('Cinderwake');
  fixture.results.profiles = { c1: opening };
  const privateName = fixture.context(() =>
    JSON.stringify({ people: [{ id: 1, line: 'Cinderwake, whom others call Warden, keeps watch at Ravelwater.' }] }),
  );
  fixture.results.profiles.c3 = await fixture.step('profiles').run(privateName, { id: 'c3' });
  expect(privateName.requests[0].user).toContain('narrator self-name');
  expect(fixture.results.profiles.c3).toMatchObject({ changes: [{ id: 1, texts: { line: expect.stringContaining('whom others call Warden') } }] });

  const build = fixture.context();
  const payload = await fixture.pipeline.assemble({ ...build, coverage: 1, format: 1 });
  expect(fixture.read).toHaveBeenCalledTimes(1);
  expect(payload.entities.map(({ name }) => name)).toEqual(['Cinderwake', 'Ravelwater', 'Northgate Warden']);
  expect(payload.entities[0]).toMatchObject({
    key: 'warden',
    name: 'Cinderwake',
    names: expect.arrayContaining([expect.objectContaining({ text: 'Warden', at: expect.objectContaining({ s: 0 }) })]),
    passageCount: 4,
    joins: [expect.objectContaining({ at: expect.objectContaining({ s: 0 }), names: [] })],
    lines: [
      expect.objectContaining({ through: { s: 0, end: true }, text: 'Warden keeps watch at Ravelwater.' }),
      expect.objectContaining({ through: { s: 2, end: true }, text: expect.stringContaining('whom others call Warden') }),
    ],
  });
  const entity = payload.entities[0];
  expect([entity, ...entity.joins].flatMap(({ names }) => names.filter(({ text }) => text === 'Cinderwake'))).toEqual([
    { text: 'Cinderwake', at: expect.objectContaining({ s: 2 }) },
  ]);
});

it('anchors the earliest self-name at its reveal and preserves the public key and its references', async () => {
  const fixture = selfNamed('I reached Ravelwater as the cinderwake faded. I kept walking.');
  const ledger = resolveNarration(fixture.text, fixture.merge, fixture.review, known);
  const early = locateName(fixture.text.passages[0].text, 'cinderwake')!;
  const narrator = fixture.merge.entities[ledger.identity!.head];
  narrator.names.push({ key: 'cinderwake', text: 'Cinderwake', at: { passage: 'c1p1', ...early } });
  const last = locateName(fixture.text.passages[3].text, 'Northgate')!;
  const later = { entity: narrator.id, name: 'Northgate', at: { passage: 'c4p1', ...last } };
  fixture.results.identity = { book: { ...ledger, selfNames: undefined } };
  const assemble = () => fixture.pipeline.assemble({ ...fixture.context(), coverage: 1, format: 1 });
  const baseline = await assemble();
  fixture.results.identity.book = { ...ledger, selfNames: [later, ...ledger.selfNames!] };
  const payload = await assemble();
  const entity = payload.entities.find(({ key }) => key === 'warden')!;
  expect(entity).toBeDefined();
  expect(entity.name).toBe('Cinderwake');
  const spellings = [entity, ...entity.joins].flatMap(({ names }) => names);
  expect(spellings.filter(({ text }) => text === 'Cinderwake')).toEqual([
    { text: 'Cinderwake', at: expect.objectContaining({ s: 2, o: fixture.text.passages[2].start + ledger.selfNames![0].at.offset }) },
  ]);
  expect(spellings).toContainEqual({ text: 'Northgate', at: expect.objectContaining({ s: 3 }) });
  const baselineNarrator = baseline.entities.find(({ key }) => key === entity.key)!;
  expect(entity.names.filter(({ text }) => text === 'Warden')).toEqual(baselineNarrator.names.filter(({ text }) => text === 'Warden'));
  expect(entity.names.some(({ text }) => text === 'Warden')).toBe(true);
  expect(payload.links).toEqual(baseline.links);
  expect(payload.ties).toEqual(baseline.ties);
  expect(payload.chronicle?.entities.warden).toEqual(baseline.chronicle?.entities.warden);
  expect(payload.chronicle?.entities.warden?.timeline.length).toBeGreaterThan(0);
});

it('keeps an amnesiac stand-in until the grounded naming line and exempts only that row from the narration guard', async () => {
  const fixture = book(
    [
      ['I woke by the Serebridge ferry. I could not remember my name.'],
      ['I checked my pockets. I found a key.'],
      ['I heard Orriven across the room. I found my papers. My name is Orriven.'],
    ],
    {
      c1p1: [['Serebridge', [], 'place', 'A ferry landing beside the river.']],
      c3p1: [['Orriven']],
    },
    { c3p1: 'Orriven' },
  );
  const namingPassage = fixture.text.passages[2];
  fixture.names.get(namingPassage.id)!.narratorAt = { passage: namingPassage.id, offset: namingPassage.text.lastIndexOf('Orriven'), text: 'Orriven' };
  fixture.merge.rawNarration = rawNarration(fixture.text.passages, fixture.names, storyLexicon('en'));
  await decide(fixture, discovery);
  const ledger = resolveNarration(fixture.text, fixture.merge, fixture.review, discovery);
  expect(ledger.decisions.map(({ entity, reason }) => [entity, reason])).toEqual([
    [2, 'stand-in'],
    [2, 'stand-in'],
    [1, 'named-here'],
  ]);
  expect(ledger.identity?.naming.offset).toBe(namingPassage.text.lastIndexOf('Orriven'));
  const opening = fixture.context(() => JSON.stringify({ people: [{ id: 2, line: 'The narrator wakes at the ferry landing.' }] }));
  const first = await fixture.step('profiles').run(opening, { id: 'c1' });
  expect(first).toMatchObject({ changes: [{ id: 2, appeared: true, texts: { line: 'The narrator wakes at the ferry landing.' } }], dropped: {} });
  expect(opening.requests[0].user).toContain("'I' is the narrator, who is not named yet.");
  fixture.results.profiles = { c1: first };
  fixture.results.profiles.c2 = await fixture.step('profiles').run(
    fixture.context(() => '{"people":[]}'),
    { id: 'c2' },
  );
  const naming = fixture.context(() => '{"people":[{"id":1,"line":"Orriven finds the narrator at the ferry landing."}]}');
  fixture.results.profiles.c3 = await fixture.step('profiles').run(naming, { id: 'c3' });
  expect(fixture.results.profiles.c3).toMatchObject({ dropped: { narrator: expect.any(Number) } });
  const payload = await fixture.pipeline.assemble({ ...fixture.context(), coverage: 1, format: 1 });
  const entity = payload.entities.find(({ name }) => name === 'Orriven')!;
  expect(entity.names.map(({ at }) => [at.s, 'o' in at ? at.o : null])).toEqual([
    [2, namingPassage.start + namingPassage.text.lastIndexOf('Orriven')],
  ]);
  expect(entity.joins).toHaveLength(1);
  expect(entity.joins[0]).toMatchObject({
    name: 'Narrator',
    narratorStandIn: true,
    at: { s: 2, o: namingPassage.start + namingPassage.text.lastIndexOf('Orriven') },
    names: [expect.objectContaining({ text: 'Narrator', at: expect.objectContaining({ s: 0 }) })],
    lines: [expect.objectContaining({ text: 'The narrator wakes at the ferry landing.' })],
    card: expect.objectContaining({ narratorStandIn: true }),
  });
});

it('uses only run fill for a third-person frame with embedded tales and for alternating narrators', async () => {
  const fixture = book(
    [
      [
        'Veyr unrolled the chart. He turned to the council.',
        'I served on this ship, and I remember my cabin.',
        'I was called Kelvara. I knew my way around the shoals.',
        'Veyr stopped reading. He folded the chart.',
        'I saw the red moon. I fled to my camp.',
        'I was called Torveth. I did not return to my camp.',
      ],
      ['I waited by the salt gate. I lifted my eyes.'],
      ['I was Torveth. I held my gate.', 'I watched until dawn. I heard my bells.'],
      ['I walked toward my home. I had a long way to go.', 'I am Kelvara. I know my road.'],
    ],
    {
      c1p3: [['Kelvara']],
      c1p6: [['Torveth']],
      c3p1: [['Torveth']],
      c4p2: [['Kelvara']],
    },
    { c1p3: 'Kelvara', c1p6: 'Torveth', c3p1: 'Torveth', c4p2: 'Kelvara' },
  );
  const ctx = await decide(fixture, '{"same":[]}');
  expect(ctx.requests).toHaveLength(1);
  const ledger = ctx.results('identity').get('book') as ReturnType<typeof resolveNarration>;
  expect(ledger.identity).toBeUndefined();
  expect(ledger.decisions.map(({ entity }) => entity)).toEqual([undefined, 0, 0, undefined, 1, 1, undefined, 1, 1, 0, 0]);
  const { merge, review } = applyNarration(fixture.merge, fixture.review, ledger, fixture.text);
  const index = narrationIndex(fixture.text, merge, review);
  expect(index.chapter(1)).toBe("Passage 2 to 3: 'I' is Kelvara. Passage 5 to 6: 'I' is Torveth.");
  expect(index.chapter(2)).toBe('');
  expect(index.chapter(3)).toBe("In this chapter, 'I' is Torveth.");
});

it('keeps named passages but leaves unnamed passages in a rival run unassigned', () => {
  const fixture = book(
    [['I am Yalven. I waited for my turn.', 'I kept watch. I read my book.', 'I am Ivoren. I heard the bells from my tower.']],
    { c1p1: [['Yalven']], c1p3: [['Ivoren']] },
    { c1p1: 'Yalven', c1p3: 'Ivoren' },
  );
  expect(resolveNarration(fixture.text, fixture.merge, fixture.review, undefined).decisions.map(({ reason }) => reason)).toEqual([
    'named-here',
    'rival',
    'named-here',
  ]);
});

it.each([
  ['third person', 'Yalven kept watch. They heard the bells.', {} as Record<string, string>],
  ['named in the opening', 'I was Yalven. I heard the bells from my tower.', { c1p1: 'Yalven' }],
])('schedules zero narrator calls for %s', (_label, prose, narrators) => {
  const fixture = book([[prose]], { c1p1: [['Yalven']] }, narrators);
  const context = fixture.context();
  expect(fixture.merge.rawNarration?.passages[0].firstPerson).toBe(_label === 'named in the opening');
  expect(narratorStep().units(context)).toEqual([]);
  expect(context.requests).toEqual([]);
});

it('uses the narrator self-name as the row title from the reveal', async () => {
  const fixture = selfNamed();
  await decide(fixture, known);
  for (const unit of ['c3', 'c4']) {
    const people = fixture.context(() => '{"people":[]}');
    await fixture.step('profiles').run(people, { id: unit });
    const user = people.requests[0].user;
    expect(user).toContain('] Cinderwake');
    expect(user).toContain('also: Warden');
    expect(user).toContain('narrator self-name');
  }
});

it('drops an identity line that still opens with the public name after the reveal', async () => {
  const fixture = selfNamed();
  await decide(fixture, known);
  const people = fixture.context(() => '{"people":[{"id":1,"line":"Warden, privately Cinderwake, is a harbour guard."}]}');
  const result = await fixture.step('profiles').run(people, { id: 'c3' });
  expect(people.requests[0].system).toContain('start the identity line with the self-name');
  expect(people.requests[0].system).toContain('say who uses the public name');
  expect(people.requests[0].system).not.toContain('Never start the identity line with the private self-name');
  expect(JSON.stringify(result.changes)).not.toContain('Warden, privately Cinderwake');
  expect(result.dropped).toMatchObject({ 'self-name-first': 1 });
});

it('lets a near-identical line through when it adds the self-name, and keeps an honorific inside the line', async () => {
  const fixture = selfNamed();
  await decide(fixture, known);
  const line = 'Warden is a harbour guard on contract to Dr. Halden at Ravelwater.';
  const opening = fixture.context(() => JSON.stringify({ people: [{ id: 1, line }] }));
  fixture.results.profiles = { c1: await fixture.step('profiles').run(opening, { id: 'c1' }) };
  expect(fixture.results.profiles.c1).toMatchObject({ changes: [{ id: 1, texts: { line } }] });
  for (const unit of ['c2', 'c3']) fixture.results.profiles[unit] = await fixture.step('profiles').run(opening, { id: unit });
  const named = 'Cinderwake, whom others call Warden, is a harbour guard on contract to Dr. Halden at Ravelwater.';
  const privateName = fixture.context(() => JSON.stringify({ people: [{ id: 1, line: named }] }));
  fixture.results.profiles.c4 = await fixture.step('profiles').run(privateName, { id: 'c4' });
  expect(fixture.results.profiles.c4).toMatchObject({ changes: [{ id: 1, texts: { line: named } }] });
});

it('keeps the public row before the reveal and rejects the self-name even when the word appears in the prose', async () => {
  const fixture = selfNamed('I crossed the Ravelwater quay. I tightened my coat like a cinderwake.');
  await decide(fixture, known);
  const line = 'Warden, who privately calls itself Cinderwake, is a harbour guard at Ravelwater.';
  const people = fixture.context(() => JSON.stringify({ people: [{ id: 1, line }] }));
  const result = await fixture.step('profiles').run(people, { id: 'c1' });
  expect(people.requests[0].user).toContain('] Warden');
  expect(people.requests[0].user).not.toContain('] Cinderwake');
  expect(result.dropped).toMatchObject({ 'names-later-entity': 1 });
  expect(JSON.stringify(result.changes)).not.toContain('Cinderwake');
});

it('gives a line room for the private self-name clause', async () => {
  const fixture = selfNamed();
  await decide(fixture, known);
  const long = (lead: string) => `${lead} a harbour guard ${'and watcher '.repeat(9)}at Ravelwater.`;
  const base = long('Warden is');
  const people = fixture.context(() => JSON.stringify({ people: [{ id: 1, line: base }] }));
  fixture.results.profiles = { c1: await fixture.step('profiles').run(people, { id: 'c1' }) };
  const named = long('Cinderwake, whom the harbour guards call Warden, is');
  const privateName = fixture.context(() => JSON.stringify({ people: [{ id: 1, line: named }] }));
  fixture.results.profiles.c3 = await fixture.step('profiles').run(privateName, { id: 'c3' });
  expect(fixture.results.profiles.c3).toMatchObject({ changes: [{ id: 1, texts: { line: named } }] });
  const revised = long('Cinderwake, whom the harbour guards call Warden, remains');
  const revision = fixture.context(() => JSON.stringify({ people: [{ id: 1, line: revised }] }));
  const later = await fixture.step('profiles').run(revision, { id: 'c4' });
  expect(later).not.toMatchObject({ dropped: { 'too-long': expect.any(Number) } });
});

it('drops an unattested name but keeps the naming decision', async () => {
  const fixture = selfNamed();
  const context = await decide(fixture, JSON.stringify({ ...known, otherNames: ['Unattested'] }));
  expect(context.requests).toHaveLength(1);
  expect(fixture.results['pov-naming'].book).toMatchObject({ knownFromStart: true, otherNames: [] });
  expect(fixture.results.identity.book.decisions[0]).toMatchObject({ passage: 'c1p1', reason: 'known-from-start' });
});

it('retries an unreadable naming answer once, then treats the naming as unknown', async () => {
  const fixture = selfNamed();
  const context = await decide(fixture, 'not json');
  expect(context.requests).toHaveLength(2);
  expect(fixture.results['pov-naming']).toEqual({ book: null });
  expect(fixture.results.identity.book).toMatchObject({
    decisions: [{ passage: 'c1p1', reason: 'none' }, expect.any(Object), expect.any(Object), expect.any(Object)],
  });
});

it('passes narrator attribution and accepts the early world name in people, world, strands and summaries', async () => {
  const fixture = selfNamed();
  await decide(fixture, known);
  const line = "In this chapter, 'I' is Warden.";
  const people = fixture.context(() => '{"people":[{"id":1,"line":"Warden keeps watch."}]}');
  await fixture.step('profiles').run(people, { id: 'c1' });
  expect(people.requests[0].user).toContain(line);
  expect(people.requests[0].system).toContain('pronouns the book uses for them');

  const world = fixture.context(() => '{"cards":[{"id":0,"line":"A river and harbour where Warden keeps watch."}]}');
  const worldStep = fixture.step('cards');
  expect(worldStep.units(world)).toContainEqual({ id: 'c1' });
  expect(await worldStep.run(world, { id: 'c1' })).toMatchObject({
    changes: [{ id: 0, texts: { line: 'A river and harbour where Warden keeps watch.' } }],
  });
  expect(world.requests[0].user).toContain(line);

  const strands = fixture.context(() => '{"note":"Warden guards a quay.","label":"Watch duty"}');
  await fixture.step('strands').run(strands, { id: 'c1' });
  expect(strands.requests[0].user).toContain("In this chapter, 'I' is Warden.");

  const summaries = fixture.context(() => '{"summary":"Warden crosses the quay and tightens their coat."}');
  expect(await fixture.step('summaries').run(summaries, { id: 'c1' })).toMatchObject({
    text: 'Warden crosses the quay and tightens their coat.',
    dropped: null,
    rewritten: false,
  });
  expect(summaries.requests[0].user).toContain(line);
});

it('keeps the narrator note in summaries of a book that is not in English', async () => {
  const fixture = selfNamed();
  await decide(fixture, known);
  const ctx = fixture.context(() => '{"summary":"Warden cruza el muelle."}');
  const spanish = { ...ctx, subject: { ...ctx.subject, text: { ...ctx.subject.text, language: 'es' } } };
  await fixture.step('summaries').run(spanish, { id: 'c1' });
  expect(ctx.requests[0].system).toContain('Write the summary in Spanish');
  expect(ctx.requests[0].system).toContain('The passage notes authorize the specified names');
  expect(ctx.requests[0].user).toContain("In this chapter, 'I' is Warden.");
});

it('grounds the attachment date and private name from the existing passage read', async () => {
  const prose = 'I heard the word Yalven. I told them my name was Yalven. I secretly called myself Fogspindle.';
  const fixture = book([[prose]], {}, {});
  const quote = 'I told them my name was Yalven.';
  const ctx = fixture.context(() =>
    JSON.stringify({
      narrator: 'Yalven',
      narratorQuote: quote,
      narratorSelfName: 'Fogspindle',
      entries: [{ name: 'Yalven', aliases: ['Fogspindle'], kind: 'character', what: 'A ferry keeper.' }],
      relations: [],
    }),
  );
  expect(await fixture.step('names').run(ctx, { id: 'c1p1' })).toMatchObject({
    narrator: 'Yalven',
    narratorSelfName: 'Fogspindle',
    narratorAt: { passage: 'c1p1', offset: prose.indexOf(quote) + locateName(quote, 'Yalven')!.offset },
  });
});
