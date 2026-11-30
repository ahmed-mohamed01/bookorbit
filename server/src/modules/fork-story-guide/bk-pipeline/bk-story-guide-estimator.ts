import { STORY_GUIDE_FEATURE, type AiJobEstimate, type AiJobModels } from '@bookorbit/types';

import type { ReadBookKnowledgeMode } from '../plus/plus-mode';
import { STORY_GUIDE_STEP_COSTS } from '../../story-guides/story-guide-estimate';
import { StoryGuideEstimator, type StoryGuideRunProgress } from '../../story-guides/story-guide-estimator.service';
import type { AiJobsService } from '../../ai-jobs/ai-jobs.service';
import type { StoryTextService } from '../../story-guides/story-text.service';
import type { BkStoryGuideRunner } from './bk-story-guide-runner.service';

/**
 * Applied to upstream's estimate (its fast-slot steps, as BK runs on Fast only) for a text with no guide yet. Measured on
 * The Calamitous Bob, 91,485 words, DeepSeek-V4-Flash at $0.06 in / $0.18 out per million tokens: upstream gives
 * $0.121 to $0.133 (24 chapters to 35 spine sections, words split evenly since the split is unknown; $0.0995 as
 * one section) and the real build $0.0824 (0.62 to 0.68). At 1 the quote stays above the real cost and the 3x
 * over-estimate pause stays far from it.
 */
export const BK_ESTIMATE_FALLBACK_FACTOR = 1;

const UPSTREAM_STEPS = Object.entries(STORY_GUIDE_STEP_COSTS)
  .filter(([, cost]) => cost.slot === 'fast')
  .map(([step]) => step);

type Text = Omit<Parameters<StoryGuideEstimator['estimate']>[0], 'sections'> & {
  fileId: number;
  textKey?: string | null;
  sections: readonly { words: number; s?: number }[];
};

/**
 * Prices the `bk` step, which has no entry in upstream's step costs: the card and the job's estimate
 * would otherwise read 0 minutes and $0. A text with a guide is quoted what its last build spent on the same
 * model; any other by upstream's estimate. Other steps are priced by upstream.
 */
export class BkStoryGuideEstimator extends StoryGuideEstimator {
  constructor(
    private readonly deps: ConstructorParameters<typeof StoryGuideEstimator>,
    private readonly texts: Pick<StoryTextService, 'file'>,
    private readonly runner: Pick<BkStoryGuideRunner, 'minutesLeft'>,
    private readonly jobs: Pick<AiJobsService, 'artifactInfo'>,
    private readonly throughSection?: number,
    private readonly readSavedMode?: ReadBookKnowledgeMode,
  ) {
    super(...deps);
  }

  override async estimate(text: Text, steps: readonly string[], models: AiJobModels): Promise<AiJobEstimate> {
    if (!steps.includes('bk')) {
      const sections = text.sections.filter(({ s }) => this.throughSection === undefined || s === undefined || s <= this.throughSection);
      steps = await this.plusSteps(text, steps);
      const upstream = super.estimate(
        { ...text, sections },
        steps.map((step) => (step === 'cards' ? 'profiles' : step)),
        models,
      );
      const strands = steps.includes('strands') ? sections.length : 0;
      const guises = Number(steps.includes('guises') && sections.length > 0);
      const narrator = Number(steps.includes('pov-naming') && sections.length > 0);
      if (!strands && !guises && !narrator) return upstream;
      const [base, slots, minutes] = await Promise.all([upstream, this.deps[0].slots(), this.plusMinutes(strands, guises, narrator, models)]);
      const input = strands * 900 + guises * 6000;
      const output = strands * 150 + guises * 1500;
      const fast = slots.fast.prices;
      const careful = slots.careful.prices;
      const fastCost = strands || guises ? (fast ? input * fast.input + output * fast.output : null) : 0;
      const narratorCost = narrator ? (careful ? 2000 * careful.input + 300 * careful.output : null) : 0;
      return {
        ...base,
        cost:
          base.cost === null || fastCost === null || narratorCost === null
            ? null
            : Math.round((base.cost + (fastCost + narratorCost) / 1_000_000) * 10_000) / 10_000,
        minutes: base.minutes === null || minutes === null ? null : base.minutes + minutes,
      };
    }
    const upstream = await super.estimate(text, UPSTREAM_STEPS, models);
    const spent = await this.lastSpent(text.textKey, models);
    return {
      words: upstream.words,
      minutes: upstream.minutes === null ? null : Math.ceil(upstream.minutes * BK_ESTIMATE_FALLBACK_FACTOR),
      cost: spent ?? (upstream.cost === null ? null : Math.round(upstream.cost * BK_ESTIMATE_FALLBACK_FACTOR * 10_000) / 10_000),
    };
  }

