import { STORY_GUIDE_FEATURE, type AiJobEstimate, type AiJobModels } from '@bookorbit/types';

import type { ReadBookKnowledgeMode } from '../plus/plus-mode';
import { estimateStoryGuide, STORY_GUIDE_STEP_COSTS } from '../../story-guides/story-guide-estimate';
import { StoryGuideEstimator, type StoryGuideRunProgress } from '../../story-guides/story-guide-estimator.service';
type Text = Omit<Parameters<StoryGuideEstimator['estimate']>[0], 'sections'> & {
  textKey?: string | null;
  sections: readonly { words: number; s?: number }[];
};
type PlusWork = { sections: Text['sections']; upstreamSteps: readonly string[]; strands: number; guises: number; narrator: number };
type Slots = Awaited<ReturnType<ConstructorParameters<typeof StoryGuideEstimator>[0]['slots']>>;

const SAVED_MODE_READS = 16;

function plusCost(base: number | null, { strands, guises, narrator }: PlusWork, slots: Slots): number | null {
  const input = strands * 900 + guises * 6000;
  const output = strands * 150 + guises * 1500;
  const fast = slots.fast.prices;
  const careful = slots.careful.prices;
  const fastCost = strands || guises ? (fast ? input * fast.input + output * fast.output : null) : 0;
  const narratorCost = narrator ? (careful ? 2000 * careful.input + 300 * careful.output : null) : 0;
  return base === null || fastCost === null || narratorCost === null
    ? null
    : Math.round((base + (fastCost + narratorCost) / 1_000_000) * 10_000) / 10_000;
}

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
    const work = await this.plusWork(text, steps);
    const upstream = super.estimate({ ...text, sections: work.sections }, work.upstreamSteps, models);
    if (!work.strands && !work.guises && !work.narrator) return upstream;
    const [base, slots, minutes] = await Promise.all([
      upstream,
      this.deps[0].slots(),
      this.plusMinutes(work.strands, work.guises, work.narrator, models),
    ]);
    return {
      ...base,
      cost: plusCost(base.cost, work, slots),
      minutes: base.minutes === null || minutes === null ? null : base.minutes + minutes,
    };
  }

  override async totalCost(texts: readonly Text[], steps: readonly string[]): Promise<number | null> {
    if (!this.isPlus()) return super.totalCost(texts, steps);
    const slots = await this.deps[0].slots();
    let total = 0;
    for (let start = 0; start < texts.length; start += SAVED_MODE_READS) {
      const works = await Promise.all(texts.slice(start, start + SAVED_MODE_READS).map((text) => this.plusWork(text, steps)));
      for (const [index, work] of works.entries()) {
        const { cost } = estimateStoryGuide({
          sections: work.sections,
          language: texts[start + index].language,
          steps: work.upstreamSteps,
          prices: { fast: slots.fast.prices, careful: slots.careful.prices },
          rates: {},
        });
        const textCost = work.strands || work.guises || work.narrator ? plusCost(cost, work, slots) : cost;
        if (textCost === null) return null;
        total += textCost;
      }
    }
    return total;
  }

  private async plusWork(text: Text, steps: readonly string[]): Promise<PlusWork> {
    const sections = text.sections.filter(({ s }) => this.throughSection === undefined || s === undefined || s <= this.throughSection);
    const plusSteps = await this.plusSteps(text, steps);
    return {
      sections,
      upstreamSteps: plusSteps.map((step) => (step === 'cards' ? 'profiles' : step)),
      strands: plusSteps.includes('strands') ? sections.length : 0,
      guises: Number(plusSteps.includes('guises') && sections.length > 0),
      narrator: Number(plusSteps.includes('pov-naming') && sections.length > 0),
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
