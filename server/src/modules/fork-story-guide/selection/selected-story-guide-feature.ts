import type { AiJobEstimate, AiJobModels, AiJobSubjectRef, ForkStoryGuideBuildStats } from '@bookorbit/types';

import type { AiJobRow } from '../../../db/schema';
import type { AiArtifactInfo } from '../../ai-jobs/ai-artifact.repository';
import type { AiEstimateReuse, AiFeature, AiRefusal, AiSubject } from '../../ai-jobs/ai-feature';
import type { AiJobsService } from '../../ai-jobs/ai-jobs.service';
import type { StoryGuideSubject } from '../../story-guides/pipeline/story-guide-subject';
import type { SeriesStateService } from '../plus/series/series-state.service';
import type { StoryGuideBuildStatsService } from '../build-stats/story-guide-build-stats.service';
import { plusModelChoices } from '../plus/plus-model-requests';
import type { StoryGuideEstimator } from '../../story-guides/story-guide-estimator.service';
import { StoryGuideFeature } from '../../story-guides/story-guide.feature';
import { PlusStoryGuideFeature } from './plus-story-guide-feature';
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

class PlusSeriesStoryGuideFeature extends PlusStoryGuideFeature {
  private resolved?: { key: string; seed: ReturnType<SeriesStateService['resolve']> };

  constructor(
    deps: ConstructorParameters<typeof StoryGuideFeature>,
    name: string,
    private readonly series: Pick<SeriesStateService, 'resolve'>,
  ) {
    super(deps, name);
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

export class SelectedStoryGuideFeature extends StoryGuideFeature {
  constructor(
    private readonly shared: ConstructorParameters<typeof StoryGuideFeature>,
    private readonly upstreamEstimator: StoryGuideEstimator,
    private readonly selection: SelectedStoryGuidePipeline,
    private readonly stats: Pick<StoryGuideBuildStatsService, 'record' | 'forArtifact'>,
    private readonly series: Pick<SeriesStateService, 'resolve' | 'record'>,
    private readonly jobs: Pick<AiJobsService, 'artifactInfo'>,
  ) {
    super(...shared);
    Object.defineProperties(this, {
      steps: { get: () => selection.steps },
      pipeline: { get: () => selection.select().name },
    });
  }

  forPipeline(name?: string): StoryGuideFeature & Pick<AiFeature, 'modelChoices' | 'coverageOf'> {
    const pipeline = this.selection.select(name);
    const [texts, repository, settings, books, estimator] = this.shared;
    if (pipeline.kind === 'upstream') return new StoryGuideFeature(texts, repository, settings, books, this.upstreamEstimator, pipeline);
    const feature = new PlusSeriesStoryGuideFeature([texts, repository, settings, books, estimator, pipeline], pipeline.name, this.series);
    return Object.assign(feature, { modelChoices: plusModelChoices });
  }

  override stepsToRun(reuse: Pick<AiEstimateReuse, 'kind' | 'models' | 'artifact'>): string[] {
    return this.forPipeline().stepsToRun(reuse);
  }

  override estimate(subject: StoryGuideSubject, reuse: AiEstimateReuse): Promise<AiJobEstimate> {
    return this.forPipeline().estimate(subject, reuse);
  }

  override check(subject: StoryGuideSubject): Promise<AiRefusal | null> {
    return this.forPipeline().check(subject);
  }

  coverageOf(artifact: unknown): number {
    return this.forPipeline().coverageOf?.(artifact) ?? 1;
  }

  modelChoices(models: AiJobModels): AiJobModels {
    return this.selection.select().kind === 'upstream' ? models : plusModelChoices(models);
  }

  async published(row: AiJobRow): Promise<void> {
    let feature = this.forPipeline(row.pipeline);
    if (feature.pipeline !== row.pipeline) {
      // Legacy job rows retain their enqueue name even when the worker publishes under a different pipeline.
      const artifact = await this.jobs.artifactInfo(row.feature, row.subjectKey).catch(() => null);
      if (artifact?.jobId === row.id) feature = this.forPipeline(artifact.pipeline);
    }
    await Promise.all([
      this.stats.record(row, () => feature.steps),
      feature instanceof PlusSeriesStoryGuideFeature ? this.series.record(row) : undefined,
    ]);
  }

  buildStats(artifact: AiArtifactInfo, withCost: boolean) {
    return this.stats.forArtifact(artifact, withCost);
  }
}