  private async plusSteps(text: Text, steps: readonly string[]): Promise<readonly string[]> {
    if (!steps.includes('lines') || !text.textKey) return steps;
    const mode = await this.readSavedMode?.(text.textKey);
    return mode === 'fiction' ? steps.filter((step) => step !== 'lines') : steps;
  }

  /** What the text's last build spent, in dollars, while the Fast slot still names the model it ran on. */
  private async lastSpent(textKey: string | null | undefined, models: AiJobModels): Promise<number | null> {
    if (!textKey) return null;
    const artifact = await this.jobs.artifactInfo(STORY_GUIDE_FEATURE, textKey);
    const built = artifact?.models?.fast;
    const now = models.fast;
    if (
      !artifact?.pipeline?.split('.').some((step) => /^bk\d+$/.test(step)) ||
      !artifact.costMicros ||
      !built ||
      !now ||
      built.connectionId !== now.connectionId ||
      built.model !== now.model
    )
      return null;
    return Math.round(artifact.costMicros / 100) / 10_000;
  }

  private async plusMinutes(strands: number, guises: number, narrator: number, models: AiJobModels): Promise<number | null> {
    const rates = await this.deps[2].table(STORY_GUIDE_FEATURE);
    const strandRate = strands ? rates.msPerUnit('strands', models.fast) : 0;
    const guiseRate = guises ? rates.msPerUnit('guises', models.fast) : 0;
    const narratorRate = narrator ? (rates.msPerUnit('pov-naming', models.careful) ?? 0) : 0;
    return strandRate == null || guiseRate == null ? null : Math.ceil((strands * strandRate + guises * guiseRate + narrator * narratorRate) / 60_000);
  }

  /** Upstream's step rates cannot time a BK build; the running build times its own description chunks. */
  override async minutesLeft(text: Text, steps: readonly string[], models: AiJobModels, progress: StoryGuideRunProgress): Promise<number | null> {
    if (!progress.order.includes('bk')) {
      const sections = text.sections.filter(({ s }) => this.throughSection === undefined || s === undefined || s <= this.throughSection);
      const phaseIndex = progress.phase === null ? -1 : progress.order.indexOf(progress.phase);
      if (progress.order.indexOf('lines') > phaseIndex) steps = await this.plusSteps(text, steps);
      const remaining = (step: string, calls: number) =>
        progress.phase === step
          ? Math.max(0, progress.total - progress.done)
          : progress.order.indexOf(step) > phaseIndex && steps.includes(step)
            ? calls
            : 0;
      const strands = remaining('strands', sections.length);
      const guises = remaining('guises', Number(sections.length > 0));
      const narrator = remaining('pov-naming', Number(sections.length > 0));
      if (!strands && !guises && !narrator) return super.minutesLeft({ ...text, sections }, steps, models, progress);
      const hasOtherWork = progress.order.some(
        (step, index) =>
          Object.hasOwn(STORY_GUIDE_STEP_COSTS, step) &&
          (index === phaseIndex ? progress.done < progress.total : index > phaseIndex && steps.includes(step)),
      );
      if (!hasOtherWork) return this.plusMinutes(strands, guises, narrator, models);
      const [base, minutes] = await Promise.all([
        super.minutesLeft({ ...text, sections }, steps, models, progress),
        this.plusMinutes(strands, guises, narrator, models),
      ]);
      return base === null || minutes === null ? null : base + minutes;
    }
    if (progress.phase !== 'lines') return null;
    const file = await this.texts.file(text.fileId);
    return file ? this.runner.minutesLeft(file.bookId) : null;
  }
}
