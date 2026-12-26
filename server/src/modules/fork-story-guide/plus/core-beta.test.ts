import { AiJobFailure } from '../../ai-jobs/ai-feature';
import { AiError } from '../../ai-jobs/ai-jobs.ports';
import * as nameText from '../../story-guides/pipeline/name-text';
import { fakeStepContext, syntheticNames, syntheticText } from '../../story-guides/pipeline/step-context.testing';
import type { StoryMergedName } from '../../story-guides/pipeline/story-guide.types';
import { checkPlusTies } from './fiction-ties';
import { passageReadStep } from './passage-read';
import { mergePlusNames } from './plus-merge';
import { plusReviewStep } from './plus-review';
import { pairReveal } from './reveal-dates';

it('splits a too-long names request, merging names and ties before validating full-passage offsets', async () => {
  const left = 'I am Ada Vale, called Finch.';
  const right = 'I am Bea Venn, and I protect Cleo Hart.';
  const raw = `${left} ${'still '.repeat(250)}${right}`;
  const text = syntheticText([[raw]]);
  const ties = [
    { a: 'Ada Vale', b: 'Bea Venn', type: 'knows' },
    { a: 'Bea Venn', b: 'Cleo Hart', type: 'protects' },
  ];
  const person = (name: string) => ({ name, kind: 'character' });
  const ctx = fakeStepContext({ text: { book: text } }, (request, attempt) => {
    if (attempt === 0) return new AiError('too-long', 'Reply exceeded limit');
    if (request.user.includes(left)) {
      return JSON.stringify({
        entries: [{ ...person('Ada Vale'), aliases: ['Finch', 'Bogus'] }],
        narrator: 'Ada Vale',
        narratorQuote: left,
        narratorSelfName: 'Finch',
        relations: [ties[0]],
      });
    }
    expect(request.user).toContain(right);
    return JSON.stringify({
      entries: [person('Bea Venn'), person('Cleo Hart')],
      narrator: 'Bea Venn',
      narratorQuote: right,
      narratorSelfName: 'Bea Venn',
      relations: [ties[1]],
    });
  });
  expect(await passageReadStep().run(ctx, { id: 'c1p1' })).toMatchObject({
    entries: [
      { name: 'Ada Vale', aliases: ['Finch'] },
      { name: 'Bea Venn', at: { 'Bea Venn': { offset: raw.indexOf('Bea Venn') } } },
      { name: 'Cleo Hart', at: { 'Cleo Hart': { offset: raw.indexOf('Cleo Hart') } } },
    ],
    narrator: 'Ada Vale',
    narratorAt: { text: 'Ada Vale', offset: raw.indexOf('Ada Vale') },
    narratorSelfName: 'Finch',
    relations: ties,
  });
  expect(ctx.requests).toHaveLength(3);
});

it('fails the review without producing a cached skip after the whole cast and both batches answer invalid JSON twice', async () => {
  const text = syntheticText([['Ada Vale greets Bea Venn.']]);
  const names = syntheticNames(text, { c1p1: [['Ada Vale'], ['Bea Venn']] });
  const merge = mergePlusNames(text.passages, names);
  const results = { text: { book: text }, merge: { book: merge } };
  const step = plusReviewStep();
  const ctx = fakeStepContext(results, () => '{"wrong":[]}');
  await expect(step.run(ctx, { id: 'cast' })).rejects.toBeInstanceOf(AiJobFailure);
  expect(ctx.requests).toHaveLength(6);
  await expect(
    step.run(
      fakeStepContext(results, () => '{"groups":[]}'),
      { id: 'cast' },
    ),
  ).resolves.toMatchObject({
    cast: [{ name: 'Ada Vale' }, { name: 'Bea Venn' }],
  });
});

it('ignores malformed model names and types in both fork and upstream tie checks', () => {
  const text = 'Ada works for Bea.';
  const malformed = { toString: null };
  const check = checkPlusTies(
    [
      { a: malformed, type: 'protects', b: 'Bea', quote: text },
      { a: malformed, type: 'works_for', b: 'Bea', quote: text },
      { a: 'Ada', type: malformed, b: 'Bea', quote: text },
    ],
    { id: 'c1p1', text },
    {
      lookup: new Map([
        ['ada', 'Ada'],
        ['bea', 'Bea'],
      ]),
      namesOf: new Map(),
      narrator: null,
      filled: null,
      lines: [],
    },
    { ada: 0, bea: 1 },
  );
  expect(check.kept).toEqual([]);
  expect(check.dropped).toMatchObject([{ a: '' }, { a: '' }, { type: '' }]);
});

it('dates the first short non-overlapping pair without splitting every candidate span', () => {
  const gap = 'apart '.repeat(200);
  const raw = `Ada ${gap}Ada Vale and Bea Hart.`;
  const { passages } = syntheticText([[raw]]);
  const head = [{ text: 'Ada Vale' }, { text: 'Ada' }] as StoryMergedName[];
  const member = [{ text: 'Bea Hart' }, { text: 'Vale' }] as StoryMergedName[];
  const split = vi.spyOn(nameText, 'splitWords');
  try {
    expect(pairReveal(passages, head, member, 1, 5)).toEqual({
      at: { passage: 'c1p1', offset: raw.indexOf('Ada Vale'), text: 'Ada Vale and Bea Hart' },
    });
    expect(split).not.toHaveBeenCalled();
  } finally {
    split.mockRestore();
  }
});
