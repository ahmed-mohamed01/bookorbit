import { Logger } from '@nestjs/common';
import { sanitizeLogValue } from '../../../common/utils/log-sanitize.utils';
import { hashOf } from '../../ai-jobs/ai-fingerprint';
import type { StoryGuidePayloadV1 } from '@bookorbit/types';
import { StoryAnchors } from '../../story-guides/pipeline/anchors';
import { createStoryGuidePipeline, storyGuidePipelineName } from '../../story-guides/pipeline/create-pipeline';
import { nameKey } from '../../story-guides/pipeline/name-text';
import { mergeResult, reviewResult, textResult } from '../../story-guides/pipeline/step-context';
import type { StoryGuidePipeline } from '../../story-guides/pipeline/story-guide-pipeline';
import type { StoryGuideSubject } from '../../story-guides/pipeline/story-guide-subject';
import type { StoryTextSource } from '../../story-guides/pipeline/text-step';
import type { AiRunContext, AiStep } from '../../ai-jobs/ai-feature';
import { addFictionCards, addNonfictionCards, composeFictionCards } from './card/assemble-cards';
import type { CardUnitResult } from './card/card-state';
import { plusLinesStep } from './nonfiction-prompts';
import { plusTextResult, plusTextStep, type ReadBookKnowledgeMode } from './plus-mode';
import { keepNonfictionTermsStep, retainedTermsView } from './keep-nonfiction-terms';
import { nonCharacterCardsStep } from './non-character-cards';
import { passageReadStep, placePassageTies } from './passage-read';
import { splitPlusTies } from './fiction-ties';
import { fictionPlusTieType, nonfictionLinkType } from './fork-tie-types';
import { linkEvidence, nonfictionLinks, nonfictionLinksStep } from './nonfiction-links';
import { capConceptLinks, placePlusTies, plusTieEvidence, resolveFictionTies, resolveNonfictionLinks, shipPlusTies } from './plus-ties';
import { snapshotStoryTextSource } from './snapshot-source';
import { nonCharacterLines } from './non-character-lines';
import { passageCounts, type PlusStoryGuidePayload } from './passage-count';
import { guisesStep } from './guises';
import { plusMergeStep } from './plus-merge';
import { strandTimeline, strandsStep } from './strands';
import { plusProfilesStep } from './plus-profiles';
import { narratorAnchors, type PlusNarratorReview } from './narrator-ledger';
import { oftenTogether } from './often-together';
import { storyLexicon } from '../../story-guides/pipeline/story-lexicon';
import { identityStep, narratedView, narratorStep } from './narrator-step';
import { plusSummariesStep } from './plus-summaries';
import { plusReviewStep, type PlusJoin } from './plus-review';

// Pipeline names fit the job and artifact columns, which hold 40 characters.
const PLUS_VERSION_PREFIX = /^(x\d+)\.?(te\d+)\.?(na\d+)(?:\.?(gu\d+))?\.?(me\d+)\./;

const PLUS_VERSION_CARD_STEPS = /(\.st\d+)\.?(re\d+)\.?(li\d+)\.?(pr\d+)\.?(su\d+)\./;
// Keep new slots at the end so earlier packed names still expand.
const PACKED_STEPS = ['te', 'na', 'gu', 'me', 're', 'po', 'id', 'st', 'li', 'pr', 'su', 'nf', 'ke'] as const;
const LEGACY_CARD_STEPS = /\.(re\d+)\.?(li\d+)\.?(pr\d+)\.?(su\d+)\./;

