import type { StoryGuideAnchor } from '@bookorbit/types';
import { compareAnchors } from '../../story-guides/fixes/apply-fixes';
import type { StoryGuideSubject } from '../../story-guides/pipeline/story-guide-subject';
import { fakeStepContext, syntheticNames, syntheticText, type SyntheticEntry } from '../../story-guides/pipeline/step-context.testing';
import type { AiStepRequest } from '../../ai-jobs/ai-feature';
import type { StoryTextSource } from '../../story-guides/pipeline/text-step';
import { renderCardDescription } from './bench/card-description';
import { guardCards, replayCards, type CardRow, type CardUnitResult } from './card/card-state';
import { createPlusStoryGuidePipeline } from './create-plus-pipeline';
import { mergePlusNames } from './plus-merge';
import { plusProfilesStep } from './plus-profiles';
import { applyPlusReview } from './plus-review';

function scene(chapters: string[][], entries: Record<string, SyntheticEntry[]>) {
  const text = syntheticText(chapters);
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

const MAREN_RETURNS = 'Maren rows out and fishes beside Tobin.';
const MAREN_MEETS = 'Maren finds Tobin at the dock and forgives him.';
const TOBIN_SINGS = 'Tobin sings to Maren to win her back.';

async function build(replies: Record<string, object>) {
  const { read, sections, results } = scene(
    [
      ['Maren rowed out.', 'Tobin and Maren fished.', 'Tobin slept.'],
      ['Maren met Tobin.', 'Tobin sang to Maren.'],
    ],
    {
      c1p1: [['Maren']],
      c1p2: [['Tobin'], ['Maren']],
      c1p3: [['Tobin']],
      c2p1: [['Maren'], ['Tobin']],
      c2p2: [['Tobin'], ['Maren']],
    },
  );
  const subject = { text: { sections, words: 12, language: 'en' } as StoryGuideSubject['text'] };
  const profiles: Record<string, CardUnitResult> = {};
  const requests: AiStepRequest[] = [];
  for (const unit of ['c1', 'c2']) {
    const ctx = fakeStepContext({ ...results, profiles }, () => JSON.stringify({ events: [], ...replies[unit] }), subject);
    profiles[unit] = (await plusProfilesStep().run(ctx, { id: unit })) as CardUnitResult;
    requests.push(...ctx.requests);
  }
  const ctx = fakeStepContext({ ...results, profiles }, undefined, subject);
  const payload = await createPlusStoryGuidePipeline({ read }).assemble({ ...ctx, coverage: 1, format: 1 });
  const key = (name: string) => payload.entities.find((entity) => entity.name === name)!.key;
  return { payload, requests, key, profiles };
}

const replies = {
  c1: {
    people: [
      { id: 0, line: 'Maren is a fisher.', note: MAREN_RETURNS },
      { id: 1, line: 'Tobin is a fisher.' },
    ],
  },
  c2: {
    people: [
      { id: 0, note: MAREN_MEETS },
      { id: 1, note: TOBIN_SINGS },
    ],
  },
};

describe('Story Guide Plus card timeline', () => {
  it('asks each people row for an optional one-sentence note about that person in the unit', async () => {
    const { requests } = await build(replies);
    expect(requests[0].system).toContain('- note: one sentence for the timeline');
    expect(requests[0].system).toContain('about this person only');
    expect(requests[0].system).toContain('Leave note out when they do nothing here');
    const people = (requests[0].schema as { properties: { people: { items: { properties: Record<string, unknown>; required: string[] } } } })
      .properties.people.items;
    expect(people.properties.note).toEqual({ type: 'string' });
    expect(people.required).toEqual(['id']);
  });

  it('dates a note at the end of its unit and anchors it on the first mention of its own entry there', async () => {
    const { payload, key } = await build(replies);
    const chronicle = payload.chronicle!;
    expect(chronicle).toMatchObject({ version: 1, basis: payload.builtAt });
    expect(chronicle.entities[key('Maren')].timeline).toEqual([
      { through: { s: 0, end: true }, chapter: null, note: MAREN_RETURNS, at: { s: 0, o: 0, q: 'Maren rowed out.' } },
      { through: { s: 1, end: true }, chapter: null, note: MAREN_MEETS, at: { s: 1, o: 51, q: 'Maren met Tobin.' } },
    ]);
    expect(chronicle.entities[key('Tobin')].timeline).toEqual([
      { through: { s: 0, end: true }, chapter: null, note: null, at: { s: 0, o: 16, q: 'Tobin and Maren fished.' } },
      { through: { s: 1, end: true }, chapter: null, note: TOBIN_SINGS, at: { s: 1, o: 61, q: 'Tobin.' } },
    ]);
  });

  it('writes no note for a row the model left without one', async () => {
    const { payload, key } = await build({ c1: { people: [{ id: 0, line: 'Maren is a fisher.' }] }, c2: { people: [] } });
    const timelines = payload.chronicle!.entities;
    expect(timelines[key('Maren')].timeline.map(({ note, through }) => [through.s, note])).toEqual([
      [0, null],
      [1, null],
    ]);
    expect(Object.values(timelines).flatMap(({ timeline }) => timeline.filter(({ note }) => note !== null))).toEqual([]);
  });

  it('keeps two notes of one unit on different quote anchors so the reader shows them apart', async () => {
    const { payload, key } = await build(replies);
    const [maren, tobin] = ['Maren', 'Tobin'].map((name) => payload.chronicle!.entities[key(name)].timeline[1]);
    expect(maren.through).toEqual(tobin.through);
    expect(maren.at).not.toEqual(tobin.at);
    for (const { at, through } of [maren, tobin]) {
      expect('q' in at).toBe(true);
      expect(at.s).toBe(through.s);
    }
  });

  it('shows a note in the bench card only once the cut passes its unit', async () => {
    const { payload, key } = await build(replies);
    const maren = payload.entities.find((entity) => entity.key === key('Maren'))!;
    const render = (cut: StoryGuideAnchor) =>
      renderCardDescription(maren, maren.card, [], (at) => compareAnchors(at, cut) <= 0, [], [], [], undefined, payload.chronicle);
    expect(render({ s: 0, o: 40, q: 'x' })).not.toContain(MAREN_RETURNS);
    expect(render({ s: 0, end: true })).toContain(`Timeline\n- ${MAREN_RETURNS}`);
    expect(render({ s: 1, end: true })).toContain(`Timeline\n- ${MAREN_RETURNS}\n- ${MAREN_MEETS}`);
  });

  it('drops a note on a row that is not in the unit', () => {
    const row: CardRow = { id: 0, name: 'Maren', kind: 'character', tier: 'full', appeared: false };
    const dropped: Record<string, number> = {};
    const [change] = guardCards(
      [row],
      [{ id: 0, note: MAREN_MEETS }],
      replayCards([]).cards,
      'present',
      { visible: [], later: [] },
      new Set(),
      dropped,
    );
    expect(change.note).toBeUndefined();
    expect(dropped['note-row']).toBe(1);
  });
});
