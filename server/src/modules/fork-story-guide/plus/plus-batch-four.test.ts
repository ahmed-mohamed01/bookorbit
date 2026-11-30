import { Logger } from '@nestjs/common';
import { AiError } from '../../ai-jobs/ai-jobs.ports';
import { mergeResult, reviewResult } from '../../story-guides/pipeline/step-context';
import { fakeStepContext, syntheticNames, syntheticText } from '../../story-guides/pipeline/step-context.testing';
import type { StoryGuideSubject } from '../../story-guides/pipeline/story-guide-subject';
import type { StoryTextSource } from '../../story-guides/pipeline/text-step';
import { createPlusStoryGuidePipeline } from './create-plus-pipeline';
import { keepNonfictionTermsStep, retainedTermsView } from './keep-nonfiction-terms';
import { nonCharacterCardsStep } from './non-character-cards';
import { mergePlusNames } from './plus-merge';
import { applyPlusReview } from './plus-review';

function fixture(
  chapters: Parameters<typeof syntheticText>[0],
  entries: Parameters<typeof syntheticNames>[1],
  mode: 'fiction' | 'nonfiction' = 'nonfiction',
  definedTerms: string[] = [],
) {
  const text = { ...syntheticText(chapters), mode, definedTerms };
  const names = syntheticNames(text, entries);
  const merge = mergePlusNames(text.passages, names, undefined, mode === 'nonfiction');
  const review = applyPlusReview([], merge, text);
  const results = { text: { book: text }, names: Object.fromEntries(names), merge: { book: merge }, review: { cast: review } };
  return { text, merge, review, results, id: (name: string) => merge.entities.find((entry) => entry.name === name)!.id };
}

