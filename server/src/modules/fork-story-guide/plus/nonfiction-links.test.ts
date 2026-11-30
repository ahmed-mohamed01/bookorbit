import type { ForkStoryGuideTie } from '@bookorbit/types';
import { expect, it } from 'vitest';
import { fakeStepContext, syntheticNames, syntheticText, type SyntheticEntry } from '../../story-guides/pipeline/step-context.testing';
import { ENGLISH_STORY_LEXICON } from '../../story-guides/pipeline/story-lexicon';
import { nonfictionLinkType } from './fork-tie-types';
import { linkEvidence, nonfictionLinks, nonfictionLinksStep, type NonfictionLinksResult } from './nonfiction-links';
import { mergePlusNames } from './plus-merge';
import { applyPlusReview } from './plus-review';
import { capConceptLinks, plusTieEvidence } from './plus-ties';

it('ranks indexed plural evidence above an earlier passage-only link at the concept cap', async () => {
  const strong = ['matrix', 'vector', 'field', 'ring', 'module'];
  const names = ['algebra', 'set', 'graph', ...strong];
  const quotes = ['Algebra is required', 'Graphs require algebra', ...strong.map((name) => `Algebra requires a ${name}`)];
  const text = { ...syntheticText([['A graph and a set are distinct. ' + quotes.join('. ') + '.']]), mode: 'nonfiction' as const };
  const entries: SyntheticEntry[] = names.map((name) => [name, [], 'idea']);
  const merge = mergePlusNames(text.passages, syntheticNames(text, { c1p1: entries }), ENGLISH_STORY_LEXICON, true);
  const review = applyPlusReview([], merge, text);
  const seed = { text: { book: text }, merge: { book: merge }, review: { cast: review } };
  const targets = names.slice(1);
  const ctx = fakeStepContext(seed, () =>
    JSON.stringify({ links: targets.map((b, index) => ({ a: 'algebra', b, type: 'requires', quote: quotes[index] })) }),
  );
  const result = (await nonfictionLinksStep().run(ctx, { id: 'c1p1' })) as NonfictionLinksResult;
  expect(result.dropped).toEqual([]);
  expect(result.kept.find(({ b }) => b === 'graph')?.evidence).toBe('quote');

  const ties: ForkStoryGuideTie[] = result.kept.map(({ a, b, type, quote }) => ({
    key: `${a}|${type}|${b}`,
    a,
    b,
    type,
    label: type,
    at: { s: 0, o: quote.offset, q: quote.text },
    quotes: [],
    count: 1,
    fixed: false,
  }));
  const old = { ...result, kept: result.kept.map((link) => ({ ...link, evidence: undefined })) };
  for (const saved of [result, old]) {
    const links = nonfictionLinks(fakeStepContext({ ...seed, 'nf-links': { c1p1: saved } }));
    const evidence = plusTieEvidence(
      links.map((link) => ({ ...link, order: 0, evidence: linkEvidence(link, merge) })),
      nonfictionLinkType,
    );
    expect(capConceptLinks(ties, evidence, { entities: [] }).map(({ b }) => b)).toEqual(['graph', ...strong]);
  }
});
