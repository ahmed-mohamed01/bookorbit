import { STORY_GUIDE_FEATURE, type AiJobEstimate, type AiJobModels } from '@bookorbit/types';

import type { ReadBookKnowledgeMode } from '../plus/plus-mode';
import { STORY_GUIDE_STEP_COSTS } from '../../story-guides/story-guide-estimate';
import { StoryGuideEstimator, type StoryGuideRunProgress } from '../../story-guides/story-guide-estimator.service';
type Text = Omit<Parameters<StoryGuideEstimator['estimate']>[0], 'sections'> & {
  textKey?: string | null;
  sections: readonly { words: number; s?: number }[];
};

export class PlusStoryGuideEstimator extends StoryGuideEstimator {
  constructor(
    private readonly deps: ConstructorParameters<typeof StoryGuideEstimator>,
    private readonly throughSection: number | undefined,
    private readonly readSavedMode: ReadBookKnowledgeMode | undefined,
    private readonly isPlus: () => boolean,
  ) {
    super(...deps);
  }

  override async estimate(text: Text, steps: readonly string[], models: AiJobModels): Promise<AiJobEstimate> {
    if (!this.isPlus()) return super.estimate(text, steps, models);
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

  private async plusSteps(text: Text, steps: readonly string[]): Promise<readonly string[]> {
    if (!steps.includes('lines') || !text.textKey) return steps;
    const mode = await this.readSavedMode?.(text.textKey);
    return mode === 'fiction' ? steps.filter((step) => step !== 'lines') : steps;
  }

  private async plusMinutes(strands: number, guises: number, narrator: number, models: AiJobModels): Promise<number | null> {
    const rates = await this.deps[2].table(STORY_GUIDE_FEATURE);
    const strandRate = strands ? rates.msPerUnit('strands', models.fast) : 0;
    const guiseRate = guises ? rates.msPerUnit('guises', models.fast) : 0;
    const narratorRate = narrator ? (rates.msPerUnit('pov-naming', models.careful) ?? 0) : 0;
    return strandRate == null || guiseRate == null ? null : Math.ceil((strands * strandRate + guises * guiseRate + narrator * narratorRate) / 60_000);
  }

  override async minutesLeft(text: Text, steps: readonly string[], models: AiJobModels, progress: StoryGuideRunProgress): Promise<number | null> {
    if (!this.isPlus()) return super.minutesLeft(text, steps, models, progress);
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
}
