import { describe, expect, it, vi } from 'vitest';

import type { AiJobRow } from '../../../db/schema';
import { AiStepRateTable } from '../../ai-jobs/ai-step-rates.service';
import { buildStats, stepModels } from './story-guide-build-stats';
import type { StepTiming, StepUsage } from './story-guide-build-stats.repository';
import { StoryGuideBuildStatsService } from './story-guide-build-stats.service';

const usage = (step: string, units: number, costMicros: number, priced = units): StepUsage => ({ step, units, costMicros, priced });
const timing = (step: string, units: number, durationMs: number, lanes = 1): StepTiming => ({ step, units, lanes, durationMs });
const noRate = () => null;

describe('buildStats', () => {
  it('sums the cost of every unit stamped with the job, reused units included', () => {
    const stats = buildStats({
      usage: [usage('names', 40, 60_000), usage('cards', 10, 40_000)],
      timings: [timing('names', 40, 120_000, 4), timing('cards', 10, 300_000)],
      lanes: new Map(),
      msPerUnit: noRate,
    });
    expect(stats).toEqual({ modelMs: 420_000, estimated: false, costMicros: 100_000 });
  });

  it('times reused units from the learned per-lane rate and marks the total estimated', () => {
    const stats = buildStats({
      usage: [usage('names', 40, 60_000), usage('cards', 10, 40_000)],
      timings: [timing('cards', 4, 100_000)],
      lanes: new Map([['names', 4]]),
      msPerUnit: (step) => (step === 'names' ? 12_000 : 25_000),
    });
    // names: 40 reused * 12 s / 4 lanes; cards: 100 s measured plus 6 reused * 25 s in one lane.
    expect(stats).toEqual({ modelMs: 120_000 + 100_000 + 150_000, estimated: true, costMicros: 100_000 });
  });

  it('counts a reused step with no learned rate as zero, still estimated', () => {
    const stats = buildStats({ usage: [usage('names', 5, 1_000)], timings: [], lanes: new Map(), msPerUnit: noRate });
    expect(stats).toEqual({ modelMs: 0, estimated: true, costMicros: 1_000 });
  });

  it('reports the known cost when some rows are unpriced, and null only when none is priced', () => {
    const partly = buildStats({ usage: [usage('names', 5, 2_000, 2), usage('cards', 3, 0, 0)], timings: [], lanes: new Map(), msPerUnit: noRate });
    expect(partly.costMicros).toBe(2_000);
    const none = buildStats({ usage: [usage('names', 5, 0, 0)], timings: [timing('names', 5, 1_000)], lanes: new Map(), msPerUnit: noRate });
    expect(none).toEqual({ modelMs: 1_000, estimated: false, costMicros: null });
  });

  it('ignores code-only steps, which have no model units', () => {
    const stats = buildStats({
      usage: [usage('text', 0, 0, 0), usage('names', 2, 10)],
      timings: [timing('names', 2, 500)],
      lanes: new Map(),
      msPerUnit: noRate,
    });
    expect(stats).toEqual({ modelMs: 500, estimated: false, costMicros: 10 });
  });

  it('maps each model step to the slot model the job used', () => {
    const fast = { connectionId: 1, model: 'fast-model' };
    const models = stepModels(
      [
        { id: 'text', slot: null },
        { id: 'names', slot: 'fast' },
        { id: 'cards', slot: 'careful' },
      ],
      { fast },
    );
    expect([...models]).toEqual([['names', fast]]);
  });
});

const row = {
  id: 'job-2',
  feature: 'story-guides',
  kind: 'build',
  pipeline: 'p',
  models: { fast: { connectionId: 1, model: 'fast-model' } },
} as unknown as AiJobRow;

