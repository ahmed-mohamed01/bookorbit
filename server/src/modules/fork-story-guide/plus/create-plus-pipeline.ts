import { Logger } from '@nestjs/common';
import { hashOf } from '../../ai-jobs/ai-fingerprint';
import type { StoryGuidePayloadV1 } from '@bookorbit/types';
import { StoryAnchors } from '../../story-guides/pipeline/anchors';
import { createStoryGuidePipeline, storyGuidePipelineName } from '../../story-guides/pipeline/create-pipeline';
import { nameKey } from '../../story-guides/pipeline/name-text';
import { mergeResult, reviewResult, textResult } from '../../story-guides/pipeline/step-context';
import type { StoryGuidePipeline } from '../../story-guides/pipeline/story-guide-pipeline';
import type { StoryGuideSubject } from '../../story-guides/pipeline/story-guide-subject';
import type { StoryTextSource } from '../../story-guides/pipeline/text-step';
import type { AiStep } from '../../ai-jobs/ai-feature';
import { addFictionCards, addNonfictionCards, composeFictionCards } from './card/assemble-cards';
import type { CardUnitResult } from './card/card-state';
import { plusLinesStep } from './nonfiction-prompts';
import { plusTextResult, plusTextStep, type ReadBookKnowledgeMode } from './plus-mode';
import { keepNonfictionTermsStep, retainedTermsView } from './keep-nonfiction-terms';
import { nonCharacterCardsStep } from './non-character-cards';
import { passageReadStep, placePassageTies } from './passage-read';
import { snapshotStoryTextSource } from './snapshot-source';
import { nonCharacterLines } from './non-character-lines';
import { passageCounts, type PlusStoryGuidePayload } from './passage-count';
import { guisesStep } from './guises';
import { plusMergeStep } from './plus-merge';
import { strandTimeline, strandsStep } from './strands';
import { plusProfilesStep } from './plus-profiles';
import { plusReviewStep, type PlusJoin } from './plus-review';

// Pipeline names fit the job and artifact columns, which hold 40 characters.
const PLUS_VERSION_PREFIX = /^(x\d+)\.?(te\d+)\.?(na\d+)(?:\.?(gu\d+))?\.?(me\d+)\./;

const PLUS_VERSION_CARD_STEPS = /(\.st\d+)\.?(re\d+)\.?(li\d+)\.?(pr\d+)\.?(su\d+)\./;
const LEGACY_CARD_STEPS = /\.(re\d+)\.?(li\d+)\.?(pr\d+)\.?(su\d+)\./;

export function expandPlusVersionPrefix(name: string): string {
  if (!PLUS_VERSION_PREFIX.test(name) || !/\.p\d+$/.test(name)) return name;
  return name
    .replace(
      PLUS_VERSION_PREFIX,
      (_prefix, x: string, text: string, names: string, guises: string | undefined, merge: string) =>
        [x, text, names, guises, merge].filter(Boolean).join('.') + '.',
    )
    .replace(PLUS_VERSION_CARD_STEPS, '$1.$2.$3.$4.$5.')
    .replace(LEGACY_CARD_STEPS, '.$1.$2.$3.$4.');
}

export interface PlusPipeline extends StoryGuidePipeline {
  name: string;
}

