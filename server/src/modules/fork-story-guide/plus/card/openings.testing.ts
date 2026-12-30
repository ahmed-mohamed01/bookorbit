import type { AiStep } from '../../../ai-jobs/ai-feature';
import type { FakeStepContext } from '../../../story-guides/pipeline/step-context.testing';
import type { StoryGuideSubject } from '../../../story-guides/pipeline/story-guide-subject';
import type { CardUnitResult } from './card-state';
import { peopleCardStep } from './people-step';

function withoutOpenings(result: CardUnitResult): CardUnitResult {
  return {
    ...result,
    changes: result.changes.map((change) => {
      if (!change.opening || !change.texts) return change;
      const texts = { ...change.texts };
      delete texts.intro;
      return { ...change, texts, points: undefined };
    }),
  };
}

/** One chapter's people facts with the openings they call for, as the assembled card sees them. */
export async function runPeopleWithOpenings(
  profiles: Pick<AiStep<StoryGuideSubject>, 'run'>,
  ctx: FakeStepContext,
  unit: { id: string },
  openings: Pick<AiStep<StoryGuideSubject>, 'units' | 'run'> = peopleCardStep().openings,
): Promise<CardUnitResult> {
  // The people step never sees an opening, so the ones merged in by earlier calls are taken out again.
  const facts = new Map([...(ctx.results('profiles') as ReadonlyMap<string, CardUnitResult>)].map(([id, result]) => [id, withoutOpenings(result)]));
  const view = { ...ctx, results: (step: string) => (step === 'profiles' ? facts : ctx.results(step)) } as FakeStepContext;
  const people = (await profiles.run(view, unit)) as CardUnitResult;
  const stored = new Map([...facts, [unit.id, people]]);
  const after = { ...ctx, results: (step: string) => (step === 'profiles' ? stored : ctx.results(step)) } as FakeStepContext;
  if (!openings.units(after).some(({ id }) => id === unit.id)) return people;
  const written = (await openings.run(after, unit)) as CardUnitResult;
  const byId = new Map(written.changes.map((change) => [change.id, change]));
  const dropped = { ...people.dropped };
  for (const [reason, count] of Object.entries(written.dropped)) dropped[reason] = (dropped[reason] ?? 0) + count;
  return {
    ...people,
    changes: people.changes.map((change) => {
      const opening = byId.get(change.id);
      return opening ? { ...change, texts: { ...change.texts, ...opening.texts }, points: opening.points } : change;
    }),
    raw: [...people.raw, ...written.raw],
    rawKeys: [...(people.rawKeys ?? []), ...(written.rawKeys ?? [])],
    dropped,
    ...((people.rawSkips || written.rawSkips) && { rawSkips: { ...people.rawSkips, ...written.rawSkips } }),
  };
}
