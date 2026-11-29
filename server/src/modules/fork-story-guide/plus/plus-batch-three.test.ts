import { assembleStoryGuide } from '../../story-guides/pipeline/assemble-step';
import { linesAiStep } from '../../story-guides/pipeline/lines-step';
import { namesRequest } from '../../story-guides/pipeline/names-step';
import { reviewRequests } from '../../story-guides/pipeline/review-step';
import { fakeStepContext, syntheticNames, syntheticText } from '../../story-guides/pipeline/step-context.testing';
import type { StoryNamesResult, StoryProfilesResult } from '../../story-guides/pipeline/story-guide.types';
import { TIES_MAX_OUTPUT_TOKENS, TIES_SYSTEM } from '../../story-guides/pipeline/ties-step';
import { buildCutPairs } from './bench/cut-pairs';
import { createPlusStoryGuidePipeline } from './create-plus-pipeline';
import { nonCharacterCardsStep } from './non-character-cards';
import { passageReadStep } from './passage-read';
import { mergePlusNames } from './plus-merge';
import { decidePlusMode, plusTextStep } from './plus-mode';
import { plusProfilesStep } from './plus-profiles';
import { applyPlusReview } from './plus-review';

const term = 'Superintelligence';
const definition = 'Intellect that exceeds human ability across many domains.';
const person = 'Ada Vale';

function fixture(mode: 'fiction' | 'nonfiction') {
  const text = {
    ...syntheticText(
      [['Superintelligence refers to advanced cognition.', 'Ada Vale studied Superintelligence.', 'Superintelligence could change institutions.']],
      { 1: [2, 1] },
    ),
    mode,
  };
  const raw = text.passages.map(({ text: passage }) => passage).join('');
  text.chapters[0].lines = text.passages.map(({ start, text: passage }) => ({ at: start, text: passage }));
  const names = syntheticNames(text, {
    c1p1: [[term, [], 'idea', 'Advanced cognition']],
    c1p2: [
      [term, [], 'idea', 'Exceeds human ability'],
      [person, [], 'character', 'A researcher'],
    ],
    c1p3: [[term, [], 'idea', 'Could change institutions']],
  });
  const merge = mergePlusNames(text.passages, names);
  const review = applyPlusReview([], merge, text);
  const results = { text: { book: text }, names: Object.fromEntries(names), merge: { book: merge }, review: { cast: review } };
  return { text, raw, merge, review, results };
}

