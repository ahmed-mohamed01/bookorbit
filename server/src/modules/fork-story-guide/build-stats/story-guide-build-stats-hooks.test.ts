import { Permission } from '@bookorbit/types';
import { describe, expect, it, vi } from 'vitest';

import type { RequestUser } from '../../../common/types/request-user';
import { splitSchemaStatements } from '../../../common/utils/schema-bootstrap.utils';
import type { AiJobRow } from '../../../db/schema';
import { AiJobChanges } from '../../ai-jobs/ai-job-changes.service';
import type { AiArtifactValues } from '../../ai-jobs/ai-job-runner.service';
import { AiJobWorker } from '../../ai-jobs/ai-job-worker.service';
import { createRunnerHarness } from '../../ai-jobs/testing/in-memory-ai-jobs';
import { StoryGuidesService } from '../../story-guides/story-guides.service';
import { STORY_TEXT_EXTRACTION_VERSION } from '../../story-guides/text/extraction-version';
import '../selection/selected-story-guide-feature';
import { STORY_GUIDE_BUILD_STATS_SCHEMA_SQL } from './story-guide-build-stats-schema';
import { StoryGuideBuildStatsSchemaBootstrapService } from './story-guide-build-stats-schema-bootstrap.service';
import { StoryGuideBuildStatsService } from './story-guide-build-stats.service';

describe('worker publish hook', () => {
  function worker(completed: AiJobRow | null) {
    const h = createRunnerHarness();
    const order: string[] = [];
    const published = vi.fn<(row: AiJobRow) => Promise<void>>(() => {
      order.push('published');
      return Promise.resolve();
    });
    Object.assign(h.feature, { published });
    const jobs = {
      hasDueJob: vi.fn().mockResolvedValue(true),
      claimNext: vi.fn().mockResolvedValueOnce(h.job()).mockResolvedValue(null),
      renewLease: vi.fn().mockResolvedValue(true),
      complete: vi.fn().mockResolvedValue(completed),
    };
    const runner = { run: vi.fn().mockResolvedValue({ kind: 'completed', artifact: { coverage: 1 } as AiArtifactValues, timings: [] }) };
    const rates = {
      learn: vi.fn(() => {
        order.push('learned');
        return Promise.resolve();
      }),
    };
    const quiet = { record: vi.fn().mockResolvedValue(undefined), notify: vi.fn().mockResolvedValue(undefined) };
    const instance = new AiJobWorker(
      h.registry,
      jobs as never,
      runner as never,
      quiet as never,
      quiet as never,
      rates as never,
      h.ports,
      new AiJobChanges(),
    );
    return { instance, published, order };
  }

  it("tells the job's feature once its artifact and timings are saved", async () => {
    const done = { id: 'job-1', feature: 'fake', status: 'completed' } as AiJobRow;
    const w = worker(done);
    await w.instance.tick();
    await w.instance.idle();
    expect(w.published).toHaveBeenCalledWith(done);
    expect(w.order).toEqual(['learned', 'published']);
  });

  it('stays quiet when the job left this owner before completing', async () => {
    const w = worker(null);
    await w.instance.tick();
    await w.instance.idle();
    expect(w.published).not.toHaveBeenCalled();
  });
});

describe('story guide status build stats', () => {
  const text = {
    fileId: 11,
    extractionVersion: STORY_TEXT_EXTRACTION_VERSION,
    outcome: 'ready',
    textKey: 'a'.repeat(64),
    language: 'en',
    words: 42_000,
    sections: [],
  };
  const artifact = { jobId: 'job-2', sha256: 'sha', builtAt: new Date('2026-11-29T10:00:00Z'), models: {}, coverage: 1, format: 1, pipeline: 'p' };
  const stored = { jobId: 'job-2', artifactSha256: 'sha', modelMs: 2_580_000, estimated: false, costMicros: 100_000 };

  function statusFor(user: RequestUser, row: typeof stored | null = stored) {
    const stats = new StoryGuideBuildStatsService({ find: vi.fn().mockResolvedValue(row) } as never, {} as never);
    const feature = {
      id: 'story-guides',
      permission: Permission.LibraryGenerateStoryGuide,
      pipeline: 'p',
      steps: [],
      stepsToRun: () => [],
      buildStats: (info: never, withCost: boolean) => stats.forArtifact(info, withCost),
    };
    const service = new StoryGuidesService(
      feature as never,
      {
        status: vi.fn().mockResolvedValue({ job: null, ahead: null, artifact }),
        artifactInfo: vi.fn().mockResolvedValue(artifact),
        models: vi.fn().mockResolvedValue({}),
      } as never,
      { cached: vi.fn().mockResolvedValue(text), file: vi.fn().mockResolvedValue({ id: 11, bookId: 3, format: 'epub' }) } as never,
      {
        findBook: vi.fn().mockResolvedValue({ id: 3, primaryFileId: null, formatPriority: null }),
        findFiles: vi.fn().mockResolvedValue([{ id: 11, bookId: 3, format: 'epub', role: 'content', sizeBytes: 5, mediaOverlayAvailable: false }]),
      } as never,
      { verifyBookAccess: vi.fn() } as never,
      { features: vi.fn().mockResolvedValue({ 'story-guides': { enabled: true, limits: {} } }) } as never,
      { orphanCount: vi.fn().mockResolvedValue(0) } as never,
      { estimate: vi.fn().mockResolvedValue({ words: 1, minutes: null, cost: null }) } as never,
      {} as never,
      {} as never,
      { countCopies: vi.fn().mockResolvedValue(0) } as never,
      { pending: vi.fn().mockResolvedValue(null), previousInfo: vi.fn().mockResolvedValue(null) } as never,
    );
    return service.status(3, undefined, user).then(({ status }) => status.guide);
  }

  const user = (permissions: Permission[]) => ({ id: 7, active: true, isSuperuser: false, permissions }) as unknown as RequestUser;
  const manager = user([Permission.LibraryGenerateStoryGuide, Permission.ManageAppSettings]);

  it('shows managers the time and cost, as it shows them the models', async () => {
    const guide = await statusFor(manager);
    expect(guide?.models).toEqual({});
    expect(guide?.build).toEqual({ seconds: 2580, estimated: false, cost: 0.1 });
  });

  it('shows readers and builders without the settings permission the time only', async () => {
    expect((await statusFor(user([])))?.build).toEqual({ seconds: 2580, estimated: false });
    expect((await statusFor(user([Permission.LibraryGenerateStoryGuide])))?.build).toEqual({ seconds: 2580, estimated: false });
  });

  it('leaves the field out for a guide published before stats were kept', async () => {
    const guide = await statusFor(manager, null);
    expect(guide).not.toHaveProperty('build');
  });
});

describe('build stats schema bootstrap', () => {
  it('applies only idempotent statements and logs nothing when the table exists', async () => {
    const repo = { findMissingTables: vi.fn().mockResolvedValue([]), applySchemaStatements: vi.fn().mockResolvedValue(undefined) };
    await new StoryGuideBuildStatsSchemaBootstrapService(repo as never).onModuleInit();
    const statements = splitSchemaStatements(STORY_GUIDE_BUILD_STATS_SCHEMA_SQL);
    expect(repo.applySchemaStatements).toHaveBeenCalledWith(statements);
    for (const statement of statements) expect(statement).toMatch(/^(CREATE TABLE IF NOT EXISTS|DO \$\$ BEGIN\s+IF NOT EXISTS)/);
    expect(STORY_GUIDE_BUILD_STATS_SCHEMA_SQL).toContain('REFERENCES "public"."ai_jobs"("id") ON DELETE cascade');
  });
});
