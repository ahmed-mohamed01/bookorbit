import { AiJobFailure } from '../../ai-jobs/ai-feature';
import { laterNames, linesUnits } from '../../story-guides/pipeline/lines-step';
import { profilesAiStep, profilesRows, profilesState, unitText } from '../../story-guides/pipeline/profiles-step';
import { mergeResult, reviewResult } from '../../story-guides/pipeline/step-context';
import { storyLexicon } from '../../story-guides/pipeline/story-lexicon';
import type { StoryProfilesResult } from '../../story-guides/pipeline/story-guide.types';
import { plusTextResult } from './plus-mode';
import { peopleCardStep } from './card/people-step';
import { writePlusProfiles } from './profile-length';

export function plusProfilesStep(benchFocus: readonly string[] = []) {
  const step = profilesAiStep();
  const people = peopleCardStep(benchFocus);
  return {
    ...step,
    version: step.version + 17,
    dependsOn: [...step.dependsOn, 'names', 'strands'],
    fingerprint(ctx: Parameters<typeof step.fingerprint>[0], unit: Parameters<typeof step.fingerprint>[1]) {
      return plusTextResult(ctx).mode === 'nonfiction' ? step.fingerprint(ctx, unit) : people.fingerprint(ctx, unit);
    },
    async run(ctx: Parameters<typeof step.run>[0], { id }: Parameters<typeof step.run>[1]) {
      const text = plusTextResult(ctx);
      if (text.mode !== 'nonfiction') return people.run(ctx, { id });
      const { units } = linesUnits(text);
      const unit = units.find((item) => item.id === id);
      if (!unit) throw new AiJobFailure('error', `No profiles unit ${id}`);
      const merge = mergeResult(ctx);
      const done = ctx.results('profiles');
      const state = profilesState(
        units.slice(0, unit.index).flatMap((earlier) => {
          const result = done.get(earlier.id) as StoryProfilesResult | undefined;
          return result ? [result] : [];
        }),
      );
      const rows = profilesRows(unit.index, text, merge, reviewResult(ctx), state);
      const chapter = rows.length > 0 ? unitText(unit.index, text) : '';
      const later = laterNames(unit.index, text, merge, storyLexicon(ctx.subject.text.language));
      return writePlusProfiles(ctx, unit.through, chapter, rows, later, true);
    },
  };
}