export function createPlusStoryGuidePipeline(
  source: StoryTextSource,
  {
    fixes = true,
    cards = true,
    throughSection,
    readSavedMode,
    benchFocus = [],
  }: { fixes?: boolean; cards?: boolean; throughSection?: number; readSavedMode?: ReadBookKnowledgeMode; benchFocus?: readonly string[] } = {},
): PlusPipeline {
  const snapshot = throughSection === undefined ? source : snapshotStoryTextSource(source, throughSection, { preserveKey: true });
  const upstream = createStoryGuidePipeline(snapshot);
  if (!fixes) return { ...upstream, name: storyGuidePipelineName(upstream.steps, upstream.assembleVersion) };
  const logger = new Logger('StoryGuidePlus');
  const retained = retainedTermsView();
  const useRetained = (step: AiStep<StoryGuideSubject>): AiStep<StoryGuideSubject> => ({
    ...step,
    dependsOn: [...new Set([...step.dependsOn, 'review', 'keep-terms'])],
    units: (ctx) => step.units(retained(ctx)),
    fingerprint: (ctx, unit) => step.fingerprint(retained(ctx), unit),
    run: (ctx, unit) => step.run(retained(ctx), unit),
  });
  const keep = keepNonfictionTermsStep();
  const strands = strandTimeline();
  const replacements = [
    plusTextStep(upstream.steps[0], readSavedMode),
    passageReadStep(),
    plusMergeStep(),
    plusReviewStep(),
    plusLinesStep(),
    plusProfilesStep(benchFocus),
  ];
  const steps = upstream.steps
    .filter(({ id }) => id !== 'ties')
    .flatMap((step) => {
      const plus = replacements.find(({ id }) => id === step.id) ?? step;
      if (step.id === 'merge') return [guisesStep(), plus, strandsStep()];
      if (step.id === 'review') return [plus, keep];
      return [['lines', 'profiles', 'summaries'].includes(step.id) ? useRetained(plus) : plus];
    });
  if (cards) steps.push(useRetained(nonCharacterCardsStep(benchFocus)));
  if (throughSection !== undefined) {
    const text = steps[0];
    steps[0] = {
      ...text,
      fingerprint: (ctx, unit) => hashOf(text.fingerprint(ctx, unit), throughSection, ctx.job.id),
      async run(ctx, unit) {
        logger.log(`[story_guide.snapshot] [start] jobId=${ctx.job.id} throughSection=${throughSection} - applying text cut`);
        return text.run(ctx, unit);
      },
    };
  }
  const assembleVersion = upstream.assembleVersion + 8;
  const baseName = storyGuidePipelineName(
    steps.filter((step) => step !== keep),
    assembleVersion,
  )
    .replace(/\.as\d+$/, `.p${assembleVersion}`)
    .replace(PLUS_VERSION_PREFIX, '$1$2$3$4$5.')
    .replace(PLUS_VERSION_CARD_STEPS, '$1$2$3$4$5.');
  const pipeline = throughSection === undefined ? baseName : `cut${throughSection.toString(36)}.${Number(cards)}.${hashOf(baseName).slice(0, 12)}`;
  return {
    ...upstream,
    steps,
    assembleVersion,
    name: pipeline,
    async assemble(build): Promise<PlusStoryGuidePayload> {
      const started = Date.now();
      const ctx = retained(build);
      const text = textResult(ctx);
      const merge = mergeResult(ctx);
      const review = reviewResult(ctx);
      const nonfiction = plusTextResult(build).mode === 'nonfiction';
      const world = cards ? ctx.results('cards') : new Map<string, unknown>();
      const fiction = nonfiction
        ? null
        : composeFictionCards(
            text,
            merge,
            review,
            [...ctx.results('profiles').values(), ...world.values()] as CardUnitResult[],
            cards,
            ctx.subject.text.language,
            strands(ctx),
            benchFocus,
          );
      const lines = new Map(fiction?.lines ?? ctx.results('lines'));
      const profiles = new Map(fiction?.profiles ?? ctx.results('profiles'));
      if (nonfiction) {
        for (const [id, result] of nonCharacterLines(text, merge, review)) lines.set(`plus-${id}`, result);
        for (const [id, result] of world) profiles.set(`cards-${id}`, result);
      }
      const ties = placePassageTies(ctx);
      const { text: sourceText } = ctx.subject;
      const sections = throughSection === undefined ? sourceText.sections : sourceText.sections.filter(({ s }) => s <= throughSection);
      const subject = { ...ctx.subject, text: { ...sourceText, sections } };
      const words = throughSection === undefined ? sourceText.words : sections.reduce((total, section) => total + section.words, 0);
      const coverage = sourceText.words > 0 ? ctx.coverage * Math.min(1, words / sourceText.words) : ctx.coverage;
      const outputs = new Map<string, ReadonlyMap<string, unknown>>([
        ['lines', lines],
        ['profiles', profiles],
        ['ties', ties],
      ]);
      const raw = new Map<number, string>();
      const assembler = fiction
        ? createStoryGuidePipeline({
            async read(file) {
              const input = await snapshot.read(file);
              for (const { index, text } of input.book.sections) raw.set(index, text);
              return input;
            },
          })
        : upstream;
      const payload = (await assembler.assemble({
        ...ctx,
        subject,
        coverage,
        results: (step) => outputs.get(step) ?? ctx.results(step),
      })) as StoryGuidePayloadV1;
      if (nonfiction) {
        logger.log(
          `[story_guide.plus_retention] [end] jobId=${ctx.job.id} bookId=${ctx.subject.bookId} durationMs=${Date.now() - started} kept=${review.cast.length} dropped=${reviewResult(build).cast.length - review.cast.length} - retained nonfiction entries assembled`,
        );
      }
      const counts = passageCounts(merge, review);
      const chapterSections = new Map(text.chapters.map(({ number, s }) => [number, s]));
      const endJoins = new Map(
        (review.joins as PlusJoin[])
          .filter((join) => join.endOfChapter)
          .map((join) => [nameKey(merge.entities[join.member].name), chapterSections.get(join.chapter)!]),
      );
      const dated: PlusStoryGuidePayload = {
        ...payload,
        pipeline,
        entities: payload.entities.map((entity) => ({
          ...entity,
          passageCount: counts.get(nameKey(entity.name))!,
          joins: entity.joins.map((join) => {
            const s = endJoins.get(nameKey(join.name));
            return s === undefined ? join : { ...join, at: { s, end: true as const } };
          }),
        })),
      };
      return fiction ? addFictionCards(dated, fiction, merge, new StoryAnchors(text, raw), ties.values()) : addNonfictionCards(dated);
    },
  };
}
