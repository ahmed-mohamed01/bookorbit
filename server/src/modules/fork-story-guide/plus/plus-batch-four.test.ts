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
    const ctx = fakeStepContext(retained, () => JSON.stringify({ cards: [{ id: 0, definition, inBook: '', defines: false }] }), subject);
    const cards = pipeline.steps.find(({ id }) => id === 'cards')!;
    expect(cards.units(ctx)).toEqual([{ id: 'c1' }]);
    const card = await cards.run(ctx, { id: 'c1' });
    expect(JSON.parse(ctx.requests[0].user)).toMatchObject([{ id: 0, name: 'agent' }]);
    const payload = await pipeline.assemble({
      ...fakeStepContext({ ...retained, cards: { c1: card } }, undefined, subject),
      coverage: 1,
      format: 1,
    });
    expect(payload.entities).toHaveLength(1);
    expect(payload.entities[0]).toMatchObject({ name: 'agent', passageCount: 1, profiles: [{ text: definition }] });

    const fiction = fakeStepContext({ ...results, text: { book: { ...text, mode: 'fiction' } } });
    expect(pipeline.steps.find(({ id }) => id === 'keep-terms')!.units(fiction)).toEqual([]);
    expect(cards.units(fiction)).toEqual([]);
    expect(fiction.requests).toEqual([]);
  });

  it('preserves the definition, rejects a short late rewrite, and accepts a chapter redefinition', async () => {
    const { id, results } = fixture([['An agent acts.'], ['An agent observes.'], ['An agent chooses.'], ['This chapter broadens the term agent.']], {
      c1p1: [['agent', [], 'idea']],
      c2p1: [['agent', [], 'idea']],
      c3p1: [['agent', [], 'idea']],
      c4p1: [['agent', [], 'idea']],
    });
    const cards = nonCharacterCardsStep();
    const previousDefinition = 'A system capable of taking actions in an environment.';
    const initialStance =
      'The author distinguishes the actions of the system from the effects of its surroundings and identifies the system by how it responds to changes.';
    const nextStance =
      'The book distinguishes the system from its surroundings and emphasizes how its observations of that environment can affect the actions it chooses.';
    const revisedDefinition = 'A system that can act in an environment, including when it delegates its actions.';
    const saved: Record<string, unknown> = {};
    const run = async (unit: string, definition: string, inBook: string, defines: boolean) => {
      const context = fakeStepContext({ ...results, cards: saved }, () =>
        JSON.stringify({ cards: [{ id: id('agent'), definition, inBook, defines }] }),
      );
      const result = await cards.run(context, { id: unit });
      saved[unit] = result;
      return { result, input: JSON.parse(context.requests[0].user) };
    };
    expect((await run('c1', previousDefinition, initialStance, true)).result).toMatchObject({
      profiles: [{ text: `${previousDefinition}\n\n${initialStance}` }],
    });
    expect((await run('c2', 'An observer.', nextStance, false)).result).toMatchObject({
      profiles: [{ text: `${previousDefinition}\n\n${nextStance}` }],
    });
    expect((await run('c3', 'A chooser.', 'It chooses.', false)).result).toMatchObject({
      profiles: [],
      dropped: [{ text: `${previousDefinition}\n\nIt chooses.`, reason: 'too-short' }],
    });
    const revised = await run('c4', revisedDefinition, nextStance, true);
    expect(revised.input).toMatchObject([{ current: { definition: previousDefinition, inBook: nextStance } }]);
    expect(revised.result).toMatchObject({ profiles: [{ text: `${revisedDefinition}\n\n${nextStance}` }], dropped: [] });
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
