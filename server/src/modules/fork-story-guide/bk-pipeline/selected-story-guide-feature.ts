import type { AiJobModels, AiJobSubjectRef, ForkStoryGuideBuildStats } from '@bookorbit/types';

import type { AiJobRow } from '../../../db/schema';
import type { AiArtifactInfo } from '../../ai-jobs/ai-artifact.repository';
import type { AiFeature, AiSubject } from '../../ai-jobs/ai-feature';
import type { StoryGuideSubject } from '../../story-guides/pipeline/story-guide-subject';
import type { SeriesStateService } from '../plus/series/series-state.service';
import type { StoryGuideBuildStatsService } from '../build-stats/story-guide-build-stats.service';
import { plusModelChoices } from '../plus/plus-model-requests';
import { BkStoryGuideFeature } from './bk-story-guide-feature';
import type { BkStoryGuideRunner } from './bk-story-guide-runner.service';
import type { SelectedStoryGuidePipeline } from './selected-story-guide-pipeline';

declare module '../../ai-jobs/ai-feature' {
  interface AiFeature<Subject extends AiSubject, Artifact> {
    forPipeline?(name?: string): AiFeature<Subject, Artifact>;
    modelChoices?(models: AiJobModels): AiJobModels;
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

class PlusSeriesStoryGuideFeature extends BkStoryGuideFeature {
  private resolved?: { key: string; seed: ReturnType<SeriesStateService['resolve']> };

  constructor(
    deps: ConstructorParameters<typeof BkStoryGuideFeature>[0],
    runner: ConstructorParameters<typeof BkStoryGuideFeature>[1],
    name: string,
    private readonly series: Pick<SeriesStateService, 'resolve'>,
  ) {
    super(deps, runner, false, name);
  }

  override async resolveSubject(ref: AiJobSubjectRef): Promise<StoryGuideSubject> {
    const subject = await super.resolveSubject(ref);
    const key = `${subject.bookId}/${subject.key}`;
    if (this.resolved?.key !== key) this.resolved = { key, seed: this.series.resolve(subject) };
    const resolved = this.resolved;
    try {
      return { ...subject, ...(await resolved.seed) };
    } catch (error) {
      if (this.resolved === resolved) this.resolved = undefined;
      throw error;
    }
  }
}

export class SelectedStoryGuideFeature extends BkStoryGuideFeature {
  constructor(
    private readonly shared: ConstructorParameters<typeof BkStoryGuideFeature>[0],
    private readonly bkRunner: Pick<BkStoryGuideRunner, 'enabled' | 'sourceFileId'>,
    private readonly selection: SelectedStoryGuidePipeline,
    private readonly stats: Pick<StoryGuideBuildStatsService, 'record' | 'forArtifact'>,
    private readonly series: Pick<SeriesStateService, 'resolve' | 'record'>,
  ) {
    super(shared, bkRunner);
    Object.defineProperties(this, {
      steps: { get: () => selection.steps },
      pipeline: { get: () => selection.select().name },
    });
  }

  forPipeline(name?: string): BkStoryGuideFeature & Pick<AiFeature, 'modelChoices'> {
    const pipeline = this.selection.select(name);
    const [texts, repository, settings, books, estimator] = this.shared;
    const shared: ConstructorParameters<typeof BkStoryGuideFeature>[0] = [texts, repository, settings, books, estimator, pipeline];
    const feature = pipeline.bookKnowledge
      ? new BkStoryGuideFeature(shared, this.bkRunner, pipeline.bookKnowledge, pipeline.name)
      : new PlusSeriesStoryGuideFeature(shared, this.bkRunner, pipeline.name, this.series);
    return pipeline.bookKnowledge ? feature : Object.assign(feature, { modelChoices: plusModelChoices });
  }

  modelChoices(models: AiJobModels): AiJobModels {
    return this.selection.select().bookKnowledge ? models : plusModelChoices(models);
  }

  async published(row: AiJobRow): Promise<void> {
    const feature = this.forPipeline(row.pipeline);
    await Promise.all([
      this.stats.record(row, () => feature.steps),
      feature instanceof PlusSeriesStoryGuideFeature ? this.series.record(row) : undefined,
    ]);
  }

  buildStats(artifact: AiArtifactInfo, withCost: boolean) {
    return this.stats.forArtifact(artifact, withCost);
  }

  override buildable() {
    return this.forPipeline().buildable();
  }
}
