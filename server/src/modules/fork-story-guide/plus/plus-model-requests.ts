import type { AiStep } from '../../ai-jobs/ai-feature';
import type { StoryGuideSubject } from '../../story-guides/pipeline/story-guide-subject';

const PLUS_EFFORT = 'minimal' as const;
const PLUS_REASONING_HEADROOM = 4096;

function plusOutputTokens(answerBudget: number): number {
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