function repo(stored: Record<string, unknown> | null = null) {
  return {
    publishedArtifact: vi.fn().mockResolvedValue({ subjectKey: 'key', sha256: 'sha' }),
    stepUsage: vi.fn().mockResolvedValue([usage('text', 0, 0, 0), usage('names', 6, 30_000)]),
    jobTimings: vi.fn().mockResolvedValue([timing('names', 2, 4_000, 2)]),
    newestLanes: vi.fn().mockResolvedValue(new Map([['names', 2]])),
    save: vi.fn().mockResolvedValue(undefined),
    find: vi.fn().mockResolvedValue(stored),
  };
}

function rates() {
  const table = new AiStepRateTable([
    {
      id: 1,
      feature: 'story-guides',
      step: 'names',
      connectionId: 1,
      model: 'fast-model',
      effort: null,
      units: 2,
      lanes: 2,
      durationMs: 4_000,
      jobId: 'job-1',
      createdAt: new Date(),
    },
  ]);
  return { table: vi.fn().mockResolvedValue(table) };
}

const steps = () => [
  { id: 'text', slot: null },
  { id: 'names', slot: 'fast' as const },
];

describe('StoryGuideBuildStatsService', () => {
  it('records the whole-book stats under the publishing job and its artifact', async () => {
    const r = repo();
    await new StoryGuideBuildStatsService(r as never, rates() as never).record(row, steps);
    expect(r.stepUsage).toHaveBeenCalledWith('story-guides', 'key', 'job-2');
    // 4 s measured for 2 units, plus 4 reused units at 4 s per lane-unit over 2 lanes.
    expect(r.save).toHaveBeenCalledWith({
      jobId: 'job-2',
      feature: 'story-guides',
      subjectKey: 'key',
      artifactSha256: 'sha',
      modelMs: 12_000,
      estimated: true,
      costMicros: 30_000,
    });
  });

  it('saves nothing when the job published no artifact, and never throws on a failed read', async () => {
    const r = repo();
    r.publishedArtifact.mockResolvedValueOnce(null);
    const service = new StoryGuideBuildStatsService(r as never, rates() as never);
    await service.record(row, steps);
    r.stepUsage.mockRejectedValueOnce(new Error('db down'));
    await expect(service.record(row, steps)).resolves.toBeUndefined();
    expect(r.save).not.toHaveBeenCalled();
  });

  const stored = { jobId: 'job-2', artifactSha256: 'sha', modelMs: 2_640_400, estimated: true, costMicros: 104_321 };

  it('gives managers the time and cost, and readers the time only', async () => {
    const service = new StoryGuideBuildStatsService(repo(stored) as never, rates() as never);
    const artifact = { jobId: 'job-2', sha256: 'sha' };
    expect(await service.forArtifact(artifact, true)).toEqual({ build: { seconds: 2640, estimated: true, cost: 0.1043 } });
    expect(await service.forArtifact(artifact, false)).toEqual({ build: { seconds: 2640, estimated: true } });
  });

  it('sends a null cost when nothing was priced', async () => {
    const service = new StoryGuideBuildStatsService(repo({ ...stored, costMicros: null }) as never, rates() as never);
    expect(await service.forArtifact({ jobId: 'job-2', sha256: 'sha' }, true)).toEqual({ build: { seconds: 2640, estimated: true, cost: null } });
  });

  it('gives nothing for a guide without a stored row, another artifact, or no job', async () => {
    const missing = repo(null);
    expect(await new StoryGuideBuildStatsService(missing as never, rates() as never).forArtifact({ jobId: 'job-2', sha256: 'sha' }, true)).toBeNull();
    const other = new StoryGuideBuildStatsService(repo(stored) as never, rates() as never);
    expect(await other.forArtifact({ jobId: 'job-2', sha256: 'other' }, true)).toBeNull();
    const noJob = repo(stored);
    expect(await new StoryGuideBuildStatsService(noJob as never, rates() as never).forArtifact({ jobId: null, sha256: 'sha' }, true)).toBeNull();
    expect(noJob.find).not.toHaveBeenCalled();
  });
});
