import type { AiJobSlotModel } from '@bookorbit/types';

import type { StepTiming, StepUsage } from './story-guide-build-stats.repository';

export interface BuildStatsInput {
  usage: readonly StepUsage[];
  timings: readonly StepTiming[];
  /** The lanes of each step's newest kept run; a step without one counts as a single lane. */
  lanes: ReadonlyMap<string, number>;
  /** Milliseconds a unit of the step takes in one lane on the model the job used, or null when nothing was learned. */
  msPerUnit(step: string): number | null;
}

export interface BuildStats {
  modelMs: number;
  estimated: boolean;
  costMicros: number | null;
}

/**
 * The whole book's model time and cost for the job that published it. Units this job reused were
 * timed by an earlier build, so they are priced from the learned per-lane rate and mark the total estimated.
 */
export function buildStats(input: BuildStatsInput): BuildStats {
  const ran = new Map<string, { units: number; ms: number }>();
  for (const timing of input.timings) {
    const step = ran.get(timing.step) ?? { units: 0, ms: 0 };
    ran.set(timing.step, { units: step.units + timing.units, ms: step.ms + timing.durationMs });
  }
  let modelMs = [...ran.values()].reduce((sum, step) => sum + step.ms, 0);
  let estimated = false;
  for (const usage of input.usage) {
    const reused = usage.units - (ran.get(usage.step)?.units ?? 0);
    if (reused <= 0) continue;
    estimated = true;
    const rate = input.msPerUnit(usage.step);
    if (rate !== null) modelMs += (rate * reused) / Math.max(1, input.lanes.get(usage.step) ?? 1);
  }
  const priced = input.usage.some((usage) => usage.priced > 0);
  const costMicros = priced ? input.usage.reduce((sum, usage) => sum + usage.costMicros, 0) : null;
  return { modelMs: Math.round(modelMs), estimated, costMicros };
}

/** The slot model each step's requests went to in a job. */
export function stepModels(
  steps: readonly { id: string; slot?: string | null }[],
  models: Partial<Record<string, AiJobSlotModel>>,
): Map<string, AiJobSlotModel> {
  const result = new Map<string, AiJobSlotModel>();
  for (const step of steps) {
    const use = step.slot ? models[step.slot] : undefined;
    if (use) result.set(step.id, use);
  }
  return result;
}
