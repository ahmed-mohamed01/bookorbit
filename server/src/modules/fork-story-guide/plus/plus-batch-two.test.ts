import { Logger } from '@nestjs/common';
import { splitWords } from '../../story-guides/pipeline/name-text';
import type { StoryGuideSubject } from '../../story-guides/pipeline/story-guide-subject';
import { fakeStepContext, syntheticNames, syntheticText } from '../../story-guides/pipeline/step-context.testing';
import type { StoryNamesResult } from '../../story-guides/pipeline/story-guide.types';
import type { StoryTextSource } from '../../story-guides/pipeline/text-step';
import type { CardUnitResult } from './card/card-state';
import { createPlusStoryGuidePipeline } from './create-plus-pipeline';
import { nonCharacterCardsStep } from './non-character-cards';
import { passageReadStep, placePassageTies } from './passage-read';
import { mergePlusNames } from './plus-merge';
import { plusProfilesStep } from './plus-profiles';
import { storyGuidePlusConfig } from './plus.config';
import { applyPlusReview } from './plus-review';

function cast(text: ReturnType<typeof syntheticText>, names: ReturnType<typeof syntheticNames>) {
  const merge = mergePlusNames(text.passages, names);
  const review = applyPlusReview([], merge, text);
  return { text: { book: text }, names: Object.fromEntries(names), merge: { book: merge }, review: { cast: review } };
}

