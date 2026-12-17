import { hashOf } from '../../ai-jobs/ai-fingerprint';
import type { AiRunContext, AiStep } from '../../ai-jobs/ai-feature';
import { linesUnits } from '../../story-guides/pipeline/lines-step';
import { unitText } from '../../story-guides/pipeline/profiles-step';
import { mergeResult, reviewResult, textResult } from '../../story-guides/pipeline/step-context';
import { storyLexicon } from '../../story-guides/pipeline/story-lexicon';
import type { StoryGuideSubject } from '../../story-guides/pipeline/story-guide-subject';
import { previousSummary, summariesAiStep, summariesRequest, writeSummary } from '../../story-guides/pipeline/summaries-step';
import { narrationIndex, type PlusNarratorReview } from './narrator-ledger';

export function plusSummariesStep(): AiStep<StoryGuideSubject> {
  const step = summariesAiStep();
  const indexes = new WeakMap<PlusNarratorReview, ReturnType<typeof narrationIndex>>();
  function narration(ctx: AiRunContext<StoryGuideSubject>) {
    const review = reviewResult(ctx) as PlusNarratorReview;
    if (!review.narration) return undefined;
    let index = indexes.get(review);
    if (!index) {
      index = narrationIndex(textResult(ctx), mergeResult(ctx), review);
      indexes.set(review, index);
    }
    return index;
  }
  return {
    ...step,
    version: step.version + 1,
    fingerprint(ctx, unit) {
      const index = linesUnits(textResult(ctx)).units.findIndex(({ id }) => id === unit.id);
      return hashOf(step.fingerprint(ctx, unit), narration(ctx)?.unit(index));
    },
    run(ctx, unit) {
      const index = narration(ctx);
      if (!index) return step.run(ctx, unit);
      const text = textResult(ctx);
      const { units } = linesUnits(text);
      const summary = units.find(({ id }) => id === unit.id)!;
      const line = index.unit(summary.index);
      const lexicon = storyLexicon(ctx.subject.text.language);
      const { system } = summariesRequest('', null, lexicon);
      return writeSummary(
        {
          complete: (request) =>
            ctx.complete(
              line && request.system === system
                ? {
                    ...request,
                    system: `${request.system} The passage notes authorize the specified names for "I" in those passages. Describe an unnamed narrator in the third person.`,
                    user: `${line}\n\n${request.user}`,
                  }
                : request,
            ),
        },
        summary.through,
        unitText(summary.index, text),
        previousSummary(ctx, units, summary.index),
        index.names(summary.index, lexicon),
      );
    },
  };
}
