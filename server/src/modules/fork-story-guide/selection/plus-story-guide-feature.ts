import type { AiEstimateReuse } from '../../ai-jobs/ai-feature';
import { StoryGuideFeature } from '../../story-guides/story-guide.feature';
import { expandPlusVersionPrefix } from '../plus/create-plus-pipeline';

export class PlusStoryGuideFeature extends StoryGuideFeature {
  constructor(deps: ConstructorParameters<typeof StoryGuideFeature>, pipelineName: string) {
    super(...deps);
    Object.defineProperty(this, 'pipeline', { value: pipelineName });
  }

  override stepsToRun(reuse: Pick<AiEstimateReuse, 'kind' | 'models' | 'artifact'>): string[] {
    const { artifact } = reuse;
    if (!artifact || artifact.pipeline === this.pipeline) return super.stepsToRun(reuse);
    return super.stepsToRun({ ...reuse, artifact: { ...artifact, pipeline: expandPlusVersionPrefix(artifact.pipeline) } });
  }

  coverageOf(artifact: unknown): number {
    const coverage = (artifact as { coverage?: unknown } | null)?.coverage;
    return typeof coverage === 'number' && Number.isFinite(coverage) ? Math.max(0, Math.min(1, coverage)) : 1;
  }
}
