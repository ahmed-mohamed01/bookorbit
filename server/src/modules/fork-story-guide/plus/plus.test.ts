import type { StoryGuidePayloadV1 } from '@bookorbit/types';
import { firstSentence, trimProfile } from './profile-length';
import { createStoryGuidePipeline } from '../../story-guides/pipeline/create-pipeline';
import { mergeNames } from '../../story-guides/pipeline/merge-step';
import { applyReview, reviewGroups } from '../../story-guides/pipeline/review-step';
import { fakeStepContext, syntheticNames, syntheticText } from '../../story-guides/pipeline/step-context.testing';
import type { StoryGuideSubject } from '../../story-guides/pipeline/story-guide-subject';
import type { StoryReviewResult } from '../../story-guides/pipeline/story-guide.types';
import { textStep, type StoryTextSource } from '../../story-guides/pipeline/text-step';
import { createPlusStoryGuidePipeline } from './create-plus-pipeline';
import { nonCharacterLines } from './non-character-lines';
import { passageCounts } from './passage-count';
import { mergePlusNames } from './plus-merge';
import { applyPlusReview } from './plus-review';
import { writePlusProfiles } from './profile-length';
import { snapshotStoryTextSource } from './snapshot-source';

const namesOf = (merge: ReturnType<typeof mergeNames>, name: string) =>
  merge.entities.find((entity) => entity.name === name)?.names.map(({ text }) => text);

describe('trimProfile', () => {
  it('does not end a trimmed text at a title or initials', () => {
    const line = 'Dr. Robert Redell is an engineer serving a life sentence.';
    expect(trimProfile(`${line} He designs panels.`, 10)).toBe(line);
    expect(trimProfile(line, 5)).toBeNull();
    expect(trimProfile('Steve is a friendly U.S. Army soldier. He guards the lab door.', 8)).toBe('Steve is a friendly U.S. Army soldier.');
    expect(firstSentence('J. R. Vale met Dr. Orveth. They argued.').trim()).toBe('J. R. Vale met Dr. Orveth.');
    expect(firstSentence('Maren is a veteran of World War I. She leads the crew.').trim()).toBe('Maren is a veteran of World War I.');
    expect(firstSentence('Steve left the U.S. He never returned.').trim()).toBe('Steve left the U.S.');
  });
});

