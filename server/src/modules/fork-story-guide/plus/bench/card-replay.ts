import assert from 'node:assert/strict';
import { isDeepStrictEqual } from 'node:util';
import { gunzipSync } from 'node:zlib';
import type { AiJobModels, AiJobSkipReason, ForkStoryGuidePayload } from '@bookorbit/types';
import { AiUnitSkipped, type AiAssembleContext, type AiRunContext, type AiStep } from '../../../ai-jobs/ai-feature';
import { AiError } from '../../../ai/ai-client.types';
import { linesUnits } from '../../../story-guides/pipeline/lines-step';
import { mergeResult, reviewResult, textResult } from '../../../story-guides/pipeline/step-context';
import { storyLexicon } from '../../../story-guides/pipeline/story-lexicon';
import type { StoryGuideSubject } from '../../../story-guides/pipeline/story-guide-subject';
import { peopleCardStep } from '../card/people-step';
import { worldCardStep } from '../card/world-step';
import type { CardUnitResult } from '../card/card-state';
import type { CardStepContext } from '../card/card-step';
import { guiseVerdicts } from '../guises';
import { createPlusStoryGuidePipeline } from '../create-plus-pipeline';
import type { PlusStoryGuidePayload } from '../passage-count';
import { mergePlusNames } from '../plus-merge';
import { applyPlusReview, type PlusReviewResult } from '../plus-review';
import { narratedView } from '../narrator-step';
import { orderedNamesResults } from '../ordered-names';
import { plusTextResult } from '../plus-mode';
import { seriesIdentity, seriesView } from '../series/series-identity';
import type { ClosingState } from '../series/series-state';
import { MAX_CLOSING_BYTES, type StoredClosing } from '../series/series-state.repository';

export interface StoredStep {
  step: string;
  unit: string;
  outcome?: string;
  skipReason?: AiJobSkipReason;
  result: unknown;
}

export interface ReplaySource {
  path?: string;
  raw?: [number, string][];
}

export function replayResults(steps: readonly StoredStep[]) {
  const results = new Map<string, Map<string, unknown>>();
  for (const { step, unit, outcome, result } of steps) {
    if (outcome && outcome !== 'ok') continue;
    let units = results.get(step);
    if (!units) results.set(step, (units = new Map()));
    assert(!units.has(unit), `Duplicate stored result for ${step}/${unit}`);
    units.set(unit, result);
  }
  return results;
}

export function replaySeed(steps: readonly StoredStep[]): ClosingState {
  const closing = replayResults(steps).get('closing')?.get('book') as StoredClosing | null | undefined;
  assert(closing?.compressed, 'Seed export is missing closing/book');
  const seed = JSON.parse(
    gunzipSync(Buffer.from(closing.compressed, 'base64'), { maxOutputLength: MAX_CLOSING_BYTES }).toString('utf8'),
  ) as ClosingState;
  assert(seed.v === 1, 'Unsupported seed closing state version');
  return seed;
}

function savedReplies(saved: CardUnitResult, label: string): NonNullable<CardStepContext['completeCard']> {
  assert(
    Array.isArray(saved.raw) && saved.raw.every((group) => Array.isArray(group) && group.every((reply) => typeof reply === 'string')),
    `Missing raw model replies for ${label}`,
  );
  assert(!saved.rawKeys || saved.rawKeys.length === saved.raw.length, `Invalid reply keys for ${label}`);
  const groups = new Map(saved.rawKeys?.map((key, index) => [key, [...saved.raw[index]]]));
  const cutShort = new Set(saved.rawKeys?.filter((_, index) => saved.raw[index].length === 0));
  let next = 0;
  // eslint-disable-next-line @typescript-eslint/require-await
  return async (key) => {
    if (!saved.rawKeys && !groups.has(key) && next < saved.raw.length) groups.set(key, [...saved.raw[next++]]);
    const replies = groups.get(key);
    if (!replies && !key.startsWith('portrait:') && !key.startsWith('describe:')) throw new Error(`Missing stored answer for ${label} (${key})`);
    const reason = saved.rawSkips?.[key];
    if (reason) throw new AiUnitSkipped(reason);
    if (cutShort.has(key)) throw new AiError('too-long', 'cut short');
    const text = replies?.shift();
    if (text === undefined) throw new AiUnitSkipped('invalid-json');
    return { text, usage: { input: 0, output: 0 }, finish: 'stop', model: 'replay' };
  };
}

