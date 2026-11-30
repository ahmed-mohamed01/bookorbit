import { fakeStepContext, syntheticNames, syntheticText } from '../../../story-guides/pipeline/step-context.testing';
import type { StoryGuideSubject } from '../../../story-guides/pipeline/story-guide-subject';
import type { StoryTextSource } from '../../../story-guides/pipeline/text-step';
import { createPlusStoryGuidePipeline } from '../create-plus-pipeline';
import { mergePlusNames } from '../plus-merge';
import { applyPlusReview } from '../plus-review';

it('ships the strand of the linking passage on guise ties and guise links', async () => {
  const text = syntheticText([[`Maren Vale sails. ${'The tide turns. '.repeat(40).trimEnd()}`], ['Maren Vale uses Nella Reed in her dealings.']]);
  const names = syntheticNames(text, { c1p1: [['Maren Vale']], c2p1: [['Maren Vale', ['Nella Reed']]] });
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
  const merge = mergePlusNames(text.passages, names, undefined, false, [{ names: ['nella reed'], type: 'persona', of: ['maren vale'], from: 2 }]);
  const strands = {
    c1: { note: 'Maren Vale as an adult pilot.' },
    c2: { strand: 'new', gap: 'years_before', than: 'A', note: 'Maren Vale as a girl.' },
  };
  const data = {
    text: { book: text },
    names: Object.fromEntries(names),
    merge: { book: merge },
    review: { cast: applyPlusReview([], merge, text) },
    strands,
  };
  const ctx = fakeStepContext(data, undefined, { key: text.key, text: { language: 'en', sections } as StoryGuideSubject['text'] });
  const payload = await createPlusStoryGuidePipeline({ read }).assemble({ ...ctx, coverage: 1, format: 1 });
  expect(payload.ties.find(({ type }) => type === 'guise_of')).toMatchObject({ a: 'nella-reed', b: 'maren-vale', earlier: true, strands: ['B'] });
  expect(payload.entities.find(({ key }) => key === 'nella-reed')?.guise?.of).toEqual([expect.objectContaining({ key: 'maren-vale', strand: 'B' })]);
});