describe('Plus merge and review', () => {
  it('A1 dates a contained name independently from a later member', () => {
    const text = syntheticText([['Ada Vale met Ada.'], ['Ada spoke.'], ['Cora arrived.'], ['No shared name here.']]);
    const names = syntheticNames(text, {
      c1p1: [['Ada Vale'], ['Ada']],
      c2p1: [['Ada']],
      c3p1: [['Cora']],
    });
    const merge = { ...mergePlusNames(text.passages, names), variants: [] };
    const groups = reviewGroups([{ ids: [0, 1, 2], from: 4 }], merge, text);
    expect(applyReview(groups, merge, text).joins).toHaveLength(0);
    expect(applyPlusReview(groups, merge, text).joins).toMatchObject([
      { member: 0, into: 1, chapter: 1, reveal: false },
      { member: 2, into: 1, chapter: 4, endOfChapter: true },
    ]);
  });

  it('A2 uses the earliest alias evidence from either member, even after pruning', () => {
    const text = syntheticText([['Beth and Sabetha waited.'], ['Beth answered Sabetha.'], ['Sabetha spoke.'], ['Both had gone.']]);
    const names = syntheticNames(text, {
      c1p1: [['Beth'], ['Sabetha']],
      c2p1: [['Beth', ['Sabetha']]],
      c3p1: [['Sabetha']],
    });
    const merge = mergePlusNames(text.passages, names);
    expect(namesOf(merge, 'Beth')).toEqual(['Beth']);
    const groups = reviewGroups([{ ids: [0, 1], from: 4 }], merge, text);
    expect(applyReview(groups, merge, text).joins).toHaveLength(0);
    expect(applyPlusReview(groups, merge, text).joins).toMatchObject([{ member: 1, into: 0, chapter: 2, at: { passage: 'c2p1', text: 'Sabetha' } }]);
  });

  it('A3 lets an exact alias override full-name and kind guards', () => {
    const text = syntheticText([['Inez Moss, Cora Grey and Vale were there.'], ['Inez Moss returned.']]);
    const names = syntheticNames(text, { c1p1: [['Inez Moss'], ['Cora Grey'], ['Vale', [], 'idea']], c2p1: [['Inez Moss']] });
    const merge = mergePlusNames(text.passages, names);
    merge.aliasEvidence[0] = merge.entities.flatMap(({ names: entityNames }) => entityNames);
    const groups = reviewGroups([{ ids: [0, 1, 2], from: 1 }], merge, text);
    expect(applyReview(groups, merge, text).joins).toHaveLength(0);
    expect(applyPlusReview(groups, merge, text).cast).toEqual([{ id: 0, name: 'Inez Moss', kind: 'character', members: [0, 1, 2] }]);
  });

  it('A3 keeps a reveal quote when present, with a chapter-end fallback otherwise', () => {
    const text = syntheticText([['Ada and Beth began.'], ['A silent room.'], ['Ada greeted Beth.']]);
    const names = syntheticNames(text, { c1p1: [['Ada'], ['Beth']] });
    const merge = mergePlusNames(text.passages, names);
    const groups = reviewGroups([{ ids: [0, 1], from: 2 }], merge, text);
    expect(applyPlusReview(groups, merge, text).joins).toMatchObject([{ chapter: 3, at: { text: 'Ada greeted Beth' } }]);

    const noQuote = { ...text, passages: text.passages.slice(0, 2) };
    expect(applyReview(groups, merge, noQuote).joins).toHaveLength(0);
    expect(applyPlusReview(groups, merge, noQuote).joins).toMatchObject([{ chapter: 2, endOfChapter: true }]);
  });

  it('A4 folds articles and plurals and joins only unambiguous short names', () => {
    const text = syntheticText([['The Falcons, Falcons, Grey, Cora Grey, Inez, Inez Ash, Inez Vale.']]);
    const names = syntheticNames(text, {
      c1p1: [['The Falcons', [], 'group'], ['Falcons', [], 'group'], ['Grey'], ['Cora Grey'], ['Inez'], ['Inez Ash'], ['Inez Vale']],
    });
    const merge = mergePlusNames(text.passages, names);
    expect(applyReview([], merge, text).cast).toHaveLength(7);
    const review = applyPlusReview([], merge, text);
    expect(review.cast.map(({ name }) => name)).toEqual(['The Falcons', 'Grey', 'Inez', 'Inez Ash', 'Inez Vale']);
    expect(review.joins.map(({ member }) => merge.entities[member].name)).toEqual(['Falcons', 'Cora Grey']);
  });

  it('A5 measures support across distinct passages and preserves another entry’s own name', () => {
    const text = syntheticText([['Orin Ash, Bera Vale and Inez.'], ['Orin Ash, Bera Vale, Shade and Inez.'], ['Orin Ash and Shade.']]);
    const names = syntheticNames(text, {
      c1p1: [['Orin Ash'], ['Bera Vale'], ['Inez']],
      c2p1: [
        ['Orin Ash', ['Shade', 'Inez']],
        ['Bera Vale', ['Shade']],
        ['Bera Vale', ['Shade']],
      ],
      c3p1: [['Orin Ash', ['Shade']]],
    });
    expect(namesOf(mergeNames(text.passages, names), 'Bera Vale')).toContain('Shade');
    const merge = mergePlusNames(text.passages, names);
    expect(namesOf(merge, 'Orin Ash')).toEqual(['Orin Ash', 'Shade']);
    expect(namesOf(merge, 'Bera Vale')).toEqual(['Bera Vale']);
    expect(namesOf(merge, 'Inez')).toEqual(['Inez']);
  });

  it('A8 drops repeated numbered labels and single letters by shape', () => {
    const text = syntheticText([['Frame 1, Frame 1, Frame 2, É, District 9, and Ada.']]);
    const names = syntheticNames(text, {
      c1p1: [['Frame 1'], ['Frame 1'], ['Frame 2'], ['É'], ['District 9'], ['Ada', ['É']]],
    });
    const merge = mergePlusNames(text.passages, names);
    expect(merge.entities.map(({ name }) => name)).toEqual(['District 9', 'Ada']);
    expect(namesOf(merge, 'Ada')).toEqual(['Ada']);
    expect(merge.placement.c1p1).toEqual({ 'district 9': 0, ada: 1 });
  });
});

