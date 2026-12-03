import type { AiJobModels } from '@bookorbit/types';
import type { AiStep } from '../../ai-jobs/ai-feature';
import type { StoryGuideSubject } from '../../story-guides/pipeline/story-guide-subject';

const PLUS_EFFORT = 'minimal' as const;
const PLUS_REASONING_HEADROOM = 4096;

export function plusModelChoices(models: AiJobModels): AiJobModels {
  const { fast, careful } = models;
  return {
    ...models,
    ...(fast && { fast: { ...fast, effort: PLUS_EFFORT } }),
    ...(careful && { careful: { ...careful, effort: PLUS_EFFORT } }),
  };
}

export function plusOutputTokens(answerBudget: number): number {
  return answerBudget + PLUS_REASONING_HEADROOM;
}

export function withPlusModelRequests(step: AiStep<StoryGuideSubject>): AiStep<StoryGuideSubject> {
  if (!step.slot) return step;
  return {
    ...step,
    version: step.version + 1,
    run: (ctx, unit) =>
      step.run(
        {
          ...ctx,
          complete: (request) => ctx.complete({ ...request, effort: PLUS_EFFORT, maxOutputTokens: plusOutputTokens(request.maxOutputTokens) }),
        },
        unit,
      ),
  };
}
