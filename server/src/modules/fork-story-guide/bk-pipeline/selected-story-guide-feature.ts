import type { AiSubject } from '../../ai-jobs/ai-feature';
import { BkStoryGuideFeature } from './bk-story-guide-feature';
import type { BkStoryGuideRunner } from './bk-story-guide-runner.service';
import type { SelectedStoryGuidePipeline } from './selected-story-guide-pipeline';

declare module '../../ai-jobs/ai-feature' {
  interface AiFeature<Subject extends AiSubject, Artifact> {
    forPipeline?(name?: string): AiFeature<Subject, Artifact>;
  }
}

export class SelectedStoryGuideFeature extends BkStoryGuideFeature {
  constructor(
    private readonly shared: ConstructorParameters<typeof BkStoryGuideFeature>[0],
    private readonly bkRunner: Pick<BkStoryGuideRunner, 'enabled' | 'sourceFileId'>,
    private readonly selection: SelectedStoryGuidePipeline,
  ) {
    super(shared, bkRunner);
    Object.defineProperties(this, {
      steps: { get: () => selection.steps },
      pipeline: { get: () => selection.select().name },
    });
  }

  forPipeline(name?: string): BkStoryGuideFeature {
    const pipeline = this.selection.select(name);
    const [texts, repository, settings, books, estimator] = this.shared;
    return new BkStoryGuideFeature([texts, repository, settings, books, estimator, pipeline], this.bkRunner, pipeline.bookKnowledge, pipeline.name);
  }

  override buildable() {
    return this.forPipeline().buildable();
  }
}
