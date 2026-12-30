import { hashOf } from '../../ai-jobs/ai-fingerprint';
import { AiJobFailure, type AiStep } from '../../ai-jobs/ai-feature';
import { linesUnits } from '../../story-guides/pipeline/lines-step';
import { profilesAiStep, profilesRows, profilesState, unitText } from '../../story-guides/pipeline/profiles-step';
import { mergeResult, reviewResult } from '../../story-guides/pipeline/step-context';
import { storyLexicon } from '../../story-guides/pipeline/story-lexicon';
import type { StoryGuideSubject } from '../../story-guides/pipeline/story-guide-subject';
import type { StoryProfilesResult } from '../../story-guides/pipeline/story-guide.types';
import { plusTextResult } from './plus-mode';
import { cardRequestDump } from './card/card-request-dump';
import { peopleCardStep } from './card/people-step';
import { NONFICTION_PEOPLE } from './nonfiction-prompts';
import { writePlusProfiles } from './profile-length';
import { nonfictionLaterNames } from './text-later-names';
import { strandAnswersDigest, strandChapter, waitForStrands } from './strands-gate';

type PeopleStep = ReturnType<typeof peopleCardStep>;

export function plusOpeningsStep(people: PeopleStep): AiStep<StoryGuideSubject> {
  return {
    ...people.openings,
    id: 'openings',
    version: 1,
    slot: 'fast',
    // It also reads the people results, but only up to each chapter, which its own fingerprint covers.
    dependsOn: [...profilesAiStep().dependsOn, 'names', 'strands'],
    units: (ctx) => (plusTextResult(ctx).mode === 'nonfiction' ? [] : people.openings.units(ctx)),
  };
}

export function plusProfilesStep(benchFocus: readonly string[] = [], benchDumpDir?: string, people = peopleCardStep(benchFocus, benchDumpDir)) {
  const step = profilesAiStep();
  const laterNames = nonfictionLaterNames();
  return {
    ...step,
    version: step.version + 36,
    dependsOn: [...step.dependsOn, 'names'],
    ready: waitForStrands,
    fingerprint(ctx: Parameters<typeof step.fingerprint>[0], unit: Parameters<typeof step.fingerprint>[1]) {
      return plusTextResult(ctx).mode === 'nonfiction'
        ? hashOf(step.fingerprint(ctx, unit), NONFICTION_PEOPLE)
        : hashOf(people.fingerprint(ctx, unit), strandAnswersDigest(ctx, strandChapter(unit.id)));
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
      const dump = benchDumpDir ? cardRequestDump(benchDumpDir, ctx, 'profiles', id) : undefined;
      return writePlusProfiles(
        dump ? { complete: (request) => dump('people:0', request, () => ctx.complete(request)) } : ctx,
        unit.through,
        chapter,
        rows,
        later,
        true,
      );
    },
  };
}