export function expandPlusVersionPrefix(name: string): string {
  const packed = /^(x\d+)\.v([a-z0-9]{22}(?:[a-z0-9]{2}){0,2})(\.ca\d+)?(\.p\d+)$/.exec(name);
  if (packed) {
    const [, extraction, versions, cards = '', assembly] = packed;
    return (
      [
        extraction,
        ...PACKED_STEPS.slice(0, versions.length / 2).map((key, index) => key + parseInt(versions.slice(index * 2, index * 2 + 2), 36)),
      ].join('.') +
      cards +
      assembly
    );
  }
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

function assemblyPhase<T>(
  logger: Logger,
  ctx: AiRunContext<StoryGuideSubject>,
  phase: 'ties' | 'retention' | 'links',
  run: () => T,
  counts: (result: T) => string,
): T {
  const event = `[story_guide.plus_${phase}]`;
  const ids = `jobId=${ctx.job.id} bookId=${ctx.subject.bookId}`;
  const started = Date.now();
  logger.log(`${event} [start] ${ids} - assembling ${phase}`);
  try {
    const result = run();
    const outcome = counts(result);
    logger.log(`${event} [end] ${ids} durationMs=${Date.now() - started} ${outcome} - assembled ${phase}`);
    return result;
  } catch (error) {
    const errorClass = error instanceof Error ? error.name : 'UnknownError';
    const message = sanitizeLogValue(error instanceof Error ? error.message : String(error));
    logger.warn(`${event} [fail] ${ids} durationMs=${Date.now() - started} errorClass=${errorClass} error="${message}" - assembly failed`);
    throw error;
  }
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
  const narrated = narratedView();
  const withNarration = (step: AiStep<StoryGuideSubject>): AiStep<StoryGuideSubject> => ({
    ...step,
    dependsOn: [...new Set([...step.dependsOn, 'review', 'identity'])],
    units: (ctx) => step.units(narrated(ctx)),
    fingerprint: (ctx, unit) => step.fingerprint(narrated(ctx), unit),
    run: (ctx, unit) => step.run(narrated(ctx), unit),
  });
  const strands = strandTimeline();
  const replacements = [
    plusTextStep(upstream.steps[0], readSavedMode),
    passageReadStep(),
    plusMergeStep(),
    plusReviewStep(),
    plusLinesStep(),
    plusProfilesStep(benchFocus),
    plusSummariesStep(),
  ];
  const steps = upstream.steps
    .filter(({ id }) => id !== 'ties')
    .flatMap((step) => {
      const plus = replacements.find(({ id }) => id === step.id) ?? step;
      if (step.id === 'merge') return [guisesStep(), plus];
      if (step.id === 'review') return [plus, narratorStep(), identityStep(), withNarration(strandsStep()), keep, useRetained(nonfictionLinksStep())];
      return [['lines', 'profiles', 'summaries'].includes(step.id) ? withNarration(useRetained(plus)) : plus];
    });
  if (cards) steps.push(withNarration(useRetained(nonCharacterCardsStep(benchFocus))));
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
  const assembleVersion = upstream.assembleVersion + 19;
  const extraction = storyGuidePipelineName([], assembleVersion).split('.')[0];
  const versions = new Map(steps.map(({ id, version }) => [id.slice(0, 2), version]));
  const packed = PACKED_STEPS.map((key) => versions.get(key)!.toString(36).padStart(2, '0')).join('');
  const baseName = `${extraction}.v${packed}${cards ? `.ca${versions.get('ca')}` : ''}.p${assembleVersion}`;
  const pipeline = throughSection === undefined ? baseName : `cut${throughSection.toString(36)}.${Number(cards)}.${hashOf(baseName).slice(0, 12)}`;
  return {
    ...upstream,
    steps,
    assembleVersion,
    name: pipeline,
    async assemble(build): Promise<PlusStoryGuidePayload> {
      const mode = plusTextResult(build).mode ?? 'fiction';
      const nonfiction = mode === 'nonfiction';
      const retainedBuild = nonfiction
        ? assemblyPhase(
            logger,
            build,
            'retention',
            () => retained(build),
            (ctx) => {
              const kept = reviewResult(ctx).cast.length;
              return `kept=${kept} dropped=${reviewResult(build).cast.length - kept}`;
            },
          )
        : build;
      const ctx = narrated(retainedBuild);
      const text = textResult(ctx);
      const merge = mergeResult(ctx);
      const review = reviewResult(ctx);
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
      const checked = assemblyPhase(
        logger,
        ctx,
        'ties',
        () => placePassageTies(ctx),
        (results) => {
          const evidence: Record<string, number> = {};
          let dropped = 0;
          let kept = 0;
          for (const result of results.values()) {
            dropped += result.dropped.length;
            kept += result.kept.length;
            for (const tie of result.kept) {
              const level = (tie as { evidence?: string }).evidence ?? 'unknown';
              evidence[level] = (evidence[level] ?? 0) + 1;
            }
          }
          return [`kept=${kept} dropped=${dropped}`, ...Object.entries(evidence).map(([level, count]) => `evidence_${level}=${count}`)].join(' ');
        },
      );
      const { upstream: ties, plus: plusTies } = splitPlusTies(checked);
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
      const assembler = createStoryGuidePipeline({
        async read(file) {
          const input = await snapshot.read(file);
          for (const { index, text } of input.book.sections) raw.set(index, text);
          return input;
        },
      });
      if (fiction) outputs.set('merge', new Map([['book', narratorAnchors(merge, review as PlusNarratorReview, text)]]));
      const payload = (await assembler.assemble({
        ...ctx,
        subject,
        coverage,
        results: (step) => outputs.get(step) ?? ctx.results(step),
      })) as StoryGuidePayloadV1;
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
        mode,
        entities: payload.entities.map((entity) => ({
          ...entity,
          passageCount: counts.get(nameKey(entity.name))!,
          joins: entity.joins.map((join) => {
            const s = endJoins.get(nameKey(join.name));
            return s === undefined ? join : { ...join, at: { s, end: true as const } };
          }),
        })),
      };
      const anchors = new StoryAnchors(text, raw);
      const placeOn = { text, merge, review, payload: dated };
      const together = assemblyPhase(
        logger,
        ctx,
        'links',
        () => oftenTogether({ ...placeOn, anchors, lexicon: storyLexicon(ctx.subject.text.language) }),
        ({ mentions, pairs, links }) => `mentions=${mentions} pairs=${pairs} links=${links.length}`,
      );
      if (!fiction) {
        const placed = placePlusTies(
          nonfictionLinks(ctx).map((link) => ({ ...link, evidence: linkEvidence(link, merge) })),
          placeOn,
        );
        const links = capConceptLinks(
          resolveNonfictionLinks(shipPlusTies(placed, nonfictionLinkType, dated, anchors)),
          plusTieEvidence(placed, nonfictionLinkType),
          dated,
        );
        return addNonfictionCards({ ...dated, ties: [...dated.ties, ...links], links: together.links });
      }
      const extra = shipPlusTies(placePlusTies(plusTies, placeOn), fictionPlusTieType, dated, anchors);
      return addFictionCards(
        { ...dated, ties: resolveFictionTies([...dated.ties, ...extra]), links: together.links },
        fiction,
        merge,
        anchors,
        checked.values(),
      );
    },
  };
}