export async function replayCardPayload(
  stored: readonly StoredStep[],
  payload: ForkStoryGuidePayload,
  raw: ReadonlyMap<number, string>,
  rebuildGuises = false,
  seed?: ClosingState,
): Promise<PlusStoryGuidePayload> {
  const data = replayResults(stored);
  const empty = new Map();
  const results = (step: string) => data.get(step) ?? empty;
  const skipped = new Map<string, Map<string, AiJobSkipReason>>();
  for (const row of stored) {
    if (row.outcome !== 'skipped') continue;
    let units = skipped.get(row.step);
    if (!units) skipped.set(row.step, (units = new Map()));
    units.set(row.unit, row.skipReason ?? 'refused');
  }
  const text = textResult({ results });
  mergeResult({ results });
  const review = reviewResult({ results });
  if (rebuildGuises && results('guises').size) {
    const lexicon = storyLexicon(payload.language);
    const merge = mergePlusNames(text.passages, orderedNamesResults({ results }), lexicon, false, guiseVerdicts(results('guises')));
    data.set('merge', new Map([['book', merge]]));
    data.set(
      'review',
      new Map([
        [
          'cast',
          applyPlusReview(
            review.groups,
            merge,
            text,
            lexicon,
            new Set((review as PlusReviewResult).groupIds),
            new Set((review as PlusReviewResult).characterIds),
          ),
        ],
      ]),
    );
  }
  assert(text.key === payload.textKey, 'The payload and text step have different text keys');
  assert(plusTextResult({ results }).mode !== 'nonfiction', 'Card replay requires a fiction Plus build');
  for (const { s } of text.chapters) assert(raw.has(s), `Missing original section text for spine index ${s}`);

  const savedPeople = results('profiles') as ReadonlyMap<string, CardUnitResult>;
  // Exports from before the openings step hold their replies in the people results.
  const savedOpenings = (results('openings').size ? results('openings') : savedPeople) as ReadonlyMap<string, CardUnitResult>;
  const savedWorld = results('cards') as ReadonlyMap<string, CardUnitResult>;
  const cardResults = [...savedPeople.values(), ...savedWorld.values()];
  const focus = cardResults.find(({ benchFocus }) => benchFocus)?.benchFocus ?? [];
  for (const saved of cardResults) {
    assert(isDeepStrictEqual(saved.benchFocus ?? [], focus), 'Stored card results have different bench focus settings');
  }
  const cut = /^cut[0-9a-z]+\.([01])\./.exec(payload.pipeline);
  const worldEnabled = cut ? cut[1] === '1' : /\.ca\d+\./.test(payload.pipeline) || savedWorld.size > 0;
  const subject = {
    key: payload.textKey,
    bookId: 0,
    text: { sections: payload.sections, language: payload.language },
  } as StoryGuideSubject;
  if (seed) {
    const series = payload.series;
    assert(series?.role === 'main', 'Seeded replay requires a main-line series payload');
    assert(results('series').has('book'), 'Missing series/book. Export the complete seeded job.');
    subject.seed = seed;
    const { position, index, prev, gaps, gapThrough } = series;
    subject.volume = { seriesId: seed.volume.seriesId, role: 'main', position, index, prev, gaps, gapThrough };
  }
  const models: AiJobModels = {};
  for (const slot of ['fast', 'careful'] as const) {
    const model = payload.models[slot];
    if (model) models[slot] = { model, connectionId: 0 };
  }
  const ctx: AiAssembleContext<StoryGuideSubject> = {
    job: {
      id: 'replay',
      feature: 'story-guides',
      kind: 'build',
      subjectKey: subject.key,
      subjectRef: { type: 'book-file', id: 0 },
      generation: 0,
      models,
    },
    subject,
    results,
    skipped: (step) => skipped.get(step) ?? empty,
    signal: new AbortController().signal,
    coverage: payload.coverage,
    format: payload.format,
  };

  const narrated = narratedView();
  const series = seriesView();
  const cardContext = <T extends AiRunContext<StoryGuideSubject>>(context: T): T => {
    if (!seed) return narrated(context);
    return series(narrated(context, seriesIdentity(context)?.returningNarrator));
  };
  async function run(step: string, runner: Pick<AiStep<StoryGuideSubject>, 'run'>, saved: ReadonlyMap<string, CardUnitResult>, units: string[]) {
    const replayed = new Map<string, unknown>();
    data.set(step, replayed);
    const known = new Set(units);
    for (const id of saved.keys()) assert(known.has(id), `Stored ${step}/${id} has no current card unit`);
    for (const id of units) {
      const result = saved.get(id);
      if (!result) continue;
      const replay: CardStepContext = {
        ...ctx,
        step,
        model: null,
        // eslint-disable-next-line @typescript-eslint/require-await
        complete: async () => {
          throw new Error('Replay requires a stored model answer');
        },
        completeCard: savedReplies(result, `${step}/${id}`),
      };
      try {
        replayed.set(id, await runner.run(cardContext(replay), { id }));
      } catch (error) {
        if (!(error instanceof AiUnitSkipped)) throw error;
      }
    }
  }

  const people = peopleCardStep(focus);
  const units = linesUnits(text).units.map(({ id }) => id);
  await run('profiles', people, savedPeople, units);
  await run('openings', people.openings, savedOpenings, units);
  const world = worldCardStep(focus);
  // Older world requests used different eligibility and had no separate timeline role.
  if (worldEnabled && [...savedWorld.values()].some(({ timelineRoles }) => timelineRoles))
    await run(
      'cards',
      world,
      savedWorld,
      world.units(cardContext(ctx)).map(({ id }) => id),
    );
  const pipeline = createPlusStoryGuidePipeline(
    {
      // eslint-disable-next-line @typescript-eslint/require-await
      async read() {
        return {
          key: payload.textKey,
          sections: subject.text.sections,
          book: {
            kind: 'epub',
            languages: [payload.language],
            sections: [...raw].map(([index, text]) => ({ index, text, linear: true, titles: [], blocks: [], hash: '', error: null })),
          },
        };
      },
    },
    { cards: worldEnabled, benchFocus: focus },
  );
  const replayed = (await pipeline.assemble(ctx)) as PlusStoryGuidePayload;
  const originalTies = new Map(payload.ties.map((tie) => [tie.key, tie]));
  const ties = replayed.ties.map((replayed) => {
    const tie = { ...replayed };
    const original = originalTies.get(tie.key);
    if (original?.earlier) tie.earlier = original.earlier;
    else delete tie.earlier;
    if (original?.until) tie.until = original.until;
    else delete tie.until;
    return tie;
  });
  return {
    ...replayed,
    ties,
    pipeline: payload.pipeline,
    builtAt: payload.builtAt,
    ...(replayed.chronicle && { chronicle: { ...replayed.chronicle, basis: payload.builtAt } }),
  };
}
