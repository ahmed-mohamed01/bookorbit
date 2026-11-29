import type { AiEstimateReuse, AiRefusal } from '../../ai-jobs/ai-feature';
import type { StoryGuideSubject } from '../../story-guides/pipeline/story-guide-subject';
import { StoryGuideFeature } from '../../story-guides/story-guide.feature';
import { expandPlusVersionPrefix } from '../plus/create-plus-pipeline';
import type { BkStoryGuideRunner } from './bk-story-guide-runner.service';

declare module '../../story-guides/story-guide.feature' {
  interface StoryGuideFeature {
    /** Fork hook read by the status: false offers no Build and gives the reason `off`. */
    buildable?(): Promise<boolean>;
  }
}

/**
 * Refuses a story guide job while Book Knowledge is off, or for a file BK does not build from, so the engine
 * never creates or retries a job the runner would fail. Everything else is upstream's check.
 */
export class BkStoryGuideFeature extends StoryGuideFeature {
  constructor(
    deps: ConstructorParameters<typeof StoryGuideFeature>,
    private readonly runner: Pick<BkStoryGuideRunner, 'enabled' | 'sourceFileId'>,
    private readonly bookKnowledge = true,
    pipelineName?: string,
  ) {
    super(...deps);
    if (pipelineName !== undefined) Object.defineProperty(this, 'pipeline', { value: pipelineName });
  }

  override stepsToRun(reuse: Pick<AiEstimateReuse, 'kind' | 'models' | 'artifact'>): string[] {
    const { artifact } = reuse;
    if (!artifact || artifact.pipeline === this.pipeline) return super.stepsToRun(reuse);
    return super.stepsToRun({ ...reuse, artifact: { ...artifact, pipeline: expandPlusVersionPrefix(artifact.pipeline) } });
  }

  override async check(subject: StoryGuideSubject): Promise<AiRefusal | null> {
    if (this.bookKnowledge) {
      if (!(await this.runner.enabled())) return { reason: 'off' };
      if ((await this.runner.sourceFileId(subject.bookId)) !== subject.file.id) return { reason: 'unreadable' };
    }
    return super.check(subject);
  }

  override buildable(): Promise<boolean> {
    return this.bookKnowledge ? this.runner.enabled() : Promise.resolve(true);
  }

  /** The engine sees one `bk` unit; the payload carries Book Knowledge's own answered share. */
  coverageOf(artifact: unknown): number {
    const coverage = (artifact as { coverage?: unknown } | null)?.coverage;
    return typeof coverage === 'number' && Number.isFinite(coverage) ? Math.max(0, Math.min(1, coverage)) : 1;
  }
}
