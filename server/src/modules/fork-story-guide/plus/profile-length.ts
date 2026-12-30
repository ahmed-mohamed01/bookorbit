import type { AiStepContext } from '../../ai-jobs/ai-feature';
import { askForJson, parseJsonReply } from '../../story-guides/pipeline/json-reply';
import { isPlaceholder, namedLater, type LineNames } from '../../story-guides/pipeline/lines-step';
import { nameKey, splitWords } from '../../story-guides/pipeline/name-text';
import {
  PROFILE_MAX_WORDS,
  profileProblem,
  profilesRequest,
  profilesRewriteRequest,
  readProfilesAnswer,
  type ProfilesRow,
} from '../../story-guides/pipeline/profiles-step';
import { ENGLISH_STORY_LEXICON } from '../../story-guides/pipeline/story-lexicon';
import type { StoryLinesThrough, StoryProfileDropReason, StoryProfilesResult } from '../../story-guides/pipeline/story-guide.types';

import { NONFICTION_PEOPLE } from './nonfiction-prompts';

const sentenceSegmenter = new Intl.Segmenter(undefined, { granularity: 'sentence' });

/** An abbreviation such as U.S. or an initial, which the segmenter takes for the end of a sentence. */
const INITIALS_END = /(?<![\p{L}\p{N}])(?:\p{Lu}\.)+\s*$/u;
const SENTENCE_PRONOUN = /^(?:He|She|It|They|His|Her|Its|Their)(?![\p{L}\p{N}])/u;

export function* sentencesWithHonorifics(text: string, honorifics: ReadonlySet<string>): Generator<string, void> {
  let sentence = '';
  for (const { segment } of sentenceSegmenter.segment(text)) {
    // "World War I. She leads" ends a sentence where "J. Smith" does not.
    if (INITIALS_END.test(sentence) && SENTENCE_PRONOUN.test(segment)) {
      yield sentence;
      sentence = '';
    }
    sentence += segment;
    const last = /(\p{L}+)\.\s*$/u.exec(segment)?.[1];
    if ((last && honorifics.has(last.toLowerCase())) || INITIALS_END.test(segment)) continue;
    yield sentence;
    sentence = '';
  }
  if (sentence) yield sentence;
}

export function firstSentence(text: string, honorifics = ENGLISH_STORY_LEXICON.honorifics): string {
  return sentencesWithHonorifics(text, honorifics).next().value ?? '';
}

export function trimProfile(profile: string, maxWords = PROFILE_MAX_WORDS, honorifics = ENGLISH_STORY_LEXICON.honorifics): string | null {
  if (splitWords(profile).length <= maxWords) return profile;
  let words = 0;
  let end = 0;
  let start = 0;
  for (const sentence of sentencesWithHonorifics(profile, honorifics)) {
    words += splitWords(sentence).length;
    if (words > maxWords) break;
    if (/[.!?。！？][\p{Pe}\p{Pf}"']*$/u.test(sentence.trimEnd())) end = start + sentence.trimEnd().length;
    start += sentence.length;
  }
  return end > 0 ? profile.slice(0, end) : null;
}

// Upstream owns the requests and validators. Its writer sends all failed checks down the same rewrite path.
export async function writePlusProfiles(
  ctx: Pick<AiStepContext, 'complete'>,
  through: StoryLinesThrough,
  chapter: string,
  rows: readonly ProfilesRow[],
  later: LineNames,
  nonfiction = false,
): Promise<StoryProfilesResult> {
  const result: StoryProfilesResult = { through, profiles: [], dropped: [], rewritten: 0 };
  if (rows.length === 0) return result;
  const request = profilesRequest(chapter, rows);
  if (nonfiction) {
    request.system = NONFICTION_PEOPLE;
    request.user = request.user.replace(/<\/chapter>\n\nCharacters:\n/, '</chapter>\n\nPeople:\n');
  }
  if (!nonfiction && rows.some((row) => row.current?.includes('Earlier:') || row.joined.some(({ profile }) => profile.includes('Earlier:')))) {
    request.system += '\nFacts marked Earlier happened in the past. Keep that timing explicit when you carry them forward.';
  }
  const answer = await askForJson(ctx, request, readProfilesAnswer);
  const failed: { row: ProfilesRow; profile: string; detail: string }[] = [];
  const written = new Set<number>();
  const accept = (row: ProfilesRow, profile: string) => {
    written.add(row.entity);
    if (profile !== row.current) result.profiles.push({ entity: row.entity, name: row.name, text: profile });
  };
  const drops: (StoryProfilesResult['dropped'][number] & { names?: string[] })[] = result.dropped;
  const drop = (row: ProfilesRow, text: string, reason: StoryProfileDropReason, flagged = text) => {
    const names = nonfiction && reason === 'names-later-entity' ? namedLater(flagged, later) : [];
    drops.push({ entity: row.entity, name: row.name, text, reason, ...(names.length > 0 && { names }) });
  };
  for (const row of rows) {
    const original = answer.get(nameKey(row.name))?.trim();
    if (!original || isPlaceholder(original, later.lexicon)) continue;
    const profile = trimProfile(original);
    const problem = profile && profileProblem(profile, later);
    if (!profile) drop(row, original, 'too-long');
    else if (problem && problem.reason === 'names-later-entity') failed.push({ row, profile, detail: problem.detail });
    else if (problem) drop(row, profile, problem.reason);
    else accept(row, profile);
  }

  if (failed.length > 0) {
    result.rewritten = failed.length;
    const rewrite = profilesRewriteRequest(failed);
    if (nonfiction) rewrite.system = NONFICTION_PEOPLE + ' Remove any name flagged as not introduced yet and add no facts.';
    const reply = parseJsonReply((await ctx.complete(rewrite)).text);
    const rewritten = reply && readProfilesAnswer(reply);
    for (const { row, profile: before } of failed) {
      const original = rewritten?.get(nameKey(row.name))?.trim();
      if (!original || isPlaceholder(original, later.lexicon)) {
        drop(row, before, 'names-later-entity');
        continue;
      }
      const profile = trimProfile(original);
      const problem = profile && profileProblem(profile, later);
      if (!profile) drop(row, original, 'too-long');
      else if (problem) drop(row, profile, problem.reason);
      else accept(row, profile);
    }
  }

  for (const row of rows) {
    if (row.current === null && row.joined.length > 0 && !written.has(row.entity)) accept(row, row.joined[0].profile);
  }
  return result;
}
