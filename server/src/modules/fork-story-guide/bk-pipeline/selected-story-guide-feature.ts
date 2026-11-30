import type { ForkStoryGuideBuildStats } from '@bookorbit/types';

import type { AiJobRow } from '../../../db/schema';
import type { AiArtifactInfo } from '../../ai-jobs/ai-artifact.repository';
import type { AiSubject } from '../../ai-jobs/ai-feature';
import type { StoryGuideBuildStatsService } from '../build-stats/story-guide-build-stats.service';
import { BkStoryGuideFeature } from './bk-story-guide-feature';
import type { BkStoryGuideRunner } from './bk-story-guide-runner.service';
import type { SelectedStoryGuidePipeline } from './selected-story-guide-pipeline';

declare module '../../ai-jobs/ai-feature' {
  interface AiFeature<Subject extends AiSubject, Artifact> {
    forPipeline?(name?: string): AiFeature<Subject, Artifact>;
    /** Fork hook the worker calls once a completed job's artifact and step timings are saved. */
    published?(row: AiJobRow): Promise<void>;
  }
}

declare module '../../story-guides/story-guide.feature' {
  interface StoryGuideFeature {
    /** Fork hook read by the status: the whole-book build stats the guide's own job recorded. */
    buildStats?(artifact: AiArtifactInfo, withCost: boolean): Promise<{ build: ForkStoryGuideBuildStats } | null>;
  }
}

export class SelectedStoryGuideFeature extends BkStoryGuideFeature {
  constructor(
    private readonly shared: ConstructorParameters<typeof BkStoryGuideFeature>[0],
    private readonly bkRunner: Pick<BkStoryGuideRunner, 'enabled' | 'sourceFileId'>,
    private readonly selection: SelectedStoryGuidePipeline,
    private readonly stats: Pick<StoryGuideBuildStatsService, 'record' | 'forArtifact'>,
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

  published(row: AiJobRow): Promise<void> {
    return this.stats.record(row, () => this.forPipeline(row.pipeline).steps);
  }

  buildStats(artifact: AiArtifactInfo, withCost: boolean) {
    return this.stats.forArtifact(artifact, withCost);
  }

  override buildable() {
    return this.forPipeline().buildable();
  }
}
