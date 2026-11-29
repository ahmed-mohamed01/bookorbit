import type { AiStepContext } from '../../ai-jobs/ai-feature';
import { askForJson } from '../../story-guides/pipeline/json-reply';
import { isPlaceholder, type LineNames } from '../../story-guides/pipeline/lines-step';
import { nameKey, splitWords } from '../../story-guides/pipeline/name-text';
import { PROFILE_MAX_WORDS, profileProblem, profilesRequest, readProfilesAnswer, type ProfilesRow } from '../../story-guides/pipeline/profiles-step';
import { trimProfile } from './profile-length';
import type { StoryLinesThrough, StoryProfilesResult } from '../../story-guides/pipeline/story-guide.types';

const PAST_FACT_WORDS = 15;

export async function writeEarlierProfiles(
  ctx: Pick<AiStepContext, 'complete'>,
  through: StoryLinesThrough,
  chapter: string,
  rows: readonly ProfilesRow[],
  later: LineNames,
): Promise<StoryProfilesResult> {
  const result: StoryProfilesResult = { through, profiles: [], dropped: [], rewritten: 0 };
  if (rows.length === 0) return result;
  const request = profilesRequest(chapter, rows);
  const answer = await askForJson(
    ctx,
    {
      ...request,
      system:
        request.system +
        '\nThis chapter takes place earlier than the main story. For each profile output only one new fact in past tense, ' +
        `in at most ${PAST_FACT_WORDS} words. Leave out the current state, which will be preserved verbatim. Omit the entry if there is no new fact.`,
    },
    readProfilesAnswer,
  );
  for (const row of rows) {
    const fact = answer.get(nameKey(row.name))?.trim();
    const current = row.current ?? row.joined[0]?.profile ?? '';
    const keepJoined = () => {
      if (row.current === null && current) result.profiles.push({ entity: row.entity, name: row.name, text: current });
    };
    if (!fact || current.includes(fact) || isPlaceholder(fact, later.lexicon)) {
      keepJoined();
      continue;
    }
    const past = trimProfile(fact, PAST_FACT_WORDS);
    const reason = past ? profileProblem(past, later)?.reason : 'too-long';
    if (reason || !past) {
      result.dropped.push({ entity: row.entity, name: row.name, text: fact, reason: reason ?? 'too-long' });
      keepJoined();
      continue;
    }
    const [present, ...history] = current.split(/(?:^| )Earlier: /);
    const revised = [...history, past].map((part) => `Earlier: ${part}`);
    const limit = PROFILE_MAX_WORDS + PAST_FACT_WORDS + 1;
    while (revised.length > 1 && splitWords([present, ...revised].join(' ')).length > limit) revised.shift();
    result.profiles.push({ entity: row.entity, name: row.name, text: [present, ...revised].filter(Boolean).join(' ') });
  }
  return result;
}