describe('Plus text and assembly', () => {
  function fixture() {
    const book: Awaited<ReturnType<StoryTextSource['read']>>['book'] = {
      kind: 'epub',
      languages: ['en'],
      sections: [
        { index: 0, linear: true, titles: [], text: 'The Falcons met Ada.', blocks: [0], hash: '001', error: null },
        { index: 1, linear: true, titles: [], text: 'The Falcons left. Ada warned Beth.', blocks: [0], hash: '002', error: null },
      ],
    };
    const sections = book.sections.map(({ index, text, hash }) => ({
      s: index,
      title: null,
      chars: text.length,
      start: 0,
      end: text.length,
      words: 4,
      h: hash,
    }));
    const text = textStep(book, sections, 'key');
    const names = syntheticNames(text, {
      c1p1: [['The Falcons', [], 'group', 'A local guild'], ['Ada']],
      c2p1: [['The Falcons', [], 'group', 'A former local guild'], ['Ada'], ['Beth']],
    });
    const source = { read: vi.fn<StoryTextSource['read']>().mockResolvedValue({ book, sections, key: 'key' }) };
    const context = (merge: ReturnType<typeof mergeNames>, review: StoryReviewResult) => ({
      ...fakeStepContext({ text: { book: text }, merge: { book: merge }, review: { cast: review } }, undefined, {
        text: { sections, language: 'en' } as StoryGuideSubject['text'],
      }),
      coverage: 1,
      format: 1,
    });
    return { source, text, names, context };
  }

  it('A6 ships one dated what note for a line-tier entry', async () => {
    const { source, text, names, context } = fixture();
    const merge = mergePlusNames(text.passages, names);
    const review = applyPlusReview([], merge, text);
    const payload = (await createPlusStoryGuidePipeline(source).assemble(context(merge, review))) as StoryGuidePayloadV1;
    expect(payload.entities.find(({ name }) => name === 'The Falcons')?.lines).toEqual([{ text: 'A local guild', through: { s: 0, end: true } }]);
    expect(payload.entities.find(({ name }) => name === 'Ada')?.lines).toEqual([]);
    expect(nonCharacterLines(text, merge, review)).toHaveLength(2);
  });

  it('A7 trims to a complete sentence with no length rewrite and still rewrites a later name', async () => {
    const row = { entity: 0, name: 'Ada', current: null, aliases: [], joined: [] };
    const first = `Ada ${'waited '.repeat(58)}outside.`;
    const long = `${first} She ${'waited '.repeat(58)}inside.`;
    const answer = (profile: string) => JSON.stringify({ profiles: [{ name: 'Ada', profile }] });
    const script = (profiles: string[]) => fakeStepContext({}, (_, index) => answer(profiles[index]));
    const through = { chapter: 1, part: null };
    const later = { later: [{ text: 'Beth', pattern: /Beth/gu }], visible: [] };
    const lengthOnly = script([long]);
    const trimmed = await writePlusProfiles(lengthOnly, through, '', [row], later);
    expect(trimmed).toMatchObject({ profiles: [{ text: first }], dropped: [], rewritten: 0 });
    expect(lengthOnly.requests).toHaveLength(1);

    const lateName = script(['Ada met Beth.', 'Ada went home.']);
    expect(await writePlusProfiles(lateName, through, '', [row], later)).toMatchObject({
      profiles: [{ text: 'Ada went home.' }],
      rewritten: 1,
    });
    expect(lateName.requests).toHaveLength(2);

    const narrator = script(['Ada spoke to the narrator.']);
    expect(await writePlusProfiles(narrator, through, '', [row], later)).toMatchObject({ dropped: [{ reason: 'narrator' }], rewritten: 0 });
    expect(narrator.requests).toHaveLength(1);
  });

  it('A9 adds distinct passage counts for each cast entity, including joined members', async () => {
    const { source, text, names, context } = fixture();
    const merge = mergePlusNames(text.passages, names);
    const review = applyPlusReview(reviewGroups([{ ids: [1, 2], from: 2 }], merge, text), merge, text);
    expect(passageCounts(merge, review).get('ada')).toBe(2);
    const payload = (await createPlusStoryGuidePipeline(source).assemble(context(merge, review))) as StoryGuidePayloadV1;
    expect(payload).toMatchObject({
      format: 1,
      entities: [
        { name: 'The Falcons', passageCount: 2 },
        { name: 'Ada', passageCount: 2, joins: [{ name: 'Beth' }] },
      ],
    });
    expect(payload.pipeline).not.toBe(((await createStoryGuidePipeline(source).assemble(context(merge, review))) as StoryGuidePayloadV1).pipeline);
  });

  it('ships an unquoted reveal at the end of its chapter', async () => {
    const { source, text, context } = fixture();
    const updatedNames = syntheticNames(text, { c1p1: [['The Falcons', [], 'group'], ['Ada']] });
    const merge = mergePlusNames(text.passages, updatedNames);
    const review = applyPlusReview([], merge, text);
    const seeded = {
      ...review,
      cast: [{ ...review.cast[1], members: [1, 0] }],
      joins: [
        {
          member: 0,
          into: 1,
          chapter: 2,
          at: { passage: 'c2p1', offset: text.passages[1].text.indexOf('Beth.'), text: 'Beth.' },
          reveal: true,
          endOfChapter: true,
        },
      ],
    };
    const payload = (await createPlusStoryGuidePipeline(source).assemble(context(merge, seeded))) as StoryGuidePayloadV1;
    expect(payload.entities[0].joins[0].at).toEqual({ s: 1, end: true });
  });

  it('uses a distinct key and keeps whole sections through the snapshot cut', async () => {
    const { source } = fixture();
    const snapshot = await snapshotStoryTextSource(source, 0).read({} as Parameters<StoryTextSource['read']>[0]);
    expect(snapshot.sections.map(({ s }) => s)).toEqual([0]);
    expect(snapshot.book.sections.map(({ index }) => index)).toEqual([0]);
    expect(snapshot.key).not.toBe('key');
  });

  it('assembles the same payload through Plus with fixes disabled', async () => {
    const { source, text, names, context } = fixture();
    const merge = mergeNames(text.passages, names);
    const review = applyReview([], merge, text);
    const ctx = context(merge, review);
    vi.useFakeTimers();
    try {
      const noFixes = createPlusStoryGuidePipeline(source, { fixes: false });
      const upstream = createStoryGuidePipeline(source);
      expect(noFixes.steps.map(({ id, version }) => [id, version])).toEqual(upstream.steps.map(({ id, version }) => [id, version]));
      expect(await noFixes.assemble(ctx)).toEqual(await upstream.assemble(ctx));
    } finally {
      vi.useRealTimers();
    }
  });
});