describe('Story Guide Plus batch 3', () => {
  it('prefers saved BK mode, then recognised metadata, then a bounded text signal', () => {
    const exposition = [{ text: 'This book examines advances in cognition.' }];
    expect(decidePlusMode('fiction', ['Computers'], exposition)).toBe('fiction');
    expect(decidePlusMode('nonfiction', ['Fantasy'], [])).toBe('nonfiction');
    expect(decidePlusMode(null, ['Computers'], [])).toBe('nonfiction');
    expect(decidePlusMode(null, ['Science Fiction'], exposition)).toBe('fiction');
    expect(decidePlusMode(null, ['General'], exposition)).toBe('nonfiction');
    expect(decidePlusMode(null, [], [{ text: 'Ada picked up the book.' }])).toBe('fiction');
    expect(decidePlusMode(null, [], [{ text: 'The term refers to a signal. The data show a trend.' }])).toBe('nonfiction');
    expect(decidePlusMode(null, [], [...Array(3).fill({ text: 'Ada picked up the book.' }), ...exposition])).toBe('fiction');
  });

  it('records and reuses a single mode and indexes local nonfiction term hints without a model call', async () => {
    const text = syntheticText([['Superintelligence refers to advanced cognition.']]);
    const saved = vi.fn().mockResolvedValue('nonfiction');
    const step = plusTextStep(
      {
        id: 'text',
        version: 1,
        slot: null,
        dependsOn: [],
        fingerprint: () => 'key',
        units: () => [{ id: 'book' }],
        run: vi.fn().mockResolvedValue(text),
      },
      saved,
    );
    const ctx = fakeStepContext({}, undefined, { bookId: 123 });
    const result = await step.run(ctx, { id: 'book' });
    expect(saved).toHaveBeenCalledExactlyOnceWith('key');
    expect(ctx.requests).toEqual([]);
    expect(result).toMatchObject({
      mode: 'nonfiction',
      termHints: { c1p1: expect.arrayContaining(['Superintelligence']) },
      definedTerms: expect.arrayContaining(['superintelligence']),
    });
  });

  it('extracts the title term, lowercase ideas and real people from nonfiction evidence', async () => {
    const text = {
      ...syntheticText([['Superintelligence refers to advanced cognition, or superior intellect, as Ada Vale explains.']]),
      mode: 'nonfiction',
      termHints: { c1p1: ['advanced cognition'] },
    };
    const reply = () =>
      JSON.stringify({
        entries: [
          { name: term, kind: 'idea', what: definition },
          { name: 'advanced cognition', aliases: ['superior intellect'], kind: 'idea' },
          { name: person, kind: 'character' },
          { name: 'Later Event', kind: 'event' },
          { name: 'intelligenc', kind: 'idea' },
        ],
        narrator: person,
        relations: [],
      });
    const ctx = fakeStepContext({ text: { book: text } }, reply, { title: term, authors: [person] });
    const step = passageReadStep();
    expect(await step.run(ctx, { id: 'c1p1' })).toMatchObject({
      entries: [
        { name: term, kind: 'idea' },
        { name: 'advanced cognition', aliases: ['superior intellect'], kind: 'idea' },
        { name: person, kind: 'character' },
      ],
      narrator: null,
    });
    expect(ctx.requests[0].user).toContain('Checklist:\nadvanced cognition');
    expect(ctx.requests[0].system).toContain('terms, ideas, methods, events, works and real people');
    expect(ctx.requests[0].system).toContain('why the book cites them');
    expect(ctx.requests[0].system).not.toContain('main story');
    const fiction = fakeStepContext({ text: { book: { ...text, mode: 'fiction' } } }, reply, { title: term });
    const fictionResult = (await step.run(fiction, { id: 'c1p1' })) as StoryNamesResult;
    expect(fictionResult.entries.map(({ name }) => name)).not.toContain(term);
  });

  it('asks for a cited person’s real-world identity and reason for citation', async () => {
    const { results } = fixture('nonfiction');
    const ctx = fakeStepContext(results, () =>
      JSON.stringify({ profiles: [{ name: person, profile: 'A researcher cited for work on cognition.' }] }),
    );
    expect(await plusProfilesStep().run(ctx, { id: 'c1p1' })).toMatchObject({ profiles: [{ name: person }] });
    expect(ctx.requests[0].system).toContain('who they are in the world and why the book cites them');
    expect(ctx.requests[0].system).not.toContain('character in a novel');
    expect(ctx.requests[0].user).toContain('People:');
  });

  it('chains 60-word definition cards across parts and shows only the first card at the cut', async () => {
    const { text, raw, merge, review, results } = fixture('nonfiction');
    const entity = merge.entities.find(({ name }) => name === term)!.id;
    const cards = nonCharacterCardsStep();
    const first = fakeStepContext(results, () => JSON.stringify({ cards: [{ id: entity, definition, inBook: '', defines: true }] }));
    expect(cards.units(first)).toEqual([{ id: 'c1p1' }, { id: 'c1p2' }]);
    const part1 = (await cards.run(first, { id: 'c1p1' })) as StoryProfilesResult;
    expect(part1).toMatchObject({ through: { chapter: 1, part: 1 }, profiles: [{ text: definition }] });
    expect(first.requests[0].system).toContain('never more than 60');
    expect(first.requests[0].system).toContain('book’s claim or stance');
    const next = fakeStepContext({ ...results, cards: { c1p1: part1 } }, () =>
      JSON.stringify({
        cards: [{ id: entity, definition: '', inBook: 'The book argues this intellect could transform institutions.', defines: false }],
      }),
    );
    const part2 = (await cards.run(next, { id: 'c1p2' })) as StoryProfilesResult;
    expect(part2).toMatchObject({ through: { chapter: 1, part: 2 }, profiles: [{ entity }] });
    expect(JSON.parse(next.requests[0].user)).toMatchObject([{ id: entity, current: { definition, inBook: '' } }]);
    const { payload } = assembleStoryGuide({
      textKey: 'key',
      pipeline: 'test',
      builtAt: '',
      language: 'en',
      models: {},
      coverage: 1,
      sections: [{ s: 0, title: null, chars: raw.length, h: 'hash' }],
      text,
      raw: new Map([[0, raw]]),
      merge,
      review,
      ties: [],
      lines: [],
      profiles: [part1, part2],
      summaries: [],
    });
    const cut = { s: 0, o: text.chapters[0].parts[0].end };
    expect(buildCutPairs(payload, payload, cut, 1, 'seed', 'Test').pairs[0]).toMatchObject({
      name: term,
      X: { description: definition },
      Y: { description: definition },
    });
  });

  it('keeps the fiction names, review and lines rules with passage time removed', async () => {
    const { text, merge, results, review } = fixture('fiction');
    const passage = text.passages[1];
    const cardText = 'A kind of intellect that exceeds human ability.';
    const ctx = fakeStepContext(results, () =>
      JSON.stringify({ entries: [], relations: [], profiles: [], groups: [], cards: [{ id: 0, intro: cardText }], lines: {} }),
    );
    const pipeline = createPlusStoryGuidePipeline({ read: vi.fn() });
    const step = (id: string) => pipeline.steps.find((item) => item.id === id)!;
    const unit = { id: 'c1p1' };
    expect(step('keep-terms').units(ctx)).toEqual([]);
    expect(await step('names').run(ctx, { id: passage.id })).toMatchObject({ entries: [], relations: [] });
    expect(await step('profiles').run(ctx, unit)).toMatchObject({ changes: [], dropped: {} });
    expect(await step('review').run(ctx, { id: 'cast' })).toEqual(review);
    expect(await step('cards').run(ctx, unit)).toMatchObject({
      unit: 0,
      changes: [{ id: 0, texts: { intro: cardText } }],
      dropped: {},
    });
    const upstreamLines = fakeStepContext(results, () => '{"lines":{}}');
    await linesAiStep().run(upstreamLines, unit);
    expect(await step('lines').run(ctx, unit)).toEqual(
      await linesAiStep().run(
        fakeStepContext(results, () => '{"lines":{}}'),
        unit,
      ),
    );
    const [names, reviewRequest, card, lines] = ctx.requests;
    const oldNames = namesRequest(ctx.subject, passage.text);
    const ties = TIES_SYSTEM.slice(TIES_SYSTEM.indexOf('Use only these types'), TIES_SYSTEM.indexOf('Answer with JSON only'));
    expect(names.system).toContain('Family tie types require blood, marriage or adoption');
    expect(names.system).toContain('Use member_of when the passage identifies a being as one of a named set');
    expect(names.system).toContain('A place may use up to 22 words for what');
    expect(JSON.stringify({ ...names, system: names.system?.replace(/\nFamily tie types[^\n]*\nA place may use[^\n]*/, '') })).toBe(
      JSON.stringify({
        ...oldNames,
        system:
          oldNames.system +
          '\n\n' +
          ties +
          '\nFor a and b use the names or aliases from your own entries, exactly as written there. Use the name when the text identifies the narrator as a person.',
        user:
          oldNames.user +
          '\nAdd "relations": [{"a":"...", "type":"...", "b":"...", "quote":"..."}] to that same JSON object. Use an empty relations list when there are no ties.',
        maxOutputTokens: oldNames.maxOutputTokens + TIES_MAX_OUTPUT_TOKENS,
      }),
    );
    expect(reviewRequest.system).toContain('first and latest descriptions');
    expect(reviewRequest.user).toContain('Advanced cognition / Latest: Could change institutions');
    expect(reviewRequest.user).not.toContain('Exceeds human ability');
    expect(
      JSON.stringify({
        ...reviewRequest,
        system: reviewRequest.system
          ?.split('\nAlso return groupIds', 1)[0]
          .replace('first and latest descriptions', 'what it is where it first appears'),
        user: reviewRequest.user.replace(' / Latest: Could change institutions', ''),
      }),
    ).toBe(JSON.stringify(reviewRequests(merge, text)[0]));
    expect(card.schema).toBeUndefined();
    expect(card.user).toContain('Advanced cognition\nSuperintelligence refers to advanced cognition.');
    expect(card.user).toContain('Exceeds human ability\nAda Vale studied Superintelligence.');
    expect(JSON.stringify(lines)).toBe(JSON.stringify(upstreamLines.requests[0]));
  });
});
