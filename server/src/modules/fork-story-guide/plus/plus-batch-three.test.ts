import { hashOf } from '../../ai-jobs/ai-fingerprint';
import { assembleStoryGuide } from '../../story-guides/pipeline/assemble-step';
import { linesAiStep } from '../../story-guides/pipeline/lines-step';
import { namesRequest } from '../../story-guides/pipeline/names-step';
import { reviewRequests } from '../../story-guides/pipeline/review-step';
import { fakeStepContext, syntheticNames, syntheticText } from '../../story-guides/pipeline/step-context.testing';
import type { StoryNamesResult, StoryProfilesResult } from '../../story-guides/pipeline/story-guide.types';
import { TIES_SYSTEM } from '../../story-guides/pipeline/ties-step';
import { buildCutPairs } from './bench/cut-pairs';
import { createPlusStoryGuidePipeline } from './create-plus-pipeline';
import { plusLinesStep } from './nonfiction-prompts';
import { nonCharacterCardsStep } from './non-character-cards';
import { FICTION_PLUS_TYPE_LINES, FICTION_RELATION_RULES, passageReadStep } from './passage-read';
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
    expect(ctx.requests[0].system).not.toContain('Family tie types');
    expect(ctx.requests[0].user).not.toContain('"relations"');
    const fiction = fakeStepContext(
      { text: { book: { ...text, mode: 'fiction' } } },
      () => JSON.stringify({ ...JSON.parse(reply()), relations: [] }),
      { title: term },
    );
    const fictionResult = (await step.run(fiction, { id: 'c1p1' })) as StoryNamesResult;
    expect(fictionResult.entries.map(({ name }) => name)).not.toContain(term);
  });

  it('keys nonfiction lines on the system prompt it sends', async () => {
    const { results } = fixture('nonfiction');
    const ctx = fakeStepContext(results, () => '{"lines":{}}');
    const step = plusLinesStep();
    const unit = step.units(ctx)[0];
    await step.run(ctx, unit);
    const prompt = ctx.requests[0]?.system;
    expect(prompt).toContain('each cited person');
    expect(step.fingerprint(ctx, unit)).toBe(hashOf(linesAiStep().fingerprint(ctx, unit), prompt));
  });

  it('asks for a cited person’s real-world identity and reason for citation', async () => {
    const { results } = fixture('nonfiction');
    const ctx = fakeStepContext(results, () =>
      JSON.stringify({ profiles: [{ name: person, profile: 'A researcher cited for work on cognition.' }] }),
    );
    expect(await plusProfilesStep().run(ctx, { id: 'c1p1' })).toMatchObject({ profiles: [{ name: person }] });
    expect(ctx.requests[0].system).toContain('who the person is in the world');
    expect(ctx.requests[0].system).not.toContain('character in a novel');
    expect(ctx.requests[0].user).toContain('People:');
  });

  it('chains one-paragraph entries across parts and shows only the first entry at the cut', async () => {
    const { text, raw, merge, review, results } = fixture('nonfiction');
    const entity = merge.entities.find(({ name }) => name === term)!.id;
    const cards = nonCharacterCardsStep();
    const first = fakeStepContext(results, () => JSON.stringify({ cards: [{ id: entity, entry: definition }] }));
    expect(cards.units(first)).toEqual([{ id: 'c1p1' }, { id: 'c1p2' }]);
    const part1 = (await cards.run(first, { id: 'c1p1' })) as StoryProfilesResult;
    expect(part1).toMatchObject({ through: { chapter: 1, part: 1 }, profiles: [{ text: definition }] });
    expect(first.requests[0].system).toContain('at most 100 words');
    expect(first.requests[0].system).toContain('only when the book says so');
    expect(first.requests[0].system).not.toContain('Definition');
    expect(JSON.parse(first.requests[0].user)).toMatchObject({ chapter: null, entries: [{ id: entity, current: null }] });
    const next = fakeStepContext({ ...results, cards: { c1p1: part1 } }, () =>
      JSON.stringify({
        cards: [{ id: entity, entry: `${definition} The book argues this intellect could transform institutions.` }],
      }),
    );
    const part2 = (await cards.run(next, { id: 'c1p2' })) as StoryProfilesResult;
    expect(part2).toMatchObject({ through: { chapter: 1, part: 2 }, profiles: [{ entity }] });
    expect(JSON.parse(next.requests[0].user)).toMatchObject({ entries: [{ id: entity, current: definition }] });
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

  it('pins requests from reused fiction steps and keeps upstream request defaults', async () => {
    const { text, results } = fixture('fiction');
    const subject = fakeStepContext(results).subject;
    const names = namesRequest(subject, text.passages[0].text);
    const read = vi.fn();
    for (const fixes of [true, false]) {
      const ctx = fakeStepContext(results, () => '{"found":[],"entries":[],"relations":[]}');
      ctx.job.models.fast = { connectionId: 1, model: 'test-model', effort: 'high' };
      const step = createPlusStoryGuidePipeline({ read }, { fixes }).steps.find(({ id }) => id === 'names')!;
      await step.run(ctx, { id: text.passages[0].id });
      expect.soft(ctx.requests[0].effort).toBe(fixes ? 'minimal' : 'medium');
      expect(ctx.requests[0].maxOutputTokens).toBe(fixes ? 10096 : names.maxOutputTokens);
    }
  });

  it('keeps the fiction names and review rules and skips the lines pass', async () => {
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
    expect(step('lines').units(ctx)).toEqual([]);
    const [names, reviewRequest, card] = ctx.requests;
    expect(step('names').fingerprint(ctx, { id: passage.id })).toBe('6403ce52b3b2f3ba7b68e7f5829dd09dc34ae4dc92ae9f3b6c041df710dbd4f0');
    const oldNames = namesRequest(ctx.subject, passage.text);
    const ties = TIES_SYSTEM.slice(TIES_SYSTEM.indexOf('Use only these types'), TIES_SYSTEM.indexOf('Answer with JSON only'));
    expect(names.system).toContain('Family tie types require blood, marriage or adoption');
    expect(names.system).toContain('Use member_of when the passage identifies a being as one of a named set');
    expect(names.system).toContain('A place may use up to 22 words for what');
    expect(names.system).toContain('- opposes (people or groups working against each other through the plot');
    for (const type of ['protects', 'distrusts', 'likes, dislikes', 'written_by, designed_by, built_by, founded_by, led_by, discovered_by']) {
      expect(names.system).toContain(`\n- ${type} (`);
    }
    expect(names.system).toContain('opposes is the one exception to "a relationship is a lasting tie');
    expect(names.system).toContain('owns also covers a person or company owning a being');
    expect(names.system).toContain('A relation stated only inside a disguise, cover story, lie or false introduction is not a relation.');
    expect(names.system).toContain('up to 12');
    expect(`${names.system}${names.user}`).not.toContain('empty relations list');
    expect(JSON.stringify({ ...names, system: names.system?.replace(/\nFamily tie types[^\n]*\nA place may use[^\n]*/, '') })).toBe(
      JSON.stringify({
        ...oldNames,
        system:
          oldNames.system +
          '\n\n' +
          ties.replace('Rules:\n', FICTION_PLUS_TYPE_LINES + 'Rules:\n') +
          FICTION_RELATION_RULES +
          '\nFor a and b use the names or aliases from your own entries, exactly as written there. Use the name when the text identifies the narrator as a person. Prefer the name used by people in the story for the narrator entry. Return narratorQuote, the first verbatim sentence that identifies I by the narrator name in this passage, or null. Return narratorSelfName only for a private name the narrator gives themself, grounded as a name or alias in the narrator entry, otherwise null.',
        user: oldNames.user + '\nAdd "relations": [{"a":"...", "type":"...", "b":"...", "quote":"..."}] to that same JSON object.',
        maxOutputTokens: 10096,
        effort: 'minimal',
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
          .replace('first and latest descriptions', 'what it is where it first appears')
          .replace('across the groups.', 'in the entire answer.')
          .replace('an empty "groups" array. Close the JSON after the last array', '{"groups": []}. Close the JSON after the last group'),
        user: reviewRequest.user.replace(' / Latest: Could change institutions', ''),
      }),
    ).toBe(JSON.stringify({ ...reviewRequests(merge, text)[0], maxOutputTokens: 12096, effort: 'minimal' }));
    expect(card.schema).toBeUndefined();
    expect(card.user).toContain('note: Advanced cognition\ntext: Superintelligence refers to advanced cognition.');
    expect(card.user).toContain('note: Exceeds human ability\ntext: Ada Vale studied Superintelligence.');
  });
});