describe('Story Guide Plus batch 4', () => {
  it('keeps defined aliases and real people, batching only undecided entries by chapter and matching decisions by id', async () => {
    const { id, results } = fixture(
      [
        ['A stop signal is called a tripwire. The author writes in broad strokes.', 'An agent responds. The agent can adapt.'],
        ['Step risk accumulates.'],
      ],
      {
        c1p1: [
          ['stop signal', ['tripwire'], 'idea'],
          ['broad strokes', [], 'idea'],
        ],
        c1p2: [['agent', [], 'idea']],
        c2p1: [['Step risk', [], 'idea']],
      },
      'nonfiction',
      ['tripwire'],
    );
    const context = fakeStepContext(results, (_request, index) =>
      JSON.stringify({ keep: index === 0 ? { [id('agent')]: true, [id('broad strokes')]: false } : { [id('Step risk')]: true } }),
    );
    const step = keepNonfictionTermsStep();
    expect(step.slot).toBe('fast');
    expect(step.units(context)).toEqual([{ id: 'book' }]);
    const kept = await step.run(context, { id: 'book' });
    expect(kept).toEqual(expect.arrayContaining([id('stop signal'), id('agent'), id('Step risk')]));
    expect(kept).toHaveLength(3);
    expect(context.requests.map(({ user }) => JSON.parse(user))).toEqual([
      [
        { id: id('broad strokes'), name: 'broad strokes', snippets: ['The author writes in broad strokes.'] },
        { id: id('agent'), name: 'agent', snippets: ['An agent responds.'] },
      ],
      [{ id: id('Step risk'), name: 'Step risk', snippets: ['Step risk accumulates.'] }],
    ]);
    const retained = retainedTermsView()(fakeStepContext({ ...results, 'keep-terms': { book: kept } }));
    expect(mergeResult(retained).entities.map(({ id, name }) => [id, name])).toEqual([
      [0, 'stop signal'],
      [1, 'agent'],
      [2, 'Step risk'],
    ]);
    expect(mergeResult(retained).placement.c1p1).not.toHaveProperty('broad strokes');
    expect(reviewResult(retained).cast.map(({ id }) => id)).toEqual([0, 1, 2]);
  });

  it('retries a bounded chapter chunk and keeps it after two bad replies while still applying the next decisions', async () => {
    const terms = Array.from({ length: 61 }, (_, index) => `term ${100 + index}`);
    const { id, results } = fixture([[terms.join('. ') + '.'], ['other method.']], {
      c1p1: terms.map((term) => [term, [], 'idea']),
      c2p1: [['other method', [], 'idea']],
    });
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    try {
      const context = fakeStepContext(results, (_request, index) => {
        if (index === 0) return '{"keep":{}}';
        if (index === 1) return JSON.stringify({ keep: { [id(terms[0])]: 'true' } });
        if (index === 2) return JSON.stringify({ keep: { [id(terms.at(-1)!)]: false } });
        if (index === 3) return 'unreadable';
        return JSON.stringify({ keep: { [id('other method')]: true } });
      });
      const step = keepNonfictionTermsStep();
      expect(await step.run(context, { id: 'book' })).toEqual([...terms.slice(0, -1).map(id), id('other method')]);
      expect(context.requests.map(({ user }) => JSON.parse(user).length)).toEqual([60, 60, 1, 1, 1]);
      expect(context.requests[0]).toEqual(context.requests[1]);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/chapter=1 .*keeping all 60 terms/));

      const down = new AiError('provider-down', 'Unavailable');
      const interrupted = fakeStepContext(results, () => down);
      await expect(step.run(interrupted, { id: 'book' })).rejects.toBe(down);
      expect(interrupted.requests).toHaveLength(1);
    } finally {
      warn.mockRestore();
    }
  });

  it('logs retention start and failure when its result is missing', async () => {
    const { results } = fixture([['A method is explained.']], { c1p1: [['method', [], 'idea']] });
    const ctx = fakeStepContext(results);
    const pipeline = createPlusStoryGuidePipeline({ read: vi.fn() });
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
    try {
      await expect(pipeline.assemble({ ...ctx, coverage: 1, format: 1 })).rejects.toMatchObject({ reason: 'error' });
      expect(log).toHaveBeenCalledWith(expect.stringContaining('[story_guide.plus_retention] [start]'));
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/\[story_guide.plus_retention\] \[fail\].*durationMs=\d+ errorClass=AiJobFailure/));
    } finally {
      log.mockRestore();
      warn.mockRestore();
    }
  });

  it('skips the model if all entries are defined or people', async () => {
    const { id, results } = fixture([['Ada Vale defined a tripwire.']], { c1p1: [['Ada Vale'], ['tripwire', [], 'idea']] }, 'nonfiction', [
      'tripwire',
    ]);
    const context = fakeStepContext(results);
    const complete = vi.spyOn(context, 'complete');
    expect(await keepNonfictionTermsStep().run(context, { id: 'book' })).toEqual([id('Ada Vale'), id('tripwire')]);
    expect(complete).not.toHaveBeenCalled();
  });

  it('uses the same retained entries for card scheduling and payload assembly', async () => {
    const sentence = 'An agent acts in several ways.';
    const { id, results, text } = fixture([[sentence]], {
      c1p1: [
        ['agent', [], 'idea', 'Acts'],
        ['several ways', [], 'idea', 'Options'],
      ],
    });
    text.chapters[0].lines = [{ at: 0, text: sentence }];
    const sections = [{ s: 0, title: null, chars: sentence.length, h: 'hash', start: 0, end: sentence.length, words: 6 }];
    const source = {
      read: vi.fn().mockResolvedValue({ key: 'key', book: { sections: [{ index: 0, text: sentence }] }, sections }),
    } satisfies StoryTextSource;
    const pipeline = createPlusStoryGuidePipeline(source);
    const retained = { ...results, 'keep-terms': { book: [id('agent')] } };
    const subject = { text: { sections, words: 6, language: 'en' } as StoryGuideSubject['text'] };
    const definition = 'A system that takes actions.';
    const ctx = fakeStepContext(retained, () => JSON.stringify({ cards: [{ id: 0, entry: definition }] }), subject);
    const cards = pipeline.steps.find(({ id }) => id === 'cards')!;
    expect(cards.units(ctx)).toEqual([{ id: 'c1' }]);
    const card = await cards.run(ctx, { id: 'c1' });
    expect(JSON.parse(ctx.requests[0].user)).toMatchObject({ entries: [{ id: 0, name: 'agent' }] });
    const log = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => {});
    try {
      const payload = await pipeline.assemble({
        ...fakeStepContext({ ...retained, cards: { c1: card } }, undefined, subject),
        coverage: 1,
        format: 1,
      });
      expect(payload.entities).toHaveLength(1);
      expect(payload.entities[0]).toMatchObject({ name: 'agent', passageCount: 1, profiles: [{ text: definition }] });
      for (const phase of ['retention', 'ties', 'links']) {
        const event = `[story_guide.plus_${phase}]`;
        const messages = log.mock.calls.map(([line]) => String(line)).filter((line) => line.startsWith(event));
        expect(messages).toHaveLength(2);
        expect(messages[0]).toContain('[start]');
        expect(messages[1]).toMatch(/\[end\].*durationMs=\d+/);
      }
    } finally {
      log.mockRestore();
    }

    const fiction = fakeStepContext({ ...results, text: { book: { ...text, mode: 'fiction' } } });
    expect(pipeline.steps.find(({ id }) => id === 'keep-terms')!.units(fiction)).toEqual([]);
    expect(cards.units(fiction)).toEqual([]);
    expect(fiction.requests).toEqual([]);
  });

  it('grows one entry across chapters, rejects a short late rewrite, and keeps the entry when a chapter adds nothing', async () => {
    const { id, results } = fixture([['An agent acts.'], ['An agent observes.'], ['An agent chooses.'], ['This chapter broadens the term agent.']], {
      c1p1: [['agent', [], 'idea']],
      c2p1: [['agent', [], 'idea']],
      c3p1: [['agent', [], 'idea']],
      c4p1: [['agent', [], 'idea']],
    });
    const cards = nonCharacterCardsStep();
    const first = 'An agent is a system capable of taking actions in an environment. The author introduces it in Chapter 1 as the unit of analysis.';
    const grown = `${first} Chapter 2 adds that its observations of the environment shape the actions it chooses.`;
    const saved: Record<string, unknown> = {};
    const run = async (unit: string, entry: string) => {
      const context = fakeStepContext({ ...results, cards: saved }, () => JSON.stringify({ cards: [{ id: id('agent'), entry }] }));
      const result = await cards.run(context, { id: unit });
      saved[unit] = result;
      return { result, input: JSON.parse(context.requests[0].user) };
    };
    expect((await run('c1', first)).result).toMatchObject({ profiles: [{ text: first }] });
    const second = await run('c2', grown);
    expect(second.input).toMatchObject({ chapter: null, entries: [{ current: first }] });
    expect(second.result).toMatchObject({ profiles: [{ text: grown }] });
    expect((await run('c3', 'It chooses.')).result).toMatchObject({ profiles: [], dropped: [{ text: 'It chooses.', reason: 'too-short' }] });
    const fourth = await run('c4', '');
    expect(fourth.input).toMatchObject({ entries: [{ current: grown }] });
    expect(fourth.result).toMatchObject({ profiles: [], dropped: [] });
  });

  it.each([
    ['fiction', 'artificial intelligence (AI)'],
    ['nonfiction', 'AI (artificial intelligence)'],
  ] as const)('dates a parenthetical abbreviation and gives the expansion priority in %s', (mode, pair) => {
    const { id, merge, text } = fixture(
      [
        ['AI appeared.'],
        ['AI developed.'],
        ['Artificial intelligence and AI are discussed.'],
        [`The term ${pair} is used.`],
        [`${pair} appears again.`],
      ],
      {
        c1p1: [['AI', [], 'idea']],
        c2p1: [['AI', [], 'idea']],
        c3p1: [['Artificial intelligence', ['AI'], 'idea']],
      },
      mode,
    );
    const abbreviation = id('AI');
    const expansion = id('Artificial intelligence');
    const review = applyPlusReview([{ ids: [abbreviation, expansion], from: 3, modelFrom: 3 }], merge, text);
    expect(merge.entities[abbreviation].passages).toHaveLength(3);
    expect(review.cast).toMatchObject([{ id: expansion, name: 'Artificial intelligence', members: [expansion, abbreviation] }]);
    expect(review.joins).toMatchObject([{ member: abbreviation, into: expansion, chapter: 4, at: { passage: 'c4p1', text: pair }, reveal: true }]);
  });

  it('can make an expansion the head when the read only lists it as an alias', () => {
    const pair = 'AI (artificial intelligence)';
    const { review } = fixture([[pair]], { c1p1: [['AI', ['artificial intelligence'], 'idea']] });
    expect(review.cast).toMatchObject([{ name: 'artificial intelligence', members: [1, 0] }]);
    expect(review.joins).toMatchObject([{ member: 0, into: 1, at: { text: pair } }]);
  });

  it('does not join incidental parentheticals', () => {
    const { merge, review } = fixture([['artificial intelligence (ML) and AI were mentioned.']], {
      c1p1: [
        ['artificial intelligence', [], 'idea'],
        ['AI', [], 'idea'],
        ['ML', [], 'idea'],
      ],
    });
    expect(merge.abbreviations).toBeUndefined();
    expect(review.joins).toEqual([]);
  });
});