describe('Story Guide Plus batch 2', () => {
  it('reads a passage once and resolves a tie using the merged placement and review', async () => {
    const quote = 'Ada Vale is the mother of Clara';
    const text = syntheticText([[`${quote}. Ada greeted Clara.`]]);
    const context = fakeStepContext({ text: { book: text } }, () =>
      JSON.stringify({
        entries: [
          { name: 'Ada Vale', aliases: ['Ada'], kind: 'character', what: 'A mother' },
          { name: 'Clara', aliases: [], kind: 'character', what: 'Her daughter' },
        ],
        relations: [
          { a: 'Ada', type: 'parent_of', b: 'Clara', literal: true, quote },
          { a: 'Ada', type: 'parent_of', b: 'Clara', literal: true, quote: 'Made up evidence' },
        ],
      }),
    );
    const read = await passageReadStep().run(context, { id: 'c1p1' });
    expect(context.requests).toHaveLength(1);
    expect(context.requests[0].user).not.toContain('"time"');
    expect(context.requests[0].user.split(quote)).toHaveLength(2);
    expect(read).toMatchObject({ entries: [{ name: 'Ada Vale' }, { name: 'Clara' }] });
    const fixture = cast(text, new Map([['c1p1', read as StoryNamesResult]]));
    const withCast = fakeStepContext(fixture);
    const ties = placePassageTies(withCast).get('c1p1');
    expect(ties?.kept).toMatchObject([{ a: 'Ada Vale', b: 'Clara', aEntity: 0, bEntity: 1, quote: { passage: 'c1p1', offset: 0 } }]);
    expect(ties?.dropped).toMatchObject([{ reason: 'quote not in the passage' }]);
    expect(withCast.requests).toHaveLength(0);
  });

  it('keeps skills from a chapter assigned to an earlier strand', async () => {
    const text = syntheticText([['Ada works at the hall.'], ['Ada trained there.', 'Ada was young.', 'Ada was learning.']]);
    const names = syntheticNames(text, { c1p1: [['Ada']], c2p1: [['Ada']], c2p2: [['Ada']], c2p3: [['Ada']] });
    const fixture = cast(text, names);
    const strands = { c1: { note: 'Ada runs the hall' }, c2: { strand: 'new', when: 'before', than: 'A', note: 'Ada as a child' } };
    const line = 'Ada runs the hall.';
    const skills = ['Carpentry: builds cabinets'];
    const ctx = fakeStepContext(
      {
        ...fixture,
        strands,
        profiles: { c1: { unit: 0, era: 'present', changes: [{ id: 0, tier: 'full', appeared: true, texts: { line } }], events: [] } },
      },
      () => JSON.stringify({ people: [{ id: 0, skills, lately: 'She is learning.' }] }),
    );
    const update = await plusProfilesStep().run(ctx, { id: 'c2' });
    expect(update).toMatchObject({ changes: [{ id: 0, add: [{ field: 'skills', text: skills[0], era: 'earlier' }] }], dropped: { era: 1 } });
    expect(ctx.requests).toHaveLength(1);
    expect(ctx.requests[0].system).toContain('before the main story');
    const fresh = fakeStepContext({ ...fixture, strands }, () => JSON.stringify({ people: [{ id: 0, line: 'Ada is an apprentice carpenter.' }] }));
    expect(await plusProfilesStep().run(fresh, { id: 'c2' })).toMatchObject({
      changes: [{ texts: { line: 'Ada is an apprentice carpenter.' } }],
    });
    expect(fresh.requests).toHaveLength(1);
    expect(fresh.requests[0].user).toContain('| new');
  });

  it('chains cards on mentioned chapters, includes small groups, and keeps the previous card after a long reply', async () => {
    const text = syntheticText([['Ada entered Eldermere.', 'Eldermere has a gate.'], ['Ada left.'], ['Ada visited Eldermere and the Watch.']]);
    const names = syntheticNames(text, {
      c1p1: [['Ada'], ['Eldermere', [], 'place', 'A gated city']],
      c1p2: [['Eldermere', [], 'place']],
      c2p1: [['Ada']],
      c3p1: [['Ada'], ['Eldermere', [], 'place'], ['the Watch', [], 'group', 'Local guards']],
    });
    const fixture = cast(text, names);
    const id = fixture.merge.book.entities.find(({ name }) => name === 'Eldermere')!.id;
    const maxCard = Array(45).fill('word').join(' ');
    const first = fakeStepContext(fixture, () => JSON.stringify({ cards: [{ id, intro: maxCard, role: 'where the main story takes place' }] }));
    const cards = nonCharacterCardsStep();
    expect(cards.units(first)).toEqual([{ id: 'c1' }, { id: 'c3' }]);
    const previous = (await cards.run(first, { id: 'c1' })) as CardUnitResult;
    expect(previous).toMatchObject({ unit: 0, changes: [{ id, texts: { intro: maxCard } }] });
    const next = fakeStepContext({ ...fixture, cards: { c1: previous } }, (request) =>
      JSON.stringify({ cards: request.system.includes('Kind: place') ? [{ id, intro: maxCard + ' too' }] : [] }),
    );
    const dropped = (await cards.run(next, { id: 'c3' })) as CardUnitResult;
    expect(dropped).toMatchObject({ unit: 2, dropped: { 'too-long': 1 } });
    expect(dropped.changes[0].texts).toBeUndefined();
    const sentences = 'Eldermere is a river town. Its ' + Array(49).fill('word').join(' ') + '.';
    const long = fakeStepContext({ ...fixture, cards: { c1: previous } }, (request) =>
      JSON.stringify({ cards: request.system.includes('Kind: place') ? [{ id, intro: sentences }] : [] }),
    );
    const trimmed = (await cards.run(long, { id: 'c3' })) as CardUnitResult;
    expect(trimmed.dropped).toEqual({});
    expect(splitWords(trimmed.changes[0].texts!.intro).length).toBeLessThanOrEqual(45);
    expect(trimmed.changes[0].texts!.intro.endsWith('.')).toBe(true);
    expect(next.requests[0].user).toContain(`intro: ${maxCard}`);
    expect(next.requests[1].user).toMatch(/\[\d+\] the Watch \| brief/);
  });

  it('reads the optional cut from the typed config and accepts section zero', () => {
    try {
      vi.stubEnv('STORY_GUIDE_SNAPSHOT_THROUGH_SECTION', undefined);
      expect(storyGuidePlusConfig()).toHaveProperty('throughSection', undefined);
      vi.stubEnv('STORY_GUIDE_SNAPSHOT_THROUGH_SECTION', '0');
      expect(storyGuidePlusConfig()).toHaveProperty('throughSection', 0);
      vi.stubEnv('STORY_GUIDE_SNAPSHOT_THROUGH_SECTION', '-1');
      expect(() => storyGuidePlusConfig()).toThrow(RangeError);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('runs the cut under the full source key and logs the cut only in the text step', async () => {
    const sections = ['Ada stayed.', 'Ada left.'].map((text, s) => ({
      s,
      title: null,
      chars: text.length,
      h: 'hash',
      words: 2,
      start: 0,
      end: text.length,
    }));
    const book: Awaited<ReturnType<StoryTextSource['read']>>['book'] = {
      kind: 'epub',
      languages: ['en'],
      sections: ['Ada stayed.', 'Ada left.'].map((text, index) => ({
        text,
        index,
        blocks: [0],
        titles: [],
        hash: 'hash',
        linear: true,
        error: null,
      })),
    };
    const source: StoryTextSource = { read: vi.fn().mockResolvedValue({ book, sections, key: 'key' }) };
    const pipeline = createPlusStoryGuidePipeline(source, { throughSection: 0, cards: false });
    const logger = vi.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    try {
      const ctx = fakeStepContext({}, undefined, { text: { sections, words: 4, language: 'en' } as StoryGuideSubject['text'] });
      const step = pipeline.steps[0];
      const result = (await step.run(ctx, { id: 'book' })) as ReturnType<typeof syntheticText>;
      expect(result).toMatchObject({ key: 'key', chapters: [{ s: 0 }], passages: [{ s: 0 }] });
      const built = cast(result, syntheticNames(result, { c1p1: [['Ada']] }));
      expect(await pipeline.assemble({ ...fakeStepContext(built, undefined, ctx.subject), coverage: 1, format: 1 })).toMatchObject({
        textKey: 'key',
        pipeline: pipeline.name,
        coverage: 0.5,
        sections: [{ s: 0 }],
      });
      expect(logger.mock.calls.filter(([message]) => String(message).includes('story_guide.snapshot'))).toHaveLength(1);
      expect(pipeline.steps.some(({ id }) => id === 'cards')).toBe(false);
      const full = createPlusStoryGuidePipeline(source, { cards: false });
      expect(full.name).toMatch(/\.p27$/);
      expect(createPlusStoryGuidePipeline(source).name.length).toBeLessThanOrEqual(40);
      expect(pipeline.name).not.toBe(full.name);
    } finally {
      logger.mockRestore();
    }
  });
});

it('drops figurative family and unmarked parental relations while replaying legacy passage data', async () => {
  const quote = 'Ada called her wards Clara and Nessa her daughters';
  const text = syntheticText([[`${quote}. Ada taught Clara navigation.`]]);
  const entries = ['Ada', 'Clara', 'Nessa'].map((name) => ({ name, aliases: [], kind: 'character', what: 'Sailor' }));
  const relations = [
    { a: 'Ada', b: 'Clara', type: 'relative_of', quote, literal: false },
    { a: 'Ada', b: 'Nessa', type: 'parent_of', quote },
    { a: 'Ada', b: 'Clara', type: 'teaches', quote: 'Ada taught Clara navigation' },
  ];
  const ctx = fakeStepContext({ text: { book: text } }, () => JSON.stringify({ entries, relations }));
  const read = (await passageReadStep().run(ctx, { id: 'c1p1' })) as StoryNamesResult & { literalRelations?: true };
  const fixture = cast(text, new Map([['c1p1', read]]));
  expect(ctx.requests[0].system).toContain('"literal":true');
  expect(ctx.requests[0].system).toContain('Mira, one of the Seven Winds');
  expect(
    placePassageTies(fakeStepContext(fixture))
      .get('c1p1')
      ?.kept.map(({ type }) => type),
  ).toEqual(['teaches']);
  delete read.literalRelations;
  expect(
    placePassageTies(fakeStepContext(fixture))
      .get('c1p1')
      ?.kept.map(({ type }) => type),
  ).toEqual(['relative_of', 'parent_of', 'teaches']);
});
